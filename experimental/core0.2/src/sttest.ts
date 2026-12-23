/**
 * The *.st test file (2026-12-24 ruling): a human-written test
 * file paired with the same-basename .sn. Each test line is a
 * comparison against a literal — the proposition. Running it in
 * the interpreter is the proof term's execution; the literal
 * births the test touches are the dynamic types trusted into
 * AOT. What no test touches stays a named open seat (ledger),
 * never silently typed.
 *
 * Division of labour: execution and type extraction live here
 * (TS interpreter + types.ts derivation); the proposition /
 * proof ledger as proof belongs to Lambek. This module only
 * names the open seats, it does not prove them.
 */
import { evaluateRows, printValue, type Value } from "./evaluate.js";
import { readProgram, type Tree } from "./syntax.js";
import { deriveTypes, printType } from "./types.js";

export interface StTestLine {
  readonly line: number;
  readonly text: string;
  /** "comparison" when the line's top form is a comparison
   *  against a literal (the proposition form); otherwise the
   *  named limit "not-a-proposition". */
  readonly form: "comparison" | "not-a-proposition";
  readonly pass: boolean;
  readonly value: string;
}

export interface StSeatType {
  readonly name: string;
  /** deriveTypes' reading of the .sn alone (syntax seats). */
  readonly derived: string;
  /** Seat types the tests pinned by literal birth, e.g.
   *  "Int -> Int"; undefined when no test pinned this name. */
  readonly observed?: string;
}

export interface StCoverage {
  readonly covered: readonly string[];
  readonly uncovered: readonly string[];
  /** Branch seats (& / | nodes) with both outcomes seen. */
  readonly branchesClosed: readonly string[];
  /** Branch seats with an outcome never seen: open propositions. */
  readonly branchesOpen: readonly string[];
}

export interface StTestResult {
  readonly tests: readonly StTestLine[];
  readonly seats: readonly StSeatType[];
  readonly coverage: StCoverage;
  /** Named open seats: unpinned types, uncovered definitions,
   *  unclosed branches, non-proposition lines. */
  readonly ledger: readonly string[];
}

const COMPARISONS = new Set(["<", "<=", "=", "!=", ">=", ">", "==", "!=="]);

function unwrap(tree: Tree): Tree {
  return tree.type === "bracket" ? unwrap(tree.inner) : tree;
}

/** The type a literal is born with, by its spelling. */
function literalBirth(tree: Tree): string | undefined {
  const t = unwrap(tree);
  if (t.type !== "literal") return undefined;
  const text = t.text.trim();
  if (/^-?[0-9]+$/u.test(text)) return "Int";
  if (/^-?[0-9]+\.[0-9]+$/u.test(text)) return "Float";
  if (/^-?0(?:r[0-9A-Fa-f]+|b[01]+)$/u.test(text)) return "UInt";
  if (/^-?0u[0-9A-Fa-f]+$/u.test(text) || text.startsWith("\\")) return "Char";
  if (text.startsWith("`")) return "Str";
  if (/^(?:[0-9]+x|0x)[0-9A-Fa-f]+$/u.test(text)) return "Addr";
  if (text === "[]") return "[]";
  return undefined;
}

/** Application chain: head name and argument trees, left to right. */
function applicationOf(tree: Tree): { head: string; args: Tree[] } | undefined {
  const args: Tree[] = [];
  let cur = unwrap(tree);
  while (cur.type === "apply") {
    args.unshift(cur.arg);
    cur = unwrap(cur.fn);
  }
  return cur.type === "name" && args.length > 0 ? { head: cur.text, args } : undefined;
}

function walk(tree: Tree, visit: (t: Tree) => void): void {
  visit(tree);
  switch (tree.type) {
    case "bracket": walk(tree.inner, visit); break;
    case "marked": walk(tree.core, visit); break;
    case "infix": walk(tree.left, visit); walk(tree.right, visit); break;
    case "apply": walk(tree.fn, visit); walk(tree.arg, visit); break;
    case "product": case "construct": case "compose":
      for (const item of tree.type === "compose" ? tree.stages : tree.items) walk(item, visit);
      break;
    case "pointfree": for (const arg of tree.args) walk(arg, visit); break;
    case "lambda": {
      const body = tree.body;
      if (body.type === "block") for (const row of body.rows) {
        if (row.type === "branch") {
          walk(row.cond, visit);
          if (row.value.type === "block") for (const inner of row.value.rows) {
            if (inner.type === "row") walk(inner.tree, visit);
          } else walk(row.value, visit);
        } else walk(row.tree, visit);
      }
      else walk(body, visit);
      break;
    }
    case "struct": for (const field of tree.fields) walk(field.value, visit); break;
    default: break;
  }
}

/**
 * Run a .st test source against its .sn source. The .st lines
 * run in the interpreter after the .sn definitions; a test
 * passes when its comparison answers a present value (V6:
 * holding gives a side, failing gives !_).
 */
