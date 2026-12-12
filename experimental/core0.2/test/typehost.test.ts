import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { compileProgram } from "../src/compile.js";
import { deriveHeader, deriveTypes } from "../src/types.js";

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

type PairExported = (...args: bigint[]) => [bigint, number];

interface WebAssemblyMemory {
  readonly buffer: ArrayBuffer;
  /** A memory64 memory takes and returns a BigInt page count. */
  grow: (pages: number | bigint) => number | bigint;
}

/** type.sn — the Sign-written type derivation (piece T1) —
 *  is a standalone module: it spreads tools / lexer /
 *  parser with @~ and derives the .st text of the program
 *  handed in through its `src` input (a sequence of Int
 *  code points, the compiler's own convention), answering
 *  it as the exported value definition `st`, again a
 *  sequence of Int code points. The flat concatenation
 *  (module texts joined, then type.sn without its import
 *  lines) is what the header derivation sees, since
 *  deriveHeader does not thread imports — the same
 *  arrangement as the modular compiler's harness. */
const moduleNames = ["tools", "lexer", "parser"];
const moduleSources = new Map(
  moduleNames.map((n) => [
    n,
    readFileSync(new URL(`../../selfhost/${n}.sn`, import.meta.url), "utf8"),
  ]),
);
const typeSource = readFileSync(
  new URL("../../selfhost/type.sn", import.meta.url),
  "utf8",
);
const flatSource =
  [...moduleSources.values()].join("\n") +
  "\n" +
  typeSource
    .split("\n")
    .filter((l) => !moduleNames.some((n) => l === `${n}@~`))
    .join("\n");

let typeModule: object | undefined;
let srcCell = 0;
function compileTypeSn(): { module: object; srcCell: number } {
  if (typeModule !== undefined) return { module: typeModule, srcCell };
  const { header } = deriveHeader(flatSource);
  header.set("src", { fn: false, input: { kind: "seq", elem: "int" } });
  const result = compileProgram(typeSource, header, { imports: moduleSources });
  assert.ok(
    result.compiled.includes("st"),
    `type.sn's st did not compile (skipped: ${result.skipped
      .map((s) => `${s.name} (${s.reason})`)
      .join(", ")})`,
  );
  const src = result.inputs.find((i) => i.name === "src");
  assert.ok(src !== undefined, "type.sn has no src input");
  srcCell = src.cell;
  typeModule = new WebAssembly.Module(result.wasm);
  return { module: typeModule, srcCell };
}

/** Run type.sn over a program text and read the exported
 *  st text back out of the module's memory. */
function runTypeSn(programText: string): string {
  const { module, srcCell: cell } = compileTypeSn();
  const instance = new WebAssembly.Instance(module, {});
  const memory = (instance.exports as { memory: WebAssemblyMemory }).memory;
  memory.grow(16384n);
  const mem = new DataView(memory.buffer);
  const recAddr = 16384 * 65536 - 1_000_000;
  const codes = [...programText].map((c) => c.codePointAt(0) as number);
  mem.setBigInt64(recAddr, BigInt(codes.length), true);
  codes.forEach((code, i) => mem.setBigInt64(recAddr + 8 * (i + 1), BigInt(code), true));
  mem.setBigInt64(cell, BigInt(recAddr), true);
  const stFn = (instance.exports as Record<string, PairExported>)["st"];
  assert.ok(stFn !== undefined, "no st export");
  const [addr, present] = stFn();
  assert.equal(present, 1, "type.sn answered !_");
  const out = new DataView(memory.buffer);
  const len = Number(out.getBigInt64(Number(addr), true));
  const textCodes: number[] = [];
  for (let i = 0; i < len; i += 1) {
    textCodes.push(Number(out.getBigInt64(Number(addr) + 8 * (i + 1), true)));
  }
  return String.fromCodePoint(...textCodes);
}

/** The T1 corpus: programs whose derivation lives entirely
 *  in the solve layer (the fixed point over typeOf with
 *  body pins). For each, type.sn's .st text must equal the
 *  TS oracle's (deriveTypes) byte for byte — definition
 *  lines, the inputs section, and the size section. */
