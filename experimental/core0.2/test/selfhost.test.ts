import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { compileProgram } from "../src/compile.js";
import { deriveTypes, parseTypeFile } from "../src/types.js";
import {
  compileSplitNative,
  seedCompiler,
  nativeTest,
  runSeqNative,
  runSignCompilerNative,
  stage1WordsNative,
} from "./native-harness.js";
import { readFileSync as readFileSyncFs } from "node:fs";

/** The WebAssembly global, declared locally: the project's
 *  lib set (ES2022 only) does not carry it, and the tests
 *  run under Node, where it exists. */
declare const WebAssembly: {
  Module: new (bytes: Uint8Array) => object;
  Instance: new (
    module: object,
    imports: Record<string, never>,
  ) => { readonly exports: Record<string, unknown> };
};

type PairExported = (...args: (bigint | number)[]) => [bigint, number];

/** The self-hosted compiler is modular: the entry is
 *  the FILE selfhost/main.sn (not a main function),
 *  which spreads the six module files with @~.
 *
 *  The harness drives the seed fixpoint compiler
 *  natively (designer, 2026-12-13: ハーネスを native
 *  ドライバー経由に): bin/sign-native.mjs AOT-builds the
 *  fixpoint binary as an x64 worker and feeds it through
 *  the same phase cuts as the ladder. The TS compiler no
 *  longer compiles the bundle — its slice refuses it
 *  (the uleb sequence cascade, 228 skipped defs) — so
 *  the compiler under test here is the self-hosted one
 *  itself, and the TS stage remains only as the oracle
 *  the emitted answers are checked against. */
const moduleNames = ["tools", "lexer", "parser", "front", "codegen", "llvm"];
const moduleSources = new Map(
  moduleNames.map((n) => [
    n,
    readFileSync(new URL(`../../selfhost/${n}.sn`, import.meta.url), "utf8"),
  ]),
);
const mainSource = readFileSync(
  new URL("../../selfhost/main.sn", import.meta.url),
  "utf8",
);
const flatSource =
  [...moduleSources.values()].join("\n") +
  "\n" +
  mainSource
    .split("\n")
    .filter((l) => !moduleNames.some((n) => l === `${n}@~`))
    .join("\n");

/** Run the Sign-written compiler over a program text,
 *  natively: the bundle rides --pkgs (one .sn file per
 *  package), the .st text rides --st, and the export is
 *  bytes (or bytesNF, the unfolded generation). */
function runSignCompiler(
  programText: string,
  bundle?: ReadonlyMap<string, string>,
  stText?: string,
  exportName = "bytes",
): Uint8Array {
  return runSignCompilerNative(programText, bundle, stText, exportName);
}

interface WebAssemblyMemory {
  readonly buffer: ArrayBuffer;
  /** A memory64 memory (both compilers' output since
   *  the i64 migration) takes and returns a BigInt page
   *  count; a wasm32 memory takes and returns a number. */
  grow: (pages: number | bigint) => number | bigint;
}

/** Compile a spec program with BOTH compilers — the
 *  Sign-written one (through runSignCompiler) and the TS
 *  one — and check that every export answers the same.
 *  Both modules' exports answer a (value, present) pair
 *  (the Sign-written compiler's output convention grew
 *  to match in stage 3). The emitted module's heap starts
 *  at address 65536, past its single declared page, so
 *  its memory is grown before any export runs. Function
 *  exports are applied to sample args. */
function checkProgram(
  file: string,
  samples: Readonly<Record<string, readonly bigint[]>>,
  expected: Readonly<Record<string, bigint>>,
  imports?: ReadonlyMap<string, string>,
  tsOracle = true,
): void {
  const programText = readFileSync(new URL(`../../selfhost/spec/${file}`, import.meta.url), "utf8");
  const emitted = runSignCompiler(programText, imports);
  const emittedInst = new WebAssembly.Instance(new WebAssembly.Module(emitted), {});
  const emittedMemory = (emittedInst.exports as { memory?: WebAssemblyMemory }).memory;
  assert.ok(emittedMemory !== undefined, "emitted module has no memory export");
  emittedMemory.grow(64n);
  const emittedExports = emittedInst.exports as Record<string, PairExported>;
  const tsExports = tsOracle
    ? (new WebAssembly.Instance(
        new WebAssembly.Module(
          compileProgram(programText, undefined, {
            ...(imports !== undefined ? { imports } : {}),
          }).wasm,
        ),
        {},
      ).exports as Record<string, PairExported>)
    : undefined;
  for (const [name, want] of Object.entries(expected)) {
    const args = samples[name] ?? [];
    const pair = emittedExports[name];
    assert.ok(pair !== undefined, `emitted module has no export ${name}`);
    const [eValue, ePresent] = pair(...args);
    assert.equal(ePresent, 1, `${file}: emitted ${name} answered !_`);
    assert.equal(eValue, want, `${file}: emitted ${name}(${args.join(", ")})`);
    if (tsExports !== undefined) {
      const tsPair = tsExports[name];
      assert.ok(tsPair !== undefined, `TS module has no export ${name}`);
      const [value, present] = tsPair(...args);
      assert.equal(present, 1, `${file}: TS ${name} answered !_`);
      assert.equal(value, want, `${file}: TS ${name}(${args.join(", ")})`);
    }
  }
}

nativeTest("self-hosting stage 2: the Sign-written compiler compiles prog1 (value defs, a function def, a call)", () => {
  checkProgram("prog1.sn", { f: [3n, 4n] }, { x: 46n, y: 92n, f: 7n, r: 138n });
});

nativeTest("self-hosting: prog8 (spec reading — tight operators bind stronger than application, comparison 10.5 and == stand outside)", () => {
  checkProgram("prog8.sn", {}, { answer: 40n, eq: 40n, get1: 200n, cmp: 30n, neg: 299n, neg1: -10n });
});

nativeTest("self-hosting: prog10 (comparison chains take the middle)", () => {
  checkProgram("prog10.sn", {}, { mid: 5n, desc: 2n, mix: 3n, mix4: 0n, eq: 1n });
});

nativeTest("self-hosting: prog11 (cond-arm CSE — a name get tested in the condition is shared in the arm)", () => {
  // Mini CSE, first slice: a branch row whose condition
  // is a name get (xs ' 1) already holds that pair in the
  // depth A slot while the arm runs (the arm only uses
  // deeper slots), so occurrences of the same get in the
  // arm are rewritten to a load of the cached pair
  // (tag 24) instead of a fresh helperGet call. The
  // sharing is identity-invisible — the same word read
  // from the same immutable record — and the answers
  // match the TS stage, including the fall-through row
  // (b), a call argument in the arm (e), and an
  // occurrence inside a nested block (m).
  checkProgram("prog11.sn", {}, { a: 40n, b: 0n, c: 30n, d: 61n, e: 20n, m: 120n });
});

nativeTest("self-hosting: prog12 (cond-get/arm-projection CSE)", () => {
  // Mini CSE, second slice: a branch row whose condition
  // is cell ' 1 proves slot1 exists, so arm projections
  // of the same name inline: headW and get-over-headC
  // become plain gets (the pair is identical), bare
  // headC/tailC become tag-25 leaves that reproduce the
  // copy/sentinel semantics without the call. Answers
  // include the sentinel tail (c) and a tail walk (e).
  // The TS reader reads prog12 since the binding-name
  // fix (a pattern name that is also a later function,
  // `h`, folded into an application head and refused
  // R64), and the TS compiler answers it since the
  // projection-kind fix (headW's plain name is kinded
  // by its bare use, so its record answer was read as
  // a number; headC's spread bound the bare scalar
  // where its consumers read a sequence). The value
  // oracle, the TS compiler, and the emitted module
  // all answer a/b/c/d/e = 30/30/0/30/3.
  checkProgram("prog12.sn", {}, { a: 30n, b: 30n, c: 0n, d: 30n, e: 3n });
});

nativeTest("self-hosting stage 2: prog2 (parentheses, precedence, a one-mouth call)", () => {
  checkProgram("prog2.sn", { g: [5n] }, { g: 25n, s: 55n, t: 25n });
});

nativeTest("self-hosting stage 2: prog3 (nested calls on both sides)", () => {
  checkProgram(
    "prog3.sn",
    { add: [10n, 20n], mul: [6n, 7n] },
    { add: 30n, mul: 42n, r: 15n, q: 45n },
  );
});

nativeTest("self-hosting stage 3: prog4 (gets, slices, comparisons, blocks, patterns)", () => {
  checkProgram(
    "prog4.sn",
    { lt: [3n, 5n], mx: [2n, 7n] },
    {
      g: 30n, c: 60n, o1: 50n, b1: 90n, s1: 10n, s2: 90n,
      lt: 1n, mx: 7n, c1: 1n, c2: 0n, c3: 7n, c4: 7n, n1: 109n,
    },
  );
});

nativeTest("self-hosting stage 3: prog5 (constructs, products, & |, taken void arm answers !_)", () => {
  // f1 (fb 1) is !_ since branch-void-no-fallthrough:
  // the taken arm (5 ' 9) is !_ and answers itself,
  // never the default 42. checkProgram pins present
  // answers only, so f1 stands outside the table;
  // fb 1 through the samples would answer !_ too.
  checkProgram(
    "prog5.sn",
    { fb: [2n] },
    { n1: 5n, n2: 7n, n3: 3n, u1: 10n, a1: 7n, a2: 7n, fb: 42n, f2: 42n, ng: -5n, md: 1n },
  );
});

