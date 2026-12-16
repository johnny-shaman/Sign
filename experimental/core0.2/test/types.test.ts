import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { printTree, readProgram } from "../src/syntax.js";
import { deriveHeader, deriveTypes, headerFromTypeFile, headerOf, parseAssertedKind, parseTypeFile, printAssertedKind, printType, stNameFor, type TypeLine } from "../src/types.js";

test("type file: the revived negations derive the left type (2026-12-04)", () => {
  const src = [
    "a : 3 != 4",
    "b : 3 !== 4",
    "c : 1 != 2 != 1", // a chain derives the leftmost type
    "f : x ? x != 2",
    "g : [!= 3]",
    "h : [!=]",
  ].join("\n");
  assert.equal(
    deriveTypes(src).text,
    [
      "a : Int",
      "b : Int",
      "c : Int",
      "f : A -> A",
      "g : A -> A",
      "h : A -> A -> A",
      "sizes",
      "a : 3",
      "b : 3",
      "c : 5",
      "f : 4",
      "g : 3",
      "h : 2",
    ].join("\n"),
  );
});

test("type file: derivation over the identity `=` does not crash (2026-12-06)", () => {
  // The question `=` over composites is identity in
  // the value stage now; derivation measures those
  // programs like any other — the identity def
  // carries its sequence's birth, the char mix its
  // Char.
  const src = ["a : [1 2]", "same : a = a", "ci : \\a = 97"].join("\n");
  assert.equal(
    deriveTypes(src).text,
    ["a    : [Int Int]", "same : [Int Int]", "ci   : Char", "sizes", "a    : 4", "same : 3", "ci   : 3"].join("\n"),
  );
});

test("type file: derivation over the identity `!=` does not crash (2026-12-06)", () => {
  // `!=` over composites is the identity reading
  // negated in the value stage now; derivation
  // measures those programs like any other — the
  // != definitions carry their left side's birth,
  // the char mix its Char.
  const src = ["a : [1 2]", "b : [1 2]", "w : a != b", "v : a != a", "ci : \\a != 98"].join("\n");
  assert.equal(
    deriveTypes(src).text,
    ["a  : [Int Int]", "b  : [Int Int]", "w  : [Int Int]", "v  : [Int Int]", "ci : Char", "sizes", "a  : 4", "b  : 4", "w  : 3", "v  : 3", "ci : 3"].join("\n"),
  );
});

test("type file: the unit forms record the subject's birth (2026-12-06)", () => {
  // The six unit forms answer the subject in the value
  // stage, so the record follows the subject's birth —
  // a Float subject records Float, a UInt subject its
  // word. `1 < x` is not a unit form and `5 < x` has no
  // unit: both keep the left's birth, as does an Int
  // subject (whose record never moved).
  const src = ["x : 5.5", "a : 0 < x", "b : 0 > x", "c : 0 <= x", "d : 0 >= x", "e : 1 <= x", "f : 1 >= x", "g : 1 < x", "h : 5 < x", "i : 7", "j : 0 < i"].join("\n");
  assert.equal(
    deriveTypes(src).text,
    [
      "x : Float",
      "a : Float",
      "b : Float",
      "c : Float",
      "d : Float",
      "e : Float",
      "f : Float",
      "g : Int",
      "h : Int",
      "i : Int",
      "j : Int",
      "sizes",
      "x : 1",
      "a : 3",
      "b : 3",
      "c : 3",
      "d : 3",
      "e : 3",
      "f : 3",
      "g : 3",
      "h : 3",
      "i : 1",
      "j : 3",
    ].join("\n"),
  );
  // A Char beside an Int unit is a mix the value stage
  // leaves unread, so no subject is carried and the
  // record keeps the left's birth; beside a
  // Float-spelled unit the mix is read by code and the
  // Char is carried. A chain is taken whole by the
  // range reading and answers its middle term, so its
  // record is the middle term's birth (k), and the
  // unit rule never reaches a link.
  const mixes = ["u : 0r10", "w : 0 < u", "c : \\a", "m : 0 < c", "n : 0.0 < c", "x : 5.5", "k : 0 < x < 10"].join("\n");
  assert.equal(
    deriveTypes(mixes).text,
    [
      "u : UInt",
      "w : UInt",
      "c : Char",
      "m : Int",
      "n : Char",
      "x : Float",
      "k : Float",
      "sizes",
      "u : 1",
      "w : 3",
      "c : 1",
      "m : 3",
      "n : 3",
      "x : 1",
      "k : 5",
    ].join("\n"),
  );
  // In a function body the record follows the subject
  // through the open seat, as a subject written on the
  // left already does: measured at a Float call, the
  // arrow and the result are Float.
  const body = ["f : x ? 0 < x", "r : f 5.5"].join("\n");
  assert.equal(
    deriveTypes(body).text,
    ["f : Float -> Float", "r : Float", "sizes", "f : 4", "r : 3"].join("\n"),
  );
});

test("type file: a point-free unit form records the subject it answers (2026-12-06)", () => {
  // A point-free comparison's arrow is A -> A in this
  // derivation — the record follows the argument —
  // and the value stage's point-free core now answers
  // its subject under the unit mark, so for the Int
  // subjects the path reads, the record and the
  // carried value agree: Int in, Int out. A Float or
  // UInt subject stays open (A): the point-free path
  // reads Ints only there, so no birth is claimed and
  // none parts from the record.
  const def = ["p : [0 <]", "w : p 5"].join("\n");
  assert.equal(
    deriveTypes(def).text,
    ["p : Int -> Int", "w : Int", "sizes", "p : 3", "w : 3"].join("\n"),
  );
  const named = ["x : 5", "w : [0 <] x"].join("\n");
  assert.equal(
    deriveTypes(named).text,
    ["x : Int", "w : Int", "sizes", "x : 1", "w : 5"].join("\n"),
  );
  const open = ["x : 5.5", "w : [0 <] x"].join("\n");
  assert.equal(
    deriveTypes(open).text,
    ["x : Float", "w : A", "sizes", "x : 1", "w : 5"].join("\n"),
  );
});

