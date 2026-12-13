import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { evaluateProgram, printValue } from "../src/evaluate.js";
import { OPERATOR_TABLE } from "../src/operators.js";
import { printTree, readProgram } from "../src/syntax.js";

function lineValues(source: string): string[] {
  const { values } = evaluateProgram(source);
  return values
    .filter((v) => !v.text.includes(" : "))
    .map((v) => (v.notYet !== undefined ? "not-yet" : printValue(v.value as never)));
}

test("operators.sn is the table's home: generated table matches the structure", () => {
  const src = readFileSync(new URL("../../lib/operators.sn", import.meta.url), "utf8");
  // The structure itself reads and answers as Sign data.
  assert.deepEqual(
    lineValues(`${src}\n(operators ' add) ' tier\n(operators ' add) ' spelling`).slice(-2),
    ["14", "`+`"],
  );
  // Parse the structure's fields independently and check
  // the generated table row by row, so the two cannot drift.
  const rows: Record<string, string | number>[] = [];
  let current: Record<string, string | number> | undefined;
  for (const line of src.split(/\r?\n/u)) {
    const field = /^ {2}([A-Za-z_][A-Za-z0-9_]*):$/u.exec(line);
    if (field !== null) {
      current = { arrow: field[1] as string };
      rows.push(current);
      continue;
    }
    const kv = /^ {4}([A-Za-z_][A-Za-z0-9_]*): (.+)$/u.exec(line);
    if (kv !== null && current !== undefined) {
      const raw = (kv[2] as string).trim();
      current[kv[1] as string] = raw.startsWith("`") ? raw.slice(1, -1) : Number(raw);
    }
  }
  assert.equal(rows.length, OPERATOR_TABLE.length);
  rows.forEach((row, i) => {
    const table = OPERATOR_TABLE[i] as (typeof OPERATOR_TABLE)[number];
    assert.equal(row["spelling"], table.spelling);
    assert.equal(row["tier"], table.tier);
    assert.equal(row["assoc"], table.assoc);
    assert.equal(row["arrow"], table.arrow);
    assert.equal(row["chain"] === 1, table.chain);
    assert.equal(row["plain"] === 1, table.plain);
    assert.equal(row["range"] === 1, table.range);
    assert.equal(row["code"], table.code);
  });
});

test("reading identity: tiers and chains read as before the separation", () => {
  const read = (src: string): string =>
    readProgram(src).rows.map((r) => printTree(r.tree)).join(" | ");
  assert.equal(read("1 + 2 * 3"), "(add 1 (mul 2 3))");
  assert.equal(read("2 ^ 3 ^ 2"), "(pow 2 (pow 3 2))");
  assert.equal(read("a = b = c"), "(assign_equal a (assign_equal b c))");
  assert.deepEqual(lineValues("1 + 2 * 3\n[+ 2] [* 3] 5"), ["7", "21"]);
});

test("overload: definition before the load declaration wins, point-free is the named arrow", () => {
  const src = [
    "plus : x y? x + y",
    "add : x y? plus x (0 - y)",
    "`operators.sn`@~",
    "10 + 3",
    "f : [+ 3]",
    "f 10",
    "plus 10 3",
    "add 10 3",
  ].join("\n");
  assert.deepEqual(lineValues(src), ["7", "7", "13", "7"]);
});

test("no load declaration: table auto-loads, an `add` definition is just a name", () => {
  const src = ["add : x y? x - y", "10 + 3", "add 10 3"].join("\n");
  assert.deepEqual(lineValues(src), ["13", "7"]);
});

test("definition after the load declaration does not overload", () => {
  const src = ["`operators.sn`@~", "add : x y? x - y", "10 + 3"].join("\n");
  assert.deepEqual(lineValues(src), ["13"]);
});

test("mini opCodes live in the table: parser.sn codes match the rows it reads", () => {
  const parser = readFileSync(new URL("../../selfhost/parser.sn", import.meta.url), "utf8");
  const numbers = new Set([...parser.matchAll(/\b[0-9]+\b/gu)].map((m) => Number(m[0])));
  // The arrows mini parser.sn reads as operators (no pow,
  // bit family, or @ in mini yet): each row's code must
  // stand in parser.sn, so table and mini cannot drift.
  const miniArrows = [
    "define", "lambda", "output", "or", "and", "equal", "xnot_equal",
    "product", "range_arithmetic", "range_arithmetic_rev",
    "range_geometric", "range_geometric_rev", "range_power", "range",
    "less", "less_equal", "assign_equal", "not_equal", "more_equal",
    "more", "add", "sub", "mul", "div", "mod", "get_prop",
  ];
  for (const arrow of miniArrows) {
    const row = OPERATOR_TABLE.find((r) => r.arrow === arrow);
    assert.ok(row !== undefined, arrow);
    assert.ok(numbers.has(row.code), `${arrow} code ${row.code} stands in parser.sn`);
  }
});

test("tier replacement: partial operators structure before the load declaration", () => {
  const src = [
    "f : x ? x + 2 * 3",
    "operators:",
    "  add:",
    "    tier: 15",
    "  mul:",
    "    tier: 14",
    "`operators.sn`@~",
    "f 1",
    "1 + 2 * 3",
  ].join("\n");
  // Before the declaration the ordinary reading stands
  // (f grabs it); after it, add binds stronger than mul.
  assert.deepEqual(lineValues(src).slice(-2), ["7", "9"]);
  // No declaration, or a definition after it: ordinary.
  const noDecl = src.replace("`operators.sn`@~\n", "");
  assert.deepEqual(lineValues(noDecl).slice(-1), ["7"]);
});

test("assoc replacement: sub right, pow left", () => {
  const src = [
    "operators:",
    "  sub:",
    "    assoc: `right`",
    "  pow:",
    "    assoc: `left`",
    "`operators.sn`@~",
    "10 - 3 - 2",
    "2 ^ 3 ^ 2",
  ].join("\n");
  assert.deepEqual(lineValues(src).slice(-2), ["9", "64"]);
});

test("tier/assoc replacement refuses core, chain, and loose tiers by name", () => {
  const attempt = (row: string, kv: string): string => [
    "operators:",
    `  ${row}:`,
    `    ${kv}`,
    "`operators.sn`@~",
    "1",
  ].join("\n");
  assert.throws(() => lineValues(attempt("define", "tier: 15")), /cannot move define/);
  assert.throws(() => lineValues(attempt("equal", "assoc: `right`")), /cannot move equal/);
  assert.throws(() => lineValues(attempt("range", "tier: 15")), /cannot move range/);
  assert.throws(() => lineValues(attempt("add", "tier: 11")), /must stay tight/);
  assert.throws(() => lineValues(attempt("add", "assoc: `sideways`")), /must be `left` or `right`/);
  assert.throws(() => lineValues(attempt("nope", "tier: 15")), /names no operator arrow/);
});
