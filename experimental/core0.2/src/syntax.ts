/**
 * A reader for Sign's own surface syntax — a subset of alpha1's reading
 * stage (読む段), following:
 *   - alpha1/javascript/sign.pegjs       (grammar)
 *   - alpha1/javascript/operator_table.js (operator tiers)
 *   - alpha1/docs/coproduct_spec.md       (how the coproduct resolves)
 *
 * What this reader does, in the spec's own terms:
 *   - A space is not whitespace. It is the coproduct operator itself
 *     (tier 10.9), so a line is first a flat list of terms. Two or
 *     more spaces are the same coproduct one tier looser (10.1,
 *     below the six comparisons at 10.5, which stand between
 *     the two-space and one-space coproducts): the groups they
 *     separate each read as a whole segment first — a group with a
 *     missing side (`+ 2`, `2 *`) is the point-free function its
 *     bracket form is — and the groups then fold by the same
 *     coproduct machine. `[+ 2] [* 4] 5` is `+ 2  * 4  5`, and
 *     `[+ 2] ([* 3] 4)` is `[+ 2]  [* 3] 4`. Wider runs are the
 *     same one looser tier, not one tier per space.
 *   - A term is built by tight attachment (R2): prefix marks, a core
 *     (atom or bracket), postfix marks. The same symbol is a different
 *     operator depending on whether it touches its core.
 *   - Brackets `[…] {…} (…) ` are one kind of term (the grammar gives
 *     them a single mark, BRACKET_); the kind of bracket is not read.
 *   - Infix operators are folded by their tier in the operator table
 *     (lower tier binds looser): `:` define (2), `?` lambda (3),
 *     `;` xor (5), `|` or (6), `&` and (7), `==` (8),
 *     `,` product (9, right), two-space coproduct (10.1),
 *     comparisons (10.5: `< <= = != >= >`), one-space
 *     coproduct (10.9), `~` range (12), `+ -` (14), `* / %` (15),
 *     `^` (16, right),
 *     `' @` get (18), `<< >>` (19), `||` (20), `;;` (21), `&&` (22).
 *   - Adjacent terms resolve by the kinds of their leaves (§3.1):
 *       A A -> construct,  L L -> compose,  L A -> apply,
 *       A L -> no reading: the function is stacked behind the value (R47).
 *     Leaf kinds (§2, subset): literals are A; a bracket whose top is `?`
 *     is L (a lambda); a bracket with a missing side (`[+ 1]`, `[2 *]`,
 *     `[* 2,]`) is L (point-free); `[]` is A (the empty vessel, = `_`);
 *     `_` alone is the identity (L, R29) and disappears by the unit law
 *     when it receives a sequence (R74); `!_` is the void (A, zero);
 *     a name takes the kind of its definition.
 *   - `:` at the top of a line names a definition. It returns no value.
 *     `=` is a comparison, never an assignment.
 *   - Package marks, told apart by position: a definition name's
 *     leading `#`/`##`/`###` is the export mark (the file's face;
 *     stripped for identity, kept as `exportLevel`), and a line
 *     that is a string with postfix `@~` is an import — the named
 *     package's exported definitions (and the private helpers
 *     their trees need) are spread here at read time, when the
 *     host hands the source in by name through `imports`. The
 *     spread is, for now, the only way a package may be used:
 *     a package reference (`Name@` held as one value, or a get
 *     written against it) is stopped at this reader — recorded
 *     unresolved, and nothing is brought in — because what a
 *     spread brings in can still be discarded when unused,
 *     while a held package's whole face would have to stand.
 *   - A line whose head is a backquote string is a comment unless the
 *     closing backquote is followed by a postfix mark or a space
 *     (string_and_comment look-ahead rule, as in the grammar). The
 *     string may span lines — the self-host lexer reads from a
 *     backquote to the next backquote across newlines and drops it
 *     (lexStr), which is how llvm.sn/codegen.sn write multi-line
 *     comments — and the same look-ahead at the closing backquote,
 *     on whichever line it stands, decides comment vs expression.
 *
 * The output is the resolved tree, printed in the spec's notation:
 * (construct …), (compose …), (apply …), (product …).
 *
 * Holes are read here (R16/R34/R46, §3.5): a bare `_` fed into a
 * plain function's mouth is recorded and rewritten as a lambda with
 * generated names ($p0, ...); surplus values fill holes (R34);
 * a hole the rules cannot read is refused as G7. Indented blocks
 * under a `:` / `?` header are bodies (V8).
 *
 * Deliberately outside this subset (the full spec decides them in
 * the value stage or in rules this reader does not implement yet):
 * evaluation of the tree, `$`/`@` address semantics beyond leaf
 * kinds, `|…|`/`||…||` enclosures, the spread-out `?`-row and
 * parameter-block header forms, and the notices (知らせ).
 * Lines using them are either read in the simple way documented
 * above or refused with a line number.
 */

import { OPERATOR_TABLE, type OperatorRow } from "./operators.js";

export class SignSyntaxError extends Error {
  override readonly name = "SignSyntaxError";
  readonly line: number;
  /** Column span in the original line, in UTF-16 code
   *  units (the JS string index, and LSP's default
   *  position encoding), where the reader knows it
   *  exactly. Absent = line precision only; a guessed
   *  column would be a silent wrong position. */
  readonly column?: number;
  readonly endColumn?: number;
  constructor(line: number, message: string, span?: { column: number; endColumn: number }) {
    super(`line ${line}: ${message}`);
    this.line = line;
    if (span !== undefined) { this.column = span.column; this.endColumn = span.endColumn; }
  }
}

/** A: a value. L: a function. (The reader's two leaf kinds, §2.) */
export type Kind = "A" | "L";

/** One definition as the reader knows it while reading: its
 *  tree (a unit placeholder until the definition itself has
 *  been read) and its kind. A placeholder may carry the
 *  arity a type header attaches to the name — the mouths of
 *  its arrow type, read from the header before the body is
 *  read. A real tree speaks for itself; the field is then
 *  absent. */
export interface DefEntry {
  readonly tree: Tree;
  readonly kind: Kind;
  readonly arity?: number;
  /** The export mark a definition's name carries: a
   *  leading `#` is 1 (export_internal), `##` is 2
   *  (export_external), `###` is 3 (export_pin) — the
   *  prefix `#` of package management. The mark is not
   *  part of the name: `#k` and `k` are one name, and
   *  the marked definitions are the file's face — what
   *  a spread (postfix `@~`) may take. Absent = private. */
  readonly exportLevel?: number;
}

/** One name's signature as an internal type header
 *  (derivation / pin transport; not the .st test file)
 *  states it: whether the name is a
 *  function, and — when the header traces the arrow — how
 *  many mouths it has. A bracket seat is one mouth, never
 *  split into its elements; a defaulted mouth is still a
 *  mouth. An untraced function (L) gives no count. */
/** A mouth kind the DESIGNER ASSERTS, in the header,
 *  where the compiler's own harvest cannot prove it.
 *  This is an axiom surface, stated plainly: the
 *  harvest joins every feeder it can account for, and
 *  the join sometimes allows a shape the program in
 *  fact never produces (a length-1 vessel with a
 *  record element reaching a cons-chain mouth, say).
 *  No static check can distinguish that true exclusion
 *  from a false one, so an assertion is trusted
 *  exactly as written — a wrong or stale assertion is
 *  a SILENT WRONG ANSWER, the one failure class this
 *  compiler otherwise refuses. Assertions are
 *  therefore kept few, named, and attached to the
 *  definition whose mouth they describe; the transport
 *  spelling stands in its own `assertions` section so
 *  an axiom never masquerades as a derived type.
 *
 *  The kind states what values can arrive at the
 *  mouth, before the pattern wrap: `scalar` is a
 *  non-vessel (number, word, char, address, function,
 *  structure — opened as the length-1 vessel of
 *  itself), `record` a vessel of the stated element
 *  kind, `shapes` a vessel separated by length (each
 *  alternative an exact length with the element kind
 *  at every position, `tail` the element kind for
 *  lengths no alternative lists), `unknown` no claim.
 *  A length no alternative lists and no tail covers
 *  is unasserted: the standing projection applies
 *  there, exactly as without an assertion. */
export type AssertedKind =
  | { readonly t: "scalar" }
  | { readonly t: "record"; readonly elem: AssertedKind }
  | {
      readonly t: "shapes";
      readonly alts: readonly {
        readonly len: number;
        readonly pos: readonly AssertedKind[];
      }[];
      readonly tail?: AssertedKind;
    }
  | { readonly t: "unknown" };

export interface HeaderSig {
  readonly fn: boolean;
  readonly arity?: number;
  /** Designer-asserted mouth kinds (see AssertedKind),
   *  one slot per mouth in order; an absent slot
   *  asserts nothing. AXIOM: trusted as written. */
  readonly assertedMouths?: readonly (AssertedKind | undefined)[];
  /** For a name the file uses without defining it — an
   *  input, the file's @ side — the shape of value the
   *  header states for it, when that shape is one a host
   *  can hand in: a number or a character in a cell, or
   *  a sequence whose record address a cell holds. Set
   *  only for inputs; a defined name's value comes from
   *  its definition, never from a host. */
  readonly input?:
    | { readonly kind: "int" }
    | { readonly kind: "char" }
    | { readonly kind: "seq"; readonly elem: "int" | "char" };
}

/** One row of an indented block body (V8): a plain row, or a branch. */
export type BlockRow =
  | { readonly type: "row"; readonly line: number; readonly tree: Tree }
  | { readonly type: "branch"; readonly line: number; readonly cond: Tree; readonly value: Tree | BlockBody };

/** An indented block: a function body (V8). */
export interface BlockBody {
  readonly type: "block";
  readonly rows: readonly BlockRow[];
}

/**
 * One element of a bracketed parameter pattern (R64): the parameter
 * position written with one bracket is one reference seat, and the
 * elements inside say how the received thing is taken apart — names
 * project from the front, a trailing spread name takes the rest as
 * one List, and a nested bracket mirrors a nested vessel.
 */
export type PatternElem =
  | { readonly type: "name"; readonly name: string }
  | { readonly type: "spread"; readonly name: string }
  | { readonly type: "bracket"; readonly elems: readonly PatternElem[] };

/** One row of a parameter block: one mouth per line (R107). */
export type ParamRow =
  | { readonly type: "name"; readonly name: string; readonly default?: Tree }
  | { readonly type: "bracket"; readonly elems: readonly PatternElem[] };

/** One field of a structure (§2): a name and its value tree. */
export interface StructField {
  readonly name: string;
  readonly value: Tree;
}

export type Tree =
  // A structure, optionally joined with a spread base.
  // The order inside the bracket states the seat
  // (struct-join-order-seat, 2026-12-31 ruling, on the
  // 2026-12-30 struct-join ruling): fields first and the
  // spread last (`[foo:v this~]`, or the trailing spread
  // row of a multi-line bracket) makes a new structure —
  // the written fields win, the base fills only the keys
  // not written, the base itself unchanged. The spread
  // first and the fields after it (`[this~ foo:5]`, or
  // the leading spread row) is the overwrite seat: the
  // same join written back into the base's place
  // (`mutate` with `spreadFirst`), the base's seats
  // keeping their order under the overwritten keys.
  // Neither a structure alone nor a coproduct alone
  // states this; the order does, inside a function block
  // and outside it alike. The rewriting spelling
  // `this~[foo:99]~` (tight or spaced) carries the same
  // fields and base with `mutate` alone. The old
  // both-postfix-`~` row (`[a~ b~]` merging two spreads)
  // is abolished: it keeps its row reading and is named
  // `struct-join-both-spread` where it is seen.
  | { readonly type: "struct"; readonly fields: readonly StructField[]; readonly spread?: Tree; readonly mutate?: boolean; readonly spreadFirst?: boolean }
  | { readonly type: "literal"; readonly text: string }
  | { readonly type: "name"; readonly text: string }
  | { readonly type: "unit" }
  | { readonly type: "void" }
  | { readonly type: "bracket"; readonly inner: Tree }
  | { readonly type: "lambda"; readonly params: readonly string[]; readonly body: Tree | BlockBody; readonly pattern?: readonly PatternElem[]; readonly rows?: readonly ParamRow[]; readonly seats?: readonly ParamRow[] }
  | { readonly type: "pointfree"; readonly op: string; readonly args: readonly Tree[]; readonly missing: "left" | "right" }
  | { readonly type: "infix"; readonly op: string; readonly opName: string; readonly left: Tree; readonly right: Tree }
  | { readonly type: "product"; readonly items: readonly Tree[] }
  | { readonly type: "construct"; readonly items: readonly Tree[] }
  | { readonly type: "compose"; readonly stages: readonly Tree[] }
  | { readonly type: "apply"; readonly fn: Tree; readonly arg: Tree }
  | { readonly type: "marked"; readonly marks: readonly string[]; readonly core: Tree };

export interface ReadLine {
  readonly line: number;
  readonly text: string;
  readonly tree: Tree;
  readonly kind: Kind;
}

/** One source row in order: a definition, or a plain line. */
export type ReadRow =
  | { readonly type: "define"; readonly line: number; readonly text: string; readonly name: string; readonly tree: Tree; readonly kind: Kind; readonly exportLevel?: number; readonly importedFrom?: string }
  | { readonly type: "line"; readonly line: number; readonly text: string; readonly tree: Tree; readonly kind: Kind };

/** One import directive a file stated: a string naming
 *  a package, with postfix `@~` — read it (@) and spread
 *  its exported bindings here (~). `resolved` says the
 *  host handed the named source in. A package reference
 *  (`Name@`, or a get against one) is recorded here too,
 *  always unresolved: for now a package is used by the
 *  `@~` spread only, and `note` says so where that —
 *  not a missing source — is why nothing resolved. */
/** A package source the host hands in by name. Async IO
 *  (2026-12-24): the source may not have arrived yet —
 *  an object whose `arrived` is undefined while the
 *  library file is still being read, the source text
 *  once it lands. Reading a program against a pending
 *  package spreads nothing and records the import
 *  unresolved with a not-yet note, named — the same
 *  answer as forcing an async ask before arrival
 *  (!_), at the library-loading seat. The host re-reads
 *  after delivery; nothing blocks. */
export type ImportSource = string | { readonly arrived: string | undefined };
export type ImportSources = ReadonlyMap<string, ImportSource>;

export interface ImportRecord {
  readonly name: string;
  readonly resolved: boolean;
  readonly note?: string;
}

export interface ReadResult {
  readonly definitions: ReadonlyMap<string, DefEntry>;
  readonly lines: readonly ReadLine[];
  readonly rows: readonly ReadRow[];
  readonly imports: readonly ImportRecord[];
}

/** Print a parameter pattern as written: `[a b ~xs]`. */
export function printPattern(elems: readonly PatternElem[]): string {
  const parts = elems.map((elem) => {
    switch (elem.type) {
      case "name":
        return elem.name;
      case "spread":
        return `~${elem.name}`;
      case "bracket":
        return printPattern(elem.elems);
    }
  });
  return `[${parts.join(" ")}]`;
}

/** Print one row of a parameter block: `y`, `y : 1`, or `[a b]`. */
export function printParamRow(row: ParamRow): string {
  if (row.type === "bracket") return printPattern(row.elems);
  return row.default !== undefined ? `${row.name} : ${printTree(row.default)}` : row.name;
}

/** Print a tree in the spec's §1.3 notation. */
export function printTree(tree: Tree): string {
  switch (tree.type) {
    case "struct": {
      const fields = tree.fields.map((f) => `${f.name} : ${printTree(f.value)}`).join(" ");
      if (tree.spread === undefined) return `[${fields}]`;
      if (tree.spreadFirst === true) return `[${printTree(tree.spread)}~ ${fields}]`;
      return tree.mutate === true
        ? `(struct-join! ${printTree(tree.spread)} [${fields}])`
        : `[${fields} ${printTree(tree.spread)}~]`;
    }
    case "literal":
    case "name":
      return tree.text;
    case "unit":
      return "_";
    case "void":
      return "!_";
    case "bracket":
      return `[${printTree(tree.inner)}]`;
    case "lambda":
      if (tree.seats !== undefined) return `(? [${tree.seats.map((s) => (s.type === "name" ? s.name : printPattern(s.elems))).join(" ")}] ${printBody(tree.body)})`;
      if (tree.rows !== undefined) return `(? [{${tree.rows.map(printParamRow).join(" ⏎ ")}}] ${printBody(tree.body)})`;
      return tree.pattern !== undefined
        ? `(? [${printPattern(tree.pattern)}] ${printBody(tree.body)})`
        : `(? [${tree.params.join(" ")}] ${printBody(tree.body)})`;
    case "pointfree":
      // Printed without brackets: a point-free tree only appears as the
      // content of a bracket, which adds them.
      if (tree.args.length === 0) return tree.op;
      return tree.missing === "left"
        ? `${tree.op} ${tree.args.map(printTree).join(" ")}`
        : `${tree.args.map(printTree).join(" ")} ${tree.op}`;
    case "infix":
      return `(${tree.opName} ${printTree(tree.left)} ${printTree(tree.right)})`;
    case "product":
      return `(product ${tree.items.map(printTree).join(" ")})`;
    case "construct":
      return `(construct ${tree.items.map(printTree).join(" ")})`;
    case "compose":
      return `(compose ${tree.stages.map(printTree).join(" ")})`;
    case "apply":
      return `(apply ${printTree(tree.fn)} ${printTree(tree.arg)})`;
    case "marked": {
      if (tree.marks.length === 1 && tree.marks[0] === "dynpos") return printTree(tree.core);
      if (tree.marks.length === 1 && tree.marks[0] === "dynname") return `${printTree(tree.core)}~`;
      if (tree.marks.length === 1 && tree.marks[0] === ",map") {
        const printed = printTree(tree.core);
        return printed.endsWith("]") ? `${printed.slice(0, -1)},]` : `${printed},`;
      }
      if (tree.marks.length === 1 && tree.marks[0] === "||") {
        return `||${printTree(tree.core)}||`;
      }
      return `${tree.marks.join("")}${printTree(tree.core)}`;
    }
  }
}