nativeTest("self-hosting stage 3: prog6 (packages — the spread stands; the pull and the hold stop on both stages)", () => {
  const foo = readFileSync(new URL("../../selfhost/spec/prog6-foo.sn", import.meta.url), "utf8");
  const imports = new Map([["Foo", foo]]);
  const programText = readFileSync(new URL("../../selfhost/spec/prog6.sn", import.meta.url), "utf8");
  // Spread-only, on both stages: a package is used by
  // the @~ spread only, for now. The pull (bar: foo @
  // Foo@) and the hold (lib: Foo@) bring nothing in and
  // build no structure — the mini front rewrites the
  // reference to an undefined name, so those defs and
  // what stands on them answer !_, while the spread
  // defs stand. (Before this, the mini front
  // materialized hidden defs plus a structure def and
  // the compilation faulted / emitted an invalid
  // module, pinned 2026-12-13.)
  const emitted = runSignCompiler(programText, imports);
  const inst = new WebAssembly.Instance(new WebAssembly.Module(emitted), {});
  const memory = (inst.exports as { memory?: WebAssemblyMemory }).memory;
  assert.ok(memory !== undefined, "emitted module has no memory export");
  memory.grow(64n);
  const ex = inst.exports as Record<string, PairExported>;
  assert.deepEqual(ex["foo"]?.(41n), [42n, 1]);
  assert.deepEqual(ex["answer"]?.(), [42n, 1]);
  assert.deepEqual(ex["r1"]?.(), [42n, 1]);
  assert.deepEqual(ex["r2"]?.(), [42n, 1]);
  assert.equal(ex["bar"]?.(100n)[1], 0, "prog6: bar should answer !_");
  for (const name of ["r3", "lib", "r4"]) {
    assert.equal(ex[name]?.()[1], 0, `prog6: ${name} should answer !_`);
  }
  // The TS stage reads the same program under the
  // spread-only rule: the spread stands (foo, answer,
  // r1, r2), and the pull and the hold — and what
  // stands on them — are skipped at the reader's stop.
  const ts = compileProgram(programText, undefined, { imports });
  assert.deepEqual(ts.compiled, ["foo", "base", "answer", "r1", "r2"]);
  assert.deepEqual(ts.skipped.map((s) => s.name), ["bar", "r3", "lib", "r4"]);
});

nativeTest("self-hosting .st: prog7 (a point-free definition) compiles by its .st", () => {
  // f's shape says "value" — its definition is a partial
  // application, with no ? header to count seats from.
  // Its .st line says Int -> Int (the left measured
  // from the shown call), and handed in through the
  // stText input, the Sign-written compiler builds its
  // signature from the .st and folds the call.
  const programText = readFileSync(new URL("../../selfhost/spec/prog7.sn", import.meta.url), "utf8");
  const st = deriveTypes(programText).text;
  assert.equal(st, ["g : A -> A -> A", "f : Int -> Int", "r : Int", "sizes", "g : 4", "f : 3", "r : 3"].join("\n"));
  const emitted = runSignCompiler(programText, undefined, st);
  const inst = new WebAssembly.Instance(new WebAssembly.Module(emitted), {});
  const memory = (inst.exports as { memory: WebAssemblyMemory }).memory;
  memory.grow(64n);
  const exports7 = inst.exports as Record<string, PairExported>;
  assert.deepEqual(exports7["r"]?.(), [6n, 1]);
  assert.deepEqual(exports7["f"]?.(5n), [6n, 1]);
});

nativeTest("self-hosting: a range-bodied def answers !_ and its dependents cascade", () => {
  // Range values are outside the compiled slice on every
  // stage. The mini codegen has no skip list: its
  // expression generator's fallthrough answers (0, !_ )
  // for a tree it does not know — the tag-19 range tree
  // lands there — so the def stays exported and answers
  // !_ at runtime, and a dependent that consumes the
  // answer's presence answers !_ in turn, while an
  // unrelated def is unaffected.
  const pair = (program: string) => {
    const inst = new WebAssembly.Instance(
      new WebAssembly.Module(runSignCompiler(program)),
      {},
    );
    const memory = (inst.exports as { memory?: WebAssemblyMemory }).memory;
    assert.ok(memory !== undefined, "emitted module has no memory export");
    memory.grow(64n);
    return inst.exports as unknown as Record<string, PairExported>;
  };
  const a = pair("s : (1 ~ 5)\nr : 40 + 2");
  assert.deepEqual(a["r"]!(), [42n, 1]);
  assert.equal(a["s"]!()[1], 0);
  const b = pair("s : (1 ~ 5)\nt : s + 1");
  assert.equal(b["t"]!()[1], 0);
  const c = pair("f : x ? (x ~ 5)\nr : f 3");
  assert.equal(c["r"]!()[1], 0);
});

nativeTest("self-hosting: comparison chains — order/mixed left fold with the middle taken, equality right fold, 4+ order chain is an error tree (decision A)", () => {
  // The mini parser folds order and mixed chains left
  // ((a < b) < c) and same-operator equality chains
  // right, as the TS reader does; genCmp reads the
  // left-folded tree with the value stage's three-term
  // rule, so a three-term order chain answers its
  // middle, a mixed chain answers the oracle's fold,
  // and a chain whose outer or inner link is equality
  // family answers !_ where the oracle does. Decision
  // A (2026-12-04): a same-direction order run reaching
  // a third operator (four terms) is refused — the TS
  // reader throws compare-chain; the mini parser marks
  // the body with the error tree [0, 0], so the def
  // stays exported and answers !_ while a sibling def
  // is unaffected.
  const pair = (program: string) => {
    const inst = new WebAssembly.Instance(
      new WebAssembly.Module(runSignCompiler(program)),
      {},
    );
    const memory = (inst.exports as { memory?: WebAssemblyMemory }).memory;
    assert.ok(memory !== undefined, "emitted module has no memory export");
    memory.grow(64n);
    return inst.exports as unknown as Record<string, PairExported>;
  };
  const a = pair("x : 1 < 2 < 3 < 4\nr : 40 + 2");
  assert.equal(a["x"]!()[1], 0);
  assert.deepEqual(a["r"]!(), [42n, 1]);
  const b = pair("x : 5 > 4 > 3 > 2\nr : 40 + 2");
  assert.equal(b["x"]!()[1], 0);
  assert.deepEqual(b["r"]!(), [42n, 1]);
  const c = pair(
    [
      "mid : 0 <= 5 <= 10",
      "desc : 3 > 2 > 1",
      "fail : 0 <= 5 < 5",
      "mix : 1 < 3 > 2",
      "mix4 : 2 > 1 > 0 < 5",
      "eqOut : 1 < 2 = 1",
      "neqIn : 1 != 2 < 3",
      "eqChain : 1 = 1 = 1",
      "looseMix : 1 == 1 !== 2",
      "looseMix2 : 1 !== 2 == 1",
    ].join("\n"),
  );
  assert.deepEqual(c["mid"]!(), [5n, 1]);
  assert.deepEqual(c["desc"]!(), [2n, 1]);
  assert.equal(c["fail"]!()[1], 0);
  assert.deepEqual(c["mix"]!(), [3n, 1]);
  assert.deepEqual(c["mix4"]!(), [0n, 1]);
  assert.equal(c["eqOut"]!()[1], 0);
  assert.equal(c["neqIn"]!()[1], 0);
  assert.deepEqual(c["eqChain"]!(), [1n, 1]);
  assert.deepEqual(c["looseMix"]!(), [1n, 1]);
  // The mixed loose chain 1 !== 2 == 1 answers !_ —
  // the value oracle answers !_ too (measured
  // 2026-12-15; an earlier pin here claimed the oracle
  // answered 1, which was wrong). The negative link
  // does not stand in a chain, as genCmp reads it;
  // only the parenthesised (1 !== 2) == 1 answers 1.
  assert.deepEqual(c["looseMix2"]!(), [0n, 0]);
});

nativeTest("self-hosting brackets: {}, [] and () are one mark — identical bytes and answers in every position", () => {
  // The TS reader treats () [] {} as a single bracket
  // mark: the kind leaves no trace in the tree. The mini
  // lexer used to skip { and } entirely (no tokens), so
  // a {} form read as if the brackets were not there;
  // the mini parser now lexes them as bracket tokens and
  // reads all three kinds the same way, so the trees —
  // and therefore the emitted bytes — are identical
  // across spellings. The program below
  // exercises grouping, a sequence/product, a pattern
  // seat (the lambda head), a ~ pattern, a call argument,
  // a bounded-slice key, a bracketed range and nesting;
  // a mixed-spelling program must emit the same bytes as
  // its single-kind rewriting too.
  const shape = (open: string, close: string) =>
    [
      `a : ${open}10 20 30 40${close}`,
      "g : a ' 2",
      `s : ${open}10, 20, 30${close}`,
      "x : s ' 1",
      `f : ${open}p q${close} ? p + q`,
      `r : f ${open}3, 4${close}`,
      `h : ${open}hd ~tl${close} ? hd`,
      "y : h a",
      `v : a ' ${open}1 ~ 2${close}`,
      "z : v ' 0",
      `n : ${open}${open}1 + 2${close} * 3${close}`,
      `w : ${open}1 ~ 5${close}`,
    ].join("\n");
  const bytes: Uint8Array[] = [];
  const answers: Record<string, PairExported>[] = [];
  for (const [open, close] of [["[", "]"], ["{", "}"], ["(", ")"]] as const) {
    const emitted = runSignCompiler(shape(open, close));
    bytes.push(emitted);
    const inst = new WebAssembly.Instance(new WebAssembly.Module(emitted), {});
    const memory = (inst.exports as { memory?: WebAssemblyMemory }).memory;
    assert.ok(memory !== undefined, "emitted module has no memory export");
    memory.grow(64n);
    answers.push(inst.exports as Record<string, PairExported>);
  }
  assert.deepEqual(bytes[1], bytes[0], "{} spelling must emit the [] bytes");
  assert.deepEqual(bytes[2], bytes[0], "() spelling must emit the [] bytes");
  for (const exports_ of answers) {
    assert.deepEqual(exports_["g"]!(), [30n, 1]);
    assert.deepEqual(exports_["x"]!(), [20n, 1]);
    assert.deepEqual(exports_["r"]!(), [7n, 1]);
    assert.deepEqual(exports_["y"]!(), [10n, 1]);
    assert.deepEqual(exports_["z"]!(), [20n, 1]);
    assert.deepEqual(exports_["n"]!(), [9n, 1]);
    // A range value is outside the compiled slice on
    // every stage: the def stays exported and answers !_.
    assert.equal(exports_["w"]!()[1], 0);
  }
  const mixed = runSignCompiler("x : [{1 + 2} * (3 + 1)]");
  const uniform = runSignCompiler("x : [[1 + 2] * [3 + 1]]");
  assert.deepEqual(mixed, uniform, "mixed spellings must emit the single-kind bytes");
});

