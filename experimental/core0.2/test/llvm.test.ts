import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProgramLlvm } from "../src/llvm.js";
import type { LlvmCompileResult, LlvmTarget } from "../src/llvm.js";
import { evaluateProgram, printValue } from "../src/evaluate.js";
import { deriveHeader, deriveTypes, parseTypeFile } from "../src/types.js";

/** The runtime assets (startup, UART printer,
 *  linker script) live with the stage's source. */
const ASSET_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../src/llvm");

const HAS_CLANG =
  spawnSync("clang", ["--version"], { encoding: "utf8" }).status === 0;
const HAS_QEMU =
  spawnSync("qemu-system-riscv64", ["--version"], { encoding: "utf8" }).status === 0;
const toolSkip =
  !HAS_CLANG || !HAS_QEMU
    ? "clang and/or qemu-system-riscv64 is not installed"
    : false;
/** The x86-64 runs are native: clang alone gates
 *  them, no emulator. */
const toolSkipX64 = !HAS_CLANG ? "clang is not installed" : false;
/** The AArch64 runs cross-compile with clang and
 *  execute under qemu-aarch64 (user mode). */
const HAS_QEMU_A64 =
  spawnSync("qemu-aarch64", ["--version"], { encoding: "utf8" }).status === 0;
const toolSkipA64 =
  !HAS_CLANG || !HAS_QEMU_A64
    ? "clang and/or qemu-aarch64 is not installed"
    : false;

/** Turn IR text into a freestanding binary with
 *  clang + lld and the stage's runtime assets for
 *  the target. riscv64: an ELF entered at
 *  0x80000000, answers on the UART, the test
 *  finisher ends the run. x86-64: a static Linux
 *  executable whose startup calls the entry and
 *  whose printer writes the answers to stdout. */
function buildElf(ir: string, target: LlvmTarget = "riscv64"): string {
  const dir = mkdtempSync(join(tmpdir(), "sign-llvm-"));
  const ll = join(dir, "prog.ll");
  writeFileSync(ll, ir);
  if (target === "x86-64") {
    const exe = join(dir, "prog");
    execFileSync(
      "clang",
      [
        "--target=x86_64-pc-linux-gnu",
        "-O2", "-ffreestanding", "-nostdlib", "-static",
        // The module states its own triple; clang's
        // --target spelling canonicalizes differently
        // and warns about overriding it.
        "-Wno-override-module",
        ll, join(ASSET_DIR, "rt-x64.c"), join(ASSET_DIR, "start-x64.S"),
        "-fuse-ld=lld",
        "-o", exe,
      ],
      { encoding: "utf8", timeout: 60000 },
    );
    return exe;
  }
  if (target === "aarch64") {
    const exe = join(dir, "prog");
    execFileSync(
      "clang",
      [
        "--target=aarch64-unknown-linux-gnu",
        "-O2", "-ffreestanding", "-nostdlib", "-static",
        "-Wno-override-module",
        ll, join(ASSET_DIR, "rt-aarch64.c"), join(ASSET_DIR, "start-aarch64.S"),
        "-fuse-ld=lld",
        "-o", exe,
      ],
      { encoding: "utf8", timeout: 60000 },
    );
    return exe;
  }
  const elf = join(dir, "prog.elf");
  execFileSync(
    "clang",
    [
      "--target=riscv64", "-march=rv64gc", "-mabi=lp64d", "-mcmodel=medany",
      "-O2", "-ffreestanding", "-nostdlib", "-static",
      // The module states its own triple; clang's
      // --target spelling canonicalizes differently
      // and warns about overriding it.
      "-Wno-override-module",
      ll, join(ASSET_DIR, "rt.c"), join(ASSET_DIR, "start.S"),
      "-fuse-ld=lld", "-Wl,-T," + join(ASSET_DIR, "link.ld"), "-Wl,--no-relax",
      "-o", elf,
    ],
    { encoding: "utf8", timeout: 60000 },
  );
  return elf;
}

/** Run a built binary and return its answer lines:
 *  under QEMU's virt machine for riscv64, directly
 *  for x86-64, under qemu-aarch64 user mode for
 *  AArch64. The contract is the same: one line
 *  per value definition, a present value as signed
 *  decimal, a void one as `!_`. */
function runBinary(path: string, target: LlvmTarget, timeout: number): string[] {
  const out =
    target === "x86-64"
      ? execFileSync(path, [], { encoding: "utf8", timeout })
      : target === "aarch64"
        ? execFileSync("qemu-aarch64", [path], { encoding: "utf8", timeout })
        : execFileSync(
          "qemu-system-riscv64",
          ["-M", "virt", "-m", "4096", "-bios", "none", "-kernel", path, "-display", "none", "-monitor", "none", "-serial", "stdio"],
          { encoding: "utf8", timeout },
        );
  return out.split("\n").filter((l) => l.length > 0);
}

/** Compile, build, run under QEMU's virt machine,
 *  and return the lines printed on the UART plus
 *  the compile result. Asserts nothing was skipped:
 *  the run corpora are inside the slice. */
function runLlvm(source: string, timeout = 15000, target: LlvmTarget = "riscv64"): { lines: string[]; result: LlvmCompileResult } {
  const { header } = deriveHeader(source);
  const result = compileProgramLlvm(source, header, undefined, target);
  assert.deepEqual(
    result.skipped,
    [],
    `expected no skips, got ${JSON.stringify(result.skipped)}`,
  );
  const elf = buildElf(result.ir, target);
  return { lines: runBinary(elf, target, timeout), result };
}

/** Compile, build, and run like runLlvm, but for
 *  corpora where some definitions are expected to
 *  be skipped: the caller asserts the skips itself
 *  and compares only the compiled definitions'
 *  lines. */
function runCompiled(source: string, timeout = 15000, target: LlvmTarget = "riscv64"): { lines: string[]; result: LlvmCompileResult } {
  const { header } = deriveHeader(source);
  const result = compileProgramLlvm(source, header, undefined, target);
  const elf = buildElf(result.ir, target);
  return { lines: runBinary(elf, target, timeout), result };
}

/** The interpreter's printed answers for the given
 *  definitions, in order: an Int as decimal, a void
 *  as `!_` — the UART's own spellings. A function
 *  value takes the void spelling too: this stage
 *  holds no function values, so at its boundary a
 *  held function is the void pair, printed `!_` —
 *  where the value stage's own report of the same
 *  definition may be `<function>` (an application,
 *  an alias or a composition whose value is a
 *  function is a function definition there, since
 *  the ruling of 2026-12-06). The held value is the
 *  same; each stage spells it at its own boundary. */
function interpreterLines(source: string, names: readonly string[]): string[] {
  const { values } = evaluateProgram(source);
  const byName = new Map<string, string>();
  for (const v of values) {
    // A definition line's text is `name : …` or
    // `name: …`, depending on how it was written.
    const name = (v.text.split(" : ")[0] as string).split(":")[0]?.trim() as string;
    if (v.value?.type === "int") byName.set(name, v.value.value.toString());
    else if (v.value?.type === "void") byName.set(name, "!_");
    else if (v.value?.type === "fn") byName.set(name, "!_");
  }
  return names.map((n) => {
    const s = byName.get(n);
    assert.ok(s !== undefined, `the interpreter has no Int/void answer for ${n}`);
    return s;
  });
}

/** The value stage's printed answers for the given
 *  definitions, in order, spelled by printValue
 *  itself — the spelling sequence answers need
 *  (a sequence prints as its items space-joined,
 *  nested sequences bracketed). A function value
 *  takes the void spelling, as in interpreterLines:
 *  at this stage's boundary a held function is the
 *  void pair. */
function valueLines(source: string, names: readonly string[]): string[] {
  const { values } = evaluateProgram(source);
  const byName = new Map<string, string>();
  for (const v of values) {
    const name = (v.text.split(" : ")[0] as string).split(":")[0]?.trim() as string;
    if (v.notYet !== undefined || v.value === undefined) continue;
    byName.set(name, v.value.type === "fn" ? "!_" : printValue(v.value));
  }
  return names.map((n) => {
    const s = byName.get(n);
    assert.ok(s !== undefined, `the value stage has no answer for ${n}`);
    return s;
  });
}

/* The bench family, shaped as in examples/bench-riscv.ts
 * but with one repetition: this stage has real tail
 * calls, so a single deep loop is one boot. */
function loopSource(constant: string, refs: number, prelude: string[], turns: number): string {
  const adds = Array.from({ length: refs }, () => constant).join(" + ");
  return [
    ...prelude,
    "down: n a?",
    "\tn = 0: a",
    `\tdown (n - 1) (a + ${adds})`,
    `r0: down ${turns} 0`,
  ].join("\n");
}

function voidSource(turns: number): string {
  return [
    "down: n a?",
    "\tn = 0: a",
    "\tdown (n - 1) (a + 42 + (((3 < 2) | (4 < 3)) | 0))",
    `r0: down ${turns} 0`,
  ].join("\n");
}

const bigBody = Array.from({ length: 40 }, (_, i) => `${i + 1} * ${i + 2}`).join(" + ");

const benchPrograms: {
  label: string;
  make: (turns: number) => string;
  preludeLines: string[];
  perTurn: bigint;
}[] = [
  { label: "A1", make: (t) => loopSource("k", 8, ["k: 42"], t), preludeLines: ["42"], perTurn: 336n },
  { label: "A2", make: (t) => loopSource("k", 8, ["k: 6 * 7"], t), preludeLines: ["42"], perTurn: 336n },
  { label: "A3", make: (t) => loopSource("k", 8, ["base: 40", "k: base + 2"], t), preludeLines: ["40", "42"], perTurn: 336n },
  { label: "A4", make: (t) => loopSource("k", 8, ["k: (6 * 7) + (8 * 9) + (10 * 11) + (12 * 13)"], t), preludeLines: ["380"], perTurn: 3040n },
  { label: "B", make: (t) => loopSource("big", 1, [`big: ${bigBody}`], t), preludeLines: ["22960"], perTurn: 22960n },
  { label: "C", make: (t) => loopSource("42", 8, [], t), preludeLines: [], perTurn: 336n },
  { label: "V", make: (t) => voidSource(t), preludeLines: [], perTurn: 42n },
];

test("llvm: the module carries the bench slice's shape", () => {
  const src = loopSource("k", 8, ["k: 42"], 10);
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header);
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(result.compiled, ["k", "down", "r0"]);
  assert.deepEqual(result.values, ["k", "r0"]);
  assert.deepEqual(result.arities, { down: 2 });
  assert.ok(result.ir.includes("%pair = type { i64, i32 }"));
  assert.ok(result.ir.includes("@memo.k.done = internal global i32 0"));
  // The countdown is erased (piece 4): fn.down is
  // its closed form — a multiply, no self-call.
  // (Before piece 4 this asserted the musttail
  // self-call the erasure removes.)
  const down = fnIr(result.ir, "down");
  assert.ok(!down.includes("musttail"), down);
  assert.ok(down.includes("mul i64"), down);
});

test("llvm: definitions outside the slice are skipped with reasons", () => {
  // (The float spelling this test used is in the
  // slice since the double-double piece; the UInt
  // spelling carries the same posture.)
  const src = ["s : 0r10", "t : s", "m : 10 % 3", "a : 6 * 7"].join("\n");
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header);
  assert.deepEqual(result.compiled, ["a"]);
  assert.deepEqual(result.values, ["a"]);
  const reasons = new Map(result.skipped.map((s) => [s.name, s.reason]));
  assert.equal(reasons.size, 3);
  assert.match(reasons.get("s") as string, /UInt literal is outside the slice/);
  assert.match(reasons.get("t") as string, /stands on s, which is outside the slice/);
  assert.match(reasons.get("m") as string, /operator % is outside the slice/);
});

test("llvm: the question = over composites is refused by shape; the char mix compiles for = and is refused for order, by name (2026-12-06, updated 2026-12-07)", () => {
  // The value stage answers `=` over composites with
  // `!_` (the scalar seat, eq-scalar-seat). Sequences
  // are in the slice since piece 5, so `a` compiles;
  // a sequence operand of `=` is not — the shape pass
  // refuses `same` with the operand reason rather
  // than miscompiling it.
  // Chars are in the slice since piece 6: the
  // char mix for `=` (read by code, as the value
  // stage reads it) compiles, and the order mix —
  // which the value stage has not read yet — is
  // refused by name instead.
  const seq = compileProgramLlvm("a : [1 2]\nsame : a = a");
  assert.deepEqual(seq.compiled, ["a"]);
  const seqReasons = new Map(seq.skipped.map((s) => [s.name, s.reason]));
  assert.equal(seqReasons.get("same"), "a sequence as an operand (a later piece)");
  const chr = compileProgramLlvm("ci : \\a = 97");
  assert.deepEqual(chr.compiled, ["ci"]);
  assert.deepEqual(chr.skipped, []);
  const ord = compileProgramLlvm("co : \\a < 98");
  assert.deepEqual(ord.compiled, []);
  assert.equal(ord.skipped[0]?.reason, "an order comparison of a char with a number is outside the slice (a later piece)");
});

test("llvm: structures and ranges — the void rulings' forms skip with the family's standing reasons (2026-12-06)", () => {
  // Structures and range values are outside this slice
  // as they stand; the void-field structure and the
  // void-end range of the 2026-12-06 rulings skip with
  // the same named reasons as their present forms —
  // nothing is miscompiled.
  const st = compileProgramLlvm("s :\n\ta : 1 / 0\n\tb : 2\nw : s ' b");
  const stReasons = new Map(st.skipped.map((s) => [s.name, s.reason]));
  assert.equal(stReasons.get("s"), "a structure is outside the slice (a later piece)");
  // The get itself is in the slice since piece 5;
  // w stands on the structure it would read.
  assert.equal(stReasons.get("w"), "it stands on s, which is outside the slice");
  const rg = compileProgramLlvm("r : (1 ~+ 2 ~ (1 / 0))\nw : 3");
  assert.deepEqual(rg.compiled, ["w"]);
  assert.deepEqual(rg.skipped.map((s) => [s.name, s.reason]), [
    ["r", "the operator ~ is outside the slice (a later piece)"],
  ]);
});

test("llvm: a program with skipped definitions still runs its compiled part", { skip: toolSkip }, () => {
  // (Re-based on a UInt spelling: the float
  // literal this used is in the slice now, as the
  // double-double piece admitted it.)
  const src = ["s : 0r10", "t : s", "a : 6 * 7"].join("\n");
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header);
  assert.deepEqual(result.compiled, ["a"]);
  const elf = buildElf(result.ir);
  const out = execFileSync(
    "qemu-system-riscv64",
    ["-M", "virt", "-m", "4096", "-bios", "none", "-kernel", elf, "-display", "none", "-monitor", "none", "-serial", "stdio"],
    { encoding: "utf8", timeout: 15000 },
  );
  assert.deepEqual(out.split("\n").filter((l) => l.length > 0), ["42"]);
});

test("llvm: QEMU runs the bench family and prints the known answers", { skip: toolSkip }, () => {
  const TURNS = 30000;
  for (const program of benchPrograms) {
    const { lines } = runLlvm(program.make(TURNS), 60000);
    assert.deepEqual(
      lines,
      [...program.preludeLines, (program.perTurn * BigInt(TURNS)).toString()],
      `${program.label}: got ${JSON.stringify(lines)}`,
    );
  }
});

test("llvm: arithmetic and chained value definitions match the interpreter", { skip: toolSkip }, () => {
  const src = [
    "a : 6 * 7",
    "b : a + 8",
    "c : 100 / 7",
    "d : (0 - 7) / 2",
    "e : 0 - 123456789",
    "h : (3 + 4) * (10 - 25)",
    "base : 40",
    "k : base + 2",
    "m : k * k - b",
  ].join("\n");
  const { lines, result } = runLlvm(src);
  assert.deepEqual(lines, interpreterLines(src, result.values));
});

test("llvm: the void laws match the interpreter", { skip: toolSkip }, () => {
  const src = [
    "a : 5 / 0",
    "b : (5 / 0) + 3",
    "c : 3 + (5 / 0)",
    "d : (3 < 2)",
    "e : ((3 < 2) | 7)",
    "f : ((3 < 2) * 9)",
    "g : 0 - 5 / 0",
    "h : (2 < 3)",
    "i : ((5 / 0) | (6 / 0))",
    "j : (5 / 0) / 3",
  ].join("\n");
  const { lines, result } = runLlvm(src);
  assert.deepEqual(lines, interpreterLines(src, result.values));
});

test("llvm: functions and branch blocks match the interpreter — a taken !_ arm answers !_", { skip: toolSkip }, () => {
  const src = [
    "inc: x ? x + 1",
    "a: inc 41",
    "down: n a?",
    "\tn = 0: a",
    "\tdown (n - 1) (a + 42)",
    "r: down 100 0",
    "f: n?",
    "\tn = 0: 7",
    "\tn = 1: 5 / 0",
    "\t40",
    "b: f 0",
    "c: f 1",
    "d: f 2",
  ].join("\n");
  const { lines, result } = runLlvm(src);
  assert.deepEqual(lines, interpreterLines(src, result.values));
  // branch-void-no-fallthrough, stated plainly:
  // f 1's taken arm is 5 / 0, so f 1 answers !_ —
  // never the default row's 40.
  assert.deepEqual(lines, ["42", "4200", "7", "!_", "40"]);
});

test("llvm: branch rows return directly where the reading allows — the family matches the interpreter", { skip: toolSkip }, () => {
  const src = [
    // First row hits, later row hits, default row.
    "f: n?",
    "\tn = 0: 10",
    "\tn = 1: 20",
    "\t30",
    "a: f 0",
    "b: f 1",
    "c: f 2",
    // All rows miss: the block answers !_.
    "g: n?",
    "\tn = 0: 1",
    "\tn = 1: 2",
    "d: g 5",
    // A void condition falls through.
    "h: n?",
    "\t5 / 0: 99",
    "\tn = 0: 7",
    "\t8",
    "e: h 0",
    "i: h 1",
    // A taken void arm answers !_ itself
    // (branch-void-no-fallthrough) — the next row
    // is not read.
    "k: n?",
    "\tn = 0: 5 / 0",
    "\tn = 0: 11",
    "\t12",
    "j: k 0",
    "l: k 1",
    // A known-present arm returns outright, with
    // rows behind it.
    "m: n?",
    "\tn = 0: 3 + 4",
    "\tn = 0: 100",
    "\t200",
    "n: m 0",
    "o: m 1",
    // The last row's arm answering !_ answers the
    // block's own !_.
    "p: n?",
    "\tn = 1: 5",
    "\tn = 0: 5 / 0",
    "q: p 0",
    "s: p 1",
    "t: p 2",
    // A self-call in a branch arm.
    "sum: n a?",
    "\tn = 0: a",
    "\tn > 3: sum (n - 1) (a + n)",
    "\tsum (n - 1) (a + 1)",
    "u: sum 5 0",
  ].join("\n");
  const { lines, result } = runLlvm(src);
  assert.deepEqual(lines, interpreterLines(src, result.values));
  assert.deepEqual(lines, ["10", "20", "30", "!_", "7", "8", "!_", "12", "7", "200", "!_", "5", "!_", "12"]);
  // The branch arm's self-call stands in return
  // position: both of sum's self-calls are
  // musttail, none is a plain call feeding a
  // presence test. (sum is fully proven, so its
  // body stands in its bare twin, piece 9; the
  // pair fn.sum is the wrapper.)
  const sum = bodyIr(result.ir, "sum");
  const selfCalls = sum.split("\n").filter((l) => l.includes("call i64 @fnb.sum"));
  assert.equal(selfCalls.length, 2, sum);
  assert.ok(
    selfCalls.every((l) => l.includes("musttail")),
    sum,
  );
});

test("llvm x86-64: recursion through a branch row runs 30,000,000 turns — the arm's self-call is a tail call", { skip: toolSkipX64 }, () => {
  // The bench-o3 branch-row shape, un-reshaped:
  // before the switch(true) emission its branch-row
  // self-call was a plain call and the binary died
  // of stack growth at 3M turns.
  const src = [
    "w3: n x?",
    "\tn = 0: x",
    "\tx < 1000000007: w3 (n - 1) (x * 2 + 1)",
    "\tw3 (n - 1) (x - 1000000007)",
    "r: w3 30000000 1",
  ].join("\n");
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header, undefined, "x86-64");
  assert.deepEqual(result.skipped, []);
  const w3 = bodyIr(result.ir, "w3");
  const selfCalls = w3.split("\n").filter((l) => l.includes("call i64 @fnb.w3"));
  assert.equal(selfCalls.length, 2, w3);
  assert.ok(
    selfCalls.every((l) => l.includes("musttail")),
    w3,
  );
  const { lines } = runLlvm(src, 120000, "x86-64");
  // The answer the C reference computes for the
  // same recurrence (bench-o3's cross-check).
  assert.deepEqual(lines, ["262435202"]);
});

/* ------------------------------------------------------------------ */
/* Piece 9: presence erasure — a definition whose every mouth and      */
/* whose result the presence analysis proves carries a bare twin:      */
/* bare values in, a bare value out, no present component anywhere     */
/* inside. The pair function remains as the wrapper that tests the     */
/* incoming flags once. A definition with even one unproven mouth      */
/* or result keeps the pair convention whole.                          */
/* ------------------------------------------------------------------ */

test("llvm: piece 9 — a fully-proven recursive definition runs bare internally", { skip: toolSkip }, () => {
  const src = [
    "sum: n a?",
    "\tn = 0: a",
    "\tsum (n - 1) (a + n)",
    "r: sum 100 0",
  ].join("\n");
  const { lines, result } = runLlvm(src);
  assert.deepEqual(lines, interpreterLines(src, result.values));
  assert.deepEqual(lines, ["5050"]);
  // The twin: a bare signature, and the pair
  // type nowhere in its body — the self-call
  // loop passes values alone (the branch
  // condition's own presence is body-internal
  // machinery, not the calling convention).
  const twin = bodyIr(result.ir, "sum");
  assert.ok(twin.startsWith("define internal i64 @fnb.sum(i64 %b0, i64 %b1)"), twin);
  assert.ok(!twin.includes("%pair"), twin);
  const selfCalls = twin.split("\n").filter((l) => l.includes("call i64 @fnb.sum"));
  assert.equal(selfCalls.length, 1, twin);
  assert.ok(selfCalls.every((l) => l.includes("musttail") && !l.includes("i32")), twin);
  // The wrapper keeps the pair signature, tests
  // the flags once, and its absent block answers
  // the void pair without calling the twin.
  const wrap = fnIr(result.ir, "sum");
  assert.ok(wrap.startsWith("define internal %pair @fn.sum(i64 %a0.v, i32 %a0.p, i64 %a1.v, i32 %a1.p)"), wrap);
  assert.ok(wrap.includes("call i64 @fnb.sum(i64 %a0.v, i64 %a1.v)"), wrap);
  const absent = wrap.slice(wrap.indexOf("\nabsent.") + 1);
  assert.ok(!absent.includes("@fnb.sum"), absent);
  assert.ok(absent.includes("i32 0, 1"), absent);
  // A caller that proves its arguments at its
  // site — the memo getter, passing literals —
  // calls the twin directly.
  assert.ok(getterIr(result.ir, "r").includes("call i64 @fnb.sum(i64 100, i64 0)"), getterIr(result.ir, "r"));
});

test("llvm: piece 9 — a partially-proven definition keeps the pair whole", { skip: toolSkip }, () => {
  // An unproven RESULT: a comparison's presence
  // depends on its truth, so no result fact —
  // big keeps the pair, and there is no twin.
  const cmpSrc = ["big: x ? x > 10", "r: big 20", "s: big 5"].join("\n");
  const cmp = runLlvm(cmpSrc);
  assert.deepEqual(cmp.lines, interpreterLines(cmpSrc, cmp.result.values));
  assert.deepEqual(cmp.lines, ["20", "!_"]);
  assert.ok(!cmp.result.ir.includes("@fnb.big"), cmp.result.ir);
  assert.ok(fnIr(cmp.result.ir, "big").includes("ret %pair"), fnIr(cmp.result.ir, "big"));
  // An unproven MOUTH: one call site passes a
  // possibly-void argument, so f's mouth is not
  // kp even though its result is — f keeps the
  // pair whole too.
  const mouthSrc = ["f: x ? x + 1", "a: f 5", "b: (f (1 / 0)) | 7"].join("\n");
  const mouth = runLlvm(mouthSrc);
  assert.deepEqual(mouth.lines, interpreterLines(mouthSrc, mouth.result.values));
  assert.deepEqual(mouth.lines, ["6", "7"]);
  assert.ok(!mouth.result.ir.includes("@fnb.f"), mouth.result.ir);
});

test("llvm: piece 9 — a void argument at the pair surface still answers !_ without entering", { skip: toolSkip }, () => {
  // The pair surface's binding law is unchanged:
  // a void argument binds nothing, the call
  // answers the function value, and the boundary
  // reads it as !_ — in a value definition's own
  // answer outright, and as the absent side of an
  // arithmetic operand (the surviving side
  // answers).
  const src = ["f: x ? x + 1", "r: f (1 / 0)", "s: (f (2 / 0)) + 10", "t: f 41"].join("\n");
  const { lines, result } = runLlvm(src);
  assert.deepEqual(lines, interpreterLines(src, result.values));
  assert.deepEqual(lines, ["!_", "10", "42"]);
});

test("llvm: piece 9 — a branch family over a bare twin matches the interpreter", { skip: toolSkip }, () => {
  // The n = 1 arm may answer !_ and, taken, that
  // !_ is the answer (branch-void-no-fallthrough),
  // so pick is no longer fully proven and no bare
  // twin stands: the pair body carries the absence.
  const src = [
    "pick: n x?",
    "\tn = 0: x",
    "\tn = 1: 1 / 0",
    "\tpick (n - 1) (x + 1)",
    "a: pick 0 10",
    "b: pick 1 10",
    "c: pick 2 10",
    "d: pick 3 10",
  ].join("\n");
  const { lines, result } = runLlvm(src);
  assert.deepEqual(lines, interpreterLines(src, result.values));
  assert.deepEqual(lines, ["10", "!_", "!_", "!_"]);
  assert.ok(!result.ir.includes("@fnb.pick"), result.ir);
});

/* ------------------------------------------------------------------ */
/* Piece 10: condition-position comparisons — a branch row's test      */
/* consumes only its condition's presence, so a comparison standing    */
/* as the condition is generated as its truth fold alone (operands,    */
/* icmp, presence fold): no carried-value select, no zext / icmp-ne    */
/* round trip through i32. The fold is genCompare's own core, so the  */
/* presence read is the pair's presence exactly — void operands,      */
/* unit forms, the `==` birth mismatch, and composed chains included. */
/* A comparison anywhere else keeps the pair whole.                    */
/* ------------------------------------------------------------------ */

test("llvm: piece 10 — a comparison standing as a branch condition builds no pair for it", () => {
  // A fully-proven def (its body stands in the bare
  // twin): the w3 step shape. The condition fold is
  // cmp / and / and and the branch reads the bit
  // directly — no select and no zext anywhere in
  // the twin (its arms are plain arithmetic over a
  // kp operand, which builds neither either).
  const stepSrc = [
    "step: x?",
    "\tx < 1000000007: x * 2 + 1",
    "\tx - 1000000007",
    "r: step 1",
  ].join("\n");
  const step = compileProgramLlvm(stepSrc, deriveHeader(stepSrc).header);
  assert.deepEqual(step.skipped, []);
  const twin = bodyIr(step.ir, "step");
  assert.ok(twin.includes("icmp slt"), twin);
  assert.ok(!twin.includes("select"), twin);
  assert.ok(!twin.includes("zext"), twin);
  // The same shape in a pair body (an unproven
  // mouth — one site passes a produced void — so
  // no twin): the condition still builds no pair,
  // while the pair function's own machinery
  // (insertvalue returns) is untouched.
  const pairSrc = [
    "f: x y?",
    "\tx < y: 10",
    "\t20",
    "a: f 1 2",
    "b: f (1 / 0) 2",
  ].join("\n");
  const pair = compileProgramLlvm(pairSrc, deriveHeader(pairSrc).header);
  assert.deepEqual(pair.skipped, []);
  const body = bodyIr(pair.ir, "f");
  assert.ok(body.includes("icmp slt"), body);
  assert.ok(!body.includes("select"), body);
  assert.ok(!body.includes("zext"), body);
  // A chain condition: only the outermost
  // comparison takes the condition path — the
  // inner comparison's carried value feeds the
  // outer fold, so its pair stands whole (exactly
  // one select and one zext, the inner's; before
  // this piece there were two of each).
  const chainSrc = ["f: x?", "\t0 <= x < 5: 10", "\t20", "r: f 3"].join("\n");
  const chain = compileProgramLlvm(chainSrc, deriveHeader(chainSrc).header);
  assert.deepEqual(chain.skipped, []);
  const chainBody = bodyIr(chain.ir, "f");
  assert.equal(selectCount(chainBody), 1, chainBody);
  assert.equal((chainBody.match(/= zext /g) ?? []).length, 1, chainBody);
});

test("llvm: piece 10 — a comparison in value position keeps its pair whole", { skip: toolSkip }, () => {
  // The pair path is untouched where the value is
  // genuinely consumed: a returned comparison
  // still builds its carried-value select and its
  // i32 presence, and answers as the interpreter.
  const src = ["f: x? x < 5", "a: f 3", "b: f 7", "g: x? 0 < x", "c: g 3", "d: g 0"].join("\n");
  const { lines, result } = runLlvm(src);
  assert.deepEqual(lines, interpreterLines(src, result.values));
  assert.deepEqual(lines, ["3", "!_", "3", "!_"]);
  const body = bodyIr(result.ir, "f");
  assert.equal(selectCount(body), 1, body);
  assert.ok(body.includes("zext"), body);
});

