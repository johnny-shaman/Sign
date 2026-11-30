/**
 * sign-core-experimental — the type file generator.
 *
 * Plain Sign code carries no type annotations. This module
 * derives one signature per definition, written with `->`,
 * for saving into a separate type file; the source itself
 * is never touched, and `->` appears only here.
 *
 * The vocabulary is the reader's own: A (a value) and L (a
 * function whose signature is not traced), refined where
 * the reader's trees let the conversion rules follow:
 *
 *   - a lambda's mouths become the left of `->` (a bracket
 *     seat becomes a vessel of its elements' types);
 *   - application follows the arrow: `X -> Y` given an X
 *     is a Y, and a partial application is the rest of the
 *     arrow; a vessel that is the whole remaining argument
 *     spreads over the mouths, as in the value stage;
 *   - composition chains arrows: `X -> Y` then `Y -> Z`
 *     is `X -> Z`;
 *   - a get on a structure whose fields' types are known
 *     is the field's type; a get on a vessel is the
 *     elements' type when they agree;
 *   - `$` turns a function's type into A (an address is a
 *     value); a product of values is A, and a product with
 *     function edges keeps the edges' types as a product.
 *
 * What cannot be followed is not guessed: it stays `?`
 * (unknown) in the signature, or L when only "a function"
 * is known. A parameter is a value (A) by birth, so a
 * higher-order use of a parameter is read — and typed —
 * as the construct the reader itself reads. Deriving the
 * types is a fixed point over the definitions: a name's
 * type is filled in as soon as some round derives it, and
 * a round that contradicts an earlier one at the same
 * precision falls back to `?` rather than picking a side.
 */

import { readProgram, RANGE_FAMILY } from "./syntax.js";
import type { BlockBody, PatternElem, Tree } from "./syntax.js";

export type Type =
  | { readonly kind: "A" }
  | { readonly kind: "L" }
  | { readonly kind: "arrow"; readonly from: Type; readonly to: Type }
  | { readonly kind: "vessel"; readonly items: readonly Type[]; readonly rest: boolean }
  | { readonly kind: "struct"; readonly fields: readonly (readonly [string, Type])[] }
  | { readonly kind: "product"; readonly items: readonly Type[] }
  | { readonly kind: "unknown" };

const A: Type = { kind: "A" };
const L: Type = { kind: "L" };
const UNK: Type = { kind: "unknown" };

const arrow = (from: Type, to: Type): Type => ({ kind: "arrow", from, to });
const vessel = (items: readonly Type[], rest = false): Type => ({ kind: "vessel", items, rest });

/** Print a type as it stands in the type file. */
export function printType(t: Type): string {
  switch (t.kind) {
    case "A":
      return "A";
    case "L":
      return "L";
    case "unknown":
      return "?";
    case "arrow":
      return `${nested(t.from)} -> ${printType(t.to)}`;
    case "vessel":
      return `[${t.items.map(nested).join(" ")}${t.rest ? " ~A" : ""}]`;
    case "struct":
      return `[${t.fields.map(([name, ft]) => `${name}: ${printType(ft)}`).join(" ")}]`;
    case "product":
      return `(${t.items.map((item) => printType(item)).join(", ")})`;
  }
}

/** A type in a nested seat: arrows are parenthesised. */
function nested(t: Type): string {
  return t.kind === "arrow" ? `(${printType(t)})` : printType(t);
}

/** How much of a type is still unknown (lower is more traced). */
function unknowns(t: Type): number {
  switch (t.kind) {
    case "unknown":
      return 1;
    case "arrow":
      return unknowns(t.from) + unknowns(t.to);
    case "vessel":
    case "product":
      return t.items.reduce((n, x) => n + unknowns(x), 0);
    case "struct":
      return t.fields.reduce((n, [, x]) => n + unknowns(x), 0);
    default:
      return 0;
  }
}

/** Can a value of type `a` be received where `b` is expected? */
function matches(a: Type, b: Type): boolean {
  if (a.kind === "unknown" || b.kind === "unknown") return true;
  if (a.kind !== b.kind) {
    // A product of values and a plain vessel are both values.
    if (b.kind === "A" && (a.kind === "vessel" || a.kind === "struct" || a.kind === "product")) return true;
    if (a.kind === "A" && b.kind === "vessel") return false;
    return false;
  }
  switch (b.kind) {
    case "arrow":
      return a.kind === "arrow" && matches(a.from, b.from) && matches(a.to, b.to);
    case "vessel": {
      if (a.kind !== "vessel") return false;
      if (!a.rest && !b.rest && a.items.length !== b.items.length) return false;
      const n = Math.min(a.items.length, b.items.length);
      for (let i = 0; i < n; i++) if (!matches(a.items[i] as Type, b.items[i] as Type)) return false;
      return true;
    }
    default:
      return true;
  }
}