nativeTest("self-hosting brackets: a closing bracket of the wrong kind is a read failure (the error tree [0, 0])", () => {
  // The one place the bracket kind matters in the TS
  // reader: the closing bracket must match the opening
  // kind, else the read fails ("bracket does not span
  // the whole term"). The mini parser used to accept
  // any close for any open (the stray close was dropped
  // with the rest of the line, and the tree was the same
  // as the correctly closed one). Now a wrong-kind close
  // makes the bracket the error tree [0, 0] — mini's
  // shape for a read failure — so the def stays exported
  // and answers !_ while a sibling def is unaffected.
  const pair = (program: string) => {
    const inst = new WebAssembly.Instance(
      new WebAssembly.Module(runSignCompiler(program)),
      {},
    );
    const memory = (inst.exports as { memory?: WebAssemblyMemory }).memory;
    assert.ok(memory !== undefined, "emitted module has no memory export");
    memory.grow(64n);
    return inst.exports as unknown as Record<string, PairExported>;
  };
  for (const bad of ["[1 + 2)", "{1 + 2]", "(1 + 2}", "[1 + 2}", "{1 + 2)", "(1 + 2]"]) {
    const e = pair(`x : ${bad}\nr : 40 + 2`);
    assert.equal(e["x"]!()[1], 0, `${bad}: the def must answer !_`);
    assert.deepEqual(e["r"]!(), [42n, 1], `${bad}: the sibling must be unaffected`);
  }
  // The same rule at a pattern seat and at a
  // bounded-slice key: the def built on the mismatched
  // bracket must not stand as if the close were right.
  const p = pair("f : [a b) ? a + b\nr : f [3, 4]\ns : 40 + 2");
  assert.deepEqual(p["s"]!(), [42n, 1]);
  assert.ok(
    p["r"] === undefined || p["r"]!()[1] === 0,
    "a call through a mismatched pattern seat must not answer as the correct seat would (7)",
  );
  const k = pair("a : [10 20 30 40]\nv : a ' [1 ~ 2}\nr : 40 + 2");
  assert.deepEqual(k["r"]!(), [42n, 1]);
  assert.ok(
    k["v"] === undefined || k["v"]!()[1] === 0,
    "a slice keyed by a mismatched bracket must not answer as the correct key would",
  );
});

nativeTest("self-hosting substitution: a chain of small value defs is inlined at reference sites (and inside a function body)", () => {
  // Optimization 1, ported from the TS compiler: a
  // memo-eligible Int/Char value def whose expanded size
  // (its own .st size, references to other live defs
  // expanded) is at most 8 is generated inline at
  // non-tail reference sites instead of calling its
  // memoized wrapper. The def's own wrapper and cell
  // stand either way. a -> b -> c is a chain, r uses c
  // three times, and f's body uses c under a parameter.
  const program = "a: 3\nb: a + 1\nc: b * 2\nr: c + c + c\nf: x? x + c\ns: f 1\n";
  const st = deriveTypes(program).text;
  const emitted = runSignCompiler(program, undefined, st);
  const plain = runSignCompiler(program);
  assert.notDeepEqual(emitted, plain, "substitution changed the emitted bytes");
  const inst = new WebAssembly.Instance(new WebAssembly.Module(emitted), {});
  const memory = (inst.exports as { memory: WebAssemblyMemory }).memory;
  memory.grow(64n);
  const ex = inst.exports as Record<string, PairExported>;
  assert.deepEqual(ex["a"]?.(), [3n, 1]);
  assert.deepEqual(ex["b"]?.(), [4n, 1]);
  assert.deepEqual(ex["c"]?.(), [8n, 1]);
  assert.deepEqual(ex["r"]?.(), [24n, 1]);
  assert.deepEqual(ex["s"]?.(), [9n, 1]);
});

nativeTest("self-hosting substitution: a def whose expanded size passes 8 is not inlined (the .st compile is byte-identical)", () => {
  // big's own size alone is 11 > 8, so it never goes
  // live: every reference keeps calling its wrapper, and
  // the module compiled with the .st handed in is
  // byte-for-byte the module compiled without it (the
  // harness's observable for "not substituted" is the
  // emitted bytes). The small twin (own size 3) does
  // substitute, and its bytes differ.
  const big = "big: 1 + 1 + 1 + 1 + 1 + 1\nu: big + big\n";
  const bigEmitted = runSignCompiler(big, undefined, deriveTypes(big).text);
  assert.deepEqual(bigEmitted, runSignCompiler(big));
  const bigInst = new WebAssembly.Instance(new WebAssembly.Module(bigEmitted), {});
  const bigMemory = (bigInst.exports as { memory: WebAssemblyMemory }).memory;
  bigMemory.grow(64n);
  assert.deepEqual((bigInst.exports as Record<string, PairExported>)["u"]?.(), [12n, 1]);
  const small = "big: 1 + 1\nu: big + big\n";
  const smallEmitted = runSignCompiler(small, undefined, deriveTypes(small).text);
  assert.notDeepEqual(smallEmitted, runSignCompiler(small));
});

nativeTest("self-hosting substitution: a reference under a same-named parameter is not inlined (the capture rule)", () => {
  // Mirrors the TS compiler's pinned case: k's expansion
  // mentions g, and f binds a parameter named g, so the
  // reference to k inside f is NOT substituted (it reads
  // through the cell, where k = 11); the plain reference
  // outside f is free to substitute and answers the same.
  const program = "g: 10\nk: g + 1\nf: g? k + g\nr: f 100\nplain: k + g\n";
  const st = deriveTypes(program).text;
  const emitted = runSignCompiler(program, undefined, st);
  const inst = new WebAssembly.Instance(new WebAssembly.Module(emitted), {});
  const memory = (inst.exports as { memory: WebAssemblyMemory }).memory;
  memory.grow(64n);
  const ex = inst.exports as Record<string, PairExported>;
  assert.deepEqual(ex["r"]?.(), [111n, 1]);
  assert.deepEqual(ex["plain"]?.(), [21n, 1]);
});

nativeTest("self-hosting substitution: a cyclic pair of value defs is not substituted and compiles", () => {
  // a and b reach themselves through each other, so
  // neither goes live (the TS rule excludes cycle
  // members); the program still compiles and an
  // unrelated def answers. (Calling a or b is the
  // program's own recursion; nothing here calls them.)
  const program = "a: b + 1\nb: a + 1\nu: 5\n";
  const st = deriveTypes(program).text;
  const emitted = runSignCompiler(program, undefined, st);
  const inst = new WebAssembly.Instance(new WebAssembly.Module(emitted), {});
  const memory = (inst.exports as { memory: WebAssemblyMemory }).memory;
  memory.grow(64n);
  assert.deepEqual((inst.exports as Record<string, PairExported>)["u"]?.(), [5n, 1]);
});

/** Instantiate an emitted module and read every value
 *  def's (value, present) pair. Function exports trap
 *  when called with no arguments and are skipped. */
function answersOf(bytes: Uint8Array): Record<string, [bigint, number]> {
  const inst = new WebAssembly.Instance(new WebAssembly.Module(bytes), {});
  const memory = (inst.exports as { memory: WebAssemblyMemory }).memory;
  memory.grow(64n);
  const out: Record<string, [bigint, number]> = {};
  for (const [name, fn] of Object.entries(inst.exports)) {
    if (typeof fn !== "function") continue;
    try {
      out[name] = (fn as PairExported)();
    } catch {
      // a function export, not a value def
    }
  }
  return out;
}

