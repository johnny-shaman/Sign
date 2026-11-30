/**
 * The compiler: Sign -> WebAssembly, for the slice whose
 * types are determined by the operations in it.
 *
 * Four pieces so far:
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
 *    `< <= > >= = == != !==` (the witness is the left;
 *    a three-term chain gives the middle), and the
 *    logic operators `&`, `|` and `;` compile with the
 *    value stage's own readings: `&` and `|` do not
 *    read the side that cannot matter (so recursion
 *    written as `(n < 1 & 0) | n + sum (n - 1)` really
 *    terminates), `;` is exactly-one-side, and `!_` is
 *    the unit of arithmetic on both sides. Division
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
 *    count, captured values — bump-allocated from a
 *    heap pointer. A partial application is the same
 *    delay without the `$`: `plus1 : add 1` is a
 *    closure, and applying it (or forcing `@q`, where
 *    `q : $[add 10]`) feeds the captured arguments
 *    first. Captured arguments must be arguments that
 *    cannot be `!_` (a `!_` at a mouth vanishes and
 *    shifts the rest, which would change the count);
 *    a capture that may be `!_` is skipped by name.
 *    What is still missing: forcing a delay whose
 *    target is not static — a function input `@f`,
 *    whose record must be read back — and lifting an
 *    anonymous function. Those are the next closure
 *    piece; the records written here are exactly what
 *    it will read.
 *
 * Division and remainder are the truncating ones
 * (i64.div_s / i64.rem_s), as in the value stage.
 *
 * Everything outside the slice is not guessed at: it
 * is listed in `skipped` with its reason, the
 * compiler's form of the interpreter's not-yet.
 * Composition, patterns and defaults wait for their
 * pieces. Sequences, structures, addresses and writes
 * belong to later pieces still (a `#` write is the
 * compiler stage's act, as its answer is V12 in the
 * spec). One known divergence: WASM i64 arithmetic
 * wraps on overflow, where the value stage answers
 * `!_` with an int-overflow notice — whether the
 * compiled stage wraps (C's way) or pays for checks
 * is a decision for the compiler stage, not taken
 * here.
 *
 * The module is encoded directly, with no assembler
 * dependency: a type section (one type per arity,
 * `(i64^k) -> (i64, i32)`), a function section, a
 * one-page memory, a heap-pointer global, an export
 * section and a code section.
 */

import { readProgram } from "./syntax.js";
import type { Tree } from "./syntax.js";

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
  readonly skipped: readonly SkippedDef[];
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
]);

const COMPARE: ReadonlyMap<string, number> = new Map([
  ["<", 0x53], // i64.lt_s
  ["<=", 0x57], // i64.le_s
  [">", 0x5b], // i64.gt_s
  [">=", 0x5f], // i64.ge_s
  ["=", 0x51], // i64.eq
  ["==", 0x51],
  ["!=", 0x52], // i64.ne
  ["!==", 0x52],
]);

const ORDERING = new Set(["<", "<=", ">", ">="]);
const LOGIC = new Set(["&", "|", ";"]);

/** A static denotation of a closure: the function it
 *  delays, and the argument expressions already
 *  captured for it, in order. */
interface ClosureDen {
  readonly target: string;
  readonly caps: readonly Tree[];
}

/** What an expression compiles to: an Int pair, or a
 *  closure (whose value is a delay record's address).
 *  A closure with a denotation is statically known;
 *  without one it is a value whose target only the
 *  record knows. */
type CheckOk = { readonly kind: "int" } | { readonly kind: "closure"; readonly den?: ClosureDen };
type Check = CheckOk | { readonly reason: string };

interface FnInfo {
  readonly arity: number;
  readonly result: CheckOk;
}

type DefInfo =
  | { readonly kind: "int"; readonly neverVoid: boolean }
  | { readonly kind: "fn"; readonly arity: number; readonly result: CheckOk }
  | {
      readonly kind: "closure";
      readonly den?: ClosureDen;
      readonly addressed: boolean;
      readonly result: CheckOk;
    };