/** Print a lambda body: a one-line tree, or an indented block. */
export function printBody(body: Tree | BlockBody): string {
  if (body.type !== "block") return printTree(body);
  const rows = body.rows.map((row) =>
    row.type === "row"
      ? printTree(row.tree)
      : `(branch ${printTree(row.cond)} ${printBody(row.value)})`,
  );
  return `(block ${rows.join(" ")})`;
}

// ---------------------------------------------------------------------------
// Lexing: split a line into space-separated chunks (the coproduct's terms
// before tight attachment is resolved), keeping brackets and strings whole.
// ---------------------------------------------------------------------------

function splitChunks(text: string, line: number): { text: string; gap: number }[] {
  const chunks: { text: string; gap: number }[] = [];
  let current = "";
  let gap = 0;
  // The separator run before the next chunk: spaces
  // count toward the blank2 tier, a tab is one blank1
  // separator however often repeated (the self-host
  // lexer skips tabs the same way). A tab glued into a
  // chunk used to make one name of `x\ty` / `[x]\t[y]`
  // (param-bracket-ref-mismatch, 2026-12-30 ruling).
  let pendingSpaces = 0;
  let pendingTab = false;
  const pendingGap = (): number =>
    pendingSpaces >= 2 ? pendingSpaces : pendingSpaces + (pendingTab ? 1 : 0) > 0 ? 1 : 0;
  let depth = 0;
  let inString = false;
  // Boundary norm `||x||` (2026-12-25, Lambek Boundary.lean):
  // tight delimiters keep the inside whole across spaces, so
  // adjacency inside (`||[1 2] [3]||`) reads as one term. An
  // opening `||` stands at a term head (chunk empty, or right
  // after an opening bracket / product comma) tight against
  // its inside; a spaced `1 || 2` stays the bit_or infix.
  let inNorm = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (inString) {
      current += ch;
      if (ch === "`") inString = false;
      continue;
    }
    if (ch === "`") {
      inString = true;
      current += ch;
      continue;
    }
    if (ch === "\\") {
      // A character literal: backslash plus exactly one character.
      current += ch + (text[i + 1] ?? "");
      i += 1;
      continue;
    }
    if (ch === "|" && text[i + 1] === "|" && depth === 0) {
      const after = text[i + 2];
      if (!inNorm && (current === "" || /[[({,]$/u.test(current)) &&
          after !== undefined && after !== " " && after !== "|") {
        inNorm = true;
        if (current === "") gap = pendingGap();
        current += "||";
        i += 1;
        continue;
      }
      if (inNorm && current !== "" && !current.endsWith(" ")) {
        inNorm = false;
        current += "||";
        i += 1;
        continue;
      }
    }
    if (ch === "[" || ch === "{" || ch === "(") depth += 1;
    if (ch === "]" || ch === "}" || ch === ")") depth -= 1;
    if (depth < 0) throw new SignSyntaxError(line, "unbalanced closing bracket");
    if ((ch === " " || ch === "\t") && depth === 0 && !inNorm) {
      if (current !== "") {
        chunks.push({ text: current, gap });
        current = "";
        pendingSpaces = 0;
        pendingTab = false;
      }
      if (ch === " ") pendingSpaces += 1;
      else pendingTab = true;
      continue;
    }
    if (current === "") gap = pendingGap();
    current += ch;
  }
  if (inString) throw new SignSyntaxError(line, "unterminated string");
  if (depth !== 0) throw new SignSyntaxError(line, "unbalanced opening bracket");
  if (inNorm) throw new SignSyntaxError(line, "unbalanced boundary norm ||...||");
  if (current !== "") chunks.push({ text: current, gap });
  return chunks;
}

/** Net bracket-depth change of one line (strings and chars skipped). */
function bracketDelta(text: string): number {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (inString) {
      if (ch === "`") inString = false;
      continue;
    }
    if (ch === "`") { inString = true; continue; }
    if (ch === "\\") { i += 1; continue; }
    if (ch === "[" || ch === "{" || ch === "(") depth += 1;
    if (ch === "]" || ch === "}" || ch === ")") depth -= 1;
  }
  return depth;
}

/** Split a bracket's inner text at top-level ⏎ row marks (R117). */
function splitTopRows(text: string): string[] {
  const rows: string[] = [];
  let current = "";
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (inString) {
      current += ch;
      if (ch === "`") inString = false;
      continue;
    }
    if (ch === "`") { inString = true; current += ch; continue; }
    if (ch === "\\") {
      current += ch + (text[i + 1] ?? "");
      i += 1;
      continue;
    }
    if (ch === "[" || ch === "{" || ch === "(") depth += 1;
    if (ch === "]" || ch === "}" || ch === ")") depth -= 1;
    if (ch === "⏎" && depth === 0) {
      rows.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  rows.push(current);
  return rows.map((r) => r.trim()).filter((r) => r !== "");
}

// ---------------------------------------------------------------------------
// Chunks -> flat items. A chunk may hold tight infix operators (the real
// lexer separates them in preprocessing), tight prefix/postfix marks, one
// bracket, or one atom.
// ---------------------------------------------------------------------------

type Item =
  | { readonly role: "term"; readonly tree: Tree; readonly gap?: number }
  | { readonly role: "op"; readonly op: string; readonly gap?: number };

// The operator table lives in lib/operators.sn as a
// structure (2026-12-12 separation); src/operators.ts is
// generated from it and everything below is derived, so
// the reader holds no second copy of the table. The
// active table is the generated one, unless a partial
// `operators:` structure written before the load
// declaration replaces tier/assoc rows for what follows
// the declaration (the same authoritative-before-load
// rule as arrow overload). readProgram resets it, so a
// nested package read never inherits a replacement.
interface ActiveOperators {
  readonly loose: readonly (readonly string[])[];
  readonly comparison: ReadonlySet<string>;
  readonly tight: readonly (readonly string[])[];
  readonly opName: Readonly<Record<string, string>>;
  readonly rightAssoc: ReadonlySet<string>;
  readonly allInfix: readonly string[];
}
function deriveOperators(table: readonly OperatorRow[]): ActiveOperators {
  const tiers = [...new Set(table.map((r) => r.tier))].sort((a, b) => a - b);
  const byTier = tiers.map((tier) => ({
    tier,
    ops: table.filter((r) => r.tier === tier).map((r) => r.spelling),
  }));
  return {
    // The coproducts bracket the comparisons in this
    // numbering: two spaces 10.1, the six comparisons 10.5,
    // one space 10.9. Loose operators (below the two-space
    // coproduct) cut the sequence first; comparisons cut
    // inside a two-space group; tight operators fold into
    // the terms. A comparison replaced to a tight tier
    // (12..22) leaves the comparison set and folds tight.
    loose: byTier.filter((t) => t.tier < 10.1).map((t) => t.ops),
    comparison: new Set(
      table.filter((r) => r.tier > 10.1 && r.tier < 10.9).map((r) => r.spelling),
    ),
    tight: byTier.filter((t) => t.tier > 10.9).map((t) => t.ops),
    opName: Object.fromEntries(table.map((r) => [r.spelling, r.arrow])),
    rightAssoc: new Set(table.filter((r) => r.assoc === "right").map((r) => r.spelling)),
    allInfix: table.map((r) => r.spelling).sort((a, b) => b.length - a.length),
  };
}
const DEFAULT_OPERATORS = deriveOperators(OPERATOR_TABLE);
let activeOperators: ActiveOperators = DEFAULT_OPERATORS;
/**
 * A partial `operators:` structure replaces tier/assoc
 * rows: each field names an arrow, its fields are
 * `tier: <integer>` and/or `assoc: \`left\`|\`right\``.
 * Only tight two-argument arrows are replaceable in
 * this slice — core and presence-shaped operators
 * (define, lambda, output, product, get, range family,
 * & | ;), and the equality chain family whose fold is
 * its law, are refused by name rather than misread.
 * Tier stays on the tight side of space (12..22).
 */
function replacedOperators(partial: Tree, line: number): ActiveOperators {
  if (partial.type !== "struct") {
    throw new SignSyntaxError(line, "operators replacement must be a structure of arrow rows");
  }
  const core = new Set([":", "?", "#", ",", "'", "@", "&", "|", ";"]);
  const byArrow = new Map(OPERATOR_TABLE.map((r) => [r.arrow, r] as const));
  const replaced = new Map<string, OperatorRow>();
  for (const field of partial.fields) {
    const row = byArrow.get(field.name);
    if (row === undefined) {
      throw new SignSyntaxError(line, `operators replacement names no operator arrow: ${field.name}`);
    }
    if (replaced.has(field.name)) {
      throw new SignSyntaxError(line, `operators replacement repeats an arrow: ${field.name}`);
    }
    if (row.range || row.chain || core.has(row.spelling)) {
      throw new SignSyntaxError(line, `operators replacement cannot move ${field.name} (${row.spelling}): core, range, and chain operators keep their reading`);
    }
    if (field.value.type !== "struct") {
      throw new SignSyntaxError(line, `operators replacement row ${field.name} must be a structure with tier/assoc fields`);
    }
    let tier = row.tier;
    let assoc = row.assoc;
    const seen = new Set<string>();
    for (const kv of field.value.fields) {
      if (seen.has(kv.name)) {
        throw new SignSyntaxError(line, `operators replacement row ${field.name} repeats ${kv.name}`);
      }
      seen.add(kv.name);
      if (kv.name === "tier") {
        if (kv.value.type !== "literal" || !/^[0-9]+$/u.test(kv.value.text)) {
          throw new SignSyntaxError(line, `operators replacement tier for ${field.name} must be an integer literal`);
        }
        tier = Number(kv.value.text);
        if (tier < 12 || tier > 22) {
          throw new SignSyntaxError(line, `operators replacement tier for ${field.name} must stay tight (12..22), got ${tier}`);
        }
      } else if (kv.name === "assoc") {
        if (kv.value.type !== "literal" || (kv.value.text !== "`left`" && kv.value.text !== "`right`")) {
          throw new SignSyntaxError(line, `operators replacement assoc for ${field.name} must be \`left\` or \`right\``);
        }
        assoc = kv.value.text === "`right`" ? "right" : "left";
      } else {
        throw new SignSyntaxError(line, `operators replacement row ${field.name} has no ${kv.name} field in this slice (tier/assoc only)`);
      }
    }
    replaced.set(field.name, { ...row, tier, assoc });
  }
  return deriveOperators(OPERATOR_TABLE.map((r) => replaced.get(r.arrow) ?? r));
}

/** The tier-12 range family: `~` and its stepped progressions. */
export const RANGE_FAMILY = new Set(OPERATOR_TABLE.filter((r) => r.range).map((r) => r.spelling));

/** The equality family: `=` / `==` and their negations
 *  `!=` / `!==` are right-associative chain operators — a
 *  chain `a OP b OP c` reads as adjacent pairs sharing the
 *  middle term, `a OP (b OP c)`, and folds to the right at
 *  any length (2026-12-04, the two-domain ruling: the order
 *  family `<` `>` stays left-associative, its three-term
 *  chain taking the middle). A maximal run of ONE of these
 *  operators folds right; mixed operators keep the plain
 *  left fold. */
export const EQUALITY_CHAIN_OPS = new Set(OPERATOR_TABLE.filter((r) => r.chain).map((r) => r.spelling));

/** Point-free operators that do not fold (R32): they read as
 *  plain two-argument functions — the range family, the
 *  shifts, the gets, the place `#`, and the negation
 *  selectors `!=` / `!==` (revived 2026-12-04 as
 *  right-associative chain operators, after a brief
 *  abolition earlier the same day). */
export const PLAIN_TWO_ARG = new Set(OPERATOR_TABLE.filter((r) => r.plain).map((r) => r.spelling));
const PREFIX_MARKS = ["###", "##", "#", "!!", "!", "~", "$", "@", "-"];
const POSTFIX_MARKS = ["!", "~", "@"];

function matchInfixAt(chunk: string, at: number): string | undefined {
  for (const op of activeOperators.allInfix) {
    if (chunk.startsWith(op, at)) return op;
  }
  return undefined;
}

/** Parse the core of a chunk segment: a bracket, or an atom. */
function parseCore(segment: string, line: number, defs: ReadonlyMap<string, DefEntry>): Tree {
  if (segment === "_") return { type: "unit" };
  if (segment === "!_") return { type: "void" };
  const first = segment[0] as string;
  if (first === "[" || first === "{" || first === "(") {
    const close = first === "[" ? "]" : first === "{" ? "}" : ")";
    if (!segment.endsWith(close) || segment.length < 2) {
      throw new SignSyntaxError(line, `bracket does not span the whole term: ${segment}`);
    }
    const innerText = segment.slice(1, -1).trim();
    if (innerText === "") return { type: "literal", text: "[]" };
    // A bracket spread over lines (R117) arrives with ⏎ row
    // marks: rows that are all `name : value` make a structure
    // with several fields; anything else is one expression
    // spread over lines and is rejoined — a single row keeps
    // no marks either.
    const rowTexts = splitTopRows(innerText);
    if (rowTexts.length === 0) return { type: "literal", text: "[]" };
    let effective = rowTexts.join(" ");
    if (rowTexts.length > 1) {
      // A row that does not read alone (an operator waiting
      // for the next row, say) is not a field row: the whole
      // bracket is one expression spread over lines.
      let rowTrees: Tree[] | undefined;
      try {
        rowTrees = rowTexts.map((rt) => parseLineExpression(rt, line, defs));
      } catch {
        rowTrees = undefined;
      }
      if (rowTrees !== undefined) {
      const isField = (t: Tree): boolean =>
        t.type === "infix" && t.op === ":" && t.left.type === "name" &&
        !(t.right.type === "infix" && t.right.op === ":");
      if (rowTrees.some(isField)) {
        // Field separators are line breaks, always: if one row
        // is a field, every row is a field — a field's value
        // never absorbs the next line. The one row that may
        // stand with the fields is a spread row (`this~`),
        // and its place states the seat
        // (struct-join-order-seat, 2026-12-31): trailing
        // (the regreet form) makes a new structure, the
        // written rows winning and the base filling only
        // the keys not written; leading is the overwrite
        // seat, the join written back into the base's
        // place. A spread row between fields, or at both
        // ends, states no order and is refused by name.
        const spreadCore = (t: Tree): Tree | undefined =>
          !isField(t) && t.type === "marked" &&
          t.marks.length === 1 && (t.marks[0] === "_~" || t.marks[0] === "~")
          ? t.core : undefined;
        const firstSpread = spreadCore(rowTrees[0] as Tree);
        const lastSpread = spreadCore(rowTrees[rowTrees.length - 1] as Tree);
        if (firstSpread !== undefined && lastSpread !== undefined && rowTrees.length > 1) {
          throw new SignSyntaxError(line, "a spread row at both ends states no order: write it first to overwrite the base, or last to make a new structure (struct-join-order-seat)");
        }
        const spreadFirst = firstSpread !== undefined;
        const spreadRow = spreadFirst ? firstSpread : lastSpread;
        const fieldRows = spreadRow === undefined ? rowTrees
          : spreadFirst ? rowTrees.slice(1) : rowTrees.slice(0, -1);
        if (!fieldRows.every(isField)) {
          throw new SignSyntaxError(line, "in a multi-line bracket, either every row is a field or none is: field separators are line breaks (R117); a spread row stands first (overwrite) or last (new structure), never between fields (struct-join-order-seat)");
        }
        return {
          type: "struct",
          fields: fieldRows.map((t) => {
            const infix = t as Extract<Tree, { type: "infix" }>;
            return { name: (infix.left as Extract<Tree, { type: "name" }>).text, value: infix.right };
          }),
          ...(spreadRow !== undefined ? { spread: spreadRow } : {}),
          ...(spreadFirst ? { mutate: true, spreadFirst: true } : {}),
        };
      }
      }
      effective = rowTexts.join(" ");
    }
    const pointfree = parsePointfree(effective, line, defs);
    if (pointfree !== undefined) return { type: "bracket", inner: pointfree };
    const inner = parseLineExpression(effective, line, defs);
    // A bracket holding `name : value` is a structure (§2). Fields
    // are one per line, so a second top-level `:` in the value is
    // the stacked-fields form alpha1 refuses (R144).
    if (inner.type === "infix" && inner.op === ":") {
      // `[this~ foo:5]` (struct-join-order-seat,
      // 2026-12-31): the spread standing first, before
      // the written field, is the overwrite seat — the
      // reader first makes a row of the spread and the
      // field name under the `:`. The join is written
      // back into the base's place; the fields-first
      // spelling below makes a new structure instead.
      // A spread at both ends states no order.
      if (inner.left.type === "construct" && inner.left.items.length === 2) {
        const [head, fieldName] = inner.left.items as [Tree, Tree];
        if (head.type === "marked" && head.marks.length === 1 &&
            (head.marks[0] === "_~" || head.marks[0] === "~") &&
            fieldName.type === "name") {
          if (inner.right.type === "infix" && inner.right.op === ":") {
            throw new SignSyntaxError(line, "fields are one per line: write [x : 3] on one line, or a block of fields under `name :` (R144)");
          }
          if (inner.right.type === "construct" && inner.right.items.length >= 2) {
            const tail = inner.right.items[inner.right.items.length - 1] as Tree;
            if (tail.type === "marked" && tail.marks.length === 1 &&
                (tail.marks[0] === "_~" || tail.marks[0] === "~")) {
              throw new SignSyntaxError(line, "a spread at both ends states no order: write it first to overwrite the base, or last to make a new structure (struct-join-order-seat)");
            }
          }
          return {
            type: "struct",
            fields: [{ name: fieldName.text, value: inner.right }],
            spread: head.core,
            mutate: true,
            spreadFirst: true,
          };
        }
      }
      if (inner.left.type !== "name") {
        throw new SignSyntaxError(line, "a field's left must be a name (§2, R144)");
      }
      if (inner.right.type === "infix" && inner.right.op === ":") {
        throw new SignSyntaxError(line, "fields are one per line: write [x : 3] on one line, or a block of fields under `name :` (R144)");
      }
      // `[foo:v this~]` (struct-join ruling, 2026-12-30;
      // the fields-first side of struct-join-order-seat):
      // a trailing spread term after the written field's
      // value is the join's spread row, not part of the
      // value; a new structure is made, the written field
      // wins and the base fills the unwritten keys, the
      // base unchanged. A value that itself ends in a
      // spread is written bracketed (`[foo:[v xs~]]`).
      if (inner.right.type === "construct" && inner.right.items.length >= 2) {
        const items = inner.right.items;
        const last = items[items.length - 1] as Tree;
        if (last.type === "marked" && last.marks.length === 1 &&
            (last.marks[0] === "_~" || last.marks[0] === "~")) {
          const rest = items.slice(0, -1);
          return {
            type: "struct",
            fields: [{
              name: inner.left.text,
              value: rest.length === 1 ? (rest[0] as Tree) : { type: "construct", items: rest },
            }],
            spread: last.core,
          };
        }
      }
      return { type: "struct", fields: [{ name: inner.left.text, value: inner.right }] };
    }
    return { type: "bracket", inner };
  }
  if (/^-?[0-9]/u.test(segment) || segment.startsWith("`") || segment.startsWith("\\")) {
    // The 0u / 0r / 0b literal family: `0u` followed by hex
    // digits is a Char written by code point, `0r` followed
    // by hex digits and `0b` followed by binary digits are
    // UInts. A segment that opens with one of these
    // prefixes but carries no digits, or digits outside
    // the family's base, is refused here — downstream
    // stages read the birth from the literal's text, so a
    // malformed spelling must never reach them.
    const family = /^-?0([urb])(.*)$/u.exec(segment);
    if (family !== null) {
      const digits = family[2] as string;
      const wellFormed = family[1] === "b" ? /^[01]+$/u.test(digits) : /^[0-9A-Fa-f]+$/u.test(digits);
      if (!wellFormed) throw new SignSyntaxError(line, `malformed literal: ${segment}`);
    }
    return { type: "literal", text: segment };
  }
  if (/^[A-Za-z_][A-Za-z0-9_]*$/u.test(segment) || /^\p{L}/u.test(segment)) {
    return { type: "name", text: segment };
  }
  throw new SignSyntaxError(line, `cannot read term: ${segment}`);
}

/**
 * A bracket with a missing side is a point-free function (§2):
 * `[+ 1]`, `[2 *]`, `[* 2]`, and the mapping forms with a trailing
 * comma (`[* 2,]`). A lone operator (`[+]`) is the folded function.
 */
function parsePointfree(innerText: string, line: number, defs: ReadonlyMap<string, DefEntry>): Tree | undefined {
  let text = innerText;
  let map = false;
  if (text.endsWith(",")) {
    map = true;
    text = text.slice(0, -1).trim();
  }
  const wrap = (tree: Tree): Tree => (map ? { type: "marked", marks: [",map"], core: tree } : tree);
  if (activeOperators.allInfix.includes(text)) {
    return wrap({ type: "pointfree", op: text, args: [], missing: "left" });
  }
  const lead = /^(\S+)\s+(.+)$/u.exec(text);
  if (lead !== null && activeOperators.allInfix.includes(lead[1] as string)) {
    const arg = parseLineExpression((lead[2] as string).trim(), line, defs);
    return wrap({ type: "pointfree", op: lead[1] as string, args: [arg], missing: "left" });
  }
  const trail = /^(.+)\s+(\S+)$/u.exec(text);
  if (trail !== null && activeOperators.allInfix.includes(trail[2] as string)) {
    const arg = parseLineExpression((trail[1] as string).trim(), line, defs);
    return wrap({ type: "pointfree", op: trail[2] as string, args: [arg], missing: "right" });
  }
  return undefined;
}

/** Parse one chunk into flat items (usually one term; tight infix splits it). */
function chunkToItems(chunk: string, line: number, defs: ReadonlyMap<string, DefEntry>, gap = 0): Item[] {
  const items: Item[] = [];
  let rest = chunk;

  const pushTerm = (segment: string): void => {
    let seg = segment;
    const marks: string[] = [];
    // Tight prefix marks (R2), closest to the core binds last in the list.
    for (;;) {
      // `!_` written whole is the void term itself (parseCore
      // reads it as one), not the `!` mark standing on `_`:
      // the literal calls the prescribed value — the unit
      // of an operation, the default of a mouth (2026-12-06).
      if (seg === "!_") break;
      const mark = PREFIX_MARKS.find((m) => seg.startsWith(m) && seg.length > m.length);
      if (mark === undefined) break;
      // `-` before a digit is part of the number, not a mark.
      if (mark === "-" && /^[0-9]/u.test(seg.slice(1))) break;
      marks.push(mark);
      seg = seg.slice(mark.length);
    }
    const posts: string[] = [];
    for (;;) {
      const mark = POSTFIX_MARKS.find((m) => seg.endsWith(m) && seg.length > m.length);
      if (mark === undefined) break;
      posts.unshift(mark);
      seg = seg.slice(0, seg.length - mark.length);
    }
    // Boundary norm: `||x||` is one marked term whose core
    // is the inside expression (adjacency inside included).
    // `||||` is the empty inside, read as `||[]||`.
    if (seg.startsWith("||") && seg.endsWith("||") && seg.length >= 4) {
      const innerText = seg.slice(2, -2).trim();
      const inner = innerText === ""
        ? { type: "literal", text: "[]" } as Tree
        : parseLineExpression(innerText, line, defs);
      const norm: Tree = { type: "marked", marks: ["||"], core: inner };
      const all = [...marks, ...posts.map((p) => `_${p}`)];
      items.push({ role: "term", tree: all.length === 0 ? norm : { type: "marked", marks: all, core: norm } });
      return;
    }
    const core = parseCore(seg, line, defs);
    const all = [...marks, ...posts.map((p) => `_${p}`)];
    items.push({ role: "term", tree: all.length === 0 ? core : { type: "marked", marks: all, core } });
  };

  // Scan for a tight infix operator at bracket depth 0.
  let depth = 0;
  let inString = false;
  let start = 0;
  let i = 0;
  const flush = (end: number): void => {
    const segment = rest.slice(start, end);
    if (segment !== "") pushTerm(segment);
  };
  while (i < rest.length) {
    const ch = rest[i] as string;
    if (inString) {
      if (ch === "`") inString = false;
      i += 1;
      continue;
    }
    if (ch === "`") { inString = true; i += 1; continue; }
    if (ch === "\\") { i += 2; continue; }
    // Tight adjacency reads as one blank (param-bracket-
    // ref-mismatch, 2026-12-30 ruling: one reference per
    // parameter bracket, `f : [x][y] ?` is two seats).
    // A bracket term tight against the next term, or a
    // term tight against a bracket, is two items in the
    // coproduct flow exactly as the spaced writing is:
    // `[x][y]`, `[x]y`, `x[y]`, `f[30][12]`. Before this
    // the first two refused as unbalanced / not spanning
    // and `x[y]` silently read as one name. A segment of
    // prefix marks alone (`-[30]`, `$[30]`) is one term
    // and does not cut; postfix-mark adjacency
    // (`[x]~[y]`) keeps its operator reading.
    if (depth === 0 && i > start) {
      const prev = rest[i - 1] as string;
      const seg = rest.slice(start, i);
      const marksOnly = [...seg].every((c) => "#!~$@-".includes(c));
      const opensBracket = ch === "[" || ch === "(";
      const afterBracket = prev === "]" || prev === ")";
      const termEnd = afterBracket || /[\p{L}0-9_`]/u.test(prev);
      const termStart = /[\p{L}0-9_]/u.test(ch);
      if (!marksOnly && ((opensBracket && termEnd) || (afterBracket && termStart))) {
        flush(i);
        start = i;
      }
    }
    if (ch === "[" || ch === "{" || ch === "(") depth += 1;
    if (ch === "]" || ch === "}" || ch === ")") depth -= 1;
    if (depth === 0 && i === start && rest.startsWith("||", i) &&
        rest[i + 2] !== undefined && rest[i + 2] !== " " && rest[i + 2] !== "|") {
      // A boundary norm at a term head: skip to its closing
      // `||` (bracket depth and strings respected) so the
      // delimiters never read as the bit_or infix.
      let j = i + 2;
      let innerDepth = 0;
      let innerString = false;
      let closed = -1;
      while (j < rest.length) {
        const c = rest[j] as string;
        if (innerString) {
          if (c === "`") innerString = false;
        } else if (c === "`") innerString = true;
        else if (c === "\\") j += 1;
        else if (c === "[" || c === "{" || c === "(") innerDepth += 1;
        else if (c === "]" || c === "}" || c === ")") innerDepth -= 1;
        else if (innerDepth === 0 && rest.startsWith("||", j) &&
                 rest[j - 1] !== " ") { closed = j; break; }
        j += 1;
      }
      if (closed < 0) throw new SignSyntaxError(line, "unbalanced boundary norm ||...||");
      pushTerm(rest.slice(i, closed + 2));
      i = closed + 2;
      start = i;
      continue;
    }
    if (depth === 0 && rest[i] === "/" &&
        /^-?[0-9]+$/u.test(rest.slice(start, i)) &&
        /^[0-9]/u.test(rest.slice(i + 1))) {
      // A fraction literal (2026-12-26 ruling): attached
      // `3/4` is born a fraction, one literal; spaced
      // `3 / 4` stays division. The slash and the
      // denominator digits ride inside the term, so a
      // following operator (`3/4+1`, `3/4/5`) still cuts.
      i += 1;
      while (i < rest.length && /[0-9]/u.test(rest[i] as string)) i += 1;
      continue;
    }
    if (depth === 0) {
      const op = matchInfixAt(rest, i);
      // An operator at the chunk's head is infix only when the chunk is
      // the operator alone (`?`, `+`, `,` as their own chunks); a head
      // `-` before digits belongs to the number, a head mark to the term.
      // An operator at the chunk's very end has no right side inside
      // the chunk: when it can also be a postfix mark (`~`, `@`), it
      // is one (`vs~`), not an infix with a missing side. The same
      // holds tight against the product comma: `x ' 1~, y` is the
      // open slice `x ' 1~` as a product factor — the reading the
      // spaced `x ' 1~ , y` already had, and the one the self-host
      // parser gives it (parseGetKey consumes `1~` as the slice
      // before the comma is seen). The comma itself is then matched
      // as the infix on the next step, flushing `1~` as one term.
      const atChunkEnd = op !== undefined && i + op.length >= rest.length;
      const postfixable = op === "~" || op === "@";
      const beforeComma = postfixable && rest[i + 1] === ",";
      // A `-` before a digit is the number's sign when nothing
      // but prefix marks precedes it in this segment (`~-1`,
      // the R79 key form) — the same rule pushTerm applies.
      const signOfNumber = op === "-" && /^[0-9]/u.test(rest.slice(i + 1)) &&
        [...rest.slice(start, i)].every((c) => "#!~$@-".includes(c));
      if (op !== undefined && !signOfNumber && (rest.slice(start) === op || ((i > start || items[items.length - 1]?.role === "term") && !(atChunkEnd && postfixable) && !beforeComma))) {
        // `@` and `~` and `-` tight against a core on one side only are
        // marks, already handled inside pushTerm when the whole chunk is
        // one term. Here both sides exist inside the chunk, so it is infix.
        // The longest match wins, so `a!=4` segments as `!=`, not as
        // the postfix `!` plus `=`; the deleted `===` still fails,
        // because `==` followed by `=` has no reading.
        flush(i);
        items.push({ role: "op", op });
        i += op.length;
        start = i;
        continue;
      }
    }
    i += 1;
  }
  flush(rest.length);
  // The chunk's preceding space run rides on its first item:
  // gap >= 2 is the looser coproduct tier (see parseBlank2).
  if (items.length > 0 && gap > 0) items[0] = { ...items[0], gap } as Item;
  return items;
}

// ---------------------------------------------------------------------------
// Kinds of leaves and trees (§2, subset).
// ---------------------------------------------------------------------------

/** The fields of a structure tree, looking through brackets and names. */
function structFieldsOf(tree: Tree, defs: ReadonlyMap<string, DefEntry>, seen: Set<string> = new Set()): readonly StructField[] | undefined {
  switch (tree.type) {
    case "struct": {
      if (tree.spread === undefined) return tree.fields;
      const base = structFieldsOf(tree.spread, defs, seen);
      if (base === undefined) return tree.fields;
      const written = new Set(tree.fields.map((f) => f.name));
      return [...tree.fields, ...base.filter((f) => !written.has(f.name))];
    }
    case "bracket":
      return structFieldsOf(tree.inner, defs, seen);
    case "name": {
      if (seen.has(tree.text)) return undefined;
      const def = defs.get(tree.text);
      if (def === undefined) return undefined;
      seen.add(tree.text);
      try { return structFieldsOf(def.tree, defs, seen); } finally { seen.delete(tree.text); }
    }
    default:
      return undefined;
  }
}

/** The kind a literal-key get is born with (R26), when it is visible. */
function getBirthKind(left: Tree, key: Tree, defs: ReadonlyMap<string, DefEntry>): Kind | undefined {
  const fields = structFieldsOf(left, defs);
  if (fields === undefined) return undefined;
  let value: Tree | undefined;
  if (key.type === "name") value = fields.find((f) => f.name === key.text)?.value;
  else if (key.type === "literal" && /^-?\d+$/u.test(key.text)) {
    const n = Number(key.text);
    const i = n < 0 ? fields.length + n : n;
    value = fields[i]?.value;
  }
  return value === undefined ? undefined : kindOf(value, defs);
}

function kindOf(tree: Tree, defs: ReadonlyMap<string, DefEntry>): Kind {
  switch (tree.type) {
    case "struct":
      return "A";
    case "literal":
      return "A";
    case "void":
      return "A";
    case "unit":
      return "L"; // `_` alone is the identity (R29)
    case "name": {
      const def = defs.get(tree.text);
      return def === undefined ? "A" : def.kind;
    }
    case "lambda":
    case "pointfree":
      return "L";
    case "bracket":
      return kindOf(tree.inner, defs);
    case "marked":
      // `$x` (address) is a value; other marks keep the core's kind here.
      // A leading `@` lowers an address to the function it points
      // at, so the term is a function: `use : f x ? @f x` reads
      // `(apply @f x)`.
      if (tree.marks[0] === "@") return "L";
      if (tree.marks.length === 1 && tree.marks[0] === "||") return "A";
      return tree.marks.includes("$") ? "A" : kindOf(tree.core, defs);
    case "infix":
      // A get's kind is the birth of the gotten thing (R26): getting
      // a function field is a function, so it can be applied.
      if (tree.op === "'") {
        const birth = getBirthKind(tree.left, tree.right, defs);
        if (birth !== undefined) return birth;
      }
      // `&`, `|`, `;` can stand for a function when a side is one (V7);
      // other infix forms are values.
      if (tree.op === "&" || tree.op === "|" || tree.op === ";") {
        return kindOf(tree.left, defs) === "L" || kindOf(tree.right, defs) === "L" ? "L" : "A";
      }
      return "A";
    case "product":
      // A product with a function factor behaves as a function (V4).
      return tree.items.some((item) => kindOf(item, defs) === "L") ? "L" : "A";
    case "construct":
      return "A";
    case "compose":
      return "L";
    case "apply": {
      // An application whose head still has mouths open is a
      // function (a partial application is L by birth: after
      // `add1 : add 1`, the line `add1 5` is `(apply add1 5)`
      // in alpha1's table). Only a closed application is A.
      const left = remainingArity(tree, defs);
      return left !== undefined && left > 0 ? "L" : "A";
    }
  }
}

/** The mouths a function tree still has open, for the heads
 *  whose arity this subset can count; undefined otherwise.
 *  (plainArity is the narrower count for plain heads, used
 *  by the hole rules; this one also follows compositions
 *  and gets only as far as their head.) */
function remainingArity(tree: Tree, defs: ReadonlyMap<string, DefEntry>, seen: Set<string> = new Set()): number | undefined {
  switch (tree.type) {
    case "lambda":
      return tree.rows !== undefined ? tree.rows.length : tree.seats !== undefined ? tree.seats.length : tree.pattern !== undefined ? 1 : tree.params.length;
    case "pointfree":
      return RANGE_FAMILY.has(tree.op) || PLAIN_TWO_ARG.has(tree.op) ? 2 - tree.args.length : 1;
    case "unit":
      return 1;
    case "bracket":
      return remainingArity(tree.inner, defs, seen);
    case "name": {
      if (seen.has(tree.text)) return undefined;
      const def = defs.get(tree.text);
      if (def === undefined) return undefined;
      if (def.arity !== undefined) return def.arity;
      seen.add(tree.text);
      try { return remainingArity(def.tree, defs, seen); } finally { seen.delete(tree.text); }
    }
    case "apply": {
      const head = remainingArity(tree.fn, defs, seen);
      return head !== undefined && head >= 1 ? head - 1 : undefined;
    }
    case "compose":
      return tree.stages.length > 0 ? remainingArity(tree.stages[0] as Tree, defs, seen) : undefined;
    case "marked":
      if (tree.marks.includes("$")) return undefined; // an address is a value
      return remainingArity(tree.core, defs, seen);
    default:
      return undefined;
  }
}

/** Remaining arity for the functions this subset can count; 1 otherwise. */
function arityOf(tree: Tree, defs: ReadonlyMap<string, DefEntry>): number {
  if (tree.type === "lambda") return tree.rows !== undefined ? tree.rows.length : tree.seats !== undefined ? tree.seats.length : tree.params.length;
  if (tree.type === "pointfree") {
    // The range family and the other non-folding two-argument
    // operators read as plain two-argument functions (R32);
    // other point-free forms count as 1 here.
    return RANGE_FAMILY.has(tree.op) || PLAIN_TWO_ARG.has(tree.op) ? 2 - tree.args.length : 1;
  }
  if (tree.type === "unit") return 1;
  if (tree.type === "bracket") return arityOf(tree.inner, defs);
  if (tree.type === "name") {
    const def = defs.get(tree.text);
    if (def === undefined) return 1;
    return def.arity !== undefined ? def.arity : arityOf(def.tree, defs);
  }
  return 1;
}

/**
 * The arity of a plain function (素の関数, §3.4): a lambda, a name
 * resolving to one, a bracket around one, or a partial application of
 * one. Anything else (point-free forms, compositions, products) is
 * not a plain head and cannot take holes (R16). Undefined when the
 * tree is not a plain function.
 */
function plainArity(tree: Tree, defs: ReadonlyMap<string, DefEntry>, seen: Set<string> = new Set()): number | undefined {
  switch (tree.type) {
    case "lambda":
      // A parameter-block function is not a plain head: its open
      // mouths may carry defaults (R107/G19), so no hole reading.
      return tree.pattern !== undefined || tree.rows !== undefined || tree.seats !== undefined ? undefined : tree.params.length;
    case "bracket":
      return plainArity(tree.inner, defs, seen);
    case "name": {
      if (seen.has(tree.text)) return undefined;
      const def = defs.get(tree.text);
      if (def === undefined) return undefined;
      seen.add(tree.text);
      try { return plainArity(def.tree, defs, seen); } finally { seen.delete(tree.text); }
    }
    case "apply": {
      const head = plainArity(tree.fn, defs, seen);
      return head !== undefined && head >= 1 ? head - 1 : undefined;
    }
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------------------
// Coproduct resolution (§3.1 / §3.3, subset): fold a flat sequence of
// terms left to right over a stack.
// ---------------------------------------------------------------------------

interface ChainStage {
  /** The function term heading this stage. */
  fn: Tree;
  /** Argument elements fed so far, in order. */
  fed: Tree[];
  arityLeft: number;
  arityInitial: number;
  /** Set when an identity stage has passed its input through (R74). */
  passed?: Tree;
  /** Hole arguments: fed index -> the stage's arityLeft when the hole
   *  arrived (R16/R34 holes; R46 decides by that count). */
  holeAt: Map<number, number>;
  /** A bracket function's stage: one reference seat that keeps
   *  taking the row's terms into one argument (R64), until a
   *  composition closes it (seatDone) or the segment ends. */
  seat?: boolean;
  seatDone?: boolean;
}

interface StackEntry {
  /** A finished value, or an open function chain waiting for arguments. */
  tree: Tree;
  readonly kind: Kind;
  readonly chain?: ChainStage[];
}

function stageTree(stage: ChainStage): Tree {
  if (stage.passed !== undefined) return stage.passed;
  if (stage.seat === true) {
    // The whole row the seat gathered is one argument: a lone term
    // stays as it is, several terms form a construct (alpha1's tree
    // for `fp 1 2` is (apply fp (construct 1 2))).
    if (stage.fed.length === 0) return stage.fn;
    const arg =
      stage.fed.length === 1
        ? (stage.fed[0] as Tree)
        : { type: "construct", items: [...stage.fed] } as Tree;
    return { type: "apply", fn: stage.fn, arg };
  }
  let tree = stage.fn;
  for (const arg of stage.fed) tree = { type: "apply", fn: tree, arg };
  return tree;
}

function entryTree(entry: StackEntry): Tree {
  if (entry.chain === undefined) return entry.tree;
  return entry.chain.length > 1
    ? { type: "compose", stages: entry.chain.map(stageTree) }
    : stageTree(entry.chain[0] as ChainStage);
}

/** The pattern of a bracket-function head, looking through names
 *  and brackets (undefined for anything else). */
function headPattern(tree: Tree, defs: ReadonlyMap<string, DefEntry>, seen: Set<string> = new Set()): readonly PatternElem[] | undefined {
  switch (tree.type) {
    case "lambda":
      return tree.pattern;
    case "bracket":
      return headPattern(tree.inner, defs, seen);
    case "name": {
      if (seen.has(tree.text)) return undefined;
      const def = defs.get(tree.text);
      if (def === undefined) return undefined;
      seen.add(tree.text);
      try { return headPattern(def.tree, defs, seen); } finally { seen.delete(tree.text); }
    }
    default:
      return undefined;
  }
}

function newStage(tree: Tree, defs: ReadonlyMap<string, DefEntry>): ChainStage {
  const seat = headPattern(tree, defs) !== undefined;
  const arity = seat ? 1 : arityOf(tree, defs);
  return { fn: tree, fed: [], arityLeft: arity, arityInitial: arity, holeAt: new Map(), ...(seat ? { seat: true } : {}) };
}

function feedChain(chain: ChainStage[], arg: Tree, hole = false): StackEntry {
  const stages = chain.map((s) => ({ ...s, fed: [...s.fed], holeAt: new Map(s.holeAt) }));
  // An untouched composed function receives the value as a whole:
  // (apply (compose f g) x), the spec's §1.3 shape.
  if (
    stages.length > 1 &&
    stages.every((s) => s.arityLeft === s.arityInitial && s.fed.length === 0 && s.passed === undefined) &&
    (stages[0] as ChainStage).arityLeft === 1
  ) {
    return {
      tree: { type: "apply", fn: { type: "compose", stages: stages.map(stageTree) }, arg },
      kind: "A",
    };
  }
  let incoming: Tree = arg;
  for (const stage of stages) {
    if (stage.seat === true) {
      if (stage.seatDone !== true) {
        // The seat absorbs the term into its one argument and the
        // chain stays open (R64).
        stage.fed.push(incoming);
        const entry: StackEntry = { tree: stageTree(stage), kind: "L", chain: stages };
        entry.tree = entryTree(entry);
        return entry;
      }
      incoming = stageTree(stage);
      continue;
    }
    if (stage.arityLeft === 0) continue;
    if (stage.fn.type === "unit") {
      stage.passed = incoming; // the identity disappears, passing its input on (R74)
      stage.arityLeft = 0;
    } else {
      if (hole) stage.holeAt.set(stage.fed.length, stage.arityLeft);
      stage.fed.push(incoming);
      stage.arityLeft -= 1;
    }
    if (stage.arityLeft > 0) {
      const entry: StackEntry = { tree: stageTree(stage), kind: "L", chain: stages };
      entry.tree = entryTree(entry);
      return entry;
    }
    incoming = stageTree(stage);
  }
  // A closed chain keeps its stages when a stage carries holes, so
  // the finalizer can still rewrite them (R16/R34) or convert them
  // (R46); the entry is a value either way.
  return stages.some((s) => s.holeAt.size > 0)
    ? { tree: incoming, kind: "A", chain: stages }
    : { tree: incoming, kind: "A" };
}

/** Feed one term into a coproduct stack (the §3.3 machine, one step). */
function feedTerm(stack: StackEntry[], term: Tree, defs: ReadonlyMap<string, DefEntry>, line: number): void {
  const top = stack[stack.length - 1];

  // A bare `_` fed into a plain function's mouth is a hole (R16/R34):
  // it is recorded as an argument, and rewritten at the end.
  if (term.type === "unit" && top !== undefined && top.kind === "L" && top.chain !== undefined && top.chain.length === 1) {
    const stage = top.chain[0] as ChainStage;
    if (stage.arityLeft > 0 && stage.passed === undefined && plainArity(stage.fn, defs) !== undefined) {
      stack[stack.length - 1] = feedChain(top.chain, term, true);
      return;
    }
  }

  const kind = kindOf(term, defs);
  if (kind === "L") {
    // A function following a holed application: the hole rules no
    // longer read the group (R16 needs every other term to be a
    // value). The one convertible case is a hole that arrived at the
    // last mouth, which is the identity composed in place (R46);
    // anything else is G7.
    if (top !== undefined && top.chain !== undefined && top.chain.length === 1 && (top.chain[0] as ChainStage).holeAt.size > 0) {
      const stage = top.chain[0] as ChainStage;
      const entries = [...stage.holeAt.entries()];
      const convertible =
        entries.length === 1 &&
        entries.every(([idx, left]) => left === 1 && idx === stage.fed.length - 1);
      if (!convertible) {
        throw new SignSyntaxError(line, "G7: a `_` in a mouth the hole rules do not read (R46)");
      }
      const base: ChainStage = {
        ...stage,
        fed: stage.fed.slice(0, -1),
        holeAt: new Map(),
        arityLeft: stage.arityLeft + 1,
      };
      const chain: ChainStage[] = [base, newStage({ type: "unit" }, defs), newStage(term, defs)];
      const entry: StackEntry = { tree: stageTree(base), kind: "L", chain };
      entry.tree = entryTree(entry);
      stack[stack.length - 1] = entry;
      return;
    }
    if (top !== undefined && top.kind === "L" && top.chain !== undefined) {
      // L L -> compose: the new function becomes the next stage (R40).
      // A composition closes a bracket function's seat (R64).
      for (const stage of top.chain) if (stage.seat === true) stage.seatDone = true;
      top.chain.push(newStage(term, defs));
      stack[stack.length - 1] = { tree: entryTree(top), kind: "L", chain: top.chain };
    } else {
      // At the head, or stacked behind a value (A L: no reading, R47).
      stack.push({ tree: term, kind: "L", chain: [newStage(term, defs)] });
    }
    return;
  }
  // term is a value.
  if (top !== undefined && top.kind === "L" && top.chain !== undefined) {
    stack[stack.length - 1] = feedChain(top.chain, term);
  } else {
    stack.push({ tree: term, kind: "A" });
  }
}

/** Rewrite a holed plain-function stage as a lambda (R16/R34). */
function rewriteHoleStage(stage: ChainStage, gen: () => string): Tree {
  const params: string[] = [];
  const fed: Tree[] = stage.fed.map((arg, idx) => {
    if (!stage.holeAt.has(idx)) return arg;
    const name = gen();
    params.push(name);
    return { type: "name", text: name } as Tree;
  });
  // Mouths never fed (k < n, R34) become parameters too. The spec
  // receives them in one variadic bracket [~c]; this subset gives
  // each its own generated name, which agrees on exact-count calls.
  for (let r = 0; r < stage.arityLeft; r += 1) {
    const name = gen();
    params.push(name);
    fed.push({ type: "name", text: name });
  }
  let body: Tree = stage.fn;
  for (const arg of fed) body = { type: "apply", fn: body, arg };
  return { type: "lambda", params, body };
}

/** The final tree of one stack entry, with hole rewriting applied. */
function finalizeEntry(entry: StackEntry, gen: () => string): Tree {
  if (entry.chain === undefined || entry.chain.length !== 1) return entryTree(entry);
  const stage = entry.chain[0] as ChainStage;
  if (stage.holeAt.size === 0) return stageTree(stage);
  return rewriteHoleStage(stage, gen);
}

function stackTree(stack: readonly StackEntry[], line: number, gen: () => string): Tree {
  if (stack.length === 0) throw new Error("empty sequence");
  const entries = [...stack];
  // R34 (k > n): surplus values stacked after a holed application
  // fill its holes from the front; what remains stays stacked.
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i] as StackEntry;
    if (entry.chain === undefined || entry.chain.length !== 1) continue;
    const stage = entry.chain[0] as ChainStage;
    while (stage.holeAt.size > 0 && i + 1 < entries.length) {
      const next = entries[i + 1] as StackEntry;
      if (next.kind !== "A" || next.chain !== undefined) break;
      const idx = Math.min(...stage.holeAt.keys());
      stage.fed[idx] = entryTree(next);
      stage.holeAt.delete(idx);
      entries.splice(i + 1, 1);
    }
  }
  if (entries.length === 1) return finalizeEntry(entries[0] as StackEntry, gen);
  return { type: "construct", items: entries.map((e) => finalizeEntry(e, gen)) };
}

function parseExpressionItems(items: readonly Item[], line: number, defs: ReadonlyMap<string, DefEntry>): Tree {
  let pos = 0;
  const peek = (): Item | undefined => items[pos];
  const peekOp = (): string | undefined => {
    const item = items[pos];
    return item !== undefined && item.role === "op" ? item.op : undefined;
  };

  // P1: tiers below the two-space coproduct (`:` `?` `#` `;`
  // `|` `&` `==` `,`) cut the sequence; tiers 12-22 fold into
  // the terms first (the segment parser below). The six
  // comparisons at 10.5 stand between the two-space coproduct
  // (10.1) and the one-space coproduct (10.9): inside a group
  // `f x < 5` is (f x) < 5 and a test's literal comparison
  // `f 53 = 54` reads the call first, while a two-space gap
  // bounds how far a comparison reaches, so propositions can
  // stand side by side (`f 3 < 5  g 1 < 20`). `==`/`!==`
  // alone stay below the product, so `a,b == c,d` compares
  // the products whole.
  const LOOSE: readonly (readonly string[])[] = activeOperators.loose;
  const TIGHT: readonly (readonly string[])[] = activeOperators.tight;
  const TIGHT_SET = new Set(TIGHT.flat());
  const tierOf = (op: string): number => TIGHT.findIndex((ops) => ops.includes(op));

  const infix = (op: string, left: Tree, right: Tree): Tree => ({
    type: "infix", op, opName: activeOperators.opName[op] as string, left, right,
  });

  // Generated names for hole rewrites (R16: $p0, $p1, ...).
  let holeCount = 0;
  const genHoleName = (): string => `$p${holeCount++}`;

  /**
   * Parse one segment: terms and tier 12-22 operators. The
   * coproduct (space, tier 11 in this numbering; apply is
   * 10.4 and add 13 in the guide table's numbering, the
   * relative order the same) binds LOOSER than every tight
   * operator, so a segment is a sequence of elements, each
   * element a tight-operator expression over single terms,
   * and the elements fold by the coproduct machine (P1).
   * That is what makes `f x + 1` read f (x + 1) whether or
   * not the application is already closed, `x + f y` read
   * (x + f) y, `1 2 + 3` read 1 (2 + 3), and `f xs ' 1`
   * read f (xs ' 1) — get (tier 18 here, 17 in the guide)
   * binds stronger than application, so `headC cell ' 0`
   * is headC (cell ' 0), never (headC cell) ' 0. Loose
   * operators cut the segment before this: comparison
   * (10.5), product (9), and `==` (8) stand outside
   * application, so `f x , y` is (f x) , y, `f x == y`
   * is (f x) == y, and `f x < y` is (f x) < y.
   */
  const parseSegment = (): Tree => {
    // Decision A (2026-12-04): an order chain is a range of
    // three terms at most. The comparison operators this segment
    // consumes are noted in order; a maximal run of order
    // operators in one direction (`<` with `<=`, or `>` with
    // `>=`) may reach two operators, and the third — a
    // fourth term — is refused (compare-chain). An equality
    // operator (`=` / `!=`) breaks the run, so a sequence
    // mixing order and equality keeps its current reading;
    // tighter operators folded into the terms do not break
    // it. The counter is segment-wide, as before.
    let orderRunDir = 0;
    let orderRunLen = 0;
    const noteComparison = (op: string): void => {
      const dir = op === "<" || op === "<=" ? 1 : op === ">" || op === ">=" ? -1 : 0;
      if (dir === 0) {
        if (op === "=" || op === "!=") {
          orderRunDir = 0;
          orderRunLen = 0;
        }
        return;
      }
      if (dir === orderRunDir) orderRunLen += 1;
      else {
        orderRunDir = dir;
        orderRunLen = 1;
      }
      if (orderRunLen >= 3) {
        throw new SignSyntaxError(line, "compare-chain: an order chain is three terms at most");
      }
    };

    const parsePrimary = (): Tree => {
      const item = peek();
      if (item === undefined || item.role !== "term") {
        throw new SignSyntaxError(line, "an operator is missing its operand");
      }
      pos += 1;
      return item.tree;
    };

    // One element: a tight-operator expression over single
    // terms, precedence-climbing by tier. At the bound tier
    // only `sameTierOp` continues — a right-associative
    // operator (`^`, `@`) or one equality operator folding
    // its chain right; every other same-tier operator is
    // left for the caller, which is the left fold.
    const parseTight = (minTier: number, sameTierOp?: string): Tree => {
      let left = parsePrimary();
      for (;;) {
        const item = peek();
        if (item === undefined || item.role !== "op" || !TIGHT_SET.has(item.op)) return left;
        const op = item.op;
        const tier = tierOf(op);
        if (tier < minTier) return left;
        if (tier === minTier && sameTierOp !== undefined && op !== sameTierOp) return left;
        noteComparison(op);
        pos += 1;
        let right: Tree;
        if (op === "'") {
          // A get takes exactly one term as its literal key
          // (R26): `xs ' 1 + 5` is (xs ' 1) + 5, and the
          // term after the key is the next element
          // (`x ' k v` is (construct (' x k) v)). The one
          // continuation inside the key side is the mirror
          // get `@` at the same tier, right-associative:
          // `a ' b @ c` keeps its old reading a ' (b @ c).
          right = parsePrimary();
          if (peekOp() === "@") {
            pos += 1;
            right = infix("@", right, parseTight(tier, "@"));
          }
        } else if (activeOperators.rightAssoc.has(op) || EQUALITY_CHAIN_OPS.has(op)) {
          right = parseTight(tier, op);
        } else {
          right = parseTight(tier + 1);
        }
        left = infix(op, left, right);
      }
    };

    const machine: StackEntry[] = [];
    for (;;) {
      const item = peek();
      if (item === undefined || item.role !== "term") break;
      feedTerm(machine, parseTight(0), defs, line);
    }
    if (machine.length === 0) {
      throw new SignSyntaxError(line, "an operator is missing its operand");
    }
    return stackTree(machine, line, genHoleName);
  };

  // The six comparisons (10.5), between the two-space
  // coproduct (10.1, parseBlank2 below) and the one-space
  // coproduct (10.9, the segment above): operands are
  // segments, so application gathers first and a two-space
  // gap bounds the comparison's reach. Decision A: a maximal
  // run of order operators in one direction may reach two
  // operators (three terms); the third is refused
  // (compare-chain). An equality operator (`=` / `!=`)
  // breaks the run, and a run of one equality operator
  // folds right, each step sharing the middle term.
  const COMPARISON_OPS = activeOperators.comparison;
  const parseCmp = (): Tree => {
    let orderRunDir = 0;
    let orderRunLen = 0;
    const noteCmp = (op: string): void => {
      const dir = op === "<" || op === "<=" ? 1 : op === ">" || op === ">=" ? -1 : 0;
      if (dir === 0) {
        if (op === "=" || op === "!=") {
          orderRunDir = 0;
          orderRunLen = 0;
        }
        return;
      }
      if (dir === orderRunDir) orderRunLen += 1;
      else {
        orderRunDir = dir;
        orderRunLen = 1;
      }
      if (orderRunLen >= 3) {
        throw new SignSyntaxError(line, "compare-chain: an order chain is three terms at most");
      }
    };
    const parseEqualityRun = (op: string): Tree => {
      const first = parseSegment();
      if (peekOp() !== op) return first;
      noteCmp(op);
      pos += 1;
      return infix(op, first, parseEqualityRun(op));
    };
    let left = parseSegment();
    for (;;) {
      const op = peekOp();
      if (op === undefined || !COMPARISON_OPS.has(op)) return left;
      noteCmp(op);
      pos += 1;
      if (EQUALITY_CHAIN_OPS.has(op)) {
        left = infix(op, left, parseEqualityRun(op));
        continue;
      }
      left = infix(op, left, parseSegment());
    }
  };

  // The looser coproduct: items separated by a run of two or
  // more spaces (gap >= 2 on the item that starts a group) form
  // groups; each group reads as one segment — with a missing
  // side it is the point-free function of its bracket form —
  // and the groups fold by the coproduct machine. It stands
  // between the loose tiers (product and below) and the
  // comparisons: loose operators cut across it, while
  // comparisons, tight operators, and the single-space
  // coproduct bind inside a group. A group may open with a
  // comparison as its point-free mark (`< 5  3` is [< 5] 3);
  // `==`/`!==` keep their old refusal in that position,
  // since the scan cuts at them as loose operators.
  const LOOSE_SET = new Set(LOOSE.flat());
  const parseBlank2 = (): Tree => {
    const start = pos;
    let end = pos;
    while (end < items.length) {
      const item = items[end] as Item;
      if (item.role === "op" && LOOSE_SET.has(item.op)
          && !(end === start && COMPARISON_OPS.has(item.op))) break;
      end += 1;
    }
    const groups: Item[][] = [[]];
    for (let i = start; i < end; i += 1) {
      const item = items[i] as Item;
      if (i > start && (item.gap ?? 0) >= 2) groups.push([]);
      (groups[groups.length - 1] as Item[]).push(item);
    }
    if (groups.length === 1) return parseCmp();
    pos = end;
    const parseGroup = (group: readonly Item[]): Tree => {
      const first = group[0] as Item;
      const last = group[group.length - 1] as Item;
      if (first.role === "op") {
        if (group.length === 1) {
          return { type: "pointfree", op: first.op, args: [], missing: "left" };
        }
        const arg = parseExpressionItems(group.slice(1), line, defs);
        return { type: "pointfree", op: first.op, args: [arg], missing: "left" };
      }
      if (last.role === "op" && group.length > 1) {
        const arg = parseExpressionItems(group.slice(0, -1), line, defs);
        return { type: "pointfree", op: last.op, args: [arg], missing: "right" };
      }
      return parseExpressionItems(group, line, defs);
    };
    const machine: StackEntry[] = [];
    for (const group of groups) feedTerm(machine, parseGroup(group), defs, line);
    return stackTree(machine, line, genHoleName);
  };

  const parseLevel = (level: number): Tree => {
    if (level >= LOOSE.length) return parseBlank2();
    const ops = LOOSE[level] as readonly string[];
    // The loose levels no longer hold comparisons (they
    // stand at 10.5, inside parseBlank2's groups); this
    // counter remains for the equality-chain fold below
    // and any operator replaced back to a loose reading.
    let orderRunDir = 0;
    let orderRunLen = 0;
    const noteLooseComparison = (op: string): void => {
      const dir = op === "<" || op === "<=" ? 1 : op === ">" || op === ">=" ? -1 : 0;
      if (dir === 0) {
        if (op === "=" || op === "!=") {
          orderRunDir = 0;
          orderRunLen = 0;
        }
        return;
      }
      if (dir === orderRunDir) orderRunLen += 1;
      else {
        orderRunDir = dir;
        orderRunLen = 1;
      }
      if (orderRunLen >= 3) {
        throw new SignSyntaxError(line, "compare-chain: an order chain is three terms at most");
      }
    };
    // The right side of an equality operator, when the same
    // operator follows again: the run folds right, each step
    // sharing the middle term with the next pair.
    const parseEqualityRun = (op: string): Tree => {
      const first = parseLevel(level + 1);
      if (peekOp() !== op) return first;
      noteLooseComparison(op);
      pos += 1;
      return infix(op, first, parseEqualityRun(op));
    };
    const leftStart = pos;
    let left = parseLevel(level + 1);
    for (;;) {
      const op = peekOp();
      if (op === undefined || !ops.includes(op)) return left;
      noteLooseComparison(op);
      pos += 1;
      if (op === "?") {
        // The left of `?` binds names; it does not apply
        // them. Read it again with no known functions, so
        // a parameter name that is also a function defined
        // elsewhere in the file (P2 pre-collects kinds)
        // is not folded into an application head —
        // `[h t ~tl] ? …` beside a later `h : x ? …`
        // was refused R64, and `h t ? …` likewise.
        const bound = parseExpressionItems(items.slice(leftStart, pos - 1), line, new Map());
        const { params, pattern, seats } = lambdaParams(bound, line);
        const body = parseLevel(level); // lambda is right-associative
        left = { type: "lambda", params, body, ...(pattern !== undefined ? { pattern } : {}), ...(seats !== undefined ? { seats } : {}) };
        continue;
      }
      if (op === ":") {
        // Definitions are handled at line level; inside an expression a
        // `:` reaching here is read as a plain infix node.
        const right = parseLevel(level);
        left = infix(op, left, right);
        continue;
      }
      if (EQUALITY_CHAIN_OPS.has(op)) {
        // A run of this one equality operator folds right;
        // a different operator at this level ends the run and
        // the loop takes it with the plain left fold.
        left = infix(op, left, parseEqualityRun(op));
        continue;
      }
      const right = activeOperators.rightAssoc.has(op) ? parseLevel(level) : parseLevel(level + 1);
      if (op === ",") {
        const itemsOut: Tree[] = [
          ...(left.type === "product" ? left.items : [left]),
          ...(right.type === "product" ? right.items : [right]),
        ];
        left = { type: "product", items: itemsOut };
      } else {
        left = infix(op, left, right);
      }
    }
  };

  const tree = parseLevel(0);
  if (pos !== items.length) {
    throw new SignSyntaxError(line, "could not read the whole line");
  }
  return tree;
}

function collectParams(left: Tree, line: number): string[] {
  if (left.type === "name") return [left.text];
  if (left.type === "construct") {
    return left.items.map((item) => {
      if (item.type !== "name") throw new SignSyntaxError(line, "lambda parameters must be names");
      return item.text;
    });
  }
  if (left.type === "bracket" && left.inner.type === "construct") {
    return collectParams(left.inner, line);
  }
  if (left.type === "bracket" && left.inner.type === "name") return [left.inner.text];
  throw new SignSyntaxError(line, "the left of `?` must be parameter names");
}

/** The items of a binding sequence. A bracket's inside is
 *  read as an expression before it is known to stand left
 *  of `?`, so a name that is also a function defined
 *  elsewhere folds the following names into an application
 *  (or a composition of function names). In pattern
 *  position there is no application reading — the names
 *  bind — so the fold is unfolded back into the sequence
 *  as written. Anything that is not a name, bracket, or
 *  spread still refuses below. */
function bindingItems(tree: Tree): Tree[] {
  if (tree.type === "construct") return tree.items.flatMap(bindingItems);
  if (tree.type === "apply") return [...bindingItems(tree.fn), ...bindingItems(tree.arg)];
  if (tree.type === "compose") return tree.stages.flatMap(bindingItems);
  return [tree];
}

/** An empty / unit bracket in parameter position: one
 *  reference seat binding no name (a discard seat).
 *  The self-host reader already took it so; the TS
 *  reader refused it (param-bracket-ref-mismatch-
 *  empty-seat). It now reads as a bracket seat with
 *  no elements — the bracket count still states the
 *  reference count — and the LSP warns under that
 *  name, since a discarded reference is easily
 *  misread as no seat at all. */
function emptySeat(item: Tree): boolean {
  return item.type === "unit" || (item.type === "literal" && item.text === "[]");
}

/** Read the inside of a parameter bracket as a pattern (R64). */
function patternElems(inner: Tree, line: number): PatternElem[] {
  if (emptySeat(inner)) return [];
  const items = bindingItems(inner);
  const elems: PatternElem[] = items.map((item, i) => {
    if (emptySeat(item)) return { type: "bracket", elems: [] } as PatternElem;
    if (item.type === "name") return { type: "name", name: item.text } as PatternElem;
    if (item.type === "bracket") return { type: "bracket", elems: patternElems(item.inner, line) } as PatternElem;
    if (item.type === "marked" && item.core.type === "name" && item.marks.includes("~")) {
      if (i !== items.length - 1) throw new SignSyntaxError(line, "a spread name in a pattern must be last (R64)");
      return { type: "spread", name: item.core.text } as PatternElem;
    }
    if (item.type === "infix" && item.op === ":") {
      throw new SignSyntaxError(line, "a `:` in a parameter bracket is a default value, which is not in this subset yet; a structure is received by bare names matching its fields (§2)");
    }
    throw new SignSyntaxError(line, "a parameter pattern holds names, nested brackets, and a trailing ~name (R64)");
  });
  return elems;
}

function patternNames(elems: readonly PatternElem[]): string[] {
  const names: string[] = [];
  for (const elem of elems) {
    if (elem.type === "bracket") names.push(...patternNames(elem.elems));
    else names.push(elem.name);
  }
  return names;
}

/**
 * The left of `?`: bare names make a plain function; one bracket
 * makes a bracket function whose pattern is the receiving (R64).
 * A row mixing bare names and brackets — the way the .sn sources
 * write `d [~s]` and `[~ts] i h [~ls]` — makes a function of
 * seats: each item is one mouth, a name binds its thing whole,
 * and a bracket is one reference seat whose inside is how the
 * received thing is taken apart (in a sense, its type). The
 * seats ride as ParamRows, the parameter block's own seat
 * shape, only without defaults (a default lives in a block).
 *
 * Seat effect (param-bracket-ref-mismatch, 2026-12-30
 * ruling): each parameter bracket is exactly one
 * reference seat — `[x] [y] ?` (tight `[x][y] ?` the
 * same) is two references, x and y the first element
 * of each; `[x y] ?` is one reference taken apart.
 * The firing condition is the bracket count on the
 * left of `?` (a parameter block's bracket rows the
 * same), never the name count inside a bracket. What
 * still does not follow the bracket count — a surplus
 * argument stacking past the last seat, a written
 * vessel spreading over plain mouths, defaults filling
 * a leftover partial — keeps its own named reading
 * and is not decided by this name.
 */
function lambdaParams(left: Tree, line: number): { params: string[]; pattern?: PatternElem[]; seats?: ParamRow[] } {
  if (emptySeat(left)) return { params: [], pattern: [] };
  if (left.type === "bracket") {
    const pattern = patternElems(left.inner, line);
    return { params: patternNames(pattern), pattern };
  }
  // bindingItems unfolds an application/composition
  // fold too: a bracket whose inside is function-kind
  // (`[_] [y] ?`) folds as a compose stage, but in
  // parameter position it is still one seat.
  const seatItems = bindingItems(left);
  if (seatItems.length > 1 && seatItems.some((item) => item.type === "bracket" || emptySeat(item))) {
    const seats: ParamRow[] = seatItems.map((item) => {
      if (emptySeat(item)) return { type: "bracket", elems: [] } as ParamRow;
      if (item.type === "name") return { type: "name", name: item.text } as ParamRow;
      if (item.type === "bracket") return { type: "bracket", elems: patternElems(item.inner, line) } as ParamRow;
      throw new SignSyntaxError(line, "lambda parameters must be names or bracket seats");
    });
    const params = seats.flatMap((seat) => (seat.type === "name" ? [seat.name] : patternNames(seat.elems)));
    return { params, seats };
  }
  return { params: collectParams(left, line) };
}

/** Parse one line's text (already comment-stripped) into a tree. */
function parseLineExpression(text: string, line: number, defs: ReadonlyMap<string, DefEntry>): Tree {
  const chunks = splitChunks(text, line);
  if (chunks.length === 0) throw new SignSyntaxError(line, "empty line");
  const items: Item[] = chunks.flatMap((chunk) => chunkToItems(chunk.text, line, defs, chunk.gap));

  // A bracket whose content is a single infix with a missing side is a
  // point-free function (§2). Detected at bracket level in parseBracketKind:
  // here, a whole line cannot be point-free, only brackets can.
  const tree = parseExpressionItems(items, line, defs);
  return rewriteStructJoin(tree);
}

/**
 * The rewriting struct join (ruling, 2026-12-30):
 * `this~[foo:99]~`, tight or spaced, writes the joined
 * structure back to the base's place — the written fields
 * win, the base fills the unwritten keys, and the base
 * binding afterwards holds the joined structure. Tight,
 * the reader first makes a range over the spread struct
 * literal; spaced, a row of two spreads whose second is a
 * struct literal. Both spellings are this one form. A row
 * of two spreads with no struct literal (`a~ b~`, the
 * abolished both-postfix merge) is not this form and keeps
 * its row reading, named `struct-join-both-spread`.
 */
function rewriteStructJoin(tree: Tree): Tree {
  const spreadStruct = (t: Tree): Extract<Tree, { type: "struct" }> | undefined =>
    t.type === "marked" && t.marks.length === 1 &&
    (t.marks[0] === "_~" || t.marks[0] === "~") && t.core.type === "struct"
      ? t.core : undefined;
  const spreadCore = (t: Tree): Tree | undefined =>
    t.type === "marked" && t.marks.length === 1 &&
    (t.marks[0] === "_~" || t.marks[0] === "~") ? t.core : undefined;
  const join = (base: Tree, fields: Extract<Tree, { type: "struct" }>): Tree => ({
    type: "struct",
    fields: fields.fields,
    spread: rewriteStructJoin(base),
    mutate: true,
  });
  switch (tree.type) {
    case "infix": {
      if (tree.op === "~") {
        const fields = spreadStruct(tree.right);
        if (fields !== undefined) return join(tree.left, fields);
        // `this~[foo:99]~ ' foo`: the get binds to the
        // spread struct literal first in the reader, so
        // the join stands under the get.
        if (tree.right.type === "infix" && tree.right.op === "'") {
          const inner = spreadStruct(tree.right.left);
          if (inner !== undefined) {
            return { ...tree.right, left: join(tree.left, inner) };
          }
        }
      }
      return { ...tree, left: rewriteStructJoin(tree.left), right: rewriteStructJoin(tree.right) };
    }
    case "construct": {
      if (tree.items.length === 2) {
        const base = spreadCore(tree.items[0] as Tree);
        const fields = spreadStruct(tree.items[1] as Tree);
        if (base !== undefined && fields !== undefined) return join(base, fields);
        const second = tree.items[1] as Tree;
        if (base !== undefined && second.type === "infix" && second.op === "'") {
          const inner = spreadStruct(second.left);
          if (inner !== undefined) return { ...second, left: join(base, inner) };
        }
      }
      return { ...tree, items: tree.items.map(rewriteStructJoin) };
    }
    case "bracket":
      return { ...tree, inner: rewriteStructJoin(tree.inner) };
    case "marked":
      return { ...tree, core: rewriteStructJoin(tree.core) };
    case "product":
      return { ...tree, items: tree.items.map(rewriteStructJoin) };
    case "compose":
      return { ...tree, stages: tree.stages.map(rewriteStructJoin) };
    case "apply":
      return { ...tree, fn: rewriteStructJoin(tree.fn), arg: rewriteStructJoin(tree.arg) };
    case "pointfree":
      return { ...tree, args: tree.args.map(rewriteStructJoin) };
    case "struct":
      return {
        ...tree,
        fields: tree.fields.map((f) => ({ name: f.name, value: rewriteStructJoin(f.value) })),
        ...(tree.spread !== undefined ? { spread: rewriteStructJoin(tree.spread) } : {}),
      };
    case "lambda": {
      const block = (b: BlockBody): BlockBody => ({
        ...b,
        rows: b.rows.map((r) => r.type === "row"
          ? { ...r, tree: rewriteStructJoin(r.tree) }
          : {
              ...r,
              cond: rewriteStructJoin(r.cond),
              value: r.value.type === "block" ? block(r.value) : rewriteStructJoin(r.value),
            }),
      });
      return {
        ...tree,
        body: tree.body.type === "block" ? block(tree.body) : rewriteStructJoin(tree.body),
      };
    }
    default:
      return tree;
  }
}

/** Re-read a bracket's inner tree: detect point-free forms. */
function resolveBracket(tree: Tree, line: number): Tree {
  if (tree.type !== "bracket") return tree;
  const inner = tree.inner;
  // `[op args…]` or `[args… op]` cannot be produced by the expression
  // parser (a leading/trailing operator has no operand), so point-free
  // brackets are detected textually in parseCore below instead.
  void inner;
  void line;
  return tree;
}

// ---------------------------------------------------------------------------
// Program reading.
// ---------------------------------------------------------------------------

function isCommentLine(raw: string): boolean {
  const text = raw.trimStart();
  if (!text.startsWith("`")) return false;
  const close = text.indexOf("`", 1);
  if (close === -1) return true;
  const after = text[close + 1];
  // An expression only when the closing backquote is followed by a
  // postfix mark or a space; anything else is a comment.
  return !(after === "@" || after === "~" || after === "!" || after === " ");
}

/**
 * Split a block row at its top-level `:` (the branch colon, V8).
 * Colons inside brackets or strings do not split. Returns undefined
 * when the row has no top-level colon (a plain row).
 */
function splitBranch(text: string): { cond: string; value: string } | undefined {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (ch === "`") {
      const close = text.indexOf("`", i + 1);
      i = close === -1 ? text.length : close;
      continue;
    }
    if (ch === "\\") { i++; continue; }
    if (ch === "[" || ch === "{" || ch === "(") depth++;
    else if (ch === "]" || ch === "}" || ch === ")") depth--;
    else if (ch === ":" && depth === 0) {
      return { cond: text.slice(0, i).trim(), value: text.slice(i + 1).trim() };
    }
  }
  return undefined;
}

