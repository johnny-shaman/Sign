/**
 * The value stage (値の段), piece 1 — a subset of alpha1's V1–V12
 * (`alpha1/docs/value_spec.md`), evaluating the reader's trees.
 *
 * Values (V2): Int (64-bit, held as bigint), `!_` (void), sequences
 * (2 or more values; a single value is itself), and functions
 * (lambdas, their partial applications and compositions, point-free
 * forms, and id).
 *
 * Implemented rules:
 * - V3 folding outcome: a computed `!_` at a value mouth disappears;
 *   an undefined name is a name whose value is `!_` (R21).
 * - V4 evaluation sites: at a line root and at operator operands, a
 *   leftover whole function becomes `!_`; definition right-hand sides
 *   and bracket interiors are not evaluation sites. The `,` unit law
 *   and the R61 order (factors read as functions first, void factors
 *   removed, a single remaining factor stands in the product's place,
 *   whole-function factors voided together when 2+ remain).
 * - V5 arithmetic on Int: the surviving-side law — a `!_`
 *   operand binds nothing and the operation completes with
 *   the present operand, the arithmetic face of the binding
 *   law. (Statement settled, 2026-12-06: the prescribed-value
 *   reading was a coincidence of `+` and `*`, the two
 *   operations whose units — 0 and 1 — are exactly where
 *   unit-substitution and surviving-side agree; for `-`,
 *   `/`, `%` and the shifts they part, and the surviving
 *   side is the law.) Division truncates toward zero,
 *   division by zero / overflow / negative exponent give
 *   `!_` with an information notice (V11). The unary row
 *   of the same table: `-` and `!!` have no surviving
 *   side, so a `!_` operand gives `!_` — void in, void out
 *   (confirmed, 2026-12-06).
 * - V6 comparisons: holding gives the left side, failing gives `!_`;
 *   a `!_` on either side gives `!_`; three-term ranges give the
 *   middle; `=` on Int is `==`.
 * - V7 logic: `&` short-circuits on a void left; `|` and `;` first
 *   remove void edges as units, then read whole-function edges.
 * - V9 definitions: evaluated once, on their own line or when first
 *   referenced; names resolve innermost-first.
 * - The boundary (2026-12-05): a function remaining in a program's
 *   reported result is `!_` — a function is an unfired computation,
 *   not data. A definition written as a function — in lambda form
 *   or in a point-free form (a bracketed arrow, the identity, a
 *   composition of such forms, the mapping comma forms included;
 *   the designer's ruling, 2026-12-06) — reports the function it
 *   defines; a value definition whose computed value is a function
 *   (a partial application, an alias, a composition through
 *   names) reports `!_` on its line, while its cell keeps the
 *   function for the program's inside. At `#`, a value to write
 *   that is `!_` or a function means no write is attempted and
 *   `#` answers `!_`; any other write stays V12 below.
 *
 * The vessel is in: a bracket of values is one sequence value, the
 * product keeps its dimensions (V4.4), `==` compares deeply (V6),
 * and sequences pass through mouths. A written vessel spreads
 * over a plain function's mouths when it comes first (R35); a
 * sequence handed over by name, by a get, or by a call stands
 * whole in the first seat. A row the reader left unsettled —
 * its head's arity unknown at read time, a forward reference —
 * is settled by the seats here: a function with an open mouth
 * receives the next row term (R47) instead of stacking beside
 * it, in tail position as anywhere, and a bracket row in tail
 * position keeps its vessel. Bracket functions receive by
 * pattern (R64): one seat, projections from the front, a spread
 * name for the rest, nested brackets mirrored. Structures are
 * in (§2): fields read each other in any order, the literal-key
 * get projects by name or written position (R26), a pattern
 * receives a structure by field name, and `==` compares the
 * data only, in written order. Order comparisons and range
 * chains read magnitudes across Int / UInt / Char
 * (`0u30 <= n <= 0u39`), and a slice key's bounds may be
 * computed positions (`s ' [i ~ j]`).
 *
 * Not in this subset (refused by name, V12 — never silently
 * answered): computed keys of `'` beyond the dynamic
 * forms (a bare mouth's number as position, a name by
 * reference peeled `k~` as field name — designer,
 * 2026-12-11; computed slice bounds), the content beyond an
 * address and the answer of a `#` write that would write,
 * and `|…|`/`||…||` enclosures. The value stage rides its own
 * stack (generators on an array, turned by one loop), so
 * the depth a program reaches is bounded by the limits
 * and by memory; the reader's recursion over the source's
 * shape remains.
 */

import { classifyPlace, printBody, printParamRow, readProgram, RANGE_FAMILY, type BlockBody, type HeaderSig, type ImportSources, type ParamRow, type PatternElem, type ReadRow, type Tree } from "./syntax.js";

/** A form this piece of the value stage does not hold yet (V12). */
export class SignNotYetError extends Error {
  readonly line: number;
  constructor(line: number, what: string) {
    super(`line ${line}: not yet (interpret-not-yet): ${what}`);
    this.name = "SignNotYetError";
    this.line = line;
  }
}

class ResourceDepthError extends Error {}
class ResourceWorkError extends Error {}

/** A host device bound at a place address (2026-12-12,
 *  file-IO stream piece): the output/input proc that
 *  absorbs device difference. The region protocol is
 *  words at the place's width; index 0 is the first word
 *  at the bound base. A read past the written words, a
 *  failed device, and a refused write all answer `!_` —
 *  not-yet, end, and failure are the presence coproduct's
 *  absent side, one answer. Without a bound device the
 *  standing V12 refusal for `#` and address content is
 *  unchanged. */
export interface PlaceDevice {
  // One read, one write: `@` / a get takes a single
  // word, `#` puts a single word. Neither loops over
  // a row — a program that moves many words loops
  // itself, by recursion or map, one `#` / read each
  // turn (designer correction, 2026-12-16).
  readWord(index: number): bigint | undefined;
  writeWord(index: number, word: bigint): boolean;
}

/** How a sequence argument may spread over mouths (R35):
 *  "written" — only a sequence born as a written vessel
 *  spreads; "force" — an internal flow (a composition
 *  stage's answer) spreads as it stands; "whole" — the
 *  sequence stands in the first seat. */
type SpreadMode = "written" | "force" | "whole";

/** A tail call asking the body loop to run the next call in
 *  its place (V10). `site` remembers that the call sat at an
 *  evaluation site (an `&` operand), so the loop applies the
 *  site reading to the chain's final value. */
class TailCallSignal extends Error {
  constructor(
    readonly fn: Value,
    readonly arg: Value,
    readonly site: boolean,
    /** How the chain's final answer becomes this body's
     *  answer when the call sits on a `,` / `;` / `|` edge
     *  whose other edges still speak (V10). */
    readonly combine?: (value: Value) => Value,
    /** Whether the argument was written as a vessel (or
     *  spread with ~), so a sequence argument spreads over
     *  the mouths (R35) instead of standing whole in the
     *  first seat. */
    readonly spreadSeq: SpreadMode = "force",
  ) {
    super("tail call");
  }
}

/** Compose edge decisions: `inner` speaks first (it is
 *  closer to the call), then `outer`. */
function thenCombine(
  outer: ((value: Value) => Value) | undefined,
  inner: (value: Value) => Value,
): (value: Value) => Value {
  return outer === undefined ? inner : (value) => outer(inner(value));
}

export type Value =
  | { readonly type: "int"; readonly value: bigint }
  | { readonly type: "uint"; readonly value: bigint }
  | { readonly type: "float"; readonly value: number }
  | { readonly type: "rat"; readonly num: bigint; readonly den: bigint }
  | { readonly type: "char"; readonly code: number }
  | { readonly type: "str"; readonly text: string }
  | { readonly type: "addr"; readonly target: Value; readonly key: string }
  | { readonly type: "place"; readonly at: bigint; readonly width: number }
  | { readonly type: "pview"; readonly base: bigint; readonly width: number; readonly from: number; readonly step: 1 | -1; readonly count: number }
  | { readonly type: "void"; readonly carried?: boolean }
  | { readonly type: "seq"; readonly items: readonly Value[]; readonly vessel?: boolean }
  | { readonly type: "struct"; readonly fields: readonly (readonly [string, Value])[] }
  | RangeValue
  | { readonly type: "fn"; readonly fn: FnValue };

/** The 64-bit word an address lives in (R62). */
const ADDR_MAX = (1n << 64n) - 1n;
const ADDR_MASK = ADDR_MAX;

/** A `!_` that keeps the address domain (R62): the answer of
 *  an address mix, an arrowless address operation, an
 *  address operation that absorbed a `!_`, or a value
 *  operator applied to a function's address. It behaves as
 *  `!_` everywhere except at value operators, where it is
 *  carried — the enclosing operation answers `!_` too.
 *  Reading B (2026-12-06): each layer has its own absence
 *  and its own law. This is the address layer's void, born
 *  by the boundary rule — an address computation whose
 *  result is not a standing place (a value on a
 *  size-divisible memory boundary) answers it — and a
 *  void crossing layers voids the crossing operation
 *  entirely, in either direction. */
const CARRIED: Value = { type: "void", carried: true };
const isCarried = (v: Value): boolean => v.type === "void" && v.carried === true;
const isAddress = (v: Value): boolean => v.type === "place" || v.type === "addr";
/** The scalar seat of `=` / `!=` (eq-scalar-seat, #313
 *  Q1 ruling: `=` is for scalars, a list is `==`'s
 *  question). A scalar is the number family (Int, UInt,
 *  Float, a fraction), a Char, and an Address (a place,
 *  a lifted function's address) — the reference guide's
 *  target set for `=`. Everything else present — a
 *  string, a sequence, a structure, a range descriptor,
 *  a place view, a function — stands outside the seat:
 *  with both sides present, `=` and its negation `!=`
 *  answer `!_` there (with an eq-scalar-seat notice),
 *  never the identity reading the seat carried before
 *  the ruling (2026-12-06, superseded). The deep
 *  question is `==` / `!==`, unchanged. A `!_` side is
 *  not decided here: `=` beside `!_` answers `!_` and
 *  `!=` keeps the surviving-side law (2026-12-04). */
const isScalarSeat = (v: Value): boolean =>
  v.type === "int" || v.type === "uint" || v.type === "float" ||
  v.type === "rat" || v.type === "char" || isAddress(v);
const placeAt = (base: bigint, width: number, pos: number): Value => ({ type: "place", at: base + BigInt(pos) * BigInt(width), width });
const pviewItems = (v: Extract<Value, { type: "pview" }>): Value[] =>
  Array.from({ length: v.count }, (_, i) => placeAt(v.base, v.width, v.from + i * v.step));

/**
 * A range / progression value: the numbers from `start`, stepped
 * by `op` with `param` (`~` steps by 1 toward `end`). With no
 * `end` it is an open sequence, evaluated lazily — its numbers
 * are computed only as far as a get or a slice asks for them.
 * The walk runs over codes; the range's birth (`elem`) follows
 * its start: a Char start makes a range whose terms are chars,
 * read and stepped by code point. The end is only a bound and
 * the param only a count of code steps, so neither carries
 * the birth.
 */
export interface RangeValue {
  readonly type: "range";
  readonly start: bigint;
  readonly op: string;
  readonly param: bigint;
  readonly end?: bigint;
  readonly elem: "int" | "char";
}

function mkRange(start: bigint, op: string, param: bigint, end: bigint | undefined, elem: "int" | "char"): RangeValue {
  return end === undefined ? { type: "range", start, op, param, elem } : { type: "range", start, op, param, end, elem };
}

/** A code point a char can stand for: the same span the
 *  arithmetic's char answers keep (no surrogate gap). */
const isCharCode = (n: bigint): boolean => n >= 0n && n <= 0x10ffffn && !(n >= 0xd800n && n <= 0xdfffn);

/** The value one term of a range stands for, in its birth. */
function rangeTerm(range: RangeValue, code: bigint): Value {
  return range.elem === "char" ? { type: "char", code: Number(code) } : { type: "int", value: code };
}

/** A short display hash of an identity key (6 hex digits). */
function shortHash(key: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0").slice(0, 6);
}

