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
// A pattern seat [x ~xs] is taken apart with PGET/REST at
// entry, so the spread binds as one list cell (the vessel
// never flattens through the seat).
//
// Function values (2026-12-24 capture slice): a closure is
// one cell (code + bound cells). A nested lambda is lifted
// to a synthetic definition whose leading frame cells are
// its captures; partial application binds one more cell
// (APPLY), a full mouth row calls, surplus stacks behind
// the answer, and a written vessel spreads over plain
// mouths while a sequence by name stands whole (R35).
// Point-free forms and compositions are synthetic
// definitions capturing their fixed side / stages. `$`
// lifts a function to an address cell that travels, `@`
// lowers it back. Capture through a list/structure cell
// rides a dynamic seat (the $/@ A/B ruling is pending;
// the seat is named open where it is seen, never typed).
//
// Semantics carried from evaluate.ts, named where the word
// stream narrows them:
// - comparison answers the witness (left) when it holds,
//   !_ when it does not (V6) -- not 0/1. LT/LE/EQ/DEQ words
//   are the boolean kernels (= by value/identity, == deep);
//   the witness form is built here, and a !_ kernel (no
//   common order) answers !_ too, never the left side.
//   != / !== are the negation selectors (PFCMP), with the
//   surviving-side law for a !_ side.
// - & short-circuits on !_ (a leftover function at the site
//   is !_ first); | and ; read function edges (V7): a value
//   on the left of | wins unread-right, a function edge
//   drops for a value, two functions are !_.
// - a block branch is taken when its condition is present,
//   and its value answers as it stands, !_ included — no
//   fall-through to the next branch
//   (branch-void-no-fallthrough, 2026-12-31 ruling); a
//   condition that is itself !_ moves to the next branch,
//   and a bare last row defaults.
// - string/char/float literals, structures (fields in
//   written order, earlier fields in scope for later ones;
//   a forward field reference is a named open form), the
//   range family ~ ~+ ~- ~* ~/ ~^, literal and dynamic-
//   position get keys, postfix ~ materialize, and unary -
//   are in the subset. Field names are interned to ids
//   shared by STRUCT/GETFIELD/PGET.
// Anything outside the supported subset compiles to VOID
// with a named open entry -- never a silent other meaning.

import {
  printTree, readProgram, type BlockBody, type ImportSources,
  type PatternElem, type ReadRow, type Tree,
} from "./syntax.js";
import {
  evaluateRows, printValue, type Value as EvalValue,
} from "./evaluate.js";
import type { FnInfo, ForthProgram, Word } from "./snir.js";
import type { Pin, SeatX } from "./codegen-direct.js";
import type { StPin } from "./sttest.js";

export interface SnirEmitResult {
  prog: ForthProgram;
  /** Named open forms: unsupported shapes, in source order.
   *  Entries belonging to a definition removed by
   *  snir-dead-def-elim leave with it (dead-def-open-ledger:
   *  the open count reads live definitions only). */
  open: string[];
  /** Surviving definition arities (mouths per name);
   *  definitions removed by snir-dead-def-elim are absent. */
  arities: Map<string, number>;
  /** snir-dead-def-elim firing record: the definition
   *  names removed as unreachable from the entry stream
   *  plus options.roots, in definition order. Empty when
   *  nothing was removed or the pass did not fire
   *  (dead-def-no-main: no main and no roots). */
  deadDefElim: string[];
  /** Answers the interpreter produced beforehand and the
   *  word stream now carries as literals (2026-12-24:
   *  「事前に答えがインタプリタで出る物は、その答えを
   *  使って良い」). A whole-main answer is named `main`;
   *  a partial answer (a known subexpression inside a
   *  residual program that still reads input or writes
   *  output) is named `<definition>: <subexpression>`. */
  preevaluated: { name: string; answer: string }[];
  /** Why pre-evaluation declined, named -- the runtime
   *  word stream stands as emitted in that case. The
   *  whole-main decline comes first; partial declines
   *  follow as `<definition>: partial <subexpression>
   *  declined: <reason>`. */
  preevalOpen: string[];
}

type Lambda = Extract<Tree, { type: "lambda" }>;
type DefineRow = Extract<ReadRow, { type: "define" }>;

/** Partial pre-evaluation state (2026-12-24): the known
 *  subexpressions of the residual program -- definitions
 *  reachable from main -- whose reachable definitions
 *  contain no input operation (@/ask, a device place
 *  read) and no other boundary act. Output (#/say) may
 *  stand outside the known part; it is never inside it,
 *  so IO order in the residual stream is untouched. */
interface PartialCtx {
  rows: readonly ReadRow[];
  defs: Map<string, DefineRow>;
  reachableFromMain: Set<string>;
  limits: { workLimit?: number; nestLimit?: number };
  cache: Map<string,
    { words: Word[]; answer: string } | { open: string }>;
  evaluated: { name: string; answer: string }[];
  evaluatedSeen: Set<string>;
  open: string[];
  openSeen: Set<string>;
  counter: number;
}

interface Ctx {
  open: string[];
  arities: Map<string, number>;
  defTrees: Map<string, Tree>;
  fieldIds: Map<string, number>;
  defs: Map<string, Word[]>;
  fns: Map<string, FnInfo>;
  queue: { name: string; make: () => { words: Word[]; info: FnInfo } }[];
  counter: number;
  pinned: Set<string>;
  partial?: PartialCtx;
}

const RANGE_OPS = ["~", "~+", "~-", "~*", "~/", "~^"];
const FOLD_OPS = ["+", "-", "*", "/", "<", "<=", ">", ">=", "=", "==", "%"];
const PFCMP_OPS = ["<", "<=", ">", ">=", "=", "==", "!=", "!=="];

function lambdaArity(lam: Lambda): number {
  return lam.rows?.length ?? lam.seats?.length ??
    (lam.pattern ? 1 : lam.params.length);
}

function lambdaInfo(lam: Lambda, captures: number): FnInfo {
  if (lam.pattern) return { arity: 1, captures, kind: "pattern" };
  const seats = lam.rows ?? lam.seats;
  if (seats) {
    let mask = 0;
    seats.forEach((s, i) => { if (s.type === "bracket") mask |= 1 << i; });
    return { arity: seats.length, captures, kind: "seats", seatMask: mask };
  }
  return { arity: lam.params.length, captures, kind: "plain" };
}

/** Names a tree reads that are not bound inside it. A get's
 *  literal key is not a read; a dynamic key reads its core. */
function freeNames(tree: Tree | BlockBody, bound: Set<string>,
                   into: Set<string>): void {
  if (tree.type === "block") {
    for (const row of tree.rows) {
      if (row.type === "row") freeNames(row.tree, bound, into);
      else {
        freeNames(row.cond, bound, into);
        freeNames(row.value, bound, into);
      }
    }
    return;
  }
  switch (tree.type) {
    case "name":
      if (!bound.has(tree.text)) into.add(tree.text);
      return;
    case "literal": case "void": case "unit": return;
    case "bracket": freeNames(tree.inner, bound, into); return;
    case "lambda": {
      const inner = new Set(bound);
      for (const p of tree.params) inner.add(p);
      for (const row of tree.rows ?? []) {
        if (row.type === "name" && row.default) {
          freeNames(row.default, bound, into);
        }
      }
      freeNames(tree.body, inner, into);
      return;
    }
    case "pointfree":
      for (const a of tree.args) freeNames(a, bound, into);
      return;
    case "marked": freeNames(tree.core, bound, into); return;
    case "compose":
      for (const s of tree.stages) freeNames(s, bound, into);
      return;
    case "apply":
      freeNames(tree.fn, bound, into);
      freeNames(tree.arg, bound, into);
      return;
    case "construct": case "product":
      for (const item of tree.items) freeNames(item, bound, into);
      return;
    case "struct": {
      // Sibling fields read each other by name (any order),
      // so field names are bound inside the structure. The
      // join's spread base is read outside it.
      const inner = new Set(bound);
      for (const f of tree.fields) inner.add(f.name);
      for (const f of tree.fields) freeNames(f.value, inner, into);
      if (tree.spread !== undefined) freeNames(tree.spread, bound, into);
      return;
    }
    case "infix":
      freeNames(tree.left, bound, into);
      if (tree.op !== "'") freeNames(tree.right, bound, into);
      else if (tree.right.type === "marked" &&
               (tree.right.marks[0] === "dynpos" ||
                tree.right.marks[0] === "dynname")) {
        freeNames(tree.right.core, bound, into);
      }
      return;
  }
}

class Emitter {
  words: Word[] = [];
  height = 0; // cells above frame bottom (locals included)
  locals: string[] = [];
  constructor(private ctx: Ctx, private where: string) {}

  internField(name: string): number {
    let id = this.ctx.fieldIds.get(name);
    if (id === undefined) {
      id = this.ctx.fieldIds.size;
      this.ctx.fieldIds.set(name, id);
    }
    return id;
  }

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

  synthetic(key: string,
            make: () => { words: Word[]; info: FnInfo }): string {
    const safe = key.replace(/[^A-Za-z0-9_$]/gu,
      (c) => `$${c.codePointAt(0)}`);
    const name = `capture$${safe}`;
    if (!this.ctx.fns.has(name) &&
        !this.ctx.queue.some((q) => q.name === name)) {
      this.ctx.queue.push({ name, make });
      // Reserve the info slot so a recursive reference to
      // the same synthetic does not queue it twice; the
      // queue processor overwrites with the real info.
      this.ctx.fns.set(name, { arity: 1, captures: 0 });
    }
    return name;
  }

  identityName(): string {
    return this.synthetic("id", () => ({
      words: [["PICK", 0], ["SLIDE", 1], ["RET"]],
      info: { arity: 1, captures: 0, kind: "identity" },
    }));
  }

  voidFnName(): string {
    return this.synthetic("voidfn", () => ({
      words: [["VOID"], ["SLIDE", 1], ["RET"]],
      info: { arity: 1, captures: 0, kind: "plain" },
    }));
  }

  /** The spread reading of an argument tree (R35): a written
   *  vessel spreads, a ~ term forces, anything else stands
   *  whole in the first seat. */
  spreadMode(tree: Tree): number {
    if (tree.type === "bracket" && tree.inner.type === "construct" &&
        tree.inner.items.length >= 2) {
      // A bracket row that fed a call answers the call's
      // sequence, which stands whole in the next seat
      // (evaluate.ts canSpread: only a vessel born from
      // stacked elements spreads). A function-shaped term
      // followed by another term is fed by it (R47).
      const items = tree.inner.items;
      const fed = items.some((item, i) =>
        i < items.length - 1 && this.isFnShaped(item));
      return fed ? 0 : 1;
    }
    if (tree.type === "marked" && tree.marks.length === 1 &&
        (tree.marks[0] === "~" || tree.marks[0] === "_~")) return 2;
    return 0;
  }