export function runStTest(snSource: string, stSource: string): StTestResult {
  const snRows = readProgram(snSource).rows;
  const defs = snRows.filter((r) => r.type === "define");
  const snLineCount = snSource.split("\n").length;
  const combined = `${snSource}\n${stSource}`;
  const rows = readProgram(combined).rows;
  const testRows = rows.filter((r) => r.type === "line" && r.line > snLineCount);

  const seen = new Map<Tree, Set<"present" | "void">>();
  const result = evaluateRows(rows, {
    onEval: (tree, value: Value) => {
      let outcomes = seen.get(tree);
      if (outcomes === undefined) { outcomes = new Set(); seen.set(tree, outcomes); }
      outcomes.add(value.type === "void" ? "void" : "present");
    },
  });
  const valueByLine = new Map(result.values.map((v) => [v.line, v]));

  const ledger: string[] = [];
  const tests: StTestLine[] = [];
  const observed = new Map<string, string>();
  for (const row of testRows) {
    if (row.type !== "line") continue;
    const top = unwrap(row.tree);
    const isComparison = top.type === "infix" && COMPARISONS.has(top.op);
    const literalSide = isComparison
      ? literalBirth(top.right) ?? literalBirth(top.left)
      : undefined;
    const form = isComparison && literalSide !== undefined ? "comparison" : "not-a-proposition";
    const lineValue = valueByLine.get(row.line);
    const value = lineValue?.value;
    const pass = form === "comparison" && value !== undefined && value.type !== "void";
    tests.push({
      line: row.line - snLineCount,
      text: row.text,
      form,
      pass,
      value: lineValue?.notYet !== undefined ? `not-yet: ${lineValue.notYet}`
        : value !== undefined ? printValue(value) : "!_",
    });
    if (form !== "comparison") {
      ledger.push(`line ${row.line - snLineCount}: not a comparison against a literal (open proposition form)`);
      continue;
    }
    // Type extraction: an application compared against a literal
    // pins the return seat to the literal's birth, and literal
    // arguments pin their seats. Only a passing test pins —
    // a failing proposition proves nothing.
    if (!pass || top.type !== "infix") continue;
    const app = applicationOf(top.left) ?? applicationOf(top.right);
    const birth = literalBirth(top.right) ?? literalBirth(top.left);
    if (app !== undefined && birth !== undefined) {
      const argBirths = app.args.map((a) => literalBirth(a) ?? "?");
      const seat = [...argBirths, birth].join(" -> ");
      const prior = observed.get(app.head);
      if (prior !== undefined && prior !== seat) {
        ledger.push(`${app.head}: tests pin conflicting seats ${prior} / ${seat} (open)`);
      } else {
        observed.set(app.head, seat);
      }
    }
  }

  const derived = new Map(deriveTypes(snSource).lines.map((l) => [l.name, printType(l.type)]));
  const seats: StSeatType[] = defs.map((d) => {
    const seat: StSeatType = {
      name: d.name,
      derived: derived.get(d.name) ?? "?",
      ...(observed.has(d.name) ? { observed: observed.get(d.name) as string } : {}),
    };
    if (seat.observed === undefined) ledger.push(`${d.name}: no test pinned its seats (open)`);
    return seat;
  });

  // Coverage from the trace: a definition is covered when any
  // node of its body was evaluated under the tests; a branch
  // seat (& / | node) closes when both outcomes were seen.
  const covered: string[] = [];
  const uncovered: string[] = [];
  const branchesClosed: string[] = [];
  const branchesOpen: string[] = [];
  const combinedDefs = rows.filter((r) => r.type === "define" && r.line <= snLineCount);
  for (const def of combinedDefs) {
    if (def.type !== "define") continue;
    let touched = false;
    walk(def.tree, (node) => {
      // The definition line itself evaluates the root (a lambda
      // value); coverage means the body interior ran under tests.
      if (node !== def.tree && node.type !== "lambda" && seen.has(node)) touched = true;
      // A branch seat is a guard (&): present takes the guarded
      // side, void falls through to the join (|). The join's own
      // outcome is the body's, not a branch choice.
      if (node.type === "infix" && node.op === "&") {
        const outcomes = seen.get(node);
        const label = `${def.name}: guard &`;
        if (outcomes !== undefined && outcomes.size === 2) branchesClosed.push(label);
        else branchesOpen.push(`${label} (seen: ${outcomes === undefined ? "none" : [...outcomes].join(",")})`);
      }
    });
    (touched ? covered : uncovered).push(def.name);
  }
  for (const name of uncovered) ledger.push(`${name}: uncovered by tests (open proposition)`);
  for (const branch of branchesOpen) ledger.push(`${branch}: outcome never seen (open proposition)`);

  return { tests, seats, coverage: { covered, uncovered, branchesClosed, branchesOpen }, ledger };
}
