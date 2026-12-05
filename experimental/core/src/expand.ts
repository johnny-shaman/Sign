/* The loop -> down expansion (the designer's
 * procedure, 2026-12-06): the writer writes the
 * ordinary loop version of a computation; during
 * compilation the loop is expanded into the down
 * form — a tail-recursive definition — and the
 * existing machinery proceeds from there exactly
 * as it does for a hand-written down. The front's
 * source text is never rewritten: this pass runs
 * on the reader's rows, inside the compiled
 * stages only. The value stage does not consume
 * it — it evaluates the loop writing its own way,
 * and both readings are the same computation
 * (pinned by test/loop-expand.test.ts).
 *
 * The ordinary loop writing, in the front's
 * current notation (no new syntax), is the fold
 * idiom over a count sequence:
 *
 *   m   : [* 0,] [+ STEP,]
 *   acc : INIT (m ((0 ~ T) ' [1 ~ T]))~
 *   r   : [+] acc
 *
 * The count sequence (0 ~ T) ' [1 ~ T] has exactly
 * T terms for T >= 1 (the values 1..T), collapses
 * to the single term 1 at T = 1, and is void at
 * T = 0 — an empty slice answers void, never an
 * empty sequence — so the loop runs exactly T
 * steps, and at T = 0 the folded sequence is the
 * lone INIT. The map first erases each count term
 * ([* 0,]) and then adds the step ([+ STEP,]), so
 * the folded sequence is INIT, STEP, STEP, ... —
 * and the [+] fold over it is the accumulation
 * the down form performs one tail call at a time:
 *
 *   down : n a ?
 *       n = 0 : a
 *       down (n - 1) (a + STEP)
 *   r : down T INIT
 *
 * (When STEP is itself a + chain, the generated
 * row re-folds the chain onto the accumulator, so
 * the generated tree is the hand-written down's
 * own tree, not merely an equal one.)
 *
 * The helpers may also be factored through their
 * own definitions (a count definition, a steps
 * definition), and several fold definitions may
 * fold the same accumulator (the bench's
 * repetitions). The match is by reference
 * structure, never by name. Anything that does
 * not match the idiom exactly — or whose helper
 * definitions are referenced from anywhere else,
 * defined twice, or exported — is left untouched:
 * the pass is the identity on every program that
 * does not contain the idiom in its exact shape.
 */

import type { BlockBody, ReadRow, Tree } from "./syntax.js";

type DefineRow = Extract<ReadRow, { type: "define" }>;

/** A plain decimal integer literal's value. */
function intLiteral(tree: Tree): bigint | undefined {
  if (tree.type !== "literal" || !/^-?\d+$/.test(tree.text)) return undefined;
  try {
    return BigInt(tree.text);
  } catch {
    return undefined;
  }
}

/** One bracket layer off: in this language a
 *  bracket around one thing is that thing. */
function unwrapBracket(tree: Tree): Tree {
  return tree.type === "bracket" ? tree.inner : tree;
}

/** Structural equality of two trees (the count
 *  written twice in the idiom must be one count). */
function treeEqual(a: Tree, b: Tree): boolean {
  const canon = (v: unknown): string => {
    if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
    if (typeof v === "object" && v !== null) {
      const rec = v as Record<string, unknown>;
      return `{${Object.keys(rec)
        .sort()
        .map((k) => `${JSON.stringify(k)}:${canon(rec[k])}`)
        .join(",")}}`;
    }
    return JSON.stringify(v) ?? "undefined";
  };
  return canon(a) === canon(b);
}

/** Every name a tree mentions. (An over-approx-
 *  imation where binders are concerned — the safe
 *  direction for this pass's hygiene checks.) */
function collectNames(tree: Tree, out: Set<string>): void {
  if (tree.type === "name") out.add(tree.text);
  for (const v of Object.values(tree)) {
    if (Array.isArray(v)) {
      for (const item of v) {
        if (typeof item === "object" && item !== null) collectNames(item as Tree, out);
      }
    } else if (typeof v === "object" && v !== null) {
      collectNames(v as Tree, out);
    }
  }
}

