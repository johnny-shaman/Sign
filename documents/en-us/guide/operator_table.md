# Sign Language Operator Table (Ordered by Precedence)

> [!NOTE]
> **The canonical source is the Japanese document [operator_table.md](../../ja-jp/guide/operator_table.md).**
> This English copy is a *derived translation* and is **behind** the canonical text
> (user ruling, 2026-09-21: "en-us is the older one"). Where the two disagree, the
> Japanese side wins — including against this file. Do not cite this file as the
> specification; read it as a reading aid, and fix the Japanese side when you find a gap.

## Core Principles

- Prefix operators must be placed immediately before their operand (no intervening space).
- Postfix operators must be placed immediately after their operand (no intervening space).
- Infix operators must be placed between operands, separated by spaces.
- Expressed purely through operators with **zero reserved words**.
- Identifier declaration via definition operators simultaneously introduces a type.
- Direct alignment between natural symbolic meaning and operational semantics.
- Table ordered from lowest precedence (evaluated last) to highest precedence (evaluated first).
- The coproduct operator can be conceptualized as a standard delimiter; all whitespace acts as the coproduct operator.
- Treating whitespace as a delimiter is valid because precedence between coproduct and product operators is determined statically in downstream compiler passes.
- Newlines also function as operators, acting as evaluation boundaries at line scope. A newline followed by a line that starts with a space is not a boundary but a continuation ([`preprocessor.md`](../impl/build/preprocessor.md) section 0).
- Absolute value brackets: no space after opening `|`, no space before closing `|`.
- Parentheses/brackets: no space after opening `(`, `[`, `{`, no space before closing `)`, `]`, `}`.
- Relationships between lifting (construct and expand) and lowering (fold) operators comprehensively determine types.
- Lowering (folding) operations cast the result to the type of the left-hand operand.
- Because coproducts can be typed prior to code generation, Sign is a statically typed language.
- **Convergence of Undefined Identifiers to Unit (`!_`)**:  
  All undefined identifiers evaluate to `!_` (empty coproduct / Unit). This foundational design eliminates reserved words and allows arbitrary identifiers as zero-cost virtual keywords or DSL constructs.
- **Unit Absorption and Asymmetry**: Behaviors match the operator table specifications below.
- **Clear Distinction between `!_` (Immediate Collapse) and `$!_` (Lazy Suspend)**:
  - `!_` is the zero object of function application, immediately collapsing the entire expression upon evaluation.
  - `$!_` is the address (reference) of `!_`. It is a valid non-Unit value, preventing completeness axiom collapse and representing a suspended state (Promise / Thunk).
  - **Caution**: `!_` (void) cannot be written in user source (user ruling 2026-11-10). `!_` and `$!_` here are specification notation; `!_` has its own address, so `$!_ = !_ = @!_` holds ([`value_representation.md`](../impl/core/value_representation.md) §3.3).
- **Duality of `$` Depending on Target**:
  - `$AnonymousExpression` (e.g., `$[x ? x]`, `$_`): Retrieves the **address of the generated object instance** (similar to C++ `&(new [](x){x})`). Address uniqueness is not guaranteed if compiler deduplication merges identical lambdas.
  - `$NamedIdentifier` (e.g., `$Red`, `$b`): Retrieves the **address of the binding itself** (similar to C++ `&b`). Guaranteed to return a unique, stable address for each named binding.
  - This distinction underpins enum variants. Defining `Red : _` (`_` = identity morphism) makes `$Red` the address of the named binding "Red", guaranteed distinct from `$Green`. Conversely, `Red : $_` uses an anonymous lambda address that compiler deduplication could unify with `$Green`. Therefore, **enum variants must be defined as named lambdas: `Red : _`**.
- **Type Constructors Must Start with an Uppercase Letter**:
  - Functions starting with an uppercase letter are recognized internally by the compiler as returning a newly defined type.
  - Uppercase identifiers define structs, enums, and constructor functions.

