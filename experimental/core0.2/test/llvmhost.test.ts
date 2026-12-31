import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { evaluateProgram } from "../src/evaluate.js";
import {
  compileSplitNative,
  nativeTest,
  runSeqNative,
} from "./native-harness.js";

/** llvm.sn — the Sign-written LLVM IR emitter, fourth
 *  slice — is wired into main.sn (llvm@~) and also runs
 *  standalone in type.sn's shape: it
 *  spreads tools / lexer / parser with @~, reads the
 *  program handed in through its `src` input (Int code
 *  points), and answers LLVM IR text as the exported
 *  value definition `ir`, again Int code points.
 *
 *  The slice carries presence pairs `{ i64, i1 }`:
 *  value definitions and function definitions whose
 *  seats are plain names or bracket seats
 *  (`[x ~xs]`, `[x y]`; seats also arrive as pairs),
 *  bodies over Int literals, `!_`, seat names,
 *  zero-arity value names, `+ - * / %` (a void side
 *  survives on the other; division by zero and
 *  INT_MIN / -1 are void), comparisons (equality and
 *  order families, chains taking the middle), `&`,
 *  `|` rescue, branch blocks, brackets, vessel
 *  construction `[a b c]` (void items drop, items
 *  all one depth — nested vessels admitted), positional get and open slice over a
 *  vessel, and calls to known definitions — a call
 *  fires only when every argument is present,
 *  otherwise the pair is void. A vessel is a malloc'd
 *  record `[length, (value, presence) ...]` carried
 *  as an i64 pointer; the empty vessel is void.
 *  Scalar/vessel kinds are tracked statically, so a
 *  kind-mismatched call or operation is outside the
 *  slice. A finite range `[a ~ b]` / `[a ~+ d ~ b]`
 *  (`~-` / `~*` too, end proven present) is a lazy
 *  descriptor record carried at vessel kind; the
 *  get / rest helpers dispatch on its -1 header and
 *  walk the terms, so positional get, open slice,
 *  and bracket seats work over it. A structure with
 *  scalar fields (indented rows under a definition or
 *  in a bracket, or one bracketed field) is a record
 *  [-2, count, (name id, value, presence) ...] at its
 *  own kind; a void field keeps its seat, name get, positional
 *  get, and open slice (names kept) read it through
 *  helpers. Sibling field references, nested
 *  structure fields, and bracket seats receiving a
 *  structure stay outside. A scalar input name (no
 *  definition) is a weak_odr pair global
 *  @sign.input.<id>, void by default, a strong host
 *  definition wins; a `#` definition gets an out
 *  alias @sign.out.<id> to its pair definition.
 *  Composition and alias definitions (`c: f g`,
 *  `c: f`) are desugared by the parser into a
 *  function definition with synthetic seats, so they
 *  are admitted as ordinary definitions — multi-name
 *  composition only when every name is arity 1 with
 *  a plain seat and a provably scalar result, since
 *  the value stage reads a vessel-returning
 *  composition as a coproduct sequence, not as
 *  nested calls; forward composition likewise stays
 *  outside, named. A parameter block (R107) with
 *  scalar defaults is admitted: present arguments
 *  compress onto the seats (a void argument binds
 *  nothing), a missing plain seat makes the call
 *  void, a missing default seat is passed void and
 *  filled in the callee prologue by evaluating the
 *  default there (only on the absent branch, with
 *  the earlier seats bound); an all-default
 *  definition read by name alone runs on its
 *  defaults. A bracket seat beside a default, a
 *  vessel default, and a default reading a later
 *  seat stay outside, named.
 *  `~/` / `~^` steps walk in the same helper (a zero
 *  divisor, INT_MIN / -1, a negative exponent, an
 *  exponent over 64 for |term| >= 2, and an overflowing
 *  power have no next term, as in the oracle). An
 *  uncapped range and re-stepping stay outside.
 *  A definition outside the slice (mixed-depth
 *  vessel, open range, sibling-referencing structure, ...) is named in an IR
 *  comment
 *  (`; <name> sign.<id>: outside the slice`) instead
 *  of being silently dropped or guessed at, and so
 *  is a definition calling outside the slice.
 *  Symbols are `@sign.<name id>`
 *  with the source name in the preceding comment, so a
 *  name that is not an LLVM identifier cannot break the
 *  module.
 *
 *  Slice 4 adds presence erasure in the TS emitter's kp
 *  direction: a definition proven always-present (literal,
 *  closed `+ - *` over kp operands, `/ %` by a nonzero
 *  literal, kp value name, kp call with kp arguments,
 *  `&` both kp, `|` either kp, a branch block whose row
 *  scan reaches a deciding present row; plain seats and
 *  scalar result only) joins a least fixpoint and gets a
 *  bare twin `@sign.<id>.bare` taking and returning bare
 *  i64 beside its pair definition. Kp call sites and kp
 *  value getters call the twin directly, erasing the
 *  presence branch/extract/phi. Comparisons, vessels,
 *  bracket seats, and recursion (no countdown proof) stay
 *  pair-only — named limits, never guessed. The driver
 *  reaches the same export as `sign --llvm` (direct mode).
 *
 *  The harness compiles llvm.sn once with the seed
 *  fixpoint compiler in --split mode over its module
 *  bundle and runs its `ir` export natively (the
 *  typehost arrangement); clang then builds the emitted
 *  IR with a small C harness and the answers are checked
 *  against the value-stage oracle. */