test("llvm: piece 10 — the condition family matches the interpreter", { skip: toolSkip }, () => {
  const src = [
    // Holding / not holding.
    "f: x?",
    "\tx < 5: 10",
    "\t20",
    "a: f 3",
    "b: f 7",
    // Unit forms in condition position: presence
    // only (as values they would carry the
    // subject — the value-position pin above).
    "g: x?",
    "\t0 < x: 10",
    "\t20",
    "c: g 3",
    "d: g 0",
    "h: x?",
    "\t1 <= x: 10",
    "\t20",
    "e: h 1",
    "i: h 0",
    // A produced-void operand: the comparison is
    // !_ and the row falls through, on either side
    // and for equality alike.
    "k: x?",
    "\tx < (1 / 0): 10",
    "\t20",
    "j: k 3",
    "m: x?",
    "\t(1 / 0) < x: 10",
    "\t20",
    "n: m 3",
    "o: x?",
    "\tx = (1 / 0): 10",
    "\t20",
    "p: o 3",
    // The `==` birth mismatch: a char-born side
    // against a number is !_ on every path, so
    // the row falls through even where the codes
    // agree (65 against 0u41).
    "q: x?",
    "\tx == 0u41: 10",
    "\t20",
    "s: q 65",
    // A bracketed comparison condition: the
    // reader's grouping, passed through.
    "t: x?",
    "\t(x < 5): 10",
    "\t20",
    "u: t 3",
    "v: t 9",
    // An arm answering !_ with rows behind it:
    // taken, it answers !_ itself
    // (branch-void-no-fallthrough).
    "w: x?",
    "\tx < 5: 1 / 0",
    "\t20",
    "y: w 3",
    "z: w 9",
    // An arm that IS a comparison: its value is
    // the row's answer, so it keeps the pair —
    // holding it answers the carried value, a
    // false arm is !_ and answers !_.
    "aa: x?",
    "\tx = 0: (x < 5)",
    "\t20",
    "ab: aa 0",
    "ac: aa 1",
    "ad: x?",
    "\tx = 0: (x < 0)",
    "\t20",
    "ae: ad 0",
    // A unit-first-link chain condition: the
    // composed presence is the oracle's middle
    // presence (the first link carries its
    // subject), so the family agrees outright.
    "af: x?",
    "\t0 <= x < 5: 10",
    "\t20",
    "ag: af 3",
    "ah: af 7",
    "ai: af (0 - 1)",
    // An equality chain condition: presence is
    // the pairwise reading on both stages.
    "aj: a b c?",
    "\ta = b = c: 10",
    "\t20",
    "ak: aj 5 5 5",
    "al: aj 5 5 6",
    "am: aj 5 6 5",
    // A condition that is a call answering a
    // comparison is not a comparison tree: the
    // pair path, unchanged.
    "an: x? x < 5",
    "ao: x?",
    "\tan x: 10",
    "\t20",
    "ap: ao 3",
    "aq: ao 9",
  ].join("\n");
  const { lines, result } = runLlvm(src);
  assert.deepEqual(lines, interpreterLines(src, result.values));
  assert.deepEqual(lines, [
    "10", "20", // f
    "10", "20", // g
    "10", "20", // h
    "20", // j: void right operand falls through
    "20", // n: void left operand falls through
    "20", // p: void equality operand falls through
    "20", // s: == birth mismatch falls through
    "10", "20", // t: bracketed condition
    "!_", "20", // w: taken void arm answers !_; not holding
    "0", "20", // aa: the arm comparison answers its carried 0; row misses
    "!_", // ae: a false comparison arm answers !_
    "10", "20", "20", // af: unit chain holds / past the end / below
    "10", "20", "20", // aj: equality chain
    "10", "20", // ao: call condition
  ]);
});

test("llvm: piece 10 — a plain chain condition keeps the stage's composed presence", { skip: toolSkip }, () => {
  // The standing chain divergence (see the chain
  // pin at piece 6's tests) reaches condition
  // position unchanged: with no chain node, the
  // outer comparison compares the first link's
  // carried value, so x < y < 9 with x=1, y=12
  // takes the row here (the composed presence
  // (1<12) && (1<9)) where the value stage's
  // middle reading falls through ((1<12) &&
  // (12<9)). Piece 10 reproduces today's pair
  // presence by construction; it does not settle
  // the divergence.
  const src = ["f: x y?", "\tx < y < 9: 10", "\t20", "a: f 1 12", "b: f 1 5"].join("\n");
  const { lines } = runLlvm(src);
  assert.deepEqual(lines, ["10", "10"]);
});

test("llvm: a shared value definition is referenced through its memo getter", { skip: toolSkip }, () => {
  const src = loopSource("k", 8, ["k: 42"], 10);
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header);
  // Every one of the loop body's eight references
  // goes through the getter (the entry's own call
  // is a ninth), and the getter is the done-test.
  const getterCalls = result.ir.match(/call %pair @get\.k\(\)/g) ?? [];
  assert.ok(getterCalls.length >= 8, `expected >= 8 getter calls, got ${getterCalls.length}`);
  assert.ok(result.ir.includes("@memo.k.done"));
  const { lines } = runLlvm(src);
  assert.deepEqual(lines, ["42", "3360"]);
});

test("llvm: tail recursion runs 300,000 turns in one boot", { skip: toolSkip }, () => {
  const { lines } = runLlvm(loopSource("k", 8, ["k: 42"], 300000), 120000);
  assert.deepEqual(lines, ["42", "100800000"]);
});

/* ------------------------------------------------------------------ */
/* Piece 2: proven presence — the small cases. The kp analysis may     */
/* only drop the surviving-side selects where presence is proven by    */
/* the program text; everywhere else the general pair machinery, and   */
/* with it the void laws, must survive untouched.                      */
/* ------------------------------------------------------------------ */

/** The IR text of one emitted function definition. */
function fnIr(ir: string, name: string): string {
  const start = ir.indexOf(`define internal %pair @fn.${name}`);
  assert.ok(start >= 0, `no @fn.${name} in the module`);
  return ir.slice(start, ir.indexOf("\n}", start));
}

/** The IR text of the definition that holds a
 *  function's body: the bare twin for a
 *  fully-proven definition (piece 9 — the pair
 *  function is then only its wrapper), else the
 *  pair function itself. */
function bodyIr(ir: string, name: string): string {
  const start = ir.indexOf(`define internal i64 @fnb.${name}`);
  if (start >= 0) return ir.slice(start, ir.indexOf("\n}", start));
  return fnIr(ir, name);
}

/** The IR text of one emitted memo getter. */
function getterIr(ir: string, name: string): string {
  const start = ir.indexOf(`define internal %pair @get.${name}`);
  assert.ok(start >= 0, `no @get.${name} in the module`);
  return ir.slice(start, ir.indexOf("\n}", start));
}

test("llvm: proven presence — kp chains, non-kp definitions, and comparisons match the interpreter", { skip: toolSkip }, () => {
  const src = [
    // kp chains over value definitions: a literal,
    // then closed arithmetic over kp operands.
    "a : 6 * 7",
    "b : a + 8",
    "c : b * a",
    // A kp dividend over a nonzero literal divisor
    // takes the proven path; over a literal zero
    // the division stays void — kp never covers
    // the divisor's value.
    "d : a / 2",
    "e : a / 0",
    // A non-kp definition: arithmetic over it
    // keeps the surviving-side law.
    "z : 1 / 0",
    "w : z + 3",
    "w2 : 3 + z",
    "w3 : z * 9",
    // Comparisons are never kp: their results feed
    // arithmetic through the general path, and a
    // false comparison still answers the surviving
    // side downstream.
    "t : (2 < 3)",
    "u : t + 1",
    "t2 : (3 < 2)",
    "u2 : t2 + 1",
    // `|` on both presence shapes.
    "v : (5 / 0) | 7",
    "v2 : 7 | (5 / 0)",
    // A function whose parameters are kp at every
    // call site, feeding further kp arithmetic.
    "add: x y ? x + y",
    "r: add 20 22",
    "s: r + 1",
  ].join("\n");
  const { lines, result } = runLlvm(src);
  assert.deepEqual(lines, interpreterLines(src, result.values));
});

test("llvm: proven presence removes the select machinery from A1's loop, and piece 4 erases the loop itself", () => {
  const src = loopSource("k", 8, ["k: 42"], 10);
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header);
  const down = fnIr(result.ir, "down");
  // k is a literal definition and both of down's
  // parameters are present at every call site, so
  // the eight adds are plain operations — no
  // surviving-side select remains around them.
  // Before piece 4 the one select left was the
  // `n = 0` comparison's own value select (a
  // comparison is never known present); the
  // countdown erasure removes the loop wholesale,
  // comparison and all, leaving the closed form:
  // the increment's adds, one multiply, one add.
  const selects = down.match(/= select /g) ?? [];
  assert.equal(selects.length, 0, down);
  assert.ok(!down.includes("musttail"), down);
  assert.ok(down.includes("mul i64"), down);
  assert.ok(down.includes("add i64"), down);
});

test("llvm: the binding law — a bare void-argument call answers !_ at the boundary, and in a tolerant position it reads as absent", { skip: toolSkip }, () => {
  const src = [
    // Every call site passes a literal: x is kp.
    "inc: x ? x + 1",
    "a: inc 41",
    // A maybe-void call site in a tolerant
    // position: the possibly-partial call is
    // compiled, and its absent reading is what
    // the arithmetic consumes.
    "h: x ? x + 10",
    "p: h 5",
    "q: (h (1 / 0)) + 0",
    // One of f's call sites passes a maybe-void
    // argument, so x is not known present.
    "f: x ? x < 100",
    "b: f 5",
    // A bare void-argument call: the value stage
    // answers the function f itself for c (an
    // application whose value is a function is a
    // function definition there). That answer is
    // c's own — the program's boundary — where this
    // stage, holding no function values, answers
    // the void pair for it, so c compiles and
    // prints !_ (before the boundary piece it was
    // skipped instead).
    "c: f (1 / 0)",
    "d: f 500",
  ].join("\n");
  const { lines, result } = runCompiled(src);
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(lines, interpreterLines(src, result.values));
  // Stated plainly: q is 0 because the partial
  // application is read as absent by the `+ 0`.
  // (Had the body run on the void pair — this
  // stage's pre-law behavior — q would print 10,
  // the surviving side of the body's own sum.)
  // c is !_ by the boundary rule; d is !_ because
  // 500 < 100 is false.
  assert.deepEqual(lines, ["42", "15", "0", "5", "!_", "!_"]);
});

test("llvm: a parameter that is not known present keeps the selects in its body's arithmetic", () => {
  const src = [
    "h: x ? x + 10",
    "a: h 5",
    // The void-passing call site is compiled (it
    // sits in a tolerant position), so it counts
    // in the presence analysis and keeps x
    // unproven.
    "e: (h (1 / 0)) + 0",
  ].join("\n");
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header);
  assert.deepEqual(result.skipped, []);
  // With x unproven, the body's `x + 10` is
  // generated with the general pair machinery:
  // the surviving-side select and the value
  // select both remain.
  const selects = fnIr(result.ir, "h").match(/= select /g) ?? [];
  assert.ok(selects.length >= 2, fnIr(result.ir, "h"));
});

/* ------------------------------------------------------------------ */
/* The void-argument binding law (the designer's ruling, 2026-12-05):  */
/* a void argument binds nothing — the present arguments bind the      */
/* mouths in order, compressed leftward, and if mouths remain the      */
/* call answers the (partial) function value itself. This stage has    */
/* no function values, so every expected line below is the value       */
/* stage's own answer (via evaluateProgram), spelled as this stage    */
/* spells it: the value stage reports the function itself for an       */
/* application or alias whose value is one (a function definition,    */
/* since the ruling of 2026-12-06), while at this stage's boundary a   */
/* held function is the void pair and prints !_. Only a function       */
/* value observed inside the program — bound into a mouth, or          */
/* answered by a function definition — is skipped with its reason      */
/* rather than approximated. The boundary — where a function value     */
/* reads as absent, and where it is observable — was measured in       */
/* ~/workspace/probes/llvm-kp/law-probe-b and law-probe-d, and in      */
/* ~/workspace/probes/llvm-boundary2 for the boundary piece.           */
/* ------------------------------------------------------------------ */

test("llvm: the binding law — bare void-argument calls answer !_ at the boundary, the rest of the program runs", { skip: toolSkip }, () => {
  const src = [
    // Each bare call below answers the function
    // itself in the value stage (the void argument
    // binds nothing and mouths remain), whatever
    // the argument's position or the body's use of
    // its parameter — so at this stage's boundary
    // each answers !_ (the boundary rule), and
    // compiles.
    "g: y ? y + 1",
    "c: g (1 / 0)",
    "d: g 5",
    "h: x y ? x + y",
    "m: h 3 (1 / 0)",
    "n: h 3 4",
    "k: z ? 42",
    "i: k (1 / 0)",
    "j: k 9",
  ].join("\n");
  const { lines, result } = runCompiled(src);
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(result.values, ["c", "d", "m", "n", "i", "j"]);
  assert.deepEqual(lines, interpreterLines(src, result.values));
  assert.deepEqual(lines, ["!_", "6", "!_", "7", "!_", "42"]);
});

test("llvm: the binding law — a tail call that may partially apply takes its whole chain out of the slice", () => {
  const src = [
    // cd 1's tail call has the argument 1 / (1 - 1),
    // which is void: under the law the call answers
    // cd itself, so cd's own answer may be a
    // function value — cd is skipped, and the
    // definitions standing on it fall with it.
    "cd: n ?",
    "\tn = 0: 99",
    "\tcd (n / (n - 1))",
    "a: cd 3",
    "b: cd 0",
  ].join("\n");
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header);
  assert.deepEqual(result.compiled, []);
  const reasons = new Map(result.skipped.map((s) => [s.name, s.reason]));
  assert.match(reasons.get("cd") as string, /may answer a function value/);
  assert.match(reasons.get("a") as string, /stands on cd, which is outside the slice/);
  assert.match(reasons.get("b") as string, /stands on cd, which is outside the slice/);
});

test("llvm: the binding law — a possibly-partial call branches, and kp call sites stay branch-free", () => {
  const src = [
    "g: y ? y + 1",
    // A tolerant position: the call sits inside
    // arithmetic, which reads a function value as
    // absent.
    "e: (g (1 / 0)) + 1",
    "d: g 5",
  ].join("\n");
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header);
  assert.deepEqual(result.skipped, []);
  // In e's getter the call stands behind a presence
  // branch: the call block is reached only when
  // every argument is present, and the merge phi
  // carries the void pair — the absent reading —
  // from the partial side.
  const getE = result.ir.slice(result.ir.indexOf("define internal %pair @get.e"));
  assert.match(getE, /br i1 %\S+, label %docall\.\d+, label %partial\.\d+/);
  assert.match(getE, /phi i64 \[ %\S+, %docall\.\d+ \], \[ 0, %partial\.\d+ \]/);
  // d's call site passes a literal: the argument is
  // kp, so its getter calls g directly — no branch,
  // no phi. (The A1 structural test above guards
  // the same exemption inside a loop body.)
  const getD = result.ir.slice(result.ir.indexOf("define internal %pair @get.d"));
  assert.ok(!getD.includes("partial"), getD);
  assert.ok(getD.includes("call %pair @fn.g(i64 5, i32 1)"), getD);
});

test("llvm: the binding law — a possibly-partial call in a tolerant position reads as absent", { skip: toolSkip }, () => {
  const src = [
    "g : y ? y + 1",
    // Case 7 of the law probes, inline: the
    // collapsed function value flows into `+ 1`
    // and is read as absent — the answer is the
    // surviving side, 1.
    "e : (g (1 / 0)) + 1",
    // The same with a runtime-void argument (not
    // a literal one): at n = 0 the inner call is
    // partial and reads as absent; at n = 2 it
    // runs and answers 6.
    "f : n ? (g (10 / n)) + 1",
    "a : f 2",
    "b : f 0",
  ].join("\n");
  const { lines, result } = runLlvm(src);
  assert.deepEqual(lines, interpreterLines(src, result.values));
  assert.deepEqual(lines, ["1", "7", "1"]);
});

test("llvm: the binding law — a definition holding a partial application compiles at the boundary, and arithmetic standing on it compiles with it", () => {
  const src = [
    "g : y ? y + 1",
    // c's own answer is the function g itself.
    // That answer is the program's boundary, so c
    // compiles (answering !_ there); the only use
    // of c below reads it as absent (arithmetic),
    // so e compiles with it. Before the boundary
    // piece, both were skipped.
    "c : g (1 / 0)",
    "e : c + 1",
  ].join("\n");
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header);
  assert.deepEqual(result.compiled, ["g", "c", "e"]);
  assert.deepEqual(result.skipped, []);
});

test("llvm: the binding law — a possibly-partial call as a branch condition reads as absent", { skip: toolSkip }, () => {
  const src = [
    "g : y ? y + 1",
    // A function value as a condition does not
    // take the row (the value stage's reading):
    // f 0 falls to the default row.
    "f : x ?",
    "\tg (1 / 0): 10",
    "\t20",
    "a : f 0",
    // With a present argument the same condition
    // is a present Int and takes the row; with a
    // runtime-void argument it is partial again.
    "f2 : n ?",
    "\tg (10 / n): 10",
    "\t20",
    "b : f2 2",
    "c2 : f2 0",
  ].join("\n");
  const { lines, result } = runLlvm(src);
  assert.deepEqual(lines, interpreterLines(src, result.values));
  assert.deepEqual(lines, ["20", "10", "20"]);
});

test("llvm: the binding law — a function value bound into a mouth is declined; one escaping through | answers !_ at the boundary", () => {
  // Passed as an argument: the value stage binds
  // the function into f's mouth (and f's body
  // happens to read it as absent, answering 1) —
  // but the value bound is a function, which this
  // stage cannot place in a mouth, so the
  // definition is declined rather than
  // approximated.
  const srcArg = [
    "g : y ? y + 1",
    "f : z ? z + 1",
    "w : f (g (1 / 0))",
  ].join("\n");
  const argResult = compileProgramLlvm(srcArg, deriveHeader(srcArg).header);
  assert.deepEqual(argResult.compiled, ["g", "f"]);
  assert.match(
    (argResult.skipped.find((s) => s.name === "w") as { reason: string }).reason,
    /may answer a function value/,
  );
  // Escaping through `|`: over a plain-void left
  // side, a function value on the right passes
  // through untouched (the value stage answers
  // the function for e). At e's own root that is
  // the program's boundary, so e compiles and
  // answers !_ there; folded into arithmetic
  // first (e2), the same value is read as absent
  // and the definition compiles as before.
  const srcOr = [
    "g : y ? y + 1",
    "e : (1 / 0) | (g (1 / 0))",
    "e2 : (((1 / 0) | (g (1 / 0))) | 7) + 1",
  ].join("\n");
  const orResult = compileProgramLlvm(srcOr, deriveHeader(srcOr).header);
  assert.deepEqual(orResult.compiled, ["g", "e", "e2"]);
  assert.deepEqual(orResult.skipped, []);
});

/* ------------------------------------------------------------------ */
/* Piece 3: presence proofs beyond the small cases — function results  */
/* (rule 1) and counted countdown calls (rule 2). The select counts    */
/* pinned below were captured from the stage before this piece: a      */
/* proven call result dropped its consumer's surviving-side selects    */
/* from 2 to 0 in each showcase, and the near-misses' counts are       */
/* exactly what they were before, because a wrong kp fact would be a   */
/* silent miscompile — the present flag is what the void laws read.    */
/* ------------------------------------------------------------------ */

/** The type file's recorded repetition counts for
 *  a source, as compileProgramLlvm's third
 *  argument takes them. */
function countsOf(source: string): Map<string, number> {
  return new Map(
    parseTypeFile(deriveTypes(source).text).counts.map((c) => [c.name, c.count]),
  );
}

/** The IR text of one emitted definition (function
 *  or getter) starting at the given header line. */
function defIr(ir: string, header: string): string {
  const start = ir.indexOf(header);
  assert.ok(start >= 0, `no ${header} in the module`);
  return ir.slice(start, ir.indexOf("\n}", start));
}

function selectCount(text: string): number {
  return (text.match(/= select /g) ?? []).length;
}

/** Compile with the type file's counts handed in,
 *  build, and run like runLlvm. */
function runLlvmCounted(source: string, timeout = 15000, target: LlvmTarget = "riscv64"): { lines: string[]; result: LlvmCompileResult } {
  const { header } = deriveHeader(source);
  const result = compileProgramLlvm(source, header, countsOf(source), target);
  assert.deepEqual(
    result.skipped,
    [],
    `expected no skips, got ${JSON.stringify(result.skipped)}`,
  );
  const elf = buildElf(result.ir, target);
  return { lines: runBinary(elf, target, timeout), result };
}

const rule1GetterSrc = [
  "inc: x ? x + 1",
  "a: inc 41",
  "b: a + 1",
].join("\n");

const rule1BodySrc = [
  "inc: x ? x + 1",
  "add2: y ? (inc y) + 1",
  "r: add2 10",
].join("\n");

const mutualSrc = [
  "ev: n ?",
  "\tn = 0: 1",
  "\tod (n - 1)",
  "od: n ?",
  "\tn = 0: 0",
  "\tev (n - 1)",
  "a: ev 10",
  "c: (ev 10) + 5",
].join("\n");

const stepCallSrc = [
  "inc: x ? x + 1",
  "down: n a ?",
  "\tn = 0: a",
  "\tdown (n - 1) (inc a)",
  "r: down 50 0",
  "s: r + 1",
].join("\n");

test("llvm: piece 3 — a proven function result drops the selects around its call results", () => {
  // Before this piece, a call result was never
  // known present: b's `a + 1` carried the
  // surviving-side select and the value select
  // (2 selects in get.b), and add2's body the same
  // around `(inc y) + 1` (2 in fn.add2).
  const getter = compileProgramLlvm(rule1GetterSrc, deriveHeader(rule1GetterSrc).header);
  assert.deepEqual(getter.skipped, []);
  assert.equal(selectCount(defIr(getter.ir, "define internal %pair @get.b")), 0);
  const body = compileProgramLlvm(rule1BodySrc, deriveHeader(rule1BodySrc).header);
  assert.deepEqual(body.skipped, []);
  // add2 is fully proven (piece 9), so its body
  // stands in its bare twin; the selects are
  // counted there.
  assert.equal(selectCount(defIr(body.ir, "define internal i64 @fnb.add2")), 0);
  // Mutual recursion: neither result is provable
  // alone, the greatest fixpoint proves both —
  // before, the consumer `(ev 10) + 5` carried 2
  // selects in get.c.
  const mutual = compileProgramLlvm(mutualSrc, deriveHeader(mutualSrc).header);
  assert.deepEqual(mutual.skipped, []);
  assert.equal(selectCount(defIr(mutual.ir, "define internal %pair @get.c")), 0);
  // A countdown whose step is a call: before this
  // piece the step call was not known present, so
  // the self-application could not be proven to
  // bind, and down (with everything standing on
  // it) was skipped under the binding law. The
  // result proof is what lets it compile at all.
  const stepCall = compileProgramLlvm(stepCallSrc, deriveHeader(stepCallSrc).header);
  assert.deepEqual(stepCall.skipped, []);
  assert.equal(selectCount(defIr(stepCall.ir, "define internal %pair @get.s")), 0);
});

test("llvm: piece 3 — proven results match the interpreter", { skip: toolSkip }, () => {
  for (const src of [rule1GetterSrc, rule1BodySrc, mutualSrc, stepCallSrc]) {
    const { lines, result } = runLlvm(src);
    assert.deepEqual(lines, interpreterLines(src, result.values));
  }
  // Stated plainly:
  assert.deepEqual(runLlvm(rule1GetterSrc).lines, ["42", "43"]);
  assert.deepEqual(runLlvm(rule1BodySrc).lines, ["12"]);
  assert.deepEqual(runLlvm(mutualSrc).lines, ["1", "6"]);
  assert.deepEqual(runLlvm(stepCallSrc).lines, ["50", "51"]);
});

test("llvm: piece 3 — an arm that divides by a parameter answers !_ taken, and the function no longer proves", { skip: toolSkip }, () => {
  // The arm `100 / (x - 12)` answers !_ at x = 12
  // and, taken, that !_ is the function's answer
  // (branch-void-no-fallthrough) — the plain row
  // behind it is not read, and the never-void
  // proof rightly refuses this body.
  const src = [
    "f: x ?",
    "\t(x > 10): 100 / (x - 12)",
    "\tx + 1",
    "a: f 12",
    "b: f 20",
  ].join("\n");
  const { lines, result } = runLlvm(src);
  assert.deepEqual(lines, interpreterLines(src, result.values));
  assert.deepEqual(lines, ["!_", "12"]);
});

/* The all-branch countdown: no plain row ever
 * answers unconditionally, so rule (1) cannot
 * prove its result (a call with a negative count
 * falls off the end and answers !_). Only the
 * recorded count — the trajectory starts at 5 and
 * the (n > 0) row carries every positive turn —
 * proves the counted call in r. */
const allBranchSrc = [
  "f: n a ?",
  "\tn = 0: a",
  "\t(n > 0): f (n - 1) (a + 1)",
  "r: f 5 100",
  "s: r + 1",
].join("\n");

test("llvm: piece 3 — a counted countdown call is known present only with its count", () => {
  assert.deepEqual([...countsOf(allBranchSrc)], [["r", 5]]);
  const { header } = deriveHeader(allBranchSrc);
  // Without the count handed in, absence is no
  // fact: s's `r + 1` keeps the general pair
  // machinery (2 selects, as before this piece).
  const uncounted = compileProgramLlvm(allBranchSrc, header);
  assert.deepEqual(uncounted.skipped, []);
  assert.equal(selectCount(defIr(uncounted.ir, "define internal %pair @get.s")), 2);
  // With the count, the counted call is proven and
  // the selects drop. fn.f's own two selects were
  // the two comparisons' own — since piece 4 the
  // countdown erasure replaces f's body with its
  // closed form (the all-branch shape is inside
  // the erasure proof too), so they are gone with
  // the loop; the counted-call assertions on get.s
  // above are this piece's point and are unchanged.
  const counted = compileProgramLlvm(allBranchSrc, header, countsOf(allBranchSrc));
  assert.deepEqual(counted.skipped, []);
  assert.equal(selectCount(defIr(counted.ir, "define internal %pair @get.s")), 0);
  assert.equal(selectCount(defIr(counted.ir, "define internal %pair @fn.f")), 0);
  // The count may reach the call through a name.
  const namedSrc = [
    "f: n a ?",
    "\tn = 0: a",
    "\t(n > 0): f (n - 1) (a + 1)",
    "t: 5",
    "r: f t 100",
    "s: r + 1",
  ].join("\n");
  const named = compileProgramLlvm(namedSrc, deriveHeader(namedSrc).header, countsOf(namedSrc));
  assert.deepEqual(named.skipped, []);
  assert.equal(selectCount(defIr(named.ir, "define internal %pair @get.s")), 0);
  // A count that is not static (a parameter)
  // records nothing, and nothing is proven: the
  // machinery stays even with the (empty) counts
  // handed in.
  const paramSrc = [
    "f: n a ?",
    "\tn = 0: a",
    "\t(n > 0): f (n - 1) (a + 1)",
    "g: m ? f m 100",
    "r: g 5",
    "s: r + 1",
  ].join("\n");
  assert.deepEqual([...countsOf(paramSrc)], []);
  const param = compileProgramLlvm(paramSrc, deriveHeader(paramSrc).header, countsOf(paramSrc));
  assert.deepEqual(param.skipped, []);
  assert.equal(selectCount(defIr(param.ir, "define internal %pair @get.s")), 2);
});

test("llvm: piece 3 — counted calls match the interpreter, counted or not", { skip: toolSkip }, () => {
  const counted = runLlvmCounted(allBranchSrc);
  assert.deepEqual(counted.lines, interpreterLines(allBranchSrc, counted.result.values));
  assert.deepEqual(counted.lines, ["105", "106"]);
  const uncounted = runLlvm(allBranchSrc);
  assert.deepEqual(uncounted.lines, ["105", "106"]);
  // The canonical down shape, counted: rule (1)
  // already proves this one (its plain row is the
  // self-application), and the count changes
  // nothing about the answers.
  const canonSrc = [
    "down: n a ?",
    "\tn = 0: a",
    "\tdown (n - 1) (a + 42)",
    "r: down 100 0",
    "s: r + 1",
  ].join("\n");
  const canon = runLlvmCounted(canonSrc);
  assert.deepEqual(canon.lines, interpreterLines(canonSrc, canon.result.values));
  assert.deepEqual(canon.lines, ["4200", "4201"]);
  assert.equal(selectCount(defIr(canon.result.ir, "define internal %pair @get.s")), 0);
  // fn.down's one select was its exit comparison's
  // own; since piece 4 the countdown is erased, so
  // the closed form has none.
  assert.equal(selectCount(defIr(canon.result.ir, "define internal %pair @fn.down")), 0);
});

test("llvm: piece 3 — near-misses keep the pair machinery", () => {
  // A callee whose plain body divides by a
  // parameter expression: at x = 12 its result is
  // !_, so no result fact — fn.f keeps the
  // division's machinery (4 selects) and the
  // consumer `(f 12) + 1` keeps the general path
  // (2 selects), exactly as before this piece.
  const divSrc = [
    "f: x ? 100 / (x - 12)",
    "a: f 12",
    "b: (f 12) + 1",
    "c: f 20",
  ].join("\n");
  const div = compileProgramLlvm(divSrc, deriveHeader(divSrc).header);
  assert.deepEqual(div.skipped, []);
  assert.equal(selectCount(defIr(div.ir, "define internal %pair @fn.f")), 4);
  assert.equal(selectCount(defIr(div.ir, "define internal %pair @get.b")), 2);
  // A chain through an unproven callee: f's body
  // consumes (g2 y) with the general path, because
  // g2's result is not proven — the fact does not
  // jump a function it cannot prove.
  const chainSrc = [
    "g2: x ? 10 / x",
    "f: y ? (g2 y) + 1",
    "a: f 0",
    "b: f 2",
  ].join("\n");
  const chain = compileProgramLlvm(chainSrc, deriveHeader(chainSrc).header);
  assert.deepEqual(chain.skipped, []);
  assert.equal(selectCount(defIr(chain.ir, "define internal %pair @fn.f")), 2);
  // The counted near-miss: the countdown's exit
  // value calls g, whose result is unproven, so
  // the trajectory obligation fails — with the
  // count handed in, s still keeps its 2 selects.
  const exitSrc = [
    "g: x ? 10 / x",
    "cd: n a ?",
    "\tn = 0: g a",
    "\t(n > 0): cd (n - 1) (a + 1)",
    "r: cd 2 (0 - 2)",
    "s: r + 1",
  ].join("\n");
  assert.deepEqual([...countsOf(exitSrc)], [["r", 2]]);
  const exitCounted = compileProgramLlvm(exitSrc, deriveHeader(exitSrc).header, countsOf(exitSrc));
  assert.deepEqual(exitCounted.skipped, []);
  assert.equal(selectCount(defIr(exitCounted.ir, "define internal %pair @get.s")), 2);
});

