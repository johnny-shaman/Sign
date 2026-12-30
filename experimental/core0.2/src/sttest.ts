/**
 * The *.st test file (2026-12-24 ruling, made explicit):
 * there is no *.st-only specification. A .st is a
 * human-written test file paired with the same-basename
 * .sn in the same folder, evaluated by the same evaluator
 * as the .sn, and at the same time a proxy that collects
 * type information from the propositions it runs. The
 * machine-generated type header form is abolished: type
 * information rides the observed pins (typecarry.ts) and
 * option.ms, never a generated sibling header. Each test
 * line is a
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
import { evaluateRows, printValue, type PlaceDevice, type Value } from "./evaluate.js";
import { readProgram, type AssertedKind, type HeaderSig, type ImportSources, type Tree } from "./syntax.js";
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

/** One observed type pin: the seat the tests pinned, the
 *  mouth kinds it states, where it came from, and whether
 *  the proposition closed enough to assert into AOT. This
 *  is the unit the type-carry library (typecarry.ts)
 *  holds; an open pin asserts nothing, with its reasons
 *  named. */
export interface StPin {
  readonly name: string;
  readonly seat: string;
  readonly mouths: readonly (AssertedKind | undefined)[];
  readonly arity: number;
  /** Source texts of the passing tests that pinned it. */
  readonly tests: readonly string[];
  readonly covered: boolean;
  readonly branchesClosed: boolean;
  readonly conflicted: boolean;
  readonly failingTest: boolean;
  readonly asserted: boolean;
  readonly openReasons: readonly string[];
  /** Freshness stamp of the .sn/.st pair observed. */
  readonly sourceHash: string;
}

export interface StTestResult {
  readonly tests: readonly StTestLine[];
  readonly seats: readonly StSeatType[];
  readonly coverage: StCoverage;
  /** Named open seats: unpinned types, uncovered definitions,
   *  unclosed branches, non-proposition lines. */
  readonly ledger: readonly string[];
  /** AOT header the pinned seats produce: pattern mouths the
   *  tests pinned, as asserted mouth kinds compileProgram
   *  consumes. A name absent here is carried untyped into
   *  AOT (named in the ledger), never silently typed. */
  readonly aotHeader: ReadonlyMap<string, HeaderSig>;
  /** Observed pins, asserted and open alike. */
  readonly pins: readonly StPin[];
}

const COMPARISONS = new Set(["<", "<=", "=", "!=", ">=", ">", "==", "!=="]);

function unwrap(tree: Tree): Tree {
  return tree.type === "bracket" ? unwrap(tree.inner) : tree;
}

/** The length annotation a vessel birth carries
 *  (snir-pin-length-seat, 区切り4d): `[Int ~Int]@>=2`,
 *  `Str@>=2`. The observed literal's own length stands
 *  as a lower bound in the pin seat, so the length
 *  present travels with the pin assert the way the
 *  internal length seat (区切り4c) travels with a
 *  counted row: a pattern mouth PGET inside the bound
 *  projects a present element, a fold over the mouth
 *  answers present, and the present check the plain
 *  vessel pin carried drops out downstream. Several
 *  propositions join at the smaller bound (joinBirth),
 *  never conflict on length alone; the exact length is
 *  not asserted, because a proposition over `[1 2 3]`
 *  states no exact-length contract for the next call.
 *  The asserted bound caps at 2 in the first slice
 *  (区切り4d: typed +33, open -52, AArch64 refusals
 *  -15 on the selfhost bundles, answers unchanged).
 *  The cap widening slice (pin-length-bound-cap,
 *  2026-12-28) measured cap 1/2/3/4/5/6/8/unbounded
 *  on the current bundles: cap 3 and wider are
 *  identical to each other and slightly worse than
 *  cap 2 in-bundle (typed -4, open +20, AArch64
 *  refusals +1, maybeIntArith unchanged -- no bundle
 *  site spends a third position), while a pattern
 *  mouth at position 2 (`[x y z ~ys]`) projects
 *  present only at cap 3. The loss is concentrated:
 *  a sequence claim's outer bound at 3 (bytesGo's
 *  factor claim in the main bundle) flips a cons
 *  entry to Cell downstream, and one plain mouth
 *  (idL, interp bundle) widens by name where its
 *  candidates support only 2. So the bound on a
 *  plain vessel base / Str caps at 3 -- the pattern
 *  and fold mouth form -- and a sequence claim's
 *  outer bound stays at cap 2
 *  (pin-length-claim-bound-cap, named open; widening
 *  it waits for the cons-entry join it flips).
 *  Bounds past 3 stay pin-length-bound-cap, named.
 *  The entry join still widens past the pin where a
 *  candidate stands shorter (pin-entry-widened, named),
 *  so a shorter call site is read at its own length,
 *  not at the pin's. */