/** Read a parameter list (`x`, `x y`, `[a b]`) into names / a pattern. */
function paramsOf(text: string, line: number, defs: ReadonlyMap<string, DefEntry>): { params: string[]; pattern?: PatternElem[]; seats?: ParamRow[] } {
  // Parameter names bind; they do not apply. Reading
  // them against the file's definitions folds a name
  // that is also a function defined elsewhere into an
  // application head (prog12's `[h [~t] ~tl]` beside
  // a later `h`), so the left of `?` is read with no
  // known functions, as in parseLevel's `?` arm.
  void defs;
  const expr = parseLineExpression(text.trim(), line, new Map());
  return lambdaParams(expr, line);
}

interface SrcLine {
  readonly line: number;
  readonly indent: number;
  readonly text: string;
  readonly skip: boolean;
}

/** What the left of a `#` write stands on. A write goes
 *  through a place: a literal address, or a name holding
 *  one. A function address is a level of its own — where
 *  it is written on the left of `#`, the notice is
 *  level-mismatch (R62). An address carried through
 *  arithmetic — a difference, a shift — is not a place
 *  at all: a difference is not a position (G21). */
export type PlaceKind = "place" | "function-address" | "not-a-place" | "unknown";

const PLACE_SHIFT_OPS = new Set(["+", "-", "&&", "||", ";;", "<<", ">>"]);

