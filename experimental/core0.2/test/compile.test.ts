import assert from "node:assert/strict";
import { test } from "node:test";

import { compileProgram } from "../src/compile.js";
import { evaluateProgram, printValue } from "../src/evaluate.js";
import { deriveHeader, headerFromTypeFile } from "../src/types.js";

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

type Exported = (...args: bigint[]) => [bigint, number];

function runWasm(source: string): {
  exports: Record<string, Exported | undefined>;
  skipped: readonly { name: string }[];
  result: ReturnType<typeof compileProgram>;
} {
  const result = compileProgram(source);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(result.wasm), {});
  return { exports: instance.exports as Record<string, Exported | undefined>, skipped: result.skipped, result };
}

/** A compiled result read as the value stage reads it:
 *  the number, or undefined for `!_`. */
function val(r: [bigint, number]): bigint | undefined {
  return r[1] === 1 ? r[0] : undefined;
}

test("compiler seed: Int definitions become WASM functions with the interpreter's values", () => {
  const src = [
    "a : 3",
    "b : a + 4",
    "c : b * 2 - 1",
    "d : 7 / 2", // truncating division, as in the value stage
    "e : -7 / 2",
    "m : 7 % 3",
    "big : 9223372036854775807",
  ].join("\n");
  const { exports } = runWasm(src);
  const { values } = evaluateProgram(src);
  const byName = new Map(values.map((v) => [v.text.split(" :")[0] as string, v]));
  for (const name of ["a", "b", "c", "d", "e", "m", "big"]) {
    const fn = exports[name];
    assert.equal(typeof fn, "function");
    const value = byName.get(name)?.value;
    if (value === undefined) throw new Error(`no interpreter value for ${name}`);
    assert.equal(val((fn as Exported)())?.toString(), printValue(value));
  }
  assert.equal(val((exports["d"] as Exported)()), 3n);
  assert.equal(val((exports["e"] as Exported)()), -3n);
});

test("compiler seed: what is outside the slice is listed, never guessed", () => {
  const src = ["inc : x ? x + 1", "s : 1.5", "g : inc 5", "pt :", "\tx : 3"].join("\n");
  const { compiled, skipped } = compileProgram(src);
  assert.deepEqual(compiled, ["inc", "g", "pt"]);
  assert.deepEqual(
    skipped.map((s) => s.name),
    ["s"],
  );
});

test("compiler seed: a definition using a skipped name is skipped with it", () => {
  const { compiled, skipped } = compileProgram(["s : 1.5", "h : s + 1", "ok : 2"].join("\n"));
  assert.deepEqual(compiled, ["ok"]);
  assert.deepEqual(
    skipped.map((s) => s.name),
    ["s", "h"],
  );
});

test("compiler functions: plain lambdas become WASM functions, and values may use them", () => {
  const src = [
    "inc : x ? x + 1",
    "add : m n ? m + n",
    "go : x ? add (inc x) 10",
    "g5 : go 5",
  ].join("\n");
  const { exports } = runWasm(src);
  assert.equal(val((exports["inc"] as Exported)(5n)), 6n);
  assert.equal(val((exports["add"] as Exported)(3n, 4n)), 7n);
  assert.equal(val((exports["go"] as Exported)(5n)), 16n);
  assert.equal(val((exports["g5"] as Exported)()), 16n);
  const { arities } = compileProgram(src);
  assert.deepEqual(arities, { inc: 1, add: 2, go: 1, g5: 0 });
});

test("compiler functions: parameters shadow definitions", () => {
  const src = ["a : 100", "f : a ? a + 1", "r : f 1"].join("\n");
  const { exports } = runWasm(src);
  assert.equal(val((exports["f"] as Exported)(1n)), 2n);
  assert.equal(val((exports["r"] as Exported)()), 2n);
});

test("compiler closures: a partial application is a delay with its arguments captured", () => {
  const src = [
    "add : m n ? m + n",
    "plus1 : add 1",
    "u : plus1 5",
    "h : add", // an alias is the same delay, uncaptured
    "hu : h 3 4",
    "add3 : a b c ? a + b + c",
    "p1 : add3 1", // delays of delays: the captured
    "p2 : p1 2", // arguments accumulate in order
    "v : p2 3",
    "sp : add [3 4]", // a bracketed row spreads over the mouths
  ].join("\n");
  const { exports } = runWasm(src);
  assert.equal(val((exports["u"] as Exported)()), 6n);
  assert.equal(val((exports["hu"] as Exported)()), 7n);
  assert.equal(val((exports["v"] as Exported)()), 6n);
  assert.equal(val((exports["sp"] as Exported)()), 7n);
  const { closures, arities } = compileProgram(src);
  assert.deepEqual(closures, ["plus1", "h", "p1", "p2"]);
  assert.equal(arities["plus1"], 1);
  assert.equal(arities["p2"], 1);
  // Each delay lives at its own record address.
  const at = (exports["plus1"] as Exported)()[0];
  const at2 = (exports["p1"] as Exported)()[0];
  assert.notEqual(at, at2);
});

test("compiler: a repeated definition is inert — the first definition wins", () => {
  // The def collection keeps the first row of a name;
  // the value stage now resolves the same way.
  const src = [
    "a : 1",
    "a : 2",
    "f : x ? x + 1",
    "f : x ? x + 10",
    "b : f a",
  ].join("\n");
  const { exports, result } = runWasm(src);
  assert.deepEqual(result.compiled, ["a", "f", "b"]);
  assert.equal(val((exports["a"] as Exported)()), 1n);
  assert.equal(val((exports["f"] as Exported)(5n)), 6n);
  assert.equal(val((exports["b"] as Exported)()), 2n);
});

test("compiler closures: $ lifts with the arguments, @ forces with the coproduct behind", () => {
  const src = [
    "add : m n ? m + n",
    "p : $add", // lifted with no arguments yet
    "q : $[add 10]", // lifted with 10 already captured
    "r : @q 5", // forced: 10 first, then the added 5
    "r2 : @p [3 4]", // a multi-mouth force feeds a row
    "w : @$add [20 22]", // out of the lift, forced at once
    "mk : x ? $[add x]", // a delay built inside a body
    "m : mk 10",
  ].join("\n");
  const { exports } = runWasm(src);
  assert.equal(val((exports["r"] as Exported)()), 15n);
  assert.equal(val((exports["r2"] as Exported)()), 7n);
  assert.equal(val((exports["w"] as Exported)()), 42n);
  // m holds a delay (its record address); forcing a
  // delay whose target is not static is the next piece.
  assert.equal((exports["m"] as Exported)()[1], 1);
  // m 5 reads as a construct in the interpreter too —
  // a sequence of the delay and 5 — and constructs
  // compile since the sequences piece.
  const more = compileProgram([...src.split("\n"), "mv : m 5", "mv1 : mv ' 1"].join("\n"));
  assert.ok(more.compiled.includes("mv"));
  const inst = new WebAssembly.Instance(new WebAssembly.Module(more.wasm), {});
  const mvExports = inst.exports as Record<string, Exported>;
  assert.equal((mvExports["mv"] as Exported)()[1], 1);
  assert.equal(val((mvExports["mv1"] as Exported)()), 5n);
});

test("compiler branches: > and >= compare as written", () => {
  const { exports } = runWasm(
    ["gt : 5 > 3", "ge : 5 >= 6", "ge2 : 6 >= 6", "lt : 3 < 5"].join("\n"),
  );
  assert.equal(val((exports["gt"] as Exported)()), 5n);
  assert.equal(val((exports["ge"] as Exported)()), undefined);
  assert.equal(val((exports["ge2"] as Exported)()), 6n);
  assert.equal(val((exports["lt"] as Exported)()), 3n);
});

test("compiler closures: a function input is forced by reading its record back", () => {
  const src = [
    "inc : x ? x + 1",
    "add : m n ? m + n",
    "use : f x ? @f x", // f is an input: an address
    "a : use $inc 41", // the address of inc, forced
    "b : use $[add 10] 5", // captured 10 first, then 5
    "e : use $[x ? x * 3] 7", // an anonymous function, lifted
    "w : use $[add 1] 100",
  ].join("\n");
  const { exports } = runWasm(src);
  assert.equal(val((exports["a"] as Exported)()), 42n);
  assert.equal(val((exports["b"] as Exported)()), 15n);
  assert.equal(val((exports["e"] as Exported)()), 21n);
  assert.equal(val((exports["w"] as Exported)()), 101n);
});

test("compiler closures: only an addressed delay can be @-forced", () => {
  // tw hands back the function itself (@f as a value);
  // forcing THAT with @ is not-yet in the value stage
  // (@ of a value that is not an address) and answers
  // !_ here.
  const src = [
    "inc : x ? x + 1",
    "tw : f ? @f",
    "g : tw $inc", // a delay, as before
    "use2 : h ? @h 100",
    "d : use2 (tw $inc)",
  ].join("\n");
  const { exports } = runWasm(src);
  assert.equal((exports["g"] as Exported)()[1], 1);
  assert.equal(val((exports["d"] as Exported)()), undefined);
});

test("compiler closures: a dynamic force that undershoots builds the bigger delay", () => {
  const src = [
    "add3 : a b c ? a + b + c",
    "part : f ? @f 1", // one argument added behind the captured ones
    "s : part $[add3 10 20]", // saturates: 10 + 20 + 1
    "r : part $[add3 10]", // undershoots: a delay of two captures plus the added 1
  ].join("\n");
  const { exports } = runWasm(src);
  assert.equal(val((exports["s"] as Exported)()), 31n);
  const [at, present] = (exports["r"] as Exported)();
  assert.equal(present, 1);
  assert.equal(at % 8n, 0n); // a record address, as the result-as-Int reading gives
});

test("compiler closures: forcing a $ lift with too few arguments returns the captured function", () => {
  // $add is an addressed delay (unlike a bare function
  // value, whose force answers !_): @v 9 adds one
  // argument behind zero captures, undershoots the
  // two mouths, and hands back add with 9 captured —
  // present, as a record address. That answer is a
  // plain function value, not a delay, so forcing IT
  // answers !_ on every stage.
  const src = [
    "add : m n ? m + n",
    "v : $add",
    "b : @v 9",
    "c : @b 5",
  ].join("\n");
  const { exports } = runWasm(src);
  const [at, present] = (exports["b"] as Exported)();
  assert.equal(present, 1);
  assert.equal(at % 8n, 0n); // the captured function's record
  assert.equal(val((exports["c"] as Exported)()), undefined);
  // The value stage's reported line for b is the
  // function itself: b's body is an application, and
  // since the ruling of 2026-12-06 an application
  // whose value is a function is a function
  // definition, so its line reports the function it
  // defines. Inside the program b still IS add with
  // 9 captured — the same fact, read by lifting b
  // and forcing it with the last argument: 9 + 5
  // arrives.
  const { values } = evaluateProgram(src);
  const bVal = values.find((v) => v.text.startsWith("b :"))?.value;
  assert.equal(bVal?.type, "fn");
  const forced = evaluateProgram([src, "w : $b", "z : @w 5"].join("\n")).values;
  const zVal = forced.find((v) => v.text.startsWith("z :"))?.value;
  assert.equal(zVal?.type, "int");
  assert.equal(printValue(zVal as never), "14");
});

test("compiler closures: $[add 9] forces with no added arguments, $add 9 is a row", () => {
  // The capture is written $[add 9]: forcing it with
  // nothing added hands the captured function back,
  // and forcing it with the last argument computes.
  const src = [
    "add : m n ? m + n",
    "v : $[add 9]",
    "b : @v",
    "d : @v 5",
  ].join("\n");
  const { exports } = runWasm(src);
  const [at, present] = (exports["b"] as Exported)();
  assert.equal(present, 1);
  assert.equal(at % 8n, 0n);
  assert.equal(val((exports["d"] as Exported)()), 14n);
  // Written without the brackets, $add 9 is a row of
  // the delay and 9 — not a delay at all — so @ of it
  // is skipped here and answers !_ in the value stage.
  const row = compileProgram(["add : m n ? m + n", "v : $add 9", "b : @v"].join("\n"));
  assert.deepEqual(row.compiled, ["add", "v"]);
  assert.deepEqual(row.skipped.map((s) => s.name), ["b"]);
  assert.match(row.skipped[0]?.reason ?? "", /not a delay/);
  const rowValues = evaluateProgram(["add : m n ? m + n", "v : $add 9", "b : @v"].join("\n")).values;
  assert.equal(rowValues.find((v) => v.text.startsWith("v :"))?.value?.type, "seq");
  assert.equal(rowValues.find((v) => v.text.startsWith("b :"))?.value, undefined);
});

test("compiler closures: a capture that may be !_ binds nothing — the delay holds the present arguments only", () => {
  // The binding law (2026-12-05): a !_ argument binds
  // nothing, so the capture compresses — bad holds
  // add bare (the very static object an alias holds),
  // where the old force law skipped the definition
  // by name. use binds 5 behind the vanished capture
  // and holds the partial application; as an
  // Int-kind definition its boundary pair is !_ —
  // this stage's spelling for a held function.
  const src = ["add : m n ? m + n", "bad : add (2 < 1)", "bare : add", "use : bad 5"].join("\n");
  const { exports, skipped, result } = runWasm(src);
  assert.deepEqual(result.compiled, ["add", "bad", "bare", "use"]);
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["bad"] as Exported)()), val((exports["bare"] as Exported)()));
  assert.equal(val((exports["use"] as Exported)()), undefined);
});

test("compiler branches: comparisons, &, | and ; carry !_ as a present flag", () => {
  const src = [
    "pick : (3 < 5 & 42) | 7", // the branch idiom: 42
    "pick2 : (5 < 3 & 42) | 7", // the other side: 7
    "z : 2 < 1", // a failed comparison is !_
    "w : z + 10", // !_ is the unit of arithmetic: 10
    "xo : 5 ; 6", // xor with two values: !_
    "xo2 : (2 < 1) ; 6", // xor with one: 6
    "ch : 1 < 2 < 3", // a three-term chain gives the middle: 2
    "ch2 : 1 < 2 < 2", // a failing chain: !_
    "dv : 10 / 0", // division by zero: !_ (WASM would trap)
    "dv2 : dv + 1", // and the unit law again: 1
    "eq : 4 = 4", // the witness is the left: 4
    "ne : (4 = 5 & 4)", // a failed positive test, taken by &: !_
    "ne2 : (4 != 5 & 4)", // the revived negation, taken by &: 4
    "ne3 : (4 != 4 & 4)", // an equal pair under !=: !_
  ].join("\n");
  const { exports } = runWasm(src);
  const { values } = evaluateProgram(src);
  const byName = new Map(values.map((v) => [v.text.split(" :")[0] as string, v]));
  for (const name of ["pick", "pick2", "z", "w", "xo", "xo2", "ch", "ch2", "dv", "dv2", "eq", "ne", "ne2", "ne3"]) {
    const got = val((exports[name] as Exported)());
    const row = byName.get(name);
    // The interpreter's row carries the void value
    // itself; it prints as !_ .
    const expected =
      row?.value !== undefined && printValue(row.value) !== "!_" ? printValue(row.value) : undefined;
    assert.equal(got?.toString(), expected, name);
  }
});