---

## Complete Operator Table

- Position field marked with `*` indicates specific precedence/associativity requirements.

> [!IMPORTANT]
> **The "Left Operand is Unit" / "Right Operand is Unit" columns describe the infix forms (operations).**
> A section or point-free form (`[+]`, `[* 2,]`, `[<]`, …) is a **function**, so if any written argument is `!_`
> the result is `!_` by the totality axiom (user ruling 2026-10-05; the exceptions are the point-free forms of the catching `|`: `[|]` and `[| d,]`, below).
> When no written argument is `!_`, a section gives the same value as the infix form (`[[+] 1 2]` is `1 + 2`; given one List, `[+] vs` folds it because its variable-length port takes the whole run,
> so compare with the infix over the elements); **their values split exactly on `!_`**
> (ja-jp `kan_extensions.md` §3.7.4):
>
> - `1 + !_` is `1` (an operation: the meadow unit); `[[+] 1 !_]` and `[+] 1 !_ 3` are `!_` (a function: the totality axiom). `[* 2,] 1 !_ 3` is `!_` as well; so is a name bound to `!_`, `$!_` (the point), or a `!_` that arrives at run time
> - A `!_` written inside a literal container vanishes when the container is built (`[+] [1 !_ 3]` is `4`). The function-position rule is unchanged (`(add !_) 3` is `3`, `add !_ 3` is `!_`)
> - The logical folds (2026-10-06): `[&]` ("all true") follows the totality axiom and otherwise returns the rightmost argument (`[&] 1 2 3` is `3`, `[&] 1 !_ 3` is `!_`). `[|]` ("at least one true") alone is an exception: it returns the leftmost argument that is not `!_`, and is `!_` only when every argument is `!_` (`[|] !_ 5` is `5`, `[|] 3 5` is `3`). Over a literal container, `[|] [a b c]` is the first, `[&] [a b c]` the last, an empty one `!_`
> - Being a function, a section does not short-circuit (2026-10-06): every written argument is evaluated once, in the written order (`[|] 5 (w p 7)` evaluates `w p 7` too; the infix `5 | (w p 7)` does not evaluate the right side)
> - Given a container (a List, a String, or a name holding one), a variable-length port takes the whole run: the folding point-free `[+] vs` folds it, and the map `[* 2,] vs` maps it element by element. A bare port (a bare parameter) of a function, and a bracket port that is not the last, join the container first and take elements from the front (`add [1 2]` with `add : x y ? x + y` is `3`). Whether taking elements from the front also reaches sections with one operand written (`[+ 1]` and the like), the get point-free forms (`[' 0]` and the like) and functions with default values is undecided
> - `!_` is the empty container, so lowering it one level with postfix `~` leaves `!_` (`[+] 1 !_~ 3` is the same as `[+] 1 !_ 3`)
> - A map whose element operation is the catching `|`, `[| d,]`, shares the `[|]` exception (2026-10-07): it catches `!_` element by element (`[| 0,] 1 !_ 3` is `[1 0 3]`). Every other map follows the axiom (`[& 0,] 1 !_ 3` is `!_`)