export function classifyPlace(
  tree: Tree,
  resolve: (name: string) => Tree | undefined,
  seenIn: ReadonlySet<string> = new Set(),
): PlaceKind {
  const seen: Set<string> = seenIn instanceof Set ? seenIn : new Set(seenIn);
  switch (tree.type) {
    case "literal":
      return /^0x[0-9A-Fa-f]+$/.test(tree.text) || /^[0-9]+x[0-9A-Fa-f]+$/.test(tree.text)
        ? "place"
        : "unknown";
    case "marked":
      if (tree.marks[0] === "$") return "function-address";
      return classifyPlace(tree.core, resolve, seen);
    case "bracket":
      return classifyPlace(tree.inner, resolve, seen);
    case "name": {
      if (seen.has(tree.text)) return "unknown";
      const target = resolve(tree.text);
      if (target === undefined) return "unknown";
      seen.add(tree.text);
      try { return classifyPlace(target, resolve, seen); } finally { seen.delete(tree.text); }
    }
    case "infix": {
      if (!PLACE_SHIFT_OPS.has(tree.op)) return "unknown";
      const l = classifyPlace(tree.left, resolve, seen);
      const r = classifyPlace(tree.right, resolve, seen);
      return l === "place" || l === "function-address" || r === "place" || r === "function-address"
        ? "not-a-place"
        : "unknown";
    }
    default:
      return "unknown";
  }
}