test("compiler: != / !== — the surviving-side law and right-folded chains (2026-12-04)", () => {
  const src = [
    "ne1 : 3 != 4", // 3
    "ne2 : 3 != 3", // !_
    "ne3 : (3 < 2) != 3", // a !_ on the left: the right survives — 3
    "ne4 : 3 != (3 < 2)", // a !_ on the right: the left survives — 3
    "ne5 : (3 < 2) != (4 < 2)", // no surviving side: !_
    "ne6 : 1 != 2 != 1", // the right fold: 1 != (2 != 1) — 1
    "ne7 : 1 != 2 != 3", // 1
    "xne1 : 3 !== 4", // 3
    "xne2 : (3 < 2) !== 3", // 3
    "eq1 : 1 = 1 = 1", // the right-folded positive chain: 1
    "eq2 : 1 = 1 = 2", // !_
    "eq3 : 1 == 1 == 1", // 1
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  const { values } = evaluateProgram(src);
  const byName = new Map(values.map((v) => [v.text.split(" :")[0] as string, v]));
  for (const name of ["ne1", "ne2", "ne3", "ne4", "ne5", "ne6", "ne7", "xne1", "xne2", "eq1", "eq2", "eq3"]) {
    const got = val((exports[name] as Exported)());
    const row = byName.get(name);
    const expected =
      row?.value !== undefined && printValue(row.value) !== "!_" ? printValue(row.value) : undefined;
    assert.equal(got?.toString(), expected, name);
  }
});

test("compiler branches: recursion written with & and | really terminates", () => {
  const src = [
    "sum : n ? (n < 1 & 0) | n + (sum (n - 1))",
    "fib : n ? (n < 2 & n) | (fib (n - 1)) + (fib (n - 2))",
    "s5 : sum 5",
    "f10 : fib 10",
  ].join("\n");
  const { exports } = runWasm(src);
  assert.equal(val((exports["sum"] as Exported)(5n)), 15n);
  assert.equal(val((exports["fib"] as Exported)(10n)), 55n);
  assert.equal(val((exports["s5"] as Exported)()), 15n);
  assert.equal(val((exports["f10"] as Exported)()), 55n);
});

test("compiler branches: a !_ argument binds nothing — the application answers the function itself", () => {
  const src = ["inc : x ? x + 1", "q : inc (2 < 1)", "r : q + 1"].join("\n");
  const { exports } = runWasm(src);
  // The binding law (2026-12-05): the !_ binds
  // nothing and inc's mouth stays open, so the
  // application answers inc itself — the value stage
  // keeps the function for q. q is an Int-kind
  // definition here, so its boundary pair is !_ (a
  // held function is not data at the boundary), and
  // r reads q as absent: the unit law gives 1. (The
  // old compiled rule — a !_ at a mouth stops the
  // application — answered the same two values by
  // refusing the call instead.)
  assert.equal(val((exports["q"] as Exported)()), undefined);
  assert.equal(val((exports["r"] as Exported)()), 1n);
});

test("compiler composition: stages run in written order, the value flowing on", () => {
  const src = [
    "inc : x ? x + 1",
    "dbl : x ? x * 2",
    "tri : x ? x + 3",
    "c : inc dbl",
    "c5 : c 5", // (5 + 1) * 2
    "c3 : inc dbl tri",
    "c3v : c3 5", // ((5 + 1) * 2) + 3
    "add : m n ? m + n",
    "comp : [add 10] dbl", // a partial application is a stage
    "cp : comp 5", // (10 + 5) * 2
    "d : [inc dbl] tri", // a composition is a stage
    "dv : d 5",
  ].join("\n");
  const { exports, result } = runWasm(src);
  assert.ok(result.closures.includes("c"));
  assert.equal(val((exports["c5"] as Exported)()), 12n);
  assert.equal(val((exports["c3v"] as Exported)()), 15n);
  assert.equal(val((exports["cp"] as Exported)()), 30n);
  assert.equal(val((exports["dv"] as Exported)()), 15n);
});

test("compiler composition: a lifted composition is forced like any delay", () => {
  const src = [
    "inc : x ? x + 1",
    "dbl : x ? x * 2",
    "via : @$[inc dbl]",
    "v5 : via 5",
    "use : f x ? @f x",
    "u5 : use $[inc dbl] 5",
    "w : inc dbl 5", // applied where it stands
  ].join("\n");
  const { exports } = runWasm(src);
  assert.equal(val((exports["v5"] as Exported)()), 12n);
  assert.equal(val((exports["u5"] as Exported)()), 12n);
  assert.equal(val((exports["w"] as Exported)()), 12n);
});

test("compiler composition: a !_ in the flow stops it; a stage that takes two waits", () => {
  const src = [
    "inc : x ? x + 1",
    "dbl : x ? x * 2",
    "add : m n ? m + n",
    "voidc : (x ? x < 1 & 7) dbl",
    "vc : voidc 5", // the first stage answers !_ at 5
    "vc0 : voidc 0", // 7 flows into dbl
    "bad : inc add", // add takes two; the flow holds one
  ].join("\n");
  const { exports, result } = runWasm(src);
  assert.equal(val((exports["vc"] as Exported)()), undefined);
  assert.equal(val((exports["vc0"] as Exported)()), 14n);
  assert.ok(result.skipped.some((s) => s.name === "bad"));
});

test("compiler blocks: branches try in order, a taken !_ answers as it stands, the bare row is the default (branch-void-no-fallthrough)", () => {
  const src = [
    "abs : x ?",
    "  x < 0 : -x",
    "  x",
    "sgn : x ?",
    "  x < 0 : -1",
    "  x = 0 : 0",
    "  1",
    "fall : x ?",
    "  x < 0 : 2 < 1", // the condition holds, the value is !_ — that !_ is the answer
    "  x * 3",
    "nest : x ?",
    "  x < 0 :",
    "    0 - 1", // a branch value that is itself a block
    "  x = 0 : 0",
    "  1",
    "a5 : abs -5",
    "s2 : sgn 0",
    "f1 : fall -2",
    "n1 : nest -3",
  ].join("\n");
  const { exports } = runWasm(src);
  assert.equal(val((exports["a5"] as Exported)()), 5n);
  assert.equal(val((exports["abs"] as Exported)(-7n)), 7n);
  assert.equal(val((exports["s2"] as Exported)()), 0n);
  assert.equal(val((exports["sgn"] as Exported)(4n)), 1n);
  assert.equal(val((exports["f1"] as Exported)()), undefined); // never the default -6
  assert.equal(val((exports["n1"] as Exported)()), -1n);
});

test("compiler blocks: a procedure runs its rows in order and a !_ row stops it", () => {
  const src = [
    "proc : x ?",
    "  x + 1",
    "  x * 10", // the last row answers
    "stop : x ?",
    "  x < 1", // !_ at 5: the block stops there
    "  x + 100",
    "add : m n ? m + n",
    "use2 : f ?",
    "  @f 1",
    "  @f 2", // a function input forced inside a block
    "p : proc 3",
    "st : stop 0",
    "st2 : stop 5",
    "u2 : use2 $[add 10]",
  ].join("\n");
  const { exports } = runWasm(src);
  assert.equal(val((exports["p"] as Exported)()), 30n);
  assert.equal(val((exports["st"] as Exported)()), 100n);
  assert.equal(val((exports["st2"] as Exported)()), undefined);
  assert.equal(val((exports["u2"] as Exported)()), 12n);
});

test("compiler blocks: recursion and closure answers through a block body", () => {
  const src = [
    "add : m n ? m + n",
    "sum : n ?",
    "  n < 1 : 0",
    "  n + (sum (n - 1))",
    "pick : x ?",
    "  x < 0 : add 1",
    "  add 2", // branches answering different delays
    "abs : x ?",
    "  x < 0 : -x",
    "  x",
    "use : f x ? @f x",
    "s5 : sum 5",
    "ua : use $abs -7", // a block-bodied function, lifted and forced
  ].join("\n");
  const { exports, result } = runWasm(src);
  assert.equal(val((exports["s5"] as Exported)()), 15n);
  assert.equal(val((exports["ua"] as Exported)()), 7n);
  const neg = (exports["pick"] as Exported)(-3n);
  const pos = (exports["pick"] as Exported)(3n);
  assert.equal(neg[1], 1);
  assert.equal(pos[1], 1);
  assert.notEqual(neg[0], pos[0]); // two different delay records
  assert.ok(result.compiled.includes("pick"));
});

test("compiler sequences: vessels are records — elements drop, gets pick, scalars read as one", () => {
  const src = [
    "v : [10 20 30]",
    "a : v ' 0",
    "b : v ' -1",
    "c : v ' 5", // outside: !_
    "d1 : v ' [0] ' 0", // the one-position key (R79), read on
    "e : [1 (2 < 1) 3]", // a !_ element drops (V3)
    "e1 : e ' 1",
    "s1 : [1 2 3 4] ' [0~1] ' 1", // a slice, read on
    "s2 : [1 2 3 4] ' 2~ ' 0", // from a position to the end
    "s3 : [1 2 3 4] ' [3~1] ' 2", // a descending slice
    "s4 : [1 2 3 4] ' [9~0]", // a slice starting outside: !_
    "ng : [[1 2] [3 4]] ' 0 ' 1", // gets chain through vessels
    "sc : 5 ' 0", // a scalar reads as a sequence of length 1
    "sc2 : 5 ' 1",
    "w : 1 2 3", // a written row is a sequence too
    "w2 : w ' 2",
  ].join("\n");
  const { exports, result } = runWasm(src);
  assert.equal(val((exports["a"] as Exported)()), 10n);
  assert.equal(val((exports["b"] as Exported)()), 30n);
  assert.equal(val((exports["c"] as Exported)()), undefined);
  assert.equal(val((exports["d1"] as Exported)()), 10n);
  assert.equal(val((exports["e1"] as Exported)()), 3n);
  assert.equal(val((exports["s1"] as Exported)()), 2n);
  assert.equal(val((exports["s2"] as Exported)()), 3n);
  assert.equal(val((exports["s3"] as Exported)()), 2n);
  assert.equal(val((exports["s4"] as Exported)()), undefined);
  assert.equal(val((exports["ng"] as Exported)()), 2n);
  assert.equal(val((exports["sc"] as Exported)()), 5n);
  assert.equal(val((exports["sc2"] as Exported)()), undefined);
  assert.equal(val((exports["w2"] as Exported)()), 3n);
  assert.ok(result.sequences.includes("v"));
  assert.ok(result.sequences.includes("w"));
});

test("compiler sequences: folds combine in order, and a vessel spreads only into a plain multi-mouth function", () => {
  const src = [
    "v : [10 20 30]",
    "sum : xs ? [+] xs",
    "s1 : sum v",
    "s2 : sum 5", // over a scalar, the scalar itself
    "mn : [<] v",
    "mx : [>] v",
    "eq : [==] [2 2 2]",
    "eq2 : [==] [2 2 3]",
    "add : m n ? m + n",
    "sp : add [10 3]", // a written vessel spreads over the mouths (R35)
    "pt : add [10]", // fewer elements: a partial application
    "pt5 : pt 5",
    "one : a ? a + 1",
    "ow : one [5 6]", // a one-mouth function takes the vessel whole: outside
  ].join("\n");
  const { exports, result } = runWasm(src);
  assert.equal(val((exports["s1"] as Exported)()), 60n);
  assert.equal(val((exports["s2"] as Exported)()), 5n);
  assert.equal(val((exports["mn"] as Exported)()), 10n);
  assert.equal(val((exports["mx"] as Exported)()), 30n);
  assert.equal(val((exports["eq"] as Exported)()), 2n);
  assert.equal(val((exports["eq2"] as Exported)()), undefined);
  assert.equal(val((exports["sp"] as Exported)()), 13n);
  assert.equal(val((exports["pt5"] as Exported)()), 15n);
  assert.ok(result.skipped.some((s) => s.name === "ow"));
});

test("compiler sequences: a pattern seat projects the vessel — a missing element binds !_", () => {
  const src = [
    "f : [a b] ? a + b",
    "f1 : f [1 2]",
    "f2 : f [1]", // b is !_ — the unit in arithmetic
    "f3 : f [1 2 3]", // extra elements are not read
    "f4 : f 5", // a scalar reads as a sequence of one
    "g : [a ~r] ? [+] r",
    "g1 : g [1 2 3]", // the rest, folded
    "h : [[a b] c] ? a + b + c",
    "h1 : h [[1 2] 3]", // a nested pattern
    "fst : [a b] ? a",
    "fv : fst [7 8]",
  ].join("\n");
  const { exports } = runWasm(src);
  assert.equal(val((exports["f1"] as Exported)()), 3n);
  assert.equal(val((exports["f2"] as Exported)()), 1n);
  assert.equal(val((exports["f3"] as Exported)()), 3n);
  assert.equal(val((exports["f4"] as Exported)()), 5n);
  assert.equal(val((exports["g1"] as Exported)()), 5n);
  assert.equal(val((exports["h1"] as Exported)()), 6n);
  assert.equal(val((exports["fv"] as Exported)()), 7n);
});

test("compiler structures: fields are (value, flag) pairs — a certainly-!_ field keeps its seat, gets read by name and position", () => {
  const src = [
    "pt :",
    "  x : 3",
    "  y : 4",
    "gx : pt ' x",
    "gy : pt ' y",
    "gz : pt ' z", // no such field: !_
    "gp : pt ' 1", // positions are the fields in written order
    "gm : pt ' -1",
    "one : pt ' [0] ' x", // a one-position slice keeps its field
    "sl : pt ' [1~0] ' x", // a descending slice reverses the fields
    "vf :",
    "  a : 1 / 0", // a certainly-!_ field keeps its seat (struct-field-void-seat)
    "  b : 9",
    "va : vf ' a", // the absent seat reads !_ by name
    "vb : vf ' b",
    "vp : vf ' 0", // position 0 is the absent seat: !_ (b stands at 1)
    "vq : vf ' 1",
    "inner :",
    "  v : 7",
    "outer :",
    "  p : inner",
    "  k : 1",
    "ov : outer ' p ' v", // gets chain through structures
    "mk : n ? [",
    "  x : n",
    "  y : n * 10",
    "]",
    "mkv : (mk 5) ' y", // a function answering a structure
    "inc : x ? x + 1",
    "hold :",
    "  f : $inc",
    "  n : 3",
    "hf : @(hold ' f) 41", // a field holding a delay, forced
    "vv : [pt pt] ' 1 ' y", // structures inside a vessel
  ].join("\n");
  const { exports, result } = runWasm(src);
  assert.equal(val((exports["gx"] as Exported)()), 3n);
  assert.equal(val((exports["gy"] as Exported)()), 4n);
  assert.equal(val((exports["gz"] as Exported)()), undefined);
  assert.equal(val((exports["gp"] as Exported)()), 4n);
  assert.equal(val((exports["gm"] as Exported)()), 4n);
  assert.equal(val((exports["one"] as Exported)()), 3n);
  assert.equal(val((exports["sl"] as Exported)()), 3n);
  assert.equal(val((exports["va"] as Exported)()), undefined);
  assert.equal(val((exports["vb"] as Exported)()), 9n);
  assert.equal(val((exports["vp"] as Exported)()), undefined);
  assert.equal(val((exports["vq"] as Exported)()), 9n);
  assert.equal(val((exports["ov"] as Exported)()), 7n);
  assert.equal(val((exports["mkv"] as Exported)()), 50n);
  assert.equal(val((exports["hf"] as Exported)()), 42n);
  assert.equal(val((exports["vv"] as Exported)()), 4n);
  assert.ok(result.structures.includes("pt"));
});

test("compiler structures: a field that may be !_ is skipped by name; an all-!_ structure stands as its seats", () => {
  // A field is a seat (struct-field-void-seat): a
  // certainly-!_ field stays in the shape as an absent
  // pair and an all-!_ structure stands. A field that
  // may be !_ (a failing comparison, a get that can
  // miss) is still skipped by name for now.
  const src = [
    "mf :",
    "  a : 2 < 1", // a comparison: may be !_
    "  b : 9",
    "mv : mf ' b", // a dependent of a skipped definition
    "af :",
    "  a : 1 / 0",
    "  b : 1 / 0", // every field certainly !_ : the seats stand
    "ap : af ' 0", // absent seat by position
    "an : af ' a",
    "ok : 5",
  ].join("\n");
  const { exports, result } = runWasm(src);
  assert.deepEqual(result.skipped.map((s) => [s.name, s.reason]), [
    ["mf", "a structure field that may be !_ (a later piece)"],
    ["mv", "a name outside the compiled slice"],
  ]);
  assert.notEqual(val((exports["af"] as Exported)()), undefined); // the seats stand
  assert.equal(val((exports["ap"] as Exported)()), undefined);
  assert.equal(val((exports["an"] as Exported)()), undefined);
  assert.equal(val((exports["ok"] as Exported)()), 5n);
});

test("compiler structures: sibling field reference and duplicate field names are skipped by name, never read from the outer scope", () => {
  // The value stage evaluates fields in dependency
  // order in a scope where fields shadow outer names
  // (R133), and a duplicate name's last definition
  // fills every seat. Checking in the outer
  // environment answered 101 where the oracle answers
  // 4 (x:100 outside, y: x+1 beside x:3), and kept
  // duplicate seats at their own values — present
  // wrong answers. Until the field scope is built
  // here, both shapes skip by name (the mini stage
  // admits them; TS is the type oracle).
  const src = [
    "x : 100",
    "pt :",
    "  x : 3",
    "  y : x + 1",
    "j : pt ' y",
    "dup :",
    "  x : 3",
    "  x : 4",
    "dp : dup ' x",
    "ok : 5",
  ].join("\n");
  const { exports, result } = runWasm(src);
  assert.deepEqual(result.skipped.map((s) => [s.name, s.reason]), [
    ["pt", "a structure field reading a sibling field (a later piece)"],
    ["j", "a name outside the compiled slice"],
    ["dup", "a structure with duplicate field names (a later piece)"],
    ["dp", "a name outside the compiled slice"],
  ]);
  assert.equal(val((exports["ok"] as Exported)()), 5n);
});

test("compiler ranges: a void end is the range family's standing skip — the operators are outside the slice", () => {
  // Range values are outside this slice as they stand;
  // the void-end forms (ruling, 2026-12-06) skip with
  // the same named reasons as every range form.
  const stepped = compileProgram("r : (1 ~+ 2 ~ (1 / 0))\nw : 3");
  assert.deepEqual(stepped.skipped.map((s) => [s.name, s.reason]), [
    ["r", "the operator ~+ is outside the slice"],
  ]);
  assert.deepEqual(stepped.compiled, ["w"]);
  const interval = compileProgram("r : (5 ~ (1 / 0))\nw : 3");
  assert.deepEqual(interval.skipped.map((s) => [s.name, s.reason]), [
    ["r", "the operator ~ is outside the slice"],
  ]);
  assert.deepEqual(interval.compiled, ["w"]);
});

test("compiler defaults: a parameter block's defaults fill the open mouths (R107)", () => {
  const gq = "gq :\n\t\tx\n\t\ty : x + 1\n\t? x + y\n";
  const src =
    gq +
    [
      "a : gq 5", // y fills with x + 1, read with x bound
      "b : gq 5 10", // both given
      "c : gq 5 (2 < 1)", // a vanished argument leaves its seat to the default
      "d : gq (2 < 1) 7", // a vanished argument binds nothing: 7 binds the plain mouth x, y's default fills
      "e : @$gq 5", // a lifted defaulted function, forced with one argument
      "use2 : f ? @f [5 10]",
      "u : use2 $gq", // forced back through a function input (the pair dispatch)
    ].join("\n");
  const { exports } = runWasm(src);
  assert.equal(val((exports["a"] as Exported)()), 11n);
  assert.equal(val((exports["b"] as Exported)()), 15n);
  assert.equal(val((exports["c"] as Exported)()), 11n);
  assert.equal(val((exports["d"] as Exported)()), 15n);
  assert.equal(val((exports["e"] as Exported)()), 11n);
  assert.equal(val((exports["u"] as Exported)()), 15n);
});

test("compiler defaults: a plain parameter block spreads like any mouths; a structure waits at a pattern seat", () => {
  const src = [
    "add2 :",
    "\t\tx",
    "\t\ty",
    "\t? x + y",
    "sp : add2 [10 3]", // a written vessel spreads over the rows (R35)
    "pt :",
    "  x : 3",
    "take : [x y] ? x + y",
    "bad : take pt", // a pattern seat projects a sequence, not a structure
    "mix :",
    "\t\t[a b]",
    "\t\ty : 1",
    "\t? a + b + y", // a bracket row is a reference seat among the rows
    "mx : mix [1 2]", // the seat takes the vessel; y defaults
    "mx2 : mix [1 2] 10",
  ].join("\n");
  const { exports, result } = runWasm(src);
  assert.equal(val((exports["sp"] as Exported)()), 13n);
  assert.equal(val((exports["mx"] as Exported)()), 4n);
  assert.equal(val((exports["mx2"] as Exported)()), 13n);
  assert.ok(result.skipped.some((s) => s.name === "bad"));
  assert.ok(!result.skipped.some((s) => s.name === "mix"));
});

test("compiler addresses: address arithmetic stays in the unsigned word, as the value stage reads it", () => {
  const src = [
    "s1 : 0x10 + 0x8", // 0x18
    "s2 : 0x10 - 0x20", // below zero: !_
    "s3 : 0x10 * 0x2", // two addresses multiplied: no arrow, !_
    "s4 : 0x10 * 3", // an address times a count stays an address
    "s5 : 3 * 0x10", // a number first is the mix: !_
    "s6 : 0x30 / 0x10", // an exact division is a number
    "s7 : 0x31 / 0x10", // an inexact one is !_
    "s8 : 0x10 && 0x1F", // bit-combination stays an address
    "s9 : 0x10 << 2", // shifted by a count
    "s10 : 0x10 << 64", // a count outside the word: !_
    "s11 : -0x10", // a negated address: !_
    "hi : 0x8000000000000000 > 0x1", // comparisons are unsigned: the witness is the left
  ].join("\n");
  const { exports } = runWasm(src);
  const at = (n: string) => (exports[n] as Exported)();
  assert.equal(val(at("s1")), 24n);
  assert.equal(val(at("s2")), undefined);
  assert.equal(val(at("s3")), undefined);
  assert.equal(val(at("s4")), 48n);
  assert.equal(val(at("s5")), undefined);
  assert.equal(val(at("s6")), 3n);
  assert.equal(val(at("s7")), undefined);
  assert.equal(val(at("s8")), 16n);
  assert.equal(val(at("s9")), 64n);
  assert.equal(val(at("s10")), undefined);
  assert.equal(val(at("s11")), undefined);
  assert.equal(val(at("hi")), -(2n ** 63n)); // the bits of 0x8000000000000000
});

test("compiler addresses: views walk the places, and # writes into the module's memory", () => {
  const src = [
    "vv : 0x10 ' [0~2]", // the row of the places there
    "v1 : vv ' 1",
    "shf : 0x10 ' 2~", // the address itself, shifted by two words
    "w : 08x8000 # 4660", // a write answers its destination (案1)
    "rd : 08x8000 ' 0", // and the word reads back
    "wl : 08x8100 # 11", // `#` is a single write; a row is written by looping single writes
    "w1 : 08x8100 ' 1~ # 22",
    "w2 : 08x8100 ' 2~ # 33",
    "r0 : 08x8100 ' 0",
    "r1 : 08x8100 ' 1",
    "r2 : 08x8100 ' 2",
    "wf : 08x8200 # (2 < 1)", // a vanished value writes nothing and answers !_
    "rf : 08x8200 ' 0",
    "base : 08x8300",
    "cw : base ' 2~ # 77", // a shifted place is a write target
    "cr : 08x8310 ' 0",
    "chain : 08x8400 # 08x8500 # 9", // writes chain: the inner answer is an address to write
    "ca : 08x8500 ' 0",
    "cb : 08x8400 ' 0",
  ].join("\n");
  const { exports } = runWasm(src);
  const at = (n: string) => (exports[n] as Exported)();
  assert.equal(val(at("v1")), 17n);
  assert.equal(val(at("shf")), 18n);
  assert.equal(val(at("w")), 32768n);
  assert.equal(val(at("rd")), 4660n);
  assert.equal(val(at("wl")), 33024n);
  at("w1");
  at("w2");
  assert.equal(val(at("r0")), 11n);
  assert.equal(val(at("r1")), 22n);
  assert.equal(val(at("r2")), 33n);
  assert.equal(val(at("wf")), undefined);
  assert.equal(val(at("rf")), 0n);
  assert.equal(val(at("cw")), 33552n);
  assert.equal(val(at("cr")), 77n);
  assert.equal(val(at("chain")), 33792n);
  assert.equal(val(at("ca")), 9n);
  assert.equal(val(at("cb")), 34048n);
  // A row handed to `#` is refused by name: `#` does
  // not loop over it.
  const row = runWasm("bad : 08x8100 # [11 22 33]");
  assert.deepEqual(row.skipped.map((s) => s.name), ["bad"]);
});

test("compiler addresses: a function address is not a write target, and a difference is refused by the reader (G21)", () => {
  const src = ["inc : x ? x + 1", "bad : $inc # 5"].join("\n");
  const { result } = runWasm(src);
  assert.ok(result.skipped.some((s) => s.name === "bad"));
  assert.throws(() => compileProgram("q : (0x10 + 0x8) # 5"), /not a place \(G21\)/);
});

test("compiler: pure Int arithmetic rides the FPU — overflow saturates (the user's ruling, 2026-12-03)", () => {
  // Supersedes the 2026-12-01 wrap-on-overflow test: a pure
  // number's arithmetic is computed in f64 and converted back
  // with a saturating truncation, so past the i64 range the
  // answer saturates instead of wrapping (the value stage
  // still answers !_ + int-overflow there). Before this
  // ruling: over was -(2^63) and under was 2^63 - 1.
  const src = [
    "mx : 9223372036854775807",
    "over : mx + 1", // f64: (2^63) + 1 rounds to 2^63, saturating back to the i64 maximum
    "under : (0 - 9223372036854775807 - 1) - 1", // saturates at the i64 minimum and stays there
  ].join("\n");
  const { exports } = runWasm(src);
  assert.equal(val((exports["over"] as Exported)()), 9223372036854775807n);
  assert.equal(val((exports["under"] as Exported)()), -(2n ** 63n));
});

test("compiler closures: a bare function value is one static object, shared by every lift", () => {
  const src = [
    "inc : x ? x + 1",
    "dbl : x ? x * 2",
    "a : $inc",
    "b : $inc",
    "c : $[inc dbl]",
    "d : $[inc dbl]", // the same point-free chain, written twice: interned to one function, one object
    "plain : inc", // a bare function as a value is the unaddressed object
  ].join("\n");
  const { exports } = runWasm(src);
  const at = (n: string) => (exports[n] as Exported)();
  // The same object at the same address, every time.
  assert.equal(val(at("a")), val(at("b")));
  assert.equal(val(at("a")), val(at("a")));
  assert.equal(val(at("c")), val(at("d")));
  // $ and the bare value are the two static variants of one function.
  assert.notEqual(val(at("a")), val(at("plain")));
});

test("compiler closures: delay records live on a stack segment, reclaimed at the definition boundary", () => {
  const src = [
    "add : x y ? x + y",
    "use : h ? @h 1",
    "f : x ? use $[add x]", // a delay built and forced inside one evaluation
  ].join("\n");
  const { exports } = runWasm(src);
  const f = exports["f"] as Exported;
  // Twenty thousand evaluations: records that piled
  // up on a heap would exhaust the module's one page
  // long before this finishes.
  for (let i = 0; i < 20000; i++) {
    assert.equal(val(f(5n)), 6n);
  }
});

test("compiler closures: one evaluation's delay traffic is not bounded by a low window", () => {
  // Each turn builds an addressed delay ($[add n])
  // and forces it, all inside one evaluation (the
  // single call to r): the records accumulate in the
  // evaluation's segment until its boundary —
  // 3,000 turns × 40 bytes = 120,000 bytes of delay
  // traffic, several times the old window between
  // the heap's start and the delay stack's origin
  // (65,192 bytes for this module), which drove $dsp
  // through zero and trapped. The delay stack now
  // sits at the top of an 8 GiB arena, so the segment
  // has room; the answer is the value stage's.
  const src = [
    "add : x y ? x + y",
    "use : h ? @h 1",
    "go : n acc ?\n\tn = 0 : acc\n\tgo (n - 1) (acc + (use $[add n]))",
    "r : go 3000 0",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["r"] as Exported)()), 4504500n);
});

