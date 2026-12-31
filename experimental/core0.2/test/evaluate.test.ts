import assert from "node:assert/strict";
import { test } from "node:test";

import { evaluateProgram, printValue } from "../src/evaluate.js";
import { SignSyntaxError } from "../src/syntax.js";

/** Values of the non-definition lines, printed. */
function lineValues(source: string): string[] {
  const { values } = evaluateProgram(source);
  return values
    .filter((v) => !v.text.includes(" : "))
    .map((v) => (v.notYet !== undefined ? "not-yet" : printValue(v.value as never)));
}

function allValues(source: string): string[] {
  const { values } = evaluateProgram(source);
  return values.map((v) => (v.notYet !== undefined ? "not-yet" : printValue(v.value as never)));
}

test("arithmetic composes through point-free stages: [+ 2] [* 3] 5 = 21", () => {
  assert.deepEqual(lineValues("[+ 2] [* 3] 5"), ["21"]);
  assert.deepEqual(lineValues("[+ 1] [* 2] 5"), ["12"]);
});

test("two spaces group looser than one: + 2  * 4  5 = 28, [+ 2]  [* 3] 4 = 14", () => {
  assert.deepEqual(lineValues("[+ 2] [* 4] 5"), ["28"]);
  assert.deepEqual(lineValues("+ 2  * 4  5"), ["28"]);
  assert.deepEqual(lineValues("[+ 2] ([* 3] 4)"), ["14"]);
  assert.deepEqual(lineValues("[+ 2]  [* 3] 4"), ["14"]);
  // One space still composes first: (4 + 2) * 3.
  assert.deepEqual(lineValues("[+ 2] [* 3] 4"), ["18"]);
});

test("definitions are functions; names take their values (V9)", () => {
  assert.deepEqual(
    allValues("inc : [x ? x + 1]\ninc 5"),
    ["<function>", "6"],
  );
});

test("a repeated definition is inert: the first definition wins", () => {
  // Both `a` lines report the first definition's value
  // (the duplicate's own line included), references
  // resolve to the first `f`, and `b` is computed from
  // both firsts — the same answers the compiled stages
  // give. (A later-wins reading would give a = 2 and
  // b = 12 here.)
  const src = [
    "a : 1",
    "a : 2",
    "f : x ? x + 1",
    "f : x ? x + 10",
    "b : f a",
  ].join("\n");
  assert.deepEqual(allValues(src), ["1", "1", "<function>", "<function>", "2"]);
});

test("a sequence is a value; folds and maps read it whole", () => {
  assert.deepEqual(
    lineValues("pairs : 1 2 3 4 5\n[+] pairs\n[* 2,] pairs"),
    ["15", "2 4 6 8 10"],
  );
});

test("identity: i : _ applied is the argument itself (V2)", () => {
  assert.deepEqual(lineValues("i : _\ni 5\ni 1 2 3"), ["5", "1 2 3"]);
});

test("comparisons give the left side or !_ (V6)", () => {
  assert.deepEqual(lineValues("0 < 5\n5 < 0\n0 <= 0 < 5\n0 <= 5 < 5"), ["0", "!_", "0", "!_"]);
  // A three-term order chain answers its middle term.
  assert.deepEqual(lineValues("1 < 2 < 3\n3 > 2 > 1"), ["2", "2"]);
  assert.deepEqual(lineValues("1 == 1 == 1\n2 == 3 == 3\n1 == (3 < 2) == 1"), ["1", "!_", "!_"]);
});

test("the unit form: a literal 0 or 1 beside a subject answers the subject (2026-12-06)", () => {
  // The spellings of the same bound check agree: in
  // the unit forms the unit side is a bound, not the
  // subject, so the comparison filters the subject.
  assert.deepEqual(lineValues("x : 5\n0 < x\nx > 0\n1 <= x\nx >= 1"), ["5", "5", "5", "5"]);
  assert.deepEqual(lineValues("x : 5\n0 <= x\n1 >= x"), ["5", "!_"]);
  assert.deepEqual(lineValues("x : 0\n0 < x\n1 <= x\n0 <= x"), ["!_", "!_", "0"]);
  assert.deepEqual(lineValues("x : 0 - 3\nx < 0\n0 > x\n0 >= x"), ["-3", "-3", "-3"]);
  // The unit 1 pairs only with the inclusive
  // operators: `1 < x` and `1 > x` are not unit forms
  // and keep the standing left witness.
  assert.deepEqual(lineValues("x : 5\n1 < x\n1 > x"), ["1", "!_"]);
  // The Float spellings of the units carry the same rule.
  assert.deepEqual(lineValues("x : 5\n0.0 < x\n1.0 <= x\n1.0 < x"), ["5", "5", "1.0"]);
  // The subject may be any non-literal expression, and
  // its own value is the answer.
  assert.deepEqual(lineValues("x : 0\n0 < x + 1"), ["1"]);
  assert.deepEqual(lineValues("x : 4\n0 < (x + 1)"), ["5"]);
  assert.deepEqual(lineValues("x : 5.5\n0 < x"), ["5.5"]);
  assert.deepEqual(lineValues("u : 0r10\n0 < u"), ["0r10"]);
  // Only the units 0 and 1: any other literal bound keeps
  // the left witness.
  assert.deepEqual(lineValues("x : 7\n5 < x"), ["5"]);
  assert.deepEqual(lineValues("x : 5\nx < 10"), ["5"]);
  // A unit beside a bare literal is a constant
  // proposition, not a condition on a subject: the left
  // stands. Two units likewise.
  assert.deepEqual(lineValues("0 < 5\n0 < 1\n1 > 0\n0 <= 0\n5 > 0"), ["0", "0", "1", "0", "5"]);
  // The word spellings are bit-words, not the number
  // family's units: they keep the left witness.
  assert.deepEqual(lineValues("x : 5\n0r0 < x\n0r1 <= x"), ["0r0", "0r1"]);
  // A char orders by its code beside an Int, as `=`
  // already compared the mix: the unit form answers the
  // subject, the char itself.
  assert.deepEqual(lineValues("c : \\b\n0 < c"), ["\\b"]);
  // Chains are untouched: the range reading still
  // answers the middle term.
  assert.deepEqual(lineValues("x : 2\n0 < x < 3"), ["2"]);
  assert.deepEqual(lineValues("x : 7\n5 < x < 10"), ["7"]);
});

test("the unit form's witness flows into the surrounding operators (2026-12-06)", () => {
  // An arithmetic operand: the subject flows in; the
  // failed side stays !_ and feeds the prescribed value,
  // exactly as before.
  assert.deepEqual(lineValues("x : 5\n(0 < x) + 1"), ["6"]);
  assert.deepEqual(lineValues("x : 0 - 3\n(0 < x) + 1"), ["1"]);
  assert.deepEqual(lineValues("x : 0 - 3\n(x < 0) + 1"), ["-2"]);
  // A rescue: the held side is the subject now.
  assert.deepEqual(lineValues("x : 5\n(0 < x) | 7"), ["5"]);
  assert.deepEqual(lineValues("x : 0 - 3\n(0 < x) | 7"), ["7"]);
  // A guard reads presence only: unchanged either way.
  assert.deepEqual(lineValues("x : 5\n(0 < x) & 9"), ["9"]);
  assert.deepEqual(lineValues("x : 0 - 3\n(0 < x) & 9"), ["!_"]);
  // A call argument: the subject is what is passed; a
  // failed check passes nothing, as before.
  assert.deepEqual(lineValues("f : y ? y * 10\nx : 5\nf (0 < x)"), ["50"]);
  assert.deepEqual(lineValues("f : y ? y * 10\nx : 0 - 3\nf (0 < x)"), ["!_"]);
  // A sequence element.
  assert.deepEqual(lineValues("x : 5\n[0 < x]"), ["5"]);
});

test("the unit form in point-free spelling: [0 <] answers its subject (2026-12-06)", () => {
  // A point-free comparison answers exactly what the
  // infix comparison of the same spelling answers. A
  // core whose fixed side was written as the unit
  // literal carries the unit mark from its tree — the
  // record holds only the fixed value, which cannot
  // tell a unit literal from a name holding 0 — so
  // the six unit forms filter the subject here too.
  // The unit 0 pairs with all four operators.
  assert.deepEqual(lineValues("[0 <] 5\n[0 <] 0\n[0 <] (0 - 3)"), ["5", "!_", "!_"]);
  assert.deepEqual(lineValues("[0 >] (0 - 3)\n[0 >] 5"), ["-3", "!_"]);
  assert.deepEqual(lineValues("[0 <=] 5\n[0 <=] 0\n[0 <=] (0 - 3)"), ["5", "0", "!_"]);
  assert.deepEqual(lineValues("[0 >=] (0 - 3)\n[0 >=] 5"), ["-3", "!_"]);
  // The unit 1 pairs only with the inclusive
  // operators; [1 <] and [1 >] are not unit forms and
  // keep the standing witness, answering the fixed 1.
  assert.deepEqual(lineValues("[1 <=] 5\n[1 <=] 0\n[1 >=] 0\n[1 >=] 5"), ["5", "!_", "0", "!_"]);
  assert.deepEqual(lineValues("[1 <] 5\n[1 <] 0\n[1 >] 0\n[1 >] 5"), ["1", "!_", "1", "!_"]);
  // The unit on the right: the argument is the
  // subject on the left of the spelled comparison,
  // which the standing witness already answers —
  // the strict pairings with 1 included.
  assert.deepEqual(lineValues("[< 0] (0 - 3)\n[< 0] 5\n[> 0] 5\n[<= 1] 0\n[>= 1] 5\n[< 1] 0\n[> 1] 5"), ["-3", "!_", "5", "0", "5", "0", "5"]);
  // Non-unit fixed sides are unchanged, on either side.
  assert.deepEqual(lineValues("[5 <] 7\n[5 <] 3\n[< 5] 3\n[2 <=] 3\n[>= 5] 7"), ["5", "!_", "3", "2", "7"]);
  // The mark comes from the tree: a name that holds
  // 0 is not the unit literal, and a fixed side that
  // is an expression is not one either; a bracketed
  // unit literal is, as in the infix reading.
  assert.deepEqual(allValues("x : 0\n[x <] 5"), ["0", "0"]);
  assert.deepEqual(allValues("x : 0\n[x + 0 <] 5"), ["0", "0"]);
  assert.deepEqual(lineValues("[(0) <] 5"), ["5"]);
  // The subject may itself be a unit value: it is
  // answered by role, as a named subject is in infix.
  assert.deepEqual(lineValues("[0 <] 1"), ["1"]);
  // The mark rides the record: through a definition,
  // a composition, and the ,map mark.
  assert.deepEqual(allValues("p : [0 <]\np 5\np 0"), ["<function>", "5", "!_"]);
  assert.deepEqual(lineValues("[0 <] [* 2] 3\n[* 2] [0 <] 3"), ["6", "6"]);
  assert.deepEqual(lineValues("s : [0 5 -3 7]\n[0 <,] s"), ["5 7"]);
  // A !_ argument compares with nothing: the
  // application answers !_, as before.
  assert.deepEqual(lineValues("[0 <] (1 / 0)"), ["!_"]);
  // The point-free comparison path reads Ints only —
  // a standing boundary of the path, unchanged: a
  // Float-spelled unit, a Float or UInt subject, and
  // a word-spelled fixed side all stay unread there,
  // where the infix path reads them.
  assert.deepEqual(lineValues("[0.0 <] 5\n[1.0 <=] 5\n[0 <] 5.5\n[0 <] 0r10\n[0r0 <] 5"), ["not-yet", "not-yet", "not-yet", "not-yet", "not-yet"]);
});

test("the question = holds a scalar seat: a list is =='s question (eq-scalar-seat, #313 Q1)", () => {
  // `=` compares scalars by value; a present list on
  // either side is outside its seat and answers `!_`
  // with an eq-scalar-seat notice, even the same list
  // against itself. `==` asks whether the contents
  // all agree, as before.
  assert.deepEqual(lineValues("u : 1 2 3\nu = u"), ["!_"]);
  assert.deepEqual(lineValues("u : 1 2 3\nu == u"), ["1 2 3"]);
  assert.deepEqual(lineValues("a : [1 2]\na = a"), ["!_"]);
  assert.deepEqual(lineValues("a : [1 2]\nb : a\na = b"), ["!_"]); // an alias is still a list
  assert.deepEqual(lineValues("[1 2] = [1 2]"), ["!_"]);
  assert.deepEqual(lineValues("[1 2] = [1 3]"), ["!_"]);
  assert.deepEqual(lineValues("[1 2] == [1 2]"), ["1 2"]); // == still compares the contents themselves
  assert.deepEqual(lineValues("[1 2] = 3\n3 = [1 2]"), ["!_", "!_"]);
  assert.deepEqual(lineValues("a : [1 2 3]\nb : a ' [0 ~ 1]\nb = b"), ["!_"]);
  // Strings stand outside the seat too; text equality
  // is ==, text order keeps its reading.
  assert.deepEqual(lineValues("`ab` = `ab`"), ["!_"]);
  assert.deepEqual(lineValues("`ab` == `ab`"), ["`ab`"]);
  assert.deepEqual(lineValues("`ab` < `cd`"), ["`ab`"]);
  // Chains fold right; a list link voids the chain.
  assert.deepEqual(lineValues("a : [1 2]\na = a = a"), ["!_"]);
  // The scalar seat itself, by value across births.
  assert.deepEqual(lineValues("1 = 1\n1 = 2\n2/2 = 1\n||1 2 3|| = ||4 5 6|| = 3"), ["1", "!_", "1/1", "3"]);
  // The seat answers by name, not silently.
  const { notices } = evaluateProgram("u : 1 2 3\nu = u");
  assert.deepEqual(notices.map((n) => n.reason), ["eq-scalar-seat"]);
});

test("the scalar seat over structures and ranges; function addresses stand inside it (eq-scalar-seat)", () => {
  assert.deepEqual(allValues("s :\n\tx : 1\n\ty : 2\ns = s"), ["[x : 1 y : 2]", "!_"]);
  assert.deepEqual(allValues("s :\n\tx : 1\nt :\n\tx : 1\ns = t"), ["[x : 1]", "[x : 1]", "!_"]);
  assert.deepEqual(allValues("s :\n\tx : 1\nt :\n\tx : 1\ns == t"), ["[x : 1]", "[x : 1]", "[x : 1]"]);
  assert.deepEqual(lineValues("r : (1 ~ 5)\nr = r"), ["!_"]);
  assert.deepEqual(lineValues("(1 ~ 5) == (1 ~ 5)"), ["1 ~ 5"]);
  assert.deepEqual(lineValues("(1 ~ 5) = [1 2 3 4 5]"), ["!_"]);
  // An address is a scalar: a place beside a place
  // compares by address, beside a number it is the
  // carried mix.
  assert.deepEqual(lineValues("0x1000 = 0x1000\n0x1000 = 0x2000"), ["0x1000", "!_"]);
  // A lifted function's identity is its address (R62):
  // two instances of the same tree live at the same one.
  const prog = "mk : n ? x ? x + n\na3 : mk 3\nb3 : mk 3\na4 : mk 4\n";
  const same = lineValues(prog + "$a3 = $b3");
  assert.notEqual(same[same.length - 1], "!_");
  assert.notEqual(same[same.length - 1], "not-yet");
  const diff = lineValues(prog + "$a3 = $a4");
  assert.equal(diff[diff.length - 1], "!_");
  assert.deepEqual(lineValues("f : x ? x\n$f = 0x1000"), ["!_"]); // a function's address and a place are not the same one
});

test("a char beside an Int or a UInt compares by its code (2026-12-06)", () => {
  // The reference guide puts chars and the Number family
  // in the one target set of `=`, and a char beside a
  // Float already compared by value; the Int/UInt mix
  // follows the same reading — the magnitude the char
  // carries is its code.
  assert.deepEqual(lineValues("\\a = 97\n97 = \\a\n\\a = 98"), ["\\a", "97", "!_"]);
  assert.deepEqual(lineValues("\\a = 0r61\n\\a = 0r62"), ["\\a", "!_"]);
  assert.deepEqual(lineValues("\\a = 97 = 97.0"), ["\\a"]); // the chain holds through the family
  assert.deepEqual(lineValues("\\a == 97"), ["!_"]); // == stays within the kind
});