const moduleNames = ["tools", "lexer", "parser"];
const moduleSources = new Map(
  moduleNames.map((n) => [
    n,
    readFileSync(new URL(`../../selfhost/${n}.sn`, import.meta.url), "utf8"),
  ]),
);
const llvmSource = readFileSync(
  new URL("../../selfhost/llvm.sn", import.meta.url),
  "utf8",
);

let llvmWasm: Uint8Array | undefined;
function compileLlvmSn(): Uint8Array {
  llvmWasm ??= compileSplitNative(llvmSource, moduleSources);
  return llvmWasm;
}

/** Run llvm.sn over a program text and read the emitted
 *  IR back. */
function runLlvmSn(programText: string): string {
  const codes = runSeqNative(compileLlvmSn(), [0, 8, 0], programText, false, "ir");
  return String.fromCodePoint(...codes.map(Number));
}

/** The emitted symbol for a source name, from the
 *  `; <name> sign.<id>` comment the emitter leaves. */
function symbolOf(ir: string, name: string): string {
  const m = ir.match(new RegExp(`^; ${name} (sign\\.\\d+)`, "m"));
  assert.ok(m !== null, `no symbol comment for ${name} in:\n${ir}`);
  return m[1]!;
}

/** Build the emitted IR with clang plus a C harness that
 *  prints the given calls, and return the answer lines. */
function runIr(ir: string, calls: string[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), "sign-llvmhost-"));
  const ll = join(dir, "prog.ll");
  const c = join(dir, "main.c");
  const exe = join(dir, "prog");
  writeFileSync(ll, ir);
  writeFileSync(
    c,
    [
      "#include <stdio.h>",
      "#include <stdint.h>",
      "#include <stdbool.h>",
      "struct Pair { int64_t v; bool p; };",
      // @sign.<id> is not a C identifier; bind an alias
      // to the emitted symbol with an asm label.
      ...calls.map((call) => {
        const sym = call.split("(")[0]!;
        return `extern struct Pair ${sym.replace(".", "_")}() asm("${sym}");`;
      }),
      "int main(void) {",
      ...calls.map(
        (call) =>
          `  { struct Pair r = ${call.replace(".", "_")}; printf("%lld %d\\n", (long long)r.v, (int)r.p); }`,
      ),
      "  return 0;",
      "}",
      "",
    ].join("\n"),
  );
  execFileSync("clang", ["-O2", ll, c, "-o", exe], {
    encoding: "utf8",
    timeout: 60000,
  });
  const out = execFileSync(exe, [], { encoding: "utf8", timeout: 15000 });
  return out.split("\n").filter((l) => l.length > 0);
}

/** Build the emitted IR and print bare-twin calls
 *  (plain i64 answers). */
function runIrBare(ir: string, calls: string[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), "sign-llvmhost-bare-"));
  const ll = join(dir, "prog.ll");
  const c = join(dir, "main.c");
  const exe = join(dir, "prog");
  writeFileSync(ll, ir);
  writeFileSync(
    c,
    [
      "#include <stdio.h>",
      "#include <stdint.h>",
      ...calls.map((call) => {
        const sym = call.split("(")[0]!;
        const argc = call.includes("()")
          ? 0
          : call.split("(")[1]!.split(",").length;
        const proto = Array.from({ length: argc }, () => "int64_t").join(", ");
        return `extern int64_t ${sym.replace(/\./g, "_")}(${proto}) asm("${sym}");`;
      }),
      "int main(void) {",
      ...calls.map(
        (call) =>
          `  printf("%lld\\n", (long long)${call.replace(/\./g, "_")});`,
      ),
      "  return 0;",
      "}",
      "",
    ].join("\n"),
  );
  execFileSync("clang", ["-O2", ll, c, "-o", exe], {
    encoding: "utf8",
    timeout: 60000,
  });
  const out = execFileSync(exe, [], { encoding: "utf8", timeout: 15000 });
  return out.split("\n").filter((l) => l.length > 0);
}

const program = [
  "x : 12 + 34",
  "y : x * 2",
  "f : a b ? a + b",
  "r : f x y",
  "g : n ? n * n - 1",
  "h : n ? (g n) + (f n 2)",
  "neg : 0 - 5",
  "bad : [1 ~+ 3]",
  "cmp : 1 < 2",
  "usesBad : bad",
  "badGet : bad ' 2",
  "",
].join("\n");

nativeTest("llvm.sn slice 4: arithmetic and comparison pairs match the oracle", () => {
  const ir = runLlvmSn(program);
  // The open (uncapped) range is inside the slice
  // since the emitter slice (2026-12-19): a lazy
  // descriptor whose end presence is absent, and
  // its caller and get are admitted with it. The
  // comparison is inside the slice too.
  assert.doesNotMatch(ir, /^; bad sign\.\d+: outside the slice$/m);
  assert.doesNotMatch(ir, /^; usesBad sign\.\d+: outside the slice$/m);
  assert.match(ir, new RegExp(`define \\{ i64, i1 \\} @${symbolOf(ir, "cmp")}\\b`));
  assert.match(ir, new RegExp(`define \\{ i64, i1 \\} @${symbolOf(ir, "bad")}\\b`));
  const oracle = new Map(
    evaluateProgram(program).values.map((v) => [
      v.text.split(" ")[0]!,
      v.value,
    ]),
  );
  const want = (name: string): string => {
    const v = oracle.get(name);
    assert.ok(v !== undefined && v.type === "int", `oracle ${name}`);
    return `${v.value.toString()} 1`;
  };
  const lines = runIr(ir, [
    `${symbolOf(ir, "x")}()`,
    `${symbolOf(ir, "y")}()`,
    `${symbolOf(ir, "r")}()`,
    `${symbolOf(ir, "neg")}()`,
    `${symbolOf(ir, "cmp")}()`,
    `${symbolOf(ir, "f")}(3, true, 4, true)`,
    `${symbolOf(ir, "g")}(5, true)`,
    `${symbolOf(ir, "h")}(3, true)`,
    `${symbolOf(ir, "badGet")}()`,
  ]);
  assert.deepEqual(lines, [
    want("x"),
    want("y"),
    want("r"),
    want("neg"),
    want("cmp"),
    "7 1",
    "24 1",
    "13 1",
    want("badGet"),
  ]);
});

