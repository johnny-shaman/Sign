import assert from "node:assert/strict";
import { test } from "node:test";

import { printTree, readProgram, SignSyntaxError } from "../src/syntax.js";

function onlyTree(source: string): string {
  const { lines } = readProgram(source);
  assert.equal(lines.length, 1);
  return printTree(lines[0]?.tree as never);
}

test("space is the coproduct: values construct (A A -> construct)", () => {
  assert.equal(onlyTree("1 2 3"), "(construct 1 2 3)");
});

test("function then value applies (L A -> apply): [+ 3] 4", () => {
  assert.equal(onlyTree("[+ 3] 4"), "(apply [+ 3] 4)");
});

test("functions compose, then the value flows in: [+ 2] [* 3] 5", () => {
  assert.equal(
    onlyTree("[+ 2] [* 3] 5"),
    "(apply (compose [+ 2] [* 3]) 5)",
  );
});

test("point-free composition of bare operators: [+] [^ 2]", () => {
  assert.equal(onlyTree("[+] [^ 2]"), "(compose [+] [^ 2])");
});

test("comma is the product, looser than the coproduct", () => {
  assert.equal(onlyTree("1 2 , 3 4"), "(product (construct 1 2) (construct 3 4))");
  assert.equal(onlyTree("1, 2, 3"), "(product 1 2 3)");
});

test("`:` names a definition; the name takes the definition's kind", () => {
  const { definitions, lines } = readProgram(`
x : -353.15134
inc : [x ? x + 1]
inc 5
`);
  assert.equal(definitions.get("x")?.kind, "A");
  assert.equal(definitions.get("inc")?.kind, "L");
  assert.equal(lines.length, 1);
  assert.equal(printTree(lines[0]?.tree as never), "(apply inc 5)");
});

test("a lambda bracket is a function; its body folds infix by tier", () => {
  const { definitions } = readProgram("sq : [x y ? x ^ 2 + 2 * x * y + y ^ 2]");
  const def = definitions.get("sq");
  assert.equal(def?.kind, "L");
  assert.equal(
    printTree(def?.tree as never),
    "[(? [x y] (add (add (pow x 2) (mul (mul 2 x) y)) (pow y 2)))]",
  );
});

test("`=` is a comparison, never an assignment", () => {
  assert.equal(onlyTree("[x = 4] = [x == 4 & x]"), "(assign_equal [(assign_equal x 4)] [(and (equal x 4) x)])");
});

test("`_` alone is the identity and disappears by the unit law", () => {
  assert.equal(onlyTree("_ 1 2 3"), "(construct 1 2 3)");
  assert.equal(onlyTree("_"), "_");
});

test("a value then a function stacks the function behind (A L, R47)", () => {
  assert.equal(onlyTree("5 [+ 1]"), "(construct 5 [+ 1])");
  // …and a value after the stacked function is received by it.
  assert.equal(onlyTree("5 [+ 1] 3"), "(construct 5 (apply [+ 1] 3))");
});

test("backquote lines are comments; strings are values", () => {
  const { definitions, lines } = readProgram(
    "`これはコメント`\n`閉じの直後が文字なのでコメント`\nHello : `Hello`\nHello",
  );
  assert.equal(definitions.get("Hello")?.kind, "A");
  assert.equal(lines.length, 1);
  assert.equal(printTree(lines[0]?.tree as never), "Hello");
});

test("a postfix mark tight against the product comma stays a mark: ' 1~,", () => {
  // codegen.sn:408/424: the open slice as a product factor.
  // The spaced form already read this way; tightness of the
  // comma must not turn `1~` into a range missing its right.
  assert.equal(onlyTree("[(g 1) ' 1~, 5]"), onlyTree("[(g 1) ' 1~ , 5]"));
  assert.equal(onlyTree("[1~, 5]"), "[(product _~1 5)]");
  assert.equal(onlyTree("[a@, 5]"), "[(product _@a 5)]");
  // The range family itself is untouched: spaced ~ is a
  // range, and ~+ is its own operator spelling.
  assert.equal(onlyTree("[1 ~ 2]"), "[(range 1 2)]");
  assert.equal(onlyTree("1~+2"), "(range_arithmetic 1 2)");
});

test("a head backquote string spanning lines is a comment (llvm.sn:88-89)", () => {
  const { definitions, lines } = readProgram(
    "`'; Sign-written LLVM emitter\ndeclare ptr @malloc(i64)'`\nx : 1\nx",
  );
  assert.equal(definitions.get("x")?.kind, "A");
  assert.equal(lines.length, 1);
  assert.equal(printTree(lines[0]?.tree as never), "x");
  // Inside an indented block too; the closing line's own
  // indent does not matter, it is comment content.
  const block = readProgram("f : x ?\n\t`one\ntwo`\n\tx + 1");
  assert.equal(
    printTree(block.definitions.get("f")?.tree as never),
    "(? [x] (block (add x 1)))",
  );
});

test("a head string spanning lines is an expression when the close is followed by a space", () => {
  // The string_and_comment look-ahead, applied at the
  // closing backquote on its own line: followed by a space,
  // it is a string value, kept verbatim across the newline.
  assert.equal(onlyTree("`a\nb` 5"), "(construct `a\nb` 5)");
});

