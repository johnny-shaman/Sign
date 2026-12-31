/**
 * Sign language server, rebuilt inside core (the old
 * LanguageServer/ folder at the repository root parsed with a
 * separate PEG grammar and offered diagnostics only; it is
 * deleted only once this replacement covers its ground).
 *
 * No dependencies: the JSON-RPC framing and the LSP subset are
 * written here, and every answer comes from core's own reader
 * (syntax.ts) and type derivation (types.ts) — the same
 * reading the compiler uses, so the editor cannot drift from
 * the language. bin/sign-lsp.mjs is the stdio wrapper.
 *
 * Slice: initialize/shutdown/exit, incremental-sync
 * documents (didChange ranges applied in order, UTF-16
 * positions; a full-text change still replaces whole),
 * publishDiagnostics (SignSyntaxError line, column span
 * where the reader knows it exactly, whole line
 * otherwise; unresolved / stopped imports named, never
 * silent), documentSymbol (this file's definitions),
 * completion (definition names incl. spread imports +
 * operator spellings), hover (derived type line).
 * Imports resolve through a host callback (the stdio
 * wrapper reads the folder: same-folder packages,
 * option.ms modules, lib/operators.sn); without a host
 * the open document stands alone and its imports are
 * diagnosed unresolved. Analysis is cached per document
 * version plus resolved import sources (in order) and
 * dropped on close — the long-lived-process cache stays
 * bounded by the open set.
 * Named limits: no definition/references/rename yet;
 * column spans only where the reader proves them;
 * selective pull (`say : say @ io@`) is stopped by the
 * reader itself and diagnosed as such here.
 *
 * Seat warnings (2026-12-25, 心一: エディタでLSPに
 * 載せれば警告出しやすい): the seat-context readings
 * that landed as semantics — adjacent vessels flatten
 * in the coproduct flow but keep their vessel at an
 * element/factor seat, blank2 is a looser coproduct
 * tier whose width formatting must not collapse, and
 * the boundary norm ||x|| (surface length alone; the
 * descriptor is VM-internal) refuses fn/delay-
 * address by name and stands only for a complete
 * range within cap — are surfaced where they are
 * written: a parenthesised construct holding a vessel
 * item warns with quickfixes (flatten / factor /
 * element, the three explicit seats), a blank2 gap
 * hints its tier, hover names the seat context
 * (flow / factor / element / restPositive / grouping /
 * boundary norm), and ||fn|| / ||$addr|| /
 * over-cap ||range|| diagnose by name. Tight
 * parameter brackets (`[x][y] ?`, one reference per
 * bracket, 2026-12-30 ruling) warn as
 * param-bracket-ref-mismatch with a space quickfix.
 * Two structures standing adjacent warn as
 * struct-join-order-seat (2026-12-31): adjacency does
 * not join or concat, the order inside one bracket
 * states the seat (`[this~ foo:5]` overwrite,
 * `[foo:v this~]` new structure).
 * Seat scans are
 * textual per row line (the reader's tree carries no
 * columns); strings are masked, comment lines are not
 * rows and never scanned. Named limit: a seat shape
 * split across lines is not scanned.
 */

import { readProgram, SignSyntaxError, type Tree } from "./syntax.js";
import { deriveTypes, printType } from "./types.js";
import { OPERATOR_TABLE } from "./operators.js";

export interface LspDiagnostic {
  readonly range: { start: { line: number; character: number }; end: { line: number; character: number } };
  /** LSP DiagnosticSeverity: 1 Error, 2 Warning,
   *  3 Information, 4 Hint. */
  readonly severity: 1 | 2 | 3 | 4;
  readonly source: "sign";
  readonly message: string;
  /** Stable seat-warning name, where the diagnostic is
   *  one (quickfixes key on it). */
  readonly code?: string;
}

export type ImportSources = ReadonlyMap<string, string>;

function importDiagnostics(source: string, imports: readonly { name: string; resolved: boolean; note?: string }[]): LspDiagnostic[] {
  const lines = source.split("\n");
  const out: LspDiagnostic[] = [];
  for (const rec of imports) {
    if (rec.resolved) continue;
    // The directive / reference line: first line naming
    // the package with a postfix @. Whole-line range —
    // the reader records no column for imports yet.
    const at = lines.findIndex((l) => l.includes(`${rec.name}@`));
    const line = at >= 0 ? at : 0;
    out.push({
      range: { start: { line, character: 0 }, end: { line, character: lines[line]?.length ?? 0 } },
      severity: 1,
      source: "sign",
      message: rec.note ?? `import not resolved: ${rec.name} (no source handed in by the host)`,
    });
  }
  return out;
}

/** Mask string contents (backquote / quote) with a
 *  filler letter, keeping length and the delimiters, so
 *  seat scans see structure only — never a blank2 gap
 *  or a bracket the string merely mentions. A string
 *  vessel still reads as one item between delimiters. */
function maskStrings(line: string): string {
  const chars = [...line];
  let open: string | null = null;
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    if (open === null) {
      if (c === "`" || c === '"') open = c;
    } else if (c === open) {
      open = null;
    } else {
      chars[i] = "x";
    }
  }
  return chars.join("");
}

/** Split a masked fragment at top-level blanks (depth 0
 *  over [] and ()), keeping each item's span. */
function topItems(text: string): { text: string; start: number; end: number }[] {
  const out: { text: string; start: number; end: number }[] = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i <= text.length; i++) {
    const c = i < text.length ? text[i]! : " ";
    if (c === "[" || c === "(") depth++;
    if (c === "]" || c === ")") depth--;
    if (depth === 0 && (c === " " || c === "\t")) {
      if (start >= 0) out.push({ text: text.slice(start, i), start, end: i });
      start = -1;
    } else if (start < 0) {
      start = i;
    }
  }
  return out;
}

/** Top-level commas / operators make a fragment not a
 *  plain construct row: product, infix and guard shapes
 *  already state their seat. */