nativeTest("llvm.sn slice 4: presence — void, rescue, chains, surviving arithmetic", () => {
  const src = [
    "lt : 1 < 2",
    "ge : 2 < 1",
    "eq : 3 = 3",
    "ne : 3 != 3",
    "chain : 0 <= 5 <= 10",
    "chainBad : 5 < 6 < 1",
    "mixChain : 1 < 3 > 2",
    "eqChain : 1 = 1 = 1",
    "eqChainBad : 2 = 2 = 3",
    "rescue : !_ | 7",
    "rescueKeep : 5 | 7",
    "andVoid : !_ & 7",
    "andZero : 0 & 7",
    "surviveL : !_ + 5",
    "surviveR : 5 * !_",
    "bothVoid : !_ + !_",
    "neVoid : !_ != 5",
    "neBothVoid : !_ != !_",
    "eqVoid : !_ = !_",
    "",
  ].join("\n");
  const ir = runLlvmSn(src);
  const names = [
    "lt", "ge", "eq", "ne", "chain", "chainBad", "mixChain",
    "eqChain", "eqChainBad", "rescue", "rescueKeep", "andVoid",
    "andZero", "surviveL", "surviveR", "bothVoid", "neVoid",
    "neBothVoid", "eqVoid",
  ];
  const oracle = new Map(
    evaluateProgram(src).values.map((v) => [v.text.split(" ")[0]!, v.value]),
  );
  const lines = runIr(ir, names.map((n) => `${symbolOf(ir, n)}()`));
  names.forEach((name, i) => {
    const v = oracle.get(name);
    // The oracle leaves a void definition's value
    // undefined in some shapes (`!_ = !_`); both read
    // as a void pair here.
    if (v !== undefined && v.type === "int") {
      assert.equal(lines[i], `${v.value.toString()} 1`, name);
    } else {
      assert.ok(v === undefined || v.type === "void", `oracle ${name} type`);
      assert.match(lines[i]!, / 0$/, `${name} void pair`);
    }
  });
});

nativeTest("llvm.sn slice 4: branch blocks, recursion, void-argument calls", () => {
  const src = [
    "abs : n ?",
    "\tn < 0 : 0 - n",
    "\tn",
    "fib : n ?",
    "\tn < 2 : n",
    "\t(fib (n - 1)) + (fib (n - 2))",
    "pick : n ?",
    "\tn = 1 : 10",
    "\tn = 2 : 20",
    "fallVoid : n ?",
    "\tn = 1 : 2 < 1",
    "\t30",
    "condZero : n ?",
    "\t0 : 10",
    "\t20",
    "boom : n ? boom n",
    "safe : (boom !_) | 99",
    "a : abs (0 - 5)",
    "b : fib 10",
    "c : pick 9 | 99",
    "d : fallVoid 1",
    "e : condZero 7",
    "",
  ].join("\n");
  const ir = runLlvmSn(src);
  const lines = runIr(ir, [
    `${symbolOf(ir, "a")}()`,
    `${symbolOf(ir, "b")}()`,
    `${symbolOf(ir, "c")}()`,
    `${symbolOf(ir, "d")}()`,
    `${symbolOf(ir, "e")}()`,
    `${symbolOf(ir, "safe")}()`,
    `${symbolOf(ir, "pick")}(2, true)`,
    `${symbolOf(ir, "pick")}(9, true)`,
    `${symbolOf(ir, "abs")}(0, false)`,
  ]);
  assert.deepEqual(lines.slice(0, 3), [
    "5 1",
    "55 1",
    "99 1",
  ]);
  // fallVoid 1: the taken arm (2 < 1) is !_ and
  // answers !_ itself (branch-void-no-fallthrough),
  // never the default 30.
  assert.match(lines[3]!, / 0$/);
  assert.deepEqual(lines.slice(4, 7), [
    "10 1",
    "99 1",
    "20 1",
  ]);
  // All-miss and a void seat are void pairs.
  assert.match(lines[7]!, / 0$/);
  assert.match(lines[8]!, / 0$/);
});

nativeTest("llvm.sn slice 4: forward reference emits a plain call", () => {
  const src = [
    "twice1 : n ? (step n)",
    "step : n ? n * 2 + 1",
    "answer : twice1 21",
    "",
  ].join("\n");
  const ir = runLlvmSn(src);
  const lines = runIr(ir, [`${symbolOf(ir, "answer")}()`]);
  assert.deepEqual(lines, ["43 1"]);
});