test("type file: a chain records the birth of the term it answers (2026-12-06)", () => {
  // The range reading answers the middle term of a
  // three-term chain, so the record is the middle
  // term's birth — Float, UInt, Char, or an open A —
  // not the leftmost term's, which stood here before
  // and parted from the carried value whenever the
  // two differed (the designer's ruling: record what
  // the chain answers). A center sharing the
  // leftmost's birth (g) records as it always did.
  const centers = ["x : 5.5", "a : 0 < x < 10", "b : 10 > x > 0", "c : 0 <= x < 10", "u : 0r10", "d : 0 < u < 100", "h : \\a", "e : 0 < h < 100", "i : 7", "g : 0 < i < 10"].join("\n");
  assert.equal(
    deriveTypes(centers).text,
    [
      "x : Float", "a : Float", "b : Float", "c : Float", "u : UInt", "d : UInt", "h : Char", "e : Char", "i : Int", "g : Int",
      "sizes",
      "x : 1", "a : 5", "b : 5", "c : 5", "u : 1", "d : 5", "h : 1", "e : 5", "i : 1", "g : 5",
    ].join("\n"),
  );
  // An open center stays open: the input's A is the
  // record, not the leftmost literal's Int.
  assert.equal(
    deriveTypes("w : 0 < y < 10").text,
    ["w : A", "inputs", "y : A", "sizes", "w : 5"].join("\n"),
  );
  // In a function body the arrow's answer is the
  // center term: measured at an Int call, the seat
  // and the result are Int together.
  const fnbody = ["f : x ? 0 < x < 10", "r : f 5"].join("\n");
  assert.equal(
    deriveTypes(fnbody).text,
    ["f : Int -> Int", "r : Int", "sizes", "f : 6", "r : 3"].join("\n"),
  );
  // The equality chains already agree and are
  // untouched: they fold right and answer the
  // leftmost term, which is what the record has
  // always taken — a Float leftmost records Float
  // through `=` and `!=` chains alike, and a deep
  // `==` chain records the sequence it answers.
  const eqchains = ["x : 5.0", "a : x = 5 = 5", "b : x != 5 != 6", "s : [1 2] == [1 2] == [1 2]"].join("\n");
  assert.equal(
    deriveTypes(eqchains).text,
    [
      "x : Float", "a : Float", "b : Float", "s : [Int Int]",
      "sizes",
      "x : 1", "a : 5", "b : 5", "s : 14",
    ].join("\n"),
  );
});

test("type file: the skeleton — marker lines, no comments, reserved words exact", () => {
  // The .st is machine-generated and never
  // handwritten, so it holds no comments: sections
  // after the definitions are introduced by a marker
  // line — exactly one of the format's reserved
  // words (`inputs`, `addresses`, `sizes`, `counts`)
  // and nothing else. No line of a derived file is
  // a backquote line, whatever sections it carries.
  const src = ["add : [x y] ? x + y", "v : $add", "w : $[add 9]", "r : @w 5", "lst : 0x10000000 # [65 66]", "inp : @0x10000004", "down : n a ?\n\tn = 0 : a\n\tdown (n - 1) (a + 1)", "k : down 3 0"].join("\n");
  const text = deriveTypes(src).text;
  const lines = text.split("\n");
  assert.ok(lines.every((l) => !l.startsWith("`")), "no backquote line stands in a derived .st");
  for (const marker of ["addresses", "sizes", "counts"]) {
    assert.ok(lines.includes(marker), `the ${marker} section stands under its marker line`);
  }
  // The old prose headings are not accepted: a
  // backquote line is no content line (every content
  // line carries ` : `), so the old format fails as
  // a format error instead of being re-filed.
  assert.throws(() => parseTypeFile(["a : Int", "`定義の大きさ（本体の木のノード数）`", "a : 3"].join("\n")), /does not parse/u);
  // An unknown lone word is a format error too: a
  // marker this reader does not know means a file
  // it does not know.
  assert.throws(() => parseTypeFile(["a : Int", "sizes", "a : 3", "bogus", "a : 3"].join("\n")), /does not parse/u);
  // A definition named like a marker is content,
  // not a marker: its line carries ` : `.
  const named = deriveTypes("sizes : 1\nr : sizes + 1");
  assert.deepEqual(parseTypeFile(named.text).lines.map((l) => l.name), ["sizes", "r"]);
});

test("type file: the basic signatures", () => {
  const src = ["inc : x ? x + 1", "add : a b ? a + b", "mk : n ? x ? x + n", "fp : [a b] ? a + b"].join("\n");
  assert.equal(
    deriveTypes(src).text,
    [
      "inc : A -> A",
      "add : A -> A -> A",
      "mk  : A -> A -> A",
      "fp  : [A A] -> A",
      "sizes",
      "inc : 4",
      "add : 4",
      "mk  : 5",
      "fp  : 4",
    ].join("\n"),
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
      "sizes",
      "inc   : 4",
      "add   : 4",
      "plus1 : 3",
      "go    : 7",
      "comp  : 3",
      "alias : 1",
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
    [
      "pt  : [x: Int y: Int]",
      "gx  : Int",
      "fs  : [g: A -> A n: Int]",
      "six : Int",
      "sizes",
      "pt  : 3",
      "gx  : 3",
      "fs  : 6",
      "six : 6",
    ].join("\n"),
  );
});

test("type file: point-free forms, products, spreads and defaults", () => {
  const src = [
    "inc : x ? x + 1",
    "mn : [<]", // a fold takes one vessel and answers a value
    "sel : [<<]", // a non-folding two-argument form
    "rng : 1 ~ 5",
    "addr : $inc", // $ lifts inc onto the heap: the cell that holds it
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
      "addr : Cell([])",
      "prod : (A -> A, A -> A)",
      "sp   : [A ~A] -> [[A ~A] [A ~A]]",
      "gq   : A -> A : Int -> A",
      "sizes",
      "inc  : 4",
      "mn   : 2",
      "sel  : 2",
      "rng  : 3",
      "addr : 2",
      "prod : 3",
      "sp   : 4",
      "gq   : 5",
    ].join("\n"),
  );
});