test("an extra closing bracket is still refused, not absorbed", () => {
  // llvm.sn:2757/3341 carried one `)` too many; the fix
  // was in the .sn, not a looser reader.
  assert.throws(
    () => readProgram("f : x ?\n\tg (h x))"),
    (error: unknown) => error instanceof SignSyntaxError && /unbalanced closing bracket/u.test(error.message),
  );
});

test("empty brackets are a value (the empty vessel)", () => {
  const { definitions } = readProgram("none : []");
  assert.equal(definitions.get("none")?.kind, "A");
});

test("param-bracket-ref-mismatch: tight brackets read as spaced seats, one reference per bracket", () => {
  // 2026-12-30 ruling: `f : [x][y] ?` is two references,
  // x and y the first element of each — the tight and
  // spaced writings are one tree. `[x y] ?` stays one
  // reference (pattern), `[[x][y]] ?` one reference
  // holding two bracket elements.
  for (const [src, seats] of [
    ["f : [x] [y] ? x + y", "(? [[x] [y]] (add x y))"],
    ["f : [x][y] ? x + y", "(? [[x] [y]] (add x y))"],
    ["f : [x]\t[y] ? x + y", "(? [[x] [y]] (add x y))"],
    // A tight name is a name seat (binds whole), as spaced.
    ["f : [x]y ? x + y", "(? [[x] y] (add x y))"],
    ["f : x[y] ? x + y", "(? [x [y]] (add x y))"],
  ] as const) {
    const { definitions } = readProgram(src);
    const tree = definitions.get("f")?.tree as { seats?: unknown[]; pattern?: unknown };
    assert.equal(printTree(tree as never), seats, src);
    assert.equal(tree.seats?.length, 2, src);
    assert.equal(tree.pattern, undefined, src);
  }
  const pattern = readProgram("f : [x y] ? x + y").definitions.get("f")?.tree as
    { seats?: unknown; pattern?: unknown[] };
  assert.equal(pattern.seats, undefined);
  assert.equal(pattern.pattern?.length, 2);
  const nested = readProgram("f : [[x][y]] ? x + y").definitions.get("f")?.tree as
    { seats?: unknown; pattern?: unknown[] };
  assert.equal(nested.seats, undefined);
  assert.equal(nested.pattern?.length, 2);
  // Tight adjacency in expression position is the same
  // blank: a tight call, and a tab separates terms
  // instead of gluing one name / literal.
  assert.equal(onlyTree("f[30][12]"), onlyTree("f [30] [12]"));
  assert.equal(onlyTree("f 30\t12"), onlyTree("f 30 12"));
  // A prefix mark tight on a bracket is still one term.
  assert.equal(onlyTree("-[30]"), "-[30]");
  // An empty/unit bracket seat binds no name but is
  // still one reference (a discard seat, as the
  // self-host reader already took it).
  const discard = readProgram("f : [] ? 42").definitions.get("f")?.tree as
    { pattern?: unknown[] };
  assert.deepEqual(discard.pattern, []);
  for (const src of ["f : [x] [] ? x", "f : [_] [y] ? y"]) {
    const tree = readProgram(src).definitions.get("f")?.tree as { seats?: unknown[] };
    assert.equal(tree.seats?.length, 2, src);
  }
});

test("unbalanced brackets are refused with the line number", () => {
  assert.throws(
    () => readProgram("x : 1\n[+ 2"),
    (error: unknown) => error instanceof SignSyntaxError && error.line === 2,
  );
});

test("an indented block under a `?` header is the lambda's body", () => {
  const { definitions } = readProgram("pr : x ?\n\tx < 0 : 1\n\tx * 2");
  const def = definitions.get("pr");
  assert.equal(def?.kind, "L");
  assert.equal(
    printTree(def?.tree as never),
    "(? [x] (block (branch (less x 0) 1) (mul x 2)))",
  );
});

test("a branch can hold a nested block", () => {
  const { definitions } = readProgram("s : x ?\n\tx < 0 :\n\t\t0 - 1\n\t1");
  assert.equal(
    printTree(definitions.get("s")?.tree as never),
    "(? [x] (block (branch (less x 0) (block (sub 0 1))) 1))",
  );
});

test("a bare row before or between branches is refused (body-bare-row-between)", () => {
  assert.throws(
    () => readProgram("f : x ?\n\tx + 1\n\tx < 0 : 1\n\t2"),
    (error: unknown) => error instanceof SignSyntaxError && /body-bare-row-between/u.test(error.message),
  );
});

test("an indented line without a header is refused", () => {
  assert.throws(
    () => readProgram("x : 5\n\t6"),
    (error: unknown) => error instanceof SignSyntaxError,
  );
});

test("a `_` in a plain function's mouth is a hole, rewritten as a lambda (R16)", () => {
  const { definitions } = readProgram("sub : [a b ? a - b]\nh : sub _ 3");
  assert.equal(definitions.get("h")?.kind, "L");
  assert.equal(
    printTree(definitions.get("h")?.tree as never),
    "(? [$p0] (apply (apply sub $p0) 3))",
  );
});