test("llvm: piece 3 — near-misses match the interpreter", { skip: toolSkip }, () => {
  const divSrc = [
    "f: x ? 100 / (x - 12)",
    "a: f 12",
    "b: (f 12) + 1",
    "c: f 20",
  ].join("\n");
  const div = runLlvm(divSrc);
  assert.deepEqual(div.lines, interpreterLines(divSrc, div.result.values));
  assert.deepEqual(div.lines, ["!_", "1", "12"]);
  const chainSrc = [
    "g2: x ? 10 / x",
    "f: y ? (g2 y) + 1",
    "a: f 0",
    "b: f 2",
  ].join("\n");
  const chain = runLlvm(chainSrc);
  assert.deepEqual(chain.lines, interpreterLines(chainSrc, chain.result.values));
  assert.deepEqual(chain.lines, ["1", "6"]);
  // The counted near-miss, run counted: at the
  // exit turn the accumulator is 0, g 0 is !_, the
  // taken exit arm answers !_ itself — r is !_
  // and s reads it as absent.
  const exitSrc = [
    "g: x ? 10 / x",
    "cd: n a ?",
    "\tn = 0: g a",
    "\t(n > 0): cd (n - 1) (a + 1)",
    "r: cd 2 (0 - 2)",
    "s: r + 1",
  ].join("\n");
  const exit = runLlvmCounted(exitSrc);
  assert.deepEqual(exit.lines, interpreterLines(exitSrc, exit.result.values));
  assert.deepEqual(exit.lines, ["!_", "1"]);
});

test("llvm: piece 3 — a countdown whose step can void on the last turn is still declined", () => {
  // The step `10 / (n - 1)` is !_ at n = 1, so the
  // self-application may answer the function
  // itself: the binding law declines cd (and r
  // with it) — the recorded count for r does not
  // rescue a shape the trajectory proof refuses.
  const src = [
    "cd: n a ?",
    "\tn = 0: a",
    "\tcd (n - 1) (10 / (n - 1))",
    "r: cd 3 7",
  ].join("\n");
  assert.deepEqual([...countsOf(src)], [["r", 3]]);
  const result = compileProgramLlvm(src, deriveHeader(src).header, countsOf(src));
  assert.deepEqual(result.compiled, []);
  const reasons = new Map(result.skipped.map((s) => [s.name, s.reason]));
  assert.match(reasons.get("cd") as string, /may answer a function value/);
  assert.match(reasons.get("r") as string, /stands on cd, which is outside the slice/);
});

test("llvm: the binding law — a written partial application is a function definition (piece 15); over-application stays outside", () => {
  const src = [
    "h : x y ? x + y",
    // Over-application: the reader shapes the
    // surplus application as a sequence (the
    // arity-exact call and the remaining items).
    // Sequences are in the slice since piece 5,
    // but this one's first element is the
    // possibly-partial call `h (1 / 0) 4`, whose
    // value may be a function — stored into a
    // record it would be observed inside the
    // program, so w is refused with the
    // partial-application reason below. (Forcing
    // a held partial application is the $/@
    // machinery, a later piece.)
    "w : h (1 / 0) 4 5",
    // A written partial application is a function
    // definition outright (piece 15): u is the
    // specialized direct form, capture 3.
    "u : h 3",
  ].join("\n");
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header);
  assert.deepEqual(result.compiled, ["h", "u"]);
  assert.equal(result.arities['u'], 1);
  const reasons = new Map(result.skipped.map((s) => [s.name, s.reason]));
  assert.match(reasons.get("w") as string, /may answer a function value/);
});

/* ------------------------------------------------------------------ */
/* The boundary piece: a value definition whose own answer may be a    */
/* function value compiles, because that answer is the program's       */
/* boundary, where a function remaining in the final result is not a   */
/* data answer (the boundary rule, the designer's ruling, 2026-12-05)  */
/* — the void pair is the exact answer, on exactly the paths where     */
/* the value is a function. The value stage reports the function       */
/* itself for these definitions (an application, an alias or a         */
/* composition whose value is a function is a function definition      */
/* there, since the ruling of 2026-12-06); this stage holds no         */
/* function values, so its boundary answer stays the void pair. Only   */
/* a function value observed inside the program — bound into a call's  */
/* mouth, or answered by a function definition — stays outside the     */
/* slice. Measured against the value stage in                          */
/* ~/workspace/probes/llvm-boundary2.                                  */
/* ------------------------------------------------------------------ */

test("llvm: the boundary rule — function values left in final results answer !_", { skip: toolSkip }, () => {
  const src = [
    "g: y ? y + 1",
    // The canonical case: c's value is the
    // function g itself; the value stage reports
    // the function for it, and at this stage's
    // boundary it answers !_.
    "c: g (1 / 0)",
    "d: g 5",
    // Consumed only by arithmetic, the held
    // function value reads as absent.
    "e: c + 1",
    "h: x y ? x + y",
    // A partial application (one mouth bound,
    // one left open by a void argument) as a
    // final result answers !_ the same way.
    "m: h 3 (1 / 0)",
    "n: h 3 4",
    // An alias of a function-holding definition
    // holds the same function, and answers !_
    // at this stage's boundary the same way.
    "a: c",
  ].join("\n");
  const { lines, result } = runLlvm(src);
  assert.deepEqual(lines, interpreterLines(src, result.values));
  assert.deepEqual(lines, ["!_", "6", "1", "!_", "7", "!_"]);
});

test("llvm: the boundary rule — a function value transmitted through | answers !_ per path", { skip: toolSkip }, () => {
  const src = [
    "f: x ? x / (x - 5)",
    "h: y ? y + 1",
    // f 5 is a plain void (the division by zero
    // inside f), so h passes through | untouched:
    // c holds the function h, and answers !_ at
    // the boundary.
    "c: (f 5) | (h (1 / 0))",
    // f 10 is present, so | answers it.
    "d: (f 10) | (h (1 / 0))",
    // The argument 10 / (3 - 3 + 2) is present at
    // runtime (it is 5) but not known present, so
    // the call (f ...) may be partial in the
    // analysis; at runtime it runs and answers
    // the plain void, and h passes through again.
    // The | judgment is per path: a left side
    // that may be a function value on one path
    // still transmits on its plain-void paths.
    "e: (f (10 / (3 - 3 + 2))) | (h (1 / 0))",
  ].join("\n");
  const { lines, result } = runLlvm(src);
  assert.deepEqual(lines, interpreterLines(src, result.values));
  assert.deepEqual(lines, ["!_", "2", "!_"]);
});

test("llvm: the boundary rule — a held function value observed inside the program is still declined", () => {
  const src = [
    "g: y ? y + 1",
    "c: g (1 / 0)",
    "k: z ? z + 1",
    // Passed on by name into k's mouth: the value
    // stage binds the function (and k's body
    // reads it as absent, answering 1) — but the
    // mouth would hold a function, which this
    // stage cannot represent, so w is declined
    // rather than approximated.
    "w: k c",
    // A function definition answering the held
    // function: its callers would receive it.
    "t: n ? c",
    "a: t 0",
    // A function definition whose tail call may
    // partially apply: its own answer may be the
    // function value.
    "u: n ? g (10 / n)",
    "b: u 2",
  ].join("\n");
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header);
  assert.deepEqual(result.compiled, ["g", "c", "k"]);
  const reasons = new Map(result.skipped.map((s) => [s.name, s.reason]));
  for (const name of ["w", "t", "u"]) {
    assert.match(reasons.get(name) as string, /may answer a function value/);
  }
  assert.match(reasons.get("a") as string, /stands on t, which is outside the slice/);
  assert.match(reasons.get("b") as string, /stands on u, which is outside the slice/);
});

test("llvm: the boundary rule — a composed function is a function definition (piece 15), and $/@ are outside the slice entirely", () => {
  const src = [
    "g: y ? y + 1",
    // The value stage reports the function for c
    // (a composition is a function definition
    // there, since the ruling of 2026-12-06); since
    // piece 15 this stage generates it as the
    // static pipeline it is — no function object.
    "c: g g",
    // Forcing a held value is the $/@ machinery:
    // the slice has no $/@ at all, so a definition
    // that would force c is refused at the slice
    // check, long before the boundary judgment.
    "s: $[c]",
  ].join("\n");
  const cVal = evaluateProgram(src).values.find((v) => v.text.startsWith("c:"))?.value;
  assert.equal(printValue(cVal as never), "<function>");
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header);
  assert.deepEqual(result.compiled, ["g", "c"]);
  assert.equal(result.arities['c'], 1);
  const reasons = new Map(result.skipped.map((s) => [s.name, s.reason]));
  assert.match(reasons.get("s") as string, /a marked form outside the slice/);
});

test("llvm: a literal !_ is the void pair, exactly as a produced !_ is", { skip: toolSkip }, () => {
  // The literal calls the prescribed value
  // (2026-12-06): this stage already carried the
  // void tree's pair, so the literal needs no new
  // machinery — the answers are the interpreter's.
  const tpl = "x : V\ny : x + 3\nz : V * 9\nw : 0 - V";
  for (const fill of ["!_", "(1 / 0)"]) {
    const src = tpl.replaceAll("V", fill);
    assert.deepEqual(runLlvm(src).lines, interpreterLines(src, ["x", "y", "z", "w"]), fill);
  }
  // A bare !_ as a branch condition: the row does
  // not fire (it is not the refused equality form).
  const cond = "f : n ?\n\tV : 1\n\t2\nr : f 9";
  for (const fill of ["!_", "(1 / 0)"]) {
    assert.deepEqual(runLlvm(cond.replaceAll("V", fill)).lines, ["2"], fill);
  }
});

test("llvm: where the slice refuses a produced !_ it refuses the literal with the same reason", () => {
  // != is outside this stage's slice, and parameter
  // defaults are too: the literal changes neither
  // fact, and the skip sets are identical by name
  // and reason.
  const programs = [
    "a : V != 3\nb : 3 != V",
    "h :\n\t\tx : 10\n\t\ty : 1\n\t? x + y\nd : h V\ne : h 5 V",
    "down : n a ?\n\tn = 0 : a\n\tdown (n - 1) (a + V + 7)\nr : down 3 0",
  ];
  for (const tpl of programs) {
    const skips = (fill: string) => {
      const src = tpl.replaceAll("V", fill);
      const { header } = deriveHeader(src);
      return compileProgramLlvm(src, header).skipped;
    };
    assert.deepEqual(skips("!_"), skips("(1 / 0)"), tpl);
    assert.ok(skips("!_").length > 0, tpl);
  }
});

test("llvm: != over composites is outside the slice, by name (2026-12-06, updated 2026-12-07)", () => {
  // The value stage answers `!=` over composites
  // with `!_` (the scalar seat); the !=
  // operator is outside this stage's slice, so the
  // definition is skipped with its standing reason
  // — the same posture as for `=`. The sequences
  // themselves compile since piece 5.
  const src = "a : [1 2]\nb : [1 2]\nw : a != b";
  const { header } = deriveHeader(src);
  const { compiled, skipped } = compileProgramLlvm(src, header);
  assert.deepEqual(compiled, ["a", "b"]);
  assert.deepEqual(
    skipped.filter((s) => s.name === "w").map((s) => s.reason),
    ["the operator != is outside the slice (a later piece)"],
  );
});

test("llvm: the unit form carries the subject, as the value stage answers (2026-12-06)", { skip: toolSkip }, () => {
  // A literal 0 or 1 beside a subject expression: a
  // true comparison carries the subject's value, not
  // the left's — and the carried value flows into
  // arithmetic, as in the value stage.
  const src = [
    "x : 5",
    "a : 0 < x",
    "b : 1 <= x",
    "v : (0 < x) + 1",
    "y : 0 - 3",
    "c : 0 > y",
    "z : 7",
    "d : 5 < z", // a non-unit bound keeps the left
    "e : 0 < 5", // a unit beside a bare literal keeps the left
    "m : 2",
    "k : 0 < m < 3",
    "n : 1 < x", // not a unit form: the unit 1 pairs only with <= / >=
    "o : 1 > x", // likewise — it does not hold, so !_
  ].join("\n");
  const { lines, result } = runLlvm(src);
  assert.deepEqual(lines, interpreterLines(src, result.values));
  assert.deepEqual(lines, ["5", "5", "5", "6", "-3", "-3", "7", "5", "0", "2", "2", "1", "!_"]);
});

test("llvm: chains compose through comparisons here; the unit form reaches the middle only through its first link (2026-12-06)", { skip: toolSkip }, () => {
  // This stage has no chain node: a chain composes
  // two comparisons, and the composed answer carries
  // the first comparison's value — for a non-unit
  // first link that is the first term (5 below), a
  // standing divergence from the value stage's
  // middle (7) that this piece does not touch. With
  // a unit first link, the first comparison now
  // carries its subject, so the composed answer is
  // the middle term, agreeing with the value stage.
  const plain = runLlvm("m : 7\nw : 5 < m < 10");
  assert.deepEqual(plain.lines, ["7", "5"]);
  const unit = runLlvm("m : 7\nw : 0 < m < 10");
  assert.deepEqual(unit.lines, ["7", "7"]);
});

test("llvm: the unit form's other spellings are outside the slice, by name (2026-12-06)", () => {
  // The Float spelling of a unit compiles since
  // the double-double piece (the carried subject
  // answers as the value stage); a UInt subject
  // still stands outside with its standing reason.
  const fl = compileProgramLlvm("x : 5\nw : 0.0 < x", deriveHeader("x : 5\nw : 0.0 < x").header);
  assert.deepEqual(fl.skipped, []);
  assert.deepEqual(fl.compiled, ["x", "w"]);
  const un = compileProgramLlvm("u : 0r10\nw : 0 < u", deriveHeader("u : 0r10\nw : 0 < u").header);
  assert.deepEqual(
    un.skipped.map((s) => [s.name, s.reason]),
    [
      ["u", "a UInt literal is outside the slice (a later piece)"],
      ["w", "it stands on u, which is outside the slice"],
    ],
  );
});

test("llvm: a point-free unit form is a function definition (piece 15, 2026-12-06 ruling)", () => {
  // The value stage's point-free core answers its
  // subject under the unit mark; since piece 15
  // this stage generates the point-free form as
  // the direct infix pipeline it denotes, in
  // definition position and applied position alike.
  const def = compileProgramLlvm("p : [0 <]\nw : p 5", deriveHeader("p : [0 <]\nw : p 5").header);
  assert.deepEqual(def.compiled, ["p", "w"]);
  assert.equal(def.arities['p'], 1);
  assert.deepEqual(def.skipped, []);
  const inline = compileProgramLlvm("w : [0 <] 5", deriveHeader("w : [0 <] 5").header);
  assert.deepEqual(inline.compiled, ["w"]);
  assert.deepEqual(inline.skipped, []);
});

/* ------------------------------------------------------------------ */
/* Piece 4: countdown erasure. Where a countdown's whole effect is     */
/* provably its closed form — an affine update with a closed, known-   */
/* present increment; both mouths present at every call site; every    */
/* entry passing a statically-known non-negative count — the function  */
/* is generated as acc0 + n * c and no loop is emitted. Outside the    */
/* proof the loop stands, silently. The pins below are the erased      */
/* shapes' IR (no self-call, a multiply), the near-misses' IR (the     */
/* musttail loop intact), and the answers: erased, loop twin and       */
/* interpreter in agreement across counts, and the closed form         */
/* wrapping exactly as the loop wraps where the ring overflows.        */
/* ------------------------------------------------------------------ */

/** The lines of the named value definitions of a
 *  run, in the order named. */
function linesFor(source: string, names: readonly string[], target: LlvmTarget = "riscv64"): string[] {
  const { lines, result } = runLlvm(source, 15000, target);
  return names.map((n) => {
    const i = result.values.indexOf(n);
    assert.ok(i >= 0, `${n} is not a compiled value of the program`);
    return lines[i] as string;
  });
}

test("llvm: countdown erasure — the bench family's loops are closed forms", () => {
  for (const program of benchPrograms) {
    const src = program.make(10);
    const { header } = deriveHeader(src);
    const result = compileProgramLlvm(src, header);
    assert.deepEqual(result.skipped, [], program.label);
    const down = fnIr(result.ir, "down");
    assert.ok(!down.includes("musttail"), `${program.label}: ${down}`);
    assert.ok(!down.includes("call %pair @fn.down"), `${program.label}: ${down}`);
    assert.ok(down.includes("mul i64"), `${program.label}: ${down}`);
  }
  // The all-branch carrying shape is inside the
  // proof too (its carrying row stands under the
  // positive condition).
  const allBranch = compileProgramLlvm(allBranchSrc, deriveHeader(allBranchSrc).header);
  const f = fnIr(allBranch.ir, "f");
  assert.ok(!f.includes("musttail"), f);
  assert.ok(f.includes("mul i64"), f);
  // The `c + acc` spelling of the update, and a
  // zero increment, erase as well.
  const cAcc = [
    "down: n a?",
    "\tn = 0: a",
    "\tdown (n - 1) (42 + a)",
    "r: down 10 0",
  ].join("\n");
  const cAccResult = compileProgramLlvm(cAcc, deriveHeader(cAcc).header);
  assert.ok(!fnIr(cAccResult.ir, "down").includes("musttail"));
  const zero = [
    "down: n a?",
    "\tn = 0: a",
    "\tdown (n - 1) a",
    "r: down 10 3",
  ].join("\n");
  const zeroResult = compileProgramLlvm(zero, deriveHeader(zero).header);
  const zeroDown = fnIr(zeroResult.ir, "down");
  assert.ok(!zeroDown.includes("musttail"), zeroDown);
  assert.ok(!zeroDown.includes("mul i64"), zeroDown);
  // The loop writing itself: the fold idiom
  // expands to a countdown, and the countdown
  // erases — the generated fn.down is a multiply
  // and an add, nothing else.
  const idiom = [
    "m: [* 0,] [+ 42,]",
    "acc: 0 (m ((0 ~ 30) ' [1 ~ 30]))~",
    "r: [+] acc",
  ].join("\n");
  const idiomResult = compileProgramLlvm(idiom, deriveHeader(idiom).header);
  assert.deepEqual(idiomResult.skipped, []);
  const idiomDown = fnIr(idiomResult.ir, "down");
  assert.ok(!idiomDown.includes("musttail"), idiomDown);
  assert.ok(idiomDown.includes("mul i64 %a0.v, 42"), idiomDown);
});

test("llvm: countdown erasure — near-misses keep the loop", () => {
  const keep = (src: string, name = "down") => {
    const { header } = deriveHeader(src);
    const result = compileProgramLlvm(src, header);
    assert.deepEqual(result.skipped, [], src);
    assert.ok(
      bodyIr(result.ir, name).includes("musttail"),
      `${name} should keep its loop:\n${src}`,
    );
  };
  // A counter-dependent step: the triangular form
  // (a later generalization, not this piece).
  keep(["down: n a?", "\tn = 0: a", "\tdown (n - 1) (a + n)", "r: down 10 0"].join("\n"));
  // A geometric update.
  keep(["down: n a?", "\tn = 0: a", "\tdown (n - 1) (a * 2)", "r: down 10 1"].join("\n"));
  // A step carried by a call.
  keep(stepCallSrc);
  // The exit row answers more than the accumulator.
  keep(["down: n a?", "\tn = 0: a + 1", "\tdown (n - 1) (a + 42)", "r: down 10 0"].join("\n"));
  // Another branch row could answer mid-trajectory.
  keep(["down: n a?", "\tn = 0: a", "\tn = 5: 999", "\tdown (n - 1) (a + 42)", "r: down 10 0"].join("\n"));
  // An entry count the statics cannot read: the
  // same values, passed through a computed
  // expression — the loop twin of the erased
  // programs below.
  keep(["t: 10", "down: n a?", "\tn = 0: a", "\tdown (n - 1) (a + 42)", "r: down (t + 0) 0"].join("\n"));
  // An entry count that is a caller's parameter.
  keep(["down: n a?", "\tn = 0: a", "\tdown (n - 1) (a + 42)", "g: m ? down m 0", "r: g 5"].join("\n"));
  // A statically-known negative count: the loop
  // never answers it, so the closed form must not
  // either. (IR only — the program is not run.)
  keep(["down: n a?", "\tn = 0: a", "\tdown (n - 1) (a + 42)", "r: down (0 - 5) 0"].join("\n"));
  // More than one accumulator: three mouths.
  keep(["d3: n a b?", "\tn = 0: a", "\td3 (n - 1) (a + 1) b", "r: d3 10 0 0"].join("\n"), "d3");
});

test("llvm: countdown erasure — erased and loop twins answer alike, and match the interpreter", { skip: toolSkip }, () => {
  // Each shape stands in one program at several
  // counts (0, 1, and up); the twin is the same
  // program with every entry count passed through
  // a computed expression, which misses the proof
  // and keeps the loop. The erased program's
  // lines are the interpreter's; the twin's lines
  // for the same definitions are the erased ones.
  const shapes: { erased: string; twin: string; names: string[] }[] = [
    {
      erased: [
        "k: 42",
        "down: n a?",
        "\tn = 0: a",
        "\tdown (n - 1) (a + k + k)",
        "r0: down 0 0",
        "r1: down 1 0",
        "r2: down 2 0",
        "r7: down 7 0",
        "r1000: down 1000 0",
      ].join("\n"),
      twin: [
        "k: 42",
        "t0: 0", "t1: 1", "t2: 2", "t7: 7", "t1000: 1000",
        "down: n a?",
        "\tn = 0: a",
        "\tdown (n - 1) (a + k + k)",
        "r0: down (t0 + 0) 0",
        "r1: down (t1 + 0) 0",
        "r2: down (t2 + 0) 0",
        "r7: down (t7 + 0) 0",
        "r1000: down (t1000 + 0) 0",
      ].join("\n"),
      names: ["r0", "r1", "r2", "r7", "r1000"],
    },
    {
      erased: [
        "down: n a?",
        "\tn = 0: a",
        "\tdown (n - 1) (42 + a)",
        "r0: down 0 5",
        "r1: down 1 5",
        "r7: down 7 5",
      ].join("\n"),
      twin: [
        "t0: 0", "t1: 1", "t7: 7",
        "down: n a?",
        "\tn = 0: a",
        "\tdown (n - 1) (42 + a)",
        "r0: down (t0 + 0) 5",
        "r1: down (t1 + 0) 5",
        "r7: down (t7 + 0) 5",
      ].join("\n"),
      names: ["r0", "r1", "r7"],
    },
    {
      erased: [
        "down: n a?",
        "\tn = 0: a",
        "\tdown (n - 1) (a + 42 + (((3 < 2) | (4 < 3)) | 0))",
        "r0: down 0 0",
        "r1: down 1 0",
        "r7: down 7 0",
      ].join("\n"),
      twin: [
        "t0: 0", "t1: 1", "t7: 7",
        "down: n a?",
        "\tn = 0: a",
        "\tdown (n - 1) (a + 42 + (((3 < 2) | (4 < 3)) | 0))",
        "r0: down (t0 + 0) 0",
        "r1: down (t1 + 0) 0",
        "r7: down (t7 + 0) 0",
      ].join("\n"),
      names: ["r0", "r1", "r7"],
    },
    {
      erased: [
        "down: n a?",
        "\tn = 0: a",
        "\tdown (n - 1) a",
        "r0: down 0 7",
        "r9: down 9 7",
      ].join("\n"),
      twin: [
        "t0: 0", "t9: 9",
        "down: n a?",
        "\tn = 0: a",
        "\tdown (n - 1) a",
        "r0: down (t0 + 0) 7",
        "r9: down (t9 + 0) 7",
      ].join("\n"),
      names: ["r0", "r9"],
    },
  ];
  for (const shape of shapes) {
    const erasedRun = runLlvm(shape.erased);
    assert.deepEqual(
      erasedRun.lines,
      interpreterLines(shape.erased, erasedRun.result.values),
      shape.erased,
    );
    assert.deepEqual(linesFor(shape.twin, shape.names), linesFor(shape.erased, shape.names));
  }
  // The loop writing, erased end to end.
  const idiom = [
    "m: [* 0,] [+ 42,]",
    "acc: 0 (m ((0 ~ 30) ' [1 ~ 30]))~",
    "r: [+] acc",
  ].join("\n");
  assert.deepEqual(runLlvm(idiom).lines, ["1260"]);
});

test("llvm: countdown erasure — the closed form wraps exactly as the loop wraps", { skip: toolSkip }, () => {
  // The increment is 2^62: three turns overflow
  // the ring, four wrap it whole. This stage's
  // arithmetic is wrapping i64, in which n adds
  // of c and the product n * c are the same word
  // — the erased program and its loop twin print
  // the same lines. (The value stage reads the
  // same source differently: its Int sum overflows
  // to !_ mid-trajectory, the void sum binds
  // nothing under the binding law, and the call
  // answers the held function — !_ at the
  // boundary, for both counts. That is a
  // divergence of the stage's standing wrapping
  // arithmetic from the value stage's bounded
  // Int, and the loop twin shares it exactly;
  // the erasure adds none.)
  const step = "a + 4611686018427387904";
  const erased = [
    "down: n a?",
    "\tn = 0: a",
    `\tdown (n - 1) (${step})`,
    "r3: down 3 0",
    "r4: down 4 0",
  ].join("\n");
  const twin = [
    "t3: 3", "t4: 4",
    "down: n a?",
    "\tn = 0: a",
    `\tdown (n - 1) (${step})`,
    "r3: down (t3 + 0) 0",
    "r4: down (t4 + 0) 0",
  ].join("\n");
  assert.deepEqual(runLlvm(erased).lines, ["-4611686018427387904", "0"]);
  assert.deepEqual(linesFor(twin, ["r3", "r4"]), ["-4611686018427387904", "0"]);
  assert.deepEqual(interpreterLines(erased, ["r3", "r4"]), ["!_", "!_"]);
});

/* ------------------------------------------------------------------ */
/* The x86-64 target (2026-12-07): the same corpus, run natively on   */
/* this host. The module body is target-free — the target argument    */
/* changes only the header's triple / datalayout lines — so every     */
/* answer below is the riscv64 run's answer and the value stage's.    */
/* The riscv64 tests above keep their own pins; these are the same    */
/* programs through the native build (clang + the x64 runtime         */
/* assets, no emulator).                                              */
/* ------------------------------------------------------------------ */

test("llvm: the x86-64 target changes only the module header", () => {
  const src = loopSource("k", 8, ["k: 42"], 10);
  const { header } = deriveHeader(src);
  const rv = compileProgramLlvm(src, header);
  const x64 = compileProgramLlvm(src, header, undefined, "x86-64");
  assert.ok(rv.ir.includes(`target triple = "riscv64-unknown-elf"`), rv.ir);
  assert.ok(x64.ir.includes(`target triple = "x86_64-pc-linux-gnu"`), x64.ir);
  // Lines 0-2 are the comment and the two header
  // lines; everything from %pair down is identical.
  const body = (ir: string) => ir.split("\n").slice(3).join("\n");
  assert.equal(body(x64.ir), body(rv.ir));
  assert.deepEqual(x64.compiled, rv.compiled);
  assert.deepEqual(x64.values, rv.values);
  assert.deepEqual(x64.arities, rv.arities);
  assert.deepEqual(x64.skipped, rv.skipped);
});

test("llvm x86-64: the bench family runs natively and prints the known answers", { skip: toolSkipX64 }, () => {
  const TURNS = 30000;
  for (const program of benchPrograms) {
    const { lines } = runLlvm(program.make(TURNS), 60000, "x86-64");
    assert.deepEqual(
      lines,
      [...program.preludeLines, (program.perTurn * BigInt(TURNS)).toString()],
      `${program.label}: got ${JSON.stringify(lines)}`,
    );
  }
});

test("llvm x86-64: arithmetic, the void laws, and functions with branch blocks match the interpreter", { skip: toolSkipX64 }, () => {
  const arith = [
    "a : 6 * 7",
    "b : a + 8",
    "c : 100 / 7",
    "d : (0 - 7) / 2",
    "e : 0 - 123456789",
    "h : (3 + 4) * (10 - 25)",
    "base : 40",
    "k : base + 2",
    "m : k * k - b",
  ].join("\n");
  const arithRun = runLlvm(arith, 15000, "x86-64");
  assert.deepEqual(arithRun.lines, interpreterLines(arith, arithRun.result.values));
  const voids = [
    "a : 5 / 0",
    "b : (5 / 0) + 3",
    "c : 3 + (5 / 0)",
    "d : (3 < 2)",
    "e : ((3 < 2) | 7)",
    "f : ((3 < 2) * 9)",
    "g : 0 - 5 / 0",
    "h : (2 < 3)",
    "i : ((5 / 0) | (6 / 0))",
    "j : (5 / 0) / 3",
  ].join("\n");
  const voidRun = runLlvm(voids, 15000, "x86-64");
  assert.deepEqual(voidRun.lines, interpreterLines(voids, voidRun.result.values));
  const fns = [
    "inc: x ? x + 1",
    "a: inc 41",
    "down: n a?",
    "\tn = 0: a",
    "\tdown (n - 1) (a + 42)",
    "r: down 100 0",
    "f: n?",
    "\tn = 0: 7",
    "\tn = 1: 5 / 0",
    "\t40",
    "b: f 0",
    "c: f 1",
    "d: f 2",
  ].join("\n");
  const fnRun = runLlvm(fns, 15000, "x86-64");
  assert.deepEqual(fnRun.lines, interpreterLines(fns, fnRun.result.values));
  assert.deepEqual(fnRun.lines, ["42", "4200", "7", "!_", "40"]); // f 1 taken arm 5/0 answers !_
});

test("llvm x86-64: a program with skipped definitions still runs its compiled part natively", { skip: toolSkipX64 }, () => {
  // (Re-based on a UInt spelling: the float
  // literal this used is in the slice now, as the
  // double-double piece admitted it.)
  const src = ["s : 0r10", "t : s", "a : 6 * 7"].join("\n");
  const { lines, result } = runCompiled(src, 15000, "x86-64");
  assert.deepEqual(result.compiled, ["a"]);
  assert.deepEqual(lines, ["42"]);
});

test("llvm x86-64: musttail — a non-erased tail loop runs 300,000 turns in one process, and mutual tail calls answer", { skip: toolSkipX64 }, () => {
  // The count arrives through a computed expression,
  // so the erasure proof misses and fn.down is a
  // real musttail loop: 300,000 turns on a constant
  // stack, natively.
  const loop = [
    "t: 300000",
    "down: n a?",
    "\tn = 0: a",
    "\tdown (n - 1) (a + 42)",
    "r: down (t + 0) 0",
  ].join("\n");
  assert.deepEqual(runLlvm(loop, 60000, "x86-64").lines, ["300000", "12600000"]);
  // Mutual tail recursion crosses between two
  // functions; the musttail shape must hold there
  // too.
  const mutual = runLlvm(mutualSrc, 15000, "x86-64");
  assert.deepEqual(mutual.lines, interpreterLines(mutualSrc, mutual.result.values));
  assert.deepEqual(mutual.lines, ["1", "6"]);
});