test("type file: what cannot be followed stays unknown, honestly", () => {
  const src = [
    "sum : n ? (n < 1 & 0) | n + (sum (n - 1))", // recursion, traced through the fixed point
    "twice : f x ? f (f x)", // a parameter is A by birth: the reader reads a construct, and so does the type
    "use : f x ? @f x", // opening a parameter's address: the pointed function's type is not visible
  ].join("\n");
  assert.equal(
    deriveTypes(src).text,
    [
      "sum   : A -> A",
      "twice : A -> A -> [A [A A]]",
      "use   : A -> A -> ?",
      "sizes",
      "sum   : 17", // the bracket around the recursive call is a node in the size
      "twice : 7",
      "use   : 5",
    ].join("\n"),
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
      "sizes",
      "three   : 3",
      "half    : 3",
      "c       : 1",
      "s       : 1",
      "lst     : 5",
      "second  : 3",
      "total   : 4",
      "least   : 4",
      "rng     : 3",
      "term    : 3",
      "ad      : 1",
      "ad2     : 3",
      "quot    : 3",
      "torange : 4",
      "via     : 4",
      "inc     : 4",
    ].join("\n"),
  );
});

test("type file: a char range's terms derive Char, its file form stays Range", () => {
  // The birth rides inside the derivation only: the .st text
  // spells both births `Range`, while the gets on a char-born
  // range derive the Char terms the value stage answers.
  const src = [
    "cr : \\a ~ \\e", // a Char start makes a char range
    "one : cr ' 1", // a single get on it is a Char
    "terms : cr ' [0 ~ 2]", // a slice of it is a List of Char
    "ir : 97 ~ \\e", // an Int start bounded by a char's code stays an Int range
    "ione : ir ' 1",
    "mixed : \\a ~ 101", // a Char start capped by a code is a char range
    "mone : mixed ' 4",
    "step : \\a ~+ 2", // a stepped char range
    "sone : step ' 3",
    "cap : x ? x ~ \\e", // beside a char end, the operand is not pinned to Int
    "asend : x ? \\a ~ x", // and neither is a char range's bound
  ].join("\n");
  assert.equal(
    deriveTypes(src).text,
    [
      "cr    : Range",
      "one   : Char",
      "terms : [Char ~Char]",
      "ir    : Range",
      "ione  : Int",
      "mixed : Range",
      "mone  : Char",
      "step  : Range",
      "sone  : Char",
      "cap   : A -> Range",
      "asend : A -> Range",
      "sizes",
      "cr    : 3",
      "one   : 3",
      "terms : 6",
      "ir    : 3",
      "ione  : 3",
      "mixed : 3",
      "mone  : 3",
      "step  : 3",
      "sone  : 3",
      "cap   : 4",
      "asend : 4",
    ].join("\n"),
  );
});

test("type file: an input beside a char literal is not pinned to Int", () => {
  // The pin exception reaches the inputs too: a name standing
  // as a range operand beside a char literal may be the start
  // of a char-born range, so its birth is left open (A),
  // where an Int-beside operand still pins Int.
  const src = ["r : lo ~ \\z", "s : lo2 ~ 9"].join("\n");
  assert.equal(
    deriveTypes(src).text,
    [
      "r   : Range",
      "s   : Range",
      "inputs",
      "lo  : A",
      "lo2 : Int",
      "sizes",
      "r   : 3",
      "s   : 3",
    ].join("\n"),
  );
});