function plainRow(inner: string): boolean {
  let depth = 0;
  for (const c of inner) {
    if (c === "[" || c === "(") depth++;
    else if (c === "]" || c === ")") depth--;
    else if (depth === 0 && ",:;|?".includes(c)) return false;
  }
  return !topItems(inner).some((it) => /^[+\-*/%<>=!&^~'@#]+$/.test(it.text) && it.text !== "~");
}

/** A vessel item as written: a bracket holding a row or
 *  a product (`[1 2]`, `[1, 2]`), not a grouping `[5]`
 *  and not a pointfree form (`[+ 2]`, `[+]`). */
function vesselItem(item: string): boolean {
  if (!item.startsWith("[") || !item.endsWith("]")) return false;
  const inner = item.slice(1, -1).trim();
  if (inner === "") return false;
  const items = topItems(inner);
  if (items.length < 2 && !inner.includes(",")) return false;
  return !/^[+\-*/%<>=!&^~'@#]/.test(inner);
}

export interface SeatFix {
  readonly title: string;
  readonly range: LspDiagnostic["range"];
  readonly newText: string;
}

interface SeatHit {
  readonly diagnostic: LspDiagnostic;
  readonly fixes: readonly SeatFix[];
}

/** Parenthesised constructs holding a vessel item:
 *  `([1 2] 3)` keeps `[1 2]` as an element (length 2),
 *  where the bare flow `[1 2] 3` flattens to `1 2 3`.
 *  The parenthesis states no seat, so the reading is
 *  the one most easily misread — warn, and offer the
 *  three explicit seats as quickfixes. */
function elementSeatHits(lineText: string, line: number): SeatHit[] {
  const masked = maskStrings(lineText);
  const out: SeatHit[] = [];
  for (let i = 0; i < masked.length; i++) {
    if (masked[i] !== "(") continue;
    let depth = 0;
    let end = -1;
    for (let j = i; j < masked.length; j++) {
      if (masked[j] === "(" || masked[j] === "[") depth++;
      if (masked[j] === ")" || masked[j] === "]") depth--;
      if (depth === 0) { end = j; break; }
    }
    if (end < 0) break;
    const inner = masked.slice(i + 1, end);
    const items = topItems(inner);
    // A bare name at the head may be a function whose
    // vessel argument stands at a mouth seat, not an
    // element seat (`(cat acc [1, x])` in selfhost) —
    // that shape is not warned (named limit: a value
    // name at the head is indistinguishable here).
    const headIsName = /^[^\s()[\]{}:?,;|]+$/.test(items[0]?.text ?? "")
      && !/^[-+0-9]/.test(items[0]?.text ?? "");
    if (items.length >= 2 && plainRow(inner) && !headIsName && items.some((it) => vesselItem(it.text))) {
      const range = { start: { line, character: i }, end: { line, character: end + 1 } };
      const written = items.map((it) => lineText.slice(i + 1 + it.start, i + 1 + it.end));
      const flat = written.map((w) => (vesselItem(maskStrings(w)) ? w.slice(1, -1).trim() : w)).join(" ");
      out.push({
        diagnostic: {
          range,
          severity: 2,
          source: "sign",
          code: "seat-element-vessel",
          message: "seat: a vessel inside parentheses stands at an element seat and keeps its vessel "
            + "(`([1 2] 3)` has length 2); the bare flow flattens (`[1 2] 3` is `1 2 3`). "
            + "Write the seat explicitly: flatten, factor with `,`, or element with `[[...] ...]`.",
        },
        fixes: [
          { title: `flatten in the flow: ${flat}`, range, newText: flat },
          { title: `factor seat: (${written.join(", ")})`, range, newText: `(${written.join(", ")})` },
          { title: `element seat: [${written.join(" ")}]`, range, newText: `[${written.join(" ")}]` },
        ],
      });
      i = end;
    }
  }
  return out;
}

/** Blank2 gaps between terms: one looser coproduct tier
 *  (blank2 10.1 < comparison 10.5 < blank1 10.9).
 *  Formatting that collapses the width silently changes
 *  the reading, so each gap hints its tier. Indent and
 *  gaps after `:`/`,`/openers are not the tier. */
function blank2Hits(lineText: string, line: number): LspDiagnostic[] {
  const masked = maskStrings(lineText);
  const out: LspDiagnostic[] = [];
  const re = /[^ \t]( {2,})[^ \t]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked)) !== null) {
    const gapStart = m.index + 1;
    const gapEnd = gapStart + m[1]!.length;
    const before = masked[gapStart - 1]!;
    const after = masked[gapEnd]!;
    if (":[({,?|".includes(before) || ",;:?)]}|".includes(after)) continue;
    out.push({
      range: { start: { line, character: gapStart }, end: { line, character: gapEnd } },
      severity: 4,
      source: "sign",
      code: "blank2-tier",
      message: "blank2: two or more spaces are one looser coproduct tier "
        + "(blank2 10.1 < comparison 10.5 < blank1 10.9); collapsing the width changes the reading.",
    });
  }
  return out;
}

/** Tight ||...|| spans on a masked line. The spaced /
 *  tight bit_or (`1 || 2`, `1||2`) is not the norm: the
 *  opening stands at a term head and the inner text has
 *  no blank at either edge. */
function boundarySpans(masked: string): { start: number; end: number; inner: string }[] {
  const out: { start: number; end: number; inner: string }[] = [];
  let i = 0;
  while (i < masked.length - 3) {
    const at = masked.indexOf("||", i);
    if (at < 0) break;
    const before = at === 0 ? " " : masked[at - 1]!;
    const close = masked.indexOf("||", at + 2);
    if (close < 0) break;
    const inner = masked.slice(at + 2, close);
    if (inner !== "" && inner === inner.trim() && " \t([{:,=|&".includes(before)) {
      out.push({ start: at, end: close + 2, inner });
      i = close + 2;
    } else {
      i = at + 2;
    }
  }
  return out;
}

/** ||fn|| / ||$addr|| named refusal and ||range|| cap
 *  note. A place literal (`||0x1000||`) stands as one
 *  present seat and is not refused; the refusal is the
 *  function / delay-address norm, which would
 *  collapse to the absent surface !_ and break result-
 *  register preservation (boundary-fn-addr-path-
 *  divergence, outside Certified). A range norm
 *  stands only complete within cap 100000; past it the
 *  surface is !_ (boundary-range-cap, the cap's nature
 *  still a ruling). */