const nameTree = (text: string): Tree => ({ type: "name", text });
const literalTree = (text: string): Tree => ({ type: "literal", text });
const infixTree = (op: string, opName: string, left: Tree, right: Tree): Tree => ({
  type: "infix",
  op,
  opName,
  left,
  right,
});

/** The fold definition's target: a definition whose
 *  body is `[+] acc` for a bare accumulator name. */
function foldTarget(tree: Tree): string | undefined {
  if (tree.type !== "apply") return undefined;
  const fn = unwrapBracket(tree.fn);
  if (fn.type !== "pointfree" || fn.op !== "+" || fn.args.length !== 0) return undefined;
  return tree.arg.type === "name" ? tree.arg.text : undefined;
}

/** The count expression: `(0 ~ T) ' [1 ~ T]` — the
 *  range 0..T read at the indices 1..T. Both counts
 *  must be the same tree. Returns the count tree. */
function matchCount(tree: Tree): Tree | undefined {
  if (tree.type !== "infix" || tree.op !== "'") return undefined;
  const lo = unwrapBracket(tree.left);
  const hi = unwrapBracket(tree.right);
  if (lo.type !== "infix" || lo.op !== "~") return undefined;
  if (hi.type !== "infix" || hi.op !== "~") return undefined;
  if (intLiteral(lo.left) !== 0n) return undefined;
  if (intLiteral(hi.left) !== 1n) return undefined;
  return treeEqual(lo.right, hi.right) ? lo.right : undefined;
}

/** The step map: a composition of exactly two
 *  ,map stages — first an erasing [* 0,] (either
 *  side: term * 0 and 0 * term both erase), then
 *  an adding [+ STEP,]. Returns the step tree. */
function matchStepMap(tree: Tree): Tree | undefined {
  if (tree.type !== "compose" || tree.stages.length !== 2) return undefined;
  const s1 = unwrapBracket(tree.stages[0] as Tree);
  const s2 = unwrapBracket(tree.stages[1] as Tree);
  if (s1.type !== "marked" || !s1.marks.includes(",map")) return undefined;
  if (s2.type !== "marked" || !s2.marks.includes(",map")) return undefined;
  const erase = s1.core;
  if (erase.type !== "pointfree" || erase.op !== "*" || erase.args.length !== 1) return undefined;
  if (intLiteral(erase.args[0] as Tree) !== 0n) return undefined;
  const add = s2.core;
  if (add.type !== "pointfree" || add.op !== "+" || add.args.length !== 1) return undefined;
  return unwrapBracket(add.args[0] as Tree);
}

/** a + STEP with STEP's own + chain re-folded onto
 *  the accumulator, so a chain step generates the
 *  hand-written down's row tree exactly. */
function stepApplication(acc: Tree, step: Tree): Tree {
  if (step.type === "infix" && step.op === "+") {
    const operands: Tree[] = [];
    const flatten = (t: Tree): void => {
      if (t.type === "infix" && t.op === "+") {
        flatten(t.left);
        flatten(t.right);
      } else operands.push(t);
    };
    flatten(step);
    let out = acc;
    for (const operand of operands) out = infixTree("+", "add", out, operand);
    return out;
  }
  return infixTree("+", "add", acc, step);
}

interface LoopPlan {
  /** Definitions removed: accumulator, map, and
   *  the optional steps / count definitions. */
  readonly helpers: readonly DefineRow[];
  /** Fold definitions rewritten into calls. */
  readonly folds: readonly DefineRow[];
  readonly count: Tree;
  readonly init: Tree;
  readonly step: Tree;
  /** The definition whose tree holds the count
   *  get, and the count argument's tree as written
   *  in it (the whole tree, for a count definition)
   *  — the site a surrogate rewrite replaces. */
  readonly countHolder: DefineRow;
  readonly countArg: Tree;
  /** The factored helpers' names, when the
   *  writing factors them out. */
  readonly stepsName?: string;
  readonly cntName?: string;
}