const LENGTH_ANN = /^(.*)@>=(\d+)$/u;
function stripLength(birth: string): string {
  const m = LENGTH_ANN.exec(birth);
  return m === null ? birth : (m[1] as string);
}
const PLAIN_VESSEL_BIRTH = new Set([
  "Str", "[Int ~Int]", "[Float ~Float]", "[Char ~Char]",
  "[[Int ~Int] ~[Int ~Int]]",
]);
function withLength(base: string, len: number): string {
  const cap = PLAIN_VESSEL_BIRTH.has(base) ? 3 : 2;
  return len >= 1 ? `${base}@>=${Math.min(len, cap)}` : base;
}
/** Join two observed births of one seat position: same
 *  base joins at the smaller length bound (a plain
 *  vessel birth is the bound-0 reading), and a product
 *  or sequence birth joins factor by factor, so a
 *  vessel factor standing at a different observed
 *  length inside a shape seat joins instead of
 *  conflicting. Anything else is a genuine conflict
 *  and answers undefined. */
function joinBirth(a: string, b: string): string | undefined {
  if (a === b) return a;
  const lenOf = (s: string): number => {
    const m = LENGTH_ANN.exec(s);
    return m === null ? 0 : Number(m[2]);
  };
  const baseA = stripLength(a);
  const baseB = stripLength(b);
  const bound = Math.min(lenOf(a), lenOf(b));
  if (baseA === baseB) return withLength(baseA, bound);
  if (!baseA.startsWith("[") || !baseA.endsWith("]") ||
      !baseB.startsWith("[") || !baseB.endsWith("]")) {
    return undefined;
  }
  const itemsOf = (s: string): string[] => {
    const inner = s.slice(1, -1);
    const items: string[] = [];
    let depth = 0;
    let cur = "";
    for (const ch of inner) {
      if (ch === "[") depth++;
      if (ch === "]") depth--;
      if (ch === " " && depth === 0) {
        items.push(cur);
        cur = "";
      } else cur += ch;
    }
    if (cur !== "") items.push(cur);
    return items;
  };
  const ia = itemsOf(baseA);
  const ib = itemsOf(baseB);
  if (ia.length !== ib.length) return undefined;
  const joined: string[] = [];
  for (let i = 0; i < ia.length; i++) {
    const x = ia[i] as string;
    const y = ib[i] as string;
    if (x.startsWith("~") || y.startsWith("~")) {
      // Sequence tail marker: `~elem` joins by its elem.
      if (!x.startsWith("~") || !y.startsWith("~")) return undefined;
      const j = joinBirth(x.slice(1), y.slice(1));
      if (j === undefined) return undefined;
      joined.push(`~${j}`);
    } else {
      const j = joinBirth(x, y);
      if (j === undefined) return undefined;
      joined.push(j);
    }
  }
  return withLength(`[${joined.join(" ")}]`, bound);
}
/** Join two observed arrow seats position by position. */
function joinSeat(a: string, b: string): string | undefined {
  const pa = a.split(" -> ");
  const pb = b.split(" -> ");
  if (pa.length !== pb.length) return undefined;
  const joined: string[] = [];
  for (let i = 0; i < pa.length; i++) {
    const j = joinBirth(pa[i] as string, pb[i] as string);
    if (j === undefined) return undefined;
    joined.push(j);
  }
  return joined.join(" -> ");
}