test("type file: @ takes the pointed function's type where the pointing is visible", () => {
  const src = [
    "inc : x ? x + 1",
    "p : $inc", // p holds the cell of inc's lift
    "open : @p", // so @p is inc's type
    "q : p", // a name for the same cell
    "open2 : @q",
    "anon : @$[x ? x + 1]", // an anonymous function, really applied after opening
    "run : y ? (@p) y",
    "use : f x ? @f x", // a parameter's address: an input — its type lives with the caller
  ].join("\n");
  assert.equal(
    deriveTypes(src).text,
    [
      "inc   : A -> A",
      "p     : Cell([])",
      "open  : A -> A",
      "q     : Cell([])",
      "open2 : A -> A",
      "anon  : A -> A",
      "run   : A -> A",
      "use   : A -> A -> ?",
      "sizes",
      "inc   : 4",
      "p     : 2",
      "open  : 2",
      "q     : 1",
      "open2 : 2",
      "anon  : 6",
      "run   : 6",
      "use   : 5",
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
      "inputs",
      "w    : A",
      "w2   : Int",
      "w3   : A",
      "sizes",
      "inc  : 4",
      "h    : 3",
      "r    : 3",
      "v    : 1",
      "shad : 4",
      "op   : 2",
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
    [
      "c     : A -> A",
      "chain : A -> Range",
      "via   : A -> A",
      "sizes",
      "c     : 11",
      "chain : 11",
      "via   : 13",
    ].join("\n"),
  );
});

test("type file: an address value is its own type, where the spelling gives it", () => {
  const src = [
    "inc : x ? x + 1",
    "p : $inc", // a $ lift: the cell that holds the function, not the bare address
    "q : p", // the same cell through a name: the same type
    "ad : 0x10", // a literal address as written
    "wide : 04x1000",
    "ad2 : 0x10 + 0x8", // computed here: no single address value to name
  ].join("\n");
  assert.equal(
    deriveTypes(src).text,
    [
      "inc  : A -> A",
      "p    : Cell([])",
      "q    : Cell([])",
      "ad   : 0x10",
      "wide : 04x1000",
      "ad2  : Addr",
      "sizes",
      "inc  : 4",
      "p    : 2",
      "q    : 1",
      "ad   : 1",
      "wide : 1",
      "ad2  : 3",
    ].join("\n"),
  );
});

test("type file: a # write declares an address's type, and @ at the same address reads it", () => {
  const src = ["out : 0x10000000 # 42", "v : @0x10000000"].join("\n");
  const derived = deriveTypes(src);
  assert.equal(
    derived.text,
    [
      "out : 0x10000000", // a successful # answers the destination address
      "v   : Int", // the type the write declared, read back at the same address
      "addresses",
      "0x10000000 : Cell(Int)", // written and read here: a heap cell holding the written type
      "sizes",
      "out : 3",
      "v   : 2",
    ].join("\n"),
  );
  // The address section parses back as its own section.
  const back = parseTypeFile(derived.text);
  assert.deepEqual(
    back.addresses.map((a) => `${a.name}|${printType(a.type)}`),
    ["0x10000000|Cell(Int)"],
  );
});

test("type file: an address only read is an input — a single @ read whose value type does not settle here", () => {
  const src = ["v : @0x10000004"].join("\n");
  assert.equal(
    deriveTypes(src).text,
    [
      "v : ?", // the single read's value type is not the file's to state
      "addresses",
      "0x10000004 : Input(?)",
      "sizes",
      "v : 2",
    ].join("\n"),
  );
});

test("type file: the ledger keys on the address value, through a name that holds it", () => {
  const src = ["port : 0x10000000", "out : port # 65", "v : @port"].join("\n");
  assert.equal(
    deriveTypes(src).text,
    [
      "port : 0x10000000",
      "out  : 0x10000000",
      "v    : Int",
      "addresses",
      "0x10000000 : Cell(Int)",
      "sizes",
      "port : 1",
      "out  : 3",
      "v    : 2",
    ].join("\n"),
  );
});

test("type file: an address only written is a sink of the written value type", () => {
  // `#` is a single write: no list is handed over, so
  // the sink's W is the written value's type itself —
  // a row written whole states the row type, a scalar
  // the scalar type. Nothing reads the place, so no
  // cell is stated.
  const src = ["lst : 0x10000000 # [65 66]", "one : 0x10000004 # 42"].join("\n");
  const derived = deriveTypes(src);
  assert.equal(
    derived.text,
    [
      "lst : 0x10000000", // a successful # answers the destination address
      "one : 0x10000004",
      "addresses",
      "0x10000000 : Sink([Int Int])",
      "0x10000004 : Sink(Int)",
      "sizes",
      "lst : 6",
      "one : 3",
    ].join("\n"),
  );
  const back = parseTypeFile(derived.text);
  assert.deepEqual(
    back.addresses.map((a) => `${a.name}|${printType(a.type)}`),
    ["0x10000000|Sink([Int Int])", "0x10000004|Sink(Int)"],
  );
});

test("type file: a $ lift's cell carries the union of the function's lift-site shapes", () => {
  // One bare site: W is that site's shape, the empty row
  // of captured arguments.
  const one = ["inc : x ? x + 1", "p : $inc"].join("\n");
  assert.equal(
    deriveTypes(one).text,
    [
      "inc : A -> A",
      "p   : Cell([])",
      "sizes",
      "inc : 4",
      "p   : 2",
    ].join("\n"),
  );
  // Two sites with different captured rows: W is their
  // union, and every $ of the function — at either site,
  // or through a name — carries the same cell type.
  // Forcing a union-shaped cell still opens the pointed
  // function, so the shown force measures an Int.
  const two = ["add : a b ? a + b", "v : $add", "w : $[add 9]", "r : @w 5"].join("\n");
  assert.equal(
    deriveTypes(two).text,
    [
      "add : A -> A -> A",
      "v   : Cell(Union([], [Int]))",
      "w   : Cell(Union([], [Int]))",
      "r   : Int",
      "sizes",
      "add : 4",
      "v   : 2",
      "w   : 5",
      "r   : 4",
    ].join("\n"),
  );
  // Two sites whose captured rows agree state one shape,
  // no union.
  const same = ["add : a b ? a + b", "v : $[add 9]", "w : $[add 10]"].join("\n");
  assert.equal(
    deriveTypes(same).text,
    [
      "add : A -> A -> A",
      "v   : Cell([Int])",
      "w   : Cell([Int])",
      "sizes",
      "add : 4",
      "v   : 5",
      "w   : 5",
    ].join("\n"),
  );
});

test("type file: measured returns settle only where the shown code agrees", () => {
  // Two shown calls answering different births: the tail
  // stays as derived — the file does not pick a side.
  const disagree = ["id2 : x ? x", "a : id2 1", "b : id2 `s`"].join("\n");
  assert.equal(
    deriveTypes(disagree).text,
    ["id2 : A -> A", "a   : Int", "b   : Str", "sizes", "id2 : 2", "a   : 3", "b   : 3"].join("\n"),
  );
  // A function the shown code never applies keeps its
  // derived tail — nothing is extrapolated.
  const uncalled = ["inc : x ? x + 1", "r : 5"].join("\n");
  assert.equal(
    deriveTypes(uncalled).text,
    ["inc : A -> A", "r   : Int", "sizes", "inc : 4", "r   : 1"].join("\n"),
  );
});

test("type file: the left of an arrow is the passed value's type, measured", () => {
  // A literal passed at the shown call settles the seat
  // derivation left open — and a name argument passes
  // its own measured birth along.
  const lit = ["id : x ? x", "r : id 41"].join("\n");
  assert.equal(
    deriveTypes(lit).text,
    ["id : Int -> Int", "r  : Int", "sizes", "id : 2", "r  : 3"].join("\n"),
  );
  const viaName = ["n : 41", "id : x ? x", "r : id n"].join("\n");
  assert.equal(
    deriveTypes(viaName).text,
    ["n  : Int", "id : Int -> Int", "r  : Int", "sizes", "n  : 1", "id : 2", "r  : 3"].join("\n"),
  );
  // Calls that pass different births disagree: the seat
  // stays open, like the tail does.
  const disagree = ["f : x ? x", "a : f 1", "b : f `s`"].join("\n");
  assert.equal(
    deriveTypes(disagree).text,
    ["f : A -> A", "a : Int", "b : Str", "sizes", "f : 2", "a : 3", "b : 3"].join("\n"),
  );
  // A defaulted seat settles its seat part the same way.
  const def = ["f :", "\t\tx", "\t\ty : 1", "\t? [x y]", "r : f 5 7"].join("\n");
  assert.equal(
    deriveTypes(def).text,
    ["f : Int -> Int : Int -> [Int Int]", "r : [Int Int]", "sizes", "f : 6", "r : 5"].join("\n"),
  );
});

test("type file: a structure's key names carry its types — the seat takes the structure", () => {
  // A plain seat the shown code hands a structure to:
  // the arrow's left is the structure itself, its
  // fields written as the pairs that carry the types.
  // The structure's own name is not a type name.
  const plain = ["pt :", "\tx : 3", "\ty : 4", "f : s ? s ' x", "r : f pt"].join("\n");
  assert.equal(
    deriveTypes(plain).text,
    ["pt : [x: Int y: Int]", "f  : [x: Int y: Int] -> Int", "r  : Int", "sizes", "pt : 3", "f  : 4", "r  : 3"].join("\n"),
  );
  // A bracket pattern opens a structure by key name —
  // the seat still takes the whole passed structure,
  // pairs and all.
  const opened = ["pt :", "\tx : 3", "\ty : 4", "f : [y x] ? y - x", "r : f pt"].join("\n");
  assert.equal(
    deriveTypes(opened).text,
    ["pt : [x: Int y: Int]", "f  : [x: Int y: Int] -> Int", "r  : Int", "sizes", "pt : 3", "f  : 4", "r  : 3"].join("\n"),
  );
});

test("type file: a defaulted mouth writes its default's type after a colon", () => {
  const src = [
    "gs :",
    "\t\ta",
    "\t\tb : `s`",
    "\t? a",
    "h :",
    "\t\tx",
    "\t\ty : x",
    "\t? y",
  ].join("\n");
  assert.equal(
    deriveTypes(src).text,
    ["gs : A -> A : Str -> A", "h  : A -> A : A -> A", "sizes", "gs : 3", "h  : 3"].join("\n"),
  );
});

test("type file: the .st text parses back to the same signatures", () => {
  const corpus = [
    ["inc : x ? x + 1", "mn : [<]", "sel : [<<]", "rng : 1 ~ 5", "addr : $inc", "prod : inc, inc", "sp : [~xs] ? xs, xs", "gq :", "\t\tx", "\t\ty : 1", "\t? x + y"].join("\n"),
    ["s:", "\tx: 1", "\ty: 2", "get: s ? s ' x"].join("\n"),
    ["gcd: a b ? (b = 0) & a | gcd b (a % b)", "r: gcd 12 18"].join("\n"),
    ["inc2: x ? x + 1", "p: $inc2", "ad: 0x10", "w: p ? 1"].join("\n"),
    ["r: add2 3 4", "add2: a b ? a + b"].join("\n"),
    ["gq :", "\t\tx", "\t\ty : 1", "\t? x + y", "d : gq 5"].join("\n"),
  ];
  const sig = (ls: readonly TypeLine[]): string[] => ls.map((l) => `${l.name}|${printType(l.type)}`);
  for (const src of corpus) {
    const derived = deriveTypes(src);
    const back = parseTypeFile(derived.text);
    assert.deepEqual(sig(back.lines), sig(derived.lines));
    assert.deepEqual(sig(back.inputs), sig(derived.inputs));
  }
});

test("type header: the mouths are counted from the arrow — a bracket seat is one mouth", () => {
  const src = ["fp : [a b] ? a + b", "sel : [<<]", "rng : 1 ~ 5", "mix:", "\t\ta", "\t\t[b c]", "\t? a + b + c"].join("\n");
  const { lines, inputs } = deriveTypes(src);
  const header = headerOf(lines, inputs);
  assert.deepEqual(header.get("fp"), { fn: true, arity: 1 });
  assert.deepEqual(header.get("sel"), { fn: true, arity: 2 });
  assert.deepEqual(header.get("mix"), { fn: true, arity: 2 });
  assert.deepEqual(header.get("rng"), { fn: false });
  // An untraced function states no count.
  assert.deepEqual(headerOf([{ name: "w", type: { kind: "L" } }], []).get("w"), { fn: true });
});

test("type header: an input's stated shape rides the header — values a host can hand in", () => {
  const header = headerFromTypeFile(
    [
      "main : A",
      "inputs",
      "k : Int",
      "ch : Char",
      "src : [Char ~Char]",
      "nums : [Int ~Int]",
      "txt : Str",
      "open : A",
      "fun : Int -> Int",
    ].join("\n"),
  );
  assert.deepEqual(header.get("k"), { fn: false, input: { kind: "int" } });
  assert.deepEqual(header.get("ch"), { fn: false, input: { kind: "char" } });
  assert.deepEqual(header.get("src"), { fn: false, input: { kind: "seq", elem: "char" } });
  assert.deepEqual(header.get("nums"), { fn: false, input: { kind: "seq", elem: "int" } });
  assert.deepEqual(header.get("txt"), { fn: false, input: { kind: "seq", elem: "char" } });
  // A stated type that is no hand-in shape carries no
  // input: an abstract A stays open, an arrow is a
  // function input (folded, not handed a value).
  assert.deepEqual(header.get("open"), { fn: false });
  assert.deepEqual(header.get("fun"), { fn: true, arity: 1 });
  // A definition never carries an input shape, even
  // with a hand-in type: its value is its own.
  assert.deepEqual(header.get("main"), { fn: false });
});

test("type header: deriveHeader settles with the self-call folded back in", () => {
  const src = ["gcd: a b ? (b = 0) & a | gcd b (a % b)", "r: gcd 12 18"].join("\n");
  const { text, header } = deriveHeader(src);
  assert.deepEqual(header.get("gcd"), { fn: true, arity: 2 });
  // The mouths trace from the body; the result is measured
  // from the file's own shown call — `gcd 12 18` answers an
  // Int, so the return tail and the caller's type settle.
  assert.equal(
    text,
    ["gcd : Int -> Int -> Int", "r   : Int", "sizes", "gcd : 16", "r   : 5"].join("\n"),
  );
});

test("type file: the .st name is the source's name, in the same folder", () => {
  assert.equal(stNameFor("foo.sign"), "foo.st");
  assert.equal(stNameFor("dir/foo.sign"), "dir/foo.st");
  assert.equal(stNameFor("dir/foo"), "dir/foo.st");
  assert.equal(stNameFor("a.b/c"), "a.b/c.st");
});

test("type file: the .st sits beside its source and reads back as its header", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-st-"));
  const src = ["r: add2 3 4", "add2: a b ? a + b"].join("\n");
  writeFileSync(join(dir, "prog.sign"), src);
  writeFileSync(join(dir, stNameFor("prog.sign")), deriveHeader(src).text);
  const header = headerFromTypeFile(readFileSync(join(dir, "prog.st"), "utf8"));
  const { rows } = readProgram(src, header);
  assert.equal(printTree(rows[0]?.tree as never), "(apply (apply add2 3) 4)");
});