/** Match every loop idiom in the rows: the plans
 *  the expansion rewrites from, and the analysis
 *  the type stage reads the constellations from.
 *  A plan is claimed only when its helpers are
 *  claimed by no other plan. */
function matchLoopPlans(rows: readonly ReadRow[]): LoopPlan[] {
  const defineRows = rows.filter((r): r is DefineRow => r.type === "define");
  const firstDef = new Map<string, DefineRow>();
  const defCount = new Map<string, number>();
  for (const r of defineRows) {
    defCount.set(r.name, (defCount.get(r.name) ?? 0) + 1);
    if (!firstDef.has(r.name)) firstDef.set(r.name, r);
  }
  const refsOf = new Map<ReadRow, Set<string>>();
  for (const r of rows) {
    const names = new Set<string>();
    collectNames(r.tree, names);
    refsOf.set(r, names);
  }
  const definedOnce = (name: string): DefineRow | undefined =>
    defCount.get(name) === 1 ? firstDef.get(name) : undefined;

  // Fold definitions grouped by the accumulator
  // they fold: several repetitions may fold one
  // accumulator.
  const foldsByAcc = new Map<string, DefineRow[]>();
  for (const r of defineRows) {
    const acc = foldTarget(r.tree);
    if (acc === undefined) continue;
    const group = foldsByAcc.get(acc) ?? [];
    group.push(r);
    foldsByAcc.set(acc, group);
  }

  const matchPlan = (accName: string, folds: DefineRow[]): LoopPlan | undefined => {
    const accRow = definedOnce(accName);
    if (accRow === undefined || accRow.exportLevel !== undefined) return undefined;
    for (const f of folds) {
      if (defCount.get(f.name) !== 1 || f.name === accName) return undefined;
    }
    // acc : INIT (steps)~
    const accTree = accRow.tree;
    if (accTree.type !== "construct" || accTree.items.length !== 2) return undefined;
    const init = accTree.items[0] as Tree;
    const spread = accTree.items[1] as Tree;
    if (spread.type !== "marked" || !spread.marks.includes("_~")) return undefined;

    // The spread thing is the map applied to the
    // count — written inline, or factored through
    // a steps definition.
    let mapName: string | undefined;
    let countArg: Tree | undefined;
    let stepsRow: DefineRow | undefined;
    const core = spread.core;
    const applyOf = (t: Tree): { fn: Tree; arg: Tree } | undefined =>
      t.type === "apply" ? { fn: t.fn, arg: t.arg } : undefined;
    const direct = applyOf(core) ?? (core.type === "bracket" ? applyOf(core.inner) : undefined);
    if (direct !== undefined && direct.fn.type === "name") {
      mapName = direct.fn.text;
      countArg = direct.arg;
    } else if (core.type === "name") {
      stepsRow = definedOnce(core.text);
      if (stepsRow === undefined || stepsRow.exportLevel !== undefined) return undefined;
      const call = applyOf(stepsRow.tree);
      if (call === undefined || call.fn.type !== "name") return undefined;
      mapName = call.fn.text;
      countArg = call.arg;
    }
    if (mapName === undefined || countArg === undefined) return undefined;

    // The count — written inline as the get, or
    // factored through a count definition. The
    // site is where the get stands as written:
    // in this definition's tree (or the steps
    // definition's), or the count definition's
    // own tree.
    let count: Tree | undefined;
    let cntRow: DefineRow | undefined;
    let countHolder: DefineRow = stepsRow ?? accRow;
    let countSite: Tree = countArg;
    count = matchCount(countArg) ?? (countArg.type === "bracket" ? matchCount(countArg.inner) : undefined);
    if (count === undefined && countArg.type === "name") {
      cntRow = definedOnce(countArg.text);
      if (cntRow === undefined || cntRow.exportLevel !== undefined) return undefined;
      count = matchCount(cntRow.tree);
      countHolder = cntRow;
      countSite = cntRow.tree;
    }
    if (count === undefined) return undefined;

    const mapRow = definedOnce(mapName);
    if (mapRow === undefined || mapRow.exportLevel !== undefined) return undefined;
    const step = matchStepMap(mapRow.tree);
    if (step === undefined) return undefined;

    const helpers: DefineRow[] = [accRow, mapRow];
    if (stepsRow !== undefined) helpers.push(stepsRow);
    if (cntRow !== undefined) helpers.push(cntRow);
    const helperNames = new Set(helpers.map((h) => h.name));
    if (helperNames.size !== helpers.length) return undefined;
    for (const f of folds) if (helperNames.has(f.name)) return undefined;

    // Hygiene: no row outside the constellation
    // may mention a helper name — the helpers are
    // removed, so any outside mention would dangle.
    const constellation = new Set<ReadRow>([...helpers, ...folds]);
    for (const r of rows) {
      if (constellation.has(r)) continue;
      for (const n of refsOf.get(r) ?? []) {
        if (helperNames.has(n)) return undefined;
      }
    }
    // The trees that move into the generated
    // definition and the calls must not mention a
    // helper either.
    for (const moved of [count, init, step]) {
      const names = new Set<string>();
      collectNames(moved, names);
      for (const n of names) if (helperNames.has(n)) return undefined;
    }
    return {
      helpers,
      folds,
      count,
      init,
      step,
      countHolder,
      countArg: countSite,
      ...(stepsRow !== undefined ? { stepsName: stepsRow.name } : {}),
      ...(cntRow !== undefined ? { cntName: cntRow.name } : {}),
    };
  };

  const plans: LoopPlan[] = [];
  const claimed = new Set<ReadRow>();
  for (const [accName, folds] of foldsByAcc) {
    const plan = matchPlan(accName, folds);
    if (plan === undefined) continue;
    if (plan.helpers.some((h) => claimed.has(h))) continue;
    for (const h of plan.helpers) claimed.add(h);
    plans.push(plan);
  }
  return plans;
}

