// SNIR minimal form comparison (2026-12-24).
//
// Question (Shinichi, via Tanioka): SNIR can be written in Forth
// form or Lisp form. Which is better? This module encodes the
// same program both ways and executes both, so the choice rests
// on measured cells, not taste.
//
// Context: countersign goes through an IR to AArch64. LLVM IR is
// typed, so only pin-closed seats can drop to it; open seats
// need an untyped carrying form. The interpreter stays dynamic;
// observed types travel as pins (typecarry) into AOT.
//
// Lisp form: the tree interp.sn already self-hosts. Nodes are
// cons-shaped arrays [tag ...]; evaluation walks the tree with
// an environment. A pin attaches to a tree seat (an apply node).
//
// Forth form: a flat word stream over a value stack. A list is
// one stack cell (an address in machine terms), so a list of
// lists never flattens through a seat. Each word has a stack
// effect (in -> out); that effect IS the seat shape, so a pin
// attaches to a word (CALL f) as its effect. EMIT is a word in
// stream order. The stream is an instruction sequence: opcode
// plus operand, TTL/microcode shaped.

// Value shapes beyond Int/list (2026-12-24 subset extension,
// semantics read from evaluate.ts): Float and Char are scalar
// births of their own, a string is a List of chars held as
// text, a structure carries (field-id, value) pairs in written
// order (ids are interned by the emitter; the name itself is
// not carried, so GETFIELD/PGET speak in ids), and a range is
// the lazy descriptor (start, step op, param, end?, elem
// birth) -- never materialized except where a slice/spread
// asks for its terms, under the same materialization
// bound the evaluator uses (RANGE_CAP below).
export interface FloatValue { kind: "float"; value: number }
export interface CharValue { kind: "char"; code: number }
export interface StrValue { kind: "str"; text: string }
export interface StructValue { kind: "struct"; fields: [number, Value][] }
export interface RangeValue {
  kind: "range"; start: number; op: string; param: number;
  end?: number; elem: "int" | "char";
}
// Function values (2026-12-24 capture slice, semantics read
// from evaluate.ts): a closure is a code name plus the cells
// already bound to it -- captures first (a nested lambda's
// environment, a point-free form's fixed side, a compose's
// stages), then arguments fed by partial application. `$`
// lifts a function to an address value that can travel (the
// same code and bound cells, tag Addr); `@` lowers it back.
// Capture through a list/structure cell rides a dynamic
// (Cell) seat: the $/@ A/B ruling (force the principle in
// capture too, or admit the one-word address carry) is not
// decided, so the seat stays dynamic and named, never
// silently typed.
export interface FnValue { kind: "fn"; code: string; bound: Value[] }
export interface AddrValue { kind: "addr"; code: string; bound: Value[] }
/** A place address (evaluate.ts R62): a standing place in a
 *  host-bound region. The SNIR cell carries the address and
 *  its born width; it carries no type -- the word read from
 *  the place is an Int seat, and what that word means is the
 *  reading library's business (io.sn ask / fs.sn faces). */
export interface PlaceValue { kind: "place"; at: number; width: number }
export type Value = number | "void" | Value[] |
  FloatValue | CharValue | StrValue | StructValue | RangeValue |
  FnValue | AddrValue | PlaceValue;

/** Host binding for this slice (2026-12-24, ask wiring):
 *  standard input stands as a region at this place, in the
 *  FileStream region protocol -- word 0 is the content
 *  length, words 1..length are code points. Binding an
 *  address to a device is host/SDK work (option.ms
 *  datasheet); the language side only reads a place. A
 *  place outside the bound region answers !_ (no device
 *  stands there), never a fabricated word. */
export const STDIN_PLACE_BASE = 0x10000000;

/** What a definition's mouths are, for APPLY: `arity` mouths
 *  after `captures` bound cells. `kind` decides whether a
 *  sequence argument spreads over the mouths (R35): a plain
 *  lambda of 2+ mouths and a bare two-argument point-free
 *  spread a written/forced vessel; a seats lambda spreads
 *  until a bracket seat; pattern/compose/point-free/fold/map
 *  take the thing whole (a compose stage's own answer is
 *  forced into the next stage inside its body). `seatMask`
 *  bit i marks seat i as a bracket seat. */
export interface FnInfo {
  arity: number;
  captures: number;
  kind?: "plain" | "pattern" | "seats" | "compose" | "pf" |
    "fold" | "map" | "range" | "identity";
  seatMask?: number;
}

export interface Io {
  // EMIT (#) writes once: an Int/Float logs as a number, a
  // Char/Str as its text. Other kinds write nothing -- in
  // particular a place is never said (say does not say an
  // address).
  log: (number | string)[];
  // Standard input content as code points, bound at
  // STDIN_PLACE_BASE in the region protocol above. Absent
  // means no device stands there: every place read is !_.
  input?: readonly number[];
}

export const isCharCode = (n: number): boolean =>
  Number.isInteger(n) && n >= 0 && n <= 0x10ffff &&
  !(n >= 0xd800 && n <= 0xdfff);

const isFloat = (v: Value): v is FloatValue =>
  typeof v === "object" && !Array.isArray(v) && v.kind === "float";
const isChar = (v: Value): v is CharValue =>
  typeof v === "object" && !Array.isArray(v) && v.kind === "char";
const isStr = (v: Value): v is StrValue =>
  typeof v === "object" && !Array.isArray(v) && v.kind === "str";
const isStruct = (v: Value): v is StructValue =>
  typeof v === "object" && !Array.isArray(v) && v.kind === "struct";
const isRange = (v: Value): v is RangeValue =>
  typeof v === "object" && !Array.isArray(v) && v.kind === "range";
const isFn = (v: Value): v is FnValue =>
  typeof v === "object" && !Array.isArray(v) && v.kind === "fn";
const isAddr = (v: Value): v is AddrValue =>
  typeof v === "object" && !Array.isArray(v) && v.kind === "addr";
const isPlace = (v: Value): v is PlaceValue =>
  typeof v === "object" && !Array.isArray(v) && v.kind === "place";

/** A value as a JS number, for the float path: Ints and chars
 *  (by code point) join the number family. */
function numOf(v: Value): number | undefined {
  if (typeof v === "number") return v;
  if (isFloat(v)) return v.value;
  if (isChar(v)) return v.code;
  return undefined;
}

// ----------------------------------------------------------------
// Ranges and vessels (shared readings for the word stream).
const RANGE_CAP = 100000; // evaluator's materialization bound, inclusive:
                            // past it the answer is !_ in every route

function rangeCrossed(r: RangeValue, term: number): boolean {
  if (r.end === undefined) return false;
  return r.end >= r.start ? term > r.end : term < r.end;
}

function rangeNext(r: RangeValue, cur: number): number | undefined {
  let next: number;
  switch (r.op) {
    case "~":
      next = cur + ((r.end as number) >= r.start ? 1 : -1); break;
    case "~+": next = cur + r.param; break;
    case "~-": next = cur - r.param; break;
    case "~*": next = cur * r.param; break;
    case "~/":
      if (r.param === 0) return undefined;
      next = Math.trunc(cur / r.param); break;
    case "~^": {
      if (r.param < 0) return undefined;
      if (cur >= -1 && cur <= 1) {
        if (cur === 0) return r.param === 0 ? 1 : 0;
        if (cur === 1) return 1;
        return r.param % 2 === 0 ? 1 : -1;
      }
      if (r.param > 64) return undefined; // certainly past 64-bit
      next = cur ** r.param; break;
    }
    default: return undefined;
  }
  if (!Number.isFinite(next) || Math.abs(next) > 2 ** 63) return undefined;
  if (r.elem === "char" && !isCharCode(next)) return undefined;
  return next;
}

function rangeTerms(r: RangeValue, cap: number):
  { terms: number[]; complete: boolean } {
  const terms: number[] = [];
  let cur = r.start;
  for (;;) {
    if (rangeCrossed(r, cur)) return { terms, complete: true };
    terms.push(cur);
    const next = rangeNext(r, cur);
    if (next === undefined || next === cur) return { terms, complete: true };
    if (terms.length >= cap) {
      // At the bound exactly, look one step (inclusive bound).
      return { terms, complete: rangeCrossed(r, next) };
    }
    cur = next;
  }
}

const rangeTerm = (r: RangeValue, code: number): Value =>
  r.elem === "char" ? { kind: "char", code } : code;