test("type file: each definition's own size rides its line and the size section", () => {
  // Hand-counted by the tree-node rule: a literal is 1,
  // `6 * 7` is 1 + 1 + 1, a name reference is 1, and a
  // lambda is 1 plus its body (`x + 1` is 3).
  const src = ["one : 42", "three : 6 * 7", "base : 40", "k : base + 2", "f : x ? x + 1"].join("\n");
  const { lines, text } = deriveTypes(src);
  assert.deepEqual(
    lines.map((l) => [l.name, l.size]),
    [
      ["one", 1],
      ["three", 3],
      ["base", 1],
      ["k", 3], // base + 2: the chain's own body — base's 1 is not folded in here
      ["f", 4],
    ],
  );
  assert.ok(text.endsWith(["sizes", "one   : 1", "three : 3", "base  : 1", "k     : 3", "f     : 4"].join("\n")));
});

test("type file: the size section parses back, apart from the types", () => {
  const src = ["port : 0x10000000", "out : port # 65", "v : @port", "h : w 5"].join("\n");
  const derived = deriveTypes(src);
  const back = parseTypeFile(derived.text);
  assert.deepEqual(
    back.sizes,
    derived.lines.map((l) => ({ name: l.name, size: l.size as number })),
  );
  const sig = (ls: readonly TypeLine[]): string[] => ls.map((l) => `${l.name}|${printType(l.type)}`);
  assert.deepEqual(sig(back.lines), sig(derived.lines));
  assert.deepEqual(sig(back.inputs), sig(derived.inputs));
  assert.deepEqual(sig(back.addresses), sig(derived.addresses));
});

