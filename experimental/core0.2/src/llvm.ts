/**
 * The LLVM stage: Sign -> LLVM IR for real-machine
 * targets (the user's ruling, 2026-12-05: LLVM is
 * for real machines only; WASM stays direct code
 * generation in compile.ts and the self-host). The
 * IR is text; a host turns it into a freestanding
 * binary with clang + lld and the runtime assets
 * in src/llvm/. Three targets stand side by side
 * (the designer's direction, 2026-12-07: the
 * backend is the dedicated line, and LLVM's point
 * is target freedom — generated code also runs
 * natively on this host): riscv64, bare metal under
 * QEMU (a startup that enters at 0x80000000, a UART
 * printer, and a linker script that places
 * .eh_frame explicitly — LLVM emits it for the IR
 * functions, and lld's orphan placement would
 * otherwise put it at the RAM base, where QEMU's
 * `-bios none` boot jumps, ahead of the entry
 * code), x86-64 Linux (a startup that calls
 * the entry from the kernel-provided stack, a
 * printer writing to stdout with the write
 * syscall), and AArch64 Linux (the same shape:
 * the designer's direction, 2026-12-12 — LLVM's
 * target freedom means the third machine is a
 * header and a runtime, not a backend). The
 * module body is target-free: only
 * the target triple / datalayout header lines name
 * a target, chosen by compileProgramLlvm's target
 * argument, whose default is riscv64.
 *
 * src/riscv.ts stays the QEMU-verified behavior
 * oracle for this stage: the same slice discipline
 * (a definition outside the slice is listed in
 * `skipped` with its reason, never guessed at) and
 * the same void laws. Piece 1's slice is the bench
 * slice the spike (~/workspace/probes/llvm-spike/)
 * measured: integer value definitions with
 * memoization (a shared value definition is
 * evaluated at most once; every reference goes
 * through the memo done-test, as in the other
 * compiled stages), function definitions, tail
 * recursion, integer arithmetic `+ - * /`,
 * comparisons, `|`-rescue, and block bodies whose
 * branch arms answer only when their value is
 * present — a `!_` arm falls through to the next
 * row, as the value stage reads it.
 *
 * Presence proofs (pieces 2 and 3): a static
 * analysis over the compiled definitions marks a
 * pair "known present" (kp) when the program text
 * alone proves its present flag is 1 whenever the
 * expression is evaluated. The designer's rule is
 * that where a thing's applications are all
 * carried through, the present component of its
 * pairs can be erased; the facts below are the
 * proof-grade cases of it, in the order they were
 * proven. The small cases first (piece 2): a
 * literal (or a value definition whose body is kp
 * under these same rules, by least fixpoint —
 * closed `+ - *` arithmetic over kp operands; `/`
 * only with a nonzero literal divisor) is kp; a
 * function's parameter is kp when EVERY call site
 * in the closed program passes a kp argument for
 * it (greatest fixpoint over call sites); an
 * arithmetic node over two kp operands is kp. A
 * comparison is never kp — its presence depends
 * on its truth. Where both operands of an
 * arithmetic node are kp, the emitter drops the
 * surviving-side selects and emits the plain
 * operation; the pair convention itself is
 * unchanged (a kp pair still carries a present
 * component — the constant 1).
 *
 * Piece 3 adds the next two facts. (1) A
 * function's RESULT is kp — a call result can be
 * kp — when every answer site of its body is kp
 * under the parameter facts (a branch row answers
 * only with a present value, so a block body's
 * answer sites are its branch arms' values and
 * its first plain row), by the same greatest
 * fixpoint as the parameters; a call is then kp
 * when the callee's result is kp and every
 * argument is kp (a void argument would leave the
 * call partially applied instead of running the
 * body — the binding law — so all-kp arguments
 * are part of the claim, not a courtesy). A value
 * definition whose body thereby becomes kp joins
 * the kp value definitions by least fixpoint over
 * the settled function facts. (2) A counted call:
 * where the type file records a repetition count
 * for the calling definition (piece 2 of the type
 * file: statically-determined counts) and the
 * call is to a countdown-shaped function whose
 * first argument statically resolves to that
 * count, the call is kp when every argument is
 * kp and the countdown's own trajectory is
 * presence-preserving — the exit row's value is
 * kp, and the recursive step's arguments are kp,
 * under the scope where every parameter of the
 * countdown is present (the trajectory scope: at
 * a counted call the counter starts at the
 * recorded count and each turn's arguments are
 * kp expressions over present parameters, so by
 * induction on the count the exit row is what
 * answers, with a present value). Absence of a
 * recorded count is no fact: the call stays
 * unproven. A third candidate fact — a value
 * definition whose type-file type settled to a
 * scalar, confirmed by a syntactic scan for
 * void-capable constructs — was evaluated and
 * dropped: a sound scan refuses exactly the
 * constructs the rules above already refuse, so
 * it proved nothing the rules do not (the scan
 * would have to re-derive kp to be sound, and
 * the settled type itself is a measurement
 * summary, not a proof).
 *
 * Countdown erasure (piece 4): where a countdown's
 * whole effect is provably its closed form, the
 * loop is not emitted at all — the function body
 * is `acc0 + n * c`, with no countdown and no loop
 * branch. The proof (closedFormOf, below) reads
 * the counted-call shape for values, not only
 * presence: a function of two mouths — a counter
 * and an accumulator — whose block body is the
 * exit branch (the counter against 0, answering
 * the accumulator itself) and the carrying row
 * (the self-application decrementing the counter
 * by 1), with no other row that could answer. The
 * accumulator's update must be a `+` chain in
 * which the accumulator stands exactly once and
 * every other operand is closed (it mentions
 * neither mouth) and known present under the
 * trajectory scope, so every turn adds the same
 * present increment by a plain add. Both mouths
 * must be known present at every call site, and
 * every entry into the function — every call site
 * in the compiled program but the recursion step
 * itself — must pass a first argument that
 * statically resolves to a non-negative count: a
 * negative count is the one entry the loop never
 * answers (it descends forever) and the closed
 * form would answer it, so an entry the statics
 * cannot read declines the erasure. The closed
 * form is computed in the stage's own arithmetic,
 * plain wrapping i64: in the ring Z/2^64 the
 * identity is exact — n wrapping adds of c are
 * the wrapping product n * c, bit for bit, at
 * every magnitude (measured against a loop twin
 * at counts whose product overflows the ring) —
 * so no range restriction rides on the proof,
 * unlike a saturating arithmetic, where the
 * iterated clamps and the clamped product can
 * part. Shapes outside the proof keep the loop,
 * silently: a counter-dependent step (the
 * triangular forms are a later generalization),
 * a geometric update (`acc * c`), a step carried
 * by a call, more than one accumulator, an exit
 * value that is not the accumulator itself, an
 * opaque entry count.
 *
 * Presence erasure (piece 9): a function
 * definition whose every mouth and whose result
 * the presence analysis proves — every call site
 * passes a kp argument for every mouth, and the
 * result is kp — gets a second, internal calling
 * convention: a bare twin `fnb.<name>` taking the
 * bare values and returning the bare value, with
 * no present component anywhere. The pair
 * function remains as the pair-context wrapper:
 * it tests the incoming flags once, and on an
 * absent argument answers the void pair without
 * entering (a path compiled call sites never
 * take — they branch on the binding law before
 * calling — but the honest behavior at the one
 * surface the pair still touches); on present
 * arguments it calls the twin and re-forms the
 * pair with the constant flag. A call site whose
 * arguments are all kp calls the twin directly
 * and re-forms the pair at the site, its kp
 * claim re-read exactly as the pair path reads
 * it. The twin's body is generated by the same
 * code as any pair body — an eligible
 * definition's mouths bind as kp pairs there
 * too, so every generation decision inside is
 * the pair body's own — with the signature, the
 * exit (`ret i64` where the proof makes the
 * dropped flag the constant 1), and eligible
 * calls as the only differences; a self-call
 * with an unproven argument still takes the
 * pair path, against the wrapper. A definition
 * with even one unproven mouth or result keeps
 * the pair convention whole, as do the value
 * definitions, the memo getters and the entry.
 * Countdown-erased definitions are excluded:
 * their loop is already gone, so there is no
 * per-turn pair left to erase.
 *
 * Condition-position comparisons (piece 10): a
 * branch row's condition is consumed only as a
 * test — the row is taken exactly when the
 * condition's pair is present — so a comparison
 * standing as a row's condition (bare, or under
 * the single bracket the reader groups it with,
 * which generation passes through) is generated
 * by genCompareCond: the operands and the truth
 * fold (both operands present, and the
 * comparison holding), and nothing else. The
 * carried-value select and the zext / icmp-ne
 * round trip through i32 that the pair path
 * emits are not built. The presence branched on
 * is the pair's own, by construction —
 * genCompare and genCompareCond share the
 * genCompareTruth core — so a void operand, a
 * comparison not holding, a unit form, and a
 * composed chain read exactly as the pair reads
 * today (in a chain only the outermost
 * comparison takes the condition path: its
 * operands stay on the pair path, an inner
 * comparison's carried value being genuinely
 * consumed by the outer fold). A comparison
 * anywhere else — an operand, a branch arm, a
 * returned value — keeps the pair whole: its
 * value is genuinely consumed there. A
 * double-bracketed condition is a wrap, not a
 * grouping, and keeps the pair path with it.
 *
 * The pair convention: every compiled function
 * returns an LLVM struct `%pair = { i64, i32 }`
 * (value, present); parameters are flattened pairs
 * (an i64 value and an i32 present per mouth). On
 * riscv64 the ABI flattens the struct into
 * registers, so the plumbing is free; the pair
 * *logic* (the surviving-side selects) is the
 * compiled stages' own. Void propagates as the
 * value stage reads it: arithmetic over exactly
 * one void operand answers the surviving side;
 * division by zero answers `!_`; a false
 * comparison answers `!_`; `|` answers the left
 * side when present, else the right.
 *
 * The void-argument binding law (the designer's
 * ruling, 2026-12-05 — Int is control only, so a
 * control-side presence signal does not decide a
 * computation-side value's fate): at a call, a
 * void argument binds nothing. It is skipped; the
 * present arguments bind the mouths in order,
 * compressed leftward; and if mouths remain, the
 * call answers the (partial) function value
 * itself. This stage has no function values, so a
 * call that may answer one is handled by where
 * its result flows — the boundary was measured
 * against the value stage, not assumed. Where the
 * result is consumed by an operation that reads a
 * function value as absent — an operand of
 * arithmetic, of `|`, or of a comparison, or a
 * branch condition — the call is generated with a
 * branch: every argument present runs the call,
 * and on the other path the pair is the void
 * pair, which is exactly how those operations
 * read the function value.
 *
 * A value definition's own answer is not an
 * internal observation: it is the program's
 * boundary, and the boundary rule (the designer's
 * ruling, 2026-12-05 — a function remaining in
 * the final result answers `!_`, implemented in
 * the value stage first) makes the void pair the
 * exact answer there too. So a value definition
 * whose body may answer a function value compiles
 * (the boundary piece): its getter's pair is the
 * void pair exactly on the paths where the value
 * is a function, and the entry prints `!_` for
 * it, as the value stage reports. A definition
 * that merely stands on such a definition in a
 * tolerant position compiles with it. What stays
 * skipped is a function value observed INSIDE
 * the program: bound into another call's mouth
 * as an argument (the mouth would hold a function
 * this stage cannot represent), or answered by a
 * function definition (its callers would receive
 * it). A possibly-partial call in a function
 * definition's tail position would make the
 * function value the enclosing function's own
 * answer, so the same skip covers it. Arguments
 * the presence analysis
 * has proven present (kp) cannot be void, so at
 * an all-kp call site none of this arises and the
 * call is plain. (compile.ts and riscv.ts still
 * follow the older force law — a void argument
 * answers `!_` there; aligning them is a separate
 * piece.) Self-recursive calls in tail position
 * are emitted as `musttail`, which clang accepts
 * on riscv64 and turns into a loop (constant
 * stack).
 *
 * Sequences (piece 5): the slice grows a heap. A
 * sequence value is a record on a heap —
 * [length, elements...] at an 8-byte stride.
 * core0.2 first slice: allocations are nodes of
 * a bidirectional linked list (header [prev,
 * next, slots|pin] before the record base) over
 * a bump high-water pointer, and a call whose
 * result shape is scalar releases from the back
 * of the list to a mark taken before its
 * arguments — GC-less deletion where the freed
 * pointers are provably unreachable (memoized
 * records pin their node; see genHeapRelease).
 * Living in a 256 MiB area
 * the module declares and each target's runtime
 * provides (the riscv64 linker script reserves it
 * outside .bss, so no boot pays the startup's
 * hand-zeroing for it; the x86-64 runtime defines
 * it as a .bss array), with the bump pointer an IR
 * global, so the same IR serves both targets. The
 * pair convention is unchanged: a sequence's i64
 * is its record pointer, and its presence is its
 * construction's presence. What a definition's
 * expressions build and read is judged by a shape
 * analysis (analyzeShapes, below) alongside the
 * presence analysis — scalar, exact (a
 * construction whose length and element shapes
 * are all statically known), homogeneous
 * sequence, or unknown — and a definition whose
 * arithmetic or comparison would consume a
 * sequence or a value of unknown shape, whose get
 * would read a value of unknown shape, whose bare
 * construction would splice a value of unknown
 * shape, or whose own answer's shape is not known
 * well enough to print, is skipped with its
 * reason, as the slice discipline requires.
 * Construction and gets mirror compile.ts's slice
 * semantics: a bracket construction is a vessel
 * (no splicing), a bare construction splices
 * unbracketed sequence items, void elements drop,
 * and a built record never collapses to its
 * single element (the value stage collapses a
 * one-element construction to the element itself;
 * the compiled stages keep the record — the
 * absorbed divergence compile.ts already carries:
 * printing and in-range gets agree, and
 * arithmetic over a sequence is refused by shape
 * there too). A get's key is a literal, read
 * statically as the value stage reads it (R26);
 * a scalar target reads as a sequence of length
 * 1; a position answers the element, a
 * one-position key and a slice answer a fresh
 * record; an out-of-range position, and a slice
 * starting at or past the end, answer `!_`.
 * Sequence answers print through a runtime walker
 * (sign_print_seq in both runtime C files) driven
 * by a shape descriptor the emitter derives from
 * the analysis, matching printValue's format —
 * elements space-joined, nested sequences
 * bracketed. The GiB-scale memory layout stays a
 * later piece: the heap area is a fixed 256 MiB
 * and its exhaustion is unchecked, as in the
 * other compiled stages.
 *
 * Chars and strings (piece 6): a char value is
 * its code point in the pair's i64, born exactly
 * as the value stage bears it — the literal
 * spellings `\a` and `0u…` (a signed `0u…` is the
 * Int past the code, as there), and the
 * arithmetic births: exactly one char side under
 * `+` or `-` answers a char when the result is a
 * code point a char can stand for and `!_`
 * otherwise, every other combination reads the
 * codes as Ints. The shape analysis carries the
 * birth: a char claim beside the scalar one, so
 * `+`/`-` over a char side emits the code-point
 * validity check the birth requires, and a char
 * answer prints in its char form (`\` and the
 * character, UTF-8 encoded by the runtime). A
 * string literal is a heap record of its chars,
 * as a sequence is, but the value stage bears it
 * as its own kind (a `str`, printed backquoted),
 * distinct from a sequence of chars (which prints
 * as char forms, element by element) — so the
 * shape analysis keeps the two births apart: a
 * string claim for the literal-born records, and
 * a text claim for a string's slices, which the
 * value stage bears as strings again except that
 * a length-1 slice is the char itself. The two
 * claims join to a third, birthless one — a char
 * record readable as either but printable as
 * neither (at length 1 the births print
 * differently, and no runtime mark tells them
 * apart), so an answer of that claim is refused
 * while the recursive walk over a string, whose
 * parameter is fed literals from outside and
 * slices from within, still derives. The
 * runtime walker prints each by its descriptor:
 * a string always backquoted, a text backquoted
 * except at length 1, where it prints the char,
 * and a homogeneous sequence of chars as char
 * forms — printValue's spellings, cell for cell.
 * Gets and slices flow through the sequence
 * machinery with the target's birth read off its
 * shape; a char target answers itself at a
 * position or one-position key and `!_` at every
 * slice, as the value stage's get table reads it,
 * and a slice on a text is guarded on the
 * record's length, since the target may be a
 * char the value stage bears bare.
 * Named refusals where the stages part: an order
 * comparison between a char and a number (the
 * value stage has not read it yet; compile.ts's
 * slice reads it by code — this stage refuses),
 * a string as an arithmetic or comparison
 * operand (string comparisons included), a `|`
 * joining a char-born and a number-born side
 * (their prints and births differ, so the join's
 * shape is unknown), and — a standing boundary of
 * the binding law, not of this piece — a
 * recursive builder whose recursive call would
 * be stored into the record it builds.
 *
 * Pattern seats (piece 7): a function's mouth may
 * be a bracket pattern — the bracket-function form
 * (`f : [a b] ? …`, one mouth), a bracket seat
 * among seats, or a bracket row of the parameter
 * block — and the emitter's entry prologue takes
 * the argument apart into the pattern's names,
 * each a pair, exactly as the value stage's
 * projection reads it (measured against
 * src/evaluate.ts): a name at position i binds
 * the item there or `!_` when the argument has
 * fewer; a spread (`~name`) at position i binds
 * the rest — `!_` when none remains, and a fresh
 * record of the run otherwise (at a run of one
 * the value stage binds the element itself; the
 * compiled stages keep the record, the absorbed
 * divergence compile.ts's prologue already
 * carries, as for slices); a nested bracket
 * projects recursively, a scalar or char argument
 * reading as a sequence of length 1 and a string
 * argument as its chars (a spread over a string
 * binds a sequence of chars, never a string).
 * Elements past the pattern are not read. The
 * argument itself is taken whole: a sequence
 * argument spreads over a call's mouths only at
 * name seats with more than one mouth still open
 * (R35), so a sequence-shaped argument that could
 * land where the value stage would spread it —
 * its landing mouth is read off the arguments
 * before it that are not known present, since a
 * void argument binds nothing and the sequence
 * shifts left — is refused by name, as is a
 * pattern mouth whose argument's shape is not
 * known (the prologue cannot tell whether the
 * pair's i64 is a record pointer at all). The
 * analyses see through the prologue: the shape
 * claims project the argument's claim into the
 * pattern's names position by position, and the
 * presence analysis derives, per mouth, a minimum
 * item count over the call sites, from which a
 * pattern name's known-presence is read where its
 * position is covered at every call site (a
 * nested pattern's names are claimed only by the
 * shape side, the conservative split). A bracket
 * seat carries no default — the reader's row type
 * has none — and a defaulted name row beside one
 * keeps the standing refusal of defaults.
 * Structure patterns are not a separate case: a
 * structure argument is outside the slice
 * already, so no compiled pattern ever meets one.
 *
 * Row-level calls (piece 8): the reader folds a
 * row's terms into a call only as far as the
 * callee's arity is known where the row is read —
 * from an earlier definition, from the
 * definition's own pre-registration, or from the
 * type header (the reader's doctrine: a header
 * name carries its mouths with it, so a call
 * folds the same wherever it stands). A call to
 * a function defined below its caller, read
 * without a header — or with a header that
 * leaves the function untraced, its arrow
 * unstated — folds one term and stacks the rest:
 * the tree is a construction whose item is a
 * partial application with the remaining terms
 * beside it, and the checks below refused it as
 * an argument-count mismatch. That stacked tree
 * is not the row's reading — the row is a call,
 * the ordinary writing of the language (the
 * self-host bundle calls forward throughout) —
 * so a completion pass over the read rows
 * (completeRowCalls, below) rebuilds the apply
 * chains the full-knowledge fold builds, and
 * every later pass reads them as the ordinary
 * calls they are. The completion mirrors the
 * fold's own arithmetic on the tree: a plain or
 * rows-form callee whose chain has fed m of its
 * M mouths absorbs the following items as its
 * remaining arguments, up to M, and items past
 * the Mth stay stacked (an over-application
 * stacks behind the call's answer, exactly the
 * construction the full-knowledge fold leaves).
 * A bracket-function (pattern-form) callee is
 * left exactly as it stands: the fold feeds its
 * one seat exactly one term when the callee's
 * tree is not yet known — the seat's gathering
 * of the segment's remaining terms into one
 * construction is a reading the reader performs
 * only with the callee's tree already in hand
 * (a definition above its call, or the
 * definition's own pre-registration), and those
 * rows reach this pass already gathered; the
 * header, which traces a pattern definition as
 * a plain one-arrow type, does not carry the
 * seat form either, so a forward bare call to a
 * pattern definition reads the same stacked
 * way under every reading this stage answers
 * to (`pick 3 4` forward is the construction
 * [pick 3, 4], answering `13 4` — not the
 * gathered call).
 * Absorption stops at a term of the reader's
 * kind L — a function term: a lambda, a
 * point-free form, a composition, the identity,
 * a name denoting a function, a partial
 * application (mouths still open), an `@`
 * lowering, or a form standing on one — and at
 * an application standing directly in the
 * segment whose head denotes a function,
 * whatever its remaining arity (its head term
 * was a function entry of its own: `f 1 g 2`
 * reads as a composition under full knowledge,
 * never as `f 1 (g 2)`; the same application
 * inside a bracket is one term, a value when
 * the call is closed). In the
 * fold such a term does not feed the open chain:
 * it composes with it, or stacks as a function
 * entry of its own. (A hole is the same stop in
 * the other direction: a fed hole is rewritten
 * by the reader as a lambda, not an argument,
 * so a chain already carrying a bare hole is
 * left as it stands too.) A name the walk is
 * inside the scope of (a parameter, a pattern
 * name, a structure field) is never a callee,
 * and a get's key is not walked (the value stage
 * reads keys literally, R26). What the
 * completion never touches: a written partial
 * application (a bare apply chain — there is no
 * construction to complete) and a complete call
 * with items stacked behind it.
 *
 * The -O3 contract (piece 11): compileProgramLlvm
 * takes an opt-level option; the default emits
 * exactly the module above. Under -O3 the
 * designer's specification holds (2026-12-10):
 * mouths do not inspect `!_` — absence is
 * described inside the conditional branching (a
 * void condition falls through, a void arm falls
 * through, an all-miss block answers `!_`), so it
 * is delivered by control flow and never needs
 * inspection at a mouth. Presence is therefore
 * born at branching (and at the other local void
 * sources: a comparison not holding, division by
 * zero, a get out of range, a char birth out of
 * range, an all-void construction) and dies at
 * mouths: an internal definition takes bare
 * values and binds them as present, a call always
 * runs with its arguments' carried values (the
 * binding law's compression is not performed, and
 * no call answers a function value, so the
 * binding-law refusal pass does not run), and a
 * call's result is claimed present at the site —
 * the callee's absence, if its branching
 * all-missed, does not cross back. Inside a body
 * the local pair machinery stands exactly as
 * above — branch rows test locally-born
 * presence, `|` rescues on it, arithmetic
 * survives on it, constructions drop on it —
 * because that machinery is the branching
 * delivering absence; what -O3 removes is only
 * presence crossing a mouth. A comparison's
 * truth is the plain icmp on the carried
 * operands, with no operand-presence fold: a
 * void operand is a possibly-void value consumed
 * without branching, outside the contract. The
 * surface keeps its pair shape — value
 * definitions, memo getters, the entry — and
 * the surface presence bit is produced by the
 * getter body's own branching and local
 * machinery, so a void program result computed
 * there still answers `!_` exactly as at the
 * default level; absence forwarded across a
 * mouth to the surface is the contract's
 * divergence, pinned loud in the tests, never
 * hidden. This is piece 9's erasure in its
 * general form: not per-definition proof, but
 * the optimization tier's contract — programs
 * written branch-inclusively answer identically,
 * and behaviour that relies on mouth-level void
 * handling is outside the contract, the
 * designer's accepted trade.
 *
 * Switch lowering (piece 12): a maximal run of
 * consecutive branch rows that are equality tests
 * (`=` or `==`, the constant on either side) of
 * the same env-bound name against integer or char
 * constants is generated as a real LLVM `switch`
 * on the subject's carried value, leaving the
 * backend to pick a jump table for a dense run
 * and a decision tree for a sparse one. The
 * reading is unchanged — rows tested in order, a
 * hit row returns (the designer's switch(true),
 * piece 8); this is generation-side recognition
 * only, and every shape it cannot reproduce
 * exactly keeps the sequential emission. The
 * subject must be a name already bound in the
 * environment (a parameter or pattern name): an
 * expression subject or a value definition's name
 * is re-evaluated per row today, and hoisting it
 * would change the evaluation count silently, so
 * those rows stay sequential. Birth discipline:
 * `==` is birth-sensitive, so an `==` row joins
 * the run only where the births statically agree
 * (an Int constant against a scalar-shaped
 * subject, a char constant against a char-shaped
 * one); a mismatched `==` row — static void
 * today, its arm dead — breaks the run instead of
 * being resurrected as a case. `=` compares a
 * char and an Int by magnitude, so its rows join
 * freely between a scalar, char or unknown-shaped
 * subject and either constant; a record-shaped
 * subject stays sequential (identity against an
 * Int is the oracle's `!_`, not a pointer
 * comparison to entrench). An arm joins only
 * where it returns outright under piece 8's rule
 * (known present, or the block's last row, or
 * claim-present under -O3): a may-answer-`!_` arm
 * with rows behind it breaks the run, its
 * fall-through continuation not approximated.
 * Duplicate constants keep the first row (later
 * duplicates are unreachable once the first arm
 * returns outright); a run needs at least two
 * distinct cases. Presence: a subject whose pair
 * is not known present is guarded — the switch
 * is entered only on the subject's presence, and
 * a void subject falls straight to the run's
 * fall-through, exactly as every row's condition
 * reading void today; under -O3 presence is
 * assumed and no guard is emitted. The switch
 * default is the fall-through block, where the
 * remaining rows generate as today — a catch-all
 * row after the run is simply the next row
 * there.
 *
 * The sharpened -O3 contract (piece 13): the
 * designer sharpened the specification the same
 * night (2026-12-10): 「O3では、presenceが証明
 * されている事を仮定して、強引なコード生成を
 * 行う。」and「presenceの対について、!_ である
 * 事を条件分岐するなら、O3だけは挙動が完全に
 * 別でも良い。」— under -O3 presence is assumed
 * proven and generation is aggressive; branching
 * on being `!_` may behave completely differently.
 * This supersedes piece 11's local-machinery and
 * surface readings: every presence bit is now
 * constant-present and every presence test is
 * deleted, while VALUE computation stays exact.
 * Branching on values — a comparison row's truth,
 * a switch run's cases, and a row condition whose
 * presence is a value fact the record itself
 * carries (a get's in-range-ness, a sequence
 * name's nonemptiness: the pattern walk's
 * termination) — remains exact, generated in
 * condition position as that value test directly,
 * as piece 10 generates a comparison's truth.
 * Branching on presence — fall-through on a void
 * arm, a rescue firing, arithmetic surviving, a
 * construction dropping, the surface reporting
 * `!_`, compression — is wholly outside the
 * contract and diverges as the assumption
 * dictates: every arm returns directly, `|`
 * answers its left, arithmetic is the plain
 * operation (division the plain sdiv, a zero
 * divisor outside the contract), constructions
 * build the full record, gets and pattern
 * elements load their slot directly with no range
 * check, a comparison in value position answers
 * its carried value with the constant bit, value
 * definitions and the entry are bare like every
 * internal definition (a void program result
 * prints its carried value, not `!_`), and an -O3
 * module contains no `%pair` anywhere. The
 * divergence cells are pinned loud in the tests,
 * with the spec named, exactly as piece 11's
 * were; shapes that would fault under the
 * assumption (a zero divisor executed, an
 * out-of-range slot read) are named there, not
 * executed.
 *
 * The -O3 null-boundary warning (2026-12-28): the
 * assumption above is placed at definition
 * boundaries — a mouth binds its argument as
 * present, a call's result is claimed present at
 * the site, a value definition's getter and the
 * entry print the carried value — and the
 * presence analysis already knows, per boundary,
 * whether the proof closes there (paramKp /
 * resultKp / valueKp over the final compiled
 * set, the same facts generation reads). Where
 * it does not close, -O3 generation proceeds
 * exactly as before (the warning never stops
 * generation and the module is byte-identical;
 * the contract is unchanged) and the result
 * carries one named warning per unproven
 * boundary, code `o3-null-boundary`, seat
 * mouth / result / value. Where the proof closes
 * at every boundary there is no warning, and the
 * presence tag is already gone from the module
 * (no %pair anywhere): proven presence needs no
 * null-avoidance branch written in the code and
 * no tag carried for it. The default level
 * carries no warnings — it places no assumption.
 * Named limits of this slice: the seats are
 * definition boundaries, so a local void source
 * inside a body (a get out of range, a rescue, a
 * comparison consumed as a value) is reported
 * only through the boundary it reaches
 * (o3-null-boundary-local-open); a pattern
 * mouth's element coverage is not its own seat
 * yet (o3-null-boundary-pattern-seat-open); a
 * counted call's site proof does not silence the
 * callee's result seat, whose generation still
 * assumes in general; skipped definitions place
 * no assumption and warn nothing; hidden
 * (desugared) definitions are not boundaries the
 * writer wrote and warn nothing. Surfacing the
 * warning in the editor (the LSP seat warnings'
 * road) and any stronger strength (stopping
 * generation) are the designer's call, not this
 * slice's.
 *
 * Aliasing metadata (piece 14): the snapshot
 * discipline, stated to the backend. Records are
 * immutable after construction — every heap store
 * in this stage targets a fresh bump allocation
 * that has not escaped, and nothing writes through
 * a mouth — but a record travels as an i64, so no
 * mouth can carry a pointer attribute (the
 * Rust-&mut-noalias form has nothing to attach
 * to), and the backend cannot see the discipline
 * through the inttoptr: it versions copy loops
 * with a runtime overlap check. What is provable
 * is therefore encoded at the accesses, each fact
 * true under the semantics at the default level
 * (this is O2-tier work; -O3 emits the same
 * metadata, its licence covering the shapes where
 * a direct load reads a non-record): a copy loop's
 * destination is a fresh allocation made after
 * the source record exists, and the heap-list
 * allocator never hands out live memory (release
 * frees only provably unreachable nodes), so the
 * two are disjoint — one alias scope
 * per copy site, source loads `!noalias`,
 * destination stores `!alias.scope`, no claim
 * between sites (a later copy's source may be an
 * earlier copy's destination); every record base
 * and slot is 8-aligned (align-16 area, 8-byte
 * allocation multiples, 8-byte stride), so heap
 * loads and stores carry `align 8`; and a length
 * slot is stored once, at construction, with a
 * count that is nonnegative by construction, so a
 * length load carries `!range [0, 2^63)`. Surveyed
 * and not emitted: a noalias-return allocator
 * function (clang inlines it and the attribute
 * does not reach the copy loop — measured), a
 * memcpy intrinsic in place of the loops (same
 * disjointness, but a generation change, not
 * metadata), `!invariant.load` (a record is
 * written during construction, possibly in the
 * activation that later loads it), and TBAA
 * length-vs-element (true, but the copy scopes
 * already cover the hot dependency).
 *
 * Composition and point-free forms (piece 15):
 * a statically known composition is a static
 * pipeline — the notation is itself the name, so
 * no function object is generated. Composition,
 * alias, partial-application, point-free and
 * identity definitions desugar to synthetic
 * lambda definitions whose bodies are the direct
 * pipeline (captures snapshot into hidden
 * memoized value definitions), and calls expand
 * the chain at the call site where the binding
 * law allows: alias and partial calls always,
 * composition / point-free / identity calls only
 * at a known-present input, because compression
 * happens at the composed mouth before any stage
 * runs — expanding at a may-void input would run
 * the first stage on void and answer differently
 * (measured). Presence, shape, binding-law,
 * switch lowering and bare-twin / -O3 generation
 * then see ordinary calls and infix trees. A
 * pipeline whose intermediate stage may answer
 * void may itself answer the next stage's
 * function value; generation answers the void
 * pair on that path, and callers that would
 * observe the function inside the program are
 * refused by the binding-law pass. Named
 * refusals: mapping point-free forms beyond
 * the affine [+ k,] / [* k,] admission (the
 * comp-fusion piece, whose composition of maps
 * fuses into one map loop), a
 * composition stage whose arity is not one, a
 * partial capture that may be void, and function
 * forms stored as values.
 *
 * Range analysis and the shared subtraction
 * (piece 16): an interval over i64 for every
 * mouth and result — the value whenever present
 * — derived by fixpoint over the compiled
 * definitions, widening on thresholds drawn from
 * the program's literals so a loop invariant like
 * the W3 step's x in [0, 2K) is landed on, not
 * widened away. Every rule errs to the full
 * range: an unreached mouth, a compressing call,
 * a pattern name, a get, wrapping bounds. The
 * one consumer: a branch row comparing a
 * known-present mouth x against a literal K,
 * where the interval proves x-K cannot overflow,
 * computes the difference once and tests it
 * against 0 — exactly the comparison under the
 * proof, and the subtraction's flag is the test,
 * where comparing the unmodified x and
 * subtracting in the arm costs a separate
 * compare (measured: the W3 step's 4 instructions
 * become 3; nsw neither folds nor survives the
 * shared form, so no nsw is emitted). An exact
 * `x - K` later in the body reuses the
 * difference. Unproven sites emit as before,
 * byte for byte, at either opt level.
 *
 * Outside this piece's slice, each with its skip
 * reason below: UInt and
 * address literals, structures,
 * mapping point-free forms beyond the affine
 * admission, multi-mouth
 * composition stages, partial captures that may
 * be void, delays and closures (`$` / `@`,
 * function values — including a call a void
 * argument may leave partially applied, where
 * the resulting function value would be observed
 * inside the program (bound into a call's mouth,
 * or answered by a function definition), and
 * function forms stored as values), parameter
 * defaults,
 * inputs and `#` outputs, and
 * the GiB-scale memory layout (the runtime assets
 * still use a small fixed stack).
 */

import { PLAIN_TWO_ARG, RANGE_FAMILY, readProgram } from "./syntax.js";
import { expandLoopRows, staticCountOf } from "./expand.js";
import type { BlockBody, HeaderSig, ParamRow, PatternElem, ReadRow, Tree } from "./syntax.js";

export interface LlvmSkippedDef {
  readonly name: string;
  readonly reason: string;
}

/** One -O3 null-boundary warning: a definition
 *  boundary where presence is not proven and the
 *  -O3 contract's assumption is placed instead.
 *  Generation is not stopped and the module is
 *  unchanged; the warning names the seat so the
 *  assumption is never silent. */
export interface LlvmWarning {
  readonly code: "o3-null-boundary";
  /** The definition whose boundary it is. */
  readonly def: string;
  /** mouth: an argument may arrive `!_` and is
   *  bound as present. result: the function may
   *  answer `!_` and the call site claims it
   *  present. value: the value definition may
   *  answer `!_` and the surface prints its
   *  carried value. */
  readonly seat: "mouth" | "result" | "value";
  /** The mouth index, for seat "mouth". */
  readonly mouth?: number;
  readonly message: string;
}

/** The machine the module is generated for. The
 *  module body is the same for all three; only the
 *  header's target triple / datalayout lines (and
 *  the runtime assets a host links) differ. */
export type LlvmTarget = "riscv64" | "x86-64" | "aarch64";

/** The optimization level. "O0" is the default
 *  module: pair convention, binding law, presence
 *  proofs. "O3" is the designer's specification
 *  (pieces 11 and 13): presence is assumed proven
 *  and generation is aggressive — every definition
 *  is bare, every presence bit constant-present,
 *  every presence test deleted, value computation
 *  exact, and branching on being `!_` wholly
 *  outside the contract. */
export type LlvmOptLevel = "O0" | "O3";

export interface LlvmCompileResult {
  /** The module's LLVM IR text. */
  readonly ir: string;
  /** The definitions compiled, in source order. */
  readonly compiled: readonly string[];
  /** The compiled value definitions (the ones the
   *  entry evaluates and prints), in source order. */
  readonly values: readonly string[];
  /** Mouth counts of the compiled function
   *  definitions. */
  readonly arities: Readonly<Record<string, number>>;
  readonly skipped: readonly LlvmSkippedDef[];
  /** The -O3 null-boundary warnings (empty at the
   *  default level, and empty under -O3 where
   *  presence is proven at every boundary). */
  readonly warnings: readonly LlvmWarning[];
}

const I64_MIN = -(2n ** 63n);
const I64_MAX = 2n ** 63n - 1n;

/** One mouth of a function definition: what one
 *  argument binds. A name mouth binds the argument
 *  whole; a pattern mouth (piece 7) takes it apart
 *  by its bracket pattern — the bracket-function
 *  form is a single pattern mouth, and a bracket
 *  seat or bracket row among name mouths is one
 *  pattern mouth among them. */
type Mouth =
  | { readonly kind: "name"; readonly name: string }
  | { readonly kind: "pattern"; readonly elems: readonly PatternElem[] };

interface Def {
  readonly name: string;
  readonly fn: boolean;
  /** Every name the parameters bind, flattened —
   *  a pattern mouth contributes its pattern's
   *  names. */
  readonly params: readonly string[];
  /** The mouths, one per argument: arity is the
   *  mouth count, not the name count. */
  readonly mouths: readonly Mouth[];
  /** How the mouths were written: a plain lambda
   *  (names only), the rows/seats form (either may
   *  carry bracket mouths), or the bracket-function
   *  form (one pattern mouth). The R35 spread
   *  reading differs between the plain form (a
   *  sequence spreads only onto an untouched
   *  function) and the rows form (it spreads over
   *  the open name rows), so the distinction is
   *  kept. */
  readonly form: "plain" | "rows" | "pattern";
  readonly body: Tree | BlockBody;
  readonly hidden?: boolean;
  readonly staticFn?: boolean;
  /** Composition fusion (comp-fusion piece): a
   *  mapping point-free definition [+ k,] / [* k,]
   *  (or a composition of such maps, fused into
   *  one affine element operation) desugared to a
   *  one-mouth lambda whose body is the scalar
   *  affine reading; over a vessel mouth the
   *  generation is one map loop (genMapWalk), so
   *  a composition of maps allocates no
   *  intermediate record. */
  readonly mapAffine?: { readonly mul: bigint; readonly add: bigint } | undefined;
  readonly deps: Set<string>;
  reason: string | undefined;
}

/** The names a pattern binds, in order. */
function patternNamesOf(elems: readonly PatternElem[]): string[] {
  const out: string[] = [];
  for (const e of elems) {
    if (e.type === "bracket") out.push(...patternNamesOf(e.elems));
    else out.push(e.name);
  }
  return out;
}

/** A lambda tree's mouths, in order. */
function mouthsOf(tree: Extract<Tree, { type: "lambda" }>): readonly Mouth[] {
  if (tree.pattern !== undefined) {
    return [{ kind: "pattern", elems: tree.pattern }];
  }
  const rows: readonly ParamRow[] | undefined = tree.rows ?? tree.seats;
  if (rows !== undefined) {
    return rows.map((row) =>
      row.type === "name"
        ? ({ kind: "name", name: row.name } as Mouth)
        : ({ kind: "pattern", elems: row.elems } as Mouth),
    );
  }
  return tree.params.map((name) => ({ kind: "name", name }) as Mouth);
}

/* ------------------------------------------------------------------ */
/* Row-level calls (piece 8): complete the constructions a partial     */
/* fold left behind into the apply chains the full-knowledge fold      */
/* builds — see the file header for the reading and its guards.        */
/* ------------------------------------------------------------------ */

function completeRowCalls(rows: readonly ReadRow[]): readonly ReadRow[] {
  const firstTree = new Map<string, Tree>();
  for (const r of rows) {
    if (r.type === "define" && !firstTree.has(r.name)) firstTree.set(r.name, r.tree);
  }
  /** The lambda definitions (first wins): their
   *  mouth counts, and which are the
   *  bracket-function (pattern) form — those are
   *  never completed (see the file header: a
   *  forward pattern call's stacked tree is
   *  already its full-knowledge reading). */
  const callee = new Map<string, { mouths: number; pattern: boolean }>();
  for (const [name, tree] of firstTree) {
    if (tree.type === "lambda") {
      callee.set(name, { mouths: mouthsOf(tree).length, pattern: tree.pattern !== undefined });
    }
  }
  /** Whether a definition's tree denotes a
   *  function (the reader's kind L): a lambda, a
   *  point-free form or a composition, a bracket
   *  around one, or an alias of one. */
  const denotesFn = (tree: Tree, seen: Set<string>): boolean => {
    switch (tree.type) {
      case "lambda":
      case "pointfree":
      case "compose":
        return true;
      case "bracket":
        return denotesFn(tree.inner, seen);
      case "name": {
        if (seen.has(tree.text)) return false;
        const target = firstTree.get(tree.text);
        if (target === undefined) return false;
        seen.add(tree.text);
        try { return denotesFn(target, seen); } finally { seen.delete(tree.text); }
      }
      default:
        return false;
    }
  };
  const fnNames = new Set<string>();
  for (const [name, tree] of firstTree) {
    if (denotesFn(tree, new Set([name]))) fnNames.add(name);
  }
  /** The mouths a function tree still has open —
   *  the reader's remainingArity, read off the
   *  program's own definitions (the
   *  full-knowledge fold's view). Undefined for
   *  the heads whose arity cannot be counted. */
  const remainingOf = (tree: Tree, seen: Set<string>): number | undefined => {
    switch (tree.type) {
      case "lambda":
        return tree.rows !== undefined
          ? tree.rows.length
          : tree.seats !== undefined
            ? tree.seats.length
            : tree.pattern !== undefined
              ? 1
              : tree.params.length;
      case "pointfree":
        return RANGE_FAMILY.has(tree.op) || PLAIN_TWO_ARG.has(tree.op)
          ? 2 - tree.args.length
          : 1;
      case "unit":
        return 1;
      case "bracket":
        return remainingOf(tree.inner, seen);
      case "name": {
        if (seen.has(tree.text)) return undefined;
        const target = firstTree.get(tree.text);
        if (target === undefined) return undefined;
        seen.add(tree.text);
        try { return remainingOf(target, seen); } finally { seen.delete(tree.text); }
      }
      case "apply": {
        const head = remainingOf(tree.fn, seen);
        return head !== undefined && head >= 1 ? head - 1 : undefined;
      }
      case "compose":
        return tree.stages.length > 0
          ? remainingOf(tree.stages[0] as Tree, seen)
          : undefined;
      case "marked":
        return tree.marks.includes("$") ? undefined : remainingOf(tree.core, seen);
      default:
        return undefined;
    }
  };
  /** A term of the reader's kind L — a function
   *  term, which the fold does not feed an open
   *  call chain (it composes with the chain, or
   *  stacks as a function entry of its own): a
   *  lambda, a point-free form, a composition,
   *  the identity, a name denoting a function, a
   *  partial application (mouths still open), an
   *  `@` lowering, or a form standing on one.
   *  The reader's kindOf, mirrored over the
   *  program's definitions; a name bound in the
   *  walk's scope is a value term, as the
   *  compiled stages read it. (A get's birth
   *  kind is the one case not mirrored: a gotten
   *  function is outside this slice either way,
   *  and the binding-law pass refuses it where
   *  it would be bound.)
   *
   *  One case is read by position, not content:
   *  an application standing DIRECTLY in the
   *  segment (entry = true) whose head denotes
   *  a function was a function entry of its own
   *  in the fold — its head term composed or
   *  stacked, and no earlier chain absorbed it —
   *  whatever its remaining arity: the row
   *  `f 1 g 2` reads as a composition under full
   *  knowledge, never as `f 1 (g 2)`. The same
   *  application inside a bracket is one term,
   *  whose kind is its content's (a closed call
   *  is a value), as the fold reads `(g 2)`. */
  const kindL = (tree: Tree, locals: ReadonlySet<string>, entry: boolean): boolean => {
    switch (tree.type) {
      case "lambda":
      case "pointfree":
      case "compose":
      case "unit":
        return true;
      case "bracket":
        return kindL(tree.inner, locals, false);
      case "name":
        return !locals.has(tree.text) && fnNames.has(tree.text);
      case "marked":
        if (tree.marks[0] === "@") return true;
        return tree.marks.includes("$") ? false : kindL(tree.core, locals, false);
      case "infix":
        return tree.op === "&" || tree.op === "|" || tree.op === ";"
          ? kindL(tree.left, locals, false) || kindL(tree.right, locals, false)
          : false;
      case "product":
        return tree.items.some((item) => kindL(item, locals, false));
      case "apply": {
        let head: Tree = tree;
        while (head.type === "apply") head = head.fn;
        if (head.type === "name" && locals.has(head.text)) return false;
        if (entry) {
          return head.type === "name"
            ? fnNames.has(head.text)
            : head.type === "bracket" ||
                head.type === "lambda" ||
                head.type === "pointfree" ||
                head.type === "compose";
        }
        const left = remainingOf(tree, new Set());
        return left !== undefined && left > 0;
      }
      default:
        return false;
    }
  };
  /** The apply chain a tree is, unrolled: its
   *  head and its arguments in order. A tree
   *  that is not an application unrolls to
   *  itself with no arguments. */
  const unroll = (tree: Tree): { head: Tree; args: Tree[] } => {
    const args: Tree[] = [];
    let head: Tree = tree;
    while (head.type === "apply") {
      args.unshift(head.arg);
      head = head.fn;
    }
    return { head, args };
  };
  /** Complete the constructions among one
   *  segment's items, left to right: an item
   *  that is a partial application of a
   *  definition absorbs the items the fold
   *  would have fed it. */
  const completeItems = (
    items: readonly Tree[],
    locals: ReadonlySet<string>,
  ): { items: Tree[]; fired: boolean } => {
    const out: Tree[] = [];
    let fired = false;
    let i = 0;
    while (i < items.length) {
      const item = items[i] as Tree;
      const { head, args } = unroll(item);
      const info =
        head.type === "name" && !locals.has(head.text) ? callee.get(head.text) : undefined;
      if (
        info !== undefined &&
        !info.pattern &&
        args.length >= 1 &&
        args.every((a) => a.type !== "unit")
      ) {
        if (args.length < info.mouths) {
          const fed: Tree[] = [...args];
          let j = i + 1;
          while (fed.length < info.mouths && j < items.length) {
            const next = items[j] as Tree;
            if (kindL(next, locals, true)) break;
            fed.push(next);
            j += 1;
          }
          if (fed.length > args.length) {
            let chain: Tree = head;
            for (const a of fed) chain = { type: "apply", fn: chain, arg: a };
            out.push(chain);
            fired = true;
            i = j;
            continue;
          }
        }
      }
      out.push(item);
      i += 1;
    }
    return { items: out, fired };
  };

  function walkBody(body: Tree | BlockBody, locals: ReadonlySet<string>): Tree | BlockBody {
    if (body.type !== "block") return walk(body, locals);
    return {
      type: "block",
      rows: body.rows.map((row) => {
        if (row.type === "row") return { ...row, tree: walk(row.tree, locals) };
        return {
          ...row,
          cond: walk(row.cond, locals),
          value:
            row.value.type === "block"
              ? (walkBody(row.value, locals) as BlockBody)
              : walk(row.value, locals),
        };
      }),
    };
  }

  function walk(tree: Tree, locals: ReadonlySet<string>): Tree {
    switch (tree.type) {
      case "construct": {
        const items = tree.items.map((item) => walk(item, locals));
        const done = completeItems(items, locals);
        return done.fired && done.items.length === 1
          ? (done.items[0] as Tree)
          : { type: "construct", items: done.items };
      }
      case "product":
        return { type: "product", items: tree.items.map((item) => walk(item, locals)) };
      case "apply":
        return { type: "apply", fn: walk(tree.fn, locals), arg: walk(tree.arg, locals) };
      case "bracket":
        return { type: "bracket", inner: walk(tree.inner, locals) };
      case "infix":
        // A get's key is read literally (R26),
        // never as a value: it is not walked.
        return tree.op === "'"
          ? { ...tree, left: walk(tree.left, locals) }
          : { ...tree, left: walk(tree.left, locals), right: walk(tree.right, locals) };
      case "compose":
        return { type: "compose", stages: tree.stages.map((s) => walk(s, locals)) };
      case "pointfree":
        return { ...tree, args: tree.args.map((a) => walk(a, locals)) };
      case "marked":
        return { ...tree, core: walk(tree.core, locals) };
      case "struct": {
        const inner = new Set([...locals, ...tree.fields.map((f) => f.name)]);
        return {
          ...tree,
          fields: tree.fields.map((f) => ({ ...f, value: walk(f.value, inner) })),
          ...(tree.spread !== undefined ? { spread: walk(tree.spread, locals) } : {}),
        };
      }
      case "lambda": {
        const inner = new Set([...locals, ...tree.params]);
        const rowsOf = tree.rows ?? tree.seats;
        if (rowsOf !== undefined) {
          for (const row of rowsOf) {
            if (row.type === "bracket") for (const n of patternNamesOf(row.elems)) inner.add(n);
          }
        }
        if (tree.pattern !== undefined) {
          for (const n of patternNamesOf(tree.pattern)) inner.add(n);
        }
        const withBody: Tree = { ...tree, body: walkBody(tree.body, inner) };
        if (tree.rows !== undefined) {
          return {
            ...withBody,
            rows: tree.rows.map((row) =>
              row.type === "name" && row.default !== undefined
                ? { ...row, default: walk(row.default, inner) }
                : row,
            ),
          } as Tree;
        }
        return withBody;
      }
      default:
        return tree;
    }
  }

  return rows.map((r) => ({ ...r, tree: walk(r.tree, new Set()) }));
}


/* ------------------------------------------------------------------ */
/* Composition and point-free forms (piece 15): statically-known       */
/* function forms are desugared to synthetic lambda definitions and    */
/* direct call pipelines before row-call completion. The designer's    */
/* principle is that point-free notation is itself the name: no        */
/* closure object and no indirect call is generated for a static       */
/* composition. Presence, shape, binding-law, switch and -O3 passes    */
/* therefore see through the pipeline exactly as through a named       */
/* chain. Captures in a definition are snapshotted once through a      */
/* hidden memoized value definition (literal/name captures already     */
/* are that snapshot); a partial capture that may be void is refused,  */
/* because binding-law compression means it did not statically drop    */
/* a mouth. Composition stages admitted here each take one mouth; a    */
/* multi-mouth stage would leave a partial intermediate, so it is      */
/* refused by name rather than approximated. Mapping point-free forms  */
/* likewise stay named refusals in this piece: they need a sequence    */
/* walker, not a direct pipeline.                                      */
/* ------------------------------------------------------------------ */

interface StaticFnRefusal {
  readonly reason: string;
  readonly arity?: number;
}

interface DesugaredRows {
  readonly rows: readonly ReadRow[];
  readonly refusals: ReadonlyMap<string, StaticFnRefusal>;
  readonly hidden: ReadonlySet<string>;
  readonly staticNames: ReadonlySet<string>;
  readonly mapAffine: ReadonlyMap<string, { readonly mul: bigint; readonly add: bigint }>;
}

function desugarStaticFunctions(rows: readonly ReadRow[]): DesugaredRows {
  const firstTree = new Map<string, Tree>();
  for (const r of rows) {
    if (r.type === "define" && !firstTree.has(r.name)) firstTree.set(r.name, r.tree);
  }
  const usedNames = new Set<string>(firstTree.keys());
  for (const r of rows) collectTreeNames(r.tree, usedNames);
  let freshId = 0;
  const freshName = (base: string): string => {
    let name = `__sign_${base}_${freshId++}`;
    while (usedNames.has(name)) name = `__sign_${base}_${freshId++}`;
    usedNames.add(name);
    return name;
  };
  const hiddenRows: ReadRow[] = [];
  const hidden = new Set<string>();

  const unwrap = (tree: Tree): Tree => {
    let t = tree;
    for (;;) {
      if (t.type === "bracket") t = t.inner;
      else if (t.type === "marked" && t.marks.length === 1 && t.marks[0] === "#") t = t.core;
      else return t;
    }
  };
  const isMap = (tree: Tree): boolean => {
    const t = tree.type === "bracket" ? tree.inner : tree;
    return t.type === "marked" && t.marks.includes(",map");
  };
  // Composition fusion: a mapping point-free form
  // with one literal capture under + or * is an
  // affine element operation x |-> mul*x + add.
  const mapAffineOf = (tree: Tree): { mul: bigint; add: bigint } | undefined => {
    const t = tree.type === "bracket" ? tree.inner : tree;
    if (t.type !== "marked" || !t.marks.includes(",map")) return undefined;
    const core = t.core;
    if (core.type !== "pointfree" || core.args.length !== 1) return undefined;
    if (core.op !== "+" && core.op !== "*") return undefined;
    const lit = literalScalarValue(unbracket(core.args[0] as Tree));
    if (lit === undefined) return undefined;
    return core.op === "+" ? { mul: 1n, add: lit } : { mul: lit, add: 0n };
  };
  const affineBody = (param: string, aff: { mul: bigint; add: bigint }): Tree => {
    const x: Tree = { type: "name", text: param };
    const lit = (v: bigint): Tree => ({ type: "literal", text: v.toString() });
    if (aff.mul === 1n) return aff.add === 0n ? x : { type: "infix", op: "+", opName: "+", left: x, right: lit(aff.add) };
    const scaled: Tree = { type: "infix", op: "*", opName: "*", left: x, right: lit(aff.mul) };
    return aff.add === 0n ? scaled : { type: "infix", op: "+", opName: "+", left: scaled, right: lit(aff.add) };
  };
  const mapAffine = new Map<string, { mul: bigint; add: bigint }>();
  const mapDefAffine = new Map<string, { mul: bigint; add: bigint }>();
  for (const [name, tree] of firstTree) {
    const aff = mapAffineOf(tree);
    if (aff !== undefined) mapDefAffine.set(name, aff);
  }
  const stageMapAffine = (stage: Tree): { mul: bigint; add: bigint } | undefined => {
    const inline = mapAffineOf(stage);
    if (inline !== undefined) return inline;
    const t = unwrap(stage);
    return t.type === "name" ? mapDefAffine.get(t.text) : undefined;
  };
  const fuseMaps = (stages: readonly Tree[]): { mul: bigint; add: bigint } | undefined => {
    let acc = { mul: 1n, add: 0n };
    for (const stage of stages) {
      const aff = stageMapAffine(stage);
      if (aff === undefined) return undefined;
      acc = { mul: acc.mul * aff.mul, add: acc.add * aff.mul + aff.add };
    }
    return acc;
  };
  const hoistMap = (aff: { mul: bigint; add: bigint }, input: Tree): Tree => {
    const param = freshName("arg");
    const name = freshName("map");
    hidden.add(name);
    mapAffine.set(name, aff);
    hiddenRows.push({
      type: "define", line: 0, text: `${name}:`, name,
      tree: { type: "lambda", params: [param], body: affineBody(param, aff) }, kind: "L",
    });
    return { type: "apply", fn: { type: "name", text: name }, arg: input };
  };
  const unroll = (tree: Tree): { head: Tree; args: Tree[] } => {
    const args: Tree[] = [];
    let head: Tree = tree;
    while (head.type === "apply") {
      args.unshift(head.arg);
      head = head.fn;
    }
    return { head, args };
  };

  // Arity derivation by rounds. A composition is
  // admitted only when every stage is known to
  // take exactly one mouth (a self-stage is the
  // one cyclic case whose arity the composition
  // itself fixes at one, when another stage
  // already proves the pipeline's shape).
  const arity = new Map<string, number>();
  for (const [name, tree] of firstTree) {
    const t = unwrap(tree);
    if (t.type === "lambda") arity.set(name, mouthsOf(t).length);
    else if (t.type === "pointfree" || t.type === "unit" || isMap(tree)) arity.set(name, 1);
  }
  const stageArity = (tree: Tree, selfName?: string): number | undefined => {
    const t = unwrap(tree);
    switch (t.type) {
      case "unit":
      case "pointfree":
        return 1;
      case "name":
        return arity.get(t.text) ?? (t.text === selfName ? 1 : undefined);
      case "compose":
        return t.stages.every((s) => stageArity(s, selfName) === 1) ? 1 : undefined;
      case "apply": {
        const { head, args } = unroll(t);
        const h = unwrap(head);
        if (h.type !== "name") return undefined;
        const target = arity.get(h.text);
        return target !== undefined && args.length < target ? target - args.length : undefined;
      }
      case "lambda":
        return mouthsOf(t).length;
      default:
        return isMap(tree) ? 1 : undefined;
    }
  };
  let grew = true;
  while (grew) {
    grew = false;
    for (const [name, tree] of firstTree) {
      if (arity.has(name)) continue;
      const t = unwrap(tree);
      let derived: number | undefined;
      if (t.type === "name") derived = arity.get(t.text);
      else if (t.type === "compose") {
        derived = t.stages.every((s) => stageArity(s, name) === 1) ? 1 : undefined;
      } else if (t.type === "apply") {
        const { head, args } = unroll(t);
        const h = unwrap(head);
        if (h.type === "name") {
          const target = arity.get(h.text);
          if (target !== undefined && args.length < target) derived = target - args.length;
        }
      }
      if (derived !== undefined) {
        arity.set(name, derived);
        grew = true;
      }
    }
  }

  const denotesFn = (tree: Tree, seen: Set<string>): boolean => {
    const t = unwrap(tree);
    switch (t.type) {
      case "lambda":
      case "pointfree":
      case "unit":
      case "compose":
        return true;
      case "name": {
        if (arity.has(t.text)) return true;
        if (seen.has(t.text)) return false;
        const target = firstTree.get(t.text);
        if (target === undefined) return false;
        seen.add(t.text);
        try { return denotesFn(target, seen); } finally { seen.delete(t.text); }
      }
      case "apply": {
        const { head, args } = unroll(t);
        const h = unwrap(head);
        return h.type === "name" && arity.has(h.text) && args.length < (arity.get(h.text) as number);
      }
      default:
        return isMap(tree);
    }
  };

  const knownPresentCapture = (tree: Tree, seen: Set<string> = new Set()): boolean => {
    const t = unwrap(tree);
    switch (t.type) {
      case "literal":
      case "unit":
        return literalReason(t.type === "literal" ? t.text : "0") === undefined;
      case "construct":
        return t.items.length > 0 && t.items.every((i) => knownPresentCapture(i, seen));
      case "name": {
        if (seen.has(t.text) || arity.has(t.text)) return false;
        const target = firstTree.get(t.text);
        if (target === undefined) return false;
        seen.add(t.text);
        try { return knownPresentCapture(target, seen); } finally { seen.delete(t.text); }
      }
      case "infix":
        if (t.op === "|") return knownPresentCapture(t.left, seen) || knownPresentCapture(t.right, seen);
        if (t.op === "+" || t.op === "-" || t.op === "*") {
          return knownPresentCapture(t.left, seen) && knownPresentCapture(t.right, seen);
        }
        if (t.op === "/") {
          const d = unwrap(t.right);
          return knownPresentCapture(t.left, seen) && d.type === "literal" && /^-?\d+$/.test(d.text) && BigInt(d.text) !== 0n;
        }
        return false;
      default:
        return false;
    }
  };

  const templates = new Map<string, { params: string[]; body: Tree; always: boolean }>();
  const expansionStack = new Set<string>();
  const subst = (tree: Tree, env: ReadonlyMap<string, Tree>): Tree => {
    switch (tree.type) {
      case "name":
        return env.get(tree.text) ?? tree;
      case "apply":
        return { type: "apply", fn: subst(tree.fn, env), arg: subst(tree.arg, env) };
      case "bracket":
        return { type: "bracket", inner: subst(tree.inner, env) };
      case "infix":
        return tree.op === "'"
          ? { ...tree, left: subst(tree.left, env) }
          : { ...tree, left: subst(tree.left, env), right: subst(tree.right, env) };
      case "construct":
        return { type: "construct", items: tree.items.map((i) => subst(i, env)) };
      case "product":
        return { type: "product", items: tree.items.map((i) => subst(i, env)) };
      default:
        return tree;
    }
  };

  const knownPresentArg = (tree: Tree, presentLocals: ReadonlySet<string>): boolean => {
    const t = unwrap(tree);
    if (t.type === "name" && presentLocals.has(t.text)) return true;
    if (knownPresentCapture(t)) return true;
    if (t.type === "construct") return t.items.length > 0 && t.items.every((i) => knownPresentArg(i, presentLocals));
    if (t.type === "infix") {
      if (t.op === "|") return knownPresentArg(t.left, presentLocals) || knownPresentArg(t.right, presentLocals);
      if (t.op === "+" || t.op === "-" || t.op === "*") {
        return knownPresentArg(t.left, presentLocals) && knownPresentArg(t.right, presentLocals);
      }
      if (t.op === "/") {
        const d = unwrap(t.right);
        return knownPresentArg(t.left, presentLocals) && d.type === "literal" && /^-?\d+$/.test(d.text) && BigInt(d.text) !== 0n;
      }
    }
    return false;
  };

  // Whether expanding a pipeline tree at a call
  // site keeps every intermediate mouth fed a
  // known-present argument. Expansion is an
  // optimization: it must never turn an admitted
  // call into a refused one, so a pipeline whose
  // intermediate stage may answer void (a named
  // stage feeding the next) stays a call to the
  // synthetic body, whose tail answers the void
  // pair on that path.
  const pipelineSafe = (tree: Tree, presentLocals: ReadonlySet<string>): boolean => {
    const t = unwrap(tree);
    switch (t.type) {
      case "apply": {
        const { args } = unroll(t);
        return args.every((a) => knownPresentArg(a, presentLocals));
      }
      case "infix":
        return pipelineSafe(t.left, presentLocals) && pipelineSafe(t.right, presentLocals);
      default:
        return true;
    }
  };

  // Rewrite applied static heads inside a body to
  // direct pipelines. Unapplied function forms are
  // left standing: stored as values, they keep
  // their named refusals at the slice check.
  const rewrite = (tree: Tree, locals: ReadonlySet<string>, presentLocals: ReadonlySet<string> = new Set(), selfName?: string): Tree => {
    switch (tree.type) {
      case "apply": {
        const { head, args } = unroll(tree);
        const h = unwrap(head);
        const rewrittenArgs = args.map((a) => rewrite(a, locals, presentLocals, selfName));
        if (args.length === 1 && isMap(head)) {
          const aff = mapAffineOf(head);
          if (aff !== undefined) return hoistMap(aff, rewrittenArgs[0] as Tree);
        }
        if (h.type === "compose" && args.length === 1) {
          const fused = fuseMaps(h.stages);
          if (fused !== undefined) return hoistMap(fused, rewrittenArgs[0] as Tree);
        }
        if (h.type === "compose" && args.length === 1 && knownPresentArg(rewrittenArgs[0] as Tree, presentLocals)) {
          const piped = pipeline(h.stages, rewrittenArgs[0] as Tree, locals, false);
          const lastStage = unwrap(h.stages[h.stages.length - 1] as Tree);
          const selfTail = selfName !== undefined && lastStage.type === "name" && lastStage.text === selfName;
          if (piped !== undefined && (pipelineSafe(piped, presentLocals) || selfTail)) return piped;
          if (piped !== undefined) {
            const hoisted = hoistPipeline(h.stages, rewrittenArgs[0] as Tree, locals);
            if (hoisted !== undefined) return hoisted;
          }
        }
        if ((h.type === "pointfree" || h.type === "unit") && args.length === 1 && knownPresentArg(rewrittenArgs[0] as Tree, presentLocals)) {
          const staged = stageTree(h, rewrittenArgs[0] as Tree, locals, false);
          if (staged !== undefined) return staged;
        }
        if (h.type === "apply") {
          const inner = unroll(h);
          const ih = unwrap(inner.head);
          if (ih.type === "name" && !locals.has(ih.text)) {
            const target = arity.get(ih.text);
            const captures = inner.args.map((a) => rewrite(a, locals, presentLocals, selfName));
            if (target !== undefined && captures.length + rewrittenArgs.length === target) {
              let call: Tree = { type: "name", text: ih.text };
              for (const a of [...captures, ...rewrittenArgs]) call = { type: "apply", fn: call, arg: a };
              return call;
            }
          }
        }
        if (
          h.type === "name" &&
          !locals.has(h.text) &&
          templates.has(h.text) &&
          !expansionStack.has(h.text)
        ) {
          const template = templates.get(h.text) as { params: string[]; body: Tree; always: boolean };
          if (
            rewrittenArgs.length === template.params.length &&
            (template.always ||
              (rewrittenArgs.every((a) => knownPresentArg(a, presentLocals)) &&
                pipelineSafe(template.body, new Set(template.params))))
          ) {
            const env = new Map(template.params.map((p, i) => [p, rewrittenArgs[i] as Tree] as const));
            expansionStack.add(h.text);
            try {
              return rewrite(subst(template.body, env), locals, presentLocals, selfName);
            } finally {
              expansionStack.delete(h.text);
            }
          }
        }
        let call: Tree = rewrite(head, locals, presentLocals, selfName);
        for (const a of rewrittenArgs) call = { type: "apply", fn: call, arg: a };
        return call;
      }
      case "bracket":
        return { type: "bracket", inner: rewrite(tree.inner, locals, presentLocals, selfName) };
      case "infix":
        return tree.op === "'"
          ? { ...tree, left: rewrite(tree.left, locals, presentLocals, selfName) }
          : { ...tree, left: rewrite(tree.left, locals, presentLocals, selfName), right: rewrite(tree.right, locals, presentLocals, selfName) };
      case "construct":
        return { type: "construct", items: tree.items.map((i) => rewrite(i, locals, presentLocals, selfName)) };
      case "product":
        return { type: "product", items: tree.items.map((i) => rewrite(i, locals, presentLocals, selfName)) };
      case "compose":
        return { type: "compose", stages: tree.stages.map((s) => rewrite(s, locals, presentLocals, selfName)) };
      case "pointfree":
        return { ...tree, args: tree.args.map((a) => rewrite(a, locals, presentLocals, selfName)) };
      case "marked":
        return { ...tree, core: rewrite(tree.core, locals) };
      case "struct": {
        const inner = new Set([...locals, ...tree.fields.map((f) => f.name)]);
        return {
          ...tree,
          fields: tree.fields.map((f) => ({ ...f, value: rewrite(f.value, inner, presentLocals, selfName) })),
          ...(tree.spread !== undefined ? { spread: rewrite(tree.spread, locals, presentLocals, selfName) } : {}),
        };
      }
      case "lambda": {
        const inner = new Set([...locals, ...tree.params]);
        const rowsOf = tree.rows ?? tree.seats;
        if (rowsOf !== undefined) {
          for (const row of rowsOf) {
            if (row.type === "bracket") for (const n of patternNamesOf(row.elems)) inner.add(n);
          }
        }
        if (tree.pattern !== undefined) for (const n of patternNamesOf(tree.pattern)) inner.add(n);
        const present = new Set<string>();
        if (tree.pattern === undefined) {
          const rowsOf2 = tree.rows ?? tree.seats;
          if (rowsOf2 === undefined) for (const n of tree.params) present.add(n);
          else for (const row of rowsOf2) if (row.type === "name") present.add(row.name);
        }
        return { ...tree, body: rewriteBody(tree.body, inner, present) };
      }
      default:
        return tree;
    }
  };
  const rewriteBody = (body: Tree | BlockBody, locals: ReadonlySet<string>, presentLocals: ReadonlySet<string> = new Set(), selfName?: string): Tree | BlockBody => {
    if (body.type !== "block") return rewrite(body, locals, presentLocals, selfName);
    return {
      type: "block",
      rows: body.rows.map((row) =>
        row.type === "row"
          ? { ...row, tree: rewrite(row.tree, locals, presentLocals, selfName) }
          : {
              ...row,
              cond: rewrite(row.cond, locals, presentLocals, selfName),
              value: row.value.type === "block" ? (rewriteBody(row.value, locals, presentLocals, selfName) as BlockBody) : rewrite(row.value, locals, presentLocals, selfName),
            },
      ),
    };
  };

  // Snapshot a definition's capture once. A literal
  // or a value definition's name already is the
  // snapshot; anything else is hoisted into a
  // hidden memoized value definition.
  const snapshot = (tree: Tree): Tree => {
    const t = unwrap(tree);
    if (t.type === "literal" || t.type === "unit") return tree;
    if (t.type === "name" && !arity.has(t.text) && firstTree.has(t.text)) return tree;
    const name = freshName("capture");
    hidden.add(name);
    hiddenRows.push({
      type: "define",
      line: 0,
      text: `${name}:`,
      name,
      tree: rewrite(tree, new Set()),
      kind: "A",
    });
    return { type: "name", text: name };
  };

  const stageTree = (
    stage: Tree,
    input: Tree,
    locals: ReadonlySet<string>,
    closed: boolean,
    selfName?: string,
  ): Tree | undefined => {
    const t = unwrap(stage);
    switch (t.type) {
      case "unit":
        return input;
      case "pointfree": {
        if (t.args.length > 1) return undefined;
        if (t.args.length === 0) return input;
        const capture = closed ? snapshot(t.args[0] as Tree) : rewrite(t.args[0] as Tree, locals);
        // A unit-form point-free stage ([0 <]) carries
        // its subject; written as the infix 0 < input
        // that reading holds only while the subject is
        // not a bare literal (0 < 5 carries the left).
        // Where the input is a literal — or becomes one
        // when a call expands the pipeline — wrap it in
        // a rescue so the subject stays an expression:
        // exact at a present input, and a void input
        // still answers void through the comparison.
        const unitCapture =
          capture.type === "literal" && (capture.text === "0" || capture.text === "1");
        const subject =
          t.missing === "right" && unitCapture && ["<", "<=", ">", ">="].includes(t.op)
            ? { type: "infix", op: "|", opName: "|", left: input, right: { type: "literal", text: "0" } } as Tree
            : input;
        const left = t.missing === "left" ? input : capture;
        const right = t.missing === "left" ? capture : subject;
        return { type: "infix", op: t.op, opName: t.op, left, right };
      }
      case "name": {
        if (locals.has(t.text)) return undefined;
        if ((arity.get(t.text) ?? (t.text === selfName ? 1 : undefined)) !== 1) return undefined;
        return { type: "apply", fn: { type: "name", text: t.text }, arg: input };
      }
      case "compose":
        return pipeline(t.stages, input, locals, closed, selfName);
      case "apply": {
        const { head, args } = unroll(t);
        const h = unwrap(head);
        if (h.type !== "name" || locals.has(h.text)) return undefined;
        const target = arity.get(h.text);
        if (target === undefined || target - args.length !== 1) return undefined;
        if (closed && !args.every((a) => knownPresentCapture(a))) return undefined;
        let call: Tree = { type: "name", text: h.text };
        for (const a of args) {
          call = { type: "apply", fn: call, arg: closed ? snapshot(a) : rewrite(a, locals) };
        }
        return { type: "apply", fn: call, arg: input };
      }
      default:
        return undefined;
    }
  };
  const pipeline = (
    stages: readonly Tree[],
    input: Tree,
    locals: ReadonlySet<string>,
    closed: boolean,
    selfName?: string,
  ): Tree | undefined => {
    let current = input;
    for (const stage of stages) {
      const next = stageTree(stage, current, locals, closed, selfName);
      if (next === undefined) return undefined;
      current = next;
    }
    return current;
  };

  // An applied composition whose intermediate
  // stages may answer void cannot expand at the
  // site (the expansion would feed a possibly-
  // function value into the next mouth, where the
  // composed mouth's compression is the semantics).
  // Hoist it into a hidden static pipeline
  // definition and call that: the same direct
  // chain, judged by the same resultMayFn rules
  // as a named composed definition. Stages
  // mentioning locals cannot hoist.
  const mentionsLocal = (tree: unknown, locals: ReadonlySet<string>): boolean => {
    if (tree === null || typeof tree !== "object") return false;
    const t = tree as { type?: string; text?: string };
    if (t.type === "name" && t.text !== undefined && locals.has(t.text)) return true;
    return Object.values(tree as Record<string, unknown>).some((v) =>
      Array.isArray(v) ? v.some((i) => mentionsLocal(i, locals)) : mentionsLocal(v, locals),
    );
  };
  const hoistPipeline = (
    stages: readonly Tree[],
    input: Tree,
    locals: ReadonlySet<string>,
  ): Tree | undefined => {
    if (stages.some((s) => mentionsLocal(s, locals))) return undefined;
    const param = freshName("arg");
    const body = pipeline(stages, { type: "name", text: param }, new Set(), true);
    if (body === undefined) return undefined;
    const name = freshName("pipe");
    hidden.add(name);
    templates.set(name, { params: [param], body, always: false });
    hiddenRows.push({
      type: "define",
      line: 0,
      text: `${name}:`,
      name,
      tree: { type: "lambda", params: [param], body },
      kind: "L",
    });
    return { type: "apply", fn: { type: "name", text: name }, arg: input };
  };

  const refusals = new Map<string, StaticFnRefusal>();
  const outRows: ReadRow[] = [];
  const deferred: { index: number; make: () => ReadRow }[] = [];
  const defer = (row: ReadRow, make: () => ReadRow): void => {
    deferred.push({ index: outRows.length, make });
    outRows.push(row);
  };
  for (const r of rows) {
    if (r.type !== "define" || firstTree.get(r.name) !== r.tree) {
      if (r.type === "define") outRows.push(r);
      else defer(r, () => ({ ...r, tree: rewrite(r.tree, new Set()) }));
      continue;
    }
    const t = unwrap(r.tree);
    const lambdaOf = (params: string[], body: Tree, always = false): ReadRow => {
      templates.set(r.name, { params, body, always });
      const row: ReadRow = { ...r, kind: "L", tree: { type: "lambda", params, body } };
      defer(row, () => {
        expansionStack.add(r.name);
        try {
          return { ...row, tree: { type: "lambda", params, body: rewrite(body, new Set(params), new Set(params), r.name) } };
        } finally {
          expansionStack.delete(r.name);
        }
      });
      return row;
    };
    if (isMap(r.tree)) {
      const aff = mapAffineOf(r.tree);
      if (aff === undefined) {
        refusals.set(r.name, {
          reason: "a mapping point-free form is outside the slice (a later piece)",
          arity: 1,
        });
        outRows.push(r);
      } else {
        // Not a template: expanding the scalar body
        // at a vessel call site would be the wrong
        // reading; the call stands and genMapWalk
        // reads the mouth's shape.
        const p = freshName("arg");
        mapAffine.set(r.name, aff);
        defer({ ...r, kind: "L", tree: { type: "lambda", params: [p], body: affineBody(p, aff) } }, () => ({
          ...r, kind: "L", tree: { type: "lambda", params: [p], body: affineBody(p, aff) },
        }));
      }
      continue;
    }
    if (t.type === "lambda") {
      const locals = new Set<string>(t.params);
      const rowsOf = t.rows ?? t.seats;
      if (rowsOf !== undefined) {
        for (const row of rowsOf) {
          if (row.type === "bracket") for (const n of patternNamesOf(row.elems)) locals.add(n);
        }
      }
      if (t.pattern !== undefined) for (const n of patternNamesOf(t.pattern)) locals.add(n);
      const present = new Set<string>();
      if (t.pattern === undefined) {
        const rowsOf2 = t.rows ?? t.seats;
        if (rowsOf2 === undefined) for (const n of t.params) present.add(n);
        else for (const row of rowsOf2) if (row.type === "name") present.add(row.name);
      }
      defer(r, () => ({ ...r, tree: { ...t, body: rewriteBody(t.body, locals, present, r.name) } }));
      continue;
    }
    if (t.type === "unit" || t.type === "pointfree") {
      const p = freshName("arg");
      const body = stageTree(t, { type: "name", text: p }, new Set(), true);
      if (body === undefined) {
        refusals.set(r.name, {
          reason: "a point-free form with more than one captured argument is outside the slice (a later piece)",
          arity: 1,
        });
        outRows.push(r);
      } else {
        lambdaOf([p], body);
      }
      continue;
    }
    if (t.type === "compose") {
      const fused = fuseMaps(t.stages);
      if (fused !== undefined) {
        const p = freshName("arg");
        mapAffine.set(r.name, fused);
        defer({ ...r, kind: "L", tree: { type: "lambda", params: [p], body: affineBody(p, fused) } }, () => ({
          ...r, kind: "L", tree: { type: "lambda", params: [p], body: affineBody(p, fused) },
        }));
        continue;
      }
      const p = freshName("arg");
      const body = pipeline(t.stages, { type: "name", text: p }, new Set(), true, r.name);
      if (body === undefined) {
        const multi = t.stages.some((s) => {
          const a = stageArity(s, r.name);
          return a !== undefined && a !== 1;
        });
        const mayVoidCapture = t.stages.some((s) => {
          const st = unwrap(s);
          if (st.type !== "apply") return false;
          const { args } = unroll(st);
          return !args.every((a) => knownPresentCapture(a));
        });
        refusals.set(r.name, {
          reason: multi
            ? "a composition with a stage whose arity is not one is outside the slice (a later piece)"
            : mayVoidCapture
              ? "a partial application whose captured argument may be void is outside the slice (a later piece)"
              : "a composition with a stage outside the slice (a later piece)",
          arity: 1,
        });
        outRows.push(r);
      } else {
        lambdaOf([p], body);
      }
      continue;
    }
    if (t.type === "name" && arity.has(t.text)) {
      const params = Array.from({ length: arity.get(t.text) as number }, () => freshName("arg"));
      let call: Tree = { type: "name", text: t.text };
      for (const p of params) call = { type: "apply", fn: call, arg: { type: "name", text: p } };
      lambdaOf(params, call, true);
      continue;
    }
    if (t.type === "apply") {
      const { head, args } = unroll(t);
      const h = unwrap(head);
      if (h.type === "name" && arity.has(h.text) && args.length < (arity.get(h.text) as number)) {
        const remaining = (arity.get(h.text) as number) - args.length;
        if (!args.every((a) => knownPresentCapture(a))) {
          refusals.set(r.name, {
            reason: "a partial application whose captured argument may be void is outside the slice (a later piece)",
            arity: remaining,
          });
          outRows.push(r);
          continue;
        }
        const params = Array.from({ length: remaining }, () => freshName("arg"));
        let call: Tree = { type: "name", text: h.text };
        for (const a of args) call = { type: "apply", fn: call, arg: snapshot(a) };
        for (const p of params) call = { type: "apply", fn: call, arg: { type: "name", text: p } };
        lambdaOf(params, call, true);
        continue;
      }
    }
    if (denotesFn(r.tree, new Set([r.name]))) {
      refusals.set(r.name, {
        reason: "a cyclic or unresolved function definition is outside the slice (a later piece)",
      });
      outRows.push(r);
      continue;
    }
    defer(r, () => ({ ...r, tree: rewrite(r.tree, new Set()) }));
  }
  for (const d of deferred) outRows[d.index] = d.make();
  return { rows: [...hiddenRows, ...outRows], refusals, hidden, staticNames: new Set(templates.keys()), mapAffine };
}

/* ------------------------------------------------------------------ */
/* The slice check: a definition's own reading, then the pruning of    */
/* anything that stands on a skipped definition.                       */
/* ------------------------------------------------------------------ */

const ARITH_OPS = new Set(["+", "-", "*", "/"]);
const COMPARE_OPS = new Set(["<", ">", "<=", ">=", "=", "=="]);

/** Whether a code point is one a Char can stand
 *  for: 0..0x10FFFF outside the surrogate gap —
 *  the value stage's isCharCode, the test the
 *  char birth of `+` / `-` answers by. */
function isCharCode(n: number): boolean {
  return n >= 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff);
}

/** A `0u…` literal read as a character code, as
 *  compile.ts's charCodeOfLiteral reads it: the
 *  code and whether the spelling is signed (a
 *  signed spelling is the Int past the code, not
 *  a Char). Undefined when the spelling is not a
 *  `0u` form at all, or when no char can stand
 *  for its code. */
function charCodeOfLiteral(text: string): { code: number; signed: boolean } | undefined {
  const m = /^(-?)0u([0-9A-Fa-f]+)$/.exec(text);
  if (m === null) return undefined;
  const code = parseInt(m[2] as string, 16);
  if (!isCharCode(code)) return undefined;
  return { code, signed: (m[1] as string) === "-" };
}

function literalReason(text: string): string | undefined {
  if (/^-?\d+$/.test(text)) {
    const v = BigInt(text);
    return v < I64_MIN || v > I64_MAX ? "an Int literal outside the i64 range" : undefined;
  }
  if (text.startsWith("`")) return undefined; // a string literal: a record of chars (piece 6)
  if (text.startsWith("\\")) {
    // The `\c` spelling: the backslash and the one character it names.
    return text.length >= 2 ? undefined : "an empty char literal is outside the slice";
  }
  if (charCodeOfLiteral(text) !== undefined) return undefined; // a `0u…` char, or its signed Int
  if (/^-?0u/.test(text)) return "a 0u literal whose code point no char can stand for";
  if (text.startsWith("0r") || text.startsWith("0b")) return "a UInt literal is outside the slice (a later piece)";
  if (text.startsWith("0x")) return "an address literal is outside the slice (a later piece)";
  if (/^-?[0-9]+\.[0-9]+$/.test(text)) {
    // A float literal (double-double piece): admitted
    // where its value stands finite, as the value
    // stage reads it; past that it is refused by name.
    return Number.isFinite(Number(text)) ? undefined : "a float literal outside the finite Float range";
  }
  const frac = /^(-?[0-9]+)\/([0-9]+)$/.exec(text);
  if (frac !== null) {
    // A fraction literal: admitted in the number
    // family; a zero denominator answers !_ in
    // generation, a value past Float is refused.
    if (BigInt(frac[2] as string) === 0n) return undefined;
    const v = Number(BigInt(frac[1] as string)) / Number(BigInt(frac[2] as string));
    return Number.isFinite(v) ? undefined : "a fraction literal outside the finite Float range";
  }
  return "a literal outside the slice";
}

/** A `'` key read statically, as the value stage's
 *  readKey reads it (R26): keys are literals. A
 *  computed key is outside the slice. Ported from
 *  compile.ts's staticKey, which mirrors readKey. */
type StaticKey =
  | { readonly kind: "name"; readonly name: string }
  | { readonly kind: "pos"; readonly at: number }
  | { readonly kind: "one"; readonly at: number }
  | { readonly kind: "slice"; readonly from: number; readonly to?: number };

function staticKey(tree: Tree): StaticKey | undefined {
  const intOf = (t: Tree): number | undefined =>
    t.type === "literal" && /^-?\d+$/.test(t.text) ? Number(t.text) : undefined;
  if (tree.type === "name") return { kind: "name", name: tree.text };
  const pos = intOf(tree);
  if (pos !== undefined) return { kind: "pos", at: pos };
  if (tree.type === "marked" && tree.marks.length === 1) {
    const k = intOf(tree.core);
    if (k !== undefined && tree.marks[0] === "_~") return { kind: "slice", from: k };
    if (k !== undefined && tree.marks[0] === "~") return { kind: "one", at: k };
    return undefined;
  }
  if (tree.type === "bracket") {
    const inner = tree.inner;
    const innerPos = intOf(inner);
    if (innerPos !== undefined) return { kind: "one", at: innerPos };
    if (inner.type === "infix" && inner.op === "~") {
      const a = intOf(inner.left);
      const b = intOf(inner.right);
      return a !== undefined && b !== undefined ? { kind: "slice", from: a, to: b } : undefined;
    }
    if (inner.type === "marked") return staticKey(inner);
    return undefined;
  }
  return undefined;
}

/** A dynamic key of `'` (designer, 2026-12-11), as
 *  the reader marked it from the mouth's receiving
 *  form: `dynpos` is a bare mouth's name (a position);
 *  `dynname` is `k~` over a whole-vessel binding (a
 *  field name). Structures are outside this slice,
 *  so a dynamic name get is refused by name below;
 *  a dynamic position generates. */
function dynKey(tree: Tree): { kind: "dynpos" | "dynname"; name: string } | undefined {
  if (
    tree.type === "marked" &&
    tree.marks.length === 1 &&
    (tree.marks[0] === "dynpos" || tree.marks[0] === "dynname") &&
    tree.core.type === "name"
  ) {
    return { kind: tree.marks[0], name: tree.core.text };
  }
  return undefined;
}

/** The indices a slice keeps over a sequence of
 *  the given length, the value stage's own walk
 *  (compile.ts's sliceIndicesOf): negative bounds
 *  count from the end, a start at or past the end
 *  keeps nothing, the end is inclusive and the
 *  walk clamps in bounds, and the direction
 *  follows the positions. */
function sliceIndicesOf(length: number, from: number, to: number | undefined): number[] {
  const norm = (p: number): number => (p < 0 ? length + p : p);
  const start = norm(from);
  if (start < 0 || start >= length) return [];
  const end = to === undefined ? length - 1 : norm(to);
  const step = end >= start ? 1 : -1;
  const indices: number[] = [];
  for (let i = start; i >= 0 && i < length; i += step) {
    indices.push(i);
    if (i === end) break;
  }
  return indices;
}

function checkTree(
  tree: Tree,
  locals: ReadonlySet<string>,
  defs: ReadonlyMap<string, Def>,
  deps: Set<string>,
): string | undefined {
  switch (tree.type) {
    case "literal":
      return literalReason(tree.text);
    case "void":
    case "unit":
      return undefined;
    case "bracket":
      return checkTree(tree.inner, locals, defs, deps);
    case "name": {
      if (locals.has(tree.text)) return undefined;
      const target = defs.get(tree.text);
      if (target === undefined) return "a name outside the compiled slice";
      if (target.fn) return "a function used as a value is outside the slice (a later piece)";
      deps.add(tree.text);
      return undefined;
    }
    case "infix": {
      const op = tree.op;
      if (op === "'") {
        // A get: the target is checked as a value;
        // the key is a literal, read statically
        // (R26) — a bare name in key position is a
        // field name, never a reference, so it
        // contributes no dependency. The unit key
        // answers `!_` for every target.
        const targetReason = checkTree(tree.left, locals, defs, deps);
        if (targetReason !== undefined) return targetReason;
        if (tree.right.type === "unit") return undefined;
        const dyn = dynKey(tree.right);
        if (dyn !== undefined) {
          if (dyn.kind === "dynname") {
            return "a dynamic name get is outside the slice: structures are outside the slice (a later piece)";
          }
          return locals.has(dyn.name)
            ? undefined
            : "a dynamic position key whose mouth is not in scope (a later piece)";
        }
        return staticKey(tree.right) === undefined
          ? "a computed key of ' (a later piece)"
          : undefined;
      }
      if (!ARITH_OPS.has(op) && !COMPARE_OPS.has(op) && op !== "|") {
        return `the operator ${op} is outside the slice (a later piece)`;
      }
      return (
        checkTree(tree.left, locals, defs, deps) ?? checkTree(tree.right, locals, defs, deps)
      );
    }
    case "apply": {
      const args: Tree[] = [];
      let head: Tree = tree;
      while (head.type === "apply") {
        args.unshift(head.arg);
        head = head.fn;
      }
      if (head.type !== "name") return "a call whose head is not a name is outside the slice (a later piece)";
      if (locals.has(head.text)) return "applying a parameter is outside the slice (a later piece)";
      const target = defs.get(head.text);
      if (target === undefined) return "a name outside the compiled slice";
      if (!target.fn) return "a value definition called as a function is outside the slice";
      if (target.mouths.length !== args.length) {
        return "a call whose argument count differs from the definition's is outside the slice (a later piece)";
      }
      deps.add(head.text);
      for (const arg of args) {
        const reason = checkTree(arg, locals, defs, deps);
        if (reason !== undefined) return reason;
      }
      return undefined;
    }
    case "lambda":
      return "a nested function is outside the slice (a later piece)";
    case "struct":
      return "a structure is outside the slice (a later piece)";
    case "product":
      return "a product is outside the slice (a later piece)";
    case "construct": {
      // A sequence construction: each item is
      // checked as a value. Whether the items'
      // shapes let the construction stand is the
      // shape pass's judgment, not this one's.
      for (const item of tree.items) {
        const reason = checkTree(item, locals, defs, deps);
        if (reason !== undefined) return reason;
      }
      return undefined;
    }
    case "compose":
      return "a composition is outside the slice (a later piece)";
    case "pointfree":
      return "a point-free form is outside the slice (a later piece)";
    case "marked":
      return "a marked form outside the slice";
  }
}

function checkBody(
  body: Tree | BlockBody,
  locals: ReadonlySet<string>,
  defs: ReadonlyMap<string, Def>,
  deps: Set<string>,
): string | undefined {
  if (body.type !== "block") return checkTree(body, locals, defs, deps);
  for (const row of body.rows) {
    if (row.type === "branch") {
      const condReason = checkTree(row.cond, locals, defs, deps);
      if (condReason !== undefined) return condReason;
      if (row.value.type === "block") return "a nested block body is outside the slice (a later piece)";
      const valueReason = checkTree(row.value, locals, defs, deps);
      if (valueReason !== undefined) return valueReason;
    } else {
      const reason = checkTree(row.tree, locals, defs, deps);
      if (reason !== undefined) return reason;
    }
  }
  return undefined;
}

/** A definition's own slice reading: its shape
 *  (parameter seats, for a function) and its body.
 *  Records the definition names the body stands on
 *  into `deps`. Pattern seats are in the slice
 *  (piece 7): the bracket-function form, a bracket
 *  seat among seats, and a bracket row of the
 *  parameter block all compile, their names locals
 *  like any parameter's. A parameter default stays
 *  outside — a bracket row cannot carry one (the
 *  reader's row type has no default field on it),
 *  and a defaulted name row is refused beside
 *  bracket rows exactly as beside name rows. */
function checkDef(def: Def, tree: Tree, defs: ReadonlyMap<string, Def>): string | undefined {
  let locals: ReadonlySet<string> = new Set();
  if (tree.type === "lambda") {
    for (const row of [...(tree.rows ?? []), ...(tree.seats ?? [])]) {
      if (row.type === "name" && row.default !== undefined) {
        return "a parameter default is outside the slice (a later piece)";
      }
    }
    locals = new Set(tree.params);
  }
  // The product/spread cons walk (opt-next4):
  // exactly that shape is admitted, its body
  // generated as the backward nesting loop;
  // every other product or marked form keeps
  // the refusal below.
  if (consWalkParts(def) !== undefined) {
    def.deps.add(def.name);
    return undefined;
  }
  if (def.mapAffine !== undefined) return undefined;
  return checkBody(def.body, locals, defs, def.deps);
}

/* ------------------------------------------------------------------ */
/* Presence analysis. A pair is "known present" (kp) when the program  */
/* text alone proves its present flag is 1 whenever the expression is  */
/* evaluated. The derivation is deliberately narrow — see the file     */
/* header for the exact rules (the small cases, then function results  */
/* and counted countdown calls).                                       */
/* ------------------------------------------------------------------ */

interface PresenceInfo {
  /** Value definitions proven always present. */
  readonly valueKp: ReadonlySet<string>;
  /** Per function definition, one flag per mouth
   *  (piece 7): true when every call site in the
   *  closed program passes a kp argument for it. */
  readonly paramKp: ReadonlyMap<string, readonly boolean[]>;
  /** Functions whose result is present whenever
   *  the function is called with every argument
   *  present (piece 3, rule 1). */
  readonly resultKp: ReadonlySet<string>;
  /** Countdown-shaped functions a counted call to
   *  which — the type file's recorded count for
   *  the calling definition, the call's first
   *  argument statically that count — answers
   *  present when the remaining arguments are
   *  present (piece 3, rule 2). */
  readonly countedKp: ReadonlySet<string>;
  /** The type file's statically-determined
   *  repetition counts, against the definitions
   *  that run the repetitions. Absence of a count
   *  for a definition is no fact. */
  readonly counts: ReadonlyMap<string, number>;
  /** A tree's statically-determined count value,
   *  resolving names through the program's
   *  definitions (first definition wins). */
  readonly staticOf: (tree: Tree) => bigint | undefined;
  /** The birth claims (piece 6): whether a value
   *  is Int-born, char-born, or neither — the
   *  fact the char-born `+` / `-` presence rule
   *  and the countdown erasure's decline read. */
  readonly births: BirthInfo;
  /** Per function definition, one count per mouth
   *  (piece 7): the minimum number of items the
   *  mouth's argument holds whenever it is
   *  present, over every call site — the fact a
   *  pattern name's known-presence is read from
   *  (its position covered at every call site).
   *  A mouth no call site reaches claims an
   *  unbounded count, vacuously, as its presence
   *  flag is vacuously true. */
  readonly paramMinItems: ReadonlyMap<string, readonly number[]>;
}

const NO_PARAMS: ReadonlyMap<string, boolean> = new Map();
const NO_NAMES: ReadonlySet<string> = new Set();

function isNonzeroLiteral(tree: Tree): boolean {
  if (tree.type !== "literal") return false;
  return /^-?\d+$/.test(tree.text) && BigInt(tree.text) !== 0n;
}

/** Is this expression's value present whenever it
 *  is evaluated, under the given name facts?
 *  `params` maps the enclosing function's parameter
 *  names to their kp flags; any other name is read
 *  against the value facts. `siteDef` is the
 *  definition whose body the expression stands in
 *  — the counted-call fact is recorded against
 *  it. Conservative by construction: anything the
 *  rules do not cover — a block, a comparison, a
 *  call the facts do not prove — is not kp. */
function exprKp(
  tree: Tree | BlockBody,
  params: ReadonlyMap<string, boolean>,
  info: PresenceInfo,
  siteDef: string | undefined,
): boolean {
  switch (tree.type) {
    case "literal": {
      const frac = /^-?[0-9]+\/([0-9]+)$/.exec(tree.text);
      return frac === null || BigInt(frac[1] as string) !== 0n;
    }
    case "unit":
      return true;
    case "void":
      return false;
    case "bracket":
      return exprKp(tree.inner, params, info, siteDef);
    case "name": {
      const p = params.get(tree.text);
      return p !== undefined ? p : info.valueKp.has(tree.text);
    }
    case "infix": {
      const op = tree.op;
      if (
        (op === "+" || op === "-" || op === "*" || op === "/") &&
        birthOfTree(tree, birthResolver(info, siteDef), info.births) === "float"
      ) {
        // Float arithmetic (double-double piece):
        // a non-finite result answers !_ (the value
        // stage's attitude), so presence is a fact
        // of the values, never of the text alone.
        return false;
      }
      if (op === "+" || op === "-") {
        // A char-born `+` / `-` — exactly one char
        // side, by the birth claims — is present
        // only when the result is a code point a
        // char can stand for, a fact of the values
        // rather than the text; it is kp only when
        // both operands are literals, where the
        // outcome is decidable here. (Every other
        // birth is an Int whenever both sides are
        // present, so the standing rule holds.)
        if (birthOfTree(tree, birthResolver(info, siteDef), info.births) === "char") {
          const lv = literalScalarValue(unbracket(tree.left));
          const rv = literalScalarValue(unbracket(tree.right));
          if (lv === undefined || rv === undefined) return false;
          const n = op === "+" ? lv + rv : lv - rv;
          return n >= 0n && n <= 0x10ffffn && !(n >= 0xd800n && n <= 0xdfffn);
        }
        return exprKp(tree.left, params, info, siteDef) && exprKp(tree.right, params, info, siteDef);
      }
      if (op === "*") {
        return exprKp(tree.left, params, info, siteDef) && exprKp(tree.right, params, info, siteDef);
      }
      if (op === "/") {
        return (
          exprKp(tree.left, params, info, siteDef) &&
          exprKp(tree.right, params, info, siteDef) &&
          isNonzeroLiteral(tree.right)
        );
      }
      if (op === "|") {
        return exprKp(tree.left, params, info, siteDef) || exprKp(tree.right, params, info, siteDef);
      }
      return false; // comparisons: presence depends on truth
    }
    case "construct":
      // A construction with at least one item,
      // every item kp, answers a present record:
      // each item contributes at least one element
      // (a present sequence is nonempty), so the
      // count is at least 1 on every path.
      return (
        tree.items.length > 0 &&
        tree.items.every((it) => exprKp(it, params, info, siteDef))
      );
    case "apply": {
      // A call result is kp only under a proof.
      // Every argument must be kp first: a void
      // argument binds nothing, so the call would
      // answer the (partial) function value instead
      // of running the body — and in the positions
      // that read a function value as absent, that
      // is the void pair, not a present one.
      const args: Tree[] = [];
      let head: Tree = tree;
      while (head.type === "apply") {
        args.unshift(head.arg);
        head = head.fn;
      }
      if (head.type !== "name") return false;
      for (const a of args) {
        if (!exprKp(a, params, info, siteDef)) return false;
      }
      // Rule (1): the callee's result is proven
      // present for all-present-argument calls.
      if (info.resultKp.has(head.text)) return true;
      // Rule (2): a counted call to a countdown —
      // the type file records the count against
      // this definition, and the call's first
      // argument statically resolves to it.
      if (siteDef !== undefined && args.length > 0 && info.countedKp.has(head.text)) {
        const n = info.counts.get(siteDef);
        if (n !== undefined && info.staticOf(args[0] as Tree) === BigInt(n)) return true;
      }
      return false;
    }
    default:
      return false; // block, lambda, ...
  }
}

/** Is this body's answer present whenever the body
 *  is evaluated, under the given facts? A plain
 *  body answers its expression. A block body's
 *  answer sites are its rows, read in order: a
 *  branch row answers only when its condition is
 *  present AND its value is present — so a branch
 *  row never answers a void value, and it is a
 *  guaranteed answer exactly when both its
 *  condition and its value are kp; the first plain
 *  row answers as it comes. A block of branch rows
 *  only may answer nothing at all. */
function bodyResultKp(
  body: Tree | BlockBody,
  params: ReadonlyMap<string, boolean>,
  info: PresenceInfo,
  siteDef: string | undefined,
): boolean {
  if (body.type !== "block") return exprKp(body, params, info, siteDef);
  for (const row of body.rows) {
    if (row.type === "branch") {
      if (
        row.value.type !== "block" &&
        exprKp(row.cond, params, info, siteDef) &&
        exprKp(row.value, params, info, siteDef)
      ) {
        return true;
      }
    } else {
      return exprKp(row.tree, params, info, siteDef);
    }
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* The counted-call shape (piece 3, rule 2): a countdown function,      */
/* read strictly. The type file's own countdown reading (types.ts)     */
/* is looser — it records a number, and a wrong number there costs a   */
/* measurement, not a miscompile — but a presence proof here must      */
/* hold of the trajectory itself, so the shape is narrowed to what     */
/* the induction on the count actually walks: an exit branch testing   */
/* the first mouth against 0, and the recursion carried either by a    */
/* plain row holding the self-application (the down shape) or by a     */
/* branch row whose condition is the first mouth against 0 with `>`,   */
/* which is true at every positive turn. A plain row before the exit   */
/* branch declines the proof (it would answer before the counter is   */
/* ever tested, so the count says nothing about the answer).           */
/* ------------------------------------------------------------------ */

/** A literal count read without name resolution —
 *  the type file's own reading of the exit test
 *  and the decrement. */
function literalCount(tree: Tree): bigint | undefined {
  return staticCountOf(tree, () => undefined);
}

function unbracket(tree: Tree): Tree {
  let t = tree;
  while (t.type === "bracket") t = t.inner;
  return t;
}

/** Is this condition the countdown's exit test —
 *  the first mouth equated to a literal 0? */
function isExitCond(cond: Tree, p0: string): boolean {
  const c = unbracket(cond);
  return (
    c.type === "infix" &&
    c.op === "=" &&
    c.left.type === "name" &&
    c.left.text === p0 &&
    literalCount(c.right) === 0n
  );
}

/** Is this condition true at every positive turn
 *  of the countdown — the first mouth greater
 *  than a literal 0? */
function isPositiveCond(cond: Tree, p0: string): boolean {
  const c = unbracket(cond);
  return (
    c.type === "infix" &&
    c.op === ">" &&
    c.left.type === "name" &&
    c.left.text === p0 &&
    literalCount(c.right) === 0n
  );
}

/** When this tree is a self-application of the
 *  countdown — an application of `name` whose
 *  first argument is the first mouth decremented
 *  by a literal 1 (brackets aside on the argument,
 *  as the type file reads it) — its arguments;
 *  otherwise undefined. */
function selfCountdownCall(tree: Tree | BlockBody, name: string, p0: string): readonly Tree[] | undefined {
  if (tree.type !== "apply" && tree.type !== "bracket") return undefined;
  const args: Tree[] = [];
  let head: Tree = tree;
  while (head.type === "apply") {
    args.unshift(head.arg);
    head = head.fn;
  }
  head = unbracket(head);
  if (head.type !== "name" || head.text !== name || args.length === 0) return undefined;
  const a0 = unbracket(args[0] as Tree);
  if (
    a0.type === "infix" &&
    a0.op === "-" &&
    a0.left.type === "name" &&
    a0.left.text === p0 &&
    literalCount(a0.right) === 1n
  ) {
    return args;
  }
  return undefined;
}

/** The trajectory obligations of the counted-call
 *  fact, under the trajectory scope (every
 *  parameter of the countdown present — at a
 *  counted call the entry arguments are present by
 *  the call-site rule, and each turn's arguments
 *  are the self-application's, proven present
 *  here, so the scope is self-consistent by
 *  induction on the count): the exit row's value
 *  is kp; every plain row that can answer is kp
 *  or is the self-application with kp arguments;
 *  and some row carries the positive turns — the
 *  self-application as a plain row, or under a
 *  condition true at every positive turn. */
function countedKpHolds(def: Def, info: PresenceInfo): boolean {
  // The trajectory is read over mouth names: a
  // pattern mouth's names may be void where the
  // trajectory scope claims every parameter
  // present, so a definition with one is outside
  // the shape (piece 7).
  if (!def.fn || def.form !== "plain" || def.params.length === 0 || def.body.type !== "block") return false;
  const p0 = def.params[0] as string;
  const traj: ReadonlyMap<string, boolean> = new Map(def.params.map((p) => [p, true]));
  let exitSeen = false;
  let carried = false;
  for (const row of def.body.rows) {
    if (row.type === "branch") {
      if (!exitSeen && isExitCond(row.cond, p0)) {
        exitSeen = true;
        if (row.value.type === "block") return false;
        if (!exprKp(row.value, traj, info, def.name)) return false;
        continue;
      }
      // A branch row answers only with a present
      // value, so it needs no obligation — except
      // the one carrying the trajectory: under a
      // condition true at every positive turn, the
      // self-application's answer is the turn's
      // answer, present by induction when its
      // arguments are kp.
      if (exitSeen && !carried && isPositiveCond(row.cond, p0)) {
        const call = selfCountdownCall(row.value, def.name, p0);
        if (call !== undefined) {
          if (!call.every((a) => exprKp(a, traj, info, def.name))) return false;
          carried = true;
        }
      }
      continue;
    }
    // A plain row answers as it comes. Past the
    // carrying branch it is dead (the branch
    // answers every positive turn, the exit row
    // answers turn 0), so it is not judged.
    if (carried) continue;
    if (!exitSeen) return false; // a plain row before the exit branch declines the proof
    const call = selfCountdownCall(row.tree, def.name, p0);
    if (call !== undefined) {
      if (!call.every((a) => exprKp(a, traj, info, def.name))) return false;
      return true; // this row carries every positive turn; later rows are dead
    }
    // A kp plain row answers every positive turn
    // that reaches it (the rows before it are
    // branches, which answer only present values);
    // a non-kp one may answer void.
    return exprKp(row.tree, traj, info, def.name);
  }
  return exitSeen && carried;
}

/* ------------------------------------------------------------------ */
/* Countdown erasure (piece 4): the closed form of a countdown whose    */
/* effect is provably only that form — see the file header for the     */
/* proof's statement. The shape readers are the counted-call shape's   */
/* own (isExitCond, isPositiveCond, selfCountdownCall), read here for  */
/* values: the exit row must answer the accumulator itself, and no     */
/* row but the exit branch and the carrying row may stand in the       */
/* body, because any other row could answer mid-trajectory with a      */
/* value the closed form does not have.                                */
/* ------------------------------------------------------------------ */

/** Every name a tree mentions. (An over-approx-
 *  imation where binders are concerned — the safe
 *  direction here; the compiled slice has no
 *  nested binders, so a name node is a use.) */
function collectTreeNames(node: unknown, out: Set<string>): void {
  if (typeof node !== "object" || node === null) return;
  const rec = node as Record<string, unknown>;
  if (rec["type"] === "name" && typeof rec["text"] === "string") out.add(rec["text"]);
  for (const v of Object.values(rec)) {
    if (Array.isArray(v)) {
      for (const item of v) collectTreeNames(item, out);
    } else {
      collectTreeNames(v, out);
    }
  }
}

/** The operands of a `+` chain, flattened, with
 *  brackets aside at every joint: the spine the
 *  accumulator's update must take. */
function plusOperands(tree: Tree): Tree[] {
  const t = unbracket(tree);
  if (t.type === "infix" && t.op === "+") {
    return [...plusOperands(t.left), ...plusOperands(t.right)];
  }
  return [t];
}

/** The increment operands of a carrying self-
 *  application, when its accumulator argument is
 *  the affine shape: a `+` chain standing on the
 *  accumulator exactly once, every other operand
 *  closed (it mentions neither mouth) and known
 *  present under the trajectory scope (both
 *  mouths present), so every turn adds the same
 *  present increment by plain adds. The operands
 *  sum to the per-turn increment; an empty list
 *  is a zero increment (the update is the
 *  accumulator itself). Undefined outside the
 *  shape. */
function incrementOperands(
  args: readonly Tree[],
  def: Def,
  info: PresenceInfo,
): readonly Tree[] | undefined {
  if (args.length !== def.params.length) return undefined;
  const p0 = def.params[0] as string;
  const p1 = def.params[1] as string;
  const traj: ReadonlyMap<string, boolean> = new Map(def.params.map((p) => [p, true]));
  const increments: Tree[] = [];
  let accSeen = 0;
  for (const operand of plusOperands(args[1] as Tree)) {
    if (operand.type === "name" && operand.text === p1) {
      accSeen++;
      continue;
    }
    const names = new Set<string>();
    collectTreeNames(operand, names);
    if (names.has(p0) || names.has(p1)) return undefined;
    if (!exprKp(operand, traj, info, def.name)) return undefined;
    // A char-born increment (piece 6) makes the
    // accumulator's presence turn on each turn's
    // code-point validity — the trajectory leaves
    // the code range mid-count — so the closed
    // form would misread it; decline.
    const incBirth = birthOfTree(operand, (n) => info.births.values.get(n), info.births);
    if (incBirth === "char" || incBirth === "float") {
      return undefined;
    }
    increments.push(operand);
  }
  return accSeen === 1 ? increments : undefined;
}

/** Does every entry into this countdown pass a
 *  statically-known non-negative count? Every
 *  call site in the compiled program is an entry
 *  but the recursion step itself — inside the
 *  function, a call whose first argument is the
 *  counter decremented by a literal 1 (any other
 *  self-call is judged as an entry like any
 *  other). Each entry's first argument must
 *  statically resolve — a literal, or a name
 *  chain through the program's definitions — to
 *  a count >= 0. A first argument that is the
 *  caller's own parameter denotes the parameter,
 *  not any definition it might share a name with,
 *  so it is not static, whatever the name chain
 *  would say. */
function entriesAreCounted(
  def: Def,
  compiled: readonly Def[],
  info: PresenceInfo,
): boolean {
  const p0 = def.params[0] as string;
  let ok = true;
  for (const caller of compiled) {
    const callerParams = new Set(caller.params);
    walkApplies(caller.body, (head, args) => {
      if (!ok || head !== def.name || args.length === 0) return;
      const a0 = unbracket(args[0] as Tree);
      if (
        caller === def &&
        a0.type === "infix" &&
        a0.op === "-" &&
        a0.left.type === "name" &&
        a0.left.text === p0 &&
        literalCount(a0.right) === 1n
      ) {
        return; // the recursion step itself
      }
      if (a0.type === "name" && callerParams.has(a0.text)) {
        ok = false;
        return;
      }
      const n = info.staticOf(args[0] as Tree);
      if (n === undefined || n < 0n) ok = false;
    });
  }
  return ok;
}

/** The closed form of a countdown definition,
 *  when the erasure proof holds: the increment
 *  operands whose sum each turn adds. Undefined
 *  — the loop stands — outside the proven shape.
 *  Judged over the compiled definitions with
 *  their presence facts: a call site in a skipped
 *  definition never runs, so it is no entry. */
function closedFormOf(
  def: Def,
  compiled: readonly Def[],
  info: PresenceInfo,
): readonly Tree[] | undefined {
  // Two name mouths, as in countedKpHolds: a
  // pattern mouth's names are not the trajectory's
  // mouths (piece 7).
  if (!def.fn || def.form !== "plain" || def.params.length !== 2 || def.body.type !== "block") return undefined;
  // Both mouths present at every call site: the
  // trajectory the proof walks starts from a
  // present counter and a present accumulator,
  // and the closed form's pair is statically
  // present, as the loop's answer is under them.
  const flags = info.paramKp.get(def.name);
  if (flags === undefined || flags.some((f) => !f)) return undefined;
  const p0 = def.params[0] as string;
  const p1 = def.params[1] as string;
  let exitSeen = false;
  let increments: readonly Tree[] | undefined;
  for (const row of def.body.rows) {
    if (row.type === "branch") {
      if (!exitSeen && isExitCond(row.cond, p0)) {
        // The base case answers the accumulator
        // itself — nothing computed on the way
        // out, or the closed form would owe it.
        if (row.value.type === "block") return undefined;
        const value = unbracket(row.value);
        if (value.type !== "name" || value.text !== p1) return undefined;
        exitSeen = true;
        continue;
      }
      if (exitSeen && increments === undefined && isPositiveCond(row.cond, p0)) {
        const call = selfCountdownCall(row.value, def.name, p0);
        if (call === undefined) return undefined;
        increments = incrementOperands(call, def, info);
        if (increments === undefined) return undefined;
        continue;
      }
      // Any other branch row could answer a
      // positive turn with its own value.
      return undefined;
    }
    // A plain row answers as it comes. Before the
    // exit branch it would answer before the
    // counter is ever tested; after the carrying
    // row this proof does not read it as dead —
    // the carrying self-application is the only
    // plain row.
    if (!exitSeen || increments !== undefined) return undefined;
    const call = selfCountdownCall(row.tree, def.name, p0);
    if (call === undefined) return undefined;
    increments = incrementOperands(call, def, info);
    if (increments === undefined) return undefined;
  }
  if (!exitSeen || increments === undefined) return undefined;
  return entriesAreCounted(def, compiled, info) ? increments : undefined;
}

/** Visit every full call in a body: each apply chain
 *  flattened to its head name and argument list,
 *  recursing into the arguments (and into branch
 *  conditions and arms). Partial chains along the
 *  way are not calls — the slice check has already
 *  confined every apply chain to an exact-arity
 *  call at its head. */
function walkApplies(
  node: Tree | BlockBody,
  visit: (head: string, args: readonly Tree[]) => void,
): void {
  switch (node.type) {
    case "block":
      for (const row of node.rows) {
        if (row.type === "branch") {
          walkApplies(row.cond, visit);
          walkApplies(row.value, visit);
        } else {
          walkApplies(row.tree, visit);
        }
      }
      return;
    case "apply": {
      const args: Tree[] = [];
      let head: Tree = node;
      while (head.type === "apply") {
        args.unshift(head.arg);
        head = head.fn;
      }
      if (head.type === "name") visit(head.text, args);
      for (const a of args) walkApplies(a, visit);
      return;
    }
    case "infix":
      walkApplies(node.left, visit);
      walkApplies(node.right, visit);
      return;
    case "bracket":
      walkApplies(node.inner, visit);
      return;
    case "construct":
      // A call inside a construction item is a
      // call site like any other: its arguments
      // are judged, and a countdown called there
      // is an entry.
      for (const item of node.items) walkApplies(item, visit);
      return;
    default:
      return;
  }
}

/** Derive the presence facts over the compiled
 *  definitions of a closed program. Only compiled
 *  definitions take part: a call site in a skipped
 *  definition never runs, so it must not weaken —
 *  or be needed by — the proof. `counts` is the
 *  type file's recorded repetition counts (an
 *  empty map when no type file counts were
 *  handed in — the counted-call fact then never
 *  fires), and `trees` the program's definition
 *  trees, for resolving a count's name chains.
 *
 *  The derivation runs in three phases. First the
 *  small-case value facts, by least fixpoint with
 *  calls unproven (a definition earns kp only
 *  from facts already established — sound by
 *  induction on derivation order). Then the
 *  function facts — parameters, results, counted
 *  calls — by one greatest fixpoint: each starts
 *  optimistic and is removed on counter-evidence,
 *  judged under the phase's own current facts.
 *  Sound for this closed world by induction on
 *  execution: calls out of value definitions pass
 *  arguments whose kp is derived with no parameter
 *  assumptions, each expression rule is a true
 *  semantic implication, and a result fact is
 *  only ever consumed at a call whose arguments
 *  are all proven present, so the assumption is
 *  self-consistent. Finally the value facts are
 *  extended by least fixpoint over the settled
 *  function facts: a value definition whose body
 *  is a proven call (or arithmetic over one)
 *  earns kp from facts already established, in
 *  derivation order — never the other way around,
 *  so no function fact rests on a value fact this
 *  phase has not yet proven. (A value definition
 *  the dependency check has left in the compiled
 *  set cannot stand in a cycle through a function
 *  back to itself, so the two directions cannot
 *  justify each other in a circle.) */
/* ------------------------------------------------------------------ */
/* Birth analysis (piece 6): whether an expression's present value is  */
/* Int-born, char-born, or neither ("other" — a record, a string, a    */
/* function value, or a mix no one birth covers). The births follow    */
/* the value stage's arithmetic table: exactly one char side under     */
/* `+` / `-` bears a char, every other arithmetic combination an Int,  */
/* a comparison bears its carried side's birth, and `|` joins its      */
/* sides (a mixed join is "other"). The claims are derived like the    */
/* shape claims — value definitions and function results from their    */
/* bodies, parameters from the arguments at every call site, by        */
/* rounds — and read by exactly two consumers: the presence rule       */
/* for a char-born `+` / `-` (its presence turns on the result's       */
/* code-point validity, so text alone proves it only for literal       */
/* operands), and the countdown erasure, which declines a char-born    */
/* increment (the accumulator's validity would fail mid-trajectory).  */
/* A parameter of a function no call site reaches claims the Int       */
/* birth — the vacuous reading, as the shape analysis claims a         */
/* scalar there.                                                       */
/* ------------------------------------------------------------------ */

type Birth = "int" | "char" | "float" | "other";

interface BirthInfo {
  readonly values: ReadonlyMap<string, Birth>;
  readonly params: ReadonlyMap<string, ReadonlyMap<string, Birth>>;
  readonly results: ReadonlyMap<string, Birth>;
}

function joinBirth(a: Birth | undefined, b: Birth | undefined): Birth | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return a === b ? a : "other";
}

/** The birth of an expression under a name
 *  resolver — or undefined, no claim yet, while
 *  the derivation is settling. */
function birthOfTree(
  tree: Tree | BlockBody,
  resolve: (name: string) => Birth | undefined,
  state: {
    readonly values: ReadonlyMap<string, Birth | undefined>;
    readonly results: ReadonlyMap<string, Birth | undefined>;
  },
): Birth | undefined {
  switch (tree.type) {
    case "literal": {
      const s = literalShape(tree.text);
      return s.kind === "char" ? "char" : s.kind === "scalar" ? "int" : s.kind === "float" ? "float" : "other";
    }
    case "void":
    case "unit":
      return "other";
    case "name":
      return resolve(tree.text);
    case "bracket":
      return birthOfTree(tree.inner, resolve, state);
    case "infix": {
      const op = tree.op;
      if (op === "+" || op === "-" || op === "*" || op === "/") {
        const l = birthOfTree(tree.left, resolve, state);
        const r = birthOfTree(tree.right, resolve, state);
        if (l === undefined || r === undefined) return undefined;
        if (l === "other" || r === "other") return "other";
        if (l === "float" || r === "float") return "float";
        return (op === "+" || op === "-") && (l === "char") !== (r === "char") ? "char" : "int";
      }
      if (COMPARE_OPS.has(op)) {
        const carried = unitFormSubjectOnRight(op, tree.left, tree.right) ? tree.right : tree.left;
        return birthOfTree(carried, resolve, state);
      }
      if (op === "|") {
        return joinBirth(birthOfTree(tree.left, resolve, state), birthOfTree(tree.right, resolve, state));
      }
      return "other"; // a get: never kp, never an increment operand
    }
    case "apply": {
      let head: Tree = tree;
      while (head.type === "apply") head = head.fn;
      if (head.type !== "name") return "other";
      return state.results.get(head.text);
    }
    case "block": {
      let acc: Birth | undefined;
      for (const row of tree.rows) {
        if (row.type === "branch") {
          if (row.value.type === "block") return "other";
          acc = joinBirth(acc, birthOfTree(row.value, resolve, state));
        } else {
          acc = joinBirth(acc, birthOfTree(row.tree, resolve, state));
          return acc;
        }
      }
      return acc;
    }
    default:
      return "other";
  }
}

/** The name resolver for births inside the body
 *  of `siteDef`: its parameters first (a parameter
 *  shadows any definition of the same name), then
 *  the value definitions' births. */
function birthResolver(info: PresenceInfo, siteDef: string | undefined): (name: string) => Birth | undefined {
  const pm = siteDef !== undefined ? info.births.params.get(siteDef) : undefined;
  return (name) => (pm !== undefined && pm.has(name) ? pm.get(name) : info.births.values.get(name));
}

/** A literal's scalar value for the decidable
 *  char-birth reading: an Int by its digits, a
 *  char by its code (a signed `0u…` by the Int
 *  past the code). Undefined for any other form. */
function literalScalarValue(tree: Tree): bigint | undefined {
  if (tree.type !== "literal") return undefined;
  if (/^-?\d+$/.test(tree.text)) return BigInt(tree.text);
  const cc = charCodeOfLiteral(tree.text);
  if (cc !== undefined) return cc.signed ? -BigInt(cc.code) : BigInt(cc.code);
  if (tree.text.startsWith("\\") && tree.text.length >= 2) {
    const cp = tree.text.slice(1).codePointAt(0);
    return cp === undefined ? undefined : BigInt(cp);
  }
  return undefined;
}

/** The item trees of an argument written as a
 *  vessel — a bracket around a construction, or
 *  around another bracket (a vessel holding one
 *  vessel) — or undefined when the argument is not
 *  written that way. A vessel's items stand as
 *  elements whole, so their births are the
 *  elements' births exactly. */
function vesselItemsOf(tree: Tree): readonly Tree[] | undefined {
  if (tree.type !== "bracket") return undefined;
  const inner = tree.inner;
  if (inner.type === "construct") return inner.items;
  if (inner.type === "bracket") return [inner];
  return undefined;
}

/** The birth claims a pattern's names take from
 *  one call site's argument (piece 7), joined into
 *  `out`. The presence rule for a char-born `+` /
 *  `-` is the consumer that must not miss a char:
 *  claiming an Int where the value may be a char
 *  would let that rule prove a presence the
 *  code-point validity can deny, so the claims
 *  here err toward char — a char claimed where the
 *  value is an Int only costs the proof, never
 *  the answer. A vessel argument's items are exact
 *  (each item's own birth, read recursively for a
 *  nested pattern). Any other argument offers only
 *  its own birth: position 0 of an Int- or
 *  char-born argument is that birth (the length-1
 *  reading); an element of a value of any other
 *  birth — a record's element, which may be a
 *  char — claims char. A spread claims its first
 *  element's claim: when the rest is a record
 *  instead, every operand that reads the birth is
 *  refused by shape, so the element's claim is
 *  the one that can be consumed. */
function patternBirthClaims(
  elems: readonly PatternElem[],
  arg: Tree,
  resolve: (name: string) => Birth | undefined,
  state: {
    readonly values: ReadonlyMap<string, Birth | undefined>;
    readonly results: ReadonlyMap<string, Birth | undefined>;
  },
  out: Map<string, Birth | undefined>,
): void {
  /** The birth of position i of a value of birth
   *  `b`: position 0 is the value itself under the
   *  length-1 reading; a later position of an Int-
   *  or char-born value is void (its birth is
   *  moot, read as other); a later position of any
   *  other value is a record's element, which may
   *  be a char. */
  const atPos = (b: Birth | undefined, i: number): Birth | undefined =>
    i === 0 ? b : b === "int" || b === "char" ? "other" : "char";
  const argBirth = birthOfTree(arg, resolve, state);
  const walk = (
    els: readonly PatternElem[],
    birthAt: (i: number) => Birth | undefined,
    items: readonly Tree[] | undefined,
  ): void => {
    els.forEach((elem, i) => {
      const item = items?.[i];
      if (elem.type === "bracket") {
        if (item !== undefined) {
          patternBirthClaims(elem.elems, item, resolve, state, out);
        } else {
          walk(elem.elems, (j) => atPos(birthAt(i), j), undefined);
        }
        return;
      }
      const claim =
        item !== undefined ? birthOfTree(item, resolve, state) : birthAt(i);
      if (claim !== undefined) {
        out.set(elem.name, joinBirth(out.get(elem.name), claim));
      }
    });
  };
  walk(elems, (i) => atPos(argBirth, i), vesselItemsOf(arg));
}

function analyzeBirths(compiled: readonly Def[]): BirthInfo {
  const values = new Map<string, Birth | undefined>();
  const results = new Map<string, Birth | undefined>();
  const params = new Map<string, Map<string, Birth | undefined>>();
  const byName = new Map(compiled.map((d) => [d.name, d] as const));
  const called = new Set<string>();
  for (const d of compiled) {
    if (d.fn) params.set(d.name, new Map(d.params.map((p) => [p, undefined] as const)));
  }
  const state = { values, results };
  const resolverFor = (d: Def): ((name: string) => Birth | undefined) => {
    const pm = params.get(d.name);
    return (name) =>
      d.fn && pm !== undefined && pm.has(name) ? pm.get(name) : values.get(name);
  };
  const cap = 4 * compiled.length + 16;
  for (let round = 0; round < cap; round++) {
    let moved = false;
    const put = (m: Map<string, Birth | undefined>, k: string, v: Birth | undefined): void => {
      if (m.get(k) !== v) {
        m.set(k, v);
        moved = true;
      }
    };
    for (const d of compiled) {
      const b = birthOfTree(d.body, resolverFor(d), state);
      if (d.fn) put(results, d.name, b);
      else put(values, d.name, b);
    }
    for (const d of compiled) {
      const resolve = resolverFor(d);
      walkApplies(d.body, (head, args) => {
        const callee = byName.get(head);
        if (callee === undefined || !callee.fn) return;
        called.add(head);
        const pm = params.get(head) as Map<string, Birth | undefined>;
        args.forEach((a, i) => {
          const mouth = callee.mouths[i];
          if (mouth === undefined) return;
          if (mouth.kind === "name") {
            put(pm, mouth.name, joinBirth(pm.get(mouth.name), birthOfTree(a, resolve, state)));
            return;
          }
          // A pattern mouth: the argument's birth is
          // distributed over the pattern's names.
          const claims = new Map<string, Birth | undefined>();
          patternBirthClaims(mouth.elems, a, resolve, state, claims);
          for (const [n, b] of claims) put(pm, n, joinBirth(pm.get(n), b));
        });
      });
    }
    if (!moved) break;
  }
  const fin = (b: Birth | undefined): Birth => b ?? "other";
  return {
    values: new Map([...values].map(([k, v]) => [k, fin(v)] as const)),
    results: new Map([...results].map(([k, v]) => [k, fin(v)] as const)),
    params: new Map(
      compiled
        .filter((d) => d.fn)
        .map((d) => {
          const pm = params.get(d.name) as Map<string, Birth | undefined>;
          const vacuous = !called.has(d.name);
          return [
            d.name,
            new Map(d.params.map((p) => [p, vacuous ? "int" : fin(pm.get(p))] as const)),
          ] as const;
        }),
    ),
  };
}

function analyzePresence(
  compiled: readonly Def[],
  counts: ReadonlyMap<string, number>,
  trees: ReadonlyMap<string, Tree>,
): PresenceInfo {
  const births = analyzeBirths(compiled);
  const valueDefs = compiled.filter((d) => !d.fn);
  const fnDefs = compiled.filter((d) => d.fn);
  const staticOf = (tree: Tree): bigint | undefined =>
    staticCountOf(tree, (name) => trees.get(name));

  // Phase one: the small-case value facts, with
  // calls unproven.
  const smallValueKp = new Set<string>();
  const smallInfo: PresenceInfo = {
    valueKp: smallValueKp,
    paramKp: new Map(),
    resultKp: NO_NAMES,
    countedKp: NO_NAMES,
    counts,
    staticOf,
    births,
    paramMinItems: new Map(),
  };
  let grew = true;
  while (grew) {
    grew = false;
    for (const d of valueDefs) {
      if (smallValueKp.has(d.name)) continue;
      if (bodyResultKp(d.body, NO_PARAMS, smallInfo, d.name)) {
        smallValueKp.add(d.name);
        grew = true;
      }
    }
  }

  // Phase two: the function facts, by greatest
  // fixpoint — parameters over call sites, results
  // over answer sites, counted calls over their
  // trajectory obligations.
  const paramKp = new Map<string, boolean[]>();
  for (const d of fnDefs) paramKp.set(d.name, d.mouths.map(() => true));
  const resultKp = new Set<string>(fnDefs.map((d) => d.name));
  const countedKp = new Set<string>(fnDefs.map((d) => d.name));
  const fnInfo: PresenceInfo = {
    valueKp: smallValueKp,
    paramKp,
    resultKp,
    countedKp,
    counts,
    staticOf,
    births,
    paramMinItems: new Map(),
  };
  const scopeOf = (d: Def): Map<string, boolean> => scopeOfPresence(d, fnInfo);
  const staticNames = new Set(compiled.filter((d) => d.staticFn).map((d) => d.name));
  let shrank = true;
  while (shrank) {
    shrank = false;
    for (const d of fnDefs) {
      if (resultKp.has(d.name) && !bodyResultKp(d.body, scopeOf(d), fnInfo, d.name)) {
        resultKp.delete(d.name);
        shrank = true;
      }
      if (countedKp.has(d.name) && !countedKpHolds(d, fnInfo)) {
        countedKp.delete(d.name);
        shrank = true;
      }
    }
    const checkCalls = (body: Tree | BlockBody, scope: ReadonlyMap<string, boolean>, siteDef: string): void => {
      walkApplies(body, (head, args) => {
        const flags = paramKp.get(head);
        if (flags === undefined) return;
        // A static pipeline's mouths bind only
        // present arguments: compression happens
        // at the composed mouth before any stage
        // runs, so inside the pipeline every mouth
        // is present whenever the body runs.
        if (staticNames.has(head)) return;
        args.forEach((a, i) => {
          if (i < flags.length && flags[i] === true && !exprKp(a, scope, fnInfo, siteDef)) {
            flags[i] = false;
            shrank = true;
          }
        });
      });
    };
    for (const d of fnDefs) checkCalls(d.body, scopeOf(d), d.name);
    for (const d of valueDefs) checkCalls(d.body, NO_PARAMS, d.name);
  }

  // Phase three: the value facts extended over
  // the settled function facts, by least fixpoint.
  const valueKp = new Set<string>(smallValueKp);
  const settled: PresenceInfo = {
    valueKp,
    paramKp,
    resultKp,
    countedKp,
    counts,
    staticOf,
    births,
    paramMinItems: new Map(),
  };
  grew = true;
  while (grew) {
    grew = false;
    for (const d of valueDefs) {
      if (valueKp.has(d.name)) continue;
      if (bodyResultKp(d.body, NO_PARAMS, settled, d.name)) {
        valueKp.add(d.name);
        grew = true;
      }
    }
  }
  // The minimum item counts (piece 7) are read off
  // the settled facts: they judge call-site
  // arguments by the presence rules above, and no
  // presence rule reads them back.
  return { ...settled, paramMinItems: analyzeMinItems(compiled, settled) };
}

/** The name scope the presence derivation itself
 *  judges a function body under: a name mouth takes
 *  its mouth's flag; a pattern mouth's names are
 *  NOT claimed here — whether a pattern name is
 *  present turns on its position's coverage, a
 *  fact read off the settled counts by
 *  scopeOfNames, and the derivation stays sound
 *  (only weaker) without it. */
function scopeOfPresence(def: Def, presence: PresenceInfo): Map<string, boolean> {
  const scope = new Map<string, boolean>();
  if (!def.fn) return scope;
  const flags = presence.paramKp.get(def.name) ?? def.mouths.map(() => false);
  def.mouths.forEach((m, i) => {
    if (m.kind === "name") scope.set(m.name, flags[i] as boolean);
    else for (const n of patternNamesOf(m.elems)) scope.set(n, false);
  });
  return scope;
}

/** The name scope the settled facts support, for
 *  the judgments made over them (the binding-law
 *  pass, the shape pass): a pattern name is known
 *  present when its mouth is known present and
 *  its position is covered at every call site —
 *  the mouth's minimum item count exceeds the
 *  position, for a name and for a spread alike
 *  (a spread binds a present rest exactly when an
 *  item remains). A nested pattern's names are
 *  not claimed: their coverage turns on the
 *  element's own count, which this fact does not
 *  carry — the shape side claims them instead,
 *  where the element's shape is known. */
function scopeOfNames(def: Def, presence: PresenceInfo): Map<string, boolean> {
  const scope = new Map<string, boolean>();
  if (!def.fn) return scope;
  const flags = presence.paramKp.get(def.name) ?? def.mouths.map(() => false);
  const mins = presence.paramMinItems.get(def.name) ?? def.mouths.map(() => 0);
  def.mouths.forEach((m, i) => {
    if (m.kind === "name") {
      scope.set(m.name, flags[i] as boolean);
      return;
    }
    const covered = (flags[i] as boolean) && (mins[i] as number) > 0;
    m.elems.forEach((elem, pos) => {
      const here = covered && (mins[i] as number) > pos;
      if (elem.type === "bracket") {
        for (const n of patternNamesOf(elem.elems)) scope.set(n, false);
      } else {
        scope.set(elem.name, here);
      }
    });
  });
  return scope;
}

/* ------------------------------------------------------------------ */
/* Minimum item counts (piece 7): how many items a present value of    */
/* an expression holds at least — a scalar or a char holds one (the    */
/* length-1 reading a pattern projects by), a string its characters,   */
/* a vessel the items known present in it, a bare construction the     */
/* contributions known present in it (a present item contributes at    */
/* least one element, spliced or not). Derived over the compiled       */
/* definitions from the settled presence facts, by rounds from the     */
/* unbounded claim: a value definition's and a function's result       */
/* counts come from their bodies, a mouth's count is the minimum over  */
/* its call sites' arguments, and a pattern-bound name's own count is  */
/* not claimed (an element may be an empty string) — the safe 0. The   */
/* rounds only lower claims, so they settle; the cap is a safety net   */
/* whose fallback is the safe 0.                                       */
/* ------------------------------------------------------------------ */

function analyzeMinItems(
  compiled: readonly Def[],
  presence: PresenceInfo,
): Map<string, readonly number[]> {
  const valueDefs = compiled.filter((d) => !d.fn);
  const fnDefs = compiled.filter((d) => d.fn);
  const valueMin = new Map<string, number>(valueDefs.map((d) => [d.name, Infinity]));
  const resultMin = new Map<string, number>(fnDefs.map((d) => [d.name, Infinity]));
  const mouthMin = new Map<string, number[]>(
    fnDefs.map((d) => [d.name, d.mouths.map(() => Infinity)]),
  );
  const byName = new Map(compiled.map((d) => [d.name, d] as const));

  /** The count a name stands for inside `site`'s
   *  body: a name mouth's parameter reads its
   *  mouth's count (the argument IS the value); a
   *  pattern-bound name is not claimed; any other
   *  name reads its definition's count. */
  const resolveFor = (site: Def): ((name: string) => number) => {
    const mouthOf = new Map<string, number>();
    site.mouths.forEach((m, i) => {
      if (m.kind === "name") mouthOf.set(m.name, i);
    });
    return (name) => {
      const mi = mouthOf.get(name);
      if (mi !== undefined) return (mouthMin.get(site.name) as number[])[mi] as number;
      if (site.params.includes(name)) return 0; // a pattern-bound name
      return valueMin.get(name) ?? resultMin.get(name) ?? 0;
    };
  };

  const argMin = (tree: Tree | BlockBody, site: Def): number => {
    const scope = scopeOfPresence(site, presence);
    const go = (t: Tree | BlockBody): number => {
      switch (t.type) {
        case "literal":
          // A string literal holds its characters;
          // every other literal is one scalar.
          return t.text.startsWith("`") ? [...t.text.slice(1, -1)].length : 1;
        case "void":
          return 0;
        case "unit":
          return 1;
        case "name":
          return resolveFor(site)(t.text);
        case "bracket": {
          const inner = t.inner;
          if (inner.type === "construct") {
            // A vessel: one element per present item.
            return inner.items.filter((it) => exprKp(it, scope, presence, site.name)).length;
          }
          if (inner.type === "bracket") return exprKp(inner, scope, presence, site.name) ? 1 : 0;
          return go(inner);
        }
        case "construct":
          // A bare construction: a present item
          // contributes at least one element.
          return t.items.filter((it) => exprKp(it, scope, presence, site.name)).length;
        case "infix": {
          if (t.op === "'") {
            if (t.right.type === "unit") return 0;
            const key = staticKey(t.right);
            // A one-position key answers a record of
            // exactly one; a position answers an
            // element (unclaimed); a slice may be
            // empty.
            return key !== undefined && key.kind === "one" ? 1 : 0;
          }
          if (t.op === "|") return Math.min(go(t.left), go(t.right));
          return 1; // arithmetic and comparisons answer a scalar
        }
        case "apply": {
          let head: Tree = t;
          while (head.type === "apply") head = head.fn;
          if (head.type !== "name") return 0;
          return resultMin.get(head.text) ?? 0;
        }
        case "block": {
          // The answer sites, as in bodyResultKp:
          // the minimum over the sites that can
          // answer — a block that answers at all
          // answers through one of them.
          let acc: number | undefined;
          for (const row of t.rows) {
            if (row.type === "branch") {
              if (row.value.type === "block") return 0;
              const v = go(row.value);
              acc = acc === undefined ? v : Math.min(acc, v);
            } else {
              const v = go(row.tree);
              return acc === undefined ? v : Math.min(acc, v);
            }
          }
          return acc ?? 0;
        }
        default:
          return 0;
      }
    };
    return go(tree);
  };

  const cap = 4 * compiled.length + 16;
  let settled = false;
  for (let round = 0; round < cap; round++) {
    let moved = false;
    const put = (m: Map<string, number>, k: string, v: number): void => {
      if (m.get(k) !== v) {
        m.set(k, v);
        moved = true;
      }
    };
    for (const d of valueDefs) put(valueMin, d.name, argMin(d.body, d));
    for (const d of fnDefs) put(resultMin, d.name, argMin(d.body, d));
    for (const d of fnDefs) {
      const arr = mouthMin.get(d.name) as number[];
      d.mouths.forEach((_, i) => {
        let ev = Infinity;
        for (const caller of compiled) {
          walkApplies(caller.body, (head, args) => {
            if (head === d.name && i < args.length) {
              ev = Math.min(ev, argMin(args[i] as Tree, caller));
            }
          });
        }
        if (arr[i] !== ev) {
          arr[i] = ev;
          moved = true;
        }
      });
    }
    if (!moved) {
      settled = true;
      break;
    }
  }
  if (!settled) {
    // The safe fallback: no coverage is claimed.
    for (const arr of mouthMin.values()) arr.forEach((_, i) => (arr[i] = 0));
  }
  return mouthMin;
}

/* ------------------------------------------------------------------ */
/* Range analysis (piece 16): an interval over i64 for every mouth     */
/* and every definition's result — the value whenever it is present;   */
/* absence claims nothing. The one consumer is the shared-subtraction  */
/* emission in genBlock: where a branch row compares a mouth x         */
/* against a literal K and an arm subtracts K from x, a proof that     */
/* x-K cannot overflow makes testing the subtraction against 0 exact   */
/* (the naive shared form the shared-subtraction probe measured at 3   */
/* instructions against today's 4, inexact without the proof under     */
/* this stage's wrapping arithmetic; nsw does not pay — the backend    */
/* does not fold icmp+sub(nsw), and nsw on the shared subtraction      */
/* canonicalizes it back). A range claim that is wrong is a silent     */
/* wrong answer, so every rule below errs to the full i64 range: a     */
/* mouth no call site reaches, a call whose arguments may compress,    */
/* a pattern-projected name, a get, a division by a non-literal, and   */
/* arithmetic whose bounds would wrap are all the full range or join   */
/* it. The fixpoint widens with thresholds drawn from the program's    */
/* literals, so an invariant like the W3 loop's x in [0, 2K) is a      */
/* threshold the iteration lands on, not widened away.                 */
/* ------------------------------------------------------------------ */

/** An interval over i64; undefined is bottom — no
 *  present value is claimed (a void expression, a
 *  dead refinement). */
type Interval = { readonly lo: bigint; readonly hi: bigint } | undefined;

const RANGE_TOP: Interval = { lo: I64_MIN, hi: I64_MAX };

function joinInterval(a: Interval, b: Interval): Interval {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return { lo: a.lo < b.lo ? a.lo : b.lo, hi: a.hi > b.hi ? a.hi : b.hi };
}

function sameInterval(a: Interval, b: Interval): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.lo === b.lo && a.hi === b.hi;
}

/** The interval of an arithmetic result, or top
 *  where the bounds would wrap past i64 — the
 *  stage's arithmetic is wrapping, so a wrapped
 *  bound claims nothing. Bottom stays bottom: an
 *  operand that never answers present leaves the
 *  operation's own answer to the survival join
 *  the caller adds. */
function arithInterval(op: string, l: Interval, r: Interval, rTree: Tree): Interval {
  if (l === undefined || r === undefined) return undefined;
  let lo: bigint;
  let hi: bigint;
  if (op === "+") {
    lo = l.lo + r.lo;
    hi = l.hi + r.hi;
  } else if (op === "-") {
    lo = l.lo - r.hi;
    hi = l.hi - r.lo;
  } else if (op === "*") {
    const ps = [l.lo * r.lo, l.lo * r.hi, l.hi * r.lo, l.hi * r.hi];
    lo = ps.reduce((a, b) => (a < b ? a : b));
    hi = ps.reduce((a, b) => (a > b ? a : b));
  } else {
    // Division: only a nonzero literal divisor
    // bounds the quotient (truncation toward zero
    // is monotone in the dividend). Any other
    // divisor is the full range.
    const c = literalScalarValue(unbracket(rTree));
    if (c === undefined || c === 0n) return RANGE_TOP;
    const q1 = l.lo / c;
    const q2 = l.hi / c;
    lo = q1 < q2 ? q1 : q2;
    hi = q1 > q2 ? q1 : q2;
  }
  if (lo < I64_MIN || hi > I64_MAX) return RANGE_TOP;
  return { lo, hi };
}

interface RangeInfo {
  /** Per function definition, one interval per
   *  mouth: the argument's value whenever it is
   *  present, over every call site. */
  readonly mouth: ReadonlyMap<string, readonly Interval[]>;
  /** Per definition, its result's interval
   *  whenever present. */
  readonly result: ReadonlyMap<string, Interval>;
}

/** A comparison read as a bound on one name: the
 *  name, the operator normalized to name-on-left,
 *  and the literal — or undefined where the
 *  condition is not a name against a literal. */
function boundOf(cond: Tree): { name: string; op: string; k: bigint } | undefined {
  const c = unbracket(cond);
  if (c.type !== "infix" || !COMPARE_OPS.has(c.op)) return undefined;
  const flip: Record<string, string> = { "<": ">", ">": "<", "<=": ">=", ">=": "<=", "=": "=", "==": "==" };
  if (c.left.type === "name") {
    const k = literalScalarValue(unbracket(c.right));
    if (k !== undefined) return { name: c.left.text, op: c.op, k };
  }
  if (c.right.type === "name") {
    const k = literalScalarValue(unbracket(c.left));
    if (k !== undefined) return { name: c.right.text, op: flip[c.op] as string, k };
  }
  return undefined;
}

/** Refine an environment by a branch condition's
 *  truth (sense true: the arm runs; false: the
 *  row fell through). Only a name-against-literal
 *  bound refines; anything else leaves the
 *  environment as it stands. Undefined is a dead
 *  environment — the bound excludes every value
 *  the name can hold, so the path never runs.
 *  The refinement claims the value whenever the
 *  name is present: on the arm path the condition
 *  held, so the name was present and bounded; on
 *  the fall-through path a present name failed
 *  the bound, and an absent name claims nothing. */
function refineRange(
  env: ReadonlyMap<string, Interval>,
  cond: Tree,
  sense: boolean,
): ReadonlyMap<string, Interval> | undefined {
  const b = boundOf(cond);
  if (b === undefined || !env.has(b.name)) return env;
  const negate: Record<string, string> = { "<": ">=", ">=": "<", "<=": ">", ">": "<=", "=": "!=", "==": "!=" };
  const op = sense ? b.op : (negate[b.op] as string);
  if (op === "!=") return env;
  const cur = env.get(b.name) as Interval;
  if (cur === undefined) return undefined;
  let { lo, hi } = cur;
  if (op === "<") hi = hi < b.k - 1n ? hi : b.k - 1n;
  else if (op === "<=") hi = hi < b.k ? hi : b.k;
  else if (op === ">") lo = lo > b.k + 1n ? lo : b.k + 1n;
  else if (op === ">=") lo = lo > b.k ? lo : b.k;
  else {
    lo = lo > b.k ? lo : b.k;
    hi = hi < b.k ? hi : b.k;
  }
  if (lo > hi) return undefined;
  if (lo === cur.lo && hi === cur.hi) return env;
  const next = new Map(env);
  next.set(b.name, { lo, hi });
  return next;
}

function analyzeRanges(compiled: readonly Def[], presence: PresenceInfo): RangeInfo {
  const byName = new Map(compiled.map((d) => [d.name, d]));
  // Widening thresholds from the program's
  // literals: around each constant c, and around
  // its double — the W3 invariant's 2K-1 is the
  // double of the comparison's own K, less one.
  const thresholds = new Set<bigint>([I64_MIN, I64_MAX, -1n, 0n, 1n]);
  const collectLiterals = (node: unknown): void => {
    if (node === null || typeof node !== "object") return;
    const t = node as Tree;
    if (t.type === "literal") {
      const v = literalScalarValue(t);
      if (v !== undefined) {
        for (const c of [v - 1n, v, v + 1n, 2n * v - 1n, 2n * v, 2n * v + 1n, -v]) {
          if (c >= I64_MIN && c <= I64_MAX) thresholds.add(c);
        }
      }
      return;
    }
    for (const v of Object.values(node)) collectLiterals(v);
  };
  for (const d of compiled) collectLiterals(d.body);
  const sorted = [...thresholds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const widen = (oldI: Interval, joined: Interval): Interval => {
    if (oldI === undefined || joined === undefined) return joined;
    let { lo, hi } = oldI;
    if (joined.lo < lo) {
      lo = I64_MIN;
      for (const t of sorted) if (t <= joined.lo && t > lo) lo = t;
    }
    if (joined.hi > hi) {
      hi = I64_MAX;
      for (const t of sorted) if (t >= joined.hi && t < hi) hi = t;
    }
    return { lo, hi };
  };

  const mouth = new Map<string, Interval[]>();
  const result = new Map<string, Interval>();
  for (const d of compiled) {
    mouth.set(d.name, d.mouths.map(() => undefined));
    result.set(d.name, undefined);
  }
  // Only definitions reachable from the entry —
  // the printed value definitions, through their
  // dependencies — ever run. A dead definition's
  // call sites contribute nothing (its mouths are
  // the full range, and letting it speak would
  // poison live callees with that), and a mouth
  // no live call site reaches claims the full
  // range: the body is generated all the same,
  // and nothing in the closed program bounds what
  // it would be handed. Both are static, settled
  // before the rounds.
  const live = new Set<string>();
  const stack = compiled.filter((d) => !d.fn && !d.hidden).map((d) => d.name);
  while (stack.length > 0) {
    const n = stack.pop() as string;
    if (live.has(n) || !byName.has(n)) continue;
    live.add(n);
    stack.push(...(byName.get(n) as Def).deps);
  }
  const reached = new Set<string>();
  const collectCalls = (node: unknown): void => {
    if (node === null || typeof node !== "object") return;
    const t = node as Tree;
    if (t.type === "apply") {
      let head: Tree = t;
      while (head.type === "apply") head = head.fn;
      if (head.type === "name" && byName.get(head.text)?.fn) reached.add(head.text);
    }
    for (const v of Object.values(node)) collectCalls(v);
  };
  for (const d of compiled) if (live.has(d.name)) collectCalls(d.body);
  for (const d of compiled) {
    if (d.fn && !reached.has(d.name)) {
      mouth.set(d.name, d.mouths.map(() => RANGE_TOP));
    }
  }

  const scopeOf = (def: Def): Map<string, boolean> => scopeOfPresence(def, presence);
  const envOf = (def: Def): Map<string, Interval> => {
    const env = new Map<string, Interval>();
    const ivs = mouth.get(def.name) as Interval[];
    def.mouths.forEach((m, i) => {
      if (m.kind === "name") env.set(m.name, ivs[i]);
      else for (const n of patternNamesOf(m.elems)) env.set(n, RANGE_TOP);
    });
    return env;
  };

  const intervalOf = (
    tree: Tree,
    env: ReadonlyMap<string, Interval>,
    scope: ReadonlyMap<string, boolean>,
    siteDef: string,
  ): Interval => {
    switch (tree.type) {
      case "literal": {
        const v = literalScalarValue(tree);
        return v === undefined ? RANGE_TOP : { lo: v, hi: v };
      }
      case "unit":
        return { lo: 0n, hi: 0n };
      case "void":
        return undefined;
      case "bracket":
        return intervalOf(tree.inner, env, scope, siteDef);
      case "name": {
        if (env.has(tree.text)) return env.get(tree.text);
        const def = byName.get(tree.text);
        if (def !== undefined && !def.fn) return result.get(tree.text);
        return RANGE_TOP;
      }
      case "infix": {
        const op = tree.op;
        if (ARITH_OPS.has(op)) {
          const l = intervalOf(tree.left, env, scope, siteDef);
          const r = intervalOf(tree.right, env, scope, siteDef);
          const own = arithInterval(op, l, r, tree.right);
          // The surviving side: with a possibly-void
          // operand, a present answer may be either
          // operand itself. Both operands known
          // present, the operation's own interval is
          // the whole claim.
          if (
            exprKp(tree.left, scope, presence, siteDef) &&
            exprKp(tree.right, scope, presence, siteDef)
          ) {
            return own;
          }
          return joinInterval(joinInterval(own, l), r);
        }
        if (COMPARE_OPS.has(op)) {
          // Present only when it holds, carrying
          // the left value — or the subject's,
          // under the unit form.
          const carried = unitFormSubjectOnRight(op, tree.left, tree.right) ? tree.right : tree.left;
          return intervalOf(carried, env, scope, siteDef);
        }
        if (op === "|") {
          return joinInterval(
            intervalOf(tree.left, env, scope, siteDef),
            intervalOf(tree.right, env, scope, siteDef),
          );
        }
        return RANGE_TOP;
      }
      case "apply": {
        let head: Tree = tree;
        while (head.type === "apply") head = head.fn;
        if (head.type === "name" && byName.get(head.text)?.fn) return result.get(head.text);
        return RANGE_TOP;
      }
      default:
        return RANGE_TOP;
    }
  };

  // The fall-through refinement is sound only
  // where the arm cannot answer void: a row also
  // falls through when its condition held and its
  // arm answered `!_`, and on that path the
  // negated bound claims nothing. An arm the
  // presence facts prove present whenever it
  // answers (exprKp over the greatest-fixpoint
  // result facts) leaves the negated bound as the
  // only fall-through path — for a name-against-
  // literal condition, a void condition is the
  // name itself absent, which the present-value
  // claim reads vacuously.
  const fallThrough = (
    env: ReadonlyMap<string, Interval>,
    row: Extract<BlockBody["rows"][number], { type: "branch" }>,
    scope: ReadonlyMap<string, boolean>,
    siteDef: string,
  ): ReadonlyMap<string, Interval> | undefined => {
    if (row.value.type === "block") return env;
    if (!exprKp(row.value, scope, presence, siteDef)) return env;
    return refineRange(env, row.cond, false);
  };

  const bodyInterval = (
    body: Tree | BlockBody,
    env: ReadonlyMap<string, Interval>,
    scope: ReadonlyMap<string, boolean>,
    siteDef: string,
  ): Interval => {
    if (body.type !== "block") return intervalOf(body, env, scope, siteDef);
    let acc: Interval = undefined;
    let cur: ReadonlyMap<string, Interval> | undefined = env;
    for (const row of body.rows) {
      if (cur === undefined) break;
      if (row.type === "branch") {
        const armEnv = refineRange(cur, row.cond, true);
        if (armEnv !== undefined) {
          acc = joinInterval(acc, bodyInterval(row.value, armEnv, scope, siteDef));
        }
        cur = fallThrough(cur, row, scope, siteDef);
      } else {
        acc = joinInterval(acc, intervalOf(row.tree, cur, scope, siteDef));
      }
    }
    return acc;
  };

  // Call contributions, gathered under each
  // body's refinements: a call in an arm is read
  // with the arm's environment, a call in a
  // condition with the environment before it.
  const contributions = new Map<string, Interval[]>();
  let verifying = false;
  let bottomKpArg = false;
  const walkCalls = (
    node: Tree | BlockBody,
    env: ReadonlyMap<string, Interval>,
    scope: ReadonlyMap<string, boolean>,
    siteDef: string,
  ): void => {
    if (node.type === "block") {
      let cur: ReadonlyMap<string, Interval> | undefined = env;
      for (const row of node.rows) {
        if (cur === undefined) return;
        if (row.type === "branch") {
          walkCalls(row.cond, cur, scope, siteDef);
          const armEnv = refineRange(cur, row.cond, true);
          if (armEnv !== undefined) walkCalls(row.value, armEnv, scope, siteDef);
          cur = fallThrough(cur, row, scope, siteDef);
        } else {
          walkCalls(row.tree, cur, scope, siteDef);
        }
      }
      return;
    }
    if (node.type === "apply") {
      const args: Tree[] = [];
      let head: Tree = node;
      while (head.type === "apply") {
        args.unshift(head.arg);
        head = head.fn;
      }
      if (head.type === "name") {
        const callee = byName.get(head.text);
        if (callee !== undefined && callee.fn && reached.has(callee.name)) {
          const into = contributions.get(callee.name) as Interval[];
          const positional =
            args.length === callee.mouths.length &&
            args.every((a) => exprKp(a, scope, presence, siteDef));
          callee.mouths.forEach((_, i) => {
            if (!positional) {
              into[i] = RANGE_TOP;
              return;
            }
            // A bottom argument interval contributes
            // nothing yet: early rounds read mouths
            // still at bottom, and the contribution
            // grows with them. A bottom that survives
            // to the settled facts under a
            // known-present argument would contradict
            // one of the two analyses — the
            // verification pass below catches that
            // and claims nothing at all.
            const argI = intervalOf(args[i] as Tree, env, scope, siteDef);
            if (verifying && argI === undefined) bottomKpArg = true;
            into[i] = joinInterval(into[i], argI);
          });
        }
      }
      for (const a of args) walkCalls(a, env, scope, siteDef);
      if (head.type !== "name") walkCalls(head, env, scope, siteDef);
      return;
    }
    // Every other form: walk the child trees the
    // form carries, under the same environment.
    const walkChild = (v: unknown): void => {
      if (v === null || typeof v !== "object") return;
      const t = v as Tree;
      if (typeof t.type === "string") {
        walkCalls(t, env, scope, siteDef);
        return;
      }
      for (const x of Object.values(v)) walkChild(x);
    };
    for (const v of Object.values(node)) walkChild(v);
  };

  // The cap scales with the threshold count: a
  // bound descending one threshold per round (a
  // countdown mouth under many small constants)
  // needs a round per threshold crossed before it
  // lands, and cutting it short would drop every
  // proof in the program to the full range.
  let settled = false;
  for (let round = 0; round < 64 + sorted.length && !settled; round++) {
    for (const d of compiled) {
      if (d.fn && reached.has(d.name)) {
        contributions.set(d.name, d.mouths.map(() => undefined));
      }
    }
    for (const d of compiled) {
      if (live.has(d.name)) walkCalls(d.body, envOf(d), scopeOf(d), d.name);
    }
    settled = true;
    const widening = round >= 3;
    for (const d of compiled) {
      const joinedResult = bodyInterval(d.body, envOf(d), scopeOf(d), d.name);
      const nextResult = widening ? widen(result.get(d.name), joinedResult) : joinedResult;
      if (!sameInterval(nextResult, result.get(d.name))) {
        result.set(d.name, nextResult);
        settled = false;
      }
      if (!d.fn || !reached.has(d.name)) continue;
      const into = contributions.get(d.name) as Interval[];
      const cur = mouth.get(d.name) as Interval[];
      const next = cur.map((oldI, i) => (widening ? widen(oldI, into[i]) : into[i]));
      if (next.some((iv, i) => !sameInterval(iv, cur[i]))) {
        mouth.set(d.name, next);
        settled = false;
      }
    }
  }
  if (settled) {
    // Verification: a known-present argument whose
    // interval is still bottom under the settled
    // facts contradicts the presence analysis;
    // claim nothing rather than a bound built on
    // the contradiction.
    for (const d of compiled) {
      if (d.fn && reached.has(d.name)) {
        contributions.set(d.name, d.mouths.map(() => undefined));
      }
    }
    verifying = true;
    for (const d of compiled) {
      if (live.has(d.name)) walkCalls(d.body, envOf(d), scopeOf(d), d.name);
    }
    verifying = false;
    if (bottomKpArg) settled = false;
  }
  if (!settled) {
    // The safe fallback: no bound is claimed.
    for (const d of compiled) {
      mouth.set(d.name, d.mouths.map(() => RANGE_TOP));
      result.set(d.name, RANGE_TOP);
    }
  }
  return { mouth, result };
}

/* ------------------------------------------------------------------ */
/* Shape analysis (piece 5): what kind of value an expression's pair   */
/* carries — a scalar (an Int-or-void pair, never a record pointer),   */
/* an exact sequence (a record whose length and element shapes are     */
/* statically known), a homogeneous sequence (a record whose elements  */
/* share one shape), or unknown. The claims describe THIS stage's      */
/* records: a construction always builds a record here, so a          */
/* construction's shape is a record shape even where the value stage   */
/* would collapse a one-element construction to the element itself.    */
/* The analysis is a fixpoint over the compiled definitions in the     */
/* presence analysis's style: value definitions from their bodies,     */
/* function results from their bodies under the parameter claims,      */
/* and parameters from the shapes of the arguments at every call       */
/* site. A claim is only ever used where it is sound for the compiled  */
/* runtime: an exact claim fixes a record that is built once (a        */
/* value definition, a function's answer), and a parameter claim is    */
/* the join over every call site, so it holds of every record a        */
/* caller can pass. Where two shapes meet and neither covers the       */
/* other, the join is the unknown shape — the safe claim, whose        */
/* consumers the violation pass below refuses.                         */
/*                                                                     */
/* Piece 6 adds the birth claims the value stage's chars and strings   */
/* need: a char (a code point in a scalar pair, printed in char        */
/* form), a string (a record of chars born as a string literal,        */
/* printed backquoted at every length), and a text (a record of        */
/* chars born as a string's slice, printed backquoted except at       */
/* length 1, where it is the char itself). The births are kept         */
/* apart because their prints differ: a char sequence built as a       */
/* construction is a seq over char, not a string, and a string and      */
/* a text of length 1 print differently, so their join is unknown.     */
/* A char beside a number is unknown too — the two read alike as       */
/* operands but print and bear differently, so no one claim covers     */
/* a value that may be either.                                         */
/* ------------------------------------------------------------------ */

type Shape =
  | { readonly kind: "scalar" }
  | { readonly kind: "char" }
  | { readonly kind: "float" }
  | { readonly kind: "string" }
  | { readonly kind: "text" }
  | { readonly kind: "textish" }
  | { readonly kind: "any" }
  | { readonly kind: "seq"; readonly elem: Shape | "mixed" }
  | { readonly kind: "exact"; readonly elems: readonly Shape[] };

const SCALAR: Shape = { kind: "scalar" };
const CHAR: Shape = { kind: "char" };
const FLOAT: Shape = { kind: "float" };
const STRING: Shape = { kind: "string" };
const TEXT: Shape = { kind: "text" };
/** A record of chars whose birth — string or
 *  text — is not statically known: the join of a
 *  string claim and a text claim. It reads
 *  exactly as either does (gets, slices), but no
 *  descriptor prints it, so an answer claimed
 *  textish is refused: at length 1 the two births
 *  print differently, and this stage carries no
 *  runtime birth mark. The claim exists so the
 *  recursive walk over a string — whose parameter
 *  is fed the literal from outside and slices of
 *  itself from within — still derives. */
const TEXTISH: Shape = { kind: "textish" };
const ANY: Shape = { kind: "any" };

/** Exact shapes are capped: past this many
 *  elements the claim degrades to the homogeneous
 *  sequence over the same elements. An exact claim
 *  is materialized — in the analysis's rounds and
 *  in the printer's descriptor — so an unbounded
 *  one would make a splice-doubling program's
 *  shapes grow with its records. Nothing is lost
 *  but the static reading of positions: generation
 *  reads lengths at runtime, and printing a
 *  homogeneous sequence needs only the element
 *  descriptor. */
const EXACT_SHAPE_CAP = 1024;

/** Exact shapes are also depth-capped: a recursive
 *  builder whose result nests one level deeper per
 *  call would otherwise grow its claim a level per
 *  derivation round without bound. Past the cap
 *  the claim degrades (to the homogeneous sequence
 *  over the same elements, or the unknown shape at
 *  a join) — such a result has no finite descriptor
 *  anyway, and the printing pass refuses it. */
const SHAPE_DEPTH_CAP = 8;

function shapeDepth(s: Shape): number {
  switch (s.kind) {
    case "scalar":
    case "char":
    case "float":
    case "any":
      return 0;
    case "string":
    case "text":
    case "textish":
      return 1;
    case "seq":
      return s.elem === "mixed" ? 1 : 1 + shapeDepth(s.elem);
    case "exact":
      return 1 + Math.max(0, ...s.elems.map(shapeDepth));
  }
}

/** The join of two element shapes: a shape both
 *  sides' elements satisfy, or "mixed" when no
 *  single shape covers them (a scalar beside a
 *  sequence, above all). */
function joinElem(a: Shape | "mixed", b: Shape | "mixed"): Shape | "mixed" {
  if (a === "mixed" || b === "mixed") return "mixed";
  const j = joinShapes(a, b);
  return j === undefined || j.kind === "any" ? "mixed" : j;
}

/** The element shape of a list of shapes folded
 *  together — what a record built from elements
 *  of these shapes can claim of each element. */
function foldElems(elems: readonly (Shape | "mixed")[]): Shape | "mixed" {
  let acc: Shape | "mixed" | undefined;
  for (const e of elems) acc = acc === undefined ? e : joinElem(acc, e);
  return acc ?? "mixed";
}

/** The join of two shapes, with `undefined` the
 *  not-yet-claimed identity. Exact shapes join
 *  pointwise at equal length and degrade to a
 *  homogeneous sequence otherwise; a scalar beside
 *  a sequence is the unknown shape. */
function joinShapes(a: Shape | undefined, b: Shape | undefined): Shape | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  if (a.kind === "any" || b.kind === "any") return ANY;
  // The birth claims (piece 6): a char joins only with
  // itself — a char beside a number, and either beside
  // a record, has no covering claim. The record births
  // join among themselves to the birthless claim
  // (textish): a string beside a text, whose length-1
  // prints differ, is readable as either but printable
  // as neither.
  if (a.kind === "char" || b.kind === "char") return a.kind === b.kind ? CHAR : ANY;
  // A float joins only with itself: beside an Int
  // or a record no one claim covers the pair (the
  // box pointer against the scalar), so the join
  // is unknown and its consumers refuse by name.
  if (a.kind === "float" || b.kind === "float") return a.kind === b.kind ? FLOAT : ANY;
  const birthRecord = (k: Shape["kind"]): boolean => k === "string" || k === "text" || k === "textish";
  if (birthRecord(a.kind) || birthRecord(b.kind)) {
    if (a.kind === b.kind) return a;
    return birthRecord(a.kind) && birthRecord(b.kind) ? TEXTISH : ANY;
  }
  if (a.kind === "scalar" && b.kind === "scalar") return SCALAR;
  if (a.kind === "scalar" || b.kind === "scalar") return ANY;
  if (a.kind === "seq" && b.kind === "seq") {
    return { kind: "seq", elem: joinElem(a.elem, b.elem) };
  }
  if (a.kind === "exact" && b.kind === "exact") {
    if (a.elems.length !== b.elems.length) {
      return { kind: "seq", elem: foldElems([...a.elems, ...b.elems]) };
    }
    const elems: Shape[] = [];
    for (let i = 0; i < a.elems.length; i++) {
      const j = joinElem(a.elems[i] as Shape, b.elems[i] as Shape);
      if (j === "mixed") return { kind: "seq", elem: "mixed" };
      elems.push(j);
    }
    return { kind: "exact", elems };
  }
  const ex = (a.kind === "exact" ? a : b) as Extract<Shape, { kind: "exact" }>;
  const sq = (a.kind === "seq" ? a : b) as Extract<Shape, { kind: "seq" }>;
  return { kind: "seq", elem: joinElem(foldElems(ex.elems), sq.elem) };
}

function sameShapeOpt(a: Shape | undefined, b: Shape | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The element shape a spliced item contributes:
 *  the elements of its record, one level down. */
function elemShapeOf(shape: Shape): Shape | "mixed" {
  if (shape.kind === "seq") return shape.elem;
  if (shape.kind === "exact") return foldElems(shape.elems);
  return "mixed";
}

interface ShapeState {
  readonly values: ReadonlyMap<string, Shape | undefined>;
  readonly results: ReadonlyMap<string, Shape | undefined>;
  readonly presence: PresenceInfo;
}

interface ShapeInfo {
  /** Per value definition, the shape of its
   *  answer (unknown where nothing could be
   *  claimed). */
  readonly valueShapes: ReadonlyMap<string, Shape>;
  /** Per function definition, one shape per
   *  mouth (piece 7): the join over every call
   *  site's argument for that mouth. */
  readonly paramShapes: ReadonlyMap<string, readonly Shape[]>;
  /** Per function definition, the shape of its
   *  answer under the parameter claims. */
  readonly resultShapes: ReadonlyMap<string, Shape>;
  readonly presence: PresenceInfo;
}

/** The shape of a construction's record, vessel or
 *  bare. A vessel's items stand as elements whole;
 *  a bare construction splices an unbracketed
 *  sequence item's elements in. When every item is
 *  known present and every contribution's length
 *  is static, the record's shape is exact; where a
 *  spliced item's length is runtime, or an item
 *  may drop, the record is a homogeneous sequence
 *  over the contributions' element shapes. */
function constructionShape(
  items: readonly Tree[],
  vessel: boolean,
  env: ReadonlyMap<string, Shape | undefined>,
  kpScope: ReadonlyMap<string, boolean>,
  state: ShapeState,
  siteDef: string,
): Shape | undefined {
  const contribs = items.map((item) => {
    const shape = shapeOf(item, env, kpScope, state, siteDef);
    const splice =
      shape !== undefined &&
      !vessel &&
      item.type !== "bracket" &&
      (shape.kind === "seq" || shape.kind === "exact");
    return { shape, splice };
  });
  // An item whose shape is not yet claimed leaves
  // the whole construction unclaimed: its elements
  // are among the record's elements either way.
  if (contribs.some((c) => c.shape === undefined)) return undefined;
  const known = contribs as { shape: Shape; splice: boolean }[];
  if (items.every((it) => exprKp(it, kpScope, state.presence, siteDef))) {
    const elems: Shape[] = [];
    let statik = true;
    for (const c of known) {
      if (!c.splice) elems.push(c.shape);
      else if (c.shape.kind === "exact") elems.push(...c.shape.elems);
      else {
        statik = false;
        break;
      }
    }
    // A record with no elements is never present,
    // so it carries no pointer; the scalar claim
    // is the honest one. (The reader's
    // constructions always have items.)
    if (statik) {
      if (elems.length === 0) return SCALAR;
      if (elems.length > EXACT_SHAPE_CAP) return { kind: "seq", elem: foldElems(elems) };
      if (elems.some((e) => shapeDepth(e) >= SHAPE_DEPTH_CAP)) {
        return { kind: "seq", elem: foldElems(elems) };
      }
      return { kind: "exact", elems };
    }
  }
  return {
    kind: "seq",
    elem: foldElems(known.map((c) => (c.splice ? elemShapeOf(c.shape) : c.shape))),
  };
}

/** The shape of a get's answer, from its target's
 *  shape and its statically-read key. Mirrors the
 *  generation: a scalar target answers a scalar; a
 *  position into an exact record is read off
 *  statically (out of range is the void pair, a
 *  scalar claim); a slice of an exact record is
 *  the exact subsequence. */
function getShape(
  tree: Extract<Tree, { type: "infix" }>,
  env: ReadonlyMap<string, Shape | undefined>,
  kpScope: ReadonlyMap<string, boolean>,
  state: ShapeState,
  siteDef: string,
): Shape | undefined {
  if (tree.right.type === "unit") return SCALAR;
  const dyn = dynKey(tree.right);
  if (dyn !== undefined) {
    // A dynamic position answers an element of the
    // target, whichever it lands on; a dynamic name
    // is refused at the check and claims a scalar.
    if (dyn.kind === "dynname") return SCALAR;
    const t = shapeOf(tree.left, env, kpScope, state, siteDef);
    if (t === undefined) return undefined;
    switch (t.kind) {
      case "scalar":
        return SCALAR;
      case "char":
        return CHAR;
      case "string":
      case "text":
      case "textish":
        return CHAR;
      case "any":
        return ANY;
      case "seq":
        return t.elem === "mixed" ? ANY : t.elem;
      case "exact": {
        const folded = foldElems(t.elems);
        return folded === "mixed" ? ANY : folded;
      }
    }
  }
  const key = staticKey(tree.right);
  if (key === undefined || key.kind === "name") return SCALAR;
  const t = shapeOf(tree.left, env, kpScope, state, siteDef);
  if (t === undefined) return undefined;
  switch (t.kind) {
    case "scalar":
      return SCALAR;
    case "char":
      // A char target answers itself at a position
      // or a one-position key; every slice is `!_`
      // (the value stage's slice has no char row —
      // only numbers read as length-1 lists there).
      return key.kind === "slice" ? SCALAR : CHAR;
    case "string":
    case "text":
    case "textish":
      // A string's positions and one-position keys
      // answer the char; a slice is a text (a
      // string again, except at length 1, where it
      // is the char itself).
      if (key.kind === "pos" || key.kind === "one") return CHAR;
      return TEXT;
    case "any":
      return ANY;
    case "seq": {
      if (key.kind === "pos") return t.elem === "mixed" ? ANY : t.elem;
      if (key.kind === "one") {
        return t.elem === "mixed"
          ? { kind: "seq", elem: "mixed" }
          : { kind: "exact", elems: [t.elem] };
      }
      return { kind: "seq", elem: t.elem };
    }
    case "exact": {
      if (key.kind === "slice") {
        const idx = sliceIndicesOf(t.elems.length, key.from, key.to);
        if (idx.length === 0) return SCALAR;
        return { kind: "exact", elems: idx.map((i) => t.elems[i] as Shape) };
      }
      const at = key.at < 0 ? t.elems.length + key.at : key.at;
      if (at < 0 || at >= t.elems.length) return SCALAR;
      const e = t.elems[at] as Shape;
      return key.kind === "pos" ? e : { kind: "exact", elems: [e] };
    }
  }
}

/** The shape of an expression's pair under the
 *  given claims — or undefined, no claim yet,
 *  while the derivation is still settling (a name
 *  or a call whose claim has not been derived, and
 *  anything resting on one). The finalized claims
 *  (analyzeShapes) widen a still-unclaimed shape
 *  to the unknown shape, so readers of a ShapeInfo
 *  always see a claim; shapeOfTotal is that
 *  reading. Anything the rules do not cover is the
 *  unknown shape — the safe claim. */
/** The shape a literal's spelling bears: a
 *  string literal is a string, the char spellings
 *  (`\c`, an unsigned `0u…`) are chars, and the
 *  rest — numbers, and a signed `0u…`, which is
 *  the Int past the code — are scalars. */
function literalShape(text: string): Shape {
  if (/^-?[0-9]+\.[0-9]+$/.test(text)) return FLOAT;
  if (/^-?[0-9]+\/[0-9]+$/.test(text)) return FLOAT;
  if (text.startsWith("`")) return STRING;
  if (text.startsWith("\\")) return text.length >= 2 ? CHAR : SCALAR;
  const cc = charCodeOfLiteral(text);
  if (cc !== undefined) return cc.signed ? SCALAR : CHAR;
  return SCALAR;
}

/** The shape an arithmetic expression's pair
 *  carries, by the value stage's births: with
 *  both sides present, exactly one char side
 *  under `+` or `-` bears a char and every other
 *  combination an Int; and by the surviving-side
 *  law, a side that may be void lets the other
 *  side's birth through whole — so the claim is
 *  the join of the outcomes, and a char outcome
 *  beside a number outcome is unknown. An
 *  operand that may carry a record claims a
 *  scalar here; the violation pass refuses the
 *  definition, and the claim only keeps the
 *  derivation moving. */
function arithShape(
  tree: Extract<Tree, { type: "infix" }>,
  env: ReadonlyMap<string, Shape | undefined>,
  kpScope: ReadonlyMap<string, boolean>,
  state: ShapeState,
  siteDef: string,
): Shape | undefined {
  const l = shapeOf(tree.left, env, kpScope, state, siteDef);
  const r = shapeOf(tree.right, env, kpScope, state, siteDef);
  if (l === undefined && r === undefined) return undefined;
  const scalarish = (s: Shape): boolean =>
    s.kind === "scalar" || s.kind === "char" || s.kind === "float";
  // An unclaimed operand contributes the claimed
  // one's birth, as an unclaimed side of `|`
  // contributes nothing to its join: a
  // self-referential claim (a recursive call as an
  // operand) bootstraps from the claimed side, and
  // the rounds recompute from the settled claims,
  // so the fixpoint is the full computation.
  const lb = l ?? (r as Shape);
  const rb = r ?? (l as Shape);
  if (!scalarish(lb) || !scalarish(rb)) return SCALAR;
  // A float side lifts the operation to Float
  // (double-double piece): Ints and chars join by
  // value, the answer is a float box.
  let out: Shape =
    lb.kind === "float" || rb.kind === "float"
      ? FLOAT
      : (tree.op === "+" || tree.op === "-") && (lb.kind === "char") !== (rb.kind === "char")
        ? CHAR
        : SCALAR;
  if (!exprKp(tree.right, kpScope, state.presence, siteDef)) {
    out = out.kind === lb.kind ? out : ANY;
  }
  if (!exprKp(tree.left, kpScope, state.presence, siteDef)) {
    out = out.kind === rb.kind ? out : ANY;
  }
  return out;
}

function shapeOf(
  tree: Tree | BlockBody,
  env: ReadonlyMap<string, Shape | undefined>,
  kpScope: ReadonlyMap<string, boolean>,
  state: ShapeState,
  siteDef: string,
): Shape | undefined {
  switch (tree.type) {
    case "literal":
      return literalShape(tree.text);
    case "void":
    case "unit":
      return SCALAR;
    case "name":
      // A parameter shadows any definition of the
      // same name.
      return env.has(tree.text) ? env.get(tree.text) : state.values.get(tree.text);
    case "bracket": {
      const inner = tree.inner;
      if (inner.type === "construct") {
        return constructionShape(inner.items, true, env, kpScope, state, siteDef);
      }
      if (inner.type === "bracket") {
        // A bracket around a bracket is a vessel
        // holding one vessel (R64): a record of
        // exactly the inner value — claimed
        // homogeneously once the depth cap is
        // reached.
        const s = shapeOf(inner, env, kpScope, state, siteDef);
        if (s === undefined) return undefined;
        return shapeDepth(s) >= SHAPE_DEPTH_CAP ? { kind: "seq", elem: s } : { kind: "exact", elems: [s] };
      }
      return shapeOf(inner, env, kpScope, state, siteDef);
    }
    case "construct":
      return constructionShape(tree.items, false, env, kpScope, state, siteDef);
    case "infix": {
      if (tree.op === "'") return getShape(tree, env, kpScope, state, siteDef);
      if (tree.op === "|") {
        // `|` answers one of its sides, so its
        // shape is the sides' join. An unclaimed
        // side contributes nothing yet (the join's
        // identity): a side resting on the very
        // claim under derivation arrives a round
        // later, and the rounds run until no claim
        // moves, so the settled join is the full
        // one. (Reading an unclaimed side as the
        // unknown shape instead would poison the
        // join permanently — the unknown shape is
        // sticky — and reading it as a claim would
        // deadlock self-referential derivations.)
        return joinShapes(
          shapeOf(tree.left, env, kpScope, state, siteDef),
          shapeOf(tree.right, env, kpScope, state, siteDef),
        );
      }
      if (ARITH_OPS.has(tree.op)) return arithShape(tree, env, kpScope, state, siteDef);
      if (COMPARE_OPS.has(tree.op)) {
        // A comparison carries one of its sides
        // whole (the left, or the subject under a
        // unit form), so its shape is the carried
        // side's — a scalar or a char; a carried
        // record is refused by the violation pass
        // and claims a scalar here, as does a
        // carried side not yet claimed (the rounds
        // recompute once it settles).
        const carried = unitFormSubjectOnRight(tree.op, tree.left, tree.right) ? tree.right : tree.left;
        const cs = shapeOf(carried, env, kpScope, state, siteDef);
        if (cs === undefined) return SCALAR;
        return cs.kind === "scalar" || cs.kind === "char" || cs.kind === "float" ? cs : SCALAR;
      }
      return SCALAR; // the remaining infixes answer a scalar or void
    }
    case "apply": {
      let head: Tree = tree;
      while (head.type === "apply") head = head.fn;
      if (head.type !== "name") return ANY;
      return state.results.get(head.text);
    }
    case "block": {
      // The answer sites, as in bodyResultKp: the
      // branch arms' values and the first plain
      // row; rows past it never answer. The sites
      // join with the unclaimed shape as identity,
      // as for `|`: a tail-recursive row's site
      // rests on the very result claim under
      // derivation, and a base site elsewhere in
      // the block bootstraps it a round later.
      // A block no site claims at all stays
      // unclaimed.
      let acc: Shape | undefined;
      for (const row of tree.rows) {
        if (row.type === "branch") {
          if (row.value.type === "block") return ANY;
          acc = joinShapes(acc, shapeOf(row.value, env, kpScope, state, siteDef));
        } else {
          acc = joinShapes(acc, shapeOf(row.tree, env, kpScope, state, siteDef));
          return acc;
        }
      }
      return acc;
    }
    default:
      return ANY; // lambda, pointfree, compose, struct, product, marked
  }
}

/** shapeOf over finalized claims: a still-
 *  unclaimed shape reads as the unknown shape. */
function shapeOfTotal(
  tree: Tree | BlockBody,
  env: ReadonlyMap<string, Shape | undefined>,
  kpScope: ReadonlyMap<string, boolean>,
  state: ShapeState,
  siteDef: string,
): Shape {
  return shapeOf(tree, env, kpScope, state, siteDef) ?? ANY;
}

/** The shape of the element at position i of a
 *  value of the given shape — what a pattern's
 *  name at that position, or a nested pattern
 *  there, takes apart (piece 7). A position past
 *  an exact record's end, and any position past
 *  the first of a scalar or a char, binds `!_` —
 *  the scalar claim, as an out-of-range get
 *  claims. A string's positions are its chars. */
function elemShapeAt(shape: Shape, i: number): Shape {
  switch (shape.kind) {
    case "exact":
      return i < shape.elems.length ? (shape.elems[i] as Shape) : SCALAR;
    case "seq":
      return shape.elem === "mixed" ? ANY : shape.elem;
    case "string":
    case "text":
    case "textish":
      return CHAR;
    case "scalar":
    case "char":
    case "float":
      return i === 0 ? shape : SCALAR;
    case "any":
      return ANY;
  }
}

/** The shape of the rest a spread at position i
 *  binds (piece 7): the run from i, as the slice
 *  generation builds it — a fresh record of the
 *  run (at a run of one, a record of the one
 *  element; the value stage binds the element
 *  itself there, the compiled stages' absorbed
 *  divergence), `!_` when no item remains, the
 *  argument itself at position 0 of a sequence,
 *  and a sequence of chars over a string or a
 *  text (the value stage bears a spread over a
 *  string as a sequence of chars, never a
 *  string). */
function restShapeAt(shape: Shape, i: number): Shape {
  switch (shape.kind) {
    case "exact": {
      const rest = shape.elems.slice(i);
      // Vessel keep: an empty rest past the front
      // is the empty vessel (a sequence), not void.
      if (rest.length === 0) return i === 0 ? shape : { kind: "seq", elem: SCALAR };
      return { kind: "exact", elems: rest };
    }
    case "seq":
      return i === 0 ? shape : { kind: "seq", elem: shape.elem };
    case "string":
    case "text":
    case "textish":
      return { kind: "seq", elem: CHAR };
    case "scalar":
    case "char":
    case "float":
      return i === 0 ? shape : { kind: "seq", elem: SCALAR };
    case "any":
      return ANY;
  }
}

/** Project a shape through a pattern into the
 *  claims of the pattern's names (piece 7): a
 *  name takes its position's element shape, a
 *  spread the rest's shape, a nested bracket the
 *  projection of its position's element shape.
 *  The same projection drives the analysis's
 *  environments, the violation pass, and the
 *  emitter's prologue claims. */
function projectShape(shape: Shape, elems: readonly PatternElem[], out: Map<string, Shape>): void {
  elems.forEach((elem, i) => {
    if (elem.type === "name") out.set(elem.name, elemShapeAt(shape, i));
    else if (elem.type === "spread") out.set(elem.name, restShapeAt(shape, i));
    else projectShape(elemShapeAt(shape, i), elem.elems, out);
  });
}

/** projectShape under a claim still being
 *  derived: an unclaimed argument shape leaves
 *  every name unclaimed. */
function projectShapeOpt(
  shape: Shape | undefined,
  elems: readonly PatternElem[],
  out: Map<string, Shape | undefined>,
): void {
  if (shape === undefined) {
    for (const n of patternNamesOf(elems)) out.set(n, undefined);
    return;
  }
  const total = new Map<string, Shape>();
  projectShape(shape, elems, total);
  for (const [n, s] of total) out.set(n, s);
}

/** Derive the shape claims over the compiled
 *  definitions, by rounds from no claims: each
 *  round re-reads every body under the previous
 *  round's claims (Jacobi-style, so a round's
 *  claims never rest on themselves). The claims
 *  move from unset to concrete and, on conflicting
 *  evidence, to unknown; the rounds are capped,
 *  and a derivation that has not settled by the
 *  cap has its record claims widened to unknown —
 *  the violation pass then refuses their
 *  consumers, so an unsettled derivation costs
 *  coverage, never soundness. */
/** The seeded nested-sum claims: a walk-fold
 *  definition whose every external call site
 *  passes one and the same exact nested cons
 *  claim (depth at least two) is claimed at
 *  that mouth shape with a scalar result —
 *  the claim the recursion's own rest join
 *  (seq-mixed) cannot derive. Mixed, varying,
 *  or runtime-depth sites seed nothing and
 *  keep their refusal. */
function nestedSumSeeds(
  compiled: readonly Def[],
  fnDefs: readonly Def[],
  params: ReadonlyMap<string, readonly (Shape | undefined)[]>,
  state: ShapeState,
  envOf: (d: Def, from: ReadonlyMap<string, readonly (Shape | undefined)[]>) => Map<string, Shape | undefined>,
  kpScopeOf: (d: Def) => Map<string, boolean>,
): Map<string, Shape> {
  const seeds = new Map<string, Shape>();
  for (const d of fnDefs) {
    if (walkFoldParts(d) === undefined) continue;
    let seed: Shape | undefined;
    let ok = true;
    let any = false;
    for (const caller of compiled) {
      if (caller.name === d.name) continue;
      walkApplies(caller.body, (head, args) => {
        if (head !== d.name || args.length !== 1) return;
        any = true;
        const sh = shapeOf(args[0] as Tree, envOf(caller, params), kpScopeOf(caller), state, caller.name);
        const depth = sh === undefined ? undefined : consChainDepth(sh);
        if (sh === undefined || depth === undefined || depth < 2) {
          ok = false;
        } else if (seed === undefined) {
          seed = sh;
        } else if (JSON.stringify(seed) !== JSON.stringify(sh)) {
          ok = false;
        }
      });
    }
    if (any && ok && seed !== undefined) seeds.set(d.name, seed);
  }
  return seeds;
}

function analyzeShapes(compiled: readonly Def[], presence: PresenceInfo): ShapeInfo {
  const valueDefs = compiled.filter((d) => !d.fn);
  const fnDefs = compiled.filter((d) => d.fn);
  let values = new Map<string, Shape | undefined>(valueDefs.map((d) => [d.name, undefined]));
  let results = new Map<string, Shape | undefined>(fnDefs.map((d) => [d.name, undefined]));
  // The parameter claims are per mouth (piece 7):
  // a pattern mouth's names claim the projection
  // of its mouth's claim, derived wherever the
  // claims are read.
  let params = new Map<string, (Shape | undefined)[]>(
    fnDefs.map((d) => [d.name, d.mouths.map(() => undefined)]),
  );
  const kpScopeOf = (d: Def): Map<string, boolean> => scopeOfNames(d, presence);
  const envOf = (d: Def, from: ReadonlyMap<string, readonly (Shape | undefined)[]>): Map<string, Shape | undefined> => {
    const env = new Map<string, Shape | undefined>();
    if (d.fn) {
      const arr = from.get(d.name) as readonly (Shape | undefined)[];
      d.mouths.forEach((m, i) => {
        if (m.kind === "name") env.set(m.name, arr[i]);
        else projectShapeOpt(arr[i], m.elems, env);
      });
    }
    return env;
  };
  const maxRounds = 4 * compiled.length + 16;
  let converged = false;
  for (let round = 0; round < maxRounds; round++) {
    const state: ShapeState = { values, results, presence };
    let changed = false;
    const newValues = new Map(values);
    const newResults = new Map(results);
    const newParams = new Map<string, (Shape | undefined)[]>(
      [...params].map(([k, v]) => [k, [...v]]),
    );
    for (const d of valueDefs) {
      const s = shapeOf(d.body, envOf(d, params), NO_PARAMS, state, d.name);
      if (!sameShapeOpt(s, values.get(d.name))) {
        newValues.set(d.name, s);
        changed = true;
      }
    }
    for (const d of fnDefs) {
      const rs = shapeOf(d.body, envOf(d, params), kpScopeOf(d), state, d.name);
      if (!sameShapeOpt(rs, results.get(d.name))) {
        newResults.set(d.name, rs);
        changed = true;
      }
      const arr = newParams.get(d.name) as (Shape | undefined)[];
      d.mouths.forEach((_, i) => {
        let ev: Shape | undefined;
        for (const caller of compiled) {
          walkApplies(caller.body, (head, args) => {
            if (head === d.name && i < args.length) {
              ev = joinShapes(
                ev,
                shapeOf(args[i] as Tree, envOf(caller, params), kpScopeOf(caller), state, caller.name),
              );
            }
          });
        }
        if (!sameShapeOpt(ev, arr[i])) {
          arr[i] = ev;
          changed = true;
        }
      });
    }
    // Construction walk (opt-next3): seed the
    // result claims the recursion cannot derive,
    // so parameter claims and consumers derive
    // from them in the same fixpoint.
    {
      const byName2 = new Map(compiled.map((d) => [d.name, d] as const));
      const seqScalar: Shape = { kind: "seq", elem: SCALAR };
      for (const d of fnDefs) {
        const parts = buildWalkParts(d, byName2);
        if (parts === undefined) continue;
        newResults.set(d.name, seqScalar);
        newResults.set(parts.push, seqScalar);
        // The accumulator mouth's claim too: a
        // one-element seed construction claims
        // the scalar shape (the collapse), which
        // would join with the recursive push
        // result to the unknown shape. Call sites
        // are judged vessel-shaped in
        // shapeViolations, so the claim is the
        // one generation reads.
        (newParams.get(d.name) as (Shape | undefined)[])[1] = seqScalar;
      }
    }
    // Cons walk (opt-next4): the nested result
    // claim is seeded only when every external
    // call site passes an exact scalar record
    // of one length (at least two) — the claim
    // the recursion's own varying lengths
    // cannot derive, and no claim at all where
    // lengths vary or are runtime.
    for (const d of fnDefs) {
      if (consWalkParts(d) === undefined) continue;
      const lengths = new Set<number>();
      let ok = true;
      let any = false;
      for (const caller of compiled) {
        if (caller.name === d.name) continue;
        walkApplies(caller.body, (head, args) => {
          if (head !== d.name || args.length !== 1) return;
          any = true;
          const s = shapeOf(args[0] as Tree, envOf(caller, params), kpScopeOf(caller), state, caller.name);
          if (
            s !== undefined &&
            s.kind === "exact" &&
            s.elems.length >= 2 &&
            s.elems.every((e) => e.kind === "scalar")
          ) {
            lengths.add(s.elems.length);
          } else ok = false;
        });
      }
      if (any && ok && lengths.size >= 1) {
        newResults.set(d.name, consSeedShape(lengths));
      }
    }
    // Nested sum: seed the exact nested mouth
    // claim and scalar result (see
    // nestedSumSeeds) so the consumer and its
    // callers derive in the same fixpoint.
    for (const [name, seed] of nestedSumSeeds(compiled, fnDefs, params, state, envOf, kpScopeOf)) {
      (newParams.get(name) as (Shape | undefined)[])[0] = seed;
      newResults.set(name, SCALAR);
    }
    // Map walk: seed seq claims provisionally so
    // consumers derive in the same fixpoint; the
    // settled seeding below restates scalar-only
    // and mixed call sites honestly.
    for (const d of fnDefs) {
      if (d.mapAffine === undefined) continue;
      let seed = false;
      for (const caller of compiled) {
        if (caller.name === d.name) continue;
        walkApplies(caller.body, (head, args) => {
          if (head !== d.name || args.length !== 1) return;
          const sh = shapeOf(args[0] as Tree, envOf(caller, params), kpScopeOf(caller), state, caller.name);
          if (sh === undefined || sh.kind === "seq" || sh.kind === "exact") seed = true;
        });
      }
      if (seed) {
        newResults.set(d.name, { kind: "seq", elem: SCALAR });
        (newParams.get(d.name) as (Shape | undefined)[])[0] = { kind: "seq", elem: SCALAR };
      }
    }
    if (
      JSON.stringify([...newValues]) === JSON.stringify([...values]) &&
      JSON.stringify([...newResults]) === JSON.stringify([...results]) &&
      JSON.stringify([...newParams]) === JSON.stringify([...params])
    ) {
      values = newValues;
      results = newResults;
      params = newParams;
      converged = true;
      break;
    }
    values = newValues;
    results = newResults;
    params = newParams;
    if (!changed) {
      converged = true;
      break;
    }
  }
  if (!converged) {
    const widen = (s: Shape | undefined): Shape | undefined =>
      s !== undefined && (s.kind === "seq" || s.kind === "exact") ? ANY : s;
    for (const [k, v] of values) values.set(k, widen(v));
    for (const [k, v] of results) results.set(k, widen(v));
    for (const arr of params.values()) {
      arr.forEach((s, i) => {
        arr[i] = widen(s);
      });
    }
  }
  // A function no compiled definition calls has no
  // call-site evidence, and no caller can observe
  // its parameters: the claim is vacuous, and the
  // scalar claim — the one under which the widest
  // bodies still generate — is the honest one.
  // (The presence analysis's parameter facts are
  // optimistic in the same situation, for the same
  // reason.) Without this, an uncalled function's
  // body would be judged against the unknown shape
  // and refused for a call that never happens.
  {
    // Reachability from the surface value
    // definitions through dependencies: a function
    // reachable only from unreachable functions is
    // as vacuous as an uncalled one (a composed
    // definition with no consumer must not pollute
    // its stages' parameter claims with the
    // unknown shape).
    const byName = new Map(compiled.map((d) => [d.name, d] as const));
    const reachable = new Set<string>();
    const stack = valueDefs.filter((d) => !d.hidden).map((d) => d.name);
    while (stack.length > 0) {
      const n = stack.pop() as string;
      if (reachable.has(n)) continue;
      reachable.add(n);
      stack.push(...(byName.get(n)?.deps ?? []));
    }
    for (const d of fnDefs) {
      if (reachable.has(d.name)) continue;
      const arr = params.get(d.name) as (Shape | undefined)[];
      arr.forEach((_, i) => {
        arr[i] = SCALAR;
      });
    }
  }
  // Construction walk (opt-next3): the result
  // is a scalar sequence by construction, and
  // push's claims in that use are stated with
  // it — the fixpoint above cannot derive them
  // through the recursion.
  {
    const byName2 = new Map(compiled.map((d) => [d.name, d] as const));
    const seqScalar: Shape = { kind: "seq", elem: SCALAR };
    for (const d of fnDefs) {
      const parts = buildWalkParts(d, byName2);
      if (parts === undefined) continue;
      results.set(d.name, seqScalar);
      results.set(parts.push, seqScalar);
      (params.get(d.name) as (Shape | undefined)[])[1] = seqScalar;
    }
  }
  // Cons walk (opt-next4): the same seeded
  // nested claim, stated over the settled
  // claims as the rounds stated it.
  {
    const state: ShapeState = { values, results, presence };
    for (const d of fnDefs) {
      if (consWalkParts(d) === undefined) continue;
      const lengths = new Set<number>();
      let ok = true;
      let any = false;
      for (const caller of compiled) {
        if (caller.name === d.name) continue;
        walkApplies(caller.body, (head, args) => {
          if (head !== d.name || args.length !== 1) return;
          any = true;
          const s = shapeOf(args[0] as Tree, envOf(caller, params), kpScopeOf(caller), state, caller.name);
          if (
            s !== undefined &&
            s.kind === "exact" &&
            s.elems.length >= 2 &&
            s.elems.every((e) => e.kind === "scalar")
          ) {
            lengths.add(s.elems.length);
          } else ok = false;
        });
      }
      if (any && ok && lengths.size >= 1) {
        results.set(d.name, consSeedShape(lengths));
      }
    }
  }
  {
    const state: ShapeState = { values, results, presence };
    for (const [name, seed] of nestedSumSeeds(compiled, fnDefs, params, state, envOf, kpScopeOf)) {
      (params.get(name) as (Shape | undefined)[])[0] = seed;
      results.set(name, SCALAR);
    }
  }
  {
    const state: ShapeState = { values, results, presence };
    for (const d of fnDefs) {
      if (d.mapAffine === undefined) continue;
      let any = false; let vessel = true;
      for (const caller of compiled) {
        if (caller.name === d.name) continue;
        walkApplies(caller.body, (head, args) => {
          if (head !== d.name || args.length !== 1) return;
          any = true;
          const s = shapeOf(args[0] as Tree, envOf(caller, params), kpScopeOf(caller), state, caller.name);
          const ok = s !== undefined && ((s.kind === "seq" && s.elem !== "mixed" && (s.elem.kind === "scalar" || s.elem.kind === "char")) || (s.kind === "exact" && s.elems.every((e) => e.kind === "scalar" || e.kind === "char")));
          if (!ok) vessel = false;
        });
      }
      if (any && vessel) { results.set(d.name, { kind: "seq", elem: SCALAR }); (params.get(d.name) as (Shape | undefined)[])[0] = { kind: "seq", elem: SCALAR }; }
      else if (any && !vessel) {
        // Scalar-only sites keep the affine reading;
        // mixed sites claim unknown and the
        // violation pass refuses the definition.
        let scalarOnly = true;
        for (const caller of compiled) {
          if (caller.name === d.name) continue;
          walkApplies(caller.body, (head, args) => {
            if (head !== d.name || args.length !== 1) return;
            const sh = shapeOf(args[0] as Tree, envOf(caller, params), kpScopeOf(caller), state, caller.name);
            if (sh === undefined || (sh.kind !== "scalar" && sh.kind !== "char")) scalarOnly = false;
          });
        }
        const claim: Shape = scalarOnly ? SCALAR : ANY;
        results.set(d.name, claim);
        (params.get(d.name) as (Shape | undefined)[])[0] = claim;
      }
    }
  }
  const fin = (s: Shape | undefined): Shape => s ?? ANY;
  return {
    valueShapes: new Map([...values].map(([k, v]) => [k, fin(v)] as const)),
    paramShapes: new Map([...params].map(([k, v]) => [k, v.map(fin)] as const)),
    resultShapes: new Map([...results].map(([k, v]) => [k, fin(v)] as const)),
    presence,
  };
}

/** Can the runtime's sequence printer walk this
 *  shape — does every element position have a
 *  known shape of its own? */
function shapePrintable(shape: Shape): boolean {
  switch (shape.kind) {
    case "scalar":
    case "char":
    case "float":
    case "string":
    case "text":
      return true;
    case "textish":
    case "any":
      return false;
    case "seq":
      return shape.elem !== "mixed" && shapePrintable(shape.elem);
    case "exact":
      return shape.elems.every(shapePrintable);
  }
}

/** The printer's descriptor for a printable shape:
 *  `n` a scalar, `c` a char, `t` a string, `x` a
 *  text (a string's slice), `S` over one element
 *  descriptor a homogeneous sequence, `E<count>:`
 *  over the concatenated element descriptors an
 *  exact one. Self-delimiting, so the runtime
 *  walker reads it without a table. */
function descriptorOf(shape: Shape): string {
  switch (shape.kind) {
    case "scalar":
      return "n";
    case "char":
      return "c";
    case "float":
      return "f";
    case "string":
      return "t";
    case "text":
      return "x";
    case "seq":
      return `S${descriptorOf(shape.elem as Shape)}`;
    case "exact":
      return `E${shape.elems.length}:${shape.elems.map(descriptorOf).join("")}`;
    case "textish":
    case "any":
      throw new Error("llvm: no descriptor for an unknown shape");
  }
}

const SEQ_OPERAND_REASON = "a sequence as an operand (a later piece)";
const STRING_OPERAND_REASON = "a string as an operand (a later piece)";
const PATTERN_SHAPE_REASON = "a pattern seat over a value whose shape is not known (a later piece)";
const SPREAD_REASON =
  "a sequence argument that would spread over the callee's name seats is outside the slice (a later piece)";
const ORDER_MIX_REASON = "an order comparison of a char with a number is outside the slice (a later piece)";
const ANY_OPERAND_REASON = "a value of unknown shape as an operand (a later piece)";
const GET_TARGET_REASON = "a get on a value whose shape is not known (a later piece)";
const SPLICE_REASON = "a sequence construction over a value whose shape is not known (a later piece)";
const SEQ_PRINT_REASON = "a sequence answer whose element shapes are not known (a later piece)";
const ANY_ANSWER_REASON = "an answer whose shape is not known (a later piece)";

/** The definitions the shape claims refuse: an
 *  arithmetic or comparison operand that may
 *  carry a record (or a value of unknown shape) —
 *  the operation reads a scalar, and this stage
 *  does not reproduce the value stage's readings
 *  over records; a get whose target's shape is
 *  unknown (the generation would not know whether
 *  the pair's i64 is a record pointer at all); a
 *  bare construction splicing a value of unknown
 *  shape; and a value definition whose own answer
 *  the printer cannot walk. Judged over the
 *  candidate set with that set's claims, in the
 *  binding-law pass's style: the caller prunes and
 *  re-derives until the set is stable. */
function shapeViolations(
  compiled: readonly Def[],
  shapes: ShapeInfo,
): Map<string, string> {
  const bad = new Map<string, string>();
  const state: ShapeState = {
    values: shapes.valueShapes,
    results: shapes.resultShapes,
    presence: shapes.presence,
  };
  const byName = new Map(compiled.map((d) => [d.name, d] as const));
  for (const def of compiled) {
    const env = new Map<string, Shape | undefined>();
    if (def.fn) {
      const arr = shapes.paramShapes.get(def.name) as readonly Shape[];
      def.mouths.forEach((m, i) => {
        if (m.kind === "name") env.set(m.name, arr[i]);
        else {
          const total = new Map<string, Shape>();
          projectShape(arr[i] as Shape, m.elems, total);
          for (const [n, s] of total) env.set(n, s);
        }
      });
    }
    const kpScope = scopeOfNames(def, shapes.presence);
    let reason: string | undefined;
    const note = (r: string): void => {
      if (reason === undefined) reason = r;
    };
    // A pattern mouth over a value of unknown shape
    // (piece 7): the prologue could not tell whether
    // the pair's i64 is a record pointer at all.
    if (def.fn) {
      const arr = shapes.paramShapes.get(def.name) as readonly Shape[];
      def.mouths.forEach((m, i) => {
        if (m.kind === "pattern" && (arr[i] as Shape).kind === "any") {
          note(PATTERN_SHAPE_REASON);
        }
      });
      // Cons walk (opt-next4): the loop reads
      // the mouth as a scalar-element vessel, so
      // a claim that is not one refuses the
      // definition (an uncalled one's vacuous
      // scalar claim included) rather than
      // falling through to a generation that has
      // no product or marked form.
      if (consWalkParts(def) !== undefined) {
        const s = arr[0] as Shape;
        const vessel =
          (s.kind === "seq" && s.elem !== "mixed" && s.elem.kind === "scalar") ||
          (s.kind === "exact" && s.elems.every((e) => e.kind === "scalar"));
        if (!vessel) note(PATTERN_SHAPE_REASON);
      }
    }
    /** Would a sequence argument landing at mouth
     *  j of the callee spread there (R35)? The
     *  value stage spreads a sequence over the open
     *  name rows of a rows/seats function while
     *  more than one row is open, and over a plain
     *  function's mouths only onto an untouched
     *  function; at a bracket seat, at the last
     *  seat, and at a bracket-function's one seat
     *  it is taken whole. */
    const spreadsAt = (callee: Def, j: number): boolean => {
      const mouth = callee.mouths[j];
      if (mouth === undefined || callee.form === "pattern") return false;
      if (callee.form === "plain") return j === 0 && callee.mouths.length > 1;
      return j < callee.mouths.length - 1 && mouth.kind === "name";
    };
    /** A sequence-shaped argument at a position
     *  where the value stage would spread it over
     *  the callee's mouths cannot be generated: the
     *  compiled call passes one pair per mouth, so
     *  the record would have to be taken apart at
     *  the call site. The argument's landing mouth
     *  is not its written position — a void
     *  argument before it binds nothing, and the
     *  sequence shifts left over the mouths — so
     *  every landing the presence facts allow is
     *  judged. Strings never spread (the value
     *  stage's spread reads sequences only). */
    const checkSpread = (callee: Def, args: readonly Tree[]): void => {
      args.forEach((arg, i) => {
        if (reason !== undefined) return;
        const s = shapeOfTotal(arg, env, kpScope, state, def.name);
        if (s.kind !== "seq" && s.kind !== "exact" && s.kind !== "any") return;
        let lo = 0;
        for (let k = 0; k < i; k++) {
          if (exprKp(args[k] as Tree, kpScope, state.presence, def.name)) lo++;
        }
        for (let j = lo; j <= i; j++) {
          if (spreadsAt(callee, j)) {
            note(SPREAD_REASON);
            return;
          }
        }
      });
    };
    const visit = (node: Tree | BlockBody, inBrackets: boolean): void => {
      if (reason !== undefined) return;
      switch (node.type) {
        case "block":
          for (const row of node.rows) {
            if (row.type === "branch") {
              visit(row.cond, false);
              visit(row.value, false);
            } else {
              visit(row.tree, false);
            }
          }
          return;
        case "bracket":
          visit(node.inner, true);
          return;
        case "construct": {
          if (!inBrackets) {
            for (const item of node.items) {
              if (item.type === "bracket") continue;
              if (shapeOfTotal(item, env, kpScope, state, def.name).kind === "any") {
                note(SPLICE_REASON);
                return;
              }
            }
          }
          for (const item of node.items) visit(item, false);
          return;
        }
        case "infix": {
          const op = node.op;
          if (ARITH_OPS.has(op) || COMPARE_OPS.has(op)) {
            const sides = [node.left, node.right].map((side) =>
              shapeOfTotal(side, env, kpScope, state, def.name),
            );
            for (const s of sides) {
              if (s.kind === "seq" || s.kind === "exact") {
                note(SEQ_OPERAND_REASON);
                return;
              }
              if (s.kind === "string" || s.kind === "text" || s.kind === "textish") {
                note(STRING_OPERAND_REASON);
                return;
              }
              if (s.kind === "any") {
                note(ANY_OPERAND_REASON);
                return;
              }
            }
            // An order comparison reads a char and a
            // number by different births and the
            // value stage has not read the mix (its
            // `=` and `==` read a char by its code,
            // and those compile); refuse it by name.
            // (`=` / `==` are not order comparisons.)
            if (
              (op === "<" || op === ">" || op === "<=" || op === ">=") &&
              (((sides[0] as Shape).kind === "char" && (sides[1] as Shape).kind === "scalar") ||
                ((sides[1] as Shape).kind === "char" && (sides[0] as Shape).kind === "scalar"))
            ) {
              note(ORDER_MIX_REASON);
              return;
            }
          } else if (op === "'") {
            const gt = shapeOfTotal(node.left, env, kpScope, state, def.name).kind;
            if (gt === "any") {
              note(GET_TARGET_REASON);
              return;
            }
            if (gt === "float") {
              note("a get on a float is outside the slice (a later piece)");
              return;
            }
          }
          visit(node.left, false);
          visit(node.right, false);
          return;
        }
        case "apply": {
          const args: Tree[] = [];
          let head: Tree = node;
          while (head.type === "apply") {
            args.unshift(head.arg);
            head = head.fn;
          }
          if (head.type === "name") {
            const callee = byName.get(head.text);
            if (callee !== undefined && callee.fn) checkSpread(callee, args);
            // Construction walk (opt-next3): both
            // mouths are read as vessels by the
            // loop generation, so a call site
            // passing a scalar there is refused —
            // the accumulator claim is seeded, and
            // a one-element construction's scalar
            // shape claim cannot tell it from a
            // scalar literal; the written form can.
            if (
              callee !== undefined &&
              def.name !== callee.name &&
              buildWalkParts(callee, byName) !== undefined
            ) {
              for (const a of args) {
                const u = unbracket(a);
                const sh = shapeOfTotal(a, env, kpScope, state, def.name);
                // A one-element bracket collapses to
                // the scalar pair at generation, so
                // it is not a vessel the loop can
                // read; refused here by name.
                const singleton =
                  (a.type === "bracket" &&
                    (u.type === "literal" || (u.type === "construct" && u.items.length === 1))) ||
                  (sh.kind === "exact" && sh.elems.length === 1);
                if (
                  singleton ||
                  (a.type !== "bracket" && u.type !== "construct" && sh.kind !== "seq" && sh.kind !== "exact")
                ) {
                  note(PATTERN_SHAPE_REASON);
                  return;
                }
              }
            }
            // Cons walk (opt-next4): the mouth is
            // read as a scalar-element vessel by
            // the loop, so a call site passing a
            // scalar pair there — a one-element
            // bracket above all, whose written form
            // the shape claim cannot tell from a
            // scalar — is refused by name.
            if (
              callee !== undefined &&
              def.name !== callee.name &&
              consWalkParts(callee) !== undefined
            ) {
              for (const a of args) {
                const sh = shapeOfTotal(a, env, kpScope, state, def.name);
                const vessel =
                  (sh.kind === "seq" && sh.elem !== "mixed" && sh.elem.kind === "scalar") ||
                  (sh.kind === "exact" &&
                    sh.elems.length >= 2 &&
                    sh.elems.every((e) => e.kind === "scalar"));
                if (!vessel) {
                  note(PATTERN_SHAPE_REASON);
                  return;
                }
              }
            }
            // Nested sum: generation follows the
            // tail chain at the seeded claim's
            // static depth, so an external call
            // site passing any other shape is
            // refused by name.
            if (
              callee !== undefined &&
              def.name !== callee.name &&
              walkFoldParts(callee) !== undefined
            ) {
              const claim = (shapes.paramShapes.get(callee.name) as readonly Shape[])[0] as Shape;
              const depth = consChainDepth(claim);
              if (depth !== undefined && depth >= 2) {
                for (const a of args) {
                  const sh = shapeOfTotal(a, env, kpScope, state, def.name);
                  if (JSON.stringify(sh) !== JSON.stringify(claim)) {
                    note(PATTERN_SHAPE_REASON);
                    return;
                  }
                }
              }
            }
          }
          // The arguments are visited outermost
          // first, as this walk has always read a
          // call chain.
          for (const a of [...args].reverse()) visit(a, false);
          return;
        }
        default:
          return;
      }
    };
    if (def.mapAffine !== undefined) {
      if (def.fn && (shapes.paramShapes.get(def.name)?.[0] as Shape).kind === "any") note(PATTERN_SHAPE_REASON);
    } else visit(def.body, false);
    if (reason === undefined && !def.fn) {
      const s = shapes.valueShapes.get(def.name) as Shape;
      if (s.kind === "any" || s.kind === "textish") reason = ANY_ANSWER_REASON;
      else if ((s.kind === "seq" || s.kind === "exact") && !shapePrintable(s)) {
        reason = SEQ_PRINT_REASON;
      }
    }
    if (reason !== undefined) bad.set(def.name, reason);
  }
  return bad;
}

/* ------------------------------------------------------------------ */
/* The binding law's boundary: which expressions may answer a          */
/* function value. A call whose argument may be void may leave the     */
/* callee partially applied, and the call's value is then a function   */
/* — a value this stage does not represent. Whether that is fatal      */
/* depends on where the value flows, and the propagation below is      */
/* the measured one (probes: ~/workspace/probes/llvm-kp/law-probe-b     */
/* and law-probe-d, and ~/workspace/probes/llvm-boundary2):             */
/*                                                                     */
/* - Arithmetic, comparisons, and a branch condition read a function   */
/*   value as absent, so a possibly-function value consumed there is   */
/*   reproduced exactly by the void pair.                              */
/* - `|` absorbs a function value on its left (the right side is       */
/*   answered, filtered the same way): on the paths where the left     */
/*   side is itself a function value, the pair under it answers `!_`   */
/*   (two function values under `|` answer `!_`). On the paths where   */
/*   the left side is a plain void, a function value on the right      */
/*   passes through untouched — the reading is per path, so the       */
/*   judgment below asks whether the left side may be a plain void     */
/*   (not known present, and not definitely a function value), not     */
/*   whether it may be a function value.                               */
/* - A value definition's own answer is the program's boundary,        */
/*   where the boundary rule answers `!_` for a function value:        */
/*   the void pair is again the exact reading, so such a definition    */
/*   compiles. The value definitions that may hold a function value    */
/*   are tracked by name (fnHoldingDefs) for the judgments that do     */
/*   observe one.                                                      */
/* - Inside the program the function value is observable: bound into   */
/*   a call's mouth, or answered by a function definition (whose       */
/*   callers would receive it). A definition that does either is       */
/*   skipped (see the pass in compileProgramLlvm) rather than          */
/*   approximated.                                                     */
/* ------------------------------------------------------------------ */

const PARTIAL_REASON =
  "a call whose argument may be void may answer a function value, which is outside the slice (a later piece)";

/** Is this expression's value void on every path —
 *  a fact the `|` judgment needs in its definite
 *  form? Deliberately narrow: the void literal
 *  (under brackets), a division by a literal zero,
 *  a comparison with a definitely-void operand,
 *  and `|` or closed arithmetic over definitely-
 *  void sides. Anything else is not claimed. */
function mustVoid(node: Tree): boolean {
  switch (node.type) {
    case "void":
      return true;
    case "bracket":
      return mustVoid(node.inner);
    case "literal": {
      const frac = /^-?[0-9]+\/([0-9]+)$/.exec(node.text);
      return frac !== null && BigInt(frac[1] as string) === 0n;
    }
    case "infix": {
      if (node.op === "/") {
        const d = unbracket(node.right);
        return d.type === "literal" && /^-?\d+$/.test(d.text) && BigInt(d.text) === 0n;
      }
      if (COMPARE_OPS.has(node.op)) return mustVoid(node.left) || mustVoid(node.right);
      // `|` and `+ - *`: a void operand alone is
      // survived by the other side, so both sides
      // must be void.
      return mustVoid(node.left) && mustVoid(node.right);
    }
    default:
      return false;
  }
}

/** Is this expression's value a function value on
 *  every path? A call one of whose arguments is
 *  definitely void answers a (partial) function
 *  value under the binding law, whatever the
 *  callee's body does — that, under brackets, and
 *  a `|` whose left side is definitely a plain
 *  void (definitely void, definitely not a
 *  function) over a definitely-function right
 *  side, are the definite cases. Anything else is
 *  not claimed. */
function definitelyFn(node: Tree): boolean {
  switch (node.type) {
    case "bracket":
      return definitelyFn(node.inner);
    case "apply": {
      const args: Tree[] = [];
      let head: Tree = node;
      while (head.type === "apply") {
        args.unshift(head.arg);
        head = head.fn;
      }
      return args.some((a) => mustVoid(a));
    }
    case "infix":
      return (
        node.op === "|" &&
        mustVoid(node.left) &&
        !definitelyFn(node.left) &&
        definitelyFn(node.right)
      );
    default:
      return false;
  }
}

/** May this expression's value be a plain void —
 *  present neither as a value nor as a function
 *  value? Over-approximated (it feeds the `|`
 *  judgment, where claiming it can only widen the
 *  may-function judgment, never narrow it): a side
 *  known present never is, and a definitely-
 *  function side never is; anything else may be. */
function mayBePlainVoid(
  node: Tree,
  scope: ReadonlyMap<string, boolean>,
  presence: PresenceInfo,
  siteDef: string,
): boolean {
  return !exprKp(node, scope, presence, siteDef) && !definitelyFn(node);
}

/** May this expression's value be a function value
 *  (rather than an Int-or-void pair)? Judged with
 *  the presence facts: a call is possibly-partial
 *  when any argument is not known present. A
 *  parameter is never a function value here — a
 *  call site that would pass one is exactly what
 *  the violation walk below refuses, so no
 *  compiled parameter carries one. A name that is
 *  not a parameter reads a value definition: it
 *  may carry a function value exactly when that
 *  definition is in `fnNames` (see fnHoldingDefs).
 *  Monotone in `fnNames`: the `|` side condition
 *  is judged without it, so the fixpoint that
 *  derives `fnNames` settles. */
function mayFnValue(
  node: Tree | BlockBody,
  scope: ReadonlyMap<string, boolean>,
  presence: PresenceInfo,
  siteDef: string,
  fnNames: ReadonlySet<string>,
  resultMayFn: ReadonlySet<string> = new Set(),
): boolean {
  switch (node.type) {
    case "block":
      return node.rows.some((row) =>
        row.type === "branch"
          ? mayFnValue(row.value, scope, presence, siteDef, fnNames, resultMayFn)
          : mayFnValue(row.tree, scope, presence, siteDef, fnNames, resultMayFn),
      );
    case "bracket":
      return mayFnValue(node.inner, scope, presence, siteDef, fnNames, resultMayFn);
    case "name":
      return !scope.has(node.text) && fnNames.has(node.text);
    case "infix": {
      if (node.op !== "|") return false; // arithmetic and comparisons absorb
      // `|`: a function value on the right passes
      // through on the paths where the left side
      // is a plain void. A known-present left side
      // always answers itself; a definitely-
      // function left side absorbs (and filters)
      // on every path. Anything between may be a
      // plain void on some path — even when it
      // may be a function value on another.
      return (
        mayFnValue(node.right, scope, presence, siteDef, fnNames, resultMayFn) &&
        mayBePlainVoid(node.left, scope, presence, siteDef)
      );
    }
    case "apply": {
      const args: Tree[] = [];
      let head: Tree = node;
      while (head.type === "apply") {
        args.unshift(head.arg);
        head = head.fn;
      }
      // The slice check has confined every apply
      // chain reaching here to an exact-arity call
      // at a definition name.
      return args.some((a) => !exprKp(a, scope, presence, siteDef));
    }
    default:
      return false;
  }
}

/** The value definitions that may hold a function
 *  value: their bodies may answer one, reading the
 *  names already known to hold one. Least fixpoint
 *  — mayFnValue is monotone in this set (its `|`
 *  side condition does not consult it), so the
 *  iteration settles, and every member genuinely
 *  may hold a function value given the members
 *  derived before it. Judged over the candidate
 *  compiled set, with that set's presence facts. */
function fnHoldingDefs(candidates: readonly Def[], presence: PresenceInfo): Set<string> {
  const holding = new Set<string>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const def of candidates) {
      if (def.fn || holding.has(def.name)) continue;
      if (mayFnValue(def.body, NO_PARAMS, presence, def.name, holding)) {
        holding.add(def.name);
        grew = true;
      }
    }
  }
  return holding;
}

/** A definition falls outside the slice under the
 *  binding law when a function value would be
 *  observed inside the program: when it passes a
 *  possibly-function value into another call's
 *  mouth, or when it is a function definition whose
 *  own answer may be one (its callers would receive
 *  it). A value definition's own answer may be a
 *  function value freely — that answer is the
 *  program's boundary, where the boundary rule
 *  answers the void pair for it. Judged with the
 *  presence facts of the set the definition was
 *  checked in (the weaker facts — skipping is
 *  conservative and always sound). */
function defMayFnViolation(
  def: Def,
  presence: PresenceInfo,
  fnNames: ReadonlySet<string>,
  resultMayFn: ReadonlySet<string> = new Set(),
): boolean {
  const scope = scopeOfNames(def, presence);
  let bad = false;
  // Inside a static pipeline the intermediate
  // mouths are the pipeline's own joints: a stage
  // answering void leaves the next stage's
  // function, and generation answers the void
  // pair there — the function is never observed,
  // exactly as at the pipeline's answer.
  if (!def.staticFn) {
    walkApplies(def.body, (_head, args) => {
      if (args.some((a) => mayFnValue(a, scope, presence, def.name, fnNames, resultMayFn))) bad = true;
    });
  }
  if (bad) return true;
  // A construction item that may be a function
  // value would store it into a record — observed
  // inside the program, like a mouth binding —
  // even when the construction is a value
  // definition's own answer (the record crosses
  // the boundary carrying the function inside it,
  // and this stage's printer has no spelling for
  // it). This is what keeps an over-application
  // chain standing on a possibly-partial call
  // outside the slice.
  const storesFn = (node: Tree | BlockBody): boolean => {
    switch (node.type) {
      case "block":
        return node.rows.some((row) =>
          row.type === "branch"
            ? storesFn(row.cond) || storesFn(row.value)
            : storesFn(row.tree),
        );
      case "bracket":
        return storesFn(node.inner);
      case "construct":
        return node.items.some(
          (item) => mayFnValue(item, scope, presence, def.name, fnNames, resultMayFn) || storesFn(item),
        );
      case "infix":
        return storesFn(node.left) || storesFn(node.right);
      case "apply": {
        let head: Tree = node;
        while (head.type === "apply") {
          if (storesFn(head.arg)) return true;
          head = head.fn;
        }
        return false;
      }
      default:
        return false;
    }
  };
  if (storesFn(def.body)) return true;
  // A static pipeline may answer a function
  // value when an intermediate stage answers
  // void; its callers are judged by resultMayFn
  // at their own sites, and generation answers
  // the void pair on that path (exact in every
  // position that may consume the call).
  if (def.fn && !def.staticFn) return mayFnValue(def.body, scope, presence, def.name, fnNames, resultMayFn);
  return false;
}

/* ------------------------------------------------------------------ */
/* IR generation. Only definitions that passed the check reach here.   */
/* ------------------------------------------------------------------ */

interface Pair {
  readonly v: string; // i64 SSA name or constant
  readonly p: string; // i32 SSA name or constant (0 = void, 1 = present)
  /** Statically known present (see the presence
   *  analysis): the pair's flag is provably 1, and
   *  `p` is the constant "1". */
  readonly kp: boolean;
}

/** An LLVM symbol for a Sign-derived name: bare when
 *  the name is a safe identifier, quoted with \XX
 *  escapes otherwise. */
function sym(name: string): string {
  if (/^[A-Za-z$._][A-Za-z0-9$._-]*$/.test(name)) return `@${name}`;
  let out = "";
  for (const b of new TextEncoder().encode(name)) {
    const c = String.fromCharCode(b);
    out += /[A-Za-z0-9$._-]/.test(c)
      ? c
      : `\\${b.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return `@"${out}"`;
}

const fnSym = (name: string): string => sym(`fn.${name}`);
/** A fully-proven definition's bare twin (piece
 *  9): bare values in, a bare value out. */
const fnbSym = (name: string): string => sym(`fnb.${name}`);
const getSym = (name: string): string => sym(`get.${name}`);
const memoSym = (name: string, part: "val" | "pres" | "done"): string => sym(`memo.${name}.${part}`);

/** One function's worth of basic blocks under construction. */
class FnGen {
  blocks: { label: string; lines: string[] }[] = [];
  private cur = 0;
  private n = 0;
  env = new Map<string, Pair>();
  /** The shape claims for the enclosing
   *  definition's parameters (empty for a memo
   *  getter): generation reads a get target's and
   *  a construction item's shape from here, and
   *  from the context's claims for the rest. */
  shapeEnv = new Map<string, Shape>();
  /** When set, retPair routes through this hook
   *  instead of returning directly (a memo getter's
   *  store-on-the-way-out). */
  retHook?: (pair: Pair) => void;
  /** A bare function under generation (piece 9's
   *  twin, or any definition under the sharpened
   *  -O3 contract, piece 13 — internal definitions,
   *  memo getters alike): the function returns a
   *  bare i64, so retPair emits `ret i64` with the
   *  pair's carried value — the dropped present
   *  component is the constant 1 by the result
   *  proof (piece 9) or by the -O3 assumption
   *  (piece 13). At the default level never set on
   *  a memo getter (the retHook and the pair
   *  surfaces keep the pair). */
  bare = false;
  /** A static pipeline's body (piece 15): a tail
   *  call whose argument may be void answers the
   *  void pair on that path — the intermediate
   *  stage answered void, so the pipeline's answer
   *  is the next stage's function value, read as
   *  absent in every position that may consume
   *  the call (the binding-law pass judges the
   *  callers). */
  allowTailPartial = false;
  /** Shared subtractions (piece 16): a proven
   *  branch row's d = x - K, stashed by name and
   *  K with the subject's SSA value, for an exact
   *  `x - K` later in the body to reuse. The
   *  condition block dominates every later block
   *  of the body (nested block arms are outside
   *  the slice), so the stash never outlives its
   *  dominance. */
  sharedSubs = new Map<string, { subjectV: string; d: string }>();
  /** Range environment (array-scan piece): the
   *  mouth intervals of the definition under
   *  generation, refined by branch rows as
   *  genBlock descends into arms and fall-through
   *  rows. A dynamic get reads its index's
   *  interval here to elide the negative-index
   *  normalization and the range selects where
   *  the proof stands. Undefined until genBlock
   *  or a dynamic get initializes it. */
  rangeEnv: ReadonlyMap<string, Interval> | undefined;

  constructor() {
    this.blocks.push({ label: "entry", lines: [] });
  }

  fresh(prefix: string): string {
    return `%${prefix}${this.n++}`;
  }

  uniq(): number {
    return this.n++;
  }

  newBlock(label?: string): string {
    const l = label ?? `b${this.n++}`;
    this.blocks.push({ label: l, lines: [] });
    this.cur = this.blocks.length - 1;
    return l;
  }

  emit(s: string): void {
    (this.blocks[this.cur] as { lines: string[] }).lines.push(`  ${s}`);
  }

  /** The label of the block currently being
   *  emitted into (a phi's incoming-block name). */
  curLabel(): string {
    return (this.blocks[this.cur] as { label: string }).label;
  }

  /** An i64 alloca placed in the entry block, for
   *  state a construction's copy loops carry
   *  across blocks (a write cursor). The entry
   *  block dominates every use, wherever in the
   *  function the need arises. */
  entryAlloca(): string {
    const name = this.fresh("cur.");
    (this.blocks[0] as { lines: string[] }).lines.unshift(`  ${name} = alloca i64`);
    return name;
  }

  /** Whether the current block already ends in a
   *  terminator. */
  terminated(): boolean {
    const lines = (this.blocks[this.cur] as { lines: string[] }).lines;
    const last = lines[lines.length - 1];
    return last !== undefined && /^\s*(ret|br|unreachable)\b/.test(last);
  }

  render(header: string): string {
    const body = this.blocks.map((b) => `${b.label}:\n${b.lines.join("\n")}`).join("\n");
    return `define ${header} {\n${body}\n}`;
  }
}

/** i1 (0/1) form of a pair's present flag. */
function pres1(g: FnGen, pair: Pair): string {
  if (pair.p === "0") return "false";
  if (pair.p === "1") return "true";
  const t = g.fresh("p1.");
  g.emit(`${t} = icmp ne i32 ${pair.p}, 0`);
  return t;
}

function emitRetPair(g: FnGen, pair: Pair): void {
  if (g.bare) {
    g.emit(`ret i64 ${pair.v}`);
    return;
  }
  const a = g.fresh("agg.");
  const b = g.fresh("agg.");
  g.emit(`${a} = insertvalue %pair undef, i64 ${pair.v}, 0`);
  g.emit(`${b} = insertvalue %pair ${a}, i32 ${pair.p}, 1`);
  g.emit(`ret %pair ${b}`);
}

/** Return a pair from the function under
 *  construction. A memo getter installs a retHook
 *  so the pair is stored into its memo cells (and
 *  the done flag set) on the way out. */
function retPair(g: FnGen, pair: Pair): void {
  if (g.retHook !== undefined) {
    g.retHook(pair);
    return;
  }
  emitRetPair(g, pair);
}

function splitPair(g: FnGen, callResult: string): Pair {
  const v = g.fresh("rv.");
  const p = g.fresh("rp.");
  g.emit(`${v} = extractvalue %pair ${callResult}, 0`);
  g.emit(`${p} = extractvalue %pair ${callResult}, 1`);
  // A call result is not kp on its own: the
  // callers that hold a presence proof for the
  // call (a kp value definition's getter, a call
  // the analysis proves) upgrade the pair
  // themselves.
  return { v, p, kp: false };
}

interface GenCtx {
  readonly fnArity: ReadonlyMap<string, number>;
  readonly presence: PresenceInfo;
  /** The shape claims generation reads (piece 5):
   *  a get target's shape, a construction item's
   *  shape, and the descriptor a sequence-valued
   *  definition prints by. */
  readonly shapes: ShapeInfo;
  /** Countdown definitions whose loop is erased
   *  (piece 4): name -> the increment operands of
   *  the proven closed form (see closedFormOf). */
  readonly closedForms: ReadonlyMap<string, readonly Tree[]>;
  /** Fully-proven definitions (piece 9): every
   *  mouth kp at every call site and the result
   *  kp. These carry a bare twin, and an all-kp
   *  call site calls it directly. */
  readonly bare: ReadonlySet<string>;
  /** The sharpened -O3 contract (piece 13):
   *  presence is assumed proven and generation is
   *  aggressive — every definition bare, every
   *  generated pair claiming the constant present
   *  bit, every presence test deleted, value
   *  computation exact. Every o3 branch in
   *  generation is guarded by this flag, so the
   *  default module is emitted exactly as before. */
  readonly o3: boolean;
  readonly target: LlvmTarget;
  readonly floatUsed: boolean;
  /** Aliasing-metadata bookkeeping (piece 14),
   *  filled during generation and read at module
   *  assembly: how many copy-site alias scopes
   *  were allocated, and whether any length load
   *  cited the shared !range node — the metadata
   *  definitions are emitted only for what was
   *  used, so a scalar program's module carries
   *  no metadata at all. */
  readonly meta: { copyScopes: number; lengthRange: boolean };
  /** The range claims (piece 16): mouth and
   *  result intervals the shared-subtraction
   *  emission proves its no-overflow from. */
  readonly ranges: RangeInfo;
  /** The compiled definitions by name, for the
   *  shared-subtraction recognition's mouth
   *  lookup at a branch row. */
  readonly defs: ReadonlyMap<string, Def>;
  /** core0.2 heap list: callees whose call sites
   *  mark the heap list tail before the arguments
   *  and release from the back after the call
   *  (may allocate, scalar/char result, program
   *  gate in analyzeHeapRelease). Empty when the
   *  program never allocates, so scalar modules
   *  stay byte-identical. */
  readonly heapRelease: ReadonlySet<string>;
  /** Whether the heap-release program gate stands
   *  (analyzeHeapRelease): an allocating argument
   *  at a call site then also marks/releases, even
   *  when the callee itself never allocates. */
  readonly heapReleaseGate: boolean;
  /** Whether any compiled definition may allocate
   *  a heap record — gates the tail/scratch
   *  globals so scalar modules carry neither. */
  readonly heapUsed: boolean;
  /** Value definitions whose body is a bracketed
   *  construction of literal scalars/chars: the
   *  record is a static constant, the memo cells
   *  start done with its address, and a reference
   *  loads that address invariantly — no getter
   *  call in a loop, so the vessel pointer is
   *  loop-invariant for the backend. */
  readonly staticRecords: ReadonlyMap<string, readonly bigint[]>;
}

/** The shape claims in the shapeOf reader's own
 *  terms (a finalized ShapeInfo's maps are already
 *  total: an unset claim was widened to unknown). */
function shapeStateOf(ctx: GenCtx): ShapeState {
  return {
    values: ctx.shapes.valueShapes,
    results: ctx.shapes.resultShapes,
    presence: ctx.presence,
  };
}

/** The kp scope of the function under generation,
 *  from its environment's pairs — the parameter
 *  facts the presence analysis derived, as
 *  genExpr's call case already reads them. */
function kpScopeOfGen(g: FnGen): Map<string, boolean> {
  const scope = new Map<string, boolean>();
  for (const [name, bound] of g.env) scope.set(name, bound.kp);
  return scope;
}

/** The code-point validity test a char-born
 *  result answers by (piece 6): 0..0x10FFFF
 *  outside the surrogate gap, as an i1 over the
 *  value. */
function genCharValid(g: FnGen, v: string): string {
  const lo = g.fresh("cv.");
  g.emit(`${lo} = icmp sge i64 ${v}, 0`);
  const hi = g.fresh("cv.");
  g.emit(`${hi} = icmp sle i64 ${v}, 1114111`);
  const below = g.fresh("cv.");
  g.emit(`${below} = icmp slt i64 ${v}, 55296`);
  const above = g.fresh("cv.");
  g.emit(`${above} = icmp sgt i64 ${v}, 57343`);
  const gap = g.fresh("cv.");
  g.emit(`${gap} = or i1 ${below}, ${above}`);
  const inRange = g.fresh("cv.");
  g.emit(`${inRange} = and i1 ${lo}, ${hi}`);
  const valid = g.fresh("cv.");
  g.emit(`${valid} = and i1 ${inRange}, ${gap}`);
  return valid;
}

/* ------------------------------------------------------------------ */
/* Double-double Float (2026-12-15): a Number as an unevaluated pair   */
/* (hi, lo) of f64 in one 128-bit SIMD register (<2 x double> — NEON   */
/* on aarch64, SSE2 on x86-64, scalarized fadd.d on riscv64 without   */
/* V), ~106-bit mantissa. fp128 is a software libcall on every        */
/* target (probes/auto-fpu), so the pair is the 128-bit form. The     */
/* pair rides the heap as a box record [2, hi bits, lo bits] in the   */
/* pair convention's i64; presence is the pair's flag as always.      */
/* ------------------------------------------------------------------ */

interface DD {
  readonly hi: string;
  readonly lo: string;
}

const f64view = new DataView(new ArrayBuffer(8));
function f64Bits(v: number): bigint {
  f64view.setFloat64(0, v);
  return f64view.getBigUint64(0);
}
function f64FromBits(b: bigint): number {
  f64view.setBigUint64(0, b);
  return f64view.getFloat64(0);
}
/** An f64 as an exact IR constant: the hex bit
 *  pattern LLVM reads as the IEEE value. */
function f64Const(v: number): string {
  return `0x${f64Bits(v).toString(16).toUpperCase().padStart(16, "0")}`;
}

/** Round a/d to the nearest integer, ties to even
 *  (a, d positive). */
function roundDiv(a: bigint, d: bigint): bigint {
  const q = a / d;
  const r = a % d;
  const twice = r * 2n;
  if (twice > d || (twice === d && (q & 1n) === 1n)) return q + 1n;
  return q;
}

/** The nearest f64 to the rational num/den
 *  (den positive), ties to even, subnormals
 *  included. */
function rationalToF64(num: bigint, den: bigint): number {
  if (num === 0n) return 0;
  const sign = num < 0n ? 1n << 63n : 0n;
  const a = num < 0n ? -num : num;
  // e = floor(log2(a/den))
  let e = a.toString(2).length - den.toString(2).length;
  const cmpShift = (k: number): number => {
    // sign of a/den - 2^k
    if (k >= 0) {
      const rhs = den << BigInt(k);
      return a < rhs ? -1 : a > rhs ? 1 : 0;
    }
    const lhs = a << BigInt(-k);
    return lhs < den ? -1 : lhs > den ? 1 : 0;
  };
  while (cmpShift(e) < 0) e--;
  while (cmpShift(e + 1) >= 0) e++;
  if (e < -1022) {
    // Subnormal: multiples of 2^-1074.
    const m = roundDiv(a << 1074n, den);
    return f64FromBits(sign | m);
  }
  // Mantissa of 53 bits: round(a/den * 2^(52-e)).
  const shift = 52 - e;
  let m = shift >= 0 ? roundDiv(a << BigInt(shift), den) : roundDiv(a, den << BigInt(-shift));
  if (m === 1n << 53n) {
    m >>= 1n;
    e++;
  }
  if (e > 1023) return f64FromBits(sign | (0x7ffn << 52n));
  return f64FromBits(sign | (BigInt(e + 1023) << 52n) | (m - (1n << 52n)));
}

/** A float literal's double-double: hi the nearest
 *  f64, lo the nearest f64 to the exact residual
 *  of the decimal spelling against hi (BigInt
 *  rational), so 0.1 keeps its tail past f64. */
function floatLiteralDD(text: string): { hi: number; lo: number } {
  const fracLit = /^(-?[0-9]+)\/([0-9]+)$/.exec(text);
  if (fracLit !== null) {
    // A fraction literal's exact rational, through the
    // same residual path as the decimal spelling.
    const num = BigInt(fracLit[1] as string);
    const den = BigInt(fracLit[2] as string);
    const hi = rationalToF64(num, den);
    const bits = f64Bits(hi);
    const expField = Number((bits >> 52n) & 0x7ffn);
    const fracBits = bits & ((1n << 52n) - 1n);
    let mant: bigint;
    let e2: number;
    if (expField === 0) { mant = fracBits; e2 = -1074; }
    else { mant = fracBits | (1n << 52n); e2 = expField - 1075; }
    if ((bits >> 63n) === 1n) mant = -mant;
    let rNum: bigint;
    let rDen: bigint;
    if (e2 >= 0) { rNum = num - mant * (1n << BigInt(e2)) * den; rDen = den; }
    else { rNum = num * (1n << BigInt(-e2)) - mant * den; rDen = den * (1n << BigInt(-e2)); }
    return { hi, lo: rationalToF64(rNum, rDen) };
  }
  const hi = Number(text);
  const m = /^(-?)([0-9]+)\.([0-9]+)$/.exec(text) as RegExpExecArray;
  let digits = ((m[2] as string) + (m[3] as string)).replace(/^0+/, "");
  let exp10 = -(m[3] as string).length;
  if (digits === "") return { hi: 0, lo: 0 };
  if (digits.length > 120) {
    exp10 += digits.length - 120;
    digits = digits.slice(0, 120);
  }
  let num = BigInt(digits);
  let den = 1n;
  if (exp10 >= 0) num *= 10n ** BigInt(exp10);
  else den = 10n ** BigInt(-exp10);
  if ((m[1] as string) === "-") num = -num;
  // hi as mantissa * 2^e2, exactly.
  const bits = f64Bits(hi);
  const expField = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & ((1n << 52n) - 1n);
  let mant: bigint;
  let e2: number;
  if (expField === 0) {
    mant = frac;
    e2 = -1074;
  } else {
    mant = frac | (1n << 52n);
    e2 = expField - 1075;
  }
  if ((bits >> 63n) === 1n) mant = -mant;
  // residual = num/den - mant*2^e2 over a common
  // denominator.
  let rNum: bigint;
  let rDen: bigint;
  if (e2 >= 0) {
    rNum = num - mant * (1n << BigInt(e2)) * den;
    rDen = den;
  } else {
    rNum = num * (1n << BigInt(-e2)) - mant * den;
    rDen = den * (1n << BigInt(-e2));
  }
  return { hi, lo: rationalToF64(rNum, rDen) };
}

function ddVec(g: FnGen, dd: DD): string {
  const v0 = g.fresh("ddv.");
  g.emit(`${v0} = insertelement <2 x double> poison, double ${dd.hi}, i32 0`);
  const v = g.fresh("ddv.");
  g.emit(`${v} = insertelement <2 x double> ${v0}, double ${dd.lo}, i32 1`);
  return v;
}

/** Box a double-double on the heap: [2, hi, lo],
 *  the lanes stored as one <2 x double>. Answers
 *  the box pointer as the pair's i64. */
function genDDBox(g: FnGen, dd: DD): string {
  const base = genAlloc(g, "3");
  heapStore(g, base, "0", "2");
  const at = g.fresh("ddat.");
  g.emit(`${at} = getelementptr i8, ptr ${base}, i64 8`);
  g.emit(`store <2 x double> ${ddVec(g, dd)}, ptr ${at}, align 8`);
  const v = g.fresh("ddbox.");
  g.emit(`${v} = ptrtoint ptr ${base} to i64`);
  return v;
}

/** Load a float pair's lanes. A void pair's i64 is
 *  no pointer, so the load stands on the zero box
 *  under the presence select, as record loads
 *  stand under their guard. */
function genDDLoad(g: FnGen, pair: Pair, ctx: GenCtx): DD {
  let base: string;
  if (ctx.o3 || pair.kp) {
    base = intToPtr(g, pair.v);
  } else {
    const raw = intToPtr(g, pair.v);
    const sel = g.fresh("ddsel.");
    g.emit(`${sel} = select i1 ${pres1(g, pair)}, ptr ${raw}, ptr @sign_float_zero`);
    base = sel;
  }
  const at = g.fresh("ddat.");
  g.emit(`${at} = getelementptr i8, ptr ${base}, i64 8`);
  const vec = g.fresh("ddvec.");
  g.emit(`${vec} = load <2 x double>, ptr ${at}, align 8`);
  const hi = g.fresh("ddhi.");
  g.emit(`${hi} = extractelement <2 x double> ${vec}, i32 0`);
  const lo = g.fresh("ddlo.");
  g.emit(`${lo} = extractelement <2 x double> ${vec}, i32 1`);
  return { hi, lo };
}

/** An Int pair as a double-double, exactly: split
 *  at 32 bits, both halves exact in f64, two-sum
 *  joins them. A char joins by its code. */
function genDDFromScalar(g: FnGen, pair: Pair, shape: Shape): DD {
  if (shape.kind === "char") {
    const hi = g.fresh("ddhi.");
    g.emit(`${hi} = sitofp i64 ${pair.v} to double`);
    return { hi, lo: "0.000000e+00" };
  }
  const hiPart = g.fresh("ddhp.");
  g.emit(`${hiPart} = ashr i64 ${pair.v}, 32`);
  const loPart = g.fresh("ddlp.");
  g.emit(`${loPart} = and i64 ${pair.v}, 4294967295`);
  const a = g.fresh("dda.");
  g.emit(`${a} = sitofp i64 ${hiPart} to double`);
  const scaled = g.fresh("dds.");
  g.emit(`${scaled} = fmul double ${a}, 0x41F0000000000000`);
  const b = g.fresh("ddb.");
  g.emit(`${b} = uitofp i64 ${loPart} to double`);
  return genDDQuickTwoSum(g, scaled, b);
}

/** Knuth two-sum: s = a + b, e the exact error. */
function genDDTwoSum(g: FnGen, a: string, b: string): DD {
  const s = g.fresh("dds.");
  g.emit(`${s} = fadd double ${a}, ${b}`);
  const bb = g.fresh("ddbb.");
  g.emit(`${bb} = fsub double ${s}, ${a}`);
  const sa = g.fresh("ddsa.");
  g.emit(`${sa} = fsub double ${s}, ${bb}`);
  const e1 = g.fresh("dde.");
  g.emit(`${e1} = fsub double ${a}, ${sa}`);
  const e2 = g.fresh("dde.");
  g.emit(`${e2} = fsub double ${b}, ${bb}`);
  const e = g.fresh("dde.");
  g.emit(`${e} = fadd double ${e1}, ${e2}`);
  return { hi: s, lo: e };
}

/** Quick two-sum, |a| >= |b| in the standing
 *  uses: hi = a + b, lo the exact remainder. */
function genDDQuickTwoSum(g: FnGen, a: string, b: string): DD {
  const hi = g.fresh("ddhi.");
  g.emit(`${hi} = fadd double ${a}, ${b}`);
  const d = g.fresh("ddd.");
  g.emit(`${d} = fsub double ${hi}, ${a}`);
  const lo = g.fresh("ddlo.");
  g.emit(`${lo} = fsub double ${b}, ${d}`);
  return { hi, lo };
}

function genDDAdd(g: FnGen, a: DD, b: DD): DD {
  const s = genDDTwoSum(g, a.hi, b.hi);
  const lo0 = g.fresh("ddlo.");
  g.emit(`${lo0} = fadd double ${a.lo}, ${b.lo}`);
  const lo = g.fresh("ddlo.");
  g.emit(`${lo} = fadd double ${lo0}, ${s.lo}`);
  return genDDQuickTwoSum(g, s.hi, lo);
}

function genDDNeg(g: FnGen, a: DD): DD {
  const hi = g.fresh("ddhi.");
  g.emit(`${hi} = fneg double ${a.hi}`);
  const lo = g.fresh("ddlo.");
  g.emit(`${lo} = fneg double ${a.lo}`);
  return { hi, lo };
}

/** Dekker split for the product error where the
 *  target has no FMA in its baseline (x86-64). */
function genDDSplit(g: FnGen, a: string): DD {
  const t = g.fresh("ddt.");
  g.emit(`${t} = fmul double ${a}, 0x41A0000002000000`);
  const hi = g.fresh("ddhi.");
  g.emit(`${hi} = fsub double ${t}, ${a}`);
  const big = g.fresh("ddbig.");
  g.emit(`${big} = fsub double ${t}, ${hi}`);
  const lo = g.fresh("ddlo.");
  g.emit(`${lo} = fsub double ${a}, ${big}`);
  return { hi: big, lo };
}

function genDDMul(g: FnGen, a: DD, b: DD, ctx: GenCtx): DD {
  const p = g.fresh("ddp.");
  g.emit(`${p} = fmul double ${a.hi}, ${b.hi}`);
  let err: string;
  if (ctx.target === "x86-64") {
    const as = genDDSplit(g, a.hi);
    const bs = genDDSplit(g, b.hi);
    const t1 = g.fresh("dde.");
    g.emit(`${t1} = fmul double ${as.hi}, ${bs.hi}`);
    const t2 = g.fresh("dde.");
    g.emit(`${t2} = fsub double ${t1}, ${p}`);
    const t3 = g.fresh("dde.");
    g.emit(`${t3} = fmul double ${as.hi}, ${bs.lo}`);
    const t4 = g.fresh("dde.");
    g.emit(`${t4} = fadd double ${t2}, ${t3}`);
    const t5 = g.fresh("dde.");
    g.emit(`${t5} = fmul double ${as.lo}, ${bs.hi}`);
    const t6 = g.fresh("dde.");
    g.emit(`${t6} = fadd double ${t4}, ${t5}`);
    const t7 = g.fresh("dde.");
    g.emit(`${t7} = fmul double ${as.lo}, ${bs.lo}`);
    err = g.fresh("dde.");
    g.emit(`${err} = fadd double ${t6}, ${t7}`);
  } else {
    // aarch64 NEON and riscv64 both carry FMA:
    // the product error in one instruction.
    const negP = g.fresh("ddnp.");
    g.emit(`${negP} = fneg double ${p}`);
    err = g.fresh("dde.");
    g.emit(`${err} = call double @llvm.fma.f64(double ${a.hi}, double ${b.hi}, double ${negP})`);
  }
  const c1 = g.fresh("ddc.");
  g.emit(`${c1} = fmul double ${a.hi}, ${b.lo}`);
  const c2 = g.fresh("ddc.");
  g.emit(`${c2} = fmul double ${a.lo}, ${b.hi}`);
  const e1 = g.fresh("dde.");
  g.emit(`${e1} = fadd double ${err}, ${c1}`);
  const e2 = g.fresh("dde.");
  g.emit(`${e2} = fadd double ${e1}, ${c2}`);
  return genDDQuickTwoSum(g, p, e2);
}

function genDDDiv(g: FnGen, a: DD, b: DD, ctx: GenCtx): DD {
  const q1 = g.fresh("ddq.");
  g.emit(`${q1} = fdiv double ${a.hi}, ${b.hi}`);
  const prod = genDDMul(g, { hi: q1, lo: "0.000000e+00" }, b, ctx);
  const rem = genDDAdd(g, a, genDDNeg(g, prod));
  const q2 = g.fresh("ddq.");
  g.emit(`${q2} = fdiv double ${rem.hi}, ${b.hi}`);
  return genDDQuickTwoSum(g, q1, q2);
}

function genDDArith(g: FnGen, op: string, a: DD, b: DD, ctx: GenCtx): DD {
  if (op === "+") return genDDAdd(g, a, b);
  if (op === "-") return genDDAdd(g, a, genDDNeg(g, b));
  if (op === "*") return genDDMul(g, a, b, ctx);
  return genDDDiv(g, a, b, ctx);
}

/** The truth of a DD comparison: hi decides, lo
 *  breaks the tie. NaN cannot stand in a present
 *  float (non-finite answers !_ at birth), so the
 *  ordered predicates are exact. */
function genDDCompare(g: FnGen, op: string, a: DD, b: DD): string {
  const hiPred =
    op === "<" ? "olt" : op === ">" ? "ogt" : op === "<=" ? "ole" : op === ">=" ? "oge" : "oeq";
  if (op === "=" || op === "==") {
    const h = g.fresh("ddcmp.");
    g.emit(`${h} = fcmp oeq double ${a.hi}, ${b.hi}`);
    const l = g.fresh("ddcmp.");
    g.emit(`${l} = fcmp oeq double ${a.lo}, ${b.lo}`);
    const t = g.fresh("ddcmp.");
    g.emit(`${t} = and i1 ${h}, ${l}`);
    return t;
  }
  const strict = g.fresh("ddcmp.");
  g.emit(`${strict} = fcmp ${op === "<" || op === "<=" ? "olt" : "ogt"} double ${a.hi}, ${b.hi}`);
  const eq = g.fresh("ddcmp.");
  g.emit(`${eq} = fcmp oeq double ${a.hi}, ${b.hi}`);
  const loT = g.fresh("ddcmp.");
  g.emit(`${loT} = fcmp ${hiPred} double ${a.lo}, ${b.lo}`);
  const tie = g.fresh("ddcmp.");
  g.emit(`${tie} = and i1 ${eq}, ${loT}`);
  const t = g.fresh("ddcmp.");
  g.emit(`${t} = or i1 ${strict}, ${tie}`);
  return t;
}

function genArith(g: FnGen, op: string, l: Tree, r: Tree, selfName: string | undefined, site: string | undefined, ctx: GenCtx): Pair {
  // Float arithmetic (double-double piece): a
  // float side lifts the operation; the other
  // side joins exactly. Both present, the answer
  // is the boxed DD, present exactly when finite
  // (division by zero and overflow answer !_ —
  // no silent infinities). One side void, the
  // survivor stands whole, as the law reads.
  {
    const state0 = shapeStateOf(ctx);
    const ls = shapeOfTotal(l, g.shapeEnv, kpScopeOfGen(g), state0, site as string);
    const rs = shapeOfTotal(r, g.shapeEnv, kpScopeOfGen(g), state0, site as string);
    if (ls.kind === "float" || rs.kind === "float") {
      const L = genExpr(g, l, false, selfName, site, ctx) as Pair;
      const R = genExpr(g, r, false, selfName, site, ctx) as Pair;
      const a = ls.kind === "float" ? genDDLoad(g, L, ctx) : genDDFromScalar(g, L, ls);
      const b = rs.kind === "float" ? genDDLoad(g, R, ctx) : genDDFromScalar(g, R, rs);
      const out = genDDArith(g, op, a, b, ctx);
      const box = genDDBox(g, out);
      if (ctx.o3) return { v: box, p: "1", kp: true };
      const lp = pres1(g, L);
      const rp = pres1(g, R);
      const both = g.fresh("both.");
      g.emit(`${both} = and i1 ${lp}, ${rp}`);
      const finHi = g.fresh("ddfin.");
      g.emit(`${finHi} = fcmp olt double ${out.hi}, 0x7FF0000000000000`);
      const finLo = g.fresh("ddfin.");
      g.emit(`${finLo} = fcmp ogt double ${out.hi}, 0xFFF0000000000000`);
      const finite = g.fresh("ddfin.");
      g.emit(`${finite} = and i1 ${finHi}, ${finLo}`);
      const either = g.fresh("either.");
      g.emit(`${either} = or i1 ${lp}, ${rp}`);
      const presFinal = g.fresh("pres.");
      g.emit(`${presFinal} = select i1 ${both}, i1 ${finite}, i1 ${either}`);
      const surv = g.fresh("surv.");
      g.emit(`${surv} = select i1 ${lp}, i64 ${L.v}, i64 ${R.v}`);
      const val = g.fresh("val.");
      g.emit(`${val} = select i1 ${both}, i64 ${box}, i64 ${surv}`);
      const pres = g.fresh("pres32.");
      g.emit(`${pres} = zext i1 ${presFinal} to i32`);
      return { v: val, p: pres, kp: false };
    }
  }
  // A shared subtraction (piece 16): an exact
  // `x - K` whose difference a proven branch row
  // already computed for its test reuses that
  // value — the wrapping subtraction's own
  // answer, present as the proven path below
  // would claim it. A char-born subtraction
  // keeps its validity check and never reuses.
  if (op === "-") {
    const lt = unbracket(l);
    const k = literalScalarValue(unbracket(r));
    if (lt.type === "name" && k !== undefined && k !== 0n) {
      const hit = g.sharedSubs.get(`${lt.text}\0${k}`);
      const bound = g.env.get(lt.text);
      if (hit !== undefined && bound !== undefined && bound.v === hit.subjectV && bound.kp) {
        const state = shapeStateOf(ctx);
        const charBirth =
          (shapeOfTotal(l, g.shapeEnv, kpScopeOfGen(g), state, site as string).kind === "char") !==
          (shapeOfTotal(r, g.shapeEnv, kpScopeOfGen(g), state, site as string).kind === "char");
        if (!charBirth) return { v: hit.d, p: "1", kp: true };
      }
    }
  }
  const L = genExpr(g, l, false, selfName, site, ctx) as Pair;
  const R = genExpr(g, r, false, selfName, site, ctx) as Pair;
  // The char birth (piece 6): exactly one char
  // side under `+` / `-` bears a char, whose
  // presence turns on the result being a code
  // point a char can stand for; the surviving
  // side's birth is untouched by the check.
  const state = shapeStateOf(ctx);
  const charBirth =
    (op === "+" || op === "-") &&
    (shapeOfTotal(l, g.shapeEnv, kpScopeOfGen(g), state, site as string).kind === "char") !==
      (shapeOfTotal(r, g.shapeEnv, kpScopeOfGen(g), state, site as string).kind === "char");
  // Proven path: both operands known present — the
  // plain operation, no surviving-side selects.
  // Division also needs a divisor known nonzero
  // (a nonzero literal), otherwise the result's
  // presence still depends on the divisor's value.
  // Under the sharpened -O3 contract (piece 13)
  // presence is assumed proven, so this path is
  // unconditional: the plain operation, division
  // the plain sdiv with no zero check (a zero
  // divisor is outside the contract and traps),
  // and no char-birth validity check.
  if (ctx.o3 || (L.kp && R.kp && (op !== "/" || isNonzeroLiteral(r)))) {
    const opV = g.fresh("op.");
    if (op === "/") {
      g.emit(`${opV} = sdiv i64 ${L.v}, ${R.v}`);
    } else {
      const instr = op === "+" ? "add" : op === "-" ? "sub" : "mul";
      g.emit(`${opV} = ${instr} i64 ${L.v}, ${R.v}`);
    }
    if (charBirth && !ctx.o3) {
      const valid = genCharValid(g, opV);
      const pres = g.fresh("pres32.");
      g.emit(`${pres} = zext i1 ${valid} to i32`);
      return { v: opV, p: pres, kp: false };
    }
    return { v: opV, p: "1", kp: true };
  }
  const lp = pres1(g, L);
  const rp = pres1(g, R);
  const both = g.fresh("both.");
  g.emit(`${both} = and i1 ${lp}, ${rp}`);
  let opV: string;
  if (op === "/") {
    const isZero = g.fresh("dz.");
    const safe = g.fresh("safe.");
    g.emit(`${isZero} = icmp eq i64 ${R.v}, 0`);
    g.emit(`${safe} = select i1 ${isZero}, i64 1, i64 ${R.v}`);
    opV = g.fresh("op.");
    g.emit(`${opV} = sdiv i64 ${L.v}, ${safe}`);
  } else {
    const instr = op === "+" ? "add" : op === "-" ? "sub" : "mul";
    opV = g.fresh("op.");
    g.emit(`${opV} = ${instr} i64 ${L.v}, ${R.v}`);
  }
  // The surviving side when exactly one operand is void.
  const surv = g.fresh("surv.");
  g.emit(`${surv} = select i1 ${lp}, i64 ${L.v}, i64 ${R.v}`);
  const val = g.fresh("val.");
  g.emit(`${val} = select i1 ${both}, i64 ${opV}, i64 ${surv}`);
  let presI1: string;
  if (op === "/") {
    const nz = g.fresh("nz.");
    g.emit(`${nz} = icmp ne i64 ${R.v}, 0`);
    const either = g.fresh("either.");
    g.emit(`${either} = or i1 ${lp}, ${rp}`);
    presI1 = g.fresh("pres.");
    g.emit(`${presI1} = select i1 ${both}, i1 ${nz}, i1 ${either}`);
  } else {
    presI1 = g.fresh("pres.");
    g.emit(`${presI1} = or i1 ${lp}, ${rp}`);
    if (charBirth) {
      // With both sides present the char birth's
      // validity decides; a lone survivor stands
      // as it is.
      const valid = genCharValid(g, opV);
      const cp = g.fresh("pres.");
      g.emit(`${cp} = select i1 ${both}, i1 ${valid}, i1 ${presI1}`);
      presI1 = cp;
    }
  }
  const pres = g.fresh("pres32.");
  g.emit(`${pres} = zext i1 ${presI1} to i32`);
  return { v: val, p: pres, kp: false };
}

/** The unit a literal tree carries, when it is the
 *  number family's 0 or 1 written as a literal: Int or
 *  Float spelling (the value decides, so -0 is the
 *  unit 0 too). Word spellings are bit-words, not
 *  units — the value stage's reading, mirrored.
 *  (Float spellings are outside this slice at the
 *  checker, so only the Int spellings reach the helper
 *  here.) */
function unitLiteralValue(tree: Tree): number | undefined {
  const t = unbracket(tree);
  if (t.type !== "literal") return undefined;
  if (/^-?[0-9]+$/u.test(t.text)) {
    const n = BigInt(t.text);
    return n === 0n ? 0 : n === 1n ? 1 : undefined;
  }
  if (/^-?[0-9]+\.[0-9]+$/u.test(t.text)) {
    const v = Number(t.text);
    return v === 0 ? 0 : v === 1 ? 1 : undefined;
  }
  const frac = /^(-?[0-9]+)\/([0-9]+)$/u.exec(t.text);
  if (frac !== null) {
    const num = BigInt(frac[1] as string);
    const den = BigInt(frac[2] as string);
    if (den === 0n) return undefined;
    return num === 0n ? 0 : num === den ? 1 : undefined;
  }
  return undefined;
}

/** The unit form's carried-value choice, mirroring the
 *  value stage (2026-12-06): in one of the six unit
 *  forms — the unit on the left, a subject expression
 *  (not a bare literal) on the right, the unit 0 with
 *  any order operator or the unit 1 with only `<=` /
 *  `>=` — a true comparison carries the subject's
 *  value, not the left's. `1 < x` and `1 > x` are not
 *  unit forms and keep the left. */
function unitFormSubjectOnRight(op: string, left: Tree, right: Tree): boolean {
  if (op !== "<" && op !== "<=" && op !== ">" && op !== ">=") return false;
  const lu = unitLiteralValue(left);
  if (lu === undefined) return false;
  if (unitLiteralValue(right) !== undefined || unbracket(right).type === "literal") return false;
  return lu === 0 || op === "<=" || op === ">=";
}

/** The truth bit of a comparison: both operands
 *  present, and the comparison holding — which is
 *  exactly the presence of the pair genCompare
 *  builds, as an i1. Generates the operands and
 *  the fold, nothing else. Answers undefined where
 *  genCompare answers the void pair before any
 *  fold: the `==` birth mismatch below, whose
 *  operands have still evaluated. */
function genCompareTruth(
  g: FnGen,
  op: string,
  l: Tree,
  r: Tree,
  selfName: string | undefined,
  site: string | undefined,
  ctx: GenCtx,
): { L: Pair; R: Pair; t: string } | undefined {
  const L = genExpr(g, l, false, selfName, site, ctx) as Pair;
  const R = genExpr(g, r, false, selfName, site, ctx) as Pair;
  // Deep equality is birth-sensitive (piece 6):
  // `==` between a char-born side and a
  // number-born side is `!_` on every path, even
  // where the codes agree. The operands have
  // still evaluated; the answer is the void pair.
  {
    const state = shapeStateOf(ctx);
    const lk = shapeOfTotal(l, g.shapeEnv, kpScopeOfGen(g), state, site as string).kind;
    const rk = shapeOfTotal(r, g.shapeEnv, kpScopeOfGen(g), state, site as string).kind;
    if (op === "==") {
      // Birth-sensitive: a float beside a non-float,
      // a char beside a non-char, is !_ on every path.
      if ((lk === "float") !== (rk === "float")) return undefined;
      if ((lk === "char") !== (rk === "char")) return undefined;
    }
    if (lk === "float" || rk === "float") {
      const a = lk === "float" ? genDDLoad(g, L, ctx) : genDDFromScalar(g, L, { kind: lk } as Shape);
      const b = rk === "float" ? genDDLoad(g, R, ctx) : genDDFromScalar(g, R, { kind: rk } as Shape);
      const c = genDDCompare(g, op, a, b);
      if (ctx.o3) return { L, R, t: c };
      const lp = pres1(g, L);
      const rp = pres1(g, R);
      const both = g.fresh("both.");
      g.emit(`${both} = and i1 ${lp}, ${rp}`);
      const t = g.fresh("t.");
      g.emit(`${t} = and i1 ${both}, ${c}`);
      return { L, R, t };
    }
  }
  const pred =
    op === "<" ? "slt" : op === ">" ? "sgt" : op === "<=" ? "sle" : op === ">=" ? "sge" : "eq";
  if (ctx.o3) {
    // The -O3 contract (piece 11): the truth is
    // the plain icmp on the carried operands —
    // no operand-presence fold. A void operand
    // is a possibly-void value consumed without
    // branching, outside the contract; its
    // carried value is what compares.
    const c = g.fresh("cmp.");
    g.emit(`${c} = icmp ${pred} i64 ${L.v}, ${R.v}`);
    return { L, R, t: c };
  }
  const lp = pres1(g, L);
  const rp = pres1(g, R);
  const c = g.fresh("cmp.");
  g.emit(`${c} = icmp ${pred} i64 ${L.v}, ${R.v}`);
  const both = g.fresh("both.");
  g.emit(`${both} = and i1 ${lp}, ${rp}`);
  const t = g.fresh("t.");
  g.emit(`${t} = and i1 ${both}, ${c}`);
  return { L, R, t };
}

function genCompare(g: FnGen, op: string, l: Tree, r: Tree, selfName: string | undefined, site: string | undefined, ctx: GenCtx): Pair {
  const core = genCompareTruth(g, op, l, r, selfName, site, ctx);
  if (core === undefined) {
    // The `==` birth mismatch: static void at the
    // default level; under the sharpened -O3
    // contract (piece 13) the carried 0 claimed
    // present (condition position still reads the
    // mismatch as false — a value fact, exact).
    return ctx.o3 ? { v: "0", p: "1", kp: true } : { v: "0", p: "0", kp: false };
  }
  // A true comparison carries the left value (only its
  // presence is ever consumed in this slice) — or the
  // subject's, under the unit form; false is void.
  const carried = unitFormSubjectOnRight(op, l, r) ? core.R.v : core.L.v;
  if (ctx.o3) {
    // The sharpened -O3 contract (piece 13): the
    // carried value with the constant bit — no
    // select, no zext. A false comparison's carried
    // value flows where the oracle's `!_` would
    // have been branched on: outside the contract,
    // pinned loud. (The truth icmp above is still
    // generated: its operands' evaluation is exact,
    // and the backend deletes the dead icmp.)
    return { v: carried, p: "1", kp: true };
  }
  const val = g.fresh("val.");
  g.emit(`${val} = select i1 ${core.t}, i64 ${carried}, i64 0`);
  const pres = g.fresh("pres32.");
  g.emit(`${pres} = zext i1 ${core.t} to i32`);
  // A comparison's presence depends on its truth —
  // never kp, whatever its operands are.
  return { v: val, p: pres, kp: false };
}

/** A comparison in branch-condition position
 *  (piece 10): the row's test consumes only the
 *  pair's presence, so generate the truth bit and
 *  nothing else — no carried-value select, no
 *  zext / icmp-ne round trip through i32. The bit
 *  is the pair's presence by construction (the
 *  shared genCompareTruth core): a void operand,
 *  a comparison not holding, a unit form, and a
 *  composed chain — whose inner comparison stays
 *  on the pair path, its carried value feeding
 *  this fold — all read exactly as the pair reads
 *  today. */
function genCompareCond(
  g: FnGen,
  op: string,
  l: Tree,
  r: Tree,
  selfName: string | undefined,
  site: string | undefined,
  ctx: GenCtx,
): string {
  const core = genCompareTruth(g, op, l, r, selfName, site, ctx);
  return core === undefined ? "false" : core.t;
}

function genOr(g: FnGen, l: Tree, r: Tree, selfName: string | undefined, site: string | undefined, ctx: GenCtx): Pair {
  const L = genExpr(g, l, false, selfName, site, ctx) as Pair;
  const R = genExpr(g, r, false, selfName, site, ctx) as Pair;
  // `|` answers the left side when present; a kp
  // left side is always the answer. (Both sides
  // were still generated above — evaluation is
  // unchanged.) Under the sharpened -O3 contract
  // (piece 13) the left is assumed present: the
  // rescue never fires, and its test is deleted.
  if (ctx.o3 || L.kp) return { v: L.v, p: "1", kp: true };
  const lp = pres1(g, L);
  const val = g.fresh("val.");
  g.emit(`${val} = select i1 ${lp}, i64 ${L.v}, i64 ${R.v}`);
  // With the left side unproven, the result is
  // present exactly when either side is — so a kp
  // right side makes the result kp outright.
  if (R.kp) return { v: val, p: "1", kp: true };
  const rp = pres1(g, R);
  const either = g.fresh("either.");
  g.emit(`${either} = or i1 ${lp}, ${rp}`);
  const pres = g.fresh("pres32.");
  g.emit(`${pres} = zext i1 ${either} to i32`);
  return { v: val, p: pres, kp: false };
}

/* ------------------------------------------------------------------ */
/* The heap and sequences (piece 5; core0.2 heap list). The bump       */
/* pointer is an IR global over the area the module declares in its    */
/* own section; a record is [length, elements...] at an 8-byte         */
/* stride. Every allocation is a node of a bidirectional linked        */
/* list: a 3-slot header [prev, next, slots|pin] stands before the     */
/* record base, @sign_heap_tail holds the last node, and a scalar-     */
/* result call releases from the back to a mark (genHeapRelease).      */
/* Generation follows the shape claims: a pair whose shape is a        */
/* record shape carries a record pointer in its i64 whenever it is     */
/* present, and every load from a record is guarded by the pair's      */
/* presence, because a void pair's i64 is no pointer.                  */
/* ------------------------------------------------------------------ */

/** Which definitions may allocate a heap record,
 *  transitively: a construction, product, struct,
 *  string literal, get (slice copy), pattern
 *  mouth (spread-rest copy), a call to a
 *  may-allocate definition, or a reference to a
 *  may-allocate value definition (its getter).
 *  A sound over-reading: dead branches count. */
function analyzeMayAlloc(defs: readonly Def[], shapes?: ShapeInfo): Set<string> {
  const byName = new Map(defs.map((d) => [d.name, d]));
  const direct = new Map<string, { alloc: boolean; refs: Set<string> }>();
  const walk = (node: unknown, acc: { alloc: boolean; refs: Set<string> }): void => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const x of node) walk(x, acc);
      return;
    }
    const t = node as { type?: string; text?: string; op?: string; inner?: unknown };
    switch (t.type) {
      case "construct":
      case "product":
      case "struct":
      case "lambda":
      case "compose":
      case "pointfree":
        acc.alloc = true;
        break;
      case "literal":
        if (typeof t.text === "string" && (t.text.startsWith("`") || (/^-?[0-9]+\.[0-9]+$/.test(t.text) || /^-?[0-9]+\/[0-9]+$/.test(t.text)))) acc.alloc = true;
        break;
      case "infix":
        if (t.op === "'") acc.alloc = true;
        break;
      case "bracket": {
        const inner = t.inner as { type?: string } | undefined;
        if (inner?.type === "bracket" || inner?.type === "construct") acc.alloc = true;
        break;
      }
      case "name":
        if (typeof t.text === "string" && byName.has(t.text)) acc.refs.add(t.text);
        break;
      default:
        break;
    }
    for (const v of Object.values(node)) walk(v, acc);
  };
  for (const d of defs) {
    const acc = { alloc: (d.mapAffine !== undefined && shapes !== undefined && ((shapes.paramShapes.get(d.name)?.[0] as Shape | undefined)?.kind === "seq" || (shapes.paramShapes.get(d.name)?.[0] as Shape | undefined)?.kind === "exact")) || d.mouths.some((m) => m.kind === "pattern"), refs: new Set<string>() };
    walk(d.body, acc);
    direct.set(d.name, acc);
  }
  const may = new Set<string>();
  for (let changed = true; changed; ) {
    changed = false;
    for (const d of defs) {
      if (may.has(d.name)) continue;
      const acc = direct.get(d.name) as { alloc: boolean; refs: Set<string> };
      if (acc.alloc || [...acc.refs].some((r) => may.has(r))) {
        may.add(d.name);
        changed = true;
      }
    }
  }
  return may;
}

/** Which function definitions may allocate
 *  again on every call — the recurring half of
 *  analyzeMayAlloc. A reference to a value
 *  definition allocates at most once (its memo
 *  getter; a record result pins its node), and a
 *  position/dynamic/name get only loads: only a
 *  slice/one get copies. A scan fold over a
 *  memoized record therefore allocates nothing
 *  per call, and its call sites need no
 *  mark/release — the release walk and its
 *  relink stores were pure per-turn overhead
 *  there, and interleaving them with the scan
 *  kept the backend from holding the vector
 *  reduction in registers. Not releasing is
 *  always the safe reading; the only cost of
 *  this narrowing is bounded by one getter
 *  evaluation per value definition. */
/** The alloc-free walk proof (2026-12-16): a
 *  walk-fold / accumulator-walk definition whose
 *  mouth claim generation accepts (scalar/char
 *  elements, or the seeded exact nested cons
 *  claim for the nested sum) generates as an
 *  explicit loop over the vessel pointer — the
 *  spread rest is only dismantled, its fresh
 *  identity unobservable, so no rest copy and
 *  no allocation stands in the generated body.
 *  The pattern mouth alone therefore does not
 *  make such a definition may-allocate: its
 *  call sites need no mark/release, and the
 *  release walk (hrel) there was pure per-turn
 *  overhead (pattern walk 12.07 vs C 10.31
 *  ns/turn, 2026-12-16 bench; the scan over the
 *  same record, with no release walk, already
 *  led C). The proof is exactly generation's
 *  admission — same recognition, same shape
 *  reading as genWalkFold / genAccWalkFold /
 *  genNestedSum — so where generation falls
 *  back to the copying reading, the mouth
 *  still counts as allocating. */
function allocFreeWalk(def: Def, shapes?: ShapeInfo): boolean {
  if (shapes === undefined) return false;
  const shape = shapes.paramShapes.get(def.name)?.[0] as Shape | undefined;
  if (shape === undefined) return false;
  const scalarVessel =
    (shape.kind === "exact" &&
      shape.elems.every((e) => e.kind === "scalar" || e.kind === "char")) ||
    (shape.kind === "seq" &&
      shape.elem !== "mixed" &&
      (shape.elem.kind === "scalar" || shape.elem.kind === "char"));
  if (walkFoldParts(def) !== undefined) {
    if (scalarVessel) return true;
    const depth = consChainDepth(shape);
    return depth !== undefined && depth >= 2;
  }
  return accWalkParts(def) !== undefined && scalarVessel;
}

function analyzeMayAllocRecurring(defs: readonly Def[], shapes?: ShapeInfo): Set<string> {
  const fnNames = new Set(defs.filter((d) => d.fn).map((d) => d.name));
  const direct = new Map<string, { alloc: boolean; refs: Set<string> }>();
  const walk = (node: unknown, acc: { alloc: boolean; refs: Set<string> }): void => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const x of node) walk(x, acc);
      return;
    }
    const t = node as { type?: string; text?: string; op?: string; inner?: unknown; right?: Tree };
    switch (t.type) {
      case "construct":
      case "product":
      case "struct":
      case "lambda":
      case "compose":
      case "pointfree":
        acc.alloc = true;
        break;
      case "literal":
        if (typeof t.text === "string" && (t.text.startsWith("`") || (/^-?[0-9]+\.[0-9]+$/.test(t.text) || /^-?[0-9]+\/[0-9]+$/.test(t.text)))) acc.alloc = true;
        break;
      case "infix":
        if (t.op === "'" && t.right !== undefined) {
          const k = staticKey(t.right);
          if (k !== undefined && (k.kind === "slice" || k.kind === "one")) acc.alloc = true;
        }
        break;
      case "bracket": {
        const inner = t.inner as { type?: string } | undefined;
        if (inner?.type === "bracket" || inner?.type === "construct") acc.alloc = true;
        break;
      }
      case "name":
        if (typeof t.text === "string" && fnNames.has(t.text)) acc.refs.add(t.text);
        break;
      default:
        break;
    }
    for (const v of Object.values(node)) walk(v, acc);
  };
  for (const d of defs) {
    if (!d.fn) continue;
    const acc = { alloc: (d.mapAffine !== undefined && shapes !== undefined && ((shapes.paramShapes.get(d.name)?.[0] as Shape | undefined)?.kind === "seq" || (shapes.paramShapes.get(d.name)?.[0] as Shape | undefined)?.kind === "exact")) || (d.mouths.some((m) => m.kind === "pattern") && !allocFreeWalk(d, shapes)), refs: new Set<string>() };
    walk(d.body, acc);
    direct.set(d.name, acc);
  }
  const may = new Set<string>();
  for (let changed = true; changed; ) {
    changed = false;
    for (const [name, acc] of direct) {
      if (may.has(name)) continue;
      if (acc.alloc || [...acc.refs].some((r) => may.has(r))) {
        may.add(name);
        changed = true;
      }
    }
  }
  return may;
}

/** Does evaluating this argument tree allocate a
 *  record that dies with the call — a
 *  construction, a slice/one copy, or a call
 *  whose record result escapes into the
 *  argument? A scalar-result call releases its
 *  own allocations at its own site; a value
 *  definition reference allocates at most once
 *  and pins. Conservative syntactic reading. */
function argAllocates(tree: Tree, ctx: GenCtx): boolean {
  let found = false;
  const walk = (node: unknown): void => {
    if (found || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const x of node) walk(x);
      return;
    }
    const t = node as { type?: string; text?: string; op?: string; inner?: unknown; right?: Tree; fn?: Tree };
    switch (t.type) {
      case "construct":
      case "product":
      case "struct":
      case "lambda":
      case "compose":
      case "pointfree":
        found = true;
        return;
      case "literal":
        if (typeof t.text === "string" && (t.text.startsWith("`") || (/^-?[0-9]+\.[0-9]+$/.test(t.text) || /^-?[0-9]+\/[0-9]+$/.test(t.text)))) found = true;
        return;
      case "infix":
        if (t.op === "'" && t.right !== undefined) {
          const k = staticKey(t.right);
          if (k !== undefined && (k.kind === "slice" || k.kind === "one")) found = true;
        }
        break;
      case "bracket": {
        const inner = t.inner as { type?: string } | undefined;
        if (inner?.type === "bracket" || inner?.type === "construct") found = true;
        break;
      }
      case "apply": {
        let head: Tree | undefined = node as Tree;
        while (head?.type === "apply") head = head.fn;
        if (head?.type === "name") {
          const r = ctx.shapes.resultShapes.get(head.text);
          if (r !== undefined && r.kind !== "scalar" && r.kind !== "char") found = true;
        }
        break;
      }
      default:
        break;
    }
    for (const v of Object.values(node)) walk(v);
  };
  walk(tree);
  return found;
}

/** The heap-list release eligibility (core0.2
 *  first slice). A call site marks the list tail
 *  before its arguments and releases from the
 *  back after the call when the callee may
 *  allocate and its result shape is scalar or
 *  char — no record escapes by return. The
 *  program gate keeps the pin shallow and sound:
 *  every value definition's shape is scalar,
 *  char, a record of scalar/char elements, or a
 *  string/text; an unknown or nested-element
 *  value shape could smuggle a record pointer
 *  into a memo cell past the pin, so the whole
 *  program then keeps the never-free reading.
 *  Safety: allocations after the mark are
 *  reachable after the call only via the result
 *  (scalar — no), a memo cell (its record pins
 *  its node, genHeapPin), an element of a
 *  surviving record (the container is allocated
 *  after its elements, so it too stands after
 *  the mark unless memo-pinned, and pinned
 *  containers hold scalar elements by the gate;
 *  no heap store ever targets a record older
 *  than the value stored), or a pointer carried
 *  in a scalar (record pointers flow only in
 *  record-shaped pairs). Freed pointers are
 *  therefore unreachable and reuse cannot flip
 *  an identity (`=`) observation. */
function shapeHasFloat(s: Shape | "mixed"): boolean {
  if (s === "mixed") return false;
  if (s.kind === "float") return true;
  if (s.kind === "seq") return shapeHasFloat(s.elem);
  if (s.kind === "exact") return s.elems.some(shapeHasFloat);
  return false;
}

function analyzeHeapRelease(
  defs: readonly Def[],
  shapes: ShapeInfo,
  mayAlloc: ReadonlySet<string>,
): { eligible: Set<string>; gate: boolean } {
  // A float box escaping a call is not yet proven
  // against the release walk; where any float
  // shape stands the program keeps never-free.
  const anyFloat =
    [...shapes.valueShapes.values()].some(shapeHasFloat) ||
    [...shapes.resultShapes.values()].some(shapeHasFloat) ||
    [...shapes.paramShapes.values()].some((arr) => arr.some(shapeHasFloat));
  if (anyFloat) return { eligible: new Set(), gate: false };
  const scalarElem = (s: Shape | "mixed"): boolean =>
    s !== "mixed" && (s.kind === "scalar" || s.kind === "char");
  for (const d of defs) {
    if (d.fn) continue;
    const s = shapes.valueShapes.get(d.name) as Shape;
    const ok =
      s.kind === "scalar" ||
      s.kind === "char" ||
      s.kind === "string" ||
      s.kind === "text" ||
      s.kind === "textish" ||
      (s.kind === "seq" && scalarElem(s.elem)) ||
      (s.kind === "exact" && s.elems.every(scalarElem));
    if (!ok) return { eligible: new Set(), gate: false };
  }
  const out = new Set<string>();
  for (const d of defs) {
    if (!d.fn || !mayAlloc.has(d.name)) continue;
    const r = shapes.resultShapes.get(d.name) as Shape;
    if (r.kind === "scalar" || r.kind === "char") out.add(d.name);
  }
  return { eligible: out, gate: true };
}

/** Allocate a record of `slots` i64 slots as a
 *  node of the bidirectional heap list and answer
 *  the record's base pointer (node + 24). The
 *  header is [prev, next, slots] with the pin bit
 *  (1<<62) clear; the previous tail's next slot
 *  is linked through a scratch sink when there is
 *  no previous node. Hole reuse (core0.2
 *  continuation): release past a pinned node
 *  unlinks the freed nodes below it onto an
 *  exact-size free list (64 buckets by slots&63,
 *  head checked for exact size); an allocation
 *  whose bucket head matches pops and relinks
 *  that node instead of bumping. The choice is
 *  branch-free (selects only), so allocation
 *  never changes the current block — callers
 *  that phi over the block they allocated in
 *  stay valid. A reused node's ground is dead
 *  by the same reachability argument as release
 *  itself. Exhaustion is unchecked, as in the
 *  other compiled stages. */
function genAlloc(g: FnGen, slots: string): string {
  const bk = g.fresh("hbk.");
  g.emit(`${bk} = and i64 ${slots}, 63`);
  const bkp = g.fresh("hbkp.");
  g.emit(`${bkp} = getelementptr ptr, ptr @sign_heap_free, i64 ${bk}`);
  const head = g.fresh("hfhead.");
  g.emit(`${head} = load ptr, ptr ${bkp}, align 8`);
  const headNull = g.fresh("hfnone.");
  g.emit(`${headNull} = icmp eq ptr ${head}, null`);
  const headSafe = g.fresh("hfsafe.");
  g.emit(`${headSafe} = select i1 ${headNull}, ptr @sign_heap_scratch, ptr ${head}`);
  const hszp = g.fresh("hfszp.");
  g.emit(`${hszp} = getelementptr i64, ptr ${headSafe}, i64 2`);
  const hsz = g.fresh("hfsz.");
  g.emit(`${hsz} = load i64, ptr ${hszp}, align 8`);
  const hslots = g.fresh("hfslots.");
  g.emit(`${hslots} = and i64 ${hsz}, 4611686018427387903`);
  const exact0 = g.fresh("hfexact0.");
  g.emit(`${exact0} = icmp eq i64 ${hslots}, ${slots}`);
  const exact = g.fresh("hfexact.");
  g.emit(`${exact} = select i1 ${headNull}, i1 false, i1 ${exact0}`);
  const hnx = g.fresh("hfnx.");
  g.emit(`${hnx} = getelementptr i64, ptr ${headSafe}, i64 1`);
  const hnext = g.fresh("hfnext.");
  g.emit(`${hnext} = load ptr, ptr ${hnx}, align 8`);
  const newHead = g.fresh("hfnewhead.");
  g.emit(`${newHead} = select i1 ${exact}, ptr ${hnext}, ptr ${head}`);
  g.emit(`store ptr ${newHead}, ptr ${bkp}, align 8`);
  const hp = g.fresh("hp.");
  g.emit(`${hp} = load ptr, ptr @sign_heap_ptr`);
  const bytes = g.fresh("hsz.");
  g.emit(`${bytes} = mul i64 ${slots}, 8`);
  const total = g.fresh("htot.");
  g.emit(`${total} = add i64 ${bytes}, 24`);
  const bumpNext = g.fresh("hbumpnext.");
  g.emit(`${bumpNext} = getelementptr i8, ptr ${hp}, i64 ${total}`);
  const newPtr = g.fresh("hnewptr.");
  g.emit(`${newPtr} = select i1 ${exact}, ptr ${hp}, ptr ${bumpNext}`);
  g.emit(`store ptr ${newPtr}, ptr @sign_heap_ptr`);
  const node = g.fresh("hnode.");
  g.emit(`${node} = select i1 ${exact}, ptr ${head}, ptr ${hp}`);
  const tail = g.fresh("htail.");
  g.emit(`${tail} = load ptr, ptr @sign_heap_tail`);
  g.emit(`store ptr ${tail}, ptr ${node}, align 8`);
  const nx = g.fresh("hnx.");
  g.emit(`${nx} = getelementptr i64, ptr ${node}, i64 1`);
  g.emit(`store ptr null, ptr ${nx}, align 8`);
  const szp = g.fresh("hszp.");
  g.emit(`${szp} = getelementptr i64, ptr ${node}, i64 2`);
  g.emit(`store i64 ${slots}, ptr ${szp}, align 8`);
  const tailNull = g.fresh("hnone.");
  g.emit(`${tailNull} = icmp eq ptr ${tail}, null`);
  const tnx = g.fresh("htnx.");
  g.emit(`${tnx} = getelementptr i64, ptr ${tail}, i64 1`);
  const dst = g.fresh("hlink.");
  g.emit(`${dst} = select i1 ${tailNull}, ptr @sign_heap_scratch, ptr ${tnx}`);
  g.emit(`store ptr ${node}, ptr ${dst}, align 8`);
  g.emit(`store ptr ${node}, ptr @sign_heap_tail`);
  const base = g.fresh("hbase.");
  g.emit(`${base} = getelementptr i8, ptr ${node}, i64 24`);
  return base;
}

/** The heap-list mark: the current tail node,
 *  taken before an eligible call's arguments. */
function genHeapMark(g: FnGen): string {
  const mark = g.fresh("hmark.");
  g.emit(`${mark} = load ptr, ptr @sign_heap_tail`);
  return mark;
}

/** Delete from the back of the heap list,
 *  unconditionally and GC-less: walk the tail
 *  backwards via prev links to the mark, freeing
 *  unpinned nodes and unlinking them past any
 *  pinned node (a memoized record — the
 *  phase-crossing escape, kept by mid-list
 *  standing; survivors are relinked in order).
 *  Freed nodes in the contiguous segment at the
 *  bump top are reclaimed by resetting the bump
 *  pointer (contiguity checked node by node
 *  against the old bump); freed nodes below a
 *  pinned survivor — the holes — go onto the
 *  exact-size free list for genAlloc to reuse.
 *  A node is never both bump-reclaimed and
 *  free-listed: contiguity breaks at the first
 *  survivor, and only non-contiguous freed nodes
 *  are pushed. */
function genHeapRelease(g: FnGen, mark: string): void {
  const id = g.uniq();
  const head = `hrel.head.${id}`;
  const check = `hrel.check.${id}`;
  const free = `hrel.free.${id}`;
  const push = `hrel.push.${id}`;
  const survive = `hrel.survive.${id}`;
  const done = `hrel.done.${id}`;
  const t0 = g.fresh("ht0.");
  g.emit(`${t0} = load ptr, ptr @sign_heap_tail`);
  const bump0 = g.fresh("hbump0.");
  g.emit(`${bump0} = load ptr, ptr @sign_heap_ptr`);
  const fromBlk = g.curLabel();
  g.emit(`br label %${head}`);
  g.newBlock(head);
  const t = g.fresh("ht.");
  g.emit(`${t} = phi ptr [ ${t0}, %${fromBlk} ], [ %htprevF.${id}, %${free} ], [ %htprevF.${id}, %${push} ], [ %htprevS.${id}, %${survive} ]`);
  const nextSurv = g.fresh("hnsurv.");
  g.emit(`${nextSurv} = phi ptr [ null, %${fromBlk} ], [ ${nextSurv}, %${free} ], [ ${nextSurv}, %${push} ], [ ${t}, %${survive} ]`);
  const lastSurv = g.fresh("hlsurv.");
  g.emit(`${lastSurv} = phi ptr [ null, %${fromBlk} ], [ ${lastSurv}, %${free} ], [ ${lastSurv}, %${push} ], [ %hlsurvS.${id}, %${survive} ]`);
  const expect = g.fresh("hexpect.");
  g.emit(`${expect} = phi ptr [ ${bump0}, %${fromBlk} ], [ %hexpectF.${id}, %${free} ], [ %hexpectF.${id}, %${push} ], [ ${expect}, %${survive} ]`);
  const atMark = g.fresh("hmarkeq.");
  g.emit(`${atMark} = icmp eq ptr ${t}, ${mark}`);
  g.emit(`br i1 ${atMark}, label %${done}, label %${check}`);
  g.newBlock(check);
  const szp = g.fresh("hszp.");
  g.emit(`${szp} = getelementptr i64, ptr ${t}, i64 2`);
  const sz = g.fresh("hsz.");
  g.emit(`${sz} = load i64, ptr ${szp}, align 8`);
  const pin = g.fresh("hpin.");
  g.emit(`${pin} = and i64 ${sz}, 4611686018427387904`);
  const isPin = g.fresh("hispin.");
  g.emit(`${isPin} = icmp ne i64 ${pin}, 0`);
  g.emit(`br i1 ${isPin}, label %${survive}, label %${free}`);
  g.newBlock(free);
  g.emit(`%htprevF.${id} = load ptr, ptr ${t}, align 8`);
  const slots = g.fresh("hfslots.");
  g.emit(`${slots} = and i64 ${sz}, 4611686018427387903`);
  const bytes = g.fresh("hfbytes.");
  g.emit(`${bytes} = mul i64 ${slots}, 8`);
  const total = g.fresh("hftot.");
  g.emit(`${total} = add i64 ${bytes}, 24`);
  const nodeEnd = g.fresh("hfend.");
  g.emit(`${nodeEnd} = getelementptr i8, ptr ${t}, i64 ${total}`);
  const contiguous = g.fresh("hfcont.");
  g.emit(`${contiguous} = icmp eq ptr ${nodeEnd}, ${expect}`);
  g.emit(`%hexpectF.${id} = select i1 ${contiguous}, ptr ${t}, ptr ${expect}`);
  g.emit(`br i1 ${contiguous}, label %${head}, label %${push}`);
  g.newBlock(push);
  const bk = g.fresh("hbk.");
  g.emit(`${bk} = and i64 ${slots}, 63`);
  const bkp = g.fresh("hbkp.");
  g.emit(`${bkp} = getelementptr ptr, ptr @sign_heap_free, i64 ${bk}`);
  const fhead = g.fresh("hfhead.");
  g.emit(`${fhead} = load ptr, ptr ${bkp}, align 8`);
  const tnx = g.fresh("htnx.");
  g.emit(`${tnx} = getelementptr i64, ptr ${t}, i64 1`);
  g.emit(`store ptr ${fhead}, ptr ${tnx}, align 8`);
  g.emit(`store ptr ${t}, ptr ${bkp}, align 8`);
  g.emit(`br label %${head}`);
  g.newBlock(survive);
  g.emit(`%htprevS.${id} = load ptr, ptr ${t}, align 8`);
  const snx = g.fresh("hsnx.");
  g.emit(`${snx} = getelementptr i64, ptr ${t}, i64 1`);
  g.emit(`store ptr ${nextSurv}, ptr ${snx}, align 8`);
  const nsNull = g.fresh("hnsnone.");
  g.emit(`${nsNull} = icmp eq ptr ${nextSurv}, null`);
  const nsprev = g.fresh("hnsprev.");
  g.emit(`${nsprev} = select i1 ${nsNull}, ptr @sign_heap_scratch, ptr ${nextSurv}`);
  g.emit(`store ptr ${t}, ptr ${nsprev}, align 8`);
  const lsNull = g.fresh("hlsnone.");
  g.emit(`${lsNull} = icmp eq ptr ${lastSurv}, null`);
  g.emit(`%hlsurvS.${id} = select i1 ${lsNull}, ptr ${t}, ptr ${lastSurv}`);
  g.emit(`br label %${head}`);
  g.newBlock(done);
  const markNull = g.fresh("hmnone.");
  g.emit(`${markNull} = icmp eq ptr ${mark}, null`);
  const markNx = g.fresh("hmnx.");
  g.emit(`${markNx} = getelementptr i64, ptr ${mark}, i64 1`);
  const markDst = g.fresh("hmdst.");
  g.emit(`${markDst} = select i1 ${markNull}, ptr @sign_heap_scratch, ptr ${markNx}`);
  g.emit(`store ptr ${nextSurv}, ptr ${markDst}, align 8`);
  const nsNull2 = g.fresh("hnsnone2.");
  g.emit(`${nsNull2} = icmp eq ptr ${nextSurv}, null`);
  const nsprev2 = g.fresh("hnsprev2.");
  g.emit(`${nsprev2} = select i1 ${nsNull2}, ptr @sign_heap_scratch, ptr ${nextSurv}`);
  g.emit(`store ptr ${mark}, ptr ${nsprev2}, align 8`);
  const lsNull2 = g.fresh("hlsnone2.");
  g.emit(`${lsNull2} = icmp eq ptr ${lastSurv}, null`);
  const newTail = g.fresh("hntail.");
  g.emit(`${newTail} = select i1 ${lsNull2}, ptr ${mark}, ptr ${lastSurv}`);
  g.emit(`store ptr ${newTail}, ptr @sign_heap_tail`);
  g.emit(`store ptr ${expect}, ptr @sign_heap_ptr`);
}

/** Pin a record's heap-list node: the memo
 *  getter's store is the phase-crossing escape,
 *  so the node stands mid-list and release walks
 *  stop at it. Guarded on a non-null carried
 *  value (a void record answer carries 0). */
function genHeapPin(g: FnGen, pair: Pair): void {
  const id = g.uniq();
  const pinBlk = `hpin.${id}`;
  const endBlk = `hpin.end.${id}`;
  const nz = g.fresh("hnz.");
  g.emit(`${nz} = icmp ne i64 ${pair.v}, 0`);
  const fromBlk = g.curLabel();
  g.emit(`br i1 ${nz}, label %${pinBlk}, label %${endBlk}`);
  g.newBlock(pinBlk);
  const base = intToPtr(g, pair.v);
  const node = g.fresh("hnode.");
  g.emit(`${node} = getelementptr i8, ptr ${base}, i64 -24`);
  const szp = g.fresh("hszp.");
  g.emit(`${szp} = getelementptr i64, ptr ${node}, i64 2`);
  const sz = g.fresh("hsz.");
  g.emit(`${sz} = load i64, ptr ${szp}, align 8`);
  const pinned = g.fresh("hpinned.");
  g.emit(`${pinned} = or i64 ${sz}, 4611686018427387904`);
  g.emit(`store i64 ${pinned}, ptr ${szp}, align 8`);
  g.emit(`br label %${endBlk}`);
  g.newBlock(endBlk);
  void fromBlk;
}

/** Heap accesses carry `align 8` (piece 14): the
 *  heap area is align 16, every allocation is a
 *  multiple of 8 bytes, and slots are an 8-byte
 *  stride, so every record base and every slot is
 *  8-aligned. `meta` is an optional metadata
 *  suffix (a copy loop's alias scope, below). */
function heapStore(g: FnGen, base: string, idx: string, val: string, meta = ""): void {
  const p = g.fresh("slot.");
  g.emit(`${p} = getelementptr i64, ptr ${base}, i64 ${idx}`);
  g.emit(`store i64 ${val}, ptr ${p}, align 8${meta}`);
}

function heapLoad(g: FnGen, base: string, idx: string, meta = ""): string {
  const p = g.fresh("slot.");
  g.emit(`${p} = getelementptr i64, ptr ${base}, i64 ${idx}`);
  const v = g.fresh("ld.");
  g.emit(`${v} = load i64, ptr ${p}, align 8${meta}`);
  return v;
}

/** A record's length load (piece 14): slot 0 is
 *  stored exactly once, at construction, with a
 *  count that is nonnegative by construction (a
 *  total, a clamped count, a string length, 1),
 *  and a published record is never written again,
 *  so the load answers [0, 2^63) — the shared
 *  !range node !1, defined at module assembly
 *  when any length load cited it. */
function heapLen(g: FnGen, ctx: GenCtx, base: string): string {
  ctx.meta.lengthRange = true;
  return heapLoad(g, base, "0", ", !range !1");
}

/** One copy site's alias scope (piece 14): the
 *  metadata list id the site's source loads cite
 *  as `!noalias` and its destination stores as
 *  `!alias.scope`. The claim is the bump heap's
 *  freshness: the destination is allocated after
 *  the source record exists, the bump pointer
 *  only moves forward, and memory is never
 *  reused, so within the heap area (exhaustion
 *  already unchecked in this stage) the
 *  destination cannot overlap the source. One
 *  scope per site, so no claim is made between
 *  sites — a later copy's source may be an
 *  earlier copy's destination record, and the
 *  same site in a later activation copies from a
 *  record an earlier activation built. Metadata
 *  layout: !0 is the scope domain, !1 the length
 *  !range, and site k's scope node and list are
 *  !(2+2k) and !(3+2k), defined at module
 *  assembly. */
function freshCopyScope(ctx: GenCtx): string {
  const k = ctx.meta.copyScopes++;
  return `!${3 + 2 * k}`;
}

function ptrToInt(g: FnGen, base: string): string {
  const v = g.fresh("pt.");
  g.emit(`${v} = ptrtoint ptr ${base} to i64`);
  return v;
}

function intToPtr(g: FnGen, v: string): string {
  const p = g.fresh("bp.");
  g.emit(`${p} = inttoptr i64 ${v} to ptr`);
  return p;
}

/** Generate a sequence construction: the items are
 *  generated in order (their own allocations
 *  happen first), the total count is computed, one
 *  record is allocated, and the items are copied
 *  in — a spliced item by a copy loop over its
 *  record, a single item under its presence. Void
 *  items drop; an all-void construction answers
 *  the void pair over a zero-length record. The
 *  record never collapses to a single element
 *  (compile.ts's posture, mirrored). Under the
 *  sharpened -O3 contract (piece 13) members are
 *  assumed present: the full record is built with
 *  no drop tests and claimed present. */
function genConstruction(
  g: FnGen,
  items: readonly Tree[],
  vessel: boolean,
  selfName: string | undefined,
  site: string | undefined,
  ctx: GenCtx,
): Pair {
  const state = shapeStateOf(ctx);
  const kpScope = kpScopeOfGen(g);
  const contribs = items.map((item) => {
    const pair = genExpr(g, item, false, selfName, site, ctx) as Pair;
    const shape = shapeOfTotal(item, g.shapeEnv, kpScope, state, site as string);
    const splice =
      !vessel && item.type !== "bracket" && (shape.kind === "seq" || shape.kind === "exact");
    return { pair, splice, len: undefined as string | undefined };
  });
  // The total element count. A spliced item
  // contributes its record's length — 0 when the
  // item is void, so the length load is guarded by
  // the item's presence.
  let total = "0";
  for (const c of contribs) {
    let add: string;
    if (c.splice) {
      if (ctx.o3 || c.pair.kp) {
        c.len = heapLen(g, ctx, intToPtr(g, c.pair.v));
      } else {
        const id = g.uniq();
        const fromBlk = g.curLabel();
        const lenBlk = `slen.${id}`;
        const doneBlk = `slend.${id}`;
        g.emit(`br i1 ${pres1(g, c.pair)}, label %${lenBlk}, label %${doneBlk}`);
        g.newBlock(lenBlk);
        const l = heapLen(g, ctx, intToPtr(g, c.pair.v));
        g.emit(`br label %${doneBlk}`);
        g.newBlock(doneBlk);
        const phi = g.fresh("slen.");
        g.emit(`${phi} = phi i64 [ ${l}, %${lenBlk} ], [ 0, %${fromBlk} ]`);
        c.len = phi;
      }
      add = c.len;
    } else if (ctx.o3 || c.pair.kp) {
      add = "1";
    } else {
      const z = g.fresh("cnt.");
      g.emit(`${z} = zext i1 ${pres1(g, c.pair)} to i64`);
      add = z;
    }
    const t = g.fresh("tot.");
    g.emit(`${t} = add i64 ${total}, ${add}`);
    total = t;
  }
  const slots = g.fresh("slots.");
  g.emit(`${slots} = add i64 ${total}, 1`);
  const base = genAlloc(g, slots);
  heapStore(g, base, "0", total);
  // The write cursor rides an entry-block alloca,
  // so the copy loops below need no phi for it.
  const cursor = g.entryAlloca();
  g.emit(`store i64 0, ptr ${cursor}`);
  const copyOne = (val: string, meta = ""): void => {
    const cur = g.fresh("curv.");
    g.emit(`${cur} = load i64, ptr ${cursor}`);
    const at = g.fresh("cat.");
    g.emit(`${at} = add i64 ${cur}, 1`);
    heapStore(g, base, at, val, meta);
    g.emit(`store i64 ${at}, ptr ${cursor}`);
  };
  // The splice copy loops' alias scope (piece 14):
  // one per construction — every splice source is a
  // record that existed before this destination was
  // allocated, so no splice load aliases a splice
  // store into it. Allocated only where a splice
  // actually copies.
  const spliceScope = contribs.some((c) => c.splice) ? freshCopyScope(ctx) : undefined;
  for (const c of contribs) {
    if (c.splice) {
      const len = c.len as string;
      const src = intToPtr(g, c.pair.v);
      const id = g.uniq();
      const hdrBlk = `scp.${id}`;
      const bodyBlk = `scpb.${id}`;
      const exitBlk = `scpx.${id}`;
      const entryBlk = g.curLabel();
      g.emit(`br label %${hdrBlk}`);
      g.newBlock(hdrBlk);
      const i = g.fresh("si.");
      const inext = g.fresh("snext.");
      g.emit(`${i} = phi i64 [ 0, %${entryBlk} ], [ ${inext}, %${bodyBlk} ]`);
      const more = g.fresh("smore.");
      g.emit(`${more} = icmp slt i64 ${i}, ${len}`);
      g.emit(`br i1 ${more}, label %${bodyBlk}, label %${exitBlk}`);
      g.newBlock(bodyBlk);
      const sidx = g.fresh("sidx.");
      g.emit(`${sidx} = add i64 ${i}, 1`);
      const e = heapLoad(g, src, sidx, `, !noalias ${spliceScope as string}`);
      copyOne(e, `, !alias.scope ${spliceScope as string}`);
      g.emit(`${inext} = add i64 ${i}, 1`);
      g.emit(`br label %${hdrBlk}`);
      g.newBlock(exitBlk);
    } else if (ctx.o3 || c.pair.kp) {
      copyOne(c.pair.v);
    } else {
      const id = g.uniq();
      const putBlk = `cput.${id}`;
      const doneBlk = `cdone.${id}`;
      g.emit(`br i1 ${pres1(g, c.pair)}, label %${putBlk}, label %${doneBlk}`);
      g.newBlock(putBlk);
      copyOne(c.pair.v);
      g.emit(`br label %${doneBlk}`);
      g.newBlock(doneBlk);
    }
  }
  const pv = ptrToInt(g, base);
  if (ctx.o3 || (contribs.length > 0 && contribs.every((c) => c.pair.kp))) {
    // Every item is present, and a present sequence
    // holds at least one element, so the record is
    // nonempty on every path: the pair is kp.
    return { v: pv, p: "1", kp: true };
  }
  const has = g.fresh("has.");
  g.emit(`${has} = icmp ne i64 ${total}, 0`);
  const pres = g.fresh("pres32.");
  g.emit(`${pres} = zext i1 ${has} to i32`);
  return { v: pv, p: pres, kp: false };
}

/** Generate a bracket around a bracket: a vessel
 *  holding one vessel (R64) — a record of exactly
 *  the inner pair's value, present exactly when it
 *  is. */
function genWrap(
  g: FnGen,
  tree: Tree,
  selfName: string | undefined,
  site: string | undefined,
  ctx: GenCtx,
): Pair {
  const inner = genExpr(
    g,
    (tree as Extract<Tree, { type: "bracket" }>).inner,
    false,
    selfName,
    site,
    ctx,
  ) as Pair;
  // Under the sharpened -O3 contract (piece 13)
  // the inner value is assumed present: the vessel
  // is built directly, its guard deleted.
  if (ctx.o3 || inner.kp) {
    const base = genAlloc(g, "2");
    heapStore(g, base, "0", "1");
    heapStore(g, base, "1", inner.v);
    return { v: ptrToInt(g, base), p: "1", kp: true };
  }
  const id = g.uniq();
  const wrapBlk = `wrap.${id}`;
  const skipBlk = `wrapn.${id}`;
  const doneBlk = `wrapd.${id}`;
  g.emit(`br i1 ${pres1(g, inner)}, label %${wrapBlk}, label %${skipBlk}`);
  g.newBlock(wrapBlk);
  const base = genAlloc(g, "2");
  heapStore(g, base, "0", "1");
  heapStore(g, base, "1", inner.v);
  const pv = ptrToInt(g, base);
  g.emit(`br label %${doneBlk}`);
  g.newBlock(skipBlk);
  g.emit(`br label %${doneBlk}`);
  g.newBlock(doneBlk);
  const mv = g.fresh("wv.");
  const mp = g.fresh("wp.");
  g.emit(`${mv} = phi i64 [ ${pv}, %${wrapBlk} ], [ 0, %${skipBlk} ]`);
  g.emit(`${mp} = phi i32 [ 1, %${wrapBlk} ], [ 0, %${skipBlk} ]`);
  return { v: mv, p: mp, kp: false };
}

/** Generate a get over a record target whose pair
 *  is present (the caller guards the void path):
 *  a position answers the element, a one-position
 *  key a fresh one-element record, a slice a fresh
 *  record of the kept run — the value stage's
 *  answers, with compile.ts's slice math. Under
 *  the sharpened -O3 contract (piece 13) the slot
 *  loads directly with no range check and no
 *  presence bit (an out-of-range read is outside
 *  the contract), and a slice's descriptor is
 *  direct arithmetic assuming its start and end
 *  in range (the step/abs selects are value
 *  computation and stay; the clamp selects and
 *  the has-bit go). */
function genGetRecord(
  g: FnGen,
  T: Pair,
  key: Exclude<StaticKey, { kind: "name" }>,
  tShape: Shape,
  ctx: GenCtx,
): Pair {
  const o3 = ctx.o3;
  const base = intToPtr(g, T.v);
  // The length is read only where the generation
  // below consumes it: a direct -O3 position load
  // at a nonnegative index never does.
  const needLen = !(o3 && (key.kind === "pos" || key.kind === "one") && key.at >= 0);
  const len =
    tShape.kind === "exact" ? `${tShape.elems.length}` : needLen ? heapLen(g, ctx, base) : "0";
  // On a string or a text, a one-position key
  // answers the char itself, as a position does —
  // the value stage's sliceOne reads a string's
  // one-key as the char, where a sequence's
  // one-key keeps the vessel.
  const oneAsPos = key.kind === "one" && (tShape.kind === "string" || tShape.kind === "text");
  if (key.kind === "pos" || key.kind === "one") {
    // An index beyond the i64-safe range is beyond
    // every record this stage can build. Under -O3
    // it answers the carried 0 claimed present
    // without a load (named: no direct slot exists
    // to load).
    if (!Number.isSafeInteger(key.at)) {
      return o3 ? { v: "0", p: "1", kp: true } : { v: "0", p: "0", kp: false };
    }
    let idx = `${key.at}`;
    if (key.at < 0) {
      const v = g.fresh("idx.");
      g.emit(`${v} = add i64 ${len}, ${key.at}`);
      idx = v;
    }
    if (o3) {
      const slot = g.fresh("slot.");
      g.emit(`${slot} = add i64 ${idx}, 1`);
      const elem = heapLoad(g, base, slot);
      if (key.kind === "pos" || oneAsPos) return { v: elem, p: "1", kp: true };
      const dst = genAlloc(g, "2");
      heapStore(g, dst, "0", "1");
      heapStore(g, dst, "1", elem);
      return { v: ptrToInt(g, dst), p: "1", kp: true };
    }
    const ge = g.fresh("ge.");
    g.emit(`${ge} = icmp sge i64 ${idx}, 0`);
    const lt = g.fresh("lt.");
    g.emit(`${lt} = icmp slt i64 ${idx}, ${len}`);
    const inr = g.fresh("inr.");
    g.emit(`${inr} = and i1 ${ge}, ${lt}`);
    if (key.kind === "pos" || oneAsPos) {
      const cidx = g.fresh("cidx.");
      g.emit(`${cidx} = select i1 ${inr}, i64 ${idx}, i64 0`);
      const slot = g.fresh("slot.");
      g.emit(`${slot} = add i64 ${cidx}, 1`);
      const elem = heapLoad(g, base, slot);
      const v = g.fresh("gv.");
      g.emit(`${v} = select i1 ${inr}, i64 ${elem}, i64 0`);
      const p = g.fresh("gp.");
      g.emit(`${p} = zext i1 ${inr} to i32`);
      return { v, p, kp: false };
    }
    const id = g.uniq();
    const oneBlk = `one.${id}`;
    const noneBlk = `onen.${id}`;
    const doneBlk = `oned.${id}`;
    g.emit(`br i1 ${inr}, label %${oneBlk}, label %${noneBlk}`);
    g.newBlock(oneBlk);
    const slot = g.fresh("slot.");
    g.emit(`${slot} = add i64 ${idx}, 1`);
    const elem = heapLoad(g, base, slot);
    const dst = genAlloc(g, "2");
    heapStore(g, dst, "0", "1");
    heapStore(g, dst, "1", elem);
    const pv = ptrToInt(g, dst);
    g.emit(`br label %${doneBlk}`);
    g.newBlock(noneBlk);
    g.emit(`br label %${doneBlk}`);
    g.newBlock(doneBlk);
    const mv = g.fresh("ov.");
    const mp = g.fresh("op.");
    g.emit(`${mv} = phi i64 [ ${pv}, %${oneBlk} ], [ 0, %${noneBlk} ]`);
    g.emit(`${mp} = phi i32 [ 1, %${oneBlk} ], [ 0, %${noneBlk} ]`);
    return { v: mv, p: mp, kp: false };
  }
  // A slice: the kept run's start, step and count,
  // computed as compile.ts computes them.
  const clampKey = (n: number): string => {
    const c = !Number.isFinite(n)
      ? n > 0
        ? 9007199254740991
        : -9007199254740991
      : Math.max(-9007199254740991, Math.min(9007199254740991, Math.trunc(n)));
    return `${c}`;
  };
  const norm = (raw: string, literalValue: number): string => {
    if (literalValue >= 0) return raw;
    const v = g.fresh("nrm.");
    g.emit(`${v} = add i64 ${len}, ${raw}`);
    return v;
  };
  const start = norm(clampKey(key.from), key.from);
  let end: string;
  if (key.to === undefined) {
    const v = g.fresh("end.");
    g.emit(`${v} = sub i64 ${len}, 1`);
    end = v;
  } else {
    end = norm(clampKey(key.to), key.to);
  }
  const fwd = g.fresh("fwd.");
  g.emit(`${fwd} = icmp sge i64 ${end}, ${start}`);
  // The clamp of the end into the record and the
  // start-in-range test: at the default level they
  // are the slice's value semantics; under the
  // sharpened -O3 contract (piece 13) start and
  // end are assumed in range and the descriptor is
  // direct — last is the end itself, the count
  // below unguarded.
  let last: string;
  let startIn: string | undefined;
  if (o3) {
    last = end;
  } else {
    const lm1 = g.fresh("lm1.");
    g.emit(`${lm1} = sub i64 ${len}, 1`);
    const upl = g.fresh("upl.");
    g.emit(`${upl} = icmp slt i64 ${end}, ${lm1}`);
    const up = g.fresh("up.");
    g.emit(`${up} = select i1 ${upl}, i64 ${end}, i64 ${lm1}`);
    const dnl = g.fresh("dnl.");
    g.emit(`${dnl} = icmp sgt i64 ${end}, 0`);
    const dn = g.fresh("dn.");
    g.emit(`${dn} = select i1 ${dnl}, i64 ${end}, i64 0`);
    last = g.fresh("last.");
    g.emit(`${last} = select i1 ${fwd}, i64 ${up}, i64 ${dn}`);
    const sge = g.fresh("sge.");
    g.emit(`${sge} = icmp sge i64 ${start}, 0`);
    const slt = g.fresh("slt.");
    g.emit(`${slt} = icmp slt i64 ${start}, ${len}`);
    startIn = g.fresh("sin.");
    g.emit(`${startIn} = and i1 ${sge}, ${slt}`);
  }
  const step = g.fresh("step.");
  g.emit(`${step} = select i1 ${fwd}, i64 1, i64 -1`);
  const diff = g.fresh("diff.");
  g.emit(`${diff} = sub i64 ${last}, ${start}`);
  const neg = g.fresh("neg.");
  g.emit(`${neg} = icmp slt i64 ${diff}, 0`);
  const ndiff = g.fresh("ndiff.");
  g.emit(`${ndiff} = sub i64 0, ${diff}`);
  const abs = g.fresh("abs.");
  g.emit(`${abs} = select i1 ${neg}, i64 ${ndiff}, i64 ${diff}`);
  const cnt1 = g.fresh("cnt1.");
  g.emit(`${cnt1} = add i64 ${abs}, 1`);
  let count: string;
  if (o3) {
    count = cnt1;
  } else {
    count = g.fresh("count.");
    g.emit(`${count} = select i1 ${startIn as string}, i64 ${cnt1}, i64 0`);
  }
  const slots = g.fresh("slots.");
  g.emit(`${slots} = add i64 ${count}, 1`);
  const dst = genAlloc(g, slots);
  heapStore(g, dst, "0", count);
  // The slice copy loop's alias scope (piece 14):
  // the destination is fresh, the source record
  // older — disjoint on the heap list, in either
  // direction (step -1 copies the same disjoint
  // ranges backwards).
  const copyScope = freshCopyScope(ctx);
  const id = g.uniq();
  const hdrBlk = `slc.${id}`;
  const bodyBlk = `slcb.${id}`;
  const exitBlk = `slcx.${id}`;
  const entryBlk = g.curLabel();
  g.emit(`br label %${hdrBlk}`);
  g.newBlock(hdrBlk);
  const i = g.fresh("ci.");
  const inext = g.fresh("cnext.");
  g.emit(`${i} = phi i64 [ 0, %${entryBlk} ], [ ${inext}, %${bodyBlk} ]`);
  const more = g.fresh("cmore.");
  g.emit(`${more} = icmp slt i64 ${i}, ${count}`);
  g.emit(`br i1 ${more}, label %${bodyBlk}, label %${exitBlk}`);
  g.newBlock(bodyBlk);
  const off = g.fresh("coff.");
  g.emit(`${off} = mul i64 ${step}, ${i}`);
  const sidx = g.fresh("csidx.");
  g.emit(`${sidx} = add i64 ${start}, ${off}`);
  const sslot = g.fresh("cslot.");
  g.emit(`${sslot} = add i64 ${sidx}, 1`);
  const e = heapLoad(g, base, sslot, `, !noalias ${copyScope}`);
  const dslot = g.fresh("cdslot.");
  g.emit(`${dslot} = add i64 ${i}, 1`);
  heapStore(g, dst, dslot, e, `, !alias.scope ${copyScope}`);
  g.emit(`${inext} = add i64 ${i}, 1`);
  g.emit(`br label %${hdrBlk}`);
  g.newBlock(exitBlk);
  let has: string | undefined;
  if (!o3) {
    has = g.fresh("has.");
    g.emit(`${has} = icmp sgt i64 ${count}, 0`);
  }
  const pv0 = ptrToInt(g, dst);
  if (o3) return { v: pv0, p: "1", kp: true };
  const v = g.fresh("gv.");
  g.emit(`${v} = select i1 ${has as string}, i64 ${pv0}, i64 0`);
  const p = g.fresh("gp.");
  g.emit(`${p} = zext i1 ${has} to i32`);
  return { v, p, kp: false };
}

/** The range environment for generation: the
 *  site definition's mouth intervals, pattern
 *  names at the full range (as analyzeRanges
 *  seeds them). Cached on the FnGen; genBlock
 *  replaces it with refined environments inside
 *  arms and restores it after. */
function rangeEnvOf(g: FnGen, site: string | undefined, ctx: GenCtx): ReadonlyMap<string, Interval> {
  if (g.rangeEnv !== undefined) return g.rangeEnv;
  const env = new Map<string, Interval>();
  const def = site !== undefined ? ctx.defs.get(site) : undefined;
  if (def !== undefined) {
    const ivs = ctx.ranges.mouth.get(def.name) ?? [];
    def.mouths.forEach((m, i) => {
      if (m.kind === "name") env.set(m.name, ivs[i] ?? RANGE_TOP);
      else for (const n of patternNamesOf(m.elems)) env.set(n, RANGE_TOP);
    });
  }
  g.rangeEnv = env;
  return env;
}

/** Generate a dynamic-position get: the bare
 *  mouth's number is the position, normalized
 *  against the length (negative counts from the
 *  back) and range-checked at the default level;
 *  under -O3 the slot loads directly, presence
 *  assumed, as a literal position does. A scalar
 *  target answers itself at 0 or -1. A dynamic
 *  name get never reaches here (refused at the
 *  check: structures are outside the slice). */
function genDynGet(
  g: FnGen,
  tree: Extract<Tree, { type: "infix" }>,
  dyn: { kind: "dynpos" | "dynname"; name: string },
  selfName: string | undefined,
  site: string | undefined,
  ctx: GenCtx,
): Pair {
  const T = genExpr(g, tree.left, false, selfName, site, ctx) as Pair;
  const K = genExpr(g, { type: "name", text: dyn.name }, false, selfName, site, ctx) as Pair;
  const tShape = shapeOfTotal(tree.left, g.shapeEnv, kpScopeOfGen(g), shapeStateOf(ctx), site as string);
  if (tShape.kind === "scalar" || tShape.kind === "char") {
    const eq0 = g.fresh("eq0.");
    g.emit(`${eq0} = icmp eq i64 ${K.v}, 0`);
    const eqm = g.fresh("eqm.");
    g.emit(`${eqm} = icmp eq i64 ${K.v}, -1`);
    const hit = g.fresh("hit.");
    g.emit(`${hit} = or i1 ${eq0}, ${eqm}`);
    const v = g.fresh("gv.");
    g.emit(`${v} = select i1 ${hit}, i64 ${T.v}, i64 0`);
    if (ctx.o3) return { v, p: "1", kp: true };
    const hp = g.fresh("hp.");
    g.emit(`${hp} = zext i1 ${hit} to i32`);
    const p1 = g.fresh("gp.");
    g.emit(`${p1} = and i32 ${hp}, ${T.p}`);
    const p = g.fresh("gp.");
    g.emit(`${p} = and i32 ${p1}, ${K.p}`);
    return { v, p, kp: false };
  }
  const recordGet = (): Pair => {
    const base = intToPtr(g, T.v);
    const len = tShape.kind === "exact" ? `${tShape.elems.length}` : heapLen(g, ctx, base);
    // Range-proof elision (array-scan piece): the
    // index mouth's interval, refined by the
    // enclosing branch row, may prove the index
    // nonnegative — the from-the-back normalization
    // is then the identity — and, against an exact
    // length, in range, where the range selects and
    // the carried-value select are identities too.
    // The interval claims the value whenever the
    // mouth is present; an absent mouth never
    // reaches here at the default level (the guard
    // below branches around), and under -O3
    // presence is assumed by contract.
    const iv = rangeEnvOf(g, site, ctx).get(dyn.name);
    const nonNeg = iv !== undefined && iv.lo >= 0n;
    const inRange =
      nonNeg && tShape.kind === "exact" && iv !== undefined && iv.hi < BigInt(tShape.elems.length);
    let idx: string;
    if (nonNeg) {
      idx = K.v;
    } else {
      const neg = g.fresh("neg.");
      g.emit(`${neg} = icmp slt i64 ${K.v}, 0`);
      const fromBack = g.fresh("idxb.");
      g.emit(`${fromBack} = add i64 ${len}, ${K.v}`);
      idx = g.fresh("idx.");
      g.emit(`${idx} = select i1 ${neg}, i64 ${fromBack}, i64 ${K.v}`);
    }
    if (ctx.o3) {
      const slot = g.fresh("slot.");
      g.emit(`${slot} = add i64 ${idx}, 1`);
      const elem = heapLoad(g, base, slot);
      return { v: elem, p: "1", kp: true };
    }
    if (inRange) {
      const slot = g.fresh("slot.");
      g.emit(`${slot} = add i64 ${idx}, 1`);
      const elem = heapLoad(g, base, slot);
      if (T.kp && K.kp) return { v: elem, p: "1", kp: true };
      const p = g.fresh("gp.");
      g.emit(`${p} = and i32 ${T.p}, ${K.p}`);
      return { v: elem, p, kp: false };
    }
    let inr: string;
    if (nonNeg) {
      inr = g.fresh("lt.");
      g.emit(`${inr} = icmp slt i64 ${idx}, ${len}`);
    } else {
      const ge = g.fresh("ge.");
      g.emit(`${ge} = icmp sge i64 ${idx}, 0`);
      const lt = g.fresh("lt.");
      g.emit(`${lt} = icmp slt i64 ${idx}, ${len}`);
      inr = g.fresh("inr.");
      g.emit(`${inr} = and i1 ${ge}, ${lt}`);
    }
    const cidx = g.fresh("cidx.");
    g.emit(`${cidx} = select i1 ${inr}, i64 ${idx}, i64 0`);
    const slot = g.fresh("slot.");
    g.emit(`${slot} = add i64 ${cidx}, 1`);
    const elem = heapLoad(g, base, slot);
    const v = g.fresh("gv.");
    g.emit(`${v} = select i1 ${inr}, i64 ${elem}, i64 0`);
    const p = g.fresh("gp.");
    g.emit(`${p} = zext i1 ${inr} to i32`);
    return { v, p, kp: false };
  };
  if (!ctx.o3 && (!T.kp || !K.kp)) {
    const id = g.uniq();
    const bodyBlk = `get.${id}`;
    const voidBlk = `getn.${id}`;
    const doneBlk = `getd.${id}`;
    const both = g.fresh("both.");
    g.emit(`${both} = and i1 ${pres1(g, T)}, ${pres1(g, K)}`);
    g.emit(`br i1 ${both}, label %${bodyBlk}, label %${voidBlk}`);
    g.newBlock(bodyBlk);
    const R = recordGet();
    const rEndBlk = g.curLabel();
    g.emit(`br label %${doneBlk}`);
    g.newBlock(voidBlk);
    g.emit(`br label %${doneBlk}`);
    g.newBlock(doneBlk);
    const mv = g.fresh("gv.");
    const mp = g.fresh("gp.");
    g.emit(`${mv} = phi i64 [ ${R.v}, %${rEndBlk} ], [ 0, %${voidBlk} ]`);
    g.emit(`${mp} = phi i32 [ ${R.p}, %${rEndBlk} ], [ 0, %${voidBlk} ]`);
    return { v: mv, p: mp, kp: false };
  }
  return recordGet();
}

/** Generate a get. The key is a literal, read
 *  statically at the check: a name key and the
 *  unit key answer `!_` for every target (R26), a
 *  scalar target reads as a sequence of length 1,
 *  and a record target goes through genGetRecord
 *  under its presence. */
function genGet(
  g: FnGen,
  tree: Extract<Tree, { type: "infix" }>,
  selfName: string | undefined,
  site: string | undefined,
  ctx: GenCtx,
): Pair {
  const keyTree = tree.right;
  if (keyTree.type === "unit") {
    genExpr(g, tree.left, false, selfName, site, ctx);
    return ctx.o3 ? { v: "0", p: "1", kp: true } : { v: "0", p: "0", kp: false };
  }
  const dyn = dynKey(keyTree);
  if (dyn !== undefined) return genDynGet(g, tree, dyn, selfName, site, ctx);
  const key = staticKey(keyTree) as StaticKey;
  if (key.kind === "name") {
    genExpr(g, tree.left, false, selfName, site, ctx);
    return ctx.o3 ? { v: "0", p: "1", kp: true } : { v: "0", p: "0", kp: false };
  }
  const T = genExpr(g, tree.left, false, selfName, site, ctx) as Pair;
  const tShape = shapeOfTotal(tree.left, g.shapeEnv, kpScopeOfGen(g), shapeStateOf(ctx), site as string);
  if (tShape.kind === "scalar" || tShape.kind === "char") {
    // A scalar is a sequence of length 1: position
    // 0 (or -1) is itself, a slice starting there
    // includes it; anything else is `!_`
    // (compile.ts's reading). A char answers
    // itself at a position or one-position key
    // too, but every slice is `!_` — the value
    // stage's slice table has no char row.
    const hits =
      tShape.kind === "char"
        ? key.kind !== "slice" && (key.at === 0 || key.at === -1)
        : key.kind === "slice"
          ? key.from === 0 || key.from === -1
          : key.at === 0 || key.at === -1;
    return hits ? T : ctx.o3 ? { v: "0", p: "1", kp: true } : { v: "0", p: "0", kp: false };
  }
  // A slice on a text (or a birthless char record):
  // the target may be a char — a length-1 slice's
  // answer, which this stage carries as a record
  // of length 1 — and a slice on a char is `!_` in
  // the value stage, so the record read is guarded
  // on the length.
  // Under the sharpened -O3 contract (piece 13)
  // the length guard is deleted with every other
  // presence test: the record read is direct.
  const charSlice = !ctx.o3 && (tShape.kind === "text" || tShape.kind === "textish") && key.kind === "slice";
  const recordGet = (): Pair => {
    if (!charSlice) return genGetRecord(g, T, key, tShape, ctx);
    const base = intToPtr(g, T.v);
    const len = heapLen(g, ctx, base);
    const isOne = g.fresh("isone.");
    g.emit(`${isOne} = icmp eq i64 ${len}, 1`);
    const id = g.uniq();
    const recBlk = `getr.${id}`;
    const voidBlk = `getv.${id}`;
    const doneBlk = `getm.${id}`;
    g.emit(`br i1 ${isOne}, label %${voidBlk}, label %${recBlk}`);
    g.newBlock(recBlk);
    const R = genGetRecord(g, T, key, tShape, ctx);
    const rEndBlk = g.curLabel();
    g.emit(`br label %${doneBlk}`);
    g.newBlock(voidBlk);
    g.emit(`br label %${doneBlk}`);
    g.newBlock(doneBlk);
    const mv = g.fresh("gv.");
    const mp = g.fresh("gp.");
    g.emit(`${mv} = phi i64 [ ${R.v}, %${rEndBlk} ], [ 0, %${voidBlk} ]`);
    g.emit(`${mp} = phi i32 [ ${R.p}, %${rEndBlk} ], [ 0, %${voidBlk} ]`);
    return { v: mv, p: mp, kp: false };
  };
  if (!ctx.o3 && !T.kp) {
    const id = g.uniq();
    const bodyBlk = `get.${id}`;
    const voidBlk = `getn.${id}`;
    const doneBlk = `getd.${id}`;
    g.emit(`br i1 ${pres1(g, T)}, label %${bodyBlk}, label %${voidBlk}`);
    g.newBlock(bodyBlk);
    const R = recordGet();
    const rEndBlk = g.curLabel();
    g.emit(`br label %${doneBlk}`);
    g.newBlock(voidBlk);
    g.emit(`br label %${doneBlk}`);
    g.newBlock(doneBlk);
    const mv = g.fresh("gv.");
    const mp = g.fresh("gp.");
    g.emit(`${mv} = phi i64 [ ${R.v}, %${rEndBlk} ], [ 0, %${voidBlk} ]`);
    g.emit(`${mp} = phi i32 [ ${R.p}, %${rEndBlk} ], [ 0, %${voidBlk} ]`);
    return { v: mv, p: mp, kp: false };
  }
  return recordGet();
}

/** A string literal: a fresh heap record of its
 *  chars' codes, always present — an empty string
 *  is a present record of length 0, so the record
 *  is built directly, not through the
 *  construction's presence rule. Each evaluation
 *  builds a fresh record, as the value stage
 *  bears a fresh string. */
function genStringLiteral(g: FnGen, text: string): Pair {
  const codes = [...text.slice(1, -1)].map((ch) => ch.codePointAt(0) as number);
  const base = genAlloc(g, `${codes.length + 1}`);
  heapStore(g, base, "0", `${codes.length}`);
  codes.forEach((code, i) => heapStore(g, base, `${i + 1}`, `${code}`));
  return { v: ptrToInt(g, base), p: "1", kp: true };
}

/** Is position i of a value of this shape covered
 *  — present whenever the value is present? An
 *  exact record's covered positions are its own; a
 *  homogeneous sequence's first position is
 *  covered (a present record is nonempty), as is
 *  a text's (its record holds at least one char);
 *  a string may be empty, and a birthless char
 *  record may be a string, so neither covers a
 *  position. The same coverage, read off the rest,
 *  says whether a spread's rest is present. */
function positionCovered(shape: Shape, i: number): boolean {
  switch (shape.kind) {
    case "exact":
      return i < shape.elems.length;
    case "seq":
    case "text":
      return i === 0;
    default:
      return false;
  }
}

/** Project an argument pair through a pattern
 *  into pairs for the pattern's names (piece 7) —
 *  the emitter's half of the value stage's
 *  projection, driven by the argument's shape
 *  claim, as the shape analysis projects the same
 *  claim into the same names. A scalar or char
 *  argument reads as a sequence of length 1:
 *  position 0 is the argument itself and every
 *  later position is void. A record argument is
 *  read under its presence: a void argument binds
 *  every name void (at a function's entry the
 *  argument is present on every path that reaches
 *  the body — the call sites branch on it — so a
 *  known-present argument skips the guard, and for
 *  the rest the guard is emitted and dead at
 *  runtime, which keeps every load honest pair by
 *  pair). */
function genProjectPairs(
  g: FnGen,
  elems: readonly PatternElem[],
  pair: Pair,
  shape: Shape,
  ctx: GenCtx,
): Map<string, Pair> {
  const out = new Map<string, Pair>();
  // A name the projection cannot cover binds the
  // void pair at the default level; under the
  // sharpened -O3 contract (piece 13) it binds the
  // carried 0 claimed present.
  const absent: Pair = ctx.o3 ? { v: "0", p: "1", kp: true } : { v: "0", p: "0", kp: false };
  const bindVoid = (els: readonly PatternElem[]): void => {
    for (const e of els) {
      if (e.type === "bracket") bindVoid(e.elems);
      else out.set(e.name, absent);
    }
  };
  if (shape.kind === "scalar" || shape.kind === "char" || shape.kind === "float") {
    elems.forEach((elem, i) => {
      if (i > 0) {
        if (elem.type === "bracket") bindVoid(elem.elems);
        else if (elem.type === "spread") {
          // Vessel keep: the rest past the front of
          // a scalar is the empty vessel, present.
          const base = genAlloc(g, "1");
          heapStore(g, base, "0", "0");
          out.set(elem.name, { v: ptrToInt(g, base), p: "1", kp: true });
        } else out.set(elem.name, absent);
        return;
      }
      if (elem.type === "bracket") {
        for (const [n, q] of genProjectPairs(g, elem.elems, pair, shape, ctx)) out.set(n, q);
      } else {
        out.set(elem.name, pair);
      }
    });
    return out;
  }
  if (!ctx.o3 && !pair.kp) {
    const id = g.uniq();
    const haveBlk = `proj.${id}`;
    const voidBlk = `projv.${id}`;
    const doneBlk = `projd.${id}`;
    g.emit(`br i1 ${pres1(g, pair)}, label %${haveBlk}, label %${voidBlk}`);
    g.newBlock(haveBlk);
    const inner = new Map<string, Pair>();
    genProjectRecord(g, elems, pair, shape, inner, ctx);
    const haveEnd = g.curLabel();
    g.emit(`br label %${doneBlk}`);
    g.newBlock(voidBlk);
    g.emit(`br label %${doneBlk}`);
    g.newBlock(doneBlk);
    for (const n of patternNamesOf(elems)) {
      const hp = inner.get(n) as Pair;
      const mv = g.fresh("pv.");
      const mp = g.fresh("pp.");
      g.emit(`${mv} = phi i64 [ ${hp.v}, %${haveEnd} ], [ 0, %${voidBlk} ]`);
      g.emit(`${mp} = phi i32 [ ${hp.p}, %${haveEnd} ], [ 0, %${voidBlk} ]`);
      out.set(n, { v: mv, p: mp, kp: false });
    }
    return out;
  }
  genProjectRecord(g, elems, pair, shape, out, ctx);
  return out;
}

/** The record half of the projection: the argument
 *  is present, its record is read position by
 *  position — a covered position loads outright, an
 *  uncovered one loads under the length, a spread
 *  takes the rest through the slice generation,
 *  and a nested bracket recurses on its element's
 *  pair and shape. */
function genProjectRecord(
  g: FnGen,
  elems: readonly PatternElem[],
  pair: Pair,
  shape: Shape,
  out: Map<string, Pair>,
  ctx: GenCtx,
): void {
  const base = intToPtr(g, pair.v);
  const len = shape.kind === "exact" ? `${shape.elems.length}` : heapLen(g, ctx, base);
  const elementPair = (i: number): Pair => {
    // Under the sharpened -O3 contract (piece 13)
    // every element loads directly and is claimed
    // present — no length test, no select, no bit.
    // A record shorter than the pattern reads past
    // its end: outside the contract, named.
    if (ctx.o3 || positionCovered(shape, i)) {
      const v = heapLoad(g, base, `${i + 1}`);
      return { v, p: "1", kp: true };
    }
    const lt = g.fresh("lt.");
    g.emit(`${lt} = icmp slt i64 ${i}, ${len}`);
    const cidx = g.fresh("cidx.");
    g.emit(`${cidx} = select i1 ${lt}, i64 ${i}, i64 0`);
    const slot = g.fresh("slot.");
    g.emit(`${slot} = add i64 ${cidx}, 1`);
    const loaded = heapLoad(g, base, slot);
    const v = g.fresh("ev.");
    g.emit(`${v} = select i1 ${lt}, i64 ${loaded}, i64 0`);
    const p = g.fresh("ep.");
    g.emit(`${p} = zext i1 ${lt} to i32`);
    return { v, p, kp: false };
  };
  elems.forEach((elem, i) => {
    if (elem.type === "name") {
      out.set(elem.name, elementPair(i));
    } else if (elem.type === "spread") {
      // Vessel keep (ruling A, 2026-12-25): a rest
      // past the front is a vessel at length 0 and
      // length 1 too — present as a vessel even
      // when no element stands, and its record
      // exists (the slice generation answers 0 for
      // an empty run, which is not a vessel).
      // Position 0 is the whole-receiving identity
      // in reading; the fresh record stands here.
      out.set(elem.name, genSpreadRest(g, pair, shape, i, ctx));
    } else {
      const inner = genProjectPairs(g, elem.elems, elementPair(i), elemShapeAt(shape, i), ctx);
      for (const [n, q] of inner) out.set(n, q);
    }
  });
}

/** A spread's rest under the sharpened -O3
 *  contract (piece 13): direct descriptor
 *  arithmetic assuming the vessel's shape — the
 *  count is len - i, clamped at 0 by one select so
 *  an empty rest is a valid length-0 record (the
 *  walk's condition tests that length as a value;
 *  the clamp is value arithmetic, not a presence
 *  test), then the slice copy itself, which is
 *  representation and stays. An exact shape's
 *  count is known at compile time. The rest is
 *  claimed present like every -O3 pair. */
function genSpreadRest(g: FnGen, pair: Pair, shape: Shape, i: number, ctx: GenCtx): Pair {
  const base = intToPtr(g, pair.v);
  // The count is read off the record, not the
  // exact claim: a recursive walk's claim is the
  // entry length at every level, and copying the
  // claim's count at a shorter level overwrites
  // past the rest (measured: the 1000-walk's big
  // record corrupted at slot 419).
  const len = heapLen(g, ctx, base);
  const raw = g.fresh("rcnt.");
  g.emit(`${raw} = sub i64 ${len}, ${i}`);
  const gt = g.fresh("rgt.");
  g.emit(`${gt} = icmp sgt i64 ${len}, ${i}`);
  const count = g.fresh("rcount.");
  g.emit(`${count} = select i1 ${gt}, i64 ${raw}, i64 0`);
  const slots = g.fresh("rslots.");
  g.emit(`${slots} = add i64 ${count}, 1`);
  const dst = genAlloc(g, slots);
  heapStore(g, dst, "0", count);
  // The rest copy loop's alias scope (piece 14):
  // fresh destination, older source record —
  // disjoint on the heap list.
  const copyScope = freshCopyScope(ctx);
  const id = g.uniq();
  const hdrBlk = `rcp.${id}`;
  const bodyBlk = `rcpb.${id}`;
  const exitBlk = `rcpx.${id}`;
  const entryBlk = g.curLabel();
  g.emit(`br label %${hdrBlk}`);
  g.newBlock(hdrBlk);
  const j = g.fresh("ri.");
  const jnext = g.fresh("rnext.");
  g.emit(`${j} = phi i64 [ 0, %${entryBlk} ], [ ${jnext}, %${bodyBlk} ]`);
  const more = g.fresh("rmore.");
  g.emit(`${more} = icmp slt i64 ${j}, ${count}`);
  g.emit(`br i1 ${more}, label %${bodyBlk}, label %${exitBlk}`);
  g.newBlock(bodyBlk);
  const sidx = g.fresh("rsidx.");
  g.emit(`${sidx} = add i64 ${j}, ${i + 1}`);
  const e = heapLoad(g, base, sidx, `, !noalias ${copyScope}`);
  const dslot = g.fresh("rdslot.");
  g.emit(`${dslot} = add i64 ${j}, 1`);
  heapStore(g, dst, dslot, e, `, !alias.scope ${copyScope}`);
  g.emit(`${jnext} = add i64 ${j}, 1`);
  g.emit(`br label %${hdrBlk}`);
  g.newBlock(exitBlk);
  return { v: ptrToInt(g, dst), p: "1", kp: true };
}

/** A pattern mouth's entry prologue: the pattern's
 *  names take their pairs from the projection and
 *  their shape claims from the same projection of
 *  the mouth's claim. */
function genPatternPrologue(g: FnGen, elems: readonly PatternElem[], pair: Pair, shape: Shape, ctx: GenCtx): void {
  const claims = new Map<string, Shape>();
  projectShape(shape, elems, claims);
  for (const [n, s] of claims) g.shapeEnv.set(n, s);
  for (const [n, p] of genProjectPairs(g, elems, pair, shape, ctx)) g.env.set(n, p);
}

/**
 * Generate an expression. Returns the pair, or null
 * when the expression was a tail call that already
 * terminated the current block with `ret`.
 */
function genExpr(
  g: FnGen,
  tree: Tree,
  tail: boolean,
  selfName: string | undefined,
  site: string | undefined,
  ctx: GenCtx,
): Pair | null {
  switch (tree.type) {
    case "literal": {
      // The check has already confined literals to
      // integers inside the i64 range, char
      // spellings, and string literals. A char's
      // pair carries its code; a signed `0u…`
      // carries the Int past the code; a string
      // builds its record of chars on the heap.
      if (/^-?[0-9]+\/[0-9]+$/.test(tree.text) &&
          BigInt((tree.text.split("/")[1] as string)) === 0n) {
        return ctx.o3 ? { v: "0", p: "1", kp: true } : { v: "0", p: "0", kp: false };
      }
      if (/^-?[0-9]+\.[0-9]+$/.test(tree.text) || /^-?[0-9]+\/[0-9]+$/.test(tree.text)) {
        const dd = floatLiteralDD(tree.text);
        const box = genDDBox(g, { hi: f64Const(dd.hi), lo: f64Const(dd.lo) });
        return { v: box, p: "1", kp: true };
      }
      if (tree.text.startsWith("`")) return genStringLiteral(g, tree.text);
      const cc = charCodeOfLiteral(tree.text);
      if (cc !== undefined) return { v: `${cc.signed ? -cc.code : cc.code}`, p: "1", kp: true };
      if (tree.text.startsWith("\\")) {
        const cp = tree.text.slice(1).codePointAt(0) as number;
        return { v: `${cp}`, p: "1", kp: true };
      }
      return { v: tree.text, p: "1", kp: true };
    }
    case "void":
      // Under the sharpened -O3 contract (piece 13)
      // even the written `!_` is claimed present:
      // its carried 0 flows, and branching on its
      // absence is outside the contract.
      return ctx.o3 ? { v: "0", p: "1", kp: true } : { v: "0", p: "0", kp: false };
    case "unit":
      return { v: "0", p: "1", kp: true };
    case "bracket": {
      const inner = tree.inner;
      if (inner.type === "construct") {
        return genConstruction(g, inner.items, true, selfName, site, ctx);
      }
      if (inner.type === "bracket") return genWrap(g, tree, selfName, site, ctx);
      return genExpr(g, inner, tail, selfName, site, ctx);
    }
    case "construct":
      return genConstruction(g, tree.items, false, selfName, site, ctx);
    case "name": {
      const bound = g.env.get(tree.text);
      if (bound) return bound;
      // A static literal record: the memo cells
      // start done, so the reference is one
      // invariant load of the record's address —
      // loop-invariant, no getter call.
      if (ctx.staticRecords.has(tree.text)) {
        const res = g.fresh("get.");
        g.emit(`${res} = load i64, ptr ${memoSym(tree.text, "val")}, !invariant.load !{}`);
        if (ctx.o3 || ctx.presence.valueKp.has(tree.text)) return { v: res, p: "1", kp: true };
        const hp = g.fresh("getp.");
        g.emit(`${hp} = load i32, ptr ${memoSym(tree.text, "pres")}, !invariant.load !{}`);
        return { v: res, p: hp, kp: false };
      }
      // A record-shaped value definition: the memo
      // fast path inline — done-test, invariant
      // load of the settled cells, the getter only
      // on the miss. Once done is observed the
      // cells never change (the store precedes the
      // done flag, single-threaded), so the loads
      // are invariant and the vessel pointer can
      // hoist out of a loop; the construction the
      // getter carries is not duplicated here.
      const refShape = ctx.shapes.valueShapes.get(tree.text);
      if (
        refShape !== undefined &&
        (refShape.kind === "exact" || refShape.kind === "seq" || refShape.kind === "string" ||
          refShape.kind === "text" || refShape.kind === "textish") &&
        ctx.defs.get(tree.text)?.fn === false
      ) {
        const id = g.uniq();
        const done = g.fresh("done.");
        g.emit(`${done} = load i32, ptr ${memoSym(tree.text, "done")}`);
        const isDone = g.fresh("isdone.");
        g.emit(`${isDone} = icmp ne i32 ${done}, 0`);
        const haveBlk = `have.${id}`;
        const missBlk = `miss.${id}`;
        const joinBlk = `join.${id}`;
        g.emit(`br i1 ${isDone}, label %${haveBlk}, label %${missBlk}`);
        g.newBlock(haveBlk);
        const hv = g.fresh("hv.");
        g.emit(`${hv} = load i64, ptr ${memoSym(tree.text, "val")}, !invariant.load !{}`);
        let hp = "1";
        if (!ctx.o3 && !ctx.presence.valueKp.has(tree.text)) {
          hp = g.fresh("hp.");
          g.emit(`${hp} = load i32, ptr ${memoSym(tree.text, "pres")}, !invariant.load !{}`);
        }
        g.emit(`br label %${joinBlk}`);
        g.newBlock(missBlk);
        let mv: string;
        let mp = "1";
        if (ctx.o3) {
          mv = g.fresh("get.");
          g.emit(`${mv} = call i64 ${getSym(tree.text)}()`);
        } else {
          const res = g.fresh("get.");
          g.emit(`${res} = call %pair ${getSym(tree.text)}()`);
          const pair = splitPair(g, res);
          mv = pair.v;
          mp = ctx.presence.valueKp.has(tree.text) ? "1" : pair.p;
        }
        g.emit(`br label %${joinBlk}`);
        g.newBlock(joinBlk);
        const v = g.fresh("get.");
        g.emit(`${v} = phi i64 [ ${hv}, %${haveBlk} ], [ ${mv}, %${missBlk} ]`);
        if (ctx.o3) return { v, p: "1", kp: true };
        if (ctx.presence.valueKp.has(tree.text)) return { v, p: "1", kp: true };
        const p = g.fresh("getp.");
        g.emit(`${p} = phi i32 [ ${hp}, %${haveBlk} ], [ ${mp}, %${missBlk} ]`);
        return { v, p, kp: false };
      }
      // A value definition: reference through the memo getter.
      if (ctx.o3) {
        // The sharpened -O3 contract (piece 13):
        // the getter is bare like every definition,
        // and its value is claimed present — a void
        // value definition's carried value flows.
        const res = g.fresh("get.");
        g.emit(`${res} = call i64 ${getSym(tree.text)}()`);
        return { v: res, p: "1", kp: true };
      }
      const res = g.fresh("get.");
      g.emit(`${res} = call %pair ${getSym(tree.text)}()`);
      const pair = splitPair(g, res);
      // A kp value definition: the getter still
      // runs (the memo discipline is unchanged),
      // but its present flag is statically 1.
      if (ctx.presence.valueKp.has(tree.text)) return { v: pair.v, p: "1", kp: true };
      return pair;
    }
    case "infix": {
      const op = tree.op;
      if (ARITH_OPS.has(op)) return genArith(g, op, tree.left, tree.right, selfName, site, ctx);
      if (COMPARE_OPS.has(op)) return genCompare(g, op, tree.left, tree.right, selfName, site, ctx);
      if (op === "'") return genGet(g, tree, selfName, site, ctx);
      return genOr(g, tree.left, tree.right, selfName, site, ctx);
    }
    case "apply": {
      // Flatten the curried apply chain; the check
      // has confined the head to a definition whose
      // arity matches.
      const args: Tree[] = [];
      let head: Tree = tree;
      while (head.type === "apply") {
        args.unshift(head.arg);
        head = head.fn;
      }
      const callee = (head as Extract<Tree, { type: "name" }>).text;
      // Heap-list release (core0.2): an eligible
      // callee's call site marks the list tail
      // before the arguments (their allocations
      // die with the call too) and deletes from
      // the back after the call returns — every
      // path except a musttail self-call, whose
      // frame is the loop itself.
      const heapMark =
        ctx.heapRelease.has(callee) ||
        (ctx.heapReleaseGate && args.some((a) => argAllocates(a, ctx)))
          ? genHeapMark(g)
          : undefined;
      const argPairs = args.map((a) => genExpr(g, a, false, selfName, site, ctx) as Pair);
      if (ctx.o3) {
        // The -O3 contract (piece 11): the mouth
        // does not inspect `!_`. The call always
        // runs, with the arguments' carried
        // values — the binding law's compression
        // is not performed, so a void argument
        // binds its carried value instead of
        // binding nothing (outside the contract,
        // pinned loud in the tests) — and the
        // result is claimed present at the site:
        // the callee's absence, if its branching
        // all-missed, does not cross back. A tail
        // self-call is a musttail bare call
        // unconditionally: no possibly-partial
        // call exists under the contract.
        const bareArgs = argPairs.map((p) => `i64 ${p.v}`).join(", ");
        const res = g.fresh("call.");
        if (tail && selfName === callee && g.bare) {
          g.emit(`${res} = musttail call i64 ${fnSym(callee)}(${bareArgs})`);
          g.emit(`ret i64 ${res}`);
          return null;
        }
        g.emit(`${res} = call i64 ${fnSym(callee)}(${bareArgs})`);
        if (heapMark !== undefined) genHeapRelease(g, heapMark);
        return { v: res, p: "1", kp: true };
      }
      const flat = argPairs.map((p) => `i64 ${p.v}, i32 ${p.p}`).join(", ");
      // The binding law: a void argument binds
      // nothing, so a call some of whose arguments
      // may be void may answer the (partial)
      // function value instead of running the body.
      // The slice check has already confined such a
      // call to positions whose consumer reads a
      // function value as absent (an operand of
      // arithmetic, `|` or a comparison, or a
      // branch condition), or to a value
      // definition's own answer, where the boundary
      // rule answers the same void pair — everywhere
      // the function value would be observed inside
      // the program, its definition was skipped — so
      // on the path where not every argument is
      // present, the pair is the void pair, which is
      // exactly that absent reading. Arguments the presence
      // analysis has proven present (kp) cannot be
      // void: at an all-kp call site the call is
      // plain. A possibly-partial call never
      // reaches here in a function definition's tail
      // position (its function value would be the
      // enclosing function's own answer, and that
      // definition was skipped). In a value
      // definition's getter, tail position is the
      // program's boundary, where the boundary rule
      // answers the void pair for a function value —
      // exactly the branch-and-phi treatment below.
      const unchecked = argPairs.filter((p) => !p.kp);
      const tailSelf = tail && selfName === callee;
      if (unchecked.length === 0) {
        const res = g.fresh("call.");
        if (ctx.bare.has(callee)) {
          // A fully-proven callee (piece 9): the
          // call goes to its bare twin with the
          // values alone, and the result is
          // present by the callee's result fact
          // over present arguments — the pair is
          // re-formed here with the constant flag,
          // its kp claim re-read exactly as the
          // pair path below reads it. In the
          // twin's own body a tail self-call is a
          // musttail bare call; anywhere else the
          // call is plain and the enclosing
          // function's own exit re-forms (or, in a
          // twin, drops) the pair as its convention
          // requires.
          const bareArgs = argPairs.map((p) => `i64 ${p.v}`).join(", ");
          if (tailSelf && g.bare) {
            g.emit(`${res} = musttail call i64 ${fnbSym(callee)}(${bareArgs})`);
            g.emit(`ret i64 ${res}`);
            return null;
          }
          g.emit(`${res} = call i64 ${fnbSym(callee)}(${bareArgs})`);
          if (heapMark !== undefined) genHeapRelease(g, heapMark);
          const scope = new Map<string, boolean>();
          for (const [name, bound] of g.env) scope.set(name, bound.kp);
          if (exprKp(tree, scope, ctx.presence, site)) {
            return { v: res, p: "1", kp: true };
          }
          return { v: res, p: "1", kp: false };
        }
        if (tailSelf) {
          g.emit(`${res} = musttail call %pair ${fnSym(callee)}(${flat})`);
          g.emit(`ret %pair ${res}`);
          return null;
        }
        g.emit(`${res} = call %pair ${fnSym(callee)}(${flat})`);
        if (heapMark !== undefined) genHeapRelease(g, heapMark);
        const pair = splitPair(g, res);
        // A call whose result the presence analysis
        // proves present — the callee's result fact,
        // or a counted call to a countdown — carries
        // the constant flag, like any other kp pair.
        // The analysis is the single source of the
        // claim: the expression is re-read under the
        // environment's own kp flags, which are the
        // parameter facts the analysis derived.
        const scope = new Map<string, boolean>();
        for (const [name, bound] of g.env) scope.set(name, bound.kp);
        if (exprKp(tree, scope, ctx.presence, site)) {
          return { v: pair.v, p: "1", kp: true };
        }
        return pair;
      }
      if (tail && selfName !== undefined && !g.allowTailPartial) {
        throw new Error(
          "llvm: a possibly-partial call in tail position reached generation (its definition should have been skipped)",
        );
      }
      let allp = pres1(g, unchecked[0] as Pair);
      for (const p of unchecked.slice(1)) {
        const next = g.fresh("allp.");
        g.emit(`${next} = and i1 ${allp}, ${pres1(g, p)}`);
        allp = next;
      }
      const id = g.uniq();
      const callBlk = `docall.${id}`;
      const partialBlk = `partial.${id}`;
      const mergeBlk = `called.${id}`;
      g.emit(`br i1 ${allp}, label %${callBlk}, label %${partialBlk}`);
      g.newBlock(callBlk);
      const res = g.fresh("call.");
      g.emit(`${res} = call %pair ${fnSym(callee)}(${flat})`);
      const called = splitPair(g, res);
      g.emit(`br label %${mergeBlk}`);
      g.newBlock(partialBlk);
      g.emit(`br label %${mergeBlk}`);
      g.newBlock(mergeBlk);
      const mv = g.fresh("mv.");
      const mp = g.fresh("mp.");
      g.emit(`${mv} = phi i64 [ ${called.v}, %${callBlk} ], [ 0, %${partialBlk} ]`);
      g.emit(`${mp} = phi i32 [ ${called.p}, %${callBlk} ], [ 0, %${partialBlk} ]`);
      // The partial path allocated only the
      // arguments; their records are as dead as
      // the called path's — one release at the
      // merge covers both.
      if (heapMark !== undefined) genHeapRelease(g, heapMark);
      return { v: mv, p: mp, kp: false };
    }
    default:
      // The slice check keeps every other form out;
      // reaching here is an emitter bug, not a
      // program outside the slice.
      throw new Error(`llvm: tree outside the checked slice: ${tree.type}`);
  }
}

/** Will the pair generation returns for this tree
 *  carry the constant present flag? A sound
 *  under-reading of the generators' own kp returns
 *  (a tree it cannot prove is answered false, even
 *  where a generator might in fact return kp — a
 *  get, a comparison), used to decide where tail
 *  position may be handed to a branch arm:
 *  generation answers a possibly-partial call with
 *  the void pair instead of running it, and in
 *  tail position that path is a hard error, so
 *  tail may be passed only where every argument of
 *  the tail-position call is generation-known-
 *  present. */
function genKp(g: FnGen, tree: Tree, site: string | undefined, ctx: GenCtx): boolean {
  // Under the sharpened -O3 contract (piece 13)
  // every generated pair claims the constant
  // present bit, whatever the tree.
  if (ctx.o3) return true;
  switch (tree.type) {
    case "literal":
    case "unit":
      return true;
    case "void":
      return false;
    case "name": {
      const bound = g.env.get(tree.text);
      return bound ? bound.kp : ctx.presence.valueKp.has(tree.text);
    }
    case "bracket":
      return genKp(g, tree.inner, site, ctx);
    case "construct":
      return tree.items.length > 0 && tree.items.every((it) => genKp(g, it, site, ctx));
    case "infix": {
      const op = tree.op;
      if (ARITH_OPS.has(op)) {
        if (!genKp(g, tree.left, site, ctx) || !genKp(g, tree.right, site, ctx)) return false;
        if (op === "/" && !isNonzeroLiteral(tree.right)) return false;
        if (op === "+" || op === "-") {
          // A char-born `+` / `-` answers by the
          // result's validity, never by the constant
          // flag (see genArith).
          const state = shapeStateOf(ctx);
          const scope = kpScopeOfGen(g);
          const charBirth =
            (shapeOfTotal(tree.left, g.shapeEnv, scope, state, site as string).kind === "char") !==
            (shapeOfTotal(tree.right, g.shapeEnv, scope, state, site as string).kind === "char");
          if (charBirth) return false;
        }
        return true;
      }
      if (op === "|") return genKp(g, tree.left, site, ctx) || genKp(g, tree.right, site, ctx);
      return false;
    }
    case "apply": {
      // Under the -O3 contract a call's result is
      // claimed present at the site (piece 11), so
      // the generated pair always carries the
      // constant flag.
      if (ctx.o3) return true;
      const args: Tree[] = [];
      let head: Tree = tree;
      while (head.type === "apply") {
        args.unshift(head.arg);
        head = head.fn;
      }
      if (head.type !== "name") return false;
      return (
        args.every((a) => genKp(g, a, site, ctx)) &&
        exprKp(tree, kpScopeOfGen(g), ctx.presence, site)
      );
    }
    default:
      return false;
  }
}

/** The subterm tail position reaches from here:
 *  generation passes the tail flag through a
 *  bracket only when its inner is neither a
 *  construction (which drops it) nor a bracket
 *  (which a wrap drops). */
function tailTarget(tree: Tree): Tree {
  let t = tree;
  while (t.type === "bracket" && t.inner.type !== "construct" && t.inner.type !== "bracket") {
    t = t.inner;
  }
  return t;
}

/** May a branch arm be generated in tail position?
 *  In a memo getter (no self name) tail is inert in
 *  generation — it neither musttails nor errors.
 *  In a function, tail reaches only the apply at
 *  the arm's tail target, and that apply must not
 *  be possibly-partial: every one of its arguments
 *  generation-known-present. */
function tailSafeArm(g: FnGen, arm: Tree, selfName: string | undefined, site: string | undefined, ctx: GenCtx): boolean {
  if (selfName === undefined) return true;
  // Under the -O3 contract no call is
  // possibly-partial (piece 11): a tail-position
  // call always runs, so tail is always safe.
  if (ctx.o3) return true;
  const target = tailTarget(arm);
  if (target.type !== "apply") return true;
  const args: Tree[] = [];
  let head: Tree = target;
  while (head.type === "apply") {
    args.unshift(head.arg);
    head = head.fn;
  }
  if (head.type !== "name") return false;
  return args.every((a) => genKp(g, a, site, ctx));
}

/** Generate a block body: a branch row answers only
 *  when its condition is present AND its value is
 *  present — a `!_` arm falls through to the next
 *  row, as the value stage reads it. The plain rows
 *  answer as they come; a block no row answers
 *  answers `!_`.
 *
 *  The block stands in return position (a function
 *  body or a memo getter's), and its rows are read
 *  as the designer's switch (true): a row that hits
 *  returns its value. So an arm whose value is
 *  known present returns it outright — generated in
 *  tail position, where a self-call is a musttail
 *  call rather than a plain call feeding a presence
 *  test — and the last row's arm returns its pair
 *  outright too (an arm answering `!_` there
 *  answers the block's own `!_`). The presence test
 *  and its yield block remain only for an arm that
 *  may answer `!_` with rows behind it, where the
 *  fall-through genuinely consumes the pair. The
 *  row's own test is a presence test, so a
 *  comparison standing as the condition is
 *  generated in condition position (piece 10):
 *  its truth fold alone, no pair. */
/** One branch row read as a switch case (piece
 *  12): an equality test of an env-bound name
 *  against an integer or char constant, whose arm
 *  returns outright. Undefined where the row is
 *  not such a case — it then generates
 *  sequentially, exactly as before. */
interface SwitchCase {
  readonly subject: string;
  readonly value: bigint;
  readonly arm: Tree;
}

function switchCaseOf(
  g: FnGen,
  body: BlockBody,
  i: number,
  site: string | undefined,
  ctx: GenCtx,
): SwitchCase | undefined {
  const row = body.rows[i] as BlockBody["rows"][number];
  if (row.type !== "branch") return undefined;
  const condTree =
    row.cond.type === "bracket" && row.cond.inner.type === "infix" ? row.cond.inner : row.cond;
  if (condTree.type !== "infix" || (condTree.op !== "=" && condTree.op !== "==")) return undefined;
  // One side the subject name, the other the
  // constant; equality is symmetric and the
  // carried value is not consumed in condition
  // position, so either spelling is the same case.
  let subjectTree: Tree;
  let constTree: Tree;
  if (condTree.left.type === "name" && g.env.has(condTree.left.text)) {
    subjectTree = condTree.left;
    constTree = condTree.right;
  } else if (condTree.right.type === "name" && g.env.has(condTree.right.text)) {
    subjectTree = condTree.right;
    constTree = condTree.left;
  } else {
    return undefined;
  }
  if (constTree.type !== "literal") return undefined;
  let value: bigint;
  let charConst: boolean;
  if (/^-?\d+$/.test(constTree.text)) {
    value = BigInt(constTree.text);
    charConst = false;
  } else {
    const cc = charCodeOfLiteral(constTree.text);
    if (cc !== undefined) {
      // A signed `0u…` spelling is the Int past the
      // code, not a Char (piece 6's reading).
      value = cc.signed ? -BigInt(cc.code) : BigInt(cc.code);
      charConst = !cc.signed;
    } else if (constTree.text.startsWith("\\") && constTree.text.length >= 2) {
      const cp = constTree.text.slice(1).codePointAt(0);
      if (cp === undefined) return undefined;
      value = BigInt(cp);
      charConst = true;
    } else {
      return undefined;
    }
  }
  const subject = (subjectTree as Extract<Tree, { type: "name" }>).text;
  const kind = shapeOfTotal(subjectTree, g.shapeEnv, kpScopeOfGen(g), shapeStateOf(ctx), site as string).kind;
  if (kind !== "scalar" && kind !== "char" && kind !== "any") return undefined;
  // Birth discipline: `==` joins only where the
  // births statically agree. A mismatched `==`
  // row is static void today; it breaks the run
  // rather than being resurrected as a case. `=`
  // compares a char and an Int by magnitude, so
  // its rows join freely.
  if (condTree.op === "==" && charConst !== (kind === "char")) return undefined;
  if (condTree.op === "==" && kind === "any") return undefined;
  // The arm must return outright under piece 8's
  // rule; a may-answer-`!_` arm with rows behind
  // it breaks the run, its fall-through
  // continuation not approximated. Under the
  // sharpened -O3 contract (piece 13) every arm
  // returns outright, so such arms join the run
  // there (genKp answers true). A nested block
  // arm is outside the slice's generation here.
  const arm = row.value;
  if (arm.type === "block") return undefined;
  const last = i === body.rows.length - 1;
  if (
    !last &&
    !exprKp(arm, kpScopeOfGen(g), ctx.presence, site) &&
    !(ctx.o3 && genKp(g, arm, site, ctx))
  ) {
    return undefined;
  }
  return { subject, value, arm };
}

/** The switch run starting at row i (piece 12): a
 *  maximal run of consecutive cases on the same
 *  subject, duplicate constants keeping the first
 *  row, with at least two distinct cases.
 *  Undefined where no run starts here — the row
 *  then generates sequentially, byte for byte as
 *  before. Recognition consumes no fresh names,
 *  so a program with no run emits the module of
 *  before exactly. */
function switchRunAt(
  g: FnGen,
  body: BlockBody,
  i: number,
  site: string | undefined,
  ctx: GenCtx,
): { subject: string; cases: SwitchCase[]; end: number } | undefined {
  const first = switchCaseOf(g, body, i, site, ctx);
  if (first === undefined) return undefined;
  const cases: SwitchCase[] = [first];
  const seen = new Set<bigint>([first.value]);
  let end = i + 1;
  while (end < body.rows.length) {
    const c = switchCaseOf(g, body, end, site, ctx);
    if (c === undefined || c.subject !== first.subject) break;
    // A duplicate constant's row is unreachable
    // once the first arm returns outright; the
    // switch keeps the first case only.
    if (!seen.has(c.value)) {
      seen.add(c.value);
      cases.push(c);
    }
    end++;
  }
  if (cases.length < 2) return undefined;
  return { subject: first.subject, cases, end };
}

/** The shared subtraction (piece 16): a branch
 *  row comparing a known-present name mouth x
 *  against a nonzero literal K, where x's range
 *  at the row — its mouth interval refined by
 *  the earlier rows' fall-through, under the
 *  same arm-presence gate the analysis reads —
 *  proves x-K cannot overflow. The difference is
 *  computed once, before the branch, and the
 *  test reads it against 0: under the proof that
 *  is exactly the comparison, and the flag the
 *  subtraction sets is the test, where comparing
 *  the unmodified x and subtracting in the arm
 *  costs a separate compare (measured in
 *  probes/range: 3 instructions against 4; nsw
 *  does not fold and undoes the shared form, so
 *  the subtraction carries no flag). The
 *  difference is stashed for an exact `x - K`
 *  later in the body to reuse. Undefined — with
 *  nothing emitted and no fresh name consumed —
 *  where the shape or the proof does not stand,
 *  and the row generates as before, byte for
 *  byte. Equality rows are switch lowering's;
 *  this is the order comparisons' form. */
function sharedSubCond(
  g: FnGen,
  body: BlockBody,
  i: number,
  site: string | undefined,
  ctx: GenCtx,
): string | undefined {
  if (site === undefined) return undefined;
  const def = ctx.defs.get(site);
  if (def === undefined || !def.fn) return undefined;
  const row = body.rows[i] as BlockBody["rows"][number];
  if (row.type !== "branch") return undefined;
  const condTree =
    row.cond.type === "bracket" && row.cond.inner.type === "infix" ? row.cond.inner : row.cond;
  if (condTree.type !== "infix") return undefined;
  if (condTree.op !== "<" && condTree.op !== "<=" && condTree.op !== ">" && condTree.op !== ">=") {
    return undefined;
  }
  const b = boundOf(condTree);
  if (b === undefined || b.k === 0n) return undefined;
  const mouthIndex = def.mouths.findIndex((m) => m.kind === "name" && m.name === b.name);
  if (mouthIndex < 0) return undefined;
  const bound = g.env.get(b.name);
  if (bound === undefined || !bound.kp) return undefined;
  const mouthShape = ctx.shapes.paramShapes.get(site)?.[mouthIndex];
  if (mouthShape !== undefined && mouthShape.kind !== "scalar" && mouthShape.kind !== "char") {
    return undefined;
  }
  const mouthInterval = (ctx.ranges.mouth.get(site) as readonly Interval[])[mouthIndex];
  if (mouthInterval === undefined) return undefined;
  let env: ReadonlyMap<string, Interval> | undefined = new Map([[b.name, mouthInterval]]);
  const scope = scopeOfPresence(def, ctx.presence);
  for (let j = 0; j < i && env !== undefined; j++) {
    const prev = body.rows[j] as BlockBody["rows"][number];
    if (prev.type !== "branch" || prev.value.type === "block") continue;
    if (!exprKp(prev.value, scope, ctx.presence, site)) continue;
    env = refineRange(env, prev.cond, false);
  }
  if (env === undefined) return undefined;
  const iv = env.get(b.name) as Interval;
  if (iv === undefined) return undefined;
  const noOverflow = b.k > 0n ? iv.lo >= I64_MIN + b.k : iv.hi <= I64_MAX + b.k;
  if (!noOverflow) return undefined;
  const d = g.fresh("dsub.");
  g.emit(`${d} = sub i64 ${bound.v}, ${b.k}`);
  g.sharedSubs.set(`${b.name}\0${b.k}`, { subjectV: bound.v, d });
  const pred = b.op === "<" ? "slt" : b.op === "<=" ? "sle" : b.op === ">" ? "sgt" : "sge";
  const t = g.fresh("cmp.");
  g.emit(`${t} = icmp ${pred} i64 ${d}, 0`);
  return t;
}

/** A record's nonemptiness as a value test: load
 *  the length, compare against 0. */
function genLenNonzero(g: FnGen, ctx: GenCtx, recordValue: string): string {
  const len = heapLen(g, ctx, intToPtr(g, recordValue));
  const t = g.fresh("lenz.");
  g.emit(`${t} = icmp ne i64 ${len}, 0`);
  return t;
}

/** A get standing as a row's condition under the
 *  sharpened -O3 contract (piece 13): its presence
 *  is a value fact the record itself carries —
 *  in-range-ness — so condition position generates
 *  that test directly (one icmp on the length), as
 *  piece 10 generates a comparison's truth. No
 *  presence bit is materialized. The static-void
 *  keys (name, unit) and a scalar/char target's
 *  miss read false exactly, as value facts. */
function genGetCondO3(
  g: FnGen,
  tree: Extract<Tree, { type: "infix" }>,
  selfName: string | undefined,
  site: string | undefined,
  ctx: GenCtx,
): string {
  const keyTree = tree.right;
  if (keyTree.type === "unit") {
    genExpr(g, tree.left, false, selfName, site, ctx);
    return "false";
  }
  const dyn = dynKey(keyTree);
  if (dyn !== undefined) {
    // A dynamic position in condition position: its
    // in-range-ness is the value test, as a literal
    // position's is. (A dynamic name get is refused
    // at the check and never reaches here.)
    const T = genExpr(g, tree.left, false, selfName, site, ctx) as Pair;
    const K = genExpr(g, { type: "name", text: dyn.name }, false, selfName, site, ctx) as Pair;
    const tShape = shapeOfTotal(tree.left, g.shapeEnv, kpScopeOfGen(g), shapeStateOf(ctx), site as string);
    if (tShape.kind === "scalar" || tShape.kind === "char") {
      const eq0 = g.fresh("eq0.");
      g.emit(`${eq0} = icmp eq i64 ${K.v}, 0`);
      const eqm = g.fresh("eqm.");
      g.emit(`${eqm} = icmp eq i64 ${K.v}, -1`);
      const hit = g.fresh("hit.");
      g.emit(`${hit} = or i1 ${eq0}, ${eqm}`);
      return hit;
    }
    const base = intToPtr(g, T.v);
    const len = tShape.kind === "exact" ? `${tShape.elems.length}` : heapLen(g, ctx, base);
    const neg = g.fresh("neg.");
    g.emit(`${neg} = icmp slt i64 ${K.v}, 0`);
    const fromBack = g.fresh("idxb.");
    g.emit(`${fromBack} = add i64 ${len}, ${K.v}`);
    const idx = g.fresh("idx.");
    g.emit(`${idx} = select i1 ${neg}, i64 ${fromBack}, i64 ${K.v}`);
    const ge = g.fresh("ge.");
    g.emit(`${ge} = icmp sge i64 ${idx}, 0`);
    const lt = g.fresh("lt.");
    g.emit(`${lt} = icmp slt i64 ${idx}, ${len}`);
    const inr = g.fresh("inr.");
    g.emit(`${inr} = and i1 ${ge}, ${lt}`);
    return inr;
  }
  const key = staticKey(keyTree) as StaticKey;
  if (key.kind === "name") {
    genExpr(g, tree.left, false, selfName, site, ctx);
    return "false";
  }
  const T = genExpr(g, tree.left, false, selfName, site, ctx) as Pair;
  const tShape = shapeOfTotal(tree.left, g.shapeEnv, kpScopeOfGen(g), shapeStateOf(ctx), site as string);
  if (tShape.kind === "scalar" || tShape.kind === "char") {
    const hits =
      tShape.kind === "char"
        ? key.kind !== "slice" && (key.at === 0 || key.at === -1)
        : key.kind === "slice"
          ? key.from === 0 || key.from === -1
          : key.at === 0 || key.at === -1;
    return hits ? "true" : "false";
  }
  const base = intToPtr(g, T.v);
  const len = tShape.kind === "exact" ? `${tShape.elems.length}` : heapLen(g, ctx, base);
  // Position `at` is in range exactly when the
  // length covers it: at >= 0 needs len > at; a
  // negative at counts from the end and needs
  // len >= -at. A slice is present exactly when
  // its start is in range the same way. An index
  // beyond the i64-safe range is in range of
  // nothing this stage builds.
  const inRange = (at: number): string => {
    if (!Number.isSafeInteger(at)) return "false";
    const t = g.fresh("inr.");
    if (at >= 0) g.emit(`${t} = icmp slt i64 ${at}, ${len}`);
    else g.emit(`${t} = icmp sge i64 ${len}, ${-at}`);
    return t;
  };
  if (key.kind === "pos" || key.kind === "one") return inRange(key.at);
  const startIn = inRange(key.from);
  if ((tShape.kind === "text" || tShape.kind === "textish") && startIn !== "false") {
    // A slice on a length-1 text is the char slice:
    // void in the value stage, a value fact here.
    const notOne = g.fresh("notone.");
    g.emit(`${notOne} = icmp ne i64 ${len}, 1`);
    const t = g.fresh("sin.");
    g.emit(`${t} = and i1 ${startIn}, ${notOne}`);
    return t;
  }
  return startIn;
}

/** A row's condition under the sharpened -O3
 *  contract (piece 13). Branching on values stays
 *  exact: a comparison generates its truth, a get
 *  its in-range test, a sequence name or a
 *  construction its length test — value facts the
 *  record carries, no presence bit anywhere. Every
 *  other condition — arithmetic, a rescue, a call,
 *  a void literal, a scalar name — is assumed
 *  present and its row always taken: branching on
 *  being `!_` is wholly outside the contract, and
 *  that divergence is pinned loud in the tests.
 *  The condition expression is still generated, so
 *  evaluation (allocations, calls) is exact. */
function genCondO3(
  g: FnGen,
  cond: Tree,
  selfName: string | undefined,
  site: string | undefined,
  ctx: GenCtx,
): string {
  if (cond.type === "bracket") {
    const inner = cond.inner;
    if (inner.type === "infix" && COMPARE_OPS.has(inner.op)) {
      return genCompareCond(g, inner.op, inner.left, inner.right, selfName, site, ctx);
    }
    if (inner.type === "construct") {
      const pair = genExpr(g, cond, false, selfName, site, ctx) as Pair;
      return genLenNonzero(g, ctx, pair.v);
    }
    if (inner.type === "bracket") {
      genExpr(g, cond, false, selfName, site, ctx);
      return "true";
    }
    return genCondO3(g, inner, selfName, site, ctx);
  }
  if (cond.type === "infix") {
    if (COMPARE_OPS.has(cond.op)) {
      return genCompareCond(g, cond.op, cond.left, cond.right, selfName, site, ctx);
    }
    if (cond.op === "'") return genGetCondO3(g, cond, selfName, site, ctx);
    genExpr(g, cond, false, selfName, site, ctx);
    return "true";
  }
  if (cond.type === "name") {
    const bound = g.env.get(cond.text);
    if (bound) {
      const shape = g.shapeEnv.get(cond.text);
      if (shape?.kind === "seq") return genLenNonzero(g, ctx, bound.v);
      if (shape?.kind === "exact") return shape.elems.length > 0 ? "true" : "false";
      return "true";
    }
    const pair = genExpr(g, cond, false, selfName, site, ctx) as Pair;
    const shape = ctx.shapes.valueShapes.get(cond.text);
    if (shape?.kind === "seq") return genLenNonzero(g, ctx, pair.v);
    if (shape?.kind === "exact") return shape.elems.length > 0 ? "true" : "false";
    return "true";
  }
  if (cond.type === "construct") {
    const pair = genExpr(g, cond, false, selfName, site, ctx) as Pair;
    return genLenNonzero(g, ctx, pair.v);
  }
  genExpr(g, cond, false, selfName, site, ctx);
  return "true";
}

function genBlock(g: FnGen, body: BlockBody, selfName: string | undefined, site: string | undefined, ctx: GenCtx): void {
  // The range environment threading the rows: an
  // arm generates under its condition's
  // refinement, later rows under the fall-through
  // refinement where the arm is proven present
  // whenever it answers (analyzeRanges' own
  // fall-through rule — a may-void arm also falls
  // through with the condition true, so its
  // negation claims nothing there).
  let rangeCur: ReadonlyMap<string, Interval> | undefined = rangeEnvOf(g, site, ctx);
  for (let i = 0; i < body.rows.length; i++) {
    const row = body.rows[i] as BlockBody["rows"][number];
    const last = i === body.rows.length - 1;
    if (row.type === "branch") {
      // Switch lowering (piece 12): a run of
      // equality rows on one subject generates as
      // a real LLVM switch; the backend picks the
      // jump table or the decision tree. A subject
      // not known present is guarded into the
      // switch on its presence — a void subject
      // falls straight to the run's fall-through,
      // as every row's condition reads void today.
      // Under -O3 presence is assumed; no guard.
      // Each case generates its arm in tail
      // position and returns, as today's take
      // block does; the default is the fall-through
      // block, where the remaining rows continue.
      const run = switchRunAt(g, body, i, site, ctx);
      if (run !== undefined) {
        const subject = g.env.get(run.subject) as Pair;
        const id = g.uniq();
        const fall = `swnext.${id}`;
        if (!ctx.o3 && !subject.kp) {
          const sw = `switch.${id}`;
          g.emit(`br i1 ${pres1(g, subject)}, label %${sw}, label %${fall}`);
          g.newBlock(sw);
        }
        const caseLabels = run.cases.map((_, k) => `swcase.${id}.${k}`);
        const table = run.cases
          .map((c, k) => `i64 ${c.value}, label %${caseLabels[k] as string}`)
          .join(" ");
        g.emit(`switch i64 ${subject.v}, label %${fall} [ ${table} ]`);
        run.cases.forEach((c, k) => {
          g.newBlock(caseLabels[k] as string);
          const savedRange = g.rangeEnv;
          if (rangeCur !== undefined) {
            const cur = new Map(rangeCur);
            cur.set(run.subject, { lo: BigInt(c.value), hi: BigInt(c.value) });
            g.rangeEnv = cur;
          }
          const val = genExpr(g, c.arm, tailSafeArm(g, c.arm, selfName, site, ctx), selfName, site, ctx);
          g.rangeEnv = savedRange;
          if (val !== null) retPair(g, val);
        });
        g.newBlock(fall);
        i = run.end - 1;
        continue;
      }
      // A comparison standing as the row's
      // condition is generated in condition
      // position (piece 10): the test below
      // consumes only its presence, so no pair is
      // built for it. A single bracket around the
      // comparison is the reader's grouping, which
      // generation passes through, so it takes the
      // same path; every other condition shape —
      // a name, a call, a `|`, a double bracket's
      // wrap — keeps the pair path and its pres1.
      const condTree =
        row.cond.type === "bracket" && row.cond.inner.type === "infix" ? row.cond.inner : row.cond;
      let cp: string;
      // The shared subtraction (piece 16): where
      // the range proof stands, the row's test
      // reads the difference against 0 — at either
      // level, since the -O3 contract assumes
      // presence, not no-overflow, and the proof
      // is what makes the value exact there too.
      const shared = sharedSubCond(g, body, i, site, ctx);
      if (shared !== undefined) {
        cp = shared;
      } else if (ctx.o3) {
        // The sharpened -O3 contract (piece 13):
        // value-fact conditions generate their value
        // test; every other condition is assumed
        // present (see genCondO3).
        cp = genCondO3(g, row.cond, selfName, site, ctx);
      } else if (condTree.type === "infix" && COMPARE_OPS.has(condTree.op)) {
        cp = genCompareCond(g, condTree.op, condTree.left, condTree.right, selfName, site, ctx);
      } else {
        const cond = genExpr(g, row.cond, false, selfName, site, ctx) as Pair;
        cp = pres1(g, cond);
      }
      const id = g.uniq();
      const take = `take.${id}`;
      const next = `next.${id}`;
      g.emit(`br i1 ${cp}, label %${take}, label %${next}`);
      g.newBlock(take);
      const arm = row.value as Tree;
      const savedRange = g.rangeEnv;
      if (rangeCur !== undefined) {
        g.rangeEnv = refineRange(rangeCur, row.cond, true) ?? rangeCur;
      }
      // Under the sharpened -O3 contract (piece 13)
      // every arm returns directly in tail position:
      // the fall-through presence test is deleted,
      // and a void arm's carried value is the
      // answer where the oracle would fall through —
      // branching on being `!_` is wholly outside
      // the contract, pinned loud in the tests.
      if (ctx.o3 || last || exprKp(arm, kpScopeOfGen(g), ctx.presence, site)) {
        const val = genExpr(g, arm, tailSafeArm(g, arm, selfName, site, ctx), selfName, site, ctx);
        if (val !== null) retPair(g, val);
      } else {
        const val = genExpr(g, arm, false, selfName, site, ctx) as Pair;
        const vp = pres1(g, val);
        const yld = `yield.${id}`;
        g.emit(`br i1 ${vp}, label %${yld}, label %${next}`);
        g.newBlock(yld);
        retPair(g, val);
      }
      g.rangeEnv = savedRange;
      if (rangeCur !== undefined && exprKp(arm, kpScopeOfGen(g), ctx.presence, site)) {
        rangeCur = refineRange(rangeCur, row.cond, false);
        g.rangeEnv = rangeCur;
      }
      g.newBlock(next);
    } else {
      const val = genExpr(g, row.tree, last, selfName, site, ctx);
      if (val !== null) retPair(g, val);
      if (!last) g.newBlock();
    }
  }
  if (!g.terminated()) retPair(g, ctx.o3 ? { v: "0", p: "1", kp: true } : { v: "0", p: "0", kp: false });
}

/** Scan-fold loop recognition (array-scan piece):
 *  a bare two-mouth definition
 *    scan: i a?
 *      i < K: scan (i + 1) (a + ((big ' i) | 0))
 *      a
 *  is a fold over a record's slots. Tail
 *  recursion already loops, but the backend
 *  cannot vectorize a musttail self-call; the
 *  same computation as an explicit loop over a
 *  hoisted vessel pointer can (wrapping i64
 *  addition is associative, so the reduction
 *  reassociation vectorization performs is
 *  exact). The proof obligations: the index
 *  mouth's interval is nonnegative (so every
 *  turn's index is in [0, K)), the record is a
 *  known-present value definition of scalar/char
 *  elements, and either its exact length covers
 *  K or the length is loaded once and each
 *  element select reads the rescue the source
 *  wrote. Anything else generates as before. */
function genScanLoop(
  g: FnGen,
  body: Tree | BlockBody,
  selfName: string | undefined,
  site: string | undefined,
  ctx: GenCtx,
): boolean {
  if (!g.bare || selfName === undefined || site !== selfName || body.type !== "block") return false;
  const def = ctx.defs.get(site);
  if (def === undefined || def.mouths.length !== 2) return false;
  const m0 = def.mouths[0] as Def["mouths"][number];
  const m1 = def.mouths[1] as Def["mouths"][number];
  if (m0.kind !== "name" || m1.kind !== "name") return false;
  if (body.rows.length !== 2) return false;
  const row0 = body.rows[0] as BlockBody["rows"][number];
  const row1 = body.rows[1] as BlockBody["rows"][number];
  if (row0.type !== "branch" || row1.type !== "row") return false;
  const fall = unbracket(row1.tree);
  if (fall.type !== "name" || fall.text !== m1.name) return false;
  const cond = unbracket(row0.cond);
  if (cond.type !== "infix" || cond.op !== "<") return false;
  const condL = unbracket(cond.left);
  if (condL.type !== "name" || condL.text !== m0.name) return false;
  const kVal = literalScalarValue(unbracket(cond.right));
  if (kVal === undefined || kVal <= 0n || kVal >= I64_MAX) return false;
  const iv = rangeEnvOf(g, site, ctx).get(m0.name);
  if (iv === undefined || iv.lo < 0n) return false;
  const arm = unbracket(row0.value as Tree);
  if (arm.type !== "apply") return false;
  const args: Tree[] = [];
  let head: Tree = arm;
  while (head.type === "apply") {
    args.unshift(head.arg);
    head = head.fn;
  }
  if (head.type !== "name" || head.text !== selfName || args.length !== 2) return false;
  const step = unbracket(args[0] as Tree);
  if (step.type !== "infix" || step.op !== "+") return false;
  const stepSides = [unbracket(step.left), unbracket(step.right)];
  const stepOk =
    (stepSides[0]?.type === "name" && stepSides[0].text === m0.name &&
      literalScalarValue(stepSides[1] as Tree) === 1n) ||
    (stepSides[1]?.type === "name" && stepSides[1].text === m0.name &&
      literalScalarValue(stepSides[0] as Tree) === 1n);
  if (!stepOk) return false;
  const acc = unbracket(args[1] as Tree);
  if (acc.type !== "infix" || acc.op !== "+") return false;
  const accSides = [unbracket(acc.left), unbracket(acc.right)];
  const accIdx = accSides.findIndex((t) => t?.type === "name" && t.text === m1.name);
  if (accIdx < 0) return false;
  let elemTree = accSides[1 - accIdx] as Tree;
  if (elemTree.type === "infix" && elemTree.op === "|") {
    if (literalScalarValue(unbracket(elemTree.right)) !== 0n) return false;
    elemTree = unbracket(elemTree.left);
  }
  if (elemTree.type !== "infix" || elemTree.op !== "'") return false;
  const seqTree = unbracket(elemTree.left);
  if (seqTree.type !== "name" || g.env.has(seqTree.text)) return false;
  const keyTree = elemTree.right;
  const dyn = dynKey(keyTree);
  const keyName = dyn?.name ?? (keyTree.type === "name" ? keyTree.text : undefined);
  if (keyName !== m0.name) return false;
  const seqDef = ctx.defs.get(seqTree.text);
  if (seqDef === undefined || seqDef.fn) return false;
  if (!ctx.o3 && !ctx.presence.valueKp.has(seqTree.text) && !ctx.staticRecords.has(seqTree.text)) return false;
  const shape = ctx.shapes.valueShapes.get(seqTree.text);
  if (shape === undefined) return false;
  let exactLen: number | undefined;
  if (shape.kind === "exact") {
    if (!shape.elems.every((e) => e.kind === "scalar" || e.kind === "char")) return false;
    exactLen = shape.elems.length;
  } else if (shape.kind === "seq") {
    if (shape.elem !== "mixed" && shape.elem.kind !== "scalar" && shape.elem.kind !== "char") return false;
  } else if (shape.kind !== "string" && shape.kind !== "text") {
    return false;
  }
  const iPair = g.env.get(m0.name) as Pair;
  const aPair = g.env.get(m1.name) as Pair;
  const vessel = genExpr(g, seqTree, false, selfName, site, ctx) as Pair;
  const base = intToPtr(g, vessel.v);
  const len = exactLen !== undefined && BigInt(exactLen) >= kVal ? undefined : heapLen(g, ctx, base);
  const entryBlk = g.curLabel();
  const id = g.uniq();
  const loopBlk = `scanloop.${id}`;
  const bodyBlk = `scanbody.${id}`;
  const exitBlk = `scanexit.${id}`;
  g.emit(`br label %${loopBlk}`);
  g.newBlock(loopBlk);
  const iPhi = g.fresh("i.");
  const aPhi = g.fresh("acc.");
  const iNext = g.fresh("inext.");
  const aNext = g.fresh("accnext.");
  g.emit(`${iPhi} = phi i64 [ ${iPair.v}, %${entryBlk} ], [ ${iNext}, %${bodyBlk} ]`);
  g.emit(`${aPhi} = phi i64 [ ${aPair.v}, %${entryBlk} ], [ ${aNext}, %${bodyBlk} ]`);
  const cmp = g.fresh("cmp.");
  g.emit(`${cmp} = icmp slt i64 ${iPhi}, ${kVal}`);
  g.emit(`br i1 ${cmp}, label %${bodyBlk}, label %${exitBlk}`);
  g.newBlock(bodyBlk);
  const slot = g.fresh("slot.");
  g.emit(`${slot} = add i64 ${iPhi}, 1`);
  let elem = heapLoad(g, base, slot);
  if (len !== undefined) {
    const lt = g.fresh("lt.");
    g.emit(`${lt} = icmp slt i64 ${iPhi}, ${len}`);
    const sel = g.fresh("elem.");
    g.emit(`${sel} = select i1 ${lt}, i64 ${elem}, i64 0`);
    elem = sel;
  }
  g.emit(`${aNext} = add i64 ${aPhi}, ${elem}`);
  g.emit(`${iNext} = add i64 ${iPhi}, 1`);
  g.emit(`br label %${loopBlk}, !llvm.loop !{!{!"llvm.loop.vectorize.enable", i1 true}}`);
  g.newBlock(exitBlk);
  retPair(g, { v: aPhi, p: "1", kp: true });
  return true;
}


/** Map walk / composition fusion (comp-fusion
 *  piece): a mapping point-free definition
 *  [+ k,] / [* k,] — or a composition of such
 *  maps, fused at desugar into one affine
 *  element operation — over a vessel mouth is
 *  one loop: allocate the output record once,
 *  transform each slot, no intermediate record
 *  for a composition and no rest copy. A scalar
 *  mouth declines to the affine body (the
 *  oracle maps a scalar to a scalar). An absent
 *  mouth answers the void pair without
 *  entering (compression at the composed
 *  mouth, measured in piece 15). */
function genMapWalk(g: FnGen, def: Def, pair: Pair, shape: Shape, ctx: GenCtx): boolean {
  const aff = def.mapAffine;
  if (aff === undefined) return false;
  if (shape.kind === "exact") {
    if (!shape.elems.every((e) => e.kind === "scalar" || e.kind === "char")) return false;
  } else if (shape.kind === "seq") {
    if (shape.elem === "mixed" || (shape.elem.kind !== "scalar" && shape.elem.kind !== "char")) return false;
  } else return false;
  if (!ctx.o3 && !g.bare && !pair.kp) {
    const id0 = g.uniq();
    const enterBlk = `mapenter.${id0}`;
    const absentBlk = `mapabsent.${id0}`;
    g.emit(`br i1 ${pres1(g, pair)}, label %${enterBlk}, label %${absentBlk}`);
    g.newBlock(absentBlk);
    retPair(g, { v: "0", p: "0", kp: false });
    g.newBlock(enterBlk);
  }
  const srcBase = intToPtr(g, pair.v);
  const len = heapLen(g, ctx, srcBase);
  const slots = g.fresh("mapslots.");
  g.emit(`${slots} = add i64 ${len}, 1`);
  const base = genAlloc(g, slots);
  heapStore(g, base, "0", len);
  const scope = freshCopyScope(ctx);
  const entryBlk = g.curLabel();
  const id = g.uniq();
  const loopBlk = `maploop.${id}`;
  const bodyBlk = `mapbody.${id}`;
  const exitBlk = `mapexit.${id}`;
  g.emit(`br label %${loopBlk}`);
  g.newBlock(loopBlk);
  const iPhi = g.fresh("mi.");
  const iNext = g.fresh("minext.");
  g.emit(`${iPhi} = phi i64 [ 0, %${entryBlk} ], [ ${iNext}, %${bodyBlk} ]`);
  const cmp = g.fresh("mcmp.");
  g.emit(`${cmp} = icmp slt i64 ${iPhi}, ${len}`);
  g.emit(`br i1 ${cmp}, label %${bodyBlk}, label %${exitBlk}`);
  g.newBlock(bodyBlk);
  const slot = g.fresh("mslot.");
  g.emit(`${slot} = add i64 ${iPhi}, 1`);
  let val = heapLoad(g, srcBase, slot, `, !noalias ${scope}`);
  if (aff.mul !== 1n) {
    const scaled = g.fresh("mscaled.");
    g.emit(`${scaled} = mul i64 ${val}, ${aff.mul}`);
    val = scaled;
  }
  if (aff.add !== 0n) {
    const shifted = g.fresh("mshifted.");
    g.emit(`${shifted} = add i64 ${val}, ${aff.add}`);
    val = shifted;
  }
  heapStore(g, base, slot, val, `, !alias.scope ${scope}`);
  g.emit(`${iNext} = add i64 ${iPhi}, 1`);
  g.emit(`br label %${loopBlk}, !llvm.loop !{!{!"llvm.loop.vectorize.enable", i1 true}}`);
  g.newBlock(exitBlk);
  retPair(g, { v: ptrToInt(g, base), p: "1", kp: true });
  return true;
}

/** Walk-fold loop recognition (opt-next piece):
 *  a single pattern mouth definition
 *    sum: [x ~xs]?
 *      xs ' 0: x + (sum xs)
 *      x
 *  is a fold over the vessel's slots. The
 *  general generation copies the spread rest at
 *  every level (O(L^2) slot copies per walk —
 *  the pattern walk's whole cost, measured
 *  2026-12-13: 1153 ns/turn against the array
 *  scan's 8.8 for the same 64 elements). The
 *  copy exists so the rest vessel's identity is
 *  fresh; here the rest is only dismantled by
 *  the same pattern and its length tested, so
 *  no identity is observable and the walk is
 *  the same computation as an explicit loop
 *  over the hoisted vessel pointer (wrapping
 *  addition is associative, so
 *  the reduction reassociation vectorization
 *  performs is exact). Proof obligations: the
 *  mouth's shape claim is
 *  scalar/char elements, the body is exactly
 *  the two rows above (combine op +, the
 *  recursive call on the rest name alone, an
 *  optional | 0 rescue on it, fall-through the
 *  head name). An empty vessel answers void
 *  (the head is absent), a singleton its head.
 *  Anything else generates as before. */
function walkFoldParts(
  def: Def,
): { head: string; rest: string } | undefined {
  if (def.mouths.length !== 1 || def.body.type !== "block") return undefined;
  const mouth = def.mouths[0] as Def["mouths"][number];
  if (mouth.kind !== "pattern" || mouth.elems.length !== 2) return undefined;
  const headElem = mouth.elems[0] as PatternElem;
  const restElem = mouth.elems[1] as PatternElem;
  if (headElem.type !== "name" || restElem.type !== "spread") return undefined;
  const rows = def.body.rows;
  if (rows.length !== 2) return undefined;
  const row0 = rows[0] as BlockBody["rows"][number];
  const row1 = rows[1] as BlockBody["rows"][number];
  if (row0.type !== "branch" || row1.type !== "row") return undefined;
  const fall = unbracket(row1.tree);
  if (fall.type !== "name" || fall.text !== headElem.name) return undefined;
  const cond = unbracket(row0.cond);
  if (cond.type !== "infix" || cond.op !== "'") return undefined;
  const condL = unbracket(cond.left);
  if (condL.type !== "name" || condL.text !== restElem.name) return undefined;
  if (literalScalarValue(unbracket(cond.right)) !== 0n) return undefined;
  const arm = unbracket(row0.value as Tree);
  if (arm.type !== "infix" || arm.op !== "+") return undefined;
  const sides = [unbracket(arm.left), unbracket(arm.right)];
  const headIdx = sides.findIndex((t) => t?.type === "name" && t.text === headElem.name);
  if (headIdx < 0) return undefined;
  let rec = sides[1 - headIdx] as Tree;
  if (rec.type === "infix" && rec.op === "|") {
    if (literalScalarValue(unbracket(rec.right)) !== 0n) return undefined;
    rec = unbracket(rec.left);
  }
  if (rec.type !== "apply") return undefined;
  const recFn = unbracket(rec.fn);
  const recArg = unbracket(rec.arg);
  if (recFn.type !== "name" || recFn.text !== def.name) return undefined;
  if (recArg.type !== "name" || recArg.text !== restElem.name) return undefined;
  return { head: headElem.name, rest: restElem.name };
}

/** The record depth of an exact nested cons
 *  claim exact[scalar, exact[scalar, ...]]
 *  ending in exact[scalar, scalar], or
 *  undefined where the claim is not that chain.
 *  Depth one is the flat two-element record;
 *  a nested sum needs at least two. */
function consChainDepth(shape: Shape): number | undefined {
  if (shape.kind !== "exact" || shape.elems.length !== 2) return undefined;
  if ((shape.elems[0] as Shape).kind !== "scalar") return undefined;
  const tail = shape.elems[1] as Shape;
  if (tail.kind === "scalar") return 1;
  const rest = consChainDepth(tail);
  return rest === undefined ? undefined : rest + 1;
}

/** Nested-sum consumer admission: the walk-fold
 *  sum over a nested cons result. The oracle
 *  binds the spread rest to the tail record
 *  itself ([y ~ys] over [2, [4, 6]] binds
 *  ys = [4, 6]), so the same two rows sum the
 *  chain — but the shape join of the external
 *  nested claim with the recursive rest claim
 *  is seq-mixed, and the flat loop would add
 *  the tail pointer as an element. Admission
 *  is only under one exact nested claim at
 *  every external call site (seeded in
 *  analyzeShapes): the depth is then static,
 *  which is what tells the innermost scalar
 *  from a tail record — at varying depths the
 *  two are the same i64 slot and no runtime
 *  test separates them soundly, so varying
 *  lengths keep their named refusal. The
 *  generation follows the tail pointers,
 *  adding each head and the innermost scalar;
 *  no rest copy, no recursion call, no
 *  allocation. An absent mouth answers the
 *  void pair, as the flat walk's does. */
function genNestedSum(g: FnGen, def: Def, pair: Pair, shape: Shape, ctx: GenCtx): boolean {
  if (walkFoldParts(def) === undefined) return false;
  const depth = consChainDepth(shape);
  if (depth === undefined || depth < 2) return false;
  if (!pair.kp && !ctx.o3 && !g.bare) {
    const id0 = g.uniq();
    const enterBlk = `nwalkenter.${id0}`;
    const absentBlk = `nwalkabsent.${id0}`;
    g.emit(`br i1 ${pres1(g, pair)}, label %${enterBlk}, label %${absentBlk}`);
    g.newBlock(absentBlk);
    retPair(g, { v: "0", p: "0", kp: false });
    g.newBlock(enterBlk);
  }
  let cur = pair.v;
  let acc: string | undefined;
  for (let i = 0; i < depth; i++) {
    const base = intToPtr(g, cur);
    const head = heapLoad(g, base, "1");
    const tail = heapLoad(g, base, "2");
    if (acc === undefined) {
      acc = head;
    } else {
      const next = g.fresh("nwalkacc.");
      g.emit(`${next} = add i64 ${acc}, ${head}`);
      acc = next;
    }
    cur = tail;
  }
  const total = g.fresh("nwalktotal.");
  g.emit(`${total} = add i64 ${acc as string}, ${cur}`);
  retPair(g, { v: total, p: "1", kp: true });
  return true;
}

function genWalkFold(g: FnGen, def: Def, pair: Pair, shape: Shape, ctx: GenCtx): boolean {
  if (walkFoldParts(def) === undefined) return false;
  if (shape.kind === "exact") {
    if (!shape.elems.every((e) => e.kind === "scalar" || e.kind === "char")) return false;
  } else if (shape.kind === "seq") {
    if (shape.elem === "mixed" || (shape.elem.kind !== "scalar" && shape.elem.kind !== "char")) return false;
  } else return false;
  const op = "add";
  if (!pair.kp && !ctx.o3 && !g.bare) {
    // An absent mouth answers the void pair
    // without entering (the binding law's
    // compression at this surface).
    const id0 = g.uniq();
    const enterBlk = `walkenter.${id0}`;
    const absentBlk = `walkabsent.${id0}`;
    g.emit(`br i1 ${pres1(g, pair)}, label %${enterBlk}, label %${absentBlk}`);
    g.newBlock(absentBlk);
    retPair(g, { v: "0", p: "0", kp: false });
    g.newBlock(enterBlk);
  }
  const base = intToPtr(g, pair.v);
  const len = heapLen(g, ctx, base);
  const entryBlk = g.curLabel();
  const id = g.uniq();
  const loopBlk = `walkloop.${id}`;
  const bodyBlk = `walkbody.${id}`;
  const exitBlk = `walkexit.${id}`;
  g.emit(`br label %${loopBlk}`);
  g.newBlock(loopBlk);
  const iPhi = g.fresh("wi.");
  const aPhi = g.fresh("wacc.");
  const iNext = g.fresh("winext.");
  const aNext = g.fresh("waccnext.");
  const init = "0";
  g.emit(`${iPhi} = phi i64 [ 0, %${entryBlk} ], [ ${iNext}, %${bodyBlk} ]`);
  g.emit(`${aPhi} = phi i64 [ ${init}, %${entryBlk} ], [ ${aNext}, %${bodyBlk} ]`);
  const cmp = g.fresh("wcmp.");
  g.emit(`${cmp} = icmp slt i64 ${iPhi}, ${len}`);
  g.emit(`br i1 ${cmp}, label %${bodyBlk}, label %${exitBlk}`);
  g.newBlock(bodyBlk);
  const slot = g.fresh("wslot.");
  g.emit(`${slot} = add i64 ${iPhi}, 1`);
  const elem = heapLoad(g, base, slot);
  g.emit(`${aNext} = ${op} i64 ${aPhi}, ${elem}`);
  g.emit(`${iNext} = add i64 ${iPhi}, 1`);
  g.emit(`br label %${loopBlk}, !llvm.loop !{!{!"llvm.loop.vectorize.enable", i1 true}}`);
  g.newBlock(exitBlk);
  if (ctx.o3 || g.bare) {
    // Bare exits claim present; the empty
    // vessel's carried value is the identity,
    // where the oracle answers void — under
    // -O3 that is the contract, and a bare twin
    // only exists where presence is proven, so
    // the empty case is unreachable there.
    retPair(g, { v: aPhi, p: "1", kp: true });
  } else {
    const has = g.fresh("whas.");
    g.emit(`${has} = icmp ne i64 ${len}, 0`);
    const pres = g.fresh("wpres.");
    g.emit(`${pres} = zext i1 ${has} to i32`);
    retPair(g, { v: aPhi, p: pres, kp: false });
  }
  return true;
}

/** Accumulator walk recognition (opt-next2
 *  piece): the two-mouth form
 *    go: [x ~xs] acc?
 *      xs ' 0: go xs (acc + x)
 *      acc + x
 *  is the same fold with the accumulator
 *  carried explicitly — an empty vessel
 *  answers the accumulator (the surviving
 *  side of acc + void), a singleton acc + x.
 *  The rest is only dismantled by the same
 *  pattern, so its fresh identity is
 *  unobservable and the per-level rest copy
 *  is erasable by that proof, exactly as in
 *  genWalkFold. The recursive call's second
 *  argument may be void in the presence
 *  analysis (the head of an empty vessel), so
 *  the binding-law pass would refuse the
 *  definition as a possibly-partial call;
 *  this exact shape is exempted there,
 *  because the loop generation below never
 *  observes a function value: an absent
 *  vessel or accumulator answers the void
 *  pair at the surface, which is what every
 *  consuming context in the slice reads from
 *  the oracle's compressed function value
 *  (arithmetic on it answers the surviving
 *  side; applying it is refused elsewhere). */
function accWalkParts(def: Def): { head: string; rest: string; acc: string } | undefined {
  if (def.mouths.length !== 2 || def.body.type !== "block") return undefined;
  const mouth = def.mouths[0] as Def["mouths"][number];
  const accMouth = def.mouths[1] as Def["mouths"][number];
  if (mouth.kind !== "pattern" || mouth.elems.length !== 2) return undefined;
  if (accMouth.kind !== "name") return undefined;
  const headElem = mouth.elems[0] as PatternElem;
  const restElem = mouth.elems[1] as PatternElem;
  if (headElem.type !== "name" || restElem.type !== "spread") return undefined;
  const acc = accMouth.name;
  const isAccPlusHead = (t: Tree): boolean => {
    const u = unbracket(t);
    if (u.type !== "infix" || u.op !== "+") return false;
    const sides = [unbracket(u.left), unbracket(u.right)];
    const names = sides.map((s) => (s.type === "name" ? s.text : undefined));
    return (
      (names[0] === acc && names[1] === headElem.name) ||
      (names[0] === headElem.name && names[1] === acc)
    );
  };
  const rows = def.body.rows;
  if (rows.length !== 2) return undefined;
  const row0 = rows[0] as BlockBody["rows"][number];
  const row1 = rows[1] as BlockBody["rows"][number];
  if (row0.type !== "branch" || row1.type !== "row") return undefined;
  if (!isAccPlusHead(row1.tree)) return undefined;
  const cond = unbracket(row0.cond);
  if (cond.type !== "infix" || cond.op !== "'") return undefined;
  const condL = unbracket(cond.left);
  if (condL.type !== "name" || condL.text !== restElem.name) return undefined;
  if (literalScalarValue(unbracket(cond.right)) !== 0n) return undefined;
  const arm = unbracket(row0.value as Tree);
  if (arm.type !== "apply") return undefined;
  const inner = unbracket(arm.fn);
  if (inner.type !== "apply") return undefined;
  const fn = unbracket(inner.fn);
  if (fn.type !== "name" || fn.text !== def.name) return undefined;
  const arg0 = unbracket(inner.arg);
  if (arg0.type !== "name" || arg0.text !== restElem.name) return undefined;
  if (!isAccPlusHead(arm.arg)) return undefined;
  return { head: headElem.name, rest: restElem.name, acc };
}

function genAccWalkFold(
  g: FnGen,
  def: Def,
  pair: Pair,
  accPair: Pair,
  shape: Shape,
  ctx: GenCtx,
): boolean {
  if (accWalkParts(def) === undefined) return false;
  if (shape.kind === "exact") {
    if (!shape.elems.every((e) => e.kind === "scalar" || e.kind === "char")) return false;
  } else if (shape.kind === "seq") {
    if (shape.elem === "mixed" || (shape.elem.kind !== "scalar" && shape.elem.kind !== "char")) return false;
  } else return false;
  if (!ctx.o3 && !g.bare && (!pair.kp || !accPair.kp)) {
    // An absent vessel or accumulator answers
    // the void pair without entering (see the
    // recognition comment above).
    const id0 = g.uniq();
    const enterBlk = `awalkenter.${id0}`;
    const absentBlk = `awalkabsent.${id0}`;
    let present = pair.kp ? undefined : pres1(g, pair);
    if (!accPair.kp) {
      const accPres = pres1(g, accPair);
      if (present === undefined) {
        present = accPres;
      } else {
        const both = g.fresh("awboth.");
        g.emit(`${both} = and i1 ${present}, ${accPres}`);
        present = both;
      }
    }
    g.emit(`br i1 ${present as string}, label %${enterBlk}, label %${absentBlk}`);
    g.newBlock(absentBlk);
    retPair(g, { v: "0", p: "0", kp: false });
    g.newBlock(enterBlk);
  }
  const base = intToPtr(g, pair.v);
  const len = heapLen(g, ctx, base);
  const entryBlk = g.curLabel();
  const id = g.uniq();
  const loopBlk = `awalkloop.${id}`;
  const bodyBlk = `awalkbody.${id}`;
  const exitBlk = `awalkexit.${id}`;
  g.emit(`br label %${loopBlk}`);
  g.newBlock(loopBlk);
  const iPhi = g.fresh("awi.");
  const aPhi = g.fresh("awacc.");
  const iNext = g.fresh("awinext.");
  const aNext = g.fresh("awaccnext.");
  g.emit(`${iPhi} = phi i64 [ 0, %${entryBlk} ], [ ${iNext}, %${bodyBlk} ]`);
  g.emit(`${aPhi} = phi i64 [ ${accPair.v}, %${entryBlk} ], [ ${aNext}, %${bodyBlk} ]`);
  const cmp = g.fresh("awcmp.");
  g.emit(`${cmp} = icmp slt i64 ${iPhi}, ${len}`);
  g.emit(`br i1 ${cmp}, label %${bodyBlk}, label %${exitBlk}`);
  g.newBlock(bodyBlk);
  const slot = g.fresh("awslot.");
  g.emit(`${slot} = add i64 ${iPhi}, 1`);
  const elem = heapLoad(g, base, slot);
  g.emit(`${aNext} = add i64 ${aPhi}, ${elem}`);
  g.emit(`${iNext} = add i64 ${iPhi}, 1`);
  g.emit(`br label %${loopBlk}, !llvm.loop !{!{!"llvm.loop.vectorize.enable", i1 true}}`);
  g.newBlock(exitBlk);
  retPair(g, { v: aPhi, p: "1", kp: true });
  return true;
}

/** Construction walk admission (opt-next3
 *  piece): the accumulator-build form
 *    push: [~acc] x?
 *      acc [x]
 *    go: [x ~xs] [~acc]?
 *      xs ' 0: go xs (push acc (x * 2))
 *      push acc (x * 2)
 *  builds a flat record: the accumulator's
 *  elements, then each input element under
 *  the element operation (x + k / x * k, k a
 *  literal). Before this piece the shape was
 *  refused — the binding-law pass at the
 *  default level (the recursive call's push
 *  argument may be void), the shape pass
 *  under -O3 (push's pattern seat over the
 *  unknown accumulator shape) — and the
 *  product/spread cons spellings are outside
 *  the slice outright. The recognition is
 *  exact: push's own body is the flat append
 *  above, the arm and the fall push the same
 *  element operation. Generation allocates
 *  the output record once at its final length
 *  and fills it with two explicit loops (copy
 *  the accumulator, transform the input), so
 *  neither the per-level rest copy nor the
 *  per-level accumulator copy of the general
 *  generation ever happens; the fresh output
 *  cannot alias either source (a free-list
 *  node is dead ground), which the copy-scope
 *  metadata states. An empty input still
 *  pushes once, with the head absent: the
 *  element operation answers its literal (the
 *  surviving side), measured against the
 *  oracle. An absent vessel or accumulator
 *  answers the void pair without entering,
 *  as in the accumulator walk. The result
 *  shape is a scalar sequence by construction,
 *  stated in analyzeShapes, which also states
 *  push's claims in this use. */
function buildWalkParts(
  def: Def,
  byName: ReadonlyMap<string, Def>,
): { head: string; rest: string; acc: string; push: string; op: string; lit: bigint } | undefined {
  if (def.mouths.length !== 2 || def.body.type !== "block") return undefined;
  const mouth = def.mouths[0] as Def["mouths"][number];
  const accMouth = def.mouths[1] as Def["mouths"][number];
  if (mouth.kind !== "pattern" || mouth.elems.length !== 2) return undefined;
  if (accMouth.kind !== "pattern" || accMouth.elems.length !== 1) return undefined;
  const headElem = mouth.elems[0] as PatternElem;
  const restElem = mouth.elems[1] as PatternElem;
  const accElem = accMouth.elems[0] as PatternElem;
  if (headElem.type !== "name" || restElem.type !== "spread" || accElem.type !== "spread") return undefined;
  const acc = accElem.name;
  const elemOf = (t: Tree): { op: string; lit: bigint } | undefined => {
    const u = unbracket(t);
    if (u.type !== "infix" || (u.op !== "+" && u.op !== "*")) return undefined;
    const sides = [unbracket(u.left), unbracket(u.right)];
    const hi = sides.findIndex((x) => x.type === "name" && x.text === headElem.name);
    if (hi < 0) return undefined;
    const lit = literalScalarValue(sides[1 - hi] as Tree);
    return lit === undefined ? undefined : { op: u.op, lit };
  };
  const pushCall = (t: Tree): { push: string; op: string; lit: bigint } | undefined => {
    const u = unbracket(t);
    if (u.type !== "apply") return undefined;
    const inner = unbracket(u.fn);
    if (inner.type !== "apply") return undefined;
    const fn = unbracket(inner.fn);
    if (fn.type !== "name") return undefined;
    const arg0 = unbracket(inner.arg);
    if (arg0.type !== "name" || arg0.text !== acc) return undefined;
    const e = elemOf(u.arg);
    return e === undefined ? undefined : { push: fn.text, op: e.op, lit: e.lit };
  };
  const rows = def.body.rows;
  if (rows.length !== 2) return undefined;
  const row0 = rows[0] as BlockBody["rows"][number];
  const row1 = rows[1] as BlockBody["rows"][number];
  if (row0.type !== "branch" || row1.type !== "row") return undefined;
  const cond = unbracket(row0.cond);
  if (cond.type !== "infix" || cond.op !== "'") return undefined;
  const condL = unbracket(cond.left);
  if (condL.type !== "name" || condL.text !== restElem.name) return undefined;
  if (literalScalarValue(unbracket(cond.right)) !== 0n) return undefined;
  const arm = unbracket(row0.value as Tree);
  if (arm.type !== "apply") return undefined;
  const armInner = unbracket(arm.fn);
  if (armInner.type !== "apply") return undefined;
  const armFn = unbracket(armInner.fn);
  if (armFn.type !== "name" || armFn.text !== def.name) return undefined;
  const armArg0 = unbracket(armInner.arg);
  if (armArg0.type !== "name" || armArg0.text !== restElem.name) return undefined;
  const armPush = pushCall(arm.arg);
  const fallPush = pushCall(row1.tree);
  if (armPush === undefined || fallPush === undefined) return undefined;
  if (armPush.push !== fallPush.push || armPush.op !== fallPush.op || armPush.lit !== fallPush.lit) return undefined;
  // push itself: [~a] x? with body `a [x]`.
  const pushDef = byName.get(armPush.push);
  if (pushDef === undefined || !pushDef.fn || pushDef.mouths.length !== 2) return undefined;
  const pm0 = pushDef.mouths[0] as Def["mouths"][number];
  const pm1 = pushDef.mouths[1] as Def["mouths"][number];
  if (pm0.kind !== "pattern" || pm0.elems.length !== 1 || pm1.kind !== "name") return undefined;
  const pAcc = pm0.elems[0] as PatternElem;
  if (pAcc.type !== "spread") return undefined;
  const pBodyTree =
    pushDef.body.type === "block"
      ? pushDef.body.rows.length === 1 && (pushDef.body.rows[0] as BlockBody["rows"][number]).type === "row"
        ? ((pushDef.body.rows[0] as BlockBody["rows"][number]) as { tree: Tree }).tree
        : undefined
      : pushDef.body;
  if (pBodyTree === undefined) return undefined;
  const pBody = unbracket(pBodyTree);
  if (pBody.type !== "construct" || pBody.items.length !== 2) return undefined;
  const it0 = unbracket(pBody.items[0] as Tree);
  const it1 = pBody.items[1] as Tree;
  if (it0.type !== "name" || it0.text !== pAcc.name) return undefined;
  if (it1.type !== "bracket") return undefined;
  const it1u = unbracket(it1);
  if (it1u.type !== "name" || it1u.text !== pm1.name) return undefined;
  return { head: headElem.name, rest: restElem.name, acc, push: armPush.push, op: armPush.op, lit: armPush.lit };
}

function genBuildWalk(
  g: FnGen,
  def: Def,
  pair: Pair,
  accPair: Pair,
  shape: Shape,
  ctx: GenCtx,
): boolean {
  const parts = buildWalkParts(def, ctx.defs);
  if (parts === undefined) return false;
  if (shape.kind === "exact") {
    if (!shape.elems.every((e) => e.kind === "scalar" || e.kind === "char")) return false;
  } else if (shape.kind === "seq") {
    if (shape.elem === "mixed" || (shape.elem.kind !== "scalar" && shape.elem.kind !== "char")) return false;
  } else return false;
  if (!ctx.o3 && !g.bare && (!pair.kp || !accPair.kp)) {
    const id0 = g.uniq();
    const enterBlk = `bwalkenter.${id0}`;
    const absentBlk = `bwalkabsent.${id0}`;
    let present = pair.kp ? undefined : pres1(g, pair);
    if (!accPair.kp) {
      const accPres = pres1(g, accPair);
      if (present === undefined) {
        present = accPres;
      } else {
        const both = g.fresh("bwboth.");
        g.emit(`${both} = and i1 ${present}, ${accPres}`);
        present = both;
      }
    }
    g.emit(`br i1 ${present as string}, label %${enterBlk}, label %${absentBlk}`);
    g.newBlock(absentBlk);
    retPair(g, { v: "0", p: "0", kp: false });
    g.newBlock(enterBlk);
  }
  const srcBase = intToPtr(g, pair.v);
  const srcLen = heapLen(g, ctx, srcBase);
  const accBase = intToPtr(g, accPair.v);
  const accLen = heapLen(g, ctx, accBase);
  const isEmpty = g.fresh("bwempty.");
  g.emit(`${isEmpty} = icmp eq i64 ${srcLen}, 0`);
  const pushCount = g.fresh("bwcount.");
  g.emit(`${pushCount} = select i1 ${isEmpty}, i64 1, i64 ${srcLen}`);
  const outLen = g.fresh("bwoutlen.");
  g.emit(`${outLen} = add i64 ${accLen}, ${pushCount}`);
  const slots = g.fresh("bwslots.");
  g.emit(`${slots} = add i64 ${outLen}, 1`);
  const base = genAlloc(g, slots);
  heapStore(g, base, "0", outLen);
  const scope = freshCopyScope(ctx);
  const copyLoop = (from: string, count: string, dstOff: string, transform: boolean, tag: string): void => {
    const entryBlk = g.curLabel();
    const id = g.uniq();
    const loopBlk = `bwalk${tag}loop.${id}`;
    const bodyBlk = `bwalk${tag}body.${id}`;
    const exitBlk = `bwalk${tag}exit.${id}`;
    g.emit(`br label %${loopBlk}`);
    g.newBlock(loopBlk);
    const iPhi = g.fresh("bwi.");
    const iNext = g.fresh("bwinext.");
    g.emit(`${iPhi} = phi i64 [ 0, %${entryBlk} ], [ ${iNext}, %${bodyBlk} ]`);
    const cmp = g.fresh("bwcmp.");
    g.emit(`${cmp} = icmp slt i64 ${iPhi}, ${count}`);
    g.emit(`br i1 ${cmp}, label %${bodyBlk}, label %${exitBlk}`);
    g.newBlock(bodyBlk);
    const sidx = g.fresh("bwslot.");
    g.emit(`${sidx} = add i64 ${iPhi}, 1`);
    const elem = heapLoad(g, from, sidx, `, !noalias ${scope}`);
    let val = elem;
    if (transform) {
      val = g.fresh("bwval.");
      g.emit(`${val} = ${parts.op === "+" ? "add" : "mul"} i64 ${elem}, ${parts.lit}`);
    }
    const didx0 = g.fresh("bwdidx.");
    g.emit(`${didx0} = add i64 ${dstOff}, ${iPhi}`);
    const didx = g.fresh("bwdslot.");
    g.emit(`${didx} = add i64 ${didx0}, 1`);
    heapStore(g, base, didx, val, `, !alias.scope ${scope}`);
    g.emit(`${iNext} = add i64 ${iPhi}, 1`);
    g.emit(`br label %${loopBlk}, !llvm.loop !{!{!"llvm.loop.vectorize.enable", i1 true}}`);
    g.newBlock(exitBlk);
  };
  copyLoop(accBase, accLen, "0", false, "copy");
  // The transform loop runs over the input; on
  // an empty input the single pushed element is
  // the literal itself (the absent head's
  // surviving side), stored directly.
  const idE = g.uniq();
  const emptyBlk = `bwalkempty.${idE}`;
  const fillBlk = `bwalkfill.${idE}`;
  const doneBlk = `bwalkdone.${idE}`;
  g.emit(`br i1 ${isEmpty}, label %${emptyBlk}, label %${fillBlk}`);
  g.newBlock(emptyBlk);
  const eidx = g.fresh("bweidx.");
  g.emit(`${eidx} = add i64 ${accLen}, 1`);
  heapStore(g, base, eidx, `${parts.lit}`, `, !alias.scope ${scope}`);
  g.emit(`br label %${doneBlk}`);
  g.newBlock(fillBlk);
  copyLoop(srcBase, srcLen, accLen, true, "fill");
  g.emit(`br label %${doneBlk}`);
  g.newBlock(doneBlk);
  retPair(g, { v: ptrToInt(g, base), p: "1", kp: true });
  return true;
}

/** Product/spread cons construction walk
 *  admission (opt-next4 piece): the one-mouth
 *  forms
 *    go: [x ~xs]?
 *      xs ' 0: (x * 2), (go xs)
 *      [x * 2]
 *    go: [x ~xs]?
 *      xs ' 0: [(x * 2) ~(go xs)]
 *      [x * 2]
 *  (element operation x, x + k, or x * k, k a
 *  literal, the same in arm and fall) answer
 *  the nested cons record the oracle answers:
 *  [2, [4, 6]] over [1 2 3], the scalar 10
 *  over a singleton (the fall collapses), and
 *  the literal over an empty vessel (the absent
 *  head's surviving side; the identity form
 *  answers `!_` there). Before this piece both
 *  spellings were refused outright — a product
 *  and a marked form are outside the slice —
 *  so checkDef admits exactly this shape and
 *  no other product or marked form. The result
 *  nests one level per element past the first,
 *  so no finite shape claim covers every input
 *  length: analyzeShapes seeds the nested
 *  claim only when every external call site
 *  passes an exact scalar record (at least two
 *  elements) — full at one length, the shared
 *  prefix at varying lengths — and otherwise
 *  the result claim stays unknown and its
 *  consumers are refused by name, as before. Generation
 *  builds the nesting from the tail in one
 *  backward loop, allocating each two-element
 *  record once; the rest copy of the general
 *  reading never happens. An absent vessel
 *  answers the void pair without entering, as
 *  in the accumulator walk. */
function consWalkParts(
  def: Def,
): { head: string; rest: string; op: string; lit: bigint } | undefined {
  if (def.mouths.length !== 1 || def.body.type !== "block") return undefined;
  const mouth = def.mouths[0] as Def["mouths"][number];
  if (mouth.kind !== "pattern" || mouth.elems.length !== 2) return undefined;
  const headElem = mouth.elems[0] as PatternElem;
  const restElem = mouth.elems[1] as PatternElem;
  if (headElem.type !== "name" || restElem.type !== "spread") return undefined;
  const elemOf = (t: Tree): { op: string; lit: bigint } | undefined => {
    const u = unbracket(t);
    if (u.type === "name" && u.text === headElem.name) return { op: "id", lit: 0n };
    if (u.type !== "infix" || (u.op !== "+" && u.op !== "*")) return undefined;
    const sides = [unbracket(u.left), unbracket(u.right)];
    const hi = sides.findIndex((x) => x.type === "name" && x.text === headElem.name);
    if (hi < 0) return undefined;
    const lit = literalScalarValue(sides[1 - hi] as Tree);
    return lit === undefined ? undefined : { op: u.op, lit };
  };
  const isSelfCall = (t: Tree): boolean => {
    const u = unbracket(t);
    if (u.type !== "apply") return false;
    const fn = unbracket(u.fn);
    if (fn.type !== "name" || fn.text !== def.name) return false;
    const arg = unbracket(u.arg);
    return arg.type === "name" && arg.text === restElem.name;
  };
  const rows = def.body.rows;
  if (rows.length !== 2) return undefined;
  const row0 = rows[0] as BlockBody["rows"][number];
  const row1 = rows[1] as BlockBody["rows"][number];
  if (row0.type !== "branch" || row1.type !== "row") return undefined;
  const cond = unbracket(row0.cond);
  if (cond.type !== "infix" || cond.op !== "'") return undefined;
  const condL = unbracket(cond.left);
  if (condL.type !== "name" || condL.text !== restElem.name) return undefined;
  if (literalScalarValue(unbracket(cond.right)) !== 0n) return undefined;
  const arm = row0.value as Tree;
  let armElem: { op: string; lit: bigint } | undefined;
  const armU = unbracket(arm);
  if (armU.type === "product") {
    if (armU.items.length !== 2) return undefined;
    armElem = elemOf(armU.items[0] as Tree);
    if (!isSelfCall(armU.items[1] as Tree)) return undefined;
  } else if (arm.type === "bracket" && arm.inner.type === "construct") {
    const items = arm.inner.items;
    if (items.length !== 2) return undefined;
    armElem = elemOf(items[0] as Tree);
    const tail = items[1] as Tree;
    if (tail.type !== "marked" || tail.marks.length !== 1 || tail.marks[0] !== "~") return undefined;
    if (!isSelfCall(tail.core)) return undefined;
  } else return undefined;
  const fallElem = elemOf(row1.tree);
  if (armElem === undefined || fallElem === undefined) return undefined;
  if (armElem.op !== fallElem.op || armElem.lit !== fallElem.lit) return undefined;
  return { head: headElem.name, rest: restElem.name, op: armElem.op, lit: armElem.lit };
}

/** The exact nested shape a cons walk answers
 *  over an exact scalar input of the given
 *  length (at least two): exact[scalar, ...]
 *  nesting one level per element past the
 *  first, the innermost record holding the
 *  last two transformed elements. */
function consResultShape(n: number): Shape {
  let s: Shape = { kind: "exact", elems: [SCALAR, SCALAR] };
  for (let i = 2; i < n; i++) s = { kind: "exact", elems: [SCALAR, s] };
  return s;
}

/** The seeded cons claim over the external
 *  call sites' exact lengths: the full nested
 *  claim at one length, and at varying lengths
 *  the nesting every length shares, ending in
 *  the unknown shape — a head get still reads
 *  its scalar, deeper consumers and printing
 *  are refused by name. */
function consSeedShape(lengths: ReadonlySet<number>): Shape {
  if (lengths.size === 1) return consResultShape([...lengths][0] as number);
  const min = Math.min(...lengths);
  let s: Shape = ANY;
  for (let i = 1; i < min; i++) s = { kind: "exact", elems: [SCALAR, s] };
  return s;
}

function genConsWalk(
  g: FnGen,
  def: Def,
  pair: Pair,
  shape: Shape,
  ctx: GenCtx,
): boolean {
  const parts = consWalkParts(def);
  if (parts === undefined) return false;
  if (shape.kind === "exact") {
    if (!shape.elems.every((e) => e.kind === "scalar")) return false;
  } else if (shape.kind === "seq") {
    if (shape.elem === "mixed" || shape.elem.kind !== "scalar") return false;
  } else return false;
  if (!ctx.o3 && !g.bare && !pair.kp) {
    const id0 = g.uniq();
    const enterBlk = `cwalkenter.${id0}`;
    const absentBlk = `cwalkabsent.${id0}`;
    g.emit(`br i1 ${pres1(g, pair)}, label %${enterBlk}, label %${absentBlk}`);
    g.newBlock(absentBlk);
    retPair(g, { v: "0", p: "0", kp: false });
    g.newBlock(enterBlk);
  }
  const transform = (elem: string): string => {
    if (parts.op === "id") return elem;
    const val = g.fresh("cwval.");
    g.emit(`${val} = ${parts.op === "+" ? "add" : "mul"} i64 ${elem}, ${parts.lit}`);
    return val;
  };
  const base = intToPtr(g, pair.v);
  const len = heapLen(g, ctx, base);
  const id = g.uniq();
  const smallBlk = `cwalksmall.${id}`;
  const emptyBlk = `cwalkempty.${id}`;
  const singleBlk = `cwalksingle.${id}`;
  const bigBlk = `cwalkbig.${id}`;
  const loopBlk = `cwalkloop.${id}`;
  const bodyBlk = `cwalkbody.${id}`;
  const exitBlk = `cwalkexit.${id}`;
  const isBig = g.fresh("cwbig.");
  g.emit(`${isBig} = icmp sgt i64 ${len}, 1`);
  g.emit(`br i1 ${isBig}, label %${bigBlk}, label %${smallBlk}`);
  g.newBlock(smallBlk);
  const isEmpty = g.fresh("cwempty.");
  g.emit(`${isEmpty} = icmp eq i64 ${len}, 0`);
  g.emit(`br i1 ${isEmpty}, label %${emptyBlk}, label %${singleBlk}`);
  g.newBlock(emptyBlk);
  // The absent head's surviving side: the
  // literal itself, or `!_` for the identity.
  if (parts.op === "id") retPair(g, { v: "0", p: "0", kp: false });
  else retPair(g, { v: `${parts.lit}`, p: "1", kp: true });
  g.newBlock(singleBlk);
  retPair(g, { v: transform(heapLoad(g, base, "1")), p: "1", kp: true });
  g.newBlock(bigBlk);
  // The tail element transformed, then one
  // two-element record per element before it,
  // walking backwards: [a0, [a1, [..., aN]]].
  const last = transform(heapLoad(g, base, len));
  const lastIdx = g.fresh("cwlast.");
  g.emit(`${lastIdx} = sub i64 ${len}, 1`);
  const entryBlk = g.curLabel();
  g.emit(`br label %${loopBlk}`);
  g.newBlock(loopBlk);
  const iPhi = g.fresh("cwi.");
  const prevPhi = g.fresh("cwprev.");
  const iNext = g.fresh("cwinext.");
  const recVal = g.fresh("cwrec.");
  g.emit(`${iPhi} = phi i64 [ ${lastIdx}, %${entryBlk} ], [ ${iNext}, %${bodyBlk} ]`);
  g.emit(`${prevPhi} = phi i64 [ ${last}, %${entryBlk} ], [ ${recVal}, %${bodyBlk} ]`);
  const cmp = g.fresh("cwcmp.");
  g.emit(`${cmp} = icmp sgt i64 ${iPhi}, 0`);
  g.emit(`br i1 ${cmp}, label %${bodyBlk}, label %${exitBlk}`);
  g.newBlock(bodyBlk);
  g.emit(`${iNext} = sub i64 ${iPhi}, 1`);
  const slot = g.fresh("cwslot.");
  g.emit(`${slot} = add i64 ${iNext}, 1`);
  const elemVal = transform(heapLoad(g, base, slot));
  const rec = genAlloc(g, "3");
  heapStore(g, rec, "0", "2");
  heapStore(g, rec, "1", elemVal);
  heapStore(g, rec, "2", prevPhi);
  g.emit(`${recVal} = ptrtoint ptr ${rec} to i64`);
  g.emit(`br label %${loopBlk}`);
  g.newBlock(exitBlk);
  retPair(g, { v: prevPhi, p: "1", kp: true });
  return true;
}

function genBody(g: FnGen, body: Tree | BlockBody, selfName: string | undefined, site: string | undefined, ctx: GenCtx): void {
  if (body.type === "block") {
    if (genScanLoop(g, body, selfName, site, ctx)) return;
    genBlock(g, body, selfName, site, ctx);
  } else {
    const val = genExpr(g, body, true, selfName, site, ctx);
    if (val !== null) retPair(g, val);
  }
}

/** Generate a proven countdown's closed form in
 *  place of its loop: acc0 + n * c, where c is the
 *  sum of the increment operands, each generated
 *  once at the entry instead of once per turn.
 *  The arithmetic is the stage's own wrapping
 *  i64, in which the closed form is the loop's
 *  exact value at every count (see the analysis);
 *  the pair is statically present, as the loop's
 *  answer is under the proof's trajectory scope.
 *  A zero increment answers the accumulator as it
 *  stands. The environment already holds the
 *  parameter pairs; the counter is the function's
 *  first mouth, delivered at runtime like any
 *  argument — the closed form is what the
 *  function computes from it, once. */
function genClosedForm(g: FnGen, def: Def, increments: readonly Tree[], ctx: GenCtx): void {
  const counter = g.env.get(def.params[0] as string) as Pair;
  const acc = g.env.get(def.params[1] as string) as Pair;
  if (increments.length === 0) {
    retPair(g, acc);
    return;
  }
  let sum: string | undefined;
  for (const operand of increments) {
    const pair = genExpr(g, operand, false, def.name, def.name, ctx) as Pair;
    if (sum === undefined) {
      sum = pair.v;
    } else {
      const next = g.fresh("inc.");
      g.emit(`${next} = add i64 ${sum}, ${pair.v}`);
      sum = next;
    }
  }
  const prod = g.fresh("cf.");
  g.emit(`${prod} = mul i64 ${counter.v}, ${sum as string}`);
  const val = g.fresh("cf.");
  g.emit(`${val} = add i64 ${acc.v}, ${prod}`);
  retPair(g, { v: val, p: "1", kp: true });
}

/* ------------------------------------------------------------------ */

export function compileProgramLlvm(
  source: string,
  header?: ReadonlyMap<string, HeaderSig>,
  counts?: ReadonlyMap<string, number>,
  target: LlvmTarget = "riscv64",
  optLevel: LlvmOptLevel = "O0",
): LlvmCompileResult {
  const o3 = optLevel === "O3";
  const { rows: readRows } = readProgram(source, header);
  // The loop -> down expansion: an ordinary loop
  // writing is compiled as the down form it
  // expands to (src/expand.ts). The value stage
  // never sees this; it reads the loop as written.
  // Then the row-level call completion (piece 8):
  // the constructions a partial fold left behind
  // become the calls they read as.
  const desugared = desugarStaticFunctions(
    expandLoopRows(readRows, header ? new Set(header.keys()) : undefined),
  );
  const rows = completeRowCalls(desugared.rows);
  const defs: Def[] = [];
  const byName = new Map<string, Def>();
  for (const r of rows) {
    if (r.type !== "define" || byName.has(r.name)) continue;
    const tree = r.tree;
    const refusal = desugared.refusals.get(r.name);
    const def: Def =
      tree.type === "lambda"
        ? {
            name: r.name,
            fn: true,
            params: tree.params,
            mouths: mouthsOf(tree),
            form:
              tree.pattern !== undefined
                ? "pattern"
                : tree.rows !== undefined || tree.seats !== undefined
                  ? "rows"
                  : "plain",
            body: tree.body,
            hidden: desugared.hidden.has(r.name),
            mapAffine: desugared.mapAffine.get(r.name),
            staticFn: desugared.staticNames.has(r.name),
            deps: new Set(),
            reason: undefined,
          }
        : refusal?.arity !== undefined
          ? {
              name: r.name,
              fn: true,
              params: Array.from({ length: refusal.arity }, (_, i) => `__sign_refused_${i}`),
              mouths: Array.from({ length: refusal.arity }, (_, i) => ({
                kind: "name" as const,
                name: `__sign_refused_${i}`,
              })),
              form: "plain",
              body: tree,
              hidden: desugared.hidden.has(r.name),
            mapAffine: desugared.mapAffine.get(r.name),
              deps: new Set(),
              reason: undefined,
            }
          : {
              name: r.name,
              fn: false,
              params: [],
              mouths: [],
              form: "plain",
              body: tree,
              hidden: desugared.hidden.has(r.name),
            mapAffine: desugared.mapAffine.get(r.name),
              deps: new Set(),
              reason: undefined,
            };
    defs.push(def);
    byName.set(r.name, def);
  }

  // Each definition's own reading.
  const trees = new Map<string, Tree>();
  for (const r of rows) {
    if (r.type === "define" && !trees.has(r.name)) trees.set(r.name, r.tree);
  }
  for (const def of defs) {
    def.reason =
      desugared.refusals.get(def.name)?.reason ??
      checkDef(def, trees.get(def.name) as Tree, byName);
  }

  // A value definition whose transitive closure
  // (through any definition) reaches itself would
  // re-enter its own getter before the done flag is
  // set: the value stage's name-cycle, outside the
  // slice.
  const reachesSelf = (start: string): boolean => {
    const seen = new Set<string>();
    const stack = [...(byName.get(start)?.deps ?? [])];
    while (stack.length > 0) {
      const n = stack.pop() as string;
      if (n === start) return true;
      if (seen.has(n)) continue;
      seen.add(n);
      stack.push(...(byName.get(n)?.deps ?? []));
    }
    return false;
  };
  for (const def of defs) {
    if (!def.fn && def.reason === undefined && reachesSelf(def.name)) {
      def.reason = "a cyclic value definition is outside the slice";
    }
  }

  // Anything standing on a skipped definition is
  // skipped with it.
  const pruneStandsOn = (): void => {
    let changed = true;
    while (changed) {
      changed = false;
      for (const def of defs) {
        if (def.reason !== undefined) continue;
        for (const dep of def.deps) {
          if (byName.get(dep)?.reason !== undefined) {
            def.reason = `it stands on ${dep}, which is outside the slice`;
            changed = true;
            break;
          }
        }
      }
    }
  };
  pruneStandsOn();

  // The binding law's pass: a definition that
  // would observe a function value inside the
  // program — passing one into another call's
  // mouth, or answering one from a function
  // definition — is outside the slice; a value
  // definition whose own answer may be one
  // compiles, because that answer is the program's
  // boundary, where the boundary rule answers the
  // void pair for a function value. The value
  // definitions that may hold one are derived
  // first (fnHoldingDefs), so the judgments can
  // read them by name. The judgments use this
  // set's presence facts; the code generation
  // below re-derives the facts over the final
  // compiled set, where they can only be stronger
  // (a skipped call site never runs), so the two
  // cannot disagree about a compiled program.
  // Under the -O3 contract (piece 11) the pass
  // does not run: no mouth inspects `!_`, so no
  // call answers a function value and there is
  // nothing to observe — a definition refused
  // here at the default level compiles with the
  // bare meaning, diverging from the oracle
  // exactly where a void argument would have
  // compressed (outside the contract, pinned
  // loud in the tests).
  if (!o3) {
    const candidates = defs.filter((d) => d.reason === undefined);
    const presence = analyzePresence(candidates, counts ?? new Map(), trees);
    const fnNames = fnHoldingDefs(candidates, presence);
    const resultMayFn = new Set<string>();
    let grewMayFn = true;
    while (grewMayFn) {
      grewMayFn = false;
      for (const def of candidates) {
        if (!def.staticFn || resultMayFn.has(def.name)) continue;
        if (mayFnValue(def.body, scopeOfNames(def, presence), presence, def.name, fnNames, resultMayFn)) {
          resultMayFn.add(def.name);
          grewMayFn = true;
        }
      }
    }
    for (const def of defs) {
      if (
        def.reason === undefined &&
        accWalkParts(def) === undefined &&
        buildWalkParts(def, byName) === undefined &&
        consWalkParts(def) === undefined &&
        defMayFnViolation(def, presence, fnNames, resultMayFn)
      ) {
        def.reason = PARTIAL_REASON;
      }
    }
    pruneStandsOn();
  }

  // The shape pass (piece 5): a definition whose
  // expressions would consume a value in a way its
  // shape does not allow — a sequence or an
  // unknown shape at an operation that reads a
  // scalar, a get on an unknown shape, a splice of
  // an unknown shape, an answer the printer cannot
  // walk — is outside the slice. Judged in the
  // binding-law pass's style: prune what stands on
  // the refused, re-derive the facts over the
  // smaller set (they can only strengthen), and
  // judge again, until the set is stable.
  let compiledDefs = defs.filter((d) => d.reason === undefined);
  let presence = analyzePresence(compiledDefs, counts ?? new Map(), trees);
  let shapes = analyzeShapes(compiledDefs, presence);
  for (;;) {
    const bad = shapeViolations(compiledDefs, shapes);
    if (bad.size === 0) break;
    // A definition standing on one refused in this
    // same round is pruned with the standing-on
    // reason, not judged twice: its judgment was
    // made in a world where that definition still
    // stood. (If a round would mark nothing this
    // way — mutually dependent refusals — every
    // refusal is marked, so the loop progresses.)
    const badNames = new Set(bad.keys());
    let marked = 0;
    for (const def of compiledDefs) {
      const reason = bad.get(def.name);
      if (reason === undefined || def.reason !== undefined) continue;
      if ([...def.deps].some((d) => badNames.has(d))) continue;
      def.reason = reason;
      marked++;
    }
    if (marked === 0) {
      for (const def of compiledDefs) {
        const reason = bad.get(def.name);
        if (reason !== undefined && def.reason === undefined) def.reason = reason;
      }
    }
    pruneStandsOn();
    compiledDefs = defs.filter((d) => d.reason === undefined);
    presence = analyzePresence(compiledDefs, counts ?? new Map(), trees);
    shapes = analyzeShapes(compiledDefs, presence);
  }
  // Countdown erasure (piece 4): the countdowns
  // whose whole effect the proof shows is their
  // closed form are generated as that form, with
  // no loop. Judged over the compiled definitions
  // with the final presence facts — the same set
  // and facts generation reads.
  const closedForms = new Map<string, readonly Tree[]>();
  for (const d of compiledDefs) {
    const increments = closedFormOf(d, compiledDefs, presence);
    if (increments !== undefined) closedForms.set(d.name, increments);
  }
  // Presence erasure (piece 9): the definitions
  // whose mouths and result the settled presence
  // facts prove in full. Judged over the same
  // final facts generation reads; a countdown-
  // erased definition is excluded (its loop is
  // already gone).
  const bare = new Set<string>();
  for (const d of compiledDefs) {
    if (!d.fn || closedForms.has(d.name)) continue;
    const flags = presence.paramKp.get(d.name) ?? d.mouths.map(() => false);
    if (d.mouths.every((_, i) => flags[i] === true) && presence.resultKp.has(d.name)) {
      bare.add(d.name);
    }
  }
  // The -O3 null-boundary warnings, judged over
  // the same final set and facts: one per
  // boundary where the presence proof does not
  // close and the -O3 assumption is placed.
  // Generation reads nothing from this list.
  const warnings: LlvmWarning[] = [];
  if (o3) {
    for (const d of compiledDefs) {
      if (d.hidden) continue;
      if (d.fn) {
        const flags = presence.paramKp.get(d.name) ?? d.mouths.map(() => false);
        d.mouths.forEach((m, i) => {
          if (flags[i] === true) return;
          const seat = m.kind === "name" ? `mouth ${i} (${m.name})` : `mouth ${i} (pattern)`;
          warnings.push({
            code: "o3-null-boundary",
            def: d.name,
            seat: "mouth",
            mouth: i,
            message: `${d.name}: o3-null-boundary ${seat} may arrive !_ and is bound as present under -O3 (presence not proven)`,
          });
        });
        if (!presence.resultKp.has(d.name)) {
          warnings.push({
            code: "o3-null-boundary",
            def: d.name,
            seat: "result",
            message: `${d.name}: o3-null-boundary result may answer !_ and is claimed present under -O3 (presence not proven)`,
          });
        }
      } else if (!presence.valueKp.has(d.name)) {
        warnings.push({
          code: "o3-null-boundary",
          def: d.name,
          seat: "value",
          message: `${d.name}: o3-null-boundary value may answer !_ and its carried value is printed under -O3 (presence not proven)`,
        });
      }
    }
  }
  // Range claims (piece 16), judged over the same
  // final set and facts generation reads.
  const ranges = analyzeRanges(compiledDefs, presence);
  // Heap-list claims (core0.2), judged over the
  // same final set and facts generation reads.
  // Static literal records: a value definition
  // whose body is a bracketed construction of
  // literal scalars/chars, exact-shaped. The
  // record never changes and is the same object
  // at every reference (the memo discipline), so
  // a static constant with done preset is the
  // same value the getter would build — minus
  // the heap node, which no consumer can observe
  // (records are immutable; release walks only
  // allocated nodes, and this one is never
  // linked). Nested constructions stay on the
  // getter path.
  const staticRecords = new Map<string, readonly bigint[]>();
  for (const d of compiledDefs) {
    if (d.fn || d.body.type === "block") continue;
    const shape = shapes.valueShapes.get(d.name);
    if (shape?.kind !== "exact") continue;
    const body = d.body;
    if (body.type !== "bracket" || body.inner.type !== "construct") continue;
    const vals: bigint[] = [];
    let ok = body.inner.items.length === shape.elems.length;
    if (ok) {
      for (const item of body.inner.items) {
        const v = literalScalarValue(item);
        if (v === undefined) { ok = false; break; }
        vals.push(v);
      }
    }
    if (ok) staticRecords.set(d.name, vals);
  }
  const mayAlloc = analyzeMayAlloc(compiledDefs, shapes);
  const heapReleaseInfo = analyzeHeapRelease(
    compiledDefs,
    shapes,
    analyzeMayAllocRecurring(compiledDefs, shapes),
  );
  const heapRelease = heapReleaseInfo.eligible;
  const ctx: GenCtx = {
    fnArity: new Map(compiledDefs.filter((d) => d.fn).map((d) => [d.name, d.mouths.length])),
    presence,
    shapes,
    closedForms,
    bare,
    o3,
    meta: { copyScopes: 0, lengthRange: false },
    ranges,
    defs: new Map(compiledDefs.map((d) => [d.name, d])),
    heapRelease,
    heapReleaseGate: heapReleaseInfo.gate,
    heapUsed: mayAlloc.size > 0,
    staticRecords,
    target,
    floatUsed:
      [...shapes.valueShapes.values()].some(shapeHasFloat) ||
      [...shapes.resultShapes.values()].some(shapeHasFloat) ||
      [...shapes.paramShapes.values()].some((arr) => arr.some(shapeHasFloat)),
  };
  const out: string[] = [];
  out.push(`; Sign LLVM stage — generated module`);
  // The module's only target-specific lines: the
  // header. Everything below them — the pair
  // convention, the memo getters, the functions,
  // the entry — is target-free IR.
  if (target === "x86-64") {
    out.push(`target datalayout = "e-m:e-p270:32:32-p271:32:32-p272:64:64-i64:64-i128:128-f80:128-n8:16:32:64-S128"`);
    out.push(`target triple = "x86_64-pc-linux-gnu"`);
  } else if (target === "aarch64") {
    out.push(`target datalayout = "e-m:e-i8:8:32-i16:16:32-i64:64-i128:128-n32:64-S128"`);
    out.push(`target triple = "aarch64-unknown-linux-gnu"`);
  } else {
    out.push(`target datalayout = "e-m:e-p:64:64-i64:64-i128:128-n64-S128"`);
    out.push(`target triple = "riscv64-unknown-elf"`);
  }
  // Under the sharpened -O3 contract (piece 13)
  // no definition carries the pair, so the type is
  // not declared at all: an -O3 module contains no
  // %pair anywhere.
  if (!o3) out.push(`%pair = type { i64, i32 }`);
  out.push(`declare void @sign_print_result(i64, i32)`);
  out.push(`declare void @sign_print_seq(i64, i32, ptr)`);
  out.push(`declare void @sign_print_char(i64, i32)`);
  if (ctx.floatUsed) {
    out.push(`declare void @sign_print_float(i64, i32)`);
    if (target !== "x86-64") out.push(`declare double @llvm.fma.f64(double, double, double)`);
    // The zero box a void float pair's load stands on.
    out.push(`@sign_float_zero = internal global [3 x i64] zeroinitializer, align 8`);
  }
  // The heap (piece 5): a 256 MiB area the module
  // declares and each target's runtime provides —
  // the riscv64 linker script reserves it outside
  // .bss (so no boot pays the startup's hand-
  // zeroing for it; a record's slots are read only
  // after the construction that wrote them), the
  // Linux runtimes define it as a .bss array (the
  // kernel zeroes it) — and the bump pointer over
  // it, an IR global. Both lines are target-free,
  // like the rest of the body.
  out.push(`@sign_heap_area = external global [268435456 x i8], align 16`);
  out.push(`@sign_heap_ptr = internal global ptr @sign_heap_area`);
  // The heap list's tail node and the link sink
  // for the first allocation (core0.2) — only
  // where the program allocates at all, so a
  // scalar module's IR is unchanged.
  if (ctx.heapUsed) {
    out.push(`@sign_heap_tail = internal global ptr null`);
    out.push(`@sign_heap_scratch = internal global [3 x ptr] zeroinitializer, align 8`);
    out.push(`@sign_heap_free = internal global [64 x ptr] zeroinitializer, align 8`);
  }
  out.push(``);

  const allValueDefs = compiledDefs.filter((d) => !d.fn);
  const valueDefs = allValueDefs.filter((d) => !d.hidden);
  const fnDefs = compiledDefs.filter((d) => d.fn);

  // The shape descriptors the sequence printer
  // walks, one global per distinct descriptor.
  const descGlobals = new Map<string, string>();
  for (const d of valueDefs) {
    const shape = shapes.valueShapes.get(d.name) as Shape;
    if (shape.kind !== "seq" && shape.kind !== "exact" && shape.kind !== "string" && shape.kind !== "text") continue;
    const desc = descriptorOf(shape);
    if (descGlobals.has(desc)) continue;
    const global = sym(`.shp.${descGlobals.size}`);
    descGlobals.set(desc, global);
    out.push(`${global} = private unnamed_addr constant [${desc.length + 1} x i8] c"${desc}\\00"`);
  }
  if (descGlobals.size > 0) out.push(``);

  // Static literal records (array-scan piece):
  // the constant record itself, length slot first
  // as every record carries.
  for (const [name, vals] of staticRecords) {
    const cells = [BigInt(vals.length), ...vals].map((v) => `i64 ${v}`).join(", ");
    out.push(`${sym(`memo.${name}.record`)} = private unnamed_addr constant [${vals.length + 1} x i64] [${cells}], align 8`);
  }
  if (staticRecords.size > 0) out.push(``);

  // Memo cells for value definitions. Under -O3
  // there is no presence to memoize: val and done
  // only. A static record's cells start settled:
  // val is the constant's address, done is 1.
  for (const d of allValueDefs) {
    if (staticRecords.has(d.name)) {
      const rec = sym(`memo.${d.name}.record`);
      out.push(`${memoSym(d.name, "val")} = internal global i64 ptrtoint (ptr ${rec} to i64)`);
      if (!o3) out.push(`${memoSym(d.name, "pres")} = internal global i32 1`);
      out.push(`${memoSym(d.name, "done")} = internal global i32 1`);
      continue;
    }
    out.push(`${memoSym(d.name, "val")} = internal global i64 0`);
    if (!o3) out.push(`${memoSym(d.name, "pres")} = internal global i32 0`);
    out.push(`${memoSym(d.name, "done")} = internal global i32 0`);
  }
  if (allValueDefs.length > 0) out.push(``);

  // Every fn./fnb./get. definition below is
  // `internal`: those names are module-local (the
  // module's only outward faces are @main, which
  // the runtime startup calls, and the sign_*
  // declares), so internal linkage hands the
  // backend the reachability closure — dead twins
  // and getters can be dropped and the rest
  // inlined instead of being kept for a caller
  // that cannot exist.
  //
  // Memoized getters: the done-test every reference pays.
  // Under the sharpened -O3 contract (piece 13) a
  // getter is bare like every definition: it stores
  // and answers the carried value alone, claimed
  // present — a void value definition's carried
  // value is what the surface prints.
  for (const d of allValueDefs) {
    const g = new FnGen();
    if (o3) g.bare = true;
    if (staticRecords.has(d.name)) {
      // Settled from the start: the getter is the
      // invariant load alone, no construction and
      // no store to contradict it.
      const hv = g.fresh("hv.");
      g.emit(`${hv} = load i64, ptr ${memoSym(d.name, "val")}, !invariant.load !{}`);
      if (o3) {
        retPair(g, { v: hv, p: "1", kp: true });
      } else {
        const hp = g.fresh("hp.");
        g.emit(`${hp} = load i32, ptr ${memoSym(d.name, "pres")}, !invariant.load !{}`);
        retPair(g, { v: hv, p: hp, kp: false });
      }
      out.push(g.render(o3 ? `internal i64 ${getSym(d.name)}() align 16` : `internal %pair ${getSym(d.name)}()`));
      out.push(``);
      continue;
    }
    const done = g.fresh("done.");
    g.emit(`${done} = load i32, ptr ${memoSym(d.name, "done")}`);
    const isDone = g.fresh("isdone.");
    g.emit(`${isDone} = icmp ne i32 ${done}, 0`);
    g.emit(`br i1 ${isDone}, label %have, label %calc`);
    g.newBlock("have");
    const hv = g.fresh("hv.");
    g.emit(`${hv} = load i64, ptr ${memoSym(d.name, "val")}`);
    if (o3) {
      retPair(g, { v: hv, p: "1", kp: true });
    } else {
      const hp = g.fresh("hp.");
      g.emit(`${hp} = load i32, ptr ${memoSym(d.name, "pres")}`);
      retPair(g, { v: hv, p: hp, kp: false });
    }
    g.newBlock("calc");
    // Every return out of the body stores the pair
    // into the memo cells and sets the done flag
    // first — the store-on-the-way-out hook.
    g.retHook = (pair: Pair): void => {
      // A memoized record escapes every call
      // boundary: pin its heap-list node so
      // release walks stop at it (core0.2).
      const shape = ctx.shapes.valueShapes.get(d.name) as Shape;
      if (
        shape.kind === "seq" ||
        shape.kind === "exact" ||
        shape.kind === "string" ||
        shape.kind === "text" ||
        shape.kind === "textish" ||
        shape.kind === "float"
      ) {
        genHeapPin(g, pair);
      }
      g.emit(`store i64 ${pair.v}, ptr ${memoSym(d.name, "val")}`);
      if (!o3) g.emit(`store i32 ${pair.p}, ptr ${memoSym(d.name, "pres")}`);
      g.emit(`store i32 1, ptr ${memoSym(d.name, "done")}`);
      emitRetPair(g, pair);
    };
    genBody(g, d.body, undefined, d.name, ctx);
    out.push(g.render(o3 ? `internal i64 ${getSym(d.name)}() align 16` : `internal %pair ${getSym(d.name)}()`));
    out.push(``);
  }

  // Function definitions.
  for (const d of fnDefs) {
    const paramShapes = ctx.shapes.paramShapes.get(d.name) ?? d.mouths.map(() => ANY);
    if (o3) {
      // The sharpened -O3 contract (piece 13): an
      // internal definition is bare unconditionally
      // — piece 9's twin shape as the only shape,
      // with no eligibility gate and no wrapper. The
      // mouths bind as claimed-present pairs (a
      // pattern mouth's prologue projects directly,
      // every element claimed present), the body
      // generates under the assumption throughout,
      // and every exit is `ret i64` of the carried
      // value.
      const g = new FnGen();
      g.bare = true;
      g.allowTailPartial = d.staticFn === true;
      const params = d.mouths.map((_, i) => `i64 %a${i}`).join(", ");
      if (
        ctx.closedForms.get(d.name) === undefined &&
        (genMapWalk(g, d, { v: "%a0", p: "1", kp: true }, paramShapes[0] as Shape, ctx) ||
          genNestedSum(g, d, { v: "%a0", p: "1", kp: true }, paramShapes[0] as Shape, ctx) ||
          genWalkFold(g, d, { v: "%a0", p: "1", kp: true }, paramShapes[0] as Shape, ctx) ||
          genAccWalkFold(
            g,
            d,
            { v: "%a0", p: "1", kp: true },
            { v: "%a1", p: "1", kp: true },
            paramShapes[0] as Shape,
            ctx,
          ) ||
          genBuildWalk(
            g,
            d,
            { v: "%a0", p: "1", kp: true },
            { v: "%a1", p: "1", kp: true },
            paramShapes[0] as Shape,
            ctx,
          ) ||
          genConsWalk(g, d, { v: "%a0", p: "1", kp: true }, paramShapes[0] as Shape, ctx))
      ) {
        // walk-fold loop generated in place
      } else {
        d.mouths.forEach((m, i) => {
          const pair: Pair = { v: `%a${i}`, p: "1", kp: true };
          if (m.kind === "name") {
            g.env.set(m.name, pair);
            g.shapeEnv.set(m.name, paramShapes[i] as Shape);
          } else {
            genPatternPrologue(g, m.elems, pair, paramShapes[i] as Shape, ctx);
          }
        });
        const increments = ctx.closedForms.get(d.name);
        if (increments !== undefined) {
          genClosedForm(g, d, increments, ctx);
        } else {
          genBody(g, d.body, d.name, d.name, ctx);
        }
      }
      // Definitions align to 16 under -O3 (the
      // x86-64 default function alignment, stated
      // explicitly): loop placement is a front-end
      // alignment lottery — identical loop code
      // measured 2x slower at a 16-byte-shifted
      // offset (probes/o3-sharp), and align 32
      // later put the B workload's inlined loop at
      // a slow offset again (4.73 vs 4.23 ns/turn,
      // probes/b-o3). Across W1/W2/W3/A/B/D align
      // 16 matched or beat align 32 everywhere;
      // harmless padding on riscv64.
      out.push(g.render(`internal i64 ${fnSym(d.name)}(${params}) align 16`));
      out.push(``);
      continue;
    }
    if (ctx.bare.has(d.name)) {
      // A fully-proven definition (piece 9): the
      // body is generated once, in the bare twin —
      // bare values in, a bare value out, the
      // mouths bound as the kp pairs the pair body
      // would bind. The pair function is the
      // wrapper: it tests the incoming flags once;
      // all present, it calls the twin and
      // re-forms the pair with the constant flag;
      // any absent, it answers the void pair
      // without entering — the behavior at the
      // one surface the pair still touches
      // (compiled call sites never take that path:
      // they branch on the binding law first).
      const t = new FnGen();
      t.bare = true;
      t.allowTailPartial = d.staticFn === true;
      const bareParams = d.mouths.map((_, i) => `i64 %b${i}`).join(", ");
      if (
        !genMapWalk(t, d, { v: "%b0", p: "1", kp: true }, paramShapes[0] as Shape, ctx) &&
        !genNestedSum(t, d, { v: "%b0", p: "1", kp: true }, paramShapes[0] as Shape, ctx) &&
        !genWalkFold(t, d, { v: "%b0", p: "1", kp: true }, paramShapes[0] as Shape, ctx) &&
        !genAccWalkFold(
          t,
          d,
          { v: "%b0", p: "1", kp: true },
          { v: "%b1", p: "1", kp: true },
          paramShapes[0] as Shape,
          ctx,
        ) &&
        !genBuildWalk(
          t,
          d,
          { v: "%b0", p: "1", kp: true },
          { v: "%b1", p: "1", kp: true },
          paramShapes[0] as Shape,
          ctx,
        ) &&
        !genConsWalk(t, d, { v: "%b0", p: "1", kp: true }, paramShapes[0] as Shape, ctx)
      ) {
        d.mouths.forEach((m, i) => {
          const pair: Pair = { v: `%b${i}`, p: "1", kp: true };
          if (m.kind === "name") {
            t.env.set(m.name, pair);
            t.shapeEnv.set(m.name, paramShapes[i] as Shape);
          } else {
            genPatternPrologue(t, m.elems, pair, paramShapes[i] as Shape, ctx);
          }
        });
        genBody(t, d.body, d.name, d.name, ctx);
      }
      out.push(t.render(`internal i64 ${fnbSym(d.name)}(${bareParams})`));
      out.push(``);
      const g = new FnGen();
      const params = d.mouths.map((_, i) => `i64 %a${i}.v, i32 %a${i}.p`).join(", ");
      if (d.mouths.length === 0) {
        const res = g.fresh("call.");
        g.emit(`${res} = call i64 ${fnbSym(d.name)}()`);
        retPair(g, { v: res, p: "1", kp: true });
      } else {
        let allp: string | undefined;
        d.mouths.forEach((_, i) => {
          const one = pres1(g, { v: `%a${i}.v`, p: `%a${i}.p`, kp: false });
          if (allp === undefined) {
            allp = one;
          } else {
            const next = g.fresh("allp.");
            g.emit(`${next} = and i1 ${allp}, ${one}`);
            allp = next;
          }
        });
        const id = g.uniq();
        const enterBlk = `enter.${id}`;
        const absentBlk = `absent.${id}`;
        g.emit(`br i1 ${allp as string}, label %${enterBlk}, label %${absentBlk}`);
        g.newBlock(enterBlk);
        const res = g.fresh("call.");
        const bareArgs = d.mouths.map((_, i) => `i64 %a${i}.v`).join(", ");
        g.emit(`${res} = call i64 ${fnbSym(d.name)}(${bareArgs})`);
        retPair(g, { v: res, p: "1", kp: true });
        g.newBlock(absentBlk);
        retPair(g, { v: "0", p: "0", kp: false });
      }
      out.push(g.render(`internal %pair ${fnSym(d.name)}(${params})`));
      out.push(``);
      continue;
    }
    const g = new FnGen();
    g.allowTailPartial = d.staticFn === true;
    const kpFlags = ctx.presence.paramKp.get(d.name) ?? d.mouths.map(() => false);
    // The signature is per mouth (piece 7): one
    // flattened pair per argument, whether the
    // mouth binds it whole or takes it apart.
    const params = d.mouths.map((_, i) => `i64 %a${i}.v, i32 %a${i}.p`).join(", ");
    const walkPair: Pair =
      kpFlags[0] === true
        ? { v: "%a0.v", p: "1", kp: true }
        : { v: "%a0.v", p: "%a0.p", kp: false };
    const accPair: Pair =
      kpFlags[1] === true
        ? { v: "%a1.v", p: "1", kp: true }
        : { v: "%a1.v", p: "%a1.p", kp: false };
    if (
      ctx.closedForms.get(d.name) === undefined &&
      (genMapWalk(g, d, walkPair, paramShapes[0] as Shape, ctx) ||
        genNestedSum(g, d, walkPair, paramShapes[0] as Shape, ctx) ||
        genWalkFold(g, d, walkPair, paramShapes[0] as Shape, ctx) ||
        genAccWalkFold(g, d, walkPair, accPair, paramShapes[0] as Shape, ctx) ||
        genBuildWalk(g, d, walkPair, accPair, paramShapes[0] as Shape, ctx) ||
        genConsWalk(g, d, walkPair, paramShapes[0] as Shape, ctx))
    ) {
      // walk-fold loop generated in place
    } else {
      d.mouths.forEach((m, i) => {
        // A kp mouth: every call site passes a
        // present value, so the pair's flag is the
        // constant 1 (the declared i32 parameter
        // remains in the signature, unused).
        const pair: Pair =
          kpFlags[i] === true
            ? { v: `%a${i}.v`, p: "1", kp: true }
            : { v: `%a${i}.v`, p: `%a${i}.p`, kp: false };
        if (m.kind === "name") {
          g.env.set(m.name, pair);
          g.shapeEnv.set(m.name, paramShapes[i] as Shape);
        } else {
          genPatternPrologue(g, m.elems, pair, paramShapes[i] as Shape, ctx);
        }
      });
      const increments = ctx.closedForms.get(d.name);
      if (increments !== undefined) {
        genClosedForm(g, d, increments, ctx);
      } else {
        genBody(g, d.body, d.name, d.name, ctx);
      }
    }
    out.push(g.render(`internal %pair ${fnSym(d.name)}(${params})`));
    out.push(``);
  }

  // Entry: evaluate the compiled value definitions
  // in source order and print each answer — the
  // value, or `!_` when void — as the stage's entry
  // does.
  {
    const g = new FnGen();
    for (const d of valueDefs) {
      const res = g.fresh("r.");
      let pair: Pair;
      if (o3) {
        // The sharpened -O3 contract (piece 13):
        // the entry prints the carried value with
        // the constant present flag — a void program
        // result prints its carried value, not `!_`,
        // pinned loud in the tests.
        g.emit(`${res} = call i64 ${getSym(d.name)}()`);
        pair = { v: res, p: "1", kp: true };
      } else {
        g.emit(`${res} = call %pair ${getSym(d.name)}()`);
        pair = splitPair(g, res);
      }
      // A sequence-valued definition prints through
      // the runtime's sequence walker, under the
      // descriptor its shape derived; a char through
      // the char printer; a scalar one through the
      // plain printer, as before. A string or text
      // definition walks as a record too, under its
      // own descriptor letter.
      const shape = ctx.shapes.valueShapes.get(d.name) as Shape;
      if (shape.kind === "seq" || shape.kind === "exact" || shape.kind === "string" || shape.kind === "text") {
        const dg = descGlobals.get(descriptorOf(shape)) as string;
        g.emit(`call void @sign_print_seq(i64 ${pair.v}, i32 ${pair.p}, ptr ${dg})`);
      } else if (shape.kind === "char") {
        g.emit(`call void @sign_print_char(i64 ${pair.v}, i32 ${pair.p})`);
      } else if (shape.kind === "float") {
        g.emit(`call void @sign_print_float(i64 ${pair.v}, i32 ${pair.p})`);
      } else {
        g.emit(`call void @sign_print_result(i64 ${pair.v}, i32 ${pair.p})`);
      }
    }
    g.emit(`ret void`);
    out.push(g.render(`void @main()`));
  }

  // Aliasing metadata definitions (piece 14),
  // emitted only for what generation used: !0 the
  // copy scopes' domain, !1 the length loads'
  // !range [0, 2^63), and per copy site k the
  // scope node !(2+2k) with its access list
  // !(3+2k). A scalar program's module carries
  // none of it.
  if (ctx.meta.copyScopes > 0 || ctx.meta.lengthRange) {
    out.push(``);
    if (ctx.meta.copyScopes > 0) out.push(`!0 = !{!"sign.copy.domain"}`);
    if (ctx.meta.lengthRange) out.push(`!1 = !{i64 0, i64 -9223372036854775808}`);
    for (let k = 0; k < ctx.meta.copyScopes; k++) {
      out.push(`!${2 + 2 * k} = !{!${2 + 2 * k}, !0, !"sign.copy.dst.${k}"}`);
      out.push(`!${3 + 2 * k} = !{!${2 + 2 * k}}`);
    }
  }

  return {
    ir: out.join("\n") + "\n",
    compiled: compiledDefs.filter((d) => !d.hidden).map((d) => d.name),
    values: valueDefs.map((d) => d.name),
    arities: Object.fromEntries(fnDefs.map((d) => [d.name, d.mouths.length])),
    skipped: defs
      .filter((d) => d.reason !== undefined && !d.hidden)
      .map((d) => ({ name: d.name, reason: d.reason as string })),
    warnings,
  };
}