nativeTest("llvm.sn slice 4: division and modulo match the oracle", () => {
  const src = [
    "a : 7 / 2",
    "b : (0 - 7) / 2",
    "c : 7 % 3",
    "d : (0 - 7) % 3",
    "e : 7 / 0",
    "f : !_ / 5",
    "g : 5 / !_",
    "h : 5 % 0",
    "i : !_ / 0",
    "p : (32768 * 2) * (32768 * 2)",
    "j : ((0 - p) * 2147483648) / (0 - 1)",
    "k : ((0 - p) * 2147483648) % (0 - 1)",
    "half : n ? n / 2",
    "m : half 9",
    "",
  ].join("\n");
  const ir = runLlvmSn(src);
  const names = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "m"];
  const oracle = new Map(
    evaluateProgram(src).values.map((v) => [v.text.split(" ")[0]!, v.value]),
  );
  const lines = runIr(ir, names.map((n) => `${symbolOf(ir, n)}()`));
  names.forEach((name, idx) => {
    const v = oracle.get(name);
    if (v !== undefined && v.type === "int") {
      assert.equal(lines[idx], `${v.value.toString()} 1`, name);
    } else {
      assert.ok(v === undefined || v.type === "void", `oracle ${name} type`);
      assert.match(lines[idx]!, / 0$/, `${name} void pair`);
    }
  });
});

nativeTest("llvm.sn slice 4: vessels, get, slice, bracket seats", () => {
  const src = [
    "xs : [10 20 30]",
    "a : xs ' 0",
    "b : xs ' 2",
    "c : xs ' 3",
    "d : [1 !_ 3] ' 1",
    "ys : [10 20 30] ' 1~",
    "e : ys ' 0",
    "sum : [x ~rest] ?",
    "\trest ' 0 : x + (sum rest)",
    "\tx",
    "f : sum xs",
    "g : sum [5]",
    "h : sum ys",
    "pair : [x y] ? x + y",
    "i : pair [3 4]",
    "j : pair [3]",
    "mix : [x y] [u ~us] ? x + u + (sum us)",
    "k : mix [1 2] [3 4 5]",
    "tail : [x ~rest] ? rest",
    "l : (tail [1 2 3]) ' 0",
    "empty : [1 2] ' 2~",
    "m : empty ' 0",
    "n : (tail [9]) ' 0",
    "badCall : sum 3",
    "badArith : [1 2] + 1",
    "nest : [[1 2] [3 4]]",
    "o : (nest ' 1) ' 0",
    "p2 : (nest ' 0) ' 1",
    "deep : [[[7 8] [9 10]] [[11 12] [13 14]]]",
    "q : ((deep ' 0) ' 1) ' 0",
    "r2 : ((nest ' 1~) ' 0) ' 1",
    "mixed : [1 [2 3]]",
    "",
  ].join("\n");
  const ir = runLlvmSn(src);
  // Kind mismatches and mixed-depth vessels are named
  // skips, never silently miscompiled. Nested vessels
  // of one depth are admitted (o/p2/q/r2 below).
  for (const name of ["badCall", "badArith", "mixed"]) {
    assert.match(ir, new RegExp(`^; ${name} sign\\.\\d+: outside the slice$`, "m"), name);
    assert.doesNotMatch(ir, new RegExp(`define \\{ i64, i1 \\} @${symbolOf(ir, name)}\\b`), name);
  }
  const lines = runIr(ir, [
    `${symbolOf(ir, "a")}()`,
    `${symbolOf(ir, "b")}()`,
    `${symbolOf(ir, "c")}()`,
    `${symbolOf(ir, "d")}()`,
    `${symbolOf(ir, "e")}()`,
    `${symbolOf(ir, "f")}()`,
    `${symbolOf(ir, "g")}()`,
    `${symbolOf(ir, "h")}()`,
    `${symbolOf(ir, "i")}()`,
    `${symbolOf(ir, "j")}()`,
    `${symbolOf(ir, "k")}()`,
    `${symbolOf(ir, "l")}()`,
    `${symbolOf(ir, "m")}()`,
    `${symbolOf(ir, "n")}()`,
    `${symbolOf(ir, "sum")}(0, false)`,
    `${symbolOf(ir, "o")}()`,
    `${symbolOf(ir, "p2")}()`,
    `${symbolOf(ir, "q")}()`,
    `${symbolOf(ir, "r2")}()`,
  ]);
  assert.deepEqual(lines.slice(0, 14), [
    "10 1",
    "30 1",
    "0 0",
    "3 1",
    "20 1",
    "60 1",
    "5 1",
    "50 1",
    "7 1",
    "3 1",
    "13 1",
    "2 1",
    "0 0",
    "0 0",
  ]);
  // A void bracket seat destructures to void names.
  assert.match(lines[14]!, / 0$/);
  // Nested vessels: get peels one depth at a time,
  // slice keeps the depth.
  assert.deepEqual(lines.slice(15), ["3 1", "2 1", "9 1", "4 1"]);
});