/**
 * Rewrite every loop idiom in the rows into a
 * generated down definition plus its calls.
 * `reserved` names (a header's keys, when the
 * caller has one) are avoided for the generated
 * names alongside every name the program defines
 * or mentions. Returns the input unchanged when
 * no idiom matches.
 */
export function expandLoopRows(
  rows: readonly ReadRow[],
  reserved?: ReadonlySet<string>,
): readonly ReadRow[] {
  const plans = matchLoopPlans(rows);
  if (plans.length === 0) return rows;

  // Fresh names for the generated definitions and
  // their mouths, avoiding every name the program
  // defines or mentions and the caller's reserved
  // set, so nothing the generated body says can be
  // shadowed or captured.
  const firstDef = new Map<string, DefineRow>();
  for (const r of rows) {
    if (r.type === "define" && !firstDef.has(r.name)) firstDef.set(r.name, r);
  }
  const refsOf = new Map<ReadRow, Set<string>>();
  for (const r of rows) {
    const names = new Set<string>();
    collectNames(r.tree, names);
    refsOf.set(r, names);
  }
  const used = new Set<string>([...firstDef.keys(), ...(reserved ?? [])]);
  for (const s of refsOf.values()) for (const n of s) used.add(n);
  const fresh = (base: string): string => {
    if (!used.has(base)) {
      used.add(base);
      return base;
    }
    for (let i = 1; ; i++) {
      const candidate = `${base}${i}`;
      if (!used.has(candidate)) {
        used.add(candidate);
        return candidate;
      }
    }
  };

  const drop = new Set<ReadRow>();
  const insertAt = new Map<ReadRow, DefineRow>();
  const replace = new Map<ReadRow, DefineRow>();
  for (const plan of plans) {
    const fnName = fresh("down");
    const stepNames = new Set<string>();
    collectNames(plan.step, stepNames);
    const nName = freshParam("n", stepNames, used);
    const aName = freshParam("a", stepNames, used);
    const line = plan.helpers[0]?.line ?? 0;
    const body: BlockBody = {
      type: "block",
      rows: [
        {
          type: "branch",
          line,
          cond: infixTree("=", "assign_equal", nameTree(nName), literalTree("0")),
          value: nameTree(aName),
        },
        {
          type: "row",
          line,
          tree: {
            type: "apply",
            fn: {
              type: "apply",
              fn: nameTree(fnName),
              arg: {
                type: "bracket",
                inner: infixTree("-", "sub", nameTree(nName), literalTree("1")),
              },
            },
            arg: { type: "bracket", inner: stepApplication(nameTree(aName), plan.step) },
          },
        },
      ],
    };
    const generated: DefineRow = {
      type: "define",
      line,
      text: `${fnName}: ${nName} ${aName}?`,
      name: fnName,
      tree: { type: "lambda", params: [nName, aName], body },
      kind: "L",
    };
    for (const h of plan.helpers) drop.add(h);
    insertAt.set(plan.helpers[0] as DefineRow, generated);
    for (const f of plan.folds) {
      replace.set(f, {
        ...f,
        tree: {
          type: "apply",
          fn: { type: "apply", fn: nameTree(fnName), arg: plan.count },
          arg: plan.init,
        },
      });
    }
  }

  const out: ReadRow[] = [];
  for (const r of rows) {
    const gen = insertAt.get(r as DefineRow);
    if (gen !== undefined) out.push(gen);
    if (drop.has(r)) continue;
    out.push(replace.get(r as DefineRow) ?? r);
  }
  return out;
}

