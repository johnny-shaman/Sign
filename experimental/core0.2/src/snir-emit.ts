// Tree -> SNIR (Forth word stream) emitter (2026-12-24).
//
// The direct-codegen slice (codegen-direct.ts) took a
// hand-written word stream. This module connects the reader's
// tree to that stream, so a real .sn program goes
// tree -> SNIR -> x64 directly (or -> LLVM for comparison),
// with no hand encoding in between.
//
// Locals ride the value stack itself: parameters are the
// bottom cells of the frame, a name is a PICK at its depth,
// and SLIDE drops the locals under the result before RET.
// A pattern seat [x ~xs] is taken apart with HEAD/TAIL at
// entry, so the spread binds as one list cell (the vessel
// never flattens through the seat).
//
// Semantics carried from evaluate.ts, named where the word
// stream narrows them:
// - comparison answers the witness (left) when it holds,
//   !_ when it does not (V6) -- not 0/1. LT/EQ words are
//   the boolean kernel; the witness form is built here.
// - & short-circuits on !_ ; | answers the left value when
//   present, else the right (value edges only; function
//   edges are a named open form here).
// - a block branch is taken when its condition is present
//   and its value is not !_ (V8); a bare last row defaults.
// Anything outside the supported subset compiles to VOID
// with a named open entry -- never a silent other meaning.

import { readProgram, type BlockBody, type Tree } from "./syntax.js";
import type { ForthProgram, Word } from "./snir.js";
import type { Pin, SeatX } from "./codegen-direct.js";
import type { StPin } from "./sttest.js";

export interface SnirEmitResult {
  prog: ForthProgram;
  /** Named open forms: unsupported shapes, in source order. */
  open: string[];
  /** Definition arities as read (mouths per name). */
  arities: Map<string, number>;
}

class Emitter {
  words: Word[] = [];
  height = 0; // cells above frame bottom (locals included)
  locals: string[] = [];
  constructor(private open: string[], private arities: Map<string, number>,
              private where: string) {}

  emit(word: Word, delta: number): number {
    this.words.push(word);
    this.height += delta;
    return this.words.length - 1;
  }
  patch(at: number, target: number): void {
    const w = this.words[at] as Word;
    this.words[at] = [w[0], target];
  }
  here(): number { return this.words.length; }

  expr(tree: Tree): void {
    switch (tree.type) {
      case "literal": {
        const text = tree.text.trim();
        if (/^-?[0-9]+$/u.test(text)) { this.emit(["LIT", Number(text)], 1); return; }
        this.open.push(`${this.where}: literal ${text} outside SNIR subset`);
        this.emit(["VOID"], 1); return;
      }
      case "void": case "unit": this.emit(["VOID"], 1); return;
      case "bracket": this.expr(tree.inner); return;
      case "name": {
        const idx = this.locals.lastIndexOf(tree.text);
        if (idx >= 0) {
          this.emit(["PICK", this.height - 1 - idx], 1); return;
        }
        if (this.arities.has(tree.text)) {
          // A value definition (or a function used whole):
          // call it; a function value itself is not carried.
          if ((this.arities.get(tree.text) as number) === 0) {
            this.emit(["CALL", tree.text], 1); return;
          }
          this.open.push(`${this.where}: function ${tree.text} used as value`);
          this.emit(["VOID"], 1); return;
        }
        this.open.push(`${this.where}: unknown name ${tree.text}`);
        this.emit(["VOID"], 1); return;
      }
      case "construct": case "product": {
        for (const item of tree.items) this.expr(item);
        this.emit(["LIST", tree.items.length], 1 - tree.items.length);
        return;
      }
      case "apply": {
        const args: Tree[] = [];
        let cur: Tree = tree;
        while (cur.type === "apply") { args.unshift(cur.arg); cur = cur.fn; }
        while (cur.type === "bracket") cur = cur.inner;
        if (cur.type === "name" && this.arities.has(cur.text)) {
          const arity = this.arities.get(cur.text) as number;
          if (args.length !== arity) {
            this.open.push(
              `${this.where}: ${cur.text} applied to ${args.length} of ${arity} mouths (partial/over application open)`);
            for (const a of args) { this.expr(a); this.emit(["DROP"], -1); }
            this.emit(["VOID"], 1); return;
          }
          for (const a of args) this.expr(a);
          this.emit(["CALL", cur.text], 1 - args.length);
          return;
        }
        this.open.push(`${this.where}: apply of non-definition head`);
        for (const a of args) { this.expr(a); this.emit(["DROP"], -1); }
        this.emit(["VOID"], 1); return;
      }
      case "infix": this.infix(tree); return;
      case "marked": {
        // # write: EMIT keeps the value; the address side is
        // not modelled here (named), stdout is the device.
        this.open.push(`${this.where}: marked ${tree.marks.join("")} as EMIT (address side open)`);
        this.expr(tree.core);
        this.emit(["EMIT"], 0);
        return;
      }
      default:
        this.open.push(`${this.where}: ${tree.type} outside SNIR subset`);
        this.emit(["VOID"], 1); return;
    }
  }