nativeTest("self-hosting constant folding: a closed arithmetic subtree folds before generation (smaller module, same answers)", () => {
  // Optimization 2: a body subtree whose leaves are all
  // literals (a number, a 0u char, a 0r / 0b word) and
  // whose operators are the arithmetic family (+ - * / %)
  // or a comparison is evaluated by the compiler itself —
  // in the stage's own f64 number semantics, the same
  // arithmetic the emitted code performs — and replaced
  // by the one literal leaf [1, n]. The unfolded compile
  // is the same compiler with folding disabled (the
  // bytesNF export), so the byte comparison isolates the
  // fold, and the answers are the hand-computed ones.
  const program = "x : 2 + 3 * 4 - 1\ny : (2 + 3) * (4 - 1)\nz : 100 / 7\nw : 100 % 7\nv : 2 * 3 + 4 * 5\n";
  const emitted = runSignCompiler(program);
  const unfolded = runSignCompiler(program, undefined, undefined, "bytesNF");
  assert.ok(emitted.length < unfolded.length, "folding shrank the module");
  const expected: Record<string, [bigint, number]> = {
    x: [13n, 1],
    y: [15n, 1],
    z: [14n, 1],
    w: [2n, 1],
    v: [26n, 1],
  };
  assert.deepEqual(answersOf(emitted), expected);
  assert.deepEqual(answersOf(unfolded), expected);
});

nativeTest("self-hosting constant folding: char arithmetic folds; a char result outside the code range folds to the void constant", () => {
  // 0u61 + 1 is the char \b on every stage: the fold
  // computes it in the compiler and the def answers the
  // folded leaf's value. A sum whose one-char-side result
  // would leave the valid code range is a certainly-void
  // subtree (the value stage answers !_ for it), so it
  // now folds to the backend void constant: the folded
  // compile answers !_ and is smaller than the unfolded
  // one. The unfolded mini runtime keeps computing the
  // plain number — a pre-existing divergence of the mini
  // stage from the value stage; the fold takes the value
  // stage's side. (This supersedes the earlier pin, under
  // which the out-of-range case stayed byte-identical to
  // the unfolded compile.)
  const folded = runSignCompiler("a : 0u61 + 1\n");
  assert.ok(folded.length < runSignCompiler("a : 0u61 + 1\n", undefined, undefined, "bytesNF").length);
  assert.deepEqual(answersOf(folded), { a: [98n, 1] });
  const program = "a : 0u110000 + 1\nb : 0u61 + 2000000\n";
  const foldedBytes = runSignCompiler(program);
  assert.ok(foldedBytes.length < runSignCompiler(program, undefined, undefined, "bytesNF").length);
  const ex = answersOf(foldedBytes);
  assert.equal(ex["a"]?.[1], 0);
  assert.equal(ex["b"]?.[1], 0);
  assert.deepEqual(answersOf(runSignCompiler(program, undefined, undefined, "bytesNF")), {
    a: [1114113n, 1],
    b: [2000097n, 1],
  });
});

nativeTest("self-hosting constant folding: a present comparison folds to its left value; a void one folds to the void constant", () => {
  // A comparison folds to its left value when its answer
  // is present; when both sides are present constants
  // and the answer is !_ the subtree is certainly void
  // and folds to the backend void constant [22] — the
  // emitted pair is (0, present 0), so the runtime
  // presence is exactly the unfolded compile's. A lone
  // false comparison therefore shrinks too (it used to
  // compile byte-identically to the unfolded compile).
  const lone = runSignCompiler("b : 3 > 4\n");
  assert.ok(lone.length < runSignCompiler("b : 3 > 4\n", undefined, undefined, "bytesNF").length);
  assert.equal(answersOf(lone)["b"]?.[1], 0);
  const program = "a : 3 < 4\nb : 3 > 4\nc : (3 < 4) + 1\nd : 5 != 6\ne : 5 != 5\n";
  const emitted = runSignCompiler(program);
  assert.ok(emitted.length < runSignCompiler(program, undefined, undefined, "bytesNF").length);
  for (const bytes of [emitted, runSignCompiler(program, undefined, undefined, "bytesNF")]) {
    const ex = answersOf(bytes);
    assert.deepEqual(ex["a"], [3n, 1]);
    assert.equal(ex["b"]?.[1], 0);
    assert.deepEqual(ex["c"], [4n, 1]);
    assert.deepEqual(ex["d"], [5n, 1]);
    assert.equal(ex["e"]?.[1], 0);
  }
});

nativeTest("self-hosting constant folding: division by zero in a closed subtree folds to the void constant (the def still answers !_ at runtime)", () => {
  // A closed subtree whose value is certainly !_ (a zero
  // divisor, here or one fold below it) folds all the
  // way to the backend void constant — 10 / (5 - 5)
  // folds fully now, where the earlier fold stopped at
  // the (5 - 5) child — compiles without error, and
  // answers !_ at runtime exactly as the unfolded
  // compile does. The whole program is smaller than the
  // unfolded compile.
  const program = "a : 1 / 0\nb : 5 % 0\nc : (1 / 0) + 3\nd : 10 / (5 - 5)\ne : 7\n";
  assert.ok(
    runSignCompiler(program).length < runSignCompiler(program, undefined, undefined, "bytesNF").length,
  );
  for (const bytes of [runSignCompiler(program), runSignCompiler(program, undefined, undefined, "bytesNF")]) {
    const ex = answersOf(bytes);
    assert.equal(ex["a"]?.[1], 0);
    assert.equal(ex["b"]?.[1], 0);
    assert.equal(ex["c"]?.[1], 0);
    assert.equal(ex["d"]?.[1], 0);
    assert.deepEqual(ex["e"], [7n, 1]);
  }
});

nativeTest("self-hosting constant folding: a subtree containing a name or a get is not folded (bytes identical to the unfolded compile)", () => {
  // Names are the substitution rewriter's business, and
  // gets are out of the fold's scope entirely: a body
  // with no closed composite subtree compiles to exactly
  // the unfolded compile's bytes.
  const byName = "g : 10\nh : g + 2\n";
  assert.deepEqual(runSignCompiler(byName), runSignCompiler(byName, undefined, undefined, "bytesNF"));
  assert.deepEqual(answersOf(runSignCompiler(byName)), { g: [10n, 1], h: [12n, 1] });
  const byGet = "v : [10 20 30]\nh : (v ' 1) + 2\n";
  assert.deepEqual(runSignCompiler(byGet), runSignCompiler(byGet, undefined, undefined, "bytesNF"));
  assert.deepEqual(answersOf(runSignCompiler(byGet))["h"], [22n, 1]);
});

nativeTest("self-hosting constant folding: the differential corpus — folding never changes an answer", () => {
  // Programs mixing foldable and unfoldable bodies,
  // compiled with folding on and off: every value def's
  // (value, present) is identical across the two, and
  // equal to the hand-computed answer. The word cases
  // pin the representability limit: a small word folds,
  // a word at the top of the i64 range does not (its
  // subtree is absent from the fold — the answers still
  // agree, computed by the runtime's own word assembly).
  // The void-heavy entries pin the backend void
  // constant: a void pair's value half is arbitrary by
  // convention (the marker emits 0; the runtime leaves
  // a stale operand value), so void answers are
  // compared on the present half — the normalization
  // below zeroes the value half wherever present is 0.
  const corpus: { program: string; st?: boolean; expected: Record<string, [bigint, number]> }[] = [
    { program: "a : 0r10 + 0r1\nb : 0b101 * 0r2\nc : 0rFF - 0r1\n", expected: { a: [17n, 1], b: [10n, 1], c: [254n, 1] } },
    { program: "a : 0rFFFFFFFFFFFFFFFF + 0r1\n", expected: { a: [0n, 1] } },
    { program: "a : 0r8000000000000000 + 0r1\n", expected: { a: [-9223372036854775808n, 1] } },
    { program: "f : x ? x + (2 * 3)\nr : f 1\n", expected: { r: [7n, 1] } },
    { program: "s : [10, (2 + 3), 30]\nt : s ' 1\n", expected: { t: [5n, 1] } },
    { program: "a : (3 < 2) != 7\nb : 1 != 2 != 1\n", expected: { a: [7n, 1], b: [1n, 1] } },
    { program: "a : 0u61 - 0u62\nb : 0u61 + 0u62\n", expected: { a: [-1n, 1], b: [195n, 1] } },
    { program: "a : 2\nb : a * 3\nr : b + (4 - 1)\n", st: true, expected: { a: [2n, 1], b: [6n, 1], r: [9n, 1] } },
    { program: "a : 10 / (5 - 5)\nb : (1 / 0) + 3\nc : 7\n", expected: { a: [0n, 0], b: [0n, 0], c: [7n, 1] } },
    {
      program: "a : 3 > 4\nb : (3 < 2) != 5\nc : 5 != (3 < 2)\nd : (3 < 2) != (5 < 4)\n",
      expected: { a: [0n, 0], b: [5n, 1], c: [5n, 1], d: [0n, 0] },
    },
    { program: "f : x ? x + 1\nr : f (1 / 0)\ns : f 2\n", expected: { r: [0n, 0], s: [3n, 1] } },
    { program: "s : [10, (1 / 0), 30]\nt : s ' 1\n", expected: { t: [30n, 1] } },
    { program: "a : (1 / 0) & 5\nb : (1 / 0) | 5\n", expected: { a: [0n, 0], b: [5n, 1] } },
    {
      program: "f : x ?\n\t(3 < 2) : 1\n\tx = 0 : (1 / 0)\n\t9\na : f 0\nb : f 1\n",
      expected: { a: [9n, 1], b: [9n, 1] },
    },
  ];
  const norm = (m: Record<string, [bigint, number]>): Record<string, [bigint, number]> => {
    const out: Record<string, [bigint, number]> = {};
    for (const [k, [v, p]] of Object.entries(m)) out[k] = p === 0 ? [0n, 0] : [v, p];
    return out;
  };
  for (const { program, st, expected } of corpus) {
    const stText = st ? deriveTypes(program).text : undefined;
    const folded = answersOf(runSignCompiler(program, undefined, stText));
    const unfolded = answersOf(runSignCompiler(program, undefined, stText, "bytesNF"));
    assert.deepEqual(norm(folded), norm(unfolded), program);
    for (const [name, pair] of Object.entries(expected)) {
      assert.deepEqual(norm(folded)[name], pair, `${program} :: ${name}`);
    }
  }
  // The substitution interplay entry also shrinks under
  // the fold: the substituted body exposes (4 - 1) and
  // the chain's literals to it.
  const program = "a : 2\nb : a * 3\nr : b + (4 - 1)\n";
  const stText = deriveTypes(program).text;
  assert.ok(
    runSignCompiler(program, undefined, stText).length <
      runSignCompiler(program, undefined, stText, "bytesNF").length,
  );
});