test("holes keep their positions, and unfilled mouths become parameters (R34, k < n)", () => {
  const { definitions } = readProgram("sub : [a b ? a - b]\ng : sub 10 _\np : sub _");
  assert.equal(printTree(definitions.get("g")?.tree as never), "(? [$p0] (apply (apply sub 10) $p0))");
  assert.equal(printTree(definitions.get("p")?.tree as never), "(? [$p0 $p1] (apply (apply sub $p0) $p1))");
});

test("a hole followed by a function is G7 when it cannot convert (R46)", () => {
  assert.throws(
    () => readProgram("inc : [x ? x + 1]\nf2 : [a b ? a - b]\nf2 _ inc 5"),
    (error: unknown) => error instanceof SignSyntaxError && /G7/u.test(error.message),
  );
});

test("a hole at the last mouth followed by a function composes the identity (R46)", () => {
  const { lines } = readProgram("inc : [x ? x + 1]\ninc _ inc");
  assert.equal(printTree(lines[0]?.tree as never), "(compose inc _ inc)");
});

test("a bracketed parameter is a pattern: one reference seat (R64)", () => {
  const { definitions, lines } = readProgram("fp : [a b c] ? a\nfp 1 2");
  assert.equal(printTree(definitions.get("fp")?.tree as never), "(? [[a b c]] a)");
  // The whole row is the seat's one argument (alpha1's tree shape).
  assert.equal(printTree(lines[0]?.tree as never), "(apply fp (construct 1 2))");
});

test("a bracket around a whole lambda stays a plain function", () => {
  const { definitions } = readProgram("sub : [a b ? a - b]");
  // The bracket stays in the tree as grouping; the lambda inside has
  // bare parameters and no pattern.
  assert.equal(printTree(definitions.get("sub")?.tree as never), "[(? [a b] (sub a b))]");
});

test("a bare `name :` header holds a block of fields: a structure (§2)", () => {
  const { definitions } = readProgram("pt :\n\tx : 3\n\ty : 4");
  assert.equal(definitions.get("pt")?.kind, "A");
  assert.equal(printTree(definitions.get("pt")?.tree as never), "[x : 3 y : 4]");
});

test("a bracket holding `name : value` is a one-field structure (§2)", () => {
  const { definitions } = readProgram("s : [x : 3]");
  assert.equal(printTree(definitions.get("s")?.tree as never), "[x : 3]");
});

test("fields stacked on one line are refused (R144)", () => {
  assert.throws(() => readProgram("s : [x : 3 y : 4]"), SignSyntaxError);
});

test("a get takes exactly one term as its key (R26)", () => {
  const { lines } = readProgram("pt :\n\tx : 3\npt ' x 5");
  assert.equal(printTree(lines[0]?.tree as never), "(construct (get_prop pt x) 5)");
});

test("a chunk-final ~ or @ is a postfix mark, not an infix missing its side", () => {
  assert.equal(onlyTree("f vs~"), "(construct f _~vs)");
  assert.equal(onlyTree("1~5"), "(range 1 5)");
  assert.equal(onlyTree("x ' 1~"), "(get_prop x _~1)");
  assert.equal(onlyTree("x ' ~1"), "(get_prop x ~1)");
});

test("a tight != / !== is one operator, not a postfix mark plus a shorter infix", () => {
  // The longest match wins in a chunk: `a!=4` segments as
  // the single operator `!=` (revived 2026-12-04), not as
  // (a!) = 4. The spaced writing is a different text and
  // still reads as a marked term plus `=`.
  const { rows } = readProgram("a : 3\nb : a!=4\nc : a!==4");
  assert.equal(printTree(rows[1]?.tree as never), "(not_equal a 4)");
  assert.equal(printTree(rows[2]?.tree as never), "(xnot_equal a 4)");
  assert.equal(onlyTree("a! = 4"), "(assign_equal _!a 4)");
  // The deleted `===` still fails to read: `==` followed
  // by `=` has no reading.
  assert.throws(() => readProgram("x : 1 === 1"), SignSyntaxError);
});

test("equality chains fold right; order chains keep the left fold (2026-12-04)", () => {
  // The equality domain: a chain is adjacent pairs sharing
  // the middle term — a OP (b OP c) — at any length.
  assert.equal(onlyTree("1 = 1 = 1"), "(assign_equal 1 (assign_equal 1 1))");
  assert.equal(onlyTree("1 = 1 = 1 = 1"), "(assign_equal 1 (assign_equal 1 (assign_equal 1 1)))");
  assert.equal(onlyTree("1 == 1 == 1"), "(equal 1 (equal 1 1))");
  assert.equal(onlyTree("1 != 2 != 1"), "(not_equal 1 (not_equal 2 1))");
  assert.equal(onlyTree("1 !== 2 !== 1"), "(xnot_equal 1 (xnot_equal 2 1))");
  // The order domain is untouched: left fold, and a mixed
  // sequence folds left across different operators — only
  // a maximal run of ONE equality operator folds right.
  assert.equal(onlyTree("1 < 2 < 3"), "(less (less 1 2) 3)");
  assert.equal(onlyTree("1 < 2 = 3"), "(assign_equal (less 1 2) 3)");
  assert.equal(onlyTree("1 = 2 < 3"), "(less (assign_equal 1 2) 3)");
  assert.equal(onlyTree("a == b !== c"), "(xnot_equal (equal a b) c)");
});

