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
 *   - `$` lifts a function onto the heap as a value: its
 *     type is the cell that holds it, Cell(W) — and a
 *     function's W is the union of its lift sites'
 *     shapes (below); a product of values is A, and a
 *     product with function edges keeps the edges' types
 *     as a product.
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
 *
 * Where an operation determines the type outright, the
 * signature says so concretely: a literal's type is its
 * kind (Int, Float, Char, Str, Addr), arithmetic and bit
 * operations follow the value stage's own determination
 * (a float makes a float, a char shifted by `+` stays a
 * char, address arithmetic stays an address, an address
 * divided by an address is an Int), the range family
 * reads both sides by code and answers a Range — of Int
 * terms, or of Char terms when its start is a Char — and
 * a get carries the elements' or fields' concrete types. A
 * parameter is pinned only by a determining use — as an
 * operand of the range family, or in a concrete seat of
 * a traced arrow. Arithmetic against a literal does not
 * pin: `x + 1` may be Int, Char or Float, and the type
 * file does not choose. An address is its own type: where
 * the spelling gives the address value — a literal
 * address as written — the signature carries the value
 * itself (`ad : 0x10`), and the same address through
 * another name is the same type; an address computed in
 * the file keeps the kind Addr, no single value being
 * written there. A `$` lift is the other address kind:
 * the function it lifts lives on the heap as a value, so
 * the lift's type is the cell that holds it, Cell(W).
 * Where the content is a function, W is the sum of the
 * lift's places: the union of the shapes of every `$`
 * site of that function in the file, a site's shape
 * being the row of the types of the arguments the lift
 * has already captured (`$add`'s shape is [], `$[add 9]`'s
 * is [Int]). A lift the file cannot follow to a named
 * function — an anonymous function, a parameter's —
 * keeps the address spelling.
 *
 * Not every line defines a name, and not every name a
 * line uses is defined in the file. A name with no
 * definition here is an input — the file's @ side. It
 * has no birth in the file, so the reader reads it as a
 * value wherever it stands, and its type is only what a
 * determining use pins: an operand of the range family
 * is an Int (unless it stands beside a char literal,
 * where the range may be char-born and the use pins
 * nothing); a name only stood with stays A. Inputs are
 * listed after the
 * definitions, under their own marker line, and the
 * definitions are then re-derived with the inputs in
 * hand, so a definition that only names an input takes
 * the input's type.
 *
 * Addresses the file touches stand in their own
 * section of the file, under the address value itself,
 * and the line states the place's shape — how the file
 * touches the place, which is the type of the place's
 * interaction with memory. A place the file both writes
 * (`#`) and reads (`@`) is a heap cell, Cell(W), holding
 * the written values' type: a `#` write to an address
 * declares what stands there, and an `@` read at the
 * same address value takes that type back out — the
 * type lives in this file, keyed by the place, so no
 * type information needs to ride with a value at run
 * time. A place the file only writes is a sink,
 * Sink(W): `#` is a single write of one value, so W
 * is the written values' type itself — no list is
 * handed over and nothing loops over a row; moving
 * many words is the program's loop, by recursion or
 * map, one `#` per word (designer correction,
 * 2026-12-16). A place the file only reads is an
 * input, Input(E): `@` is a single read, and the
 * read value's type does not settle here — nothing
 * in the file writes the place, and shown code takes
 * no inputs in — so E stands open, `Input(?)`, and a
 * read there takes `?` back out. A successful `#` answers the
 * destination address, so a write's own type is the
 * address it writes to. What derivation still leaves
 * open, the file's own shown code measures: the
 * source is run in the value stage, and the births
 * of the values it actually answers settle value
 * definitions and the return tails of the functions
 * those answers applied — covered uses only, never
 * extrapolated past them. The left of an arrow is
 * measured the same way, because a function's left
 * type is the type of the value passed to it: the
 * shown calls' arguments settle the seats they agree
 * on. A bracket seat takes its value whole — an open
 * sequence pattern keeps its openness and takes the
 * elements' agreed birth, and a structure passed to
 * a seat stands on the left as itself, its fields
 * written as the identifier pairs that carry the
 * types; a structure's own name is never a type
 * name, a structure is just the structure type.
 *
 * The derived text is an internal derivation report —
 * not a `.st` file (a .st is the same-name test file;
 * see sttest.ts). It is the source's own
 * name with the extension exchanged, in the same folder
 * — and it is not only a report: it is read back in as a
 * header (parseTypeFile / headerFromTypeFile), attaching
 * each name's type before the source is read, so a call
 * folds by the type the name carries rather than by the
 * definitions read so far. A multi-mouth function
 * calling itself, or a call standing above its
 * definition, folds the same as any other call once the
 * header is in hand; deriveHeader generates the text
 * and the header together, repeating until the header
 * stands still. The left of an arrow is the memory
 * model itself — the mouths in the order and shape they
 * lie in — and the right is what following the body's
 * operators gives. A bracket seat is one mouth of that
 * shape, never split into its elements, so a seat taken
 * by reference is never curryable into its elements'
 * arrows. A defaulted mouth writes its default's type
 * after a colon, the way the parameter block writes the
 * default itself: `gq : A -> A : Int -> A`.
 *
 * The file's own skeleton is fixed. The definitions
 * stand first, unmarked; each section after them is
 * introduced by a marker line — a line holding
 * exactly one of the format's reserved words,
 * `inputs`, `addresses`, `sizes`, `counts`,
 * `assertions`, and nothing else. The file is
 * machine-generated and never handwritten, so it
 * holds no comments: these
 * words are reserved in this format, not in the
 * language (Sign itself has no reserved words), and
 * a reader matches a marker whole, never by part.
 * A lone word that is not a marker is a format
 * error, not content — every content line carries
 * ` : `, so a marker-shaped line this reader does
 * not know means a file it does not know.
 *
 * The file also carries, in its own section, each
 * definition's size: the node count of its own body
 * tree, in the same count the compiled stage uses.
 * That is the information a consumer decides
 * substitution against sharing on — a small body is
 * cheap to write out again at each reference, a large
 * one is better computed once and shared. Only the
 * definition's own size is recorded; the expanded
 * size, through other definitions' bodies, is the
 * consumer's own computation from these.
 *
 * After the sizes, a final section records the
 * repetition counts that are statically determined:
 * a loop writing whose count the file can resolve
 * to a literal, and a countdown recursion (a first
 * mouth tested against 0, decremented by 1 at the
 * self-call) applied with a literal first argument.
 * The count stands against the definition that runs
 * the repetition — the fold definition of a loop
 * writing, the caller of a countdown — as a size
 * stands against its definition. A count that is
 * not statically determined (a parameter, a computed
 * expression, an input) records nothing: the line's
 * absence is the open case, the stream/iterator
 * region, not an error. A statically-counted loop
 * writing is also measured without materializing
 * its count sequence: the expanded rows (the loop
 * in its down form, which measures in constant
 * space) are what the value stage runs, and the
 * loop definitions' own sequence births are
 * reconstructed from a small-count surrogate's
 * element births and the recorded count.
 *
 * One section is not derived at all: `assertions`
 * holds mouth kinds the designer states as axioms
 * (see AssertedKind in syntax.ts) — `headC.0 :
 * shapes 1 [scalar] 2 [record(?) ?]` says every
 * vessel reaching headC's mouth 0 is the length-1
 * terminator with a scalar element or a length-2
 * cell with a record element. Generation never
 * writes this section (an axiom is not a measurement)
 * and never reads it back into a derivation; a host
 * that regenerates the file carries the section
 * across itself, the way it carries the file. The
 * section stands apart so an axiom is never mistaken
 * for a derived type: a wrong assertion is a silent
 * wrong answer, and the format makes the designer
 * sign it in its own place.
 */

import { readProgram, RANGE_FAMILY } from "./syntax.js";
import type { AssertedKind, BlockBody, HeaderSig, ImportSources, PatternElem, ReadRow, Tree } from "./syntax.js";
import { evaluateProgram, evaluateRows, type Value } from "./evaluate.js";
import { expandLoopRows, loopConstellations, loopSurrogateRows, staticCountOf, type LoopConstellation } from "./expand.js";

export type Type =
  | { readonly kind: "A" }
  | { readonly kind: "L" }
  | { readonly kind: "int" }
  | { readonly kind: "uint" }
  | { readonly kind: "float" }
  | { readonly kind: "char" }
  | { readonly kind: "str" }
  | { readonly kind: "addr"; readonly at?: string }
  | { readonly kind: "range"; readonly elem: "int" | "char" }
  | { readonly kind: "arrow"; readonly from: Type; readonly to: Type }
  | { readonly kind: "defaulted"; readonly seat: Type; readonly def: Type }
  | { readonly kind: "vessel"; readonly items: readonly Type[]; readonly rest: boolean }
  | { readonly kind: "struct"; readonly fields: readonly (readonly [string, Type])[] }
  | { readonly kind: "product"; readonly items: readonly Type[] }
  | { readonly kind: "cell"; readonly of: Type }
  | { readonly kind: "sink"; readonly of: Type }
  | { readonly kind: "input"; readonly of: Type }
  | { readonly kind: "union"; readonly items: readonly Type[] }
  | { readonly kind: "unknown" };

const A: Type = { kind: "A" };
const L: Type = { kind: "L" };
const UNK: Type = { kind: "unknown" };
const INT: Type = { kind: "int" };
/** The UInt kind: the bit-word birth of the `0r` / `0b`
 *  literals, whose arithmetic wraps at 2^64. Its own
 *  kind, not an Int — the file spells it UInt. */
const UINT: Type = { kind: "uint" };
const FLOAT: Type = { kind: "float" };
const CHAR: Type = { kind: "char" };
const STR: Type = { kind: "str" };
const ADDR: Type = { kind: "addr" };

/** An address type: with `at`, the address value itself
 *  is the type — the spelling the file gives for it. */
function addrOf(at?: string): Type {
  return at === undefined ? ADDR : { kind: "addr", at };
}

/** The ledger key of an address term, when the term
 *  stands for one written address value: a literal
 *  address as written, or a name whose type is one.
 *  A `$name` spelling is a function's address — the
 *  pointed map's own domain — not a ledger key. */
function addressKeyOf(tree: Tree, env: Env): string | undefined {
  const s = addressSpelling(tree);
  if (s !== undefined) return /^[0-9]/.test(s) ? s : undefined;
  if (tree.type === "bracket") return addressKeyOf(tree.inner, env);
  if (tree.type === "name") {
    const t = env.get(tree.text);
    if (t !== undefined && t.kind === "addr" && t.at !== undefined && /^[0-9]/.test(t.at)) return t.at;
  }
  return undefined;
}

/** The written form of an address a term stands for, when
 *  the term IS an address: a literal address as written,
 *  or `$` on a name. Anything computed keeps no identity. */
function addressSpelling(tree: Tree): string | undefined {
  if (tree.type === "literal") {
    const t = tree.text.trim();
    return /^0x[0-9A-Fa-f]+$/.test(t) || /^[0-9]+x[0-9A-Fa-f]+$/.test(t) ? t : undefined;
  }
  if (tree.type === "bracket") return addressSpelling(tree.inner);
  if (tree.type === "marked" && tree.marks[0] === "$") {
    const core = tree.core.type === "bracket" ? tree.core.inner : tree.core;
    if (core.type === "name") return `$${core.text}`;
    return addressSpelling(tree.core);
  }
  return undefined;
}
/** The lift site a `$` term stands for, when the term
 *  lifts a named function: the function's name, and the
 *  arguments the lift has already captured, as the reader
 *  folded them — a top construct opens into separate
 *  arguments, as at a call site in typeOf. The delay the
 *  lift makes holds the function together with those
 *  arguments (R49), so the site's shape is the row of
 *  the captured arguments' types. A lift of anything
 *  else — an anonymous function, a composition — has no
 *  name to collect sites under. */
function liftSiteOf(core: Tree): { name: string; args: Tree[] } | undefined {
  let t: Tree = core;
  while (t.type === "bracket") t = t.inner;
  if (t.type === "name") return { name: t.text, args: [] };
  if (t.type !== "apply") return undefined;
  const raw: Tree[] = [];
  let head: Tree = t;
  while (head.type === "apply") {
    raw.unshift(head.arg);
    head = head.fn;
  }
  while (head.type === "bracket") head = head.inner;
  if (head.type !== "name") return undefined;
  const args: Tree[] = [];
  for (const a of raw) {
    if (a.type === "construct") args.push(...a.items);
    else args.push(a);
  }
  return { name: head.text, args };
}

/** The head name of the function a `$` term lifts, when
 *  it lifts a named one — the key under which the lift
 *  sites' union is carried in the pointed map. */
function liftHeadOf(core: Tree): string | undefined {
  return liftSiteOf(core)?.name;
}

/** Collect a file's `$` lift sites into `record`: for
 *  each named function the file lifts, the shape of
 *  every site (the row of its captured arguments' types,
 *  derived against the file's solved types). A site
 *  whose head is bound here — a parameter's address —
 *  is not collected: that function's type lives with
 *  the caller, like a parameter's `@`. A name the file
 *  defines as a value is not collected either — `$` of
 *  it answers `!_` in the value stage, no lift is made.
 *  A name the file does not define is an input, and the
 *  `$` itself is the claim that it is a function. The
 *  walk is the one the ledger's walk makes (childrenOf),
 *  so a lift standing in a parameter default is not
 *  collected, as a `#` write there is not. */