test("type file: the header a .st states is the same with the size section as without it", () => {
  const src = ["gcd: a b ? (b = 0) & a | gcd b (a % b)", "r: gcd 12 18"].join("\n");
  const withSizes = deriveTypes(src).text;
  const cut = withSizes.indexOf("sizes");
  assert.ok(cut > 0);
  const withoutSizes = withSizes.slice(0, cut - 1); // drop the section and its preceding newline
  assert.deepEqual([...headerFromTypeFile(withSizes)], [...headerFromTypeFile(withoutSizes)]);
  assert.deepEqual([...headerFromTypeFile(withSizes)], [...deriveHeader(src).header]);
});

test("type file: a source with no definitions states no size section", () => {
  for (const src of ["", "5"]) {
    const derived = deriveTypes(src);
    assert.deepEqual(derived.lines, []);
    assert.ok(!derived.text.split("\n").includes("sizes"));
    const back = parseTypeFile(derived.text);
    assert.deepEqual(back.sizes, []);
    assert.deepEqual(back.lines, []);
  }
});

test("type file: a mixed header's seats — a bracket seat is one arrow step", () => {
  const src = ["tw : d [~s] ? d + (s ' 0)", "tk : [c ~rest] k ? c + k"].join("\n");
  assert.equal(
    deriveTypes(src).text,
    ["tw : A -> [A ~A] -> A", "tk : [A ~A] -> A -> A", "sizes", "tw : 7", "tk : 4"].join("\n"),
  );
});

test("type file: the 0u / 0r / 0b literals — Char, UInt, and the range births", () => {
  const src = [
    "a : 0u3042", // Char
    "b : 0u3042 - 0u3041", // char - char is the Int distance
    "c : 0u3042 + 1", // char + Int stays a Char
    "d : 0r10", // UInt
    "e : 0b10", // UInt
    "f : 0r10 + 0r1", // UInt arithmetic stays UInt
    "g : -0r1", // negation inside the ring stays UInt
    "h : -0u61", // a negated char literal is an Int, as -\a is
    "s : (0u61 ~ 0u65)", // a char range (the .st spells both births Range)
    "r : s ' 2", // a single get on a char range is a Char
  ].join("\n");
  assert.equal(
    deriveTypes(src).text,
    [
      "a : Char",
      "b : Int",
      "c : Char",
      "d : UInt",
      "e : UInt",
      "f : UInt",
      "g : UInt",
      "h : Int",
      "s : Range",
      "r : Char",
      "sizes",
      "a : 1",
      "b : 3",
      "c : 3",
      "d : 1",
      "e : 1",
      "f : 3",
      "g : 1",
      "h : 1",
      "s : 4",
      "r : 3",
    ].join("\n"),
  );
  // The UInt kind parses back out of the file.
  const parsed = parseTypeFile(deriveTypes(src).text);
  const dLine = parsed.lines.find((l) => l.name === "d");
  assert.equal(dLine !== undefined && printType(dLine.type), "UInt");
  // A range seat is not pinned Int when the other side
  // speaks Char: the seat stays open, the return Range.
  assert.equal(
    deriveTypes("f : x ? (x ~ 0u65)").text,
    ["f : A -> Range", "sizes", "f : 5"].join("\n"),
  );
});

/* The repetition counts section (2026-12-06): a
 * statically-determined count is a fact of the same
 * kind as a definition's size, so the .st records
 * it — against the fold definition of a loop
 * writing, and against the caller of a countdown
 * recursion. A count that is not statically
 * determined records nothing. A statically-counted
 * loop writing is measured without materializing
 * its count sequence: the golden texts below were
 * captured from the materializing derivation
 * before this piece, and the new derivation must
 * reproduce them byte for byte apart from the
 * counts section it appends. */

const countHeads = "counts";

function stripCounts(text: string): string {
  const idx = text.indexOf(`\n${countHeads}\n`);
  return idx < 0 ? text : text.slice(0, idx);
}

const loopA1Counts = (t: number): string =>
  [
    "k: 42",
    "m: [* 0,] [+ (k + k + k + k + k + k + k + k),]",
    `acc: 0 (m ((0 ~ ${t}) ' [1 ~ ${t}]))~`,
    "r0: [+] acc",
  ].join("\n");

const loopA1FactoredCounts = (t: number): string =>
  [
    "k: 42",
    "m: [* 0,] [+ (k + k + k + k + k + k + k + k),]",
    `cnt: (0 ~ ${t}) ' [1 ~ ${t}]`,
    "steps: m cnt",
    "acc: 0 steps~",
    "r0: [+] acc",
  ].join("\n");

const downA1Counts = (t: number): string =>
  [
    "k: 42",
    "down: n a?",
    "\tn = 0: a",
    "\tdown (n - 1) (a + k + k + k + k + k + k + k + k)",
    `r0: down ${t} 0`,
  ].join("\n");

