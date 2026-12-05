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

/** Compile, build, and run like runLlvm, but for
 *  corpora where some definitions are expected to
 *  be skipped: the caller asserts the skips itself
 *  and compares only the compiled definitions'
 *  lines. */
function runCompiled(source: string, timeout = 15000): { lines: string[]; result: LlvmCompileResult } {
  const { header } = deriveHeader(source);
  const result = compileProgramLlvm(source, header);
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

test("llvm: the binding law — a bare void-argument call is skipped, and in a tolerant position it reads as absent", { skip: toolSkip }, () => {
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
    // answers the function f itself, which this
    // stage cannot print or hold — the definition
    // is skipped, not approximated.
    "c: f (1 / 0)",
    "d: f 500",
  ].join("\n");
  const { lines, result } = runCompiled(src);
  const reasons = new Map(result.skipped.map((s) => [s.name, s.reason]));
  assert.deepEqual([...reasons.keys()], ["c"]);
  assert.match(reasons.get("c") as string, /may answer a function value/);
  assert.deepEqual(lines, interpreterLines(src, result.values));
  // Stated plainly: q is 0 because the partial
  // application is read as absent by the `+ 0`.
  // (Had the body run on the void pair — this
  // stage's pre-law behavior — q would print 10,
  // the surviving side of the body's own sum.)
  assert.deepEqual(lines, ["42", "15", "0", "5", "!_"]);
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
/* stage's own answer (via evaluateProgram), and a definition whose    */
/* answer would be a function value is skipped with its reason         */
/* rather than approximated. The boundary — where a function value     */
/* reads as absent, and where it is observable — was measured in       */
/* ~/workspace/probes/llvm-kp/law-probe-b and law-probe-d.             */
/* ------------------------------------------------------------------ */

test("llvm: the binding law — bare void-argument calls are skipped, the rest of the program runs", { skip: toolSkip }, () => {
  const src = [
    // Each bare call below answers the function
    // itself in the value stage (the void argument
    // binds nothing and mouths remain), whatever
    // the argument's position or the body's use of
    // its parameter — so each is skipped here.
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
  assert.deepEqual(result.values, ["d", "n", "j"]);
  const reasons = new Map(result.skipped.map((s) => [s.name, s.reason]));
  assert.deepEqual([...reasons.keys()], ["c", "m", "i"]);
  for (const name of ["c", "m", "i"]) {
    assert.match(reasons.get(name) as string, /may answer a function value/);
  }
  assert.deepEqual(lines, interpreterLines(src, result.values));
  assert.deepEqual(lines, ["6", "7", "42"]);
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
  const getE = result.ir.slice(result.ir.indexOf("define %pair @get.e"));
  assert.match(getE, /br i1 %\S+, label %docall\.\d+, label %partial\.\d+/);
  assert.match(getE, /phi i64 \[ %\S+, %docall\.\d+ \], \[ 0, %partial\.\d+ \]/);
  // d's call site passes a literal: the argument is
  // kp, so its getter calls g directly — no branch,
  // no phi. (The A1 structural test above guards
  // the same exemption inside a loop body.)
  const getD = result.ir.slice(result.ir.indexOf("define %pair @get.d"));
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

test("llvm: the binding law — a definition holding a partial application is skipped, with what stands on it", () => {
  const src = [
    "g : y ? y + 1",
    // c's own answer is the function g itself —
    // observable, so c is skipped even though the
    // only use of c below would read it as absent.
    "c : g (1 / 0)",
    "e : c + 1",
  ].join("\n");
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header);
  assert.deepEqual(result.compiled, ["g"]);
  const reasons = new Map(result.skipped.map((s) => [s.name, s.reason]));
  assert.match(reasons.get("c") as string, /may answer a function value/);
  assert.match(reasons.get("e") as string, /stands on c, which is outside the slice/);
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

test("llvm: the binding law — a function value bound into a mouth, or escaping through |, is declined", () => {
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
  // the function for e) — observable at e's root,
  // so e is skipped; folded into arithmetic first
  // (e2), the same value is read as absent and
  // the definition compiles.
  const srcOr = [
    "g : y ? y + 1",
    "e : (1 / 0) | (g (1 / 0))",
    "e2 : (((1 / 0) | (g (1 / 0))) | 7) + 1",
  ].join("\n");
  const orResult = compileProgramLlvm(srcOr, deriveHeader(srcOr).header);
  assert.deepEqual(orResult.compiled, ["g", "e2"]);
  assert.match(
    (orResult.skipped.find((s) => s.name === "e") as { reason: string }).reason,
    /may answer a function value/,
  );
});

test("llvm: the binding law — written partial applications and over-application stay outside the slice", () => {
  const src = [
    "h : x y ? x + y",
    // Over-application: the reader shapes the
    // surplus application as a sequence (the
    // arity-exact call and the remaining items),
    // and the value stage reads such a chain only
    // as an unforced application value — forcing
    // one with arithmetic is not-yet there. There
    // is no computed shape for this stage to
    // reproduce; forcing a held partial
    // application is the $/@ machinery, a later
    // piece.
    "w : h (1 / 0) 4 5",
    // A written partial application is a function
    // value outright.
    "u : h 3",
  ].join("\n");
  const { header } = deriveHeader(src);
  const result = compileProgramLlvm(src, header);
  assert.deepEqual(result.compiled, ["h"]);
  const reasons = new Map(result.skipped.map((s) => [s.name, s.reason]));
  assert.match(reasons.get("w") as string, /a sequence is outside the slice/);
  assert.match(reasons.get("u") as string, /argument count differs/);
});