test("compiler closures: the boundary snapshot is a deep copy — a returned delay survives later records", () => {
  const src = [
    "add : x y ? x + y",
    "use : h ? @h 1",
    "churn : x ? use $[add x]",
    "mk : x ? $[add x]",
    "d : mk 5",
    "e : $[add 100]", // built after d's delay; must not disturb the snapshot
    "r : @d 37",
    "s : @e 1",
    "force : h ? @h 37",
  ].join("\n");
  const { exports } = runWasm(src);
  const at = (n: string) => (exports[n] as Exported)();
  assert.equal(val(at("r")), 42n);
  assert.equal(val(at("s")), 101n);
  // The same, held outside any evaluation while the
  // delay stack churns underneath it.
  const [dAddr] = at("d");
  const churn = exports["churn"] as Exported;
  for (let i = 0; i < 50; i++) assert.equal(val(churn(100n)), 101n);
  assert.equal(val((exports["force"] as Exported)(dAddr as bigint)), 42n);
});

test("compiler closures: a shared value stored inside a call is snapshotted at the store", () => {
  // bag is a shared (memoized) structure whose field
  // holds a delay. It is first computed inside r's
  // evaluation, at depth > 0, so its cell is stored
  // from inside a call: the store snapshots the
  // field's record into the heap, r's boundary
  // reclaims the segment, and the churn evaluations
  // reuse its ground — the field read back from the
  // cell afterwards must still force to its own
  // answer. (Before the store-time snapshot, such a
  // store marked the segment dirty and left it
  // standing instead; the answer is the same either
  // way, which is the point: reclamation must not
  // change it.)
  const src = [
    "add : x y ? x + y",
    "use : h ? @h 1",
    "churn : x ? use $[add x]",
    "bag :",
    "  f : $[add 5]",
    "  n : 7",
    "go : h ? @h 37",
    "r : go (bag ' f)",
    "a : go (bag ' f)",
    "n : bag ' n",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  const at = (n: string) => (exports[n] as Exported)();
  assert.equal(val(at("r")), 42n);
  const churn = exports["churn"] as Exported;
  for (let i = 0; i < 50; i++) assert.equal(val(churn(100n)), 101n);
  assert.equal(val(at("a")), 42n);
  assert.equal(val(at("n")), 7n);
});

test("compiler closures: snapshots traverse sequences — a held row survives later evaluations", () => {
  const src = [
    "add : x y ? x + y",
    "use : h ? @h 1",
    "churn : x ? use $[add x]", // builds a delay of its own in every evaluation
    "row : [$[add 5] $[add 5]]", // one element shape throughout: the snapshot walks it
    "elem : s ? s ' 0",
    "force : h ? @h 37",
    "go : h ? @h 37",
    "r : go (row ' 1)", // in one evaluation, extraction and force need no snapshot
  ].join("\n");
  const { exports } = runWasm(src);
  const at = (n: string) => (exports[n] as Exported)();
  assert.equal(val(at("r")), 42n);
  // Hold the row's snapshot outside any evaluation,
  // churn the delay stack with other evaluations
  // (their records land where the row's were built),
  // and the snapshot's element still forces to 42.
  const [rowAddr] = at("row");
  const churn = exports["churn"] as Exported;
  for (let i = 0; i < 50; i++) assert.equal(val(churn(100n)), 101n);
  const [elemAddr] = (exports["elem"] as Exported)(rowAddr as bigint);
  assert.equal(val((exports["force"] as Exported)(elemAddr as bigint)), 42n);
});

test("compiler strings: char literals are code points, and a char shifted by a number stays a char", () => {
  const src = [
    "c0 : \\a", // a char's value is its code point
    "up : \\a + 1", // one char shifted by a number: a char
    "down : \\z - 25", // ... back to \a
    "both : \\a + \\b", // two chars: a number
    "neg : -\\a", // a negated char is a number
    "sh : \\a && 96", // a char's bits, as a number
    "far : \\a + 1114015", // a shift out of the code points: !_
    "gap : \\a + 55295", // a shift into the surrogate gap: !_
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  const at = (n: string) => (exports[n] as Exported)();
  assert.equal(val(at("c0")), 97n);
  assert.equal(val(at("up")), 98n);
  assert.equal(val(at("down")), 97n);
  assert.equal(val(at("both")), 195n);
  assert.equal(val(at("neg")), -97n);
  assert.equal(val(at("sh")), 96n);
  assert.equal(val(at("far")), undefined);
  assert.equal(val(at("gap")), undefined);
  // The value stage reads the same forms the same way.
  const { values } = evaluateProgram(src);
  const byName = new Map(values.map((v) => [v.text.split(" :")[0] as string, v.value]));
  assert.equal(byName.get("up")?.type, "char");
  assert.equal(byName.get("both")?.type, "int");
  assert.equal(byName.get("far")?.type, "void");
});

test("compiler strings: a string is a List of chars — gets, slices and folds walk it", () => {
  const src = [
    "s : `Hi`",
    "s0 : s ' 0",
    "s1 : s ' 1",
    "s2 : s ' 2", // outside: !_
    "sl : s ' [0~1] ' 1", // a slice of a string, read on
    "one : s ' [0] ' 0", // the one-position key (R79)
    "last : s ' -1",
    "mix : [\\a \\b] ' 1", // a written row of chars
    "word : `abc` ' 2",
    "cs : [+] `ab`", // a fold over the codes
    "eq1 : [=] `aaa`", // all equal: the first char
    "eq2 : [=] `aba`", // not all equal: !_
    "own : \\a ' 0", // a char reads as a List of length 1
    "own2 : \\a ' 1",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  const at = (n: string) => (exports[n] as Exported)();
  assert.equal(val(at("s0")), 72n);
  assert.equal(val(at("s1")), 105n);
  assert.equal(val(at("s2")), undefined);
  assert.equal(val(at("sl")), 105n);
  assert.equal(val(at("one")), 72n);
  assert.equal(val(at("last")), 105n);
  assert.equal(val(at("mix")), 98n);
  assert.equal(val(at("word")), 99n);
  assert.equal(val(at("cs")), 195n);
  assert.equal(val(at("eq1")), 97n);
  assert.equal(val(at("eq2")), undefined);
  assert.equal(val(at("own")), 97n);
  assert.equal(val(at("own2")), undefined);
});

test("compiler strings: strings and chars flow through functions, forwarded whole", () => {
  const src = [
    "first:",
    "\t\ts",
    "\t? s ' 0",
    "fwd:", // a pure forwarder: its seat is the seat it fills
    "\t\tt",
    "\t? first t",
    "both:", // forwarded and gotten-from in one body: still a sequence
    "\t\tt",
    "\t? [first t, t ' 1] ' 0",
    "nxt:",
    "\t\tc",
    "\t? c + 1",
    "r : fwd `Hi`",
    "r2 : both `Hi`",
    "r3 : nxt \\a", // a char at a number seat is its code
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  const at = (n: string) => (exports[n] as Exported)();
  assert.equal(val(at("r")), 72n);
  assert.equal(val(at("r2")), 72n);
  assert.equal(val(at("r3")), 98n);
});

test("compiler strings: # is a single write — a char writes its code", () => {
  const src = [
    "w : 01x9000 # \\H", // a byte place: the code lands as a byte
    "w1 : 01x9001 # \\i",
    "r0 : 01x9000 ' 0",
    "r1 : 01x9001 ' 0",
    // `#` does not loop over a string (the map form
    // [place #,] str~ loops in the value stage; this
    // slice refuses the marked form by name).
    "wc : 01x9100 # \\A", // a char writes its code
    "rc : 01x9100 ' 0",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  const at = (n: string) => (exports[n] as Exported)();
  assert.equal(val(at("w")), 36864n); // the destination address (案1)
  at("w1");
  assert.equal(val(at("r0")), 72n);
  assert.equal(val(at("r1")), 105n);
  assert.equal(val(at("wc")), 37120n);
  assert.equal(val(at("rc")), 65n);
});

test("compiler strings: recursion walks a string by slices — length and a char count", () => {
  const src = [
    "sumRow : s ? ((s ' 0) & (s ' 0) + (sumRow (s ' 1~))) | 0",
    "tot : sumRow [1 2 3]",
    "len : s ? ((s ' 0) & 1 + (len (s ' 1~))) | 0",
    "cntA : s ? ((s ' 0) & (((s ' 0) = \\a & 1) | 0) + (cntA (s ' 1~))) | 0",
    "n1 : len `hello`",
    "n2 : cntA `banana`",
    "n3 : len ``", // an empty string is !_ here, as an empty row is
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  const at = (n: string) => (exports[n] as Exported)();
  assert.equal(val(at("tot")), 6n);
  assert.equal(val(at("n1")), 5n);
  assert.equal(val(at("n2")), 3n);
  assert.equal(val(at("n3")), undefined);
});

test("compiler header: a multi-mouth self-call compiles with the .st header", async () => {
  const { deriveHeader } = await import("../src/types.js");
  const src = ["gcd: a b ? (b = 0) & a | gcd b (a % b)", "r: gcd 12 18"].join("\n");
  // Without the header the self-call stays a row, and a
  // sequence as an operand is outside the slice.
  const plain = compileProgram(src);
  assert.ok(plain.skipped.some((s) => s.name === "gcd"));
  const { header } = deriveHeader(src);
  const result = compileProgram(src, header);
  assert.deepEqual(result.skipped, []);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(result.wasm), {});
  const exports = instance.exports as Record<string, Exported | undefined>;
  assert.equal(val((exports["r"] as Exported)()), 6n);
  // The value stage read with the same header agrees; read
  // without it, the call is a partial application there too.
  const values = evaluateProgram(src, { header }).values;
  assert.equal(printValue(values[values.length - 1]?.value as never), "6");
});

test("compiler header: a call above its definition compiles with the header", async () => {
  const { deriveHeader } = await import("../src/types.js");
  const src = ["r: add2 3 4", "add2: a b ? a + b"].join("\n");
  const { header } = deriveHeader(src);
  const result = compileProgram(src, header);
  assert.deepEqual(result.skipped, []);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(result.wasm), {});
  const exports = instance.exports as Record<string, Exported | undefined>;
  assert.equal(val((exports["r"] as Exported)()), 7n);
});

/** Compile with a .st header, instantiate, and let the
 *  caller hand the inputs in through the exported
 *  memory before any export is called. */
function runWasmInputs(
  source: string,
  stText: string,
  fill: (
    mem: DataView,
    inputs: readonly { name: string; cell: number; kind: string }[],
  ) => void,
): { exports: Record<string, Exported | undefined>; result: ReturnType<typeof compileProgram> } {
  const result = compileProgram(source, headerFromTypeFile(stText));
  const instance = new WebAssembly.Instance(new WebAssembly.Module(result.wasm), {});
  const memory = (instance.exports as { memory: { buffer: ArrayBuffer } }).memory;
  fill(new DataView(memory.buffer), result.inputs);
  return { exports: instance.exports as Record<string, Exported | undefined>, result };
}

const cellOf = (
  inputs: readonly { name: string; cell: number; kind: string }[],
  name: string,
): number => (inputs.find((i) => i.name === name) as { cell: number }).cell;

/** Lay a sequence record ([length, elements…], the
 *  heap's own layout) at an address in memory. */
function putSeq(mem: DataView, addr: number, values: readonly bigint[]): void {
  mem.setBigInt64(addr, BigInt(values.length), true);
  values.forEach((v, i) => mem.setBigInt64(addr + 8 * (i + 1), v, true));
}

test("compiler inputs: an Int input is handed in through its cell, and read at call time", async () => {
  const src = ["n : k + 1", "m : k * 2"].join("\n");
  const st = ["m : A", "n : A", "inputs", "k : Int"].join("\n");
  let kCell = 0;
  const { exports, result } = runWasmInputs(src, st, (mem, inputs) => {
    kCell = cellOf(inputs, "k");
    mem.setBigInt64(kCell, 21n, true);
  });
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(
    result.inputs.map((i) => [i.name, i.kind]),
    [["k", "int"]],
  );
  assert.equal(val((exports["n"] as Exported)()), 22n);
  assert.equal(val((exports["m"] as Exported)()), 42n);
  // The value is read when the export is called, not
  // baked in at compile time: hand in another and the
  // answers move.
  const instance2 = new WebAssembly.Instance(new WebAssembly.Module(result.wasm), {});
  const mem2 = new DataView((instance2.exports as { memory: { buffer: ArrayBuffer } }).memory.buffer);
  mem2.setBigInt64(kCell, 1n, true);
  assert.equal(val(((instance2.exports as Record<string, Exported>)["n"] as Exported)()), 2n);
});

test("compiler shared values: a definition standing on an input is shared; the input's own name stays live", async () => {
  // An input is handed in before the first call,
  // and a definition is evaluated where it stands:
  // n (standing on k) and m (standing on n) keep
  // the answers they first computed, even if the
  // host later writes another k into the cell. The
  // input's own name is no definition's prisoner —
  // a function body mentioning k reads the cell at
  // every call. A fresh instance reads afresh.
  const src = ["n : k + 1", "m : n + n", "f : x ? k + x"].join("\n");
  const st = ["f : A -> A", "m : A", "n : A", "inputs", "k : Int"].join("\n");
  let kCell = 0;
  let view: DataView | undefined;
  const { exports, result } = runWasmInputs(src, st, (mem, inputs) => {
    view = mem;
    kCell = cellOf(inputs, "k");
    mem.setBigInt64(kCell, 21n, true);
  });
  assert.deepEqual(result.skipped, []);
  assert.equal(val((exports["n"] as Exported)()), 22n);
  assert.equal(val((exports["m"] as Exported)()), 44n);
  assert.equal(val((exports["f"] as Exported)(0n)), 21n);
  (view as DataView).setBigInt64(kCell, 100n, true);
  assert.equal(val((exports["n"] as Exported)()), 22n);
  assert.equal(val((exports["m"] as Exported)()), 44n);
  assert.equal(val((exports["f"] as Exported)(0n)), 100n);
  const instance2 = new WebAssembly.Instance(new WebAssembly.Module(result.wasm), {});
  const mem2 = new DataView((instance2.exports as { memory: { buffer: ArrayBuffer } }).memory.buffer);
  mem2.setBigInt64(kCell, 1n, true);
  assert.equal(val(((instance2.exports as Record<string, Exported>)["n"] as Exported)()), 2n);
});

test("compiler inputs: a Char input, and a sequence of chars handed in as a record", async () => {
  const src = [
    "up : ch + 1", // a char handed in, shifted: a char
    "c0 : src ' 0",
    "last : src ' -1",
    "past : src ' 3", // outside the handed-in text: !_
    "sum : [+] src", // a fold over the handed-in codes
    "whole : src", // the input itself, as a definition
    "w1 : whole ' 1", // ... and read back through it
  ].join("\n");
  const st = [
    "c0 : A",
    "last : A",
    "past : A",
    "sum : A",
    "up : A",
    "w1 : A",
    "whole : A",
    "inputs",
    "ch : Char",
    "src : [Char ~Char]",
  ].join("\n");
  const recAddr = 40960;
  const { exports, result } = runWasmInputs(src, st, (mem, inputs) => {
    mem.setBigInt64(cellOf(inputs, "ch"), 97n, true);
    putSeq(mem, recAddr, [..."Hi!"].map((c) => BigInt(c.codePointAt(0) as number)));
    mem.setBigInt64(cellOf(inputs, "src"), BigInt(recAddr), true);
  });
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(
    result.inputs.map((i) => [i.name, i.kind]),
    [
      ["ch", "char"],
      ["src", "seq-char"],
    ],
  );
  const at = (n: string) => (exports[n] as Exported)();
  assert.equal(val(at("up")), 98n);
  assert.equal(val(at("c0")), 72n);
  assert.equal(val(at("last")), 33n);
  assert.equal(val(at("past")), undefined);
  assert.equal(val(at("sum")), 210n);
  // The definition holding the input reads back with
  // the same codes (its boundary snapshot included).
  assert.equal(val(at("w1")), 105n);
});

test("compiler inputs: a sequence of Ints, forwarded through a function", async () => {
  const src = [
    "first:",
    "\t\tt",
    "\t? t ' 0",
    "f : first nums",
    "t : [+] nums",
  ].join("\n");
  const st = [
    "f : A",
    "first : A -> A",
    "t : A",
    "inputs",
    "nums : [Int ~Int]",
  ].join("\n");
  const recAddr = 40960;
  const { exports, result } = runWasmInputs(src, st, (mem, inputs) => {
    putSeq(mem, recAddr, [10n, 20n, 30n]);
    mem.setBigInt64(cellOf(inputs, "nums"), BigInt(recAddr), true);
  });
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(
    result.inputs.map((i) => [i.name, i.kind]),
    [["nums", "seq-int"]],
  );
  assert.equal(val((exports["f"] as Exported)()), 10n);
  assert.equal(val((exports["t"] as Exported)()), 60n);
});

test("compiler inputs: what the header leaves open is not handed in, and a definition wins over an input", async () => {
  // An input whose stated type is A states no shape a
  // host can hand in: the definition standing on it is
  // skipped, as before this piece.
  const open = compileProgram("n : k + 1", headerFromTypeFile("inputs\nk : A"));
  assert.deepEqual(open.inputs, []);
  assert.deepEqual(
    open.skipped.map((s) => s.name),
    ["n"],
  );
  // A name the file defines is a definition even when
  // the header also lists it as an input.
  const defined = compileProgram(
    ["k : 5", "n : k + 1"].join("\n"),
    headerFromTypeFile(["k : Int", "n : A", "inputs", "k : Int"].join("\n")),
  );
  assert.deepEqual(defined.inputs, []);
  assert.deepEqual(defined.skipped, []);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(defined.wasm), {});
  assert.equal(val(((instance.exports as Record<string, Exported>)["n"] as Exported)()), 6n);
  // An input the program never stands on is not
  // reported (and gets no cell).
  const unused = compileProgram(
    "n : 1",
    headerFromTypeFile(["n : A", "inputs", "k : Int"].join("\n")),
  );
  assert.deepEqual(unused.inputs, []);
});

test("compiler seats: a mixed header compiles — bracket seats among names", () => {
  const src = [
    "tw : d [~s] ?",
    "\td + (s ' 0)",
    "r1 : tw 10 [7 8 9]",
    "tk : [c ~rest] k ?",
    "\tc + k + (rest ' 0)",
    "r2 : tk [5 6 7] 100", // the bracket seat takes the vessel whole
    "pick : [~ts] i [~ls] ?",
    "\t(ts ' 1) + (ls ' 0) + i",
    "pk : pick [10 20 30] 5 [7 8]",
    "hold : $tw",
    "fr : @hold [10 [7 8 9]]", // a seats function forced through a vessel
  ].join("\n");
  const { exports, result } = runWasm(src);
  assert.deepEqual(result.skipped, []);
  assert.equal(val((exports["r1"] as Exported)()), 17n);
  assert.equal(val((exports["r2"] as Exported)()), 111n);
  assert.equal(val((exports["pk"] as Exported)()), 32n);
  assert.equal(val((exports["fr"] as Exported)()), 17n);
});

test("compiler seats: a self-call over a bracket seat folds with the .st header", async () => {
  const { deriveHeader } = await import("../src/types.js");
  const src = [
    "cd : n [~s] ?",
    "\tn = 0 : s ' 0",
    "\tcd (n - 1) (s ' 1~)",
    "r : cd 2 [10 20 30]",
  ].join("\n");
  const { header, text } = deriveHeader(src);
  // The bracket seat is one mouth of the arrow; the result
  // tail is measured from the shown call below (it answers
  // 30, an Int), where derivation alone leaves it open.
  // cd is a countdown on its first mouth and r applies it
  // with a literal 2, so the counts section records the
  // statically-determined count against r.
  assert.equal(text, ["cd : Int -> [Int ~Int] -> Int", "r  : Int", "sizes", "cd : 20", "r  : 9", "counts", "r  : 2"].join("\n"));
  const result = compileProgram(src, header);
  assert.deepEqual(result.skipped, []);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(result.wasm), {});
  const exports = instance.exports as Record<string, Exported | undefined>;
  assert.equal(val((exports["r"] as Exported)()), 30n);
});

test("compiler sequences: a bare row splices sequence items in, a bracket keeps them whole", () => {
  const src = [
    "a : [1 2]",
    "b : [3 4]",
    "r1 : a b", // the bare row splices both in: [1 2 3 4]
    "r1a : r1 ' 0",
    "r1b : r1 ' 3",
    "r1c : r1 ' 4", // past the end: !_
    "v : [a b]", // a vessel keeps its items whole: [[1 2] [3 4]]
    "v1 : v ' 0 ' 1",
    "v2 : v ' 2", // only two items: !_
    "r2 : (a b) [9]", // adjacent vessels concatenate: [[1 2] [3 4] 9]
    "r2a : r2 ' 2",
    "r2b : r2 ' 3", // three items: the vessels kept their elements
    "r3 : a [5 6]", // adjacent vessels concatenate: [1 2 5 6]
    "r3a : r3 ' 1",
    "r3b : r3 ' 3", // four items: the bracket flowed flat
    "r4 : 0 (a b) 7", // [0 [1 2] [3 4] 7]
    "r4a : r4 ' 3",
    "r4b : r4 ' 4",
    "push : [~acc] x ? acc [x]",
    "p1 : push [1 2] 9", // the appended element stays one: [1 2 9]
    "p1a : p1 ' 2",
    "cat : [~acc] [~x] ? acc x",
    "c1 : cat [1 2] [3 4]", // a row of two sequences splices flat: [1 2 3 4]
    "c1a : c1 ' 3",
    "c1b : c1 ' 4",
    "duo : n ? [n (n + 1)]",
    "pair : duo 5 duo 7", // call answers splice too: [5 6 7 8]
    "pairA : pair ' 0",
    "pairB : pair ' 3",
    "pairC : pair ' 4",
    "pr : [a, b]", // a product does not splice: [[1 2] [3 4]]
    "prA : pr ' 0 ' 1",
    "prB : pr ' 1 ' 0",
  ].join("\n");
  const { exports, result } = runWasm(src);
  assert.deepEqual(result.skipped, []);
  const at = (n: string) => val((exports[n] as Exported)());
  assert.equal(at("r1a"), 1n);
  assert.equal(at("r1b"), 4n);
  assert.equal(at("r1c"), undefined);
  assert.equal(at("v1"), 2n);
  assert.equal(at("v2"), undefined);
  assert.equal(at("r2a"), 9n);
  assert.equal(at("r2b"), undefined);
  assert.equal(at("r3a"), 2n);
  assert.equal(at("r3b"), 6n);
  assert.equal(at("r4a"), 7n);
  assert.equal(at("r4b"), undefined);
  assert.equal(at("p1a"), 9n);
  assert.equal(at("c1a"), 4n);
  assert.equal(at("c1b"), undefined);
  assert.equal(at("pairA"), 5n);
  assert.equal(at("pairB"), 8n);
  assert.equal(at("pairC"), undefined);
  assert.equal(at("prA"), 2n);
  assert.equal(at("prB"), 3n);
  // The value stage reads the same rows the same way.
  const values = evaluateProgram(src).values;
  const byName = (n: string) => {
    const line = values.find((v) => v.text.startsWith(`${n} :`) || v.text.startsWith(`${n}:`));
    return line?.value !== undefined ? printValue(line.value as never) : undefined;
  };
  assert.equal(byName("r1"), "1 2 3 4");
  assert.equal(byName("pair"), "5 6 7 8");
  assert.equal(byName("r3"), "1 2 5 6");
});

test("compiler tail calls: a default-row recursion runs a million deep in constant stack", () => {
  const src = [
    "down : n ?",
    "\tn = 0 : 0",
    "\tdown (n - 1)",
    "r1 : down 1000000",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["r1"] as Exported)()), 0n);
});