test("the scalar seat in branch conditions; a produced !_ beside = answers !_ (eq-scalar-seat)", () => {
  // Recursion termination reads `=` over present
  // parameters exactly as before.
  const down = "down : n a ?\n\tn = 0 : a\n\tdown (n - 1) (a + 1)\ndown 5 0";
  assert.deepEqual(allValues(down), ["<function>", "5"]);
  // The branch question over a sequence is not `=`'s:
  // the seat answers !_ and the branch falls through,
  // the same object or an equal-but-separate one.
  // `==` takes the branch on deep agreement.
  assert.deepEqual(allValues("a : [1 2]\nf : x ?\n\tx = a : 10\n\t20\nf a"), ["1 2", "<function>", "20"]);
  assert.deepEqual(allValues("a : [1 2]\nf : x ?\n\tx == a : 10\n\t20\nf a"), ["1 2", "<function>", "10"]);
  // A produced !_ is not the same as anything, not even
  // another produced !_.
  assert.deepEqual(lineValues("x : 5\nx = (1 / 0)"), ["!_"]);
  assert.deepEqual(lineValues("(1 / 0) = (2 / 0)"), ["!_"]);
  assert.deepEqual(lineValues("x : 5\nx == (1 / 0)"), ["!_"]);
});

test("!= keeps the scalar seat of =: composites answer !_ (eq-scalar-seat, #313 Q1)", () => {
  // `!=` is the negation of the question `=`, exactly
  // as `!==` is the negation of the deep `==` — and the
  // negation keeps its operator's seat. With both
  // sides present and either outside the scalar seat,
  // `!=` answers `!_`: two deep-equal sequences no
  // longer answer the left for `!=` and for `==` at
  // once, and deep-unequal ones are `!==`'s question.
  assert.deepEqual(lineValues("a : [1 2]\nb : [1 2]\na != b"), ["!_"]);
  assert.deepEqual(lineValues("a : [1 2]\nb : [1 2]\na !== b"), ["!_"]);
  assert.deepEqual(lineValues("a : [1 2]\na != a"), ["!_"]);
  assert.deepEqual(lineValues("[1 2] != [1 3]"), ["!_"]);
  assert.deepEqual(lineValues("[1 2] !== [1 3]"), ["1 2"]);
  assert.deepEqual(lineValues("[1 2] != 3"), ["!_"]);
  assert.deepEqual(lineValues("`ab` != `ab`\n`ab` != `cd`\n`ab` !== `cd`"), ["!_", "!_", "`ab`"]);
  // Ranges and structures likewise.
  assert.deepEqual(lineValues("(1 ~ 5) != (1 ~ 5)"), ["!_"]);
  assert.deepEqual(lineValues("(1 ~ 5) !== (1 ~ 5)"), ["!_"]);
  assert.deepEqual(allValues("s :\n\tx : 1\nt :\n\tx : 1\ns != t"), ["[x : 1]", "[x : 1]", "!_"]);
  assert.deepEqual(allValues("s :\n\tx : 1\ns != s"), ["[x : 1]", "!_"]);
  // Scalar != is unchanged: the left when unequal.
  assert.deepEqual(lineValues("1 != 2\n1 != 1"), ["1", "!_"]);
  // A lifted function's identity is its address (R62):
  // the same tree lives at the same one, so != between
  // two instances of it is `!_`, and against another
  // tree's address it is the address itself.
  const prog = "mk : n ? x ? x + n\na3 : mk 3\nb3 : mk 3\na4 : mk 4\n";
  const same = lineValues(prog + "$a3 != $b3");
  assert.equal(same[same.length - 1], "!_");
  const diff = lineValues(prog + "$a3 != $a4");
  assert.notEqual(diff[diff.length - 1], "!_");
  assert.notEqual(diff[diff.length - 1], "not-yet");
  // An address beside a composite is outside the seat
  // on the composite side; the address-number mix
  // keeps its carried `!_` and is untouched.
  assert.deepEqual(lineValues("0x1000 != [1 2]"), ["!_"]);
  assert.deepEqual(lineValues("0x1000 != 0x2000\n0x1000 != 4096"), ["0x1000", "!_"]);
  // The char mix negates the `=` reading, by code.
  assert.deepEqual(lineValues("\\a != 97\n\\a != 98\n\\a != 0r61"), ["!_", "\\a", "!_"]);
  // Chains fold right: the inner composite link
  // answers !_ (with the seat notice), and the outer
  // link then reads the void law — the survivor
  // stands. The = chain voids instead, as !_ beside
  // = always does.
  assert.deepEqual(lineValues("a : [1 2]\nb : [1 2]\na != b != a"), ["1 2"]);
  assert.deepEqual(lineValues("a : [1 2]\na = a = a"), ["!_"]);
  assert.deepEqual(lineValues("1 != 2 != 1"), ["1"]);
  // Point-free forms keep the seat too.
  assert.deepEqual(lineValues("a : [1 2]\nb : [1 2]\n[!= b] a"), ["!_"]);
  assert.deepEqual(lineValues("[= 3] [1 2]"), ["!_"]);
  assert.deepEqual(lineValues("[!= 3] 4"), ["4"]);
  // The void law stands beside composites untouched:
  // a produced !_ is strictly not equal to what is there.
  assert.deepEqual(lineValues("(3 < 2) != [1 2]"), ["1 2"]);
  assert.deepEqual(lineValues("[1 2] != (3 < 2)"), ["1 2"]);
});

test("!_ is the unit of arithmetic on both sides (V5)", () => {
  assert.deepEqual(lineValues("(3 < 2) - 2\n3 / (3 < 2)"), ["2", "3"]);
});

test("division by zero and overflow are !_ with a notice (V5, V11)", () => {
  const { values, notices } = evaluateProgram("5 / 0\n9223372036854775807 + 1\n2 ^ -1");
  assert.deepEqual(values.map((v) => printValue(v.value as never)), ["!_", "!_", "!_"]);
  assert.deepEqual(notices.map((n) => n.reason), ["zero-division", "int-overflow", "no-operation"]);
});

test("a leftover function at a line root is !_ (V4); id in arithmetic too (R87)", () => {
  assert.deepEqual(lineValues("inc : [x ? x + 1]\ninc\ni : _\ni + 1\ni == 1"), ["!_", "1", "!_"]);
});

test("the product's unit law and R61 order (V4)", () => {
  const src = [
    "inc : [x ? x + 1]",
    "double : [x ? x * 2]",
    "(inc , (3 < 2)) 5",
    "(inc , double) 5",
    "(inc , double , double) 5",
    "((inc , double) , double) 5",
    "(inc , 3) 5",
    "1 , 2 , 3",
  ].join("\n");
  assert.deepEqual(lineValues(src), ["6", "5", "5", "10", "3 5", "1 2 3"]);
});

test("logic: & short-circuits, | and ; read function edges (V7)", () => {
  const src = [
    "inc : [x ? x + 1]",
    "double : [x ? x * 2]",
    "((3 < 2) | inc) 5",
    "(inc | double) 5",
    "(inc ; 3) 5",
    "(inc ; double) 5",
    "3 ; 4",
    "(3 < 2) & (5 / 0)",
  ].join("\n");
  const { values, notices } = evaluateProgram(src);
  const printed = values
    .filter((v) => !v.text.includes(" : "))
    .map((v) => printValue(v.value as never));
  assert.deepEqual(printed, ["6", "5", "3 5", "5", "!_", "!_"]);
  assert.equal(notices.length, 0); // & never read its right side
});

test("an undefined name is a name of !_ (R21); its mouth swallows nothing else", () => {
  assert.deepEqual(lineValues("nosuchname\ninc : [x ? x + 1]\ninc (3 < 2)"), ["!_", "!_"]);
});

test("parameters shadow definitions; outer names still read (V9)", () => {
  const src = ["x : 5", "g : [x ? x + 1]", "g 2", "x + 1"].join("\n");
  assert.deepEqual(lineValues(src), ["3", "6"]);
});

test("partial application and surplus stacking (R35)", () => {
  const src = ["add : [x y ? x + y]", "add 1 2", "add 1", "[x ? x] 1 2 3"].join("\n");
  assert.deepEqual(lineValues(src), ["3", "!_", "1 2 3"]);
});

test("forms outside the subset are refused by name, not answered (V12)", () => {
  const { values } = evaluateProgram("x : 0q101");
  assert.equal(values[0]?.notYet !== undefined, true); // a literal form the subset does not read
});

test("a range is an interval value; == is its data (§3.7)", () => {
  assert.deepEqual(lineValues("1 ~ 5"), ["1 ~ 5"]);
  assert.deepEqual(lineValues("5 ~ 1"), ["5 ~ 1"]); // the numbers decreasing — not empty
  assert.deepEqual(lineValues("(1 ~ 5) == (1 ~ 5)"), ["1 ~ 5"]);
  assert.deepEqual(lineValues("(1 ~ 5) == (1 ~ 6)"), ["!_"]);
  assert.deepEqual(lineValues("(5 ~ 1) == (1 ~ 5)"), ["!_"]); // direction is data
});

test("a range reads as its numbers when gotten (R26)", () => {
  assert.deepEqual(lineValues("(5 ~ 1) ' 0"), ["5"]);
  assert.deepEqual(lineValues("(5 ~ 1) ' 1"), ["4"]);
  assert.deepEqual(lineValues("(1 ~ 3) ' -1"), ["3"]);
  assert.deepEqual(lineValues("(5 ~ 1) ' 1~"), ["4 3 2 1"]);
  assert.deepEqual(lineValues("(1 ~ 5) ' [1 ~ 2]"), ["2 3"]);
});

test("the stepped ranges are open sequences, capped by a following ~ (§3.7)", () => {
  assert.deepEqual(lineValues("1 ~+ 2"), ["1 ~+ 2"]); // no end: a lazy, open sequence
  assert.deepEqual(lineValues("(1 ~+ 2 ~ 7) ' 1~"), ["3 5 7"]);
  assert.deepEqual(lineValues("(1 ~* 2 ~ 256) ' [0 ~ 2]"), ["1 2 4"]);
  assert.deepEqual(lineValues("(1 ~* 2 ~ 256) ' -1"), ["256"]);
  assert.deepEqual(lineValues("(10 ~- 3 ~ 1) ' 0~"), ["10 7 4 1"]);
  assert.deepEqual(lineValues("(8 ~/ 2) ' [0 ~ 2]"), ["8 4 2"]);
  assert.deepEqual(lineValues("(2 ~^ 2 ~ 256) ' [0 ~ 3]"), ["2 4 16 256"]); // each term raised to the param
  assert.deepEqual(lineValues("(1 ~+ 2) == (1 ~+ 2)"), ["1 ~+ 2"]);
  assert.deepEqual(lineValues("(1 ~+ 2) == (1 ~+ 3)"), ["!_"]);
  assert.deepEqual(lineValues("((1 ~ 5) ~+ 2) ' 0~"), ["1 3 5"]); // re-stepping keeps the end
});

test("a !_ range end voids the whole range; an open progression has no end seat (range-end-void, #313 Q1)", () => {
  // Every written seat must stand: a !_ end, cap, or
  // step leaves the range expression unestablished and
  // the whole is !_ — never an open descriptor. The
  // open progression written without an end seat is a
  // different writing and stands.
  const V = "(1 / 0)";
  assert.deepEqual(lineValues(`(5 ~ ${V}) ' 0`), ["!_"]);
  assert.deepEqual(lineValues(`(5 ~ ${V})`), ["!_"]);
  assert.deepEqual(
    allValues(`r : (1 ~+ 2 ~ ${V})\nr ' 0`),
    ["!_", "!_"],
  );
  assert.deepEqual(lineValues(`(\\a ~ ${V}) ' 0`), ["!_"]);
  assert.deepEqual(lineValues(`((1 ~ 5) ~ ${V}) ' -1`), ["!_"]);
  assert.deepEqual(lineValues(`((5 ~ ${V}) ~ 9) ' -1`), ["!_"]);
  assert.deepEqual(lineValues(`(5 ~ ${V}) == (5 ~+ 1)`), ["!_"]);
  assert.deepEqual(lineValues(`[~ ${V}] 5`), ["!_"]);
  assert.deepEqual(lineValues(`(${V} ~ 5)`), ["!_"]);
  assert.deepEqual(lineValues(`(5 ~+ ${V})`), ["!_"]);
  // No end seat written: the open progression stands.
  assert.deepEqual(lineValues("(5 ~+ 1) ' 0"), ["5"]);
  assert.deepEqual(lineValues("(5 ~ 9) ' 0"), ["5"]);
});

test("a range point-free is a plain two-argument function (R32)", () => {
  assert.deepEqual(lineValues("[~+] 1 2"), ["1 ~+ 2"]);
  assert.deepEqual(lineValues("[1 ~+ 2]"), ["1 ~+ 2"]);
  assert.deepEqual(lineValues("(([~*] 1 2) ~ 100) ' 3"), ["8"]);
});

test("negative reading and range firing (designer, 2026-12-13)", () => {
  // -3 is the negative literal, -x is sign inversion (mouth or
  // definition name), binary - stands with spaces both sides,
  // and f a -1 keeps -1 as the second argument.
  assert.deepEqual(lineValues("a : -3\na"), ["-3"]);
  assert.deepEqual(lineValues("x : 5\n-x"), ["-5"]);
  assert.deepEqual(lineValues("f : x ? -x\nf 5"), ["-5"]);
  assert.deepEqual(lineValues("a : 10\nb : 3\na - b"), ["7"]);
  assert.deepEqual(lineValues("a : 10\nb : 3\na-b"), ["7"]);
  assert.deepEqual(lineValues("f : a b ? a - b\nf 10 -1"), ["11"]);
  // A range block is an iterator; a bracket mouth pulls its
  // terms, the limit decided from both directions. A fixed
  // mouth closes against an open range; a greedy spread mouth
  // against an open range never decides and binds !_.
  assert.deepEqual(lineValues("[[x y] ? x + y] [1 ~+ 3]"), ["5"]);
  assert.deepEqual(lineValues("[[x y] ? x + y] [1 ~+ 1]"), ["3"]);
  assert.deepEqual(lineValues("[[x ~xs] ? [* 2,] [+] xs~] [1~10]"), ["108"]);
  assert.deepEqual(lineValues("[[x ~xs] ? xs] [1 ~+ 1]"), ["!_"]);
  assert.deepEqual(lineValues("[[~xs] ? xs] [1 ~+ 1]"), ["!_"]);
  // Postfix ~ fires the iterator on the spot: finite answers
  // its terms, infinite is !_ (contradiction, not a hang).
  assert.deepEqual(lineValues("[1 ~ 10]~"), ["1 2 3 4 5 6 7 8 9 10"]);
  assert.deepEqual(lineValues("[1 ~+ 1]~"), ["!_"]);
});

test("a char range: the birth follows the start, the rest is read by code (§3.7)", () => {
  assert.deepEqual(lineValues("\\a ~ \\e"), ["\\a ~ \\e"]);
  assert.deepEqual(lineValues("(\\a ~ \\e) ' 1"), ["\\b"]); // a single get answers a Char
  assert.deepEqual(lineValues("(\\a ~ \\e) ' [0 ~ 2]"), ["\\a \\b \\c"]); // a slice answers the Char terms
  assert.deepEqual(lineValues("(\\a ~ \\e) ' 1~"), ["\\b \\c \\d \\e"]);
  assert.deepEqual(lineValues("(\\a ~ \\e) ' ~1"), ["\\b"]); // the one-position key keeps the vessel
  assert.deepEqual(lineValues("(\\a ~ \\e) ' -1"), ["\\e"]); // from the back, as with Int ranges
  assert.deepEqual(lineValues("(\\a ~ \\e) ' 9"), ["!_"]); // past the end, as with Int ranges
  assert.deepEqual(lineValues("(\\e ~ \\a) ' [0 ~ 4]"), ["\\e \\d \\c \\b \\a"]); // descending walks down
  assert.deepEqual(lineValues("(\\a ~ \\e) ' [2 ~ 0]"), ["\\c \\b \\a"]); // a descending key walks back
  // The end is only a bound, read by code, whichever birth it carries.
  assert.deepEqual(lineValues("(\\a ~ 101) ' 4"), ["\\e"]); // a char range ending at code 101
  assert.deepEqual(lineValues("(97 ~ \\e) ' 1"), ["98"]); // an Int range bounded by \e's code
  assert.deepEqual(lineValues("97 ~ \\e"), ["97 ~ 101"]); // and it prints as the Int range it is
});