/** The type a literal is born with, by its spelling. A
 *  bracketed construct of uniform scalar literals is born a
 *  sequence of that scalar; a product keeps each factor. */
function literalBirth(tree: Tree): string | undefined {
  // A bracket around one literal is the length-1 vessel of
  // it, born a sequence — not the scalar itself.
  if (tree.type === "bracket" && unwrap(tree).type === "literal") {
    const birth = literalBirth(unwrap(tree));
    return birth === undefined ? undefined
      : withLength(`[${birth} ~${birth}]`, 1);
  }
  const t = unwrap(tree);
  if (t.type === "construct" || t.type === "product") {
    const births = t.items.map((item) => literalBirth(item));
    if (births.some((b) => b === undefined) || births.length === 0) return undefined;
    const born = births as string[];
    if (t.type === "construct" &&
        born.every((b) => stripLength(b) === stripLength(born[0] as string))) {
      // Uniform by base; the element birth joins at the
      // smaller inner bound, the vessel carries its own
      // counted length as the outer bound.
      const elem = born.reduce((x, y) => joinBirth(x, y) as string);
      return withLength(`[${elem} ~${elem}]`, born.length);
    }
    return `[${born.join(" ")}]`;
  }
  // An open slice of a place literal (`8x10000000 ' 1~`)
  // is born a place, the same seat the literal itself
  // states: advancing a place by words does not change
  // what kind of seat it fills. A bounded slice is a
  // pview the SNIR stream does not carry yet, and a get
  // (`' 1`) reads a word whose birth this reading does
  // not claim — both stay unpinned here, named downstream.
  if (t.type === "infix" && t.op === "'" &&
      literalBirth(t.left) === "Addr") {
    const right = unwrap(t.right);
    if (right.type === "marked" && right.marks.includes("_~")) {
      return "Addr";
    }
    return undefined;
  }
  if (t.type !== "literal") return undefined;
  const text = t.text.trim();
  if (/^-?[0-9]+$/u.test(text)) return "Int";
  if (/^-?[0-9]+\.[0-9]+$/u.test(text)) return "Float";
  if (/^-?[0-9]+\/[0-9]+$/u.test(text)) return "Float";
  if (/^-?0(?:r[0-9A-Fa-f]+|b[01]+)$/u.test(text)) return "UInt";
  if (/^-?0u[0-9A-Fa-f]+$/u.test(text) || text.startsWith("\\")) return "Char";
  if (text.startsWith("`")) {
    // A string literal is a List of chars held as text;
    // its counted length is the code-point count.
    return text.endsWith("`") && text.length >= 2
      ? withLength("Str", [...text.slice(1, -1)].length)
      : "Str";
  }
  if (/^(?:[0-9]+x|0x)[0-9A-Fa-f]+$/u.test(text)) return "Addr";
  if (text === "[]") return "[]";
  return undefined;
}

/** The asserted mouth kind a literal birth states, for the
 *  AOT header: a scalar birth is a scalar mouth, a uniform
 *  sequence birth a record of scalars, a product birth the
 *  shapes alternative of its factors. */
function assertedOfBirth(birth0: string): AssertedKind | undefined {
  // The length bound is the SNIR pin seat's reading; the
  // asserted mouth kind the AOT header consumes states
  // the vessel shape only (pin-length-seat-aot-header,
  // named open: compileProgram's mouth vocabulary has
  // no length bound yet).
  const birth = stripLength(birth0);
  if (!birth.startsWith("[")) return { t: "scalar" };
  const seq = /^\[(\w+) ~\1\]$/u.exec(birth);
  if (seq !== null) return { t: "record", elem: { t: "scalar" } };
  const inner = birth.slice(1, -1).split(" ");
  const pos = inner.map((b) => assertedOfBirth(b));
  if (pos.some((k) => k === undefined)) return undefined;
  return { t: "shapes", alts: [{ len: pos.length, pos: pos as AssertedKind[] }] };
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
    case "struct":
      for (const field of tree.fields) walk(field.value, visit);
      if (tree.spread !== undefined) walk(tree.spread, visit);
      break;
    default: break;
  }
}