  isFnShaped(tree: Tree): boolean {
    switch (tree.type) {
      case "lambda": case "pointfree": case "compose": case "unit":
        return true;
      case "literal":
        return tree.text.trim() === "[]";
      case "bracket": return this.isFnShaped(tree.inner);
      case "marked":
        return tree.marks.includes(",map") ||
          (tree.marks[0] === "@" && this.isFnShaped(tree.core)) ||
          (tree.marks.every((m) => m === "#") && this.isFnShaped(tree.core));
      case "name":
        return (this.ctx.arities.get(tree.text) ?? 0) > 0;
      case "apply": {
        let cur: Tree = tree;
        let fed = 0;
        while (cur.type === "apply") { fed++; cur = cur.fn; }
        while (cur.type === "bracket") cur = cur.inner;
        return cur.type === "name" &&
          (this.ctx.arities.get(cur.text) ?? 0) > fed;
      }
      default: return false;
    }
  }

  /** Partial pre-evaluation at the emission site: a known
   *  subexpression (apply / infix / a pure mark) whose
   *  free names are all definitions, none of them a bound
   *  local seat, and whose reachable definitions contain
   *  no boundary act -- no input operation (@/ask, a
   *  device place read), no output #, no $ delay, no
   *  address literal -- is computed by the interpreter at
   *  compile time and emitted as its literal answer words.
   *  The parent site (spread mode, row packing, exact-call
   *  reading) was already decided from the written tree,
   *  so the residual stream keeps its seat reading; only
   *  the known computation leaves the runtime. Anything
   *  else declines by name in the ledger and the ordinary
   *  emission below descends into the parts, so a known
   *  part inside an unknown whole still folds. The main
   *  root itself is the whole-main pre-evaluation's seat,
   *  never attempted here. */
  private tryPartial(tree: Tree): boolean {
    const partial = this.ctx.partial;
    if (partial === undefined ||
        !partial.reachableFromMain.has(this.where)) return false;
    const candidate = tree.type === "apply" || tree.type === "infix" ||
      (tree.type === "marked" && tree.marks.length === 1 &&
        (tree.marks[0] === "-" || tree.marks[0] === "~" ||
          tree.marks[0] === "_~"));
    if (!candidate) return false;
    const bound = new Set(
      this.locals.filter((name) => !name.startsWith("\0")));
    const refs = new Set<string>();
    freeNames(tree, new Set(), refs);
    for (const ref of refs) {
      if (bound.has(ref) || !partial.defs.has(ref)) return false;
    }
    if (scanImpure(tree, false) !== undefined) return false;
    // Reachable definitions of the candidate: the input
    // operation line is drawn over this whole reach, not
    // just the written subexpression.
    const reachable = new Set<string>();
    const queue = [...refs];
    while (queue.length > 0) {
      const name = queue.shift() as string;
      if (reachable.has(name)) continue;
      reachable.add(name);
      const row = partial.defs.get(name) as DefineRow;
      if (scanImpure(row.tree, true) !== undefined) return false;
      const free = new Set<string>();
      freeNames(row.tree, new Set(), free);
      for (const next of free) {
        if (!partial.defs.has(next)) return false;
        if (!reachable.has(next)) queue.push(next);
      }
    }
    const key = JSON.stringify(tree);
    let folded = partial.cache.get(key);
    if (folded === undefined) {
      folded = evaluatePartial(
        tree, reachable, partial, (name) => this.internField(name));
      partial.cache.set(key, folded);
    }
    const shown = printTree(tree);
    const label = shown.length > 80 ? `${shown.slice(0, 77)}...` : shown;
    if ("open" in folded) {
      const entry =
        `${this.where}: partial ${label} declined: ${folded.open}`;
      if (!partial.openSeen.has(entry)) {
        partial.openSeen.add(entry);
        partial.open.push(entry);
      }
      return false;
    }
    const name = `${this.where}: ${label}`;
    const seenKey = `${name} = ${folded.answer}`;
    if (!partial.evaluatedSeen.has(seenKey)) {
      partial.evaluatedSeen.add(seenKey);
      partial.evaluated.push({ name, answer: folded.answer });
    }
    // Answer words net exactly one cell (scalar / string);
    // the height bookkeeping only needs the net.
    this.words.push(...folded.words);
    this.height += 1;
    return true;
  }

  expr(tree: Tree, mainRoot = false): void {
    if (!mainRoot && this.tryPartial(tree)) return;
    switch (tree.type) {
      case "literal": {
        const text = tree.text.trim();
        if (text === "[]") {
          // The empty vessel reads as _ (identity), as in
          // evaluate.ts; it is not an empty sequence value.
          this.emit(["CLOSURE", `${this.identityName()}:0`], 1); return;
        }
        if (/^-?[0-9]+$/u.test(text)) { this.emit(["LIT", Number(text)], 1); return; }
        if (/^-?[0-9]+\.[0-9]+$/u.test(text)) {
          const v = Number(text);
          if (Number.isFinite(v)) { this.emit(["FLIT", v], 1); return; }
        }
        const fracMatch = /^(-?[0-9]+)\/([0-9]+)$/u.exec(text);
        if (fracMatch !== null) {
          const den = BigInt(fracMatch[2] as string);
          if (den === 0n) { this.emit(["VOID"], 1); return; }
          const v = Number(BigInt(fracMatch[1] as string)) / Number(den);
          if (Number.isFinite(v)) { this.emit(["FLIT", v], 1); return; }
          this.ctx.open.push(`${this.where}: fraction literal ${text} outside Float range`);
          this.emit(["VOID"], 1); return;
        }
        if (text.startsWith("`") && text.endsWith("`") && text.length >= 2) {
          const chars = [...text.slice(1, -1)];
          for (const ch of chars) {
            this.emit(["CLIT", ch.codePointAt(0) as number], 1);
          }
          this.emit(["STRMAKE", chars.length], 1 - chars.length);
          return;
        }
        if (text.startsWith("\\")) {
          const ch = [...text.slice(1)];
          if (ch.length === 1) {
            this.emit(["CLIT", (ch[0] as string).codePointAt(0) as number], 1);
            return;
          }
        }
        const uintMatch = /^(-?)0(?:r([0-9A-Fa-f]+)|b([01]+))$/u.exec(text);
        if (uintMatch) {
          // 0r hex / 0b binary: a UInt word. SNIR carries
          // its magnitude as an Int cell; a word past the
          // safe-integer range stays named open rather
          // than rounding silently.
          const raw = uintMatch[2] !== undefined
            ? BigInt(`0x${uintMatch[2] as string}`)
            : BigInt(`0b${uintMatch[3] as string}`);
          const wrapped = raw & ((1n << 64n) - 1n);
          const value = uintMatch[1] === "-"
            ? (wrapped === 0n ? 0n : (1n << 64n) - wrapped)
            : wrapped;
          if (value <= BigInt(Number.MAX_SAFE_INTEGER)) {
            this.emit(["LIT", Number(value)], 1); return;
          }
          this.ctx.open.push(
            `${this.where}: UInt literal ${text} past SNIR safe range`);
          this.emit(["VOID"], 1); return;
        }
        const placeMatch = /^([0-9]+)x([0-9A-Fa-f]+)$/u.exec(text);
        if (placeMatch) {
          // A width-8 place address stands as a PLACE cell
          // (ask wiring, 2026-12-24): the address and seat
          // cross, no type rides. Other widths and places
          // that do not stand (address not divisible by
          // its width, past the safe range) stay named
          // open, never a rounded or fabricated place.
          const width = Number(placeMatch[1]);
          const at = BigInt(`0x${placeMatch[2] as string}`);
          if (width === 8 && at % 8n === 0n &&
              at <= BigInt(Number.MAX_SAFE_INTEGER)) {
            this.emit(["PLACE", Number(at)], 1); return;
          }
          this.ctx.open.push(
            `${this.where}: place literal ${text} outside SNIR subset ` +
            `(width ${width}; only a standing width-8 place carries)`);
          this.emit(["VOID"], 1); return;
        }
        const charMatch = /^(-?)0u([0-9A-Fa-f]+)$/u.exec(text);
        if (charMatch) {
          const code = Number.parseInt(charMatch[2] as string, 16);
          if (charMatch[1] === "-") this.emit(["LIT", -code], 1);
          else this.emit(["CLIT", code], 1);
          return;
        }
        this.ctx.open.push(`${this.where}: literal ${text} outside SNIR subset`);
        this.emit(["VOID"], 1); return;
      }
      case "struct": this.struct(tree); return;
      case "void": this.emit(["VOID"], 1); return;
      case "unit":
        this.emit(["CLOSURE", `${this.identityName()}:0`], 1); return;
      case "lambda": this.lambdaValue(tree); return;
      case "pointfree": this.pointfreeValue(tree, false); return;
      case "compose": this.composeValue(tree); return;
      case "bracket": {
        const inner = tree.inner;
        if (inner.type === "construct") { this.row(inner.items, true); return; }
        // A bracket around a bracket is a vessel holding
        // one vessel (vessel keep, 2026-12-25 ruling A):
        // [[2]] is the length-1 vessel, where [2] alone
        // is grouping and stands as 2.
        if (inner.type === "bracket" &&
            (inner.inner.type === "literal" ||
             inner.inner.type === "construct")) {
          this.row([inner], true, 2); return;
        }
        // A bracket around anything else is grouping: the
        // vessel reading lives in the construct inside.
        this.expr(inner); return;
      }
      case "name": {
        const idx = this.locals.lastIndexOf(tree.text);
        if (idx >= 0) {
          this.emit(["PICK", this.height - 1 - idx], 1); return;
        }
        if (this.ctx.arities.has(tree.text)) {
          if ((this.ctx.arities.get(tree.text) as number) > 0) {
            // A function used as a value: the closure cell.
            this.emit(["CLOSURE", `${tree.text}:0`], 1); return;
          }
          this.emit(["CALL", tree.text], 1); return;
        }
        this.ctx.open.push(`${this.where}: unknown name ${tree.text}`);
        this.emit(["VOID"], 1); return;
      }
      case "construct": this.row(tree.items, false); return;
      case "product": {
        for (const item of tree.items) this.expr(item);
        this.emit(["PRODUCT", tree.items.length], 1 - tree.items.length);
        return;
      }
      case "apply": this.apply(tree); return;
      case "infix": this.infix(tree); return;
      case "marked": this.marked(tree); return;
    }
  }

  /** A row of terms folded left to right (R47): an open
   *  mouth receives the next term, values stack, a vessel
   *  keeps each term's stage. */
  row(items: readonly Tree[], vessel: boolean, finish?: number): void {
    this.emit(["NIL"], 1);
    for (const item of items) {
      const spreadItem = item.type === "marked" &&
        item.marks.length === 1 &&
        (item.marks[0] === "_~" || item.marks[0] === "~");
      this.expr(item);
      const packed = (vessel ? 1 : 0) |
        (item.type === "bracket" ? 2 : 0) |
        (spreadItem ? 4 : 0) |
        (this.spreadMode(item) << 3);
      this.emit(["ROWSTEP", packed], -1);
    }
    // Flag 3 only where an explicit bracket term
    // states an element seat: a spread-fed row's single
    // vessel is the fed sequence itself, not an element.
    this.emit(["ROWFINISH", finish ??
      (vessel && items.some((i) => i.type === "bracket") && items.some((i) => i.type === "marked") ? 3 : vessel ? 1 : 0)], 0);
  }

