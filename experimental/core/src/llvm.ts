/**
 * The LLVM stage: Sign -> LLVM IR for real-machine
 * targets (the user's ruling, 2026-12-05: LLVM is
 * for real machines only; WASM stays direct code
 * generation in compile.ts and the self-host). The
 * IR is text; a host turns it into a freestanding
 * riscv64 ELF with clang + lld and the runtime
 * assets in src/llvm/ (a startup that enters at
 * 0x80000000, a UART printer, and a linker script
 * that places .eh_frame explicitly — LLVM emits it
 * for the IR functions, and lld's orphan placement
 * would otherwise put it at the RAM base, where
 * QEMU's `-bios none` boot jumps, ahead of the
 * entry code).
 *
 * src/riscv.ts stays the QEMU-verified behavior
 * oracle for this stage: the same slice discipline
 * (a definition outside the slice is listed in
 * `skipped` with its reason, never guessed at) and
 * the same void laws. Piece 1's slice is the bench
 * slice the spike (~/workspace/probes/llvm-spike/)
 * measured: integer value definitions with
 * memoization (a shared value definition is
 * evaluated at most once; every reference goes
 * through the memo done-test, as in the other
 * compiled stages), function definitions, tail
 * recursion, integer arithmetic `+ - * /`,
 * comparisons, `|`-rescue, and block bodies whose
 * branch arms answer only when their value is
 * present — a `!_` arm falls through to the next
 * row, as the value stage reads it.
 *
 * The pair convention: every compiled function
 * returns an LLVM struct `%pair = { i64, i32 }`
 * (value, present); parameters are flattened pairs
 * (an i64 value and an i32 present per mouth). On
 * riscv64 the ABI flattens the struct into
 * registers, so the plumbing is free; the pair
 * *logic* (the surviving-side selects) is the
 * compiled stages' own. Void propagates as the
 * value stage reads it: arithmetic over exactly
 * one void operand answers the surviving side;
 * division by zero answers `!_`; a false
 * comparison answers `!_`; `|` answers the left
 * side when present, else the right. Self-recursive
 * calls in tail position are emitted as `musttail`,
 * which clang accepts on riscv64 and turns into a
 * loop (constant stack).
 *
 * Outside this piece's slice, each with its skip
 * reason below: FPU arithmetic (floats), UInt and
 * address literals, chars and strings, sequences
 * and structures, compositions and point-free
 * forms, delays and closures (`$` / `@`, function
 * values), pattern seats and parameter defaults,
 * inputs and `#` outputs, and the GiB-scale memory
 * layout (the runtime assets still use a small
 * fixed stack; the heap machinery arrives with
 * sequences).
 */

import { readProgram } from "./syntax.js";
import type { BlockBody, HeaderSig, Tree } from "./syntax.js";

export interface LlvmSkippedDef {
  readonly name: string;
  readonly reason: string;
}

export interface LlvmCompileResult {
  /** The module's LLVM IR text. */
  readonly ir: string;
  /** The definitions compiled, in source order. */
  readonly compiled: readonly string[];
  /** The compiled value definitions (the ones the
   *  entry evaluates and prints), in source order. */
  readonly values: readonly string[];
  /** Mouth counts of the compiled function
   *  definitions. */
  readonly arities: Readonly<Record<string, number>>;
  readonly skipped: readonly LlvmSkippedDef[];
}

const I64_MIN = -(2n ** 63n);
const I64_MAX = 2n ** 63n - 1n;

interface Def {
  readonly name: string;
  readonly fn: boolean;
  readonly params: readonly string[];
  readonly body: Tree | BlockBody;
  readonly deps: Set<string>;
  reason: string | undefined;
}

/* ------------------------------------------------------------------ */
/* The slice check: a definition's own reading, then the pruning of    */
/* anything that stands on a skipped definition.                       */
/* ------------------------------------------------------------------ */