function boundaryHits(
  lineText: string,
  line: number,
  definitions: ReadonlyMap<string, { readonly kind: string }>,
): LspDiagnostic[] {
  const masked = maskStrings(lineText);
  const out: LspDiagnostic[] = [];
  for (const span of boundarySpans(masked)) {
    const range = { start: { line, character: span.start }, end: { line, character: span.end } };
    const inner = span.inner.trim();
    const name = /^#?([^\s()[\]{}:?,;|]+)$/.exec(inner)?.[1];
    const pointfree = /^\[[+\-*/%<>=!&^~'@#]/.test(inner);
    if (inner.startsWith("$") || pointfree || (name !== undefined && definitions.get(name)?.kind === "L")) {
      out.push({
        range,
        severity: 2,
        source: "sign",
        code: "boundary-fn-addr",
        message: "boundary norm: ||fn|| / ||$addr|| is refused by name "
          + "(boundary-fn-addr-path-divergence; a present function/address must not collapse "
          + "to the absent ||!_||, so it stands outside Certified).",
      });
      continue;
    }
    const rangeLit = /^\[\s*(-?\d+)\s*~\s*(-?\d+)\s*\]$/.exec(inner);
    if (rangeLit) {
      const count = Math.abs(Number(rangeLit[2]) - Number(rangeLit[1])) + 1;
      if (count > 100000) {
        out.push({
          range,
          severity: 2,
          source: "sign",
          code: "boundary-range-cap",
          message: `boundary norm: ||range|| stands only complete within cap 100000 terms; `
            + `this range has ${count}, so the norm is absent (surface !_) `
            + "(boundary-range-cap).",
        });
      }
      continue;
    }
    if (/^\[[^\]]*~[^\]]*\]$/.test(inner)) {
      out.push({
        range,
        severity: 3,
        source: "sign",
        code: "boundary-range-cap",
        message: "boundary norm: ||range|| stands only complete within cap 100000 terms; "
          + "past the cap the norm is absent (surface !_) (boundary-range-cap).",
      });
    }
  }
  return out;
}

/** Tight parameter brackets (param-bracket-ref-
 *  mismatch, 2026-12-30 ruling: one reference per
 *  parameter bracket). The header left of a `?` —
 *  back to the last top-level `:` / `(` / line head —
 *  written tight (`[x][y] ?`, `[x]y ?`, `x[y] ?`) or
 *  tab-separated reads as the spaced seats, each
 *  bracket one reference; it is the shape most easily
 *  misread as one vessel / one name, so it warns with
 *  a space quickfix. The spaced header and tight
 *  adjacency in expression position do not warn.
 *  Named limit: a header split across lines (the
 *  parameter block) is not scanned. An empty/unit
 *  bracket seat (`[] ?`, `[_] [y] ?`) is one
 *  discarded reference and warns as
 *  param-bracket-ref-mismatch-empty-seat. */