function treeChildren(t: Tree): Tree[] {
  switch (t.type) {
    case "bracket":
      return [t.inner];
    case "marked":
      return [t.core];
    case "apply":
      return [t.fn, t.arg];
    case "compose":
      return [...t.stages];
    case "construct":
    case "product":
      return [...t.items];
    case "infix":
      return [t.left, t.right];
    case "struct":
      return [...t.fields.map((f) => f.value), ...(t.spread !== undefined ? [t.spread] : [])];
    case "pointfree":
      return [...t.args];
    case "lambda": {
      const out: Tree[] = [];
      if (t.rows !== undefined) {
        for (const row of t.rows) {
          if (row.type === "name" && row.default !== undefined) out.push(row.default);
        }
      }
      if (t.body.type === "block") {
        for (const row of t.body.rows) {
          if (row.type === "row") out.push(row.tree);
          else {
            out.push(row.cond);
            if (row.value.type !== "block") out.push(row.value);
            else for (const inner of row.value.rows) if (inner.type === "row") out.push(inner.tree);
          }
        }
      } else out.push(t.body);
      return out;
    }
    default:
      return [];
  }
}

/** Every `#` write in a tree, checked: writing to a
 *  difference or a shifted address is refused where it
 *  is read (G21). */
function checkWritePlaces(tree: Tree, line: number, resolve: (name: string) => Tree | undefined): void {
  if (tree.type === "infix" && tree.op === "#" && classifyPlace(tree.left, resolve) === "not-a-place") {
    throw new SignSyntaxError(line, "writing to a difference or shifted address: not a place (G21)");
  }
  for (const c of treeChildren(tree)) checkWritePlaces(c, line, resolve);
}