  apply(tree: Extract<Tree, { type: "apply" }>): void {
    const args: Tree[] = [];
    let cur: Tree = tree;
    while (cur.type === "apply") { args.unshift(cur.arg); cur = cur.fn; }
    let head: Tree = cur;
    while (head.type === "bracket" && !this.isFnShaped(head.inner) &&
           head.inner.type !== "construct") {
      head = head.inner;
    }
    // Exact call of a named definition: arguments are the
    // frame cells directly, when no argument spreads and
    // every argument is statically present -- a !_ argument
    // binds nothing and leaves the mouth open, which only
    // the APPLY reading carries. A pinned definition's seat
    // is asserted present by its propositions, so its exact
    // call stands on the pin (the typed CALL path).
    if (head.type === "name" && this.ctx.arities.has(head.text) &&
        (this.ctx.arities.get(head.text) as number) === args.length &&
        args.length > 0 &&
        args.every((a) => this.spreadMode(a) === 0 &&
          (this.staticallyPresent(a) ||
            this.ctx.pinned.has(head.text)))) {
      for (const a of args) this.expr(a);
      this.emit(["CALL", head.text], 1 - args.length);
      return;
    }
    this.expr(cur);
    for (const a of args) {
      this.expr(a);
      this.emit(["APPLY", this.spreadMode(a)], -1);
    }
  }

  staticallyPresent(tree: Tree): boolean {
    switch (tree.type) {
      case "literal": case "struct": case "lambda":
      case "pointfree": case "compose": case "unit":
        return true;
      case "bracket":
        return tree.inner.type === "construct"
          ? tree.inner.items.length > 0
          : this.staticallyPresent(tree.inner);
      case "marked":
        return tree.marks.includes("$") ||
          (tree.marks.every((m) => m === "#") &&
            this.staticallyPresent(tree.core));
      case "infix":
        return RANGE_OPS.includes(tree.op);
      default:
        return false;
    }
  }

  lambdaValue(lam: Lambda): void {
    const free = new Set<string>();
    freeNames(lam.body, new Set(lam.params), free);
    for (const row of lam.rows ?? []) {
      if (row.type === "name" && row.default) {
        freeNames(row.default, new Set(), free);
      }
    }
    const captures: string[] = [];
    for (const name of this.locals) {
      if (free.has(name) && !captures.includes(name)) captures.push(name);
    }
    const name = `capture$lam${this.ctx.counter++}`;
    const ctx = this.ctx;
    const where = this.where;
    ctx.queue.push({
      name,
      make: () => {
        const em = new Emitter(ctx, where);
        em.lambdaFrame(lam, captures);
        return { words: em.words, info: lambdaInfo(lam, captures.length) };
      },
    });
    ctx.fns.set(name, lambdaInfo(lam, captures.length));
    for (const cap of captures) {
      const idx = this.locals.lastIndexOf(cap);
      this.emit(["PICK", this.height - 1 - idx], 1);
    }
    this.emit(["CLOSURE", `${name}:${captures.length}`],
      1 - captures.length);
  }

  /** Emit a lambda body with `captures` as leading frame
   *  cells, then its mouths; ends SLIDE/RET. */
  lambdaFrame(lam: Lambda, captures: string[]): void {
    if (lam.rows?.some((r) => r.type === "name" && r.default !== undefined)) {
      this.ctx.open.push(
        `${this.where}: parameter defaults outside SNIR subset ` +
        `(a leftover partial is not filled at the site)`);
    }
    this.locals = [...captures];
    this.height = captures.length;
    const seats = lam.rows ?? lam.seats;
    if (lam.pattern) {
      this.locals.push("\0vessel");
      this.height += 1;
      this.projectPattern(lam.pattern, this.locals.length - 1);
    } else if (seats) {
      const seatAt: number[] = [];
      for (const seat of seats) {
        seatAt.push(this.locals.length);
        this.locals.push(seat.type === "name" ? seat.name : "\0seat");
        this.height += 1;
      }
      seats.forEach((seat, i) => {
        if (seat.type === "bracket") {
          this.projectPattern(seat.elems, seatAt[i] as number);
        }
      });
    } else {
      this.locals.push(...lam.params);
      this.height += lam.params.length;
    }
    if (lam.body.type === "block") this.block(lam.body);
    else this.expr(lam.body);
    if (this.locals.length > 0) {
      this.emit(["SLIDE", this.locals.length], -this.locals.length);
    }
    this.emit(["RET"], 0);
  }

  /** Take a pattern apart from the vessel cell at local
   *  index `vesselAt`: names bind by field name on a
   *  structure, by position otherwise; a spread binds the
   *  remaining vessel; a nested bracket projects into its
   *  element positionally. */
  projectPattern(elems: readonly PatternElem[], vesselAt: number): void {
    elems.forEach((elem, i) => {
      this.emit(["PICK", this.height - 1 - vesselAt], 1);
      if (elem.type === "spread") {
        if (i !== elems.length - 1) {
          this.ctx.open.push(`${this.where}: spread not last in pattern`);
        }
        const used = elems.slice(0, i)
          .filter((e) => e.type === "name")
          .map((e) => this.internField((e as { name: string }).name));
        for (const id of used) this.emit(["LIT", id], 1);
        this.emit(["REST", (i << 20) | used.length], -used.length);
        this.locals.push(elem.name);
      } else if (elem.type === "name") {
        this.emit(["PGET", (i << 20) | this.internField(elem.name)], 0);
        this.locals.push(elem.name);
      } else {
        // Nested bracket: positional element, then project.
        this.emit(["PGET", (i << 20) | (1 << 19)], 0);
        const subAt = this.locals.length;
        this.locals.push("\0nested");
        this.projectPattern(elem.elems, subAt);
      }
    });
  }

  pointfreeValue(tree: Extract<Tree, { type: "pointfree" }>,
                 map: boolean): void {
    const op = tree.op;
    const arith = ["+", "-", "*", "/", "%"].includes(op);
    const compare = PFCMP_OPS.includes(op);
    const range = RANGE_OPS.includes(op);
    if (!arith && !compare && !range) {
      this.ctx.open.push(
        `${this.where}: point-free [${op} …] outside SNIR subset`);
      this.emit(["VOID"], 1);
      return;
    }
    if (tree.args.length === 0) {
      if (range) {
        if (map) {
          this.ctx.open.push(
            `${this.where}: a two-argument [${op},] cannot map`);
          this.emit(["VOID"], 1);
          return;
        }
        const name = this.synthetic(`pfrange${RANGE_OPS.indexOf(op)}`, () => ({
          words: [["PICK", 1], ["PICK", 1],
            ["RANGE", RANGE_OPS.indexOf(op)], ["SLIDE", 2], ["RET"]],
          info: { arity: 2, captures: 0, kind: "range" },
        }));
        this.emit(["CLOSURE", `${name}:0`], 1);
        return;
      }
      // A bare arithmetic/comparison point-free is a fold;
      // the map mark on it folds too ([+,] sums the row).
      const name = this.synthetic(`fold${FOLD_OPS.indexOf(op)}`, () => ({
        words: [["PICK", 0], ["FOLDOP", FOLD_OPS.indexOf(op)],
          ["SLIDE", 1], ["RET"]],
        info: { arity: 1, captures: 0, kind: "fold" },
      }));
      this.emit(["CLOSURE", `${name}:0`], 1);
      return;
    }
    const fixed = tree.args[0] as Tree;
    // The unit form: a fixed unit literal on the left of an
    // order operator answers its subject (the argument).
    const unitText = fixed.type === "literal" ? fixed.text.trim() : "";
    const unit = tree.missing === "right" &&
      ["<", "<=", ">", ">="].includes(op) &&
      (unitText === "0" ||
        (unitText === "1" && (op === "<=" || op === ">=")));
    if (compare && fixed.type === "literal" &&
        !/^-?[0-9]+$/u.test(unitText) && op !== "==" && op !== "!==") {
      this.ctx.open.push(
        `${this.where}: point-free comparison over non-Int ` +
        `(evaluate refuses by name; SNIR answers !_)`);
    }
    const single = this.synthetic(
      `pf${op}${tree.missing === "right" ? "r" : "l"}${unit ? "u" : ""}`,
      () => {
        const words: Word[] = [];
        // Frame: [fixed, arg]. Missing left: arg op fixed.
        const l = tree.missing === "left" ? 0 : 1;
        const r = tree.missing === "left" ? 2 : 1;
        words.push(["PICK", l], ["PICK", r]);
        if (arith) {
          words.push([op === "+" ? "ADD" : op === "-" ? "SUB" :
            op === "*" ? "MUL" : op === "/" ? "DIV" : "MOD"]);
        } else if (range) {
          words.push(["RANGE", RANGE_OPS.indexOf(op)]);
        } else {
          const packed = (PFCMP_OPS.indexOf(op) << 3) | 4 |
            (tree.missing === "right" ? 2 : 0) | (unit ? 1 : 0);
          words.push(["PFCMP", packed]);
        }
        words.push(["SLIDE", 2], ["RET"]);
        return { words, info: { arity: 1, captures: 1, kind: "pf" } };
      });
    this.expr(fixed);
    if (!map) {
      this.emit(["CLOSURE", `${single}:1`], 0);
      return;
    }
    const mapName = this.synthetic(`map${single}`, () => ({
      words: [["PICK", 1], ["CLOSURE", `${single}:1`],
        ["PICK", 1], ["MAPAPPLY"], ["SLIDE", 2], ["RET"]],
      info: { arity: 1, captures: 1, kind: "map" },
    }));
    this.emit(["CLOSURE", `${mapName}:1`], 0);
  }

  composeValue(tree: Extract<Tree, { type: "compose" }>): void {
    const stages = tree.stages;
    if (stages.length === 0) {
      this.emit(["CLOSURE", `${this.identityName()}:0`], 1);
      return;
    }
    for (const stage of stages) {
      const defTree = stage.type === "name"
        ? this.ctx.defTrees.get(stage.text) : undefined;
      const staticallyNonFn =
        stage.type === "literal" || stage.type === "struct" ||
        stage.type === "construct" || stage.type === "product" ||
        (defTree !== undefined &&
          (this.ctx.arities.get(stage.type === "name" ? stage.text : "") ?? 0) === 0 &&
          !this.isFnShaped(defTree));
      if (staticallyNonFn) {
        this.ctx.open.push(
          `${this.where}: compose stage is not a function ` +
          `(evaluate refuses by name; SNIR answers !_)`);
      }
      this.expr(stage);
      this.emit(["CHECKFN", `${this.identityName()}:${this.voidFnName()}`], 0);
    }
    const n = stages.length;
    const name = this.synthetic(`compose${n}`, () => {
      const words: Word[] = [];
      // Frame: [stage0 … stage(n-1), arg]. The value flows
      // through the stages in written order, each stage's
      // answer forced into the next (a sequence spreads).
      words.push(["PICK", n], ["PICK", 1], ["APPLY", 2]);
      for (let i = 1; i < n; i++) {
        // Stack: frame cells + result. Stage i sits at
        // depth n - i from the result top... pick it, swap
        // it under the result, apply.
        words.push(["PICK", n + 1 - i], ["SWAP"], ["APPLY", 2]);
      }
      words.push(["SLIDE", n + 1], ["RET"]);
      return { words, info: { arity: 1, captures: n, kind: "compose" } };
    });
    this.emit(["CLOSURE", `${name}:${n}`], 1 - n);
  }