function paramBracketHits(lineText: string, line: number): SeatHit[] {
  const masked = maskStrings(lineText);
  const out: SeatHit[] = [];
  for (let q = 0; q < masked.length; q++) {
    if (masked[q] !== "?") continue;
    let start = 0;
    let depth = 0;
    for (let i = q - 1; i >= 0; i--) {
      const c = masked[i]!;
      if (c === "]" || c === ")") depth++;
      else if (c === "[" || c === "(") {
        if (depth === 0) { start = i + 1; break; }
        depth--;
      } else if (c === ":" && depth === 0) { start = i + 1; break; }
    }
    const header = masked.slice(start, q);
    if (!header.includes("[") && !header.includes("\t")) continue;
    const hit = (at: number, len: number, spaced: string): void => {
      const range = {
        start: { line, character: start + at },
        end: { line, character: start + at + len },
      };
      out.push({
        diagnostic: {
          range,
          severity: 2,
          source: "sign",
          code: "param-bracket-ref-mismatch",
          message: "seat: tight parameter brackets read as spaced seats, one reference per bracket "
            + "(`[x][y] ?` is two references, x and y the first element of each; `[x y] ?` is one). "
            + "Write the blank so the bracket count is visible.",
        },
        fixes: [{ title: `space the seats: ${spaced}`, range, newText: spaced }],
      });
    };
    for (let i = 0; i + 1 < header.length; i++) {
      const a = header[i]!;
      const b = header[i + 1]!;
      if ((a === "]" && (b === "[" || /[\p{L}0-9_]/u.test(b))) ||
          (b === "[" && /[\p{L}0-9_]/u.test(a))) {
        hit(i, 2, `${a} ${b}`);
      } else if (a === "\t" && i > 0 && !/[\s:(]/.test(header[i - 1]!) && !/\s/.test(b)) {
        hit(i, 1, " ");
      }
    }
    for (const empty of header.matchAll(/\[\]|\[_\]/g)) {
      const at = empty.index;
      out.push({
        diagnostic: {
          range: {
            start: { line, character: start + at },
            end: { line, character: start + at + empty[0].length },
          },
          severity: 2,
          source: "sign",
          code: "param-bracket-ref-mismatch-empty-seat",
          message: "seat: an empty/unit parameter bracket is one discarded reference "
            + "(the bracket count states the reference count); write a name inside it "
            + "if the reference is meant to bind.",
        },
        fixes: [],
      });
    }
  }
  return out;
}

/** The abolished both-postfix-`~` struct join
 *  (struct-join-both-spread, 2026-12-30 ruling): a
 *  bracket row of two spreads (`[a~ b~]`) no longer
 *  merges structures; it reads as a row of the two
 *  spread values. The order in the bracket states the
 *  join's seat (struct-join-order-seat, 2026-12-31):
 *  `[this~ foo:5]` overwrites the base, `[foo:v this~]`
 *  makes a new structure (written rows win, the spread
 *  fills the unwritten keys, the base unchanged), and
 *  `this~[foo:99]~` rewrites the base binding. */
function structJoinHits(lineText: string, line: number): SeatHit[] {
  const masked = maskStrings(lineText);
  const out: SeatHit[] = [];
  for (const m of masked.matchAll(/\[\s*[\p{L}_][\p{L}0-9_]*~\s+[\p{L}_][\p{L}0-9_]*~\s*\]/gu)) {
    out.push({
      diagnostic: {
        range: {
          start: { line, character: m.index },
          end: { line, character: m.index + m[0].length },
        },
        severity: 2,
        source: "sign",
        code: "struct-join-both-spread",
        message: "seat: a bracket row of two spreads does not merge structures "
          + "(struct-join-both-spread); the order states the seat — write "
          + "`[this~ foo:5]` to overwrite the base, or `[foo:v this~]` to make "
          + "a new structure without rewriting it.",
      },
      fixes: [],
    });
  }
  return out;
}

/** Two structures standing adjacent in a row
 *  (struct-join-order-seat, 2026-12-31): adjacency
 *  neither joins nor concats them — it reads as a row
 *  of the two structures, and the join the writer may
 *  have meant is stated by order inside one bracket,
 *  so the warning guides there instead of letting the
 *  row stand silently. Fires on a construct row whose
 *  neighbouring items are both structures as written
 *  (a struct literal, or a name this file defines as
 *  one); a product (comma) states its factor seat and
 *  does not warn, and application arguments are not a
 *  row. One hit per line; the range is the trimmed
 *  line (the reader's tree carries no columns). */
function structAdjacencyHits(
  source: string,
  read: ReturnType<typeof readProgram>,
): SeatHit[] {
  const lines = source.split("\n");
  const out: SeatHit[] = [];
  const hitLines = new Set<number>();
  const structish = (t: Tree, seen: Set<string>): boolean => {
    switch (t.type) {
      case "struct":
        return true;
      case "bracket":
        return structish(t.inner, seen);
      case "name": {
        if (seen.has(t.text)) return false;
        const def = read.definitions.get(t.text);
        return def !== undefined && structish(def.tree, new Set([...seen, t.text]));
      }
      default:
        return false;
    }
  };
  const hit = (line: number): void => {
    if (hitLines.has(line)) return;
    hitLines.add(line);
    const text = lines[line] ?? "";
    const start = text.length - text.trimStart().length;
    out.push({
      diagnostic: {
        range: {
          start: { line, character: start },
          end: { line, character: Math.max(start, text.trimEnd().length) },
        },
        severity: 2,
        source: "sign",
        code: "struct-join-order-seat",
        message: "seat: two structures standing adjacent do not join or concat "
          + "(struct-join-order-seat); the order states the seat — write "
          + "`[this~ foo:5]` to overwrite the base, or `[foo:v this~]` to make "
          + "a new structure and expand the base into the unwritten keys. "
          + "A row of two structures is written as a product, with a comma.",
      },
      fixes: [],
    });
  };
  const walk = (t: Tree, line: number): void => {
    switch (t.type) {
      case "construct":
        for (let i = 0; i + 1 < t.items.length; i++) {
          if (structish(t.items[i] as Tree, new Set()) &&
              structish(t.items[i + 1] as Tree, new Set())) {
            hit(line);
            break;
          }
        }
        for (const item of t.items) walk(item, line);
        break;
      case "product":
        for (const item of t.items) walk(item, line);
        break;
      case "compose":
        for (const stage of t.stages) walk(stage, line);
        break;
      case "struct":
        for (const f of t.fields) walk(f.value, line);
        if (t.spread !== undefined) walk(t.spread, line);
        break;
      case "bracket":
        walk(t.inner, line);
        break;
      case "marked":
        walk(t.core, line);
        break;
      case "infix":
        walk(t.left, line);
        walk(t.right, line);
        break;
      case "apply":
        walk(t.fn, line);
        walk(t.arg, line);
        break;
      case "pointfree":
        for (const arg of t.args) walk(arg, line);
        break;
      case "lambda": {
        const walkBody = (body: Extract<Tree, { type: "lambda" }>["body"]): void => {
          if (body.type !== "block") {
            walk(body, line);
            return;
          }
          for (const row of body.rows) {
            if (row.type === "row") {
              walk(row.tree, row.line - 1);
            } else {
              walk(row.cond, row.line - 1);
              walkBody(row.value);
            }
          }
        };
        walkBody(t.body);
        break;
      }
      default:
        break;
    }
  };
  for (const row of read.rows) walk(row.tree, row.line - 1);
  return out;
}

/** Row lines of a read program (definitions, plain
 *  lines, block rows): the lines seat scans may touch.
 *  Comment lines are not rows. */
function rowLines(read: ReturnType<typeof readProgram>): Set<number> {
  const out = new Set<number>();
  const walkBody = (body: unknown): void => {
    const rows = (body as { rows?: readonly { line: number; value?: unknown }[] }).rows;
    if (!rows) return;
    for (const row of rows) {
      out.add(row.line - 1);
      if (row.value !== undefined) walkBody(row.value);
      const tree = (row as { tree?: unknown }).tree as { type?: string; body?: unknown } | undefined;
      if (tree?.type === "lambda") walkBody(tree.body);
    }
  };
  for (const row of read.rows) {
    out.add(row.line - 1);
    const tree = row.tree as { type?: string; body?: unknown };
    if (tree.type === "lambda") walkBody(tree.body);
  }
  return out;
}

function seatHits(source: string, read: ReturnType<typeof readProgram>): SeatHit[] {
  const lines = source.split("\n");
  const out: SeatHit[] = [];
  const blank2: LspDiagnostic[] = [];
  for (const line of [...rowLines(read)].sort((a, b) => a - b)) {
    const text = lines[line] ?? "";
    out.push(...elementSeatHits(text, line));
    out.push(...paramBracketHits(text, line));
    out.push(...structJoinHits(text, line));
    blank2.push(...blank2Hits(text, line));
    for (const d of boundaryHits(text, line, read.definitions)) out.push({ diagnostic: d, fixes: [] });
  }
  out.push(...structAdjacencyHits(source, read));
  // Blank2 is deliberate stream writing (1301 gaps in
  // selfhost): one file-level hint at the first gap,
  // naming the count, instead of a hint per gap. Hover
  // still names the tier at each gap.
  if (blank2.length > 0) {
    const first = blank2[0]!;
    out.push({
      diagnostic: {
        ...first,
        message: `blank2: this file uses the looser coproduct tier at ${blank2.length} gap(s) `
          + "(blank2 10.1 < comparison 10.5 < blank1 10.9); formatting must preserve the width, "
          + "collapsing it changes the reading.",
      },
      fixes: [],
    });
  }
  return out;
}

/** Quickfixes for the seat warnings overlapping a range
 *  (the codeAction answer, recomputed from the source
 *  so a stale diagnostic cannot edit the wrong text). */
export function codeActionsFor(
  source: string,
  uri: string,
  range: LspDiagnostic["range"],
  imports?: ImportSources,
): { title: string; kind: "quickfix"; diagnostics: LspDiagnostic[]; edit: { changes: Record<string, { range: LspDiagnostic["range"]; newText: string }[]> } }[] {
  let read;
  try {
    read = readProgram(source, undefined, imports !== undefined ? { imports } : undefined);
  } catch {
    return [];
  }
  const overlaps = (d: LspDiagnostic): boolean =>
    d.range.start.line <= range.end.line && range.start.line <= d.range.end.line
    && (d.range.start.line < range.end.line || d.range.start.character <= range.end.character)
    && (range.start.line < d.range.end.line || range.start.character <= d.range.end.character);
  const out: ReturnType<typeof codeActionsFor> = [];
  for (const hit of seatHits(source, read)) {
    if (hit.fixes.length === 0 || !overlaps(hit.diagnostic)) continue;
    for (const fix of hit.fixes) {
      out.push({
        title: fix.title,
        kind: "quickfix",
        diagnostics: [hit.diagnostic],
        edit: { changes: { [uri]: [{ range: fix.range, newText: fix.newText }] } },
      });
    }
  }
  return out;
}

export function diagnosticsFor(source: string, imports?: ImportSources): LspDiagnostic[] {
  try {
    const read = readProgram(source, undefined, imports !== undefined ? { imports } : undefined);
    return [
      ...importDiagnostics(source, read.imports),
      ...seatHits(source, read).map((hit) => hit.diagnostic),
    ];
  } catch (e) {
    if (e instanceof SignSyntaxError) {
      const lines = source.split("\n");
      const line = Math.max(0, Math.min(e.line - 1, lines.length - 1));
      const width = lines[line]?.length ?? 0;
      const start = e.column !== undefined ? Math.min(e.column, width) : 0;
      const end = e.endColumn !== undefined ? Math.min(Math.max(e.endColumn, start), width) : width;
      return [{
        range: { start: { line, character: start }, end: { line, character: end } },
        severity: 1,
        source: "sign",
        message: e.message,
      }];
    }
    throw e;
  }
}

export interface LspSymbol {
  readonly name: string;
  readonly kind: 12 | 13; // Function | Variable
  readonly range: LspDiagnostic["range"];
  readonly selectionRange: LspDiagnostic["range"];
}

export function symbolsFor(source: string, imports?: ImportSources): LspSymbol[] {
  let rows;
  try {
    rows = readProgram(source, undefined, imports !== undefined ? { imports } : undefined).rows;
  } catch {
    return [];
  }
  const lines = source.split("\n");
  const out: LspSymbol[] = [];
  for (const row of rows) {
    if (row.type !== "define" || row.importedFrom !== undefined) continue;
    const line = row.line - 1;
    const text = lines[line] ?? "";
    const at = text.indexOf(row.name);
    const range = { start: { line, character: 0 }, end: { line, character: text.length } };
    out.push({
      name: row.name,
      kind: row.kind === "L" ? 12 : 13,
      range,
      selectionRange: at >= 0
        ? { start: { line, character: at }, end: { line, character: at + row.name.length } }
        : range,
    });
  }
  return out;
}

export function completionsFor(source: string, imports?: ImportSources): { label: string; kind: 3 | 6 | 11; detail?: string }[] {
  const out: { label: string; kind: 3 | 6 | 11; detail?: string }[] = [];
  try {
    const read = readProgram(source, undefined, imports !== undefined ? { imports } : undefined);
    const origin = new Map<string, string>();
    for (const row of read.rows) {
      if (row.type === "define" && row.importedFrom !== undefined && !origin.has(row.name)) origin.set(row.name, row.importedFrom);
    }
    for (const [name, def] of read.definitions) {
      const from = origin.get(name);
      out.push({ label: name, kind: def.kind === "L" ? 3 : 6, ...(from !== undefined ? { detail: `from ${from}` } : {}) });
    }
  } catch {
    // A document that does not read still completes operators.
  }
  for (const row of OPERATOR_TABLE) out.push({ label: row.spelling, kind: 11 });
  return out;
}

/** The seat context at a position, named as the
 *  semantics names it: flow (the bare coproduct row,
 *  adjacent vessels flatten), factor (a product factor
 *  after `,`, the vessel stands), element (inside a
 *  vessel/parenthesised construct, the vessel stands),
 *  restPositive (a pattern rest past position 0, a
 *  vessel even at length 0/1; position 0 is the whole),
 *  grouping (a lone bracket/paren around one item), and
 *  the boundary norm seat. A blank2 gap names
 *  its tier. The definition name itself has no seat. */
export function seatHoverFor(source: string, line: number, character: number): string | null {
  const text = source.split("\n")[line] ?? "";
  if (character < 0 || character > text.length) return null;
  const masked = maskStrings(text);
  // A blank2 gap under the cursor names its tier.
  for (const d of blank2Hits(text, line)) {
    if (character >= d.range.start.character && character <= d.range.end.character) return d.message;
  }
  // The definition name / its colon: no seat.
  const def = /^(\s*#*[^\s:]+)\s*:/.exec(masked);
  if (def && character <= def[0].length) return null;
  for (const span of boundarySpans(masked)) {
    if (character >= span.start && character < span.end) {
      return "seat: boundary norm ||x|| answers the length alone (Int); "
        + "the descriptor [length, forward-continuity, backward-continuity, "
        + "result-present] is VM-internal, not surface-readable; "
        + "||!_|| is absent, ||[]|| present at length 0, ||0|| one present seat.";
    }
  }
  // Pattern bracket: `[x ~xs]?` — rest position decides.
  const pat = /\[([^\]]*)\]\s*\?/.exec(masked);
  if (pat && character > pat.index && character < pat.index + pat[1]!.length + 1) {
    const items = topItems(pat[1]!);
    const at = character - pat.index - 1;
    const idx = items.findIndex((it) => at >= it.start && at <= it.end);
    if (idx >= 0 && items[idx]!.text.startsWith("~")) {
      return idx === 0
        ? "seat: rest position 0 (whole) — the identity; a lone element binds as itself."
        : "seat: restPositive — the rest past position 0 is a vessel even at length 0 or 1 "
          + "(empty rest is present; termination is written with the element form `xs ' 0:`).";
    }
    if (idx >= 0) return "seat: element — a pattern name takes one element from the front.";
  }
  // Innermost opener containing the position.
  const stack: { ch: string; at: number }[] = [];
  for (let i = 0; i < masked.length; i++) {
    const c = masked[i]!;
    if (i === character && (c === "[" || c === "(")) {
      stack.push({ ch: c, at: i });
      break;
    }
    if (c === "[" || c === "(") stack.push({ ch: c, at: i });
    else if (c === "]" || c === ")") {
      if (i === character) break;
      stack.pop();
    }
    if (i === character) break;
  }
  const top = stack[stack.length - 1];
  const commaBefore = (from: number): boolean => {
    let depth = 0;
    for (let i = from; i < character; i++) {
      const c = masked[i]!;
      if (c === "[" || c === "(") depth++;
      else if (c === "]" || c === ")") depth--;
      else if (c === "," && depth === 0) return true;
    }
    return false;
  };
  if (top === undefined) {
    const from = def ? def[0].length : 0;
    return commaBefore(from)
      ? "seat: factor — a product factor after `,`; a vessel factor keeps its vessel (Tuple seat)."
      : "seat: flow — the bare coproduct row; adjacent vessels flatten (`[1 2] [3 4]` is `1 2 3 4`).";
  }
  // The fragment inside the innermost opener.
  let depth = 0;
  let close = masked.length;
  for (let i = top.at; i < masked.length; i++) {
    const c = masked[i]!;
    if (c === "[" || c === "(") depth++;
    else if (c === "]" || c === ")") { depth--; if (depth === 0) { close = i; break; } }
  }
  const inner = masked.slice(top.at + 1, close);
  if (commaBefore(top.at + 1)) {
    return "seat: factor — a product factor after `,`; a vessel factor keeps its vessel (Tuple seat).";
  }
  if (topItems(inner).length <= 1) {
    return top.ch === "["
      ? "seat: grouping — a lone bracket groups one item (`[5]` is `5`); a vessel alone is `[[5 6]]`."
      : "seat: grouping — parentheses around one item state no seat of their own.";
  }
  return top.ch === "["
    ? "seat: element — inside a vessel each item is an element; a vessel element keeps its vessel."
    : "seat: element — a construct inside parentheses keeps a vessel item as an element "
      + "(`([1 2] 3)` has length 2), where the bare flow flattens.";
}

export function hoverFor(source: string, line: number, character: number, imports?: ImportSources): string | null {
  const text = source.split("\n")[line] ?? "";
  let start = character;
  while (start > 0 && /[^\s()[\]{}:?,;|]/.test(text[start - 1]!)) start--;
  let end = character;
  while (end < text.length && /[^\s()[\]{}:?,;|]/.test(text[end]!)) end++;
  const word = text.slice(start, end).replace(/^#+/, "");
  const seat = seatHoverFor(source, line, character);
  let typed: string | null = null;
  if (word) {
    try {
      const derived = deriveTypes(source, undefined, imports);
      const hit = derived.lines.find((l) => l.name === word);
      typed = hit ? `${hit.name} : ${printType(hit.type)}` : null;
    } catch {
      typed = null;
    }
  }
  if (typed && seat) return `${typed}\n${seat}`;
  return typed ?? seat;
}

/** Content-Length framing (LSP base protocol). */
export function encodeMessage(message: unknown): string {
  const body = JSON.stringify(message);
  return `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`;
}

export class MessageReader {
  // Received bytes stay a chunk list until a whole frame is
  // present; only then is the frame gathered, once. The old
  // shape re-concatenated the whole buffer on every chunk,
  // so a large message arriving in small pieces copied its
  // prefix per piece (the fragment-cons root). Header search
  // resumes where it stopped (`scanned`), and a parsed
  // header is kept, so waiting for a body rescans nothing.
  private chunks: Buffer[] = [];
  private bytes = 0;
  private scanned = 0;
  private headEnd: number | null = null;
  private bodyLength: number | null = null;

  push(chunk: Buffer): unknown[] {
    if (chunk.length > 0) {
      this.chunks.push(chunk);
      this.bytes += chunk.length;
    }
    const out: unknown[] = [];
    for (;;) {
      if (this.headEnd === null) {
        this.headEnd = this.findHeadEnd();
        if (this.headEnd === null) break;
      }
      if (this.bodyLength === null) {
        const head = this.gather(0, this.headEnd).toString("ascii");
        const match = /Content-Length:\s*(\d+)/i.exec(head);
        if (!match) throw new Error(`sign-lsp: frame without Content-Length: ${head}`);
        this.bodyLength = Number(match[1]);
      }
      const start = this.headEnd + 4;
      if (this.bytes < start + this.bodyLength) break;
      // Parse before consuming: a bad frame stays at the
      // front and the next push meets it again, as before.
      out.push(JSON.parse(this.gather(start, start + this.bodyLength).toString("utf8")));
      this.consume(start + this.bodyLength);
    }
    return out;
  }

  /** Offset of the header terminator in the buffered
   *  stream, searching only from where the last search
   *  stopped (minus the overlap a split terminator needs). */
  private findHeadEnd(): number | null {
    let from = Math.max(0, this.scanned - 3);
    let carry = Buffer.alloc(0);
    let pos = 0;
    for (const chunk of this.chunks) {
      if (pos + chunk.length <= from) { pos += chunk.length; continue; }
      const at = Math.max(0, from - pos);
      const piece = chunk.subarray(at);
      if (carry.length > 0) {
        // A terminator split across the chunk boundary
        // starts inside the carry; check that window only,
        // never copy the piece to search it.
        const window = Buffer.concat([carry, piece.subarray(0, 3)]);
        const split = window.indexOf("\r\n\r\n");
        if (split >= 0 && split < carry.length) return pos + at - carry.length + split;
      }
      const hit = piece.indexOf("\r\n\r\n");
      if (hit >= 0) return pos + at + hit;
      carry = piece.length >= 3
        ? Buffer.from(piece.subarray(piece.length - 3))
        : Buffer.from(Buffer.concat([carry, piece]).subarray(-3));
      pos += chunk.length;
      from = pos;
    }
    this.scanned = this.bytes;
    return null;
  }

  /** Bytes [start, end) of the buffered stream: a view
   *  when they sit in one chunk, one concat when they span. */
  private gather(start: number, end: number): Buffer {
    const parts: Buffer[] = [];
    let pos = 0;
    for (const chunk of this.chunks) {
      const next = pos + chunk.length;
      if (next > start && pos < end) {
        parts.push(chunk.subarray(Math.max(0, start - pos), Math.min(chunk.length, end - pos)));
      }
      pos = next;
      if (pos >= end) break;
    }
    return parts.length === 1 ? parts[0]! : Buffer.concat(parts, end - start);
  }

  private consume(count: number): void {
    let left = count;
    while (left > 0) {
      const head = this.chunks[0]!;
      if (head.length <= left) {
        left -= head.length;
        this.chunks.shift();
      } else {
        const rest = head.subarray(left);
        // A small remainder must not pin a huge frame's
        // backing store; copy it loose once.
        this.chunks[0] = rest.buffer.byteLength >= 1 << 20 && rest.length * 4 < rest.buffer.byteLength
          ? Buffer.from(rest)
          : rest;
        left = 0;
      }
    }
    this.bytes -= count;
    this.scanned = 0;
    this.headEnd = null;
    this.bodyLength = null;
  }
}

interface JsonRpc {
  readonly id?: number | string;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
}

export interface LspHost {
  /** Sources for the packages `source` (at `uri`) names,
   *  by package name as written. Open documents win over
   *  disk. Absent host = no imports resolved. */
  resolveImports?(uri: string, source: string, open: ReadonlyMap<string, string>): ImportSources;
}

interface OpenDoc { text: string; version: number; syncError?: string }
interface Analysis { version: number; imports: readonly (readonly [string, string])[] | undefined; diagnostics: LspDiagnostic[]; symbols: LspSymbol[]; completions: ReturnType<typeof completionsFor>; hoverLines: Map<string, string> }

/** Offset of an LSP position (UTF-16 units) in `text`,
 *  or -1 when the position is outside the document or
 *  splits a surrogate pair. */
function offsetAt(text: string, line: number, character: number): number {
  if (line < 0 || character < 0) return -1;
  let at = 0;
  for (let l = 0; l < line; l++) {
    const nl = text.indexOf("\n", at);
    if (nl < 0) return -1;
    at = nl + 1;
  }
  const lineEnd = text.indexOf("\n", at);
  const width = (lineEnd < 0 ? text.length : lineEnd) - at;
  if (character > width) return -1;
  const off = at + character;
  const before = text.charCodeAt(off - 1), after = text.charCodeAt(off);
  if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) return -1;
  return off;
}

/** Import-source identity for the analysis cache: same
 *  names, same sources, same order. */
function sameImports(
  a: readonly (readonly [string, string])[] | undefined,
  b: readonly (readonly [string, string])[] | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if ((a[i] as readonly [string, string])[0] !== (b[i] as readonly [string, string])[0]) return false;
    if ((a[i] as readonly [string, string])[1] !== (b[i] as readonly [string, string])[1]) return false;
  }
  return true;
}

