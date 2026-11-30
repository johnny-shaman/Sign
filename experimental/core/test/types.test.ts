import assert from "node:assert/strict";
import { test } from "node:test";

import { deriveTypes, printType } from "../src/types.js";

test("type file: the basic signatures", () => {
  const src = ["inc : x ? x + 1", "add : a b ? a + b", "mk : n ? x ? x + n", "fp : [a b] ? a + b"].join("\n");
  assert.equal(
    deriveTypes(src).text,
    ["inc : A -> A", "add : A -> A -> A", "mk  : A -> A -> A", "fp  : [A A] -> A"].join("\n"),
  );
});

test("type file: the conversion rules are followed through uses", () => {
  const src = [
    "inc : x ? x + 1",
    "add : a b ? a + b",
    "plus1 : add 1", // a partial application: the rest of the arrow
    "go : x ? plus1 (inc x)", // a chained application
    "comp : inc inc", // a composition of two traced arrows
    "alias : inc", // a bare name takes the definition's type
  ].join("\n");
  assert.equal(
    deriveTypes(src).text,
    [
      "inc   : A -> A",
      "add   : A -> A -> A",
      "plus1 : A -> A",
      "go    : A -> A",
      "comp  : A -> A",
      "alias : A -> A",
    ].join("\n"),
  );
});

test("type file: structures give their fields' types to gets", () => {
  const src = [
    "pt :",
    "\tx : 3",
    "\ty : 4",
    "gx : pt ' x",
    "fs :",
    "\tg : v ? v + 1",
    "\tn : 7",
    "six : (fs ' g) 5",
  ].join("\n");
  assert.equal(
    deriveTypes(src).text,
    ["pt  : [x: Int y: Int]", "gx  : Int", "fs  : [g: A -> A n: Int]", "six : A"].join("\n"),
  );
});

test("type file: point-free forms, products, spreads and defaults", () => {
  const src = [
    "inc : x ? x + 1",
    "mn : [<]", // a fold takes one vessel and answers a value
    "sel : [<<]", // a non-folding two-argument form
    "rng : 1 ~ 5",
    "addr : $inc", // $ turns a function's type into A
    "prod : inc, inc", // a product keeps its function edges' types
    "sp : [~xs] ? xs, xs",
    "gq :",
    "\t\tx",
    "\t\ty : 1",
    "\t? x + y",
  ].join("\n");
  assert.equal(
    deriveTypes(src).text,
    [
      "inc  : A -> A",
      "mn   : A -> A",
      "sel  : A -> A -> Int",
      "rng  : Range",
      "addr : $inc",
      "prod : (A -> A, A -> A)",
      "sp   : [A ~A] -> [[A ~A] [A ~A]]",
      "gq   : A -> A -> A",
    ].join("\n"),
  );
});

test("type file: what cannot be followed stays unknown, honestly", () => {
  const src = [
    "sum : n ? (n < 1 & 0) | n + sum (n - 1)", // recursion, traced through the fixed point
    "twice : f x ? f (f x)", // a parameter is A by birth: the reader reads a construct, and so does the type
    "use : f x ? @f x", // opening a parameter's address: the pointed function's type is not visible
  ].join("\n");
  assert.equal(
    deriveTypes(src).text,
    ["sum   : A -> A", "twice : A -> A -> [A [A A]]", "use   : A -> A -> ?"].join("\n"),
  );
});

test("type file: concrete types where an operation determines them", () => {
  const src = [
    "three : 1 + 2",
    "half : 1.5 * 2",
    "c : \\a",
    "s : `ab`",
    "lst : [1 2 3]",
    "second : lst ' 1", // a get carries the elements' type
    "total : [+] lst", // a fold at the call site folds the types too
    "least : [<] lst",
    "rng : 1 ~ 5",
    "term : rng ' 2", // a range's term is an Int
    "ad : 0x10",
    "ad2 : 0x10 + 0x8", // address arithmetic stays an address
    "quot : 0x10 / 0x4", // an address divided by an address is an Int
    "torange : x ? x ~ 5", // the range family pins its operands to Int
    "via : y ? torange y", // a traced arrow's concrete seat pins too
    "inc : x ? x + 1", // arithmetic against a literal does NOT pin
  ].join("\n");
  assert.equal(
    deriveTypes(src).text,
    [
      "three   : Int",
      "half    : Float",
      "c       : Char",
      "s       : Str",
      "lst     : [Int Int Int]",
      "second  : Int",
      "total   : Int",
      "least   : Int",
      "rng     : Range",
      "term    : Int",
      "ad      : 0x10",
      "ad2     : Addr",
      "quot    : Int",
      "torange : Int -> Range",
      "via     : Int -> Range",
      "inc     : A -> A",
    ].join("\n"),
  );
});

test("type file: @ takes the pointed function's type where the pointing is visible", () => {
  const src = [
    "inc : x ? x + 1",
    "p : $inc", // p holds inc's address
    "open : @p", // so @p is inc's type
    "q : p", // a name for the same address
    "open2 : @q",
    "anon : @$[x ? x + 1]", // an anonymous function, really applied after opening
    "run : y ? (@p) y",
    "use : f x ? @f x", // a parameter's address: an input — its type lives with the caller
  ].join("\n");
  assert.equal(
    deriveTypes(src).text,
    [
      "inc   : A -> A",
      "p     : $inc",
      "open  : A -> A",
      "q     : $inc",
      "open2 : A -> A",
      "anon  : A -> A",
      "run   : A -> A",
      "use   : A -> A -> ?",
    ].join("\n"),
  );
});

test("type file: names the file does not define are inputs, typed by their uses", () => {
  const src = [
    "inc : x ? x + 1",
    "h : w 5", // w has no birth here: the reader reads a construct, not an application
    "r : w2 ~ 9", // the range family pins its operand to Int
    "v : w",
    "shad : w ? w + 1", // this w is a parameter, not an input
    "op : @w3", // opening an input's address: the pointed type lives outside
  ].join("\n");
  const { inputs, text } = deriveTypes(src);
  assert.deepEqual(
    inputs.map((i) => `${i.name} : ${printType(i.type)}`),
    ["w : A", "w2 : Int", "w3 : A"],
  );
  assert.equal(
    text,
    [
      "inc  : A -> A",
      "h    : [A Int]",
      "r    : Range",
      "v    : A",
      "shad : A -> A",
      "op   : ?",
      "`このファイルで定義されていない名前（入力）`",
      "w    : A",
      "w2   : Int",
      "w3   : A",
    ].join("\n"),
  );
});

test("type file: compositions of anonymous functions", () => {
  const src = [
    "c : [x ? x + 1] [y ? y * 2]",
    "chain : [y ? y + 1] [x ? x ~ 5]", // the last stage answers a Range
    "via : @$([x ? x + 1] [y ? y * 2])", // @ opens the whole composition
  ].join("\n");
  assert.equal(
    deriveTypes(src).text,
    ["c     : A -> A", "chain : A -> Range", "via   : A -> A"].join("\n"),
  );
});

test("type file: an address value is its own type, where the spelling gives it", () => {
  const src = [
    "inc : x ? x + 1",
    "p : $inc", // the address itself, as written
    "q : p", // the same address through a name: the same type
    "ad : 0x10", // a literal address as written
    "wide : 04x1000",
    "ad2 : 0x10 + 0x8", // computed here: no single address value to name
  ].join("\n");
  assert.equal(
    deriveTypes(src).text,
    [
      "inc  : A -> A",
      "p    : $inc",
      "q    : $inc",
      "ad   : 0x10",
      "wide : 04x1000",
      "ad2  : Addr",
    ].join("\n"),
  );
});