test("the stepped char ranges step by code, and re-stepping keeps the end (§3.7)", () => {
  assert.deepEqual(lineValues("(\\a ~+ 2) ' [0 ~ 3]"), ["\\a \\c \\e \\g"]);
  assert.deepEqual(lineValues("(\\a ~+ 2 ~ \\g) ' 0~"), ["\\a \\c \\e \\g"]); // capped by a following ~
  assert.deepEqual(lineValues("((\\a ~ \\z) ~+ 2) ' [0 ~ 3]"), ["\\a \\c \\e \\g"]); // re-stepped, end kept
  assert.deepEqual(lineValues("((\\a ~ \\z) ~+ 2)"), ["\\a ~+ 2 ~ \\z"]); // and printed in its birth
  // A step onto a code no char can stand for has no arrow: the
  // walk ends there, as an Int walk ends at its overflow.
  assert.deepEqual(lineValues("(\\\uD7FF ~ \\\uE000) ' 0"), ["\\\uD7FF"]); // the surrogate gap is not stepped over
  assert.deepEqual(lineValues("(\\\uD7FF ~ \\\uE000) ' 1"), ["!_"]);
});

test("range == is birth-sensitive: the birth is part of the data (V6)", () => {
  assert.deepEqual(lineValues("(\\a ~ \\e) == (\\a ~ \\e)"), ["\\a ~ \\e"]);
  assert.deepEqual(lineValues("(\\a ~ \\e) == (97 ~ 101)"), ["!_"]); // the same codes, a different birth
  assert.deepEqual(lineValues("(97 ~ 101) == (\\a ~ \\e)"), ["!_"]);
});

test("a range point-free over chars goes through the same path (R32)", () => {
  assert.deepEqual(lineValues("[~] \\a \\e"), ["\\a ~ \\e"]);
  assert.deepEqual(lineValues("[~+] \\a 2"), ["\\a ~+ 2"]);
  assert.deepEqual(lineValues("[\\a ~] \\e"), ["\\a ~ \\e"]); // the start fixed in the bracket
  assert.deepEqual(lineValues("([~] \\a \\e) ' 0"), ["\\a"]);
});

test("strings and chars: a string is a List of chars (§2)", () => {
  assert.deepEqual(lineValues("s : `hello`\ns"), ["`hello`"]);
  assert.deepEqual(lineValues("\\a"), ["\\a"]);
  assert.deepEqual(lineValues("`ab` ' 0"), ["\\a"]);
  assert.deepEqual(lineValues("`ab` ' -1"), ["\\b"]);
  assert.deepEqual(lineValues("`abc` ' 1~"), ["`bc`"]);
  assert.deepEqual(lineValues("`abc` ' [2 ~ 0]"), ["`cba`"]); // a descending slice walks back
  assert.deepEqual(lineValues("`ab` == `ab`"), ["`ab`"]);
  assert.deepEqual(lineValues("`ab` == [\\a \\b]"), ["`ab`"]); // the same data, written out
  assert.deepEqual(lineValues("`ab` == `ac`"), ["!_"]);
  // Adjacent strings concatenate as char vessels
  // (2026-12-25 ruling); a factor/element seat keeps
  // each string whole (`ab`, `cd` / [`ab` `cd`]).
  assert.deepEqual(lineValues("`ab` `cd`"), ["\\a \\b \\c \\d"]);
});

test("chars share the arithmetic family with numbers (§0.4)", () => {
  assert.deepEqual(lineValues("\\a + 1"), ["\\b"]); // shifting one char gives a char
  assert.deepEqual(lineValues("\\a - \\b"), ["-1"]); // char - char is a number
  assert.deepEqual(lineValues("\\a < \\b"), ["\\a"]); // chars order by code point
  assert.deepEqual(lineValues("`a` < `b`"), ["`a`"]); // strings order lexicographically
  assert.deepEqual(lineValues("[+] `ab`"), ["195"]); // a fold runs over the chars
});

test("comparison folds: [<] is min, [>] is max, [==] is all-equal (R31)", () => {
  assert.deepEqual(lineValues("[<] [3 1 2]"), ["1"]);
  assert.deepEqual(lineValues("[>] [3 1 2]"), ["3"]);
  assert.deepEqual(lineValues("[<=] [3 1 2]"), ["1"]);
  assert.deepEqual(lineValues("[>=] [3 1 2]"), ["3"]);
  assert.deepEqual(lineValues("[<] 5"), ["5"]); // one term is itself
  assert.deepEqual(lineValues("[==] [2 2 2]"), ["2"]);
  assert.deepEqual(lineValues("[==] [2 2 3]"), ["!_"]);
  assert.deepEqual(lineValues("[=] [7 7]"), ["7"]);
  // The fold's seat is its own (eq-scalar-seat-fold,
  // named open): [=] here is the common-value fold,
  // deep over vessel terms, where infix = over the
  // same vessels answers !_ (eq-scalar-seat).
  assert.deepEqual(lineValues("[=] [[1 2] [1 2]]"), ["1 2"]);
  assert.deepEqual(lineValues("[<] `cab`"), ["\\a"]); // over a string, over its chars
  assert.deepEqual(lineValues("[>] `cab`"), ["\\c"]);
});

test("function addresses: $ makes a function into a value, @ lowers it back (R49/R78)", () => {
  const prog = "inc : x ? x + 1\ndbl : x ? x * 2\n";
  assert.deepEqual(lineValues(prog + "$inc == $inc"), ["$#6cbeba"]);
  assert.deepEqual(lineValues(prog + "$inc == $dbl"), ["!_"]);
  assert.deepEqual(lineValues(prog + "@$inc 5"), ["6"]);
  assert.deepEqual(lineValues(prog + "use : f x ? @f x\nuse $inc 5"), ["6"]);
  assert.deepEqual(lineValues(prog + "$$inc == $inc"), ["$#6cbeba"]); // $$inc is $inc (μ)
  assert.deepEqual(lineValues(prog + "p : $inc\n@p 5"), ["6"]); // an address through a name
});

test("$ on a value is !_ with a dollar-non-function notice (R99/R100)", () => {
  const { values, notices } = evaluateProgram("$5");
  assert.equal(values[0]?.notYet, undefined);
  assert.equal(printValue(values[0]?.value as never), "!_");
  assert.deepEqual(notices.map((n) => n.reason), ["dollar-non-function"]);
});

test("addresses compare by tree identity, not by closure (R62)", () => {
  const prog = "mk : n ? x ? x + n\na3 : mk 3\nb3 : mk 3\na4 : mk 4\n";
  const same = lineValues(prog + "$a3 == $b3");
  assert.notEqual(same[same.length - 1], "!_"); // two separate mk 3 instances are the same tree
  const diff = lineValues(prog + "$a3 == $a4");
  assert.equal(diff[diff.length - 1], "!_");
});

test("the infix @ is the mirror of the projection (R26)", () => {
  assert.deepEqual(lineValues("1 @ [1 2 3]"), ["2"]);
  assert.deepEqual(lineValues("pt :\n\tx : 3\n\ty : 4\ny @ pt"), ["[x : 3 y : 4]", "4"]);
});

test("parameter blocks: defaults fill the open mouths at a return site (R107)", () => {
  const gq = "gq :\n\t\tx\n\t\ty : 1\n\t? x + y\n";
  assert.deepEqual(lineValues(gq + "gq 5"), ["<function>", "6"]); // y filled by its default
  assert.deepEqual(lineValues(gq + "gq 5 10"), ["<function>", "15"]); // both given
  assert.deepEqual(lineValues(gq + "t : y ? gq y\nt 1"), ["<function>", "2"]); // a partial left at a return fills
  assert.deepEqual(lineValues(gq + "gq"), ["<function>", "!_"]); // x has no default: a leftover function is !_
});

test("parameter blocks: a bracket row is a reference seat among the rows", () => {
  const mix = "mix :\n\t\t[a b]\n\t\ty : 1\n\t? a + b + y\n";
  // A sequence handed to the bracket seat is lifted into
  // it whole (the ~ reading); y fills by its default.
  assert.deepEqual(lineValues(mix + "mix [1 2]"), ["<function>", "4"]);
  // One more wrapping nests one more level: a takes the
  // row [1 2] itself.
  const lf = "lf :\n\t\t[a b]\n\t\ty : 1\n\t? (a ' 0) + y\n";
  assert.deepEqual(lineValues(lf + "lf [[1 2]]"), ["<function>", "2"]);
});

test("parameter blocks: a structure field can hold one (R134)", () => {
  const obj = "obj :\n\tf :\n\t\t\tx\n\t\t\ty : 10\n\t\t? x + y\n";
  assert.deepEqual(lineValues(obj + "(obj ' f) 5"), ["[f : <function>]", "15"]);
});

test("multi-line brackets: structures and expressions spread over lines (R117)", () => {
  assert.deepEqual(lineValues("bb : [\n\tx : 3\n\ty : 4\n]\nbb ' y"), ["4"]);
  assert.deepEqual(lineValues("bb : [\n\tx : 3\n\ty : 4\n]\nbb ' x"), ["3"]);
  assert.deepEqual(lineValues("v : [\n\t1 2\n\t3 4\n]\nv"), ["1 2 3 4"]);
  // The bracket form and the block form are the same data.
  assert.deepEqual(
    lineValues("pt :\n\tx : 3\n\ty : 4\nbb : [\n\tx : 3\n\ty : 4\n]\nbb == pt"),
    ["[x : 3 y : 4]", "[x : 3 y : 4]"],
  );
});

test("inside a function block, a structure is written with brackets", () => {
  // Indented rows in a function block are branches, so a
  // structure value there is generated on the spot, bracketed.
  const f = "f : x ?\n\tx > 0 : [\n\t\t\ta : 1\n\t\t\tb : 2\n\t\t]\n\t[\n\t\ta : 0\n\t\tb : 0\n\t]\n";
  assert.deepEqual(lineValues(f + "f 5"), ["[a : 1 b : 2]"]);
  assert.deepEqual(lineValues(f + "f -1"), ["[a : 0 b : 0]"]);
});

test("range keys slice a List (R26)", () => {
  assert.deepEqual(lineValues("[1 2 3] ' 1~"), ["2 3"]); // k~ : k to the end
  assert.deepEqual(lineValues("[1 2 3] ' [0 ~ 1]"), ["1 2"]);
  assert.deepEqual(lineValues("[1 2 3] ' ~1"), ["2"]); // ~k : position k (R79)
  assert.deepEqual(lineValues("[1 2 3] ' [2 ~ 2]"), ["3"]); // a length-1 slice is the element
  assert.deepEqual(lineValues("[1 2 3] ' 5~"), ["!_"]); // an empty slice
  assert.deepEqual(lineValues("[1 2 3] ' [-2 ~ -1]"), ["2 3"]); // negative ends count from the back
  assert.deepEqual(lineValues("[1 2 3] ' [2 ~ 0]"), ["3 2 1"]); // a descending key walks downward
});

test("a structure's slice keeps the field names, even at length 1 (R26)", () => {
  const src = "pt :\n\tx : 3\n\ty : 4\npt ' 1~\npt ' [0 ~ 0]\npt ' 0~\npt ' [1 ~ 0]";
  assert.deepEqual(lineValues(src), ["[x : 3 y : 4]", "[y : 4]", "[x : 3]", "[x : 3 y : 4]", "[y : 4 x : 3]"]);
});

test("a postfix or prefix ~ spreads a sequence into the row (R51)", () => {
  const src = "sub : a b ? a - b\nvs : 3 10\nsub vs~\nsub ~vs\nvs~ 9";
  assert.deepEqual(lineValues(src), ["-7", "-7", "3 10 9"]);
});

test("block bodies choose branches, with a default row (V8)", () => {
  const src = "pr : x ?\n\tx < 0 : 1\n\tx * 2\npr 3\npr -5";
  assert.deepEqual(lineValues(src), ["6", "1"]);
});

test("a procedure block stops at a !_ row and returns the last row (V8)", () => {
  const src = "g : x ?\n\tx < 0\n\t99\ng -1\ng 5";
  // x < 0 holds for -1 (the comparison gives its left side), so the
  // procedure continues to 99; for 5 the first row is !_ and it stops.
  assert.deepEqual(lineValues(src), ["99", "!_"]);
});

test("a taken branch answers !_ as it stands, no fall-through (branch-void-no-fallthrough)", () => {
  // The ruling's own shape: x < 3 holds for 2, the arm
  // x / 0 is !_, and the answer is !_ — never the
  // default 7. A condition that does not hold still
  // moves to the next branch, and a condition that is
  // itself !_ does too; only the taken arm's value
  // stopped falling through.
  const f = "f : x ?\n\tx < 3 : x / 0\n\t7\n";
  assert.deepEqual(lineValues(f + "f 2\nf 5"), ["!_", "7"]);
  const h = "h : x ?\n\tx > 0 : 5 / (x - x)\n\t7\nh 1\nh 0";
  assert.deepEqual(lineValues(h), ["!_", "7"]);
  // The second branch taken with a void arm, a literal
  // !_ arm, and a call answering !_ all answer !_.
  assert.deepEqual(
    lineValues("g : x ?\n\tx < 0 : 1\n\tx < 3 : x / 0\n\t7\ng 2"),
    ["!_"],
  );
  assert.deepEqual(lineValues("g : x ?\n\tx < 3 : !_\n\t7\ng 2"), ["!_"]);
  assert.deepEqual(
    lineValues("k : y ?\n\ty < 0 : 1\ng : x ?\n\tx < 3 : k x\n\t7\ng 2"),
    ["!_"],
  );
  // No default: taken-void and all-miss are both !_.
  assert.deepEqual(
    lineValues("g : x ?\n\tx < 3 : x / 0\ng 2\ng 5"),
    ["!_", "!_"],
  );
  // A void condition falls through; a void default
  // answers !_ as it stands.
  assert.deepEqual(lineValues("g : x ?\n\t5 / 0 : 99\n\t7\ng 2"), ["7"]);
  assert.deepEqual(lineValues("g : x ?\n\tx < 3 : 10\n\t5 / 0\ng 5"), ["!_"]);
  // Nested: the inner taken arm's !_ is the outer
  // taken arm's answer; an inner all-miss is !_ too,
  // while an inner miss reaching its default stands.
  const n = "g : x ?\n\tx < 3 :\n\t\tx < 2 : x / 0\n\t\t9\n\t7\n";
  assert.deepEqual(lineValues(n + "g 1\ng 2\ng 5"), ["!_", "9", "7"]);
  assert.deepEqual(
    lineValues("g : x ?\n\tx < 3 :\n\t\tx < 0 : 9\n\t7\ng 2"),
    ["!_"],
  );
  // Later rows are not read once an arm is taken:
  // exactly one zero-division notice.
  const later = evaluateProgram(
    "g : x ?\n\tx < 3 : x / 0\n\tx < 10 : x / 0\n\t5 / 0\ng 2",
  );
  assert.deepEqual(
    later.notices.map((notice) => notice.reason),
    ["zero-division"],
  );
  // & / | keep their own readings: | is an explicit
  // rescue the writer wrote, not a branch fall-through.
  assert.deepEqual(lineValues("((2 < 3) & (2 / 0)) | 7"), ["7"]);
  assert.deepEqual(lineValues("(2 < 3) & (2 / 0)"), ["!_"]);
  // An earlier branch's call is now the body's last
  // act: deep recursion through it stays in tail
  // position and does not nest.
  assert.deepEqual(
    lineValues("down : n ?\n\tn > 0 : down (n - 1)\n\t42\ndown 100000"),
    ["42"],
  );
});