const corpus: ReadonlyArray<readonly [string, string]> = [
  ["lit", "k : 42"],
  ["arithLit", "k : 6 * 7"],
  ["chain", "base : 40\nk : base + 2"],
  ["fnA", "f : x ? x + 1"],
  ["vessel", "v : [1 2 3]"],
  ["vesselNames", "a : 1\nv : [a 2]"],
  ["alias", "a : 5\nb : a"],
  ["cmp", "a : 3\nb : a < 5"],
  ["neg", "a : 0 - 5"],
  ["inputUse", "r : src ' 0"],
  ["block", "f : x ?\n\tx > 0 : 1\n\t0"],
  ["get", "v : [10 20]\nr : v ' 1"],
  ["getKey", "v : [10 20 30]\nr : v ' [0 ~ 1]"],
  ["fwd", "b : a\na : 5"],
  // Bracketed ranges: the parser folds a bracketed range
  // into a [19 op, left, right] tree (chains nest to the
  // left), type.sn derives Range with the seat pin, and
  // the sizes count bracket + one node per infix + leaves
  // — byte-for-byte the TS derivation.
  ["rangeParen", "s : (1 ~ 5)"],
  ["rangeBracket", "s : [1 ~ 5]"],
  // The {} bracket kind: the mini lexer used to skip
  // { and } entirely, so a {} form read as if the
  // brackets were not there. They are bracket tokens
  // now and read through the same path as [] and (),
  // so the derivation — the tree has no bracket kind —
  // is the oracle's, byte for byte.
  ["braceGroup", "k : {6 * 7}"],
  ["braceVessel", "v : {1 2 3}"],
  ["braceRange", "s : {1 ~ 5}"],
  ["braceGetKey", "v : [10 20 30]\nr : v ' {0 ~ 1}"],
  ["bodyPinParen", "f : x ? (x ~ 5)"],
  ["bodyPinBracket", "f : x ? [x ~ 5]"],
  ["steppedParen", "s : (1 ~+ 2 ~ 7)"],
  ["steppedBracket", "s : [1 ~+ 5]"],
  ["steppedChain", "s : [1 ~* 3 ~ 81]"],
  ["powBracket", "s : [2 ~^ 3]"],
  // A single get on a range answers the element type.
  ["getOnRange", "s : (1 ~ 9)\nr : s ' 0"],
  // The equality family (!= / !== / ==): the mini parser
  // folds a chain of one equality operator to the right,
  // type.sn derives the left type for every tag-7 node
  // whatever its code, and the sizes count the nested
  // comparison nodes — byte-for-byte the TS derivation.
  ["neqLit", "a : 3\nb : a != 5"],
  ["xneqLit", "a : 3\nb : a !== 5"],
  ["eqLit", "a : 3\nb : a == 5"],
  ["neqFn", "f : x ? x != 3"],
  ["xneqFn", "f : x ? x !== 3"],
  ["neqChain", "b : 1 != 2 != 1"],
  ["neqVessel", "v : [1 2]\nw : v != [1 2]"],
  ["xneqVessel", "v : [1 2]\nw : v !== [1 2]"],
  // The 0u / 0r / 0b literals: the mini lexer carries a
  // char literal (token 7, tree 21) and a UInt literal
  // (token 8, tree 20, two 32-bit halves) — the mini
  // stage's first char literal. type.sn's type language
  // gained Char and UInt beside Int, and a range carries
  // its element kind, so a char range's single get
  // derives Char; a range seat is not pinned Int when
  // the other side speaks Char. All byte-for-byte the
  // TS derivation, sizes included.
  ["uintCharLit", "x : 0u3042"],
  ["uintCharDiff", "x : 0u3042 - 0u3041"],
  ["uintCharPlus", "x : 0u3042 + 1"],
  ["uintCharNeg", "x : -0u61"],
  ["uintR", "x : 0r10"],
  ["uintB", "x : 0b10"],
  ["uintArith", "x : 0r10 + 0r1"],
  ["uintMix", "x : 0r10 + 1"],
  ["uintNeg", "x : -0r1"],
  ["uintVessel", "v : [0r1 0r2]"],
  ["uintGetVessel", "v : [0r1 0r2]\nr : v ' 1"],
  ["uintRange", "s : (0u61 ~ 0u65)"],
  ["uintRangeGet", "s : (0u61 ~ 0u65)\nr : s ' 2"],
  ["uintPinGuard", "f : x ? (x ~ 0u65)"],
  ["uintPinInt", "f : x ? (x ~ 101)"],
  ["uintFnBody", "f : u ? u + 0r1"],
  // The unit forms and the chain rule (the comparison
  // record follows the value the comparison ANSWERS).
  // A comparison whose left is a unit literal (0 with
  // all four order operators, 1 with the inclusive
  // pair) and whose right is a subject expression
  // records the SUBJECT's birth when the value stage
  // carries it (the number family and open A); the
  // excluded pair (1 < x, 1 > x) and a non-unit bound
  // (5 < x) record the left as before, a word-spelled
  // 0r0 is not a unit, a bracketed literal subject is
  // bare (no form), and a vessel subject is not
  // carried. An equality chain records the leftmost,
  // as it always did. All byte-for-byte the TS
  // derivation; the Float births and the order chains
  // are pinned divergences below.
  ["unitFormUInt", "u : 0r10\nw : 0 < u"],
  ["unitFormSixUInt", "u : 0r10\na : 0 < u\nb : 0 > u\nc : 0 <= u\nd : 0 >= u\ne : 1 <= u\nf : 1 >= u"],
  ["unitFormSixOpen", "a : 0 < y\nb : 0 > y\nc : 0 <= y\nd : 0 >= y\ne : 1 <= y\nf : 1 >= y"],
  ["unitFormOpen", "w : 0 < y"],
  ["unitFormIntSubject", "i : 7\nj : 0 < i"],
  ["unitFormExcluded", "x : 5\ng : 1 < x\nh : 5 < x"],
  ["unitFormCharMix", "c : 0u61\nm : 0 < c"],
  ["unitFormWordUnit", "x : 5\nw : 0r0 < x"],
  ["unitFormNegZero", "u : 0r10\nw : -0 < u"],
  ["unitFormBody", "f : x ? 0 < x"],
  ["unitFormSubjectExpr", "u : 0r10\nw : 0 < u + 1"],
  ["unitFormLitRight", "w : 0 < 5"],
  ["unitFormVesselSubject", "v : [1 2]\nw : 0 < v"],
  ["unitFormBracketedWord", "w : 0 < [0r10]"],
  ["chainEqLeftmost", "w : 1 = 2 = 1"],
];