  marked(tree: Extract<Tree, { type: "marked" }>): void {
    const marks = tree.marks;
    if (marks.length === 1 && marks[0] === ",map") {
      if (tree.core.type === "pointfree") {
        this.pointfreeValue(tree.core, true);
      } else {
        this.ctx.open.push(`${this.where}: map mark on a non-point-free core`);
        this.expr(tree.core);
        this.emit(["DROP"], -1);
        this.emit(["VOID"], 1);
      }
      return;
    }
    if (marks.every((m) => m === "$" || m === "@")) {
      // $ lifts a function to its address, @ lowers it back;
      // the innermost mark stands next to the core.
      this.expr(tree.core);
      for (let i = marks.length - 1; i >= 0; i--) {
        if (marks[i] === "$") this.emit(["ADDR"], 0);
        else {
          const inner = i === marks.length - 1 ? tree.core : undefined;
          const addrShaped = marks[i + 1] === "$" ||
            (inner !== undefined &&
             ((inner.type === "marked" && inner.marks.includes("$")) ||
              (inner.type === "name" &&
               this.ctx.defTrees.get(inner.text)?.type === "marked")));
          if (!addrShaped) {
            this.ctx.open.push(
              `${this.where}: @ of a value not statically an address ` +
              `(evaluate refuses a non-address by name; FORCE answers !_)`);
          }
          this.emit(["FORCE"], 0);
        }
      }
      return;
    }
    if (marks.length === 1 && marks[0] === "||") {
      // Boundary norm: [] inside is the empty vessel (NIL),
      // not the identity closure it is at an ordinary seat.
      if (tree.core.type === "literal" && tree.core.text === "[]") {
        this.emit(["NIL"], 1);
      } else {
        this.expr(tree.core);
      }
      this.emit(["BOUNDARY"], 0);
      return;
    }
    if (marks.length === 1 && marks[0] === "#") {
      this.ctx.open.push(`${this.where}: marked # as EMIT (address side open)`);
      this.expr(tree.core);
      this.emit(["EMIT"], 0);
      return;
    }
    if (marks.length === 1 && (marks[0] === "_~" || marks[0] === "~")) {
      this.expr(tree.core); // postfix ~ fires/materializes
      this.emit(["MAT"], 0);
      return;
    }
    if (marks.length === 1 && marks[0] === "-") {
      this.expr(tree.core);
      this.emit(["NEG"], 0);
      return;
    }
    this.ctx.open.push(
      `${this.where}: marks ${marks.join("")} outside SNIR subset`);
    this.expr(tree.core);
    this.emit(["DROP"], -1);
    this.emit(["VOID"], 1);
  }

  struct(tree: Extract<Tree, { type: "struct" }>): void {
    // The struct join (ruling, 2026-12-30; order seat
    // 2026-12-31). The rewriting forms — `this~[foo:99]~`
    // and the spread-first overwrite `[this~ foo:5]` —
    // write a binding back, a seat the word stream does
    // not carry yet: named open (struct-join-order-seat
    // for the spread-first spelling), never a silent
    // non-rewriting answer. The non-rewriting form stands
    // when the spread base's field names are known here —
    // a struct literal, or a name whose definition is one
    // and which no local seat shadows — by emitting the
    // written pairs and then a GETFIELD pair per filled
    // key. A base whose keys are not known (a parameter,
    // a computed structure) is the same named open: the
    // join needs a runtime merge the 58 words do not have.
    if (tree.mutate === true) {
      this.ctx.open.push(tree.spreadFirst === true
        ? `${this.where}: struct-join-order-seat spread-first overwrite join outside SNIR subset`
        : `${this.where}: struct-join-both-spread rewriting join outside SNIR subset`);
      this.emit(["VOID"], 1);
      return;
    }
    let filled: string[] = [];
    if (tree.spread !== undefined) {
      const baseNames = (t: Tree, seen: Set<string>): string[] | undefined => {
        if (t.type === "struct") {
          if (t.mutate === true) return undefined;
          const own = t.fields.map((f) => f.name);
          if (t.spread === undefined) return own;
          const rest = baseNames(t.spread, seen);
          return rest === undefined ? undefined
            : [...own, ...rest.filter((n) => !own.includes(n))];
        }
        if (t.type === "bracket") return baseNames(t.inner, seen);
        if (t.type === "name" && !this.locals.includes(t.text) && !seen.has(t.text)) {
          const def = this.ctx.defTrees.get(t.text);
          if (def === undefined) return undefined;
          seen.add(t.text);
          return baseNames(def, seen);
        }
        // A literal base is not a structure: it fills
        // nothing, as the interpreter reads it.
        if (t.type === "literal" || t.type === "void") return [];
        return undefined;
      };
      const known = baseNames(tree.spread, new Set());
      if (known === undefined) {
        this.ctx.open.push(
          `${this.where}: struct-join-both-spread join over unknown keys outside SNIR subset`);
        this.emit(["VOID"], 1);
        return;
      }
      const written = new Set(tree.fields.map((f) => f.name));
      filled = known.filter((n) => !written.has(n));
      // A written field reading a filled key by name would
      // need the filled seat under it on the stack, which
      // would change the field order: named open.
      for (const field of tree.fields) {
        const refs = new Set<string>();
        freeNames(field.value, new Set(), refs);
        if (filled.some((n) => refs.has(n))) {
          this.ctx.open.push(
            `${this.where}: struct-join-both-spread written field reads a filled key outside SNIR subset`);
          this.emit(["VOID"], 1);
          return;
        }
      }
    }
    const names = tree.fields.map((f) => f.name);
    let forward = false;
    tree.fields.forEach((field, i) => {
      const refs = new Set<string>();
      freeNames(field.value, new Set(), refs);
      for (const ref of refs) {
        const at = names.indexOf(ref);
        if (at >= i) forward = true;
      }
    });
    if (forward) {
      this.ctx.open.push(
        `${this.where}: struct forward/cyclic field reference outside SNIR subset`);
      this.emit(["VOID"], 1);
      return;
    }
    const origLocals = this.locals.length;
    while (this.locals.length < this.height) this.locals.push("\0tmp");
    for (const field of tree.fields) {
      this.emit(["LIT", this.internField(field.name)], 1);
      this.locals.push("\0field-id");
      this.expr(field.value);
      this.locals.push(field.name);
    }
    for (const name of filled) {
      this.emit(["LIT", this.internField(name)], 1);
      this.locals.push("\0field-id");
      this.expr(tree.spread as Tree);
      this.emit(["GETFIELD", this.internField(name)], 0);
      this.locals.push(name);
    }
    const pairCount = tree.fields.length + filled.length;
    this.emit(["STRUCT", pairCount], 1 - 2 * pairCount);
    this.locals.length = origLocals;
  }

  /** Witness form: stack holds a b bool; leave a if the
   *  kernel holds, !_ if it does not or has no reading. */
  witness(): void {
    const entry = this.height;
    this.emit(["DUP"], 1);
    this.emit(["PRESENT"], 0);
    const jzVoid = this.emit(["JZ", -1], -1);
    const jzFalse = this.emit(["JZ", -1], -1);
    this.emit(["DROP"], -1); // drop b, keep a
    const jmp = this.emit(["JMP", -1], 0);
    this.patch(jzVoid, this.here());
    this.height = entry;
    this.emit(["DROP"], -1); // drop the !_ bool
    this.patch(jzFalse, this.here());
    this.height = entry - 1;
    this.emit(["DROP"], -1);
    this.emit(["DROP"], -1);
    this.emit(["VOID"], 1);
    this.patch(jmp, this.here());
    this.height = entry - 2;
  }

  infix(tree: Extract<Tree, { type: "infix" }>): void {
    const op = tree.op;
    if (op === "&") {
      this.expr(tree.left);
      this.emit(["SITE"], 0);
      this.emit(["DUP"], 1);
      this.emit(["PRESENT"], 0);
      const jz = this.emit(["JZ", -1], -1);
      this.emit(["DROP"], -1);
      this.expr(tree.right);
      this.emit(["SITE"], 0);
      const jmp = this.emit(["JMP", -1], 0);
      this.patch(jz, this.here());
      this.patch(jmp, this.here());
      return;
    }
    if (op === "|") {
      // Function edges (V7): a value on the left wins and
      // the right is not read; !_ drops to the right as it
      // stands; a function on the left drops for a value on
      // the right; two functions are !_.
      const base = this.height;
      this.expr(tree.left);
      this.emit(["DUP"], 1);
      this.emit(["ISFN"], 0);
      const jzNotFn = this.emit(["JZ", -1], -1);
      // Left is a function: read the right.
      this.emit(["DROP"], -1);
      this.expr(tree.right);
      this.emit(["DUP"], 1);
      this.emit(["ISFN"], 0);
      const jzRightValue = this.emit(["JZ", -1], -1);
      this.emit(["DROP"], -1);
      this.emit(["VOID"], 1);
      const jmpEnd1 = this.emit(["JMP", -1], 0);
      this.patch(jzRightValue, this.here());
      this.height = base + 1; // right value stands
      const jmpEnd2 = this.emit(["JMP", -1], 0);
      this.patch(jzNotFn, this.here());
      this.height = base + 1; // left value or !_ stands
      this.emit(["DUP"], 1);
      this.emit(["PRESENT"], 0);
      const jzVoid = this.emit(["JZ", -1], -1);
      const jmpEnd3 = this.emit(["JMP", -1], 0); // value wins
      this.patch(jzVoid, this.here());
      this.height = base + 1;
      this.emit(["DROP"], -1);
      this.expr(tree.right);
      this.patch(jmpEnd1, this.here());
      this.patch(jmpEnd2, this.here());
      this.patch(jmpEnd3, this.here());
      this.height = base + 1;
      return;
    }
    if (op === ";") {
      this.expr(tree.left);
      this.expr(tree.right);
      this.emit(["XORVAL"], -1);
      return;
    }
    if (op === "+" || op === "-" || op === "*" || op === "/" || op === "%") {
      this.expr(tree.left); this.expr(tree.right);
      this.emit([op === "+" ? "ADD" : op === "-" ? "SUB" :
        op === "*" ? "MUL" : op === "/" ? "DIV" : "MOD"], -1);
      return;
    }
    if (RANGE_OPS.includes(op)) {
      this.expr(tree.left); this.expr(tree.right);
      this.emit(["RANGE", RANGE_OPS.indexOf(op)], -1);
      return;
    }
    if (op === "'") { this.get(tree); return; }
    if (op === "@") { // k @ x is x ' k
      this.get({ ...tree, op: "'", left: tree.right, right: tree.left });
      return;
    }
    if ((op === "!=" || op === "!==") &&
        !(tree.left.type === "infix" &&
          ["<", "<=", ">", ">="].includes(tree.left.op))) {
      this.expr(tree.left); this.expr(tree.right);
      this.emit(["PFCMP", PFCMP_OPS.indexOf(op) << 3], -1);
      return;
    }
    if (["<", "<=", ">", ">=", "=", "==", "!=", "!=="].includes(op) &&
        tree.left.type === "infix" &&
        ["<", "<=", ">", ">="].includes(tree.left.op)) {
      // Three-term magnitude chain ((a cmp b) cmp c): the
      // middle stands when both links hold, !_ otherwise
      // (evaluate.ts V6). It is not (a cmp b) as a value
      // compared against c. A non-magnitude outer operator
      // in this position holds for no values.
      const base = this.height;
      this.expr(tree.left.left);
      this.expr(tree.left.right);
      this.expr(tree.right);
      if (!["<", "<=", ">", ">="].includes(op)) {
        this.emit(["DROP"], -1); this.emit(["DROP"], -1);
        this.emit(["DROP"], -1); this.emit(["VOID"], 1);
        return;
      }
      const kernel = (o: string): void => {
        if (o === ">" || o === ">=") {
          this.emit(["PICK", 1], 1); this.emit(["PICK", 3], 1);
        } else {
          this.emit(["PICK", 2], 1); this.emit(["PICK", 2], 1);
        }
        this.emit([o === "<" || o === ">" ? "LT" : "LE"], -1);
      };
      kernel(tree.left.op);
      kernel(op);
      // Stack: a b c k1 k2. Both kernels must be present
      // and nonzero; the answer is b.
      this.emit(["DUP"], 1); this.emit(["PRESENT"], 0);
      const jzVoid2 = this.emit(["JZ", -1], -1);
      const jzFalse2 = this.emit(["JZ", -1], -1);
      this.emit(["DUP"], 1); this.emit(["PRESENT"], 0);
      const jzVoid1 = this.emit(["JZ", -1], -1);
      const jzFalse1 = this.emit(["JZ", -1], -1);
      this.emit(["DROP"], -1); // c
      this.emit(["SWAP"], 0); this.emit(["DROP"], -1); // a
      const jmp = this.emit(["JMP", -1], 0);
      const endJumps = [jmp];
      const cleanup = (at: number, depth: number): void => {
        this.patch(at, this.here());
        this.height = base + depth;
        for (let i = 0; i < depth; i++) this.emit(["DROP"], -1);
        this.emit(["VOID"], 1);
        endJumps.push(this.emit(["JMP", -1], 0));
      };
      cleanup(jzVoid2, 5);
      cleanup(jzFalse2, 4);
      cleanup(jzVoid1, 4);
      cleanup(jzFalse1, 3);
      for (const j of endJumps) this.patch(j, this.here());
      this.height = base + 1;
      return;
    }
    if (["<", "<=", ">", ">=", "=", "=="].includes(op)) {
      this.expr(tree.left); this.expr(tree.right);
      const swapped = op === ">" || op === ">=";
      if (swapped) {
        this.emit(["PICK", 0], 1); this.emit(["PICK", 2], 1);
      } else {
        this.emit(["PICK", 1], 1); this.emit(["PICK", 1], 1);
      }
      this.emit([op === "<" || op === ">" ? "LT" :
        op === "<=" || op === ">=" ? "LE" :
        op === "=" ? "EQ" : "DEQ"], -1);
      this.witness();
      return;
    }
    this.ctx.open.push(`${this.where}: operator ${op} outside SNIR subset`);
    this.expr(tree.left); this.emit(["DROP"], -1);
    this.expr(tree.right); this.emit(["DROP"], -1);
    this.emit(["VOID"], 1);
  }