nativeTest("llvm.sn slice 4: kp bare twins erase the pair at proven sites", () => {
  const src = [
    "x : 12 + 34",
    "y : x * 2",
    "f : a b ? a + b",
    "r : f x y",
    "half : n ? n / 2",
    "m : half 9",
    "abs : n ?",
    "\tn < 0 : 0 - n",
    "\tn",
    "rescue : !_ | 7",
    "cmp : 1 < 2",
    "pick : n ?",
    "\tn = 1 : 10",
    "\tn = 2 : 20",
    "fib : n ?",
    "\tn < 2 : n",
    "\t(fib (n - 1)) + (fib (n - 2))",
    "xs : [10 20 30]",
    "sum : [h ~rest] ? h",
    "andVoid : !_ & 7",
    "survive : !_ + 5",
    "voidCall : f !_ 3",
    "",
  ].join("\n");
  const ir = runLlvmSn(src);
  // Proven-present definitions get a bare twin; the
  // comparison, the fall-through block, recursion, the
  // vessel, the bracket seat, and the unproven shapes
  // stay pair-only (named limits).
  for (const name of ["x", "y", "f", "r", "half", "m", "abs", "rescue"]) {
    assert.match(
      ir,
      new RegExp(`define i64 @${symbolOf(ir, name)}\\.bare\\(`),
      `${name} bare twin`,
    );
  }
  for (const name of ["cmp", "pick", "fib", "xs", "sum", "andVoid", "survive", "voidCall"]) {
    assert.doesNotMatch(
      ir,
      new RegExp(`define i64 @${symbolOf(ir, name)}\\.bare\\(`),
      `${name} has no bare twin`,
    );
  }
  // Kp call sites call the twin directly.
  assert.match(ir, new RegExp(`call i64 @${symbolOf(ir, "f")}\\.bare\\(`));
  assert.match(ir, new RegExp(`call i64 @${symbolOf(ir, "half")}\\.bare\\(`));
  const bare = runIrBare(ir, [
    `${symbolOf(ir, "x")}.bare()`,
    `${symbolOf(ir, "r")}.bare()`,
    `${symbolOf(ir, "m")}.bare()`,
    `${symbolOf(ir, "f")}.bare(3, 4)`,
    `${symbolOf(ir, "half")}.bare(9)`,
    `${symbolOf(ir, "abs")}.bare(-5)`,
    `${symbolOf(ir, "abs")}.bare(5)`,
    `${symbolOf(ir, "rescue")}.bare()`,
  ]);
  assert.deepEqual(bare, ["46", "138", "4", "7", "4", "5", "5", "7"]);
  const lines = runIr(ir, [
    `${symbolOf(ir, "r")}()`,
    `${symbolOf(ir, "survive")}()`,
    `${symbolOf(ir, "cmp")}()`,
    `${symbolOf(ir, "voidCall")}()`,
  ]);
  assert.deepEqual(lines.slice(0, 3), ["138 1", "5 1", "1 1"]);
  assert.match(lines[3]!, / 0$/);
});

nativeTest("llvm.sn slice 4: sign --llvm driver emits IR via the ir export", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-llvm-driver-"));
  const input = join(dir, "prog.sn");
  const out = join(dir, "prog.ll");
  writeFileSync(input, "x : 12 + 34\ny : x * 2\n");
  const signMjs = new URL("../../bin/sign.mjs", import.meta.url).pathname;
  const buildNative = new URL("../../bin/build-native.mjs", import.meta.url).pathname;
  const worker = join(dir, "sign-worker-x64");
  execFileSync(process.execPath, [buildNative, "--compiler",
    process.env['SIGN_COMPILER_WASM']!, "--target", "x64", "-o", worker],
    { encoding: "utf8", timeout: 600000 });
  const env = { ...process.env, SIGN_WORKER: worker };
  execFileSync(process.execPath, [signMjs, "--llvm", input, "-o", out, "--quiet"], {
    encoding: "utf8",
    timeout: 120000,
    env,
  });
  const ir = readFileSync(out, "utf8");
  assert.match(ir, /^; sign --target x64/m);
  assert.match(ir, /target triple = "x86_64-pc-linux-gnu"/);
  assert.match(ir, /^; Sign-written LLVM emitter, slice 4/m);
  assert.match(ir, new RegExp(`define i64 @${symbolOf(ir, "y")}\\.bare\\(`));
  assert.deepEqual(runIr(ir, [`${symbolOf(ir, "y")}()`]), ["92 1"]);
  // --split/--cut with --llvm is a named limit, exit 2.
  const bad = spawnSync(process.execPath, [signMjs, "--llvm", "--split", input], {
    encoding: "utf8",
    timeout: 60000,
    env,
  });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--llvm is direct-mode only/);
});