function rangeTermAt(r: RangeValue, index: number): Value {
  if (index >= 0) {
    if (index > 1000000) return "void";
    let cur = r.start;
    for (let i = 0; ; i++) {
      if (rangeCrossed(r, cur)) return "void";
      if (i === index) return rangeTerm(r, cur);
      const next = rangeNext(r, cur);
      if (next === undefined || next === cur) return "void";
      cur = next;
    }
  }
  const { terms, complete } = rangeTerms(r, RANGE_CAP);
  if (!complete) return "void";
  const i = terms.length + index;
  return i < 0 ? "void" : rangeTerm(r, terms[i] as number);
}

const RANGE_OPS = ["~", "~+", "~-", "~*", "~/", "~^"];

/** RANGE word: op code into RANGE_OPS. `a ~ b` interval,
 *  `a ~+ d` open progression, a following `~ end` caps, a
 *  stepped op on a range re-steps it keeping its end. The
 *  birth follows the start; the right side is read by code.
 *  A written !_ end/step seat leaves the range unestablished
 *  (range-end-void, #313 Q1): the whole is !_. An open
 *  progression is written without an end seat, a different
 *  writing. */
function rangeMake(opCode: number, l: Value, r: Value): Value {
  const op = RANGE_OPS[opCode] as string;
  if (l === "void" || r === "void") return "void";
  const rc = typeof r === "number" ? r : isChar(r) ? r.code : undefined;
  if (rc === undefined) return "void";
  if (op === "~") {
    if (isRange(l)) return { ...l, end: rc };
    if (isChar(l)) {
      return { kind: "range", start: l.code, op, param: 1, end: rc, elem: "char" };
    }
    if (typeof l === "number") {
      return { kind: "range", start: l, op, param: 1, end: rc, elem: "int" };
    }
  } else {
    if (isRange(l)) return { ...l, op, param: rc };
    if (isChar(l)) {
      return { kind: "range", start: l.code, op, param: rc, elem: "char" };
    }
    if (typeof l === "number") {
      return { kind: "range", start: l, op, param: rc, elem: "int" };
    }
  }
  return "void";
}

/** Positional get (R26): negative counts from the back, a
 *  structure's positions are its fields in written order, a
 *  scalar reads as a List of length 1, !_ as length 0. */
function getAt(target: Value, index: number): Value {
  const at = (length: number): number | undefined => {
    const i = index < 0 ? length + index : index;
    return i >= 0 && i < length ? i : undefined;
  };
  if (target === "void") return "void";
  if (Array.isArray(target)) {
    const i = at(target.length);
    return i === undefined ? "void" : (target[i] as Value);
  }
  if (isStr(target)) {
    const chars = [...target.text];
    const i = at(chars.length);
    return i === undefined ? "void"
      : { kind: "char", code: (chars[i] as string).codePointAt(0) as number };
  }
  if (isStruct(target)) {
    const i = at(target.fields.length);
    return i === undefined ? "void" : (target.fields[i] as [number, Value])[1];
  }
  if (isRange(target)) return rangeTermAt(target, index);
  // A function is not data: a get on it is !_ (its address
  // reads as the scalar it is).
  if (isFn(target)) return "void";
  return at(1) === undefined ? "void" : target;
}

function sliceIndices(length: number, from: number, to: number | undefined):
  number[] {
  const norm = (p: number): number => (p < 0 ? length + p : p);
  const start = norm(from);
  if (start < 0 || start >= length) return [];
  const end = to === undefined ? length - 1 : norm(to);
  const step = end >= start ? 1 : -1;
  const idx: number[] = [];
  for (let i = start; i >= 0 && i < length; i += step) {
    idx.push(i);
    if (i === end) break;
  }
  return idx;
}

// Slice modes: 0 = [a ~ b] / a~ key (a string stays a string,
// a length-1 slice is the element itself, an empty slice is
// !_); 1 = [k] / ~k one-position vessel (a List gives a List
// of one, a structure a structure of one field, a string the
// char itself); 2 = pattern spread from a position: the
// remaining vessel as one cell, never melted (the SNIR seat
// reading -- a length-1 rest is still a vessel, an empty
// rest the empty vessel; the evaluator's sequence collapse
// is a value-level reading the seat does not take);
// 3 = postfix ~ materialize (range/string become a sequence,
// a structure and a scalar stand).
function sliceValue(target: Value, from: number, to: number | undefined,
                    mode: number): Value {
  if (target === "void") return "void";
  if (isStruct(target)) {
    const idx = sliceIndices(target.fields.length, from, to);
    if (idx.length === 0) return "void";
    return { kind: "struct",
      fields: idx.map((i) => target.fields[i] as [number, Value]) };
  }
  if (isRange(target)) {
    // Mode 1 past the position bound is !_ (termAt's bound).
    if (mode === 1 && from > 1000000) return "void";
    const needFull = to === undefined || from < 0 || (to !== undefined && to < 0);
    // A slice key (mode 0) enumerates one sentinel term
    // past the bound, as the evaluator does; spread/tail/
    // materialize take the bound itself.
    const cap = needFull ? (mode === 0 ? RANGE_CAP + 1 : RANGE_CAP)
      : Math.min(Math.max(from, to as number),
          Math.min(from, to as number) + RANGE_CAP) + 1;
    const { terms, complete } = rangeTerms(target, cap);
    // A slice needing the end, past the bound or open, is
    // !_ -- never the truncated terms as the range.
    if (needFull && !complete) return "void";
    const idx = sliceIndices(terms.length, from, to);
    if (idx.length > RANGE_CAP) return "void";
    if (idx.length === 0) return mode === 2 ? [] : "void";
    const items = idx.map((i) => rangeTerm(target, terms[i] as number));
    return mode === 1 || mode === 2 ? items
      : items.length === 1 ? (items[0] as Value) : items;
  }
  if (isStr(target)) {
    const chars = [...target.text]
      .map((c) => ({ kind: "char", code: c.codePointAt(0) as number }) as Value);
    const idx = sliceIndices(chars.length, from, to);
    if (idx.length === 0) return mode === 2 ? { kind: "str", text: "" } : "void";
    const items = idx.map((i) => chars[i] as Value);
    if ((mode === 0 && items.length > 1) || mode === 2) {
      return { kind: "str",
        text: items.map((c) => String.fromCodePoint((c as CharValue).code)).join("") };
    }
    return items.length === 1 ? (items[0] as Value) : items;
  }
  if (Array.isArray(target)) {
    const idx = sliceIndices(target.length, from, to);
    if (idx.length === 0) return mode === 2 ? [] : "void";
    const items = idx.map((i) => target[i] as Value);
    // Materialize (mode 3) of a list is the list: a
    // one-vessel list [[1 1]] must not melt to [1 1]
    // before a spread reads it.
    if (mode === 1 || mode === 2 || mode === 3) return items;
    if (items.length !== 1) return items;
    // Slice seat (2026-12-25): a length-1 slice whose
    // element is itself a vessel keeps its 段, as the
    // evaluator reads it -- [[0 8]] ' 0~ is the one-cell
    // list, not the cell [0 8]. A scalar element still
    // collapses to the element itself.
    const only = items[0] as Value;
    return Array.isArray(only) || isStr(only) || isStruct(only) ||
      isRange(only) || isFn(only) ||
      (typeof only === "object" &&
        (only.kind === "addr" || only.kind === "place"))
      ? items : only;
  }
  if (isFn(target)) return mode === 2 ? [] : "void";
  // A scalar reads as a List of length 1. A plain slice of a
  // non-Int scalar has no reading in the evaluator.
  if (mode === 0 && typeof target !== "number") return "void";
  // Guard empty vessel (2026-12-25): a scalar's rest past
  // its one element is the empty vessel, present as a
  // vessel like an array rest -- not void. The direct
  // and LLVM seats already read it present; the word
  // stream answered void and the guard fell through.
  if (sliceIndices(1, from, to).length === 0) {
    return mode === 2 ? [] : "void";
  }
  return target;
}

function headValue(v: Value): Value {
  if (Array.isArray(v)) return v[0] ?? "void";
  if (isStr(v) || isStruct(v) || isRange(v)) return getAt(v, 0);
  return "void";
}

function tailValue(v: Value): Value {
  if (Array.isArray(v)) return v.slice(1);
  if (isStr(v)) {
    const chars = [...v.text];
    return chars.length === 0 ? "void"
      : { kind: "str", text: chars.slice(1).join("") };
  }
  if (isStruct(v)) {
    return v.fields.length <= 1 ? "void"
      : { kind: "struct", fields: v.fields.slice(1) };
  }
  if (isRange(v)) {
    // The remaining terms as a sequence (the spread reading);
    // an empty range's tail is the empty sequence.
    const { terms, complete } = rangeTerms(v, RANGE_CAP);
    if (!complete) return "void";
    return terms.slice(1).map((t) => rangeTerm(v, t));
  }
  return "void";
}