test("llvm x86-64: proven presence and counted calls match the interpreter", { skip: toolSkipX64 }, () => {
  const src = [
    "a : 6 * 7",
    "b : a + 8",
    "c : b * a",
    "d : a / 2",
    "e : a / 0",
    "z : 1 / 0",
    "w : z + 3",
    "w2 : 3 + z",
    "w3 : z * 9",
    "t : (2 < 3)",
    "u : t + 1",
    "t2 : (3 < 2)",
    "u2 : t2 + 1",
    "v : (5 / 0) | 7",
    "v2 : 7 | (5 / 0)",
    "add: x y ? x + y",
    "r: add 20 22",
    "s: r + 1",
  ].join("\n");
  const run = runLlvm(src, 15000, "x86-64");
  assert.deepEqual(run.lines, interpreterLines(src, run.result.values));
  const counted = runLlvmCounted(allBranchSrc, 15000, "x86-64");
  assert.deepEqual(counted.lines, ["105", "106"]);
  const uncounted = runLlvm(allBranchSrc, 15000, "x86-64");
  assert.deepEqual(uncounted.lines, ["105", "106"]);
  const canonSrc = [
    "down: n a ?",
    "\tn = 0: a",
    "\tdown (n - 1) (a + 42)",
    "r: down 100 0",
    "s: r + 1",
  ].join("\n");
  const canon = runLlvmCounted(canonSrc, 15000, "x86-64");
  assert.deepEqual(canon.lines, ["4200", "4201"]);
});

test("llvm x86-64: the binding law matches the interpreter", { skip: toolSkipX64 }, () => {
  const tolerant = [
    "inc: x ? x + 1",
    "a: inc 41",
    "h: x ? x + 10",
    "p: h 5",
    "q: (h (1 / 0)) + 0",
    "f: x ? x < 100",
    "b: f 5",
    "c: f (1 / 0)",
    "d: f 500",
  ].join("\n");
  const tolerantRun = runCompiled(tolerant, 15000, "x86-64");
  assert.deepEqual(tolerantRun.result.skipped, []);
  assert.deepEqual(tolerantRun.lines, interpreterLines(tolerant, tolerantRun.result.values));
  assert.deepEqual(tolerantRun.lines, ["42", "15", "0", "5", "!_", "!_"]);
  const bare = [
    "g: y ? y + 1",
    "c: g (1 / 0)",
    "d: g 5",
    "h: x y ? x + y",
    "m: h 3 (1 / 0)",
    "n: h 3 4",
    "k: z ? 42",
    "i: k (1 / 0)",
    "j: k 9",
  ].join("\n");
  const bareRun = runCompiled(bare, 15000, "x86-64");
  assert.deepEqual(bareRun.result.skipped, []);
  assert.deepEqual(bareRun.lines, ["!_", "6", "!_", "7", "!_", "42"]);
  const absent = [
    "g : y ? y + 1",
    "e : (g (1 / 0)) + 1",
    "f : n ? (g (10 / n)) + 1",
    "a : f 2",
    "b : f 0",
  ].join("\n");
  assert.deepEqual(runLlvm(absent, 15000, "x86-64").lines, ["1", "7", "1"]);
  const cond = [
    "g : y ? y + 1",
    "f : x ?",
    "\tg (1 / 0): 10",
    "\t20",
    "a : f 0",
    "f2 : n ?",
    "\tg (10 / n): 10",
    "\t20",
    "b : f2 2",
    "c2 : f2 0",
  ].join("\n");
  assert.deepEqual(runLlvm(cond, 15000, "x86-64").lines, ["20", "10", "20"]);
});

test("llvm x86-64: the boundary rule matches the interpreter", { skip: toolSkipX64 }, () => {
  const held = [
    "g: y ? y + 1",
    "c: g (1 / 0)",
    "d: g 5",
    "e: c + 1",
    "h: x y ? x + y",
    "m: h 3 (1 / 0)",
    "n: h 3 4",
    "a: c",
  ].join("\n");
  const heldRun = runLlvm(held, 15000, "x86-64");
  assert.deepEqual(heldRun.lines, interpreterLines(held, heldRun.result.values));
  assert.deepEqual(heldRun.lines, ["!_", "6", "1", "!_", "7", "!_"]);
  const through = [
    "f: x ? x / (x - 5)",
    "h: y ? y + 1",
    "c: (f 5) | (h (1 / 0))",
    "d: (f 10) | (h (1 / 0))",
    "e: (f (10 / (3 - 3 + 2))) | (h (1 / 0))",
  ].join("\n");
  const throughRun = runLlvm(through, 15000, "x86-64");
  assert.deepEqual(throughRun.lines, interpreterLines(through, throughRun.result.values));
  assert.deepEqual(throughRun.lines, ["!_", "2", "!_"]);
});

test("llvm x86-64: a literal !_ is the void pair natively, exactly as a produced !_ is", { skip: toolSkipX64 }, () => {
  const tpl = "x : V\ny : x + 3\nz : V * 9\nw : 0 - V";
  for (const fill of ["!_", "(1 / 0)"]) {
    const src = tpl.replaceAll("V", fill);
    assert.deepEqual(runLlvm(src, 15000, "x86-64").lines, interpreterLines(src, ["x", "y", "z", "w"]), fill);
  }
  const cond = "f : n ?\n\tV : 1\n\t2\nr : f 9";
  for (const fill of ["!_", "(1 / 0)"]) {
    assert.deepEqual(runLlvm(cond.replaceAll("V", fill), 15000, "x86-64").lines, ["2"], fill);
  }
});

test("llvm x86-64: the unit form carries the subject, and chains compose as on riscv64", { skip: toolSkipX64 }, () => {
  const src = [
    "x : 5",
    "a : 0 < x",
    "b : 1 <= x",
    "v : (0 < x) + 1",
    "y : 0 - 3",
    "c : 0 > y",
    "z : 7",
    "d : 5 < z",
    "e : 0 < 5",
    "m : 2",
    "k : 0 < m < 3",
    "n : 1 < x",
    "o : 1 > x",
  ].join("\n");
  const { lines, result } = runLlvm(src, 15000, "x86-64");
  assert.deepEqual(lines, interpreterLines(src, result.values));
  assert.deepEqual(lines, ["5", "5", "5", "6", "-3", "-3", "7", "5", "0", "2", "2", "1", "!_"]);
  const plain = runLlvm("m : 7\nw : 5 < m < 10", 15000, "x86-64");
  assert.deepEqual(plain.lines, ["7", "5"]);
  const unit = runLlvm("m : 7\nw : 0 < m < 10", 15000, "x86-64");
  assert.deepEqual(unit.lines, ["7", "7"]);
});

test("llvm x86-64: countdown erasure — erased and loop twins answer alike natively, and the closed form wraps as the loop wraps", { skip: toolSkipX64 }, () => {
  const shapes: { erased: string; twin: string; names: string[] }[] = [
    {
      erased: [
        "k: 42",
        "down: n a?",
        "\tn = 0: a",
        "\tdown (n - 1) (a + k + k)",
        "r0: down 0 0",
        "r1: down 1 0",
        "r2: down 2 0",
        "r7: down 7 0",
        "r1000: down 1000 0",
      ].join("\n"),
      twin: [
        "k: 42",
        "t0: 0", "t1: 1", "t2: 2", "t7: 7", "t1000: 1000",
        "down: n a?",
        "\tn = 0: a",
        "\tdown (n - 1) (a + k + k)",
        "r0: down (t0 + 0) 0",
        "r1: down (t1 + 0) 0",
        "r2: down (t2 + 0) 0",
        "r7: down (t7 + 0) 0",
        "r1000: down (t1000 + 0) 0",
      ].join("\n"),
      names: ["r0", "r1", "r2", "r7", "r1000"],
    },
    {
      erased: [
        "down: n a?",
        "\tn = 0: a",
        "\tdown (n - 1) (42 + a)",
        "r0: down 0 5",
        "r1: down 1 5",
        "r7: down 7 5",
      ].join("\n"),
      twin: [
        "t0: 0", "t1: 1", "t7: 7",
        "down: n a?",
        "\tn = 0: a",
        "\tdown (n - 1) (42 + a)",
        "r0: down (t0 + 0) 5",
        "r1: down (t1 + 0) 5",
        "r7: down (t7 + 0) 5",
      ].join("\n"),
      names: ["r0", "r1", "r7"],
    },
    {
      erased: [
        "down: n a?",
        "\tn = 0: a",
        "\tdown (n - 1) a",
        "r0: down 0 7",
        "r9: down 9 7",
      ].join("\n"),
      twin: [
        "t0: 0", "t9: 9",
        "down: n a?",
        "\tn = 0: a",
        "\tdown (n - 1) a",
        "r0: down (t0 + 0) 7",
        "r9: down (t9 + 0) 7",
      ].join("\n"),
      names: ["r0", "r9"],
    },
  ];
  for (const shape of shapes) {
    const erasedRun = runLlvm(shape.erased, 15000, "x86-64");
    assert.deepEqual(
      erasedRun.lines,
      interpreterLines(shape.erased, erasedRun.result.values),
      shape.erased,
    );
    assert.deepEqual(
      linesFor(shape.twin, shape.names, "x86-64"),
      linesFor(shape.erased, shape.names, "x86-64"),
    );
  }
  const idiom = [
    "m: [* 0,] [+ 42,]",
    "acc: 0 (m ((0 ~ 30) ' [1 ~ 30]))~",
    "r: [+] acc",
  ].join("\n");
  assert.deepEqual(runLlvm(idiom, 15000, "x86-64").lines, ["1260"]);
  const step = "a + 4611686018427387904";
  const erased = [
    "down: n a?",
    "\tn = 0: a",
    `\tdown (n - 1) (${step})`,
    "r3: down 3 0",
    "r4: down 4 0",
  ].join("\n");
  const twin = [
    "t3: 3", "t4: 4",
    "down: n a?",
    "\tn = 0: a",
    `\tdown (n - 1) (${step})`,
    "r3: down (t3 + 0) 0",
    "r4: down (t4 + 0) 0",
  ].join("\n");
  assert.deepEqual(runLlvm(erased, 15000, "x86-64").lines, ["-4611686018427387904", "0"]);
  assert.deepEqual(linesFor(twin, ["r3", "r4"], "x86-64"), ["-4611686018427387904", "0"]);
});

const HAS_OBJDUMP =
  spawnSync("llvm-objdump-18", ["--version"], { encoding: "utf8" }).status === 0;

test("llvm x86-64: the erased fn.down has no backward branch in the native binary", {
  skip: !HAS_CLANG || !HAS_OBJDUMP ? "clang and/or llvm-objdump-18 is not installed" : false,
}, () => {
  // The IR-level erasure pins are target-independent
  // (the module body is identical); this is the same
  // fact at the machine level for the native build.
  // fn.down carries internal linkage, so the backend
  // may inline it away entirely — absence from the
  // disassembly is the erasure completed, and the
  // run's answers pin that the computation itself
  // was not dropped with it. Where the symbol does
  // survive, inside its own address range no jump
  // goes backward — there is no loop. (A jump OUT of
  // the range, e.g. a sibling call to a memo getter,
  // is not a branch of the loop and is not counted.)
  const src = loopSource("k", 8, ["k: 42"], 10);
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header, undefined, "x86-64");
  const exe = buildElf(result.ir, "x86-64");
  const ran = execFileSync(exe, [], { encoding: "utf8", timeout: 60000 });
  assert.deepEqual(ran.trim().split("\n"), ["42", "3360"]);
  const out = execFileSync("llvm-objdump-18", ["-d", exe], { encoding: "utf8", timeout: 60000 });
  const lines = out.split("\n");
  const start = lines.findIndex((l) => l.includes("<fn.down>:"));
  if (start < 0) return; // inlined away: no loop remains to branch
  const startAddr = parseInt((lines[start] as string).split(" ")[0] as string, 16);
  let backward = 0;
  let instructions = 0;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i] as string;
    if (l.trim() === "" || /^\s*[0-9a-f]+ </.test(l)) break;
    const m = /^\s*([0-9a-f]+):\s+(?:[0-9a-f]{2} )+\s*([a-z0-9.]+)\s*(.*)$/.exec(l);
    if (m === null) continue;
    instructions++;
    if ((m[2] as string).startsWith("j")) {
      const t = /0x([0-9a-f]+)/.exec(m[3] as string);
      if (t !== null) {
        const targetAddr = parseInt(t[1] as string, 16);
        const addr = parseInt(m[1] as string, 16);
        if (targetAddr < addr && targetAddr >= startAddr) backward++;
      }
    }
  }
  assert.ok(instructions > 0, "fn.down disassembly was empty");
  assert.equal(backward, 0);
});

/* ------------------------------------------------------------------ */
/* Piece 5: heap sequences. Records live on a bump-allocated heap     */
/* (8-byte stride, never freed); a sequence value's pair carries the  */
/* record pointer. Construction drops void elements, gets and slices */
/* mirror the value stage, sequence answers print by shape            */
/* descriptor through the runtime's sequence printer, and the         */
/* recursive-walk idiom (head + open slice) compiles and runs.        */
/* ------------------------------------------------------------------ */

const seqPrograms: { label: string; src: string }[] = [
  {
    label: "literals and their printing, nested sequences included",
    src: [
      "a : [1 2 3]",
      "b : [10 (0 - 20) 300]",
      "c : [[1 2] [3 4]]",
      "d : [1 [2 3] 4]",
      "e : [[5]]",
      "f : [(1 2)]",
      "g : [[[1 2]]]",
    ].join("\n"),
  },
  {
    label: "gets: positions, one-keys, out-of-range, name and unit keys",
    src: [
      "a : [10 20 30 40]",
      "p0 : a ' 0",
      "p2 : a ' 2",
      "pm : a ' -1",
      "oob : a ' 4",
      "oobm : a ' -5",
      "one1 : a ' ~1",
      "oneb : a ' [2]",
      "onem : a ' ~-1",
      "oneo : a ' ~4",
      "nk : a ' zz",
      "uk : a ' _",
    ].join("\n"),
  },
  {
    label: "slices: open, bounded, descending, past the end",
    src: [
      "a : [10 20 30 40]",
      "s1 : a ' 1~",
      "s0 : a ' 0~",
      "s4 : a ' 4~",
      "b01 : a ' [0 ~ 1]",
      "b31 : a ' [3 ~ 1]",
      "b09 : a ' [0 ~ 9]",
      "b59 : a ' [5 ~ 9]",
      "bneg : a ' [-2 ~ -1]",
      "bdesc : a ' [-1 ~ -3]",
      "tail : a ' 1~",
      "head : tail ' 0",
      "u : (a ' 1~) ' 0",
    ].join("\n"),
  },
  {
    label: "gets on a scalar read it as a sequence of one",
    src: [
      "v : 7",
      "z : v ' 0",
      "o : v ' 1",
      "m : v ' -1",
      "one : v ' ~0",
      "os : v ' 0~",
      "os1 : v ' 1~",
      "bs : v ' [0 ~ 0]",
    ].join("\n"),
  },
  {
    label: "void elements drop; an all-void construction is void",
    src: [
      "a : [1 (1 / 0) 3]",
      "b : [(1 / 0) (2 / 0)]",
      "c : [1 (5 < 3) 3]",
      "d : [1 (1 / 0)]",
    ].join("\n"),
  },
  {
    label: "a bracket is a vessel; a bare construction splices",
    src: [
      "s : [1 2]",
      "v : [s 5]",
      "w : s 5",
      "vv : [s s]",
      "ww : s s",
    ].join("\n"),
  },
  {
    label: "functions over sequences: the recursive walk, builders, nested gets",
    src: [
      "sum : s ? (s ' 0) + (sum (s ' 1~))",
      "len : s ?",
      "\ts ' 1~ : 1 + (len (s ' 1~))",
      "\t1",
      "a : [1 2 3 4]",
      "t : sum a",
      "b : [7 8 9]",
      "l : len b",
      "swap : s ? [(s ' 1) (s ' 0)]",
      "sw : swap [10 20]",
      "mk : x ? [x (x + 1)]",
      "m : mk 5",
      "deep : x ? x ' 0 ' 1",
      "dp : deep [[1 2] [3 4]]",
    ].join("\n"),
  },
  {
    label: "sequence definitions are shared: aliases, vessels, slices of them",
    src: [
      "a : [1 2 3]",
      "b : a",
      "c : [a a]",
      "d : a ' 1~",
      "e : b ' 0",
    ].join("\n"),
  },
];

for (const target of ["riscv64", "x86-64"] as const) {
  test(`llvm: heap sequences match the value stage (${target})`, { skip: target === "riscv64" ? toolSkip : toolSkipX64 }, () => {
    for (const { label, src } of seqPrograms) {
      const { lines, result } = runLlvm(src, 30000, target);
      assert.deepEqual(lines, valueLines(src, result.values), `${label} (${target})`);
    }
  });
}

test("llvm: a sequence walk at a nontrivial size (1000 elements, both targets)", { skip: toolSkip }, () => {
  const big = Array.from({ length: 1000 }, (_, i) => i + 1).join(" ");
  const src = `sum : s ? (s ' 0) + (sum (s ' 1~))\nbig : [${big}]\ntot : sum big`;
  for (const target of ["riscv64", "x86-64"] as const) {
    const { lines, result } = runLlvm(src, 60000, target);
    assert.deepEqual(lines, valueLines(src, result.values), target);
    assert.equal(lines[lines.length - 1], "500500", target);
  }
});

test("llvm: sequence machinery in the IR — heap globals, the bump in a getter, descriptors, target parity", () => {
  const src = "a : [1 2 3]\nb : a\nc : [[1 2] [3 4]]";
  const { header } = deriveHeader(src);
  const riscv = compileProgramLlvm(src, header, undefined, "riscv64");
  assert.deepEqual(riscv.skipped, []);
  // The heap: an external area the target's
  // runtime provides, and the bump pointer in the
  // IR, initialized to the area.
  assert.ok(riscv.ir.includes("@sign_heap_area = external global [268435456 x i8], align 16"), riscv.ir);
  assert.ok(riscv.ir.includes("@sign_heap_ptr = internal global ptr @sign_heap_area"), riscv.ir);
  // A literal construction is a static constant
  // record (array-scan piece): its getter is the
  // invariant load alone and bumps nothing. The
  // nested construction still builds on the heap.
  assert.ok(riscv.ir.includes("@memo.a.record = private unnamed_addr constant [4 x i64]"), riscv.ir);
  assert.ok(!getterIr(riscv.ir, "a").includes("@sign_heap_ptr"), getterIr(riscv.ir, "a"));
  assert.ok(getterIr(riscv.ir, "c").includes("@sign_heap_ptr"), getterIr(riscv.ir, "c"));
  // The alias's getter builds nothing: it loads
  // the same static record's address.
  const getB = getterIr(riscv.ir, "b");
  assert.ok(!getB.includes("@sign_heap_ptr"), getB);
  assert.ok(getB.includes("load i64, ptr @memo.a.val, !invariant.load"), getB);
  // The nested answer's shape descriptor rides as
  // a string constant: exact of two exacts of two
  // scalars.
  assert.ok(riscv.ir.includes('c"E2:E2:nnE2:nn\\00"'), riscv.ir);
  // The module body below the target header is
  // byte-identical between targets, heap lines
  // included.
  const x64 = compileProgramLlvm(src, header, undefined, "x86-64");
  assert.equal(
    x64.ir.split("\n").slice(3).join("\n"),
    riscv.ir.split("\n").slice(3).join("\n"),
  );
});

test("llvm: sequence positions this slice does not read are refused by name", () => {
  const reasonsOf = (src: string) => {
    const { header } = deriveHeader(src);
    const { compiled, skipped } = compileProgramLlvm(src, header);
    return { compiled, reasons: new Map(skipped.map((s) => [s.name, s.reason])) };
  };
  // A sequence as an arithmetic or comparison
  // operand: the pair's value is a record pointer,
  // and this stage does not read records there.
  // (The WASM stage refuses the same positions by
  // kind; the value stage's one-item collapse —
  // `(a ' 1~) + 1` answering 3 for a two-element a
  // — is that stage's reading, and compiled stages
  // keep the record.)
  {
    const { compiled, reasons } = reasonsOf("a : [1 2]\nw : a + 1\nv : a < a\nu : (a ' 1~) + 1");
    assert.deepEqual(compiled, ["a"]);
    assert.equal(reasons.get("w"), "a sequence as an operand (a later piece)");
    assert.equal(reasons.get("v"), "a sequence as an operand (a later piece)");
    assert.equal(reasons.get("u"), "a sequence as an operand (a later piece)");
  }
  // A get whose target's shape is not known: the
  // parameter is fed both a sequence and a scalar,
  // so no single reading of the get exists.
  {
    const { compiled, reasons } = reasonsOf("f : x ? x ' 0\na : f [1 2]\nb : f 5");
    assert.deepEqual(compiled, []);
    assert.equal(reasons.get("f"), "a get on a value whose shape is not known (a later piece)");
    assert.equal(reasons.get("a"), "it stands on f, which is outside the slice");
    assert.equal(reasons.get("b"), "it stands on f, which is outside the slice");
  }
  // The same get in a function nobody calls is not
  // refused: with no call sites the parameter's
  // claim is vacuous (as the presence facts are),
  // and the body is read under the scalar claim.
  {
    const { compiled } = reasonsOf("f : x ? x ' 0");
    assert.deepEqual(compiled, ["f"]);
  }
  // A sequence answer whose element shapes mix a
  // scalar slot with a sequence slot cannot be
  // printed by descriptor, so it is refused rather
  // than misprinted.
  {
    const { compiled, reasons } = reasonsOf("a : [(1 < 2) [1 2] 3]");
    assert.deepEqual(compiled, []);
    assert.equal(reasons.get("a"), "a sequence answer whose element shapes are not known (a later piece)");
  }
  // A computed key is not a key this stage reads.
  {
    const { reasons } = reasonsOf("a : [1 2]\nw : a ' (1 + 0)");
    assert.equal(reasons.get("w"), "a computed key of ' (a later piece)");
  }
  // A recursive builder whose result nests one
  // level deeper per call has no finite shape
  // descriptor: the function itself compiles (its
  // body only builds records), but a definition
  // answering with its result is refused — the
  // claim is widened past the depth cap and no
  // descriptor can print it.
  {
    const { compiled, reasons } = reasonsOf("b : n ?\n\tn = 0 : [0]\n\t[n (b (n - 1))]\nr : b 3");
    assert.deepEqual(compiled, ["b"]);
    assert.equal(reasons.get("r"), "an answer whose shape is not known (a later piece)");
  }
  // A sequence into arithmetic through a parameter:
  // the call sites settle the parameter's shape,
  // and the operand is refused inside the function.
  {
    const { compiled, reasons } = reasonsOf("f : s ? s + 1\na : f [1 2]");
    assert.deepEqual(compiled, []);
    assert.equal(reasons.get("f"), "a sequence as an operand (a later piece)");
    assert.equal(reasons.get("a"), "it stands on f, which is outside the slice");
  }
});

/* ------------------------------------------------------------------ */
/* Piece 6: chars and strings. A char's pair carries its code point;   */
/* the shape analysis carries the birth (char / string / text /        */
/* birthless), and the runtime walker prints each answer as            */
/* printValue spells it. The corpus below is matched against the       */
/* value stage on both targets, as the sequence corpus is.             */
/* ------------------------------------------------------------------ */

const charPrograms: { label: string; src: string }[] = [
  {
    label: "char literals: the backslash form, 0u codes (incl. non-ASCII), the signed 0u Int",
    src: ["a : \\a", "b : 0u3042", "c : 0u61", "d : -0u61", "e : 0u1F600"].join("\n"),
  },
  {
    label: "char arithmetic births: one char side under + / - is a char, the rest read codes as Ints",
    src: [
      "a : \\a + 1",
      "b : \\a - \\b",
      "c : 97 - \\a",
      "d : \\a + \\b",
      "e : \\a * 2",
      "f : \\a / 2",
      "h : \\a + 1114015",
      "i : (1 / 0) + \\a",
      "j : \\a - 96",
      "k : \\a + (1 / 0)",
    ].join("\n"),
  },
  {
    label: "char comparisons: order by code, = by code across the mix, == birth-sensitive",
    src: [
      "a : \\a < \\b",
      "b : \\a = 97",
      "c : 97 = \\a",
      "d : \\a == 97",
      "e : \\a == \\a",
      "f : \\a < \\a",
      "g : (\\a < \\a) | \\b",
      "h : (5 < 3) | 9",
    ].join("\n"),
  },
  {
    label: "char void laws: a char-born void is survived, and rescued by a char",
    src: ["a : (\\a + 1114015) | \\z", "b : \\a + (1 / 0)", "c : (1 / 0) + \\a"].join("\n"),
  },
  {
    label: "string literals print backquoted at every length; an alias keeps the birth",
    src: ["s : `abc`", "e : ``", "one : `x`", "t : s", "u : `a b`", "uni : `あいう`", "astr : `😀a`"].join("\n"),
  },
  {
    label: "string gets and slices: positions answer chars, slices answer texts (the char at length 1)",
    src: [
      "s : `abc`",
      "a : s ' 0",
      "b : s ' -1",
      "c : s ' 3",
      "d : s ' [1]",
      "e : s ' ~1",
      "f : s ' (0 ~ 1)",
      "g : s ' (0 ~ 0)",
      "h : s ' 1~",
      "i : s ' (2 ~ 0)",
      "j : s ' 3~",
      "k : s ' (1 ~ 1)",
      "u : s ' (0 ~ 2)",
    ].join("\n"),
  },
  {
    label: "a char target answers itself at positions and one-keys, and !_ at every slice",
    src: ["a : \\a ' 0", "b : \\a ' 1", "c : \\a ' [0]", "d : \\a ' (0 ~ 0)", "e : \\a ' 0~", "f : \\a ' -1"].join("\n"),
  },
  {
    label: "slices of slices: a slice on a length-1 text is !_ (the target is a char there)",
    src: [
      "s : `abc`",
      "a : (s ' (0 ~ 0)) ' (0 ~ 0)",
      "b : (s ' (0 ~ 0)) ' 0",
      "c : (s ' 1~) ' (0 ~ 0)",
      "d : (s ' 1~) ' (0 ~ 1)",
      "e : (s ' (0 ~ 1)) ' (1 ~ 1)",
    ].join("\n"),
  },
  {
    label: "char sequences print as char forms — only the string birth prints as a string",
    src: [
      "v : [\\a \\b]",
      "w : [\\a 98]",
      "x : [\\a `bc`]",
      "y : [`a` \\b]",
      "z : v ' 0",
      "n : [[\\a \\b] [\\c]]",
      "m : [`ab` [\\x 1]]",
      "q : [[`q`]]",
      "uni : [0u1F600 0u3042]",
    ].join("\n"),
  },
  {
    label: "mixed constructions from known-present definitions keep their exact shapes",
    src: ["c : \\a", "s : `hi`", "a : [c 120]", "b : [s c]", "d : [c s]", "e : [c \\b]"].join("\n"),
  },
  {
    label: "text elements in homogeneous company print by the text rule",
    src: ["s : `abc`", "a : [(s ' (0 ~ 0)) (s ' (1 ~ 1))]", "b : [(s ' 1~) (s ' (0 ~ 1))]"].join("\n"),
  },
  {
    label: "strings through functions: identity, head, tail, a one-position slice",
    src: [
      "id : s ? s",
      "r : id `hey`",
      "head : s ? s ' 0",
      "h : head `hey`",
      "rest : s ? s ' 1~",
      "t : rest `hey`",
      "one : s ? s ' (0 ~ 0)",
      "o : one `hey`",
    ].join("\n"),
  },
  {
    label: "walks over a string's codes: sum, length, and a char count, recursing on slices",
    src: [
      "sum : s ?",
      "\ts ' 0 : ((s ' 0) * 1) + (sum (s ' 1~))",
      "\t0",
      "tot : sum `abc`",
      "len : s ?",
      "\ts ' 0 : 1 + (len (s ' 1~))",
      "\t0",
      "l : len `hello`",
      "cnt : s x ?",
      "\t(s ' 0) = x : 1 + (cnt (s ' 1~) x)",
      "\ts ' 0 : 0 + (cnt (s ' 1~) x)",
      "\t0",
      "n : cnt `banana` \\a",
    ].join("\n"),
  },
  {
    label: "builders over strings: a swap of positions, and a record of codes",
    src: [
      "swap : s ? [(s ' 1) (s ' 0)]",
      "w : swap `ab`",
      "codes : s ? [((s ' 0) * 1) ((s ' 1) * 1)]",
      "k : codes `ab`",
      "k2 : codes `a`",
    ].join("\n"),
  },
  {
    label: "char arithmetic over parameters, and a char carried through a countdown",
    src: [
      "bump : c ? c + 1",
      "r : bump \\a",
      "sh : c k ? c + k",
      "q : sh \\a 2",
      "id3 : c n ?",
      "\tn = 0 : c",
      "\tid3 c (n - 1)",
      "r3 : id3 \\a 3",
    ].join("\n"),
  },
];

for (const target of ["riscv64", "x86-64"] as const) {
  test(`llvm: chars and strings match the value stage (${target})`, { skip: target === "riscv64" ? toolSkip : toolSkipX64 }, () => {
    for (const { label, src } of charPrograms) {
      const { lines, result } = runLlvm(src, 30000, target);
      assert.deepEqual(lines, valueLines(src, result.values), `${label} (${target})`);
    }
  });
}