const GOLDEN_COUNTS: Record<string, string> = {
  "inline-0": "k   : Int\nm   : Int -> A\nacc : [Int A]\nr0  : Int\nsizes\nk   : 1\nm   : 24\nacc : 16\nr0  : 4",
  "factored-0": "k     : Int\nm     : A -> A\ncnt   : [Int ~Int]\nsteps : A\nacc   : [Int A]\nr0    : Int\nsizes\nk     : 1\nm     : 24\ncnt   : 9\nsteps : 3\nacc   : 4\nr0    : 4",
  "inline-1": "k   : Int\nm   : Int -> A\nacc : [Int Int]\nr0  : Int\nsizes\nk   : 1\nm   : 24\nacc : 16\nr0  : 4",
  "factored-1": "k     : Int\nm     : Int -> Int\ncnt   : [Int ~Int]\nsteps : Int\nacc   : [Int Int]\nr0    : Int\nsizes\nk     : 1\nm     : 24\ncnt   : 9\nsteps : 3\nacc   : 4\nr0    : 4",
  "inline-2": "k   : Int\nm   : Int -> A\nacc : [Int A]\nr0  : Int\nsizes\nk   : 1\nm   : 24\nacc : 16\nr0  : 4",
  "factored-2": "k     : Int\nm     : [Int Int] -> [Int Int]\ncnt   : [Int ~Int]\nsteps : [Int Int]\nacc   : [Int A]\nr0    : Int\nsizes\nk     : 1\nm     : 24\ncnt   : 9\nsteps : 3\nacc   : 4\nr0    : 4",
  "inline-10": "k   : Int\nm   : Int -> A\nacc : [Int A]\nr0  : Int\nsizes\nk   : 1\nm   : 24\nacc : 16\nr0  : 4",
  "factored-10": "k     : Int\nm     : [Int Int Int Int Int Int Int Int Int Int] -> [Int Int Int Int Int Int Int Int Int Int]\ncnt   : [Int ~Int]\nsteps : [Int Int Int Int Int Int Int Int Int Int]\nacc   : [Int A]\nr0    : Int\nsizes\nk     : 1\nm     : 24\ncnt   : 9\nsteps : 3\nacc   : 4\nr0    : 4",
  "inline-100": "k   : Int\nm   : Int -> A\nacc : [Int ~Int]\nr0  : Int\nsizes\nk   : 1\nm   : 24\nacc : 16\nr0  : 4",
  "factored-100": "k     : Int\nm     : [Int ~Int] -> [Int ~Int]\ncnt   : [Int ~Int]\nsteps : [Int ~Int]\nacc   : [Int ~Int]\nr0    : Int\nsizes\nk     : 1\nm     : 24\ncnt   : 9\nsteps : 3\nacc   : 4\nr0    : 4",
  "inline-10000": "k   : Int\nm   : Int -> A\nacc : [Int ~Int]\nr0  : Int\nsizes\nk   : 1\nm   : 24\nacc : 16\nr0  : 4",
  "factored-10000": "k     : Int\nm     : [Int ~Int] -> [Int ~Int]\ncnt   : [Int ~Int]\nsteps : [Int ~Int]\nacc   : [Int ~Int]\nr0    : Int\nsizes\nk     : 1\nm     : 24\ncnt   : 9\nsteps : 3\nacc   : 4\nr0    : 4",
  "down-10": "k    : Int\ndown : Int -> Int -> Int\nr0   : Int\nsizes\nk    : 1\ndown : 31\nr0   : 5",
  "down-10000": "k    : Int\ndown : Int -> Int -> Int\nr0   : Int\nsizes\nk    : 1\ndown : 31\nr0   : 5",
  "loopV-100": "m   : Int -> A\nacc : [Int ~Int]\nr0  : Int\nsizes\nm   : 24\nacc : 16\nr0  : 4",
  "loopB-100": "big : Int\nm   : Int -> A\nacc : [Int ~Int]\nr0  : Int\nsizes\nbig : 159\nm   : 10\nacc : 16\nr0  : 4",
};

test("type counts: a loop writing's statically-determined count is recorded against its fold definition", () => {
  const derived = deriveTypes(loopA1Counts(100));
  assert.deepEqual(derived.counts, [{ name: "r0", count: 100 }]);
  assert.equal(
    derived.text,
    [
      "k   : Int",
      "m   : Int -> A",
      "acc : [Int ~Int]",
      "r0  : Int",
      "sizes",
      "k   : 1",
      "m   : 24",
      "acc : 16",
      "r0  : 4",
      countHeads,
      "r0  : 100",
    ].join("\n"),
  );
  // The counts section parses back, apart from the types.
  const parsed = parseTypeFile(derived.text);
  assert.deepEqual(parsed.counts, [{ name: "r0", count: 100 }]);
  assert.deepEqual(parsed.sizes, [
    { name: "k", size: 1 },
    { name: "m", size: 24 },
    { name: "acc", size: 16 },
    { name: "r0", size: 4 },
  ]);
  // The header a counted file states is the plain one:
  // the counts, like the sizes, are not header facts.
  assert.deepEqual([...headerFromTypeFile(derived.text)], [...deriveHeader(loopA1Counts(100)).header]);
});

test("type counts: the non-materializing measurement reproduces the materializing derivation byte for byte", () => {
  const cases: [string, string][] = [];
  for (const t of [0, 1, 2, 10, 100, 10000]) {
    cases.push([`inline-${t}`, loopA1Counts(t)]);
    cases.push([`factored-${t}`, loopA1FactoredCounts(t)]);
  }
  for (const t of [10, 10000]) cases.push([`down-${t}`, downA1Counts(t)]);
  const bigBody = Array.from({ length: 40 }, (_, i) => `${i + 1} * ${i + 2}`).join(" + ");
  cases.push([
    "loopV-100",
    ["m: [* 0,] [+ (42 + (((3 < 2) | (4 < 3)) | 0)),]", "acc: 0 (m ((0 ~ 100) ' [1 ~ 100]))~", "r0: [+] acc"].join("\n"),
  ]);
  cases.push([
    "loopB-100",
    [`big: ${bigBody}`, "m: [* 0,] [+ (big),]", "acc: 0 (m ((0 ~ 100) ' [1 ~ 100]))~", "r0: [+] acc"].join("\n"),
  ]);
  for (const [label, src] of cases) {
    const derived = deriveTypes(src);
    assert.equal(stripCounts(derived.text), GOLDEN_COUNTS[label], label);
    const want = label.startsWith("loopV") || label.startsWith("loopB") ? 100 : Number(label.split("-")[1]);
    assert.deepEqual(derived.counts, [{ name: "r0", count: want }], label);
  }
});