for (const [name, program] of corpus) {
  test(`type.sn derives the oracle's .st for ${name}`, () => {
    assert.equal(runTypeSn(program), deriveTypes(program).text);
  });
}

/** Pinned divergence — the measurement layer is a later
 *  piece. TS's derivation also MEASURES: it evaluates the
 *  in-file applications a program shows and pins seats and
 *  returns by the measured births, so `inc 5` makes inc
 *  Int -> Int there. type.sn implements only the solve
 *  layer (measurement needs an evaluator in Sign), so the
 *  same program derives A -> A / A here. The test pins
 *  type.sn's text as it stands, and checks the oracle
 *  really does give the measured answer, so the gap is
 *  the documented one and not a silent drift. */
test("type.sn pins the measurement-layer divergence (inc)", () => {
  const program = "inc : x ? x + 1\nr : inc 5";
  assert.equal(
    deriveTypes(program).text,
    [
      "inc : Int -> Int",
      "r   : Int",
      "sizes",
      "inc : 4",
      "r   : 3",
    ].join("\n"),
  );
  assert.equal(
    runTypeSn(program),
    [
      "inc : A -> A",
      "r   : A",
      "sizes",
      "inc : 4",
      "r   : 3",
    ].join("\n"),
  );
});

/** Pinned divergence — the product outside brackets.
 *  The mini parser has no product tier outside brackets
 *  — a settled reading of the language, not a gap to
 *  close — so in a mini tree the tail after `40` never
 *  becomes part of the body: it reads as a phantom
 *  definition whose name is the operator's code and
 *  whose body is the placeholder [0], and type.sn
 *  filters those out. What remains is the head alone,
 *  typed and sized as it stands in the mini tree. TS's
 *  reader builds the whole tree, so the oracle's answer
 *  differs; the test pins type.sn's. */
test("type.sn pins the parser-slice divergence (product outside brackets)", () => {
  const program = "p : 40, 0";
  assert.equal(
    deriveTypes(program).text,
    ["p : [Int Int]", "sizes", "p : 3"].join("\n"),
  );
  assert.equal(
    runTypeSn(program),
    ["p : Int", "sizes", "p : 1"].join("\n"),
  );
});

/** Pinned behavior for ILL-FORMED input — the bare range.
 *  A range is one bracketed term in Sign: the designer's
 *  rule is that the infix `~` family is written inside
 *  brackets (`(1 ~ 5)`, `[x ~ 5]`); written bare in a row
 *  the syntax contradicts itself, so the bare forms
 *  below are not valid Sign at all. The mini parser
 *  therefore never builds a range tree from them: the
 *  body is the left term alone and the `~ ...` tail
 *  reads as a phantom definition, which type.sn filters
 *  out. These tests pin type.sn's output for that
 *  ill-formed input as it stands — this is not a parser
 *  limitation, and TS's reader accepting the bare form
 *  is the looser side. */