export class SignLanguageServer {
  private readonly documents = new Map<string, OpenDoc>();
  private readonly cache = new Map<string, Analysis>();
  private readonly host: LspHost;
  constructor(host: LspHost = {}) { this.host = host; }
  private shutdownRequested = false;
  /** Set when the client sends exit; the wrapper ends then. */
  exited = false;
  exitCode = 1;

  private importsFor(uri: string): ImportSources | undefined {
    const doc = this.documents.get(uri);
    if (doc === undefined || this.host.resolveImports === undefined) return undefined;
    const open = new Map([...this.documents].map(([u, d]) => [u, d.text] as const));
    return this.host.resolveImports(uri, doc.text, open);
  }

  /** Per-version analysis, cached until the document
   *  changes or closes. The cache key is the document
   *  version AND the resolved import sources, in order:
   *  imports are re-resolved on every analyze (the host
   *  reads disk / open documents), and a changed import
   *  under an unchanged document must not serve the
   *  stale analysis — order is part of the key, since
   *  spread order decides which import wins a name. */
  private analyze(uri: string): Analysis {
    const doc = this.documents.get(uri) as OpenDoc;
    const imports = this.importsFor(uri);
    const fingerprint = imports === undefined ? undefined : [...imports];
    const hit = this.cache.get(uri);
    if (hit !== undefined && hit.version === doc.version && sameImports(hit.imports, fingerprint)) return hit;
    const hoverLines = new Map<string, string>();
    try {
      for (const l of deriveTypes(doc.text, undefined, imports).lines) {
        if (!hoverLines.has(l.name)) hoverLines.set(l.name, `${l.name} : ${printType(l.type)}`);
      }
    } catch { /* broken document: no hover lines */ }
    const analysis: Analysis = {
      version: doc.version,
      imports: fingerprint,
      diagnostics: diagnosticsFor(doc.text, imports),
      symbols: symbolsFor(doc.text, imports),
      completions: completionsFor(doc.text, imports),
      hoverLines,
    };
    this.cache.set(uri, analysis);
    return analysis;
  }