test("type counts: a countdown recursion's call counts are recorded against the callers", () => {
  const down = ["down: n a?", "\tn = 0: a", "\tdown (n - 1) (a + 1)"];
  // A literal first argument, and a name chain
  // resolving to a literal definition.
  assert.deepEqual(deriveTypes([...down, "r: down 5 0", "s: down 9 0"].join("\n")).counts, [
    { name: "r", count: 5 },
    { name: "s", count: 9 },
  ]);
  assert.deepEqual(deriveTypes([...down, "N: 7", "r: down N 0"].join("\n")).counts, [
    { name: "r", count: 7 },
  ]);
  // A loop writing whose count is a name chain to a
  // literal records it the same way.
  assert.deepEqual(
    deriveTypes(
      ["k: 42", "N: 6", "m: [* 0,] [+ (k + k),]", "acc: 0 (m ((0 ~ N) ' [1 ~ N]))~", "r0: [+] acc"].join("\n"),
    ).counts,
    [{ name: "r0", count: 6 }],
  );
});

test("type counts: a count that is not statically determined records nothing", () => {
  const down = ["down: n a?", "\tn = 0: a", "\tdown (n - 1) (a + 1)"];
  const open: [string, string][] = [
    ["a parameter", [...down, "f: n? down n 0"].join("\n")],
    ["a computed expression", [...down, "r: down (40 + 2) 0"].join("\n")],
    ["an input name", [...down, "r: down N 0"].join("\n")],
    ["two different counts in one definition", [...down, "r: [down 3 0, down 4 0]"].join("\n")],
    [
      "a loop count resolving to a computed definition",
      ["k: 42", "N: 40 + 2", "m: [* 0,] [+ (k + k),]", "acc: 0 (m ((0 ~ N) ' [1 ~ N]))~", "r0: [+] acc"].join("\n"),
    ],
  ];
  for (const [label, src] of open) {
    const derived = deriveTypes(src);
    assert.deepEqual(derived.counts, [], label);
    assert.ok(!derived.text.split("\n").includes(countHeads), label);
    assert.deepEqual(parseTypeFile(derived.text).counts, [], label);
  }
});

test("type counts: a loop writing at 30,000,000 turns derives without materializing its count sequence", () => {
  // The materializing derivation of this source
  // OOM'd the sandbox (~2 GB) before this piece: the
  // count sequence is 30,000,000 sequences' worth of
  // heap. The statically-counted route measures the
  // expanded rows and a small-count surrogate
  // instead, and records the count. (The fold
  // definition's own line keeps its derived type:
  // the expanded run's answer for it lies past the
  // measurement's work bound at this count, exactly
  // as the hand-written down's does.)
  const derived = deriveTypes(loopA1Counts(30000000));
  assert.deepEqual(derived.counts, [{ name: "r0", count: 30000000 }]);
  assert.equal(
    derived.text,
    [
      "k   : Int",
      "m   : Int -> A",
      "acc : [Int ~Int]",
      "r0  : A",
      "sizes",
      "k   : 1",
      "m   : 24",
      "acc : 16",
      "r0  : 4",
      countHeads,
      "r0  : 30000000",
    ].join("\n"),
  );
});

test("a literal !_ in a derivation records no birth for it", () => {
  // The literal is a void: a void has no birth, so
  // the definition it bodies records A, and its
  // size is the one node it is. A produced !_ in
  // the same place records its computation's birth
  // (Int) instead — the two spellings are different
  // definitions, and the file says so. Neither
  // derivation crashes.
  assert.equal(deriveTypes("x : !_\ny : x + 3").text, "x : A\ny : Int\nsizes\nx : 1\ny : 3");
  assert.equal(deriveTypes("x : (1 / 0)\ny : x + 3").text, "x : Int\ny : Int\nsizes\nx : 4\ny : 3");
});

test("dynamic index types: position mouth pins Int, answer is the elements' join (2026-12-11)", () => {
  const derived = deriveTypes(
    ["xs : [10 20]", "g : [~xs] i ? xs ' i", "a : g xs 1"].join("\n"),
  );
  assert.match(derived.text, /^g\s+: \[Int ~Int\] -> Int -> Int$/mu);
  // Fields that disagree do not join: the record
  // stays unknown rather than extrapolating.
  const mixed = deriveTypes(
    ["pt :", "\tx : 3", "\ty : `s`", "f : [~k] ? pt ' k~"].join("\n"),
  );
  assert.match(mixed.text, /^f\s+: \[A ~A\] -> \?$/mu);
});

test("assertions section: designer axioms parse, print, and ride the header (2026-12-11)", () => {
  // The .st `assertions` section states mouth kinds
  // the designer asserts where derivation cannot
  // prove them. It is never derived: deriveTypes
  // writes no such section, and a file carrying one
  // reads back with the axioms attached to the
  // header signatures they name.
  const text = [
    "headC : [[A ~A] [A ~A] ~[A ~A]] -> [A ~A]",
    "assertions",
    "headC.0 : shapes 1 [scalar] 2 [record(?) ?]",
    "patsUnwrap.0 : record(scalar)",
  ].join("\n");
  const parsed = parseTypeFile(text);
  assert.deepEqual(
    parsed.assertions.map((a) => `${a.name}.${a.mouth} : ${printAssertedKind(a.kind)}`),
    [
      "headC.0 : shapes 1 [scalar] 2 [record(?) ?]",
      "patsUnwrap.0 : record(scalar)",
    ],
  );
  const header = headerFromTypeFile(text);
  assert.equal(
    printAssertedKind(header.get("headC")?.assertedMouths?.[0] as never),
    "shapes 1 [scalar] 2 [record(?) ?]",
  );
  // A name with no type line still carries its axiom.
  assert.equal(
    printAssertedKind(header.get("patsUnwrap")?.assertedMouths?.[0] as never),
    "record(scalar)",
  );
  // Round-trip of every spelling, nested shapes in
  // parentheses where they would otherwise merge.
  for (const spelling of [
    "?",
    "scalar",
    "record(record(scalar))",
    "shapes 1 [scalar] 2 [record(?) ?] tail ?",
    "shapes 2 [(shapes 1 [scalar]) ?]",
  ]) {
    assert.equal(printAssertedKind(parseAssertedKind(spelling)), spelling);
  }
  // A malformed axiom is a format error, refused
  // loudly — never misread.
  assert.throws(() => parseAssertedKind("shapes 2 [scalar]"), /does not parse/u);
  assert.throws(() => parseAssertedKind("record scalar"), /does not parse/u);
  assert.throws(
    () => parseTypeFile("assertions\nheadC : scalar"),
    /does not parse/u,
  );
  // Derivation never invents an axiom.
  assert.ok(!deriveTypes("f : [[~h] ~tl] ? h").text.includes("assertions"));
});