test("type.sn pins the ill-formed bare range", () => {
  const program = "s : 1 ~ 5";
  assert.equal(
    deriveTypes(program).text,
    ["s : Range", "sizes", "s : 3"].join("\n"),
  );
  assert.equal(
    runTypeSn(program),
    ["s : Int", "sizes", "s : 1"].join("\n"),
  );
});

test("type.sn pins the mismatched close as a failure body", () => {
  // The TS reader refuses a closing bracket of the
  // wrong kind ("bracket does not span the whole
  // term"). The mini parser marks the bracket with the
  // error tree [0, 0] instead — the same failure shape
  // as a plain failure body — so the def derives ? and
  // every following def still derives.
  assert.throws(() => deriveTypes("x : [1 + 2)"));
  assert.equal(
    runTypeSn("x : [1 + 2)\nr : 40 + 2"),
    ["x : ?", "r : Int", "sizes", "x : 1", "r : 3"].join("\n"),
  );
});

test("type.sn keeps the defs after a plain failure body", () => {
  // A body the mini parser cannot read gets the tag-0
  // failure tree [0, 0]; the def derives ? (or whatever
  // the surrounding tree forces) and every following
  // def still derives. The failure tree used to be the
  // bare [0] — the empty sequence's shape — and in the
  // compiled stage every following def was dropped at
  // parse level, so r's line never appeared at all.
  assert.equal(
    runTypeSn("x : -\nr : 40 + 2"),
    ["x : ?", "r : Int", "sizes", "x : 1", "r : 3"].join("\n"),
  );
  assert.equal(
    runTypeSn("x : 1 + -\nr : 40 + 2"),
    ["x : A", "r : Int", "sizes", "x : 3", "r : 3"].join("\n"),
  );
});

test("type.sn pins the ill-formed bare range seat pin", () => {
  // In TS, the range operand pins the seat Int (collectPins)
  // and the body is a Range; the bare writing is not valid
  // Sign (see above), in the mini tree the body is just
  // the name x — the `~ 5` tail is a phantom def — so no
  // pin is seen and the return is the seat's own type.
  const program = "f : x ? x ~ 5";
  assert.equal(
    deriveTypes(program).text,
    ["f : Int -> Range", "sizes", "f : 4"].join("\n"),
  );
  assert.equal(
    runTypeSn(program),
    ["f : A -> A", "sizes", "f : 2"].join("\n"),
  );
});

/** The bracketed ranges used to be pinned divergences
 *  here (the mini parser's bracket reading stopped at
 *  the `~` token and the tail leaked out as phantom
 *  definitions). The parser now folds a bracketed range
 *  into a [19 op, left, right] tree — see parseGroup in
 *  selfhost/parser.sn — so those forms live in the
 *  matching corpus above. What remains pinned in this
 *  area: a range operand that is an INPUT name is not
 *  pinned Int by type.sn (its pins cover seats only;
 *  TS's collectPins pins inputs too), and gets on a
 *  range beyond the single get — TS answers a bounded
 *  slice with the open vessel [Int ~Int] and an open
 *  slice by enumerating the terms — have no counterpart
 *  in type.sn's type language yet. */

/** Pinned divergence — a slice get on a range, for the
 *  char birth as for the Int birth. TS answers a bounded
 *  slice get on a range with the open vessel of the
 *  element kind ([Char ~Char] here); type.sn's type
 *  language has no open vessel, so the slice get derives
 *  ? there — the same standing gap the Int ranges have
 *  (the single get, which needs no vessel, matches:
 *  see the uintRangeGet corpus entry). */
test("type.sn pins the range-slice divergence for a char range", () => {
  const program = "s : (0u61 ~ 0u65)\nr : s ' [1 ~ 3]";
  assert.equal(
    deriveTypes(program).text,
    [
      "s : Range",
      "r : [Char ~Char]",
      "sizes",
      "s : 4",
      "r : 6",
    ].join("\n"),
  );
  assert.equal(
    runTypeSn(program),
    [
      "s : Range",
      "r : ?",
      "sizes",
      "s : 4",
      "r : 6",
    ].join("\n"),
  );
});

/** Pinned divergence — a Float subject under a unit
 *  form. The unit-form rule itself is at parity (the
 *  corpus above): the record follows the subject's
 *  birth on both sides. What differs is the birth the
 *  subject carries before the rule runs: the mini
 *  lexer has no decimal point, so `5.5` reads as the
 *  two-term construct [5 5] — a vessel of two Ints —
 *  and type.sn's type language has no Float kind. The
 *  vessel is not a carried subject, so a falls back to
 *  the unit's Int here, where TS carries the Float. */