/** Every name a tree refers to, at any depth — the
 *  reference walk an import's spread follows, so an
 *  exported definition's private helpers ride along. */
function collectNames(tree: Tree | BlockBody, into: Set<string>): void {
  if (tree.type === "block") {
    for (const row of tree.rows) {
      if (row.type === "row") collectNames(row.tree, into);
      else {
        collectNames(row.cond, into);
        collectNames(row.value, into);
      }
    }
    return;
  }
  if (tree.type === "name") into.add(tree.text);
  if (tree.type === "lambda") {
    if (tree.rows !== undefined) {
      for (const row of tree.rows) {
        if (row.type === "name" && row.default !== undefined) collectNames(row.default, into);
      }
    }
    collectNames(tree.body, into);
    return;
  }
  for (const c of treeChildren(tree)) collectNames(c, into);
}

/** How a mouth received its name, for the dynamic
 *  index reading (designer, 2026-12-11): a number is
 *  not received by reference, so a bare mouth's name
 *  in key position is a dynamic position
 *  (`[~xs] i ? xs ' i`); a name is a vessel received
 *  by reference and peeled one stage, so `k~` where
 *  k is a whole-vessel spread binding is a dynamic
 *  field name (`[~p] [~k] ? p ' k~`). The meanings
 *  separate by how the key was received. A pattern
 *  projection is neither: its name in key position
 *  keeps the field-name reading. The rewrite marks
 *  the two dynamic keys (`dynpos` / `dynname`) so
 *  every stage reads them explicitly; every other
 *  key stays literal (R26), and the crossed forms —
 *  a whole-vessel name unpeeled in key position, a
 *  bare mouth's name peeled — are refused by name. */
type MouthKind = "bare" | "whole" | "proj";

function mouthKindsOf(elems: readonly PatternElem[], into: Map<string, MouthKind>): void {
  for (const elem of elems) {
    if (elem.type === "name") into.set(elem.name, "proj");
    else if (elem.type === "spread") into.set(elem.name, "whole");
    else mouthKindsOf(elem.elems, into);
  }
}

function rewriteDynKeys(
  tree: Tree | BlockBody,
  line: number,
  scope: ReadonlyMap<string, MouthKind>,
): Tree | BlockBody {
  if (tree.type === "block") {
    return {
      type: "block",
      rows: tree.rows.map((row) =>
        row.type === "row"
          ? { ...row, tree: rewriteDynKeys(row.tree, row.line, scope) as Tree }
          : {
              ...row,
              cond: rewriteDynKeys(row.cond, row.line, scope) as Tree,
              value: rewriteDynKeys(row.value, row.line, scope) as Tree | BlockBody,
            },
      ),
    };
  }
  switch (tree.type) {
    case "name":
    case "literal":
    case "unit":
    case "void":
      return tree;
    case "bracket":
      return { type: "bracket", inner: rewriteDynKeys(tree.inner, line, scope) as Tree };
    case "marked":
      return { type: "marked", marks: tree.marks, core: rewriteDynKeys(tree.core, line, scope) as Tree };
    case "product":
    case "construct":
      return { ...tree, items: tree.items.map((t) => rewriteDynKeys(t, line, scope) as Tree) };
    case "compose":
      return { ...tree, stages: tree.stages.map((t) => rewriteDynKeys(t, line, scope) as Tree) };
    case "apply":
      return {
        ...tree,
        fn: rewriteDynKeys(tree.fn, line, scope) as Tree,
        arg: rewriteDynKeys(tree.arg, line, scope) as Tree,
      };
    case "pointfree":
      return { ...tree, args: tree.args.map((t) => rewriteDynKeys(t, line, scope) as Tree) };
    case "struct":
      return {
        ...tree,
        fields: tree.fields.map((f) => ({ name: f.name, value: rewriteDynKeys(f.value, line, scope) as Tree })),
        ...(tree.spread !== undefined ? { spread: rewriteDynKeys(tree.spread, line, scope) as Tree } : {}),
      };
    case "infix": {
      const left = rewriteDynKeys(tree.left, line, scope) as Tree;
      if (tree.op !== "'") {
        return { ...tree, left, right: rewriteDynKeys(tree.right, line, scope) as Tree };
      }
      const key = tree.right;
      if (key.type === "name") {
        const kind = scope.get(key.text);
        if (kind === "bare") {
          return { ...tree, left, right: { type: "marked", marks: ["dynpos"], core: key } };
        }
        if (kind === "whole") {
          throw new SignSyntaxError(
            line,
            `a name received by reference is peeled one stage in key position: write ${key.text}~ (dynamic name index)`,
          );
        }
        return { ...tree, left };
      }
      if (
        key.type === "marked" &&
        key.marks.length === 1 &&
        key.marks[0] === "_~" &&
        key.core.type === "name"
      ) {
        const kind = scope.get(key.core.text);
        if (kind === "whole") {
          return { ...tree, left, right: { type: "marked", marks: ["dynname"], core: key.core } };
        }
        if (kind === "bare") {
          throw new SignSyntaxError(
            line,
            `a number is not received by reference: ${key.core.text}~ does not peel a bare mouth (dynamic position is written ${key.core.text})`,
          );
        }
        return { ...tree, left };
      }
      return { ...tree, left, right: rewriteDynKeys(key, line, scope) as Tree };
    }
    case "lambda": {
      const inner = new Map(scope);
      let rows = tree.rows;
      if (rows !== undefined) {
        // A default reads the mouths before it (R107):
        // rewrite each default under the scope so far,
        // then bind its own row.
        const out: ParamRow[] = [];
        for (const row of rows) {
          if (row.type === "name") {
            out.push(
              row.default !== undefined
                ? { ...row, default: rewriteDynKeys(row.default, line, inner) as Tree }
                : row,
            );
            inner.set(row.name, "bare");
          } else {
            mouthKindsOf(row.elems, inner);
            out.push(row);
          }
        }
        rows = out;
      } else if (tree.seats !== undefined) {
        for (const seat of tree.seats) {
          if (seat.type === "name") inner.set(seat.name, "bare");
          else mouthKindsOf(seat.elems, inner);
        }
      } else if (tree.pattern !== undefined) {
        mouthKindsOf(tree.pattern, inner);
      } else {
        for (const p of tree.params) inner.set(p, "bare");
      }
      return {
        ...tree,
        ...(rows !== undefined ? { rows } : {}),
        body: rewriteDynKeys(tree.body, line, inner),
      };
    }
  }
}

export function readProgram(source: string, header?: ReadonlyMap<string, HeaderSig>, options?: { imports?: ImportSources; resolving?: ReadonlySet<string> }): ReadResult {
  const priorOperators = activeOperators;
  activeOperators = DEFAULT_OPERATORS;
  try {
    return readProgramInner(source, header, options);
  } finally {
    activeOperators = priorOperators;
  }
}