test("nested blocks and recursion through a block body (V8, V9)", () => {
  const src = [
    "sign : x ?",
    "\tx < 0 :",
    "\t\t0 - 1",
    "\tx == 0 : 0",
    "\t1",
    "sign -3",
    "sign 0",
    "sign 5",
    "sum : n ?",
    "\tn < 1 : 0",
    "\tn + (sum (n - 1))",
    "sum 5",
  ].join("\n");
  assert.deepEqual(lineValues(src), ["-1", "0", "1", "15"]);
});

test("a tight operator folds into an open chain's last argument (P1)", () => {
  // The spec's own example: f x + 1 y is f (x + 1) y.
  const src = "f : [a b ? a * b]\nx : 2\ny : 3\nf x + 1 y";
  assert.deepEqual(lineValues(src), ["9"]);
});

test("holes make functions: first, last, and only argument (R16)", () => {
  const src = [
    "sub : [a b ? a - b]",
    "h : sub _ 3",
    "h 10",
    "g : sub 10 _",
    "g 3",
  ].join("\n");
  assert.deepEqual(lineValues(src), ["7", "7"]);
});

test("surplus arguments fill holes from the front (R34, k > n)", () => {
  const src = "sub : [a b ? a - b]\nsub _ 3 10\nw : sub _ _ 3\nw 10";
  // sub _ 3 10 is sub 10 3; w is sub 3 _, so w 10 is 3 - 10.
  assert.deepEqual(lineValues(src), ["7", "-7"]);
});

test("a hole with unfilled mouths takes the rest as parameters (R34, k < n)", () => {
  const src = "sub : [a b ? a - b]\np : sub _\np 10 3";
  assert.deepEqual(lineValues(src), ["7"]);
});

test("identity readings around holes: R46 composition and R69 trailing `_`", () => {
  const src = "inc : [x ? x + 1]\ninc _ inc 5\ninc 5 _";
  assert.deepEqual(lineValues(src), ["7", "6"]);
});

test("a bracket of values is a vessel; its elements drop computed !_ (器, V3)", () => {
  const src = "vs : [1 2 3]\nvs\n[1 (3 < 2) 3]";
  assert.deepEqual(lineValues(src), ["1 2 3", "1 3"]);
});

test("the product keeps its dimensions: a side of 2+ values is one element (V4)", () => {
  const src = "1 2 , 3 4\n[1 2] , [3 4]\n1 , 2 3\n1 , 2 , 3";
  // The written form and the bracketed form are the same value.
  assert.deepEqual(lineValues(src), ["[1 2] [3 4]", "[1 2] [3 4]", "1 [2 3]", "1 2 3"]);
});

test("`==` compares sequences deeply (V6)", () => {
  const src = "[1 2] == [1 2]\n[1 2] == [1 3]\n1 2 , 3 4 == [1 2] , [3 4]";
  assert.deepEqual(lineValues(src), ["1 2", "!_", "[1 2] [3 4]"]);
});

test("sequences pass through mouths: spread, whole, and across composition", () => {
  const src = [
    "sub : [a b ? a - b]",
    "sub [10 3]", // a vessel spreads over a plain function's mouths
    "one : [s ? s]",
    "one [1 2 3]", // one mouth takes the vessel whole
    "mk : [x ? x x]",
    "mk sub 10", // a returned sequence feeds the next stage's mouths
  ].join("\n");
  assert.deepEqual(lineValues(src), ["7", "1 2 3", "0"]);
});

test("folds compute over a vessel (R31)", () => {
  assert.deepEqual(lineValues("[+] [1 2 3]"), ["6"]);
});

test("two vessels: adjacent vessels concatenate in the coproduct flow", () => {
  // 2026-12-25 ruling: [1 2] [3 4] is 1 2 3 4, not a
  // length-2 nest. The first vessel fills the mouths;
  // the second flows flat behind the answer. A vessel
  // kept whole is written as a factor ([1 2], [3 4])
  // or an element ([[1 2] [3 4]]).
  const src = [
    "f : [a b ? a]",
    "f [1 2] [3 4]", // (construct (apply f [1 2]) [3 4]) in alpha1's tree
    "g : [a b c ? c]",
    "g [1 2] [3 4]", // a=1, b=2, c=3, surplus 4 flows flat
    "h : [a b ? b]",
    "h 1 [2 3]", // the flow is 1 2 3: a=1, b=2, surplus 3
  ].join("\n");
  assert.deepEqual(lineValues(src), ["1 3 4", "3 4", "2 3"]);
});

test("a bracket function projects names from the front; a missing name is !_ (R64/R91)", () => {
  assert.deepEqual(lineValues("fp : [a b c] ? a + b\nfp 1 2\nfp [1 2]"), ["3", "3"]);
  assert.deepEqual(lineValues("fp : [a b c] ? c\nfp 1 2"), ["!_"]);
});

test("a spread name takes the rest as one List (R64)", () => {
  assert.deepEqual(lineValues("wr : [x ~xs] ? xs\nwr 1 2 3"), ["2 3"]);
});

test("pattern depth mirrors value depth (R64)", () => {
  // The nested value is written with its element seat
  // ([[1 2] 9]); bare [1 2] 9 flows flat as 1 2 9
  // (2026-12-25 coproduct-concat ruling).
  const src = "np : [[a b] c] ? a + c\nnp [[1 2] 9]\nq : [[a b]] ? a - b\nq [[1 2]]";
  assert.deepEqual(lineValues(src), ["10", "-1"]);
});

test("one bracket is one reference: [s] projects, a bare s takes the whole", () => {
  const src = "one : [s] ? s\none [1 2 3]\nuno : s ? s\nuno [1 2 3]";
  assert.deepEqual(lineValues(src), ["1", "1 2 3"]);
});

test("a bracket function can have a block body", () => {
  const src = "fp : [a b] ?\n\ta + b\nfp 1 2";
  assert.deepEqual(lineValues(src), ["3"]);
});

test("a structure's fields are gotten by name and by written position (R26/R115)", () => {
  const src = "pt :\n\tx : 3\n\ty : 4\npt ' y\npt ' 0\npt ' -1\npt ' z";
  assert.deepEqual(allValues(src), ["[x : 3 y : 4]", "4", "3", "4", "!_"]);
});

test("fields read each other in any order and shadow outer names (R133)", () => {
  const src = "x : 100\nobj :\n\tr : sq 5\n\tsq : z ? z * z\n\tsh : x + 1\n\tx : 3\nobj ' r\nobj ' sh";
  assert.deepEqual(allValues(src), ["100", "[r : 25 sq : <function> sh : 4 x : 3]", "25", "4"]);
});

test("a cycle among fields is !_ with a name-cycle notice (R133)", () => {
  const { values, notices } = evaluateProgram("bb :\n\taa : rr + 1\n\trr : aa + 1\nbb ' aa");
  assert.equal(printValue(values[1]?.value as never), "!_");
  assert.ok(notices.some((n) => n.reason === "name-cycle"));
});

test("== on structures is the data being the same, in written order", () => {
  const src = "[x : 3] == [x : 3]\n[x : 3] == [y : 3]";
  assert.deepEqual(allValues(src), ["[x : 3]", "!_"]);
  const blocks = "a :\n\tx : 3\n\ty : 4\nb :\n\ty : 4\n\tx : 3\na == b\na == a";
  assert.deepEqual(allValues(blocks), ["[x : 3 y : 4]", "[y : 4 x : 3]", "!_", "[x : 3 y : 4]"]);
});

test("a !_ field keeps its seat (struct-field-void-seat, #313 Q1)", () => {
  // A field is a seat: a !_ value stays in its written
  // position and later fields do not shift up. Name
  // get reads !_ exactly as a missing field's does;
  // position, length, slice, and == read the seats.
  const src = "s :\n\ta : 1 / 0\n\tb : 2\ns ' a\ns ' b\ns ' 0\ns ' 1\ns ' -1\n||s||";
  assert.deepEqual(allValues(src), ["[a : !_ b : 2]", "!_", "2", "!_", "2", "2", "2"]);
  // The absent seat is data for ==: against a structure
  // without that seat it does not hold; against the
  // same absent seat it does.
  const twins = "a :\n\tx : 1 / 0\n\ty : 2\nb :\n\ty : 2\na == b\na == a";
  assert.deepEqual(allValues(twins), ["[x : !_ y : 2]", "[y : 2]", "!_", "[x : !_ y : 2]"]);
  // An all-!_ structure stands as its seats; a slice
  // keeps the seats it walks, absent ones included.
  assert.deepEqual(allValues("s :\n\ta : 1 / 0\n\tb : 1 / 0"), ["[a : !_ b : !_]"]);
  assert.deepEqual(allValues("s :\n\ta : 1 / 0\n\tb : 2\ns ' [0]\ns ' [1]\ns ' 0~"),
    ["[a : !_ b : 2]", "[a : !_]", "[b : 2]", "[a : !_ b : 2]"]);
  // A pattern seat receives an absent field exactly
  // as it receives a missing one (the name binds !_).
  const seat = "s :\n\ta : 1 / 0\n\tb : 2\nf : [a b] ? b\ng : f s";
  assert.deepEqual(allValues(seat), ["[a : !_ b : 2]", "<function>", "2"]);
  // A field holding a function stands beside an absent
  // seat; nesting keeps seats at each level; a sibling
  // reading an absent field reads !_ (surviving side).
  assert.deepEqual(
    allValues("s :\n\tg : x ? x + 1\n\tz : 1 / 0\n(s ' g) 5"),
    ["[g : <function> z : !_]", "6"],
  );
  assert.deepEqual(
    allValues("s :\n\ta :\n\t\tx : 1 / 0\n\t\ty : 3\n\tb : 2"),
    ["[a : [x : !_ y : 3] b : 2]"],
  );
  assert.deepEqual(allValues("s :\n\ta : 1 / 0\n\tb : a + 1"), ["[a : !_ b : 1]"]);
  // A vessel element is a value, not a seat: it still
  // drops and later elements shift up (R84 unchanged).
  assert.deepEqual(lineValues("[1 (1 / 0) 2] ' 1"), ["2"]);
});

test("the unary marks at !_: - and !! answer !_ (ruling, 2026-12-06)", () => {
  // The unary row of the void table, confirmed as it
  // stands: void in → void out, where the binary
  // operators answer the surviving side.
  assert.deepEqual(lineValues("-(1 / 0)\n!!(1 / 0)\n-5\n!!5"), ["!_", "!_", "-5", "-6"]);
});

test("a structure is received by pattern names matching its fields (§3.5)", () => {
  const src = "pt :\n\tx : 3\n\ty : 4\nf : [x y] ? x + y\nf pt\ng : [x z] ? x + z\ng pt";
  assert.deepEqual(allValues(src), ["[x : 3 y : 4]", "<function>", "7", "<function>", "3"]);
});

test("a function field is applied through a bracketed get (R26 birth kind)", () => {
  const src = "fs :\n\tg : x ? x + 1\n(fs ' g) 5";
  assert.deepEqual(allValues(src), ["[g : <function>]", "6"]);
});

test("gets on Lists and scalars: length-1 reading, outside is !_ (R26)", () => {
  const src = "[1 2 3] ' -1\n[1 2 3] ' 5\n5 ' 0\n5 ' a";
  assert.deepEqual(lineValues(src), ["3", "!_", "5", "!_"]);
});

test("float literals and promotion", () => {
  assert.deepEqual(lineValues("1.5 + 2.25"), ["3.75"]);
  assert.deepEqual(lineValues("3 * 1.5"), ["4.5"]);
  assert.deepEqual(lineValues("2.0 + 2.0"), ["4.0"]); // stays visibly a float
  assert.deepEqual(lineValues("-1.5"), ["-1.5"]);
});

test("fraction literals evaluate in the number family; 3/0 is !_ (2026-12-26)", () => {
  assert.deepEqual(lineValues("3/4\n3 / 4\n-3/4\n1/3 + 1/6\n3/4/5"), ["3/4", "0", "-3/4", "1/2", "3/20"]);
  const r = evaluateProgram("3/0\n0/0");
  assert.deepEqual(r.values.map((v) => printValue(v.value as never)), ["!_", "!_"]);
  assert.deepEqual(r.notices.map((n) => n.reason), ["zero-division", "zero-division"]);
});

test("fractions form the rational field: align, reduce, normalize (2026-12-26)", () => {
  // Addition/subtraction align denominators; multiplication/
  // division cancel and normalize. Exact throughout.
  assert.deepEqual(lineValues("6/8\n1/3 + 1/6\n1/2 - 3/4\n6/8 * 2/3\n1/2 / 3/4\n2/4 == 1/2\n1/3 + 1/3 + 1/3\n3/4 + 1\n2 * 3/4\n-1/2 * 1/2\n1/2 ^ 2\n1/2 ^ -1"),
    ["3/4", "1/2", "-1/4", "1/2", "2/3", "1/2", "1/1", "7/4", "3/2", "-1/4", "1/4", "2/1"]);
  assert.deepEqual(lineValues("1/3 < 1/2\n2/4 = 1/2\n1/2 / 0"), ["1/3", "1/2", "!_"]);
});

test("float division is exact, Int division still truncates", () => {
  assert.deepEqual(lineValues("7.0 / 2"), ["3.5"]);
  assert.deepEqual(lineValues("7 / 2"), ["3"]);
});

test("comparisons cross the number family by value; == stays within the kind", () => {
  assert.deepEqual(lineValues("1.5 < 2"), ["1.5"]);
  assert.deepEqual(lineValues("2 < 1.5"), ["!_"]);
  assert.deepEqual(lineValues("2.5 == 2.5"), ["2.5"]);
  assert.deepEqual(lineValues("1 == 1.0"), ["!_"]);
  assert.deepEqual(lineValues("[<] [1.5 2 1]"), ["1"]);
});

test("float failures are !_ with a notice, never a silent infinity", () => {
  const r = evaluateProgram("1.0 / 0\n(-1) ^ 0.5");
  assert.deepEqual(r.values.map((v) => printValue(v.value as never)), ["!_", "!_"]);
  assert.deepEqual(r.notices.map((n) => n.reason), ["zero-division", "no-operation"]);
});

test("bit operators over Int, in the 64-bit width", () => {
  assert.deepEqual(lineValues("12 && 10"), ["8"]);
  assert.deepEqual(lineValues("12 || 10"), ["14"]);
  assert.deepEqual(lineValues("12 ;; 10"), ["6"]);
  assert.deepEqual(lineValues("1 << 10"), ["1024"]);
  assert.deepEqual(lineValues("1024 >> 4"), ["64"]);
  assert.deepEqual(lineValues("!!5"), ["-6"]);
  assert.deepEqual(lineValues("!!0"), ["-1"]);
  assert.deepEqual(lineValues("1 << 64"), ["!_"]); // past the width: no operation
  assert.deepEqual(lineValues("[&&] [12 10 7]"), ["0"]); // folds fold per symbol
});

test("a plain arithmetic bracket reads with and without line breaks alike", () => {
  assert.deepEqual(lineValues("[1 + 2 * 3]"), ["7"]);
  assert.deepEqual(lineValues("[\n\t1 +\n\t\t2 * 3\n]"), ["7"]);
});

test("a bracket in the middle of an expression spreads over lines too", () => {
  assert.deepEqual(lineValues("(1 + 2) * 3"), ["9"]);
  assert.deepEqual(lineValues("(\n\t1 + 2\n) * 3"), ["9"]);
  assert.deepEqual(lineValues("[\n\t1 + 2\n] * 3"), ["9"]);
  // Stacked openers share the opening line, as stacked
  // closers share the closing line.
  assert.deepEqual(lineValues("((\n\t1 + 2\n) * 3)"), ["9"]);
});

test("V10: tail calls loop — depth does not grow, the answer arrives", () => {
  // The canonical one-line form: the right of a void-left `|`
  // is a return position.
  assert.deepEqual(lineValues("f : n ? (n < 1 & 9) | f (n - 1)\nf 5000"), ["9"]);
  // The block form: the default row is the tail.
  assert.deepEqual(lineValues("down : n ?\n\tn < 1 : 0\n\tdown (n - 1)\ndown 50000"), ["0"]);
});

test("V10: the depth cutoff is the line's answer, through every operator", () => {
  const src = "deep : n ?\n\tn < 1 : 0\n\t1 + (deep (n - 1))\n(deep 100000) | 0\n5 | (deep 100000)\ndeep 100";
  const r = evaluateProgram(src);
  assert.deepEqual(
    r.values.map((v) => printValue(v.value as never)),
    ["<function>", "!_", "5", "100"], // the | does not rescue a cutoff; an unread right cannot cut; the definition runs again after
  );
  assert.deepEqual(r.notices.map((n) => n.reason), ["resource-depth"]);
});