  /** Keys of `'` (R26): a bare name is a field name, a
   *  literal integer a position, [a ~ b] a slice, a~ to the
   *  end, [k] / ~k the one-position vessel, a dynamic
   *  position a computed GET. A dynamic name key needs the
   *  runtime name table and stays named open. */
  get(tree: Extract<Tree, { type: "infix" }>): void {
    const key = tree.right;
    const intOf = (t: Tree): number | undefined =>
      t.type === "literal" && /^-?[0-9]+$/u.test(t.text.trim())
        ? Number(t.text.trim()) : undefined;
    const keyForm = (k: Tree): boolean => {
      if (k.type === "name") {
        this.expr(tree.left);
        this.emit(["GETFIELD", this.internField(k.text)], 0);
        return true;
      }
      if (k.type === "marked" && k.marks.length === 1) {
        if (k.marks[0] === "_~") {
          // k~ : the slice from k to the end, k computed
          // or literal (evaluate.ts dynamic bound).
          this.expr(tree.left);
          this.expr(k.core);
          this.emit(["VOID"], 1);
          this.emit(["SLICE"], -2);
          return true;
        }
        if (k.marks[0] === "~") {
          // ~k : the one-position vessel at k.
          this.expr(tree.left);
          this.expr(k.core);
          this.emit(["GETONE"], -1);
          return true;
        }
        if (k.marks[0] === "dynpos") {
          this.expr(tree.left);
          this.expr(k.core);
          this.emit(["GET"], -1);
          return true;
        }
        if (k.marks[0] === "dynname") {
          this.ctx.open.push(
            `${this.where}: dynamic name key outside SNIR subset`);
          this.expr(tree.left);
          this.emit(["DROP"], -1);
          this.emit(["VOID"], 1);
          return true;
        }
      }
      if (k.type === "bracket") {
        const inner = k.inner;
        const at = intOf(inner);
        if (at !== undefined) {
          this.expr(tree.left);
          this.emit(["LIT", at], 1);
          this.emit(["GETONE"], -1);
          return true;
        }
        if (inner.type === "infix" && inner.op === "~") {
          // [i ~ j] : a slice key with computed bounds;
          // a bound that is not an Int names no place
          // (SLICE answers !_ for a non-number bound).
          this.expr(tree.left);
          this.expr(inner.left);
          this.expr(inner.right);
          this.emit(["SLICE"], -2);
          return true;
        }
        if (inner.type === "pointfree" && inner.op === "~" &&
            inner.args.length === 1) {
          // [i ~] : the slice from i to the end.
          this.expr(tree.left);
          this.expr(inner.args[0] as Tree);
          this.emit(["VOID"], 1);
          this.emit(["SLICE"], -2);
          return true;
        }
        if (inner.type === "name" && this.locals.includes(inner.text)) {
          // [i] with i a bound local: the computed
          // one-position vessel (R79). A bare name that
          // is not a local keeps the field reading below.
          this.expr(tree.left);
          this.expr(inner);
          this.emit(["GETONE"], -1);
          return true;
        }
        if (inner.type === "marked") return keyForm(inner);
      }
      return false;
    };
    if (keyForm(key)) return;
    this.expr(tree.left); this.expr(key);
    this.emit(["GET"], -1);
  }