const ARITH_OPS = new Set(["+", "-", "*", "/"]);
const COMPARE_OPS = new Set(["<", ">", "<=", ">=", "=", "=="]);

function literalReason(text: string): string | undefined {
  if (/^-?\d+$/.test(text)) {
    const v = BigInt(text);
    return v < I64_MIN || v > I64_MAX ? "an Int literal outside the i64 range" : undefined;
  }
  if (text.startsWith("`")) return "a string literal is outside the slice (a later piece)";
  if (text.startsWith("0u") || text.startsWith("\\")) return "a char literal is outside the slice";
  if (text.startsWith("0r") || text.startsWith("0b")) return "a UInt literal is outside the slice (a later piece)";
  if (text.startsWith("0x")) return "an address literal is outside the slice (a later piece)";
  if (text.includes(".")) return "a float literal is outside the slice (a later piece)";
  return "a literal outside the slice";
}

function checkTree(
  tree: Tree,
  locals: ReadonlySet<string>,
  defs: ReadonlyMap<string, Def>,
  deps: Set<string>,
): string | undefined {
  switch (tree.type) {
    case "literal":
      return literalReason(tree.text);
    case "void":
    case "unit":
      return undefined;
    case "bracket":
      return checkTree(tree.inner, locals, defs, deps);
    case "name": {
      if (locals.has(tree.text)) return undefined;
      const target = defs.get(tree.text);
      if (target === undefined) return "a name outside the compiled slice";
      if (target.fn) return "a function used as a value is outside the slice (a later piece)";
      deps.add(tree.text);
      return undefined;
    }
    case "infix": {
      const op = tree.op;
      if (!ARITH_OPS.has(op) && !COMPARE_OPS.has(op) && op !== "|") {
        return `the operator ${op} is outside the slice (a later piece)`;
      }
      return (
        checkTree(tree.left, locals, defs, deps) ?? checkTree(tree.right, locals, defs, deps)
      );
    }
    case "apply": {
      const args: Tree[] = [];
      let head: Tree = tree;
      while (head.type === "apply") {
        args.unshift(head.arg);
        head = head.fn;
      }
      if (head.type !== "name") return "a call whose head is not a name is outside the slice (a later piece)";
      if (locals.has(head.text)) return "applying a parameter is outside the slice (a later piece)";
      const target = defs.get(head.text);
      if (target === undefined) return "a name outside the compiled slice";
      if (!target.fn) return "a value definition called as a function is outside the slice";
      if (target.params.length !== args.length) {
        return "a call whose argument count differs from the definition's is outside the slice (a later piece)";
      }
      deps.add(head.text);
      for (const arg of args) {
        const reason = checkTree(arg, locals, defs, deps);
        if (reason !== undefined) return reason;
      }
      return undefined;
    }
    case "lambda":
      return "a nested function is outside the slice (a later piece)";
    case "struct":
      return "a structure is outside the slice (a later piece)";
    case "product":
      return "a product is outside the slice (a later piece)";
    case "construct":
      return "a sequence is outside the slice (a later piece)";
    case "compose":
      return "a composition is outside the slice (a later piece)";
    case "pointfree":
      return "a point-free form is outside the slice (a later piece)";
    case "marked":
      return "a marked form outside the slice";
  }
}

function checkBody(
  body: Tree | BlockBody,
  locals: ReadonlySet<string>,
  defs: ReadonlyMap<string, Def>,
  deps: Set<string>,
): string | undefined {
  if (body.type !== "block") return checkTree(body, locals, defs, deps);
  for (const row of body.rows) {
    if (row.type === "branch") {
      const condReason = checkTree(row.cond, locals, defs, deps);
      if (condReason !== undefined) return condReason;
      if (row.value.type === "block") return "a nested block body is outside the slice (a later piece)";
      const valueReason = checkTree(row.value, locals, defs, deps);
      if (valueReason !== undefined) return valueReason;
    } else {
      const reason = checkTree(row.tree, locals, defs, deps);
      if (reason !== undefined) return reason;
    }
  }
  return undefined;
}