function collectLiftSites(
  tree: Tree,
  env: Env,
  pt: Pointed,
  bound: ReadonlySet<string>,
  record: (fn: string, shape: Type) => void,
): void {
  if (tree.type === "marked" && tree.marks[0] === "$") {
    const site = liftSiteOf(tree.core);
    if (site !== undefined && !bound.has(site.name)) {
      const fnT = env.get(site.name);
      if (fnT === undefined || fnT.kind === "arrow" || fnT.kind === "L") {
        record(site.name, vessel(site.args.map((a) => typeOf(a, env, pt))));
      }
    }
  }
  if (tree.type === "lambda") {
    const inner = new Set(bound);
    for (const n of tree.params) inner.add(n);
    if (tree.pattern !== undefined) for (const n of patternNames(tree.pattern)) inner.add(n);
    if (tree.rows !== undefined) {
      for (const row of tree.rows) {
        if (row.type === "name") inner.add(row.name);
        else for (const n of patternNames(row.elems)) inner.add(n);
      }
    }
    if (tree.seats !== undefined) {
      for (const seat of tree.seats) {
        if (seat.type === "name") inner.add(seat.name);
        else for (const n of patternNames(seat.elems)) inner.add(n);
      }
    }
    const bodies = tree.body.type === "block" ? blockTrees(tree.body) : [tree.body];
    for (const b of bodies) collectLiftSites(b, env, pt, inner, record);
    return;
  }
  if (tree.type === "struct") {
    const inner = new Set(bound);
    for (const f of tree.fields) inner.add(f.name);
    for (const f of tree.fields) collectLiftSites(f.value, env, pt, inner, record);
    return;
  }
  for (const c of childrenOf(tree)) collectLiftSites(c, env, pt, bound, record);
}

/** A range type: the birth of its terms, which follows the
 *  range's start (an Int start, or a Char start read by
 *  code). The type file spells both births the same way —
 *  `Range` — so the birth is derivation's own knowledge,
 *  not something the file's text carries. */
const RANGE: Type = { kind: "range", elem: "int" };
const RANGE_CHAR: Type = { kind: "range", elem: "char" };

/** A type an operation has fully determined (no A, no L, no ?). */
function isConcrete(t: Type): boolean {
  switch (t.kind) {
    case "int":
    case "uint":
    case "float":
    case "char":
    case "str":
    case "addr":
    case "range":
      return true;
    case "vessel":
    case "product":
    case "union":
      return t.items.every(isConcrete);
    case "cell":
    case "sink":
    case "input":
      return isConcrete(t.of);
    case "struct":
      return t.fields.every(([, ft]) => isConcrete(ft));
    case "defaulted":
      return isConcrete(t.seat);
    default:
      return false;
  }
}

const arrow = (from: Type, to: Type): Type => ({ kind: "arrow", from, to });
const vessel = (items: readonly Type[], rest = false): Type => ({ kind: "vessel", items, rest });

/** Print a type as it stands in the type file. */
export function printType(t: Type): string {
  switch (t.kind) {
    case "A":
      return "A";
    case "L":
      return "L";
    case "int":
      return "Int";
    case "uint":
      return "UInt";
    case "float":
      return "Float";
    case "char":
      return "Char";
    case "str":
      return "Str";
    case "addr":
      return t.at ?? "Addr";
    case "range":
      return "Range";
    case "unknown":
      return "?";
    case "arrow":
      return `${nested(t.from)} -> ${printType(t.to)}`;
    case "defaulted":
      return `${nested(t.seat)} : ${nested(t.def)}`;
    case "vessel": {
      const tail = t.items[t.items.length - 1];
      return `[${t.items.map(nested).join(" ")}${t.rest ? ` ~${tail !== undefined ? printType(tail) : "A"}` : ""}]`;
    }
    case "struct":
      return `[${t.fields.map(([name, ft]) => `${name}: ${printType(ft)}`).join(" ")}]`;
    case "product":
      return `(${t.items.map((item) => printType(item)).join(", ")})`;
    case "cell":
      return `Cell(${nested(t.of)})`;
    case "sink":
      return `Sink(${nested(t.of)})`;
    case "input":
      return `Input(${nested(t.of)})`;
    case "union":
      return `Union(${t.items.map((item) => printType(item)).join(", ")})`;
  }
}

/** A type in a nested seat: arrows are parenthesised. */
function nested(t: Type): string {
  return t.kind === "arrow" ? `(${printType(t)})` : printType(t);
}

/** How much of a type is still untraced (lower is more
 *  traced): an unknown counts most, then an untraced A,
 *  then an L whose signature is not followed. */
function lessKnown(t: Type): number {
  switch (t.kind) {
    case "unknown":
      return 100;
    case "A":
      return 10;
    case "L":
      return 1;
    case "arrow":
      return lessKnown(t.from) + lessKnown(t.to);
    case "defaulted":
      return lessKnown(t.seat) + lessKnown(t.def);
    case "vessel":
    case "product":
    case "union":
      return t.items.reduce((n, x) => n + lessKnown(x), 0);
    case "cell":
    case "sink":
    case "input":
      return lessKnown(t.of);
    case "struct":
      return t.fields.reduce((n, [, x]) => n + lessKnown(x), 0);
    default:
      return 0;
  }
}

/** Can a value of type `a` be received where `b` is expected?
 *  An untraced A receives — and is received by — any value
 *  type; two traced types must agree. */