nativeTest("self-hosting constant folding: a body folding entirely to the void constant answers !_ through the memo wrapper and as a function body", () => {
  // The marker at the body root: a value def whose body
  // folds entirely to [22] goes through the normal
  // memoized wrapper (its cell stores present 0), a def
  // naming it answers !_ too, and a function whose body
  // is the marker answers !_ when called — each exactly
  // as the unfolded compile does, and the folded module
  // is smaller.
  const program = "a : 1 / 0\nb : a\nf : x ? (10 / (5 - 5))\nr : f 3\n";
  const folded = runSignCompiler(program);
  const unfolded = runSignCompiler(program, undefined, undefined, "bytesNF");
  assert.ok(folded.length < unfolded.length);
  for (const bytes of [folded, unfolded]) {
    const ex = answersOf(bytes);
    assert.equal(ex["a"]?.[1], 0);
    assert.equal(ex["b"]?.[1], 0);
    assert.equal(ex["r"]?.[1], 0);
  }
});

nativeTest("self-hosting: a plain failure body keeps its def and every following def (the failure tree is [0, 0])", () => {
  // The failure trees of parsePrimary / parseGetKey /
  // parseBoundKey are the tag-0 tree [0, 0]. They used
  // to be the bare [0] — a length-1 record whose only
  // element is 0, the same shape as the empty sequence
  // ((push [0] 0) ' 1~). In the compiled stage that
  // shape made parseProgram stop after the bad def:
  // the def itself was kept, every following def was
  // dropped (the same parser code under the value
  // stage returned them all). With [0, 0] the bad def
  // stays an outside-slice def — exported, answering
  // !_ — and the rest of the program is unaffected.
  const pair = (program: string) => {
    const inst = new WebAssembly.Instance(
      new WebAssembly.Module(runSignCompiler(program)),
      {},
    );
    const memory = (inst.exports as { memory?: WebAssemblyMemory }).memory;
    assert.ok(memory !== undefined, "emitted module has no memory export");
    memory.grow(64n);
    return inst.exports as unknown as Record<string, PairExported>;
  };
  const a = pair("x : -\nr : 40 + 2");
  assert.ok(a["x"] !== undefined, "the bad def itself is exported");
  assert.equal(a["x"]!()[1], 0);
  assert.deepEqual(a["r"]!(), [42n, 1]);
  // The failure tree nested inside an arithmetic tree.
  const b = pair("x : 1 + -\nr : 40 + 2");
  assert.equal(b["x"]!()[1], 0);
  assert.deepEqual(b["r"]!(), [42n, 1]);
  // Two following defs both survive.
  const c = pair("x : -\ny : 3\nr : 40 + 2");
  assert.equal(c["x"]!()[1], 0);
  assert.deepEqual(c["y"]!(), [3n, 1]);
  assert.deepEqual(c["r"]!(), [42n, 1]);
  // The function path (defFunLine) funnels into the
  // same continuation and was hit the same way.
  const d = pair("f : x ? -\nr : 40 + 2");
  assert.equal(d["f"]!(5n)[1], 0);
  assert.deepEqual(d["r"]!(), [42n, 1]);
  // A failed get key (parseGetKey's failure tree),
  // inside a function body.
  const e = pair("v : [10 20]\nf : y ? v ' ?\nr : 40 + 2");
  assert.equal(e["f"]!(0n)[1], 0);
  assert.deepEqual(e["r"]!(), [42n, 1]);
  // A failed bounded key (parseBoundKey's failure
  // tree: no `~` after the lower bound).
  const g = pair("v : [10 20]\nf : y ? v ' [1]\nr : 40 + 2");
  assert.equal(g["f"]!(0n)[1], 0);
  assert.deepEqual(g["r"]!(), [42n, 1]);
});

nativeTest("self-hosting: != / !== / == — the surviving-side law and right-folded equality chains", () => {
  // The equality family are right-associative chain
  // operators on every stage: a OP b OP c reads as
  // a OP (b OP c). The negations carry the surviving-side
  // law: exactly one side !_ answers the other side, both
  // !_ stays !_, and two present sides answer the left
  // when unequal and !_ when equal. The mini parser folds
  // the chain right (codes 3361 / 336161 / 6161 on the
  // tag-7 comparison tree) and the mini codegen combines
  // the (value, present) pairs by that law; == rides the
  // same slot comparison as mini's =.
  const pair = (program: string) => {
    const inst = new WebAssembly.Instance(
      new WebAssembly.Module(runSignCompiler(program)),
      {},
    );
    const memory = (inst.exports as { memory?: WebAssemblyMemory }).memory;
    assert.ok(memory !== undefined, "emitted module has no memory export");
    memory.grow(64n);
    return inst.exports as unknown as Record<string, PairExported>;
  };
  const p = pair(
    [
      "a : 3 != 4",
      "b : 3 != 3",
      "c : (3 < 2) != 3",
      "d : 3 != (3 < 2)",
      "e : 1 != 2 != 1",
      "f : 2 = 2 = 2",
      "g : 1 = 1 = 2",
      "h : 3 !== 4",
      "i : 3 !== 3",
      "j : (3 < 2) !== 3",
      "k : 3 !== (3 < 2)",
      "l : 1 !== 2 !== 1",
      "m : 2 == 2",
      "n : 2 == 3",
    ].join("\n"),
  );
  assert.deepEqual(p["a"]!(), [3n, 1]);
  assert.equal(p["b"]!()[1], 0);
  assert.deepEqual(p["c"]!(), [3n, 1]);
  assert.deepEqual(p["d"]!(), [3n, 1]);
  // The right fold distinguishes itself here: read left,
  // (1 != 2) != 1 would answer !_ — the surviving side of
  // the outer != is the inner answer 1.
  assert.deepEqual(p["e"]!(), [1n, 1]);
  assert.deepEqual(p["f"]!(), [2n, 1]);
  assert.equal(p["g"]!()[1], 0);
  assert.deepEqual(p["h"]!(), [3n, 1]);
  assert.equal(p["i"]!()[1], 0);
  assert.deepEqual(p["j"]!(), [3n, 1]);
  assert.deepEqual(p["k"]!(), [3n, 1]);
  assert.deepEqual(p["l"]!(), [1n, 1]);
  assert.deepEqual(p["m"]!(), [2n, 1]);
  assert.equal(p["n"]!()[1], 0);
  const q = pair("f : x ? x != 3\nr : f 4\ns : f 3");
  assert.deepEqual(q["r"]!(), [4n, 1]);
  assert.equal(q["s"]!()[1], 0);
});

nativeTest("self-hosting pins: mini equality over sequences compares the slot, not the structure", () => {
  // Mini's = has always compared the (value, present)
  // slot — two separately built [1 2] records sit at
  // different addresses, so the slot comparison calls
  // them unequal. != / !== ride the same machinery, so
  // over sequence values mini answers the surviving side
  // where the TS stages' deep equality answers !_.
  // Pinned as the mini slice's reach
  // (eq-scalar-seat-selfhost-parity, named open): the
  // TS stages now answer !_ for = / != over vessels
  // (the scalar seat) and deep for !==, mini still
  // reads the slot; v != v agrees !_ on every stage,
  // for different reasons.
  const pair = (program: string) => {
    const inst = new WebAssembly.Instance(
      new WebAssembly.Module(runSignCompiler(program)),
      {},
    );
    const memory = (inst.exports as { memory?: WebAssemblyMemory }).memory;
    assert.ok(memory !== undefined, "emitted module has no memory export");
    memory.grow(64n);
    return inst.exports as unknown as Record<string, PairExported>;
  };
  const p = pair("v : [1 2]\nw : [1 2] !== [1 2]\nu : v !== v\nz : v != v");
  assert.equal(p["w"]!()[1], 1);
  assert.equal(p["u"]!()[1], 0);
  assert.equal(p["z"]!()[1], 0);
});

/** The exact nesting of a chained bracketed range: the
 *  fold must build ((a op1 b) op2 c) — the stepped op
 *  binds first, the plain ~ caps the end — mirroring the
 *  TS reader's infix nesting. The typehost corpus cannot
 *  see this (Range and the node count are nesting-blind
 *  for these forms), so this test dumps the parse tree
 *  itself: a probe program spreads tools / lexer /
 *  parser, runs parseProgram over its `src` input, and
 *  prefix-encodes the first definition's body tree
 *  (tag, then the op code for a binary node, then the
 *  children; a number leaf encodes as 1, value). The
 *  probe exports the encoding as `st` and is compiled
 *  and run natively, the same arrangement as type.sn's
 *  harness. */