function emptyValue(v: Value): Value {
  if (Array.isArray(v)) return v.length === 0 ? 1 : 0;
  if (isStr(v)) return v.text.length === 0 ? 1 : 0;
  if (isStruct(v)) return v.fields.length === 0 ? 1 : 0;
  if (isRange(v)) return rangeCrossed(v, v.start) ? 1 : 0;
  return 0;
}

/** Boundary norm ||x|| (2026-12-25, Lambek Boundary.lean;
 *  surface ruling 2026-12-26, leak fix 2026-12-28): the
 *  internal descriptor [length, forward, backward,
 *  present] stays VM-internal (seat annotation); the
 *  surface answer is the length alone, an Int.
 *  !_ is absent -- the surface is !_ itself, length
 *  contribution 0; an empty vessel is present at length 0;
 *  a scalar is one present seat.
 *  A function/address cell has no proved descriptor:
 *  the interpreter refuses it by name, so this stream
 *  refuses by name too and the compiled routes exit 99
 *  -- answering !_ would break result preservation
 *  (boundary-fn-addr-path-divergence, Lambek 2026-12-25;
 *  outside the result-preservation proof, never Certified). */
function boundaryValue(v: Value): Value {
  const descriptor = (length: number): Value => length;
  if (v === "void") return "void";
  if (Array.isArray(v)) return descriptor(v.length);
  if (isStr(v)) return descriptor([...v.text].length);
  if (isStruct(v)) return descriptor(v.fields.length);
  if (isRange(v)) {
    const { terms, complete } = rangeTerms(v, RANGE_CAP);
    return complete ? descriptor(terms.length) : "void";
  }
  if (typeof v === "number" || isFloat(v) || isChar(v) || isPlace(v)) {
    return descriptor(1);
  }
  throw new Error(
    "boundary norm ||x|| of a function/address " +
    "(boundary-fn-addr-path-divergence: named refusal)");
}

function emitValue(io: Io, v: Value): void {
  if (typeof v === "number") io.log.push(v);
  else if (isFloat(v)) io.log.push(v.value);
  else if (isChar(v)) io.log.push(String.fromCodePoint(v.code));
  else if (isStr(v)) io.log.push(v.text);
}

// ----------------------------------------------------------------
// Lisp form
// Node tags: 1 lit, 2 name, 3 apply, 4 infix(op,l,r),
// 6 construct(items), 9 pattern-lambda(elems,body),
// 10 block(rows of [guard,body]; guard 0 = fallthrough),
// 12 emit(expr)  -- IO proc as a tree node needing a sequence
//                   construct around it to order effects.
export type Node = unknown[];

type Env = Map<string, Value>;
type Defs = Map<string, Node>;

function arith(op: string, a: Value, b: Value): Value {
  // Surviving-side law (evaluate.ts V5): a !_ operand binds
  // nothing, for every arithmetic op -- 7 + !_ = 7 - !_ =
  // 7 * !_ = 7 / !_ = 7. (The first SNIR slice carried it on
  // ADD only; the real evaluator does not.)
  if (a === "void") return isFn(b) || isAddr(b) || isPlace(b) ? "void" : b;
  if (b === "void") return isFn(a) || isAddr(a) || isPlace(a) ? "void" : a;
  // A function at an operator site is !_ (V4: a leftover
  // whole function at an evaluation site disappears), and
  // an address beside a value operator is the carried !_:
  // either way the surviving side stands.
  if (isFn(a) || isAddr(a) || isPlace(a)) {
    return isFn(b) || isAddr(b) || isPlace(b) ? "void" : b;
  }
  if (isFn(b) || isAddr(b) || isPlace(b)) return a;
  if (isFloat(a) || isFloat(b)) {
    // A float on either side lifts the operation to Float;
    // Ints and chars join by value. No silent infinities or
    // NaNs: the operation has no solution, answer !_.
    const fa = numOf(a); const fb = numOf(b);
    if (fa === undefined || fb === undefined) return "void";
    let n: number;
    if (op === "+") n = fa + fb;
    else if (op === "-") n = fa - fb;
    else if (op === "*") n = fa * fb;
    else if (op === "/") { if (fb === 0) return "void"; n = fa / fb; }
    else if (op === "%") { if (fb === 0) return "void"; n = fa % fb; }
    else return "void";
    return Number.isFinite(n) ? { kind: "float", value: n } : "void";
  }
  const na = numOf(a); const nb = numOf(b);
  if (na === undefined || nb === undefined) return "void";
  let n: number;
  if (op === "+") n = na + nb;
  else if (op === "-") n = na - nb;
  else if (op === "*") n = na * nb;
  else if (op === "/") {
    if (nb === 0) return "void";
    n = Math.trunc(na / nb); // truncates toward zero
  } else if (op === "%") {
    if (nb === 0) return "void";
    n = na % nb; // remainder sign follows the dividend
  } else return "void";
  // Shifting one char by a number (+ or -) gives a char;
  // every other combination gives a number.
  if (isChar(a) !== isChar(b) && (op === "+" || op === "-")) {
    return isCharCode(n) ? { kind: "char", code: n } : "void";
  }
  return n;
}

// Comparison kernels answer 1 / 0, or !_ where the two sides
// have no common order (the witness form in the emitter turns
// a !_ kernel into a !_ answer, never into the left side).
function compareText(a: string, b: string): number {
  const ca = [...a]; const cb = [...b];
  for (let i = 0; i < Math.min(ca.length, cb.length); i++) {
    const d = (ca[i] as string).codePointAt(0) as number -
      ((cb[i] as string).codePointAt(0) as number);
    if (d !== 0) return d;
  }
  return ca.length - cb.length;
}

function orderOf(a: Value, b: Value): number | undefined {
  // Magnitude order: an Int by value, a Char by code,
  // beside each other as within each kind (evaluate.ts).
  if ((typeof a === "number" || isChar(a)) &&
      (typeof b === "number" || isChar(b))) {
    const na = numOf(a) as number; const nb = numOf(b) as number;
    return na < nb ? -1 : na > nb ? 1 : 0;
  }
  if (isStr(a) && isStr(b)) return compareText(a.text, b.text);
  if (isPlace(a) && isPlace(b)) {
    return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; // unsigned
  }
  if (isFloat(a) || isFloat(b)) {
    const na = numOf(a); const nb = numOf(b);
    if (na !== undefined && nb !== undefined) {
      return na < nb ? -1 : na > nb ? 1 : 0;
    }
  }
  return undefined; // e.g. Char beside Int: no order reading
}

/** The scalar seat of `=` / `!=` (eq-scalar-seat, #313
 *  Q1; evaluate.ts isScalarSeat): the number family, a
 *  Char, and an Address. A present string, sequence,
 *  structure, range or function stands outside it. */
function isScalarSeat(v: Value): boolean {
  return typeof v === "number" || isFloat(v) || isChar(v) ||
    isAddr(v) || isPlace(v);
}

/** `=` inside its scalar seat: by value within a family,
 *  an address by its key. Outside the seat `=` does not
 *  hold (the kernel answers 0, the witness `!_`), and
 *  `!=` answers `!_` there too (pfCompare) — never the
 *  identity reading. */
function equalByValue(a: Value, b: Value): boolean {
  if (!isScalarSeat(a) || !isScalarSeat(b)) return false;
  // A lifted function's identity is its address (R62): the
  // same code with the same bound cells is the same one.
  if (isAddr(a) && isAddr(b)) {
    return a.code === b.code && a.bound.length === b.bound.length &&
      a.bound.every((v, i) => deepEqual(v, b.bound[i] as Value));
  }
  if (isPlace(a) && isPlace(b)) return a.at === b.at;
  if (isChar(a) && isChar(b)) return a.code === b.code;
  if (isFloat(a) || isFloat(b)) {
    const na = numOf(a); const nb = numOf(b);
    return na !== undefined && nb !== undefined && na === nb;
  }
  const na = numOf(a); const nb = numOf(b);
  if (na !== undefined && nb !== undefined) return na === nb;
  return false;
}

/** `==` : the entity's data being the same, nothing else.
 *  Kind-strict (2.0 == 2 and \a == 97 do not hold), except a
 *  string against a written-out char sequence. */