  /** Witness form: stack holds a b bool; leave a if bool else !_. */
  witness(): void {
    const entry = this.height; // locals + a + b + bool
    const jz = this.emit(["JZ", -1], -1);
    this.emit(["DROP"], -1); // drop b, keep a
    const jmp = this.emit(["JMP", -1], 0);
    this.patch(jz, this.here());
    this.emit(["DROP"], -1);
    this.emit(["DROP"], -1);
    this.emit(["VOID"], 1);
    this.patch(jmp, this.here());
    this.height = entry - 2; // one result cell either way
  }

  infix(tree: Extract<Tree, { type: "infix" }>): void {
    const op = tree.op;
    if (op === "&") {
      this.expr(tree.left);
      this.emit(["DUP"], 1);
      this.emit(["PRESENT"], 0);
      const jz = this.emit(["JZ", -1], -1);
      this.emit(["DROP"], -1);
      this.expr(tree.right);
      const jmp = this.emit(["JMP", -1], 0);
      this.patch(jz, this.here());
      // left !_ stays as the answer
      this.patch(jmp, this.here());
      return;
    }
    if (op === "|") {
      this.expr(tree.left);
      this.emit(["DUP"], 1);
      this.emit(["PRESENT"], 0);
      const jz = this.emit(["JZ", -1], -1);
      const jmp = this.emit(["JMP", -1], 0);
      this.patch(jz, this.here());
      this.emit(["DROP"], -1);
      this.expr(tree.right);
      this.patch(jmp, this.here());
      return;
    }
    if (op === "+" || op === "-" || op === "*") {
      this.expr(tree.left); this.expr(tree.right);
      this.emit([op === "+" ? "ADD" : op === "-" ? "SUB" : "MUL"], -1);
      return;
    }
    if (op === "'") {
      this.expr(tree.left); this.expr(tree.right);
      this.emit(["GET"], -1);
      return;
    }
    if (["<", "<=", ">", ">=", "=", "=="].includes(op)) {
      // a b on stack, then a boolean kernel over copies.
      this.expr(tree.left); this.expr(tree.right);
      if (op === "<") {
        this.emit(["PICK", 1], 1); this.emit(["PICK", 1], 1);
        this.emit(["LT"], -1);
      } else if (op === ">") {
        this.emit(["PICK", 0], 1); this.emit(["PICK", 2], 1);
        this.emit(["LT"], -1);
      } else if (op === "<=") {
        this.emit(["PICK", 0], 1); this.emit(["PICK", 2], 1);
        this.emit(["LT"], -1);
        this.emit(["LIT", 1], 1); this.emit(["SWAP"], 0);
        this.emit(["SUB"], -1);
      } else if (op === ">=") {
        this.emit(["PICK", 1], 1); this.emit(["PICK", 1], 1);
        this.emit(["LT"], -1);
        this.emit(["LIT", 1], 1); this.emit(["SWAP"], 0);
        this.emit(["SUB"], -1);
      } else {
        this.emit(["PICK", 1], 1); this.emit(["PICK", 1], 1);
        this.emit(["EQ"], -1);
      }
      this.witness();
      return;
    }
    this.open.push(`${this.where}: operator ${op} outside SNIR subset`);
    this.expr(tree.left); this.emit(["DROP"], -1);
    this.expr(tree.right); this.emit(["DROP"], -1);
    this.emit(["VOID"], 1);
  }

  block(body: BlockBody): void {
    const rows = body.rows;
    if (!rows.some((r) => r.type === "branch")) {
      // Procedure rows: a !_ row stops (kept as answer),
      // otherwise its value drops and the last row answers.
      const stops: number[] = [];
      rows.forEach((row, i) => {
        if (row.type !== "row") return;
        this.expr(row.tree);
        if (i < rows.length - 1) {
          this.emit(["DUP"], 1);
          this.emit(["PRESENT"], 0);
          stops.push(this.emit(["JZ", -1], -1));
          this.emit(["DROP"], -1);
        }
      });
      for (const j of stops) this.patch(j, this.here());
      return;
    }
    const endJumps: number[] = [];
    for (const row of rows) {
      if (row.type === "row") { this.expr(row.tree); break; }
      this.expr(row.cond);
      this.emit(["PRESENT"], 0);
      const jz = this.emit(["JZ", -1], -1);
      if (row.value.type === "block") this.block(row.value);
      else this.expr(row.value);
      // value !_ moves to the next branch
      this.emit(["DUP"], 1);
      this.emit(["PRESENT"], 0);
      const jz2 = this.emit(["JZ", -1], -1);
      endJumps.push(this.emit(["JMP", -1], 0));
      this.patch(jz2, this.here());
      this.emit(["DROP"], -1); // drop the !_ value
      this.patch(jz, this.here());
    }
    if (rows[rows.length - 1]?.type === "branch") this.emit(["VOID"], 1);
    for (const j of endJumps) this.patch(j, this.here());
  }

}

