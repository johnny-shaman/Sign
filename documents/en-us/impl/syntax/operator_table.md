# Sign Language Operator Table Specification (Ordered by Precedence)

> [!NOTE]
> **The canonical source is the Japanese document [operator_table.md](../../../ja-jp/impl/syntax/operator_table.md).**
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
- Newlines also function as operators, acting as evaluation boundaries at line scope. A newline followed by a line that starts with a space is not a boundary but a continuation ([`preprocessor.md`](../build/preprocessor.md) section 0).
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
  - **Caution**: `!_` (void) cannot be written in user source (user ruling 2026-11-10). `!_` and `$!_` here are specification notation; `!_` has its own address, so `$!_ = !_ = @!_` holds ([`value_representation.md`](../core/value_representation.md) §3.3).
- **Duality of `$` Depending on Target**:
  - `$AnonymousExpression` (e.g., `$[x ? x]`, `$_`): Retrieves the **address of the generated object instance**.
  - `$NamedIdentifier` (e.g., `$Red`, `$b`): Retrieves the **address of the binding itself**.
  - **Enum variants must be defined as named lambdas: `Red : _`**.
- **Type Constructors Must Start with an Uppercase Letter**:
  - Functions starting with an uppercase letter are recognized internally by the compiler as returning a newly defined type.

---

## Complete Operator Table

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
| 1 | `###` | Prefix* | export | Hashtag (Discoverable) | Makes name discoverable externally (Pinned memory) | / | Exports Unit |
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
