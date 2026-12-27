import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { evaluateProgram, printValue } from "../src/evaluate.js";
import { readProgram, type PatternElem, type Tree } from "../src/syntax.js";
import { runStTest } from "../src/sttest.js";

/**
 * The self-hosted interpreter (selfhost/interp.sn) runs the
 * same *.st propositions as the TS interpreter. The tree
 * encoding is cons lists (Lisp memory model); the encoder
 * here is the reader's seat, still TS — named limit.
 */
const INTERP = readFileSync(new URL("../../selfhost/interp.sn", import.meta.url), "utf8");

const OPS: Record<string, number> = {
  "+": 1, "-": 2, "*": 3, "/": 4, "%": 5,
  "<": 10, "<=": 11, "=": 12, "!=": 13, ">=": 14, ">": 15,
  "==": 16, "&": 20, "|": 21, "'": 30,
};

function encode(sn: string, st: string): { defs: string; props: string; ids: Map<string, number> } {
  const ids = new Map<string, number>();
  const id = (name: string): number => {
    let n = ids.get(name);
    if (n === undefined) { n = ids.size + 1; ids.set(name, n); }
    return n;
  };
  const pat = (elems: readonly PatternElem[]): string =>
    `[${elems.map((e) => e.type === "name" ? `[0, ${id(e.name)}]`
      : e.type === "spread" ? `[1, ${id(e.name)}]`
      : `[2, ${pat(e.elems)}]`).join(" ")}]`;
  const enc = (t: Tree): string => {
    switch (t.type) {
      case "literal": return `[1, ${Number(t.text)}]`;
      case "name": return `[2, ${id(t.text)}]`;
      case "apply": return `[3, ${enc(t.fn)}, ${enc(t.arg)}]`;
      case "infix": return `[4, ${OPS[t.op] ?? 0}, ${enc(t.left)}, ${enc(t.right)}]`;
      case "lambda": {
        const body = t.body.type === "block"
          ? `[10, [${t.body.rows.map((r) => r.type === "branch"
              ? `[${enc(r.cond)}, ${r.value.type === "block" ? enc({ type: "lambda", params: [], body: r.value } as Tree).replace("[5, [] ", "[10, ").slice(0, -1) : enc(r.value)}]`
              : `[0, ${enc(r.tree)}]`).join(" ")}]]`
          : enc(t.body);
        return t.pattern !== undefined
          ? `[9, ${pat(t.pattern)}, ${body}]`
          : `[5, [${t.params.map(id).join(" ")}], ${body}]`;
      }
      case "construct": return `[6, [${t.items.map(enc).join(" ")}]]`;
      case "product": return `[11, [${t.items.map(enc).join(" ")}]]`;
      case "bracket": return `[7, ${enc(t.inner)}]`;
      case "void": return "[8]";
      default: throw new Error(`encoder: unhandled tree ${t.type} (named limit)`);
    }
  };
  // Read combined: application (construct) resolves to apply
  // only with the definitions' arities in scope, as in sttest.
  const rows = readProgram(`${sn}\n${st}`).rows;
  const defRows = rows.filter((r) => r.type === "define");
  const defs = `[${defRows.map((r) => r.type === "define" ? `[${id(r.name)}, ${enc(r.tree)}]` : "").join(" ")}]`;
  const propRows = rows.filter((r) => r.type === "line");
  const props = `[${propRows.map((r) => r.type === "line" ? enc(r.tree) : "").join(" ")}]`;
  return { defs, props, ids };
}