| Precedence | Symbol | Position & Type Combinations | Function | Natural Meaning | Operational Semantics | Left Operand is Unit | Right Operand is Unit |
| :---------: | :------: | :------: | :------: | ----------- | ------------- | ---------- | ---------- |
| 1 | `#` | Prefix* | export | Hashtag (Discoverable) | Makes name discoverable internally within project | / | Exports Unit |
| 1 | `##` | Prefix* | export | Hashtag (Discoverable) | Makes name discoverable externally (ARC compatible) | / | Exports Unit |
| 1 | `###` | Prefix* | export | Hashtag (Discoverable) | Makes name discoverable externally (Pinned memory, non-unloadable) | / | Exports Unit |
| 2 | `:` | Infix* | define | Namely ($A \implies B$) | Binds left-hand name/condition to right-hand expression | Absorbing | `identifier : !_` is valid definition |
| 3 | `?` | Infix* | lambda | Question (How to?) | Function definition | Parameterless function | Can define function returning Unit |
| 4 | `#` | Infix* | output | Hashtag (Store) | Stores data to address, returns address on success | Returns Unit | `0x00 # !_` does nothing, returns address |
| 5 | `;` | Infix | xor | Exclusive | Exclusive OR | Right operand $X$ (Identity) | Left operand $X$ (Identity) |
| 6 | `\|` | Infix | or | Or (Passage) | Logical OR (Short-circuit) | Right operand $X$ (Identity) | Left operand $X$ (Short-circuit) |
| 7 | `&` | Infix | and | And (Combine) | Logical AND (Short-circuit) | `!_` (Short-circuit) | `!_` (Absorbing) |
| 8 | `==` | Infix | equal | Equal | Structural equality | `!_` (Absorbing) | `!_` (Absorbing) |
| 8 | `!==` | Infix | xnot_equal | Not equal | Structural inequality | Right operand $X$ (Identity) | Left operand $X$ (Identity) |
| 9 | `,` | Infix* | product | Product (Structural) | Right-associative list construction | Identity | Identity |
| 10 | `  ` | Infix (two or more spaces) | group | Separate (split into groups) | A coproduct that binds looser than the comparisons (10.1) and the single-space coproduct. Each group cut out by two or more spaces is read first, and the groups' results are joined by the same rules as a single space (10.2–10.7): `+ 2  * 4  5` is `[+ 2] [* 4] 5`. Also marks the element boundaries when a list is built with the coproduct. Three or more spaces read the same as two | Same as 10.2–10.7 (decided by the pair of group results) | Same as 10.2–10.7 (decided by the pair of group results) |
| 10.1 | `<` | Infix | less | Less than | Comparison | Absorbing | Absorbing |
| 10.1 | `<=` | Infix | less_equal | Less or equal | Comparison | Absorbing | Absorbing |
| 10.1 | `=` | Infix | equal | Equal | Comparison | Absorbing | Absorbing |
| 10.1 | `>=` | Infix | more_equal | Greater or equal | Comparison | Absorbing | Absorbing |
| 10.1 | `>` | Infix | more | Greater than | Comparison | Absorbing | Absorbing |
| 10.1 | `!=` | Infix | not_equal | Not equal | Comparison | Identity | Identity |
| 10.2 | ` ` | `Atom \| List \| Struct` Infix `Atom \| List \| Struct` | construct | Juxtapose | Structural construction | Identity | Identity |
| 10.3 | ` ` | `Atom \| List \| Struct` Infix `Atom \| List \| Struct` (different levels, or a `Struct` involved) | push / unshift | Juxtapose | Raises the shallower side one level at a time to the level of the deepest term and then joins, so the shallower side is added **as one element** of the deeper one (`0 [1 2 3]` is `[0 1 2 3]`; `m [5 6]` with `m : 1 2 , 3 4` gains one row). A struct does not merge its fields; it is one element of the sequence | Identity | Identity |
| 10.4 | ` ` | `List` Infix `List` (same level) | concat | Juxtapose | Joins terms of the same level **flat** (`xs ys` with `xs : 1 2` and `ys : 3 4` is `[1 2 3 4]`) | Identity | Identity |
| 10.5 | ` ` | `Atom \| List \| Struct` Infix `Lambda` | ~~apply~~ | ~~Reverse apply~~ | ~~Function application~~ (old spec: reverse application abolished, alpha1 R47; the two Unit columns are not decided here) | Identity | Identity |
| 10.6 | ` ` | `Lambda` Infix `Atom \| List \| Struct` | apply | Apply | Function application | Identity | Identity |
| 10.7 | ` ` | `Lambda` Infix `Lambda` | compose | Left-associative composition | Function composition | Identity | Identity |
| 11 | `~` | Infix | range | Around | Range list construction | Absorbing | Absorbing |
| 11 | `~+` | Infix | range | Around | Arithmetic progression range | Absorbing | Absorbing |
| 11 | `~-` | Infix | range | Around | Reverse arithmetic progression range | Absorbing | Absorbing |
| 11 | `~*` | Infix | range | Around | Geometric progression range | Absorbing | Absorbing |
| 11 | `~/` | Infix | range | Around | Reverse geometric progression range | Absorbing | Absorbing |
| 11 | `~^` | Infix | range | Around | Exponential progression range | Absorbing | Absorbing |
| 13 | `+` | Infix | add | Addition | Arithmetic | `!_` (Absorbing) | Left operand $X$ |
| 13 | `-` | Infix | sub | Subtraction | Arithmetic | `!_` (Absorbing) | Left operand $X$ |
| 14 | `*` | Infix | mul | Multiplication | Arithmetic | `!_` (Absorbing) | Left operand $X$ |
| 14 | `/` | Infix | div | Division | Arithmetic | `!_` (Absorbing) | Left operand $X$ |
| 14 | `%` | Infix | mod | Modulo | Arithmetic | `!_` (Absorbing) | Left operand $X$ |
| 15 | `^` | Infix* | pow | Exponentiation | Exponentiation | `!_` (Absorbing) | Left operand $X$ |
| 16 | `\|...\|` | Enclosing | abs | Absolute value | Absolute value | / | Absorbing |
| 17 | `'` | Infix | get | Possessive | Access value from structure | Absorbing | Absorbing |
| 17 | `@` | Infix* | get | At | Access value from structure | Absorbing | Absorbing |
| 18 | `<<` | Infix | Bitwise Left Shift | Bitwise Left Shift | Bitwise Left Shift | `!_` (Absorbing) | Left operand $X$ |
| 18 | `>>` | Infix | Bitwise Right Shift | Bitwise Right Shift | Bitwise Right Shift | `!_` (Absorbing) | Left operand $X$ |
| 19 | `\|\|` | Infix | Bitwise OR | Bitmask | Bitwise OR | `!_` (Absorbing) | Left operand $X$ |
| 20 | `;;` | Infix | Bitwise XOR | Bitmask | Bitwise XOR | `!_` (Absorbing) | Left operand $X$ |
| 21 | `&&` | Infix | Bitwise AND | Bitmask | Bitwise AND | `!_` (Absorbing) | Left operand $X$ |
| 22 | `!` | Postfix | factorial | Factorial | Factorial operation | Absorbing | / |
| 22 * | `~` | Postfix | expand | Spread | Expansion / Splat | Absorbing | / |
| 23 * | `~` | Prefix* | continuous | Sequence | Continuous list construction | / | Absorbing |
| 23 | `!` | Prefix* | not | Negation | Logical negation | / | Identity morphism (Evaluated Non-Unit True) |
| 23 | `$` | Prefix* | address | Value abstraction | Retrieve address | / | Address of `!_` is retrievable |
| 23 | `@` | Prefix* | input | At | Read data from address | / | Absorbing |
| 23 | `!!` | Prefix* | Bitwise NOT | Bitwise inversion | Bitwise NOT | / | Absorbing |
| 24 | `@` | Postfix | import | At | Import module from file path | Absorbing | / |
| 25 | `(...)` | Enclosing | block | Block | Inline block construction | / | Absorbing |
| 25 | `{...}` | Enclosing | block | Block | Inline block construction | / | Absorbing |
| 25 | `[...]` | Enclosing | block | Block | Inline block construction | / | Absorbing |
| 26 | `\t` | Prefix | indent | Indent | Indented block construction | / | Absorbing |