function deepEqual(a: Value, b: Value): boolean {
  if (typeof a === "number" && typeof b === "number") return a === b;
  if (isFloat(a) && isFloat(b)) return a.value === b.value;
  if (isChar(a) && isChar(b)) return a.code === b.code;
  if (isStr(a) || isStr(b)) {
    const chars = (v: Value): number[] | undefined =>
      isStr(v) ? [...v.text].map((c) => c.codePointAt(0) as number)
        : Array.isArray(v) && v.every(isChar)
          ? v.map((c) => (c as CharValue).code) : undefined;
    const ca = chars(a); const cb = chars(b);
    return ca !== undefined && cb !== undefined &&
      ca.length === cb.length && ca.every((c, i) => c === cb[i]);
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length &&
      a.every((item, i) => deepEqual(item, b[i] as Value));
  }
  if (isStruct(a) && isStruct(b)) {
    // An absent seat is data (struct-field-void-seat):
    // void against void in the same seat holds.
    return a.fields.length === b.fields.length &&
      a.fields.every((f, i) => {
        const g = b.fields[i] as [number, Value];
        return f[0] === g[0] &&
          (f[1] === "void" && g[1] === "void" || deepEqual(f[1], g[1]));
      });
  }
  if (isRange(a) && isRange(b)) {
    return a.elem === b.elem && a.start === b.start && a.op === b.op &&
      a.param === b.param && a.end === b.end;
  }
  if (isAddr(a) && isAddr(b)) return equalByValue(a, b);
  if (isPlace(a) && isPlace(b)) return a.at === b.at;
  // Functions only as the same closure object; two closures
  // of one code are two (evaluate: `inc == inc` is !_ --
  // the site reading voids both sides before == is asked).
  return false;
}

function compareKernel(op: string, a: Value, b: Value): Value {
  if (a === "void" || b === "void") return "void";
  if (op === "=") return equalByValue(a, b) ? 1 : 0;
  if (op === "==") return deepEqual(a, b) ? 1 : 0;
  const c = orderOf(a, b);
  if (c === undefined) return "void";
  return (op === "<" ? c < 0 : c <= 0) ? 1 : 0;
}

export function runLisp(
  node: Node, defs: Defs, io: Io, env: Env = new Map(),
): Value {
  const tag = node[0] as number;
  if (tag === 1) return node[1] as number;
  if (tag === 2) {
    const name = node[1] as string;
    if (env.has(name)) return env.get(name) as Value;
    const def = defs.get(name);
    return def ? runLisp(def, defs, io) : "void";
  }
  if (tag === 3) {
    const f = runLisp(node[1] as Node, defs, io, env);
    const a = runLisp(node[2] as Node, defs, io, env);
    if (!Array.isArray(f) || (f as unknown[])[0] !== "closure") return "void";
    const [, elems, body, captured] = f as unknown as
      [string, string[], Node, Env];
    // Pattern seat: elems bind positionally; a spread elem
    // "~xs" binds the remaining items as one list value.
    const items = Array.isArray(a) ? a : [a];
    const inner = new Map(captured);
    elems.forEach((e, i) => {
      if (e.startsWith("~")) inner.set(e.slice(1), items.slice(i));
      else inner.set(e, items[i] ?? "void");
    });
    return runLisp(body, defs, io, inner);
  }
  if (tag === 4) {
    const op = node[1] as string;
    const l = runLisp(node[2] as Node, defs, io, env);
    if (op === "'") { // get: rows ' 0
      const idx = runLisp(node[3] as Node, defs, io, env);
      return typeof idx === "number" ? getAt(l, idx) : "void";
    }
    if (op === "present") return l === "void" ? 0 : 1;
    const r = runLisp(node[3] as Node, defs, io, env);
    return arith(op, l, r);
  }
  if (tag === 6) {
    return (node[1] as Node[]).map((n) => runLisp(n, defs, io, env));
  }
  if (tag === 9) return ["closure", node[1], node[2], env] as unknown as Value;
  if (tag === 10) {
    for (const row of node[1] as Node[]) {
      const guard = row[0] as Node | 0;
      if (guard === 0) return runLisp(row[1] as Node, defs, io, env);
      const g = runLisp(guard, defs, io, env);
      if (g !== "void" && g !== 0) return runLisp(row[1] as Node, defs, io, env);
    }
    return "void";
  }
  if (tag === 12) {
    const v = runLisp(node[1] as Node, defs, io, env);
    emitValue(io, v);
    return v; // # returns the written value/address
  }
  return "void";
}

// Pin on the Lisp side attaches to an apply seat in the tree;
// finding seats means walking the tree with names in scope.
export function lispApplySeats(node: Node, out: string[] = []): string[] {
  if (!Array.isArray(node)) return out;
  if (node[0] === 3 && Array.isArray(node[1]) && (node[1] as Node)[0] === 2) {
    out.push((node[1] as Node)[1] as string);
  }
  for (const part of node) if (Array.isArray(part)) lispApplySeats(part, out);
  return out;
}

export function lispSize(node: unknown): number {
  if (!Array.isArray(node)) return 1;
  return 1 + node.reduce<number>((s, p) => s + lispSize(p), 0);
}

// ----------------------------------------------------------------
// Forth form
// Word = [opcode, operand?]. A vessel is one stack cell.
// Vocabulary (2026-12-24 extensions in the later blocks):
//   LIT VOID NIL LIST DUP SWAP DROP HEAD TAIL EMPTY
//   ADD SUB MUL DIV MOD LT LE EQ(=) DEQ(==) NEG
//   PICK SLIDE PRESENT GET JMP JZ CALL RET HALT EMIT
//   FLIT <float> CLIT <codepoint> STRMAKE <n char cells>
//   STRUCT <n (id,value) pairs> GETFIELD <field id>
//   PGET <index<<20 | field id>  pattern-seat element: a
//     structure binds by field name, anything else by position
//   RANGE <op code into ~ ~+ ~- ~* ~/ ~^>
//   SLICE (target from to|void) GETONE (target at)
//   SPREAD (target from) MAT (target)
//   REST <index<<20 | idCount> (vessel id...) pattern spread:
//     a structure's rest is its unused fields, anything else
//     spreads from the position
//   CLOSURE <name:nCaptures>  pop captures, push a function
//     cell (code + bound cells); APPLY <mode> (fn arg):
//     partial application binds one more cell, a full mouth
//     row calls, surplus stacks behind the answer. Mode is
//     the argument's spread reading (R35): 0 whole (a name,
//     a get, a call result stands in the first seat),
//     1 written vessel (spreads over plain mouths),
//     2 force (a compose stage's answer spreads as it
//     stands; a ~ spread term likewise)
//   PLACE <at>  a width-8 place address cell (other widths
//     stay named open at the emitter); FORCE on a place is
//     the @ read of one word from the host-bound region,
//     GET on a place reads the word at a position, an
//     open slice of a place advances the place
//   ADDR ($) FORCE (@) SITE (a leftover function at an
//     evaluation site is !_) ISFN CHECKFN <identity name>
//     (a compose stage: a function stands, !_ drops to the
//     identity, anything else is !_ -- evaluate refuses a
//     non-function stage by name; the word stream answers
//     !_ and the emitter names statically-known cases)
//   MAPAPPLY (fn arg)  map: apply to each item (a sequence's
//     items, a string's chars, else the thing itself),
//     !_ answers drop, one answer stands alone
//   FOLDOP <op code into + - * / < <= > >= = == %>
//   PFCMP <packed> (l r)  point-free / negation comparison
//     witness: op<<3 | pointfree<<2 | missingRight<<1 | unit
//   ROWSTEP <packed> (accList item)  one term onto a row
//     (R47): vessel<<0 | bracketItem<<1 | spreadItem<<2 |
//     spreadMode<<3 --
//     an open mouth on top receives the term, !_ drops, a
//     sequence term spreads into a bare row unless bracketed
//   ROWFINISH <vessel>  collapse a row accumulator
//   BOUNDARY (x)  ||x|| surface length Int (the internal
//     descriptor [length forward backward present] rides
//     the seat annotation, never the surface); !_ -> !_
//   XORVAL (l r)  the ; edge: exactly one side a value
//   PRODUCT <n>  the comma product (V4/R61): !_ factors
//     drop, one standing factor stands, whole-function
//     factors void together when 2+ stand
export type Word = [string, (number | string)?];

export interface ForthProgram {
  words: Word[];               // main stream, ends HALT
  defs: Map<string, Word[]>;   // each ends RET
  /** Mouths per definition, for APPLY/CLOSURE. */
  fns?: Map<string, FnInfo>;
  /** Field id -> field name (name-as-seat-claim): the
   *  STRUCT/GETFIELD/PGET operands carry ids only, so
   *  the name a tag key claims travels beside the word
   *  stream, never in a cell. A program without it
   *  (hand-built, selfhost worker) claims no name seat:
   *  name-seat-claim-selfhost-parity, named open. */
  fieldNames?: Map<number, string>;
}