function readProgramInner(source: string, header?: ReadonlyMap<string, HeaderSig>, options?: { imports?: ImportSources; resolving?: ReadonlySet<string> }): ReadResult {
  const definitions = new Map<string, DefEntry>();
  const lines: ReadLine[] = [];
  const rows: ReadRow[] = [];
  const imports: ImportRecord[] = [];
  /** Names this file itself defines (marks stripped) —
   *  an import never shadows the file's own names. */
  const localNames = new Set<string>();
  /** Names an import has already spread here — the
   *  first import to bring a name wins. */
  const spreadNames = new Set<string>();
  // Indentation is the leading whitespace run (alpha1 counts TABs;
  // this subset accepts any consistent run and works by relative depth).
  const physical: SrcLine[] = [];
  // A head backquote string with no closing backquote on its
  // line stands open over the following lines (multi-line
  // comment, as in llvm.sn:88-89): lines are held until the
  // line carrying the closing backquote, where the same
  // look-ahead as isCommentLine decides — followed by a
  // postfix mark or a space, the held lines join into one
  // expression line (a string value spanning lines, kept
  // verbatim inside the backquotes); otherwise the whole
  // span is a comment and every held line is skipped. An
  // unclosed head string at end of file is a comment to the
  // end, as a single unclosed comment line already was. A
  // string that does not head its line and spans lines is
  // still refused downstream as unterminated, by name.
  let heldHead: { at: number; text: string } | undefined;
  for (const [index, raw] of source.split(/\r?\n/u).entries()) {
    const line = index + 1;
    if (heldHead !== undefined) {
      const close = raw.indexOf("`");
      if (close === -1) {
        heldHead.text += `\n${raw}`;
        physical.push({ line, indent: 0, text: "", skip: true });
        continue;
      }
      const after = raw[close + 1];
      if (after === "@" || after === "~" || after === "!" || after === " ") {
        const first = physical[heldHead.at] as SrcLine;
        physical[heldHead.at] = {
          line: first.line,
          indent: first.indent,
          text: `${heldHead.text}\n${raw}`,
          skip: false,
        };
      }
      physical.push({ line, indent: 0, text: "", skip: true });
      heldHead = undefined;
      continue;
    }
    if (raw.trim() === "" || isCommentLine(raw)) {
      const indent = (/^\s*/u.exec(raw)?.[0] ?? "").length;
      physical.push({ line, indent, text: "", skip: true });
      const text = raw.trimStart();
      if (text.startsWith("`") && text.indexOf("`", 1) === -1) {
        heldHead = { at: physical.length - 1, text: raw.trimStart() };
      }
      continue;
    }
    const indent = (/^\s*/u.exec(raw)?.[0] ?? "").length;
    physical.push({ line, indent, text: raw.trim(), skip: false });
  }

  // A multi-line bracket stands on its own lines: after a
  // bracket that stays open past the line's end, the line ends
  // (its rows begin on the next line), and before a bracket
  // that closes lines above it, the line breaks too (the
  // closing bracket starts its line; stacked closers share it).
  {
    const stack: { line: number; index: number }[] = [];
    for (const L of physical) {
      if (L.skip) continue;
      const text = L.text;
      let inString = false;
      let firstSpanningCloser = -1;
      for (let i = 0; i < text.length; i += 1) {
        const ch = text[i] as string;
        if (inString) {
          if (ch === "`") inString = false;
          continue;
        }
        if (ch === "`") { inString = true; continue; }
        if (ch === "\\") { i += 1; continue; }
        if (ch === "[" || ch === "{" || ch === "(") {
          stack.push({ line: L.line, index: i });
        } else if (ch === "]" || ch === "}" || ch === ")") {
          const top = stack.pop();
          if (top !== undefined && top.line < L.line && firstSpanningCloser === -1) {
            firstSpanningCloser = i;
          }
        }
      }
      if (firstSpanningCloser !== -1 && text.slice(0, firstSpanningCloser).trim() !== "") {
        throw new SignSyntaxError(L.line, "before a bracket that closes lines above it, put a line break (R117)",
          { column: L.indent + firstSpanningCloser, endColumn: L.indent + firstSpanningCloser + 1 });
      }
      const openHere = stack.find((e) => e.line === L.line);
      if (openHere !== undefined && text.slice(openHere.index + 1).replace(/[\s([{]/gu, "") !== "") {
        throw new SignSyntaxError(L.line, "after a bracket that continues on the next line, put a line break (R117)",
          { column: L.indent + openHere.index, endColumn: L.indent + openHere.index + 1 });
      }
    }
  }

  // A bracket left open at a line's end continues on the following
  // lines (R117): join them into one logical line with ⏎ row
  // marks, keeping the first line's number and indent. Every
  // block reader below then sees whole brackets only.
  const src: SrcLine[] = [];
  for (let idx = 0; idx < physical.length; idx += 1) {
    const L = physical[idx] as SrcLine;
    if (L.skip) { src.push(L); continue; }
    let text = L.text;
    let depth = bracketDelta(text);
    let j = idx;
    while (depth > 0 && j + 1 < physical.length) {
      j += 1;
      const C = physical[j] as SrcLine;
      if (C.skip) continue;
      text += ` ⏎ ${C.text}`;
      depth += bracketDelta(C.text);
    }
    if (j !== idx) {
      src.push({ line: L.line, indent: L.indent, text, skip: false });
      idx = j;
    } else {
      src.push(L);
    }
  }

  /**
   * Parse an indented block starting at index `start`, under a header
   * whose indent is `parentIndent`. A block sits right of an operator
   * (`:` or `?`); rows are plain rows or branches (V8).
   */
  const parseBlock = (start: number, parentIndent: number, defs: ReadonlyMap<string, DefEntry> = definitions): { body: BlockBody; next: number } => {
    const blockRows: BlockRow[] = [];
    let blockIndent = -1;
    let i = start;
    while (i < src.length) {
      const L = src[i] as SrcLine;
      if (L.skip) { i++; continue; }
      if (L.indent <= parentIndent) break;
      if (blockIndent === -1) blockIndent = L.indent;
      if (L.indent < blockIndent) break;
      if (L.indent > blockIndent) {
        throw new SignSyntaxError(L.line, "a deeper indent without an operator header (a block sits right of `:` or `?`)");
      }
      const split = splitBranch(L.text);
      if (split === undefined) {
        const tree = resolveBracket(parseLineExpression(L.text, L.line, defs), L.line);
        blockRows.push({ type: "row", line: L.line, tree });
        i++;
      } else {
        const cond = resolveBracket(parseLineExpression(split.cond, L.line, defs), L.line);
        if (split.value === "") {
          const nested = parseBlock(i + 1, blockIndent, defs);
          blockRows.push({ type: "branch", line: L.line, cond, value: nested.body });
          i = nested.next;
        } else if (/\?\s*$/u.test(split.value)) {
          const { params, pattern, seats } = paramsOf(split.value.slice(0, split.value.lastIndexOf("?")), L.line, defs);
          const nested = parseBlock(i + 1, blockIndent, defs);
          blockRows.push({ type: "branch", line: L.line, cond, value: { type: "lambda", params, body: nested.body, ...(pattern !== undefined ? { pattern } : {}), ...(seats !== undefined ? { seats } : {}) } });
          i = nested.next;
        } else {
          const value = resolveBracket(parseLineExpression(split.value, L.line, defs), L.line);
          blockRows.push({ type: "branch", line: L.line, cond, value });
          i++;
        }
      }
    }
    if (blockRows.length === 0) {
      throw new SignSyntaxError(src[start]?.line ?? 1, "an indented block was expected here");
    }
    // V8: a bare row before or between branches stops the file; one
    // bare row at the very end is the default.
    if (blockRows.some((r) => r.type === "branch")) {
      blockRows.forEach((r, idx) => {
        if (r.type === "row" && idx !== blockRows.length - 1) {
          throw new SignSyntaxError(r.line, "body-bare-row-between: a bare row before or between branches");
        }
      });
    }
    return { body: { type: "block", rows: blockRows }, next: i };
  };

  /**
   * A parameter block (R107): under a bare `name :` header (or a
   * field's bare header), rows indented deeper are the parameters —
   * one mouth per line: a bare name, a `name : default`, or a
   * bracket row for a reference seat — and the last row, one level
   * shallower, is `? body`. Returns the lambda tree, or undefined
   * when the block is not shaped like this (then it is fields).
   */
  const tryParamBlock = (start: number, parentIndent: number, defs: ReadonlyMap<string, DefEntry>): { tree: Tree; next: number } | undefined => {
    interface RawRow { line: number; indent: number; text: string }
    const rawRows: RawRow[] = [];
    let i = start;
    while (i < src.length) {
      const L = src[i] as SrcLine;
      if (L.skip) { i++; continue; }
      if (L.indent <= parentIndent) break;
      rawRows.push({ line: L.line, indent: L.indent, text: L.text });
      i++;
    }
    if (rawRows.length === 0) return undefined;
    const last = rawRows[rawRows.length - 1] as RawRow;
    if (!last.text.startsWith("?")) return undefined;
    const paramRaw = rawRows.slice(0, -1);
    if (paramRaw.some((r) => r.indent <= last.indent)) return undefined;
    if (new Set(paramRaw.map((r) => r.indent)).size > 1) return undefined;

    // Structure first: names and bracket seats, so defaults and
    // the body can refer to every parameter.
    interface RowDraft { row: ParamRow; defaultText?: string; line: number }
    const drafts: RowDraft[] = [];
    const names: string[] = [];
    for (const r of paramRaw) {
      if (r.text.startsWith("[")) {
        // A bracket seat row binds names (see paramsOf).
        const tree = parseLineExpression(r.text, r.line, new Map());
        if (tree.type !== "bracket") {
          throw new SignSyntaxError(r.line, "a parameter row is a name, a `name : default`, or a bracket of names (R107)");
        }
        const elems = patternElems(tree.inner, r.line);
        drafts.push({ row: { type: "bracket", elems }, line: r.line });
        names.push(...patternNames(elems));
        continue;
      }
      const split = splitBranch(r.text);
      const nameText = (split === undefined ? r.text : split.cond).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(nameText)) {
        throw new SignSyntaxError(r.line, "a parameter row is a name, a `name : default`, or a bracket of names (R107)");
      }
      drafts.push({
        row: { type: "name", name: nameText },
        ...(split !== undefined ? { defaultText: split.value } : {}),
        line: r.line,
      });
      names.push(nameText);
    }
    const paramDefs = new Map(defs);
    for (const n of names) paramDefs.set(n, { tree: { type: "unit" }, kind: "A" });
    const rows: ParamRow[] = drafts.map((d) => {
      if (d.row.type !== "name" || d.defaultText === undefined) return d.row;
      if (d.defaultText === "") throw new SignSyntaxError(d.line, "a default value is missing after `:` (R107)");
      const defTree = resolveBracket(parseLineExpression(d.defaultText, d.line, paramDefs), d.line);
      return { type: "name", name: d.row.name, default: defTree } as ParamRow;
    });
    const bodyText = last.text.slice(1).trim();
    if (bodyText === "") {
      throw new SignSyntaxError(last.line, "the `?` row of a parameter block carries its body on the same row in this subset (R107)");
    }
    const body = resolveBracket(parseLineExpression(bodyText, last.line, paramDefs), last.line);
    const tree: Tree = { type: "lambda", params: names, rows, body };
    return { tree, next: i };
  };

  /**
   * Parse an indented block of fields under a bare `name :` header
   * (§2): every row is `field : value`, fields read each other in
   * any order and shadow outer names (R133), a field's value can be
   * a nested fields block or a `params ?` block-bodied function.
   */
  const parseFieldsBlock = (start: number, parentIndent: number, outerDefs: ReadonlyMap<string, DefEntry>): { fields: StructField[]; next: number } => {
    // Collect the raw rows first: a row at the block's indent starts
    // a field, deeper lines belong to that field's block value.
    interface RawField { name: string; line: number; valueText: string; blockStart: number }
    const raw: RawField[] = [];
    let blockIndent = -1;
    let i = start;
    while (i < src.length) {
      const L = src[i] as SrcLine;
      if (L.skip) { i++; continue; }
      if (L.indent <= parentIndent) break;
      if (blockIndent === -1) blockIndent = L.indent;
      if (L.indent < blockIndent) break;
      if (L.indent > blockIndent) { i++; continue; }
      const split = splitBranch(L.text);
      if (split === undefined) {
        throw new SignSyntaxError(L.line, "rows under a bare `name :` are fields: `field : value` (§2)");
      }
      const fieldName = split.cond.trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(fieldName)) {
        throw new SignSyntaxError(L.line, "a field's left must be a name (§2, R144)");
      }
      raw.push({ name: fieldName, line: L.line, valueText: split.value, blockStart: i + 1 });
      i++;
    }
    if (raw.length === 0) {
      throw new SignSyntaxError(src[start]?.line ?? 1, "an indented block of fields was expected here");
    }
    const parseValues = (defs: ReadonlyMap<string, DefEntry>): Tree[] =>
      raw.map((rf) => {
        if (rf.valueText === "") {
          // A field's block can be a parameter block (R134 allows
          // a function with defaults at a field) or nested fields.
          const pb = tryParamBlock(rf.blockStart, blockIndent, defs);
          if (pb !== undefined) return pb.tree;
          const nested = parseFieldsBlock(rf.blockStart, blockIndent, defs);
          return { type: "struct", fields: nested.fields } as Tree;
        }
        if (/\?\s*$/u.test(rf.valueText)) {
          const { params, pattern, seats } = paramsOf(rf.valueText.slice(0, rf.valueText.lastIndexOf("?")), rf.line, defs);
          const nested = parseBlock(rf.blockStart, blockIndent, defs);
          return { type: "lambda", params, body: nested.body, ...(pattern !== undefined ? { pattern } : {}), ...(seats !== undefined ? { seats } : {}) } as Tree;
        }
        return resolveBracket(parseLineExpression(rf.valueText, rf.line, defs), rf.line);
      });
    // Field kinds come from their right-hand sides (R133), so the
    // values are read twice: once to learn the kinds, once with
    // them, which makes the reading order-independent.
    const fieldDefs = new Map(outerDefs);
    for (const rf of raw) fieldDefs.set(rf.name, { tree: { type: "unit" }, kind: "A" });
    const first = parseValues(fieldDefs);
    first.forEach((value, idx) => {
      fieldDefs.set((raw[idx] as RawField).name, { tree: value, kind: kindOf(value, fieldDefs) });
    });
    const second = parseValues(fieldDefs);
    return { fields: raw.map((rf, idx) => ({ name: rf.name, value: second[idx] as Tree })), next: i };
  };

  // P2: the file's definitions are collected before any of
  // them is read, so a body can refer to a name defined
  // below it (mutual recursion reads as it is written).
  // The kinds here are first guesses from the spelling —
  // a `?` at the top of the right-hand side, or a parameter
  // block's shallower `?` row — and each definition's own
  // reading below replaces its guess with the learned kind.
  {
    const guess = new Map<string, Kind>();
    const alias = new Map<string, string>();
    const topQuestion = (text: string, bracketed: boolean): boolean => {
      let depth = 0;
      let inString = false;
      for (let k = 0; k < text.length; k++) {
        const ch = text[k] as string;
        if (inString) {
          if (ch === "`") inString = false;
          continue;
        }
        if (ch === "`") { inString = true; continue; }
        if (ch === "\\") { k++; continue; }
        if (ch === "[" || ch === "{" || ch === "(") depth++;
        else if (ch === "]" || ch === "}" || ch === ")") depth--;
        else if (ch === "?" && (depth === 0 || (bracketed && depth === 1))) return true;
      }
      return false;
    };
    for (let j = 0; j < src.length; j++) {
      const L = src[j] as SrcLine;
      if (L.skip || L.indent !== 0) continue;
      const m = /^#{0,3}([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/u.exec(L.text);
      if (m === null || (m[2] as string).startsWith(":")) continue;
      const name = m[1] as string;
      localNames.add(name);
      const rhs = (m[2] as string).trim();
      if (rhs === "") {
        // A bare header: a parameter block (L) shows a `?`
        // row shallower than its first row; a block of
        // fields (A) does not.
        let firstIndent = -1;
        let isFn = false;
        for (let k = j + 1; k < src.length; k++) {
          const B = src[k] as SrcLine;
          if (B.skip) continue;
          if (B.indent === 0) break;
          if (firstIndent === -1) firstIndent = B.indent;
          if (B.indent < firstIndent && B.text.trimStart().startsWith("?")) {
            isFn = true;
            break;
          }
        }
        guess.set(name, isFn ? "L" : "A");
      } else if (topQuestion(rhs, rhs.startsWith("[") || rhs.startsWith("(") || rhs.startsWith("{"))) {
        guess.set(name, "L");
      } else if (/^[A-Za-z_][A-Za-z0-9_]*$/u.test(rhs)) {
        alias.set(name, rhs);
        guess.set(name, "A");
      } else {
        guess.set(name, "A");
      }
    }
    // A name-only right-hand side takes its target's kind.
    for (let round = 0; round <= alias.size; round++) {
      let changed = false;
      for (const [name, target] of alias) {
        const g = guess.get(target);
        if (g !== undefined && guess.get(name) !== g) {
          guess.set(name, g);
          changed = true;
        }
      }
      if (!changed) break;
    }
    for (const [name, kind] of guess) {
      definitions.set(name, { tree: { type: "unit" }, kind });
    }
    // A type header (the .st file, read in as a header)
    // attaches each name's type before anything is read: a
    // function name carries its mouths with it, so a call
    // folds the same wherever it stands — inside its own
    // definition, or above the definition's line. A name
    // the source does not define is an input; the header is
    // where its type lives.
    if (header !== undefined) {
      for (const [name, sig] of header) {
        definitions.set(name, {
          tree: { type: "unit" },
          kind: sig.fn ? "L" : "A",
          ...(sig.arity !== undefined ? { arity: sig.arity } : {}),
        });
      }
    }
  }

  /** The header arity a placeholder registration must
   *  keep: while a definition is being read, its own name
   *  still carries the type the header attached. A real
   *  tree, once read, speaks for itself and drops it. */
  const keptArity = (name: string): { arity?: number } => {
    const a = definitions.get(name)?.arity;
    return a === undefined ? {} : { arity: a };
  };

  type DefineRow = Extract<ReadRow, { type: "define" }>;

  /** Read a package the host hands in by name, once
   *  per program; undefined when it does not. A package
   *  that (transitively) names itself is left
   *  unresolved rather than read forever. */
  const pkgCache = new Map<string, { pkg: ReadResult | undefined; pending: boolean }>();
  const readPackage = (pkgName: string): { pkg: ReadResult | undefined; pending: boolean } => {
    if (!pkgCache.has(pkgName)) {
      const handed = options?.imports?.get(pkgName);
      const pkgSource = typeof handed === "string" ? handed : handed?.arrived;
      const resolving = options?.resolving ?? new Set<string>();
      pkgCache.set(pkgName, {
        pkg: pkgSource !== undefined && !resolving.has(pkgName)
          ? readProgram(pkgSource, header, { imports: options?.imports as ImportSources, resolving: new Set([...resolving, pkgName]) })
          : undefined,
        // Handed in but not arrived: async library loading,
        // named apart from a package nobody handed in.
        pending: handed !== undefined && pkgSource === undefined,
      });
    }
    return pkgCache.get(pkgName) as { pkg: ReadResult | undefined; pending: boolean };
  };

  /** Spread a package's face here (the `@~` import):
   *  its marked definitions, in its own order, plus
   *  the private names their trees refer to,
   *  transitively — the helpers an exported definition
   *  cannot stand without. The file's own names
   *  always win; the first import to bring a name
   *  wins among imports. */
  const spreadImport = (pkgName: string, line: number): void => {
    const { pkg, pending } = readPackage(pkgName);
    imports.push({
      name: pkgName,
      resolved: pkg !== undefined,
      ...(pending ? { note: "not yet: package source has not arrived (async IO); spread after delivery" } : {}),
    });
    if (pkg === undefined) return;
    const pkgDefs = new Map<string, DefineRow>();
    for (const r of pkg.rows) {
      if (r.type === "define" && !pkgDefs.has(r.name)) pkgDefs.set(r.name, r);
    }
    const queued = new Set<string>();
    const queue: DefineRow[] = [];
    for (const r of pkg.rows) {
      if (r.type === "define" && r.exportLevel !== undefined && !queued.has(r.name)) {
        queued.add(r.name);
        queue.push(r);
      }
    }
    while (queue.length > 0) {
      const def = queue.shift() as DefineRow;
      const refs = new Set<string>();
      collectNames(def.tree, refs);
      for (const ref of refs) {
        const helper = pkgDefs.get(ref);
        if (helper !== undefined && !queued.has(ref)) {
          queued.add(ref);
          queue.push(helper);
        }
      }
    }
    // The spread set is the marked face plus its
    // reference closure, but the rows land in the
    // package's own order — the order the definitions
    // were written in — not in closure-discovery
    // order, so a spread program reads the way the
    // package file reads.
    const spread: DefineRow[] = [];
    const emitted = new Set<string>();
    for (const r of pkg.rows) {
      if (r.type === "define" && queued.has(r.name) && !emitted.has(r.name)) {
        emitted.add(r.name);
        spread.push(r);
      }
    }
    for (const def of spread) {
      if (localNames.has(def.name) || spreadNames.has(def.name)) continue;
      spreadNames.add(def.name);
      definitions.set(def.name, {
        tree: def.tree,
        kind: def.kind,
        ...(def.exportLevel !== undefined ? { exportLevel: def.exportLevel } : {}),
      });
      rows.push({
        type: "define", line, text: def.text, name: def.name, tree: def.tree, kind: def.kind,
        ...(def.exportLevel !== undefined ? { exportLevel: def.exportLevel } : {}),
        importedFrom: pkgName,
      });
    }
  };

  /** Package names already recorded as referred to
   *  by a package reference (`Name@`) in this program:
   *  the stop below is recorded once per package, as
   *  the materialization it replaces was built once. */
  const pkgRefsRecorded = new Set<string>();

  /** Stop package references in a read tree. For
   *  now a package may be used only by the `@~`
   *  spread: a name — or a string — with postfix `@`,
   *  held as one value or named by a get written
   *  against it (the pull), is not permitted. The
   *  reason is the spread's own: what a spread brings
   *  in can still be discarded when nothing stands on
   *  it, while a held package's whole marked face
   *  would have to be materialized. So nothing is
   *  brought in and no structure is built: the
   *  reference stays as it was read — the marked form
   *  no stage can stand on — and the stop is recorded
   *  in the imports, once per package, the way an
   *  unresolved import is recorded. */
  const rewritePkgRefs = (tree: Tree | BlockBody, line: number): Tree | BlockBody => {
    if (tree.type === "block") {
      return {
        type: "block",
        rows: tree.rows.map((row) =>
          row.type === "row"
            ? { ...row, tree: rewritePkgRefs(row.tree, line) as Tree }
            : { ...row, cond: rewritePkgRefs(row.cond, line) as Tree, value: rewritePkgRefs(row.value, line) as Tree | BlockBody },
        ),
      };
    }
    if (tree.type === "marked" && tree.marks.length === 1 && tree.marks[0] === "_@") {
      const core = tree.core;
      const pkgName = core.type === "name" ? core.text : core.type === "literal" ? core.text.replace(/^`|`$/gu, "") : undefined;
      if (pkgName !== undefined && !pkgRefsRecorded.has(pkgName)) {
        pkgRefsRecorded.add(pkgName);
        imports.push({ name: pkgName, resolved: false, note: "not permitted: a package is used by the @~ spread only, for now" });
      }
      return tree;
    }
    switch (tree.type) {
      case "name":
      case "literal":
      case "unit":
      case "void":
        return tree;
      case "bracket":
        return { type: "bracket", inner: rewritePkgRefs(tree.inner, line) as Tree };
      case "marked":
        return { type: "marked", marks: tree.marks, core: rewritePkgRefs(tree.core, line) as Tree };
      case "infix": {
        const left = rewritePkgRefs(tree.left, line) as Tree;
        const right = rewritePkgRefs(tree.right, line) as Tree;
        // A get written against a package reference
        // (the pull) names nothing here: the reference
        // on the right was stopped above, so the get
        // stays a get — against a form that answers
        // nothing — exactly as an unresolved package
        // reference behaved before.
        return { ...tree, left, right };
      }
      case "product":
      case "construct":
        return { ...tree, items: tree.items.map((t) => rewritePkgRefs(t, line) as Tree) };
      case "compose":
        return { ...tree, stages: tree.stages.map((t) => rewritePkgRefs(t, line) as Tree) };
      case "apply":
        return { ...tree, fn: rewritePkgRefs(tree.fn, line) as Tree, arg: rewritePkgRefs(tree.arg, line) as Tree };
      case "pointfree":
        return { ...tree, args: tree.args.map((t) => rewritePkgRefs(t, line) as Tree) };
      case "struct":
        return {
          ...tree,
          fields: tree.fields.map((f) => ({ name: f.name, value: rewritePkgRefs(f.value, line) as Tree })),
          ...(tree.spread !== undefined ? { spread: rewritePkgRefs(tree.spread, line) as Tree } : {}),
        };
      case "lambda":
        return {
          ...tree,
          ...(tree.rows !== undefined
            ? {
                rows: tree.rows.map((row) =>
                  row.type === "name" && row.default !== undefined
                    ? { ...row, default: rewritePkgRefs(row.default, line) as Tree }
                    : row,
                ),
              }
            : {}),
          body: rewritePkgRefs(tree.body, line) as Tree | BlockBody,
        };
    }
  };


  /** Names this file has already defined once, in the
   *  main walk below. The first definition of a name
   *  wins, on every stage: a repeated definition's row
   *  still lands in `rows` (the stages collect from the
   *  rows, first-wins), but the entry this read keeps
   *  for the name — the one later lines are read
   *  against, and the one `definitions` hands back —
   *  stays the first definition's. `settleDefine`
   *  restores it once a repeated row has been read;
   *  the repeated row's own right-hand side is read
   *  with its own placeholder registrations first,
   *  like any definition's. */
  const definedHere = new Set<string>();
  const settleDefine = (name: string, prior: DefEntry | undefined): void => {
    if (prior !== undefined) definitions.set(name, prior);
    else definedHere.add(name);
  };

  // The operators load declaration (`operators.sn`@~):
  // the table is auto-loaded normally, but a definition
  // of an operator's arrow name written BEFORE the
  // declaration is authoritative (2026-12-12 overload
  // design, aligning with overload-before-stdlib-import).
  // A partial `operators:` structure before it likewise
  // replaces tier/assoc rows from the declaration on;
  // what stands before it keeps the ordinary reading.
  let operatorsLoadLine = -1;
  let i = 0;
  while (i < src.length) {
    const L = src[i] as SrcLine;
    if (L.skip) { i++; continue; }
    if (L.indent !== 0) {
      throw new SignSyntaxError(L.line, "an indented line without a header (a block sits right of `:` or `?`)",
        { column: L.indent, endColumn: L.indent + L.text.length });
    }
    const text = L.text;
    const line = L.line;

    // An import directive: a package named with
    // postfix `@~` — read it (@) and spread its
    // exported bindings here (~). The name is written
    // as it is, never a path: an identifier for a
    // package of the same folder (or one the package
    // manager provides), or a string when the file's
    // name itself is written. The host hands sources
    // in by name. An unresolved name is recorded and
    // spreads nothing.
    const importMatch = /^`([^`]+)`@~$/u.exec(text) ?? /^([A-Za-z_][A-Za-z0-9_]*)@~$/u.exec(text);
    if (importMatch !== null) {
      if ((importMatch[1] === "operators.sn" || importMatch[1] === "operators") && operatorsLoadLine === -1) {
        operatorsLoadLine = line;
        const partial = rows.find(
          (r) => r.type === "define" && r.name === "operators" && r.line < line,
        );
        if (partial !== undefined && partial.type === "define") {
          activeOperators = replacedOperators(partial.tree, partial.line);
        }
      }
      spreadImport(importMatch[1] as string, line);
      i++;
      continue;
    }

    // A definition: a name, then `:` at the top level (tier 2).
    // A leading run of `#` is the export mark (package
    // management's prefix `#`): it is stripped for the
    // name's identity and kept as the entry's level.
    const defineMatch = /^(#{1,3})?([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/u.exec(text);
    if (defineMatch !== null && !(defineMatch[3] as string).startsWith(":")) {
      const name = defineMatch[2] as string;
      // The first definition's entry, when this file
      // already defined the name: settleDefine puts it
      // back once this repeated row has been read.
      const priorEntry = definedHere.has(name) ? definitions.get(name) : undefined;
      const lvl = defineMatch[1] !== undefined ? { exportLevel: (defineMatch[1] as string).length } : {};
      const rhs = (defineMatch[3] as string).trim();
      if (rhs === "") {
        // A bare `name :` header holds either a parameter block
        // (a function with defaults, R107) or a block of fields
        // (a structure, §2). The trailing shallower `?` row is
        // what tells them apart.
        definitions.set(name, { tree: { type: "unit" }, kind: "L", ...keptArity(name) });
        const pb = tryParamBlock(i + 1, 0, definitions);
        if (pb !== undefined) {
          const pbTree = rewritePkgRefs(pb.tree, line) as Tree;
          definitions.set(name, { tree: pbTree, kind: "L", ...lvl });
          rows.push({ type: "define", line, text, name, tree: pbTree, kind: "L", ...lvl });
          settleDefine(name, priorEntry);
          i = pb.next;
          continue;
        }
        definitions.set(name, { tree: { type: "unit" }, kind: "A", ...keptArity(name) });
        const nested = parseFieldsBlock(i + 1, 0, definitions);
        const tree = rewritePkgRefs({ type: "struct", fields: nested.fields } as Tree, line) as Tree;
        definitions.set(name, { tree, kind: "A", ...lvl });
        rows.push({ type: "define", line, text, name, tree, kind: "A", ...lvl });
        settleDefine(name, priorEntry);
        i = nested.next;
        continue;
      }
      if (/\?\s*$/u.test(rhs)) {
        // A block-bodied definition: `name : params ?`, with the
        // body in the indented block below.
        const { params, pattern, seats } = paramsOf(rhs.slice(0, rhs.lastIndexOf("?")), line, definitions);
        const spread = { ...(pattern !== undefined ? { pattern } : {}), ...(seats !== undefined ? { seats } : {}) };
        definitions.set(name, { tree: { type: "lambda", params, body: { type: "unit" }, ...spread }, kind: "L" });
        const nested = parseBlock(i + 1, 0);
        const tree = rewritePkgRefs({ type: "lambda", params, body: nested.body, ...spread } as Tree, line) as Tree;
        definitions.set(name, { tree, kind: "L", ...lvl });
        rows.push({ type: "define", line, text, name, tree, kind: "L", ...lvl });
        settleDefine(name, priorEntry);
        i = nested.next;
        continue;
      }
      // Pre-register so the right-hand side can refer to its own name
      // (recursion) with kind L while it is being read; a header
      // arity rides along, so the self-call folds by its type.
      definitions.set(name, { tree: { type: "unit" }, kind: "L", ...keptArity(name) });
      const tree = rewritePkgRefs(resolveBracket(parseLineExpression(rhs, line, definitions), line), line) as Tree;
      const kind = kindOf(tree, definitions);
      definitions.set(name, { tree, kind, ...lvl });
      rows.push({ type: "define", line, text, name, tree, kind, ...lvl });
      settleDefine(name, priorEntry);
      i++;
      continue;
    }

    const tree = rewritePkgRefs(resolveBracket(parseLineExpression(text, line, definitions), line), line) as Tree;
    const kind = kindOf(tree, definitions);
    lines.push({ line, text, tree, kind });
    rows.push({ type: "line", line, text, tree, kind });
    i++;
  }

  const resolvePlace = (name: string): Tree | undefined => definitions.get(name)?.tree;
  for (const row of rows) checkWritePlaces(row.tree, row.line, resolvePlace);

  // The dynamic-index reading: mouth scope decides
  // what a name in key position means (see
  // rewriteDynKeys). Applied once, at the door, so
  // every stage sees the same marked keys.
  const rewritten = new WeakMap<Tree, Tree>();
  const dyn = (tree: Tree, line: number): Tree => {
    const hit = rewritten.get(tree);
    if (hit !== undefined) return hit;
    const out = rewriteDynKeys(tree, line, new Map()) as Tree;
    rewritten.set(tree, out);
    return out;
  };
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] as ReadRow;
    rows[r] = { ...row, tree: dyn(row.tree, row.line) };
  }
  for (let l = 0; l < lines.length; l++) {
    const row = lines[l] as ReadLine;
    lines[l] = { ...row, tree: dyn(row.tree, row.line) };
  }
  for (const [name, entry] of definitions) {
    definitions.set(name, { ...entry, tree: dyn(entry.tree, 0) });
  }

  // Operator overload, first slice: arrow names defined
  // before the load declaration replace the operator's
  // arrow for everything written after it. An infix use
  // becomes a call of the named function; a point-free
  // form becomes a lambda calling it, so [+ 2] and the
  // name `add` are one arrow. Rows before the
  // declaration keep the ordinary reading — that is the
  // grab-the-ordinary-arrow-first pattern: define
  // `plus` with ordinary `+`, then `add` in terms of
  // `plus`, then declare the load. Without a declaration
  // the table is auto-loaded and no overload stands.
  // Core and presence-shaped operators (define, lambda,
  // output, product, get, range family, & | ;) are not
  // overloadable in this slice: their reading is the
  // structure itself, not a two-argument arrow.
  if (operatorsLoadLine !== -1) {
    const overloadable = new Map(
      OPERATOR_TABLE.filter((r) => !r.range && ![":", "?", "#", ",", "'", "@", "&", "|", ";"].includes(r.spelling))
        .map((r) => [r.arrow, r.spelling] as const),
    );
    const overrides = new Map<string, string>();
    for (const row of rows) {
      if (row.type === "define" && row.line < operatorsLoadLine && overloadable.has(row.name) && !overrides.has(row.name)) {
        overrides.set(overloadable.get(row.name) as string, row.name);
      }
    }
    if (overrides.size > 0) {
      let fresh = 0;
      const call = (arrow: string, a: Tree, b: Tree): Tree => ({
        type: "apply",
        fn: { type: "apply", fn: { type: "name", text: arrow }, arg: a },
        arg: b,
      });
      const rewrite = (tree: Tree): Tree => {
        switch (tree.type) {
          case "infix": {
            const arrow = overrides.get(tree.op);
            const left = rewrite(tree.left);
            const right = rewrite(tree.right);
            return arrow === undefined ? { ...tree, left, right } : call(arrow, left, right);
          }
          case "pointfree": {
            const arrow = overrides.get(tree.op);
            if (arrow === undefined) return { ...tree, args: tree.args.map(rewrite) };
            if (tree.args.length === 0) return { type: "name", text: arrow };
            const fixed = rewrite(tree.args[0] as Tree);
            const param = `$op${fresh++}`;
            const body = tree.missing === "left"
              ? call(arrow, { type: "name", text: param }, fixed)
              : call(arrow, fixed, { type: "name", text: param });
            return { type: "lambda", params: [param], body };
          }
          case "struct":
            return { ...tree, fields: tree.fields.map((f) => ({ ...f, value: rewrite(f.value) })) };
          case "bracket":
            return { ...tree, inner: rewrite(tree.inner) };
          case "lambda":
            return {
              ...tree,
              body: tree.body.type === "block"
                ? { ...tree.body, rows: tree.body.rows.map((r) => r.type === "row"
                    ? { ...r, tree: rewrite(r.tree) }
                    : { ...r, cond: rewrite(r.cond), value: r.value.type === "block"
                        ? { ...r.value, rows: r.value.rows.map((br) => br.type === "row" ? { ...br, tree: rewrite(br.tree) } : br) }
                        : rewrite(r.value) }) }
                : rewrite(tree.body),
            };
          case "product":
            return { ...tree, items: tree.items.map(rewrite) };
          case "construct":
            return { ...tree, items: tree.items.map(rewrite) };
          case "compose":
            return { ...tree, stages: tree.stages.map(rewrite) };
          case "apply":
            return { ...tree, fn: rewrite(tree.fn), arg: rewrite(tree.arg) };
          case "marked":
            // A mapping point-free keeps its ordinary
            // reading in this slice (the map mark's
            // machinery is point-free-shaped).
            return tree.marks.includes(",map") ? tree : { ...tree, core: rewrite(tree.core) };
          default:
            return tree;
        }
      };
      const defineLine = new Map<string, number>();
      for (const row of rows) {
        if (row.type === "define" && !defineLine.has(row.name)) defineLine.set(row.name, row.line);
        if (row.line > operatorsLoadLine) {
          const at = rows.indexOf(row);
          const tree = rewrite(row.tree);
          rows[at] = { ...row, tree, kind: kindOf(tree, definitions) };
        }
      }
      for (let l = 0; l < lines.length; l++) {
        const row = lines[l] as ReadLine;
        if (row.line > operatorsLoadLine) {
          const tree = rewrite(row.tree);
          lines[l] = { ...row, tree, kind: kindOf(tree, definitions) };
        }
      }
      for (const [name, entry] of definitions) {
        if ((defineLine.get(name) ?? -1) > operatorsLoadLine) {
          const tree = rewrite(entry.tree);
          definitions.set(name, { ...entry, tree, kind: kindOf(tree, definitions) });
        }
      }
    }
  }

  return { definitions, lines, rows, imports };
}