test("compiler tail calls: a branch arm calling a never-void cycle is a tail call too", () => {
  // hop2's branch arm calls skip2; the pair {hop2, skip2}
  // can never answer !_ (the default is a literal, and
  // every other answer is one of the pair's own calls),
  // and a taken arm's pair is verbatim in any case
  // (branch-void-no-fallthrough), so the call replaces
  // the frame.
  const src = [
    "hop2 : n ?",
    "\tn > 0 : skip2 n",
    "\t7",
    "skip2 : n ? hop2 (n - 1)",
    "r2 : hop2 1000000",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["r2"] as Exported)()), 7n);
});

test("compiler tail calls: a branch arm whose call answers !_ answers !_ (branch-void-no-fallthrough)", () => {
  // maybe answers !_ (a get outside its sequence), so
  // fall's taken arm answers !_ — never the default
  // 42 — as the value stage reads it. The arm's pair
  // is verbatim, so the call may still tail-call.
  const src = [
    "maybe : n ?",
    "\tn = 0 : [5] ' 9",
    "fall : n ?",
    "\tn > 0 : maybe 0",
    "\t42",
    "r3 : fall 1",
    "r4 : maybe 0",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["r3"] as Exported)()), undefined);
  assert.equal(val((exports["r4"] as Exported)()), undefined);
});

test("compiler shared values: a definition is computed once, however many references stand on it", () => {
  // Each definition doubles the one before: read
  // naively, a30's value costs 2^30 evaluations.
  // Shared, it costs thirty-one — the value stage's
  // reading, where a definition is evaluated where
  // it stands and the object is then simply there.
  const lines = ["a0 : 1"];
  for (let i = 1; i <= 30; i++) lines.push(`a${i} : a${i - 1} + a${i - 1}`);
  const { exports, skipped } = runWasm(lines.join("\n"));
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["a30"] as Exported)()), 1073741824n);
  assert.equal(val((exports["a30"] as Exported)()), 1073741824n);
  assert.equal(val((exports["a17"] as Exported)()), 131072n);
});

test("compiler shared values: a value first computed inside a call stands for later references", () => {
  // r's call computes v from inside use's body —
  // nested, not at a boundary — and the stored
  // record must still read back whole afterwards.
  const src = [
    "v : [10 20 30]",
    "use : x ? (v ' 0) + x",
    "r : use 5",
    "pick : v ' 1",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["r"] as Exported)()), 15n);
  assert.equal(val((exports["pick"] as Exported)()), 20n);
  assert.equal(val((exports["r"] as Exported)()), 15n);
});

test("compiler substituted values: a small scalar definition answers identically at every reference", () => {
  // k is small, scalar and acyclic, so a reference
  // emits its body where it stands instead of
  // calling through the shared cell. The answers
  // are the sharing answers, at every reference —
  // inside a function body, at a definition's own
  // line, and through the definition's export,
  // which still answers through its cell.
  const src = [
    "k : 6 * 7",
    "f : x ? x + k + k",
    "a : f 0",
    "b : k + k",
    "deep : f (f 1)",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["k"] as Exported)()), 42n);
  assert.equal(val((exports["a"] as Exported)()), 84n);
  assert.equal(val((exports["b"] as Exported)()), 84n);
  assert.equal(val((exports["deep"] as Exported)()), 169n);
  assert.equal(val((exports["f"] as Exported)(10n)), 94n);
});