test("an order chain of four or more terms is refused at read time (decision A, 2026-12-04)", () => {
  // The order domain (< <= one way, > >= the other) takes
  // three terms at most; a maximal same-direction run that
  // reaches a third operator is a compare-chain refusal,
  // wherever the chain is read.
  const refused = (src: string) =>
    assert.throws(
      () => readProgram(src),
      (error: unknown) => error instanceof SignSyntaxError && /compare-chain/u.test(error.message),
    );
  refused("x : 1 < 2 < 3 < 4");
  refused("x : 5 > 4 > 3 > 2");
  refused("x : (1 < 2 < 3 < 4)");
  refused("x : 1 <= 2 <= 3 <= 4");
  refused("f : x ? x < 1 < 2 < 3");
  refused("x : 1 = 2 < 3 < 4 < 5"); // the maximal order run after `=` still counts
  // Kept readings: three terms, mixed directions, and the
  // equality domain at any length are untouched.
  assert.equal(onlyTree("1 < 2 < 3"), "(less (less 1 2) 3)");
  assert.equal(onlyTree("1 < 2 > 3 < 4"), "(less (more (less 1 2) 3) 4)");
  assert.equal(onlyTree("1 = 1 = 1 = 1"), "(assign_equal 1 (assign_equal 1 (assign_equal 1 1)))");
});

test("the range family reads at tier 12, and a following ~ caps it", () => {
  assert.equal(onlyTree("1 ~+ 2"), "(range_arithmetic 1 2)");
  assert.equal(onlyTree("1 ~* 2 ~ 256"), "(range (range_geometric 1 2) 256)");
  assert.equal(onlyTree("[1 ~+ 2]"), "[(range_arithmetic 1 2)]");
  assert.equal(onlyTree("[~+] 1 2"), "(apply (apply [~+] 1) 2)"); // nested applies, as everywhere in this reader
});

test("a leading @ is a function term: @f x applies (R78)", () => {
  const { definitions, lines } = readProgram("inc : x ? x + 1\nuse : f x ? @f x\n@$inc 5");
  assert.equal(printTree((definitions.get("use") as unknown as { tree: never }).tree), "(? [f x] (apply @f x))");
  assert.equal(printTree(lines[0]?.tree as never), "(apply @$inc 5)");
});

test("a parameter block reads as a lambda with rows (R107)", () => {
  const { definitions } = readProgram("gq :\n\t\tx\n\t\ty : 1\n\t? x + y");
  assert.equal(printTree((definitions.get("gq") as unknown as { tree: never }).tree), "(? [{x ⏎ y : 1}] (add x y))");
  const mix = readProgram("mix :\n\t\t[a b]\n\t\ty : 1\n\t? a + y");
  assert.equal(printTree((mix.definitions.get("mix") as unknown as { tree: never }).tree), "(? [{[a b] ⏎ y : 1}] (add a y))");
});

test("binding names do not apply: a pattern name that is also a later function (prog12)", () => {
  // P2 pre-collects every definition's kind, so `h`
  // below is a known function when tailC's pattern is
  // read. The names left of `?` bind; they do not
  // apply — `[h t ~tl]` is a pattern of three names,
  // not `h` applied to `t`. This refused R64 and left
  // prog12 with no TS reader at all.
  const prog = "#tailC : [h [~t] ~tl] ?\n\tt\nh : [~cell] ?\n\tcell\n";
  const { definitions } = readProgram(prog);
  assert.equal(
    printTree((definitions.get("tailC") as unknown as { tree: never }).tree),
    "(? [[h [~t] ~tl]] (block t))",
  );
  // Inline, plain, and parameter-block forms likewise.
  readProgram("tailC : [h t ~tl] ? t\nh : x ? x\n");
  readProgram("f : h t ? h\nh : x ? x\n");
  readProgram("f :\n\t\t[h t]\n\t? h\nh : x ? x\n");
  // A literal or a non-trailing spread in a pattern
  // still refuses, application fold or not.
  assert.throws(() => readProgram("f : [h 5] ? h\nh : x ? x\n"), SignSyntaxError);
  assert.throws(() => readProgram("f : [~h t] ? t\nh : x ? x\n"), SignSyntaxError);
});

test("a bracket spread over lines: field rows make a structure (R117)", () => {
  assert.equal(onlyTree("[\n\tx : 3\n\ty : 4\n]"), "[x : 3 y : 4]");
  assert.equal(onlyTree("[\n\t1 2\n\t3 4\n]"), "[(construct 1 2 3 4)]");
  // Field separators are line breaks, always: a field row mixed
  // with a non-field row is refused, never absorbed.
  assert.throws(() => readProgram("[\n\tx : 3\n\ty\n]"), SignSyntaxError);
  // And after a bracket that continues, the line ends: the
  // first row starts on its own line.
  assert.throws(() => readProgram("[x : 3\n\ty : 4]"), SignSyntaxError);
  // And before its closing bracket, a line break too: the
  // closing bracket starts its own line.
  assert.throws(() => readProgram("[\n\tx : 3\n\ty : 4]"), SignSyntaxError);
});

test("two bracket lambdas compose, with no name anywhere", () => {
  assert.equal(
    onlyTree("[x ? x + 1] [y ? y * 2]"),
    "(compose [(? [x] (add x 1))] [(? [y] (mul y 2))])",
  );
  assert.equal(
    onlyTree("[x ? x + 1] [y ? y * 2] [z ? z - 3]"),
    "(compose [(? [x] (add x 1))] [(? [y] (mul y 2))] [(? [z] (sub z 3))])",
  );
});

