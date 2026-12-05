import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProgramLlvm } from "../src/llvm.js";
import type { LlvmCompileResult } from "../src/llvm.js";
import { evaluateProgram } from "../src/evaluate.js";
import { deriveHeader } from "../src/types.js";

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

/** Turn IR text into a freestanding riscv64 ELF
 *  with clang + lld and the stage's runtime assets:
 *  entry at 0x80000000, answers on the UART, the
 *  test finisher ends the run. */
function buildElf(ir: string): string {
  const dir = mkdtempSync(join(tmpdir(), "sign-llvm-"));
  const ll = join(dir, "prog.ll");
  const elf = join(dir, "prog.elf");
  writeFileSync(ll, ir);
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

/** Compile, build, run under QEMU's virt machine,
 *  and return the lines printed on the UART plus
 *  the compile result. Asserts nothing was skipped:
 *  the run corpora are inside the slice. */
function runLlvm(source: string, timeout = 15000): { lines: string[]; result: LlvmCompileResult } {
  const { header } = deriveHeader(source);
  const result = compileProgramLlvm(source, header);
  assert.deepEqual(
    result.skipped,
    [],
    `expected no skips, got ${JSON.stringify(result.skipped)}`,
  );
  const elf = buildElf(result.ir);
  const out = execFileSync(
    "qemu-system-riscv64",
    ["-M", "virt", "-m", "4096", "-bios", "none", "-kernel", elf, "-display", "none", "-monitor", "none", "-serial", "stdio"],
    { encoding: "utf8", timeout },
  );
  return { lines: out.split("\n").filter((l) => l.length > 0), result };
}

/** The interpreter's printed answers for the given
 *  definitions, in order: an Int as decimal, a void
 *  as `!_` — the UART's own spellings. */
function interpreterLines(source: string, names: readonly string[]): string[] {
  const { values } = evaluateProgram(source);
  const byName = new Map<string, string>();
  for (const v of values) {
    // A definition line's text is `name : …` or
    // `name: …`, depending on how it was written.
    const name = (v.text.split(" : ")[0] as string).split(":")[0]?.trim() as string;
    if (v.value?.type === "int") byName.set(name, v.value.value.toString());
    else if (v.value?.type === "void") byName.set(name, "!_");
  }
  return names.map((n) => {
    const s = byName.get(n);
    assert.ok(s !== undefined, `the interpreter has no Int/void answer for ${n}`);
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
  assert.ok(result.ir.includes("musttail call %pair @fn.down"));
});

test("llvm: definitions outside the slice are skipped with reasons", () => {
  const src = ["s : `text`", "t : s", "m : 10 % 3", "a : 6 * 7"].join("\n");
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header);
  assert.deepEqual(result.compiled, ["a"]);
  assert.deepEqual(result.values, ["a"]);
  const reasons = new Map(result.skipped.map((s) => [s.name, s.reason]));
  assert.equal(reasons.size, 3);
  assert.match(reasons.get("s") as string, /string literal is outside the slice/);
  assert.match(reasons.get("t") as string, /stands on s, which is outside the slice/);
  assert.match(reasons.get("m") as string, /operator % is outside the slice/);
});

test("llvm: a program with skipped definitions still runs its compiled part", { skip: toolSkip }, () => {
  const src = ["s : `text`", "t : s", "a : 6 * 7"].join("\n");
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

test("llvm: functions and branch blocks match the interpreter — a !_ arm falls through", { skip: toolSkip }, () => {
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
  // The fall-through, stated plainly: f 1's arm is
  // 5 / 0, so f 1 answers the default row's 40.
  assert.deepEqual(lines, ["42", "4200", "7", "40", "40"]);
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
  const start = ir.indexOf(`define %pair @fn.${name}`);
  assert.ok(start >= 0, `no @fn.${name} in the module`);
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

test("llvm: proven presence removes the select machinery from A1's loop", () => {
  const src = loopSource("k", 8, ["k: 42"], 10);
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header);
  const down = fnIr(result.ir, "down");
  // k is a literal definition and both of down's
  // parameters are present at every call site, so
  // the eight adds are plain operations — no
  // surviving-side select remains around them.
  // The one select left is the `n = 0`
  // comparison's own value select: a comparison
  // is never known present.
  const selects = down.match(/= select /g) ?? [];
  assert.equal(selects.length, 1, down);
  assert.ok(down.includes("musttail call %pair @fn.down"));
  assert.ok(down.includes("add i64"));
});

test("llvm: a parameter passed a maybe-void argument at one call site is not known present", { skip: toolSkip }, () => {
  const src = [
    // Every call site passes a literal: x is kp.
    "inc: x ? x + 1",
    "a: inc 41",
    // One of f's call sites passes a maybe-void
    // argument, so x must NOT be treated as known
    // present: the comparison in the body reads
    // the argument's real flag.
    "f: x ? x < 100",
    "b: f 5",
    "c: f (1 / 0)",
    "d: f 500",
  ].join("\n");
  const { lines } = runLlvm(src);
  // Stated plainly: f (1 / 0) is void because the
  // comparison runs over a void operand. (Had f's
  // parameter been treated as kp, the comparison
  // would have read a constant present flag and c
  // would print the void argument's value slot, 1.)
  // The value stage reads a void-argument
  // application as unforced — it answers the
  // function — so this corpus pins the compiled
  // stages' law directly; the riscv oracle prints
  // the same lines for it.
  assert.deepEqual(lines, ["42", "5", "!_", "!_"]);
});

test("llvm: a parameter that is not known present keeps the selects in its body's arithmetic", () => {
  const src = [
    "h: x ? x + 10",
    "a: h 5",
    "b: h (1 / 0)",
  ].join("\n");
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header);
  // The (1 / 0) call site keeps x unproven, so the
  // body's `x + 10` is generated with the general
  // pair machinery: the surviving-side select and
  // the value select both remain.
  const selects = fnIr(result.ir, "h").match(/= select /g) ?? [];
  assert.ok(selects.length >= 2, fnIr(result.ir, "h"));
});