test("V10: the work cutoff — a heavy computation that would finish is cut, and the next line runs", () => {
  const r = evaluateProgram("sum : n ? (n < 1 & 0) | n + (sum (n - 1))\nsum 100000\n42", { workLimit: 500 });
  assert.deepEqual(r.values.map((v) => printValue(v.value as never)), ["<function>", "!_", "42"]);
  assert.deepEqual(r.notices.map((n) => n.reason), ["resource-work"]);
});

test("V10: soundness — a smaller limit gives the same answer or a cutoff, never a wrong one", () => {
  const src = "deep : n ?\n\tn < 1 : 0\n\t1 + (deep (n - 1))\ndeep 50";
  assert.deepEqual(lineValues(src), ["50"]);
  const cut = evaluateProgram(src, { nestLimit: 100 });
  assert.deepEqual(cut.values.map((v) => printValue(v.value as never)), ["<function>", "!_"]);
  assert.deepEqual(cut.notices.map((n) => n.reason), ["resource-depth"]);
});

test("V7: a value on the left of | means the right is not read at all", () => {
  const r = evaluateProgram("5 | (1 / 0)");
  assert.deepEqual(r.values.map((v) => printValue(v.value as never)), ["5"]);
  assert.deepEqual(r.notices, []); // no zero-division: the right never ran
});

test("= is by value across the family, == is the data itself (V6)", () => {
  assert.deepEqual(lineValues("1 = 1.0"), ["1"]); // = is by value across the number family
  assert.deepEqual(lineValues("1 == 1.0"), ["!_"]); // == stays within the kind: the data differs
  assert.deepEqual(lineValues("1.5 = 1.5"), ["1.5"]);
  assert.deepEqual(lineValues("[1 2] == [1 3]"), ["!_"]);
  assert.deepEqual(lineValues("[1 2] == [1 2]"), ["1 2"]);
  assert.deepEqual(lineValues("(3 < 2) = 4"), ["!_"]); // a !_ operand absorbs
  const addrs = evaluateProgram("inc : x ? x + 1\ndbl : x ? x * 2\n$inc == $dbl\n$inc == $inc");
  assert.deepEqual(addrs.values.map((v) => printValue(v.value as never)), ["<function>", "<function>", "!_", "$#6cbeba"]);
});

test("!= and !== are revived as right-associative chain operators (2026-12-04)", () => {
  // The two domains of comparison: the order family stays
  // left-associative (a three-term chain takes the middle),
  // while the equality family — = == != !== — chains to
  // the right, adjacent pairs sharing the middle term.
  assert.deepEqual(lineValues("3 != 4"), ["3"]);
  assert.deepEqual(lineValues("3 != 3"), ["!_"]);
  assert.deepEqual(lineValues("3 !== 4"), ["3"]);
  assert.deepEqual(lineValues("3 !== 3"), ["!_"]);
  assert.deepEqual(lineValues("1 != 1.0"), ["!_"]); // != negates = (by value across the family)
  assert.deepEqual(lineValues("1 !== 1.0"), ["1"]); // !== negates == (the data itself)
  // Right association is observable: 1 != (2 != 1) — the
  // inner pair answers 2, and 1 != 2 answers 1. A left
  // fold ((1 != 2) != 1) would answer !_.
  assert.deepEqual(lineValues("1 != 2 != 1"), ["1"]);
  assert.deepEqual(lineValues("1 != 2 != 3"), ["1"]);
  assert.deepEqual(lineValues("1 !== 2 !== 1"), ["1"]);
  // The positive chains through the same right fold:
  assert.deepEqual(lineValues("1 = 1 = 2"), ["!_"]);
  assert.deepEqual(lineValues("2 = 2 = 2"), ["2"]);
  // === stays abolished: it was never in the table and
  // still fails to read.
  assert.throws(() => evaluateProgram("1 === 1"), SignSyntaxError);
  // The spaced postfix mark still reads as it always did
  // (a mark, not-yet at the value stage).
  assert.deepEqual(lineValues("a : 3\na! = 4"), ["not-yet"]);
  // The positive test with a | fall-through still reads
  // as it always did, beside the revived negations:
  assert.deepEqual(lineValues("x : y ? (y = 2 & 10) | 20\nx 3"), ["20"]);
  assert.deepEqual(lineValues("x : y ? (y = 2 & 10) | 20\nx 2"), ["10"]);
});

test("the surviving-side law: a !_ beside != / !== answers the other side (2026-12-04)", () => {
  // The user's formulas, with (3 < 2) as the !_ at hand:
  // a !_ is strictly not equal to anything that is there,
  // so the surviving side is the witness.
  assert.deepEqual(lineValues("(3 < 2) != 3"), ["3"]);
  assert.deepEqual(lineValues("3 != (3 < 2)"), ["3"]);
  assert.deepEqual(lineValues("(3 < 2) !== 3"), ["3"]);
  assert.deepEqual(lineValues("3 !== (3 < 2)"), ["3"]);
  assert.deepEqual(lineValues("x : 5\nx != (3 < 2)"), ["5"]); // x != !_ -> x
  assert.deepEqual(lineValues("x : 5\n(3 < 2) != x"), ["5"]); // !_ != x -> x
  assert.deepEqual(lineValues("(3 < 2) != (4 < 2)"), ["!_"]); // !_ != !_ -> !_
  // A structured value survives beside !== on either side:
  assert.deepEqual(lineValues("x : [1 2]\nx !== (3 < 2)"), ["1 2"]);
  assert.deepEqual(lineValues("x : [1 2]\n(3 < 2) !== x"), ["1 2"]);
  // The sections say the same: [!= (3 < 2)] and
  // [(3 < 2) !=] are the [!= !_] / [!_ !=] forms with the
  // void written as a failing comparison; since the
  // literal became a term (2026-12-06) they also stand
  // as written, and the invariant the designer named —
  // [!_ !=] and [!= !_] are the identity function — is
  // carried by the void law alone.
  assert.deepEqual(lineValues("f : [!= (3 < 2)]\nf 7"), ["7"]);
  assert.deepEqual(lineValues("g : [(3 < 2) !=]\ng 7"), ["7"]);
  assert.deepEqual(lineValues("f : [!_ !=]\nf 7"), ["7"]);
  assert.deepEqual(lineValues("g : [!= !_]\ng 7"), ["7"]);
  assert.deepEqual(lineValues("f : [!== (3 < 2)]\nf 7"), ["7"]);
  assert.deepEqual(lineValues("g : [(3 < 2) !==]\ng 7"), ["7"]);
  // One-sided and bare sections over present values:
  assert.deepEqual(lineValues("h : [!= 3]\nh 4"), ["4"]);
  assert.deepEqual(lineValues("h : [!= 3]\nh 3"), ["!_"]);
  assert.deepEqual(lineValues("b : [!=]\nb 3 4"), ["3"]);
  assert.deepEqual(lineValues("b : [!=]\nb 3 3"), ["!_"]);
});

test("the shifts are plain two-argument point-free forms, not folds (R32)", () => {
  assert.deepEqual(lineValues("[<<] 3 4"), ["48"]);
  assert.deepEqual(lineValues("[>>] 64 4"), ["4"]);
  assert.deepEqual(lineValues("[<<] 3 4 99"), ["48 99"]); // surplus stacks
  assert.deepEqual(lineValues("[<< 3] 4"), ["32"]);
});

test("the ~k / [k] key is the slice of one position, kept as a vessel (R79)", () => {
  assert.deepEqual(lineValues("[1 2 3] ' ~1"), ["2"]); // prints as its one element
  assert.deepEqual(lineValues("([1 2 3] ' ~1) == 2"), ["!_"]); // but it is a List of one, not the element
  assert.deepEqual(lineValues("([1 2 3] ' 1) == 2"), ["2"]); // the plain key is the element
  assert.deepEqual(lineValues("([1 2 3] ' ~1) == ([9 2 8] ' ~1)"), ["2"]);
  assert.deepEqual(lineValues("[1 2 3] ' ~-1"), ["3"]); // a negative key counts from the back, and reads at all
  assert.deepEqual(lineValues("5 ' ~-1"), ["5"]); // a scalar is its own length-1 List
  assert.deepEqual(lineValues("[1 2 3] ' ~5"), ["!_"]); // outside is !_
  const src = "pt :\n\tx : 3\n\ty : 4\npt ' [0]\npt ' ~1";
  assert.deepEqual(lineValues(src), ["[x : 3 y : 4]", "[x : 3]", "[y : 4]"]); // a structure keeps the field name
});

test("a computed key is refused by name: keys are literals (R26)", () => {
  const r = evaluateProgram("[1 2 3] ' (1 + 1)");
  assert.equal(r.values[0]?.notYet !== undefined, true);
});

test("calls on , and ; edges are returns when the later edges are !_ (V10)", () => {
  const defs = "inc : x ? x + 1\ndouble : x ? x * 2\nadd : a b ? a + b\nlz : n ? (3 < 2)\n";
  // The spec's own examples, at a depth the plain reading cannot reach.
  assert.deepEqual(lineValues(defs + "lc : n ? (n < 1 & 9) | (lc (n - 1) , (3 < 2))\nlc 5000"), ["9"]);
  assert.deepEqual(lineValues(defs + "lq : n ? (n < 1 & 9) | (inc , double , (add 1 , lq (n - 1)))\nlq 5000"), ["9"]);
  assert.deepEqual(lineValues(defs + "lr2 : n ? (n < 1 & 9) | inc , double , double , lr2 (n - 1)\nlr2 5000"), ["9"]);
  // One whole function on an earlier edge stands in when the called answer is !_.
  assert.deepEqual(lineValues(defs + "(inc , lz 99) 5"), ["6"]);
  assert.deepEqual(lineValues(defs + "(inc ; lz 99) 5"), ["6"]);
  assert.deepEqual(lineValues(defs + "(inc ; double ; double ; lz 99) 5"), ["10"]);
  assert.deepEqual(lineValues(defs + "lw : n ? (n < 1 & 7) | (inc , lw (n - 1))\nlw 5000"), ["7"]);
  // A term standing behind the call ends the return position: the row accumulates.
  assert.deepEqual(lineValues(defs + "rw : n ? (n < 1 & 9) | rw (n - 1) 5\nrw 3"), ["9 5 5 5"]);
});

test("identity-headed and identity-tailed calls, and calls with !_ behind them, are returns (V10)", () => {
  assert.deepEqual(lineValues("cd : q ? (q < 1 & 0) | _ (cd (q - 1))\ncd 5000"), ["0"]);
  assert.deepEqual(lineValues("ce : q ? (q < 1 & 0) | ce (q - 1) _\nce 5000"), ["0"]);
  assert.deepEqual(lineValues("cf : n ? (n < 1 & 9) | cf (n - 1) (3 < 2)\ncf 5000"), ["9"]);
  assert.deepEqual(lineValues("lv : n ? (n < 1 & 42) | lv (n - 1) ; inc\nlv 5000"), ["<function>", "42"].slice(1));
});

test("the wheel-stops: idle tail loops and same-argument re-entries stop as V12 not-yet", () => {
  const idle = evaluateProgram("lp : n ? lp n\nlp 1\n42");
  assert.match(idle.values[1]?.notYet ?? "", /tail loop returned/);
  assert.equal(printValue(idle.values[2]?.value as never), "42"); // the next line still runs
  const mutual = evaluateProgram("f : n ? g n\ng : n ? f n\nf 1");
  assert.match(mutual.values[2]?.notYet ?? "", /tail loop returned/); // mutual idles are wheels too
  const period = evaluateProgram("p : n ? p ((n + 1) % 3)\np 0");
  assert.match(period.values[1]?.notYet ?? "", /tail loop returned/); // a period-3 wheel, found by Brent's method
  const reentry = evaluateProgram("u : n ? 1 + (u n)\nu 1\n42");
  assert.match(reentry.values[1]?.notYet ?? "", /re-entered with the same arguments/);
  assert.equal(printValue(reentry.values[2]?.value as never), "42");
});

test("definitions are collected before they are read (P2): mutual recursion and forward references", () => {
  const src = "even : n ? (n == 0 & 1) | odd (n - 1)\nodd : n ? (n == 0 & 0) | even (n - 1)\neven 10\nodd 7";
  assert.deepEqual(lineValues(src), ["1", "1"]);
  assert.deepEqual(lineValues("x : y + 1\ny : 41\nx"), ["42"]);
});

test("literal addresses: arithmetic, bits and comparisons (R62, R98)", () => {
  assert.deepEqual(lineValues("0x10\n04x1000"), ["0x10", "0x1000"]); // the width is not part of the value
  assert.deepEqual(lineValues("0x10 + 0x8"), ["0x18"]);
  assert.deepEqual(lineValues("0x10 - 0x20"), ["!_"]); // an address has no negative
  assert.deepEqual(lineValues("0x10 && 0xF"), ["0x0"]);
  assert.deepEqual(lineValues("!!0xFFF"), ["0xFFFFFFFFFFFFF000"]); // unsigned 64-bit bits
  assert.deepEqual(lineValues("0x4 * 3"), ["0xC"]); // address * count stays an address
  assert.deepEqual(lineValues("0x1 << 4"), ["0x10"]); // << k is * 2^k
  assert.deepEqual(lineValues("0x10 / 0x4"), ["4"]); // address / address is an Int (R98)
  assert.deepEqual(lineValues("0x10 / 0x3"), ["!_"]); // not exact
  assert.deepEqual(lineValues("0x10 % 0x6"), ["0x4"]);
  assert.deepEqual(lineValues("0x10 < 0x20"), ["0x10"]); // unsigned, the witness is the left
  assert.deepEqual(lineValues("[<] [0x20 0x10]"), ["0x10"]);
  const mix = evaluateProgram("0x10 + 1\n(0x10 + 1) * 2\n3 * 0x4");
  assert.deepEqual(mix.values.map((v) => printValue(v.value as never)), ["!_", "!_", "!_"]); // the mix's !_ is carried
  assert.deepEqual(mix.notices.map((n) => n.reason), ["address-number-mix", "address-number-mix", "address-number-mix"]);
  const noArrow = evaluateProgram("0x4 * 0x2\n-(0x10)");
  assert.deepEqual(noArrow.notices.map((n) => n.reason), ["address-without-arrow", "address-without-arrow"]);
  const lvl = evaluateProgram("inc : x ? x + 1\n$inc + 1\n$inc == 5");
  assert.deepEqual(lvl.notices.map((n) => n.reason), ["level-mismatch", "address-number-mix"]);
});

/** Printed answers with the void's flavor kept: `!_C` is
 *  the address layer's carried void, `!_` the plain one. */
function flavorValues(source: string): string[] {
  const { values } = evaluateProgram(source);
  return values
    .filter((v) => !v.text.includes(" : "))
    .map((v) => {
      if (v.notYet !== undefined) return "not-yet";
      const value = v.value as { type: string; carried?: boolean };
      if (value.type === "void") return value.carried === true ? "!_C" : "!_";
      return printValue(v.value as never);
    });
}

test("the reverse crossing: a value-layer !_ at an address operator answers the address layer's !_ (2026-12-06)", () => {
  // Reading B (2026-12-06): each layer has its own absence
  // and its own law, and a void crossing layers voids the
  // crossing operation in either direction. A plain !_ —
  // the value layer's absence — arriving at an address
  // operation is answered by the address layer's own
  // (carried) void, exactly as a carried !_ poisons a
  // value operator; the crossing answer keeps the flavor
  // onward. Comparisons and the presence machinery are
  // flavor-blind and answer the plain !_ (the != / !==
  // selectors and | answer by their own laws — the
  // surviving side, a standing value — so they are not
  // crossing cells and are not pinned here).
  const V = "(1 / 0)";
  for (const src of [
    `0x10 + ${V}`, `0x10 - ${V}`, `${V} + 0x10`, `${V} - 0x10`,
    `0x10 * ${V}`, `0x10 / ${V}`, `0x10 % ${V}`, `${V} % 0x10`,
    `0x10 && ${V}`, `0x10 || ${V}`, `0x10 ;; ${V}`, `0x10 << ${V}`, `${V} << 0x10`, `0x10 ^ ${V}`,
    `(0x10 + ${V}) + 5`,
  ]) {
    assert.deepEqual(flavorValues(src), ["!_C"], src);
  }
  for (const src of [
    `0x10 = ${V}`, `0x10 == ${V}`, `0x10 < ${V}`, `0x10 <= ${V}`, `0x10 > ${V}`, `0x10 >= ${V}`,
    `${V} = 0x10`, `0x10 & ${V}`, `${V} & 0x10`,
  ]) {
    assert.deepEqual(flavorValues(src), ["!_"], src);
  }
});

