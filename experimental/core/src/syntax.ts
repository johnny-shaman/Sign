/**
 * A reader for Sign's own surface syntax — a subset of alpha1's reading
 * stage (読む段), following:
 *   - alpha1/javascript/sign.pegjs       (grammar)
 *   - alpha1/javascript/operator_table.js (operator tiers)
 *   - alpha1/docs/coproduct_spec.md       (how the coproduct resolves)
 *
 * What this reader does, in the spec's own terms:
 *   - A space is not whitespace. It is the coproduct operator itself
 *     (tier 11), so a line is first a flat list of terms.
 *   - A term is built by tight attachment (R2): prefix marks, a core
 *     (atom or bracket), postfix marks. The same symbol is a different
 *     operator depending on whether it touches its core.
 *   - Brackets `[…] {…} (…) ` are one kind of term (the grammar gives
 *     them a single mark, BRACKET_); the kind of bracket is not read.
 *   - Infix operators are folded by their tier in the operator table
 *     (lower tier binds looser): `:` define (2), `?` lambda (3),
 *     `;` xor (5), `|` or (6), `&` and (7), `==`/`!==` (8),
 *     `,` product (9, right), coproduct (11), `~` range (12),
 *     comparisons (13), `+ -` (14), `* / %` (15), `^` (16, right),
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
 *   - A line whose head is a backquote string is a comment unless the
 *     closing backquote is followed by a postfix mark or a space
 *     (string_and_comment look-ahead rule, as in the grammar).
 *
 * The output is the resolved tree, printed in the spec's notation:
 * (construct …), (compose …), (apply …), (product …).
 *
 * Deliberately outside this subset (the full spec decides them in the
 * value stage or in rules this reader does not implement yet):
 * evaluation of the tree, holes (`_` inside an open mouth, R16/R34/R46),
 * `$`/`@` address semantics beyond leaf kinds, indented blocks as
 * procedure bodies, `|…|`/`||…||` enclosures, and the notices (知らせ).
 * Lines using them are either read in the simple way documented above
 * or refused with a line number.
 */

export class SignSyntaxError extends Error {
  override readonly name = "SignSyntaxError";
  readonly line: number;
  constructor(line: number, message: string) {
    super(`line ${line}: ${message}`);
    this.line = line;
  }
}

/** A: a value. L: a function. (The reader's two leaf kinds, §2.) */
export type Kind = "A" | "L";

export type Tree =
  | { readonly type: "literal"; readonly text: string }
  | { readonly type: "name"; readonly text: string }
  | { readonly type: "unit" }
  | { readonly type: "void" }
  | { readonly type: "bracket"; readonly inner: Tree }
  | { readonly type: "lambda"; readonly params: readonly string[]; readonly body: Tree }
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
  | { readonly type: "define"; readonly line: number; readonly text: string; readonly name: string; readonly tree: Tree; readonly kind: Kind }
  | { readonly type: "line"; readonly line: number; readonly text: string; readonly tree: Tree; readonly kind: Kind };

export interface ReadResult {
  readonly definitions: ReadonlyMap<string, { readonly tree: Tree; readonly kind: Kind }>;
  readonly lines: readonly ReadLine[];
  readonly rows: readonly ReadRow[];
}

/** Print a tree in the spec's §1.3 notation. */
export function printTree(tree: Tree): string {
  switch (tree.type) {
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
      return `(? [${tree.params.join(" ")}] ${printTree(tree.body)})`;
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
      if (tree.marks.length === 1 && tree.marks[0] === ",map") {
        const printed = printTree(tree.core);
        return printed.endsWith("]") ? `${printed.slice(0, -1)},]` : `${printed},`;
      }
      return `${tree.marks.join("")}${printTree(tree.core)}`;
    }
  }
}

// ---------------------------------------------------------------------------
// Lexing: split a line into space-separated chunks (the coproduct's terms
// before tight attachment is resolved), keeping brackets and strings whole.
// ---------------------------------------------------------------------------

