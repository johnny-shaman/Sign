# sign-core-experimental

An experimental minimal core for Sign, written in strict TypeScript.
This is **not** a replacement for `alpha1/` and does not change its spec.
It tests one idea: how small can the kernel be if identifiers carry no
labels and meaning is read from arrows alone?

## What is in the core

- **Identifiers** (`src/core.ts`) — opaque ids. No name, type or
  classification is stored on them.
- **Arrows** — labelled by a verb; a verb + object (e.g. `[+ 2]`) is a
  single arrow. No verb is special-cased, including "be".
- **Identity and composition** — mismatched endpoints are refused.
  Identity laws and associativity hold by construction (arrows are
  compared in a flattened canonical form with identities removed).
- **Declared equalities** — two paths between the same endpoints can be
  declared equal, which is how a diagram is made to commute. The
  declaration holds inside larger paths too: `equal` reduces both
  paths by a rewrite system built from the declarations (each rule
  rewrites its larger side to its smaller, in length-then-spelling
  order), completed over critical pairs at declaration time —
  boundedly (500 rules, derived sides at most 64 arrows), and soundly:
  past the bound an equality can be missed, never invented.
- **Yoneda profiles** — `yoneda(id)` computes, on demand, the bundle of
  primitive arrows into and out of an identifier. Nothing about the
  identifier is stored anywhere else.

## Typed layer (`src/typed.ts`)

Endpoints are also tracked at compile time: `TArrow<A, B>` only composes
with `TArrow<B, C>`. The tokens `A`, `B`, `C` are TypeScript-only phantom
types declared by the user — at runtime every node is the same opaque id.
They are not classifications inside Sign; they exist so a later type
system has checked composition to build on.

Type checking is strict: `strict`, `noUncheckedIndexedAccess`,
`exactOptionalPropertyTypes`, `verbatimModuleSyntax`, and more in
`tsconfig.json`. Compile-time negative tests live in
`type-tests/typed.test-d.ts` (`@ts-expect-error` lines must not compile).

## Syntax layer (`src/syntax.ts`) — a spec-following reader

This layer was rewritten to follow alpha1's own spec instead of an
invented notation. It is a subset of the reading stage (読む段), built
from `alpha1/javascript/sign.pegjs`, `alpha1/javascript/operator_table.js`
and `alpha1/docs/coproduct_spec.md`:

- A space is the coproduct operator itself; a line is a flat
  list of terms, built by tight attachment of prefix/core/postfix (R2).
  Whitespace width is part of the reading: one space is the coproduct,
  two or more spaces are one looser coproduct step (three or more read
  the same as two), so `[+ 2] [* 4] 5` can be written `+ 2  * 4  5`.
  Width must survive formatting and copying — collapsing it silently
  changes the meaning — and indentation is a different thing.
- Brackets `[…] {…} (…)` are one kind of term.
- Infix operators fold by the operator table's tiers: `:` define (2),
  `?` lambda (3), `==`/`!==` (8), `,` product (9), the two-or-more-space
  coproduct (10.1), the six comparisons `< <= = != >= >` (10.5), the
  one-space coproduct (10.9), the range family (12), `+ -` (14),
  `* / %` (15), `^` (16), and so on. The six comparisons sit between
  the two whitespace widths (2026-12-24): a one-space application
  closes before a comparison (`f 3 < 5` is `(f 3) < 5`), and a
  two-space boundary stops a comparison's reach, so propositions can
  stand side by side (`f 3 < 5  g 1 < 20`). `==`/`!==` stay below the
  product at 8, which is what keeps product equality (`1,2 == 1,2`)
  reading as the two products. A comparison right after a two-space
  composition needs brackets around the composition. Main's document
  renumbers the same order with whole tiers (two spaces 10,
  comparisons 11, one space 12, range 13, `+` 14); this branch keeps
  its 10.1/10.5/10.9 numbering inside the same order.
- Adjacent terms resolve by leaf kind (§3.1): A A -> construct,
  L L -> compose, L A -> apply, A L -> the function is stacked (R47).
- P1: tiers 1-9 (`:` `?` `;` `|` `&` `==` `,`) cut the sequence;
  tiers 12-22 fold into the terms first — a tight operator combines
  the last element with the next, reaching into an open function
  chain for its last argument (`f x + 1 y` is f (x + 1) y).
- Indented blocks (TABs) under a `:` / `?` header are function
  bodies: plain rows, or branches `condition : value` with one
  optional trailing default row; a branch can hold a nested block.
  A bare row before or between branches is refused
  (body-bare-row-between).
- `:` names a definition; `=` is only a comparison. `_` is id, `!_` void.
- Backquote lines are comments under the spec's look-ahead rule.

```text
inc : [x ? x + 1]
[+ 2] [* 3] 5   =>  (apply (compose [+ 2] [* 3]) 5)
1 2 3           =>  (construct 1 2 3)
1, 2, 3         =>  (product 1 2 3)
```

The output is the resolved tree, as in the spec's §1.3 notation.
Composition needs no names: bracket lambdas standing side by side
compose (`[x ? x + 1] [y ? y * 2]`), what flows in runs through
the stages in written order — the first function first (R40) —
and the whole chain can end in a range, mix with a point-free
fold, or be taken by address and opened again
(`@$([x ? x + 1] [y ? y * 2])`); the type file follows the chain
(`A -> A`, or `A -> Range` when the last stage answers a range).
See examples/demo-anon-compose.ts.
Holes are read (§3.5): a bare `_` in a plain function's mouth
becomes a lambda parameter with a generated name (`sub _ 3` is
`(? [$p0] (apply (apply sub $p0) 3))` in this reader's nested-apply
notation); surplus values fill holes from the front (R34, k > n);
unfilled mouths become parameters (R34, k < n — the spec's one
variadic bracket `[~c]` is approximated by one name per mouth);
a hole followed by a function composes the identity when it sat
at the last mouth (R46) and is refused as G7 otherwise. A bracket
function's head is not a plain head, so its mouths take no R16
holes (alpha1 refuses them as G5; this subset follows the generic
R46 path instead).

The vessel is in: `[1 2 3]` is one sequence value (computed `!_`
elements drop); the product keeps its dimensions, so `1 2 , 3 4`
and `[1 2] , [3 4]` are the same two-row value (printed with the
rows bracketed); `==` compares sequences deeply; a sequence fed
to a plain function spreads over its mouths, one mouth takes it
whole, and a sequence returned by one composition stage feeds the
next stage's mouths. Infix arithmetic and ordering over a sequence
have no reading (computation over a sequence is by folds and
maps, R31). The question `=` holds a scalar seat
(eq-scalar-seat, #313 Q1 ruling, superseding the 2026-12-06
identity reading): it compares only the number family, chars,
and addresses, by value across births. With both sides
present and either a sequence, structure, string, range
descriptor or place view, `=` and its negation `!=` answer
`!_` with an eq-scalar-seat notice — `u = u` over a list is
`!_`, and the deep question is `==` / `!==`. A char beside
an Int or a UInt compares by its code, as a char beside a Float
already did; a lifted function's address compares by its R62
address key. The void surviving-side law beside `!=` / `!==`
is unchanged. The comparison fold `[=]` keeps its own
common-value seat (eq-scalar-seat-fold, named open).

Bracket functions are in (R64): a parameter written with one
bracket is one reference seat. The seat gathers the whole row
into one argument (`fp 1 2` reads `(apply fp (construct 1 2))`,
as in alpha1), and the pattern inside the bracket receives it:
names project from the front (a missing name is `!_`), a trailing
`~name` takes the rest as one List, and a nested bracket mirrors
a nested vessel (`[[a b]]` against `[[1 2]]`). Unlike alpha1, no
per-shape instances are made (R24/R25): the body is read at each
call with the projected names.

Structures are in (§2): a bare `name :` header holds a block of
fields (a one-field structure also fits in one bracket,
`[x : 3]`; fields are one per line, R144). Fields read each other
in any order and shadow outer names (R133); a cycle among fields
is `!_` with a name-cycle notice. The literal-key get `x ' k`
(R26) projects by field name or by written position (negative
counts from the back); a missing field or an outside position is
`!_`, a scalar reads as a List of length 1, and a get's kind is
the birth of the gotten thing, so a function field can be
applied through a bracketed get. A bracket pattern receives a
structure by matching field names, never positions. `==` on
structures is the entity's data being the same — the fields in
written order, recursively — and nothing else: there is no type
identity to compare. Literal range keys (`k~`, `[a ~ b]`, `~k`)
slice Lists and structures. Outside the subset: multi-line
brackets (so multi-field bracket literals), computed keys, and
the `@` mirror of the get.

Outside the subset: `$`/`@` address semantics
beyond leaf kinds, enclosures `|…|`/`||…||`, the spread-out `?`-row
and parameter-block header forms, continuation lines, and the
notices. A runnable tour is in
`examples/demo-text.ts`.

## Value stage (`src/evaluate.ts`) — piece 1

Evaluates the reader's trees following `alpha1/docs/value_spec.md`
(V1–V12). Values are Int (64-bit, held as bigint), `!_` (void),
sequences (2 or more values), structures, ranges, strings,
chars, and functions.

- V3: a computed `!_` at a value mouth disappears; an undefined name
  is a name whose value is `!_` (R21).
- V4: at a line root and at operator operands, a leftover whole
  function becomes `!_`; definition right-hand sides and bracket
  interiors are not evaluation sites. The `,` unit law and the R61
  order are implemented.
- V5: arithmetic on Int, `!_` as the unit on both sides, truncation
  toward zero; division by zero, overflow and negative exponents give
  `!_` with an information notice (V11: `zero-division`,
  `int-overflow`, `no-operation`).
- V6: comparisons give the left side or `!_`; three-term ranges give
  the middle; Int `=` is `==`.
- V7: `&` short-circuits; `|` and `;` remove void edges as units
  first, then read whole-function edges.
- V8: block bodies — a branchless block is a procedure
  (`l1 & … & ln`, stopping at a `!_` row); a block with branches
  chooses the first branch whose condition holds and answers its
  value as it stands, `!_` included — a taken arm's `!_` never
  falls through to the next branch
  (branch-void-no-fallthrough, 2026-12-31 ruling: `x < 3 : x / 0`
  over a default `7` answers `!_`, never `7`); a condition that
  does not hold moves to the next branch, with one optional
  default row. `|` remains the explicit rescue a writer writes.
- V9: definitions evaluate once, on their own line or when first
  referenced; names resolve innermost-first. A repeated
  definition does not replace the first: the first definition
  of a name wins, on every stage (the reader, the value stage
  and both compilers agree).

- Ranges: `a ~ b` is an interval value in either direction
  (`5 ~ 1` is the numbers decreasing, not an empty interval);
  a literal range key of `'` (`k~`, `[a ~ b]`, `~k`) slices
  a List or a structure — a structure's slice keeps its field
  names, an empty slice is `!_`, and a descending key walks
  downward. A range gotten by `'` reads as its numbers. A `~`
  against a sequence spreads it into the row (R51). `==` over
  ranges is their data.