  /** Handle one message; returns messages to send back. */
  handle(raw: unknown): unknown[] {
    const msg = raw as JsonRpc;
    const out: unknown[] = [];
    const reply = (result: unknown) => {
      if (msg.id !== undefined) out.push({ jsonrpc: "2.0", id: msg.id, result });
    };
    const publish = (uri: string) => {
      const doc = this.documents.get(uri);
      const diagnostics = doc === undefined ? []
        : doc.syncError !== undefined
          ? [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, severity: 1 as const, source: "sign" as const, message: doc.syncError }]
          : this.analyze(uri).diagnostics;
      out.push({
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: { uri, ...(doc !== undefined ? { version: doc.version } : {}), diagnostics },
      });
    };
    switch (msg.method) {
      case "initialize": {
        const offered = (msg.params as { capabilities?: { general?: { positionEncodings?: string[] } } } | undefined)
          ?.capabilities?.general?.positionEncodings;
        reply({
          capabilities: {
            // Positions are UTF-16 code units (JS string
            // indices). Claim the encoding only when the
            // client offered it; absent the claim the
            // protocol default is utf-16 anyway.
            ...(offered?.includes("utf-16") ? { positionEncoding: "utf-16" } : {}),
            textDocumentSync: { openClose: true, change: 2 }, // Incremental
            documentSymbolProvider: true,
            completionProvider: { triggerCharacters: [] },
            hoverProvider: true,
            codeActionProvider: { codeActionKinds: ["quickfix"] },
          },
          serverInfo: { name: "sign-lsp", version: "0.2.0" },
        });
        break;
      }
      case "initialized":
        break;
      case "shutdown":
        this.shutdownRequested = true;
        reply(null);
        break;
      case "exit":
        this.exited = true;
        this.exitCode = this.shutdownRequested ? 0 : 1;
        break;
      case "textDocument/didOpen": {
        const doc = (msg.params as { textDocument: { uri: string; text: string; version?: number } }).textDocument;
        this.documents.set(doc.uri, { text: doc.text, version: doc.version ?? 0 });
        this.cache.delete(doc.uri);
        publish(doc.uri);
        break;
      }
      case "textDocument/didChange": {
        const p = msg.params as {
          textDocument: { uri: string; version?: number };
          contentChanges: { range?: { start: { line: number; character: number }; end: { line: number; character: number } }; text: string }[];
        };
        const doc = this.documents.get(p.textDocument.uri);
        if (doc !== undefined) {
          const version = p.textDocument.version ?? doc.version + 1;
          if (version < doc.version) {
            doc.syncError = `sign-lsp: stale didChange version ${version} (document at ${doc.version}); change not applied`;
          } else {
            // Apply in order, each range against the text
            // the previous change left (protocol rule).
            // Any invalid range stops the batch with the
            // document at its last good text — a guessed
            // splice would silently desync every answer.
            let text = doc.text;
            let bad: string | undefined;
            for (const change of p.contentChanges) {
              if (change.range === undefined) { text = change.text; continue; }
              const a = offsetAt(text, change.range.start.line, change.range.start.character);
              const b = offsetAt(text, change.range.end.line, change.range.end.character);
              if (a < 0 || b < a) { bad = `sign-lsp: didChange range outside the document (${JSON.stringify(change.range)}); change not applied`; break; }
              text = text.slice(0, a) + change.text + text.slice(b);
            }
            if (bad !== undefined) doc.syncError = bad;
            else { doc.text = text; doc.version = version; delete doc.syncError; this.cache.delete(p.textDocument.uri); }
          }
        }
        publish(p.textDocument.uri);
        break;
      }
      case "textDocument/didClose": {
        const uri = (msg.params as { textDocument: { uri: string } }).textDocument.uri;
        this.documents.delete(uri);
        this.cache.delete(uri);
        out.push({
          jsonrpc: "2.0",
          method: "textDocument/publishDiagnostics",
          params: { uri, diagnostics: [] },
        });
        break;
      }
      case "textDocument/documentSymbol": {
        const uri = (msg.params as { textDocument: { uri: string } }).textDocument.uri;
        reply(this.documents.has(uri) ? this.analyze(uri).symbols : []);
        break;
      }
      case "textDocument/completion": {
        const uri = (msg.params as { textDocument: { uri: string } }).textDocument.uri;
        reply(this.documents.has(uri) ? this.analyze(uri).completions : completionsFor(""));
        break;
      }
      case "textDocument/hover": {
        const p = msg.params as { textDocument: { uri: string }; position: { line: number; character: number } };
        const doc = this.documents.get(p.textDocument.uri);
        let text: string | null = null;
        if (doc !== undefined) {
          const lineText = doc.text.split("\n")[p.position.line] ?? "";
          let a = p.position.character, b = p.position.character;
          while (a > 0 && /[^\s()[\]{}:?,;|]/.test(lineText[a - 1]!)) a--;
          while (b < lineText.length && /[^\s()[\]{}:?,;|]/.test(lineText[b]!)) b++;
          const word = lineText.slice(a, b).replace(/^#+/, "");
          const typed = word ? this.analyze(p.textDocument.uri).hoverLines.get(word) ?? null : null;
          const seat = seatHoverFor(doc.text, p.position.line, p.position.character);
          text = typed && seat ? `${typed}\n${seat}` : typed ?? seat;
        }
        reply(text ? { contents: { kind: "plaintext", value: text } } : null);
        break;
      }
      case "textDocument/codeAction": {
        const p = msg.params as {
          textDocument: { uri: string };
          range: LspDiagnostic["range"];
        };
        const doc = this.documents.get(p.textDocument.uri);
        reply(doc === undefined ? [] : codeActionsFor(doc.text, p.textDocument.uri, p.range, this.importsFor(p.textDocument.uri)));
        break;
      }
      default:
        if (msg.id !== undefined) {
          out.push({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32601, message: `sign-lsp: method not in this slice: ${msg.method}` },
          });
        }
    }
    return out;
  }
}
