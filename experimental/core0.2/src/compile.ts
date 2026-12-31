/**
 * The compiler: Sign -> WebAssembly, for the slice whose
 * types are determined by the operations in it.
 *
 * Ten pieces so far:
 *
 * 1. Values. A definition built from Int literals, the
 *    arithmetic operators `+ - * / %`, and names of other
 *    compiled definitions becomes a WebAssembly function
 *    exported under its name.
 *
 * 2. Functions. A plain lambda whose body is built from
 *    its parameters, Int literals, the operators below,
 *    compiled value names, and full applications of
 *    compiled functions becomes a WebAssembly function
 *    with one i64 parameter per mouth. A parameter is an
 *    i64 because the operations it flows into determine
 *    it; that is the language's own premise, and the
 *    compiler takes the operations as the contract.
 *    Parameters shadow definitions, as in the value
 *    stage. A definition may call itself.
 *
 * 3. Branches. Every compiled function returns a pair
 *    (i64 value, i32 present): the present flag is how
 *    `!_` is placed. With it, the comparisons
 *    `< <= > >= = == != !==` (the witness is the left,
 *    or the subject under the unit form — the literal
 *    0 with any order operator, or the literal 1 with
 *    `<=` / `>=`, beside a subject expression; a
 *    three-term chain gives the middle), and the
 *    logic operators `&`, `|` and `;` compile with the
 *    value stage's own readings: `&` and `|` do not
 *    read the side that cannot matter (so recursion
 *    written as `(n < 1 & 0) | n + (sum (n - 1))` really
 *    terminates), `;` is exactly-one-side, and arithmetic
 *    follows the surviving-side law: a `!_` operand binds
 *    nothing and the present operand answers. Division
 *    and remainder by zero answer `!_`, as in the value
 *    stage, where WASM would trap. At a call, if any
 *    argument is `!_` the application does not happen
 *    and the compiled answer is `!_` — the same answer
 *    the value stage gives when such an application
 *    stands at an Int site, where a leftover function
 *    drops to `!_`. The partial application itself,
 *    kept as a function, is piece 4.
 *
 * 4. Closures — delays. `$` lifts a function into a
 *    delay together with ALL the arguments it has
 *    already been given, and `@` takes a delay out and
 *    forces it, counting the coproduct added behind
 *    it: the captured arguments first, then the added
 *    ones, in order (the designer's statement of the
 *    pair, 2026-12-01). A delay is a record in the
 *    linear memory — function index, arity, captured
 *    count, an addressed flag, captured values. A
 *    partial application is the same delay without
 *    the `$`: `plus1 : add 1` is a closure, and
 *    applying it (or forcing `@q`, where
 *    `q : $[add 10]`) feeds the captured arguments
 *    first. Captured arguments must be arguments that
 *    cannot be `!_` (a `!_` at a mouth vanishes and
 *    shifts the rest, which would change the count);
 *    a capture that may be `!_` is skipped by name.
 *
 *    Where delays live (the designer's points,
 *    2026-12-01): a function is an object interned
 *    by its syntax tree — the same point-free chain
 *    or anonymous lambda, written twice, is one
 *    function at one address — and a bare function
 *    value is that function's static object at the
 *    bottom of memory, written once by the data
 *    segment and never overwritten. A delay with
 *    captured values is pushed on a delay stack
 *    growing down from the top of the memory arena: one
 *    evaluation (a call at depth 0) owns a segment,
 *    nested calls share it and copy nothing, and
 *    when the evaluation ends its result is
 *    snapshotted into the heap — the deep copy a
 *    definition (`name : value`) takes of its object
 *    at the definition's place — and the segment is
 *    reclaimed. A result whose shape the snapshot
 *    cannot traverse leaves its segment standing.
 *    Fewer definitions, fewer snapshots: point-free
 *    flow is the fast path, by design.
 *
 *    A value definition is computed once and then
 *    shared, as in the value stage, where a name is
 *    evaluated where it stands and the object is
 *    simply there afterwards: its wrapper keeps the
 *    first answer in a cell above the statics and
 *    later references read the cell. A definition
 *    standing on an input is shared like any other —
 *    an input is handed in before the first call,
 *    and the input's own name still reads its cell
 *    at every reference; only a definition whose
 *    computing writes with `#` is recomputed at
 *    each reference, as before, so a write happens
 *    as often as it did. A value stored from inside
 *    a call may point into the call's delay segment:
 *    a fully shaped value is snapshotted into the
 *    heap at the store itself, so nothing it holds
 *    can dangle; an untraversable shape instead
 *    marks the segment dirty and the outermost
 *    boundary leaves it standing, the same courtesy
 *    an untraversable result already receives.
 *
 * 5. Closures — reading a delay back. A function
 *    input is a parameter holding a delay's address
 *    (an Input is an address; the address is its
 *    type), and `@f` forces it: the record is read,
 *    the captured arguments go first and the added
 *    ones behind them, through a table and
 *    call_indirect dispatched on the record's arity.
 *    A parameter used under `@` is a function input;
 *    used as a number it is a number; used as both,
 *    the definition is skipped. A delay made by `$`
 *    is addressed, and only an addressed delay can be
 *    `@`-forced — a bare function value cannot, as in
 *    the value stage, where `@` of a non-address is
 *    not-yet (here the compiled answer is `!_`). `@f`
 *    as a value hands back the function itself: a
 *    copy of the record with the flag cleared. An
 *    anonymous function under a lift (`$[x ? x * 3]`)
 *    is compiled as an unnamed module function. A
 *    dynamic force's result is taken as an Int — the
 *    operations at the use site are the contract, as
 *    everywhere in this stage; overshooting the
 *    record's arity answers `!_` at an Int site, where
 *    the value stage stacks the surplus into a
 *    construct.
 *
 * 6. Composition. A composition (`inc dbl`) is a
 *    function whose stages run in written order, the
 *    value flowing from the first stage on (R40). It
 *    compiles as an unnamed module function, like an
 *    anonymous lambda: the parameters feed the first
 *    stage (which may itself be a partial application,
 *    its captured arguments already inside), and each
 *    later stage takes exactly the one value that
 *    flows into it. A stage that takes more or fewer
 *    than that one value, or a function handed from
 *    one stage to the next, waits for a later piece —
 *    the value stage holds such a composition's
 *    leftover stage as a function, which this slice
 *    does not pass along. A composition is a closure
 *    value like any other: it can be named, lifted
 *    with `$`, handed in as an input and forced with
 *    `@`. A `!_` in the flow stops it, as a void at a
 *    mouth stops an application.
 *
 * 7. Block bodies. A lambda whose body is an indented
 *    block compiles with the value stage's readings
 *    (V8): a procedure's rows run in order, a `!_` row
 *    ends the block with `!_` (the later rows are not
 *    read), and the last row answers; a branch block
 *    tries its branches in order — the first branch
 *    whose condition holds answers its value as it
 *    stands, `!_` included, with no fall-through to
 *    the next branch (branch-void-no-fallthrough,
 *    2026-12-31 ruling); a condition that does not
 *    hold moves on, the trailing bare row is the
 *    default, and no branch answering leaves `!_`.
 *    A branch value may
 *    itself be a block. Branches answering different
 *    kinds wait; branches answering different delays
 *    compile, the answer travelling as a record with
 *    no single denotation.
 *
 * 8. Sequences. A vessel, a written row and a `,`
 *    product are sequence records in the same memory:
 *    a length slot, then the elements — a computed
 *    `!_` element drops out (V3), and a sequence of
 *    no elements is `!_` (R84). A scalar reads as a
 *    sequence of length 1 everywhere: at a sequence
 *    mouth an Int argument is wrapped into a sequence
 *    of one, and a get on a scalar answers by the
 *    length-1 reading. Gets take literal keys (R21):
 *    a position (negative from the back, outside is
 *    `!_`), the one-position key of R79, and slices —
 *    inclusive, in either direction, clamped to the
 *    sequence; a slice stays a sequence here even at
 *    length 1, where the value stage answers the
 *    element itself. Folds (R31) combine a sequence
 *    in order; over a scalar they answer the scalar.
 *    A written vessel spreads over the mouths of a
 *    plain multi-mouth function when it comes first
 *    (R35) — with more elements than mouths it waits,
 *    where the value stage stacks the surplus. A
 *    pattern seat takes the sequence whole and
 *    projects it in a prologue: a missing element
 *    binds `!_`, extra elements are not read, a
 *    spread binds the rest as a sequence, and a
 *    nested pattern reads its element as a sequence
 *    in turn. A parameter read by a get or a fold is
 *    a sequence parameter.
 *
 * 9. Structures and defaults. A structure is a
 *    record of (value, flag) field pairs in written
 *    order, holding the fields that stand: a field
 *    whose value is `!_` is not in the structure
 *    (the value stage drops it, as it drops a
 *    sequence element — ruling, 2026-12-06), so a
 *    certainly-`!_` field leaves the shape at check
 *    time and a field that may be `!_` is outside
 *    the slice, its shape being settled at runtime.
 *    The kept shape is static (the fields and their
 *    kinds travel in the checker),
 *    so a get by name or position reads the pair
 *    straight from the record, a one-position slice
 *    keeps its field, and a slice keeps the fields
 *    it walks. A structure at a pattern seat waits —
 *    the seat projects a sequence. A parameter
 *    block is one mouth per row; a function with
 *    defaults takes (value, flag) pairs as its WASM
 *    arguments, so a call the defaults complete is
 *    padded with `!_` and its prologue fills the
 *    defaulted seats in order, each read with the
 *    earlier mouths bound (R107) — eagerly at the
 *    call, where the value stage fills at the
 *    nearest evaluation site; a `!_` at a plain
 *    mouth refuses the call. A bracket row in a
 *    parameter block waits.
 *
 * 10. Addresses and `#` writes. A literal address is
 *    an unsigned 64-bit word with a born width
 *    (`0x…` is one byte, `Nx…` is N). Address
 *    arithmetic mirrors the value stage: `+`, `-`,
 *    `%` and the bit combinations stay addresses of
 *    the left's width, an exact `/` is a number, an
 *    address times or shifted by a count stays an
 *    address, and the rest (the mix, two addresses
 *    multiplied, a result outside the word) answers
 *    `!_` — a `!_` operand is absorbed, never a
 *    unit. Comparisons of addresses are unsigned.
 *    A get reads the module's own memory — the
 *    machine the value stage leaves to the hardware
 *    side: a position key reads the word beyond, a
 *    `k~` key is the address itself shifted by k
 *    words, a bounded key is the row of the places
 *    there. A `#` write stores the value's words
 *    at the place, in the place's width, in order
 *    — a row of length n is stored exactly n times,
 *    the guarantee the value carries. A successful
 *    write answers the destination address (the
 *    user's ruling, 2026-12-01); a write whose
 *    place or value is `!_` does not happen and
 *    answers `!_`. An address outside the module's
 *    memory traps, as a write to an
 *    unmapped address faults on hardware. Address
 *    parameters wait (a parameter's width is the
 *    caller's, and does not travel).
 *
 * Division and remainder are the truncating ones,
 * as in the value stage: an Int quotient truncates
 * toward zero, and a remainder takes the dividend's
 * sign. Division or remainder by zero answers `!_`.
 *
 * Everything outside the slice is not guessed at: it
 * is listed in `skipped` with its reason, the
 * compiler's form of the interpreter's not-yet.
 * One settled difference from the value stage: a
 * pure number's arithmetic rides the FPU (f64), by
 * the user's ruling (2026-12-03) — the type decides
 * the unit, and only addresses, chars and bit-words
 * stay on the integer unit. So an Int result past
 * the f64's exact range rounds, and one past the
 * i64 range saturates, where the value stage
 * answers `!_` with an int-overflow notice. (The
 * earlier wrap-on-overflow ruling, 2026-12-01, is
 * superseded for pure numbers by this one; address
 * arithmetic keeps its own checked integer form.)
 *
 * The heap is a list (core0.2, lockstep with
 * llvm.ts and codegen.sn's mini convention): every
 * sequence/structure record is a node with a
 * 24-byte header [prev, next, slots|pin<<62] before
 * its base, allocated through a helper that reuses
 * exact-size holes from a 64-bucket free list. A
 * call whose result is scalar (rel=1) marks the
 * list tail before its arguments and releases back
 * to the mark after it; a call whose result is
 * provably an old record (rel=2) marks after its
 * arguments; a value getter releases likewise. A
 * memo store deep-pins every node its value
 * reaches, shape-driven, so pinned records survive
 * release mid-list. Definitions that can write
 * with `#`, read raw memory, force an unknown
 * delay, or store into an unshaped memo cell are
 * never eligible, and neither is anything standing
 * on them (see analyzeHeap). Tail calls do not
 * release.
 *
 * The module is encoded directly, with no assembler
 * dependency: a type section (one type per arity,
 * `(i64^k) -> (i64, i32)`, plus the heap helpers'),
 * a function section (wrappers, raw twins, then
 * the four heap helpers), a
 * function table, a memory (the static
 * function objects, the input and shared-value
 * cells, the free-list buckets, the heap, the
 * delay stack, the dynamic-force scratch), six
 * globals (the heap
 * pointer, the delay-stack pointer, the call depth,
 * the memo-dirty flag, the heap-list tail, the
 * free-list base),
 * an export section, an element section, a code
 * section and a data section (the static objects).
 */

import { readProgram } from "./syntax.js";
import { expandLoopRows } from "./expand.js";
import type { AssertedKind, BlockBody, HeaderSig, ImportSources, ParamRow, PatternElem, Tree } from "./syntax.js";

export interface SkippedDef {
  readonly name: string;
  readonly reason: string;
}

export interface CompileResult {
  readonly wasm: Uint8Array;
  readonly compiled: readonly string[];
  /** The mouth count of each compiled definition, by
   *  name: 0 for a value, the remaining mouths for a
   *  closure. */
  readonly arities: Readonly<Record<string, number>>;
  /** The compiled definitions whose value is a closure
   *  (a delay): their exports take no arguments and
   *  return the record's address as the pair's value. */
  readonly closures: readonly string[];
  /** The compiled definitions whose value is a
   *  sequence: their exports likewise return the
   *  sequence record's address. */
  readonly sequences: readonly string[];
  /** The compiled definitions whose value is a
   *  structure: their exports likewise return the
   *  structure record's address. */
  readonly structures: readonly string[];
  readonly skipped: readonly SkippedDef[];
  /** The inputs the header states and the program
   *  uses: names the file does not define, whose values
   *  a host hands in through memory before calling any
   *  export. Each input has a cell in the module's
   *  memory (exported as "memory"): an int or char
   *  input's cell holds the value itself; a sequence
   *  input's cell holds the address of a sequence
   *  record ([length, elements…], the heap's own
   *  layout) that the host has laid in memory. */
  readonly inputs: readonly {
    readonly name: string;
    readonly cell: number;
    readonly kind: "int" | "char" | "seq-int" | "seq-char";
  }[];
}

const I64_MIN = -(2n ** 63n);
const I64_MAX = 2n ** 63n - 1n;

function uleb(n: number): number[] {
  const out: number[] = [];
  let v = n;
  do {
    let byte = v % 128;
    v = Math.floor(v / 128);
    if (v > 0) byte += 128;
    out.push(byte);
  } while (v > 0);
  return out;
}

function sleb(n: bigint): number[] {
  const out: number[] = [];
  let v = n;
  for (;;) {
    const byte = Number(v & 0x7fn);
    v >>= 7n;
    const sign = (byte & 0x40) !== 0;
    if ((v === 0n && !sign) || (v === -1n && sign)) {
      out.push(byte);
      return out;
    }
    out.push(byte + 128);
  }
}

function section(id: number, payload: readonly number[]): number[] {
  return [id, ...uleb(payload.length), ...payload];
}

function vec(items: readonly (readonly number[])[]): number[] {
  return [...uleb(items.length), ...items.flat()];
}

function nameBytes(s: string): number[] {
  const bytes = [...new TextEncoder().encode(s)];
  return [...uleb(bytes.length), ...bytes];
}

const BINOP: ReadonlyMap<string, number> = new Map([
  ["+", 0x7c], // i64.add
  ["-", 0x7d], // i64.sub
  ["*", 0x7e], // i64.mul
  ["/", 0x7f], // i64.div_s (truncating)
  ["%", 0x81], // i64.rem_s
  ["&&", 0x83], // i64.and
  ["||", 0x84], // i64.or
  [";;", 0x85], // i64.xor
]);

/** The f64 opcodes for pure-number arithmetic. By the
 *  user's ruling (2026-12-03), a pure number's
 *  arithmetic rides the machine's maximum-precision
 *  FPU — in WASM, f64 — Int arithmetic included: the
 *  type decides the unit, and only addresses, chars
 *  and bit-words stay on the integer unit. An Int
 *  operand converts i64 -> f64, the f64 op runs, and
 *  the result converts back with a saturating
 *  truncation (i64.trunc_sat_f64_s), so an
 *  out-of-range result saturates instead of trapping
 *  or wrapping; past 2^53 the f64 has already rounded,
 *  which is the accepted cost of riding the FPU. */
const F64_BINOP: ReadonlyMap<string, number> = new Map([
  ["+", 0xa0], // f64.add
  ["-", 0xa1], // f64.sub
  ["*", 0xa2], // f64.mul
  ["/", 0xa3], // f64.div
]);

/** The arithmetic operators that ride the FPU when
 *  both operands are pure numbers (kind "int"). The
 *  bit spellings in BINOP (&&, ||, ;;) are bit-word
 *  operations and stay on the integer unit, as do
 *  char operands (kind "char") and addresses (which
 *  emitAddrInfix handles before this is reached). */
const PURE_ARITH = new Set(["+", "-", "*", "/", "%"]);

/** The instruction bytes computing a pure-number
 *  binary operation over the i64 operand locals a
 *  and b, leaving the i64 result word on the stack.
 *  Division and remainder by zero are the caller's
 *  care (emitInfix answers `!_` before this runs, so
 *  the f64 division here never sees a zero divisor;
 *  a nonzero Int divisor has magnitude at least 1,
 *  so the quotient stays finite). WASM has no f64
 *  remainder opcode: `%` is fa - trunc(fa / fb) * fb
 *  in the f64 domain, which truncates toward zero
 *  exactly as the value stage's BigInt remainder
 *  does (its sign follows the dividend). */
function pureArithBytes(e: FnEmit, op: string, a: { v: number }, b: { v: number }): number[] {
  const conv = (v: number): number[] => [0x20, ...uleb(v), 0xb9]; // local.get, f64.convert_i64_s
  if (op === "%") {
    const fa = allocLocal(e, "f64");
    const fb = allocLocal(e, "f64");
    return [
      ...conv(a.v), 0x21, ...uleb(fa), // fa = (f64) a
      ...conv(b.v), 0x21, ...uleb(fb), // fb = (f64) b
      0x20, ...uleb(fa),
      0x20, ...uleb(fa), 0x20, ...uleb(fb), 0xa3, 0x9d, // trunc(fa / fb)
      0x20, ...uleb(fb), 0xa2, // * fb
      0xa1, // fa - that
      0xfc, 0x06, // i64.trunc_sat_f64_s
    ];
  }
  return [
    ...conv(a.v), ...conv(b.v),
    F64_BINOP.get(op) as number,
    0xfc, 0x06, // i64.trunc_sat_f64_s
  ];
}

/** Operators that stay outside the Int slice (a
 *  power, a shift) but have address readings. */
const ADDR_EXTRA: ReadonlySet<string> = new Set(["<<", ">>", "^"]);

const COMPARE: ReadonlyMap<string, number> = new Map([
  ["<", 0x53], // i64.lt_s
  ["<=", 0x57], // i64.le_s
  [">", 0x55], // i64.gt_s
  [">=", 0x59], // i64.ge_s
  ["=", 0x51], // i64.eq
  ["==", 0x51],
  ["!=", 0x52], // i64.ne
  ["!==", 0x52],
]);

const ORDERING = new Set(["<", "<=", ">", ">="]);
const LOGIC = new Set(["&", "|", ";"]);

/** The folding point-free operators (R31): `[+]` sums,
 *  `[*]` multiplies, `[<]`/`[<=]` take the least,
 *  `[>]`/`[>=]` the greatest, `[=]`/`[==]` answer the
 *  value when all are equal and `!_` when not. (There
 *  are no negation folds: `!=` / `!==` are plain
 *  two-argument forms, R32.) */
const FOLD_OPS = new Set(["+", "*", "<", "<=", ">", ">=", "=", "=="]);

/** The arguments a static denotation is applied to:
 *  a sequence argument spreads over the mouths of a
 *  plain function with more than one mouth, when it
 *  is the first PRESENT argument and nothing is bound
 *  yet (R35) — a written vessel in that place opens
 *  into its elements. The binding law puts a vessel
 *  written after certainly-`!_` arguments in that
 *  same place: they bind nothing, so the vessel is
 *  still the first argument that binds. A bracket
 *  seat in the first position, a one-mouth function,
 *  and every position after a binding argument take
 *  the sequence as one argument. */
function spreadArgs(den: ClosureDen, rawArgs: readonly Tree[], env: CheckEnv): Tree[] {
  const target = targetInfo(den, env);
  if (
    target === undefined ||
    target.patterns?.[0] !== undefined ||
    target.arity <= 1 ||
    den.caps.length > 0 ||
    rawArgs.length === 0
  ) {
    return [...rawArgs];
  }
  const out: Tree[] = [];
  let open = true;
  for (const arg of rawArgs) {
    if (open && arg.type === "bracket" && arg.inner.type === "construct") {
      out.push(...arg.inner.items);
      // A spread whose elements are all certainly
      // `!_` binds nothing (the vessel is empty in
      // effect): the next vessel is in the same
      // place. Anything else binds, and closes it.
      open = arg.inner.items.every((item) => certainlyVoid(item, env));
      continue;
    }
    out.push(arg);
    open = open && certainlyVoid(arg, env);
  }
  return out;
}

/** A fold written as an application head: a bracket
 *  around a bare point-free folding operator. */
function isFoldHead(tree: Tree): boolean {
  return (
    tree.type === "bracket" &&
    tree.inner.type === "pointfree" &&
    tree.inner.args.length === 0 &&
    FOLD_OPS.has(tree.inner.op)
  );
}

/** A static denotation of a closure: the function it
 *  delays, and the argument expressions already
 *  captured for it, in order. */
interface ClosureDen {
  readonly target: string;
  readonly caps: readonly Tree[];
}

/** What an expression compiles to: an Int pair, a
 *  closure (whose value is a delay record's address),
 *  or a sequence (whose value is a sequence record's
 *  address: a length slot, then the elements). A
 *  closure with a denotation is statically known;
 *  without one it is a value whose target only the
 *  record knows. A sequence's element kind is carried
 *  when it is one kind throughout. */
type CheckOk =
  | { readonly kind: "int" }
  | { readonly kind: "uint" }
  | { readonly kind: "char" }
  | { readonly kind: "addr"; readonly width: number }
  | { readonly kind: "closure"; readonly den?: ClosureDen }
  | { readonly kind: "seq"; readonly elem?: CheckOk }
  | {
      readonly kind: "struct";
      readonly fields: readonly { readonly name: string; readonly kind: CheckOk }[];
    };
type Check = CheckOk | { readonly reason: string };

/** A literal address spelling: `0x…` (born width 1)
 *  or `Nx…` (width N bytes). Returns the address and
 *  its width, or undefined when the spelling is not
 *  an address (or the width is outside the slice). */
function addrOfLiteral(text: string): { at: bigint; width: number } | undefined {
  const plain = /^0x([0-9a-fA-F]+)$/.exec(text);
  if (plain !== null) {
    const hex = plain[1] as string;
    return hex.length <= 16 ? { at: BigInt(`0x${hex}`), width: 1 } : undefined;
  }
  const wide = /^([0-9]+)x([0-9a-fA-F]+)$/.exec(text);
  if (wide !== null) {
    const width = Number.parseInt(wide[1] as string, 10);
    const hex = wide[2] as string;
    return width >= 1 && width <= 64 && hex.length <= 16
      ? { at: BigInt(`0x${hex}`), width }
      : undefined;
  }
  return undefined;
}

/** The kind of a function's mouth: a parameter used
 *  under `@` is a function input (it holds a delay's
 *  address); a parameter read by a get or a fold is a
 *  sequence (it holds a sequence record's address);
 *  any other use makes it an Int. */
type ParamKind = "int" | "closure" | "seq";

/** The unsigned word of a `0r` / `0b` literal (the
 *  signed spelling negates in the ring), or undefined
 *  when the text is not one. The reader has already
 *  refused malformed spellings, so the digits parse. */
function uintOfLiteral(text: string): bigint | undefined {
  const m = /^(-?)0(?:r([0-9A-Fa-f]+)|b([01]+))$/.exec(text);
  if (m === null) return undefined;
  const raw = m[2] !== undefined ? BigInt(`0x${m[2] as string}`) : BigInt(`0b${m[3] as string}`);
  const value = raw & (2n ** 64n - 1n);
  return (m[1] as string) === "-" ? (value === 0n ? 0n : 2n ** 64n - value) : value;
}

/** The code point of a `0u` literal (the signed spelling
 *  is the Int past the code), or undefined when the text
 *  is not one — or when the code point is one no char
 *  can stand for (past U+10FFFF, or in the surrogate
 *  gap), which the value stage refuses by name. */
function charCodeOfLiteral(text: string): { code: bigint; signed: boolean } | undefined {
  const m = /^(-?)0u([0-9A-Fa-f]+)$/.exec(text);
  if (m === null) return undefined;
  const code = BigInt(`0x${m[2] as string}`);
  if (code > 0x10ffffn || (code >= 0xd800n && code <= 0xdfffn)) return undefined;
  return { code, signed: (m[1] as string) === "-" };
}

interface FnInfo {
  readonly arity: number;
  readonly result: CheckOk;
  readonly params: readonly ParamKind[];
  /** The pattern of each bracket (reference) seat,
   *  aligned with the mouths; undefined at a name seat
   *  and absent when no seat is a bracket. A bracket
   *  seat's argument is a sequence, projected by its
   *  pattern into the names the body uses. */
  readonly patterns?: readonly (readonly PatternElem[] | undefined)[];
  /** A parameter block's defaults, aligned with the
   *  mouths (undefined where a mouth has none). A
   *  function with any default takes (value, flag)
   *  pairs as its WASM arguments, so a missing or
   *  vanished argument can be filled by its default
   *  in the prologue (R107). */
  readonly defaults?: readonly (Tree | undefined)[];
}

/** Whether a call binding `total` of a function's
 *  mouths is completed by its defaults: every open
 *  mouth from `total` on has one (R107). */
function fillsByDefaults(info: FnInfo, total: number): boolean {
  if (info.defaults === undefined) return false;
  for (let i = total; i < info.arity; i++) {
    if (info.defaults[i] === undefined) return false;
  }
  return info.defaults.some((d) => d !== undefined);
}

type DefInfo =
  | { readonly kind: "int"; readonly neverVoid: boolean }
  | { readonly kind: "uint"; readonly neverVoid: boolean }
  | { readonly kind: "char"; readonly neverVoid: boolean }
  | { readonly kind: "addr"; readonly neverVoid: boolean; readonly width: number }
  | { readonly kind: "seq"; readonly neverVoid: boolean; readonly elem?: CheckOk }
  | {
      readonly kind: "struct";
      readonly neverVoid: boolean;
      readonly fields: readonly { readonly name: string; readonly kind: CheckOk }[];
    }
  | {
      readonly kind: "fn";
      readonly arity: number;
      readonly result: CheckOk;
      readonly params: readonly ParamKind[];
      readonly patterns?: readonly (readonly PatternElem[] | undefined)[];
      readonly defaults?: readonly (Tree | undefined)[];
    }
  | {
      readonly kind: "closure";
      readonly den?: ClosureDen;
      readonly addressed: boolean;
      readonly result: CheckOk;
    };

interface CheckEnv {
  readonly params: ReadonlyMap<string, ParamKind>;
  readonly infos: ReadonlyMap<string, DefInfo>;
  /** Anonymous lambdas, by tree identity, with their
   *  module-function names. */
  readonly anon: ReadonlyMap<string, string>;
  /** Composition trees, by identity, with their
   *  module-function names. */
  readonly syn: ReadonlyMap<string, string>;
  /** The definitions the neverVoid fixpoint has
   *  proved never answer `!_` — present only in the
   *  passes that run after the fixpoint (the binding
   *  law's second classification pass, and emission).
   *  The law's refusals are inert without it: judged
   *  bluntly they would refuse the stage's own
   *  workload, whose calls are may-be-`!_` only by
   *  the conservative reading. */
  readonly neverVoid?: ReadonlySet<string> | undefined;
}

/** Flatten an application spine: the head and its
 *  arguments, in written order. */
function spine(tree: Tree): { head: Tree; args: Tree[] } {
  const args: Tree[] = [];
  let head = tree;
  while (head.type === "apply") {
    args.unshift(head.arg);
    head = head.fn;
  }
  return { head, args };
}

/** A bracketed row of arguments spreads over the
 *  mouths: `add [3 4]` feeds 3 and 4, and a force with
 *  several mouths is written `@p [3 4]`. */
function expandArgs(args: readonly Tree[]): Tree[] {
  const out: Tree[] = [];
  for (const a of args) {
    if (a.type === "bracket" && a.inner.type === "construct") out.push(...a.inner.items);
    else out.push(a);
  }
  return out;
}

/** Does a tree mention any of the given names? */
function mentionsAny(tree: Tree, names: ReadonlySet<string>): boolean {
  if (tree.type === "name") return names.has(tree.text);
  for (const v of Object.values(tree)) {
    if (Array.isArray(v)) {
      if (v.some((x) => typeof x === "object" && x !== null && mentionsAny(x as Tree, names))) {
        return true;
      }
    } else if (typeof v === "object" && v !== null && "type" in v) {
      if (mentionsAny(v as Tree, names)) return true;
    }
  }
  return false;
}

/** Can this expression's value be `!_`? Captured
 *  arguments may not: a `!_` at a mouth vanishes and
 *  shifts the rest. (A parameter cannot be `!_`: calls
 *  happen only with every argument present.) */
/** A shallow syntactic test: does this tree read as
 *  an address? (Address arithmetic absorbs `!_`
 *  rather than treating it as a unit, so a form that
 *  may be an address is never counted never-void.) */
function looksAddr(tree: Tree, env: CheckEnv): boolean {
  switch (tree.type) {
    case "literal": return addrOfLiteral(tree.text) !== undefined;
    case "name": return env.infos.get(tree.text)?.kind === "addr";
    case "bracket": return looksAddr(tree.inner, env);
    case "infix": return looksAddr(tree.left, env) || looksAddr(tree.right, env);
    default: return false;
  }
}

function mayBeVoid(tree: Tree, env: CheckEnv): boolean {
  switch (tree.type) {
    case "literal":
      // An Int, an address, a char and a string are
      // written values: present as they stand — all
      // but the empty string, which is a sequence of
      // no elements and so `!_` itself (R84).
      return (
        !/^-?[0-9]+$/.test(tree.text) &&
        addrOfLiteral(tree.text) === undefined &&
        !(tree.text.startsWith("`") && tree.text !== "``") &&
        !tree.text.startsWith("\\")
      );
    case "name": {
      if (env.params.has(tree.text)) return false;
      const info = env.infos.get(tree.text);
      return info?.kind === "int" || info?.kind === "seq" || info?.kind === "struct" || info?.kind === "addr"
        ? !info.neverVoid
        : true;
    }
    case "struct":
      // A structure is !_ only when every field drops:
      // a field whose value is !_ is not in the structure
      // (ruling, 2026-12-06), as with a sequence's items.
      return tree.fields.every((f) => mayBeVoid(f.value, env));
    case "construct":
    case "product":
      // A sequence is !_ only when every element drops.
      return tree.items.every((item) => mayBeVoid(item, env));
    case "bracket":
      return mayBeVoid(tree.inner, env);
    case "lambda":
    case "compose":
      return false; // a function value, never !_
    case "marked":
      return tree.marks.length === 1 && (tree.marks[0] === "-" || tree.marks[0] === "!!")
        ? mayBeVoid(tree.core, env)
        : true;
    case "infix": {
      if (tree.op === "'" && isRangeTree(tree.right)) {
        // A get with a range index answers a slice of
        // its base: present exactly when the base is.
        // (An element get, by contrast, can miss.)
        const lc = checkExpr(tree.left, env);
        if ("reason" in lc || lc.kind !== "seq") return true;
        return mayBeVoid(tree.left, env);
      }
      if (!BINOP.has(tree.op)) return true;
      if (looksAddr(tree.left, env) || looksAddr(tree.right, env)) return true;
      if (mayBeVoid(tree.left, env) || mayBeVoid(tree.right, env)) return true;
      if (tree.op === "/" || tree.op === "%") {
        return !(tree.right.type === "literal" && /^-?[0-9]+$/.test(tree.right.text) && BigInt(tree.right.text) !== 0n);
      }
      return false;
    }
    case "apply": {
      // A call to a function the neverVoid fixpoint
      // proved never answers `!_` — its pair is
      // present whatever it answers (a value, or the
      // record of a partial application). Without
      // the fixpoint's set in the environment the
      // blunt reading stands.
      if (env.neverVoid === undefined) return true;
      const { head } = spine(tree);
      if (head.type !== "name") return true;
      const den = denOfName(head.text, env);
      return den === undefined || !env.neverVoid.has(den.target);
    }
    default:
      return true;
  }
}

/** Whether binding exactly `k` of a function's
 *  mouths — the present arguments, after the `!_`
 *  ones are compressed out — completes the call:
 *  either every mouth is bound, or every mouth still
 *  open carries a default the prologue can fill
 *  (R107). This is the dividing line of the
 *  void-argument binding law (the designer's
 *  caution, 2026-12-06: 規定値の有無が分かれ目 —
 *  whether each remaining mouth has a default). */
function completableAt(info: FnInfo, k: number): boolean {
  if (k >= info.arity) return true;
  if (info.defaults === undefined) return false;
  for (let i = k; i < info.arity; i++) {
    if (info.defaults[i] === undefined) return false;
  }
  return true;
}

/** Is this tree a range — the index of a get that
 *  answers a slice? The written forms: a from-range
 *  or to-range mark over a term, or a bracket around
 *  a `~` chain (whose head may itself be a stepped
 *  `~+`/`~*` link). */
function isRangeTree(tree: Tree): boolean {
  if (tree.type === "marked") {
    return tree.marks.length === 1 && (tree.marks[0] === "_~" || tree.marks[0] === "~");
  }
  if (tree.type === "bracket" && tree.inner.type === "infix") {
    return tree.inner.op === "~" || tree.inner.op.startsWith("~");
  }
  return false;
}

/** Can this argument tree answer `!_` at run time,
 *  for the binding law's counting? A tree whose kind
 *  is a closure or a structure is a present value as
 *  it stands (a record, a vessel); anything else
 *  follows mayBeVoid. (A name bound by a pattern
 *  seat counts as present here, as a parameter does:
 *  a `!_` arising there still compresses at run
 *  time — only this static judgment may miss it.)
 *  One get is sharper than mayBeVoid's blunt
 *  reading: a get with a range index answers a
 *  slice of its base — a present sequence exactly
 *  when the base is present. */
function argMayBeVoid(tree: Tree, env: CheckEnv): boolean {
  // A bracket is transparent to every judgment here
  // (checkExpr and mayBeVoid both read through it),
  // and an argument written in one — a branch row's
  // value, say — keeps the wrapper on its tree.
  while (tree.type === "bracket") tree = tree.inner;
  const c = checkExpr(tree, env);
  if ("reason" in c) return true;
  if (c.kind === "closure" || c.kind === "struct") return false;
  if (tree.type === "infix" && tree.op === "'" && isRangeTree(tree.right)) {
    const lc = checkExpr(tree.left, env);
    if (!("reason" in lc) && lc.kind === "seq") return argMayBeVoid(tree.left, env);
  }
  return mayBeVoid(tree, env);
}

/** Is this tree's value `!_` on EVERY run? A narrow,
 *  sound under-approximation: the literal itself, and
 *  a division or remainder by the literal 0 whose
 *  dividend is certainly present (a `!_` dividend
 *  answers the divisor instead — the surviving side
 *  answers, as the surviving-side law states).
 *  Everything else is
 *  left open: too narrow only loses cases, it never
 *  misjudges one. The binding law's bookkeeping uses
 *  it to tell a deterministic vacancy (the arguments
 *  after it land one seat earlier, always) from a
 *  possible one (they may land on either seat). */
function certainlyVoid(tree: Tree, env: CheckEnv): boolean {
  switch (tree.type) {
    case "void":
      return true;
    case "bracket":
      return certainlyVoid(tree.inner, env);
    case "struct":
      // A structure whose fields are all certainly !_ is
      // certainly !_ itself: every field drops (ruling,
      // 2026-12-06), as an all-void sequence is !_.
      return tree.fields.every((f) => certainlyVoid(f.value, env));
    case "infix":
      return (
        (tree.op === "/" || tree.op === "%") &&
        tree.right.type === "literal" &&
        /^-?[0-9]+$/.test(tree.right.text) &&
        BigInt(tree.right.text) === 0n &&
        certainlyPresent(tree.left, env)
      );
    default:
      return false;
  }
}

/** Is this tree's value present on EVERY run? The
 *  companion under-approximation: the written
 *  literals `mayBeVoid` counts present, parameters
 *  (a mouth never holds `!_`), value definitions the
 *  derivation proved never answer `!_`, a structure
 *  with a certainly-present field, a vessel with a
 *  certainly-present element, and
 *  `+` / `-` / `*` over certainly-present operands. */
function certainlyPresent(tree: Tree, env: CheckEnv): boolean {
  switch (tree.type) {
    case "literal":
      return !mayBeVoid(tree, env);
    case "name": {
      if (env.params.has(tree.text)) return true;
      const info = env.infos.get(tree.text);
      return (
        (info?.kind === "int" || info?.kind === "seq" || info?.kind === "struct" || info?.kind === "addr") &&
        info.neverVoid
      );
    }
    case "bracket":
      return certainlyPresent(tree.inner, env);
    case "struct":
      // A structure stands when one field stands: the
      // fields that drop are the !_ ones (ruling,
      // 2026-12-06), as with a vessel's elements.
      return tree.fields.some((f) => certainlyPresent(f.value, env));
    case "construct":
    case "product":
      return tree.items.some((item) => certainlyPresent(item, env));
    case "infix":
      return (
        (tree.op === "+" || tree.op === "-" || tree.op === "*") &&
        certainlyPresent(tree.left, env) &&
        certainlyPresent(tree.right, env)
      );
    default:
      return false;
  }
}

/** How a structure field's presence settles, for the
 *  shape the checker carries (ruling, 2026-12-06):
 *  "drops" when the value is certainly `!_` (the field
 *  is not in the structure), "stands" when it is
 *  certainly present, "open" when the value settles
 *  it at runtime — an open field is outside the
 *  slice, a compiled shape being static. The forms
 *  the blunt approximations miss are read directly:
 *  a written literal stands as it stands (the empty
 *  string aside — it is `!_` itself, R84), a `$`
 *  lift stands as the address it answers, and a
 *  function value — the function a name denotes, a
 *  point-free form — stands as it stands, a field
 *  not being an evaluation site. */
function fieldPresence(tree: Tree, env: CheckEnv): "drops" | "stands" | "open" {
  if (certainlyVoid(tree, env)) return "drops";
  if (tree.type === "bracket") return fieldPresence(tree.inner, env);
  if (tree.type === "literal") return tree.text === "``" ? "drops" : "stands";
  if (tree.type === "marked") {
    const key = tree.marks.join(" ");
    if (key === "$" || key === "$ $" || key === "@ $") {
      return "reason" in markedDen(tree.marks, tree.core, env) ? "open" : "stands";
    }
  }
  // A function value stands as it stands — a field is
  // not an evaluation site, so the function a name or
  // a point-free form denotes is present in the field
  // (the check below still gates the slice).
  if (tree.type === "name" && env.infos.get(tree.text)?.kind === "fn") return "stands";
  if (tree.type === "pointfree") return "stands";
  if (certainlyPresent(tree, env)) return "stands";
  return mayBeVoid(tree, env) ? "open" : "stands";
}

/** The binding law's static shadow: may this
 *  application answer the function itself — a
 *  partial application as a value? Exactly when
 *  some argument may be `!_` and the present count
 *  can land on a number of bound mouths that the
 *  defaults do not complete. (A written undershoot
 *  is not this: its closure kind already says the
 *  answer is a function.) */
function mayFnApply(den: ClosureDen, args: readonly Tree[], env: CheckEnv): boolean {
  const target = targetInfo(den, env);
  if (target === undefined) return false;
  const all = [...den.caps, ...args];
  let voidable = 0;
  for (const t of all) if (argMayBeVoid(t, env)) voidable++;
  if (voidable === 0) return false;
  const total = all.length;
  for (let k = Math.max(0, total - voidable); k <= Math.min(total, target.arity); k++) {
    if (!completableAt(target, k)) return true;
  }
  return false;
}

/** May this tree's value be a function — the partial
 *  application the binding law answers when a call's
 *  present arguments do not complete it? Only an
 *  application (or a bracket around one) can newly
 *  answer a function this way. A name answers what
 *  its definition answers, and a definition that may
 *  hold a function is converted at its own root, so
 *  a reference already reads as the boundary does. */
function treeMayAnswerFn(tree: Tree, env: CheckEnv): boolean {
  if (tree.type === "bracket") return treeMayAnswerFn(tree.inner, env);
  if (tree.type === "infix") {
    // The transmitting operators: `|` answers its
    // left as it stands, and its right when the left
    // is `!_`; `&` answers its right when the left
    // stands; `;` answers the side that stands. A
    // function value flows out along those paths.
    if (tree.op === "|") {
      return (
        treeMayAnswerFn(tree.left, env) ||
        (treeMayAnswerFn(tree.right, env) && mayBeVoid(tree.left, env))
      );
    }
    if (tree.op === "&") return treeMayAnswerFn(tree.right, env);
    if (tree.op === ";") return treeMayAnswerFn(tree.left, env) || treeMayAnswerFn(tree.right, env);
    return false;
  }
  if (tree.type !== "apply") return false;
  const { head, args: rawArgs } = spine(tree);
  if (isFoldHead(head)) return false;
  let den: ClosureDen | undefined;
  if (head.type === "name") {
    den = denOfName(head.text, env);
  } else if (head.type === "marked" && (head.marks[0] === "@" || head.marks[0] === "$")) {
    const d = markedDen(head.marks, head.core, env);
    if (!("reason" in d)) den = d;
  } else if (head.type === "bracket" || head.type === "compose" || head.type === "lambda") {
    const inner = checkExpr(head, env);
    if (!("reason" in inner) && inner.kind === "closure") den = inner.den;
  }
  if (den === undefined) return false;
  return mayFnApply(den, spreadArgs(den, rawArgs, env), env);
}

/** The environment of the tail-call analysis: the
 *  names that arrive as parameters (any of them can
 *  be `!_`), the check environment, and the set of
 *  definitions currently proven never to answer `!_`.
 *  The binding law's fixpoint additionally marks the
 *  parameters that are present as they stand
 *  (`presentParams`): a plain mouth's value and a
 *  spread's binding always arrive present — only a
 *  pattern's element positions can bind `!_` (a
 *  missing element). The tail-call analysis leaves
 *  the field unset and keeps its blunter reading. */
interface VoidEnv {
  readonly params: ReadonlySet<string>;
  readonly cenv: CheckEnv;
  readonly neverVoid: ReadonlySet<string>;
  readonly presentParams?: ReadonlySet<string>;
}

/** Whether a tree can answer `!_` — the tail-call
 *  analysis. Conservative wherever mayBeVoid is, and
 *  stricter in two places: a parameter name can be
 *  `!_` (it arrives as a pair, and V3 lets it vanish),
 *  and an application is read as the call it makes
 *  (a partial application in fact answers a present
 *  record, but reading it as a call only ever costs
 *  a tail call, never soundness). A branch block can
 *  answer `!_` through any taken arm, so it is
 *  present only when every arm is present and its
 *  default is present too (branch-void-no-
 *  fallthrough); with no default an all-miss block
 *  answers `!_` as well. */
function treeMayVoid(t: Tree | BlockBody, ve: VoidEnv): boolean {
  if (t.type === "block") {
    const rows = t.rows;
    if (!rows.some((r) => r.type === "branch")) {
      return rows.some((r) => r.type === "row" && treeMayVoid(r.tree, ve));
    }
    let bare: Tree | undefined;
    for (const r of rows) {
      if (r.type === "branch") {
        if (treeMayVoid(r.value, ve)) return true;
      } else bare = r.tree;
    }
    return bare === undefined ? true : treeMayVoid(bare, ve);
  }
  switch (t.type) {
    case "apply": {
      const { head } = spine(t);
      if (head.type !== "name") return true;
      const info = ve.cenv.infos.get(head.text);
      return info?.kind === "fn" ? !ve.neverVoid.has(head.text) : true;
    }
    case "name": {
      if (ve.presentParams?.has(t.text)) return false;
      if (ve.params.has(t.text)) return true;
      const info = ve.cenv.infos.get(t.text);
      if (info?.kind === "fn") return false; // a delay record, present as it stands
      return !ve.neverVoid.has(t.text);
    }
    case "construct":
    case "product":
      return t.items.every((item) => treeMayVoid(item, ve));
    case "bracket":
      return treeMayVoid(t.inner, ve);
    default:
      return mayBeVoid(t, ve.cenv);
  }
}

/** Whether a tree standing in a verbatim tail
 *  position — its pair becomes the function's answer
 *  exactly as it stands — may be emitted with tail
 *  calls inside it. A branch arm's pair flows
 *  verbatim as it stands, `!_` included
 *  (branch-void-no-fallthrough), so with
 *  `verbatimArm` the never-void test is dropped:
 *  only a call that actually completes tail-jumps,
 *  and its pair — present or `!_` — is exactly the
 *  block's answer. Without it (a procedure's last
 *  row, whose `!_` ends the block with the
 *  canonical void pair) the conservative
 *  never-void test stands. A block or bracket
 *  delegates to what it wraps. */
function tailEligible(t: Tree | BlockBody, ve: VoidEnv, verbatimArm = false): boolean {
  if (t.type === "block") return verbatimArm || !treeMayVoid(t, ve);
  switch (t.type) {
    case "apply": {
      const { head, args } = spine(t);
      if (head.type !== "name") return false;
      const info = ve.cenv.infos.get(head.text);
      if (info?.kind !== "fn" || (!verbatimArm && !ve.neverVoid.has(head.text))) return false;
      const den = denOfName(head.text, ve.cenv);
      if (den === undefined) return false;
      const total = den.caps.length + spreadArgs(den, args, ve.cenv).length;
      return total >= info.arity || fillsByDefaults(info, total);
    }
    case "name": {
      if (ve.params.has(t.text)) return false;
      const info = ve.cenv.infos.get(t.text);
      return info !== undefined && info.kind !== "fn" && (verbatimArm || ve.neverVoid.has(t.text));
    }
    case "bracket":
      return tailEligible(t.inner, ve, verbatimArm);
    default:
      return false;
  }
}

function voidEnvOf(e: FnEmit): VoidEnv {
  return {
    params: new Set([...e.params.keys(), ...e.patternLocals.keys()]),
    cenv: checkEnvOf(e),
    neverVoid: e.neverVoid,
  };
}

/** The denotation of a definition name read as a
 *  closure, when it has one. */
function denOfName(name: string, env: CheckEnv): ClosureDen | undefined {
  const info = env.infos.get(name);
  if (info?.kind === "fn") return { target: name, caps: [] };
  if (info?.kind === "closure") return info.den;
  return undefined;
}

/** The closure a `$` lifts its core to: a name, or a
 *  bracket around a name or a partial application, or
 *  an anonymous function (compiled unnamed). */
function liftDen(tree: Tree, env: CheckEnv): ClosureDen | { reason: string } {
  if (tree.type === "name") {
    const den = denOfName(tree.text, env);
    return den ?? { reason: "lifting a name that is not a compiled function" };
  }
  if (tree.type === "lambda") {
    const name = env.anon.get(treeKey(tree));
    if (name === undefined) return { reason: "an anonymous function lifted (a later piece)" };
    return env.infos.has(name)
      ? { target: name, caps: [] }
      : { reason: "an anonymous function lifted (a later piece)" };
  }
  if (tree.type === "compose") {
    const name = env.syn.get(treeKey(tree));
    if (name === undefined || !env.infos.has(name)) {
      return { reason: "a composition outside the compiled slice" };
    }
    return { target: name, caps: [] };
  }
  if (tree.type === "bracket") {
    const inner = tree.inner;
    if (
      inner.type === "apply" ||
      inner.type === "name" ||
      inner.type === "lambda" ||
      inner.type === "compose"
    ) {
      return liftDen(inner, env);
    }
    return { reason: "lifting a form that is not a function" };
  }
  if (tree.type === "apply") {
    const { head, args } = spine(tree);
    if (head.type !== "name") return { reason: "lifting a form that is not a function" };
    return applyDen(head.text, expandArgs(args), env) ?? { reason: "lifting a form that is not a function" };
  }
  return { reason: "lifting a form that is not a function" };
}

/** The denotation of a partial application of a named
 *  function (the head's own captured arguments first),
 *  or undefined when the head does not denote one. The
 *  caller checks the counts. */
function applyDen(headName: string, args: readonly Tree[], env: CheckEnv): ClosureDen | undefined {
  const den = denOfName(headName, env);
  if (den === undefined) return undefined;
  return { target: den.target, caps: [...den.caps, ...args] };
}

/** The target function's info for a denotation. */
function targetInfo(den: ClosureDen, env: CheckEnv): FnInfo | undefined {
  const info = env.infos.get(den.target);
  return info?.kind === "fn" ? info : undefined;
}

/** The closure denoted by taking an address out (`@`):
 *  the core must be an addressed name or a `$` form. */
function addressDen(tree: Tree, env: CheckEnv): ClosureDen | { reason: string } {
  if (tree.type === "name") {
    const info = env.infos.get(tree.text);
    if (info?.kind === "closure" && info.addressed && info.den !== undefined) return info.den;
    if (info?.kind === "fn") {
      return { reason: "@ takes an address; a bare function is not one (lift it with $ first)" };
    }
    return { reason: "taking @ of a name that is not a delay" };
  }
  if (tree.type === "marked" && tree.marks[0] === "$") return liftDen(tree.core, env);
  if (tree.type === "bracket") return addressDen(tree.inner, env);
  return { reason: "taking @ of a form that is not a delay" };
}

/** The denotation of a marked term built from `$` and
 *  `@`: `$` lifts, `@` takes out, and the two together
 *  cancel — `@$x` is the function x denotes, `$@x` is
 *  that same function lifted back. */
function markedDen(
  marks: readonly string[],
  core: Tree,
  env: CheckEnv,
): ClosureDen | { reason: string } {
  const key = marks.join(" ");
  if (key === "$" || key === "$ $" || key === "@ $") return liftDen(core, env);
  if (key === "@" || key === "$ @") return addressDen(core, env);
  return { reason: "a marked form outside the slice" };
}

/** Check an application whose head denotes a closure
 *  (or a bare function name): the counts decide —
 *  saturating gives the target's result, undershooting
 *  gives a closure with the added arguments captured.
 *  Each argument is checked against its seat: a
 *  function input takes a closure, an Int seat takes
 *  an Int. */
/** The bracket law's kind evidence for one pattern
 *  mouth: what the harvest (in compileProgram) could
 *  prove about the values that can reach the mouth,
 *  stated as a tree mirroring the value stage's own
 *  discrimination — an element opens as a sequence
 *  exactly when it is one. `unknown` is the absence
 *  of proof, never a guess: a mouth whose evidence is
 *  unknown projects exactly as it always has.
 *
 *  A `shapes` kind states a vessel by its length: a
 *  set of exact-length alternatives, each with the
 *  element kind at every position, plus a homogeneous
 *  `tail` element kind covering vessels of any length
 *  no alternative lists. The length indexing is what
 *  lets a mouth whose elements differ by position AND
 *  by length — a cons cell (element 0 a record) versus
 *  the terminator record [0] (element 0 the number 0)
 *  — be stated at all: the projection branches on the
 *  vessel's runtime length, which it already holds,
 *  and each length's opening is proved separately. */
type MouthKind =
  | { readonly t: "nonrecord" }
  | { readonly t: "record"; readonly elem: MouthKind }
  | {
      readonly t: "shapes";
      readonly alts: readonly ShapeAlt[];
      readonly tail?: MouthKind;
    }
  | { readonly t: "either"; readonly vessel: MouthKind }
  | { readonly t: "bottom" }
  | { readonly t: "unknown" };

/** One exact-length alternative of a `shapes` kind:
 *  a vessel of exactly `len` elements, `pos[i]` the
 *  kind of the element at position i. */
interface ShapeAlt {
  readonly len: number;
  readonly pos: readonly MouthKind[];
}

const NONRECORD_MK: MouthKind = { t: "nonrecord" };
const UNKNOWN_MK: MouthKind = { t: "unknown" };

/** A designer-asserted kind (AssertedKind, the
 *  header's axiom surface) as the harvest's own kind.
 *  The conversion is exact — scalar is nonrecord, the
 *  shapes alternatives and tail carry over — because
 *  the assertion replaces the harvested join at its
 *  mouth (see compileProgram): what the designer
 *  states is what the projection trusts, no more and
 *  no less. A wrong assertion is a silent wrong
 *  answer; that price is stated where assertions are
 *  declared, and pinned in the tests. */
function assertedMouthKind(kind: AssertedKind): MouthKind {
  switch (kind.t) {
    case "scalar":
      return NONRECORD_MK;
    case "unknown":
      return UNKNOWN_MK;
    case "record":
      return { t: "record", elem: assertedMouthKind(kind.elem) };
    case "shapes":
      return {
        t: "shapes",
        alts: kind.alts.map((a) => ({ len: a.len, pos: a.pos.map(assertedMouthKind) })),
        ...(kind.tail !== undefined ? { tail: assertedMouthKind(kind.tail) } : {}),
      };
  }
}

/** Bottom of the kind lattice: no answers yet. The
 *  join identity — a derivation in progress reads a
 *  recursive call as bottom and climbs (see
 *  resultKindOfDef's inner fixpoint). Internal to
 *  the derivation only: harvest reads resolve it to
 *  unknown (resolveBottom), so emission never sees
 *  it. */
const BOTTOM_MK: MouthKind = { t: "bottom" };

/** While a harvest round runs (compileProgram, after
 *  the pruning fixpoint), checkApplyDen records into
 *  this map what each argument that can land on a
 *  pattern mouth is worth, kind-wise. Null at every
 *  other time, so ordinary checks pay nothing. */
let feederHarvest: Map<string, (MouthKind | undefined)[]> | null = null;

/** Pattern definitions the harvest must not trust:
 *  filled by compileProgram's veto scan and by
 *  composeFnInfo (a composition's first stage can
 *  feed a pattern mouth from the flowing input, which
 *  no call site states). Non-null only during a
 *  harvest round. */
let composeVetoes: Set<string> | null = null;

/** The spine-reuse harvest, parallel to feederHarvest:
 *  per pattern mouth, whether every argument that can
 *  land on it is fresh-spined (see feederFresh). Null
 *  outside a harvest round. */
let feederFreshHarvest: Map<string, boolean[]> | null = null;

/** The fresh-return fixpoint (see bodyFresh), live
 *  only while a harvest round runs. */
let freshReturnTable: ReadonlyMap<string, boolean> | null = null;

/** The lattice fixpoint's tables, live only while a
 *  harvest round runs: what the previous round proved
 *  about each definition's result value, and about
 *  the pattern bindings of the definition whose body
 *  is being re-checked (`kindCurrentDef`). A kind is
 *  stated only when the round that derived it proved
 *  it for every value that can flow there; anything
 *  else is absent from the tables, and the readers
 *  fall back to the coarser standing derivations. */
let kindResultTable: ReadonlyMap<string, MouthKind> | null = null;

/** Either/unknown evidence for operand discrimination
 *  (emitEitherSeq), set by compileProgram once the
 *  harvest converges: per definition, whether its
 *  result word may hold a record, and per definition
 *  and bound name whether that binding may. A word
 *  proved scalar (nonrecord) is never discriminated:
 *  a large scalar can stand exactly on a live
 *  record's address, and reading it as that record
 *  would manufacture !_ out of arithmetic the value
 *  stage answers (the heap-churn accumulator). Where
 *  no harvest ran (no pattern definitions, or no
 *  convergence), `harvested` is false and the
 *  predicate falls back to the operand's shape.
 *  Null outside compileProgram. */
let eitherEvidence: {
  readonly harvested: boolean;
  readonly results: ReadonlyMap<string, boolean>;
  readonly bindings: ReadonlyMap<string, ReadonlyMap<string, boolean>>;
} | null = null;
/** The definition whose body is being re-checked
 *  after the harvest (the refinement pass), so the
 *  data-equality refusal reads its bindings. */
let eitherCurrentDef: string | null = null;
let kindBindingTable: ReadonlyMap<string, ReadonlyMap<string, MouthKind>> | null = null;
let kindCurrentDef: string | null = null;

/** Whether the harvest rounds are still climbing
 *  from bottom (see compileProgram): while climbing,
 *  table reads pass kinds through raw — a bottom
 *  inside a table entry is a not-yet-derived
 *  position, and as the join identity it contributes
 *  nothing yet. When the climb does not converge,
 *  one final harvest runs with this off and every
 *  read resolves bottom to unknown (the standing
 *  top semantics), which is what extraction then
 *  uses. */
let kindClimb = true;

function tableRead(k: MouthKind): MouthKind {
  return kindClimb ? k : resolveBottom(k);
}

/** The harvest worklist's dependency record for the
 *  one definition being re-checked: every lattice
 *  table read its check actually made, with the
 *  value read (absence included). A later round
 *  whose tables answer every recorded read the same
 *  way would re-run the identical check — the infos,
 *  the fresh table, and the law set are fixed across
 *  rounds, and the check's only side effects are the
 *  feeder contributions, the freshness accumulation,
 *  and compose vetoes, all captured per definition
 *  and replayed — so the check is skipped and its
 *  captured contributions are merged instead (the
 *  DeadnessCache shape: invalidation deferred to
 *  the query, here the next round). Null outside a
 *  harvest re-check, so ordinary checks pay nothing.
 *  Binding reads are keyed by parameter name alone:
 *  kindCurrentDef is fixed for the whole check, and
 *  the cache entry lives under that definition. */
interface HarvestDeps {
  readonly results: Map<string, MouthKind | undefined>;
  readonly bindings: Map<string, MouthKind | undefined>;
}
let harvestDeps: HarvestDeps | null = null;

function readResultKind(name: string): MouthKind | undefined {
  const k = kindResultTable?.get(name);
  if (harvestDeps !== null) harvestDeps.results.set(name, k);
  return k;
}

function readBindingKind(name: string): MouthKind | undefined {
  const k =
    kindCurrentDef !== null ? kindBindingTable?.get(kindCurrentDef)?.get(name) : undefined;
  if (harvestDeps !== null) harvestDeps.bindings.set(name, k);
  return k;
}

/** Per-check memos for the check and kind walks,
 *  live only while ONE definition is re-checked
 *  inside a harvest round (compileProgram's
 *  runHarvest opens them around each infoOf call and
 *  drops them after). Within that one check, the
 *  environment is a single object, kindCurrentDef is
 *  fixed, and every table the walks consult
 *  (kindBindingTable, kindResultTable, the fresh
 *  table, the vetoes) is fixed — so a subtree's check
 *  or kind cannot depend on which walk reaches it
 *  first. The one side effect inside the walks, the
 *  feeder recording, is performed in full by the
 *  first walk of a subtree; a repeat walk would
 *  record exactly the same contributions again (the
 *  mouth joins are idempotent and the freshness
 *  accumulation is an AND with itself), so serving a
 *  repeat from the memo leaves the harvest
 *  bit-identical while collapsing the re-walks that
 *  made a sweep over codegen-sized bodies cost ~7x a
 *  checker phase sweep. Null at every other time, so
 *  ordinary checks and emission pay nothing. */
let checkMemo: Map<Tree, Check> | null = null;
let feederMemo: Map<Tree, MouthKind> | null = null;
let vesselMemo: Map<Tree, MouthKind> | null = null;

function mouthKindOf(c: CheckOk): MouthKind {
  // The value stage opens an element as a sequence
  // exactly when the element is one; every other kind
  // (number, word, char, address, function, structure)
  // opens as the length-1 vessel of itself.
  if (c.kind !== "seq") return NONRECORD_MK;
  return { t: "record", elem: c.elem !== undefined ? mouthKindOf(c.elem) : UNKNOWN_MK };
}

/** How a bracket seat's element is opened, decided
 *  from the vessel kind: as the length-1 vessel of
 *  itself (scalar), as a vessel in turn (record, with
 *  the element's own kind for the nested projection),
 *  as the empty vessel (absent — the element is never
 *  there), by the vessel's length when the kind
 *  separates the cases by length, or the standing
 *  code (old) wherever the kind proves nothing. */
type OpeningPlan =
  | { readonly mode: "old" }
  | { readonly mode: "absent" }
  | { readonly mode: "scalar" }
  | { readonly mode: "scalarVessel" }
  | { readonly mode: "record"; readonly elem: MouthKind }
  | {
      readonly mode: "byLength";
      readonly cases: readonly (readonly [number, OpeningPlan])[];
      readonly fallback: OpeningPlan;
    };

const OLD_PLAN: OpeningPlan = { mode: "old" };

/** The opening for an element whose value kind is
 *  `k`: a scalar opens as the vessel of itself, a
 *  vessel opens as a vessel, an unstated kind keeps
 *  the standing code. A scalar opens as
 *  `scalarVessel`: the same vessel of itself, and a
 *  spread seat binds that vessel (a length-1 copy)
 *  rather than the element. A spread name is
 *  sequence-kinded in the checker wherever it
 *  stands, proved scalar or designer-asserted
 *  alike — binding the bare scalar there breaks
 *  the copy invariant the compiled stage's
 *  consumers are written against (a downstream get
 *  reads the scalar as a record address and voids
 *  where the value stage answers the element:
 *  headC over a flat vessel, prog12's b). The
 *  vessel binding is the whole-pattern spread
 *  copy's divergence, one level down: at the
 *  bundle's terminator headC answers the [0]
 *  vessel where the value stage answers 0, and
 *  every consumer that opens it reads the same
 *  fields either way. A name seat still binds the
 *  element itself. */
function planFromKind(k: MouthKind, asserted = false): OpeningPlan {
  void asserted;
  if (k.t === "nonrecord") return { mode: "scalarVessel" };
  if (k.t === "record" || k.t === "shapes") return { mode: "record", elem: k };
  return OLD_PLAN;
}

/** The opening plan for the element at seat `i` of a
 *  vessel of kind `kt`, for one stated vessel length
 *  (`len` null = a length no alternative lists, which
 *  only the homogeneous tail can describe). */
function planAtLength(kt: MouthKind, i: number, len: number | null, asserted = false): OpeningPlan {
  const parts = vesselParts(kt);
  if (parts === null) return OLD_PLAN;
  if (len !== null) {
    const alt = parts.alts.find((x) => x.len === len);
    if (alt !== undefined) {
      if (len <= i) return { mode: "absent" };
      return planFromKind(alt.pos[i] as MouthKind, asserted);
    }
    if (parts.tail === undefined) return OLD_PLAN; // a length that cannot arrive
    if (len <= i) return { mode: "absent" };
    return planFromKind(parts.tail, asserted);
  }
  // An unlisted length: only the tail speaks for it,
  // and both openings bind `!_` for an absent element
  // the same way, so the tail's plan covers the short
  // lengths too.
  if (parts.tail === undefined) return OLD_PLAN;
  return planFromKind(parts.tail, asserted);
}

/** The opening plan for the element at seat `i` of a
 *  vessel of kind `kt` (the bracket law, with the
 *  lattice's length separation where the kind states
 *  one). */
function openingPlan(kt: MouthKind | undefined, i: number, asserted = false): OpeningPlan {
  if (kt === undefined || kt.t === "unknown" || kt.t === "bottom" || kt.t === "either") return OLD_PLAN;
  if (kt.t === "nonrecord") return i === 0 ? planFromKind(kt, asserted) : { mode: "absent" };
  if (kt.t === "record") return planFromKind(kt.elem, asserted);
  const fallback = planAtLength(kt, i, null, asserted);
  const cases: (readonly [number, OpeningPlan])[] = [];
  let uniform = true;
  for (const alt of kt.alts) {
    const p = planAtLength(kt, i, alt.len, asserted);
    cases.push([alt.len, p] as const);
    if (JSON.stringify(p) !== JSON.stringify(fallback)) uniform = false;
  }
  if (uniform) return fallback;
  return { mode: "byLength", cases, fallback };
}

/** Whether the element at position `i` is provably a
 *  vessel whenever exactly one element remains from
 *  `i` (the vessel's length is `i + 1`) — the spread
 *  case where the value stage binds the element
 *  itself instead of a rest vessel. */
function spreadElemRecord(kt: MouthKind | undefined, i: number): boolean {
  if (kt === undefined) return false;
  const isVessel = (k: MouthKind): boolean => k.t === "record" || k.t === "shapes";
  if (kt.t === "record") return isVessel(kt.elem);
  if (kt.t === "shapes") {
    let any = false;
    for (const alt of kt.alts) {
      if (alt.len === i + 1) {
        any = true;
        if (!isVessel(alt.pos[i] as MouthKind)) return false;
      }
    }
    if (!any && kt.tail !== undefined) {
      any = true;
      if (!isVessel(kt.tail)) return false;
    }
    return any;
  }
  return false;
}

/** The parts of a vessel kind: its exact-length
 *  alternatives and its homogeneous tail (the element
 *  kind for vessels of a length no alternative
 *  lists). A plain `record` kind is the degenerate
 *  case — no alternatives, every length homogeneous.
 *  Null for kinds that are not vessels at all. */
function vesselParts(k: MouthKind): { alts: readonly ShapeAlt[]; tail: MouthKind | undefined } | null {
  if (k.t === "record") return { alts: [], tail: k.elem };
  if (k.t === "shapes") return { alts: k.alts, tail: k.tail };
  return null;
}

/** Build a vessel kind from alternatives and a tail,
 *  widening to a homogeneous record when the shape
 *  set grows past the caps — a sound over-statement
 *  (every vessel the shapes allow, the record allows
 *  element-wise), never a narrowing. */
function shapesKind(alts: readonly ShapeAlt[], tail: MouthKind | undefined): MouthKind {
  let tailAcc = tail;
  const kept: ShapeAlt[] = [];
  for (const alt of alts) {
    if (alt.len > 16) {
      for (const p of alt.pos) tailAcc = tailAcc === undefined ? p : joinMouthKind(tailAcc, p);
      continue;
    }
    kept.push(alt);
  }
  if (kept.length > 8) {
    for (const alt of kept) {
      for (const p of alt.pos) tailAcc = tailAcc === undefined ? p : joinMouthKind(tailAcc, p);
    }
    return tailAcc === undefined ? UNKNOWN_MK : { t: "record", elem: tailAcc };
  }
  if (kept.length === 0) {
    return tailAcc === undefined ? UNKNOWN_MK : { t: "record", elem: tailAcc };
  }
  return { t: "shapes", alts: kept, ...(tailAcc !== undefined ? { tail: tailAcc } : {}) };
}

function joinMouthKind(a: MouthKind, b: MouthKind): MouthKind {
  return joinMK(a, b, 0);
}

function joinMK(a: MouthKind, b: MouthKind, depth: number): MouthKind {
  if (a.t === "bottom") return b;
  if (b.t === "bottom") return a;
  if (depth > 8) return UNKNOWN_MK;
  if (a.t === "unknown" || b.t === "unknown") return UNKNOWN_MK;
  if (a.t === "nonrecord" && b.t === "nonrecord") return NONRECORD_MK;
  // A scalar joined with a vessel is the either kind:
  // the value is one or the other, and the consumers
  // that wrap (pattern mouths) or open (positions)
  // can still state what arrives in each case. This
  // is what lets a chain's rest — a cell or the Int 0
  // terminator — carry a kind at all.
  const vesselOf = (k: MouthKind): MouthKind | null =>
    k.t === "either" ? k.vessel : k.t === "record" || k.t === "shapes" ? k : null;
  const va = vesselOf(a);
  const vb = vesselOf(b);
  if (va !== null || vb !== null) {
    if (va !== null && vb !== null && a.t !== "nonrecord" && b.t !== "nonrecord" && a.t !== "either" && b.t !== "either") {
      // both plain vessels: fall through to the vessel join below
    } else {
      const joined = va !== null && vb !== null ? joinMK(va, vb, depth + 1) : (va ?? vb) as MouthKind;
      return joined.t === "unknown" ? UNKNOWN_MK : { t: "either", vessel: joined };
    }
  }
  const pa = vesselParts(a) as { alts: readonly ShapeAlt[]; tail: MouthKind | undefined };
  const pb = vesselParts(b) as { alts: readonly ShapeAlt[]; tail: MouthKind | undefined };
  const altOf = (parts: { alts: readonly ShapeAlt[] }, len: number): ShapeAlt | undefined =>
    parts.alts.find((x) => x.len === len);
  const lengths = new Set<number>();
  for (const x of pa.alts) lengths.add(x.len);
  for (const x of pb.alts) lengths.add(x.len);
  const alts: ShapeAlt[] = [];
  for (const len of lengths) {
    const aa = altOf(pa, len);
    const bb = altOf(pb, len);
    const pos: MouthKind[] = [];
    for (let i = 0; i < len; i++) {
      let acc: MouthKind | undefined;
      const add = (k: MouthKind | undefined): void => {
        if (k === undefined) return;
        acc = acc === undefined ? k : joinMK(acc, k, depth + 1);
      };
      add(aa !== undefined ? aa.pos[i] : pa.tail);
      add(bb !== undefined ? bb.pos[i] : pb.tail);
      pos.push(acc ?? UNKNOWN_MK);
    }
    alts.push({ len, pos });
  }
  let tail: MouthKind | undefined;
  if (pa.tail !== undefined && pb.tail !== undefined) tail = joinMK(pa.tail, pb.tail, depth + 1);
  else tail = pa.tail ?? pb.tail;
  return shapesKind(alts, tail);
}

/** The homogeneous element kind of a vessel kind:
 *  what every element of every vessel it allows
 *  shares. Used where a position-blind statement is
 *  the sound fallback (a row that may drop or splice
 *  elements, a slice of unstated bounds). */
function vesselElemKind(k: MouthKind): MouthKind {
  if (k.t === "bottom") return BOTTOM_MK;
  if (k.t === "either") {
    // Spliced into a row, the scalar case contributes
    // the scalar itself as one element; the vessel
    // case contributes its elements.
    return joinMouthKind(NONRECORD_MK, vesselElemKind(k.vessel));
  }
  if (k.t === "record") return k.elem;
  if (k.t === "shapes") {
    let acc: MouthKind | undefined;
    const add = (x: MouthKind | undefined): void => {
      if (x === undefined) return;
      acc = acc === undefined ? x : joinMouthKind(acc, x);
    };
    for (const alt of k.alts) for (const p of alt.pos) add(p);
    add(k.tail);
    return acc ?? UNKNOWN_MK;
  }
  return UNKNOWN_MK;
}

/** The kind of the element at position `i` of a
 *  vessel of kind `k`, joined over every vessel the
 *  kind allows that HAS a position i. (A vessel too
 *  short for the position contributes nothing: the
 *  element is absent there, and an absent element
 *  binds `!_` whichever opening reads it.) A scalar
 *  reads as itself at position 0 and as absent past
 *  it — the value stage's own reading. */
function elemValueKind(k: MouthKind, i: number): MouthKind {
  if (k.t === "bottom") return BOTTOM_MK;
  if (k.t === "either") {
    // The scalar case has an element only at 0 (the
    // scalar itself); past it, only the vessel case
    // speaks.
    return i === 0 ? joinMouthKind(NONRECORD_MK, elemValueKind(k.vessel, 0)) : elemValueKind(k.vessel, i);
  }
  if (k.t === "nonrecord") return i === 0 ? NONRECORD_MK : UNKNOWN_MK;
  if (k.t === "record") return k.elem;
  if (k.t === "shapes") {
    let acc: MouthKind | undefined;
    for (const alt of k.alts) {
      if (alt.len > i) acc = acc === undefined ? (alt.pos[i] as MouthKind) : joinMouthKind(acc, alt.pos[i] as MouthKind);
    }
    if (k.tail !== undefined) acc = acc === undefined ? k.tail : joinMouthKind(acc, k.tail);
    return acc ?? UNKNOWN_MK;
  }
  return UNKNOWN_MK;
}

/** The kind of the vessel a spread at position `i`
 *  binds: the elements from `i` on, as a vessel of
 *  their own (the copy reading — the compiled stage
 *  materializes the rest as a record; the one case
 *  where it binds an element itself is modelled by
 *  the binding walk, not here). */
function suffixKind(k: MouthKind, i: number): MouthKind {
  if (k.t === "bottom") return BOTTOM_MK;
  if (k.t === "either") {
    // From 0 the rest is the value itself; past it,
    // only the vessel case has a rest.
    return i === 0 ? k : suffixKind(k.vessel, i);
  }
  if (k.t === "record") return k;
  if (k.t === "shapes") {
    const alts: ShapeAlt[] = [];
    for (const alt of k.alts) {
      if (alt.len > i) alts.push({ len: alt.len - i, pos: alt.pos.slice(i) });
    }
    return shapesKind(alts, k.tail);
  }
  if (k.t === "nonrecord") {
    // A scalar opens as the vessel of itself: the
    // rest from 0 is that vessel, from past it the
    // empty rest (which binds `!_` — no kind states
    // it, so the shapes simply have no alternative).
    return i === 0 ? { t: "shapes", alts: [{ len: 1, pos: [NONRECORD_MK] }] } : { t: "shapes", alts: [] };
  }
  return UNKNOWN_MK;
}

/** The element kind of the sequence a tree answers,
 *  walked from the tree itself where it is a row: the
 *  checker's own `elem` is stated only for homogeneous
 *  rows, but the harvest's question is coarser — record
 *  or not — and a row of mixed scalars (a char beside
 *  a number) answers it fine, item by item. The walk
 *  over-approximates the elements that can arrive: an
 *  item that may be `!_` still contributes its kind
 *  (dropping it could only narrow the set), and an
 *  unbracketed sequence item contributes its elements,
 *  as the row splices them in. Anything the walk
 *  cannot state is unknown. */
function seqElemKind(tree: Tree, env: CheckEnv): MouthKind {
  if (tree.type === "bracket") {
    return tree.inner.type === "construct" ? rowElemKind(tree.inner.items, false, env) : seqElemKind(tree.inner, env);
  }
  if (tree.type === "construct") return rowElemKind(tree.items, true, env);
  if (tree.type === "product") return rowElemKind(tree.items, false, env);
  const c = checkExpr(tree, env);
  if ("reason" in c || c.kind !== "seq") return UNKNOWN_MK;
  return c.elem !== undefined ? mouthKindOf(c.elem) : UNKNOWN_MK;
}

function rowElemKind(items: readonly Tree[], splice: boolean, env: CheckEnv): MouthKind {
  let acc: MouthKind | undefined;
  for (const item of items) {
    const c = checkExpr(item, env);
    let contrib: MouthKind;
    if ("reason" in c) contrib = UNKNOWN_MK;
    else if (splice && c.kind === "seq") contrib = seqElemKind(item, env);
    else if (c.kind === "seq") contrib = { t: "record", elem: seqElemKind(item, env) };
    else contrib = NONRECORD_MK;
    acc = acc === undefined ? contrib : joinMouthKind(acc, contrib);
    if (acc.t === "unknown") break;
  }
  return acc ?? UNKNOWN_MK;
}

/** What one argument contributes to the mouth it
 *  lands on: the kind of the argument's VALUE. A
 *  sequence value states its vessel kind (exact
 *  shapes where a row construction proves them); a
 *  scalar value states the scalar kind; a name
 *  consults the lattice binding table (while the
 *  definition that binds it is re-checked) or the
 *  result table (a definition's value); a call
 *  consults the result table through the vessel
 *  walk's apply case. A caller's own parameter
 *  without a table entry is worth only its seat
 *  contract — a sequence seat promises a record (its
 *  elements unstated), and a plainer seat promises
 *  nothing, since a parameter kinded by use can hold
 *  a record. An argument that may answer a function
 *  contributes nothing provable: a delay record's
 *  first word is a function index, not a length, and
 *  reading it as one is the very defect this harvest
 *  exists to fence off. The pattern mouth a value
 *  lands on wraps a scalar before its projection
 *  runs (the caller wraps it), so the mouth kinds
 *  derived from feeder slots apply that wrap where
 *  the mouth is a pattern (wrapPatternValue). */
function feederKind(arg: Tree, env: CheckEnv, eitherAware = false): MouthKind {
  // The either-aware reading is for plain mouths
  // only: a pattern mouth's stated kind drives its
  // opening plan and the copy gates, and those stand
  // as they were. It bypasses the memo, whose key
  // does not state the mouth.
  if (eitherAware) return feederKindWalk(arg, env, true);
  const memo = feederMemo;
  if (memo === null) return feederKindWalk(arg, env);
  const hit = memo.get(arg);
  if (hit !== undefined) return hit;
  const k = feederKindWalk(arg, env);
  memo.set(arg, k);
  return k;
}

function feederKindWalk(arg: Tree, env: CheckEnv, eitherAware = false): MouthKind {
  if (treeMayAnswerFn(arg, env)) return UNKNOWN_MK;
  if (arg.type === "name") {
    if (kindCurrentDef !== null && env.params.has(arg.text)) {
      const bound = readBindingKind(arg.text);
      if (bound !== undefined && bound.t === "bottom") return BOTTOM_MK;
      if (bound !== undefined && bound.t !== "unknown") return tableRead(bound);
      // Either-aware (plain mouth): a self-feeder
      // reading its own not-yet-stated binding states
      // bottom, the climb seed — unknown here would
      // poison the join forever and the accumulator
      // binding would read either, discriminating a
      // proved scalar that stands on a record address.
      if (eitherAware && bound?.t === "unknown") return BOTTOM_MK;
    }
    if (env.params.has(arg.text)) {
      return env.params.get(arg.text) === "seq" ? { t: "record", elem: UNKNOWN_MK } : UNKNOWN_MK;
    }
    const stated = readResultKind(arg.text);
    if (stated !== undefined) return tableRead(stated);
  }
  const innerArg = arg.type === "bracket" ? arg.inner : arg;
  if (eitherAware && innerArg.type === "apply") {
    // A call's stated result kind: an either/unknown
    // answer is kinded Int by its use, so the checker
    // alone would state nonrecord for a word that may
    // hold a record — the binding it feeds then reads
    // the address as a number (either operands).
    const applied = applyResultKind(innerArg, env);
    if (applied !== undefined) return applied;
    // A stated unknown result is either evidence
    // enough for a plain mouth: the checker kinds it
    // Int, but the word may hold a record.
    const { head } = spine(innerArg);
    const hn = head.type === "bracket" ? head.inner : head;
    if (hn.type === "name") {
      const den = denOfName(hn.text, env);
      const stated = den !== undefined ? readResultKind(den.target) : undefined;
      if (stated !== undefined && (stated.t === "unknown" || stated.t === "bottom")) return UNKNOWN_MK;
    }
  }
  const c = checkExpr(arg, env);
  if ("reason" in c) return UNKNOWN_MK;
  if (c.kind === "seq") return vesselKindOf(arg, env);
  if (c.kind === "int" || c.kind === "char" || c.kind === "uint") return NONRECORD_MK;
  return UNKNOWN_MK;
}

/** Structural equality of two kinds, sharing-aware:
 *  kind objects form DAGs (suffixKind returns its
 *  input, joins share subkinds), so the comparison
 *  memoizes the pairs it has already matched. */
function kindEq(a: MouthKind, b: MouthKind, seen: Map<MouthKind, Set<MouthKind>>): boolean {
  if (a === b) return true;
  if (a.t !== b.t) return false;
  let s = seen.get(a);
  if (s?.has(b) === true) return true;
  if (s === undefined) {
    s = new Set();
    seen.set(a, s);
  }
  s.add(b);
  switch (a.t) {
    case "unknown":
    case "nonrecord":
    case "bottom":
      return true;
    case "record":
      return kindEq(a.elem, (b as typeof a).elem, seen);
    case "either":
      return kindEq(a.vessel, (b as typeof a).vessel, seen);
    case "shapes": {
      const bb = b as typeof a;
      if (a.alts.length !== bb.alts.length) return false;
      for (let i = 0; i < a.alts.length; i++) {
        const x = a.alts[i] as ShapeAlt;
        const y = bb.alts[i] as ShapeAlt;
        if (x.len !== y.len || x.pos.length !== y.pos.length) return false;
        for (let j = 0; j < x.pos.length; j++) {
          if (!kindEq(x.pos[j] as MouthKind, y.pos[j] as MouthKind, seen)) return false;
        }
      }
      if ((a.tail === undefined) !== (bb.tail === undefined)) return false;
      return a.tail === undefined || kindEq(a.tail, bb.tail as MouthKind, seen);
    }
  }
}

/** Bottom resolved to unknown, deeply. The derivation
 *  works with bottom as its climbing seed; anything
 *  the HARVEST reads from the derivation's tables
 *  passes through here first, so a not-yet-computed
 *  position states unknown (today's behaviour) and
 *  bottom never reaches a mouth kind or emission. */
const resolveBottomMemo = new WeakMap<MouthKind, MouthKind>();

function resolveBottom(k: MouthKind): MouthKind {
  const hit = resolveBottomMemo.get(k);
  if (hit !== undefined) return hit;
  let out: MouthKind;
  switch (k.t) {
    case "bottom":
      out = UNKNOWN_MK;
      break;
    case "record": {
      const elem = resolveBottom(k.elem);
      out = elem === k.elem ? k : { t: "record", elem };
      break;
    }
    case "either": {
      const vessel = resolveBottom(k.vessel);
      out = vessel === k.vessel ? k : { t: "either", vessel };
      break;
    }
    case "shapes": {
      // Kinds form DAGs (a wide pattern seat's shape
      // nests the previous seat's kind at every
      // position), so the walk must preserve sharing:
      // expanding the DAG into a tree is exponential
      // in the seat count (take32). A subtree with no
      // bottom resolves to itself, unchanged.
      let changed = false;
      const alts = k.alts.map((a) => {
        let altChanged = false;
        const pos = a.pos.map((p) => {
          const r = resolveBottom(p);
          if (r !== p) altChanged = true;
          return r;
        });
        if (!altChanged) return a;
        changed = true;
        return { len: a.len, pos };
      });
      const tail = k.tail !== undefined ? resolveBottom(k.tail) : undefined;
      if (tail !== k.tail) changed = true;
      out = changed
        ? { t: "shapes", alts, ...(tail !== undefined ? { tail } : {}) }
        : k;
      break;
    }
    default:
      out = k;
  }
  resolveBottomMemo.set(k, out);
  return out;
}

/** The wrap a pattern mouth applies to an arriving
 *  value before its projection runs: a scalar is
 *  wrapped in the length-1 vessel of itself; a vessel
 *  arrives as itself. */
function wrapPatternValue(k: MouthKind): MouthKind {
  if (k.t === "nonrecord") return { t: "record", elem: NONRECORD_MK };
  if (k.t === "either") {
    // The caller wraps a scalar into the length-1
    // vessel of itself; a vessel arrives as itself.
    return joinMouthKind({ t: "shapes", alts: [{ len: 1, pos: [NONRECORD_MK] }] }, k.vessel);
  }
  return k;
}

/** The vessel kind a sequence-stating tree proves:
 *  row constructions (bare, bracketed, product) give
 *  exact per-position shapes when every item is
 *  certainly present and nothing can splice, and
 *  degrade to the standing homogeneous record
 *  otherwise; anything else falls back to the
 *  checker's homogeneous element kind, with the
 *  lattice tables consulted for names and calls. */
function vesselKindOf(tree: Tree, env: CheckEnv): MouthKind {
  const memo = vesselMemo;
  if (memo === null) return vesselKindWalk(tree, env);
  const hit = memo.get(tree);
  if (hit !== undefined) return hit;
  const k = vesselKindWalk(tree, env);
  memo.set(tree, k);
  return k;
}

function vesselKindWalk(tree: Tree, env: CheckEnv): MouthKind {
  const inner = tree.type === "bracket" ? tree.inner : tree;
  if (inner.type === "construct") return rowVesselKind(inner.items, tree.type !== "bracket", env);
  if (inner.type === "product") return rowVesselKind(inner.items, false, env);
  if (tree.type === "name" && !env.params.has(tree.text)) {
    const stated = readResultKind(tree.text);
    if (stated !== undefined) return tableRead(stated);
  }
  if (tree.type === "apply") {
    const applied = applyResultKind(tree, env);
    if (applied !== undefined) return applied;
  }
  const c = checkExpr(tree, env);
  if ("reason" in c || c.kind !== "seq") return UNKNOWN_MK;
  return { t: "record", elem: seqElemKind(tree, env) };
}

/** The kind of one row item's value, for rowVesselKind. */
function itemValueKind(item: Tree, env: CheckEnv): MouthKind {
  if (treeMayAnswerFn(item, env)) return UNKNOWN_MK;
  if (item.type === "name" && kindCurrentDef !== null && env.params.has(item.text)) {
    const bound = readBindingKind(item.text);
    if (bound !== undefined && bound.t === "bottom") return BOTTOM_MK;
    if (bound !== undefined && bound.t !== "unknown") return tableRead(bound);
  }
  const c = checkExpr(item, env);
  if ("reason" in c) return UNKNOWN_MK;
  if (c.kind === "seq") return vesselKindOf(item, env);
  return mouthKindOf(c);
}

/** Whether an item is certainly present, for exact
 *  row shapes — deliberately stricter than the
 *  checker's mayBeVoid reading: a parameter or a
 *  pattern binding may be void (its row position can
 *  drop), so only literals, certainly-present rows,
 *  and never-void definition calls qualify. */
function itemCertainlyPresent(item: Tree, env: CheckEnv): boolean {
  switch (item.type) {
    case "name":
      return !env.params.has(item.text) && !mayBeVoid(item, env);
    case "bracket":
      return itemCertainlyPresent(item.inner, env);
    case "construct":
    case "product":
      return item.items.every((sub) => itemCertainlyPresent(sub, env));
    case "struct":
      return item.fields.some((f) => itemCertainlyPresent(f.value, env));
    case "apply": {
      const { head } = spine(item);
      const hn = head.type === "bracket" ? head.inner : head;
      return hn.type === "name" && (env.neverVoid?.has(hn.text) ?? false);
    }
    default:
      return !mayBeVoid(item, env);
  }
}

/** The vessel kind of a row from its items' kinds:
 *  exact shapes when every item is certainly present
 *  and nothing can splice; subsequence shapes for a
 *  short non-splicing row whose items may drop (a
 *  dropped item leaves the remaining items in order —
 *  every subsequence is a possible vessel, and the
 *  empty subsequence is the row answering `!_`, which
 *  states no vessel); the homogeneous record of the
 *  position-blind join otherwise. */
function rowKindFromItems(
  kinds: readonly MouthKind[],
  mayDrop: readonly boolean[],
  spliceRisk: readonly boolean[],
): MouthKind {
  const n = kinds.length;
  if (n === 0) return UNKNOWN_MK;
  if (!spliceRisk.some(Boolean)) {
    if (!mayDrop.some(Boolean)) {
      return shapesKind([{ len: n, pos: [...kinds] }], undefined);
    }
    if (n <= 3) {
      const alts: ShapeAlt[] = [];
      for (let mask = (1 << n) - 1; mask >= 1; mask--) {
        const pos: MouthKind[] = [];
        for (let j = 0; j < n; j++) {
          if (mask & (1 << j)) pos.push(kinds[j] as MouthKind);
        }
        alts.push({ len: pos.length, pos });
      }
      return shapesKind(alts, undefined);
    }
  }
  let acc: MouthKind | undefined;
  kinds.forEach((k, idx) => {
    const contrib = spliceRisk[idx] ? vesselElemKind(k) : k;
    acc = acc === undefined ? contrib : joinMouthKind(acc, contrib);
  });
  return acc === undefined ? UNKNOWN_MK : { t: "record", elem: acc };
}

/** The vessel kind of a row construction: the items'
 *  kinds, presence, and splice risk, combined by
 *  rowKindFromItems. */
function rowVesselKind(items: readonly Tree[], splice: boolean, env: CheckEnv): MouthKind {
  const kinds = items.map((item) => itemValueKind(item, env));
  const maySplice = (item: Tree, k: MouthKind): boolean =>
    splice && k.t !== "nonrecord";
  return rowKindFromItems(
    kinds,
    items.map((item) => !itemCertainlyPresent(item, env)),
    items.map((item, idx) => maySplice(item, kinds[idx] as MouthKind)),
  );
}

/** Whether a `'` key is a slice key: a slice
 *  materializes a fresh record wherever its source
 *  lived, while a plain get transmits an element (or
 *  the scalar itself) that was born earlier. */
function isSliceKey(tree: Tree): boolean {
  return staticKey(tree)?.kind === "slice";
}

/** Whether the value a tree answers, when it is a
 *  sequence, is guaranteed a record born in this very
 *  evaluation of the tree — the spine-reuse gate A.
 *  A construct / product / slice materializes a fresh
 *  record; a scalar is wrapped into one by the caller
 *  (the wrap is the caller's own, built for this call);
 *  a call answers a fresh record when its target is
 *  proven fresh-returning. Names, plain gets, and
 *  transmissions of a non-fresh side pass a
 *  pre-existing vessel through, and a vessel that may
 *  be stored into a delay record (a captured argument,
 *  or an argument of a call that may not complete) can
 *  be presented more than once, so it is not fresh
 *  either: presented twice, two answers could be held
 *  against each other. */
function feederFresh(arg: Tree, env: CheckEnv): boolean {
  if (treeMayAnswerFn(arg, env)) return false;
  const c = checkExpr(arg, env);
  if ("reason" in c) return false;
  if (c.kind === "int" || c.kind === "char" || c.kind === "uint") return true;
  if (c.kind !== "seq") return false;
  return seqAnswerFresh(arg, env);
}

function seqAnswerFresh(tree: Tree, env: CheckEnv): boolean {
  const t = unbracket(tree);
  switch (t.type) {
    case "construct":
    case "product":
      // A one-item row collapses to the item itself in
      // the value stage, so it is worth what the item
      // is worth; any wider row materializes a record.
      return t.items.length === 1 ? seqAnswerFresh(t.items[0] as Tree, env) : true;
    case "infix": {
      if (t.op === "'") return isSliceKey(t.right);
      if (t.op === "|" || t.op === "&" || t.op === ";") {
        return seqAnswerFresh(t.left, env) && seqAnswerFresh(t.right, env);
      }
      return false;
    }
    case "apply": {
      const { head } = spine(t);
      if (isFoldHead(head) || head.type !== "name") return false;
      const den = denOfName(head.text, env);
      if (den === undefined || den.caps.length > 0) return false;
      return freshReturnTable !== null && freshReturnTable.get(den.target) === true;
    }
    default:
      return false;
  }
}

/** The definition a name application runs, for the
 *  fresh-return fixpoint: the name itself when it is a
 *  function; a closure's target when nothing is
 *  captured (a captured value can flow to the answer,
 *  and it was born outside the call). */
function freshTargetOf(name: string, infos: ReadonlyMap<string, DefInfo>): string | undefined {
  const info = infos.get(name);
  if (info?.kind === "fn") return name;
  if (info?.kind === "closure" && info.den !== undefined && info.den.caps.length === 0) {
    return info.den.target;
  }
  return undefined;
}

/** The fresh-return fixpoint's step: whether a body,
 *  whenever it answers a sequence, answers one whose
 *  spine was born inside the call — for any inputs.
 *  A name (a parameter, a pattern binding, a
 *  definition's value) and a plain get's element were
 *  born earlier; constructions, slices, and calls to
 *  fresh-returning definitions are born here. The
 *  reading is vacuous for bodies that never answer a
 *  sequence, which is fine: the table is consulted
 *  only for sequence-kinded feeders. */
function bodyFresh(
  t: Tree | BlockBody,
  table: ReadonlyMap<string, boolean>,
  infos: ReadonlyMap<string, DefInfo>,
): boolean {
  if (t.type === "block") {
    const answers = blockAnswers(t);
    return answers !== null && answers.every((a) => bodyFresh(a, table, infos));
  }
  switch (t.type) {
    case "literal":
    case "unit":
    case "void":
      return true;
    case "bracket":
      return bodyFresh(t.inner, table, infos);
    case "construct":
    case "product":
      return t.items.length === 1 ? bodyFresh(t.items[0] as Tree, table, infos) : true;
    case "infix": {
      if (t.op === "'") return isSliceKey(t.right);
      if (t.op === "|" || t.op === "&" || t.op === ";") {
        return bodyFresh(t.left, table, infos) && bodyFresh(t.right, table, infos);
      }
      // Every other infix answers a scalar (or a
      // range), never a pre-existing sequence.
      return true;
    }
    case "apply": {
      const { head } = spine(t);
      if (isFoldHead(head) || head.type !== "name") return false;
      const target = freshTargetOf(head.text, infos);
      return target !== undefined && table.get(target) === true;
    }
    case "lambda":
      return bodyFresh(t.body, table, infos);
    case "compose": {
      const last = t.stages[t.stages.length - 1];
      if (last === undefined) return false;
      if (last.type === "name") {
        const target = freshTargetOf(last.text, infos);
        return target !== undefined && table.get(target) === true;
      }
      return bodyFresh(last, table, infos);
    }
    default:
      return false;
  }
}

/** The trees that can be a block's answer: every
 *  branch value and the default row of a branch
 *  block (recursing into nested blocks); the last row
 *  of a procedure block. Null when the shape is
 *  neither. */
function blockAnswers(t: BlockBody): Tree[] | null {
  const rows = t.rows;
  if (rows.some((r) => r.type === "branch")) {
    const out: Tree[] = [];
    for (const r of rows) {
      if (r.type === "branch") {
        if (r.value.type === "block") {
          const inner = blockAnswers(r.value);
          if (inner === null) return null;
          out.push(...inner);
        } else out.push(r.value);
      } else out.push(r.tree);
    }
    return out;
  }
  const last = rows[rows.length - 1];
  return last !== undefined && last.type === "row" ? [last.tree] : null;
}

/** Whether a name occurs anywhere in a tree, under
 *  any binder — the blunt occurrence check the
 *  dismantle analysis uses for captures, where any
 *  mention is an escape. */
function treeMentions(t: Tree | BlockBody, name: string): boolean {
  if (t.type === "block") {
    return t.rows.some((r) =>
      r.type === "branch" ? treeMentions(r.cond, name) || treeMentions(r.value, name) : treeMentions(r.tree, name),
    );
  }
  switch (t.type) {
    case "name":
      return t.text === name;
    case "literal":
    case "unit":
    case "void":
      return false;
    case "bracket":
      return treeMentions(t.inner, name);
    case "lambda":
      return (
        treeMentions(t.body, name) ||
        [...(t.rows ?? []), ...(t.seats ?? [])].some(
          (r) => r.type === "name" && r.default !== undefined && treeMentions(r.default, name),
        )
      );
    case "pointfree":
      return t.args.some((a) => treeMentions(a, name));
    case "infix":
      return treeMentions(t.left, name) || treeMentions(t.right, name);
    case "product":
    case "construct":
      return t.items.some((i) => treeMentions(i, name));
    case "compose":
      return t.stages.some((s) => treeMentions(s, name));
    case "apply":
      return treeMentions(t.fn, name) || treeMentions(t.arg, name);
    case "marked":
      return treeMentions(t.core, name);
    case "struct":
      return t.fields.some((f) => treeMentions(f.value, name));
  }
}

/** The dismantle analysis (spine-reuse gate B): walk a
 *  body in one of three contexts — "ans" (the tree's
 *  value flows on as a value), "read" (the tree is
 *  taken apart: a splice item of a bare row, a fold's
 *  source, a get's target, a discarded procedure row),
 *  "elem" (the value is stored or compared: an element
 *  of a bracket / product / structure, a call argument,
 *  an operand). The spread binding may occur only in
 *  "read" contexts; everywhere else the vessel itself
 *  would escape. A lambda that does not shadow the
 *  name captures it, which is an escape by mention. */
function dismantleWalk(t: Tree | BlockBody, name: string, ctx: "ans" | "read" | "elem"): boolean {
  if (t.type === "block") {
    const rows = t.rows;
    const branchy = rows.some((r) => r.type === "branch");
    return rows.every((r, idx) => {
      if (r.type === "branch") {
        return dismantleWalk(r.cond, name, "elem") && dismantleWalk(r.value, name, ctx);
      }
      const isAnswer = branchy || idx === rows.length - 1;
      return dismantleWalk(r.tree, name, isAnswer ? ctx : "read");
    });
  }
  switch (t.type) {
    case "name":
      return t.text !== name || ctx === "read";
    case "literal":
    case "unit":
    case "void":
      return true;
    case "pointfree":
      return t.args.every((a) => dismantleWalk(a, name, "elem"));
    case "bracket":
      return dismantleWalk(t.inner, name, "elem");
    case "construct":
      // A bare row splices its items (each is read for
      // its elements); a row inside an element context
      // is a bracket's inner, whose items are elements.
      return t.items.every((i) => dismantleWalk(i, name, ctx === "elem" ? "elem" : "read"));
    case "product":
      return t.items.every((i) => dismantleWalk(i, name, "elem"));
    case "struct":
      return t.fields.every((f) => dismantleWalk(f.value, name, "elem"));
    case "infix": {
      if (t.op === "'") {
        return dismantleWalk(t.left, name, "read") && dismantleWalk(t.right, name, "elem");
      }
      return dismantleWalk(t.left, name, "ans") && dismantleWalk(t.right, name, "ans");
    }
    case "apply": {
      const { head, args } = spine(t);
      if (isFoldHead(head)) {
        return dismantleWalk(head, name, "elem") && args.every((a) => dismantleWalk(a, name, "read"));
      }
      let cur: Tree = t;
      while (cur.type === "apply") {
        if (!dismantleWalk(cur.arg, name, "ans")) return false;
        cur = cur.fn;
      }
      return dismantleWalk(cur, name, "elem");
    }
    case "lambda": {
      const bound = new Set<string>(t.params);
      if (t.pattern !== undefined) patternNames(t.pattern, bound);
      const rows = [...(t.rows ?? []), ...(t.seats ?? [])];
      for (const r of rows) {
        if (r.type === "name") bound.add(r.name);
        else patternNames(r.elems, bound);
      }
      if (bound.has(name)) {
        // The inner binder's own binding: only its
        // defaults can still reach our vessel.
        return rows.every(
          (r) => r.type !== "name" || r.default === undefined || dismantleWalk(r.default, name, "elem"),
        );
      }
      return !treeMentions(t, name);
    }
    case "compose":
    case "marked":
      return !treeMentions(t, name);
  }
}

/** Whether the spread binding `name` is bound exactly
 *  once across the definition's seats and unmentioned
 *  by its defaults — the same precondition the
 *  dismantle analysis states. */
function recBindingOk(tree: Tree, info: FnInfo, name: string): boolean {
  const seats = seatListOf(defShape(tree));
  if (seats === undefined) return false;
  let bindings = 0;
  for (const seat of seats) {
    for (const n of seatNames(seat)) if (n === name) bindings++;
  }
  if (bindings !== 1) return false;
  if (info.defaults !== undefined) {
    for (const d of info.defaults) {
      if (d !== undefined && treeMentions(d, name)) return false;
    }
  }
  return true;
}

/** The saturation scan for the recursion copy rule,
 *  as one collecting pass over every definition: for
 *  each candidate pattern definition, every
 *  application of its name, anywhere in the program,
 *  is saturated (its spine carries exactly the
 *  definition's arity of arguments), so the
 *  definition never forms a delay and none of its
 *  arguments is ever captured into one. Also counts
 *  the applications of each name inside its own body
 *  — its direct self-recursion. An application of a
 *  local that shadows the name is not the
 *  definition's. Applications nested inside a marked
 *  or bracketed head are found by descending into the
 *  head as well as the arguments.
 *
 *  This used to run once per candidate over every
 *  definition — candidates × definitions × tree size,
 *  the nested-scan square the veto scan's single pass
 *  already removed. The saturation map is only read
 *  after the scan, so every candidate is collected in
 *  the same walk: an application's head name names at
 *  most one candidate, and the bound set decides
 *  shadowing for that name alone, exactly as the
 *  per-name walk decided it. */
function collectSaturation(
  entries: readonly { readonly name: string; readonly tree: Tree }[],
  candidates: ReadonlyMap<string, { readonly arity: number; readonly tree: Tree }>,
): Map<string, { saturated: boolean; selfCalls: number }> {
  const out = new Map<string, { saturated: boolean; selfCalls: number }>();
  for (const name of candidates.keys()) out.set(name, { saturated: true, selfCalls: 0 });
  const walk = (n: unknown, bound: ReadonlySet<string>, ownTree: Tree): void => {
    if (n === null || typeof n !== "object") return;
    if (Array.isArray(n)) {
      for (const x of n) walk(x, bound, ownTree);
      return;
    }
    const t = n as Tree;
    if (t.type === "apply") {
      const { head, args } = spine(t);
      const headName = headNameOf(head);
      const cand = headName === undefined ? undefined : candidates.get(headName);
      if (cand !== undefined && headName !== undefined && !bound.has(headName)) {
        const rec = out.get(headName) as { saturated: boolean; selfCalls: number };
        if (args.length !== cand.arity) rec.saturated = false;
        else if (cand.tree === ownTree) rec.selfCalls++;
      }
      walk(head, bound, ownTree);
      for (const a of args) walk(a, bound, ownTree);
      return;
    }
    if (t.type === "lambda") {
      const inner = new Set<string>(bound);
      for (const p of t.params) inner.add(p);
      if (t.pattern !== undefined) patternNames(t.pattern, inner);
      const rows = [...(t.rows ?? []), ...(t.seats ?? [])];
      for (const r of rows) {
        if (r.type === "name") inner.add(r.name);
        else patternNames(r.elems, inner);
      }
      // A seat's default is read in the frame the
      // lambda is defined in, not under the lambda's
      // own binders: walk defaults with the outer
      // bound set, so an application of the definition
      // there is never mistaken for a local one.
      for (const r of rows) {
        if (r.type === "name" && r.default !== undefined) walk(r.default, bound, ownTree);
      }
      walk(t.body, inner, ownTree);
      return;
    }
    for (const v of Object.values(t)) walk(v, bound, ownTree);
  };
  for (const en of entries) walk(en.tree, new Set<string>(), en.tree);
  return out;
}

/** Every node reachable from a tree, by identity
 *  (the recursion copy rule's site certification: a
 *  self-call's argument trees must be nodes of the
 *  definition's own tree — a substituted body inlined
 *  into the frame speaks for its own definition). */
function collectTreeNodes(root: Tree): Set<object> {
  const out = new Set<object>();
  const walk = (n: unknown): void => {
    if (n === null || typeof n !== "object" || out.has(n)) return;
    out.add(n);
    if (Array.isArray(n)) {
      for (const x of n) walk(x);
      return;
    }
    for (const v of Object.values(n)) walk(v);
  };
  walk(root);
  return out;
}

/** Whether the spread binding `name` of a definition
 *  is dismantle-only: bound by that one spread alone,
 *  unmentioned by the definition's defaults, and used
 *  in the body only where it is taken apart. */
function dismantleOnlyDef(
  tree: Tree,
  info: FnInfo,
  name: string,
): boolean {
  const seats = seatListOf(defShape(tree));
  if (seats === undefined) return false;
  let bindings = 0;
  for (const seat of seats) {
    for (const n of seatNames(seat)) if (n === name) bindings++;
  }
  if (bindings !== 1) return false;
  if (info.defaults !== undefined) {
    for (const d of info.defaults) {
      if (d !== undefined && treeMentions(d, name)) return false;
    }
  }
  const body = tree.type === "lambda" ? tree.body : tree;
  return dismantleWalk(body, name, "ans");
}

/** Provenance of a value for the answer-derivation
 *  fixpoint: the mouths whose vessel the value may BE
 *  (the very record bound at the mouth, or an element
 *  of it), or poison — the value may be a vessel from
 *  outside the definition's own mouths (a definition's
 *  shared value, an input, a name the walk cannot
 *  account for). A fresh provenance (no mouths, not
 *  poison) is a value born inside the body or a
 *  scalar. */
interface Prov {
  readonly mouths: ReadonlySet<number>;
  readonly poison: boolean;
}

const provFresh = (): Prov => ({ mouths: new Set(), poison: false });
const provPoison = (): Prov => ({ mouths: new Set(), poison: true });

function provUnion(a: Prov, b: Prov): Prov {
  if (a.poison || b.poison) return provPoison();
  return { mouths: new Set([...a.mouths, ...b.mouths]), poison: false };
}

interface ProvCtx {
  readonly infos: ReadonlyMap<string, DefInfo>;
  readonly table: ReadonlyMap<string, { readonly mouths: ReadonlySet<number>; readonly ok: boolean }>;
}

/** The provenance of a tree's value, in an environment
 *  mapping the enclosing definition's seat names to
 *  the mouths they bind. Applies compose through the
 *  fixpoint table: a callee whose answer may be its
 *  mouth k's vessel hands that derivation to whatever
 *  was fed to mouth k. Anything the walk cannot
 *  account for is poison. */
function provOfValue(t: Tree | BlockBody, env: ReadonlyMap<string, Prov>, ctx: ProvCtx): Prov {
  if (t.type === "block") return provOfBlock(t, env, ctx);
  const u = unbracket(t);
  switch (u.type) {
    case "name": {
      const p = env.get(u.text);
      return p ?? provPoison();
    }
    case "literal":
    case "unit":
    case "void":
      return provFresh();
    case "construct":
      // A one-item row collapses to the item itself;
      // any wider row materializes a fresh record.
      return u.items.length === 1 ? provOfValue(u.items[0] as Tree, env, ctx) : provFresh();
    case "product":
    case "struct":
      return provFresh();
    case "infix": {
      if (u.op === "'") return provOfValue(u.left, env, ctx);
      if (u.op === "&") return provOfValue(u.right, env, ctx);
      if (u.op === "|" || u.op === ";" || u.op === "!=" || u.op === "!==") {
        return provUnion(provOfValue(u.left, env, ctx), provOfValue(u.right, env, ctx));
      }
      if (u.op === "=" || u.op === "==") return provOfValue(u.left, env, ctx);
      if (u.op === "<" || u.op === ">" || u.op === "<=" || u.op === ">=") {
        return provUnion(provOfValue(u.left, env, ctx), provOfValue(u.right, env, ctx));
      }
      return provFresh();
    }
    case "apply": {
      const { head, args } = spine(u);
      if (isFoldHead(head)) {
        return args.length >= 1 ? provOfValue(args[0] as Tree, env, ctx) : provPoison();
      }
      if (head.type !== "name" || env.has(head.text)) return provPoison();
      const info = ctx.infos.get(head.text);
      if (info?.kind !== "fn" || args.length !== info.arity) return provPoison();
      const ent = ctx.table.get(head.text);
      if (ent === undefined || !ent.ok) return provPoison();
      let out = provFresh();
      for (const k of ent.mouths) {
        const a = args[k];
        if (a === undefined) return provPoison();
        out = provUnion(out, provOfValue(a, env, ctx));
      }
      return out;
    }
    default:
      return provPoison();
  }
}

/** The provenance of a block's answer: any branch's
 *  value, or the trailing bare row's. Earlier bare
 *  rows are procedures — their values are discarded. */
function provOfBlock(t: BlockBody, env: ReadonlyMap<string, Prov>, ctx: ProvCtx): Prov {
  let out = provFresh();
  t.rows.forEach((r, idx) => {
    if (r.type === "branch") out = provUnion(out, provOfValue(r.value, env, ctx));
    else if (idx === t.rows.length - 1) out = provUnion(out, provOfValue(r.tree, env, ctx));
  });
  return out;
}

/** The seat environment of a definition for the
 *  provenance walk: every name a seat binds — a bare
 *  parameter, a pattern's spread and positional names
 *  alike — derives from that seat's mouth. A name
 *  seat's default is unioned in: when the default
 *  fires, the seat reads the default's value instead. */
function provEnvOf(
  tree: Tree,
  info: FnInfo,
  ctx: ProvCtx,
): Map<string, Prov> {
  const env = new Map<string, Prov>();
  const seats = seatListOf(defShape(tree)) ?? [];
  seats.forEach((seat, k) => {
    if (seat.type === "name") {
      let p: Prov = { mouths: new Set([k]), poison: false };
      const d = info.defaults?.[k];
      if (d !== undefined) p = provUnion(p, provOfValue(d, env, ctx));
      env.set(seat.name, p);
    } else {
      for (const n of seatNames(seat)) {
        env.set(n, { mouths: new Set([k]), poison: false });
      }
    }
  });
  return env;
}

/** Whether the tree holds `name` in a capturing
 *  position: inside a lambda / composition / marked /
 *  point-free subtree that does not shadow it (the
 *  value would be stored into a delay or a function),
 *  or among the arguments of an apply that may not
 *  complete — an unsaturated application of a known
 *  definition, or an application whose head is not a
 *  known definition at all (its arguments are stored
 *  into the delay it forms). Saturated applications
 *  of known definitions consume their arguments, so
 *  the walk simply descends. */
function captureFree(
  t: Tree | BlockBody,
  name: string,
  infos: ReadonlyMap<string, DefInfo>,
): boolean {
  if (t.type === "block") {
    return t.rows.every((r) =>
      r.type === "branch" ? captureFree(r.cond, name, infos) && captureFree(r.value, name, infos) : captureFree(r.tree, name, infos),
    );
  }
  switch (t.type) {
    case "name":
    case "literal":
    case "unit":
    case "void":
      return true;
    case "lambda": {
      const bound = new Set<string>(t.params);
      if (t.pattern !== undefined) patternNames(t.pattern, bound);
      const rows = [...(t.rows ?? []), ...(t.seats ?? [])];
      for (const r of rows) {
        if (r.type === "name") bound.add(r.name);
        else patternNames(r.elems, bound);
      }
      if (bound.has(name)) {
        return rows.every(
          (r) => r.type !== "name" || r.default === undefined || captureFree(r.default, name, infos),
        );
      }
      return !treeMentions(t, name);
    }
    case "compose":
    case "marked":
    case "pointfree":
      return !treeMentions(t, name);
    case "construct":
    case "product":
      return t.items.every((i) => captureFree(i, name, infos));
    case "bracket":
      return captureFree(t.inner, name, infos);
    case "struct":
      return t.fields.every((f) => captureFree(f.value, name, infos));
    case "infix":
      return captureFree(t.left, name, infos) && captureFree(t.right, name, infos);
    case "apply": {
      const { head, args } = spine(t);
      let saturated = false;
      if (!isFoldHead(head) && head.type === "name") {
        const info = infos.get(head.text);
        if (info?.kind === "fn" && args.length === info.arity) saturated = true;
        if (info?.kind === "closure" && info.den !== undefined) {
          const target = infos.get(info.den.target);
          if (target?.kind === "fn" && args.length === target.arity - info.den.caps.length) saturated = true;
        }
      }
      if (isFoldHead(head)) saturated = true;
      if (!saturated) {
        if (treeMentions(head, name)) return false;
        return args.every((a) => !treeMentions(a, name));
      }
      return captureFree(head, name, infos) && args.every((a) => captureFree(a, name, infos));
    }
  }
}

/** The lineage walk (recursion copy rule, site
 *  certification): the tree's value is the recursion's
 *  own workspace lineage — the spread binding itself,
 *  a get of a lineage value (an element of the
 *  workspace is the workspace's own), a fresh
 *  construction over capture-free items, or a
 *  saturated application whose answer is confined to
 *  fresh / scalar / derived values (the derivation
 *  fixpoint) with every derivation mouth fed a
 *  lineage tree and every other argument merely
 *  capture-free. Anything else — a bare outside name,
 *  a delay-forming application, a function value —
 *  is not lineage. `bound` carries the names inner
 *  lambdas bind, so an application of a local is
 *  never read as an application of a definition. */
function linTree(
  t: Tree,
  w: string,
  infos: ReadonlyMap<string, DefInfo>,
  deriv: ReadonlyMap<string, { readonly mouths: ReadonlySet<number>; readonly ok: boolean }>,
  bound: ReadonlySet<string>,
): boolean {
  switch (t.type) {
    case "name":
      return t.text === w;
    case "literal":
    case "unit":
    case "void":
      return true;
    case "infix":
      if (t.op === "'") return linTree(t.left, w, infos, deriv, bound) && !treeMentions(t.right, w);
      return false;
    case "construct":
    case "product":
      return t.items.every((i) => captureFree(i, w, infos));
    case "bracket":
      // A bracket is transparent: its value is its
      // inner tree's value, so lineage is whatever
      // the inner tree's lineage is. (This case once
      // read captureFree of the inner tree, which
      // certified any parenthesized application that
      // did not capture the binding — including a
      // helper answering an outside vessel, whose
      // record then became the workspace uncopied.
      // Caught by the shallow condition's S6 cell,
      // 2026-12-10.)
      return linTree(t.inner, w, infos, deriv, bound);
    case "struct":
      return t.fields.every((f) => captureFree(f.value, w, infos));
    case "apply": {
      const { head, args } = spine(t);
      if (isFoldHead(head)) return args.length >= 1 && linTree(args[0] as Tree, w, infos, deriv, bound);
      if (head.type !== "name" || bound.has(head.text)) return false;
      const info = infos.get(head.text);
      if (info?.kind !== "fn" || args.length !== info.arity) return false;
      const ent = deriv.get(head.text);
      if (ent === undefined || !ent.ok) return false;
      return args.every((a, j) => (ent.mouths.has(j) ? linTree(a, w, infos, deriv, bound) : captureFree(a, w, infos)));
    }
    case "lambda":
      // A lambda's value is a function, never the
      // vessel.
      return false;
    default:
      return false;
  }
}

/** The private-birth walk (recursion shallow
 *  condition, site certification): the tree's value
 *  is a birth private to the recursion — a record
 *  born inside the definition's own history, reachable
 *  under no identifier outside its frames — so handing
 *  it over as the workspace cannot be observed through
 *  any outside name. The designer (2026-12-10):
 *  「再帰の時も、識別子が引数値に無いなら
 *  shallow-copy出来る。」 The walk runs only on trees
 *  that never mention the workspace binding (names are
 *  the only channels to a binding, so such a tree's
 *  value cannot be derived from the workspace); the
 *  sentence's 識別子 is read as any identifier through
 *  which the value is reachable from outside the
 *  recursion — a definition's name is such an
 *  identifier (measured: a global vessel handed over
 *  shallow would answer `=` against its name, where
 *  the oracle's passage replaces the spine), and so
 *  is a bare seat's binding (the caller's very vessel;
 *  no passage privatizes it) and an element seat's
 *  (the caller's very element). What qualifies is a
 *  whole-vessel spread binding of another mouth of
 *  the same definition: its entry passage replaced
 *  the spine (or bound a fresh feeder, or the wrapper
 *  copy of a fellow workspace mouth), so the record
 *  was born at this definition's entry and is held
 *  only here — and, derived from such bindings, a
 *  saturated application whose answer is confined
 *  (the derivation fixpoint) with every derivation
 *  mouth fed a private tree and every other argument
 *  merely capture-free of the private names, a
 *  fresh-spined construction, and the one-item
 *  collapse of a private tree. A plain get is NOT
 *  private: its value is an element, reachable
 *  through its source vessel from outside. A fold's
 *  answer is a reduction (or an element), never the
 *  vessel itself, so a fold head is refused here —
 *  the lineage walk's fold case has no analogue.
 *  Transmissions have no case: a sequence as an
 *  operand of `|` / `&` / `;` is refused by the
 *  checker in this stage, so no transmission of a
 *  vessel can stand at a self-call argument at all;
 *  the walk can grow those cases when the checker
 *  admits the shape. */
function privTree(
  t: Tree,
  privates: ReadonlySet<string>,
  infos: ReadonlyMap<string, DefInfo>,
  deriv: ReadonlyMap<string, { readonly mouths: ReadonlySet<number>; readonly ok: boolean }>,
  bound: ReadonlySet<string>,
): boolean {
  switch (t.type) {
    case "name":
      return privates.has(t.text) && !bound.has(t.text);
    case "literal":
    case "unit":
    case "void":
      return true;
    case "infix":
      return false;
    case "construct":
    case "product":
      // A one-item row collapses to the item itself
      // in the value stage, so it is worth what the
      // item is worth; any wider row materializes a
      // fresh record — a birth at this very site.
      return t.items.length === 1 ? privTree(t.items[0] as Tree, privates, infos, deriv, bound) : true;
    case "bracket":
      return privTree(t.inner, privates, infos, deriv, bound);
    case "apply": {
      const { head, args } = spine(t);
      if (isFoldHead(head)) return false;
      if (head.type !== "name" || bound.has(head.text)) return false;
      const info = infos.get(head.text);
      if (info?.kind !== "fn" || args.length !== info.arity) return false;
      const ent = deriv.get(head.text);
      if (ent === undefined || !ent.ok) return false;
      return args.every((a, j) =>
        ent.mouths.has(j)
          ? privTree(a, privates, infos, deriv, bound)
          : [...privates].every((p) => captureFree(a, p, infos)),
      );
    }
    default:
      return false;
  }
}

/** The workspace body analysis (recursion copy rule,
 *  gate): every occurrence of the spread binding
 *  `name` in the definition's body is one the rule
 *  allows — a dismantling read, a use (an operand of
 *  a reading infix, an argument of a saturated
 *  application: other definitions' mouths are
 *  disciplined by the harvest joins, so a vessel fed
 *  from here is copied there unless a gate that never
 *  returns, stores, or compares covers it), the final
 *  answer (the name itself, or a direct element /
 *  factor / field of the answer's construction), or
 *  an argument of the definition's own saturated
 *  self-application. The name may never be captured,
 *  compared by identity, stored below the answer's
 *  top construction, or read as a call's head.
 *  Contexts: "ans" (the value flows on as the
 *  answer), "use" (consumed by a computation),
 *  "elem" (stored or compared — the name itself is
 *  forbidden), "ansElem" (a direct element of the
 *  answer's construction — the name is allowed, one
 *  level only). */
function workspaceWalk(
  t: Tree | BlockBody,
  name: string,
  selfName: string,
  selfArity: number,
  infos: ReadonlyMap<string, DefInfo>,
  ctx: "ans" | "use" | "elem" | "ansElem",
): boolean {
  if (t.type === "block") {
    const rows = t.rows;
    const branchy = rows.some((r) => r.type === "branch");
    return rows.every((r, idx) => {
      if (r.type === "branch") {
        return workspaceWalk(r.cond, name, selfName, selfArity, infos, "elem") && workspaceWalk(r.value, name, selfName, selfArity, infos, ctx);
      }
      const isAnswer = branchy || idx === rows.length - 1;
      return workspaceWalk(r.tree, name, selfName, selfArity, infos, isAnswer ? ctx : "use");
    });
  }
  switch (t.type) {
    case "name":
      return t.text !== name || ctx !== "elem";
    case "literal":
    case "unit":
    case "void":
      return true;
    case "pointfree":
      return t.args.every((a) => workspaceWalk(a, name, selfName, selfArity, infos, "elem"));
    case "bracket":
      return workspaceWalk(
        t.inner,
        name,
        selfName,
        selfArity,
        infos,
        ctx === "ans" ? "ansElem" : ctx === "use" ? "use" : "elem",
      );
    case "construct":
      return t.items.every((i) =>
        workspaceWalk(i, name, selfName, selfArity, infos, ctx === "ans" ? "ans" : ctx === "use" ? "use" : "elem"),
      );
    case "product":
      return t.items.every((i) =>
        workspaceWalk(i, name, selfName, selfArity, infos, ctx === "ans" ? "ansElem" : ctx === "use" ? "use" : "elem"),
      );
    case "struct":
      return t.fields.every((f) =>
        workspaceWalk(f.value, name, selfName, selfArity, infos, ctx === "ans" ? "ansElem" : ctx === "use" ? "use" : "elem"),
      );
    case "infix": {
      if (t.op === "'") {
        return workspaceWalk(t.left, name, selfName, selfArity, infos, "use") && workspaceWalk(t.right, name, selfName, selfArity, infos, "elem");
      }
      if (t.op === "=") {
        return workspaceWalk(t.left, name, selfName, selfArity, infos, "elem") && workspaceWalk(t.right, name, selfName, selfArity, infos, "elem");
      }
      return workspaceWalk(t.left, name, selfName, selfArity, infos, "use") && workspaceWalk(t.right, name, selfName, selfArity, infos, "use");
    }
    case "apply": {
      const { head, args } = spine(t);
      if (isFoldHead(head)) {
        return workspaceWalk(head, name, selfName, selfArity, infos, "elem") && args.every((a) => workspaceWalk(a, name, selfName, selfArity, infos, "use"));
      }
      if (head.type === "name" && head.text === selfName && args.length === selfArity) {
        return args.every((a) => workspaceWalk(a, name, selfName, selfArity, infos, "use"));
      }
      // Any other application: a delay-forming one
      // (unsaturated, or a head that is not a known
      // definition) stores its arguments' values, so
      // the name may not occur among them at all.
      let saturated = false;
      if (head.type === "name") {
        const info = infos.get(head.text);
        if (info?.kind === "fn" && args.length === info.arity) saturated = true;
        if (info?.kind === "closure" && info.den !== undefined) {
          const target = infos.get(info.den.target);
          if (target?.kind === "fn" && args.length === target.arity - info.den.caps.length) saturated = true;
        }
      }
      if (!saturated) {
        if (treeMentions(head, name)) return false;
        return args.every((a) => !treeMentions(a, name));
      }
      return workspaceWalk(head, name, selfName, selfArity, infos, "elem") && args.every((a) => workspaceWalk(a, name, selfName, selfArity, infos, "use"));
    }
    case "lambda": {
      const bound = new Set<string>(t.params);
      if (t.pattern !== undefined) patternNames(t.pattern, bound);
      const rows = [...(t.rows ?? []), ...(t.seats ?? [])];
      for (const r of rows) {
        if (r.type === "name") bound.add(r.name);
        else patternNames(r.elems, bound);
      }
      if (bound.has(name)) {
        return rows.every(
          (r) => r.type !== "name" || r.default === undefined || workspaceWalk(r.default, name, selfName, selfArity, infos, "elem"),
        );
      }
      return !treeMentions(t, name);
    }
    case "compose":
    case "marked":
      return !treeMentions(t, name);
  }
}

/** The lattice walk's shared context: the checker's
 *  own tables, the previous round's result kinds, and
 *  every definition's tree. */
interface KindCtx {
  readonly infos: ReadonlyMap<string, DefInfo>;
  readonly anon: ReadonlyMap<string, string>;
  readonly syn: ReadonlyMap<string, string>;
  readonly lawSet: ReadonlySet<string> | undefined;
  readonly results: ReadonlyMap<string, MouthKind>;
  readonly entries: ReadonlyMap<string, Tree>;
  /** The current iterate of the definition whose
   *  result is being derived (resultKindOfDef's inner
   *  fixpoint): a recursive call reads it instead of
   *  the standing table, so the derivation climbs
   *  from bottom rather than being poisoned by the
   *  table's initial unknown. */
  readonly self: ReadonlyMap<string, MouthKind>;
}

/** What one definition's mouths bind, kind-wise, and
 *  which of those names are plain parameters —
 *  present on every run of the body. Pattern bindings
 *  are not plain: a seat can be void, so a row that
 *  mentions one is not certainly present. */
interface KindFrame {
  readonly bindings: Map<string, MouthKind>;
  readonly plain: Set<string>;
}

const EMPTY_KIND_FRAME: KindFrame = { bindings: new Map(), plain: new Set() };

/** Every definition's tree by name, live while a
 *  harvest round runs (the apply walk specializes
 *  into callee bodies). */
let kindEntries: ReadonlyMap<string, Tree> | null = null;

/** A CheckEnv over a walk frame, for the checker's
 *  own predicates (may-answer-function, void-ness):
 *  vessel-kinded bindings read as sequence seats,
 *  everything else as a plainer seat. */
function frameEnv(ctx: KindCtx, frame: KindFrame): CheckEnv {
  const params = new Map<string, ParamKind>();
  for (const [name, k] of frame.bindings) {
    params.set(name, k.t === "record" || k.t === "shapes" ? "seq" : "int");
  }
  return { params, infos: ctx.infos, anon: ctx.anon, syn: ctx.syn, neverVoid: ctx.lawSet };
}

function joinInto(out: Map<string, MouthKind>, name: string, k: MouthKind): void {
  const prev = out.get(name);
  out.set(name, prev === undefined ? k : joinMouthKind(prev, k));
}

function bindAllUnknown(elems: readonly PatternElem[], out: Map<string, MouthKind>): void {
  for (const el of elems) {
    if (el.type === "name" || el.type === "spread") joinInto(out, el.name, UNKNOWN_MK);
    else bindAllUnknown(el.elems as readonly PatternElem[], out);
  }
}

/** The bindings of a bracket pattern opened as a
 *  scalar (the bracket law's scalar opening): the
 *  first seat binds the scalar itself, deeper
 *  brackets recurse, and every later seat binds
 *  void — stated as no kind. Mirrors
 *  projectPatternScalar / projectPatternVoid. */
function walkScalarBindings(elems: readonly PatternElem[], scalar: MouthKind, out: Map<string, MouthKind>): void {
  elems.forEach((el, i) => {
    if (i === 0) {
      if (el.type === "name" || el.type === "spread") joinInto(out, el.name, scalar);
      else walkScalarBindings(el.elems as readonly PatternElem[], scalar, out);
    } else if (el.type === "name" || el.type === "spread") {
      joinInto(out, el.name, UNKNOWN_MK);
    } else {
      bindAllUnknown(el.elems as readonly PatternElem[], out);
    }
  });
}

/** The kind a spread binding at seat `i` of a vessel
 *  of kind `k` holds, at projection depth `depth`.
 *  At the whole-pattern depth the binding is the
 *  suffix (suffixKind at 0 is the vessel itself,
 *  which is also what spine reuse binds). At a
 *  nested depth whose element at the spread's seat
 *  is provably a record, the emission binds the
 *  element itself when exactly one element remains
 *  and the suffix copy otherwise — the binding is
 *  one of the two, so the kinds join. */
function spreadBindingKind(k: MouthKind, i: number, depth: number): MouthKind {
  if (depth >= 1 && spreadElemRecord(k, i)) {
    return joinMouthKind(elemValueKind(k, i), suffixKind(k, i));
  }
  return suffixKind(k, i);
}

/** Walk a bracket pattern over a vessel kind,
 *  recording what each name binds — the static
 *  mirror of projectPattern's openings. */
function walkPatternBindings(
  elems: readonly PatternElem[],
  vessel: MouthKind,
  depth: number,
  out: Map<string, MouthKind>,
): void {
  elems.forEach((el, i) => {
    if (el.type === "name") {
      joinInto(out, el.name, elemValueKind(vessel, i));
    } else if (el.type === "spread") {
      joinInto(out, el.name, spreadBindingKind(vessel, i, depth));
    } else {
      const ek = elemValueKind(vessel, i);
      if (ek.t === "nonrecord") walkScalarBindings(el.elems as readonly PatternElem[], ek, out);
      else if (ek.t === "unknown") bindAllUnknown(el.elems as readonly PatternElem[], out);
      else walkPatternBindings(el.elems as readonly PatternElem[], ek, depth + 1, out);
    }
  });
}

/** The frame a definition's mouths bind, from the
 *  value kinds stated for its mouths (harvest slots,
 *  or one call site's arguments for a specialization).
 *  Pattern mouths receive the wrapped vessel; name
 *  seats receive the value itself; a defaulted seat
 *  joins the kind of its default, evaluated with the
 *  earlier mouths bound. */
function bindingsFromMouths(
  name: string,
  tree: Tree,
  mouthValues: readonly (MouthKind | undefined)[],
  ctx: KindCtx,
  depth: number,
): KindFrame {
  const frame: KindFrame = { bindings: new Map(), plain: new Set() };
  const seats = seatListOf(defShape(tree));
  if (seats === undefined) return frame;
  seats.forEach((seat, m) => {
    const mv = mouthValues[m];
    if (seat.type === "name") {
      let k = mv ?? UNKNOWN_MK;
      if (seat.default !== undefined) {
        k = joinMouthKind(k, valueKindW(seat.default, ctx, frame, new Set([name]), depth));
      }
      frame.bindings.set(seat.name, k);
      frame.plain.add(seat.name);
    } else {
      walkPatternBindings(seat.elems, wrapPatternValue(mv ?? UNKNOWN_MK), 0, frame.bindings);
    }
  });
  return frame;
}

/** Whether a tree is certainly present under a walk
 *  frame — the exactness test for row shapes.
 *  Stricter than the checker's reading, like
 *  itemCertainlyPresent: only plain parameters,
 *  literals, certainly-present rows, and never-void
 *  calls qualify. */
function presentW(tree: Tree, ctx: KindCtx, frame: KindFrame): boolean {
  switch (tree.type) {
    case "name":
      if (frame.plain.has(tree.text)) return true;
      if (frame.bindings.has(tree.text)) return false;
      return !mayBeVoid(tree, frameEnv(ctx, frame));
    case "bracket":
      return presentW(tree.inner, ctx, frame);
    case "construct":
    case "product":
      // A row with one certainly-present item always
      // yields a vessel (of at least that element);
      // with none, the row can be empty and the value
      // void.
      return tree.items.some((sub) => presentW(sub, ctx, frame));
    case "struct":
      return tree.fields.some((f) => presentW(f.value, ctx, frame));
    case "apply": {
      const { head } = spine(tree);
      const hn = head.type === "bracket" ? head.inner : head;
      return hn.type === "name" && (ctx.lawSet?.has(hn.text) ?? false);
    }
    case "literal":
      return !mayBeVoid(tree, frameEnv(ctx, frame));
    default:
      return false;
  }
}

/** The vessel kind of a row construction under a
 *  walk frame: exact shapes when the length is
 *  certain, the homogeneous record of the
 *  position-blind join otherwise. */
function rowKindW(
  items: readonly Tree[],
  splice: boolean,
  ctx: KindCtx,
  frame: KindFrame,
  visiting: ReadonlySet<string>,
  depth: number,
): MouthKind {
  const kinds = items.map((item) => valueKindW(item, ctx, frame, visiting, depth));
  const maySplice = (item: Tree, k: MouthKind): boolean =>
    splice && k.t !== "nonrecord";
  return rowKindFromItems(
    kinds,
    items.map((item) => !presentW(item, ctx, frame)),
    items.map((item, idx) => maySplice(item, kinds[idx] as MouthKind)),
  );
}

/** The kind of a slice of a vessel kind: a bounded
 *  slice clamps each exact length; an open slice
 *  drops the lengths it starts at or past (the slice
 *  is void there); a homogeneous vessel stays
 *  homogeneous with the same elements. */
function sliceKindW(k: MouthKind, from: number, to: number | undefined): MouthKind {
  if (k.t === "record") return k;
  if (k.t !== "shapes") return UNKNOWN_MK;
  const alts: ShapeAlt[] = [];
  for (const alt of k.alts) {
    if (to === undefined) {
      if (alt.len > from) alts.push({ len: alt.len - from, pos: alt.pos.slice(from) });
    } else {
      const nl = Math.min(to, alt.len - 1) - from + 1;
      if (nl > 0) alts.push({ len: nl, pos: alt.pos.slice(from, from + nl) });
    }
  }
  // The tail slot carries the homogeneous element
  // kind for unlisted lengths; a slice keeps the
  // same elements, so it passes through unchanged.
  return shapesKind(alts, k.tail);
}

/** Where each of a call's arguments can land, by the
 *  binding law's compression accounting — the same
 *  accounting recordFeeders performs, over stated
 *  value kinds instead of feeder expressions. */
function landMouths(
  all: readonly Tree[],
  kinds: readonly MouthKind[],
  env: CheckEnv,
): (MouthKind | undefined)[] {
  const slots: (MouthKind | undefined)[] = [];
  let cvBefore = 0;
  let vBefore = 0;
  all.forEach((arg, idx) => {
    if (certainlyVoid(arg, env)) {
      cvBefore += 1;
      return;
    }
    const base = idx - cvBefore;
    const from = Math.max(0, base - vBefore);
    for (let m = from; m <= base; m++) {
      const prev = slots[m];
      slots[m] = prev === undefined ? kinds[idx] : joinMouthKind(prev, kinds[idx] as MouthKind);
    }
    if (argMayBeVoid(arg, env)) vBefore += 1;
  });
  return slots;
}

/** The kind of a call to `target` whose mouths
 *  receive the stated value kinds: the target's body
 *  walked with those bindings (a specialization).
 *  Recursion and depth fall back to the result
 *  table's standing statement for the target. */
function applyKindCore(
  target: string,
  mouthValues: readonly (MouthKind | undefined)[],
  ctx: KindCtx,
  visiting: ReadonlySet<string>,
  depth: number,
): MouthKind {
  const fallback = ctx.results.get(target) ?? BOTTOM_MK;
  if (visiting.has(target)) return ctx.self.get(target) ?? fallback;
  if (depth > 3) return fallback;
  const tree = ctx.entries.get(target);
  const info = ctx.infos.get(target);
  if (tree === undefined || info?.kind !== "fn") return fallback;
  const frame = bindingsFromMouths(target, tree, mouthValues, ctx, depth);
  const next = new Set(visiting);
  next.add(target);
  return resultKindOfTree(tree, frame, ctx, next, depth);
}

/** The result kind of a definition tree whose mouths
 *  bind `frame`: the join over the body's answers. */
function resultKindOfTree(
  tree: Tree,
  frame: KindFrame,
  ctx: KindCtx,
  visiting: ReadonlySet<string>,
  depth: number,
): MouthKind {
  if (tree.type !== "lambda") return valueKindW(tree, ctx, frame, visiting, depth);
  const body = tree.body;
  if (body.type === "block") {
    const answers = blockAnswers(body);
    if (answers === null) return UNKNOWN_MK;
    let acc: MouthKind | undefined;
    for (const a of answers) {
      const k = valueKindW(a, ctx, frame, visiting, depth);
      acc = acc === undefined ? k : joinMouthKind(acc, k);
    }
    return acc ?? UNKNOWN_MK;
  }
  return valueKindW(body, ctx, frame, visiting, depth);
}

/** The kind of a value definition's name, from the
 *  result table or the checker's own derivation. */
function defValueKind(name: string, ctx: KindCtx): MouthKind {
  const stated = ctx.results.get(name);
  if (stated !== undefined) return stated;
  const info = ctx.infos.get(name);
  if (info === undefined) return UNKNOWN_MK;
  switch (info.kind) {
    case "int":
    case "char":
    case "uint":
    case "addr":
    case "struct":
      return NONRECORD_MK;
    case "seq":
      return info.elem !== undefined ? { t: "record", elem: mouthKindOf(info.elem) } : UNKNOWN_MK;
    default:
      return UNKNOWN_MK;
  }
}

/** The kind of the value a tree answers, walked with
 *  a definition's bindings. Every case states a kind
 *  only where the walk proves it for every value the
 *  tree can answer; the rest is unknown. */
function valueKindW(
  tree: Tree,
  ctx: KindCtx,
  frame: KindFrame,
  visiting: ReadonlySet<string>,
  depth: number,
): MouthKind {
  switch (tree.type) {
    case "literal":
      if (tree.text.startsWith("`")) {
        return tree.text === "``" ? UNKNOWN_MK : { t: "record", elem: NONRECORD_MK };
      }
      return NONRECORD_MK;
    case "name": {
      const bound = frame.bindings.get(tree.text);
      return bound !== undefined ? bound : defValueKind(tree.text, ctx);
    }
    case "bracket": {
      const inner = tree.inner;
      if (inner.type === "construct") return rowKindW(inner.items, false, ctx, frame, visiting, depth);
      if (inner.type === "product") return rowKindW(inner.items, false, ctx, frame, visiting, depth);
      return valueKindW(inner, ctx, frame, visiting, depth);
    }
    case "construct":
      return rowKindW(tree.items, true, ctx, frame, visiting, depth);
    case "product":
      return rowKindW(tree.items, false, ctx, frame, visiting, depth);
    case "struct":
      return NONRECORD_MK;
    case "infix": {
      if (tree.op === "'") {
        const key = staticKey(tree.right);
        if (key === undefined) return UNKNOWN_MK;
        const src = valueKindW(tree.left, ctx, frame, visiting, depth);
        if (key.kind === "pos") return elemValueKind(src, key.at);
        if (key.kind === "one") {
          return shapesKind([{ len: 1, pos: [elemValueKind(src, key.at)] }], undefined);
        }
        if (key.kind === "slice") return sliceKindW(src, key.from, key.to);
        return UNKNOWN_MK;
      }
      const env = frameEnv(ctx, frame);
      if (treeMayAnswerFn(tree.left, env) || treeMayAnswerFn(tree.right, env)) return UNKNOWN_MK;
      const lk = valueKindW(tree.left, ctx, frame, visiting, depth);
      const rk = valueKindW(tree.right, ctx, frame, visiting, depth);
      if (tree.op === "|" || tree.op === "&" || tree.op === ";") return joinMouthKind(lk, rk);
      if (lk.t === "record" || lk.t === "shapes" || rk.t === "record" || rk.t === "shapes") return UNKNOWN_MK;
      return NONRECORD_MK;
    }
    case "apply": {
      const env = frameEnv(ctx, frame);
      if (treeMayAnswerFn(tree, env)) return UNKNOWN_MK;
      const { head, args } = spine(tree);
      const hn = head.type === "bracket" ? head.inner : head;
      if (hn.type !== "name") return UNKNOWN_MK;
      const den = denOfName(hn.text, env);
      if (den === undefined) return UNKNOWN_MK;
      // A target the table already states precisely is
      // answered from the table; specialization is
      // spent only on the imprecise frontier (a target
      // unstated, or stated with unknown elements —
      // push, whose many mixed feeders poison its
      // table entry while a single call site is exact).
      const stated = ctx.results.get(den.target);
      if (stated !== undefined && !kindImprecise(stated)) return stated;
      const capKinds = den.caps.map((c) => valueKindW(c, ctx, EMPTY_KIND_FRAME, visiting, depth));
      const argKinds = args.map((a) => valueKindW(a, ctx, frame, visiting, depth));
      const mouths = landMouths([...den.caps, ...args], [...capKinds, ...argKinds], env);
      return applyKindCore(den.target, mouths, ctx, visiting, depth + 1);
    }
    default:
      return UNKNOWN_MK;
  }
}

/** Whether a stated kind still has unknown elements
 *  worth a specialization's effort. */
function kindImprecise(k: MouthKind): boolean {
  switch (k.t) {
    case "unknown":
    case "bottom":
      return true;
    case "nonrecord":
      return false;
    case "record":
      return kindImprecise(k.elem);
    case "either":
      return kindImprecise(k.vessel);
    case "shapes":
      return k.alts.some((a) => a.pos.some(kindImprecise)) || (k.tail !== undefined && kindImprecise(k.tail));
  }
}

/** The result-table entry for one definition: a
 *  function's body walked with the bindings its
 *  harvested mouths state, a value definition's tree
 *  walked bare, a closure's delay record unstated. */
function resultKindOfDef(
  name: string,
  tree: Tree,
  info: DefInfo,
  mouthValues: readonly (MouthKind | undefined)[],
  ctx: KindCtx,
  frame?: KindFrame,
): MouthKind {
  if (info.kind === "closure") return UNKNOWN_MK;
  if (info.kind === "fn") {
    const fr = frame ?? bindingsFromMouths(name, tree, mouthValues, ctx, 0);
    // The inner fixpoint: a recursive call inside the
    // body reads the current iterate (bottom at
    // first), so the derivation climbs the def's own
    // equation — X = join(answers with self := X) —
    // instead of joining against the standing table,
    // whose initial unknown would absorb every
    // recursive definition forever. The join's depth
    // cap widens over-deep unfoldings to unknown, so
    // the climb reaches a sound fixed point within a
    // few iterations; the cap here is a backstop.
    let x: MouthKind = BOTTOM_MK;
    for (let iter = 0; iter < 12; iter++) {
      const ctx2: KindCtx = { ...ctx, self: new Map([[name, x]]) };
      const y = resultKindOfTree(tree, fr, ctx2, new Set([name]), 0);
      if (kindEq(y, x, new Map())) {
        x = y;
        break;
      }
      x = y;
    }
    return x.t === "bottom" ? UNKNOWN_MK : x;
  }
  if (info.kind === "int" || info.kind === "char" || info.kind === "uint" || info.kind === "addr" || info.kind === "struct") {
    return NONRECORD_MK;
  }
  return valueKindW(tree, ctx, EMPTY_KIND_FRAME, new Set([name]), 0);
}

/** The kind of an apply tree's answer, consulted by
 *  the harvest's vessel walk while a round re-checks
 *  definitions: the previous round's result-table
 *  statement for the call's target. (An earlier
 *  version specialized the call on its feeder kinds
 *  here; per-call-site body walks inside every
 *  re-check made bundle compiles crawl, and the
 *  table statement is what the chains consume —
 *  specialization still runs once per definition in
 *  the table derivation, where tailC's push call
 *  needs it.) Undefined when nothing is stated. */
function applyResultKind(tree: Tree, env: CheckEnv): MouthKind | undefined {
  if (kindResultTable === null) return undefined;
  if (treeMayAnswerFn(tree, env)) return undefined;
  const { head } = spine(tree);
  const hn = head.type === "bracket" ? head.inner : head;
  if (hn.type !== "name") return undefined;
  const den = denOfName(hn.text, env);
  if (den === undefined) return undefined;
  const k = readResultKind(den.target);
  if (k !== undefined && k.t === "bottom") return BOTTOM_MK;
  return k !== undefined && k.t !== "unknown" ? tableRead(k) : undefined;
}

/** Record, for every pattern mouth of the target, the
 *  kinds of the arguments that can land on it — the
 *  landing accounting mirrors the binding law's shift
 *  check below: a certainly-`!_` argument binds
 *  nothing, and a voidable one can pull each later
 *  argument one mouth earlier. */
function recordFeeders(
  name: string,
  target: FnInfo,
  all: readonly Tree[],
  env: CheckEnv,
  capCount: number,
  mayStore: boolean,
): void {
  const harvest = feederHarvest as Map<string, (MouthKind | undefined)[]>;
  let slots = harvest.get(name);
  if (slots === undefined) {
    slots = [];
    harvest.set(name, slots);
  }
  let freshSlots: boolean[] | undefined;
  if (feederFreshHarvest !== null) {
    freshSlots = feederFreshHarvest.get(name);
    if (freshSlots === undefined) {
      freshSlots = [];
      feederFreshHarvest.set(name, freshSlots);
    }
  }
  let cvBefore = 0;
  let vBefore = 0;
  for (let i = 0; i < all.length; i++) {
    const arg = all[i] as Tree;
    const cv = certainlyVoid(arg, env);
    if (!cv) {
      const base = i - cvBefore;
      // A captured argument, and any argument of a call
      // that may not complete, can be stored into a
      // delay record and presented again at a later
      // force — never fresh, however it is spelled.
      // Freshness is only ever read at pattern mouths,
      // so it is only computed for targets that have
      // any (the walk is not free on large bodies).
      const argFresh = i < capCount || mayStore || target.patterns === undefined ? false : feederFresh(arg, env);
      for (let m = Math.max(0, base - vBefore); m <= base; m++) {
        const contrib = feederKind(arg, env, target.patterns?.[m] === undefined);
        const cur = slots[m];
        slots[m] = cur === undefined ? contrib : joinMouthKind(cur, contrib);
        if (freshSlots !== undefined) {
          freshSlots[m] = (freshSlots[m] ?? true) && argFresh;
        }
      }
    }
    if (cv) cvBefore++;
    else if (argMayBeVoid(arg, env)) vBefore++;
  }
}

function checkApplyDen(den: ClosureDen, args: readonly Tree[], env: CheckEnv): Check {
  const target = targetInfo(den, env);
  if (target === undefined) return { reason: "a name outside the compiled slice" };
  const total = den.caps.length + args.length;
  const all = [...den.caps, ...args];
  if (feederHarvest !== null) {
    recordFeeders(den.target, target, all, env, den.caps.length, mayFnApply(den, all, env));
  }
  let voidable = 0;
  for (const t of all) if (argMayBeVoid(t, env)) voidable++;
  // Over-application is refused only when the present
  // count must pass the arity: a `!_` argument binds
  // nothing (the binding law), so a written count
  // above the arity can still land within it.
  if (total > target.arity && total - voidable > target.arity) {
    return { reason: "more arguments than the function takes" };
  }
  const seat = (expr: Tree, at: number): Check | undefined => {
    const c = checkExpr(expr, env);
    if ("reason" in c) return c;
    const want = target.params[at] ?? "int";
    if (want === "closure" && c.kind !== "closure") {
      return { reason: "a number where a function input goes" };
    }
    if (want === "seq" && c.kind !== "seq" && c.kind !== "int" && c.kind !== "char" && c.kind !== "uint") {
      return {
        reason:
          target.patterns !== undefined && c.kind === "struct"
            ? "a structure at a pattern seat (a later piece)"
            : "a function where a sequence goes",
      };
    }
    // A UInt at a number seat is a word at a word seat,
    // as a char is: a parameter carries no birth in this
    // stage, and the body's own operations decide what
    // the word does there.
    if (want === "int" && c.kind !== "int" && c.kind !== "char" && c.kind !== "uint") {
      return {
        reason:
          c.kind === "seq"
            ? "a sequence where a number goes (a later piece)"
            : c.kind === "struct"
              ? "a structure where a number goes (a later piece)"
              : c.kind === "addr"
                ? "an address where a number goes (a later piece)"
                : "a function as an argument (a later piece)",
      };
    }
    // A call that may answer the function itself (the
    // binding law) is not refused here: its answer is
    // a present record — the partial application,
    // materialized by the force machinery — and a
    // record can be bound to any mouth, as any record
    // on a foreign seat is bound (the reading the
    // shift check below takes). What is refused is an
    // argument KNOWN to be a function at a seat whose
    // kind promises a value — the kind checks above,
    // which judge the argument's own kind, not a
    // call's possible answer. (treeMayAnswerFn still
    // governs the two places where a function answer
    // changes what a definition IS: the def-root
    // conversion and the substitution exclusion.)
    return undefined;
  };
  // The seat an argument is judged at is the seat it
  // LANDS on: a certainly-`!_` argument binds nothing
  // (it is not judged at all — no seat ever sees it),
  // and the arguments after it land one seat earlier
  // for each such vacancy before them, on every run.
  // A merely possible `!_` leaves the written seat in
  // place: the argument may land there, and the shift
  // check below guards the other landings.
  const cvBefore: number[] = [];
  {
    let n = 0;
    for (const t of all) {
      cvBefore.push(n);
      if (certainlyVoid(t, env)) n++;
    }
  }
  for (let i = 0; i < all.length; i++) {
    if (certainlyVoid(all[i] as Tree, env)) continue;
    const bad = seat(all[i] as Tree, i - (cvBefore[i] as number));
    if (bad !== undefined) return bad;
  }
  // The binding law compresses: a `!_` argument binds
  // nothing and the present ones shift left over the
  // mouths. A shift is refused only where it would
  // make the callee READ A SCALAR AS A RECORD while
  // its body runs: a pattern seat's projection and a
  // sequence or function seat's operations
  // dereference the value that lands on them, so a
  // scalar landing there — without the wrap its
  // written seat would have given it — would be read
  // as an address. Two conditions must both hold: the
  // scalar actually lands on such a seat, and the
  // shifted call still STANDS (every mouth bound or
  // defaulted), so the body runs with the shifted
  // binding. Where the shifted call does not stand,
  // its answer is the partial application's record
  // and the scalar only ever sits in it as a captured
  // value; a later force binds the captures by the
  // positions they then occupy, under that call's own
  // seat treatment. A certainly-`!_` argument is not
  // a shift at all: it vacates deterministically, so
  // the seat checks above judge every later argument
  // at the seat it lands on, and only a possible `!_`
  // leaves a landing open for this check to guard.
  // The other shifts stand outright: a record landing
  // on a scalar seat is
  // read as its address (a wrong number, never a
  // dereference), a scalar landing on a scalar seat
  // keeps its bits, and a wrapped scalar arrives as
  // a record wherever it lands. Like the seat checks
  // above, the check is live only with the fixpoint's
  // set in the environment.
  if (env.neverVoid !== undefined) {
    const scalar = (k: string): boolean =>
      k === "int" || k === "uint" || k === "char" || k === "addr";
    const kinds: string[] = all.map((t) => {
      const c = checkExpr(t, env);
      return "reason" in c ? "seq" : c.kind;
    });
    // A certainly-`!_` argument is not a possible
    // shift: it vacates its place on every run, so
    // the arguments after it land deterministically
    // one seat earlier per vacancy — the seat checks
    // above already judged them there, and the wrap
    // at emission follows the same landing seat. Only
    // a merely possible `!_` leaves a landing open.
    const certain: boolean[] = all.map((t) => certainlyVoid(t, env));
    const voidable: boolean[] = all.map((t, i) => !certain[i] && argMayBeVoid(t, env));
    const totalBindings = total - certain.filter(Boolean).length;
    for (let i = 0; i < all.length; i++) {
      if (certain[i] || !scalar(kinds[i] as string)) continue;
      // The seat this argument lands on when every
      // merely possible `!_` before it is present (its
      // wrap at emission is placed by this seat).
      const base = i - (cvBefore[i] as number);
      const written = target.params[base] ?? "int";
      if (written === "seq") continue; // wrapped at its landing seat
      let vBefore = 0;
      for (let j = 0; j < i; j++) if (voidable[j]) vBefore++;
      if (vBefore === 0) continue;
      let vAfter = 0;
      for (let j = i + 1; j < all.length; j++) if (voidable[j]) vAfter++;
      for (let s = base - vBefore; s < base; s++) {
        const seatKind = target.params[s] ?? "int";
        if (
          target.patterns?.[s] === undefined &&
          seatKind !== "seq" &&
          seatKind !== "closure"
        ) {
          continue;
        }
        // Landing arg i on seat s drops exactly
        // base - s of the possible-`!_` arguments
        // before it; the ones after it are free, so
        // the binding count of such a subset ranges
        // over [totalBindings - (base - s) - vAfter,
        // totalBindings - (base - s)]. The body runs
        // only if one of those counts completes the
        // call.
        const dropped = base - s;
        const kMax = totalBindings - dropped;
        const kMin = kMax - vAfter;
        let completes = false;
        for (let k = Math.max(0, kMin); k <= Math.min(kMax, target.arity); k++) {
          if (completableAt(target, k)) {
            completes = true;
            break;
          }
        }
        if (completes) {
          return { reason: "a !_ argument could shift across seat kinds (a later piece)" };
        }
      }
    }
  }
  if (total < target.arity) {
    // A call the defaults complete is answered by
    // filling, not by delaying (R107) — eagerly here,
    // where the value stage fills at the nearest
    // evaluation site.
    if (fillsByDefaults(target, total)) return target.result;
    // A `!_` among the captured arguments binds
    // nothing: the record the force builds holds
    // only the present ones, compressed in order
    // (the binding law), so a capture that may be
    // `!_` is no longer refused.
    return { kind: "closure", den: { target: den.target, caps: [...den.caps, ...args] } };
  }
  return target.result;
}

/** The name a tree denotes when it is a bare name
 *  under any number of brackets. */
function bareName(tree: Tree): string | undefined {
  if (tree.type === "name") return tree.text;
  if (tree.type === "bracket") return bareName(tree.inner);
  return undefined;
}

/** A `'` key read statically, as the value stage's
 *  readKey reads it (R21/R26/R79): keys are literals.
 *  A computed key is outside the slice. */
type StaticKey =
  | { readonly kind: "name"; readonly name: string }
  | { readonly kind: "pos"; readonly at: number }
  | { readonly kind: "one"; readonly at: number }
  | { readonly kind: "slice"; readonly from: number; readonly to?: number };

function staticKey(tree: Tree): StaticKey | undefined {
  const intOf = (t: Tree): number | undefined =>
    t.type === "literal" && /^-?\d+$/.test(t.text) ? Number(t.text) : undefined;
  if (tree.type === "name") return { kind: "name", name: tree.text };
  const pos = intOf(tree);
  if (pos !== undefined) return { kind: "pos", at: pos };
  if (tree.type === "marked" && tree.marks.length === 1) {
    const k = intOf(tree.core);
    if (k !== undefined && tree.marks[0] === "_~") return { kind: "slice", from: k };
    if (k !== undefined && tree.marks[0] === "~") return { kind: "one", at: k };
    return undefined;
  }
  if (tree.type === "bracket") {
    const inner = tree.inner;
    const innerPos = intOf(inner);
    if (innerPos !== undefined) return { kind: "one", at: innerPos };
    if (inner.type === "infix" && inner.op === "~") {
      const a = intOf(inner.left);
      const b = intOf(inner.right);
      return a !== undefined && b !== undefined ? { kind: "slice", from: a, to: b } : undefined;
    }
    if (inner.type === "marked") return staticKey(inner);
    return undefined;
  }
  return undefined;
}

/** A dynamic key of `'` (designer, 2026-12-11), as
 *  the reader marked it from the mouth's receiving
 *  form: `dynpos` is a bare mouth's name — a number
 *  is not received by reference, so it is a position;
 *  `dynname` is `k~` over a whole-vessel binding —
 *  the name, received by reference and peeled one
 *  stage, is the field name. */
function dynKey(tree: Tree): { kind: "dynpos" | "dynname"; name: string } | undefined {
  if (
    tree.type === "marked" &&
    tree.marks.length === 1 &&
    (tree.marks[0] === "dynpos" || tree.marks[0] === "dynname") &&
    tree.core.type === "name"
  ) {
    return { kind: tree.marks[0], name: tree.core.text };
  }
  return undefined;
}

/** The one kind every field of a structure answers,
 *  where they agree: a dynamic key can land on any
 *  field, so its answer kind is the fields' common
 *  kind, and fields that disagree are a later piece
 *  (no union kind stands here). */
function commonFieldKind(
  fields: readonly { readonly name: string; readonly kind: CheckOk }[],
): CheckOk | undefined {
  const first = fields[0]?.kind;
  if (first === undefined) return undefined;
  const same = (a: CheckOk, b: CheckOk): boolean => JSON.stringify(a) === JSON.stringify(b);
  return fields.every((f) => same(f.kind, first)) ? first : undefined;
}

/** A get (`'`): the target is read as a sequence — a
 *  scalar is a sequence of length 1 — and the key is
 *  a literal. A position answers the element, the
 *  one-position key (R79) and a slice answer a
 *  sequence (a slice of one element answers the
 *  element itself in the value stage; here it stays a
 *  sequence of one, the same record either way when
 *  it is read on as a sequence). */
function checkGet(tree: Extract<Tree, { type: "infix" }>, env: CheckEnv): Check {
  if (tree.right.type === "unit") return { kind: "int" }; // the key _ is always !_ (R26)
  const dyn = dynKey(tree.right);
  if (dyn !== undefined) {
    const c = checkExpr(tree.left, env);
    if ("reason" in c) return c;
    if (c.kind === "closure") return { reason: "a get on a function (a later piece)" };
    if (dyn.kind === "dynname") {
      // The name is matched at run time against the
      // fields the checker knows: a structure's record
      // carries no names, so a target whose fields are
      // not statically known cannot be opened by a
      // dynamic name here (a structure at a pattern
      // seat is already refused at its call sites).
      if (c.kind === "struct") {
        const kind = commonFieldKind(c.fields);
        return kind ?? { reason: "a dynamic name get over fields of different kinds (a later piece)" };
      }
      if (c.kind === "int" || c.kind === "char" || c.kind === "uint" || c.kind === "addr") {
        return { kind: "int" }; // no fields there: !_
      }
      return { reason: "a dynamic name get on a target whose fields are not statically known (a later piece)" };
    }
    // dynpos: the bare mouth's number is the position.
    if (c.kind === "addr") {
      return { reason: "a dynamic position get on an address (a later piece)" };
    }
    if (c.kind === "struct") {
      const kind = commonFieldKind(c.fields);
      return kind ?? { reason: "a dynamic position get over fields of different kinds (a later piece)" };
    }
    if (c.kind === "int") return { kind: "int" };
    if (c.kind === "uint") return { kind: "uint" };
    if (c.kind === "char") return { kind: "char" };
    return c.elem ?? { kind: "int" };
  }
  const key = staticKey(tree.right);
  if (key === undefined) return { reason: "a computed key of ' (a later piece)" };
  const c = checkExpr(tree.left, env);
  if ("reason" in c) return c;
  if (c.kind === "closure") return { reason: "a get on a function (a later piece)" };
  if (c.kind === "addr") {
    // An address (R26/R62): a name key is !_ — an
    // address has no fields and no end. A position
    // key reads the word beyond (the module's memory
    // is the machine, so the content is an Int here);
    // a `k~` key is the address itself, shifted by k
    // words of its born width; a one-position or
    // bounded key is the row of the places there.
    if (key.kind === "name") return { kind: "int" };
    if (key.kind === "pos") return { kind: "int" }; // a negative position is !_; a word reads as an Int
    if (key.kind === "one") {
      return key.at < 0
        ? { kind: "int" }
        : { kind: "seq", elem: { kind: "addr", width: c.width } };
    }
    if (key.from < 0 || (key.to !== undefined && key.to < 0)) return { kind: "int" };
    return key.to === undefined
      ? { kind: "addr", width: c.width }
      : { kind: "seq", elem: { kind: "addr", width: c.width } };
  }
  if (c.kind === "struct") {
    if (key.kind === "name") {
      const f = c.fields.find((x) => x.name === key.name);
      return f !== undefined ? f.kind : { kind: "int" }; // no such field: !_
    }
    if (key.kind === "pos") {
      const i = key.at < 0 ? c.fields.length + key.at : key.at;
      const f = i >= 0 && i < c.fields.length ? c.fields[i] : undefined;
      return f !== undefined ? f.kind : { kind: "int" };
    }
    if (key.kind === "one") {
      const i = key.at < 0 ? c.fields.length + key.at : key.at;
      const f = i >= 0 && i < c.fields.length ? c.fields[i] : undefined;
      // A structure's one-position slice keeps its field (§3.7).
      return f !== undefined ? { kind: "struct", fields: [f] } : { kind: "int" };
    }
    // A slice of a structure keeps the fields it
    // walks, in the walk's order.
    const idx = sliceIndicesOf(c.fields.length, key.from, key.to);
    if (idx.length === 0) return { kind: "int" };
    return { kind: "struct", fields: idx.map((i) => c.fields[i] as { name: string; kind: CheckOk }) };
  }
  if (key.kind === "name") return { kind: "int" }; // no such field on a sequence or a number: !_
  if (c.kind === "int") return { kind: "int" }; // a scalar reads as a sequence of length 1
  if (c.kind === "uint") return { kind: "uint" }; // a UInt scalar likewise, keeping its birth
  if (c.kind === "char") {
    // A char reads as a List of length 1 (§2): a get
    // that lands on its one position answers the char
    // itself; any other answers !_.
    if (key.kind === "pos" || key.kind === "one") {
      return key.at === 0 || key.at === -1 ? { kind: "char" } : { kind: "int" };
    }
    return sliceIndicesOf(1, key.from, key.to).length > 0 ? { kind: "char" } : { kind: "int" };
  }
  if (key.kind === "pos") return c.elem ?? { kind: "int" };
  return { kind: "seq", ...(c.elem !== undefined ? { elem: c.elem } : {}) };
}

/** An infix with an address on a side, read as the
 *  value stage reads it (placeArithmetic): addresses
 *  add, subtract, take remainders and bit-combine
 *  into addresses of the left's width; an exact
 *  division of two addresses is a number; an address
 *  times or shifted by a number stays an address.
 *  The rest — two addresses multiplied, an address
 *  and a number mixed — answer `!_` there with a
 *  notice, and `!_` here. Comparisons of two
 *  addresses are unsigned. */
function checkAddrInfix(op: string, l: CheckOk, r: CheckOk): Check {
  if (
    l.kind === "seq" || l.kind === "struct" || l.kind === "closure" ||
    r.kind === "seq" || r.kind === "struct" || r.kind === "closure"
  ) {
    return { reason: "an address combined with a value that is not a number (a later piece)" };
  }
  if (LOGIC.has(op)) return { reason: "a logic operator over an address (a later piece)" };
  const la = l.kind === "addr" ? l : undefined;
  const ra = r.kind === "addr" ? r : undefined;
  if (COMPARE.has(op)) {
    return la !== undefined && ra !== undefined
      ? { kind: "int" }
      : { reason: "an address compared with a number (a later piece)" };
  }
  if (la !== undefined && ra !== undefined) {
    if (op === "/") return { kind: "int" }; // an exact quotient is a number
    if (op === "+" || op === "-" || op === "%" || op === "&&" || op === "||" || op === ";;") {
      return { kind: "addr", width: la.width };
    }
    return { kind: "int" }; // *, ^, <<, >> over two addresses: !_ there, !_ here
  }
  if (la !== undefined) {
    // An address first, a number behind it: only *
    // and << stay addresses; the rest is the mix.
    if (op === "*" || op === "<<") return { kind: "addr", width: la.width };
    return { kind: "int" };
  }
  // A number first: the mix, whatever the operator.
  return { kind: "int" };
}

/** A `#` write: the target must be a place (a
 *  function address is a level mismatch), the value
 *  one word. `#` is a single write — it does not loop
 *  over a row or a string; moving many words is the
 *  program's loop, by recursion or map, one `#` per
 *  word (designer correction, 2026-12-16). A
 *  successful write answers the destination address
 *  — the user's ruling (2026-12-01, 案1); a write
 *  that does not happen answers `!_`. */
function checkOutput(tree: Extract<Tree, { type: "infix" }>, env: CheckEnv): Check {
  const l = checkExpr(tree.left, env);
  if ("reason" in l) return l;
  if (l.kind === "closure") return { reason: "writing to a function address (a level mismatch)" };
  if (l.kind !== "addr") return { reason: "writing to a value that is not a place" };
  const r = checkExpr(tree.right, env);
  if ("reason" in r) return r;
  if (r.kind === "int" || r.kind === "uint" || r.kind === "addr" || r.kind === "char") return { kind: "addr", width: l.width };
  if (r.kind === "seq") {
    return { reason: "writing a row with #: # is a single write and does not loop over a row — loop by recursion or map, one # per word" };
  }
  return { reason: "writing a value that is not one word (a later piece)" };
}

/** The positions a slice key walks, as the value
 *  stage's sliceIndices computes them (statically,
 *  for a known length). */
function sliceIndicesOf(length: number, from: number, to: number | undefined): number[] {
  const norm = (p: number): number => (p < 0 ? length + p : p);
  const start = norm(from);
  if (start < 0 || start >= length) return [];
  const end = to === undefined ? length - 1 : norm(to);
  const step = end >= start ? 1 : -1;
  const indices: number[] = [];
  for (let i = start; i >= 0 && i < length; i += step) {
    indices.push(i);
    if (i === end) break;
  }
  return indices;
}

/** The slice's check of a tree: the kind it compiles
 *  to, or the reason it does not compile. */
/** The kind of a row of values: a sequence whose
 *  element kind is what the elements share. In a bare
 *  row (splice), a sequence element -- bracketed or
 *  not, adjacent vessels concatenate (2026-12-25
 *  ruling) -- contributes its own elements to the row, so its
 *  element kind is what counts; in a vessel or a
 *  product every element counts as itself. An open
 *  sequence flowing in leaves the element kind open. */
function checkRow(items: readonly Tree[], env: CheckEnv, splice: boolean): Check {
  let elem: CheckOk | undefined;
  let mixed = false;
  for (const item of items) {
    const c = checkExpr(item, env);
    if ("reason" in c) return c;
    const contrib = splice && c.kind === "seq" ? c.elem : c;
    if (contrib === undefined) {
      mixed = true;
      continue;
    }
    if (elem === undefined && !mixed) elem = contrib;
    else if (JSON.stringify(elem) !== JSON.stringify(contrib)) mixed = true;
  }
  return { kind: "seq", ...(elem !== undefined && !mixed ? { elem } : {}) };
}

function checkExpr(tree: Tree, env: CheckEnv): Check {
  const memo = checkMemo;
  if (memo === null) return checkExprWalk(tree, env);
  const hit = memo.get(tree);
  if (hit !== undefined) return hit;
  const c = checkExprWalk(tree, env);
  memo.set(tree, c);
  return c;
}

function checkExprWalk(tree: Tree, env: CheckEnv): Check {
  switch (tree.type) {
    case "literal": {
      if (/^-?[0-9]+$/.test(tree.text)) {
        const v = BigInt(tree.text);
        return v < I64_MIN || v > I64_MAX
          ? { reason: "an Int literal outside the i64 range" }
          : { kind: "int" };
      }
      // A `0u` literal is a Char written by code point;
      // the signed spelling is an Int, as -\a is.
      if (/^-?0u[0-9A-Fa-f]+$/.test(tree.text)) {
        const cc = charCodeOfLiteral(tree.text);
        if (cc === undefined) return { reason: "a 0u literal whose code point no char can stand for" };
        return cc.signed ? { kind: "int" } : { kind: "char" };
      }
      // A `0r` / `0b` literal is a UInt: a bit-word, on
      // the integer unit — never the FPU.
      if (uintOfLiteral(tree.text) !== undefined) return { kind: "uint" };
      const addr = addrOfLiteral(tree.text);
      if (addr !== undefined) return { kind: "addr", width: addr.width };
      // A signed address spelling reads as a negated
      // address in the value stage: !_ there, !_ here.
      if (tree.text.startsWith("-") && addrOfLiteral(tree.text.slice(1)) !== undefined) {
        return { kind: "int" };
      }
      // A char literal: its value is its code point,
      // its kind stays Char — the operations decide
      // what a char may do (types.ts says the same).
      if (tree.text.startsWith("\\")) {
        return tree.text.slice(1).codePointAt(0) === undefined
          ? { reason: "an empty char literal" }
          : { kind: "char" };
      }
      // A string literal is a List of chars (§2): a
      // sequence record whose elements are chars.
      if (tree.text.startsWith("`")) return { kind: "seq", elem: { kind: "char" } };
      return { reason: "not an Int literal" };
    }
    case "void":
      // The literal `!_`: a void pair, of the integer
      // family like a produced `!_` (a division by
      // zero checks as an Int).
      return { kind: "int" };
    case "name": {
      const pk = env.params.get(tree.text);
      if (pk !== undefined) {
        return pk === "closure" ? { kind: "closure" } : pk === "seq" ? { kind: "seq" } : { kind: "int" };
      }
      const info = env.infos.get(tree.text);
      if (info === undefined) return { reason: "a name outside the compiled slice" };
      if (info.kind === "int") return { kind: "int" };
      if (info.kind === "uint") return { kind: "uint" };
      if (info.kind === "char") return { kind: "char" };
      if (info.kind === "addr") return { kind: "addr", width: info.width };
      if (info.kind === "seq") {
        return { kind: "seq", ...(info.elem !== undefined ? { elem: info.elem } : {}) };
      }
      if (info.kind === "struct") return { kind: "struct", fields: info.fields };
      if (info.kind === "fn") return { kind: "closure", den: { target: tree.text, caps: [] } };
      return info.den !== undefined ? { kind: "closure", den: info.den } : { kind: "closure" };
    }
    case "bracket":
      // A bracket around a row is a vessel: the row
      // inside keeps its elements whole (no splicing).
      return tree.inner.type === "construct"
        ? checkRow(tree.inner.items, env, false)
        : checkExpr(tree.inner, env);
    case "lambda": {
      const name = env.anon.get(treeKey(tree));
      return name !== undefined && env.infos.has(name)
        ? { kind: "closure", den: { target: name, caps: [] } }
        : { reason: "an anonymous function outside the compiled slice" };
    }
    case "compose": {
      const name = env.syn.get(treeKey(tree));
      return name !== undefined && env.infos.has(name)
        ? { kind: "closure", den: { target: name, caps: [] } }
        : { reason: "a composition outside the compiled slice" };
    }
    case "construct":
      // A bare row: an element that is itself a
      // sequence flows into the row (the value stage
      // splices it), unless it is written bracketed.
      return checkRow(tree.items, env, true);
    case "product":
      return checkRow(tree.items, env, false);
    case "struct": {
      if (tree.spread !== undefined) return { reason: "struct-join-both-spread struct join (a later piece)" };
      // A structure: its fields, in written order, each
      // with the kind its value compiles to. A field
      // whose value is certainly !_ is not in the
      // structure (the value stage drops it — ruling,
      // 2026-12-06), so it leaves the shape here too;
      // a field that may be !_ settles the shape at
      // runtime, and a compiled shape is static, so the
      // construction is outside the slice, by name. A
      // structure whose fields all drop answers !_ —
      // it checks as the scalar a certainly-!_ value
      // checks as, and its emission is the !_ pair.
      // Sibling field references and duplicate field
      // names wait, by name: the value stage evaluates
      // fields in dependency order in a scope where the
      // fields shadow outer names (R133), and a
      // duplicate name's last definition fills every
      // seat of that name. Checking field values in the
      // outer environment would read the outer name
      // where the field shadows it, and keeping both
      // duplicate seats at their own values would
      // answer the first where the value stage answers
      // the last — present wrong answers, so the
      // construction is outside the slice until the
      // field scope is built here (the mini and
      // llvm.sn admissions refuse the same shapes).
      const fieldNames = tree.fields.map((f) => f.name);
      if (new Set(fieldNames).size !== fieldNames.length) {
        return { reason: "a structure with duplicate field names (a later piece)" };
      }
      if (tree.fields.some((f) => fieldNames.some((n) => treeMentions(f.value, n)))) {
        return { reason: "a structure field reading a sibling field (a later piece)" };
      }
      const fields: { name: string; kind: CheckOk }[] = [];
      for (const f of tree.fields) {
        const presence = fieldPresence(f.value, env);
        if (presence === "drops") continue;
        const c = checkExpr(f.value, env);
        if ("reason" in c) return c;
        if (presence === "open") return { reason: "a structure field that may be !_ (a later piece)" };
        fields.push({ name: f.name, kind: c });
      }
      if (fields.length === 0) return { kind: "int" };
      return { kind: "struct", fields };
    }
    case "marked": {
      const head = tree.marks[0];
      if (tree.marks.length === 1 && head === "-") {
        const c = checkExpr(tree.core, env);
        if ("reason" in c) return c;
        if (c.kind === "addr") return { kind: "int" }; // no arrow out of an address: !_
        if (c.kind === "char") return { kind: "int" }; // a negated char is a number
        return c.kind === "int" || c.kind === "uint" ? c : { reason: "negating a function (a later piece)" };
      }
      if (tree.marks.length === 1 && head === "!!") {
        const c = checkExpr(tree.core, env);
        if ("reason" in c) return c;
        if (c.kind === "char") return { kind: "int" }; // a char's bits, as a number
        return c.kind === "int" || c.kind === "addr" || c.kind === "uint"
          ? c
          : { reason: "bit-not of a value that is not a word (a later piece)" };
      }
      if (head === "$" || head === "@") {
        const den = markedDen(tree.marks, tree.core, env);
        if (!("reason" in den)) return { kind: "closure", den };
        // A function input under the marks: `$f` is the
        // address itself, `@f` the function it holds —
        // both are the delay, read back dynamically.
        const name = bareName(tree.core);
        if (name !== undefined && env.params.get(name) === "closure") {
          return { kind: "closure" };
        }
        return den;
      }
      return { reason: "a marked form outside the slice" };
    }
    case "infix": {
      if (tree.op === "'") return checkGet(tree, env);
      if (tree.op === "#") return checkOutput(tree, env);
      const lc = checkExpr(tree.left, env);
      if ("reason" in lc) return lc;
      const rc = checkExpr(tree.right, env);
      if ("reason" in rc) return rc;
      if (lc.kind === "addr" || rc.kind === "addr") {
        if (
          !BINOP.has(tree.op) && !COMPARE.has(tree.op) && !LOGIC.has(tree.op) &&
          !ADDR_EXTRA.has(tree.op)
        ) {
          return { reason: `the operator ${tree.op} is outside the slice` };
        }
        if (
          COMPARE.has(tree.op) &&
          tree.left.type === "infix" &&
          ORDERING.has(tree.left.op)
        ) {
          return { reason: "a comparison chain over an address (a later piece)" };
        }
        return checkAddrInfix(tree.op, lc, rc);
      }
      if (!BINOP.has(tree.op) && !COMPARE.has(tree.op) && !LOGIC.has(tree.op)) {
        return { reason: `the operator ${tree.op} is outside the slice` };
      }
      // == and !== are the data-equality family: where
      // both operands are Int-kind words that may in
      // fact hold a record (an either/unknown result),
      // the answer needs a deep data comparison this
      // stage does not emit — comparing the words
      // would read two equal records at different
      // addresses as unequal, silently. Refused by
      // name; one proved-scalar side is discriminated
      // at emission instead (emitInfix).
      if (
        (tree.op === "==" || tree.op === "!==") &&
        mayEitherOperand(tree.left, lc, env) &&
        mayEitherOperand(tree.right, rc, env) &&
        !(tree.left.type === "name" && tree.right.type === "name" && tree.left.text === tree.right.text)
      ) {
        return { reason: "data equality over two values that may be sequences (a later piece)" };
      }
      for (const c of [lc, rc]) {
        if (c.kind === "seq") return { reason: "a sequence as an operand (a later piece)" };
        if (c.kind === "struct") return { reason: "a structure as an operand (a later piece)" };
        if (c.kind !== "int" && c.kind !== "char" && c.kind !== "uint") return { reason: "a function as an operand (a later piece)" };
      }
      if (
        COMPARE.has(tree.op) &&
        tree.left.type === "infix" &&
        ORDERING.has(tree.left.op)
      ) {
        // A three-term chain over a UInt: the value
        // stage's chain case is Int-only, so the chain
        // stays outside the slice rather than compile
        // to the signed reading.
        const ac = checkExpr(tree.left.left, env);
        const bc = checkExpr(tree.left.right, env);
        if (
          (!("reason" in ac) && ac.kind === "uint") ||
          (!("reason" in bc) && bc.kind === "uint") ||
          rc.kind === "uint"
        ) {
          return { reason: "a comparison chain over a UInt (a later piece)" };
        }
      }
      // The value stage's own determination: shifting
      // one char by a number (+ or -) gives a char;
      // every other combination gives a number.
      if (
        (tree.op === "+" || tree.op === "-") &&
        (lc.kind === "char") !== (rc.kind === "char")
      ) {
        return { kind: "char" };
      }
      // A UInt on either side keeps the word birth
      // through the operation — arithmetic and bit
      // operations answer a UInt, and a comparison's
      // witness is read as one too.
      if (lc.kind === "uint" || rc.kind === "uint") return { kind: "uint" };
      return { kind: "int" };
    }
    case "apply": {
      const { head, args: rawArgs } = spine(tree);
      if (isFoldHead(head)) {
        if (rawArgs.length !== 1) return { reason: "a fold over a row of arguments (a later piece)" };
        const c = checkExpr(rawArgs[0] as Tree, env);
        if ("reason" in c) return c;
        if (c.kind === "closure") return { reason: "a fold over a function (a later piece)" };
        if (c.kind === "char") return c; // over a char, a fold answers the char itself
        if (c.kind === "uint") return c; // over a UInt, a fold answers the UInt itself
        if (c.kind === "addr") return c; // over a scalar, a fold answers the scalar itself
        if (c.kind === "seq" && c.elem?.kind === "addr") {
          return { reason: "a fold over addresses (a later piece)" };
        }
        if (c.kind === "seq" && c.elem?.kind === "uint") return { kind: "uint" };
        return { kind: "int" }; // over a scalar, a fold answers the scalar itself
      }
      if (head.type === "name") {
        if (env.params.has(head.text)) {
          return { reason: "applying a parameter, a function input (a later piece)" };
        }
        const info = env.infos.get(head.text);
        if (info === undefined) return { reason: "a name outside the compiled slice" };
        if (info.kind === "int" || info.kind === "uint" || info.kind === "char" || info.kind === "seq" || info.kind === "struct" || info.kind === "addr") return { reason: "applying a value" };
        const den = info.kind === "fn" ? { target: head.text, caps: [] } : info.den;
        if (den === undefined) {
          return { reason: "applying a closure whose target is not static (a later piece)" };
        }
        return checkApplyDen(den, spreadArgs(den, rawArgs, env), env);
      }
      if (head.type === "marked" && (head.marks[0] === "@" || head.marks[0] === "$")) {
        const args = expandArgs(rawArgs);
        const den = markedDen(head.marks, head.core, env);
        if (!("reason" in den)) return checkApplyDen(den, spreadArgs(den, rawArgs, env), env);
        // Forcing a function input: the record is read
        // back and the added arguments go behind the
        // captured ones. Its result is taken as an Int
        // (the operations at the use site are the
        // contract).
        const name = bareName(head.core);
        if (name !== undefined && env.params.get(name) === "closure") {
          for (const arg of args) {
            const c = checkExpr(arg, env);
            if ("reason" in c) return c;
          }
          return { kind: "int" };
        }
        // Forcing a delay read from somewhere else —
        // a gotten field, say: its value is a record,
        // read back the same way.
        const coreCheck = checkExpr(head.core, env);
        if (!("reason" in coreCheck) && coreCheck.kind === "closure") {
          for (const arg of args) {
            const c = checkExpr(arg, env);
            if ("reason" in c) return c;
          }
          return { kind: "int" };
        }
        return den;
      }
      if (head.type === "bracket" || head.type === "compose" || head.type === "lambda") {
        const inner = checkExpr(head, env);
        if ("reason" in inner) return inner;
        if (inner.kind === "closure" && inner.den !== undefined) {
          return checkApplyDen(inner.den, spreadArgs(inner.den, rawArgs, env), env);
        }
        return { reason: "applying a form that is not a static function (a later piece)" };
      }
      return { reason: "an inline function applied (a later piece)" };
    }
    default:
      return { reason: "a form outside the slice" };
  }
}

/** A definition's own shape: its parameter names when it
 *  is a plain lambda (no pattern seat, no parameter
 *  block), or undefined for a value definition; and the
 *  reason it can never be in the slice, if any. */
function defShape(tree: Tree): {
  params: readonly string[] | undefined;
  pattern?: readonly PatternElem[];
  rows?: readonly ParamRow[];
  seats?: readonly ParamRow[];
  reason?: string;
} {
  if (tree.type !== "lambda") return { params: undefined };
  if (tree.pattern !== undefined) return { params: undefined, pattern: tree.pattern };
  if (tree.rows !== undefined) return { params: undefined, rows: tree.rows };
  if (tree.seats !== undefined) return { params: undefined, seats: tree.seats };
  return { params: tree.params };
}

/** A lambda's mouths as one seat list: a lone bracket
 *  is one bracket seat; a parameter block's rows and a
 *  mixed header's seats already are seat lists; plain
 *  names are name seats. Undefined when the shape is
 *  not a function's. */
function seatListOf(shape: {
  params: readonly string[] | undefined;
  pattern?: readonly PatternElem[];
  rows?: readonly ParamRow[];
  seats?: readonly ParamRow[];
}): readonly ParamRow[] | undefined {
  if (shape.pattern !== undefined) return [{ type: "bracket", elems: shape.pattern }];
  if (shape.rows !== undefined) return shape.rows;
  if (shape.seats !== undefined) return shape.seats;
  if (shape.params !== undefined) return shape.params.map((name) => ({ type: "name", name }) as ParamRow);
  return undefined;
}

/** The names one seat binds, in order. */
function seatNames(seat: ParamRow): string[] {
  if (seat.type === "name") return [seat.name];
  const names = new Set<string>();
  patternNames(seat.elems, names);
  return [...names];
}

/** The names a pattern binds to the rest of a
 *  sequence, at any depth. */
function collectSpreads(elems: readonly PatternElem[], out: Set<string>): void {
  for (const el of elems) {
    const e = el as { type?: string; name?: string; elems?: PatternElem[] };
    if (e.type === "spread" && e.name !== undefined) out.add(e.name);
    if (e.elems !== undefined) collectSpreads(e.elems, out);
  }
}

/** One function's emission state. Every expression
 *  leaves a pair (i64 value, i32 present) on the stack;
 *  compound forms spill operands into temp pairs.
 *  Locals are allocated in order after the parameters. */
interface FnEmit {
  readonly out: number[];
  readonly locals: ("i64" | "i32" | "f64")[];
  readonly params: ReadonlyMap<string, number>;
  readonly paramKinds: ReadonlyMap<string, ParamKind>;
  readonly index: ReadonlyMap<string, number>;
  /** The raw twin's function index per name. Every
   *  definition is emitted twice: a wrapper (at
   *  `index`), which owns the definition boundary —
   *  the call-depth bookkeeping and the snapshot —
   *  and a raw twin (at `rawIndex`), which holds the
   *  body itself. A call in tail position replaces
   *  the current raw frame with the callee's raw twin
   *  (return_call), so a chain of tail calls runs in
   *  constant stack under the one outermost wrapper. */
  readonly rawIndex: ReadonlyMap<string, number>;
  /** The shared-value cell of a definition that is
   *  computed once and then read back: the byte
   *  address of its (value, present, done) triple of
   *  i64 words, for the names that have one. A tail
   *  call enters such a definition through its
   *  wrapper, not its raw twin — the wrapper is
   *  where the shared value lives. */
  readonly memoCells: ReadonlyMap<string, number>;
  /** Definitions a reference substitutes: the body
   *  tree the reference emits inline, with the free
   *  names of its full expansion (a reference whose
   *  frame binds one of those names as a parameter
   *  goes through the cell instead — the inline body
   *  would capture the parameter). Only small,
   *  scalar, acyclic shared definitions stand here;
   *  the definition's own wrapper and cell stand
   *  regardless. */
  readonly subst: ReadonlyMap<string, { readonly tree: Tree; readonly refs: ReadonlySet<string> }>;
  /** Definitions proven to answer a present value on
   *  every path (a greatest fixpoint over the settled
   *  table, treeMayVoid reading every branch arm as a
   *  possible `!_` answer since branch-void-no-
   *  fallthrough). A branch arm whose value calls one
   *  answers present, so that call may be emitted as
   *  a tail call without changing what the block
   *  answers. */
  readonly neverVoid: ReadonlySet<string>;
  /** The binding law's neverVoid set: the same
   *  fixpoint under the binding discipline's
   *  parameter reading (see compileProgram). The
   *  check environment of emission carries this one,
   *  so the law's judgments at emit time are the
   *  ones the second classification pass made. */
  readonly lawNeverVoid: ReadonlySet<string>;
  readonly infos: ReadonlyMap<string, DefInfo>;
  readonly anon: ReadonlyMap<string, string>;
  readonly syn: ReadonlyMap<string, string>;
  /** Byte offset of the dynamic-force argument
   *  scratch, at the top of the memory arena; the
   *  dispatch's chosen values sit in a second block
   *  right above it. */
  readonly scratch: number;
  readonly scratch2: number;
  /** The arities a dynamic force may dispatch to. */
  readonly aritiesPresent: readonly number[];
  /** A pattern seat's bound names, projected by the
   *  prologue into pair locals of their own (a missing
   *  element binds `!_`, so their flags are real). */
  readonly patternLocals: Map<string, { v: number; f: number }>;
  /** Flag locals of a defaulted function's
   *  parameters, by name: its WASM arguments are
   *  (value, flag) pairs, so a parameter's flag is a
   *  real local, not the usual constant 1. */
  readonly paramFlags: ReadonlyMap<string, number>;
  /** How many WASM parameters the function really
   *  has (twice the mouths for a defaulted function);
   *  locals are numbered after them. */
  readonly paramCount: number;
  /** Function indices, by arity, of the defaulted
   *  functions a dynamic force may dispatch to: they
   *  take (value, flag) pairs. */
  readonly defaultedIndices: ReadonlyMap<number, readonly number[]>;
  /** The (value, flag)-pair type index, by arity. */
  readonly pairTypes: ReadonlyMap<number, number>;
  /** The definition whose body this emission belongs
   *  to (the wrapper and the raw twin of a definition
   *  both carry its name). The recursion copy rule's
   *  site certification compares it with a call's
   *  target: only a call emitted from the target's own
   *  body can be a self-call. */
  readonly defName: string;
  /** The recursion copy rule's workspace mouths, by
   *  definition name: mouth index -> the spread
   *  binding's name. A definition standing here has
   *  its pattern prologue bind the incoming record
   *  itself at those mouths; the one deep copy is
   *  paid in its wrapper (and at tail call sites from
   *  other definitions). See recWorkspaceOf. */
  readonly recWorkspace: ReadonlyMap<string, ReadonlyMap<number, string>>;
  /** The recursion shallow condition's private
   *  bindings, by definition name and workspace
   *  mouth: the names of the definition's OTHER
   *  whole-vessel spread bindings (each bound exactly
   *  once in the signature). A self-call argument
   *  built from these alone is a birth private to
   *  the recursion (see privTree). */
  readonly recPrivates: ReadonlyMap<string, ReadonlyMap<number, ReadonlySet<string>>>;
  /** The answer-provenance fixpoint (see
   *  answerProvOf): per definition, the mouths its
   *  answer may be derived from, and whether the
   *  answer is confined to fresh / scalar / derived
   *  values. Read by the lineage walk. */
  readonly deriv: ReadonlyMap<string, { readonly mouths: ReadonlySet<number>; readonly ok: boolean }>;
  /** Every tree node of the enclosing definition's
   *  own tree, by identity. A self-call site is
   *  certified only when its argument trees are nodes
   *  of the definition itself — a substituted body
   *  inlined into this frame speaks for its own
   *  definition, not for this one. Empty unless the
   *  enclosing definition has a workspace mouth. */
  readonly selfNodes: ReadonlySet<object>;
  /** Pure one-mouth pattern projections (headC/tailC
   *  shape): a repeated call on the same name inside
   *  one expression, read only through a get, is
   *  computed once (projection CSE). The shared
   *  vessel never escapes as a value, so identity
   *  cannot observe the sharing. */
  readonly projFns: ReadonlySet<string>;
  /** CSE cache for the scope being emitted: pure
   *  projection vessels and name gets, by key.
   *  Cleared at each top-level emit; a branch row's
   *  condition and arm share one scope, and entries
   *  made inside a conditional arm do not leak out
   *  (the & and | cases restore the outer cache). */
  cse: Map<string, { v: number; f: number }>;
  cseDepth: number;
  /** Keys occurring at least twice in the top-level
   *  expression being emitted — caching a single
   *  occurrence only adds a spill. */
  cseWanted: ReadonlySet<string>;
  /** Projection keys with exactly one bare (value)
   *  occurrence beside at least one get occurrence:
   *  the bare occurrence may load the vessel the get
   *  computed, because only one copy ever escapes as
   *  a value, so identity cannot observe the sharing.
   *  Two bare occurrences never share. */
  cseBareWanted: ReadonlySet<string>;
  /** Heap-list lockstep (core0.2): the helper
   *  function indices (alloc/mark/release/pin, after
   *  the raw twins), the heap's first byte (for pin
   *  validity), and the release analysis: per-target
   *  rel (1 scalar-result, mark before arguments;
   *  2 old-record-result, mark after arguments),
   *  may-allocate, getter eligibility, def shapes
   *  and this frame's bound-name shapes. */
  readonly heapAlloc: number;
  readonly heapMark: number;
  readonly heapRelease: number;
  readonly heapPin: number;
  readonly heapStart: number;
  readonly heapRel: ReadonlyMap<string, 1 | 2 | 3>;
  readonly heapMayAlloc: ReadonlySet<string>;
  readonly heapGetter: ReadonlySet<string>;
  readonly heapGetterPin: ReadonlySet<string>;
  readonly heapShapes: ReadonlyMap<string, number>;
  readonly heapMemo: ReadonlySet<string>;
  readonly boundShapes: ReadonlyMap<string, number>;
}

function checkEnvOf(e: FnEmit): CheckEnv {
  return { params: e.paramKinds, infos: e.infos, anon: e.anon, syn: e.syn, neverVoid: e.lawNeverVoid };
}

function allocLocal(e: FnEmit, type: "i64" | "i32" | "f64"): number {
  e.locals.push(type);
  return e.paramCount + e.locals.length - 1;
}

function freshTemp(e: FnEmit): { v: number; f: number } {
  return { v: allocLocal(e, "i64"), f: allocLocal(e, "i32") };
}

function spill(e: FnEmit, t: { v: number; f: number }): void {
  e.out.push(0x21, ...uleb(t.f), 0x21, ...uleb(t.v)); // local.set flag, then value
}

function load(e: FnEmit, t: { v: number; f: number }): void {
  e.out.push(0x20, ...uleb(t.v), 0x20, ...uleb(t.f)); // local.get value, then flag
}

function setPair(e: FnEmit, t: { v: number; f: number }, value: number[], present: number[]): void {
  e.out.push(...value, 0x21, ...uleb(t.v), ...present, 0x21, ...uleb(t.f));
}

function voidPair(e: FnEmit, t: { v: number; f: number }): void {
  setPair(e, t, [0x42, 0x00], [0x41, 0x00]); // (0, 0)
}

/** The heap list (core0.2 lockstep with llvm.ts and
 *  codegen.sn's mini convention): every heap record
 *  is a node of a bidirectional list, a 24-byte
 *  header [prev, next, slots|pin<<62] before the
 *  record base, over the bump pointer $heap (global
 *  0), with $heapTail (4) the last node and
 *  $heapFree (5) the base of 64 exact-size free-list
 *  buckets (slots&63, head checked exact); the sink
 *  slot at $heapFree-8 absorbs null-link stores.
 *  Four helper functions stand after the raw twins:
 *  alloc(bytes)->base, mark()->tail,
 *  release(mark), pin(value) — the deep pin a memo
 *  store takes of a sequence-shaped value (shape-
 *  driven pinning for the other shapes is emitted
 *  at the store, emitPinValue). Release walks from
 *  the tail back to the mark: pinned nodes survive
 *  and relink, freed nodes in the contiguous bump-
 *  top segment reset the bump pointer, freed holes
 *  below a survivor go to the free list — never
 *  both. The bodies are assembled here once; the
 *  algorithm is llvm.ts's genAlloc/genHeapRelease
 *  and the mini helpers', byte for byte in spirit. */
function heapHelperBodies(heapStart: number): { alloc: number[]; mark: number[]; release: number[]; pin: number[] } {
  const PIN = 1n << 62n;
  const MASK = PIN - 1n;
  class A {
    b: number[] = [];
    op(...xs: number[]): this { this.b.push(...xs); return this; }
    lg(i: number): this { return this.op(0x20, ...uleb(i)); }
    ls(i: number): this { return this.op(0x21, ...uleb(i)); }
    lt(i: number): this { return this.op(0x22, ...uleb(i)); }
    gg(i: number): this { return this.op(0x23, ...uleb(i)); }
    gs(i: number): this { return this.op(0x24, ...uleb(i)); }
    ic(n: number | bigint): this { return this.op(0x42, ...sleb(BigInt(n))); }
    load(off = 0): this { return this.op(0x29, 0x03, ...uleb(off)); }
    store(off = 0): this { return this.op(0x37, 0x03, ...uleb(off)); }
    sel(): this { return this.op(0x1c, 0x01, 0x7e); }
  }
  const alloc = (): number[] => {
    // param0 bytes; locals 1 slots 2 bk 3 head 4 headSafe 5 node 6 tail; 7 exact i32
    const a = new A();
    a.lg(0).ic(3).op(0x88).ls(1); // slots = bytes >> 3
    a.ic(1).lg(1).lg(1).op(0x50).sel().ls(1); // slots = max(slots, 1)
    a.gg(5).lg(1).ic(63).op(0x83).ic(3).op(0x86).op(0x7c).ls(2); // bk = heapFree + (slots&63)*8
    a.lg(2).load().ls(3); // head
    a.gg(5).ic(8).op(0x7d).lg(3).lg(3).op(0x50).sel().ls(4); // headSafe = head==0 ? sink : head
    a.lg(4).load(16).ic(MASK).op(0x83).lg(1).op(0x51); // (headSafe.slots & MASK) == slots
    a.lg(3).op(0x50).op(0x45).op(0x71).ls(7); // exact = that && head != 0
    a.lg(2).lg(4).load(8).lg(3).lg(7).sel().store(); // bucket = exact ? head.next : head
    a.lg(3).gg(0).lg(7).sel().ls(5); // node = exact ? head : heap
    a.gg(0).gg(0).ic(24).op(0x7c).lg(1).ic(3).op(0x86).op(0x7c).lg(7).sel().gs(0); // heap = exact ? heap : heap+24+slots*8
    a.gg(4).ls(6); // tail
    a.lg(5).lg(6).store(); // node.prev = tail
    a.lg(5).ic(0).store(8); // node.next = 0
    a.lg(5).lg(1).store(16); // node.slots (pin clear)
    a.gg(5).ic(8).op(0x7d).lg(6).ic(8).op(0x7c).lg(6).op(0x50).sel(); // tail==0 ? sink : tail+8
    a.lg(5).store(); // *that = node
    a.lg(5).gs(4); // heapTail = node
    a.lg(5).ic(24).op(0x7c); // return base
    return [2, 6, 0x7e, 1, 0x7f, ...a.b, 0x0b];
  };
  const release = (): number[] => {
    // param0 mark; locals 1 t 2 nextSurv 3 lastSurv 4 expect 5 sz 6 prev 7 slots 8 bk
    const a = new A();
    a.gg(4).ls(1); a.gg(0).ls(4); a.ic(0).ls(2); a.ic(0).ls(3);
    a.op(0x02, 0x40, 0x03, 0x40); // block { loop {
    a.lg(1).lg(0).op(0x51).op(0x0d, 0x01); // if t == mark, done
    a.lg(1).load(16).ls(5); a.lg(1).load().ls(6); // sz, prev
    a.lg(5).ic(PIN).op(0x83).op(0x50).op(0x45); // pinned?
    a.op(0x04, 0x40); // if pinned: survive
    a.lg(1).lg(2).store(8); // t.next = nextSurv
    a.gg(5).ic(8).op(0x7d).lg(2).lg(2).op(0x50).sel().lg(1).store(); // (nextSurv==0?sink:nextSurv).prev = t
    a.lg(1).lg(3).lg(3).op(0x50).sel().ls(3); // lastSurv = lastSurv==0 ? t : lastSurv
    a.lg(1).ls(2); // nextSurv = t
    a.op(0x05); // else free
    a.lg(5).ic(MASK).op(0x83).ls(7); // slots
    a.lg(1).ic(24).op(0x7c).lg(7).ic(3).op(0x86).op(0x7c).lg(4).op(0x51); // t+24+slots*8 == expect?
    a.op(0x04, 0x40); // if contiguous at the bump top
    a.lg(1).ls(4); // expect = t (bump reset, not free-listed)
    a.op(0x05); // else push the hole
    a.gg(5).lg(7).ic(63).op(0x83).ic(3).op(0x86).op(0x7c).ls(8);
    a.lg(1).lg(8).load().store(8); // t.next = bucket head
    a.lg(8).lg(1).store(); // bucket = t
    a.op(0x0b, 0x0b); // end if contiguous, end if pinned
    a.lg(6).ls(1); // t = prev
    a.op(0x0c, 0x00, 0x0b, 0x0b); // br loop; end loop; end block
    a.gg(5).ic(8).op(0x7d).lg(0).ic(8).op(0x7c).lg(0).op(0x50).sel().lg(2).store(); // (mark==0?sink:mark+8) = nextSurv
    a.gg(5).ic(8).op(0x7d).lg(2).lg(2).op(0x50).sel().lg(0).store(); // (nextSurv==0?sink:nextSurv) = mark
    a.lg(0).lg(3).lg(3).op(0x50).sel().gs(4); // heapTail = lastSurv==0 ? mark : lastSurv
    a.lg(4).gs(0); // heap = expect
    return [1, 8, 0x7e, ...a.b, 0x0b];
  };
  const pin = (): number[] => {
    // Deep pin, sequence reading: pin the node and
    // every element that is itself a heap sequence
    // node, iteratively (explicit stack below $dsp,
    // restored by construction — $dsp itself never
    // moves). A candidate must stand in the heap,
    // 8-aligned, with a header whose slots are
    // exactly len+1 and whose prev/next links agree
    // with its neighbours: a host-laid input record,
    // a scalar that merely looks like an address, or
    // a structure/closure record (whose slots are
    // not len+1) is left alone — pinning is then
    // retention only, never a write into foreign
    // memory. Already-pinned subtrees are skipped
    // (their elements were pinned with them).
    // param0 v; locals 1 sp 2 dsp0 3 len 4 i 5 sz 6 node
    const a = new A();
    a.gg(1).ls(1); a.gg(1).ls(2);
    a.lg(1).ic(8).op(0x7d).lt(1).lg(0).store(); // push v
    a.op(0x02, 0x40, 0x03, 0x40); // block { loop {
    a.lg(1).lg(2).op(0x51).op(0x0d, 0x01); // sp == dsp0: done
    a.lg(1).load().ls(0); a.lg(1).ic(8).op(0x7c).ls(1); // v = pop
    // candidate: v >= heapStart+24, v&7==0, v < heap
    a.lg(0).ic(heapStart + 24).op(0x5a);
    a.lg(0).ic(7).op(0x83).op(0x50);
    a.lg(0).gg(0).op(0x54);
    a.op(0x71, 0x71);
    a.op(0x04, 0x40); // if candidate
    a.lg(0).ic(24).op(0x7d).ls(6); // node = v-24
    a.lg(0).load().ls(3); // len
    a.lg(6).load(16).ls(5); // sz
    // record: len <=u 100M, (sz&MASK) == len+1, v+8+len*8 <=u heap
    a.lg(3).ic(100000000).op(0x58);
    a.lg(5).ic(MASK).op(0x83).lg(3).ic(1).op(0x7c).op(0x51);
    a.lg(0).ic(8).op(0x7c).lg(3).ic(3).op(0x86).op(0x7c).gg(0).op(0x58);
    a.op(0x71, 0x71);
    a.op(0x04, 0x40); // if record-shaped
    // links agree: (prev==0 || prev.next==node) && (next==0 || next.prev==node)
    a.lg(6).load().op(0x50);
    a.gg(5).ic(8).op(0x7d).lg(6).load().lg(6).load().op(0x50).sel().load(8).lg(6).op(0x51);
    a.op(0x72);
    a.lg(6).load(8).op(0x50);
    a.gg(5).ic(8).op(0x7d).lg(6).load(8).lg(6).load(8).op(0x50).sel().load().lg(6).op(0x51);
    a.op(0x72, 0x71);
    a.op(0x04, 0x40); // if links agree
    a.lg(5).ic(PIN).op(0x83).op(0x50); // not pinned?
    a.op(0x04, 0x40); // if not pinned
    a.lg(6).lg(5).ic(PIN).op(0x84).store(16); // pin it
    a.ic(1).ls(4); // i = 1
    a.op(0x02, 0x40, 0x03, 0x40); // block { loop { push elements
    a.lg(4).lg(3).op(0x55).op(0x0d, 0x01); // i > len: done
    a.lg(1).ic(8).op(0x7d).lt(1);
    a.lg(0).lg(4).ic(3).op(0x86).op(0x7c).load().store();
    a.lg(4).ic(1).op(0x7c).ls(4);
    a.op(0x0c, 0x00, 0x0b, 0x0b);
    a.op(0x0b); // end if not pinned
    a.op(0x0b); // end if links
    a.op(0x0b); // end if record
    a.op(0x0b); // end if candidate
    a.op(0x0c, 0x00, 0x0b, 0x0b); // br loop; end loop; end block
    return [1, 6, 0x7e, ...a.b, 0x0b];
  };
  return { alloc: alloc(), mark: [0, 0x23, 0x04, 0x0b], release: release(), pin: pin() };
}

/** Allocate a heap record of the byte size the
 *  given expression leaves on the stack; answers
 *  an i64 local holding the record base. Every
 *  heap allocation goes through the list helper —
 *  there is no other bump path left. */
function emitHeapAlloc(e: FnEmit, sizeBytes: readonly number[]): number {
  const ptr = allocLocal(e, "i64");
  e.out.push(...sizeBytes, 0x10, ...uleb(e.heapAlloc), 0x21, ...uleb(ptr)); // call alloc -> ptr
  return ptr;
}

/** Take a heap-list mark (the current tail node)
 *  into a fresh local. */
function emitHeapMark(e: FnEmit): number {
  const mark = allocLocal(e, "i64");
  e.out.push(0x10, ...uleb(e.heapMark), 0x21, ...uleb(mark)); // call mark -> mark
  return mark;
}

/** Release the heap list back to a mark: every
 *  unpinned node allocated since it is freed. The
 *  caller spills its result pair first — release
 *  leaves nothing on the stack. */
function emitHeapRelease(e: FnEmit, mark: number): void {
  e.out.push(0x20, ...uleb(mark), 0x10, ...uleb(e.heapRelease)); // call release(mark)
}

/** Release after a call whose Int-kind answer may
 *  still be a record word (shape 0: a get over a
 *  vessel whose element kind is unknown, say).
 *  The answer is deep-pinned first where a record
 *  stands there, so the release frees the argument
 *  and callee garbage without freeing the answer;
 *  a scalar answer pins nothing. */
function emitHeapReleaseResult(
  e: FnEmit,
  mark: number,
  r: { v: number; f: number },
  pin: boolean,
): void {
  if (pin) {
    const isSeq = emitIsSeqRecord(e, r);
    e.out.push(0x20, ...uleb(isSeq), 0x04, 0x40); // if a record stands there
    e.out.push(0x20, ...uleb(r.v), 0x10, ...uleb(e.heapPin)); // call pin(result)
    e.out.push(0x0b); // end if
  }
  emitHeapRelease(e, mark);
}

/** Allocate bytes on the delay stack and return an
 *  i64 local holding the address. The delay stack
 *  grows down from under the dynamic-force scratch
 *  at the top of the arena; an evaluation's records
 *  live between its base and the stack pointer, and
 *  the boundary copy at a definition (see the module
 *  header) is what lets the region be reused.
 *  `sizeBytes` leaves an i64 size on the stack. */
function allocDelay(e: FnEmit, sizeBytes: number[]): number {
  const ptr = allocLocal(e, "i64");
  e.out.push(0x23, 0x01, ...sizeBytes, 0x7d, 0x21, ...uleb(ptr)); // $dsp - size -> ptr (i64.sub)
  e.out.push(0x20, ...uleb(ptr), 0x24, 0x01); // $dsp = ptr
  return ptr;
}

/** Build a delay record for a denotation whose
 *  captured values have been evaluated into the given
 *  i64 locals; leaves the pair (address, present) on
 *  the stack. The record: function index, arity,
 *  captured count, addressed flag, captured values —
 *  i64 slots. A record with no captured values is
 *  not built at all: a bare function value is the
 *  function's static object, one per function and
 *  addressed flag, laid down by the data segment at
 *  the bottom of memory and never overwritten — the
 *  same tree, lifted anywhere, is the same address.
 *  A record with captured values is pushed on the
 *  delay stack. The flag is 1 when the delay was made
 *  by `$` (only an addressed delay can be `@`-forced),
 *  0 when it is a bare function value. */
function buildRecord(
  e: FnEmit,
  den: ClosureDen,
  capValues: readonly number[],
  addressed: 0 | 1,
): void {
  const arity = (e.infos.get(den.target) as { arity: number }).arity;
  if (capValues.length === 0) {
    const at = (e.index.get(den.target) as number) * 64 + addressed * 32;
    e.out.push(0x42, ...sleb(BigInt(at)), 0x41, 0x01); // (the static object, present)
    return;
  }
  const size = (4 + capValues.length) * 8;
  const ptr = allocDelay(e, [0x42, ...sleb(BigInt(size))]);
  const store = (slot: number, value: number[]) => {
    e.out.push(0x20, ...uleb(ptr));
    if (slot > 0) e.out.push(0x42, ...sleb(BigInt(slot * 8)), 0x7c); // i64.add
    e.out.push(...value, 0x37, 0x03, 0x00); // i64.store align=3 offset=0
  };
  store(0, [0x42, ...sleb(BigInt(e.index.get(den.target) as number))]);
  store(1, [0x42, ...sleb(BigInt(arity))]);
  store(2, [0x42, ...sleb(BigInt(capValues.length))]);
  store(3, [0x42, BigInt(addressed) === 1n ? 0x01 : 0x00]);
  capValues.forEach((local, i) => store(4 + i, [0x20, ...uleb(local)]));
  e.out.push(0x20, ...uleb(ptr)); // the address (already i64)
  e.out.push(0x41, 0x01); // present
}

/** Build a delay record from evaluated argument
 *  pairs under the binding law: a `!_` pair binds
 *  nothing, so only the present values are captured,
 *  compressed in order — and if none are present the
 *  record is the function's static object, exactly
 *  as a bare lift's. With no argument that may be
 *  `!_`, this is buildRecord as it stands. Used
 *  where a denotation's captured arguments are
 *  materialized as a value: a `$` lift, and a closure
 *  definition's own record. (A force's record path
 *  compresses the same way, in emitBindForce.) */
function buildRecordCompressed(
  e: FnEmit,
  den: ClosureDen,
  capTemps: readonly { v: number; f: number }[],
  addressed: 0 | 1,
): void {
  const env = checkEnvOf(e);
  if (!den.caps.some((t) => argMayBeVoid(t, env))) {
    buildRecord(e, den, capTemps.map((t) => t.v), addressed);
    return;
  }
  const arity = (e.infos.get(den.target) as { arity: number }).arity;
  const total = capTemps.length;
  // Compress the present values into slots on the
  // delay stack, counting them.
  const slots = allocDelay(e, [0x42, ...sleb(BigInt(total * 8))]);
  const k = allocLocal(e, "i64");
  e.out.push(0x42, 0x00, 0x21, ...uleb(k)); // k = 0
  for (const t of capTemps) {
    e.out.push(0x20, ...uleb(t.f), 0x04, 0x40); // if the argument is present
    e.out.push(0x20, ...uleb(slots), 0x20, ...uleb(k), 0x42, 0x08, 0x7e, 0x7c); // slots + k*8
    e.out.push(0x20, ...uleb(t.v), 0x37, 0x03, 0x00); // i64.store
    e.out.push(0x20, ...uleb(k), 0x42, 0x01, 0x7c, 0x21, ...uleb(k)); // k += 1
    e.out.push(0x0b); // end if
  }
  const r = freshTemp(e);
  e.out.push(0x02, 0x40); // block
  e.out.push(0x20, ...uleb(k), 0x50, 0x04, 0x40); // if k == 0 (i64.eqz)
  {
    const at = (e.index.get(den.target) as number) * 64 + addressed * 32;
    e.out.push(0x42, ...sleb(BigInt(at)), 0x21, ...uleb(r.v), 0x41, 0x01, 0x21, ...uleb(r.f));
  }
  e.out.push(0x0c, 0x01); // br out of the block (past the record build below)
  e.out.push(0x0b); // end if
  {
    const size = freshTemp(e);
    e.out.push(
      0x42, 0x04, 0x20, ...uleb(k), 0x7c, 0x42, 0x08, 0x7e, 0x21, ...uleb(size.v),
      0x41, 0x01, 0x21, ...uleb(size.f),
    );
    const ptr = allocDelay(e, [0x20, ...uleb(size.v)]);
    const store = (slot: number, value: number[]) => {
      e.out.push(0x20, ...uleb(ptr));
      if (slot > 0) e.out.push(0x42, ...sleb(BigInt(slot * 8)), 0x7c); // i64.add
      e.out.push(...value, 0x37, 0x03, 0x00); // i64.store align=3 offset=0
    };
    store(0, [0x42, ...sleb(BigInt(e.index.get(den.target) as number))]);
    store(1, [0x42, ...sleb(BigInt(arity))]);
    store(2, [0x20, ...uleb(k)]);
    store(3, [0x42, addressed === 1 ? 0x01 : 0x00]);
    for (let i = 0; i < total; i++) {
      e.out.push(0x42, ...sleb(BigInt(i)), 0x20, ...uleb(k), 0x53, 0x04, 0x40); // if i < k (i64.lt_s)
      e.out.push(0x20, ...uleb(ptr), 0x42, ...sleb(BigInt((4 + i) * 8)), 0x7c);
      loadSlot(e, slots, i);
      e.out.push(0x37, 0x03, 0x00); // i64.store
      e.out.push(0x0b); // end if
    }
    e.out.push(0x20, ...uleb(ptr), 0x21, ...uleb(r.v), 0x41, 0x01, 0x21, ...uleb(r.f));
  }
  e.out.push(0x0b); // end block
  load(e, r);
}

/** Load one i64 slot of the record at an i64 pointer
 *  local; leaves the value on the stack. */
function loadSlot(e: FnEmit, ptr: number, slot: number): void {
  e.out.push(0x20, ...uleb(ptr));
  if (slot > 0) e.out.push(0x42, ...sleb(BigInt(slot * 8)), 0x7c); // i64.add
  e.out.push(0x29, 0x03, 0x00); // i64.load align=3 offset=0
}

/** Copy the delay record at an i64 address local into
 *  a fresh record with the given addressed flag;
 *  leaves the pair (new address, present). Used when
 *  a function input changes state under `$` or `@`:
 *  `$f` is the address itself made addressable, `@f`
 *  as a value is the function, flag cleared. */
function emitCopyRecord(e: FnEmit, addrLocal: number, addressed: 0 | 1): void {
  const src = allocLocal(e, "i64");
  e.out.push(0x20, ...uleb(addrLocal), 0x21, ...uleb(src)); // the address (already i64)
  const ncap = freshTemp(e);
  loadSlot(e, src, 2);
  e.out.push(0x21, ...uleb(ncap.v), 0x41, 0x01, 0x21, ...uleb(ncap.f));
  const size = freshTemp(e); // (4 + ncap) * 8, as i64
  e.out.push(
    0x42, 0x04, 0x20, ...uleb(ncap.v), 0x7c, 0x42, 0x08, 0x7e, 0x21, ...uleb(size.v),
    0x41, 0x01, 0x21, ...uleb(size.f),
  );
  const dst = allocDelay(e, [0x20, ...uleb(size.v)]); // on the delay stack
  e.out.push(0x20, ...uleb(dst), 0x20, ...uleb(src), 0x20, ...uleb(size.v));
  e.out.push(0xfc, 0x0a, 0x00, 0x00); // memory.copy (i64 operands under memory64)
  e.out.push(0x20, ...uleb(dst), 0x42, 0x18, 0x7c, 0x42, addressed === 1 ? 0x01 : 0x00, 0x37, 0x03, 0x00);
  e.out.push(0x20, ...uleb(dst), 0x41, 0x01); // (address, present)
}

/** Can the boundary snapshot traverse this shape
 *  completely? A closure needs its denotation, with
 *  every captured argument's shape traversable in
 *  turn; a sequence needs its element shape; a
 *  structure, its fields'. Anything less, and the
 *  evaluation's delay stack is left standing — its
 *  records stay where they were built — rather than
 *  copied blind. Cyclic denotations (delays delaying
 *  each other by name) count as untraversable. */
function fullyShaped(ok: CheckOk, env: CheckEnv, seen: Set<ClosureDen> = new Set()): boolean {
  switch (ok.kind) {
    case "int":
    case "uint":
    case "char":
    case "addr":
      return true;
    case "closure": {
      if (ok.den === undefined || seen.has(ok.den)) return false;
      seen.add(ok.den);
      const r = ok.den.caps.every((t) => {
        const c = checkExpr(t, env);
        return !("reason" in c) && fullyShaped(c, env, seen);
      });
      seen.delete(ok.den);
      return r;
    }
    case "seq":
      return ok.elem !== undefined && fullyShaped(ok.elem, env, seen);
    case "struct":
      return ok.fields.every((f) => fullyShaped(f.kind, env, seen));
  }
}

interface CopyCtx {
  /** i64 local: the evaluation's delay-stack base. */
  readonly base: number;
  /** i64 local: the stack pointer when the copy began. */
  readonly segLo: number;
}

/** Copy the object at an i64 address local into the
 *  heap: the snapshot a definition takes of its
 *  object (deep copy). A delay record built in the
 *  dying segment [segLo, base) is copied, with
 *  everything it captured traversed in turn; a
 *  record from anywhere else — the heap, the static
 *  function objects, an outer segment — is already
 *  permanent and keeps its address. A sequence or
 *  structure record itself lives on the heap, but
 *  its elements and fields may point into the dying
 *  segment, so a container whose shape holds delays
 *  is always traversed and re-laid in the heap with
 *  the copied children inside. The copies go to the
 *  heap, never into the segment itself: a copy laid
 *  over an original that has not been read yet
 *  would corrupt the traversal. The shape drives
 *  the copy; only fully shaped values reach here.
 *  Returns a local holding the value's address
 *  afterwards. */
function emitCopyValue(e: FnEmit, shape: CheckOk, src: number, ctx: CopyCtx, env: CheckEnv): number {
  if (shape.kind === "int" || shape.kind === "uint" || shape.kind === "char" || shape.kind === "addr") return src;
  const srcPtr = allocLocal(e, "i64");
  e.out.push(0x20, ...uleb(src), 0x21, ...uleb(srcPtr)); // the address (already i64)
  const dst = allocLocal(e, "i64");
  const lay = (sizeBytes: number[]): void => {
    // dst = alloc(size): a heap-list node, exact size
    e.out.push(...sizeBytes, 0x10, ...uleb(e.heapAlloc), 0x21, ...uleb(dst));
  };
  const storeTo = (slot: number, valueBytes: number[]): void => {
    e.out.push(0x20, ...uleb(dst));
    if (slot > 0) e.out.push(0x42, ...sleb(BigInt(slot * 8)), 0x7c);
    e.out.push(...valueBytes, 0x37, 0x03, 0x00); // i64.store
  };
  const loadFrom = (slot: number): number => {
    const v = allocLocal(e, "i64");
    loadSlot(e, srcPtr, slot);
    e.out.push(0x21, ...uleb(v));
    return v;
  };
  if (shape.kind === "closure") {
    const out = allocLocal(e, "i64");
    e.out.push(
      0x20, ...uleb(srcPtr), 0x20, ...uleb(ctx.segLo), 0x5a, // i64.ge_u
      0x20, ...uleb(srcPtr), 0x20, ...uleb(ctx.base), 0x54, // i64.lt_u
      0x71, 0x04, 0x40, // if the record is in the dying segment
    );
    const den = shape.den as ClosureDen;
    const capLocals = den.caps.map((t, i) => {
      const capShape = checkExpr(t, env) as CheckOk;
      return emitCopyValue(e, capShape, loadFrom(4 + i), ctx, env);
    });
    lay([0x42, ...sleb(BigInt((4 + den.caps.length) * 8))]);
    for (let s = 0; s < 4; s++) storeTo(s, [0x20, ...uleb(loadFrom(s))]);
    capLocals.forEach((v, i) => storeTo(4 + i, [0x20, ...uleb(v)]));
    e.out.push(0x20, ...uleb(dst), 0x21, ...uleb(out)); // out = the copy's address
    e.out.push(0x05); // else: already permanent
    e.out.push(0x20, ...uleb(src), 0x21, ...uleb(out));
    e.out.push(0x0b); // end if
    return out;
  }
  if (shape.kind === "seq") {
    const elem = shape.elem as CheckOk;
    if (elem.kind === "int" || elem.kind === "uint" || elem.kind === "char" || elem.kind === "addr") return src; // nothing inside can dangle
    const len = loadFrom(0);
    lay([0x20, ...uleb(len), 0x42, 0x01, 0x7c, 0x42, 0x08, 0x7e]); // (1 + len) * 8, as i64
    storeTo(0, [0x20, ...uleb(len)]);
    const i = allocLocal(e, "i64");
    e.out.push(0x42, 0x00, 0x21, ...uleb(i)); // i = 0
    e.out.push(0x02, 0x40, 0x03, 0x40); // block { loop {
    e.out.push(0x20, ...uleb(i), 0x20, ...uleb(len), 0x59, 0x0d, 0x01); // if i >= len, br out
    const ev = allocLocal(e, "i64");
    pushSlotAddr(e, srcPtr, [0x20, ...uleb(i)]);
    e.out.push(0x29, 0x03, 0x00, 0x21, ...uleb(ev)); // the element
    const nv = emitCopyValue(e, elem, ev, ctx, env);
    pushSlotAddr(e, dst, [0x20, ...uleb(i)]);
    e.out.push(0x20, ...uleb(nv), 0x37, 0x03, 0x00); // store the copy
    e.out.push(0x20, ...uleb(i), 0x42, 0x01, 0x7c, 0x21, ...uleb(i)); // i += 1
    e.out.push(0x0c, 0x00); // br loop
    e.out.push(0x0b, 0x0b); // end loop, end block
    const out = allocLocal(e, "i64");
    e.out.push(0x20, ...uleb(dst), 0x21, ...uleb(out));
    return out;
  }
  // A structure: the field count, then each field's
  // (value, flag) — the value copied by its shape,
  // the flag carried as it stands. A structure of
  // plain words has nothing inside that can dangle.
  if (shape.fields.every((f) => f.kind.kind === "int" || f.kind.kind === "uint" || f.kind.kind === "char" || f.kind.kind === "addr")) return src;
  const fieldLocals = shape.fields.map((f, j) => emitCopyValue(e, f.kind, loadFrom(1 + 2 * j), ctx, env));
  lay([0x42, ...sleb(BigInt(8 * (1 + 2 * shape.fields.length)))]);
  storeTo(0, [0x42, ...sleb(BigInt(shape.fields.length))]);
  shape.fields.forEach((f, j) => {
    storeTo(1 + 2 * j, [0x20, ...uleb(fieldLocals[j] as number)]);
    storeTo(2 + 2 * j, [0x20, ...uleb(loadFrom(2 + 2 * j))]);
  });
  const out = allocLocal(e, "i64");
  e.out.push(0x20, ...uleb(dst), 0x21, ...uleb(out));
  return out;
}


/** Pin one heap node if the value at an i64 local
 *  truly is that node: in the heap, 8-aligned, a
 *  header whose slots are exactly the expected
 *  count, and prev/next links agreeing with the
 *  neighbours. Anything else — a host-laid input
 *  record, a static function object, a delay-stack
 *  record, a scalar that looks like an address —
 *  is left alone: pinning never writes into memory
 *  the list does not own. `expected` leaves the
 *  expected slot count on the stack. */
function emitPinNode(e: FnEmit, v: number, expected: readonly number[]): void {
  const node = allocLocal(e, "i64");
  const sz = allocLocal(e, "i64");
  const prev = allocLocal(e, "i64");
  const next = allocLocal(e, "i64");
  e.out.push(0x20, ...uleb(v), 0x42, 0x18, 0x7d, 0x21, ...uleb(node)); // node = v - 24
  e.out.push(
    0x20, ...uleb(v), 0x42, ...sleb(BigInt(e.heapStart + 24)), 0x5a, // v >=u heapStart+24
    0x20, ...uleb(v), 0x42, 0x07, 0x83, 0x50, // v & 7 == 0
    0x20, ...uleb(v), 0x23, 0x00, 0x54, // v <u heap
    0x71, 0x71, 0x04, 0x40, // if candidate
  );
  e.out.push(0x20, ...uleb(node), 0x29, 0x03, 0x00, 0x21, ...uleb(prev)); // prev = node[0]
  loadSlot(e, node, 1);
  e.out.push(0x21, ...uleb(next)); // next = node[1]
  loadSlot(e, node, 2);
  e.out.push(0x21, ...uleb(sz)); // sz = node[2]
  e.out.push(
    0x20, ...uleb(sz), 0x42, ...sleb((1n << 62n) - 1n), 0x83, // sz & MASK
    ...expected, 0x51, // == expected slots
    0x20, ...uleb(prev), 0x50, // prev == 0
    // (prev==0 ? sink : prev) + 8, loaded: prev.next when prev stands
    0x23, 0x05, 0x42, 0x08, 0x7d, 0x20, ...uleb(prev), 0x20, ...uleb(prev), 0x50, 0x1c, 0x01, 0x7e,
    0x42, 0x08, 0x7c, 0x29, 0x03, 0x00, 0x20, ...uleb(node), 0x51, // == node
    0x72, // or
    0x20, ...uleb(next), 0x50, // next == 0
    0x23, 0x05, 0x42, 0x08, 0x7d, 0x20, ...uleb(next), 0x20, ...uleb(next), 0x50, 0x1c, 0x01, 0x7e,
    0x29, 0x03, 0x00, 0x20, ...uleb(node), 0x51, // next.prev == node
    0x72, 0x71, 0x71, 0x04, 0x40, // if slots and links agree
  );
  e.out.push(
    0x20, ...uleb(node), 0x42, 0x10, 0x7c, // node + 16
    0x20, ...uleb(sz), 0x42, ...sleb(1n << 62n), 0x84, // sz | pin
    0x37, 0x03, 0x00, // store
    0x0b, 0x0b, // end ifs
  );
}

/** The memo store's deep pin, driven by the value's
 *  shape (the store is the phase-crossing escape:
 *  a release in any later call must walk past every
 *  node the stored value reaches). A sequence pins
 *  its node and recurses over its elements; a
 *  structure pins its node and recurses over the
 *  fields that stand; a closure pins its node when
 *  it stands on the heap (a snapshot copy) and
 *  recurses over the captured slots under every
 *  captured shape — the binding law compresses
 *  void captures out, shifting the slots, so each
 *  standing slot is read under each shape and the
 *  node-validity check keeps a wrong reading from
 *  writing anywhere. An unshaped value gets the
 *  generic sequence deep pin (retention only; the
 *  release analysis keeps eligible calls away from
 *  unshaped memo stores). The value local holds a
 *  present pair's word; the caller guards presence. */
function emitPinValue(e: FnEmit, shape: CheckOk, v: number, env: CheckEnv): void {
  // A wrong-shape reading (a compressed capture
  // slot read under another capture's shape) can
  // hand this walk a scalar word: only an aligned
  // address inside the arena is ever dereferenced.
  if (shape.kind === "seq" || shape.kind === "struct" || shape.kind === "closure") {
    e.out.push(
      0x20, ...uleb(v), 0x42, 0x07, 0x83, 0x50, // v & 7 == 0
      0x20, ...uleb(v), 0x42, ...sleb(BigInt(e.scratch)), 0x58, // v <=u scratch (the arena top)
      0x71, 0x04, 0x40, // if readable
    );
    emitPinValueInner(e, shape, v, env);
    e.out.push(0x0b); // end if readable
    return;
  }
  emitPinValueInner(e, shape, v, env);
}

function emitPinValueInner(e: FnEmit, shape: CheckOk, v: number, env: CheckEnv): void {
  switch (shape.kind) {
    case "int":
    case "uint":
    case "char":
    case "addr":
      return;
    case "seq": {
      if (shape.elem === undefined) {
        e.out.push(0x20, ...uleb(v), 0x10, ...uleb(e.heapPin)); // generic deep pin
        return;
      }
      const len = allocLocal(e, "i64");
      e.out.push(0x20, ...uleb(v), 0x29, 0x03, 0x00, 0x21, ...uleb(len)); // len = v[0]
      emitPinNode(e, v, [0x20, ...uleb(len), 0x42, 0x01, 0x7c]);
      if (shape.elem.kind === "int" || shape.elem.kind === "uint" || shape.elem.kind === "char" || shape.elem.kind === "addr") return;
      const i = allocLocal(e, "i64");
      e.out.push(0x42, 0x00, 0x21, ...uleb(i)); // i = 0
      // Traverse only a length that fits the arena:
      // a wrong-shape reading's length word is not
      // trusted past this bound.
      e.out.push(
        0x20, ...uleb(len), 0x42, ...sleb(100000000n), 0x58, // len <=u 100M
        0x20, ...uleb(v), 0x20, ...uleb(len), 0x42, 0x01, 0x7c, 0x42, 0x08, 0x7e, 0x7c,
        0x42, ...sleb(BigInt(e.scratch)), 0x58, // v + 8*(len+1) <=u scratch
        0x71, 0x04, 0x40, // if traversable
      );
      e.out.push(0x02, 0x40, 0x03, 0x40); // block { loop {
      e.out.push(0x20, ...uleb(i), 0x20, ...uleb(len), 0x59, 0x0d, 0x01); // if i >= len, br out
      const ev = allocLocal(e, "i64");
      pushSlotAddr(e, v, [0x20, ...uleb(i)]);
      e.out.push(0x29, 0x03, 0x00, 0x21, ...uleb(ev)); // the element
      emitPinValue(e, shape.elem, ev, env);
      e.out.push(0x20, ...uleb(i), 0x42, 0x01, 0x7c, 0x21, ...uleb(i)); // i += 1
      e.out.push(0x0c, 0x00, 0x0b, 0x0b); // br loop; end loop; end block
      e.out.push(0x0b); // end if traversable
      return;
    }
    case "struct": {
      emitPinNode(e, v, [0x42, ...sleb(BigInt(1 + 2 * shape.fields.length))]);
      shape.fields.forEach((f, j) => {
        if (f.kind.kind === "int" || f.kind.kind === "uint" || f.kind.kind === "char" || f.kind.kind === "addr") return;
        const fv = allocLocal(e, "i64");
        loadSlot(e, v, 1 + 2 * j);
        e.out.push(0x21, ...uleb(fv));
        const ff = allocLocal(e, "i64");
        loadSlot(e, v, 2 + 2 * j);
        e.out.push(0x21, ...uleb(ff));
        e.out.push(0x20, ...uleb(ff), 0xa7, 0x04, 0x40); // if the field stands
        emitPinValue(e, f.kind, fv, env);
        e.out.push(0x0b);
      });
      return;
    }
    case "closure": {
      const den = shape.den;
      if (den === undefined) {
        e.out.push(0x20, ...uleb(v), 0x10, ...uleb(e.heapPin)); // generic deep pin
        return;
      }
      // A heap snapshot's slots are 4 + caps; a
      // delay-stack record fails the heap-range
      // check and only its captures are read.
      emitPinNode(e, v, [0x42, ...sleb(BigInt(4 + den.caps.length))]);
      const capShapes = den.caps.map((t) => checkExpr(t, env)).filter((c): c is CheckOk => !("reason" in c));
      if (capShapes.length === 0) return;
      const ncap = allocLocal(e, "i64");
      loadSlot(e, v, 2);
      e.out.push(0x21, ...uleb(ncap)); // ncap = v[2]
      const i = allocLocal(e, "i64");
      e.out.push(0x42, 0x00, 0x21, ...uleb(i)); // i = 0
      e.out.push(0x02, 0x40, 0x03, 0x40); // block { loop {
      e.out.push(
        0x20, ...uleb(i), 0x20, ...uleb(ncap), 0x59, // i >= ncap
        0x20, ...uleb(i), 0x42, ...sleb(BigInt(den.caps.length)), 0x59, // i >= caps
        0x72, 0x0d, 0x01, // either: br out
      );
      const cv = allocLocal(e, "i64");
      pushSlotAddr(e, v, [0x20, ...uleb(i), 0x42, 0x04, 0x7c]);
      e.out.push(0x29, 0x03, 0x00, 0x21, ...uleb(cv)); // the captured slot
      for (const cs of capShapes) emitPinValue(e, cs, cv, env);
      e.out.push(0x20, ...uleb(i), 0x42, 0x01, 0x7c, 0x21, ...uleb(i)); // i += 1
      e.out.push(0x0c, 0x00, 0x0b, 0x0b);
      return;
    }
  }
}

/** Force a delay whose record is read back at run
 *  time — a function input. The captured arguments go
 *  first and the added ones behind them, as with a
 *  static force; the counts are the record's own.
 *  Undershooting copies the record and appends;
 *  saturating dispatches on the arity through
 *  call_indirect; overshooting answers `!_` at an Int
 *  site. With `checkAddressed`, a record that was not
 *  made by `$` answers `!_` — `@` takes an address,
 *  and in the value stage anything else is not-yet. */
function emitDynamicForce(
  e: FnEmit,
  addrLocal: number,
  argTemps: readonly { v: number; f: number }[],
  checkAddressed: boolean,
): void {
  const ptr = allocLocal(e, "i64");
  e.out.push(0x20, ...uleb(addrLocal), 0x21, ...uleb(ptr)); // the address (already i64)
  const head = (slot: number): { v: number; f: number } => {
    const t = freshTemp(e);
    loadSlot(e, ptr, slot);
    e.out.push(0x21, ...uleb(t.v), 0x41, 0x01, 0x21, ...uleb(t.f));
    return t;
  };
  const funcidx = head(0);
  const arityT = head(1);
  const ncap = head(2);
  const flag = head(3);
  // The added arguments wait in the scratch, so the
  // dispatch can pick each position from either side.
  argTemps.forEach((t, j) => {
    e.out.push(0x42, ...sleb(BigInt(e.scratch + j * 8)), 0x20, ...uleb(t.v), 0x37, 0x03, 0x00);
  });
  // The binding law at a dynamic force: a `!_` added
  // argument binds nothing, so the added values are
  // compacted in the scratch before the counts are
  // taken — the force then proceeds exactly as if
  // the `!_` arguments had not been written. (Before
  // the law, any `!_` added argument answered `!_`
  // for the whole force.)
  const present = freshTemp(e);
  e.out.push(0x42, 0x00, 0x21, ...uleb(present.v), 0x41, 0x01, 0x21, ...uleb(present.f));
  argTemps.forEach((t) => {
    e.out.push(0x20, ...uleb(t.f), 0x04, 0x40); // if the argument is present
    e.out.push(0x42, ...sleb(BigInt(e.scratch)), 0x20, ...uleb(present.v), 0x42, 0x08, 0x7e, 0x7c); // scratch + present*8
    e.out.push(0x20, ...uleb(t.v), 0x37, 0x03, 0x00); // i64.store
    e.out.push(0x20, ...uleb(present.v), 0x42, 0x01, 0x7c, 0x21, ...uleb(present.v)); // present += 1
    e.out.push(0x0b); // end if
  });
  const total = freshTemp(e);
  e.out.push(
    0x20, ...uleb(ncap.v), 0x20, ...uleb(present.v), 0x7c, 0x21, ...uleb(total.v),
    0x41, 0x01, 0x21, ...uleb(total.f),
  );
  const r = freshTemp(e);
  if (checkAddressed) {
    e.out.push(0x20, ...uleb(flag.v), 0x50, 0x04, 0x40); // if the flag is zero (i64.eqz)
    voidPair(e, r);
    e.out.push(0x05); // else
  }
  // total < arity: a bigger delay — copy the record,
  // append the added values, recount.
  e.out.push(0x20, ...uleb(total.v), 0x20, ...uleb(arityT.v), 0x53, 0x04, 0x40); // i64.lt_s
  {
    const size = freshTemp(e);
    e.out.push(
      0x42, 0x04, 0x20, ...uleb(total.v), 0x7c, 0x42, 0x08, 0x7e, 0x21, ...uleb(size.v),
      0x41, 0x01, 0x21, ...uleb(size.f),
    );
    const dst = allocDelay(e, [0x20, ...uleb(size.v)]);
    e.out.push(0x20, ...uleb(dst), 0x20, ...uleb(ptr), 0x20, ...uleb(size.v), 0xfc, 0x0a, 0x00, 0x00); // memory.copy
    argTemps.forEach((t, j) => {
      // The compacted added values, in order: the
      // j-th stands in the scratch only when j is
      // below the present count.
      e.out.push(0x42, ...sleb(BigInt(j)), 0x20, ...uleb(present.v), 0x53, 0x04, 0x40); // if j < present (i64.lt_s)
      // address: dst + 32 + ncap*8 + j*8
      e.out.push(0x20, ...uleb(dst), 0x42, 0x20, 0x7c);
      e.out.push(0x20, ...uleb(ncap.v), 0x42, 0x08, 0x7e, 0x7c); // i64.mul
      if (j > 0) e.out.push(0x42, ...sleb(BigInt(j * 8)), 0x7c);
      e.out.push(0x42, ...sleb(BigInt(e.scratch + j * 8)), 0x29, 0x03, 0x00); // i64.load the compacted value
      e.out.push(0x37, 0x03, 0x00); // i64.store
      e.out.push(0x0b); // end if
    });
    // slot 2 (count) := total ; slot 3 (flag) := 0
    e.out.push(0x20, ...uleb(dst), 0x42, 0x10, 0x7c, 0x20, ...uleb(total.v), 0x37, 0x03, 0x00);
    e.out.push(0x20, ...uleb(dst), 0x42, 0x18, 0x7c, 0x42, 0x00, 0x37, 0x03, 0x00);
    e.out.push(0x20, ...uleb(dst), 0x21, ...uleb(r.v), 0x41, 0x01, 0x21, ...uleb(r.f));
  }
  e.out.push(0x05); // else
  // total > arity: `!_` at an Int site.
  e.out.push(0x20, ...uleb(total.v), 0x20, ...uleb(arityT.v), 0x55, 0x04, 0x40); // i64.gt_s
  voidPair(e, r);
  e.out.push(0x05); // else: saturating — dispatch on the arity
  {
    // Nested ifs, one per arity present; innermost
    // else is `!_` (a record of an unknown arity).
    const dispatch = (i: number): void => {
      if (i >= e.aritiesPresent.length) {
        voidPair(e, r);
        return;
      }
      const k = e.aritiesPresent[i] as number;
      e.out.push(0x20, ...uleb(arityT.v), 0x42, ...sleb(BigInt(k)), 0x51, 0x04, 0x40); // i64.eq, if
      for (let pos = 0; pos < k; pos++) {
        loadSlot(e, ptr, 4 + pos); // the captured side
        // the added side: scratch + (pos - ncap) * 8
        e.out.push(0x42, ...sleb(BigInt(e.scratch)), 0x42, ...sleb(BigInt(pos)), 0x20, ...uleb(ncap.v), 0x7d, 0x42, 0x08, 0x7e, 0x7c); // i64.sub, i64.mul, i64.add
        e.out.push(0x29, 0x03, 0x00); // i64.load
        e.out.push(0x42, ...sleb(BigInt(pos)), 0x20, ...uleb(ncap.v), 0x53); // i64.lt_s
        e.out.push(0x1c, 0x01, 0x7e); // select, one result type: i64
        const val = freshTemp(e);
        e.out.push(0x21, ...uleb(val.v), 0x41, 0x01, 0x21, ...uleb(val.f));
        // Stash the chosen value in the second scratch
        // block, in order, for the call.
        e.out.push(0x42, ...sleb(BigInt(e.scratch2 + pos * 8)), 0x20, ...uleb(val.v), 0x37, 0x03, 0x00);
      }
      const defIdx = e.defaultedIndices.get(k) ?? [];
      if (defIdx.length > 0 && e.pairTypes.has(k)) {
        // A defaulted target takes (value, flag) pairs.
        // The dispatch is only reached with every
        // argument present, so the flags are all 1.
        defIdx.forEach((ix, j) => {
          e.out.push(0x20, ...uleb(funcidx.v), 0x42, ...sleb(BigInt(ix)), 0x51); // i64.eq
          if (j > 0) e.out.push(0x72); // i32.or
        });
        e.out.push(0x04, 0x40); // if the target is defaulted
        for (let pos = 0; pos < k; pos++) {
          e.out.push(0x42, ...sleb(BigInt(e.scratch2 + pos * 8)), 0x29, 0x03, 0x00, 0x41, 0x01);
        }
        e.out.push(0x20, ...uleb(funcidx.v), 0xa7, 0x11, ...uleb(e.pairTypes.get(k) as number), 0x00); // call_indirect, pair type
        spill(e, r);
        e.out.push(0x05); // else
        for (let pos = 0; pos < k; pos++) {
          e.out.push(0x42, ...sleb(BigInt(e.scratch2 + pos * 8)), 0x29, 0x03, 0x00); // i64.load
        }
        e.out.push(0x20, ...uleb(funcidx.v), 0xa7, 0x11, ...uleb(k), 0x00); // call_indirect, type k, table 0
        spill(e, r);
        e.out.push(0x0b); // end
      } else {
        for (let pos = 0; pos < k; pos++) {
          e.out.push(0x42, ...sleb(BigInt(e.scratch2 + pos * 8)), 0x29, 0x03, 0x00); // i64.load
        }
        e.out.push(0x20, ...uleb(funcidx.v), 0xa7, 0x11, ...uleb(k), 0x00); // call_indirect, type k, table 0
        spill(e, r);
      }
      e.out.push(0x05); // else
      dispatch(i + 1);
      e.out.push(0x0b); // end
    };
    dispatch(0);
  }
  e.out.push(0x0b); // end (total > arity)
  e.out.push(0x0b); // end (total < arity)
  if (checkAddressed) e.out.push(0x0b); // end (addressed check)
  load(e, r);
}

/** Evaluate argument expressions into temp pairs. */
/** The i64 address of the slot `index` (an i64 value
 *  left by the given bytes) in the record at an i64
 *  pointer local: slot 0 is the header, the elements
 *  start at slot 1. Leaves the address on the stack. */
function pushSlotAddr(e: FnEmit, base: number, index: readonly number[]): void {
  e.out.push(0x20, ...uleb(base), ...index, 0x42, 0x08, 0x7e, 0x7c, 0x42, 0x08, 0x7c);
}

/** Build a sequence record from evaluated elements:
 *  a length slot, then the elements that are present —
 *  a `!_` element drops out, as in the value stage
 *  (V3), and a sequence of no elements is `!_`
 *  (R84). Leaves the pair (address, present). */
function buildSeq(e: FnEmit, temps: readonly { v: number; f: number }[]): void {
  // Count first, then allocate the exact node: the
  // header's slots are the record's true size, which
  // the pin validity check and exact-size reuse read.
  const count = allocLocal(e, "i64");
  e.out.push(0x42, 0x00, 0x21, ...uleb(count)); // count = 0
  for (const t of temps) {
    e.out.push(0x20, ...uleb(count), 0x20, ...uleb(t.f), 0xad, 0x7c, 0x21, ...uleb(count)); // count += present
  }
  const ptr = emitHeapAlloc(e, [0x20, ...uleb(count), 0x42, 0x01, 0x7c, 0x42, 0x08, 0x7e]); // (1 + count) * 8
  const idx = allocLocal(e, "i64");
  e.out.push(0x42, 0x00, 0x21, ...uleb(idx)); // idx = 0
  for (const t of temps) {
    e.out.push(0x20, ...uleb(t.f), 0x04, 0x40); // if the element is present
    pushSlotAddr(e, ptr, [0x20, ...uleb(idx)]);
    e.out.push(0x20, ...uleb(t.v), 0x37, 0x03, 0x00); // i64.store
    e.out.push(0x20, ...uleb(idx), 0x42, 0x01, 0x7c, 0x21, ...uleb(idx)); // idx += 1
    e.out.push(0x0b); // end if
  }
  e.out.push(0x20, ...uleb(ptr), 0x20, ...uleb(count), 0x37, 0x03, 0x00); // store the length
  e.out.push(0x20, ...uleb(ptr)); // the address (already i64)
  e.out.push(0x20, ...uleb(count), 0x42, 0x00, 0x55); // present = count > 0
}

/** Build a sequence record from a bare row's elements:
 *  as buildSeq, except that an element marked in
 *  `splice` — an unbracketed element whose kind is a
 *  sequence — flows into the row: its record's
 *  elements are copied in, in order, as the value
 *  stage splices them. A bracketed element, and any
 *  element of another kind, is stored whole. A `!_`
 *  element drops out, spliced or not (V3), and a row
 *  of no elements is `!_` (R84). Leaves the pair
 *  (address, present). */
function buildSeqSplice(
  e: FnEmit,
  temps: readonly { v: number; f: number }[],
  splice: readonly boolean[],
): void {
  // Count first (a spliced element contributes its
  // record's length), then allocate the exact node.
  const count = allocLocal(e, "i64");
  e.out.push(0x42, 0x00, 0x21, ...uleb(count)); // count = 0
  temps.forEach((t, j) => {
    e.out.push(0x20, ...uleb(t.f), 0x04, 0x40); // if the element is present
    if (!(splice[j] as boolean)) {
      e.out.push(0x20, ...uleb(count), 0x42, 0x01, 0x7c, 0x21, ...uleb(count)); // count += 1
    } else {
      e.out.push(0x20, ...uleb(count), 0x20, ...uleb(t.v), 0x29, 0x03, 0x00, 0x7c, 0x21, ...uleb(count)); // count += its length
    }
    e.out.push(0x0b); // end if
  });
  const ptr = emitHeapAlloc(e, [0x20, ...uleb(count), 0x42, 0x01, 0x7c, 0x42, 0x08, 0x7e]); // (1 + count) * 8
  const idx = allocLocal(e, "i64");
  e.out.push(0x42, 0x00, 0x21, ...uleb(idx)); // idx = 0
  temps.forEach((t, j) => {
    e.out.push(0x20, ...uleb(t.f), 0x04, 0x40); // if the element is present
    if (!(splice[j] as boolean)) {
      pushSlotAddr(e, ptr, [0x20, ...uleb(idx)]);
      e.out.push(0x20, ...uleb(t.v), 0x37, 0x03, 0x00); // i64.store
      e.out.push(0x20, ...uleb(idx), 0x42, 0x01, 0x7c, 0x21, ...uleb(idx)); // idx += 1
    } else {
      const src = allocLocal(e, "i64");
      const len = allocLocal(e, "i64");
      const i = allocLocal(e, "i64");
      const val = allocLocal(e, "i64");
      e.out.push(0x20, ...uleb(t.v), 0x21, ...uleb(src)); // src = the element's record
      e.out.push(0x20, ...uleb(src), 0x29, 0x03, 0x00, 0x21, ...uleb(len)); // len = its length slot
      e.out.push(0x42, 0x00, 0x21, ...uleb(i)); // i = 0
      e.out.push(0x02, 0x40, 0x03, 0x40); // block { loop {
      e.out.push(0x20, ...uleb(i), 0x20, ...uleb(len), 0x59, 0x0d, 0x01); // if i >= len, br out
      pushSlotAddr(e, src, [0x20, ...uleb(i)]);
      e.out.push(0x29, 0x03, 0x00, 0x21, ...uleb(val)); // val = src[i]
      pushSlotAddr(e, ptr, [0x20, ...uleb(idx)]);
      e.out.push(0x20, ...uleb(val), 0x37, 0x03, 0x00); // store it at the row's next slot
      e.out.push(0x20, ...uleb(idx), 0x42, 0x01, 0x7c, 0x21, ...uleb(idx)); // idx += 1
      e.out.push(0x20, ...uleb(i), 0x42, 0x01, 0x7c, 0x21, ...uleb(i)); // i += 1
      e.out.push(0x0c, 0x00); // br loop
      e.out.push(0x0b, 0x0b); // end loop, end block
    }
    e.out.push(0x0b); // end if
  });
  e.out.push(0x20, ...uleb(ptr), 0x20, ...uleb(count), 0x37, 0x03, 0x00); // store the length
  e.out.push(0x20, ...uleb(ptr)); // the address (already i64)
  e.out.push(0x20, ...uleb(count), 0x42, 0x00, 0x55); // present = count > 0
}

/** Build a structure record from field pairs, in
 *  written order, and leave its pair: slot 0 is the
 *  field count, then each kept field's (value, flag)
 *  — a field whose value is `!_` is not in the
 *  structure (ruling, 2026-12-06) and never reaches
 *  this builder. The record's address is the pair's
 *  value; the pair is always present. */
function buildStruct(e: FnEmit, temps: readonly { v: number; f: number }[]): void {
  const ptr = emitHeapAlloc(e, [0x42, ...sleb(BigInt(8 * (1 + 2 * temps.length)))]);
  const storeAt = (slot: number, valueBytes: number[]): void => {
    e.out.push(0x20, ...uleb(ptr));
    if (slot > 0) e.out.push(0x42, ...sleb(BigInt(slot * 8)), 0x7c);
    e.out.push(...valueBytes, 0x37, 0x03, 0x00); // i64.store
  };
  storeAt(0, [0x42, ...sleb(BigInt(temps.length))]); // slot 0 = the field count
  temps.forEach((t, i) => {
    storeAt(1 + 2 * i, [0x20, ...uleb(t.v)]);
    storeAt(2 + 2 * i, [0x20, ...uleb(t.f), 0xad]); // the flag, as an i64 word
  });
  e.out.push(0x20, ...uleb(ptr), 0x41, 0x01); // (address, present)
}

/** Copy a run of a sequence record's elements into a
 *  fresh record: from `start`, `count` elements,
 *  stepping by `step` (all i64 locals). The slice and
 *  the pattern's rest are this copy. Leaves the pair
 *  (address, present) — an empty run is `!_`. */
function emitSeqCopy(e: FnEmit, srcPtr: number, start: number, step: number, count: number): void {
  const n = allocLocal(e, "i64");
  // n = max(count, 0): a negative count copies nothing
  e.out.push(0x42, 0x00, 0x20, ...uleb(count), 0x20, ...uleb(count), 0x42, 0x00, 0x53, 0x1c, 0x01, 0x7e, 0x21, ...uleb(n));
  const ptr = emitHeapAlloc(e, [0x20, ...uleb(n), 0x42, 0x01, 0x7c, 0x42, 0x08, 0x7e]); // (1 + n) * 8
  const i = allocLocal(e, "i64");
  e.out.push(0x42, 0x00, 0x21, ...uleb(i)); // i = 0
  e.out.push(0x02, 0x40, 0x03, 0x40); // block { loop {
  e.out.push(0x20, ...uleb(i), 0x20, ...uleb(count), 0x59, 0x0d, 0x01); // if i >= count, br out
  pushSlotAddr(e, srcPtr, [
    0x20, ...uleb(start), 0x20, ...uleb(step), 0x20, ...uleb(i), 0x7e, 0x7c,
  ]);
  e.out.push(0x29, 0x03, 0x00); // i64.load
  const val = allocLocal(e, "i64");
  e.out.push(0x21, ...uleb(val));
  pushSlotAddr(e, ptr, [0x20, ...uleb(i)]);
  e.out.push(0x20, ...uleb(val), 0x37, 0x03, 0x00); // i64.store
  e.out.push(0x20, ...uleb(i), 0x42, 0x01, 0x7c, 0x21, ...uleb(i)); // i += 1
  e.out.push(0x0c, 0x00); // br loop
  e.out.push(0x0b, 0x0b); // end loop, end block
  e.out.push(0x20, ...uleb(ptr), 0x20, ...uleb(n), 0x37, 0x03, 0x00); // store the length
  e.out.push(0x20, ...uleb(ptr));
  e.out.push(0x20, ...uleb(count), 0x42, 0x00, 0x55); // present = count > 0
}

/** The whole-vessel deep copy, shared by the recursion
 *  copy rule's two payment points (a wrapper's entry
 *  copy and an uncertified tail call into a workspace
 *  definition): copy the record `srcLocal` points at,
 *  whole, and leave the copy's (address, flag) in a
 *  fresh temp pair. The flag is the copy's own
 *  presence (count > 0), as at the pattern seat. */
function emitWholeCopy(e: FnEmit, srcLocal: number): { v: number; f: number } {
  const start = allocLocal(e, "i64");
  const step = allocLocal(e, "i64");
  const count = allocLocal(e, "i64");
  e.out.push(
    0x42, 0x00, 0x21, ...uleb(start),
    0x42, 0x01, 0x21, ...uleb(step),
    0x20, ...uleb(srcLocal), 0x29, 0x03, 0x00, 0x21, ...uleb(count), // count = the record's length
  );
  const t = freshTemp(e);
  emitSeqCopy(e, srcLocal, start, step, count);
  spill(e, t);
  return t;
}

/** Evaluate argument trees for the mouths of a known
 *  target: an Int at a sequence mouth is wrapped into
 *  a sequence of one, as a scalar reads in the value
 *  stage. `seatOffset` is where these trees start in
 *  the target's mouths (0 for captured arguments).
 *  On the binding law's path (`landingSeats`), the
 *  wrap follows the seat the argument LANDS on: a
 *  certainly-`!_` tree before it binds nothing, so
 *  the argument takes the seat one earlier per such
 *  vacancy — the same landing the check judged. (The
 *  composition path keeps the written seats: there a
 *  `!_` argument stops the flow rather than shifting
 *  the rest.) */
function emitArgsFor(
  e: FnEmit,
  target: FnInfo,
  seatOffset: number,
  trees: readonly Tree[],
  landingSeats = false,
): { v: number; f: number }[] {
  const env = checkEnvOf(e);
  let vacated = 0;
  return trees.map((arg, j) => {
    const t = freshTemp(e);
    emit(e, arg);
    spill(e, t);
    const seat = target.params[seatOffset + j - vacated] ?? "int";
    if (landingSeats && certainlyVoid(arg, env)) vacated++;
    const argKind = (checkExpr(arg, env) as CheckOk).kind;
    if (seat === "seq" && (argKind === "int" || argKind === "char" || argKind === "uint")) {
      buildSeq(e, [t]);
      const w = freshTemp(e);
      spill(e, w);
      return w;
    }
    return t;
  });
}

function emitArgs(e: FnEmit, args: readonly Tree[]): { v: number; f: number }[] {
  return args.map((arg) => {
    const t = freshTemp(e);
    emit(e, arg);
    spill(e, t);
    return t;
  });
}


/** Is this argument's pair present on every run, in
 *  this frame? The release sites need it where a
 *  vanished argument could turn the call into a
 *  partial application whose delay captures the
 *  surviving argument records: releasing then
 *  would free records the delay still holds. A
 *  pattern element name can bind `!_` (a missing
 *  element), so it never guarantees presence here,
 *  whatever certainlyPresent's blunter reading says. */
function heapPresentGuaranteed(e: FnEmit, tree: Tree): boolean {
  const env = checkEnvOf(e);
  switch (tree.type) {
    case "literal":
      return !mayBeVoid(tree, env);
    case "name": {
      if (e.patternLocals.has(tree.text)) return false;
      if (e.params.has(tree.text)) return true;
      const info = e.infos.get(tree.text);
      return (
        (info?.kind === "int" || info?.kind === "seq" || info?.kind === "struct") && info.neverVoid
      );
    }
    case "bracket":
      return heapPresentGuaranteed(e, tree.inner);
    case "struct":
      return tree.fields.some((f) => heapPresentGuaranteed(e, f.value));
    case "construct":
    case "product":
      return tree.items.some((item) => heapPresentGuaranteed(e, item));
    case "lambda":
    case "compose":
    case "pointfree":
      return true;
    case "marked":
      return tree.marks.length === 1 && tree.marks[0] === "-" ? heapPresentGuaranteed(e, tree.core) : false;
    case "infix":
      return (
        (tree.op === "+" || tree.op === "-" || tree.op === "*") &&
        heapPresentGuaranteed(e, tree.left) &&
        heapPresentGuaranteed(e, tree.right)
      );
    default:
      return false;
  }
}

/** The release a call site may take, or 0. rel=1
 *  marks before the arguments (their records die
 *  with the call); rel=2 marks after them (the
 *  result is old, the arguments stand, and the
 *  captured arguments — evaluated after the mark —
 *  must themselves be scalar-or-old, or the callee
 *  could hand a fresh capture back). A site that
 *  reads a partial outcome as absent (`site`) can
 *  always release: no delay record is built there.
 *  Elsewhere the call must saturate on every run,
 *  or the partial delay would capture records the
 *  release frees. Tail calls never release: the
 *  frame is replaced, and the staging leak stands
 *  as it does in the mini convention. */
function heapSiteRel(
  e: FnEmit,
  den: ClosureDen,
  args: readonly Tree[],
  tail: boolean,
  site: boolean,
): 0 | 1 | 2 | 3 {
  if (tail) return 0;
  const rel = e.heapRel.get(den.target);
  if (rel === undefined) return 0;
  const env = checkEnvOf(e);
  const target = targetInfo(den, env);
  if (target === undefined) return 0;
  const all = [...den.caps, ...args];
  if (!site) {
    if (all.length > target.arity || !completableAt(target, all.length)) return 0;
    if (!all.every((a) => heapPresentGuaranteed(e, a))) return 0;
  }
  if (rel === 2) {
    const ctx: HeapCtx = {
      infos: e.infos, anon: e.anon, syn: e.syn, shapes: e.heapShapes,
      memo: e.heapMemo, inputs: new Set(), bound: e.boundShapes, env,
    };
    if (!den.caps.every((c) => [1, 3, 4].includes(heapShapeOf(c, ctx)))) return 0;
  }
  // Nothing to free when neither the callee nor
  // the argument/capture evaluation can allocate.
  if (!e.heapMayAlloc.has(den.target) && !all.some((a) => heapExprMayAlloc(a, e.heapMayAlloc, e.infos))) return 0;
  return rel;
}

/** Emit a saturating force of a denotation: the
 *  captured arguments first, then the added ones, in
 *  order — and only when every added argument is
 *  present. Leaves the result pair on the stack.
 *  This is the COMPOSITION channel's force: a stage
 *  is fed the flowing value, and a `!_` there stops
 *  the flow (the composition's own reading, pinned
 *  since the composition piece). Applications go
 *  through emitBindForce instead, under the binding
 *  law. With `tail`, the pair is this function's own
 *  answer: when the force happens, it replaces this
 *  raw frame with the callee's raw twin (return_call)
 *  instead of calling; when an argument is `!_` the
 *  force still answers the void pair on the stack,
 *  exactly as the plain path does. */
function emitForce(
  e: FnEmit,
  den: ClosureDen,
  argTemps: readonly { v: number; f: number }[],
  tail = false,
): void {
  const target = targetInfo(den, checkEnvOf(e)) as FnInfo;
  // A composition stage whose target is eligible
  // releases after the stage: the flowing value was
  // evaluated before the mark and stands either way;
  // a void anywhere stops the flow with no partial
  // record built, so no saturation proof is needed.
  const capCtx: HeapCtx = {
    infos: e.infos, anon: e.anon, syn: e.syn, shapes: e.heapShapes,
    memo: e.heapMemo, inputs: new Set(), bound: e.boundShapes, env: checkEnvOf(e),
  };
  const relMark = !tail && e.heapRel.has(den.target) &&
      (e.heapRel.get(den.target) !== 2 || den.caps.every((c) => [1, 3, 4].includes(heapShapeOf(c, capCtx)))) &&
      (e.heapMayAlloc.has(den.target) || den.caps.some((c) => heapExprMayAlloc(c, e.heapMayAlloc, e.infos)))
    ? emitHeapMark(e)
    : -1;
  const cseBefore = new Set(e.cse.keys());
  const capTemps = emitArgsFor(e, target, 0, den.caps);
  const r = freshTemp(e);
  if (target.defaults?.some((d) => d !== undefined) === true) {
    // A defaulted function takes (value, flag) pairs:
    // the call always happens, padded with !_ where
    // mouths are still open, and its prologue fills
    // the defaulted seats and refuses a !_ at a plain
    // one (R107).
    const all = [...capTemps, ...argTemps];
    while (all.length < target.arity) {
      const z = freshTemp(e);
      voidPair(e, z);
      all.push(z);
    }
    for (const t of all) e.out.push(0x20, ...uleb(t.v), 0x20, ...uleb(t.f));
    if (tail) {
      e.out.push(0x12, ...uleb(e.rawIndex.get(den.target) as number)); // return_call the raw twin
      return;
    }
    e.out.push(0x10, ...uleb(e.index.get(den.target) as number)); // call
    spill(e, r);
    if (relMark >= 0) {
      emitHeapReleaseResult(e, relMark, r, e.heapRel.get(den.target) === 3);
      for (const k of [...e.cse.keys()]) if (!cseBefore.has(k)) e.cse.delete(k);
    }
    load(e, r);
    return;
  }
  const flags = [...capTemps, ...argTemps];
  flags.forEach((t, i) => {
    e.out.push(0x20, ...uleb(t.f));
    if (i > 0) e.out.push(0x71); // i32.and
  });
  e.out.push(0x04, 0x40); // if
  for (const t of flags) e.out.push(0x20, ...uleb(t.v));
  if (tail) {
    e.out.push(0x12, ...uleb(e.rawIndex.get(den.target) as number)); // return_call the raw twin
    e.out.push(0x05); // else
    voidPair(e, r);
    e.out.push(0x0b); // end
    load(e, r);
    return;
  }
  e.out.push(0x10, ...uleb(e.index.get(den.target) as number)); // call
  spill(e, r);
  e.out.push(0x05); // else
  voidPair(e, r);
  e.out.push(0x0b); // end
  if (relMark >= 0) emitHeapReleaseResult(e, relMark, r, e.heapRel.get(den.target) === 3);
  load(e, r);
}

/** Emit a call under the void-argument binding law
 *  (the designer's ruling, 2026-12-05): a `!_`
 *  argument binds nothing. The present arguments
 *  are compressed, in order, over the mouths; then
 *  the mouths still open decide — every one carries
 *  a default, and the call happens with the defaults
 *  filled by the prologue; or some mouth has no
 *  default, and the answer is the function itself,
 *  a delay holding the present arguments bound.
 *  An over-count (possible when a written count
 *  above the arity compresses back within it, and
 *  the arguments in fact all stand) answers `!_` at
 *  an Int site, as a dynamic force's does.
 *  With `site`, the site reads a function value as
 *  absent (an operand, a condition, a definition's
 *  own boundary): the partial outcome is the void
 *  pair there, and no record is built for it.
 *  When no argument may be `!_`, the present count
 *  is the written count and this is the plain force
 *  it always was. (Composition keeps its own force:
 *  a `!_` in its flow stops the flow — a separate
 *  channel, in emitForce.) */
function emitBindForce(
  e: FnEmit,
  den: ClosureDen,
  args: readonly Tree[],
  argTemps: readonly { v: number; f: number }[],
  tail = false,
  site = false,
  verbatim = false,
): void {
  const env = checkEnvOf(e);
  const target = targetInfo(den, env) as FnInfo;
  const capTemps = emitArgsFor(e, target, 0, den.caps, true);
  const all = [...capTemps, ...argTemps];
  const total = all.length;
  const pairTaking = target.defaults?.some((d) => d !== undefined) === true;
  const r = freshTemp(e);
  let voidable = 0;
  for (const t of [...den.caps, ...args]) if (argMayBeVoid(t, env)) voidable++;
  // The call, with the bound mouths standing in
  // temps: a pair-taking target is padded with the
  // void pair over the mouths still open (all of
  // them defaulted — completableAt decided), and
  // its prologue fills them; a value-taking target
  // is saturated by the count itself. The outcome
  // is spilled into r (a tail call returns directly
  // and never reaches the spill).
  // The recursion copy rule's site certification: a
  // tail call emitted from the target's own body,
  // carrying no captured arguments, whose arguments
  // all land statically (none may be void — the
  // positional landing is then exact), and whose
  // argument at the workspace mouth is the recursion's
  // own lineage (or a fresh-born value, by the
  // harvest), hands the workspace over without
  // copying. The argument tree must be a node of the
  // definition's own tree: a substituted body inlined
  // into this frame speaks for its own definition,
  // whose calls are not this recursion's self-calls.
  // An argument that never mentions the workspace
  // binding may also hand over when it is a birth
  // private to the recursion (the shallow condition,
  // see privTree): its value cannot be derived from
  // the workspace, and no identifier outside the
  // recursion reaches it.
  const recCertified = (m: number): boolean => {
    if (e.defName !== den.target || den.caps.length > 0) return false;
    if (voidable !== 0) return false;
    const w = e.recWorkspace.get(den.target)?.get(m);
    const a = args[m];
    if (w === undefined || a === undefined || !e.selfNodes.has(a)) return false;
    if (!treeMentions(a, w)) {
      if (feederFresh(a, env)) return true;
      const privates = e.recPrivates.get(den.target)?.get(m);
      return privates !== undefined && privates.size > 0 && privTree(a, privates, e.infos, e.deriv, new Set());
    }
    return linTree(a, w, e.infos, e.deriv, new Set());
  };
  const callInto = (temps: readonly { v: number; f: number }[]): void => {
    let use = temps;
    // A call that enters the raw twin directly — a
    // tail call, or a certified verbatim self-call —
    // passes the wrapper by: where the target keeps a
    // workspace mouth and this site is not certified
    // for it, the one copy is paid here, at the mouth,
    // before the twin is entered.
    const recMap = e.recWorkspace.get(den.target);
    if (recMap !== undefined && (tail || (verbatim && e.defName === den.target))) {
      use = temps.map((t, k) => {
        // Certification speaks about the written
        // arguments; it transfers only when the
        // landing is the full positional one (a
        // compressed landing shifts the values).
        if (!recMap.has(k) || (temps.length === total && recCertified(k))) return t;
        const c = emitWholeCopy(e, t.v);
        // The copy stands in the caller's pair: its
        // flag is the caller's own, exactly as the
        // prologue's copy stood in the caller's
        // argument.
        e.out.push(0x20, ...uleb(t.f), 0x21, ...uleb(c.f));
        return c;
      });
    }
    if (pairTaking) {
      const padded = [...use];
      while (padded.length < target.arity) {
        const z = freshTemp(e);
        voidPair(e, z);
        padded.push(z);
      }
      for (const t of padded) e.out.push(0x20, ...uleb(t.v), 0x20, ...uleb(t.f));
    } else {
      for (const t of use) e.out.push(0x20, ...uleb(t.v));
    }
    if (tail) {
      e.out.push(0x12, ...uleb(e.rawIndex.get(den.target) as number)); // return_call the raw twin
      return;
    }
    if (verbatim && recMap !== undefined && e.defName === den.target) {
      // A verbatim self-call (its pair flows to the
      // enclosing answer exactly — a taken branch
      // arm's pair included, !_ and all) enters the raw
      // twin by a plain call: the workspace is handed
      // over, and the boundary stays owned by the
      // outermost wrapper, under which this frame
      // already stands.
      e.out.push(0x10, ...uleb(e.rawIndex.get(den.target) as number)); // call the raw twin
      spill(e, r);
      return;
    }
    e.out.push(0x10, ...uleb(e.index.get(den.target) as number)); // call
    spill(e, r);
  };
  // The general path: compress the pairs into slots
  // on the delay stack, counting the present ones;
  // the count then chooses the outcome, one branch
  // per count. Every outcome is spilled into r.
  const emitCompressed = (): void => {
    const slots = allocDelay(e, [0x42, ...sleb(BigInt(total * 8))]);
    const kLocal = allocLocal(e, "i64");
    e.out.push(0x42, 0x00, 0x21, ...uleb(kLocal)); // k = 0
    for (const t of all) {
      e.out.push(0x20, ...uleb(t.f), 0x04, 0x40); // if the argument is present
      e.out.push(0x20, ...uleb(slots), 0x20, ...uleb(kLocal), 0x42, 0x08, 0x7e, 0x7c); // slots + k*8
      e.out.push(0x20, ...uleb(t.v), 0x37, 0x03, 0x00); // i64.store
      e.out.push(0x20, ...uleb(kLocal), 0x42, 0x01, 0x7c, 0x21, ...uleb(kLocal)); // k += 1
      e.out.push(0x0b); // end if
    }
    const slotTemps = (count: number): { v: number; f: number }[] => {
      const temps: { v: number; f: number }[] = [];
      for (let i = 0; i < count; i++) {
        const t = freshTemp(e);
        loadSlot(e, slots, i);
        e.out.push(0x21, ...uleb(t.v), 0x41, 0x01, 0x21, ...uleb(t.f));
        temps.push(t);
      }
      return temps;
    };
    e.out.push(0x02, 0x40); // block
    for (let k = total; k >= 0; k--) {
      e.out.push(0x20, ...uleb(kLocal), 0x42, ...sleb(BigInt(k)), 0x51, 0x04, 0x40); // if kLocal == k (i64.eq)
      if (k > target.arity) {
        voidPair(e, r);
      } else if (completableAt(target, k)) {
        callInto(slotTemps(k));
      } else if (site) {
        voidPair(e, r);
      } else {
        buildRecord(e, den, slotTemps(k).map((t) => t.v), 0);
        spill(e, r);
      }
      e.out.push(0x0c, 0x01); // br out of the block
      e.out.push(0x0b); // end if
    }
    e.out.push(0x0b); // end block
  };
  if (voidable === 0) {
    // The present count should be the written count.
    if (total > target.arity) {
      voidPair(e, r);
      load(e, r);
      return;
    }
    if (!completableAt(target, total)) {
      buildRecord(e, den, all.map((t) => t.v), 0);
      return;
    }
    if (pairTaking) {
      // The prologue is driven by the pairs' own
      // flags, so the call is safe as it stands.
      callInto(all);
      load(e, r);
      return;
    }
    // A value-taking target reads its arguments as
    // values, so a pair that is `!_` despite the
    // static judgment must not enter the body: the
    // pairs' own flags guard the call, and a `!_`
    // among them falls into the compression below.
    e.out.push(0x02, 0x40); // block
    all.forEach((t, i) => {
      e.out.push(0x20, ...uleb(t.f));
      if (i > 0) e.out.push(0x71); // i32.and
    });
    if (all.length === 0) e.out.push(0x41, 0x01);
    e.out.push(0x04, 0x40); // if every argument is present
    callInto(all);
    e.out.push(0x0c, 0x01); // br out of the block
    e.out.push(0x0b); // end if
    emitCompressed();
    e.out.push(0x0b); // end block
    load(e, r);
    return;
  }
  emitCompressed();
  load(e, r);
}

/** Emit the instructions computing a tree's pair.
 *  With `tail`, the pair the tree computes is the
 *  function's own answer, flowing verbatim to its
 *  return: a call standing here may replace this
 *  raw frame with the callee's (return_call). The
 *  caller passes tail only where that flow already
 *  holds — a body root, a block's default row, a
 *  taken branch arm (branch-void-no-fallthrough) —
 *  or where tailEligible has proven the tree can
 *  never answer `!_` (a procedure's last row). */
/** The CSE keys worth caching across a set of trees
 *  read as one scope (one expression, or a branch
 *  row's condition and arm together): get-over-
 *  projection and name-get keys occurring at least
 *  twice, plus projection keys whose single bare
 *  occurrence stands beside a get occurrence. */
function cseWantedOf(e: FnEmit, trees: readonly unknown[]): { wanted: Set<string>; bareWanted: Set<string> } {
  const counts = new Map<string, number>();
  const bare = new Map<string, number>();
  const scan = (t: unknown): void => {
    if (t === null || typeof t !== "object") return;
    const node = t as Tree;
    if (node.type === "infix" && node.op === "'") {
      const left = node.left.type === "bracket" ? node.left.inner : node.left;
      if (left.type === "apply" && left.fn.type === "name" && left.arg.type === "name" && e.projFns.has(left.fn.text)) {
        const k = `proj:${left.fn.text}:${left.arg.text}`;
        counts.set(k, (counts.get(k) ?? 0) + 1);
        scan(node.right);
        return;
      }
      if (node.left.type === "name") {
        const k = staticKey(node.right);
        if (k !== undefined && k.kind === "pos") {
          const key = `get:${node.left.text}:${k.at}`;
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
      }
    } else if (
      node.type === "apply" && node.fn.type === "name" && node.arg.type === "name" && e.projFns.has(node.fn.text)
    ) {
      const k = `proj:${node.fn.text}:${node.arg.text}`;
      bare.set(k, (bare.get(k) ?? 0) + 1);
      return;
    }
    for (const v of Object.values(node)) {
      if (Array.isArray(v)) for (const i of v) scan(i);
      else scan(v);
    }
  };
  for (const t of trees) scan(t);
  const wanted = new Set([...counts].filter(([, n]) => n >= 2).map(([k]) => k));
  const bareWanted = new Set<string>();
  for (const [k, n] of bare) {
    if (n === 1 && (counts.get(k) ?? 0) >= 1) {
      wanted.add(k);
      bareWanted.add(k);
    }
  }
  return { wanted, bareWanted };
}

function emit(e: FnEmit, tree: Tree, tail = false, site = false, verbatim = false): void {
  if (e.cseDepth === 0) {
    e.cse.clear();
    const { wanted, bareWanted } = cseWantedOf(e, [tree]);
    e.cseWanted = wanted;
    e.cseBareWanted = bareWanted;
  }
  // Projection CSE, first form: a get over a pure
  // projection call on a name — (headC cell) ' 1 and
  // (headC cell) ' 5 share the one vessel. The vessel
  // is read only through gets here, never answered
  // as a value, so its identity is unobservable.
  if (tree.type === "infix" && tree.op === "'") {
    const left = tree.left.type === "bracket" ? tree.left.inner : tree.left;
    if (left.type === "apply" && left.fn.type === "name" && left.arg.type === "name" && e.projFns.has(left.fn.text) && staticKey(tree.right) !== undefined && e.cseWanted.has(`proj:${left.fn.text}:${left.arg.text}`)) {
      const key = `proj:${left.fn.text}:${left.arg.text}`;
      let t = e.cse.get(key);
      if (t === undefined) {
        t = freshTemp(e);
        e.cseDepth++;
        try { emitTree(e, left); } finally { e.cseDepth--; }
        spill(e, t);
        e.cse.set(key, t);
      }
      e.cseDepth++;
      try { emitGet(e, tree, t); } finally { e.cseDepth--; }
      return;
    }
    // Second form: a position get on a name — the
    // pair is a word and a flag, and a repeated load
    // of the same slot answers the same word, scalar
    // or vessel pointer alike, so sharing it is
    // invisible. Address and closure targets stay
    // out: an address read can observe a write, and
    // a closure get is not a slot load.
    if (tree.left.type === "name" && (e.params.has(tree.left.text) || e.patternLocals.has(tree.left.text))) {
      const k = staticKey(tree.right);
      if (k !== undefined && k.kind === "pos") {
        const c = checkExpr(tree.left, checkEnvOf(e));
        if (!("reason" in c) && c.kind !== "addr" && c.kind !== "closure") {
          const key = `get:${tree.left.text}:${k.at}`;
          if (!e.cseWanted.has(key)) { e.cseDepth++; try { emitGet(e, tree); } finally { e.cseDepth--; } return; }
          const hit = e.cse.get(key);
          if (hit !== undefined) { load(e, hit); return; }
          const t = freshTemp(e);
          e.cseDepth++;
          try { emitGet(e, tree); } finally { e.cseDepth--; }
          spill(e, t);
          e.cse.set(key, t);
          load(e, t);
          return;
        }
      }
    }
  }
  // Third form: the single bare projection beside a
  // get occurrence (the branch-row shape: the
  // condition reads (tailC cell) ' 1, the arm passes
  // tailC cell on). One copy escapes as a value, so
  // loading the vessel the get computed — or
  // computing it here for the get to read — cannot
  // be observed by identity. Tail position keeps
  // its return_call and does not share.
  if (
    !tail && tree.type === "apply" && tree.fn.type === "name" && tree.arg.type === "name" &&
    e.projFns.has(tree.fn.text) && e.cseBareWanted.has(`proj:${tree.fn.text}:${tree.arg.text}`)
  ) {
    const key = `proj:${tree.fn.text}:${tree.arg.text}`;
    const hit = e.cse.get(key);
    if (hit !== undefined) { load(e, hit); return; }
    const t = freshTemp(e);
    e.cseDepth++;
    try { emitTree(e, tree, false, site, verbatim); } finally { e.cseDepth--; }
    spill(e, t);
    e.cse.set(key, t);
    load(e, t);
    return;
  }
  e.cseDepth++;
  try { emitTree(e, tree, tail, site, verbatim); } finally { e.cseDepth--; }
}

function emitTree(e: FnEmit, tree: Tree, tail = false, site = false, verbatim = false): void {
  const env: CheckEnv = checkEnvOf(e);
  switch (tree.type) {
    case "literal": {
      const addrLit = addrOfLiteral(tree.text);
      if (addrLit !== undefined) {
        // An address is an unsigned word; its i64.const
        // is the same bits read as a signed word.
        const bits = addrLit.at >= 2n ** 63n ? addrLit.at - 2n ** 64n : addrLit.at;
        e.out.push(0x42, ...sleb(bits), 0x41, 0x01); // the address, present
        return;
      }
      if (tree.text.startsWith("-") && addrOfLiteral(tree.text.slice(1)) !== undefined) {
        e.out.push(0x42, 0x00, 0x41, 0x00); // a negated address: !_
        return;
      }
      if (tree.text.startsWith("\\")) {
        // A char literal: its code point, present.
        const code = tree.text.slice(1).codePointAt(0) as number;
        e.out.push(0x42, ...sleb(BigInt(code)), 0x41, 0x01);
        return;
      }
      const charLit = charCodeOfLiteral(tree.text);
      if (charLit !== undefined) {
        // A `0u` literal: the code point, present (the
        // signed spelling is the Int past the code).
        const v = charLit.signed ? -charLit.code : charLit.code;
        e.out.push(0x42, ...sleb(v), 0x41, 0x01);
        return;
      }
      const uintLit = uintOfLiteral(tree.text);
      if (uintLit !== undefined) {
        // A `0r` / `0b` literal: the word itself, as the
        // signed word of the same bits.
        const bits = uintLit >= 2n ** 63n ? uintLit - 2n ** 64n : uintLit;
        e.out.push(0x42, ...sleb(bits), 0x41, 0x01);
        return;
      }
      if (tree.text.startsWith("`")) {
        // A string is a List of chars: a sequence
        // record of the chars' code points, in order.
        const temps = [...tree.text.slice(1, -1)].map((ch) => {
          const t = freshTemp(e);
          setPair(e, t, [0x42, ...sleb(BigInt(ch.codePointAt(0) as number))], [0x41, 0x01]);
          return t;
        });
        buildSeq(e, temps);
        return;
      }
      e.out.push(0x42, ...sleb(BigInt(tree.text)), 0x41, 0x01); // i64.const, present
      return;
    }
    case "void":
      // The literal `!_`: the void pair itself.
      e.out.push(0x42, 0x00, 0x41, 0x00);
      return;
    case "name": {
      const pl = e.patternLocals.get(tree.text);
      if (pl !== undefined) {
        e.out.push(0x20, ...uleb(pl.v), 0x20, ...uleb(pl.f)); // the projected pair
        return;
      }
      const local = e.params.get(tree.text);
      if (local !== undefined) {
        const flagLocal = e.paramFlags.get(tree.text);
        if (flagLocal !== undefined) {
          e.out.push(0x20, ...uleb(local), 0x20, ...uleb(flagLocal)); // the passed pair
        } else {
          e.out.push(0x20, ...uleb(local), 0x41, 0x01); // local.get, present
        }
        return;
      }
      const info = e.infos.get(tree.text);
      if (info?.kind === "fn") {
        buildRecord(e, { target: tree.text, caps: [] }, [], 0); // the function as a delay
        return;
      }
      const sub = tail ? undefined : e.subst.get(tree.text);
      if (
        sub !== undefined &&
        ![...sub.refs].some(
          (n) => e.params.has(n) || e.patternLocals.has(n) || e.paramFlags.has(n),
        )
      ) {
        // A substituted reference: the definition's
        // body, emitted here. The snapshot is copied,
        // which for a scalar word is the sharing
        // reading itself. A reference in tail
        // position, and one whose frame binds a name
        // the body mentions, keeps the cell's path
        // below.
        emit(e, sub.tree, false);
        return;
      }
      if (tail) {
        // A shared value definition is entered through
        // its wrapper even in tail position: the pair
        // the wrapper answers is the raw twin's own,
        // read from the cell once it stands.
        const target = e.memoCells.has(tree.text)
          ? (e.index.get(tree.text) as number)
          : (e.rawIndex.get(tree.text) as number);
        e.out.push(0x12, ...uleb(target)); // return_call
      } else if (e.heapGetter.has(tree.text)) {
        // An eligible getter: mark before the call,
        // release after — the computation's garbage
        // dies, a memoized record stands pinned.
        const mark = emitHeapMark(e);
        e.out.push(0x10, ...uleb(e.index.get(tree.text) as number)); // call (leaves a pair)
        const r = freshTemp(e);
        spill(e, r);
        emitHeapReleaseResult(e, mark, r, e.heapGetterPin.has(tree.text));
        load(e, r);
      } else {
        e.out.push(0x10, ...uleb(e.index.get(tree.text) as number)); // call (leaves a pair)
      }
      return;
    }
    case "bracket":
      if (tree.inner.type === "construct") {
        // A vessel: the row inside is stored whole,
        // element by element, with no splicing.
        const temps = emitArgs(e, tree.inner.items);
        buildSeq(e, temps);
        return;
      }
      emit(e, tree.inner, tail, site, verbatim);
      return;
    case "lambda":
    case "compose": {
      const den = liftDen(tree, env) as ClosureDen;
      buildRecord(e, den, [], 0);
      return;
    }
    case "marked": {
      const head = tree.marks[0];
      if (tree.marks.length === 1 && head === "-") {
        const cc = checkExpr(tree.core, checkEnvOf(e));
        if (!("reason" in cc) && cc.kind === "addr") {
          // No arrow out of an address: the answer is
          // a carried !_.
          const a = freshTemp(e);
          emit(e, tree.core);
          spill(e, a);
          const r = freshTemp(e);
          voidPair(e, r);
          load(e, r);
          return;
        }
        const a = freshTemp(e);
        emit(e, tree.core);
        spill(e, a);
        const r = freshTemp(e);
        const negSeq = emitEitherSeq(e, tree.core, cc, a);
        if (!("reason" in cc) && cc.kind === "int") {
          // A pure number's negation rides the FPU
          // with the rest of its arithmetic: convert,
          // f64.neg, saturate back.
          e.out.push(
            0x20, ...uleb(a.v), 0xb9, // f64.convert_i64_s
            0x9a, // f64.neg
            0xfc, 0x06, // i64.trunc_sat_f64_s
            0x21, ...uleb(r.v),
          );
        } else {
          // A char's negation is a word operation:
          // 0 - a on the integer unit.
          e.out.push(0x42, 0x00, 0x20, ...uleb(a.v), 0x7d, 0x21, ...uleb(r.v)); // 0 - a
        }
        e.out.push(0x20, ...uleb(a.f));
        if (negSeq !== undefined) e.out.push(0x20, ...uleb(negSeq), 0x45, 0x71); // and no record stands there
        e.out.push(0x21, ...uleb(r.f));
        load(e, r);
        return;
      }
      if (tree.marks.length === 1 && head === "!!") {
        const cc = checkExpr(tree.core, checkEnvOf(e));
        const a = freshTemp(e);
        emit(e, tree.core);
        spill(e, a);
        const r = freshTemp(e);
        const notSeq = emitEitherSeq(e, tree.core, cc, a);
        e.out.push(0x20, ...uleb(a.v), 0x42, 0x7f, 0x85, 0x21, ...uleb(r.v)); // a xor -1 (i64.xor)
        e.out.push(0x20, ...uleb(a.f));
        if (notSeq !== undefined) e.out.push(0x20, ...uleb(notSeq), 0x45, 0x71);
        e.out.push(0x21, ...uleb(r.f));
        load(e, r);
        return;
      }
      if (head === "$" || head === "@") {
        const den = markedDen(tree.marks, tree.core, env);
        if (!("reason" in den)) {
          const capTemps = emitArgs(e, den.caps);
          buildRecordCompressed(e, den, capTemps, head === "$" ? 1 : 0);
          return;
        }
        // A function input under the marks: a copy of
        // its record, addressed when `$` is outermost.
        const name = bareName(tree.core) as string;
        const a = freshTemp(e);
        e.out.push(0x20, ...uleb(e.params.get(name) as number), 0x41, 0x01);
        spill(e, a);
        emitCopyRecord(e, a.v, head === "$" ? 1 : 0);
        return;
      }
      throw new Error("emit called outside the slice");
    }
    case "construct": {
      const temps = emitArgs(e, tree.items);
      const env = checkEnvOf(e);
      const splice = tree.items.map(
        (item) => (checkExpr(item, env) as CheckOk).kind === "seq",
      );
      buildSeqSplice(e, temps, splice);
      return;
    }
    case "product": {
      const temps = emitArgs(e, tree.items);
      buildSeq(e, temps);
      return;
    }
    case "struct": {
      // The record holds the fields the checker kept:
      // a certainly-!_ field is not in the structure
      // (ruling, 2026-12-06), and a structure whose
      // fields all drop answers !_ itself.
      const env = checkEnvOf(e);
      const kept = tree.fields.filter((f) => fieldPresence(f.value, env) !== "drops");
      if (kept.length === 0) {
        e.out.push(0x42, 0x00, 0x41, 0x00); // (0, absent): !_
        return;
      }
      const temps = emitArgs(e, kept.map((f) => f.value));
      buildStruct(e, temps);
      return;
    }
    case "infix":
      if (tree.op === "'") {
        emitGet(e, tree);
        return;
      }
      emitInfix(e, tree);
      return;
    case "apply": {
      const { head, args: rawArgs } = spine(tree);
      if (isFoldHead(head)) {
        emitFold(e, (head as Extract<Tree, { type: "bracket" }>).inner as Extract<Tree, { type: "pointfree" }>, rawArgs[0] as Tree);
        return;
      }
      const runApply = (den: ClosureDen, args: Tree[]): void => {
        const rel = heapSiteRel(e, den, args, tail, site);
        if (rel === 0) {
          finishApply(e, den, args, emitArgs(e, args), tail, site, verbatim);
          return;
        }
        // rel=1 marks before the arguments; rel=2
        // after them, so the argument records stand.
        const mark = rel === 1 || rel === 3 ? emitHeapMark(e) : 0;
        // A projection-CSE vessel first computed
        // inside the release segment (in an argument
        // or a capture) is freed by the release, so
        // its cache entry must not serve a later
        // occurrence: drop entries created here and
        // let the later occurrence recompute. Entries
        // standing before the mark survive release
        // and keep serving.
        const cseBefore = new Set(e.cse.keys());
        const argTemps = emitArgs(e, args);
        const mark2 = rel === 2 ? emitHeapMark(e) : mark;
        finishApply(e, den, args, argTemps, false, site, verbatim);
        const r = freshTemp(e);
        spill(e, r);
        emitHeapReleaseResult(e, mark2, r, rel === 3);
        for (const k of [...e.cse.keys()]) if (!cseBefore.has(k)) e.cse.delete(k);
        load(e, r);
      };
      if (head.type === "name") {
        const den = denOfName(head.text, env) as ClosureDen;
        runApply(den, spreadArgs(den, rawArgs, env));
        return;
      }
      if (head.type === "marked" && (head.marks[0] === "@" || head.marks[0] === "$")) {
        const den = markedDen(head.marks, head.core, env);
        if (!("reason" in den)) {
          runApply(den, spreadArgs(den, rawArgs, env));
          return;
        }
        const args = expandArgs(rawArgs);
        const argTemps = emitArgs(e, args);
        // Forcing a function input or a delay read from
        // somewhere: read its record back. A plain `@`
        // takes an address (checked); `@$` already
        // holds the function itself.
        const a = freshTemp(e);
        emit(e, head.core);
        spill(e, a);
        emitDynamicForce(e, a.v, argTemps, head.marks.length === 1 && head.marks[0] === "@");
        return;
      }
      if (head.type === "bracket" || head.type === "compose" || head.type === "lambda") {
        const inner = checkExpr(head, env) as { kind: "closure"; den: ClosureDen };
        runApply(inner.den, spreadArgs(inner.den, rawArgs, env));
        return;
      }
      throw new Error("emit called outside the slice");
    }
    default:
      throw new Error("emit called outside the slice");
  }
}

/** The tail of an application: the force under the
 *  binding law (emitBindForce) — saturating calls,
 *  undershooting captures the present arguments
 *  into a new delay, behind the ones already
 *  captured. With `site`, a partial outcome reads
 *  as absent instead of answering the delay. */
function finishApply(
  e: FnEmit,
  den: ClosureDen,
  args: readonly Tree[],
  argTemps: readonly { v: number; f: number }[],
  tail = false,
  site = false,
  verbatim = false,
): void {
  const target = targetInfo(den, checkEnvOf(e)) as FnInfo;
  const env = checkEnvOf(e);
  // A scalar at a sequence mouth is wrapped into a
  // sequence of one, as a scalar reads. The mouth is
  // the one the argument LANDS on: the captures and
  // the arguments before it that are certainly `!_`
  // bind nothing, so it lands one seat earlier per
  // such vacancy — the landing the check judged.
  let vacated = 0;
  for (const cap of den.caps) if (certainlyVoid(cap, env)) vacated++;
  const wrapped = argTemps.map((t, j) => {
    const seat = target.params[den.caps.length + j - vacated] ?? "int";
    if (certainlyVoid(args[j] as Tree, env)) vacated++;
    const argCheck = checkExpr(args[j] as Tree, env) as CheckOk;
    const argKind = argCheck.kind;
    if (seat === "seq" && (argKind === "int" || argKind === "char" || argKind === "uint")) {
      // An either/unknown word may already be the
      // record the seat reads: wrapping it again
      // would bury it one vessel deep (the seat's
      // get then answers !_ where the value stage
      // answers the element). Read the word: a
      // record passes as it stands, a scalar wraps.
      const isSeq = emitEitherSeq(e, args[j] as Tree, argCheck, t);
      if (isSeq === undefined) {
        buildSeq(e, [t]);
        const w = freshTemp(e);
        spill(e, w);
        return w;
      }
      const w = freshTemp(e);
      e.out.push(0x20, ...uleb(isSeq), 0x04, 0x40); // if a record stands there
      load(e, t);
      spill(e, w);
      e.out.push(0x05); // else the scalar wraps
      buildSeq(e, [t]);
      spill(e, w);
      e.out.push(0x0b); // end if
      return w;
    }
    return t;
  });
  emitBindForce(e, den, args, wrapped, tail, site, verbatim);
}

/** A composition's body: the parameters feed the
 *  first stage, and each stage's pair flows into the
 *  next. A void anywhere stops the flow (a function
 *  is what the interpreter would hold there, and at
 *  this slice's sites it reads as !_). */
function emitComposeChain(
  e: FnEmit,
  tree: Extract<Tree, { type: "compose" }>,
  arity: number,
  tail = false,
): void {
  const env = checkEnvOf(e);
  const dens = tree.stages.map((s) => liftDen(s, env) as ClosureDen);
  const temps: { v: number; f: number }[] = [];
  for (let i = 0; i < arity; i++) {
    const t = freshTemp(e);
    e.out.push(0x20, ...uleb(i), 0x41, 0x01); // local.get param, present
    spill(e, t);
    temps.push(t);
  }
  let cur = freshTemp(e);
  emitForce(e, dens[0] as ClosureDen, temps, tail && dens.length === 1);
  spill(e, cur);
  for (let i = 1; i < dens.length; i++) {
    const next = freshTemp(e);
    emitForce(e, dens[i] as ClosureDen, [cur], tail && i === dens.length - 1);
    spill(e, next);
    cur = next;
  }
  load(e, cur);
}

/** A block body: a procedure's rows run in order —
 *  a `!_` row ends the block with `!_` and the later
 *  rows are not read — and the last row answers. A
 *  branch block tries its branches in order: the
 *  first branch whose condition holds answers its
 *  value as it stands, `!_` included, with no
 *  fall-through (branch-void-no-fallthrough); the
 *  trailing bare row is the default, and no branch
 *  answering leaves `!_`. A branch value may itself
 *  be a block. */
function emitBlock(e: FnEmit, body: BlockBody, tail = false, verbatim = false): void {
  const rows = body.rows;
  const result = freshTemp(e);
  const ve = tail ? voidEnvOf(e) : undefined;
  voidPair(e, result);
  if (!rows.some((r) => r.type === "branch")) {
    e.out.push(0x02, 0x40); // block
    rows.forEach((row, i) => {
      if (row.type !== "row") return;
      const t = freshTemp(e);
      // Only the last row's pair leaves the block, and
      // only when it can never be !_ (a !_ row ends
      // the block with the canonical void pair, which
      // a tail call would not reproduce). A procedure
      // row is read at a site: a row answering the
      // function itself (the binding law) ends the
      // block with `!_`, as the value stage reads it.
      emit(e, row.tree, tail && i === rows.length - 1 && tailEligible(row.tree, ve as VoidEnv), true, (tail || verbatim) && i === rows.length - 1);
      spill(e, t);
      e.out.push(0x20, ...uleb(t.f), 0x45, 0x04, 0x40); // if the row is !_
      voidPair(e, result);
      e.out.push(0x0c, 0x01); // br out of the block
      e.out.push(0x0b); // end if
      setPair(e, result, [0x20, ...uleb(t.v)], [0x20, ...uleb(t.f)]);
    });
    e.out.push(0x0b); // end block
    load(e, result);
    return;
  }
  const taken = allocLocal(e, "i32");
  e.out.push(0x41, 0x00, 0x21, ...uleb(taken)); // taken = 0
  rows.forEach((row, i) => {
    e.out.push(0x20, ...uleb(taken), 0x45, 0x04, 0x40); // if not taken
    if (row.type === "row") {
      const t = freshTemp(e);
      // The default row: its pair becomes the block's
      // answer exactly as it stands — but only from
      // the trailing row, whose answer nothing after
      // it can override.
      emit(e, row.tree, tail && i === rows.length - 1, false, (tail || verbatim) && i === rows.length - 1);
      spill(e, t);
      setPair(e, result, [0x20, ...uleb(t.v)], [0x20, ...uleb(t.f)]);
    } else {
      // The condition and the arm are one CSE scope:
      // the condition is always read before the arm,
      // and both stand under the same not-taken guard,
      // so a projection or get the condition computed
      // dominates the arm. Entries made in the row do
      // not leak to later rows (the outer cache is
      // restored), and outer entries carry in.
      const savedCse = e.cse;
      const savedWanted = e.cseWanted;
      const savedBareWanted = e.cseBareWanted;
      const rowScope = cseWantedOf(e, [row.cond, row.value]);
      e.cse = new Map(savedCse);
      e.cseWanted = new Set([...savedWanted, ...rowScope.wanted]);
      e.cseBareWanted = new Set([...savedBareWanted, ...rowScope.bareWanted]);
      e.cseDepth++;
      const ct = freshTemp(e);
      // A condition is read at a site: a function
      // value there does not take the row, as the
      // value stage reads it.
      emit(e, row.cond, false, true);
      spill(e, ct);
      e.out.push(0x20, ...uleb(ct.f), 0x04, 0x40); // if the condition holds
      const vt = freshTemp(e);
      // A taken arm answers as it stands, !_ included
      // (branch-void-no-fallthrough), so its pair is
      // verbatim and its calls may tail-call without
      // a never-void proof.
      const elig = tail && tailEligible(row.value, ve as VoidEnv, true);
      // The arm's pair flows to the block's answer
      // exactly — a verbatim position for the
      // recursion copy rule's site certification,
      // whether or not a return_call is available
      // here.
      const verb = tail || verbatim;
      if (row.value.type === "block") emitBlock(e, row.value, elig, verb);
      else emit(e, row.value, elig, false, verb);
      e.cseDepth--;
      e.cse = savedCse;
      e.cseWanted = savedWanted;
      e.cseBareWanted = savedBareWanted;
      spill(e, vt);
      // Taken is taken: the arm's pair is the answer
      // even when its flag is 0 (!_), and no later
      // row is read (branch-void-no-fallthrough).
      setPair(e, result, [0x20, ...uleb(vt.v)], [0x20, ...uleb(vt.f)]);
      e.out.push(0x41, 0x01, 0x21, ...uleb(taken)); // taken = 1
      e.out.push(0x0b); // end if (condition)
    }
    e.out.push(0x0b); // end if (not taken)
  });
  load(e, result);
}

/** A get (`'`): the target's pair is spilled, and the
 *  key — a literal, read statically — picks from the
 *  sequence record. A scalar target reads as a
 *  sequence of length 1. An answer outside the
 *  sequence is `!_`. A slice stays a sequence here
 *  even at length 1, where the value stage answers
 *  the element itself. */
/** A get on a structure whose shape is known: the
 *  fields sit in the record as (value, flag) pairs,
 *  and every answer's flag is the target's own flag
 *  anded with the field's — a `!_` structure has no
 *  fields to give. Positions and slices are static:
 *  the shape fixes the count. */
function emitStructGet(
  e: FnEmit,
  key: StaticKey,
  fields: readonly { readonly name: string; readonly kind: CheckOk }[],
  t: { v: number; f: number },
): void {
  const ptr = allocLocal(e, "i64");
  e.out.push(0x20, ...uleb(t.v), 0x21, ...uleb(ptr)); // the record pointer
  const fieldPair = (i: number): { v: number; f: number } => {
    const ft = freshTemp(e);
    loadSlot(e, ptr, 1 + 2 * i);
    e.out.push(0x21, ...uleb(ft.v));
    loadSlot(e, ptr, 2 + 2 * i);
    e.out.push(0xa7, 0x20, ...uleb(t.f), 0x71, 0x21, ...uleb(ft.f)); // wrap, and the target's flag
    return ft;
  };
  const at = (raw: number): number => (raw < 0 ? fields.length + raw : raw);
  if (key.kind === "name") {
    const i = fields.findIndex((f) => f.name === key.name);
    if (i < 0) e.out.push(0x42, 0x00, 0x41, 0x00); // no such field: !_
    else load(e, fieldPair(i));
    return;
  }
  if (key.kind === "pos" || key.kind === "one") {
    const i = at(key.at);
    if (i < 0 || i >= fields.length) {
      e.out.push(0x42, 0x00, 0x41, 0x00);
      return;
    }
    if (key.kind === "pos") {
      load(e, fieldPair(i));
      return;
    }
    buildStruct(e, [fieldPair(i)]);
    e.out.push(0x20, ...uleb(t.f), 0x71); // a !_ structure slices to !_
    return;
  }
  const idx = sliceIndicesOf(fields.length, key.from, key.to);
  if (idx.length === 0) {
    e.out.push(0x42, 0x00, 0x41, 0x00);
    return;
  }
  buildStruct(e, idx.map((i) => fieldPair(i)));
  e.out.push(0x20, ...uleb(t.f), 0x71);
}

/** The prologue of a defaulted function: a `!_` at a
 *  plain mouth refuses the call (the module's
 *  reading of a vanished argument), and a `!_` at a
 *  defaulted mouth is filled by its default, read
 *  with the earlier mouths already bound (R107).
 *  Defaults fill in order, so a later default sees
 *  the filled values of the earlier ones. */
function emitDefaultsPrologue(
  e: FnEmit,
  names: readonly string[],
  defaults: readonly (Tree | undefined)[],
): void {
  names.forEach((name, i) => {
    if (defaults[i] !== undefined) return;
    const fl = e.paramFlags.get(name) as number;
    e.out.push(0x20, ...uleb(fl), 0x45, 0x04, 0x40); // if the flag is zero
    e.out.push(0x42, 0x00, 0x41, 0x00, 0x0c, 0x01); // the !_ pair, out of the body block (the epilogue balances the depth)
    e.out.push(0x0b);
  });
  names.forEach((name, i) => {
    const d = defaults[i];
    if (d === undefined) return;
    const fl = e.paramFlags.get(name) as number;
    e.out.push(0x20, ...uleb(fl), 0x45, 0x04, 0x40); // if the flag is zero
    emit(e, d);
    spill(e, { v: e.params.get(name) as number, f: fl });
    e.out.push(0x0b);
  });
}

/** A dynamic get: the key mouth's pair is read at run
 *  time. A dynamic position normalizes against the
 *  length (negative counts from the back, as a
 *  literal position does) and answers `!_` outside.
 *  A dynamic name is matched, char by char, against
 *  the statically known field names — the record
 *  itself carries no names — and answers `!_` where
 *  no field bears it. The checker has already refused
 *  the shapes this does not hold. */
/** Whether a tree's word is proved scalar by its
 *  shape alone — a literal, `!_`, an operation, a
 *  negation — so no record can stand there whatever
 *  the checker kinded it. The same reading emitGet
 *  uses for its either discrimination. */
function provedScalarTree(tree: Tree): boolean {
  if (tree.type === "bracket") return provedScalarTree(tree.inner);
  return (
    tree.type === "literal" ||
    tree.type === "void" ||
    (tree.type === "infix" && tree.op !== "'") ||
    (tree.type === "marked" && (tree.marks[0] === "-" || tree.marks[0] === "!!"))
  );
}

/** Whether an operand checked as an Int may in fact
 *  hold a record at run time: an either/unknown
 *  result (a projection's answer where scalar and
 *  record feeders join, a mixed vessel's element, a
 *  plain seat fed either) is kinded by its use, so
 *  the word itself must be read (emitIsSeqRecord)
 *  wherever an operation would otherwise read a
 *  record's address as a number, silently. */
function mayEitherOperand(tree: Tree, c: Check, env?: CheckEnv, e?: FnEmit): boolean {
  if ("reason" in c || c.kind !== "int" || provedScalarTree(tree)) return false;
  const ev = eitherEvidence;
  switch (tree.type) {
    case "name": {
      const def = e?.defName ?? eitherCurrentDef;
      const bound = def !== null && def !== undefined ? ev?.bindings.get(def)?.get(tree.text) : undefined;
      if (bound !== undefined) return bound;
      if (e !== undefined && e.patternLocals.has(tree.text)) return true;
      if (env?.params.has(tree.text) === true || (e !== undefined && e.params.has(tree.text))) {
        // A plain seat with no stated binding kind:
        // its feeders were judged at their seats, and
        // a record feeder is refused there unless it
        // arrived either — which is exactly what a
        // stated binding kind would have said. With
        // no harvest statement, the seat stands as
        // the scalar it was kinded.
        return false;
      }
      const res = ev?.results.get(tree.text);
      return res ?? true;
    }
    case "apply": {
      const { head } = spine(tree);
      if (head.type === "name" && ev?.harvested === true) {
        const res = ev.results.get(head.text);
        if (res !== undefined) return res;
      }
      return true;
    }
    case "infix": {
      // A get: the element kind decides where the
      // checker stated one; a mixed vessel's element
      // is unstated and may be a record.
      if (tree.op === "'" && env !== undefined) {
        const tc = checkExpr(tree.left, env);
        if (!("reason" in tc)) {
          if (tc.kind === "seq") return tc.elem === undefined || tc.elem.kind === "seq" || tc.elem.kind === "struct";
          if (tc.kind === "int") return mayEitherOperand(tree.left, tc, env, e);
          if (tc.kind === "char" || tc.kind === "uint" || tc.kind === "addr") return false;
        }
      }
      return true;
    }
    case "bracket":
      return mayEitherOperand(tree.inner, c, env, e);
    default:
      return true;
  }
}

/** The either discrimination for one spilled operand:
 *  an i32 local that is 1 exactly when a sequence
 *  record stands in the pair, or undefined where the
 *  operand is proved scalar and no reading is owed. */
function emitEitherSeq(
  e: FnEmit,
  tree: Tree,
  c: Check,
  t: { v: number; f: number },
): number | undefined {
  return mayEitherOperand(tree, c, checkEnvOf(e), e) ? emitIsSeqRecord(e, t) : undefined;
}

/** Whether the pair `t` holds a sequence record,
 *  read at run time: a present, 8-aligned word that
 *  is a heap node whose header slots agree with its
 *  length slot, or a host-laid record above the
 *  scratch whose length fits the memory. This is
 *  the mini stage's helperIsSeq reading, for the
 *  places the checker kinds a word by its use and
 *  the word may in fact be either — a plain pattern
 *  name binding a record element or a scalar one
 *  (headW), a get over a mixed vessel's element, an
 *  opening the harvest stated no kind for. A scalar
 *  that stands exactly on a live record's address
 *  reads as that record: the word alone cannot
 *  state its birth, and the mini stage accepts the
 *  same limit. An empty record answers false; its
 *  pair is `!_` either way, so no consumer can
 *  tell. Leaves an i32 local. */
function emitIsSeqRecord(e: FnEmit, t: { v: number; f: number }): number {
  const res = allocLocal(e, "i32");
  e.out.push(0x41, 0x00, 0x21, ...uleb(res));
  const len = allocLocal(e, "i64");
  // Heap tier: heapStart+24 <=u v <u heap top, aligned.
  e.out.push(
    0x20, ...uleb(t.f),
    0x20, ...uleb(t.v), 0x42, 0x07, 0x83, 0x50, // v & 7 == 0
    0x20, ...uleb(t.v), 0x42, ...sleb(BigInt(e.heapStart + 24)), 0x5a, // v >=u heapStart+24
    0x20, ...uleb(t.v), 0x23, 0x00, 0x54, // v <u $heap
    0x71, 0x71, 0x71, 0x04, 0x40, // if heap candidate
  );
  loadSlot(e, t.v, 0);
  e.out.push(0x21, ...uleb(len)); // len = v[0]
  const slots = allocLocal(e, "i64");
  e.out.push(0x20, ...uleb(t.v), 0x42, 0x08, 0x7d, 0x29, 0x03, 0x00, 0x21, ...uleb(slots)); // slots = header[2]
  e.out.push(
    0x20, ...uleb(len), 0x42, 0x01, 0x5a, // len >=u 1
    0x20, ...uleb(len), 0x42, ...sleb(100000000n), 0x58, // len <=u 100M
    0x20, ...uleb(slots), 0x42, ...sleb((1n << 62n) - 1n), 0x83, // slots & MASK
    0x20, ...uleb(len), 0x42, 0x01, 0x7c, 0x51, // == len + 1
    0x20, ...uleb(t.v),
    0x20, ...uleb(len), 0x42, 0x01, 0x7c, 0x42, 0x08, 0x7e, 0x7c, // v + 8*(len+1)
    0x23, 0x00, 0x58, // <=u $heap
    0x71, 0x71, 0x71, 0x04, 0x40, // if the node agrees
    0x41, 0x01, 0x21, ...uleb(res),
    0x0b, // end if
    0x05, // else: the host tier, above the scratch
  );
  const memBytes = allocLocal(e, "i64");
  e.out.push(
    0x20, ...uleb(t.f),
    0x20, ...uleb(t.v), 0x42, 0x07, 0x83, 0x50, // v & 7 == 0
    0x20, ...uleb(t.v), 0x42, ...sleb(BigInt(e.scratch)), 0x5a, // v >=u scratch
    0x71, 0x71, 0x04, 0x40, // if host candidate
  );
  e.out.push(0x3f, 0x00, 0x42, 0x10, 0x86, 0x21, ...uleb(memBytes)); // memory.size << 16
  e.out.push(
    0x20, ...uleb(t.v), 0x20, ...uleb(memBytes), 0x42, 0x08, 0x7d, 0x58, // v <=u memBytes - 8
    0x04, 0x40, // if the length slot is readable
  );
  loadSlot(e, t.v, 0);
  e.out.push(0x21, ...uleb(len));
  e.out.push(
    0x20, ...uleb(len), 0x42, 0x01, 0x5a, // len >=u 1
    0x20, ...uleb(len), 0x42, ...sleb(100000000n), 0x58, // len <=u 100M
    0x20, ...uleb(t.v),
    0x20, ...uleb(len), 0x42, 0x01, 0x7c, 0x42, 0x08, 0x7e, 0x7c, // v + 8*(len+1)
    0x20, ...uleb(memBytes), 0x58, // <=u memBytes
    0x71, 0x71, 0x04, 0x40, // if the record fits
    0x41, 0x01, 0x21, ...uleb(res),
    0x0b, // end if
    0x0b, // end if readable
    0x0b, // end if host candidate
    0x0b, // end if heap candidate
  );
  return res;
}

function emitDynGet(
  e: FnEmit,
  tree: Extract<Tree, { type: "infix" }>,
  dyn: { kind: "dynpos" | "dynname"; name: string },
): void {
  const env = checkEnvOf(e);
  const targetCheck = checkExpr(tree.left, env) as CheckOk;
  const t = freshTemp(e);
  emit(e, tree.left);
  spill(e, t);
  const keyT = freshTemp(e);
  emit(e, { type: "name", text: dyn.name });
  spill(e, keyT);
  const r = freshTemp(e);
  voidPair(e, r);
  // if the target and the key are both present
  e.out.push(0x20, ...uleb(t.f), 0x20, ...uleb(keyT.f), 0x71, 0x04, 0x40);
  if (targetCheck.kind === "struct") {
    const ptr = allocLocal(e, "i64");
    e.out.push(0x20, ...uleb(t.v), 0x21, ...uleb(ptr));
    const fieldPair = (i: number): { v: number; f: number } => {
      const ft = freshTemp(e);
      loadSlot(e, ptr, 1 + 2 * i);
      e.out.push(0x21, ...uleb(ft.v));
      loadSlot(e, ptr, 2 + 2 * i);
      e.out.push(0xa7, 0x20, ...uleb(t.f), 0x71, 0x21, ...uleb(ft.f));
      return ft;
    };
    if (dyn.kind === "dynpos") {
      const idx = allocLocal(e, "i64");
      // idx = key < 0 ? fields.length + key : key
      e.out.push(
        0x42, ...sleb(BigInt(targetCheck.fields.length)), 0x20, ...uleb(keyT.v), 0x7c,
        0x20, ...uleb(keyT.v),
        0x20, ...uleb(keyT.v), 0x42, 0x00, 0x53, // key < 0
        0x1c, 0x01, 0x7e, 0x21, ...uleb(idx),
      );
      targetCheck.fields.forEach((_, i) => {
        e.out.push(0x20, ...uleb(idx), 0x42, ...sleb(BigInt(i)), 0x51, 0x04, 0x40); // if idx == i
        const ft = fieldPair(i);
        e.out.push(0x20, ...uleb(ft.v), 0x21, ...uleb(r.v), 0x20, ...uleb(ft.f), 0x21, ...uleb(r.f));
        e.out.push(0x0b);
      });
    } else {
      const keyPtr = allocLocal(e, "i64");
      e.out.push(0x20, ...uleb(keyT.v), 0x21, ...uleb(keyPtr));
      const taken = allocLocal(e, "i32");
      e.out.push(0x41, 0x00, 0x21, ...uleb(taken));
      targetCheck.fields.forEach((field, i) => {
        const chars = [...field.name];
        // if not taken, and the key's length is the
        // field name's, and every char matches: take it.
        // Nested ifs, so no slot past the key record is
        // read before its length has spoken.
        e.out.push(0x20, ...uleb(taken), 0x45, 0x04, 0x40); // if !taken
        loadSlot(e, keyPtr, 0);
        e.out.push(0x42, ...sleb(BigInt(chars.length)), 0x51, 0x04, 0x40); // if len matches
        chars.forEach((ch, j) => {
          loadSlot(e, keyPtr, 1 + j);
          e.out.push(0x42, ...sleb(BigInt(ch.codePointAt(0) as number)), 0x51, 0x04, 0x40);
        });
        const ft = fieldPair(i);
        e.out.push(
          0x20, ...uleb(ft.v), 0x21, ...uleb(r.v),
          0x20, ...uleb(ft.f), 0x21, ...uleb(r.f),
          0x41, 0x01, 0x21, ...uleb(taken),
        );
        chars.forEach(() => e.out.push(0x0b));
        e.out.push(0x0b, 0x0b);
      });
    }
  } else if (dyn.kind === "dynname") {
    // A scalar or an address has no fields: !_ stands.
  } else {
    const emitScalarDyn = (): void => {
      // A scalar reads as a sequence of length 1:
      // position 0 or -1 is itself.
      e.out.push(
        0x20, ...uleb(keyT.v), 0x42, 0x00, 0x51,
        0x20, ...uleb(keyT.v), 0x42, 0x7f, 0x51,
        0x72, 0x04, 0x40, // if key == 0 or key == -1
      );
      e.out.push(0x20, ...uleb(t.v), 0x21, ...uleb(r.v), 0x20, ...uleb(t.f), 0x21, ...uleb(r.f));
      e.out.push(0x0b);
    };
    const emitRecordDyn = (): void => {
      // A sequence: normalize, range-check, load.
      const ptr = allocLocal(e, "i64");
      e.out.push(0x20, ...uleb(t.v), 0x21, ...uleb(ptr));
      const len = allocLocal(e, "i64");
      loadSlot(e, ptr, 0);
      e.out.push(0x21, ...uleb(len));
      const idx = allocLocal(e, "i64");
      e.out.push(
        0x20, ...uleb(len), 0x20, ...uleb(keyT.v), 0x7c,
        0x20, ...uleb(keyT.v),
        0x20, ...uleb(keyT.v), 0x42, 0x00, 0x53,
        0x1c, 0x01, 0x7e, 0x21, ...uleb(idx),
      );
      e.out.push(
        0x42, 0x00, 0x20, ...uleb(idx), 0x57, // 0 <= idx
        0x20, ...uleb(idx), 0x20, ...uleb(len), 0x53, // idx < len
        0x71, 0x04, 0x40,
      );
      pushSlotAddr(e, ptr, [0x20, ...uleb(idx)]);
      e.out.push(0x29, 0x03, 0x00, 0x21, ...uleb(r.v), 0x41, 0x01, 0x21, ...uleb(r.f));
      e.out.push(0x0b);
    };
    // The same either-word reading as emitGet: an
    // Int-kind target may hold a record, a
    // pattern-bound sequence-kind name a scalar.
    const mayEither =
      targetCheck.kind === "int" ||
      (targetCheck.kind === "seq" && tree.left.type === "name" && e.patternLocals.has(tree.left.text));
    if (!mayEither) {
      if (targetCheck.kind === "seq") emitRecordDyn();
      else emitScalarDyn();
    } else {
      const isSeq = emitIsSeqRecord(e, t);
      e.out.push(0x20, ...uleb(isSeq), 0x04, 0x40); // if a record stands there
      emitRecordDyn();
      e.out.push(0x05); // else the scalar reading
      emitScalarDyn();
      e.out.push(0x0b); // end if
    }
  }
  e.out.push(0x0b); // end if present
  load(e, r);
}

/** A get over a sequence record: a position reads
 *  the element, a one-position key or a slice copies
 *  the run. The target pair is already spilled. */
function emitRecordGet(
  e: FnEmit,
  key: Exclude<StaticKey, { kind: "name" }>,
  t: { v: number; f: number },
): void {
  const ptr = allocLocal(e, "i64");
  e.out.push(0x20, ...uleb(t.v), 0x21, ...uleb(ptr)); // the record pointer
  const len = allocLocal(e, "i64");
  loadSlot(e, ptr, 0);
  e.out.push(0x21, ...uleb(len));
  const norm = (at: number): number[] =>
    at < 0
      ? [0x20, ...uleb(len), 0x42, ...sleb(BigInt(at)), 0x7c] // len + at
      : [0x42, ...sleb(BigInt(at))];
  if (key.kind === "pos") {
    const idx = allocLocal(e, "i64");
    e.out.push(...norm(key.at), 0x21, ...uleb(idx));
    const r = freshTemp(e);
    voidPair(e, r);
    // if present and 0 <= idx < len: r = (element, 1)
    e.out.push(0x20, ...uleb(t.f), 0x04, 0x40);
    e.out.push(
      0x42, 0x00, 0x20, ...uleb(idx), 0x57, // 0 <= idx
      0x20, ...uleb(idx), 0x20, ...uleb(len), 0x53, // idx < len
      0x71, // i32.and
      0x04, 0x40, // if in range
    );
    pushSlotAddr(e, ptr, [0x20, ...uleb(idx)]);
    e.out.push(0x29, 0x03, 0x00, 0x21, ...uleb(r.v), 0x41, 0x01, 0x21, ...uleb(r.f));
    e.out.push(0x0b, 0x0b); // end ifs
    load(e, r);
    return;
  }
  // One position, or a slice: a copy of a run.
  const start = allocLocal(e, "i64");
  const step = allocLocal(e, "i64");
  const count = allocLocal(e, "i64");
  e.out.push(0x42, 0x01, 0x21, ...uleb(step), 0x42, 0x00, 0x21, ...uleb(count));
  if (key.kind === "one") {
    e.out.push(...norm(key.at), 0x21, ...uleb(start));
    // count = 1 when the target is present and start is in range
    e.out.push(
      0x20, ...uleb(t.f),
      0x42, 0x00, 0x20, ...uleb(start), 0x57,
      0x20, ...uleb(start), 0x20, ...uleb(len), 0x53,
      0x71, 0x71, 0xad, 0x21, ...uleb(count), // i64.extend_i32_u, then set
    );
  } else {
    e.out.push(...norm(key.from), 0x21, ...uleb(start));
    const end = allocLocal(e, "i64");
    if (key.to === undefined) {
      e.out.push(0x20, ...uleb(len), 0x42, 0x01, 0x7d, 0x21, ...uleb(end)); // len - 1
    } else {
      e.out.push(...norm(key.to), 0x21, ...uleb(end));
    }
    // When the target is present and start is in
    // range: walk from start toward end, in bounds.
    e.out.push(0x20, ...uleb(t.f), 0x04, 0x40); // if present
    e.out.push(
      0x42, 0x00, 0x20, ...uleb(start), 0x57,
      0x20, ...uleb(start), 0x20, ...uleb(len), 0x53,
      0x71, 0x04, 0x40, // if start in range
    );
    // step = end >= start ? 1 : -1
    e.out.push(
      0x20, ...uleb(end), 0x20, ...uleb(start), 0x59, 0x04, 0x40, // if end >= start
      0x42, 0x01, 0x21, ...uleb(step),
      0x05, // else
      0x42, 0x7f, 0x21, ...uleb(step), // -1
      0x0b, // end if
    );
    // last = step 1: min(end, len - 1); step -1: max(end, 0)
    const last = allocLocal(e, "i64");
    e.out.push(0x20, ...uleb(step), 0x42, 0x00, 0x55, 0x04, 0x40); // if step > 0
    e.out.push(
      0x20, ...uleb(end), 0x20, ...uleb(len), 0x42, 0x01, 0x7d,
      0x20, ...uleb(end), 0x20, ...uleb(len), 0x42, 0x01, 0x7d, 0x53,
      0x1c, 0x01, 0x7e, // select the smaller (typed i64 select)
      0x21, ...uleb(last),
      0x05, // else
      0x20, ...uleb(end), 0x42, 0x00,
      0x20, ...uleb(end), 0x42, 0x00, 0x55,
      0x1c, 0x01, 0x7e, // select the larger of end and 0
      0x21, ...uleb(last),
      0x0b, // end if
    );
    // count = |last - start| + 1
    e.out.push(
      0x20, ...uleb(last), 0x20, ...uleb(start), 0x7d, 0x21, ...uleb(count),
      0x20, ...uleb(count), 0x42, 0x00, 0x53, 0x04, 0x40, // if count < 0
      0x42, 0x00, 0x20, ...uleb(count), 0x7d, 0x21, ...uleb(count), // count = -count
      0x0b,
      0x20, ...uleb(count), 0x42, 0x01, 0x7c, 0x21, ...uleb(count), // count += 1
    );
    e.out.push(0x0b, 0x0b); // end ifs
  }
  emitSeqCopy(e, ptr, start, step, count);
  }

function emitGet(e: FnEmit, tree: Extract<Tree, { type: "infix" }>, pre?: { v: number; f: number }): void {
  if (tree.right.type === "unit") {
    e.out.push(0x42, 0x00, 0x41, 0x00); // the key _ is always !_
    return;
  }
  const dyn = dynKey(tree.right);
  if (dyn !== undefined) {
    emitDynGet(e, tree, dyn);
    return;
  }
  const key = staticKey(tree.right) as StaticKey;
  const env = checkEnvOf(e);
  const targetCheck = checkExpr(tree.left, env) as CheckOk;
  const targetKind = targetCheck.kind;
  const t = pre ?? freshTemp(e);
  if (pre === undefined) {
    emit(e, tree.left);
    spill(e, t);
  }
  if (targetCheck.kind === "struct") {
    emitStructGet(e, key, targetCheck.fields, t);
    return;
  }
  if (targetCheck.kind === "addr") {
    emitAddrGet(e, key, targetCheck.width, t);
    return;
  }
  if (key.kind === "name" || targetKind === "closure") {
    e.out.push(0x42, 0x00, 0x41, 0x00); // no such field: !_
    return;
  }
  const emitScalarGet = (): void => {
    // A scalar: position 0 (or -1) is itself, a slice
    // starting there includes it; anything else is !_.
    const hits = key.kind === "slice" ? key.from === 0 || key.from === -1 : key.at === 0 || key.at === -1;
    if (hits) load(e, t);
    else e.out.push(0x42, 0x00, 0x41, 0x00);
  };
  if (targetKind === "char" || targetKind === "uint") {
    emitScalarGet();
    return;
  }
  // An Int-kind target is kinded by its use, not by
  // its birth: a plain pattern name, a mixed
  // vessel's element, a projection's answer can all
  // hold a record under an Int kind (headW). A
  // sequence-kind target that is a pattern-bound
  // name can likewise hold a scalar element. Where
  // either can stand, the word itself is read
  // (emitIsSeqRecord); a target whose tree proves
  // the scalar — a literal, an operation — keeps
  // the scalar reading, and a proved sequence
  // keeps the record reading.
  const provedScalar =
    tree.left.type === "literal" ||
    tree.left.type === "void" ||
    (tree.left.type === "infix" && tree.left.op !== "'") ||
    (tree.left.type === "marked" && (tree.left.marks[0] === "-" || tree.left.marks[0] === "!!"));
  const mayEither =
    (targetKind === "int" && !provedScalar) ||
    (targetKind === "seq" && tree.left.type === "name" && e.patternLocals.has(tree.left.text));
  if (!mayEither) {
    if (targetKind === "int") emitScalarGet();
    else emitRecordGet(e, key, t);
    return;
  }
  const isSeq = emitIsSeqRecord(e, t);
  const r = freshTemp(e);
  e.out.push(0x20, ...uleb(isSeq), 0x04, 0x40); // if a record stands there
  emitRecordGet(e, key, t);
  spill(e, r);
  e.out.push(0x05); // else the scalar reading
  emitScalarGet();
  spill(e, r);
  e.out.push(0x0b); // end if
  load(e, r);
}

/** A fold over a sequence (R31): the elements are
 *  combined in order. Over a scalar, the fold answers
 *  the scalar itself. `[=]`/`[==]` answer the first
 *  element when all are equal, `!_` when not. */
function emitFold(e: FnEmit, fold: Extract<Tree, { type: "pointfree" }>, argTree: Tree): void {
  const env = checkEnvOf(e);
  const arg = freshTemp(e);
  emit(e, argTree);
  spill(e, arg);
  const argKind = (checkExpr(argTree, env) as CheckOk).kind;
  if (argKind === "char" || argKind === "uint") {
    load(e, arg);
    return;
  }
  const r = freshTemp(e);
  voidPair(e, r);
  // The either-word reading again: an Int-kind
  // argument may hold a record (a projection's
  // answer), a pattern-bound sequence-kind name a
  // scalar, and the fold answers a scalar itself
  // where the word is one.
  const mayEither =
    argKind === "int" ||
    (argKind === "seq" && argTree.type === "name" && e.patternLocals.has(argTree.text));
  if (mayEither) {
    const isSeq = emitIsSeqRecord(e, arg);
    e.out.push(0x20, ...uleb(isSeq), 0x45, 0x04, 0x40); // if no record stands there
    e.out.push(0x20, ...uleb(arg.v), 0x21, ...uleb(r.v), 0x20, ...uleb(arg.f), 0x21, ...uleb(r.f));
    e.out.push(0x05); // else the record fold
  }
    const op = fold.op;
    e.out.push(0x20, ...uleb(arg.f), 0x04, 0x40); // if the sequence is present
    const ptr = allocLocal(e, "i64");
    e.out.push(0x20, ...uleb(arg.v), 0x21, ...uleb(ptr));
    const len = allocLocal(e, "i64");
    loadSlot(e, ptr, 0);
    e.out.push(0x21, ...uleb(len));
    const acc = allocLocal(e, "i64");
    pushSlotAddr(e, ptr, [0x42, 0x00]);
    e.out.push(0x29, 0x03, 0x00, 0x21, ...uleb(acc)); // acc = element 0
    const i = allocLocal(e, "i64");
    e.out.push(0x42, 0x01, 0x21, ...uleb(i)); // i = 1
    const ok = allocLocal(e, "i32");
    e.out.push(0x41, 0x01, 0x21, ...uleb(ok)); // ok = 1 (for the equality folds)
    e.out.push(0x02, 0x40, 0x03, 0x40); // block { loop {
    e.out.push(0x20, ...uleb(i), 0x20, ...uleb(len), 0x59, 0x0d, 0x01); // if i >= len, br out
    const el = allocLocal(e, "i64");
    pushSlotAddr(e, ptr, [0x20, ...uleb(i)]);
    e.out.push(0x29, 0x03, 0x00, 0x21, ...uleb(el));
    // A fold of + or * over pure numbers is the same
    // arithmetic as the infix spelling, so it rides
    // the FPU too; over chars it stays on the integer
    // unit (the elements are words there).
    const foldCheck = checkExpr(argTree, env) as CheckOk;
    const foldElem = foldCheck.kind === "seq" ? foldCheck.elem?.kind : undefined;
    // A UInt element folds on the integer unit too (a
    // bit-word does not ride the FPU), and its min/max
    // folds compare unsigned.
    const foldPure = foldElem !== "char" && foldElem !== "addr" && foldElem !== "uint";
    const foldUnsigned = foldElem === "uint";
    if (op === "+") {
      if (foldPure) {
        e.out.push(
          0x20, ...uleb(acc), 0xb9, 0x20, ...uleb(el), 0xb9, 0xa0, 0xfc, 0x06, 0x21, ...uleb(acc),
        ); // acc = saturate((f64) acc + (f64) el)
      } else {
        e.out.push(0x20, ...uleb(acc), 0x20, ...uleb(el), 0x7c, 0x21, ...uleb(acc));
      }
    } else if (op === "*") {
      if (foldPure) {
        e.out.push(
          0x20, ...uleb(acc), 0xb9, 0x20, ...uleb(el), 0xb9, 0xa2, 0xfc, 0x06, 0x21, ...uleb(acc),
        ); // acc = saturate((f64) acc * (f64) el)
      } else {
        e.out.push(0x20, ...uleb(acc), 0x20, ...uleb(el), 0x7e, 0x21, ...uleb(acc));
      }
    } else if (op === "<" || op === "<=") {
      e.out.push(
        0x20, ...uleb(el), 0x20, ...uleb(acc), foldUnsigned ? 0x54 : 0x53, 0x04, 0x40, // if el < acc
        0x20, ...uleb(el), 0x21, ...uleb(acc),
        0x0b,
      );
    } else if (op === ">" || op === ">=") {
      e.out.push(
        0x20, ...uleb(el), 0x20, ...uleb(acc), foldUnsigned ? 0x56 : 0x55, 0x04, 0x40, // if el > acc
        0x20, ...uleb(el), 0x21, ...uleb(acc),
        0x0b,
      );
    } else {
      // = and ==: ok = ok && el == acc
      e.out.push(
        0x20, ...uleb(ok), 0x20, ...uleb(el), 0x20, ...uleb(acc), 0x51, 0x71, 0x21, ...uleb(ok),
      );
    }
    e.out.push(0x20, ...uleb(i), 0x42, 0x01, 0x7c, 0x21, ...uleb(i)); // i += 1
    e.out.push(0x0c, 0x00, 0x0b, 0x0b); // br loop; end loop; end block
    if (op === "=" || op === "==") {
      e.out.push(
        0x20, ...uleb(ok), 0x04, 0x40, // if ok
        0x20, ...uleb(acc), 0x21, ...uleb(r.v), 0x41, 0x01, 0x21, ...uleb(r.f),
        0x0b,
      );
    } else {
      e.out.push(0x20, ...uleb(acc), 0x21, ...uleb(r.v), 0x41, 0x01, 0x21, ...uleb(r.f));
    }
    e.out.push(0x0b); // end if (present)
  if (mayEither) e.out.push(0x0b); // end if
  load(e, r);
}
/** A pattern seat's prologue: the sequence at the
 *  given address local is projected into the pattern's
 *  names — an element that is not there binds `!_`,
 *  extra elements are not read, a spread binds the
 *  rest as a sequence of its own, and a nested pattern
 *  reads its element as a sequence in turn. */
function emitPatternPrologue(
  e: FnEmit,
  pattern: readonly PatternElem[],
  srcAddr: number,
  kt?: MouthKind,
  reuse?: boolean,
  asserted = false,
): void {
  const ptr = allocLocal(e, "i64");
  e.out.push(0x20, ...uleb(srcAddr), 0x21, ...uleb(ptr));
  const len = allocLocal(e, "i64");
  loadSlot(e, ptr, 0);
  e.out.push(0x21, ...uleb(len));
  projectPattern(e, pattern, ptr, len, kt, 0, reuse === true, undefined, asserted);
}

/** Bind a pattern name to a computed pair. Under a
 *  branching opening plan (byLength), every
 *  alternative must fill the SAME temp for a name —
 *  the body's reads name one temp per name — so the
 *  pair is copied into the name's target temp. On a
 *  single-path opening the temp is simply aliased,
 *  as the projection has always done. */
function bindPatternTarget(
  e: FnEmit,
  targets: ReadonlyMap<string, { v: number; f: number }> | undefined,
  name: string,
  t: { v: number; f: number },
): void {
  const tgt = targets?.get(name);
  if (tgt === undefined) {
    e.patternLocals.set(name, t);
    return;
  }
  e.out.push(0x20, ...uleb(t.v), 0x21, ...uleb(tgt.v), 0x20, ...uleb(t.f), 0x21, ...uleb(tgt.f));
}

function projectPattern(
  e: FnEmit,
  elems: readonly PatternElem[],
  ptr: number,
  len: number,
  kt: MouthKind | undefined,
  depth: number,
  reuse = false,
  targets?: ReadonlyMap<string, { v: number; f: number }>,
  asserted = false,
): void {
  elems.forEach((el, i) => {
    if (el.type === "spread") {
      if (depth === 0 && i === 0 && elems.length === 1 && reuse) {
        // Spine reuse: the pattern is the whole vessel
        // and a gate proved the vessel's identity
        // unobservable, so the binding takes the
        // incoming record itself — present exactly
        // when it is non-empty, as the copy's pair was.
        const t = freshTemp(e);
        e.out.push(0x20, ...uleb(ptr), 0x21, ...uleb(t.v));
        e.out.push(0x20, ...uleb(len), 0x42, 0x00, 0x55, 0x21, ...uleb(t.f)); // present = len > 0
        bindPatternTarget(e, targets, el.name, t);
        return;
      }
      const start = allocLocal(e, "i64");
      const step = allocLocal(e, "i64");
      const count = allocLocal(e, "i64");
      e.out.push(
        0x42, ...sleb(BigInt(i)), 0x21, ...uleb(start),
        0x42, 0x01, 0x21, ...uleb(step),
        0x20, ...uleb(len), 0x42, ...sleb(BigInt(i)), 0x7d, 0x21, ...uleb(count), // len - i
        0x20, ...uleb(count), 0x42, 0x00, 0x53, 0x04, 0x40, // if count < 0
        0x42, 0x00, 0x21, ...uleb(count),
        0x0b,
      );
      const t = freshTemp(e);
      if (depth >= 1 && spreadElemRecord(kt, i)) {
        // The value stage's spread over one remaining
        // element binds the element itself. Where the
        // vessel's elements are provably sequences,
        // the compiled stage answers the same: a rest
        // of one binds the element, any other rest
        // keeps the copy below. (The whole-pattern
        // spread at depth 0 is not this case: there the
        // copy is the design, and stays.)
        e.out.push(
          0x20, ...uleb(count), 0x42, 0x01, 0x51, 0x04, 0x40, // if count == 1
        );
        pushSlotAddr(e, ptr, [0x20, ...uleb(start)]);
        e.out.push(0x29, 0x03, 0x00, 0x21, ...uleb(t.v), 0x41, 0x01, 0x21, ...uleb(t.f));
        e.out.push(0x05); // else
        emitSeqCopy(e, ptr, start, step, count);
        spill(e, t);
        e.out.push(0x0b); // end if
      } else {
        emitSeqCopy(e, ptr, start, step, count);
        spill(e, t);
      }
      bindPatternTarget(e, targets, el.name, t);
      return;
    }
    const t = freshTemp(e);
    voidPair(e, t);
    e.out.push(
      0x20, ...uleb(len), 0x42, ...sleb(BigInt(i)), 0x55, 0x04, 0x40, // if len > i
    );
    pushSlotAddr(e, ptr, [0x42, ...sleb(BigInt(i))]);
    e.out.push(0x29, 0x03, 0x00, 0x21, ...uleb(t.v), 0x41, 0x01, 0x21, ...uleb(t.f));
    e.out.push(0x0b); // end if
    if (el.type === "name") {
      bindPatternTarget(e, targets, el.name, t);
    } else {
      const plan = openingPlan(kt, i, asserted);
      if (targets !== undefined || plan.mode !== "byLength") {
        emitOpening(e, el.elems as readonly PatternElem[], t, len, plan, depth, targets, asserted);
      } else {
        // A branching plan: allocate one target temp
        // per name the bracket binds, so every
        // alternative fills the same temps.
        const inner = new Map<string, { v: number; f: number }>();
        const names = new Set<string>();
        patternNames(el.elems as readonly PatternElem[], names);
        for (const n of names) {
          const tmp = freshTemp(e);
          voidPair(e, tmp);
          inner.set(n, tmp);
        }
        emitOpening(e, el.elems as readonly PatternElem[], t, len, plan, depth, inner, asserted);
        for (const [n, tmp] of inner) e.patternLocals.set(n, tmp);
      }
    }
  });
}

/** Emit one bracket seat's opening of the element
 *  pair `t`, under the plan the vessel kind proved.
 *  The scalar opening is the bracket law: the element
 *  is provably not a sequence, so it opens as the
 *  length-1 vessel of itself — the element is never
 *  read as an address. No branch is needed for an
 *  absent element there: the element's pair already
 *  IS the void pair then, which is what the vessel's
 *  first seat binds, and the value stage's empty
 *  vessel binds void at every seat the same way. The
 *  record opening reads the element as a sequence in
 *  turn; the old plan, where no kind was proved,
 *  reads the word itself and opens it as the record
 *  or the scalar it stands as. A by-length plan branches
 *  on the vessel's length, which the projection
 *  already holds in a local. */
function emitOpening(
  e: FnEmit,
  elems: readonly PatternElem[],
  t: { v: number; f: number },
  len: number,
  plan: OpeningPlan,
  depth: number,
  targets?: ReadonlyMap<string, { v: number; f: number }>,
  asserted = false,
): void {
  switch (plan.mode) {
    case "scalar":
      projectPatternScalar(e, elems, t, targets);
      return;
    case "scalarVessel":
      projectPatternScalar(e, elems, t, targets, true);
      return;
    case "absent":
      projectPatternVoid(e, elems, targets);
      return;
    case "byLength": {
      const emitCases = (idx: number): void => {
        if (idx >= plan.cases.length) {
          emitOpening(e, elems, t, len, plan.fallback, depth, targets, asserted);
          return;
        }
        const [l, sub] = plan.cases[idx] as readonly [number, OpeningPlan];
        e.out.push(0x20, ...uleb(len), 0x42, ...sleb(BigInt(l)), 0x51, 0x04, 0x40); // if len == l
        emitOpening(e, elems, t, len, sub, depth, targets, asserted);
        e.out.push(0x05); // else
        emitCases(idx + 1);
        e.out.push(0x0b); // end if
      };
      emitCases(0);
      return;
    }
    default: {
      // A present element whose value is 0 is the
      // scalar 0, never a record: no record stands at
      // address 0 (the statics do). Reading it as an
      // address loads the statics' first word as a
      // length and manufactures a void at the first
      // seat — the terminator scalar of a cons chain
      // (a tail of 0, the [0] sentinel's head) is
      // exactly this element, and a void there sends
      // the consumer marching. Open it as the scalar
      // it is; every other present element keeps the
      // standing record reading, and an absent
      // element keeps the empty vessel. The mini
      // stage's genProjectSub guards the same seat.
      const fresh = new Map<string, { v: number; f: number }>();
      const inner: ReadonlyMap<string, { v: number; f: number }> = targets ?? fresh;
      if (targets === undefined) {
        const names = new Set<string>();
        patternNames(elems, names);
        for (const n of names) {
          const tmp = freshTemp(e);
          voidPair(e, tmp);
          fresh.set(n, tmp);
        }
      }
      const emitRecordOpening = (): void => {
        const nptr = allocLocal(e, "i64");
        const nlen = allocLocal(e, "i64");
        e.out.push(0x42, 0x00, 0x21, ...uleb(nlen));
        e.out.push(0x20, ...uleb(t.f), 0x04, 0x40); // if the element is present
        e.out.push(0x20, ...uleb(t.v), 0x21, ...uleb(nptr));
        loadSlot(e, nptr, 0);
        e.out.push(0x21, ...uleb(nlen), 0x0b); // end if
        projectPattern(e, elems, nptr, nlen, plan.mode === "record" ? plan.elem : undefined, depth + 1, false, inner, asserted);
      };
      if (plan.mode === "old") {
        // No kind was proved for this element: it
        // may be a record or a scalar (headC over a
        // flat vessel whose feeder join stated
        // unknown elements, prog12's b), so the word
        // itself is read (emitIsSeqRecord) — the
        // scalar 0 of the guard below is the
        // smallest case of the same reading.
        const isSeq = emitIsSeqRecord(e, t);
        e.out.push(0x20, ...uleb(isSeq), 0x04, 0x40); // if a record stands there
        emitRecordOpening();
        e.out.push(0x05); // else the scalar opening
        projectPatternScalar(e, elems, t, inner, true);
        e.out.push(0x0b); // end if
      } else {
        e.out.push(
          0x20, ...uleb(t.f), 0x20, ...uleb(t.v), 0x50, 0x71, 0x04, 0x40,
        ); // if present && value == 0
        projectPatternScalar(e, elems, t, inner, true);
        e.out.push(0x05); // else
        emitRecordOpening();
        e.out.push(0x0b); // end if
      }
      if (targets === undefined) {
        for (const [n, tmp] of inner) e.patternLocals.set(n, tmp);
      }
    }
  }
}

/** The bracket law's scalar opening: the vessel is
 *  the length-1 sequence of the element itself. The
 *  first seat binds the element; every later seat
 *  binds `!_`. A spread at the first seat binds the
 *  vessel itself (see planFromKind — the spread
 *  name is sequence-kinded, so its binding is a
 *  record even where the value stage's spread
 *  answers the element), and a nested bracket at
 *  the first seat opens the same vessel again; a
 *  nested bracket past it opens the empty vessel. */
function projectPatternScalar(
  e: FnEmit,
  elems: readonly PatternElem[],
  t: { v: number; f: number },
  targets?: ReadonlyMap<string, { v: number; f: number }>,
  vesselSpread = false,
): void {
  elems.forEach((el, i) => {
    if (el.type === "bracket") {
      if (i === 0) projectPatternScalar(e, el.elems as readonly PatternElem[], t, targets, vesselSpread);
      else projectPatternVoid(e, el.elems as readonly PatternElem[], targets);
      return;
    }
    if (i === 0 && el.type === "spread" && vesselSpread) {
      // The scalar opening (see planFromKind):
      // the spread binds the length-1 vessel of the
      // element — a fresh copy, present exactly when
      // the element is — so sequence-kinded consumers
      // open a record, never the scalar as an address.
      const v = freshTemp(e);
      buildSeq(e, [t]);
      spill(e, v);
      bindPatternTarget(e, targets, el.name, v);
    } else if (i === 0) {
      bindPatternTarget(e, targets, el.name, t);
    } else {
      const v = freshTemp(e);
      voidPair(e, v);
      bindPatternTarget(e, targets, el.name, v);
    }
  });
}

/** Every seat of the pattern binds `!_`: the vessel
 *  an absent element opens as. */
function projectPatternVoid(
  e: FnEmit,
  elems: readonly PatternElem[],
  targets?: ReadonlyMap<string, { v: number; f: number }>,
): void {
  for (const el of elems) {
    if (el.type === "bracket") {
      projectPatternVoid(e, el.elems as readonly PatternElem[], targets);
    } else {
      const v = freshTemp(e);
      voidPair(e, v);
      bindPatternTarget(e, targets, el.name, v);
    }
  }
}

function unbracket(tree: Tree): Tree {
  return tree.type === "bracket" ? unbracket(tree.inner) : tree;
}

/** The unit a literal tree carries, when it is the
 *  number family's 0 or 1 written as a literal: Int or
 *  Float spelling (the value decides, so -0 is the
 *  unit 0 too). Word spellings (0r… / 0b…) are
 *  bit-words, not units — the same reading as the
 *  value stage's unit form. */
function unitLiteralValue(tree: Tree): number | undefined {
  const t = unbracket(tree);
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
function isBareLiteral(tree: Tree): boolean {
  return unbracket(tree).type === "literal";
}

/** The unit form's witness choice, mirroring the value
 *  stage (2026-12-06): in one of the six unit forms —
 *  the unit on the left, a subject expression (not a
 *  bare literal) on the right, the unit 0 with any
 *  order operator or the unit 1 with only `<=` / `>=`
 *  — the answer's value is the subject's, not the
 *  left's. Every other shape keeps the left witness:
 *  `1 < x` and `1 > x` are not unit forms, and a unit
 *  on the right answers the left anyway, so only the
 *  left-unit case can move. */
function unitFormSubjectOnRight(op: string, left: Tree, right: Tree): boolean {
  if (!ORDERING.has(op)) return false;
  const lu = unitLiteralValue(left);
  if (lu === undefined) return false;
  if (unitLiteralValue(right) !== undefined || isBareLiteral(right)) return false;
  return lu === 0 || op === "<=" || op === ">=";
}

function emitInfix(e: FnEmit, tree: Extract<Tree, { type: "infix" }>): void {
  const { op, left, right } = tree;

  if (op === "#") {
    emitOutput(e, tree);
    return;
  }
  const env = checkEnvOf(e);
  const lc = checkExpr(left, env);
  const rc = checkExpr(right, env);
  if (!("reason" in lc) && !("reason" in rc) && (lc.kind === "addr" || rc.kind === "addr")) {
    emitAddrInfix(e, tree, lc, rc);
    return;
  }
  // A pure-number operation: both operands are Ints
  // (kind "int"). Char operands keep the integer unit
  // (a char is a word with a representation inside),
  // as do the bit spellings below.
  const pure =
    PURE_ARITH.has(op) &&
    !("reason" in lc) && !("reason" in rc) &&
    lc.kind === "int" && rc.kind === "int";

  if (op === "&") {
    // The right is read only when the left is a value;
    // the answer is the right as it stands. The left
    // is read for its presence only — a function
    // there is present, as it stands — while the
    // right IS the answer, so a function it answers
    // reads as absent, as at any site.
    const a = freshTemp(e);
    emit(e, left);
    spill(e, a);
    const r = freshTemp(e);
    e.out.push(0x20, ...uleb(a.f), 0x04, 0x40); // if left present
    const savedCse = e.cse;
    e.cse = new Map(savedCse);
    emit(e, right, false, true);
    e.cse = savedCse;
    spill(e, r);
    e.out.push(0x05); // else
    voidPair(e, r);
    e.out.push(0x0b); // end
    load(e, r);
    return;
  }

  if (op === "|") {
    // A value on the left wins and the right is not
    // read; a `!_` on the left leaves the right as it
    // stands. A function value is a value here: it
    // wins on the left, and passes through untouched
    // on the right — the `|` transmits it, per path,
    // as the value stage does, so neither side is
    // read at a site.
    const a = freshTemp(e);
    emit(e, left);
    spill(e, a);
    const r = freshTemp(e);
    e.out.push(0x20, ...uleb(a.v), 0x21, ...uleb(r.v), 0x20, ...uleb(a.f), 0x21, ...uleb(r.f));
    e.out.push(0x20, ...uleb(a.f), 0x45, 0x04, 0x40); // if left is !_
    const savedCse = e.cse;
    e.cse = new Map(savedCse);
    emit(e, right);
    e.cse = savedCse;
    spill(e, r);
    e.out.push(0x0b); // end
    load(e, r);
    return;
  }

  if (op === ";") {
    // xor: both sides are read; exactly one a value.
    const a = freshTemp(e);
    emit(e, left);
    spill(e, a);
    const b = freshTemp(e);
    emit(e, right);
    spill(e, b);
    const r = freshTemp(e);
    e.out.push(0x20, ...uleb(a.f), 0x04, 0x40); // if a present
    e.out.push(0x20, ...uleb(a.v), 0x21, ...uleb(r.v));
    e.out.push(0x05, 0x20, ...uleb(b.v), 0x21, ...uleb(r.v), 0x0b);
    e.out.push(0x20, ...uleb(a.f), 0x20, ...uleb(b.f), 0x73, 0x21, ...uleb(r.f)); // i32.xor
    load(e, r);
    return;
  }

  if (COMPARE.has(op)) {
    // A three-term chain, read as the value stage reads
    // it: ((a c1 b) c2 c) gives the middle when both
    // comparisons hold.
    if (left.type === "infix" && ORDERING.has(left.op)) {
      const a = freshTemp(e);
      emit(e, left.left, false, true);
      spill(e, a);
      const b = freshTemp(e);
      emit(e, left.right, false, true);
      spill(e, b);
      const c = freshTemp(e);
      emit(e, right, false, true);
      spill(e, c);
      const r = freshTemp(e);
      // An either/unknown term that stands as a record
      // has no order: the chain answers !_ wherever
      // one stands, never the address's order.
      const seqs = [
        emitEitherSeq(e, left.left, checkExpr(left.left, env), a),
        emitEitherSeq(e, left.right, checkExpr(left.right, env), b),
        emitEitherSeq(e, right, rc, c),
      ];
      e.out.push(0x20, ...uleb(b.v), 0x21, ...uleb(r.v)); // the witness is the middle
      e.out.push(0x20, ...uleb(a.f), 0x20, ...uleb(b.f), 0x71, 0x20, ...uleb(c.f), 0x71);
      compareInto(e, left.op, a, b);
      e.out.push(0x71); // i32.and
      compareInto(e, op, b, c);
      e.out.push(0x71);
      for (const s of seqs) {
        if (s !== undefined) e.out.push(0x20, ...uleb(s), 0x45, 0x71);
      }
      e.out.push(0x21, ...uleb(r.f));
      load(e, r);
      return;
    }
    const a = freshTemp(e);
    emit(e, left, false, true);
    spill(e, a);
    const b = freshTemp(e);
    emit(e, right, false, true);
    spill(e, b);
    const r = freshTemp(e);
    // Either/unknown operands are read as the words
    // they are: a record has no order, is no scalar's
    // data equal, and stands outside the scalar seat
    // of `=` / `!=` (eq-scalar-seat) — where the bare
    // word comparison would read its address as a
    // number that might coincide.
    const seqA = emitEitherSeq(e, left, lc, a);
    const seqB = emitEitherSeq(e, right, rc, b);
    // A UInt on either side compares unsigned (its word
    // is the value); the equality bytes are the same in
    // both maps.
    const cmpMap =
      (!("reason" in lc) && lc.kind === "uint") || (!("reason" in rc) && rc.kind === "uint")
        ? UCOMPARE
        : COMPARE;
    if (op === "!=" || op === "!==") {
      // The surviving-side law, not the left-witness form.
      emitNeqPair(e, r, a, b, cmpMap.get(op) as number);
      if (seqA !== undefined || seqB !== undefined) {
        e.out.push(0x21, ...uleb(r.f), 0x21, ...uleb(r.v)); // spill the pair back
        if (op === "!=") {
          // The scalar seat (eq-scalar-seat): a record
          // standing present on either side answers !_
          // for !=, beside a scalar or a record alike.
          // The surviving-side law stands above the
          // seat: beside !_ the record itself answers,
          // so the flag clears only where both sides
          // are present and a record stands.
          e.out.push(
            0x20, ...uleb(r.f),
            0x20, ...uleb(a.f), 0x20, ...uleb(b.f), 0x71,
          );
          if (seqA !== undefined && seqB !== undefined) {
            e.out.push(0x20, ...uleb(seqA), 0x20, ...uleb(seqB), 0x72, 0x71);
          } else {
            e.out.push(0x20, ...uleb((seqA ?? seqB) as number), 0x71);
          }
          e.out.push(0x45, 0x71, 0x21, ...uleb(r.f)); // and-not, into the flag
        } else {
          // !== : a record beside a scalar is deep-unequal
          // to it even where the scalar equals its
          // address. (Both records under !== are refused
          // at the check.)
          e.out.push(
            0x20, ...uleb(r.f),
            0x20, ...uleb(a.f), 0x20, ...uleb(b.f), 0x71,
          );
          if (seqA !== undefined && seqB !== undefined) {
            e.out.push(0x20, ...uleb(seqA), 0x20, ...uleb(seqB), 0x73, 0x71);
          } else {
            e.out.push(0x20, ...uleb((seqA ?? seqB) as number), 0x71);
          }
          e.out.push(0x72, 0x21, ...uleb(r.f)); // or, into the flag
        }
        load(e, r);
      }
      return;
    }
    // The witness is the left — or the subject, under
    // the unit form (a literal 0 or 1 on the left beside
    // a subject expression answers the subject).
    const wv = unitFormSubjectOnRight(op, left, right) ? b.v : a.v;
    e.out.push(0x20, ...uleb(wv), 0x21, ...uleb(r.v));
    e.out.push(0x20, ...uleb(a.f), 0x20, ...uleb(b.f), 0x71);
    e.out.push(0x20, ...uleb(a.v), 0x20, ...uleb(b.v), cmpMap.get(op) as number, 0x71);
    if (op === "=") {
      // The scalar seat (eq-scalar-seat): a record
      // standing on either side answers !_, at one
      // address or two — the word comparison alone
      // would read two records at one address as equal.
      for (const s of [seqA, seqB]) {
        if (s !== undefined) e.out.push(0x20, ...uleb(s), 0x45, 0x71);
      }
    } else {
      // Order and data equality (== with a proved
      // scalar side; both-either == is refused at
      // the check): a record standing on either
      // side answers !_.
      for (const s of [seqA, seqB]) {
        if (s !== undefined) e.out.push(0x20, ...uleb(s), 0x45, 0x71);
      }
    }
    e.out.push(0x21, ...uleb(r.f));
    load(e, r);
    return;
  }

  // Arithmetic: the surviving-side law — a `!_` operand
  // binds nothing and the present operand answers; a
  // division or remainder by zero answers `!_`. The
  // operands are read at a site: a function value
  // there is absent, and the law does the rest.
  const a = freshTemp(e);
  emit(e, left, false, true);
  spill(e, a);
  const b = freshTemp(e);
  emit(e, right, false, true);
  spill(e, b);
  const r = freshTemp(e);
  // An either/unknown operand standing as a record
  // has no arithmetic arrow: beside a present
  // operand the answer is !_ (never address
  // arithmetic), and beside !_ the record itself
  // survives, as the value stage answers. Clearing
  // both flags where both stand present and either
  // is a record gives exactly that through the
  // surviving-side law below.
  const seqA = emitEitherSeq(e, left, lc, a);
  const seqB = emitEitherSeq(e, right, rc, b);
  if (seqA !== undefined || seqB !== undefined) {
    e.out.push(0x20, ...uleb(a.f), 0x20, ...uleb(b.f), 0x71);
    if (seqA !== undefined && seqB !== undefined) {
      e.out.push(0x20, ...uleb(seqA), 0x20, ...uleb(seqB), 0x72, 0x71);
    } else {
      e.out.push(0x20, ...uleb((seqA ?? seqB) as number), 0x71);
    }
    e.out.push(0x04, 0x40); // if both present and a record stands
    e.out.push(0x41, 0x00, 0x21, ...uleb(a.f), 0x41, 0x00, 0x21, ...uleb(b.f));
    e.out.push(0x0b); // end if
  }
  // The operation itself: a pure number's rides the
  // FPU (2026-12-03 ruling); anything else — a char
  // operand, a bit spelling — stays on the integer
  // unit with the i64 opcode. A UInt operand keeps the
  // word on the integer unit too, and its division and
  // remainder are the unsigned ones (the other BINOP
  // opcodes are sign-agnostic, and i64 arithmetic
  // wraps at 2^64 on its own — the ring needs no extra
  // machinery).
  const uintOp = !("reason" in lc) && !("reason" in rc) && (lc.kind === "uint" || rc.kind === "uint");
  const arithBytes = pure
    ? pureArithBytes(e, op, a, b)
    : [
        0x20, ...uleb(a.v), 0x20, ...uleb(b.v),
        uintOp && op === "/" ? 0x80 : uintOp && op === "%" ? 0x82 : (BINOP.get(op) as number),
      ];
  e.out.push(0x20, ...uleb(a.f), 0x04, 0x40); // if a present
  e.out.push(0x20, ...uleb(b.f), 0x04, 0x40); // if b present
  if (op === "/" || op === "%") {
    e.out.push(0x20, ...uleb(b.v), 0x50, 0x04, 0x40); // if b is zero (i64.eqz)
    voidPair(e, r);
    e.out.push(0x05); // else
    setPair(e, r, arithBytes, [0x41, 0x01]);
    e.out.push(0x0b); // end
  } else {
    setPair(e, r, arithBytes, [0x41, 0x01]);
  }
  e.out.push(0x05); // else: b is !_ — the answer is a
  e.out.push(0x20, ...uleb(a.v), 0x21, ...uleb(r.v), 0x20, ...uleb(a.f), 0x21, ...uleb(r.f));
  e.out.push(0x0b); // end
  e.out.push(0x05); // else: a is !_ — the answer is b
  e.out.push(0x20, ...uleb(b.v), 0x21, ...uleb(r.v), 0x20, ...uleb(b.f), 0x21, ...uleb(r.f));
  e.out.push(0x0b); // end
  if ((checkExpr(tree, checkEnvOf(e)) as CheckOk).kind === "char") {
    // A shifted char must stay a code point: outside
    // the range (or in the surrogate gap) the value
    // stage answers !_ with an int-overflow notice.
    // A genuine char always passes; only a computed
    // shift can fall out.
    e.out.push(
      0x20, ...uleb(r.f),
      0x20, ...uleb(r.v), 0x42, 0x00, 0x59, // 0 <= v
      0x20, ...uleb(r.v), 0x42, ...sleb(0x10ffffn), 0x57, // v <= 0x10FFFF
      0x71, 0x71, // and, and
      0x20, ...uleb(r.v), 0x42, ...sleb(0xd800n), 0x53, // v < 0xD800
      0x20, ...uleb(r.v), 0x42, ...sleb(0xdfffn), 0x55, // v > 0xDFFF
      0x72, // or
      0x71, 0x21, ...uleb(r.f),
    );
  }
  load(e, r);
}

/** Unsigned comparison opcodes for addresses: the
 *  value stage's addresses are unsigned words. */
const UCOMPARE = new Map<string, number>([
  ["=", 0x51], ["==", 0x51], ["!=", 0x52], ["!==", 0x52],
  ["<", 0x54], ["<=", 0x58], [">", 0x56], [">=", 0x5a],
]);

/** Emit an infix with an address on a side, as the
 *  value stage's placeArithmetic reads it. A `!_` on
 *  either side is absorbed — there is no unit law —
 *  and a result outside the unsigned 64-bit word, an
 *  inexact division, or a form with no arrow (the
 *  mix, two addresses multiplied) answers `!_`. */
function emitAddrInfix(
  e: FnEmit,
  tree: Extract<Tree, { type: "infix" }>,
  lc: CheckOk,
  rc: CheckOk,
): void {
  const { op, left, right } = tree;
  const a = freshTemp(e);
  emit(e, left);
  spill(e, a);
  const b = freshTemp(e);
  emit(e, right);
  spill(e, b);
  const r = freshTemp(e);
  if (COMPARE.has(op)) {
    if (op === "!=" || op === "!==") {
      // The surviving-side law, as in the plain reading.
      emitNeqPair(e, r, a, b, UCOMPARE.get(op) as number);
      return;
    }
    e.out.push(0x20, ...uleb(a.v), 0x21, ...uleb(r.v)); // the witness is the left
    e.out.push(0x20, ...uleb(a.f), 0x20, ...uleb(b.f), 0x71);
    e.out.push(0x20, ...uleb(a.v), 0x20, ...uleb(b.v), UCOMPARE.get(op) as number, 0x71);
    e.out.push(0x21, ...uleb(r.f));
    load(e, r);
    return;
  }
  const la = lc.kind === "addr";
  const ra = rc.kind === "addr";
  const voidOp =
    (la && ra && (op === "*" || op === "^" || op === "<<" || op === ">>")) ||
    (la && !ra && op !== "*" && op !== "<<") ||
    (!la && ra);
  if (voidOp) {
    voidPair(e, r);
    load(e, r);
    return;
  }
  const ok = allocLocal(e, "i32");
  const rv = allocLocal(e, "i64");
  e.out.push(0x20, ...uleb(a.f), 0x20, ...uleb(b.f), 0x71, 0x21, ...uleb(ok)); // ok = both present
  if (op === "%" || op === "/") {
    e.out.push(0x20, ...uleb(ok), 0x20, ...uleb(b.v), 0x42, 0x00, 0x52, 0x71, 0x21, ...uleb(ok)); // ok &&= b != 0
  }
  if (op === "<<") {
    // ok &&= 0 <= b < 64 (the count, read as a signed word)
    e.out.push(0x20, ...uleb(ok), 0x20, ...uleb(b.v), 0x42, 0x00, 0x59, 0x71, 0x20, ...uleb(b.v), 0x42, ...sleb(BigInt(64)), 0x53, 0x71, 0x21, ...uleb(ok));
  }
  e.out.push(0x20, ...uleb(ok), 0x04, 0x40); // if ok
  if (op === "+") {
    e.out.push(0x20, ...uleb(a.v), 0x20, ...uleb(b.v), 0x7c, 0x21, ...uleb(r.v));
  } else if (op === "-") {
    e.out.push(0x20, ...uleb(a.v), 0x20, ...uleb(b.v), 0x7d, 0x21, ...uleb(r.v));
  } else if (op === "%") {
    e.out.push(0x20, ...uleb(a.v), 0x20, ...uleb(b.v), 0x82, 0x21, ...uleb(r.v)); // rem_u
  } else if (op === "/") {
    e.out.push(0x20, ...uleb(a.v), 0x20, ...uleb(b.v), 0x82, 0x21, ...uleb(rv)); // the remainder
    e.out.push(0x20, ...uleb(a.v), 0x20, ...uleb(b.v), 0x80, 0x21, ...uleb(r.v)); // div_u
  } else if (op === "*") {
    e.out.push(0x20, ...uleb(a.v), 0x20, ...uleb(b.v), 0x7e, 0x21, ...uleb(r.v)); // the product
    e.out.push(0x20, ...uleb(b.v), 0x50, 0x04, 0x40); // if b == 0
    e.out.push(0x20, ...uleb(a.v), 0x21, ...uleb(rv));
    e.out.push(0x05); // else
    e.out.push(0x20, ...uleb(r.v), 0x20, ...uleb(b.v), 0x80, 0x21, ...uleb(rv)); // rv = product /u b
    e.out.push(0x0b); // end
  } else if (op === "<<") {
    e.out.push(0x20, ...uleb(a.v), 0x20, ...uleb(b.v), 0x86, 0x21, ...uleb(r.v)); // shl
  } else {
    e.out.push(0x20, ...uleb(a.v), 0x20, ...uleb(b.v), BINOP.get(op) as number, 0x21, ...uleb(r.v)); // && || ;;
  }
  e.out.push(0x0b); // end if
  if (op === "+") {
    e.out.push(0x20, ...uleb(ok), 0x20, ...uleb(r.v), 0x20, ...uleb(a.v), 0x54, 0x45, 0x71, 0x21, ...uleb(r.f)); // ok && !(sum <u a)
  } else if (op === "-") {
    e.out.push(0x20, ...uleb(ok), 0x20, ...uleb(b.v), 0x20, ...uleb(a.v), 0x58, 0x71, 0x21, ...uleb(r.f)); // ok && b <=u a
  } else if (op === "/") {
    // ok && the division was exact && the quotient fits a Sign Int
    e.out.push(0x20, ...uleb(ok), 0x20, ...uleb(rv), 0x42, 0x00, 0x51, 0x71, 0x20, ...uleb(r.v), 0x42, 0x00, 0x59, 0x71, 0x21, ...uleb(r.f));
  } else if (op === "*") {
    e.out.push(0x20, ...uleb(ok), 0x20, ...uleb(rv), 0x20, ...uleb(a.v), 0x51, 0x71, 0x21, ...uleb(r.f)); // ok && product /u b == a
  } else if (op === "<<") {
    e.out.push(0x20, ...uleb(ok), 0x20, ...uleb(r.v), 0x20, ...uleb(b.v), 0x88, 0x20, ...uleb(a.v), 0x51, 0x71, 0x21, ...uleb(r.f)); // ok && (shifted >>u b) == a
  } else {
    e.out.push(0x20, ...uleb(ok), 0x21, ...uleb(r.f));
  }
  load(e, r);
}

/** Push the i64 word stored in `width` bytes at the
 *  byte address in the i64 local `dst`, little-endian
 *  (bytes past the eighth are not read). */
function loadWordBytes(e: FnEmit, dst: number, width: number): void {
  e.out.push(0x42, 0x00); // the accumulator
  const n = Math.min(width, 8);
  for (let i = 0; i < n; i++) {
    e.out.push(0x20, ...uleb(dst));
    if (i > 0) e.out.push(0x42, ...sleb(BigInt(i)), 0x7c); // dst + i
    e.out.push(0x2d, 0x00, 0x00); // i32.load8_u (the byte, as an i32 value)
    e.out.push(0xad); // i64.extend_i32_u (the byte value, widened)
    if (i > 0) e.out.push(0x42, ...sleb(BigInt(i * 8)), 0x86); // << 8i
    e.out.push(0x84); // i64.or
  }
}

/** Store the i64 word in the local `value` into
 *  `width` bytes at the byte address in the i64 local
 *  `dst`, little-endian (bytes past the eighth are
 *  zero — the value has no more bits). */
function emitStoreBytes(e: FnEmit, dst: number, value: number, width: number): void {
  for (let i = 0; i < width; i++) {
    e.out.push(0x20, ...uleb(dst));
    if (i > 0) e.out.push(0x42, ...sleb(BigInt(i)), 0x7c); // dst + i
    if (i < 8) {
      e.out.push(0x20, ...uleb(value));
      if (i > 0) e.out.push(0x42, ...sleb(BigInt(i * 8)), 0x88); // shr_u 8i
      e.out.push(0xa7); // i64.wrap_i32 (the byte value, narrowed for the store)
    } else {
      e.out.push(0x41, 0x00);
    }
    e.out.push(0x3a, 0x00, 0x00); // i32.store8
  }
}

/** A get on an address: a position key reads the word
 *  beyond (the module's memory is the machine), a
 *  `k~` key is the address shifted, and a one-position
 *  or bounded key is the row of the places there. */
function emitAddrGet(e: FnEmit, key: StaticKey, width: number, t: { v: number; f: number }): void {
  if (key.kind === "name" || (key.kind === "pos" && key.at < 0) || (key.kind === "one" && key.at < 0)) {
    e.out.push(0x42, 0x00, 0x41, 0x00); // !_
    return;
  }
  if (key.kind === "pos") {
    const dst = allocLocal(e, "i64");
    e.out.push(0x20, ...uleb(t.v), 0x42, ...sleb(BigInt(key.at * width)), 0x7c, 0x21, ...uleb(dst));
    loadWordBytes(e, dst, width);
    e.out.push(0x20, ...uleb(t.f));
    return;
  }
  if (key.kind === "one") {
    const u = freshTemp(e);
    e.out.push(0x20, ...uleb(t.v), 0x42, ...sleb(BigInt(key.at * width)), 0x7c, 0x21, ...uleb(u.v));
    e.out.push(0x20, ...uleb(t.f), 0x21, ...uleb(u.f));
    buildSeq(e, [u]);
    return;
  }
  if (key.from < 0 || (key.to !== undefined && key.to < 0)) {
    e.out.push(0x42, 0x00, 0x41, 0x00); // !_
    return;
  }
  if (key.to === undefined) {
    // The address itself, shifted by from words.
    e.out.push(0x20, ...uleb(t.v), 0x42, ...sleb(BigInt(key.from * width)), 0x7c, 0x20, ...uleb(t.f));
    return;
  }
  // A bounded view: the row of the places it walks.
  // The walk's count and index are i64 locals here, as
  // everywhere else in the emitter (they feed address
  // arithmetic directly).
  const count = Math.abs(key.to - key.from) + 1;
  const step = key.to >= key.from ? 1 : -1;
  const len = allocLocal(e, "i64");
  const idx = allocLocal(e, "i64");
  e.out.push(0x20, ...uleb(t.f), 0xad, 0x42, ...sleb(BigInt(count)), 0x7e, 0x21, ...uleb(len)); // len = flag * count (the flag widened to i64)
  const ptr = emitHeapAlloc(e, [0x20, ...uleb(len), 0x42, 0x01, 0x7c, 0x42, 0x08, 0x7e]); // (1 + len) * 8
  e.out.push(0x42, 0x00, 0x21, ...uleb(idx));
  e.out.push(0x02, 0x40, 0x03, 0x40); // block { loop {
  e.out.push(0x20, ...uleb(idx), 0x20, ...uleb(len), 0x5a, 0x0d, 0x01); // if idx >=u len, leave
  e.out.push(0x20, ...uleb(ptr), 0x42, 0x08, 0x20, ...uleb(idx), 0x42, 0x08, 0x7e, 0x7c, 0x7c); // the slot's address
  e.out.push(0x20, ...uleb(t.v), 0x42, ...sleb(BigInt(key.from)), 0x20, ...uleb(idx), 0x42, ...sleb(BigInt(step)), 0x7e, 0x7c, 0x42, ...sleb(BigInt(width)), 0x7e, 0x7c); // the place there
  e.out.push(0x37, 0x03, 0x00); // i64.store
  e.out.push(0x20, ...uleb(idx), 0x42, 0x01, 0x7c, 0x21, ...uleb(idx)); // idx += 1
  e.out.push(0x0c, 0x00, 0x0b, 0x0b); // again; end loop; end block
  e.out.push(0x20, ...uleb(ptr), 0x20, ...uleb(len), 0x37, 0x03, 0x00); // store the length
  e.out.push(0x20, ...uleb(ptr)); // the record's address
  e.out.push(0x20, ...uleb(len), 0x50, 0x45); // present = len != 0 (i64.eqz, then i32.eqz on its flag)
}

/** A `#` write: when the place and the value both
 *  stand, the one word is stored at the place, at
 *  the place's width. `#` does not loop over a row;
 *  many words are many `#` writes, looped by the
 *  program's recursion or map. The answer is the
 *  destination address (案1); a write that does not
 *  happen answers `!_`. An address outside the
 *  module's memory traps, as a write to an unmapped
 *  address faults on hardware. */
function emitOutput(e: FnEmit, tree: Extract<Tree, { type: "infix" }>): void {
  const env = checkEnvOf(e);
  const lc = checkExpr(tree.left, env) as Extract<CheckOk, { kind: "addr" }>;
  const width = lc.width;
  const p = freshTemp(e);
  emit(e, tree.left);
  spill(e, p);
  const v = freshTemp(e);
  emit(e, tree.right);
  spill(e, v);
  const r = freshTemp(e);
  e.out.push(0x20, ...uleb(p.f), 0x20, ...uleb(v.f), 0x71, 0x04, 0x40); // if the write happens
  const dst = allocLocal(e, "i64");
  e.out.push(0x20, ...uleb(p.v), 0x21, ...uleb(dst)); // the destination byte address
  emitStoreBytes(e, dst, v.v, width);
  e.out.push(0x20, ...uleb(p.v), 0x21, ...uleb(r.v), 0x41, 0x01, 0x21, ...uleb(r.f)); // the destination address
  e.out.push(0x05); // else: no write, no answer
  voidPair(e, r);
  e.out.push(0x0b); // end
  load(e, r);
}

/** Emit a comparison of two temp values: the i64
 *  comparison opcode, or a constant 0 for `=`/`==` in
 *  the second seat of a chain — the value stage's
 *  compare() knows only the ordering operators, and a
 *  chain through `=` never holds. The negations
 *  `!=`/`!==` take the constant too: as a chain's second
 *  leg they are outside compare()'s knowledge there,
 *  whatever they do as standalone operators. */
function compareInto(e: FnEmit, op: string, a: { v: number }, b: { v: number }): void {
  const opcode = COMPARE.get(op);
  if (opcode === undefined || op === "=" || op === "==" || op === "!=" || op === "!==") {
    e.out.push(0x41, 0x00);
    return;
  }
  e.out.push(0x20, ...uleb(a.v), 0x20, ...uleb(b.v), opcode);
}

/** Emit a `!=` / `!==` between two temp pairs under the
 *  surviving-side law: exactly one side present — that
 *  side stands (value and flag); both present — the
 *  left stands when the values differ; both absent, or
 *  both present and equal — absent. The opcode is the
 *  caller's equality test (i64.ne; for addresses the
 *  unsigned map's, which is the same instruction). */
function emitNeqPair(
  e: FnEmit,
  r: { v: number; f: number },
  a: { v: number; f: number },
  b: { v: number; f: number },
  opcode: number,
): void {
  e.out.push(0x20, ...uleb(a.f), 0x04, 0x40); // if the left is present
  e.out.push(0x20, ...uleb(a.v), 0x21, ...uleb(r.v));
  e.out.push(0x05, 0x20, ...uleb(b.v), 0x21, ...uleb(r.v), 0x0b); // else the right's value
  e.out.push(
    0x20, ...uleb(a.f), 0x20, ...uleb(b.f), 0x73, // i32.xor: exactly one present
    0x20, ...uleb(a.f), 0x20, ...uleb(b.f), 0x71, // i32.and: both present
    0x20, ...uleb(a.v), 0x20, ...uleb(b.v), opcode, // and unequal
    0x71, 0x72, // and, or
    0x21, ...uleb(r.f),
  );
  load(e, r);
}

/** Names bound by a pattern seat, recursively. */
function patternNames(elems: readonly unknown[], out: Set<string>): void {
  for (const el of elems) {
    const e = el as { type?: string; name?: string; elems?: unknown[] };
    if (e.name !== undefined) out.add(e.name);
    if (e.elems !== undefined) patternNames(e.elems, out);
  }
}

/** Scan a lambda body for how each parameter is used:
 *  under a `$`/`@` denotation it is a function input;
 *  as the target of a get or the argument of a fold it
 *  is a sequence; anywhere else it is an Int. Nested
 *  lambdas shadow. */
function scanParamNeeds(
  body: Tree,
  params: readonly string[],
  infos?: ReadonlyMap<string, DefInfo>,
): Map<string, Set<ParamKind>> {
  const needs = new Map<string, Set<ParamKind>>();
  const add = (name: string, kind: ParamKind, active: ReadonlySet<string>): void => {
    if (!active.has(name)) return;
    let s = needs.get(name);
    if (s === undefined) needs.set(name, (s = new Set()));
    s.add(kind);
  };
  const children = (tree: Tree, active: ReadonlySet<string>, denote: ParamKind | undefined): void => {
    for (const v of Object.values(tree)) {
      if (Array.isArray(v)) {
        for (const x of v) {
          if (typeof x === "object" && x !== null && "type" in x) walk(x as Tree, active, denote);
        }
      } else if (typeof v === "object" && v !== null && "type" in v) {
        walk(v as Tree, active, denote);
      }
    }
  };
  const walk = (tree: Tree, active: ReadonlySet<string>, denote: ParamKind | undefined): void => {
    if (tree.type === "name") {
      add(tree.text, denote ?? "int", active);
      return;
    }
    if (tree.type === "lambda") {
      const inner = new Set(active);
      for (const p of tree.params) inner.delete(p);
      if (tree.pattern !== undefined) {
        const bound = new Set<string>();
        patternNames(tree.pattern, bound);
        for (const b of bound) inner.delete(b);
      }
      if (tree.seats !== undefined) {
        const bound = new Set<string>();
        for (const seat of tree.seats) if (seat.type === "bracket") patternNames(seat.elems, bound);
        for (const b of bound) inner.delete(b);
      }
      walk(tree.body as Tree, inner, undefined);
      return;
    }
    if (tree.type === "marked" && (tree.marks[0] === "$" || tree.marks[0] === "@")) {
      walk(tree.core, active, "closure");
      return;
    }
    if (tree.type === "infix" && tree.op === "'") {
      // A get's target is read as a sequence; a literal
      // key (R21) is no use at all. A dynamic key uses
      // its mouth: a position is a number, a name is a
      // vessel of chars.
      walk(tree.left, active, "seq");
      const dyn = dynKey(tree.right);
      if (dyn !== undefined) {
        add(dyn.name, dyn.kind === "dynpos" ? "int" : "seq", active);
      }
      return;
    }
    if (tree.type === "apply" && isFoldHead(tree.fn)) {
      walk(tree.arg, active, "seq");
      return;
    }
    if (tree.type === "apply" && infos !== undefined) {
      // An application of a known function: an
      // argument's need is the need of the seat it
      // fills — a parameter forwarded into a sequence
      // seat is a sequence, into a function seat a
      // function input, whatever else it is used as.
      // A written vessel in the first position spreads
      // over the mouths (R35) and shifts the seats, so
      // that one shape keeps the plain walk below.
      const { head, args } = spine(tree);
      const info =
        head.type === "name" && !active.has(head.text) ? infos.get(head.text) : undefined;
      if (
        info?.kind === "fn" &&
        info.patterns === undefined &&
        args.length >= 1 &&
        args.length <= info.arity &&
        !(args[0]?.type === "bracket" && args[0].inner.type === "construct")
      ) {
        for (let j = 0; j < args.length; j++) {
          const seatKind = info.params[j] ?? "int";
          walk(args[j] as Tree, active, seatKind === "int" ? undefined : seatKind);
        }
        return;
      }
    }
    if (denote === "closure" && tree.type === "apply") {
      walk(tree.fn, active, "closure");
      walk(tree.arg, active, undefined);
      return;
    }
    children(tree, active, denote === "closure" && tree.type === "bracket" ? "closure" : undefined);
  };
  walk(body, new Set(params), undefined);
  return needs;
}

/** A composition's module-function info: its stages
 *  must each denote a compiled function; the first
 *  stage's remaining mouths are the composition's
 *  own, and every later stage takes exactly the one
 *  value that flows into it — an Int in this slice —
 *  and hands an Int on, except the last stage, whose
 *  result is the composition's. */
function composeFnInfo(
  tree: Extract<Tree, { type: "compose" }>,
  infos: ReadonlyMap<string, DefInfo>,
  anon: ReadonlyMap<string, string>,
  syn: ReadonlyMap<string, string>,
  lawSet?: ReadonlySet<string>,
): { info: DefInfo } | { reason: string } {
  const env: CheckEnv = { params: new Map(), infos, anon, syn, neverVoid: lawSet };
  const dens: ClosureDen[] = [];
  for (const stage of tree.stages) {
    const d = liftDen(stage, env);
    if ("reason" in d) return d;
    dens.push(d);
  }
  const targets: FnInfo[] = [];
  for (const d of dens) {
    const t = targetInfo(d, env);
    if (t === undefined) return { reason: "a name outside the compiled slice" };
    targets.push(t);
  }
  if (feederHarvest !== null && composeVetoes !== null) {
    // A composition's first stage receives the flowing
    // input at the mouths past its captures — a feeder
    // no call site states. If any of those mouths is a
    // pattern mouth, the first stage's definition is
    // vetoed from the bracket law's harvest.
    const firstT = targets[0] as FnInfo;
    if (firstT.patterns !== undefined) {
      const caps = (dens[0] as ClosureDen).caps.length;
      if (firstT.patterns.some((p, idx) => p !== undefined && idx >= caps)) {
        composeVetoes.add((dens[0] as ClosureDen).target);
      }
    }
  }
  for (const d of dens) {
    const c = checkApplyDen(d, [], env);
    if ("reason" in c) return c;
  }
  const first = targets[0] as FnInfo;
  const firstDen = dens[0] as ClosureDen;
  const remaining = first.arity - firstDen.caps.length;
  if (remaining < 1) return { reason: "a composition whose first stage takes no input" };
  for (let i = 1; i < dens.length; i++) {
    const t = targets[i] as FnInfo;
    const den = dens[i] as ClosureDen;
    if (t.arity - den.caps.length !== 1) {
      return { reason: "a composition stage that does not take exactly one input (a later piece)" };
    }
    if ((t.params[den.caps.length] ?? "int") !== "int") {
      return { reason: "a composition stage whose input is a function (a later piece)" };
    }
    if ((targets[i - 1] as FnInfo).result.kind !== "int") {
      return { reason: "a composition stage handing a function to the next stage (a later piece)" };
    }
  }
  return {
    info: {
      kind: "fn",
      arity: remaining,
      result: (targets[targets.length - 1] as FnInfo).result,
      params: first.params.slice(firstDen.caps.length),
    },
  };
}

/** A block body's check: a procedure's rows are read
 *  in order and the last row answers; a branch block's
 *  branches and its default row must all answer the
 *  same kind, and a composition of branches returning
 *  different delays keeps no single denotation. */
function checkBody(body: BlockBody, env: CheckEnv): Check {
  const rows = body.rows;
  if (!rows.some((r) => r.type === "branch")) {
    let last: Check = { kind: "int" };
    for (const row of rows) {
      if (row.type !== "row") continue;
      const c = checkExpr(row.tree, env);
      if ("reason" in c) return c;
      last = c;
    }
    return last;
  }
  let result: CheckOk | undefined;
  const merge = (c: CheckOk): { reason: string } | undefined => {
    if (result === undefined) {
      result = c;
      return undefined;
    }
    if (result.kind !== c.kind) {
      return { reason: "block branches answering different kinds (a later piece)" };
    }
    if (
      result.kind === "closure" &&
      c.kind === "closure" &&
      JSON.stringify(result.den) !== JSON.stringify(c.den)
    ) {
      result = { kind: "closure" };
    }
    return undefined;
  };
  for (const row of rows) {
    if (row.type === "row") {
      const c = checkExpr(row.tree, env);
      if ("reason" in c) return c;
      const bad = merge(c);
      if (bad !== undefined) return bad;
      continue;
    }
    const cc = checkExpr(row.cond, env);
    if ("reason" in cc) return cc;
    if (cc.kind !== "int") return { reason: "a branch condition that is a function (a later piece)" };
    const cv = row.value.type === "block" ? checkBody(row.value, env) : checkExpr(row.value, env);
    if ("reason" in cv) return cv;
    const bad = merge(cv);
    if (bad !== undefined) return bad;
  }
  return result ?? { kind: "int" };
}

/** One definition's info from the current round's
 *  infos, or the reason it leaves the slice. */
function defInfo(
  tree: Tree,
  infos: ReadonlyMap<string, DefInfo>,
  anon: ReadonlyMap<string, string>,
  syn: ReadonlyMap<string, string>,
  lawSet?: ReadonlySet<string>,
): { info: DefInfo } | { reason: string } {
  const shape = defShape(tree);
  if (shape.reason !== undefined) return { reason: shape.reason };
  if (shape.pattern !== undefined) {
    if (tree.type !== "lambda") return { reason: "a form outside the slice" };
    const bound = new Set<string>();
    patternNames(shape.pattern, bound);
    const spreads = new Set<string>();
    collectSpreads(shape.pattern, spreads);
    const needs = scanParamNeeds(tree.body as Tree, [...bound], infos);
    const kinds = new Map<string, ParamKind>();
    for (const p of bound) {
      if (spreads.has(p)) {
        kinds.set(p, "seq"); // the rest of the sequence is a sequence
        continue;
      }
      const s = needs.get(p);
      if (s !== undefined && s.size > 1) {
        return {
          reason: s.has("seq")
            ? "a parameter used as both a sequence and something else (a later piece)"
            : "a parameter used as both a number and a function input (a later piece)",
        };
      }
      kinds.set(p, s?.has("closure") === true ? "closure" : s?.has("seq") === true ? "seq" : "int");
    }
    const env: CheckEnv = { params: kinds, infos, anon, syn, neverVoid: lawSet };
    const c = tree.body.type === "block" ? checkBody(tree.body, env) : checkExpr(tree.body, env);
    if ("reason" in c) return c;
    const result: CheckOk =
      c.kind === "closure" &&
      c.den !== undefined &&
      c.den.caps.some((cap) => mentionsAny(cap, bound))
        ? { kind: "closure" }
        : c;
    return {
      info: { kind: "fn", arity: 1, result, params: ["seq"], patterns: [shape.pattern] },
    };
  }
  if (shape.rows !== undefined || shape.seats !== undefined) {
    if (tree.type !== "lambda") return { reason: "a form outside the slice" };
    // One mouth per seat: a parameter block's rows, or a
    // mixed header's seats (the same list without
    // defaults). A name seat binds its thing whole; a
    // bracket seat is a reference seat, projected by its
    // pattern the way a lone bracket is. A default is
    // read with the earlier mouths bound — kinds are
    // collected from the body and from every default
    // alike.
    const seatRows = (shape.rows ?? shape.seats) as readonly ParamRow[];
    const names = seatRows.flatMap((r) => seatNames(r));
    const spreads = new Set<string>();
    for (const r of seatRows) if (r.type === "bracket") collectSpreads(r.elems, spreads);
    const needs = scanParamNeeds(tree.body as Tree, names, infos);
    for (const r of seatRows) {
      if (r.type === "name" && r.default !== undefined) {
        const dn = scanParamNeeds(r.default, names, infos);
        for (const [k, v] of dn) {
          const cur = needs.get(k) ?? new Set<ParamKind>();
          for (const x of v) cur.add(x);
          needs.set(k, cur);
        }
      }
    }
    const kinds = new Map<string, ParamKind>();
    for (const p of names) {
      if (spreads.has(p)) {
        kinds.set(p, "seq"); // the rest of the sequence is a sequence
        continue;
      }
      const s = needs.get(p);
      if (s !== undefined && s.size > 1) {
        return {
          reason: s.has("seq")
            ? "a parameter used as both a sequence and something else (a later piece)"
            : "a parameter used as both a number and a function input (a later piece)",
        };
      }
      kinds.set(p, s?.has("closure") === true ? "closure" : s?.has("seq") === true ? "seq" : "int");
    }
    const env: CheckEnv = { params: kinds, infos, anon, syn, neverVoid: lawSet };
    const c = tree.body.type === "block" ? checkBody(tree.body, env) : checkExpr(tree.body, env);
    if ("reason" in c) return c;
    const result: CheckOk =
      c.kind === "closure" &&
      c.den !== undefined &&
      c.den.caps.some((cap) => mentionsAny(cap, new Set(names)))
        ? { kind: "closure" }
        : c;
    const patterns = seatRows.map((r) => (r.type === "bracket" ? r.elems : undefined));
    return {
      info: {
        kind: "fn",
        arity: seatRows.length,
        result,
        params: seatRows.map((r) => (r.type === "bracket" ? "seq" : (kinds.get(r.name) as ParamKind))),
        ...(patterns.some((p) => p !== undefined) ? { patterns } : {}),
        ...(shape.rows !== undefined
          ? { defaults: seatRows.map((r) => (r.type === "name" ? r.default : undefined)) }
          : {}),
      },
    };
  }
  if (shape.params !== undefined) {
    if (tree.type !== "lambda") return { reason: "a form outside the slice" };
    const needs = scanParamNeeds(tree.body as Tree, shape.params, infos);
    const kinds = new Map<string, ParamKind>();
    for (const p of shape.params) {
      const s = needs.get(p);
      if (s !== undefined && s.size > 1) {
        return {
          reason: s.has("seq")
            ? "a parameter used as both a sequence and something else (a later piece)"
            : "a parameter used as both a number and a function input (a later piece)",
        };
      }
      kinds.set(p, s?.has("closure") === true ? "closure" : s?.has("seq") === true ? "seq" : "int");
    }
    const env: CheckEnv = { params: kinds, infos, anon, syn, neverVoid: lawSet };
    const c = tree.body.type === "block" ? checkBody(tree.body, env) : checkExpr(tree.body, env);
    if ("reason" in c) return c;
    // A result denotation whose captured arguments
    // mention the parameters is not static — it travels
    // only as a record, and forcing it is the dynamic
    // piece's.
    const result: CheckOk =
      c.kind === "closure" &&
      c.den !== undefined &&
      c.den.caps.some((cap) => mentionsAny(cap, new Set(shape.params)))
        ? { kind: "closure" }
        : c;
    return {
      info: {
        kind: "fn",
        arity: shape.params.length,
        result,
        params: shape.params.map((p) => kinds.get(p) as ParamKind),
      },
    };
  }
  const env: CheckEnv = { params: new Map(), infos, anon, syn, neverVoid: lawSet };
  const c = checkExpr(tree, env);
  if ("reason" in c) return c;
  if (c.kind === "int") return { info: { kind: "int", neverVoid: !mayBeVoid(tree, env) } };
  if (c.kind === "uint") return { info: { kind: "uint", neverVoid: !mayBeVoid(tree, env) } };
  if (c.kind === "char") return { info: { kind: "char", neverVoid: !mayBeVoid(tree, env) } };
  if (c.kind === "addr") {
    return { info: { kind: "addr", neverVoid: !mayBeVoid(tree, env), width: c.width } };
  }
  if (c.kind === "seq") {
    return {
      info: {
        kind: "seq",
        neverVoid: !mayBeVoid(tree, env),
        ...(c.elem !== undefined ? { elem: c.elem } : {}),
      },
    };
  }
  if (c.kind === "struct") {
    return { info: { kind: "struct", neverVoid: !mayBeVoid(tree, env), fields: c.fields } };
  }
  const addressed =
    (tree.type === "marked" && tree.marks[0] === "$") ||
    (tree.type === "name" &&
      (infos.get(tree.text)?.kind === "closure" &&
        (infos.get(tree.text) as { addressed: boolean }).addressed)) ||
    (tree.type === "bracket" && tree.inner.type === "marked" && tree.inner.marks[0] === "$");
  return {
    info: {
      kind: "closure",
      ...(c.den !== undefined ? { den: c.den } : {}),
      addressed: Boolean(addressed),
      result:
        c.den !== undefined
          ? ((infos.get(c.den.target) as { result: CheckOk } | undefined)?.result ?? { kind: "int" })
          : { kind: "int" },
    },
  };
}

/** Anonymous lambdas and compositions in the given
 *  trees: each becomes an unnamed module function,
 *  named here by a spelling no Sign identifier can
 *  take. A lambda or composition that captures an
 *  enclosing parameter fails its own check later and
 *  is pruned — capture travels by delay records, not
 *  by synthetic functions. */
/** The structural key of a syntax tree: two trees
 *  with the same shape and text share a key, wherever
 *  they were written. Row line numbers are not part
 *  of a tree's identity. Synthetic functions are
 *  interned by this key — the same point-free chain
 *  or anonymous lambda, written twice, is one
 *  function at one address. */
function treeKey(tree: Tree): string {
  return JSON.stringify(tree, (k, v) => (k === "line" ? undefined : v));
}

function collectSynthetics(roots: readonly Tree[]): {
  anon: Map<string, string>;
  syn: Map<string, string>;
  reps: Map<string, Tree>;
} {
  const anon = new Map<string, string>();
  const syn = new Map<string, string>();
  const reps = new Map<string, Tree>();
  const walk = (tree: Tree): void => {
    if (tree.type === "lambda" && !anon.has(treeKey(tree))) {
      const name = `anon#${anon.size}`;
      anon.set(treeKey(tree), name);
      reps.set(name, tree);
    }
    if (tree.type === "compose" && !syn.has(treeKey(tree))) {
      const name = `syn#${syn.size}`;
      syn.set(treeKey(tree), name);
      reps.set(name, tree);
    }
    for (const v of Object.values(tree)) {
      if (Array.isArray(v)) {
        for (const x of v) {
          if (typeof x === "object" && x !== null && "type" in x) walk(x as Tree);
        }
      } else if (typeof v === "object" && v !== null && "type" in v) {
        walk(v as Tree);
      }
    }
  };
  for (const r of roots) walk(r);
  return { anon, syn, reps };
}

/** Compile a Sign source to a WebAssembly module, for
 *  the slice the operations determine. Definitions
 *  outside the slice are listed in `skipped`, never
 *  guessed at. */
/** The bare name at the spine head of an application,
 *  possibly under marks or brackets (the three shapes
 *  denOfTree resolves to a static denotation of that
 *  name), or undefined when the head is no bare name. */
function headNameOf(head: unknown): string | undefined {
  if (head === null || typeof head !== "object") return undefined;
  const h = head as { type?: unknown; text?: unknown; core?: unknown; inner?: unknown };
  if (h.type === "name") return typeof h.text === "string" ? h.text : undefined;
  if (h.type === "marked") return headNameOf(h.core);
  if (h.type === "bracket") return headNameOf(h.inner);
  return undefined;
}

/** The veto scan for the bracket law's harvest, as one
 *  collecting pass: which of `patNames` occur in this
 *  tree in a position the harvest cannot account for?
 *  The accounted positions are exactly the spine heads
 *  of applications outside composition/pointfree
 *  subtrees — every such application is checked through
 *  a static denotation, so the harvest sees its
 *  arguments. Any other occurrence (the name as a
 *  value, under a get, inside a composition whose
 *  stages the harvest does not model, inside another
 *  function's body as a captured value, …) means a
 *  call can reach the definition whose arguments no
 *  call site states, and the definition's mouths keep
 *  no harvested kinds.
 *
 *  This used to run once per pattern name over every
 *  definition — pattern names × definitions × tree
 *  size, the nested-scan square the DeadnessCache
 *  lesson names. The veto set is only read when the
 *  harvest starts, so it is collected then, in a
 *  single pass over each tree, and the walk stops
 *  once every pattern name stands vetoed. The
 *  collected set is exactly the per-name scan's: a
 *  blessed head is only marks/brackets around the
 *  name itself, so nothing else hides in its interior,
 *  and binding occurrences (pattern elements, param
 *  rows) carry no `text` and never counted. */
function collectVetoedPatterns(
  root: Tree | BlockBody,
  patNames: ReadonlySet<string>,
  vetoed: Set<string>,
): void {
  const walk = (n: unknown, inCP: boolean): void => {
    if (vetoed.size >= patNames.size) return;
    if (n === null || typeof n !== "object") return;
    if (Array.isArray(n)) {
      for (const x of n) walk(x, inCP);
      return;
    }
    const t = n as { type?: unknown };
    if (t.type === "name") {
      const text = (n as { text?: unknown }).text;
      if (typeof text === "string" && patNames.has(text)) vetoed.add(text);
      return;
    }
    if (t.type === "apply") {
      let head: unknown = n;
      const args: unknown[] = [];
      while ((head as { type?: unknown }).type === "apply") {
        args.push((head as { arg: unknown }).arg);
        head = (head as { fn: unknown }).fn;
      }
      const headName = headNameOf(head);
      const blessed = !inCP && headName !== undefined && patNames.has(headName);
      if (!blessed) walk(head, inCP);
      for (const a of args) walk(a, inCP);
      return;
    }
    if (t.type === "compose" || t.type === "pointfree") {
      for (const v of Object.values(n as object)) walk(v, true);
      return;
    }
    for (const v of Object.values(n as object)) walk(v, inCP);
  };
  walk(root, false);
}


/** The result shape a definition's wrapper snapshots
 *  and pins by: its derived kind as a CheckOk. */
function resultShapeOf(info: DefInfo): CheckOk {
  return info.kind === "fn"
    ? info.result
    : info.kind === "closure"
      ? { kind: "closure", ...(info.den !== undefined ? { den: info.den } : {}) }
      : info.kind === "seq"
        ? { kind: "seq", ...(info.elem !== undefined ? { elem: info.elem } : {}) }
        : info.kind === "struct"
          ? { kind: "struct", fields: info.fields }
          : info.kind === "addr"
            ? { kind: "addr", width: info.width }
            : info.kind === "uint"
              ? { kind: "uint" }
              : info.kind === "char"
                ? { kind: "char" }
                : { kind: "int" };
}

/** Heap-release eligibility (core0.2 lockstep).
 *  Shapes, after codegen.sn's hl* family: 1 scalar,
 *  4 scalar-or-old-record (allocated before entry,
 *  a pinned memo record, a static object, an input
 *  record), 2 fresh record, 0 unknown, 3 the join
 *  identity. A definition is rel=1 when its result
 *  is scalar (mark before the arguments, release
 *  after: argument records die with the call) and
 *  rel=2 when its result shape is 4 (mark after the
 *  arguments: callee-internal garbage dies, the
 *  result and the argument records stand). A value
 *  getter is eligible on the same terms (its memo
 *  record pins at the store).
 *
 *  Soundness rests on the escape taint: a definition
 *  that can write with `#`, read raw memory through
 *  an address, force a delay whose target only the
 *  record knows (its scalar-read result could be a
 *  record pointer), or store into an unshaped memo
 *  cell (whose deep pin cannot be shape-driven) is
 *  never eligible, and neither is anything standing
 *  on it. Every other escape from a release segment
 *  is the result (scalar, or old by shape), a memo
 *  cell (deep-pinned at the store), or an element
 *  of a surviving record (the container is allocated
 *  after its elements, so it stands in the segment
 *  too unless pinned, and a pinned container's
 *  reachable nodes are pinned with it). Freed
 *  pointers are therefore unreachable, and reuse
 *  cannot flip an identity observation. */
interface HeapAnalysis {
  readonly rel: ReadonlyMap<string, 1 | 2 | 3>;
  readonly getterPin: ReadonlySet<string>;
  readonly mayAlloc: ReadonlySet<string>;
  readonly getter: ReadonlySet<string>;
  readonly shapes: ReadonlyMap<string, number>;
  readonly boundShapes: ReadonlyMap<string, ReadonlyMap<string, number>>;
}

function heapJoin(a: number, b: number): number {
  if (a === 3) return b;
  if (b === 3 || a === b) return a;
  if ((a === 1 && b === 4) || (a === 4 && b === 1)) return 4;
  return 0;
}

interface HeapCtx {
  readonly infos: ReadonlyMap<string, DefInfo>;
  readonly anon: ReadonlyMap<string, string>;
  readonly syn: ReadonlyMap<string, string>;
  readonly shapes: ReadonlyMap<string, number>;
  readonly memo: ReadonlySet<string>;
  readonly inputs: ReadonlySet<string>;
  readonly bound: ReadonlyMap<string, number>;
  readonly env: CheckEnv;
}

function heapShapeOf(t: Tree | BlockBody, ctx: HeapCtx): number {
  if (t.type === "block") {
    const rows = t.rows;
    if (!rows.some((r) => r.type === "branch")) {
      let last: Tree | undefined;
      for (const r of rows) if (r.type === "row") last = r.tree;
      // A !_ row ends the block with the void pair.
      return last === undefined ? 1 : heapJoin(1, heapShapeOf(last, ctx));
    }
    let shape = 3;
    let hasDefault = false;
    for (const r of rows) {
      if (r.type === "row") {
        hasDefault = true;
        shape = heapJoin(shape, heapShapeOf(r.tree, ctx));
      } else shape = heapJoin(shape, heapShapeOf(r.value, ctx));
    }
    return hasDefault ? shape : heapJoin(shape, 1);
  }
  switch (t.type) {
    case "literal":
      if (t.text.startsWith("`")) return 2; // a string record
      return addrOfLiteral(t.text) !== undefined ? 0 : 1;
    case "void":
    case "unit":
      return 1;
    case "name": {
      const bound = ctx.bound.get(t.text);
      if (bound !== undefined) return bound;
      if (ctx.memo.has(t.text) || ctx.inputs.has(t.text)) return 4;
      const info = ctx.infos.get(t.text);
      if (info === undefined) return 0;
      if (info.kind === "fn") return 4; // the static object
      if (info.kind === "closure") {
        if (info.den === undefined) return 0;
        return info.den.caps.every((c) => [1, 3, 4].includes(heapShapeOf(c, ctx))) ? 4 : 0;
      }
      return ctx.shapes.get(t.text) ?? 0;
    }
    case "bracket":
      return t.inner.type === "construct" || t.inner.type === "product"
        ? 2
        : heapShapeOf(t.inner, ctx);
    case "construct":
    case "product":
    case "struct":
      return 2;
    case "lambda":
    case "compose":
    case "pointfree":
      return 4; // a bare function value: the static object
    case "marked": {
      if (t.marks.length === 1 && (t.marks[0] === "-" || t.marks[0] === "!!")) return 1;
      if (t.marks[0] === "$" || t.marks[0] === "@") {
        const den = markedDen(t.marks, t.core, ctx.env);
        if ("reason" in den) return 0; // a copied record, captures unknown
        return den.caps.every((c) => [1, 3, 4].includes(heapShapeOf(c, ctx))) ? 4 : 0;
      }
      return 0;
    }
    case "infix": {
      if (t.op === "#") return 0;
      if (t.op === "'") {
        if (t.right.type === "unit") return 1;
        const container = heapShapeOf(t.left, ctx);
        const dyn = dynKey(t.right);
        if (dyn !== undefined) return container === 4 ? 4 : container === 1 ? 1 : 0;
        const key = staticKey(t.right);
        if (key === undefined) return 0;
        if (key.kind === "slice" || key.kind === "one") return 2; // a copy
        return container === 4 ? 4 : container === 1 ? 1 : 0;
      }
      if (t.op === "&") return heapShapeOf(t.right, ctx);
      if (t.op === "|" || t.op === ";") return heapJoin(heapShapeOf(t.left, ctx), heapShapeOf(t.right, ctx));
      if (BINOP.has(t.op) || COMPARE.has(t.op) || ADDR_EXTRA.has(t.op)) return 1;
      return 0;
    }
    case "apply": {
      const { head, args: rawArgs } = spine(t);
      if (isFoldHead(head)) {
        const op = ((head as Extract<Tree, { type: "bracket" }>).inner as Extract<Tree, { type: "pointfree" }>).op;
        return op === "=" || op === "==" ? 0 : 1;
      }
      let den: ClosureDen | undefined;
      if (head.type === "name") den = denOfName(head.text, ctx.env);
      else if (head.type === "marked" && (head.marks[0] === "@" || head.marks[0] === "$")) {
        const d = markedDen(head.marks, head.core, ctx.env);
        if (!("reason" in d)) den = d;
      } else if (head.type === "bracket" || head.type === "compose" || head.type === "lambda") {
        const name = head.type === "compose" ? ctx.syn.get(treeKey(head)) : head.type === "lambda" ? ctx.anon.get(treeKey(head)) : undefined;
        if (name !== undefined) den = { target: name, caps: [] };
        else if (head.type === "bracket") {
          const inner = heapShapeOf(head, ctx);
          void inner;
          return 0;
        }
      }
      if (den === undefined) return 0; // a dynamic force: unknown
      const target = targetInfo(den, ctx.env);
      if (target === undefined) return 0;
      const args = spreadArgs(den, rawArgs, ctx.env);
      const all = [...den.caps, ...args];
      const argShapes = all.map((a) => heapShapeOf(a, ctx));
      const callee = ctx.shapes.get(den.target) ?? 0;
      let call: number;
      if (callee === 1) call = 1;
      else if (callee === 4) call = argShapes.every((s) => s === 1 || s === 3 || s === 4) ? 4 : 0;
      else if (callee === 2) call = 2;
      else if (callee === 3) call = 3;
      else call = 0;
      // The binding law's partial outcome: a delay
      // capturing the present arguments. Where it can
      // stand, the answer may be that delay instead.
      const total = all.length;
      const voidable = all.filter((a) => argMayBeVoid(a, ctx.env)).length;
      let partial = total < target.arity && !completableAt(target, total);
      if (!partial && voidable > 0) {
        for (let k = Math.max(0, total - voidable); k <= Math.min(total, target.arity); k++) {
          if (!completableAt(target, k)) partial = true;
        }
      }
      if (total > target.arity && voidable === 0) return 1; // the void pair
      if (!partial) return call;
      const capture = argShapes.every((s) => s === 1 || s === 3 || s === 4) ? 4 : 0;
      return heapJoin(call, capture);
    }
    default:
      return 0;
  }
}

/** May evaluating this tree allocate a heap record
 *  (directly, or through a may-allocate definition
 *  it stands on)? Under-approximation only costs a
 *  missed release. */
function heapExprMayAlloc(t: unknown, mayAlloc: ReadonlySet<string>, infos: ReadonlyMap<string, DefInfo>): boolean {
  if (t === null || typeof t !== "object") return false;
  if (Array.isArray(t)) return t.some((x) => heapExprMayAlloc(x, mayAlloc, infos));
  const node = t as { type?: string; text?: string; op?: string; right?: Tree; inner?: unknown };
  switch (node.type) {
    case "construct":
    case "product":
    case "struct":
      return true;
    case "literal":
      if (typeof node.text === "string" && node.text.startsWith("`")) return true;
      return false;
    case "infix":
      if (node.op === "'" && node.right !== undefined) {
        const k = staticKey(node.right);
        if (k !== undefined && (k.kind === "slice" || k.kind === "one")) return true;
      }
      break;
    case "name":
      if (typeof node.text === "string" && mayAlloc.has(node.text)) return true;
      return false;
    case "lambda":
      return false; // the body allocates when called, not at the lift
    default:
      break;
  }
  void infos;
  return Object.values(t).some((v) => heapExprMayAlloc(v, mayAlloc, infos));
}

function analyzeHeap(
  entries: readonly { name: string; tree: Tree }[],
  infos: ReadonlyMap<string, DefInfo>,
  anon: ReadonlyMap<string, string>,
  syn: ReadonlyMap<string, string>,
  memoNames: readonly string[],
  inputNames: ReadonlySet<string>,
  recWorkspace: ReadonlyMap<string, unknown>,
  refsOf: ReadonlyMap<string, { refs: ReadonlySet<string> }>,
): HeapAnalysis {
  const memo = new Set(memoNames);
  const live = entries.filter((en) => infos.has(en.name));
  const emptyEnv: CheckEnv = { params: new Map(), infos, anon, syn };
  // Memo cells the shape-driven deep pin cannot
  // traverse: storing into one is an escape.
  const unshapedMemo = new Set(
    memoNames.filter((n) => !fullyShaped(resultShapeOf(infos.get(n) as DefInfo), emptyEnv)),
  );
  // Bound-name shapes and the check environment of
  // each definition, as emission will see them.
  const boundShapes = new Map<string, Map<string, number>>();
  const envOf = new Map<string, CheckEnv>();
  for (const en of live) {
    const info = infos.get(en.name) as DefInfo;
    const bound = new Map<string, number>();
    const params = new Map<string, ParamKind>();
    if (info.kind === "fn") {
      const shape = defShape(en.tree);
      const seatRows = seatListOf(shape);
      const names = [...syn.values()].includes(en.name)
        ? Array.from({ length: info.arity }, (_, i) => `#${i}`)
        : seatRows !== undefined
          ? seatRows.map((r, i) => (r.type === "name" ? r.name : `#${i}`))
          : (shape.params ?? []);
      names.forEach((p, i) => {
        const kind = info.params[i] ?? "int";
        params.set(p, kind);
        // A plain mouth is kinded by its use: an
        // Int-kind word can still be a record the
        // caller handed in (a mixed vessel's element,
        // a projection's answer), so its shape is
        // scalar-or-old, never proved scalar.
        bound.set(p, 4);
      });
      if (info.patterns !== undefined) {
        for (const pat of info.patterns) {
          if (pat === undefined) continue;
          const spreads = new Set<string>();
          collectSpreads(pat, spreads);
          const boundNames = new Set<string>();
          patternNames(pat, boundNames);
          for (const b of boundNames) {
            // A spread binds the prologue's copy
            // (fresh); an element binds a word of the
            // incoming record (old or scalar).
            bound.set(b, spreads.has(b) ? 2 : 4);
            if (!params.has(b) && spreads.has(b)) params.set(b, "seq");
          }
        }
      }
      // A defaulted seat may bind its default's
      // value instead of the caller's.
      if (info.defaults !== undefined) {
        info.defaults.forEach((d, i) => {
          const p = names[i];
          if (d === undefined || p === undefined) return;
          const ctx: HeapCtx = { infos, anon, syn, shapes: new Map(), memo, inputs: inputNames, bound, env: { params, infos, anon, syn } };
          bound.set(p, heapJoin(bound.get(p) ?? 4, heapShapeOf(d, ctx)));
        });
      }
    }
    boundShapes.set(en.name, bound);
    envOf.set(en.name, { params, infos, anon, syn });
  }
  // Dependencies: syntactic references, plus the
  // anonymous/composition definitions a tree lifts.
  const depsOf = new Map<string, Set<string>>();
  const dependents = new Map<string, Set<string>>();
  for (const en of live) {
    const deps = new Set<string>([...(refsOf.get(en.name)?.refs ?? [])].filter((r) => infos.has(r)));
    const walkSyn = (t: unknown): void => {
      if (t === null || typeof t !== "object") return;
      if (Array.isArray(t)) { for (const x of t) walkSyn(x); return; }
      const node = t as Tree;
      if (node.type === "lambda") {
        const n = anon.get(treeKey(node));
        if (n !== undefined && infos.has(n)) deps.add(n);
        return;
      }
      if (node.type === "compose") {
        const n = syn.get(treeKey(node));
        if (n !== undefined && infos.has(n)) deps.add(n);
      }
      for (const v of Object.values(t)) walkSyn(v);
    };
    walkSyn(en.tree);
    depsOf.set(en.name, deps);
    for (const d of deps) {
      const set = dependents.get(d) ?? new Set<string>();
      set.add(en.name);
      dependents.set(d, set);
    }
  }
  // The escape taint, direct half.
  const directBad = (en: { name: string; tree: Tree }): boolean => {
    const info = infos.get(en.name) as DefInfo;
    if (resultShapeOf(info).kind === "addr") return true;
    let bad = false;
    const env = envOf.get(en.name) as CheckEnv;
    const walk = (t: Tree | BlockBody, bound: ReadonlySet<string>): void => {
      if (bad) return;
      if (t.type === "block") {
        for (const r of t.rows) {
          if (r.type === "row") walk(r.tree, bound);
          else { walk(r.cond, bound); walk(r.value, bound); }
        }
        return;
      }
      switch (t.type) {
        case "literal":
          if (addrOfLiteral(t.text) !== undefined) bad = true;
          return;
        case "name":
          if (!bound.has(t.text) && (unshapedMemo.has(t.text) || infos.get(t.text)?.kind === "addr")) bad = true;
          return;
        case "lambda": {
          const inner = new Set(bound);
          for (const p of t.params) inner.add(p);
          if (t.pattern !== undefined) patternNames(t.pattern, inner);
          const rows = t.seats ?? t.rows;
          if (rows !== undefined) {
            for (const r of rows) for (const n of seatNames(r)) inner.add(n);
            for (const r of rows) if (r.type === "name" && r.default !== undefined) walk(r.default, inner);
          }
          walk(t.body, inner);
          return;
        }
        case "struct": {
          const inner = new Set(bound);
          for (const f of t.fields) inner.add(f.name);
          for (const f of t.fields) walk(f.value, inner);
          return;
        }
        case "infix":
          if (t.op === "#") bad = true;
          walk(t.left, bound);
          walk(t.right, bound);
          return;
        case "marked": {
          // A dynamic force: @ of a record only the
          // record knows. A $ copy of such a record
          // is not itself an escape (its captures
          // escape only through a memo store, which
          // the unshaped-memo taint already covers).
          if (t.marks.includes("@") && "reason" in markedDen(t.marks, t.core, env)) bad = true;
          walk(t.core, bound);
          return;
        }
        case "apply": {
          const { head } = spine(t);
          if (head.type === "marked" && head.marks.includes("@") && "reason" in markedDen(head.marks, head.core, env)) bad = true;
          walk(t.fn, bound);
          walk(t.arg, bound);
          return;
        }
        default:
          for (const v of Object.values(t)) {
            if (Array.isArray(v)) for (const x of v) if (typeof x === "object" && x !== null) walk(x as unknown as Tree, bound);
            else if (typeof v === "object" && v !== null) walk(v as unknown as Tree, bound);
          }
          return;
      }
    };
    walk(en.tree, new Set());
    return bad;
  };
  const shapes = new Map<string, number>();
  const mayAlloc = new Set<string>();
  const bad = new Set<string>();
  const synNames = new Set(syn.values());
  for (const en of live) {
    const info = infos.get(en.name) as DefInfo;
    const kind = resultShapeOf(info).kind;
    shapes.set(en.name, kind === "int" || kind === "uint" || kind === "char" ? 1 : 3);
    if (directBad(en)) bad.add(en.name);
  }
  const directAlloc = (en: { name: string; tree: Tree }): boolean => {
    const info = infos.get(en.name) as DefInfo;
    const kind = resultShapeOf(info).kind;
    if (kind === "seq" || kind === "struct" || kind === "closure") return true; // the boundary/memo snapshot may copy
    if (recWorkspace.has(en.name)) return true; // the wrapper's workspace copy
    if (info.kind === "fn" && info.patterns !== undefined) {
      for (const pat of info.patterns) {
        if (pat === undefined) continue;
        const spreads = new Set<string>();
        collectSpreads(pat, spreads);
        if (spreads.size > 0) return true; // the prologue's rest copy
      }
    }
    return heapExprMayAlloc(en.tree, new Set(), infos);
  };
  const directAllocOf = new Map(live.map((en) => [en.name, directAlloc(en)] as const));
  // One worklist fixpoint for shapes (join-monotone),
  // may-allocate and the taint (both monotone sets).
  const queue = live.map((en) => en.name);
  const inQueue = new Set(queue);
  const enqueue = (name: string): void => {
    for (const d of dependents.get(name) ?? []) {
      if (!inQueue.has(d)) { inQueue.add(d); queue.push(d); }
    }
  };
  const treeOfLive = new Map(live.map((en) => [en.name, en.tree] as const));
  while (queue.length > 0) {
    const name = queue.shift() as string;
    inQueue.delete(name);
    const info = infos.get(name) as DefInfo;
    const tree = treeOfLive.get(name) as Tree;
    let changed = false;
    if (!bad.has(name) && [...(depsOf.get(name) ?? [])].some((d) => bad.has(d))) {
      bad.add(name);
      changed = true;
    }
    if (!mayAlloc.has(name) && (directAllocOf.get(name) === true || [...(depsOf.get(name) ?? [])].some((d) => mayAlloc.has(d)))) {
      mayAlloc.add(name);
      changed = true;
    }
    {
      // Every result's shape is walked, Int-kind
      // included: an Int kind is a use, not a birth,
      // and a body answering a pattern element or a
      // plain mouth answers scalar-or-old (4), which
      // is rel=2 — mark after the arguments — where
      // the standing scalar reading released the
      // very record the caller then read (headW
      // over either head).
      const ctx: HeapCtx = {
        infos, anon, syn, shapes, memo, inputs: inputNames,
        bound: boundShapes.get(name) as Map<string, number>,
        env: envOf.get(name) as CheckEnv,
      };
      let shape: number;
      if (info.kind === "closure") {
        shape = info.den === undefined ? 0 : info.den.caps.every((c) => [1, 3, 4].includes(heapShapeOf(c, ctx))) ? 4 : 0;
      } else if (synNames.has(name) && tree.type === "compose") {
        // Stages in written order; the flowing value
        // starts as the caller's (old).
        let flow = 4;
        for (const stage of tree.stages) {
          const den = liftDen(stage, ctx.env);
          if ("reason" in den) { flow = 0; break; }
          const s = shapes.get(den.target) ?? 0;
          const capShapes = den.caps.map((c) => heapShapeOf(c, ctx));
          flow = s === 1 ? 1 : s === 4 ? ([flow, ...capShapes].every((x) => x === 1 || x === 3 || x === 4) ? 4 : 0) : s;
        }
        shape = flow;
      } else {
        const body = tree.type === "lambda" ? tree.body : tree;
        shape = heapShapeOf(body, ctx);
      }
      const joined = heapJoin(shapes.get(name) as number, shape);
      if (joined !== shapes.get(name)) {
        shapes.set(name, joined);
        changed = true;
      }
    }
    if (changed) enqueue(name);
  }
  const rel = new Map<string, 1 | 2 | 3>();
  const getterPin = new Set<string>();
  const getter = new Set<string>();
  for (const n of inputNames) shapes.set(n, 4);
  for (const en of live) {
    if (bad.has(en.name)) continue;
    const info = infos.get(en.name) as DefInfo;
    const kind = resultShapeOf(info).kind;
    if (info.kind === "fn") {
      if ((kind === "int" || kind === "uint" || kind === "char") && shapes.get(en.name) === 1) rel.set(en.name, 1);
      else if (shapes.get(en.name) === 4) rel.set(en.name, 2);
      else if (kind === "int" || kind === "uint" || kind === "char") rel.set(en.name, 3);
    } else if (info.kind !== "closure" && mayAlloc.has(en.name)) {
      if (kind === "int" || kind === "uint" || kind === "char") {
        getter.add(en.name);
        if (shapes.get(en.name) !== 1) getterPin.add(en.name);
      }
      else if (memo.has(en.name) && !unshapedMemo.has(en.name)) getter.add(en.name);
    }
  }
  return { rel, mayAlloc, getter, getterPin, shapes, boundShapes };
}

export function compileProgram(source: string, header?: ReadonlyMap<string, HeaderSig>, options?: { imports?: ImportSources }): CompileResult {
  eitherEvidence = { harvested: false, results: new Map(), bindings: new Map() };
  eitherCurrentDef = null;
  const { rows: readRows } = readProgram(source, header, { ...(options?.imports !== undefined ? { imports: options.imports } : {}) });
  // The loop -> down expansion, shared with the
  // LLVM stage (src/expand.ts): an ordinary loop
  // writing is compiled as the down form it
  // expands to. The value stage never sees this.
  const rows = expandLoopRows(readRows, header ? new Set(header.keys()) : undefined);
  // A name defined twice keeps its first definition
  // (the value stage resolves the same way); a second
  // one would set the fixed point oscillating.
  const seen = new Set<string>();
  type DefineRow = Extract<(typeof rows)[number], { type: "define" }>;
  const defs: DefineRow[] = [];
  for (const r of rows) {
    if (r.type !== "define" || seen.has(r.name)) continue;
    seen.add(r.name);
    defs.push(r);
  }
  // The inputs: names the header states a host hands
  // in, that this file uses without defining. A name
  // the file also defines is a definition, not an
  // input — the definition wins. An input counts only
  // when some definition's tree stands on it.
  const defNames = new Set(defs.map((d) => d.name));
  const treeNames = (tree: Tree, out: Set<string>): void => {
    if (tree.type === "name") out.add(tree.text);
    for (const v of Object.values(tree)) {
      if (Array.isArray(v)) {
        for (const item of v) if (typeof item === "object" && item !== null) treeNames(item as Tree, out);
      } else if (typeof v === "object" && v !== null) treeNames(v as Tree, out);
    }
  };
  const usedNames = new Set<string>();
  for (const d of defs) treeNames(d.tree, usedNames);
  const inputSigs = [...(header ?? new Map<string, HeaderSig>())].filter(
    ([name, sig]) => sig.input !== undefined && !defNames.has(name) && usedNames.has(name),
  );
  const inputInfoOf = (sig: HeaderSig): DefInfo => {
    const input = sig.input as NonNullable<HeaderSig["input"]>;
    if (input.kind === "int") return { kind: "int", neverVoid: true };
    if (input.kind === "char") return { kind: "char", neverVoid: true };
    return { kind: "seq", neverVoid: true, elem: { kind: input.elem } };
  };
  const { anon, syn, reps } = collectSynthetics(defs.map((d) => d.tree));
  const synNames = new Set(syn.values());
  const entries: { name: string; tree: Tree }[] = [
    ...defs.map((d) => ({ name: d.name, tree: d.tree })),
    ...[...anon.values()].map((name) => ({ name, tree: reps.get(name) as Tree })),
    ...[...syn.values()].map((name) => ({ name, tree: reps.get(name) as Tree })),
  ];
  // The binding law's refusals stay inert until the
  // neverVoid fixpoint below has run: this set is
  // what infoOf hands to every check from then on.
  let lawSet: ReadonlySet<string> | undefined;
  const infoOf = (en: { name: string; tree: Tree }, map: ReadonlyMap<string, DefInfo>) =>
    synNames.has(en.name)
      ? composeFnInfo(en.tree as Extract<Tree, { type: "compose" }>, map, anon, syn, lawSet)
      : defInfo(en.tree, map, anon, syn, lawSet);

  // The slice, in two phases over the definitions'
  // kinds. Phase A resolves kinds: rounds re-derive
  // every definition's info from the previous round's,
  // keeping a shape-based provisional info wherever the
  // derivation cannot see yet (an early reason is not
  // final — its dependency's kind may still settle).
  // Phase B prunes: with kinds settled, a definition
  // whose check fails against the surviving infos is
  // removed with its reason, until nothing changes.
  const skipped = new Map<string, string>();
  // A provisional seat is the body's own reading of
  // the parameter, taken seat-blind: a parameter the
  // body reads as a sequence or as a function input is
  // provisionally one, so a recursive call meets
  // honest seats from the first round on.
  const provKinds = (body: Tree, names: readonly string[]): Map<string, ParamKind> => {
    const needs = scanParamNeeds(body, names);
    return new Map(
      names.map((p) => {
        const s = needs.get(p);
        const kind: ParamKind =
          s?.has("closure") === true ? "closure" : s?.has("seq") === true ? "seq" : "int";
        return [p, kind] as const;
      }),
    );
  };
  // A provisional RESULT kind, seeded from the body's
  // own shape: a definition whose arm is plainly a
  // sequence — a wide construct or product, an open
  // slice, a sequence parameter returned whole — is
  // provisionally a sequence, and so is one whose arm
  // is a bare call into a definition already seeded
  // that way (evidence propagates to a fixpoint). A
  // recursive call meets its own seed from the first
  // round on, so a cycle of definitions returning a
  // sequence through one another resolves without an
  // identity wrapper faking the kind. The seed is only
  // a starting point: Phase A still has to derive it,
  // and Phase B still prunes a definition whose check
  // fails against the settled table.
  const seqEvidence = new Map<string, boolean>();
  {
    const armsOf = (tree: Tree): Tree[] => {
      const out: Tree[] = [];
      const walk = (b: Tree | BlockBody): void => {
        if (b.type === "block") {
          for (const r of b.rows) walk(r.type === "branch" ? r.value : r.tree);
        } else out.push(b);
      };
      walk(tree.type === "lambda" ? tree.body : tree);
      return out;
    };
    const syntacticSeq = (t: Tree, seqParams: ReadonlySet<string>): boolean => {
      switch (t.type) {
        case "construct":
        case "product":
          return t.items.length >= 2;
        case "bracket":
          return (
            (t.inner.type === "construct" || t.inner.type === "product") &&
            t.inner.items.length >= 2
          );
        case "marked":
          return t.marks.includes("_~");
        case "infix":
          return (
            t.op === "'" &&
            t.right.type === "marked" &&
            (t.right.marks[0] === "_~" || t.right.marks[0] === "~")
          );
        case "name":
          return seqParams.has(t.text);
        default:
          return false;
      }
    };
    const bareTarget = (t: Tree): string | undefined => {
      if (t.type === "name") return t.text;
      if (t.type === "apply") {
        const { head } = spine(t);
        return head.type === "name" ? head.text : undefined;
      }
      return undefined;
    };
    const seqParamsOf = (tree: Tree): ReadonlySet<string> => {
      if (tree.type !== "lambda") return new Set();
      const shape = defShape(tree);
      // A name bound by a spread is the rest of a
      // sequence — a sequence by construction, the
      // same reading defInfo's derivation gives it.
      // The seed has to know it too, or a recursive
      // definition whose one arm returns that name
      // and whose other arm is the recursive call
      // itself meets its own provisional kind (a
      // number) at the merge and never settles.
      const spreads = new Set<string>();
      let names: readonly string[] = [];
      if (shape.pattern !== undefined) {
        const bound = new Set<string>();
        patternNames(shape.pattern, bound);
        collectSpreads(shape.pattern, spreads);
        names = [...bound];
      } else if (shape.params !== undefined) {
        names = shape.params;
      } else {
        const seatRows = seatListOf(shape);
        if (seatRows !== undefined) {
          names = seatRows.flatMap((r) => seatNames(r));
          for (const r of seatRows) if (r.type === "bracket") collectSpreads(r.elems, spreads);
        }
      }
      const prov = provKinds(tree.body as Tree, names);
      return new Set(names.filter((n) => prov.get(n) === "seq" || spreads.has(n)));
    };
    for (const en of entries) {
      const sp = seqParamsOf(en.tree);
      seqEvidence.set(en.name, armsOf(en.tree).some((a) => syntacticSeq(a, sp)));
    }
    for (let changed = true; changed; ) {
      changed = false;
      for (const en of entries) {
        if (seqEvidence.get(en.name) === true) continue;
        const hit = armsOf(en.tree).some((a) => {
          const target = bareTarget(a);
          return target !== undefined && seqEvidence.get(target) === true;
        });
        if (hit) {
          seqEvidence.set(en.name, true);
          changed = true;
        }
      }
    }
  }
  let infos = new Map<string, DefInfo>();
  for (const en of entries) {
    if (synNames.has(en.name)) {
      infos.set(en.name, { kind: "fn", arity: 1, result: { kind: "int" }, params: ["int"] });
      continue;
    }
    const shape = defShape(en.tree);
    if (shape.reason !== undefined) {
      if (!en.name.startsWith("anon#")) skipped.set(en.name, shape.reason);
    } else if (shape.pattern !== undefined || shape.rows !== undefined || shape.seats !== undefined) {
      const seatRows = seatListOf(shape) as readonly ParamRow[];
      const body = (en.tree as Extract<Tree, { type: "lambda" }>).body as Tree;
      const names = seatRows.flatMap((r) => seatNames(r));
      const prov = provKinds(body, names);
      infos.set(en.name, {
        kind: "fn",
        arity: seatRows.length,
        result: seqEvidence.get(en.name) === true ? { kind: "seq" } : { kind: "int" },
        params: seatRows.map((r) => (r.type === "bracket" ? "seq" : (prov.get(r.name) as ParamKind))),
        ...(shape.rows !== undefined
          ? { defaults: seatRows.map((r) => (r.type === "name" ? r.default : undefined)) }
          : {}),
      });
    } else if (shape.params !== undefined) {
      const body = (en.tree as Extract<Tree, { type: "lambda" }>).body as Tree;
      const prov = provKinds(body, shape.params);
      infos.set(en.name, {
        kind: "fn",
        arity: shape.params.length,
        result: seqEvidence.get(en.name) === true ? { kind: "seq" } : { kind: "int" },
        params: shape.params.map((p) => prov.get(p) as ParamKind),
      });
    } else infos.set(en.name, { kind: "int", neverVoid: false });
  }
  // An input's info is stated by the header and never
  // derived: it stands in the map from the first round
  // on, so a definition standing on an input resolves
  // against the shape the host will hand in.
  for (const [name, sig] of inputSigs) infos.set(name, inputInfoOf(sig));
  for (let round = 0; round <= entries.length + 2; round++) {
    const next = new Map<string, DefInfo>();
    for (const en of entries) {
      const provisional = infos.get(en.name);
      if (provisional === undefined) continue;
      const got = infoOf(en, infos);
      next.set(en.name, "reason" in got ? provisional : got.info);
    }
    for (const [name, sig] of inputSigs) next.set(name, inputInfoOf(sig));
    const stable = JSON.stringify([...next]) === JSON.stringify([...infos]);
    infos = next;
    if (stable) break;
  }
  const treeOf = new Map(entries.map((en) => [en.name, en.tree] as const));
  // Pure one-mouth pattern projections for CSE: a
  // definition whose single bracket seat destructures
  // the vessel and whose body only reads the bound
  // names (and calls other pure definitions) — the
  // headC/tailC/headW shape. Computed as a least
  // fixpoint over body purity; any doubt (output,
  // force, delay marks, unknown names, nested
  // functions) leaves the name out.
  const projFns = new Set<string>();
  {
    const pureBody = (t: Tree | BlockBody, bound: ReadonlySet<string>): boolean => {
      if (t.type === "block") return t.rows.every((r) => r.type === "row" ? pureBody(r.tree, bound) : pureBody(r.cond, bound) && pureBody(r.value, bound));
      switch (t.type) {
        case "literal": case "unit": case "void": return true;
        case "name": return bound.has(t.text);
        case "bracket": return pureBody(t.inner, bound);
        case "construct": case "product": return t.items.every((i) => pureBody(i, bound));
        case "infix": return t.op !== "#" && t.op !== "@" && pureBody(t.left, bound) && pureBody(t.right, bound);
        case "apply": {
          const { head, args } = spine(t);
          return head.type === "name" && pureFns.has(head.text) && args.every((a) => pureBody(a, bound));
        }
        default: return false;
      }
    };
    const pureFns = new Set<string>();
    let grew = true;
    while (grew) {
      grew = false;
      for (const en of entries) {
        if (pureFns.has(en.name) || en.tree.type !== "lambda") continue;
        const shape = defShape(en.tree);
        const seats = seatListOf(shape);
        if (seats === undefined) continue;
        const bound = new Set<string>();
        for (const seat of seats) {
          if (seat.type === "name") bound.add(seat.name);
          else patternNames(seat.elems, bound);
        }
        if (pureBody(en.tree.body, bound)) {
          pureFns.add(en.name);
          grew = true;
          if (seats.length === 1 && seats[0]?.type === "bracket") projFns.add(en.name);
        }
      }
    }
  }
  // Which definitions can never answer `!_`: start
  // from every compiled name (and every input, whose
  // header states it present) and disqualify any
  // whose body can answer `!_` under the current set,
  // to a fixpoint. The property is coinductive — a
  // recursive definition stands as long as every arm
  // stands — so the greatest fixpoint is the honest
  // one, and treeMayVoid is conservative at every
  // step, so a name leaves the set on any doubt. A
  // closure definition's value is a record, present
  // as it stands, and is never disqualified.
  const neverVoid = new Set<string>();
  // The binding law's own neverVoid set, computed
  // alongside: the same greatest fixpoint, but its
  // parameter reading is the binding discipline's —
  // a plain mouth's value arrives present (a pair
  // that reaches the body at all is present: the
  // prologue fills it or the call does not stand),
  // and a spread's binding is the sequence itself;
  // only a pattern's element positions can bind `!_`,
  // where an element is missing. The tail-call set
  // above keeps its blunter reading (any parameter
  // may vanish), which its own soundness argument
  // is stated in; the law's refusals need the
  // sharper one, or they refuse the stage's own
  // workload — every helper that answers a parameter
  // or a slice of one.
  const lawNeverVoid = new Set<string>();
  {
    const veOf = new Map<string, VoidEnv>();
    const lawVeOf = new Map<string, VoidEnv>();
    for (const en of entries) {
      const info = infos.get(en.name);
      if (info === undefined) continue;
      const shape = defShape(en.tree);
      const seatRows = seatListOf(shape);
      const paramNames = synNames.has(en.name)
        ? Array.from({ length: info.kind === "fn" ? info.arity : 0 }, (_, i) => `#${i}`)
        : info.kind === "fn" && seatRows !== undefined
          ? seatRows.map((r, i) => (r.type === "name" ? r.name : `#${i}`))
          : (shape.params ?? []);
      const paramKinds = new Map<string, ParamKind>(
        info.kind === "fn"
          ? paramNames.map((p, i) => [p, info.params[i] ?? "int"] as const)
          : [],
      );
      const paramSet = new Set(paramNames);
      const lawMayVoid = new Set<string>();
      const lawPresent = new Set(paramNames);
      if (info.kind === "fn" && info.patterns !== undefined) {
        const bound = new Set<string>();
        const spreads = new Set<string>();
        for (const pat of info.patterns) {
          if (pat !== undefined) {
            patternNames(pat, bound);
            collectSpreads(pat, spreads);
          }
        }
        for (const b of bound) {
          paramSet.add(b);
          if (!paramKinds.has(b)) paramKinds.set(b, "seq");
          if (spreads.has(b)) lawPresent.add(b);
          else lawMayVoid.add(b);
        }
      }
      veOf.set(en.name, {
        params: paramSet,
        cenv: { params: paramKinds, infos, anon, syn, neverVoid },
        neverVoid,
      });
      lawVeOf.set(en.name, {
        params: lawMayVoid,
        presentParams: lawPresent,
        cenv: { params: paramKinds, infos, anon, syn, neverVoid: lawNeverVoid },
        neverVoid: lawNeverVoid,
      });
    }
    for (const en of entries) if (infos.has(en.name)) neverVoid.add(en.name);
    for (const [name] of inputSigs) neverVoid.add(name);
    for (let changed = true; changed; ) {
      changed = false;
      for (const name of [...neverVoid]) {
        const ve = veOf.get(name);
        if (ve === undefined) continue; // an input: stated present
        if (infos.get(name)?.kind === "closure") continue; // a record is present
        const tree = treeOf.get(name) as Tree;
        const body = tree.type === "lambda" ? tree.body : tree;
        if (treeMayVoid(body, ve)) {
          neverVoid.delete(name);
          changed = true;
        }
      }
    }
    for (const en of entries) if (infos.has(en.name)) lawNeverVoid.add(en.name);
    for (const [name] of inputSigs) lawNeverVoid.add(name);
    for (let changed = true; changed; ) {
      changed = false;
      for (const name of [...lawNeverVoid]) {
        const ve = lawVeOf.get(name);
        if (ve === undefined) continue; // an input: stated present
        if (infos.get(name)?.kind === "closure") continue; // a record is present
        const tree = treeOf.get(name) as Tree;
        const body = tree.type === "lambda" ? tree.body : tree;
        if (treeMayVoid(body, ve)) {
          lawNeverVoid.delete(name);
          changed = true;
        }
      }
    }
  }
  // The binding law's second pass: with the
  // fixpoint's set in hand, the law's refusals go
  // live (lawSet is what infoOf now hands on), and
  // phase B runs once more — a definition the law
  // refuses is pruned with its reason, and its
  // dependents follow, exactly as in the first
  // pruning. Judged with the set, the refusals bite
  // only where a `!_` can truly arise; the stage's
  // own workload, whose calls the blunt reading
  // called may-be-`!_`, stands.
  lawSet = lawNeverVoid;
  for (let pass = 0, changed = true; changed && pass <= entries.length + 2; pass++) {
    changed = false;
    for (const en of entries) {
      if (!infos.has(en.name)) continue;
      const got = infoOf(en, infos);
      if ("reason" in got) {
        infos.delete(en.name);
        skipped.set(en.name, got.reason);
        changed = true;
      } else if (JSON.stringify(got.info) !== JSON.stringify(infos.get(en.name))) {
        infos.set(en.name, got.info);
        changed = true;
      }
    }
  }
  // The bracket law's harvest: with the infos settled,
  // re-check every surviving definition once with the
  // harvest live, so checkApplyDen can record what
  // kinds of values can land on each pattern mouth.
  // A definition is vetoed — its mouths keep no kinds,
  // and its projection stays exactly as it was — when
  // its name occurs anywhere the harvest cannot
  // account for (treeVetoesPattern), or when a
  // composition feeds one of its pattern mouths from
  // the flowing input. Anonymous pattern definitions
  // need no veto: their names never occur as name
  // nodes, so every call to them is a static
  // denotation the harvest sees.
  // Designer-asserted mouth kinds (the header's axiom
  // surface — see AssertedKind): collected here, where
  // the infos are settled, so an assertion naming a
  // mouth that is not a pattern mouth of a compiled
  // definition is refused loudly instead of silently
  // doing nothing. An assertion for a name this file
  // does not define is ignored, as every other header
  // entry for an absent name is; an assertion for a
  // definition the slice skipped is an error, since
  // the axiom's subject is gone. Seeded into every
  // harvest round below, REPLACING the harvested join
  // at the asserted mouth: the join is exactly what
  // the assertion exists to exclude a shape from, so
  // joining the assertion in would re-dilute it. The
  // price is stated at the declaration: a wrong or
  // stale assertion is a silent wrong answer.
  const asserted = new Map<string, ReadonlyMap<number, MouthKind>>();
  for (const [name, sig] of header ?? new Map<string, HeaderSig>()) {
    if (sig.assertedMouths === undefined) continue;
    const mouths = new Map<number, MouthKind>();
    sig.assertedMouths.forEach((kind, m) => {
      if (kind === undefined) return;
      const info = infos.get(name);
      if (info === undefined) {
        if (defNames.has(name))
          throw new Error(
            `an asserted mouth kind names ${name}.${m}, but ${name} did not compile`,
          );
        return;
      }
      if (info.kind !== "fn" || info.patterns?.[m] === undefined)
        throw new Error(
          `an asserted mouth kind names ${name}.${m}, which is not a pattern mouth`,
        );
      mouths.set(m, assertedMouthKind(kind));
    });
    if (mouths.size > 0) asserted.set(name, mouths);
  }
  const patternKinds = new Map<string, readonly (MouthKind | undefined)[]>();
  // The lattice fixpoint's result table, kept past
  // the harvest block when it converged: a result
  // the harvest proves a record refines a checker
  // result of Int below (headW's `w` is kinded by
  // its bare use, but the element it binds is a
  // record wherever the feeders state one — a
  // caller reading the answer as a scalar then
  // answers the record's address, prog12's a).
  // Vetoed pattern definitions are excluded: their
  // mouths are unaccounted, so their bindings —
  // and the result walked from them — state
  // nothing.
  let harvestedResults: ReadonlyMap<string, MouthKind> | undefined;
  let harvestedVetoed: ReadonlySet<string> | undefined;
  // Spine reuse, per pattern mouth: the whole-vessel
  // spread may bind the incoming record itself when a
  // gate proves the vessel's identity unobservable
  // (see feederFresh / dismantleOnlyDef). Computed in
  // the same round as the kinds, under the same vetoes.
  const patternReuse = new Map<string, readonly boolean[]>();
  // The recursion copy rule's workspace mouths, by
  // definition name: mouth index -> the spread
  // binding's name (see the gate below). A definition
  // standing here binds the incoming record itself at
  // those mouths in its raw twin; the one deep copy is
  // paid in its wrapper, and certified self tail calls
  // hand the workspace over without copying.
  const recWorkspace = new Map<string, ReadonlyMap<number, string>>();
  const recPrivates = new Map<string, ReadonlyMap<number, ReadonlySet<string>>>();
  // The answer-derivation fixpoint for the recursion
  // copy rule (see provOfValue), filled in the gate
  // block below.
  const deriv = new Map<string, { mouths: Set<number>; ok: boolean }>();
  {
    const patNames: string[] = [];
    for (const [name, info] of infos) {
      if (info.kind === "fn" && info.patterns !== undefined) patNames.push(name);
    }
    if (patNames.length > 0) {
      const liveEntries = entries.filter((en) => infos.has(en.name));
      const vetoed = new Set<string>();
      const vetoCandidates = new Set(patNames.filter((name) => !name.startsWith("anon#")));
      for (const en of liveEntries) {
        if (vetoed.size >= vetoCandidates.size) break;
        collectVetoedPatterns(en.tree, vetoCandidates, vetoed);
      }
      // The fresh-return fixpoint over the surviving
      // function definitions (monotone: entries only
      // ever turn true).
      const freshTable = new Map<string, boolean>();
      for (const en of liveEntries) {
        if (infos.get(en.name)?.kind === "fn") freshTable.set(en.name, false);
      }
      let grew = true;
      while (grew) {
        grew = false;
        for (const en of liveEntries) {
          if (freshTable.get(en.name) !== false) continue;
          if (bodyFresh(en.tree, freshTable, infos)) {
            freshTable.set(en.name, true);
            grew = true;
          }
        }
      }
      // The lattice fixpoint: rounds of harvest, each
      // re-checking every definition with the previous
      // round's binding and result tables live, then
      // deriving the next tables by walking bodies with
      // the bindings the harvested mouths state. Every
      // round's tables are sound given the previous
      // round's (the base round has none, which is the
      // standing harvest), so the last round's are.
      // Rounds stop at a fixpoint or the cap; the
      // pattern kinds and reuse below read the final
      // round's harvest.
      const entriesByName = new Map<string, Tree>(liveEntries.map((en) => [en.name, en.tree] as const));
      // A synthetic entry whose tree IS a named
      // definition's tree (the synthetics walk lifts
      // every lambda, definitions included) is that
      // definition for table purposes: no call ever
      // lands on the synthetic name, but its body's
      // re-check records feeder contributions, and
      // they must read the definition's own bindings,
      // not an empty-mouthed twin's.
      const twinOf = new Map<string, string>();
      for (const en of liveEntries) {
        if (!en.name.startsWith("anon#") && !en.name.startsWith("syn#")) continue;
        const named = defs.find((d) => d.tree === en.tree && infos.has(d.name));
        if (named !== undefined) twinOf.set(en.name, named.name);
      }
      let bindingTable = new Map<string, ReadonlyMap<string, MouthKind>>();
      let resultTable = new Map<string, MouthKind>();
      let harvest = new Map<string, (MouthKind | undefined)[]>();
      let freshHarvest = new Map<string, boolean[]>();
      kindClimb = true;
      let converged = false;
      // The harvest worklist: per definition, the
      // captured outcome of its last re-check — the
      // table reads it made (harvestDeps), the feeder
      // contributions and freshness it recorded, and
      // the compose vetoes it raised. A round whose
      // tables answer every recorded read the same
      // way (and whose climb reading matches) replays
      // the capture instead of re-checking: the check
      // is a function of those reads and of state
      // fixed across rounds (infos, the fresh table,
      // the law set), and its only side effects are
      // the three captured ones — nothing in a check
      // reads the veto set it adds to. Captures merge
      // in entry order, each definition's own joins
      // already folded inside its capture, so the
      // round's harvest is bit-identical to checking
      // every definition again.
      interface HarvestCapture {
        readonly climb: boolean;
        readonly deps: HarvestDeps;
        readonly contrib: Map<string, (MouthKind | undefined)[]>;
        readonly fresh: Map<string, boolean[]>;
        readonly vetoes: readonly string[];
      }
      const harvestCache = new Map<string, HarvestCapture>();
      const depsCurrent = (enName: string, deps: HarvestDeps): boolean => {
        const same = (a: MouthKind | undefined, b: MouthKind | undefined): boolean =>
          a === undefined || b === undefined ? a === b : kindEq(a, b, new Map());
        for (const [name, k] of deps.results) {
          if (!same(resultTable.get(name), k)) return false;
        }
        const bound = bindingTable.get(twinOf.get(enName) ?? enName);
        for (const [name, k] of deps.bindings) {
          if (!same(bound?.get(name), k)) return false;
        }
        return true;
      };
      const mergeCapture = (
        cap: HarvestCapture,
        h: Map<string, (MouthKind | undefined)[]>,
        fh: Map<string, boolean[]>,
      ): void => {
        for (const [name, slots] of cap.contrib) {
          let cur = h.get(name);
          if (cur === undefined) {
            cur = [];
            h.set(name, cur);
          }
          slots.forEach((k, m) => {
            if (k !== undefined) {
              const prev = (cur as (MouthKind | undefined)[])[m];
              (cur as (MouthKind | undefined)[])[m] =
                prev === undefined ? k : joinMouthKind(prev, k);
            }
          });
        }
        for (const [name, slots] of cap.fresh) {
          let cur = fh.get(name);
          if (cur === undefined) {
            cur = [];
            fh.set(name, cur);
          }
          slots.forEach((v, m) => {
            if (v !== undefined) {
              const arr = cur as boolean[];
              arr[m] = (arr[m] ?? true) && v;
            }
          });
        }
        for (const name of cap.vetoes) vetoed.add(name);
      };
      const runHarvest = (): [Map<string, (MouthKind | undefined)[]>, Map<string, boolean[]>] => {
        const h = new Map<string, (MouthKind | undefined)[]>();
        const fh = new Map<string, boolean[]>();
        freshReturnTable = freshTable;
        kindBindingTable = bindingTable;
        kindResultTable = resultTable;
        kindEntries = entriesByName;
        try {
          for (const en of liveEntries) {
            const cached = harvestCache.get(en.name);
            if (cached !== undefined && cached.climb === kindClimb && depsCurrent(en.name, cached.deps)) {
              mergeCapture(cached, h, fh);
              continue;
            }
            kindCurrentDef = twinOf.get(en.name) ?? en.name;
            // The per-check memos (see their declaration):
            // one definition's check is the widest span
            // over which the environment, the current
            // definition, and the tables are all fixed.
            checkMemo = new Map();
            feederMemo = new Map();
            vesselMemo = new Map();
            const deps: HarvestDeps = { results: new Map(), bindings: new Map() };
            const contrib = new Map<string, (MouthKind | undefined)[]>();
            const fresh = new Map<string, boolean[]>();
            const raised = new Set<string>();
            harvestDeps = deps;
            feederHarvest = contrib;
            feederFreshHarvest = fresh;
            composeVetoes = raised;
            try {
              infoOf(en, infos);
            } finally {
              kindCurrentDef = null;
              checkMemo = null;
              feederMemo = null;
              vesselMemo = null;
              harvestDeps = null;
              feederHarvest = null;
              feederFreshHarvest = null;
              composeVetoes = null;
            }
            const cap: HarvestCapture = {
              climb: kindClimb,
              deps,
              contrib,
              fresh,
              vetoes: [...raised],
            };
            harvestCache.set(en.name, cap);
            mergeCapture(cap, h, fh);
          }
        } finally {
          feederHarvest = null;
          feederFreshHarvest = null;
          composeVetoes = null;
          harvestDeps = null;
          freshReturnTable = null;
          kindBindingTable = null;
          kindResultTable = null;
          kindEntries = null;
        }
        // The designer's axioms replace the harvested
        // join at their mouths, every round, so the
        // derivation below (bindings, results) reads
        // the asserted fact and it flows downstream
        // like any proved kind. Replacement, never a
        // join: joining would re-admit the shape the
        // assertion excludes.
        for (const [name, mouths] of asserted) {
          const slots = h.get(name) ?? [];
          for (const [m, kind] of mouths) slots[m] = kind;
          h.set(name, slots);
        }
        return [h, fh];
      };
      for (let round = 0; round < 6; round++) {
        const [h, fh] = runHarvest();
        harvest = h;
        freshHarvest = fh;
        const ctx: KindCtx = { infos, anon, syn, lawSet, results: resultTable, entries: entriesByName, self: new Map() };
        const newBindings = new Map<string, ReadonlyMap<string, MouthKind>>();
        const newResults = new Map<string, MouthKind>();
        for (const en of liveEntries) {
          const info = infos.get(en.name);
          if (info === undefined) continue;
          const twin = twinOf.get(en.name);
          if (twin !== undefined) {
            const tb = newBindings.get(twin);
            if (tb !== undefined) newBindings.set(en.name, tb);
            const tr = newResults.get(twin);
            if (tr !== undefined) newResults.set(en.name, tr);
            continue;
          }
          const slots = harvest.get(en.name) ?? [];
          const frame = bindingsFromMouths(en.name, en.tree, slots, ctx, 0);
          newBindings.set(en.name, frame.bindings);
          newResults.set(en.name, resultKindOfDef(en.name, en.tree, info, slots, ctx, frame));
        }
        // Stability of the fixpoint, by structural
        // equality over the kind DAGs (kinds share
        // subobjects; a JSON comparison would unfold
        // the sharing and never finish on bundle-sized
        // tables).
        const kindSeen = new Map<MouthKind, Set<MouthKind>>();
        const resultsEq = (x: ReadonlyMap<string, MouthKind>, y: ReadonlyMap<string, MouthKind>): boolean => {
          if (x.size !== y.size) return false;
          for (const [n, k] of x) {
            const o = y.get(n);
            if (o === undefined || !kindEq(k, o, kindSeen)) return false;
          }
          return true;
        };
        const bindsEq = (
          x: ReadonlyMap<string, ReadonlyMap<string, MouthKind>>,
          y: ReadonlyMap<string, ReadonlyMap<string, MouthKind>>,
        ): boolean => {
          if (x.size !== y.size) return false;
          for (const [n, b] of x) {
            const o = y.get(n);
            if (o === undefined || o.size !== b.size) return false;
            for (const [bn, bk] of b) {
              const ok = o.get(bn);
              if (ok === undefined || !kindEq(bk, ok, kindSeen)) return false;
            }
          }
          return true;
        };
        const stable = resultsEq(newResults, resultTable) && bindsEq(newBindings, bindingTable);
        bindingTable = newBindings;
        resultTable = newResults;
        if (stable) {
          converged = true;
          break;
        }
      }
      if (!converged) {
        // The climb did not reach a fixpoint inside
        // the round cap, so its tables are not proven:
        // a not-yet-derived position could still be
        // hiding a value the kind does not state. Run
        // one last harvest with bottom resolving to
        // unknown at every table read (the standing
        // top semantics — each round of it is sound on
        // its own) and let extraction use that harvest
        // instead.
        kindClimb = false;
        const [h, fh] = runHarvest();
        harvest = h;
        freshHarvest = fh;
      }
      if (converged) {
        harvestedResults = resultTable;
        harvestedVetoed = vetoed;
        const mayRecord = (k: MouthKind | undefined): boolean =>
          k === undefined || resolveBottom(k).t !== "nonrecord";
        const eitherCtx: KindCtx = {
          infos, anon, syn, lawSet, results: resultTable, entries: entriesByName, self: new Map(),
        };
        eitherEvidence = {
          harvested: true,
          results: new Map(
            [...resultTable].map(([n, k]) => {
              if (vetoed.has(n)) return [n, true] as const;
              // An Int-kind value definition's table
              // entry states nonrecord by its kind; its
              // tree may state an either/unknown answer
              // bound to the name. Read the tree for
              // this evidence only — the table itself
              // stands for the openings and gates.
              const info = infos.get(n);
              const tree = entriesByName.get(n);
              if (info?.kind === "int" && tree !== undefined) {
                return [n, mayRecord(valueKindW(tree, eitherCtx, EMPTY_KIND_FRAME, new Set([n]), 0))] as const;
              }
              return [n, mayRecord(k)] as const;
            }),
          ),
          bindings: new Map(
            [...bindingTable].map(([n, binds]) => [
              n,
              new Map([...binds].map(([b, k]) => [b, vetoed.has(n) ? true : mayRecord(k)] as const)),
            ] as const),
          ),
        };
      }
      const entryByName = new Map(liveEntries.map((en) => [en.name, en] as const));
      // The answer-derivation fixpoint (monotone: mouth
      // sets only grow, ok only falls).
      for (const en of liveEntries) {
        if (infos.get(en.name)?.kind === "fn") deriv.set(en.name, { mouths: new Set(), ok: true });
      }
      {
        const pctx: ProvCtx = { infos, table: deriv };
        for (let changed = true; changed; ) {
          changed = false;
          for (const en of liveEntries) {
            const info = infos.get(en.name);
            if (info?.kind !== "fn") continue;
            const ent = deriv.get(en.name) as { mouths: Set<number>; ok: boolean };
            if (!ent.ok) continue;
            const env = provEnvOf(en.tree, info, pctx);
            const body = en.tree.type === "lambda" ? en.tree.body : en.tree;
            const p = body.type === "block" ? provOfBlock(body, env, pctx) : provOfValue(body, env, pctx);
            if (p.poison) {
              ent.ok = false;
              changed = true;
              continue;
            }
            for (const k of p.mouths) {
              if (!ent.mouths.has(k)) {
                ent.mouths.add(k);
                changed = true;
              }
            }
          }
        }
      }
      // The saturation scan over the surviving pattern
      // definitions, in one pass (the recursion copy
      // rule's second gate).
      const satCandidates = new Map<string, { arity: number; tree: Tree }>();
      for (const name of patNames) {
        if (vetoed.has(name) || name.startsWith("anon#")) continue;
        const info = infos.get(name);
        if (info?.kind !== "fn") continue;
        const entry = entryByName.get(name);
        if (entry === undefined) continue;
        satCandidates.set(name, { arity: info.arity, tree: entry.tree });
      }
      const saturation = collectSaturation(liveEntries, satCandidates);
      for (const name of patNames) {
        const info = infos.get(name);
        const assertion = asserted.get(name);
        // A vetoed definition's harvested slots are
        // unaccounted and state nothing — unless the
        // designer asserted a mouth: the axiom covers
        // every arrival, including the ones the harvest
        // cannot see, so the asserted slots stand (the
        // seed already replaced them in the harvest).
        // The reuse and recursion-copy gates below
        // still skip a vetoed definition: they rest on
        // harvest accounting (freshness), which no
        // assertion replaces.
        if (vetoed.has(name) && assertion === undefined) continue;
        const harvested = harvest.get(name) ?? [];
        const slots = vetoed.has(name)
          ? harvested.map((k, m) => (assertion?.has(m) === true ? k : undefined))
          : harvested;
        // Feeder slots state value kinds; a pattern
        // mouth receives its value wrapped (a scalar in
        // a length-1 vessel), so the mouth kinds apply
        // the wrap at pattern mouths.
        patternKinds.set(
          name,
          slots.map((k, m) => {
            // A climbed kind can still carry bottom in
            // a position the fixpoint never reached;
            // at the boundary to emission it states
            // unknown there, never bottom.
            const rk = k !== undefined ? resolveBottom(k) : k;
            return rk !== undefined && info?.kind === "fn" && info.patterns?.[m] !== undefined ? wrapPatternValue(rk) : rk;
          }),
        );
        if (vetoed.has(name)) continue;
        if (info?.kind !== "fn" || info.patterns === undefined) continue;
        const kinds = patternKinds.get(name) ?? [];
        const fresh = freshHarvest.get(name) ?? [];
        const entry = entryByName.get(name);
        const reuse: boolean[] = [];
        const recMap = new Map<number, string>();
        info.patterns.forEach((pat, m) => {
          if (pat === undefined || pat.length !== 1) return;
          const only = pat[0] as PatternElem;
          if (only.type !== "spread") return;
          // The kind fence: a genuine vessel must be
          // what arrives — a feeder that may answer a
          // function contributes unknown, and the gate
          // stays shut (the copy path is byte-identical
          // there, as the bracket law left it).
          if (kinds[m]?.t !== "record" && kinds[m]?.t !== "shapes") return;
          if (fresh[m] === true) {
            reuse[m] = true;
            return;
          }
          if (entry !== undefined && dismantleOnlyDef(entry.tree, info, only.name)) {
            reuse[m] = true;
          }
          // The recursion copy rule (the designer's
          // ruling, 2026-12-10): a directly
          // self-recursive definition whose every
          // application is saturated — so it never
          // forms a delay — and whose body keeps the
          // workspace unobservable (workspaceWalk) may
          // bind the incoming record itself here; the
          // one deep copy moves to the wrapper, and
          // certified self tail calls hand the
          // workspace over without copying. A mouth
          // gate A already covers needs no rule (its
          // vessel is fresh at every entry).
          const sat = saturation.get(name);
          if (
            entry !== undefined &&
            sat !== undefined &&
            sat.saturated &&
            sat.selfCalls > 0 &&
            only.name !== name &&
            recBindingOk(entry.tree, info, only.name) &&
            workspaceWalk(
              entry.tree.type === "lambda" ? entry.tree.body : entry.tree,
              only.name,
              name,
              info.arity,
              infos,
              "ans",
            )
          ) {
            recMap.set(m, only.name);
            reuse[m] = true;
          }
        });
        if (reuse.some((r) => r === true)) patternReuse.set(name, reuse);
        if (recMap.size > 0) {
          recWorkspace.set(name, recMap);
          // The recursion shallow condition's private
          // bindings, per workspace mouth: the names
          // of the definition's OTHER whole-vessel
          // spread seats, each bound exactly once in
          // the signature. Such a binding was born at
          // this definition's entry passage — gate B
          // cannot also hold for it (its walk reads a
          // call argument as an escape, and the sites
          // this serves are call arguments), gate A
          // binds a fresh feeder, a fellow workspace
          // mouth binds the wrapper's copy, and an
          // ungated mouth binds the prologue's copy:
          // every road ends at a record born inside
          // the recursion, held under no outside name.
          if (entry !== undefined && info.patterns !== undefined) {
            const seats = seatListOf(defShape(entry.tree));
            const bindCount = new Map<string, number>();
            if (seats !== undefined) {
              for (const s of seats) for (const n of seatNames(s)) bindCount.set(n, (bindCount.get(n) ?? 0) + 1);
            }
            const wholeSpreads = new Map<number, string>();
            info.patterns.forEach((pat, j) => {
              if (pat === undefined || pat.length !== 1) return;
              const only = pat[0] as PatternElem;
              if (only.type === "spread" && bindCount.get(only.name) === 1) wholeSpreads.set(j, only.name);
            });
            const privMap = new Map<number, ReadonlySet<string>>();
            for (const m of recMap.keys()) {
              const set = new Set<string>();
              for (const [j, n] of wholeSpreads) if (j !== m) set.add(n);
              if (set.size > 0) privMap.set(m, set);
            }
            if (privMap.size > 0) recPrivates.set(name, privMap);
          }
        }
      }
    }
  }
  // Refine checker results the harvest proves are
  // records (see harvestedResults above), then
  // re-check every definition against the refined
  // table: a caller that read such an answer as a
  // number — arithmetic over a record's address,
  // silently — is pruned with its reason instead,
  // and its dependents follow. The refinement is
  // re-applied over each re-derived info, whose own
  // derivation still kinds a bare pattern name by
  // its use. A result the harvest states scalar,
  // either, or unknown keeps the checker's kind:
  // a spread answer's representation is a vessel
  // even where the value stage answers the scalar
  // (planFromKind), and an either answer has no
  // single compiled kind to state.
  if (harvestedResults !== undefined) {
    const checkKindOf = (k: MouthKind): CheckOk | undefined => {
      if (k.t === "nonrecord") return { kind: "int" };
      if (k.t === "record" || k.t === "shapes") {
        const elem = checkKindOf(vesselElemKind(k));
        return { kind: "seq", ...(elem !== undefined ? { elem } : {}) };
      }
      return undefined;
    };
    const refine = (name: string, info: DefInfo): DefInfo => {
      if (harvestedVetoed?.has(name) === true) return info;
      const k = harvestedResults?.get(name);
      if (k === undefined || (k.t !== "record" && k.t !== "shapes")) return info;
      const seq = checkKindOf(k) as CheckOk;
      if (info.kind === "fn" && info.result.kind === "int") return { ...info, result: seq };
      if (info.kind === "closure" && info.result.kind === "int") return { ...info, result: seq };
      if (info.kind === "int") {
        return {
          kind: "seq",
          neverVoid: info.neverVoid,
          ...(seq.kind === "seq" && seq.elem !== undefined ? { elem: seq.elem } : {}),
        };
      }
      return info;
    };
    for (const [name, info] of infos) infos.set(name, refine(name, info));
    for (let pass = 0, changed = true; changed && pass <= entries.length + 2; pass++) {
      changed = false;
      for (const en of entries) {
        if (!infos.has(en.name)) continue;
        eitherCurrentDef = en.name;
        const got = infoOf(en, infos);
        eitherCurrentDef = null;
        if ("reason" in got) {
          infos.delete(en.name);
          skipped.set(en.name, got.reason);
          changed = true;
        } else {
          const refined = refine(en.name, got.info);
          if (JSON.stringify(refined) !== JSON.stringify(infos.get(en.name))) {
            infos.set(en.name, refined);
            changed = true;
          }
        }
      }
    }
  }
  const compiled = defs.filter((d) => infos.has(d.name));
  const anonLive = [...anon.values()].filter((name) => infos.has(name));
  const synLive = [...syn.values()].filter((name) => infos.has(name));
  const fnNames = [...compiled.map((d) => d.name), ...anonLive, ...synLive, ...inputSigs.map(([n]) => n)];
  const index = new Map(fnNames.map((n, i) => [n, i] as const));
  const rawIndex = new Map(fnNames.map((n, i) => [n, i + fnNames.length] as const));

  // Which value definitions are computed once and
  // shared by every later reference. A definition
  // whose computing writes output is recomputed at
  // each reference instead, so its writes happen as
  // often as they did before sharing: it is tainted.
  // Taint starts at any body that writes with `#`
  // and spreads to every definition whose body
  // mentions a tainted name outside its own
  // binders. The walk is syntactic and conservative
  // — a get's key is walked too, though the slice
  // only ever emits literal keys — because
  // under-tainting would drop a write.
  const memoNames: string[] = [];
  const refsOf = new Map<string, { refs: Set<string>; writes: boolean }>();
  {
    function walkTree(
      t: Tree,
      bound: ReadonlySet<string>,
      acc: { refs: Set<string>; writes: boolean },
    ): void {
      switch (t.type) {
        case "name":
          if (!bound.has(t.text)) acc.refs.add(t.text);
          return;
        case "literal":
        case "unit":
        case "void":
          return;
        case "bracket":
          walkTree(t.inner, bound, acc);
          return;
        case "lambda": {
          const inner = new Set(bound);
          for (const p of t.params) inner.add(p);
          if (t.pattern !== undefined) patternNames(t.pattern, inner);
          const rows = t.seats ?? t.rows;
          if (rows !== undefined) {
            for (const r of rows) for (const n of seatNames(r)) inner.add(n);
            for (const r of rows) {
              if (r.type === "name" && r.default !== undefined) walkTree(r.default, inner, acc);
            }
          }
          walkBody(t.body, inner, acc);
          return;
        }
        case "struct": {
          const inner = new Set(bound);
          for (const f of t.fields) inner.add(f.name);
          for (const f of t.fields) walkTree(f.value, inner, acc);
          return;
        }
        case "infix":
          if (t.op === "#") acc.writes = true;
          walkTree(t.left, bound, acc);
          walkTree(t.right, bound, acc);
          return;
        case "product":
        case "construct":
          for (const item of t.items) walkTree(item, bound, acc);
          return;
        case "compose":
          for (const s of t.stages) walkTree(s, bound, acc);
          return;
        case "apply":
          walkTree(t.fn, bound, acc);
          walkTree(t.arg, bound, acc);
          return;
        case "pointfree":
          for (const a of t.args) walkTree(a, bound, acc);
          return;
        case "marked":
          walkTree(t.core, bound, acc);
          return;
      }
    }
    function walkBody(
      body: Tree | BlockBody,
      bound: ReadonlySet<string>,
      acc: { refs: Set<string>; writes: boolean },
    ): void {
      if (body.type === "block") {
        for (const row of body.rows) {
          if (row.type === "row") walkTree(row.tree, bound, acc);
          else {
            walkTree(row.cond, bound, acc);
            walkBody(row.value, bound, acc);
          }
        }
        return;
      }
      walkTree(body, bound, acc);
    }
    for (const en of entries) {
      if (!infos.has(en.name)) continue;
      const acc = { refs: new Set<string>(), writes: false };
      walkTree(en.tree, new Set(), acc);
      refsOf.set(en.name, acc);
    }
    const tainted = new Set<string>();
    for (const [name, acc] of refsOf) if (acc.writes) tainted.add(name);
    for (let changed = true; changed; ) {
      changed = false;
      for (const [name, acc] of refsOf) {
        if (tainted.has(name)) continue;
        for (const r of acc.refs) {
          if (tainted.has(r)) {
            tainted.add(name);
            changed = true;
            break;
          }
        }
      }
    }
    const inputNames = new Set(inputSigs.map(([n]) => n));
    for (const n of fnNames) {
      const info = infos.get(n) as DefInfo;
      if (info.kind === "fn" || info.kind === "closure") continue;
      if (inputNames.has(n) || tainted.has(n)) continue;
      memoNames.push(n);
    }
  }
  // Which shared definitions a reference substitutes
  // instead of sharing. Substitution and sharing are
  // the same reading — a definition is a snapshot —
  // but they pull opposite ways on speed: a reference
  // through the cell pays a call and a done-check, a
  // substituted reference pays the body's own cost
  // again. The bench in examples/bench-substitution.ts
  // measures the call-and-check at about 2.4 ns a
  // reference on a hot loop (the all-shared loop runs
  // ~28 ms where the same loop with the literal
  // written in runs ~22 ms), and a body of a handful
  // of nodes costs less than that to recompute — so
  // the line is drawn at an expanded size of 8 nodes.
  // The size is the definition body's tree-node
  // count, expanded through other substituted
  // definitions (the .st now carries each
  // definition's own body size in this same count,
  // in its size section; the tree count here is
  // that same measure, taken where the tree is in
  // hand). Only a
  // scalar kind is substituted — an Int or a Char,
  // whose copy no program can tell from the shared
  // word (a float definition is outside this stage's
  // slice altogether). A record-valued definition
  // keeps its cell: a record has an address, and an
  // address can be observed. Three more guards keep
  // the copy honest: the expanded body may not read
  // an input (an input's name is a live read, not a
  // snapshot — a definition standing on one keeps
  // the answer it first computed), may not cycle
  // (its expansion must end), and — checked where a
  // reference is emitted — may not have a free name
  // the referencing frame binds as a parameter,
  // which the inline body would capture. The
  // definition's own wrapper and cell stand either
  // way: its export answers through them, and a
  // reference in tail position, or one whose frame
  // binds a name the body mentions, goes through
  // the cell as before.
  const SUBST_MAX = 8;
  const subst = new Map<string, { tree: Tree; refs: ReadonlySet<string> }>();
  {
    function treeSize(t: Tree): number {
      switch (t.type) {
        case "literal":
        case "name":
        case "unit":
        case "void":
          return 1;
        case "bracket":
          return 1 + treeSize(t.inner);
        case "marked":
          return 1 + treeSize(t.core);
        case "infix":
          return 1 + treeSize(t.left) + treeSize(t.right);
        case "apply":
          return 1 + treeSize(t.fn) + treeSize(t.arg);
        case "product":
        case "construct":
          return 1 + t.items.reduce((n, i) => n + treeSize(i), 0);
        case "compose":
          return 1 + t.stages.reduce((n, s) => n + treeSize(s), 0);
        case "pointfree":
          return 1 + t.args.reduce((n, a) => n + treeSize(a), 0);
        case "struct":
          return 1 + t.fields.reduce((n, f) => n + treeSize(f.value), 0);
        case "lambda": {
          let n = 1;
          const rows = t.seats ?? t.rows;
          if (rows !== undefined) {
            for (const r of rows) if (r.type === "name" && r.default !== undefined) n += treeSize(r.default);
          }
          return n + bodySize(t.body);
        }
      }
    }
    function bodySize(b: Tree | BlockBody): number {
      if (b.type !== "block") return treeSize(b);
      let n = 1;
      for (const row of b.rows) {
        n += row.type === "row" ? treeSize(row.tree) : treeSize(row.cond) + bodySize(row.value);
      }
      return n;
    }
    const inputNames = new Set(inputSigs.map(([n]) => n));
    const candidates = new Set(
      memoNames.filter((n) => {
        const kind = (infos.get(n) as DefInfo).kind;
        if (kind !== "int" && kind !== "char") return false;
        // A definition whose body may answer the
        // function itself (the binding law) is read
        // through its cell: the conversion to the
        // boundary's pair stands at the definition's
        // own root, and a substituted reference would
        // re-emit the body away from that root.
        const env: CheckEnv = { params: new Map(), infos, anon, syn, neverVoid: lawSet };
        return !treeMayAnswerFn(treeOf.get(n) as Tree, env);
      }),
    );
    // A candidate that reaches itself through other
    // candidates would expand forever; it and every
    // candidate standing on it keep the cell.
    const reachesSelf = (start: string): boolean => {
      const seen = new Set<string>();
      const walk = (n: string): boolean => {
        for (const r of refsOf.get(n)?.refs ?? []) {
          if (r === start) return true;
          if (!candidates.has(r) || seen.has(r)) continue;
          seen.add(r);
          if (walk(r)) return true;
        }
        return false;
      };
      return walk(start);
    };
    const live = new Set([...candidates].filter((n) => !reachesSelf(n)));
    // The expanded size and free-name set of a
    // definition, with references to other live
    // candidates expanded and every other reference
    // counted as the one node it is. A definition
    // leaves the live set while its expansion reads
    // an input or outgrows the line; removals only
    // shrink other expansions, so this settles.
    const expanded = (start: string): { size: number; refs: Set<string> } => {
      const memo = new Map<string, { size: number; refs: Set<string> }>();
      const go = (n: string): { size: number; refs: Set<string> } => {
        const hit = memo.get(n);
        if (hit !== undefined) return hit;
        const tree = treeOf.get(n) as Tree;
        const refs = new Set<string>();
        let size = treeSize(tree);
        for (const r of refsOf.get(n)?.refs ?? []) {
          refs.add(r); // the name node itself is looked up in the frame
          if (live.has(r)) {
            const sub = go(r);
            size += sub.size - 1; // the name node expands into the body
            for (const x of sub.refs) refs.add(x);
          }
        }
        const out = { size, refs };
        memo.set(n, out);
        return out;
      };
      return go(start);
    };
    for (let changed = true; changed; ) {
      changed = false;
      for (const n of [...live]) {
        const { size, refs } = expanded(n);
        if (size > SUBST_MAX || [...refs].some((r) => inputNames.has(r))) {
          live.delete(n);
          changed = true;
        }
      }
    }
    for (const n of live) {
      subst.set(n, { tree: treeOf.get(n) as Tree, refs: expanded(n).refs });
    }
  }
  // The heap-list release analysis (see analyzeHeap):
  // shapes, may-allocate, the escape taint, and the
  // rel/getter eligibility emission reads.
  const heap = analyzeHeap(
    entries, infos, anon, syn, memoNames,
    new Set(inputSigs.map(([n]) => n)), recWorkspace, refsOf,
  );
  const arities: Record<string, number> = {};
  const closures: string[] = [];
  const sequences: string[] = [];
  const structures: string[] = [];
  for (const d of compiled) {
    const info = infos.get(d.name) as DefInfo;
    if (info.kind === "fn") arities[d.name] = info.arity;
    else if (info.kind === "closure") {
      arities[d.name] = info.den !== undefined
        ? (infos.get(info.den.target) as FnInfo).arity - info.den.caps.length
        : 0;
      closures.push(d.name);
    } else {
      arities[d.name] = 0;
      if (info.kind === "seq") sequences.push(d.name);
      if (info.kind === "struct") structures.push(d.name);
    }
  }
  const maxArity = Math.max(
    0,
    ...fnNames.map((n) => {
      const info = infos.get(n) as DefInfo;
      return info.kind === "fn" ? info.arity : 0;
    }),
  );
  const aritiesPresent = [
    ...new Set(
      fnNames
        .map((n) => infos.get(n) as DefInfo)
        .filter((i) => i.kind === "fn")
        .map((i) => (i as FnInfo).arity),
    ),
  ].sort((a, b) => a - b);
  const defaultedArities = [
    ...new Set(
      fnNames
        .map((n) => infos.get(n) as DefInfo)
        .filter((i) => i.kind === "fn" && i.defaults?.some((d) => d !== undefined))
        .map((i) => (i as FnInfo).arity),
    ),
  ].sort((a, b) => a - b);
  // A defaulted function's type takes (value, flag)
  // pairs; its type index follows the plain ones.
  const pairTypes = new Map<number, number>(
    defaultedArities.map((k, i) => [k, maxArity + 1 + i] as const),
  );
  const isDefaulted = (n: string): boolean => {
    const i = infos.get(n);
    return i?.kind === "fn" && i.defaults?.some((d) => d !== undefined) === true;
  };
  const defaultedIndices = new Map<number, number[]>();
  for (const n of fnNames) {
    if (!isDefaulted(n)) continue;
    const k = (infos.get(n) as FnInfo).arity;
    const list = defaultedIndices.get(k) ?? [];
    list.push(index.get(n) as number);
    defaultedIndices.set(k, list);
  }
  // The input cells sit between the static function
  // objects and the heap, one per input in header
  // order. A host writes each input's value — or, for
  // a sequence, its record's address — into the
  // input's cell before calling any export. They must
  // not sit in the heap's growth path: a program that
  // allocates heavily would overwrite them mid-run
  // (measured: the self-host lexer's heap crossed the
  // old cells, just under the scratch, within one
  // token pass). Above the statics the heap starts
  // over them and only grows away.
  const staticBytes = fnNames.length * 64;
  const inputCells = new Map<string, number>(
    inputSigs.map(([name], i) => [name, staticBytes + 8 * i] as const),
  );
  // The shared-value cells sit right above the input
  // cells, one (value, present, done) triple of i64
  // words per shared definition, in the same safe
  // ground: the heap starts above them and only
  // grows away. Memory starts zeroed, so every done
  // word starts at "not computed yet".
  const memoCells = new Map<string, number>(
    memoNames.map(
      (name, j) => [name, staticBytes + 8 * inputSigs.length + 24 * j] as const,
    ),
  );
  // Above the cells stand the heap list's sink slot
  // and its 64 exact-size free-list buckets, zeroed
  // with the rest of memory; the heap starts above
  // them and only grows away.
  const heapFree = staticBytes + 8 * inputSigs.length + 24 * memoNames.length + 8;
  const heapStart = heapFree + 64 * 8;
  // The memory holds the statics, the cells, the heap,
  // the delay stack and the scratch, in that order from
  // the bottom — but the arena is GiB-scale: the memory
  // declares at least 8 GiB, the
  // heap grows up from the cells, and the delay stack
  // and the scratch sit at the arena's top, growing
  // down. The low layout (statics, cells, heap start)
  // is exactly what it always was; only the top moved.
  // The window used to be sized from the statics alone
  // — for the self-hosted compiler, a 26,392-byte gap
  // between the heap's start and the delay stack's
  // origin — and one evaluation's delay traffic (the
  // lexer's, ~20 bytes per source character, left
  // standing by memoized stores) drove $dsp through
  // zero and trapped: the delay window, not the heap,
  // was the ceiling on input size (measured,
  // probes/heap-phases). The top was 4 GiB (the old
  // i32 ceiling) until the ladder climb of 2026-12-11
  // measured C1 compiling its own bundle: stage 1
  // ends at a heap of 3.46 GiB and the whole bytes()
  // run at 5.45 GiB — past the 4 GiB top, through
  // where the delay stack sat. That run survived
  // (no live delay segment in the heap's path), but
  // the collision is latent unsoundness, not room.
  // 8 GiB puts the delay stack clear of the appetite
  // (probes/ladder).
  // A declared minimum is a
  // reservation, not a commitment — engines map the
  // arena without touching its pages — and hosts may
  // still grow the memory past the arena, as the
  // self-host harness grows it for the input records
  // it parks at the top.
  const scratchSize = 8 * (2 * maxArity + 4);
  const memTop = Math.max(2 * 65536 * 65536, Math.ceil((heapStart + scratchSize) / 65536) * 65536);
  // Dynamic-force scratch at the top of the memory: the
  // added arguments, then the dispatch's chosen values.
  const scratch = memTop - scratchSize;
  const scratch2 = scratch + 8 * maxArity;

  // One type per arity: (i64^k) -> (i64, i32); type k
  // is arity k. Then one pair type per defaulted
  // arity: ((i64, i32)^k) -> (i64, i32).
  const types = section(
    1,
    vec([
      ...Array.from({ length: maxArity + 1 }, (_, k) => [
        0x60,
        ...uleb(k),
        ...Array(k).fill(0x7e),
        0x02,
        0x7e,
        0x7f,
      ]),
      ...defaultedArities.map((k) => [
        0x60,
        ...uleb(2 * k),
        ...Array.from({ length: k }, () => [0x7e, 0x7f]).flat(),
        0x02,
        0x7e,
        0x7f,
      ]),
      [0x60, 0x01, 0x7e, 0x01, 0x7e], // heap alloc: (i64) -> i64
      [0x60, 0x00, 0x01, 0x7e], // heap mark: () -> i64
      [0x60, 0x01, 0x7e, 0x00], // heap release/pin: (i64) -> ()
    ]),
  );
  const heapTypeBase = maxArity + 1 + defaultedArities.length;
  // Every definition is emitted twice — a wrapper
  // and its raw twin, at the same type (see rawIndex).
  const typeIdxOf = (n: string): number[] => {
    const info = infos.get(n) as DefInfo;
    if (info.kind === "fn" && isDefaulted(n)) {
      return uleb(pairTypes.get(info.arity) as number);
    }
    return uleb(info.kind === "fn" ? info.arity : 0);
  };
  const funcs = section(
    3,
    vec([
      ...fnNames.map(typeIdxOf),
      ...fnNames.map(typeIdxOf),
      // The heap helpers, after the raw twins:
      // alloc, mark, release, pin.
      uleb(heapTypeBase), uleb(heapTypeBase + 1), uleb(heapTypeBase + 2), uleb(heapTypeBase + 2),
    ]),
  );
  const table = section(4, vec([[0x70, 0x00, ...uleb(fnNames.length)]])); // funcref table
  const memory = section(5, vec([[0x04, ...uleb(memTop / 65536)]])); // memory64 (i64 addresses), min pages only: statics, cells, heap, delay stack, scratch
  // The static function objects fill the bottom of
  // memory: one record per function and addressed
  // flag, 32 bytes each, written once by the data
  // segment and never overwritten. The input cells
  // and the shared-value cells sit right above them,
  // and the heap for sequence and structure records
  // starts above the cells; the delay stack starts
  // under the scratch.
  const globals = section(
    6,
    vec([
      [0x7e, 0x01, 0x42, ...sleb(BigInt(heapStart)), 0x0b], // $heap: mutable i64 address (starts above the input and shared-value cells)
      [0x7e, 0x01, 0x42, ...sleb(BigInt(scratch)), 0x0b], // $dsp: mutable i64 address, the delay stack pointer (starts under the scratch)
      [0x7f, 0x01, 0x41, 0x00, 0x0b], // $depth: mutable i32, the call depth
      [0x7f, 0x01, 0x41, 0x00, 0x0b], // $memoDirty: mutable i32, a shared value was stored from inside the current call
      [0x7e, 0x01, 0x42, 0x00, 0x0b], // $heapTail: mutable i64, the heap list's last node (0 = empty)
      [0x7e, 0x01, 0x42, ...sleb(BigInt(heapFree)), 0x0b], // $heapFree: the free-list buckets' base (sink at -8)
    ]),
  );
  const staticData: number[] = [];
  for (const [i, n] of fnNames.entries()) {
    const info = infos.get(n) as DefInfo;
    const arity = info.kind === "fn" ? info.arity : 0;
    for (const addressed of [0, 1]) {
      for (const v of [BigInt(i), BigInt(arity), 0n, BigInt(addressed)]) {
        let x = v;
        for (let k = 0; k < 8; k++) {
          staticData.push(Number(x & 0xffn));
          x >>= 8n;
        }
      }
    }
  }
  const data = section(11, vec([[0x00, 0x42, 0x00, 0x0b, ...uleb(staticData.length), ...staticData]])); // offset expr: i64.const 0 (memory64)
  const exportsSection = section(
    7,
    vec([
      ...compiled.map((d, i) => [...nameBytes(d.name), 0x00, ...uleb(i)]),
      // The memory is exported so a host can hand the
      // inputs in (and read what `#` wrote out).
      [...nameBytes("memory"), 0x02, 0x00],
    ]),
  );
  const elements = section(
    9,
    vec([[0x00, 0x41, 0x00, 0x0b, ...vec(fnNames.map((_, i) => uleb(i)))]]),
  );
  const built = fnNames.map((name): { wrapper: number[]; raw: number[] } => {
    const inputCell = inputCells.get(name);
    if (inputCell !== undefined) {
      // An input: the value the host handed in
      // through the cell — a number or a character
      // itself, or a sequence record's address.
      // The name is always present. The raw twin is
      // the same leaf.
      const body = [0x00, 0x42, ...sleb(BigInt(inputCell)), 0x29, 0x03, 0x00, 0x41, 0x01, 0x0b];
      const framed = [...uleb(body.length), ...body];
      return { wrapper: framed, raw: framed };
    }
    const tree = treeOf.get(name) as Tree;
    const info = infos.get(name) as DefInfo;
    const shape = defShape(tree);
    const seatRows = seatListOf(shape);
    const paramNames = synNames.has(name)
      ? Array.from({ length: info.kind === "fn" ? info.arity : 0 }, (_, i) => `#${i}`)
      : info.kind === "fn" && seatRows !== undefined
        ? seatRows.map((r, i) => (r.type === "name" ? r.name : `#${i}`))
        : (shape.params ?? []);
    // A defaulted function's WASM arguments are
    // (value, flag) pairs: value locals are even,
    // flag locals odd.
    const defaulted =
      info.kind === "fn" && info.defaults?.some((d) => d !== undefined) === true;
    const params = new Map(
      paramNames.map((p, i) => [p, defaulted ? 2 * i : i] as const),
    );
    const paramFlags = new Map(
      defaulted ? paramNames.map((p, i) => [p, 2 * i + 1] as const) : [],
    );
    const paramCount = defaulted ? 2 * paramNames.length : paramNames.length;
    const paramKinds = new Map<string, ParamKind>(
      info.kind === "fn"
        ? paramNames.map((p, i) => [p, info.params[i] ?? "int"] as const)
        : [],
    );
    // A pattern seat's bound names are not WASM
    // parameters — the prologue projects them into
    // locals of their own — but a kind question in
    // the body can still name them (a bare row asks
    // whether an element flows into the row).
    // Answer with the kinds the checker derived:
    // a spread name is the rest of a sequence; the
    // others follow the body's own reading.
    if (info.kind === "fn" && info.patterns !== undefined && tree.type === "lambda") {
      const bound = new Set<string>();
      const spreads = new Set<string>();
      for (const pat of info.patterns) {
        if (pat === undefined) continue;
        patternNames(pat, bound);
        collectSpreads(pat, spreads);
      }
      const needs = scanParamNeeds(tree.body as Tree, [...bound], infos);
      for (const p of bound) {
        if (paramKinds.has(p)) continue;
        const s = needs.get(p);
        paramKinds.set(
          p,
          spreads.has(p) || s?.has("seq") === true
            ? "seq"
            : s?.has("closure") === true
              ? "closure"
              : "int",
        );
      }
    }
    const makeEmit = (): FnEmit => ({
      out: [],
      locals: [],
      params,
      paramKinds,
      index,
      rawIndex,
      memoCells,
      subst,
      neverVoid,
      lawNeverVoid,
      infos,
      anon,
      syn,
      scratch,
      scratch2,
      aritiesPresent,
      patternLocals: new Map(),
      paramFlags,
      paramCount,
      defaultedIndices,
      pairTypes,
      defName: name,
      recWorkspace,
      recPrivates,
      deriv,
      selfNodes: recWorkspace.has(name) ? collectTreeNodes(tree) : new Set<object>(),
      projFns,
      cse: new Map(),
      cseDepth: 0,
      cseWanted: new Set(),
      cseBareWanted: new Set(),
      heapAlloc: 2 * fnNames.length,
      heapMark: 2 * fnNames.length + 1,
      heapRelease: 2 * fnNames.length + 2,
      heapPin: 2 * fnNames.length + 3,
      heapStart,
      heapRel: heap.rel,
      heapMayAlloc: heap.mayAlloc,
      heapGetter: heap.getter,
      heapGetterPin: heap.getterPin,
      heapShapes: heap.shapes,
      heapMemo: new Set(memoNames),
      boundShapes: heap.boundShapes.get(name) ?? new Map(),
    });
    // Local declarations: runs of equal types.
    const frame = (e: FnEmit): number[] => {
      const typeByte = (t: "i64" | "i32" | "f64"): number => (t === "i64" ? 0x7e : t === "i32" ? 0x7f : 0x7c);
      const groups: number[] = [];
      for (const t of e.locals) {
        if (groups.length >= 2 && groups[groups.length - 1] === typeByte(t)) {
          groups[groups.length - 2] = (groups[groups.length - 2] as number) + 1;
        } else groups.push(1, typeByte(t));
      }
      const body = [...uleb(groups.length / 2), ...groups, ...e.out, 0x0b];
      return [...uleb(body.length), ...body];
    };
    // The raw twin: the body itself, emitted with
    // tail calls at its verbatim positions. It does
    // no boundary bookkeeping — the wrapper that
    // entered the chain owns the segment.
    const re = makeEmit();
    if (info.kind === "closure" && info.den !== undefined) {
      const capTemps = emitArgs(re, info.den.caps);
      buildRecordCompressed(re, info.den, capTemps, info.addressed ? 1 : 0);
    } else if (synNames.has(name)) {
      emitComposeChain(re, tree as Extract<Tree, { type: "compose" }>, info.kind === "fn" ? info.arity : 0, true);
    } else {
      if (info.kind === "fn" && info.patterns !== undefined) {
        info.patterns.forEach((pat, i) => {
          if (pat !== undefined) {
            emitPatternPrologue(re, pat, defaulted ? 2 * i : i, patternKinds.get(name)?.[i], patternReuse.get(name)?.[i], asserted.get(name)?.has(i) === true);
          }
        });
      }
      if (defaulted && info.kind === "fn" && info.defaults !== undefined) {
        emitDefaultsPrologue(re, paramNames, info.defaults);
      }
      const bodyTree = tree.type === "lambda" ? tree.body : tree;
      if (bodyTree.type === "block") emitBlock(re, bodyTree, true);
      // A value definition's own root is its boundary:
      // a body that may answer the function itself
      // (the binding law) reads as absent there, as
      // the value stage's boundary rule has it — the
      // definition's pair is the void pair, and every
      // reference reads that same pair. A function
      // definition's body answers as it stands.
      else emit(re, bodyTree, true, info.kind !== "fn" && info.kind !== "closure");
    }
    const raw = frame(re);
    // The wrapper: the definition boundary. An
    // evaluation that starts here (call depth 0)
    // owns a delay-stack segment. Nested calls share
    // the segment and copy nothing; when the
    // outermost call ends, its result is snapshotted
    // into the heap — the deep copy a definition
    // takes of its object — and the segment is
    // reclaimed. A shape the snapshot cannot
    // traverse leaves the segment standing instead.
    // The wrapper forwards its arguments to the raw
    // twin and runs the boundary around its answer.
    // A shared value definition's wrapper first looks
    // in its cell: once the value stands there, the
    // boundary is not entered at all.
    const e = makeEmit();
    const shapeEnv = checkEnvOf(e);
    const resultShape: CheckOk =
      info.kind === "fn"
        ? info.result
        : info.kind === "closure"
          ? { kind: "closure", ...(info.den !== undefined ? { den: info.den } : {}) }
          : info.kind === "seq"
            ? { kind: "seq", ...(info.elem !== undefined ? { elem: info.elem } : {}) }
            : info.kind === "struct"
              ? { kind: "struct", fields: info.fields }
              : info.kind === "addr"
                ? { kind: "addr", width: info.width }
                : info.kind === "uint"
                  ? { kind: "uint" }
                  : info.kind === "char"
                    ? { kind: "char" }
                    : { kind: "int" };
    const shaped = fullyShaped(resultShape, shapeEnv);
    const base = allocLocal(e, "i64");
    const resV = allocLocal(e, "i64");
    const resF = allocLocal(e, "i32");
    const segLo = allocLocal(e, "i64");
    const memoCell = memoCells.get(name);
    // For a shared value's store from inside another
    // call: whether the stored value was snapshotted
    // into the heap at the store (so the segment need
    // not be left standing under it), and the store-
    // time copy's window — every delay record now
    // live sits in [$dsp, the stack's origin).
    const storeClean = memoCell !== undefined ? allocLocal(e, "i32") : 0;
    const storeSegLo = memoCell !== undefined && shaped ? allocLocal(e, "i64") : 0;
    const storeBase = memoCell !== undefined && shaped ? allocLocal(e, "i64") : 0;
    if (memoCell !== undefined) {
      e.out.push(0x42, ...sleb(BigInt(memoCell + 16)), 0x29, 0x03, 0x00, 0x50, 0x04, 0x40); // if the cell's done word is zero
    }
    e.out.push(0x23, 0x02, 0x45, 0x04, 0x40, 0x23, 0x01, 0x21, ...uleb(base), 0x0b); // if $depth == 0 { base = $dsp }
    e.out.push(0x23, 0x02, 0x41, 0x01, 0x6a, 0x24, 0x02); // $depth++
    // The recursion copy rule's one copy, paid here,
    // outside the function: at a workspace mouth the
    // wrapper hands the raw twin a deep copy of the
    // incoming vessel, and the recursion overwrites
    // that copy turn after turn — the function never
    // distinguishes the first entry from a re-entry.
    // A pair-taking definition's mouth is copied only
    // when its argument is present: an absent argument
    // reads its default in the prologue and no vessel
    // is handed over. The incoming flag is forwarded
    // unchanged either way.
    const recMap = recWorkspace.get(name);
    const sub = new Map<number, number>();
    if (recMap !== undefined) {
      for (const m of recMap.keys()) {
        if (!defaulted) {
          sub.set(m, emitWholeCopy(e, m).v);
        } else {
          const wl = allocLocal(e, "i64");
          e.out.push(0x20, ...uleb(2 * m), 0x21, ...uleb(wl)); // wl = the incoming value
          e.out.push(0x20, ...uleb(2 * m + 1), 0x04, 0x40); // if the argument is present
          const c = emitWholeCopy(e, 2 * m);
          e.out.push(0x20, ...uleb(c.v), 0x21, ...uleb(wl)); // wl = the copy
          e.out.push(0x0b); // end if
          sub.set(2 * m, wl);
        }
      }
    }
    e.out.push(0x02, 0x00); // block (type 0: () -> (i64, i32))
    for (let i = 0; i < paramCount; i++) e.out.push(0x20, ...uleb(sub.get(i) ?? i)); // the arguments, as they arrived
    e.out.push(0x10, ...uleb(rawIndex.get(name) as number)); // call the raw twin
    e.out.push(0x0b); // end the body block
    // Spill the result pair, balance the depth,
    // and at the boundary snapshot and reclaim.
    e.out.push(0x21, ...uleb(resF), 0x21, ...uleb(resV));
    e.out.push(0x23, 0x02, 0x41, 0x01, 0x6b, 0x24, 0x02); // $depth--
    e.out.push(0x23, 0x02, 0x45, 0x04, 0x40); // if $depth == 0
    e.out.push(0x23, 0x03, 0x04, 0x40); // if $memoDirty: a shared value was stored from inside this call
    e.out.push(0x41, 0x00, 0x24, 0x03); // $memoDirty = 0 — and the segment is left standing under the stored value
    e.out.push(0x05); // else
    if (shaped) {
      e.out.push(0x20, ...uleb(resF), 0x04, 0x40); // if the result is present
      e.out.push(0x23, 0x01, 0x21, ...uleb(segLo)); // segLo = $dsp
      const copied = emitCopyValue(e, resultShape, resV, { base, segLo }, shapeEnv);
      e.out.push(0x20, ...uleb(copied), 0x21, ...uleb(resV));
      e.out.push(0x0b); // end if present
      e.out.push(0x20, ...uleb(base), 0x24, 0x01); // $dsp = base: the segment is reclaimed
    } else {
      e.out.push(0x20, ...uleb(resF), 0x45, 0x04, 0x40); // if the result is !_
      e.out.push(0x20, ...uleb(base), 0x24, 0x01); // $dsp = base
      e.out.push(0x0b);
    }
    e.out.push(0x0b); // end if $memoDirty
    e.out.push(0x0b); // end if $depth == 0
    if (memoCell !== undefined) {
      // Stand the value in its cell for every later
      // reference: the value, its present word, and
      // the done word last. A store made from inside
      // another call (the depth is not back to zero)
      // may leave the stored value pointing into the
      // call's delay segment, which the outermost
      // boundary would then reclaim — so an
      // untraversable shape marks the segment dirty
      // and the boundary leaves it standing. A fully
      // shaped value is instead snapshotted into the
      // heap here, at the store: the copy's window is
      // [$dsp, the delay stack's origin), which holds
      // every delay record now live (a record is built
      // on the stack or stands as a static object;
      // nothing a shared value can hold points
      // anywhere else), the cell and the returned pair
      // both take the copy, and no dirt is marked. A
      // !_ store's value word is never read, so it
      // needs no snapshot either.
      e.out.push(0x41, 0x00, 0x21, ...uleb(storeClean)); // storeClean = 0
      if (shaped) {
        e.out.push(0x23, 0x02, 0x41, 0x00, 0x4a, 0x04, 0x40); // if $depth > 0
        e.out.push(0x41, 0x01, 0x21, ...uleb(storeClean)); // storeClean = 1
        e.out.push(0x20, ...uleb(resF), 0x04, 0x40); // if the result is present
        e.out.push(0x23, 0x01, 0x21, ...uleb(storeSegLo)); // storeSegLo = $dsp
        e.out.push(0x42, ...sleb(BigInt(scratch)), 0x21, ...uleb(storeBase)); // storeBase = the delay stack's origin
        const copied = emitCopyValue(e, resultShape, resV, { base: storeBase, segLo: storeSegLo }, shapeEnv);
        e.out.push(0x20, ...uleb(copied), 0x21, ...uleb(resV));
        e.out.push(0x0b); // end if present
        e.out.push(0x0b); // end if $depth > 0
      }
      // The deep pin: the stored value crosses every
      // later release segment, so every heap node it
      // reaches is pinned before the cell stands.
      e.out.push(0x20, ...uleb(resF), 0x04, 0x40); // if the result is present
      emitPinValue(e, resultShape, resV, shapeEnv);
      e.out.push(0x0b); // end if present
      e.out.push(0x42, ...sleb(BigInt(memoCell)), 0x20, ...uleb(resV), 0x37, 0x03, 0x00); // the cell's value = resV
      e.out.push(0x42, ...sleb(BigInt(memoCell + 8)), 0x20, ...uleb(resF), 0xad, 0x37, 0x03, 0x00); // the cell's present word = resF (extended to an i64 word)
      e.out.push(0x42, ...sleb(BigInt(memoCell + 16)), 0x42, 0x01, 0x37, 0x03, 0x00); // the cell's done word = 1
      e.out.push(0x23, 0x02, 0x41, 0x00, 0x4a, 0x20, ...uleb(storeClean), 0x45, 0x71, 0x04, 0x40, 0x41, 0x01, 0x24, 0x03, 0x0b); // if $depth > 0 and the store was not snapshotted { $memoDirty = 1 }
      e.out.push(0x05); // else: the value already stands
      e.out.push(0x42, ...sleb(BigInt(memoCell)), 0x29, 0x03, 0x00, 0x21, ...uleb(resV)); // resV = the cell's value
      e.out.push(0x42, ...sleb(BigInt(memoCell + 8)), 0x29, 0x03, 0x00, 0xa7, 0x21, ...uleb(resF)); // resF = the cell's present word (wrapped back to an i32 flag)
      e.out.push(0x0b); // end if the done word is zero
    }
    e.out.push(0x20, ...uleb(resV), 0x20, ...uleb(resF)); // the result pair
    const wrapper = frame(e);
    return { wrapper, raw };
  });
  const heapHelpers = heapHelperBodies(heapStart);
  const codes = section(
    10,
    vec([
      ...built.map((b) => b.wrapper),
      ...built.map((b) => b.raw),
      ...[heapHelpers.alloc, heapHelpers.mark, heapHelpers.release, heapHelpers.pin].map(
        (body) => [...uleb(body.length), ...body],
      ),
    ]),
  );
  const wasm = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, // magic, version
    ...types, ...funcs, ...table, ...memory, ...globals, ...exportsSection, ...elements, ...codes, ...data,
  ]);
  return {
    wasm,
    compiled: compiled.map((d) => d.name),
    arities,
    closures,
    sequences,
    structures,
    skipped: defs
      .filter((d) => !infos.has(d.name))
      .map((d) => ({ name: d.name, reason: skipped.get(d.name) as string })),
    inputs: inputSigs.map(([name, sig]) => {
      const input = sig.input as NonNullable<HeaderSig["input"]>;
      return {
        name,
        cell: inputCells.get(name) as number,
        kind: (input.kind === "seq" ? `seq-${input.elem}` : input.kind) as "int" | "char" | "seq-int" | "seq-char",
      };
    }),
  };
}