/** A definition's own slice reading: its shape
 *  (parameter seats, for a function) and its body.
 *  Records the definition names the body stands on
 *  into `deps`. */
function checkDef(def: Def, tree: Tree, defs: ReadonlyMap<string, Def>): string | undefined {
  let locals: ReadonlySet<string> = new Set();
  if (tree.type === "lambda") {
    if (tree.pattern !== undefined) return "a pattern seat is outside the slice (a later piece)";
    for (const row of [...(tree.rows ?? []), ...(tree.seats ?? [])]) {
      if (row.type === "bracket") return "a bracket seat is outside the slice (a later piece)";
      if (row.default !== undefined) return "a parameter default is outside the slice (a later piece)";
    }
    locals = new Set(tree.params);
  }
  return checkBody(def.body, locals, defs, def.deps);
}

/* ------------------------------------------------------------------ */
/* IR generation. Only definitions that passed the check reach here.   */
/* ------------------------------------------------------------------ */

interface Pair {
  readonly v: string; // i64 SSA name or constant
  readonly p: string; // i32 SSA name or constant (0 = void, 1 = present)
}

/** An LLVM symbol for a Sign-derived name: bare when
 *  the name is a safe identifier, quoted with \XX
 *  escapes otherwise. */
function sym(name: string): string {
  if (/^[A-Za-z$._][A-Za-z0-9$._-]*$/.test(name)) return `@${name}`;
  let out = "";
  for (const b of new TextEncoder().encode(name)) {
    const c = String.fromCharCode(b);
    out += /[A-Za-z0-9$._-]/.test(c)
      ? c
      : `\\${b.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return `@"${out}"`;
}

const fnSym = (name: string): string => sym(`fn.${name}`);
const getSym = (name: string): string => sym(`get.${name}`);
const memoSym = (name: string, part: "val" | "pres" | "done"): string => sym(`memo.${name}.${part}`);

/** One function's worth of basic blocks under construction. */
class FnGen {
  blocks: { label: string; lines: string[] }[] = [];
  private cur = 0;
  private n = 0;
  env = new Map<string, Pair>();
  /** When set, retPair routes through this hook
   *  instead of returning directly (a memo getter's
   *  store-on-the-way-out). */
  retHook?: (pair: Pair) => void;

  constructor() {
    this.blocks.push({ label: "entry", lines: [] });
  }

  fresh(prefix: string): string {
    return `%${prefix}${this.n++}`;
  }

  uniq(): number {
    return this.n++;
  }

  newBlock(label?: string): string {
    const l = label ?? `b${this.n++}`;
    this.blocks.push({ label: l, lines: [] });
    this.cur = this.blocks.length - 1;
    return l;
  }

  emit(s: string): void {
    (this.blocks[this.cur] as { lines: string[] }).lines.push(`  ${s}`);
  }

  /** Whether the current block already ends in a
   *  terminator. */
  terminated(): boolean {
    const lines = (this.blocks[this.cur] as { lines: string[] }).lines;
    const last = lines[lines.length - 1];
    return last !== undefined && /^\s*(ret|br|unreachable)\b/.test(last);
  }

  render(header: string): string {
    const body = this.blocks.map((b) => `${b.label}:\n${b.lines.join("\n")}`).join("\n");
    return `define ${header} {\n${body}\n}`;
  }
}

/** i1 (0/1) form of a pair's present flag. */
function pres1(g: FnGen, pair: Pair): string {
  if (pair.p === "0") return "false";
  if (pair.p === "1") return "true";
  const t = g.fresh("p1.");
  g.emit(`${t} = icmp ne i32 ${pair.p}, 0`);
  return t;
}

function emitRetPair(g: FnGen, pair: Pair): void {
  const a = g.fresh("agg.");
  const b = g.fresh("agg.");
  g.emit(`${a} = insertvalue %pair undef, i64 ${pair.v}, 0`);
  g.emit(`${b} = insertvalue %pair ${a}, i32 ${pair.p}, 1`);
  g.emit(`ret %pair ${b}`);
}

/** Return a pair from the function under
 *  construction. A memo getter installs a retHook
 *  so the pair is stored into its memo cells (and
 *  the done flag set) on the way out. */
function retPair(g: FnGen, pair: Pair): void {
  if (g.retHook !== undefined) {
    g.retHook(pair);
    return;
  }
  emitRetPair(g, pair);
}

function splitPair(g: FnGen, callResult: string): Pair {
  const v = g.fresh("rv.");
  const p = g.fresh("rp.");
  g.emit(`${v} = extractvalue %pair ${callResult}, 0`);
  g.emit(`${p} = extractvalue %pair ${callResult}, 1`);
  return { v, p };
}

interface GenCtx {
  readonly fnArity: ReadonlyMap<string, number>;
}

function genArith(g: FnGen, op: string, l: Tree, r: Tree, selfName: string | undefined, ctx: GenCtx): Pair {
  const L = genExpr(g, l, false, selfName, ctx) as Pair;
  const R = genExpr(g, r, false, selfName, ctx) as Pair;
  const lp = pres1(g, L);
  const rp = pres1(g, R);
  const both = g.fresh("both.");
  g.emit(`${both} = and i1 ${lp}, ${rp}`);
  let opV: string;
  if (op === "/") {
    const isZero = g.fresh("dz.");
    const safe = g.fresh("safe.");
    g.emit(`${isZero} = icmp eq i64 ${R.v}, 0`);
    g.emit(`${safe} = select i1 ${isZero}, i64 1, i64 ${R.v}`);
    opV = g.fresh("op.");
    g.emit(`${opV} = sdiv i64 ${L.v}, ${safe}`);
  } else {
    const instr = op === "+" ? "add" : op === "-" ? "sub" : "mul";
    opV = g.fresh("op.");
    g.emit(`${opV} = ${instr} i64 ${L.v}, ${R.v}`);
  }
  // The surviving side when exactly one operand is void.
  const surv = g.fresh("surv.");
  g.emit(`${surv} = select i1 ${lp}, i64 ${L.v}, i64 ${R.v}`);
  const val = g.fresh("val.");
  g.emit(`${val} = select i1 ${both}, i64 ${opV}, i64 ${surv}`);
  let presI1: string;
  if (op === "/") {
    const nz = g.fresh("nz.");
    g.emit(`${nz} = icmp ne i64 ${R.v}, 0`);
    const either = g.fresh("either.");
    g.emit(`${either} = or i1 ${lp}, ${rp}`);
    presI1 = g.fresh("pres.");
    g.emit(`${presI1} = select i1 ${both}, i1 ${nz}, i1 ${either}`);
  } else {
    presI1 = g.fresh("pres.");
    g.emit(`${presI1} = or i1 ${lp}, ${rp}`);
  }
  const pres = g.fresh("pres32.");
  g.emit(`${pres} = zext i1 ${presI1} to i32`);
  return { v: val, p: pres };
}

function genCompare(g: FnGen, op: string, l: Tree, r: Tree, selfName: string | undefined, ctx: GenCtx): Pair {
  const L = genExpr(g, l, false, selfName, ctx) as Pair;
  const R = genExpr(g, r, false, selfName, ctx) as Pair;
  const lp = pres1(g, L);
  const rp = pres1(g, R);
  const pred =
    op === "<" ? "slt" : op === ">" ? "sgt" : op === "<=" ? "sle" : op === ">=" ? "sge" : "eq";
  const c = g.fresh("cmp.");
  g.emit(`${c} = icmp ${pred} i64 ${L.v}, ${R.v}`);
  const both = g.fresh("both.");
  g.emit(`${both} = and i1 ${lp}, ${rp}`);
  const t = g.fresh("t.");
  g.emit(`${t} = and i1 ${both}, ${c}`);
  // A true comparison carries the left value (only its
  // presence is ever consumed in this slice); false is void.
  const val = g.fresh("val.");
  g.emit(`${val} = select i1 ${t}, i64 ${L.v}, i64 0`);
  const pres = g.fresh("pres32.");
  g.emit(`${pres} = zext i1 ${t} to i32`);
  return { v: val, p: pres };
}

function genOr(g: FnGen, l: Tree, r: Tree, selfName: string | undefined, ctx: GenCtx): Pair {
  const L = genExpr(g, l, false, selfName, ctx) as Pair;
  const R = genExpr(g, r, false, selfName, ctx) as Pair;
  const lp = pres1(g, L);
  const rp = pres1(g, R);
  const val = g.fresh("val.");
  g.emit(`${val} = select i1 ${lp}, i64 ${L.v}, i64 ${R.v}`);
  const either = g.fresh("either.");
  g.emit(`${either} = or i1 ${lp}, ${rp}`);
  const pres = g.fresh("pres32.");
  g.emit(`${pres} = zext i1 ${either} to i32`);
  return { v: val, p: pres };
}

/**
 * Generate an expression. Returns the pair, or null
 * when the expression was a tail call that already
 * terminated the current block with `ret`.
 */
function genExpr(
  g: FnGen,
  tree: Tree,
  tail: boolean,
  selfName: string | undefined,
  ctx: GenCtx,
): Pair | null {
  switch (tree.type) {
    case "literal":
      // The check has already confined literals to
      // integers inside the i64 range.
      return { v: tree.text, p: "1" };
    case "void":
      return { v: "0", p: "0" };
    case "unit":
      return { v: "0", p: "1" };
    case "bracket":
      return genExpr(g, tree.inner, tail, selfName, ctx);
    case "name": {
      const bound = g.env.get(tree.text);
      if (bound) return bound;
      // A value definition: reference through the memo getter.
      const res = g.fresh("get.");
      g.emit(`${res} = call %pair ${getSym(tree.text)}()`);
      return splitPair(g, res);
    }
    case "infix": {
      const op = tree.op;
      if (ARITH_OPS.has(op)) return genArith(g, op, tree.left, tree.right, selfName, ctx);
      if (COMPARE_OPS.has(op)) return genCompare(g, op, tree.left, tree.right, selfName, ctx);
      return genOr(g, tree.left, tree.right, selfName, ctx);
    }
    case "apply": {
      // Flatten the curried apply chain; the check
      // has confined the head to a definition whose
      // arity matches.
      const args: Tree[] = [];
      let head: Tree = tree;
      while (head.type === "apply") {
        args.unshift(head.arg);
        head = head.fn;
      }
      const callee = (head as Extract<Tree, { type: "name" }>).text;
      const argPairs = args.map((a) => genExpr(g, a, false, selfName, ctx) as Pair);
      const flat = argPairs.map((p) => `i64 ${p.v}, i32 ${p.p}`).join(", ");
      const res = g.fresh("call.");
      if (tail && selfName === callee) {
        g.emit(`${res} = musttail call %pair ${fnSym(callee)}(${flat})`);
        g.emit(`ret %pair ${res}`);
        return null;
      }
      g.emit(`${res} = call %pair ${fnSym(callee)}(${flat})`);
      return splitPair(g, res);
    }
    default:
      // The slice check keeps every other form out;
      // reaching here is an emitter bug, not a
      // program outside the slice.
      throw new Error(`llvm: tree outside the checked slice: ${tree.type}`);
  }
}

/** Generate a block body: a branch row answers only
 *  when its condition is present AND its value is
 *  present — a `!_` arm falls through to the next
 *  row, as the value stage reads it. The plain rows
 *  answer as they come; a block no row answers
 *  answers `!_`. */
function genBlock(g: FnGen, body: BlockBody, selfName: string | undefined, ctx: GenCtx): void {
  body.rows.forEach((row, i) => {
    const last = i === body.rows.length - 1;
    if (row.type === "branch") {
      const cond = genExpr(g, row.cond, false, selfName, ctx) as Pair;
      const cp = pres1(g, cond);
      const id = g.uniq();
      const take = `take.${id}`;
      const yld = `yield.${id}`;
      const next = `next.${id}`;
      g.emit(`br i1 ${cp}, label %${take}, label %${next}`);
      g.newBlock(take);
      const val = genExpr(g, row.value as Tree, false, selfName, ctx) as Pair;
      const vp = pres1(g, val);
      g.emit(`br i1 ${vp}, label %${yld}, label %${next}`);
      g.newBlock(yld);
      retPair(g, val);
      g.newBlock(next);
    } else {
      const val = genExpr(g, row.tree, last, selfName, ctx);
      if (val !== null) retPair(g, val);
      if (!last) g.newBlock();
    }
  });
  if (!g.terminated()) retPair(g, { v: "0", p: "0" });
}

function genBody(g: FnGen, body: Tree | BlockBody, selfName: string | undefined, ctx: GenCtx): void {
  if (body.type === "block") {
    genBlock(g, body, selfName, ctx);
  } else {
    const val = genExpr(g, body, true, selfName, ctx);
    if (val !== null) retPair(g, val);
  }
}

/* ------------------------------------------------------------------ */

export function compileProgramLlvm(
  source: string,
  header?: ReadonlyMap<string, HeaderSig>,
): LlvmCompileResult {
  const { rows } = readProgram(source, header);
  const defs: Def[] = [];
  const byName = new Map<string, Def>();
  for (const r of rows) {
    if (r.type !== "define" || byName.has(r.name)) continue;
    const tree = r.tree;
    const def: Def =
      tree.type === "lambda"
        ? { name: r.name, fn: true, params: tree.params, body: tree.body, deps: new Set(), reason: undefined }
        : { name: r.name, fn: false, params: [], body: tree, deps: new Set(), reason: undefined };
    defs.push(def);
    byName.set(r.name, def);
  }

  // Each definition's own reading.
  const trees = new Map<string, Tree>();
  for (const r of rows) {
    if (r.type === "define" && !trees.has(r.name)) trees.set(r.name, r.tree);
  }
  for (const def of defs) {
    def.reason = checkDef(def, trees.get(def.name) as Tree, byName);
  }

  // A value definition whose transitive closure
  // (through any definition) reaches itself would
  // re-enter its own getter before the done flag is
  // set: the value stage's name-cycle, outside the
  // slice.
  const reachesSelf = (start: string): boolean => {
    const seen = new Set<string>();
    const stack = [...(byName.get(start)?.deps ?? [])];
    while (stack.length > 0) {
      const n = stack.pop() as string;
      if (n === start) return true;
      if (seen.has(n)) continue;
      seen.add(n);
      stack.push(...(byName.get(n)?.deps ?? []));
    }
    return false;
  };
  for (const def of defs) {
    if (!def.fn && def.reason === undefined && reachesSelf(def.name)) {
      def.reason = "a cyclic value definition is outside the slice";
    }
  }

  // Anything standing on a skipped definition is
  // skipped with it.
  let changed = true;
  while (changed) {
    changed = false;
    for (const def of defs) {
      if (def.reason !== undefined) continue;
      for (const dep of def.deps) {
        if (byName.get(dep)?.reason !== undefined) {
          def.reason = `it stands on ${dep}, which is outside the slice`;
          changed = true;
          break;
        }
      }
    }
  }

  const compiledDefs = defs.filter((d) => d.reason === undefined);
  const ctx: GenCtx = {
    fnArity: new Map(compiledDefs.filter((d) => d.fn).map((d) => [d.name, d.params.length])),
  };
  const out: string[] = [];
  out.push(`; Sign LLVM stage — generated module`);
  out.push(`target datalayout = "e-m:e-p:64:64-i64:64-i128:128-n64-S128"`);
  out.push(`target triple = "riscv64-unknown-elf"`);
  out.push(`%pair = type { i64, i32 }`);
  out.push(`declare void @sign_print_result(i64, i32)`);
  out.push(``);

  const valueDefs = compiledDefs.filter((d) => !d.fn);
  const fnDefs = compiledDefs.filter((d) => d.fn);

  // Memo cells for value definitions.
  for (const d of valueDefs) {
    out.push(`${memoSym(d.name, "val")} = internal global i64 0`);
    out.push(`${memoSym(d.name, "pres")} = internal global i32 0`);
    out.push(`${memoSym(d.name, "done")} = internal global i32 0`);
  }
  if (valueDefs.length > 0) out.push(``);

  // Memoized getters: the done-test every reference pays.
  for (const d of valueDefs) {
    const g = new FnGen();
    const done = g.fresh("done.");
    g.emit(`${done} = load i32, ptr ${memoSym(d.name, "done")}`);
    const isDone = g.fresh("isdone.");
    g.emit(`${isDone} = icmp ne i32 ${done}, 0`);
    g.emit(`br i1 ${isDone}, label %have, label %calc`);
    g.newBlock("have");
    const hv = g.fresh("hv.");
    const hp = g.fresh("hp.");
    g.emit(`${hv} = load i64, ptr ${memoSym(d.name, "val")}`);
    g.emit(`${hp} = load i32, ptr ${memoSym(d.name, "pres")}`);
    retPair(g, { v: hv, p: hp });
    g.newBlock("calc");
    // Every return out of the body stores the pair
    // into the memo cells and sets the done flag
    // first — the store-on-the-way-out hook.
    g.retHook = (pair: Pair): void => {
      g.emit(`store i64 ${pair.v}, ptr ${memoSym(d.name, "val")}`);
      g.emit(`store i32 ${pair.p}, ptr ${memoSym(d.name, "pres")}`);
      g.emit(`store i32 1, ptr ${memoSym(d.name, "done")}`);
      emitRetPair(g, pair);
    };
    genBody(g, d.body, undefined, ctx);
    out.push(g.render(`%pair ${getSym(d.name)}()`));
    out.push(``);
  }

  // Function definitions.
  for (const d of fnDefs) {
    const g = new FnGen();
    const params = d.params
      .map((p, i) => {
        g.env.set(p, { v: `%a${i}.v`, p: `%a${i}.p` });
        return `i64 %a${i}.v, i32 %a${i}.p`;
      })
      .join(", ");
    genBody(g, d.body, d.name, ctx);
    out.push(g.render(`%pair ${fnSym(d.name)}(${params})`));
    out.push(``);
  }

  // Entry: evaluate the compiled value definitions
  // in source order and print each answer — the
  // value, or `!_` when void — as the stage's entry
  // does.
  {
    const g = new FnGen();
    for (const d of valueDefs) {
      const res = g.fresh("r.");
      g.emit(`${res} = call %pair ${getSym(d.name)}()`);
      const pair = splitPair(g, res);
      g.emit(`call void @sign_print_result(i64 ${pair.v}, i32 ${pair.p})`);
    }
    g.emit(`ret void`);
    out.push(g.render(`void @main()`));
  }

  return {
    ir: out.join("\n") + "\n",
    compiled: compiledDefs.map((d) => d.name),
    values: valueDefs.map((d) => d.name),
    arities: Object.fromEntries(fnDefs.map((d) => [d.name, d.params.length])),
    skipped: defs
      .filter((d) => d.reason !== undefined)
      .map((d) => ({ name: d.name, reason: d.reason as string })),
  };
}
