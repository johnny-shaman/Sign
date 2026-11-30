/**
 * The compiler: Sign -> WebAssembly, for the slice whose
 * types are determined by the operations in it.
 *
 * Three pieces so far:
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
 *    kept as a function, belongs to the closure piece;
 *    a program that does arithmetic on one meets the
 *    value stage's not-yet there, where the compiled
 *    stage answers by the unit law.
 *
 * Division and remainder are the truncating ones
 * (i64.div_s / i64.rem_s), as in the value stage.
 *
 * Everything outside the slice is not guessed at: it
 * is listed in `skipped` with its reason, the
 * compiler's form of the interpreter's not-yet.
 * Partial application and functions as values wait for
 * a closure piece; composition, patterns and defaults
 * for theirs. Sequences, structures, addresses and
 * writes belong to later pieces still (addresses will
 * meet the linear memory; a `#` write is the compiler
 * stage's act, as its answer is V12 in the spec). One
 * known divergence: WASM i64 arithmetic wraps on
 * overflow, where the value stage answers `!_` with an
 * int-overflow notice — whether the compiled stage
 * wraps (C's way) or pays for checks is a decision for
 * the compiler stage, not taken here.
 *
 * The module is encoded directly, with no assembler
 * dependency: a type section (one type per arity,
 * `(i64^k) -> (i64, i32)`), a function section, an
 * export section and a code section.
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
  /** The mouth count of each compiled definition (0 for
   *  a value), by name. */
  readonly arities: Readonly<Record<string, number>>;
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

/** The checking environment: the parameter names in
 *  scope (they shadow definitions), and the arity of
 *  every definition currently taken as compiled. */