/** Emit a whole .sn source to a SNIR program. `main` (a value
 *  definition or 0-mouth function) is called, EMITted, and
 *  the process exits 0; without main the stream just halts. */
export function emitSnir(source: string): SnirEmitResult {
  const read = readProgram(source);
  const open: string[] = [];
  const arities = new Map<string, number>();
  for (const row of read.rows) {
    if (row.type !== "define") continue;
    arities.set(row.name,
      row.tree.type === "lambda" ? (row.tree.pattern ? 1 : row.tree.params.length) : 0);
  }
  const defs = new Map<string, Word[]>();
  for (const row of read.rows) {
    if (row.type !== "define") {
      open.push(`line ${row.line}: bare line outside SNIR subset`);
      continue;
    }
    const em = new Emitter(open, arities, row.name);
    if (row.tree.type === "lambda") {
      const lam = row.tree;
      if (lam.pattern) {
        // One vessel mouth taken apart at entry.
        em.height = 1;
        const elems = lam.pattern;
        elems.forEach((elem, i) => {
          const last = i === elems.length - 1;
          if (elem.type === "spread") {
            if (!last) open.push(`${row.name}: spread not last in pattern`);
            em.locals.push(elem.name);
          } else if (elem.type === "name") {
            if (last) {
              em.emit(["HEAD"], 0);
              em.locals.push(elem.name);
            } else {
              em.emit(["DUP"], 1);
              em.emit(["HEAD"], 0);
              em.emit(["SWAP"], 0);
              em.emit(["TAIL"], 0);
              em.locals.push(elem.name);
            }
          } else {
            open.push(`${row.name}: nested pattern open in SNIR subset`);
            em.locals.push(`_nested${i}`);
            if (!last) { em.emit(["SWAP"], 0); }
          }
        });
      } else {
        em.locals = [...lam.params];
        em.height = lam.params.length;
      }
      if (lam.body.type === "block") em.block(lam.body);
      else em.expr(lam.body);
    } else {
      em.expr(row.tree);
    }
    if (em.locals.length > 0) em.emit(["SLIDE", em.locals.length], -em.locals.length);
    em.emit(["RET"], 0);
    defs.set(row.name, em.words);
  }
  const words: Word[] = [];
  if (defs.has("main")) {
    words.push(["CALL", "main"], ["EMIT"], ["DROP"], ["LIT", 0], ["HALT"]);
  } else {
    open.push("no main definition: stream halts with 0");
    words.push(["LIT", 0], ["HALT"]);
  }
  return { prog: { words, defs }, open, arities };
}

// ----------------------------------------------------------------
// Asserted-pin consumption face for SNIR.
//
// sttest's aotHeader can only assert pattern mouths into
// compileProgram; a pinned scalar seat (fib: Int -> Int)
// asserts nothing there and stays ledger-named. The word
// stream has a face for it: a pin whose propositions closed
// (covered, branches closed, no conflict, no failing test)
// becomes the CALL word's stack effect, word-unit assert.
// Pins that did not close stay open with their reasons.
function seatOf(text: string): SeatX {
  const t = text.trim();
  if (t === "Int") return "Int";
  if (t === "Void" || t === "!_") return "Void";
  if (/^\[Int ~Int\]$/u.test(t)) return "[Int ~Int]";
  if (/^\[\[Int ~Int\] ~\[Int ~Int\]\]$/u.test(t) || t === "[[Int]]") return "[[Int]]";
  // A seat shape outside the typed vocabulary (product,
  // nested record, other scalar birth) still asserts its
  // arity as a Cell mouth: carried dynamic, named by the
  // caller, never silently typed.
  return "Cell";
}

export function snirPinsFromSt(pins: readonly StPin[]): {
  pins: Map<string, Pin>;
  open: string[];
} {
  const out = new Map<string, Pin>();
  const open: string[] = [];
  for (const pin of pins) {
    if (!pin.covered || !pin.branchesClosed || pin.conflicted || pin.failingTest) {
      open.push(`${pin.name}: pin not closed (${pin.openReasons.join("; ") || "open"})`);
      continue;
    }
    const parts = pin.seat.split(" -> ");
    if (parts.length < 2) {
      open.push(`${pin.name}: seat ${pin.seat} not an arrow seat`);
      continue;
    }
    // A -> B -> C is two mouths in, one out. Each part is
    // one mouth (a bracket seat may contain spaces).
    const inSeats = parts.slice(0, -1).map(seatOf);
    const outSeat = seatOf(parts[parts.length - 1] as string);
    if (inSeats.includes("Cell") || outSeat === "Cell") {
      open.push(`${pin.name}: seat ${pin.seat} carried as Cell mouth (outside typed vocabulary)`);
    }
    out.set(pin.name, { in: inSeats as SeatX[], out: [outSeat] });
  }
  return { pins: out, open };
}
