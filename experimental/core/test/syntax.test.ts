import assert from "node:assert/strict";
import { test } from "node:test";

import { runProgram, SignSyntaxError } from "../src/syntax.js";

const PROGRAM = `
# 小さな図式
node a b c
f = a -買う-> b
g = b -届く-> c
direct = a -手に入る-> c
? f ; g == direct
f ; g == direct
? f ; g == direct
`;

test("a written diagram: query before and after declaring equality", () => {
  const { queries } = runProgram(PROGRAM);
  assert.equal(queries.length, 2);
  assert.equal(queries[0]?.kind, "equality");
  assert.equal(queries[1]?.kind, "equality");
  if (queries[0]?.kind === "equality" && queries[1]?.kind === "equality") {
    assert.equal(queries[0].equal, false);
    assert.equal(queries[1].equal, true);
  }
});

test("writing the same arrow again refers to the same arrow (interning)", () => {
  const { core } = runProgram(`
node a b
a -買う-> b
a -買う-> b
`);
  assert.equal(core.arrows().length, 1);
});

test("verb + object in brackets is one arrow, distinct from the bare verb", () => {
  const { core } = runProgram(`
node a b
a -[+]-> b
a -[+ 2]-> b
`);
  assert.equal(core.arrows().length, 2);
  assert.equal(core.arrows()[1]?.verb.object, "2");
});

test("inline arrows compose in one expression", () => {
  const { queries } = runProgram(`
node a b c
? a -買う-> b ; b -届く-> c == a -手に入る-> c
`);
  assert.equal(queries[0]?.kind, "equality");
  if (queries[0]?.kind === "equality") assert.equal(queries[0].equal, false);
});

test("_ is identity, read from its neighbour", () => {
  const { queries } = runProgram(`
node a b
f = a -買う-> b
? _ ; f == f
? f ; _ == f
`);
  for (const q of queries) {
    if (q.kind === "equality") assert.equal(q.equal, true);
  }
  assert.equal(queries.length, 2);
});

test("yoneda query reads an identifier from its arrows", () => {
  const { queries } = runProgram(`
node a b c
a -買う-> b
c -頼む-> b
b -届く-> c
? yoneda b
`);
  const q = queries[0];
  assert.equal(q?.kind, "yoneda");
  if (q?.kind === "yoneda") {
    assert.deepEqual(
      q.profile.incoming.map((x) => x.verb.head),
      ["買う", "頼む"],
    );
    assert.deepEqual(
      q.profile.outgoing.map((x) => x.verb.head),
      ["届く"],
    );
  }
});

test("unknown identifier name is refused with its line number", () => {
  assert.throws(
    () =>
      runProgram(`
node a
a -買う-> z
`),
    (error: unknown) => error instanceof SignSyntaxError && error.line === 3,
  );
});

test("mismatched composition in text is refused with its line number", () => {
  assert.throws(
    () =>
      runProgram(`
node a b c
f = a -買う-> b
g = c -届く-> a
? f ; g == f
`),
    (error: unknown) => error instanceof SignSyntaxError && error.line === 5,
  );
});

test("comments and blank lines are ignored; names keep core ids opaque", () => {
  const { nodes, core } = runProgram(`
# comment

node a b   # trailing comment
a -買う-> b
`);
  assert.equal(core.arrows().length, 1);
  assert.equal(typeof nodes.get("a"), "string");
});