/** Canonical SNIR word set (2026-12-26, SNIR-first entrance).
 *  This table is the word-set side of snir-word-set-complete:
 *  every word the interpreter, seat annotation, x64 lowering,
 *  and LLVM lowering dispatch on has one row here, with its
 *  operand kind and stack effect. Target lowering rows live
 *  in codegen-direct.ts (SNIR_LOWERING); a word absent here
 *  is a named refusal everywhere, never a silent !_ or a
 *  misnamed unpinned CALL. Effects use n for the numeric
 *  operand where the operand itself counts stack cells. */
export type SnirOperand = "none" | "number" | "name" |
  "closure" | "checkfn";
export interface SnirWordSpec {
  operand: SnirOperand;
  effect: string; // stack effect, e.g. "2 -> 1", "n -> 1"
}
const spec = (operand: SnirOperand, effect: string): SnirWordSpec =>
  ({ operand, effect });
export const SNIR_WORDS: Record<string, SnirWordSpec> = {
  LIT: spec("number", "0 -> 1"), FLIT: spec("number", "0 -> 1"),
  CLIT: spec("number", "0 -> 1"), PLACE: spec("number", "0 -> 1"),
  VOID: spec("none", "0 -> 1"), NIL: spec("none", "0 -> 1"),
  LIST: spec("number", "n -> 1"), STRMAKE: spec("number", "n -> 1"),
  STRUCT: spec("number", "2n -> 1"),
  DUP: spec("none", "1 -> 2"), SWAP: spec("none", "2 -> 2"),
  DROP: spec("none", "1 -> 0"), PICK: spec("number", "0 -> 1"),
  SLIDE: spec("number", "n+1 -> 1"),
  HEAD: spec("none", "1 -> 1"), TAIL: spec("none", "1 -> 1"),
  EMPTY: spec("none", "1 -> 1"), BOUNDARY: spec("none", "1 -> 1"),
  ADD: spec("none", "2 -> 1"), SUB: spec("none", "2 -> 1"),
  MUL: spec("none", "2 -> 1"), DIV: spec("none", "2 -> 1"),
  MOD: spec("none", "2 -> 1"), LT: spec("none", "2 -> 1"),
  LE: spec("none", "2 -> 1"), EQ: spec("none", "2 -> 1"),
  DEQ: spec("none", "2 -> 1"), NEG: spec("none", "1 -> 1"),
  PRESENT: spec("none", "1 -> 1"), GET: spec("none", "2 -> 1"),
  GETFIELD: spec("number", "1 -> 1"), PGET: spec("number", "1 -> 1"),
  RANGE: spec("number", "2 -> 1"), SLICE: spec("none", "3 -> 1"),
  GETONE: spec("none", "2 -> 1"), SPREAD: spec("none", "2 -> 1"),
  REST: spec("number", "1+n -> 1"), MAT: spec("none", "1 -> 1"),
  JMP: spec("number", "0 -> 0"), EMIT: spec("none", "1 -> 1"),
  JZ: spec("number", "1 -> 0"), CALL: spec("name", "pin"),
  CLOSURE: spec("closure", "n -> 1"), APPLY: spec("number", "2 -> 1"),
  MAPAPPLY: spec("none", "2 -> 1"), ADDR: spec("none", "1 -> 1"),
  FORCE: spec("none", "1 -> 1"), SITE: spec("none", "1 -> 1"),
  ISFN: spec("none", "1 -> 1"), CHECKFN: spec("checkfn", "1 -> 1"),
  FOLDOP: spec("number", "1 -> 1"), PFCMP: spec("number", "2 -> 1"),
  ROWSTEP: spec("number", "2 -> 1"),
  ROWFINISH: spec("number", "1 -> 1"),
  XORVAL: spec("none", "2 -> 1"), PRODUCT: spec("number", "n -> 1"),
  RET: spec("none", "terminal"), HALT: spec("none", "terminal"),
};
export const SNIR_WORD_NAMES: string[] = Object.keys(SNIR_WORDS);
export const snirWordSpec = (op: string): SnirWordSpec | undefined =>
  SNIR_WORDS[op];

const FOLD_OPS = ["+", "-", "*", "/", "<", "<=", ">", ">=", "=", "==", "%"];
const PFCMP_OPS = ["<", "<=", ">", ">=", "=", "==", "!=", "!=="];