test("within the address layer: its own !_ is absorbed by its own arithmetic (2026-12-06)", () => {
  // The address layer treats its own void by one rule in
  // its own arithmetic: the operation answers the layer's
  // void, carried onward. Outside that arithmetic the
  // flavor does not survive: a comparison answers a fresh
  // plain !_, the unary marks answer the plain !_, and &
  // answers the plain !_ — the same flavor-blindness the
  // void matrix measured everywhere else.
  const C = "(0x10 - 0x20)";
  for (const src of [
    `${C} + 5`, `5 + ${C}`, `${C} + 0x10`, `0x10 + ${C}`, `${C} - 0x10`, `0x10 - ${C}`,
    `${C} * 0x10`, `${C} * 3`, `0x10 * ${C}`, `${C} && 0xFF`, `${C} << 2`, `${C} + ${C}`,
    `(${C} + 5) + 7`,
  ]) {
    assert.deepEqual(flavorValues(src), ["!_C"], src);
  }
  for (const src of [
    `${C} = 0x10`, `${C} == 0x10`, `${C} < 0x10`, `${C} = ${C}`, `-(${C})`, `!!(${C})`, `${C} & 7`,
  ]) {
    assert.deepEqual(flavorValues(src), ["!_"], src);
  }
});

test("the @/#/$ relation: a void on any face answers !_ (2026-12-06)", () => {
  // One relation, three faces (2026-12-06): `$` names a
  // function by an address, `@` lowers an address back to
  // its content, `#` establishes the binding by writing —
  // as power, root and log are three faces of b^e = x. A
  // void on any face means the relation does not stand,
  // and every face answers !_ — plain or carried alike:
  // the flavor does not cross into the relation's answers.
  const V = "(1 / 0)";
  const C = "(0x10 - 0x20)";
  for (const src of [`$${V}`, `@${V}`, `$${C}`, `@${C}`, `0x10 # ${C}`]) {
    assert.deepEqual(flavorValues(src), ["!_"], src);
  }
  // The address face: a `#` whose address is !_ writes
  // nothing and answers !_ by the same rule (the decision
  // is recorded at the `#` site in evaluate.ts). The stage
  // does not read the left side today — a would-write `#`
  // is V12 however the target reads — so the posture
  // pinned here is the refusal, with the decision standing
  // as the documented rule beside it.
  assert.deepEqual(flavorValues(`${V} # 5`), ["not-yet"]);
});

test("the boundary rule: a place off its width's grid is not born (2026-12-06)", () => {
  // The address layer's void is born by the address
  // layer's own rule (reading B, 2026-12-06): an address
  // computation whose result is not on a size-divisible
  // memory boundary — not a standing place for its
  // width — answers the carried !_. Every place birth
  // passes the one gate: placeResult (+, -, * count,
  // << k), the % and bit constructions, the !! mark's
  // place branch, and the width-prefixed literal itself.
  for (const src of [
    "04x1000 - 0x3", // 0xFFD, % 4 = 1
    "04x1000 + 0x3", // 0x1003
    "04x1000 - 04x3", // same width, still off the grid
    "02x1000 - 0x1", // width 2: 0xFFF
    "04x1000 % 0x7", // the % construction: 0x1
    "04x1000 ;; 0x2", // the ;; construction: 0x1002
    "04x1000 || 0x2", // the || construction: 0x1002
    "3x1002 && 3xFFF", // the && construction: 0x2, % 3 = 2
    "!!04x1000", // the !! branch: …EFFF, % 4 = 3
    "04x1002", // the literal itself names no standing place
    "(04x1000 - 0x3) + 5", // the gate's answer is carried onward
    "(04x1002) + 5",
  ]) {
    assert.deepEqual(flavorValues(src), ["!_C"], src);
  }
  // A get on the gated answer is the plain !_ (a get on
  // a void), as with any void target.
  assert.deepEqual(flavorValues("(04x1000 - 0x3) ' 1~"), ["!_"]);
  assert.deepEqual(flavorValues("(04x1002) ' 1~"), ["!_"]);
  // The standing controls do not move: aligned results
  // are born as before, and width 1 is vacuous — plain
  // 0x… places are untouched everywhere.
  assert.deepEqual(lineValues("04x1000 - 0x4"), ["0xFFC"]);
  assert.deepEqual(lineValues("04x1000 + 04x4"), ["0x1004"]);
  assert.deepEqual(lineValues("04x1000 * 3"), ["0x3000"]);
  assert.deepEqual(lineValues("04x1000 << 1"), ["0x2000"]);
  assert.deepEqual(lineValues("2x1000 - 0x2"), ["0xFFE"]);
  assert.deepEqual(lineValues("04x1000 ;; 04x4"), ["0x1004"]);
  assert.deepEqual(lineValues("04x1000 && 0x2"), ["0x0"]);
  assert.deepEqual(lineValues("!!0x10"), ["0xFFFFFFFFFFFFFFEF"]);
});

test("gets on an address: shifts and the unseen List of places; the content is the hardware side's", () => {
  assert.deepEqual(lineValues("0x10 ' 1~"), ["0x11"]); // shifted by one word
  assert.deepEqual(lineValues("04x1000 ' 1~"), ["0x1004"]); // a word of the born width
  assert.deepEqual(lineValues("0x10 ' [1 ~ 3]"), ["[0x11 0x12 0x13]"]); // the places at those positions
  assert.deepEqual(lineValues("0x10 ' ~1"), ["[0x11]"]); // a List of one place
  assert.deepEqual(lineValues("0x10 ' a\n0x10 ' -1"), ["!_", "!_"]); // no fields, no end
  assert.deepEqual(lineValues("[0x10 0x20] ' 1"), ["0x20"]); // a vessel of addresses gets as a vessel
  assert.deepEqual(lineValues("p : 0x10\np ' [0 ~ 1]"), ["[0x10 0x11]"]);
  const content = evaluateProgram("0x10 ' 0");
  assert.equal(content.values[0]?.notYet !== undefined, true); // the content beyond is read by the hardware side
  const write = evaluateProgram("(0x10 ' [1 ~ 3]) # 7");
  assert.equal(write.values[0]?.notYet !== undefined, true); // the answer of a single # write is V12
  // `#` does not loop over a row: a row value writes
  // nothing and answers !_ — many words are many `#`
  // writes, looped by recursion or map.
  assert.deepEqual(lineValues("0x10 # [7 8 9]"), ["!_"]);
});

test("the value stage rides its own stack: depth is bounded by the limit, not by the JS stack", () => {
  const src = "sum : n ? (n < 1 & 0) | n + (sum (n - 1))\nsum 20000";
  const raised = evaluateProgram(src, { nestLimit: 1000000 });
  assert.deepEqual(raised.values.map((v) => printValue(v.value as never)), ["<function>", "200010000"]); // the true answer, deep as it is
  const limited = evaluateProgram(src);
  assert.deepEqual(limited.values.map((v) => printValue(v.value as never)), ["<function>", "!_"]); // the limit decides, and the answer is never wrong
  assert.deepEqual(limited.notices.map((n) => n.reason), ["resource-depth"]);
});

test("a partial application's definition is a function while its mouths are open", () => {
  // After `plus1 : add 1`, the name is L by birth (alpha1's
  // add1 row): `plus1 5` is an application, not a construct,
  // and a bracketed partial application applies too.
  assert.deepEqual(
    lineValues("inc : x ? x + 1\nadd : a b ? a + b\nplus1 : add 1\nplus1 5\ngo : x ? plus1 (inc x)\ngo 3\n(add 1) 5"),
    ["6", "5", "6"],
  );
});

test("composition of anonymous functions only, flowing in written order", () => {
  assert.deepEqual(
    lineValues(
      [
        "c : [x ? x + 1] [y ? y * 2]",
        "c 5", // (5 + 1) * 2: the first function first (R40)
        "e : [x ? x + 1] [y ? y * 2] [z ? z - 3]",
        "e 10", // ((10 + 1) * 2) - 3
        "([x ? x + 1] [y ? y * 2]) 5", // no name anywhere
        "chain : [y ? y + 1] [x ? x ~ 5]",
        "chain 3", // a range at the end of the chain
        "via : @$([x ? x + 1] [y ? y * 2])", // the whole composition, by address
        "via 5",
        "mix : [x ? x + 1] [+]",
        "mix 10", // a fold as the last stage: one number folds to itself
      ].join("\n"),
    ),
    ["12", "19", "12", "4 ~ 5", "12", "11"],
  );
});

test("a # write: a function address on the left is a level mismatch; the write itself is V12", () => {
  const { values, notices } = evaluateProgram(
    ["p5 : 5", "q : $p5", "q # 7", "0x10 # 5"].join("\n"),
  );
  const notYetLines = values.filter((v) => v.notYet !== undefined).map((v) => v.line);
  assert.deepEqual(notYetLines, [3, 4]); // both writes refused by name
  assert.deepEqual(
    notices.filter((n) => n.reason === "level-mismatch").map((n) => n.line),
    [3], // only the function address; the literal place is a place
  );
});

test("the boundary: a function remaining in a value definition's result is !_ (2026-12-05)", () => {
  // A function is an unfired computation, not data: it
  // cannot stand as a program result. A definition
  // written as a function reports the function it
  // defines — and since the ruling of 2026-12-06 an
  // application or an alias whose value is a function
  // is a function definition too, so c (the binding law
  // collapses the call to g itself) and a (the alias)
  // report the function. The definition itself keeps
  // the function — forcing through $/@, references and
  // the arithmetic absent-reading inside the program
  // are untouched, and the collapsed call's notice
  // still lands on its line.
  const src = [
    "g : y ? y + 1",
    "c : g (1 / 0)", // the binding law collapses this to g itself
    "a : g", // an alias binds the function
    "e : c + 1", // a function in arithmetic reads as absent: 1
    "v : $c",
    "b : @v 5", // forcing the held function computes: 6
    "g 5",
  ].join("\n");
  const { values, notices } = evaluateProgram(src);
  const byText = new Map(values.map((v) => [v.text, v]));
  const printed = (text: string): string => printValue(byText.get(text)?.value as never);
  assert.equal(printed("g : y ? y + 1"), "<function>");
  assert.equal(printed("c : g (1 / 0)"), "<function>");
  assert.equal(printed("a : g"), "<function>");
  assert.equal(printed("e : c + 1"), "1");
  assert.equal(printed("b : @v 5"), "6");
  assert.equal(printed("g 5"), "6");
  assert.deepEqual(notices, [{ line: 2, reason: "zero-division" }]);
});

test("the boundary: partial applications, aliases and compositions through names are function definitions (2026-12-06)", () => {
  // The designer's ruling: these forms define
  // functions, so their lines report the function —
  // exactly like a lambda-written definition — while
  // inside the program they apply as before, and a
  // body of another shape that merely computes a
  // function still reports !_ (the tests around this
  // one). The cell keeps the function either way:
  // lifting a partial application and forcing it
  // computes as before.
  const src = [
    "add : a b ? a + b",
    "g : y ? y + 1",
    "plus1 : add 1", // a partial application: <function>
    "plus1 5", // inside the program it still applies: 6
    "c : g", // a bare-name alias: <function>
    "comp3 : g g", // a composition through names: <function>
    "comp3 5", // inside the program it still applies: 7
    "comp4 : [+ 1] g", // a composition with a name stage: <function>
    "comp4 5", // 7
    "d : g 5", // an application whose value is not a function reports the value: 6
    "n : 42", // a bare value under an alias-shaped name reports as before
    "m : n", // an alias of a value reports the value: 42
  ].join("\n");
  assert.deepEqual(allValues(src), [
    "<function>", "<function>", "<function>", "6", "<function>", "<function>", "7", "<function>", "7",
    "6", "42", "42",
  ]);
  const lifted = evaluateProgram(
    ["add : a b ? a + b", "plus1 : add 1", "w : $plus1", "s : @w 5"].join("\n"),
  );
  const sVal = lifted.values.find((v) => v.text.startsWith("s :"))?.value;
  assert.equal(sVal?.type, "int");
  assert.equal(printValue(sVal as never), "6"); // forcing the lifted partial application computes
});

test("a definition whose content is point-free is a function definition (2026-12-06)", () => {
  // The designer's ruling: a definition whose content
  // is point-free defines a function, so its line
  // reports the function it defines — exactly like a
  // lambda-written definition — while a definition
  // whose body has another shape and merely computes
  // a function still reports !_. Inside the program
  // every one of these definitions applies as before.
  const src = [
    "pf : [+ 2]", // a bracketed arrow, missing left
    "pf 5", // 7
    "f4 : [2 -]", // a bracketed arrow, missing right
    "f4 5", // -3
    "i : _", // the identity
    "i 5", // 5
    "i2 : [_]", // the bracketed identity
    "i2 9", // 9
    "nested : [[+ 2]]", // a doubly bracketed arrow
    "nested 10", // 12
    "comp : [x ? x + 1] [y ? y * 2]", // a composition of lambdas
    "comp 5", // 12
    "comp2 : [+ 1] [* 2]", // a composition of point-free forms
    "comp2 5", // 12
  ].join("\n");
  assert.deepEqual(allValues(src), [
    "<function>", "7", "<function>", "-3", "<function>", "5",
    "<function>", "9", "<function>", "12", "<function>", "12",
    "<function>", "12",
  ]);
});

test("the boundary: the mapping comma forms are written function forms", () => {
  // A trailing comma inside a bracketed arrow is the
  // reader's ,map mark on the point-free core ([+ 2,]
  // is the mapping [+ 2]) — still a written function
  // form, so the definition reports the function and
  // maps inside the program.
  const src = [
    "cf1 : [+ 2,]",
    "cf1 [1 2 3]", // maps +2 over the sequence: 3 4 5
    "cf4 : [2 -,]",
    "cf4 [10 1]", // maps (2 - _) over the sequence: -8 1
  ].join("\n");
  assert.deepEqual(allValues(src), ["<function>", "3 4 5", "<function>", "-8 1"]);
  // The write idiom's bracket ([0x10000000 #,]) has the
  // same tree shape — a ,map mark over a point-free # —
  // and stands as a function: the map loops, each turn
  // one single `#` write. Applying it at an unbound
  // place is the hardware side's answer (V12).
  const wr = evaluateProgram("wr : [0x10000000 #,]");
  assert.equal(printValue(wr.values[0]?.value as never), "<function>");
  const applied = evaluateProgram("wr : [0x10000000 #,]\nwr `Hi`~");
  assert.equal(applied.values[1]?.notYet !== undefined, true);
});

test("an alias of an all-defaults function reports the function; a plain line's site reading still fills defaults (R107)", () => {
  // c : h is an alias — a function definition since
  // the ruling of 2026-12-06 — so its line reports
  // the function as it stands: no default is filled
  // at a definition line. The R107 fill belongs to
  // plain lines' site reading and is unchanged there.
  const src = ["h :", "\t\tx : 10", "\t\ty : 1", "\t? x + y", "c : h", "h"].join("\n");
  const { values } = evaluateProgram(src);
  assert.equal(printValue(values[0]?.value as never), "<function>"); // h's own definition
  assert.equal(printValue(values[1]?.value as never), "<function>"); // c : h reports the function
  assert.equal(printValue(values[2]?.value as never), "11"); // the plain line h fills and runs
});