function matches(a: Type, b: Type): boolean {
  if (a.kind === "defaulted") return matches(a.seat, b);
  if (b.kind === "defaulted") return matches(a, b.seat);
  if (a.kind === "unknown" || b.kind === "unknown") return true;
  if (a.kind === "A" || b.kind === "A") {
    // A is any value; it does not receive a function.
    const other = a.kind === "A" ? b : a;
    return other.kind !== "arrow" && other.kind !== "L";
  }
  // A union is received where every member of it is,
  // and receives whatever any of its members receives.
  if (a.kind === "union") return a.items.every((item) => matches(item, b));
  if (b.kind === "union") return b.items.some((item) => matches(a, item));
  if (a.kind !== b.kind) return false;
  if (a.kind === "addr" && b.kind === "addr" && a.at !== undefined && b.at !== undefined) {
    return a.at === b.at; // the address value is the type: a different address is a different type
  }
  switch (b.kind) {
    case "arrow":
      return a.kind === "arrow" && matches(a.from, b.from) && matches(a.to, b.to);
    case "cell":
      return a.kind === "cell" && matches(a.of, b.of);
    case "sink":
      return a.kind === "sink" && matches(a.of, b.of);
    case "input":
      return a.kind === "input" && matches(a.of, b.of);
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

/** The type of a pattern seat, and the types its names
 *  receive. `lookup` gives a name's pinned type when the
 *  body's uses have determined one (A otherwise). */
function patternSeat(
  elems: readonly PatternElem[],
  lookup: (name: string) => Type = () => A,
): { seat: Type; bind: [string, Type][] } {
  const items: Type[] = [];
  const bind: [string, Type][] = [];
  let rest = false;
  for (const elem of elems) {
    if (elem.type === "name") {
      const t = lookup(elem.name);
      items.push(t);
      bind.push([elem.name, t]);
    } else if (elem.type === "spread") {
      rest = true;
      bind.push([elem.name, vessel([A], true)]);
    } else {
      const inner = patternSeat(elem.elems, lookup);
      items.push(inner.seat);
      bind.push(...inner.bind);
    }
  }
  if (items.length === 0 && rest) items.push(A);
  return { seat: vessel(items, rest), bind };
}

/** Every name a pattern binds, in order. */
function patternNames(elems: readonly PatternElem[]): string[] {
  const names: string[] = [];
  for (const elem of elems) {
    if (elem.type === "bracket") names.push(...patternNames(elem.elems));
    else names.push(elem.name);
  }
  return names;
}

/** The child trees of a node, for a walk over a body. */
function childrenOf(tree: Tree): Tree[] {
  switch (tree.type) {
    case "bracket":
      return [tree.inner];
    case "marked":
      return [tree.core];
    case "apply":
      return [tree.fn, tree.arg];
    case "compose":
      return [...tree.stages];
    case "construct":
    case "product":
      return [...tree.items];
    case "infix":
      return [tree.left, tree.right];
    case "struct":
      return [...tree.fields.map((f) => f.value), ...(tree.spread !== undefined ? [tree.spread] : [])];
    case "pointfree":
      return [...tree.args];
    case "lambda":
      return tree.body.type === "block" ? blockTrees(tree.body) : [tree.body];
    default:
      return [];
  }
}

function blockTrees(body: BlockBody): Tree[] {
  const trees: Tree[] = [];
  for (const row of body.rows) {
    if (row.type === "row") trees.push(row.tree);
    else {
      trees.push(row.cond);
      trees.push(...(row.value.type === "block" ? blockTrees(row.value) : [row.value]));
    }
  }
  return trees;
}

/** The types a body's uses determine for its parameters.
 *  A parameter is pinned only where an operation decides
 *  the type outright: as an operand of the range family
 *  (Int, unless the use speaks Char — see the walk), or in
 *  a seat of a traced arrow whose type is already concrete.
 *  Arithmetic against a literal does NOT pin — `x + 1` may
 *  be Int, Char or Float, and the type file does not
 *  choose. Conflicting pins cancel. */
function collectPins(body: Tree | BlockBody, env: Env, params: ReadonlySet<string>): Map<string, Type> {
  const pins = new Map<string, Type>();
  const pin = (name: string, t: Type): void => {
    if (!params.has(name) || !isConcrete(t)) return;
    const cur = pins.get(name);
    if (cur !== undefined && printType(cur) !== printType(t)) pins.set(name, UNK);
    else pins.set(name, t);
  };
  const walk = (t: Tree): void => {
    if (
      t.type === "infix" && t.op === "'" &&
      t.right.type === "marked" && t.right.marks[0] === "dynpos" &&
      t.right.core.type === "name"
    ) {
      // A dynamic position is a number received at a
      // bare mouth: the use decides Int outright (a
      // non-Int key names no place).
      pin(t.right.core.text, INT);
    }
    if (t.type === "infix" && RANGE_FAMILY.has(t.op)) {
      // A range operand is read by code, so the family pins
      // Int — with one exception: where the use speaks Char,
      // an Int pin would contradict the birth the range's
      // start gives it. The use speaks Char when the other
      // side derives Char (a char literal above all) or a
      // char-born range; and a name another use has already
      // pinned Char keeps that pin. In those cases the use
      // pins nothing: as a bound the name may be Int or
      // Char, and as a start its birth is the caller's.
      const speaksChar = (side: Tree): boolean => {
        const st = typeOf(side, env);
        return st.kind === "char" || (st.kind === "range" && st.elem === "char");
      };
      const pinOperand = (side: Tree, other: Tree): void => {
        if (side.type !== "name") return;
        if (pins.get(side.text)?.kind === "char") return;
        if (speaksChar(other)) return;
        pin(side.text, INT);
      };
      pinOperand(t.left, t.right);
      pinOperand(t.right, t.left);
    }
    if (t.type === "apply") {
      const args: Tree[] = [];
      let head: Tree = t;
      while (head.type === "apply") {
        args.unshift(head.arg);
        head = head.fn;
      }
      let ht = typeOf(head, env);
      for (const arg of args) {
        if (ht.kind !== "arrow") break;
        if (arg.type === "name") pin(arg.text, ht.from);
        ht = ht.to;
      }
    }
    for (const c of childrenOf(t)) walk(c);
  };
  for (const t of body.type === "block" ? blockTrees(body) : [body]) walk(t);
  for (const [name, t] of pins) if (t.kind === "unknown") pins.delete(name);
  return pins;
}

/** The types that names' addresses point at, where the
 *  pointing is written in the same file: `p : $inc` points
 *  at inc's type. An address whose source is not visible
 *  here — a parameter's, above all — points at a type that
 *  lives with the caller: @ is also where a function
 *  comes in as an input.
 *
 *  The same map carries the address ledger, keyed by the
 *  address value itself (a spelling no name can take, so
 *  the two key spaces never meet): the ledger states a
 *  place's shape — Cell(W) where the file writes and
 *  reads it, Sink(W) where it only writes, Input(E)
 *  where it only reads — and an `@` read at an address
 *  takes the shape's content type back out, so no type
 *  needs to ride with the value at run time. An address
 *  the file only reads is an input: one `@` read takes
 *  one value, whose type does not settle in the file,
 *  and the ledger carries the input with E open. The map also carries, under
 *  a function's `$` spelling, the union of that
 *  function's lift-site shapes — the W of the cell a
 *  `$` lift of it stands in. */
type Pointed = ReadonlyMap<string, Type>;
const NO_POINTED: Pointed = new Map();

/** The names in scope and their types. Reads are `get`/`has`
 *  only; iteration exists for the one place that must flatten
 *  an env into a mutable map (solve). A plain Map is an Env. */
interface Env {
  get(name: string): Type | undefined;
  has(name: string): boolean;
  [Symbol.iterator](): IterableIterator<readonly [string, Type]>;
}

/** A child scope as an overlay: only the newly bound names
 *  are stored, and a read that misses here falls through to
 *  the parent. Copying the whole parent map per lambda (and
 *  per defaulted mouth, whose bind grows row by row) made
 *  every mouth pay for every definition in the file; the
 *  overlay pays only for its own bind. The later binding of
 *  a repeated name wins, as the map copy's `set` order did. */
class ChildEnv implements Env {
  private readonly own: ReadonlyMap<string, Type>;

  constructor(
    private readonly parent: Env,
    bind: readonly (readonly [string, Type])[],
  ) {
    this.own = new Map(bind);
  }

  get(name: string): Type | undefined {
    let env: Env = this;
    while (env instanceof ChildEnv) {
      const t = env.own.get(name);
      if (t !== undefined) return t;
      env = env.parent;
    }
    return env.get(name);
  }

  has(name: string): boolean {
    let env: Env = this;
    while (env instanceof ChildEnv) {
      if (env.own.has(name)) return true;
      env = env.parent;
    }
    return env.has(name);
  }

  *[Symbol.iterator](): IterableIterator<readonly [string, Type]> {
    yield* this.own;
    for (const entry of this.parent) {
      if (!this.own.has(entry[0])) yield entry;
    }
  }
}

function childEnv(env: Env, bind: readonly (readonly [string, Type])[]): Env {
  return bind.length === 0 ? env : new ChildEnv(env, bind);
}

/** A lambda's type, memoised on everything its derivation
 *  reads. The derivation reads a lambda more than once —
 *  collectPins walks the enclosing body and types each
 *  application head it meets, then the body stage types
 *  the same head again, and the walk also descends into
 *  the head — so nested lambdas were re-derived a number
 *  of times exponential in the nesting depth (30 nested
 *  mouths did not finish). The memo key is the values
 *  actually read, not the env's identity: env values for
 *  every name the subtree mentions (defaults included),
 *  `has` for every structure field name (solve's fresh
 *  test reads it), and the pointed map's entries the
 *  subtree can reach (`@name`, `$name`, a written address,
 *  and the ledger entry behind a name whose type is a
 *  written address). Both maps mutate while a file is
 *  derived — solve settles env in place, the ledger fills
 *  the pointed map as it goes — so identity keys would go
 *  stale; value keys cannot: a changed reading is a
 *  different key. Names the subtree binds are read through
 *  the bind, so their env values only split keys, never
 *  merge distinct readings. Small lambdas are not
 *  memoised: the key would cost what the derivation does. */
interface LambdaDeps {
  readonly names: readonly string[];
  readonly fields: readonly string[];
  readonly addrs: readonly string[];
}
const lambdaDeps = new WeakMap<Tree, LambdaDeps | null>();
const lambdaMemo = new WeakMap<Tree, Map<string, Type>>();

function depsOf(tree: Tree): LambdaDeps | null {
  const cached = lambdaDeps.get(tree);
  if (cached !== undefined) return cached;
  const names = new Set<string>();
  const fields = new Set<string>();
  const addrs = new Set<string>();
  let nodes = 0;
  const stack: Tree[] = [tree];
  while (stack.length > 0) {
    const t = stack.pop() as Tree;
    nodes++;
    switch (t.type) {
      case "name":
        names.add(t.text);
        break;
      case "literal": {
        const s = addressSpelling(t);
        if (s !== undefined) addrs.add(s);
        break;
      }
      case "struct":
        for (const f of t.fields) {
          fields.add(f.name);
          stack.push(f.value);
        }
        if (t.spread !== undefined) stack.push(t.spread);
        break;
      case "lambda": {
        const rows = t.seats ?? t.rows;
        if (rows !== undefined) {
          for (const r of rows) if (r.type === "name" && r.default !== undefined) stack.push(r.default);
        }
        if (t.body.type === "block") stack.push(...blockTrees(t.body));
        else stack.push(t.body);
        break;
      }
      case "bracket":
        stack.push(t.inner);
        break;
      case "marked":
        stack.push(t.core);
        break;
      case "apply":
        stack.push(t.fn, t.arg);
        break;
      case "infix":
        stack.push(t.left, t.right);
        break;
      case "product":
      case "construct":
        stack.push(...t.items);
        break;
      case "compose":
        stack.push(...t.stages);
        break;
      case "pointfree":
        stack.push(...t.args);
        break;
      default:
        break;
    }
  }
  const deps = nodes < 24 ? null : { names: [...names], fields: [...fields], addrs: [...addrs] };
  lambdaDeps.set(tree, deps);
  return deps;
}

/** A type's full shape as a key: printType does not carry
 *  a range's birth, so it cannot key a memo. */
const typeKeys = new WeakMap<Type, string>();
function typeKey(t: Type): string {
  const cached = typeKeys.get(t);
  if (cached !== undefined) return cached;
  const key = typeKeyInner(t);
  typeKeys.set(t, key);
  return key;
}
function typeKeyInner(t: Type): string {
  switch (t.kind) {
    case "addr":
      return t.at === undefined ? "addr" : `addr@${t.at}`;
    case "range":
      return `range:${t.elem}`;
    case "arrow":
      return `(${typeKey(t.from)}->${typeKey(t.to)})`;
    case "defaulted":
      return `(${typeKey(t.seat)}:${typeKey(t.def)})`;
    case "vessel":
      return `[${t.items.map(typeKey).join(" ")}${t.rest ? "~" : ""}]`;
    case "struct":
      return `{${t.fields.map(([n, ft]) => `${n}:${typeKey(ft)}`).join(" ")}}`;
    case "product":
      return `(${t.items.map(typeKey).join(",")})`;
    case "cell":
    case "sink":
    case "input":
      return `${t.kind}(${typeKey(t.of)})`;
    case "union":
      return `union(${t.items.map(typeKey).join(",")})`;
    default:
      return t.kind;
  }
}

function typeOf(tree: Tree, env: Env, pt: Pointed = NO_POINTED): Type {
  if (tree.type !== "lambda") return typeOfInner(tree, env, pt);
  const deps = depsOf(tree);
  if (deps === null) return typeOfInner(tree, env, pt);
  const parts: string[] = [];
  for (const name of deps.names) {
    const t = env.get(name);
    parts.push(`${name}=${t === undefined ? "-" : typeKey(t)}`);
    if (pt.size > 0) {
      const pointed = pt.get(name);
      if (pointed !== undefined) parts.push(`@${name}=${typeKey(pointed)}`);
      const lift = pt.get(`$${name}`);
      if (lift !== undefined) parts.push(`$${name}=${typeKey(lift)}`);
      if (t !== undefined && t.kind === "addr" && t.at !== undefined) {
        const ledger = pt.get(t.at);
        if (ledger !== undefined) parts.push(`${t.at}=${typeKey(ledger)}`);
      }
    }
  }
  for (const field of deps.fields) parts.push(`has:${field}=${env.has(field) ? 1 : 0}`);
  for (const addr of pt.size > 0 ? deps.addrs : []) {
    const ledger = pt.get(addr);
    if (ledger !== undefined) parts.push(`${addr}=${typeKey(ledger)}`);
  }
  const key = parts.join(";");
  let memo = lambdaMemo.get(tree);
  if (memo === undefined) {
    memo = new Map();
    lambdaMemo.set(tree, memo);
  }
  const hit = memo.get(key);
  if (hit !== undefined) return hit;
  const result = typeOfInner(tree, env, pt);
  if (memo.size >= 128) memo.clear();
  memo.set(key, result);
  return result;
}

/** Solve a set of named trees against each other (definitions,
 *  or a structure's fields): iterate until every type is as
 *  traced as the rounds can make it. */
function solve(entries: readonly (readonly [string, Tree])[], base: Env, pt: Pointed = NO_POINTED): Map<string, Type> {
  const env = new Map<string, Type>(base);
  for (const [name] of entries) if (!env.has(name)) env.set(name, UNK);
  const fresh = new Set(entries.map(([name]) => name).filter((name) => !base.has(name)));
  const locked = new Set<string>();
  for (let round = 0; round < 50; round++) {
    let changed = false;
    for (const [name, tree] of entries) {
      if (locked.has(name)) continue;
      const before = env.get(name) as Type;
      const next = typeOf(tree, env, pt);
      if (printType(next) === printType(before)) {
        // The printed form does not carry a range's birth,
        // so a round that only refines the birth — the start
        // name's type settled since the last round — still
        // counts as a change; the newer round read a more
        // settled file.
        if (next.kind === "range" && before.kind === "range" && next.elem !== before.elem) {
          env.set(name, next);
          changed = true;
        }
        fresh.delete(name);
        continue;
      }
      if (fresh.has(name)) {
        // Nothing was known before this round: whatever the
        // round derives is the first word, not a contradiction.
        env.set(name, next);
        fresh.delete(name);
        changed = true;
      } else if (lessKnown(next) < lessKnown(before)) {
        env.set(name, next);
        changed = true;
      } else if (lessKnown(next) === lessKnown(before)) {
        env.set(name, UNK);
        locked.add(name);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return env;
}

/** The type of a block body: a branch block joins
 *  every arm and the default — a taken arm answers
 *  as it stands, `!_` included
 *  (branch-void-no-fallthrough), so no arm's type
 *  may be dropped in favour of the default's; the
 *  join already read it that way, and presence is
 *  not a type here. */
function typeOfBody(body: Tree | BlockBody, env: Env, pt: Pointed = NO_POINTED): Type {
  if (body.type !== "block") return typeOf(body, env, pt);
  const branches = body.rows.filter((r) => r.type === "branch");
  if (branches.length === 0) {
    const last = body.rows[body.rows.length - 1];
    return last !== undefined && last.type === "row" ? typeOf(last.tree, env, pt) : UNK;
  }
  let joined: Type | undefined;
  for (const row of body.rows) {
    const t = row.type === "branch" ? typeOfBody(row.value, env, pt) : typeOf(row.tree, env, pt);
    joined = joined === undefined ? t : join(joined, t);
  }
  return joined ?? UNK;
}

/** The type of a `|`/`;` answer: the branches must agree.
 *  An untraced A is any value, so it absorbs a traced
 *  value type; two different traced types do not join. */
function join(a: Type, b: Type): Type {
  if (printType(a) === printType(b)) return a;
  const valueTop = (t: Type): boolean =>
    t.kind !== "arrow" && t.kind !== "L" && t.kind !== "unknown";
  if (a.kind === "A" && valueTop(b)) return A;
  if (b.kind === "A" && valueTop(a)) return A;
  return UNK;
}

/** The concrete type of a literal, where the spelling
 *  determines it: a number, a char, a string, an address. */
function literalType(text: string): Type {
  const t = text.trim();
  if (/^-?[0-9]+$/.test(t)) return INT;
  if (/^-?[0-9]+\.[0-9]+$/.test(t)) return FLOAT;
  if (/^-?[0-9]+\/[0-9]+$/.test(t)) return FLOAT; // a fraction literal is born in the number family
  if (t.startsWith("`")) return STR;
  if (t.startsWith("\\")) return CHAR;
  // The 0u / 0r / 0b family: `0u` + hex digits is a Char
  // by code point (the signed spelling is the Int past
  // the code, as -\a is); `0r` + hex and `0b` + binary
  // digits are UInts, signed spellings included (the
  // negation stays in the ring).
  if (/^0u[0-9A-Fa-f]+$/.test(t)) return CHAR;
  if (/^-0u[0-9A-Fa-f]+$/.test(t)) return INT;
  if (/^-?0r[0-9A-Fa-f]+$/.test(t) || /^-?0b[01]+$/.test(t)) return UINT;
  if (/^0x[0-9A-Fa-f]+$/.test(t) || /^[0-9]+x[0-9A-Fa-f]+$/.test(t)) return addrOf(t);
  if (t === "[]") return vessel([]);
  return A;
}

function typeOfInner(tree: Tree, env: Env, pt: Pointed = NO_POINTED): Type {
  switch (tree.type) {
    case "literal":
      return literalType(tree.text);
    case "void":
      return A;
    case "unit":
      return arrow(A, A); // the identity arrow
    case "name":
      return env.get(tree.text) ?? UNK;
    case "bracket":
      return typeOf(tree.inner, env, pt);
    case "construct": {
      if (tree.items.length === 1) return typeOf(tree.items[0] as Tree, env, pt);
      return vessel(tree.items.map((item) => typeOf(item, env, pt)));
    }
    case "struct": {
      const solved = solve(tree.fields.map((f) => [f.name, f.value] as const), env, pt);
      const written = tree.fields.map((f) => [f.name, solved.get(f.name) as Type] as const);
      // The struct join: filled keys ride when the base's
      // type is a known structure; an unknown base leaves
      // the written fields (the observed pin carries the
      // rest, struct-join-both-spread). The field order
      // follows the seat the order states
      // (struct-join-order-seat): fields-first puts the
      // written fields first, spread-first keeps the
      // base's seats in place under the overwritten keys.
      if (tree.spread !== undefined) {
        const baseType = typeOf(tree.spread, env, pt);
        if (baseType.kind === "struct") {
          const names = new Set(written.map(([n]) => n));
          const byName = new Map(written);
          return {
            kind: "struct",
            fields: tree.spreadFirst === true
              ? [
                  ...baseType.fields.map(([n, t]) =>
                    [n, byName.get(n) ?? t] as const),
                  ...written.filter(([n]) =>
                    !baseType.fields.some(([bn]) => bn === n)),
                ]
              : [...written, ...baseType.fields.filter(([n]) => !names.has(n))],
          };
        }
      }
      return { kind: "struct", fields: written };
    }
    case "lambda": {
      const paramNames = new Set<string>(tree.params);
      if (tree.pattern !== undefined) for (const n of patternNames(tree.pattern)) paramNames.add(n);
      if (tree.rows !== undefined) {
        for (const row of tree.rows) {
          if (row.type === "name") paramNames.add(row.name);
          else for (const n of patternNames(row.elems)) paramNames.add(n);
        }
      }
      if (tree.seats !== undefined) {
        for (const seat of tree.seats) {
          if (seat.type === "name") paramNames.add(seat.name);
          else for (const n of patternNames(seat.elems)) paramNames.add(n);
        }
      }
      const build = (lookup: (name: string) => Type): { seats: Type[]; bind: [string, Type][] } => {
        if (tree.rows !== undefined) {
          const seats: Type[] = [];
          const bind: [string, Type][] = [];
          for (const row of tree.rows) {
            if (row.type === "name") {
              const seat = lookup(row.name);
              if (row.default !== undefined) {
                // A defaulted mouth carries its default's type
                // after a colon, the way the parameter block
                // itself writes the default (R107); the
                // default is read with the earlier mouths
                // bound, as the value stage reads it.
                const def = typeOf(row.default, childEnv(env, bind));
                seats.push({ kind: "defaulted", seat, def });
              } else {
                seats.push(seat);
              }
              bind.push([row.name, seat]);
            } else {
              const inner = patternSeat(row.elems, lookup);
              seats.push(inner.seat);
              bind.push(...inner.bind);
            }
          }
          return { seats, bind };
        }
        if (tree.seats !== undefined) {
          // A mixed inline header: one seat per item, a
          // name seat as the rows' name rows read, a bracket
          // seat by its pattern — only no defaults, since a
          // default lives in a parameter block.
          const seats: Type[] = [];
          const bind: [string, Type][] = [];
          for (const seat of tree.seats) {
            if (seat.type === "name") {
              const t = lookup(seat.name);
              seats.push(t);
              bind.push([seat.name, t]);
            } else {
              const inner = patternSeat(seat.elems, lookup);
              seats.push(inner.seat);
              bind.push(...inner.bind);
            }
          }
          return { seats, bind };
        }
        if (tree.pattern !== undefined) {
          const inner = patternSeat(tree.pattern, lookup);
          return { seats: [inner.seat], bind: inner.bind };
        }
        return {
          seats: tree.params.map((name) => lookup(name)),
          bind: tree.params.map((name) => [name, lookup(name)] as [string, Type]),
        };
      };
      const plain = build(() => A);
      const pins = collectPins(tree.body, childEnv(env, plain.bind), paramNames);
      const { seats, bind } = pins.size === 0 ? plain : build((name) => pins.get(name) ?? A);
      const bodyType = typeOfBody(tree.body, childEnv(env, bind), pt);
      return seats.reduceRight<Type>((acc, seat) => arrow(seat, acc), bodyType);
    }
    case "pointfree":
      return pointfreeType(tree.op, tree.args.length);
    case "marked":
      return markedType(tree.marks, tree.core, env, pt);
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
        args.push({ t: typeOf(t, env, pt), spread });
      };
      pushArg(tree.arg, true);
      // A bare fold written at the call site folds the
      // argument's elements, so its answer's type is the
      // fold of the elements' types, not just A.
      const foldOp = bareFoldOp(tree.fn);
      if (foldOp !== undefined && args.length === 1) {
        const argT = (args[0] as { t: Type }).t;
        const items = argT.kind === "vessel" ? argT.items : argT.kind === "str" ? [CHAR] : [argT];
        if (items.length > 0 && items.every(isConcrete)) {
          return items.reduce((acc, t) => foldStep(foldOp, acc, t));
        }
      }
      return applyType(typeOf(tree.fn, env, pt), args);
    }
    case "compose": {
      let cur: Type | undefined;
      for (const stage of tree.stages) {
        const t = typeOf(stage, env, pt);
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
      const items = tree.items.map((item) => typeOf(item, env, pt));
      const fnEdge = (t: Type): boolean => t.kind === "arrow" || t.kind === "L";
      if (!items.some(fnEdge)) {
        // A product of values is a row of those values.
        return items.length === 1 ? (items[0] as Type) : vessel(items);
      }
      return { kind: "product", items };
    }
    case "infix":
      return infixType(tree.op, tree.left, tree.right, env, pt);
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

const COMPARISON_FOLDS = new Set(["<", "<=", "=", ">=", ">", "=="]);

/** The operator of a bare fold at a call site (`[+]`, `[<]`),
 *  unwrapping the bracket (and a map mark is not a fold). */
function bareFoldOp(fn: Tree): string | undefined {
  const inner = fn.type === "bracket" ? fn.inner : fn;
  if (inner.type !== "pointfree" || inner.args.length !== 0) return undefined;
  return FOLDING_TWO_ARG.has(inner.op) ? inner.op : undefined;
}

/** One step of a fold at the type level: comparisons keep
 *  the elements' own type, arithmetic follows arithType. */
function foldStep(op: string, acc: Type, t: Type): Type {
  if (COMPARISON_FOLDS.has(op)) return printType(acc) === printType(t) ? acc : UNK;
  if (op === "||" || op === ";;" || op === "&&") return bitType(op, acc, t);
  if (op === "|" || op === "&" || op === ";") return join(acc, t);
  return arithType(op, acc, t);
}

function pointfreeType(op: string, fixed: number): Type {
  if (RANGE_FAMILY.has(op)) return fixed === 0 ? arrow(INT, arrow(INT, RANGE)) : arrow(INT, RANGE);
  if (op === "'" || op === "@") return fixed === 0 ? arrow(A, arrow(A, UNK)) : arrow(A, UNK);
  if (op === "#") return arrow(A, arrow(A, UNK));
  if (op === "<<" || op === ">>") return fixed === 0 ? arrow(A, arrow(A, INT)) : arrow(A, INT);
  if (op === "!=" || op === "!==") {
    // The negation selectors are plain two-argument forms
    // (R32), and a comparison answers its left side's type —
    // under the surviving-side law the answered side can be
    // either, and both sides share the comparison's type
    // here, so the arrow is A-shaped throughout.
    return fixed === 0 ? arrow(A, arrow(A, A)) : arrow(A, A);
  }
  if (op === ",") return L;
  if (FOLDING_TWO_ARG.has(op)) return fixed === 0 ? arrow(A, A) : arrow(A, A);
  return UNK;
}

function markedType(marks: readonly string[], core: Tree, env: Env, pt: Pointed = NO_POINTED): Type {
  if (marks.includes(",map")) return arrow(A, A); // a vessel in, a vessel out
  const head = marks[0] as string;
  if (head === "$") {
    // A lift of a named function: the function lives on
    // the heap as a value, so the term's type is the cell
    // that holds it — Cell(W), W the union of the lift
    // sites' shapes the derivation collected under the
    // function's $ key in the pointed map. A lift the
    // collection could not follow to a named function —
    // an anonymous function, a parameter's — keeps the
    // address spelling: the address value is the type.
    const fn = liftHeadOf(core);
    if (fn !== undefined) {
      const w = pt.get(`$${fn}`);
      if (w !== undefined) return { kind: "cell", of: w };
    }
    return addrOf(addressSpelling({ type: "marked", marks, core }));
  }
  if (head === "@") {
    // $@f opens the function f itself — whether the $ is
    // the next mark of the same term, or a marked term
    // under a bracket. Any other address's content is not
    // visible to the reader, so not traced that way.
    if (marks[1] === "$") return typeOf(core, env, pt);
    let inner: Tree = core;
    while (inner.type === "bracket") inner = inner.inner;
    if (inner.type === "marked" && inner.marks[0] === "$") return typeOf(inner.core, env, pt);
    // @p, where p's definition in this file holds an
    // address: the pointed function's type, anonymous
    // functions included — it can really be applied.
    if (core.type === "name") {
      const pointed = pt.get(core.text);
      if (pointed !== undefined) return pointed;
    }
    // @ at an address value: the ledger states the
    // place's shape, and the read takes the shape's
    // content out — a cell's W, an input's E. A sink is
    // write-only: a read there takes nothing the file
    // can state.
    const key = addressKeyOf(core, env);
    if (key !== undefined) {
      const shape = pt.get(key);
      if (shape !== undefined) {
        if (shape.kind === "cell" || shape.kind === "input") return shape.of;
        if (shape.kind === "sink") return UNK;
        return shape;
      }
    }
    return UNK;
  }
  if (head === "-") {
    const t = typeOf(core, env, pt);
    if (t.kind === "int" || t.kind === "float" || t.kind === "uint") return t;
    if (t.kind === "char") return INT; // negating a char gives the Int of its code
    return t.kind === "A" ? A : UNK;
  }
  if (head === "!!") {
    const t = typeOf(core, env, pt);
    if (t.kind === "int" || t.kind === "addr" || t.kind === "uint") return t;
    if (t.kind === "char") return INT;
    return t.kind === "A" ? A : UNK;
  }
  if (head === "!") return A;
  if (head === "||") {
    // Boundary norm: the surface answer is the length
    // alone (Int; !_ where x is absent, as arithmetic's
    // !_ side rides its Int type). The internal
    // descriptor is not a surface type.
    return INT;
  }
  return typeOf(core, env, pt);
}

/** Classify a get's key the way the value stage reads it:
 *  a literal name, a literal position, the one-position key
 *  (`~k` / `[k]`), a slice (a range key), a dynamic key
 *  (designer, 2026-12-11: a bare mouth's number is a
 *  dynamic position, `k~` over a whole-vessel binding a
 *  dynamic name — the reader marks both), or anything else. */
function keyKind(key: Tree): "name" | "pos" | "one" | "slice" | "dynpos" | "dynname" | "other" {
  if (key.type === "marked" && key.marks.length === 1 && key.marks[0] === "dynpos") return "dynpos";
  if (key.type === "marked" && key.marks.length === 1 && key.marks[0] === "dynname") return "dynname";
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
  if (kind === "dynpos" || kind === "dynname") {
    // A dynamic key can land on any element or field,
    // so the answer type is their join — recorded
    // honestly, never extrapolated past the covered
    // shape. A dynamic name on a fieldless target,
    // and a dynamic position on an address (the
    // content is the hardware side's), stay unknown.
    if (target.kind === "struct") {
      const types = target.fields.map(([, t]) => t);
      return types.length === 0 ? UNK : types.reduce(join);
    }
    if (kind === "dynname") return UNK;
    if (target.kind === "str") return CHAR;
    if (target.kind === "range") return target.elem === "char" ? CHAR : INT;
    if (target.kind === "vessel") {
      const joined = target.items.length === 0 ? UNK : target.items.reduce(join);
      return target.rest ? join(joined, A) : joined;
    }
    if (target.kind === "A") return A;
    if (
      target.kind === "int" || target.kind === "char" ||
      target.kind === "float" || target.kind === "uint"
    ) return target; // a scalar reads as a List of one
    return UNK;
  }
  if (kind === "name") {
    if (target.kind !== "struct") return UNK;
    const field = target.fields.find(([name]) => name === keyName(key));
    return field !== undefined ? field[1] : UNK;
  }
  if (kind === "pos" || kind === "one") {
    if (target.kind === "str") return CHAR; // a string indexes as its chars
    if (target.kind === "range") {
      const elem = target.elem === "char" ? CHAR : INT; // a term carries the range's birth
      return kind === "one" ? vessel([elem]) : elem;
    }
    if (target.kind === "addr") return kind === "one" ? vessel([ADDR]) : UNK; // the content is the hardware side's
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
    if (target.kind === "str") return STR;
    if (target.kind === "range") return vessel([target.elem === "char" ? CHAR : INT], true); // the terms, as a List
    if (target.kind === "addr") return vessel([ADDR], true); // the unseen List of places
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

/** The determined type of an arithmetic operation, by the
 *  value stage's own rules: a float on either side makes a
 *  float; a char shifted by `+`/`-` against one number
 *  stays a char, and every other char operation is an Int;
 *  address arithmetic is its own domain (R62/R98). A side
 *  whose type is not traced leaves the answer untraced in
 *  the same way (A stays A, ? stays ?). */
function arithType(op: string, l: Type, r: Type): Type {
  // An untraced side leaves the domain open, but the
  // operation, when it answers, answers a value.
  if (l.kind === "unknown" || r.kind === "unknown") return A;
  if (l.kind === "addr" || r.kind === "addr") {
    if (l.kind === "addr" && r.kind === "addr") {
      if (op === "/") return INT;
      if (op === "%" || op === "+" || op === "-") return ADDR;
      return UNK; // no arrow in the address domain: the answer is a carried void
    }
    const num = l.kind === "addr" ? r : l;
    if (l.kind === "addr" && (num.kind === "int" || num.kind === "char" || num.kind === "uint") && op === "*") return ADDR;
    return UNK; // address and number mixed: a carried void
  }
  if (l.kind === "A" || r.kind === "A") return A;
  const num = (t: Type): boolean => t.kind === "int" || t.kind === "float" || t.kind === "char" || t.kind === "uint";
  if (!num(l) || !num(r)) return UNK;
  if (l.kind === "float" || r.kind === "float") return FLOAT;
  const chars = (l.kind === "char" ? 1 : 0) + (r.kind === "char" ? 1 : 0);
  if (chars === 1 && (op === "+" || op === "-")) return CHAR;
  // A UInt on either side moves the operation into the
  // ring: the answer is a UInt (the char shift above
  // keeps its birth rule first, as in the value stage).
  if (l.kind === "uint" || r.kind === "uint") return UINT;
  return INT;
}

/** The determined type of a bit operation: numbers and
 *  chars compute by their codes into an Int; two addresses
 *  stay an address; an address shifted by a number stays
 *  an address. A float has no bits here. */
function bitType(op: string, l: Type, r: Type): Type {
  if (l.kind === "unknown" || r.kind === "unknown") return A;
  if (l.kind === "addr" || r.kind === "addr") {
    if (l.kind === "addr" && r.kind === "addr") {
      return op === "&&" || op === "||" || op === ";;" ? ADDR : UNK;
    }
    if (l.kind === "addr" && (r.kind === "int" || r.kind === "char" || r.kind === "uint") && op === "<<") return ADDR;
    return UNK;
  }
  if (l.kind === "A" || r.kind === "A") return A;
  const word = (t: Type): boolean => t.kind === "int" || t.kind === "char" || t.kind === "uint";
  if (!word(l) || !word(r)) return UNK;
  // Bit operations with a UInt stay in the word.
  if (l.kind === "uint" || r.kind === "uint") return UINT;
  return INT;
}

/** The type of a range-family expression: a range whose
 *  birth follows its start — the left side, which for a
 *  re-stepped or capped range is the range it already is.
 *  A start that does not derive Char leaves the birth Int,
 *  as it was before char ranges were read. Presence is
 *  not typed here: a written !_ end seat voids the whole
 *  range at evaluation (range-end-void, #313 Q1), and a
 *  structure type already carries every written field
 *  seat in order (struct-field-void-seat). */
function rangeType(left: Tree, env: Env, pt: Pointed): Type {
  const lt = typeOf(left, env, pt);
  if (lt.kind === "char") return RANGE_CHAR;
  if (lt.kind === "range") return lt;
  return RANGE;
}

const ORDER_OPS = new Set(["<", "<=", ">", ">="]);

const COMPARISON_OPS = new Set(["<", "<=", "=", ">=", ">", "==", "!=", "!=="]);

function unwrapBracket(tree: Tree): Tree {
  return tree.type === "bracket" ? unwrapBracket(tree.inner) : tree;
}

/** The unit a literal tree carries, when it is the
 *  number family's 0 or 1 written as a literal, in the
 *  Int spelling or the Float spelling (0.0 / 1.0) —
 *  the value decides, so -0, whose value is 0, is the
 *  unit 0 too. The word spellings (0r… / 0b…) are
 *  bit-words on the control side, not the number
 *  family's units, and never answer here; neither
 *  does a 0u… char, whose text is not a number
 *  spelling. This is the value stage's own reading
 *  (evaluate.ts's unitLiteralValue), mirrored so the
 *  two cannot drift on what a unit is. */
function unitLiteralValue(tree: Tree): number | undefined {
  const t = unwrapBracket(tree);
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
  return unwrapBracket(tree).type === "literal";
}

/** Whether a standalone two-term order comparison is
 *  one of the six unit forms (2026-12-06): the unit on
 *  the left, a subject expression (not itself a bare
 *  literal) on the right — `0 < x`, `0 > x`, `0 <= x`,
 *  `0 >= x` (the unit 0 pairs with all four operators)
 *  and `1 <= x`, `1 >= x` (the unit 1 pairs only with
 *  the inclusive operators). `1 < x` and `1 > x` are
 *  NOT unit forms. The value stage's orderWitness
 *  decides by this same procedure; the type file
 *  mirrors it so the record can follow the witness. */
function isUnitForm(op: string, left: Tree, right: Tree): boolean {
  const lu = unitLiteralValue(left);
  if (lu === undefined) return false;
  if (unitLiteralValue(right) !== undefined || isBareLiteral(right)) return false;
  // The unit 0 pairs with every order operator; the
  // unit 1 only with the inclusive pair.
  if (lu === 1 && op !== "<=" && op !== ">=") return false;
  return true;
}

/** The recorded type of a comparison: the birth of the
 *  value the comparison answers with. The standing
 *  witness is the left, so the record is the left's
 *  type — except the unit forms, whose witness is the
 *  subject: there the record is the subject's birth,
 *  for the subjects the value stage actually carries
 *  (the number family and an open A; a Char subject
 *  only beside a Float-spelled unit, the one mix the
 *  value stage reads by code). Where the value stage
 *  leaves the mix unread (a Char beside an Int unit,
 *  a string, a place, a vessel), no subject is carried
 *  and the record keeps the left's type, as it stands.
 *  A chain — a comparison whose left is itself a
 *  comparison — is taken whole by the value stage's
 *  range reading before any link's witness is
 *  consulted, so the unit rule never reaches a link.
 *  The range reading answers the middle term — in
 *  tree shape, the outer node's `left.right` (for a
 *  deeper nesting, the term the outermost reading
 *  answers) — so the record is that term's birth
 *  (2026-12-06, the designer's ruling: the record
 *  follows what the chain answers; the leftmost
 *  term's birth stood here before, and parted from
 *  the carried value whenever the two differed). */
function comparisonType(op: string, left: Tree, right: Tree, env: Env, pt: Pointed): Type {
  if (
    left.type === "infix" &&
    COMPARISON_OPS.has(left.op) &&
    left.op !== "=" &&
    left.op !== "=="
  ) {
    return typeOf(left.right, env, pt);
  }
  if (op === "=" || op === "!=") {
    // The scalar seat (eq-scalar-seat, #313 Q1): where a
    // side's birth is known non-scalar — a string, a
    // vessel, a structure, a range, a product, a
    // function — no witness of that birth stands when
    // both sides are present, so the record does not
    // claim it; the answer's birth is unknown here
    // (presence itself is not this file's to state).
    // An open side (A, unknown, a union, a cell) keeps
    // the standing witness record below.
    const nonScalar = (t: Type): boolean =>
      t.kind === "str" || t.kind === "vessel" || t.kind === "struct" ||
      t.kind === "range" || t.kind === "product" || t.kind === "arrow" ||
      t.kind === "L";
    if (nonScalar(typeOf(left, env, pt)) || nonScalar(typeOf(right, env, pt))) return UNK;
  }
  if (ORDER_OPS.has(op) && isUnitForm(op, left, right)) {
    const lt = typeOf(left, env, pt);
    const rt = typeOf(right, env, pt);
    if (rt.kind === "int" || rt.kind === "float" || rt.kind === "uint" || rt.kind === "A") return rt;
    if (rt.kind === "char" && lt.kind === "float") return rt;
    return lt;
  }
  return typeOf(left, env, pt);
}

function infixType(op: string, left: Tree, right: Tree, env: Env, pt: Pointed = NO_POINTED): Type {
  if (op === "'") return getType(typeOf(left, env, pt), right);
  if (op === "@") return getType(typeOf(right, env, pt), left);
  if (RANGE_FAMILY.has(op)) return rangeType(left, env, pt);
  if (COMPARISON_OPS.has(op)) return comparisonType(op, left, right, env, pt);
  if (op === "&") return typeOf(right, env, pt);
  if (op === "|" || op === ";") return join(typeOf(left, env, pt), typeOf(right, env, pt));
  if (op === "#") return typeOf(left, env, pt); // a successful # answers the destination address itself
  if (op === ":") return typeOf(right, env, pt);
  if (op === "+" || op === "-" || op === "*" || op === "/" || op === "%" || op === "^") {
    return arithType(op, typeOf(left, env, pt), typeOf(right, env, pt));
  }
  // The bit operators and the shifts.
  return bitType(op, typeOf(left, env, pt), typeOf(right, env, pt));
}

/** One line of the type file: a definition's name and type.
 *  A definition line also carries its `size` — the node
 *  count of its own body tree (see bodyTreeSize) — the
 *  measure the .st's size section records. Inputs and
 *  addresses have no body here, so they carry none. */
export interface TypeLine {
  readonly name: string;
  readonly type: Type;
  readonly size?: number;
}

/** The size of a definition's body: its tree-node count,
 *  in exactly the count the compiled stage's substitution
 *  decision uses (compile.ts's treeSize/bodySize). A leaf
 *  (literal, name, unit, void) is 1; a bracket or a marked
 *  term is 1 plus its inside; an infix or an application
 *  is 1 plus both sides (function and argument); a
 *  product, construct, composition or point-free form is
 *  1 plus its parts; a structure is 1 plus its fields'
 *  values; a lambda is 1 plus its seats' defaults plus
 *  its body; a block body is 1 plus its rows (a plain row
 *  its tree, a branch row its condition plus its value).
 *  This is the definition's OWN size only — the expanded
 *  size, through other definitions, is not recorded. */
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
      return 1 + t.fields.reduce((n, f) => n + treeSize(f.value), 0) +
        (t.spread !== undefined ? treeSize(t.spread) : 0);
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

/** A definition's recorded size: the node count of its
 *  body tree. */
function bodyTreeSize(tree: Tree): number {
  return treeSize(tree);
}

/** One use of a name the file does not define. */
type InputUse = { kind: "range" } | { kind: "value" };

/** The uses of undefined names over every row of the
 *  file, definitions and plain lines alike. Bound names
 *  (parameters, structure fields) are not uses of an
 *  input, and a get's key is not read as a name at all
 *  (R21). A name with no definition has no birth in the
 *  file, so the reader reads it as a value wherever it
 *  stands — `w 5` is a construct, not an application —
 *  and only an operation that determines a type (the
 *  range family) pins it. */
function collectInputUses(rows: readonly ReadRow[], defined: ReadonlySet<string>): Map<string, InputUse[]> {
  const uses = new Map<string, InputUse[]>();
  const record = (name: string, use: InputUse): void => {
    if (defined.has(name)) return;
    const list = uses.get(name) ?? [];
    list.push(use);
    uses.set(name, list);
  };
  function walkBlock(body: BlockBody, bound: ReadonlySet<string>): void {
    for (const row of body.rows) {
      if (row.type === "row") walk(row.tree, bound);
      else {
        walk(row.cond, bound);
        if (row.value.type === "block") walkBlock(row.value, bound);
        else walk(row.value, bound);
      }
    }
  }
  function walk(t: Tree, bound: ReadonlySet<string>): void {
    switch (t.type) {
      case "name":
        if (!bound.has(t.text)) record(t.text, { kind: "value" });
        return;
      case "lambda": {
        const inner = new Set(bound);
        for (const n of t.params) inner.add(n);
        if (t.rows !== undefined) {
          for (const row of t.rows) {
            if (row.type === "name" && row.default !== undefined) walk(row.default, inner);
          }
        }
        if (t.body.type === "block") walkBlock(t.body, inner);
        else walk(t.body, inner);
        return;
      }
      case "struct": {
        const inner = new Set(bound);
        for (const f of t.fields) inner.add(f.name);
        for (const f of t.fields) walk(f.value, inner);
        if (t.spread !== undefined) walk(t.spread, bound);
        return;
      }
      case "infix": {
        if (t.op === "'") {
          walk(t.left, bound); // a literal key is not a name use
          // A dynamic key reads its mouth.
          if (
            t.right.type === "marked" &&
            (t.right.marks[0] === "dynpos" || t.right.marks[0] === "dynname")
          ) walk(t.right.core, bound);
          return;
        }
        if (t.op === "@") {
          walk(t.right, bound);
          return;
        }
        if (RANGE_FAMILY.has(t.op)) {
          for (const [side, other] of [[t.left, t.right], [t.right, t.left]] as const) {
            if (side.type === "name" && !bound.has(side.text)) {
              // The same exception as the parameter pins:
              // beside a char literal the use does not force
              // the name to Int — the range may be char-born,
              // and the name's birth is the caller's to give.
              const charBeside = other.type === "literal" && literalType(other.text).kind === "char";
              record(side.text, charBeside ? { kind: "value" } : { kind: "range" });
            }
          }
        }
        walk(t.left, bound);
        walk(t.right, bound);
        return;
      }
      default:
        for (const c of childrenOf(t)) walk(c, bound);
    }
  }
  for (const row of rows) walk(row.tree, new Set());
  return uses;
}

/** An input's type, from its uses: an operand of the
 *  range family is an Int; a name only stood with is a
 *  value, its type not determined here. */
function inputType(uses: readonly InputUse[]): Type {
  return uses.some((u) => u.kind === "range") ? INT : A;
}

/** A literal integer's value, read as a count: a
 *  literal under brackets, nothing else. */
function literalCount(tree: Tree): bigint | undefined {
  return staticCountOf(tree, () => undefined);
}

/** The first mouth of a countdown-shaped function
 *  definition, when the definition has that shape:
 *  a lambda in the plain-params spelling whose block
 *  body holds an exit branch testing the first mouth
 *  against 0 and a self-application passing that
 *  mouth decremented by a literal 1. Any other
 *  recursion shape is not read as a countdown. */
function countdownMouth(name: string, tree: Tree): string | undefined {
  if (tree.type !== "lambda" || tree.params.length === 0) return undefined;
  const p0 = tree.params[0] as string;
  if (tree.body.type !== "block") return undefined;
  let exit = false;
  let recurses = false;
  const scan = (t: Tree): void => {
    const apps: { head: string; args: { t: Tree; spread: boolean }[] }[] = [];
    applicationsOf(t, apps);
    for (const app of apps) {
      if (app.head !== name || app.args.length === 0) continue;
      let a = (app.args[0] as { t: Tree }).t;
      while (a.type === "bracket") a = a.inner;
      if (
        a.type === "infix" && a.op === "-" &&
        a.left.type === "name" && a.left.text === p0 &&
        literalCount(a.right) === 1n
      ) {
        recurses = true;
      }
    }
  };
  for (const row of tree.body.rows) {
    if (row.type === "branch") {
      const c = row.cond;
      if (
        c.type === "infix" && c.op === "=" &&
        c.left.type === "name" && c.left.text === p0 &&
        literalCount(c.right) === 0n
      ) {
        exit = true;
      }
      if (row.value.type === "block") {
        for (const t of blockTrees(row.value)) scan(t);
      } else {
        scan(row.value);
      }
    } else {
      scan(row.tree);
    }
  }
  return exit && recurses ? p0 : undefined;
}

/** The statically-determined repetition counts of
 *  the file, against the definitions that run the
 *  repetitions:
 *
 *  (a) a loop writing (a constellation the loop
 *  matcher recognizes) whose count resolves to a
 *  literal — the count stands against each fold
 *  definition, the writing that runs the loop, as
 *  a call's count stands against its caller;
 *
 *  (b) a countdown-shaped function applied with a
 *  statically-determined first argument — the
 *  count stands against the calling definition.
 *  A definition applying a countdown with several
 *  different static counts states no one count and
 *  records nothing.
 *
 *  A count that does not resolve — a parameter, a
 *  computed expression, an input — and a negative
 *  count record nothing: absence is the open case. */
function collectCounts(
  defs: readonly { readonly name: string; readonly tree: Tree }[],
  constellations: readonly LoopConstellation[],
  resolveName: (name: string) => Tree | undefined,
): Map<string, bigint> {
  const counts = new Map<string, bigint>();
  const record = (name: string, n: bigint | undefined): void => {
    if (n === undefined || n < 0n || counts.has(name)) return;
    counts.set(name, n);
  };
  for (const c of constellations) {
    const n = staticCountOf(c.count, resolveName);
    for (const f of c.foldNames) record(f, n);
  }
  const countdowns = new Set<string>();
  const seenNames = new Set<string>();
  for (const d of defs) {
    if (seenNames.has(d.name)) continue; // the first definition of a name is the name
    seenNames.add(d.name);
    if (countdownMouth(d.name, d.tree) !== undefined) countdowns.add(d.name);
  }
  if (countdowns.size > 0) {
    for (const d of defs) {
      if (counts.has(d.name)) continue;
      const apps: { head: string; args: { t: Tree; spread: boolean }[] }[] = [];
      applicationsOf(d.tree, apps);
      const found = new Set<string>();
      for (const app of apps) {
        if (!countdowns.has(app.head) || app.args.length === 0) continue;
        const n = staticCountOf((app.args[0] as { t: Tree }).t, resolveName);
        if (n !== undefined && n >= 0n) found.add(n.toString());
      }
      if (found.size === 1) record(d.name, BigInt([...found][0] as string));
    }
  }
  return counts;
}

/** Derive the type file for a whole Sign source: one
 *  signature per definition, in the order written, then
 *  the inputs the file uses without defining. The source
 *  is read, never modified. */
export function deriveTypes(source: string, header?: ReadonlyMap<string, HeaderSig>, imports?: ImportSources): { lines: TypeLine[]; inputs: TypeLine[]; addresses: TypeLine[]; counts: { name: string; count: number }[]; text: string } {
  const { rows } = readProgram(source, header, imports !== undefined ? { imports } : undefined);
  const defs = rows.filter((r) => r.type === "define");
  const entries = defs.map((d) => [d.name, d.tree] as const);
  // The statically-determined repetition counts,
  // recorded against the definitions that run the
  // repetitions (see collectCounts). Names resolve
  // to their first definition, as on every stage.
  const firstTree = new Map<string, Tree>();
  for (const d of defs) if (!firstTree.has(d.name)) firstTree.set(d.name, d.tree);
  const resolveName = (name: string): Tree | undefined => firstTree.get(name);
  const constellations = loopConstellations(rows);
  const counts = collectCounts(defs, constellations, resolveName);
  const first = solve(entries, new Map());
  // The pointed types: a definition holding an address
  // (`p : $inc`, or a name for one) points at the pointed
  // function's type, derived against the solved types.
  const trees = new Map(entries);
  const pointed = new Map<string, Type>();
  const pointedOf = (tree: Tree, seen: Set<string>): Type | undefined => {
    if (tree.type === "marked" && tree.marks[0] === "$") return typeOf(tree.core, first);
    if (tree.type === "bracket") return pointedOf(tree.inner, seen);
    if (tree.type === "name" && !seen.has(tree.text)) {
      const target = trees.get(tree.text);
      if (target === undefined) return undefined;
      seen.add(tree.text);
      try { return pointedOf(target, seen); } finally { seen.delete(tree.text); }
    }
    return undefined;
  };
  for (const [name, tree] of entries) {
    const p = pointedOf(tree, new Set());
    if (p !== undefined) pointed.set(name, p);
  }
  // The $ lift sites: for every named function the file
  // lifts, the shapes of its sites — a shape for each
  // distinct row of captured arguments' types. A lifted
  // function lives on the heap as a value, in a cell,
  // and any of the sites' shapes is what a $ of that
  // function in this file can hold, so the cell's
  // content type W is their union (a single shape stands
  // as itself). The union rides the pointed map under
  // the function's $ spelling — a key no name can take,
  // as the ledger's address values are.
  const liftShapes = new Map<string, Type[]>();
  const recordSite = (fn: string, shape: Type): void => {
    const list = liftShapes.get(fn) ?? [];
    if (!list.some((s) => printType(s) === printType(shape))) list.push(shape);
    liftShapes.set(fn, list);
  };
  for (const [, tree] of entries) collectLiftSites(tree, first, pointed, new Set(), recordSite);
  for (const [fn, shapes] of liftShapes) {
    pointed.set(`$${fn}`, shapes.length === 1 ? (shapes[0] as Type) : { kind: "union", items: shapes });
  }
  // The address ledger: every # write to one address
  // value declares what stands at that address, and
  // every @ read at the same value takes it back out —
  // the written values' types are solved here and
  // carried in the same map, keyed by the address value
  // itself. The ledger line states the place's shape —
  // how the file touches the place. A place the file
  // both writes and reads is a heap cell, Cell(W),
  // holding the written values' type; a place it only
  // writes is a sink, Sink(W), whose W is the written
  // values' type — `#` writes one value, never a list
  // handed over element by element; a place it only
  // reads is an input, Input(E) — `@` reads one value,
  // whose type does not settle in the file, so E
  // stands open.
  // Writes whose values disagree leave the shape's
  // content open — the shape itself is a fact the file
  // does know.
  const writes = new Map<string, Tree[]>();
  const reads = new Set<string>();
  for (const [, tree] of entries) collectAddressUses(tree, first, writes, reads);
  const addresses: TypeLine[] = [];
  for (const [key, written] of writes) {
    let joined: Type | undefined;
    for (const w of written) {
      const t = typeOf(w, first, pointed);
      joined = joined === undefined ? t : join(joined, t);
    }
    const content = joined ?? UNK;
    const type: Type = reads.has(key)
      ? { kind: "cell", of: content }
      : { kind: "sink", of: content };
    addresses.push({ name: key, type });
    pointed.set(key, type);
  }
  for (const key of reads) {
    if (!pointed.has(key)) {
      const type: Type = { kind: "input", of: UNK };
      addresses.push({ name: key, type });
      pointed.set(key, type);
    }
  }
  // The inputs: names used but not defined, typed by
  // their uses; the definitions are re-derived with them
  // in hand.
  const uses = collectInputUses(rows, new Set(entries.map(([n]) => n)));
  const inputs: TypeLine[] = [...uses].map(([name, u]) => ({ name, type: inputType(u) }));
  const base: Env = new Map(inputs.map((i) => [i.name, i.type] as const));
  const solved =
    pointed.size === 0 && inputs.length === 0 ? first : solve(entries, base, pointed);
  const derived = defs.map((d) => ({ name: d.name, type: solved.get(d.name) as Type }));
  const prepared = prepareMeasure(rows, defs, constellations, resolveName);
  const measured = measureLines(source, header, defs, derived, solved, pointed, prepared);
  // Each definition's own size, from its read tree, in
  // first-wins order (a repeated name keeps its first
  // definition's size, as it keeps its first type).
  const sizeOf = new Map<string, number>();
  for (const d of defs) if (!sizeOf.has(d.name)) sizeOf.set(d.name, bodyTreeSize(d.tree));
  const lines: TypeLine[] = measured.map((l) => {
    const size = sizeOf.get(l.name);
    return size === undefined ? l : { ...l, size };
  });
  const width = Math.max(...[...lines, ...inputs].map((l) => l.name.length), 0);
  const parts = lines.map((l) => `${l.name.padEnd(width)} : ${printType(l.type)}`);
  if (inputs.length > 0) {
    parts.push("inputs");
    for (const i of inputs) parts.push(`${i.name.padEnd(width)} : ${printType(i.type)}`);
  }
  if (addresses.length > 0) {
    parts.push("addresses");
    const aw = Math.max(...addresses.map((a) => a.name.length), 0);
    for (const a of addresses) parts.push(`${a.name.padEnd(aw)} : ${printType(a.type)}`);
  }
  if (lines.length > 0) {
    parts.push("sizes");
    for (const l of lines) parts.push(`${l.name.padEnd(width)} : ${l.size as number}`);
  }
  // The counts, in the definitions' own order (a
  // repeated name keeps its first line, as it keeps
  // its first type and size).
  const countLines: { name: string; count: number }[] = [];
  {
    const seen = new Set<string>();
    for (const l of lines) {
      if (seen.has(l.name)) continue;
      seen.add(l.name);
      const n = counts.get(l.name);
      if (n !== undefined) countLines.push({ name: l.name, count: Number(n) });
    }
  }
  if (lines.length > 0 && countLines.length > 0) {
    parts.push("counts");
    for (const c of countLines) {
      parts.push(`${c.name.padEnd(width)} : ${counts.get(c.name) as bigint}`);
    }
  }
  return { lines, inputs, addresses, counts: countLines, text: parts.join("\n") };
}

/** Collect a file's address traffic: an infix # whose
 *  left side stands for one address value writes its
 *  right side to that address; a prefix @ at one
 *  address value reads the place. */
function collectAddressUses(tree: Tree, env: Env, writes: Map<string, Tree[]>, reads: Set<string>): void {
  if (tree.type === "infix" && tree.op === "#") {
    const key = addressKeyOf(tree.left, env);
    if (key !== undefined) {
      const list = writes.get(key) ?? [];
      list.push(tree.right);
      writes.set(key, list);
    }
  }
  if (tree.type === "marked" && tree.marks[0] === "@") {
    const key = addressKeyOf(tree.core, env);
    if (key !== undefined) reads.add(key);
  }
  for (const c of childrenOf(tree)) collectAddressUses(c, env, writes, reads);
}

/** The birth of a measured value, as a type: the kind
 *  the value stage itself gives the value. A function,
 *  a delay, a view and a void have no birth to state
 *  here, and a sequence too long to spell out is
 *  stated by its elements' joined birth. */
function birthOf(v: Value): Type | undefined {
  switch (v.type) {
    case "int":
      return INT;
    case "uint":
      return UINT;
    case "float":
      return FLOAT;
    case "char":
      return CHAR;
    case "str":
      return STR;
    case "range":
      return v.elem === "char" ? RANGE_CHAR : RANGE;
    case "place":
      return addrOf(`0x${v.at.toString(16)}`);
    case "seq": {
      if (v.items.length === 0) return vessel([]);
      const births: Type[] = [];
      for (const item of v.items) {
        const b = birthOf(item);
        if (b === undefined) return undefined;
        births.push(b);
      }
      if (births.length > 32) {
        let joined: Type | undefined;
        for (const b of births) joined = joined === undefined ? b : join(joined, b);
        return vessel([joined ?? A], true);
      }
      return vessel(births);
    }
    case "struct": {
      const fields: (readonly [string, Type])[] = [];
      for (const [name, fv] of v.fields) {
        const b = birthOf(fv);
        if (b === undefined) return undefined;
        fields.push([name, b] as const);
      }
      return { kind: "struct", fields };
    }
    default:
      return undefined;
  }
}

/** The defined name a definition's tree applies, when
 *  the tree is an application standing on one name —
 *  the call whose answer the definition measures. */
function appliedName(tree: Tree): string | undefined {
  let head: Tree = tree;
  let sawApply = false;
  while (head.type === "apply" || head.type === "bracket") {
    if (head.type === "apply") {
      sawApply = true;
      head = head.fn;
    } else {
      head = head.inner;
    }
  }
  return sawApply && head.type === "name" ? head.text : undefined;
}

/** The tail of an arrow chain — what the function
 *  answers — and the chain with its tail replaced. */
function arrowTail(t: Type): Type {
  return t.kind === "arrow" ? arrowTail(t.to) : t;
}
function withTail(t: Type, tail: Type): Type {
  return t.kind === "arrow" ? arrow(t.from, withTail(t.to, tail)) : tail;
}

/** The applications standing in a tree, peeled: each
 *  apply chain standing on one name, with its
 *  arguments as the reader folded them — a top
 *  construct opens into separate arguments, a bracket
 *  stays one spread argument, as at a call site in
 *  typeOf. Applications inside the arguments are
 *  collected too. */
function applicationsOf(
  tree: Tree,
  out: { head: string; args: { t: Tree; spread: boolean }[] }[],
): void {
  if (tree.type === "apply") {
    const raw: Tree[] = [];
    let head: Tree = tree;
    while (head.type === "apply") {
      raw.unshift(head.arg);
      head = head.fn;
    }
    if (head.type === "name") {
      const args: { t: Tree; spread: boolean }[] = [];
      const pushArg = (t: Tree, top: boolean): void => {
        if (top && t.type === "construct") {
          for (const item of t.items) pushArg(item, false);
          return;
        }
        args.push({
          t,
          spread:
            top &&
            (t.type === "bracket" ||
              (t.type === "marked" && t.marks.includes("_~"))),
        });
      };
      for (const a of raw) pushArg(a, true);
      out.push({ head: head.text, args });
    } else {
      applicationsOf(head, out);
    }
    for (const a of raw) applicationsOf(a, out);
    return;
  }
  for (const c of childrenOf(tree)) applicationsOf(c, out);
}

/** An arrow's seats, in order, and the chain rebuilt
 *  with other seats over the same tail. */
function seatsOf(t: Type): Type[] {
  const seats: Type[] = [];
  let cur = t;
  while (cur.kind === "arrow") {
    seats.push(cur.from);
    cur = cur.to;
  }
  return seats;
}
function withSeats(t: Type, seats: readonly Type[]): Type {
  let acc = arrowTail(t);
  for (let i = seats.length - 1; i >= 0; i -= 1) acc = arrow(seats[i] as Type, acc);
  return acc;
}

/** Pair arguments to seats the way an application
 *  consumes them: a spread vessel that is the whole
 *  remaining argument opens over the mouths, unless
 *  the seat itself takes a vessel whole. Returns the
 *  argument type paired to each seat, where an
 *  argument reached it. */
function pairSeats(
  seats: readonly Type[],
  args: readonly { t: Type; spread: boolean }[],
): (Type | undefined)[] {
  const paired: (Type | undefined)[] = seats.map(() => undefined);
  const queue = [...args];
  let si = 0;
  while (queue.length > 0 && si < seats.length) {
    const head = queue[0] as { t: Type; spread: boolean };
    const seat = seats[si] as Type;
    const core = seat.kind === "defaulted" ? seat.seat : seat;
    if (head.spread && head.t.kind === "vessel" && core.kind !== "vessel") {
      queue.splice(0, 1, ...head.t.items.map((t) => ({ t, spread: false })));
      continue;
    }
    paired[si] = head.t;
    queue.shift();
    si += 1;
  }
  return paired;
}

/** Settle one seat from the types the shown calls
 *  passed to it, where they all agree: the left of an
 *  arrow is the type of the value passed. A plain
 *  seat takes the agreed type where it traces more
 *  than the derived seat and the two do not disagree.
 *  A bracket seat takes its value whole: an open
 *  sequence pattern keeps its openness and takes the
 *  elements' agreed birth; a fixed pattern takes the
 *  agreed vessel — or the agreed structure, whose
 *  key names carry the field types the pattern opens
 *  by name. A defaulted seat settles its seat part. */
function settleSeat(seat: Type, candidates: readonly Type[]): Type {
  if (candidates.length === 0) return seat;
  const agreed = candidates[0] as Type;
  if (!candidates.every((t) => printType(t) === printType(agreed))) return seat;
  if (agreed.kind === "arrow" || agreed.kind === "L" || agreed.kind === "unknown") return seat;
  if (seat.kind === "defaulted") {
    const inner = settleSeat(seat.seat, candidates);
    return inner === seat.seat ? seat : { kind: "defaulted", seat: inner, def: seat.def };
  }
  if (seat.kind === "vessel") {
    if (seat.rest) {
      // An open pattern: the elements' births must all
      // agree across every candidate vessel.
      let elem: Type | undefined;
      for (const c of candidates) {
        if (c.kind !== "vessel") return seat;
        for (const item of c.items) {
          if (elem === undefined) elem = item;
          else if (printType(item) !== printType(elem)) return seat;
        }
      }
      if (elem === undefined) return seat;
      const cur = seat.items[seat.items.length - 1] ?? A;
      if (lessKnown(elem) < lessKnown(cur) && matches(elem, cur)) return vessel([elem], true);
      return seat;
    }
    // A fixed pattern states no types of its own when
    // every element is still untraced: the passed
    // value's type — a vessel, or a structure whose
    // pairs carry the types — is the seat's type.
    if (seat.items.every((i) => i.kind === "A" || i.kind === "unknown")) return agreed;
    if (lessKnown(agreed) < lessKnown(seat) && matches(agreed, seat)) return agreed;
    return seat;
  }
  if (lessKnown(agreed) < lessKnown(seat) && matches(agreed, seat)) return agreed;
  return seat;
}

/** A prepared measurement for a file holding a
 *  statically-counted loop writing: the values to
 *  measure from, and the loop definitions' births
 *  stated outright (a name present with an undefined
 *  birth has none — its evaluated value, if any, is
 *  not the loop definition's). */
interface PreparedMeasure {
  readonly values: ReadonlyMap<number, Value>;
  readonly birthOverrides: ReadonlyMap<string, Type | undefined>;
}

/** The small count a loop writing is measured at
 *  when its own count is statically determined:
 *  large enough to show the initial value and the
 *  step as separate elements, small enough that
 *  materializing it costs nothing. */
const SURROGATE_COUNT = 2n;

/** The birth of a sequence of `count` copies of one
 *  element birth, by birthOf's own rule: the copies
 *  spelled out up to 32, the joined rest form past
 *  that (the join of copies of one birth is itself). */
function copiesBirth(elem: Type, count: bigint): Type {
  if (count <= 32n) return vessel(Array.from({ length: Number(count) }, () => elem));
  return vessel([elem], true);
}

/** The birth of the accumulator's sequence — the
 *  initial value followed by `count` copies of the
 *  step value — by birthOf's own rule. Past 32
 *  elements the births join; joining the step's
 *  birth in reaches its fixed point within a few
 *  rounds, as join either agrees, absorbs, or
 *  closes to unknown and then stands still. */
function accBirth(bInit: Type | undefined, bStep: Type | undefined, count: bigint): Type | undefined {
  if (bInit === undefined) return undefined;
  if (count === 0n) return vessel([bInit]);
  if (bStep === undefined) return undefined;
  if (count + 1n <= 32n) {
    return vessel([bInit, ...Array.from({ length: Number(count) }, () => bStep)]);
  }
  let joined = join(bInit, bStep);
  for (let i = 0; i < 4; i += 1) {
    const next = join(joined, bStep);
    if (printType(next) === printType(joined)) {
      joined = next;
      break;
    }
    joined = next;
  }
  return vessel([joined], true);
}

/** Prepare the measurement of a file that holds a
 *  loop writing whose count is statically
 *  determined, or undefined when it holds none (the
 *  caller then measures the source as written).
 *  Evaluating the loop writing itself would
 *  materialize the count sequence — at a count of
 *  tens of millions that is the whole memory — so
 *  the values are taken from the EXPANDED rows:
 *  the expansion is the same computation in its
 *  down form, which measures in constant space, and
 *  every definition outside the constellation
 *  stands in it with its own tree and line, the
 *  fold definitions included (their trees are the
 *  generated down calls). The loop definitions
 *  themselves have no expanded counterpart, so
 *  their sequence births are reconstructed: a
 *  surrogate evaluation of the writing at a small
 *  count gives the element births (the count
 *  sequence's term birth, the step value's, the
 *  initial value's), and the recorded count states
 *  how many copies of the step the true sequences
 *  hold. The reconstruction follows birthOf's own
 *  shapes: at count 0 the count sequence is void
 *  and the steps are the map itself; at count 1
 *  the count sequence collapses to its one term and
 *  the steps are the one step value; past that the
 *  sequences are vessels of the count's copies,
 *  joining into the rest form past 32 elements. */
function prepareMeasure(
  rows: readonly ReadRow[],
  defs: readonly { readonly line: number; readonly name: string; readonly tree: Tree }[],
  constellations: readonly LoopConstellation[],
  resolveName: (name: string) => Tree | undefined,
): PreparedMeasure | undefined {
  const statics = constellations.filter((c) => {
    const n = staticCountOf(c.count, resolveName);
    return n !== undefined && n >= 0n;
  });
  if (statics.length === 0) return undefined;
  const runRows = (rs: readonly ReadRow[]): Map<number, Value> => {
    const byLine = new Map<number, Value>();
    try {
      const result = evaluateRows(rs, { workLimit: 2_000_000 });
      for (const lv of result.values) if (lv.value !== undefined) byLine.set(lv.line, lv.value);
    } catch {
      // Best-effort, as every measurement here: a
      // run that does not complete measures nothing.
    }
    return byLine;
  };
  const values = runRows(expandLoopRows(rows));
  const surrogate = runRows(loopSurrogateRows(rows, resolveName, SURROGATE_COUNT));
  const surrogateByName = new Map<string, Value>();
  for (const d of defs) {
    const v = surrogate.get(d.line);
    if (v !== undefined && !surrogateByName.has(d.name)) surrogateByName.set(d.name, v);
  }
  const elemBirth = (v: Value | undefined): Type | undefined => {
    if (v === undefined) return undefined;
    if (v.type !== "seq") return birthOf(v);
    const first = v.items[0];
    return first === undefined ? undefined : birthOf(first);
  };
  const birthOverrides = new Map<string, Type | undefined>();
  for (const c of statics) {
    const n = staticCountOf(c.count, resolveName) as bigint;
    const accValue = surrogateByName.get(c.accName);
    const bInit = accValue !== undefined && accValue.type === "seq" ? elemBirth(accValue) : undefined;
    let bStep: Type | undefined;
    if (c.stepsName !== undefined) bStep = elemBirth(surrogateByName.get(c.stepsName));
    if (bStep === undefined && accValue !== undefined && accValue.type === "seq") {
      const second = accValue.items[1];
      if (second !== undefined) bStep = birthOf(second);
    }
    birthOverrides.set(c.accName, accBirth(bInit, bStep, n));
    if (c.cntName !== undefined) {
      const bCnt = elemBirth(surrogateByName.get(c.cntName));
      birthOverrides.set(
        c.cntName,
        n === 0n || bCnt === undefined ? undefined : n === 1n ? bCnt : copiesBirth(bCnt, n),
      );
    }
    if (c.stepsName !== undefined) {
      birthOverrides.set(
        c.stepsName,
        n === 0n || bStep === undefined ? undefined : n === 1n ? bStep : copiesBirth(bStep, n),
      );
    }
  }
  return { values, birthOverrides };
}

/** Measure the file's own shown code: run it in the
 *  value stage (bounded, best-effort — a file that
 *  does not run to answers measures nothing) and let
 *  the observed births settle what derivation left
 *  open. A value definition takes its measured birth
 *  where the derived type is still untraced and the
 *  two do not disagree; a function's return tail
 *  takes the birth every measured application of it
 *  in the file agrees on; and its seats take the
 *  types of the values those applications passed —
 *  the left of an arrow is the passed value's type.
 *  Nothing measured is extrapolated: a definition
 *  the shown code never brings to a value keeps its
 *  derived type. A prepared measurement (a
 *  statically-counted loop writing's) supplies the
 *  values and the loop definitions' births instead
 *  of running the source as written. */
function measureLines(
  source: string,
  header: ReadonlyMap<string, HeaderSig> | undefined,
  defs: readonly { readonly line: number; readonly name: string; readonly tree: Tree }[],
  lines: TypeLine[],
  solved: Env,
  pt: Pointed,
  prepared?: PreparedMeasure,
): TypeLine[] {
  let values: ReadonlyMap<number, Value>;
  if (prepared !== undefined) {
    values = prepared.values;
  } else {
    try {
      const result = evaluateProgram(source, {
        workLimit: 2_000_000,
        ...(header !== undefined ? { header } : {}),
      });
      const byLine = new Map<number, Value>();
      for (const lv of result.values) if (lv.value !== undefined) byLine.set(lv.line, lv.value);
      values = byLine;
    } catch {
      return lines;
    }
    if (values.size === 0) return lines;
  }
  const derivedByName = new Map(lines.map((l) => [l.name, l.type] as const));
  const births = new Map<string, Type>();
  const evidence = new Map<string, Type[]>();
  const seatEvidence = new Map<string, (Type | undefined)[][]>();
  const argType = (t: Tree): Type => {
    if (t.type === "name") {
      const b = births.get(t.text);
      if (b !== undefined) return b;
    }
    return typeOf(t, solved, pt);
  };
  for (const d of defs) {
    // A prepared measurement states a loop
    // definition's birth outright: present with an
    // undefined birth, the definition has none, and
    // its evaluated value (the expanded run's, at
    // the accumulator's own line) is not its birth.
    const overridden = prepared?.birthOverrides.has(d.name) ?? false;
    const v = values.get(d.line);
    if (!overridden && v === undefined) continue;
    const b = overridden
      ? (prepared as PreparedMeasure).birthOverrides.get(d.name)
      : v !== undefined
        ? birthOf(v)
        : undefined;
    if (b === undefined) continue;
    births.set(d.name, b);
    const head = appliedName(d.tree);
    if (head !== undefined && head !== d.name) {
      const list = evidence.get(head) ?? [];
      list.push(b);
      evidence.set(head, list);
    }
    const apps: { head: string; args: { t: Tree; spread: boolean }[] }[] = [];
    applicationsOf(d.tree, apps);
    for (const app of apps) {
      if (app.head === d.name) continue;
      const callee = derivedByName.get(app.head);
      if (callee === undefined || callee.kind !== "arrow") continue;
      const paired = pairSeats(
        seatsOf(callee),
        app.args.map((a) => ({ t: argType(a.t), spread: a.spread })),
      );
      const list = seatEvidence.get(app.head) ?? [];
      list.push(paired);
      seatEvidence.set(app.head, list);
    }
  }
  if (births.size === 0) return lines;
  return lines.map((l) => {
    const derived = l.type;
    if (derived.kind === "arrow") {
      let type: Type = derived;
      const perCall = seatEvidence.get(l.name);
      if (perCall !== undefined && perCall.length > 0) {
        const seats = seatsOf(type);
        const settled = seats.map((seat, i) => {
          const candidates: Type[] = [];
          for (const paired of perCall) {
            const c = paired[i];
            if (c !== undefined) candidates.push(c);
          }
          return settleSeat(seat, candidates);
        });
        if (settled.some((s, i) => printType(s) !== printType(seats[i] as Type))) {
          type = withSeats(type, settled);
        }
      }
      const ev = evidence.get(l.name);
      if (ev !== undefined && ev.length > 0) {
        const agreed = ev[0] as Type;
        if (ev.every((t) => printType(t) === printType(agreed))) {
          const tail = arrowTail(type);
          if (lessKnown(agreed) < lessKnown(tail) && matches(agreed, tail)) {
            type = withTail(type, agreed);
          }
        }
      }
      return type === derived ? l : { name: l.name, type };
    }
    if (derived.kind === "L") return l;
    const b = births.get(l.name);
    if (b === undefined) return l;
    if (printType(b) === printType(derived)) return l;
    if (lessKnown(b) < lessKnown(derived) && matches(b, derived)) {
      return { name: l.name, type: b };
    }
    return l;
  });
}

/** The .st test file a source is paired with: the same
 *  name, in the same folder, with the extension exchanged
 *  for `.st` (appended when the source name has none).
 *  It is a test evaluated by the same evaluator as the
 *  .sn and a type-collection proxy — never a generated
 *  type header. */
export function stNameFor(sourceName: string): string {
  const dot = sourceName.lastIndexOf(".");
  const slash = Math.max(sourceName.lastIndexOf("/"), sourceName.lastIndexOf("\\"));
  return dot > slash + 1 ? `${sourceName.slice(0, dot)}.st` : `${sourceName}.st`;
}

function tokenizeType(text: string): string[] {
  const toks: string[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i] as string;
    if (/\s/u.test(ch)) { i += 1; continue; }
    if (ch === "-" && text[i + 1] === ">") { toks.push("->"); i += 2; continue; }
    if ("[](),:~".includes(ch)) { toks.push(ch); i += 1; continue; }
    let j = i;
    while (j < text.length && !/[\s[\](),:~]/u.test(text[j] as string) && !(text[j] === "-" && text[j + 1] === ">")) j += 1;
    toks.push(text.slice(i, j));
    i = j;
  }
  return toks;
}

function atomType(tok: string): Type {
  switch (tok) {
    case "A": return A;
    case "L": return L;
    case "Int": return INT;
    case "UInt": return UINT;
    case "Float": return FLOAT;
    case "Char": return CHAR;
    case "Str": return STR;
    case "Range": return RANGE;
    case "Addr": return ADDR;
    case "?": return UNK;
    default:
      if (tok.startsWith("$") || /^0x[0-9A-Fa-f]+$/u.test(tok) || /^[0-9]+x[0-9A-Fa-f]+$/u.test(tok)) return addrOf(tok);
      throw new Error(`a type file holds no type named ${tok}`);
  }
}

/** A reader for the printed derivation text / internal
 *  pin transport — read back in as a header. This text
 *  is not the .st test file and is never written beside
 *  the source as one. The grammar is printType's own output read
 *  back: a seat, then the arrow chain; a seat may carry
 *  its default after a colon. Inside brackets, an atom
 *  followed by a colon opens a structure's fields. */
class TypeParser {
  private pos = 0;
  constructor(private readonly toks: readonly string[]) {}
  atEnd(): boolean { return this.pos >= this.toks.length; }
  private peek(k = 0): string | undefined { return this.toks[this.pos + k]; }
  private next(): string {
    const t = this.toks[this.pos] as string;
    this.pos += 1;
    return t;
  }
  private expect(tok: string): void {
    const got = this.next();
    if (got !== tok) throw new Error(`a type file does not parse: expected ${tok}, found ${got}`);
  }
  parseType(): Type {
    const seat = this.parseSeat();
    if (this.peek() === "->") {
      this.next();
      return arrow(seat, this.parseType());
    }
    return seat;
  }
  private parseSeat(): Type {
    const prim = this.parsePrimary();
    if (this.peek() === ":") {
      this.next();
      const def = this.parsePrimary();
      return { kind: "defaulted", seat: prim, def };
    }
    return prim;
  }
  private parsePrimary(): Type {
    const tok = this.next();
    if (tok === "(") {
      const first = this.parseType();
      if (this.peek() === ",") {
        const items = [first];
        while (this.peek() === ",") {
          this.next();
          items.push(this.parseType());
        }
        this.expect(")");
        return { kind: "product", items };
      }
      this.expect(")");
      return first;
    }
    if (tok === "[") return this.parseBracket();
    // The interaction shapes: a cell, an input and a
    // sink hold their content's type in parentheses —
    // `#` writes one value and `@` reads one value, so
    // no List stands inside a Sink. The old spellings
    // Sink(List W) and Stream(E) still parse, as the
    // shapes they named; a union lists its members the
    // way a product lists its items.
    if (tok === "Cell" || tok === "Input" || tok === "Stream") {
      this.expect("(");
      const of = this.parseType();
      this.expect(")");
      return tok === "Cell" ? { kind: "cell", of } : { kind: "input", of };
    }
    if (tok === "Sink") {
      this.expect("(");
      if (this.peek() === "List") this.next();
      const of = this.parseType();
      this.expect(")");
      return { kind: "sink", of };
    }
    if (tok === "Union") {
      this.expect("(");
      const items = [this.parseType()];
      while (this.peek() === ",") {
        this.next();
        items.push(this.parseType());
      }
      this.expect(")");
      return { kind: "union", items };
    }
    return atomType(tok);
  }
  private parseBracket(): Type {
    if (this.peek() === "]") {
      this.next();
      return vessel([]);
    }
    const first = this.peek() as string;
    if (/^[A-Za-z_][A-Za-z0-9_]*$/u.test(first) && this.peek(1) === ":") {
      const fields: [string, Type][] = [];
      while (this.peek() !== "]") {
        const name = this.next();
        this.expect(":");
        fields.push([name, this.parseType()]);
      }
      this.next();
      return { kind: "struct", fields };
    }
    const items: Type[] = [];
    let rest = false;
    while (this.peek() !== "]") {
      if (this.peek() === "~") {
        this.next();
        this.parseType(); // the rest marker repeats the last item's type
        rest = true;
        break;
      }
      items.push(this.parseType());
    }
    this.expect("]");
    return vessel(items, rest);
  }
}

/** One designer-asserted mouth kind as the .st
 *  `assertions` section states it: the definition,
 *  the mouth's index, and the asserted kind. An
 *  axiom, not a derivation — see AssertedKind. */
export interface AssertionLine {
  readonly name: string;
  readonly mouth: number;
  readonly kind: AssertedKind;
}

/** The .st spelling of an asserted kind: `?` no claim,
 *  `scalar` a non-vessel, `record(K)` a vessel of
 *  element kind K, `shapes 1 [K] 2 [K K] tail K` a
 *  vessel separated by length. */
export function printAssertedKind(kind: AssertedKind): string {
  switch (kind.t) {
    case "unknown":
      return "?";
    case "scalar":
      return "scalar";
    case "record":
      return `record(${printAssertedKind(kind.elem)})`;
    case "shapes": {
      // A shapes kind in an alternative's position
      // stands in parentheses: bare, its alternatives
      // would read as the outer kind's own.
      const atPos = (k: AssertedKind): string =>
        k.t === "shapes" ? `(${printAssertedKind(k)})` : printAssertedKind(k);
      const alts = kind.alts.map(
        (a) => `${a.len} [${a.pos.map(atPos).join(" ")}]`,
      );
      if (kind.tail !== undefined) alts.push(`tail ${printAssertedKind(kind.tail)}`);
      return `shapes ${alts.join(" ")}`;
    }
  }
}

/** Read one asserted kind's .st spelling back. The
 *  grammar is printAssertedKind's own output; anything
 *  else is a format error, refused loudly — an axiom
 *  misread is worse than an axiom refused. */
export function parseAssertedKind(text: string): AssertedKind {
  const toks = tokenizeType(text);
  let pos = 0;
  const peek = (): string | undefined => toks[pos];
  const next = (): string => {
    const t = toks[pos] as string;
    pos += 1;
    return t;
  };
  const parse = (): AssertedKind => {
    const tok = next();
    if (tok === "(") {
      const inner = parse();
      if (next() !== ")") throw new Error(`an asserted kind does not parse: ${text}`);
      return inner;
    }
    if (tok === "?") return { t: "unknown" };
    if (tok === "scalar") return { t: "scalar" };
    if (tok === "record") {
      if (next() !== "(") throw new Error(`an asserted kind does not parse: ${text}`);
      const elem = parse();
      if (next() !== ")") throw new Error(`an asserted kind does not parse: ${text}`);
      return { t: "record", elem };
    }
    if (tok === "shapes") {
      const alts: { len: number; pos: AssertedKind[] }[] = [];
      let tail: AssertedKind | undefined;
      while (peek() !== undefined && peek() !== "]" && peek() !== ")") {
        if (peek() === "tail") {
          next();
          tail = parse();
          break;
        }
        const lenTok = next();
        if (!/^[0-9]+$/u.test(lenTok)) throw new Error(`an asserted kind does not parse: ${text}`);
        const len = Number(lenTok);
        if (next() !== "[") throw new Error(`an asserted kind does not parse: ${text}`);
        const positions: AssertedKind[] = [];
        while (peek() !== "]") {
          if (peek() === undefined) throw new Error(`an asserted kind does not parse: ${text}`);
          positions.push(parse());
        }
        next();
        if (positions.length !== len)
          throw new Error(
            `an asserted kind does not parse: a length-${len} alternative states ${positions.length} positions: ${text}`,
          );
        alts.push({ len, pos: positions });
      }
      if (alts.length === 0) throw new Error(`an asserted kind does not parse: ${text}`);
      return tail === undefined ? { t: "shapes", alts } : { t: "shapes", alts, tail };
    }
    throw new Error(`an asserted kind does not parse: ${text}`);
  };
  const kind = parse();
  if (pos !== toks.length) throw new Error(`an asserted kind does not parse: ${text}`);
  return kind;
}

/** Read a type file's text back into signatures: the
 *  definitions first, then each section under its
 *  marker line — the format's reserved words `inputs`,
 *  `addresses`, `sizes`, `counts`, `assertions`, each standing
 *  alone on its line. A size line and a count line
 *  are a name and a plain count, not a type, and
 *  they are returned apart (the header a file states
 *  uses neither). A definition with no count line
 *  has no statically-determined count: the absence
 *  is the open case, not a zero. A lone word that is
 *  not a marker is no content line either — every
 *  content line carries ` : ` — so it falls to the
 *  line check below and is refused as a format
 *  error: the file is machine-generated, and an
 *  unknown marker means a file this reader does
 *  not know. */
export function parseTypeFile(text: string): { lines: TypeLine[]; inputs: TypeLine[]; addresses: TypeLine[]; sizes: { name: string; size: number }[]; counts: { name: string; count: number }[]; assertions: AssertionLine[] } {
  const lines: TypeLine[] = [];
  const inputs: TypeLine[] = [];
  const addresses: TypeLine[] = [];
  const sizes: { name: string; size: number }[] = [];
  const counts: { name: string; count: number }[] = [];
  const assertions: AssertionLine[] = [];
  let section = 0;
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line === "") continue;
    // A marker line is exactly one reserved word and
    // nothing else; it only switches the section.
    if (line === "inputs") { section = 1; continue; }
    if (line === "addresses") { section = 2; continue; }
    if (line === "sizes") { section = 3; continue; }
    if (line === "counts") { section = 4; continue; }
    if (line === "assertions") { section = 5; continue; }
    if (section === 5) {
      // An assertion line names a mouth: the
      // definition, a dot, the mouth's index, then
      // the asserted kind. Designer-stated, never
      // derived; a line that does not parse is a
      // format error, refused loudly.
      const am = /^([A-Za-z_][A-Za-z0-9_]*)\.([0-9]+)\s+:\s+(.*)$/u.exec(line);
      if (am === null) throw new Error(`a type file line does not parse: ${line}`);
      assertions.push({
        name: am[1] as string,
        mouth: Number(am[2] as string),
        kind: parseAssertedKind(am[3] as string),
      });
      continue;
    }
    const m = /^([A-Za-z_][A-Za-z0-9_]*|0x[0-9A-Fa-f]+|[0-9]+x[0-9A-Fa-f]+)\s+:\s+(.*)$/u.exec(line);
    if (m === null) throw new Error(`a type file line does not parse: ${line}`);
    if (section === 3 || section === 4) {
      const digits = (m[2] as string).trim();
      if (!/^[0-9]+$/u.test(digits)) throw new Error(`a type file line does not parse: ${line}`);
      if (section === 3) sizes.push({ name: m[1] as string, size: Number(digits) });
      else counts.push({ name: m[1] as string, count: Number(digits) });
      continue;
    }
    const parser = new TypeParser(tokenizeType(m[2] as string));
    const type = parser.parseType();
    if (!parser.atEnd()) throw new Error(`a type file line does not parse: ${line}`);
    (section === 0 ? lines : section === 1 ? inputs : addresses).push({ name: m[1] as string, type });
  }
  return { lines, inputs, addresses, sizes, counts, assertions };
}

/** The header a type file states: per name, whether it is
 *  a function and — when the arrow is traced — how many
 *  mouths it has. The left of the arrow is the memory
 *  model itself (the mouths in the shape they lie in), so
 *  the count is all the reader needs: a bracket seat is
 *  one mouth, however many elements it holds, and a
 *  defaulted mouth is still one mouth. An untraced
 *  function (L) states no count. */
/** The shape of value a host can hand in for an input
 *  of this type, when the stated type is one: a number
 *  or a character, or an open sequence of them (a string
 *  is a sequence of characters). Any other stated type
 *  — an arrow, an abstract A, a structure — is not a
 *  shape this header hands to a compiler. A UInt is not
 *  a handed-in shape either, for now: the header's
 *  input kinds carry no word birth, so a UInt-typed
 *  input name is stated in the file but not handed in. */
function inputShapeOf(type: Type): HeaderSig["input"] {
  switch (type.kind) {
    case "int":
      return { kind: "int" };
    case "char":
      return { kind: "char" };
    case "str":
      return { kind: "seq", elem: "char" };
    case "vessel": {
      if (!type.rest || type.items.length === 0) return undefined;
      const elem = type.items[0] as Type;
      if (!type.items.every((i) => i.kind === elem.kind)) return undefined;
      if (elem.kind === "char") return { kind: "seq", elem: "char" };
      if (elem.kind === "int") return { kind: "seq", elem: "int" };
      return undefined;
    }
    default:
      return undefined;
  }
}

export function headerOf(
  lines: readonly TypeLine[],
  inputs: readonly TypeLine[],
  assertions: readonly AssertionLine[] = [],
): Map<string, HeaderSig> {
  const sigOf = (type: Type): HeaderSig => {
    if (type.kind === "arrow") {
      let n = 0;
      let cur: Type = type;
      while (cur.kind === "arrow") {
        n += 1;
        cur = cur.to;
      }
      return { fn: true, arity: n };
    }
    if (type.kind === "L") return { fn: true };
    return { fn: false };
  };
  const out = new Map<string, HeaderSig>();
  for (const { name, type } of inputs) {
    const input = inputShapeOf(type);
    out.set(name, input !== undefined ? { ...sigOf(type), input } : sigOf(type));
  }
  for (const { name, type } of lines) out.set(name, sigOf(type));
  // Designer assertions ride the signature of the
  // definition they name. A name with no type line
  // still gets a signature — an assertion states a
  // function mouth, so the name is a function — but
  // no arity is invented for it.
  for (const a of assertions) {
    const prev = out.get(a.name) ?? { fn: true };
    const mouths: (AssertedKind | undefined)[] = [...(prev.assertedMouths ?? [])];
    mouths[a.mouth] = a.kind;
    out.set(a.name, { ...prev, assertedMouths: mouths });
  }
  return out;
}

/** The header a derivation / pin-transport text states,
 *  ready to hand to the reader. (Not the .st test file:
 *  that is evaluated, and its pins are collected.) */
export function headerFromTypeFile(text: string): Map<string, HeaderSig> {
  const { lines, inputs, assertions } = parseTypeFile(text);
  return headerOf(lines, inputs, assertions);
}

function sameHeader(a: ReadonlyMap<string, HeaderSig>, b: ReadonlyMap<string, HeaderSig>): boolean {
  if (a.size !== b.size) return false;
  for (const [name, sig] of a) {
    const other = b.get(name);
    if (
      other === undefined ||
      other.fn !== sig.fn ||
      other.arity !== sig.arity ||
      JSON.stringify(other.input) !== JSON.stringify(sig.input) ||
      JSON.stringify(other.assertedMouths) !== JSON.stringify(sig.assertedMouths)
    )
      return false;
  }
  return true;
}

/** Generate the derivation text for a source and the
 *  header it states. Internal only — not a .st file. Generation itself reads with the header in
 *  hand once a first pass has produced one — a call that
 *  only folds with the types attached (a multi-mouth
 *  self-call, a call above its definition) feeds back
 *  into the signatures — so the passes repeat until the
 *  header stands still, at most four rounds. */
export function deriveHeader(source: string): { text: string; header: Map<string, HeaderSig> } {
  let header: Map<string, HeaderSig> | undefined;
  let text = "";
  for (let round = 0; round < 4; round += 1) {
    const d = deriveTypes(source, header);
    text = d.text;
    const next = headerOf(d.lines, d.inputs);
    if (header !== undefined && sameHeader(header, next)) {
      header = next;
      break;
    }
    header = next;
  }
  return { text, header: header as Map<string, HeaderSig> };
}