const treeProbeNames = ["tools", "lexer", "parser"];
const treeProbeSources = new Map(
  treeProbeNames.map((n) => [n, moduleSources.get(n) as string]),
);
const treeProbeSource = [
  "tools@~",
  "lexer@~",
  "parser@~",
  "",
  "pzLexed : lexAll src",
  "pzTokens : tailC (fst3 pzLexed)",
  "pzSig : buildSig pzTokens",
  "pzPp : parseProgram pzSig ((push [0] 0) ' 1~) ((push [0] 0) ' 1~) ((push [0] 0) ' 1~) pzTokens",
  "pzDefs : defsOf pzPp",
  "pzDef0 : headC pzDefs",
  "pzBody : bodyOf pzDef0",
  "#st : (encGo pzBody ((push [0] 0) ' 1~)) ' 1~",
  "",
  "defsOf : [[~ds] [~sg] ~tl] ?",
  "\tds",
  "",
  "bodyOf : [did [~dps] [~dbd] ~tl] ?",
  "\tdbd",
  "",
  "encGo : [~t] [~acc] ?",
  "\t(t ' 0) = 1 : push (push acc 1) (t ' 1)",
  "\t(t ' 0) = 2 : push (push acc 2) (t ' 1)",
  "\t(t ' 0) = 15 : encBr t acc",
  "\t(t ' 0) = 19 : encBin t acc",
  "\t(t ' 0) = 3 : encBin t acc",
  "\t(t ' 0) = 7 : encBin t acc",
  "\tpush acc 999",
  "",
  "encBr : [tag [~inner] ~tl] [~acc] ?",
  "\tencGo inner (push acc 15)",
  "",
  "encBin : [tag code [~l] [~r] ~tl] [~acc] ?",
  "\tencGo r (encGo l (push (push acc tag) code))",
  "",
].join("\n");
let treeProbeWasm: Uint8Array | undefined;
function dumpBodyTree(programText: string): number[] {
  treeProbeWasm ??= compileSplitNative(treeProbeSource, treeProbeSources);
  return runSeqNative(treeProbeWasm, [0, 8, 0], programText).map(Number);
}

nativeTest("self-hosting parser: a chained bracketed range nests to the left, each op on its own node", () => {
  // [1 ~* 3 ~ 81] is ((1 ~* 3) ~ 81): bracket 15, the
  // outer range node carries the plain ~ (126), its left
  // child is the ~* node (12642) over the leaves 1 and 3,
  // and 81 is the outer right leaf.
  assert.deepEqual(dumpBodyTree("s : [1 ~* 3 ~ 81]"), [
    15, 19, 126, 19, 12642, 1, 1, 1, 3, 1, 81,
  ]);
  // (1 ~+ 2 ~ 7) is ((1 ~+ 2) ~ 7), the same shape.
  assert.deepEqual(dumpBodyTree("s : (1 ~+ 2 ~ 7)"), [
    15, 19, 126, 19, 12643, 1, 1, 1, 2, 1, 7,
  ]);
  // A longer chain keeps nesting left: ((1 ~ 2) ~ 3) ~ 4.
  assert.deepEqual(dumpBodyTree("s : [1 ~ 2 ~ 3 ~ 4]"), [
    15, 19, 126, 19, 126, 19, 126, 1, 1, 1, 2, 1, 3, 1, 4,
  ]);
});

nativeTest("self-hosting stage 2: a program with no definitions compiles to the bare module header", () => {
  // The text handed in is a lone newline: a truly empty
  // text cannot be handed in at all — an empty sequence
  // is !_ in Sign, so the src input would be void and
  // the lexer would never start. A newline-only program
  // has no definitions and exercises the same path.
  const emitted = runSignCompiler("\n");
  assert.deepEqual([...emitted], [0, 97, 115, 109, 1, 0, 0, 0]);
});

nativeTest("self-hosting modular: the seed fixpoint compiler compiles prog1 and prog7", () => {
  // The compiler under test is the seed fixpoint
  // binary itself, driven natively — the rung the ladder
  // proved byte-identical to its own output (C2 == C3).
  // It compiles a plain program (prog1) and a
  // point-free program by its .st handed through --st
  // (prog7). (The package program prog6 is pinned
  // above: its emitted module is invalid as it stands.)
  const prog1 = readFileSync(new URL("../../selfhost/spec/prog1.sn", import.meta.url), "utf8");
  const emitted = runSignCompiler(prog1);
  const inst = new WebAssembly.Instance(new WebAssembly.Module(emitted), {});
  const emittedMemory = (inst.exports as { memory: WebAssemblyMemory }).memory;
  emittedMemory.grow(64n);
  const exports2 = inst.exports as Record<string, PairExported>;
  assert.deepEqual(exports2["x"]?.(), [46n, 1]);
  assert.deepEqual(exports2["r"]?.(), [138n, 1]);
  const prog7 = readFileSync(new URL("../../selfhost/spec/prog7.sn", import.meta.url), "utf8");
  const emitted7 = runSignCompiler(prog7, undefined, deriveTypes(prog7).text);
  const inst7 = new WebAssembly.Instance(new WebAssembly.Module(emitted7), {});
  const memory7 = (inst7.exports as { memory: WebAssemblyMemory }).memory;
  memory7.grow(64n);
  const exports7 = inst7.exports as Record<string, PairExported>;
  assert.deepEqual(exports7["r"]?.(), [6n, 1]);
});

nativeTest("self-hosting regression: a bundle past the old harness capacity encodes whole (stage 1 words unchanged by padding)", () => {
  // The old wasm harness laid the pkgs record a fixed
  // 1,000,000 bytes below the src record, so an encoded
  // bundle past 124,999 ints overwrote the src record's
  // length word and stage 1 collapsed to a def or two.
  // The native harness lays input records out from their
  // own sizes, ending below a fixed top, so no such
  // threshold exists; this pins that a bundle padded
  // well past the old capacity (codegen.sn plus a
  // 6,000-char comment, encoded size ~131k ints) still
  // encodes whole: stage 1 over a lexer spread — which
  // reads the whole bundle encoding but expands only
  // the lexer — emits exactly the unpadded words.
  const padded = new Map(moduleSources);
  padded.set("codegen", (moduleSources.get("codegen") as string) + "\n`pad " + "x".repeat(6000) + "`\n");
  const words = stage1WordsNative("lexer@~\n", moduleSources);
  const wordsPadded = stage1WordsNative("lexer@~\n", padded);
  assert.deepEqual(wordsPadded, words, "a bundle past the old capacity changed stage 1's output");
});

/** The two fixpoint tests below are skipped in the suite
 *  for a measured, environmental reason: a full --split
 *  ladder rung (per-module stage 1, merge, analyze, gen)
 *  takes minutes and gigabytes of RSS in this sandbox,
 *  and the ladder is run as its own checkpoint whenever
 *  the compiler sources move (most recently the llvm.sn
 *  main-wiring slice: C1 == C2 byte-identical,
 *  3,915,691B). The bodies are the native ladder itself,
 *  so unskipping them on a roomier host re-proves the
 *  fixpoint in-suite. */
const fixpointSkip =
  "a full native --split ladder rung takes minutes and gigabytes of RSS; the ladder is run as its own checkpoint when the compiler sources move (C1 == C2 byte-identical at the last rung)";

test(
  "self-hosting stage 3: bootstrap fixpoint — the Sign-written compiler compiles itself, byte for byte",
  { skip: fixpointSkip },
  () => {
    // The seed fixpoint, driven natively in --split
    // mode over main.sn and the six module bundle,
    // reproduces itself byte for byte.
    const rebuilt = compileSplitNative(mainSource, moduleSources);
    const seed = readFileSyncFs(seedCompiler());
    assert.deepEqual(rebuilt, seed, "the split rebuild differs from the seed fixpoint");
    const again = compileSplitNative(mainSource, moduleSources, undefined, rebuilt);
    assert.deepEqual(again, rebuilt, "the rebuilt rung does not reproduce itself");
  }
);

test(
  "self-hosting stage 3: the fixpoint holds with the compiler's own .st handed in",
  { skip: fixpointSkip },
  () => {
    // With the compiler's own .st (derived by the TS side
    // over the flat concatenation) handed in, two split
    // rungs agree byte for byte.
    const st = deriveTypes(flatSource).text;
    const c2 = compileSplitNative(mainSource, moduleSources, st);
    const c3 = compileSplitNative(mainSource, moduleSources, st, c2);
    assert.deepEqual(c3, c2, "with the .st handed in, the split rungs differ");
  }
);

nativeTest("self-hosting: the mini lexer reads 0u / 0r / 0b literals (its first char literal)", () => {
  // 0u… is the mini stage's first char literal: the
  // lexer emits a char token and the codegen lays the
  // code point down as a word, like a number. A 0r / 0b
  // literal travels as two 32-bit halves (lo, hi) and
  // the codegen reassembles the full 64-bit word, so an
  // all-ones UInt is the word -1. Small-value arithmetic
  // agrees with every other stage.
  const pair = (program: string) => {
    const inst = new WebAssembly.Instance(
      new WebAssembly.Module(runSignCompiler(program)),
      {},
    );
    const memory = (inst.exports as { memory?: WebAssemblyMemory }).memory;
    assert.ok(memory !== undefined, "emitted module has no memory export");
    memory.grow(64n);
    return inst.exports as unknown as Record<string, PairExported>;
  };
  const p = pair(
    [
      "a : 0u3042",
      "b : 0r10",
      "c : 0b101",
      "d : 0rFFFFFFFFFFFFFFFF",
      "e : 0rFFFFFFFFFFFFFFFF + 0r1",
      "f : -0r1",
      "g : -0u61",
      "v : [0r1 0r2]",
      "r : v ' 1",
      "fn : x ? x + 0r1",
      "call : fn 0r10",
      "big : 0r10000000000000000", // wider than the word: wraps at lex time
    ].join("\n"),
  );
  assert.deepEqual(p["a"]!(), [12354n, 1]);
  assert.deepEqual(p["b"]!(), [16n, 1]);
  assert.deepEqual(p["c"]!(), [5n, 1]);
  assert.deepEqual(p["d"]!(), [-1n, 1]);
  assert.deepEqual(p["e"]!(), [0n, 1]);
  assert.deepEqual(p["f"]!(), [-1n, 1]);
  assert.deepEqual(p["g"]!(), [-97n, 1]);
  assert.deepEqual(p["r"]!(), [2n, 1]);
  assert.deepEqual(p["call"]!(), [17n, 1]);
  assert.deepEqual(p["big"]!(), [0n, 1]);
});