nativeTest("llvm.sn slice 4: finite ranges — descriptor get, slice, bracket seats", () => {
  const src = [
    "r : [1 ~ 5]",
    "a : r ' 0",
    "b : r ' 4",
    "c : r ' 5",
    "d : [5 ~ 1] ' 1",
    "e : [1 ~+ 2 ~ 7] ' 2",
    "f : [1 ~* 2 ~ 256] ' 8",
    "g : [10 ~- 3 ~ 1] ' 3",
    "h : [1 ~+ 0 ~ 5] ' 1",
    "i : [!_ ~ 5] ' 0",
    "j : [3 ~ 3] ' 0",
    "sum : [x ~rest] ?",
    "\trest ' 0 : x + (sum rest)",
    "\tx",
    "s : sum [1 ~ 5]",
    "t : sum [1 ~+ 2 ~ 9]",
    "u : ([1 ~ 5] ' 1~) ' 0",
    "v : ([1 ~+ 2 ~ 7] ' 2~) ' 1",
    "w : sum ([5 ~ 1] ' 2~)",
    "pair : [x y] ? x + y",
    "p : pair [1 ~+ 3 ~ 10]",
    // ~/ steps: truncating division, crossed end, a
    // zero divisor and a fixed point end the walk.
    "dv1 : [100 ~/ 2 ~ 10] ' 2",
    "dv2 : [100 ~/ 2 ~ 10] ' 3",
    "dv3 : [100 ~/ 2 ~ 10] ' 4",
    "dv4 : [100 ~/ 0 ~ 10] ' 1",
    // A negative end is written (0 - 10): the mini
    // token stream carries no adjacency, so `~ -10`
    // reads as the ~- step there (named divergence).
    "dv5 : [-7 ~/ 2 ~ (0 - 10)] ' 2",
    "dv6 : [10 ~/ -2 ~ (0 - 10)] ' 3",
    "dv7 : [5 ~/ 1 ~ 10] ' 1",
    "dv8 : sum [100 ~/ 2 ~ 10]",
    "dv9 : ([100 ~/ 2 ~ 10] ' 1~) ' 1",
    // ~^ steps: each term raised to the param, the
    // -1/0/1 terms, a negative or oversized exponent
    // and an overflowing power end the walk.
    "pw1 : [2 ~^ 2 ~ 256] ' 3",
    "pw2 : [2 ~^ 3 ~ 100000] ' 2",
    "pw3 : [0 ~^ 0 ~ 5] ' 1",
    "pw4 : [0 ~^ 2 ~ 5] ' 1",
    "pw5 : [-1 ~^ 2 ~ 5] ' 1",
    "pw6 : [2 ~^ -1 ~ 5] ' 1",
    "pw7 : [2 ~^ 65 ~ 9223372036854775807] ' 1",
    "pw8 : [2 ~^ 10 ~ 9223372036854775807] ' 2",
    "pw9 : sum [2 ~^ 2 ~ 256]",
    "pw10 : ([2 ~^ 2 ~ 256] ' 1~) ' 2",
    "open : [1 ~+ 1]",
    "voidEnd : [1 ~ !_]",
    "seatEnd : n ? [1 ~ n] ' 0",
    "o1 : open ' 5",
    "v1 : voidEnd ' 2",
    "s1 : seatEnd 5",
    "",
  ].join("\n");
  const ir = runLlvmSn(src);
  // Uncapped ranges, a void end (an open progression
  // in the oracle), and an end not proven present
  // are admitted as open descriptors since the
  // emitter slice (2026-12-19); the gets below are
  // checked against the oracle.
  for (const name of ["open", "voidEnd", "seatEnd"]) {
    assert.doesNotMatch(ir, new RegExp(`^; ${name} sign\\.\\d+: outside the slice$`, "m"), name);
    assert.match(ir, new RegExp(`define \\{ i64, i1 \\} @${symbolOf(ir, name)}\\b`), name);
  }
  const oracle = new Map(
    evaluateProgram(src).values.map((v) => [v.text.split(" ")[0]!, v.value]),
  );
  // i ([!_ ~ 5] ' 0, a void start) stays outside,
  // named: the descriptor walk has no start term.
  assert.match(ir, /^; i sign\.\d+: outside the slice$/m);
  const names = ["a", "b", "c", "d", "e", "f", "g", "h", "j", "s", "t", "u", "v", "w", "p",
    "dv1", "dv2", "dv3", "dv4", "dv5", "dv6", "dv7", "dv8", "dv9",
    "pw1", "pw2", "pw3", "pw4", "pw5", "pw6", "pw7", "pw8", "pw9", "pw10", "o1", "v1", "s1"];
  const lines = runIr(ir, names.map((n) => `${symbolOf(ir, n)}()`));
  names.forEach((name, idx) => {
    const v = oracle.get(name);
    if (v !== undefined && v.type === "int") {
      assert.equal(lines[idx], `${v.value.toString()} 1`, name);
    } else {
      assert.ok(v === undefined || v.type === "void", `oracle ${name} type`);
      assert.match(lines[idx]!, / 0$/, `${name} void pair`);
    }
  });
});

nativeTest("llvm.sn: structures — scalar fields, name/positional get, slice", () => {
  const src = [
    "pt :",
    "\tx : 3",
    "\ty : 4",
    "a : pt ' y",
    "b : pt ' 0",
    "c : pt ' z",
    "d : (pt ' 1~) ' y",
    "e : (pt ' 1~) ' 0",
    "s :",
    "\ta1 : 1 / 0",
    "\tb1 : 2",
    "f : s ' 0",
    "g : s ' a1",
    "h : [x : 3] ' x",
    "mk : v ? [",
    "\ta : v + 1",
    "\tb : 2",
    "]",
    "i : (mk 5) ' a",
    "bad :",
    "\tx : 3",
    "\ty : x + 1",
    "j : bad ' y",
    "nest :",
    "\ta : [x : 3]",
    "k : nest ' a",
    "pat : [x y] ? x + y",
    "l : pat pt",
    "dup :",
    "\tx : 3",
    "\tx : 4",
    "dp : dup ' x",
    "",
  ].join("\n");
  const ir = runLlvmSn(src);
  // A sibling reference to an earlier field is
  // admitted since the emitter slice (2026-12-19)
  // and j is checked against the oracle below.
  // Nested structure fields, duplicate field names
  // (the oracle's last definition fills every seat;
  // sappend/sget here are first-wins), and receiving
  // a structure at a bracket seat stay outside,
  // named — never guessed at.
  for (const name of ["nest", "k", "l", "dup", "dp"]) {
    assert.match(ir, new RegExp(`^; ${name} sign\\.\\d+: outside the slice$`, "m"), name);
    assert.doesNotMatch(ir, new RegExp(`define \\{ i64, i1 \\} @${symbolOf(ir, name)}\\b`), name);
  }
  const oracle = new Map(
    evaluateProgram(src).values.map((v) => [v.text.split(" ")[0]!, v.value]),
  );
  const names = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
  const lines = runIr(ir, names.map((n) => `${symbolOf(ir, n)}()`));
  names.forEach((name, idx) => {
    const v = oracle.get(name);
    if (v !== undefined && v.type === "int") {
      assert.equal(lines[idx], `${v.value.toString()} 1`, name);
    } else {
      assert.ok(v === undefined || v.type === "void", `oracle ${name} type`);
      assert.match(lines[idx]!, / 0$/, `${name} void pair`);
    }
  });
});