test("llvm: char and string positions this slice does not read are refused by name (piece 6)", () => {
  const reasonsOf = (src: string) => {
    const { header } = deriveHeader(src);
    const { compiled, skipped } = compileProgramLlvm(src, header);
    return { compiled, reasons: new Map(skipped.map((s) => [s.name, s.reason])) };
  };
  // A 0u spelling past the code points, or in the
  // surrogate gap, names no char.
  for (const bad of ["0u110000", "0uD800"]) {
    const { compiled, reasons } = reasonsOf(`z : ${bad}`);
    assert.deepEqual(compiled, []);
    assert.equal(reasons.get("z"), "a 0u literal whose code point no char can stand for");
  }
  // An order comparison between a char and a
  // number: the value stage has not read the mix
  // (its `=` and `==` read a char by its code, and
  // those compile — see the corpus). The unit
  // spellings are the same mix.
  for (const src of ["m : \\a < 98", "m : 0 < \\b", "m : 1 <= \\b"]) {
    const { compiled, reasons } = reasonsOf(src);
    assert.deepEqual(compiled, []);
    assert.equal(reasons.get("m"), "an order comparison of a char with a number is outside the slice (a later piece)", src);
  }
  // A string as an operand — arithmetic, order,
  // and equality alike (the value stage compares
  // strings lexicographically; this slice does not
  // read them there yet).
  for (const src of ["q : `ab` + 1", "q : `a` < `b`", "q : `ab` = `ab`"]) {
    const { compiled, reasons } = reasonsOf(src);
    assert.deepEqual(compiled, []);
    assert.equal(reasons.get("q"), "a string as an operand (a later piece)", src);
  }
  // A `|` joining a char-born side and a
  // number-born side: the answer may bear either
  // birth, and no descriptor prints both.
  for (const src of ["g : (5 < 3) | \\a", "h : \\b | 5"]) {
    const { compiled, reasons } = reasonsOf(src);
    assert.deepEqual(compiled, []);
    assert.equal(reasons.get(src[0] as string), "an answer whose shape is not known (a later piece)", src);
  }
  // The birthless join itself: a string rescued by
  // one of its own slices may bear either birth.
  {
    const { compiled, reasons } = reasonsOf("s : `abc`\ny : s ' (5 ~ 9)\nz : y | s");
    assert.deepEqual(compiled, ["s", "y"]);
    assert.equal(reasons.get("z"), "an answer whose shape is not known (a later piece)");
  }
  // Char arithmetic over a get: the get may be
  // void, and then the surviving side — a number —
  // is the answer, so the answer's birth is not
  // statically a char. The function compiles; a
  // definition answering with its result does not.
  {
    const { compiled, reasons } = reasonsOf("bump : s ?\n\ts ' 0 : (s ' 0) + 1\n\t0u0\nb1 : bump `abc`");
    assert.deepEqual(compiled, ["bump"]);
    assert.equal(reasons.get("b1"), "an answer whose shape is not known (a later piece)");
  }
  // A construction mixing births over a
  // possibly-void item: the item may drop, so no
  // exact shape stands, and the births do not join
  // into a printable element claim.
  {
    const { compiled, reasons } = reasonsOf("s : `abc`\nm : [s ' (0 ~ 0) 120]");
    assert.deepEqual(compiled, ["s"]);
    assert.equal(reasons.get("m"), "a sequence answer whose element shapes are not known (a later piece)");
  }
  // A countdown whose update is char-born: the
  // update's presence turns on each turn's
  // code-point validity, so the update is never
  // known present, the recursive call may answer
  // a partial function, and the binding law
  // refuses the function (the countdown erasure
  // declines the same shape for the same reason).
  {
    const { compiled, reasons } = reasonsOf("down : n a ?\n\tn = 0 : a\n\tdown (n - 1) ((a * 1) + \\a)\nr : down 3 \\a");
    assert.deepEqual(compiled, []);
    assert.equal(
      reasons.get("down"),
      "a call whose argument may be void may answer a function value, which is outside the slice (a later piece)",
    );
  }
  // A recursive builder over a string, whose
  // recursive call would be stored into the
  // record it builds: the binding law's standing
  // boundary, refused as it is over sequences.
  {
    const { compiled, reasons } = reasonsOf("b : s ?\n\ts ' 1~ : [(s ' 0) (b (s ' 1~))]\n\t[s ' 0]\nr : b `abc`");
    assert.deepEqual(compiled, []);
    assert.equal(
      reasons.get("b"),
      "a call whose argument may be void may answer a function value, which is outside the slice (a later piece)",
    );
  }
});

test("llvm: the char and string machinery in the IR — the char printer declared, descriptors for each birth", () => {
  const src = "c : \\a\ns : `ab`\nt : s ' 1~\nw : [(s ' 0) (s ' 1)]";
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header, undefined, "riscv64");
  assert.deepEqual(result.skipped, []);
  assert.ok(result.ir.includes("declare void @sign_print_char(i64, i32)"), result.ir);
  // The entry routes the char definition to the
  // char printer and the record definitions to
  // the walker under their descriptors: `t` the
  // string, `x` its slice (a text), `Sc` a
  // homogeneous sequence of chars.
  assert.ok(result.ir.includes("call void @sign_print_char(i64"), result.ir);
  const descs = [...result.ir.matchAll(/c"([a-zA-Z0-9:]+)\\00"/g)].map((m) => m[1]);
  assert.ok(descs.includes("t"), JSON.stringify(descs));
  assert.ok(descs.includes("x"), JSON.stringify(descs));
  assert.ok(descs.includes("Sc"), JSON.stringify(descs));
  // The module body below the header stays
  // byte-identical between targets, as before.
  const x64 = compileProgramLlvm(src, header, undefined, "x86-64");
  assert.equal(x64.ir.split("\n").slice(3).join("\n"), result.ir.split("\n").slice(3).join("\n"));
});

// Piece 7: parameter pattern seats. A bracket
// mouth takes its argument whole (R35: no spread
// at a bracket seat) and the entry prologue
// projects it positionally: a missing element
// binds the void pair, a spread binds the rest
// (zero items the void pair, one item the element
// itself, more a fresh record — the compiled
// stages keep a length-1 record, the absorbed
// divergence), a nested pattern projects its
// element again (a scalar element as a length-1).
// Every program below was measured against the
// value stage first; the answers are derived
// from the interpreter by runLlvm itself.
const patternPrograms: ReadonlyArray<readonly [string, string]> = [
  // Positional destructuring.
  ["destructuring", "f : [a b] ? a + (b * 10)\nr : f [3 4]"],
  // A short argument: the missing name reads as
  // void, and the surviving-side law carries the
  // body (c * 100 answers 100).
  ["short argument", "f : [a b c] ? a + (b * 10) + (c * 100)\nr : f [3 4]"],
  // A short argument arriving as a record built
  // by a slice, not a written vessel.
  ["short record from a slice", "s : [7 8 9]\nf : [a b c] ? a + (b * 10) + (c * 100)\nr : f (s ' [0 ~ 1])"],
  // A scalar argument lifts as a length-1: the
  // first name binds it, the rest are void.
  ["scalar argument", "f : [a b] ? a + (b * 10)\nr : f 3"],
  ["pattern over zero", "f : [x xs] ? x + 1\nr : f 0"],
  // A long argument: elements past the pattern
  // are not read.
  ["long argument", "f : [a b] ? a + (b * 10)\nr : f [3 4 5 6]"],
  // A void element inside the sequence drops at
  // construction, so the positions shift before
  // the seat ever sees them.
  ["void element shifts positions", "f : [a b c] ? a + (b * 10) + (c * 100)\nr : f [3 (1 / 0) 5]"],
  // A wholly void argument binds nothing (the
  // binding law): the definition holds the
  // function itself, which the boundary reports.
  ["void argument holds the function", "f : [a b] ? a + b\nr : f (1 / 0)"],
  // Bare arguments collect into the one mouth.
  ["bare arguments collect", "f : [a b] ? a + (b * 10)\nr : f 3 4"],
  // The spread: the rest as a sequence, as one
  // element, and as nothing.
  ["spread rest, many", "f : [a ~t] ? t\nr : f [1 2 3]"],
  ["spread rest, one", "g : [a ~t] ? t ' 0\nr : g [1 2]"],
  ["spread rest, none", "f : [a b ~t] ? (t ' 0) | 7\nr : f [1 2]"],
  // A pattern over a string projects its chars;
  // a spread over a string binds a sequence of
  // chars, never a string.
  ["string pattern", "f : [a b] ? a + b\nr : f `ab`"],
  ["spread over a string", "f : [x ~xs] ? xs\nr : f `abc`"],
  // Nested patterns: over a record element, over
  // a scalar element (read as a length-1), and
  // one level down again.
  ["nested pattern", "f : [[a b] c] ? a + (b * 10) + (c * 100)\nr : f [[3 4] 5]"],
  ["nested pattern over a scalar element", "f : [[a b] c] ? a + (b * 10) + (c * 100)\nr : f [3 5]"],
  ["nested pattern, one mouth", "f : [[a b]] ? a + (b * 10)\nr : f [[[7] 8]]"],
  ["nested spread", "f : [a [~t] ~tl] ? t\nr : f [1 [2 3] 4 5]"],
  // The bundle's cell-taking shape: both halves
  // of a construction-built cell bound by nested
  // spreads.
  ["cell halves", "headC : [[~h] [~t] ~tl] ? h\nr : headC [[10 20] [30] 40]"],
  // A cons cell read one level: head and tail
  // element as separate definitions.
  ["cell head and tail element", "hd : [x xs] ? x\ntl : [x xs] ? xs ' 0\nc : [9 [8 7]]\na : hd c\nb : tl c"],
  // A pattern seat beside plain name seats, in
  // the seats form and in the parameter block.
  ["pattern beside name seats", "h : x [a b] ? x + a + (b * 10)\nr : h 1 [3 4]"],
  ["parameter block bracket row", "h :\n\t\t[x y]\n\t\tz\n\t? x + y + z\nr : h [3 4] 10"],
  ["parameter block bracket row, short", "h :\n\t\t[x y]\n\t\tz\n\t? x + y + z\nr : h [3] 10"],
  // A pattern mouth fed by a sequence-valued
  // name, and a spread's record handed on to
  // another pattern function.
  ["pattern over a sequence name", "f : [a ~xs] ? xs ' 0\ns : [1 2 3]\nr : f s"],
  ["spread handed to a pattern function", "g : [a b] ? a + (b * 10)\nf : [x ~t] ? g t\nr : f [0 3 4]"],
  // Two pattern mouths.
  ["two pattern mouths", "f : [a b] [c d] ? a + b + c + d\nr : f [1 2] [3 4]"],
  // The walkers: recursion at an operator
  // position over the spread's rest.
  ["spread walk, sum", "sum : [x ~xs] ?\n\txs ' 0 : x + (sum xs)\n\tx\nr : sum [1 2 3 4]"],
  ["spread walk, length", "len : [x ~xs] ?\n\txs ' 0 : 1 + (len xs)\n\t1\nr : len [5 6 7]"],
];

for (const target of ["riscv64", "x86-64"] as const) {
  test(`llvm: pattern seats match the value stage (${target})`, { skip: target === "riscv64" ? toolSkip : toolSkipX64 }, () => {
    for (const [label, source] of patternPrograms) {
      const { lines, result } = runLlvm(source, undefined, target);
      assert.deepEqual(lines, valueLines(source, result.values), label);
    }
  });
}

test("llvm: pattern-seat walks at depth (1000 elements, both targets)", { skip: toolSkip }, () => {
  const big = Array.from({ length: 1000 }, (_, i) => i + 1).join(" ");
  const source = `sum : [x ~xs] ?\n\txs ' 0 : x + (sum xs)\n\tx\nlen : [x ~xs] ?\n\txs ' 0 : 1 + (len xs)\n\t1\nbig : [${big}]\ntot : sum big\nn : len big`;
  for (const target of ["riscv64", "x86-64"] as const) {
    if (target === "x86-64" && toolSkipX64) continue;
    const { lines, result } = runLlvm(source, 120_000, target);
    assert.deepEqual(lines, valueLines(source, result.values), target);
  }
});

test("llvm: pattern-seat positions this slice does not read are refused by name (piece 7)", () => {
  const reasonsOf = (src: string) => {
    const { header } = deriveHeader(src);
    const { compiled, skipped } = compileProgramLlvm(src, header);
    return { compiled, reasons: new Map(skipped.map((s) => [s.name, s.reason])) };
  };
  const PATTERN_SHAPE = "a pattern seat over a value whose shape is not known (a later piece)";
  const SPREAD = "a sequence argument that would spread over the callee's name seats is outside the slice (a later piece)";
  const PARTIAL = "a call whose argument may be void may answer a function value, which is outside the slice (a later piece)";
  // R35: a sequence argument at a name seat of a
  // multi-mouth function SPREADS in the value
  // stage (g [1 2] 3 answers `2 3` there). This
  // stage used to compile the call as if the
  // sequence landed whole on the first mouth —
  // a live miscompile, answering 3. It is now
  // refused by name wherever the landing mouths
  // (after the binding law's compression) include
  // a spreading one: written vessels, sequence-
  // valued names, sequences shifted left by a
  // void argument, and the rows form alike.
  {
    const { compiled, reasons } = reasonsOf("g : a b ? b\nr : g [1 2] 3");
    assert.deepEqual(compiled, ["g"]);
    assert.equal(reasons.get("r"), SPREAD);
  }
  {
    const { compiled, reasons } = reasonsOf("s : [1 2]\nh : x y ? y ' 0\nr : h s 3");
    assert.deepEqual(compiled, ["s", "h"]);
    assert.equal(reasons.get("r"), SPREAD);
  }
  {
    const { compiled, reasons } = reasonsOf("h : x y ? y ' 0\nr : h (1 / 0) [1 2]");
    assert.deepEqual(compiled, ["h"]);
    assert.equal(reasons.get("r"), SPREAD);
  }
  {
    const { compiled, reasons } = reasonsOf("h :\n\t\tx\n\t\ty\n\t? y ' 0\nr : h [3 4] [5 6]");
    assert.deepEqual(compiled, ["h"]);
    assert.equal(reasons.get("r"), SPREAD);
  }
  // The spread runs up to a bracket seat without
  // crossing it: here the first sequence would
  // spread over the name seat x (the bracket seat
  // behind it takes the NEXT element whole in the
  // value stage — `17 [5 6]`), so the call is
  // refused for the spread at x already.
  {
    const { compiled, reasons } = reasonsOf("h : x [a b] ? a + (b * 10)\nr : h [3 4] [5 6]");
    assert.deepEqual(compiled, ["h"]);
    assert.equal(reasons.get("r"), SPREAD);
  }
  // A pattern mouth fed both a record and a
  // scalar (a one-term bracket IS the scalar)
  // has no claim: the pair carries no tag to read
  // the two apart in the prologue.
  {
    const { compiled, reasons } = reasonsOf("f : [a b] ? a + b\nr1 : f [1 2]\nr2 : f 3");
    assert.deepEqual(compiled, []);
    assert.equal(reasons.get("f"), PATTERN_SHAPE);
  }
  {
    const { compiled, reasons } = reasonsOf("f : [a b] ? a\nr1 : f `ab`\nr2 : f [1 2]");
    assert.deepEqual(compiled, []);
    assert.equal(reasons.get("f"), PATTERN_SHAPE);
  }
  // The Int-0-terminated cons walk: the tail
  // position holds a cell at some calls and the
  // Int 0 terminator at others — a record-or-
  // scalar union no positional claim covers, so
  // the seat is refused by name. (The walk over a
  // flat sequence through the spread compiles;
  // see the corpus.) The bare-tail form of the
  // same walk is refused one pass earlier, by the
  // binding law: its tail call's argument is a
  // pattern-bound name, never provably present,
  // so the call may answer the function itself.
  {
    const { compiled, reasons } = reasonsOf("sum : [x xs] ?\n\txs = 0 : x\n\tx + (sum xs)\nr : sum [1 [2 [3 0]]]");
    assert.deepEqual(compiled, []);
    assert.equal(reasons.get("sum"), PATTERN_SHAPE);
    assert.equal(reasons.get("r"), "an answer whose shape is not known (a later piece)");
  }
  {
    const { compiled, reasons } = reasonsOf("sum : [x xs] ?\n\txs = 0 : x\n\tsum xs\nr : sum [1 [2 [3 0]]]");
    assert.deepEqual(compiled, []);
    assert.equal(reasons.get("sum"), PARTIAL);
  }
  // A self-call at an answer site whose arguments
  // are rebuilt from pattern-bound names: the
  // result's presence cannot be proven (the proof
  // would need the pattern names present, which
  // the conservative scope never claims), so the
  // binding law refuses it — the same posture as
  // a slice-argument tail call at a plain seat.
  {
    const { compiled, reasons } = reasonsOf("sw : [a b] n ?\n\tn = 0 : a\n\tsw [b a] (n - 1)\nr : sw [1 2] 3");
    assert.deepEqual(compiled, []);
    assert.equal(reasons.get("sw"), PARTIAL);
  }
  // A nested pattern whose element position is a
  // record at one call site and a scalar at
  // another: the nested names claim nothing, and
  // the body's arithmetic refuses them.
  {
    const { compiled, reasons } = reasonsOf("f : [[a b] c] ? a + (b * 10) + (c * 100)\nr1 : f [[3 4] 5]\nr2 : f [3 5]");
    assert.deepEqual(compiled, []);
    assert.equal(reasons.get("f"), "a value of unknown shape as an operand (a later piece)");
  }
  // A defaulted name row beside a bracket row:
  // defaults stay outside the slice (the measured
  // reader fact is that a bracket row itself
  // cannot carry one), so the definition is
  // refused with the standing reason, and the
  // short call with it.
  {
    const { compiled, reasons } = reasonsOf("h :\n\t\t[x y]\n\t\tz : 100\n\t? x + y + z\nr : h [3 4]");
    assert.deepEqual(compiled, []);
    assert.equal(reasons.get("h"), "a parameter default is outside the slice (a later piece)");
    // The short call is a partial application
    // definition since piece 15; it stands on the
    // refused h.
    assert.equal(reasons.get("r"), "it stands on h, which is outside the slice");
  }
  // An alias of a pattern function is a function
  // definition since piece 15 — the alias
  // generates as the direct form, pattern seat
  // and all.
  {
    const { compiled, reasons } = reasonsOf("f : [a b] ? a + b\ng : f\nr : g [3 4]");
    assert.deepEqual(compiled, ["f", "g", "r"]);
    assert.equal(reasons.size, 0);
  }
});

/* ------------------------------------------------------------------ */
/* Row-level calls (piece 8). The reader folds a
 * row's terms into a call only as far as the
 * callee's arity is known at read time; a call
 * on a definition the reader has not reached
 * yet — the self-host bundle's dominant form,
 * `lenGo1 s i` and its kin — stands in the tree
 * as a construction whose first item is a
 * shorter application. A type header carries
 * each function's mouths with it, so under the
 * header (the .st reading) the same rows fold
 * into the full chains: the header reading is
 * the language's reading of these programs.
 * This stage completes the chains itself, from
 * the program's own definitions, so a program
 * compiles WITHOUT a header to the calls the
 * header reading makes. The corpus below is
 * therefore compiled with no header at all, and
 * its answers are the value stage's answers
 * under the derived header. */

/** Compile with NO header — the reading piece 8
 *  completes — build, run, and return the lines
 *  plus the compile result. */
function runLlvmNoHeader(
  source: string,
  timeout = 15_000,
  target: LlvmTarget = "riscv64",
): { lines: string[]; result: ReturnType<typeof compileProgramLlvm> } {
  const result = compileProgramLlvm(source, undefined, undefined, target);
  assert.deepEqual(
    result.skipped,
    [],
    `expected no skips, got ${JSON.stringify(result.skipped)}`,
  );
  const elf = buildElf(result.ir, target);
  return { lines: runBinary(elf, target, timeout), result };
}

/** The value stage's answers for `names`, read
 *  under the derived header — the full-knowledge
 *  reading the no-header compilation must agree
 *  with. A function value is spelled `!_`, as at
 *  every boundary. */
function headerValueLines(source: string, names: readonly string[]): string[] {
  const { header } = deriveHeader(source);
  const { values } = evaluateProgram(source, { header });
  const byName = new Map<string, string>();
  for (const v of values) {
    const name = (v.text.split(" : ")[0] as string).split(":")[0]?.trim() as string;
    if (v.notYet !== undefined || v.value === undefined) continue;
    byName.set(name, v.value.type === "fn" ? "!_" : printValue(v.value));
  }
  return names.map((n) => {
    const s = byName.get(n);
    assert.ok(s !== undefined, `the value stage has no answer for ${n}`);
    return s;
  });
}

function reasonsOfNoHeader(source: string): { compiled: readonly string[]; reasons: Map<string, string> } {
  const result = compileProgramLlvm(source);
  return {
    compiled: result.compiled,
    reasons: new Map(result.skipped.map((s) => [s.name, s.reason] as const)),
  };
}

const ROW_CALL_PROGRAMS: { label: string; source: string }[] = [
  {
    // The parent's stub case, and the seats-form
    // and plain callees called in bare form —
    // forward, so the reader leaves constructions
    // and this stage completes them. p1 is a
    // pattern-form callee called forward: its one
    // seat takes the first term only and the rest
    // stack — the header reading, which traces a
    // pattern definition as a plain one-arrow
    // type and so carries no seat form to gather
    // with (the gathered reading of a bare
    // pattern call is the reader's own, for a
    // callee already defined: the next program);
    // p3 is the same stacked reading with a value
    // in front of the head; x is the plain form
    // with a value in front.
    label: "stub, bare seats and stacked pattern calls",
    source: [
      "lenGo : [~s] i ?",
      "\tstub s i",
      "stub : [~s] i ?",
      "\ti + 100",
      "r : lenGo [7 8] 5",
      "p1 : pick 3 4",
      "p2 : duo 5 6",
      "p3 : [9 pick 1 5]",
      "pick : [a b] ?",
      "\ta + (b * 10)",
      "duo : a b ?",
      "\ta * 10 + b",
      "x : [7 duo 1 5]",
      // A value definition's name at a
      // construction's head stays a construction.
      "v : 7",
      "x2 : [v 1 2]",
    ].join("\n"),
  },
  {
    // A pattern-form callee defined ABOVE its
    // bare call: the reader itself gathers the
    // following terms into the seat's one
    // argument (the seat-stage reading), with or
    // without a header — the tree reaches this
    // stage already gathered, and completion
    // has nothing to do. q2 is the same call
    // inside a construction, a value in front.
    label: "a pattern-seat callee already defined: the reader gathers",
    source: [
      "pick : [a b] ?",
      "\ta + (b * 10)",
      "q1 : pick 3 4",
      "q2 : [9 pick 1 5]",
    ].join("\n"),
  },
  {
    // The binding law in bare form: the void
    // item among the terms completion gathers
    // binds nothing, the present items bind in
    // order — v2's gathered call leaves a mouth
    // open, so the definition holds the partial
    // function and answers as the void pair;
    // v3's void item stands behind the completed
    // call, stacks, and drops at the construction
    // (the same shape with the partial function
    // stacked instead is refused — see the
    // refusals below).
    label: "void-item compression in bare form",
    source: [
      "v2 : f 1 (1 / 0) 3",
      "v3 : g 1 3 (1 / 0)",
      "f : a b c ?",
      "\t(a * 100) + ((b * 10) + c)",
      "g : a b ?",
      "\t(a * 10) + b",
    ].join("\n"),
  },
  {
    // A countdown in the bundle's bare style:
    // the entry call and the wrapper's call are
    // both forward bare rows; the self-call is
    // bracketed, as the bundle writes it.
    label: "countdown in bare style",
    source: [
      "d : down 500 0",
      "wrap : n ?",
      "\tdown n 0",
      "w : wrap 300",
      "down : n a ?",
      "\tn = 0 : a",
      "\tdown (n - 1) (a + 1)",
    ].join("\n"),
  },
  {
    // The bundle's own shapes, as far as this
    // stage's presence discipline carries them:
    // the len-style chunk walker of tools.sn (a
    // chunk row, then single steps — lenGo and
    // lenGo1 folded into one definition, since
    // the bare handoff between two walkers is
    // refused by the presence discipline, pinned
    // below), its recursive calls standing under
    // `+`, the absorbing position this stage's
    // proofs cover; and push / headC / tailC /
    // headW verbatim from tools.sn, with headC
    // called at the boundary. (The walkers that
    // pass a call result onward — countCGo's
    // bare recursion over (tailC cell), findGo —
    // meet the presence discipline, not the call
    // reading; see the refusals.)
    label: "the bundle's walkers — len-style, headC/tailC verbatim",
    source: [
      "r : walk [1 2 3 4 5 6 7 8 9 10]",
      "walk : [~s] ?",
      "\t(s ' 4) : 4 + (walk (s ' 4~))",
      "\t(s ' 1) : 1 + (walk (s ' 1~))",
      "\t(s ' 0) : 1",
      "\t0",
      "push : [~acc] x ?",
      "\tacc [x]",
      "#headC : [[~h] [~t] ~tl] ?",
      "\th",
      "#tailC : [h [~t] ~tl] ?",
      "\tt ' 0 : t",
      "\t((push [0] 0) ' 1~)",
      "#headW : [w [~t] ~tl] ?",
      "\tw",
      "h1 : headC [[10] [[20] [[30] 0]]]",
    ].join("\n"),
  },
];

for (const { label, source } of ROW_CALL_PROGRAMS) {
  test(`llvm row-level calls: ${label} (riscv64)`, () => {
    const { lines, result } = runLlvmNoHeader(source, 30_000, "riscv64");
    assert.deepEqual(lines, headerValueLines(source, result.values));
  });
  test(`llvm row-level calls: ${label} (x86-64)`, () => {
    const { lines, result } = runLlvmNoHeader(source, 30_000, "x86-64");
    assert.deepEqual(lines, headerValueLines(source, result.values));
  });
}

test("llvm row-level calls: the headline answers, spelled out", () => {
  // The stub case: stub s i completes to the
  // two-mouth call, and the answer is 105.
  const stub = ROW_CALL_PROGRAMS[0]!.source;
  assert.deepEqual(runLlvmNoHeader(stub, 30_000, "riscv64").lines, ["105", "13 4", "56", "9 11 5", "7 15", "7", "7 1 2"]);
  assert.deepEqual(runLlvmNoHeader(stub, 30_000, "x86-64").lines, ["105", "13 4", "56", "9 11 5", "7 15", "7", "7 1 2"]);
  // The gathered reading, the callee defined
  // above the call: 43, and [9 51] inside the
  // construction.
  const gathered = ROW_CALL_PROGRAMS[1]!.source;
  assert.deepEqual(runLlvmNoHeader(gathered, 30_000, "riscv64").lines, ["43", "9 51"]);
  // The walkers: the length is 10, and headC of
  // the first cell is its head record, [10].
  const walkers = ROW_CALL_PROGRAMS[4]!.source;
  assert.deepEqual(runLlvmNoHeader(walkers, 30_000, "riscv64").lines, ["10", "10"]);
});

test("llvm row-level calls: completion makes the no-header module the header module", () => {
  // For these programs the completed trees are
  // the header reading's trees, so the emitted
  // module is the header compilation's module,
  // line for line below the target header.
  const stub = ROW_CALL_PROGRAMS[0]!.source;
  const { header } = deriveHeader(stub);
  const withHeader = compileProgramLlvm(stub, header, undefined, "riscv64");
  const without = compileProgramLlvm(stub, undefined, undefined, "riscv64");
  assert.deepEqual(without.skipped, []);
  assert.deepEqual(withHeader.skipped, []);
  assert.equal(without.ir, withHeader.ir);
});

test("llvm row-level calls: the refusals kept, by name", () => {
  // A written partial application is a function
  // definition (piece 15), forward as backward:
  // one term after the name is a bare application,
  // not a construction, and completion never
  // extends a call the program wrote short — the
  // remaining mouth is the definition's own.
  {
    const { compiled, reasons } = reasonsOfNoHeader("u : h 3\nh : a b ?\n\ta + b");
    assert.deepEqual(compiled, ["u", "h"]);
    assert.equal(reasons.size, 0);
  }
  // A completed call that over-applies: the
  // chain fills, the trailing item stacks, and
  // the call may answer the partial function
  // under the binding law — refused with the
  // standing reason, as in the bracketed form.
  {
    const { compiled, reasons } = reasonsOfNoHeader("w : h (1 / 0) 4 5\nh : a b ?\n\ta + b");
    assert.deepEqual(compiled, ["h"]);
    assert.equal(reasons.get("w"), "a call whose argument may be void may answer a function value, which is outside the slice (a later piece)");
  }
  // A function term among the following items
  // stops the absorption: `f 1 g 2` is not
  // `f 1 (g 2)` — under full knowledge the row
  // reads as a composition — so the construction
  // stands and its partial head is refused as
  // the partial application it is.
  {
    const { compiled, reasons } = reasonsOfNoHeader("r : f 1 g 2\nf : a b ?\n\t(a * 10) + b\ng : x ?\n\tx + 100");
    assert.deepEqual(compiled, ["f", "g"]);
    assert.equal(reasons.get("r"), "a call whose argument count differs from the definition's is outside the slice (a later piece)");
  }
  // A point-free term stops the absorption the
  // same way.
  {
    const { compiled, reasons } = reasonsOfNoHeader("r : f 1 [+ 2]\nf : a b ?\n\t(a * 10) + b");
    assert.deepEqual(compiled, ["f"]);
    assert.equal(reasons.get("r"), "a call whose argument count differs from the definition's is outside the slice (a later piece)");
  }
  // A pattern-form callee's forward call is
  // never completed (its seat takes the first
  // term, the rest stack — the header reading);
  // a point-free term among the stacked items
  // is refused as the function term it is.
  {
    const { compiled, reasons } = reasonsOfNoHeader("r : pick 3 [+ 2]\npick : [a b] ?\n\ta + b");
    assert.deepEqual(compiled, ["pick"]);
    assert.equal(reasons.get("r"), "a point-free form is outside the slice (a later piece)");
  }
  // A gathered call whose void item compresses
  // to a partial function, with a further item
  // stacked behind it: the function would be
  // stored into the construction — refused, as
  // in the bracketed form. (The same call as a
  // definition's whole body compiles, answering
  // as the void pair: see v2 in the corpus.)
  {
    const { compiled, reasons } = reasonsOfNoHeader("v1 : f 1 (1 / 0) 3 4\nf : a b c ?\n\t(a * 100) + ((b * 10) + c)");
    assert.deepEqual(compiled, ["f"]);
    assert.equal(reasons.get("v1"), "a call whose argument may be void may answer a function value, which is outside the slice (a later piece)");
  }
  // The bundle's walker recursion, read as the
  // call it is and refused by the PRESENCE
  // discipline, not the call reading: countCGo's
  // bare branch-value call carries (tailC cell),
  // whose presence this stage's proofs do not
  // cover, so the call may answer a function.
  // Completion's work is visible in the refusal
  // moving here from the argument count.
  {
    const src = [
      "countC : [~cell] ?",
      "\tcountCGo cell 0",
      "countCGo : [~cell] n ?",
      "\t(cell ' 1) : countCGo (tailC cell) (n + 1)",
      "\tn",
      "push : [~acc] x ?",
      "\tacc [x]",
      "#tailC : [h [~t] ~tl] ?",
      "\tt ' 0 : t",
      "\t((push [0] 0) ' 1~)",
    ].join("\n");
    const { compiled, reasons } = reasonsOfNoHeader(src);
    assert.deepEqual(compiled, ["push", "tailC"]);
    assert.equal(reasons.get("countCGo"), "a call whose argument may be void may answer a function value, which is outside the slice (a later piece)");
    assert.equal(reasons.get("countC"), "it stands on countCGo, which is outside the slice");
  }
});