test("a # write to a difference or a shifted address is refused where read (G21)", () => {
  assert.throws(
    () => readProgram(["p5 : 5", "bad : ($p5 - $p5) # 5"].join("\n")),
    /not a place \(G21\)/,
  );
  assert.throws(
    () => readProgram(["p5 : 5", "sh : $p5 + 0x10", "sh # 5"].join("\n")),
    /not a place \(G21\)/,
  );
  // A bare place, a function address, and a name holding a
  // literal address all form the write.
  assert.doesNotThrow(() =>
    readProgram(["p5 : 5", "q : $p5", "q # 7", "0x10 # 5", "a : 0x10", "a # 5"].join("\n")),
  );
});

test("reader: a type header attaches the mouths — a multi-mouth self-call folds", async () => {
  const { deriveHeader } = await import("../src/types.js");
  const src = "gcd: a b ? (b = 0) & a | gcd b (a % b)";
  // Without the header the name carries no type yet while
  // its own body is read: the self-call stays a row.
  assert.equal(
    printTree(readProgram(src).rows[0]?.tree as never),
    "(? [a b] (or (and [(assign_equal b 0)] a) (construct (apply gcd b) [(mod a b)])))",
  );
  const { header } = deriveHeader(src);
  assert.equal(
    printTree(readProgram(src, header).rows[0]?.tree as never),
    "(? [a b] (or (and [(assign_equal b 0)] a) (apply (apply gcd b) [(mod a b)])))",
  );
});

test("reader: a call above its definition folds with the header", async () => {
  const { deriveHeader } = await import("../src/types.js");
  const src = ["r: add2 3 4", "add2: a b ? a + b"].join("\n");
  assert.equal(printTree(readProgram(src).rows[0]?.tree as never), "(construct (apply add2 3) 4)");
  const { header } = deriveHeader(src);
  assert.equal(printTree(readProgram(src, header).rows[0]?.tree as never), "(apply (apply add2 3) 4)");
});

test("reader: a repeated definition does not replace the first in the read", () => {
  // The entry the read keeps for a name is the first
  // definition's, so a later line is read against the
  // first definition's kind: with `g` first a value,
  // `g 1` reads as a construct even when a duplicate
  // below the first line makes `g` a function — and
  // the other way around.
  const valueFirst = readProgram(["g: 5", "g: x? x + 1", "b: g 1"].join("\n"));
  assert.equal(valueFirst.definitions.get("g")?.kind, "A");
  assert.equal(valueFirst.rows.find((r) => r.type === "define" && r.name === "b")?.tree.type, "construct");
  const fnFirst = readProgram(["g: x? x + 1", "g: 5", "b: g 1"].join("\n"));
  assert.equal(fnFirst.definitions.get("g")?.kind, "L");
  assert.equal(fnFirst.rows.find((r) => r.type === "define" && r.name === "b")?.tree.type, "apply");
});

test("reader: a bracket seat is one mouth — it is not curried into its elements", async () => {
  const { deriveHeader } = await import("../src/types.js");
  const src = ["mix:", "\t\ta", "\t\t[b c]", "\t? a + b + c", "bad: mix 1 2 3"].join("\n");
  const { header } = deriveHeader(src);
  assert.deepEqual(header.get("mix"), { fn: true, arity: 2 });
  // The second mouth takes one term; the third term stacks
  // into a row instead of feeding an element of the seat.
  assert.equal(
    printTree(readProgram(src, header).rows.find((r) => r.type === "define" && r.name === "bad")?.tree as never),
    "(construct (apply (apply mix 1) 2) 3)",
  );
});

test("reader: an input's type lives in the header — a call to it folds", async () => {
  const { headerFromTypeFile } = await import("../src/types.js");
  assert.equal(printTree(readProgram("r: w 5").rows[0]?.tree as never), "(construct w 5)");
  const header = headerFromTypeFile("w : Int -> Int");
  assert.equal(printTree(readProgram("r: w 5", header).rows[0]?.tree as never), "(apply w 5)");
});

test("reader: a mixed header — names and bracket seats in one row", () => {
  const src = ["tw : d [~s] ?", "\ts", "g2 : [~ts] i [~ls] ?", "\tts"].join("\n");
  const { rows } = readProgram(src);
  assert.equal(printTree(rows[0]?.tree as never), "(? [d [~s]] (block s))");
  assert.equal(printTree(rows[1]?.tree as never), "(? [[~ts] i [~ls]] (block ts))");
  // Each item is one mouth: a call folds per seat, the way
  // the .sn sources call `take_word d (s ' 1~)`.
  const call = readProgram("tw : d [~s] ? s\nr : tw 0 [1 2 3]");
  assert.equal(printTree(call.rows[1]?.tree as never), "(apply (apply tw 0) [(construct 1 2 3)])");
});