test("compiler substituted values: a body mentioning a name the frame binds is not substituted there", () => {
  // k's body mentions g. Inside f, g is a
  // parameter: substituting k there would let the
  // inline body read the parameter where the
  // definition reads the global, so that reference
  // goes through the cell and k keeps its own
  // answer (11), while the parameter still reads
  // as itself.
  const src = [
    "g : 10",
    "k : g + 1",
    "f : g ? k + g",
    "r : f 100",
    "plain : k + g",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["r"] as Exported)()), 111n);
  assert.equal(val((exports["plain"] as Exported)()), 21n);
});

test("compiler substituted values: a record-valued definition is still shared — one address at every reference", () => {
  // A record has an address a program can observe,
  // so a sequence definition keeps its cell however
  // small it is: two references read the same
  // record, not two copies.
  const src = [
    "v : [10 20 30]",
    "a : v",
    "b : v",
    "pick : v ' 1",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  const va = (exports["a"] as Exported)();
  const vb = (exports["b"] as Exported)();
  assert.equal(va[1], 1);
  assert.equal(va[0], vb[0]); // the same record address
  assert.equal(val((exports["pick"] as Exported)()), 20n);
});

test("compiler substituted values: a definition that writes is never substituted — its writes happen at each reference", () => {
  // w bumps the word at cell on every evaluation.
  // It is small and scalar, but it writes, so it is
  // #-tainted and no reference substitutes it (or
  // shares it): its own line, a's evaluation and
  // b's evaluation write three times in all, and
  // the read-back counts them — as on the RISC-V
  // stage.
  const src = [
    "cell : 08x8000",
    "w : cell # ((cell ' 0) + 1)",
    "a : w",
    "b : w",
    "r : cell ' 0",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["w"] as Exported)()), 32768n);
  assert.equal(val((exports["a"] as Exported)()), 32768n);
  assert.equal(val((exports["b"] as Exported)()), 32768n);
  assert.equal(val((exports["r"] as Exported)()), 3n);
});

test("compiler substituted values: a cyclic pair of definitions is not substituted", () => {
  // a and b stand on each other: expanding either
  // would never end, so both keep the cell's path
  // and the program compiles exactly as it did
  // before substitution. (Calling a or b is the
  // program's own recursion; nothing here calls
  // them.)
  const src = ["a : b + 1", "b : a + 1", "ok : 7"].join("\n");
  const { exports, skipped, result } = runWasm(src);
  assert.deepEqual(result.compiled, ["a", "b", "ok"]);
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["ok"] as Exported)()), 7n);
});

test("compiler kinds: a sequence returned through a bare-call cycle needs no identity wrapper", () => {
  // go's only arm is a bare call; disp answers a
  // sequence on one arm and go's own answer on the
  // other. The provisional result kind is seeded from
  // the body's shape and propagated through the bare
  // calls, so the cycle derives as a sequence.
  const src = [
    "go : [~s] ? disp s",
    "disp : [~s] ?",
    "\t(s ' 0) = 0 : [9, 9]",
    "\tgo (s ' 1~)",
    "len2 : [~s] ? s ' 1",
    "r : len2 (go [0, 7])",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["r"] as Exported)()), 9n);
});

test("packages: an import spreads into the compiled module too", () => {
  const lib = "#inc: x? x + 1\nbase: 40\n#answer: base + 2\nsecret: 99\n";
  const main = "`lib.sn`@~\ndoubled: inc 41\n";
  const result = compileProgram(main, undefined, { imports: new Map([["lib.sn", lib]]) });
  assert.deepEqual(result.skipped, []);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(result.wasm), {});
  const exports = instance.exports as Record<string, Exported | undefined>;
  // The package's function, compiled here and callable.
  assert.equal(val(exports["inc"]?.(5n) as [bigint, number]), 6n);
  // A local definition standing on the imported one.
  assert.equal(val(exports["doubled"]?.() as [bigint, number]), 42n);
  // The unmarked, unneeded `secret` never crossed over.
  assert.equal(exports["secret"], undefined);
});

test("packages: a package reference is stopped at the reader — the pull and the hold skip", () => {
  const lib = "#foo: x? x + 1\nbase: 40\n#answer: base + 2\nsecret: 99\n";
  const imports = new Map([["Foo", lib]]);
  // For now a package is used by the @~ spread only.
  // `foo: foo @ Foo@` — the pull brings nothing in:
  // the definition stays a marked form outside the
  // slice, and the call standing on it skips with it.
  const pulled = compileProgram("foo: foo @ Foo@\nr: foo 41\n", undefined, { imports });
  assert.deepEqual(pulled.compiled, []);
  assert.deepEqual(pulled.skipped.map((s) => s.name), ["foo", "r"]);
  // The whole package in one identifier: no structure
  // is built, the hold and the field read standing on
  // it skip, and the rest of the file still compiles.
  const held = compileProgram("lib: Foo@\nr: lib ' answer\nok: 7\n", undefined, { imports });
  assert.deepEqual(held.compiled, ["ok"]);
  assert.deepEqual(held.skipped.map((s) => s.name), ["lib", "r"]);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(held.wasm), {});
  const exports = instance.exports as Record<string, Exported | undefined>;
  assert.equal(val(exports["ok"]?.() as [bigint, number]), 7n);
  assert.equal(exports["lib"], undefined);
});

test("compiler literals: 0u is a char constant, 0r / 0b are UInt word constants", () => {
  const src = [
    "a : 0u3042", // the code point itself, as a word
    "b : 0r10",
    "c : 0b10",
    "d : -0r1", // the ring negation: the all-ones word
    "e : -0u61", // a negated char literal is the Int -97
    "u : 0rFFFFFFFFFFFFFFFF",
    "w : u + 0r1", // a memoized UInt def, wrapping through its cell
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val(exports["a"]!()), 12354n);
  assert.equal(val(exports["b"]!()), 16n);
  assert.equal(val(exports["c"]!()), 2n);
  assert.equal(val(exports["d"]!()), -1n);
  assert.equal(val(exports["e"]!()), -97n);
  assert.equal(val(exports["w"]!()), 0n);
});

test("compiler: the question = over composites is outside the slice, by name; the char mix agrees (eq-scalar-seat)", () => {
  // The value stage answers `=` over composites with
  // `!_` (the scalar seat); the compiled slice has
  // never carried a composite as a comparison
  // operand, so those definitions are skipped with
  // their standing reasons rather than miscompiled —
  // a named refusal, never a silent identity answer.
  // An either/unknown operand that stands as a record
  // at run time answers `!_` in the slice itself
  // (the either-operands test below).
  const seq = compileProgram("a : [1 2]\nsame : a = a");
  assert.deepEqual(seq.compiled, ["a"]);
  assert.deepEqual(seq.skipped.map((s) => [s.name, s.reason]), [["same", "a sequence as an operand (a later piece)"]]);
  const struct = compileProgram("s :\n\tx : 1\nss : s = s");
  assert.deepEqual(struct.skipped.map((s) => [s.name, s.reason]), [["ss", "a structure as an operand (a later piece)"]]);
  const fnAddr = compileProgram("f : x ? x + 1\ndd : $f = $f");
  assert.deepEqual(fnAddr.skipped.map((s) => [s.name, s.reason]), [["dd", "a function as an operand (a later piece)"]]);
  // The char mix is in the slice, and its answers
  // agree with the value stage: by the char's code.
  const src = ["a : \\a = 97", "b : \\a = 98", "c : 97 = \\a", "d : \\a = 0r61", "e : \\a = 0r62"].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val(exports["a"]!()), 97n);
  assert.equal(val(exports["b"]!()), undefined);
  assert.equal(val(exports["c"]!()), 97n);
  assert.equal(val(exports["d"]!()), 97n);
  assert.equal(val(exports["e"]!()), undefined);
});

test("compiler: != over composites is outside the slice, by name; the char mix agrees (eq-scalar-seat)", () => {
  // The value stage answers `!=` over composites with
  // `!_` (the scalar seat, negated); the compiled
  // slice has never carried a composite as a
  // comparison operand, so those definitions are
  // skipped with their standing reasons rather than
  // miscompiled — the same posture as for `=`.
  const seq = compileProgram("a : [1 2]\nb : [1 2]\nw : a != b");
  assert.deepEqual(seq.compiled, ["a", "b"]);
  assert.deepEqual(seq.skipped.map((s) => [s.name, s.reason]), [["w", "a sequence as an operand (a later piece)"]]);
  const struct = compileProgram("s :\n\tx : 1\nw : s != s");
  assert.deepEqual(struct.skipped.map((s) => [s.name, s.reason]), [["w", "a structure as an operand (a later piece)"]]);
  const fnAddr = compileProgram("f : x ? x + 1\nw : $f != $f");
  assert.deepEqual(fnAddr.skipped.map((s) => [s.name, s.reason]), [["w", "a function as an operand (a later piece)"]]);
  // The char mix is in the slice, and its answers
  // agree with the value stage: the negation of the
  // by-code reading.
  const src = ["a : \\a != 97", "b : \\a != 98", "c : 97 != \\a", "d : \\a != 0r61", "e : \\a != 0r62"].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val(exports["a"]!()), undefined);
  assert.equal(val(exports["b"]!()), 97n);
  assert.equal(val(exports["c"]!()), undefined);
  assert.equal(val(exports["d"]!()), undefined);
  assert.equal(val(exports["e"]!()), 97n);
});

test("compiler: the unit form answers the subject, as the value stage does (2026-12-06)", () => {
  // A literal 0 or 1 beside a subject expression: the
  // compiled comparison's witness is the subject, the
  // same reading the value stage gives.
  const src = [
    "x : 5",
    "a : 0 < x",
    "b : 1 <= x",
    "y : 0 - 3",
    "c : 0 > y",
    "z : 7",
    "d : 5 < z", // a non-unit bound keeps the left witness
    "e : 0 < 5", // a unit beside a bare literal keeps the left
    "u : 0r10",
    "g : 0 < u", // a UInt subject answers its word
    "h : 0r0 < x", // a word spelling is not the unit: the left stands
    "i : (0 < x) + 1", // the witness flows into arithmetic
    "j : (0 < y) + 1", // the failed side stays !_ and feeds 1
    "m : 2",
    "k : 0 < m < 3", // a chain still answers the middle
    "n : 1 < x", // not a unit form: the unit 1 pairs only with <= / >=
    "o : 1 > x", // likewise — it does not hold, so !_
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val(exports["a"]!()), 5n);
  assert.equal(val(exports["b"]!()), 5n);
  assert.equal(val(exports["c"]!()), -3n);
  assert.equal(val(exports["d"]!()), 5n);
  assert.equal(val(exports["e"]!()), 0n);
  assert.equal(val(exports["g"]!()), 16n);
  assert.equal(val(exports["h"]!()), 0n);
  assert.equal(val(exports["i"]!()), 6n);
  assert.equal(val(exports["j"]!()), 1n);
  assert.equal(val(exports["k"]!()), 2n);
  assert.equal(val(exports["n"]!()), 1n);
  assert.equal(val(exports["o"]!()), undefined);
  // The Float spellings stand outside this slice, by
  // name — the same skip the stage gives any float
  // literal.
  const fl = compileProgram("x : 5\nw : 0.0 < x");
  assert.deepEqual(fl.skipped.map((s) => [s.name, s.reason]), [["w", "not an Int literal"]]);
  // A char subject: this slice reads a char beside an
  // Int by its code (the value stage leaves the mix
  // unread), and the unit form follows where the
  // comparison is read — the subject answers.
  const ch = runWasm("c : \\b\nw : 0 < c");
  assert.deepEqual(ch.skipped, []);
  assert.equal(val(ch.exports["w"]!()), 98n);
});

test("compiler: a point-free unit form is outside the slice, by name (2026-12-06)", () => {
  // The value stage's point-free core answers its
  // subject under the unit mark now; this slice has
  // never carried a one-sided point-free form at all
  // (arithmetic ones included), so those definitions
  // are skipped with their standing reason rather
  // than miscompiled — the same posture as for the
  // composite comparisons above. Bare folds are in
  // the slice and stay.
  const def = compileProgram("p : [0 <]\nw : p 5");
  assert.deepEqual(def.compiled, []);
  assert.deepEqual(def.skipped.map((s) => [s.name, s.reason]), [
    ["p", "a form outside the slice"],
    ["w", "a name outside the compiled slice"],
  ]);
  const inline = compileProgram("w : [0 <] 5");
  assert.deepEqual(inline.skipped.map((s) => [s.name, s.reason]), [["w", "a form outside the slice"]]);
  const fold = compileProgram("w : [<] [3 1 2]");
  assert.deepEqual(fold.skipped, []);
  assert.deepEqual(fold.compiled, ["w"]);
});

test("compiler UInt: arithmetic wraps, division and comparison are unsigned", () => {
  const src = [
    "w : 0rFFFFFFFFFFFFFFFF + 0r1",
    "s : 0r0 - 0r1",
    "d : 0rFFFFFFFFFFFFFFFF / 0r2", // unsigned: 2^63 - 1 (signed would be 0)
    "m : 0rFFFFFFFFFFFFFFFF % 0r10",
    "g : 0rFFFFFFFFFFFFFFFF > 0r1", // unsigned holds; the witness is the left word
    "l : 0r1 > 0rFFFFFFFFFFFFFFFF", // unsigned fails -> !_
    "q : 0r10 = 16", // = reads a UInt and an Int numerically
    "f : u ? u + 0r1",
    "r : f 0rFFFFFFFFFFFFFFFF", // a UInt at an Int seat is the word itself
    "sf : [+] [0r10 0r20]", // a fold over UInts stays on the integer unit
    "sm : [<] [0rFFFFFFFFFFFFFFFF 0r1]", // the unsigned minimum
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val(exports["w"]!()), 0n);
  assert.equal(val(exports["s"]!()), -1n);
  assert.equal(val(exports["d"]!()), 9223372036854775807n);
  assert.equal(val(exports["m"]!()), 15n);
  assert.equal(val(exports["g"]!()), -1n);
  assert.equal(val(exports["l"]!()), undefined);
  assert.equal(val(exports["q"]!()), 16n);
  assert.equal(val(exports["r"]!()), 0n);
  assert.equal(val(exports["sf"]!()), 48n);
  assert.equal(val(exports["sm"]!()), 1n);
});

test("compiler chars: 0u constants take part in char arithmetic and ==", () => {
  const src = [
    "p : 0u3042 + 1", // the next code point
    "d : 0u3042 - 0u3041", // the Int distance
    "e : 0u61 == \\a", // the same char, either spelling
    "o : 0u10FFFF + 1", // past the last code point -> !_
    "y : (3 < 2)",
    "n : y != 0r5", // the surviving-side law hands the UInt through
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val(exports["p"]!()), 12355n);
  assert.equal(val(exports["d"]!()), 1n);
  assert.equal(val(exports["e"]!()), 97n);
  assert.equal(val(exports["o"]!()), undefined);
  assert.equal(val(exports["n"]!()), 5n);
});

test("compiler pins: UInt chains, plain-number shifts, and unstandable 0u codes stay outside the slice", () => {
  // A comparison chain over a UInt is a later piece
  // (the chain machinery is signed today), a shift over
  // plain numbers is outside both compiled stages (only
  // the address domain shifts), and a 0u code point no
  // char can stand for is refused like the value stage
  // refuses it. Each is skipped with its reason, never
  // miscompiled.
  const chain = compileProgram("x : 1 < 0r2 < 3");
  assert.deepEqual(chain.compiled, []);
  assert.match(chain.skipped[0]?.reason ?? "", /comparison chain over a UInt/u);
  const shift = compileProgram("x : 0r1 << 3");
  assert.deepEqual(shift.compiled, []);
  assert.match(shift.skipped[0]?.reason ?? "", /outside the slice/u);
  const bad = compileProgram("x : 0u110000");
  assert.deepEqual(bad.compiled, []);
  assert.match(bad.skipped[0]?.reason ?? "", /no char can stand for/u);
});

test("compiler: a literal !_ compiles as the void pair, exactly as a produced !_ does", () => {
  // The literal calls the prescribed value
  // (2026-12-06): in the compiled stage it is the
  // void pair itself, and every answer agrees with
  // the same program written with a produced !_.
  const programs: readonly (readonly [string, readonly string[]])[] = [
    ["x : V\ny : x + 3\nz : V * 9\nw : 0 - V", ["x", "y", "z", "w"]],
    ["a : V != 3\nb : 3 != V", ["a", "b"]],
    ["h :\n\t\tx : 10\n\t\ty : 1\n\t? x + y\nd : h V\ne : h 5 V", ["d", "e"]],
    ["f : n ?\n\tV : 1\n\t2\nr : f 9", ["r"]],
    ["w : 0x10000000 # V", ["w"]],
  ];
  const answers = (tpl: string, names: readonly string[], fill: string): string[] => {
    const { exports, skipped } = runWasm(tpl.replaceAll("V", fill));
    assert.deepEqual(skipped, [], `${fill} in ${tpl}`);
    return names.map((n) => {
      const r = (exports[n] as Exported)();
      return r[1] === 1 ? String(r[0]) : "!_";
    });
  };
  for (const [tpl, names] of programs) {
    assert.deepEqual(answers(tpl, names, "!_"), answers(tpl, names, "(1 / 0)"), tpl);
  }
  // And the answers are the value stage's own.
  const src = "x : !_\ny : x + 3\nz : !_ * 9\nw : 0 - !_";
  assert.deepEqual(answers(src, ["x", "y", "z", "w"], "!_"), ["!_", "3", "9", "0"]);
});