interface CheckEnv {
  readonly params: ReadonlySet<string>;
  readonly infos: ReadonlyMap<string, DefInfo>;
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
function mayBeVoid(tree: Tree, env: CheckEnv): boolean {
  switch (tree.type) {
    case "literal":
      return !/^-?[0-9]+$/.test(tree.text);
    case "name": {
      if (env.params.has(tree.text)) return false;
      const info = env.infos.get(tree.text);
      return info?.kind === "int" ? !info.neverVoid : true;
    }
    case "bracket":
      return mayBeVoid(tree.inner, env);
    case "marked":
      return tree.marks.length === 1 && tree.marks[0] === "-" ? mayBeVoid(tree.core, env) : true;
    case "infix": {
      if (!BINOP.has(tree.op)) return true;
      if (mayBeVoid(tree.left, env) || mayBeVoid(tree.right, env)) return true;
      if (tree.op === "/" || tree.op === "%") {
        return !(tree.right.type === "literal" && /^-?[0-9]+$/.test(tree.right.text) && BigInt(tree.right.text) !== 0n);
      }
      return false;
    }
    default:
      return true;
  }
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
 *  bracket around a name or a partial application. */
function liftDen(tree: Tree, env: CheckEnv): ClosureDen | { reason: string } {
  if (tree.type === "name") {
    const den = denOfName(tree.text, env);
    return den ?? { reason: "lifting a name that is not a compiled function" };
  }
  if (tree.type === "lambda") return { reason: "an anonymous function lifted (a later piece)" };
  if (tree.type === "bracket") {
    const inner = tree.inner;
    if (inner.type === "apply" || inner.type === "name") return liftDen(inner, env);
    if (inner.type === "lambda") return { reason: "an anonymous function lifted (a later piece)" };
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
 *  gives a closure with the added arguments captured. */
function checkApplyDen(den: ClosureDen, args: readonly Tree[], env: CheckEnv): Check {
  const target = targetInfo(den, env);
  if (target === undefined) return { reason: "a name outside the compiled slice" };
  const total = den.caps.length + args.length;
  if (total > target.arity) return { reason: "more arguments than the function takes" };
  for (const arg of [...den.caps, ...args]) {
    const c = checkExpr(arg, env);
    if ("reason" in c) return c;
    if (c.kind !== "int") return { reason: "capturing a function as an argument (a later piece)" };
  }
  if (total < target.arity) {
    for (const arg of [...den.caps, ...args]) {
      if (mayBeVoid(arg, env)) {
        return { reason: "an argument that may be !_ would be captured (a later piece)" };
      }
    }
    return { kind: "closure", den: { target: den.target, caps: [...den.caps, ...args] } };
  }
  for (const arg of args) {
    const c = checkExpr(arg, env);
    if ("reason" in c) return c;
    if (c.kind !== "int") return { reason: "a function as an argument (a later piece)" };
  }
  return target.result;
}

/** The slice's check of a tree: the kind it compiles
 *  to, or the reason it does not compile. */
function checkExpr(tree: Tree, env: CheckEnv): Check {
  switch (tree.type) {
    case "literal": {
      if (!/^-?[0-9]+$/.test(tree.text)) return { reason: "not an Int literal" };
      const v = BigInt(tree.text);
      return v < I64_MIN || v > I64_MAX
        ? { reason: "an Int literal outside the i64 range" }
        : { kind: "int" };
    }
    case "name": {
      if (env.params.has(tree.text)) return { kind: "int" };
      const info = env.infos.get(tree.text);
      if (info === undefined) return { reason: "a name outside the compiled slice" };
      if (info.kind === "int") return { kind: "int" };
      if (info.kind === "fn") return { kind: "closure", den: { target: tree.text, caps: [] } };
      return info.den !== undefined ? { kind: "closure", den: info.den } : { kind: "closure" };
    }
    case "bracket":
      return checkExpr(tree.inner, env);
    case "marked": {
      const head = tree.marks[0];
      if (tree.marks.length === 1 && head === "-") {
        const c = checkExpr(tree.core, env);
        if ("reason" in c) return c;
        return c.kind === "int" ? c : { reason: "negating a function (a later piece)" };
      }
      if (head === "$" || head === "@") {
        const den = markedDen(tree.marks, tree.core, env);
        return "reason" in den ? den : { kind: "closure", den };
      }
      return { reason: "a marked form outside the slice" };
    }
    case "infix": {
      if (!BINOP.has(tree.op) && !COMPARE.has(tree.op) && !LOGIC.has(tree.op)) {
        return { reason: `the operator ${tree.op} is outside the slice` };
      }
      for (const side of [tree.left, tree.right]) {
        const c = checkExpr(side, env);
        if ("reason" in c) return c;
        if (c.kind !== "int") return { reason: "a function as an operand (a later piece)" };
      }
      return { kind: "int" };
    }
    case "apply": {
      const { head, args: rawArgs } = spine(tree);
      const args = expandArgs(rawArgs);
      if (head.type === "name") {
        if (env.params.has(head.text)) {
          return { reason: "applying a parameter, a function input (a later piece)" };
        }
        const info = env.infos.get(head.text);
        if (info === undefined) return { reason: "a name outside the compiled slice" };
        if (info.kind === "int") return { reason: "applying a value" };
        const den = info.kind === "fn" ? { target: head.text, caps: [] } : info.den;
        if (den === undefined) {
          return { reason: "applying a closure whose target is not static (a later piece)" };
        }
        return checkApplyDen(den, args, env);
      }
      if (head.type === "marked" && (head.marks[0] === "@" || head.marks[0] === "$")) {
        const den = markedDen(head.marks, head.core, env);
        if ("reason" in den) return den;
        return checkApplyDen(den, args, env);
      }
      if (head.type === "bracket") {
        const inner = checkExpr(head, env);
        if ("reason" in inner) return inner;
        if (inner.kind === "closure" && inner.den !== undefined) {
          return checkApplyDen(inner.den, args, env);
        }
        return { reason: "applying a form that is not a static function (a later piece)" };
      }
      return { reason: "an inline function applied (a later piece)" };
    }
    case "lambda":
      return { reason: "a function used as a value (a later piece)" };
    case "construct":
      return { reason: "a construct (a later piece)" };
    case "compose":
      return { reason: "a composition (a later piece)" };
    case "product":
      return { reason: "a product (a later piece)" };
    default:
      return { reason: "a form outside the slice" };
  }
}

/** A definition's own shape: its parameter names when it
 *  is a plain lambda (no pattern seat, no parameter
 *  block), or undefined for a value definition; and the
 *  reason it can never be in the slice, if any. */
function defShape(tree: Tree): { params: readonly string[] | undefined; reason?: string } {
  if (tree.type !== "lambda") return { params: undefined };
  if (tree.pattern !== undefined) return { params: undefined, reason: "a pattern seat (a later piece)" };
  if (tree.rows !== undefined) return { params: undefined, reason: "a parameter block (a later piece)" };
  return { params: tree.params };
}

/** One function's emission state. Every expression
 *  leaves a pair (i64 value, i32 present) on the stack;
 *  compound forms spill operands into temp pairs.
 *  Locals are allocated in order after the parameters. */
interface FnEmit {
  readonly out: number[];
  readonly locals: ("i64" | "i32")[];
  readonly params: ReadonlyMap<string, number>;
  readonly index: ReadonlyMap<string, number>;
  readonly infos: ReadonlyMap<string, DefInfo>;
}

function allocLocal(e: FnEmit, type: "i64" | "i32"): number {
  e.locals.push(type);
  return e.params.size + e.locals.length - 1;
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

/** Build a delay record in the linear memory for a
 *  denotation whose captured values have been evaluated
 *  into the given i64 locals; leaves the pair (address,
 *  present) on the stack. The record: function index,
 *  arity, captured count, captured values — i64 slots,
 *  bump-allocated from the heap global. */
function buildRecord(e: FnEmit, den: ClosureDen, capValues: readonly number[]): void {
  const arity = (e.infos.get(den.target) as { arity: number }).arity;
  const ptr = allocLocal(e, "i32");
  e.out.push(0x23, 0x00, 0x21, ...uleb(ptr)); // global.get $heap -> ptr
  const store = (slot: number, value: number[]) => {
    e.out.push(0x20, ...uleb(ptr));
    if (slot > 0) e.out.push(0x41, ...sleb(BigInt(slot * 8)), 0x6a); // i32.add
    e.out.push(...value, 0x37, 0x03, 0x00); // i64.store align=3 offset=0
  };
  store(0, [0x42, ...sleb(BigInt(e.index.get(den.target) as number))]);
  store(1, [0x42, ...sleb(BigInt(arity))]);
  store(2, [0x42, ...sleb(BigInt(capValues.length))]);
  capValues.forEach((local, i) => store(3 + i, [0x20, ...uleb(local)]));
  const size = (3 + capValues.length) * 8;
  e.out.push(0x23, 0x00, 0x41, ...sleb(BigInt(size)), 0x6a, 0x24, 0x00); // heap += size
  e.out.push(0x20, ...uleb(ptr), 0xad); // i64.extend_i32_u
  e.out.push(0x41, 0x01); // present
}

/** Evaluate argument expressions into temp pairs. */
function emitArgs(e: FnEmit, args: readonly Tree[]): { v: number; f: number }[] {
  return args.map((arg) => {
    const t = freshTemp(e);
    emit(e, arg);
    spill(e, t);
    return t;
  });
}

/** Emit a saturating force of a denotation: the
 *  captured arguments first, then the added ones, in
 *  order — and only when every added argument is
 *  present. Leaves the result pair on the stack. */
function emitForce(e: FnEmit, den: ClosureDen, argTemps: readonly { v: number; f: number }[]): void {
  const capTemps = emitArgs(e, den.caps);
  const r = freshTemp(e);
  const flags = [...capTemps, ...argTemps];
  flags.forEach((t, i) => {
    e.out.push(0x20, ...uleb(t.f));
    if (i > 0) e.out.push(0x71); // i32.and
  });
  e.out.push(0x04, 0x40); // if
  for (const t of flags) e.out.push(0x20, ...uleb(t.v));
  e.out.push(0x10, ...uleb(e.index.get(den.target) as number)); // call
  spill(e, r);
  e.out.push(0x05); // else
  voidPair(e, r);
  e.out.push(0x0b); // end
  load(e, r);
}

/** Emit the instructions computing a tree's pair. */
function emit(e: FnEmit, tree: Tree): void {
  const env: CheckEnv = { params: new Set(e.params.keys()), infos: e.infos };
  switch (tree.type) {
    case "literal":
      e.out.push(0x42, ...sleb(BigInt(tree.text)), 0x41, 0x01); // i64.const, present
      return;
    case "name": {
      const local = e.params.get(tree.text);
      if (local !== undefined) {
        e.out.push(0x20, ...uleb(local), 0x41, 0x01); // local.get, present
        return;
      }
      const info = e.infos.get(tree.text);
      if (info?.kind === "fn") {
        buildRecord(e, { target: tree.text, caps: [] }, []); // the function as a delay
        return;
      }
      e.out.push(0x10, ...uleb(e.index.get(tree.text) as number)); // call (leaves a pair)
      return;
    }
    case "bracket":
      emit(e, tree.inner);
      return;
    case "marked": {
      const head = tree.marks[0];
      if (tree.marks.length === 1 && head === "-") {
        const a = freshTemp(e);
        emit(e, tree.core);
        spill(e, a);
        const r = freshTemp(e);
        e.out.push(0x42, 0x00, 0x20, ...uleb(a.v), 0x7d, 0x21, ...uleb(r.v)); // 0 - a
        e.out.push(0x20, ...uleb(a.f), 0x21, ...uleb(r.f));
        load(e, r);
        return;
      }
      if (head === "$" || head === "@") {
        // Lifting into a delay, or taking one out as a
        // value: either way the value is the delay of
        // what the marks denote.
        const den = markedDen(tree.marks, tree.core, env) as ClosureDen;
        const capTemps = emitArgs(e, den.caps);
        buildRecord(e, den, capTemps.map((t) => t.v));
        return;
      }
      throw new Error("emit called outside the slice");
    }
    case "infix":
      emitInfix(e, tree);
      return;
    case "apply": {
      const { head, args: rawArgs } = spine(tree);
      const args = expandArgs(rawArgs);
      const argTemps = emitArgs(e, args);
      if (head.type === "name") {
        const den = denOfName(head.text, env) as ClosureDen;
        finishApply(e, den, args, argTemps);
        return;
      }
      if (head.type === "marked" && (head.marks[0] === "@" || head.marks[0] === "$")) {
        const den = markedDen(head.marks, head.core, env) as ClosureDen;
        finishApply(e, den, args, argTemps);
        return;
      }
      if (head.type === "bracket") {
        const inner = checkExpr(head, env) as { kind: "closure"; den: ClosureDen };
        finishApply(e, inner.den, args, argTemps);
        return;
      }
      throw new Error("emit called outside the slice");
    }
    default:
      throw new Error("emit called outside the slice");
  }
}

/** The tail of an application: saturating is a force;
 *  undershooting captures the added arguments into a
 *  new delay, behind the ones already captured. */
function finishApply(
  e: FnEmit,
  den: ClosureDen,
  args: readonly Tree[],
  argTemps: readonly { v: number; f: number }[],
): void {
  const target = targetInfo(den, { params: new Set(), infos: e.infos }) as FnInfo;
  if (den.caps.length + args.length < target.arity) {
    const capTemps = emitArgs(e, den.caps);
    buildRecord(e, den, [...capTemps.map((t) => t.v), ...argTemps.map((t) => t.v)]);
    return;
  }
  emitForce(e, den, argTemps);
}

function emitInfix(e: FnEmit, tree: Extract<Tree, { type: "infix" }>): void {
  const { op, left, right } = tree;

  if (op === "&") {
    // The right is read only when the left is a value;
    // the answer is the right as it stands.
    const a = freshTemp(e);
    emit(e, left);
    spill(e, a);
    const r = freshTemp(e);
    e.out.push(0x20, ...uleb(a.f), 0x04, 0x40); // if left present
    emit(e, right);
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
    // stands.
    const a = freshTemp(e);
    emit(e, left);
    spill(e, a);
    const r = freshTemp(e);
    e.out.push(0x20, ...uleb(a.v), 0x21, ...uleb(r.v), 0x20, ...uleb(a.f), 0x21, ...uleb(r.f));
    e.out.push(0x20, ...uleb(a.f), 0x45, 0x04, 0x40); // if left is !_
    emit(e, right);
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
    if (left.type === "infix" && ORDERING.has(left.op) && op !== "!=" && op !== "!==") {
      const a = freshTemp(e);
      emit(e, left.left);
      spill(e, a);
      const b = freshTemp(e);
      emit(e, left.right);
      spill(e, b);
      const c = freshTemp(e);
      emit(e, right);
      spill(e, c);
      const r = freshTemp(e);
      e.out.push(0x20, ...uleb(b.v), 0x21, ...uleb(r.v)); // the witness is the middle
      e.out.push(0x20, ...uleb(a.f), 0x20, ...uleb(b.f), 0x71, 0x20, ...uleb(c.f), 0x71);
      compareInto(e, left.op, a, b);
      e.out.push(0x71); // i32.and
      compareInto(e, op, b, c);
      e.out.push(0x71, 0x21, ...uleb(r.f));
      load(e, r);
      return;
    }
    const a = freshTemp(e);
    emit(e, left);
    spill(e, a);
    const b = freshTemp(e);
    emit(e, right);
    spill(e, b);
    const r = freshTemp(e);
    e.out.push(0x20, ...uleb(a.v), 0x21, ...uleb(r.v)); // the witness is the left
    e.out.push(0x20, ...uleb(a.f), 0x20, ...uleb(b.f), 0x71);
    e.out.push(0x20, ...uleb(a.v), 0x20, ...uleb(b.v), COMPARE.get(op) as number, 0x71);
    e.out.push(0x21, ...uleb(r.f));
    load(e, r);
    return;
  }

  // Arithmetic: `!_` is the unit on both sides; a
  // division or remainder by zero answers `!_`.
  const a = freshTemp(e);
  emit(e, left);
  spill(e, a);
  const b = freshTemp(e);
  emit(e, right);
  spill(e, b);
  const r = freshTemp(e);
  e.out.push(0x20, ...uleb(a.f), 0x04, 0x40); // if a present
  e.out.push(0x20, ...uleb(b.f), 0x04, 0x40); // if b present
  if (op === "/" || op === "%") {
    e.out.push(0x20, ...uleb(b.v), 0x50, 0x04, 0x40); // if b is zero (i64.eqz)
    voidPair(e, r);
    e.out.push(0x05); // else
    setPair(
      e,
      r,
      [0x20, ...uleb(a.v), 0x20, ...uleb(b.v), BINOP.get(op) as number],
      [0x41, 0x01],
    );
    e.out.push(0x0b); // end
  } else {
    setPair(
      e,
      r,
      [0x20, ...uleb(a.v), 0x20, ...uleb(b.v), BINOP.get(op) as number],
      [0x41, 0x01],
    );
  }
  e.out.push(0x05); // else: b is !_ — the answer is a
  e.out.push(0x20, ...uleb(a.v), 0x21, ...uleb(r.v), 0x20, ...uleb(a.f), 0x21, ...uleb(r.f));
  e.out.push(0x0b); // end
  e.out.push(0x05); // else: a is !_ — the answer is b
  e.out.push(0x20, ...uleb(b.v), 0x21, ...uleb(r.v), 0x20, ...uleb(b.f), 0x21, ...uleb(r.f));
  e.out.push(0x0b); // end
  load(e, r);
}

/** Emit a comparison of two temp values: the i64
 *  comparison opcode, or a constant 0 for `=`/`==` in
 *  the second seat of a chain — the value stage's
 *  compare() knows only the ordering operators, and a
 *  chain through `=` never holds. */
function compareInto(e: FnEmit, op: string, a: { v: number }, b: { v: number }): void {
  const opcode = COMPARE.get(op);
  if (opcode === undefined || op === "=" || op === "==") {
    e.out.push(0x41, 0x00);
    return;
  }
  e.out.push(0x20, ...uleb(a.v), 0x20, ...uleb(b.v), opcode);
}

/** One definition's info from the current round's
 *  infos, or the reason it leaves the slice. */
function defInfo(
  tree: Tree,
  infos: ReadonlyMap<string, DefInfo>,
): { info: DefInfo } | { reason: string } {
  const shape = defShape(tree);
  if (shape.reason !== undefined) return { reason: shape.reason };
  if (shape.params !== undefined) {
    if (tree.type !== "lambda") return { reason: "a form outside the slice" };
    if (tree.body.type === "block") return { reason: "a block body (a later piece)" };
    const env: CheckEnv = { params: new Set(shape.params), infos };
    const c = checkExpr(tree.body, env);
    if ("reason" in c) return c;
    // A result denotation whose captured arguments
    // mention the parameters is not static — it travels
    // only as a record, and forcing it is the dynamic
    // piece's.
    const result: CheckOk =
      c.kind === "closure" &&
      c.den !== undefined &&
      c.den.caps.some((cap) => mentionsAny(cap, env.params))
        ? { kind: "closure" }
        : c;
    return { info: { kind: "fn", arity: shape.params.length, result } };
  }
  const env: CheckEnv = { params: new Set(), infos };
  const c = checkExpr(tree, env);
  if ("reason" in c) return c;
  if (c.kind === "int") return { info: { kind: "int", neverVoid: !mayBeVoid(tree, env) } };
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

/** Compile a Sign source to a WebAssembly module, for
 *  the slice the operations determine. Definitions
 *  outside the slice are listed in `skipped`, never
 *  guessed at. */
export function compileProgram(source: string): CompileResult {
  const { rows } = readProgram(source);
  const defs = rows.filter((r) => r.type === "define");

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
  let infos = new Map<string, DefInfo>();
  for (const d of defs) {
    const shape = defShape(d.tree);
    if (shape.reason !== undefined) skipped.set(d.name, shape.reason);
    else if (shape.params !== undefined) {
      infos.set(d.name, { kind: "fn", arity: shape.params.length, result: { kind: "int" } });
    } else infos.set(d.name, { kind: "int", neverVoid: false });
  }
  for (let round = 0; round <= defs.length + 2; round++) {
    const next = new Map<string, DefInfo>();
    for (const d of defs) {
      const provisional = infos.get(d.name);
      if (provisional === undefined) continue;
      const got = defInfo(d.tree, infos);
      next.set(d.name, "reason" in got ? provisional : got.info);
    }
    const stable = JSON.stringify([...next]) === JSON.stringify([...infos]);
    infos = next;
    if (stable) break;
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const d of defs) {
      if (!infos.has(d.name)) continue;
      const got = defInfo(d.tree, infos);
      if ("reason" in got) {
        infos.delete(d.name);
        skipped.set(d.name, got.reason);
        changed = true;
      } else if (JSON.stringify(got.info) !== JSON.stringify(infos.get(d.name))) {
        infos.set(d.name, got.info);
        changed = true;
      }
    }
  }

  const compiled = defs.filter((d) => infos.has(d.name));
  const index = new Map(compiled.map((d, i) => [d.name, i] as const));
  const arities: Record<string, number> = {};
  const closures: string[] = [];
  for (const d of compiled) {
    const info = infos.get(d.name) as DefInfo;
    if (info.kind === "fn") arities[d.name] = info.arity;
    else if (info.kind === "closure") {
      arities[d.name] = info.den !== undefined
        ? (infos.get(info.den.target) as FnInfo).arity - info.den.caps.length
        : 0;
      closures.push(d.name);
    } else arities[d.name] = 0;
  }
  const maxArity = Math.max(
    0,
    ...compiled.map((d) => {
      const info = infos.get(d.name) as DefInfo;
      return info.kind === "fn" ? info.arity : 0;
    }),
  );

  // One type per arity: (i64^k) -> (i64, i32); type k
  // is arity k.
  const types = section(
    1,
    vec(
      Array.from({ length: maxArity + 1 }, (_, k) => [
        0x60,
        ...uleb(k),
        ...Array(k).fill(0x7e),
        0x02,
        0x7e,
        0x7f,
      ]),
    ),
  );
  const funcs = section(
    3,
    vec(
      compiled.map((d) => {
        const info = infos.get(d.name) as DefInfo;
        return uleb(info.kind === "fn" ? info.arity : 0);
      }),
    ),
  );
  const memory = section(5, vec([[0x00, 0x01]])); // one page, for delay records
  const globals = section(6, vec([[0x7f, 0x01, 0x41, 0x00, 0x0b]])); // $heap: mutable i32 = 0
  const exportsSection = section(
    7,
    vec(compiled.map((d, i) => [...nameBytes(d.name), 0x00, ...uleb(i)])),
  );
  const codes = section(
    10,
    vec(
      compiled.map((d) => {
        const info = infos.get(d.name) as DefInfo;
        const shape = defShape(d.tree);
        const params = new Map((shape.params ?? []).map((p, i) => [p, i] as const));
        const e: FnEmit = { out: [], locals: [], params, index, infos };
        if (info.kind === "closure" && info.den !== undefined) {
          const capTemps = emitArgs(e, info.den.caps);
          buildRecord(e, info.den, capTemps.map((t) => t.v));
        } else {
          const bodyTree = d.tree.type === "lambda" ? (d.tree.body as Tree) : d.tree;
          emit(e, bodyTree);
        }
        // Local declarations: runs of equal types.
        const groups: number[] = [];
        for (const t of e.locals) {
          if (groups.length >= 2 && groups[groups.length - 1] === (t === "i64" ? 0x7e : 0x7f)) {
            groups[groups.length - 2] = (groups[groups.length - 2] as number) + 1;
          } else groups.push(1, t === "i64" ? 0x7e : 0x7f);
        }
        const body = [...uleb(groups.length / 2), ...groups, ...e.out, 0x0b];
        return [...uleb(body.length), ...body];
      }),
    ),
  );
  const wasm = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, // magic, version
    ...types, ...funcs, ...memory, ...globals, ...exportsSection, ...codes,
  ]);
  return {
    wasm,
    compiled: compiled.map((d) => d.name),
    arities,
    closures,
    skipped: defs
      .filter((d) => !infos.has(d.name))
      .map((d) => ({ name: d.name, reason: skipped.get(d.name) as string })),
  };
}