  block(body: BlockBody): void {
    const rows = body.rows;
    if (!rows.some((r) => r.type === "branch")) {
      const stops: number[] = [];
      rows.forEach((row, i) => {
        if (row.type !== "row") return;
        this.expr(row.tree);
        if (i < rows.length - 1) {
          this.emit(["SITE"], 0);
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
    const base = this.height;
    for (const row of rows) {
      if (row.type === "row") { this.expr(row.tree); break; }
      this.expr(row.cond);
      this.emit(["SITE"], 0);
      this.emit(["PRESENT"], 0);
      const jz = this.emit(["JZ", -1], -1);
      if (row.value.type === "block") this.block(row.value);
      else this.expr(row.value);
      // The taken arm answers as it stands, !_ included:
      // jump straight to the block's end, never to the
      // next branch (branch-void-no-fallthrough). Only
      // the condition's own !_ (the JZ above) moves on,
      // and it lands here at the base height — the arm's
      // answer cell leaves by the jump, so the next
      // row's PICKs read from base again.
      endJumps.push(this.emit(["JMP", -1], 0));
      this.patch(jz, this.here());
      this.height = base;
    }
    if (rows[rows.length - 1]?.type === "branch") this.emit(["VOID"], 1);
    for (const j of endJumps) this.patch(j, this.here());
    this.height = base + 1;
  }
}

// ----------------------------------------------------------------
// Pre-evaluation (2026-12-24, designer's ruling: an answer
// the interpreter produces beforehand may be used). When
// `main` is a value definition whose reachable definitions
// are pure -- no # write, no @ force/read, no $ delay, no
// address literal, no unknown name -- the interpreter runs
// exactly those rows at compile time and, if it answers
// within its work budget with a value the word stream can
// carry as literals, main's words become that answer. The
// runtime binary then does no such computation, the same
// shape as C folding a literal sum to a constant; compile
// time pays instead, and the bench record names it.
// Anything else declines by name in preevalOpen and the
// emitted runtime stream stands: IO is never erased, an
// address/function/range answer is never baked, and a
// resource-limit void is not an answer.
//
// Partial form (2026-12-24, designer's ruling: a value
// decided beforehand is computed to completion at compile
// time; the target is what has no input operation in its
// reach). When main as a whole does not fold -- it reads
// input, writes output, or mixes the two with known
// parts -- the known subexpressions inside the residual
// program still fold at their emission sites (tryPartial
// above): say (fib 28) emits say over the literal 317811,
// and a known part beside an ask-derived seat folds while
// the ask seat stands. The same Sign code runs at compile
// time where its seats are decided and at runtime where
// they are not; no compile-time sublanguage is added.
const PREEVAL_WORD_CAP = 10000;

function scanImpure(tree: Tree | BlockBody, top: boolean): string | undefined {
  if (tree.type === "block") {
    for (const row of tree.rows) {
      const hit = row.type === "row"
        ? scanImpure(row.tree, false)
        : scanImpure(row.cond, false) ?? scanImpure(row.value, false);
      if (hit) return hit;
    }
    return undefined;
  }
  switch (tree.type) {
    case "marked": {
      // A definition's own # marks are the export face,
      // not a write; every other #/@/$ is a boundary act.
      const marks = top ? tree.marks.filter((m) => m !== "#") : tree.marks;
      const bad = marks.find((m) => m === "#" || m === "@" || m === "$");
      if (bad) return `${bad} mark (IO/address boundary)`;
      return scanImpure(tree.core, false);
    }
    case "literal":
      return /^-?[0-9]+x[0-9A-Fa-f]+$/u.test(tree.text.trim())
        ? `address literal ${tree.text.trim()}` : undefined;
    case "name": case "void": case "unit": return undefined;
    case "bracket": return scanImpure(tree.inner, false);
    case "lambda": {
      for (const row of tree.rows ?? []) {
        if (row.type === "name" && row.default) {
          const hit = scanImpure(row.default, false);
          if (hit) return hit;
        }
      }
      return scanImpure(tree.body, false);
    }
    case "pointfree":
      for (const a of tree.args) {
        const hit = scanImpure(a, false);
        if (hit) return hit;
      }
      return undefined;
    case "compose":
      for (const s of tree.stages) {
        const hit = scanImpure(s, false);
        if (hit) return hit;
      }
      return undefined;
    case "apply":
      return scanImpure(tree.fn, false) ?? scanImpure(tree.arg, false);
    case "construct": case "product":
      for (const item of tree.items) {
        const hit = scanImpure(item, false);
        if (hit) return hit;
      }
      return undefined;
    case "struct": {
      // The rewriting join writes a binding back: a
      // boundary act pre-evaluation must not fold away.
      if (tree.mutate === true) {
        return tree.spreadFirst === true
          ? "struct-join-order-seat spread-first overwrite join (write-back boundary)"
          : "struct-join-both-spread rewriting join (write-back boundary)";
      }
      for (const f of tree.fields) {
        const hit = scanImpure(f.value, false);
        if (hit) return hit;
      }
      if (tree.spread !== undefined) return scanImpure(tree.spread, false);
      return undefined;
    }
    case "infix":
      return scanImpure(tree.left, false) ?? scanImpure(tree.right, false);
  }
}

/** The interpreter answer as literal words, or the named
 *  reason the word stream cannot carry it. Only the main
 *  boundary answer is baked, so a sequence's vessel flag
 *  (a spreading reading, spent by the time the answer
 *  stands) does not need a word of its own. */
function answerWords(
  value: EvalValue,
  internField: (name: string) => number,
  budget: { left: number },
): Word[] | string {
  if (--budget.left < 0) return `answer past ${PREEVAL_WORD_CAP} literal words`;
  switch (value.type) {
    case "int": case "uint": {
      const n = value.value;
      if (n > BigInt(Number.MAX_SAFE_INTEGER) ||
          n < BigInt(Number.MIN_SAFE_INTEGER)) {
        return `integer ${n} past SNIR safe range`;
      }
      return [["LIT", Number(n)]];
    }
    case "float":
      return Number.isFinite(value.value)
        ? [["FLIT", value.value]] : `float ${value.value} not finite`;
    case "char": return [["CLIT", value.code]];
    case "str": {
      const chars = [...value.text];
      budget.left -= chars.length;
      if (budget.left < 0) return `answer past ${PREEVAL_WORD_CAP} literal words`;
      return [
        ...chars.map((c): Word => ["CLIT", c.codePointAt(0) as number]),
        ["STRMAKE", chars.length],
      ];
    }
    case "void":
      return value.carried ? "carried !_ (address layer)" : [["VOID"]];
    case "seq": {
      const words: Word[] = [];
      for (const item of value.items) {
        const part = answerWords(item, internField, budget);
        if (typeof part === "string") return part;
        words.push(...part);
      }
      words.push(["LIST", value.items.length]);
      return words;
    }
    case "struct": {
      if (value.fields.length === 0) return "empty structure";
      const words: Word[] = [];
      for (const [name, field] of value.fields) {
        // An absent seat bakes as VOID in its seat
        // (struct-field-void-seat): STRUCT keeps it.
        const part = field.type === "void"
          ? [["VOID"]] as Word[]
          : answerWords(field, internField, budget);
        if (typeof part === "string") return part;
        words.push(["LIT", internField(name)], ...part);
      }
      words.push(["STRUCT", value.fields.length]);
      return words;
    }
    default:
      return `${value.type} answer is not baked`;
  }
}

/** Evaluate one known subexpression beforehand. The
 *  candidate stands as a structure field so its answer is
 *  read as it is -- a field is not an evaluation site, so
 *  a function answer stays a function and declines by
 *  name instead of being reported as !_ the way a value
 *  definition's leftover function is. Only answers the
 *  residual stream carries without changing the seat
 *  reading are baked: scalar and string answers.
 *  A sequence / structure answer declines in this slice
 *  (its vessel / field reading stands in the residual
 *  stream; the parts inside it still fold on descent),
 *  a void answer declines too (absence stands in the
 *  residual stream, so a cap-shaped !_ is never baked
 *  over the runtime reading), and a function / range /
 *  place / address answer is never baked, the same line
 *  as the whole-main form. A resource-limit void is not
 *  an answer. */
function evaluatePartial(
  tree: Tree,
  reachable: ReadonlySet<string>,
  partial: PartialCtx,
  internField: (name: string) => number,
): { words: Word[]; answer: string } | { open: string } {
  const id = partial.counter++;
  let field = `preeval$partial${id}`;
  while (partial.defs.has(field)) field += "$";
  let name = field;
  while (partial.defs.has(name)) name += "$";
  const line = -(id + 1);
  const slice: ReadRow[] = partial.rows.filter(
    (r): r is DefineRow =>
      r.type === "define" && reachable.has(r.name) &&
      partial.defs.get(r.name) === r);
  slice.push({
    type: "define",
    line,
    text: `${name} : [${field} : <partial>]`,
    name,
    tree: { type: "struct", fields: [{ name: field, value: tree }] },
    kind: "A",
  });
  let result;
  try {
    result = evaluateRows(slice, partial.limits);
  } catch (error) {
    return { open: `interpreter: ${error instanceof Error ? error.message : String(error)}` };
  }
  const resource = result.notices.find((n) =>
    n.reason === "resource-work" || n.reason === "resource-depth" ||
    n.reason === "name-cycle");
  if (resource) {
    return { open: `interpreter ${resource.reason} (no beforehand answer)` };
  }
  const row = result.values.find((v) => v.line === line);
  if (!row || row.value === undefined) {
    return { open: `interpreter not-yet: ${row?.notYet ?? "no answer"}` };
  }
  // The candidate stands as a structure field so its
  // answer is read as it is; an absent field seat reads
  // back as void here and declines baking below.
  let value: EvalValue = row.value;
  if (value.type === "struct") {
    const held = value.fields.find(([fieldName]) => fieldName === field);
    value = held === undefined ? { type: "void" } : held[1];
  }
  if (value.type === "seq" || value.type === "struct") {
    return {
      open: `${value.type} answer is not baked in partial form ` +
        `(vessel/field reading stands in the residual stream)`,
    };
  }
  if (value.type === "void") {
    return {
      open: "void answer is not baked in partial form " +
        "(absence stands in the residual stream)",
    };
  }
  const words = answerWords(value, internField, { left: PREEVAL_WORD_CAP });
  if (typeof words === "string") return { open: words };
  return { words, answer: printValue(value) };
}

/** Definitions reachable from main by free names -- the
 *  residual program partial pre-evaluation may fold
 *  inside. A definition only a test check reaches is not
 *  folded, so a compiled proposition still measures the
 *  compiled stream. */
function reachableFromMain(
  defs: ReadonlyMap<string, DefineRow>,
): Set<string> {
  const reachable = new Set<string>();
  if (!defs.has("main")) return reachable;
  const queue = ["main"];
  while (queue.length > 0) {
    const name = queue.shift() as string;
    if (reachable.has(name)) continue;
    reachable.add(name);
    const free = new Set<string>();
    freeNames((defs.get(name) as DefineRow).tree, new Set(), free);
    for (const next of free) {
      if (defs.has(next) && !reachable.has(next)) queue.push(next);
    }
  }
  return reachable;
}

function preevaluateMain(
  rows: readonly ReadRow[],
  internField: (name: string) => number,
  limits: { workLimit?: number; nestLimit?: number },
): { words: Word[]; answer: string } | { open: string } {
  const defs = new Map<string, Extract<ReadRow, { type: "define" }>>();
  for (const row of rows) {
    if (row.type === "define" && !defs.has(row.name)) defs.set(row.name, row);
  }
  const main = defs.get("main");
  if (!main) return { open: "no main definition" };
  let mainTree = main.tree;
  while (mainTree.type === "marked" &&
         mainTree.marks.every((m) => m === "#")) {
    mainTree = mainTree.core;
  }
  if (mainTree.type === "lambda") {
    return { open: "main is a function, not a value answer" };
  }
  // Reachable definitions only: an unrelated definition's
  // cost or boundary acts are not main's.
  const reachable = new Set<string>(["main"]);
  const queue = ["main"];
  while (queue.length > 0) {
    const row = defs.get(queue.shift() as string) as
      Extract<ReadRow, { type: "define" }>;
    const free = new Set<string>();
    freeNames(row.tree, new Set(), free);
    for (const name of free) {
      if (!defs.has(name)) {
        return { open: `unknown name ${name} (no beforehand answer)` };
      }
      if (!reachable.has(name)) { reachable.add(name); queue.push(name); }
    }
  }
  for (const name of reachable) {
    const row = defs.get(name) as Extract<ReadRow, { type: "define" }>;
    const impure = scanImpure(row.tree, true);
    if (impure) return { open: `${name}: ${impure}` };
  }
  const slice = rows.filter(
    (r): r is Extract<ReadRow, { type: "define" }> =>
      r.type === "define" && reachable.has(r.name) &&
      defs.get(r.name) === r);
  let result;
  try {
    result = evaluateRows(slice, limits);
  } catch (error) {
    return { open: `interpreter: ${error instanceof Error ? error.message : String(error)}` };
  }
  const resource = result.notices.find((n) =>
    n.reason === "resource-work" || n.reason === "resource-depth" ||
    n.reason === "name-cycle");
  if (resource) {
    return { open: `interpreter ${resource.reason} at line ${resource.line} (no beforehand answer)` };
  }
  const line = result.values.find((v) => v.line === main.line);
  if (!line || line.value === undefined) {
    return { open: `interpreter not-yet: ${line?.notYet ?? "no answer"}` };
  }
  const words = answerWords(line.value, internField, { left: PREEVAL_WORD_CAP });
  if (typeof words === "string") return { open: words };
  return { words: [...words, ["RET"]], answer: printValue(line.value) };
}

/** Definition names one word stream references. Only three
 *  of the 58 SNIR words carry a definition name: CALL
 *  <name>, CLOSURE <name>:<nCaptures> (a `$`-lifted named
 *  function rides here too; ADDR itself is nameless), and
 *  CHECKFN <identity>:<void>. APPLY / FORCE / EMIT and kin
 *  are nameless: a dynamic dispatch target's origin is
 *  always a CLOSURE word, so the word-stream closure
 *  catches every dynamic path. Premise, named
 *  dead-def-dynamic-name: no word looks a definition up
 *  by name at runtime (dynname/dynpos are structure-field
 *  keys, not the definition table); a future eval-by-name
 *  word breaks this closure and must revisit it. */
function wordDefRefs(words: readonly Word[], into: string[]): void {
  for (const [op, arg] of words) {
    if (typeof arg !== "string") continue;
    if (op === "CALL") {
      into.push(arg);
    } else if (op === "CLOSURE") {
      const cut = arg.lastIndexOf(":");
      if (cut > 0) into.push(arg.slice(0, cut));
    } else if (op === "CHECKFN") {
      const [idName, voidName] = arg.split(":");
      if (idName) into.push(idName);
      if (voidName) into.push(voidName);
    }
  }
}

/** snir-dead-def-elim (2026-12-27): drop every definition
 *  unreachable from the entry stream plus the caller's
 *  extra roots, over the post-pre-evaluation word streams
 *  -- so a reference the beforehand answer cut (main
 *  folded to a literal, the fib body left behind) dies
 *  with the cut, which a tree-level closure cannot see.
 *  This is the code-generation side of the principle that
 *  an unused definition is marked !_ by the semantics
 *  itself and discarded when code is generated.
 *
 *  Seat effect is invariant: the closure only reads.
 *  Living streams are not rewritten by one word, CALL
 *  keeps its pin by name, and no numeric code id is baked
 *  into SNIR (the direct stage renumbers fn_table by
 *  surviving definition order). Field ids are not
 *  renumbered either; they are not definition references.
 *
 *  Firing condition: a main definition stands, or the
 *  caller names roots explicitly. With neither, nothing
 *  is removed (dead-def-no-main: a library-shaped caller
 *  keeps every definition until it names its roots).
 *  A root that names no definition is a named open entry,
 *  never a silent no-op. Open entries belonging to a
 *  removed definition leave with it
 *  (dead-def-open-ledger); the removed names themselves
 *  are returned so the firing is observable, never
 *  silent. The emission of a dead definition is not
 *  saved by this pass (dead-def-emit-cost). */
function eliminateDeadDefs(
  ctx: Ctx,
  entryWords: readonly Word[],
  roots: readonly string[] | undefined,
): string[] {
  const extraRoots = roots ?? [];
  if (!ctx.defs.has("main") && extraRoots.length === 0) return [];
  const live = new Set<string>();
  const queue: string[] = [];
  const seed = (name: string): void => {
    if (ctx.defs.has(name) && !live.has(name)) {
      live.add(name);
      queue.push(name);
    }
  };
  const entryRefs: string[] = [];
  wordDefRefs(entryWords, entryRefs);
  entryRefs.forEach(seed);
  const unknownRoots: string[] = [];
  for (const root of extraRoots) {
    if (!ctx.defs.has(root)) unknownRoots.push(root);
    else seed(root);
  }
  while (queue.length > 0) {
    const name = queue.shift() as string;
    const refs: string[] = [];
    wordDefRefs(ctx.defs.get(name) as Word[], refs);
    refs.forEach(seed);
  }
  const removed: string[] = [];
  for (const name of [...ctx.defs.keys()]) {
    if (live.has(name)) continue;
    removed.push(name);
    ctx.defs.delete(name);
    ctx.fns.delete(name);
    ctx.arities.delete(name);
  }
  if (removed.length > 0) {
    // Open entries are named `<definition>: <shape>`; an
    // entry whose definition was removed describes code
    // that no longer stands, so it leaves with the body.
    // Entries with no definition prefix (a bare line, no
    // main) stand.
    const dead = new Set(removed);
    ctx.open = ctx.open.filter((o) => {
      const cut = o.indexOf(": ");
      return cut <= 0 || !dead.has(o.slice(0, cut));
    });
  }
  for (const root of unknownRoots) {
    ctx.open.push(
      `snir-dead-def-elim: root ${root} names no definition ` +
      `(dead-def-root-unknown)`);
  }
  return removed;
}

/** Emit a whole .sn source to a SNIR program. `main` (a value
 *  definition or 0-mouth function) is called, EMITted, and
 *  the process exits 0; without main the stream just halts. */
export function emitSnir(
  source: string,
  pinned: Set<string> = new Set(),
  options?: {
    imports?: ImportSources;
    /** Pre-evaluate with the interpreter and carry the
     *  beforehand answers as literals: main as a whole
     *  when it is pure, otherwise the known subexpressions
     *  of the residual program (default on; emitter tests
     *  turn it off to keep measuring the runtime word
     *  stream itself). The limits are the interpreter's
     *  work/depth budget per beforehand computation. */
    preevaluate?: boolean | { workLimit?: number; nestLimit?: number };
    /** Extra survival roots for snir-dead-def-elim, beyond
     *  the entry stream's CALL main: definitions a caller
     *  reaches by replacing prog.words after emission
     *  (stcompiled's stCheck definitions) must be named
     *  here, or the closure would remove them and the
     *  caller's stream would call into absence. Naming
     *  roots also fires the pass when no main stands. */
    roots?: readonly string[];
  },
): SnirEmitResult {
  // External libraries (lib/io.sn and kin) cross by the
  // @~ spread only; the host hands their sources in by
  // name, as evaluate/compile already take them.
  const read = readProgram(source, undefined, options);
  const ctx: Ctx = {
    open: [],
    arities: new Map(),
    defTrees: new Map(),
    fieldIds: new Map(),
    defs: new Map(),
    fns: new Map(),
    queue: [],
    counter: 0,
    pinned,
  };
  for (const row of read.rows) {
    if (row.type !== "define" || ctx.defTrees.has(row.name)) continue;
    ctx.defTrees.set(row.name, row.tree);
    ctx.arities.set(row.name,
      row.tree.type === "lambda" ? lambdaArity(row.tree) : 0);
  }
  // Whole-main pre-evaluation first: when main's answer
  // is decided beforehand, the residual program is that
  // literal and no partial computation is spent. When it
  // declines -- input, output, a boundary answer, the
  // budget -- partial pre-evaluation folds the known
  // subexpressions of the residual program at their
  // emission sites instead.
  const preevaluated: { name: string; answer: string }[] = [];
  const preevalOpen: string[] = [];
  let foldedMain:
    { words: Word[]; answer: string } | { open: string } | undefined;
  if (options?.preevaluate !== false && ctx.defTrees.has("main")) {
    const limits = typeof options?.preevaluate === "object"
      ? options.preevaluate : {};
    foldedMain = preevaluateMain(read.rows, (name) => {
      let id = ctx.fieldIds.get(name);
      if (id === undefined) {
        id = ctx.fieldIds.size;
        ctx.fieldIds.set(name, id);
      }
      return id;
    }, limits);
    if ("open" in foldedMain) {
      const defs = new Map<string, DefineRow>();
      for (const row of read.rows) {
        if (row.type === "define" && !defs.has(row.name)) {
          defs.set(row.name, row);
        }
      }
      ctx.partial = {
        rows: read.rows,
        defs,
        reachableFromMain: reachableFromMain(defs),
        limits,
        cache: new Map(),
        evaluated: [],
        evaluatedSeen: new Set(),
        open: [],
        openSeen: new Set(),
        counter: 0,
      };
    }
  }
  const seen = new Set<string>();
  for (const row of read.rows) {
    if (row.type !== "define") {
      ctx.open.push(`line ${row.line}: bare line outside SNIR subset`);
      continue;
    }
    if (seen.has(row.name)) continue; // first definition wins
    seen.add(row.name);
    const em = new Emitter(ctx, row.name);
    let tree = row.tree;
    while (tree.type === "marked" &&
           tree.marks.every((m) => m === "#")) {
      tree = tree.core; // export mark: the value is the core's
    }
    if (tree.type === "lambda") {
      em.lambdaFrame(tree, []);
      ctx.fns.set(row.name, lambdaInfo(tree, 0));
    } else {
      em.expr(tree, row.name === "main");
      if (em.locals.length > 0) {
        em.emit(["SLIDE", em.locals.length], -em.locals.length);
      }
      em.emit(["RET"], 0);
      ctx.fns.set(row.name, { arity: 0, captures: 0, kind: "plain" });
    }
    ctx.defs.set(row.name, em.words);
    // Synthetic definitions queued while emitting this one
    // (lifted lambdas, point-free/compose forms) may queue
    // more; drain until stable.
    while (ctx.queue.length > 0) {
      const next = ctx.queue.shift() as
        { name: string; make: () => { words: Word[]; info: FnInfo } };
      if (ctx.defs.has(next.name)) continue;
      const made = next.make();
      ctx.defs.set(next.name, made.words);
      ctx.fns.set(next.name, made.info);
    }
  }
  if (foldedMain !== undefined) {
    if ("words" in foldedMain) {
      ctx.defs.set("main", foldedMain.words);
      ctx.fns.set("main", { arity: 0, captures: 0, kind: "plain" });
      // Main's own unsupported-shape entries are cured by
      // the beforehand answer; other definitions' stand.
      ctx.open = ctx.open.filter((o) => !o.startsWith("main:"));
      preevaluated.push({ name: "main", answer: foldedMain.answer });
    } else {
      preevalOpen.push(`main: ${foldedMain.open}`);
      if (ctx.partial !== undefined) {
        preevaluated.push(...ctx.partial.evaluated);
        preevalOpen.push(...ctx.partial.open);
      }
    }
  }
  const words: Word[] = [];
  if (ctx.defs.has("main")) {
    words.push(["CALL", "main"], ["EMIT"], ["DROP"], ["LIT", 0], ["HALT"]);
  } else {
    ctx.open.push("no main definition: stream halts with 0");
    words.push(["LIT", 0], ["HALT"]);
  }
  // snir-dead-def-elim, last: the closure reads the
  // post-pre-evaluation streams, so a body the beforehand
  // answer orphaned is removed with the reference that
  // was cut. Partial pre-evaluation declines belonging to
  // a removed definition leave with it, on the same
  // dead-def-open-ledger reading as ctx.open.
  const deadDefElim = eliminateDeadDefs(ctx, words, options?.roots);
  const livePreevalOpen = deadDefElim.length === 0
    ? preevalOpen
    : preevalOpen.filter((o) => {
        const cut = o.indexOf(": ");
        return cut <= 0 || !deadDefElim.includes(o.slice(0, cut));
      });
  return {
    prog: {
      words, defs: ctx.defs, fns: ctx.fns,
      fieldNames: new Map(
        [...ctx.fieldIds].map(([name, id]) => [id, name])),
    },
    open: ctx.open,
    arities: ctx.arities,
    deadDefElim,
    preevaluated,
    preevalOpen: livePreevalOpen,
  };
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
function splitTopSpaces(body: string): string[] {
  const parts: string[] = [];
  let depth = 0; let start = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "[" || c === "{" || c === "<") depth++;
    else if (c === "]" || c === "}" || (c === ">" && body[i + 1] !== "=")) depth--;
    else if (c === " " && depth === 0) {
      parts.push(body.slice(start, i)); start = i + 1;
    }
  }
  if (body.length > 0) parts.push(body.slice(start));
  return parts;
}
function seatOf(text: string): SeatX {
  const t = text.trim();
  if (t === "Int" || t === "Float" || t === "Char" || t === "Str" ||
      t === "Struct" || t === "Range" || t === "Place") return t;
  // Char sequence claim in pin vocabulary
  // (list-string-entry): a pin library stating
  // CharSeq asserts the traversing entry both kinds
  // share, length bound read below with the vessel
  // bounds. Observed pins state Str or the char
  // vessel today; the vocabulary reads the claim
  // where it is stated.
  if (t === "CharSeq") return "CharSeq";
  // UInt pin seat (uint-pin-seat): a UInt is the
  // control integer, a bit-word born of 0r/0b whose
  // sign is the reader's decision. SNIR already
  // carries its literal as an Int cell at its
  // magnitude (past the safe range it declines by
  // name at emission, never rounding), and the
  // compiled arithmetic on that cell is the wrapping
  // i64 payload operation, bit-equal to the ring for
  // +,-,* and negation. The pin seat therefore reads
  // at the Int magnitude seat, recursively: a UInt
  // factor, element or maybe side stands where an
  // Int factor stands. What this reading does not
  // claim stays named in the pin ledger
  // (uint-pin-seat-ring, in snirPinsFromSt): the
  // unsigned order/div/mod/shift reading at a
  // payload past 2^63, the birth-sensitive == and
  // printing, and the wrap magnitude past the word
  // are the ring reading, not the magnitude seat.
  // Measured on the bundles, the UInt positions are
  // wLo/wHi's word accumulation, whose candidates
  // stand Int and whose % 2^32 answer is the same
  // under either reading; a UInt seat vocabulary of
  // its own would join those Int candidates to Cell
  // and close nothing.
  if (t === "UInt") return "Int";
  // Unobserved pin seat (unobserved-pin-seat): a
  // bare ? is a proposition argument whose birth
  // observation did not state (a name, a call, a
  // construct with a non-literal item). It claims
  // nothing, so it reads as Bottom, the no-claim
  // seat entry inference already starts from: the
  // candidate join fills the mouth where the sites
  // determine it, and a Cell candidate or a kind
  // conflict lands on Cell under the entry
  // inference names, never a guessed seat. A ?
  // nested in a claim (a factor, an element, a
  // maybe side) is not a bare mouth and declines
  // the whole claim to the Cell mouth below, as
  // before.
  if (t === "?") return "Bottom";
  // Name seat claim in pin vocabulary (name-as-seat-
  // claim / struct-key-param): a pin library stating
  // `Struct{ok:Int}` asserts the tag field seat the
  // plain Struct pin drops at the entry join
  // (name-seat-claim-pin), and `Struct{x:Int;y:Int}`
  // asserts the ordered key claim, pair order and
  // all. Observed pins state plain Struct today; the
  // vocabulary reads the claim where it is stated.
  if (/^(Maybe)?Struct\{[^}]*\}$/u.test(t)) {
    // A UInt field reads at its Int magnitude seat
    // and a ? field declines the claim whole
    // (uint-pin-seat / unobserved-pin-seat above);
    // every other field seat stands as written.
    if (!/\bUInt\b|\?/u.test(t)) return t as SeatX;
    const maybe = t.startsWith("MaybeStruct{");
    const body = t.slice(maybe ? 12 : 7, -1);
    const ordered = body.includes(";");
    const fields: string[] = [];
    for (const part of body.split(/[,;]/u)) {
      if (part === "") continue;
      const cut = part.indexOf(":");
      if (cut <= 0) return "Cell";
      const seat = seatOf(part.slice(cut + 1));
      if (seat === "Cell" || seat === "Bottom") {
        return "Cell";
      }
      fields.push(`${part.slice(0, cut)}:${seat}`);
    }
    const sep = ordered ? ";" : ",";
    const tail = ordered && fields.length <= 1 ? ";" : "";
    return `${maybe ? "MaybeStruct" : "Struct"}{${fields.join(sep)}${tail}}` as SeatX;
  }
  if (t === "Addr") return "Place"; // pin seat name for a place
  if (t === "Void" || t === "!_") return "Void";
  // The empty vessel birth `[]` is the exact-0 vessel
  // seat NIL already carries (product-claim-vocab):
  // its element claim is vacuous, head/fold/project
  // answer the known !_.
  if (t === "[]") return "[Int ~Int]@=0";
  if (/^\[Int ~Int\]$/u.test(t)) return "[Int ~Int]";
  if (/^\[Float ~Float\]$/u.test(t)) return "[Float ~Float]";
  if (/^\[Char ~Char\]$/u.test(t)) return "[Char ~Char]";
  if (/^\[\[Int ~Int\] ~\[Int ~Int\]\]$/u.test(t) || t === "[[Int]]") return "[[Int]]";
  // A maybe claim stated in a pin library reads as
  // the maybe seat of its present claim.
  if (t.startsWith("Maybe<") && t.endsWith(">")) {
    const inner = seatOf(t.slice(6, -1));
    // A scalar maybe side reads at its own maybe seat
    // (float-seat: Maybe<Float> is MaybeFloat, the
    // seat the arithmetic reads by tag; the
    // Maybe<...> spelling is the vessel/claim form).
    const scalarMaybe: Record<string, SeatX> = {
      Int: "MaybeInt", Float: "MaybeFloat",
      Char: "MaybeChar", Str: "MaybeStr",
      Struct: "MaybeStruct", Range: "MaybeRange",
      Place: "MaybePlace",
    };
    return inner === "Cell" || inner === "Bottom" ? "Cell"
      : scalarMaybe[inner] ?? `Maybe<${inner}>` as SeatX;
  }
  // Length seat in pin vocabulary (snir-pin-length-seat,
  // 区切り4d): the observed pin carries the literal's
  // counted length as a lower bound (`[Int ~Int]@>=2`,
  // `Str@>=2`), the same spelling the internal length
  // seat uses, so the pin assert itself carries the
  // length present into the entry/out seat and the
  // pattern projection / fold downstream drops its
  // present check. An exact bound (`@=n`) reads too --
  // the vocabulary is one -- though observation only
  // ever asserts the lower bound. A sequence claim's
  // outer bound reads the same way
  // (product-claim-vocab); a product claim is exact
  // arity and carries no bound, so a bound stated on
  // one declines to the Cell mouth below.
  const ann = /^(.*)@(>=|=)(\d+)$/u.exec(t);
  if (ann !== null) {
    const base = seatOf(ann[1] as string);
    const seqParts = base.startsWith("[") &&
        base.endsWith("]")
      ? splitTopSpaces(base.slice(1, -1)) : [];
    const vessel = base === "[Int ~Int]" || base === "[Float ~Float]" ||
      base === "[Char ~Char]" || base === "[[Int]]" || base === "Str" ||
      base === "CharSeq" ||
      (seqParts.length === 2 &&
        seqParts[1] === `~${seqParts[0]}`);
    if (vessel) {
      const n = Number(ann[3]);
      if (ann[2] === ">=" && n === 0) return base;
      // The pin lower bound cap (pin-length-bound-cap
      // widening, 2026-12-28): a plain vessel base /
      // Str bound reads at cap 3, so a pattern mouth
      // at position 2 projects present; a sequence
      // claim's outer bound stays at cap 2
      // (pin-length-claim-bound-cap, named open --
      // measured on the selfhost bundles, a claim
      // bound at 3 flips a cons entry to Cell
      // downstream in the main bundle, typed -4 /
      // open +19 there, while the plain bound at 3
      // is bundle-neutral outside one named widening
      // in the interp bundle). A wider bound carried
      // in a pin library reads at the cap until its
      // own numbers widen it. An exact bound stands
      // as written -- a different claim, never made
      // by observation.
      const plain = base === "[Int ~Int]" ||
        base === "[Float ~Float]" ||
        base === "[Char ~Char]" || base === "[[Int]]" ||
        base === "Str" || base === "CharSeq";
      const bound = ann[2] === ">="
        ? Math.min(n, plain ? 3 : 2) : n;
      return `${base}@${ann[2]}${bound}` as SeatX;
    }
  }
  // Product / nested-vessel claim in pin vocabulary
  // (product-claim-vocab): the observed pin states
  // the factor seats of a comma product
  // (`[[Int ~Int]@>=2 Int]`, `[Int Int]`) and the
  // element seat of a nested vessel
  // (`[[Int ~Int]@>=2 ~[Int ~Int]@>=2]`, its inner
  // bound kept where [[Int]] dropped it) in the
  // literal's birth spelling; the seat vocabulary
  // now reads the same spelling, recursively. A
  // UInt factor/element reads at its Int magnitude
  // seat (uint-pin-seat above); a factor/element
  // outside the vocabulary (a nested ?, a place)
  // declines the whole claim to the Cell mouth,
  // named by the caller -- observation stated a
  // shape the claim cannot carry, never a guessed
  // factor row.
  if (t.startsWith("[") && t.endsWith("]")) {
    const parts = splitTopSpaces(t.slice(1, -1));
    const claimable = (s: SeatX): boolean =>
      s !== "Cell" && s !== "Void" && s !== "Place" &&
      s !== "Bottom" && !s.startsWith("Maybe");
    if (parts.length === 2 &&
        parts[1] === `~${parts[0]}`) {
      const elem = seatOf(parts[0] as string);
      if (!claimable(elem)) return "Cell";
      if (elem === "[Int ~Int]") return "[[Int]]";
      return `[${elem} ~${elem}]` as SeatX;
    }
    // Cons claim in pin vocabulary (cons-claim):
    // `[A ~B]`, a head factor seat beside a tail
    // vessel claim -- the length-1 collapse union.
    // The tail must state a vessel reading; a scalar
    // tail is the sequence spelling or outside the
    // vocabulary, and declines to the Cell mouth.
    if (parts.length === 2 &&
        (parts[1] as string).startsWith("~")) {
      const head = seatOf(parts[0] as string);
      const tail = seatOf((parts[1] as string).slice(1));
      const tailVessel = tail.startsWith("[") ||
        tail === "Str" || tail.startsWith("CharSeq");
      if (!claimable(head) || !claimable(tail) ||
          !tailVessel) return "Cell";
      return `[${head} ~${tail}]` as SeatX;
    }
    if (parts.length >= 1 &&
        !parts.some((p) => p.startsWith("~"))) {
      const factors = parts.map(seatOf);
      if (!factors.every(claimable)) return "Cell";
      return `[${factors.join(" ")}]` as SeatX;
    }
  }
  // A seat shape outside the typed vocabulary (other
  // scalar birth, an unpinned ?) still asserts its
  // arity as a Cell mouth: carried dynamic, named by
  // the caller, never silently typed.
  return "Cell";
}

export function snirPinsFromSt(pins: readonly StPin[]): {
  pins: Map<string, Pin>;
  open: string[];
  uintPinSeat: string[];
  unobservedPinSeat: string[];
} {
  const out = new Map<string, Pin>();
  const open: string[] = [];
  const uintPinSeat: string[] = [];
  const unobservedPinSeat: string[] = [];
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
    const inSeats = parts.slice(0, -1).map(seatOf);
    const outSeat = seatOf(parts[parts.length - 1] as string);
    if (inSeats.includes("Cell") || outSeat === "Cell") {
      open.push(`${pin.name}: seat ${pin.seat} carried as Cell mouth (outside typed vocabulary)`);
    }
    // Firing records (uint-pin-seat /
    // unobserved-pin-seat): the positions observation
    // stated as UInt read at the Int magnitude seat,
    // and the bare ? positions claim nothing and
    // ride as Bottom for the candidate join. The
    // ring reading the magnitude seat does not claim
    // stands named in open, one entry per definition:
    // unsigned order/div/mod/shift past 2^63, the
    // birth-sensitive == and printing, and the wrap
    // magnitude are where the interpreter's UInt and
    // the compiled Int cell part, and no typed seat
    // here closes them.
    if (/\bUInt\b/u.test(pin.seat)) {
      uintPinSeat.push(
        `${pin.name}: ${pin.seat} read at Int magnitude seat`);
      open.push(
        `${pin.name}: uint-pin-seat-ring, seat ${pin.seat} ` +
        `read at the Int magnitude seat; the ring reading ` +
        `(unsigned order/div/mod/shift past 2^63, ` +
        `birth-sensitive == and printing, wrap magnitude) ` +
        `stays open`);
    }
    if (parts.includes("?")) {
      unobservedPinSeat.push(
        `${pin.name}: ${pin.seat} unobserved position ` +
        `claims nothing, candidate join fills the mouth`);
    }
    out.set(pin.name, { in: inSeats as SeatX[], out: [outSeat] });
  }
  return { pins: out, open, uintPinSeat, unobservedPinSeat };
}