export function runForth(prog: ForthProgram, io: Io): Value {
  const stack: Value[] = [];
  const pop = (): Value => stack.pop() ?? "void";
  let steps = 0;
  const infoOf = (code: string, boundLen: number): FnInfo =>
    prog.fns?.get(code) ?? { arity: 1, captures: boundLen };
  // One word from the host-bound stdin region at a place
  // (evaluate.ts @place / get on a place): word 0 is the
  // length, words 1.. are code points. Outside the region,
  // past the written words, or with no device bound, !_.
  const placeWord = (at: number): Value => {
    if (io.input === undefined) return "void";
    const offset = at - STDIN_PLACE_BASE;
    if (offset < 0 || offset % 8 !== 0) return "void";
    const index = offset / 8;
    if (index === 0) return io.input.length;
    return index <= io.input.length
      ? (io.input[index - 1] as number) : "void";
  };
  const hasOpenMouth = (v: Value): boolean =>
    isFn(v) && v.bound.length <
      infoOf(v.code, v.bound.length).captures +
      infoOf(v.code, v.bound.length).arity;

  // Run one word stream to its RET/HALT on the shared stack.
  // CALL and a full APPLY push a frame; MAPAPPLY/ROWSTEP and
  // a spreading APPLY need an answer in hand, so they run
  // the callee as a nested stream (applySync) -- the value
  // stack is shared either way, locals ride it as cells.
  function runStream(words: Word[]): void {
    const frames: { words: Word[]; pc: number }[] = [{ words, pc: 0 }];
    while (frames.length > 0) {
      if (++steps > 1000000) return; // named bound, cell only
      const fr = frames[frames.length - 1] as { words: Word[]; pc: number };
      const word = fr.words[fr.pc++];
      if (!word) { frames.pop(); continue; }
      const [op, arg] = word;
      if (op === "LIT") stack.push(arg as number);
      else if (op === "FLIT") stack.push({ kind: "float", value: arg as number });
      else if (op === "CLIT") stack.push({ kind: "char", code: arg as number });
      else if (op === "VOID") stack.push("void");
      else if (op === "PLACE") {
        stack.push({ kind: "place", at: arg as number, width: 8 });
      }
      else if (op === "NIL") stack.push([]);
      else if (op === "LIST") { // pop n cells -> one list cell
        const n = arg as number;
        stack.push(stack.splice(stack.length - n, n));
      } else if (op === "STRMAKE") { // pop n char cells -> one Str cell
        const n = arg as number;
        const items = stack.splice(stack.length - n, n);
        stack.push(items.every(isChar)
          ? { kind: "str",
              text: items.map((c) => String.fromCodePoint((c as CharValue).code)).join("") }
          : "void");
      } else if (op === "STRUCT") {
        // Pop n (field-id, value) pairs. A !_ field keeps
        // its seat (struct-field-void-seat, #313 Q1): later
        // fields do not shift up, and an all-!_ structure
        // stands as its seats.
        const n = arg as number;
        const cells = stack.splice(stack.length - 2 * n, 2 * n);
        const fields: [number, Value][] = [];
        for (let i = 0; i < n; i++) {
          const id = cells[2 * i] as Value;
          const value = cells[2 * i + 1] as Value;
          if (typeof id === "number") fields.push([id, value]);
        }
        stack.push(fields.length === 0 ? "void" : { kind: "struct", fields });
      } else if (op === "DUP") stack.push(stack[stack.length - 1] ?? "void");
      else if (op === "SWAP") {
        const a = pop(); const b = pop(); stack.push(a, b);
      } else if (op === "HEAD") stack.push(headValue(pop()));
      else if (op === "TAIL") stack.push(tailValue(pop()));
      else if (op === "EMPTY") stack.push(emptyValue(pop()));
      else if (op === "BOUNDARY") stack.push(boundaryValue(pop()));
      else if (op === "ADD" || op === "SUB" || op === "MUL" ||
               op === "DIV" || op === "MOD") {
        const b = pop();
        stack.push(arith(
          op === "ADD" ? "+" : op === "SUB" ? "-" : op === "MUL" ? "*" :
          op === "DIV" ? "/" : "%",
          pop(), b));
      } else if (op === "LT" || op === "LE" || op === "EQ" || op === "DEQ") {
        const b = pop();
        stack.push(compareKernel(
          op === "LT" ? "<" : op === "LE" ? "<=" : op === "EQ" ? "=" : "==",
          pop(), b));
      } else if (op === "NEG") {
        const v = pop();
        stack.push(typeof v === "number" ? -v
          : isFloat(v) ? { kind: "float", value: -v.value }
          : isChar(v) ? -v.code : "void");
      } else if (op === "DROP") pop();
      else if (op === "PICK") {
        stack.push(stack[stack.length - 1 - (arg as number)] ?? "void"); }
      else if (op === "SLIDE") { // keep top, drop n cells below it
        const top = pop(); stack.splice(stack.length - (arg as number), arg as number);
        stack.push(top); }
      else if (op === "PRESENT") stack.push(pop() === "void" ? 0 : 1);
      else if (op === "GET") { const idx = pop(); const v = pop();
        stack.push(isPlace(v)
          ? (typeof idx === "number" && idx >= 0
            ? placeWord(v.at + idx * v.width) : "void")
          : typeof idx === "number" ? getAt(v, idx) : "void"); }
      else if (op === "GETFIELD") {
        const v = pop();
        stack.push(isStruct(v)
          ? (v.fields.find(([id]) => id === (arg as number))?.[1] ?? "void")
          : "void");
      } else if (op === "PGET") {
        const v = pop();
        const packed = arg as number;
        stack.push(isStruct(v)
          ? (v.fields.find(([id]) => id === (packed & 0xfffff))?.[1] ?? "void")
          : getAt(v, packed >> 20));
      } else if (op === "RANGE") {
        const r = pop(); stack.push(rangeMake(arg as number, pop(), r));
      } else if (op === "SLICE") {
        const to = pop(); const from = pop(); const v = pop();
        // An open slice of a place advances the place by
        // words of its born width (evaluate.ts k~ key); a
        // bounded place slice is the unseen list of places
        // (pview), which this stream does not carry -- it
        // answers !_ and the seat stays MaybePlace, named.
        stack.push(isPlace(v)
          ? (typeof from === "number" && from >= 0 && to === "void"
            ? { kind: "place", at: v.at + from * v.width, width: v.width }
            : "void")
          : typeof from === "number" &&
            (typeof to === "number" || to === "void")
            ? sliceValue(v, from, to === "void" ? undefined : to, 0)
            : "void");
      } else if (op === "GETONE") {
        const at = pop(); const v = pop();
        stack.push(isPlace(v)
          ? (typeof at === "number" && at >= 0
            ? [{ kind: "place", at: v.at + at * v.width, width: v.width }]
            : "void")
          : typeof at === "number" ? sliceValue(v, at, at, 1) : "void");
      } else if (op === "SPREAD") {
        const from = pop(); const v = pop();
        stack.push(isPlace(v)
          ? (typeof from === "number" && from >= 0
            ? { kind: "place", at: v.at + from * v.width, width: v.width }
            : "void")
          : typeof from === "number"
            ? sliceValue(v, from, undefined, 2) : "void");
      } else if (op === "REST") {
        const packed = arg as number;
        const idCount = packed & 0xfffff;
        const ids = stack.splice(stack.length - idCount, idCount);
        const v = pop();
        const rest = isStruct(v)
          ? (v.fields.some(([id]) => !ids.includes(id))
            ? { kind: "struct" as const,
                fields: v.fields.filter(([id]) => !ids.includes(id)) }
            : "void" as const)
          : sliceValue(v, packed >> 20, undefined, 2);
        // Pattern whole-receive (struct element): a
        // spread at position 0 binding one element binds
        // the element itself, vessel or scalar ([~xs] on
        // [[0 8]] binds [0 8]), as the interpreter reads
        // it. A rest past the front keeps its vessel.
        stack.push((packed >> 20) === 0 && Array.isArray(rest) &&
          rest.length === 1 ? (rest[0] as Value) : rest);
      } else if (op === "MAT") stack.push(sliceValue(pop(), 0, undefined, 3));
      else if (op === "JMP") fr.pc = arg as number;
      else if (op === "EMIT") { // # : write once, value stays
        const v = stack[stack.length - 1];
        if (v !== undefined) emitValue(io, v);
      } else if (op === "JZ") { if (pop() === 0) fr.pc = arg as number; }
      else if (op === "CALL") {
        const body = prog.defs.get(arg as string);
        if (!body) { stack.push("void"); continue; }
        frames.push({ words: body, pc: 0 });
      } else if (op === "CLOSURE") {
        const text = arg as string;
        const cut = text.lastIndexOf(":");
        const code = text.slice(0, cut);
        const n = Number(text.slice(cut + 1));
        const bound = stack.splice(stack.length - n, n);
        stack.push({ kind: "fn", code, bound });
      } else if (op === "APPLY") {
        const a = pop(); const f = pop();
        const mode = arg as number;
        // A full mouth row calls in place (a frame); anything
        // else (partial, surplus, stacking, spread) answers
        // through applySync and pushes its one cell.
        if (isFn(f) && a !== "void" && !Array.isArray(a) &&
            f.bound.length + 1 ===
              infoOf(f.code, f.bound.length).captures +
              infoOf(f.code, f.bound.length).arity &&
            prog.defs.has(f.code)) {
          for (const cell of f.bound) stack.push(cell);
          stack.push(a);
          frames.push({ words: prog.defs.get(f.code) as Word[], pc: 0 });
        } else {
          stack.push(applySync(f, a, mode));
        }
      } else if (op === "ADDR") {
        const v = pop();
        stack.push(isFn(v) ? { kind: "addr", code: v.code, bound: v.bound }
          : isAddr(v) ? v : "void");
      } else if (op === "FORCE") {
        const v = pop();
        // @ lowers a function address back to the function,
        // and reads one word at a place (ask's face). Any
        // other value is !_ here; evaluate refuses a
        // non-address by name (named boundary).
        stack.push(isAddr(v) ? { kind: "fn", code: v.code, bound: v.bound }
          : isPlace(v) ? placeWord(v.at) : "void");
      } else if (op === "SITE") {
        const v = pop();
        stack.push(isFn(v) ? "void" : v);
      } else if (op === "ISFN") stack.push(isFn(pop()) ? 1 : 0);
      else if (op === "CHECKFN") {
        // Operand "identity:voidFn": a !_ stage drops out of
        // a composition (identity), a non-function stage
        // voids the whole application (voidFn); evaluate
        // refuses the latter by name (named boundary).
        const v = pop();
        const [idName, voidName] = (arg as string).split(":");
        stack.push(isFn(v) ? v
          : { kind: "fn",
              code: (v === "void" ? idName : voidName) as string,
              bound: [] });
      } else if (op === "MAPAPPLY") {
        const a = pop(); const f = pop();
        const items = Array.isArray(a) ? a
          : isStr(a) ? [...a.text].map((c) =>
              ({ kind: "char", code: c.codePointAt(0) as number }) as Value)
          : [a];
        const mapped: Value[] = [];
        for (const item of items) {
          const v = applySync(f, item, 2);
          if (v !== "void") mapped.push(v);
        }
        stack.push(mapped.length === 0 ? "void"
          : mapped.length === 1 ? (mapped[0] as Value) : mapped);
      } else if (op === "FOLDOP") {
        stack.push(foldOp(FOLD_OPS[arg as number] as string, pop()));
      } else if (op === "PFCMP") {
        const r = pop(); const l = pop();
        stack.push(pfCompare(arg as number, l, r));
      } else if (op === "ROWSTEP") {
        const item = pop();
        const acc = pop();
        stack.push(rowStep(Array.isArray(acc) ? acc : [], item, arg as number));
      } else if (op === "ROWFINISH") {
        const acc = pop();
        stack.push(rowFinish(Array.isArray(acc) ? acc : [], (arg as number) !== 0, (arg as number) === 2, (arg as number) === 3));
      } else if (op === "XORVAL") {
        const r = pop(); const l = pop();
        if (l === "void") stack.push(r);
        else if (r === "void") stack.push(l);
        else {
          const lValue = !isFn(l); const rValue = !isFn(r);
          stack.push(lValue === rValue ? "void" : lValue ? l : r);
        }
      } else if (op === "PRODUCT") {
        const n = arg as number;
        const values = stack.splice(stack.length - n, n);
        const factors = values.filter((v) => v !== "void");
        if (factors.length <= 1) {
          stack.push(factors[0] ?? "void");
        } else {
          const standing = factors.filter((v) => !isFn(v));
          stack.push(standing.length === 0 ? "void"
            : standing.length === 1 ? (standing[0] as Value) : standing);
        }
      } else if (op === "RET" || op === "HALT") frames.pop();
      else {
        // A word outside the canonical set is a named
        // refusal, never a silent !_ (snir-word-set-complete).
        throw new Error(`unknown SNIR word ${op} (named refusal)`);
      }
    }
  }

  function foldOp(op: string, a: Value): Value {
    const items = Array.isArray(a) ? a
      : isStr(a) ? [...a.text].map((c) =>
          ({ kind: "char", code: c.codePointAt(0) as number }) as Value)
      : [a];
    if (["+", "-", "*", "/", "%"].includes(op)) {
      let acc: Value = "void";
      let started = false;
      for (const item of items) {
        if (!started) { acc = item; started = true; }
        else acc = arith(op, acc, item);
      }
      return started ? acc : "void";
    }
    // Comparison fold (R31): min/max answer the extreme
    // itself; =/== answer the common value (deep) or !_.
    // A !_ term drops out. The fold's seat is its own
    // (eq-scalar-seat-fold, named open): the infix scalar
    // seat does not reach it here.
    let acc: Value | undefined;
    for (const item of items) {
      if (item === "void") continue;
      if (acc === undefined) { acc = item; continue; }
      if (op === "=" || op === "==") {
        if (!deepEqual(acc, item)) return "void";
      } else {
        const c = orderOf(acc, item);
        if (c === undefined) return "void"; // evaluate refuses by name
        if ((op === "<" || op === "<=") ? c > 0 : c < 0) acc = item;
      }
    }
    return acc ?? "void";
  }

  function pfCompare(packed: number, l: Value, r: Value): Value {
    const op = PFCMP_OPS[packed >> 3] as string;
    const pointfree = (packed & 4) !== 0;
    const unit = (packed & 1) !== 0;
    if (op === "!=" || op === "!==") {
      // Infix operands are evaluation sites: a leftover
      // function there is !_ before the question is asked.
      if (!pointfree && isFn(l)) l = "void";
      if (!pointfree && isFn(r)) r = "void";
      // The surviving-side law: a !_ is strictly not equal
      // to anything present.
      if (l === "void" || r === "void") {
        return l === "void" && r === "void" ? "void"
          : l === "void" ? r : l;
      }
      if (op === "!==") return deepEqual(l, r) ? "void" : l;
      // The scalar seat (eq-scalar-seat): a present
      // non-scalar side answers !_ for !=, as for =; the
      // place-number mix answers the carried !_.
      if (!isScalarSeat(l) || !isScalarSeat(r)) return "void";
      if (isPlace(l) !== isPlace(r)) {
        const other = isPlace(l) ? r : l;
        if (typeof other === "number" || isChar(other) || isFloat(other)) return "void";
      }
      if (pointfree && (typeof l !== "number" || typeof r !== "number")) {
        return "void"; // evaluate refuses by name
      }
      return equalByValue(l, r) ? "void" : l;
    }
    if (l === "void" || r === "void") return "void";
    if (op === "==") return deepEqual(l, r) ? l : "void";
    if (pointfree) {
      // A point-free order/= predicate reads Int only in the
      // evaluator; anything else is refused there by name
      // and answers !_ here (named boundary).
      if (typeof l !== "number" || typeof r !== "number") return "void";
      const holds = op === "<" ? l < r : op === "<=" ? l <= r
        : op === ">" ? l > r : op === ">=" ? l >= r : l === r;
      return holds ? (unit ? r : l) : "void";
    }
    return "void";
  }

  function rowStep(acc: Value[], item: Value, packed: number): Value[] {
    const vessel = (packed & 1) !== 0;
    const bracket = (packed & 2) !== 0;
    const spread = (packed & 4) !== 0;
    const mode = packed >> 3;
    if (item === "void") return acc;
    const top = acc[acc.length - 1];
    if (top !== undefined && hasOpenMouth(top)) {
      const result = applySync(top, item, mode);
      const rest = acc.slice(0, -1);
      if (result === "void") return rest;
      if (!vessel && Array.isArray(result)) return [...rest, ...result];
      if (!vessel && isStr(result)) return [...rest,
        ...[...result.text].map((c) =>
          ({ kind: "char", code: c.codePointAt(0) as number }) as Value)];
      return [...rest, result];
    }
    if (Array.isArray(item) && (spread || !vessel)) {
      return [...acc, ...item.filter((v) => v !== "void")];
    }
    if (isStr(item) && (spread || !vessel)) {
      return [...acc, ...[...item.text].map((c) =>
        ({ kind: "char", code: c.codePointAt(0) as number }) as Value)];
    }
    return [...acc, item];
  }

  function rowFinish(acc: Value[], vessel: boolean, keep = false, keepVesselElem = false): Value {
    const live = vessel
      ? acc.filter((v) => v !== "void")
      : acc.filter((v) => v !== "void" &&
          !(hasOpenMouth(v) &&
            acc.some((s) => !isFn(s) && s !== "void")));
    if (live.length === 0) return "void";
    // Flag 2 is the double-bracket vessel keep (ruling A):
    // [[2]] is the length-1 vessel. An ordinary vessel
    // row of one standing term still collapses, as the
    // selfhost code's row reading stands.
    if (keep) return live;
    // Flag 3 (struct element, 2026-12-25): a vessel row
    // whose one standing term is itself a vessel (list,
    // string, structure, range -- an address+length seat)
    // keeps the outer vessel: [[5 6]] has length 1, its
    // element [5 6] length 2. Collapsing melted the two
    // length seats into one. A scalar single still stands
    // alone, as the selfhost row reading stands.
    if (keepVesselElem && live.length === 1) {
      const only = live[0] as Value;
      if (Array.isArray(only) ||
          (typeof only === "object" &&
           (only.kind === "str" || only.kind === "struct" ||
            only.kind === "range"))) return live;
    }
    return live.length === 1 ? (live[0] as Value) : live;
  }

  /** Apply one thing to a value, answering in hand. A !_ at
   *  the mouth binds nothing; a !_ head lets the argument
   *  stand; two values stack (surplus); a function binds,
   *  calls, or -- fed a spreading vessel -- takes its items
   *  mouth by mouth, surplus stacking behind the answer. */
  function applySync(fn: Value, arg: Value, mode: number): Value {
    if (arg === "void") return fn;
    if (fn === "void") return arg;
    if (!isFn(fn)) {
      const items: Value[] = Array.isArray(fn) ? [...fn]
        : isStr(fn) ? [...fn.text].map((c) =>
            ({ kind: "char", code: c.codePointAt(0) as number }) as Value)
        : [fn];
      if (Array.isArray(arg)) items.push(...arg);
      else if (isStr(arg)) items.push(...[...arg.text].map((c) =>
        ({ kind: "char", code: c.codePointAt(0) as number }) as Value));
      else items.push(arg);
      const live = items.filter((v) => v !== "void");
      return live.length === 0 ? "void"
        : live.length === 1 ? (live[0] as Value) : live;
    }
    const info = infoOf(fn.code, fn.bound.length);
    if (mode !== 0 && Array.isArray(arg) &&
        fn.bound.length === info.captures && spreads(info, fn)) {
      let current: Value = fn;
      const items = [...arg];
      while (items.length > 0) {
        const item = items.shift() as Value;
        if (item === "void") continue;
        if (isFn(current) && hasOpenMouth(current)) {
          current = applySync(current, item, 0);
        } else {
          // Surplus stacks behind the answer (R35).
          const stacked: Value[] = Array.isArray(current)
            ? [...current] : current === "void" ? [] : [current];
          stacked.push(item, ...items.filter((v) => v !== "void"));
          const live = stacked.filter((v) => v !== "void");
          return live.length === 0 ? "void"
            : live.length === 1 ? (live[0] as Value) : live;
        }
      }
      return current;
    }
    if (fn.bound.length + 1 < info.captures + info.arity) {
      return { kind: "fn", code: fn.code, bound: [...fn.bound, arg] };
    }
    const body = prog.defs.get(fn.code);
    if (!body) return "void";
    const base = stack.length;
    for (const cell of fn.bound) stack.push(cell);
    stack.push(arg);
    runStream(body);
    const result = stack.length > base ? pop() : "void";
    stack.length = base;
    return result;
  }

  function spreads(info: FnInfo, fn: FnValue): boolean {
    const fed = fn.bound.length - info.captures;
    if (info.kind === "seats") {
      return info.arity - fed > 1 &&
        ((info.seatMask ?? 0) & (1 << fed)) === 0;
    }
    if (info.kind === "range") return fed === 0;
    return (info.kind === undefined || info.kind === "plain") &&
      info.arity > 1 && fed === 0;
  }

  runStream(prog.words);
  return pop();
}