test("llvm: pattern seats in the IR — one pair per mouth, the prologue reads the record's slots", () => {
  const src = "f : [a b] ? a + (b * 10)\ng : [a b] [c d] ? a + b + c + d\nr : f [3 4]\ns : g [1 2] [3 4]";
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header, undefined, "riscv64");
  assert.deepEqual(result.skipped, []);
  // A pattern mouth is ONE mouth: the signature
  // carries one pair for it, however many names
  // the pattern binds.
  assert.ok(fnIr(result.ir, "f").startsWith("define internal %pair @fn.f(i64 %a0.v, i32 %a0.p)"), fnIr(result.ir, "f"));
  assert.ok(fnIr(result.ir, "g").startsWith("define internal %pair @fn.g(i64 %a0.v, i32 %a0.p, i64 %a1.v, i32 %a1.p)"), fnIr(result.ir, "g"));
  // The prologue reads the argument record's
  // slots (a getelementptr walk and loads)
  // before the body's arithmetic.
  const body = fnIr(result.ir, "f");
  assert.ok(body.includes("getelementptr i64, ptr"), body);
  assert.ok(body.includes("load i64"), body);
  // The module body below the header stays
  // byte-identical between targets, as before.
  const x64 = compileProgramLlvm(src, header, undefined, "x86-64");
  assert.equal(x64.ir.split("\n").slice(3).join("\n"), result.ir.split("\n").slice(3).join("\n"));
});

/* Piece 11: the -O3 contract. The designer's
 * specification (2026-12-10): under -O3, mouths
 * do not inspect `!_` — 「毎回、口で !_ を見なくて
 * すむから早くなる。仕方ない。-O3 オプションの
 * 場合の仕様という事で」. Absence is described
 * inside the conditional branching (a void
 * condition falls through, a void arm falls
 * through, an all-miss block answers `!_`), so it
 * is delivered by control flow and never needs
 * inspection at a mouth. Internal definitions are
 * bare unconditionally (piece 9's twin shape with
 * no eligibility gate and no wrapper), calls
 * always run with the carried arguments and claim
 * their result present, and a comparison's truth
 * is the plain icmp with no operand-presence
 * fold. Inside a body the local pair machinery
 * stands — that machinery is the branching
 * delivering absence. The surface (value
 * definitions, memo getters, the entry) keeps its
 * pair shape, and the surface presence bit is
 * produced by the getter body's own machinery.
 * Programs written branch-inclusively answer
 * identically; behaviour that relies on
 * mouth-level void handling is outside the
 * contract — the designer's accepted trade. The
 * divergence cells below are pinned LOUD, with
 * the spec named: they are the contract's edge,
 * never a silent wrong answer.
 *
 * Piece 13 sharpened the contract the same night
 * (2026-12-10): 「O3では、presenceが証明されて
 * いる事を仮定して、強引なコード生成を行う。」
 * and 「presenceの対について、!_ である事を
 * 条件分岐するなら、O3だけは挙動が完全に別でも
 * 良い。」Presence is assumed proven and
 * generation is aggressive; branching on being
 * `!_` may behave COMPLETELY differently. Every
 * presence bit is constant-present, every presence
 * test deleted, value computation exact: branching
 * on values (a comparison row's truth, a switch
 * run's cases, a get's in-range-ness, a sequence
 * name's nonemptiness) remains exact, while
 * a taken void arm's !_ (at the default level
 * that !_ is now the answer itself since
 * branch-void-no-fallthrough, 2026-12-31; -O3
 * answers the carried value instead), a rescue
 * firing,
 * arithmetic surviving, a construction dropping,
 * and the surface reporting `!_` are wholly
 * outside the contract. The piece-11 pins this
 * supersedes are updated below, each named with
 * the spec cited; shapes that would fault under
 * the assumption (an executed zero divisor, an
 * out-of-range slot read) are named in comments,
 * not executed. */

/** Compile under the sharpened -O3 contract (piece 13),
 *  build, run, and return the answer lines plus
 *  the compile result. Asserts nothing was
 *  skipped, like runLlvm. */
function runLlvmO3(source: string, timeout = 15000, target: LlvmTarget = "x86-64"): { lines: string[]; result: LlvmCompileResult } {
  const { header } = deriveHeader(source);
  const result = compileProgramLlvm(source, header, undefined, target, "O3");
  assert.deepEqual(
    result.skipped,
    [],
    `expected no skips under -O3, got ${JSON.stringify(result.skipped)}`,
  );
  const elf = buildElf(result.ir, target);
  return { lines: runBinary(elf, target, timeout), result };
}

/** Compile under the sharpened -O3 contract only (no run):
 *  for IR evidence and the refusal pins. */
function compileO3(source: string, target: LlvmTarget = "x86-64"): LlvmCompileResult {
  const { header } = deriveHeader(source);
  return compileProgramLlvm(source, header, undefined, target, "O3");
}

test("llvm: piece 11 — the default level is the module of before (explicit O0 = default, byte for byte)", () => {
  const src = [
    "sum: n a?", "\tn = 0: a", "\tsum (n - 1) (a + n)", "r: sum 100 0",
    "big: x ? x > 10", "s: big 20", "t: big 5",
    "f: x y ? x - y", "u: f 10 (1 / 0)",
  ].join("\n");
  const { header } = deriveHeader(src);
  const implicit = compileProgramLlvm(src, header, undefined, "x86-64");
  const explicit = compileProgramLlvm(src, header, undefined, "x86-64", "O0");
  assert.equal(explicit.ir, implicit.ir);
  assert.deepEqual(explicit.compiled, implicit.compiled);
  assert.deepEqual(explicit.skipped, implicit.skipped);
  // And -O3 is a different module: the option is
  // not a no-op wearing a flag.
  const o3 = compileProgramLlvm(src, header, undefined, "x86-64", "O3");
  assert.notEqual(o3.ir, implicit.ir);
});

test("llvm: -O3 null-boundary warning — proven presence warns nothing and carries no tag", { skip: toolSkipX64 }, () => {
  // The proof closes at every boundary (the mouth
  // is fed a literal, the result is x + 1 under a
  // present x, the value stands on that call), so
  // -O3 places no assumption: no warning, the
  // module carries no %pair tag, and the answer
  // is the oracle's. No null-avoidance branch is
  // written in the code; the proof is the branch's
  // replacement.
  const src = "f: x ? x + 1\nr: f 41";
  const { lines, result } = runLlvmO3(src);
  assert.deepEqual(result.warnings, []);
  assert.ok(!result.ir.includes("%pair"), result.ir);
  assert.deepEqual(lines, ["42"]);
  assert.deepEqual(lines, valueLines(src, result.values));
  // The default level places no assumption and
  // warns nothing either, proven or not.
  const { header } = deriveHeader(src);
  assert.deepEqual(compileProgramLlvm(src, header, undefined, "x86-64").warnings, []);
});

test("llvm: -O3 null-boundary warning — unproven mouth, result and value seats are named, generation unstopped", { skip: toolSkipX64 }, () => {
  // A may-void argument: the mouth binds it as
  // present, the result is claimed present, the
  // surface prints the carried value (3 + 1)
  // where the oracle answers !_. Each boundary
  // the proof does not close is named once, and
  // generation proceeds exactly as the contract
  // says — the warning stops nothing.
  const src = "f: x ? x + 1\nu: f (3 < 2)";
  const { lines, result } = runLlvmO3(src);
  assert.deepEqual(
    result.warnings.map((w) => [w.code, w.def, w.seat, w.mouth]),
    [
      ["o3-null-boundary", "f", "mouth", 0],
      ["o3-null-boundary", "f", "result", undefined],
      ["o3-null-boundary", "u", "value", undefined],
    ],
  );
  assert.ok(result.warnings.every((w) => w.message.includes("o3-null-boundary")));
  assert.deepEqual(lines, ["4"]);
  assert.deepEqual(valueLines(src, result.values), ["!_"]);
  const { header } = deriveHeader(src);
  assert.deepEqual(compileProgramLlvm(src, header, undefined, "x86-64").warnings, []);
});

test("llvm: -O3 null-boundary warning — a may-void result and surface are named, a proven mouth is not", { skip: toolSkipX64 }, () => {
  // big's mouth is fed a literal (proven, no
  // warning); its comparison result may answer
  // !_ and s stands on it, so the result and
  // value seats warn. A bare may-void value
  // definition warns at its value seat alone.
  const src = "big: x ? x > 10\ns: big 5";
  const { lines, result } = runLlvmO3(src);
  assert.deepEqual(
    result.warnings.map((w) => [w.def, w.seat]),
    [["big", "result"], ["s", "value"]],
  );
  assert.deepEqual(lines, ["5"]);
  assert.deepEqual(valueLines(src, result.values), ["!_"]);
  assert.deepEqual(
    compileO3("b: 3 < 2").warnings.map((w) => [w.def, w.seat]),
    [["b", "value"]],
  );
  // Named limit (o3-null-boundary-local-open): a
  // rescue proves presence at the boundary, so no
  // warning — yet -O3 still answers the left where
  // the oracle rescues. The warning names
  // unproven boundaries, not every local !_ branch
  // the contract diverges on; that seat is open.
  assert.deepEqual(compileO3("d: (3 < 2) | 9").warnings, []);
});

test("llvm: piece 13 (-O3) — the value-dependent family answers as the value stage", { skip: toolSkipX64 }, () => {
  // Branch rows on comparison truth, recursion
  // through branch rows, the W3 shape, a switch
  // run, and the pattern walks (rest-name and
  // get conditions — nonemptiness and in-range-ness
  // are value facts the record carries, generated
  // as value tests): value computation is exact
  // under the sharpened contract, so -O3 and the
  // oracle agree line for line. (Piece 11's family
  // also held a void condition falling through and
  // void arms falling through; piece 13 supersedes
  // those readings — they are pinned as divergences
  // below, the spec cited there.)
  const src = [
    "f: n?", "\tn = 0: 10", "\tn = 1: 20", "\t30", "a: f 0", "b: f 2",
    "sum: n a?", "\tn = 0: a", "\tn > 3: sum (n - 1) (a + n)", "\tsum (n - 1) (a + 1)", "u: sum 5 0",
    "w3: n x?", "\tn = 0: x", "\tx < 1000000007: w3 (n - 1) (x * 2 + 1)", "\tw3 (n - 1) (x - 1000000007)", "r: w3 1000 1",
    "pick: x?", "\tx = 1: 10", "\tx = 2: 20", "\tx = 3: 30", "\t77", "p: pick 2", "q: pick 9",
    "walk: [x ~rest] ?", "\trest ' 0: x + (walk rest)", "\tx", "d: walk [10 20 30]",
    "gsum: [x ~xs]?", "\txs ' 0: x + (gsum xs)", "\tx", "e: gsum [1 2 3 4]",
  ].join("\n");
  const { lines, result } = runLlvmO3(src);
  assert.deepEqual(lines, valueLines(src, result.values));
  assert.ok(!result.ir.includes("%pair"), result.ir);
  // The default level answers the same lines on
  // this family: the contract narrows nothing here.
  const o0 = runLlvm(src, 15000, "x86-64");
  assert.deepEqual(lines, o0.lines);
});

test("llvm: piece 13 (-O3) — the value-dependent family on riscv64 answers as the value stage", { skip: toolSkip }, () => {
  const src = [
    "f: n?", "\tn = 0: 10", "\tn = 1: 20", "\t30", "a: f 0", "b: f 2",
    "w3: n x?", "\tn = 0: x", "\tx < 1000000007: w3 (n - 1) (x * 2 + 1)", "\tw3 (n - 1) (x - 1000000007)", "r: w3 1000 1",
    "walk: [x ~rest] ?", "\trest ' 0: x + (walk rest)", "\tx", "d: walk [10 20 30]",
  ].join("\n");
  const { lines, result } = runLlvmO3(src, 15000, "riscv64");
  assert.deepEqual(lines, valueLines(src, result.values));
  assert.ok(!result.ir.includes("%pair"), result.ir);
});

test("llvm: piece 13 (-O3) — OUTSIDE THE CONTRACT: the surface prints the carried value, not !_", { skip: toolSkipX64 }, () => {
  // THE SPEC, named (piece 13, superseding piece
  // 11's surface pin): presence is assumed proven
  // everywhere, the surface included — getters and
  // the entry are bare, and a void program result
  // prints its carried value. A false comparison
  // carries its left (3), a rescue answers its
  // left, a construction stores the void member's
  // carried 0, a name standing on a void definition
  // flows its carried value. (A division by zero
  // at the surface is the same cell but traps on
  // the plain sdiv; named here, not executed. A get
  // out of range reads its slot directly; likewise
  // named, not executed.)
  const src = [
    "b: 3 < 2",
    "d: (3 < 2) | 9",
    "e: [1 !_ 3]",
    "xs: [10 20]",
    "g: b",
    "h: [3 < 2]",
  ].join("\n");
  const { lines, result } = runLlvmO3(src);
  assert.deepEqual(lines, ["3", "3", "1 0 3", "10 20", "3", "3"]);
  assert.deepEqual(valueLines(src, result.values), ["!_", "9", "1 3", "10 20", "!_", "!_"]);
  assert.ok(!result.ir.includes("%pair"), result.ir);
});

test("llvm: piece 13 (-O3) — OUTSIDE THE CONTRACT: rescue does not fire, arithmetic does not survive, construction does not drop", { skip: toolSkipX64 }, () => {
  // THE SPEC, named (piece 13, superseding piece
  // 11's local-machinery pin): absence born and
  // consumed inside one body is no longer rescued
  // by the branching — branching on being `!_` is
  // wholly outside the contract. The rescue answers
  // its left, arithmetic is the plain operation on
  // carried values, the construction builds the
  // full record. Division is the plain sdiv with
  // no zero check (IR pin below; an executed zero
  // divisor traps — outside the contract, named,
  // not executed).
  const src = [
    "a: (3 < 2) | 9",
    "b: (2 < 3) | 9",
    "c: (3 < 2) + 5",
    "e: [1 (3 < 2) 3]",
    "f: x ? (x / (x + 1)) | 42",
    "g: f 3",
  ].join("\n");
  const { lines, result } = runLlvmO3(src);
  assert.deepEqual(lines, ["3", "2", "8", "1 3 3", "0"]);
  assert.deepEqual(valueLines(src, result.values), ["9", "2", "5", "1 3", "0"]);
  const div = compileO3(["f: x y ? x / y", "r: f 10 3"].join("\n"));
  const body = defIr(div.ir, "define internal i64 @fn.f(i64 %a0, i64 %a1)");
  assert.ok(body.includes("sdiv i64 %a0, %a1"), body);
  assert.ok(!body.includes("select"), body);
  assert.ok(!div.ir.includes("%pair"), div.ir);
});

test("llvm: piece 13 (-O3) — pattern seats and sequence walks answer as the value stage", { skip: toolSkipX64 }, () => {
  // A pattern mouth binds bare and its prologue
  // projects directly: elements load their slots,
  // the spread rest is built by direct descriptor
  // arithmetic, every name claimed present. The
  // walk terminates on `rest`'s nonemptiness — a
  // value fact the record carries, generated as a
  // length test in condition position — so it
  // answers as the oracle. (The other writing —
  // `x: x + (walk rest)` over a `0` row —
  // terminates at the default level by compression:
  // the empty slice is void, the mouth binds
  // nothing, and arithmetic survives on `x`. That
  // is branching on being `!_`, wholly outside the
  // sharpened contract; under -O3 it recurses on
  // the carried 0 and faults, the contract's UB
  // cell, named here and not executed.)
  const src = [
    "fst: [a b] ? a",
    "r: fst [7 8]",
    "walk: [x ~rest] ?",
    "\trest ' 0: x + (walk rest)",
    "\tx",
    "d: walk [10 20 30]",
    "xs: [1 2 3]",
    "ys: xs [4 5]",
    "e: ys ' 3",
    "f: xs ' [1~]",
  ].join("\n");
  const { lines, result } = runLlvmO3(src);
  assert.deepEqual(lines, valueLines(src, result.values));
});

test("llvm: piece 13 (-O3) — every definition is bare whole: no %pair anywhere in the module", () => {
  const src = [
    "f: n?", "\tn = 0: 10", "\tn = 1: 20", "\t30", "a: f 0",
    "big: x ? x > 10", "s: big 20",
    "w3: n x?", "\tn = 0: x", "\tx < 1000000007: w3 (n - 1) (x * 2 + 1)", "\tw3 (n - 1) (x - 1000000007)", "r: w3 1000 1",
    "sum: [x ~xs]?", "\txs ' 0: x + (sum xs)", "\tx", "d: sum [1 2 3]",
  ].join("\n");
  const result = compileO3(src);
  assert.deepEqual(result.skipped, []);
  // The sharpened contract (piece 13), superseding
  // piece 11's surface pair: no twin, no wrapper,
  // no %pair type, no pair call, no extractvalue —
  // internal definitions, getters and the entry
  // are all bare.
  assert.ok(!result.ir.includes("%pair"), result.ir);
  assert.ok(!result.ir.includes("@fnb."), result.ir);
  assert.ok(!result.ir.includes("extractvalue"), result.ir);
  assert.ok(!result.ir.includes("insertvalue"), result.ir);
  for (const sig of [
    "define internal i64 @fn.f(i64 %a0)",
    "define internal i64 @fn.big(i64 %a0)",
    "define internal i64 @fn.w3(i64 %a0, i64 %a1)",
    "define internal i64 @fn.sum(i64 %a0)",
    "define internal i64 @get.a()",
    "define internal i64 @get.r()",
  ]) {
    const body = defIr(result.ir, sig);
    assert.ok(!body.includes("%a0.p"), body);
  }
  // A value-position comparison answer (`big`)
  // builds no pair machinery at all under piece 13
  // (piece 11 kept its local select and zext): the
  // carried value with the constant bit, so the
  // body holds no select, no zext, no i32.
  const big = defIr(result.ir, "define internal i64 @fn.big(i64 %a0)");
  assert.ok(!big.includes("select"), big);
  assert.ok(!big.includes("zext"), big);
  assert.ok(!big.includes("i32"), big);
  // Pure branch bodies hold no i32 either: no flag
  // is materialized anywhere.
  for (const sig of [
    "define internal i64 @fn.f(i64 %a0)",
    "define internal i64 @fn.w3(i64 %a0, i64 %a1)",
  ]) {
    const body = defIr(result.ir, sig);
    assert.ok(!body.includes("i32"), body);
  }
  // The W3 loop: both self-calls are musttail bare
  // calls, and the branch condition carries no
  // operand-presence fold (`and i1`) anywhere in
  // the body. (Piece 16 supersedes the plain-icmp
  // spelling pinned here before: the range proof
  // licenses the shared subtraction, so the test
  // reads the difference against 0.)
  const w3 = defIr(result.ir, "define internal i64 @fn.w3(i64 %a0, i64 %a1)");
  assert.equal(w3.split("musttail call i64 @fn.w3").length - 1, 2, w3);
  assert.match(w3, /%dsub\.\d+ = sub i64 %a1, 1000000007/);
  assert.match(w3, /icmp slt i64 %dsub\.\d+, 0/);
  assert.ok(!w3.includes("and i1"), w3);
  // The pattern walk is a walk-fold loop now
  // (2026-12-13): the rest is only dismantled, so
  // no copy, no allocation selects, no zext bit —
  // an explicit loop over the vessel.
  const sum = defIr(result.ir, "define internal i64 @fn.sum(i64 %a0)");
  assert.ok(!sum.includes("zext"), sum);
  assert.ok(!sum.includes("pres"), sum);
  assert.ok(sum.includes("walkloop"), sum);
  assert.equal(sum.split("= select").length - 1, 0, sum);
  // The entry prints through the same runtime calls
  // as at the default level, with the constant flag.
  assert.ok(result.ir.includes("call void @sign_print_result(i64"), result.ir);
  assert.ok(result.ir.includes(", i32 1)"), result.ir);
});

test("llvm: piece 13 (-O3) — a value-definition reference is a bare load (piece 11's exception superseded)", () => {
  // Piece 11 kept the surface pair at a
  // value-definition reference, the one %pair an
  // internal body could hold. Piece 13 supersedes
  // it: the getter is bare and the reference claims
  // its value present, so a void definition's
  // carried value flows into the body.
  const src = ["k: 3 < 2", "f: x ? x + k", "r: f 1"].join("\n");
  const result = compileO3(src);
  assert.deepEqual(result.skipped, []);
  const body = defIr(result.ir, "define internal i64 @fn.f(i64 %a0)");
  assert.ok(body.includes("call i64 @get.k()"), body);
  assert.ok(!result.ir.includes("%pair"), result.ir);
});

test("llvm: piece 13 (-O3) — OUTSIDE THE CONTRACT: a void argument at a mouth binds its carried value (no compression)", { skip: toolSkipX64 }, () => {
  // THE SPEC, named: under -O3 mouths do not
  // inspect `!_`, so the binding law's compression
  // is not performed. At the default level `g`
  // here is refused by name (a possibly-partial
  // call would answer a function value) and `r`
  // answers the boundary `!_`; the oracle holds a
  // function value for both. Under -O3 the call
  // always runs: the false comparison's carried
  // value (its left, 3) binds at the mouth, so both
  // answer 10 - 3 = 7. (Piece 11's pin used `1 / 0`
  // as the void argument; piece 13's plain sdiv
  // traps on it, so the shape is re-spelled with a
  // comparison — the cell is the same.) A program
  // that relies on compression at a mouth is
  // outside the -O3 contract — this pin is that
  // edge, stated, not a silent wrong answer.
  const src = [
    "f: x y ? x - y",
    "r: f 10 (3 < 2)",
    "g: x ? f x (3 < 2)",
    "s: g 10",
  ].join("\n");
  const { header } = deriveHeader(src);
  const o0 = compileProgramLlvm(src, header, undefined, "x86-64");
  assert.deepEqual(
    o0.skipped.map((s) => s.name),
    ["g", "s"],
  );
  assert.equal(
    o0.skipped[0]?.reason,
    "a call whose argument may be void may answer a function value, which is outside the slice (a later piece)",
  );
  const { lines, result } = runLlvmO3(src);
  assert.deepEqual(result.values, ["r", "s"]);
  assert.deepEqual(lines, ["7", "7"]);
  assert.deepEqual(valueLines(src, result.values), ["!_", "!_"]);
});

test("llvm: piece 13 (-O3) — OUTSIDE THE CONTRACT: absence forwarded across a mouth does not fall through and does not reach the surface", { skip: toolSkipX64 }, () => {
  // THE SPEC, named: `g 9` all-misses inside `g`'s
  // branching. At the default level that absence
  // crosses back and is `f`'s taken arm's answer
  // itself (branch-void-no-fallthrough — never
  // the 77 behind it), `r` answers `!_`, and the
  // rescue answers 7.
  // Under -O3 no bit exists to carry back — the
  // call's result is claimed present with its
  // carried value (the all-miss block's 0), every
  // arm returns directly, the surface prints the
  // carried 0, and the rescue keeps its left.
  // Branching on being `!_` is wholly outside the
  // sharpened contract (piece 13).
  const src = [
    "g: n?", "\tn = 0: 1", "\tn = 1: 2",
    "f: n?", "\tn = 5: g 9", "\t77",
    "a: f 5", "b: f 1",
    "r: g 9",
    "s: (g 9) | 7",
  ].join("\n");
  const { lines, result } = runLlvmO3(src);
  assert.deepEqual(lines, ["0", "77", "0", "0"]);
  assert.deepEqual(valueLines(src, result.values), ["!_", "77", "!_", "7"]);
});

test("llvm: piece 13 (-O3) — OUTSIDE THE CONTRACT: a void comparison operand compares by its carried value", { skip: toolSkipX64 }, () => {
  // THE SPEC, named: a comparison's truth under
  // -O3 is the plain icmp on the carried operands,
  // with no operand-presence fold, and its value
  // position answers the carried value with the
  // constant bit (piece 13). The false comparison
  // `3 < 2` is a possibly-void value consumed
  // without branching — outside the contract — so
  // its carried value (3) is what compares: 0 < 3
  // holds where the oracle's void operand makes
  // the condition fall through, and the
  // value-position comparison answers its carried
  // left 0 where the oracle answers `!_`. (Piece
  // 11's pin used `1 / 0` as the void operand;
  // piece 13's plain sdiv traps on it, so the
  // shape is re-spelled — the cell is the same.)
  const src = [
    "f: x?", "\tx < (3 < 2): 10", "\t20", "a: f 0", "b: f 3",
    "g: x? x < (3 < 2)", "c: g 0",
  ].join("\n");
  const { lines, result } = runLlvmO3(src);
  assert.deepEqual(lines, ["10", "20", "0"]);
  assert.deepEqual(valueLines(src, result.values), ["20", "20", "!_"]);
});

test("llvm: piece 13 (-O3) — OUTSIDE THE CONTRACT: a possibly-void call result inside a construction is not dropped", { skip: toolSkipX64 }, () => {
  // THE SPEC, named: under the sharpened contract
  // (piece 13) a construction builds the full
  // record with no drop tests at all, so an
  // all-miss inside the callee contributes its
  // carried 0 to the sequence instead of dropping
  // out. The possibly-void value was consumed
  // without branching — outside the contract.
  const src = [
    "g: n?", "\tn = 0: 1", "\tn = 1: 2",
    "xs: [g 9]",
    "ys: [1 g 9 3]",
  ].join("\n");
  const { lines, result } = runLlvmO3(src);
  assert.deepEqual(lines, ["0", "1 0 3"]);
  assert.deepEqual(valueLines(src, result.values), ["!_", "1 3"]);
});

test("llvm: piece 13 (-O3) — the slice's refusals stand under -O3, by name", () => {
  // -O3 narrows the contract; it does not widen
  // the slice. Constructs with no bare meaning in
  // this stage — `&`, `!=` — are refused under
  // -O3 with the same names as at the default
  // level. (The written partial application inc
  // compiles at both levels since piece 15.)
  const src = [
    "a: x ? x & 1",
    "b: x ? x != 1",
    "inc: add 1",
    "add: x y ? x + y",
    "d: 5",
  ].join("\n");
  const { header } = deriveHeader(src);
  const o0 = compileProgramLlvm(src, header, undefined, "x86-64");
  const o3 = compileProgramLlvm(src, header, undefined, "x86-64", "O3");
  assert.deepEqual(o3.compiled, o0.compiled);
  assert.deepEqual(o3.skipped, o0.skipped);
  assert.deepEqual(
    o3.skipped.map((s) => s.name),
    ["a", "b"],
  );
});

test("llvm: piece 13 (-O3) — OUTSIDE THE CONTRACT: a void arm returns, a void condition is taken", { skip: toolSkipX64 }, () => {
  // THE SPEC, named (piece 13, superseding piece
  // 11's branch-inclusive family): 「!_ である事を
  // 条件分岐するなら、O3だけは挙動が完全に別でも
  // 良い」. A void arm returns its carried value
  // directly (at the default level the taken
  // arm's !_ is the answer itself since
  // branch-void-no-fallthrough; the divergence
  // here is carried value against !_). A
  // condition whose presence is not a value fact
  // (a rescue of comparisons, the written `!_`) is
  // assumed present and its row always taken. A
  // comparison chain whose inner link does not hold
  // likewise reads the inner carried value. Value
  // branching — comparison truth, switch cases,
  // length tests — stays exact, pinned above.
  const src = [
    "k: n?", "\tn = 0: 3 < 2", "\tn = 0: 11", "\t12", "j: k 0", "l: k 1",
    "h: n?", "\t(3 < 2) | (4 < 3): 99", "\tn = 0: 7", "\t8", "e: h 0", "i: h 1",
    "v: n?", "\t!_: 99", "\t8", "w: v 0",
    "g: x?", "\t0 <= x < 5: 10", "\t20", "a: g 3", "b: g 7", "c: g -1",
  ].join("\n");
  const { lines, result } = runLlvmO3(src);
  assert.deepEqual(lines, ["3", "12", "99", "99", "99", "10", "20", "10"]);
  assert.deepEqual(valueLines(src, result.values), ["!_", "12", "7", "8", "8", "10", "20", "20"]);
});

test("llvm: piece 13 (-O3) — get and pattern projection load directly: no range check, no clamp selects", () => {
  // IR evidence for the sharpened generation: a
  // get in value position is a direct slot load
  // (no in-range icmp, no select, no zext bit), a
  // pattern element loads its slot, and the spread
  // rest's descriptor is direct arithmetic with the
  // one value clamp on its count. (An executed
  // out-of-range get or short-record pattern reads
  // past the record — outside the contract, named
  // here, not executed.)
  const src = [
    "f: [a b c] ? a + c",
    "r: f [1 2 3]",
    "xs: [10 20 30]",
    "g: xs ' 1",
    "h: xs ' [1~2]",
  ].join("\n");
  const result = compileO3(src);
  assert.deepEqual(result.skipped, []);
  assert.ok(!result.ir.includes("%pair"), result.ir);
  const f = defIr(result.ir, "define internal i64 @fn.f(i64 %a0)");
  assert.ok(!f.includes("select"), f);
  assert.ok(!f.includes("zext"), f);
  assert.ok(!f.includes("icmp"), f);
  const get = defIr(result.ir, "define internal i64 @get.g()");
  assert.ok(!get.includes("inr"), get);
  assert.ok(!get.includes("select"), get);
  assert.ok(!get.includes("zext"), get);
  const slice = defIr(result.ir, "define internal i64 @get.h()");
  assert.ok(!slice.includes("upl"), slice);
  assert.ok(!slice.includes("dnl"), slice);
  assert.ok(!slice.includes("has"), slice);
  assert.ok(!slice.includes("zext"), slice);
});

/* Piece 12: switch lowering. A maximal run of
 * consecutive branch rows that are equality tests
 * of the same env-bound name against integer or
 * char constants generates as a real LLVM switch
 * (the backend picks jump table vs decision
 * tree); the switch(true) reading is unchanged.
 * Shapes recognition cannot reproduce exactly —
 * an expression or value-definition subject
 * (re-evaluated per row today), a birth-mismatched
 * `==` row (static void), order rows,
 * a single equality row — stay sequential, named
 * in the pins below. */