test("compiler: the binding law — a !_ argument binds nothing (2026-12-06)", () => {
  // The designer's ruling (2026-12-05): a void
  // argument binds nothing; the present arguments
  // bind the mouths in order; the mouths still open
  // then decide — every one defaulted, the body
  // runs; some mouth without a default, the answer
  // is the function itself with the present
  // arguments bound. A held function is not data at
  // a definition's boundary: an Int-kind definition
  // holding one answers !_ there, and reads as
  // absent at an operand site. The void's origin —
  // a division by zero, a failed comparison, the
  // literal — changes nothing.
  const H = "h :\n\t\tx : 10\n\t\ty : 1\n\t? x + y\n";
  {
    // All mouths defaulted: every compression lands
    // on the defaults.
    const src = H + ["a : h (1 / 0)", "b : h 5 (2 < 1)", "c : h (2 < 1) 5", "d : h !_", "e : h 5 !_"].join("\n");
    const { exports, skipped } = runWasm(src);
    assert.deepEqual(skipped, []);
    assert.equal(val((exports["a"] as Exported)()), 11n);
    assert.equal(val((exports["b"] as Exported)()), 6n);
    // Compression, not padding: 5 binds x (not y).
    assert.equal(val((exports["c"] as Exported)()), 6n);
    assert.equal(val((exports["d"] as Exported)()), 11n);
    assert.equal(val((exports["e"] as Exported)()), 6n);
  }
  {
    // Mixed mouths (x plain, y defaulted): a void
    // first argument compresses, and the present one
    // binds the FIRST mouth; a void against both
    // mouths leaves the plain one open.
    const M = "m :\n\t\tx\n\t\ty : 1\n\t? x + y\n";
    const src = M + ["a : m (1 / 0) 5", "b : m 5 (1 / 0)", "c : m (1 / 0)"].join("\n");
    const { exports, skipped } = runWasm(src);
    assert.deepEqual(skipped, []);
    assert.equal(val((exports["a"] as Exported)()), 6n);
    assert.equal(val((exports["b"] as Exported)()), 6n);
    assert.equal(val((exports["c"] as Exported)()), undefined);
    // The mirror mix (x defaulted, y plain): nothing
    // compresses into a run — the plain mouth is
    // always the one left open.
    const M2 = "m2 :\n\t\tx : 10\n\t\ty\n\t? x + y\n";
    const src2 = M2 + ["bare : m2", "a : m2 (1 / 0)", "b : m2 5 (1 / 0)", "c : m2 (1 / 0) 5"].join("\n");
    const r2 = runWasm(src2);
    assert.deepEqual(r2.skipped, []);
    assert.equal(val((r2.exports["a"] as Exported)()), val((r2.exports["bare"] as Exported)()));
    assert.equal(val((r2.exports["b"] as Exported)()), undefined);
    assert.equal(val((r2.exports["c"] as Exported)()), undefined);
  }
  {
    // No defaults: the answer is the function
    // itself. Through the boundary it reads !_ for
    // an Int-kind definition, as absent at an
    // operand, and as the very delay a lift makes
    // when the definition is a closure.
    const src = [
      "g : y ? y + 1",
      "c : g (1 / 0)",
      "e : c + 1",
      "z : (g (1 / 0)) + 1",
      "v : $[g (1 / 0)]",
      "u : $g",
      "w : @v 5",
      "add : m n ? m + n",
      "p : add (1 / 0) 5",
      "q : add 5 (1 / 0)",
    ].join("\n");
    const { exports, skipped } = runWasm(src);
    assert.deepEqual(skipped, []);
    assert.equal(val((exports["c"] as Exported)()), undefined);
    assert.equal(val((exports["e"] as Exported)()), 1n);
    assert.equal(val((exports["z"] as Exported)()), 1n);
    // The lift of the application is the lift of g:
    // the same addressed static object.
    assert.equal(val((exports["v"] as Exported)()), val((exports["u"] as Exported)()));
    // And forcing it runs g.
    assert.equal(val((exports["w"] as Exported)()), 6n);
    assert.equal(val((exports["p"] as Exported)()), undefined);
    assert.equal(val((exports["q"] as Exported)()), undefined);
  }
  {
    // A branch condition that answers a function is
    // not taken: the condition reads as absent there.
    const src = ["g : x ? x + 1", "f : n ?", "\tg (1 / 0) : 10", "\t20", "a : f 0"].join("\n");
    const { exports, skipped } = runWasm(src);
    assert.deepEqual(skipped, []);
    assert.equal(val((exports["a"] as Exported)()), 20n);
  }
  {
    // A dynamic force compresses the same way: a
    // void added argument binds nothing, where the
    // old force answered !_ for the whole force.
    const src = ["f : x ? x + 1", "p : $f", "q : @p (1 / 0)", "r : @p 2"].join("\n");
    const { exports, skipped } = runWasm(src);
    assert.deepEqual(skipped, []);
    assert.equal(val((exports["q"] as Exported)()), undefined);
    assert.equal(val((exports["r"] as Exported)()), 3n);
  }
});

test("compiler: a vessel after a !_ argument spreads over the mouths; only a possible shift across seat kinds is skipped by name", () => {
  // The binding law's spread (R35 in the value
  // stage): a sequence argument spreads over the
  // name seats when it becomes the first PRESENT
  // argument with nothing bound yet — and a `!_`
  // argument before it binds nothing, so a vessel
  // written after certainly-`!_` arguments is in
  // that same place. (An earlier reading of this
  // shape as a "seat shift" was wrong: the vessel
  // never lands whole on a seat at all.) The seat
  // checks judge each argument at the seat it lands
  // on, and the wrap at emission follows the same
  // landing seat.
  const seqOf = (
    exports: Record<string, unknown>,
    name: string,
  ): bigint[] => {
    const r = (exports[name] as Exported)();
    assert.equal(r[1], 1);
    const memory = (exports as { memory: { buffer: ArrayBuffer } }).memory;
    const dv = new DataView(memory.buffer);
    const addr = Number(r[0]);
    const len = Number(dv.getBigInt64(addr, true));
    const out: bigint[] = [];
    for (let i = 0; i < len; i++) out.push(dv.getBigInt64(addr + 8 + 8 * i, true));
    return out;
  };
  {
    // The over-application shape: the `!_` compresses
    // out, [1 2] spreads (a = 1, b = 2, the body
    // answers 3), and the leftover written argument
    // 7 stacks behind the answer — the sequence
    // `3 7`, exactly the value stage's reading.
    const src = ["h : a b ? a + (b ' 0)", "d : h (1 / 0) [1 2] 7"].join("\n");
    const { exports, skipped } = runWasm(src);
    assert.deepEqual(skipped, []);
    assert.deepEqual(seqOf(exports as Record<string, unknown>, "d"), [3n, 7n]);
    const { values } = evaluateProgram("h : a b ? a + (b ' 0)\nh (1 / 0) [1 2] 7");
    const hv = values[values.length - 1]?.value;
    if (hv === undefined) throw new Error("no value-stage answer");
    assert.equal(printValue(hv), "3 7");
  }
  {
    // The smaller shape, against a sequence seat and
    // against plain number seats alike.
    for (const body of ["x + (y ' 0)", "x + y"]) {
      const src = [`f : x y ? ${body}`, "d : f (1 / 0) [1 2]"].join("\n");
      const { exports, skipped } = runWasm(src);
      assert.deepEqual(skipped, [], body);
      assert.equal(val((exports["d"] as Exported)()), 3n, body);
    }
    // A spread that leaves a mouth open answers the
    // function itself: held by an Int-kind definition
    // it reads as !_ at the boundary, and as absent
    // at an operand site.
    const src = ["f : x y z ? x + y + z", "d : f (1 / 0) [1 2]", "e : d + 1"].join("\n");
    const { exports, skipped } = runWasm(src);
    assert.deepEqual(skipped, []);
    assert.equal(val((exports["d"] as Exported)()), undefined);
    assert.equal(val((exports["e"] as Exported)()), 1n);
    // A spread past the arity is refused with the
    // plain path's own refusal (`f [1 2 3]` alike):
    // over-application out of a spread is outside
    // the compiled slice on both paths.
    for (const call of ["f (1 / 0) [1 2 3]", "f [1 2 3]"]) {
      const over = compileProgram(["f : x y ? x + y", `d : ${call}`].join("\n"));
      assert.ok(!over.compiled.includes("d"), call);
      assert.match(over.skipped.find((s) => s.name === "d")?.reason ?? "", /more arguments than the function takes/, call);
    }
  }
  {
    // The shift refusal itself, on a case that
    // genuinely triggers it: v may be `!_` (the get
    // can miss), so the scalar 9 MAY land on a's
    // sequence seat — unwrapped, since its landing
    // seat when v is present is a number seat — and
    // the shifted call still stands (b's default
    // completes it), so the body would read 9 as a
    // record. Skipped by name. (The value stage
    // answers 14: v is `!_` on this run, 9 binds a,
    // b's default fills.)
    const F = "f :\n\t\ta\n\t\tb : 5\n\t? (a ' 0) + b\n";
    const src = "s : [7]\nv : s ' 5\n" + F + "d : f v 9";
    const { result } = runWasm(src);
    assert.ok(!result.compiled.includes("d"));
    assert.match(result.skipped.find((s) => s.name === "d")?.reason ?? "", /shift across seat kinds/);
    const { values } = evaluateProgram("s : [7]\nv : s ' 5\n" + F + "f v 9");
    const vv = values[values.length - 1]?.value;
    if (vv === undefined) throw new Error("no value-stage answer");
    assert.equal(printValue(vv), "14");
    // The certainly-`!_` first argument is not a
    // possible shift: 9 lands on a's seat on every
    // run, the wrap follows it there, and the call
    // runs — 9 as a one-element sequence, b filled
    // by its default.
    const det = runWasm(F + "d : f (1 / 0) 9");
    assert.deepEqual(det.skipped, []);
    assert.equal(val((det.exports["d"] as Exported)()), 14n);
    // And where the shifted call cannot stand (b
    // has no default), no refusal: the answer is the
    // partial application, read as !_ at the
    // boundary.
    const G = "g :\n\t\ta\n\t\tb\n\t? (a ' 0) + b\n";
    const part = runWasm("s : [7]\nv : s ' 5\n" + G + "d : g v 9");
    assert.deepEqual(part.skipped, []);
    assert.equal(val((part.exports["d"] as Exported)()), undefined);
  }
});

test("compiler: a literal !_ under a derived header agrees too", () => {
  const src = "x : !_\ny : x + 3\nz : !_ * 9";
  const { header } = deriveHeader(src);
  const result = compileProgram(src, header);
  assert.deepEqual(result.skipped, []);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(result.wasm), {});
  const exports = instance.exports as Record<string, Exported | undefined>;
  const read = (n: string): string => {
    const r = (exports[n] as Exported)();
    return r[1] === 1 ? String(r[0]) : "!_";
  };
  assert.deepEqual([read("x"), read("y"), read("z")], ["!_", "3", "9"]);
});