nativeTest("self-hosting pins: mini arithmetic over the new literals follows the stage's number treatment", () => {
  // The mini codegen has no kind tracking: every number
  // rides the stage's one arithmetic path (the FPU
  // path), so a UInt sum that must wrap in the ring
  // instead rounds like a float, and the mini
  // comparisons stay the signed i64 compares the stage
  // already emits. The TS stages answer the ring value;
  // the mini stage's answer is pinned as it stands.
  const pair = (program: string) => {
    const inst = new WebAssembly.Instance(
      new WebAssembly.Module(runSignCompiler(program)),
      {},
    );
    const memory = (inst.exports as { memory?: WebAssemblyMemory }).memory;
    assert.ok(memory !== undefined, "emitted module has no memory export");
    memory.grow(64n);
    return inst.exports as unknown as Record<string, PairExported>;
  };
  // -2^63 + 1 rounds back to -2^63 on the FPU path; the
  // ring answer (TS stages) is -9223372036854775807.
  const w = pair("w : 0r8000000000000000 + 0r1");
  assert.deepEqual(w["w"]!(), [-(2n ** 63n), 1]);
  // A malformed form falls back to the number-0 + name
  // reading — exactly how the mini lexer has always
  // treated 0x10 (0 followed by the name x10); the TS
  // reader refuses these forms by name instead. The def
  // still stands, and the following defs are unaffected.
  const z = pair("z : 0u\nr : 40 + 2");
  assert.ok(z["z"] !== undefined, "the def itself is exported");
  assert.equal(z["z"]!()[1], 1);
  assert.deepEqual(z["r"]!(), [42n, 1]);
});

nativeTest("self-hosting .st: a counts-section line is never read as a size", () => {
  // Regression for the .st counts section (piece 2).
  // A count line and a size line have the same shape
  // (`name : N`), so only the section tells them
  // apart: front.sn's walk switches sections on the
  // marker lines (the format's reserved words, matched
  // whole) and drops the counts section's lines
  // outright. (In the old prose-heading format the
  // walk matched single kanji, the counts heading
  // carried none of the sizes marker's, and count
  // lines were indexed AS SIZES — the real size line,
  // indexed later, shadowed the count in the bucket
  // lookup, an accident of insertion order, not a
  // format guarantee.) Here k's true size is 20 and
  // its recorded count is 2: with k's size line
  // removed from the derived .st, a walk that filed
  // the count under sizes would read 2 as k's size,
  // judge k's expanded size small, substitute k at
  // its reference sites, and emit different bytes
  // (2960 vs the 2069 of the no-.st compile, measured
  // in the old format). With the marker walk the
  // hand-adjusted .st compiles exactly like no .st
  // at all — and with the real size present, the
  // counts section changes nothing either.
  const program =
    "down : n a ?\n\tn = 0 : a\n\tdown (n - 1) (a + 1)\n" +
    "k : (down 2 0) + 1 + 1 + 1 + 1 + 1 + 1 + 1\nu : k + k\n";
  const st = deriveTypes(program).text;
  const lines = st.split("\n");
  assert.ok(lines.includes("counts"), "the derived .st has a counts section");
  assert.ok(lines.some((l) => /^k\s+:\s+2$/.test(l)), "the counts section records k : 2 (the countdown entry call inside k)");
  assert.ok(lines.some((l) => /^k\s+:\s+20$/.test(l)), "the sizes section records k : 20");
  const dropCounts = (text: string) => {
    const ls = text.split("\n");
    const at = ls.findIndex((l) => l === "counts");
    return at < 0 ? text : ls.slice(0, at).join("\n");
  };
  const noKSize = lines.filter((l) => !/^k\s+:\s+20$/.test(l)).join("\n");
  const plain = runSignCompiler(program);
  assert.deepEqual(
    runSignCompiler(program, undefined, noKSize),
    plain,
    "a count line must not act as a size once the real size line is gone",
  );
  assert.deepEqual(runSignCompiler(program, undefined, dropCounts(noKSize)), plain);
  assert.deepEqual(runSignCompiler(program, undefined, st), plain, "k is too big to substitute either way");
  assert.deepEqual(runSignCompiler(program, undefined, dropCounts(st)), plain);
  const inst = new WebAssembly.Instance(new WebAssembly.Module(plain), {});
  const memory = (inst.exports as { memory: WebAssemblyMemory }).memory;
  memory.grow(64n);
  assert.deepEqual((inst.exports as Record<string, PairExported>)["u"]?.(), [18n, 1]);
});

// A driver program that spreads the front half of the
// bundle (no codegen) and exports stage 1's counts
// element — front.sn's own repetition counts, obtained
// by its methods 1+2 — flattened to a plain sequence of
// Ints in sig order (-1 where no count is static). It
// exists so the facility can be observed from the test
// side without running the whole compiler.
const countsDriverSource = [
  "tools@~",
  "lexer@~",
  "parser@~",
  "front@~",
  "",
  "lexed : lexAll src",
  "stage1 : stage1Drv lexed",
  "stage1Drv : [[~toks] [~tab] ~tl] ?",
  "\tstage1Of toks tab 0 (stSigOf tab)",
  "#st : countsDrv stage1",
  "countsDrv : [[~pp] [~tab] ~tl] ?",
  // The bundle's empty-list idiom ((push [0] 0) ' 1~)
  // is a list-end marker — a record whose ' 1 is void —
  // not a length-exact empty sequence: read as a
  // sequence it is [0]. The flattened result therefore
  // carries that marker as a phantom head element, and
  // the closing ' 1~ slices it off.
  "\t(flatCounts (pickCounts pp) ((push [0] 0) ' 1~)) ' 1~",
  "pickCounts : [[~a] [~b] [~c] [~d] [~cn] ~tl] ?",
  "\tcn",
  "flatCounts : [~cell] [~acc] ?",
  "\t(cell ' 1) : flatCounts (tailC cell) (push acc (cntVal (headC cell)))",
  "\tacc",
  "cntVal : [eid en ~tl] ?",
  "\ten",
  "",
].join("\n");

let countsDriverWasm: Uint8Array | undefined;
function runCountsDriver(program: string): number[] {
  // The driver spreads the front half of the bundle, so
  // its inputs are the compiler's three (pkgs / src /
  // stText at cells 8 / 16 / 24); pkgs and stText read
  // as empty sequences.
  const frontNames = ["tools", "lexer", "parser", "front"];
  const frontSources = new Map(
    frontNames.map((n) => [n, moduleSources.get(n) as string]),
  );
  countsDriverWasm ??= compileSplitNative(countsDriverSource, frontSources);
  return runSeqNative(countsDriverWasm, [8, 16, 24], program, true).map(Number);
}

nativeTest("self-hosting counts: front.sn's own counts agree with the .st counts section", () => {
  // The down writing of the bench family. The .st
  // records the count against each CALLER (r, r0, …);
  // front.sn's facility records it against the recursive
  // function itself, from the same evidence: method 1
  // (down is recursive — its name occurs in its own body)
  // and method 2 (the first call outside down's own
  // definition, whose first argument is the literal).
  const down = "down : n a ?\n\tn = 0 : a\n\tdown (n - 1) (a + 1)\n";
  const small = down + "r : down 7 0\n";
  assert.deepEqual(runCountsDriver(small), [7, -1]);
  assert.equal(parseTypeFile(deriveTypes(small).text).counts.find((e) => e.name === "r")?.count, 7);
  const bench = down + Array.from({ length: 30 }, (_, i) => `r${i} : down 10000 0`).join("\n") + "\n";
  const benchCounts = runCountsDriver(bench);
  assert.equal(benchCounts.length, 31);
  assert.equal(benchCounts[0], 10000);
  assert.ok(benchCounts.slice(1).every((c) => c === -1));
  const stCounts = parseTypeFile(deriveTypes(bench).text).counts;
  assert.equal(stCounts.length, 30);
  assert.equal(stCounts.find((e) => e.name === "r0")?.count, 10000);
});