function splitChunks(text: string, line: number): string[] {
  const chunks: string[] = [];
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
    if (ch === "[" || ch === "{" || ch === "(") depth += 1;
    if (ch === "]" || ch === "}" || ch === ")") depth -= 1;
    if (depth < 0) throw new SignSyntaxError(line, "unbalanced closing bracket");
    if (ch === " " && depth === 0) {
      if (current !== "") chunks.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (inString) throw new SignSyntaxError(line, "unterminated string");
  if (depth !== 0) throw new SignSyntaxError(line, "unbalanced opening bracket");
  if (current !== "") chunks.push(current);
  return chunks;
}

// ---------------------------------------------------------------------------
// Chunks -> flat items. A chunk may hold tight infix operators (the real
// lexer separates them in preprocessing), tight prefix/postfix marks, one
// bracket, or one atom.
// ---------------------------------------------------------------------------

type Item =
  | { readonly role: "term"; readonly tree: Tree }
  | { readonly role: "op"; readonly op: string };

const INFIX_BY_TIER: readonly (readonly string[])[] = [
  [":"], // 2 define
  ["?"], // 3 lambda
  [";"], // 5 xor
  ["|"], // 6 or
  ["&"], // 7 and
  ["==", "!=="], // 8 equal / xnot_equal
  [","], // 9 product
  ["~"], // 12 range
  ["<", "<=", "=", ">=", ">", "!="], // 13 comparisons
  ["+", "-"], // 14
  ["*", "/", "%"], // 15
  ["^"], // 16
  ["'", "@"], // 18 get
  ["<<", ">>"], // 19
  ["||"], // 20
  [";;"], // 21
  ["&&"], // 22
];
const OP_NAME: Readonly<Record<string, string>> = {
  ":": "define", "?": "lambda", ";": "xor", "|": "or", "&": "and",
  "==": "equal", "!==": "xnot_equal", ",": "product", "~": "range",
  "<": "less", "<=": "less_equal", "=": "assign_equal", ">=": "more_equal",
  ">": "more", "!=": "not_equal", "+": "add", "-": "sub", "*": "mul",
  "/": "div", "%": "mod", "^": "pow", "'": "get_prop", "@": "get_at",
  "<<": "bit_shift_left", ">>": "bit_shift_right", "||": "bit_or",
  ";;": "bit_xor", "&&": "bit_and",
};
const RIGHT_ASSOC = new Set([":", "?", ",", "^", "@"]);
const ALL_INFIX = [...INFIX_BY_TIER.flat()].sort((a, b) => b.length - a.length);
const PREFIX_MARKS = ["###", "##", "#", "!!", "!", "~", "$", "@", "-"];
const POSTFIX_MARKS = ["!", "~", "@"];

function matchInfixAt(chunk: string, at: number): string | undefined {
  for (const op of ALL_INFIX) {
    if (chunk.startsWith(op, at)) return op;
  }
  return undefined;
}

/** Parse the core of a chunk segment: a bracket, or an atom. */
function parseCore(segment: string, line: number, defs: ReadonlyMap<string, { tree: Tree; kind: Kind }>): Tree {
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
    const pointfree = parsePointfree(innerText, line, defs);
    if (pointfree !== undefined) return { type: "bracket", inner: pointfree };
    const inner = parseLineExpression(innerText, line, defs);
    return { type: "bracket", inner };
  }
  if (/^-?[0-9]/u.test(segment) || segment.startsWith("`") || segment.startsWith("\\")) {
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
function parsePointfree(innerText: string, line: number, defs: ReadonlyMap<string, { tree: Tree; kind: Kind }>): Tree | undefined {
  let text = innerText;
  let map = false;
  if (text.endsWith(",")) {
    map = true;
    text = text.slice(0, -1).trim();
  }
  const wrap = (tree: Tree): Tree => (map ? { type: "marked", marks: [",map"], core: tree } : tree);
  if (ALL_INFIX.includes(text)) {
    return wrap({ type: "pointfree", op: text, args: [], missing: "left" });
  }
  const lead = /^(\S+)\s+(.+)$/u.exec(text);
  if (lead !== null && ALL_INFIX.includes(lead[1] as string)) {
    const arg = parseLineExpression((lead[2] as string).trim(), line, defs);
    return wrap({ type: "pointfree", op: lead[1] as string, args: [arg], missing: "left" });
  }
  const trail = /^(.+)\s+(\S+)$/u.exec(text);
  if (trail !== null && ALL_INFIX.includes(trail[2] as string)) {
    const arg = parseLineExpression((trail[1] as string).trim(), line, defs);
    return wrap({ type: "pointfree", op: trail[2] as string, args: [arg], missing: "right" });
  }
  return undefined;
}

/** Parse one chunk into flat items (usually one term; tight infix splits it). */
function chunkToItems(chunk: string, line: number, defs: ReadonlyMap<string, { tree: Tree; kind: Kind }>): Item[] {
  const items: Item[] = [];
  let rest = chunk;

  const pushTerm = (segment: string): void => {
    let seg = segment;
    const marks: string[] = [];
    // Tight prefix marks (R2), closest to the core binds last in the list.
    for (;;) {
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
    if (ch === "[" || ch === "{" || ch === "(") depth += 1;
    if (ch === "]" || ch === "}" || ch === ")") depth -= 1;
    if (depth === 0) {
      const op = matchInfixAt(rest, i);
      // An operator at the chunk's head is infix only when the chunk is
      // the operator alone (`?`, `+`, `,` as their own chunks); a head
      // `-` before digits belongs to the number, a head mark to the term.
      if (op !== undefined && (i > start || rest.slice(start) === op)) {
        // `@` and `~` and `-` tight against a core on one side only are
        // marks, already handled inside pushTerm when the whole chunk is
        // one term. Here both sides exist inside the chunk, so it is infix.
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
  return items;
}

// ---------------------------------------------------------------------------
// Kinds of leaves and trees (§2, subset).
// ---------------------------------------------------------------------------

function kindOf(tree: Tree, defs: ReadonlyMap<string, { tree: Tree; kind: Kind }>): Kind {
  switch (tree.type) {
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
      return tree.marks.includes("$") ? "A" : kindOf(tree.core, defs);
    case "infix":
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
    case "apply":
      return "A";
  }
}

/** Remaining arity for the functions this subset can count; 1 otherwise. */
function arityOf(tree: Tree, defs: ReadonlyMap<string, { tree: Tree; kind: Kind }>): number {
  if (tree.type === "lambda") return tree.params.length;
  if (tree.type === "pointfree") return 1;
  if (tree.type === "unit") return 1;
  if (tree.type === "bracket") return arityOf(tree.inner, defs);
  if (tree.type === "name") {
    const def = defs.get(tree.text);
    return def === undefined ? 1 : arityOf(def.tree, defs);
  }
  return 1;
}

// ---------------------------------------------------------------------------
// Coproduct resolution (§3.1 / §3.3, subset): fold a flat sequence of
// terms left to right over a stack.
// ---------------------------------------------------------------------------

interface ChainStage {
  tree: Tree;
  arityLeft: number;
  arityInitial: number;
}

interface StackEntry {
  /** A finished value, or an open function chain waiting for arguments. */
  readonly tree: Tree;
  readonly kind: Kind;
  readonly chain?: ChainStage[];
}

function newStage(tree: Tree, defs: ReadonlyMap<string, { tree: Tree; kind: Kind }>): ChainStage {
  const arity = arityOf(tree, defs);
  return { tree, arityLeft: arity, arityInitial: arity };
}

function feedChain(chain: ChainStage[], arg: Tree): StackEntry {
  const stages = chain.map((s) => ({ ...s }));
  // An untouched composed function receives the value as a whole:
  // (apply (compose f g) x), the spec's §1.3 shape.
  if (
    stages.length > 1 &&
    stages.every((s) => s.arityLeft === s.arityInitial) &&
    (stages[0] as ChainStage).arityLeft === 1
  ) {
    return {
      tree: { type: "apply", fn: { type: "compose", stages: stages.map((s) => s.tree) }, arg },
      kind: "A",
    };
  }
  let incoming: Tree = arg;
  for (const stage of stages) {
    if (stage.arityLeft === 0) continue;
    stage.tree =
      stage.tree.type === "unit"
        ? incoming // the identity disappears, passing its input on (R74)
        : { type: "apply", fn: stage.tree, arg: incoming };
    stage.arityLeft -= 1;
    if (stage.arityLeft > 0) {
      return { tree: { type: "compose", stages: stages.map((s) => s.tree) }, kind: "L", chain: stages };
    }
    incoming = stage.tree;
  }
  return { tree: incoming, kind: "A" };
}

function foldCoproduct(terms: readonly Tree[], defs: ReadonlyMap<string, { tree: Tree; kind: Kind }>): Tree {
  const stack: StackEntry[] = [];
  for (const term of terms) {
    const kind = kindOf(term, defs);
    const top = stack[stack.length - 1];
    if (kind === "L") {
      if (top !== undefined && top.kind === "L" && top.chain !== undefined) {
        // L L -> compose: the new function becomes the next stage (R40).
        top.chain.push(newStage(term, defs));
        stack[stack.length - 1] = {
          tree: { type: "compose", stages: top.chain.map((s) => s.tree) },
          kind: "L",
          chain: top.chain,
        };
      } else {
        // At the head, or stacked behind a value (A L: no reading, R47).
        stack.push({
          tree: term,
          kind: "L",
          chain: [newStage(term, defs)],
        });
      }
      continue;
    }
    // term is a value.
    if (top !== undefined && top.kind === "L" && top.chain !== undefined) {
      stack[stack.length - 1] = feedChain(top.chain, term);
    } else {
      stack.push({ tree: term, kind: "A" });
    }
  }
  if (stack.length === 0) throw new Error("empty sequence");
  if (stack.length === 1) return (stack[0] as StackEntry).tree;
  return { type: "construct", items: stack.map((e) => e.tree) };
}

// ---------------------------------------------------------------------------
// Expression parsing by operator tier. Items are the flat list; adjacency
// is the coproduct (tier 11), sitting between `,` (9) and `~` (12).
// ---------------------------------------------------------------------------

function parseExpressionItems(items: readonly Item[], line: number, defs: ReadonlyMap<string, { tree: Tree; kind: Kind }>): Tree {
  let pos = 0;
  const peek = (): Item | undefined => items[pos];
  const peekOp = (): string | undefined => {
    const item = items[pos];
    return item !== undefined && item.role === "op" ? item.op : undefined;
  };

  // Levels from loosest to tightest; coproduct is the implicit level.
  const levels: readonly (readonly string[] | "coproduct")[] = [
    ...INFIX_BY_TIER.slice(0, 7), // : ? ; | & == !== ,
    "coproduct",
    ...INFIX_BY_TIER.slice(7), // ~ comparisons + - * / % ^ ' @ << >> || ;; &&
  ];

  const parseLevel = (level: number): Tree => {
    if (level >= levels.length) {
      const item = items[pos];
      if (item === undefined || item.role !== "term") {
        throw new SignSyntaxError(line, "an operator is missing its operand");
      }
      pos += 1;
      return item.tree;
    }
    const ops = levels[level] as readonly string[] | "coproduct";
    if (ops === "coproduct") {
      const terms: Tree[] = [parseLevel(level + 1)];
      while (peek() !== undefined && peek()?.role === "term") {
        terms.push(parseLevel(level + 1));
      }
      return terms.length === 1 ? (terms[0] as Tree) : foldCoproduct(terms, defs);
    }
    let left = parseLevel(level + 1);
    for (;;) {
      const op = peekOp();
      if (op === undefined || !ops.includes(op)) return left;
      pos += 1;
      if (op === "?") {
        const params = collectParams(left, line);
        const body = parseLevel(level); // lambda is right-associative
        left = { type: "lambda", params, body };
        continue;
      }
      if (op === ":") {
        // Definitions are handled at line level; inside an expression a
        // `:` reaching here is read as a plain infix node.
        const right = parseLevel(level);
        left = { type: "infix", op, opName: OP_NAME[op] as string, left, right };
        continue;
      }
      const right = RIGHT_ASSOC.has(op) ? parseLevel(level) : parseLevel(level + 1);
      if (op === ",") {
        const itemsOut: Tree[] = [
          ...(left.type === "product" ? left.items : [left]),
          ...(right.type === "product" ? right.items : [right]),
        ];
        left = { type: "product", items: itemsOut };
      } else {
        left = { type: "infix", op, opName: OP_NAME[op] as string, left, right };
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

/** Parse one line's text (already comment-stripped) into a tree. */
function parseLineExpression(text: string, line: number, defs: ReadonlyMap<string, { tree: Tree; kind: Kind }>): Tree {
  const chunks = splitChunks(text, line);
  if (chunks.length === 0) throw new SignSyntaxError(line, "empty line");
  const items: Item[] = chunks.flatMap((chunk) => chunkToItems(chunk, line, defs));

  // A bracket whose content is a single infix with a missing side is a
  // point-free function (§2). Detected at bracket level in parseBracketKind:
  // here, a whole line cannot be point-free, only brackets can.
  const tree = parseExpressionItems(items, line, defs);
  return tree;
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

export function readProgram(source: string): ReadResult {
  const definitions = new Map<string, { tree: Tree; kind: Kind }>();
  const lines: ReadLine[] = [];
  const rows: ReadRow[] = [];
  const rawLines = source.split(/\r?\n/u);

  rawLines.forEach((raw, index) => {
    const line = index + 1;
    if (raw.trim() === "") return;
    if (isCommentLine(raw)) return;
    const text = raw.trim();

    // A definition: a name, then `:` at the top level (tier 2).
    const defineMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/u.exec(text);
    if (defineMatch !== null && !(defineMatch[2] as string).startsWith(":")) {
      const name = defineMatch[1] as string;
      const rhs = (defineMatch[2] as string).trim();
      if (rhs === "") {
        throw new SignSyntaxError(line, "a definition with an indented block is outside this reader's subset");
      }
      const tree = resolveBracket(parseLineExpression(rhs, line, definitions), line);
      const kind = kindOf(tree, definitions);
      definitions.set(name, { tree, kind });
      rows.push({ type: "define", line, text, name, tree, kind });
      return;
    }

    const tree = resolveBracket(parseLineExpression(text, line, definitions), line);
    const kind = kindOf(tree, definitions);
    lines.push({ line, text, tree, kind });
    rows.push({ type: "line", line, text, tree, kind });
  });

  return { definitions, lines, rows };
}