test("llvm: piece 12 — equality-row runs answer as the value stage (x86-64)", { skip: toolSkipX64 }, () => {
  const src = [
    "pick: x?",
    "\tx = 1: 10",
    "\tx = 2: 20",
    "\tx = 3: 30",
    "a: pick 1",
    "b: pick 2",
    "c: pick 3",
    "d: pick 9",
    "withDefault: x?",
    "\tx = 1: 10",
    "\tx = 2: 20",
    "\t77",
    "e: withDefault 2",
    "f: withDefault 9",
    "dup: x?",
    "\tx = 1: 10",
    "\tx = 1: 99",
    "\tx = 2: 20",
    "g: dup 1",
    "h: dup 2",
    "middle: x?",
    "\tx < 0: 1",
    "\tx = 1: 10",
    "\tx = 2: 20",
    "\tx = 3: 30",
    "\t77",
    "i: middle -5",
    "j: middle 2",
    "k: middle 9",
    "sparse: x?",
    "\tx = -1000000: 10",
    "\tx = 0: 20",
    "\tx = 999983: 30",
    "l: sparse -1000000",
    "m: sparse 0",
    "n: sparse 999983",
    "o: sparse 5",
    "leftConst: x?",
    "\t1 = x: 10",
    "\t2 = x: 20",
    "\t3 = x: 30",
    "p: leftConst 3",
    "deep: x?",
    "\tx == 1: 10",
    "\tx == 2: 20",
    "\tx == 3: 30",
    "q: deep 2",
    "mixed: x?",
    "\tx = 1: 10",
    "\tx == 2: 20",
    "\tx = 3: 30",
    "r: mixed 2",
    "charSubj: x?",
    "\tx = 65: 10",
    "\tx = 66: 20",
    "\tx = 67: 30",
    "s: charSubj \\A",
    "t: charSubj \\C",
    "charDeep: x?",
    "\tx == \\A: 10",
    "\tx == \\B: 20",
    "\tx == \\C: 30",
    "u: charDeep \\B",
    "intCharConst: x?",
    "\tx = \\A: 10",
    "\tx = \\B: 20",
    "\tx = \\C: 30",
    "v: intCharConst 66",
    "voidArm: x?",
    "\tx = 1: 1 / 0",
    "\tx = 2: 20",
    "\tx = 3: 30",
    "\t77",
    "w: voidArm 1",
    "x2: voidArm 2",
    "count: x?",
    "\tx = 0: 0",
    "\tx = 1: 1",
    "\tx = 2: 2",
    "\tcount (x - 1)",
    "y: count 5",
    "guarded: x?",
    "\tx = 1: 10",
    "\tx = 2: 20",
    "\tx = 3: 30",
    "\t77",
    "z: (guarded (1 / 0)) | 99",
    "z2: guarded 9",
  ].join("\n");
  const { lines, result } = runLlvm(src, 15000, "x86-64");
  assert.deepEqual(lines, valueLines(src, result.values));
  assert.match(result.ir, /switch i64/);
});

test("llvm: piece 12 — equality-row runs answer as the value stage (riscv64)", { skip: toolSkip }, () => {
  const src = [
    "pick: x?",
    "\tx = 1: 10",
    "\tx = 2: 20",
    "\tx = 3: 30",
    "\t77",
    "a: pick 1",
    "b: pick 3",
    "c: pick 9",
    "sparse: x?",
    "\tx = -1000000: 10",
    "\tx = 999983: 30",
    "\t77",
    "d: sparse 999983",
    "e: sparse 5",
  ].join("\n");
  const { lines, result } = runLlvm(src);
  assert.deepEqual(lines, valueLines(src, result.values));
  assert.match(result.ir, /switch i64/);
});

test("llvm: piece 12 (-O3) — switch runs answer as the value stage where absence stays in the branching", { skip: toolSkipX64 }, () => {
  // Catch-all rows keep every answer present, so
  // nothing crosses a mouth and -O3 agrees with
  // the oracle line for line. The all-miss answer
  // without a catch-all is piece 11's divergence
  // (absence does not cross back), pinned there.
  const src = [
    "pick: x?",
    "\tx = 1: 10",
    "\tx = 2: 20",
    "\tx = 3: 30",
    "\t77",
    "a: pick 1",
    "b: pick 3",
    "c: pick 9",
    "sparse: x?",
    "\tx = -1000000: 10",
    "\tx = 0: 20",
    "\tx = 999983: 30",
    "\t77",
    "d: sparse 0",
    "e: sparse 5",
  ].join("\n");
  const { lines, result } = runLlvmO3(src);
  assert.deepEqual(lines, valueLines(src, result.values));
  assert.match(result.ir, /switch i64/);
});

test("llvm: piece 12 — the switch is emitted for recognized runs, and only there", () => {
  const cases: [string, string, boolean][] = [
    ["dense run", "pick: x?\n\tx = 1: 10\n\tx = 2: 20\n\tx = 3: 30\na: pick 2", true],
    ["sparse run", "pick: x?\n\tx = -1000000: 10\n\tx = 0: 20\n\tx = 999983: 30\na: pick 0", true],
    ["two-row run", "pick: x?\n\tx = 1: 10\n\tx = 2: 20\n\t77\na: pick 1", true],
    ["single equality row", "pick: x?\n\tx = 1: 10\n\t77\na: pick 1", false],
    ["order rows", "pick: x?\n\tx < 1: 10\n\tx < 2: 20\n\tx < 3: 30\na: pick 1", false],
    ["expression subject (re-evaluated per row)", "pick: x?\n\t(x + 1) = 1: 10\n\t(x + 1) = 2: 20\n\t(x + 1) = 3: 30\na: pick 1", false],
    ["value-definition subject (getter per row)", "k: 2\npick: x?\n\tk = 1: 10\n\tk = 2: 20\n\tk = 3: 30\na: pick 0", false],
    ["different subjects", "f: x y?\n\tx = 1: 10\n\ty = 2: 20\n\tx = 3: 30\n\t77\na: f 1 2", false],
    ["may-answer-void arms with rows behind", "g: x?\n\tx = 1: 1 / 0\n\tx = 2: 1 / 0\n\t77\na: g 1", true],
  ];
  for (const [name, src, want] of cases) {
    const { header } = deriveHeader(src);
    for (const lvl of ["O0", "O3"] as const) {
      const r = compileProgramLlvm(src, header, undefined, "x86-64", lvl);
      assert.deepEqual(r.skipped, [], `${name} ${lvl} skipped`);
      // Since branch-void-no-fallthrough a taken
      // may-void arm returns outright at the
      // default level too, so it joins the run at
      // both levels.
      assert.equal(/switch i64/.test(r.ir), want, `${name} ${lvl}: switch presence`);
    }
  }
  // Duplicate constants dedupe to one case,
  // keeping the first row's arm.
  const dup = "pick: x?\n\tx = 1: 10\n\tx = 1: 99\n\tx = 2: 20\na: pick 1";
  const { header } = deriveHeader(dup);
  const r = compileProgramLlvm(dup, header, undefined, "x86-64");
  assert.equal((r.ir.match(/i64 1, label/g) ?? []).length, 1);
  assert.doesNotMatch(r.ir, /i64 99/);
});

test("llvm: piece 12 — a subject not known present is guarded into the switch; -O3 assumes presence", () => {
  // A possibly-void call site makes the subject
  // pair unproven: at the default level the switch
  // is entered only on the subject's presence, a
  // void subject falling straight to the catch-all
  // (every row's condition reads void). Under -O3
  // presence is assumed and no guard is emitted.
  const src = [
    "pick: x?",
    "\tx = 1: 10",
    "\tx = 2: 20",
    "\tx = 3: 30",
    "\t77",
    "a: (pick (1 / 0)) | 99",
    "b: pick 2",
  ].join("\n");
  const { header } = deriveHeader(src);
  const o0 = compileProgramLlvm(src, header, undefined, "x86-64");
  assert.match(o0.ir, /br i1 %p1\.\d+, label %switch\.\d+, label %swnext\.\d+/);
  assert.match(o0.ir, /switch i64/);
  const o3 = compileProgramLlvm(src, header, undefined, "x86-64", "O3");
  assert.match(o3.ir, /switch i64/);
  assert.doesNotMatch(o3.ir, /label %switch\./);
});

/* Piece 14 — aliasing metadata: the snapshot discipline stated
 * to the backend. Records are immutable after construction and
 * every heap store targets a fresh bump allocation, but a
 * record travels as an i64, so no mouth can carry a pointer
 * attribute; what is provable is encoded at the accesses.
 * A copy loop's destination is allocated after its source
 * record exists on a never-reused bump heap, so the two are
 * disjoint: one alias scope per copy site, source loads
 * !noalias, destination stores !alias.scope. Every slot is
 * 8-aligned (align-16 area, 8-byte multiples and stride):
 * align 8 on heap accesses. A length slot is stored once
 * with a nonnegative count: !range [0, 2^63) on length loads.
 * Exact semantics at the default level; -O3 emits the same
 * metadata under its licence. */

test("llvm: piece 14 — copy loops carry alias scopes, length loads carry !range, heap accesses align 8", () => {
  const big64 = Array.from({ length: 64 }, (_, i) => i + 1).join(" ");
  const cases: [string, string][] = [
    // Spread-rest copy (the rest escapes, so the
    // walk-fold loop does not apply).
    ["spread rest", ["tailOf: [x ~xs]?", "\txs ' 0: xs", "\txs", `big: [${big64}]`, "r: (tailOf big) ' 0"].join("\n")],
    // Slice copy.
    ["slice", ["big: [1 2 3 4 5 6 7 8]", "a: big ' 1~", "r: a ' 0"].join("\n")],
    // Construction splice copy.
    ["construction splice", ["a: [1 2 3]", "b: a 4 5", "r: b ' 4"].join("\n")],
  ];
  for (const [name, src] of cases) {
    const { header } = deriveHeader(src);
    for (const lvl of ["O0", "O3"] as const) {
      for (const target of ["x86-64", "riscv64"] as const) {
        const r = compileProgramLlvm(src, header, undefined, target, lvl);
        assert.deepEqual(r.skipped, [], `${name} ${lvl} ${target} skipped`);
        assert.match(r.ir, /load i64, ptr %slot\.\d+, align 8, !noalias !\d+/, `${name} ${lvl} ${target}: copy source load scoped`);
        assert.match(r.ir, /store i64 %ld\.\d+, ptr %slot\.\d+, align 8, !alias\.scope !\d+/, `${name} ${lvl} ${target}: copy destination store scoped`);
        assert.match(r.ir, /!0 = !\{!"sign\.copy\.domain"\}/, `${name} ${lvl} ${target}: scope domain defined`);
        // Every heap load/store is align 8: no bare
        // slot access remains.
        assert.doesNotMatch(r.ir, /(?:load i64, ptr|store i64 [^,]+, ptr) %slot\.\d+,(?! align 8)/, `${name} ${lvl} ${target}: unaligned heap access`);
      }
    }
  }
  // The walk's length loads carry the range, and
  // the range node is defined once. (The walk
  // itself is a walk-fold loop since 2026-12-13;
  // its length load is the one cited.)
  const walk = ["sum: [x ~xs]?", "\txs ' 0: x + (sum xs)", "\tx", `big: [${big64}]`, "r: sum big"].join("\n");
  const { header } = deriveHeader(walk);
  const r = compileProgramLlvm(walk, header, undefined, "x86-64");
  assert.match(r.ir, /load i64, ptr %slot\.\d+, align 8, !range !1/);
  assert.match(r.ir, /!1 = !\{i64 0, i64 -9223372036854775808\}/);
});

test("llvm: piece 14 — one scope per copy site, and no scope where no copy runs", () => {
  // Two slice sites: two scope nodes, and the two
  // copy loops cite different lists — no claim is
  // made between sites, since the second copy's
  // source is the first copy's destination record.
  const two = ["big: [1 2 3 4 5 6 7 8]", "a: big ' 1~", "b: a ' 1~", "r: (a ' 0) + (b ' 0)"].join("\n");
  const { header } = deriveHeader(two);
  const r = compileProgramLlvm(two, header, undefined, "x86-64");
  assert.deepEqual(r.skipped, []);
  const scopes = r.ir.match(/!"sign\.copy\.dst\.\d+"/g) ?? [];
  assert.equal(scopes.length, 2, r.ir);
  const cited = new Set([...r.ir.matchAll(/!noalias !(\d+)/g)].map((m) => m[1]));
  assert.equal(cited.size, 2, r.ir);
  // A scalar program carries no metadata at all.
  const scalar = "f: x? x + 1\na: f 2";
  const sh = deriveHeader(scalar).header;
  for (const lvl of ["O0", "O3"] as const) {
    const sr = compileProgramLlvm(scalar, sh, undefined, "x86-64", lvl);
    assert.doesNotMatch(sr.ir, /alias\.scope|!noalias|!range|sign\.copy/, `scalar ${lvl} carries metadata`);
  }
  // Construction without a splice: a literal
  // record is a static constant now (array-scan
  // piece), unscoped — the scope claim belongs
  // to copy loops, not to construction as such.
  const plain = "a: [1 2 3]\nr: a ' 1";
  const ph = deriveHeader(plain).header;
  const pr = compileProgramLlvm(plain, ph, undefined, "x86-64");
  assert.doesNotMatch(pr.ir, /alias\.scope|!noalias/, pr.ir);
  assert.match(pr.ir, /@memo\.a\.record = private unnamed_addr constant \[4 x i64\]/);
});

test("llvm: piece 14 — the aliasing-sensitive family answers as the value stage (O0 and -O3)", { skip: toolSkipX64 }, () => {
  // The same vessel at two mouths (f xs xs — no
  // entry copy separates mouths in this stage, so
  // the aliasing is real and must stay observable
  // exactly as the oracle reads it), copy chains
  // whose source is an earlier copy's destination,
  // a reverse slice, and construction splices read
  // back beside their originals: the metadata must
  // not move any answer.
  const big64 = Array.from({ length: 64 }, (_, i) => i + 1).join(" ");
  const cases: [string, string, string[]][] = [
    ["same vessel, two spread mouths",
      ["both: [~xs] [~ys]? ((xs ' 0) + (ys ' 1)) + ((xs ' 2) + (ys ' 3))",
       "big: [10 20 30 40]", "r: both big big", "s: both big [1 2 3 4]"].join("\n"),
      ["big", "r", "s"]],
    ["same vessel, two pattern mouths",
      ["both: [a ~as] [b ~bs]? a + b + ((as ' 0) | 0) + ((bs ' 0) | 0)",
       "big: [10 20 30 40]", "r: both big big"].join("\n"),
      ["big", "r"]],
    ["slice chain",
      [`big: [${big64}]`, "a: big ' 1~", "b: a ' 1~", "c: b ' 1~",
       "sum: [x ~xs]?", "\txs ' 0: x + (sum xs)", "\tx",
       "r: (sum a) + (sum b) + (sum c) + (sum big)"].join("\n"),
      ["big", "a", "b", "c", "r"]],
    ["splice chain",
      ["a: [1 2 3]", "b: a 4 5", "c: b 6 7", "d: c 8 9 10",
       "r: (d ' 0) + (d ' 9) + (a ' 0) + (b ' 4) + (c ' 6)", "keep: d"].join("\n"),
      ["a", "b", "c", "d", "r", "keep"]],
    ["reverse slice",
      ["big: [1 2 3 4 5 6 7 8]", "rev: big ' (7 ~ 0)",
       "sum: [x ~xs]?", "\txs ' 0: x + (sum xs)", "\tx",
       "r: (sum rev) + (rev ' 0) * 100 + (big ' 0)"].join("\n"),
      ["big", "rev", "r"]],
    ["construction splice beside originals",
      ["a: [1 2 3]", "b: [4 5 6]", "joined: a b 7",
       "sum: [x ~xs]?", "\txs ' 0: x + (sum xs)", "\tx",
       "r: (sum joined) + (sum a) + (sum b)", "keep: joined"].join("\n"),
      ["a", "b", "joined", "r", "keep"]],
  ];
  for (const [name, src, names] of cases) {
    const want = valueLines(src, names);
    assert.deepEqual(runLlvm(src, 15000, "x86-64").lines, want, `${name} O0`);
    assert.deepEqual(runLlvmO3(src).lines, want, `${name} O3`);
  }
});

/* ------------------------------------------------------------------ */
/* Piece 15: composition and point-free forms. A statically known     */
/* composition is a static pipeline — the notation is itself the      */
/* name, so no function object is generated: definitions become       */
/* direct pipelines, calls expand the chain where the binding law     */
/* allows, and no indirect call or closure record appears. Measured   */
/* in ~/workspace/probes/composition.                                 */
/* ------------------------------------------------------------------ */

test("llvm: piece 15 — composition, alias, partial and point-free family matches the interpreter", { skip: toolSkip }, () => {
  const src = [
    "g: x? x + 1",
    "h: x? x * 2",
    "k: x? x - 3",
    "c: g h",
    "r1: c 5",
    "co: g [* 2]",
    "r2: co 5",
    "inc: [+ 1]",
    "r3: inc 5",
    "bare: [+]",
    "r4: bare 5",
    "al: g",
    "r5: al 5",
    "add: x y? x + y",
    "pinc: add 1",
    "r6: pinc 5",
    "r7: (g h) 5",
    "r8: (add 1) 5",
    "r9: [+ 1] 5",
    "nested: g h k",
    "r10: nested 5",
    "inbody: x? (g h) x",
    "r11: inbody 5",
    "pbody: x? (add 1) x",
    "r12: pbody 5",
    "i: _",
    "r13: i 5",
    "ci: _ g",
    "r14: ci 5",
    "unit: [0 <]",
    "r15: unit 5",
    "cat: [~a] [~b]? a b",
    "cat12: cat [1 2]",
    "r16: cat12 [3]",
    "pf: [a b]? a + b",
    "pal: pf",
    "r17: pal [3 4]",
  ].join("\n");
  const names = ["r1", "r2", "r3", "r4", "r5", "r6", "r7", "r8", "r9", "r10", "r11", "r12", "r13", "r14", "r15", "r16", "r17"];
  const want = valueLines(src, names);
  assert.deepEqual(runLlvm(src).lines, want, "riscv64 O0");
  assert.deepEqual(runLlvm(src, 15000, "x86-64").lines, want, "x86-64 O0");
  assert.deepEqual(runLlvmO3(src).lines, want, "x86-64 O3 (value-dependent)");
});

test("llvm: piece 15 — the binding law through composition: compression at the composed mouth", { skip: toolSkip }, () => {
  // A void argument binds nothing at the composed
  // mouth, before any stage runs: the answer is
  // the function itself, !_ at the boundary and
  // absent in a tolerant position. A void produced
  // by an intermediate stage likewise leaves the
  // next stage's function. Expanding the pipeline
  // at a may-void input would answer differently
  // (h (g !_) = 2, measured), so expansion fires
  // only at known-present inputs.
  const src = [
    "g: x? x + 1",
    "h: x? x * 2",
    "c: g h",
    "r1: c (1 / 0)",
    "r2: (c (1 / 0)) + 1",
    "z: x? 1 / 0",
    "cm: z h",
    "r3: cm 5",
    "r4: (cm 5) + 1",
    "add: x y? x + y",
    "inc: add 1",
    "r5: inc (1 / 0)",
    "r6: (inc (1 / 0)) + 1",
    "al: g",
    "r7: (al (1 / 0)) + 1",
    "pf: [+ 1]",
    "r8: (pf (1 / 0)) + 1",
    "i: _",
    "r9: (i (1 / 0)) + 1",
  ].join("\n");
  const names = ["r1", "r2", "r3", "r4", "r5", "r6", "r7", "r8", "r9"];
  const want = valueLines(src, names);
  assert.deepEqual(want, ["!_", "1", "!_", "1", "!_", "1", "1", "1", "1"]);
  assert.deepEqual(runLlvm(src).lines, want, "riscv64 O0");
  assert.deepEqual(runLlvm(src, 15000, "x86-64").lines, want, "x86-64 O0");
  // Under -O3 presence branching is outside the
  // contract (piece 13); the module stays bare.
  const o3 = compileProgramLlvm(src, deriveHeader(src).header, undefined, "x86-64", "O3");
  assert.deepEqual(o3.skipped, []);
  assert.ok(!o3.ir.includes("%pair"), "O3 module carries no pair");
});

test("llvm: piece 15 — a static pipeline answer stored drops as void; switch stages stand", { skip: toolSkipX64 }, () => {
  // Storing a pipeline answer that may be the next
  // stage's function: the void pair drops from the
  // construction, exactly as the oracle drops the
  // function item (r = 9).
  const stored = compileProgramLlvm(
    "z: x? 1 / 0\nh: x? x + 1\nc: z h\nr: [(c 5) 9]",
    deriveHeader("z: x? 1 / 0\nh: x? x + 1\nc: z h\nr: [(c 5) 9]").header,
    undefined,
    "x86-64",
  );
  assert.deepEqual(stored.compiled, ["z", "h", "c", "r"]);
  assert.deepEqual(stored.skipped, []);
  // Branch rows / switch lowering inside a stage
  // are unchanged by composition around them.
  const src = [
    "k: n?",
    "\tn = 0: 10",
    "\tn = 1: 20",
    "\t30",
    "g: x? x + 1",
    "c: k g",
    "r: c 1",
    "s: c 5",
  ].join("\n");
  assert.deepEqual(runLlvm(src, 15000, "x86-64").lines, valueLines(src, ["r", "s"]));
});

test("llvm: piece 15 — refusals kept, by name", () => {
  const cases: [string, string, string][] = [
    ["f: [% 2,]\nr: f [1 2 3]", "f", "a mapping point-free form is outside the slice (a later piece)"],
    ["add: x y? x + y\ndbl: x? x * 2\nc: add dbl\nr: (c 3) 4", "c", "a composition with a stage whose arity is not one is outside the slice (a later piece)"],
    ["add: x y? x + y\ninc: add (1 / 0)\nr: inc 5", "inc", "a partial application whose captured argument may be void is outside the slice (a later piece)"],
    ["f: [% 2]\nr: f 7", "f", "the operator % is outside the slice (a later piece)"],
  ];
  for (const [src, name, reason] of cases) {
    const result = compileProgramLlvm(src, deriveHeader(src).header, undefined, "x86-64");
    const found = result.skipped.find((s) => s.name === name);
    assert.equal(found?.reason, reason, src);
  }
});