nativeTest("self-hosting counts: the facility's open cases record nothing", () => {
  const down = "down : n a ?\n\tn = 0 : a\n\tdown (n - 1) (a + 1)\n";
  // A countdown with no call site at all: no first call,
  // no count.
  assert.deepEqual(runCountsDriver(down), [-1]);
  // The first call's count argument is a name, not a
  // literal. The .st resolves the name chain
  // (staticCountOf) and records 5 against r; front.sn's
  // method 2, as ruled, reads literals only, so it
  // records nothing. The difference is pinned here, not
  // smoothed over.
  const named = down + "n : 5\nr : down n 0\n";
  assert.deepEqual(runCountsDriver(named), [-1, -1, -1]);
  assert.equal(parseTypeFile(deriveTypes(named).text).counts.find((e) => e.name === "r")?.count, 5);
  // A recursive function that is not a countdown shape.
  assert.deepEqual(runCountsDriver("f : x ? f (x + 1)\nr : f 5\n"), [-1, -1]);
  // The loop writing of A1 has no recursive function at
  // all — its repetition is a fold, whose count is the
  // .st loop matcher's business (and method 3's, the
  // interpreter route, which is not built). The facility
  // records nothing; the .st records r0.
  const loop = "k : 42\nm : [* 0,] [+ (k + k),]\nacc : 0 (m ((0 ~ 3) ' [1 ~ 3]))~\nr0 : [+] acc\n";
  assert.deepEqual(runCountsDriver(loop), [-1, -1, -1, -1]);
  assert.equal(parseTypeFile(deriveTypes(loop).text).counts.find((e) => e.name === "r0")?.count, 3);
});

nativeTest("self-hosting: a dynamic index key is mini's pinned divergence — error tree, sibling unaffected (2026-12-11)", () => {
  // The TS stages read a bare mouth's name in key
  // position as a dynamic position and `k~` over a
  // whole-vessel binding as a dynamic name (designer,
  // 2026-12-11). The mini parser reads no name key at
  // all (parseGetKey takes a literal or a bracketed
  // bound), so both forms land on its error tree: the
  // def stays exported and a sibling def is
  // unaffected. Measured (2026-12-11, via the saved
  // C1): the position form's get falls through to
  // the target vessel itself (present, an address —
  // not the element), the name form answers !_.
  // Parity is a later piece; the divergence is
  // pinned here, not silent. Measured again
  // (2026-12-24, c3 fixpoint): the position form
  // now answers !_ (the tag-27 dynamic name get
  // has no element to give), not the vessel.
  const pair = (program: string) => {
    const inst = new WebAssembly.Instance(
      new WebAssembly.Module(runSignCompiler(program)),
      {},
    );
    const memory = (inst.exports as { memory?: WebAssemblyMemory }).memory;
    assert.ok(memory !== undefined, "emitted module has no memory export");
    memory.grow(64n);
    return inst.exports as unknown as Record<string, PairExported>;
  };
  const a = pair("g : [~xs] i ? xs ' i\nr : g [10 20] 1\ns : 40 + 2");
  assert.deepEqual(a["s"]!(), [42n, 1]);
  const r = a["r"]!();
  assert.equal(r[1], 0);
  assert.notEqual(r[0], 20n);
});

nativeTest("self-hosting heap list: scalar and old-record release keep answers (2026-12-13)", () => {
  // The mini heap is a bidirectional list with mark/release
  // at scalar-result (rel=1, mark before args) and
  // old-record-result (rel=2, mark after args) call sites,
  // deep pin at memo store. These programs exercise all
  // three: a scalar call whose arg record is freed, an
  // identity/head call returning an old record that must
  // survive release, and a memo value read after garbage
  // churn. Answers are the pre-port answers.
  const pair = (program: string) => {
    const inst = new WebAssembly.Instance(
      new WebAssembly.Module(runSignCompiler(program)),
      {},
    );
    const memory = (inst.exports as { memory?: WebAssemblyMemory }).memory;
    assert.ok(memory !== undefined, "emitted module has no memory export");
    memory.grow(64n);
    return inst.exports as unknown as Record<string, PairExported>;
  };
  const prog = [
    "ident : x ?",
    "\tx",
    "hd : [~xs] ?",
    "\txs ' 0",
    "wrap : x ?",
    "\tident [x, x + 1]",
    "burn : n acc ?",
    "\tn = 0 : acc",
    "\tburn (n - 1) (acc + ((hd [n, n * 2]) + (ident n)))",
    "shared : [200, 199]",
    "r : burn 100000 0",
    "r2 : (wrap 41) ' 1",
    "r3 : (ident [5, 6]) ' 1",
    "r4 : (hd [[7, 8], 9]) ' 1",
    "r5 : (shared ' 0) + (shared ' 1)",
  ].join("\n");
  const a = pair(prog);
  assert.deepEqual(a["r"]!(), [10000100000n, 1]);
  assert.deepEqual(a["r2"]!(), [42n, 1]);
  assert.deepEqual(a["r3"]!(), [6n, 1]);
  assert.deepEqual(a["r4"]!(), [8n, 1]);
  assert.deepEqual(a["r5"]!(), [399n, 1]);
});

nativeTest("self-hosting: prog13 (parameter-block defaults — omitted and void args compress, all-default name runs)", () => {
  // R107 defaults in the mini codegen. An admitted def
  // (plain/default seats only, no duplicate seat names,
  // no default reading its own or a later seat) takes
  // (value, present) pair params; call sites compress
  // present args onto seats in order, missing seats pass
  // void pairs, and a plain seat left unfilled voids the
  // call. The prologue fills an absent default seat by
  // evaluating the default there (lazy: l1's default
  // diverges and is never run), and an all-default def
  // runs on defaults from its name alone. Answers are
  // the oracle's forced answers (the llvmhost R107 pins).
  const programText = readFileSync(new URL("../../selfhost/spec/prog13.sn", import.meta.url), "utf8");
  const pair = (program: string) => {
    const inst = new WebAssembly.Instance(
      new WebAssembly.Module(runSignCompiler(program)),
      {},
    );
    const memory = (inst.exports as { memory?: WebAssemblyMemory }).memory;
    assert.ok(memory !== undefined, "emitted module has no memory export");
    memory.grow(64n);
    return inst.exports as unknown as Record<string, PairExported>;
  };
  const ex = pair(programText);
  const want: Record<string, bigint> = {
    a: 11n, b: 15n, c: 11n, d: 15n, e: 99n,
    g1: 21n, g2: 11n, g3: 21n, o1: 6n, o2: 8n,
    md2: 11n, l1: 15n, w: 6n, ve: 7n, mx2: 13n, bd2: 30n,
  };
  for (const [name, value] of Object.entries(want)) {
    assert.deepEqual(ex[name]?.(), [value, 1], `prog13: ${name}`);
  }
  // Direct pair entry binds seat pairs as given:
  // compression is a Sign call-site reading, so a plain
  // seat absent at the ABI answers !_.
  assert.deepEqual(ex["gq"]?.(5n, 1, 0n, 0), [11n, 1]);
  assert.equal(ex["gq"]?.(0n, 0, 7n, 1)[1], 0, "prog13: plain seat absent at entry");
  assert.deepEqual(ex["h"]?.(0n, 0, 0n, 0), [21n, 1]);
  // Outside the admitted slice the old reading stands
  // (absence, never a present wrong answer): a plain
  // seat left open, a bracket seat beside a default,
  // a default reading a later seat, duplicate seats.
  const outside = pair([
    "mid :",
    "\t\tx : 1",
    "\t\ty",
    "\t? x + y",
    "md : mid 5",
    "mix :",
    "\t\t[p q]",
    "\t\ty : 1",
    "\t? p + q + y",
    "mx : mix [1 2]",
    "bad :",
    "\t\tx : y + 1",
    "\t\ty : 2",
    "\t? x + y",
    "bd : bad 10",
    "dup :",
    "\t\tx",
    "\t\tx : 2",
    "\t? x",
    "dp : dup 5",
  ].join("\n"));
  for (const name of ["md", "mx", "bd", "dp"]) {
    assert.equal(outside[name]?.()[1], 0, `prog13 outside: ${name} should answer !_`);
  }
});

nativeTest("self-hosting: prog14 (mini structures — field-name binding, name get, remaining fields)", () => {
  // Structures in the mini codegen: a record with a
  // negative length slot (-2n) and (name id, value)
  // pairs, so no ordinary vessel collides with the
  // marker. Name get / positional get / slice keep
  // field names; a bracket seat over a structure binds
  // name elements by field name and the spread binds
  // the remaining fields, while a seq argument keeps
  // positional binding. Answers are the oracle's.
  const programText = readFileSync(new URL("../../selfhost/spec/prog14.sn", import.meta.url), "utf8");
  const pair = (program: string) => {
    const inst = new WebAssembly.Instance(
      new WebAssembly.Module(runSignCompiler(program)),
      {},
    );
    const memory = (inst.exports as { memory?: WebAssemblyMemory }).memory;
    assert.ok(memory !== undefined, "emitted module has no memory export");
    memory.grow(64n);
    return inst.exports as unknown as Record<string, PairExported>;
  };
  const ex = pair(programText);
  const want: Record<string, bigint> = {
    a: 4n, b: 3n, d: 4n, f: 2n, h: 3n, i: 6n, k: 3n,
    l: 34n, l3: 34n, l4: 43n, l5: 4n, l7: 43n,
    sp1: 4n, sp2: 6n, prod: 4n, sl: 4n,
    cond: 99n, cond2: 7n, j: 4n, dp: 4n,
  };
  for (const [name, value] of Object.entries(want)) {
    assert.deepEqual(ex[name]?.(), [value, 1], `prog14: ${name}`);
  }
  // Absence, never a present wrong answer: a missing
  // field, an absent void field seat, name elements that
  // are not fields, an empty remaining-fields spread,
  // a slice past the end, an all-void structure, a
  // name get on a seq, and a headW-shaped def over a
  // structure. Sibling field reference (j) and
  // duplicate field names (dp) now answer the
  // oracle's 4 (dependency-order admission).
  for (const name of ["c", "e", "g", "l2", "l6", "sl2", "av", "seqget", "hw"]) {
    assert.equal(ex[name]?.()[1], 0, `prog14: ${name} should answer !_`);
  }
});