nativeTest("llvm.sn: scalar inputs are weak_odr globals, # definitions get out aliases", () => {
  const src = [
    "x : src + 1",
    "y : miss | 7",
    "#answer : x",
    "#inc : n ? n + src",
    "bad : [1 ~+ 3]",
    "#gone : bad",
    "",
  ].join("\n");
  const ir = runLlvmSn(src);
  // Each undefined name read by an admitted definition
  // is declared once as a weak_odr pair global (void
  // by default; a strong host definition wins and
  // lays the value and its presence there).
  const inputId = (name: string): string => {
    const m = ir.match(new RegExp(`^; ${name} sign\\.(\\d+)$`, "m"));
    assert.ok(m !== null, `input comment for ${name} in:\n${ir}`);
    assert.match(ir, new RegExp(`^@sign\\.input\\.${m[1]} = weak_odr global \\{ i64, i1 \\} \\{ i64 0, i1 false \\}$`, "m"));
    return m[1]!;
  };
  const srcId = inputId("src");
  const missId = inputId("miss");
  // # definitions get an out alias to the pair
  // definition; #gone reads the admitted open
  // range, so it gets its alias too (emitter
  // slice, 2026-12-19).
  const answerId = symbolOf(ir, "answer").split(".")[1]!;
  const incId = symbolOf(ir, "inc").split(".")[1]!;
  assert.match(ir, new RegExp(`^; #answer sign\\.out\\.${answerId}$`, "m"));
  assert.match(ir, new RegExp(`^@sign\\.out\\.${answerId} = alias \\{ i64, i1 \\} \\(\\), ptr @sign\\.${answerId}$`, "m"));
  assert.match(ir, new RegExp(`^@sign\\.out\\.${incId} = alias \\{ i64, i1 \\} \\(i64, i1\\), ptr @sign\\.${incId}$`, "m"));
  const goneId = symbolOf(ir, "gone").split(".")[1]!;
  assert.doesNotMatch(ir, /^; gone sign\.\d+: outside the slice$/m);
  assert.match(ir, new RegExp(`^; #gone sign\\.out\\.${goneId}$`, "m"));
  assert.match(ir, new RegExp(`^@sign\\.out\\.${goneId} = alias \\{ i64, i1 \\} \\(\\), ptr @sign\\.${goneId}$`, "m"));
  const dir = mkdtempSync(join(tmpdir(), "sign-llvmhost-io-"));
  const ll = join(dir, "prog.ll");
  const c = join(dir, "main.c");
  const exe = join(dir, "prog");
  writeFileSync(ll, ir);
  writeFileSync(c, [
    "#include <stdio.h>",
    "#include <stdint.h>",
    "#include <stdbool.h>",
    "struct Pair { int64_t v; bool p; };",
    `struct Pair sign_input_${srcId} asm("sign.input.${srcId}") = {41, true};`,
    `struct Pair sign_input_${missId} asm("sign.input.${missId}") = {0, false};`,
    `extern struct Pair answer() asm("sign.out.${answerId}");`,
    `extern struct Pair inc(int64_t, bool) asm("sign.out.${incId}");`,
    `extern struct Pair y() asm("${symbolOf(ir, "y")}");`,
    "int main(void) {",
    "  struct Pair a = answer(); printf(\"%lld %d\\n\", (long long)a.v, (int)a.p);",
    "  struct Pair b = inc(1, true); printf(\"%lld %d\\n\", (long long)b.v, (int)b.p);",
    "  struct Pair d = y(); printf(\"%lld %d\\n\", (long long)d.v, (int)d.p);",
    "  return 0;",
    "}",
    "",
  ].join("\n"));
  execFileSync("clang", ["-O2", ll, c, "-o", exe], { encoding: "utf8", timeout: 60000 });
  const out = execFileSync(exe, [], { encoding: "utf8", timeout: 15000 });
  assert.deepEqual(out.split("\n").filter((l) => l.length > 0), ["42 1", "42 1", "7 1"]);
});

nativeTest("llvm.sn: composition and alias definitions are admitted (parser desugar)", () => {
  const src = [
    "f: x? x + 1",
    "g: x? x * 2",
    "c: f g",
    "a: f",
    "h: x? x - 1",
    "d: f g h",
    "add2: x y? x + y",
    "al: add2",
    "mk: x? [x (x + 1)]",
    "fsum: [p q]? p + q",
    "vs: fsum mk",
    "fwd: f2 g2",
    "f2: x? x + 1",
    "g2: x? x * 2",
    "#comp: f g",
    "r1: c 3",
    "r2: a 3",
    "r3: d 3",
    "r4: al 3 4",
    "r5: c !_ | 99",
    "r6: comp 10",
    "",
  ].join("\n");
  const ir = runLlvmSn(src);
  // A vessel-returning composition and a forward
  // composition stay outside, named in the IR: the
  // value stage reads those as a coproduct sequence,
  // not as nested calls, so desugaring them would be
  // a silent wrong answer.
  for (const name of ["vs", "fwd"]) {
    assert.match(ir, new RegExp(`^; ${name} sign\\.\\d+: outside the slice$`, "m"), name);
  }
  // #comp gets its out alias like any admitted def.
  const compId = symbolOf(ir, "comp").split(".")[1]!;
  assert.match(ir, new RegExp(`^@sign\\.out\\.${compId} = alias \\{ i64, i1 \\} \\(i64, i1\\), ptr @sign\\.${compId}$`, "m"));
  const oracle = new Map(
    evaluateProgram(src).values.map((v) => [v.text.split(":")[0]!, v.value]),
  );
  const names = ["r1", "r2", "r3", "r4", "r5", "r6"];
  const lines = runIr(ir, names.map((n) => `${symbolOf(ir, n)}()`));
  names.forEach((name, idx) => {
    const v = oracle.get(name);
    assert.ok(v !== undefined && v.type === "int", `oracle ${name}`);
    assert.equal(lines[idx], `${v.value.toString()} 1`, name);
  });
  // The scalar composition is kp, so it gets a bare
  // twin and r1 calls it directly.
  const cId = symbolOf(ir, "c").split(".")[1]!;
  assert.match(ir, new RegExp(`define i64 @sign\\.${cId}\\.bare\\(i64 %p0\\)`));
  assert.deepEqual(runIrBare(ir, [`sign.${cId}.bare(3)`]), ["8"]);
});