test("type.sn pins the Float-subject divergence under a unit form", () => {
  const program = "x : 5.5\na : 0 < x";
  assert.equal(
    deriveTypes(program).text,
    ["x : Float", "a : Float", "sizes", "x : 1", "a : 3"].join("\n"),
  );
  assert.equal(
    runTypeSn(program),
    ["x : [Int Int]", "a : Int", "sizes", "x : 3", "a : 3"].join("\n"),
  );
});

/** Pinned divergence — a Char subject beside a
 *  Float-spelled unit, the one spelling whose unit
 *  form carries a Char subject in TS. `0.0` never
 *  reaches a mini tree (no decimal point in the mini
 *  lexer): it reads as the construct [0 0], so n's
 *  body is a vessel of two Ints, not a comparison at
 *  all. Beside an Int-spelled unit the Char subject is
 *  not carried on either side (unitFormCharMix). */
test("type.sn pins the Float-spelled unit divergence for a char subject", () => {
  const program = "c : 0u61\nn : 0.0 < c";
  assert.equal(
    deriveTypes(program).text,
    ["c : Char", "n : Char", "sizes", "c : 1", "n : 3"].join("\n"),
  );
  assert.equal(
    runTypeSn(program),
    ["c : Char", "n : [Int Int]", "sizes", "c : 1", "n : 5"].join("\n"),
  );
});

/** Pinned divergences — order chains. The chain rule
 *  (a chain records its CENTER term's birth) is
 *  implemented in type.sn's tyOfCmp, mirroring the
 *  oracle's branch order, but the mini parser never
 *  builds a chain tree: parseCmp keeps only the first
 *  comparison of an order chain and the tail leaks
 *  out as a phantom definition (parser.sn's own
 *  documented divergence — the center-taking reading
 *  is not implemented there). So the .st is derived
 *  from the first link alone: where that link is
 *  itself a unit form carrying the center's birth,
 *  the TYPE now agrees and only the size counts the
 *  dropped tail (the first three tests); where it is
 *  not — a Char center beside an Int-spelled unit,
 *  which the unit-form gate does not carry, and a
 *  descending chain whose first link has no unit on
 *  the left — the record differs as well (the last
 *  two). The gap lives in the parser, not in the
 *  comparison typing. */
test("type.sn pins the order-chain divergence (open center)", () => {
  const program = "w : 0 < y < 10";
  assert.equal(
    deriveTypes(program).text,
    ["w : A", "inputs", "y : A", "sizes", "w : 5"].join("\n"),
  );
  assert.equal(
    runTypeSn(program),
    ["w : A", "inputs", "y : A", "sizes", "w : 3"].join("\n"),
  );
});

test("type.sn pins the order-chain divergence (Int center)", () => {
  const program = "i : 7\ng : 0 < i < 10";
  assert.equal(
    deriveTypes(program).text,
    ["i : Int", "g : Int", "sizes", "i : 1", "g : 5"].join("\n"),
  );
  assert.equal(
    runTypeSn(program),
    ["i : Int", "g : Int", "sizes", "i : 1", "g : 3"].join("\n"),
  );
});

test("type.sn pins the order-chain divergence (UInt center)", () => {
  const program = "u : 0r10\nd : 0 < u < 100";
  assert.equal(
    deriveTypes(program).text,
    ["u : UInt", "d : UInt", "sizes", "u : 1", "d : 5"].join("\n"),
  );
  assert.equal(
    runTypeSn(program),
    ["u : UInt", "d : UInt", "sizes", "u : 1", "d : 3"].join("\n"),
  );
});

test("type.sn pins the order-chain divergence (Char center)", () => {
  const program = "h : 0u61\ne : 0 < h < 100";
  assert.equal(
    deriveTypes(program).text,
    ["h : Char", "e : Char", "sizes", "h : 1", "e : 5"].join("\n"),
  );
  assert.equal(
    runTypeSn(program),
    ["h : Char", "e : Int", "sizes", "h : 1", "e : 3"].join("\n"),
  );
});

test("type.sn pins the order-chain divergence (descending)", () => {
  const program = "u : 0r10\nd : 10 > u > 0";
  assert.equal(
    deriveTypes(program).text,
    ["u : UInt", "d : UInt", "sizes", "u : 1", "d : 5"].join("\n"),
  );
  assert.equal(
    runTypeSn(program),
    ["u : UInt", "d : Int", "sizes", "u : 1", "d : 3"].join("\n"),
  );
});