test("llvm: piece 15 — IR: direct pipeline, no indirect call, musttail through composition", () => {
  const pipe = compileProgramLlvm(
    "g: x? x + 1\nh: x? x * 2\nc: g h\nr: c 5",
    deriveHeader("g: x? x + 1\nh: x? x * 2\nc: g h\nr: c 5").header,
    undefined,
    "x86-64",
  );
  assert.deepEqual(pipe.skipped, []);
  // The generated body is the direct chain and
  // the call site calls it (a named-stage pipeline
  // expands at the site only where every
  // intermediate mouth is fed a known-present
  // argument): no closure record, no indirect call.
  assert.match(pipe.ir, /define internal i64 @fnb\.c\(i64 %b0\) \{[^}]*call i64 @fnb\.g\(i64 %b0\)[^}]*call i64 @fnb\.h\(/s);
  assert.ok(!/call [^\n]*%[a-z][\w.]*\(/.test(pipe.ir), "no indirect call");
  assert.ok(!/(load|store)[^\n]*@sign_heap_ptr/.test(pipe.ir), "no closure record allocation");
  // A self-call through composition rewrites to
  // the direct tail call; a composed pipeline in
  // tail position keeps its last stage musttail.
  for (const src of [
    "dec: x? x - 1\nlp: n?\n\tn = 0: 0\n\t(dec lp) n\nr: lp 5",
    "dec: x? x - 1\nlp: n?\n\tn = 0: 0\n\tlp (dec n)\nr: lp 5",
  ]) {
    const result = compileProgramLlvm(src, deriveHeader(src).header, undefined, "x86-64");
    assert.deepEqual(result.skipped, []);
    assert.match(result.ir, /musttail call i64 @fnb\.lp\(/);
  }
});

/* ------------------------------------------------------------------ */
/* Piece 16: range analysis and the shared subtraction. An interval    */
/* over i64 per mouth and result proves where x-K cannot overflow;     */
/* there a branch row comparing x against K computes the difference   */
/* once and tests it against 0, and an exact `x - K` later in the      */
/* body reuses it. Measured in ~/workspace/probes/range: the W3        */
/* step's 4 instructions become 3; nsw neither folds nor survives      */
/* the shared form, so none is emitted. Unproven sites emit as         */
/* before.                                                             */
/* ------------------------------------------------------------------ */

test("llvm: piece 16 — IR: the proven W3 step shares its subtraction, at both levels", () => {
  const forms = [
    // The branch-row form: the invariant x in
    // [0, 2K) is found by the fixpoint (widening
    // thresholds from the program's literals).
    ["w3: n x?", "\tn = 0: x", "\tx < 1000000007: w3 (n - 1) (x * 2 + 1)",
     "\tw3 (n - 1) (x - 1000000007)", "r: w3 1000 1"].join("\n"),
    // The step form: the invariant crosses the
    // step/w3 call boundary through mouth and
    // result intervals.
    ["step: x?", "\tx < 1000000007: x * 2 + 1", "\tx - 1000000007",
     "w3: n x?", "\tn = 0: x", "\tw3 (n - 1) (step x)", "r: w3 1000 1"].join("\n"),
  ];
  for (const src of forms) {
    for (const lvl of ["O0", "O3"] as const) {
      const result = compileProgramLlvm(src, deriveHeader(src).header, undefined, "x86-64", lvl);
      assert.deepEqual(result.skipped, []);
      // The difference is computed once, tested
      // against 0, and reused by the arm's
      // subtraction: one `sub` of K in the module,
      // no compare against K, no nsw anywhere.
      assert.match(result.ir, /%dsub\.\d+ = sub i64 %[ab]\d+, 1000000007/);
      assert.match(result.ir, /icmp slt i64 %dsub\.\d+, 0/);
      assert.equal((result.ir.match(/sub i64 %[ab]\d+, 1000000007/g) ?? []).length, 1, lvl);
      assert.ok(!/icmp s\w+ i64 %[ab]\d+, 1000000007/.test(result.ir), `${lvl}: no compare against K`);
      assert.ok(!/\bnsw\b/.test(result.ir), `${lvl}: no nsw`);
    }
  }
});

test("llvm: piece 16 — IR: no proof, no shared form", () => {
  const cases: [string, string][] = [
    // A second call site outside the invariant
    // widens the mouth past the proof: the
    // INT64_MIN entry is the shared-subtraction
    // probe's divergence cell, and it must keep
    // the compare against K.
    ["entry outside the invariant",
     ["f: x?", "\tx < 1000000007: 1", "\tx - 1000000007",
      "a: f 5", "b: f -9223372036854775808"].join("\n")],
    // A mouth no live call site reaches is the
    // full range.
    ["unreached mouth",
     ["f: x?", "\tx < 1000000007: x * 2 + 1", "\tx - 1000000007", "r: 1"].join("\n")],
  ];
  for (const [name, src] of cases) {
    for (const lvl of ["O0", "O3"] as const) {
      const result = compileProgramLlvm(src, deriveHeader(src).header, undefined, "x86-64", lvl);
      assert.deepEqual(result.skipped, [], name);
      assert.ok(!/dsub/.test(result.ir), `${name} ${lvl}: no shared subtraction`);
      assert.match(result.ir, /icmp slt i64 %[ab]\d+, 1000000007/, `${name} ${lvl}`);
    }
  }
  // Since branch-void-no-fallthrough the later row
  // is reached only when the earlier condition did
  // not hold — a may-void arm no longer blocks the
  // refinement: the shared subtraction stands and
  // the compare against K is gone.
  const mayVoid = ["h: n x?", "\tn = 0: x", "\tx < 1000000007: x < 5",
    "\th (n - 1) (x - 1000000007)", "r: h 3 2000000000"].join("\n");
  for (const lvl of ["O0", "O3"] as const) {
    const result = compileProgramLlvm(mayVoid, deriveHeader(mayVoid).header, undefined, "x86-64", lvl);
    assert.deepEqual(result.skipped, [], "may-void arm refinement");
    assert.ok(/dsub/.test(result.ir), `may-void arm ${lvl}: shared subtraction stands`);
    assert.ok(!/icmp slt i64 %[ab]\d+, 1000000007/.test(result.ir), `may-void arm ${lvl}: no compare against K`);
  }
});

test("llvm: piece 16 — the boundary family answers as the value stage (O0 and -O3)", { skip: toolSkipX64 }, () => {
  const cases: [string, string, string[]][] = [
    ["boundary values of the proven step",
      ["f: x?", "\tx < 1000000007: x * 2 + 1", "\tx - 1000000007",
       "a: f 1000000007", "b: f 1000000006", "c: f 0", "d: f 2000000013"].join("\n"),
      ["a", "b", "c", "d"]],
    ["greater-or-equal form",
      ["f: x?", "\tx >= 1000000007: x - 1000000007", "\tx * 2 + 1",
       "a: f 2000000013", "b: f 5"].join("\n"),
      ["a", "b"]],
    ["literal on the left",
      ["f: x?", "\t1000000007 > x: x * 2 + 1", "\tx - 1000000007",
       "a: f 5", "b: f 2000000013"].join("\n"),
      ["a", "b"]],
    ["negative K",
      ["f: x?", "\tx < -100: x + 1", "\tx - -100", "a: f -200", "b: f 0"].join("\n"),
      ["a", "b"]],
    ["less-or-equal and greater forms",
      ["f: x?", "\tx <= 100: x + 1", "\tx - 100", "a: f 100", "b: f 101",
       "g: x?", "\tx > 100: x - 100", "\tx + 1", "c: g 101", "d: g 100"].join("\n"),
      ["a", "b", "c", "d"]],
    ["the W3 loop, both forms",
      ["w3: n x?", "\tn = 0: x", "\tx < 1000000007: w3 (n - 1) (x * 2 + 1)",
       "\tw3 (n - 1) (x - 1000000007)", "r: w3 1000 1"].join("\n"),
      ["r"]],
    ["the W3 loop through a step definition",
      ["step: x?", "\tx < 1000000007: x * 2 + 1", "\tx - 1000000007",
       "w3: n x?", "\tn = 0: x", "\tw3 (n - 1) (step x)", "r: w3 1000 1"].join("\n"),
      ["r"]],
    // No proof stands here, and the answers are
    // the oracle's at the extremes — the naive
    // shared form would answer the wrapped
    // difference at INT64_MIN.
    ["the divergence cell stays exact",
      ["f: x?", "\tx < 1000000007: 1", "\tx - 1000000007",
       "a: f 5", "b: f -9223372036854775808", "c: f 9223372036854775807"].join("\n"),
      ["a", "b", "c"]],
  ];
  for (const [name, src, names] of cases) {
    const want = interpreterLines(src, names);
    assert.deepEqual(runLlvm(src, 15000, "x86-64").lines, want, `${name} O0`);
    assert.deepEqual(runLlvmO3(src).lines, want, `${name} O3`);
  }
  // The may-void arm at the default level: the arm
  // comparison answers void at x = 999999993 and,
  // taken, that !_ is the answer
  // (branch-void-no-fallthrough). Under the
  // sharpened -O3 contract (piece 13) the arm
  // returns its carried value instead — branching
  // on being `!_` is outside that contract, pinned
  // here as its behavior.
  const mayVoid = ["h: n x?", "\tn = 0: x", "\tx < 1000000007: x < 5",
    "\th (n - 1) (x - 1000000007)", "r: h 3 2000000000"].join("\n");
  assert.deepEqual(runLlvm(mayVoid, 15000, "x86-64").lines, interpreterLines(mayVoid, ["r"]), "may-void arm O0");
  assert.deepEqual(runLlvmO3(mayVoid).lines, ["999999993"], "may-void arm O3: carried value, outside the contract");
  // The proven loop on riscv64 too: the shared
  // form is target-free IR, and the answer is
  // the oracle's there.
  const w3 = ["w3: n x?", "\tn = 0: x", "\tx < 1000000007: w3 (n - 1) (x * 2 + 1)",
    "\tw3 (n - 1) (x - 1000000007)", "r: w3 1000 1"].join("\n");
  assert.deepEqual(runLlvm(w3, 15000, "riscv64").lines, interpreterLines(w3, ["r"]), "w3 riscv64");
});

test("llvm: dynamic position index — bare mouth number opens the vessel (2026-12-11)", { skip: toolSkipX64 }, () => {
  const src = [
    "g : [~xs] i ? xs ' i",
    "a : g [10 20 30] 1",
    "b : g [10 20 30] 5",
    "c : g [10 20 30] -1",
    "d : g [10 20 30] -4",
  ].join("\n");
  assert.deepEqual(runLlvm(src, 15000, "x86-64").lines, interpreterLines(src, ["a", "b", "c", "d"]));
  // Under -O3 the slot loads directly (presence
  // assumed): in-range positions answer as the
  // oracle; an out-of-range dynamic read is outside
  // the contract and is not executed here.
  const inRange = [
    "g : [~xs] i ? xs ' i",
    "a : g [10 20 30] 1",
    "c : g [10 20 30] -1",
  ].join("\n");
  assert.deepEqual(runLlvmO3(inRange).lines, interpreterLines(inRange, ["a", "c"]));
  // Condition position: in-range-ness is the value
  // test at both levels.
  const cond = [
    "h : [~xs] i ?",
    "\txs ' i : 111",
    "\t222",
    "a : h [10 20] 1",
    "b : h [10 20] 5",
  ].join("\n");
  assert.deepEqual(runLlvm(cond, 15000, "x86-64").lines, interpreterLines(cond, ["a", "b"]));
  assert.deepEqual(runLlvmO3(cond).lines, interpreterLines(cond, ["a", "b"]));
  // A dynamic get inside a composed stage: the
  // mouth name travels with the synthetic pipeline.
  const composed = [
    "xs : [10 20 30]",
    "g : i ? xs ' i",
    "h : [+ 1] g",
    "a : h 0",
    "b : h 5",
  ].join("\n");
  assert.deepEqual(runLlvm(composed, 15000, "x86-64").lines, ["10 20 30", "20", "!_"]);
  // A dynamic name get is refused by name:
  // structures are outside this slice.
  const nameSrc = ["pt :", "\tx : 3", "f : [~p] [~k] ? p ' k~", "a : f pt `x`"].join("\n");
  const { header } = deriveHeader(nameSrc);
  const refused = compileProgramLlvm(nameSrc, header, undefined, "x86-64");
  assert.ok(
    refused.skipped.some(
      (s) => s.name === "f" && /dynamic name get is outside the slice/u.test(s.reason),
    ),
    JSON.stringify(refused.skipped),
  );
});

/* ------------------------------------------------------------------ */
/* The AArch64 target (2026-12-12): the third machine. The module     */
/* body is target-free — the target argument changes only the        */
/* header's triple / datalayout lines — so the answers below are     */
/* the riscv64 / x86-64 runs' answers and the value stage's. The     */
/* build cross-compiles with clang + the AArch64 runtime assets      */
/* (rt-aarch64.c / start-aarch64.S, the x86-64 Linux shape) and      */
/* executes under qemu-aarch64 user mode.                            */
/* ------------------------------------------------------------------ */

test("llvm: the aarch64 target changes only the module header", () => {
  const src = loopSource("k", 8, ["k: 42"], 10);
  const { header } = deriveHeader(src);
  const rv = compileProgramLlvm(src, header);
  const a64 = compileProgramLlvm(src, header, undefined, "aarch64");
  assert.ok(a64.ir.includes(`target triple = "aarch64-unknown-linux-gnu"`), a64.ir);
  assert.ok(
    a64.ir.includes(
      `target datalayout = "e-m:e-i8:8:32-i16:16:32-i64:64-i128:128-n32:64-S128"`,
    ),
    a64.ir,
  );
  // Lines 0-2 are the comment and the two header
  // lines; everything from %pair down is identical.
  const body = (ir: string) => ir.split("\n").slice(3).join("\n");
  assert.equal(body(a64.ir), body(rv.ir));
  assert.deepEqual(a64.compiled, rv.compiled);
  assert.deepEqual(a64.values, rv.values);
  assert.deepEqual(a64.arities, rv.arities);
  assert.deepEqual(a64.skipped, rv.skipped);
});

test("llvm aarch64: arithmetic, the void laws, sequences, and functions with branch blocks match the interpreter", { skip: toolSkipA64 }, () => {
  const src = [
    "a : 6 * 7",
    "b : a + 8",
    "c : 100 / 7",
    "d : (0 - 7) / 2",
    "v : 5 / 0",
    "w : ((3 < 2) | 7)",
    "xs : [10 20 30]",
    "r : xs ' 1",
    "down: n acc?",
    "\tn = 0: acc",
    "\tdown (n - 1) (acc + n)",
    "s : down 100 0",
  ].join("\n");
  const run = runLlvm(src, 30000, "aarch64");
  // interpreterLines speaks Int/void only; the
  // sequence line is pinned explicitly with the rest.
  assert.deepEqual(run.lines, ["42", "50", "14", "-3", "!_", "7", "10 20 30", "20", "5050"]);
});

test("llvm aarch64: musttail — a non-erased tail loop runs 300,000 turns in one process", { skip: toolSkipA64 }, () => {
  const loop = [
    "t: 300000",
    "down: n a?",
    "\tn = 0: a",
    "\tdown (n - 1) (a + 42)",
    "r: down (t + 0) 0",
  ].join("\n");
  assert.deepEqual(runLlvm(loop, 60000, "aarch64").lines, ["300000", "12600000"]);
});

/* ------------------------------------------------------------------ */
/* core0.2 heap list, first slice: allocations are nodes of a          */
/* bidirectional linked list (header [prev, next, slots|pin] before    */
/* the record base); a scalar-result call that may allocate marks      */
/* the tail before its arguments and deletes from the back after it    */
/* returns, GC-less. A memoized record pins its node.                  */
/* ------------------------------------------------------------------ */

test("llvm heap list: list globals and release only where the heap is used", () => {
  const scalar = "f: x? x * 2 + 1\nr: f 20";
  const s = compileProgramLlvm(scalar, deriveHeader(scalar).header, undefined, "x86-64");
  assert.ok(!s.ir.includes("@sign_heap_tail"), s.ir);
  assert.ok(!s.ir.includes("hrel."), s.ir);
  const big64 = Array.from({ length: 64 }, (_, i) => i + 1).join(" ");
  const walk = [
    "sum: [x ~xs]?",
    "\txs ' 0: x + (sum xs)",
    "\tx",
    `big: [${big64}]`,
    "r: sum big",
  ].join("\n");
  for (const lvl of ["O0", "O3"] as const) {
    const r = compileProgramLlvm(walk, deriveHeader(walk).header, undefined, "x86-64", lvl);
    assert.deepEqual(r.skipped, []);
    assert.ok(r.ir.includes("@sign_heap_tail = internal global ptr null"), r.ir);
    // The walk-fold sum allocates nothing (the
    // alloc-free walk proof, 2026-12-16), so its
    // call site carries no mark/release walk;
    // the heap globals stand for the record
    // construction itself.
    assert.ok(!r.ir.includes("hrel."), r.ir);
    assert.ok(r.ir.includes("@sign_heap_free"), r.ir);
  }
});

test("llvm heap list: alloc-free walk proof erases the release walk, allocating shapes keep it (2026-12-16)", () => {
  // A walk-fold / accumulator-walk definition
  // whose mouth claim generation accepts is an
  // explicit loop over the vessel pointer: no
  // rest copy, no allocation, so no mark/release
  // at its call sites (the pattern walk's hrel
  // was pure per-turn overhead — 12.07 vs C
  // 10.31 ns/turn where the scan, with no release
  // walk, already led). Where the proof does not
  // stand — the rest escapes into a slice, or the
  // argument itself allocates and dies with the
  // call — the release walk stays.
  const walk = [
    "sum: [x ~xs]?",
    "\txs ' 0: x + (sum xs)",
    "\tx",
    "big: [1 2 3]",
    "once: a? a + ((sum big) | 0)",
    "r: once 0",
  ].join("\n");
  const acc = [
    "go: [x ~xs] acc?",
    "\txs ' 0: go xs (acc + x)",
    "\tacc + x",
    "big: [1 2 3]",
    "r: go big 0",
  ].join("\n");
  const escape = [
    "sum: [x ~xs]?",
    "\txs ' 0: x + (sum xs) + ((xs ' 1~) ' 0)",
    "\tx",
    "big: [1 2 3]",
    "r: sum big",
  ].join("\n");
  const allocArg = [
    "sum: [x ~xs]?",
    "\txs ' 0: x + (sum xs)",
    "\tx",
    "r: sum [1 2 3]",
  ].join("\n");
  for (const lvl of ["O0", "O3"] as const) {
    for (const src of [walk, acc]) {
      const r = compileProgramLlvm(src, deriveHeader(src).header, undefined, "x86-64", lvl);
      assert.deepEqual(r.skipped, []);
      assert.ok(!r.ir.includes("hrel."), r.ir);
      assert.ok(!r.ir.includes("hmark."), r.ir);
    }
    for (const src of [escape, allocArg]) {
      const r = compileProgramLlvm(src, deriveHeader(src).header, undefined, "x86-64", lvl);
      assert.deepEqual(r.skipped, []);
      assert.ok(r.ir.includes("hrel.head."), r.ir);
    }
  }
});

test("llvm heap list: pattern walk answers hold and the heap stays bounded", { skip: toolSkipX64 }, () => {
  const big64 = Array.from({ length: 64 }, (_, i) => i + 1).join(" ");
  // 200,000 walks allocate ~3.6 GB of slices over
  // the run — past the 256 MiB area many times —
  // so completion itself proves deletion from the
  // back; the memoized `big` record must survive
  // every release (its node is pinned).
  const src = [
    "sum: [x ~xs]?",
    "\txs ' 0: x + (sum xs)",
    "\tx",
    `big: [${big64}]`,
    "once: a? a + ((sum big) | 0)",
    "lp: n a?",
    "\tn = 0: a",
    "\tlp (n - 1) (once a)",
    "r: lp 200000 0",
  ].join("\n");
  const bigLine = Array.from({ length: 64 }, (_, i) => i + 1).join(" ");
  assert.deepEqual(runLlvm(src, 60000, "x86-64").lines, [bigLine, "416000000"]);
  assert.deepEqual(runLlvmO3(src, 60000, "x86-64").lines, [bigLine, "416000000"]);
});

test("llvm heap list: identity and memo escape survive release", { skip: toolSkipX64 }, () => {
  // A record built inside a scalar-result call is
  // freed and its ground reused; a memoized record
  // read across such calls keeps its contents.
  const src = [
    "pick: [~xs]? xs ' 0",
    "big: [7 8 9]",
    "b: pick big",
    "c: pick [4 5 6]",
    "d: pick big",
    "r: b + c + d",
  ].join("\n");
  const lines = runLlvm(src, 60000, "x86-64").lines;
  assert.equal(lines[lines.length - 1], "18");
});

test("llvm heap list: holes below pinned nodes are freed and reused", { skip: toolSkipX64 }, () => {
  // Each phase tail-recurses 200,000 turns building
  // a 65-slot record per turn (musttail: no inner
  // release), then first-accesses a memoized table,
  // pinning its node above ~100 MB of garbage in
  // the same release segment. Release must unlink
  // past the pin and free-list the holes for exact-
  // size reuse; stopping at the pin (first slice)
  // leaks every phase's garbage past the area.
  const row = Array.from({ length: 64 }, () => "1").join(" ");
  const lines: string[] = ["sum: [x ~xs]?", "\txs ' 0: x + (sum xs)", "\tx"];
  for (let i = 0; i < 8; i++) lines.push(`t${i}: [${i + 1} ${i + 2} ${i + 3}]`);
  for (let i = 0; i < 8; i++) {
    lines.push(`ph${i}: n a?`);
    lines.push(`\tn = 0: a + ((t${i} ' 0) | 0)`);
    lines.push(`\tph${i} (n - 1) (a + ((sum [${row}]) | 0))`);
  }
  lines.push("r: " + Array.from({ length: 8 }, (_, i) => `(ph${i} 200000 0)`).join(" + "));
  const src = lines.join("\n");
  const expected = String(8 * 200000 * 64 + 36);
  const out = runLlvm(src, 60000, "x86-64").lines;
  assert.equal(out[out.length - 1], expected);
  const out3 = runLlvmO3(src, 60000, "x86-64").lines;
  assert.equal(out3[out3.length - 1], expected);
});

test("llvm: array scan — static record, memo fast path, range elision, scan loop (2026-12-13)", { skip: toolSkipX64 }, () => {
  const big64 = Array.from({ length: 64 }, (_, i) => i + 1).join(" ");
  const src = [
    "scan: i a?",
    "\ti < 64: scan (i + 1) (a + ((big ' i) | 0))",
    "\ta",
    `big: [${big64}]`,
    "r: scan 0 0",
    "s: scan 60 100",
    "t: scan 64 7",
  ].join("\n");
  assert.deepEqual(runLlvm(src, 15000, "x86-64").lines.slice(1), interpreterLines(src, ["r", "s", "t"]));
  assert.deepEqual(runLlvmO3(src).lines, ["1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31 32 33 34 35 36 37 38 39 40 41 42 43 44 45 46 47 48 49 50 51 52 53 54 55 56 57 58 59 60 61 62 63 64", "2080", "350", "7"]);
  const { header } = deriveHeader(src);
  const ir = compileProgramLlvm(src, header, undefined, "x86-64").ir;
  // The literal record is a static constant; the
  // scan body loads its address invariantly, with
  // no getter call, no negative-index select, and
  // an explicit vectorizable loop.
  assert.ok(ir.includes("@memo.big.record = private unnamed_addr constant [65 x i64]"), ir);
  const scan = bodyIr(ir, "scan");
  assert.ok(scan.includes("!invariant.load"), scan);
  assert.ok(!scan.includes("call"), scan);
  assert.ok(!scan.includes("neg."), scan);
  assert.ok(scan.includes("llvm.loop.vectorize.enable"), scan);
  // A runtime-built record takes the memo fast
  // path: done-test and invariant load inline,
  // the getter only on the miss.
  const expr64 = Array.from({ length: 64 }, (_, i) => `(0 + ${i + 1})`).join(" ");
  const rt = [
    "scan: i a?",
    "\ti < 64: scan (i + 1) (a + ((big ' i) | 0))",
    "\ta",
    `big: [${expr64}]`,
    "r: scan 0 0",
  ].join("\n");
  assert.deepEqual(runLlvm(rt, 15000, "x86-64").lines.slice(1), interpreterLines(rt, ["r"]));
  const rtIr = compileProgramLlvm(rt, deriveHeader(rt).header, undefined, "x86-64").ir;
  const rtScan = bodyIr(rtIr, "scan");
  assert.ok(rtScan.includes("load i32, ptr @memo.big.done"), rtScan);
  assert.ok(rtScan.includes("!invariant.load"), rtScan);
  assert.ok(rtScan.includes("llvm.loop.vectorize.enable"), rtScan);
  // The scan allocates nothing per call (the
  // record is memoized once and pinned; a dynamic
  // get only loads), so its call sites carry no
  // heap mark/release — that walk was the
  // remaining per-turn cost (2026-12-13).
  assert.ok(!rtScan.includes("sign_heap_tail"), rtScan);
  const once = [
    "big: [(0 + 1) (0 + 2) (0 + 3)]",
    "scan: i a?",
    "\ti < 3: scan (i + 1) (a + ((big ' i) | 0))",
    "\ta",
    "once: a? a + ((scan 0 0) | 0)",
    "r: once 10",
  ].join("\n");
  const onceIr = compileProgramLlvm(once, deriveHeader(once).header, undefined, "x86-64").ir;
  assert.ok(!bodyIr(onceIr, "once").includes("sign_heap_tail"), bodyIr(onceIr, "once"));
  assert.deepEqual(runLlvm(once, 15000, "x86-64").lines.slice(1), interpreterLines(once, ["r"]));
  // An allocating argument still marks/releases
  // at the call site even when the callee never
  // allocates: the slice copy dies with the call.
  const argAlloc = [
    "f: x? x + 1",
    "r: f (([10 20 30] ' [0]) ' 0)",
  ].join("\n");
  const argIr = compileProgramLlvm(argAlloc, deriveHeader(argAlloc).header, undefined, "x86-64").ir;
  assert.ok(getterIr(argIr, "r").includes("sign_heap_tail"), getterIr(argIr, "r"));
  assert.deepEqual(runLlvm(argAlloc, 15000, "x86-64").lines, interpreterLines(argAlloc, ["r"]));
  // An unproven index keeps the general dynamic
  // get: negative counts from the back, out of
  // range answers void.
  const dyn = [
    "g: i? big ' i",
    "big: [10 20 30]",
    "a: g -1",
    "b: g 5",
    "c: g 0",
  ].join("\n");
  assert.deepEqual(runLlvm(dyn, 15000, "x86-64").lines.slice(1), interpreterLines(dyn, ["a", "b", "c"]));
});

test("llvm: walk fold — pattern recursion as explicit loop (2026-12-13)", { skip: toolSkipX64 }, () => {
  const expr64 = Array.from({ length: 64 }, (_, i) => `(0 + ${i + 1})`).join(" ");
  const src = [
    "sum: [x ~xs]?",
    "\txs ' 0: x + (sum xs)",
    "\tx",
    `big: [${expr64}]`,
    "r: sum big",
    "u: sum [10 20 30]",
  ].join("\n");
  assert.deepEqual(runLlvm(src, 15000, "x86-64").lines.slice(1), ["2080", "60"]);
  assert.deepEqual(runLlvmO3(src).lines.slice(1), ["2080", "60"]);
  const ir = compileProgramLlvm(src, deriveHeader(src).header, undefined, "x86-64").ir;
  const sum = bodyIr(ir, "sum");
  // The rest is only dismantled, so no spread
  // copy and no recursive call: an explicit
  // vectorizable loop over the vessel.
  assert.ok(sum.includes("walkloop"), sum);
  assert.ok(sum.includes("llvm.loop.vectorize.enable"), sum);
  assert.ok(!sum.includes("call"), sum);
  assert.ok(!sum.includes("sign_heap_tail"), sum);
  // A rest whose identity is observed (returned)
  // keeps the general generation with its copy.
  const esc = [
    "tailOf: [x ~xs]?",
    "\txs ' 0: xs",
    "\txs",
    "r: tailOf [1 2 3]",
  ].join("\n");
  const escIr = compileProgramLlvm(esc, deriveHeader(esc).header, undefined, "x86-64").ir;
  assert.ok(!bodyIr(escIr, "tailOf").includes("walkloop"), bodyIr(escIr, "tailOf"));
  assert.deepEqual(runLlvm(esc, 15000, "x86-64").lines, ["2 3"]);
});

test("llvm: accumulator walk fold — explicit acc as loop (2026-12-13)", { skip: toolSkipX64 }, () => {
  const expr64 = Array.from({ length: 64 }, (_, i) => `(0 + ${i + 1})`).join(" ");
  const src = [
    "go: [x ~xs] acc?",
    "\txs ' 0: go xs (acc + x)",
    "\tacc + x",
    `big: [${expr64}]`,
    "r: go big 100",
    "u: go [10 20 30] 5",
    "v: go [7 8] 5",
  ].join("\n");
  // The recursive call's acc + x may be void in
  // the presence analysis, so this shape was
  // refused at the default level before the
  // recognition; the loop answers the void pair
  // for an absent vessel or accumulator instead
  // of observing the compressed function value.
  assert.deepEqual(runLlvm(src, 15000, "x86-64").lines.slice(1), ["2180", "65", "20"]);
  assert.deepEqual(runLlvmO3(src).lines.slice(1), ["2180", "65", "20"]);
  const ir = compileProgramLlvm(src, deriveHeader(src).header, undefined, "x86-64").ir;
  const go = bodyIr(ir, "go");
  assert.ok(go.includes("awalkloop"), go);
  assert.ok(go.includes("llvm.loop.vectorize.enable"), go);
  assert.ok(!go.includes("call"), go);
  assert.ok(!go.includes("sign_heap_tail"), go);
});

test("llvm: construction walk admission — push accumulator build (2026-12-13)", { skip: toolSkipX64 }, () => {
  const expr64 = Array.from({ length: 64 }, (_, i) => `(0 + ${i + 1})`).join(" ");
  const src = [
    "push: [~acc] x?",
    "\tacc [x]",
    "go: [x ~xs] [~acc]?",
    "\txs ' 0: go xs (push acc (x * 2))",
    "\tpush acc (x * 2)",
    "sum: [x ~xs]?",
    "\txs ' 0: x + (sum xs)",
    "\tx",
    `big: [${expr64}]`,
    "r: sum (go big [0 0])",
    "u: sum (go [10 20 30] [5 5])",
    "v: (go [7 8] [0 0]) ' 2",
  ].join("\n");
  // Refused before the recognition at both
  // levels (binding law at the default level,
  // shape pass under -O3); the loop allocates
  // the output once at its final length.
  assert.deepEqual(runLlvm(src, 15000, "x86-64").lines.slice(1), ["4160", "130", "14"]);
  assert.deepEqual(runLlvmO3(src).lines.slice(1), ["4160", "130", "14"]);
  const ir = compileProgramLlvm(src, deriveHeader(src).header, undefined, "x86-64").ir;
  const go = bodyIr(ir, "go");
  assert.ok(go.includes("bwalkcopyloop"), go);
  assert.ok(go.includes("bwalkfillloop"), go);
  assert.ok(go.includes("llvm.loop.vectorize.enable"), go);
  assert.ok(!go.includes("call"), go);
});

test("llvm: product/spread cons walk admission — nested cons build (2026-12-13)", { skip: toolSkipX64 }, () => {
  const spread = [
    "go: [x ~xs]?",
    "\txs ' 0: [(x * 2) ~(go xs)]",
    "\t[x * 2]",
    "r: go [1 2 3]",
    "u: ((go [1 2 3]) ' 1) ' 1",
  ].join("\n");
  const product = [
    "go: [x ~xs]?",
    "\txs ' 0: (x * 2), (go xs)",
    "\t[x * 2]",
    "r: go [1 2 3]",
    "u: (go [7 8 9]) ' 1",
  ].join("\n");
  // Both spellings were refused outright before
  // the recognition (a product / a marked form
  // outside the slice); the answer is the
  // oracle's nested cons record, built from the
  // tail in one backward loop. Varying exact
  // lengths seed only the shared prefix claim,
  // so a head get still reads its scalar.
  const varying = [
    "go: [x ~xs]?",
    "\txs ' 0: [(x * 2) ~(go xs)]",
    "\t[x * 2]",
    "r: (go [1 2 3]) ' 0",
    "u: (go [7 8]) ' 0",
  ].join("\n");
  assert.deepEqual(runLlvm(spread, 15000, "x86-64").lines, ["2 [4 6]", "6"]);
  assert.deepEqual(runLlvmO3(spread).lines, ["2 [4 6]", "6"]);
  assert.deepEqual(runLlvm(product, 15000, "x86-64").lines, ["2 [4 6]", "16 18"]);
  assert.deepEqual(runLlvmO3(product).lines, ["2 [4 6]", "16 18"]);
  assert.deepEqual(runLlvm(varying, 15000, "x86-64").lines, ["2", "14"]);
  const ir = compileProgramLlvm(spread, deriveHeader(spread).header, undefined, "x86-64").ir;
  const go = bodyIr(ir, "go");
  assert.ok(go.includes("cwalkloop"), go);
  assert.ok(!go.includes("call"), go);
});

test("llvm: map composition fusion — one map loop, no intermediate (2026-12-13)", { skip: toolSkipX64 }, () => {
  const src = [
    "f: [+ 1,]",
    "g: [* 2,]",
    "c: f g",
    "r: c [1 2 3]",
    "u: ([+ 1,] [* 2,] [1 2 3])",
    "v: f [1 2 3]",
  ].join("\n");
  assert.deepEqual(runLlvm(src, 15000, "x86-64").lines, ["4 6 8", "4 6 8", "2 3 4"]);
  assert.deepEqual(runLlvmO3(src).lines, ["4 6 8", "4 6 8", "2 3 4"]);
  const scalar = "f: [+ 1,]\nr: f 5\nw: (f (1/0)) + 1";
  assert.deepEqual(runLlvm(scalar, 15000, "x86-64").lines, ["6", "1"]);
  const ir = compileProgramLlvm(src, deriveHeader(src).header, undefined, "x86-64").ir;
  const c = bodyIr(ir, "c");
  assert.ok(c.includes("maploop"), c);
  assert.ok(c.includes("llvm.loop.vectorize.enable"), c);
  assert.ok(!c.includes("call"), c);
});

test("llvm: nested-sum consumer admission — walk-fold over a cons result (2026-12-13)", { skip: toolSkipX64 }, () => {
  const src = [
    "go: [x ~xs]?",
    "\txs ' 0: [(x * 2) ~(go xs)]",
    "\t[x * 2]",
    "sum: [y ~ys]?",
    "\tys ' 0: y + (sum ys)",
    "\ty",
    "r: sum (go [1 2 3])",
    "u: sum [10 [20 30]]",
  ].join("\n");
  // The oracle binds the spread rest to the tail
  // record itself, so the ordinary walk-fold sum
  // sums the nested cons chain; it was refused
  // because the mouth claim joined the external
  // nested claim with the recursive rest claim to
  // seq-mixed. One exact nested claim at every
  // external site seeds the mouth, and generation
  // follows the tail pointers at that static
  // depth — no rest copy, no recursion call.
  assert.deepEqual(runLlvm(src, 15000, "x86-64").lines, ["12", "60"]);
  assert.deepEqual(runLlvmO3(src).lines, ["12", "60"]);
  const ir = compileProgramLlvm(src, deriveHeader(src).header, undefined, "x86-64").ir;
  const sum = bodyIr(ir, "sum");
  assert.ok(sum.includes("nwalkacc"), sum);
  assert.ok(!sum.includes("call"), sum);
  // Varying depths keep their named refusal: the
  // innermost scalar and a tail record are the
  // same i64 slot, and no runtime test separates
  // them soundly.
  const varying = [
    "go: [x ~xs]?",
    "\txs ' 0: [(x * 2) ~(go xs)]",
    "\t[x * 2]",
    "sum: [y ~ys]?",
    "\tys ' 0: y + (sum ys)",
    "\ty",
    "r: sum (go [1 2 3])",
    "u: sum (go [7 8])",
  ].join("\n");
  const refused = compileProgramLlvm(varying, deriveHeader(varying).header, undefined, "x86-64");
  assert.ok(refused.skipped.some((s) => s.name === "sum"), JSON.stringify(refused.skipped));
});

test("llvm: double-double float admission — pair arithmetic, exact Int join, finite law (2026-12-15)", { skip: toolSkipX64 }, () => {
  // A Number as an unevaluated (hi, lo) f64 pair in
  // one 128-bit SIMD register (~106-bit mantissa;
  // fp128 is a software libcall on every target —
  // probes/auto-fpu). The pair is more exact than
  // the value stage's f64 Float: 0.1 + 0.2 is 0.3
  // here, and an Int past 2^53 joins exactly, so
  // these lines are pinned to the DD answers, not
  // to printValue. Division by zero answers !_.
  const src = [
    "a: 1.5 + 2.25",
    "b: 0.1 + 0.2",
    "c: 2.0 * 3.5",
    "d: 7.0 / 2.0",
    "e: 1.0 / 0.0",
    "f: 9007199254740993 + 0.5",
    "g: 1.5 < 2.5",
    "h: 2.5 < 1.5",
    "i: 3 + 0.5",
    "j: 4.0",
    "k: 0.5 - 1.5",
    "xs: [1.5 2.5]",
    "m: 1.5 == 1.5",
    "n: 1.5 == 3",
    "o: 1.5 = 1.5",
  ].join("\n");
  const lines = [
    "3.75", "0.3", "7.0", "3.5", "!_",
    "9007199254740993.5", "1.5", "!_", "3.5",
    "4.0", "-1.0", "1.5 2.5", "1.5", "!_", "1.5",
  ];
  assert.deepEqual(runLlvm(src, 15000, "x86-64").lines, lines);
  // -O3 assumes presence proven (its contract), so
  // it is measured on the all-present subset: the
  // !_ answers above are outside that contract.
  const present = "a: 1.5 + 2.25\nb: 0.1 + 0.2\nc: 2.0 * 3.5\nd: 7.0 / 2.0";
  assert.deepEqual(runLlvmO3(present).lines, ["3.75", "0.3", "7.0", "3.5"]);
  if (!toolSkipA64) assert.deepEqual(runLlvm(src, 15000, "aarch64").lines, lines);
  if (!toolSkip) assert.deepEqual(runLlvm(src, 30000, "riscv64").lines, lines);
  const ir = compileProgramLlvm(src, deriveHeader(src).header, undefined, "x86-64").ir;
  assert.ok(ir.includes("declare void @sign_print_float(i64, i32)"), ir);
  assert.ok(ir.includes("<2 x double>"), ir);
  // Dekker splitting stands in for the missing
  // baseline FMA on x86-64; aarch64/riscv64 call
  // the FMA intrinsic.
  assert.ok(!ir.includes("llvm.fma"), ir);
  const irA = compileProgramLlvm(src, deriveHeader(src).header, undefined, "aarch64").ir;
  assert.ok(irA.includes("llvm.fma.f64"), irA);
  // A float beside an Int in a join has no one
  // shape claim and is refused by name, never a
  // silent box-pointer reading.
  const mixed = "f: x?\n\tx < 2: 1.5\n\t9\na: f 1";
  const refused = compileProgramLlvm(mixed, deriveHeader(mixed).header, undefined, "x86-64");
  assert.ok(refused.skipped.some((s) => s.name === "a"), JSON.stringify(refused.skipped));
});