interface CheckEnv {
  readonly params: ReadonlySet<string>;
  readonly defs: ReadonlyMap<string, number>;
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

/** The slice's reason a tree is not compilable, or
 *  undefined when it is. */
function sliceReason(tree: Tree, env: CheckEnv): string | undefined {
  switch (tree.type) {
    case "literal": {
      if (!/^-?[0-9]+$/.test(tree.text)) return "not an Int literal";
      const v = BigInt(tree.text);
      return v < I64_MIN || v > I64_MAX ? "an Int literal outside the i64 range" : undefined;
    }
    case "name": {
      if (env.params.has(tree.text)) return undefined;
      const arity = env.defs.get(tree.text);
      if (arity === undefined) return "a name outside the compiled slice";
      return arity === 0 ? undefined : "a function used as a value (a later piece)";
    }
    case "bracket":
      return sliceReason(tree.inner, env);
    case "marked":
      return tree.marks.length === 1 && tree.marks[0] === "-"
        ? sliceReason(tree.core, env)
        : "a marked form outside the slice";
    case "infix": {
      if (!BINOP.has(tree.op) && !COMPARE.has(tree.op) && !LOGIC.has(tree.op)) {
        return `the operator ${tree.op} is outside the slice`;
      }
      return sliceReason(tree.left, env) ?? sliceReason(tree.right, env);
    }
    case "apply": {
      const { head, args } = spine(tree);
      if (head.type !== "name") return "an inline function applied (a later piece)";
      if (env.params.has(head.text)) return "applying a parameter, a function input (a later piece)";
      const arity = env.defs.get(head.text);
      if (arity === undefined) return "a name outside the compiled slice";
      if (arity === 0) return "applying a value";
      if (args.length < arity) return "partial application (a later piece)";
      if (args.length > arity) return "more arguments than the function takes";
      for (const arg of args) {
        const reason = sliceReason(arg, env);
        if (reason !== undefined) return reason;
      }
      return undefined;
    }
    case "lambda":
      return "a function used as a value (a later piece)";
    case "construct":
      return "a construct (a later piece)";
    case "compose":
      return "a composition (a later piece)";
    case "product":
      return "a product (a later piece)";
    default:
      return "a form outside the slice";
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
 *  compound forms spill operands into temp pairs —
 *  temp i is the i64 local `arity + 2i` and the i32
 *  local `arity + 2i + 1`. */
interface FnEmit {
  readonly out: number[];
  temps: number;
  readonly params: ReadonlyMap<string, number>;
  readonly index: ReadonlyMap<string, number>;
}

function freshTemp(e: FnEmit): { v: number; f: number } {
  const i = e.temps++;
  const base = e.params.size;
  return { v: base + 2 * i, f: base + 2 * i + 1 };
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

/** Emit a comparison of two temp values into a flag
 *  expression: the i32 comparison opcode, or a constant
 *  0 for `=`/`==` in the second seat of a chain — the
 *  value stage's compare() knows only the ordering
 *  operators, and a chain through `=` never holds. */
function compareInto(e: FnEmit, op: string, a: { v: number }, b: { v: number }): void {
  const opcode = COMPARE.get(op);
  if (opcode === undefined || (op === "=" || op === "==")) {
    e.out.push(0x41, 0x00);
    return;
  }
  e.out.push(0x20, ...uleb(a.v), 0x20, ...uleb(b.v), opcode);
}

/** Emit the instructions computing a tree's pair. */
function emit(e: FnEmit, tree: Tree): void {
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
      e.out.push(0x10, ...uleb(e.index.get(tree.text) as number)); // call (leaves a pair)
      return;
    }
    case "bracket":
      emit(e, tree.inner);
      return;
    case "marked": { // a leading `-`: the value negated, the presence kept
      const a = freshTemp(e);
      emit(e, tree.core);
      spill(e, a);
      const r = freshTemp(e);
      e.out.push(0x42, 0x00, 0x20, ...uleb(a.v), 0x7d, 0x21, ...uleb(r.v)); // 0 - a
      e.out.push(0x20, ...uleb(a.f), 0x21, ...uleb(r.f));
      load(e, r);
      return;
    }
    case "infix":
      emitInfix(e, tree);
      return;
    case "apply": {
      const { head, args } = spine(tree);
      const temps = args.map((arg) => {
        const t = freshTemp(e);
        emit(e, arg);
        spill(e, t);
        return t;
      });
      const r = freshTemp(e);
      // The application happens only when every argument
      // is present; a `!_` at a mouth makes the answer
      // `!_` at any Int site (the partial application
      // itself is the closure piece's).
      temps.forEach((t, i) => {
        e.out.push(0x20, ...uleb(t.f));
        if (i > 0) e.out.push(0x71); // i32.and
      });
      e.out.push(0x04, 0x40); // if
      for (const t of temps) e.out.push(0x20, ...uleb(t.v));
      e.out.push(0x10, ...uleb(e.index.get((head as { text: string }).text) as number)); // call
      spill(e, r);
      e.out.push(0x05); // else
      voidPair(e, r);
      e.out.push(0x0b); // end
      load(e, r);
      return;
    }
    default:
      throw new Error("emit called outside the slice");
  }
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
    if (
      left.type === "infix" &&
      ORDERING.has(left.op) &&
      op !== "!=" &&
      op !== "!==" &&
      COMPARE.has(left.op)
    ) {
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

/** Compile a Sign source to a WebAssembly module, for
 *  the slice the operations determine. Definitions
 *  outside the slice are listed in `skipped`, never
 *  guessed at. */
export function compileProgram(source: string): CompileResult {
  const { rows } = readProgram(source);
  const defs = rows.filter((r) => r.type === "define");

  // The slice, as a fixed point over names: a definition
  // is in when its own shape is in and everything it
  // uses is in.
  const skipped = new Map<string, string>();
  const inSlice = new Map<string, number>(); // name -> arity
  for (const d of defs) {
    const shape = defShape(d.tree);
    if (shape.reason !== undefined) skipped.set(d.name, shape.reason);
    else inSlice.set(d.name, shape.params?.length ?? 0);
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const name of [...inSlice.keys()]) {
      const d = defs.find((x) => x.name === name) as (typeof defs)[number];
      const shape = defShape(d.tree);
      const params = new Set(shape.params ?? []);
      const body = d.tree.type === "lambda" ? d.tree.body : d.tree;
      const reason =
        body.type === "block"
          ? "a block body (a later piece)"
          : sliceReason(body, { params, defs: inSlice });
      if (reason !== undefined) {
        inSlice.delete(name);
        skipped.set(name, reason);
        changed = true;
      }
    }
  }

  const compiled = defs.filter((d) => inSlice.has(d.name));
  const index = new Map(compiled.map((d, i) => [d.name, i] as const));
  const arities: Record<string, number> = {};
  for (const d of compiled) arities[d.name] = inSlice.get(d.name) as number;
  const maxArity = Math.max(0, ...Object.values(arities));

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
  const funcs = section(3, vec(compiled.map((d) => uleb(inSlice.get(d.name) as number))));
  const exportsSection = section(
    7,
    vec(compiled.map((d, i) => [...nameBytes(d.name), 0x00, ...uleb(i)])),
  );
  const codes = section(
    10,
    vec(
      compiled.map((d) => {
        const shape = defShape(d.tree);
        const params = new Map((shape.params ?? []).map((p, i) => [p, i] as const));
        const bodyTree = d.tree.type === "lambda" ? (d.tree.body as Tree) : d.tree;
        const e: FnEmit = { out: [], temps: 0, params, index };
        emit(e, bodyTree);
        const locals: number[] = [];
        for (let i = 0; i < e.temps; i++) locals.push(0x01, 0x7e, 0x01, 0x7f);
        const body = [...uleb(locals.length / 2), ...locals, ...e.out, 0x0b];
        return [...uleb(body.length), ...body];
      }),
    ),
  );
  const wasm = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, // magic, version
    ...types, ...funcs, ...exportsSection, ...codes,
  ]);
  return {
    wasm,
    compiled: compiled.map((d) => d.name),
    arities,
    skipped: defs
      .filter((d) => !inSlice.has(d.name))
      .map((d) => ({ name: d.name, reason: skipped.get(d.name) as string })),
  };
}
