import assert from "node:assert/strict";
import { test } from "node:test";

import {
  checkForthPins, forthBytes, forthWords, lispApplySeats, lispSize,
  runForth, runLisp, SNIR_WORD_NAMES, SNIR_WORDS,
  type ForthProgram, type Node, type Seat, type Word,
} from "../src/snir.js";

// Same program both forms:
//   f : [x ~xs] ?  xs present: x + (f xs)   else x      (sum)
//   h : [~rows] ?  (f (rows ' 0)) + (f (rows ' 1))     (list of lists)
//   main  : emit (f [1 2 3]) + 10                       (= 16, io [6])
//   main2 : h [[1 2] [3 4]]                             (= 10)
//   main3 : 7 + !_                                       (= 7, survival)

// ---- Lisp form (tree, interp.sn shape) ----
const lit = (n: number): Node => [1, n];
const name = (s: string): Node => [2, s];
const app = (f: Node, a: Node): Node => [3, f, a];
const infix = (op: string, l: Node, r: Node): Node => [4, op, l, r];
const list = (...items: Node[]): Node => [6, items];

const lispDefs = new Map<string, Node>([
  ["f", [9, ["x", "~xs"], [10, [
    [infix("present", infix("'", name("xs"), lit(0)), lit(0)),
      infix("+", name("x"), app(name("f"), name("xs")))],
    [0, name("x")],
  ]]]],
  ["h", [9, ["~rows"],
    infix("+",
      app(name("f"), infix("'", name("rows"), lit(0))),
      app(name("f"), infix("'", name("rows"), lit(1))))]],
]);
const lispMain: Node =
  infix("+", [12, app(name("f"), list(lit(1), lit(2), lit(3)))], lit(10));
const lispMain2: Node =
  app(name("h"), list(list(lit(1), lit(2)), list(lit(3), lit(4))));
// 7 + !_ : void literal is a name with no definition in this cell.
const lispMain3: Node = infix("+", lit(7), name("gone"));

// ---- Forth form (flat word stream) ----
// f: DUP TAIL EMPTY JZ rec / HEAD RET / rec: DUP HEAD SWAP TAIL CALL f ADD RET
const forthF: ForthProgram["defs"] = new Map([
  ["f", [
    ["DUP"], ["TAIL"], ["EMPTY"], ["JZ", 6],
    ["HEAD"], ["RET"],
    ["DUP"], ["HEAD"], ["SWAP"], ["TAIL"], ["CALL", "f"], ["ADD"], ["RET"],
  ]],
  // h: DUP HEAD CALL f SWAP TAIL HEAD CALL f ADD RET
  ["h", [
    ["DUP"], ["HEAD"], ["CALL", "f"],
    ["SWAP"], ["TAIL"], ["HEAD"], ["CALL", "f"], ["ADD"], ["RET"],
  ]],
]);
const forthMain: ForthProgram = {
  defs: forthF,
  words: [
    ["LIT", 1], ["LIT", 2], ["LIT", 3], ["LIST", 3],
    ["CALL", "f"], ["EMIT"], ["LIT", 10], ["ADD"], ["HALT"],
  ],
};
const forthMain2: ForthProgram = {
  defs: forthF,
  words: [
    ["LIT", 1], ["LIT", 2], ["LIST", 2],
    ["LIT", 3], ["LIT", 4], ["LIST", 2],
    ["LIST", 2], ["CALL", "h"], ["HALT"],
  ],
};
const forthMain3: ForthProgram = {
  defs: forthF,
  words: [["LIT", 7], ["VOID"], ["ADD"], ["HALT"]],
};

test("snir: same program, both forms, same values and io", () => {
  const ioL = { log: [] as number[] };
  const ioF = { log: [] as number[] };
  assert.equal(runLisp(lispMain, lispDefs, ioL), 16);
  assert.equal(runForth(forthMain, ioF), 16);
  assert.deepEqual(ioL.log, [6]);
  assert.deepEqual(ioF.log, [6]);

  // List of lists through a pattern seat (vessel cell).
  assert.equal(runLisp(lispMain2, lispDefs, { log: [] }), 10);
  assert.equal(runForth(forthMain2, { log: [] }), 10);

  // Survival law in both forms.
  assert.equal(runLisp(lispMain3, lispDefs, { log: [] }), 7);
  assert.equal(runForth(forthMain3, { log: [] }), 7);
});

test("snir: pin rides the word as stack effect; open seat is named", () => {
  const pins = new Map<string, { in: Seat[]; out: Seat[] }>([
    ["f", { in: ["[Int ~Int]"], out: ["Int"] }],
  ]);
  const pinned = checkForthPins(forthMain.words, pins);
  assert.equal(pinned.ok, true);
  assert.deepEqual(pinned.finalStack, ["Int"]);

  // Without the pin, CALL f is an open Cell and EMIT/ADD
  // consuming it are named open seats, never silently asserted.
  const open = checkForthPins(forthMain.words, new Map());
  assert.equal(open.ok, false);
  assert.ok(open.open.some((s) => s.includes("CALL f unpinned")));
  assert.ok(open.open.some((s) => s.includes("consumes open cell")));

  // Lisp side: pin seats are apply nodes found by tree walk.
  assert.deepEqual(lispApplySeats(lispMain), ["f"]);
  assert.deepEqual(lispApplySeats(lispMain2), ["h"]);
});

test("snir: size of both forms for the same program", () => {
  const lispNodes =
    lispSize(lispMain) + lispSize(lispDefs.get("f")) +
    lispSize(lispDefs.get("h"));
  const words = forthWords(forthMain);
  const bytes = forthBytes(forthMain);
  // Recorded in probes/snir/INTERIM.md; assert the relation,
  // not a frozen count, so the cell stays falsifiable.
  assert.ok(words > 0 && bytes > words);
  assert.ok(lispNodes > words);
  console.log(
    `snir size: lisp tree cells=${lispNodes} ` +
    `forth words=${words} forth bytes=${bytes}`);
});

test("snir: canonical word set names every word; unknown refuses", () => {
  assert.equal(SNIR_WORD_NAMES.length, 58);
  assert.deepEqual(SNIR_WORDS['BOUNDARY'],
    { operand: "none", effect: "1 -> 1" });
  assert.deepEqual(SNIR_WORDS['CALL'], { operand: "name", effect: "pin" });
  // BOUNDARY has a pin effect row: descriptor-or-absent
  // rides as Cell, never a misnamed unpinned CALL.
  const boundary = checkForthPins(
    [["VOID"], ["BOUNDARY"], ["HALT"]] as Word[], new Map());
  assert.deepEqual(boundary.open, []);
  assert.deepEqual(boundary.finalStack, ["Cell"]);
  // A word outside the set is named, in the pin check and
  // in the interpreter alike -- never a silent !_.
  const unknown = checkForthPins(
    [["NOPE"], ["HALT"]] as Word[], new Map());
  assert.deepEqual(unknown.open, ["unknown word NOPE"]);
  assert.throws(
    () => runForth({ defs: new Map(), words: [["NOPE"], ["HALT"]] },
      { log: [] }),
    /unknown SNIR word NOPE/);
});