test("a # write of a function writes nothing and answers !_ (the boundary at #)", () => {
  // A function is not data: handed to #, there is
  // nothing to write, and # answers !_ — the designer's
  // # rule (no write happens, the answer is !_) extended
  // to functions (2026-12-05). The rule's own case, a
  // !_ value, answers the same way. A value a write
  // would carry still refuses by name (V12). A row is
  // not one write — `#` does not loop over it — so a
  // row value, function inside or not, writes nothing
  // and answers !_.
  const fn = evaluateProgram(["g : y ? y + 1", "0x10 # g"].join("\n"));
  assert.equal(printValue(fn.values[1]?.value as never), "!_");
  const partial = evaluateProgram(["add : a b ? a + b", "0x10 # (add 1)"].join("\n"));
  assert.equal(printValue(partial.values[1]?.value as never), "!_");
  const voided = evaluateProgram("0x10 # (1 / 0)");
  assert.equal(printValue(voided.values[0]?.value as never), "!_");
  assert.deepEqual(voided.notices.map((n) => n.reason), ["zero-division"]);
  const data = evaluateProgram("0x10 # 5");
  assert.equal(data.values[0]?.notYet !== undefined, true); // a write that would write: V12
  const seq = evaluateProgram(["g : y ? y + 1", "0x10 # [7 8 g]"].join("\n"));
  assert.equal(printValue(seq.values[1]?.value as never), "!_"); // a row is not a single write
});

test("mixed headers: names and bracket seats in one row evaluate seat by seat", () => {
  const src = [
    "tw : d [~s] ?",
    "\td + (s ' 0)",
    "tw 10 [7 8 9]",
    "(tw 1) [2]", // a partial application fills the seats across calls
    "pick : [~ts] i [~ls] ?",
    "\t(ts ' 1) + (ls ' 0) + i",
    "pick [10 20 30] 5 [7 8]", // each bracket seat lifts its sequence whole
  ].join("\n");
  assert.deepEqual(lineValues(src), ["17", "3", "32"]);
});

test("mixed headers: the inline seats read as the parameter block's rows", () => {
  // The seats ride the rows' machinery: the two writings
  // of one function agree. The sequence handed to the
  // bracket seat is lifted into it whole — c is 5, k is
  // 100 — it does not spread over the open seats.
  const inline = ["tk : [c ~rest] k ?", "\tc + k", "tk [5 6 7] 100"].join("\n");
  const block = ["tk :", "\t\t[c ~rest]", "\t\tk", "\t? c + k", "tk [5 6 7] 100"].join("\n");
  assert.deepEqual(lineValues(inline), ["105"]);
  // The block's bare `tk :` header line stands in the
  // values as the function itself; the call reads the
  // same either way.
  assert.deepEqual(lineValues(block), ["<function>", "105"]);
});

test("param-bracket-ref-mismatch: each parameter bracket is one reference, tight or spaced", () => {
  // 2026-12-30 ruling. Two brackets take two
  // references (first element each, the rest of each
  // vessel unbound); one bracket takes one reference
  // apart; one vessel handed to a two-bracket function
  // fills only the first seat and the partial stands.
  const two = [
    "f : [x][y] ? x + y",
    "f [30] [12]",
    "f [30 99] [12 88]",
    "f 30 12",
    "(f [30]) [12]",
    "f[30][12]",
  ].join("\n");
  assert.deepEqual(lineValues(two), ["42", "42", "42", "42", "42"]);
  const one = [
    "g : [x y] ? x + y",
    "g [30 12]",
    "h : [x] [y] ? x + y",
    "(h [30 12]) [7]",
  ].join("\n");
  assert.deepEqual(lineValues(one), ["42", "37"]);
  // An empty bracket is a discarded reference, still
  // one seat in the count.
  const discard = [
    "d : [x][] ? x",
    "d [42] [9]",
    "e : [] ? 42",
    "e [9]",
  ].join("\n");
  assert.deepEqual(lineValues(discard), ["42", "42"]);
});

test("packages: an imported file's exported definitions evaluate here; its own names win", () => {
  const lib = "#inc: x? x + 1\nbase: 40\n#answer: base + 2\nsecret: 99\n";
  const imports = new Map([["lib.sn", lib]]);
  const plain = (source: string): string[] => {
    const { values } = evaluateProgram(source, { imports });
    return values
      .filter((v) => !v.text.includes(":"))
      .map((v) => (v.notYet !== undefined ? "not-yet" : printValue(v.value as never)));
  };
  // `inc` from the package, and `answer` standing on the
  // package's private `base` — the helper rode along.
  assert.deepEqual(plain("`lib.sn`@~\ninc 5\nanswer\n"), ["6", "42"]);
  // The importing file's own definition of the same name
  // is the one that stands.
  assert.deepEqual(plain("`lib.sn`@~\ninc: x? x * 10\ninc 5\n"), ["50"]);
});

test("packages: a package reference is stopped at the reader — the pull and the hold stand outside the reading", () => {
  const lib = "#foo: x? x + 1\nbase: 40\n#answer: base + 2\nsecret: 99\n";
  const imports = new Map([["Foo", lib]]);
  const plain = (source: string): string[] => {
    const { values } = evaluateProgram(source, { imports });
    return values
      .filter((v) => !v.text.includes(":"))
      .map((v) => (v.notYet !== undefined ? "not-yet" : printValue(v.value as never)));
  };
  // For now a package is used by the @~ spread only:
  // one function pulled into a name brings nothing in,
  // so the call stands on the marked form the reader
  // left — outside this stage's reading (not-yet),
  // exactly what an unresolved package reference
  // answered before the stop.
  assert.deepEqual(plain("foo: foo @ Foo@\nfoo 41\n"), ["not-yet"]);
  // The whole package held in one identifier likewise:
  // no structure was built, so the field read stands
  // outside the reading too.
  assert.deepEqual(plain("lib: Foo@\nlib ' answer\n"), ["not-yet"]);
  // The identifier-named spread works as it always did.
  assert.deepEqual(plain("Foo@~\nfoo 41\nanswer\n"), ["42", "42"]);
  // A private name's pull is stopped the same way.
  assert.deepEqual(plain("s: secret @ Foo@\ns\n"), ["not-yet"]);
  // An ordinary infix `@` is not a package reference:
  // the reverse get on a plain value still answers.
  assert.deepEqual(plain("1 @ [10 20]\n"), ["20"]);
});

test("0u literals are Chars by code point; 0r / 0b literals are UInts", () => {
  assert.deepEqual(allValues("x : 0u3042"), ["\\あ"]);
  assert.deepEqual(allValues("x : 0u61"), ["\\a"]);
  // A UInt prints in its own birth's spelling: 0r + hex.
  assert.deepEqual(allValues("x : 0r10"), ["0r10"]); // the value 16
  assert.deepEqual(allValues("x : 0b10"), ["0r2"]);
  assert.deepEqual(allValues("x : -0u61"), ["-97"]);
  assert.deepEqual(allValues("x : -0r1"), ["0rFFFFFFFFFFFFFFFF"]);
});

test("chars ride the number family: char - char is an Int, char + Int is a Char", () => {
  assert.deepEqual(allValues("x : 0u3042 - 0u3041"), ["1"]);
  assert.deepEqual(allValues("x : 0u3042 + 1"), ["\\ぃ"]);
  // The char-birth rule beats the ring when a UInt is
  // the number: exactly one char side, + or -, stays a
  // char.
  assert.deepEqual(allValues("x : \\a + 0r1"), ["\\b"]);
  assert.deepEqual(allValues("x : 0r1 + \\a"), ["\\b"]);
});

test("== is birth-sensitive for the new literals, as for every birth", () => {
  assert.deepEqual(lineValues("0u61 == \\a"), ["\\a"]);
  assert.deepEqual(lineValues("0u61 == 97"), ["!_"]);
  assert.deepEqual(lineValues("0r10 == 16"), ["!_"]);
  assert.deepEqual(lineValues("(0u61 ~ 0u65) == (97 ~ 101)"), ["!_"]);
});

test("UInt arithmetic wraps at 2^64, divides unsigned, and shifts logically", () => {
  assert.deepEqual(allValues("x : 0rFFFFFFFFFFFFFFFF + 0r1"), ["0r0"]);
  assert.deepEqual(allValues("x : 0r0 - 0r1"), ["0rFFFFFFFFFFFFFFFF"]);
  assert.deepEqual(allValues("x : 0rFFFFFFFFFFFFFFFF * 0r2"), ["0rFFFFFFFFFFFFFFFE"]);
  assert.deepEqual(allValues("x : 0rFFFFFFFFFFFFFFFF / 0r2"), ["0r7FFFFFFFFFFFFFFF"]);
  assert.deepEqual(allValues("x : 0rFFFFFFFFFFFFFFFF % 0r10"), ["0rF"]);
  assert.deepEqual(allValues("x : 0rC && 0rA"), ["0r8"]);
  assert.deepEqual(allValues("x : 0r1 << 63"), ["0r8000000000000000"]);
  assert.deepEqual(allValues("x : 0r8000000000000000 >> 63"), ["0r1"]);
  assert.deepEqual(allValues("x : 0r2 ^ 0r10"), ["0r10000"]);
  // A literal wider than the word denotes its value in
  // the ring (the spec's own wrap rule, applied to the
  // literal itself).
  assert.deepEqual(allValues("x : 0r10000000000000000"), ["0r0"]);
});

test("UInt mixes with Int under = and the order comparisons, numerically", () => {
  assert.deepEqual(lineValues("0r10 = 16"), ["0r10"]);
  assert.deepEqual(lineValues("-1 < 0r1"), ["-1"]);
  assert.deepEqual(lineValues("0rFFFFFFFFFFFFFFFF > 0r1"), ["0rFFFFFFFFFFFFFFFF"]);
});

test("char ranges can be written with 0u endpoints; the birth follows the start", () => {
  assert.deepEqual(lineValues("(0u61 ~ 0u65) ' 2"), ["\\c"]);
  assert.deepEqual(lineValues("(0u61 ~ 0u65) ' [1 ~ 3]"), ["\\b \\c \\d"]);
  // The end is only a bound compared by code: a number
  // end on a char start is still a char range, and a
  // char end on a number start is still an Int range.
  assert.deepEqual(lineValues("(0u61 ~ 101) ' 4"), ["\\e"]);
  assert.deepEqual(lineValues("(97 ~ 0u65) ' 4"), ["101"]);
  // A UInt start is an Int-born range over the word.
  assert.deepEqual(lineValues("(0r61 ~ 0r65) ' 2"), ["99"]);
});

test("a 0u code point no char can stand for is refused, not answered", () => {
  // Above U+10FFFF, or in the surrogate gap — the same
  // rule char arithmetic already answers by (a char
  // answer never lands there). The refusal is the
  // stage's named not-yet, not an internal error.
  assert.deepEqual(allValues("x : 0u110000"), ["not-yet"]);
  assert.deepEqual(allValues("x : 0uD800"), ["not-yet"]);
});

test("a literal !_ is a term: it calls the prescribed value (2026-12-06)", () => {
  // The designer's ruling: writing !_ explicitly is
  // the sanctioned way to call a prescribed value —
  // the unit of an operation, the default of a mouth.
  // At a mouth the literal binds nothing, exactly as
  // a produced !_ does: the vanished seat falls to
  // its default, and present arguments compress.
  const H = "h :\n\t\tx : 10\n\t\ty : 1\n\t? x + y\n";
  assert.deepEqual(allValues(H + "h !_"), ["<function>", "11"]);
  // A definition holding the call keeps the function;
  // the plain line using it fills the defaults and runs.
  assert.deepEqual(allValues(H + "d : h !_\nd"), ["<function>", "<function>", "11"]);
  assert.deepEqual(allValues(H + "h 5 !_"), ["<function>", "6"]); // y falls to its default
  assert.deepEqual(allValues(H + "h !_ 5"), ["<function>", "6"]); // 5 binds the first mouth, as with h (1 / 0) 5
  // In an operation the literal calls the unit.
  assert.deepEqual(lineValues("x : 5\nx + !_"), ["5"]);
  assert.deepEqual(lineValues("!_ + 3"), ["3"]);
  assert.deepEqual(lineValues("!_ * 9"), ["9"]);
  assert.deepEqual(lineValues("0 - !_"), ["0"]);
  // The negation selectors keep their surviving-side
  // law for the literal too (they are not equality).
  assert.deepEqual(lineValues("!_ != 3"), ["3"]);
  assert.deepEqual(lineValues("3 != !_"), ["3"]);
  assert.deepEqual(lineValues("!_ !== 3"), ["3"]);
  // A # write of the literal writes nothing and
  // answers !_ (the decided # rule).
  assert.deepEqual(lineValues("0x10000000 # !_"), ["!_"]);
  // A definition body, a sequence element, a plain line.
  assert.deepEqual(allValues("x : !_\nx"), ["!_", "!_"]);
  assert.deepEqual(lineValues("[1 !_ 3]"), ["1 3"]);
  assert.deepEqual(lineValues("!_"), ["!_"]);
});

test("a literal !_ agrees with a produced !_ position by position", () => {
  // The pair corpus: each source is run with the
  // literal and with a produced !_ in the same place;
  // every line's answer must be identical.
  const H = "h :\n\t\tx : 10\n\t\ty : 1\n\t? x + y\n";
  const pairs: readonly string[] = [
    H + "h V",
    H + "d : h V\nd",
    H + "h 5 V",
    H + "h V 5",
    "x : 5\nx + V",
    "V + 3",
    "V * 9",
    "0 - V",
    "V - 5",
    "V / 2",
    "V % 3",
    "V && 5",
    "V << 2",
    "V ^ 2",
    "V | 7",
    "7 | V",
    "5 & V",
    "V & 5",
    "5 ; V",
    "V != 3",
    "3 != V",
    "V !== 3",
    "V < 3",
    "3 > V",
    "0x10000000 # V",
    "x : V\nx",
    "[1 V 3]",
    "[V]",
    "V",
    // A bare !_ as a branch condition is NOT the
    // refused equality form: the condition is simply
    // void, so the row does not fire — the presence
    // machinery itself, exactly as a produced !_.
    "f : n ?\n\tV : 1\n\t2\nf 9",
    "f : n ?\n\tn = 9 : V\n\t2\nf 9",
    "-V",
    "!!V",
    "[V]~",
    "V ' 0",
    "s :\n\ta : V\n\tb : 2\ns",
    "g : y ? y + V\ng 5",
    "(V ~ 5) ' 0",
    "$V",
    "@V",
    "~V",
  ];
  for (const tpl of pairs) {
    assert.deepEqual(
      allValues(tpl.replaceAll("V", "!_")),
      allValues(tpl.replaceAll("V", "(1 / 0)")),
      tpl,
    );
  }
  // The one written form that does not follow: a
  // postfix mark written tight on the literal still
  // reads as marks standing on _ (the ! is taken as
  // the prefix mark before the postfix is seen). The
  // bracketed spelling, pinned in the corpus above,
  // is the written form for a spread of the literal.
  assert.deepEqual(allValues("[1 2] !_~"), ["not-yet"]);
});

test("equality against a literal !_ stays refused (2026-12-06)", () => {
  // Absence is tested by the presence machinery (&
  // guards, branch fall-through), never by equality
  // against the void: that comparison form was not
  // sanctioned when the literal became a term, and
  // it is not presented as an absence test. A
  // produced !_ in the same positions is an ordinary
  // value and keeps its standing answers.
  assert.deepEqual(allValues("x : 5\nx = !_"), ["5", "not-yet"]);
  assert.deepEqual(allValues("x : 5\nx == !_"), ["5", "not-yet"]);
  assert.deepEqual(allValues("x : 5\nx = [!_]"), ["5", "not-yet"]);
  assert.deepEqual(allValues("x : 5\n!_ = x"), ["5", "not-yet"]);
  assert.deepEqual(allValues("x : 5\n1 = !_ = 1"), ["5", "not-yet"]);
  assert.deepEqual(allValues("x : 5\nx = (1 / 0)"), ["5", "!_"]);
  assert.deepEqual(allValues("x : 5\nx == (1 / 0)"), ["5", "!_"]);
});