test("reader: a definition's leading # is the export mark — stripped for identity, kept as a level", () => {
  const { definitions, rows } = readProgram("#a: 1\n##b: 2\n###c: 3\nd: 4\n");
  assert.equal(definitions.get("a")?.exportLevel, 1);
  assert.equal(definitions.get("b")?.exportLevel, 2);
  assert.equal(definitions.get("c")?.exportLevel, 3);
  assert.equal(definitions.get("d")?.exportLevel, undefined);
  // The mark is not part of the name: `#k` defines `k`,
  // and a use site writes the bare name.
  const use = readProgram("#k: 41\nk + 1\n");
  assert.equal(use.rows[0]?.type === "define" && use.rows[0].name, "k");
  assert.equal(printTree(use.lines[0]?.tree as never), "(add k 1)");
});

test("reader: an import (`name`@~) spreads the package's exported definitions, helpers riding along", () => {
  const lib = "#inc: x? x + 1\nbase: 40\n#answer: base + 2\nsecret: 99\n";
  const main = "`lib.sn`@~\ninc 5\n";
  const { definitions, imports } = readProgram(main, undefined, { imports: new Map([["lib.sn", lib]]) });
  assert.deepEqual(imports, [{ name: "lib.sn", resolved: true }]);
  // The file's face: the two marked definitions, with levels.
  assert.equal(definitions.get("inc")?.exportLevel, 1);
  assert.equal(definitions.get("answer")?.exportLevel, 1);
  // `base` is private but `answer` cannot stand without
  // it, so it rides along — unmarked.
  assert.equal(definitions.has("base"), true);
  assert.equal(definitions.get("base")?.exportLevel, undefined);
  // `secret` is neither marked nor needed: it stays home.
  assert.equal(definitions.has("secret"), false);
});

test("reader: an import never shadows the file's own names; an unresolved import is recorded, not fatal", () => {
  const lib = "#inc: x? x + 1\n";
  const main = "`lib.sn`@~\ninc: x? x * 10\n";
  const { definitions } = readProgram(main, undefined, { imports: new Map([["lib.sn", lib]]) });
  // The file's own `inc` is the only one: the spread was
  // skipped, not merged.
  assert.equal(definitions.get("inc")?.exportLevel, undefined);
  const lone = readProgram("`nowhere.sn`@~\nx: 1\n");
  assert.deepEqual(lone.imports, [{ name: "nowhere.sn", resolved: false }]);
  assert.deepEqual([...lone.definitions.keys()], ["x"]);
});

test("reader: an import may name its package by identifier — a same-folder file or a standard library needs no string", () => {
  const lib = "#inc: x? x + 1\nbase: 40\n#answer: base + 2\nsecret: 99\n";
  const { definitions, imports } = readProgram("Foo@~\ninc 5\n", undefined, { imports: new Map([["Foo", lib]]) });
  assert.deepEqual(imports, [{ name: "Foo", resolved: true }]);
  assert.equal(definitions.get("inc")?.exportLevel, 1);
  assert.equal(definitions.has("base"), true);
  assert.equal(definitions.has("secret"), false);
});

test("reader: a package reference is stopped — for now a package is used by the @~ spread only", () => {
  const lib = "#foo: x? x + 1\nbase: 40\n#answer: base + 2\nsecret: 99\n";
  const imports = new Map([["Foo", lib]]);
  const stopped = [{ name: "Foo", resolved: false, note: "not permitted: a package is used by the @~ spread only, for now" }];
  // The whole package, held in one identifier: the
  // reference is recorded as not permitted, nothing is
  // brought in — no hidden definitions, no structure —
  // and the definition stays the marked form it was
  // read as. (The spread is the permitted way in: what
  // it brings can still be discarded when unused,
  // while a held package's whole face would have to
  // be materialized.)
  const held = readProgram("lib: Foo@\n", undefined, { imports });
  assert.deepEqual(held.imports, stopped);
  assert.equal(held.definitions.get("lib")?.tree.type, "marked");
  assert.deepEqual([...held.definitions.keys()], ["lib"]);
  // One function pulled straight into a name: the get
  // is stopped the same way, and stays a get.
  const pulled = readProgram("foo: foo @ Foo@\n", undefined, { imports });
  assert.deepEqual(pulled.imports, stopped);
  assert.equal(pulled.definitions.get("foo")?.tree.type, "infix");
  assert.deepEqual([...pulled.definitions.keys()], ["foo"]);
  // A private name's pull is stopped too — no reading
  // of the package happens at all.
  const denied = readProgram("s: secret @ Foo@\n", undefined, { imports });
  assert.deepEqual(denied.imports, stopped);
  assert.equal(denied.definitions.get("s")?.tree.type, "infix");
  // Two references to one package record the stop
  // once.
  const twice = readProgram("a: Foo@\nb: Foo@\n", undefined, { imports });
  assert.deepEqual(twice.imports, stopped);
  // A reference the host does not hand in is recorded
  // the same way and stays as read.
  const lone = readProgram("x: Nope@\n");
  assert.deepEqual(lone.imports, [
    { name: "Nope", resolved: false, note: "not permitted: a package is used by the @~ spread only, for now" },
  ]);
  assert.equal(lone.definitions.get("x")?.tree.type, "marked");
  // The stop is only for package references: an
  // ordinary infix `@` — the reverse get on a plain
  // value — reads as it always did, and records
  // nothing.
  const get = readProgram("r: 1 @ [10 20]\n");
  assert.deepEqual(get.imports, []);
  assert.equal(get.definitions.get("r")?.tree.type, "infix");
});