/** Lexicographic order of two texts by code point: -1, 0 or 1. */
function compareText(a: string, b: string): number {
  const ca = [...a];
  const cb = [...b];
  for (let i = 0; i < Math.min(ca.length, cb.length); i += 1) {
    const d = (ca[i] as string).codePointAt(0) as number - ((cb[i] as string).codePointAt(0) as number);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return ca.length === cb.length ? 0 : ca.length < cb.length ? -1 : 1;
}

/** The chars of a string value, as char values. */
function charsOf(text: string): Value[] {
  return [...text].map((ch) => ({ type: "char", code: ch.codePointAt(0) as number }) as Value);
}

/**
 * A value seen as a List of chars, where it is one: a string is a
 * List of chars (§2), a sequence of chars is one written out, and
 * a char is a List of length 1.
 */
function charListOf(value: Value): readonly Value[] | undefined {
  if (value.type === "str") return charsOf(value.text);
  if (value.type === "char") return [value];
  if (value.type === "seq" && value.items.every((item) => item.type === "char")) return value.items;
  return undefined;
}

type FnValue =
  | { readonly kind: "identity" }
  | {
      readonly kind: "lambda";
      readonly params: readonly string[];
      readonly pattern?: readonly PatternElem[];
      readonly rows?: readonly ParamRow[];
      readonly seats?: readonly ParamRow[];
      readonly body: Tree | BlockBody;
      readonly env: Env | undefined;
      readonly bound: readonly Value[];
    }
  | {
      readonly kind: "pointfree";
      readonly op: string;
      readonly fixed: Value | undefined;
      readonly missing: "left" | "right";
      readonly map: boolean;
      /** The unit mark: the fixed side is the left
       *  operand and was written as the unit literal
       *  0 or 1, in a form the unit pairs with — the
       *  core answers its subject, as its infix
       *  spelling does (see pointfreeValue). */
      readonly unitForm?: boolean;
    }
  | { readonly kind: "fold"; readonly op: string }
  | {
      readonly kind: "rangeFn";
      readonly op: string;
      readonly left: Value | undefined;
      readonly right: Value | undefined;
      readonly map: boolean;
    }
  | { readonly kind: "compose"; readonly stages: readonly Value[] };

/**
 * Names a field value reads while it is being evaluated (for the
 * dependency order in evalStruct). Lambda and block bodies are not
 * entered: their names read at call time, from the finished map.
 */
function collectFieldRefs(tree: Tree, into: Set<string>): void {
  switch (tree.type) {
    case "name":
      into.add(tree.text);
      break;
    case "bracket":
      collectFieldRefs(tree.inner, into);
      break;
    case "struct":
      for (const f of tree.fields) collectFieldRefs(f.value, into);
      if (tree.spread !== undefined) collectFieldRefs(tree.spread, into);
      break;
    case "construct":
    case "compose":
      for (const item of tree.type === "construct" ? tree.items : tree.stages) collectFieldRefs(item, into);
      break;
    case "product":
      for (const item of tree.items) collectFieldRefs(item, into);
      break;
    case "apply":
      collectFieldRefs(tree.fn, into);
      collectFieldRefs(tree.arg, into);
      break;
    case "infix":
      collectFieldRefs(tree.left, into);
      // A get's literal key is not a read; a dynamic key
      // (dynpos/dynname, marked by the reader from the
      // mouth's receiving form) reads its mouth.
      if (tree.op !== "'") collectFieldRefs(tree.right, into);
      else if (
        tree.right.type === "marked" &&
        (tree.right.marks[0] === "dynpos" || tree.right.marks[0] === "dynname")
      ) collectFieldRefs(tree.right.core, into);
      break;
    case "marked":
      collectFieldRefs(tree.core, into);
      break;
    case "pointfree":
      for (const arg of tree.args) collectFieldRefs(arg, into);
      break;
    default:
      break;
  }
}

const VOID: Value = { type: "void" };
/** Materialization bound for a range's terms (2026-12-25):
 *  a range asked for its terms whole -- postfix ~, a slice
 *  needing the end, a negative position, a greedy pattern
 *  mouth -- stands up to this many terms, inclusive; past
 *  it (an open progression included) the answer is !_ in
 *  every route, never a truncated sequence. The bound
 *  is the memory exit, named. Whether it is a
 *  semantic limit or only a resource limit is a ruling
 *  still open (named, 2026-12-25): this slice aligns
 *  every route to the interpreter's existing reading
 *  and decides nothing about the value. A slice key
 *  enumerates one sentinel term past the bound, so a
 *  slice of a 100001-term range whose result fits
 *  stands as it did, while a longer range is !_ rather
 *  than the truncated terms read as the range. */
const RANGE_CAP = 100000;
const IDENTITY: Value = { type: "fn", fn: { kind: "identity" } };
const INT_MIN = -(2n ** 63n);
const INT_MAX = 2n ** 63n - 1n;
/** A UInt is a bit-word: its value always stands in
 *  [0, 2^64) and its arithmetic wraps at 2^64. It is its
 *  own birth, not an Int — an Int's arithmetic answers
 *  !_ past its range instead of wrapping, and == is
 *  birth-sensitive, so neither the int variant (which
 *  cannot carry the wrap) nor the place variant (an
 *  address domain, with its own carried-!_ absorption)
 *  can stand in for it. */
const UINT_MASK = 2n ** 64n - 1n;

/** A float prints so it stays visibly a float: 4.0, not 4. */
function printFloat(v: number): string {
  const s = String(v);
  return /[.e]/u.test(s) ? s : `${s}.0`;
}

/** A rational, always normalized: den > 0, gcd(|num|, den) = 1,
 *  zero is 0/1 (2026-12-26: fractions form the rational field —
 *  addition/subtraction align denominators, multiplication/
 *  division reduce and normalize). */
function gcdBig(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a; b = b < 0n ? -b : b;
  while (b !== 0n) { const t = a % b; a = b; b = t; }
  return a;
}
function mkRat(num: bigint, den: bigint): Value {
  if (num === 0n) return { type: "rat", num: 0n, den: 1n };
  if (den < 0n) { num = -num; den = -den; }
  const g = gcdBig(num, den);
  return { type: "rat", num: num / g, den: den / g };
}
/** A value as an exact rational, where it has one: a fraction,
 *  an Int/UInt by its value, a char by its code. */
function ratOf(v: Value): { num: bigint; den: bigint } | undefined {
  return v.type === "rat" ? v
    : v.type === "int" || v.type === "uint" ? { num: v.value, den: 1n }
    : v.type === "char" ? { num: BigInt(v.code), den: 1n }
    : undefined;
}

export function printValue(value: Value): string {
  switch (value.type) {
    case "int":
      return value.value.toString();
    case "uint":
      // A UInt prints in its 0r spelling, the way an
      // address prints in its 0x spelling: the birth
      // stays visible.
      return `0r${value.value.toString(16).toUpperCase()}`;
    case "float":
      return printFloat(value.value);
    case "rat":
      // The birth stays visible: a normalized fraction prints
      // as itself, an integral rational as num/1.
      return `${value.num}/${value.den}`;
    case "char":
      return `\\${String.fromCodePoint(value.code)}`;
    case "str":
      return `\`${value.text}\``;
    case "addr":
      return `$#${shortHash(value.key)}`;
    case "place":
      // An address value prints as its hex (the width is
      // not part of the value, R62).
      return `0x${value.at.toString(16).toUpperCase()}`;
    case "pview":
      return `[${pviewItems(value).map((item) => printValue(item)).join(" ")}]`;
    case "void":
      return "!_";
    case "seq":
      return value.items
        .map((item) => (item.type === "seq" ? `[${printValue(item)}]` : printValue(item)))
        .join(" ");
    case "struct":
      return `[${value.fields
        .map(([k, v]) => `${k} : ${v.type === "seq" ? `[${printValue(v)}]` : printValue(v)}`)
        .join(" ")}]`;
    case "range": {
      // A char range spells its start (and its end, when the
      // end is a code a char can stand for) as char literals;
      // the param stays a number — it is a count of steps.
      const show = (n: bigint): string =>
        value.elem === "char" && isCharCode(n) ? `\\${String.fromCodePoint(Number(n))}` : `${n}`;
      if (value.op === "~") return `${show(value.start)} ~ ${show(value.end as bigint)}`;
      return value.end === undefined
        ? `${show(value.start)} ${value.op} ${value.param}`
        : `${show(value.start)} ${value.op} ${value.param} ~ ${show(value.end)}`;
    }
    case "fn":
      return "<function>";
  }
}

interface Env {
  readonly vars: ReadonlyMap<string, Value>;
  readonly parent: Env | undefined;
}

export interface Notice {
  readonly line: number;
  readonly reason: "zero-division" | "int-overflow" | "no-operation" | "resource-depth" | "resource-work" | "name-cycle" | "dollar-non-function" | "address-number-mix" | "address-without-arrow" | "level-mismatch"
  // The rewriting struct join (`this~[foo:99]~`) whose base
  // is not a name standing in a place: the joined structure
  // is answered, but there is no binding to write it back
  // to (struct-join-both-spread). The spread-first
  // overwrite seat (`[this~ foo:5]`) names the same
  // missing place struct-join-order-seat.
  | "struct-join-both-spread" | "struct-join-order-seat"
  // `=` / `!=` with a present non-scalar side (a string,
  // a sequence, a structure, a range, a place view):
  // the scalar seat answers !_ (eq-scalar-seat, #313 Q1).
  | "eq-scalar-seat";
}

export interface LineValue {
  readonly line: number;
  readonly text: string;
  readonly value?: Value;
  readonly notYet?: string;
}

export interface EvaluateResult {
  readonly values: readonly LineValue[];
  readonly notices: readonly Notice[];
}

interface DefCell {
  readonly tree: Tree;
  readonly line: number;
  state: "pending" | "running" | "done" | "not-yet";
  value: Value;
}

/** A definition written as a function itself. The
 *  written forms are: a lambda; a bracketed arrow or
 *  the identity `_` (a point-free core, under any
 *  number of brackets — a bracket is transparent,
 *  V2); a composition, whatever its stages; and any
 *  of these under the marks that keep the core's
 *  function — the export mark `#` (whose value is
 *  the core's) and the mapping mark `,map` (the
 *  reader's own wrapper around a point-free core,
 *  from a trailing comma inside the bracket:
 *  `[+ 2,]`). The designer's ruling of 2026-12-06
 *  adds the forms whose shape alone used to be
 *  ambiguous: an application (a partial application,
 *  or a call that answers the function itself under
 *  the void-argument binding law) and a bare name
 *  (an alias) are function definitions too. For
 *  those forms the classification bites only when
 *  the computed value is a function (see
 *  reportedDefValue): when it is not, ordinary
 *  value reporting applies, so `d : g 5` still
 *  reports 6. A `$` mark is not one of the
 *  function-keeping marks: it makes an address,
 *  which is a value. Any other definition binds a
 *  value, and the boundary reading below applies. */
function isFunctionDefinition(tree: Tree): boolean {
  switch (tree.type) {
    case "lambda":
    case "pointfree":
    case "unit":
    case "compose":
    case "apply":
    case "name":
      return true;
    case "bracket":
      return isFunctionDefinition(tree.inner);
    case "marked":
      return tree.marks.length > 0 && tree.marks.every((m) => m === "#" || m === ",map")
        ? isFunctionDefinition(tree.core)
        : false;
    default:
      return false;
  }
}

/** The boundary reading of a definition's reported line
 *  (2026-12-05): a function that remains in a program's
 *  result is not a result — a function is an unfired
 *  computation, not data, so a value definition whose
 *  computed value is a function reports `!_` on its
 *  line. What remains a value definition is the
 *  complement of the written forms above: a body of
 *  another shape (a branch, a get, a sequence, a `#`
 *  write, a `|` that transmits a function, …) that
 *  happens to hold a function still reports `!_`.
 *  The cell keeps the function itself: inside the program
 *  it is held, passed with `$`, forced with `@`, and read
 *  as absent by arithmetic, exactly as before. Only the
 *  report at the boundary changes. */
function reportedDefValue(tree: Tree, value: Value): Value {
  return value.type === "fn" && !isFunctionDefinition(tree) ? VOID : value;
}

const COMPARISONS = new Set(["<", "<=", ">", ">=", "=", "==", "!=", "!=="]);
const ORDER_OPS = new Set(["<", "<=", ">", ">="]);
const ARITHMETIC = new Set(["+", "-", "*", "/", "%", "^"]);
const BIT_OPS = new Set(["&&", "||", ";;", "<<", ">>"]);

/** A value as a JS number, for the float path: Ints and chars
 *  (by code point) join the number family (§0.4). */
function numOf(v: Value): number | undefined {
  return v.type === "float"
    ? v.value
    : v.type === "rat"
      ? Number(v.num) / Number(v.den)
    : v.type === "int" || v.type === "uint"
      ? Number(v.value)
      : v.type === "char"
        ? v.code
        : undefined;
}

/** A request to evaluate one tree, handed to the driver:
 *  the evaluator's own stack is an array of generators
 *  turned by one loop, so the depth a program reaches is
 *  bounded by the limits and by memory, not by the JS
 *  stack (the spec's own-stack machine, value_spec V10). */
interface EvalRequest {
  readonly tree: Tree;
  readonly env: Env | undefined;
  readonly line: number;
}

type EvalGen<T = Value> = Generator<EvalRequest, T, Value>;

class Evaluator {
  private readonly defs = new Map<string, DefCell>();
  private readonly notices: Notice[] = [];
  private readonly noticeKeys = new Set<string>();
  private depth = 0;
  private work = 0;
  private readonly nestLimit: number;
  private readonly workLimit: number;
  private readonly devices: ReadonlyMap<bigint, PlaceDevice>;
  private readonly onEval: ((tree: Tree, value: Value) => void) | undefined;

  constructor(nestLimit: number, workLimit: number, devices?: ReadonlyMap<bigint, PlaceDevice> | undefined, onEval?: (tree: Tree, value: Value) => void) {
    this.nestLimit = nestLimit;
    this.workLimit = workLimit;
    this.devices = devices ?? new Map();
    this.onEval = onEval;
  }

  /** The device whose region holds this place, and the
   *  word index of the place inside it. The nearest base
   *  at or below the address wins; the offset must land
   *  on the place's width. */
  private deviceAt(at: bigint, width: number): { device: PlaceDevice; index: number } | undefined {
    let best: { base: bigint; device: PlaceDevice } | undefined;
    for (const [base, device] of this.devices) {
      if (base <= at && (best === undefined || base > best.base)) best = { base, device };
    }
    if (best === undefined) return undefined;
    const offset = at - best.base;
    if (width <= 0 || offset % BigInt(width) !== 0n) return undefined;
    return { device: best.device, index: Number(offset / BigInt(width)) };
  }

  private notice(line: number, reason: Notice["reason"]): void {
    const key = `${line}:${reason}`;
    if (this.noticeKeys.has(key)) return;
    this.noticeKeys.add(key);
    this.notices.push({ line, reason });
  }

  private int(line: number, n: bigint): Value {
    if (n < INT_MIN || n > INT_MAX) {
      this.notice(line, "int-overflow");
      return VOID;
    }
    return { type: "int", value: n };
  }

  /** A UInt answer: the value taken in the ring Z/2^64 —
   *  where an Int overflows to !_, a UInt wraps. */
  private uint(n: bigint): Value {
    return { type: "uint", value: n & UINT_MASK };
  }

  /** Turn a stack of evaluation generators with one loop:
   *  a yielded request pushes a fresh generator, a return
   *  pops and hands the value back, and a throw is
   *  delivered to the next generator down, so the catches
   *  inside the evaluation (the trampoline's, a
   *  definition's) see it exactly as a call stack would
   *  deliver it. */
  private drive(first: EvalGen): Value {
    const stack: EvalGen[] = [first];
    let incoming: Value = VOID;
    let pending: { readonly error: unknown } | undefined;
    while (stack.length > 0) {
      const top = stack[stack.length - 1] as EvalGen;
      let step: IteratorResult<EvalRequest, Value>;
      try {
        if (pending !== undefined) {
          const { error } = pending;
          pending = undefined;
          step = top.throw(error);
        } else {
          step = top.next(incoming);
        }
      } catch (error) {
        stack.pop();
        if (stack.length === 0) throw error;
        pending = { error };
        continue;
      }
      if (step.done === true) {
        stack.pop();
        incoming = step.value;
        if (stack.length === 0) return incoming;
      } else {
        const req = step.value;
        stack.push(this.evalCounted(req.tree, req.env, req.line));
      }
    }
    throw new Error("unreachable");
  }

  /** Evaluate a file definition once (V9), on demand or on its line. */
  private *evalDefinition(cell: DefCell): EvalGen {
    if (cell.state === "done") return cell.value;
    if (cell.state === "not-yet") throw new SignNotYetError(cell.line, "definition did not evaluate");
    if (cell.state === "running") throw new SignNotYetError(cell.line, "definition cycle (V12)");
    cell.state = "running";
    try {
      const value = (yield { tree: cell.tree, env: undefined, line: cell.line });
      cell.value = value;
      cell.state = "done";
      return value;
    } catch (error) {
      cell.state = error instanceof SignNotYetError ? "not-yet" : "pending";
      throw error;
    }
  }

  private *lookup(name: string, env: Env | undefined, line: number): EvalGen {
    for (let e = env; e !== undefined; e = e.parent) {
      const hit = e.vars.get(name);
      if (hit !== undefined) return hit;
    }
    const cell = this.defs.get(name);
    if (cell === undefined) return VOID; // undefined name: a name of !_ (R21)
    return yield* this.evalDefinition(cell);
  }

  /** A leftover whole function at an evaluation site is !_ (V4). */
  private *atSite(value: Value, site: boolean, line: number): EvalGen {
    if (!site || value.type !== "fn") return value;
    // A leftover partial whose open mouths all carry defaults is
    // filled and run (R107); any other leftover function is !_.
    return (yield* this.fillDefaults(value, line)) ?? VOID;
  }

  /** One evaluation, counted: the depth and the running
   *  line's amount of computation (V10). Where both limits
   *  trip at the same place, the depth cutoff is reported. */
  private *evalCounted(tree: Tree, env: Env | undefined, line: number): EvalGen {
    this.depth += 1;
    if (this.depth > this.nestLimit) {
      this.depth -= 1;
      throw new ResourceDepthError();
    }
    this.work += 1;
    if (this.work > this.workLimit) {
      this.depth -= 1;
      throw new ResourceWorkError();
    }
    try {
      return yield* this.evalInner(tree, env, line);
    } finally {
      this.depth -= 1;
    }
  }

  /** A plain line of a file: evaluate, then the site reading. */
  private *evalLine(tree: Tree, line: number): EvalGen {
    const value = yield { tree, env: undefined, line };
    return yield* this.atSite(value, true, line);
  }

  private *evalInner(tree: Tree, env: Env | undefined, line: number): EvalGen {
    const value = yield* this.evalInnerBody(tree, env, line);
    this.onEval?.(tree, value);
    return value;
  }

  private *evalInnerBody(tree: Tree, env: Env | undefined, line: number): EvalGen {
    switch (tree.type) {
      case "literal": {
        const text = tree.text;
        if (text === "[]") return IDENTITY; // the empty vessel reads as _ (§2), whose value is id
        if (/^-?[0-9]+$/u.test(text)) {
          const n = BigInt(text);
          if (n < INT_MIN || n > INT_MAX) throw new SignNotYetError(line, "integer literal outside Int (V12)");
          return { type: "int", value: n };
        }
        if (/^-?[0-9]+\.[0-9]+$/u.test(text)) {
          const v = Number(text);
          if (!Number.isFinite(v)) throw new SignNotYetError(line, "float literal outside Float (V12)");
          return { type: "float", value: v };
        }
        const fracMatch = /^(-?[0-9]+)\/([0-9]+)$/u.exec(text);
        if (fracMatch !== null) {
          // A fraction literal (2026-12-26 ruling): the
          // attached spelling is born a fraction and
          // evaluates in the number family; `3/0` falls
          // to !_ with the zero-division notice, the
          // common-meadow trace staying in the library.
          const den = BigInt(fracMatch[2] as string);
          if (den === 0n) { this.notice(line, "zero-division"); return VOID; }
          // Born exact: 6/8 stands normalized as 3/4, and the
          // field operations below never round through Float.
          return mkRat(BigInt(fracMatch[1] as string), den);
        }
        if (text.startsWith("`")) {
          // A string literal is a List of chars (§2), held as text.
          return { type: "str", text: text.slice(1, -1) };
        }
        if (text.startsWith("\\")) {
          const ch = text.slice(1);
          const code = ch.codePointAt(0);
          if (code === undefined) throw new SignNotYetError(line, "an empty char literal");
          return { type: "char", code };
        }
        const charMatch = /^(-?)0u([0-9A-Fa-f]+)$/u.exec(text);
        if (charMatch !== null) {
          // `0u` + hex digits: a Char written by code point
          // (0u3042 is あ). A code point no char can stand
          // for (past U+10FFFF, or in the surrogate gap) is
          // refused, the way char arithmetic refuses to
          // land there. The signed spelling is the Int
          // past the code, the way -\a is -97.
          const code = BigInt(`0x${charMatch[2] as string}`);
          if (!isCharCode(code)) {
            throw new SignNotYetError(line, `literal ${text} (a code point no char can stand for)`);
          }
          return (charMatch[1] as string) === "-"
            ? { type: "int", value: -code }
            : { type: "char", code: Number(code) };
        }
        const uintMatch = /^(-?)0(?:r([0-9A-Fa-f]+)|b([01]+))$/u.exec(text);
        if (uintMatch !== null) {
          // `0r` + hex digits, `0b` + binary digits: a
          // UInt. The digits are read in the ring, so a
          // literal wider than the word wraps, the way
          // UInt arithmetic wraps. The signed spelling
          // negates in the ring and stays a UInt.
          const raw =
            uintMatch[2] !== undefined
              ? BigInt(`0x${uintMatch[2] as string}`)
              : BigInt(`0b${uintMatch[3] as string}`);
          const value = raw & UINT_MASK;
          return {
            type: "uint",
            value: (uintMatch[1] as string) === "-" ? (value === 0n ? 0n : 2n ** 64n - value) : value,
          };
        }
        const addrMatch = /^0x([0-9A-Fa-f]+)$/u.exec(text) ?? /^([0-9]+)x([0-9A-Fa-f]+)$/u.exec(text);
        if (addrMatch !== null) {
          // A literal address (R62): `0x…`, or width-prefixed
          // `NxHHHH` — the digits before the x are the width
          // the address was born with, not part of its value.
          const width = addrMatch[2] === undefined ? 1 : Number.parseInt(addrMatch[1] as string, 10);
          const at = BigInt(`0x${addrMatch[addrMatch[2] === undefined ? 1 : 2] as string}`);
          if (width < 1) throw new SignNotYetError(line, `literal ${text} (an address width starts at 1)`);
          if (at > ADDR_MAX) throw new SignNotYetError(line, `literal ${text} (an address outside the 64-bit word, V12)`);
          // The boundary rule reaches the literal too
          // (2026-12-06): a width-prefixed place whose
          // address is not divisible by its width names no
          // standing place. The answer is the address
          // layer's semantic one — the carried !_, the way
          // `0x10 - 0x20` answers !_ — not a reader refusal:
          // the spelling is well-formed; the place it names
          // does not stand.
          if (at % BigInt(width) !== 0n) { this.notice(line, "no-operation"); return CARRIED; }
          return { type: "place", at, width };
        }
        throw new SignNotYetError(line, `literal ${text} (other literal forms are V12)`);
      }
      case "void":
        return VOID;
      case "unit":
        return IDENTITY;
      case "name":
        return yield* this.lookup(tree.text, env, line);
      case "struct":
        return yield* this.evalStruct(tree, env, line);
      case "bracket": {
        const inner = tree.inner;
        if (inner.type === "construct") {
          // A vessel row: elements keep their 段 (a sequence
          // element stays one element), but a function with
          // an open mouth still receives the next term (R47)
          // — the row reading the reader could not settle
          // when the head's arity was not yet known (a
          // forward reference, a parameter) is settled here,
          // where the function's seats are known.
          const { stack, fed } = yield* this.foldRow(inner.items, env, line, true);
          return this.finishRow(stack, true, fed);
        }
        const single = (yield { tree: inner, env: env, line: line });
        // [x] ≅ x for a plain single term, and a bracket around a
        // function is grouping; but a bracket around a bracket is a
        // vessel holding one vessel: [[1 2]] is a List of one List,
        // so pattern depth mirrors value depth (R64).
        if (inner.type === "bracket" && single.type !== "fn" && single.type !== "void") {
          return { type: "seq", items: [single] };
        }
        return single; // the interior is not an evaluation site
      }
      case "lambda":
        return {
          type: "fn",
          fn: {
            kind: "lambda",
            params: tree.params,
            ...(tree.pattern !== undefined ? { pattern: tree.pattern } : {}),
            ...(tree.rows !== undefined ? { rows: tree.rows } : {}),
            ...(tree.seats !== undefined ? { seats: tree.seats } : {}),
            body: tree.body,
            env,
            bound: [],
          },
        };
      case "pointfree":
        return yield* this.pointfreeValue(tree, env, line, false);
      case "marked":
        return yield* this.evalMarked(tree, env, line);
      case "construct": {
        // A bare row: sequence terms spread into the row,
        // and a function with an open mouth receives the
        // next term (R47) instead of stacking beside it.
        // This is where a call the reader left as a row —
        // its head's arity unknown at read time, a forward
        // reference or a parameter — becomes the call it
        // is written as: `lenGo64 s i` with lenGo64 defined
        // below the caller reads as a row of a partial and
        // i, and the partial's open seat takes i here.
        const { stack } = yield* this.foldRow(tree.items, env, line, false);
        return this.finishRow(stack, false);
      }
      case "product":
        return yield* this.evalProduct(tree.items, env, line);
      case "compose": {
        const stageValues: Value[] = [];
        for (const stage of tree.stages) {
          const value = yield { tree: stage, env, line };
          if (value.type !== "void") stageValues.push(value);
        }
        const stages = stageValues;
        if (stages.length === 0) return IDENTITY;
        for (const stage of stages) {
          if (stage.type !== "fn") throw new SignNotYetError(line, "compose stage is not a function");
        }
        return { type: "fn", fn: { kind: "compose", stages } };
      }
      case "apply": {
        const fn = (yield { tree: tree.fn, env: env, line: line });
        const arg = (yield { tree: tree.arg, env: env, line: line });
        return yield* this.applyOrStack(fn, arg, tree.arg, line);
      }
      case "infix":
        return yield* this.evalInfix(tree, env, line);
    }
  }

  /**
   * An application whose head is a value: a computed `!_` at
   * the mouth or at the top of the stack disappears (V3);
   * two values stack — the top value is an answer and flows
   * in. Adjacent vessels in the same coproduct flow
   * concatenate flat (2026-12-25 ruling: [1 2] [3 4] is
   * 1 2 3 4, and `ab` `cd` is the chars a b c d); a vessel
   * standing as a product factor or a vessel element keeps
   * its 段 (1 2 , 3 4, [[1 2] [3 4]]). A function head is
   * applied.
   */
  private *applyOrStack(fn: Value, arg: Value, argTree: Tree, line: number): EvalGen {
    if (arg.type === "void") return fn;
    if (fn.type === "void") return arg;
    if (fn.type !== "fn") {
      const items: Value[] = [];
      if (fn.type === "seq") items.push(...fn.items); else if (fn.type === "str") items.push(...charsOf(fn.text)); else items.push(fn);
      if (arg.type === "seq") items.push(...arg.items);
      else if (arg.type === "str") items.push(...charsOf(arg.text));
      else items.push(arg);
      return items.length === 1 ? (items[0] as Value) : { type: "seq", items };
    }
    return yield* this.applyValue(fn, arg, line, this.spreadModeOf(argTree));
  }

  /** Whether a written argument spreads over a function's
   *  mouths when its value is a sequence (R35): a written
   *  vessel — a bracket row — coming first, or a term
   *  spread with ~. A sequence handed over by name, by a
   *  get, or by a call stands whole in the first seat:
   *  `dropC cell 256` gives the cons cell whole to the
   *  plain seat and 256 to the next, where spreading the
   *  cell over both seats dissolved it into its head and
   *  tail. The compiled stage reads the same line
   *  (spreadArgs: only a bracket row spreads). */
  private spreadModeOf(tree: Tree): SpreadMode {
    // A bracket row of two or more terms is the written
    // vessel; a bracket around one term is grouping, and
    // its sequence value stands whole in the seat. A term
    // spread with ~ spreads whatever sequence it holds.
    if (tree.type === "bracket" && tree.inner.type === "construct" && tree.inner.items.length >= 2) return "written";
    if (tree.type === "marked" && tree.marks.length === 1 && (tree.marks[0] === "~" || tree.marks[0] === "_~")) return "force";
    return "whole";
  }

  /** Whether this sequence argument spreads over the
   *  mouths under the mode it was handed over in: a
   *  written vessel spreads only when it was born as a
   *  vessel — a bracket row whose terms stacked as
   *  elements. A bracket row that fed a call
   *  (`[(bkAtOuter bk (k / 8))]`) answers the call's
   *  sequence, which stands whole in the next seat. */
  private canSpread(arg: Value, mode: SpreadMode): boolean {
    return mode === "force" || (mode === "written" && arg.type === "seq" && arg.vessel === true);
  }

  /** Whether a function still has an open mouth a following
   *  row term can be received by (R47). A lambda's mouths
   *  are its seats (rows / bracket seats / pattern / plain
   *  parameters) less what is already bound; every other
   *  function form takes one more thing (a bare point-free
   *  takes two, and stays open after the first). */
  private hasOpenMouth(value: Value): boolean {
    if (value.type !== "fn") return false;
    const f = value.fn;
    if (f.kind !== "lambda") return true;
    const seats = f.rows?.length ?? f.seats?.length ?? (f.pattern !== undefined ? 1 : f.params.length);
    return f.bound.length < seats;
  }

  /** One term onto a row's stack (see foldRow); answers
   *  whether the term was received by an open mouth. */
  private *rowStep(stack: Value[], value: Value, item: Tree, line: number, vessel: boolean): EvalGen<boolean> {
    const top = stack[stack.length - 1];
    if (top !== undefined && value.type !== "void" && this.hasOpenMouth(top)) {
      stack.pop();
      const result = yield* this.applyValue(top, value, line, this.spreadModeOf(item));
      if (result.type !== "void") {
        if (!vessel && result.type === "seq") stack.push(...result.items);
        else if (!vessel && result.type === "str") stack.push(...charsOf(result.text));
        else stack.push(result);
      }
      return true;
    }
    if (value.type === "void") return false; // a !_ term drops at the mouth / out of the row (V3)
    // A ~ spread term spreads its sequence into the row
    // even in a vessel: [1 ~[2 3]] is the flat list, where
    // the product [1, ~[2 3]] keeps [2 3] as one factor.
    // Without this the vessel nested the spread and only
    // the singleton-rest collapse made walks look flat.
    const spread = item.type === "marked" && item.marks.length === 1 &&
      (item.marks[0] === "~" || item.marks[0] === "_~");
    if (spread && value.type === "fn") return false; // spreading the empty vessel [] (the identity) adds no element
    if (value.type === "seq" && (spread || !vessel)) stack.push(...value.items);
    else if ((spread || !vessel) && value.type === "str") stack.push(...charsOf(value.text));
    else if (spread && value.type === "pview") stack.push(...pviewItems(value));
    else stack.push(value);
    return false;
  }

  /**
   * A row of terms folded left to right: values stack, and
   * whenever the stack's top is a function with an open
   * mouth, the next term is received by it (R47) — its
   * answer takes its place on the stack, itself possibly
   * still open for the term after. In a vessel (a bracket
   * row) each term keeps its 段: a sequence term is one
   * element. In a bare row a sequence term spreads into
   * the row, unless it is written as a bracket. This is
   * where a call the reader left as a row — its head's
   * arity unknown at read time, a forward reference —
   * becomes the call it is written as: `lenGo64 s i` with
   * lenGo64 defined below the caller reads as a row of a
   * partial and i, and the partial's open seat takes i.
   */
  private *foldRow(
    items: readonly Tree[],
    env: Env | undefined,
    line: number,
    vessel: boolean,
  ): EvalGen<{ stack: Value[]; fed: boolean }> {
    const stack: Value[] = [];
    let fed = false;
    for (const item of items) {
      const value = (yield { tree: item, env: env, line: line });
      fed = (yield* this.rowStep(stack, value, item, line, vessel)) || fed;
    }
    return { stack, fed };
  }

  /** A folded row as one value. A bare row's leftover open
   *  function stacked on values is !_ and disappears (V4);
   *  a vessel keeps its elements as they stand. One
   *  standing term in a vessel is the length-1 vessel
   *  (vessel keep, 2026-12-25 ruling A); a bare row's
   *  one term is itself; none is !_ (R84). */
  private finishRow(stack: readonly Value[], vessel: boolean, fed = false): Value {
    const live = vessel
      ? stack.filter((v) => v.type !== "void")
      : stack.filter((v) => v.type !== "void" && !(this.hasOpenMouth(v) && stack.some((s) => s.type !== "fn" && s.type !== "void")));
    if (live.length === 0) return VOID;
    if (live.length === 1 && !(vessel && !fed)) return live[0] as Value;
    // Born as a vessel only when the bracket row's terms
    // stacked as elements; a row that fed a call answers
    // the call's sequence, unmarked (see canSpread).
    return vessel && !fed ? { type: "seq", items: live, vessel: true } : { type: "seq", items: live };
  }

  /**
   * Run a function body. A call in tail position — the body's
   * root, inside a root bracket, the right of `&` or of a
   * void-left `|`, a block's last row or any branch arm — does
   * not nest: it hands the next call to this loop (V10), so
   * tail recursion is bounded by the line's work, not by
   * depth. Any other call runs as usual.
   */
  private *runBody(body: Tree | BlockBody, env: Env, line: number): EvalGen {
    // The wheel-stops (V10, stopped as V12 not-yet): a call
    // is fixed by its function and its actual arguments, so
    // re-entering a call that is still being answered, or a
    // tail loop returning to a state it already passed, can
    // never answer. Both are detected here, the one place
    // every completed call runs its body; if a limit is
    // exceeded first, the cutoff arrives first, as the spec
    // orders it.
    const entryKey = this.callKey(body, env);
    if (this.activeCalls.has(entryKey)) {
      throw new SignNotYetError(line, "a call re-entered with the same arguments while it is still being answered (the wheel-stop is V12)");
    }
    this.activeCalls.add(entryKey);
    try {
      return yield* this.runBodyLoop(body, env, line, entryKey);
    } finally {
      this.activeCalls.delete(entryKey);
    }
  }

  /** The key of a call being answered: the closure it runs
   *  in (by identity), the body, and the actual arguments
   *  bound in the call's own frame. */
  private callKey(body: Tree | BlockBody, env: Env): string {
    const seen = new Set<object>();
    const vars = [...env.vars.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, v]) => `${name}=${this.valueKey(v, seen)}`)
      .join(" ");
    return `${this.envId(env.parent)}|${printBody(body)}|${vars}`;
  }

  private envIds = new WeakMap<object, number>();
  private envIdSeq = 0;
  private envId(env: Env | undefined): number {
    if (env === undefined) return 0;
    let id = this.envIds.get(env);
    if (id === undefined) {
      id = ++this.envIdSeq;
      this.envIds.set(env, id);
    }
    return id;
  }

  private activeCalls = new Set<string>();

  /** The end of a tail chain: the pending edge decisions
   *  apply in reverse catch order, then the accumulated
   *  site reading (runBodyLoop's finish, as a method so it
   *  can itself yield). */
  private *finishTail(value: Value, pending: readonly ((value: Value) => Value)[], site: boolean, line: number): EvalGen {
    let v = value;
    for (let i = pending.length - 1; i >= 0; i--) v = (pending[i] as (value: Value) => Value)(v);
    return site ? yield* this.atSite(v, true, line) : v;
  }

  private *runBodyLoop(body: Tree | BlockBody, env: Env, line: number, entryKey: string): EvalGen {
    let cur: { readonly body: Tree | BlockBody; readonly env: Env } = { body, env };
    let site = false;
    const pending: ((value: Value) => Value)[] = [];
    // Brent's method over the chain's states: the tortoise
    // holds a passed state, teleported at powers of two;
    // meeting it again means the loop has come back around.
    let tortoise = entryKey;
    let power = 1;
    let lam = 0;
    const finish = (value: Value): EvalGen => this.finishTail(value, pending, site, line);
    for (;;) {
      try {
        const value = cur.body.type === "block"
          ? yield* this.evalBlockTail(cur.body, cur.env)
          : yield* this.evalTail(cur.body, cur.env, line, false);
        return yield* finish(value);
      } catch (error) {
        if (!(error instanceof TailCallSignal)) throw error;
        site = site || error.site;
        if (error.combine !== undefined) pending.push(error.combine);
        const bound = this.bindFull(error.fn, error.arg, line, error.spreadSeq);
        if (bound === undefined) {
          return yield* finish(yield* this.applyValue(error.fn, error.arg, line, error.spreadSeq));
        }
        const stateKey = this.callKey(bound.body, bound.env);
        lam += 1;
        if (stateKey === tortoise) {
          throw new SignNotYetError(line, "a tail loop returned to a state it already passed (the wheel-stop is V12)");
        }
        if (lam === power) {
          tortoise = stateKey;
          power *= 2;
          lam = 0;
        }
        cur = bound;
      }
    }
  }

  /** Evaluate a tree in tail position (see runBody). */
  private *evalTail(tree: Tree, env: Env | undefined, line: number, site: boolean, combine?: (value: Value) => Value): EvalGen {
    switch (tree.type) {
      case "apply": {
        // An identity at the head or the tail of the call is
        // transparent: the other side holds the tail (V10).
        if (tree.fn.type === "unit") return yield* this.evalTail(tree.arg, env, line, site, combine); // _ (f x)
        if (tree.arg.type === "unit") return yield* this.evalTail(tree.fn, env, line, site, combine); // f x _
        if (tree.fn.type === "apply") {
          // A call with a term behind it: read the later
          // term first — if it is !_, the inner call is
          // the tail itself (the void drops at the mouth).
          const arg = (yield { tree: tree.arg, env: env, line: line });
          if (arg.type === "void") return yield* this.evalTail(tree.fn, env, line, site, combine);
          const fn = (yield { tree: tree.fn, env: env, line: line });
          if (fn.type === "fn") throw new TailCallSignal(fn, arg, site, combine, this.spreadModeOf(tree.arg));
          return yield* this.applyOrStack(fn, arg, tree.arg, line);
        }
        const fn = (yield { tree: tree.fn, env: env, line: line });
        if (fn.type === "fn" && fn.fn.kind === "identity") return yield* this.evalTail(tree.arg, env, line, site, combine);
        const arg = (yield { tree: tree.arg, env: env, line: line });
        if (arg.type === "void") {
          // A call whose later terms are all !_ is the tail
          // itself: the void term drops at the mouth (V3).
          return yield* this.evalTail(tree.fn, env, line, site, combine);
        }
        if (fn.type === "fn") throw new TailCallSignal(fn, arg, site, combine, this.spreadModeOf(tree.arg));
        return yield* this.applyOrStack(fn, arg, tree.arg, line);
      }
      case "construct":
        return yield* this.evalTailRow(tree.items, env, line, site, combine, false);
      case "product":
        return yield* this.evalProductTail(tree.items, [], env, line, site, combine);
      case "bracket": {
        // A bracket at the root keeps its vessel: a bracket
        // row folds as a vessel row (its elements keep
        // their 段 — `[s 9]` with s a sequence is a List
        // whose first element is that sequence, in tail
        // position as anywhere), and a bracket around a
        // bracket is a vessel holding one vessel. The call
        // inside is still the body's last act.
        const inner = tree.inner;
        if (inner.type === "construct") {
          return yield* this.evalTailRow(inner.items, env, line, site, combine, true);
        }
        if (inner.type === "bracket") {
          const decide = (v: Value): Value =>
            v.type === "fn" || v.type === "void" ? v : { type: "seq", items: [v] };
          const r = yield* this.evalTail(inner, env, line, site, thenCombine(combine, decide));
          return decide(r);
        }
        return yield* this.evalTail(inner, env, line, site, combine);
      }
      case "infix": {
        if (tree.op === "&") {
          const l = yield* this.atSite((yield { tree: tree.left, env: env, line: line }), true, line);
          if (l.type === "void") return VOID; // short-circuit, as in evalInfix
          return yield* this.evalTail(tree.right, env, line, true, combine); // an & operand is a site (V4)
        }
        if (tree.op === "|") {
          const l = (yield { tree: tree.left, env: env, line: line });
          if (l.type === "void") return yield* this.evalTail(tree.right, env, line, site, combine);
          if (l.type !== "fn") return l; // a value on the left wins, the right is not read (V7)
          // A whole function on the left: the right still
          // holds the tail — its answer stands unless it is
          // !_ (then the function) or a function (then !_).
          const decide = (v: Value): Value => (v.type === "void" ? l : v.type === "fn" ? VOID : v);
          const r = yield* this.evalTail(tree.right, env, line, site, thenCombine(combine, decide));
          return decide(r);
        }
        if (tree.op === ";") return yield* this.evalXorTail(tree, env, line, site, combine);
        return (yield { tree: tree, env: env, line: line });
      }
      default:
        return (yield { tree: tree, env: env, line: line });
    }
  }

  /**
   * A row in tail position (V10): a call whose later terms
   * all drop is the tail itself — the terms behind it are
   * !_ or the identity stacked behind it in `f x _`. Walk
   * from the back: the first candidate whose later terms
   * all drop, with no earlier term standing in the row,
   * holds the tail. Otherwise the row folds (foldRow), and
   * when its last term is received by an open mouth on the
   * stack's top, that receiving is the tail call — a row
   * the reader left unsettled (`g s 5`, g defined below)
   * tail-calls exactly as its settled spelling does. The
   * row's other standing terms wait in the combine.
   */
  private *evalTailRow(
    items: readonly Tree[],
    env: Env | undefined,
    line: number,
    site: boolean,
    combine: ((value: Value) => Value) | undefined,
    vessel: boolean,
  ): EvalGen {
    if (items.length === 1) return yield* this.evalTail(items[0] as Tree, env, line, site, combine);
    let ci = -1;
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i] as Tree;
      if (this.isTailCandidate(item)) {
        ci = i;
        break;
      }
      if (item.type !== "unit" && (yield { tree: item, env: env, line: line }).type !== "void") break;
    }
    if (ci >= 0) {
      let clear = true;
      for (const item of items.slice(0, ci)) {
        if ((yield { tree: item, env: env, line: line }).type !== "void") {
          clear = false;
          break;
        }
      }
      if (clear) return yield* this.evalTail(items[ci] as Tree, env, line, site, combine);
    }
    const { stack, fed } = yield* this.foldRow(items.slice(0, -1), env, line, vessel);
    const lastItem = items[items.length - 1] as Tree;
    const last = (yield { tree: lastItem, env: env, line: line });
    const top = stack[stack.length - 1];
    if (top !== undefined && last.type !== "void" && this.hasOpenMouth(top)) {
      stack.pop();
      const decide = (v: Value): Value =>
        this.finishRow(
          [...stack, ...(v.type === "void" ? [] : !vessel && v.type === "seq" ? v.items : [v])],
          vessel,
          true,
        );
      throw new TailCallSignal(top, last, site, thenCombine(combine, decide), this.spreadModeOf(lastItem));
    }
    const lastFed = yield* this.rowStep(stack, last, lastItem, line, vessel);
    return this.finishRow(stack, vessel, fed || lastFed);
  }

  /** `;` in tail position (V10): a void edge drops and the
   *  other side is the tail as it stands; a whole function
   *  or a value on the other edge still leaves the call in
   *  return position, with the xor decision (V7) deferred
   *  to the chain's final answer. */
  private *evalXorTail(tree: Extract<Tree, { type: "infix" }>, env: Env | undefined, line: number, site: boolean, combine?: (value: Value) => Value): EvalGen {
    if (this.isTailCandidate(tree.left)) {
      // The later edge is read first (V10): void drops, a
      // whole function defers the xor decision.
      const r = (yield { tree: tree.right, env: env, line: line });
      if (r.type === "void") return yield* this.evalTail(tree.left, env, line, site, combine);
      if (r.type === "fn") {
        const decide = (v: Value): Value => (v.type === "void" ? r : v.type === "fn" ? VOID : v);
        const l = yield* this.evalTail(tree.left, env, line, site, thenCombine(combine, decide));
        return decide(l);
      }
      return (yield { tree: tree, env: env, line: line }); // a value on the right: no return position
    }
    const l = (yield { tree: tree.left, env: env, line: line });
    if (l.type === "void") return yield* this.evalTail(tree.right, env, line, site, combine);
    const decide = (v: Value): Value => {
      if (v.type === "void") return l;
      const lValue = l.type !== "fn";
      const rValue = v.type !== "fn";
      return lValue === rValue ? VOID : lValue ? l : v;
    };
    const r = yield* this.evalTail(tree.right, env, line, site, thenCombine(combine, decide));
    return decide(r);
  }

  /** Whether a tail call can be found down this tree's
   *  return spine (through brackets, products, and the
   *  right of `&` / `|`, either side of `;`). */
  private isTailCandidate(tree: Tree): boolean {
    switch (tree.type) {
      case "apply":
      case "product":
        return true;
      case "bracket":
        return this.isTailCandidate(tree.inner);
      case "infix":
        if (tree.op === "&" || tree.op === "|") return this.isTailCandidate(tree.right);
        if (tree.op === ";") return this.isTailCandidate(tree.left) || this.isTailCandidate(tree.right);
        return false;
      default:
        return false;
    }
  }

  private unwrapBracket(tree: Tree): Tree {
    return tree.type === "bracket" ? this.unwrapBracket(tree.inner) : tree;
  }

  /** The unit a literal tree carries, when it is the
   *  number family's 0 or 1 written as a literal, in the
   *  Int spelling or the Float spelling (0.0 / 1.0) —
   *  the value decides, so -0, whose value is 0, is the
   *  unit 0 too. The word spellings (0r… / 0b…) are
   *  bit-words on the control side, not the number
   *  family's units, and never answer here; neither
   *  does a 0u… char, whose text is not a number
   *  spelling. */
  private unitLiteralValue(tree: Tree): number | undefined {
    const t = this.unwrapBracket(tree);
    if (t.type !== "literal") return undefined;
    if (/^-?[0-9]+$/u.test(t.text)) {
      const n = BigInt(t.text);
      return n === 0n ? 0 : n === 1n ? 1 : undefined;
    }
    if (/^-?[0-9]+\.[0-9]+$/u.test(t.text)) {
      const v = Number(t.text);
      return v === 0 ? 0 : v === 1 ? 1 : undefined;
    }
    const frac = /^(-?[0-9]+)\/([0-9]+)$/u.exec(t.text);
    if (frac !== null) {
      const num = BigInt(frac[1] as string);
      const den = BigInt(frac[2] as string);
      if (den === 0n) return undefined;
      return num === 0n ? 0 : num === den ? 1 : undefined;
    }
    return undefined;
  }

  /** Whether a tree is a bare literal (any spelling). */
  private isBareLiteral(tree: Tree): boolean {
    return this.unwrapBracket(tree).type === "literal";
  }

  /**
   * The witness of a standalone two-term order comparison
   * (the unit form, 2026-12-06). The standing witness is
   * the left; but in the six unit forms — the unit on the
   * left, a subject expression (not itself a bare
   * literal) on the right — the unit side is a bound, not
   * the subject, and the comparison answers the subject:
   * `0 < x`, `0 > x`, `0 <= x`, `0 >= x` (the unit 0
   * pairs with all four operators) and `1 <= x`, `1 >= x`
   * (the unit 1 pairs only with the inclusive operators).
   * `1 < x` and `1 > x` are NOT unit forms: they keep the
   * left witness, answering 1 when they hold. A subject
   * written on the left already answers itself under the
   * standing witness (`x < 0`, `x >= 1`), so no form
   * with the unit on the right moves. Any other literal
   * bound keeps the left witness (`5 < x` answers 5);
   * both sides units, or a unit beside a bare literal
   * (`0 < 5`, a constant proposition), keeps the left.
   * Chains never reach this helper: the range reading
   * takes them first, so the rule cannot leak into a link.
   */
  private orderWitness(op: string, left: Tree, right: Tree, l: Value, r: Value): Value {
    if (!ORDER_OPS.has(op)) return l;
    const lu = this.unitLiteralValue(left);
    if (lu === undefined) return l;
    if (this.unitLiteralValue(right) !== undefined || this.isBareLiteral(right)) return l;
    // The unit 0 pairs with every order operator; the
    // unit 1 only with the inclusive pair.
    if (lu === 1 && op !== "<=" && op !== ">=") return l;
    return r;
  }

  /**
   * A product in tail position (V10): a call on an edge is
   * the return when every later edge is !_ — the call is
   * held, the later edges are read first. Whole functions
   * on the earlier edges speak only when the called answer
   * is !_ (one function: it stands in; two or more: the
   * called answer stands as it is, R61); a value on an
   * earlier edge ends the return position.
   * `outer` carries the already-read earlier edges of an
   * enclosing product (a bracketed product on the last
   * edge continues the same search).
   */
  private *evalProductTail(items: readonly Tree[], outer: readonly Value[], env: Env | undefined, line: number, site: boolean, combine?: (value: Value) => Value): EvalGen {
    let ci = -1;
    let cu: Tree | undefined;
    for (let i = items.length - 1; i >= 0; i--) {
      const u = this.unwrapBracket(items[i] as Tree);
      if (u.type === "apply" || u.type === "product") {
        ci = i;
        cu = u;
        break;
      }
    }
    if (ci === -1 || cu === undefined) {
      return this.productOf([...outer, ...(yield* this.evalEach(items, env, line))]);
    }
    const later = yield* this.evalEach(items.slice(ci + 1), env, line);
    if (later.some((v) => v.type !== "void")) {
      return this.productOf([...outer, ...(yield* this.evalEach(items, env, line))]);
    }
    const earlier: Value[] = [...outer, ...(yield* this.evalEach(items.slice(0, ci), env, line))];
    const standing = earlier.filter((v) => v.type !== "void");
    if (standing.some((v) => v.type !== "fn")) {
      return this.productOf([...earlier, (yield { tree: items[ci] as Tree, env: env, line: line }), ...later]);
    }
    if (cu.type === "product") {
      return yield* this.evalProductTail(cu.items, earlier, env, line, site, combine);
    }
    if (standing.length === 1) {
      const only = standing[0] as Value;
      const decide = (v: Value): Value => (v.type === "void" ? only : v);
      const value = yield* this.evalTail(items[ci] as Tree, env, line, site, thenCombine(combine, decide));
      return decide(value);
    }
    return yield* this.evalTail(items[ci] as Tree, env, line, site, combine);
  }

  /** Evaluate a block body in tail position (see runBody):
   *  the last row and every branch arm hold the tail — a
   *  taken branch answers its value as it stands, `!_`
   *  included (branch-void-no-fallthrough, 2026-12-31
   *  ruling), so an arm's call is the body's last act
   *  whenever its condition holds. Only a condition that
   *  does not hold moves to the next branch. */
  private *evalBlockTail(body: BlockBody, env: Env | undefined): EvalGen {
    const rows = body.rows;
    if (!rows.some((r) => r.type === "branch")) {
      let result: Value = VOID;
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i] as BlockBody["rows"][number];
        if (row.type !== "row") continue;
        if (i === rows.length - 1) return yield* this.evalTail(row.tree, env, row.line, true); // a row is a site (V8)
        const value = yield* this.atSite((yield { tree: row.tree, env: env, line: row.line }), true, row.line);
        if (value.type === "void") return VOID;
        result = value;
      }
      return result;
    }
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i] as BlockBody["rows"][number];
      const last = i === rows.length - 1;
      if (row.type === "row") {
        // The default row (validated to be last by the reader).
        return last ? yield* this.evalTail(row.tree, env, row.line, false) : (yield { tree: row.tree, env: env, line: row.line });
      }
      const cond = yield* this.atSite((yield { tree: row.cond, env: env, line: row.line }), true, row.line);
      if (cond.type === "void") continue; // a condition that does not hold moves on
      // The taken arm answers as it stands, !_ included:
      // no fall-through to the next branch
      // (branch-void-no-fallthrough).
      return row.value.type === "block"
        ? yield* this.evalBlockTail(row.value, env)
        : yield* this.evalTail(row.value, env, row.line, false);
    }
    return VOID;
  }

  /**
   * Bind a tail call completely, in the caller's place: the
   * same bindings applyValue makes, but only where the call
   * is whole — no partial, no surplus — so the loop can run
   * the callee's body next. Anything else returns undefined
   * and the call runs as usual.
   */
  private bindFull(fnValue: Value, arg: Value, line: number, spreadSeq: SpreadMode): { readonly body: Tree | BlockBody; readonly env: Env } | undefined {
    if (fnValue.type !== "fn" || fnValue.fn.kind !== "lambda") return undefined;
    const f = fnValue.fn;
    const vars = new Map<string, Value>();
    const seatRows = f.rows ?? f.seats;
    if (seatRows !== undefined) {
      const items = this.rowItems(f.bound.length, seatRows, arg, this.canSpread(arg, spreadSeq));
      const bound = [...f.bound, ...items];
      if (bound.length !== seatRows.length) return undefined;
      seatRows.forEach((row, i) => this.bindRow(row, bound[i] as Value, vars));
      return { body: f.body, env: { vars, parent: f.env } };
    }
    if (f.pattern !== undefined) {
      if (arg.type === "range") {
        this.projectRangePattern(f.pattern, arg, vars);
      } else if (arg.type === "struct") {
        this.projectStructPattern(f.pattern, arg.fields, vars);
      } else {
        const items = arg.type === "seq" ? arg.items : arg.type === "str" ? charsOf(arg.text) : arg.type === "pview" ? pviewItems(arg) : [arg];
        this.projectPattern(f.pattern, items, vars);
      }
      return { body: f.body, env: { vars, parent: f.env } };
    }
    if (this.canSpread(arg, spreadSeq) && arg.type === "seq" && f.bound.length === 0 && f.params.length > 1) {
      if (arg.items.length !== f.params.length) return undefined;
      f.params.forEach((param, i) => vars.set(param, arg.items[i] as Value));
      return { body: f.body, env: { vars, parent: f.env } };
    }
    const bound = [...f.bound, arg];
    if (bound.length !== f.params.length) return undefined;
    f.params.forEach((param, i) => vars.set(param, bound[i] as Value));
    return { body: f.body, env: { vars, parent: f.env } };
  }

  /**
   * A structure (§2): fields evaluate in dependency order (they
   * read each other in any order, R133), in an environment where
   * the fields shadow outer names and function fields capture the
   * finished map. A cycle among fields is !_ with a name-cycle
   * notice. Field values are not evaluation sites, so a field can
   * hold a function as it is. A field is a seat
   * (struct-field-void-seat, #313 Q1 ケ, 2026-12-31): a field
   * whose value is !_ keeps its written seat, so the fields
   * behind it do not shift up — `s{a:1/0,b:2} ' 0` is !_ and
   * `s ' 1` is 2. The seat is part of the data: printing shows
   * `[a : !_ b : 2]`, the boundary length counts seats, a slice
   * keeps the seats it walks, and `==` compares seat by seat
   * (an absent seat against an absent seat holds; against a
   * structure without that seat it does not). A structure
   * whose fields are all !_ still stands as its seats; only a
   * rest/slice with no seats at all is !_. This supersedes
   * the 2026-12-06 drop reading for fields (a sequence still
   * drops its void items, R84 — an element is a value, a
   * field is a seat).
   */
  private *evalStruct(
    tree: Extract<Tree, { type: "struct" }>,
    env: Env | undefined,
    line: number,
  ): EvalGen {
    const fields = tree.fields;
    const vars = new Map<string, Value>();
    const fieldEnv: Env = { vars, parent: env };
    // The join's base is read in the outer environment and
    // its fields seed the field scope, so a written field
    // may read a filled key by name; written fields then
    // overwrite their keys in dependency order.
    let baseFields: readonly (readonly [string, Value])[] = [];
    if (tree.spread !== undefined) {
      const base = yield { tree: tree.spread, env: env, line: line };
      if (base.type === "struct") {
        baseFields = base.fields;
        for (const [k, v] of baseFields) vars.set(k, v);
      }
    }
    const names = new Set(fields.map((f) => f.name));
    const deps = new Map<string, string[]>();
    for (const f of fields) {
      const refs = new Set<string>();
      collectFieldRefs(f.value, refs);
      deps.set(f.name, [...refs].filter((r) => names.has(r) && r !== f.name));
    }
    const done = new Set<string>();
    const order: string[] = [];
    const cyclic = new Set<string>();
    const visit = (name: string, path: string[]): void => {
      if (done.has(name)) return;
      if (path.includes(name)) {
        for (const n of path.slice(path.indexOf(name))) cyclic.add(n);
        return;
      }
      for (const dep of deps.get(name) ?? []) visit(dep, [...path, name]);
      done.add(name);
      order.push(name);
    };
    for (const f of fields) visit(f.name, []);
    const byName = new Map(fields.map((f) => [f.name, f]));
    for (const name of order) {
      if (cyclic.has(name)) {
        vars.set(name, VOID);
        this.notice(line, "name-cycle");
      } else {
        vars.set(name, (yield { tree: (byName.get(name) as { value: Tree }).value, env: fieldEnv, line: line }));
      }
    }
    // The struct join: the order in the bracket states
    // the seat (struct-join-order-seat, 2026-12-31, on
    // the 2026-12-30 ruling). Fields first, spread last
    // (`[foo:v this~]`) makes a new structure: the written
    // rows win — a written field whose value is !_ wins
    // as absence, its seat standing and the base not
    // filling that key (struct-field-void-seat) — and the
    // spread base fills only the keys not written, in
    // the base's own order, after the written fields; the
    // base binding is left as it was. Spread first,
    // fields after (`[this~ foo:5]`) is the overwrite
    // seat: the base's seats keep their order, a written
    // key overwrites its seat in place (void included, as
    // an absent seat), a new key stands after the base's
    // seats, and the joined structure is written back to
    // the base name's place — the nearest environment
    // binding, else the definition cell, inside a
    // function block and outside it alike. The rewriting
    // spelling (`this~[foo:99]~`) writes back the same
    // way with the written fields first. A base that is
    // not a structure (or is !_) fills nothing; the
    // written fields stand. A base that is not a name has
    // no place to write back to: the joined structure is
    // answered and the seat is named
    // (struct-join-order-seat spread-first,
    // struct-join-both-spread for the rewriting spelling).
    // Writing to a place itself is the address seat
    // (`$... # ...`), a different seat.
    const writtenNames = new Set(fields.map((f) => f.name));
    const written = fields.map((f) => [f.name, vars.get(f.name) ?? VOID] as const);
    // Every written seat stands, !_ values included
    // (struct-field-void-seat); filled seats keep theirs.
    const live = tree.spreadFirst === true
      ? [
          ...baseFields.map(([k, v]) =>
            writtenNames.has(k) ? [k, vars.get(k) ?? VOID] as const : [k, v] as const),
          ...written.filter(([k]) => !baseFields.some(([bk]) => bk === k)),
        ]
      : [
          ...written,
          ...baseFields.filter(([k]) => !writtenNames.has(k)),
        ];
    if (live.length === 0) return VOID; // no seats at all
    const joined: Value = { type: "struct", fields: live };
    if (tree.mutate === true && tree.spread !== undefined) {
      if (tree.spread.type === "name") {
        const name = tree.spread.text;
        let placed = false;
        for (let e = env; e !== undefined; e = e.parent) {
          if (e.vars.has(name)) {
            (e.vars as Map<string, Value>).set(name, joined);
            placed = true;
            break;
          }
        }
        if (!placed) {
          const cell = this.defs.get(name);
          if (cell !== undefined) {
            cell.value = joined;
            cell.state = "done";
            placed = true;
          }
        }
        if (!placed) {
          this.notice(line, tree.spreadFirst === true
            ? "struct-join-order-seat" : "struct-join-both-spread");
        }
      } else {
        this.notice(line, tree.spreadFirst === true
          ? "struct-join-order-seat" : "struct-join-both-spread");
      }
    }
    return joined;
  }

  /**
   * A block body (V8). With no branches it is a procedure
   * (`l1 & … & ln`): a `!_` row stops it, the last row's value is
   * returned. With branches it chooses: the first branch whose
   * condition holds answers its value as it stands — a `!_`
   * value does not fall through to the next branch
   * (branch-void-no-fallthrough, 2026-12-31 ruling: `x < 3 :
   * x / 0` over a default `7` answers `!_`, never `7`); a
   * condition that does not hold (itself `!_`) moves to the
   * next branch, and a trailing bare row is the default.
   */
  private *evalBlock(body: BlockBody, env: Env | undefined): EvalGen {
    const rows = body.rows;
    if (!rows.some((r) => r.type === "branch")) {
      let result: Value = VOID;
      for (const row of rows) {
        if (row.type !== "row") continue;
        const value = yield* this.atSite((yield { tree: row.tree, env: env, line: row.line }), true, row.line);
        if (value.type === "void") return VOID;
        result = value;
      }
      return result;
    }
    for (const row of rows) {
      if (row.type === "row") {
        // The default row (validated to be last by the reader).
        return (yield { tree: row.tree, env: env, line: row.line });
      }
      const cond = yield* this.atSite((yield { tree: row.cond, env: env, line: row.line }), true, row.line);
      if (cond.type === "void") continue; // a condition that does not hold moves on
      // The taken arm answers as it stands, !_ included
      // (branch-void-no-fallthrough).
      return row.value.type === "block"
        ? yield* this.evalBlock(row.value, env)
        : (yield { tree: row.value, env: env, line: row.line });
    }
    return VOID;
  }

  private *pointfreeValue(
    tree: Extract<Tree, { type: "pointfree" }>,
    env: Env | undefined,
    line: number,
    map: boolean,
  ): EvalGen {
    if (RANGE_FAMILY.has(tree.op)) {
      // A range point-free is a plain two-argument function (R32).
      if (map && tree.args.length === 0) {
        throw new SignNotYetError(line, `a two-argument [${tree.op},] cannot map`);
      }
      const fixed = tree.args.length === 0 ? undefined : (yield { tree: tree.args[0] as Tree, env: env, line: line });
      return {
        type: "fn",
        fn: {
          kind: "rangeFn",
          op: tree.op,
          left: tree.missing === "right" ? fixed : undefined,
          right: tree.missing === "left" ? fixed : undefined,
          map,
        },
      };
    }
    if (tree.op === "#") {
      // [place #] / [place #,]: the single-write arrow
      // with its place fixed; the map form loops over
      // the row it is handed, one `#` per element —
      // the loop is the map's, never `#`'s own
      // (designer correction, 2026-12-16).
      if (tree.args.length === 0 || tree.missing !== "right") {
        throw new SignNotYetError(line, "point-free [# …] without its place fixed on the left");
      }
      const fixed = (yield { tree: tree.args[0] as Tree, env: env, line: line });
      return { type: "fn", fn: { kind: "pointfree", op: "#", fixed, missing: "right", map } };
    }
    if (!ARITHMETIC.has(tree.op) && !COMPARISONS.has(tree.op) && !BIT_OPS.has(tree.op) && tree.op !== "'") {
      throw new SignNotYetError(line, `point-free [${tree.op} …]`);
    }
    if (tree.op === "'") throw new SignNotYetError(line, "get point-free [' …] is the vessel piece (V12)");
    if (tree.args.length === 0) {
      if (tree.op === "<<" || tree.op === ">>" || tree.op === "!=" || tree.op === "!==") {
        // The non-folding two-argument operators (R32): a bare
        // [<<] / [>>] is a plain two-argument function, filled
        // left then right — and so are the negation selectors
        // [!=] / [!==], which the reader counts as plain
        // two-argument forms too.
        if (map) throw new SignNotYetError(line, `a two-argument [${tree.op},] cannot map`);
        return { type: "fn", fn: { kind: "pointfree", op: tree.op, fixed: undefined, missing: "right", map } };
      }
      if (!ARITHMETIC.has(tree.op) && !COMPARISONS.has(tree.op) && !BIT_OPS.has(tree.op)) {
        throw new SignNotYetError(line, `bare [${tree.op}]`);
      }
      return { type: "fn", fn: { kind: "fold", op: tree.op } };
    }
    const fixedTree = tree.args[0] as Tree;
    const fixed = (yield { tree: fixedTree, env: env, line: line });
    // The unit mark (2026-12-06): the record below
    // carries only the fixed VALUE, which cannot tell
    // a unit literal from a name that happens to hold
    // 0 — so the mark is taken here, where the
    // spelling still stands. A core whose fixed side
    // is the left operand and was written as the unit
    // literal, in a form the unit pairs with (the
    // unit 0 with every order operator, the unit 1
    // only with the inclusive pair — orderWitness's
    // own pairing), is a unit form and answers its
    // subject, exactly as the infix spelling does.
    const unit = tree.missing === "right" && ORDER_OPS.has(tree.op)
      ? this.unitLiteralValue(fixedTree)
      : undefined;
    const unitForm = unit !== undefined && (unit === 0 || tree.op === "<=" || tree.op === ">=");
    return {
      type: "fn",
      fn: {
        kind: "pointfree",
        op: tree.op,
        fixed,
        missing: tree.missing,
        map,
        ...(unitForm ? { unitForm: true } : {}),
      },
    };
  }

  private *evalMarked(tree: Extract<Tree, { type: "marked" }>, env: Env | undefined, line: number): EvalGen {
    const marks = tree.marks.join(" ");
    if (marks === ",map") {
      if (tree.core.type !== "pointfree") throw new SignNotYetError(line, "map mark on a non-point-free core");
      return yield* this.pointfreeValue(tree.core, env, line, true);
    }
    if (tree.marks.length === 1 && tree.marks[0] === "#") {
      return (yield { tree: tree.core, env: env, line: line }); // export mark: the value is the core's
    }
    if (tree.marks.length === 1 && tree.marks[0] === "||") {
      // Boundary norm (2026-12-25, Lambek Boundary.lean
      // 3085f72/e32244b; surface ruling 2026-12-26, leak
      // fix 2026-12-28): the internal boundary descriptor
      // is [length, forward-continuity, backward-continuity,
      // result-present] -- the SPU length/result registers
      // as one VM-internal cell -- but the surface answer
      // is the length alone, an Int. The descriptor's
      // other fields are not surface-readable
      // (boundary-descriptor-surface-leak, closed here:
      // ||[1 2]|| ' 3 is !_ and [+] ||[1 2]|| is 2, never
      // the descriptor vessel). The proof forces: ||!_||
      // is absent, its surface !_ (length contribution 0,
      // the adjacency identity); ||[]|| is present, length
      // 0; ||0|| is present, one seat; adjacency adds
      // lengths (the inside coproduct already
      // concatenates, !_ terms drop). Only the proved
      // range is implemented; a function / address inside
      // is named not-yet, not guessed.
      const descriptor = (length: number): Value =>
        ({ type: "int", value: BigInt(length) });
      // `[]` inside the norm is the empty vessel, not the
      // identity function it is at an ordinary seat.
      if (tree.core.type === "literal" && tree.core.text === "[]") {
        return descriptor(0);
      }
      const value = (yield { tree: tree.core, env: env, line: line });
      switch (value.type) {
        case "void": return VOID;
        case "seq": return descriptor(value.items.length);
        case "str": return descriptor([...value.text].length);
        case "struct": return descriptor(value.fields.length);
        case "pview": return descriptor(value.count);
        case "range": {
          const { terms, complete } = this.enumerate(value, RANGE_CAP);
          return complete ? descriptor(terms.length) : VOID;
        }
        case "int": case "uint": case "float": case "rat": case "char":
        case "place":
          return descriptor(1);
        default:
          throw new SignNotYetError(line, "boundary norm ||x|| of a function/address (outside the proved range)");
      }
    }
    if (tree.marks.length === 1 && tree.marks[0] === "-") {
      // Prefix negation (V5): only cores the arithmetic line covers.
      const core = tree.core;
      if (core.type === "unit") return VOID; // -_ : id with an operator on it, no solution (R87)
      // -x is sign inversion (designer, 2026-12-13), whether x
      // is a mouth or a definition name; -3 reads as the
      // negative literal in the reader.
      const value = (yield { tree: core, env: env, line: line });
      if (value.type === "void") return VOID; // the unary row of the void table: no surviving side, !_ in gives !_ out
      if (value.type === "fn") return VOID; // an operator straight on a function: no solution (R87)
      if (value.type === "place") {
        // An address has no negative: the address domain has
        // no such arrow (R62).
        this.notice(line, "address-without-arrow");
        return CARRIED;
      }
      if (value.type === "char") return { type: "int", value: -BigInt(value.code) };
      if (value.type === "float") return { type: "float", value: -value.value };
      if (value.type === "rat") return mkRat(-value.num, value.den);
      if (value.type === "uint") return this.uint(-value.value); // negation in the ring stays a UInt
      if (value.type !== "int") throw new SignNotYetError(line, "negation of a sequence (no reading; V6)");
      return this.int(line, -value.value);
    }
    if (tree.marks.length === 1 && tree.marks[0] === "!!") {
      // Bit-not: over Int and chars, in the 64-bit width.
      const value = (yield { tree: tree.core, env: env, line: line });
      if (value.type === "void") return VOID; // the unary row, as at negation: !_ in gives !_ out
      if (value.type === "place") {
        // An address's bits, unsigned (R62) — but the
        // complemented bits are a place birth like any
        // other, and the boundary rule gates it: off the
        // width's grid, the answer is the carried !_.
        const at = (~value.at) & ADDR_MASK;
        if (at % BigInt(value.width) !== 0n) { this.notice(line, "no-operation"); return CARRIED; }
        return { type: "place", at, width: value.width };
      }
      if (value.type === "uint") return this.uint(~value.value); // a UInt's bit-not stays in the word
      if (value.type === "int") return this.int(line, ~value.value);
      if (value.type === "char") return this.int(line, ~BigInt(value.code));
      throw new SignNotYetError(line, "bit-not of a non-number");
    }
    if (tree.marks.length === 1 && (tree.marks[0] === "~" || tree.marks[0] === "_~")) {
      // Spread (R51): the core's value flows into the row — a
      // sequence spreads over the mouths / the construct, anything
      // else is one element. A string spreads into its chars.
      // (As a `'` key the same tree is read literally in evalGet
      // and never reaches here.)
      const value = (yield { tree: tree.core, env: env, line: line });
      if (value.type === "range") {
        // Postfix ~ fires the range iterator on the spot
        // (designer, 2026-12-13): a finite range answers its
        // terms; an open (infinite) one has no end to fire to,
        // so the greedy firing is !_ — a contradiction, not a hang.
        const { terms, complete } = this.enumerate(value, RANGE_CAP);
        if (!complete) return VOID;
        const items = terms.map((t) => rangeTerm(value, t));
        return items.length === 0 ? VOID : items.length === 1 ? (items[0] as Value) : { type: "seq", items };
      }
      if (value.type !== "str") return value;
      const chars = charsOf(value.text);
      if (chars.length === 0) return VOID;
      if (chars.length === 1) return chars[0] as Value;
      return { type: "seq", items: chars };
    }
    if (tree.marks[0] === "$") {
      // The address of a function (R49/R99): `$` on the passing
      // side turns a function into a value that can travel.
      // On an address it is the same address (μ); on anything
      // else it is !_ with a notice — no address is made.
      // `$`, `@` and `#` are three faces of one relation —
      // the binding between an address and its content — as
      // power, root and log are three faces of b^e = x
      // (2026-12-06): `$` names a function by an address, `@`
      // (below) lowers an address back to its content, and
      // `#` (in evalInfix) establishes the binding by
      // writing. A void on any face means the relation does
      // not stand, and every face answers !_ — on this face,
      // the !_ with its notice above.
      const inner = tree.marks.length === 1
        ? (yield { tree: tree.core, env: env, line: line })
        : (yield { tree: { ...tree, marks: tree.marks.slice(1) }, env: env, line: line });
      if (inner.type === "fn") return { type: "addr", target: inner, key: this.valueKey(inner, new Set()) };
      if (inner.type === "addr") return inner; // $$inc is $inc (μ)
      this.notice(line, "dollar-non-function");
      return VOID;
    }
    if (tree.marks[0] === "@") {
      // `@` lowers an address back to the function it points at.
      // The remaining marks (a written `$` under the `@`) are read
      // first, so `@$inc` works as written.
      const inner = tree.marks.length === 1
        ? (yield { tree: tree.core, env: env, line: line })
        : (yield { tree: { ...tree, marks: tree.marks.slice(1) }, env: env, line: line });
      if (inner.type === "addr") return inner.target;
      if (inner.type === "void") return VOID; // @_ of a !_ is !_ (R78) — named by the one-relation rule stated at `$` above: no binding stands at a void address, so there is nothing to lower
      if (inner.type === "place") {
        // `@[place]` input: a single read of one word,
        // the mirror of `#`'s single write — it does
        // not read a row or a stream whole; reading
        // many words loops by recursion or map, one
        // read each turn (designer correction,
        // 2026-12-16). A host-bound device answers its
        // word; unbound, the content is the hardware
        // side's, as with a get.
        const bound = this.deviceAt(inner.at, inner.width);
        if (bound !== undefined) {
          const word = bound.device.readWord(bound.index);
          return word === undefined ? VOID : { type: "int", value: word };
        }
        throw new SignNotYetError(line, "the content beyond an address (read by the hardware side; V12)");
      }
      throw new SignNotYetError(line, "@ of a value that is not an address");
    }
    throw new SignNotYetError(line, `marks ${marks} (!, !! … are V12)`);
  }

  /**
   * Projection with a literal key (R26): a bare name is a field
   * name (never read from the name table), a literal integer is a
   * position (negative counts from the back; a structure's
   * positions are its fields in written order, R115). A missing
   * field, a name key on a fieldless thing, and a position outside
   * are `!_`. A value that is neither a List nor a structure reads
   * as a List of length 1; `!_` reads as length 0; the key `_`
   * names no field anywhere.
   */
  /** A literal key of `'` (R26): a field name, a position, or a range. */
  private readKey(
    keyTree: Tree,
    line: number,
  ): { kind: "name"; name: string } | { kind: "pos"; at: number } | { kind: "one"; at: number } | { kind: "slice"; from: number; to: number | undefined } {
    const intOf = (t: Tree): number | undefined =>
      t.type === "literal" && /^-?\d+$/u.test(t.text) ? Number(t.text) : undefined;
    if (keyTree.type === "name") return { kind: "name", name: keyTree.text };
    const pos = intOf(keyTree);
    if (pos !== undefined) return { kind: "pos", at: pos };
    if (keyTree.type === "marked" && keyTree.marks.length === 1) {
      const k = intOf(keyTree.core);
      if (k !== undefined && keyTree.marks[0] === "_~") return { kind: "slice", from: k, to: undefined }; // k~ : k to the end
      if (k !== undefined && keyTree.marks[0] === "~") return { kind: "one", at: k }; // ~k : the slice of position k alone (R79)
    }
    if (keyTree.type === "bracket") {
      const inner = keyTree.inner;
      const innerPos = intOf(inner);
      if (innerPos !== undefined) return { kind: "one", at: innerPos }; // [k] : the same key as ~k (R79)
      if (inner.type === "infix" && inner.op === "~") {
        const a = intOf(inner.left);
        const b = intOf(inner.right);
        if (a !== undefined && b !== undefined) return { kind: "slice", from: a, to: b }; // [a ~ b]
      }
      if (inner.type === "marked") return this.readKey(inner, line); // [k~], [~k]
    }
    throw new SignNotYetError(line, "this key of `'` (only literal keys are read here, R26)");
  }

  /**
   * The `~k` / `[k]` key (R79): the slice of one position,
   * kept as a vessel — a List gives a List of one, a
   * structure a structure of one field, a scalar (which
   * reads as a List of length 1) itself. Outside the
   * position is !_.
   */
  private sliceOne(target: Value, at: number, line: number): Value {
    const pick = (length: number): number | undefined => {
      const i = at < 0 ? length + at : at;
      return i >= 0 && i < length ? i : undefined;
    };
    if (target.type === "seq") {
      const i = pick(target.items.length);
      return i === undefined ? VOID : { type: "seq", items: [target.items[i] as Value] };
    }
    if (target.type === "struct") {
      const i = pick(target.fields.length);
      return i === undefined ? VOID : { type: "struct", fields: [target.fields[i] as readonly [string, Value]] };
    }
    if (target.type === "range") {
      if (at >= 0) {
        const term = this.termAt(target, at);
        return term === undefined ? VOID : { type: "seq", items: [rangeTerm(target, term)] };
      }
      const { terms, complete } = this.enumerate(target, RANGE_CAP);
      if (!complete) return VOID;
      const i = terms.length + at;
      return i < 0 ? VOID : { type: "seq", items: [rangeTerm(target, terms[i] as bigint)] };
    }
    if (target.type === "str") {
      // As with a length-1 slice of a string: the char itself.
      const chars = charsOf(target.text);
      const i = pick(chars.length);
      return i === undefined ? VOID : (chars[i] as Value);
    }
    // A scalar (an address too) reads as a List of length 1.
    return pick(1) === undefined ? VOID : target;
  }

  /** The indices a slice walks: from `from` toward `to` (to the
   *  end when `to` is undefined), in the direction the positions
   *  give — a descending range walks downward. */
  private sliceIndices(length: number, from: number, to: number | undefined, line: number, limit = Number.POSITIVE_INFINITY): number[] {
    const norm = (p: number): number => (p < 0 ? length + p : p);
    const start = norm(from);
    if (start < 0 || start >= length) return [];
    const end = to === undefined ? length - 1 : norm(to);
    const step = end >= start ? 1 : -1;
    const indices: number[] = [];
    for (let i = start; i >= 0 && i < length; i += step) {
      indices.push(i);
      if (indices.length > limit) {
        throw new SignNotYetError(line, "a slice this large is not materialized in this subset");
      }
      if (i === end) break;
    }
    return indices;
  }

  /** The slice from..to (inclusive; to undefined = to the end). */
  private slice(target: Value, from: number, to: number | undefined, line: number): Value {
    if (target.type === "seq") {
      const idx = this.sliceIndices(target.items.length, from, to, line);
      if (idx.length === 0) return VOID; // an empty slice is !_
      const items = idx.map((i) => target.items[i] as Value);
      if (items.length !== 1) return { type: "seq", items };
      // A length-1 slice of a scalar element is the element
      // (the empty-record seed `(push [0] 0) ' 1~` is the
      // scalar 0), but a length-1 slice whose element is
      // itself a vessel keeps its 段: the tail of a list of
      // cells, `cells ' 1~` with one cell left, is the
      // one-cell list, not the cell — collapsing it made
      // the next `cells ' 0` read the cell's head.
      const only = items[0] as Value;
      return only.type === "seq" || only.type === "struct" || only.type === "fn" ||
        only.type === "str" || only.type === "range" || only.type === "pview" || only.type === "addr"
        ? { type: "seq", items }
        : only;
    }
    if (target.type === "struct") {
      const idx = this.sliceIndices(target.fields.length, from, to, line);
      if (idx.length === 0) return VOID;
      // A structure's slice keeps the field names, even at length 1 (§3.7).
      return { type: "struct", fields: idx.map((i) => target.fields[i] as readonly [string, Value]) };
    }
    if (target.type === "range") {
      // A range reads as its numbers, in its own direction,
      // pulled lazily only as far as the key reaches.
      const needFull = to === undefined || from < 0 || (to !== undefined && to < 0);
      // A bounded slice pulls only as far as its result can
      // stand: past RANGE_CAP result terms the answer is
      // !_ (the materialization bound), decided without
      // walking to a far bound. A slice needing the end
      // enumerates whole and an incomplete walk (past the
      // bound, or open) is !_ -- never the truncated terms
      // read as if they were the range.
      const maxCount = needFull ? RANGE_CAP + 1
        : Math.min(Math.max(from, to as number),
            Math.min(from, to as number) + RANGE_CAP) + 1;
      const { terms, complete } = this.enumerate(target, maxCount);
      if (needFull && !complete) return VOID;
      const asValues = terms.map((t) => rangeTerm(target, t));
      let idx: number[];
      try {
        idx = this.sliceIndices(asValues.length, from, to, line, RANGE_CAP);
      } catch {
        return VOID; // result past the materialization bound
      }
      if (idx.length === 0) return VOID;
      const items = idx.map((i) => asValues[i] as Value);
      return items.length === 1 ? (items[0] as Value) : { type: "seq", items };
    }
    if (target.type === "str") {
      // A string is a List of chars: a slice is a string again,
      // and a length-1 slice is the char itself.
      const chars = charsOf(target.text);
      const idx = this.sliceIndices(chars.length, from, to, line);
      if (idx.length === 0) return VOID;
      if (idx.length === 1) return chars[idx[0] as number] as Value;
      return {
        type: "str",
        text: idx.map((i) => String.fromCodePoint((chars[i] as { code: number }).code)).join(""),
      };
    }
    if (target.type === "int") {
      return this.sliceIndices(1, from, to, line).length === 0 ? VOID : target; // a scalar reads as length 1
    }
    return VOID;
  }

  /**
   * The range family (§3.7): `a ~ b` is the interval from a to b;
   * `a ~+ d`, `a ~- d`, `a ~* r`, `a ~/ r`, `a ~^ e` are open
   * progressions (lazy sequences) stepping by the operation with
   * the right operand. A following `~ end` caps a progression;
   * a stepped operator on a range re-steps it, keeping its end.
   * The birth follows the start: a Char start makes a range of
   * chars. The right operand is only ever read by code — an
   * Int by its value, a Char by its code point — whether it
   * stands as the end (a bound) or as a step (a count of code
   * steps), so `(\a ~ 101)` is a char range ending at code 101
   * and `(97 ~ \e)` an Int range bounded by \e's code.
   * Every written seat must stand (range-end-void, #313 Q1
   * ク, 2026-12-31): a !_ start, a !_ step, and a !_ end
   * each leave the range expression unestablished, and the
   * whole is !_ — `(5 ~ (1/0)) ' 0` is !_, never 5. The cap
   * seat is written the same way whether it caps an
   * interval, a stepped progression, or a range already
   * standing, and the point-free spelling settles the same.
   * An open progression written without an end seat
   * (`5 ~+ 1`) is a different writing and stands as before:
   * no seat is not a seat answered !_. This supersedes the
   * 2026-12-06 reading where a !_ end left the descriptor
   * open.
   */
  private rangeInfix(op: string, l: Value, r: Value, line: number): Value {
    if (l.type === "void") return VOID; // a !_ start: no descriptor stands
    if (r.type === "void") return VOID; // a !_ end/step seat: the range does not stand
    const codeOf = (v: Value): bigint | undefined =>
      v.type === "int" || v.type === "uint" ? v.value : v.type === "char" ? BigInt(v.code) : undefined;
    const rc = codeOf(r);
    if (rc !== undefined) {
      // A UInt is read by its word, so it stands as a number
      // here: a UInt start is an Int-born range over the
      // word's value (the birth follows the start, and a
      // UInt is not a Char).
      if (op === "~") {
        if (l.type === "range") return mkRange(l.start, l.op, l.param, rc, l.elem);
        if (l.type === "char") return mkRange(BigInt(l.code), "~", 1n, rc, "char");
        if (l.type === "int" || l.type === "uint") return mkRange(l.value, "~", 1n, rc, "int");
      } else {
        if (l.type === "range") return mkRange(l.start, op, rc, l.end, l.elem);
        if (l.type === "char") return mkRange(BigInt(l.code), op, rc, undefined, "char");
        if (l.type === "int" || l.type === "uint") return mkRange(l.value, op, rc, undefined, "int");
      }
    }
    throw new SignNotYetError(line, "a range over values with no code (V12)");
  }

  /** The next number of a progression, or undefined where the
   *  step has no arrow (overflow, division by zero, …). In a
   *  char range a step onto a code no char can stand for (past
   *  the code space, or in the surrogate gap) has no arrow
   *  either, so the walk ends there, as an Int walk ends at
   *  its overflow. */
  private rangeNext(range: RangeValue, cur: bigint): bigint | undefined {
    const fits = (v: bigint): bigint | undefined => (v >= INT_MIN && v <= INT_MAX ? v : undefined);
    let next: bigint | undefined;
    switch (range.op) {
      case "~":
        next = cur + ((range.end as bigint) >= range.start ? 1n : -1n);
        break;
      case "~+":
        next = fits(cur + range.param);
        break;
      case "~-":
        next = fits(cur - range.param);
        break;
      case "~*":
        next = fits(cur * range.param);
        break;
      case "~/":
        next = range.param === 0n ? undefined : cur / range.param;
        break;
      case "~^": {
        if (range.param < 0n) return undefined;
        if (cur >= -1n && cur <= 1n) {
          if (cur === 0n) return range.param === 0n ? 1n : 0n;
          if (cur === 1n) return 1n;
          return range.param % 2n === 0n ? 1n : -1n;
        }
        if (range.param > 64n) return undefined; // certainly past 64-bit
        next = fits(cur ** range.param);
        break;
      }
      default:
        return undefined;
    }
    if (next !== undefined && range.elem === "char" && !isCharCode(next)) return undefined;
    return next;
  }

  /** Whether a number has stepped past the range's end. */
  private rangeCrossed(range: RangeValue, term: bigint): boolean {
    if (range.end === undefined) return false;
    return range.end >= range.start ? term > range.end : term < range.end;
  }

  /**
   * The numbers of a progression, pulled lazily up to maxCount.
   * `complete` is false when the count cut the walk (an open
   * sequence, or one too long to hold). The walk also stops at a
   * fixed point and where the step has no arrow.
   */
  private enumerate(range: RangeValue, maxCount: number): { terms: bigint[]; complete: boolean } {
    const terms: bigint[] = [];
    let cur = range.start;
    for (;;) {
      if (this.rangeCrossed(range, cur)) return { terms, complete: true };
      terms.push(cur);
      const next = this.rangeNext(range, cur);
      if (next === undefined || next === cur) return { terms, complete: true };
      if (terms.length >= maxCount) {
        // At the bound exactly, look one step: a range
        // ending here is complete (the bound is inclusive),
        // one with a further term is cut.
        return { terms, complete: this.rangeCrossed(range, next) };
      }
      cur = next;
    }
  }

  /** The number at a position of a progression, or undefined. */
  private termAt(range: RangeValue, index: number): bigint | undefined {
    if (index < 0 || index > 1000000) return undefined;
    let cur = range.start;
    for (let i = 0; ; i += 1) {
      if (this.rangeCrossed(range, cur)) return undefined;
      if (i === index) return cur;
      const next = this.rangeNext(range, cur);
      if (next === undefined || next === cur) return undefined;
      cur = next;
    }
  }

  /**
   * A comparison fold (R31): `[<]` / `[<=]` are min, `[>]` /
   * `[>=]` are max — the extreme value itself, not a witness —
   * and `[==]` / `[=]` give the common value when all terms are
   * equal, else `!_`. A `!_` term is the unit of a comparison
   * and drops out. The fold's seat is its own: `[=]` here is
   * the common-value fold (deep), not the infix scalar seat
   * (eq-scalar-seat); whether the fold follows the infix seat
   * is the named open eq-scalar-seat-fold — the compiled
   * stage's `[=]` reads word identity (the recursion-copy
   * probes stand on it), so the fold's three readings are
   * measured and named, not silently unified here.
   */
  private foldCompare(op: string, items: readonly Value[], line: number): Value {
    let acc: Value | undefined;
    for (const item of items) {
      if (item.type === "void") continue;
      if (acc === undefined) { acc = item; continue; }
      if (op === "==" || op === "=") {
        if (!this.deepEqual(acc, item)) return VOID;
      } else {
        const cmp = this.orderOf(acc, item, line);
        if ((op === "<" || op === "<=") ? cmp > 0 : cmp < 0) acc = item;
      }
    }
    return acc ?? VOID;
  }

  /** The magnitude a value orders by, where it has one:
   *  an Int by its signed value, a UInt by its unsigned
   *  word, a Char by its code — the one magnitude `=`
   *  already compares a char beside an Int by, and the
   *  code a range bound is read by. A sign code held as
   *  an Int therefore stands beside the Char bounds
   *  `0u30 <= n <= 0u39` it is tested against. */
  private magnitudeOf(v: Value): bigint | undefined {
    return v.type === "int" || v.type === "uint" ? v.value : v.type === "char" ? BigInt(v.code) : undefined;
  }

  /** The order of two values (-1, 0, 1) where they have one. */
  private orderOf(a: Value, b: Value, line: number): number {
    const ma = this.magnitudeOf(a);
    const mb = this.magnitudeOf(b);
    if (ma !== undefined && mb !== undefined) return ma < mb ? -1 : ma > mb ? 1 : 0;
    if (a.type === "place" && b.type === "place") return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; // addresses order unsigned (R62)
    if (a.type === "str" && b.type === "str") return compareText(a.text, b.text);
    const ra = ratOf(a); const rb = ratOf(b);
    if ((a.type === "rat" || b.type === "rat") && ra !== undefined && rb !== undefined) {
      const x = ra.num * rb.den; const y = rb.num * ra.den;
      return x < y ? -1 : x > y ? 1 : 0;
    }
    if (a.type === "float" || b.type === "float") {
      const na = numOf(a);
      const nb = numOf(b);
      if (na !== undefined && nb !== undefined) return na < nb ? -1 : na > nb ? 1 : 0;
    }
    throw new SignNotYetError(line, "a comparison fold over values with no common order");
  }

  private *evalGet(tree: Extract<Tree, { type: "infix" }>, env: Env | undefined, line: number): EvalGen {
    const target = (yield { tree: tree.left, env: env, line: line });
    const keyTree = tree.right;
    if (keyTree.type === "unit") return VOID; // the key `_` (R26)
    // The dynamic keys (designer, 2026-12-11): the
    // reader marks a bare mouth's name in key position
    // `dynpos` — a number is not received by reference,
    // so it is a position — and `k~` over a whole-vessel
    // binding `dynname` — the name, received by
    // reference and peeled one stage, is the field
    // name. A dynamic position that is not an Int, and
    // a dynamic name that is not text (a string, a
    // char, a sequence of chars — what `[~k]` receives
    // for `` `x` `` / `` `xy` `` / `[\x \y]`), name no
    // place: `!_`, as an absent field or an outside
    // position is. From here the key is the literal
    // key it resolved to.
    let key: ReturnType<Evaluator["readKey"]>;
    if (
      keyTree.type === "marked" &&
      keyTree.marks.length === 1 &&
      (keyTree.marks[0] === "dynpos" || keyTree.marks[0] === "dynname")
    ) {
      const keyValue = (yield { tree: keyTree.core, env: env, line: line });
      if (keyTree.marks[0] === "dynpos") {
        if (keyValue.type !== "int") return VOID;
        const at = keyValue.value > 2147483647n
          ? 2147483647
          : keyValue.value < -2147483648n
            ? -2147483648
            : Number(keyValue.value);
        key = { kind: "pos", at };
      } else {
        const text = keyValue.type === "str"
          ? keyValue.text
          : keyValue.type === "char"
            ? String.fromCodePoint(keyValue.code)
            : keyValue.type === "seq" && keyValue.items.every((item) => item.type === "char")
              ? keyValue.items.map((item) => String.fromCodePoint((item as { code: number }).code)).join("")
              : undefined;
        if (text === undefined) return VOID;
        key = { kind: "name", name: text };
      }
    } else if (keyTree.type === "bracket" && keyTree.inner.type === "infix" && keyTree.inner.op === "~") {
      // A slice key with computed bounds, `s ' [i ~ j]`:
      // the bounds are positions, read as the dynamic
      // position is — an Int bound names its place, a
      // bound that is not an Int names no place (`!_`,
      // as an outside position is). Literal bounds take
      // this same road and answer as the literal key did.
      const from = (yield { tree: keyTree.inner.left, env: env, line: line });
      const to = (yield { tree: keyTree.inner.right, env: env, line: line });
      if (from.type !== "int" || to.type !== "int") return VOID;
      const clamp = (n: bigint): number =>
        n > 2147483647n ? 2147483647 : n < -2147483648n ? -2147483648 : Number(n);
      key = { kind: "slice", from: clamp(from.value), to: clamp(to.value) };
    } else if (
      keyTree.type === "bracket" &&
      ((keyTree.inner.type === "pointfree" && keyTree.inner.op === "~" && keyTree.inner.args.length === 1) ||
        keyTree.inner.type === "name")
    ) {
      // The computed one-position and open-slice keys:
      // `s ' [i]` is the slice of position i alone (R79),
      // `s ' [i ~]` the slice from i to the end — the
      // bound read as a dynamic position is.
      const open = keyTree.inner.type === "pointfree";
      const boundTree = open
        ? ((keyTree.inner as Extract<Tree, { type: "pointfree" }>).args[0] as Tree)
        : keyTree.inner;
      const bound = (yield { tree: boundTree, env: env, line: line });
      if (bound.type !== "int") return VOID;
      const at = bound.value > 2147483647n
        ? 2147483647
        : bound.value < -2147483648n
          ? -2147483648
          : Number(bound.value);
      key = open ? { kind: "slice", from: at, to: undefined } : { kind: "one", at };
    } else {
      key = this.readKey(keyTree, line);
    }
    if (target.type === "void" || target.type === "fn") return VOID;
    if (target.type === "place") {
      // An address (R26/R62): a position key reads the
      // content beyond — unknown here, as with @0x10; a
      // `k~` key is the address itself, shifted by k words
      // of its born width; a bounded range key is the
      // unseen List of the places at those positions.
      // Name keys and negative keys are !_ — an address
      // has no fields and no end.
      if (key.kind === "name") return VOID;
      if (key.kind === "pos") {
        if (key.at < 0) return VOID;
        // A host-bound device place reads its word; past
        // the written words, and on a failed device, !_.
        const bound = this.deviceAt(target.at, target.width);
        if (bound !== undefined) {
          const word = bound.device.readWord(bound.index + key.at);
          return word === undefined ? VOID : { type: "int", value: word };
        }
        throw new SignNotYetError(line, "the content beyond an address (read by the hardware side; V12)");
      }
      if (key.kind === "one") {
        if (key.at < 0) return VOID;
        return { type: "pview", base: target.at, width: target.width, from: key.at, step: 1, count: 1 };
      }
      if (key.from < 0 || (key.to !== undefined && key.to < 0)) return VOID;
      if (key.to === undefined) return placeAt(target.at, target.width, key.from);
      const step = key.to >= key.from ? 1 : -1;
      return { type: "pview", base: target.at, width: target.width, from: key.from, step, count: Math.abs(key.to - key.from) + 1 };
    }
    if (target.type === "pview") {
      // The unseen List of places: reading a position
      // dereferences it (the content, unknown here);
      // slices and one-position keys stay views.
      if (key.kind === "name") return VOID;
      if (key.kind === "pos") {
        if (key.at < 0 || key.at >= target.count) return VOID;
        const bound = this.deviceAt(target.base, target.width);
        if (bound !== undefined) {
          const word = bound.device.readWord(bound.index + target.from + key.at * target.step);
          return word === undefined ? VOID : { type: "int", value: word };
        }
        throw new SignNotYetError(line, "the content beyond an address (read by the hardware side; V12)");
      }
      if (key.kind === "one") {
        if (key.at < 0 || key.at >= target.count) return VOID;
        return { ...target, from: target.from + key.at * target.step, count: 1 };
      }
      const step = key.to !== undefined && key.to < key.from ? -1 : 1;
      const last = key.to === undefined ? target.count - 1 : key.to;
      const kept: number[] = [];
      for (let p = key.from; step > 0 ? p <= last : p >= last; p += step) {
        if (p >= 0 && p < target.count) kept.push(p);
      }
      if (kept.length === 0) return VOID;
      return { ...target, from: target.from + (kept[0] as number) * target.step, step: (target.step * step) as 1 | -1, count: kept.length };
    }
    if (key.kind === "slice") return this.slice(target, key.from, key.to, line);
    if (key.kind === "one") return this.sliceOne(target, key.at, line);
    const nameKey = key.kind === "name" ? key.name : undefined;
    const index = key.kind === "pos" ? key.at : undefined;
    const at = (length: number): number | undefined => {
      if (index === undefined) return undefined;
      const i = index < 0 ? length + index : index;
      return i >= 0 && i < length ? i : undefined;
    };
    if (target.type === "struct") {
      if (nameKey !== undefined) {
        return target.fields.find(([k]) => k === nameKey)?.[1] ?? VOID;
      }
      const i = at(target.fields.length);
      return i === undefined ? VOID : (target.fields[i] as readonly [string, Value])[1];
    }
    if (target.type === "seq") {
      if (nameKey !== undefined) return VOID;
      const i = at(target.items.length);
      return i === undefined ? VOID : (target.items[i] as Value);
    }
    if (target.type === "range") {
      // A range reads as its numbers, in its own direction.
      if (nameKey !== undefined || index === undefined) return VOID;
      if (index >= 0) {
        const term = this.termAt(target, index);
        return term === undefined ? VOID : rangeTerm(target, term);
      }
      // A negative position counts from the back, which an open
      // sequence does not have until it is known to end.
      const { terms, complete } = this.enumerate(target, RANGE_CAP);
      if (!complete) return VOID;
      const i = terms.length + index;
      return i < 0 ? VOID : rangeTerm(target, terms[i] as bigint);
    }
    if (target.type === "str") {
      // A string is a List of chars (§2).
      if (nameKey !== undefined) return VOID;
      const chars = charsOf(target.text);
      const i = at(chars.length);
      return i === undefined ? VOID : (chars[i] as Value);
    }
    // A scalar reads as a List of length 1.
    if (nameKey !== undefined) return VOID;
    return at(1) === undefined ? VOID : target;
  }

  private *evalProduct(items: readonly Tree[], env: Env | undefined, line: number): EvalGen {
    return this.productOf(yield* this.evalEach(items, env, line));
  }

  /** Evaluate a row of trees in order (a helper for the
   *  places a `.map` used to serve). */
  private *evalEach(items: readonly Tree[], env: Env | undefined, line: number): EvalGen<Value[]> {
    const values: Value[] = [];
    for (const item of items) values.push(yield { tree: item, env, line });
    return values;
  }

  /** The product of already-read edges (V4/R61): void
   *  edges are the unit and drop; one standing edge stands
   *  in the chain's place; with 2+ standing, whole-function
   *  edges become !_ together and are not recounted. */
  private productOf(values: readonly Value[]): Value {
    const factors = values.filter((v) => v.type !== "void");
    if (factors.length === 0) return VOID;
    if (factors.length === 1) return factors[0] as Value;
    const standing = factors.filter((f) => f.type !== "fn");
    if (standing.length === 0) return VOID;
    if (standing.length === 1) return standing[0] as Value;
    // A factor of 2+ values is one element: `1 2 , 3 4` is two rows,
    // the same value as `[1 2] , [3 4]` (V4, 段を保つ).
    return { type: "seq", items: standing };
  }

  private *evalInfix(tree: Extract<Tree, { type: "infix" }>, env: Env | undefined, line: number): EvalGen {
    const { op, left, right } = tree;

    if (op === "'") return yield* this.evalGet(tree, env, line);

    if (op === "#") {
      // A write to a host-bound device place (2026-12-12):
      // the proc absorbs the device; `#` is a single
      // write of one word (a char by code point, birth
      // erased as in the final binary) — it does not
      // loop over a row or a string. Moving many words
      // is the program's loop, by recursion or map, one
      // `#` per word (designer correction, 2026-12-16).
      // Answers the destination place on success and !_
      // on failure. A void, function, row or string
      // value writes nothing, !_ as below. Unbound
      // places keep the V12 posture.
      if (this.devices.size > 0) {
        const target = yield { tree: left, env: env, line: line };
        if (target.type === "place") {
          const bound = this.deviceAt(target.at, target.width);
          if (bound !== undefined) {
            const written = yield* this.atSite((yield { tree: right, env: env, line: line }), true, line);
            const word = deviceWord(written);
            if (word === undefined) return VOID;
            return bound.device.writeWord(bound.index, word) ? target : VOID;
          }
        }
      }
      // A write through a place: the write itself is the
      // hardware side's act, and its answer is V12 even in
      // the spec's value stage — refused by name here. A
      // function address on the left is a level mismatch,
      // noted where it is written (R62).
      if (classifyPlace(left, (name) => this.defs.get(name)?.tree) === "function-address") {
        this.notice(line, "level-mismatch");
      }
      // The cases where no write is attempted are answered
      // without the hardware side: the designer's `#` rule
      // (2026-12-01) answers `!_` when the value to write
      // is `!_`, and the boundary rule (2026-12-05) extends
      // it to a function — a function is not data, nothing
      // can be written, and `#` answers `!_`. The value is
      // read (with the site reading, as at any value mouth)
      // to tell which case stands; if it does not come to
      // a value, or comes to data a write would carry, the
      // refusal stands exactly as before and the read's own
      // notices are withdrawn with it, so a refused write
      // leaves no trace of the read.
      // The address face of the one-relation rule (stated
      // at `$` in evalMarked) is recorded here as a
      // decision: a `#` whose ADDRESS is `!_` establishes
      // no binding — nothing is written and `#` answers
      // `!_` (2026-12-06). This stage does not read the
      // left side — a would-write `#` is V12 however the
      // target reads, and a difference or shifted spelling
      // of the target is refused at read (G21) — so the
      // void address cannot be separated behaviorally yet;
      // the decision stands as the documented rule
      // alongside the V12 posture.
      const noticeCount = this.notices.length;
      const noticeKeys = new Set(this.noticeKeys);
      const withdraw = (): void => {
        this.notices.length = noticeCount;
        for (const key of [...this.noticeKeys]) {
          if (!noticeKeys.has(key)) this.noticeKeys.delete(key);
        }
      };
      let written: Value;
      try {
        written = yield* this.atSite((yield { tree: right, env: env, line: line }), true, line);
      } catch (error) {
        if (error instanceof SignNotYetError) {
          withdraw();
          throw new SignNotYetError(line, "a write through a place with # (its answer is V12)");
        }
        throw error;
      }
      if (written.type === "fn" || written.type === "void" || written.type === "seq" || written.type === "str") return VOID;
      withdraw();
      throw new SignNotYetError(line, "a write through a place with # (its answer is V12)");
    }

    if (op === "&") {
      const l = yield* this.atSite((yield { tree: left, env: env, line: line }), true, line);
      if (l.type === "void") return VOID; // short-circuit: the right is not read
      return yield* this.atSite((yield { tree: right, env: env, line: line }), true, line);
    }

    if (op === "|" || op === ";") {
      // Edges are read as functions; a void edge is a unit and
      // drops out first, leaving the other edge as it stands
      // (V7). For `|`, a value on the left wins and the right
      // is not read at all.
      const l = (yield { tree: left, env: env, line: line });
      if (l.type === "void") return (yield { tree: right, env: env, line: line });
      if (op === "|" && l.type !== "fn") return l;
      const r = (yield { tree: right, env: env, line: line });
      if (r.type === "void") return l;
      if (op === "|") {
        if (r.type !== "fn") return r; // a value on the right wins over a function
        return VOID; // two whole functions
      }
      // `;` (xor): exactly one side a value.
      const lValue = l.type !== "fn";
      const rValue = r.type !== "fn";
      return lValue === rValue ? VOID : lValue ? l : r;
    }

    if (COMPARISONS.has(op)) {
      // A literal `!_` standing as an operand of `=` or
      // `==` stays refused: absence is tested by the
      // presence machinery (`&` guards, branch
      // fall-through), never by equality against the
      // void — that comparison form was not sanctioned
      // when the literal became a term (2026-12-06). A
      // produced `!_` is an ordinary value here and
      // keeps the standing answers below; `!=` / `!==`
      // are not equality and keep their surviving-side
      // law for the literal too.
      if (
        (op === "=" || op === "==") &&
        (this.unwrapBracket(left).type === "void" || this.unwrapBracket(right).type === "void")
      ) {
        throw new SignNotYetError(line, "equality against a literal !_ (absence is tested by presence, not by comparison)");
      }
      // Three-term range: ((a cmp b) cmp c) gives the middle (V6).
      if (left.type === "infix" && COMPARISONS.has(left.op) && left.op !== "=" && left.op !== "==") {
        const a = (yield { tree: left.left, env: env, line: line });
        const b = (yield { tree: left.right, env: env, line: line });
        const c = (yield { tree: right, env: env, line: line });
        if (a.type === "void" || b.type === "void" || c.type === "void") return VOID;
        // Each link orders as the two-term comparison
        // does — magnitudes across Int / UInt / Char
        // (`0u30 <= n <= 0u39`, a sign code between Char
        // bounds), places, strings, the number family.
        // A link with no common order stays refused by
        // name; the middle stands as it is when both hold.
        let ab: number;
        let bc: number;
        try {
          ab = this.orderOf(a, b, line);
          bc = this.orderOf(b, c, line);
        } catch (error) {
          if (error instanceof SignNotYetError) {
            throw new SignNotYetError(line, "a range link over values with no common order (V12)");
          }
          throw error;
        }
        const holds = (cmp: number, o: string): boolean =>
          o === "<" ? cmp < 0 : o === "<=" ? cmp <= 0 : o === ">" ? cmp > 0 : o === ">=" ? cmp >= 0 : false;
        return holds(ab, left.op) && holds(bc, op) ? b : VOID;
      }
      const l = yield* this.atSite((yield { tree: left, env: env, line: line }), true, line);
      const r = yield* this.atSite((yield { tree: right, env: env, line: line }), true, line);
      if (op === "!=" || op === "!==") {
        // The negation selectors, under the surviving-side law
        // (2026-12-04): a `!_` on one side is strictly not
        // equal to anything that is there, so the surviving
        // side is the witness and is answered; two `!_`s have
        // no surviving side. With both sides present, the
        // answer is the left when unequal, `!_` when equal —
        // `!=` negating `=` by value, `!==` negating `==`
        // (the data itself, deepEqual). The negation keeps
        // its operator's seat: `!=` is the scalar seat's
        // negation (eq-scalar-seat), so with both sides
        // present and either outside the seat it answers
        // `!_` — not the identity reading negated, under
        // which two deep-equal sequences answered the left
        // for `!=` and the left for `==` at once. The
        // surviving-side law above the seat is unchanged:
        // a `!_` side still answers the survivor, vessel
        // or scalar.
        if (l.type === "void" || r.type === "void") {
          if (l.type === "void" && r.type === "void") return VOID;
          return l.type === "void" ? r : l;
        }
        if (op === "!=" && (!isScalarSeat(l) || !isScalarSeat(r))) {
          this.notice(line, "eq-scalar-seat");
          return VOID;
        }
        if (op === "!==") {
          if (isAddress(l) !== isAddress(r)) {
            // The mix `==` answers with the carried `!_` is
            // strictly unequal here: the left stands.
            this.notice(line, "address-number-mix");
            return l;
          }
          return this.deepEqual(l, r) ? VOID : l;
        }
        if ((l.type === "place") !== (r.type === "place")) {
          const other = l.type === "place" ? r : l;
          if (other.type === "int" || other.type === "char" || other.type === "float" || other.type === "uint") {
            this.notice(line, "address-number-mix");
            return CARRIED; // the mix's !_ is carried, as for `=` (R62)
          }
          // A place beside another scalar kind (a lifted
          // function's address, a fraction): the `=` branch
          // below answers `!_` for the pair, so the
          // negation answers the left. A non-scalar side
          // never reaches here — the scalar seat above
          // answered `!_` for it (eq-scalar-seat).
          return l;
        }
        return this.equalByValue(l, r, line) ? VOID : l;
      }
      if (l.type === "void" || r.type === "void") return VOID;
      // The witness an order comparison answers with when
      // it holds: the left, or the subject under the unit
      // form (see orderWitness). Branches whose kinds can
      // never stand beside a number literal (places, chars,
      // strings) keep the left, as the helper returns it.
      const witness = this.orderWitness(op, left, right, l, r);
      if (op === "==" && isAddress(l) !== isAddress(r)) {
        // An address beside a number, or beside a value that
        // is neither address nor number, is the address-number
        // mix for == too: !_ either way (R62).
        this.notice(line, "address-number-mix");
        return CARRIED;
      }
      if (op === "==") return this.deepEqual(l, r) ? l : VOID; // deep comparison (V6)
      if (op === "=" && (!isScalarSeat(l) || !isScalarSeat(r))) {
        // The scalar seat (eq-scalar-seat, #313 Q1): a
        // present string, sequence, structure, range or
        // place view on either side is outside `=`'s
        // question, however the contents agree or the
        // sides are the one object — `u = u` over a list
        // is `!_`, and `u == u` is the deep question.
        // Order comparisons keep their own readings
        // (strings order by text below).
        this.notice(line, "eq-scalar-seat");
        return VOID;
      }
      if (l.type === "place" && r.type === "place") {
        // Addresses compare unsigned; the witness is the left.
        if (op === "=") {
          return l.at === r.at ? l : VOID;
        }
        return this.compare(op, l.at, r.at) ? l : VOID;
      }
      if (l.type === "place" || r.type === "place") {
        const other = l.type === "place" ? r : l;
        if (other.type === "int" || other.type === "char" || other.type === "float" || other.type === "uint") {
          this.notice(line, "address-number-mix");
          return CARRIED; // the mix's !_ is carried (R62)
        }
        if (op === "=") return VOID; // an address and a value of another kind are never the same one
        throw new SignNotYetError(line, "an address compared with a non-number (the vessel side is V12)");
      }
      if (l.type === "char" && r.type === "char") {
        // Chars compare by code point; the witness is the left.
        if (op === "=") {
          return l.code === r.code ? l : VOID;
        }
        return this.compare(op, BigInt(l.code), BigInt(r.code)) ? l : VOID;
      }
      if (l.type === "str" && r.type === "str") {
        // Order only: `=` over strings is outside the
        // scalar seat and answered `!_` above
        // (eq-scalar-seat); text equality is `==`'s.
        const cmp = compareText(l.text, r.text);
        return this.compare(op, BigInt(cmp), 0n) ? l : VOID;
      }
      if ((l.type === "rat" || r.type === "rat") && l.type !== "float" && r.type !== "float") {
        const ra = ratOf(l); const rb = ratOf(r);
        if (ra === undefined || rb === undefined) {
          throw new SignNotYetError(line, "a comparison between a fraction and a non-number (V12)");
        }
        const x = ra.num * rb.den; const y = rb.num * ra.den;
        const c = x < y ? -1 : x > y ? 1 : 0;
        if (op === "=") return c === 0 ? l : VOID;
        return (op === "<" ? c < 0 : op === "<=" ? c <= 0 : op === ">" ? c > 0 : c >= 0) ? witness : VOID;
      }
      if (l.type === "float" || r.type === "float") {
        // Across the number family a comparison is by value;
        // == stays within the kind (deepEqual, above).
        const lf = numOf(l);
        const rf = numOf(r);
        if (lf === undefined || rf === undefined) {
          throw new SignNotYetError(line, "a comparison between a float and a non-number (V12)");
        }
        const c = lf < rf ? -1 : lf > rf ? 1 : 0;
        if (op === "=") {
          return c === 0 ? l : VOID;
        }
        return (op === "<" ? c < 0 : op === "<=" ? c <= 0 : op === ">" ? c > 0 : c >= 0) ? witness : VOID;
      }
      if (
        op === "=" &&
        ((l.type === "char" && (r.type === "int" || r.type === "uint")) ||
          (r.type === "char" && (l.type === "int" || l.type === "uint")))
      ) {
        // A char beside an Int or a UInt: the reference
        // guide puts chars and the Number family in the one
        // target set of `=` (Number系Atom・文字・Address),
        // and a char beside a Float already compares by
        // value in the float family above — so the mix
        // compares by the magnitude the char carries, its
        // code. (The sources name the target set, not the
        // mixed case in so many words; this is the one
        // judgment call of the identity piece, 2026-12-06.)
        const lm = l.type === "char" ? BigInt(l.code) : (l as { value: bigint }).value;
        const rm = r.type === "char" ? BigInt(r.code) : (r as { value: bigint }).value;
        return lm === rm ? l : VOID;
      }
      const lm = this.magnitudeOf(l);
      const rm = this.magnitudeOf(r);
      if (lm !== undefined && rm !== undefined) {
        // Magnitudes compare by mathematical value: the
        // Int by its signed value, the UInt by its unsigned
        // word — so 0r10 = 16 holds, and a negative Int
        // stands below every UInt — and a Char by its code,
        // beside an Int as beside a Char. The witness is
        // the left, as it stands (a UInt or Char witness
        // stays itself) — or the subject under the unit form.
        if (op === "=") {
          return lm === rm ? l : VOID;
        }
        return this.compare(op, lm, rm) ? witness : VOID;
      }
      if (op === "=") {
        // What reaches here inside the scalar seat is the
        // Address family the magnitude reading does not
        // carry: a lifted function's address beside
        // another address answers by its address key
        // (R62: the same tree lives at the same one), and
        // beside any other scalar kind it is `!_`. A
        // non-scalar side never reaches here — the seat
        // above answered `!_` for it (eq-scalar-seat).
        return l.type === "addr" && r.type === "addr" && l.key === r.key ? l : VOID;
      }
      throw new SignNotYetError(line, "an ordering comparison over a sequence has no reading (V6)");
    }

    if (ARITHMETIC.has(op)) {
      const l = yield* this.atSite((yield { tree: left, env: env, line: line }), true, line);
      const r = yield* this.atSite((yield { tree: right, env: env, line: line }), true, line);
      return this.arithmetic(op, l, r, line);
    }

    if (BIT_OPS.has(op)) {
      const l = yield* this.atSite((yield { tree: left, env: env, line: line }), true, line);
      const r = yield* this.atSite((yield { tree: right, env: env, line: line }), true, line);
      return this.bitArithmetic(op, l, r, line);
    }

    if (RANGE_FAMILY.has(op)) {
      const l = (yield { tree: left, env: env, line: line });
      const r = (yield { tree: right, env: env, line: line });
      return this.rangeInfix(op, l, r, line);
    }

    if (op === "@") {
      // The mirror of the projection (R26): `k @ x` is `x ' k`.
      return yield* this.evalGet({ type: "infix", op: "'", opName: "get_prop", left: right, right: left }, env, line);
    }

    throw new SignNotYetError(line, `operator ${op} (infix # … are V12)`);
  }

  /** Whether `=` holds between two present scalar-seat
   *  values, family by family, exactly as the comparison
   *  block decides it for `=` itself — the decision `!=`
   *  negates. The caller has already answered the seat
   *  itself: a present non-scalar side is `!_` for both
   *  operators (eq-scalar-seat), and the address-number
   *  mix is the caller's (it answers the carried `!_`
   *  there, not a boolean). What remains is the scalar
   *  families and the Address key, so the two operators
   *  cannot drift apart on the seat's inside, exactly as
   *  `!==` is the negation of the deep `==`. */
  private equalByValue(l: Value, r: Value, line: number): boolean {
    if (l.type === "place" && r.type === "place") return l.at === r.at;
    if (l.type === "addr" && r.type === "addr") return l.key === r.key;
    if (l.type === "char" && r.type === "char") return l.code === r.code;
    if ((l.type === "rat" || r.type === "rat") && l.type !== "float" && r.type !== "float") {
      const ra = ratOf(l); const rb = ratOf(r);
      if (ra === undefined || rb === undefined) {
        throw new SignNotYetError(line, "a comparison between a fraction and a non-number (V12)");
      }
      return ra.num * rb.den === rb.num * ra.den;
    }
    if (l.type === "float" || r.type === "float") {
      const lf = numOf(l);
      const rf = numOf(r);
      if (lf === undefined || rf === undefined) {
        throw new SignNotYetError(line, "a comparison between a float and a non-number (V12)");
      }
      return lf === rf;
    }
    if (
      (l.type === "char" && (r.type === "int" || r.type === "uint")) ||
      (r.type === "char" && (l.type === "int" || l.type === "uint"))
    ) {
      // The char mix, as the comparison block decides
      // it for `=`: by the magnitude the char carries,
      // its code.
      const lm = l.type === "char" ? BigInt(l.code) : (l as { value: bigint }).value;
      const rm = r.type === "char" ? BigInt(r.code) : (r as { value: bigint }).value;
      return lm === rm;
    }
    if (l.type === "int" && r.type === "int") return l.value === r.value;
    if (
      (l.type === "int" || l.type === "uint") &&
      (r.type === "int" || r.type === "uint")
    ) {
      return l.value === r.value;
    }
    // Everything else inside the seat is two scalar kinds
    // with no common family (an address beside a number
    // the mix reading did not carry, a place beside a
    // fraction): `=` does not hold, as the comparison
    // block's own fall-through decides.
    return false;
  }

  /** Deep equality for `==` (V6): Ints by value, sequences
   *  element by element, functions only as the same closure. */
  private deepEqual(a: Value, b: Value): boolean {
    if (a.type === "int" && b.type === "int") return a.value === b.value;
    if (a.type === "uint" && b.type === "uint") return a.value === b.value;
    if (a.type === "place" && b.type === "place") return a.at === b.at; // the width is not part of the value (R62)
    if (a.type === "pview" && b.type === "pview") {
      return a.base === b.base && a.width === b.width && a.from === b.from && a.step === b.step && a.count === b.count;
    }
    if (a.type === "float" && b.type === "float") return a.value === b.value;
    if (a.type === "rat" && b.type === "rat") return a.num === b.num && a.den === b.den;
    if (a.type === "char" && b.type === "char") return a.code === b.code;
    if (a.type === "str" || b.type === "str") {
      // A string is a List of chars, so it compares against a
      // written-out char sequence by the same data.
      const la = charListOf(a);
      const lb = charListOf(b);
      if (la === undefined || lb === undefined) return false;
      return (
        la.length === lb.length &&
        la.every((c, i) => (c as { code: number }).code === (lb[i] as { code: number }).code)
      );
    }
    if (a.type === "seq" && b.type === "seq") {
      return (
        a.items.length === b.items.length &&
        a.items.every((item, i) => this.deepEqual(item, b.items[i] as Value))
      );
    }
    if (a.type === "struct" && b.type === "struct") {
      // == is the entity's data being the same, nothing else: the
      // fields in written order, names and values recursively.
      // An absent seat is data here (struct-field-void-seat):
      // !_ against !_ in the same seat holds, even though a
      // bare !_ == !_ at the top is !_ by the void law.
      return (
        a.fields.length === b.fields.length &&
        a.fields.every((f, i) => {
          const g = b.fields[i] as readonly [string, Value];
          return f[0] === g[0] &&
            (f[1].type === "void" && g[1].type === "void" || this.deepEqual(f[1], g[1]));
        })
      );
    }
    if (a.type === "range" && b.type === "range") {
      // The birth is part of the data: an Int range over the
      // same codes is not the same entity as a char range.
      return a.elem === b.elem && a.start === b.start && a.op === b.op && a.param === b.param && a.end === b.end;
    }
    if (a.type === "addr" && b.type === "addr") return a.key === b.key; // tree identity (R62)
    if (a.type === "fn" && b.type === "fn") {
      // Functions compare by the identity of their tree (R62),
      // not by which closure object happens to hold them.
      return a === b || this.valueKey(a, new Set()) === this.valueKey(b, new Set());
    }
    return false;
  }

  /**
   * The identity key of a value (R62): for a function, a canonical
   * reading of its tree — body, bound arguments, and the values
   * its environment captures. Two functions with the same key are
   * the same tree. (The full R62 minimization of cycles is
   * approximated: a cycle back to a function already being read
   * is written as one placeholder.)
   */
  private valueKey(value: Value, seen: Set<object>): string {
    switch (value.type) {
      case "int": return `#${value.value}`;
      case "uint": return `0r${value.value.toString(16)}`;
      case "float": return `float:${printFloat(value.value)}`;
      case "rat": return `rat:${value.num}/${value.den}`;
      case "char": return `\\${value.code}`;
      case "str": return `\`${value.text}\``;
      case "void": return "!_";
      case "seq": return `[${value.items.map((item) => this.valueKey(item, seen)).join(" ")}]`;
      case "struct": return `[${value.fields.map(([n, v]) => `${n}:${this.valueKey(v, seen)}`).join(" ")}]`;
      case "range": return printValue(value);
      case "addr": return `$${this.valueKey(value.target, seen)}`;
      case "place": return `0x${value.at.toString(16)}`;
      case "pview": return `pv(${value.base},${value.width},${value.from},${value.step},${value.count})`;
      case "fn": return this.fnKey(value.fn, seen);
    }
  }

  private fnKey(f: FnValue, seen: Set<object>): string {
    if (seen.has(f)) return "cycle";
    seen.add(f);
    switch (f.kind) {
      case "identity": return "id";
      case "lambda": {
        const head = f.rows !== undefined
          ? f.rows.map(printParamRow).join(" ⏎ ")
          : f.seats !== undefined
            ? f.seats.map((s) => (s.type === "name" ? s.name : JSON.stringify(s.elems))).join(" ")
            : f.pattern !== undefined ? JSON.stringify(f.pattern) : f.params.join(" ");
        const bound = f.bound.map((v) => this.valueKey(v, seen)).join(" ");
        return `lambda(${head})[${bound}]${this.envKey(f.env, seen)}{${printBody(f.body)}}`;
      }
      case "pointfree":
        return `pf(${f.op},${f.fixed === undefined ? "" : this.valueKey(f.fixed, seen)},${f.missing},${f.map ? "map" : ""}${f.unitForm === true ? ",unit" : ""})`;
      case "fold": return `fold(${f.op})`;
      case "rangeFn":
        return `rf(${f.op},${f.left === undefined ? "" : this.valueKey(f.left, seen)},${f.right === undefined ? "" : this.valueKey(f.right, seen)},${f.map ? "map" : ""})`;
      case "compose": return `comp(${f.stages.map((s) => this.valueKey(s, seen)).join(" ")})`;
    }
  }

  private envKey(env: Env | undefined, seen: Set<object>): string {
    const levels: string[] = [];
    for (let e = env; e !== undefined; e = e.parent) {
      const entries = [...e.vars.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([name, v]) => `${name}=${this.valueKey(v, seen)}`);
      levels.push(entries.join(" "));
    }
    return `<${levels.join("<")}>`;
  }

  private compare(op: string, a: bigint, b: bigint): boolean {
    switch (op) {
      case "<": return a < b;
      case "<=": return a <= b;
      case ">": return a > b;
      case ">=": return a >= b;
      default: return false;
    }
  }

  /**
   * Address arithmetic (R62, R98). Addresses are unsigned
   * 64-bit words: address ± address and the bit operations
   * stay addresses; an address times a count (on its right)
   * and `<< k` (which is × 2^k) stay addresses; address /
   * address is an Int quotient and address % address an
   * address. The forms with no arrow in the address domain
   * (address × address, shifts by an address, powers, and
   * the number-first or otherwise mixed forms) answer !_ —
   * carried, keeping the address domain — with the
   * address-without-arrow / address-number-mix notice. A !_
   * arriving on either side is absorbed the same way: a
   * plain (value-layer) !_ absorbed here is the symmetric
   * crossing rule (2026-12-06) — a void crossing layers
   * voids the crossing operation in either direction, the
   * other direction being a carried !_ meeting a value
   * operator (see arithmetic).
   */
  private placeArithmetic(op: string, l: Value, r: Value, line: number): Value {
    if (l.type === "void" || r.type === "void") return CARRIED; // absorbed (R62)
    if (l.type === "fn" || r.type === "fn") {
      this.notice(line, "level-mismatch");
      return CARRIED;
    }
    const lp = l.type === "place" ? l : undefined;
    const rp = r.type === "place" ? r : undefined;
    if (lp !== undefined && rp !== undefined) {
      switch (op) {
        case "+": return this.placeResult(lp.at + rp.at, lp.width, line);
        case "-": return this.placeResult(lp.at - rp.at, lp.width, line);
        case "*": this.notice(line, "address-without-arrow"); return CARRIED;
        case "/": {
          if (rp.at === 0n) { this.notice(line, "zero-division"); return CARRIED; }
          if (lp.at % rp.at !== 0n) { this.notice(line, "no-operation"); return CARRIED; }
          const q = lp.at / rp.at;
          if (q > INT_MAX) { this.notice(line, "int-overflow"); return CARRIED; }
          return { type: "int", value: q };
        }
        case "%":
          if (rp.at === 0n) { this.notice(line, "zero-division"); return CARRIED; }
          return this.placeResult(lp.at % rp.at, lp.width, line);
        case "^": this.notice(line, "address-without-arrow"); return CARRIED;
        // The bit constructions stand or fall by the same
        // boundary rule as every other place birth: they
        // are routed through placeResult (2026-12-06).
        case "&&": return this.placeResult(lp.at & rp.at, lp.width, line);
        case "||": return this.placeResult(lp.at | rp.at, lp.width, line);
        case ";;": return this.placeResult(lp.at ^ rp.at, lp.width, line);
        case "<<": case ">>": this.notice(line, "address-without-arrow"); return CARRIED;
      }
    }
    const num = (v: Value): bigint | undefined =>
      v.type === "int" || v.type === "uint" ? v.value : v.type === "char" ? BigInt(v.code) : undefined;
    const ln = lp === undefined ? num(l) : undefined;
    const rn = rp === undefined ? num(r) : undefined;
    if (lp !== undefined && rn !== undefined) {
      if (op === "*") return this.placeResult(lp.at * rn, lp.width, line);
      if (op === "<<") {
        if (rn < 0n || rn >= 64n) { this.notice(line, "no-operation"); return CARRIED; }
        return this.placeResult(lp.at * (1n << rn), lp.width, line);
      }
      if (op === "^") { this.notice(line, "address-without-arrow"); return CARRIED; }
      this.notice(line, "address-number-mix");
      return CARRIED;
    }
    if (rp !== undefined && ln !== undefined) {
      this.notice(line, "address-number-mix"); // the number-first forms are the mix; write address * count
      return CARRIED;
    }
    throw new SignNotYetError(line, `operator ${op} over an address and a non-number (the vessel side is V12)`);
  }

  private placeResult(at: bigint, width: number, line: number): Value {
    if (at < 0n) { this.notice(line, "no-operation"); return CARRIED; }
    if (at > ADDR_MAX) { this.notice(line, "int-overflow"); return CARRIED; }
    // The boundary rule (2026-12-06): a place stands iff
    // its address is on a size-divisible memory boundary
    // for its width. A result off the grid is not a
    // standing place, and the computation answers the
    // address layer's own void. Width 1 is vacuous.
    if (at % BigInt(width) !== 0n) { this.notice(line, "no-operation"); return CARRIED; }
    return { type: "place", at, width };
  }

  private arithmetic(op: string, l: Value, r: Value, line: number): Value {
    if (l.type === "place" || r.type === "place") return this.placeArithmetic(op, l, r, line);
    if (l.type === "addr" || r.type === "addr") {
      // A value operator on a function's address has no
      // arrow: !_ , carried (R62).
      this.notice(line, "level-mismatch");
      return CARRIED;
    }
    if (isCarried(l) || isCarried(r)) return CARRIED; // a carried !_ is carried onward (R62): the address layer's void crossing into a value operator voids the crossing (2026-12-06)
    if (l.type === "void") return r.type === "fn" ? VOID : r; // the surviving-side law (V5): the !_ operand binds nothing
    if (r.type === "void") return l.type === "fn" ? VOID : l;
    if ((l.type === "rat" || r.type === "rat") && l.type !== "float" && r.type !== "float") {
      // The rational field (2026-12-26): addition/subtraction
      // align denominators (by their lcm), multiplication/
      // division cancel common factors and normalize. Exact
      // throughout — no Float rounding inside the field.
      const ra = ratOf(l); const rb = ratOf(r);
      if (ra === undefined || rb === undefined) return VOID;
      switch (op) {
        case "+": case "-": {
          const g = gcdBig(ra.den, rb.den);
          const num = ra.num * (rb.den / g) + (op === "+" ? rb.num : -rb.num) * (ra.den / g);
          return mkRat(num, (ra.den / g) * rb.den);
        }
        case "*": {
          const g1 = gcdBig(ra.num, rb.den); const g2 = gcdBig(rb.num, ra.den);
          return mkRat((ra.num / g1) * (rb.num / g2), (ra.den / g2) * (rb.den / g1));
        }
        case "/": {
          if (rb.num === 0n) { this.notice(line, "zero-division"); return VOID; }
          const g1 = gcdBig(ra.num, rb.num); const g2 = gcdBig(rb.den, ra.den);
          return mkRat((ra.num / g1) * (rb.den / g2), (ra.den / g2) * (rb.num / g1));
        }
        case "%": {
          if (rb.num === 0n) { this.notice(line, "zero-division"); return VOID; }
          const q = (ra.num * rb.den) / (ra.den * rb.num); // truncates toward zero
          return mkRat(ra.num * rb.den - q * rb.num * ra.den, ra.den * rb.den);
        }
        case "^": {
          if (rb.den !== 1n) { // a non-integral exponent leaves the field for Float
            const n = Math.pow(Number(ra.num) / Number(ra.den), Number(rb.num) / Number(rb.den));
            if (Number.isNaN(n)) { this.notice(line, "no-operation"); return VOID; }
            if (!Number.isFinite(n)) { this.notice(line, "int-overflow"); return VOID; }
            return { type: "float", value: n };
          }
          if (ra.num === 0n && rb.num < 0n) { this.notice(line, "zero-division"); return VOID; }
          const e = rb.num < 0n ? -rb.num : rb.num;
          return rb.num < 0n ? mkRat(ra.den ** e, ra.num ** e) : mkRat(ra.num ** e, ra.den ** e);
        }
        default: throw new SignNotYetError(line, `arithmetic ${op}`);
      }
    }
    if (l.type === "float" || r.type === "float") {
      // A float on either side lifts the operation to Float;
      // Ints and chars join by value. The failures keep the
      // Int attitude: no silent infinities or NaNs — the
      // operation has no solution, with a notice.
      const fa = numOf(l);
      const fb = numOf(r);
      if (fa === undefined || fb === undefined) {
        return VOID; // a sequence/structure operand has no arithmetic reading: !_ (folds/maps compute over a vessel, R31), as the word stream answers -- never a melted element
      }
      let n: number;
      switch (op) {
        case "+": n = fa + fb; break;
        case "-": n = fa - fb; break;
        case "*": n = fa * fb; break;
        case "/":
          if (fb === 0) { this.notice(line, "zero-division"); return VOID; }
          n = fa / fb;
          break;
        case "%":
          if (fb === 0) { this.notice(line, "zero-division"); return VOID; }
          n = fa % fb;
          break;
        case "^": n = Math.pow(fa, fb); break;
        default: throw new SignNotYetError(line, `arithmetic ${op}`);
      }
      if (Number.isNaN(n)) { this.notice(line, "no-operation"); return VOID; }
      if (!Number.isFinite(n)) { this.notice(line, "int-overflow"); return VOID; }
      return { type: "float", value: n };
    }
    // Numbers and chars share one arithmetic family (§0.4): a char
    // computes by its code point, a UInt by its unsigned word.
    const a = l.type === "int" || l.type === "uint" ? l.value : l.type === "char" ? BigInt(l.code) : undefined;
    const b = r.type === "int" || r.type === "uint" ? r.value : r.type === "char" ? BigInt(r.code) : undefined;
    if (a === undefined || b === undefined) {
      return VOID; // a sequence/structure operand has no arithmetic reading: !_ (folds/maps compute over a vessel, R31), as the word stream answers -- never a melted element
    }
    if (l.type === "uint" || r.type === "uint") {
      // A UInt on either side moves the operation into the ring
      // Z/2^64: the sides are read as words (an Int by its
      // two's-complement word) and the answer wraps instead of
      // overflowing to !_. Division and remainder are the
      // unsigned ones. The one exception is the char shift,
      // which keeps its birth rule — exactly one char side with
      // + or - answers a Char — ahead of the ring.
      if ((l.type === "char") !== (r.type === "char") && (op === "+" || op === "-")) {
        const n = op === "+" ? a + b : a - b;
        if (isCharCode(n)) return { type: "char", code: Number(n) };
        this.notice(line, "int-overflow");
        return VOID;
      }
      const ua = a & UINT_MASK;
      const ub = b & UINT_MASK;
      switch (op) {
        case "+": return this.uint(ua + ub);
        case "-": return this.uint(ua - ub);
        case "*": return this.uint(ua * ub);
        case "/":
          if (ub === 0n) { this.notice(line, "zero-division"); return VOID; }
          return this.uint(ua / ub);
        case "%":
          if (ub === 0n) { this.notice(line, "zero-division"); return VOID; }
          return this.uint(ua % ub);
        case "^": {
          // Exponentiation in the ring: square-and-multiply
          // with the mask keeps every intermediate a word, so
          // even a full-width exponent finishes in 64 steps.
          let result = 1n;
          let base = ua;
          let e = ub;
          while (e > 0n) {
            if ((e & 1n) === 1n) result = (result * base) & UINT_MASK;
            base = (base * base) & UINT_MASK;
            e >>= 1n;
          }
          return { type: "uint", value: result };
        }
        default: throw new SignNotYetError(line, `arithmetic ${op}`);
      }
    }
    let n: bigint;
    switch (op) {
      case "+": n = a + b; break;
      case "-": n = a - b; break;
      case "*": n = a * b; break;
      case "/":
        if (b === 0n) { this.notice(line, "zero-division"); return VOID; }
        n = a / b; // bigint division truncates toward zero
        break;
      case "%":
        if (b === 0n) { this.notice(line, "zero-division"); return VOID; }
        n = a % b;
        break;
      case "^":
        if (b < 0n) { this.notice(line, "no-operation"); return VOID; }
        n = a ** b;
        break;
      default:
        throw new SignNotYetError(line, `arithmetic ${op}`);
    }
    // Shifting one char by a number (+ or -) gives a char; every
    // other combination gives a number.
    if ((l.type === "char") !== (r.type === "char") && (op === "+" || op === "-")) {
      if (n >= 0n && n <= 0x10ffffn && !(n >= 0xd800n && n <= 0xdfffn)) {
        return { type: "char", code: Number(n) };
      }
      this.notice(line, "int-overflow");
      return VOID;
    }
    return this.int(line, n);
  }

  /**
   * Bit operations (the doubled and shift spellings): over Int
   * and chars (by code point), in the 64-bit width. `!_` is the
   * unit, as in arithmetic. A shift by less than 0 or by the
   * width or more has no operation.
   */
  private bitArithmetic(op: string, l: Value, r: Value, line: number): Value {
    if (l.type === "place" || r.type === "place") return this.placeArithmetic(op, l, r, line);
    if (l.type === "addr" || r.type === "addr") {
      this.notice(line, "level-mismatch");
      return CARRIED;
    }
    if (isCarried(l) || isCarried(r)) return CARRIED;
    if (l.type === "void") return r.type === "fn" ? VOID : r; // the surviving-side law, as in arithmetic (V5)
    if (r.type === "void") return l.type === "fn" ? VOID : l;
    const a = l.type === "int" || l.type === "uint" ? l.value : l.type === "char" ? BigInt(l.code) : undefined;
    const b = r.type === "int" || r.type === "uint" ? r.value : r.type === "char" ? BigInt(r.code) : undefined;
    if (a === undefined || b === undefined) {
      throw new SignNotYetError(line, "bit operations are over Int and chars (a float has no bits here)");
    }
    if (l.type === "uint" || r.type === "uint") {
      // Bit operations with a UInt on either side stay in the
      // word: the sides are read as words, the answer is
      // masked to 64 bits and stays a UInt, and >> is the
      // logical shift of the word. A shift count at or past
      // the width has no operation, as over Int.
      let n: bigint;
      switch (op) {
        case "&&": n = a & b; break;
        case "||": n = a | b; break;
        case ";;": n = a ^ b; break;
        case "<<":
        case ">>": {
          const count = b & UINT_MASK;
          if (count >= 64n) { this.notice(line, "no-operation"); return VOID; }
          n = op === "<<" ? a << count : (a & UINT_MASK) >> count;
          break;
        }
        default: throw new SignNotYetError(line, `bit operator ${op}`);
      }
      return this.uint(n);
    }
    let n: bigint;
    switch (op) {
      case "&&": n = a & b; break;
      case "||": n = a | b; break;
      case ";;": n = a ^ b; break;
      case "<<":
      case ">>":
        if (b < 0n || b >= 64n) { this.notice(line, "no-operation"); return VOID; }
        n = op === "<<" ? a << b : a >> b;
        break;
      default:
        throw new SignNotYetError(line, `bit operator ${op}`);
    }
    return this.int(line, n);
  }

  /** Arithmetic and bit operations behind one dispatch, for
   *  folds and point-free forms, which fold per symbol (R31). */
  private numericOp(op: string, l: Value, r: Value, line: number): Value {
    return BIT_OPS.has(op) ? this.bitArithmetic(op, l, r, line) : this.arithmetic(op, l, r, line);
  }

  private *applyValue(fn: Value, arg: Value, line: number, spreadSeq: SpreadMode = "force"): EvalGen {
    if (fn.type !== "fn") throw new SignNotYetError(line, "applying a non-function");
    const f = fn.fn;
    switch (f.kind) {
      case "identity":
        return arg;
      case "compose": {
        let current = arg;
        for (const stage of f.stages) {
          if (current.type === "void") return VOID;
          current = yield* this.applyValue(stage, current, line);
        }
        return current;
      }
      case "fold": {
        const items = arg.type === "seq" ? arg.items : arg.type === "str" ? charsOf(arg.text) : arg.type === "pview" ? pviewItems(arg) : [arg];
        if (COMPARISONS.has(f.op)) return this.foldCompare(f.op, items, line);
        let acc: Value = VOID;
        let started = false;
        for (const item of items) {
          if (!started) { acc = item; started = true; }
          else acc = this.numericOp(f.op, acc, item, line);
        }
        return started ? acc : VOID;
      }
      case "rangeFn": {
        if (f.map) {
          const items = arg.type === "seq" ? arg.items : arg.type === "str" ? charsOf(arg.text) : arg.type === "pview" ? pviewItems(arg) : [arg];
          const mapped: Value[] = [];
          for (const item of items) {
            const single: Value = { type: "fn", fn: { ...f, map: false } };
            const v = yield* this.applyValue(single, item, line);
            if (v.type !== "void") mapped.push(v);
          }
          if (mapped.length === 0) return VOID;
          if (mapped.length === 1) return mapped[0] as Value;
          return { type: "seq", items: mapped };
        }
        let left = f.left;
        let right = f.right;
        const surplus: Value[] = [];
        const feed = (v: Value): void => {
          if (left === undefined) left = v;
          else if (right === undefined) right = v;
          else surplus.push(v);
        };
        // A written vessel feeds both mouths at once (R35).
        if (this.canSpread(arg, spreadSeq) && arg.type === "seq" && left === undefined && right === undefined) arg.items.forEach(feed);
        else feed(arg);
        if (left === undefined || right === undefined) {
          return { type: "fn", fn: { ...f, left, right } };
        }
        const result = this.rangeInfix(f.op, left, right, line);
        if (surplus.length === 0) return result;
        const items = [result, ...surplus].filter((v) => v.type !== "void");
        if (items.length === 0) return VOID;
        if (items.length === 1) return items[0] as Value;
        return { type: "seq", items };
      }
      case "pointfree": {
        if (f.map) {
          const items = arg.type === "seq" ? arg.items : arg.type === "str" ? charsOf(arg.text) : arg.type === "pview" ? pviewItems(arg) : [arg];
          const mapped: Value[] = [];
          for (const item of items) {
            const single: Value = { type: "fn", fn: { ...f, map: false } };
            const v = yield* this.applyValue(single, item, line);
            if (v.type !== "void") mapped.push(v);
          }
          if (mapped.length === 0) return VOID;
          if (mapped.length === 1) return mapped[0] as Value;
          return { type: "seq", items: mapped };
        }
        if (f.fixed === undefined) {
          // A bare [<<] / [>>]: the first argument fills the left.
          return { type: "fn", fn: { ...f, fixed: arg, missing: "right" } };
        }
        if (f.op === "#") {
          // One single write at the fixed place.
          const word = deviceWord(arg);
          if (word === undefined) return VOID;
          if (f.fixed.type === "place") {
            const bound = this.deviceAt(f.fixed.at, f.fixed.width);
            if (bound !== undefined) {
              return bound.device.writeWord(bound.index, word) ? f.fixed : VOID;
            }
          }
          throw new SignNotYetError(line, "a write through a place with # (its answer is V12)");
        }
        if (ARITHMETIC.has(f.op) || BIT_OPS.has(f.op)) {
          return f.missing === "left"
            ? this.numericOp(f.op, arg, f.fixed, line)
            : this.numericOp(f.op, f.fixed, arg, line);
        }
        // One-sided comparison point-free: a predicate (V6 by one step).
        const l = f.missing === "left" ? arg : f.fixed;
        const r = f.missing === "left" ? f.fixed : arg;
        if (f.op === "!=" || f.op === "!==") {
          // The surviving-side law, as in the infix reading:
          // [!= !_] and [!_ !=] both pass a present value
          // through, because a !_ is strictly not equal to it.
          if (l.type === "void" || r.type === "void") {
            if (l.type === "void" && r.type === "void") return VOID;
            return l.type === "void" ? r : l;
          }
          if (f.op === "!==") return this.deepEqual(l, r) ? VOID : l;
          // The scalar seat decides a present non-scalar
          // side outright (eq-scalar-seat), as infix does;
          // a scalar non-Int side stays the path's named
          // boundary below.
          if (!isScalarSeat(l) || !isScalarSeat(r)) {
            this.notice(line, "eq-scalar-seat");
            return VOID;
          }
          if (l.type !== "int" || r.type !== "int") throw new SignNotYetError(line, "point-free comparison over non-Int");
          return l.value !== r.value ? l : VOID;
        }
        if (l.type === "void" || r.type === "void") return VOID;
        if (f.op === "==") return this.deepEqual(l, r) ? l : VOID;
        if (f.op === "=" && (!isScalarSeat(l) || !isScalarSeat(r))) {
          this.notice(line, "eq-scalar-seat");
          return VOID;
        }
        if (l.type !== "int" || r.type !== "int") throw new SignNotYetError(line, "point-free comparison over non-Int");
        if (f.op === "=") return l.value === r.value ? l : VOID;
        // A unit-form core answers its subject — the
        // argument on the right — as its infix spelling
        // does; every other core answers the left.
        return this.compare(f.op, l.value, r.value) ? (f.unitForm === true ? r : l) : VOID;
      }
      case "lambda": {
        if (f.rows !== undefined || f.seats !== undefined) return yield* this.applyRows(f, arg, line, spreadSeq);
        if (f.pattern !== undefined) return yield* this.applyPattern(f, arg, line);
        const bound = [...f.bound, arg];
        const remaining = f.params.length - bound.length;
        // A written vessel feeds several mouths at once
        // (R35); a sequence by name stands whole in the
        // first seat.
        if (this.canSpread(arg, spreadSeq) && arg.type === "seq" && f.bound.length === 0 && f.params.length > 1) {
          return yield* this.applyLambdaSeq(f, arg.items, line);
        }
        if (remaining > 0) {
          return { type: "fn", fn: { ...f, bound } };
        }
        const vars = new Map<string, Value>();
        f.params.forEach((param, i) => vars.set(param, bound[i] as Value));
        const callEnv: Env = { vars, parent: f.env };
        return yield* this.runBody(f.body, callEnv, line);
      }
    }
  }

  /**
   * The items one argument contributes to a rows/seats
   * function's bound row. A sequence spreads over the open
   * rows (R35) — except at a bracket seat: a sequence handed
   * to a bracket is lifted into it whole, and the bracket's
   * pattern takes it apart (the ~ reading). It never spreads
   * past a bracket seat.
   */
  private rowItems(boundCount: number, rows: readonly ParamRow[], arg: Value, spreadSeq: boolean): Value[] {
    if (!spreadSeq || arg.type !== "seq" || rows.length - boundCount <= 1) return [arg];
    if (rows[boundCount]?.type === "bracket") return [arg];
    return [...arg.items];
  }

  /**
   * A parameter-block function (R107) takes one thing per row:
   * a name row binds it, a bracket row projects into it. A
   * sequence argument spreads over the rows while more than one
   * row is open; surplus stacks behind the result (R35). At a
   * bracket row the sequence is lifted in whole instead.
   */
  private *applyRows(
    f: Extract<FnValue, { kind: "lambda" }>,
    arg: Value,
    line: number,
    spreadSeq: SpreadMode,
  ): EvalGen {
    const rows = (f.rows ?? f.seats) as readonly ParamRow[];
    const items = this.rowItems(f.bound.length, rows, arg, this.canSpread(arg, spreadSeq));
    const bound = [...f.bound, ...items];
    if (bound.length < rows.length) {
      return { type: "fn", fn: { ...f, bound } };
    }
    const taken = bound.slice(0, rows.length);
    const surplus = bound.slice(rows.length);
    const result = yield* this.evalRowsBody(f, taken, line);
    if (surplus.length === 0) return result;
    const out = [result, ...surplus].filter((v) => v.type !== "void");
    if (out.length === 0) return VOID;
    return out.length === 1 ? (out[0] as Value) : { type: "seq", items: out };
  }

  /** Bind one received thing to one parameter row. */
  private bindRow(row: ParamRow, item: Value, vars: Map<string, Value>): void {
    if (row.type === "name") {
      vars.set(row.name, item);
      return;
    }
    if (item.type === "range") {
      this.projectRangePattern(row.elems, item, vars);
      return;
    }
    if (item.type === "struct") {
      this.projectStructPattern(row.elems, item.fields, vars);
      return;
    }
    const items = item.type === "seq" ? item.items : item.type === "str" ? charsOf(item.text) : [item];
    this.projectPattern(row.elems, items, vars);
  }

  private *evalRowsBody(
    f: Extract<FnValue, { kind: "lambda" }>,
    taken: readonly Value[],
    line: number,
  ): EvalGen {
    const rows = (f.rows ?? f.seats) as readonly ParamRow[];
    const vars = new Map<string, Value>();
    rows.forEach((row, i) => this.bindRow(row, taken[i] as Value, vars));
    const callEnv: Env = { vars, parent: f.env };
    return yield* this.runBody(f.body, callEnv, line);
  }

  /**
   * At a return site, a partial application whose only open
   * mouths carry defaults is filled with the defaults and the
   * body runs (R107); the reader does not paste defaults at
   * call sites (P3). Any other leftover function becomes !_.
   */
  private *fillDefaults(value: Value, line: number): EvalGen<Value | undefined> {
    if (value.type !== "fn") return undefined;
    const f = value.fn;
    if (f.kind !== "lambda" || f.rows === undefined) return undefined;
    if (f.bound.length >= f.rows.length) return undefined;
    const unfilled = f.rows.slice(f.bound.length);
    if (!unfilled.every((r) => r.type === "name" && r.default !== undefined)) return undefined;
    const taken = [...f.bound];
    const vars = new Map<string, Value>();
    f.rows.slice(0, f.bound.length).forEach((row, i) => this.bindRow(row, taken[i] as Value, vars));
    for (const row of unfilled) {
      const nameRow = row as Extract<ParamRow, { type: "name" }>;
      const env: Env = { vars, parent: f.env };
      const dv = (yield { tree: nameRow.default as Tree, env: env, line: line });
      vars.set(nameRow.name, dv);
      taken.push(dv);
    }
    return yield* this.evalRowsBody(f, taken, line);
  }

  /**
   * A bracket function receives one thing in its one seat and takes
   * it apart by its pattern (R64): names project from the front and
   * a missing name is !_ (R91), a spread name takes the rest as one
   * List, and a nested bracket projects into a nested vessel.
   */
  private *applyPattern(
    f: Extract<FnValue, { kind: "lambda" }>,
    arg: Value,
    line: number,
  ): EvalGen {
    const vars = new Map<string, Value>();
    if (arg.type === "range") {
      this.projectRangePattern(f.pattern as readonly PatternElem[], arg, vars);
    } else if (arg.type === "struct") {
      // A structure is received by name, never by position (§3.5):
      // a pattern name binds the field of that name, or !_.
      this.projectStructPattern(f.pattern as readonly PatternElem[], arg.fields, vars);
    } else {
      const items = arg.type === "seq" ? arg.items : arg.type === "str" ? charsOf(arg.text) : arg.type === "pview" ? pviewItems(arg) : [arg];
      this.projectPattern(f.pattern as readonly PatternElem[], items, vars);
    }
    const callEnv: Env = { vars, parent: f.env };
    return yield* this.runBody(f.body, callEnv, line);
  }

  private projectPattern(
    elems: readonly PatternElem[],
    items: readonly Value[],
    vars: Map<string, Value>,
  ): void {
    elems.forEach((elem, i) => {
      switch (elem.type) {
        case "name":
          vars.set(elem.name, items[i] ?? VOID);
          break;
        case "spread": {
          const rest = items.slice(i);
          // Vessel keep (ruling A): a rest past the front
          // is a vessel at length 0/1 too, as the compiled
          // seat reads it. A spread at position 0 receives
          // the whole thing as it stands ([~x] identity).
          vars.set(
            elem.name,
            (i === 0 && rest.length === 1 ? (rest[0] as Value) : { type: "seq", items: rest }),
          );
          break;
        }
        case "bracket": {
          const item = items[i];
          if (item !== undefined && item.type === "range") {
            this.projectRangePattern(elem.elems, item, vars);
            break;
          }
          const sub =
            item === undefined ? [] : item.type === "seq" ? item.items : [item];
          this.projectPattern(elem.elems, sub, vars);
          break;
        }
      }
    });
  }

  /**
   * A bracket mouth receiving a range block (designer,
   * 2026-12-13): the range is an iterator, and destructuring
   * pulls its terms. The limit is decided from two directions —
   * the mouth's shape and the range's end. Fixed names pull
   * only as many terms as they name, so an open range closes
   * against a fixed mouth ([[x y] ? x + y] [1 ~+ 3] = 5). A
   * spread name is greedy: it takes the rest whole, so against
   * an open range its limit never decides and it binds !_ —
   * infinite list + greedy mouth is a contradiction, answered
   * as absence, never a hang.
   */
  private projectRangePattern(
    elems: readonly PatternElem[],
    range: RangeValue,
    vars: Map<string, Value>,
  ): void {
    const greedy = elems.some((e) => e.type === "spread");
    const { terms, complete } = this.enumerate(range, greedy ? RANGE_CAP : elems.length);
    const items = terms.map((t) => rangeTerm(range, t));
    elems.forEach((elem, i) => {
      switch (elem.type) {
        case "name":
          vars.set(elem.name, items[i] ?? VOID);
          break;
        case "spread": {
          if (!complete) { vars.set(elem.name, VOID); break; }
          const rest = items.slice(i);
          vars.set(
            elem.name,
            { type: "seq", items: rest },
          );
          break;
        }
        case "bracket": {
          const item = items[i];
          const sub = item === undefined ? [] : item.type === "seq" ? item.items : [item];
          this.projectPattern(elem.elems, sub, vars);
          break;
        }
      }
    });
  }

  private projectStructPattern(
    elems: readonly PatternElem[],
    fields: readonly (readonly [string, Value])[],
    vars: Map<string, Value>,
  ): void {
    const used = new Set<string>();
    for (const elem of elems) {
      if (elem.type === "name") {
        used.add(elem.name);
        vars.set(elem.name, fields.find(([k]) => k === elem.name)?.[1] ?? VOID);
      } else if (elem.type === "spread") {
        const rest = fields.filter(([k]) => !used.has(k));
        vars.set(elem.name, rest.length === 0 ? VOID : { type: "struct", fields: rest });
      } else {
        // A nested bracket matches by position, and a structure is
        // not received by position: its names are all !_.
        this.projectStructPattern(elem.elems, [], vars);
      }
    }
  }

  private *applyLambdaSeq(
    f: Extract<FnValue, { kind: "lambda" }>,
    items: readonly Value[],
    line: number,
  ): EvalGen {
    const vars = new Map<string, Value>();
    const taken = items.slice(0, f.params.length);
    f.params.forEach((param, i) => {
      const v = taken[i];
      if (v !== undefined) vars.set(param, v);
    });
    if (taken.length < f.params.length) {
      // Some mouths are still open: a partial function over a shim env
      // that already holds the taken parameters.
      return {
        type: "fn",
        fn: {
          kind: "lambda",
          params: f.params.slice(taken.length),
          body: f.body,
          env: { vars, parent: f.env },
          bound: [],
        },
      };
    }
    const result = yield* this.runBody(f.body, { vars, parent: f.env }, line);
    const rest = items.slice(f.params.length);
    if (rest.length === 0) return result;
    // Surplus arguments stack behind the answer (R35).
    const stacked: Value[] = [];
    if (result.type === "seq") stacked.push(...result.items);
    else if (result.type !== "void") stacked.push(result);
    stacked.push(...rest);
    if (stacked.length === 0) return VOID;
    if (stacked.length === 1) return stacked[0] as Value;
    return { type: "seq", items: stacked };
  }

  /** Run one file: rows in order, definitions once (V9). */
  run(source: string, header?: ReadonlyMap<string, HeaderSig>, imports?: ImportSources): EvaluateResult {
    const { rows } = readProgram(source, header, { ...(imports !== undefined ? { imports } : {}) });
    return this.runRows(rows);
  }

  /** Run rows the reader already read — the same
   *  evaluation `run` performs after its read, for a
   *  caller holding transformed rows (the type stage
   *  measuring a loop writing's surrogate rows). */
  runRows(rows: readonly ReadRow[]): EvaluateResult {
    for (const row of rows) {
      if (row.type === "define") {
        // The first definition of a name wins, on every
        // stage: a repeated definition is inert, so only
        // the first row of a name is registered. The
        // running loop below still walks every row, so a
        // duplicate's own line reports the first
        // definition's value.
        if (!this.defs.has(row.name)) {
          this.defs.set(row.name, { tree: row.tree, line: row.line, state: "pending", value: VOID });
        }
      }
    }
    const values: LineValue[] = [];
    for (const row of rows) {
      this.work = 0; // the amount is counted per running line (V10, V9's separate lines)
      try {
        if (row.type === "define") {
          const cell = this.defs.get(row.name) as DefCell;
          const value = this.drive(this.evalDefinition(cell));
          values.push({ line: row.line, text: row.text, value: reportedDefValue(cell.tree, value) });
        } else {
          const value = this.drive(this.evalLine(row.tree, row.line));
          values.push({ line: row.line, text: row.text, value });
        }
      } catch (error) {
        if (error instanceof SignNotYetError) {
          values.push({ line: row.line, text: row.text, notYet: error.message });
        } else if (error instanceof ResourceDepthError) {
          this.notice(row.line, "resource-depth");
          values.push({ line: row.line, text: row.text, value: VOID });
        } else if (error instanceof ResourceWorkError) {
          this.notice(row.line, "resource-work");
          values.push({ line: row.line, text: row.text, value: VOID });
        } else if (error instanceof RangeError) {
          // The value stage rides its own stack now, so an
          // engine RangeError can only arrive from the
          // reader's source-shape recursion or from
          // printing a deep value; either way it is the
          // depth cutoff arriving by another road — the
          // line's answer is !_ , never a wrong value
          // (V10's soundness).
          this.notice(row.line, "resource-depth");
          values.push({ line: row.line, text: row.text, value: VOID });
        } else {
          throw error;
        }
      }
    }
    return { values, notices: this.notices };
  }
}