/**
 * Run a .st test source against its .sn source. The .st lines
 * run in the interpreter after the .sn definitions; a test
 * passes when its comparison answers a present value (V6:
 * holding gives a side, failing gives !_).
 */
/** FNV-1a stamp shared with bin/typecarry.mjs. */
export function sourceHashOf(sn: string, st: string): string {
  let h = 0x811c9dc5;
  const text = `${sn}\0${st}`;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

export function runStTest(snSource: string, stSource: string, options?: { devices?: ReadonlyMap<bigint, PlaceDevice> | undefined; imports?: ImportSources | undefined }): StTestResult {
  // A proposition over an external-library face (fs.sn) runs
  // against the device the host bound at the place address —
  // the datasheet side. IO carries no type; the pin is still
  // only what the literal births in the proposition state.
  // External libraries cross by the same @~ spread as in
  // the .sn itself: the host hands their sources in by
  // name (driver library resolution), so a proposition
  // over `io@~` faces runs against the real library, not
  // an inlined copy.
  const readOptions = options?.imports !== undefined
    ? { imports: options.imports } : undefined;
  const snRows = readProgram(snSource, undefined, readOptions).rows;
  const defs = snRows.filter((r) => r.type === "define");
  const snLineCount = snSource.split("\n").length;
  const combined = `${snSource}\n${stSource}`;
  const rows = readProgram(combined, undefined, readOptions).rows;
  const testRows = rows.filter((r) => r.type === "line" && r.line > snLineCount);

  const seen = new Map<Tree, Set<"present" | "void">>();
  const result = evaluateRows(rows, {
    devices: options?.devices,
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
  const observedMouths = new Map<string, (AssertedKind | undefined)[]>();
  const conflicted = new Set<string>();
  // Assert grain is per name (the SNIR word unit): a failing
  // proposition blocks its own head's pin, not every pin in
  // the file. A failing group marks every member head --
  // which member fell is not attributed, so all stay open.
  const failingHeads = new Set<string>();
  const pinTests = new Map<string, string[]>();
  for (const row of testRows) {
    if (row.type !== "line") continue;
    const top = unwrap(row.tree);
    // A blank2 juxtaposition of comparisons is a proposition
    // group: `f 3 = 4  g 1 = 2` reads as a construct of
    // comparisons (comparison six sit between blank1 and
    // blank2). The group answers the sequence of holding
    // sides; a failing member drops out, so the group holds
    // exactly when every member's side is present. (== sits
    // below blank2, so an == group does not form this way.)
    const members = top.type === "construct" ? top.items.map(unwrap) : [top];
    const isComparison = members.length > 0 && members.every((m) =>
      m.type === "infix" && COMPARISONS.has(m.op)
      && (literalBirth(m.right) ?? literalBirth(m.left)) !== undefined);
    const form = isComparison ? "comparison" : "not-a-proposition";
    const lineValue = valueByLine.get(row.line);
    const value = lineValue?.value;
    const pass = form === "comparison" && value !== undefined && value.type !== "void"
      && (members.length === 1
        || (value.type === "seq" && value.items.length === members.length));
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
    if (!pass) {
      for (const member of members) {
        if (member.type !== "infix") continue;
        const app = applicationOf(member.left) ?? applicationOf(member.right);
        if (app !== undefined) failingHeads.add(app.head);
      }
      continue;
    }
    for (const member of members) {
    if (member.type !== "infix") continue;
    const app = applicationOf(member.left) ?? applicationOf(member.right);
    const birth = literalBirth(member.right) ?? literalBirth(member.left);
    if (app !== undefined && birth !== undefined) {
      const argBirths = app.args.map((a) => literalBirth(a) ?? "?");
      const seat = [...argBirths, birth].join(" -> ");
      const prior = observed.get(app.head);
      // Length bounds join at the smaller bound across
      // propositions (区切り4d): `f [1 2]` and `f [5 6 7]`
      // pin `[Int ~Int]@>=2`, not a conflict. A base
      // disagreement stays a named conflict, as before.
      const joined = prior === undefined ? seat : joinSeat(prior, seat);
      if (joined === undefined) {
        ledger.push(`${app.head}: tests pin conflicting seats ${prior} / ${seat} (open)`);
        conflicted.add(app.head);
      } else {
        const from = pinTests.get(app.head) ?? [];
        from.push(row.text);
        pinTests.set(app.head, from);
        observed.set(app.head, joined);
        observedMouths.set(app.head, argBirths.map((b) => (b === "?" ? undefined : assertedOfBirth(b))));
      }
    }
    }
  }

  const derived = new Map(deriveTypes(snSource, undefined, options?.imports).lines.map((l) => [l.name, printType(l.type)]));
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

  // AOT wiring: a pinned pattern mouth becomes an asserted
  // mouth kind in the header compileProgram consumes — the
  // test is the proposition, its literal births the axiom
  // surface, trusted exactly as a designer assertion is.
  // Emission requires the name covered, its guard branches
  // closed, no conflicting pins, and no failing test: an
  // open proposition asserts nothing. Scalar mouths have no
  // asserted surface in the compiler (it refuses them), so a
  // pinned scalar seat is carried untyped, named. A name
  // with no pin is likewise carried untyped, named above.
  const aotHeader = new Map<string, HeaderSig>();
  const openReasons = new Map<string, string[]>();
  const noteOpen = (name: string, reason: string): void => {
    const list = openReasons.get(name) ?? [];
    list.push(reason);
    openReasons.set(name, list);
    ledger.push(`${name}: ${reason}`);
  };
  for (const def of combinedDefs) {
    if (def.type !== "define") continue;
    const mouths = observedMouths.get(def.name);
    if (mouths === undefined) continue;
    const tree = unwrap(def.tree);
    const seatRows = tree.type === "lambda" ? tree.seats : undefined;
    const patternMouth = tree.type === "lambda" && tree.pattern !== undefined
      ? [true]
      : seatRows?.map((row) => row.type === "bracket");
    if (patternMouth === undefined) {
      noteOpen(def.name, "pinned seats, but no pattern mouth to assert on (carried untyped into AOT)");
      continue;
    }
    const asserted = mouths.map((kind, i) => (patternMouth[i] === true ? kind : undefined));
    if (asserted.every((kind) => kind === undefined)) {
      noteOpen(def.name, "pinned scalar seats have no asserted-mouth surface (carried untyped into AOT)");
      continue;
    }
    if (failingHeads.has(def.name) || conflicted.has(def.name) || uncovered.includes(def.name)
      || branchesOpen.some((b) => b.startsWith(`${def.name}:`))) {
      noteOpen(def.name, "pinned pattern mouth not asserted — proposition still open (carried untyped into AOT)");
      continue;
    }
    aotHeader.set(def.name, {
      fn: true,
      arity: patternMouth.length,
      assertedMouths: asserted,
    });
  }

  const pins: StPin[] = [...observed.entries()].map(([name, seat]) => ({
    name,
    seat,
    mouths: observedMouths.get(name) ?? [],
    arity: aotHeader.get(name)?.arity ?? (observedMouths.get(name)?.length ?? 0),
    tests: pinTests.get(name) ?? [],
    covered: covered.includes(name),
    branchesClosed: !branchesOpen.some((b) => b.startsWith(`${name}:`)),
    conflicted: conflicted.has(name),
    failingTest: failingHeads.has(name),
    asserted: aotHeader.has(name),
    openReasons: [
      ...(conflicted.has(name) ? ["tests pin conflicting seats (open)"] : []),
      ...(openReasons.get(name) ?? []),
    ],
    sourceHash: sourceHashOf(snSource, stSource),
  }));

  return { tests, seats, coverage: { covered, uncovered, branchesClosed, branchesOpen }, ledger, aotHeader, pins };
}