/** One loop constellation, as the type stage
 *  reads it: the definitions the idiom is made of
 *  and the trees that move. The accumulator and
 *  the map are always present; the steps and
 *  count definitions only in the factored writing. */
export interface LoopConstellation {
  readonly accName: string;
  readonly mapName: string;
  readonly stepsName?: string;
  readonly cntName?: string;
  /** The definitions that fold the accumulator —
   *  the writings that run the loop. */
  readonly foldNames: readonly string[];
  readonly count: Tree;
  readonly init: Tree;
  readonly step: Tree;
}

/** The loop constellations in the rows — the same
 *  match the expansion rewrites from, stated as
 *  names and trees for a consumer that measures
 *  rather than compiles. */
export function loopConstellations(rows: readonly ReadRow[]): readonly LoopConstellation[] {
  return matchLoopPlans(rows).map((plan) => ({
    accName: (plan.helpers[0] as DefineRow).name,
    mapName: (plan.helpers[1] as DefineRow).name,
    ...(plan.stepsName !== undefined ? { stepsName: plan.stepsName } : {}),
    ...(plan.cntName !== undefined ? { cntName: plan.cntName } : {}),
    foldNames: plan.folds.map((f) => f.name),
    count: plan.count,
    init: plan.init,
    step: plan.step,
  }));
}

/** The statically-determined value of a count
 *  tree, when it is one: a decimal integer literal,
 *  or a name chain resolving through definitions
 *  (`resolveName` gives a name's definition tree,
 *  first definition wins) to one. Anything else —
 *  a parameter, a computed expression, an input, a
 *  cycle — is not statically determined, and the
 *  answer is undefined: the count stays open. */
export function staticCountOf(
  tree: Tree,
  resolveName: (name: string) => Tree | undefined,
): bigint | undefined {
  const seen = new Set<string>();
  let t: Tree = tree;
  for (;;) {
    if (t.type === "bracket") {
      t = t.inner;
      continue;
    }
    if (t.type === "literal") return intLiteral(t);
    if (t.type === "name") {
      if (seen.has(t.text)) return undefined;
      seen.add(t.text);
      const next = resolveName(t.text);
      if (next === undefined) return undefined;
      t = next;
      continue;
    }
    return undefined;
  }
}