/**
 * Evaluate a whole source text with the value stage.
 * The limits are V10's implementation values: nesting depth
 * 10,000 and 20,000,000 units of work per running line,
 * both changeable (tests shrink them).
 */
export function evaluateProgram(source: string, options?: { nestLimit?: number; workLimit?: number; header?: ReadonlyMap<string, HeaderSig>; imports?: ImportSources; devices?: ReadonlyMap<bigint, PlaceDevice> | undefined }): EvaluateResult {
  return new Evaluator(options?.nestLimit ?? 10000, options?.workLimit ?? 20000000, options?.devices).run(source, options?.header, options?.imports);
}

/** The one word a `#` write to a bound device carries:
 *  a word, or a char by code point. A row or a string
 *  is not one write — `#` does not loop over it — so
 *  anything else is undefined, and the write answers
 *  !_ without writing. */
function deviceWord(value: Value): bigint | undefined {
  return value.type === "int" || value.type === "uint" ? value.value
    : value.type === "char" ? BigInt(value.code)
    : value.type === "place" ? value.at
    : undefined;
}

/**
 * Evaluate rows the reader already read, under the same
 * limits as evaluateProgram. The rows carry the header's
 * reading already, so no header is taken here.
 */
export function evaluateRows(rows: readonly ReadRow[], options?: { nestLimit?: number; workLimit?: number; onEval?: (tree: Tree, value: Value) => void; devices?: ReadonlyMap<bigint, PlaceDevice> | undefined }): EvaluateResult {
  return new Evaluator(options?.nestLimit ?? 10000, options?.workLimit ?? 20000000, options?.devices, options?.onEval).runRows(rows);
}