// Stack-effect pin check. Types are seat shapes: "Int",
// "[Int ~Int]" (list seat), "Cell" (open seat, untyped carry).
// A pin gives CALL its effect; without a pin the result is Cell
// and downstream typed words report a named open seat instead
// of silently asserting. This is the per-word assert grain.
export type Seat = "Int" | "Float" | "Char" | "Str" | "Struct" |
  "Range" | "Fn" | "Addr" | "Place" |
  "[Int ~Int]" | "[Float ~Float]" | "[Char ~Char]" | "Cell";

const EFFECTS: Record<string, { in: Seat[]; out: Seat[] }> = {
  LIT: { in: [], out: ["Int"] },
  FLIT: { in: [], out: ["Float"] },
  CLIT: { in: [], out: ["Char"] },
  VOID: { in: [], out: ["Cell"] },
  NIL: { in: [], out: ["[Int ~Int]"] },
  HEAD: { in: ["[Int ~Int]"], out: ["Int"] },
  TAIL: { in: ["[Int ~Int]"], out: ["[Int ~Int]"] },
  EMPTY: { in: ["[Int ~Int]"], out: ["Int"] },
  // Length Int or !_ for an absent x: the union
  // rides as Cell in the pin check.
  BOUNDARY: { in: ["Cell"], out: ["Cell"] },
  ADD: { in: ["Int", "Int"], out: ["Int"] },
  SUB: { in: ["Int", "Int"], out: ["Int"] },
  MUL: { in: ["Int", "Int"], out: ["Int"] },
  DIV: { in: ["Int", "Int"], out: ["Int"] },
  MOD: { in: ["Int", "Int"], out: ["Int"] },
  LT: { in: ["Int", "Int"], out: ["Int"] },
  LE: { in: ["Int", "Int"], out: ["Int"] },
  EQ: { in: ["Int", "Int"], out: ["Int"] },
  DEQ: { in: ["Int", "Int"], out: ["Int"] },
  NEG: { in: ["Int"], out: ["Int"] },
  PRESENT: { in: ["Cell"], out: ["Int"] },
  GET: { in: ["[Int ~Int]", "Int"], out: ["Int"] },
  GETFIELD: { in: ["Struct"], out: ["Cell"] },
  PGET: { in: ["Cell"], out: ["Cell"] },
  RANGE: { in: ["Cell", "Cell"], out: ["Range"] },
  SLICE: { in: ["Cell", "Int", "Cell"], out: ["Cell"] },
  GETONE: { in: ["Cell", "Int"], out: ["Cell"] },
  SPREAD: { in: ["Cell", "Int"], out: ["Cell"] },
  REST: { in: ["Cell"], out: ["Cell"] },
  MAT: { in: ["Cell"], out: ["Cell"] },
  EMIT: { in: ["Int"], out: ["Int"] },
  APPLY: { in: ["Fn", "Cell"], out: ["Cell"] },
  MAPAPPLY: { in: ["Fn", "Cell"], out: ["Cell"] },
  PLACE: { in: [], out: ["Place"] },
  ADDR: { in: ["Cell"], out: ["Addr"] },
  // FORCE lowers an Addr to its Fn and reads a Place's
  // word as an Int; the union rides as Cell in the pin
  // check, the codegen annotate names each seat.
  FORCE: { in: ["Cell"], out: ["Cell"] },
  SITE: { in: ["Cell"], out: ["Cell"] },
  ISFN: { in: ["Cell"], out: ["Int"] },
  CHECKFN: { in: ["Cell"], out: ["Fn"] },
  FOLDOP: { in: ["Cell"], out: ["Cell"] },
  PFCMP: { in: ["Cell", "Cell"], out: ["Cell"] },
  ROWSTEP: { in: ["Cell", "Cell"], out: ["Cell"] },
  ROWFINISH: { in: ["Cell"], out: ["Cell"] },
  XORVAL: { in: ["Cell", "Cell"], out: ["Cell"] },
};

