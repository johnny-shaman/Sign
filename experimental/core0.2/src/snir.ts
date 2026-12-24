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

export type Value = number | "void" | Value[];

export interface Io {
  log: number[];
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
  // Survival law: 7 + !_ = 7.
  if (a === "void") return b;
  if (b === "void") return a;
  if (typeof a !== "number" || typeof b !== "number") return "void";
  if (op === "+") return a + b;
  if (op === "-") return a - b;
  if (op === "*") return a * b;
  return "void";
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
      if (!Array.isArray(l) || typeof idx !== "number") return "void";
      return l[idx] ?? "void";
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
    if (typeof v === "number") io.log.push(v);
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
// Word = [opcode, operand?]. A list is one stack cell.
export type Word = [string, (number | string)?];

export interface ForthProgram {
  words: Word[];               // main stream, ends HALT
  defs: Map<string, Word[]>;   // each ends RET
}

export function runForth(prog: ForthProgram, io: Io): Value {
  const stack: Value[] = [];
  const pop = (): Value => stack.pop() ?? "void";
  // Explicit return stack: (words, pc). No environment, no
  // closure allocation; recursion is a frame of two cells.
  const frames: { words: Word[]; pc: number }[] =
    [{ words: prog.words, pc: 0 }];
  let steps = 0;
  while (frames.length > 0) {
    if (++steps > 100000) return "void"; // named bound, cell only
    const fr = frames[frames.length - 1] as { words: Word[]; pc: number };
    const word = fr.words[fr.pc++];
    if (!word) { frames.pop(); continue; }
    const [op, arg] = word;
    if (op === "LIT") stack.push(arg as number);
    else if (op === "VOID") stack.push("void");
    else if (op === "NIL") stack.push([]);
    else if (op === "LIST") { // pop n cells -> one list cell
      const n = arg as number;
      stack.push(stack.splice(stack.length - n, n));
    } else if (op === "DUP") stack.push(stack[stack.length - 1] ?? "void");
    else if (op === "SWAP") {
      const a = pop(); const b = pop(); stack.push(a, b);
    } else if (op === "HEAD") {
      const v = pop(); stack.push(Array.isArray(v) ? (v[0] ?? "void") : "void");
    } else if (op === "TAIL") {
      const v = pop(); stack.push(Array.isArray(v) ? v.slice(1) : "void");
    } else if (op === "EMPTY") {
      const v = pop(); stack.push(Array.isArray(v) && v.length === 0 ? 1 : 0);
    } else if (op === "ADD") { const b = pop(); stack.push(arith("+", pop(), b)); }
    else if (op === "SUB") { const b = pop(); const a = pop();
      stack.push(typeof a === "number" && typeof b === "number" ? a - b : "void"); }
    else if (op === "MUL") { const b = pop(); const a = pop();
      stack.push(typeof a === "number" && typeof b === "number" ? a * b : "void"); }
    else if (op === "LT") { const b = pop(); const a = pop();
      stack.push(typeof a === "number" && typeof b === "number" ? (a < b ? 1 : 0) : "void"); }
    else if (op === "EQ") { const b = pop(); const a = pop();
      stack.push(typeof a === "number" && typeof b === "number" ? (a === b ? 1 : 0) : "void"); }
    else if (op === "DROP") pop();
    else if (op === "PICK") {
      stack.push(stack[stack.length - 1 - (arg as number)] ?? "void"); }
    else if (op === "SLIDE") { // keep top, drop n cells below it
      const top = pop(); stack.splice(stack.length - (arg as number), arg as number);
      stack.push(top); }
    else if (op === "PRESENT") stack.push(pop() === "void" ? 0 : 1);
    else if (op === "GET") { const idx = pop(); const v = pop();
      stack.push(Array.isArray(v) && typeof idx === "number" ? (v[idx] ?? "void") : "void"); }
    else if (op === "JMP") fr.pc = arg as number;
    else if (op === "EMIT") { // # : write once, value stays
      const v = stack[stack.length - 1];
      if (typeof v === "number") io.log.push(v);
    } else if (op === "JZ") { if (pop() === 0) fr.pc = arg as number; }
    else if (op === "CALL") {
      const body = prog.defs.get(arg as string);
      if (!body) return "void";
      frames.push({ words: body, pc: 0 });
    } else if (op === "RET") frames.pop();
    else if (op === "HALT") return pop();
    else return "void";
  }
  return pop();
}

// Stack-effect pin check. Types are seat shapes: "Int",
// "[Int ~Int]" (list seat), "Cell" (open seat, untyped carry).
// A pin gives CALL its effect; without a pin the result is Cell
// and downstream typed words report a named open seat instead
// of silently asserting. This is the per-word assert grain.
export type Seat = "Int" | "[Int ~Int]" | "Cell";

const EFFECTS: Record<string, { in: Seat[]; out: Seat[] }> = {
  LIT: { in: [], out: ["Int"] },
  VOID: { in: [], out: ["Cell"] },
  NIL: { in: [], out: ["[Int ~Int]"] },
  HEAD: { in: ["[Int ~Int]"], out: ["Int"] },
  TAIL: { in: ["[Int ~Int]"], out: ["[Int ~Int]"] },
  EMPTY: { in: ["[Int ~Int]"], out: ["Int"] },
  ADD: { in: ["Int", "Int"], out: ["Int"] },
  SUB: { in: ["Int", "Int"], out: ["Int"] },
  MUL: { in: ["Int", "Int"], out: ["Int"] },
  LT: { in: ["Int", "Int"], out: ["Int"] },
  EQ: { in: ["Int", "Int"], out: ["Int"] },
  PRESENT: { in: ["Cell"], out: ["Int"] },
  GET: { in: ["[Int ~Int]", "Int"], out: ["Int"] },
  EMIT: { in: ["Int"], out: ["Int"] },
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
    if (op === "HALT" || op === "RET") break;
    if (op === "DUP") { stack.push(stack[stack.length - 1] ?? "Cell"); continue; }
    if (op === "SWAP") {
      const a = stack.pop() ?? "Cell"; const b = stack.pop() ?? "Cell";
      stack.push(a, b); continue;
    }
    if (op === "LIST") {
      const n = arg as number;
      const items = stack.splice(stack.length - n, n);
      if (items.some((s) => s === "Cell")) open.push("LIST of open cell");
      stack.push("[Int ~Int]"); continue;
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