nativeTest("llvm.sn: parameter-block defaults fill missing seats (R107)", () => {
  const src = [
    "gq :",
    "\t\tx",
    "\t\ty : x + 1",
    "\t? x + y",
    "a : gq 5", // y fills with x + 1, x bound
    "b : gq 5 10", // both given
    "c : gq 5 (2 < 1)", // a vanished argument leaves its seat to the default
    "d : gq (2 < 1) 7", // compression: 7 binds x, y fills with 8
    "e : gq !_ | 99", // the plain seat missing: the call is void
    "t : n ? gq n",
    "f : t 5",
    "h :",
    "\t\tx : 10",
    "\t\ty : x + 1",
    "\t? x + y",
    "g1 : (h) + 0", // all-default: the name alone runs on defaults
    "g2 : h 5",
    "g3 : h (2 < 1)", // void binds nothing; both defaults fill
    "one :",
    "\t\ty : 3",
    "\t? y * 2",
    "o1 : (one) + 0",
    "o2 : one 4",
    "add2 :",
    "\t\tx",
    "\t\ty",
    "\t? x + y",
    "p1 : add2 10 3", // a plain parameter block is an ordinary function
    "boom : n ? boom n",
    "lazy :",
    "\t\tx",
    "\t\ty : boom x",
    "\t? x + y",
    "l1 : lazy 5 10", // given: the default call never runs
    "withIn :",
    "\t\tx",
    "\t\ty : src + 1",
    "\t? x + y",
    "w : withIn 5", // src is a void input: y fills with 1
    "mix :",
    "\t\t[a b]",
    "\t\ty : 1",
    "\t? a + b + y",
    "mx : mix [1 2]",
    "bad :",
    "\t\tx : y + 1",
    "\t\ty : 2",
    "\t? x + y",
    "bd : bad",
    "vd :",
    "\t\tx",
    "\t\ty : [1 2]",
    "\t? x",
    "ve : vd 5",
    "mid :",
    "\t\tx : 1",
    "\t\ty",
    "\t? x + y",
    "md : mid 5", // a plain seat left open: outside, named
    "md2 : mid 5 6",
    "",
  ].join("\n");
  const ir = runLlvmSn(src);
  // A bracket seat beside a default, a default reading
  // a later seat, a vessel default, and a call leaving
  // a plain seat open stay outside, named — never
  // guessed at. (The oracle answers mix [1 2] = 4,
  // bad = 3, vd 5 = 5, mid 5 = !_.) 
  for (const name of ["mix", "mx", "bad", "bd", "vd", "ve", "md"]) {
    assert.match(ir, new RegExp(`^; ${name} sign\\.\\d+: outside the slice$`, "m"), name);
    assert.doesNotMatch(ir, new RegExp(`define \\{ i64, i1 \\} @${symbolOf(ir, name)}\\b`), name);
  }
  // The input read only by a default is declared.
  assert.match(ir, /^; src sign\.\d+$/m);
  assert.match(ir, /^@sign\.input\.\d+ = weak_odr global /m);
  // Defaulted definitions are not kp: no bare twin.
  for (const name of ["gq", "h"]) {
    assert.doesNotMatch(ir, new RegExp(`define i64 @${symbolOf(ir, name)}\\.bare\\(`), name);
  }
  const lines = runIr(ir, [
    `${symbolOf(ir, "a")}()`,
    `${symbolOf(ir, "b")}()`,
    `${symbolOf(ir, "c")}()`,
    `${symbolOf(ir, "d")}()`,
    `${symbolOf(ir, "e")}()`,
    `${symbolOf(ir, "f")}()`,
    `${symbolOf(ir, "g1")}()`,
    `${symbolOf(ir, "g2")}()`,
    `${symbolOf(ir, "g3")}()`,
    `${symbolOf(ir, "o1")}()`,
    `${symbolOf(ir, "o2")}()`,
    `${symbolOf(ir, "p1")}()`,
    `${symbolOf(ir, "l1")}()`,
    `${symbolOf(ir, "w")}()`,
    `${symbolOf(ir, "md2")}()`,
    `${symbolOf(ir, "gq")}(5, true, 0, false)`,
    // Direct pair entry binds seat pairs as given:
    // compression is a Sign call-site reading, so x
    // stays void, y is given 7, and x + y survives as 7.
    `${symbolOf(ir, "gq")}(0, false, 7, true)`,
    `${symbolOf(ir, "h")}(0, false, 0, false)`,
  ]);
  assert.deepEqual(lines, [
    "11 1", "15 1", "11 1", "15 1", "99 1", "11 1",
    "21 1", "11 1", "21 1", "6 1", "8 1", "13 1",
    "15 1", "6 1", "11 1", "11 1", "7 1", "21 1",
  ]);
});