> [!NOTE]
> **Comparison Return Value Rules**: When comparison evaluates to True, if left-hand operand is Int `0` or `1` (arithmetic identity), it returns the right-hand operand; otherwise, it returns the left-hand operand.

> [!NOTE]
> **`;` (XOR) Semantics**:  
> `;` shares short-circuit traits with `|` (OR), but behaves distinctly when both operands are Non-Unit.
>
> | Case | `\|` (OR) | `;` (XOR) |
> |--------|-----------|-----------|
> | Left `!_`, Right Non-Unit | Returns Right (Identity) | Returns Right (Identity) |
> | Left Non-Unit, Right `!_` | Returns Left (Short-circuit) | Returns Left (Identity) |
> | Both Non-Unit | **Returns Left** (Short-circuit) | **Returns `!_`** (Cancellation) |
> | Both `!_` | `!_` | `!_` |
>
> `;` does **not** short-circuit. It evaluates both sides; if exactly one side is Non-Unit, it returns that value; if both sides are Non-Unit, they cancel to `!_`. This reflects the algebraic axiom ($A \oplus A = \text{false}$).

- Overwriting `!_` via `$!_ # expr` corrupts language invariants and causes a fatal error.
- Branching logic is expressed via `match_case` blocks or short-circuit logical operators.
- Right-associative function composition requires explicit parentheses.
- Infix `'` operator syntax: `(list | struct) ' index`.
- Infix `@` operator syntax: `index @ (list | struct)`.
- **Infix `'` and infix `@` must not be mixed on one line (syntax error).** Brackets do not help. A chain in one spelling (`a ' b ' c`, `a @ b @ c`) is valid; `a @ b ' c`, `(a @ b) ' c` and `a ' b + c @ d` are all syntax errors.
  - Both are get at the same precedence and differ only in direction: `'` is left-associative and `@` is right-associative. They are the only operators that share a precedence with opposite directions, so an unbracketed mix has two readings: `a @ b ' c` reads as `(a @ b) ' c` or as `a @ (b ' c)`. Either reading can return a value, so a misreading silently yields a different value. Because the writer's intent cannot be determined statically, compilation stops ([`0_design_principles.md`](../impl/0_design_principles.md) Principle 4; the same treatment as mixed chained comparisons in [`comparison.md`](../impl/type/comparison.md) §4).
  - **Brackets are not a way around it** (owner's ruling, 2026-09-23). Bracketing does fix the reading of the expression, but **a reader going left to right along the line misses that the direction flipped in the middle** — in `(0 @ m) ' 1` the subject switches from "0 of m" to "its element 1". The rule is not "is there a single reading" but "do not mix the two spellings within one line". To fix it, settle on one spelling (`x @ p` denotes the same thing as `p ' x`) or split the line.
  - The refusal lives at two stages. The **line gate** (`refuseMixedGetInLine` in `compile.js`) refuses infix `'` and `@` on the same line; the **run gate** (`refuseMixedAssociativity` in `pass2.js`) refuses a mix inside one unbracketed run. Written source hits the line gate first, so only forms synthesised during lexing reach the run gate (`pasteVisiblePipelines`).
  - A "line" is a processing line. Continuation lines and the head of an indented block are already joined during lexing (`markBlock` in `lexer.js`). Inside brackets, **a single line continues the enclosing line** (`(0 @ m) ' 1`), while **two or more lines are separate lines** (the writer split them).
  - Only the infix forms count. Prefix `@` (input) and postfix `@` (import) are different operators and do not form a mix (`IO@ ' say` and `l ' @i` are both valid): they sit at different precedences, so the run is cut and there is only one reading.

  ```sign
  m : [10 20] , [30 40]
  ` refused: infix ' and @ on one line (brackets and looser operators do not help)
  ` (0 @ m) ' 1
  ` 0 @ (m ' 1)
  ` m ' 0 ' 1 + 1 @ 0 @ m
  ` one spelling throughout. Both are 20
  m ' 0 ' 1
  1 @ 0 @ m
  ` split the line, and either spelling is fine
  a : 0 @ m
  b : m ' 1
  ```
- **Do not put postfix `~` on the container side of get (the left of infix `'`, the right of infix `@`) (syntax error).** In `p~ ' 0` the `~` opens the container and spreads its contents into a receiver, so after the spread there is no single container left to index ([`list_model.md`](../impl/type/list_model.md) §5.3: spreading only means something where a receiver takes it). ~~It is refused for the same reason as the receiver form `x~ f`~~ (old spec: reverse application abolished, alpha1 R47; the Principle 4 citation right after it is outside this mark) ([`0_design_principles.md`](../impl/0_design_principles.md) Principle 4). To index the container, write `p ' 0`. **A `~` on the key side (the right of infix `'`, the left of infix `@`) is valid.** In the key position the spelling of the key alone decides the reading (it can be read without knowing the left operand's type), and each mark has one meaning.

  - **A bare identifier is a field name** (`l ' i`, `i @ l`) — it pulls out the field named `i`. A `List` or `String` has no named fields, so the result is `!_`.
  - **Prefix `@` is the contents** (`l ' @i`) — it uses what `i` holds (`1` when `i : 1`) as the key and pulls out one element.
  - **Postfix `~` is "from there to the end"** (`l ' 1~`, `1~ @ l`) — the slice from the literal integer position 1 onwards.
  - **Both marks, `l ' @i~` (`@i~ @ l`), slice from the position `i` holds to the end.**

  A slice does not change the level (it stays a container even at length 1). A slice that comes out empty is `!_`. A bracketed key `x ' [k]` is the same as `x ' k` (`[x] ≅ x`). The infix `@` forms read the same way: `k @ x` denotes the same thing as `x ' k`, so the direction differs but the rule is one.

  The reading of a bare identifier with only a postfix `~` (`l ' i~`, `s ' k~`), and the spelling for indexing a struct with a run-time key (an identifier whose contents are a field name), are undecided.

  **alpha record (not a rule)**: alpha's Pass 2 flattens a postfix `~` in key position as sugar: the literal forms `s ' 1~` and `1~ @ s` become `s ' (1 ~+ 1)`, and the identifier forms `l ' i~` and `i~ @ l` become the same node as `l ' @i`, which pulls out one element by what `i` holds. A named slot is looked up by what `k` holds with `obj ' k~`, and pointing prefix `@` at it is refused — the physical layout is name-ordered, so it does not line up with an ordinal ([`stack_abi.md`](../impl/memory/stack_abi.md) §7.1, [`type_system.md`](../impl/type/type_system.md) §2, Layer 2).

---

## Special Symbols

| Symbol | Function | Natural Meaning | Operational Semantics |
| :------: | :------: | ----------- | ------------- |
| `\` | Character escape | Character literal | Treats immediately following character literally |
| `` `...` `` | String | String literal | List of characters |
| `!_` | Unit | Visible Void | Empty list / Identity morphism / Unit element ($\mathbf{1}$) |
| `_` | Hole | Missing part | Placeholder for partial application |
| `"..."` | Volatile | Assembly injection | Block syntax only. Inserts target assembly code directly. Sign variable capture rules are undefined. |

- **`_` is an identity morphism scheduled for evaluation**:
  - `_ != !_` (Evaluates to True)
  - `_ !== !_` (Structural inequality holds)
  - `!_ 5 == _ 5` (Both evaluate to 5; `!_` acts as left identity in coproduct, `_` acts as identity morphism)
  - `5 !_ == 5 _` (Both evaluate to 5; right identity behavior)

---

## Design Philosophy

- **Universally Understandable Symbols**: Prioritize mathematical clarity and intuitive syntax.
- **Natural Language Parity**: Source code reads as coherent sentences.
- **Elimination of Reserved Words**: Eliminates keyword ambiguity in favor of clean symbol semantics.
- **Meta-language Capabilities**: Enables implementing arbitrary programming paradigms purely as functions.