test("bracket law: a scalar at a bracket opening reads as the length-1 vessel of itself", () => {
  // The designer's ruling (2026-12-09): 「括りの口でリストを
  // 受けるつもりがスカラーを受けたら、スカラーは長さ1のリスト
  // として受ける。」 Inside the opening, the first seat binds
  // the scalar itself and the rest bind !_ — the element is
  // never read as an address. The openings below are fed by
  // rows whose element kinds the checker can prove (uniform
  // rows, and rows of mixed scalars: a char or a word beside
  // a number is still never a sequence).
  const src = [
    "pos : [[x y] w] ? x",
    "posy : [[x y] w] ? y",
    "spr : [[~x] w] ? x",
    "rst : [[a ~b] w] ? a",
    "rstb : [[a ~b] w] ? b",
    "deep : [[[x] w] z] ? x",
    "r1 : pos [7 99]",
    "r2 : posy [7 99]",
    "r3 : (spr [7 99]) ' 0", // the spread seat binds the [7] vessel (copy invariant); its field is the scalar
    "r4 : rst [7 99]",
    "r5 : rstb [7 99]",
    "r6 : deep [[7 8] [9 10]]",
    "r7 : pos [\\a 99]",
    "r8 : pos [0r7 99]",
    "r9 : pos [0 5]", // the bundle's terminator shape: a scalar 0 under a bracket
    "r10 : (spr [0 5]) ' 0",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  const v = (n: string) => val((exports[n] as Exported)());
  assert.equal(v("r1"), 7n);
  assert.equal(v("r2"), undefined);
  assert.equal(v("r3"), 7n);
  assert.equal(v("r4"), 7n);
  assert.equal(v("r5"), undefined);
  assert.equal(v("r6"), 7n);
  assert.equal(v("r7"), 97n);
  assert.equal(v("r8"), 7n);
  assert.equal(v("r9"), 0n);
  assert.equal(v("r10"), 0n);
});

test("bracket law: a char or a uint at a pattern mouth is wrapped like an int", () => {
  const src = [
    "fa : [a b] ? a",
    "fb : [a b] ? b",
    "c1 : fa \\a",
    "c2 : fb \\a",
    "u1 : fa 0r7",
    "u2 : fb 0r7",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  const v = (n: string) => val((exports[n] as Exported)());
  assert.equal(v("c1"), 97n);
  assert.equal(v("c2"), undefined);
  assert.equal(v("u1"), 7n);
  assert.equal(v("u2"), undefined);
});

test("bracket law: a nested rest of one over sequence elements binds the element itself", () => {
  const src = [
    "f : [[a ~b] w] ? b",
    "b0 : (f [[[7 8] [9 10]] [[1 2] [3 4]]]) ' 0",
    "b1 : (f [[[7 8] [9 10]] [[1 2] [3 4]]]) ' 1",
    "b2 : (f [[[7 8] [9 10]] [[1 2] [3 4]]]) ' 2",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  const v = (n: string) => val((exports[n] as Exported)());
  assert.equal(v("b0"), 9n);
  assert.equal(v("b1"), 10n);
  assert.equal(v("b2"), undefined);
});

test("bracket law: the whole-pattern spread copy is the design and stays", () => {
  // The other half of the designer's ruling (2026-12-09):
  // a function's own [~a] mouth is a seat that demands a
  // list, so over a scalar the compiled stage binds the
  // one-element vessel (an address) where the value stage
  // binds the element itself. Bundle sources are written
  // against the vessel. This divergence is deliberate —
  // the test names it so it is never "fixed" by accident.
  const src = [
    "f : [~a] ? a ' 0",
    "g : [~a] ? a ' 1",
    "r1 : f 7",
    "r2 : g 7",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  const v = (n: string) => val((exports[n] as Exported)());
  assert.equal(v("r1"), 7n); // the vessel's only element
  assert.equal(v("r2"), undefined); // and it has no second
});

test("recursion copy rule: one copy before the recursion, overwritten inside", () => {
  // The designer's ruling (2026-12-10): 「再帰前に
  // deep-copyを一つだけ取る。それを連続で上書きする。」
  // A directly self-recursive definition's bracket-seat
  // vessel is deep-copied once at the outermost entry;
  // at self-call sites the vessel is handed over as the
  // recursion's private workspace. These cells pin the
  // value stage's identity / == verdicts for the shapes
  // (the oracle cells live in probes/rec-copy): the
  // workspace never collapses into an outside vessel,
  // its elements stay the very elements, and a shape
  // whose mid-turn state escapes keeps its copies.
  const seqAt = (exports: Record<string, unknown>, addr: bigint): bigint[] => {
    const memory = (exports as { memory: { buffer: ArrayBuffer } }).memory;
    const dv = new DataView(memory.buffer);
    const a = Number(addr);
    const len = Number(dv.getBigInt64(a, true));
    const out: bigint[] = [];
    for (let i = 0; i < len; i++) out.push(dv.getBigInt64(a + 8 + 8 * i, true));
    return out;
  };
  const seqOf = (exports: Record<string, unknown>, name: string): bigint[] => {
    const r = (exports[name] as Exported)();
    assert.equal(r[1], 1, name);
    return seqAt(exports, r[0]);
  };
  const present = (exports: Record<string, unknown>, name: string): boolean =>
    val((exports[name] as Exported)()) !== undefined;
  // A record read recursively, guided by a shape
  // template (0 marks a leaf word, a nested array a
  // sub-record).
  const readAs = (exports: Record<string, unknown>, addr: bigint, shape: readonly unknown[]): unknown[] => {
    const words = seqAt(exports, addr);
    return shape.map((s, i) => (Array.isArray(s) ? readAs(exports, words[i] as bigint, s) : words[i]));
  };
  const deepOf = (exports: Record<string, unknown>, name: string, shape: readonly unknown[]): unknown => {
    const r = (exports[name] as Exported)();
    assert.equal(r[1], 1, name);
    return readAs(exports, r[0], shape);
  };
  {
    // R1: a tail walker whose final answer is the
    // workspace binding itself. The answer is no
    // outside vessel (identity fails), the caller's
    // vessel is untouched, and the answer's elements
    // are the input's very elements.
    const src = [
      "tk : [~t] ?",
      "\t(t ' 2) : tk (t ' 1~)",
      "\tt",
      "l1 : [10 20 30]",
      "r1 : tk l1",
      "p1 : [=] [r1 l1]",
      "e1 : [[1 9] [2 9] [3 9]]",
      "r2 : tk e1",
      "p2 : [=] [(r2 ' 0) (e1 ' 1)]",
      "p3 : [=] [r2 e1]",
    ].join("\n");
    const { exports, skipped } = runWasm(src);
    assert.deepEqual(skipped, []);
    const ex = exports as Record<string, unknown>;
    assert.deepEqual(seqOf(ex, "r1"), [20n, 30n]);
    assert.deepEqual(seqOf(ex, "l1"), [10n, 20n, 30n]);
    assert.equal(present(ex, "p1"), false);
    assert.equal(present(ex, "p2"), true);
    assert.equal(present(ex, "p3"), false);
  }
  {
    // R2: the helper-mediated handover (the dropC
    // shape): the self-call's workspace argument is a
    // helper call whose answer is the helper's own
    // workspace. The verdicts match R1's.
    const src = [
      "dp : [~t] n ?",
      "\t((t ' 2) & (n > 0)) : dp (t ' 1~) (n - 1)",
      "\tt",
      "wk : [~t] ?",
      "\t(t ' 2) : wk (dp t 1)",
      "\tt",
      "l1 : [10 20 30]",
      "r1 : wk l1",
      "p1 : [=] [r1 l1]",
      "e1 : [[1 9] [2 9] [3 9]]",
      "r2 : wk e1",
      "p2 : [=] [(r2 ' 0) (e1 ' 1)]",
    ].join("\n");
    const { exports, skipped } = runWasm(src);
    assert.deepEqual(skipped, []);
    const ex = exports as Record<string, unknown>;
    assert.deepEqual(seqOf(ex, "r1"), [20n, 30n]);
    assert.equal(present(ex, "p1"), false);
    assert.equal(present(ex, "p2"), true);
  }
  {
    // R3: the two-mouth rebuild walker (the revJoin
    // shape): the accumulator mouth receives a fresh
    // product each turn, the cell mouth a slice.
    const src = [
      "rj : [~t] [~a] ?",
      "\t(t ' 2) : rj (t ' 1~) [(t ' 0), a]",
      "\ta",
      "e1 : [[1 9] [2 9] [3 9] [4 9]]",
      "r4 : rj e1 [0]",
      "p4 : [=] [((r4 ' 1) ' 0) (e1 ' 0)]",
      "p5 : [=] [r4 e1]",
    ].join("\n");
    const { exports, skipped } = runWasm(src);
    assert.deepEqual(skipped, []);
    const ex = exports as Record<string, unknown>;
    // (The compiled stage stores a sequence factor of
    // a product as the vessel reference, where the
    // value stage's print splices it: the innermost
    // [0] stands as a sub-record here. That reading
    // predates the rule — the same shape reads the
    // same with the gate shut.)
    assert.deepEqual(deepOf(ex, "r4", [[0, 0], [[0, 0], [0]]]), [[2n, 9n], [[1n, 9n], [0n]]]);
    // p4 is the value stage's buried-element identity
    // (((r4 ' 1) ' 0) is e1's very [1 9]); the compiled
    // stage carries it since the projection-kind fix
    // (2026-12-15) — the get over the mixed vessel
    // reads the element word itself instead of
    // scalar-reading the record address.
    assert.equal(present(ex, "p4"), true);
    assert.equal(present(ex, "p5"), false);
  }
  {
    // R4: the escape cell — a mid-turn workspace state
    // is stored as an element of the answer beside the
    // recursion. This shape must keep copying: the two
    // bindings are distinct births, and neither is the
    // caller's vessel.
    const src = [
      "esc : [~t] ?",
      "\t(t ' 2) : [t, esc (t ' 1~)]",
      "\tt",
      "l1 : [10 20 30]",
      "r1 : esc l1",
      "p1 : [=] [(r1 ' 0) l1]",
      "p2 : [=] [(r1 ' 1) (r1 ' 0)]",
    ].join("\n");
    const { exports, skipped } = runWasm(src);
    assert.deepEqual(skipped, []);
    const ex = exports as Record<string, unknown>;
    const parts = seqOf(ex, "r1");
    assert.equal(parts.length, 2);
    assert.deepEqual(seqAt(ex, parts[0] as bigint), [10n, 20n, 30n]);
    assert.deepEqual(seqAt(ex, parts[1] as bigint), [20n, 30n]);
    assert.equal(present(ex, "p1"), false);
    assert.equal(present(ex, "p2"), false);
  }
  {
    // R5: the condition-3 cell — the self-call's
    // result and the current workspace side by side,
    // equal in contents, distinct in birth (the
    // self-call is non-tail, so it pays its copy
    // through the wrapper).
    const src = [
      "cp : [~t] n ?",
      "\t(n > 0) : [cp t (n - 1), t]",
      "\tt",
      "r1 : cp [7 7] 1",
      "p1 : [=] [(r1 ' 0) (r1 ' 1)]",
    ].join("\n");
    const { exports, skipped } = runWasm(src);
    assert.deepEqual(skipped, []);
    const ex = exports as Record<string, unknown>;
    const sides = seqOf(ex, "r1");
    assert.equal(sides.length, 2);
    assert.deepEqual(readAs(ex, sides[0] as bigint, [0, 0]), [7n, 7n]);
    assert.deepEqual(readAs(ex, sides[1] as bigint, [0, 0]), [7n, 7n]);
    assert.equal(present(ex, "p1"), false);
  }
  {
    // R7: the cross-mouth handover — the workspace is
    // passed to the OTHER mouth of the same definition
    // at the self-call. The receiving binding is that
    // mouth's own passage, not the workspace itself:
    // identity with the caller's vessel fails, deep
    // equality holds.
    const src = [
      "xm : [~t] [~a] ?",
      "\t(t ' 2) : xm (t ' 1~) t",
      "\ta",
      "l1 : [10 20 30]",
      "r1 : xm l1 [0]",
      "p1 : [=] [r1 l1]",
    ].join("\n");
    const { exports, skipped } = runWasm(src);
    assert.deepEqual(skipped, []);
    const ex = exports as Record<string, unknown>;
    assert.deepEqual(seqOf(ex, "r1"), [10n, 20n, 30n]);
    assert.equal(present(ex, "p1"), false);
  }
});

test("recursion shallow condition: private births hand over without copying", () => {
  // The designer's ruling (2026-12-10): 「再帰の時も、
  // 識別子が引数値に無いならshallow-copy出来る。」 At a
  // self-call whose workspace argument never mentions
  // the workspace binding, the copy may also be skipped
  // when the argument is a birth private to the
  // recursion: another mouth's whole-vessel spread
  // binding (born at this definition's entry passage),
  // or a value derived from one through a confined
  // helper or the one-item collapse.
  // These cells pin the value stage's identity / ==
  // verdicts (the oracle cells live in
  // probes/rec-shallow): the handed-over vessel never
  // collapses into an outside vessel, and the shapes
  // that must keep copying — a global vessel, an
  // element seat's binding, an unconfined helper —
  // keep their verdicts too.
  const seqAt = (exports: Record<string, unknown>, addr: bigint): bigint[] => {
    const memory = (exports as { memory: { buffer: ArrayBuffer } }).memory;
    const dv = new DataView(memory.buffer);
    const a = Number(addr);
    const len = Number(dv.getBigInt64(a, true));
    const out: bigint[] = [];
    for (let i = 0; i < len; i++) out.push(dv.getBigInt64(a + 8 + 8 * i, true));
    return out;
  };
  const seqOf = (exports: Record<string, unknown>, name: string): bigint[] => {
    const r = (exports[name] as Exported)();
    assert.equal(r[1], 1, name);
    return seqAt(exports, r[0]);
  };
  const present = (exports: Record<string, unknown>, name: string): boolean =>
    val((exports[name] as Exported)()) !== undefined;
  {
    // S2: the self-call's workspace argument is the
    // binding of the OTHER spread mouth. It was born
    // at this definition's entry passage, so handing
    // it over is unobservable: the answer is identical
    // to neither caller vessel, and its elements are
    // the input's very elements.
    const src = [
      "sw2 : [~t] [~a] n ?",
      "\t(n > 0) : sw2 a a (n - 1)",
      "\tt",
      "l1 : [10 20 30]",
      "l2 : [7 8 9]",
      "r1 : sw2 l1 l2 1",
      "p1 : [=] [r1 l2]",
      "p2 : [=] [r1 l1]",
      "e2 : [[7 9] [8 9]]",
      "r2 : sw2 [10 20 30] e2 1",
      "p3 : [=] [(r2 ' 0) (e2 ' 0)]",
    ].join("\n");
    const { exports, skipped } = runWasm(src);
    assert.deepEqual(skipped, []);
    const ex = exports as Record<string, unknown>;
    assert.deepEqual(seqOf(ex, "r1"), [7n, 8n, 9n]);
    assert.equal(present(ex, "p1"), false);
    assert.equal(present(ex, "p2"), false);
    assert.equal(present(ex, "p3"), true);
  }
  {
    // S4: the argument reaches the workspace through
    // a confined helper (hd answers its own spread
    // binding; the derivation fixpoint confines it).
    const src = [
      "hd : [~s] ? s",
      "sw4 : [~t] [~a] n ?",
      "\t(n > 0) : sw4 (hd a) a (n - 1)",
      "\tt",
      "l2 : [7 8 9]",
      "r1 : sw4 [10 20 30] l2 1",
      "p1 : [=] [r1 l2]",
    ].join("\n");
    const { exports, skipped } = runWasm(src);
    assert.deepEqual(skipped, []);
    const ex = exports as Record<string, unknown>;
    assert.deepEqual(seqOf(ex, "r1"), [7n, 8n, 9n]);
    assert.equal(present(ex, "p1"), false);
  }
  {
    // S8: the one-item bracket collapse of the
    // private binding hands over the same way.
    // (S7, a transmission of the binding, has no
    // compiled shape: a sequence as an operand of
    // `|` is refused by the checker — pinned in the
    // S3-style block below.)
    const src = [
      "sw8 : [~t] [~a] n ?",
      "\t(n > 0) : sw8 [a] a (n - 1)",
      "\tt",
      "l2 : [7 8 9]",
      "r8 : sw8 [10 20 30] l2 1",
      "p8 : [=] [r8 l2]",
    ].join("\n");
    const { exports, skipped } = runWasm(src);
    assert.deepEqual(skipped, []);
    const ex = exports as Record<string, unknown>;
    assert.deepEqual(seqOf(ex, "r8"), [7n, 8n, 9n]);
    assert.equal(present(ex, "p8"), false);
  }
  {
    // S7: a transmission of a vessel (`a | [0]`) —
    // the compiled checker refuses a sequence as an
    // operand, so no such self-call site exists.
    const src = [
      "sw7 : [~t] [~a] n ?",
      "\t(n > 0) : sw7 (a | [0]) a (n - 1)",
      "\tt",
      "l2 : [7 8 9]",
      "r7 : sw7 [10 20 30] l2 1",
    ].join("\n");
    const { skipped } = runWasm(src);
    assert.ok(skipped.some((s) => s.name === "sw7"), JSON.stringify(skipped));
  }
  {
    // S1: the argument is a global definition's
    // vessel — an outside identifier reaches it, so
    // the copy stays and the answer is not the
    // global's vessel.
    const src = [
      "v2 : [7 8 9]",
      "sw1 : [~t] n ?",
      "\t(n > 0) : sw1 v2 (n - 1)",
      "\tt",
      "r1 : sw1 [10 20 30] 1",
      "p1 : [=] [r1 v2]",
    ].join("\n");
    const { exports, skipped } = runWasm(src);
    assert.deepEqual(skipped, []);
    const ex = exports as Record<string, unknown>;
    assert.deepEqual(seqOf(ex, "r1"), [7n, 8n, 9n]);
    assert.equal(present(ex, "p1"), false);
  }
  {
    // S6: the argument mentions the workspace through
    // an unconfined helper (hu may answer the global
    // v2): the derivation fence keeps the copy.
    const src = [
      "v2 : [7 8 9]",
      "hu : [~s] ?",
      "\t(s ' 2) : v2",
      "\ts",
      "sw6 : [~t] n ?",
      "\t(n > 0) : sw6 (hu t) (n - 1)",
      "\tt",
      "r1 : sw6 [10 20 30] 1",
      "p1 : [=] [r1 v2]",
    ].join("\n");
    const { exports, skipped } = runWasm(src);
    assert.deepEqual(skipped, []);
    const ex = exports as Record<string, unknown>;
    assert.deepEqual(seqOf(ex, "r1"), [7n, 8n, 9n]);
    assert.equal(present(ex, "p1"), false);
  }
  {
    // S9: the argument is an element seat's binding
    // (x binds the caller's very element) — never a
    // private birth, so it is not handed over as the
    // workspace. The either-operand seat reading
    // (2026-12-17) no longer re-wraps the record x
    // stands as into a len-1 vessel at the [~t]
    // mouth, so r1 is the element itself and the
    // identity probe answers present — the value
    // stage's verdict, where the standing wrap read
    // [[7 8 9]] and void.
    const src = [
      "sw9 : [~t] [x ~r] n ?",
      "\t(n > 0) : sw9 x [0 [0]] (n - 1)",
      "\tt",
      "e1 : [[7 8 9] [4 5 6]]",
      "r1 : sw9 [10 20 30] e1 1",
      "p1 : [=] [r1 (e1 ' 0)]",
    ].join("\n");
    const { exports, skipped } = runWasm(src);
    assert.deepEqual(skipped, []);
    const ex = exports as Record<string, unknown>;
    assert.deepEqual(seqOf(ex, "r1"), [7n, 8n, 9n]);
    assert.equal(present(ex, "p1"), true);
  }
  {
    // S3: a vessel at a bare seat — the compiled
    // checker refuses the shape outright, so no
    // self-call site of this form exists to certify.
    const src = [
      "sw3 : [~t] s n ?",
      "\t(n > 0) : sw3 s s (n - 1)",
      "\tt",
      "l2 : [7 8 9]",
      "r1 : sw3 [10 20 30] l2 1",
    ].join("\n");
    const { skipped } = runWasm(src);
    assert.ok(skipped.some((s) => s.name === "sw3"), JSON.stringify(skipped));
  }
});

test("compiler dynamic index: runtime position, and runtime name over statically known fields (2026-12-11)", () => {
  const src = [
    "g : [~xs] i ? xs ' i",
    "a : g [10 20 30] 1",
    "b : g [10 20 30] 5",
    "c : g [10 20 30] -1",
    "pt :",
    "\tx : 3",
    "\ty : 4",
    "f : [~k] ? pt ' k~",
    "d : f `y`",
    "e : f `z`",
    "h : f \\x",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["a"] as Exported)()), 20n);
  assert.equal(val((exports["b"] as Exported)()), undefined);
  assert.equal(val((exports["c"] as Exported)()), 30n);
  assert.equal(val((exports["d"] as Exported)()), 4n);
  assert.equal(val((exports["e"] as Exported)()), undefined);
  assert.equal(val((exports["h"] as Exported)()), 3n);
  // The spec's whole form: a structure received at a
  // pattern seat has no statically known fields here
  // (its record carries no names), so the dynamic
  // name get is refused by name, never guessed.
  const whole = compileProgram(
    ["pt :", "\tx : 3", "f : [~p] [~k] ? p ' k~", "a : f pt `x`"].join("\n"),
  );
  assert.deepEqual(whole.skipped.map((s) => [s.name, s.reason]), [
    ["f", "a dynamic name get on a target whose fields are not statically known (a later piece)"],
    ["a", "a name outside the compiled slice"],
  ]);
});

test("asserted mouth kinds: the designer's axiom opens headC by length (2026-12-11)", () => {
  // Route 1 of the march cure. The bundle's cons
  // chains reach headC as a length-2 cell (element 0
  // a record) or the length-1 terminator record
  // (element 0 the scalar 0); the harvest's join
  // allows a length-1 vessel with a record element,
  // so without the assertion the compiled stage
  // reads the terminator's 0 as a record address and
  // k1 voids where the value stage answers 0 — the
  // march's ignition link. The assertion excludes
  // the shape the program never produces. It is an
  // axiom, trusted as written.
  const src = [
    "push : [~acc] x ? acc [x]",
    "#headC : [[~h] [~t] ~tl] ?",
    "\th",
    "#tailC : [h [~t] ~tl] ?",
    "\tt ' 0 : t",
    "\t((push [0] 0) ' 1~)",
    "k1 : [~seg] ? (headC (tailC seg)) ' 0",
    "r : k1 [[5, 0], 0]",
    "cellHead : (headC [[7, 0], 0]) ' 0",
    "termHead : (headC ((push [0] 0) ' 1~)) ' 0",
    "termSecond : (headC ((push [0] 0) ' 1~)) ' 1",
  ].join("\n");
  const run = (header?: ReturnType<typeof headerFromTypeFile>) => {
    const result = compileProgram(src, header);
    const instance = new WebAssembly.Instance(new WebAssembly.Module(result.wasm), {});
    const exports = instance.exports as Record<string, Exported | undefined>;
    return {
      skipped: result.skipped.map((s) => s.name),
      v: (n: string) => val((exports[n] as Exported)()),
    };
  };
  // Without the axiom the opening now reads the word
  // itself (2026-12-15): the terminator's scalar 0
  // opens as a scalar, so k1 answers 0 bare too. The
  // axiom still states the exclusion for the stages
  // that read kinds only.
  const bare = run(undefined);
  assert.deepEqual(bare.skipped, []);
  assert.equal(bare.v("r"), 0n);
  assert.equal(bare.v("cellHead"), 7n);
  // With the axiom: k1 answers the value stage's 0,
  // present; a real cell opens as before. At the
  // terminator headC answers the [0] vessel where
  // the value stage answers 0 — the asserted scalar
  // opening binds the vessel at the spread seat (the
  // copy invariant), so fields read the same either
  // way: ' 0 is 0, ' 1 is !_.
  const asserted = run(
    headerFromTypeFile("assertions\nheadC.0 : shapes 1 [scalar] 2 [record(?) ?]\n"),
  );
  assert.deepEqual(asserted.skipped, []);
  assert.equal(asserted.v("r"), 0n);
  assert.equal(asserted.v("cellHead"), 7n);
  assert.equal(asserted.v("termHead"), 0n);
  assert.equal(asserted.v("termSecond"), undefined);
});

test("asserted mouth kinds: a wrong axiom is a silent wrong answer, pinned (2026-12-11)", () => {
  // The price of the axiom surface, stated plainly:
  // no static check distinguishes a true exclusion
  // from a false one. Asserting the opposite shapes
  // compiles cleanly and answers wrong — a record
  // address where the value stage answers 7. This
  // test pins that behavior so the price is never
  // forgotten; assertions stay few and named.
  const src = [
    "#headC : [[~h] [~t] ~tl] ?",
    "\th",
    "cellHead : (headC [[7, 0], 0]) ' 0",
  ].join("\n");
  const result = compileProgram(
    src,
    headerFromTypeFile("assertions\nheadC.0 : shapes 1 [record(?)] 2 [scalar ?]\n"),
  );
  assert.deepEqual(result.skipped, []);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(result.wasm), {});
  const exports = instance.exports as Record<string, Exported | undefined>;
  const got = val((exports["cellHead"] as Exported)());
  assert.notEqual(got, 7n); // silently wrong, by the axiom's own statement
  assert.notEqual(got, undefined); // and present: nothing announces it
});

test("asserted mouth kinds: a misaimed axiom is refused loudly (2026-12-11)", () => {
  const src = ["f : x ? x + 1", "r : f 1"].join("\n");
  // f's mouth is not a pattern mouth: the axiom's
  // subject does not exist, and silence would hide a
  // stale assertion.
  assert.throws(
    () => compileProgram(src, headerFromTypeFile("assertions\nf.0 : scalar\n")),
    /not a pattern mouth/u,
  );
  // An assertion for a name the file does not define
  // is ignored, as every other header entry for an
  // absent name is.
  const ok = compileProgram(src, headerFromTypeFile("assertions\nghost.0 : scalar\n"));
  assert.deepEqual(ok.skipped, []);
});

test("nested pattern seat over a scalar 0 element opens as the scalar (2026-12-13)", () => {
  // The parser's k1 shape: a cons cell whose tail is
  // the scalar 0 (stream end) or the [0] sentinel.
  // The nested seat's element is that 0; reading it
  // as a record address manufactures a void at the
  // first inner seat, and a void there sends the
  // consumer marching. The value stage answers 0,
  // present, for the tail-0 cell, and !_ for the
  // sentinel (the seat is absent there) — the
  // compiled stage now answers the same, with no
  // assertion needed for this seat.
  const src = [
    "push : [~acc] x ? acc [x]",
    "#tailC : [h [~t] ~tl] ?",
    "\tt ' 0 : t",
    "\t((push [0] 0) ' 1~)",
    "#k1 : [[k p] [[a b] ~r2] ~rest] ?",
    "\ta",
    "r1 : k1 [[5, 0], [[7, 0], 0]]",
    "r2 : k1 [[5, 0], 0]",
    "r3 : k1 (tailC [[5, 0], 0])",
    "r4 : k1 ((push [0] 0) ' 1~)",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["r1"] as Exported)()), 7n);
  assert.equal(val((exports["r2"] as Exported)()), 0n);
  assert.equal(val((exports["r3"] as Exported)()), undefined);
  assert.equal(val((exports["r4"] as Exported)()), undefined);
});