export interface PinCheck {
  ok: boolean;
  open: string[]; // named open seats, in stream order
  finalStack: Seat[];
}

export function checkForthPins(
  words: Word[], pins: Map<string, { in: Seat[]; out: Seat[] }>,
): PinCheck {
  const stack: Seat[] = [];
  const open: string[] = [];
  const compat = (want: Seat, got: Seat): boolean =>
    want === got || got === "Cell";
  for (const [op, arg] of words) {
    if (!snirWordSpec(op)) {
      open.push(`unknown word ${op}`);
      continue;
    }
    if (op === "HALT" || op === "RET") break;
    if (op === "DUP") { stack.push(stack[stack.length - 1] ?? "Cell"); continue; }
    if (op === "SWAP") {
      const a = stack.pop() ?? "Cell"; const b = stack.pop() ?? "Cell";
      stack.push(a, b); continue;
    }
    if (op === "LIST" || op === "STRMAKE") {
      const n = arg as number;
      const items = stack.splice(stack.length - n, n);
      if (items.some((s) => s === "Cell")) open.push(`${op} of open cell`);
      stack.push(op === "STRMAKE" ? "Str"
        : items.every((s) => s === "Float") && n > 0 ? "[Float ~Float]"
        : items.every((s) => s === "Char") && n > 0 ? "[Char ~Char]"
        : "[Int ~Int]");
      continue;
    }
    if (op === "REST") {
      const idCount = (arg as number) & 0xfffff;
      stack.splice(stack.length - idCount - 1, idCount + 1);
      stack.push("Cell"); continue;
    }
    if (op === "STRUCT") {
      const n = arg as number;
      const items = stack.splice(stack.length - 2 * n, 2 * n);
      if (items.some((s) => s === "Cell")) open.push("STRUCT of open cell");
      stack.push("Struct"); continue;
    }
    if (op === "JMP" || op === "DROP") {
      if (op === "DROP") stack.pop();
      continue;
    }
    if (op === "PICK") {
      stack.push(stack[stack.length - 1 - (arg as number)] ?? "Cell"); continue;
    }
    if (op === "SLIDE") {
      const top = stack.pop() ?? "Cell";
      stack.splice(stack.length - (arg as number), arg as number);
      stack.push(top); continue;
    }
    if (op === "JZ") {
      const got = stack.pop() ?? "Cell";
      if (!compat("Int", got)) open.push("JZ on non-Int");
      continue;
    }
    if (op === "CLOSURE") {
      const n = Number((arg as string).slice((arg as string).lastIndexOf(":") + 1));
      const caps = stack.splice(stack.length - n, n);
      if (caps.some((s) => s === "Cell" || s.startsWith("[") ||
          s === "Struct" || s === "Str" || s === "Range")) {
        open.push("CLOSURE capture on a dynamic seat ($/@ A/B ruling pending)");
      }
      stack.push("Fn");
      continue;
    }
    if (op === "PRODUCT") {
      stack.splice(stack.length - (arg as number), arg as number);
      stack.push("Cell");
      continue;
    }
    const eff = op === "CALL"
      ? pins.get(arg as string)
      : EFFECTS[op];
    if (!eff) { // unpinned CALL: result is an open Cell
      open.push(`CALL ${String(arg)} unpinned`);
      stack.push("Cell");
      continue;
    }
    for (let i = eff.in.length - 1; i >= 0; i--) {
      const got = stack.pop() ?? "Cell";
      if (got === "Cell" && eff.in[i] !== "Cell") {
        open.push(`${op} consumes open cell`);
      } else if (!compat(eff.in[i] as Seat, got)) {
        open.push(`${op} seat mismatch`);
      }
    }
    stack.push(...eff.out);
  }
  return { ok: open.length === 0, open, finalStack: stack };
}

// Serialized size: 1 byte opcode + 4 byte operand when present.
// Fixed-width words are the TTL/microcode reading.
export function forthBytes(prog: ForthProgram): number {
  let n = 0;
  const count = (ws: Word[]) => {
    for (const w of ws) n += w.length > 1 ? 5 : 1;
  };
  count(prog.words);
  for (const body of prog.defs.values()) count(body);
  return n;
}

export function forthWords(prog: ForthProgram): number {
  let n = prog.words.length;
  for (const body of prog.defs.values()) n += body.length;
  return n;
}