/** The type of a pattern seat, and the types its names receive. */
function patternSeat(elems: readonly PatternElem[]): { seat: Type; bind: [string, Type][] } {
  const items: Type[] = [];
  const bind: [string, Type][] = [];
  let rest = false;
  for (const elem of elems) {
    if (elem.type === "name") {
      items.push(A);
      bind.push([elem.name, A]);
    } else if (elem.type === "spread") {
      rest = true;
      bind.push([elem.name, vessel([A], true)]);
    } else {
      const inner = patternSeat(elem.elems);
      items.push(inner.seat);
      bind.push(...inner.bind);
    }
  }
  if (items.length === 0 && rest) items.push(A);
  return { seat: vessel(items, rest), bind };
}

type Env = ReadonlyMap<string, Type>;

function childEnv(env: Env, bind: readonly (readonly [string, Type])[]): Env {
  const next = new Map(env);
  for (const [name, t] of bind) next.set(name, t);
  return next;
}

/** Solve a set of named trees against each other (definitions,
 *  or a structure's fields): iterate until every type is as
 *  traced as the rounds can make it. */
function solve(entries: readonly (readonly [string, Tree])[], base: Env): Map<string, Type> {
  const env = new Map<string, Type>(base);
  for (const [name] of entries) if (!env.has(name)) env.set(name, UNK);
  const fresh = new Set(entries.map(([name]) => name).filter((name) => !base.has(name)));
  const locked = new Set<string>();
  for (let round = 0; round < 50; round++) {
    let changed = false;
    for (const [name, tree] of entries) {
      if (locked.has(name)) continue;
      const before = env.get(name) as Type;
      const next = typeOf(tree, env);
      if (printType(next) === printType(before)) {
        fresh.delete(name);
        continue;
      }
      if (fresh.has(name)) {
        // Nothing was known before this round: whatever the
        // round derives is the first word, not a contradiction.
        env.set(name, next);
        fresh.delete(name);
        changed = true;
      } else if (unknowns(next) < unknowns(before)) {
        env.set(name, next);
        changed = true;
      } else if (unknowns(next) === unknowns(before)) {
        env.set(name, UNK);
        locked.add(name);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return env;
}

function typeOfBody(body: Tree | BlockBody, env: Env): Type {
  if (body.type !== "block") return typeOf(body, env);
  const branches = body.rows.filter((r) => r.type === "branch");
  if (branches.length === 0) {
    const last = body.rows[body.rows.length - 1];
    return last !== undefined && last.type === "row" ? typeOf(last.tree, env) : UNK;
  }
  let joined: Type | undefined;
  for (const row of body.rows) {
    const t = row.type === "branch" ? typeOfBody(row.value, env) : typeOf(row.tree, env);
    joined = joined === undefined ? t : join(joined, t);
  }
  return joined ?? UNK;
}

/** The type of a `|`/`;` answer: the branches must agree. */
function join(a: Type, b: Type): Type {
  return printType(a) === printType(b) ? a : UNK;
}

function typeOf(tree: Tree, env: Env): Type {
  switch (tree.type) {
    case "literal":
    case "void":
      return A;
    case "unit":
      return arrow(A, A); // the identity arrow
    case "name":
      return env.get(tree.text) ?? UNK;
    case "bracket":
      return typeOf(tree.inner, env);
    case "construct": {
      if (tree.items.length === 1) return typeOf(tree.items[0] as Tree, env);
      return vessel(tree.items.map((item) => typeOf(item, env)));
    }
    case "struct": {
      const solved = solve(tree.fields.map((f) => [f.name, f.value] as const), env);
      return {
        kind: "struct",
        fields: tree.fields.map((f) => [f.name, solved.get(f.name) as Type] as const),
      };
    }
    case "lambda": {
      let seats: Type[];
      let bind: [string, Type][];
      if (tree.rows !== undefined) {
        seats = [];
        bind = [];
        for (const row of tree.rows) {
          if (row.type === "name") {
            seats.push(A);
            bind.push([row.name, A]);
          } else {
            const inner = patternSeat(row.elems);
            seats.push(inner.seat);
            bind.push(...inner.bind);
          }
        }
      } else if (tree.pattern !== undefined) {
        const inner = patternSeat(tree.pattern);
        seats = [inner.seat];
        bind = inner.bind;
      } else {
        seats = tree.params.map(() => A);
        bind = tree.params.map((name) => [name, A] as [string, Type]);
      }
      const bodyType = typeOfBody(tree.body, childEnv(env, bind));
      return seats.reduceRight<Type>((acc, seat) => arrow(seat, acc), bodyType);
    }
    case "pointfree":
      return pointfreeType(tree.op, tree.args.length);
    case "marked":
      return markedType(tree.marks, tree.core, env);
    case "apply": {
      const args: { t: Type; spread: boolean }[] = [];
      const pushArg = (t: Tree, top: boolean): void => {
        if (top && t.type === "construct") {
          for (const item of t.items) pushArg(item, false);
          return;
        }
        const spread =
          top &&
          (t.type === "bracket" ||
            (t.type === "marked" && t.marks.includes("_~")));
        args.push({ t: typeOf(t, env), spread });
      };
      pushArg(tree.arg, true);
      return applyType(typeOf(tree.fn, env), args);
    }
    case "compose": {
      let cur: Type | undefined;
      for (const stage of tree.stages) {
        const t = typeOf(stage, env);
        if (cur === undefined) {
          cur = t;
          continue;
        }
        if (cur.kind === "arrow" && t.kind === "arrow" && matches(cur.to, t.from)) {
          cur = arrow(cur.from, t.to);
        } else if (cur.kind === "arrow" || t.kind === "arrow" || cur.kind === "L" || t.kind === "L") {
          cur = L; // a function, but the chain's signature is not traced
        } else {
          return UNK;
        }
      }
      return cur ?? UNK;
    }
    case "product": {
      const items = tree.items.map((item) => typeOf(item, env));
      if (items.every((t) => t.kind === "A" || t.kind === "vessel" || t.kind === "struct")) return A;
      return { kind: "product", items };
    }
    case "infix":
      return infixType(tree.op, tree.left, tree.right, env);
  }
}

/** Follow an application: the arrow consumes its mouths in
 *  order; a spreadable vessel that is the whole remaining
 *  argument opens over the mouths, as in the value stage. */
function applyType(fn: Type, args: readonly { t: Type; spread: boolean }[]): Type {
  const queue = [...args];
  let cur = fn;
  while (queue.length > 0) {
    const head = queue[0] as { t: Type; spread: boolean };
    if (cur.kind === "arrow") {
      if (head.spread && head.t.kind === "vessel" && cur.from.kind !== "vessel") {
        const elems = (head.t.items as Type[]).map((t) => ({ t, spread: false }));
        queue.splice(0, 1, ...elems);
        continue;
      }
      if (!matches(head.t, cur.from)) return UNK;
      cur = cur.to;
      queue.shift();
      continue;
    }
    if (cur.kind === "L" || cur.kind === "unknown") return UNK;
    // A value with terms still arriving: they stack into a row.
    return vessel([cur, ...queue.map((a) => a.t)]);
  }
  return cur;
}

const FOLDING_TWO_ARG = new Set([
  "+", "-", "*", "/", "%", "^",
  "<", "<=", "=", ">=", ">", "==",
  "|", "&", ";", "||", ";;", "&&",
]);

function pointfreeType(op: string, fixed: number): Type {
  if (RANGE_FAMILY.has(op)) return fixed === 0 ? arrow(A, arrow(A, A)) : arrow(A, A);
  if (op === "'" || op === "@") return fixed === 0 ? arrow(A, arrow(A, UNK)) : arrow(A, UNK);
  if (op === "#") return arrow(A, arrow(A, UNK));
  if (op === "!=" || op === "!==" || op === "<<" || op === ">>") {
    return fixed === 0 ? arrow(A, arrow(A, A)) : arrow(A, A);
  }
  if (op === ",") return L;
  if (FOLDING_TWO_ARG.has(op)) return fixed === 0 ? arrow(A, A) : arrow(A, A);
  return UNK;
}

function markedType(marks: readonly string[], core: Tree, env: Env): Type {
  if (marks.includes(",map")) return arrow(A, A); // a vessel in, a vessel out
  const head = marks[0] as string;
  if (head === "$") return A; // an address is a value
  if (head === "@") {
    // $@f opens the function f itself; any other address's
    // content is not visible to the reader, so not traced.
    if (core.type === "marked" && core.marks[0] === "$") return typeOf(core.core, env);
    return UNK;
  }
  if (head === "-" || head === "!!" || head === "!") return A;
  return typeOf(core, env);
}

/** Classify a get's key the way the value stage reads it:
 *  a literal name, a literal position, the one-position key
 *  (`~k` / `[k]`), a slice (a range key), or anything else. */
function keyKind(key: Tree): "name" | "pos" | "one" | "slice" | "other" {
  if (key.type === "name") return "name";
  if (key.type === "literal") return /^[+-]?[0-9]+$/.test(key.text.trim()) ? "pos" : "other";
  if (key.type === "marked" && key.marks[0] === "~") return keyKind(key.core) === "pos" ? "one" : "other";
  if (key.type === "bracket") {
    const inner = keyKind(key.inner);
    if (inner === "pos") return "one";
    if (key.inner.type === "infix" && RANGE_FAMILY.has(key.inner.op)) return "slice";
    if (inner === "one" || inner === "slice") return inner;
    return "other";
  }
  if (key.type === "infix" && RANGE_FAMILY.has(key.op)) return "slice";
  return "other";
}

function keyName(key: Tree): string | undefined {
  return key.type === "name" ? key.text : undefined;
}

function keyPos(key: Tree): number | undefined {
  if (key.type === "literal") {
    const n = Number(key.text.trim());
    return Number.isInteger(n) ? n : undefined;
  }
  if (key.type === "marked" && key.marks[0] === "~") return keyPos(key.core);
  if (key.type === "bracket") return keyPos(key.inner);
  return undefined;
}

/** The type of `target ' key`, following R26: the gotten
 *  thing's type is the birth of the field or element. */
function getType(target: Type, key: Tree): Type {
  const kind = keyKind(key);
  if (kind === "name") {
    if (target.kind !== "struct") return UNK;
    const field = target.fields.find(([name]) => name === keyName(key));
    return field !== undefined ? field[1] : UNK;
  }
  if (kind === "pos" || kind === "one") {
    if (target.kind === "vessel") {
      const pos = keyPos(key);
      if (kind === "one") {
        const elem = pos !== undefined ? elementAt(target, pos) : undefined;
        return elem !== undefined ? vessel([elem]) : UNK;
      }
      const elem = pos !== undefined ? elementAt(target, pos) : undefined;
      return elem ?? UNK;
    }
    if (target.kind === "struct") {
      const pos = keyPos(key);
      if (pos === undefined) return UNK;
      const idx = pos < 0 ? target.fields.length + pos : pos;
      const field = target.fields[idx];
      if (field === undefined) return UNK;
      return kind === "one" ? { kind: "struct", fields: [field] } : field[1];
    }
    if (target.kind === "A") return A; // a non-vessel reads as a List of one
    return UNK;
  }
  if (kind === "slice") {
    if (target.kind === "vessel" || target.kind === "A") return target;
    return UNK;
  }
  return UNK;
}

function elementAt(v: Extract<Type, { kind: "vessel" }>, pos: number): Type | undefined {
  const idx = pos < 0 ? v.items.length + pos : pos;
  if (idx >= 0 && idx < v.items.length) return v.items[idx];
  if (v.rest) return A;
  return undefined;
}

function infixType(op: string, left: Tree, right: Tree, env: Env): Type {
  if (op === "'") return getType(typeOf(left, env), right);
  if (op === "@") return getType(typeOf(right, env), left);
  if (RANGE_FAMILY.has(op)) return A;
  if (op === "==" || op === "!==") return typeOf(left, env);
  if (op === "<" || op === "<=" || op === "=" || op === ">=" || op === ">" || op === "!=") {
    return typeOf(left, env);
  }
  if (op === "&") return typeOf(right, env);
  if (op === "|" || op === ";") return join(typeOf(left, env), typeOf(right, env));
  if (op === "#") return UNK;
  if (op === ":") return typeOf(right, env);
  // The remaining infix operators are the value operators:
  // arithmetic, bits and shifts answer a value.
  return A;
}

/** One line of the type file: a definition's name and type. */
export interface TypeLine {
  readonly name: string;
  readonly type: Type;
}

/** Derive the type file for a whole Sign source: one
 *  signature per definition, in the order written. The
 *  source is read, never modified. */
export function deriveTypes(source: string): { lines: TypeLine[]; text: string } {
  const { rows } = readProgram(source);
  const defs = rows.filter((r) => r.type === "define");
  const solved = solve(
    defs.map((d) => [d.name, d.tree] as const),
    new Map(),
  );
  const lines = defs.map((d) => ({ name: d.name, type: solved.get(d.name) as Type }));
  const width = Math.max(...lines.map((l) => l.name.length), 0);
  const text = lines.map((l) => `${l.name.padEnd(width)} : ${printType(l.type)}`).join("\n");
  return { lines, text };
}