test("the 0u / 0r / 0b literals read as literals with their births in the text", () => {
  // 0u… is a Char written by code point, 0r… (hex) and
  // 0b… (binary) are UInts. The reader keeps them as
  // literal nodes whose text carries the birth, exactly
  // as 0x… carries the address birth; the stages below
  // read the birth off the text.
  const treeOf = (source: string) => printTree(readProgram(source).definitions.get("x")?.tree as never);
  assert.equal(treeOf("x : 0u3042"), "0u3042");
  assert.equal(treeOf("x : 0r10"), "0r10");
  assert.equal(treeOf("x : 0b10"), "0b10");
  assert.equal(treeOf("x : -0u61"), "-0u61");
  assert.equal(treeOf("x : -0r1"), "-0r1");
});

test("an attached fraction reads as one literal; spaced stays division (2026-12-26)", () => {
  const treeOf = (source: string) => readProgram(source).definitions.get("x")?.tree;
  assert.deepEqual(treeOf("x : 3/4"), { type: "literal", text: "3/4" });
  assert.deepEqual(treeOf("x : -3/4"), { type: "literal", text: "-3/4" });
  assert.equal(treeOf("x : 3 / 4")?.type, "infix");
  assert.equal(treeOf("x : 3/ 4")?.type, "infix");
});

test("malformed 0u / 0r / 0b literals are refused by the reader, by name", () => {
  // A malformed form is a SignSyntaxError at read time —
  // never an internal error, and never a silent misread.
  // (The grammar's shape requires at least one digit of
  // the right alphabet after the prefix.)
  for (const bad of ["0u", "0r", "0b", "0uZZ", "0uG1", "0rXYZ", "0b2", "0b102", "-0u", "-0b2"]) {
    assert.throws(
      () => readProgram(`x : ${bad}`),
      (error: unknown) => error instanceof SignSyntaxError && /malformed literal/u.test(error.message),
      bad,
    );
  }
});

test("a written !_ reads as the void term, not as the ! mark on _", () => {
  // The literal is one core (parseCore has always
  // carried the shape); the reader's mark stripping
  // no longer takes its ! away (2026-12-06). Marks
  // written on the literal keep it as their core.
  const { definitions } = readProgram("x : !_");
  assert.equal(definitions.get("x")?.tree.type, "void");
  const marked = readProgram("y : -!_").definitions.get("y")?.tree;
  assert.equal(marked?.type, "marked");
  if (marked?.type === "marked") assert.equal(marked.core.type, "void");
  // A ! before anything else is still the mark.
  const other = readProgram("z : !w").definitions.get("z")?.tree;
  assert.equal(other?.type, "marked");
  if (other?.type === "marked") assert.equal(other.core.type, "name");
});

test("tight operators bind stronger than application; loose ones stand outside (2026-12-13)", () => {
  const read = (src: string): string =>
    readProgram(src).rows.map((r) => printTree(r.tree)).join(" | ");
  // Add (guide tier 13) over apply (10.4): closed or open,
  // the operator folds into the last argument.
  assert.equal(read("f : x? x * 10\nf 3 + 1"), "(? [x] (mul x 10)) | (apply f (add 3 1))");
  assert.equal(read("f : a b? a * b\nf 2 3 + 1"), "(? [a b] (mul a b)) | (apply (apply f 2) (add 3 1))");
  // The mirror: x + f y is (x + f) y, the guide's own warning.
  assert.equal(read("f : x? x * 10\n1 + f 3"), "(? [x] (mul x 10)) | (construct (add 1 f) 3)");
  // Construct is coproduct too: 1 2 + 3 is 1 (2 + 3).
  assert.equal(read("1 2 + 3"), "(construct 1 (add 2 3))");
  // Range is tight; comparison (10.5), product, and == stand outside application.
  assert.equal(read("f : x? x\nf 3 < 5"), "(? [x] x) | (less (apply f 3) 5)");
  assert.equal(read("f : x? x\nf 1 ~ 3"), "(? [x] x) | (apply f (range 1 3))");
  assert.equal(read("f : x? x * 10\nf 3 , 4"), "(? [x] (mul x 10)) | (product (apply f 3) 4)");
  assert.equal(read("f : x? x * 10\nf 3 == 40"), "(? [x] (mul x 10)) | (equal (apply f 3) 40)");
  // Get (guide tier 17) binds stronger than application:
  // headC cell ' 0 is headC (cell ' 0). Getting a call's
  // result takes brackets: (headC cell) ' 0.
  assert.equal(read("f : x? x * 10\nxs : 10 20\nf xs ' 1"), "(? [x] (mul x 10)) | (construct 10 20) | (apply f (get_prop xs 1))");
  assert.equal(read("xs : 10 20\nxs ' 1 + 5"), "(construct 10 20) | (add (get_prop xs 1) 5)");
});

test("two spaces are the coproduct one tier looser: + 2  * 4  5", () => {
  assert.equal(
    onlyTree("+ 2  * 4  5"),
    "(apply (compose + 2 * 4) 5)",
  );
  assert.equal(
    onlyTree("[+ 2]  [* 3] 4"),
    "(apply [+ 2] (apply [* 3] 4))",
  );
  // Wider runs are the same one looser tier, not one per space.
  assert.equal(onlyTree("+ 2   * 4   5"), onlyTree("+ 2  * 4  5"));
  // The product stands outside the looser coproduct.
  assert.equal(
    onlyTree("1 2 , 3  4"),
    "(product (construct 1 2) (construct 3 4))",
  );
});