test("dynamic index: a bare mouth's number is a position, a name by reference peeled is a field name (2026-12-11)", () => {
  // The designer's forms: numbers are not received by
  // reference, so `[~xs] i ? xs ' i` opens the vessel
  // at a runtime position; a name is received by
  // reference and peeled one stage, so
  // `[~p] [~k] ? p ' k~` opens the structure by a
  // runtime name. Outside / absent is !_.
  const list = [
    "g : [~xs] i ? xs ' i",
    "a : g [10 20 30] 1",
    "b : g [10 20 30] 5",
    "c : g [10 20 30] -1",
    "d : g [10 20 30] -4",
    "e : g `abc` 1",
    "f : g 5 0",
    "h : g 5 1",
  ].join("\n");
  assert.deepEqual(allValues(list), ["<function>", "20", "!_", "30", "!_", "\\b", "5", "!_"]);
  const struct = [
    "pt :",
    "\tx : 3",
    "\ty : 4",
    "f : [~p] [~k] ? p ' k~",
    "a : f pt `x`",
    "b : f pt `y`",
    "c : f pt `z`",
    "d : f pt [\\x]",
    "e : f pt \\y",
    "f2 : f [10 20] `x`",
  ].join("\n");
  assert.deepEqual(allValues(struct), ["[x : 3 y : 4]", "<function>", "3", "4", "!_", "3", "4", "!_"]);
  // A dynamic position that is not an Int, and a
  // dynamic name that is not text, name no place.
  assert.deepEqual(allValues("g : [~xs] i ? xs ' i\na : g [10 20] \\a"), ["<function>", "!_"]);
  assert.deepEqual(
    allValues("pt :\n\tx : 3\nf : [~k] ? pt ' k~\na : f [1 2]\nb : f 5"),
    ["[x : 3]", "<function>", "!_", "!_"],
  );
  // Constant-expression keys stay refused (not this piece).
  assert.deepEqual(allValues("g : [~xs] i ? xs ' (1 + 1)\na : g [10 20] 1"), ["<function>", "not-yet"]);
  // The static forms are unchanged.
  assert.deepEqual(
    allValues("pt :\n\tx : 3\n\ty : 4\na : pt ' x\nb : pt ' [0]\nc : [x ~obj] ? x\nd : c pt"),
    ["[x : 3 y : 4]", "3", "[x : 3]", "<function>", "3"],
  );
  // The crossed forms refuse loudly, by name.
  assert.throws(
    () => evaluateProgram("f : [~p] [~k] ? p ' k"),
    (error: unknown) => error instanceof SignSyntaxError && /peeled one stage/u.test(error.message),
  );
  assert.throws(
    () => evaluateProgram("g : [~xs] i ? xs ' i~"),
    (error: unknown) => error instanceof SignSyntaxError && /not received by reference/u.test(error.message),
  );
});

test("a row the reader left unsettled is settled by the seats (forward reference, parameter)", () => {
  // g is defined below f, so `g s 5` reads as a row of a
  // partial and 5; the partial's open seat receives 5
  // (R47) instead of stacking beside it as a function
  // element — the vessel dissolution that made
  // `len [1 2 3]` answer !_ through lenGo/lenGo64.
  const fwd = "f : [~s] ? g s 5\ng : [~t] i ? t\nf [1 2]";
  assert.deepEqual(lineValues(fwd), ["1 2"]);
  const fwdSurplus = "f : [~s] ? g s 5 99\ng : [~t] i ? t\nf [1 2]";
  assert.deepEqual(lineValues(fwdSurplus), ["1 2 99"]);
  // Plain seats settle the same way.
  assert.deepEqual(lineValues("f : x ? g x 5\ng : a b ? a + b\nf 10"), ["15"]);
  // A written vessel spreads over the mouths (R35); a
  // sequence handed over by name stands whole in the
  // first seat, so the next term takes the next seat.
  assert.deepEqual(lineValues("sub : a b ? a - b\nsub [10 3]"), ["7"]);
  assert.deepEqual(lineValues("g : cell n ? n\ng [97, 0] 256"), ["256"]);
  assert.deepEqual(
    lineValues("drop : cell n ?\n\tcell ' 1 & n > 0 : drop (cell ' 1) (n - 1)\n\tcell\ndrop [97, 0] 256"),
    ["0"],
  );
  // A value before the function: the term after the
  // stacked function is received by it (R47), and a
  // leftover open function on values still disappears.
  assert.deepEqual(lineValues("sub : a b ? a - b\np : sub 10\n1 p 3\n1 p"), ["1 7", "1"]);
  // An undefined head is !_ and drops; its row stacks.
  assert.deepEqual(lineValues("x : ext 1 2 3\nx"), ["1 2 3"]);
});

test("a bracket row in tail position keeps its vessel", () => {
  // [s 9] with s a sequence is a List whose first element
  // is that sequence — in tail position as anywhere; the
  // bracket's transparency used to dissolve it into the
  // bare row 1 2 9.
  assert.deepEqual(lineValues("f : [~s] ? [s 9]\nf [1 2]"), ["[1 2] 9"]);
  assert.deepEqual(lineValues("f : s ? [s 9]\nf [1 2]"), ["[1 2] 9"]);
  // A bracket around a bracket is a vessel of one vessel,
  // tail position included.
  assert.deepEqual(
    lineValues("f : x ? [[x]]\n(f [1 2]) == [[1 2]]\n(f [1 2]) == [1 2]"),
    ["[1 2]", "!_"],
  );
  assert.deepEqual(lineValues("[[1]] == [[1]]\n[[1]] == [1]"), ["1", "!_"]);
});

test("a range chain orders by magnitude across Char bounds and an Int code", () => {
  // The lexer shape: a sign code held as an Int between
  // Char bounds. The middle stands as it is.
  const src = "isDigit : n ?\n\t0u30 <= n <= 0u39\nisDigit 53\nisDigit 65";
  assert.deepEqual(lineValues(src), ["53", "!_"]);
  assert.deepEqual(lineValues("0u30 <= 48\n57 <= 0u39\n0u41 < 66"), ["\\0", "57", "\\A"]);
  // A link with no common order stays refused by name.
  assert.deepEqual(lineValues("[1 2] <= 3 <= 4"), ["not-yet"]);
});

test("computed slice keys: [i ~ j], [i], [i ~] read their bounds as positions", () => {
  const src = [
    "f : [~s] i j ? s ' [i ~ j]",
    "f [10 20 30 40] 1 2",
    "g : [~s] i ? s ' [i]",
    "(g [10 20 30] 1) == [[20]]",
    "h : [~s] i ? s ' [i ~]",
    "h [10 20 30] 1",
  ].join("\n");
  assert.deepEqual(lineValues(src), ["20 30", "20", "20 30"]);
  // A bound that is not an Int names no place.
  assert.deepEqual(lineValues("f : [~s] i j ? s ' [i ~ j]\nf [10 20] \\a 1"), ["!_"]);
});

test("a length-1 tail slice of cells keeps its 段; a scalar slice collapses", () => {
  assert.deepEqual(
    lineValues("cells : [[0 1] [0 2]]\n(cells ' 1~) == [[0 2]]\n(cells ' 1~) == [0 2]"),
    ["[0 2]", "!_"],
  );
  // The empty-record seed stays the scalar 0.
  assert.deepEqual(lineValues("push : [~acc] x ?\n\tacc [x]\n((push [0] 0) ' 1~) == 0"), ["0"]);
});

test("a bracket row that fed a call answers whole, not as a written vessel", () => {
  // [(g 0)]-shaped bracket rows: the bracket groups a row
  // call, so its sequence result stands whole in the next
  // seat instead of spreading over the mouths.
  const src = [
    "outer : cell c ?",
    "\tc = 0 : cell ' 0",
    "\touter (cell ' 1) (c - 1)",
    "inner : cell i ?",
    "\ti = 0 : cell ' 0",
    "\tinner (cell ' 1) (i - 1)",
    "at : bk k ?",
    "\tinner (outer bk (k / 8)) (k % 8)",
    "bk : [[7 8] [9 10]]",
    "at bk 0",
  ].join("\n");
  assert.deepEqual(lineValues(src), ["7"]);
});

test("boundary norm ||x||: surface length alone, ||!_|| absent, adjacency identity", () => {
  // Lambek Boundary.lean (2026-12-25); surface ruling
  // 2026-12-26, leak fix 2026-12-28: the internal
  // descriptor [length, forward, backward, present] is
  // VM-internal; the surface answer is the length alone.
  // ||!_|| is absent (surface !_), ||[]|| present at
  // length 0, ||0|| one present seat, adjacency adds
  // lengths with !_ contributing 0.
  assert.deepEqual(lineValues("||!_||"), ["!_"]);
  assert.deepEqual(lineValues("||[]||"), ["0"]);
  assert.deepEqual(lineValues("||0||"), ["1"]);
  assert.deepEqual(lineValues("||[1 2]||"), ["2"]);
  assert.deepEqual(lineValues("||[1 2] [3 4]||"), ["4"]);
  assert.deepEqual(lineValues("||[1 2] !_||"), ["2"]);
  assert.deepEqual(lineValues("||!_ [1 2]||"), ["2"]);
  assert.deepEqual(lineValues("||`ab` `cd`||"), ["4"]);
  // The descriptor's other fields are not surface-
  // readable: no ' 3 present field, no fold over the
  // descriptor vessel (boundary-descriptor-surface-leak).
  assert.deepEqual(lineValues("||[1 2]|| ' 3"), ["!_"]);
  assert.deepEqual(lineValues("[+] ||[1 2]||"), ["2"]);
  // Length comparison stands on the surface Int.
  assert.deepEqual(lineValues("||1 2 3|| = ||4 5 6||"), ["3"]);
  // An empty rest is a present empty vessel inside the norm.
  assert.deepEqual(
    lineValues("f : [x ~xs] ? ||xs||\nf [1]\nf [1 2 3]"),
    ["0", "2"],
  );
  // The spaced / tight bit_or reading is untouched.
  assert.deepEqual(lineValues("1 || 2"), ["3"]);
  assert.deepEqual(lineValues("1||2"), ["3"]);
});

test("struct join without rewriting: [foo:v this~] written wins, base fills, original stands (2026-12-30)", () => {
  const base = "this : \n\tfoo : 1\n\tbar : 2\n";
  assert.deepEqual(allValues(base + "[foo:99 this~]\nthis").slice(1), [
    "[foo : 99 bar : 2]",
    "[foo : 1 bar : 2]",
  ]);
  // A new key stands first; the base's keys fill after it.
  assert.deepEqual(allValues(base + "[baz:7 this~]").slice(1), ["[baz : 7 foo : 1 bar : 2]"]);
  // A written !_ wins as absence and deletes the key.
  assert.deepEqual(allValues(base + "[foo:!_ this~]").slice(1), ["[foo : !_ bar : 2]"]); // written absent seat wins, base does not fill it
  // A base that is not a structure fills nothing.
  assert.deepEqual(allValues("this : 5\n[foo:99 this~]").slice(1), ["[foo : 99]"]);
  // A written field may read a filled key by name.
  assert.deepEqual(allValues(base + "[foo:bar + 10 this~]").slice(1), ["[foo : 12 bar : 2]"]);
});

test("struct join multi-line: the regreet form, trailing spread row (2026-12-30)", () => {
  const src = [
    "myGreet : ",
    "\tgreet :",
    "\t\thello : `hello,`",
    "\t\twelcome : `welcome,`",
    "\tworld : ` world`",
    "regreet : [~this] ? [",
    "\tgreet: [",
    "\t\twelcome:`welcome to our `",
    "\t\t(this ' greet)~",
    "\t]",
    "\tworld:`metaverse!`",
    "\tthis~",
    "]",
    "regreet myGreet",
    "myGreet ' world",
  ].join("\n");
  assert.deepEqual(allValues(src).slice(2), [
    "[greet : [welcome : `welcome to our ` hello : `hello,`] world : `metaverse!`]",
    "` world`",
  ]);
});

test("struct join rewriting: this~[foo:99]~ writes the base binding back (2026-12-30)", () => {
  const base = "this : \n\tfoo : 1\n\tbar : 2\n";
  assert.deepEqual(allValues(base + "this~[foo:99]~\nthis ' foo\nthis ' bar").slice(1), [
    "[foo : 99 bar : 2]",
    "99",
    "2",
  ]);
  // The spaced spelling is the same form.
  assert.deepEqual(allValues(base + "this~ [foo:99]~\nthis ' foo").slice(1), [
    "[foo : 99 bar : 2]",
    "99",
  ]);
  // A new key is added to the binding.
  assert.deepEqual(allValues(base + "this~[baz:7]~\nthis ' baz").slice(1), [
    "[baz : 7 foo : 1 bar : 2]",
    "7",
  ]);
  // Through a function, the definition cell is rewritten.
  assert.deepEqual(
    allValues(base + "bump : v ? this~[foo:v]~\nbump 99\nthis ' foo").slice(2),
    ["[foo : 99 bar : 2]", "99"],
  );
  // A base that is not a name answers the join and names
  // the missing place (struct-join-both-spread).
  const { values, notices } = evaluateProgram(base + "(this ' greet)~[foo:99]~\n");
  assert.equal(printValue(values.at(-1)!.value as never), "[foo : 99]");
  assert.ok(notices.some((n) => n.reason === "struct-join-both-spread"));
});

test("struct join order seat: [this~ foo:5] overwrites, [foo:v this~] makes new (2026-12-31)", () => {
  const base = "this : \n\tfoo : 1\n\tbar : 2\n";
  // Spread first, outside any function block: the
  // base's seats keep their order, foo is overwritten
  // in place, and the binding itself is rewritten.
  assert.deepEqual(allValues(base + "[this~ foo:99]\nthis ' foo\nthis").slice(1), [
    "[foo : 99 bar : 2]",
    "99",
    "[foo : 99 bar : 2]",
  ]);
  // Fields first: a new structure, the base unchanged.
  assert.deepEqual(allValues(base + "[foo:99 this~]\nthis ' foo").slice(1), [
    "[foo : 99 bar : 2]",
    "1",
  ]);
  // A new key stands after the base's seats, written back.
  assert.deepEqual(allValues(base + "[this~ baz:7]\nthis").slice(1), [
    "[foo : 1 bar : 2 baz : 7]",
    "[foo : 1 bar : 2 baz : 7]",
  ]);
  // Multi-line leading spread row, several fields.
  assert.deepEqual(
    allValues(base + "[\n\tthis~\n\tfoo:99\n\tbaz:7\n]\nthis ' baz").slice(1),
    ["[foo : 99 bar : 2 baz : 7]", "7"],
  );
  // Inside a function, and as a definition's value:
  // the definition cell is rewritten either way.
  assert.deepEqual(
    allValues(base + "bump : v ? [this~ foo:v]\nbump 99\nthis ' foo").slice(2),
    ["[foo : 99 bar : 2]", "99"],
  );
  assert.deepEqual(allValues(base + "x : [this~ foo:99]\nx ' foo\nthis ' foo").slice(1), [
    "[foo : 99 bar : 2]",
    "99",
    "99",
  ]);
  // A written !_ overwrites as an absent seat in place.
  assert.deepEqual(allValues(base + "[this~ foo:!_]\nthis").slice(1), [
    "[foo : !_ bar : 2]",
    "[foo : !_ bar : 2]",
  ]);
  // A written field may read a base key by name.
  assert.deepEqual(allValues(base + "[this~ foo:bar + 10]\nthis ' foo").slice(1), [
    "[foo : 12 bar : 2]",
    "12",
  ]);
  // A base that is not a structure fills nothing; the
  // written fields stand and are written back.
  assert.deepEqual(allValues("this : 5\n[this~ foo:99]\nthis").slice(1), [
    "[foo : 99]",
    "[foo : 99]",
  ]);
  // A base that is not a name answers the join and
  // names the missing place (struct-join-order-seat).
  const { values, notices } = evaluateProgram(base + "[[foo:1]~ baz:7]\n");
  assert.equal(printValue(values.at(-1)!.value as never), "[foo : 1 baz : 7]");
  assert.ok(notices.some((n) => n.reason === "struct-join-order-seat"));
});

test("the abolished both-postfix join [a~ b~] is a row of two spreads, not a merge", () => {
  const src = "a :\n\tfoo : 1\n\tbar : 2\nb :\n\tfoo : 99\n[a~ b~]";
  assert.equal(allValues(src).at(-1), "[foo : 1 bar : 2] [foo : 99]");
});