function runSelfHosted(sn: string, st: string): string {
  const { defs, props } = encode(sn, st);
  const src = `${INTERP}\nd : ${defs}\np : ${props}\nrunSt d p`;
  const header = new Map(Object.entries({
    idL: 1, get00: 1, cons: 2, cons1: 2,
    consP: 2, appSLive: 3, appS: 2, restOrEmpty: 1,
    lkEnvStep: 2, lkEnvP: 2, lkEnv: 2, lkDefStep: 2,
    lkDefP: 2, lkDef: 2, present: 1, eqItemsStep: 2,
    eqItemsP: 2, eqVal: 2, eqItems: 2, arith: 3,
    cmp: 3, cmpV: 3, headOrVoid: 1, subItems: 1,
    subItemsHead: 1, spreadFirstValue: 1, spreadFirstLive: 1, restValue: 1,
    bindPatStep: 4, bindPatSpread: 4, bindPatI: 4, bindPatP: 3,
    bindPat: 3, isFnVal: 1, openMouth: 1, openMouthParams: 1,
    fedOr: 2, itemsOf: 1, spreadGo: 2, pushResultLive: 3,
    pushResult: 3, rowStepGateLive: 2, rowStepGate: 2, rowStepFeed: 4,
    rowStepStack: 3, rowStep: 4, feedSpread: 4, feedSpreadStep: 4,
    rowStepTree: 5, revGo: 2, revList: 1, finishSingle: 3,
    finishLive: 3, finishStack: 3, finishRowP: 3, finishRow: 3,
    rowFoldStep: 7, rowFoldNext: 6, rowFold: 6, filterLiveStep: 1,
    filterLive: 1, filterStandingStep: 1, filterStanding: 1, prodStandingStep: 1,
    prodStanding: 1, prodLiveStep: 1, prodLive: 1, productOfP: 1,
    productOf: 1, applyOrStackPresent: 3, applyOrStackLive: 3, applyOrStackP: 3,
    applyOrStack: 3, applyOrStackTree: 4, evItemsP: 3, evItems: 3,
    evBlockRow: 3, evBlock: 3, evAndP: 3, evAnd: 3,
    evOrP: 3, evOr: 3, getItemHead: 1, getItemP: 2,
    getItem: 2, evGetValue: 2, evInfixP: 3, evInfix: 3,
    patItems: 1, applyLambdaSeat: 3, applyLambda: 3, applyValP: 3,
    applyVal: 3, evP: 3, ev: 3, evBracketWrapLive: 1,
    evBracketWrap: 1, evBracketSingle: 4, evBracketInner: 3, birthOf: 1,
    appChain: 1, birthsOfP: 1, birthsOf: 1, pinOf: 1,
    runProp2: 2, runProp: 2, runStLive: 2, runSt: 2,
  }).map(([name, arity]) => [name, { fn: true, arity }]));
  const values = evaluateProgram(src, { header }).values;
  const last = values[values.length - 1];
  assert.equal(last?.notYet, undefined);
  return printValue(last?.value as never);
}

const SN = [
  "fib : n ? (n < 2 & n) | (fib (n - 1)) + (fib (n - 2))",
  "sum : [x] ? x",
  "clamp : n ? ((n < 0) & 0) | (((n > 9) & 9) | n)",
].join("\n");
const ST = ["fib 10 == 55", "fib 10 == 54", "fib 0 == 0", "clamp -3 == 0"].join("\n");

test("interp.sn: *.st propositions agree with the TS interpreter", () => {
  const ts = runStTest(SN, ST);
  assert.deepEqual(ts.tests.map((t) => t.pass), [true, false, true, true]);
  // [pass value pin] per proposition; value [0 n] / [2]=!_ ;
  // pin [headId births... returnBirth], 1=Int 2=[Int ~Int].
  // The result list is flat (adjacent vessels concatenate,
  // 2026-12-25 ruling): each proposition's [pass value pin]
  // stands as one element of the flat result row.
  assert.equal(
    runSelfHosted(SN, ST),
    "[1 [0 55] [1 1 1]] [0 2 [1 1 1]] [1 [0 0] [1 1 1]] [1 [0 0] [5 1 1]]",
  );
});

test("interp.sn: observed pins match sttest seats feeding AOT", () => {
  const ts = runStTest(SN, ST);
  // fib pin [1 1 1] = Int -> Int; sum pin [2 2 1] =
  // [Int ~Int] -> Int, with the observed length bound
  // on the TS seat since 区切り4d (the selfhost pin
  // states the vessel shape; pin-length-seat-selfhost-
  // parity is the named open for the bound itself).
  assert.equal(ts.seats.find((s) => s.name === "fib")?.observed, "Int -> Int");
  assert.equal(runStTest(SN, "sum [3] == 3").seats.find((s) => s.name === "sum")?.observed, "[Int ~Int]@>=1 -> Int");
  // The AOT header the existing wiring consumes asserts sum's
  // pattern mouth; the self-hosted pin states the same seat.
  assert.deepEqual(runStTest(SN, "sum [3] == 3").aotHeader.get("sum")?.assertedMouths, [{ t: "record", elem: { t: "scalar" } }]);
});