- The range family: `a ~+ d`, `a ~- d`, `a ~* r`, `a ~/ r` and
  `a ~^ e` are open progressions — lazy sequences stepping by
  the operation with the right operand (`~^` raises each term
  to the operand). A following `~ end` caps one
  (`1 ~* 2 ~ 256`); a stepped operator on a capped range
  re-steps it, keeping its end. With no end, a get or a slice
  pulls only the numbers it reaches for. The point-free forms
  (`[~+]`, `[1 ~+]`) are plain two-argument functions (R32).
  Every written seat must stand (range-end-void, #313 Q1):
  a written end/cap/step that is `!_` voids the whole range
  (`(5 ~ (1/0)) ' 0` is `!_`); an open progression has no
  end seat and stands. A structure field is likewise a
  seat (struct-field-void-seat): a `!_` field keeps its
  written position, counts in length/slice/`==`, and an
  all-`!_` structure stands as its seats.

- Strings and chars: a string literal is a List of chars (§2),
  held as text; `'` indexes and slices it as chars (a length-1
  slice is the char), and `==` compares it with a written-out
  char sequence by the same data. Chars share the arithmetic
  family with numbers (§0.4) and compute by code point:
  shifting one char by a number (`\a + 1`) gives a char, while
  char − char and the other operations give numbers. Chars
  order by code point and strings lexicographically. A `~`
  against a string spreads it into its chars, and folds and
  maps run over the chars.

- Comparison folds (R31): `[<]` / `[<=]` are min and `[>]` /
  `[>=]` are max — the extreme value itself — and `[==]` /
  `[=]` give the common value when all terms are equal, else
  `!_`. A `!_` term is the unit of a comparison and drops out.
  Like the arithmetic folds, they run over a List's elements,
  a string's chars, or a single term as itself.

- Function addresses (R49/R62/R78): `$` on the passing side
  turns a function into an address value that can travel —
  into a mouth, a vessel, a structure field. `@` lowers an
  address back to the function (`@$inc 5`, and through a
  parameter: `use : f x ? @f x`). `$` on an address is the
  same address (μ); `$` on a value is `!_` with a
  `dollar-non-function` notice. Addresses — and functions
  themselves — compare by tree identity: a canonical reading
  of the body, the bound arguments and the captured values,
  so two separate `mk 3` instances are the same address and
  `mk 4` is a different one. (The full cycle minimization of
  R62 is approximated by a placeholder where a cycle closes.)
  The infix `@` is the mirror of the projection: `k @ x` is
  `x ' k`. Literal `0x…` addresses and `#` places stay with
  the hardware side (V12).

- Parameter blocks and defaults (R107): under a bare
  `name :` header (or a field's, R134), rows indented deeper
  are the parameters — one mouth per line: a bare name, a
  `name : default`, or a bracket row that is a reference seat
  like any bracket parameter — and a final row one level
  shallower is `? body`. A partial application left at a
  return site whose only open mouths carry defaults is
  filled with the defaults and the body runs (`t : y ? gq y`
  makes `t 1` = 2); the reader does not paste defaults at
  call sites. A bracket row does not take an element of
  a spread: a sequence handed to it is lifted into the
  seat whole, and its pattern takes the sequence apart
  (the ~ reading) — `mix [1 2]` gives the seat [1 2];
  one more wrapping nests one more level.

- Mixed headers: a parameter row may mix bare names and
  bracket seats in one line — `d [~s] ? …`,
  `[~ts] i h [~ls] ? …` — the way the .sn sources write
  them. Each item is one mouth: a name binds its thing
  whole, and a bracket is one reference seat whose
  inside is how the received thing is taken apart (in
  a sense, its type). The seats are the parameter
  block's rows without defaults — application, spread
  (R35) and surplus read exactly as the block's, the
  bracket seat's whole-lift included — and passing is
  always the bare value: brackets live only on the
  receiving side.

- Multi-line brackets (R117): a multi-line bracket stands
  on its own lines — after the opening bracket the line
  ends, every row is on its own line, and before the
  closing bracket the line breaks too (stacked closers
  share the closing line). The physical lines are joined
  with ⏎ row marks before any block is read, so brackets
  work the same in definitions, bodies and fields.
  A structure is *defined* by an indented block of fields;
  brackets *generate* a value on the spot — which is how a
  structure is written inside a function block, where
  indented rows are branches. Field separators are line
  breaks, always: inside a multi-line bracket, either every
  row is a field (and the bracket is a structure) or none
  is (and the rows are one expression spread over lines);
  a field's value never absorbs the next line. Hierarchy
  in blocks is indentation depth. (Field values in a
  bracket literal are read with the surrounding names;
  fields that read each other belong in the block form,
  which learns their kinds in two passes.)

- Floats and bit operators: a literal with a decimal
  point is a Float (an IEEE double, printed so it stays
  visibly a float: `4.0`). A float on either side of an
  arithmetic operator lifts the operation to Float — Int
  division still truncates, float division is exact — and
  the failures keep the Int attitude: division by zero,
  a NaN result and a non-finite result are `!_` with a
  notice, never a silent infinity. Ordering comparisons
  cross the number family by value; `==` stays within the
  kind, so `1 == 1.0` fails (the data differs, as with
  chars). Bit operators (`&&` `||` `;;` `<<` `>>`, prefix
  `!!`) run over Int and chars in the 64-bit width; a
  shift by less than 0 or by the width or more has no
  operation. Folds and point-free forms work per symbol,
  as with arithmetic. (The spec leaves both areas to the
  value stage's later pieces; these are the subset's
  readings, in the open.)

- The code-point and word literals: `0u` followed by
  hex digits is a Char written by its code point
  (`0u3042` is あ) — the way to write a char apart from
  an Int. `0r` followed by hex digits and `0b` followed
  by binary digits are UInts: a word in the ring
  mod 2^64, *not* an address (an address is `0x…`).
  A UInt is its own value birth: arithmetic wraps
  (`0rFFFFFFFFFFFFFFFF + 0r1` is 0), division and
  remainder are unsigned, comparisons against an Int
  read both numerically, and `==` stays birth-sensitive
  (a UInt is never `==` an Int). The char family rule
  is read first, so `\a + 0r1` is the Char `\b`. A
  literal wider than the word denotes its value in the
  ring; `-0u…` is the Int of the negated code point
  (as `-\a` is), and `-0r…` negates inside the ring.
  Malformed forms (`0u` alone, `0b2`) are refused by
  the reader with a `malformed literal` syntax error.
  A `0u` code point no char can stand for — above
  U+10FFFF or in the surrogate gap — is refused as a
  not-yet, the same rule char arithmetic answers by.
  (Decisions where the spec is silent, flagged for
  review: the over-wide literal wraps; the unstandable
  code point refuses.)

- Resources (V10): tail calls loop in place — a call at
  the body's root, inside a root bracket, at the right of
  `&` or of a void-left `|`, or in a block's last row or
  last branch hands the next call to a loop in the body
  runner, so tail recursion is bounded by work, not by
  depth (`down 50000` answers 0; the canonical
  `(n < 1 & 9) | f (n - 1)` form answers at 5000). The
  depth of evaluation nesting is cut at 10,000 and the
  running line's work at 20,000,000 (both are
  `evaluateProgram` options; where both trip, depth is
  reported). A cutoff is never a value: it escapes every
  operator to the running line, whose answer is `!_` with
  a `resource-depth` / `resource-work` notice, the next
  line still runs, and a definition cut off mid-run is
  not remembered — it runs again when pulled. An idle
  loop meets the work cutoff the same way. A smaller
  limit therefore yields the true answer or a cutoff,
  never a wrong answer. The evaluator rides its own
  stack machine, as alpha1 does: every evaluation is a
  generator, the generators sit on an array, and one
  driver loop turns them — a yielded request pushes, a
  return pops and hands the value back, a throw is
  delivered down the stack so the catches inside the
  evaluation see it as a call stack would deliver it.
  The depth a program reaches is therefore bounded by
  the limits and by memory, not by the JS stack; only
  the reader's recursion over the source's shape, and
  printing a deep value, still ride the engine's stack,
  and an engine stack failure there is converted to the
  depth cutoff, keeping the same contract.
- The wheel-stops (V10, stopped as V12 not-yet, as the
  spec orders them — a limit exceeded first arrives
  first): a tail loop that returns to a state it already
  passed (an idle, found by Brent's method over the
  trampoline's states) and a call re-entered with the
  same actual arguments while it is still being answered
  both stop the line as not-yet, and the next line runs.
  A call's identity is its closure, body, and bound
  arguments — the R62 identity the addresses already use.
  Definitions are collected before they are read (P2),
  so mutual recursion and forward references read as
  written; the reader pre-registers each definition's
  kind from its spelling and replaces it with the
  learned kind as the definition itself is read.
- Return positions on edges (V10): a call on a `,`/`;`
  edge whose later edges are all `!_` is a return — the
  call is held and the later edges read first. One whole
  function on an earlier `,` edge stands in when the
  called answer is `!_`; with two or more, the called
  answer stands as it is. For `;`, a whole function on
  the later edge leaves the call in return position
  too, the xor decision deferred to the chain's final
  answer; the same deferral covers a whole function on
  the left of `|`. Identity-headed (`_ (f x)`) and
  identity-tailed (`f x _`) calls, and a call with only
  `!_` terms behind it (`f x (3 < 2)`), are returns as
  well. The spec's examples hold at depth 5000:
  `lc` / `lq` / `lr2` answer 9, `cd` answers 0,
  `(inc , lz n) 5` and `(inc ; lz n) 5` are 6.

- The negations are revived as right-associative chain
  operators (2026-12-04, reversing an abolition earlier
  the same day): comparisons have two domains. The order
  family (`<` `>` `<=` `>=`) folds left, and its
  three-term chain takes the middle. The equality family
  (`=` `==` `!=` `!==`) folds right: a chain `a OP b OP c`
  reads as adjacent pairs sharing the middle term,
  `a OP (b OP c)`, at any length — so `1 != 2 != 1`
  answers 1, where a left fold would answer `!_`. The
  negation selectors carry the surviving-side law: a `!_`
  on one side is strictly not equal to anything that is
  there, so the surviving side is answered —
  `(3 < 2) != 3` and `3 != (3 < 2)` both answer 3,
  `x != !_` answers x, `!_ != !_` answers `!_`. With both
  sides present, `!=` negates `=` (by value across the
  family) and `!==` negates `==` (the data itself). The
  tight spellings segment as single operators again
  (`a!=4` is `a != 4`, longest match), while the spaced
  `a! = 4` keeps its factorial reading. `===` remains
  deleted: it was never in the table, and `==` followed
  by `=` still fails as an ordinary read error. The
  shifts `[<<]` / `[>>]` and the negations `[!=]` /
  `[!==]` remain the plain two-argument point-free
  forms of R32. The self-hosted mini stage has them
  too: the mini lexer forms a `!` token only directly
  before `=` (so `!_` and the postfix `!` read as
  before), the mini parser folds chains of one equality
  operator (= == != !==, codes 61 / 6161 / 3361 /
  336161 on its tag-7 tree) to the right, type.sn
  derives the left type for the new codes with matching
  sizes, and the mini codegen combines the (value,
  present) pairs by the surviving-side law. Remaining
  divergence, pinned in the tests: mini equality over
  sequence values compares the slot, as its `=` always
  did — two separately built [1 2] records are unequal
  there — where the TS stages compare the data itself,
  so `[1 2] !== [1 2]` answers the left in the mini
  stage and `!_` on the TS stages.

- Decision A (2026-12-04): an order chain of four or
  more terms is refused. On the TS reader, a maximal
  same-direction run of order operators (`<` with `<=`,
  or `>` with `>=`) that reaches three operators throws
  a `compare-chain` SignSyntaxError — in bare bodies,
  brackets and function bodies alike; three-term chains
  keep taking the middle, mixed-direction runs and the
  equality domain are untouched. The mini parser cannot
  throw, so a definition body whose comparison is
  followed by a same-direction order run of three
  operators in total (counting the comparison itself,
  and counting a run that follows an equality operator
  from that operator) gets an error tree (tag 0, the
  two-slot form `[0, 0]` — a bare `[0]` node in a body
  made the mini parser drop the following definitions,
  a bug the plain failure trees also had, fixed in the
  next note) and answers `!_`, while the
  rest of the program parses and answers as before.
  Pinned divergence, unchanged by this decision: the
  mini stage has no three-term middle rule — a
  three-term chain keeps only its first comparison
  (`x : 1 < 2 < 3` answers 1 there, 2 on the TS
  stages), its tail dropped with the rest of the line.

- The bare failure tree is gone (2026-12-04): every
  failure tree the mini parser emits is `[0, 0]` now.
  A bare `[0]` node in a body tree — a length-1 record
  holding only tag 0 — has exactly the shape of the
  empty sequence the parser itself uses as its no-list
  sentinel, and in the compiled stage a definition
  whose body contained one lost every following
  definition at parse level (the same parser source
  read under the value stage returned all the defs, so
  it was a confusion of the compiled stage's
  representation, not of the parser's logic).
  parsePrimary (a `-` with no number after it, and the
  fall-through row), parseGetKey and parseBoundKey
  produced the bare form, so any unreadable body
  (`x : -`, `x : 1 + -`, a failed get key inside a
  function body) triggered it; they emit `[0, 0]`,
  the form ordCheck already used. The bad def is kept
  as an outside-slice def answering `!_` (type.sn
  derives `?` for it) and every following def survives.
  No defs were added or removed (646 in the bundle);
  the fixed parser reads the pre-fix bundle to the
  identical stage-1 fingerprint, and over the post-fix
  bundle the only node-count changes are the four
  edited defs' own bodies (+15 nodes in total).

- The one-position key: `~k` and `[k]` are the same key
  (R79) — the slice of that single position, kept as a
  vessel: a List gives a List of one (so it does not
  `==` the element), a structure a structure of one
  field, a scalar itself. Keys stay literal (R26): a
  computed key like `(1 + 1)` is refused by name, and a
  key's name is never looked up in the name table.

- Literal addresses (R62/R98): `0x…` and the
  width-prefixed `NxHHHH` are address values in a 64-bit
  unsigned word (the width is the address's born word
  size, not part of its value). Address ± address, the
  bit operations, address × count on its right, and
  `<< k` stay addresses; address / address is an Int,
  address % address an address; comparisons are
  unsigned. The forms with no arrow in the address
  domain (address × address, shifts by an address,
  powers, prefix `-`) answer `!_` with an
  address-without-arrow notice; the mixed forms
  (address ± number, number-first products, address
  compared with a number or with a non-number) answer
  `!_` with an address-number-mix notice; a value
  operator on a function's address answers `!_` with a
  level-mismatch notice. Those `!_`s are carried: an
  enclosing value operator answers `!_` too, while a
  `,` product or a mouth drops them as usual. An
  address absorbs a `!_` arriving at its arithmetic.
  Getting from an address: `k~` is the address shifted
  by k words of its born width, a bounded range key is
  the unseen List of the places at those positions
  (receivable by a bracket pattern like any List),
  name and negative keys are `!_`. Reading the content
  at a position, and a `#` write (whose answer is V12
  in the spec's own value stage), are refused by name;
  the width-multiple warning of the spec's reader is
  not emitted here. A function address and a literal
  address compare as different data (in the spec they
  meet in the address comparison; function addresses
  carry no number here). The write's left is checked as
  a place: a function address there is noted
  level-mismatch where the write is evaluated (R62),
  and writing to a difference or a shifted address is
  refused by the reader — a difference is not a
  position (G21). See examples/demo-io.ts.

Outside this piece, refused by name as `interpret-not-yet` (V12):
computed keys of `'`.
Runnable tours are in
`examples/demo-values.ts` and `examples/demo-bodies.ts`.

## Type file (`src/types.ts`)

Plain Sign code carries no annotations; `deriveTypes`
derives one signature per definition, written with `->`,
for a separate type file (the source is never touched,
and `->` appears only in the type file). The vocabulary
is the reader's own A (a value) and L (a function whose
signature is not traced), refined by following the
conversion rules through uses: a partial application is
the rest of the arrow (`plus1 : add 1` is `A -> A`), a
composition chains arrows, a chained application is
followed link by link, a get on a structure is the
field's type, `$` lifts a function onto the heap as a
value, typed by the cell that holds it, a
product keeps its function edges' types, and recursion
is solved as a fixed point over the definitions. What
cannot be followed stays `?` rather than being guessed:
a parameter is A by birth, so a higher-order use of a
parameter is typed as the construct the reader itself
reads, and opening a parameter's address (`@f`) leaves
the result `?`. Following the conversions also exposed
a reader divergence, fixed in the same piece: a partial
application's definition was registered as kind A, so
`plus1 5` read as a construct; its birth is L while its
mouths are open (alpha1's `add1` row), and only a closed
application is A. Where an operation determines the type
outright, the signature says so concretely (Int, Float,
Char, Str, Addr, Range, UInt): literals carry their kind
(a `0u…` literal is a Char, a `0r…` / `0b…` literal a
UInt, a `0x…` an Addr),
arithmetic and bit operations follow the value stage's
own determination (a float makes a float, a char shifted
by `+` stays a char, address arithmetic stays an
address, an address divided by an address is an Int), a
get carries the elements' or fields' concrete types, a
fold written at the call site folds the types too, and
the range family reads both sides by code and answers
a Range — of Int terms, or of Char terms when its start
is a Char, a birth the derivation carries internally
while the file still spells both `Range` (a get on a
char-born range derives Char, a slice of it a List of
Char). A parameter is pinned only by a determining use —
as an operand of the range family, or in a concrete
seat of a traced arrow (`torange : x ? x ~ 5` is
`Int -> Range`, and a caller of it is pinned through the
seat). Arithmetic against a literal does not pin:
`inc : x ? x + 1` stays `A -> A`, because x may be Int,
Char or Float, and the type file does not choose. An
address is its own type: where the spelling gives the
address value — a literal address as written — the
signature carries the value itself (`ad : 0x10`), and
the same address reached through another name is the
same type; an address computed in the file keeps the
kind Addr. A `$` lift is the other address kind: the
function it lifts lives on the heap as a value, so the
lift's type is the cell that holds it, `Cell(W)` —
and where the content is a function, W is the sum of
the lift's places: the union of the shapes of every
`$` site of that function in the file, a site's shape
being the row of the types of the arguments the lift
has already captured (`$add`'s shape is `[]`,
`$[add 9]`'s is `[Int]`), spelled `Union(...)` when
the sites disagree (`p : $inc` is `Cell([])`; two
sites of different shapes make both sites'
definitions `Cell(Union([], [Int]))`). A lift the
file cannot follow to a named function — an anonymous
function, a parameter's — keeps the address spelling.
Opening an address takes the pointed function's type
where the pointing is visible in the file — `$@f`, a
definition holding `$f` (followed through names), an
anonymous function included — because what @ opens can
really be applied. A parameter's address stays `?`:
@ is also where a function comes in as an input, and
that type lives with the caller. Not every name a line
uses is defined in the file: such a name is an input —
it has no birth here, so the reader reads it as a value
wherever it stands (`w 5` is a construct, not an
application), and only a determining use pins it (an
operand of the range family is an Int, unless it stands
beside a char literal, where the range may be char-born
and the use pins nothing). Inputs are
listed after the definitions under their own marker
line, and the definitions are re-derived with the
inputs in hand.
The derivation text is internal — it is not a `.st`
file. A `.st` is the source's own name with the
extension exchanged (`stNameFor`), in the same
folder: a human-written test evaluated by the same
evaluator as the `.sn`, and a proxy that collects
type information from its propositions (see the
`.st` test file section below). The generated type
header form is abolished; the derivation text below
is read back in as an internal header / pin
transport, not written beside the source. The left of an
arrow is the memory model itself: the mouths in
the order and shape they lie in, and the right is
what following the body's operators gives. Read
with the header (parseTypeFile /
headerFromTypeFile), each name carries its type
before the source is read, so the reader folds a
call by the type the name carries: a multi-mouth
function calling itself, and a call standing
above its definition, fold like any other call —
without the header both stay rows, and the
compiled stage skips them. deriveHeader generates
the text and the header together, repeating until
the header stands still, since a call that only
folds with the types attached feeds back into the
signatures. A bracket seat is one mouth of that
shape, never split into its elements, so a seat
taken by reference is never curryable into its
elements' arrows; a defaulted mouth writes its
default's type after a colon (`gq : A -> A : Int
-> A`), the way the parameter block writes the
default itself. A self-recursive function's result
follows its own arrow, so derivation alone leaves
it `?` — but the file does not guess the rest
either: it measures it, as the last paragraph of
this section tells. An input function's type
likewise lives in the header: a written
`w : Int -> Int` makes `w 5` an application.
An input's stated shape can also be a value a host
hands in, and then the compiled stage takes it in:
where the header states an Int, a Char, or an open
sequence of them (`[Char ~Char]`, `[Int ~Int]`, a
Str) for a name the file does not define, the
compiler gives the name a cell in the module's
memory, just under the dynamic-force scratch, and
reports it in the result's `inputs` (name, cell,
kind). The memory is exported as `memory`; before
calling any export the host writes each input in —
the value itself for an Int or a Char, or, for a
sequence, the address of a sequence record
([length, elements…], the heap's own layout) laid
in memory — and the name reads it at call time,
like a definition whose value the host supplies.
This is the file's @ side made concrete: what
comes in arrives as an address, and its type is
the shape the header states. The generator leaves
an input's shape open (A) unless a range use pins
an Int (a range use beside a char literal does not),
so a hand-in shape is one the `.st` states
in writing; a shape left open, and an input the
program never stands on, are not handed in. The
value stage does not take inputs in — an input
name there stays undefined, and answers standing
on it stay `!_` or unapplied.
The derivation text's own skeleton is fixed: the
definitions stand first, unmarked, and each section
after them is introduced by a marker line — a line
holding exactly one of the format's reserved words,
`inputs`, `addresses`, `sizes`, `counts`, and
nothing else. This internal transport form is
machine-generated and never handwritten — and never
a `.st` file — so it holds no comments: the
four words are reserved in this format, not in
the language (Sign itself has no reserved words),
and a reader matches a marker whole, never by
part. A lone word that is not a marker is a
format error, not content — every content line
carries ` : `, so a marker-shaped line a reader
does not know means a file it does not know.
The addresses a file touches stand in their own
section of the `.st`, keyed by the address value
itself, and the line states the place's shape —
how the file touches the place, the type of its
interaction with memory, in three shapes. Writing
to an address with infix `#` is plainly a write to
that place, and reading with prefix `@` at the
same address value is plainly a take from it. A
place the file both writes and reads is a heap
cell, `Cell(W)`: a `#` write declares the type of
what stands at the address, and an `@` read takes
that type back out of the ledger. The type lives
in the file, at the key of the place; nothing has
to ride with the value at run time to say what it
is (no RTTI). A successful `#` answers the
destination address, so a write's own type is the
address it writes to. A place the file only writes
is a sink, `Sink(W)`: `#` is a single write of one
value — it does not loop over a row, and no list is
handed over — so W is the written values' type
itself. Moving many words is the program's loop, by
recursion or map, one `#` per word. An address the
file only reads is an input, `Input(E)`: `@` is a
single read, and the read value's type does not
settle in the file — nothing here writes the place,
and shown code takes no inputs in — so E stands
open (`Input(?)`), and a read there derives `?`. Writes
of disagreeing types to one address leave the
shape's content open (`Cell(?)`), the shape itself
being a fact the file does know. And what
derivation still leaves open,
the file's own shown code measures: the source is
run in the value stage (bounded, best-effort),
and the births of the values it actually answers
settle value definitions the derivation left
untraced, and the return tails of the functions
those answers applied — every measured application
agreeing, or the tail stands as derived. A
definition the shown code never brings to a value
keeps its derived type; nothing is extrapolated
past the covered uses. See
`examples/demo-types2.ts`.
The `sizes` section of the `.st` records each
definition's size: the node count of its own body
tree, in the same count the compiled stage uses.
That is the information the substitution-versus-
sharing decision is made on — a small body is
cheap to write out again at each reference, a
large one is better computed once and shared.
Only the definition's own size stands there; the
expanded size, through other definitions' bodies,
is the consumer's own computation from these.
See `examples/demo-types-size.ts`.

After the sizes, a final section — the `counts`
section — records the
repetition counts that are statically determined
(the designer's ruling, 2026-12-06: a loop count
is a static fact of the same kind as a size, so
the type file can hold it instead of the count
being materialized as a sequence). Two shapes
are covered: a loop writing whose count resolves
to a literal — recorded against each fold
definition, the writing that runs the loop — and
a countdown recursion (a function whose first
mouth is tested against 0 and decremented by 1
at the self-call) applied with a literal, or
name-chain-to-literal, first argument — recorded
against the calling definition. A count that is
not statically determined (a parameter, a
computed expression, an input) records nothing:
the line's absence means the count is open —
the stream/iterator region, where repetition is
driven by a map over an open range — not that
the count is zero, and not an error.

The counts are also how a statically-counted
loop writing is measured: evaluating the writing
itself materializes the count sequence (at
30,000,000 turns that alone exhausts the
sandbox's memory), so derivation runs the
expanded rows — the loop in its down form, which
measures in constant space — and reconstructs
the loop definitions' own sequence births from
a small-count surrogate's element births and the
recorded count. The resulting `.st` is byte-for-
byte the materializing derivation's, apart from
the counts section itself.

The left of an arrow is measured by the same
shown code, because a function's left type is the
type of the value passed to it: the arguments of
the shown calls settle the seats they all agree
on — a literal's birth, or a name argument's own
measured birth passed along. A bracket seat takes
its value whole: an open sequence pattern keeps
its openness and takes the elements' agreed birth
(`[Int ~Int]`), and a fixed pattern takes the
passed vessel as it stands. A structure passed to
a seat stands on the left as itself, its fields
written as the identifier pairs that carry the
types — a bracket pattern opens a structure by
key name, so the key name is the type. The
structure's own name is not a type name: a
structure is just the structure type. See
`examples/demo-types3.ts`.

## Compiler (`src/compile.ts`) — WebAssembly

The compiler stage, aimed first at WASM (the user's
choice, 2026-11-30; QEMU later). Values: a definition built from Int literals,
`+ - * / %`, and names of other compiled definitions
becomes a WebAssembly function exported under its
name. Functions: a plain lambda whose body is built
from its parameters, Int literals, the operators
below, compiled value names, and full applications
of compiled functions becomes a function with one
i64 parameter per mouth, because the operations the
parameter flows into determine it; parameters shadow
definitions, and a definition may call itself.
Branches: every compiled function returns a pair
(i64 value, i32 present) — the present flag is how
`!_` is placed. With it, the comparisons and the
three-term chain (the middle is the witness), and
`&`, `|` and `;` compile with the value stage's own
readings: `&` and `|` do not read the side that
cannot matter, so recursion written as
`(n < 1 & 0) | n + (sum (n - 1))` really terminates;
`!_` is the unit of arithmetic; division by zero
answers `!_` where WASM would trap; and a `!_` at a
call's mouth stops the application (the partial
application itself is the closure piece, below).
Closures: `$` lifts a function into a delay together
with ALL the arguments it has already been given,
and `@` takes a delay out and forces it, counting
the coproduct added behind it — the captured
arguments first, then the added ones, in order (the
designer's statement of the pair, 2026-12-01). A
delay is a record in the linear memory (function
index, arity, captured count, captured values); a
partial application is the same delay without the
`$`, and a bracketed row spreads over the mouths
(`@p [3 4]`). Captured arguments must be arguments
that cannot be `!_` (a `!_` at a mouth vanishes and
shifts the rest, which would change the count).
Where delays live (the designer's points,
2026-12-01): synthetic functions are interned by
syntax tree — the same point-free chain or
anonymous lambda, written twice, is one function at
one address — and a bare function value is that
function's static object at the bottom of memory,
written once by a data segment and never
overwritten, so `$inc` is the same address in every
lift. A delay with captured values is pushed on a
delay stack growing down from the top of the page:
one evaluation (a call at depth 0) owns a segment,
nested calls share it and copy nothing, and when
the evaluation ends its result is snapshotted into
the heap — the deep copy a definition
(`name : value`) takes of its object at the
definition's place — and the segment is reclaimed.
A result whose shape the snapshot cannot traverse
(a delay whose target only the record knows, a
sequence of mixed shapes) leaves its segment
standing. Fewer definitions, fewer snapshots:
point-free flow is the fast path, by design.
Reading a delay back: a function
input is a parameter holding a delay's address (an
Input is an address, and the address is its type),
and `@f` forces it — the record is read, the
captured arguments go first and the added ones
behind them, dispatched on the record's own arity
through a function table. A delay made by `$` is
addressed, and only an addressed delay can be
`@`-forced; `@f` as a value hands back the function
itself, a copy of the record with the flag cleared,
and forcing that answers `!_` here where the value
stage says not-yet. An anonymous function under a
lift (`$[x ? x * 3]`) is compiled as an unnamed
module function. A dynamic force's result is taken
as an Int — the operations at the use site are the
contract — and overshooting the record's arity
answers `!_` at an Int site, where the value stage
stacks the surplus into a construct. Composition: a
composition (`inc dbl`) runs its stages in written
order, the value flowing from the first stage on
(R40), and compiles as an unnamed module function,
like an anonymous lambda — the parameters feed the
first stage (a partial application is a stage like
any other, its captured arguments already inside),
and each later stage takes exactly the one flowing
value; a stage that does not, or a function handed
from one stage to the next, waits for a later piece.
A composition is a closure value like any other: it
can be named, lifted with `$`, handed in as an input
and forced with `@`, and a `!_` in the flow stops it.
Block bodies: a lambda whose body is an indented
block compiles with the value stage's readings (V8)
— a procedure's rows run in order, a `!_` row ends
the block with `!_` and the last row answers; a
branch block tries its branches in order, the first
branch whose condition holds answers its value as
it stands, `!_` included (branch-void-no-
fallthrough — only a condition that does not hold
moves on), the trailing bare row is the default,
and a branch value may itself be a block.
Sequences: a vessel, a written row and a product
are records in the same memory (a length slot, then
the elements; a `!_` element drops out, an empty
sequence is `!_`). A scalar reads as a sequence of
length 1 — an Int at a sequence mouth is wrapped
into a sequence of one. Gets take literal keys: a
position (negative from the back), the
one-position key, and slices in either direction;
a slice stays a sequence here even at length 1.
Folds combine a sequence in order. A written
vessel spreads over the mouths of a plain
multi-mouth function when it comes first (R35);
a pattern seat takes the sequence whole — a
missing element binds `!_`, a spread binds the
rest, a nested pattern reads its element as a
sequence in turn.
Structures and defaults: a structure is a record
of (value, flag) field pairs in written order — a
field keeps its `!_`. Its shape is static, so gets
by name and position read the record directly,
and a slice keeps the fields it walks. A
parameter block is one mouth per row; a function
with defaults takes (value, flag) pairs, and a
call the defaults complete is filled by its
prologue, each default read with the earlier
mouths bound (R107). A mixed header's seats and a
parameter block's bracket rows compile the same
way: each bracket seat is projected by its own
pattern prologue, at its own seat (the value local,
doubled for a defaulted function), before the body
runs.
Addresses and writes: a literal address is an
unsigned word with a born width; its arithmetic
mirrors the value stage (the mix and the overflow
answer `!_`, absorbed rather than a unit), and
its comparisons are unsigned. A get reads the
module's own memory — a position key reads the
word beyond, a `k~` key shifts the address, a
bounded key is the row of the places there. A
`#` write stores one word — a single write, never
a loop over a row; many words are many `#` writes,
looped by the program's recursion or map — and a
successful write answers the destination address;
a write that does not happen answers `!_`.
Chars and strings: a char literal compiles to its
code point, its kind staying Char. The value
stage's determination holds — one char shifted by
a number (`+` or `-`) is a char again, checked
against the code points (outside them, or in the
surrogate gap, the answer is `!_`); every other
combination, a negation and a bit-not included,
is a number. A string is a List of chars (§2): a
sequence record of code points, so gets, slices
and folds walk it as they walk any row, a char
reads as a list of length 1 — itself — and an
empty string is `!_`, as an empty row is. A `#`
write takes one word: a char writes its code, and
a string is written by looping its chars — by
recursion or map, one `#` per char — never by one
`#` looping over the string. A
parameter's kind is read from the seats it fills
as well as from its own uses, so a string
forwarded whole into a sequence seat stays a
sequence, and provisional seats are the body's
own seat-blind reading, so recursion by slices
settles from the first round. One boundary
stands: the reader folds a row into an
application by the arities of the definitions
above it, so a call to a multi-mouth function
not yet defined there — a function calling
itself with several mouths included — stays a
row here; recursion over a string goes by
slices, one mouth at a time, until that fold is
revisited.
The word literals ride the same kinds: a `0u…`
literal is a Char constant (its code point, with
the range check above), and a `0r…` / `0b…` literal
is a UInt — a word on the integer unit, never the
FPU. UInt arithmetic wraps natively in i64, its
division and remainder are the unsigned `div_u` /
`rem_u`, its comparisons the unsigned set, and a
UInt at an Int parameter seat is the word itself
(a parameter carries no birth in this stage; the
body's operations decide). UInt definitions are
memoized like any value definition but are not
substituted at reference sites — the substitution
candidates stay Int and Char, so a UInt is shared
through its cell. Two UInt boundaries are pinned
outside the slice: a comparison chain over a UInt
(the chain machinery is signed today) and a shift
over plain numbers (only the address domain
shifts, as for Int).
Running the exports gives the same values as the
interpreter (division and remainder are the
truncating `i64.div_s` / `i64.rem_s`, as in the
value stage). The module is encoded directly — one
type per arity, function, memory, global, export
and code sections — with no assembler dependency.
Everything outside the slice is listed
in `skipped` with its reason, never guessed at: the
compiler's form of not-yet. One settled difference
from the value stage: WASM i64 arithmetic wraps on
overflow, where the value stage answers `!_` with
an int-overflow notice. Wrapping is the user's
ruling for the compiled stage (2026-12-01) — C's
way, as he put it.
Row splicing: a bare row melts the elements of any
item whose value is a sequence into the row, as the
value stage reads it — `a b` with `a : [1 2]` and
`b : [3 4]` is the row `[1 2 3 4]`. An item written
as a bracket stays one element (a parenthesized row
is a bracket: its inside is read without splicing),
and a product never splices. Splicing follows the
checker's kinds, as the rest of the slice does: an
item the checker reads as a sequence splices, and a
name the checker reads as a number is stored whole
even if a sequence reaches it at runtime. The
QEMU stage does not splice yet — a follow-on, as
strings and inputs were before it.
Inputs: a name the file uses without defining is an
input; its shape lives in the `.st` header (the
generator leaves an input's shape open unless a
range-family use pins it to Int — one beside a char
literal does not). The module
exports its memory and gives each input a cell,
between the static function objects and the heap;
the host writes the value — or, for a sequence, its
record's address — into the cell before calling any
export, and reads the input's function as a call at
run time, not a baked constant. The cells first sat
just under the dynamic-force scratch, in the heap's
growth path: a heavily allocating program overwrote
them mid-run (measured with the self-host lexer
below, whose heap crossed them within one token
pass). They now sit above the statics, where the
heap starts over them and only grows away. A host
laying a sequence record for an input must likewise
place it clear of the heap's reach — high in grown
memory, as the self-host harness does.
Tail calls: every definition is emitted twice — a
wrapper, which owns the definition boundary (the
call-depth bookkeeping and the snapshot above),
and a raw twin holding the body itself. A call
whose pair flows verbatim to the function's own
return — at a body root, or at a block's trailing
default row — replaces the current raw frame with
the callee's raw twin (`return_call`), so a chain
of such calls runs in constant stack under the one
outermost wrapper; a million-deep tail recursion
is a test, not a hope. A branch arm's value is
verbatim as it stands, `!_` included
(branch-void-no-fallthrough), so an arm call that
actually completes may tail-call without a
never-void proof; the never-void greatest fixpoint
over the settled table still gates the positions
whose pair is not verbatim (a procedure's last
row), conservative at every step — a parameter
can be `!_`, a get can miss, an application is
read as the call it makes, and every branch arm
is a possible `!_` answer. A force whose arguments
include a `!_` still answers the void pair without
calling, tail position or not. Two kind
mechanisms feed this: the provisional result kind
is seeded from the body's own shape (a wide
construct, an open slice, a sequence parameter
returned whole) and propagated through bare calls,
so a cycle of definitions returning a sequence
through one another — the self-host lexer's shape —
derives its kind with no identity wrapper faking
it; the seed is a starting point only, still
derived by the rounds and still pruned by the
settling pass when the check fails.

## Self-hosting (`selfhost/compiler.sn`)

The user's plan (2026-12-01): self-host on WASM.
Stage 1 put strings and chars, the `.st` header and
inputs into the compiled slice. Stage 2 is
`selfhost/compiler.sn` — a small compiler written
in Sign itself (a lexer, a parser and a WASM code
generator, about a hundred definitions), compiled
by the TypeScript compiler. The mini language it
compiles: a program is single-line definitions —
`name : expr`, or `name : p1 p2 … ? expr` — with Int
literals, names, `+ - * / %`, parentheses, and calls
folded by the callee's arity from a signature table
(a definition's arity is registered before its body
is parsed, so self-calls fold). No branches, no
string or char literals in compiled programs, no
unary minus. The emitted convention is deliberately
simpler than the TS compiler's: one function per
definition, exported under its source name, a bare
i64 in and out — no (value, present) pair, so
division and remainder by zero trap in the emitted
code where the TS stage answers `!_`; stage
comparisons are on answers, not bytes. The harness
(`test/selfhost.test.ts`) compiles compiler.sn once,
feeds each spec program (`selfhost/spec/prog1.sn` —
value defs, a function def and a call; `prog2.sn` —
parentheses, precedence, a one-mouth call;
`prog3.sn` — nested calls) through the `src` input,
instantiates what it emits, and checks every export
against the known answer and the TS compiler's own
compilation of the same program; a program with no
definitions emits the bare eight-byte module
header. See examples/demo-selfhost.ts. Stage 3 is
complete: the mini parser covers compiler.sn's own
source — pattern-seat headers, indented block
bodies with branch rows, gets and open and bounded
slices, comparisons, `&` and `|`, products,
negative literals — and the lexer's and parser's
state and streams are cons cells throughout, so
nothing is copied per character or per token. The
generator grew to the full emitted convention:
memory, sequence records, (value, present) pairs,
pattern prologues and inputs (the k-th input's
cell at address 8 + 8k, read at use time). The
bootstrap comparison has run: C1 (the TS compiler)
compiles compiler.sn; C2 — that compiler compiling
its own 65 KB source — is a valid 532,276-byte
module; C3, C2 compiling the same source, is
byte-for-byte identical to C2. The fixpoint holds,
and C2 also compiles the spec programs with the
expected answers (the harness checks both, in
`test/selfhost.test.ts`; see
examples/demo-selfhost3.ts). Three pieces carried
it there. The TS compiler computes a value
definition once and shares the answer (a memo cell
per definition, written on first use; a definition
standing on an input is shared the same way, while
the input's own name still reads its cell at every
reference — definitions standing on it keep their
first answers within an instance). A small,
scalar, acyclic shared definition is substituted
instead: a reference emits its body inline (the
line is an expanded size of 8 tree nodes — the
.st now carries each definition's own body size
in that same count (its size section, below), so
the measure the line stands on is the .st's own;
see examples/bench-substitution.ts
for the measurements the line stands on), while
its own wrapper and cell stand for its export
and for references in tail position. The
Sign-written generator emits `return_call` for a
call in tail position — a function body's root, a
bare row, or a branch row that is last or whose
value can never answer `!_` — backed by a
never-void analysis over the program being
compiled (a greatest fixpoint, mirroring the TS
compiler's); compiler.sn was written for this, its
walks anchored on literal-bearing packs. And the
emitted locals are sized by the body tree's actual
depth (block and projection work areas first, then
ten slots per expression depth used), so emitted
frames stay small enough for the deep walks to fit
the host stack. Two smaller shapings matter at
this scale: `len` probes large sequences at
literal positions (65536…1048576) and slices once
instead of walking slice by slice, which had made
reading the code section's length a quadratic copy;
and the inputs list is computed once at module
assembly and threaded into the per-definition
generator, where referring back to the parsed
program per definition re-ran the whole front end
per definition in the self-compiled stage.
How compiler.sn is written records several standing
boundaries of the two stages, worth keeping with
it. Lists of sequences are cons cells — `[item,
rest]` pairs chained, empty is Int 0 — because a
slice or get with exactly one item is that item in
the value stage, so a flat list of sequences would
collapse; flat Int streams (tokens, signatures,
emitted bytes) are safe as they are. A
sequence-valued component is extracted by a spread
name in a pattern seat and handled as that name;
get results are used as Ints or stored whole into
brackets, because a get on an open-element sequence
kinds as Int here, and a chained get on it reads
with scalar semantics. An element a nested pattern
matches must be a genuine sequence record at run
time: a one-element bracket is the element itself
in both stages, so a one-code accumulator and a
value definition's parameter vessel are built as
slice records (`(push [0] n) ' 1~`), whose length
reads 1 in both stages. In the emitted stage a
spread projection over a scalar answers the scalar
itself at position 0 (and the empty rest past it),
matching the TS stage, where a bracket around a
scalar is transparent and the scalar stands as its
own single element — this is what lets a
one-element byte fragment written as a bracket
reach a sequence seat whole. The `src` input is a
sequence of Int code points, not of chars: a char
flowing through a parameter seat is kinded Int by
this checker (its seat reading has no char kind),
which flips the char arithmetic readings downstream
— the memory layout is identical, only the stated
kind differs. And an empty program text cannot be
handed in at all: an empty sequence is `!_` in
Sign, so the input would be void and the lexer
would never start; a newline-only text stands for
the empty program in the harness. The spec programs
are `.sn` files driven by the TS harness; the
`.snt` contract form (as in `alpha/sign/lexer.snt`,
whose calls fix the types) can now be written with
the package `@` import below, though no harness
reads contracts yet.

The package forms below now live in the
Sign-written compiler too. A second input, `pkgs`,
hands it a bundle — one flat sequence of code
points, `[name length, name codes…, source
length, source codes…, …]` per package — and the
front end expands the token stream before parsing:
an import line spreads the marked definitions of
that package (with the private helpers their trees
reach), a pull `foo @ Foo@` is rewritten to the
hidden name the definition stands under, and a
hold `Foo@` becomes a synthetic definition whose
face the program can keep in an identifier. Local
definitions win over a spread, and the first
import wins between imports, as in the TS reader.
Two shapings of the small slice are worth
recording. A held package is the construct of its
face's values in field order — the mini parser's
structures have no named fields, so `lib ' 1`
reads the first marked value positionally, where
the TS stage reads a named structure. And a
definition whose value is a bare function name is
rewritten, on a second parse with a patched
signature, into a forwarder call: the small
generator has no direct path for a name standing
as a value inside a construct, where the TS stage
answers with its static function object.
The fixpoint still holds with all of this inside
(C2 is now 701,139 bytes; the harness's prog6
checks the three forms through both compilers).
Keeping it inside the emitted stage's i32 heap —
which never frees, so a self-compile lives or
dies by total allocation — took a discipline
worth keeping with the source: whole-program
walks accumulate by prepending and reverse once
(a snoc append rebuilds its spine per element),
the never-void fixpoint computes each step once,
signature lookups return index and arity from one
walk, byte fragments are joined pairwise rather
than folded through a growing accumulator, and
when the bundle is empty the expansion's
per-segment reference scan and local-name
collection are skipped outright, since nothing
can spread or be pulled. See
`examples/demo-package3.ts`.

The `.st` ledger is consumed by the Sign-written
compiler too. A third input, `stText`, hands it the
program's own `.st` as a flat sequence of code
points, and where the `.st` speaks, stage 1 builds
the signature from it — substituted into the
shape-derived signature in place, entry by entry,
so the signature stays parallel to the definitions
(the generator addresses functions by their
signature position). A `.st` line counts only when
its type is an arrow chain: a line whose type
stayed `?` is the mark of "not measured", and the
shape keeps its say there — the ledger never
demotes a function the measurement did not cover.
Where the `.st` gives a definition more mouths
than its shape — a point-free definition like
prog7's `f : g 1`, whose `.st` reads `f : Int ->
Int` — stage 1 rewrites the definition into a
forwarder over fresh seats, since the small
generator has no partial application. The fixpoint
holds with the ledger handed in as well: C2,
compiled with compiler.sn's own `.st in hand,
compiles compiler.sn with the same `.st` to
exactly its own bytes (748,240 of them; the
harness checks the `.st` fixpoint and prog7
through both stages). Fitting the `.st` path into
the same never-freeing heap took the same
discipline once more, at the two places a flat
walk hides a quadratic: name lookups — in the
lexer and in the `.st` reader alike — go through
a 64-bucket index keyed by the name's first code
point, the signature merge looks arities up in a
bucket index keyed by definition id, and `.st`
lines are accumulated by prepending and reversed
with a head-word walk (the record-headed reverse
cannot carry a chain of bare codes). See
`examples/demo-selfhost4.ts`.

## The i64 premise — memory64 and the FPU

The rebuild of 2026-12-03, on the user's rulings:
the patch-and-diet direction around the 2^32 heap
ceiling is dropped, and both emitters are rebuilt
on the i64 premise, cleanly, from the `.st`
consumption commit. Both the TypeScript compiler
and the mini compiler inside `compiler.sn` now
emit **memory64** modules: addresses are i64 end
to end (pointer locals, the heap and delay-stack
globals, `memory.copy`, data offsets), while the
present flag and table indices stay i32 — they are
not addresses. The self-compile's heap high water
(about 3.8 GiB) now runs with headroom instead of
wrapping into low memory, and no allocation diet
is load-bearing anymore.

In the same rebuild, **pure-number arithmetic
rides the maximum-precision FPU**: an infix
`+ - * / %` whose operands are both Int-kind is
computed in f64 (convert, compute, saturate back
to the Int word; `%` as `fa − trunc(fa/fb)·fb`),
and so are the `[+]` / `[*]` folds and unary
minus. What stays on the integer unit is what
carries a representation inside: addresses keep
their checked word arithmetic, chars keep integer
arithmetic with code-point range validation, and
bit operations stay bit operations. Comparisons
stay exact integer comparisons — they are not
arithmetic. The type decides which unit an
operation rides; in the mini compiler the slice
itself is the guarantee (its infix operators are
only ever over Int operands). Two honest
consequences of the FPU ruling: integers are exact
only to 2^53 (2^53 + 1 rounds to 2^53), and
overflow saturates instead of wrapping — the
2026-12-01 wrap ruling is superseded for pure
numbers, and stays in force nowhere, since address
arithmetic was always checked rather than
wrapping. Unit-bearing representations (a
nanosecond timestamp, say) are a library's
business, not the kernel's. The bootstrap fixpoint
holds in the new world: C2 (718,907 bytes, itself
a memory64 module) compiles `compiler.sn` to
exactly its own bytes. See
`examples/demo-selfhost5.ts`.

## The self-host, modularized

The monolith `compiler.sn` is split into modules
under `selfhost/`, with the entry file `main.sn`
(the entry point is the file, not a function):
`tools` (41 definitions), `lexer` (34), `parser`
(116), `front` (194) and `codegen` (245), plus the
driver glue in `main.sn` itself (11) — 641
definitions in total. Each module declares its
dependencies with its own `@~` lines; the import
graph is acyclic (tools ← lexer, parser ← front,
codegen). Two definitions that nothing referenced
— `fdiv` and `skipNl` — were dropped rather than
carried: fewer definitions is better code. No
`cons` definition exists, here or anywhere: `,`
is cons. The split uses only the package machinery
that was already there (the heavy spread through
sub-parses); no second expansion path was added.

Through the TypeScript compiler the modular
compiler is complete: it compiles itself from
`main.sn` plus the bundle with nothing skipped,
and the resulting C2 (739,108 bytes) compiles the
spec programs correctly.

The mini code generator now memoizes value
definitions, at parity with the TypeScript emitter
— and with the definition semantics itself: a
definition is a snapshot at its definition point,
and a name must stay substitutable by its content,
so computing the snapshot once and sharing it
preserves the meaning; re-evaluating at every
reference was the deviation. Each arity-0
definition is emitted as a wrapper at its own
index plus a raw twin after all the definitions
(the helpers move behind the twins); the wrapper
answers from a 16-byte cell — [value, present,
done], laid out after the input cells — once the
twin has filled it. The mini runtime never frees,
so a stored snapshot simply stands and no
dirty/depth machinery is needed. Functions are not
inlined; only value definitions are shared (19 of
them in the compiler itself). With this, `pkgTab`
is decoded once per instance instead of once per
reference, and C2's stage 1 over its own modular
source and bundle completes at a heap high-water
of about 3.98 GiB — the hundred-gigabyte
re-evaluation wall is gone. What keeps the
C2 == C3 byte comparison from running *in this
sandbox* is only room: the full `bytes()`
self-compile holds stage 1's ~3.98 GiB and the
code generator's ~2 GiB in the same never-freeing
heap, over this machine's 6 GiB of shared memory
(it traps cleanly at 4 and 5 GiB memory bounds and
is host-killed at 8 GiB). The two fixpoint tests
in `test/selfhost.test.ts` stay skipped with that
reason stated, to be unskipped on a host with
more room. See `examples/demo-selfhost6.ts` and
`examples/demo-selfhost7.ts`.

The mini code generator now substitutes too, at
parity with the TypeScript emitter's Optimization 1
(above). `front.sn` reads two more things out of
the .st — whether a definition's type is exactly
`Int` or `Char`, and its own body size from the
size section — and carries them on the signature
entries; with no .st handed in there are no sizes
and nothing substitutes. The generator computes
the same expanded sizes the TS consumer computes
(a definition's own size, plus per reference to
another live definition that definition's expanded
size minus one), under the same bounds: a candidate
that reaches itself through other candidates never
goes live, rounds remove a definition whose
expanded size passes 8 or whose expansion touches
an input, and a reference is inlined only where it
is not in tail position and neither the name nor
any name in its expansion is bound in the
referencing definition (the capture rule — the
mini counterpart of the TS pinned case, where a
reference under a same-named parameter reads
through the cell). Substitution is a body rewrite
ahead of generation, so a substituted definition's
own wrapper and cell stand exactly as in the
memoization paragraph above. Measured on a chained
probe (`a: 3`, `b: a + 1`, `c: b * 2`, `r: c + c +
c`, a function body using `c`, and an
over-threshold definition), every answer is
unchanged and the emitted bytes grow — 2,845 to
3,275 on that probe — because in the mini
convention an inlined body costs more bytes than
the wrapper call it replaces; the bundle's own
stage 1 is unchanged at 828,389 bytes with the
bundle's .st handed in, since every scalar
candidate in the bundle either stands on an input
or passes the size line on its own. The parity
here is semantic, and the TS stage's win is time
(see `examples/bench-substitution.ts`), not size.
One supporting change: two whole-program walks in
the generator (`allIds` and the never-void step)
now move in 256-definition chunks, in the same
idiom as `revJoin`, so their stack depth no longer
grows with the definition count — with that, the
bundle at 682 definitions still builds C2 at the
default V8 stack, where the unchunked walks
overflowed it.

The mini code generator now folds constants too
(Optimization 2). After the substitution rewrite,
a second body rewrite evaluates a subtree whose
leaves are all literals — a number (tag 1), a `0u`
char (tag 21), a `0r` / `0b` word (tag 20) — and
whose operators are the arithmetic family
(`+ - * / %`) or a comparison (tag 7), and replaces
it with the one literal leaf `[1, n]`. The folded
leaf is always a number leaf, never a char or word
leaf: tags 3 and 7 are scalar-class in the
generator's construct classification just as tag 1
is, while tags 20 and 21 fall to the runtime
sequence check, so folding to a char or word leaf
could change a construct's behavior when the value
happens to look like a heap address. The fold's
arithmetic is the stage's own: both emitters run
pure-number arithmetic through the f64 unit with a
saturating truncation back, so the compiler's own
Int arithmetic reproduces the runtime's answers
exactly (words included — the mini stage's word
arithmetic is its number treatment, no wrap). The
fold's refusals split in two: refusals for
*uncertainty* — an arithmetic result that could
leave the value stage's Int range (the fold bounds
its operands: below 2^62 in absolute value, 2^31
for a product) — keep their trees, while a subtree
the value stage would certainly answer `!_` for
now folds to the backend void constant described
below — a zero divisor for `/` or `%`, a
one-char-side `+` or `-` whose result leaves the
valid char-code range, and a comparison both of
whose operands are present and whose answer is
`!_` (a present comparison with an answer folds to
its left value). A word leaf folds only while its
high half is below 2^21, where the word is a
positive number below 2^53, exact in f64 and read
the same signed as unsigned; larger words (every
negative word among them) keep their tree and the
runtime assembles the i64 word exactly. Out of scope: addresses and any `#` / `@`
involvement, strings, sequences and structures
(their identity is observable), ranges (a range's
children fold; the range itself never does), gets,
the `&` / `|` combinators (their operands fold;
the combinator stands), names and calls (names are
the substitution rewrite's business), and `^` —
which has no tag-3 form in the mini tree at all.
Measured: a five-definition arithmetic probe
compiles to 1,670 bytes against 2,213 unfolded;
a name- or get-bearing body with no closed subtree
compiles byte-identically to the unfolded compile;
and the differential corpus in
`test/selfhost.test.ts` (the same compiler with
folding disabled, through the `bytesNF` export)
shows every answer unchanged. The bundle's own
stage 1 is byte-identical with the fold on and off
(896,608 bytes either way): the compiler's bodies
contain no closed scalar subtrees of the in-scope
shapes — their constant arithmetic is all
name-bearing, and their constant tables are
sequence literals whose items are leaves, not
operator trees — so on the bundle the fold is a
no-op, and the stage-1 growth over the previous
piece is the fold machinery's own code.

The fold now folds to void as well. The ruling
behind it: the front of the language — the surface
syntax and the tree language — treats an explicit
void as bad code, so the tree language has no void
leaf and the parser never produces one; but the
backend works in (value, present) pairs everywhere,
so a void constant (present = 0) is a legitimate
backend representation. The fold — which runs
inside the generator, after parsing — therefore
marks a certainly-void subtree with a backend-only
tree tag, 22, as the two-slot record `[22, 0]`. Two
slots because a one-item construct collapses into
its item in the compiled stage's construct building
(the same family as the bare-`[0]` lesson). Only
the fold produces the marker; `front.sn` and
`type.sn` never see it. Generation funnels through
`genExpr2`, which has an explicit row for tag 22
emitting the constant pair (value arbitrary,
present 0) — the same pair its default row already
emitted for void answers — and every position a
folded tree can reach (body root, branch-row values
and conditions, call arguments, construct items,
get targets and keys, operands) reaches generation
through that funnel or through presence checks over
its pairs, so a marker behaves exactly like a
runtime-computed void: a call argument stores
present 0 and the call answers `!_`, a branch
condition with present 0 never takes its row, a
construct item drops the way any void item drops,
and a definition body that folds entirely to the
marker answers `!_` through the memo wrapper and
the function-body path alike. Where consumers
classify trees, the marker classifies as a leaf:
the locals-sizing walk treats it as a leaf (its
default), and the never-void analysis — which reads
the raw, unfolded definitions — never meets it, so
a marker in tail position is generated as an
ordinary (non-tail) pair, never a `return_call`.
The fold's own walkers treat the marker as a folded
leaf whose answer is void. Propagation adds no new
void determinations — it is exactly the set the
fold already identified as void in order to refuse:
arithmetic parents absorb a void child, comparisons
absorb a void child except `!=` / `!==`, which
follow the surviving-side law (a void side against
a present constant folds to that constant; both
void folds to void; when the surviving side is not
itself a folded constant the node stands, and the
runtime's comparison closing applies the same law
over the pairs). A bracket around a scalar subtree
is generation-transparent, so the fold passes a
bracketed child's folded value through — `10 /
(5 - 5)` now folds fully — while the rebuilt tree
keeps the bracket. The `&` / `|` combinators
themselves still stand; their operands may fold to
the marker. This supersedes the previous piece's
pins that certainly-void cases stay byte-identical
to the unfolded compile (for example out-of-range
char arithmetic, which the value stage answers
`!_` for): those tests now state answer-equality
across fold-on, fold-off (`bytesNF`) and the
expectations, plus a byte difference where a void
fold happens. Measured: each single-definition
void program (`1 / 0`, `3 < 2`, `10 / (5 - 5)`,
`(1 / 0) + 3`, the `!=` forms) compiles to the same
794-byte marker module, against 843–933 bytes
unfolded; the bundle's own stage 1 is again
identical with the fold on and off — 903,863 bytes
either way, the growth over 896,608 being the
void-fold machinery's own code — and the bundle is
now 747 definitions (743 before; the piece adds
`foldCmpLVoid`, `foldCmpRVoid`, `foldCmpSurv` and
`foldBracketGo` to `codegen.sn`).

One caution this piece surfaced, recorded here
because it is not the fold's doing: the stage-1
front end (`front.sn`'s expansion machinery) has a
pre-existing, cumulative fragility that the bundle
sits just below. A compiler built entirely from the
previous piece's sources also collapses (stage 1
answers 0–2 definitions instead of the full bundle)
when fed certain slightly-larger bundle texts, and
the trigger is hypersensitive — comment text alone
in `codegen.sn`, in either direction by a few
characters, flips a build between healthy and
collapsed, and no single addition is toxic in
isolation. The exact counter was not identified.
Two consequences for this piece: `codegen.sn`'s
fold comments still carry the previous piece's
"never fold to void" wording in three places, and
the long `genCmp` comment was dropped, because any
comment edit near the current text size re-trips
the collapse; the wording in this README entry is
the current documentation, and the stale comments
are a known debt. The fragility itself — stage 1
processing of a ~46K-token bundle — is a separate
issue from the fold, and worth its own piece.

**Resolved — the "fragility" was the test harness,
not `front.sn`.** A later investigation found the
exact counter: the harnesses in
`test/selfhost.test.ts` wrote the `pkgs` record at
a fixed address 1,000,000 bytes below the `src`
record, growing upward, so an encoded bundle longer
than **124,999 ints** overwrote the src record's
length word (and then its first characters) with
the bundle's own tail ints. Stage 1 then lexed a
corrupted main source and answered 0–2 definitions.
The current bundle encodes to 124,994 ints — five
ints of headroom — which is why a few characters of
growth in either direction flipped the outcome, why
no single addition was toxic, and why parsing the
(pristine) text alone was always fine. The compiler
and `front.sn` were never at fault. Both harness
sites now lay the input records out from their own
sizes (src at the top, the bundle record ending a
slack below it, the .st record below that), and a
regression test feeds a bundle padded ~6,000 chars
past the old capacity and pins byte-identical
stage-1 output. The stale fold comments in
`codegen.sn` are no longer load-bearing and can be
repaired whenever convenient (not done in that
piece). The same fixed-offset pattern still sits in
`examples/demo-selfhost6.ts` and
`examples/demo-selfhost7.ts`, outside the suite.

The mini stage's optimizations are timed now too
(`examples/bench-mini.ts`, measured 2026-12-05 in
this sandbox — medians of seven runs on fresh
instances, the bench-substitution method; the
sandbox CPU is shared, so small differences are
noise and are read as such). The bench runs the
bench-substitution program family through the
Sign-written compiler on both axes — substitution
off/on (no .st vs the program's .st handed in) and
folding off/on (`bytesNF` vs `bytes`) — with every
answer checked against the TS stage's before it is
timed. Headlines: **substitution pays on the mini
convention as it does on the TS stage.** A1 goes
from ~35 ms to ~29 ms (300,000 turns, 8 references
per turn), A2 and A3 by similar margins, and the
substituted A1 lands on the literal control C's
~29 ms — a substituted small definition costs what
the literal costs, the same endpoint the TS bench
showed (TS: A1 22.0 ≈ C 22.1). A4, over the size
threshold, is correctly untouched (~35 ms on every
combination). **Folding's win on this family is
bytes, not time**: the folded bodies compute once
either way and the loops' per-turn work is name
references, so per-turn times are unchanged within
noise, while modules shrink — B's 119-node body
folds to one literal (5,890 → 1,629 bytes), A4's
2,344 → 2,191, A2-with-substitution 2,436 → 2,042
(the inlined `6 * 7` copies fold away — A2 is the
fold's signal row, not a confound). The void fold
reads the same: the void row's module shrinks
(1,637 → 1,558 bytes) and its time moves by at
most ~1 ms, within noise. **The mini-vs-TS gap on
identical programs** is ~1.3× on the A/C loops
(TS ~22 ms, mini ~29 ms at its best configuration),
~2× on the void row (5.8 vs ~12 ms), and ~3.3× on
B (3.0 vs ~10 ms), where per-turn work is thinnest
and the mini convention's per-turn cost — a call
through the wrapper plus the allocation the
never-freeing runtime performs each turn (a
300,000-turn run touches ~16 MiB, which is why the
bench grows each timed instance's memory by
64 MiB) — is most of what remains. As an external
reference, the same programs in C: this sandbox
has no C-to-WASM toolchain (gcc 13.3, no wasm
target), so C was timed natively and is an
order-of-magnitude reference on a different
runtime only — gcc -O2 closed-forms the affine
loops outright (median 0.00 ms; the loop becomes a
multiplication), and with an empty-asm
optimization barrier keeping the loop intact it
strength-reduces each turn to a single add, 0.16
ms for every program — one to two orders below
the WASM numbers, on work no WASM stage here
performs. One discovery the void row made on its
way in: mini's runtime arithmetic absorbs a void
operand (`(1 / 0) + 3` answers `!_`), where the
value stage — and the TS compiled stage with it —
answers the surviving side (3). That is a
pre-existing divergence of the mini stage's pair
arithmetic (its fold corpus pins the mini side);
the bench's void row is therefore built from
comparisons and `|` only, where the stages agree.

The same family is timed on the RISC-V stage now
(`examples/bench-riscv.ts`, measured 2026-12-05 in
this sandbox, QEMU 8.2.2's `virt` machine, the
test harness's own conventions — the emitted ELF
boots bare-metal, answers on the UART, and ends
through the test finisher). This stage has no
tail calls, so the loop is ordinary recursion and
its depth is the turn count — and the stack is
the binding limit: it grows down from 0x80200000
into the ~1 MiB arena it shares with the heap at
~72 bytes a frame, and measured, 14,500 turns of
nesting completes with the right answer while
15,000 never finishes (the stack reaches the
cells and the machine does not come back). Each
bench program therefore runs the loop as 30
separate value definitions of 10,000 turns — the
same 300,000 turns of work per boot, at a depth
safely below the cliff. The timing is the QEMU
process's wall clock, median of seven runs after
a warm run, one process at a time, minus a
0-turn control that pays the same boot, entry
and UART printing (~35–42 ms); every program's
printed lines were verified against the known
answers before timing, and none was excluded.
Net per 300,000 turns: **A1 230 ms, A2 181 ms,
A4 178 ms, A3 97 ms, B 50 ms, C 51 ms, V 41 ms**
(767 down to 137 ns a turn). One measurement
property qualifies every one of those figures:
under TCG the same binary is reproducible (two
full bench runs agreed within a few percent per
program), but a different binary doing identical
work lands up to ~2× away — adding an unrelated
dummy definition to A1 halved its gross time
(269 → 127 ms), and splitting A1's turns
60 × 5,000 instead of 30 × 10,000 measured
162 ms against 269 ms. Differences inside that
band are translated-code layout, not program
structure; in particular the WASM stages'
endpoint — a substituted or shared reference
costing what the literal costs — does not
reproduce measurably here, because reshaping a
binary moves either side by as much as the
A1-to-C gap in the table. What limits this
stage, in order: the recursion depth cap above
(the GiB-scale memory map is still unported, so
the arena is ~1 MiB), the per-reference call
through `def:<name>` with its memo done test,
and TCG itself — the family's 137–767 ns a turn
against the WASM stages' ~73–97 ns a turn under
a JIT is a cross-runtime indication only.

The C side of this comparison is built now.
`clang` and `lld` were installed for it (Ubuntu
clang 18.1.3, LLD 18.1.3 — the sandbox had had
no RISC-V-capable C compiler on either route,
only the `libllvm20` runtime library), and the
same programs were written in C
(`~/workspace/probes/bench-riscv/c/bench-c-riscv.c`)
and built freestanding for riscv64 (`--target=
riscv64 -O2`, a minimal startup and linker
script mirroring this stage's ELF shape: entry
at 0x80000000, the stack at 0x80200000, answers
on the UART, the run ended through the test
finisher). The driver
(`~/workspace/probes/bench-riscv/c-bench.mjs`)
times them under the identical method — same
QEMU invocation, one process at a time, median
of seven after a warm run, minus a 0-turn
control built the same C way — and every
program's printed lines were verified against
the Sign side's before timing; `bench-riscv.ts`
prints the C column from the driver's recorded
results. The C loop is a real loop, not
recursion, so one boot runs the full 300,000
turns (as 30 repetitions of 10,000, printing the
same lines the Sign side prints). Two findings
shape the C numbers. The unbarriered -O2 build
is constant-folded at compile time outright —
the disassembly shows `main` storing the
answer's digit bytes and looping only over
printing them — so its times (~30 ms gross) are
boot and print cost only and are not tabulated
as loop performance. And the barrier build, the
primary row (an empty asm barrier on the
accumulator keeps the loop; clang
strength-reduces each turn to a single add, the
same reduction gcc made on the x86 side), runs
300,000 turns inside the QEMU process's boot
noise: gross medians ~30–38 ms against controls
of ~31–39 ms, direct nets scattered around
zero. Its quotable rate therefore comes from a
scaled run — 30,000,000 turns in one boot,
answers verified the same way, the same control
subtracted — and is uniform across the family,
as a single-add loop should be: **A1 0.88,
A2 0.86, A3 0.70, A4 1.02, B 0.92, C 0.76,
V 0.85 ns a turn** (0.21–0.31 ms per 300,000
turns). Head to head, net per 300,000 turns:

| program | Sign RISC-V | C (barrier, scaled rate) |
|---|---|---|
| A1 | 230.2 ms (767 ns/turn) | 0.26 ms (0.88 ns/turn) |
| A2 | 181.3 ms (604 ns/turn) | 0.26 ms (0.86 ns/turn) |
| A3 | 97.1 ms (324 ns/turn) | 0.21 ms (0.70 ns/turn) |
| A4 | 178.1 ms (594 ns/turn) | 0.31 ms (1.02 ns/turn) |
| B | 50.4 ms (168 ns/turn) | 0.28 ms (0.92 ns/turn) |
| C | 50.7 ms (169 ns/turn) | 0.23 ms (0.76 ns/turn) |
| V | 41.1 ms (137 ns/turn) | 0.25 ms (0.85 ns/turn) |

The ~2× TCG layout band applies to this
comparison as it does within the Sign column —
and does not touch it: the gap is roughly
160–870× per program, two to three orders of
magnitude, on the same emulator. What it buys
on the C side is the turn reduced to one add in
a register; what the Sign side pays is the
stage's whole per-turn machinery — a recursive
call a turn (this stage has no tail calls), a
per-reference call through `def:<name>` with
its memo done test, and the (value, present)
pair every value travels as. This stage is also
the unoptimized one — no substitution, no
folding — so the table reads as the distance
the RISC-V stage has to close, measured, not
as a property of the language.

## The type derivation, self-hosted (`selfhost/type.sn`)

The .st is also generated in Sign now. `type.sn`
is a standalone module (not yet wired into
`main.sn`): it spreads `tools`, `lexer` and
`parser` with `@~`, takes a program through the
same `src` input as the compiler (a sequence of
Int code points), and answers the program's .st
text as its exported value definition `st` —
definition lines, the inputs section, and the
size section, in exactly `deriveTypes`' format.

Piece T1 covers the derivation's **solve layer**:
the fixed point over typeOf (Int leaves, names,
arithmetic and comparisons, the range family,
gets into vessels, constructs and products,
calls against known arrows, block bodies joined
over their rows), with the pins a body shows (a
parameter used as a range-family operand is
pinned Int; an argument passed to a known arrow
takes that seat's type when it is concrete;
conflicting pins cancel), the inputs a file uses
without defining (all A here — TS also pins an
input Int when it stands as a range operand;
type.sn's pins cover seats only), and each
definition's own body size.
Plain name seats are derived; a bracket or spread
seat is carried as a vessel of A seats with its
names bound to A (the arity is right; the inner
shapes are a later piece), and defaulted seats
are outside the slice.

The **measurement layer is a later piece**: the
TS derivation also evaluates the applications a
program shows and pins seats and returns by the
measured births (`inc : x ? x + 1` beside
`r : inc 5` gives `Int -> Int` there, `A -> A`
here). That layer needs an evaluator in Sign.
The TypeScript implementation stays the semantic
oracle throughout: type changes are settled in
`src/types.ts`, and type.sn's output is proven
against it (`test/typehost.test.ts`,
`examples/demo-typehost.ts`) — a self-host alone
could only check its output against itself.

Slice divergences are pinned in the tests, not
smoothed over. The mini parser has no product
tier outside brackets, so that tail never reaches
a mini tree: it reads as a phantom definition (an
operator code for a name, a placeholder body) and
is filtered out, and what remains is typed as it
stands. Ranges: a range is one bracketed term in
Sign — the infix `~` family is written inside
brackets, and the bare form is not valid Sign, so
type.sn's filtered output for a bare range is
pinned simply as its behavior on ill-formed
input. The bracketed forms now parse: the
parser's group reading folds a bracketed range
into a `[19 op, left, right]` tree (operator
codes 126 / 12643 / 12645 / 12642 / 12647 /
12694 for `~ ~+ ~- ~* ~/ ~^`, chains nesting to
the left, operands read as whole rows), type.sn
derives Range with the seat pin, the sizes count
bracket + one node per infix + leaves, and all
of it matches the oracle byte for byte; a single
get on a range derives Int. Still open on the
type side: an input name used as a range operand
is not pinned (above), and slice gets on a range
— TS answers a bounded slice with the open
vessel `[Int ~Int]` and an open slice by
enumerating the terms — have no counterpart in
type.sn's type language yet. The bounded slice
key `' [lo ~ hi]` keeps its own tree
`[18, target, lo, hi]` and matches the oracle,
size included. Range values stay outside the
compiled slice: the mini codegen's expression
fallthrough answers `!_` for the tag-19 tree, so
a range-bodied def is exported and answers `!_`,
and dependents cascade (pinned in
`test/selfhost.test.ts`). And the module reads its facts the way
the compiled stage keeps them: a pats entry
arrives wrapped in a one-element sequence (the
parser binds it bare), and records are opened
with patterns rather than get-chains, whose
results the compiled stage re-wraps.

The literal family stands in the mini stage too.
The lexer reads `0u…` as a char token (kind 7) —
the mini stage's first char literal — and `0r…` /
`0b…` as a word token (kind 8) carrying the value
as two 32-bit halves, which accumulate exactly
under both the value stage's bigints and the
compiled stages' FPU arithmetic (every
intermediate stays under 2^37), wrap at 2^64, and
reassemble into the full word in the codegen
(lo, then hi shifted up 32 and or-ed in). The
parser's trees are `[21 code]` and `[20 lo, hi]`;
a leading `-` negates a char literal into an Int
leaf and a word literal inside the ring. type.sn's
type language gained Char and UInt beside Int,
and a range carries its element kind, so a char
range's single get derives Char and a range seat
beside a char-speaking side is not pinned Int —
the corpus in `test/typehost.test.ts` holds all
of it byte-for-byte against the oracle. The mini
stage's pins, recorded in the tests: malformed
forms fall back to the number-0 + name reading
(the lexer's standing leniency, the same as
`0x10`); there is no code-point range check in
the mini lexer (a `0u` code is carried as a word);
and mini arithmetic over these literals follows
the stage's one number path — the FPU path, with
the signed compares it already emits — so the
ring's wrap and the char range check are TS-stage
behaviors the mini stage does not reproduce. A
`UInt` line in a .st gets no scalar flag in
front.sn (the substitution candidates mirror the
TS rule: Int and Char), so a UInt definition is
shared through its memo cell, not substituted.

## The LLVM emitter, self-hosted (`selfhost/llvm.sn`)

The LLVM IR emitter is also written in Sign and, since
2026-12-14, wired into the compiler itself: `main.sn`
spreads it as the sixth module (`llvm@~`, beside
tools/lexer/parser/front/codegen), and its `#ir` face is
an export of the fixpoint compiler next to `bytes`. The
driver reaches it as `sign --llvm input.sn [-o out.ll]`
(direct mode; `--split`/`--cut` phase files carry stage1
for bytes generation, not `ir` — a named limit). The same
file still runs standalone in type.sn's shape, which is
how `test/llvmhost.test.ts` drives it.

The slice carries presence pairs `{ i64, i1 }` for value
and function definitions whose seats are plain names or
bracket seats (`[x ~xs]`, `[x y]`): literals, `!_`, seat
and value names, `+ - * / %` (a void side survives on the
other; division by zero and `INT_MIN / -1` are void),
comparisons and chains, `&`, `|` rescue, branch blocks,
vessel construction with scalar items, positional get
and open slice, and calls to known definitions (a call
fires only when every argument is present). A vessel is
a malloc'd record carried as an i64 pointer; the empty
vessel is void. Scalar/vessel kinds are tracked
statically, and a definition outside the slice — or
calling outside it — is named in an IR comment
(`; <name> sign.<id>: outside the slice`), never silently
dropped or guessed at.

Presence erasure follows the TS emitter's kp direction:
a definition proven always-present (literal, closed
`+ - *` over kp operands, `/ %` by a nonzero literal,
kp value name, kp call with kp arguments, `&` both kp,
`|` either kp, a branch block whose row scan reaches a
deciding present row; plain seats and a scalar result
only) joins a least fixpoint and gets a bare twin
`@sign.<id>.bare` taking and returning bare i64 beside
its pair definition. Kp call sites and kp value getters
call the twin directly, erasing the presence branch,
extract, and phi there. Comparisons, vessels, bracket
seats, surviving-side arithmetic, division by a
non-literal, and recursion (no countdown proof in this
slice) stay pair-only — named limits of the proof, not
silent approximations. The twin's body reuses the pair
body with seat presence `true`, so presence computation
remains inside the twin; erasure is at the twin ABI and
the proven call sites, and clang folds the rest.

## Packages — the egg (prefix `#`, postfix `@`)

The seed of the package system, in the reader, so
every stage above inherits it. Two marks, told apart
from their infix/prefix namesakes by position alone:
the prefix `#` of a definition (the output `#` is
infix), and the postfix `@` on a name or a string
(the force `@` is prefix).

- **Prefix `#` — the export mark.** A definition
  whose name carries a leading run of `#` is marked
  as its file's face: `#` is level 1
  (export_internal), `##` level 2 (export_external),
  `###` level 3 (export_pin), following the operator
  table's own names. The mark is stripped for the
  name's identity — `#k` and `k` are one name, and a
  use site writes the bare name. The entry and its
  define row carry the level as `exportLevel`;
  unmarked definitions are private to their file.
- **Postfix `@~` — the import, spread.** A line
  naming a package with postfix `@~` — `` `lib.sn`@~
  `` or, by identifier, `Foo@~` — reads the package
  (@) and spreads its bindings here (~), at read
  time. What crosses is the file's face: its marked definitions,
  in its own order, plus the private definitions
  their trees refer to, transitively — a helper an
  exported definition cannot stand without rides
  along, still unmarked; a private name nothing
  exported needs stays home. The importing file's
  own definitions always win over a spread of the
  same name, and the first import to bring a name
  wins among imports. The name is written as it is,
  never a path (paths wait for a Sign OS): the host
  hands sources in by name through the `imports`
  option of `readProgram` / `evaluateProgram` /
  `compileProgram` — a map from package name to
  source text, standing for "the same folder or
  below". An import the host does not hand in is
  recorded in the result's `imports` as unresolved
  and spreads nothing. Nested imports resolve
  through the same map, and a spread definition can
  itself be re-exported by a file that imports it.
- **For now, the spread is the only permitted use.**
  The pull and the hold described in the next bullet
  are stopped at the reader: a package reference is
  recorded in the result's `imports` as unresolved,
  with a note saying why, nothing is brought in and
  no structure is built — a definition standing on
  one is skipped by the compilers and stands
  outside the value stage's reading (its not-yet
  mark, as an unresolved reference did). The
  reason is the spread's
  own: what a spread brings in can still be
  discarded when nothing stands on it, while a held
  package's whole marked face would have to be
  materialized. The next bullet is kept as the
  record of the form, for when the restriction is
  lifted.
- **Postfix `@` — the package as one value.** The
  other way to use a package: a name with postfix
  `@` — `Foo@`, an identifier for a same-folder file
  or a library the package manager provides (a
  string names a file the same way) — reads as the
  package itself, a structure whose fields are its
  marked definitions. Hold the whole in an
  identifier (`lib: Foo@`, then `lib ' answer`), or
  pull one function out of it (`foo: foo @ Foo@` —
  the infix `@` is the get read backwards, key first).
  A get written straight against a package reference
  resolves at read time to the definition it names.
  Held this way, every definition of the package
  stands under a hidden name (`$pkg$Foo$…`), its
  references renamed to match (a name a lambda binds
  on the way in is the parameter's own and is left):
  nothing leaks into the file's namespace, and a
  private name is not a field, so it cannot be
  pulled either. Two boundaries of the egg: a
  package reference is resolved where the reader
  finishes a top-level row (a reference buried in a
  block body is rewritten with its row, but a call
  folded before that keeps the reader's fold), and
  in the compiled module the hidden names still
  appear in the export list — hidden from the Sign
  namespace, not yet from the module's face.

Deliberately not here yet: marks on structure
fields and a contract (`.snt`) harness.
Demos: `examples/demo-package.ts`,
`examples/demo-package2.ts`.

## The QEMU stage (`src/riscv.ts`)

The WASM stage's sibling: Sign compiled to real
machine code — RISC-V 64, encoded directly with no
assembler dependency — wrapped in a bare-metal ELF
for QEMU's `virt` machine. RAM starts at
0x80000000, the UART is at 0x10000000, and writing
0x5555 to the test finisher at 0x100000 ends the
run. The whole slice, in the WASM stage's order:
every compiled function returns a (value, present)
pair in a0/a1 — the present flag is how `!_` is
placed — so comparisons, the logic operators and
division by zero carry the value stage's readings,
and recursion really stops. Plain lambdas take one
argument per mouth in a0-a7 (eight at most),
parameters spilled to an s0-addressed frame.
Closures are delay records (function index, arity,
captured count, addressed flag, captured values):
`$` lifts with all the arguments already given,
`@` forces with the coproduct added behind, and a
function input's record is dispatched by a compare
chain over the indices. Compositions and anonymous
lambdas are unnamed functions. Where the records
live matches the WASM stage: synthetic functions
are interned by syntax tree, a bare function value
is the function's static object at the heap's
bottom (written once by the entry code, never
overwritten), a delay with captured values is
pushed on a delay stack growing down from the
dynamic-force scratch, and an evaluation's result
is snapshotted into the heap at the definition
boundary — the deep copy a definition takes of its
object — before the segment is reclaimed. A result
whose shape the snapshot cannot traverse leaves
its segment standing. Block bodies, sequence records
(a length slot, then the elements; a computed `!_`
element drops), literal-key gets, folds, the R35
spread and vessel pattern seats follow; structure
records keep each field's (value, flag) pair, and
parameter-block defaults are filled in the
prologue from (value, flag) argument pairs (R107;
four mouths at most, two registers per pair).
Mixed headers (names and bracket seats in one
row) read and evaluate, but their bracket seats
wait here for the per-seat prologue port; a
parameter block's bracket rows wait with them.
Literal addresses are unsigned words with a born
width, their arithmetic is the value stage's
place arithmetic, and a get reads the machine's
own memory. A `#` write is a single write: it
hands one word to the store proc, which stores it
at the place's width, and answers the destination
address; the UART is a place like any other, so a
program can write text itself — by looping, with
recursion or map, one `#` per byte. `#` never
loops over a row itself.
Overflow wraps, as ruled for the compiled stage.
The `0r…` / `0b…` UInt literals stand here as on
the WASM stage (wrap natively, `divu` / `remu`,
unsigned comparisons); a `0u…` char literal is
outside this slice, refused with the same reason
as `\a` — this stage has never carried char or
string literals — and bit operations over plain
numbers (Int or UInt) stay outside it too, as
they were.
Inputs (the RISC-V stage's first step toward
compiling the self-hosted compiler): the entry
now takes the same header the WASM stage takes,
and a header-declared input the file does not
define becomes a cell in the cells area — the
k-th input's cell sits at 0x80100018 + 8k, a
number input's cell holds the value itself, a
sequence input's cell holds its record's address
in a host-filled input data area at 0x81000000
(the word at its base stays zero, the canonical
empty record, so an input the host did not place
reads as 0 / the empty sequence, as on the WASM
stage). Header-stated signatures for defined
names and packages are read here now, in the
WASM stage's own shapes, and shared-value
memoization stands beside them: a value
definition is computed once into its cell —
with the one dirty word the delay stack's
rewinding needs here, since a value first
computed inside a call may point into a
segment its caller's boundary is about to
reclaim (a `#`-writing definition is never
shared, and the taint spreads to everything
standing on it). Demos:
`examples/demo-riscv-inputs.ts`,
`examples/demo-riscv-memo.ts`.
Run it with:

```sh
qemu-system-riscv64 -M virt -bios none -kernel prog.elf -display none -monitor none -serial stdio
```

## The `.st` test file (`src/sttest.ts`)

The `.st` is a test file a person writes, beside the `.sn`
of the same name in the same folder (2026-12-24 ruling, made
explicit: there is no `*.st`-only specification). It is
evaluated by the same evaluator as the `.sn`, and at the same
time it is a proxy that collects type information from the
propositions it runs. The machine-generated type header form
is abolished: drivers never auto-read a sibling `.st` as a
header, and asserted pins ride the pin library / `option.ms`
instead. Each line is a proposition stated with a
comparison against a literal (`fib 10 == 55`, or with `=` where
propositions stand side by side across two spaces), run on the
TypeScript interpreter (`runStTest`). Writing the test is what
strengthens the type reading: the literal births pin the seats the
derivation left open (`fib: A -> A` observed as `Int -> Int`), the
observed types are trusted into the AOT stage through `aotHeader`
(only covered, branch-closed, unconflicted seats are asserted; an
open proposition asserts nothing), and coverage names what the tests
did not reach — an unrun branch stays an open proposition in the
ledger, never a silent pass. Covering every definition and branch
states the propositions to implement, in the Curry–Howard reading;
the proof ledger itself lives on the Lambek side. The order of work
is: the TypeScript interpreter first, then the wire from extracted
types into the AOT compiler, then self-hosting the interpreter
(whose memory model is Lisp's — cons is already there).

## Run

```sh
npm install
npm run typecheck   # tsc --noEmit, includes the compile-time tests
npm test            # builds, then runs the runtime tests with node --test
```

## Deliberately not in this core (v0.1)

- No parser, no evaluator, no operator table.
- No persistence; the arrow log is in memory.