/** A tree with every subtree structurally equal
 *  to `target` replaced — the generic rebuild the
 *  surrogate rewrite walks a definition with. */
function replaceSubtree(tree: Tree, target: Tree, replacement: Tree): Tree {
  if (treeEqual(tree, target)) return replacement;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(tree)) {
    if (Array.isArray(v)) {
      out[k] = v.map((item) =>
        typeof item === "object" && item !== null
          ? replaceSubtree(item as Tree, target, replacement)
          : item,
      );
    } else if (typeof v === "object" && v !== null) {
      out[k] = replaceSubtree(v as Tree, target, replacement);
    } else {
      out[k] = v;
    }
  }
  return out as unknown as Tree;
}

/** The rows with every statically-determined loop
 *  count replaced by a small one — the surrogate
 *  the type stage measures a loop writing by, so
 *  measuring never materializes the count
 *  sequence. Only the count inside the count get
 *  is replaced (both of its written places); a
 *  definition the count is factored through keeps
 *  its own value for every other use. Rows of
 *  constellations whose count is not statically
 *  determined, and all other rows, are returned
 *  as they stand. */
export function loopSurrogateRows(
  rows: readonly ReadRow[],
  resolveName: (name: string) => Tree | undefined,
  smallCount: bigint,
): readonly ReadRow[] {
  const lit: Tree = { type: "literal", text: smallCount.toString() };
  const replaced = new Map<ReadRow, ReadRow>();
  for (const plan of matchLoopPlans(rows)) {
    const n = staticCountOf(plan.count, resolveName);
    if (n === undefined || n < 0n) continue;
    const arg = plan.countArg;
    const get = arg.type === "bracket" ? arg.inner : arg;
    if (get.type !== "infix" || get.op !== "'") continue;
    // The get's sides may themselves be bracketed
    // (the reader brackets a parenthesized range);
    // the rebuild unwraps them as matchCount does
    // and puts the brackets back as written.
    const loSide = get.left;
    const hiSide = get.right;
    const lo = loSide.type === "bracket" ? loSide.inner : loSide;
    const hi = hiSide.type === "bracket" ? hiSide.inner : hiSide;
    if (lo.type !== "infix" || lo.op !== "~" || hi.type !== "infix" || hi.op !== "~") continue;
    const newLo: Tree = { ...lo, right: lit };
    const newHi: Tree = { ...hi, right: lit };
    const newGet: Tree = {
      ...get,
      left: loSide.type === "bracket" ? { ...loSide, inner: newLo } : newLo,
      right: hiSide.type === "bracket" ? { ...hiSide, inner: newHi } : newHi,
    };
    const replacement: Tree = arg.type === "bracket" ? { type: "bracket", inner: newGet } : newGet;
    const holder = plan.countHolder;
    replaced.set(holder, { ...holder, tree: replaceSubtree(holder.tree, arg, replacement) });
  }
  if (replaced.size === 0) return rows;
  return rows.map((r) => replaced.get(r) ?? r);
}

/** A mouth name for the generated definition: the
 *  designer's own spelling when it cannot be
 *  captured — not a defined name, not reserved,
 *  and not a name the step tree reads (the step
 *  moves inside the generated body, where a mouth
 *  of the same name would shadow the reading). */
function freshParam(base: string, stepNames: ReadonlySet<string>, used: Set<string>): string {
  const blocked = (candidate: string): boolean => used.has(candidate) || stepNames.has(candidate);
  if (!blocked(base)) {
    used.add(base);
    return base;
  }
  for (let i = 1; ; i++) {
    const candidate = `${base}${i}`;
    if (!blocked(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
}
