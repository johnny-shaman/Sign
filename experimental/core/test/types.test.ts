import assert from "node:assert/strict";
import { test } from "node:test";

import { deriveTypes } from "../src/types.js";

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
    ["pt  : [x: A y: A]", "gx  : A", "fs  : [g: A -> A n: A]", "six : A"].join("\n"),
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
      "sel  : A -> A -> A",
      "rng  : A",
      "addr : A",
      "prod : (A -> A, A -> A)",
      "sp   : [A ~A] -> A",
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