test("projection CSE: repeated pure projection under gets and scalar gets share one computation", () => {
  const src = [
    "headC : [[~h] [~t] ~tl] ?",
    "\th",
    "tailC : [h [~t] ~tl] ?",
    "\tt ' 0 : t",
    "\tpush [0] 0 ' 1~",
    "push : [~acc] x ?",
    "\tacc [x]",
    "f : [~cell] ?",
    "\t(headC cell) ' 0 + (headC cell) ' 1 + (tailC cell) ' 0",
    "hh : [~x] ?",
    "\tx ' 0 + x ' 0",
    "r1 : f [[7, 8], [9, 0], 0]",
    "r3 : hh [5 6]",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["r1"] as Exported)()), 24n);
  assert.equal(val((exports["r3"] as Exported)()), 10n);
  const { values } = evaluateProgram(src);
  assert.equal(printValue(values[values.length - 2]?.value as never), "24");
});

test("projection CSE: a branch condition and its arm share one scope", () => {
  const src = [
    "headC : [[~h] [~t] ~tl] ?",
    "\th",
    "tailC : [h [~t] ~tl] ?",
    "\tt ' 0 : t",
    "\tpush [0] 0 ' 1~",
    "push : [~acc] x ?",
    "\tacc [x]",
    "f : [~cell] ?",
    "\t(headC cell) ' 0 : (headC cell) ' 0 + (headC cell) ' 1",
    "\t7",
    "hh : [~x] ?",
    "\tx ' 0 : x ' 0 + x ' 1",
    "\t0",
    "r1 : f [[7, 8], [9, 0], 0]",
    "r2 : hh [5 6]",
    "r3 : hh [0 6]",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["r1"] as Exported)()), 15n);
  assert.equal(val((exports["r2"] as Exported)()), 11n);
  assert.equal(val((exports["r3"] as Exported)()), 6n);
  const { values } = evaluateProgram(src);
  assert.deepEqual(values.slice(-3).map((v) => printValue(v.value as never)), ["15", "11", "6"]);
});

test("compiler heap list: pattern walk answers hold and the heap stays bounded (2026-12-13)", () => {
  // The lockstep port of the llvm/mini heap list:
  // header nodes, exact-size free list, mark/release
  // at scalar-result (rel=1) and old-record-result
  // (rel=2) call sites, deep pin at the memo store.
  // 50,000 walks allocate ~800 MB of slices over the
  // run under the old bump heap; the probe record
  // allocated after the churn stands near the heap
  // start only if release actually frees.
  const big64 = Array.from({ length: 64 }, (_, i) => i + 1).join(" ");
  const src = [
    "sum: [x ~xs]?",
    "\txs ' 0: x + (sum xs)",
    "\tx",
    `big: [${big64}]`,
    "once: a? a + ((sum big) | 0)",
    "lp: n a?",
    "\tn = 0: a",
    "\tlp (n - 1) (once a)",
    "r: lp 50000 0",
    "probe: [1, 2, 3]",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["r"] as Exported)()), 104000000n);
  const probe = (exports["probe"] as Exported)();
  assert.equal(probe[1], 1);
  assert.ok(probe[0] < 100000n, `probe record at ${probe[0]}: heap not bounded`);
});

test("compiler heap list: scalar and old-record release keep answers, memo records survive churn (2026-12-13)", () => {
  const src = [
    "ident : x ?",
    "\tx",
    "hd : [~xs] ?",
    "\txs ' 0",
    "headOld : xs ?",
    "\t(hd [111, 222]) = 111 : xs ' 0",
    "\txs ' 0",
    "burn : n acc ?",
    "\tn = 0 : acc",
    "\tburn (n - 1) (acc + ((hd [n, n * 2]) + (ident n)))",
    "step : n acc ?",
    "\tn = 0 : acc",
    "\t((headOld big) ' 0) > 0 : step (n - 1) (acc + 1)",
    "\tstep (n - 1) acc",
    "big : [[7, 8], [9, 10]]",
    "pt :",
    "\tx : [10, 20]",
    "\ty : 3",
    "r : burn 100000 0",
    "r2 : step 100000 0",
    "r3 : (big ' 1) ' 0",
    "r4 : (pt ' x) ' 1",
    "probe: [1, 2, 3]",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["r"] as Exported)()), 10000100000n);
  assert.equal(val((exports["r2"] as Exported)()), 100000n);
  // The nested memo records (big's inner vessels,
  // pt's field vessel) were deep-pinned at their
  // stores and survive every release above.
  assert.equal(val((exports["r3"] as Exported)()), 9n);
  assert.equal(val((exports["r4"] as Exported)()), 20n);
  const probe = (exports["probe"] as Exported)();
  assert.ok(probe[0] < 100000n, `probe record at ${probe[0]}: heap not bounded`);
});

test("compiler projection kinds: a pattern element answers as the record or scalar it is (2026-12-15)", () => {
  // headW's plain name is kinded by its bare use, so
  // the checker kinds the answer Int even where the
  // element is a record; headC's spread was bound to
  // the bare scalar where the element was one, while
  // every consumer of the spread name reads a
  // sequence. The answers below are the value
  // stage's, measured before the fix as a record
  // address read as a number, a manufactured !_, and
  // a present 0 where 30 stands (prog12's a and b).
  const src = [
    "#headC : [[~h] [~t] ~tl] ?",
    "\th",
    "#tailC : [h [~t] ~tl] ?",
    "\tt ' 0 : t",
    "\t(push [0] 0) ' 1~",
    "#headW : [w [~t] ~tl] ?",
    "\tw",
    "push : [~acc] x ?",
    "\tacc [x]",
    "v : [[10 20] [30 40] 0]",
    "a : (headW v) ' 0",
    "b : (headC (tailC v)) ' 0",
    "flat : (headC [30 40]) ' 0",
    "flatSecond : (headC [30 40]) ' 1",
    "eitherRec : (headW [[10 20] [30 40] 0]) ' 1",
    "eitherScalar : (headW [7 [30 40] 0]) ' 0",
    "plainInside : [w [~t]] ? w ' 0",
    "plainScalar : plainInside [7 [30 40]]",
    "plainRecord : plainInside [[10 20] [30 40]]",
    "spreadFold : [[~h] x] ? [+] h",
    "folded : spreadFold [[10 20] 30]",
    "dynPlain : [w [~t]] i ? w ' i",
    "dynScalar : dynPlain [7 [30 40]] 0",
    "dynRecord : dynPlain [[10 20] [30 40]] 1",
    "foldPlain : [w [~t]] ? [+] w",
    "foldScalar : foldPlain [7 [30 40]]",
    "foldRecord : foldPlain [[10 20] [30 40]]",
    "termHead : (headC [0]) ' 0",
    "termSecond : (headC [0]) ' 1",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  // Arithmetic over a proved record answer is
  // refused by name, never address arithmetic.
  const arith = runWasm([
    "#headW : [w [~t] ~tl] ?",
    "\tw",
    "arith : (headW [[10 20] [30 40] 0]) + 1",
  ].join("\n"));
  assert.deepEqual(arith.skipped, [{ name: "arith", reason: "a sequence as an operand (a later piece)" }]);
  const get = (n: string) => (exports[n] as Exported)();
  assert.equal(val(get("a")), 10n);
  assert.equal(val(get("b")), 30n);
  assert.equal(val(get("flat")), 30n);
  assert.equal(get("flatSecond")[1], 0);
  assert.equal(val(get("eitherRec")), 20n);
  assert.equal(val(get("eitherScalar")), 7n);
  assert.equal(val(get("plainScalar")), 7n);
  assert.equal(val(get("plainRecord")), 10n);
  assert.equal(val(get("folded")), 30n);
  assert.equal(val(get("dynScalar")), 7n);
  assert.equal(val(get("dynRecord")), 20n);
  assert.equal(val(get("foldScalar")), 7n);
  assert.equal(val(get("foldRecord")), 30n);
  assert.equal(val(get("termHead")), 0n);
  assert.equal(get("termSecond")[1], 0);
});

test("compiler either operands: arithmetic and comparison read the word, a sequence seat does not re-wrap (2026-12-17)", () => {
  // headW's answer is either where record and scalar
  // feeders join: kinded Int by its use, a record
  // stands in the word at run time. Arithmetic and
  // comparison over it answered the record's address
  // as a number, present, where the value stage
  // answers !_ (and != answered !_ where the scalar
  // happened to equal the address); a sequence seat
  // wrapped the record one vessel deep, so its get
  // answered !_ where the element stands. The word
  // is now read (the emitGet discrimination) at
  // those sites. Answers are the value stage's.
  const src = [
    "#headW : [w [~t] ~tl] ?",
    "\tw",
    "rec : [[10 20] [30 40] 0]",
    "sca : [7 [30 40] 0]",
    "arithRec : (headW rec) + 1",
    "arithSca : (headW sca) + 1",
    "arithVoid : (headW rec) + !_",
    "cmpRec : (headW rec) > 5",
    "cmpSca : (headW sca) > 5",
    "neqRec : (headW rec) != 1024",
    "eqRec : (headW rec) = 1024",
    "eqSca : (headW sca) = 7",
    "neqSca : (headW sca) != 8",
    "eqEqRec : (headW rec) == 1024",
    "negRec : -(headW rec)",
    "negSca : -(headW sca)",
    "g : [~xs] i ? xs ' i",
    "seatRec : g (headW rec) 1",
    "seatSca : g (headW sca) 0",
    "f : x ? x + 1",
    "plainRec : f (headW rec)",
    "plainSca : f (headW sca)",
    "mixed : [[10 20] 7]",
    "mixedRec : (mixed ' 0) + 1",
    "mixedSca : (mixed ' 1) + 1",
  ].join("\n");
  const { exports, skipped } = runWasm(src);
  assert.deepEqual(skipped, []);
  const get = (n: string) => (exports[n] as Exported)();
  assert.equal(val(get("arithRec")), undefined);
  assert.equal(val(get("arithSca")), 8n);
  // Beside !_ the record itself survives, present.
  assert.equal(get("arithVoid")[1], 1);
  assert.equal(val(get("cmpRec")), undefined);
  assert.equal(val(get("cmpSca")), 7n);
  // A record beside a scalar is outside !='s scalar
  // seat (eq-scalar-seat): !_ , as the value stage
  // answers — not the identity-negated witness.
  assert.equal(get("neqRec")[1], 0);
  assert.equal(get("eqRec")[1], 0);
  assert.equal(val(get("eqSca")), 7n);
  assert.equal(val(get("neqSca")), 7n);
  assert.equal(val(get("eqEqRec")), undefined);
  assert.equal(val(get("negRec")), undefined);
  assert.equal(val(get("negSca")), -7n);
  assert.equal(val(get("seatRec")), 20n);
  assert.equal(val(get("seatSca")), 7n);
  assert.equal(val(get("plainRec")), undefined);
  assert.equal(val(get("plainSca")), 8n);
  assert.equal(val(get("mixedRec")), undefined);
  assert.equal(val(get("mixedSca")), 8n);
  // Data equality over two either words needs a deep
  // comparison this stage does not emit: refused by
  // name, never address equality.
  const deep = runWasm([
    "#headW : [w [~t] ~tl] ?",
    "\tw",
    "rec : [[10 20] [30 40] 0]",
    "sca : [7 [30 40] 0]",
    "a : (headW rec) == (headW rec)",
    "b : (headW sca) == 7",
  ].join("\n"));
  assert.deepEqual(deep.skipped, [
    { name: "a", reason: "data equality over two values that may be sequences (a later piece)" },
  ]);
  assert.equal(val((deep.exports["b"] as Exported)()), 7n);
});

test("veto scan: many pattern definitions, blessed and vetoed, keep their answers", () => {
  // The bracket-law veto set is collected in one pass
  // over every definition (it used to rescan every
  // tree once per pattern name). Blessed spine-head
  // applications keep their harvested kinds; a pattern
  // definition also occurring as a value is vetoed and
  // still answers through the unharvested path.
  const lines: string[] = [];
  for (let i = 0; i < 40; i++) lines.push(`p${i}: [x ~xs]? x + ${i}`);
  for (let i = 0; i < 40; i++) lines.push(`g${i}: p${i} [10 20]`);
  lines.push("v: [x ~xs]? x * 2", "holder: [v]", "a: v [21]");
  const { exports, skipped } = runWasm(lines.join("\n"));
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["g0"] as Exported)()), 10n);
  assert.equal(val((exports["g39"] as Exported)()), 49n);
  assert.equal(val((exports["a"] as Exported)()), 42n);
});

test("harvest worklist: climbing tables and compose vetoes keep their answers", () => {
  // The harvest rounds replay a definition's captured
  // feeder contributions when the lattice tables still
  // answer every read its check made the same way. The
  // v-chain makes the result table climb a link per
  // round, so g's check must re-run while its feeder
  // kind is still moving; r's body reads its own
  // pattern bindings; q is vetoed by the composition
  // feeding its pattern mouth from the flow, and the
  // veto must survive replay. Answers are the oracle's.
  const lines = ["p: [x ~xs]? x", "v0: [10 20]"];
  for (let i = 1; i < 8; i++) lines.push(`v${i}: v${i - 1}`);
  lines.push(
    "g: p v7",
    "r: [x ~xs]? p [x xs]",
    "nested: r [30 50]",
    "q: [x ~xs]? x + 1",
    "dbl: x? x * 2",
    "c: q dbl",
    "cv: c 10",
    "direct: q [10 20]",
  );
  const { exports, skipped } = runWasm(lines.join("\n"));
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["g"] as Exported)()), 10n);
  assert.equal(val((exports["nested"] as Exported)()), 30n);
  assert.equal(val((exports["cv"] as Exported)()), 22n);
  assert.equal(val((exports["direct"] as Exported)()), 11n);
});

test("saturation scan: many self-recursive pattern definitions, one partial, keep their answers", () => {
  // The recursion copy rule's saturation map is
  // collected in one pass over every definition (it
  // used to rescan every tree once per candidate).
  // Saturated self-recursive walkers keep the rule;
  // dp also occurs partially applied, so it stands
  // unsaturated and keeps its copies. Answers are
  // the oracle's either way.
  const lines: string[] = [];
  for (let i = 0; i < 40; i++) {
    lines.push(`w${i} : [~t] ?`, `\t(t ' 2) : w${i} (t ' 1~)`, "\tt");
  }
  for (let i = 0; i < 40; i++) lines.push(`g${i} : (w${i} [${i} 20 30]) ' 0`);
  lines.push(
    "dp : [~t] n ?",
    "\t((t ' 2) & (n > 0)) : dp (t ' 1~) (n - 1)",
    "\tt",
    "partial : dp [10 20 30]",
    "stepped : (partial 1) ' 0",
    "full : (dp [10 20 30] 2) ' 0",
  );
  const { exports, skipped } = runWasm(lines.join("\n"));
  assert.deepEqual(skipped, []);
  assert.equal(val((exports["g0"] as Exported)()), 20n);
  assert.equal(val((exports["g39"] as Exported)()), 20n);
  assert.equal(val((exports["stepped"] as Exported)()), 20n);
  assert.equal(val((exports["full"] as Exported)()), 20n);
});