test("comparison stands at 10.5, between the two coproducts; == alone below the product (2026-12-24)", () => {
  const read = (src: string): string =>
    readProgram(src).rows.map((r) => printTree(r.tree)).join(" | ");
  // The coproduct gathers first, then comparison: a test's
  // literal comparison reads the call before the literal.
  assert.equal(read("f : x? x + 1\nf 53 = 54"), "(? [x] (add x 1)) | (assign_equal (apply f 53) 54)");
  assert.equal(read("f : x? x + 1\nf 3 != 55"), "(? [x] (add x 1)) | (not_equal (apply f 3) 55)");
  assert.equal(read("f : x? x + 1\nf 3 <= 4"), "(? [x] (add x 1)) | (less_equal (apply f 3) 4)");
  assert.equal(read("f : x? x + 1\nf 3 >= 4"), "(? [x] (add x 1)) | (more_equal (apply f 3) 4)");
  assert.equal(read("f : x? x + 1\nf 3 > 4"), "(? [x] (add x 1)) | (more (apply f 3) 4)");
  // A two-space gap bounds a comparison's reach: propositions
  // stand side by side instead of chaining across the gap.
  assert.equal(
    read("f : x? x + 1\ng : x? x * 10\nf 3 < 5  g 1 < 20"),
    "(? [x] (add x 1)) | (? [x] (mul x 10)) | (construct (less (apply f 3) 5) (less (apply g 1) 20))",
  );
  // The cost: a comparison after a two-space composition
  // binds only the last group; bracketing the composition
  // compares it whole. A point-free group is not a
  // comparison operand (named refusal, not a silent read).
  assert.equal(onlyTree("+ 2  * 4  5"), "(apply (compose + 2 * 4) 5)");
  assert.equal(onlyTree("+ 2  * 4  5 = 28"), "(apply (compose + 2 * 4) (assign_equal 5 28))");
  assert.equal(onlyTree("[[+ 2] [* 4] 5] = 28"), "(assign_equal [(apply (compose [+ 2] [* 4]) 5)] 28)");
  assert.throws(() => readProgram("5 < + 2  * 4  5"), SignSyntaxError);
  assert.equal(onlyTree("5  < 6"), "(construct 5 < 6)");
  // == (8) alone is below the product (9): products compare
  // whole. = (10.5) is above it: the element boundary.
  assert.equal(onlyTree("1,2 == 1,2"), "(equal (product 1 2) (product 1 2))");
  assert.equal(onlyTree("1,2 = 1,2"), "(product 1 (assign_equal 2 1) 2)");
  assert.equal(onlyTree("1,2 < 3,4"), "(product 1 (less 2 3) 4)");
  // A blank2 group may open with a comparison point-free
  // mark, the reading it had when comparison was tight.
  assert.equal(onlyTree("< 5  3"), "(apply < 5 3)");
  assert.equal(onlyTree("<= 5  3"), "(apply <= 5 3)");
  assert.equal(onlyTree(">= 5  3"), "(apply >= 5 3)");
  assert.equal(onlyTree("= 5  5"), "(apply = 5 5)");
  assert.equal(onlyTree("!= 5  3"), "(apply != 5 3)");
  // == keeps its old refusal in that position.
  assert.throws(() => readProgram("== 5  5"), SignSyntaxError);
});

test("struct join trees: [foo:v this~] and this~[foo:99]~ (2026-12-30)", () => {
  assert.equal(onlyTree("[foo:99 this~]"), "[foo : 99 this~]");
  assert.equal(onlyTree("this~[foo:99]~"), "(struct-join! this [foo : 99])");
  assert.equal(onlyTree("this~ [foo:99]~"), "(struct-join! this [foo : 99])");
  // The abolished both-postfix row keeps its row reading.
  assert.equal(onlyTree("[a~ b~]"), "[(construct _~a _~b)]");
  // A list spread in the rewriting position is not a join.
  assert.equal(onlyTree("xs~[99]~"), "(range xs _~[99])");
});

test("struct join order seat trees: spread first overwrites (2026-12-31)", () => {
  // The order states the seat: spread first is the
  // overwrite form, fields first the new structure.
  assert.equal(onlyTree("[this~ foo:99]"), "[this~ foo : 99]");
  assert.equal(onlyTree("[\n\tthis~\n\tfoo:99\n\tbaz:7\n]"), "[this~ foo : 99 baz : 7]");
  assert.equal(onlyTree("[\n\tfoo:99\n\tthis~\n]"), "[foo : 99 this~]");
  // A spread at both ends, or between fields, states
  // no order and is refused by name.
  assert.throws(() => readProgram("[this~ foo:99 other~]"), /struct-join-order-seat/);
  assert.throws(
    () => readProgram("[\n\tthis~\n\tfoo:99\n\tother~\n]"),
    /struct-join-order-seat/,
  );
  assert.throws(
    () => readProgram("[\n\tfoo:99\n\tthis~\n\tbaz:7\n]"),
    /struct-join-order-seat/,
  );
});
