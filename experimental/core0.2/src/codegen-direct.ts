// Direct code generation from SNIR, leaving LLVM (2026-12-24).
//
// Shinichi: "code generation next. Leaving LLVM, maybe."
// Boundary before this slice: tree -> SNIR (Forth word stream)
// -> pin-closed seats only drop to typed LLVM, open seats ride
// as Cell. This module asks whether the word stream can go
// straight to machine code, with pins deciding per word whether
// the seat is typed (unboxed payload arithmetic) or carried as
// a tagged Cell (dispatch, survival law).
//
// Target choice: x86-64 first. It is the host here, so value
// agreement and speed are measured on real execution, with no
// qemu and no cross linker in the denominator. AArch64 is
// countersign's target and WASM is already an output target;
// both can follow once the word->machine shape is measured.
// The assembler/linker are GNU as/ld (not LLVM); emitting ELF
// bytes directly is a later slice, named as such.
//
// Cell layout (both targets, so the comparison is honest):
// 16 bytes, payload i64 + tag i64. Tag 0 = void (!_),
// 1 = Int, 2 = list, 3 = Float (payload = f64 bits),
// 4 = Str (object = [len, char cells...], a List of chars),
// 5 = Char (payload = code point), 6 = Struct (object =
// [len, pair cells...], each pair a list object
// [2, field-id cell, value cell]), 7 = Range (object = raw
// qwords [6, start, op, param, end, hasEnd, elem]).
// List/Str/Struct objects are [len, cell...]. The value
// stack is its own region pointed to by %rbx; the hardware
// stack carries only return addresses, as in the SNIR
// return-stack reading.
//
// The surviving-side law is the evaluator's (V5): a !_
// operand binds nothing for +, -, *, / alike. Comparison
// kernels answer !_ where the sides have no common order.

import {
  SNIR_WORDS,
  type FnInfo, type ForthProgram, type Seat, type Word,
} from "./snir.js";
// Definition labels carry the name length first, so the
// encoding is injective: f's block 12 (def_1_f_12) can
// never be f_12's entry (def_4_f_12). Without it the two
// were one label and f 9 answered 1010 for 11 -- a silent
// wrong answer found by Shinichi (2026-12-25).
const defLabel = (name: string): string =>
  `def_${name.length}_${name}`;

// A CLOSURE / CHECKFN word names its definition; the code
// id is that definition's fn_table row. A name with no
// row -- removed past its reference, or never defined --
// is a named refusal at emission, on every target.
// Baking a placeholder id (-1) would dispatch into
// whatever row the number happened to hit: a silent
// wrong answer, the exact shape snir-dead-def-elim must
// never be able to produce by over-removing.
const codeIdOf = (
  codeIds: Map<string, number>, name: string, op: string,
): number => {
  const id = codeIds.get(name);
  if (id === undefined) {
    throw new Error(
      `${op} names definition ${name}, which has no ` +
      `fn_table row (dead-def-code-id-unknown): named ` +
      `refusal, no placeholder code id baked`);
  }
  return id;
};


// Local seat extension: list-of-lists, known-void, and
// witness seats (a proven kind joined with known void).
// Codegen needs to tell "known void, dispatch but proven"
// from "open Cell". `Fn:<name>` is the codegen-internal
// identity seat (snir-typed-foldop-int seat wiring,
// 2026-12-27): a CLOSURE pushes the identity of the
// definition it closes over, so an APPLY site can name
// which synthetic definition (kind fold/map) it feeds and
// the argument seat can travel into that definition's
// entry by join. It never appears in pin vocabulary; a
// join with a different identity, a plain Fn, or void
// widens it to Fn/MaybeFn, and that widening is an escape
// for a synthetic definition (its entry seat then rides
// as Cell, named synthetic-seat-escape). "Bottom" is the
// entry-inference fixed point's internal start seat
// (snir-entry-seat-inference, 区切り4e): no candidate has
// reached the seat yet, so it joins away against any
// real seat and a word consuming it answers Bottom
// until a candidate lands. It never stands in pin
// vocabulary, an open record, or a settled entry/out
// seat -- a seat still Bottom at the fixed point rides
// as Cell under entry-inference-no-site.
//
// Length seats (snir-rowfinish-length-seat, 区切り4c):
// a vessel seat may carry the length the ROWSTEP chain
// counted -- `[Int ~Int]@=64` exact, `[Int ~Int]@>=2` a
// lower bound, and the Maybe forms of both. A join
// with the plain vessel seat drops the annotation, so
// a length seat stands under its plain seat and a CALL
// row carrying one is covered by a plain vessel pin.
// Since 区切り4d (snir-pin-length-seat) the pin
// vocabulary carries the lower-bound form too: the
// observed pin asserts the proposition literal's
// counted length as `@>=n` (joined at the smaller
// bound across propositions, never exact), so the
// length present travels with the pin assert into the
// entry/out seat -- the pattern projection and the
// fold downstream drop the present check the plain
// vessel pin carried, and a candidate standing shorter
// widens the entry past the pin by name
// (pin-entry-widened), read at its own length.
// ROWFINISH reads the length to settle its collapse
// (0 -> !_, 1 -> the element, 2+ -> the vessel; the
// keep flag keeps the vessel at 1), BOUNDARY answers
// the surface length Int alone (its internal descriptor
// [length, forward, backward, present] rides this seat
// annotation, never a surface vessel), and HEAD/PGET/TAIL/
// REST/FOLDOP drop the present check exactly where
// the lower bound carries it.
export type VesselBase = "[Int ~Int]" | "[Float ~Float]" |
  "[Char ~Char]" | "[[Int]]" | "Str";
export type LengthSeat = `${VesselBase}@=${number}` |
  `${VesselBase}@>=${number}` |
  `Maybe<${VesselBase}@=${number}>` |
  `Maybe<${VesselBase}@>=${number}>`;
export type SeatX = Seat | "[[Int]]" | "Void" | "Bottom" |
  LengthSeat |
  // Char sequence claim (list-string-entry, opt-six
  // #6): a Str and a written-out char vessel are one
  // char sequence to every traversing word -- head,
  // tail, rest, slice, positional get, empty,
  // boundary and == read both kinds alike (== holds
  // a string against a char sequence, deepEqual's
  // one kind exception) -- so their join stands as
  // `CharSeq` with its length bound, instead of
  // widening a traversing entry to Cell where the
  // head re-searches as an open cell. What the kind
  // still decides declines by name: EMIT prints a
  // Str and not a vessel, order reads Str beside
  // Str only, a whole-receive rest collapses a
  // one-char vessel and not a one-char string, and
  // MAT materialises a Str to chars where a vessel
  // stands itself.
  "CharSeq" | `CharSeq@=${number}` |
  `CharSeq@>=${number}` | `Maybe<CharSeq>` |
  `Maybe<CharSeq@=${number}>` |
  `Maybe<CharSeq@>=${number}>` |
  "MaybeInt" | "MaybeFloat" | "MaybeChar" | "MaybeStr" |
  "MaybeStruct" | "MaybeRange" |
  // Maybe vessel seats carry their element seat
  // (snir-maybe-int-arith): one shared MaybeList seat
  // joined [Float ~Float] / [Char ~Char] / [[Int]]
  // absence into an [Int ~Int] reading, so HEAD of a
  // maybe Float vessel answered MaybeInt -- harmless
  // while every MaybeInt consumer rode arith_cell's
  // tag dispatch, a silent wrong value once MaybeInt
  // arithmetic trusts the payload. The split keeps
  // each maybe vessel's element seat exact.
  "Maybe<[Int ~Int]>" | "Maybe<[Float ~Float]>" |
  "Maybe<[Char ~Char]>" | "Maybe<[[Int]]>" |
  "MaybeFn" | "MaybeAddr" | "MaybePlace" | `Fn:${string}` |
  // Name seat claim (name-as-seat-claim) and struct
  // key claim (struct-key-param): a structure claims
  // its keys in the seat itself -- tag fields (named
  // after a definition, the function name standing as
  // the tag key) and ordinary keys alike -- so the
  // keys ride through a parameter mouth as the entry
  // seat claim instead of falling to a plain Struct
  // seat whose projection re-searches by field id and
  // answers Cell. `Struct{x:Int;y:Int}` (semicolons)
  // is the ordered claim: the claim order is the
  // runtime pair order and every pair stands accounted
  // -- a present seat, a Void absent seat (a written
  // !_ field keeps its seat, struct-field-void-seat),
  // or a Cell placeholder for a present field whose
  // seat no claim states -- so a projection reads its
  // pair slot directly, no search. `Struct{x:Int,y:Int}`
  // (commas) is the unordered claim: name to seat, the
  // projection searches but answers the claimed seat;
  // a trailing `*` is the open row (an unaccounted
  // pair may stand), no `*` the exact row (an absent
  // name is proven absent). A claim is complete over
  // tag fields or it does not stand: a tag field whose
  // value seat is Maybe/Cell/Fn declines the whole
  // claim by name, so a claimed seat's absent tag
  // field is proven absent, never merely unclaimed.
  // Joining two shapes widens a field only one exact
  // side carries to its Maybe seat -- the union
  // reading, name-tag-exhaustiveness named at the
  // join for tag names, struct-key-param-shape-join
  // for ordinary keys -- and a field only one open
  // side carries to Cell, since the open side may
  // carry that key at any seat. Ordered claims join
  // ordered only at one name sequence; any other
  // join stands unordered and the search stands with
  // it. Projecting a tag name the claim proves
  // absent, or a plain Struct seat that carries no
  // claim, is function-selection-bias: selection by
  // function/pattern name answers !_ and the survival
  // law downstream, biased where a tagged union would
  // refuse the variant outright.
  `Struct{${string}}` | `MaybeStruct{${string}}` |
  // Product / nested-vessel claim
  // (product-claim-vocab): the observed pin states
  // the factor seats of a comma product and the
  // element seat of a nested vessel -- `[[Int ~Int]@>=2
  // Int]`, `[Int Int]`, `[[Int ~Int]@>=2
  // ~[Int ~Int]@>=2]@>=2` -- in the same spelling the
  // proposition literal is born with, but the seat
  // vocabulary had no reading for them, so the pin
  // mouth rode as Cell (452 of pinOpen585) although
  // observation had stated the claim. The claim now
  // stands in the seat itself: a product claim is
  // exact arity with a present seat per factor, a
  // sequence claim is the vessel reading whose
  // element seat is itself a claim. It is spent
  // where the seat kind is determined uniquely --
  // pattern projection by static index, head/tail/
  // rest by factor position, fold over Int factors,
  // and == (DEQ), the structural-agreement kernel,
  // whose result seat closes where both sides carry
  // a claim. A Maybe/Cell/Fn factor declines the
  // whole claim by name (the product collapse drops
  // !_ factors and a single standing factor stands
  // alone, so a maybe factor's product is a union
  // this vocabulary does not carry); a join whose
  // factors disagree in kind or arity beyond a
  // common element seat falls to Cell, named at the
  // join site. Observation is the claim's source;
  // totality rides the *.st execution, as with pins.
  // Cons claim (cons-claim): `[A ~B]`, a head factor
  // seat A beside a tail vessel claim B -- the value
  // stands as the head factor alone (the length-1
  // collapse: [x] is x) or as a vessel whose first
  // element seats A and whose rest seats B. This is
  // the collapse union the product claim declined:
  // a cons candidate [head, tail] meeting a vessel
  // pin, a scalar head meeting a vessel factor, a
  // rowfinish/rest at lower bound 1 -- each joins
  // here instead of widening the entry to Cell,
  // where the head and tail joins themselves stand.
  // It is spent only where the seat kind is
  // determined uniquely under both readings: the
  // static position 0 projects the head present
  // (a scalar reads itself there, a vessel its
  // first element), HEAD/TAIL keep the Maybe seat
  // (a collapsed head heads to !_), a fold over
  // Int elements answers present Int (nonempty
  // under either reading), and == closes its
  // result seat as over a product claim. A head or
  // tail join with no one seat (Char beside Int, a
  // Fn head) declines to Cell, named at the join
  // or construction site, never a guessed row.
  `[${string}]` | `Maybe<[${string}]>`;

export interface Pin {
  in: SeatX[];
  out: SeatX[];
}

export interface EmitResult {
  text: string;
  open: string[]; // named open seats, stream order
  typedWords: number; // words emitted on the typed (pin) path
  cellWords: number; // words emitted on the Cell-carry path
  /** snir-self-tail-jmp firing record: definitions whose
   *  tail self-CALL lowered to argument moves plus a jump
   *  back to the body head, in definition order. Empty on
   *  the LLVM comparison route, which keeps CALL+RET
   *  (self-tail-jmp-llvm, named open). */
  selfTailJmp: string[];
  /** snir-typed-foldop-int firing record: streams (in
   *  definition order, then main) whose FOLDOP lowered
   *  to the typed Int loop helper foldop_int_cell --
   *  input seat exactly [Int ~Int], op +,-,* -- one
   *  entry per typed site. Empty on the LLVM comparison
   *  route, which keeps foldop_cell
   *  (typed-foldop-llvm, named open). */
  typedFoldop: string[];
  /** snir-maybe-int-arith firing record: streams (in
   *  definition order, then main) whose ADD/SUB/MUL/
   *  LT/LE/EQ/DEQ/JZ lowered on the typed MaybeInt
   *  path -- seats Int/MaybeInt with at least one
   *  MaybeInt side, one entry per site. The present
   *  check stands inline (tag read plus survival
   *  select); what closes is the helper call / AArch64
   *  Cell-seat refusal and, for arithmetic beside a
   *  present Int, the result seat (MaybeInt beside
   *  Int answers Int, so downstream present checks
   *  the seat already carries drop out). Empty on the
   *  LLVM comparison route, which keeps arith_cell
   *  (maybe-int-arith-llvm, named open). */
  maybeIntArith: string[];
  /** snir-typed-divmod-neg-xorval firing record:
   *  streams (in definition order, then main) whose
   *  DIV/MOD/NEG/XORVAL lowered on the typed Int path
   *  -- DIV/MOD/NEG on Int/MaybeInt seats, XORVAL on
   *  Int/MaybeInt/Void seats -- one entry per site.
   *  The present checks the seat does not carry stand
   *  inline (a tag read per MaybeInt side, the divisor
   *  zero check, the INT_MIN/-1 branch); the result
   *  seats are the corrected ones (DIV/MOD answer
   *  MaybeInt always, NEG keeps its maybe-ness,
   *  XORVAL answers by its seat table), so a !_ result
   *  can no longer ride a present seat into downstream
   *  typed arithmetic. Empty on the LLVM comparison
   *  route, which keeps the Cell helpers
   *  (typed-divmod-neg-xorval-llvm, named open). */
  typedDivmodNegXorval: string[];
  /** snir-distributive-factor-int firing record
   *  (区切りD1): streams (in definition order, then
   *  main) whose expanded form (a*b) +/- (a*c) -- or
   *  the right-factor (b*a) +/- (c*a) -- rewrote to
   *  a*(b +/- c) in the word stream before annotation,
   *  one entry per site. The rewrite fires only where
   *  the ZeroRing condition closes in seats: b and c
   *  present Int, a Int/MaybeInt/Void, the factor
   *  segment pure, and the width exploration closed at
   *  the fixed 64 (a known !_ or 0, or intervals --
   *  an entry / CALL / projection Int seat carrying
   *  the full i64 present-case interval -- proving
   *  every intermediate and the final sum / product
   *  inside i64, or past it under the wide-exact
   *  128+carry seat -- see overflowWidthSeat) --
   *  everywhere else the expanded form stands under a
   *  named decline in open (distributive-overflow-
   *  oracle carrying its width claim,
   *  wide-exact-exceeds-128-carry with the required
   *  width or overflow-width-open, and kin). Empty on
   *  the LLVM comparison route, which keeps the
   *  expanded form (distributive-factor-llvm, named
   *  open). */
  distributiveFactor: string[];
  /** wide-exact-128-carry firing record (2026-12-28,
   *  Shinichi's ruling: wide exact is 128+carry and
   *  nothing else; width 129 is the 1-bit overflow
   *  past the 128 domain, the carry / result register
   *  deciding the next width-extension seat, never
   *  silently folded into the 128 seat): sites where
   *  the distributive rewrite fired past the fixed 64
   *  under that seat -- the required signed width
   *  (at most 129 = 128+carry over full-i64 mouths)
   *  carried as a seat claim, one entry per site:
   *  `<where>: wide-exact-128-carry (required width
   *  N, <class>, 128+carry)`, the successor of the
   *  B overflow-width-seat claim in this same record.
   *  The exact reading is the semantics the ruling
   *  settles: intermediates stand exact in the
   *  128-bit domain plus the carry/result bit, so
   *  the expanded and factored forms agree as exact
   *  integers at every width up to 129 -- final-only
   *  and both-products-out (the B classes, whose
   *  checked-oracle forms already agreed), a
   *  one-sided intermediate overflow the survival
   *  law used to rescue standing (wide-intermediate),
   *  a b +/- c past i64 (sum-wide), and the
   *  surface result
   *  seat stays Int, present, its low 64 bits the
   *  exact total's. Where the exact total provably
   *  stands in i64 that is the exact value itself,
   *  and the distributive law is a conditional
   *  theorem in the closed width seat there; past
   *  i64 the exact-gated surface reading is !_ (the
   *  oracle's !_), and the typed wrapping surface
   *  the lowering answers is not the correct
   *  reading -- that surface is the named open
   *  wide-exact-surface-void-open, stated in the
   *  claim itself wherever the exact total is not
   *  provably in i64, never silently claimed.
   *  The x64 and AArch64 lowerings implement the
   *  seat with the fixed-64 wrapping ADD/SUB/MUL,
   *  whose low bits are the exact total's exactly,
   *  so no wide intermediate is materialised and no
   *  new word stands (58-word table unchanged). A
   *  required width past 129 declines by name
   *  (wide-exact-exceeds-128-carry with its width:
   *  the carry bit is the last extension this seat
   *  states, and a wider exact value is the next
   *  seat's to name, not this one's to fold), as
   *  does an operand no interval bounds
   *  (overflow-width-open: a computed summand may
   *  stand !_ under its Int seat, and the survival
   *  law breaks the exact reading there). Empty on
   *  the LLVM comparison route with
   *  distributiveFactor (distributive-factor-llvm,
   *  its expanded wrapping low bits the same exact
   *  total's); there is no RISC-V lowering in this
   *  slice to fire on, and a RISC fixed-length
   *  reading of the seat is that slice's to name. */
  overflowWidthSeat: string[];
  /** gpgpu-kernel-seat candidate record (2026-12-28):
   *  sites whose seat claim already stands in the
   *  analytic (massively parallel) shape a GPGPU
   *  kernel launch would claim -- a MAPAPPLY or
   *  FOLDOP over a present vessel seat, the buffer
   *  seat carrying the value/element seat, the length
   *  seat (exact, lower bound, or runtime-read where
   *  the plain vessel seat states none) carrying the
   *  lane count, and the result seat the word already
   *  answers -- one entry per site: `<where>:
   *  gpgpu-kernel-seat candidate (map|fold op <n>,
   *  buffer <seat>, length <claim>, element <seat>,
   *  result <seat>, execution
   *  gpgpu-kernel-execution-open)`. This is the name
   *  and the claim only: no kernel launches, no new
   *  word stands (58-word table unchanged), and the
   *  CPU lowering that already stands is the
   *  execution, so values are the oracle's exactly.
   *  The claim is what would drop the per-lane tag /
   *  present check (present element seat), the
   *  per-lane empty check (length seat), and the
   *  lodging guard (buffer adjacency) if a kernel
   *  fired; what does not stand yet declines by
   *  name, never silently: execution itself
   *  (gpgpu-kernel-execution-open: no device,
   *  driver, or option.ms datasheet names a target),
   *  the unboxed buffer layout a lane stride needs
   *  (gpgpu-kernel-buffer-layout-open: the vessel
   *  lodges as tagged 16B cells or a view over them,
   *  adjacency of payloads unproven), the map result
   *  collapse seat (mapapply-result-collapse, already
   *  named), the kernel body's element seat and
   *  captures as uniforms
   *  (gpgpu-kernel-element-seat-open), completion /
   *  synchronisation of the result register
   *  (gpgpu-kernel-sync-open), and the analytic
   *  error boundary a float reduction's reassociation
   *  crosses (gpgpu-kernel-error-boundary-open:
   *  analytic IO tolerates error inside a stated
   *  bound, algebraic IO does not, and no bound is
   *  stated yet), and the lane width
   *  (gpgpu-kernel-lane-width-open: the premise is
   *  the full-size width seat per lane -- an
   *  integrated GPU is the default target shape,
   *  not a special configuration, and a lane that
   *  silently truncates the width the seat claims
   *  declines by name; which device, driver, and
   *  transfer the option.ms datasheet states is
   *  the execution open above). A Maybe/Cell buffer
   *  seat states
   *  no claim and records nothing
   *  (gpgpu-kernel-buffer-seat-open in the slice
   *  ledger, not per site: no surface form asks for
   *  a kernel yet, so the candidate record is the
   *  ledger, and open keeps only seats the standing
   *  execution failed to close). The seat annotation
   *  is common to all three routes, so the record
   *  stands on LLVM too; the selfhost codegen.sn
   *  parity is gpgpu-kernel-seat-selfhost-parity,
   *  named open. */
  gpgpuKernelSeat: string[];
  /** timer-seat candidate record (2026-12-28): sites
   *  whose seat claim already stands in the shape a
   *  timer-bounded IO step would claim -- the analytic
   *  / algebraic IO boundary (analytic IO, video /
   *  audio / mass-parallel, tolerates error inside a
   *  stated time; algebraic IO does not, and the
   *  operations that need a Timer stand on that seam:
   *  an RTOS-shaped boundary). Two faces, one entry
   *  per site: a write-once EMIT (#) of a present
   *  scalar seat (Int/Float/Char/Str exactly, the
   *  value stays, the result seat unchanged) and a
   *  read-once FORCE (@) of a Place seat (the ask
   *  face: one word read once, MaybeInt result,
   *  present is arrived (the length word itself
   *  stands present 0 on empty input), !_ is
   *  not-yet / past the written words / no device,
   *  nothing blocks and the receiver's
   *  recursion or next turn is what retries -- the
   *  turn-based, TCP-shaped face; the realtime,
   *  UDP-shaped face is the one a deadline would
   *  state). Read as the SPU registers: value is the
   *  EMIT value seat / the word read, address is the
   *  Place seat (the EMIT address side already rides
   *  as its own named open at the emitter), length is
   *  one word, once -- neither word loops -- and
   *  result is the present claim the seat already
   *  answers. This is the name and the claim only:
   *  no clock is read, no deadline is armed, no new
   *  word stands (58-word table unchanged), and the
   *  lowering that already stands is the execution,
   *  so values are the oracle's exactly. What does
   *  not stand yet declines by name, never silently:
   *  the clock source itself
   *  (timer-clock-source-open: no source, frequency,
   *  or monotonicity claim stands in the option.ms
   *  datasheet, whose targets table states triple
   *  and datalayout only -- which per-target source
   *  (invariant TSC / CNTVCT / time CSR / host clock)
   *  a datasheet names is undecided), the counter
   *  width and wrap ring a deadline comparison would
   *  close in (timer-width-wrap-open: the seat claim
   *  would carry width/wrap as the overflow width
   *  seat carries its width, and under that claim
   *  the wrap-ring deadline comparison closes (the
   *  Lambek reading, no hesitation), but no such
   *  claim stands yet), the deadline itself
   *  (timer-deadline-open: no deadline value or seat
   *  stands, expiry and not-yet both answer !_ today
   *  and are indistinguishable at the result seat;
   *  the analytic side needs an expiry witness, a
   *  !_ cannot tell expiry from absence, and who
   *  states the tolerated time -- option.ms, a seat
   *  claim, a pin observation -- is undecided),
   *  write completion
   *  (timer-completion-open: EMIT's result seat is
   *  the value unchanged, so no success / completion
   *  witness stands in the result register), the
   *  scheduling boundary (timer-scheduling-open:
   *  immediate counter read / deadline interrupt on
   *  the analytic side against a regular-boundary
   *  receive on the algebraic side, and targets that
   *  cannot state the guarantee decline by name
   *  rather than fabricate it), and the analytic
   *  error boundary (timer-error-boundary-open, the
   *  same root as gpgpu-kernel-error-boundary-open:
   *  tolerated error inside tolerated time against
   *  algebraic error-NG, no bound stated yet). A
   *  Cell/Maybe EMIT seat, a MaybePlace/Cell FORCE
   *  seat, and the io.sn mouths (io-mouth-seat: IO
   *  carries no type, say/ask entry seats ride as
   *  Cell) state no claim and record nothing
   *  (timer-seat-io-seat-open in the slice ledger,
   *  not per site: no surface form asks for a timer
   *  yet, so the candidate record is the ledger, and
   *  open keeps only seats the standing execution
   *  failed to close). FORCE of an Addr is the
   *  algebraic delay force, not an IO read, and
   *  states no timer claim by design. The seat
   *  annotation is common to all routes, so the
   *  record stands on LLVM and RISC-V too (RISC-V
   *  EMIT/FORCE lowering itself still refuses by
   *  name in the io bundle); the selfhost codegen.sn
   *  parity is timer-seat-selfhost-parity, named
   *  open. */
  timerSeat: string[];
  /** snir-entry-seat-inference firing record (区切り4e):
   *  definitions whose effective entry seat is the join
   *  of the pin seat (when pinned) with every CALL
   *  candidate row and every APPLY present-part
   *  contribution, and whose result seat is the RET join
   *  read at that entry, one entry per definition in
   *  definition order: `name: [entry seats] -> [out
   *  seats] (call n, apply m)`, with pin-entry-widened /
   *  pin-out-widened marked where the join widened past
   *  the pin. Where the entry join widened past the pin,
   *  open carries the same fact as a named ledger entry
   *  (def <name> pin-entry-widened): widening past the
   *  pin is itself a place the pin proof did not stand,
   *  so the ledger shows it, not only this record. The
   *  pin assert and the execution entry guarantee are
   *  kept apart in both: a pin that
   *  already covers every site records nothing here
   *  (closed by pin, not by inference), and a definition
   *  whose identity escapes, whose APPLY is partial, or
   *  which no site feeds records nothing either -- its
   *  entry rides as Cell under a named decline in open
   *  (pin-entry-escape / entry-inference-escape /
   *  entry-inference-partial-apply /
   *  entry-inference-no-site / entry-inference-capture /
   *  entry-inference-kind / io-mouth-seat). A join that
   *  lands on Cell records the Cell seat here and names
   *  entry-inference-cell-join in open. The seat
   *  annotation is common to all three routes, so the
   *  record stands on LLVM too; the selfhost codegen.sn
   *  parity is entry-inference-selfhost-parity, named
   *  open. */
  inferredEntry: string[];
  /** entry-guard-clone firing record: definitions whose
   *  mouth guard plus absent-side clone landed -- the
   *  guard reads the tag kind of each checked mouth
   *  cell at the definition head, the present side
   *  (every checked tag the pin kind) runs the body
   *  annotated at the pin entry seats, and any other
   *  tag runs the clone, the same body annotated at
   *  the widened (or, under pin-entry-escape, Cell)
   *  entry seats, whose Cell arithmetic rides the
   *  arith_cell helper route on AArch64 instead of
   *  refusing. It fires only where the tag check
   *  determines the seat kind uniquely: a widened
   *  mouth whose effective seat is exactly
   *  Maybe<pin seat> with a tag-unique pin kind
   *  (Int/Float/Char, a plain vessel/Str/Struct/Range
   *  seat), or an escaped definition whose pin mouths
   *  are all scalar Int/Float/Char, where the tag
   *  alone establishes the pin seat. A widened seat
   *  that is a cons/product claim or Cell, a pin seat
   *  whose claim stands deeper than the mouth tag
   *  (element/factor/field seats, a length the tag
   *  cannot state), a self-tail jump that would enter
   *  a side past the guard, and a present side that
   *  opens a seat of its own all decline by name
   *  (entry-guard-clone-deep-seat / -self-tail /
   *  -present-open in open) with the widened entry
   *  standing, so the answer still closes. One entry
   *  per definition: `name: guard mouth<j>:<tags>...
   *  present typed/cell t/c clone t/c`, with
   *  pin-entry-escape marked where the escape decline
   *  is what the guard answers (that open stands: the
   *  guard is where the proof obligation now sits).
   *  typedWords/cellWords count both emitted bodies.
   *  The seat annotation is common to all three
   *  routes, so the record stands on LLVM too; the
   *  selfhost codegen.sn parity is
   *  entry-guard-clone-selfhost-parity, named open. */
  entryGuardClone: string[];
  /** snir-rowfinish-length-seat firing record (区切り4c):
   *  streams (in definition order, then main) whose
   *  ROWFINISH collapse or BOUNDARY length result
   *  seat closed by the counted length seat -- the
   *  vessel result, the single element, the known !_,
   *  or the surface length Int (the internal descriptor
   *  read at its length field) -- one entry per site.
   *  A collapse the length cannot settle (lower bound
   *  1, element/vessel union) declines by name in open
   *  (rowfinish-collapse-union) and records nothing.
   *  The seat annotation is common to all three
   *  routes, so the record stands on LLVM too; the
   *  selfhost codegen.sn parity is
   *  length-seat-selfhost-parity, named open. */
  lengthSeat: string[];
  /** snir-pin-length-seat firing record (区切り4d):
   *  definitions (in definition order) whose pin seat
   *  carries a length bound (`[Int ~Int]@>=2` in or
   *  out), one entry per definition:
   *  `name: [pin in] -> [pin out]`. The bound is the
   *  observed proposition literal's counted length,
   *  joined at the smaller bound across propositions;
   *  it stands in the entry/out seat join, so a
   *  pattern PGET inside the bound and a fold over the
   *  mouth answer present where the plain vessel pin
   *  kept the Maybe seat and its tag check. Where a
   *  candidate stands shorter the entry widens past
   *  the pin by name (pin-entry-widened in open, the
   *  inferredEntry record beside it) and the body is
   *  read at the join, never at the pin alone. The
   *  seat annotation is common to all three routes;
   *  the selfhost worker's pin line keeps the plain
   *  seat (pin-length-seat-selfhost-parity, named
   *  open) and the AOT asserted-mouth header states
   *  the vessel shape only
   *  (pin-length-seat-aot-header, named open). */
  pinLengthSeat: string[];
  /** name-as-seat-claim firing record: sites where a
   *  definition's name, standing as a structure tag
   *  key, carried the seat claim -- STRUCT sites that
   *  claimed a tag field (`where: STRUCT ok:Int`),
   *  PGET/GETFIELD projections that spent it
   *  (`where: PGET ok:Int`, the Cell seat and its
   *  downstream tag/present check dropped; a Maybe
   *  field seat keeps the present check and names
   *  name-tag-exhaustiveness in open), and APPLY/CALL
   *  sites where a claimed structure fulfilled a
   *  mouth whose body destructures that tag
   *  (`where: APPLY handle selection ok:Int fulfill`:
   *  the fulfill condition is the selection condition,
   *  executed in the same step; a !_ argument binds
   *  nothing and records no selection). The seat
   *  annotation is common to all three routes; a
   *  program carrying no fieldNames (selfhost worker)
   *  claims nothing (name-seat-claim-selfhost-parity,
   *  named open), and a duplicate tag name in one
   *  structure or two ids for one name declines as
   *  name-tag-namespace-collision. */
  nameSeatClaim: string[];
  /** seat-claim-transport firing record: APPLY sites
   *  where a partial application carried its bound
   *  seats as a claim in the identity seat itself
   *  (`Fn:add2<Int>`), one entry per bind and per
   *  fulfill: `where: APPLY add2 bind [Int] (1/2)` and
   *  `where: APPLY add2 fulfill [Int, Int]`. The claim
   *  is the general form the individual slices stand
   *  in: a name, a pin, a length bound and a present
   *  seat are all seat claims, and a partial
   *  application's bound row is the claim that travels
   *  with the function value until the fulfill step,
   *  where the whole row joins the entry seat at once
   *  -- selection and proof close in the same step,
   *  as at a name-claim fulfill. A claim stands only
   *  where it determines the seat kind uniquely: a
   *  spreading APPLY, a Maybe argument at a mouth
   *  that is not the last (the bound count itself is
   *  then undecided), a surplus argument past the
   *  mouth row, and a bound claim that escapes all
   *  decline by name (entry-inference-partial-apply /
   *  -escape), never a guessed row. The seat
   *  annotation is common to all three routes; the
   *  selfhost codegen.sn parity is
   *  seat-claim-transport-selfhost-parity, named open. */
  seatClaimTransport: string[];
  /** product-claim-vocab firing record: sites where a
   *  product / nested-vessel claim was constructed or
   *  spent -- PRODUCT/LIST constructions that claimed
   *  their factor seats (`where: PRODUCT [Int Int]`),
   *  projections that spent a factor seat
   *  (`where: PGET [Int Int] ' 0 -> Int`, the Cell
   *  seat and its downstream tag/present check
   *  dropped), folds over Int factors, and DEQ sites
   *  where a claim side closed the structural-
   *  agreement kernel's result seat (`where: DEQ
   *  [Int Int] == [Int Int]`). The seat annotation
   *  is common to all three routes; the selfhost
   *  codegen.sn parity is product-claim-selfhost-
   *  parity, named open. Declines stay named in
   *  open: a Maybe/Fn factor
   *  (product-claim-maybe-factor /
   *  product-claim-fn-factor), a dynamic GET whose
   *  factor join is heterogeneous
   *  (get-product-claim), a spreading rest whose
   *  factor join has no vessel reading
   *  (spread-product-claim). = over a claim keeps
   *  the scalar compare branch: = is the scalar
   *  case split, == the structural agreement. */
  productClaim: string[];
  /** cons-claim firing record: sites where a cons
   *  claim `[A ~B]` (head factor seat beside a tail
   *  vessel claim, the length-1 collapse union) was
   *  constructed or spent -- ROWFINISH/REST collapse
   *  constructions at lower bound 1, projections
   *  that spent the head seat present at position 0
   *  or kept the Maybe seat at HEAD/TAIL, folds over
   *  Int elements, and DEQ sites where a cons side
   *  closed the structural-agreement kernel's result
   *  seat. The seat annotation is common to all
   *  three routes; the selfhost codegen.sn parity is
   *  cons-claim-selfhost-parity, named open. Declines
   *  stay named in open: a dynamic GET whose element
   *  join has no one seat (get-cons-claim), a row
   *  accumulator at a cons seat (rowstep-cons-acc).
   *  A slice over a cons claim stands as the Maybe
   *  cons claim under list-string-entry. */
  consClaim: string[];
  /** escape-claim firing record: sites where a seat
   *  claim was preserved at the place a definition's
   *  identity escapes to -- a partial application
   *  stored as the head of a row accumulator
   *  (`where: ROWSTEP Fn:name<bound> row-head`), the
   *  next row items feeding its mouths bind by bind
   *  until the fulfill row joins the entry seat in
   *  that step (`where: ROWSTEP name bind [...]` /
   *  `fulfill [...]`), and a ROWFINISH collapse
   *  answering the claim itself. Defining is cloning:
   *  the row head is the definition moment where the
   *  bound claim is fixed as a snapshot, and the
   *  items that follow stand at the mouth positions
   *  the claim states, so the claim travels through
   *  the storage instead of the identity escaping
   *  unseen. It stands only where the seat kind is
   *  determined uniquely: an exact-1 row whose sole
   *  element is the identity claim of an eligible
   *  definition with a mouth still open. Every other
   *  consumption of a claim carrying an identity --
   *  stored elsewhere, captured, returned, widened
   *  away, projected at a seat that drops it --
   *  records the escape as before
   *  (entry-inference-escape / pin-entry-escape),
   *  and a row shape this reading cannot state
   *  declines as escape-claim-row in open. The seat
   *  annotation is common to all three routes; the
   *  selfhost codegen.sn parity is
   *  escape-claim-selfhost-parity, named open. */
  escapeClaim: string[];
  /** present-narrowing firing record (区切り4f):
   *  JZ sites where a PRESENT witness narrowed the
   *  seats of the copies of the tested value --
   *  fallthrough (witness nonzero) to the present
   *  part seat, the jump side (witness zero) to
   *  Void -- one entry per site where a seat
   *  changed: `where: JZ present MaybeInt->Int
   *  absent MaybeInt->Void`. The condition is the
   *  present/absent witness itself, never a truth
   *  value: condition & x | y is the ternary form
   *  because the & fallthrough stands exactly where
   *  the condition stands, and the | value-wins
   *  fallthrough stands exactly where the left value
   *  stands, so the result seat closes Int instead
   *  of joining the absent !_ back in as Maybe.
   *  It stands only where witness and narrowed slot
   *  are copies of one value (an entry mouth, a
   *  PICK/DUP/SWAP/SLIDE transport, a SITE of a
   *  non-Fn seat, a computed slot copied after it
   *  stands) in a forward-jump stream, where one
   *  push site executes once and copies cannot mix
   *  executions. A re-evaluated expression is a
   *  different value and narrows nothing; a Cell
   *  seat's present side states no kind and keeps
   *  its seat (present-narrowing-cell-kind, named
   *  at the PRESENT site as PRESENT of open cell);
   *  an ISFN witness states kind, not presence, and
   *  narrows the kind side only (cell-kind-narrowing);
   *  a backward jump declines the
   *  whole stream by name
   *  (present-narrowing-backward-jump in open). A
   *  present-certain seat is not narrowed on the
   *  absent side: that side is unreachable, and
   *  answering Void there would widen the merge
   *  back to Maybe. The seat annotation is common
   *  to all three routes; the selfhost codegen.sn
   *  parity is present-narrowing-selfhost-parity,
   *  named open. */
  presentNarrowing: string[];
  /** cell-kind-narrowing firing record: JZ sites where
   *  an ISFN witness narrowed the copies of the tested
   *  value -- the fallthrough (witness nonzero, tag 8)
   *  states the Fn kind uniquely, so a Cell copy rides
   *  as Fn and a MaybeFn copy as Fn; the jump side
   *  (witness zero) states non-Fn, which no seat
   *  vocabulary carries for a Cell copy (present
   *  non-Fn is not one kind), so the Cell seat stands
   *  there by name (cell-kind-isfn-nonfn in the
   *  record), while a MaybeFn copy is Void there
   *  exactly. It stands only where witness and
   *  narrowed slot are copies of one value in a
   *  forward-jump stream, the present-narrowing
   *  condition; a backward jump declines the stream
   *  by the same name. The PRESENT present side
   *  states presence, not kind, and a Cell copy
   *  there keeps its seat (present-narrowing-cell-
   *  kind, PRESENT of open cell in open): the bundle
   *  measurement is that the present-side Cell copy
   *  is consumed by JZ/DROP in the large, and the
   *  only tag witness standing on the same origin
   *  is ISFN (the | form), whose fallthrough copy
   *  is dropped -- the narrowing closes the seat
   *  where a copy does stand (APPLY head, SITE,
   *  candidate row), and claims no typed word where
   *  none does. EMPTY states no unique kind and no
   *  Cell seat stands under it in the bundle;
   *  EQ/DEQ/LT witnesses answer !_ beside an
   *  incomparable side, so neither JZ side states
   *  one kind (cell-kind-compare-witness, named
   *  open). The seat annotation is common to all
   *  routes; selfhost parity is
   *  cell-kind-narrowing-selfhost-parity, named
   *  open. */
  cellKindNarrowing: string[];
  /** cell-join-guard firing record: definitions whose
   *  entry join landed on Cell
   *  (entry-inference-cell-join) and whose Cell mouths
   *  carry a scalar side -- candidate rows (beside the
   *  pin, where one stands) whose seats are one scalar
   *  kind Int/Float/Char, its Maybe, or Void, so the
   *  mouth tag determines that seat uniquely (tag 1/3/5,
   *  with tag 0 beside it for the Maybe seat; a Void-only
   *  side checks tag 0 alone). The mouth guard plus
   *  absent-side clone (entry-guard-clone) then stands
   *  for the cell join itself: checked mouths ride the
   *  scalar seat on the present side, every other tag
   *  rides the clone, the body at the settled Cell
   *  entry, and unchecked Cell mouths stand as Cell on
   *  both sides. The cell-join open stands reworded --
   *  the join still does not state one seat, the guard
   *  is where the obligation now sits -- and a join
   *  with no scalar side (cell-only candidates, a deep
   *  claim join the mouth tag cannot state, a typed
   *  conflict with no scalar side) declines in that
   *  same line by name (cell-join-guard-cell-only /
   *  -cell-deep-join / -conflict-deep /
   *  -transient-accum / -pin-cell, and the guard's own
   *  -self-tail / -present-open / -present-escape /
   *  -present-row / -no-typed-gain / -frame), the
   *  widened entry standing so the answer still
   *  closes. One entry per definition: `name: guard
   *  mouth<j>:<tags>=<seat>... present typed/cell t/c
   *  clone t/c entry-inference-cell-join`. The seat
   *  annotation is common to all three routes, so the
   *  record stands on LLVM too; the selfhost
   *  codegen.sn parity is cell-join-guard-selfhost-
   *  parity, named open. */
  cellJoinGuard: string[];
  /** spread-apply-claim firing record: spreading APPLY
   *  sites (mode 1 written vessel / mode 2 force) whose
   *  reading the seat claim states uniquely. Two
   *  readings stand. Whole-seat: the written vessel
   *  stands whole at the open mouth -- a bracket seat
   *  lifts it whole (seats kind, seatMask bit at the
   *  open mouth), a plain definition already bound
   *  takes it whole at the next mouth, and one open
   *  mouth takes it whole whatever the kind -- so the
   *  ordinary bind/fulfill claim transport carries it
   *  (`where: APPLY name spread whole-bind [...]` /
   *  `whole-fulfill [...]`). Element-feed: at no bound
   *  mouth of a plain definition, or a seats
   *  definition whose first seat is plain, a vessel /
   *  sequence / product claim whose element count is
   *  exact, or whose lower bound already reaches the
   *  last mouth, feeds its elements mouth by mouth:
   *  a short exact row binds and the claim travels
   *  (`spread bind [...] (k/m)`), an exact row at the
   *  mouth count fulfills in that step
   *  (`spread fulfill [...]`, selection by name tag
   *  executed in the same step where an element
   *  carries one), and a row past the last mouth
   *  fulfills the mouths it reaches with the surplus
   *  stacking behind the answer, whose result seat
   *  rides Cell (`spread fulfill [...] surplus`).
   *  Declines stay named in the partial-apply def
   *  line: an element count the claim does not state
   *  (Cell / Maybe / cons / unknown-length vessel,
   *  spread-apply-claim-count), and a seats
   *  definition bound past a plain open seat with
   *  more than one mouth open, where the interpreter
   *  spreads and the compiled apply binds whole, so
   *  no one row covers both readings
   *  (spread-apply-claim-seats-bound-divergence).
   *  The seat annotation is common to all three
   *  routes; the selfhost codegen.sn parity is
   *  spread-apply-claim-selfhost-parity, named open. */
  spreadApplyClaim: string[];
  /** checkfn-capture-claim firing record: sites where a
   *  compose stage's seat claim travelled through the
   *  capture instead of escaping unseen. CHECKFN is the
   *  stage gate (a function stands, !_ drops to the
   *  identity, anything else is the void function), so
   *  its result seat states exactly which of those
   *  stands where the input seat determines it: an
   *  identity claim stands as itself, Void answers the
   *  identity claim, a present non-Fn seat the void
   *  claim, and a Cell/Maybe seat the plain Fn kind
   *  (the substituted definitions then escape by name,
   *  as before). A CLOSURE of a compose definition
   *  carries its capture seats as the bound claim of
   *  its identity seat (`Fn:capture$compose2<Fn:inc;
   *  Fn:dbl>`), the snapshot the definition moment
   *  fixed, per closure instance -- the shared compose
   *  body joins every instance's stages and cannot
   *  state them, so the claim rides the instance, not
   *  the body. An APPLY of that claim reads the chain
   *  in that step: each stage is applied (mode 2, the
   *  compose body's own reading) to the previous
   *  stage's answer seat, so every stage's candidate
   *  row joins its entry exactly as at a direct APPLY
   *  head, and the last stage's answer seat is the
   *  result. A !_ argument binds nothing and the claim
   *  stands; a Maybe argument contributes its present
   *  part to the chain and answers Cell (the partial
   *  application beside the answer). Every other
   *  consumption of the claim -- returned, stored,
   *  captured elsewhere, joined with a different
   *  claim -- escapes every identity it carries, as
   *  before. The generic compose body keeps the
   *  capture join downgraded to the Fn kind (its APPLY
   *  heads record no candidate; the per-instance chain
   *  is the candidate recorder) under
   *  checkfn-capture-claim-shared-body in open. The
   *  seat annotation is common to all routes; the
   *  selfhost codegen.sn parity is
   *  checkfn-capture-claim-selfhost-parity, named
   *  open. */
  captureClaim: string[];
  /** typed-register-notag firing record (opt-six #2,
   *  2026-12-31): direct-target sites where the typed
   *  result stands in a register and no tag write
   *  stands, one entry per site (`stream: OP`). The
   *  seat effect that closes it: the result slot is a
   *  slot whose tag the seat already proves -- the
   *  left operand slot of a typed Int arithmetic /
   *  comparison word (left seat Int, result Int, tag
   *  1 standing), the present branch of a MaybeInt
   *  arithmetic / DIV / MOD word (the inline tag read
   *  just proved the left side present, so tag 1
   *  stands in the result slot; the survival branch
   *  beside a !_ right side likewise), the finite
   *  branch of a typed Float ADD/SUB/MUL (left seat
   *  Float, result Float, tag 3 standing; the
   *  non-finite branch still writes the void cell),
   *  and a typed NEG in place (Int seat, or the
   *  present branch of MaybeInt). The cell in memory
   *  is byte-for-byte the cell the tag rewrite would
   *  have left, so every downstream reader -- a Cell
   *  helper, an entry guard, PRESENT, HALT, an escape
   *  through CALL/RET/APPLY -- reads the same tag as
   *  before; only the redundant store is gone. The
   *  proof obligation is the seat invariant itself
   *  (an Int seat's slot carries tag 1, a Float
   *  seat's tag 3, a MaybeInt seat's tag 0 or 1),
   *  the same invariant typed payload arithmetic
   *  already trusts, carried by pin / entry join /
   *  guard exactly as before.
   *  Declines stay named, the tag write standing:
   *  a fresh slot (LIT/FLIT/CLIT/VOID push, the stale
   *  tag under it unproven -- typed-register-notag-
   *  fresh-slot), a copy into another slot (DUP/
   *  PICK/SWAP/SLIDE and the self-tail arg row --
   *  typed-register-notag-copy), a result whose tag
   *  differs from the slot's standing tag (Float
   *  comparison answering Int, PRESENT over a
   *  non-Int seat, every void/survival write --
   *  typed-register-notag-tag-change), a typed word
   *  whose result a helper lodges (EMPTY, FOLDOP,
   *  HEAD/TAIL projections --
   *  typed-register-notag-helper), and a value kept
   *  in a register across words with no payload
   *  store at all, which needs a consumer/escape
   *  interval proof this slice does not claim
   *  (typed-register-notag-interval). The LLVM
   *  comparison route keeps its payload helpers and
   *  their tag stores (typed-register-notag-llvm,
   *  named open, record empty there); the selfhost
   *  codegen.sn (value, present) pair parity is
   *  typed-register-notag-selfhost-parity, named
   *  open. */
  typedRegisterNotag: string[];
  /** float-seat firing record (opt-six #5,
   *  2026-12-31): sites this target lowered on the
   *  typed Float path, one entry per site
   *  (`stream: OP`). The seat effect that closes
   *  it: a Float seat's slot carries tag 3 with a
   *  finite f64 payload, a MaybeFloat seat's tag 0
   *  (!_) or tag 3, and no other cell -- the same
   *  invariant the present Float ADD/SUB/MUL
   *  lowering already trusted, now spent at every
   *  word whose reading the seat determines:
   *  arithmetic and comparison over numeric seats
   *  with a Float side (present or maybe, DIV/MOD
   *  included; an Int/Char side joins by value
   *  conversion, a !_ side answers the survival
   *  cell as it stands for arithmetic and !_ for a
   *  comparison, a non-finite or zero-divisor
   *  result is !_ -- never a silent infinity), NEG
   *  of Float/MaybeFloat (sign flip in place), a
   *  known-!_ side beside a Float seat (survival
   *  copy / comparison !_, no tag read), JZ on
   *  Float/MaybeFloat (never an Int zero, so the
   *  jump never stands), XORVAL with a Float side
   *  (exactly one present side stands), and
   *  FOLDOP +,-,*,/ over a present [Float ~Float]
   *  vessel (or Float product/cons claim) through
   *  foldop_float_cell, whose loop carries the
   *  survival law across a non-finite step: a !_
   *  accumulator leaves the next element standing,
   *  exactly as foldop_cell's arith_cell steps
   *  read. Result seats state the same law:
   *  Float arithmetic answers MaybeFloat (finite
   *  is not proven), a comparison Int/MaybeInt, a
   *  fold MaybeFloat (Void at exact length 0).
   *  Where the survival cell can stand at a
   *  non-Float kind beside a maybe side
   *  (MaybeFloat beside a present Int), the
   *  lowering still stands typed but the result
   *  seat is Cell under
   *  float-seat-mixed-survival-result -- the seat
   *  vocabulary states no Float-or-Int union, and
   *  normalising the survival cell to Float would
   *  change its kind. Declines stay named: fold
   *  % (typed-foldop-float-mod) and fold
   *  order/deep (typed-foldop-float-compare) keep
   *  foldop_cell, a maybe vessel fold keeps
   *  foldop-input-maybe, distributive factoring
   *  over Float keeps distributive-float
   *  (reassociation crosses the analytic error
   *  boundary no seat states), and PFCMP/MAPAPPLY
   *  result seats stay Cell
   *  (float-seat-pfcmp-open /
   *  mapapply-result-collapse). Per target: x64
   *  lowers every site above inline (MOD by the
   *  exact fprem remainder); AArch64 lowers them
   *  inline except MOD, which rides arith_cell's
   *  exact-remainder loop
   *  (float-seat-aarch64-mod-helper, no record
   *  entry there); RISC-V (RV64IM, no F/D) lowers
   *  only the integer-shaped sites -- NEG sign
   *  flip, JZ, XORVAL, known-!_ survival -- and
   *  refuses the FP sites by name
   *  (float-seat-riscv-no-fd, the Float seat
   *  refusal); LLVM records only the present
   *  Float/Float sites its payload helpers lower
   *  and keeps the Cell helpers at the rest
   *  (float-seat-llvm-helper, named open). The
   *  selfhost codegen.sn parity is
   *  float-seat-selfhost-parity, named open. */
  floatSeat: string[];
  /** loop-vessel-return firing record (opt-six #1,
   *  2026-12-31): sites this target lowered through a
   *  returned loop vessel, one entry per site
   *  (`stream: OP`). The seat effect that closes it:
   *  the accumulator vessel is born inside the loop
   *  helper, its capacity is known at loop entry, it
   *  never escapes or aliases during the loop, and
   *  only the final form leaves -- so each turn
   *  writes its cell into the same vessel and
   *  advances the length, instead of list_append
   *  allocating a fresh vessel and copying the
   *  accumulator every turn, and the finish compacts
   *  that same vessel in place (rowfinish_owned_cell)
   *  instead of copying the kept cells into a new
   *  one. It fires where that shape stands by
   *  construction: MAPAPPLY (capacity = item count,
   *  one answer cell per item at most, !_ drops),
   *  PRODUCT's many path (capacity = factor count),
   *  and ROWSTEP's open-mouth rest rebuild (capacity
   *  = acc length - 1; the record names the site
   *  whose helper carries the returned rest path,
   *  which stands at runtime only where an open
   *  mouth tops the accumulator, and the applied
   *  result's append still copies once through
   *  list_append). Nothing the caller owns is
   *  written: the input vessel, the fn cell (copied
   *  per item as before), and a partial application's
   *  bound row (definition is cloning; apply_cell
   *  still copies it at each bind) stand unchanged,
   *  so the deep-copy-one-overwrite reading of
   *  recursion is untouched. Declines stay named:
   *  a walk's TAIL/SLICE view advanced in place
   *  would silently change every alias of that view
   *  (loop-vessel-return-view-alias), a stream row
   *  chain's accumulator confinement (item code
   *  picking the accumulator, a hand-built alias) is
   *  no seat claim yet
   *  (loop-vessel-return-row-chain-confinement), a
   *  partial clone returned to the next bind needs
   *  an ownership mark carried through apply_cell's
   *  recursion (loop-vessel-return-partial-clone),
   *  and apply's surplus accumulator has no entry
   *  capacity (a spreading result's length is not
   *  known at loop entry;
   *  loop-vessel-return-apply-surplus). FOLDOP
   *  builds no vessel. RISC-V refuses MAPAPPLY /
   *  PRODUCT / ROWSTEP in the fn bundle as before
   *  (record empty there); the selfhost codegen.sn
   *  parity is loop-vessel-return-selfhost-parity,
   *  named open. No new SNIR word stands. */
  loopVesselReturn: string[];
  /** named-compose-direct firing record (opt-six #3,
   *  2026-12-31): APPLY sites this target lowered to
   *  direct calls of the named stages, one entry per
   *  site (`stream: APPLY stage...`). The seat effect
   *  that closes it: the head seat is a compose
   *  closure's bound claim
   *  (`Fn:capture$compose2<Fn:inc;Fn:dbl>`, the
   *  checkfn-capture-claim snapshot), so the stage
   *  names and their order stand for this closure
   *  instance, and the argument seat and every
   *  intermediate answer seat but the last are
   *  present-certain (never Void / Maybe / Cell /
   *  Bottom). Each stage is a named definition with
   *  no captures, one mouth and an empty bound row
   *  (plain / pattern / seats / identity), or a
   *  nested compose claim flattening under the same
   *  reading. Then every step of the compose body --
   *  apply(stage, cur) at mode 2 -- is determined:
   *  a present argument enters the one mouth whole,
   *  so no bind / partial / surplus / spread branch
   *  of apply_cell stands, and the frame apply_cell
   *  would push (no bound cells, the argument) is
   *  the cell already on the stack. The lowering
   *  drops the compose closure cell under the
   *  argument (read, never written: the definition
   *  snapshot stands) and calls each stage label in
   *  written order, so the outer apply_cell, the
   *  compose body frame and one apply_cell plus
   *  fn_table dispatch per stage are gone; the call
   *  depth stands one compose frame lower. The
   *  intermediate present proof is the load-bearing
   *  half: a !_ stage answer binds nothing at the
   *  next stage, whose closure itself then stands
   *  as the value the stage after receives, so a
   *  chain whose intermediate seat may be !_ is
   *  never called directly. Declines stay named,
   *  the apply_cell path standing with the same
   *  value: a bound stage
   *  (named-compose-direct-bound-stage, the bound
   *  cell's value is no seat claim), a capturing or
   *  synthetic stage (named-compose-direct-capture-
   *  stage), a stage whose mouth row is not one
   *  (named-compose-direct-arity-stage), a stage
   *  seat stating no name
   *  (named-compose-direct-unstated-stage, the join
   *  or escape that dropped the claim), a Void /
   *  Maybe / Cell argument
   *  (named-compose-direct-void-arg / -maybe-arg /
   *  -cell-arg: a !_ argument binds nothing and the
   *  claim stands), an intermediate answer seat
   *  that may be !_ (named-compose-direct-
   *  intermediate-open), and the stage / CHECKFN /
   *  compose closure construction itself, which
   *  still stands before the site
   *  (named-compose-direct-closure-construction:
   *  the argument code between construction and
   *  APPLY reads stack depths the seat claim alone
   *  does not transport). A tail site keeps direct
   *  call plus RET (named-compose-direct-self-tail).
   *  The evaluator's compose answers !_ at a void
   *  intermediate where this body stands the next
   *  stage's closure; that divergence stands as it
   *  was, the decline keeping the compiled value
   *  (named-compose-direct-evaluate-void-divergence).
   *  RISC-V lowers the APPLY site itself (CALL
   *  stands in its first bundle) while the closure
   *  construction still refuses there in the fn
   *  bundle. The selfhost codegen.sn parity is
   *  named-compose-direct-selfhost-parity, named
   *  open. No new SNIR word stands. */
  namedComposeDirect: string[];
  /** struct-key-param firing record: sites where a
   *  structure's ordinary keys rode the seat claim --
   *  STRUCT constructions claiming a key
   *  (`where: STRUCT x:Int`, a written !_ field as
   *  `where: STRUCT y:Void absent`, a present field
   *  no seat states as `where: STRUCT y:Cell`),
   *  PGET/GETFIELD projections spending it
   *  (`where: PGET x:Int slot 0` at an ordered claim,
   *  the pair slot read directly with no field-id
   *  search and no Cell seat; `where: PGET z:Void
   *  absent` at a proven absent seat, the !_ written
   *  with no read at all), CALL/APPLY sites where a
   *  claimed structure fulfilled a mouth whose body
   *  projects that key (`where: APPLY f selection
   *  x:Int fulfill`: the key claim crossed the
   *  parameter mouth in the entry seat), REST sites
   *  carrying the unused keys on (`where: REST
   *  Struct{x:Int;y:Int;z:Int} -> Struct{y:Int;z:Int}`),
   *  MAT keeping the claim, and DEQ sites where a key
   *  claim closed the structural-agreement result
   *  seat. Tag fields keep their nameSeatClaim
   *  records; this record is the ordinary keys and
   *  the absent seats. The seat annotation is common
   *  to all four routes; RISC-V lowers a slot
   *  projection inline where the unclaimed GETFIELD/
   *  PGET still refuses in the seq bundle. Declines
   *  stay named in open: an open field seat
   *  (struct-key-param-open-field), a duplicate
   *  ordinary key (struct-key-param-duplicate-key,
   *  the claim stands unordered and open), an
   *  unspellable key (struct-key-param-unspellable-
   *  key), a shape join
   *  (struct-key-param-shape-join), a Maybe field at
   *  projection (struct-key-param-maybe-field), an
   *  absent ordinary key projected
   *  (struct-key-param-absent-key), a rest whose used
   *  names are lost (struct-key-param-rest-names), a
   *  slice/spread/head over a claim
   *  (struct-key-param-slice-seat / -head-seat), and
   *  the selfhost codegen.sn parity
   *  (struct-key-param-selfhost-parity). No new SNIR
   *  word stands. */
  structKeyParam: string[];
  /** list-string-entry firing record (opt-six #6,
   *  2026-12-31): sites where a list/string
   *  traversing entry or result closed in the seat
   *  instead of opening to Cell -- a Str beside a
   *  char vessel joining as the CharSeq claim with
   *  its length bound (`where: JOIN mouth0 [str
   *  beside vessel] -> CharSeq@>=2`, recorded at
   *  the settled entry join that states it), the
   *  traversing spends of that claim (HEAD/TAIL/
   *  GET/PGET/REST/SPREAD/GETONE/EMPTY/DEQ answering
   *  the Char element seat, the shorter CharSeq, or
   *  the agreement Int), a SLICE collapse standing
   *  as the Maybe cons claim its length readings
   *  state (`where: SLICE [Int ~Int]@=4 ->
   *  Maybe<[Int ~[Int ~Int]@>=1]>`: empty !_, a
   *  single scalar element alone, a longer vessel;
   *  a vessel element keeps its段 as the Maybe
   *  sequence claim at lower bound 1), MAT of a Str
   *  as the Maybe cons of its chars, and a GETONE
   *  one-position vessel at the element join of a
   *  product/cons claim (the position is a runtime
   *  seat, so the first factor alone never states
   *  it). The seat annotation is common to all four
   *  routes; the helpers stand cell-carried where
   *  they stood, the seat is what closes, and a
   *  recursive traversing candidate (a slice result
   *  fed back to the mouth) joins the entry as the
   *  cons/CharSeq claim instead of polluting it to
   *  Cell, and a Maybe cons/CharSeq bound before
   *  the last mouth states its Maybe seat in the
   *  bound row (`where: APPLY name maybe-bind
   *  [Maybe<...>] (1/2)`) instead of declining the
   *  entry under partial-apply-maybe-bind.
   *  Declines stay named in open: a slice
   *  whose element join has no one seat
   *  (list-string-entry-slice-seat), a slice/MAT/
   *  spread/getone over a Range whose element kind
   *  no seat states (list-string-entry-slice-range
   *  / -mat-range / -spread-range / -getone-range),
   *  MAT of a plain CharSeq (the empty vessel
   *  stands where the empty string answers !_:
   *  list-string-entry-mat-charseq), a whole-receive
   *  rest over a plain CharSeq
   *  (list-string-entry-rest-collapse), EMIT and
   *  order over a CharSeq, where the kind decides
   *  (list-string-entry-emit / -order), a char fold
   *  whose result kind alternates with length
   *  (typed-foldop-char-str, Cell result seat), and
   *  the selfhost codegen.sn parity
   *  (list-string-entry-selfhost-parity). No new
   *  SNIR word stands. */
  listStringEntry: string[];
}

/** Target lowering rows for the canonical SNIR word set
 *  (2026-12-26, SNIR-first entrance). One row per word in
 *  SNIR_WORDS: how the x64 direct emitter and the LLVM
 *  comparison emitter lower it today. "typed-or-cell" is a
 *  pin-closed payload path with a Cell-helper fallback;
 *  "typed" is the pin-closed payload path only, the Cell
 *  seat still named-open on that target. DIV/MOD/NEG/
 *  XORVAL joined the typed-or-cell rows in
 *  snir-typed-divmod-neg-xorval (区切り4b): Int/MaybeInt
 *  seats (XORVAL also Void) lower inline on the direct
 *  targets, every other seat keeps its Cell helper, so
 *  no seat of theirs refuses on AArch64. Target
 *  order is x64 (the measured reference), then AArch64,
 *  RISC-V, WASM: a word whose direct emitter has not
 *  landed on a target carries an explicit "named-open"
 *  route there, so absence is a named limit in the table,
 *  never a silent fallback to x64 bytes. AArch64 landed
 *  its first bundle 2026-12-26 (inline stack words, typed
 *  Int arithmetic/comparison, control) and the arena
 *  Cell bundle the same day (NIL/LIST/STRMAKE/STRUCT
 *  through alloc/list_new/struct_new) and then the seq
 *  Cell bundle (HEAD/TAIL/EMPTY/BOUNDARY/GETFIELD/PGET
 *  through the same-named helpers) and then the range
 *  Cell bundle (RANGE/GET/REST/SLICE/GETONE/SPREAD/MAT
 *  through range_new/get_cell/rest_cell/slice_cell,
 *  with the range_crossed/next/count/store/term_at
 *  machinery the seq helpers' range seat also reads)
 *  and then the arith Cell bundle (DIV/MOD through
 *  arith_cell codes 5/8, NEG through neg_cell, XORVAL
 *  through xorval_cell) and then the fn Cell bundle
 *  (CLOSURE/APPLY/MAPAPPLY/ADDR/SITE/ISFN/CHECKFN/
 *  FOLDOP/PFCMP/ROWSTEP/ROWFINISH/PRODUCT through the
 *  same-named helpers, with fn_table, list_append and
 *  the full arith_cell codes the fold/pf kernels read)
 *  and then the io bundle: EMIT, the output half,
 *  through emit_cell, and FORCE, the input half,
 *  through force_cell with the stdin region machinery
 *  (the GET/PGET place seat reads the same machinery):
 *  58 of 58 words. RISC-V landed its first bundle
 *  2026-12-28 (snir-riscv64-first-bundle, the selfhost
 *  axis at minimum steps: the same inline stack words,
 *  typed Int arithmetic/comparison and control words
 *  AArch64's first bundle carried, 27 of 58 words;
 *  DIV/MOD/NEG/XORVAL typed-only there, their Cell
 *  fallback is the arith bundle, still named-open).
 *  The 31 Cell-helper words stay named-open on RISC-V,
 *  bundle by bundle in the same dependency order, and
 *  their refusal names the relation that closes them. */
export type SnirLoweringRoute = "inline" | "typed" |
  "typed-or-cell" | "typed-or-cell-control" | "cell" |
  "control" | "named-open";
export type SnirTarget = "x64" | "aarch64" | "riscv64" | "wasm";
/** Direct-lowering order: x64 is the reference every later
 *  target is measured against (same 58 words, same seat
 *  effects); AArch64 next (countersign / Raspberry Pi),
 *  then RISC-V (bare-metal shape already exists on the
 *  tree route), then WASM (output target, module shape
 *  differs most from ELF). */
export const SNIR_TARGET_ORDER: SnirTarget[] =
  ["x64", "aarch64", "riscv64", "wasm"];
export interface SnirLowering {
  x64: SnirLoweringRoute;
  llvm: SnirLoweringRoute;
  aarch64: SnirLoweringRoute;
  riscv64: SnirLoweringRoute;
  wasm: SnirLoweringRoute;
}
const lower = (
  x64: SnirLoweringRoute, llvm: SnirLoweringRoute,
  aarch64: SnirLoweringRoute = "named-open",
  riscv64: SnirLoweringRoute = "named-open",
): SnirLowering => ({
  x64, llvm, aarch64, riscv64, wasm: "named-open",
});
/** Named refusal for a direct target the driver cannot
 *  emit end to end yet, or null when it lowers today.
 *  The driver consumes this so `--direct --target wasm`
 *  can never silently produce x64 ELF bytes. AArch64
 *  lowers end to end since 2026-12-26: emitAarch64
 *  (58/58 words; the typed words' Cell seats stay
 *  named-open inside the stream; float-seat lowers
 *  the Float seats, MOD via arith_cell) plus direct ELF
 *  assembly (elf-aarch64.ts), so the driver emits the
 *  needed AArch64 binary and nothing else. RISC-V
 *  lowers its first bundle end to end since
 *  2026-12-28: emitRiscv64 (27/58 words; the 31
 *  Cell-helper words and the typed words' Cell/Float
 *  seats refuse by name inside the stream, exit 97 if
 *  reached, the open ledger stating them) plus direct
 *  ELF assembly (elf-riscv64.ts, RV64IM, no C/F/D). */
export function snirDirectTargetOpen(target: string): string | null {
  if (target === "x64" || target === "aarch64" ||
      target === "riscv64") return null;
  if ((SNIR_TARGET_ORDER as string[]).includes(target)) {
    return `no SNIR direct emitter for ${target} yet ` +
      `(named-open, order ${SNIR_TARGET_ORDER.join(" -> ")})`;
  }
  return `unknown SNIR direct target ${target} ` +
    `(order ${SNIR_TARGET_ORDER.join(" -> ")})`;
}
// The arena bundle landed on AArch64 2026-12-26: its
// four words take the same Cell helper route there.
const cellArena = lower("cell", "cell", "cell");
// The seq bundle landed next, same day: sequence read
// through the same-named helpers.
const cellSeq = lower("cell", "cell", "cell");
// The range bundle landed after seq, same day: range
// construction, get/rest and the slice family through
// the same-named helpers; the seq helpers' range seat
// reads the same machinery; the place seat reads the
// io bundle's stdin machinery.
const cellRange = lower("cell", "cell", "cell");
// The arith bundle landed after range, same day: DIV/MOD
// through arith_cell (codes 5/8; the Cell seats of the
// typed arithmetic words stay named-open there), NEG and
// XORVAL through their same-named helpers. 区切り4b typed
// their Int/MaybeInt seats inline on both direct targets
// (snir-typed-divmod-neg-xorval); the helpers stand as
// the Cell-seat fallback on every target, LLVM included,
// so the row is typed-or-cell on all three -- unlike
// typedBoth, whose AArch64 Cell seat refuses.
const typedArith = lower("typed-or-cell", "typed-or-cell",
  "typed-or-cell", "typed");
// The fn bundle landed after arith, same day: closure
// construction and application, map/fold/pf kernels,
// row stepping/finishing and the comma product through
// the same-named helpers; fn_table carries the code
// pointers apply dispatches through, and arith_cell
// grew its full code set (0-8) for the fold/pf
// kernels. The typed words' Cell seats stay named-open
// in the stream; the kernel is internal machinery.
const cellFn = lower("cell", "cell", "cell");
// The io bundle landed after fn, same day: EMIT, the
// output half, through emit_cell (writes once, the
// value stays), then FORCE, the input half, through
// force_cell with the stdin region machinery; the
// GET/PGET place seat reads the same machinery. Same
// seat effects as x64/LLVM.
const cellIo = lower("cell", "cell", "cell");
// The AArch64 first bundle mirrors the x64 inline stack
// words and control words, and takes the typed Int path
// of the arithmetic/comparison words; their Cell seats
// stay named-open there (route "typed", not typed-or-cell).
// snir-maybe-int-arith (区切り4a) widened that typed path
// to Int/MaybeInt seats on both direct targets (inline
// tag check plus survival select; LLVM keeps arith_cell,
// maybe-int-arith-llvm); float-seat (opt-six #5) widened
// it again to the Float/MaybeFloat seats and mixed
// numeric pairs on x64/AArch64 (LLVM records only the
// present Float/Float payload helpers,
// float-seat-llvm-helper; RISC-V refuses the FP sites,
// float-seat-riscv-no-fd); Cell seats refuse as before.
const inlineX64 = lower("inline", "cell", "inline", "inline");
const typedBoth = lower("typed-or-cell", "typed-or-cell", "typed",
  "typed");
const controlBoth = lower("control", "control", "control",
  "control");
export const SNIR_LOWERING: Record<string, SnirLowering> = {
  LIT: inlineX64, FLIT: inlineX64, CLIT: inlineX64,
  PLACE: inlineX64, VOID: inlineX64, NIL: cellArena,
  LIST: cellArena, STRMAKE: cellArena, STRUCT: cellArena,
  DUP: inlineX64, SWAP: inlineX64, DROP: inlineX64,
  PICK: inlineX64, SLIDE: inlineX64,
  HEAD: cellSeq, TAIL: cellSeq, EMPTY: cellSeq,
  BOUNDARY: cellSeq,
  ADD: typedBoth, SUB: typedBoth, MUL: typedBoth,
  DIV: typedArith, MOD: typedArith,
  LT: typedBoth, LE: typedBoth, EQ: typedBoth, DEQ: typedBoth,
  NEG: typedArith, PRESENT: inlineX64, GET: cellRange,
  GETFIELD: cellSeq, PGET: cellSeq, RANGE: cellRange,
  SLICE: cellRange, GETONE: cellRange, SPREAD: cellRange,
  REST: cellRange, MAT: cellRange,
  JMP: controlBoth, EMIT: cellIo,
  JZ: lower("typed-or-cell-control", "control",
    "typed-or-cell-control", "typed-or-cell-control"),
  CALL: controlBoth, CLOSURE: cellFn, APPLY: cellFn,
  MAPAPPLY: cellFn, ADDR: cellFn, FORCE: cellIo,
  SITE: cellFn, ISFN: cellFn, CHECKFN: cellFn,
  // snir-typed-foldop-int: on the direct targets a
  // [Int ~Int]-seated FOLDOP with op +,-,* lowers to
  // the typed loop helper foldop_int_cell (lodging tag
  // guard, Cell fallback); every other seat/op keeps
  // foldop_cell. The LLVM comparison route stays Cell.
  FOLDOP: lower("typed-or-cell", "cell", "typed-or-cell"),
  PFCMP: cellFn, ROWSTEP: cellFn,
  ROWFINISH: cellFn, XORVAL: typedArith, PRODUCT: cellFn,
  RET: controlBoth, HALT: controlBoth,
};

/** Mutual relation of the 35 Cell-helper words (FOLDOP
 *  included as its Cell fallback foldop_cell; its typed
 *  Int seat lowers direct-only to foldop_int_cell, and
 *  DIV/MOD/NEG/XORVAL as their Cell-seat fallback since
 *  区切り4b typed their Int seats, see SNIR_LOWERING)
 *  (all
 *  landed on AArch64 2026-12-26, measured: the arena
 *  bundle of 4, the seq bundle of 6, the range bundle
 *  of 7, the arith bundle of 4, the fn bundle of 12
 *  and the io bundle of 2):
 *  every one lowers on
 *  both x64 and LLVM through a Cell helper of the same
 *  name, with the same discriminator argument where one
 *  exists (list tag, arith code, slice mode). The seat
 *  effect is the word's SNIR_WORDS row, shared by all
 *  targets; what a new target generates is the helper
 *  bodies, bundle by bundle in dependency order --
 *  arena (alloc only), seq (sequence read), range
 *  (range/slice machinery), arith (Cell arithmetic),
 *  fn (closure/apply machinery), io (print/stdin).
 *  35 words share 29 helpers: list_new serves
 *  NIL/LIST/STRMAKE, arith_cell DIV/MOD, slice_cell
 *  SLICE/GETONE/SPREAD/MAT. Only the needed target's
 *  bodies are emitted, and on AArch64 only when a word
 *  of the bundle is used; the relation itself is the
 *  proof-shaped object the targets are generated from.
 *  emitAarch64 names this relation in its refusal, so
 *  the open seat says which bundle closes it. */
export type SnirCellBundle =
  "arena" | "seq" | "range" | "arith" | "fn" | "io";
export interface SnirCellRelation {
  helper: string; // same name on x64 and LLVM today
  arg: string; // discriminator / operand the helper takes
  bundle: SnirCellBundle;
}
const rel = (
  helper: string, arg: string, bundle: SnirCellBundle,
): SnirCellRelation => ({ helper, arg, bundle });
export const SNIR_CELL_RELATION: Record<string, SnirCellRelation> = {
  NIL: rel("list_new", "n=0,tag=2", "arena"),
  LIST: rel("list_new", "n=operand,tag=2", "arena"),
  STRMAKE: rel("list_new", "n=operand,tag=4", "arena"),
  STRUCT: rel("struct_new", "n=operand", "arena"),
  HEAD: rel("head_cell", "none", "seq"),
  TAIL: rel("tail_cell", "none", "seq"),
  EMPTY: rel("empty_cell", "none", "seq"),
  BOUNDARY: rel("boundary_cell", "none", "seq"),
  GETFIELD: rel("getfield_cell", "id=operand", "seq"),
  PGET: rel("pget_cell", "id=operand", "seq"),
  RANGE: rel("range_new", "op=operand", "range"),
  GET: rel("get_cell", "none", "range"),
  REST: rel("rest_cell", "n=operand", "range"),
  SLICE: rel("slice_cell", "mode=0", "range"),
  GETONE: rel("slice_cell", "mode=1", "range"),
  SPREAD: rel("slice_cell", "mode=2", "range"),
  MAT: rel("slice_cell", "mode=3", "range"),
  DIV: rel("arith_cell", "code=5", "arith"),
  MOD: rel("arith_cell", "code=8", "arith"),
  NEG: rel("neg_cell", "none", "arith"),
  XORVAL: rel("xorval_cell", "none", "arith"),
  CLOSURE: rel("closure_new", "code-id,captures", "fn"),
  APPLY: rel("apply_cell", "n=operand", "fn"),
  MAPAPPLY: rel("mapapply_cell", "none", "fn"),
  ADDR: rel("addr_cell", "none", "fn"),
  SITE: rel("site_cell", "none", "fn"),
  ISFN: rel("isfn_cell", "none", "fn"),
  CHECKFN: rel("checkfn_cell", "id-code,void-code", "fn"),
  FOLDOP: rel("foldop_cell", "op=operand", "fn"),
  PFCMP: rel("pfcmp_cell", "op=operand", "fn"),
  ROWSTEP: rel("rowstep_cell", "n=operand", "fn"),
  ROWFINISH: rel("rowfinish_cell", "n=operand", "fn"),
  PRODUCT: rel("product_cell", "n=operand", "fn"),
  EMIT: rel("emit_cell", "none", "io"),
  FORCE: rel("force_cell", "none", "io"),
};

type Mode = "typed" | "cell" | "na";

interface Annotated {
  word: Word;
  mode: Mode;
  kind?: "int" | "float"; // typed arith/comparison payload kind
  // snir-maybe-int-arith: which operand seats are
  // MaybeInt ("a" left / sole JZ operand, "b" right,
  // "ab" both). Present on a typed word exactly when
  // the inline present check stands; absent means both
  // seats are present-certain and no tag is read.
  maybe?: "a" | "b" | "ab";
  // snir-typed-divmod-neg-xorval: which XORVAL operand
  // seats are known Void ("a" left, "b" right, "ab"
  // both). A Void side's tag is already carried by the
  // seat, so the lowering copies the other side (or
  // answers Void) without reading it; absent on a typed
  // XORVAL means both sides are Int/MaybeInt and the
  // tag comparison stands.
  voidSeats?: "a" | "b" | "ab";
  // float-seat: the operand seats of a typed Float
  // binary word (arithmetic / comparison / DIV /
  // MOD / known-!_ survival), so each target's
  // lowering reads which side converts from Int/Char
  // by value, which side's tag stands proven in the
  // result slot, and whether == is kind-strict
  // across a mixed pair -- the seat pair is the
  // claim, never re-derived from tags at runtime.
  operandSeats?: [SeatX, SeatX];
  // named-compose-direct: on an APPLY word whose head
  // seat is a compose bound claim meeting the firing
  // reading (see EmitResult), the flattened named
  // stages in written order. The emitter drops the
  // compose closure cell under the argument and calls
  // each stage label directly instead of apply_cell.
  // Absent on every declined site, where apply_cell
  // stands with the same value.
  directStages?: string[];
  // struct-key-param: on a GETFIELD/PGET word whose
  // struct seat is an ordered key claim, the pair
  // slot the projection reads directly (index into
  // the runtime pair sequence, maybeStruct where the
  // structure itself may be !_ and the tag check
  // stands), or the proven absent seat (the !_ is
  // written, no read at all). Absent on every
  // unordered or unclaimed site, where the field-id
  // search helper stands with the same value.
  fieldSlot?: { index: number; maybeStruct: boolean } |
    { absent: true };
  // Seat of the stack top after this word, recorded so
  // the distributive factor pass (区切りD1) can judge
  // its candidates in this same seat simulation instead
  // of mirroring the seat rules a second time. Absent
  // when the stack stands empty after the word.
  seat?: SeatX;
}

// Seat simulation over one stream. Branch joins widen to Cell
// when the two sides disagree; a word after RET/HALT is only
// reachable through a recorded JZ target snapshot.
const MAYBE_OF: Record<string, SeatX> = {
  Int: "MaybeInt", Float: "MaybeFloat", Char: "MaybeChar",
  Str: "MaybeStr", Struct: "MaybeStruct", Range: "MaybeRange",
  "[Int ~Int]": "Maybe<[Int ~Int]>",
  "[Float ~Float]": "Maybe<[Float ~Float]>",
  "[Char ~Char]": "Maybe<[Char ~Char]>",
  "[[Int]]": "Maybe<[[Int]]>",
  Fn: "MaybeFn", Addr: "MaybeAddr", Place: "MaybePlace",
};
const BASE_OF: Record<string, SeatX> = {
  MaybeInt: "Int", MaybeFloat: "Float", MaybeChar: "Char",
  MaybeStr: "Str", MaybeStruct: "Struct", MaybeRange: "Range",
  "Maybe<[Int ~Int]>": "[Int ~Int]",
  "Maybe<[Float ~Float]>": "[Float ~Float]",
  "Maybe<[Char ~Char]>": "[Char ~Char]",
  "Maybe<[[Int]]>": "[[Int]]",
  MaybeFn: "Fn", MaybeAddr: "Addr",
  MaybePlace: "Place",
};
const isMaybe = (s: SeatX): boolean =>
  s in BASE_OF || s.startsWith("Maybe<") ||
  s.startsWith("MaybeStruct{");
// Struct key claim parsing (name-as-seat-claim /
// struct-key-param): fields split at top-level
// separators, name at the first colon; a nested claim
// seat carries its own braces. Semicolons spell the
// ordered claim (the claim order is the runtime pair
// order, every pair accounted -- a present seat, a
// Void absent seat, or a Cell placeholder; a single
// ordered field keeps its trailing semicolon so the
// order claim is never guessed from one field).
// Commas spell the unordered claim (name to seat, the
// projection searches). Exact: no unaccounted pair
// stands, so any other name is proven absent. Open
// (`*` in the unordered seat): an unaccounted pair
// may stand, so absence is proven only for
// definition-named tags, whose completeness the claim
// construction checked. An ordered claim is exact by
// construction; the fields map keeps claim order.
interface StructClaim {
  maybe: boolean;
  fields: Map<string, SeatX>;
  exact: boolean;
  ordered: boolean;
}
const parseStructClaim = (s: SeatX): StructClaim | undefined => {
  const maybe = s.startsWith("MaybeStruct{");
  if (!maybe && !s.startsWith("Struct{")) return undefined;
  const body = s.slice(maybe ? 12 : 7, -1);
  const fields = new Map<string, SeatX>();
  let depth = 0; let start = 0;
  const parts: string[] = [];
  const seps: string[] = [];
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "{" || c === "[" || c === "<") depth++;
    else if (c === "}" || c === "]" || (c === ">" && body[i + 1] !== "=")) depth--;
    else if ((c === "," || c === ";") && depth === 0) {
      parts.push(body.slice(start, i)); seps.push(c);
      start = i + 1;
    }
  }
  if (body.length > 0) parts.push(body.slice(start));
  // Ordered exactly where every separator is a
  // semicolon and at least one stands (the trailing
  // semicolon of a single ordered field leaves an
  // empty last part).
  const ordered = seps.length > 0 &&
    seps.every((c) => c === ";");
  let exact = true;
  for (const part of parts) {
    if (part === "") continue;
    if (part === "*") { exact = false; continue; }
    const cut = part.indexOf(":");
    if (cut <= 0) return undefined;
    fields.set(part.slice(0, cut), part.slice(cut + 1) as SeatX);
  }
  if (ordered && !exact) return undefined;
  return { maybe, fields, exact, ordered };
};
const structClaimSeat = (
  fields: Map<string, SeatX>, maybe = false, exact = true,
  ordered = false,
): SeatX => {
  const entries = [...fields]
    .map(([name, seat]) => `${name}:${seat}`);
  // An ordered claim accounts every pair, so it is
  // exact; an open row stands unordered with its `*`.
  const body = ordered && exact
    ? entries.join(";") + (entries.length <= 1 ? ";" : "")
    : entries.concat(exact ? [] : ["*"]).join(",");
  return `${maybe ? "MaybeStruct" : "Struct"}{${body}}` as SeatX;
};
// Exactness of a claim row: ordered accounts every
// pair, unordered exact states no unaccounted pair.
const structClaimExact = (c: StructClaim): boolean =>
  c.ordered || c.exact;
const identityName = (s: SeatX): string | undefined => {
  if (!s.startsWith("Fn:")) return undefined;
  const body = s.slice(3);
  const cut = body.indexOf("<");
  return cut < 0 ? body : body.slice(0, cut);
};
// Seat claim transport (seat-claim-transport): a
// partial application's identity seat carries the
// seats already bound, `Fn:add2<Int;[Int ~Int]@>=2>`,
// bound seats split at top-level semicolons (a nested
// claim or a struct claim carries its own separators
// inside its brackets). The unbound identity
// `Fn:add2` is the empty claim. Joining two claims of
// one definition at the same bound count joins the
// bound seats one by one and keeps the name; claims
// at different bound counts, or beside a plain Fn,
// widen to Fn and the identity is lost (an escape,
// recorded by the annotate widen wrapper).
interface FnClaim { name: string; bound: SeatX[] }
const parseFnClaim = (s: SeatX): FnClaim | undefined => {
  const name = identityName(s);
  if (name === undefined) return undefined;
  const body = s.slice(3 + name.length);
  if (body === "") return { name, bound: [] };
  if (!body.startsWith("<") || !body.endsWith(">")) {
    return undefined;
  }
  const inner = body.slice(1, -1);
  if (inner === "") return { name, bound: [] };
  const bound: SeatX[] = [];
  let depth = 0; let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c === "<" || c === "{" || c === "[") depth++;
    else if ((c === ">" && inner[i + 1] !== "=") || c === "}" || c === "]") depth--;
    else if (c === ";" && depth === 0) {
      bound.push(inner.slice(start, i) as SeatX);
      start = i + 1;
    }
  }
  bound.push(inner.slice(start) as SeatX);
  return { name, bound };
};
const fnClaimSeat = (name: string, bound: SeatX[]): SeatX =>
  (bound.length === 0 ? `Fn:${name}`
    : `Fn:${name}<${bound.join(";")}>`) as SeatX;
// Identities a seat claim carries (escape-claim): the
// identity itself and any identity nested in its
// bound row, a sequence element, product factors, a
// cons head/tail, or struct claim fields. A claim
// consumed at a seat that does not preserve the
// identity is an escape for that definition exactly
// as consuming the bare identity is: the closure can
// still be applied downstream at seats no candidate
// names. Defined after the claim parsers below;
// seatIdentities is the one reader.
const capEscapeLog: string[] = [];
// Length seats (区切り4c): a vessel base with an exact
// length (`@=n`) or a lower bound (`@>=n`), present or
// Maybe. The plain vessel seat is the same reading at
// lower bound 0 with no exact length. baseSeat strips
// the annotation (and the Maybe) to the plain base, so
// every kind check written before 4c reads a length
// seat as its vessel kind; the words that spend the
// length parse it back with parseVessel.
interface VesselSeat {
  base: VesselBase;
  maybe: boolean;
  min: number;
  exact?: number;
}
const VESSEL_BASES: VesselBase[] = [
  "[Int ~Int]", "[Float ~Float]", "[Char ~Char]",
  "[[Int]]", "Str",
];
const parseVessel = (s: SeatX): VesselSeat | undefined => {
  let body: string = s;
  let maybe = false;
  if (body.startsWith("Maybe<") && body.endsWith(">")) {
    maybe = true;
    body = body.slice(6, -1);
  }
  for (const base of VESSEL_BASES) {
    if (body === base) return { base, maybe, min: 0 };
    if (body.startsWith(`${base}@=`)) {
      const n = Number(body.slice(base.length + 2));
      return { base, maybe, min: n, exact: n };
    }
    if (body.startsWith(`${base}@>=`)) {
      return { base, maybe, min: Number(body.slice(base.length + 3)) };
    }
  }
  return undefined;
};
const vesselSeat = (
  base: VesselBase, min: number, exact?: number,
  maybe = false,
): SeatX => {
  const body = exact !== undefined ? `${base}@=${exact}`
    : min >= 1 ? `${base}@>=${min}` : base;
  return (maybe ? `Maybe<${body}>` : body) as SeatX;
};
// Char sequence claim (list-string-entry): the join
// of a Str seat and a char-vessel seat, length bound
// carried the vessel way. parseCharSeq reads the
// claim itself; charSeqOf reads every seat whose
// value is a char sequence of a stated length --
// the claim, a Str vessel, a [Char ~Char] vessel,
// or a product of Char factors -- with its kind, so
// the join can tell a same-kind vessel join (which
// keeps its vessel seat) from the cross-kind join
// the claim states.
interface CharSeqSeat {
  maybe: boolean;
  min: number;
  exact?: number;
}
const parseCharSeq = (s: SeatX): CharSeqSeat | undefined => {
  let body: string = s;
  let maybe = false;
  if (body.startsWith("Maybe<") && body.endsWith(">")) {
    maybe = true;
    body = body.slice(6, -1);
  }
  if (body === "CharSeq") return { maybe, min: 0 };
  if (body.startsWith("CharSeq@=")) {
    const n = Number(body.slice(9));
    return { maybe, min: n, exact: n };
  }
  if (body.startsWith("CharSeq@>=")) {
    return { maybe, min: Number(body.slice(10)) };
  }
  return undefined;
};
const charSeqSeat = (
  min: number, exact?: number, maybe = false,
): SeatX => {
  const body = exact !== undefined ? `CharSeq@=${exact}`
    : min >= 1 ? `CharSeq@>=${min}` : "CharSeq";
  return (maybe ? `Maybe<${body}>` : body) as SeatX;
};
// Product / nested-vessel claims (product-claim-
// vocab): a product claim `[A B ...]` states exact
// arity and a present seat per factor; a sequence
// claim `[E ~E]@>=n` is the vessel reading whose
// element seat E is itself a claim (a vessel with
// its inner bound, a product, a struct claim). The
// spelling is the proposition literal's birth
// spelling, so the pin seat and the internal seat
// are one vocabulary. A factor/element seat must be
// present-certain and claimable -- Int/Float/Char/
// Str/Struct/Range, a vessel seat, a struct claim,
// or a nested product/sequence claim. A Maybe, Cell,
// Bottom, Void, Fn, Addr or Place factor declines
// the claim whole: the product collapse drops !_
// factors (one standing factor stands alone, whole-
// function factors void together), so a maybe
// factor's product is a factor/vessel union with no
// seat here, named at the construction site.
interface ProductClaim {
  maybe: boolean;
  factors: SeatX[];
}
interface SeqClaim {
  maybe: boolean;
  elem: SeatX;
  min: number;
  exact?: number;
}
const splitTopSpaces = (body: string): string[] => {
  const parts: string[] = [];
  let depth = 0; let start = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "[" || c === "{" || c === "<") depth++;
    else if (c === "]" || c === "}" || (c === ">" && body[i + 1] !== "=")) depth--;
    else if (c === " " && depth === 0) {
      parts.push(body.slice(start, i)); start = i + 1;
    }
  }
  if (body.length > 0) parts.push(body.slice(start));
  return parts;
};
// Seat spelling parse/join memo (cons-claim): a
// nested claim's parse reads its head/tail/factor
// seats recursively, and a join reads its sub-joins
// -- unmemoized, a deep cons/product nesting in the
// selfhost bundles re-parses exponentially. The
// seat spelling is the whole input, so the cache
// is exact.
const claimableCache = new Map<SeatX, boolean>();
const claimablePresent = (s: SeatX): boolean => {
  const hit = claimableCache.get(s);
  if (hit !== undefined) return hit;
  const result = claimablePresentRaw(s);
  claimableCache.set(s, result);
  return result;
};
const claimablePresentRaw = (s: SeatX): boolean => {
  if (s === "Int" || s === "Float" || s === "Char" ||
      s === "Struct" || s === "Range") return true;
  // An identity claim (escape-claim) is a present
  // claim seat: a row/product/cons claim may carry
  // it as an element/factor/head, the snapshot the
  // definition moment fixed. Consuming such a claim
  // at a seat that drops the identity records the
  // escape (see noteEscapeSeat); the claim itself
  // states the name and bound row uniquely.
  if (identityName(s) !== undefined) return true;
  if (parseVessel(s) || parseStructClaim(s) ||
      parseCharSeq(s)) return true;
  const p = parseProductClaim(s);
  if (p) return !p.maybe;
  const q = parseSeqClaim(s);
  if (q) return !q.maybe;
  const c = parseConsClaim(s);
  return c !== undefined && !c.maybe;
};
const parseProductClaim = (
  s: SeatX,
): ProductClaim | undefined => {
  let body: string = s;
  let maybe = false;
  if (body.startsWith("Maybe<") && body.endsWith(">")) {
    maybe = true;
    body = body.slice(6, -1);
  }
  if (!body.startsWith("[") || !body.endsWith("]")) {
    return undefined;
  }
  if (parseVessel(body as SeatX)) return undefined;
  const parts = splitTopSpaces(body.slice(1, -1));
  if (parts.length === 0 ||
      parts.some((p) => p.startsWith("~"))) {
    return undefined;
  }
  const factors = parts as SeatX[];
  if (!factors.every(claimablePresent)) return undefined;
  return { maybe, factors };
};
const parseSeqClaim = (s: SeatX): SeqClaim | undefined => {
  let body: string = s;
  let maybe = false;
  if (body.startsWith("Maybe<") && body.endsWith(">")) {
    maybe = true;
    body = body.slice(6, -1);
  }
  let min = 0;
  let exact: number | undefined;
  const ann = /^(\[.*\])@(>=|=)(\d+)$/u.exec(body);
  if (ann !== null) {
    body = ann[1] as string;
    const n = Number(ann[3]);
    min = n;
    if (ann[2] === "=") exact = n;
  }
  if (!body.startsWith("[") || !body.endsWith("]")) {
    return undefined;
  }
  const parts = splitTopSpaces(body.slice(1, -1));
  if (parts.length !== 2 ||
      parts[1] !== `~${parts[0]}`) return undefined;
  const elem = parts[0] as SeatX;
  // A scalar element is the plain vessel base's own
  // spelling ([Int ~Int] and kin, parseVessel's).
  if (elem === "Int" || elem === "Float" ||
      elem === "Char") return undefined;
  if (!claimablePresent(elem)) return undefined;
  return exact !== undefined
    ? { maybe, elem, min, exact }
    : { maybe, elem, min };
};
const productSeat = (
  factors: SeatX[], maybe = false,
): SeatX => {
  const body = `[${factors.join(" ")}]`;
  if (body.length > 256) {
    for (const f of factors) {
      capEscapeLog.push(...seatIdentities(f));
    }
    return "Cell";
  }
  return (maybe ? `Maybe<${body}>` : body) as SeatX;
};
const seqClaimSeat = (
  elem: SeatX, min: number, exact?: number,
  maybe = false,
): SeatX => {
  // Normalize to the plain vessel base where the
  // element seat is the base's own: [Int ~Int] and
  // [[Int]] keep their established spellings.
  if (elem === "Int" || elem === "Float" ||
      elem === "Char") {
    return vesselSeat(
      `[${elem} ~${elem}]` as VesselBase, min, exact,
      maybe);
  }
  if (elem === "[Int ~Int]") {
    return vesselSeat("[[Int]]", min, exact, maybe);
  }
  const body = `[${elem} ~${elem}]` +
    (exact !== undefined ? `@=${exact}`
      : min >= 1 ? `@>=${min}` : "");
  if (body.length > 256) {
    capEscapeLog.push(...seatIdentities(elem));
    return "Cell";
  }
  return (maybe ? `Maybe<${body}>` : body) as SeatX;
};
// Cons claim (cons-claim): `[A ~B]`, head factor
// seat A beside tail vessel claim B. The value is
// the head factor alone -- the length-1 collapse,
// [x] standing as x -- or a vessel whose first
// element seats A and whose rest seats B. The tail
// is a vessel reading (a vessel base, a sequence
// claim, an exact product claim, or a cons claim
// where a tail join itself collapsed); a scalar
// tail is the sequence claim's spelling, not this
// one, and a bound annotation on a cons claim
// states nothing the tail bound does not, so it
// declines to the Cell mouth in pin vocabulary.
interface ConsClaim {
  maybe: boolean;
  head: SeatX;
  tail: SeatX;
}
const tailClaimable = (s: SeatX): boolean =>
  claimablePresent(s) &&
  (parseVessel(s) !== undefined ||
   parseCharSeq(s) !== undefined ||
   parseSeqClaim(s) !== undefined ||
   parseProductClaim(s) !== undefined ||
   parseConsClaim(s) !== undefined);
const parseConsClaim = (
  s: SeatX,
): ConsClaim | undefined => {
  let body: string = s;
  let maybe = false;
  if (body.startsWith("Maybe<") && body.endsWith(">")) {
    maybe = true;
    body = body.slice(6, -1);
  }
  if (!body.startsWith("[") || !body.endsWith("]")) {
    return undefined;
  }
  const parts = splitTopSpaces(body.slice(1, -1));
  if (parts.length !== 2 ||
      !(parts[1] as string).startsWith("~")) {
    return undefined;
  }
  const head = parts[0] as SeatX;
  const tail = (parts[1] as string).slice(1) as SeatX;
  if (tail === head) return undefined;
  if (!claimablePresent(head) || !tailClaimable(tail)) {
    return undefined;
  }
  return { maybe, head, tail };
};
const consSeat = (
  head: SeatX, tail: SeatX, maybe = false,
): SeatX => {
  const body = `[${head} ~${tail}]`;
  if (body.length > 256) {
    capEscapeLog.push(
      ...seatIdentities(head), ...seatIdentities(tail));
    return "Cell";
  }
  return (maybe ? `Maybe<${body}>` : body) as SeatX;
};
// The element seat a tail vessel claim states: a
// vessel/sequence element, a product's factor join,
// a cons tail's own element join. Cell where the
// factors disagree in kind -- the dynamic-position
// decline names it at the consumption site.
const tailElemSeat = (tail: SeatX): SeatX => {
  if (parseCharSeq(tail)) return "Char";
  const vc = vesselClaimOf(tail);
  if (vc) return vc.elem;
  const p = parseProductClaim(tail);
  if (p) {
    return p.factors.reduce<SeatX>(
      (x, f) => widenSeat(x, f), "Bottom");
  }
  const c = parseConsClaim(tail);
  if (c) return consElemSeat(c);
  return "Cell";
};
// The one element seat a cons claim states where
// head and tail elements join; Cell where they do
// not (a Char head beside an Int tail has no one
// seat, and no guessed element stands).
const consElemSeat = (c: ConsClaim): SeatX =>
  widenSeat(c.head, tailElemSeat(c.tail));
// The cons reading of a seat, where one stands: a
// cons claim itself; a product by its first factor
// and the vessel of the rest; a vessel/sequence
// claim at lower bound 1+ by its element and the
// vessel one shorter; a present scalar/claim seat
// as the collapsed head alone beside an exact-0
// tail of its own element seat. A vessel at lower
// bound 0 may stand empty, so no head is stated
// and no cons reading stands; Fn/Addr/Place/Cell/
// Bottom/Void state no head factor either.
const consOf = (
  s: SeatX,
): ConsClaim | undefined => {
  const c = parseConsClaim(s);
  if (c) return c;
  const p = parseProductClaim(s);
  if (p) {
    const head = p.factors[0] as SeatX;
    const tail = p.factors.length === 1
      ? seqClaimSeat(head, 0, 0)
      : p.factors.length === 2
        ? seqClaimSeat(p.factors[1] as SeatX, 1, 1)
        : productSeat(p.factors.slice(1));
    return { maybe: p.maybe, head, tail };
  }
  const q = parseSeqClaim(s);
  if (q) {
    if (q.min < 1) return undefined;
    const exact = q.exact !== undefined
      ? q.exact - 1 : undefined;
    return {
      maybe: q.maybe, head: q.elem,
      tail: seqClaimSeat(q.elem, q.min - 1, exact),
    };
  }
  const v = parseVessel(s);
  if (v) {
    if (v.min < 1) return undefined;
    const exact = v.exact !== undefined
      ? v.exact - 1 : undefined;
    return {
      maybe: v.maybe, head: ELEM_OF_CLAIM[v.base],
      tail: vesselSeat(v.base, v.min - 1, exact),
    };
  }
  const cs = parseCharSeq(s);
  if (cs) {
    if (cs.min < 1) return undefined;
    const exact = cs.exact !== undefined
      ? cs.exact - 1 : undefined;
    return {
      maybe: cs.maybe, head: "Char",
      tail: charSeqSeat(cs.min - 1, exact),
    };
  }
  if (isMaybe(s)) {
    const inner = consOf(presentPartSeat(s));
    return inner ? { ...inner, maybe: true } : undefined;
  }
  if (claimablePresent(s)) {
    return {
      maybe: false, head: s, tail: seqClaimSeat(s, 0, 0),
    };
  }
  return undefined;
};
// The cons join: head beside head, tail beside
// tail, where both sides state a cons reading and
// at least one side is a vessel/product/sequence/
// cons claim -- two plain scalar seats disagreeing
// in kind (Int beside Float) state no collapse
// union and stay Cell, which also keeps the join
// from recursing on its own head pair. A head or
// tail join landing Maybe/Cell declines whole:
// the union then has no one seat, named at the
// join site by the caller's cell-join ledger.
const widenCons = (
  a: SeatX, b: SeatX,
): SeatX | undefined => {
  const vesselish = (s: SeatX): boolean =>
    parseVessel(s) !== undefined ||
    parseCharSeq(s) !== undefined ||
    parseSeqClaim(s) !== undefined ||
    parseProductClaim(s) !== undefined ||
    parseConsClaim(s) !== undefined ||
    (isMaybe(s) && vesselish(presentPartSeat(s)));
  if (!vesselish(a) && !vesselish(b)) return undefined;
  const ca = consOf(a);
  const cb = consOf(b);
  if (!ca || !cb) return undefined;
  const head = widenSeat(ca.head, cb.head);
  const tail = widenSeat(ca.tail, cb.tail);
  if (!claimablePresent(head) || !tailClaimable(tail)) {
    return undefined;
  }
  return consSeat(head, tail, ca.maybe || cb.maybe);
};
// The vessel reading of a seat, element seat stated:
// a plain vessel base, or a sequence claim whose
// element is a claim. Product claims are exact-arity
// factor rows, read separately.
interface VesselClaim {
  elem: SeatX;
  min: number;
  exact?: number;
  maybe: boolean;
}
const vesselClaimOf = (
  s: SeatX,
): VesselClaim | undefined => {
  const v = parseVessel(s);
  if (v) {
    return {
      elem: ELEM_OF_CLAIM[v.base], min: v.min,
      ...(v.exact !== undefined ? { exact: v.exact } : {}),
      maybe: v.maybe,
    };
  }
  const q = parseSeqClaim(s);
  if (q) {
    return {
      elem: q.elem, min: q.min,
      ...(q.exact !== undefined ? { exact: q.exact } : {}),
      maybe: q.maybe,
    };
  }
  return undefined;
};
const ELEM_OF_CLAIM: Record<VesselBase, SeatX> = {
  "[Int ~Int]": "Int", "[Float ~Float]": "Float",
  "[Char ~Char]": "Char", "[[Int]]": "[Int ~Int]",
  Str: "Char",
};
// The char-sequence reading of a seat
// (list-string-entry): the CharSeq claim, a Str
// vessel, a [Char ~Char] vessel, or a product of
// Char factors, each with its length and kind. The
// kind is what the join spends: same-kind sides
// keep their vessel/product seat, cross-kind sides
// (or a claim side) stand as CharSeq.
interface CharSeqOf extends CharSeqSeat {
  kind: "claim" | "str" | "vessel" | "product";
}
const charSeqOf = (s: SeatX): CharSeqOf | undefined => {
  const cs = parseCharSeq(s);
  if (cs) return { ...cs, kind: "claim" };
  const v = parseVessel(s);
  if (v && v.base === "Str") {
    return {
      maybe: v.maybe, min: v.min,
      ...(v.exact !== undefined ? { exact: v.exact } : {}),
      kind: "str",
    };
  }
  if (v && v.base === "[Char ~Char]") {
    return {
      maybe: v.maybe, min: v.min,
      ...(v.exact !== undefined ? { exact: v.exact } : {}),
      kind: "vessel",
    };
  }
  const p = parseProductClaim(s);
  if (p && p.factors.every((f) => f === "Char")) {
    return {
      maybe: p.maybe, min: p.factors.length,
      exact: p.factors.length, kind: "product",
    };
  }
  return undefined;
};
const isClaimSeat = (s: SeatX): boolean =>
  parseProductClaim(s) !== undefined ||
  parseSeqClaim(s) !== undefined ||
  parseConsClaim(s) !== undefined;
const seatIdentities = (s: SeatX): string[] => {
  const out: string[] = [];
  const walk = (x: SeatX): void => {
    const fn = parseFnClaim(x);
    if (fn) {
      out.push(fn.name);
      fn.bound.forEach(walk);
      return;
    }
    const q = parseSeqClaim(x);
    if (q) { walk(q.elem); return; }
    const p = parseProductClaim(x);
    if (p) { p.factors.forEach(walk); return; }
    const c = parseConsClaim(x);
    if (c) { walk(c.head); walk(c.tail); return; }
    const st = parseStructClaim(x);
    if (st) { for (const f of st.fields.values()) walk(f); }
  };
  walk(s);
  return out;
};
const baseSeat = (s: SeatX): SeatX => {
  if (identityName(s) !== undefined) return "Fn";
  if (parseStructClaim(s)) return "Struct";
  const v = parseVessel(s);
  if (v) return v.base;
  if (parseCharSeq(s)) return "CharSeq";
  const p = parseProductClaim(s);
  if (p) return productSeat(p.factors);
  const q = parseSeqClaim(s);
  if (q) return seqClaimSeat(q.elem, q.min, q.exact);
  const c = parseConsClaim(s);
  if (c) return consSeat(c.head, c.tail);
  return BASE_OF[s] ?? s;
};
// The present part of a seat, length kept: what an
// APPLY mouth actually receives when the argument
// stands (a !_ binds nothing there, 区切り4e).
const presentPartSeat = (s: SeatX): SeatX => {
  const claim = parseStructClaim(s);
  if (claim) return structClaimSeat(
    claim.fields, false, claim.exact, claim.ordered);
  const v = parseVessel(s);
  if (v) return vesselSeat(v.base, v.min, v.exact);
  const cs = parseCharSeq(s);
  if (cs) return charSeqSeat(cs.min, cs.exact);
  const p = parseProductClaim(s);
  if (p) return productSeat(p.factors);
  const q = parseSeqClaim(s);
  if (q) return seqClaimSeat(q.elem, q.min, q.exact);
  const c = parseConsClaim(s);
  if (c) return consSeat(c.head, c.tail);
  return baseSeat(s);
};
const maybeSeat = (s: SeatX): SeatX => {
  if (s === "Void" || s === "Bottom" || isMaybe(s)) return s;
  if (identityName(s) !== undefined) return "MaybeFn";
  const claim = parseStructClaim(s);
  if (claim) return structClaimSeat(
    claim.fields, true, claim.exact, claim.ordered);
  const v = parseVessel(s);
  if (v) return vesselSeat(v.base, v.min, v.exact, true);
  const cs = parseCharSeq(s);
  if (cs) return charSeqSeat(cs.min, cs.exact, true);
  const p = parseProductClaim(s);
  if (p) return productSeat(p.factors, true);
  const q = parseSeqClaim(s);
  if (q) return seqClaimSeat(q.elem, q.min, q.exact, true);
  const c = parseConsClaim(s);
  if (c) return consSeat(c.head, c.tail, true);
  return MAYBE_OF[s] ?? "Cell";
};
// Seat join: a proven kind joined with known void is the
// witness seat; two different Fn identities, or an
// identity joined with a plain Fn, widen to Fn (the
// identity is lost -- annotate records that as an escape
// for a synthetic definition). Two vessel seats of one
// base join at the smaller lower bound, exact only
// where both sides agree on the exact length; a Maybe
// side makes the join Maybe. The plain vessel seat is
// the top of its base, so a length seat joined with it
// stands plain -- and covered by it at a CALL mouth.
// Claim depth cap (cons-claim): a recursive cons
// builder's out seat nests one product/cons claim
// per fixed-point pass ([head, joinW ...] beside
// the pin out), doubling its spelling each pass
// past any pass cap. The cap is a widening jump,
// as the length accumulation is: past a spelling
// bound the claim widens to the same reading at
// claim depth 2 -- factors/head/tail capped
// recursively, and at depth 0 a product/cons/seq
// claim widens through its element join (a product
// to the exact-length sequence claim of its factor
// join, a cons to the cons claim of its element
// join), which still covers every value the deep
// claim covered. A capped seat that no longer
// states a claim (element join Cell) stands as
// Cell, named at the join site as before.
const capParts = (
  s: SeatX,
): { maybe: boolean; parts: string[]; bound?: string | undefined } | undefined => {
  let body: string = s;
  let maybe = false;
  if (body.startsWith("Maybe<") && body.endsWith(">")) {
    maybe = true;
    body = body.slice(6, -1);
  }
  let bound: string | undefined;
  const ann = /^(\[.*\])@((?:>=|=)\d+)$/u.exec(body);
  if (ann !== null) {
    body = ann[1] as string;
    bound = ann[2] as string;
  }
  if (!body.startsWith("[") || !body.endsWith("]")) {
    return undefined;
  }
  return {
    maybe, bound,
    parts: splitTopSpaces(body.slice(1, -1)),
  };
};
const elemJoinCap = (s: SeatX): SeatX => {
  const v = parseVessel(s);
  if (v) return ELEM_OF_CLAIM[v.base];
  const parsed = capParts(s);
  if (!parsed) return baseSeat(s);
  const { parts } = parsed;
  const joined = parts.length === 2 &&
      (parts[1] as string).startsWith("~")
    ? widenSeat(capSeat(parts[0] as SeatX, 0),
        tailElemCap((parts[1] as string).slice(1) as SeatX))
    : parts.reduce<SeatX>(
        (x, f) => widenSeat(x, capSeat(f as SeatX, 0)),
        "Bottom");
  // The element join itself caps at depth 0: a
  // cons beside a cons would otherwise re-nest the
  // claim the cap is widening away, and a recursive
  // cons list has no finite spelling in this
  // vocabulary -- past the bound the element seat
  // declines to Cell, named at the join site,
  // rather than stating a recursive claim unsoundly.
  if (joined.length > 160) {
    capEscapeLog.push(...seatIdentities(joined));
    return "Cell";
  }
  return joined;
};
const tailElemCap = (tail: SeatX): SeatX => {
  const vc = vesselClaimOf(tail);
  if (vc) return capSeat(vc.elem, 0);
  return elemJoinCap(tail);
};
const capSeat = (s: SeatX, depth: number): SeatX => {
  if (s.length <= 160) return s;
  const capped = capSeatRaw(s, depth);
  for (const name of seatIdentities(s)) {
    if (!seatIdentities(capped).includes(name)) {
      capEscapeLog.push(name);
    }
  }
  return capped;
};
const capSeatRaw = (s: SeatX, depth: number): SeatX => {
  const parsed = capParts(s);
  if (!parsed) {
    const claim = parseStructClaim(s);
    if (claim) return claim.maybe ? "MaybeStruct" : "Struct";
    if (baseSeat(s) === "Fn") {
      return isMaybe(s) ? "MaybeFn" : "Fn";
    }
    return s;
  }
  const { maybe, parts, bound } = parsed;
  const isConsShape = parts.length === 2 &&
    (parts[1] as string).startsWith("~") &&
    (parts[1] as string).slice(1) !== parts[0];
  const isSeqShape = parts.length === 2 &&
    (parts[1] as string) === `~${parts[0]}`;
  if (depth <= 0) {
    const elem = elemJoinCap(s);
    if (!claimablePresent(elem)) return "Cell";
    if (isConsShape) {
      return consSeat(elem, seqClaimSeat(elem, 0), maybe);
    }
    if (isSeqShape) {
      const min = bound?.startsWith(">=")
        ? Number(bound.slice(2)) : 0;
      const exact = bound?.startsWith("=")
        ? Number(bound.slice(1)) : undefined;
      return seqClaimSeat(elem, min, exact, maybe);
    }
    return seqClaimSeat(elem, parts.length,
      parts.length, maybe);
  }
  if (isConsShape) {
    const head = capSeat(parts[0] as SeatX, depth - 1);
    const tail = capSeat(
      (parts[1] as string).slice(1) as SeatX, depth - 1);
    return claimablePresent(head) && tailClaimable(tail)
      ? consSeat(head, tail, maybe) : "Cell";
  }
  if (isSeqShape) {
    const elem = capSeat(parts[0] as SeatX, depth - 1);
    if (!claimablePresent(elem)) return "Cell";
    const min = bound?.startsWith(">=")
      ? Number(bound.slice(2)) : 0;
    const exact = bound?.startsWith("=")
      ? Number(bound.slice(1)) : undefined;
    return seqClaimSeat(elem, min, exact, maybe);
  }
  const factors = parts.map(
    (f) => capSeat(f as SeatX, depth - 1));
  return factors.every(claimablePresent)
    ? productSeat(factors, maybe) : "Cell";
};
const widenCache = new Map<string, SeatX>();
const widenSeat = (a: SeatX, b: SeatX): SeatX => {
  const key = `${a}\0${b}`;
  const hit = widenCache.get(key);
  if (hit !== undefined) return hit;
  // Claim spelling cap at the join itself
  // (escape-claim): a recursive row-head claim
  // nests one seq/Fn claim per pass and the join
  // spelling doubles where the entry accumulation
  // cap never reads it (snapshot/RET/candidate
  // joins). Past the bound the claim widens to its
  // depth-2 reading, identities the cap drops
  // recorded as escapes, never a guessed seat.
  const raw = widenSeatRaw(a, b);
  const result = raw.length > 256 ? capSeat(raw, 2) : raw;
  widenCache.set(key, result);
  return result;
};
const widenSeatRaw = (a: SeatX, b: SeatX): SeatX => {
  if (a === "Bottom") return b;
  if (b === "Bottom") return a;
  if (a === b) return a;
  if (a === "Void") return maybeSeat(b);
  if (b === "Void") return maybeSeat(a);
  const ca = parseStructClaim(a);
  const cb = parseStructClaim(b);
  if (ca && cb) {
    // Two key claims join field by field
    // (struct-key-param). Ordered claims at one name
    // sequence join ordered: every pair stands at the
    // same slot on both sides, a Void absent seat
    // beside a present seat widening to the Maybe
    // seat at that slot. Any other join stands
    // unordered -- the pair order is not one order,
    // so the projection search stands -- and a field
    // only one side carries widens to its Maybe seat
    // where the other side is exact (proven absent
    // there: the union reading, name-tag-
    // exhaustiveness named at the join for tag names,
    // struct-key-param-shape-join for ordinary keys),
    // or to Cell where the other side is open (it may
    // carry that key at any seat, so even a Maybe
    // claim would be unsound; the Cell placeholder
    // keeps the name accounted and the projection
    // declines by name).
    const namesA = [...ca.fields.keys()];
    const namesB = [...cb.fields.keys()];
    const sameOrder = ca.ordered && cb.ordered &&
      namesA.length === namesB.length &&
      namesA.every((n, j) => n === namesB[j]);
    const fields = new Map<string, SeatX>();
    for (const name of new Set([...namesA, ...namesB])) {
      const fa = ca.fields.get(name);
      const fb = cb.fields.get(name);
      fields.set(name, fa !== undefined && fb !== undefined
        ? widenSeat(fa, fb)
        : fa !== undefined
          ? structClaimExact(cb) ? maybeSeat(fa) : "Cell"
          : structClaimExact(ca) ? maybeSeat(fb as SeatX)
          : "Cell");
    }
    return structClaimSeat(fields, ca.maybe || cb.maybe,
      structClaimExact(ca) && structClaimExact(cb),
      sameOrder);
  }
  if (ca || cb) {
    // A claim joined with a plain Struct seat drops:
    // the plain side may carry the tag field at any
    // seat, so claiming even a Maybe field would be
    // unsound. The projection site names the bias.
    const other = ca ? b : a;
    if (baseSeat(other) === "Struct") {
      return isMaybe(a) || isMaybe(b)
        ? "MaybeStruct" : "Struct";
    }
    // A name claim as a cons head factor joins a
    // cons claim head beside head (cons-claim).
    return widenCons(a, b) ?? "Cell";
  }
  // Char sequence join (list-string-entry): a Str
  // beside a char vessel or a Char product, or a
  // CharSeq claim beside any char-sequence seat,
  // stands as CharSeq at the smaller length bound
  // -- the traversing entry keeps its Char element
  // seat and length instead of widening to Cell.
  // Same-kind vessel/product joins keep their
  // established seats below. A plain CharSeq beside
  // a Char cons claim (a slice result fed back to
  // the mouth) stands as the Maybe cons claim: the
  // empty sequence is the absent side, a nonempty
  // one the vessel reading, the cons side itself.
  {
    const csa = charSeqOf(a);
    const csb = charSeqOf(b);
    if (csa && csb &&
        (csa.kind === "claim" || csb.kind === "claim" ||
         csa.kind === "str" || csb.kind === "str") &&
        !(csa.kind === "str" && csb.kind === "str")) {
      const exact = csa.exact !== undefined &&
          csa.exact === csb.exact ? csa.exact : undefined;
      return charSeqSeat(Math.min(csa.min, csb.min),
        exact, csa.maybe || csb.maybe);
    }
    const csSide = csa?.kind === "claim" ? csa
      : csb?.kind === "claim" ? csb : undefined;
    const consSide = parseConsClaim(a) ?? parseConsClaim(b);
    if (csSide && consSide && csSide.min < 1 &&
        consElemSeat(consSide) === "Char") {
      return maybeSeat(consSeat("Char", "CharSeq"));
    }
  }
  // Cons claim join (cons-claim): a cons side joins
  // head beside head and tail beside tail through
  // the other side's cons reading -- a product
  // candidate [head, tail] beside a vessel pin, a
  // scalar beside a vessel factor. Where the head
  // or tail join has no one seat the union declines
  // to Cell, named at the join site.
  if (parseConsClaim(a) || parseConsClaim(b)) {
    return widenCons(a, b) ?? "Cell";
  }
  const va = parseVessel(a);
  const vb = parseVessel(b);
  if (va && vb && va.base === vb.base) {
    const exact = va.exact !== undefined &&
        va.exact === vb.exact ? va.exact : undefined;
    return vesselSeat(va.base, Math.min(va.min, vb.min),
      exact, va.maybe || vb.maybe);
  }
  // Product / sequence claim joins (product-claim-
  // vocab): factor by factor at one arity; at
  // differing arity, or beside a vessel/sequence
  // claim, through the common element seat where
  // every factor stands under it -- the product's
  // exact length then bounds the join below. A
  // factor join that lands Maybe/Cell (a !_ factor
  // collapses the product to its standing factor,
  // a kind disagreement has no common seat) falls
  // to Cell, named at the join site, never a guessed
  // factor row.
  const pa = parseProductClaim(a);
  const pb = parseProductClaim(b);
  if (pa && pb) {
    const maybe = pa.maybe || pb.maybe;
    if (pa.factors.length === pb.factors.length) {
      const factors = pa.factors.map(
        (f, j) => widenSeat(f, pb.factors[j] as SeatX));
      if (factors.every(claimablePresent)) {
        return productSeat(factors, maybe);
      }
      // A factor join with no present seat may still
      // stand as a cons head/tail join (cons-claim):
      // [vessel Int] beside [Int Int] heads to the
      // collapse union, not to Cell.
      return widenCons(a, b) ?? "Cell";
    }
    const elem = [...pa.factors, ...pb.factors]
      .reduce<SeatX>((x, f) => widenSeat(x, f), "Bottom");
    if (!claimablePresent(elem)) {
      return widenCons(a, b) ?? "Cell";
    }
    return seqClaimSeat(elem,
      Math.min(pa.factors.length, pb.factors.length),
      undefined, maybe);
  }
  if (pa || pb) {
    const p = (pa ?? pb) as ProductClaim;
    const other = pa ? b : a;
    const vc = vesselClaimOf(other);
    if (!vc) return widenCons(a, b) ?? "Cell";
    const elem = p.factors.reduce<SeatX>(
      (x, f) => widenSeat(x, f), vc.elem);
    if (!claimablePresent(elem)) {
      return widenCons(a, b) ?? "Cell";
    }
    // A vessel candidate at the product's exact
    // length whose element seat each factor already
    // states ([Int Int] beside [Int ~Int]@=2) is the
    // product claim itself: the join keeps the
    // factor row. A factor stronger than the element
    // seat (an inner bound the vessel side does not
    // state) joins through the element seat below,
    // the inner bound honestly dropped.
    if (vc.exact === p.factors.length &&
        p.factors.every((f) =>
          widenSeat(f, vc.elem) === f)) {
      return productSeat(p.factors, p.maybe || vc.maybe);
    }
    const exact = vc.exact !== undefined &&
        vc.exact === p.factors.length
      ? vc.exact : undefined;
    return seqClaimSeat(elem,
      Math.min(p.factors.length, vc.min), exact,
      p.maybe || vc.maybe);
  }
  const qa = parseSeqClaim(a);
  const qb = parseSeqClaim(b);
  if (qa || qb) {
    const ca2 = vesselClaimOf(a);
    const cb2 = vesselClaimOf(b);
    if (!ca2 || !cb2) return widenCons(a, b) ?? "Cell";
    const elem = widenSeat(ca2.elem, cb2.elem);
    if (!claimablePresent(elem)) {
      return widenCons(a, b) ?? "Cell";
    }
    const exact = ca2.exact !== undefined &&
        ca2.exact === cb2.exact ? ca2.exact : undefined;
    return seqClaimSeat(elem,
      Math.min(ca2.min, cb2.min), exact,
      ca2.maybe || cb2.maybe);
  }
  if (isMaybe(a) && baseSeat(a) === baseSeat(b)) return a;
  if (isMaybe(b) && baseSeat(b) === baseSeat(a)) return b;
  const fa = parseFnClaim(a);
  const fb = parseFnClaim(b);
  if (fa && fb && fa.name === fb.name &&
      fa.bound.length === fb.bound.length) {
    return fnClaimSeat(fa.name, fa.bound.map(
      (seat, j) => widenSeat(seat, fb.bound[j] as SeatX)));
  }
  if (baseSeat(a) === "Fn" && baseSeat(b) === "Fn") return "Fn";
  // The collapse union (cons-claim): a scalar head
  // beside a vessel factor, a cons candidate beside
  // a vessel pin -- where both sides state a cons
  // reading and head/tail joins stand, the cons
  // claim is the join; everywhere else Cell stands,
  // named at the join site.
  return widenCons(a, b) ?? "Cell";
};
// The entry fixed point's monotone accumulation
// (区切り4e) with a length widening (区切り4c): a
// recursive REST chain fed an exact length would
// otherwise walk the lower bound down one step per
// pass (@=64, @>=63, @>=62, ...) past the pass cap
// into an unsettled decline. Where a lower-bound seat
// would drop again, the accumulation jumps to the
// bound the chain is heading for -- @>=1 while a
// present element still stands, the plain seat after
// -- which is still an upper bound of every candidate
// the chain produces, so the settled seat covers its
// sites exactly as the precise join would.
const widenAccum = (oldSeat: SeatX, next: SeatX): SeatX => {
  const result = widenAccumRaw(oldSeat, next);
  return result.length > 256 ? capSeat(result, 2) : result;
};
const widenAccumRaw = (oldSeat: SeatX, next: SeatX): SeatX => {
  const joined = widenSeat(oldSeat, next);
  const vo = parseVessel(oldSeat);
  const vj = parseVessel(joined);
  if (vo && vj && vo.base === vj.base &&
      vo.exact === undefined && vj.exact === undefined &&
      vj.min < vo.min) {
    return vesselSeat(vj.base, vj.min >= 1 ? 1 : 0,
      undefined, vj.maybe);
  }
  // The same accumulation inside a claim
  // (product-claim-vocab): a recursive candidate
  // walking a factor's or element's length bound
  // down one step per pass jumps to the bound the
  // chain heads for, factor by factor, so the entry
  // fixed point settles at a seat still covering
  // every candidate the chain produces.
  const po = parseProductClaim(oldSeat);
  const pj = parseProductClaim(joined);
  if (po && pj && po.factors.length === pj.factors.length) {
    const factors = po.factors.map(
      (f, j) => widenAccum(f, pj.factors[j] as SeatX));
    if (factors.every(claimablePresent)) {
      return productSeat(factors, pj.maybe);
    }
    return joined;
  }
  // The same length accumulation at a CharSeq entry
  // (list-string-entry): a recursive tail/rest chain
  // over a char sequence walks the bound down one
  // step per pass and jumps to the bound it heads
  // for, as a vessel chain does.
  const cso = parseCharSeq(oldSeat);
  const csj = parseCharSeq(joined);
  if (cso && csj && cso.exact === undefined &&
      csj.exact === undefined && csj.min < cso.min) {
    return charSeqSeat(csj.min >= 1 ? 1 : 0,
      undefined, csj.maybe);
  }
  const qo = parseSeqClaim(oldSeat);
  const qj = parseSeqClaim(joined);
  if (qo && qj) {
    const elem = widenAccum(qo.elem, qj.elem);
    const min = qo.exact === undefined &&
        qj.exact === undefined && qj.min < qo.min
      ? (qj.min >= 1 ? 1 : 0) : qj.min;
    if (claimablePresent(elem)) {
      return seqClaimSeat(elem, min, qj.exact, qj.maybe);
    }
  }
  // The same accumulation inside a cons claim
  // (cons-claim): head and tail bounds walk down
  // through widenAccum, so a recursive cons chain
  // settles at the bound it heads for instead of
  // nesting one claim per pass.
  const co = parseConsClaim(oldSeat);
  const cj = parseConsClaim(joined);
  if (co && cj) {
    const head = widenAccum(co.head, cj.head);
    const tail = widenAccum(co.tail, cj.tail);
    if (claimablePresent(head) && tailClaimable(tail)) {
      return consSeat(head, tail, cj.maybe);
    }
  }
  return joined;
};
const NUMERIC = new Set<SeatX>(["Int", "Float", "Char"]);
const VESSEL = new Set<SeatX>([
  "[Int ~Int]", "[Float ~Float]", "[Char ~Char]", "[[Int]]",
  "Str", "Struct", "Range",
]);
const ELEM_OF: Record<string, SeatX> = {
  "[Int ~Int]": "Int", "[Float ~Float]": "Float",
  "[Char ~Char]": "Char", "[[Int]]": "[Int ~Int]", Str: "Char",
};


// Slice / getone result seats (list-string-entry):
// a slice collapses like a row -- empty is !_, a
// single scalar element stands alone, a longer
// vessel stands as the vessel, and a single vessel
// element keeps its段 as the length-1 vessel -- so
// the result is the Maybe cons claim of the element
// seat beside the vessel one shorter than the
// shortest standing vessel, or the Maybe sequence
// claim at lower bound 1 where the element itself
// is a vessel/claim. The bounds are runtime seats,
// so no length past that stands. A Str slice is
// the Char cons beside a Str tail; a CharSeq slice
// the same beside a CharSeq tail. Where the element
// join has no one seat (a heterogeneous product, a
// mixed scalar/vessel factor row, a Range whose
// element kind no seat states) the helper answers
// undefined and the site declines by name.
const sliceSeatOf = (s: SeatX): SeatX | undefined => {
  const v = parseVessel(s);
  if (v) {
    if (v.exact === 0) return "Void";
    if (v.base === "Str") {
      return maybeSeat(consSeat("Char",
        vesselSeat("Str", 1)));
    }
    const elem = ELEM_OF_CLAIM[v.base];
    return NUMERIC.has(elem)
      ? maybeSeat(consSeat(elem, vesselSeat(v.base, 1)))
      : maybeSeat(seqClaimSeat(elem, 1));
  }
  const cs = parseCharSeq(s);
  if (cs) {
    if (cs.exact === 0) return "Void";
    return maybeSeat(consSeat("Char", charSeqSeat(1)));
  }
  const q = parseSeqClaim(s);
  if (q) {
    if (q.exact === 0) return "Void";
    return NUMERIC.has(q.elem)
      ? maybeSeat(consSeat(q.elem,
          seqClaimSeat(q.elem, 1)))
      : maybeSeat(seqClaimSeat(q.elem, 1));
  }
  const prod = parseProductClaim(s);
  if (prod) {
    const elem = prod.factors.reduce<SeatX>(
      (x, f) => widenSeat(x, f), "Bottom");
    if (!claimablePresent(elem)) return undefined;
    const scalar = prod.factors.every(
      (f) => NUMERIC.has(f));
    const vesselish = prod.factors.every(
      (f) => !NUMERIC.has(f));
    if (scalar) {
      return maybeSeat(consSeat(elem,
        seqClaimSeat(elem, 1)));
    }
    if (vesselish) return maybeSeat(seqClaimSeat(elem, 1));
    return undefined;
  }
  const c = parseConsClaim(s);
  if (c) {
    const elem = consElemSeat(c);
    if (!claimablePresent(elem)) return undefined;
    return NUMERIC.has(elem)
      ? maybeSeat(consSeat(elem, seqClaimSeat(elem, 1)))
      : maybeSeat(seqClaimSeat(elem, 1));
  }
  if (s === "Void") return "Void";
  if (baseSeat(s) === "Int") return "MaybeInt";
  if (baseSeat(s) === "Char" || baseSeat(s) === "Float") {
    // A plain slice of a non-Int scalar has no
    // reading in the evaluator: the known !_.
    return "Void";
  }
  return undefined;
};
// The one-position vessel seat (list-string-entry):
// GETONE at a runtime position answers the length-1
// vessel of the element seat that position lands
// on, so a product/cons claim spends its element
// join, never its first factor/head alone -- the
// head-only reading claimed an Int seat over a
// string element at position 1. A Str/CharSeq
// answers the Char itself or !_.
const getoneSeatOf = (s: SeatX): SeatX | undefined => {
  const v = parseVessel(s);
  if (v) {
    return v.base === "Str" ? "MaybeChar"
      : vesselSeat(v.base, 1, 1, true);
  }
  if (parseCharSeq(s)) return "MaybeChar";
  const q = parseSeqClaim(s);
  if (q) return productSeat([q.elem], true);
  const prod = parseProductClaim(s);
  if (prod) {
    const elem = prod.factors.reduce<SeatX>(
      (x, f) => widenSeat(x, f), "Bottom");
    return claimablePresent(elem)
      ? productSeat([elem], true) : undefined;
  }
  const c = parseConsClaim(s);
  if (c) {
    const elem = consElemSeat(c);
    return claimablePresent(elem)
      ? productSeat([elem], true) : undefined;
  }
  if (s === "Void") return "Void";
  if (NUMERIC.has(baseSeat(s))) {
    return maybeSeat(baseSeat(s));
  }
  return undefined;
};

// Seat wiring collected over one annotateProgram pass
// (snir-typed-foldop-int): APPLY sites whose head carries
// a synthetic fold/map identity record the argument seat
// as an entry candidate for that definition; any other
// consumption of a synthetic identity (stored in a row or
// struct, captured, returned, widened away, called by
// name, ...) is an escape, and the definition's entry
// seat then rides as Cell. DROP/PRESENT/ISFN/SITE/EMIT
// reads and PICK/DUP/SWAP/SLIDE transport do not escape:
// the closure is not retained by them. typedFoldop,
// maybeIntArith, typedDivmodNegXorval and
// distributiveFactor are the firing records (see
// EmitResult).
//
// snir-entry-seat-inference (区切り4e) generalises the
// same wiring to plain/pattern/seats definitions with
// no captures: a CALL site records its whole argument
// row (a !_ argument enters the mouth at a CALL, so the
// row stands as it is), an APPLY site whose head carries
// the definition's identity records only the present
// part of its argument (a !_ at an APPLY mouth binds
// nothing and the body never runs -- the partial
// application stands instead, so the contribution is
// baseSeat(argSeat), and a Void argument contributes
// nothing and answers the identity itself), and every
// RET records its top seat for the result join. Any
// other consumption of the identity is an escape, as
// for synthetic definitions: the candidate list then
// cannot be shown to exhaust the mouths, so the entry
// seat rides as Cell under a named decline instead of
// claiming a seat some unseen site could break. An
// APPLY at arity other than 1 is a partial application
// whose bound identity this wiring does not track
// (entry-inference-partial-apply); a spreading APPLY
// at arity other than 1 feeds elements mouth by mouth
// and declines with it, while at arity 1 the vessel
// whole enters the one mouth and the candidate stands.
interface SeatWiring {
  candidates: Map<string, SeatX[]>;
  callCandidates: Map<string, SeatX[][]>;
  applyCandidates: Map<string, SeatX[][]>;
  callSites: Map<string, number>;
  applySites: Map<string, number>;
  retSeats: Map<string, SeatX[]>;
  escapes: Set<string>;
  partialApply: Set<string>;
  typedFoldop: string[];
  maybeIntArith: string[];
  typedDivmodNegXorval: string[];
  distributiveFactor: string[];
  overflowWidthSeat: string[];
  gpgpuKernelSeat: string[];
  timerSeat: string[];
  lengthSeat: string[];
  nameSeatClaim: string[];
  structKeyParam: string[];
  listStringEntry: string[];
  seatClaimTransport: string[];
  productClaim: string[];
  consClaim: string[];
  escapeClaim: string[];
  presentNarrowing: string[];
  cellKindNarrowing: string[];
  spreadApplyClaim: string[];
  captureClaim: string[];
  // Capture rows at CLOSURE sites of compose
  // definitions (checkfn-capture-claim): the generic
  // body's capture entry join reads them, downgraded
  // to the Fn kind; the per-instance bound claim is
  // the candidate recorder, so a join that loses a
  // stage identity here escapes nothing.
  captureCandidates: Map<string, SeatX[][]>;
  // Direct CALLs of a compose definition: no closure
  // instance claim stands there, so the capture-row
  // stage identities escape (checkfn-capture-claim-
  // call) instead of riding the body join unseen.
  captureClaimCall: Set<string>;
  partialReasons: Map<string, Set<string>>;
}
const freshWiring = (): SeatWiring => ({
  candidates: new Map(), callCandidates: new Map(),
  applyCandidates: new Map(), callSites: new Map(),
  applySites: new Map(), retSeats: new Map(),
  escapes: new Set(), partialApply: new Set(),
  typedFoldop: [], maybeIntArith: [],
  typedDivmodNegXorval: [], distributiveFactor: [],
  overflowWidthSeat: [], gpgpuKernelSeat: [], timerSeat: [],
  lengthSeat: [], nameSeatClaim: [], structKeyParam: [],
  listStringEntry: [],
  seatClaimTransport: [],
  productClaim: [], consClaim: [], escapeClaim: [],
  presentNarrowing: [], cellKindNarrowing: [],
  spreadApplyClaim: [], captureClaim: [],
  captureCandidates: new Map(),
  captureClaimCall: new Set(),
  partialReasons: new Map(),
});

// gpgpu-kernel-seat candidate claim (see EmitResult):
// the length register's claim read off the vessel
// seat -- exact where counted, a lower bound where
// the pin/row counted one, runtime-read where the
// plain vessel seat states none (BOUNDARY's surface
// answer is that length field alone, the internal
// descriptor a VM-internal cell per the 2026-12-26
// ruling; this claim reads the seat, never the
// descriptor's other fields).
const kernelLengthClaim = (v: VesselSeat): string =>
  v.exact !== undefined ? `=${v.exact}`
  : v.min >= 1 ? `>=${v.min}` : "runtime";
const kernelCandidate = (
  where: string, shape: string, seat: SeatX,
  v: VesselSeat, result: SeatX,
): string =>
  `${where}: gpgpu-kernel-seat candidate (${shape}, ` +
  `buffer ${seat}, length ${kernelLengthClaim(v)}, ` +
  `element ${ELEM_OF_CLAIM[v.base]}, result ${result}, ` +
  `execution gpgpu-kernel-execution-open)`;

// timer-seat candidate claims (see EmitResult): the
// write-once face states the present scalar seat and
// its unchanged result; the read-once face states
// the Place address seat and the MaybeInt present
// claim (arrived, or !_ not-yet). Deadline, clock,
// and completion ride as their named opens in the
// claim itself, never as silent guarantees.
const timerWriteCandidate = (
  where: string, seat: SeatX,
): string =>
  `${where}: timer-seat candidate (write-once, ` +
  `value ${seat}, result ${seat} unchanged, ` +
  `present stated, completion ` +
  `timer-completion-open, deadline ` +
  `timer-deadline-open, clock ` +
  `timer-clock-source-open)`;
const timerReadCandidate = (where: string): string =>
  `${where}: timer-seat candidate (read-once, ` +
  `address Place, result MaybeInt, present ` +
  `arrived-or-!_, deadline timer-deadline-open, ` +
  `clock timer-clock-source-open)`;

// The effective entry/out seats of one definition at
// this annotateProgram pass (区切り4e). eligible marks
// the plain/pattern/seats, captures-0 definitions entry
// inference covers; decline is the named decline
// standing for the definition this pass, if any
// (entry-inference-kind / -capture / io-mouth-seat are
// static, the rest are read off the wiring each pass).
// A declined definition's entry/out ride as Cell, except
// a static decline under a pin, where the pin contract
// stands as before, and a Cell candidate beside a pin,
// where the pin assert stands and only the site
// mismatch is named (an unknown seat does not refute
// the pin -- while a known Str candidate or an escape
// does; the walk sum mouth closed in 区切り4c, where
// big's ROWFINISH result stands as a length seat the
// plain vessel pin covers).
interface DefSeat {
  entry: SeatX[];
  out: SeatX[];
  eligible: boolean;
  mouths: number;
  decline?: string;
}
type SeatCtx = Map<string, DefSeat>;
// entry-guard-clone: the present-side annotated body
// (pin entry seats) beside the mouth tag checks that
// select it. The clone side is the definition's own
// annotated stream (widened or Cell entry); the guard
// stands at the definition head in each emitter, after
// the depth/vstack prologue, and any checked mouth
// whose tag is not the pin kind falls to the clone.
// mouth is the pin mouth index; at entry the mouth
// cells stand on the value stack in mouth order, the
// last mouth on top, so mouth j stands at depth
// arity-1-j.
interface GuardClone {
  present: Annotated[];
  checks: { mouth: number; tags: number[] }[];
  arity: number;
}
const syntheticKind = (
  fns: Map<string, FnInfo>, name: string,
): "fold" | "map" | undefined => {
  const kind = fns.get(name)?.kind;
  return kind === "fold" || kind === "map" ? kind : undefined;
};

// Name seat claim context (name-as-seat-claim): field
// id -> name beside the stream, the definition names a
// tag field may claim, and definition bodies so an
// APPLY/CALL fulfill site can tell whether the mouth
// it feeds destructures the claimed tag (selection
// executed in the fulfill step). Absent context claims
// nothing.
interface NameSeatCtx {
  fieldNames: Map<number, string>;
  defNames: Set<string>;
  defWords: Map<string, Word[]>;
  // Names carried by two field ids: an import-shaped
  // collision. A tag claim under such a name declines
  // (name-tag-namespace-collision) instead of guessing
  // which file's function the key names.
  collidedNames: Set<string>;
}
const nameSeatCtxOf = (prog: ForthProgram): NameSeatCtx => {
  const fieldNames = prog.fieldNames ?? new Map();
  const seen = new Map<string, number>();
  const collidedNames = new Set<string>();
  for (const [id, name] of fieldNames) {
    if (seen.has(name) && seen.get(name) !== id) {
      collidedNames.add(name);
    }
    seen.set(name, id);
  }
  return {
    fieldNames, collidedNames,
    defNames: new Set(prog.defs.keys()),
    defWords: prog.defs,
  };
};

function annotate(
  words: Word[],
  entry: SeatX[],
  pins: Map<string, Pin>,
  open: string[],
  where: string,
  fns: Map<string, FnInfo> = new Map(),
  wiring: SeatWiring = freshWiring(),
  ctx: SeatCtx = new Map(),
  retName?: string,
  nameCtx?: NameSeatCtx,
): Annotated[] {
  const out: Annotated[] = [];
  let stack: SeatX[] = [...entry];
  // Literal provenance beside the seat stack: the field
  // id a LIT pushed, where it still stands untouched,
  // so STRUCT can name its (id, value) pairs. Any word
  // that pops a slot clears its provenance; transport
  // words (SWAP/PICK/DUP/SLIDE) carry it explicitly.
  // Unknown provenance declines the claim, never
  // guesses a name.
  let prov: (number | undefined)[] =
    entry.map(() => undefined);
  // Present narrowing (区切り4f): origin ids beside
  // the seat stack name the value each slot copies.
  // An entry mouth is its own origin; a pushed slot
  // is a fresh origin; PICK/DUP/SWAP/SLIDE transport
  // copies the origin, and SITE of a non-Fn seat
  // keeps it (the value stands as it is; a Fn seat
  // answers Void, a different value). A PRESENT
  // result slot carries no origin of its own -- the
  // witness is not the tested value -- but remembers
  // the tested origin, so the JZ reading it narrows
  // every copy of that value: present part on the
  // fallthrough, Void on the jump side. The proof
  // closes only in a forward-jump stream, where one
  // push site executes once per invocation and
  // copies of one origin cannot mix executions; a
  // backward jump declines the stream by name and
  // the seats stand unnarrowed.
  let nextOrigin = 0;
  let origins: (number | undefined)[] =
    entry.map(() => ++nextOrigin);
  let witnesses: (number | undefined)[] =
    entry.map(() => undefined);
  // Cell-kind narrowing: an ISFN result slot remembers
  // the tested origin the same way, so the JZ reading
  // it narrows every copy of that value to the Fn kind
  // on the fallthrough (tag 8 is one kind) and, for a
  // MaybeFn copy, to Void on the jump side. A Cell
  // copy on the jump side is present-or-absent non-Fn,
  // which no seat states; it stands by name.
  let kindWitnesses: (number | undefined)[] =
    entry.map(() => undefined);
  // A witness whose value the seat already states:
  // PRESENT of a present-certain seat is 1, of Void
  // 0; ISFN of a Fn seat is 1, of a non-Fn seat 0.
  // The JZ reading it then has one unreachable side
  // (the | fn side beside a MaybeInt left, the
  // guard value row's absent side beside an Int
  // value), and only the reachable side's snapshot
  // and narrowing stand -- otherwise the dead
  // side's Void joins the result back to Maybe.
  let knownWitness: (0 | 1 | undefined)[] =
    entry.map(() => undefined);
  const forwardOnly = words.every(([wop, warg], wi) =>
    !((wop === "JMP" || wop === "JZ") &&
      typeof warg === "number" && warg <= wi));
  if (!forwardOnly) {
    open.push(
      `${where}: present-narrowing-backward-jump, ` +
      `witness narrowing declines, seats stand`);
  }
  let reachable = true;
  const snapshots = new Map<number, SeatX[]>();
  const provSnapshots =
    new Map<number, (number | undefined)[]>();
  const originSnapshots =
    new Map<number, (number | undefined)[]>();
  const witnessSnapshots =
    new Map<number, (number | undefined)[]>();
  const kindWitnessSnapshots =
    new Map<number, (number | undefined)[]>();
  const knownSnapshots =
    new Map<number, (0 | 1 | undefined)[]>();
  // Any identity consumption outside an APPLY head is an
  // escape for that definition (synthetic fold/map since
  // 3a, general definitions since 区切り4e): the closure
  // can still be applied downstream, but no candidate
  // site will name the seat it is fed there.
  const noteEscapeSeat = (
    s: SeatX, preserved?: SeatX,
  ): void => {
    const kept = preserved !== undefined
      ? seatIdentities(preserved) : [];
    for (const name of seatIdentities(s)) {
      if (!kept.includes(name)) wiring.escapes.add(name);
    }
  };
  // A join that loses an identity is an escape, as above.
  const widen = (a: SeatX, b: SeatX): SeatX => {
    // Bottom joined with Void at a branch snapshot is
    // not yet Void: the Bottom side is a value no
    // candidate has reached, and its settled join with
    // !_ is a Maybe seat. Answering Void here let a
    // transient pick out-seat feed an APPLY !_ , stand
    // the identity partial at RET, and stick an escape
    // the settled Maybe seat never makes
    // (name-as-seat-claim measurement). Bottom keeps
    // the seat unlanded until the candidate arrives.
    if ((a === "Bottom" && b === "Void") ||
        (b === "Bottom" && a === "Void")) {
      return "Bottom";
    }
    const joined = widenSeat(a, b);
    if (joined !== a) noteEscapeSeat(a, joined);
    if (joined !== b) noteEscapeSeat(b, joined);
    if (parseCharSeq(joined) && !parseCharSeq(a) &&
        !parseCharSeq(b)) {
      // The cross-kind char sequence join stands at
      // this branch merge (list-string-entry).
      wiring.listStringEntry.push(
        `${where}: JOIN ${a} beside ${b} -> ${joined}`);
    }
    const ca = parseStructClaim(a);
    const cb = parseStructClaim(b);
    if (ca && cb && nameCtx) {
      const only = [
        ...[...ca.fields.keys()]
          .filter((n) => !cb.fields.has(n)),
        ...[...cb.fields.keys()]
          .filter((n) => !ca.fields.has(n)),
      ];
      if (only.length > 0) {
        // A differing tag name is the union reading
        // (name-tag-exhaustiveness); a differing
        // ordinary key is the shape join
        // (struct-key-param-shape-join). One open
        // names the join either way.
        const tagDiff = only.some(
          (n) => nameCtx.defNames.has(n));
        open.push(tagDiff
          ? `${where}: name-tag-exhaustiveness, tag claims ` +
            `[${[...ca.fields.keys()].join(", ")}] and ` +
            `[${[...cb.fields.keys()].join(", ")}] join to ` +
            `${joined}; the name list is not a closed ` +
            `variant list, Maybe field seats stand`
          : `${where}: struct-key-param-shape-join, key ` +
            `claims [${[...ca.fields.keys()].join(", ")}] ` +
            `and [${[...cb.fields.keys()].join(", ")}] ` +
            `join to ${joined}; a key only one exact ` +
            `side carries widens to its Maybe seat, a ` +
            `key only one open side carries to Cell, ` +
            `and the pair order is not one order, so ` +
            `the projection search stands`);
      }
    }
    return joined;
  };
  // Selection executed at fulfill: a claimed structure
  // entering a mouth whose body projects that key by
  // name -- a tag field's selection
  // (name-as-seat-claim), an ordinary key crossing the
  // parameter mouth in the entry seat claim
  // (struct-key-param). The fulfill condition is the
  // selection condition; a !_ argument never reaches
  // here, and a Maybe structure records none.
  const noteSelection = (
    op: string, target: string, argSeat: SeatX,
  ): void => {
    const claim = parseStructClaim(argSeat);
    if (!claim || claim.maybe || !nameCtx) return;
    const body = nameCtx.defWords.get(target);
    if (!body) return;
    for (const [field, seat] of claim.fields) {
      if (isMaybe(seat) || seat === "Void" ||
          seat === "Cell") continue;
      const projects = body.some(([wop, warg]) =>
        (wop === "PGET" &&
          nameCtx.fieldNames.get(
            (warg as number) & 0xfffff) === field) ||
        (wop === "GETFIELD" &&
          nameCtx.fieldNames.get(warg as number) === field));
      if (projects) {
        const record =
          `${where}: ${op} ${target} selection ` +
          `${field}:${seat} fulfill`;
        if (nameCtx.defNames.has(field)) {
          wiring.nameSeatClaim.push(record);
        } else {
          wiring.structKeyParam.push(record);
        }
      }
    }
  };

  // Key projection (name-as-seat-claim /
  // struct-key-param): PGET/GETFIELD by field id on a
  // Struct seat. A claimed present field answers its
  // seat typed -- at an ordered claim the pair slot
  // reads directly (fieldSlot, no field-id search),
  // at an unordered claim the search helper stands --
  // and the Cell seat and its downstream tag/present
  // check drop either way. A claimed Maybe field
  // (shape join) answers the Maybe seat, present
  // check standing, named name-tag-exhaustiveness for
  // a tag, struct-key-param-maybe-field for an
  // ordinary key. A Void absent seat, and a name the
  // exact claim proves absent, answer the known !_:
  // written with no read at all, a tag naming
  // function-selection-bias (selection by name biased
  // to survival where a tagged union would refuse),
  // an ordinary key struct-key-param-absent-key. A
  // plain Struct seat projecting a tag name names
  // the same bias beside the field-seat decline.
  const projectTag = (
    op: string, s: SeatX, fieldId: number,
  ): { seat: SeatX; mode: Mode;
       fieldSlot?: Annotated["fieldSlot"] } => {
    const name = nameCtx?.fieldNames.get(fieldId);
    const claim = parseStructClaim(s);
    const declineName = op === "PGET"
      ? "pget-struct-field-seat" : "getfield-field-seat";
    if (claim && name !== undefined && nameCtx &&
        !nameCtx.collidedNames.has(name)) {
      const isTag = nameCtx.defNames.has(name);
      const record = (text: string): void => {
        if (isTag) wiring.nameSeatClaim.push(text);
        else wiring.structKeyParam.push(text);
      };
      const field = claim.fields.get(name);
      if (field !== undefined) {
        if (field === "Void") {
          // The absent seat stands in the claim: the
          // pair (where one stands) holds !_ by the
          // field-void reading, and a Maybe structure
          // answers !_ alike, so the !_ is written
          // with no read.
          wiring.structKeyParam.push(
            `${where}: ${op} ${name}:Void absent`);
          return { seat: "Void", mode: "typed",
            fieldSlot: { absent: true } };
        }
        const seat = claim.maybe ? maybeSeat(field) : field;
        const index = claim.ordered
          ? [...claim.fields.keys()].indexOf(name)
          : undefined;
        record(`${where}: ${op} ${name}:${seat}` +
          (index !== undefined ? ` slot ${index}` : ""));
        if (isMaybe(field)) {
          open.push(isTag
            ? `${where}: ${op} name-tag-exhaustiveness ` +
              `(${name}:${field} in ${s}), the tag may be ` +
              `absent from the union join, present check ` +
              `stands downstream`
            : `${where}: ${op} struct-key-param-maybe-` +
              `field (${name}:${field} in ${s}), the key ` +
              `may be absent from the shape join, ` +
              `present check stands downstream`);
        }
        if (field === "Cell") {
          open.push(
            `${where}: ${op} ${declineName} (${s}), ` +
            `Cell result stands`);
        }
        return { seat, mode: seat === "Cell" ? "cell" : "typed",
          ...(index !== undefined
            ? { fieldSlot: { index,
                maybeStruct: claim.maybe } }
            : {}) };
      }
      if (structClaimExact(claim) || isTag) {
        if (isTag) {
          wiring.nameSeatClaim.push(
            `${where}: ${op} ${name}:Void absent`);
          open.push(
            `${where}: ${op} function-selection-bias ` +
            `(${name} absent in ${s}), selection by name ` +
            `answers !_ and survival stands downstream; ` +
            `the selection responsibility is the ` +
            `function's, not a closed variant list's`);
        } else {
          wiring.structKeyParam.push(
            `${where}: ${op} ${name}:Void absent`);
          open.push(
            `${where}: ${op} struct-key-param-absent-key ` +
            `(${name} absent in ${s}), the absent seat ` +
            `stands in the claim, !_ binds and survival ` +
            `stands downstream`);
        }
        return { seat: "Void", mode: "typed",
          fieldSlot: { absent: true } };
      }
    }
    if (name !== undefined && nameCtx?.collidedNames.has(name)) {
      open.push(
        `${where}: ${op} name-tag-namespace-collision ` +
        `(${name} carried by two field ids), Cell ` +
        `result stands`);
    } else if (name !== undefined &&
        nameCtx?.defNames.has(name)) {
      open.push(
        `${where}: ${op} function-selection-bias ` +
        `${declineName} (${s}), no name claim stands ` +
        `for tag ${name}, Cell result stands`);
    } else {
      open.push(
        `${where}: ${op} ${declineName} (${s}), ` +
        `Cell result stands`);
    }
    return { seat: "Cell", mode: "cell" };
  };

  const snapshotAt = (
    target: number, seats: SeatX[] = stack,
  ): void => {
    // A jump in a dead region (past a JMP/RET, or
    // past a seat-determined witness JZ whose
    // fallthrough cannot stand) arrives nowhere:
    // its snapshot must not join the merge and
    // widen the reachable side back.
    if (!reachable) return;
    const prev = snapshots.get(target);
    snapshots.set(target, prev && prev.length === seats.length
      ? prev.map((p2, j) => widen(p2, seats[j] as SeatX))
      : [...seats]);
    // Provenance, origin and witness rows ride the
    // snapshot the same way: a slot keeps its mark
    // only where every arriving side states the
    // same one, so a merge never claims one value
    // where two paths brought different ones.
    const mergeMarks = <T,>(
      store: Map<number, (T | undefined)[]>,
      cur: (T | undefined)[],
    ): void => {
      const prevMarks = store.get(target);
      const curMarks = cur.slice(0, seats.length);
      store.set(target,
        prevMarks && prevMarks.length === curMarks.length
          ? prevMarks.map((p2, j) =>
              p2 === curMarks[j] ? p2 : undefined)
          : curMarks);
    };
    mergeMarks(provSnapshots, prov);
    mergeMarks(originSnapshots, origins);
    mergeMarks(witnessSnapshots, witnesses);
    mergeMarks(kindWitnessSnapshots, kindWitnesses);
    mergeMarks(knownSnapshots, knownWitness);
  };

  words.forEach((word, i) => {
    const snap = snapshots.get(i);
    if (snap) {
      if (reachable && stack.length !== snap.length) {
        // A join whose sides disagree in height discards
        // the fallthrough seats in this simulation; a
        // synthetic identity among them can still be
        // applied downstream at a seat never recorded.
        stack.forEach((s2) => noteEscapeSeat(s2));
      }
      const provSnap = provSnapshots.get(i) ?? [];
      prov = reachable && stack.length === snap.length
        ? prov.map((p2, j) =>
            p2 === provSnap[j] ? p2 : undefined)
        : [...provSnap];
      const originSnap = originSnapshots.get(i) ?? [];
      origins = reachable && stack.length === snap.length
        ? origins.map((p2, j) =>
            p2 === originSnap[j] ? p2 : undefined)
        : [...originSnap];
      const witnessSnap = witnessSnapshots.get(i) ?? [];
      witnesses = reachable && stack.length === snap.length
        ? witnesses.map((p2, j) =>
            p2 === witnessSnap[j] ? p2 : undefined)
        : [...witnessSnap];
      const kindWitnessSnap =
        kindWitnessSnapshots.get(i) ?? [];
      kindWitnesses = reachable &&
          stack.length === snap.length
        ? kindWitnesses.map((p2, j) =>
            p2 === kindWitnessSnap[j] ? p2 : undefined)
        : [...kindWitnessSnap];
      const knownSnap = knownSnapshots.get(i) ?? [];
      knownWitness = reachable &&
          stack.length === snap.length
        ? knownWitness.map((p2, j) =>
            p2 === knownSnap[j] ? p2 : undefined)
        : [...knownSnap];
      stack = reachable && stack.length === snap.length
        ? stack.map((s, j) => widen(s, snap[j] as SeatX))
        : [...snap];
      // A merged slot whose arriving origins differ
      // is still one value from here on: copies made
      // after the merge copy that value, so it takes
      // a fresh origin at the merge point (the
      // ternary result slot at the | PRESENT test).
      origins = origins.map((o) => o ?? ++nextOrigin);
      reachable = true;
    }
    const [op, arg] = word;
    if (!SNIR_WORDS[op] || !SNIR_LOWERING[op]) {
      // Outside the canonical word set / lowering table:
      // named open, stack unchanged, emission refuses.
      open.push(`${where}: unknown word ${op}`);
      out.push({ word, mode: "cell" });
      return;
    }
    let mode: Mode = "na";
    let kind: "int" | "float" | undefined;
    let maybeSeats: Annotated["maybe"];
    let voidSeats: Annotated["voidSeats"];
    let operandSeats: Annotated["operandSeats"];
    let directStages: Annotated["directStages"];
    let fieldSlot: Annotated["fieldSlot"];
    // Bottom propagation (区切り4e): a word consuming a
    // Bottom seat answers Bottom, so an entry seat no
    // candidate has reached yet cannot pollute a
    // downstream candidate with a Cell the settled entry
    // would not have produced. Transport and witness
    // reads are exempt: SWAP/SLIDE/DROP move or drop the
    // seat itself, PRESENT/ISFN answer a present Int
    // witness whatever stands there, SITE answers the
    // seat itself, and CLOSURE answers its identity
    // whatever capture seat is still Bottom (the capture
    // definition declines by capture/kind anyway). The
    // APPLY head is not exempt: a Bottom head is a
    // closure no candidate has named yet.
    const stackBefore = stack.length;
    const provBefore = [...prov];
    const originBefore = [...origins];
    const witnessBefore = [...witnesses];
    const kindWitnessBefore = [...kindWitnesses];
    const knownBefore = [...knownWitness];
    const topSeatBefore = stack[stack.length - 1];
    let poppedCount = 0;
    let bottomConsumed = false;
    // Popping an identity into a consuming word is an
    // escape unless the word only transports or reads it
    // (allowIdentity: SWAP/SLIDE top, DROP, PRESENT,
    // ISFN, SITE, and the APPLY/MAPAPPLY head, which
    // records its own candidate/escape reading).
    const pop = (
      allowIdentity = false, bottomExempt = allowIdentity,
      preserveEmbedded = allowIdentity,
    ): SeatX => {
      const s = stack.pop() ?? "Cell";
      poppedCount++;
      if (s === "Bottom" && !bottomExempt) {
        bottomConsumed = true;
      }
      // A bare identity escapes unless the word only
      // transports or reads it; an identity carried
      // inside a claim seat escapes unless the word
      // preserves the claim (ROWSTEP/ROWFINISH read
      // it and record the escape themselves where
      // they decline). Transport/read words preserve
      // the seat itself, claim and all.
      if (!allowIdentity) noteEscapeSeat(s);
      else if (!preserveEmbedded &&
          identityName(s) === undefined) {
        noteEscapeSeat(s);
      }
      return s;
    };
    const spliceItems = (
      n: number, bottomExempt = false,
    ): SeatX[] => {
      const items = stack.splice(stack.length - n, n);
      poppedCount += items.length;
      if (!bottomExempt && items.includes("Bottom")) {
        bottomConsumed = true;
      }
      items.forEach((s) => noteEscapeSeat(s));
      return items;
    };
    if (op === "LIT") stack.push("Int");
    else if (op === "PLACE") { stack.push("Place"); mode = "cell"; }
    else if (op === "FLIT") stack.push("Float");
    else if (op === "CLIT") stack.push("Char");
    else if (op === "VOID") stack.push("Void");
    else if (op === "NIL") {
      // The empty vessel at exact length 0 (区切り4c):
      // the ROWSTEP chain counts up from here, and a
      // ROWFINISH over it answers the known !_.
      stack.push(vesselSeat("[Int ~Int]", 0, 0));
    } else if (op === "LIST" || op === "STRMAKE") {
      const n = arg as number;
      const items = spliceItems(n);
      if (op === "STRMAKE") {
        if (!items.every((s) => s === "Char")) {
          open.push(`${where}: STRMAKE of non-Char seat`);
          stack.push("Str");
        } else stack.push(vesselSeat("Str", n, n));
      } else if (n > 0 && items.every((s) => s === "Int")) {
        stack.push(vesselSeat("[Int ~Int]", n, n));
      } else if (n > 0 && items.every(
          (s) => baseSeat(s) === "[Int ~Int]" && !isMaybe(s))) {
        // A counted row of vessels keeps each item's
        // inner bound as a sequence claim
        // (product-claim-vocab): [[Int ~Int]@>=2
        // ~[Int ~Int]@>=2]@=2, where [[Int]]@=2
        // dropped the inner length present.
        const elem = items.reduce<SeatX>(
          (x, s) => widenSeat(x, s), "Bottom");
        const seat = seqClaimSeat(elem, n, n);
        if (isClaimSeat(seat)) {
          wiring.productClaim.push(`${where}: LIST ${seat}`);
        }
        stack.push(seat);
      } else if (n > 0 && items.every((s) => s === "Float")) {
        stack.push(vesselSeat("[Float ~Float]", n, n));
      } else if (n > 0 && items.every((s) => s === "Char")) {
        stack.push(vesselSeat("[Char ~Char]", n, n));
      } else if (n > 0 &&
          items.every(claimablePresent)) {
        // A heterogeneous counted row is the product
        // claim of its item seats, a uniform claim
        // row the sequence claim of its element seat
        // (product-claim-vocab).
        const elem = items.reduce<SeatX>(
          (x, s) => widenSeat(x, s), "Bottom");
        const seat = claimablePresent(elem) &&
            items.every((s) => widenSeat(elem, s) === elem) &&
            isClaimSeat(items[0] as SeatX)
          ? seqClaimSeat(elem, n, n)
          : productSeat(items);
        wiring.productClaim.push(`${where}: LIST ${seat}`);
        stack.push(seat);
      } else if (n === 0) stack.push(vesselSeat("[Int ~Int]", 0, 0));
      else {
        if (items.some((s) => s === "Cell")) {
          open.push(`${where}: LIST of open cell`);
        }
        stack.push("Cell");
      }
    } else if (op === "STRUCT") {
      const n = arg as number;
      const idProv = prov.slice(stack.length - 2 * n);
      const items = spliceItems(2 * n);
      if (items.some((s) => s === "Cell")) {
        open.push(`${where}: STRUCT field of open cell`);
      }
      // Struct key claim (name-as-seat-claim /
      // struct-key-param): every pair claims its key
      // in construction order -- a present value seat,
      // a Void absent seat (a !_ field keeps its seat
      // at runtime, struct-field-void-seat), or a Cell
      // placeholder for a present ordinary field whose
      // seat no claim states -- so the ordered claim
      // accounts every pair and a projection reads its
      // slot. The claim is complete over tag fields or
      // it does not stand: a tag field at a Maybe/
      // Cell/Bottom/Fn seat, a duplicate tag name, a
      // collided name, or a pair whose field name
      // provenance was lost declines the whole claim
      // by name, so an absent tag in a claimed seat is
      // proven absent. A duplicate ordinary key (the
      // first pair wins the search) or an unspellable
      // ordinary key stands the claim unordered and
      // open instead, named at the site.
      const claims = new Map<string, SeatX>();
      const seenNames = new Set<string>();
      let claimDecline: string | undefined;
      let anyValue = false;
      let ordered = true;
      let exact = true;
      for (let j = 0; j < n; j++) {
        const value = items[2 * j + 1] as SeatX;
        if (value !== "Void") anyValue = true;
        const id = idProv[2 * j];
        const name = id !== undefined
          ? nameCtx?.fieldNames.get(id) : undefined;
        if (!nameCtx) continue;
        if (name === undefined) {
          claimDecline ??= "name-seat-claim-field-names";
          continue;
        }
        const isTag = nameCtx.defNames.has(name);
        if (nameCtx.collidedNames.has(name)) {
          claimDecline = "name-tag-namespace-collision";
          continue;
        }
        if (/[\s{},:;*]/u.test(name)) {
          if (isTag) {
            claimDecline = "name-tag-namespace-collision";
          } else {
            ordered = false; exact = false;
            open.push(
              `${where}: STRUCT struct-key-param-` +
              `unspellable-key (${name}), the key stands ` +
              `unclaimed, claim unordered and open`);
          }
          continue;
        }
        if (seenNames.has(name)) {
          if (isTag) {
            claimDecline = "name-tag-namespace-collision";
          } else {
            ordered = false; exact = false;
            open.push(
              `${where}: STRUCT struct-key-param-` +
              `duplicate-key (${name}), the first pair ` +
              `wins the search, claim unordered and open`);
          }
          continue;
        }
        seenNames.add(name);
        if (value === "Void") {
          claims.set(name, "Void");
        } else if (baseSeat(value) === "Fn" ||
            value === "Cell" || value === "Bottom" ||
            isMaybe(value) || baseSeat(value) === "Addr" ||
            baseSeat(value) === "Place") {
          if (isTag) {
            claimDecline = baseSeat(value) === "Fn"
              ? "name-seat-claim-fn-field"
              : "name-seat-claim-open-field";
          } else {
            claims.set(name, "Cell");
            if (value !== "Cell") {
              open.push(
                `${where}: STRUCT struct-key-param-` +
                `open-field (${name}:${value}), the key ` +
                `stands at a Cell placeholder seat`);
            }
          }
        } else {
          claims.set(name, value);
        }
      }
      if (!anyValue) {
        // Every field !_ : the structure still stands as
        // its seats (struct-field-void-seat), a plain
        // Struct seat with no key claim -- the absent
        // seats alone do not close the claim
        // (struct-key-param-all-void). No fields at
        // all is !_.
        stack.push(n === 0 ? "Void" : "Struct");
      } else if (claims.size > 0 && claimDecline === undefined) {
        for (const [name, seat] of claims) {
          if (seat === "Void") {
            wiring.structKeyParam.push(
              `${where}: STRUCT ${name}:Void absent`);
          } else if (nameCtx?.defNames.has(name)) {
            wiring.nameSeatClaim.push(
              `${where}: STRUCT ${name}:${seat}`);
          } else {
            wiring.structKeyParam.push(
              `${where}: STRUCT ${name}:${seat}`);
          }
        }
        stack.push(structClaimSeat(
          claims, false, exact, ordered));
      } else {
        if (claimDecline !== undefined &&
            (claims.size > 0 || seenNames.size > 0 ||
             claimDecline ===
               "name-tag-namespace-collision" ||
             claimDecline === "name-seat-claim-fn-field")) {
          open.push(
            `${where}: STRUCT ${claimDecline}, name claim ` +
            `declines, plain Struct seat stands`);
        }
        stack.push("Struct");
      }
    } else if (op === "DUP") stack.push(stack[stack.length - 1] ?? "Cell");
    else if (op === "SWAP") {
      const a = pop(true); const b = pop(true); stack.push(a, b);
    } else if (op === "DROP") pop(true);
    else if (op === "HEAD") {
      const s = pop(); const b = baseSeat(s);
      const v = parseVessel(s);
      if (v && ELEM_OF[b]) {
        // The length seat spends here (区切り4c): a
        // present vessel of lower bound 1+ heads to a
        // present element -- the present check the
        // Maybe seat carried drops out -- an exact-0
        // vessel heads to the known !_, and every other
        // vessel (plain, Maybe) keeps the Maybe element
        // seat, its tag check standing.
        stack.push(v.exact === 0 && !v.maybe ? "Void"
          : !v.maybe && v.min >= 1 ? ELEM_OF[b] as SeatX
          : maybeSeat(ELEM_OF[b] as SeatX));
        mode = "typed";
      } else if (parseCharSeq(s)) {
        // The char sequence heads to its Char element
        // seat (list-string-entry): present where the
        // length bound carries it, the known !_ at
        // exact 0, the MaybeChar tag check otherwise
        // -- both kinds head alike.
        const cs = parseCharSeq(s) as CharSeqSeat;
        const seat = cs.exact === 0 && !cs.maybe ? "Void"
          : !cs.maybe && cs.min >= 1 ? "Char" : "MaybeChar";
        wiring.listStringEntry.push(
          `${where}: HEAD ${s} -> ${seat}`);
        stack.push(seat);
        mode = "typed";
      } else if (parseProductClaim(s) || parseSeqClaim(s)) {
        // The claim spends at the head
        // (product-claim-vocab): a product heads to
        // its first factor seat present, a sequence
        // claim to its element seat where the bound
        // carries it -- the Cell seat and downstream
        // tag/present check drop. A maybe claim heads
        // to the maybe factor/element seat, its tag
        // check standing.
        const p = parseProductClaim(s);
        const seat = p
          ? (p.maybe
            ? maybeSeat(p.factors[0] as SeatX)
            : p.factors[0] as SeatX)
          : (() => {
              const q = parseSeqClaim(s) as SeqClaim;
              return q.exact === 0 && !q.maybe ? "Void"
                : !q.maybe && q.min >= 1 ? q.elem
                : maybeSeat(q.elem);
            })();
        wiring.productClaim.push(
          `${where}: HEAD ${s} -> ${seat}`);
        stack.push(seat);
        mode = "typed";
      }
      else if (parseConsClaim(s)) {
        // The cons claim heads to the Maybe head seat
        // (cons-claim): a vessel heads to its first
        // element present, the collapsed head alone
        // heads to !_ -- present is not proven under
        // both readings, so the tag check stands.
        const c = parseConsClaim(s) as ConsClaim;
        const seat = maybeSeat(c.head);
        wiring.consClaim.push(
          `${where}: HEAD ${s} -> ${seat}`);
        stack.push(seat);
        mode = "typed";
      }
      else if (s === "Void") { stack.push("Void"); mode = "typed"; }
      else if (b === "Struct" || b === "Range") {
        if (parseStructClaim(s)) {
          open.push(
            `${where}: HEAD struct-key-param-head-seat ` +
            `(${s}), the head pair seat is not carried, ` +
            `Cell result stands`);
        }
        stack.push("Cell"); mode = "cell";
      }
      else { open.push(`${where}: HEAD of ${s}`); stack.push("Cell"); mode = "cell"; }
    } else if (op === "TAIL") {
      const s = pop(); const b = baseSeat(s);
      const v = parseVessel(s);
      if (v) {
        // Length transfer (区切り4c): the tail is one
        // shorter where the length is known. A list
        // tail always stands present; a Str tail stands
        // present only where a character is known to
        // stand (the empty string's tail is !_, so a
        // plain Str seat -- length unknown -- tails to
        // MaybeStr, a seat correction in the 4b shape).
        // A maybe vessel's tail is a maybe vessel: the
        // absent side answers !_, not a present vessel
        // (entry widening in 区切り4e feeds Maybe vessel
        // seats here, so the seat must carry it).
        if (v.base === "Str" && v.exact === 0 && !v.maybe) {
          stack.push("Void");
        } else if (v.base === "Str" && !v.maybe && v.min === 0) {
          stack.push("MaybeStr");
        } else {
          const exact = v.exact !== undefined
            ? Math.max(v.exact - 1, 0) : undefined;
          stack.push(vesselSeat(v.base,
            Math.max(v.min - 1, 0), exact, v.maybe));
        }
        mode = "typed";
      } else if (parseCharSeq(s)) {
        // The char sequence tails one shorter
        // (list-string-entry): present where a char
        // is known to stand (a Str tail then stands,
        // a vessel tail always stands), the Maybe
        // claim at plain length (the empty string
        // tails to !_, the empty vessel to itself),
        // exact 0 to the Maybe empty claim.
        const cs = parseCharSeq(s) as CharSeqSeat;
        const exact = cs.exact !== undefined
          ? Math.max(cs.exact - 1, 0) : undefined;
        const seat = cs.exact === 0 && !cs.maybe
          ? charSeqSeat(0, 0, true)
          : !cs.maybe && cs.min === 0
            ? charSeqSeat(0, undefined, true)
            : charSeqSeat(Math.max(cs.min - 1, 0),
                exact, cs.maybe);
        wiring.listStringEntry.push(
          `${where}: TAIL ${s} -> ${seat}`);
        stack.push(seat);
        mode = "typed";
      } else if (parseProductClaim(s) || parseSeqClaim(s)) {
        // The claim tails by factor position
        // (product-claim-vocab): a product tails to
        // the product of its remaining factors (the
        // empty vessel past the last factor), a
        // sequence claim one shorter at its element
        // seat, maybe-ness carried.
        const p = parseProductClaim(s);
        const seat = p
          ? (p.factors.length <= 1
            ? (p.maybe
              ? maybeSeat(vesselSeat("[Int ~Int]", 0, 0))
              : vesselSeat("[Int ~Int]", 0, 0))
            : productSeat(p.factors.slice(1), p.maybe))
          : (() => {
              const q = parseSeqClaim(s) as SeqClaim;
              const exact = q.exact !== undefined
                ? Math.max(q.exact - 1, 0) : undefined;
              return seqClaimSeat(q.elem,
                Math.max(q.min - 1, 0), exact, q.maybe);
            })();
        wiring.productClaim.push(
          `${where}: TAIL ${s} -> ${seat}`);
        stack.push(seat);
        mode = "typed";
      } else if (parseConsClaim(s)) {
        // The cons claim tails to the Maybe tail seat
        // (cons-claim): a vessel tails to its rest
        // present, the collapsed head alone tails to
        // !_ -- the Maybe seat carries both readings.
        const c = parseConsClaim(s) as ConsClaim;
        const seat = maybeSeat(c.tail);
        wiring.consClaim.push(
          `${where}: TAIL ${s} -> ${seat}`);
        stack.push(seat);
        mode = "typed";
      } else if (s === "Void") {
        stack.push("Void"); mode = "typed";
      } else if (b === "Struct") {
        // An ordered key claim tails to its remaining
        // keys in pair order (struct-key-param); an
        // unordered claim does not state which pair
        // the tail dropped, so it declines by name.
        const claim = parseStructClaim(s);
        if (claim?.ordered) {
          const rest = new Map(
            [...claim.fields].slice(1));
          const seat = structClaimSeat(
            rest, claim.maybe, true, rest.size > 0);
          wiring.structKeyParam.push(
            `${where}: TAIL ${s} -> ${seat}`);
          stack.push(seat);
        } else {
          if (claim) {
            open.push(
              `${where}: TAIL struct-key-param-tail-seat ` +
              `(${s}), the dropped pair is not stated, ` +
              `plain Struct seat stands`);
          }
          stack.push(isMaybe(s) ? "MaybeStruct" : "Struct");
        }
        mode = "typed";
      } else if (b === "Range") { stack.push("Cell"); mode = "cell"; }
      else { open.push(`${where}: TAIL of ${s}`); stack.push("Cell"); mode = "cell"; }
    } else if (op === "EMPTY") {
      const s = pop();
      if (parseCharSeq(s)) {
        wiring.listStringEntry.push(`${where}: EMPTY ${s}`);
        mode = "typed";
      } else if (VESSEL.has(baseSeat(s)) || isClaimSeat(s)) {
        if (parseConsClaim(s)) {
          wiring.consClaim.push(`${where}: EMPTY ${s}`);
        } else if (isClaimSeat(s)) {
          wiring.productClaim.push(`${where}: EMPTY ${s}`);
        }
        mode = "typed";
      }
      else { open.push(`${where}: EMPTY of ${s}`); mode = "cell"; }
      stack.push("Int");
    } else if (op === "BOUNDARY") {
      // ||x|| surface length (区切り4c seat, surface
      // ruling 2026-12-26, leak fix 2026-12-28): the
      // internal descriptor [length 1 1 1] rides this
      // annotation (lengthSeat records the site); the
      // surface answer is the length field alone, Int
      // at a present seat and MaybeInt where absence
      // stands -- a Maybe seat, a Range whose cut count
      // answers !_, a Cell seat (length-or-!_ the same
      // way, the Fn/Addr cell never reaching downstream:
      // boundary_cell refuses it by name, exit 99, as
      // the interpreter does). A known Fn/Addr seat
      // claims no length seat: the refusal stands named
      // in open and the result rides as Cell.
      const s = pop(); const b = baseSeat(s);
      mode = "cell";
      if (s === "Void") stack.push("Void");
      else if (b === "Fn" || b === "Addr") {
        open.push(
          `${where}: BOUNDARY boundary-fn-addr-path-` +
          `divergence (${s}), named refusal stands`);
        stack.push("Cell");
      } else if (isMaybe(s) || b === "Range" ||
                 s === "Cell" || s === "Bottom") {
        stack.push("MaybeInt");
        wiring.lengthSeat.push(where);
      } else {
        stack.push("Int");
        wiring.lengthSeat.push(where);
      }
    } else if (["ADD", "SUB", "MUL", "DIV", "MOD", "LT", "LE", "EQ", "DEQ"].includes(op)) {
      const b = pop(); const a = pop();
      const ba = baseSeat(a); const bb = baseSeat(b);
      const maybe = isMaybe(a) || isMaybe(b);
      const compare = ["LT", "LE", "EQ", "DEQ"].includes(op);
      if (a === "Void" || b === "Void") {
        // Arith: the surviving side stands. Comparison: !_.
        // Beside an Int/MaybeInt/Void side the seat
        // already carries the whole reading, so the
        // lowering copies the surviving cell (or
        // writes !_ for a comparison) with no tag
        // read -- present-narrowing's absent side
        // lands here, and a Cell helper or an
        // AArch64 Cell-seat refusal would give back
        // exactly the tag check the witness closed.
        // Any other surviving seat keeps the helper.
        // float-seat: a numeric surviving seat (Float /
        // MaybeFloat / Char beside the Int seats above)
        // closes the same way -- the survival cell is
        // copied as it stands, its kind whatever the
        // seat states, and a comparison answers !_.
        stack.push(compare ? "Void" : (a === "Void" ? b : a));
        const other = a === "Void" ? b : a;
        if (NUMERIC.has(baseSeat(other)) ||
            other === "Void") {
          mode = "typed";
          kind = baseSeat(other) === "Float"
            ? "float" : "int";
          voidSeats = a === "Void"
            ? (b === "Void" ? "ab" : "a") : "b";
          operandSeats = [a, b];
        } else {
          mode = "cell";
        }
      } else if (ba === "Fn" || bb === "Fn" ||
                 ba === "Addr" || bb === "Addr" ||
                 ba === "Place" || bb === "Place") {
        // A function at an operator site is !_ and an
        // address beside a value operator is the carried
        // !_: arithmetic keeps the surviving side, order
        // has no reading, =/== on addresses is identity.
        if (!compare) {
          const other = (ba === "Fn" || ba === "Addr" || ba === "Place")
            ? b : a;
          const otherBase = baseSeat(other);
          stack.push(otherBase === "Fn" || otherBase === "Addr" ||
              otherBase === "Place"
            ? "Void" : other);
        } else if ((op === "EQ" || op === "DEQ") &&
                   ((ba === "Addr" && bb === "Addr") ||
                    (ba === "Place" && bb === "Place"))) {
          stack.push("MaybeInt");
        } else stack.push("Void");
        mode = "cell";
      } else if (ba === "Cell" || bb === "Cell") {
        open.push(`${where}: ${op} consumes open cell (${a}, ${b})`);
        stack.push("Cell"); mode = "cell";
      } else if ((a === "Int" || a === "MaybeInt") &&
                 (b === "Int" || b === "MaybeInt")) {
        // snir-maybe-int-arith: a MaybeInt seat is tag 0
        // (!_ ) or tag 1 (Int) and nothing else, so the
        // present check stands inline -- one tag read per
        // maybe side, then the survival select -- and
        // arith_cell's reading is reproduced exactly:
        // arithmetic beside !_ answers the surviving side
        // as it stands (both !_ answers the right cell),
        // a comparison beside !_ answers !_, both present
        // is the wrapping i64 payload operation / witness.
        // The result seat is refined by the same law:
        // MaybeInt beside a present Int answers Int
        // (present is certain either way), MaybeInt
        // beside MaybeInt stays MaybeInt, and a
        // comparison with a maybe side stays MaybeInt.
        // Only checks the seat does not already carry
        // stand. DIV/MOD joined this branch in
        // snir-typed-divmod-neg-xorval (区切り4b): the
        // same survival select stands, and the checks
        // the seat cannot carry stand with it -- divisor
        // zero answers !_ and INT_MIN/-1 answers !_ for
        // DIV and 0 for MOD, branched around the idiv/
        // sdiv trap -- so their result seat is MaybeInt
        // always, present sides included. That seat is
        // the correction: a present-seated DIV result
        // used to let downstream typed arithmetic trust
        // a void payload ((10/0)*5 answered 0, no open).
        // No seat in the vocabulary yet proves a nonzero
        // divisor (divmod-nonzero-divisor-seat, named
        // open), so the zero check stands at every site.
        if (a === "MaybeInt" || b === "MaybeInt") {
          maybeSeats = a === "MaybeInt"
            ? (b === "MaybeInt" ? "ab" : "a") : "b";
          if (op !== "DIV" && op !== "MOD") {
            wiring.maybeIntArith.push(where);
          }
        }
        if (op === "DIV" || op === "MOD") {
          wiring.typedDivmodNegXorval.push(where);
        }
        stack.push(op === "DIV" || op === "MOD"
          ? "MaybeInt"
          : compare
            ? (maybe ? "MaybeInt" : "Int")
            : (a === "MaybeInt" && b === "MaybeInt"
              ? "MaybeInt" : "Int"));
        mode = "typed"; kind = "int";
      } else if (op === "DEQ" && ba === "Struct" &&
          bb === "Struct" &&
          (parseStructClaim(a) || parseStructClaim(b))) {
        // == over claimed structures (struct-key-
        // param): the structural-agreement kernel
        // answers present Int (MaybeInt beside a maybe
        // side) where a key claim states one side's
        // shape, instead of the non-numeric Cell
        // decline. The helper stands cell-carried; the
        // seat is what closes.
        wiring.structKeyParam.push(
          `${where}: DEQ ${a} == ${b}`);
        stack.push(maybe ? "MaybeInt" : "Int");
        mode = "cell"; kind = "int";
      } else if (op === "DEQ" &&
          (parseCharSeq(a) || parseCharSeq(b)) &&
          (charSeqOf(a) !== undefined &&
           charSeqOf(b) !== undefined)) {
        // == over char sequences (list-string-entry):
        // a string against a written-out char
        // sequence is deepEqual's one kind exception,
        // so the agreement kernel's result seat
        // closes Int (MaybeInt beside a maybe side)
        // where both sides state a char sequence.
        wiring.listStringEntry.push(
          `${where}: DEQ ${a} == ${b}`);
        stack.push(maybe ? "MaybeInt" : "Int");
        mode = "cell"; kind = "int";
      } else if (op === "DEQ" &&
          (isClaimSeat(a) || isClaimSeat(b))) {
        // == is the structural-agreement kernel
        // (product-claim-vocab): where a side carries
        // a product / nested-vessel claim, the
        // agreement question is between stated shapes,
        // and the kernel's result seat closes Int
        // (MaybeInt beside a maybe side) instead of
        // consuming an open cell -- the witness form
        // downstream then branches typed, and the
        // surviving left claim joins !_ as its Maybe
        // seat. The helper stands cell-carried; the
        // seat is what closes. = beside a claim keeps
        // the compare branch below: = is the scalar
        // case split, and its kernel seat there makes
        // no structural claim.
        if (parseConsClaim(a) || parseConsClaim(b)) {
          wiring.consClaim.push(
            `${where}: DEQ ${a} == ${b}`);
        } else {
          wiring.productClaim.push(
            `${where}: DEQ ${a} == ${b}`);
        }
        stack.push(maybe ? "MaybeInt" : "Int");
        mode = "cell"; kind = "int";
      } else if (compare &&
          (parseCharSeq(a) || parseCharSeq(b)) &&
          (op === "LT" || op === "LE")) {
        // Order reads a Str beside a Str only; a
        // CharSeq side may stand as the vessel, where
        // order answers !_ -- the MaybeInt seat
        // carries both, declined by name
        // (list-string-entry), never the known !_.
        open.push(
          `${where}: ${op} list-string-entry-order ` +
          `(${a}, ${b}), Cell helper stands`);
        stack.push("MaybeInt");
        mode = "cell"; kind = "int";
      } else if (compare) {
        const orderable =
          (ba === "Int" && bb === "Int") || (ba === "Char" && bb === "Char") ||
          (ba === "Int" && bb === "Char") || (ba === "Char" && bb === "Int") ||
          (ba === "Str" && bb === "Str") ||
          ((ba === "Float" || bb === "Float") && NUMERIC.has(ba) && NUMERIC.has(bb));
        if ((op === "LT" || op === "LE") && !orderable) {
          open.push(`${where}: ${op} order over ${a} and ${b} has no reading`);
          stack.push("Void");
        } else {
          stack.push(maybe ? "MaybeInt" : "Int");
          // float-seat: a Float side (present or
          // MaybeFloat, the corrected result seat of
          // 区切り4b included) lowers typed -- the
          // maybe tag read stands inline, a !_ side
          // answers !_ for the comparison, both
          // present compare by value with an Int/Char
          // side converted; == stays kind-strict, so
          // a mixed Float/Int pair answers 0 present.
          // A maybe Char side beside no Float keeps
          // its named decline to arith_cell.
          if (maybe && NUMERIC.has(ba) && NUMERIC.has(bb) &&
              ba !== "Float" && bb !== "Float" &&
              (ba === "Char" || bb === "Char")) {
            open.push(
              `${where}: ${op} maybe-char-arith ` +
              `(${a}, ${b}), Cell helper stands`);
          }
        }
        if (NUMERIC.has(ba) && NUMERIC.has(bb) &&
            (ba === "Float" || bb === "Float")) {
          mode = "typed"; kind = "float";
          operandSeats = [a, b];
          if (maybe) {
            maybeSeats = isMaybe(a)
              ? (isMaybe(b) ? "ab" : "a") : "b";
          }
        } else {
          mode = !maybe && ba === "Int" && bb === "Int"
            ? "typed" : "cell";
          kind = ba === "Float" ? "float" : "int";
        }
      } else if (NUMERIC.has(ba) && NUMERIC.has(bb)) {
        // Result-seat correction (区切り4b, the same root
        // as DIV/MOD above): a Float arithmetic result
        // can be !_ (non-finite, divisor zero) and a
        // Char ADD/SUB result can be !_ (past the last
        // code point, into the surrogate range), so
        // those results answer MaybeFloat / MaybeChar
        // even from present sides -- downstream then
        // declines by name to arith_cell's tag dispatch
        // instead of trusting a void payload. DIV/MOD
        // over a Char side answer MaybeInt likewise.
        // The present Float ADD/SUB/MUL lowering itself
        // already writes the void tag; only the seat
        // was lying. Int/Char wrapping results that
        // cannot be !_ keep their present seat.
        // float-seat: every numeric pair with a Float
        // side lowers typed now, DIV/MOD included --
        // the maybe tag reads stand inline, a !_ side
        // answers the survival cell as it stands, a
        // zero divisor and a non-finite result answer
        // !_. The result seat is MaybeFloat wherever
        // every standing answer is Float-or-!_; where
        // a maybe side beside a present Int/Char can
        // leave that Int/Char cell standing, no seat
        // states the union, so the result rides as
        // Cell under float-seat-mixed-survival-result
        // (the lowering stands, the downstream seat
        // is what stays open -- normalising the
        // survival cell to Float would change its
        // kind, a silent wrong answer).
        const floatSide = ba === "Float" || bb === "Float";
        const mixedSurvival = floatSide &&
          ((isMaybe(a) && (bb === "Int" || bb === "Char")) ||
           (isMaybe(b) && (ba === "Int" || ba === "Char")));
        let result: SeatX;
        if (mixedSurvival) result = "Cell";
        else if (floatSide) result = "MaybeFloat";
        else if ((ba === "Char") !== (bb === "Char") &&
                 (op === "ADD" || op === "SUB")) result = "MaybeChar";
        else if (op === "DIV" || op === "MOD") result = "MaybeInt";
        else result = maybe ? "MaybeInt" : "Int";
        stack.push(result);
        if (mixedSurvival) {
          open.push(
            `${where}: ${op} ` +
            `float-seat-mixed-survival-result ` +
            `(${a}, ${b}), typed lowering stands, ` +
            `Cell result seat`);
        } else if (!floatSide && (op === "DIV" || op === "MOD")) {
          // A Char side beside no Float rides
          // arith_cell by name until its own slice.
          open.push(
            `${where}: ${op} typed-divmod-char ` +
            `(${a}, ${b}), Cell helper stands`);
        } else if (!floatSide && maybe) {
          open.push(
            `${where}: ${op} maybe-char-arith ` +
            `(${a}, ${b}), Cell helper stands`);
        }
        if (floatSide) {
          mode = "typed"; kind = "float";
          operandSeats = [a, b];
          if (maybe) {
            maybeSeats = isMaybe(a)
              ? (isMaybe(b) ? "ab" : "a") : "b";
          }
        } else {
          mode = "cell"; kind = "int";
        }
      } else {
        open.push(`${where}: ${op} over non-numeric seats (${a}, ${b})`);
        stack.push("Cell"); mode = "cell";
      }
    } else if (op === "NEG") {
      const s = pop(); const b = baseSeat(s);
      if (s === "Int" || s === "MaybeInt") {
        // snir-typed-divmod-neg-xorval: wrapping neg of
        // a present Int (INT_MIN negates to itself, the
        // SNIR reading neg_cell already carries), a
        // MaybeInt side's tag read once and !_ left as
        // !_. The result seat keeps the maybe-ness:
        // present is certain exactly when the input was.
        if (s === "MaybeInt") maybeSeats = "a";
        wiring.typedDivmodNegXorval.push(where);
        stack.push(s); mode = "typed"; kind = "int";
      } else if (s === "Void") {
        // Known !_ negates to !_ by seat, no tag read
        // (present-narrowing's absent side).
        stack.push("Void"); mode = "typed"; kind = "int";
        voidSeats = "a";
      } else if (b === "Float") {
        // float-seat: NEG of Float/MaybeFloat is the
        // sign flip in place -- finite stays finite,
        // -0.0 included -- a MaybeFloat tag read once
        // and !_ left as !_. The result seat keeps
        // its maybe-ness.
        if (isMaybe(s)) maybeSeats = "a";
        stack.push(s); mode = "typed"; kind = "float";
      } else if (NUMERIC.has(b)) {
        // Char NEG rides neg_cell by name; its result
        // seat was already sound (negated code point,
        // present-certain).
        open.push(
          `${where}: NEG typed-neg-char ` +
          `(${s}), Cell helper stands`);
        stack.push(isMaybe(s) ? "MaybeInt" : "Int");
        mode = "cell";
      } else {
        open.push(`${where}: NEG of ${s}`);
        stack.push("Cell"); mode = "cell";
      }
    } else if (op === "PICK") {
      stack.push(stack[stack.length - 1 - (arg as number)] ?? "Cell");
    } else if (op === "SLIDE") {
      const top = pop(true);
      // The seats under the answer are dropped frame
      // mouths, not retained: no escape, no Bottom
      // consumption -- the answer seat stands as it is.
      const dropped = stack.splice(
        stack.length - (arg as number), arg as number);
      poppedCount += dropped.length;
      stack.push(top);
    } else if (op === "PRESENT") {
      const s = pop(true);
      mode = s === "Cell" ? "cell" : "typed";
      if (s === "Cell") open.push(`${where}: PRESENT of open cell`);
      stack.push("Int");
    } else if (op === "GET") {
      const idx = pop(); const s = pop(); const b = baseSeat(s);
      if (idx !== "Int" && idx !== "MaybeInt") {
        open.push(`${where}: GET by ${idx}`);
        stack.push("Cell"); mode = "cell";
      } else if (ELEM_OF[b]) {
        // The index is a runtime seat, so the length
        // bound cannot prove the position stands: the
        // Maybe element seat stands (its tag check with
        // it), except at exact length 0, where every
        // position answers the known !_ (区切り4c).
        const v = parseVessel(s);
        stack.push(v && v.exact === 0 && !v.maybe ? "Void"
          : maybeSeat(ELEM_OF[b] as SeatX));
        mode = "typed";
      } else if (parseCharSeq(s)) {
        // A dynamic position over a char sequence
        // (list-string-entry): the MaybeChar element
        // seat, the known !_ at exact length 0.
        const cs = parseCharSeq(s) as CharSeqSeat;
        const seat = cs.exact === 0 && !cs.maybe
          ? "Void" : "MaybeChar";
        wiring.listStringEntry.push(
          `${where}: GET ${s} -> ${seat}`);
        stack.push(seat);
        mode = "typed";
      } else if (parseProductClaim(s) || parseSeqClaim(s)) {
        // A dynamic position over a claim
        // (product-claim-vocab): a sequence claim
        // answers its maybe element seat, a product
        // the maybe join of its factor seats where
        // they join -- a heterogeneous factor row
        // declines by name, since no one seat states
        // what a runtime position lands on.
        const p = parseProductClaim(s);
        if (p) {
          const elem = p.factors.reduce<SeatX>(
            (x, f) => widenSeat(x, f), "Bottom");
          if (claimablePresent(elem)) {
            const seat = maybeSeat(elem);
            wiring.productClaim.push(
              `${where}: GET ${s} -> ${seat}`);
            stack.push(seat); mode = "typed";
          } else {
            open.push(
              `${where}: GET get-product-claim (${s}), ` +
              `factor join has no one seat, Cell result stands`);
            stack.push("Cell"); mode = "cell";
          }
        } else {
          const q = parseSeqClaim(s) as SeqClaim;
          const seat = q.exact === 0 && !q.maybe
            ? "Void" : maybeSeat(q.elem);
          wiring.productClaim.push(
            `${where}: GET ${s} -> ${seat}`);
          stack.push(seat); mode = "typed";
        }
      } else if (parseConsClaim(s)) {
        // A dynamic position over a cons claim
        // (cons-claim): the Maybe element seat where
        // head and tail elements join -- a scalar
        // reads itself at position 0 and !_ past it,
        // a vessel its element or !_ -- and a named
        // decline where they do not join.
        const elem = consElemSeat(
          parseConsClaim(s) as ConsClaim);
        if (claimablePresent(elem)) {
          const seat = maybeSeat(elem);
          wiring.consClaim.push(
            `${where}: GET ${s} -> ${seat}`);
          stack.push(seat); mode = "typed";
        } else {
          open.push(
            `${where}: GET get-cons-claim (${s}), ` +
            `element join has no one seat, Cell result stands`);
          stack.push("Cell"); mode = "cell";
        }
      } else if (b === "Struct" || b === "Range") {
        if (parseStructClaim(s)) {
          open.push(
            `${where}: GET struct-key-param-get-seat ` +
            `(${s}), a dynamic position does not state ` +
            `a key, Cell result stands`);
        }
        stack.push("Cell"); mode = "cell";
      } else if (b === "Fn") {
        stack.push("Void"); mode = "cell";
      } else if (b === "Addr") {
        stack.push("MaybeAddr"); mode = "cell";
      } else if (b === "Place") {
        // A position key on a place reads one region word.
        stack.push("MaybeInt"); mode = "cell";
      } else if (NUMERIC.has(b) || b === "Void") {
        stack.push(maybeSeat(b)); mode = "cell";
      } else {
        open.push(`${where}: GET of ${s}`);
        stack.push("Cell"); mode = "cell";
      }
    } else if (op === "GETFIELD") {
      const s = pop(); const b = baseSeat(s);
      if (b === "Struct") {
        const projected = projectTag(op, s, arg as number);
        stack.push(projected.seat); mode = projected.mode;
        fieldSlot = projected.fieldSlot;
      }
      else if (b === "Cell") {
        open.push(`${where}: GETFIELD of open cell`);
        stack.push("Cell"); mode = "cell";
      } else { stack.push("Void"); mode = "cell"; }
    } else if (op === "PGET") {
      const s = pop(); const b = baseSeat(s);
      if (ELEM_OF[b]) {
        // snir-maybe-int-arith, pattern projection: a
        // vessel seat (present or maybe) projects to
        // Maybe<element seat> -- a short vessel, an
        // absent vessel, and a !_ element all answer
        // !_, a present element answers itself. The
        // helper stands (pget_cell, as HEAD/GET keep
        // theirs); the seat is what closes, and a
        // MaybeInt projection then feeds the typed
        // arithmetic above without proving present.
        // The pattern index is static (operand >> 20),
        // so the length seat spends here too (区切り4c):
        // an index inside the lower bound of a present
        // vessel projects to the present element seat,
        // an index at or past an exact length to the
        // known !_.
        const v = parseVessel(s);
        const index = (arg as number) >> 20;
        stack.push(v && !v.maybe && index < v.min
          ? ELEM_OF[b] as SeatX
          : v && !v.maybe && v.exact !== undefined &&
              index >= v.exact ? "Void"
          : maybeSeat(ELEM_OF[b] as SeatX));
        mode = "typed";
      } else if (parseCharSeq(s)) {
        // Pattern projection over a char sequence
        // (list-string-entry): the static index
        // inside the length bound projects the Char
        // present, past an exact length the known
        // !_, otherwise MaybeChar.
        const cs = parseCharSeq(s) as CharSeqSeat;
        const index = (arg as number) >> 20;
        const seat = !cs.maybe && index < cs.min ? "Char"
          : !cs.maybe && cs.exact !== undefined &&
              index >= cs.exact ? "Void" : "MaybeChar";
        wiring.listStringEntry.push(
          `${where}: PGET ${s} ' ${index} -> ${seat}`);
        stack.push(seat);
        mode = "typed";
      } else if (parseProductClaim(s) || parseSeqClaim(s)) {
        // Pattern projection spends the claim
        // (product-claim-vocab): the static index
        // lands on one stated factor seat, present
        // where the product stands -- the pattern
        // mouth's destructuring drops the Cell seat
        // and its downstream tag/present check. Past
        // the last factor the projection is the
        // known !_ (a maybe product alike: absent or
        // short, both !_). A sequence claim projects
        // its element seat inside the bound, as a
        // vessel does.
        const index = (arg as number) >> 20;
        const p = parseProductClaim(s);
        const seat = p
          ? (index >= p.factors.length ? "Void"
            : p.maybe
              ? maybeSeat(p.factors[index] as SeatX)
              : p.factors[index] as SeatX)
          : (() => {
              const q = parseSeqClaim(s) as SeqClaim;
              return !q.maybe && index < q.min ? q.elem
                : !q.maybe && q.exact !== undefined &&
                    index >= q.exact ? "Void"
                : maybeSeat(q.elem);
            })();
        wiring.productClaim.push(
          `${where}: PGET ${s} ' ${index} -> ${seat}`);
        stack.push(seat);
        mode = "typed";
      } else if (parseConsClaim(s)) {
        // Pattern projection spends the cons claim
        // (cons-claim): position 0 is the head seat
        // present under both readings (a scalar reads
        // itself there, a vessel its first element) --
        // the pattern mouth's destructuring drops the
        // Cell seat and its downstream tag check.
        // Past the head the projection is the Maybe
        // tail factor/element seat (the collapsed
        // head answers !_ there), and past an exact
        // tail length the known !_.
        const index = (arg as number) >> 20;
        const c = parseConsClaim(s) as ConsClaim;
        let seat: SeatX;
        if (index === 0) {
          seat = c.maybe ? maybeSeat(c.head) : c.head;
        } else {
          const tp = parseProductClaim(c.tail);
          const tv = vesselClaimOf(c.tail);
          const exactLen = tp ? tp.factors.length
            : tv?.exact;
          seat = exactLen !== undefined &&
              index - 1 >= exactLen
            ? "Void"
            : maybeSeat(tp
              ? tp.factors[index - 1] as SeatX
              : tailElemSeat(c.tail));
          if (!claimablePresent(presentPartSeat(seat)) &&
              seat !== "Void") {
            open.push(
              `${where}: PGET pget-cons-claim (${s} ' ` +
              `${index}), tail element join has no one ` +
              `seat, Cell result stands`);
            seat = "Cell";
          }
        }
        wiring.consClaim.push(
          `${where}: PGET ${s} ' ${index} -> ${seat}`);
        stack.push(seat);
        mode = seat === "Cell" ? "cell" : "typed";
      } else if (b === "Struct") {
        // A struct binds by field name: the name claim
        // spends here (name-as-seat-claim), or the
        // field seat decline stands named.
        const projected = projectTag(
          op, s, (arg as number) & 0xfffff);
        stack.push(projected.seat); mode = projected.mode;
        fieldSlot = projected.fieldSlot;
      } else if (b === "Range") {
        open.push(
          `${where}: PGET pget-range-seat (${s}), ` +
          `Cell result stands`);
        stack.push("Cell"); mode = "cell";
      } else if (s === "Cell") {
        open.push(`${where}: PGET of open cell`);
        stack.push("Cell"); mode = "cell";
      } else if (b === "Fn") {
        stack.push("Void"); mode = "cell";
      } else if (b === "Addr") {
        stack.push("MaybeAddr"); mode = "cell";
      } else if (b === "Place") {
        // pget_cell reads a place by position, as GET.
        stack.push("MaybeInt"); mode = "cell";
      } else if (NUMERIC.has(b) || b === "Void") {
        stack.push(maybeSeat(b)); mode = "cell";
      } else {
        open.push(`${where}: PGET of ${s}`);
        stack.push("Cell"); mode = "cell";
      }
    } else if (op === "RANGE") {
      const r = pop(); const l = pop();
      const bl = baseSeat(l); const br = baseSeat(r);
      const leftOk = bl === "Int" || bl === "Char" || bl === "Range" || l === "Void";
      const rightOk = br === "Int" || br === "Char" || r === "Void";
      // A written !_ end/step seat voids the whole range
      // (range-end-void), as a !_ start does.
      if (leftOk && rightOk && l !== "Void" && r !== "Void") {
        stack.push(isMaybe(l) || isMaybe(r)
          ? "MaybeRange" : "Range");
      }
      else if (leftOk && rightOk) stack.push("Void");
      else {
        open.push(`${where}: RANGE over ${l} and ${r} has no code`);
        stack.push("Cell");
      }
      mode = "cell";
    } else if (op === "SLICE" || op === "GETONE" || op === "SPREAD") {
      if (op === "SLICE") pop();
      pop();
      const s = pop(); const b = baseSeat(s);
      const v = parseVessel(s);
      if (b === "Place") {
        // Open slice / spread advances the place (Maybe:
        // a bounded place slice answers !_); GETONE is
        // the one-position vessel of places.
        stack.push(op === "GETONE" ? "Cell" : "MaybePlace");
      }
      else if (b === "Struct") {
        // A slice/spread/getone over a structure
        // answers the structure of the standing pairs
        // or !_ where none stand (list-string-entry
        // seat correction: the plain Struct seat
        // claimed present where the empty slice is
        // !_); a key claim does not ride it, the
        // standing keys are the runtime bounds' to
        // state.
        if (parseStructClaim(s)) {
          open.push(
            `${where}: ${op} struct-key-param-slice-seat ` +
            `(${s}), the key claim does not ride a ` +
            `slice/spread, plain Struct seat stands`);
        }
        stack.push("MaybeStruct");
      } else if (op === "SLICE") {
        // The slice collapse stands in the seat
        // (list-string-entry): Maybe cons of the
        // element seat, or the Maybe sequence claim
        // where the element keeps its段. A Range
        // slice's element kind (Int or Char terms)
        // no seat states, and a heterogeneous
        // element join has no one seat: both decline
        // by name, the Cell result standing.
        const seat = sliceSeatOf(s);
        if (seat !== undefined) {
          wiring.listStringEntry.push(
            `${where}: SLICE ${s} -> ${seat}`);
          stack.push(seat);
        } else {
          open.push(
            `${where}: SLICE ${b === "Range"
              ? "list-string-entry-slice-range"
              : "list-string-entry-slice-seat"} (${s}), ` +
            `Cell result stands`);
          stack.push("Cell");
        }
      } else if (op === "GETONE") {
        // The one-position vessel at the element join
        // (list-string-entry), never the first factor
        // alone.
        const seat = getoneSeatOf(s);
        if (seat !== undefined) {
          if (parseCharSeq(s) || parseProductClaim(s) ||
              parseConsClaim(s)) {
            wiring.listStringEntry.push(
              `${where}: GETONE ${s} -> ${seat}`);
          } else if (isClaimSeat(s)) {
            wiring.productClaim.push(
              `${where}: GETONE ${s} -> ${seat}`);
          }
          stack.push(seat);
        } else {
          open.push(
            `${where}: GETONE ${b === "Range"
              ? "list-string-entry-getone-range"
              : "list-string-entry-getone-seat"} (${s}), ` +
            `Cell result stands`);
          stack.push("Cell");
        }
      } else if (v) {
        // The spread rest never melts and stands present
        // where the vessel stands; the from position is
        // a runtime seat, so the length drops to the
        // plain vessel seat (区切り4c).
        stack.push(vesselSeat(v.base, 0, undefined, v.maybe));
      } else if (parseCharSeq(s)) {
        // The char sequence spread rest stands present
        // where the sequence stands (the empty Str /
        // empty vessel past the end), length dropped
        // to the plain claim at the runtime from.
        const cs = parseCharSeq(s) as CharSeqSeat;
        const seat = charSeqSeat(0, undefined, cs.maybe);
        wiring.listStringEntry.push(
          `${where}: SPREAD ${s} -> ${seat}`);
        stack.push(seat);
      } else if (parseConsClaim(s)) {
        // The cons claim spreads to the plain sequence
        // claim of the element join where it stands
        // (cons-claim), named where it does not.
        const c = parseConsClaim(s) as ConsClaim;
        const elem = consElemSeat(c);
        if (claimablePresent(elem)) {
          const seat = seqClaimSeat(elem, 0,
            undefined, c.maybe);
          wiring.consClaim.push(
            `${where}: SPREAD ${s} -> ${seat}`);
          stack.push(seat);
        } else {
          open.push(
            `${where}: SPREAD spread-cons-claim ` +
            `(${s}), element join has no vessel ` +
            `reading, Cell result stands`);
          stack.push("Cell");
        }
      } else if (isClaimSeat(s)) {
        // The claim spreads to the plain sequence
        // claim of the factor/element join
        // (product-claim-vocab), a heterogeneous row
        // declining by name.
        const p = parseProductClaim(s);
        const q = parseSeqClaim(s);
        if (q) {
          const seat = seqClaimSeat(q.elem, 0,
            undefined, q.maybe);
          wiring.productClaim.push(
            `${where}: SPREAD ${s} -> ${seat}`);
          stack.push(seat);
        } else {
          const elem = (p as ProductClaim).factors
            .reduce<SeatX>(
              (x, f) => widenSeat(x, f), "Bottom");
          if (claimablePresent(elem)) {
            const seat = seqClaimSeat(elem, 0,
              undefined, (p as ProductClaim).maybe);
            wiring.productClaim.push(
              `${where}: SPREAD ${s} -> ${seat}`);
            stack.push(seat);
          } else {
            open.push(
              `${where}: SPREAD spread-product-claim ` +
              `(${s}), factor join has no vessel ` +
              `reading, Cell result stands`);
            stack.push("Cell");
          }
        }
      } else if (NUMERIC.has(b)) {
        // A scalar spread stands itself or the empty
        // vessel past its one element: no cons claim
        // states that union (the empty vessel has no
        // head factor), so it declines by name.
        open.push(
          `${where}: SPREAD list-string-entry-spread-scalar ` +
          `(${s}), Cell result stands`);
        stack.push("Cell");
      } else if (b === "Range") {
        open.push(
          `${where}: SPREAD list-string-entry-spread-range ` +
          `(${s}), Cell result stands`);
        stack.push("Cell");
      } else if (b === "Void") stack.push("Void");
      else {
        open.push(`${where}: ${op} of ${s}`);
        stack.push("Cell");
      }
      mode = "cell";
    } else if (op === "REST") {
      const idCount = (arg as number) & 0xfffff;
      const restIdProv = prov.slice(stack.length - idCount);
      for (let j = 0; j < idCount; j++) pop();
      const s = pop(); const b = baseSeat(s);
      const v = parseVessel(s);
      const from = (arg as number) >> 20;
      if (v && from > 0) {
        // Length transfer (区切り4c): the rest past a
        // pattern position is that much shorter, and
        // stands present where the vessel stands (an
        // empty rest is the empty vessel, never melted).
        const exact = v.exact !== undefined
          ? Math.max(v.exact - from, 0) : undefined;
        stack.push(vesselSeat(v.base,
          Math.max(v.min - from, 0), exact, v.maybe));
      } else if (v) {
        // A rest at position 0 is the whole receive: a
        // single standing element binds itself, so the
        // vessel seat stands only where the length
        // excludes 1 (exact 0 or 2+, lower bound 2+);
        // exact 1 answers the element seat, and the
        // remaining union declines by name instead of
        // claiming a vessel a scalar could stand in.
        if (v.base === "Str") {
          // A string rest never collapses to its char.
          stack.push(s);
        } else if (!v.maybe && v.exact === 1) {
          stack.push(ELEM_OF[v.base] as SeatX);
        } else if (v.min >= 2 || v.exact === 0) {
          stack.push(vesselSeat(v.base, v.min, v.exact, v.maybe));
        } else if (!v.maybe && v.min >= 1) {
          // The collapse union stands as a cons claim
          // (cons-claim): the single element alone or
          // the vessel, head factor beside tail vessel.
          const seat = consSeat(ELEM_OF[v.base] as SeatX,
            vesselSeat(v.base, v.min - 1,
              v.exact !== undefined ? v.exact - 1 : undefined));
          wiring.consClaim.push(
            `${where}: REST ${s} -> ${seat}`);
          stack.push(seat);
        } else {
          open.push(
            `${where}: REST rest-collapse-union (${s}), ` +
            `Cell result stands`);
          stack.push("Cell");
        }
      } else if (parseCharSeq(s)) {
        // The char sequence rests (list-string-entry):
        // past a pattern position the shorter claim
        // stands present where the sequence stands
        // (an empty rest is the empty Str / empty
        // vessel, never melted); a whole receive at
        // lower bound 2+ stands itself, at lower
        // bound 1 as the cons claim (a one-char
        // vessel collapses to its Char, a one-char
        // Str stands as the vessel reading), and at
        // plain length declines by name -- the empty
        // vessel beside the collapsed Char has no
        // one seat.
        const cs = parseCharSeq(s) as CharSeqSeat;
        if (from > 0) {
          const exact = cs.exact !== undefined
            ? Math.max(cs.exact - from, 0) : undefined;
          const seat = charSeqSeat(
            Math.max(cs.min - from, 0), exact, cs.maybe);
          wiring.listStringEntry.push(
            `${where}: REST ${s} -> ${seat}`);
          stack.push(seat);
        } else if (cs.min >= 2 || cs.exact === 0) {
          wiring.listStringEntry.push(
            `${where}: REST ${s} -> ${s}`);
          stack.push(s);
        } else if (!cs.maybe && cs.min >= 1) {
          const seat = consSeat("Char",
            charSeqSeat(cs.min - 1,
              cs.exact !== undefined ? cs.exact - 1
                : undefined));
          wiring.listStringEntry.push(
            `${where}: REST ${s} -> ${seat}`);
          stack.push(seat);
        } else {
          open.push(
            `${where}: REST list-string-entry-rest-collapse ` +
            `(${s}), Cell result stands`);
          stack.push("Cell");
        }
      } else if (parseConsClaim(s)) {
        // The cons claim rests (cons-claim): at
        // position 0 the whole receive is itself --
        // the collapse already stands in the seat.
        // Past the head the rest is a vessel under
        // both readings (the collapsed head rests to
        // the empty vessel, a vessel to its tail), so
        // the element join stands at lower bound 0
        // where it joins, named where it does not.
        const c = parseConsClaim(s) as ConsClaim;
        if (from === 0) {
          wiring.consClaim.push(
            `${where}: REST ${s} -> ${s}`);
          stack.push(s);
        } else {
          const elem = consElemSeat(c);
          if (claimablePresent(elem)) {
            const seat = seqClaimSeat(elem, 0,
              undefined, c.maybe);
            wiring.consClaim.push(
              `${where}: REST ${s} -> ${seat}`);
            stack.push(seat);
          } else {
            open.push(
              `${where}: REST rest-cons-claim (${s}), ` +
              `element join has no vessel reading, ` +
              `Cell result stands`);
            stack.push("Cell");
          }
        }
      } else if (isClaimSeat(s)) {
        // The claim rests by factor position
        // (product-claim-vocab): past a pattern
        // position the remaining factors stand as
        // their product (the empty vessel past the
        // last), a sequence claim that much shorter.
        // A rest at position 0 is the whole receive:
        // a product of two or more factors stands as
        // itself, a single factor binds itself, a
        // maybe product's collapse union declines by
        // name, as a vessel's does.
        const p = parseProductClaim(s);
        const q = parseSeqClaim(s);
        let seat: SeatX | undefined;
        if (p && from > 0) {
          seat = from >= p.factors.length
            ? (p.maybe
              ? maybeSeat(vesselSeat("[Int ~Int]", 0, 0))
              : vesselSeat("[Int ~Int]", 0, 0))
            : productSeat(p.factors.slice(from), p.maybe);
        } else if (p && !p.maybe && p.factors.length === 1) {
          seat = p.factors[0] as SeatX;
        } else if (p && !p.maybe) {
          seat = s;
        } else if (q && from > 0) {
          const exact = q.exact !== undefined
            ? Math.max(q.exact - from, 0) : undefined;
          seat = seqClaimSeat(q.elem,
            Math.max(q.min - from, 0), exact, q.maybe);
        } else if (q && !q.maybe && q.exact === 1) {
          seat = q.elem;
        } else if (q && (q.min >= 2 || q.exact === 0)) {
          seat = s;
        } else if (q && !q.maybe && q.min >= 1) {
          // The collapse union as a cons claim
          // (cons-claim), the sequence reading.
          seat = consSeat(q.elem,
            seqClaimSeat(q.elem, q.min - 1,
              q.exact !== undefined ? q.exact - 1
                : undefined));
          wiring.consClaim.push(
            `${where}: REST ${s} -> ${seat}`);
        }
        if (seat === undefined) {
          open.push(
            `${where}: REST rest-collapse-union (${s}), ` +
            `Cell result stands`);
          stack.push("Cell");
        } else {
          if (!parseConsClaim(seat)) {
            wiring.productClaim.push(
              `${where}: REST ${s} -> ${seat}`);
          }
          stack.push(seat);
        }
      } else if (b === "Struct") {
        // The key claim rests (struct-key-param): the
        // unused keys stand on in claim order, an
        // ordered rest keeping its pair order (the
        // runtime rest is the unused pairs in order),
        // an exact rest with no key left answering the
        // known !_ (rest_cell counts no unused pair).
        // Used names whose provenance was lost decline
        // the claim by name, never a guessed remainder.
        const claim = parseStructClaim(s);
        if (!claim) {
          stack.push(isMaybe(s) ? "MaybeStruct" : "Struct");
        } else {
          const used = restIdProv.map((id) => id !== undefined
            ? nameCtx?.fieldNames.get(id) : undefined);
          if (!nameCtx || used.some((n) => n === undefined ||
              nameCtx.collidedNames.has(n as string))) {
            open.push(
              `${where}: REST struct-key-param-rest-names ` +
              `(${s}), the used key names are not ` +
              `carried, plain Struct seat stands`);
            stack.push(claim.maybe ? "MaybeStruct" : "Struct");
          } else {
            const usedSet = new Set(used as string[]);
            const rest = new Map([...claim.fields]
              .filter(([n]) => !usedSet.has(n)));
            const seat = rest.size === 0 &&
                structClaimExact(claim)
              ? "Void"
              : rest.size === 0
                ? (claim.maybe ? "MaybeStruct" : "Struct")
                : structClaimSeat(rest, claim.maybe,
                    claim.exact, claim.ordered);
            wiring.structKeyParam.push(
              `${where}: REST ${s} -> ${seat}`);
            stack.push(seat);
          }
        }
      }
      else if (b === "Range" || NUMERIC.has(b)) stack.push("Cell");
      else if (b === "Void") stack.push("Void");
      else {
        open.push(`${where}: REST of ${s}`);
        stack.push("Cell");
      }
      mode = "cell";
    } else if (op === "MAT") {
      const s = pop(); const b = baseSeat(s);
      const v = parseVessel(s);
      if (v && v.base === "Str") {
        // Materialize of a Str is its char sequence
        // collapsed like a row (list-string-entry):
        // empty is !_, one char stands alone, a
        // longer string the char vessel -- the Maybe
        // cons claim of Char beside the char vessel
        // one shorter than the shortest standing
        // vessel. Exact length 0 is the known !_.
        const seat = v.exact === 0 && !v.maybe ? "Void"
          : maybeSeat(consSeat("Char",
              vesselSeat("[Char ~Char]", 1)));
        wiring.listStringEntry.push(
          `${where}: MAT ${s} -> ${seat}`);
        stack.push(seat);
      } else if (parseCharSeq(s)) {
        // Materialize of a char sequence at lower
        // bound 1+ is the same Maybe cons claim (the
        // Str side collapses, the vessel side stands
        // itself as the vessel reading); at plain
        // length the empty vessel stands where the
        // empty string answers !_, a union no seat
        // states, declined by name.
        const cs = parseCharSeq(s) as CharSeqSeat;
        if (cs.exact === 0 && !cs.maybe) {
          // "" materialises to !_, [] to itself: the
          // Maybe empty vessel claim.
          const seat = maybeSeat(
            vesselSeat("[Char ~Char]", 0, 0));
          wiring.listStringEntry.push(
            `${where}: MAT ${s} -> ${seat}`);
          stack.push(seat);
        } else if (!cs.maybe && cs.min >= 1) {
          const seat = maybeSeat(consSeat("Char",
            vesselSeat("[Char ~Char]", 0)));
          wiring.listStringEntry.push(
            `${where}: MAT ${s} -> ${seat}`);
          stack.push(seat);
        } else {
          open.push(
            `${where}: MAT list-string-entry-mat-charseq ` +
            `(${s}), Cell result stands`);
          stack.push("Cell");
        }
      } else if (v) {
        // Materialize of a list is the list itself,
        // length and all (区切り4c).
        stack.push(s);
      } else if (isClaimSeat(s)) {
        // Materialize of a claimed vessel is itself,
        // factor/element claim and all
        // (product-claim-vocab); a cons claim
        // materializes as itself under both readings.
        if (parseConsClaim(s)) {
          wiring.consClaim.push(`${where}: MAT ${s}`);
        } else {
          wiring.productClaim.push(`${where}: MAT ${s}`);
        }
        stack.push(s);
      } else if (b === "Struct") {
        // Materialize of a claimed structure is itself,
        // key claim and pair order and all
        // (struct-key-param).
        if (parseStructClaim(s)) {
          wiring.structKeyParam.push(`${where}: MAT ${s}`);
        }
        stack.push(s);
      } else if (NUMERIC.has(b)) {
        stack.push(isMaybe(s) ? maybeSeat(b) : b);
      }
      else if (b === "Range") {
        // Materialize of a Range is its term sequence
        // collapsed like a row, at an element kind
        // (Int or Char terms) no seat states.
        open.push(
          `${where}: MAT list-string-entry-mat-range ` +
          `(${s}), Cell result stands`);
        stack.push("Cell");
      }
      else if (VESSEL.has(b)) stack.push("Cell");
      else if (b === "Void") stack.push("Void");
      else { open.push(`${where}: MAT of ${s}`); stack.push("Cell"); }
      mode = "cell";
    } else if (op === "JMP") {
      snapshotAt(arg as number);
      reachable = false;
    } else if (op === "EMIT") {
      const s = stack[stack.length - 1] ?? "Cell";
      if (["Int", "Float", "Char", "Str"].includes(baseSeat(s))) mode = "typed";
      else if (parseCharSeq(s)) {
        // EMIT prints a Str and not a char vessel:
        // the kind decides, so the CharSeq claim
        // declines by name and the helper reads the
        // tag (list-string-entry).
        open.push(
          `${where}: EMIT list-string-entry-emit (${s}), ` +
          `Cell helper stands`);
        mode = "cell";
      }
      else { open.push(`${where}: EMIT of ${s}`); mode = "cell"; }
      // timer-seat: a write-once EMIT of a present
      // scalar seat is the write face a deadline /
      // completion claim would stand on; a Maybe seat
      // states no present claim and records nothing
      // (timer-seat-io-seat-open, ledger name).
      if (["Int", "Float", "Char", "Str"].includes(s)) {
        wiring.timerSeat.push(timerWriteCandidate(where, s));
      }
    } else if (op === "JZ") {
      const s = pop();
      if (s === "Int") mode = "typed";
      else if (s === "MaybeInt") {
        // snir-maybe-int-arith: the tag check stands
        // (jump only on a present Int zero; !_ falls
        // through), the seat is what closes.
        mode = "typed"; maybeSeats = "a";
        wiring.maybeIntArith.push(where);
      }
      else if (s === "Float" || s === "MaybeFloat") {
        // float-seat: JZ jumps only on an Int zero; a
        // Float/MaybeFloat cell (tag 3 or 0, 0.0 and
        // -0.0 included) never stands there, so the
        // word is a drop and the jump never stands --
        // no tag read, the seat carries it.
        mode = "typed"; kind = "float";
        if (s === "MaybeFloat") maybeSeats = "a";
      }
      else { open.push(`${where}: JZ on ${s}`); mode = "cell"; }
      // Present narrowing (区切り4f): a PRESENT
      // witness read here states the tested value
      // present on the fallthrough and absent on
      // the jump side, so every copy of that value
      // still standing narrows with it -- the
      // present part seat one way, Void the other.
      // A Cell copy narrows to Void on the absent
      // side (absence is the whole claim) and keeps
      // Cell on the present side, where no kind is
      // stated (present-narrowing-cell-kind). A
      // present-certain copy keeps its seat on the
      // absent side: unreachable there, and Void
      // would widen the merge back to Maybe. Bottom
      // is unlanded either way and stands.
      const tested = forwardOnly
        ? witnessBefore[stackBefore - 1] : undefined;
      const kindTested = forwardOnly
        ? kindWitnessBefore[stackBefore - 1] : undefined;
      const known = forwardOnly
        ? knownBefore[stackBefore - 1] : undefined;
      if (tested !== undefined || kindTested !== undefined ||
          known !== undefined) {
        const narrow = (
          seat: SeatX, present: boolean,
        ): SeatX => present
          ? (isMaybe(seat) ? presentPartSeat(seat) : seat)
          : (isMaybe(seat) || seat === "Cell"
            ? "Void" : seat);
        // Cell-kind narrowing: the ISFN fallthrough
        // states tag 8, the Fn kind uniquely; the jump
        // side states non-Fn, exact only for MaybeFn
        // (Void), a Cell copy standing by name.
        const narrowKind = (
          seat: SeatX, fn: boolean,
        ): SeatX => fn
          ? (seat === "Cell" || seat === "MaybeFn"
            ? "Fn" : seat)
          : (seat === "MaybeFn" ? "Void" : seat);
        const presentSide = stack.map((seat, j) =>
          tested !== undefined &&
            originBefore[j] === tested
            ? narrow(seat, true)
            : kindTested !== undefined &&
                originBefore[j] === kindTested
              ? narrowKind(seat, true) : seat);
        const absentSide = stack.map((seat, j) =>
          tested !== undefined &&
            originBefore[j] === tested
            ? narrow(seat, false)
            : kindTested !== undefined &&
                originBefore[j] === kindTested
              ? narrowKind(seat, false) : seat);
        const changes = (
          side: SeatX[], origin: number | undefined,
        ): string[] => [...new Set(stack.flatMap(
          (seat, j) => origin !== undefined &&
              originBefore[j] === origin &&
              side[j] !== seat
            ? [`${seat}->${side[j]}`] : []))];
        const presentChanges = known === 0
          ? [] : changes(presentSide, tested);
        const absentChanges = known === 1
          ? [] : changes(absentSide, tested);
        if (presentChanges.length > 0 ||
            absentChanges.length > 0) {
          wiring.presentNarrowing.push(
            `${where}: JZ` +
            (presentChanges.length > 0
              ? ` present ${presentChanges.join(" ")}`
              : "") +
            (absentChanges.length > 0
              ? ` absent ${absentChanges.join(" ")}`
              : ""));
        }
        const fnChanges = known === 0
          ? [] : changes(presentSide, kindTested);
        const nonFnChanges = known === 1
          ? [] : changes(absentSide, kindTested);
        const nonFnCell = kindTested !== undefined &&
          known !== 1 && stack.some((seat, j) =>
            originBefore[j] === kindTested &&
            seat === "Cell");
        if (fnChanges.length > 0 ||
            nonFnChanges.length > 0) {
          wiring.cellKindNarrowing.push(
            `${where}: JZ isfn` +
            (fnChanges.length > 0
              ? ` fn ${fnChanges.join(" ")}` : "") +
            (nonFnChanges.length > 0
              ? ` nonfn ${nonFnChanges.join(" ")}`
              : "") +
            (nonFnCell
              ? " nonfn Cell stands" +
                " (cell-kind-isfn-nonfn)" : ""));
        }
        // A seat-determined witness has one
        // unreachable side: only the reachable
        // side's snapshot/narrowing stands.
        if (known !== 1) {
          snapshotAt(arg as number, absentSide);
        }
        stack = presentSide;
        if (known === 0) reachable = false;
      } else {
        snapshotAt(arg as number);
      }
    } else if (op === "CLOSURE") {
      const text = arg as string;
      const cut = text.lastIndexOf(":");
      const name = text.slice(0, cut);
      const n = Number(text.slice(cut + 1));
      const info = fns.get(name);
      if (info?.kind === "compose" && n === info.captures &&
          info.captures >= 1 && info.arity === 1) {
        // checkfn-capture-claim: the capture seats are
        // the bound claim of the compose identity seat,
        // per closure instance. Defining is cloning:
        // the CLOSURE site is the definition moment
        // where the stage claims are fixed as a
        // snapshot, and the APPLY of the claim reads
        // the chain at the mouth positions the claim
        // states. The captures are not escapes; every
        // other consumption of the claim escapes the
        // identities it carries (seatIdentities reads
        // the bound row). A claim spelling past the cap
        // declines by name and the captures escape, as
        // a capped join does.
        const caps = stack.splice(stack.length - n, n);
        poppedCount += caps.length;
        if (caps.length !== n) {
          caps.forEach((s) => noteEscapeSeat(s));
          open.push(
            `${where}: CLOSURE checkfn-capture-claim-frame ` +
            `(${name} captures ${n}, stack states ` +
            `${caps.length}), captures escape`);
          stack.push(`Fn:${name}`); mode = "cell";
        } else {
        if (caps.some((s) => s === "Cell" ||
            VESSEL.has(baseSeat(s)) || isClaimSeat(s))) {
          open.push(
            `${where}: CLOSURE capture on a dynamic seat ` +
            `($/@ A/B ruling pending)`);
        }
        const rows = wiring.captureCandidates.get(name) ?? [];
        rows.push([...caps]);
        wiring.captureCandidates.set(name, rows);
        const claim = fnClaimSeat(name, caps);
        if (claim.length > 256) {
          caps.forEach((s) => noteEscapeSeat(s));
          open.push(
            `${where}: CLOSURE checkfn-capture-claim-cap ` +
            `(${name} capture claim past the spelling ` +
            `cap), plain Fn seat stands`);
          stack.push(`Fn:${name}`);
        } else {
          wiring.captureClaim.push(
            `${where}: CLOSURE ${name} capture ` +
            `[${caps.join(", ")}]`);
          stack.push(claim);
        }
        mode = "cell";
        }
      } else {
        if (info?.kind === "compose") {
          open.push(
            `${where}: CLOSURE checkfn-capture-claim-frame ` +
            `(${name} captures ${n}, frame states ` +
            `${info.captures} captures arity ` +
            `${info.arity}), captures escape`);
        }
        const caps = spliceItems(n, true);
        if (caps.some((s) => s === "Cell" ||
            VESSEL.has(baseSeat(s)) || isClaimSeat(s))) {
          open.push(
            `${where}: CLOSURE capture on a dynamic seat ` +
            `($/@ A/B ruling pending)`);
        }
        // Identity seat: the closure names its definition
        // until an APPLY head, an escape, or a widening
        // join spends it (seat wiring, see SeatWiring).
        stack.push(`Fn:${name}`); mode = "cell";
      }
    } else if (op === "APPLY" || op === "MAPAPPLY") {
      const argSeat = pop();
      const fnSeat = pop(true, false, false);
      if (fnSeat === "Cell") {
        open.push(`${where}: ${op} of open cell`);
      } else if (baseSeat(fnSeat) !== "Fn" &&
                 fnSeat !== "Void" && fnSeat !== "Bottom") {
        open.push(`${where}: ${op} head seat ${fnSeat}`);
      }
      const headName = identityName(fnSeat);
      const headKind = headName !== undefined
        ? syntheticKind(fns, headName) : undefined;
      const headSeat = headName !== undefined
        ? ctx.get(headName) : undefined;
      if (op === "MAPAPPLY") {
        // Mapping a definition itself feeds it element
        // seats this wiring does not join: an escape
        // (typed-mapapply-generic-fn territory). A pf
        // head is the map kernel's own shape; its capture
        // seat is 3b's join, not recorded here -- a pf
        // identity is a static kind decline either way.
        noteEscapeSeat(fnSeat);
        // gpgpu-kernel-seat: a map over a present
        // vessel is the elementwise lane shape; the
        // result seat stays Cell (the collapse union
        // is mapapply-result-collapse), so the claim
        // records buffer/length/element and names the
        // execution open, nothing more.
        const mapVessel = parseVessel(argSeat);
        if (mapVessel && !mapVessel.maybe) {
          wiring.gpgpuKernelSeat.push(kernelCandidate(
            where, "map", argSeat, mapVessel, "Cell"));
        }
        stack.push("Cell"); mode = "cell";
      } else if (headKind && headName !== undefined) {
        // APPLY seat transfer: the argument seat is an
        // entry candidate for the synthetic definition.
        // A spreading APPLY (mode 1/2) at a fold/map
        // head does not spread: the synthetic kinds take
        // the vessel whole at their one mouth (the
        // spread reading feeds plain/seats/range kinds
        // mouth by mouth, never fold/map), so the
        // candidate is the argument seat as it stands --
        // a vessel literal straight in carries its
        // counted length seat into the fold entry
        // (区切り4c) and the typed loop fires there. A
        // fold over a present vessel seat answers
        // Maybe<element> (empty vessel is !_), exact
        // length 0 the known !_ itself; every other
        // argument seat (Maybe/Cell/scalar) answers Cell
        // honestly -- the partial-application and
        // survival readings stand there. A map answers
        // Cell: its collapse union (empty !_ / singleton
        // scalar / vessel) has no seat vocabulary yet
        // (mapapply-result-collapse, named open).
        // Only the present part enters the mouth, as at
        // a general APPLY (区切り4e): a Void argument
        // binds nothing and the identity stands partial,
        // a Maybe argument contributes its present part
        // to the entry join while the result stays the
        // value/partial union, Cell.
        if (argSeat === "Void") {
          stack.push(fnSeat); mode = "cell";
        } else {
          const cand = isMaybe(argSeat)
            ? presentPartSeat(argSeat) : argSeat;
          const list = wiring.candidates.get(headName) ?? [];
          list.push(cand);
          wiring.candidates.set(headName, list);
          const argVessel = parseVessel(argSeat);
          // A fold over a claim (product-claim-vocab):
          // Int factors fold present Int at exact
          // arity, a sequence claim folds its element
          // seat at its bound, as a vessel does.
          const argProduct = parseProductClaim(argSeat);
          const argSeq = parseSeqClaim(argSeat);
          const argCons = parseConsClaim(argSeat);
          const claimElem = headKind === "fold"
            ? (argProduct && !argProduct.maybe &&
                argProduct.factors.every((f) => f === "Int")
              ? "Int" as SeatX
              : argSeq && !argSeq.maybe
                ? argSeq.elem
                : argCons && !argCons.maybe &&
                    claimablePresent(consElemSeat(argCons))
                  ? consElemSeat(argCons) : undefined)
            : undefined;
          const argCharSeq = parseCharSeq(argSeat);
          const elem = headKind === "fold" && argVessel &&
              !argVessel.maybe
            ? ELEM_OF[argVessel.base]
            : headKind === "fold" && argCharSeq &&
                !argCharSeq.maybe
              ? "Char" as SeatX : claimElem;
          // The fold result reads the length the same
          // way the FOLDOP word does (区切り4d): a
          // counted row (`[+] [1 2 3]`) or a pin-length
          // mouth (`f: xs? [+] xs` under
          // `[Int ~Int]@>=2`) folds present Int for
          // +,-,* -- the synthetic name carries the op
          // index -- where the plain vessel seat kept
          // MaybeInt and its downstream tag check.
          // Every other fold op and element seat keeps
          // the Maybe reading the FOLDOP decline names.
          const foldOp = /fold(\d+)$/u.exec(headName);
          const foldPresent = elem === "Int" &&
            ((argVessel !== undefined &&
              argVessel.min >= 1) ||
             (argProduct !== undefined &&
              !argProduct.maybe) ||
             (argCons !== undefined &&
              !argCons.maybe)) &&
            foldOp !== null && Number(foldOp[1]) <= 2;
          if (claimElem !== undefined) {
            if (argCons) {
              wiring.consClaim.push(
                `${where}: APPLY fold ${argSeat} -> ` +
                `${foldPresent ? elem : maybeSeat(elem as SeatX)}`);
            } else {
              wiring.productClaim.push(
                `${where}: APPLY fold ${argSeat} -> ` +
                `${foldPresent ? elem : maybeSeat(elem as SeatX)}`);
            }
          }
          stack.push(elem === "Char" &&
              !(argCharSeq !== undefined &&
                argCharSeq.exact === 0)
            ? "Cell"
            : elem
            ? (argVessel?.exact === 0 ||
               (argSeq !== undefined && !argSeq.maybe &&
                argSeq.exact === 0) ||
               (argCharSeq !== undefined &&
                argCharSeq.exact === 0)) ? "Void"
              : foldPresent ? elem : maybeSeat(elem)
            : "Cell");
          mode = "cell";
        }
      } else if (headName !== undefined &&
          fns.get(headName)?.kind === "identity" &&
          (fns.get(headName)?.captures ?? -1) === 0 &&
          (parseFnClaim(fnSeat)?.bound.length ?? -1) === 0) {
        // The identity stage a !_ compose stage drops
        // to (checkfn-capture-claim): its answer seat
        // is the argument seat itself, present part
        // beside a Maybe argument (the partial
        // application stands on the absent side, so
        // the union rides Cell), and a !_ argument
        // binds nothing and the claim stands. No
        // candidate records: the identity definition
        // keeps its entry-inference-kind decline, and
        // no mouth seat is claimed for it.
        if (argSeat === "Void") {
          stack.push(fnSeat);
        } else if (isMaybe(argSeat)) {
          stack.push("Cell");
        } else {
          stack.push(argSeat);
        }
        mode = "cell";
      } else if (headName !== undefined &&
          fns.get(headName)?.kind === "compose" &&
          (fns.get(headName)?.captures ?? 0) >= 1 &&
          (fns.get(headName)?.arity ?? -1) === 1 &&
          parseFnClaim(fnSeat) !== undefined &&
          (parseFnClaim(fnSeat)?.bound.length ?? -1) ===
            (fns.get(headName)?.captures ?? -2)) {
        // checkfn-capture-claim chain: the bound claim
        // states the stage seats of this closure
        // instance, and the APPLY reads the chain in
        // this step -- each stage applied mode 2 (the
        // compose body's own reading: a stage's answer
        // spreads as it stands) to the previous answer
        // seat, through the same APPLY seat rules a
        // direct head reads, so stage candidates,
        // partial declines and escapes record exactly
        // as at a direct site. A !_ argument binds
        // nothing and the claim stands; a Maybe
        // argument contributes its present part and
        // answers Cell, the partial application beside
        // the answer. The shared body records no
        // candidate (its capture join is the Fn kind
        // alone); this chain is the recorder, and it
        // stands only where the claim determines the
        // stages uniquely -- a claim joined with a
        // different claim has already widened to Fn
        // and escaped its stages at the join.
        const stages = (parseFnClaim(fnSeat) as FnClaim).bound;
        if (argSeat === "Void") {
          wiring.captureClaim.push(
            `${where}: APPLY ${headName} capture-chain ` +
            `[${stages.join(", ")}] void-arg, claim stands`);
          stack.push(fnSeat); mode = "cell";
        } else {
          let cur: SeatX = isMaybe(argSeat)
            ? presentPartSeat(argSeat) : argSeat;
          // named-compose-direct: the chain reads
          // direct exactly where every step is
          // determined -- a present-certain argument
          // and intermediate answer seats (a !_ answer
          // would leave the next stage unbound, its
          // closure standing as the value), and each
          // stage a named captures-0 one-mouth
          // definition with an empty bound row, or a
          // nested compose claim whose own chain
          // already read direct at this input seat
          // (flattened here, its internal intermediate
          // proof carried). Every other shape declines
          // by the names in the EmitResult record and
          // apply_cell stands.
          const presentCertain = (s: SeatX): boolean =>
            s !== "Void" && s !== "Cell" &&
            s !== "Bottom" && !isMaybe(s);
          const flat: string[] = [];
          let directOk = presentCertain(argSeat);
          stages.forEach((stage, stageIdx) => {
            const sub = annotate(
              [["APPLY", 2]], [stage, cur], pins, open,
              where, fns, wiring, ctx, undefined, nameCtx);
            const next = sub[0]?.seat ?? "Cell";
            const claim = parseFnClaim(stage);
            const info = claim !== undefined
              ? fns.get(claim.name) : undefined;
            if (claim === undefined || info === undefined) {
              directOk = false;
            } else if (info.kind === "compose") {
              const inner = sub[0]?.directStages;
              if (inner === undefined) directOk = false;
              else flat.push(...inner);
            } else if (claim.bound.length !== 0 ||
                info.captures !== 0 || info.arity !== 1 ||
                (info.kind !== undefined &&
                 info.kind !== "plain" &&
                 info.kind !== "pattern" &&
                 info.kind !== "seats" &&
                 info.kind !== "identity")) {
              directOk = false;
            } else {
              flat.push(claim.name);
            }
            if (stageIdx < stages.length - 1 &&
                !presentCertain(next)) {
              directOk = false;
            }
            cur = next;
          });
          if (directOk && flat.length > 0) {
            directStages = flat;
          }
          const result = isMaybe(argSeat) ? "Cell" as SeatX
            : cur;
          wiring.captureClaim.push(
            `${where}: APPLY ${headName} capture-chain ` +
            `[${stages.join(", ")}] arg ${argSeat} -> ` +
            `${result}`);
          stack.push(result); mode = "cell";
        }
      } else if (headName !== undefined &&
          fns.get(headName)?.kind === "compose" &&
          identityName(fnSeat) !== undefined) {
        // A compose claim whose bound row does not
        // state the frame captures (a malformed
        // CLOSURE capture count): the stages escape
        // by name and the result rides Cell, never a
        // guessed chain.
        noteEscapeSeat(fnSeat);
        open.push(
          `${where}: APPLY checkfn-capture-claim-frame ` +
          `(${fnSeat} bound row does not state the ` +
          `${fns.get(headName)?.captures} captures), ` +
          `stage identities escape`);
        stack.push("Cell"); mode = "cell";
      } else if (headSeat?.eligible && headName !== undefined) {
        // APPLY entry candidate (区切り4e) carried by
        // seat claim transport: the identity seat holds
        // the seats already bound (`Fn:add2<Int>`), so
        // a partial application is a claim in transit,
        // not a lost identity. Only the present part
        // of an argument enters a mouth. A Void
        // argument binds nothing and answers the claim
        // itself, contributing no candidate. At the
        // last mouth the whole bound row fulfills at
        // once and joins the entry seat in that step;
        // a Maybe/Cell final argument may or may not
        // enter, so the result is the union of the body
        // answer and the partial application, Cell,
        // while its present part still joins the entry.
        // Before the last mouth a present, Cell or
        // Bottom argument binds and the claim travels
        // on (a Cell bound beside a pin does not refute
        // the pin assert, as at a CALL; unpinned it
        // joins the entry to Cell at fulfill, named
        // cell-join there). Declines stay named
        // partial-apply: a spreading APPLY (mode 1/2)
        // at more than one mouth feeds elements mouth
        // by mouth, a Maybe argument before the last
        // mouth leaves the bound count itself undecided
        // (it binds or it does not), and a surplus
        // argument past the mouth row stacks behind
        // the answer -- none of these determines one
        // seat row, so no claim stands. A spreading
        // APPLY reads whole or element by element
        // under spread-apply-claim below: the vessel
        // whole enters a bracket seat, a bound plain
        // mouth, or the one open mouth; at no bound
        // mouth a counted vessel feeds its elements
        // mouth by mouth.
        const claim = parseFnClaim(fnSeat);
        const bound = claim?.bound ?? [];
        const modeArg = typeof arg === "number" ? arg : 0;
        const declinePartial = (reason: string): void => {
          wiring.partialApply.add(headName);
          wiring.escapes.add(headName);
          const reasons =
            wiring.partialReasons.get(headName) ?? new Set();
          reasons.add(reason);
          wiring.partialReasons.set(headName, reasons);
          stack.push("Cell"); mode = "cell";
        };
        // spread-apply-claim: a spreading APPLY (mode
        // 1 written vessel / mode 2 force) reads whole
        // or element by element, and the claim states
        // which where the seat kind is unique. Whole:
        // one open mouth, a bracket seat at the open
        // mouth (seats kind, seatMask bit -- the
        // sequence is lifted into the bracket whole),
        // a plain definition already bound (a written
        // vessel spreads only at no bound mouth), or
        // an argument seat that is no sequence reading
        // (scalar / Str / Struct / Range / Fn: only a
        // sequence spreads). Element-feed: no bound
        // mouth, plain kind or a plain first seat, and
        // a vessel / sequence / product claim whose
        // count is exact or already reaches the last
        // mouth. A seats definition bound past a plain
        // open seat with mouths still open declines:
        // the interpreter spreads there and the
        // compiled apply binds whole, and no one row
        // covers both readings
        // (spread-apply-claim-seats-bound-divergence,
        // measured: interp 42 beside x64 0 on the
        // minimal shape). An element count the claim
        // does not state declines the same way
        // (spread-apply-claim-count). A Bottom argument
        // declines nothing: its seat has not landed,
        // and the settled pass reads the claim then.
        const info = fns.get(headName);
        const kind = info?.kind ?? "plain";
        const remaining = headSeat.mouths - bound.length;
        const vessel = parseVessel(argSeat);
        const seqClaim = parseSeqClaim(argSeat);
        const product = parseProductClaim(argSeat);
        const seqReading = argSeat === "Cell" ||
          parseConsClaim(argSeat) !== undefined ||
          (vessel !== undefined && vessel.base !== "Str") ||
          seqClaim !== undefined || product !== undefined ||
          (isMaybe(argSeat) &&
            (parseVessel(presentPartSeat(argSeat)) !==
              undefined &&
             parseVessel(presentPartSeat(argSeat))?.base !==
               "Str" ||
             parseSeqClaim(presentPartSeat(argSeat)) !==
               undefined ||
             parseProductClaim(presentPartSeat(argSeat)) !==
               undefined ||
             parseConsClaim(presentPartSeat(argSeat)) !==
               undefined));
        const wholeSeat = modeArg === 0 || remaining <= 1 ||
          !seqReading ||
          (kind === "seats" &&
            (((info?.seatMask ?? 0) >> bound.length) & 1) ===
              1) ||
          (kind === "plain" && bound.length > 0);
        const spreadMark = modeArg !== 0 && wholeSeat &&
          headSeat.mouths > 1;
        if (claim === undefined ||
            bound.length >= headSeat.mouths) {
          declinePartial(claim === undefined
            ? "partial-apply-claim-undefined"
            : "partial-apply-surplus");
        } else if (!wholeSeat && argSeat === "Bottom") {
          stack.push(fnSeat); mode = "cell";
        } else if (!wholeSeat && bound.length > 0) {
          declinePartial(
            "spread-apply-claim-seats-bound-divergence");
        } else if (!wholeSeat) {
          // Element-feed at no bound mouth.
          const feed: { elems: SeatX[]; exact?: number;
            min: number } | undefined =
            vessel && !vessel.maybe
              ? { elems: Array.from(
                    { length: Math.min(
                        vessel.exact ?? remaining,
                        remaining) },
                    () => ELEM_OF_CLAIM[vessel.base]),
                  ...(vessel.exact !== undefined
                    ? { exact: vessel.exact } : {}),
                  min: vessel.min }
            : seqClaim && !seqClaim.maybe
              ? { elems: Array.from(
                    { length: Math.min(
                        seqClaim.exact ?? remaining,
                        remaining) },
                    () => seqClaim.elem),
                  ...(seqClaim.exact !== undefined
                    ? { exact: seqClaim.exact } : {}),
                  min: seqClaim.min }
            : product && !product.maybe
              ? { elems: product.factors.slice(0, remaining),
                  exact: product.factors.length,
                  min: product.factors.length }
            : undefined;
          if (feed === undefined ||
              (feed.exact === undefined &&
                feed.min < remaining)) {
            declinePartial("spread-apply-claim-count");
          } else if (feed.exact === 0) {
            // An empty vessel feeds no mouth; the
            // partial application stands.
            wiring.spreadApplyClaim.push(
              `${where}: APPLY ${headName} spread ` +
              `empty, claim stands`);
            stack.push(fnSeat); mode = "cell";
          } else if (feed.exact !== undefined &&
              feed.exact < remaining) {
            const next = [...bound, ...feed.elems];
            wiring.seatClaimTransport.push(
              `${where}: APPLY ${headName} bind ` +
              `[${next.join(", ")}] ` +
              `(${next.length}/${headSeat.mouths})`);
            wiring.spreadApplyClaim.push(
              `${where}: APPLY ${headName} spread bind ` +
              `[${next.join(", ")}] ` +
              `(${next.length}/${headSeat.mouths})`);
            stack.push(fnClaimSeat(headName, next));
            mode = "cell";
          } else {
            const row = [...bound, ...feed.elems];
            const list =
              wiring.applyCandidates.get(headName) ?? [];
            list.push(row);
            wiring.applyCandidates.set(headName, list);
            wiring.applySites.set(headName,
              (wiring.applySites.get(headName) ?? 0) + 1);
            wiring.seatClaimTransport.push(
              `${where}: APPLY ${headName} fulfill ` +
              `[${row.join(", ")}]`);
            const surplus = feed.exact === undefined ||
              feed.exact > remaining;
            wiring.spreadApplyClaim.push(
              `${where}: APPLY ${headName} spread fulfill ` +
              `[${row.join(", ")}]` +
              (surplus ? " surplus" : ""));
            for (const elem of feed.elems) {
              noteSelection("APPLY", headName, elem);
            }
            // A surplus stacks behind the answer: the
            // result is the answer/surplus sequence
            // collapse, Cell honestly. An exact row
            // answers the out seat, elements present.
            stack.push(!surplus &&
                headSeat.out.length === 1
              ? headSeat.out[0] as SeatX : "Cell");
            mode = "cell";
          }
        } else if (argSeat === "Void") {
          stack.push(fnSeat); mode = "cell";
        } else if (bound.length + 1 < headSeat.mouths) {
          if (isMaybe(argSeat) &&
              (parseConsClaim(presentPartSeat(argSeat)) ||
               parseCharSeq(presentPartSeat(argSeat)))) {
            // A Maybe cons/CharSeq claim before the
            // last mouth (list-string-entry): the
            // slice/rest result a traversing recursion
            // feeds back may stand absent, and the
            // bound row states that Maybe seat itself
            // instead of declining the whole entry to
            // Cell -- the fulfill row joins the entry
            // at the Maybe claim, where the body's
            // present checks read it. The result of
            // this bind is the claim in transit, as a
            // present bind's is.
            const next = [...bound, argSeat];
            wiring.listStringEntry.push(
              `${where}: APPLY ${headName} maybe-bind ` +
              `[${next.join(", ")}] ` +
              `(${next.length}/${headSeat.mouths})`);
            stack.push(fnClaimSeat(headName, next));
            mode = "cell";
          } else if (isMaybe(argSeat)) {
            declinePartial("partial-apply-maybe-bind");
          } else {
            const next = [...bound, argSeat];
            wiring.seatClaimTransport.push(
              `${where}: APPLY ${headName} bind ` +
              `[${next.join(", ")}] ` +
              `(${next.length}/${headSeat.mouths})`);
            if (spreadMark) {
              wiring.spreadApplyClaim.push(
                `${where}: APPLY ${headName} spread ` +
                `whole-bind [${next.join(", ")}] ` +
                `(${next.length}/${headSeat.mouths})`);
            }
            stack.push(fnClaimSeat(headName, next));
            mode = "cell";
          }
        } else {
          const contribution = isMaybe(argSeat)
            ? presentPartSeat(argSeat) : argSeat;
          const row = [...bound, contribution];
          const list = wiring.applyCandidates.get(headName) ?? [];
          list.push(row);
          wiring.applyCandidates.set(headName, list);
          wiring.applySites.set(headName,
            (wiring.applySites.get(headName) ?? 0) + 1);
          if (bound.length > 0) {
            wiring.seatClaimTransport.push(
              `${where}: APPLY ${headName} fulfill ` +
              `[${row.join(", ")}]`);
          }
          if (spreadMark) {
            wiring.spreadApplyClaim.push(
              `${where}: APPLY ${headName} spread ` +
              `whole-fulfill [${row.join(", ")}]`);
          }
          const present = !isMaybe(argSeat) &&
            argSeat !== "Cell" && argSeat !== "Bottom";
          if (present) {
            noteSelection("APPLY", headName, argSeat);
          }
          stack.push(present && headSeat.out.length === 1
            ? headSeat.out[0] as SeatX : "Cell");
          mode = "cell";
        }
      } else {
        stack.push("Cell"); mode = "cell";
      }
    } else if (op === "ADDR") {
      const s = pop(); const b = baseSeat(s);
      if (b === "Fn") stack.push(isMaybe(s) ? "MaybeAddr" : "Addr");
      else if (b === "Addr") stack.push(s);
      else if (b === "Cell") {
        open.push(`${where}: ADDR of open cell`);
        stack.push("MaybeAddr");
      } else stack.push("Void");
      mode = "cell";
    } else if (op === "FORCE") {
      const s = pop(); const b = baseSeat(s);
      if (b === "Addr") stack.push(isMaybe(s) ? "MaybeFn" : "Fn");
      else if (b === "Place") {
        stack.push("MaybeInt");
        // timer-seat: a read-once FORCE of a Place
        // seat is the read face a deadline claim
        // would stand on (present arrived, !_ not-yet);
        // MaybePlace states no address claim and
        // records nothing (timer-seat-io-seat-open),
        // and FORCE of an Addr above is the algebraic
        // delay force, no timer claim by design.
        if (s === "Place") {
          wiring.timerSeat.push(timerReadCandidate(where));
        }
      }
      else if (b === "Cell") {
        open.push(`${where}: FORCE of open cell`);
        stack.push("Cell");
      } else {
        open.push(`${where}: FORCE of ${s}`);
        stack.push("Void");
      }
      mode = "cell";
    } else if (op === "SITE") {
      const s = pop(true);
      if (baseSeat(s) === "Fn") stack.push("Void");
      else {
        if (s === "Cell") open.push(`${where}: SITE of open cell`);
        stack.push(s);
      }
      mode = "cell";
    } else if (op === "ISFN") {
      pop(true); stack.push("Int"); mode = "cell";
    } else if (op === "CHECKFN") {
      // checkfn-capture-claim stage gate: a function
      // stands, !_ drops to the identity, anything
      // else is the void function. Where the input
      // seat determines which of those stands, the
      // result seat states it -- an identity claim
      // stands as itself (the stage claim travels into
      // the capture), Void answers the identity claim,
      // a present non-Fn seat the void claim, a plain
      // Fn seat the plain Fn kind. A Cell/Maybe seat
      // determines only the Fn kind: the result rides
      // as plain Fn and every substituted definition
      // that may stand there escapes by name, as
      // before. A Bottom seat is unlanded and answers
      // Bottom (the bottom propagation below), no
      // escape recorded yet. An identity embedded in
      // a claim seat escapes at the pop: the vessel
      // itself is not a function, and the identity
      // inside it is not the stage that stands.
      const s = pop(true, false, false);
      const [idName, voidName] = (arg as string).split(":");
      if (identityName(s) !== undefined) {
        wiring.captureClaim.push(
          `${where}: CHECKFN ${s} stands`);
        stack.push(s);
      } else if (s === "Void") {
        wiring.captureClaim.push(
          `${where}: CHECKFN Void -> Fn:${idName}`);
        stack.push(`Fn:${idName}` as SeatX);
      } else if (s === "Bottom") {
        stack.push("Fn");
      } else if (baseSeat(s) === "Fn" && !isMaybe(s)) {
        wiring.captureClaim.push(
          `${where}: CHECKFN Fn stands`);
        stack.push("Fn");
      } else if (s === "Cell" || isMaybe(s)) {
        // A MaybeFn seat may stand as the identity
        // alone; every other Cell/Maybe seat may stand
        // as either substituted definition.
        wiring.escapes.add(idName as string);
        if (!(isMaybe(s) && baseSeat(s) === "Fn")) {
          wiring.escapes.add(voidName as string);
        }
        wiring.captureClaim.push(
          `${where}: CHECKFN ${s} -> Fn ` +
          `(checkfn-capture-claim-unstated)`);
        stack.push("Fn");
      } else {
        wiring.captureClaim.push(
          `${where}: CHECKFN ${s} -> Fn:${voidName}`);
        stack.push(`Fn:${voidName}` as SeatX);
      }
      mode = "cell";
    } else if (op === "FOLDOP") {
      const s = pop(); const b = baseSeat(s);
      const v = parseVessel(s);
      const foldOp = arg as number;
      if (v && !v.maybe && v.base === "[Int ~Int]" &&
          foldOp >= 0 && foldOp <= 2) {
        // snir-typed-foldop-int fires: input seat a
        // present [Int ~Int] vessel, length annotation
        // or not (present vessel, present Int elements
        // -- the seat carries both, so the loop drops
        // every element present/tag check; a vessel
        // literal straight in now carries its counted
        // length from ROWFINISH, 区切り4c), op +,-,*
        // (wrapping i64, bit-equal to arith_cell). The
        // result seat reads the length: lower bound 1+
        // folds present Int, exact 0 is the known !_,
        // and the plain seat keeps MaybeInt (empty
        // vessel is !_), read typed downstream by
        // snir-maybe-int-arith (区切り4a). The helper keeps
        // one lodging guard: a non-list/view tag (or a
        // view over a non-list base) falls back to
        // foldop_cell with the input cell untouched, so a
        // caller outside the pin contract still gets the
        // Cell survival reading. Element tags inside a
        // list/view lodging are the pin contract's range,
        // trusted exactly as typed ADD trusts its payload.
        stack.push(v.exact === 0 ? "Void"
          : v.min >= 1 ? "Int" : "MaybeInt");
        mode = "typed"; kind = "int";
        wiring.typedFoldop.push(where);
      } else if (parseProductClaim(s)?.factors
          .every((f) => f === "Int") &&
          !parseProductClaim(s)?.maybe &&
          foldOp >= 0 && foldOp <= 2) {
        // A fold over Int factors (product-claim-
        // vocab): exact arity, present Int factors,
        // the typed loop's lodging guard and element
        // trust exactly as the [Int ~Int] seat's.
        stack.push("Int");
        mode = "typed"; kind = "int";
        wiring.typedFoldop.push(where);
        wiring.productClaim.push(
          `${where}: FOLDOP ${s} -> Int`);
      } else if (parseConsClaim(s) &&
          !parseConsClaim(s)?.maybe &&
          consElemSeat(parseConsClaim(s) as ConsClaim) ===
            "Int" && foldOp >= 0 && foldOp <= 2) {
        // A fold over a cons claim of Int elements
        // (cons-claim): nonempty under both readings
        // -- the collapsed head folds to itself, a
        // vessel to its fold -- so the typed loop
        // fires and answers present Int; its lodging
        // guard falls back to foldop_cell on the
        // scalar tag, the same survival reading.
        stack.push("Int");
        mode = "typed"; kind = "int";
        wiring.typedFoldop.push(where);
        wiring.consClaim.push(
          `${where}: FOLDOP ${s} -> Int`);
      } else if (v && !v.maybe &&
          v.base === "[Float ~Float]" &&
          foldOp >= 0 && foldOp <= 3) {
        // float-seat: a present [Float ~Float] vessel
        // folds +,-,*,/ through foldop_float_cell --
        // present Float elements, payload loop, the
        // lodging guard and pin-contract trust of the
        // Int loop. The result is MaybeFloat at every
        // length past exact 0: a non-finite step or a
        // zero divisor answers !_ at that step, and
        // the survival law then leaves the next
        // element standing (the loop carries the
        // accumulator's present flag, foldop_cell's
        // reading), so present is never proven by
        // length alone. Exact 0 is the known !_.
        stack.push(v.exact === 0 ? "Void" : "MaybeFloat");
        mode = "typed"; kind = "float";
      } else if (parseProductClaim(s)?.factors
          .every((f) => f === "Float") &&
          !parseProductClaim(s)?.maybe &&
          foldOp >= 0 && foldOp <= 3) {
        // A fold over Float factors (product claim):
        // the same typed loop and lodging guard; a
        // single standing factor lodges as the scalar
        // and the guard falls back to foldop_cell.
        // MaybeFloat result, as the vessel seat's.
        stack.push("MaybeFloat");
        mode = "typed"; kind = "float";
        wiring.productClaim.push(
          `${where}: FOLDOP ${s} -> MaybeFloat`);
      } else if (parseConsClaim(s) &&
          !parseConsClaim(s)?.maybe &&
          consElemSeat(parseConsClaim(s) as ConsClaim) ===
            "Float" && foldOp >= 0 && foldOp <= 3) {
        // A fold over a cons claim of Float elements:
        // nonempty under both readings, the collapsed
        // head through the lodging guard's fallback.
        stack.push("MaybeFloat");
        mode = "typed"; kind = "float";
        wiring.consClaim.push(
          `${where}: FOLDOP ${s} -> MaybeFloat`);
      } else if (isClaimSeat(s)) {
        // A fold over a claim whose element seat is
        // not Int factors: the result seat is the
        // maybe element/factor-join seat, the helper
        // stands, the decline is named.
        const p = parseProductClaim(s);
        const q = parseSeqClaim(s);
        const c = parseConsClaim(s);
        const elem = p
          ? p.factors.reduce<SeatX>(
              (x, f) => widenSeat(x, f), "Bottom")
          : q ? q.elem
          : consElemSeat(c as ConsClaim);
        const decline = isMaybe(s)
          ? "foldop-input-maybe"
          : elem === "Float" && foldOp === 10
            ? "typed-foldop-float-mod"
          : elem === "Float" && foldOp >= 4 && foldOp <= 9
            ? "typed-foldop-float-compare"
          : elem === "Char"
            ? "typed-foldop-char-str"
            : "typed-foldop-input-seat";
        open.push(
          `${where}: FOLDOP ${decline} (input ${s}, op ` +
          `${foldOp}), Cell helper stands`);
        // A Float claim's order fold (min/max over
        // present factors/elements) answers present
        // Float; the deep fold and % keep MaybeFloat.
        // A Char fold's result kind alternates with
        // length (one Char, two an Int sum, three a
        // shifted Char or !_): no one seat states
        // it, so the result rides Cell under the
        // decline (list-string-entry seat correction:
        // the MaybeChar seat claimed a kind the Int
        // sum does not stand in), an order fold over
        // present chars answering Char.
        stack.push(q && !q.maybe && q.exact === 0
          ? "Void"
          : elem === "Float" && !isMaybe(s) &&
              foldOp >= 4 && foldOp <= 7
            ? "Float"
          : elem === "Char" && !isMaybe(s) &&
              foldOp >= 4 && foldOp <= 7 &&
              (p !== null && p !== undefined ||
               c !== null && c !== undefined ||
               (q !== null && q !== undefined &&
                q.min >= 1))
            ? "Char"
          : elem === "Char" ? "Cell"
            : claimablePresent(elem)
              ? maybeSeat(elem) : "Cell");
        mode = "cell";
      } else if (parseCharSeq(s)) {
        // A fold over a char sequence declines as a
        // Char fold does (typed-foldop-char-str):
        // the result kind alternates with length, so
        // Cell stands, an order fold at lower bound
        // 1+ answering the present Char.
        const cs = parseCharSeq(s) as CharSeqSeat;
        stack.push(cs.exact === 0 && !cs.maybe ? "Void"
          : !cs.maybe && cs.min >= 1 &&
              foldOp >= 4 && foldOp <= 7
            ? "Char" : "Cell");
        mode = "cell";
        open.push(
          `${where}: FOLDOP ${cs.maybe
            ? "foldop-input-maybe"
            : "typed-foldop-char-str"} (input ${s}, op ` +
          `${foldOp}), Cell helper stands`);
      } else if (ELEM_OF[b]) {
        // A present Float vessel's order fold at lower
        // bound 1+ answers present Float (min/max of
        // present elements); a Char/Str fold's result
        // kind alternates with length and rides Cell
        // (list-string-entry); every other declined
        // fold keeps the Maybe element seat.
        stack.push(v && !v.maybe && v.exact === 0 ? "Void"
          : b === "[Float ~Float]" && v && !v.maybe &&
              v.min >= 1 && foldOp >= 4 && foldOp <= 7
            ? "Float"
          : (b === "[Char ~Char]" || b === "Str") &&
              v && !v.maybe && v.min >= 1 &&
              foldOp >= 4 && foldOp <= 7
            ? "Char"
          : b === "[Char ~Char]" || b === "Str" ? "Cell"
            : maybeSeat(ELEM_OF[b] as SeatX));
        mode = "cell";
        // Named declines, never a silent Cell: the seat
        // closed but the typed loop does not cover it.
        const decline =
          isMaybe(s) ? "foldop-input-maybe"
          : b === "[Float ~Float]" && foldOp === 10
            ? "typed-foldop-float-mod"
          : b === "[Float ~Float]"
            ? "typed-foldop-float-compare"
          : b === "[Char ~Char]" || b === "Str"
            ? "typed-foldop-char-str"
          : foldOp === 3 || foldOp === 10
            ? "typed-foldop-divmod"
          : foldOp >= 4 && foldOp <= 9
            ? "typed-foldop-compare"
          : "typed-foldop-input-seat";
        open.push(
          `${where}: FOLDOP ${decline} (input ${s}, op ` +
          `${foldOp}), Cell helper stands`);
      } else {
        if (b === "Cell") open.push(`${where}: FOLDOP of open cell`);
        stack.push("Cell"); mode = "cell";
      }
      // gpgpu-kernel-seat: a fold over a present
      // vessel is the reduction lane shape, whatever
      // the typed loop already closes (Int +,-,*) or
      // declines by name (Float/Char/Str, divmod,
      // compare): the claim records buffer/length/
      // element and the result seat just pushed.
      if (v && !v.maybe) {
        wiring.gpgpuKernelSeat.push(kernelCandidate(
          where, `fold op ${foldOp}`, s, v,
          stack[stack.length - 1] as SeatX));
      }
    } else if (op === "PFCMP") {
      const r = pop(); const l = pop();
      if (l === "Cell" || r === "Cell") {
        open.push(`${where}: PFCMP consumes open cell (${l}, ${r})`);
      }
      stack.push("Cell"); mode = "cell";
    } else if (op === "ROWSTEP" &&
        (() => {
          // escape-claim: a partial application stored
          // as the head of an empty row accumulator, or
          // a row whose sole element is that claim fed
          // the next item at its open mouth. Defining
          // is cloning: the row head fixes the bound
          // claim as a snapshot, and the items that
          // follow stand at the mouth positions the
          // claim states ([x y ~zs] read by position),
          // so bind/fulfill close exactly as at an
          // APPLY head and the identity does not
          // escape unseen. Only the shape whose seat
          // kind is unique stands: exact-1 row, sole
          // element the identity claim of an eligible
          // definition with a mouth open, no spread
          // bit on the stored head. Every other row
          // shape falls through to the row reading
          // below, which records the escape.
          const packed0 = arg as number;
          const itemSeat = stack[stack.length - 1] ?? "Cell";
          const accSeat = stack[stack.length - 2] ?? "Cell";
          const accClaim = parseSeqClaim(accSeat);
          const headClaim = accClaim && !accClaim.maybe &&
              accClaim.exact === 1
            ? parseFnClaim(accClaim.elem) : undefined;
          const itemClaim = parseFnClaim(itemSeat);
          const accEmpty = (() => {
            const vc = vesselClaimOf(accSeat);
            return vc !== undefined && !vc.maybe &&
              vc.exact === 0;
          })();
          return (headClaim !== undefined &&
              (ctx.get(headClaim.name)?.eligible ?? false) &&
              headClaim.bound.length <
                (ctx.get(headClaim.name)?.mouths ?? 0)) ||
            (itemClaim !== undefined && accEmpty &&
              (packed0 & 4) === 0 &&
              (ctx.get(itemClaim.name)?.eligible ?? false) &&
              itemClaim.bound.length <
                (ctx.get(itemClaim.name)?.mouths ?? 0));
        })()) {
      const item = pop(true, false, true);
      const acc = pop(true, false, true);
      mode = "cell";
      const accClaim = parseSeqClaim(acc);
      const headClaim = accClaim && !accClaim.maybe &&
          accClaim.exact === 1
        ? parseFnClaim(accClaim.elem) : undefined;
      if (headClaim === undefined) {
        // Row head: the snapshot stands as the sole
        // element claim of an exact-1 row.
        stack.push(seqClaimSeat(item, 1, 1));
        wiring.escapeClaim.push(
          `${where}: ROWSTEP ${item} row-head`);
      } else {
        const headSeat = ctx.get(headClaim.name) as DefSeat;
        const bound = headClaim.bound;
        if (item === "Void") {
          // A !_ item binds nothing at the open mouth;
          // the partial application stands in the row.
          stack.push(acc);
          wiring.escapeClaim.push(
            `${where}: ROWSTEP ${headClaim.name} ` +
            `void-item, claim stands`);
        } else if (bound.length + 1 < headSeat.mouths) {
          if (isMaybe(item)) {
            // The bound count itself is undecided, as
            // at an APPLY bind: partial-apply decline.
            wiring.partialApply.add(headClaim.name);
            const reasons =
              wiring.partialReasons.get(headClaim.name) ??
              new Set();
            reasons.add("partial-apply-rowstep-maybe-bind");
            wiring.partialReasons.set(headClaim.name, reasons);
            noteEscapeSeat(acc);
            noteEscapeSeat(item);
            stack.push("Cell");
          } else {
            const next = [...bound, item];
            stack.push(seqClaimSeat(
              fnClaimSeat(headClaim.name, next), 1, 1));
            wiring.escapeClaim.push(
              `${where}: ROWSTEP ${headClaim.name} bind ` +
              `[${next.join(", ")}] ` +
              `(${next.length}/${headSeat.mouths})`);
          }
        } else {
          const contribution = isMaybe(item)
            ? presentPartSeat(item) : item;
          const row = [...bound, contribution];
          const list =
            wiring.applyCandidates.get(headClaim.name) ?? [];
          list.push(row);
          wiring.applyCandidates.set(headClaim.name, list);
          wiring.applySites.set(headClaim.name,
            (wiring.applySites.get(headClaim.name) ?? 0) + 1);
          wiring.escapeClaim.push(
            `${where}: ROWSTEP ${headClaim.name} fulfill ` +
            `[${row.join(", ")}]`);
          const present = !isMaybe(item) &&
            item !== "Cell" && item !== "Bottom";
          if (present) {
            noteSelection("ROWSTEP", headClaim.name, item);
          }
          const result = present && headSeat.out.length === 1
            ? headSeat.out[0] as SeatX : "Cell";
          // The row after the fulfill holds the answer
          // alone, or stands empty where the answer is
          // !_ (the runtime drops a void result from
          // the row). A present answer seat states the
          // exact-1 row; a Maybe answer states the
          // collapse union as a Maybe cons claim
          // (empty row beside the single element); a
          // known !_ states the empty row. Cell/Bottom
          // answers ride Cell/Bottom as before.
          if (result === "Void") {
            stack.push(vesselSeat("[Int ~Int]", 0, 0));
          } else if (claimablePresent(result)) {
            stack.push(seqClaimSeat(result, 1, 1));
          } else if (isMaybe(result) &&
              claimablePresent(presentPartSeat(result))) {
            const inner = presentPartSeat(result);
            stack.push(maybeSeat(consSeat(
              inner, seqClaimSeat(inner, 0, 0))));
          } else {
            stack.push(result);
          }
        }
      }
    } else if (op === "ROWSTEP") {
      // The row accumulator counts its length and element
      // seat (区切り4c): a present item appends one, a
      // Maybe item appends its present part or drops
      // (lower bound unchanged), a Void item leaves the
      // accumulator standing, a spreading vessel item
      // (spread bit, or a bare row) flows its elements
      // in at its own counted length, and a vessel item
      // in a vessel row appends whole as one element.
      // The accumulator's elements are present-certain
      // by its seat, so its top is never an open mouth
      // and rowStep's apply reading cannot fire here.
      // What does not close declines to Cell: named
      // where the seat is known enough to judge -- an
      // accumulator at a known non-vessel seat
      // (rowstep-acc-seat), an element seat the
      // vocabulary cannot carry or join
      // (rowstep-element-seat; a Fn item stands there
      // too, its identity already recorded as an escape
      // by the pop, since the next step could feed its
      // open mouth) -- and silent where the seat is
      // Cell unknown, whose consumer already names the
      // open cell downstream (naming every Cell
      // accumulator in a row chain floods the ledger:
      // 15480 sites across the selfhost bundles,
      // measured in 区切り4c).
      const item = pop(); const acc = pop();
      mode = "cell";
      const av = vesselClaimOf(acc);
      if (item === "Void") {
        stack.push(acc);
      } else if (!av || av.maybe) {
        if (acc !== "Cell" && acc !== "Bottom") {
          open.push(
            `${where}: ROWSTEP ` +
            `${parseConsClaim(acc)
              ? "rowstep-cons-acc" : "rowstep-acc-seat"} ` +
            `(acc ${acc}, item ${item}), Cell result stands`);
        }
        stack.push("Cell");
      } else {
        const packed = arg as number;
        const spreads = (packed & 4) !== 0 || (packed & 1) === 0;
        const itemVessel = parseVessel(item);
        let appended: SeatX | undefined;
        let deltaMin = 0;
        let deltaExact: number | undefined;
        let decline: string | undefined;
        if (spreads && itemVessel) {
          appended = ELEM_OF[itemVessel.base] as SeatX;
          deltaMin = itemVessel.maybe ? 0 : itemVessel.min;
          deltaExact = itemVessel.maybe
            ? undefined : itemVessel.exact;
        } else if (spreads && parseCharSeq(item)) {
          // A spreading char sequence flows its chars
          // in at its counted length
          // (list-string-entry), either kind alike.
          const cs = parseCharSeq(item) as CharSeqSeat;
          appended = "Char";
          deltaMin = cs.maybe ? 0 : cs.min;
          deltaExact = cs.maybe ? undefined : cs.exact;
        } else if (spreads && parseConsClaim(item)) {
          // A spreading cons item flows its elements
          // in (cons-claim): the collapsed head flows
          // one element, a vessel its counted length
          // -- the lower bound is the head alone, the
          // element seat the head/tail join where it
          // stands, named where it does not.
          const c = parseConsClaim(item) as ConsClaim;
          const elem = consElemSeat(c);
          if (!c.maybe && claimablePresent(elem)) {
            appended = elem;
            deltaMin = 1;
            deltaExact = undefined;
          } else decline = "rowstep-element-seat";
        } else if (spreads && isClaimSeat(item)) {
          // A spreading claim flows its factors /
          // elements in (product-claim-vocab): a
          // product at its exact arity under the
          // factor join, a sequence claim at its
          // bound under its element seat. A
          // heterogeneous factor join declines by
          // name below (no one element seat).
          const p = parseProductClaim(item);
          const q = parseSeqClaim(item);
          if (p) {
            const elem = p.factors.reduce<SeatX>(
              (x, f) => widenSeat(x, f), "Bottom");
            if (claimablePresent(elem)) {
              appended = elem;
              deltaMin = p.maybe ? 0 : p.factors.length;
              deltaExact = p.maybe
                ? undefined : p.factors.length;
            } else decline = "rowstep-element-seat";
          } else if (q) {
            appended = q.elem;
            deltaMin = q.maybe ? 0 : q.min;
            deltaExact = q.maybe ? undefined : q.exact;
          }
        } else if (item === "Cell") {
          // Unknown item seat: silent Cell, as above.
          decline = "";
        } else if (spreads &&
            (baseSeat(item) === "Struct" ||
             baseSeat(item) === "Range")) {
          // A spreading struct/range item flows its
          // fields/elements in, whose seats this row
          // does not state: decline by name, where a
          // non-spreading struct item stands whole as
          // a sequence-claim element.
          decline = "rowstep-element-seat";
        } else if (baseSeat(item) === "Fn" ||
            baseSeat(item) === "Addr" ||
            baseSeat(item) === "Place") {
          decline = identityName(item) !== undefined
            ? "escape-claim-row" : "rowstep-element-seat";
        } else {
          appended = presentPartSeat(item);
          deltaMin = isMaybe(item) ? 0 : 1;
          deltaExact = isMaybe(item) ? undefined : 1;
        }
        const resultElem = appended === undefined ? undefined
          : av.exact === 0 ? appended
          : widenSeat(av.elem, appended);
        // The accumulator's element seat is a claim
        // where the item's is (product-claim-vocab):
        // a row of products / bounded vessels counts
        // up as a sequence claim, where the plain
        // vessel base dropped the element claim.
        // seqClaimSeat normalizes a scalar or plain-
        // vessel element back to its vessel base.
        if (decline !== undefined ||
            resultElem === undefined ||
            !claimablePresent(resultElem)) {
          if (decline !== "") {
            open.push(
              `${where}: ROWSTEP ${decline ?? "rowstep-element-seat"} ` +
              `(acc ${acc}, item ${item}), Cell result stands`);
          }
          stack.push("Cell");
        } else {
          const exact = av.exact !== undefined &&
              deltaExact !== undefined
            ? av.exact + deltaExact : undefined;
          const seat = seqClaimSeat(resultElem,
            av.min + deltaMin, exact);
          if (isClaimSeat(seat)) {
            wiring.productClaim.push(
              `${where}: ROWSTEP ${seat}`);
          }
          stack.push(seat);
        }
      }
    } else if (op === "ROWFINISH" &&
        (() => {
          const accSeat = stack[stack.length - 1] ?? "Cell";
          const q = parseSeqClaim(accSeat);
          if (q && !q.maybe && q.exact === 1 &&
              identityName(q.elem) !== undefined) {
            return true;
          }
          const c = parseConsClaim(accSeat);
          return c !== undefined && c.maybe &&
            parseSeqClaim(c.tail)?.exact === 0;
        })()) {
      const acc = pop(true, false, true);
      mode = "cell";
      const flag = arg as number;
      const q = parseSeqClaim(acc);
      if (q && identityName(q.elem) !== undefined) {
        // The exact-1 row collapses to the claim
        // itself (flag 2 keeps the row vessel); the
        // identity stands downstream as it stood in
        // the row, no escape.
        stack.push(flag === 2 ? acc : q.elem);
        wiring.escapeClaim.push(
          `${where}: ROWFINISH ${acc} -> ` +
          `${flag === 2 ? acc : q.elem}`);
      } else if (flag === 0 || flag === 1) {
        // The Maybe cons row a ROWSTEP fulfill leaves
        // (empty beside the single element) collapses
        // to that same union: !_ or the element.
        stack.push(acc);
        wiring.escapeClaim.push(
          `${where}: ROWFINISH ${acc} -> ${acc}`);
      } else {
        noteEscapeSeat(acc);
        open.push(
          `${where}: ROWFINISH escape-claim-row ` +
          `(acc ${acc}, flag ${flag}), Cell result stands`);
        stack.push("Cell");
      }
    } else if (op === "ROWFINISH") {
      // The collapse reads the counted length (区切り4c):
      // exact 0 answers the known !_, exact 1 the single
      // element standing alone (the keep flag 2 keeps
      // its vessel, flag 3 keeps the outer vessel where
      // the element is itself a vessel), and length 2+
      // -- exact or lower bound -- the vessel at its
      // counted length, which is how big's result seat
      // stands under the plain vessel pin at the sum
      // mouth. The keep flag at unknown length answers
      // the Maybe vessel (empty row !_). A lower bound
      // of 1 under a collapsing flag is the element/
      // vessel union, which has no seat vocabulary:
      // rowfinish-collapse-union declines to Cell by
      // name. A Maybe accumulator maybes the result the
      // same way; an accumulator at a known non-vessel
      // seat declines as rowfinish-acc-seat, a Cell
      // accumulator silently (its consumer names the
      // open cell, as at ROWSTEP). The helper
      // stands cell-carried either way; the seat is
      // what closes.
      const acc = pop();
      mode = "cell";
      const av = parseVessel(acc);
      const flag = arg as number;
      const aq = av ? undefined : parseSeqClaim(acc);
      if (aq) {
        // The collapse over a sequence-claim
        // accumulator (product-claim-vocab), the
        // vessel reading at its element claim:
        // exact 0 the known !_, exact 1 the element
        // standing alone (flag 3 keeps the outer
        // vessel where the element is itself a
        // vessel/claim), length 2+ the sequence
        // claim at its counted length.
        let result: SeatX | undefined;
        if (aq.exact === 0) result = "Void";
        else if (flag === 2) {
          result = aq.min >= 1
            ? seqClaimSeat(aq.elem, aq.min, aq.exact)
            : seqClaimSeat(aq.elem, 1, undefined, true);
        } else if (aq.exact === 1) {
          result = flag === 3 &&
              (parseVessel(aq.elem) || isClaimSeat(aq.elem))
            ? seqClaimSeat(aq.elem, 1, 1) : aq.elem;
        } else if (aq.min >= 2) {
          result = seqClaimSeat(aq.elem, aq.min, aq.exact);
        } else if (flag === 3 && aq.min >= 1 &&
            (parseVessel(aq.elem) || isClaimSeat(aq.elem))) {
          result = seqClaimSeat(aq.elem, aq.min, aq.exact);
        } else if (aq.min >= 1) {
          // The collapse union as a cons claim
          // (cons-claim): the element alone beside
          // the vessel, head factor and tail vessel.
          result = consSeat(aq.elem,
            seqClaimSeat(aq.elem, aq.min - 1,
              aq.exact !== undefined ? aq.exact - 1
                : undefined));
        }
        if (result === undefined) {
          open.push(
            `${where}: ROWFINISH rowfinish-collapse-union ` +
            `(acc ${acc}, flag ${flag}), Cell result stands`);
          stack.push("Cell");
        } else {
          const seat = aq.maybe && result !== "Void"
            ? maybeSeat(result) : result;
          if (parseConsClaim(seat)) {
            wiring.consClaim.push(
              `${where}: ROWFINISH ${acc} -> ${seat}`);
          } else {
            wiring.productClaim.push(
              `${where}: ROWFINISH ${acc} -> ${seat}`);
          }
          stack.push(seat);
          wiring.lengthSeat.push(where);
        }
      } else if (!av) {
        if (acc !== "Cell" && acc !== "Bottom") {
          open.push(
            `${where}: ROWFINISH ` +
            `${parseConsClaim(acc)
              ? "rowfinish-cons-acc" : "rowfinish-acc-seat"} ` +
            `(acc ${acc}, flag ${flag}), Cell result stands`);
        }
        stack.push("Cell");
      } else {
        const elem = ELEM_OF[av.base] as SeatX;
        let result: SeatX | undefined;
        if (av.exact === 0) result = "Void";
        else if (flag === 2) {
          result = av.min >= 1
            ? vesselSeat(av.base, av.min, av.exact)
            : vesselSeat(av.base, 1, undefined, true);
        } else if (av.exact === 1) {
          result = flag === 3 && parseVessel(elem)
            ? vesselSeat(av.base, 1, 1) : elem;
        } else if (av.min >= 2) {
          result = vesselSeat(av.base, av.min, av.exact);
        } else if (flag === 3 && av.min >= 1 &&
            parseVessel(elem)) {
          result = vesselSeat(av.base, av.min, av.exact);
        } else if (av.min >= 1 && av.base !== "Str") {
          // The collapse union as a cons claim
          // (cons-claim), the plain vessel reading.
          result = consSeat(elem,
            vesselSeat(av.base, av.min - 1,
              av.exact !== undefined ? av.exact - 1
                : undefined));
        }
        if (result === undefined) {
          open.push(
            `${where}: ROWFINISH rowfinish-collapse-union ` +
            `(acc ${acc}, flag ${flag}), Cell result stands`);
          stack.push("Cell");
        } else {
          const seat = av.maybe && result !== "Void"
            ? maybeSeat(result) : result;
          if (parseConsClaim(seat)) {
            wiring.consClaim.push(
              `${where}: ROWFINISH ${acc} -> ${seat}`);
          }
          stack.push(seat);
          wiring.lengthSeat.push(where);
        }
      }
    } else if (op === "PRODUCT") {
      // The comma product claims its factor seats
      // (product-claim-vocab) where every standing
      // factor is present-certain and claimable:
      // !_ factors drop (one standing factor stands
      // alone, none is !_ itself), two or more
      // stand as the product claim at exact arity.
      // A Maybe factor declines by name -- it may
      // drop, and the collapse union (factor alone
      // beside the product vessel) has no seat here.
      // A Fn/Addr/Place factor declines by name
      // (whole-function factors void together). A
      // Cell/Bottom factor rides silent Cell, as at
      // ROWSTEP: its consumer names the open cell.
      const n = arg as number;
      const items = spliceItems(n);
      mode = "cell";
      const standing = items.filter((s) => s !== "Void");
      if (standing.length === 0) {
        stack.push("Void");
      } else if (standing.some(
          (s) => baseSeat(s) === "Fn" ||
            baseSeat(s) === "Addr" ||
            baseSeat(s) === "Place")) {
        open.push(
          `${where}: PRODUCT product-claim-fn-factor ` +
          `(${items.join(", ")}), Cell result stands`);
        stack.push("Cell");
      } else if (standing.some((s) => isMaybe(s))) {
        open.push(
          `${where}: PRODUCT product-claim-maybe-factor ` +
          `(${items.join(", ")}), Cell result stands`);
        stack.push("Cell");
      } else if (standing.every(claimablePresent)) {
        const seat = standing.length === 1
          ? standing[0] as SeatX
          : productSeat(standing);
        if (standing.length >= 2) {
          wiring.productClaim.push(
            `${where}: PRODUCT ${seat}`);
        }
        stack.push(seat);
      } else {
        stack.push("Cell");
      }
    } else if (op === "XORVAL") {
      const b = pop(); const a = pop();
      const intSeat = (s: SeatX): boolean =>
        s === "Int" || s === "MaybeInt" || s === "Void";
      if (intSeat(a) && intSeat(b)) {
        // snir-typed-divmod-neg-xorval: exactly one side
        // a value stands, by seat table -- Int beside
        // Int is Void, a Void side leaves the other
        // side's seat standing, and any MaybeInt side
        // beside a value side answers MaybeInt (present
        // exactly when exactly one side is). The tag
        // comparison stands only where a MaybeInt side
        // leaves the answer open; a Void side is copied
        // around and Int beside Int folds to Void, the
        // checks the seat already carries dropped.
        if (a === "Void" || b === "Void") {
          voidSeats = a === "Void"
            ? (b === "Void" ? "ab" : "a") : "b";
        }
        if (a === "MaybeInt" || b === "MaybeInt") {
          maybeSeats = a === "MaybeInt"
            ? (b === "MaybeInt" ? "ab" : "a") : "b";
        }
        wiring.typedDivmodNegXorval.push(where);
        stack.push(a === "Void" ? b
          : b === "Void" ? a
          : a === "Int" && b === "Int" ? "Void"
          : "MaybeInt");
        mode = "typed"; kind = "int";
      } else if ((baseSeat(a) === "Float" ||
                   baseSeat(b) === "Float") &&
                  [a, b].every((s) => s === "Void" ||
                    NUMERIC.has(baseSeat(s)))) {
        // float-seat: XORVAL with a Float side beside
        // a numeric/Void side, the Int seat table read
        // at the stated kinds -- exactly one present
        // side stands as it is, both present or both
        // !_ is !_, a Void side leaves the other seat
        // standing. The tag comparison stands only
        // where a maybe side leaves the answer open.
        // Two maybe sides of different kinds can leave
        // either kind standing: no seat states that
        // union, so the result rides as Cell under
        // float-seat-xorval-mixed-result, the typed
        // select standing.
        if (a === "Void" || b === "Void") {
          voidSeats = a === "Void"
            ? (b === "Void" ? "ab" : "a") : "b";
        }
        if (isMaybe(a) || isMaybe(b)) {
          maybeSeats = isMaybe(a)
            ? (isMaybe(b) ? "ab" : "a") : "b";
        }
        const mixed = isMaybe(a) && isMaybe(b) &&
          baseSeat(a) !== baseSeat(b);
        if (mixed) {
          open.push(
            `${where}: XORVAL ` +
            `float-seat-xorval-mixed-result (${a}, ${b}), ` +
            `typed lowering stands, Cell result seat`);
        }
        stack.push(a === "Void" ? b
          : b === "Void" ? a
          : !isMaybe(a) && !isMaybe(b) ? "Void"
          : mixed ? "Cell"
          : maybeSeat(baseSeat(isMaybe(a) && !isMaybe(b)
              ? b : a)));
        mode = "typed"; kind = "float";
        operandSeats = [a, b];
      } else {
        // A function side leaves the other standing
        // unless both are functions; that seat table
        // (Fn beside Int, MaybeFn joins) has no
        // vocabulary yet, and every other seat pair
        // answers Cell honestly. Declines are named,
        // never a silent Cell.
        const decline = baseSeat(a) === "Fn" ||
            baseSeat(b) === "Fn" ? "xorval-fn-seat"
          : a === "Cell" || b === "Cell"
            ? "consumes open cell"
            : "xorval-seat";
        open.push(
          `${where}: XORVAL ${decline} (${a}, ${b}), ` +
          `Cell helper stands`);
        stack.push("Cell"); mode = "cell";
      }
    } else if (op === "CALL") {
      // A direct CALL of a synthetic definition feeds its
      // entry seat outside the APPLY join: an escape.
      if (syntheticKind(fns, arg as string)) {
        wiring.escapes.add(arg as string);
      }
      // A direct CALL of a compose definition stands
      // outside the per-instance capture claim: the
      // frame captures are whatever the caller left
      // below the argument, so the capture-row stage
      // identities escape by name
      // (checkfn-capture-claim-call) rather than ride
      // the generic body join unseen.
      if (fns.get(arg as string)?.kind === "compose") {
        wiring.captureClaimCall.add(arg as string);
        open.push(
          `${where}: CALL ${String(arg)} ` +
          `checkfn-capture-claim-call, capture stage ` +
          `identities escape`);
      }
      const pin = pins.get(arg as string);
      const target = ctx.get(arg as string);
      if (target?.eligible) {
        // Entry candidate (区切り4e): the whole argument
        // row joins the effective entry seat, a !_ row
        // included -- at a CALL the absent argument
        // enters the mouth, unlike an APPLY. The result
        // seat is the effective out seat (the RET join),
        // so a Maybe entry answers a Maybe result and
        // downstream typed words read it by tag instead
        // of trusting a void payload. The seat check is
        // got within the effective entry, not equality
        // with the pin: a present Int at a MaybeInt entry
        // is covered, and at the settled pass every
        // candidate is covered by construction. What
        // still stands named at the site is a Cell
        // candidate beside a pin, which the join does
        // not let refute the pin assert (the walk sum
        // mouth), and any mismatch an unsettled or
        // Bottom-converted pass leaves behind.
        const args: SeatX[] = [];
        for (let j = 0; j < target.mouths; j++) {
          args.unshift(pop());
        }
        const rows = wiring.callCandidates.get(arg as string) ?? [];
        rows.push(args);
        wiring.callCandidates.set(arg as string, rows);
        wiring.callSites.set(arg as string,
          (wiring.callSites.get(arg as string) ?? 0) + 1);
        for (const got of args) {
          noteSelection("CALL", arg as string, got);
        }
        args.forEach((got, j) => {
          const want = target.entry[j] ?? "Cell";
          if (want === "Cell" || got === "Bottom" ||
              widenSeat(want, got) === want) return;
          if (pin && isMaybe(got) && baseSeat(got) === want) {
            open.push(
              `${where}: CALL ${String(arg)} ` +
              `pin-entry-maybe-call seat ${j} want ` +
              `${want} got ${got}, entry seat stands`);
          } else {
            open.push(
              `${where}: CALL ${String(arg)} seat ${j} want ` +
              `${want} got ${got}`);
          }
        });
        stack.push(...target.out);
        mode = target.out.some(
          (s) => s !== "Cell" && s !== "Bottom")
          ? "typed" : "cell";
      } else if (!pin) {
        open.push(`${where}: CALL ${String(arg)} unpinned`);
        const arity = fns.get(arg as string)?.arity ?? 1;
        for (let j = 0; j < arity; j++) pop();
        stack.push("Cell"); mode = "cell";
      } else {
        for (let j = pin.in.length - 1; j >= 0; j--) {
          const got = pop();
          // Covered is the widen reading (区切り4d): a
          // counted row at or past the pin's length
          // bound stands under the pin seat, a shorter
          // or plain row widens past it and is named.
          const covered = widenSeat(pin.in[j] as SeatX, got) ===
            pin.in[j];
          if (pin.in[j] !== "Cell" &&
              pin.in[j] !== "Bottom" && !covered &&
              isMaybe(got) &&
              baseSeat(got) === baseSeat(pin.in[j] as SeatX)) {
            // pin-entry-maybe-call (named open, 区切り4b)
            // for a definition entry inference does not
            // cover (kind/capture/io/synthetic): a Maybe
            // seat at a present pin mouth is named, the
            // entry seat stands. Eligible definitions
            // widen the entry instead (above), so the
            // name closes there.
            open.push(
              `${where}: CALL ${String(arg)} ` +
              `pin-entry-maybe-call seat ${j} want ` +
              `${pin.in[j]} got ${got}, entry seat stands`);
          } else if (pin.in[j] !== "Cell" &&
                     pin.in[j] !== "Bottom" && !covered &&
                     got !== "Bottom") {
            open.push(
              `${where}: CALL ${String(arg)} seat ${j} want ` +
              `${pin.in[j]} got ${got}`);
          }
        }
        stack.push(...pin.out); mode = "typed";
      }
    } else if (op === "RET" || op === "HALT") {
      // An identity still standing at the frame edge is
      // returned (or left for the caller): an escape,
      // its entry seat rides as Cell. A RET also records
      // its top seat for the result join (区切り4e).
      stack.forEach((s2) => noteEscapeSeat(s2));
      if (op === "RET" && retName !== undefined) {
        const list = wiring.retSeats.get(retName) ?? [];
        list.push(stack[stack.length - 1] ?? "Void");
        wiring.retSeats.set(retName, list);
      }
      reachable = false;
    } else {
      open.push(`${where}: unknown word ${op}`);
    }
    if (bottomConsumed) {
      const pushed = stack.length - stackBefore + poppedCount;
      for (let j = 0; j < pushed && j < stack.length; j++) {
        stack[stack.length - 1 - j] = "Bottom";
      }
      if (pushed > 0 && mode === "typed") mode = "cell";
      maybeSeats = undefined;
      voidSeats = undefined;
      operandSeats = undefined;
      directStages = undefined;
      fieldSlot = undefined;
      kind = undefined;
    }
    {
      // Provenance reconcile: slots below every popped
      // slot stand untouched; slots this word pushed
      // carry no provenance except the transport words
      // and LIT itself.
      const untouched = Math.max(0, stackBefore - poppedCount);
      prov = [
        ...provBefore.slice(0, untouched),
        ...Array.from(
          { length: Math.max(0, stack.length - untouched) },
          () => undefined),
      ];
      if (op === "LIT" && stack.length > 0) {
        prov[stack.length - 1] = arg as number;
      } else if (op === "DUP" && stack.length > 0) {
        prov[stack.length - 1] = provBefore[stackBefore - 1];
      } else if (op === "PICK" && stack.length > 0) {
        prov[stack.length - 1] =
          provBefore[stackBefore - 1 - (arg as number)];
      } else if (op === "SWAP" && stack.length >= 2) {
        prov[stack.length - 1] = provBefore[stackBefore - 2];
        prov[stack.length - 2] = provBefore[stackBefore - 1];
      } else if (op === "SLIDE" && stack.length > 0) {
        prov[stack.length - 1] = provBefore[stackBefore - 1];
      }
      if (bottomConsumed) {
        const pushed = stack.length - stackBefore + poppedCount;
        for (let j = 0; j < pushed && j < prov.length; j++) {
          prov[prov.length - 1 - j] = undefined;
        }
      }
      // Origin/witness reconcile (区切り4f), the same
      // shape as provenance: untouched slots keep
      // their marks, pushed slots are fresh origins
      // with no witness, and the transport words
      // copy the mark of the value they move. SITE
      // keeps the origin where the value stands as
      // it is (a non-Fn, non-Cell seat); PRESENT
      // answers the witness slot, origin cleared and
      // the tested origin remembered for its JZ.
      {
        const untouched = Math.max(
          0, stackBefore - poppedCount);
        origins = [
          ...originBefore.slice(0, untouched),
          ...Array.from(
            { length: Math.max(
              0, stack.length - untouched) },
            () => ++nextOrigin),
        ];
        witnesses = [
          ...witnessBefore.slice(0, untouched),
          ...Array.from(
            { length: Math.max(
              0, stack.length - untouched) },
            () => undefined),
        ];
        kindWitnesses = [
          ...kindWitnessBefore.slice(0, untouched),
          ...Array.from(
            { length: Math.max(
              0, stack.length - untouched) },
            () => undefined),
        ];
        knownWitness = [
          ...knownBefore.slice(0, untouched),
          ...Array.from(
            { length: Math.max(
              0, stack.length - untouched) },
            () => undefined),
        ];
        const top = stack.length - 1;
        if (op === "DUP" && stack.length > 0) {
          origins[top] = originBefore[stackBefore - 1];
          witnesses[top] = witnessBefore[stackBefore - 1];
          kindWitnesses[top] =
            kindWitnessBefore[stackBefore - 1];
          knownWitness[top] = knownBefore[stackBefore - 1];
        } else if (op === "PICK" && stack.length > 0) {
          const from = stackBefore - 1 - (arg as number);
          origins[top] = originBefore[from];
          witnesses[top] = witnessBefore[from];
          kindWitnesses[top] = kindWitnessBefore[from];
          knownWitness[top] = knownBefore[from];
        } else if (op === "SWAP" && stack.length >= 2) {
          origins[top] = originBefore[stackBefore - 2];
          origins[top - 1] = originBefore[stackBefore - 1];
          witnesses[top] = witnessBefore[stackBefore - 2];
          witnesses[top - 1] =
            witnessBefore[stackBefore - 1];
          kindWitnesses[top] =
            kindWitnessBefore[stackBefore - 2];
          kindWitnesses[top - 1] =
            kindWitnessBefore[stackBefore - 1];
          knownWitness[top] = knownBefore[stackBefore - 2];
          knownWitness[top - 1] =
            knownBefore[stackBefore - 1];
        } else if (op === "SLIDE" && stack.length > 0) {
          origins[top] = originBefore[stackBefore - 1];
          witnesses[top] = witnessBefore[stackBefore - 1];
          kindWitnesses[top] =
            kindWitnessBefore[stackBefore - 1];
          knownWitness[top] = knownBefore[stackBefore - 1];
        } else if (op === "SITE" && stack.length > 0 &&
            topSeatBefore !== undefined &&
            baseSeat(topSeatBefore) !== "Fn" &&
            topSeatBefore !== "Cell" &&
            topSeatBefore !== "Bottom") {
          origins[top] = originBefore[stackBefore - 1];
          witnesses[top] = witnessBefore[stackBefore - 1];
          kindWitnesses[top] =
            kindWitnessBefore[stackBefore - 1];
          knownWitness[top] = knownBefore[stackBefore - 1];
        } else if (op === "PRESENT" &&
            stack.length > 0) {
          origins[top] = undefined;
          witnesses[top] = originBefore[stackBefore - 1];
          knownWitness[top] = topSeatBefore === "Void"
            ? 0
            : topSeatBefore !== undefined &&
                !isMaybe(topSeatBefore) &&
                topSeatBefore !== "Cell" &&
                topSeatBefore !== "Bottom"
              ? 1 : undefined;
        } else if (op === "ISFN" && stack.length > 0) {
          // Kind witness (cell-kind-narrowing): the
          // result slot remembers the tested origin
          // for its JZ. A MaybeFn/Cell/Bottom seat
          // states neither side in the seat itself;
          // the JZ sides narrow the copies.
          knownWitness[top] = topSeatBefore === undefined ||
              topSeatBefore === "MaybeFn" ||
              topSeatBefore === "Cell" ||
              topSeatBefore === "Bottom"
            ? undefined
            : baseSeat(topSeatBefore) === "Fn"
              ? (isMaybe(topSeatBefore) ? undefined : 1)
              : 0;
          origins[top] = undefined;
          kindWitnesses[top] =
            originBefore[stackBefore - 1];
        }
        if (bottomConsumed) {
          const pushed = stack.length - stackBefore +
            poppedCount;
          for (let j = 0;
              j < pushed && j < witnesses.length; j++) {
            witnesses[witnesses.length - 1 - j] =
              undefined;
            kindWitnesses[kindWitnesses.length - 1 - j] =
              undefined;
            knownWitness[knownWitness.length - 1 - j] =
              undefined;
          }
        }
      }
    }
    out.push({
      word, mode,
      ...(kind ? { kind } : {}),
      ...(maybeSeats ? { maybe: maybeSeats } : {}),
      ...(voidSeats ? { voidSeats } : {}),
      ...(operandSeats ? { operandSeats } : {}),
      ...(directStages ? { directStages } : {}),
      ...(fieldSlot ? { fieldSlot } : {}),
      ...(stack.length > 0
        ? { seat: stack[stack.length - 1] as SeatX } : {}),
    });
  });
  return out;
}

// snir-distributive-factor-int (区切りD1, 2026-12-27):
// the expanded form (a*b) +/- (a*c), or the right-factor
// (b*a) +/- (c*a), rewrites to a*(b +/- c) in the word
// stream before annotation -- two words and one MUL
// fewer, no new word (58-word table and the Lambek
// WordSet reading stand), stack effect 3 -> 1 invariant,
// result seat Int in both forms. The expand direction
// stays distributive-expand, a named open: it only pays
// inside a later fusion/vectorize slice.
//
// The firing condition is the ZeroRing condition read in
// seats: the guarantee travels with the seat and the
// present tag, and !_ may stand as the ring's zero only
// where the seat has already decided present-or-zero.
// A Maybe factor is safe (the survival select answers
// the summand sum either way); a Maybe summand breaks
// the law -- 2*(3+!_) = 6 against (2*3)+(2*!_) = 8,
// the survival law turning the absent summand into the
// factor's value -- so b and c must be present Int
// certain (Int seat only; a DIV/MOD result is MaybeInt
// since 区切り4b and declines by seat alone), while a
// may be Int, MaybeInt, or known Void. Float/Char/
// vessel/product summands decline by name
// (distributive-float / -char / -vessel / -product;
// rat/uint have no seat vocabulary yet and ride those
// declines until 4d, distributive-rat / -uint; DIV/MOD
// distribution is not a candidate at all,
// distributive-divmod). A factor segment that is not
// pure -- a CALL above all, whose evaluation count the
// rewrite would change -- declines as
// distributive-effectful-factor; pure-CALL factoring is
// D1b, with its own purity judgement. Fold pull-out and
// map fusion are not touched here (3b + 4c territory).
//
// Overflow enters as a width exploration, not as the
// wrapping ring's identity (overflow-width-exploration,
// 2026-12-28, Shinichi's reading: overflow is the
// trigger to search whether the computation can extend
// to the upper bits; a static binary width comes out
// at compile time, and the RISC fixed length settles
// it). The checked oracle answers !_ on overflow, so
// under the checked reading an intermediate overflow
// broke the law in both directions even where the
// SNIR wrapping reading is bit-exact; the wide-exact
// ruling below settles the exact reading instead,
// and the ring identity alone still never fires --
// the interval width claim is what fires. The
// intervals beside the seats are the exploration:
// each operand's present-case range states a required
// signed width for every intermediate (a*b, a*c,
// b +/- c, a*(b +/- c), their sum), and the fixed
// length is 64.
// The rewrite fires where the width closes at the
// fixed length, intermediates and final alike
// (overflow-width-fixed-64, the A safety valve), and
// past it under the wide-exact seat
// (wide-exact-128-carry, 2026-12-28, Shinichi's
// ruling: wide exact is 128+carry and nothing else,
// width 129 the 1-bit overflow past the 128 domain
// whose carry / result register decides the next
// width-extension seat): the exact reading is the
// semantics, intermediates exact in the 128-bit
// domain plus the carry/result bit, so at every
// required width up to 129 the two forms agree as
// exact integers -- the B classes whose checked-
// oracle forms already agreed (final-only,
// both-products-out), a one-sided intermediate
// overflow (wide-intermediate: 2^62*2 + 2^62*-1 is
// exactly 2^62, where the checked expanded oracle
// answered -2^62 by survival), a b +/- c past i64
// (sum-wide: 1*MAX + 1*1 is exactly MAX+1, gated
// !_ at the surface, where the checked factored
// oracle answered the factor standing), and the
// width-129 full mouth (pin a, b, c: a*b width 128,
// the sum 129, the 129th bit the carry, never
// silently folded into the 128 seat). A known !_
// or 0 factor closes it for every present summand
// pair as before, and a MaybeInt factor's absent
// reading answers b +/- c in both forms. The seat
// carries the required signed width as a claim in
// the firing record; the result seat stays Int,
// present, x64 and AArch64 implementing it with
// the fixed-64 wrapping ADD/SUB/MUL, whose low
// bits are the exact total's exactly. Where the
// exact total provably stands in i64 the surface
// is the exact value and the law is a conditional
// theorem in the closed seat; past i64 the
// exact-gated surface is !_ and the typed wrapping
// surface is not correct -- wide-exact-surface-
// void-open, named in the claim -- so the wide
// exact value is never materialised, the wrapping
// surface is never claimed, and no new word stands. A required
// width past 129 declines as
// wide-exact-exceeds-128-carry with the width
// stated in the ledger: the carry bit is the last
// extension this seat states. An operand with no
// present-case interval declines as
// overflow-width-open, its width not statically
// determined from the seats -- a computed summand
// may stand !_ under its Int seat, where the
// survival law breaks the exact reading, so the
// seat does not fire on an unbounded width.
// Both ride the distributive-overflow-oracle decline
// name, per site, the expanded form standing.
//
// The candidate is a contiguous segment form: the two
// MUL segments stand back to back before the ADD/SUB,
// each operand a contiguous segment of its own, the
// common factor one identity (entry slot, literal, or
// the same pure producer shape) in both. Rewriting
// keeps each kept segment at its original stack depth
// (a at the base, b one up, c two up, on either side),
// so PICK depths inside the segments stand; a PICK/DUP
// that reads a pattern-internal slot whose value would
// change under the rewrite, control/stack surgery
// inside a segment, or a jump target strictly inside
// the pattern declines by name
// (distributive-segment-shape / -branch-target), and
// jump targets past the pattern shift by the shrink.
// Seats are judged in annotate's own simulation: a
// probe annotate records each word's result seat, and
// the symbolic stack below reads those seats rather
// than mirroring the seat rules. The interval beside a
// slot is the present-case range (a MaybeInt slot's
// interval bounds its present reading; the absent
// reading is the survival case, already equal).
type DistRange = [bigint, bigint];
const DIST_I64_MIN = -(2n ** 63n);
const DIST_I64_MAX = 2n ** 63n - 1n;
const distWithin = (r: DistRange): boolean =>
  r[0] >= DIST_I64_MIN && r[1] <= DIST_I64_MAX;
const distHull = (rs: DistRange[]): DistRange => {
  let lo = (rs[0] as DistRange)[0];
  let hi = (rs[0] as DistRange)[1];
  for (const r of rs) {
    if (r[0] < lo) lo = r[0];
    if (r[1] > hi) hi = r[1];
  }
  return [lo, hi];
};
const distAdd = (a: DistRange, b: DistRange): DistRange =>
  [a[0] + b[0], a[1] + b[1]];
const distSub = (a: DistRange, b: DistRange): DistRange =>
  [a[0] - b[1], a[1] - b[0]];
const distMul = (a: DistRange, b: DistRange): DistRange => {
  const ps = [a[0] * b[0], a[0] * b[1], a[1] * b[0], a[1] * b[1]];
  return [ps.reduce((m, p) => (p < m ? p : m)),
    ps.reduce((m, p) => (p > m ? p : m))];
};
// The required signed width of an interval: the
// smallest w with the interval inside
// [-2^(w-1), 2^(w-1)-1]. The fixed length the RISC
// word settles is 64; a width past it is the
// extension the ledger names, never a silent wrap.
const distWidth = (r: DistRange): number => {
  let w = 1;
  while (r[0] < -(2n ** BigInt(w - 1)) ||
         r[1] > 2n ** BigInt(w - 1) - 1n) w++;
  return w;
};
// A present Int / MaybeInt seat itself states the
// full i64 present-case interval: the seat claim is
// that a present reading stands in i64 (the pin /
// entry-guard trust typed arithmetic already rides),
// so an entry mouth, a CALL result at a pin seat, and
// a vessel projection (GET / PGET / HEAD) carry that
// interval into the width exploration even where no
// narrower bound is known. A computed ADD/SUB/MUL/NEG
// result carries no such interval past its own
// overflow -- its oracle reading there is !_ under a
// present seat, the summand shape the law breaks on
// -- so distRangeOf still drops those ranges, and
// the width stays open by name.
const DIST_FULL: DistRange = [DIST_I64_MIN, DIST_I64_MAX];
const distSeatRange = (
  op: string, seat: SeatX,
): DistRange | undefined =>
  (seat === "Int" || seat === "MaybeInt") &&
  (op === "ENTRY" || op === "CALL" || op === "GET" ||
   op === "PGET" || op === "HEAD")
    ? DIST_FULL : undefined;

interface DistSlot {
  seat: SeatX;
  start: number; // segment start, -1: not one segment
  end: number;
  op: string;
  id: string; // value identity, for the common factor
  args: DistSlot[];
  range?: DistRange;
}
interface DistCandidate {
  i: number; // the ADD/SUB word
  op: string;
  side: "left" | "right";
  start: number;
  base: number; // stack depth below the pattern
  a: DistSlot; a2: DistSlot; b: DistSlot; c: DistSlot;
}

function distRangeOf(
  op: string, arg: number | string | undefined,
  args: DistSlot[], seat: SeatX,
): DistRange | undefined {
  const x = args[0];
  const y = args[1];
  if (op === "LIT" && typeof arg === "number" &&
      Number.isInteger(arg)) {
    const v = BigInt(arg);
    return [v, v];
  }
  if ((op === "LT" || op === "LE" || op === "EQ" ||
       op === "DEQ" || op === "PRESENT" || op === "EMPTY" ||
       op === "ISFN") && seat === "Int") {
    return [0n, 1n];
  }
  if (!x?.range) return undefined;
  if (op === "NEG") {
    const r: DistRange = [-x.range[1], -x.range[0]];
    return distWithin(r) ? r : undefined;
  }
  if (!y?.range) return undefined;
  if (op === "XORVAL") {
    const r = distHull([x.range, y.range]);
    return distWithin(r) ? r : undefined;
  }
  if (op === "DIV" || op === "MOD") {
    // Present-case bound: a quotient's magnitude never
    // passes the dividend's (a nonzero divisor has
    // magnitude at least 1; INT_MIN/-1 is !_), a
    // remainder's never passes the divisor's, and the
    // survival readings stand in the hull. The result
    // seat is MaybeInt (区切り4b), so this interval is
    // what lets a DIV-result factor close its range.
    const bound = op === "DIV" ? x.range : y.range;
    const m = bound[0] < 0n ? -bound[0] : bound[0];
    const n = bound[1] < 0n ? -bound[1] : bound[1];
    const cap = m > n ? m : n;
    const r = distHull([x.range, y.range, [-cap, cap]]);
    return distWithin(r) ? r : undefined;
  }
  if (op !== "ADD" && op !== "SUB" && op !== "MUL") {
    return undefined;
  }
  if (baseSeat(x.seat) !== "Int" || baseSeat(y.seat) !== "Int") {
    return undefined;
  }
  // A maybe side's absent reading answers the surviving
  // side standing, so its range joins the hull.
  const parts = [op === "ADD" ? distAdd(x.range, y.range)
    : op === "SUB" ? distSub(x.range, y.range)
    : distMul(x.range, y.range)];
  if (isMaybe(x.seat)) parts.push(y.range);
  if (isMaybe(y.seat)) parts.push(x.range);
  const r = distHull(parts);
  return distWithin(r) ? r : undefined;
}

const DIST_BINARY = new Set([
  "ADD", "SUB", "MUL", "DIV", "MOD", "LT", "LE", "EQ",
  "DEQ", "GET", "RANGE", "GETONE", "SPREAD", "PFCMP",
  "ROWSTEP", "XORVAL", "APPLY", "MAPAPPLY",
]);
const DIST_UNARY = new Set([
  "HEAD", "TAIL", "EMPTY", "BOUNDARY", "NEG", "PRESENT",
  "GETFIELD", "PGET", "MAT", "FOLDOP", "ROWFINISH",
  "ADDR", "FORCE", "SITE", "ISFN", "CHECKFN",
]);

function distSimulate(
  words: Word[],
  entry: SeatX[],
  pins: Map<string, Pin>,
  fns: Map<string, FnInfo>,
  seats: (SeatX | undefined)[] | undefined,
  ctx: SeatCtx = new Map(),
): { candidates: DistCandidate[]; depthBefore: number[] } {
  const candidates: DistCandidate[] = [];
  const depthBefore: number[] = [];
  let stack: DistSlot[] = entry.map((seat, j) => {
    const range = distSeatRange("ENTRY", seat);
    return {
      seat, start: -1, end: -1, op: "ENTRY",
      id: `entry:${j}`, args: [],
      ...(range ? { range } : {}),
    };
  });
  let reachable = true;
  const snapshots = new Map<number, DistSlot[]>();
  const joinSlot = (a: DistSlot, b: DistSlot): DistSlot =>
    a.id === b.id && a.start === b.start && a.end === b.end
      ? { ...a, seat: widenSeat(a.seat, b.seat) }
      : {
          seat: widenSeat(a.seat, b.seat), start: -1, end: -1,
          op: "JOIN", id: `join:${a.id}|${b.id}`, args: [],
          ...(a.range && b.range
            ? { range: distHull([a.range, b.range]) } : {}),
        };
  const snapshot = (target: number): void => {
    const prev = snapshots.get(target);
    snapshots.set(target,
      prev && prev.length === stack.length
        ? prev.map((s, j) => joinSlot(s, stack[j] as DistSlot))
        : [...stack]);
  };
  words.forEach((word, i) => {
    const snap = snapshots.get(i);
    if (snap) {
      stack = reachable && stack.length === snap.length
        ? stack.map((s, j) => joinSlot(s, snap[j] as DistSlot))
        : [...snap];
      reachable = true;
    }
    depthBefore[i] = stack.length;
    const [op, arg] = word;
    if (!reachable) return;
    const missing = (): DistSlot => ({
      seat: "Cell", start: -1, end: i, op: "?",
      id: `missing:${i}`, args: [],
    });
    const pop = (): DistSlot => stack.pop() ?? missing();
    const pops = (n: number): DistSlot[] => {
      const out: DistSlot[] = [];
      for (let j = 0; j < n; j++) out.unshift(pop());
      return out;
    };
    const segStart = (consumed: DistSlot[]): number => {
      if (consumed.length === 0) return i;
      let expect = (consumed[0] as DistSlot).start;
      if (expect < 0) return -1;
      for (const s of consumed) {
        if (s.start !== expect || s.end < s.start) return -1;
        expect = s.end + 1;
      }
      return expect === i ? (consumed[0] as DistSlot).start : -1;
    };
    const defaultSeat: SeatX = op === "LIT" ? "Int"
      : op === "FLIT" ? "Float" : op === "CLIT" ? "Char"
      : op === "VOID" ? "Void" : op === "NIL" ? "[Int ~Int]"
      : op === "PLACE" ? "Place" : "Cell";
    const make = (
      consumed: DistSlot[], seatOverride?: SeatX,
    ): DistSlot => {
      const seat = seatOverride ?? seats?.[i] ?? defaultSeat;
      const range = distRangeOf(op, arg, consumed, seat) ??
        distSeatRange(op, seat);
      return {
        seat, start: segStart(consumed), end: i, op,
        id: `${op}${arg !== undefined ? `:${String(arg)}` : ""}` +
          `(${consumed.map((s) => s.id).join(",")})`,
        args: consumed, ...(range ? { range } : {}),
      };
    };
    const copy = (s: DistSlot): DistSlot => ({
      seat: s.seat, start: i, end: i, op, id: s.id,
      args: [s], ...(s.range ? { range: s.range } : {}),
    });
    if ((op === "ADD" || op === "SUB") && stack.length >= 2) {
      const s2 = stack[stack.length - 1] as DistSlot;
      const s1 = stack[stack.length - 2] as DistSlot;
      if (s1.op === "MUL" && s2.op === "MUL" &&
          s1.args.length === 2 && s2.args.length === 2) {
        const [x1, y1] = s1.args as [DistSlot, DistSlot];
        const [x2, y2] = s2.args as [DistSlot, DistSlot];
        const partition = (s: DistSlot): boolean =>
          (s.args[0] as DistSlot).start === s.start &&
          (s.args[0] as DistSlot).end + 1 ===
            (s.args[1] as DistSlot).start &&
          (s.args[1] as DistSlot).end === s.end - 1;
        if (s1.start >= 0 && s2.start === s1.end + 1 &&
            s2.end === i - 1 && partition(s1) && partition(s2)) {
          if (x1.id === x2.id) {
            candidates.push({
              i, op, side: "left", start: s1.start,
              base: stack.length - 2, a: x1, a2: x2, b: y1, c: y2,
            });
          } else if (y1.id === y2.id) {
            candidates.push({
              i, op, side: "right", start: s1.start,
              base: stack.length - 2, a: y1, a2: y2, b: x1, c: x2,
            });
          }
        }
      }
    }
    if (["LIT", "FLIT", "CLIT", "PLACE", "VOID", "NIL"]
        .includes(op)) {
      stack.push(make([]));
    } else if (op === "LIST" || op === "STRMAKE" ||
               op === "PRODUCT") {
      stack.push(make(pops(arg as number)));
    } else if (op === "STRUCT") {
      stack.push(make(pops(2 * (arg as number))));
    } else if (op === "DUP") {
      stack.push(copy(stack[stack.length - 1] ?? missing()));
    } else if (op === "SWAP") {
      const a = pop(); const b = pop(); stack.push(a, b);
    } else if (op === "DROP") {
      pop();
    } else if (op === "PICK") {
      stack.push(copy(
        stack[stack.length - 1 - (arg as number)] ?? missing()));
    } else if (op === "SLIDE") {
      const top = pop();
      pops(arg as number);
      stack.push({
        seat: top.seat, start: -1, end: i, op, id: top.id,
        args: [top], ...(top.range ? { range: top.range } : {}),
      });
    } else if (op === "EMIT") {
      const s = stack[stack.length - 1];
      if (s) stack[stack.length - 1] = { ...s, end: i, op, args: [s] };
    } else if (op === "JMP") {
      snapshot(arg as number);
      reachable = false;
    } else if (op === "JZ") {
      pop();
      snapshot(arg as number);
    } else if (op === "RET" || op === "HALT") {
      reachable = false;
    } else if (op === "CALL") {
      const pin = pins.get(arg as string);
      const target = ctx.get(arg as string);
      const arity = target?.eligible ? target.mouths
        : pin ? pin.in.length
        : (fns.get(arg as string)?.arity ?? 1);
      const consumed = pops(arity);
      const outs = target?.eligible ? target.out
        : pin ? pin.out : ["Cell" as SeatX];
      if (outs.length === 1) {
        stack.push(make(consumed, seats?.[i] ?? outs[0]));
      } else {
        for (const seat of outs) {
          const range = distSeatRange(op, seat);
          stack.push({
            seat, start: -1, end: i, op,
            id: `CALL:${String(arg)}` +
              `(${consumed.map((s) => s.id).join(",")})`,
            args: consumed,
            ...(range ? { range } : {}),
          });
        }
      }
    } else if (op === "CLOSURE") {
      const text = arg as string;
      const n = Number(text.slice(text.lastIndexOf(":") + 1));
      stack.push(make(pops(n)));
    } else if (op === "REST") {
      stack.push(make(pops(1 + ((arg as number) & 0xfffff))));
    } else if (op === "SLICE") {
      stack.push(make(pops(3)));
    } else if (DIST_BINARY.has(op)) {
      stack.push(make(pops(2)));
    } else if (DIST_UNARY.has(op)) {
      stack.push(make(pops(1)));
    }
    // An unknown word leaves the stack standing, as
    // annotate leaves it; emission refuses it by name.
  });
  return { candidates, depthBefore };
}

const DIST_PURE = new Set([
  "PICK", "LIT", "FLIT", "CLIT", "VOID", "DUP", "DROP",
  "ADD", "SUB", "MUL", "DIV", "MOD", "NEG", "LT", "LE",
  "EQ", "DEQ", "PRESENT", "HEAD", "EMPTY", "ISFN",
  // Vessel construction allocates and nothing else;
  // dropping the second factor segment's allocation is
  // unobservable in the value reading.
  "NIL", "LIST", "STRMAKE",
]);

// The judgement for a candidate: a named decline, or
// the rewrite fires -- under the wide-exact-128-carry
// claim when the carried required width passes the
// fixed 64 and closes at 128+carry.
interface DistJudgement {
  decline?: string;
  widthSeat?: string;
}
function distDecide(
  words: Word[], cand: DistCandidate, depthBefore: number[],
): DistJudgement {
  // Segment shape: no control or stack surgery inside a
  // segment, and a kept segment's PICK/DUP/DROP reads
  // only below-pattern or segment-internal slots -- the
  // one exception is the left form's b segment reading
  // the factor slot below it, which stands there in
  // both forms. The dropped second factor segment is
  // checked for control words only; its reads die with
  // it, its purity is judged below.
  const bases: [DistSlot, number, boolean][] =
    cand.side === "left"
      ? [[cand.a, cand.base, true], [cand.b, cand.base + 1, true],
         [cand.a2, cand.base + 1, false],
         [cand.c, cand.base + 2, true]]
      : [[cand.b, cand.base, true], [cand.a, cand.base + 1, true],
         [cand.c, cand.base + 1, true],
         [cand.a2, cand.base + 2, false]];
  for (const [seg, segBase, kept] of bases) {
    for (let w = seg.start; w <= seg.end; w++) {
      const [op, arg] = words[w] as Word;
      if (["JMP", "JZ", "RET", "HALT", "SWAP", "SLIDE"]
          .includes(op)) {
        return { decline: "distributive-segment-shape" };
      }
      if (!kept) continue;
      if (op === "DROP" && (depthBefore[w] as number) <= segBase) {
        return { decline: "distributive-segment-shape" };
      }
      if (op === "PICK" || op === "DUP") {
        const pos = (depthBefore[w] as number) - 1 -
          (op === "PICK" ? (arg as number) : 0);
        const allowed = pos < cand.base || pos >= segBase ||
          (cand.side === "left" && seg === cand.b &&
           pos === cand.base);
        if (!allowed) return { decline: "distributive-segment-shape" };
      }
    }
  }
  for (const [op, arg] of words) {
    if ((op === "JMP" || op === "JZ") &&
        typeof arg === "number" &&
        arg > cand.start && arg <= cand.i) {
      return { decline: "distributive-branch-target" };
    }
  }
  const summand = (s: DistSlot): string | undefined => {
    if (s.seat === "Int") return undefined;
    if (s.seat === "MaybeInt" || s.seat === "Void") {
      return "distributive-maybe-summand";
    }
    if (baseSeat(s.seat) === "Float") {
      return "distributive-float";
    }
    if (baseSeat(s.seat) === "Char") {
      return "distributive-char";
    }
    if (s.op === "PRODUCT") return "distributive-product";
    if (VESSEL.has(baseSeat(s.seat)) ||
        ["LIST", "NIL", "STRMAKE", "STRUCT", "ROWFINISH"]
          .includes(s.op)) {
      return "distributive-vessel";
    }
    return "distributive-open-seat";
  };
  const declineB = summand(cand.b);
  if (declineB) return { decline: declineB };
  const declineC = summand(cand.c);
  if (declineC) return { decline: declineC };
  const a = cand.a;
  if (a.seat !== "Int" && a.seat !== "MaybeInt" &&
      a.seat !== "Void") {
    if (baseSeat(a.seat) === "Float") {
      return { decline: "distributive-float" };
    }
    if (baseSeat(a.seat) === "Char") {
      return { decline: "distributive-char" };
    }
    if (a.op === "PRODUCT") return { decline: "distributive-product" };
    if (VESSEL.has(baseSeat(a.seat))) {
      return { decline: "distributive-vessel" };
    }
    if (baseSeat(a.seat) === "Fn") {
      return { decline: "distributive-fn-factor" };
    }
    return { decline: "distributive-open-seat" };
  }
  for (const seg of [cand.a, cand.a2]) {
    for (let w = seg.start; w <= seg.end; w++) {
      if (!DIST_PURE.has((words[w] as Word)[0])) {
        return { decline: "distributive-effectful-factor" };
      }
    }
  }
  // The width exploration and the wide-exact seat
  // (wide-exact-128-carry, 2026-12-28): known !_ and
  // known 0 close it for every present summand pair;
  // intervals close it at the fixed 64 where every
  // intermediate and the final stand inside i64 (the
  // A safety valve, no seat claim needed), and past
  // 64 at every required width up to 129 = 128+carry,
  // the exact reading agreeing in both forms there
  // by the ruling -- final-only and both-products-out
  // (the B classes) named as before, a b +/- c past
  // i64 sum-wide, every other intermediate overflow
  // wide-intermediate, and the width-129 full mouth
  // full-width-129, the carry bit itself. A MaybeInt factor's absent reading
  // answers b +/- c in both forms either way, so the
  // present-case intervals judge it. A required
  // width past 129 declines under
  // distributive-overflow-oracle, the width claim
  // stated by distWidthClaim: the carry bit is the
  // last extension this seat states, and a wider
  // exact value is named, never folded in.
  if (a.seat === "Void") return {};
  if (a.range && a.range[0] === 0n && a.range[1] === 0n) {
    return {};
  }
  if (a.range && cand.b.range && cand.c.range) {
    const sum = cand.op === "ADD"
      ? distAdd(cand.b.range, cand.c.range)
      : distSub(cand.b.range, cand.c.range);
    const ab = distMul(a.range, cand.b.range);
    const ac = distMul(a.range, cand.c.range);
    const total = cand.op === "ADD"
      ? distAdd(ab, ac) : distSub(ab, ac);
    if ([sum, ab, ac, total, distMul(a.range, sum)]
        .every(distWithin)) {
      return {};
    }
    const width = Math.max(
      distWidth(ab), distWidth(ac), distWidth(sum),
      distWidth(total), distWidth(distMul(a.range, sum)));
    if (width <= 129) {
      const whollyOut = (r: DistRange): boolean =>
        r[1] < DIST_I64_MIN || r[0] > DIST_I64_MAX;
      const klass = distWithin(ab) && distWithin(ac) &&
          distWithin(sum) ? "final-only"
        : whollyOut(ab) && whollyOut(ac) &&
          distWithin(sum) &&
          whollyOut(distMul(a.range, sum))
          ? "both-products-out"
        : width > 128 ? "full-width-129"
        : !distWithin(sum) ? "sum-wide"
        : "wide-intermediate";
      // The exact surface stands only where the
      // exact total provably stands in i64 (either
      // interval bound: the expanded sum, or the
      // factored product a*(b +/- c), the same exact
      // total); past that the exact-gated surface
      // is !_ and the typed wrapping surface is the
      // named open wide-exact-surface-void-open,
      // stated in the claim, never claimed correct.
      const surfaceOpen = !distWithin(total) &&
        !distWithin(distMul(a.range, sum));
      return {
        widthSeat: `wide-exact-128-carry (required ` +
          `width ${width}, ${klass}, 128+carry` +
          (surfaceOpen
            ? ", wide-exact-surface-void-open" : "") +
          `)`,
      };
    }
  }
  return { decline: "distributive-overflow-oracle" };
}

// The width claim a distributive-overflow-oracle
// decline carries in the ledger: the required signed
// width the exploration found past 128+carry
// (wide-exact-exceeds-128-carry, the extension past
// the carry bit named with its width, never folded
// into the 128 seat), or the operand whose width no
// interval states (overflow-width-open). Empty for
// every other decline, whose name already states its
// root.
function distWidthClaim(cand: DistCandidate): string {
  const a = cand.a;
  if (!a.range || !cand.b.range || !cand.c.range) {
    const open = [!a.range ? "a" : "",
      !cand.b.range ? "b" : "", !cand.c.range ? "c" : ""]
      .filter((s) => s !== "").join(",");
    return `overflow-width-open (${open} width not ` +
      `statically determined from the seats)`;
  }
  const sum = cand.op === "ADD"
    ? distAdd(cand.b.range, cand.c.range)
    : distSub(cand.b.range, cand.c.range);
  const widths = [
    distWidth(distMul(a.range, cand.b.range)),
    distWidth(distMul(a.range, cand.c.range)),
    distWidth(sum),
    distWidth(cand.op === "ADD"
      ? distAdd(distMul(a.range, cand.b.range),
          distMul(a.range, cand.c.range))
      : distSub(distMul(a.range, cand.b.range),
          distMul(a.range, cand.c.range))),
    distWidth(distMul(a.range, sum)),
  ];
  return `wide-exact-exceeds-128-carry (required ` +
    `width ${Math.max(...widths)}, 128+carry)`;
}

function distRewrite(words: Word[], cand: DistCandidate): Word[] {
  const seg = (s: DistSlot): Word[] =>
    words.slice(s.start, s.end + 1);
  const body: Word[] = cand.side === "left"
    ? [...seg(cand.a), ...seg(cand.b), ...seg(cand.c),
       [cand.op], ["MUL"]]
    : [...seg(cand.b), ...seg(cand.c), [cand.op],
       ...seg(cand.a), ["MUL"]];
  const shrink = (cand.i + 1 - cand.start) - body.length;
  const out = [...words.slice(0, cand.start), ...body,
    ...words.slice(cand.i + 1)];
  return out.map((w) =>
    (w[0] === "JMP" || w[0] === "JZ") &&
    typeof w[1] === "number" && w[1] > cand.i
      ? [w[0], w[1] - shrink] as Word : w);
}

// One stream's factor pass: rewrite the first firing
// candidate, resimulate, and name every candidate that
// still declines once none fires. A stream with no
// structural candidate never pays the probe annotate.
function distributivePass(
  words0: Word[],
  entry: SeatX[],
  pins: Map<string, Pin>,
  fns: Map<string, FnInfo>,
  where: string,
  open: string[],
  wiring: SeatWiring,
  ctx: SeatCtx = new Map(),
  nameCtx?: NameSeatCtx,
): Word[] {
  let words = words0;
  for (;;) {
    const structural =
      distSimulate(words, entry, pins, fns, undefined, ctx);
    if (structural.candidates.length === 0) return words;
    // The probe annotate judges seats at this pass's
    // effective entry/out seats (区切り4e); its wiring
    // is discarded, only the seat column stands.
    const probe = annotate(
      words, entry, pins, [], where, fns, freshWiring(),
      ctx, where, nameCtx);
    const sim = distSimulate(
      words, entry, pins, fns, probe.map((x) => x.seat),
      ctx);
    let fired = false;
    for (const cand of sim.candidates) {
      const judgement =
        distDecide(words, cand, sim.depthBefore);
      if (judgement.decline === undefined) {
        words = distRewrite(words, cand);
        wiring.distributiveFactor.push(where);
        if (judgement.widthSeat !== undefined) {
          wiring.overflowWidthSeat.push(
            `${where}: ${judgement.widthSeat}`);
        }
        fired = true;
        break;
      }
    }
    if (!fired) {
      for (const cand of sim.candidates) {
        const decline = distDecide(
          words, cand, sim.depthBefore).decline as string;
        open.push(
          `${where}: ${cand.op} ${decline} ` +
          (decline === "distributive-overflow-oracle"
            ? `${distWidthClaim(cand)} ` : "") +
          `(a ${cand.a.seat}, b ${cand.b.seat}, ` +
          `c ${cand.c.seat}), expanded form stands`);
      }
      return words;
    }
  }
}

function annotateProgram(
  prog: ForthProgram,
  pins: Map<string, Pin>,
  distributive = false,
): {
  main: Annotated[]; defs: Map<string, Annotated[]>;
  open: string[]; typedFoldop: string[];
  maybeIntArith: string[]; typedDivmodNegXorval: string[];
  distributiveFactor: string[];
  overflowWidthSeat: string[];
  gpgpuKernelSeat: string[];
  timerSeat: string[];
  inferredEntry: string[];
  entryGuardClone: string[];
  guardClones: Map<string, GuardClone>;
  lengthSeat: string[]; pinLengthSeat: string[];
  nameSeatClaim: string[]; structKeyParam: string[];
  listStringEntry: string[];
  seatClaimTransport: string[];
  productClaim: string[];
  consClaim: string[];
  escapeClaim: string[];
  presentNarrowing: string[];
  cellKindNarrowing: string[];
  cellJoinGuard: string[];
  spreadApplyClaim: string[];
  captureClaim: string[];
} {
  const fns = prog.fns ?? new Map<string, FnInfo>();
  const nameCtx = nameSeatCtxOf(prog);
  // Synthetic entry join (snir-typed-foldop-int): a
  // fold/map definition's argument entry seat is the join
  // of every APPLY candidate that names it, unless it
  // escaped or no site names it -- then Cell, as before.
  // Captures ride as Cell here; the pf capture join is
  // 3b (snir-typed-mapapply-pf-int).
  //
  // Entry inference (snir-entry-seat-inference, 区切り4e)
  // runs in the same fixed point for plain/pattern/seats
  // definitions with no captures: the effective entry
  // seat is widen(pin.in, every CALL candidate row, every
  // APPLY present-part contribution) and the effective
  // out seat is widen(pin.out, the RET join read at that
  // entry), both starting from Bottom (or the pin) and
  // widening monotonically -- a Cell start would stick:
  // a recursive definition's self candidate read at a
  // Cell entry is Cell, and the join could never close.
  // Bottom seats propagate through consuming words, so a
  // candidate read before its entry lands contributes
  // Bottom, not a polluting Cell. Escapes and partial
  // applications are sticky across passes: once an
  // identity consumption is seen at some widening of the
  // entry, the decline stands and the entry/out ride as
  // Cell (pin-entry-escape under a pin, where the typed
  // body honestly falls back to the Cell helpers --
  // the kind-checking mouth guard that could rescue the
  // present side is the next slice's named open, and
  // the typed retreat is recorded, not hidden).
  // say/ask/main stay outside by name (io-mouth-seat):
  // their mouths are the io boundary, not a join the
  // program's sites exhaust. Captures decline
  // (entry-inference-capture: the CLOSURE-site capture
  // join is a later candidate) and compose/pf/range/
  // identity decline (entry-inference-kind; pf is 3b).
  // A Cell candidate beside a pin does not widen the
  // pin (see DefSeat); a known incompatible candidate
  // joins to Cell and declines by seat
  // (entry-inference-cell-join). Only the final pass's
  // open/firing records stand, and the settled pass is
  // the soundness gate: its candidates are covered by
  // the entry they were read at, its RET join by the
  // out seat, and no escape stands unrecorded there.
  const cellEntry = (name: string): SeatX[] => {
    const info = fns.get(name);
    return info ? Array.from(
        { length: info.captures + info.arity },
        () => "Cell" as SeatX)
      : ["Cell"];
  };
  const ioMouths = new Set(["say", "ask", "main"]);
  let syntheticEntry = new Map<string, SeatX[]>();
  for (const name of prog.defs.keys()) {
    if (syntheticKind(fns, name) && !pins.has(name)) {
      syntheticEntry.set(name, cellEntry(name));
    }
  }
  let ctx: SeatCtx = new Map();
  for (const name of prog.defs.keys()) {
    const pin = pins.get(name);
    const info = fns.get(name);
    const kind = info?.kind ?? "plain";
    const captures = info?.captures ?? 0;
    const mouths = pin ? pin.in.length : (info?.arity ?? 1);
    const synthetic = kind === "fold" || kind === "map";
    const eligible = !ioMouths.has(name) && !synthetic &&
      (kind === "plain" || kind === "pattern" ||
       kind === "seats") && captures === 0;
    const composeClaim = kind === "compose" && !pin &&
      !ioMouths.has(name);
    const decline = ioMouths.has(name) ? "io-mouth-seat"
      : synthetic ? undefined
      : composeClaim ? "checkfn-capture-claim-shared-body"
      : !(kind === "plain" || kind === "pattern" ||
          kind === "seats") ? "entry-inference-kind"
      : captures > 0 ? "entry-inference-capture"
      : undefined;
    ctx.set(name, {
      entry: eligible
        ? (pin ? [...pin.in]
          : Array.from({ length: mouths },
              () => "Bottom" as SeatX))
        : composeClaim
          ? [...Array.from({ length: captures },
              () => "Bottom" as SeatX),
             ...Array.from({ length: mouths },
              () => "Cell" as SeatX)]
        : pin ? [...pin.in] : cellEntry(name),
      out: eligible
        ? (pin ? [...pin.out] : ["Bottom" as SeatX])
        : pin ? [...pin.out] : ["Cell" as SeatX],
      eligible, mouths,
      ...(decline ? { decline } : {}),
    });
  }
  const stickyEscapes = new Set<string>();
  // The last landed synthetic entry seat per definition,
  // for the length widening accumulation (区切り4c): the
  // synthetic entry starts at the Cell placeholder, so
  // the accumulation base is the first joined seat, not
  // the placeholder.
  const syntheticLanded = new Map<string, SeatX>();
  const stickyPartial = new Set<string>();
  const stickyPartialReasons =
    new Map<string, Set<string>>();
  let main: Annotated[] = [];
  let defs = new Map<string, Annotated[]>();
  let open: string[] = [];
  let wiring: SeatWiring = freshWiring();
  let streams = new Map<string, Word[]>();
  const runPass = (): void => {
    capEscapeLog.length = 0;
    open = [];
    defs = new Map();
    streams = new Map();
    wiring = freshWiring();
    for (const [name, body] of prog.defs) {
      const pin = pins.get(name);
      const seat = ctx.get(name) as DefSeat;
      const joined = syntheticEntry.get(name);
      const entry: SeatX[] = joined ? [...joined]
        : [...seat.entry];
      if (seat.decline &&
          (!pin || (seat.eligible &&
            seat.decline !== "entry-inference-no-site"))) {
        const reasons = seat.decline ===
            "entry-inference-partial-apply"
          ? stickyPartialReasons.get(name) : undefined;
        open.push(seat.decline ===
            "checkfn-capture-claim-shared-body"
          ? `def ${name} ${seat.decline}, generic body ` +
            `capture seats join as ` +
            `[${entry.slice(0, entry.length - seat.mouths)
              .join(", ")}], arg/out ride as Cell; ` +
            `per-instance capture claim transports at ` +
            `APPLY sites`
          : `def ${name} ${seat.decline}, ` +
            `entry seats ride as Cell` +
            (reasons && reasons.size > 0
              ? ` (${[...reasons].sort().join(", ")})`
              : ""));
      } else if (!pin && syntheticEntry.has(name) &&
          entry.every((s) => s === "Cell")) {
        open.push(
          `def ${name} unpinned, entry seats ride as Cell`);
      }
      // 区切りD1: the direct targets rewrite the
      // expanded distributive form before annotation,
      // judged at this pass's entry seats; only the
      // final pass's firing/decline records stand, as
      // with the seat wiring. The LLVM comparison route
      // keeps the expanded form
      // (distributive-factor-llvm, named open).
      const stream = distributive
        ? distributivePass(
            body, entry, pins, fns, name, open, wiring, ctx,
            nameCtx)
        : body;
      streams.set(name, stream);
      defs.set(name, annotate(
        stream, entry, pins, open, name, fns, wiring, ctx,
        name, nameCtx));
    }
    const mainStream = distributive
      ? distributivePass(
          prog.words, [], pins, fns, "main", open, wiring,
          ctx, nameCtx)
      : prog.words;
    main = annotate(
      mainStream, [], pins, open, "main", fns, wiring, ctx,
      undefined, nameCtx);
  };
  const seatsEqual = (a: SeatX[], b: SeatX[]): boolean =>
    a.length === b.length && a.every((s, j) => s === b[j]);
  let settled = false;
  // Each pass widens at least one seat one lattice step
  // (Bottom -> present -> Maybe -> Cell) or settles;
  // the cap is generous over the definition count, and
  // a program that still has not settled declines by
  // name instead of claiming an unclosed seat.
  for (let pass = 0;
       pass <= (prog.defs.size + 2) * 4; pass++) {
    runPass();
    for (const name of wiring.escapes) stickyEscapes.add(name);
    for (const name of capEscapeLog) stickyEscapes.add(name);
    for (const name of wiring.partialApply) {
      stickyPartial.add(name);
    }
    for (const [name, reasons] of wiring.partialReasons) {
      const kept = stickyPartialReasons.get(name) ??
        new Set<string>();
      for (const reason of reasons) kept.add(reason);
      stickyPartialReasons.set(name, kept);
    }
    // checkfn-capture-claim-call: a direct CALL of a
    // compose definition applies the capture-row
    // stages at seats no instance claim states, so
    // those stage identities escape stickily.
    for (const name of wiring.captureClaimCall) {
      for (const row of
          wiring.captureCandidates.get(name) ?? []) {
        for (const cap of row) {
          for (const id of seatIdentities(cap)) {
            stickyEscapes.add(id);
          }
        }
      }
    }
    let changed = false;
    const nextCtx: SeatCtx = new Map();
    for (const [name, seat] of ctx) {
      if (!seat.eligible) {
        // checkfn-capture-claim generic body: the
        // capture entry seats are the join of every
        // CLOSURE capture row, downgraded from an
        // identity claim to the Fn kind -- the shared
        // body states no instance's stages, records no
        // stage candidate, and a join that loses a
        // stage identity here escapes nothing (the
        // per-instance claim is the recorder). A direct
        // CALL of the compose definition drops the
        // capture seats to Cell, as does a definition
        // no CLOSURE site captures into. The arg/out
        // seats ride as Cell; the chain at each APPLY
        // site states the answer seat there.
        const info = fns.get(name);
        if (info?.kind === "compose" && !pins.has(name) &&
            seat.decline ===
              "checkfn-capture-claim-shared-body") {
          const rows =
            wiring.captureCandidates.get(name) ?? [];
          const called = wiring.captureClaimCall.has(name);
          const entry = seat.entry.map((old, j) => {
            if (j >= info.captures) return "Cell" as SeatX;
            if (called || rows.length === 0) {
              return widenAccum(old, "Cell");
            }
            const joined = rows.reduce<SeatX>(
              (a, row) => widenSeat(a, row[j] as SeatX),
              "Bottom");
            const downgraded =
              identityName(joined) !== undefined
                ? "Fn" as SeatX : joined;
            return widenAccum(old, downgraded);
          });
          const next: DefSeat = { ...seat, entry };
          if (!seatsEqual(entry, seat.entry)) {
            changed = true;
          }
          nextCtx.set(name, next);
          continue;
        }
        nextCtx.set(name, seat);
        continue;
      }
      const pin = pins.get(name);
      let entry: SeatX[];
      let out: SeatX[];
      let decline: string | undefined;
      if (stickyPartial.has(name)) {
        decline = "entry-inference-partial-apply";
        entry = Array.from({ length: seat.mouths },
          () => "Cell" as SeatX);
        out = seat.out.map(() => "Cell" as SeatX);
      } else if (stickyEscapes.has(name)) {
        decline = pin ? "pin-entry-escape"
          : "entry-inference-escape";
        entry = Array.from({ length: seat.mouths },
          () => "Cell" as SeatX);
        out = seat.out.map(() => "Cell" as SeatX);
      } else {
        const sites = (wiring.callSites.get(name) ?? 0) +
          (wiring.applySites.get(name) ?? 0);
        const joined: SeatX[] = pin ? [...pin.in]
          : Array.from({ length: seat.mouths },
              () => "Bottom" as SeatX);
        for (const row of wiring.callCandidates.get(name) ?? []) {
          row.forEach((got, j) => {
            // A Cell candidate beside a pin seat does
            // not refute the pin assert; at an
            // unobserved (Bottom) pin mouth the pin
            // asserts nothing, so the Cell candidate
            // joins and the mouth rides Cell by name
            // (unobserved-pin-seat).
            if (got === "Bottom" ||
                (pin && got === "Cell" &&
                 pin.in[j] !== "Bottom")) {
              return;
            }
            joined[j] = widenSeat(joined[j] as SeatX, got);
          });
        }
        // APPLY fulfill rows (seat-claim-transport):
        // the bound claim row joins mouth by mouth in
        // the fulfill step, the same join a CALL row
        // makes; a Bottom seat is unlanded and a Cell
        // seat beside a pin does not refute the pin.
        for (const row of wiring.applyCandidates.get(name) ?? []) {
          row.forEach((got, j) => {
            if (got === "Bottom" ||
                (pin && got === "Cell" &&
                 pin.in[j] !== "Bottom")) {
              return;
            }
            joined[j] = widenSeat(joined[j] as SeatX, got);
          });
        }
        if (seat.mouths > 0 && sites === 0) {
          // No feeding site yet: the entry stays Bottom
          // while the point runs (a site may still appear
          // as another entry widens to an identity); a
          // seat still Bottom at the settled pass rides
          // as Cell under this name.
          decline = "entry-inference-no-site";
          entry = joined;
        } else {
          entry = joined;
          if (entry.includes("Cell")) {
            decline = "entry-inference-cell-join";
          }
        }
        const rets = wiring.retSeats.get(name) ?? [];
        const retJoin = rets.reduce<SeatX>(
          (a, b) => widenSeat(a, b), "Bottom");
        const computedOut = rets.length === 0
          ? "Cell" as SeatX
          : widenSeat(
              pin ? pin.out[pin.out.length - 1] as SeatX
                : "Bottom", retJoin);
        out = [...seat.out];
        out[out.length - 1] = widenSeat(
          out[out.length - 1] as SeatX, computedOut);
        if (rets.length === 0 && decline === undefined) {
          decline = "entry-inference-no-site";
        }
      }
      // Monotone accumulation: the next entry/out widen
      // the current seats, never narrow them, so the
      // chain settles in finitely many steps and an
      // escape or Cell join, once landed, stands. The
      // accumulation is widenAccum, whose length
      // widening keeps a recursive REST chain's lower
      // bound from walking down one step per pass
      // (区切り4c).
      entry = entry.map((s, j) =>
        widenAccum(seat.entry[j] ?? "Cell", s));
      out = out.map((s, j) =>
        widenAccum(seat.out[j] ?? "Cell", s));
      if (decline === undefined && entry.includes("Cell")) {
        decline = "entry-inference-cell-join";
      }
      const next: DefSeat = {
        ...seat, entry, out,
        ...(decline ? { decline } : {}),
      };
      if (!decline) delete next.decline;
      if (!seatsEqual(entry, seat.entry) ||
          !seatsEqual(out, seat.out) ||
          decline !== seat.decline) {
        changed = true;
      }
      nextCtx.set(name, next);
    }
    const nextSynthetic = new Map<string, SeatX[]>();
    for (const name of syntheticEntry.keys()) {
      const info = fns.get(name) as FnInfo;
      const cands = wiring.candidates.get(name) ?? [];
      if (stickyEscapes.has(name) || cands.length === 0 ||
          info.arity !== 1) {
        nextSynthetic.set(name, cellEntry(name));
      } else {
        const joined = cands.reduce(widenSeat);
        // A Bottom join is no landing yet (the candidate
        // read an entry no site had reached): the Cell
        // placeholder stands this pass and the
        // accumulation base stays open for the real seat.
        const landed = joined === "Bottom" ? "Cell" as SeatX
          : widenAccum(
              syntheticLanded.get(name) ?? "Bottom", joined);
        if (joined !== "Bottom") {
          syntheticLanded.set(name, landed);
        }
        nextSynthetic.set(name, [
          ...Array.from({ length: info.captures },
            () => "Cell" as SeatX),
          landed,
        ]);
      }
      if (!seatsEqual(nextSynthetic.get(name) as SeatX[],
          syntheticEntry.get(name) as SeatX[])) {
        changed = true;
      }
    }
    ctx = nextCtx;
    syntheticEntry = nextSynthetic;
    if (!changed) {
      settled = true;
      break;
    }
  }
  if (!settled) {
    for (const seat of ctx.values()) {
      if (!seat.eligible) continue;
      seat.entry = seat.entry.map(() => "Cell" as SeatX);
      seat.out = seat.out.map(() => "Cell" as SeatX);
      seat.decline = "entry-inference-unsettled";
    }
    runPass();
  } else if ([...ctx.values()].some((seat) => seat.eligible &&
      (seat.entry.includes("Bottom") ||
       seat.out.includes("Bottom")))) {
    // A seat no candidate ever reached: Bottom is
    // internal, so it rides as Cell in one final pass
    // under entry-inference-no-site.
    for (const seat of ctx.values()) {
      if (!seat.eligible) continue;
      const bottom = seat.entry.includes("Bottom") ||
        seat.out.includes("Bottom");
      seat.entry = seat.entry.map(
        (s) => s === "Bottom" ? "Cell" as SeatX : s);
      seat.out = seat.out.map(
        (s) => s === "Bottom" ? "Cell" as SeatX : s);
      if (bottom && seat.decline === undefined) {
        seat.decline = "entry-inference-no-site";
      }
    }
    runPass();
  }
  for (const name of stickyEscapes) {
    if (syntheticEntry.has(name)) {
      open.push(
        `synthetic-seat-escape: ${name} entry seat rides as Cell`);
    }
  }
  // Firing records and the guard-clone decision
  // (entry-guard-clone). Where the join widened past a
  // pin and a typed seat dropped with it (a
  // vessel/float/char mouth or result: the fold loop,
  // the Float arithmetic the present pin carried
  // typed), the mouth guard plus absent-side clone
  // keeps the present side typed where the tag check
  // determines the seat kind uniquely: every widened
  // mouth stands at exactly Maybe<pin seat> and the
  // pin kind is tag-unique, so a present tag is the
  // pin seat the candidate join already stated and
  // any other tag is !_ (or a kind the join never
  // stated, which the clone's Cell seats answer
  // honestly either way). An escaped definition whose
  // pin mouths are all scalar Int/Float/Char is the
  // same shape with no candidate join behind it: the
  // tag alone establishes the pin seat, and every
  // other tag rides the Cell clone. The clone is the
  // body at the widened/Cell entry -- the stream
  // already annotated -- and its Cell arithmetic
  // rides arith_cell on AArch64 (the helper route the
  // fold/pf kernels already read), so the absent side
  // does not refuse there. Where the widened seat is
  // a cons/product claim or Cell, or the pin claim
  // stands deeper than the mouth tag (element, factor
  // or field seats; a length the tag cannot state),
  // the guard would have to validate the value
  // deeply, a second mechanism this slice does not
  // grow: entry-guard-clone-deep-seat names it and
  // the widened entry stands, so the answer still
  // closes. A self-tail jump would enter a side past
  // the guard (entry-guard-clone-self-tail), and a
  // present side that opens a seat of its own would
  // hide that open behind the guard
  // (entry-guard-clone-present-open); both decline
  // the same way. Int/MaybeInt widening drops no
  // typed seat (4a reads the MaybeInt tag inline), so
  // it records neither firing nor decline.
  const inferredEntry: string[] = [];
  const entryGuardClone: string[] = [];
  const cellJoinGuard: string[] = [];
  const guardClones = new Map<string, GuardClone>();
  const guardTagsOf = (s: SeatX): number[] | undefined => {
    if (s === "Int") return [1];
    if (s === "Float") return [3];
    if (s === "Char") return [5];
    if (s === "Str") return [4, 11];
    if (s === "CharSeq") return [2, 4, 11];
    if (s === "Struct") return [6];
    if (s === "Range") return [7];
    const v = parseVessel(s);
    if (v && !v.maybe) {
      return v.base === "[Char ~Char]" || v.base === "Str"
        ? [2, 4, 11] : [2, 11];
    }
    return undefined;
  };
  // Land the guard clone for one definition, or answer
  // the named decline reason. checks are the mouths
  // the guard reads; unchecked mouths keep the seat
  // the join (or the pin) already states on both
  // sides. The present side is annotated at the pin
  // entry over the same stream the clone rides; its
  // firing records join the wiring (both bodies are
  // emitted), its opens decline the clone instead of
  // standing twice or hiding.
  const tryGuardClone = (
    name: string,
    checks: { mouth: number; tags: number[];
      seat?: SeatX }[],
    mark: string,
    presentEntry?: SeatX[],
  ): string | undefined => {
    const pin = pins.get(name);
    const info = fns.get(name);
    const entry = presentEntry ?? pin?.in;
    if (!info || info.captures !== 0 || info.arity < 1 ||
        entry === undefined ||
        entry.length !== info.arity) {
      return "entry-guard-clone-frame";
    }
    const stream = streams.get(name) as Word[];
    const clone = defs.get(name) as Annotated[];
    const presentOpen: string[] = [];
    const pw = freshWiring();
    const present = annotate(
      stream, [...entry], pins, presentOpen, name, fns,
      pw, ctx, name, nameCtx);
    if (presentEntry !== undefined) {
      // cell-join-guard strictness: the present side is
      // annotated at a seat no candidate join stated, so
      // a consumption the clone pass did not record --
      // a new escape or partial application, or a
      // CALL/APPLY row the target entry does not cover
      // -- would break a seat claim elsewhere. It
      // declines by name instead of hiding behind the
      // guard; rows the settled entry already covers
      // (the clone pass read them wider) stand.
      for (const escaped of pw.escapes) {
        if (!stickyEscapes.has(escaped)) {
          return "entry-guard-clone-present-escape";
        }
      }
      for (const partial of pw.partialApply) {
        if (!stickyPartial.has(partial)) {
          return "entry-guard-clone-present-escape";
        }
      }
      const rowCovered = (
        target: string, row: SeatX[],
      ): boolean => {
        const seat = ctx.get(target);
        if (!seat?.eligible) return true;
        const targetPin = pins.get(target);
        return row.every((got, j) => got === "Bottom" ||
          widenSeat(seat.entry[j] ?? "Cell", got) ===
            (seat.entry[j] ?? "Cell") ||
          (targetPin !== undefined && got === "Cell" &&
            targetPin.in[j] !== "Bottom"));
      };
      for (const [target, rows] of pw.callCandidates) {
        if (!rows.every((row) => rowCovered(target, row))) {
          return "entry-guard-clone-present-row";
        }
      }
      for (const [target, rows] of pw.applyCandidates) {
        if (!rows.every((row) => rowCovered(target, row))) {
          return "entry-guard-clone-present-row";
        }
      }
      for (const [target, seats] of pw.candidates) {
        const joined = syntheticEntry.get(target);
        if (joined === undefined) continue;
        const want = joined[joined.length - 1] as SeatX;
        if (!seats.every((got) => got === "Bottom" ||
            widenSeat(want, got) === want)) {
          return "entry-guard-clone-present-row";
        }
      }
    }
    const selfTail = (s: Annotated[]): boolean =>
      s.some((a, i) => a.word[0] === "CALL" &&
        a.word[1] === name &&
        selfTailJmpArity(prog, name, s, i) !== undefined);
    if (selfTail(present) || selfTail(clone)) {
      return "entry-guard-clone-self-tail";
    }
    // A present-side open already standing in the
    // ledger from the clone annotation is named
    // already; only a new one would hide behind the
    // guard, and that declines the clone.
    if (presentOpen.some((o) => !open.includes(o))) {
      return "entry-guard-clone-present-open";
    }
    const typedOf = (s: Annotated[]): number =>
      s.filter((a) => a.mode === "typed").length;
    if (typedOf(present) <= typedOf(clone)) {
      return "entry-guard-clone-no-typed-gain";
    }
    wiring.typedFoldop.push(...pw.typedFoldop);
    wiring.maybeIntArith.push(...pw.maybeIntArith);
    wiring.typedDivmodNegXorval.push(
      ...pw.typedDivmodNegXorval);
    wiring.lengthSeat.push(...pw.lengthSeat);
    wiring.nameSeatClaim.push(...pw.nameSeatClaim);
    wiring.structKeyParam.push(...pw.structKeyParam);
    wiring.listStringEntry.push(...pw.listStringEntry);
    wiring.seatClaimTransport.push(...pw.seatClaimTransport);
    wiring.productClaim.push(...pw.productClaim);
    wiring.consClaim.push(...pw.consClaim);
    wiring.escapeClaim.push(...pw.escapeClaim);
    wiring.presentNarrowing.push(...pw.presentNarrowing);
    wiring.cellKindNarrowing.push(
      ...pw.cellKindNarrowing);
    wiring.spreadApplyClaim.push(...pw.spreadApplyClaim);
    wiring.captureClaim.push(...pw.captureClaim);
    guardClones.set(name, {
      present, checks, arity: info.arity,
    });
    const cellOf = (s: Annotated[]): number =>
      s.filter((a) => a.mode === "cell").length;
    entryGuardClone.push(
      `${name}: guard ` +
      checks.map((c) =>
        `mouth${c.mouth}:${c.tags.join("/")}`).join(" ") +
      ` present typed/cell ${typedOf(present)}/` +
      `${cellOf(present)} clone ${typedOf(clone)}/` +
      `${cellOf(clone)}` + (mark ? ` ${mark}` : ""));
    if (mark === "entry-inference-cell-join") {
      cellJoinGuard.push(
        `${name}: guard ` +
        checks.map((c) =>
          `mouth${c.mouth}:${c.tags.join("/")}=${c.seat}`)
          .join(" ") +
        ` present typed/cell ${typedOf(present)}/` +
        `${cellOf(present)} clone ${typedOf(clone)}/` +
        `${cellOf(clone)} entry-inference-cell-join`);
    }
    return undefined;
  };
  // Cell-join guard (cell-join-guard): a definition
  // whose entry join landed on Cell keeps the join
  // named, but where a Cell mouth's candidate rows
  // carry a scalar side -- one scalar kind, its Maybe,
  // or Void beside Cell or beside a conflicting kind --
  // the mouth tag determines that seat uniquely, and
  // the guard plus clone stands for the join itself.
  // The bundle measurement (10 bundles, overlap): 4403
  // cell-join definitions, 15005 Cell mouths of 16328;
  // 13989 mouths are cell-only (every candidate Cell,
  // the upstream Cell chain: 29051 of the Cell
  // candidate rows arrive from another cell-join
  // definition), 575 cell beside a scalar join, 360
  // cell beside a deep claim join, 37 transient
  // accumulation (the final join stands typed but an
  // earlier pass widened the entry to Cell and the
  // monotone accumulation kept it), 22 typed conflicts
  // with no Cell candidate. Only the scalar side
  // closes here; a deep seat (vessel element, product
  // factor, struct field, Fn identity, Str view base,
  // Range element) is not stated by the mouth tag and
  // declines by name in the cell-join line itself.
  const scalarKinds: { seat: SeatX; tag: number }[] = [
    { seat: "Int", tag: 1 }, { seat: "Float", tag: 3 },
    { seat: "Char", tag: 5 },
  ];
  for (const name of prog.defs.keys()) {
    const seat = ctx.get(name) as DefSeat;
    if (!seat.eligible ||
        seat.decline !== "entry-inference-cell-join" ||
        guardClones.has(name)) continue;
    const pin = pins.get(name);
    const rows = [
      ...(wiring.callCandidates.get(name) ?? []),
      ...(wiring.applyCandidates.get(name) ?? []),
    ];
    const checks: { mouth: number; tags: number[];
      seat: SeatX }[] = [];
    const presentEntry: SeatX[] = [...seat.entry];
    const declineCats: string[] = [];
    seat.entry.forEach((eff, mouth) => {
      if (eff !== "Cell") return;
      const cands = rows.map((row) => row[mouth] as SeatX);
      const pinSeat = pin?.in[mouth];
      let best: { seat: SeatX; tags: number[];
        weight: number } | undefined;
      for (const kind of scalarKinds) {
        const maybe = maybeSeat(kind.seat);
        const inSide = cands.filter((c) =>
          c === kind.seat || c === maybe || c === "Void");
        const presentRows = inSide.filter(
          (c) => c === kind.seat || c === maybe).length;
        const pinPresent = pinSeat === kind.seat ||
          pinSeat === maybe;
        if (presentRows === 0 && !pinPresent) continue;
        const sideSeat = inSide.includes(maybe) ||
            pinSeat === maybe ||
            (inSide.includes("Void") &&
              (inSide.includes(kind.seat) || pinPresent))
          ? maybe : kind.seat;
        const weight = presentRows +
          (pinPresent ? 1000 : 0);
        if (!best || weight > best.weight) {
          best = {
            seat: sideSeat,
            tags: sideSeat === kind.seat
              ? [kind.tag] : [kind.tag, 0],
            weight,
          };
        }
      }
      if (!best && cands.includes("Void") &&
          (pinSeat === undefined || pinSeat === "Bottom" ||
            pinSeat === "Void")) {
        // A Void-only side: tag 0 is the whole seat.
        best = { seat: "Void", tags: [0], weight: 0 };
      }
      if (best) {
        checks.push({
          mouth, tags: best.tags, seat: best.seat,
        });
        presentEntry[mouth] = best.seat;
        return;
      }
      // No scalar side: name the collision shape.
      let joinAll: SeatX = pinSeat ?? "Bottom";
      for (const got of cands) {
        if (got === "Bottom" ||
            (pin && got === "Cell" &&
              pinSeat !== "Bottom")) continue;
        joinAll = widenSeat(joinAll, got);
      }
      const typed = cands.filter(
        (c) => c !== "Cell" && c !== "Bottom");
      const cat = pinSeat === "Cell" ? "pin-cell"
        : joinAll !== "Cell" ? "transient-accum"
        : typed.length === 0 ? "cell-only"
        : cands.includes("Cell") ? "cell-deep-join"
        : "conflict-deep";
      if (!declineCats.includes(cat)) declineCats.push(cat);
    });
    const reason = checks.length === 0
      ? `cell-join-guard-${declineCats.join("+")}`
      : tryGuardClone(
          name, checks, "entry-inference-cell-join",
          presentEntry)?.replace(
            "entry-guard-clone-", "cell-join-guard-");
    const at = open.findIndex((o) =>
      o === `def ${name} entry-inference-cell-join, ` +
        `entry seats ride as Cell`);
    if (at >= 0) {
      const unchecked = seat.entry
        .map((eff, mouth) => eff === "Cell" &&
            !checks.some((c) => c.mouth === mouth)
          ? mouth : -1)
        .filter((mouth) => mouth >= 0);
      open[at] = reason === undefined
        ? `def ${name} entry-inference-cell-join, mouth ` +
          `guard plus absent-side clone stands; checked ` +
          `mouths ${checks.map((c) =>
            `${c.mouth}:${c.seat}`).join(" ")} ride the ` +
          `scalar seat, other tags ride Cell clone` +
          (unchecked.length > 0
            ? `; unchecked Cell mouths ` +
              `${unchecked.join(" ")} stand on both sides`
            : "")
        : `def ${name} entry-inference-cell-join, entry ` +
          `seats ride as Cell (${reason}: mouth guard ` +
          `plus absent-side clone not landed)`;
    }
  }
  // Escaped pin definitions: the guard answers the
  // escape where every pin mouth is scalar. The
  // pin-entry-escape open stands either way -- the
  // candidate join still does not exhaust the entry;
  // the guard is where the obligation now sits -- and
  // its text says which side of it the body rides.
  for (const name of prog.defs.keys()) {
    const seat = ctx.get(name) as DefSeat;
    if (!seat.eligible ||
        seat.decline !== "pin-entry-escape") continue;
    const pin = pins.get(name) as Pin;
    const scalar = pin.in.length > 0 && pin.in.every(
      (s) => s === "Int" || s === "Float" || s === "Char");
    const reason = scalar
      ? tryGuardClone(name, pin.in.map((s, mouth) => ({
          mouth, tags: guardTagsOf(s) as number[],
        })), "pin-entry-escape")
      : "entry-guard-clone-deep-seat";
    const at = open.findIndex((o) =>
      o === `def ${name} pin-entry-escape, ` +
        `entry seats ride as Cell`);
    if (at >= 0) {
      open[at] = reason === undefined
        ? `def ${name} pin-entry-escape, mouth guard ` +
          `plus absent-side clone stands; present side ` +
          `rides pin seats, other tags ride Cell clone`
        : `def ${name} pin-entry-escape, entry seats ` +
          `ride as Cell (${reason}: mouth guard plus ` +
          `absent-side clone not landed)`;
    }
  }
  for (const name of prog.defs.keys()) {
    const seat = ctx.get(name) as DefSeat;
    if (!seat.eligible) continue;
    if (seat.decline === "pin-entry-escape" ||
        seat.decline === "entry-inference-escape" ||
        seat.decline === "entry-inference-partial-apply" ||
        seat.decline === "entry-inference-no-site" ||
        seat.decline === "entry-inference-unsettled") {
      continue;
    }
    const callSites = wiring.callSites.get(name) ?? 0;
    const applySites = wiring.applySites.get(name) ?? 0;
    if (seat.mouths > 0 && callSites + applySites === 0) {
      continue;
    }
    // Shape join at the entry (struct-key-param):
    // candidate key claims at one mouth whose key
    // sets or pair orders differ join unordered, a
    // key only one exact side carries widening to
    // Maybe -- named here at the settled entry, as
    // the snapshot join names it in the body
    // (name-tag-exhaustiveness where a tag name
    // differs).
    {
      const rows = [
        ...(wiring.callCandidates.get(name) ?? []),
        ...(wiring.applyCandidates.get(name) ?? []),
      ];
      for (let j = 0; j < seat.mouths; j++) {
        const claims = rows
          .map((row) => row[j] as SeatX)
          .filter((got) => parseStructClaim(got));
        const shapes = new Set(claims.map((got) => {
          const c = parseStructClaim(got) as StructClaim;
          return [...c.fields.keys()].join(";");
        }));
        if (claims.length < 2 || shapes.size < 2) continue;
        const allNames = new Set(claims.flatMap((got) =>
          [...(parseStructClaim(got) as StructClaim)
            .fields.keys()]));
        const tagDiff = [...allNames].some((n) =>
          nameCtx.defNames.has(n) &&
          claims.some((got) =>
            !(parseStructClaim(got) as StructClaim)
              .fields.has(n)));
        open.push(
          `def ${name} ${tagDiff
            ? "name-tag-exhaustiveness"
            : "struct-key-param-shape-join"}, key claims ` +
          `[${claims.join("] and [")}] join at mouth ` +
          `${j} to ${seat.entry[j]}; the pair order is ` +
          `not one order, so the projection search ` +
          `stands and a key only one exact side ` +
          `carries widens to its Maybe seat`);
      }
    }
    {
      // The traversing entry claim (list-string-
      // entry): candidate rows at one mouth stating
      // both char-sequence kinds join as CharSeq in
      // the settled entry, the Char element seat and
      // length bound crossing the mouth instead of
      // the entry widening to Cell.
      const rows = [
        ...(wiring.callCandidates.get(name) ?? []),
        ...(wiring.applyCandidates.get(name) ?? []),
      ];
      for (let j = 0; j < seat.mouths; j++) {
        const kinds = new Set(rows
          .map((row) => charSeqOf(row[j] as SeatX)?.kind)
          .filter((k) => k !== undefined));
        if (parseCharSeq(seat.entry[j] as SeatX) &&
            kinds.size >= 2) {
          wiring.listStringEntry.push(
            `${name}: JOIN mouth${j} ` +
            `[${[...kinds].join(" beside ")}] -> ` +
            `${seat.entry[j]}`);
        }
      }
    }
    const pin = pins.get(name);
    if (pin) {
      // A name claim candidate beside a plain Struct
      // pin drops at the join (the pin assert does not
      // state the tag fields, and the plain side may
      // carry the tag at any seat): named, not silent.
      // The pin vocabulary reads a claim seat where a
      // pin library states one; observed pins state
      // plain Struct today (name-seat-claim-pin).
      const plainStruct = (seat: SeatX | undefined): boolean =>
        seat === "Struct" || seat === "MaybeStruct";
      const claimDropped =
        (wiring.callCandidates.get(name) ?? []).some((row) =>
          row.some((got, j) => parseStructClaim(got) &&
            plainStruct(pin.in[j]))) ||
        (wiring.applyCandidates.get(name) ?? []).some((row) =>
          row.some((got, j) => parseStructClaim(got) &&
            plainStruct(pin.in[j]))) ||
        (wiring.retSeats.get(name) ?? []).some((got) =>
          parseStructClaim(got) &&
          plainStruct(pin.out[pin.out.length - 1]));
      if (claimDropped) {
        open.push(
          `def ${name} name-seat-claim-pin, a name claim ` +
          `candidate joins the plain Struct pin seat and ` +
          `the claim drops; the pin assert does not ` +
          `state the key fields`);
      }
    }
    const widenedPast = (
      base: SeatX[] | undefined, effective: SeatX[],
    ): boolean => base !== undefined && effective.some(
      // An unobserved (Bottom) pin position claims
      // nothing: the candidate join filling it is
      // inference standing, not a widening past a
      // pin assert (unobserved-pin-seat).
      (s, j) => base[j] !== "Bottom" && s !== base[j] &&
        widenSeat(base[j] as SeatX, s) === s);
    const entryWidened = widenedPast(pin?.in, seat.entry);
    const outWidened = widenedPast(pin?.out, seat.out);
    if (pin && !entryWidened && !outWidened) continue;
    inferredEntry.push(
      `${name}: [${seat.entry.join(", ")}] -> ` +
      `[${seat.out.join(", ")}] ` +
      `(call ${callSites}, apply ${applySites})` +
      (entryWidened ? " pin-entry-widened" : "") +
      (outWidened ? " pin-out-widened" : ""));
    if (pin && entryWidened) {
      // The widening itself stands in the open ledger,
      // not only in the firing record: the pin assert
      // keeps its authority over the tests, the
      // execution entry rides the wider join, and the
      // place the pin proof did not cover stays named.
      open.push(
        `def ${name} pin-entry-widened, effective entry ` +
        `seats [${seat.entry.join(", ")}] widen past pin ` +
        `[${pin.in.join(", ")}]; pin assert stands, ` +
        `execution entry rides the join`);
      const stream = streams.get(name) as Word[];
      const typedAt = (entry: SeatX[]): number =>
        annotate(stream, entry, pins, [], name, fns,
          freshWiring(), ctx, name, nameCtx)
          .filter((a) => a.mode === "typed").length;
      const outSeat = seat.out[seat.out.length - 1] as SeatX;
      const outDropped = outWidened &&
        (outSeat === "Cell" ||
         (isMaybe(outSeat) && outSeat !== "MaybeInt"));
      if (seat.decline !== "entry-inference-cell-join" &&
          !guardClones.has(name) &&
          (typedAt(pin.in) > typedAt(seat.entry) ||
            outDropped)) {
        // The guard lands only where every widened
        // mouth is exactly Maybe<pin seat> at a
        // tag-unique pin kind; a cons/product/Cell
        // widening states a shape the mouth tag alone
        // cannot establish (deep-seat).
        const checks: { mouth: number; tags: number[] }[] =
          [];
        let deep = false;
        seat.entry.forEach((eff, mouth) => {
          if (eff === pin.in[mouth] ||
              pin.in[mouth] === "Bottom") return;
          const tags = guardTagsOf(pin.in[mouth] as SeatX);
          if (tags && eff === maybeSeat(pin.in[mouth] as SeatX)) {
            checks.push({ mouth, tags });
          } else {
            deep = true;
          }
        });
        const reason = deep || checks.length === 0
          ? "entry-guard-clone-deep-seat"
          : tryGuardClone(name, checks, "");
        if (reason !== undefined) {
          open.push(
            `def ${name} entry-guard-clone, entry join ` +
            `widened past pin and a typed seat dropped; ` +
            `mouth guard plus absent-side clone not ` +
            `landed (${reason}), widened entry stands`);
        }
      }
    }
  }
  return {
    main, defs, open, typedFoldop: wiring.typedFoldop,
    maybeIntArith: wiring.maybeIntArith,
    typedDivmodNegXorval: wiring.typedDivmodNegXorval,
    distributiveFactor: wiring.distributiveFactor,
    overflowWidthSeat: wiring.overflowWidthSeat,
    gpgpuKernelSeat: wiring.gpgpuKernelSeat,
    timerSeat: wiring.timerSeat,
    inferredEntry, entryGuardClone, guardClones,
    lengthSeat: wiring.lengthSeat,
    nameSeatClaim: wiring.nameSeatClaim,
    structKeyParam: wiring.structKeyParam,
    listStringEntry: wiring.listStringEntry,
    seatClaimTransport: wiring.seatClaimTransport,
    productClaim: wiring.productClaim,
    consClaim: wiring.consClaim,
    escapeClaim: wiring.escapeClaim,
    presentNarrowing: wiring.presentNarrowing,
    cellKindNarrowing: wiring.cellKindNarrowing,
    cellJoinGuard,
    spreadApplyClaim: wiring.spreadApplyClaim,
    captureClaim: wiring.captureClaim,
    pinLengthSeat: [...prog.defs.keys()].flatMap((name) => {
      const pin = pins.get(name);
      return pin && [...pin.in, ...pin.out].some(
        (seat) => seat.includes("@>=") ||
          seat.includes("@="))
        ? [`${name}: [${pin.in.join(", ")}] -> ` +
           `[${pin.out.join(", ")}]`]
        : [];
    }),
  };
}
function counts(all: Annotated[][]): { typedWords: number; cellWords: number } {
  let typedWords = 0; let cellWords = 0;
  for (const stream of all) {
    for (const a of stream) {
      if (a.mode === "typed") typedWords++;
      else if (a.mode === "cell") cellWords++;
    }
  }
  return { typedWords, cellWords };
}

/** snir-self-tail-jmp (2026-12-27): a definition whose
 *  stream ends CALL <self>, SLIDE k, RET -- the exact-call
 *  word in tail position, nothing standing between the
 *  answer and the frame drop -- lowers on the direct
 *  targets to argument moves plus a jump back to the body
 *  head, instead of a machine call. No new SNIR word: the
 *  word stream is untouched (58-word table and the Lambek
 *  WordSet reading stand), only the CALL lowering at this
 *  one site changes. Seat effect is invariant: at the
 *  CALL the stack is [mouths..., args...] with the args
 *  on top in mouth order; copying each arg cell over its
 *  mouth cell and dropping the arg copies restores the
 *  exact entry shape [new mouths...], so the body head
 *  reads the same seats a fresh call would, the caller's
 *  return address and the depth count stand unchanged,
 *  and the eventual RET answers the original caller. The
 *  copy destinations lie deeper than every source (mouth
 *  cells sit below the whole arg row), so an argument
 *  that reads a mouth it overwrites -- the swap shape
 *  sw (b - 1) a -- is already evaluated into the arg row
 *  before any mouth moves; sequential copies cannot
 *  clobber a source. A !_ arg cell rides as a cell, as
 *  CALL itself carries it: present-ness was decided
 *  upstream, where the emitter chose CALL over APPLY.
 *
 *  Fires only when the frame is exactly the mouths:
 *  captures 0, plain kind, arity >= 1, and the SLIDE
 *  operand k equals the arity. Declined shapes keep
 *  CALL+RET (or their own dispatch) and stay named open,
 *  never a silent other meaning:
 *  - self-tail-mutual: CALL to another definition in
 *    tail position (the frame shapes may differ).
 *  - self-tail-apply: the unpinned tail, CLOSURE/APPLY
 *    or ROWSTEP/ROWFINISH -- a !_ argument binds nothing
 *    there and the mouth stays open, which a jump into
 *    the body would not carry.
 *  - self-tail-dispatch: CHECKFN/FORCE/MAPAPPLY tails,
 *    whose callee is a runtime cell.
 *  - self-tail-frame: pattern/seats projections or
 *    captures in the frame (SLIDE k past the arity);
 *    the entry shape is more than the mouths.
 *  - self-tail-branch: a branch-row tail, where the
 *    condition's PRESENT / JZ and the arm's JMP-to-end
 *    stand between CALL and RET (a taken arm answers
 *    as it stands, !_ included —
 *    branch-void-no-fallthrough — so no presence test
 *    on the arm's answer remains in the stream).
 *  - self-tail-llvm: the LLVM comparison route and
 *    runForth keep CALL+RET; only the direct x64 and
 *    AArch64 lowerings jump. */
function selfTailJmpArity(
  prog: ForthProgram,
  name: string,
  stream: Annotated[],
  i: number,
): number | undefined {
  if (i !== stream.length - 3) return undefined;
  const slide = stream[i + 1]?.word;
  const ret = stream[i + 2]?.word;
  if (slide?.[0] !== "SLIDE" || ret?.[0] !== "RET") return undefined;
  const info = prog.fns?.get(name);
  if (!info || info.captures !== 0 ||
      (info.kind !== undefined && info.kind !== "plain") ||
      info.arity < 1 || slide[1] !== info.arity) {
    return undefined;
  }
  return info.arity;
}

// ----------------------------------------------------------------
// x86-64 direct emission (GNU as syntax, ld, no libc).
// %rbx = value-stack pointer (grows down, 16B cells).
// Top cell at (%rbx), second at 16(%rbx).
export function emitX64(
  prog: ForthProgram,
  pins: Map<string, Pin>,
): EmitResult {
  const { main, defs, open, typedFoldop, maybeIntArith,
    typedDivmodNegXorval, distributiveFactor,
    overflowWidthSeat, gpgpuKernelSeat, timerSeat,
    inferredEntry, entryGuardClone, guardClones,
    lengthSeat, pinLengthSeat,
    nameSeatClaim, structKeyParam, listStringEntry,
    seatClaimTransport,
    productClaim,
    consClaim, escapeClaim, presentNarrowing,
    cellKindNarrowing, cellJoinGuard,
    spreadApplyClaim, captureClaim } =
    annotateProgram(prog, pins, true);
  // Function table: code id = definition order. A closure
  // cell carries its code id; APPLY dispatches through here.
  const codeIds = new Map<string, number>();
  for (const name of defs.keys()) codeIds.set(name, codeIds.size);
  const KIND_CODE: Record<string, number> = {
    plain: 0, pattern: 1, seats: 2, compose: 3, pf: 4,
    fold: 5, map: 6, range: 7, identity: 8,
  };
  let uid = 0;
  const lines: string[] = [
    "# SNIR -> x86-64 direct (no LLVM). Cell = payload+tag, %rbx = vsp.",
    "# %rbp = call depth (helpers preserve it). Deep recursion",
    "# used to segfault on the kernel's 8MiB stack at depth",
    "# ~32000-49000 depending on frame shape, with no named",
    "# exit; _start now mmaps a 512MiB stack (NORESERVE, so",
    "# untouched pages cost nothing) and every definition",
    "# entry counts depth against 100000, past which the",
    "# resource-exhaustion exit 99 stands instead of a crash.",
    "\t.text",
    "\t.globl _start",
    "_start:",
    "\txorl %edi, %edi",
    "\tmovl $536870912, %esi",
    "\tmovl $3, %edx",
    "\tmovl $16418, %r10d",
    "\tmovl $-1, %r8d",
    "\txorl %r9d, %r9d",
    "\tmovl $9, %eax",
    "\tsyscall",
    "\ttestq %rax, %rax",
    "\tjs depth_overflow",
    "\tleaq 536870896(%rax), %rsp",
    "\txorl %ebp, %ebp",
    "\tleaq vstack_top(%rip), %rbx",
  ];
  // Definition entry and backward jumps check the value
  // stack against its guard line (1MiB above the floor of
  // the 32MiB vstack): pushes between checks are single
  // cells, so a body would need over 65536 net pushes with
  // no call and no backward jump to cross the floor, and
  // crossing the guard exits 99 by name instead of writing
  // into the arena below, as the old 1MiB vstack silently
  // did. %rax is scratch between words.
  const vstackCheck = [
    "\tleaq vstack_guard(%rip), %rax",
    "\tcmpq %rax, %rbx",
    "\tjb depth_overflow",
  ];
  const selfTailJmp: string[] = [];
  const typedRegisterNotag: string[] = [];
  const floatSeat: string[] = [];
  const loopVesselReturn: string[] = [];
  const namedComposeDirect: string[] = [];
  const emitStream = (
    stream: Annotated[], prefix: string, isDef: boolean,
    selfName?: string,
  ): void => {
    const streamName = selfName ?? "main";
    stream.forEach(({ word, mode, kind, maybe, voidSeats, operandSeats, directStages, fieldSlot }, i) => {
      const [op, arg] = word;
      lines.push(`${prefix}_${i}:`);
      const u = uid++;
      const pushLit = (value: string, tag: number): void => {
        const n = Number(value);
        if (Number.isInteger(n) && (n < -2147483648 || n > 2147483647)) {
          // A word past i32 rides movabsq imm64; the ELF
          // assembler refuses a bare movq imm64 by name.
          lines.push("\tsubq $16, %rbx",
            `\tmovabsq $${value}, %rax`, "\tmovq %rax, (%rbx)",
            `\tmovq $${tag}, 8(%rbx)`);
          return;
        }
        lines.push("\tsubq $16, %rbx", `\tmovq $${value}, (%rbx)`,
          `\tmovq $${tag}, 8(%rbx)`);
      };
      // The literal spelling is the exact integer the
      // f64 arg stands for (lit-decimal-spelling-past-
      // safe-integer): String(2^62) spells the rounded
      // decimal 4611686018427388000, a different payload
      // than the AArch64 route's BigInt(arg) bits -- a
      // target divergence with open=[] until named and
      // closed here, in the width exploration slice
      // that measured it.
      if (op === "LIT") {
        pushLit(BigInt(arg as number).toString(), 1);
      } else if (op === "PLACE") {
        pushLit(BigInt(arg as number).toString(), 10);
      } else if (op === "CLIT") {
        pushLit(BigInt(arg as number).toString(), 5);
      }
      else if (op === "FLIT") {
        // f64 bits as an i64 immediate (movabsq).
        const buf = new DataView(new ArrayBuffer(8));
        buf.setFloat64(0, arg as number, true);
        lines.push("\tsubq $16, %rbx",
          `\tmovabsq $${buf.getBigInt64(0, true).toString()}, %rax`,
          "\tmovq %rax, (%rbx)", "\tmovq $3, 8(%rbx)");
      } else if (op === "VOID") pushLit("0", 0);
      else if (op === "NIL") {
        lines.push("\tmovl $0, %edi", "\tmovl $2, %esi", "\tcall list_new");
      } else if (op === "LIST" || op === "STRMAKE") {
        lines.push(`\tmovl $${arg as number}, %edi`,
          `\tmovl $${op === "LIST" ? 2 : 4}, %esi`, "\tcall list_new");
      } else if (op === "STRUCT") {
        lines.push(`\tmovl $${arg as number}, %edi`, "\tcall struct_new");
      } else if (op === "DUP") {
        lines.push("\tmovq (%rbx), %rax", "\tmovq 8(%rbx), %rcx",
          "\tsubq $16, %rbx", "\tmovq %rax, (%rbx)", "\tmovq %rcx, 8(%rbx)");
      } else if (op === "SWAP") {
        lines.push("\tmovq (%rbx), %rax", "\tmovq 8(%rbx), %rcx",
          "\tmovq 16(%rbx), %rdx", "\tmovq 24(%rbx), %rsi",
          "\tmovq %rdx, (%rbx)", "\tmovq %rsi, 8(%rbx)",
          "\tmovq %rax, 16(%rbx)", "\tmovq %rcx, 24(%rbx)");
      } else if (op === "DROP") {
        lines.push("\taddq $16, %rbx");
      } else if (op === "HEAD") {
        lines.push("\tcall head_cell");
      } else if (op === "TAIL") {
        lines.push("\tcall tail_cell");
      } else if (op === "EMPTY") {
        lines.push("\tcall empty_cell");
      } else if (op === "BOUNDARY") {
        lines.push("\tcall boundary_cell");
      } else if (["ADD", "SUB", "MUL", "DIV", "MOD", "LT", "LE", "EQ", "DEQ"].includes(op)) {
        if (mode === "typed" && voidSeats) {
          // Known !_ side (present-narrowing absent
          // side): arithmetic answers the surviving
          // cell as it stands, a comparison !_ -- no
          // tag read, the seat carries it.
          if (kind === "float") {
            floatSeat.push(`${streamName}: ${op}`);
          }
          const compare = ["LT", "LE", "EQ", "DEQ"]
            .includes(op);
          if (compare || voidSeats === "ab") {
            lines.push("\taddq $16, %rbx",
              "\tmovq $0, (%rbx)", "\tmovq $0, 8(%rbx)");
          } else if (voidSeats === "a") {
            lines.push("\tmovq (%rbx), %rax",
              "\tmovq 8(%rbx), %rcx",
              "\tmovq %rax, 16(%rbx)",
              "\tmovq %rcx, 24(%rbx)",
              "\taddq $16, %rbx");
          } else {
            lines.push("\taddq $16, %rbx");
          }
        } else if (mode === "typed" && kind === "float") {
          // float-seat: SSE payload arithmetic over the
          // stated operand seats. A maybe side's tag is
          // read once -- !_ answers the survival cell
          // as it stands (arithmetic) or !_ (comparison)
          // -- both present convert an Int/Char side by
          // value and compute; a zero divisor and a
          // non-finite result are !_ (no silent
          // infinity), MOD the exact fprem remainder
          // arith_cell reads. == is kind-strict: a
          // mixed Float/Int pair answers 0 present.
          floatSeat.push(`${streamName}: ${op}`);
          const compare = ["LT", "LE", "EQ", "DEQ"]
            .includes(op);
          const [seatA, seatB] = operandSeats ??
            ["Float", "Float"];
          lines.push("\tmovq 16(%rbx), %rax",
            "\tmovq (%rbx), %rcx");
          if (maybe === "a" || maybe === "ab") {
            lines.push("\tcmpq $0, 24(%rbx)",
              `\tje .LfloatA${u}`);
          }
          if (maybe === "b" || maybe === "ab") {
            lines.push("\tcmpq $0, 8(%rbx)",
              `\tje .LfloatB${u}`);
          }
          lines.push(baseSeat(seatA) === "Float"
            ? "\tmovq %rax, %xmm0"
            : "\tcvtsi2sdq %rax, %xmm0");
          lines.push(baseSeat(seatB) === "Float"
            ? "\tmovq %rcx, %xmm1"
            : "\tcvtsi2sdq %rcx, %xmm1");
          if (compare) {
            if (op === "DEQ" &&
                baseSeat(seatA) !== baseSeat(seatB)) {
              lines.push("\txorl %eax, %eax");
            } else {
              // comisd a, b: flags as unsigned a-b; NaN
              // absent (a non-finite Float never stands
              // as a value, conversions are finite).
              lines.push("\tcomisd %xmm1, %xmm0",
                op === "LT" ? "\tsetb %al"
                  : op === "LE" ? "\tsetbe %al" : "\tsete %al",
                "\tmovzbq %al, %rax");
            }
            lines.push("\taddq $16, %rbx",
              "\tmovq %rax, (%rbx)", "\tmovq $1, 8(%rbx)");
          } else {
            if (op === "DIV" || op === "MOD") {
              lines.push("\txorpd %xmm2, %xmm2",
                "\tucomisd %xmm2, %xmm1",
                `\tje .LfloatVoid${u}`);
            }
            if (op === "ADD") lines.push("\taddsd %xmm1, %xmm0");
            else if (op === "SUB") {
              lines.push("\tsubsd %xmm1, %xmm0");
            } else if (op === "MUL") {
              lines.push("\tmulsd %xmm1, %xmm0");
            } else if (op === "DIV") {
              lines.push("\tdivsd %xmm1, %xmm0");
            } else {
              lines.push("\tmovsd %xmm1, -16(%rsp)",
                "\tmovsd %xmm0, -8(%rsp)",
                "\tfldl -16(%rsp)", "\tfldl -8(%rsp)",
                `.LfloatPrem${u}:`, "\tfprem",
                "\tfnstsw %ax", "\tsahf",
                `\tjp .LfloatPrem${u}`,
                "\tfstpl -8(%rsp)", "\tfstpl -16(%rsp)",
                "\tmovsd -8(%rsp), %xmm0");
            }
            lines.push("\tmovq %xmm0, %rax",
              "\tmovq %rax, %rcx", "\tshrq $52, %rcx",
              "\tandq $2047, %rcx", "\tcmpq $2047, %rcx",
              `\tje .LfloatVoid${u}`,
              "\taddq $16, %rbx", "\tmovq %rax, (%rbx)");
            if (baseSeat(seatA) === "Float") {
              // typed-register-notag: the finite result
              // lodges in the left Float slot, tag 3
              // standing (the maybe present branch
              // proved it); only the payload store
              // stands.
              typedRegisterNotag.push(`${streamName}: ${op}`);
            } else {
              lines.push("\tmovq $3, 8(%rbx)");
            }
            lines.push(`\tjmp .Ldone${u}`,
              `.LfloatVoid${u}:`,
              "\taddq $16, %rbx",
              "\tmovq $0, (%rbx)", "\tmovq $0, 8(%rbx)");
          }
          if (maybe) lines.push(`\tjmp .Ldone${u}`);
          if (maybe === "a" || maybe === "ab") {
            lines.push(`.LfloatA${u}:`);
            if (compare) {
              lines.push("\taddq $16, %rbx",
                "\tmovq $0, (%rbx)", "\tmovq $0, 8(%rbx)");
            } else {
              lines.push("\tmovq 8(%rbx), %rdx",
                "\taddq $16, %rbx", "\tmovq %rcx, (%rbx)",
                "\tmovq %rdx, 8(%rbx)");
            }
            if (maybe === "ab") {
              lines.push(`\tjmp .Ldone${u}`);
            }
          }
          if (maybe === "b" || maybe === "ab") {
            lines.push(`.LfloatB${u}:`, "\taddq $16, %rbx");
            if (compare) {
              lines.push("\tmovq $0, (%rbx)",
                "\tmovq $0, 8(%rbx)");
            }
            // Arithmetic: the left cell stands as it is.
          }
          if (maybe || !compare) {
            lines.push(`.Ldone${u}:`);
          }
        } else if (mode === "typed" &&
                   (op === "DIV" || op === "MOD")) {
          // snir-typed-divmod-neg-xorval: the survival
          // select stands (a !_ side leaves the other
          // standing, both !_ answers the right cell),
          // then the checks the seat cannot carry --
          // divisor zero answers !_, INT_MIN/-1 answers
          // !_ for DIV and 0 for MOD, branched around
          // the idiv trap -- then truncating idiv (the
          // remainder carries the dividend's sign, as
          // arith_cell). The MaybeInt seat downstream
          // reads the result tag, never the payload:
          // the present branch's tag 1 stands in the
          // left slot (typed-register-notag), the void
          // branch writes tag 0 explicitly.
          lines.push("\tmovq 16(%rbx), %rax",
            "\tmovq (%rbx), %rcx");
          if (maybe === "a" || maybe === "ab") {
            lines.push("\tcmpq $0, 24(%rbx)",
              `\tje .LmaybeA${u}`);
          }
          if (maybe === "b" || maybe === "ab") {
            lines.push("\tcmpq $0, 8(%rbx)",
              `\tje .LmaybeB${u}`);
          }
          lines.push("\ttestq %rcx, %rcx",
            `\tje .Ldivvoid${u}`,
            "\tcmpq $-1, %rcx",
            `\tjne .Ldodiv${u}`,
            "\tmovabsq $-9223372036854775808, %rdx",
            "\tcmpq %rdx, %rax",
            `\tjne .Ldodiv${u}`);
          if (op === "MOD") {
            lines.push("\txorl %eax, %eax",
              `\tjmp .Ldivpresent${u}`);
          } else {
            lines.push(`\tjmp .Ldivvoid${u}`);
          }
          lines.push(`.Ldodiv${u}:`, "\tcqo", "\tidivq %rcx");
          if (op === "MOD") lines.push("\tmovq %rdx, %rax");
          // typed-register-notag: the present branch
          // proved the left side present, tag 1 standing
          // in the result slot (and beside a !_ right
          // side below); the void branch still writes
          // its tag.
          typedRegisterNotag.push(`${streamName}: ${op}`);
          lines.push(`.Ldivpresent${u}:`,
            "\taddq $16, %rbx", "\tmovq %rax, (%rbx)",
            `\tjmp .Ldone${u}`,
            `.Ldivvoid${u}:`,
            "\taddq $16, %rbx", "\tmovq $0, (%rbx)",
            "\tmovq $0, 8(%rbx)");
          if (maybe) lines.push(`\tjmp .Ldone${u}`);
          if (maybe === "a" || maybe === "ab") {
            lines.push(`.LmaybeA${u}:`,
              "\tmovq 8(%rbx), %rdx",
              "\taddq $16, %rbx", "\tmovq %rcx, (%rbx)",
              "\tmovq %rdx, 8(%rbx)");
            if (maybe === "ab") lines.push(`\tjmp .Ldone${u}`);
          }
          if (maybe === "b" || maybe === "ab") {
            lines.push(`.LmaybeB${u}:`,
              "\taddq $16, %rbx", "\tmovq %rax, (%rbx)");
          }
          lines.push(`.Ldone${u}:`);
        } else if (mode === "typed" && maybe) {
          // snir-maybe-int-arith: the present check
          // stands inline, one tag read per MaybeInt
          // side, then the survival select. Arithmetic
          // beside !_ answers the surviving side as it
          // stands (payload and tag written back into
          // the result slot), a comparison beside !_
          // answers !_, both present is the payload
          // operation with tag 1.
          const compare = ["LT", "LE", "EQ", "DEQ"].includes(op);
          lines.push("\tmovq 16(%rbx), %rax",
            "\tmovq (%rbx), %rcx");
          if (maybe !== "b") {
            lines.push("\tcmpq $0, 24(%rbx)",
              `\tje .LmaybeA${u}`);
          }
          if (maybe !== "a") {
            lines.push("\tcmpq $0, 8(%rbx)",
              `\tje .LmaybeB${u}`);
          }
          if (op === "ADD") lines.push("\taddq %rcx, %rax");
          else if (op === "SUB") lines.push("\tsubq %rcx, %rax");
          else if (op === "MUL") lines.push("\timulq %rcx, %rax");
          else if (op === "EQ" || op === "DEQ") {
            lines.push("\tcmpq %rcx, %rax", "\tsete %al",
              "\tmovzbq %al, %rax");
          } else if (op === "LE") {
            lines.push("\tcmpq %rcx, %rax", "\tsetle %al",
              "\tmovzbq %al, %rax");
          } else {
            lines.push("\tcmpq %rcx, %rax", "\tsetl %al",
              "\tmovzbq %al, %rax");
          }
          // typed-register-notag: both sides present
          // here, tag 1 standing in the left slot; the
          // !_ -right survival branch below likewise.
          typedRegisterNotag.push(`${streamName}: ${op}`);
          lines.push("\taddq $16, %rbx", "\tmovq %rax, (%rbx)",
            `\tjmp .Ldone${u}`);
          if (maybe !== "b") {
            lines.push(`.LmaybeA${u}:`);
            if (compare) {
              lines.push("\taddq $16, %rbx",
                "\tmovq $0, (%rbx)", "\tmovq $0, 8(%rbx)");
            } else {
              lines.push("\tmovq 8(%rbx), %rdx",
                "\taddq $16, %rbx", "\tmovq %rcx, (%rbx)",
                "\tmovq %rdx, 8(%rbx)");
            }
            if (maybe === "ab") lines.push(`\tjmp .Ldone${u}`);
          }
          if (maybe !== "a") {
            lines.push(`.LmaybeB${u}:`, "\taddq $16, %rbx");
            if (compare) {
              lines.push("\tmovq $0, (%rbx)",
                "\tmovq $0, 8(%rbx)");
            } else {
              lines.push("\tmovq %rax, (%rbx)");
            }
          }
          lines.push(`.Ldone${u}:`);
        } else if (mode === "typed") {
          // Pin-closed Int seat: payload arithmetic only.
          // typed-register-notag: the result lodges in
          // the left Int slot, tag 1 standing, so no
          // tag store stands.
          typedRegisterNotag.push(`${streamName}: ${op}`);
          lines.push("\tmovq 16(%rbx), %rax");
          if (op === "ADD") lines.push("\taddq (%rbx), %rax");
          else if (op === "SUB") lines.push("\tsubq (%rbx), %rax");
          else if (op === "MUL") lines.push("\timulq (%rbx), %rax");
          else if (op === "EQ" || op === "DEQ") {
            lines.push("\tcmpq (%rbx), %rax", "\tsete %al", "\tmovzbq %al, %rax");
          } else if (op === "LE") {
            lines.push("\tcmpq (%rbx), %rax", "\tsetle %al", "\tmovzbq %al, %rax");
          } else {
            lines.push("\tcmpq (%rbx), %rax", "\tsetl %al", "\tmovzbq %al, %rax");
          }
          lines.push("\taddq $16, %rbx", "\tmovq %rax, (%rbx)");
        } else {
          const code = ["ADD", "SUB", "LT", "MUL", "EQ", "DIV", "LE", "DEQ", "MOD"]
            .indexOf(op);
          lines.push(`\tmovl $${code}, %edi`, "\tcall arith_cell");
        }
      } else if (op === "NEG") {
        if (mode === "typed" && kind === "float") {
          // float-seat: sign flip in place; a
          // MaybeFloat tag read once, !_ left as !_.
          // typed-register-notag: tag 3 stands.
          floatSeat.push(`${streamName}: ${op}`);
          typedRegisterNotag.push(`${streamName}: ${op}`);
          if (maybe) {
            lines.push("\tcmpq $0, 8(%rbx)",
              `\tje .Lnegvoid${u}`);
          }
          lines.push(
            "\tmovabsq $-9223372036854775808, %rax",
            "\txorq %rax, (%rbx)");
          if (maybe) {
            lines.push(`\tjmp .Ldone${u}`,
              `.Lnegvoid${u}:`,
              "\tmovq $0, (%rbx)", "\tmovq $0, 8(%rbx)",
              `.Ldone${u}:`);
          }
        } else if (mode === "typed") {
          // snir-typed-divmod-neg-xorval: wrapping neg
          // in place; a MaybeInt side's tag is read once
          // and !_ answers !_ (payload zeroed, as
          // neg_cell). typed-register-notag: a present
          // side's tag 1 stands in place, no tag store.
          if (voidSeats) {
            lines.push("\tmovq $0, (%rbx)",
              "\tmovq $0, 8(%rbx)");
          } else if (maybe) {
            typedRegisterNotag.push(`${streamName}: ${op}`);
            lines.push("\tcmpq $0, 8(%rbx)",
              `\tje .Lnegvoid${u}`,
              "\tnegq (%rbx)",
              `\tjmp .Ldone${u}`,
              `.Lnegvoid${u}:`,
              "\tmovq $0, (%rbx)", "\tmovq $0, 8(%rbx)",
              `.Ldone${u}:`);
          } else {
            typedRegisterNotag.push(`${streamName}: ${op}`);
            lines.push("\tnegq (%rbx)");
          }
        } else {
          lines.push("\tcall neg_cell");
        }
      } else if (op === "PICK") {
        const off = (arg as number) * 16;
        lines.push(`\tmovq ${off}(%rbx), %rax`, `\tmovq ${off + 8}(%rbx), %rcx`,
          "\tsubq $16, %rbx", "\tmovq %rax, (%rbx)", "\tmovq %rcx, 8(%rbx)");
      } else if (op === "SLIDE") {
        const n = arg as number;
        lines.push("\tmovq (%rbx), %rax", "\tmovq 8(%rbx), %rcx",
          `\taddq $${n * 16}, %rbx`, "\tmovq %rax, (%rbx)", "\tmovq %rcx, 8(%rbx)");
      } else if (op === "PRESENT") {
        lines.push("\txorl %ecx, %ecx", "\tcmpq $0, 8(%rbx)",
          `\tje .Ldone${u}`, "\tmovl $1, %ecx", `.Ldone${u}:`,
          "\tmovq %rcx, (%rbx)", "\tmovq $1, 8(%rbx)");
      } else if (op === "GET") {
        lines.push("\tcall get_cell");
      } else if (op === "GETFIELD" || op === "PGET") {
        if (fieldSlot && "absent" in fieldSlot) {
          // struct-key-param absent seat: the !_ is
          // written, no search and no read.
          lines.push("\tmovq $0, (%rbx)",
            "\tmovq $0, 8(%rbx)");
        } else if (fieldSlot) {
          // struct-key-param ordered claim: the pair
          // slot reads directly, no field-id search.
          // A Maybe structure keeps its tag check.
          const off = 16 + fieldSlot.index * 16;
          if (fieldSlot.maybeStruct) {
            lines.push("\tcmpq $6, 8(%rbx)",
              `\tjne .Lfieldvoid${u}`);
          }
          lines.push("\tmovq (%rbx), %rax",
            `\tmovq ${off}(%rax), %rax`,
            "\tmovq 32(%rax), %rcx",
            "\tmovq 40(%rax), %rdx",
            "\tmovq %rcx, (%rbx)",
            "\tmovq %rdx, 8(%rbx)");
          if (fieldSlot.maybeStruct) {
            lines.push(`\tjmp .Ldone${u}`,
              `.Lfieldvoid${u}:`,
              "\tmovq $0, (%rbx)", "\tmovq $0, 8(%rbx)",
              `.Ldone${u}:`);
          }
        } else {
          lines.push(`\tmovl $${arg as number}, %edi`,
            `\tcall ${op === "GETFIELD" ? "getfield_cell" : "pget_cell"}`);
        }
      } else if (op === "REST") {
        lines.push(`\tmovl $${arg as number}, %edi`, "\tcall rest_cell");
      } else if (op === "RANGE") {
        lines.push(`\tmovl $${arg as number}, %edi`, "\tcall range_new");
      } else if (op === "SLICE" || op === "GETONE" ||
                 op === "SPREAD" || op === "MAT") {
        const modeCode = op === "SLICE" ? 0 : op === "GETONE" ? 1 :
          op === "SPREAD" ? 2 : 3;
        lines.push(`\tmovl $${modeCode}, %edi`, "\tcall slice_cell");
      } else if (op === "JMP") {
        if ((arg as number) <= i) lines.push(...vstackCheck);
        lines.push(`\tjmp ${prefix}_${arg as number}`);
      } else if (op === "EMIT") {
        lines.push("\tcall emit_cell");
      } else if (op === "JZ") {
        if (mode === "typed" && kind === "float") {
          // float-seat: never an Int zero; drop only.
          floatSeat.push(`${streamName}: ${op}`);
          lines.push("\taddq $16, %rbx");
        } else if (mode === "typed" && !maybe) {
          lines.push("\tmovq (%rbx), %rax", "\taddq $16, %rbx",
            "\ttestq %rax, %rax", `\tje ${prefix}_${arg as number}`);
        } else {
          // Cell seat, and the MaybeInt seat of
          // snir-maybe-int-arith alike: jump only on an
          // Int zero; !_ and every other tag fall through.
          lines.push("\tmovq (%rbx), %rax", "\tmovq 8(%rbx), %rcx",
            "\taddq $16, %rbx", "\tcmpq $1, %rcx", `\tjne .Ldone${u}`,
            "\ttestq %rax, %rax", `\tje ${prefix}_${arg as number}`,
            `.Ldone${u}:`);
        }
      } else if (op === "CLOSURE") {
        const text = arg as string;
        const cut = text.lastIndexOf(":");
        const name = text.slice(0, cut);
        const n = Number(text.slice(cut + 1));
        lines.push(`\tmovl $${codeIdOf(codeIds, name, op)}, %edi`,
          `\tmovl $${n}, %esi`, "\tcall closure_new");
      } else if (op === "APPLY") {
        if (directStages !== undefined &&
            directStages.every((n) => defs.has(n))) {
          // named-compose-direct: drop the compose
          // closure cell under the argument (the
          // snapshot is read, never written), then
          // call each named stage label in order --
          // no apply_cell, no fn_table dispatch.
          namedComposeDirect.push(
            `${streamName}: APPLY ${directStages.join(" ")}`);
          lines.push("\tmovq (%rbx), %rax",
            "\tmovq 8(%rbx), %rcx", "\taddq $16, %rbx",
            "\tmovq %rax, (%rbx)", "\tmovq %rcx, 8(%rbx)");
          for (const n of directStages) {
            lines.push(`\tcall ${defLabel(n)}`);
          }
        } else {
          lines.push(`\tmovl $${arg as number}, %edi`,
            "\tcall apply_cell");
        }
      } else if (op === "MAPAPPLY") {
        loopVesselReturn.push(`${streamName}: ${op}`);
        lines.push("\tcall mapapply_cell");
      } else if (op === "ADDR") {
        lines.push("\tcall addr_cell");
      } else if (op === "FORCE") {
        lines.push("\tcall force_cell");
      } else if (op === "SITE") {
        lines.push("\tcall site_cell");
      } else if (op === "ISFN") {
        lines.push("\tcall isfn_cell");
      } else if (op === "CHECKFN") {
        const [idName, voidName] = (arg as string).split(":");
        lines.push(
          `\tmovl $${codeIdOf(codeIds, idName as string, op)}, %edi`,
          `\tmovl $${codeIdOf(codeIds, voidName as string, op)}, %esi`,
          "\tcall checkfn_cell");
      } else if (op === "FOLDOP") {
        if (mode === "typed" && kind === "float") {
          floatSeat.push(`${streamName}: ${op}`);
        }
        lines.push(`\tmovl $${arg as number}, %edi`,
          mode === "typed" && kind === "float"
            ? "\tcall foldop_float_cell"
            : mode === "typed" ? "\tcall foldop_int_cell"
            : "\tcall foldop_cell");
      } else if (op === "PFCMP") {
        lines.push(`\tmovl $${arg as number}, %edi`, "\tcall pfcmp_cell");
      } else if (op === "ROWSTEP") {
        loopVesselReturn.push(`${streamName}: ${op}`);
        lines.push(`\tmovl $${arg as number}, %edi`, "\tcall rowstep_cell");
      } else if (op === "ROWFINISH") {
        lines.push(`\tmovl $${arg as number}, %edi`,
          "\tcall rowfinish_cell");
      } else if (op === "PRODUCT") {
        loopVesselReturn.push(`${streamName}: ${op}`);
        lines.push(`\tmovl $${arg as number}, %edi`, "\tcall product_cell");
      } else if (op === "XORVAL") {
        if (mode === "typed" && kind === "float") {
          floatSeat.push(`${streamName}: ${op}`);
        }
        if (mode !== "typed") {
          lines.push("\tcall xorval_cell");
        } else if (voidSeats === "ab" || !maybe && !voidSeats) {
          // Both Void, or Int beside Int: !_ by seat,
          // no tag read stands.
          lines.push("\taddq $16, %rbx",
            "\tmovq $0, (%rbx)", "\tmovq $0, 8(%rbx)");
        } else if (voidSeats === "a") {
          // Left Void: the right cell stands as it is.
          lines.push("\tmovq (%rbx), %rax",
            "\tmovq 8(%rbx), %rcx", "\taddq $16, %rbx",
            "\tmovq %rax, (%rbx)", "\tmovq %rcx, 8(%rbx)");
        } else if (voidSeats === "b") {
          // Right Void: the left cell stands as it is.
          lines.push("\tmovq 16(%rbx), %rax",
            "\tmovq 24(%rbx), %rcx", "\taddq $16, %rbx",
            "\tmovq %rax, (%rbx)", "\tmovq %rcx, 8(%rbx)");
        } else {
          // A MaybeInt side leaves the answer open: the
          // tag comparison stands, exactly one present
          // side stands, both present or both !_ is !_.
          lines.push("\tcmpq $0, 24(%rbx)",
            `\tje .Lxorr${u}`,
            "\tcmpq $0, 8(%rbx)",
            `\tje .Lxorl${u}`,
            "\taddq $16, %rbx",
            "\tmovq $0, (%rbx)", "\tmovq $0, 8(%rbx)",
            `\tjmp .Ldone${u}`,
            `.Lxorr${u}:`,
            "\tcmpq $0, 8(%rbx)",
            `\tje .Lxorvoid${u}`,
            "\tmovq (%rbx), %rax",
            "\tmovq 8(%rbx), %rcx",
            `\tjmp .Lxorstore${u}`,
            `.Lxorl${u}:`,
            "\tmovq 16(%rbx), %rax",
            "\tmovq 24(%rbx), %rcx",
            `\tjmp .Lxorstore${u}`,
            `.Lxorvoid${u}:`,
            "\txorl %eax, %eax", "\txorl %ecx, %ecx",
            `.Lxorstore${u}:`,
            "\taddq $16, %rbx",
            "\tmovq %rax, (%rbx)", "\tmovq %rcx, 8(%rbx)",
            `.Ldone${u}:`);
        }
      } else if (op === "CALL") {
        const tailArity = isDef && selfName !== undefined &&
          arg === selfName
          ? selfTailJmpArity(prog, selfName, stream, i)
          : undefined;
        if (tailArity !== undefined) {
          // snir-self-tail-jmp: copy the arg row over the
          // mouth row (destinations deeper than every
          // source), drop the arg copies, jump to the
          // body head. Depth and return address stand;
          // the SLIDE/RET after this site is unreachable
          // from here and stays for the other entries.
          selfTailJmp.push(selfName as string);
          lines.push(`\t# snir-self-tail-jmp ${selfName}`);
          for (let j = 0; j < tailArity; j++) {
            const src = (tailArity - 1 - j) * 16;
            const dst = (2 * tailArity - 1 - j) * 16;
            lines.push(
              `\tmovq ${src}(%rbx), %rax`,
              `\tmovq ${src + 8}(%rbx), %rcx`,
              `\tmovq %rax, ${dst}(%rbx)`,
              `\tmovq %rcx, ${dst + 8}(%rbx)`);
          }
          lines.push(`\taddq $${tailArity * 16}, %rbx`,
            ...vstackCheck, `\tjmp ${prefix}_0`);
        } else {
          lines.push(`\tcall ${defLabel(arg as string)}`);
        }
      } else if (op === "RET") {
        if (isDef) lines.push("\tdecq %rbp");
        lines.push("\tret");
      } else if (op === "HALT") {
        lines.push("\txorl %edi, %edi", "\tcmpq $1, 8(%rbx)",
          `\tjne .Ldone${u}`, "\tmovq (%rbx), %rdi", `.Ldone${u}:`,
          "\tmovl $60, %eax", "\tsyscall");
      } else {
        lines.push(`\t# unknown word ${op}: named refusal at runtime`,
          "\tmovl $97, %edi", "\tmovl $60, %eax", "\tsyscall");
      }
    });
  };
  emitStream(main, "main", false);
  for (const [name, stream] of defs) {
    lines.push(`${defLabel(name)}:`,
      "\tincq %rbp",
      "\tcmpq $100000, %rbp",
      "\tja depth_overflow",
      ...vstackCheck);
    const guard = guardClones.get(name);
    if (!guard) {
      emitStream(stream, defLabel(name), true, name);
      continue;
    }
    // entry-guard-clone: read each checked mouth tag
    // (mouth j at depth arity-1-j); every tag the pin
    // kind enters the present side, any other tag the
    // clone. The clone keeps the definition's own
    // label prefix, the present side its own.
    lines.push(`\t# entry-guard-clone ${name}`);
    guard.checks.forEach((check, ci) => {
      const off = (guard.arity - 1 - check.mouth) * 16 + 8;
      const next = ci + 1 < guard.checks.length
        ? `${defLabel(name)}_guard_${ci + 1}`
        : `${defLabel(name)}_present_0`;
      for (const tag of check.tags) {
        lines.push(`\tcmpq $${tag}, ${off}(%rbx)`,
          `\tje ${next}`);
      }
      lines.push(`\tjmp ${defLabel(name)}_clone`);
      if (ci + 1 < guard.checks.length) {
        lines.push(`${defLabel(name)}_guard_${ci + 1}:`);
      }
    });
    emitStream(guard.present, `${defLabel(name)}_present`,
      true, name);
    lines.push(`\tjmp ${defLabel(name)}_guard_end`,
      `${defLabel(name)}_clone:`);
    emitStream(stream, defLabel(name), true, name);
    lines.push(`${defLabel(name)}_guard_end:`);
  }
  // fn_table entry: code ptr, arity, captures, kind, seatMask.
  lines.push("\t.data", "fn_table:");
  for (const name of defs.keys()) {
    const info = prog.fns?.get(name);
    lines.push(`\t.quad ${defLabel(name)}`,
      `\t.quad ${info?.arity ?? 0}`,
      `\t.quad ${info?.captures ?? 0}`,
      `\t.quad ${KIND_CODE[info?.kind ?? "plain"] ?? 0}`,
      `\t.quad ${info?.seatMask ?? 0}`);
  }
  lines.push("fn_table_end:", "\t.text");
  lines.push(X64_RUNTIME);
  const c = counts([main, ...defs.values(),
    ...[...guardClones.values()].map((g) => g.present)]);
  return {
    text: lines.join("\n") + "\n", open, ...c,
    selfTailJmp, typedFoldop, maybeIntArith,
    typedDivmodNegXorval, distributiveFactor,
    overflowWidthSeat, gpgpuKernelSeat, timerSeat, inferredEntry,
    entryGuardClone, lengthSeat, pinLengthSeat, nameSeatClaim,
    seatClaimTransport, productClaim, consClaim, escapeClaim,
    presentNarrowing, cellKindNarrowing,
    cellJoinGuard, spreadApplyClaim, captureClaim,
    typedRegisterNotag, floatSeat, loopVesselReturn,
    namedComposeDirect, structKeyParam, listStringEntry,
  };
}

const X64_RUNTIME = `
# ---- runtime helpers (emitted once) ----
# Tags: 0 void, 1 Int, 2 list, 3 Float (f64 bits), 4 Str
# (list of char cells), 5 Char (code point), 6 Struct (cells
# are pair objects [2, id cell, value cell]), 7 Range (raw
# qwords [6, start, op, param, end, hasEnd, elem]),
# 8 = Fn, 9 = Addr (object [len, code cell, bound cells...]),
# 10 = Place, 11 = View (object [len, base object, offset,
# base tag 2/4]): a rest/slice of a sequence that shares the
# base elements instead of copying the remainder. The seat
# shape is the base sequence's; only the value's lodging
# changes. Walking [x ~xs] advances the offset by one, so a
# walk allocates O(1) per step, not O(remaining).
# %rbx = value-stack pointer throughout. Helpers clobber
# caller-saved registers and preserve %r12-%r15/%rbp.
# alloc: %rdi = bytes -> %rax = ptr. Bump arena, overflow exits 99.
alloc:
	movq heap_ptr(%rip), %rax
	movq %rdi, %rcx
	addq $15, %rcx
	andq $-16, %rcx
	addq %rax, %rcx
	leaq arena_end(%rip), %rdx
	cmpq %rdx, %rcx
	ja .Loom
	movq %rcx, heap_ptr(%rip)
	ret
.Loom:
	movl $99, %edi
	movl $60, %eax
	syscall
# depth_overflow: call depth past 100000, value stack past
# its guard line, or the startup stack mmap failed. The
# resource-exhaustion exit, stdout untouched.
depth_overflow:
	movl $99, %edi
	movl $60, %eax
	syscall
# view_new: %rdi = len, %rsi = base object, %rdx = offset,
# %rcx = base tag (2 list / 4 Str) -> %rax = view object.
view_new:
	pushq %r12
	pushq %r13
	pushq %r14
	pushq %r15
	movq %rdi, %r12
	movq %rsi, %r13
	movq %rdx, %r14
	movq %rcx, %r15
	movl $32, %edi
	call alloc
	movq %r12, (%rax)
	movq %r13, 8(%rax)
	movq %r14, 16(%rax)
	movq %r15, 24(%rax)
	popq %r15
	popq %r14
	popq %r13
	popq %r12
	ret
# list_new: %edi = n, %esi = tag (2 list / 4 Str).
# Pop n cells, push one vessel cell.
list_new:
	pushq %r12
	pushq %r13
	pushq %r14
	movl %edi, %r12d
	movl %esi, %r14d
	leaq 1(%r12), %rdi
	shlq $4, %rdi
	call alloc
	movq %rax, %r13
	movq %r12, (%r13)
	xorl %ecx, %ecx
.Llist_loop:
	cmpq %r12, %rcx
	jae .Llist_done
	movq %r12, %rax
	subq %rcx, %rax
	decq %rax
	shlq $4, %rax
	movq (%rbx,%rax), %rdx
	movq 8(%rbx,%rax), %rsi
	movq %rcx, %rax
	shlq $4, %rax
	movq %rdx, 16(%r13,%rax)
	movq %rsi, 24(%r13,%rax)
	incq %rcx
	jmp .Llist_loop
.Llist_done:
	movq %r12, %rax
	shlq $4, %rax
	addq %rax, %rbx
	subq $16, %rbx
	movq %r13, (%rbx)
	movq %r14, 8(%rbx)
	popq %r14
	popq %r13
	popq %r12
	ret
# struct_new: %edi = n (field-id, value) pairs on the stack,
# first pair deepest. A !_ field keeps its seat
# (struct-field-void-seat); all !_ stands as its seats.
struct_new:
	pushq %r12
	pushq %r13
	pushq %r14
	pushq %r15
	movl %edi, %r12d
	movq %r12, %r14
	testq %r14, %r14
	jz .Lstruct_void
	leaq 1(%r14), %rdi
	shlq $4, %rdi
	call alloc
	movq %rax, %r13
	movq %r14, (%r13)
	xorl %r15d, %r15d
	xorl %r14d, %r14d
.Lstruct_loop:
	cmpq %r12, %r15
	jae .Lstruct_done
	movl $48, %edi
	call alloc
	movq $2, (%rax)
	movq %r12, %rcx
	subq %r15, %rcx
	decq %rcx
	shlq $5, %rcx
	movq 16(%rbx,%rcx), %rdx
	movq 24(%rbx,%rcx), %rsi
	movq %rdx, 16(%rax)
	movq %rsi, 24(%rax)
	movq (%rbx,%rcx), %rdx
	movq 8(%rbx,%rcx), %rsi
	movq %rdx, 32(%rax)
	movq %rsi, 40(%rax)
	movq %r14, %rcx
	shlq $4, %rcx
	movq %rax, 16(%r13,%rcx)
	movq $2, 24(%r13,%rcx)
	incq %r14
.Lstruct_next:
	incq %r15
	jmp .Lstruct_loop
.Lstruct_done:
	movq %r12, %rax
	shlq $5, %rax
	addq %rax, %rbx
	subq $16, %rbx
	movq %r13, (%rbx)
	movq $6, 8(%rbx)
	jmp .Lstruct_ret
.Lstruct_void:
	movq %r12, %rax
	shlq $5, %rax
	addq %rax, %rbx
	subq $16, %rbx
	movq $0, (%rbx)
	movq $0, 8(%rbx)
.Lstruct_ret:
	popq %r15
	popq %r14
	popq %r13
	popq %r12
	ret
# head_cell: top cell in place.
head_cell:
	cmpq $11, 8(%rbx)
	je .Lhead_view
	cmpq $2, 8(%rbx)
	je .Lhead_seq
	cmpq $4, 8(%rbx)
	je .Lhead_seq
	cmpq $6, 8(%rbx)
	je .Lhead_struct
	cmpq $7, 8(%rbx)
	je .Lhead_range
	jmp .Lhead_void
.Lhead_seq:
	movq (%rbx), %rax
	cmpq $0, (%rax)
	je .Lhead_void
	movq 16(%rax), %rcx
	movq 24(%rax), %rdx
	movq %rcx, (%rbx)
	movq %rdx, 8(%rbx)
	ret
.Lhead_view:
	movq (%rbx), %rax
	cmpq $0, (%rax)
	je .Lhead_void
	movq 16(%rax), %rcx
	shlq $4, %rcx
	movq 8(%rax), %rax
	movq 16(%rax,%rcx), %rdx
	movq 24(%rax,%rcx), %rcx
	movq %rdx, (%rbx)
	movq %rcx, 8(%rbx)
	ret
.Lhead_struct:
	movq (%rbx), %rax
	cmpq $0, (%rax)
	je .Lhead_void
	movq 16(%rax), %rax
	movq 32(%rax), %rcx
	movq 40(%rax), %rdx
	movq %rcx, (%rbx)
	movq %rdx, 8(%rbx)
	ret
.Lhead_range:
	movq (%rbx), %rdi
	movq 8(%rdi), %rsi
	call range_crossed
	testq %rax, %rax
	jnz .Lhead_void
	movq (%rbx), %rax
	movq 8(%rax), %rcx
	movq %rcx, (%rbx)
	movq 48(%rax), %rcx
	testq %rcx, %rcx
	jz .Lhead_int
	movq $5, 8(%rbx)
	ret
.Lhead_int:
	movq $1, 8(%rbx)
	ret
.Lhead_void:
	movq $0, (%rbx)
	movq $0, 8(%rbx)
	ret
# tail_cell: top cell in place. A range's tail is the
# remaining terms as a sequence; [] -> [].
tail_cell:
	cmpq $7, 8(%rbx)
	je .Ltail_range
	cmpq $11, 8(%rbx)
	je .Ltail_view
	cmpq $2, 8(%rbx)
	je .Ltail_seqview
	cmpq $4, 8(%rbx)
	je .Ltail_seqview
	cmpq $6, 8(%rbx)
	je .Ltail_seq
	movq $0, (%rbx)
	movq $0, 8(%rbx)
	ret
.Ltail_range:
	subq $16, %rbx
	movq $1, (%rbx)
	movq $1, 8(%rbx)
	movl $4, %edi
	jmp slice_cell
.Ltail_view:
	movq (%rbx), %rax
	cmpq $1, (%rax)
	jbe .Ltail_empty_view
	movq (%rax), %rdi
	decq %rdi
	movq 8(%rax), %rsi
	movq 16(%rax), %rdx
	incq %rdx
	movq 24(%rax), %rcx
	call view_new
	movq %rax, (%rbx)
	movq $11, 8(%rbx)
	ret
.Ltail_empty_view:
	movq (%rbx), %rax
	movq 24(%rax), %rcx
	movl $16, %edi
	pushq %rcx
	call alloc
	popq %rcx
	movq $0, (%rax)
	movq %rax, (%rbx)
	movq %rcx, 8(%rbx)
	ret
.Ltail_seqview:
	movq (%rbx), %rax
	cmpq $1, (%rax)
	jbe .Ltail_empty_seq
	movq (%rax), %rdi
	decq %rdi
	movq %rax, %rsi
	movl $1, %edx
	movq 8(%rbx), %rcx
	call view_new
	movq %rax, (%rbx)
	movq $11, 8(%rbx)
	ret
.Ltail_empty_seq:
	movq 8(%rbx), %rcx
	movl $16, %edi
	pushq %rcx
	call alloc
	popq %rcx
	movq $0, (%rax)
	movq %rax, (%rbx)
	movq %rcx, 8(%rbx)
	ret
.Ltail_seq:
	pushq %r12
	pushq %r13
	pushq %r14
	movq (%rbx), %r12
	movq 8(%rbx), %r14
	movq (%r12), %rax
	testq %rax, %rax
	jz .Ltail_empty
	movq %rax, %rdi
	shlq $4, %rdi
	call alloc
	movq %rax, %r13
	movq (%r12), %rax
	decq %rax
	movq %rax, (%r13)
	xorl %ecx, %ecx
.Ltail_loop:
	cmpq (%r13), %rcx
	jae .Ltail_done
	movq %rcx, %rax
	shlq $4, %rax
	movq 32(%r12,%rax), %rdx
	movq 40(%r12,%rax), %rsi
	movq %rdx, 16(%r13,%rax)
	movq %rsi, 24(%r13,%rax)
	incq %rcx
	jmp .Ltail_loop
.Ltail_done:
	movq %r13, (%rbx)
	movq %r14, 8(%rbx)
	popq %r14
	popq %r13
	popq %r12
	ret
.Ltail_empty:
	movl $16, %edi
	call alloc
	movq $0, (%rax)
	movq %rax, (%rbx)
	movq %r14, 8(%rbx)
	popq %r14
	popq %r13
	popq %r12
	ret
# empty_cell: top cell in place -> Int 0/1.
empty_cell:
	xorl %ecx, %ecx
	cmpq $11, 8(%rbx)
	je .Lempty_seq
	cmpq $2, 8(%rbx)
	je .Lempty_seq
	cmpq $4, 8(%rbx)
	je .Lempty_seq
	cmpq $6, 8(%rbx)
	je .Lempty_seq
	cmpq $7, 8(%rbx)
	je .Lempty_range
	jmp .Lempty_done
.Lempty_seq:
	movq (%rbx), %rax
	cmpq $0, (%rax)
	jne .Lempty_done
	movl $1, %ecx
	jmp .Lempty_done
.Lempty_range:
	movq (%rbx), %rdi
	movq 8(%rdi), %rsi
	call range_crossed
	movq %rax, %rcx
.Lempty_done:
	movq %rcx, (%rbx)
	movq $1, 8(%rbx)
	ret
# boundary_cell: top cell in place -> ||x|| surface
# length Int alone. The internal descriptor [length
# forward backward present] is VM-internal (the seat
# annotation); only its length field materializes.
# !_ (tag 0) stays !_ -- absent, length contribution 0.
# A vessel (2/4/6/11) reads its length word, a range (7)
# counts under the materialization cap (cut -> !_), a
# scalar/place (1/3/5/10) is one present seat. A
# function/address (8/9) has no proved norm: the
# interpreter refuses it by name, so the compiled route
# refuses too (exit 99) -- answering !_ would break
# result preservation (Lambek 2026-12-25 15:30).
boundary_cell:
	pushq %r12
	cmpq $0, 8(%rbx)
	je .Lboundary_ret
	cmpq $11, 8(%rbx)
	je .Lboundary_seq
	cmpq $2, 8(%rbx)
	je .Lboundary_seq
	cmpq $4, 8(%rbx)
	je .Lboundary_seq
	cmpq $6, 8(%rbx)
	je .Lboundary_seq
	cmpq $7, 8(%rbx)
	je .Lboundary_range
	cmpq $1, 8(%rbx)
	je .Lboundary_one
	cmpq $3, 8(%rbx)
	je .Lboundary_one
	cmpq $5, 8(%rbx)
	je .Lboundary_one
	cmpq $10, 8(%rbx)
	je .Lboundary_one
	jmp depth_overflow
.Lboundary_seq:
	movq (%rbx), %rax
	movq (%rax), %r12
	jmp .Lboundary_make
.Lboundary_range:
	movq (%rbx), %rdi
	movq $100000, %rsi
	call range_count
	testq %rdx, %rdx
	jz .Lboundary_void
	movq %rax, %r12
	jmp .Lboundary_make
.Lboundary_void:
	movq $0, (%rbx)
	movq $0, 8(%rbx)
	jmp .Lboundary_ret
.Lboundary_one:
	movq $1, %r12
.Lboundary_make:
	movq %r12, (%rbx)
	movq $1, 8(%rbx)
.Lboundary_ret:
	popq %r12
	ret
# neg_cell: top cell in place.
neg_cell:
	cmpq $1, 8(%rbx)
	je .Lneg_int
	cmpq $5, 8(%rbx)
	je .Lneg_char
	cmpq $3, 8(%rbx)
	je .Lneg_float
	movq $0, (%rbx)
	movq $0, 8(%rbx)
	ret
.Lneg_int:
	negq (%rbx)
	ret
.Lneg_char:
	negq (%rbx)
	movq $1, 8(%rbx)
	ret
.Lneg_float:
	movabsq $-9223372036854775808, %rax
	xorq %rax, (%rbx)
	ret
# str_cmp: %rdi = Str/view obj A, %rsi = Str/view obj B,
# %rdx = tag A, %rcx = tag B
# -> %rax -1/0/1 by code point sequence.
str_cmp:
	pushq %r12
	pushq %r13
	pushq %r14
	pushq %r15
	subq $32, %rsp
	# A: len %r12, elems %r13; B: len %r14, elems %r15
	movq (%rdi), %r12
	leaq 16(%rdi), %r13
	movq (%rsi), %r14
	leaq 16(%rsi), %r15
	# %rdx/%rcx carry the two tags; a view (11) carries its
	# base at 8 and offset at 16.
	cmpq $11, %rdx
	jne .Lstrcmp_a_ready
	movq 8(%rdi), %r13
	movq 16(%rdi), %rax
	shlq $4, %rax
	leaq 16(%r13,%rax), %r13
.Lstrcmp_a_ready:
	cmpq $11, %rcx
	jne .Lstrcmp_b_ready
	movq 8(%rsi), %r15
	movq 16(%rsi), %rax
	shlq $4, %rax
	leaq 16(%r15,%rax), %r15
.Lstrcmp_b_ready:
	movq $0, 16(%rsp)
.Lstrcmp_loop:
	movq 16(%rsp), %rax
	cmpq %r12, %rax
	jae .Lstrcmp_len
	cmpq %r14, %rax
	jae .Lstrcmp_len
	shlq $4, %rax
	movq (%r13,%rax), %rcx
	movq (%r15,%rax), %rdx
	cmpq %rdx, %rcx
	jl .Lstrcmp_less
	jg .Lstrcmp_greater
	incq 16(%rsp)
	jmp .Lstrcmp_loop
.Lstrcmp_len:
	cmpq %r14, %r12
	jl .Lstrcmp_less
	jg .Lstrcmp_greater
	xorl %eax, %eax
	jmp .Lstrcmp_ret
.Lstrcmp_less:
	movq $-1, %rax
	jmp .Lstrcmp_ret
.Lstrcmp_greater:
	movq $1, %rax
.Lstrcmp_ret:
	addq $32, %rsp
	popq %r15
	popq %r14
	popq %r13
	popq %r12
	ret
# deep_eq: %rdi = ptr to cell A, %rsi = ptr to cell B ->
# %rax 1/0. == : the data itself, kind-strict except a
# string against a char sequence. A view reads as its base
# sequence's data (offset window), so == sees the elements,
# never the lodging.
deep_eq:
	pushq %r12
	pushq %r13
	pushq %r14
	pushq %r15
	subq $32, %rsp
	movq %rdi, 0(%rsp)
	movq %rsi, 8(%rsp)
	movq 8(%rdi), %rax
	movq 8(%rsi), %rcx
	# An absent seat against an absent seat holds
	# (struct-field-void-seat); one void side does not.
	testq %rax, %rax
	jnz .Ldeep_a_present
	testq %rcx, %rcx
	jz .Ldeep_yes
	jmp .Ldeep_no
.Ldeep_a_present:
	testq %rcx, %rcx
	jz .Ldeep_no
	# normalize view tags to their base tag
	cmpq $11, %rax
	jne .Ldeep_a_ready
	movq (%rdi), %rax
	movq 24(%rax), %rax
.Ldeep_a_ready:
	cmpq $11, %rcx
	jne .Ldeep_b_ready
	movq (%rsi), %rcx
	movq 24(%rcx), %rcx
.Ldeep_b_ready:
	cmpq %rcx, %rax
	je .Ldeep_same
	# Str against list-of-chars, either way.
	cmpq $4, %rax
	je .Ldeep_strlist
	cmpq $4, %rcx
	je .Ldeep_liststr
	jmp .Ldeep_no
.Ldeep_strlist:
	cmpq $2, %rcx
	jne .Ldeep_no
	jmp .Ldeep_seq
.Ldeep_liststr:
	cmpq $2, %rax
	jne .Ldeep_no
	jmp .Ldeep_seq
.Ldeep_same:
	cmpq $1, %rax
	je .Ldeep_payload
	cmpq $5, %rax
	je .Ldeep_payload
	cmpq $3, %rax
	je .Ldeep_float
	cmpq $7, %rax
	je .Ldeep_range
	cmpq $2, %rax
	je .Ldeep_seq
	cmpq $4, %rax
	je .Ldeep_seq
	cmpq $6, %rax
	je .Ldeep_seq
	cmpq $9, %rax
	je .Ldeep_seq
	jmp .Ldeep_no
.Ldeep_payload:
	movq 0(%rsp), %rdi
	movq 8(%rsp), %rsi
	movq (%rdi), %rax
	cmpq (%rsi), %rax
	je .Ldeep_yes
	jmp .Ldeep_no
.Ldeep_float:
	movq 0(%rsp), %rdi
	movq 8(%rsp), %rsi
	movsd (%rdi), %xmm0
	comisd (%rsi), %xmm0
	je .Ldeep_yes
	jmp .Ldeep_no
.Ldeep_range:
	movq 0(%rsp), %rdi
	movq 8(%rsp), %rsi
	movq (%rdi), %r12
	movq (%rsi), %r13
	xorl %ecx, %ecx
.Ldeep_range_loop:
	cmpq $7, %rcx
	jae .Ldeep_yes
	movq %rcx, %rax
	shlq $3, %rax
	movq (%r12,%rax), %rdx
	cmpq (%r13,%rax), %rdx
	jne .Ldeep_no
	incq %rcx
	jmp .Ldeep_range_loop
.Ldeep_seq:
	# elems pointers (window start) into 16/24(%rsp)
	movq 0(%rsp), %rdi
	movq (%rdi), %r12
	leaq 16(%r12), %rax
	cmpq $11, 8(%rdi)
	jne .Ldeep_a_elems
	movq 16(%r12), %rax
	shlq $4, %rax
	movq 8(%r12), %rcx
	leaq 16(%rcx,%rax), %rax
.Ldeep_a_elems:
	movq %rax, 16(%rsp)
	movq 8(%rsp), %rsi
	movq (%rsi), %r13
	leaq 16(%r13), %rax
	cmpq $11, 8(%rsi)
	jne .Ldeep_b_elems
	movq 16(%r13), %rax
	shlq $4, %rax
	movq 8(%r13), %rcx
	leaq 16(%rcx,%rax), %rax
.Ldeep_b_elems:
	movq %rax, 24(%rsp)
	movq (%r12), %rax
	cmpq (%r13), %rax
	jne .Ldeep_no
	movq %rax, %r14
	xorl %r15d, %r15d
.Ldeep_seq_loop:
	cmpq %r14, %r15
	jae .Ldeep_yes
	movq %r15, %rax
	shlq $4, %rax
	movq 16(%rsp), %rdi
	leaq (%rdi,%rax), %rdi
	movq 24(%rsp), %rsi
	leaq (%rsi,%rax), %rsi
	call deep_eq
	testq %rax, %rax
	jz .Ldeep_no
	incq %r15
	jmp .Ldeep_seq_loop
.Ldeep_yes:
	movl $1, %eax
	jmp .Ldeep_ret
.Ldeep_no:
	xorl %eax, %eax
.Ldeep_ret:
	addq $32, %rsp
	popq %r15
	popq %r14
	popq %r13
	popq %r12
	ret
# arith_cell: %edi = 0 add, 1 sub, 2 lt, 3 mul, 4 eq (=),
# 5 div, 6 le, 7 deq (==), 8 mod. Pop b, a; push result. Open
# seats ride as tagged Cells; the surviving-side law holds
# for arithmetic, comparisons on !_ answer !_.
arith_cell:
	pushq %r12
	pushq %r13
	movq (%rbx), %rax
	movq 8(%rbx), %rcx
	movq 16(%rbx), %rdx
	movq 24(%rbx), %rsi
	addq $16, %rbx
	movl %edi, %r12d
	movq %rax, %r13
	# result payload/tag land in %r10/%r11 at .Larith_done
	cmpq $0, %rsi
	je .Larith_avoid
	cmpq $0, %rcx
	je .Larith_bvoid
	jmp .Larith_present
.Larith_avoid:
	cmpl $2, %r12d
	je .Larith_void
	cmpl $4, %r12d
	je .Larith_void
	cmpl $6, %r12d
	je .Larith_void
	cmpl $7, %r12d
	je .Larith_void
	movq %rax, %r10
	movq %rcx, %r11
	jmp .Larith_done
.Larith_bvoid:
	cmpl $2, %r12d
	je .Larith_void
	cmpl $4, %r12d
	je .Larith_void
	cmpl $6, %r12d
	je .Larith_void
	cmpl $7, %r12d
	je .Larith_void
	movq %rdx, %r10
	movq %rsi, %r11
	jmp .Larith_done
.Larith_present:
	cmpq $8, %rsi
	je .Larith_fn_a
	cmpq $9, %rsi
	je .Larith_fn_a
	cmpq $8, %rcx
	je .Larith_fn_b
	cmpq $9, %rcx
	je .Larith_fn_b
	# numeric family? tags 1/3/5 on both sides
	cmpq $1, %rsi
	je .Larith_a_num
	cmpq $3, %rsi
	je .Larith_a_num
	cmpq $5, %rsi
	je .Larith_a_num
	jmp .Larith_nonnum
.Larith_a_num:
	cmpq $1, %rcx
	je .Larith_numeric
	cmpq $3, %rcx
	je .Larith_numeric
	cmpq $5, %rcx
	je .Larith_numeric
	jmp .Larith_nonnum
.Larith_numeric:
	cmpq $3, %rsi
	je .Larith_float
	cmpq $3, %rcx
	je .Larith_float
	# Int/Char path. %rdx = a, %rax = b, %rsi/%rcx tags.
	cmpl $2, %r12d
	je .Larith_order
	cmpl $6, %r12d
	je .Larith_order
	cmpl $4, %r12d
	je .Larith_eqnum
	cmpl $7, %r12d
	je .Larith_deqnum
	cmpl $0, %r12d
	je .Larith_add
	cmpl $1, %r12d
	je .Larith_sub
	cmpl $3, %r12d
	je .Larith_mul
	# div/mod: truncates toward zero; /0 is !_, and
	# INT_MIN/-1 is !_ for div but 0 for mod (no trap).
	testq %rax, %rax
	jz .Larith_void
	cmpq $-1, %rax
	jne .Larith_dodiv
	movabsq $-9223372036854775808, %r10
	cmpq %r10, %rdx
	jne .Larith_dodiv
	cmpl $8, %r12d
	jne .Larith_void
	xorl %r10d, %r10d
	jmp .Larith_birth
.Larith_dodiv:
	movq %rdx, %r10
	movq %rax, %r11
	movq %r10, %rax
	cqo
	idivq %r11
	cmpl $8, %r12d
	je .Larith_mod_done
	movq %rax, %r10
	jmp .Larith_birth
.Larith_mod_done:
	movq %rdx, %r10
	jmp .Larith_birth
.Larith_add:
	movq %rdx, %r10
	addq %rax, %r10
	jmp .Larith_birth
.Larith_sub:
	movq %rdx, %r10
	subq %rax, %r10
	jmp .Larith_birth
.Larith_mul:
	movq %rdx, %r10
	imulq %rax, %r10
	jmp .Larith_birth
.Larith_birth:
	# Exactly one Char side with + or - answers a Char.
	cmpq $5, %rsi
	je .Larith_a_char
	cmpq $5, %rcx
	je .Larith_b_char
	movq $1, %r11
	jmp .Larith_done
.Larith_a_char:
	cmpq $5, %rcx
	je .Larith_int_result
	cmpl $0, %r12d
	je .Larith_char_result
	cmpl $1, %r12d
	je .Larith_char_result
	jmp .Larith_int_result
.Larith_b_char:
	cmpl $0, %r12d
	je .Larith_char_result
	cmpl $1, %r12d
	je .Larith_char_result
	jmp .Larith_int_result
.Larith_char_result:
	cmpq $0, %r10
	jl .Larith_void
	cmpq $1114111, %r10
	jg .Larith_void
	cmpq $55296, %r10
	jl .Larith_char_ok
	cmpq $57343, %r10
	jle .Larith_void
.Larith_char_ok:
	movq $5, %r11
	jmp .Larith_done
.Larith_int_result:
	movq $1, %r11
	jmp .Larith_done
.Larith_order:
	# Magnitude order: Int by value, Char by code, beside
	# each other as within each kind.
	cmpl $2, %r12d
	je .Larith_setlt
	cmpq %rax, %rdx
	setle %al
	jmp .Larith_setdone
.Larith_setlt:
	cmpq %rax, %rdx
	setl %al
.Larith_setdone:
	movzbq %al, %r10
	movq $1, %r11
	jmp .Larith_done
.Larith_eqnum:
	cmpq %rax, %rdx
	sete %al
	movzbq %al, %r10
	movq $1, %r11
	jmp .Larith_done
.Larith_deqnum:
	cmpq %rcx, %rsi
	jne .Larith_zero
	cmpq %rax, %rdx
	sete %al
	movzbq %al, %r10
	movq $1, %r11
	jmp .Larith_done
.Larith_float:
	# Convert a -> %xmm0, b -> %xmm1 by tag.
	cmpq $3, %rsi
	je .Larith_fa
	cvtsi2sdq %rdx, %xmm0
	jmp .Larith_fb
.Larith_fa:
	movq %rdx, %xmm0
.Larith_fb:
	cmpq $3, %rcx
	je .Larith_fbb
	cvtsi2sdq %rax, %xmm1
	jmp .Larith_fop
.Larith_fbb:
	movq %rax, %xmm1
.Larith_fop:
	cmpl $7, %r12d
	je .Larith_fdeq
	cmpl $2, %r12d
	je .Larith_flt
	cmpl $6, %r12d
	je .Larith_fle
	cmpl $4, %r12d
	je .Larith_feq
	cmpl $5, %r12d
	je .Larith_fdiv
	cmpl $8, %r12d
	je .Larith_fmod
	cmpl $0, %r12d
	je .Larith_fadd
	cmpl $1, %r12d
	je .Larith_fsub
	mulsd %xmm1, %xmm0
	jmp .Larith_fresult
.Larith_fadd:
	addsd %xmm1, %xmm0
	jmp .Larith_fresult
.Larith_fsub:
	subsd %xmm1, %xmm0
	jmp .Larith_fresult
.Larith_fdiv:
	xorpd %xmm2, %xmm2
	ucomisd %xmm2, %xmm1
	je .Larith_void
	divsd %xmm1, %xmm0
	jmp .Larith_fresult
.Larith_fmod:
	xorpd %xmm2, %xmm2
	ucomisd %xmm2, %xmm1
	je .Larith_void
	# Exact remainder: x87 fprem until C2 clears.
	movsd %xmm1, -16(%rsp)
	movsd %xmm0, -8(%rsp)
	fldl -16(%rsp)
	fldl -8(%rsp)
.Larith_fprem:
	fprem
	fnstsw %ax
	sahf
	jp .Larith_fprem
	fstpl -8(%rsp)
	fstpl -16(%rsp)
	movsd -8(%rsp), %xmm0
.Larith_fresult:
	movq %xmm0, %r10
	movq %r10, %rcx
	shrq $52, %rcx
	andq $2047, %rcx
	cmpq $2047, %rcx
	je .Larith_void
	movq $3, %r11
	jmp .Larith_done
.Larith_flt:
	comisd %xmm1, %xmm0
	setb %al
	movzbq %al, %r10
	movq $1, %r11
	jmp .Larith_done
.Larith_fle:
	comisd %xmm1, %xmm0
	setbe %al
	movzbq %al, %r10
	movq $1, %r11
	jmp .Larith_done
.Larith_feq:
	comisd %xmm1, %xmm0
	sete %al
	movzbq %al, %r10
	movq $1, %r11
	jmp .Larith_done
.Larith_fdeq:
	# == stays within the kind: both Float, or not equal.
	cmpq $3, %rsi
	jne .Larith_zero
	cmpq $3, %rcx
	jne .Larith_zero
	jmp .Larith_feq
.Larith_fn_a:
	cmpl $4, %r12d
	je .Larith_fn_eq
	cmpl $7, %r12d
	je .Larith_fn_eq
	cmpl $2, %r12d
	je .Larith_void
	cmpl $6, %r12d
	je .Larith_void
	cmpq $8, %rcx
	je .Larith_void
	cmpq $9, %rcx
	je .Larith_void
	movq %rax, %r10
	movq %rcx, %r11
	jmp .Larith_done
.Larith_fn_b:
	cmpl $4, %r12d
	je .Larith_zero
	cmpl $7, %r12d
	je .Larith_zero
	cmpl $2, %r12d
	je .Larith_void
	cmpl $6, %r12d
	je .Larith_void
	movq %rdx, %r10
	movq %rsi, %r11
	jmp .Larith_done
.Larith_fn_eq:
	cmpq $9, %rsi
	je .Larith_addr_eq
	cmpl $7, %r12d
	je .Larith_zero
	cmpq $8, %rcx
	jne .Larith_zero
	cmpq %r13, %rdx
	je .Larith_one
	jmp .Larith_zero
.Larith_addr_eq:
	cmpq $9, %rcx
	jne .Larith_zero
	jmp .Larith_deep
.Larith_nonnum:
	cmpl $7, %r12d
	je .Larith_deep
	cmpl $4, %r12d
	je .Larith_identity
	cmpl $2, %r12d
	je .Larith_strorder
	cmpl $6, %r12d
	je .Larith_strorder
	jmp .Larith_void
.Larith_deep:
	movq %rbx, %rdi
	leaq -16(%rbx), %rsi
	call deep_eq
	movq %rax, %r10
	movq $1, %r11
	jmp .Larith_done
.Larith_identity:
	# The scalar seat of = (eq-scalar-seat): a present
	# non-scalar side (Str, list, struct, range, view)
	# answers 0 here, so the witness is !_ -- never
	# identity, never Str by text. What stands inside
	# the seat on this path is a place (tag 10) beside
	# a place, by address; a lifted function's address
	# (tag 9) took the fn path above.
	cmpq $10, %rsi
	jne .Larith_zero
	cmpq $10, %rcx
	jne .Larith_zero
	cmpq %r13, %rdx
	je .Larith_one
	jmp .Larith_zero
.Larith_strorder:
	cmpq $4, %rsi
	je .Larith_strorder_a
	cmpq $11, %rsi
	jne .Larith_void
	cmpq $4, 24(%rdx)
	jne .Larith_void
.Larith_strorder_a:
	cmpq $4, %rcx
	je .Larith_strorder_go
	cmpq $11, %rcx
	jne .Larith_void
	cmpq $4, 24(%r13)
	jne .Larith_void
.Larith_strorder_go:
	movq %rsi, %r10
	movq %rcx, %r11
	movq %rdx, %rdi
	movq %r13, %rsi
	movq %r10, %rdx
	movq %r11, %rcx
	call str_cmp
	cmpl $2, %r12d
	je .Larith_strlt
	cmpq $0, %rax
	setle %al
	movzbq %al, %r10
	movq $1, %r11
	jmp .Larith_done
.Larith_strlt:
	cmpq $0, %rax
	setl %al
	movzbq %al, %r10
	movq $1, %r11
	jmp .Larith_done
.Larith_one:
	movq $1, %r10
	movq $1, %r11
	jmp .Larith_done
.Larith_zero:
	movq $0, %r10
	movq $1, %r11
	jmp .Larith_done
.Larith_void:
	movq $0, %r10
	movq $0, %r11
.Larith_done:
	movq %r10, (%rbx)
	movq %r11, 8(%rbx)
	popq %r13
	popq %r12
	ret
# range_crossed: %rdi = range obj, %rsi = term -> %rax 1/0.
range_crossed:
	cmpq $0, 40(%rdi)
	je .Lcross_no
	movq 32(%rdi), %rax
	cmpq 8(%rdi), %rax
	jl .Lcross_desc
	cmpq %rax, %rsi
	jg .Lcross_yes
	jmp .Lcross_no
.Lcross_desc:
	cmpq %rax, %rsi
	jl .Lcross_yes
.Lcross_no:
	xorl %eax, %eax
	ret
.Lcross_yes:
	movl $1, %eax
	ret
# range_next: %rdi = range obj, %rsi = cur -> %rax next,
# %rdx 1 ok / 0 no arrow (overflow, bad char code, /0...).
range_next:
	movq 16(%rdi), %rcx
	movq 24(%rdi), %rdx
	cmpq $0, %rcx
	je .Lnext_unit
	cmpq $1, %rcx
	je .Lnext_add
	cmpq $2, %rcx
	je .Lnext_sub
	cmpq $3, %rcx
	je .Lnext_mul
	cmpq $4, %rcx
	je .Lnext_div
	cmpq $5, %rcx
	je .Lnext_pow
	jmp .Lnext_none
.Lnext_unit:
	movq 32(%rdi), %rax
	cmpq 8(%rdi), %rax
	jl .Lnext_down
	leaq 1(%rsi), %rax
	jmp .Lnext_check
.Lnext_down:
	leaq -1(%rsi), %rax
	jmp .Lnext_check
.Lnext_add:
	movq %rsi, %rax
	addq %rdx, %rax
	jo .Lnext_none
	jmp .Lnext_check
.Lnext_sub:
	movq %rsi, %rax
	subq %rdx, %rax
	jo .Lnext_none
	jmp .Lnext_check
.Lnext_mul:
	movq %rsi, %rax
	imulq %rdx, %rax
	jo .Lnext_none
	jmp .Lnext_check
.Lnext_div:
	testq %rdx, %rdx
	jz .Lnext_none
	cmpq $-1, %rdx
	jne .Lnext_dodiv
	movabsq $-9223372036854775808, %rax
	cmpq %rax, %rsi
	je .Lnext_none
.Lnext_dodiv:
	movq %rdx, %rcx
	movq %rsi, %rax
	cqo
	idivq %rcx
	jmp .Lnext_check
.Lnext_pow:
	cmpq $0, %rdx
	jl .Lnext_none
	cmpq $-1, %rsi
	jl .Lnext_pow_big
	cmpq $1, %rsi
	jg .Lnext_pow_big
	cmpq $0, %rsi
	je .Lnext_pow_zero
	cmpq $1, %rsi
	je .Lnext_pow_one
	movq %rdx, %rax
	andq $1, %rax
	jz .Lnext_pow_one
	movq $-1, %rax
	jmp .Lnext_check
.Lnext_pow_zero:
	testq %rdx, %rdx
	jz .Lnext_pow_one
	xorl %eax, %eax
	jmp .Lnext_check
.Lnext_pow_one:
	movl $1, %eax
	jmp .Lnext_check
.Lnext_pow_big:
	cmpq $64, %rdx
	jg .Lnext_none
	movq $1, %rax
	movq %rdx, %rcx
.Lnext_pow_loop:
	testq %rcx, %rcx
	jz .Lnext_check
	imulq %rsi, %rax
	jo .Lnext_none
	decq %rcx
	jmp .Lnext_pow_loop
.Lnext_check:
	cmpq $0, 48(%rdi)
	je .Lnext_ok
	cmpq $0, %rax
	jl .Lnext_none
	cmpq $1114111, %rax
	jg .Lnext_none
	cmpq $55296, %rax
	jl .Lnext_ok
	cmpq $57343, %rax
	jle .Lnext_none
.Lnext_ok:
	movl $1, %edx
	ret
.Lnext_none:
	xorl %edx, %edx
	ret
# range_count: %rdi = obj, %rsi = cap -> %rax count (<= cap),
# %rdx 1 complete / 0 cut by the cap.
range_count:
	pushq %r12
	pushq %r13
	pushq %r14
	movq %rdi, %r12
	movq %rsi, %r13
	movq 8(%r12), %r14
	xorl %ecx, %ecx
.Lrcount_loop:
	movq %r12, %rdi
	movq %r14, %rsi
	pushq %rcx
	call range_crossed
	popq %rcx
	testq %rax, %rax
	jnz .Lrcount_complete
	incq %rcx
	movq %r12, %rdi
	movq %r14, %rsi
	pushq %rcx
	call range_next
	popq %rcx
	testq %rdx, %rdx
	jz .Lrcount_complete
	cmpq %r14, %rax
	je .Lrcount_complete
	cmpq %r13, %rcx
	jae .Lrcount_atcap
	movq %rax, %r14
	jmp .Lrcount_loop
.Lrcount_atcap:
	# At the bound exactly, look one step: a range ending
	# here is complete (inclusive bound), a further term cuts.
	movq %r12, %rdi
	movq %rax, %rsi
	pushq %rcx
	call range_crossed
	popq %rcx
	testq %rax, %rax
	jnz .Lrcount_complete
	jmp .Lrcount_cut
.Lrcount_complete:
	movq %rcx, %rax
	movl $1, %edx
	jmp .Lrcount_ret
.Lrcount_cut:
	movq %rcx, %rax
	xorl %edx, %edx
.Lrcount_ret:
	popq %r14
	popq %r13
	popq %r12
	ret
# range_store: %rdi = obj, %rsi = dest qwords, %rdx = count.
# Store the first count terms.
range_store:
	pushq %r12
	pushq %r13
	pushq %r14
	pushq %r15
	movq %rdi, %r12
	movq %rsi, %r13
	movq %rdx, %r14
	movq 8(%r12), %r15
	xorl %ecx, %ecx
.Lrstore_loop:
	cmpq %r14, %rcx
	jae .Lrstore_done
	movq %rcx, %rax
	shlq $3, %rax
	movq %r15, (%r13,%rax)
	incq %rcx
	cmpq %r14, %rcx
	jae .Lrstore_done
	movq %r12, %rdi
	movq %r15, %rsi
	pushq %rcx
	call range_next
	popq %rcx
	testq %rdx, %rdx
	jz .Lrstore_done
	movq %rax, %r15
	jmp .Lrstore_loop
.Lrstore_done:
	popq %r15
	popq %r14
	popq %r13
	popq %r12
	ret
# range_term_at: %rdi = obj, %rsi = index (may be negative)
# -> %rax code, %rcx tag (1/5), %rdx 1 found / 0.
range_term_at:
	pushq %r12
	pushq %r13
	pushq %r14
	movq %rdi, %r12
	movq %rsi, %r13
	cmpq $0, %r13
	jl .Lrterm_neg
	cmpq $1000000, %r13
	jg .Lrterm_none
	movq 8(%r12), %r14
	xorl %ecx, %ecx
.Lrterm_loop:
	movq %r12, %rdi
	movq %r14, %rsi
	pushq %rcx
	call range_crossed
	popq %rcx
	testq %rax, %rax
	jnz .Lrterm_none
	cmpq %r13, %rcx
	je .Lrterm_found
	movq %r12, %rdi
	movq %r14, %rsi
	pushq %rcx
	call range_next
	popq %rcx
	testq %rdx, %rdx
	jz .Lrterm_none
	cmpq %r14, %rax
	je .Lrterm_none
	movq %rax, %r14
	incq %rcx
	jmp .Lrterm_loop
.Lrterm_found:
	movq %r14, %rax
	jmp .Lrterm_tag
.Lrterm_neg:
	movq %r12, %rdi
	movq $100000, %rsi
	call range_count
	testq %rdx, %rdx
	jz .Lrterm_none
	addq %r13, %rax
	cmpq $0, %rax
	jl .Lrterm_none
	movq %rax, %r13
	movq %r12, %rdi
	movq %r13, %rsi
	# recurse once with a non-negative index
	call range_term_at
	jmp .Lrterm_ret
.Lrterm_tag:
	movq 48(%r12), %rcx
	testq %rcx, %rcx
	jz .Lrterm_int
	movl $5, %ecx
	jmp .Lrterm_ok
.Lrterm_int:
	movl $1, %ecx
.Lrterm_ok:
	movl $1, %edx
	jmp .Lrterm_ret
.Lrterm_none:
	xorl %edx, %edx
.Lrterm_ret:
	popq %r14
	popq %r13
	popq %r12
	ret
# range_new: %edi = op code. Pop right, left; push descriptor
# or !_. A cap/re-step copies the descriptor (no aliasing).
range_new:
	pushq %r12
	pushq %r13
	pushq %r14
	pushq %r15
	movl %edi, %r12d
	movq (%rbx), %rax
	movq 8(%rbx), %rcx
	movq 16(%rbx), %rdx
	movq 24(%rbx), %rsi
	addq $16, %rbx
	movq %rdx, %r13
	movq %rsi, %r14
	movq %rax, %r15
	# %r13/%r14 = left payload/tag, %r15/%rcx = right
	cmpq $0, %r14
	je .Lrange_void
	# A written !_ end/step seat voids the whole range
	# (range-end-void).
	cmpq $0, %rcx
	je .Lrange_void
	cmpq $1, %rcx
	je .Lrange_code
	cmpq $5, %rcx
	je .Lrange_code
	jmp .Lrange_void
.Lrange_code:
	cmpq $7, %r14
	je .Lrange_copy
	cmpq $5, %r14
	je .Lrange_new_char
	cmpq $1, %r14
	je .Lrange_new_int
	jmp .Lrange_void
.Lrange_copy:
	movl $56, %edi
	call alloc
	xorl %ecx, %ecx
.Lrange_copy_loop:
	cmpq $7, %rcx
	jae .Lrange_copied
	movq %rcx, %rdx
	shlq $3, %rdx
	movq (%r13,%rdx), %rsi
	movq %rsi, (%rax,%rdx)
	incq %rcx
	jmp .Lrange_copy_loop
.Lrange_copied:
	cmpl $0, %r12d
	je .Lrange_cap
	movq %r12, 16(%rax)
	movq %r15, 24(%rax)
	jmp .Lrange_store
.Lrange_cap:
	movq %r15, 32(%rax)
	movq $1, 40(%rax)
.Lrange_store:
	movq %rax, (%rbx)
	movq $7, 8(%rbx)
	jmp .Lrange_ret
.Lrange_new_char:
	movl $56, %edi
	call alloc
	movq $6, (%rax)
	movq %r13, 8(%rax)
	movq %r12, 16(%rax)
	cmpl $0, %r12d
	je .Lrange_char_end
	movq %r15, 24(%rax)
	movq $0, 32(%rax)
	movq $0, 40(%rax)
	jmp .Lrange_char_elem
.Lrange_char_end:
	movq $1, 24(%rax)
	movq %r15, 32(%rax)
	movq $1, 40(%rax)
.Lrange_char_elem:
	movq $1, 48(%rax)
	movq %rax, (%rbx)
	movq $7, 8(%rbx)
	jmp .Lrange_ret
.Lrange_new_int:
	movl $56, %edi
	call alloc
	movq $6, (%rax)
	movq %r13, 8(%rax)
	movq %r12, 16(%rax)
	cmpl $0, %r12d
	je .Lrange_int_end
	movq %r15, 24(%rax)
	movq $0, 32(%rax)
	movq $0, 40(%rax)
	jmp .Lrange_int_elem
.Lrange_int_end:
	movq $1, 24(%rax)
	movq %r15, 32(%rax)
	movq $1, 40(%rax)
.Lrange_int_elem:
	movq $0, 48(%rax)
	movq %rax, (%rbx)
	movq $7, 8(%rbx)
	jmp .Lrange_ret
.Lrange_void:
	movq $0, (%rbx)
	movq $0, 8(%rbx)
.Lrange_ret:
	popq %r15
	popq %r14
	popq %r13
	popq %r12
	ret
# get_cell: pop idx, target; push element or !_.
get_cell:
	pushq %r12
	movq (%rbx), %rax
	movq 8(%rbx), %rcx
	movq 16(%rbx), %rdx
	movq 24(%rbx), %rsi
	addq $16, %rbx
	cmpq $1, %rcx
	jne .Lget_void
	movq %rax, %r12
	cmpq $11, %rsi
	je .Lget_view
	cmpq $2, %rsi
	je .Lget_seq
	cmpq $4, %rsi
	je .Lget_seq
	cmpq $6, %rsi
	je .Lget_struct
	cmpq $7, %rsi
	je .Lget_range
	cmpq $1, %rsi
	je .Lget_scalar
	cmpq $3, %rsi
	je .Lget_scalar
	cmpq $5, %rsi
	je .Lget_scalar
	cmpq $9, %rsi
	je .Lget_scalar
	cmpq $10, %rsi
	je .Lget_place
	jmp .Lget_void
.Lget_place:
	cmpq $0, %r12
	jl .Lget_void
	movq %r12, %rax
	shlq $3, %rax
	addq %rdx, %rax
	movq %rax, %rdi
	call stdin_word
	movq %rax, (%rbx)
	movq %rcx, 8(%rbx)
	jmp .Lget_ret
.Lget_seq:
	movq (%rdx), %rcx
	movq %r12, %rax
	cmpq $0, %rax
	jge .Lget_seq_at
	addq %rcx, %rax
.Lget_seq_at:
	cmpq $0, %rax
	jl .Lget_void
	cmpq %rcx, %rax
	jae .Lget_void
	shlq $4, %rax
	movq 16(%rdx,%rax), %rcx
	movq 24(%rdx,%rax), %rsi
	movq %rcx, (%rbx)
	movq %rsi, 8(%rbx)
	jmp .Lget_ret
.Lget_view:
	movq (%rdx), %rcx
	movq %r12, %rax
	cmpq $0, %rax
	jge .Lget_view_at
	addq %rcx, %rax
.Lget_view_at:
	cmpq $0, %rax
	jl .Lget_void
	cmpq %rcx, %rax
	jae .Lget_void
	addq 16(%rdx), %rax
	shlq $4, %rax
	movq 8(%rdx), %rdx
	movq 16(%rdx,%rax), %rcx
	movq 24(%rdx,%rax), %rsi
	movq %rcx, (%rbx)
	movq %rsi, 8(%rbx)
	jmp .Lget_ret
.Lget_struct:
	movq (%rdx), %rcx
	movq %r12, %rax
	cmpq $0, %rax
	jge .Lget_struct_at
	addq %rcx, %rax
.Lget_struct_at:
	cmpq $0, %rax
	jl .Lget_void
	cmpq %rcx, %rax
	jae .Lget_void
	shlq $4, %rax
	movq 16(%rdx,%rax), %rax
	movq 32(%rax), %rcx
	movq 40(%rax), %rsi
	movq %rcx, (%rbx)
	movq %rsi, 8(%rbx)
	jmp .Lget_ret
.Lget_range:
	movq %rdx, %rdi
	movq %r12, %rsi
	call range_term_at
	testq %rdx, %rdx
	jz .Lget_void
	movq %rax, (%rbx)
	movq %rcx, 8(%rbx)
	jmp .Lget_ret
.Lget_scalar:
	cmpq $0, %r12
	je .Lget_self
	cmpq $-1, %r12
	je .Lget_self
	jmp .Lget_void
.Lget_self:
	movq %rdx, (%rbx)
	movq %rsi, 8(%rbx)
	jmp .Lget_ret
.Lget_void:
	movq $0, (%rbx)
	movq $0, 8(%rbx)
.Lget_ret:
	popq %r12
	ret
# getfield_cell: %edi = field id. Top cell in place.
getfield_cell:
	cmpq $6, 8(%rbx)
	jne .Lfield_void
	movq (%rbx), %rax
	xorl %ecx, %ecx
.Lfield_loop:
	cmpq (%rax), %rcx
	jae .Lfield_void
	movq %rcx, %rdx
	shlq $4, %rdx
	movq 16(%rax,%rdx), %rdx
	cmpq %rdi, 16(%rdx)
	je .Lfield_found
	incq %rcx
	jmp .Lfield_loop
.Lfield_found:
	movq 32(%rdx), %rcx
	movq 40(%rdx), %rdx
	movq %rcx, (%rbx)
	movq %rdx, 8(%rbx)
	ret
.Lfield_void:
	movq $0, (%rbx)
	movq $0, 8(%rbx)
	ret
# pget_cell: %edi = index<<20 | field id. Top cell in place:
# a structure binds by name, anything else by position.
pget_cell:
	cmpq $6, 8(%rbx)
	je .Lpget_field
	movl %edi, %eax
	shrq $20, %rax
	subq $16, %rbx
	movq %rax, (%rbx)
	movq $1, 8(%rbx)
	jmp get_cell
.Lpget_field:
	andq $1048575, %rdi
	jmp getfield_cell

# rest_cell: %edi = index<<20 | idCount. Stack: vessel, then
# idCount field-id cells. A structure's rest is its unused
# fields; anything else spreads from the index position.
rest_cell:
	pushq %r12
	pushq %r13
	pushq %r14
	pushq %r15
	movl %edi, %r12d
	movq %r12, %rax
	andq $1048575, %rax
	movq %rax, %r14
	shlq $4, %rax
	cmpq $6, 8(%rbx,%rax)
	jne .Lrest_spread
	movq (%rbx,%rax), %r13
	# count unused fields
	xorl %r15d, %r15d
	xorl %ecx, %ecx
.Lrest_count:
	cmpq (%r13), %rcx
	jae .Lrest_counted
	movq %rcx, %rdx
	shlq $4, %rdx
	movq 16(%r13,%rdx), %rdx
	movq 16(%rdx), %rdx
	xorl %esi, %esi
.Lrest_count_ids:
	cmpq %r14, %rsi
	jae .Lrest_count_take
	movq %rsi, %rax
	shlq $4, %rax
	cmpq %rdx, (%rbx,%rax)
	je .Lrest_count_skip
	incq %rsi
	jmp .Lrest_count_ids
.Lrest_count_take:
	incq %r15
.Lrest_count_skip:
	incq %rcx
	jmp .Lrest_count
.Lrest_counted:
	testq %r15, %r15
	jz .Lrest_void
	leaq 1(%r15), %rdi
	shlq $4, %rdi
	call alloc
	movq %rax, %r12
	movq %r15, (%r12)
	xorl %r15d, %r15d
	xorl %ecx, %ecx
.Lrest_loop:
	cmpq (%r13), %rcx
	jae .Lrest_done
	movq %rcx, %rdx
	shlq $4, %rdx
	movq 16(%r13,%rdx), %rdx
	movq 16(%rdx), %rdx
	xorl %esi, %esi
.Lrest_ids:
	cmpq %r14, %rsi
	jae .Lrest_take
	movq %rsi, %rax
	shlq $4, %rax
	cmpq %rdx, (%rbx,%rax)
	je .Lrest_skip
	incq %rsi
	jmp .Lrest_ids
.Lrest_take:
	movq %rcx, %rdx
	shlq $4, %rdx
	movq 16(%r13,%rdx), %rax
	movq 24(%r13,%rdx), %rdx
	movq %r15, %rsi
	shlq $4, %rsi
	movq %rax, 16(%r12,%rsi)
	movq %rdx, 24(%r12,%rsi)
	incq %r15
.Lrest_skip:
	incq %rcx
	jmp .Lrest_loop
.Lrest_done:
	movq %r14, %rax
	incq %rax
	shlq $4, %rax
	addq %rax, %rbx
	subq $16, %rbx
	movq %r12, (%rbx)
	movq $6, 8(%rbx)
	jmp .Lrest_ret
.Lrest_void:
	movq %r14, %rax
	incq %rax
	shlq $4, %rax
	addq %rax, %rbx
	subq $16, %rbx
	movq $0, (%rbx)
	movq $0, 8(%rbx)
	jmp .Lrest_ret
.Lrest_spread:
	movq %r14, %rax
	shlq $4, %rax
	addq %rax, %rbx
	movq %r12, %rax
	shrq $20, %rax
	subq $16, %rbx
	movq %rax, (%rbx)
	movq $1, 8(%rbx)
	movl $2, %edi
	call slice_cell
# Pattern whole-receive: REST at index 0 binding one
# element binds the element itself (struct element).
	movq %r12, %rax
	shrq $20, %rax
	testq %rax, %rax
	jnz .Lrest_ret
	movq 8(%rbx), %rax
	cmpq $2, %rax
	je .Lrest_collapse
	cmpq $4, %rax
	je .Lrest_collapse
	cmpq $11, %rax
	jne .Lrest_ret
.Lrest_collapse:
	movq (%rbx), %rcx
	cmpq $1, (%rcx)
	jne .Lrest_ret
	cmpq $11, %rax
	jne .Lrest_plain
	movq 16(%rcx), %rdx
	shlq $4, %rdx
	movq 8(%rcx), %rcx
	leaq 16(%rcx,%rdx), %rcx
	jmp .Lrest_take_elem
.Lrest_plain:
	leaq 16(%rcx), %rcx
.Lrest_take_elem:
	movq (%rcx), %rdx
	movq 8(%rcx), %rsi
	movq %rdx, (%rbx)
	movq %rsi, 8(%rbx)
	jmp .Lrest_ret
.Lrest_ret:
	popq %r15
	popq %r14
	popq %r13
	popq %r12
	ret
# slice_cell: %edi = mode (0 slice, 1 one, 2 spread,
# 3 materialize, 4 tail-range internal). Stack by mode:
# 0: target from to|void; 1/2/4: target at/from; 3: target.
slice_cell:
	pushq %r12
	pushq %r13
	pushq %r14
	pushq %r15
	pushq %rbp
	subq $96, %rsp
	movl %edi, %ebp
	# locals: 0 len, 8 start, 16 last, 24 step, 32 count,
	# 40 terms ptr, 48 target payload, 56 target tag, 64 from
	movq $0, 40(%rsp)
	cmpl $0, %ebp
	je .Lslice_m0
	cmpl $3, %ebp
	je .Lslice_m3
	# modes 1/2/4: from = top, target below
	movq (%rbx), %rax
	movq 8(%rbx), %rcx
	movq 16(%rbx), %rdx
	movq 24(%rbx), %rsi
	addq $16, %rbx
	cmpq $1, %rcx
	jne .Lslice_void
	movq %rax, 64(%rsp)
	movq %rdx, 48(%rsp)
	movq %rsi, 56(%rsp)
	movq $0, 80(%rsp)
	cmpl $1, %ebp
	jne .Lslice_have
	movq %rax, %r15
	movq $1, 80(%rsp)
	jmp .Lslice_have
.Lslice_m3:
	movq (%rbx), %rdx
	movq 8(%rbx), %rsi
	movq %rdx, 48(%rsp)
	movq %rsi, 56(%rsp)
	movq $0, 64(%rsp)
	movq $0, 80(%rsp)
	jmp .Lslice_have
.Lslice_m0:
	movq (%rbx), %rax
	movq 8(%rbx), %rcx
	movq 16(%rbx), %rdx
	movq 24(%rbx), %rsi
	movq 32(%rbx), %r8
	movq 40(%rbx), %r9
	addq $32, %rbx
	cmpq $1, %rsi
	jne .Lslice_void
	movq %rdx, 64(%rsp)
	movq %r8, 48(%rsp)
	movq %r9, 56(%rsp)
	cmpq $0, %rcx
	je .Lslice_toend
	cmpq $1, %rcx
	jne .Lslice_void
	movq %rax, %r15
	movq $1, 80(%rsp)
	jmp .Lslice_have
.Lslice_toend:
	movq $0, 80(%rsp)
.Lslice_have:
	# 72(%rsp) = to (when 80(%rsp) hasTo is 1); a to of -1
	# is a real key, distinct from "to the end".
	movq %r15, 72(%rsp)
.Lslice_len:
	movq 56(%rsp), %rax
	cmpq $10, %rax
	je .Lslice_place
	cmpq $0, %rax
	je .Lslice_void
	cmpq $11, %rax
	je .Lslice_seqlen
	cmpq $2, %rax
	je .Lslice_seqlen
	cmpq $4, %rax
	je .Lslice_seqlen
	cmpq $6, %rax
	je .Lslice_seqlen
	cmpq $7, %rax
	je .Lslice_rangelen
	cmpq $1, %rax
	je .Lslice_scalarlen
	cmpq $3, %rax
	je .Lslice_scalarlen
	cmpq $5, %rax
	je .Lslice_scalarlen
	cmpq $8, %rax
	jne .Lslice_void
	cmpl $2, %ebp
	jne .Lslice_void
	jmp .Lslice_empty_vessel
.Lslice_seqlen:
	movq 48(%rsp), %rax
	movq (%rax), %rax
	movq %rax, 0(%rsp)
	jmp .Lslice_indices
.Lslice_scalarlen:
	cmpl $0, %ebp
	jne .Lslice_scalar_ok
	cmpq $1, 56(%rsp)
	jne .Lslice_void
.Lslice_scalar_ok:
	movq $1, 0(%rsp)
	jmp .Lslice_indices
.Lslice_rangelen:
	# Materialization bound 100000 terms, inclusive
	# (evaluate.ts RANGE_CAP): a slice needing the end,
	# past the bound or open, is !_ -- never the truncated
	# terms read as the range. 88(%rsp) = needs-full flag.
	cmpl $1, %ebp
	jne .Lslice_range_capcalc
	cmpq $1000000, 64(%rsp)
	jg .Lslice_void
.Lslice_range_capcalc:
	movq $1, 88(%rsp)
	movq $100000, %r12
	cmpl $0, %ebp
	jne .Lslice_range_fullcap
	movq $100001, %r12
.Lslice_range_fullcap:
	cmpq $0, 80(%rsp)
	je .Lslice_rangecap
	cmpq $0, 64(%rsp)
	jl .Lslice_rangecap
	cmpq $0, 72(%rsp)
	jl .Lslice_rangecap
	movq $0, 88(%rsp)
	# Bounded: pull only as far as the result can stand,
	# cap = min(max(from,to), min(from,to)+100000)+1.
	movq 64(%rsp), %rax
	movq 72(%rsp), %rcx
	cmpq %rcx, %rax
	jge .Lslice_range_mm
	movq %rax, %rdx
	movq %rcx, %rax
	movq %rdx, %rcx
.Lslice_range_mm:
	addq $100000, %rcx
	cmpq %rcx, %rax
	jle .Lslice_range_capset
	movq %rcx, %rax
.Lslice_range_capset:
	leaq 1(%rax), %r12
.Lslice_rangecap:
	movq 48(%rsp), %rdi
	movq %r12, %rsi
	call range_count
	cmpq $0, 88(%rsp)
	je .Lslice_range_store
	testq %rdx, %rdx
	jz .Lslice_void
.Lslice_range_store:
	movq %rax, 0(%rsp)
	leaq 1(%rax), %rdi
	shlq $3, %rdi
	call alloc
	movq %rax, 40(%rsp)
	movq 48(%rsp), %rdi
	movq %rax, %rsi
	movq 0(%rsp), %rdx
	call range_store
.Lslice_indices:
	movq 64(%rsp), %rax
	cmpq $0, %rax
	jge .Lslice_start
	addq 0(%rsp), %rax
.Lslice_start:
	movq %rax, 8(%rsp)
	cmpq $0, %rax
	jl .Lslice_empty
	cmpq 0(%rsp), %rax
	jae .Lslice_empty
	cmpq $0, 80(%rsp)
	je .Lslice_last_end
	movq 72(%rsp), %rax
	cmpq $0, %rax
	jge .Lslice_last
	addq 0(%rsp), %rax
	jmp .Lslice_last
.Lslice_last_end:
	movq 0(%rsp), %rax
	decq %rax
.Lslice_last:
	movq %rax, 16(%rsp)
	cmpq 8(%rsp), %rax
	jge .Lslice_step_down
	movq $-1, 24(%rsp)
	cmpq $0, %rax
	jge .Lslice_count
	movq $0, 16(%rsp)
	jmp .Lslice_count
.Lslice_step_down:
	movq $1, 24(%rsp)
	movq 0(%rsp), %rcx
	decq %rcx
	cmpq %rcx, %rax
	jle .Lslice_count
	movq %rcx, 16(%rsp)
.Lslice_count:
	movq 16(%rsp), %rax
	subq 8(%rsp), %rax
	cmpq $0, %rax
	jge .Lslice_count2
	negq %rax
.Lslice_count2:
	incq %rax
	movq %rax, 32(%rsp)
	cmpq $7, 56(%rsp)
	jne .Lslice_shape
	cmpq $100000, 32(%rsp)
	jg .Lslice_void
.Lslice_shape:
	# result shape
	cmpq $6, 56(%rsp)
	je .Lslice_build_struct
	cmpl $1, %ebp
	je .Lslice_one
	cmpq $1, 32(%rsp)
	je .Lslice_single
	jmp .Lslice_build_seq
.Lslice_one:
	cmpq $4, 56(%rsp)
	je .Lslice_single
	cmpq $2, 56(%rsp)
	je .Lslice_build_seq
	cmpq $7, 56(%rsp)
	je .Lslice_build_seq
	jmp .Lslice_single
.Lslice_single:
	cmpl $3, %ebp
	jne .Lslice_single_m4
	cmpq $2, 56(%rsp)
	je .Lslice_build_seq
	cmpq $11, 56(%rsp)
	je .Lslice_build_seq
	jmp .Lslice_single_elem
.Lslice_single_m4:
	cmpl $4, %ebp
	je .Lslice_build_seq
	cmpl $2, %ebp
	jne .Lslice_single_m0
	# Spread of a scalar stands itself (SNIR sliceValue
	# mode 2); only a vessel target keeps the vessel.
	cmpq $1, 56(%rsp)
	je .Lslice_single_elem
	cmpq $3, 56(%rsp)
	je .Lslice_single_elem
	cmpq $5, 56(%rsp)
	je .Lslice_single_elem
	jmp .Lslice_build_seq
.Lslice_single_m0:
	# Slice seat (2026-12-25): a length-1 slice of a
	# seq/view whose element is itself a vessel keeps
	# its 段 ([[0 8]] ' 0~ is the one-cell list, not
	# the cell), as the evaluator reads it. A scalar
	# element still collapses to the element itself.
	cmpl $0, %ebp
	jne .Lslice_single_elem
	cmpq $2, 56(%rsp)
	je .Lslice_single_check
	cmpq $11, 56(%rsp)
	jne .Lslice_single_elem
.Lslice_single_check:
	movq 8(%rsp), %r12
	call slice_elem
	cmpq $2, %rcx
	je .Lslice_build_seq
	cmpq $4, %rcx
	je .Lslice_build_seq
	cmpq $6, %rcx
	je .Lslice_build_seq
	cmpq $7, %rcx
	je .Lslice_build_seq
	cmpq $8, %rcx
	je .Lslice_build_seq
	cmpq $9, %rcx
	je .Lslice_build_seq
	cmpq $10, %rcx
	je .Lslice_build_seq
	cmpq $11, %rcx
	je .Lslice_build_seq
	jmp .Lslice_single_elem
.Lslice_single_elem:
	movq 8(%rsp), %r12
	call slice_elem
	movq %rax, (%rbx)
	movq %rcx, 8(%rbx)
	jmp .Lslice_ret
.Lslice_build_struct:
	movq $6, %r14
	jmp .Lslice_build
.Lslice_build_seq:
	movq $2, %r14
	cmpl $0, %ebp
	je .Lslice_strtag
	cmpl $2, %ebp
	jne .Lslice_build
.Lslice_strtag:
	cmpq $4, 56(%rsp)
	je .Lslice_strtag_yes
	cmpq $11, 56(%rsp)
	jne .Lslice_build
	movq 48(%rsp), %rax
	cmpq $4, 24(%rax)
	jne .Lslice_build
.Lslice_strtag_yes:
	movq $4, %r14
.Lslice_build:
	cmpl $3, %ebp
	je .Lslice_copy_build
	cmpq $1, 24(%rsp)
	jne .Lslice_copy_build
	cmpq $2, 56(%rsp)
	je .Lslice_view_build
	cmpq $4, 56(%rsp)
	je .Lslice_view_build
	cmpq $11, 56(%rsp)
	jne .Lslice_copy_build
.Lslice_view_build:
	movq 32(%rsp), %rdi
	movq 48(%rsp), %rsi
	movq 8(%rsp), %rdx
	cmpq $11, 56(%rsp)
	jne .Lslice_view_go
	addq 16(%rsi), %rdx
	movq 8(%rsi), %rsi
.Lslice_view_go:
	movq %r14, %rcx
	call view_new
	movq %rax, (%rbx)
	movq $11, 8(%rbx)
	jmp .Lslice_ret
.Lslice_copy_build:
	movq 32(%rsp), %rdi
	incq %rdi
	shlq $4, %rdi
	call alloc
	movq %rax, %r13
	movq 32(%rsp), %rax
	movq %rax, (%r13)
	xorl %r15d, %r15d
.Lslice_copy:
	cmpq 32(%rsp), %r15
	jae .Lslice_built
	movq %r15, %rax
	imulq 24(%rsp), %rax
	addq 8(%rsp), %rax
	movq %rax, %r12
	call slice_elem
	movq %r15, %rdx
	shlq $4, %rdx
	movq %rax, 16(%r13,%rdx)
	movq %rcx, 24(%r13,%rdx)
	incq %r15
	jmp .Lslice_copy
.Lslice_built:
	movq %r13, (%rbx)
	movq %r14, 8(%rbx)
	jmp .Lslice_ret
.Lslice_empty:
	cmpl $4, %ebp
	je .Lslice_empty_vessel
	cmpl $2, %ebp
	jne .Lslice_void
	cmpq $6, 56(%rsp)
	je .Lslice_void
	cmpq $11, 56(%rsp)
	je .Lslice_empty_vessel
	cmpq $2, 56(%rsp)
	je .Lslice_empty_vessel
	cmpq $4, 56(%rsp)
	je .Lslice_empty_vessel
	cmpq $7, 56(%rsp)
	je .Lslice_empty_vessel
	# Guard empty vessel: a scalar's rest past its one
	# element is the empty vessel, present (interp/SNIR
	# reading), not void.
	cmpq $1, 56(%rsp)
	je .Lslice_empty_vessel
	cmpq $3, 56(%rsp)
	je .Lslice_empty_vessel
	cmpq $5, 56(%rsp)
	jne .Lslice_void
.Lslice_empty_vessel:
	movl $16, %edi
	call alloc
	movq $0, (%rax)
	movq %rax, (%rbx)
	movq $2, 8(%rbx)
	cmpq $4, 56(%rsp)
	je .Lslice_empty_str
	cmpq $11, 56(%rsp)
	jne .Lslice_ret
	movq 48(%rsp), %rax
	cmpq $4, 24(%rax)
	jne .Lslice_ret
.Lslice_empty_str:
	movq $4, 8(%rbx)
	jmp .Lslice_ret
.Lslice_place:
	cmpl $3, %ebp
	je .Lslice_ret
	cmpq $0, 64(%rsp)
	jl .Lslice_void
	cmpl $1, %ebp
	je .Lslice_place_one
	cmpl $0, %ebp
	jne .Lslice_place_advance
	cmpq $0, 80(%rsp)
	jne .Lslice_void
.Lslice_place_advance:
	movq 64(%rsp), %rax
	shlq $3, %rax
	addq 48(%rsp), %rax
	movq %rax, (%rbx)
	movq $10, 8(%rbx)
	jmp .Lslice_ret
.Lslice_place_one:
	movl $32, %edi
	call alloc
	movq $1, (%rax)
	movq 64(%rsp), %rcx
	shlq $3, %rcx
	addq 48(%rsp), %rcx
	movq %rcx, 16(%rax)
	movq $10, 24(%rax)
	movq %rax, (%rbx)
	movq $2, 8(%rbx)
	jmp .Lslice_ret
.Lslice_void:
	movq $0, (%rbx)
	movq $0, 8(%rbx)
.Lslice_ret:
	addq $96, %rsp
	popq %rbp
	popq %r15
	popq %r14
	popq %r13
	popq %r12
	ret
# slice_elem: %r12 = index; slice locals at 8(%rsp) on entry
# (return address pushed). -> %rax payload, %rcx tag.
slice_elem:
	movq 64(%rsp), %rax
	cmpq $11, %rax
	je .Lelem_view
	cmpq $7, %rax
	je .Lelem_range
	cmpq $2, %rax
	je .Lelem_seq
	cmpq $4, %rax
	je .Lelem_seq
	cmpq $6, %rax
	je .Lelem_seq
	movq 56(%rsp), %rax
	movq 64(%rsp), %rcx
	ret
.Lelem_view:
	movq 56(%rsp), %rax
	movq %r12, %rcx
	addq 16(%rax), %rcx
	shlq $4, %rcx
	movq 8(%rax), %rax
	movq 24(%rax,%rcx), %rdx
	movq 16(%rax,%rcx), %rax
	movq %rdx, %rcx
	ret
.Lelem_seq:
	movq 56(%rsp), %rax
	movq %r12, %rcx
	shlq $4, %rcx
	movq 24(%rax,%rcx), %rdx
	movq 16(%rax,%rcx), %rax
	movq %rdx, %rcx
	ret
.Lelem_range:
	movq 48(%rsp), %rax
	movq %r12, %rcx
	shlq $3, %rcx
	movq (%rax,%rcx), %rax
	movq 56(%rsp), %rcx
	movq 48(%rcx), %rcx
	testq %rcx, %rcx
	jz .Lelem_int
	movl $5, %ecx
	ret
.Lelem_int:
	movl $1, %ecx
	ret
# emit_cell: # writes once; value stays. Int decimal, Float
# fixed 6 decimals, Char/Str as UTF-8 text, each + newline.
# Other kinds write nothing.
emit_cell:
	cmpq $1, 8(%rbx)
	je .Lemit_int
	cmpq $3, 8(%rbx)
	je .Lemit_float
	cmpq $5, 8(%rbx)
	je .Lemit_char
	cmpq $4, 8(%rbx)
	je .Lemit_str
	cmpq $11, 8(%rbx)
	jne .Lemit_none
	movq (%rbx), %rax
	cmpq $4, 24(%rax)
	je .Lemit_str_view
.Lemit_none:
	ret
.Lemit_str_view:
	pushq %r12
	pushq %r13
	pushq %r14
	movq (%rbx), %r12
	movq 16(%r12), %r13
	movq (%r12), %r14
	addq %r13, %r14
	movq 8(%r12), %r12
.Lemit_view_loop:
	cmpq %r14, %r13
	jae .Lemit_view_done
	movq %r13, %rax
	shlq $4, %rax
	movq 16(%r12,%rax), %rdi
	call print_char
	incq %r13
	jmp .Lemit_view_loop
.Lemit_view_done:
	popq %r14
	popq %r13
	popq %r12
	jmp print_newline
.Lemit_int:
	movq (%rbx), %rdi
	jmp print_int
.Lemit_float:
	movq (%rbx), %rdi
	jmp print_float
.Lemit_char:
	movq (%rbx), %rdi
	call print_char
	jmp print_newline
.Lemit_str:
	pushq %r12
	pushq %r13
	movq (%rbx), %r12
	xorl %r13d, %r13d
.Lemit_str_loop:
	cmpq (%r12), %r13
	jae .Lemit_str_done
	movq %r13, %rax
	shlq $4, %rax
	movq 16(%r12,%rax), %rdi
	call print_char
	incq %r13
	jmp .Lemit_str_loop
.Lemit_str_done:
	popq %r13
	popq %r12
	jmp print_newline
print_newline:
	subq $16, %rsp
	movb $10, (%rsp)
	movq %rsp, %rsi
	movl $1, %edx
	movl $1, %edi
	movl $1, %eax
	syscall
	addq $16, %rsp
	ret
# print_char: %rdi = code point, UTF-8 to stdout. Keeps %rbx.
print_char:
	subq $16, %rsp
	movq %rdi, %rax
	cmpq $128, %rax
	jl .Lpchar_1
	cmpq $2048, %rax
	jl .Lpchar_2
	cmpq $65536, %rax
	jl .Lpchar_3
	movq %rax, %rcx
	shrq $18, %rcx
	addq $240, %rcx
	movb %cl, (%rsp)
	movq %rax, %rcx
	shrq $12, %rcx
	andq $63, %rcx
	addq $128, %rcx
	movb %cl, 1(%rsp)
	movq %rax, %rcx
	shrq $6, %rcx
	andq $63, %rcx
	addq $128, %rcx
	movb %cl, 2(%rsp)
	movq %rax, %rcx
	andq $63, %rcx
	addq $128, %rcx
	movb %cl, 3(%rsp)
	movl $4, %edx
	jmp .Lpchar_write
.Lpchar_3:
	movq %rax, %rcx
	shrq $12, %rcx
	addq $224, %rcx
	movb %cl, (%rsp)
	movq %rax, %rcx
	shrq $6, %rcx
	andq $63, %rcx
	addq $128, %rcx
	movb %cl, 1(%rsp)
	movq %rax, %rcx
	andq $63, %rcx
	addq $128, %rcx
	movb %cl, 2(%rsp)
	movl $3, %edx
	jmp .Lpchar_write
.Lpchar_2:
	movq %rax, %rcx
	shrq $6, %rcx
	addq $192, %rcx
	movb %cl, (%rsp)
	movq %rax, %rcx
	andq $63, %rcx
	addq $128, %rcx
	movb %cl, 1(%rsp)
	movl $2, %edx
	jmp .Lpchar_write
.Lpchar_1:
	movb %al, (%rsp)
	movl $1, %edx
.Lpchar_write:
	movq %rsp, %rsi
	movl $1, %edi
	movl $1, %eax
	syscall
	addq $16, %rsp
	ret
# print_float: %rdi = f64 bits. Fixed 6 decimals, rounded;
# |v| >= 9e12 writes nothing (named bound of this device).
print_float:
	pushq %r12
	pushq %r13
	movq %rdi, %xmm0
	movq %rdi, %rax
	shrq $63, %rax
	movq %rax, %r12
	movabsq $9223372036854775807, %rax
	andq %rdi, %rax
	movq %rax, %xmm0
	movsd float_9e12(%rip), %xmm1
	comisd %xmm1, %xmm0
	jae .Lpfloat_done
	mulsd float_1e6(%rip), %xmm0
	addsd float_half(%rip), %xmm0
	cvttsd2siq %xmm0, %rax
	movq %rax, %r13
	testq %r12, %r12
	jz .Lpfloat_int
	subq $16, %rsp
	movb $45, (%rsp)
	movq %rsp, %rsi
	movl $1, %edx
	movl $1, %edi
	movl $1, %eax
	syscall
	addq $16, %rsp
.Lpfloat_int:
	movq %r13, %rax
	xorl %edx, %edx
	movq $1000000, %rcx
	divq %rcx
	movq %rdx, %r13
	movq %rax, %rdi
	call print_uint
	subq $16, %rsp
	movb $46, (%rsp)
	movq %rsp, %rsi
	movl $1, %edx
	movl $1, %edi
	movl $1, %eax
	syscall
	addq $16, %rsp
	movq $100000, %r12
.Lpfloat_frac:
	testq %r12, %r12
	jz .Lpfloat_nl
	movq %r13, %rax
	xorl %edx, %edx
	divq %r12
	movq %rdx, %r13
	addq $48, %rax
	subq $16, %rsp
	movb %al, (%rsp)
	movq %rsp, %rsi
	movl $1, %edx
	movl $1, %edi
	movl $1, %eax
	syscall
	addq $16, %rsp
	movq %r12, %rax
	xorl %edx, %edx
	movq $10, %rcx
	divq %rcx
	movq %rax, %r12
	jmp .Lpfloat_frac
.Lpfloat_nl:
	call print_newline
.Lpfloat_done:
	popq %r13
	popq %r12
	ret
# print_uint: %rdi unsigned decimal, no newline. Keeps %rbx.
print_uint:
	subq $40, %rsp
	movq %rdi, %rax
	leaq 40(%rsp), %rcx
	movq $10, %r9
.Lpuint_loop:
	xorl %edx, %edx
	divq %r9
	addb $48, %dl
	decq %rcx
	movb %dl, (%rcx)
	testq %rax, %rax
	jnz .Lpuint_loop
	leaq 40(%rsp), %rdx
	subq %rcx, %rdx
	movq %rcx, %rsi
	movl $1, %edi
	movl $1, %eax
	syscall
	addq $40, %rsp
	ret
# print_int: %rdi signed decimal + newline, write(1). Keeps %rbx.
print_int:
	subq $40, %rsp
	movq %rdi, %rax
	leaq 39(%rsp), %rcx
	movb $10, (%rcx)
	xorl %r8d, %r8d
	testq %rax, %rax
	jns .Lprint_digits
	negq %rax
	movl $1, %r8d
.Lprint_digits:
	movq $10, %r9
.Lprint_loop:
	xorl %edx, %edx
	divq %r9
	addb $48, %dl
	decq %rcx
	movb %dl, (%rcx)
	testq %rax, %rax
	jnz .Lprint_loop
	testl %r8d, %r8d
	jz .Lprint_write
	decq %rcx
	movb $45, (%rcx)
.Lprint_write:
	leaq 40(%rsp), %rdx
	subq %rcx, %rdx
	movq %rcx, %rsi
	movl $1, %edi
	movl $1, %eax
	syscall
	addq $40, %rsp
	ret
# ---- function values (2026-12-24 capture slice) ----
# Tag 8 = Fn, tag 9 = Addr. Both carry an object
# [len, code cell, bound cells...] with len = 1 + bound;
# the code cell is an Int code id into fn_table (entry:
# code ptr, arity, captures, kind, seatMask; kinds 0 plain,
# 1 pattern, 2 seats, 3 compose, 4 pf, 5 fold, 6 map,
# 7 range, 8 identity). Bound cells are captures first,
# then partially applied arguments.
# closure_new: %edi = code id, %esi = capture count.
# Pop the captures, push the Fn cell.
closure_new:
	pushq %r12
	pushq %r13
	pushq %r14
	movl %edi, %r12d
	movl %esi, %r13d
	leaq 2(%r13), %rdi
	shlq $4, %rdi
	call alloc
	movq %rax, %r14
	leaq 1(%r13), %rax
	movq %rax, (%r14)
	movq %r12, 16(%r14)
	movq $1, 24(%r14)
	xorl %ecx, %ecx
.Lclosure_loop:
	cmpq %r13, %rcx
	jae .Lclosure_done
	movq %r13, %rax
	subq %rcx, %rax
	decq %rax
	shlq $4, %rax
	movq (%rbx,%rax), %rdx
	movq 8(%rbx,%rax), %rsi
	movq %rcx, %rax
	incq %rax
	shlq $4, %rax
	movq %rdx, 16(%r14,%rax)
	movq %rsi, 24(%r14,%rax)
	incq %rcx
	jmp .Lclosure_loop
.Lclosure_done:
	movq %r13, %rax
	shlq $4, %rax
	addq %rax, %rbx
	subq $16, %rbx
	movq %r14, (%rbx)
	movq $8, 8(%rbx)
	popq %r14
	popq %r13
	popq %r12
	ret
# fn_info: %rdi = closure object -> %rax = fn_table entry.
fn_info:
	movq 16(%rdi), %rax
	movq %rax, %rcx
	shlq $3, %rax
	shlq $5, %rcx
	addq %rcx, %rax
	leaq fn_table(%rip), %rcx
	addq %rcx, %rax
	ret
# has_open_mouth: %rdi = cell ptr -> %rax 1/0.
has_open_mouth:
	cmpq $8, 8(%rdi)
	jne .Lhom_no
	pushq %r12
	movq (%rdi), %r12
	movq %r12, %rdi
	call fn_info
	movq (%r12), %rcx
	decq %rcx
	movq 8(%rax), %rdx
	addq 16(%rax), %rdx
	cmpq %rdx, %rcx
	jae .Lhom_no2
	movl $1, %eax
	popq %r12
	ret
.Lhom_no2:
	xorl %eax, %eax
	popq %r12
	ret
.Lhom_no:
	xorl %eax, %eax
	ret
# list_append: %edi = spread flag. Stack acc(list), item
# -> acc'. A !_ item drops; a spreading sequence melts in.
list_append:
	pushq %r12
	pushq %r13
	pushq %r14
	pushq %r15
	subq $64, %rsp
	movl %edi, 16(%rsp)
	movq (%rbx), %rax
	movq %rax, 0(%rsp)
	movq %rax, 24(%rsp)
	movq $0, 32(%rsp)
	cmpq $11, 8(%rbx)
	jne .Lappend_item_ready
	movq 8(%rax), %rcx
	movq %rcx, 24(%rsp)
	movq 16(%rax), %rcx
	movq %rcx, 32(%rsp)
.Lappend_item_ready:
	movq 8(%rbx), %rax
	movq %rax, 8(%rsp)
	movq 16(%rbx), %r12
	movq %r12, 40(%rsp)
	movq $0, 48(%rsp)
	cmpq $11, 24(%rbx)
	jne .Lappend_acc_ready
	movq 8(%r12), %rax
	movq %rax, 40(%rsp)
	movq 16(%r12), %rax
	movq %rax, 48(%rsp)
.Lappend_acc_ready:
	movq (%r12), %r13
	xorl %r14d, %r14d
	cmpq $0, 8(%rsp)
	je .Lappend_build
	cmpl $0, 16(%rsp)
	je .Lappend_one
	cmpq $2, 8(%rsp)
	je .Lappend_count_go
	cmpq $4, 8(%rsp)
	je .Lappend_count_go
	cmpq $11, 8(%rsp)
	jne .Lappend_one
	movq 0(%rsp), %rax
	cmpq $2, 24(%rax)
	je .Lappend_count_go
	cmpq $4, 24(%rax)
	jne .Lappend_one
.Lappend_count_go:
	movq 0(%rsp), %rax
	movq (%rax), %rcx
	xorl %edx, %edx
.Lappend_count:
	cmpq %rcx, %rdx
	jae .Lappend_build
	movq %rdx, %rax
	addq 32(%rsp), %rax
	shlq $4, %rax
	movq 24(%rsp), %rsi
	cmpq $0, 24(%rsi,%rax)
	je .Lappend_count_next
	incq %r14
.Lappend_count_next:
	incq %rdx
	jmp .Lappend_count
.Lappend_one:
	movl $1, %r14d
.Lappend_build:
	leaq 1(%r13,%r14), %rdi
	shlq $4, %rdi
	call alloc
	movq %rax, %r15
	movq %r13, %rax
	addq %r14, %rax
	movq %rax, (%r15)
	xorl %ecx, %ecx
.Lappend_copy:
	cmpq %r13, %rcx
	jae .Lappend_fill
	movq %rcx, %rax
	addq 48(%rsp), %rax
	shlq $4, %rax
	movq 40(%rsp), %rsi
	movq 16(%rsi,%rax), %rdx
	movq 24(%rsi,%rax), %rsi
	movq %rcx, %rax
	shlq $4, %rax
	movq %rdx, 16(%r15,%rax)
	movq %rsi, 24(%r15,%rax)
	incq %rcx
	jmp .Lappend_copy
.Lappend_fill:
	cmpq $0, 8(%rsp)
	je .Lappend_done
	cmpl $0, 16(%rsp)
	je .Lappend_single
	cmpq $2, 8(%rsp)
	je .Lappend_spread_go
	cmpq $4, 8(%rsp)
	je .Lappend_spread_go
	cmpq $11, 8(%rsp)
	jne .Lappend_single
	movq 0(%rsp), %rax
	cmpq $2, 24(%rax)
	je .Lappend_spread_go
	cmpq $4, 24(%rax)
	jne .Lappend_single
.Lappend_spread_go:
	movq 0(%rsp), %rax
	movq (%rax), %r14
	xorl %ecx, %ecx
.Lappend_spread:
	cmpq %r14, %rcx
	jae .Lappend_done
	movq %rcx, %rax
	addq 32(%rsp), %rax
	shlq $4, %rax
	movq 24(%rsp), %rsi
	cmpq $0, 24(%rsi,%rax)
	je .Lappend_spread_next
	movq 16(%rsi,%rax), %rdx
	movq 24(%rsi,%rax), %rsi
	movq %r13, %rax
	shlq $4, %rax
	movq %rdx, 16(%r15,%rax)
	movq %rsi, 24(%r15,%rax)
	incq %r13
.Lappend_spread_next:
	incq %rcx
	jmp .Lappend_spread
.Lappend_single:
	movq %r13, %rax
	shlq $4, %rax
	movq 0(%rsp), %rdx
	movq 8(%rsp), %rsi
	movq %rdx, 16(%r15,%rax)
	movq %rsi, 24(%r15,%rax)
.Lappend_done:
	addq $32, %rbx
	subq $16, %rbx
	movq %r15, (%rbx)
	movq $2, 8(%rbx)
	addq $64, %rsp
	popq %r15
	popq %r14
	popq %r13
	popq %r12
	ret
# rowfinish_cell: %edi = vessel flag. Top acc list -> the
# row's value in place: !_ drops, a bare row drops a
# leftover open mouth beside a value, one standing cell
# stands alone, none is !_.
rowfinish_cell:
	pushq %r12
	pushq %r13
	pushq %r14
	pushq %r15
	subq $32, %rsp
	movl %edi, 0(%rsp)
	movq (%rbx), %r12
	movq (%r12), %r13
	movq $0, 8(%rsp)
	xorl %r14d, %r14d
.Lfinish_scan:
	cmpq %r13, %r14
	jae .Lfinish_count
	movq %r14, %rax
	shlq $4, %rax
	cmpq $0, 24(%r12,%rax)
	je .Lfinish_scan_next
	cmpq $8, 24(%r12,%rax)
	je .Lfinish_scan_next
	movq $1, 8(%rsp)
.Lfinish_scan_next:
	incq %r14
	jmp .Lfinish_scan
.Lfinish_count:
	xorl %r15d, %r15d
	xorl %r14d, %r14d
.Lfinish_count_loop:
	cmpq %r13, %r14
	jae .Lfinish_build
	movq %r14, %rax
	shlq $4, %rax
	cmpq $0, 24(%r12,%rax)
	je .Lfinish_count_next
	cmpl $0, 0(%rsp)
	jne .Lfinish_count_take
	cmpq $0, 8(%rsp)
	je .Lfinish_count_take
	leaq 16(%r12,%rax), %rdi
	call has_open_mouth
	testq %rax, %rax
	jnz .Lfinish_count_next
.Lfinish_count_take:
	incq %r15
.Lfinish_count_next:
	incq %r14
	jmp .Lfinish_count_loop
.Lfinish_build:
	testq %r15, %r15
	jz .Lfinish_void
	cmpq $1, %r15
	jne .Lfinish_list
	cmpl $2, 0(%rsp)
	je .Lfinish_list
	cmpl $3, 0(%rsp)
	jne .Lfinish_single
# Flag 3: keep the outer vessel when the one standing
# term is itself a vessel (list/str/struct/range/view:
# tags 2/4/6/7/11, an address+length seat).
	xorl %r14d, %r14d
.Lfinish_elem_scan:
	cmpq %r13, %r14
	jae .Lfinish_single
	movq %r14, %rax
	shlq $4, %rax
	movq 24(%r12,%rax), %rax
	testq %rax, %rax
	jz .Lfinish_elem_next
	cmpq $2, %rax
	je .Lfinish_list
	cmpq $4, %rax
	je .Lfinish_list
	cmpq $6, %rax
	je .Lfinish_list
	cmpq $7, %rax
	je .Lfinish_list
	cmpq $11, %rax
	je .Lfinish_list
	jmp .Lfinish_single
.Lfinish_elem_next:
	incq %r14
	jmp .Lfinish_elem_scan
.Lfinish_list:
	leaq 1(%r15), %rdi
	shlq $4, %rdi
	call alloc
	movq %rax, 16(%rsp)
	movq %r15, (%rax)
	xorl %r15d, %r15d
	xorl %r14d, %r14d
.Lfinish_fill:
	cmpq %r13, %r14
	jae .Lfinish_list_done
	movq %r14, %rax
	shlq $4, %rax
	cmpq $0, 24(%r12,%rax)
	je .Lfinish_fill_next
	cmpl $0, 0(%rsp)
	jne .Lfinish_fill_take
	cmpq $0, 8(%rsp)
	je .Lfinish_fill_take
	leaq 16(%r12,%rax), %rdi
	call has_open_mouth
	testq %rax, %rax
	jnz .Lfinish_fill_next
.Lfinish_fill_take:
	movq %r14, %rax
	shlq $4, %rax
	movq 16(%r12,%rax), %rdx
	movq 24(%r12,%rax), %rsi
	movq %r15, %rax
	shlq $4, %rax
	movq 16(%rsp), %rcx
	movq %rdx, 16(%rcx,%rax)
	movq %rsi, 24(%rcx,%rax)
	incq %r15
.Lfinish_fill_next:
	incq %r14
	jmp .Lfinish_fill
.Lfinish_list_done:
	movq 16(%rsp), %rax
	movq %rax, (%rbx)
	movq $2, 8(%rbx)
	jmp .Lfinish_ret
.Lfinish_single:
	xorl %r14d, %r14d
.Lfinish_single_loop:
	movq %r14, %rax
	shlq $4, %rax
	cmpq $0, 24(%r12,%rax)
	je .Lfinish_single_next
	cmpl $0, 0(%rsp)
	jne .Lfinish_single_take
	cmpq $0, 8(%rsp)
	je .Lfinish_single_take
	leaq 16(%r12,%rax), %rdi
	call has_open_mouth
	testq %rax, %rax
	jnz .Lfinish_single_next
.Lfinish_single_take:
	movq %r14, %rax
	shlq $4, %rax
	movq 16(%r12,%rax), %rdx
	movq 24(%r12,%rax), %rsi
	movq %rdx, (%rbx)
	movq %rsi, 8(%rbx)
	jmp .Lfinish_ret
.Lfinish_single_next:
	incq %r14
	jmp .Lfinish_single_loop
.Lfinish_void:
	movq $0, (%rbx)
	movq $0, 8(%rbx)
.Lfinish_ret:
	addq $32, %rsp
	popq %r15
	popq %r14
	popq %r13
	popq %r12
	ret
# rowfinish_owned_cell: top cell is a loop vessel this
# helper's caller born and owns alone (loop-vessel-return:
# map/product accumulator, capacity already allocated, no
# alias, nothing stored into it but its own turns). The
# flag-0 row finish in place: !_ drops, a leftover open
# mouth beside a value drops, one standing cell stands
# alone, none is !_, two or more stand as this same
# vessel with its length set to the kept count. The
# compaction writes kept cell w only after reading cell
# i >= w, so no unread cell is overwritten.
rowfinish_owned_cell:
	pushq %r12
	pushq %r13
	pushq %r14
	pushq %r15
	subq $16, %rsp
	movq (%rbx), %r12
	movq (%r12), %r13
	movq $0, 0(%rsp)
	xorl %r14d, %r14d
.Lfinish_owned_scan:
	cmpq %r13, %r14
	jae .Lfinish_owned_compact
	movq %r14, %rax
	shlq $4, %rax
	cmpq $0, 24(%r12,%rax)
	je .Lfinish_owned_scan_next
	cmpq $8, 24(%r12,%rax)
	je .Lfinish_owned_scan_next
	movq $1, 0(%rsp)
.Lfinish_owned_scan_next:
	incq %r14
	jmp .Lfinish_owned_scan
.Lfinish_owned_compact:
	xorl %r15d, %r15d
	xorl %r14d, %r14d
.Lfinish_owned_loop:
	cmpq %r13, %r14
	jae .Lfinish_owned_done
	movq %r14, %rax
	shlq $4, %rax
	cmpq $0, 24(%r12,%rax)
	je .Lfinish_owned_next
	cmpq $0, 0(%rsp)
	je .Lfinish_owned_take
	cmpq $8, 24(%r12,%rax)
	jne .Lfinish_owned_take
	leaq 16(%r12,%rax), %rdi
	call has_open_mouth
	testq %rax, %rax
	jnz .Lfinish_owned_next
.Lfinish_owned_take:
	movq %r14, %rax
	shlq $4, %rax
	movq 16(%r12,%rax), %rdx
	movq 24(%r12,%rax), %rsi
	movq %r15, %rax
	shlq $4, %rax
	movq %rdx, 16(%r12,%rax)
	movq %rsi, 24(%r12,%rax)
	incq %r15
.Lfinish_owned_next:
	incq %r14
	jmp .Lfinish_owned_loop
.Lfinish_owned_done:
	testq %r15, %r15
	jz .Lfinish_owned_void
	cmpq $1, %r15
	je .Lfinish_owned_single
	movq %r15, (%r12)
	movq %r12, (%rbx)
	movq $2, 8(%rbx)
	jmp .Lfinish_owned_ret
.Lfinish_owned_single:
	movq 16(%r12), %rax
	movq 24(%r12), %rcx
	movq %rax, (%rbx)
	movq %rcx, 8(%rbx)
	jmp .Lfinish_owned_ret
.Lfinish_owned_void:
	movq $0, (%rbx)
	movq $0, 8(%rbx)
.Lfinish_owned_ret:
	addq $16, %rsp
	popq %r15
	popq %r14
	popq %r13
	popq %r12
	ret
# nil_push: push an empty list cell (row accumulator).
nil_push:
	movl $16, %edi
	call alloc
	movq $0, (%rax)
	subq $16, %rbx
	movq %rax, (%rbx)
	movq $2, 8(%rbx)
	ret
# cell_push: %rdi/%rsi = payload/tag. Push one cell.
cell_push:
	subq $16, %rbx
	movq %rdi, (%rbx)
	movq %rsi, 8(%rbx)
	ret
# apply_cell: %edi = mode (0 whole, 1 written vessel,
# 2 force). Stack fn, arg -> result. A !_ argument binds
# nothing, a !_ head lets the argument stand, a non-function
# head stacks surplus, a spreading vessel feeds mouth by
# mouth, a partial binds one more cell, a full mouth row
# calls through fn_table.
apply_cell:
	pushq %r12
	pushq %r13
	pushq %r14
	pushq %r15
	pushq %rbp
	subq $112, %rsp
	movl %edi, 0(%rsp)
	movq (%rbx), %rax
	movq %rax, 8(%rsp)
	movq 8(%rbx), %rax
	movq %rax, 16(%rsp)
	movq 16(%rbx), %rax
	movq %rax, 24(%rsp)
	movq 24(%rbx), %rax
	movq %rax, 32(%rsp)
	addq $32, %rbx
	cmpq $0, 16(%rsp)
	je .Lapply_fn_stands
	cmpq $0, 32(%rsp)
	je .Lapply_arg_stands
	cmpq $8, 32(%rsp)
	jne .Lapply_surplus
	movq 24(%rsp), %r12
	movq %r12, %rdi
	call fn_info
	movq %rax, %r13
	movq (%r12), %r14
	decq %r14
	# spreading vessel?
	cmpl $0, 0(%rsp)
	je .Lapply_bind
	cmpq $2, 16(%rsp)
	je .Lapply_spread_check
	cmpq $11, 16(%rsp)
	jne .Lapply_bind
	movq 8(%rsp), %rax
	cmpq $2, 24(%rax)
	jne .Lapply_bind
.Lapply_spread_check:
	cmpq 16(%r13), %r14
	jne .Lapply_bind
	cmpq $2, 24(%r13)
	je .Lapply_spread_seats
	cmpq $7, 24(%r13)
	je .Lapply_spread
	cmpq $0, 24(%r13)
	jne .Lapply_bind
	cmpq $1, 8(%r13)
	jbe .Lapply_bind
	jmp .Lapply_spread
.Lapply_spread_seats:
	cmpq $1, 8(%r13)
	jbe .Lapply_bind
	movq 32(%r13), %rax
	andq $1, %rax
	jnz .Lapply_bind
.Lapply_spread:
	movq 24(%rsp), %rax
	movq %rax, 40(%rsp)
	movq 32(%rsp), %rax
	movq %rax, 48(%rsp)
	movq $0, 56(%rsp)
	movq $0, 88(%rsp)
	cmpq $11, 16(%rsp)
	jne .Lapply_spread_loop
	movq 8(%rsp), %rax
	movq 16(%rax), %rax
	movq %rax, 88(%rsp)
	movq 8(%rsp), %rax
	movq 8(%rax), %rax
	movq %rax, 96(%rsp)
	jmp .Lapply_spread_loop
.Lapply_spread_loop:
	movq 8(%rsp), %rax
	movq (%rax), %rcx
	cmpq %rcx, 56(%rsp)
	jae .Lapply_cur_done
	movq 56(%rsp), %rax
	addq 88(%rsp), %rax
	shlq $4, %rax
	movq 8(%rsp), %rcx
	cmpq $11, 16(%rsp)
	jne .Lapply_spread_present
	movq 96(%rsp), %rcx
.Lapply_spread_present:
	cmpq $0, 24(%rcx,%rax)
	je .Lapply_spread_next
	leaq 40(%rsp), %rdi
	call has_open_mouth
	testq %rax, %rax
	jz .Lapply_spread_surplus
	movq 40(%rsp), %rdi
	movq 48(%rsp), %rsi
	call cell_push
	movq 56(%rsp), %rax
	addq 88(%rsp), %rax
	shlq $4, %rax
	movq 8(%rsp), %rcx
	cmpq $11, 16(%rsp)
	jne .Lapply_spread_elem
	movq 96(%rsp), %rcx
.Lapply_spread_elem:
	movq 16(%rcx,%rax), %rdi
	movq 24(%rcx,%rax), %rsi
	call cell_push
	xorl %edi, %edi
	call apply_cell
	movq (%rbx), %rax
	movq %rax, 40(%rsp)
	movq 8(%rbx), %rax
	movq %rax, 48(%rsp)
	addq $16, %rbx
.Lapply_spread_next:
	incq 56(%rsp)
	jmp .Lapply_spread_loop
.Lapply_cur_done:
	movq 40(%rsp), %rax
	movq %rax, 72(%rsp)
	movq 48(%rsp), %rax
	movq %rax, 80(%rsp)
	jmp .Lapply_done
.Lapply_spread_surplus:
	call nil_push
	movq 40(%rsp), %rdi
	movq 48(%rsp), %rsi
	call cell_push
	movl $1, %edi
	call list_append
.Lapply_surplus_rest:
	movq 8(%rsp), %rax
	movq (%rax), %rcx
	cmpq %rcx, 56(%rsp)
	jae .Lapply_surplus_finish
	movq 56(%rsp), %rax
	addq 88(%rsp), %rax
	shlq $4, %rax
	movq 8(%rsp), %rcx
	cmpq $11, 16(%rsp)
	jne .Lapply_surplus_elem
	movq 96(%rsp), %rcx
.Lapply_surplus_elem:
	movq 16(%rcx,%rax), %rdi
	movq 24(%rcx,%rax), %rsi
	call cell_push
	xorl %edi, %edi
	call list_append
	incq 56(%rsp)
	jmp .Lapply_surplus_rest
.Lapply_surplus_finish:
	xorl %edi, %edi
	call rowfinish_cell
	movq (%rbx), %rax
	movq %rax, 72(%rsp)
	movq 8(%rbx), %rax
	movq %rax, 80(%rsp)
	addq $16, %rbx
	jmp .Lapply_done
.Lapply_bind:
	movq %r14, %rax
	incq %rax
	movq 8(%r13), %rcx
	addq 16(%r13), %rcx
	cmpq %rcx, %rax
	jae .Lapply_call
	# partial: copy the closure object, append the argument
	movq (%r12), %rax
	leaq 2(%rax), %rdi
	shlq $4, %rdi
	call alloc
	movq %rax, %r15
	movq (%r12), %rcx
	incq %rcx
	movq %rcx, (%r15)
	movq (%r12), %r14
	xorl %ecx, %ecx
.Lapply_partial_copy:
	cmpq %r14, %rcx
	jae .Lapply_partial_arg
	movq %rcx, %rax
	shlq $4, %rax
	movq 16(%r12,%rax), %rdx
	movq 24(%r12,%rax), %rsi
	movq %rdx, 16(%r15,%rax)
	movq %rsi, 24(%r15,%rax)
	incq %rcx
	jmp .Lapply_partial_copy
.Lapply_partial_arg:
	movq %r14, %rax
	shlq $4, %rax
	movq 8(%rsp), %rdx
	movq 16(%rsp), %rsi
	movq %rdx, 16(%r15,%rax)
	movq %rsi, 24(%r15,%rax)
	movq %r15, 72(%rsp)
	movq $8, 80(%rsp)
	jmp .Lapply_done
.Lapply_call:
	xorl %r15d, %r15d
.Lapply_call_loop:
	cmpq %r14, %r15
	jae .Lapply_call_arg
	movq %r15, %rax
	incq %rax
	shlq $4, %rax
	movq 16(%r12,%rax), %rdi
	movq 24(%r12,%rax), %rsi
	call cell_push
	incq %r15
	jmp .Lapply_call_loop
.Lapply_call_arg:
	movq 8(%rsp), %rdi
	movq 16(%rsp), %rsi
	call cell_push
	movq (%r13), %rax
	call *%rax
	movq (%rbx), %rax
	movq %rax, 72(%rsp)
	movq 8(%rbx), %rax
	movq %rax, 80(%rsp)
	addq $16, %rbx
	jmp .Lapply_done
.Lapply_surplus:
	call nil_push
	movq 24(%rsp), %rdi
	movq 32(%rsp), %rsi
	call cell_push
	movl $1, %edi
	call list_append
	movq 8(%rsp), %rdi
	movq 16(%rsp), %rsi
	call cell_push
	movl $1, %edi
	call list_append
.Lapply_surplus_done:
	xorl %edi, %edi
	call rowfinish_cell
	movq (%rbx), %rax
	movq %rax, 72(%rsp)
	movq 8(%rbx), %rax
	movq %rax, 80(%rsp)
	addq $16, %rbx
	jmp .Lapply_done
.Lapply_fn_stands:
	movq 24(%rsp), %rax
	movq %rax, 72(%rsp)
	movq 32(%rsp), %rax
	movq %rax, 80(%rsp)
	jmp .Lapply_done
.Lapply_arg_stands:
	movq 8(%rsp), %rax
	movq %rax, 72(%rsp)
	movq 16(%rsp), %rax
	movq %rax, 80(%rsp)
.Lapply_done:
	movq 72(%rsp), %rdi
	movq 80(%rsp), %rsi
	call cell_push
	addq $112, %rsp
	popq %rbp
	popq %r15
	popq %r14
	popq %r13
	popq %r12
	ret
# rowstep_cell: %edi = packed (vessel|bracket<<1|spread<<2
# |mode<<3). Stack acc, item -> acc'.
rowstep_cell:
	pushq %r12
	pushq %r13
	pushq %r14
	pushq %r15
	subq $48, %rsp
	movq %rdi, 0(%rsp)
	movq (%rbx), %rax
	movq %rax, 8(%rsp)
	movq 8(%rbx), %rax
	movq %rax, 16(%rsp)
	movq 16(%rbx), %rax
	movq %rax, 24(%rsp)
	movq 24(%rbx), %rax
	movq %rax, 32(%rsp)
	addq $32, %rbx
	cmpq $0, 16(%rsp)
	je .Lrowstep_acc_stands
	movq 24(%rsp), %r12
	movq (%r12), %r13
	testq %r13, %r13
	jz .Lrowstep_append
	movq %r13, %rax
	decq %rax
	shlq $4, %rax
	leaq 16(%r12,%rax), %rdi
	call has_open_mouth
	testq %rax, %rax
	jz .Lrowstep_append
	# rest accumulator without the open mouth:
	# loop-vessel-return -- capacity acc length - 1 is
	# known here and the rest vessel is born in this
	# helper, so allocate it once and write each rest
	# cell into it in place (!_ rest cells drop, as
	# list_append dropped them); the applied result's
	# append below still copies once.
	movq %r13, %rdi
	shlq $4, %rdi
	call alloc
	movq %rax, %r15
	movq $0, (%r15)
	subq $16, %rbx
	movq %r15, (%rbx)
	movq $2, 8(%rbx)
	xorl %r14d, %r14d
.Lrowstep_rest:
	movq %r13, %rax
	decq %rax
	cmpq %rax, %r14
	jae .Lrowstep_apply
	movq %r14, %rax
	shlq $4, %rax
	cmpq $0, 24(%r12,%rax)
	je .Lrowstep_rest_next
	movq 16(%r12,%rax), %rdx
	movq 24(%r12,%rax), %rsi
	movq (%r15), %rax
	movq %rax, %rcx
	shlq $4, %rcx
	movq %rdx, 16(%r15,%rcx)
	movq %rsi, 24(%r15,%rcx)
	incq %rax
	movq %rax, (%r15)
.Lrowstep_rest_next:
	incq %r14
	jmp .Lrowstep_rest
.Lrowstep_apply:
	movq %r13, %rax
	decq %rax
	shlq $4, %rax
	movq 16(%r12,%rax), %rdi
	movq 24(%r12,%rax), %rsi
	call cell_push
	movq 8(%rsp), %rdi
	movq 16(%rsp), %rsi
	call cell_push
	movq 0(%rsp), %rdi
	shrq $3, %rdi
	call apply_cell
	cmpq $0, 8(%rbx)
	je .Lrowstep_drop_result
	movl 0(%rsp), %edi
	andq $1, %rdi
	xorq $1, %rdi
	call list_append
	jmp .Lrowstep_ret
.Lrowstep_drop_result:
	addq $16, %rbx
	jmp .Lrowstep_ret
.Lrowstep_append:
	movq 24(%rsp), %rdi
	movq 32(%rsp), %rsi
	call cell_push
	movq 8(%rsp), %rdi
	movq 16(%rsp), %rsi
	call cell_push
	movq 0(%rsp), %rdi
	movq %rdi, %rax
	andq $4, %rax
	jnz .Lrowstep_spread
	movq %rdi, %rax
	andq $1, %rax
	jnz .Lrowstep_whole
.Lrowstep_spread:
	movl $1, %edi
	call list_append
	jmp .Lrowstep_ret
.Lrowstep_whole:
	xorl %edi, %edi
	call list_append
	jmp .Lrowstep_ret
.Lrowstep_acc_stands:
	movq 24(%rsp), %rdi
	movq 32(%rsp), %rsi
	call cell_push
.Lrowstep_ret:
	addq $48, %rsp
	popq %r15
	popq %r14
	popq %r13
	popq %r12
	ret
# mapapply_cell: stack fn, arg -> mapped row. Items are a
# sequence's cells, a string's chars, or the single value;
# !_ answers drop. loop-vessel-return: the accumulator is
# born here at the item count's capacity and each present
# answer is written into it in place, the same vessel
# returned to the next turn; the finish compacts it in
# place. The fn cell is copied per item and the arg
# vessel is only read, as before.
mapapply_cell:
	pushq %r12
	pushq %r13
	pushq %r14
	pushq %r15
	subq $80, %rsp
	movq (%rbx), %rax
	movq %rax, 8(%rsp)
	movq 8(%rbx), %rax
	movq %rax, 16(%rsp)
	movq 16(%rbx), %rax
	movq %rax, 24(%rsp)
	movq 24(%rbx), %rax
	movq %rax, 32(%rsp)
	addq $32, %rbx
	movq $0, 40(%rsp)
	movq $0, 56(%rsp)
	cmpq $11, 16(%rsp)
	je .Lmap_view
	cmpq $2, 16(%rsp)
	je .Lmap_seq
	cmpq $4, 16(%rsp)
	je .Lmap_seq
	movq $1, 48(%rsp)
	jmp .Lmap_buffer
.Lmap_view:
	movq 8(%rsp), %rax
	movq 16(%rax), %rcx
	movq %rcx, 56(%rsp)
.Lmap_seq:
	movq 8(%rsp), %rax
	movq (%rax), %rax
	movq %rax, 48(%rsp)
.Lmap_buffer:
	movq 48(%rsp), %rdi
	incq %rdi
	shlq $4, %rdi
	call alloc
	movq %rax, 64(%rsp)
	movq $0, (%rax)
	subq $16, %rbx
	movq %rax, (%rbx)
	movq $2, 8(%rbx)
.Lmap_loop:
	movq 40(%rsp), %rax
	cmpq 48(%rsp), %rax
	jae .Lmap_done
	movq 24(%rsp), %rdi
	movq 32(%rsp), %rsi
	call cell_push
	cmpq $11, 16(%rsp)
	je .Lmap_item_seq
	cmpq $2, 16(%rsp)
	je .Lmap_item_seq
	cmpq $4, 16(%rsp)
	je .Lmap_item_seq
	movq 8(%rsp), %rdi
	movq 16(%rsp), %rsi
	call cell_push
	jmp .Lmap_apply
.Lmap_item_seq:
	movq 40(%rsp), %rax
	addq 56(%rsp), %rax
	shlq $4, %rax
	movq 8(%rsp), %rcx
	cmpq $11, 16(%rsp)
	jne .Lmap_item_go
	movq 8(%rcx), %rcx
.Lmap_item_go:
	movq 16(%rcx,%rax), %rdi
	movq 24(%rcx,%rax), %rsi
	call cell_push
.Lmap_apply:
	movl $2, %edi
	call apply_cell
	cmpq $0, 8(%rbx)
	je .Lmap_drop
	movq 64(%rsp), %rcx
	movq (%rcx), %rax
	movq %rax, %rdx
	shlq $4, %rdx
	movq (%rbx), %rsi
	movq %rsi, 16(%rcx,%rdx)
	movq 8(%rbx), %rsi
	movq %rsi, 24(%rcx,%rdx)
	incq %rax
	movq %rax, (%rcx)
.Lmap_drop:
	addq $16, %rbx
.Lmap_next:
	incq 40(%rsp)
	jmp .Lmap_loop
.Lmap_done:
	call rowfinish_owned_cell
	addq $80, %rsp
	popq %r15
	popq %r14
	popq %r13
	popq %r12
	ret
# foldop_int_cell (snir-typed-foldop-int): %edi = fold op
# (0 + 1 - 2 *), top cell seated [Int ~Int] -> MaybeInt in
# place (empty vessel is !_). The seat carries present
# Int elements, so the loop reads payloads only, stride
# 16, wrapping i64, zero calls per element (the Cell
# helper below spends cell_push x2 + arith_cell). One
# lodging guard stands: a tag other than list (2) / view
# (11 over a list base) is outside the seat's lodging and
# falls back to foldop_cell with the input cell and %edi
# untouched, keeping the Cell survival reading for a
# caller outside the pin contract.
foldop_int_cell:
	cmpq $2, 8(%rbx)
	je .Lfti_list
	cmpq $11, 8(%rbx)
	jne foldop_cell
	movq (%rbx), %rax
	cmpq $2, 24(%rax)
	jne foldop_cell
	movq (%rax), %rsi
	movq 16(%rax), %rdx
	movq 8(%rax), %rcx
	jmp .Lfti_go
.Lfti_list:
	movq (%rbx), %rcx
	movq (%rcx), %rsi
	xorl %edx, %edx
.Lfti_go:
	testq %rsi, %rsi
	je .Lfti_void
	shlq $4, %rdx
	leaq 16(%rcx,%rdx), %rcx
	movq (%rcx), %rax
	movq $1, %rdx
	cmpl $0, %edi
	je .Lfti_add
	cmpl $1, %edi
	je .Lfti_sub
.Lfti_mul:
	cmpq %rsi, %rdx
	jae .Lfti_done
	addq $16, %rcx
	imulq (%rcx), %rax
	incq %rdx
	jmp .Lfti_mul
.Lfti_add:
	cmpq %rsi, %rdx
	jae .Lfti_done
	addq $16, %rcx
	addq (%rcx), %rax
	incq %rdx
	jmp .Lfti_add
.Lfti_sub:
	cmpq %rsi, %rdx
	jae .Lfti_done
	addq $16, %rcx
	subq (%rcx), %rax
	incq %rdx
	jmp .Lfti_sub
.Lfti_done:
	movq %rax, (%rbx)
	movq $1, 8(%rbx)
	ret
.Lfti_void:
	movq $0, (%rbx)
	movq $0, 8(%rbx)
	ret
# foldop_float_cell (float-seat): %edi = fold op
# (0 + 1 - 2 * 3 /), top cell seated [Float ~Float]
# (or a Float product/cons claim) -> MaybeFloat in
# place (empty vessel is !_). Payload-only loop,
# stride 16, zero calls per element; one lodging
# guard (list 2 / view 11 over a list base) falls
# back to foldop_cell with the input cell and %edi
# untouched, so a collapsed scalar claim and a
# caller outside the pin contract keep the Cell
# survival reading. The accumulator carries its
# present flag (%r8): a non-finite step or a zero
# divisor answers !_ at that step and the next
# element then stands by survival, foldop_cell's
# arith_cell reading exactly -- never a silent
# infinity carried to the end.
foldop_float_cell:
	cmpq $2, 8(%rbx)
	je .Lftf_list
	cmpq $11, 8(%rbx)
	jne foldop_cell
	movq (%rbx), %rax
	cmpq $2, 24(%rax)
	jne foldop_cell
	movq (%rax), %rsi
	movq 16(%rax), %rdx
	movq 8(%rax), %rcx
	jmp .Lftf_go
.Lftf_list:
	movq (%rbx), %rcx
	movq (%rcx), %rsi
	xorl %edx, %edx
.Lftf_go:
	testq %rsi, %rsi
	je .Lftf_void
	shlq $4, %rdx
	leaq 16(%rcx,%rdx), %rcx
	movq (%rcx), %rax
	movl $1, %r8d
	movq $1, %r10
.Lftf_loop:
	cmpq %rsi, %r10
	jae .Lftf_done
	addq $16, %rcx
	testq %r8, %r8
	je .Lftf_take
	movq %rax, %xmm0
	movsd (%rcx), %xmm1
	cmpl $0, %edi
	je .Lftf_add
	cmpl $1, %edi
	je .Lftf_sub
	cmpl $2, %edi
	je .Lftf_mul
	xorpd %xmm2, %xmm2
	ucomisd %xmm2, %xmm1
	je .Lftf_voidacc
	divsd %xmm1, %xmm0
	jmp .Lftf_result
.Lftf_add:
	addsd %xmm1, %xmm0
	jmp .Lftf_result
.Lftf_sub:
	subsd %xmm1, %xmm0
	jmp .Lftf_result
.Lftf_mul:
	mulsd %xmm1, %xmm0
.Lftf_result:
	movq %xmm0, %rax
	movq %rax, %rdx
	shrq $52, %rdx
	andq $2047, %rdx
	cmpq $2047, %rdx
	je .Lftf_voidacc
	jmp .Lftf_next
.Lftf_take:
	movq (%rcx), %rax
	movl $1, %r8d
	jmp .Lftf_next
.Lftf_voidacc:
	xorl %r8d, %r8d
.Lftf_next:
	incq %r10
	jmp .Lftf_loop
.Lftf_done:
	testq %r8, %r8
	je .Lftf_void
	movq %rax, (%rbx)
	movq $3, 8(%rbx)
	ret
.Lftf_void:
	movq $0, (%rbx)
	movq $0, 8(%rbx)
	ret
# foldop_cell: %edi = fold op (0 + 1 - 2 * 3 / 4 < 5 <=
# 6 > 7 >= 8 = 9 == 10 %). Top arg -> folded value in place.
foldop_cell:
	pushq %r12
	pushq %r13
	pushq %r14
	pushq %r15
	subq $96, %rsp
	movq %rdi, 0(%rsp)
	movq (%rbx), %rax
	movq %rax, 8(%rsp)
	movq 8(%rbx), %rax
	movq %rax, 16(%rsp)
	movq $0, 40(%rsp)
	movq $0, 56(%rsp)
	movq $0, 80(%rsp)
	cmpq $11, 16(%rsp)
	je .Lfold_view
	cmpq $2, 16(%rsp)
	je .Lfold_seq
	cmpq $4, 16(%rsp)
	je .Lfold_seq
	movq $1, 48(%rsp)
	jmp .Lfold_loop
.Lfold_view:
	movq 8(%rsp), %rax
	movq 16(%rax), %rcx
	movq %rcx, 80(%rsp)
.Lfold_seq:
	movq 8(%rsp), %rax
	movq (%rax), %rax
	movq %rax, 48(%rsp)
.Lfold_loop:
	movq 40(%rsp), %rax
	cmpq 48(%rsp), %rax
	jae .Lfold_done
	cmpq $11, 16(%rsp)
	je .Lfold_item_seq
	cmpq $2, 16(%rsp)
	je .Lfold_item_seq
	cmpq $4, 16(%rsp)
	je .Lfold_item_seq
	movq 8(%rsp), %rax
	movq %rax, 64(%rsp)
	movq 16(%rsp), %rax
	movq %rax, 72(%rsp)
	jmp .Lfold_item
.Lfold_item_seq:
	movq 40(%rsp), %rax
	addq 80(%rsp), %rax
	shlq $4, %rax
	movq 8(%rsp), %rcx
	cmpq $11, 16(%rsp)
	jne .Lfold_item_go
	movq 8(%rcx), %rcx
.Lfold_item_go:
	movq 16(%rcx,%rax), %rdx
	movq %rdx, 64(%rsp)
	movq 24(%rcx,%rax), %rdx
	movq %rdx, 72(%rsp)
.Lfold_item:
	cmpl $3, 0(%rsp)
	jbe .Lfold_arith
	cmpl $10, 0(%rsp)
	je .Lfold_arith
	cmpq $0, 72(%rsp)
	je .Lfold_next
	cmpq $0, 56(%rsp)
	je .Lfold_take
	cmpl $8, 0(%rsp)
	jae .Lfold_deep
	# order fold: min for </<=, max for >/>=; no common
	# order answers !_ (evaluate refuses by name)
	cmpl $5, 0(%rsp)
	jbe .Lfold_min
	movq 24(%rsp), %rdi
	movq 32(%rsp), %rsi
	call cell_push
	movq 64(%rsp), %rdi
	movq 72(%rsp), %rsi
	call cell_push
	jmp .Lfold_order_kernel
.Lfold_min:
	movq 64(%rsp), %rdi
	movq 72(%rsp), %rsi
	call cell_push
	movq 24(%rsp), %rdi
	movq 32(%rsp), %rsi
	call cell_push
.Lfold_order_kernel:
	movl $2, %edi
	call arith_cell
	cmpq $0, 8(%rbx)
	je .Lfold_void_pop
	cmpq $0, (%rbx)
	je .Lfold_keep_pop
	addq $16, %rbx
	jmp .Lfold_take
.Lfold_keep_pop:
	addq $16, %rbx
	jmp .Lfold_next
.Lfold_void_pop:
	addq $16, %rbx
	jmp .Lfold_void
.Lfold_deep:
	leaq 24(%rsp), %rdi
	leaq 64(%rsp), %rsi
	call deep_eq
	testq %rax, %rax
	jz .Lfold_void
	jmp .Lfold_next
.Lfold_arith:
	cmpq $0, 56(%rsp)
	je .Lfold_take
	movq 24(%rsp), %rdi
	movq 32(%rsp), %rsi
	call cell_push
	movq 64(%rsp), %rdi
	movq 72(%rsp), %rsi
	call cell_push
	movq 0(%rsp), %rdi
	cmpl $0, %edi
	je .Lfold_op0
	cmpl $1, %edi
	je .Lfold_op1
	cmpl $2, %edi
	je .Lfold_op3
	cmpl $10, %edi
	je .Lfold_op8
	movl $5, %edi
	jmp .Lfold_op_go
.Lfold_op0:
	xorl %edi, %edi
	jmp .Lfold_op_go
.Lfold_op1:
	movl $1, %edi
	jmp .Lfold_op_go
.Lfold_op3:
	movl $3, %edi
	jmp .Lfold_op_go
.Lfold_op8:
	movl $8, %edi
.Lfold_op_go:
	call arith_cell
	movq (%rbx), %rax
	movq %rax, 24(%rsp)
	movq 8(%rbx), %rax
	movq %rax, 32(%rsp)
	addq $16, %rbx
	jmp .Lfold_next
.Lfold_take:
	movq 64(%rsp), %rax
	movq %rax, 24(%rsp)
	movq 72(%rsp), %rax
	movq %rax, 32(%rsp)
	movq $1, 56(%rsp)
.Lfold_next:
	incq 40(%rsp)
	jmp .Lfold_loop
.Lfold_done:
	cmpq $0, 56(%rsp)
	je .Lfold_void
	movq 24(%rsp), %rax
	movq %rax, (%rbx)
	movq 32(%rsp), %rax
	movq %rax, 8(%rbx)
	jmp .Lfold_ret
.Lfold_void:
	movq $0, (%rbx)
	movq $0, 8(%rbx)
.Lfold_ret:
	addq $96, %rsp
	popq %r15
	popq %r14
	popq %r13
	popq %r12
	ret
# pfcmp_cell: %edi = packed (op<<3 | pointfree<<2 |
# missingRight<<1 | unit). Ops 0 < 1 <= 2 > 3 >= 4 = 5 ==
# 6 != 7 !==. Stack l, r -> witness or !_.
pfcmp_cell:
	pushq %r12
	pushq %r13
	subq $64, %rsp
	movq %rdi, 0(%rsp)
	movq (%rbx), %rax
	movq %rax, 24(%rsp)
	movq 8(%rbx), %rax
	movq %rax, 32(%rsp)
	movq 16(%rbx), %rax
	movq %rax, 8(%rsp)
	movq 24(%rbx), %rax
	movq %rax, 16(%rsp)
	addq $32, %rbx
	movl 0(%rsp), %eax
	shrq $3, %rax
	movq %rax, 40(%rsp)
	cmpq $6, %rax
	jae .Lpfcmp_neq
	cmpq $0, 16(%rsp)
	je .Lpfcmp_void
	cmpq $0, 32(%rsp)
	je .Lpfcmp_void
	cmpq $5, 40(%rsp)
	je .Lpfcmp_deep
	movl 0(%rsp), %eax
	andq $4, %rax
	jz .Lpfcmp_void
	cmpq $1, 16(%rsp)
	jne .Lpfcmp_void
	cmpq $1, 32(%rsp)
	jne .Lpfcmp_void
	movq 8(%rsp), %rax
	movq 24(%rsp), %rcx
	cmpq $0, 40(%rsp)
	je .Lpfcmp_lt
	cmpq $1, 40(%rsp)
	je .Lpfcmp_le
	cmpq $2, 40(%rsp)
	je .Lpfcmp_gt
	cmpq $3, 40(%rsp)
	je .Lpfcmp_ge
	cmpq %rcx, %rax
	je .Lpfcmp_holds
	jmp .Lpfcmp_void
.Lpfcmp_lt:
	cmpq %rcx, %rax
	jl .Lpfcmp_holds
	jmp .Lpfcmp_void
.Lpfcmp_le:
	cmpq %rcx, %rax
	jle .Lpfcmp_holds
	jmp .Lpfcmp_void
.Lpfcmp_gt:
	cmpq %rcx, %rax
	jg .Lpfcmp_holds
	jmp .Lpfcmp_void
.Lpfcmp_ge:
	cmpq %rcx, %rax
	jge .Lpfcmp_holds
	jmp .Lpfcmp_void
.Lpfcmp_holds:
	movl 0(%rsp), %eax
	andq $1, %rax
	jnz .Lpfcmp_witness_r
	jmp .Lpfcmp_witness_l
.Lpfcmp_deep:
	leaq 8(%rsp), %rdi
	leaq 24(%rsp), %rsi
	call deep_eq
	testq %rax, %rax
	jz .Lpfcmp_void
	jmp .Lpfcmp_witness_l
.Lpfcmp_neq:
	movl 0(%rsp), %eax
	andq $4, %rax
	jnz .Lpfcmp_neq_sides
	cmpq $8, 16(%rsp)
	jne .Lpfcmp_neq_r
	movq $0, 8(%rsp)
	movq $0, 16(%rsp)
.Lpfcmp_neq_r:
	cmpq $8, 32(%rsp)
	jne .Lpfcmp_neq_sides
	movq $0, 24(%rsp)
	movq $0, 32(%rsp)
.Lpfcmp_neq_sides:
	cmpq $0, 16(%rsp)
	je .Lpfcmp_neq_lvoid
	cmpq $0, 32(%rsp)
	je .Lpfcmp_witness_l
	cmpq $7, 40(%rsp)
	je .Lpfcmp_neq_deep
	# The scalar seat of != (eq-scalar-seat): a present
	# non-scalar side (list 2, Str 4, struct 6, range 7,
	# fn 8, view 11) answers !_ -- the arith kernel's 0
	# must not read as "unequal, witness stands". The
	# place-number mix (tag 10 beside 1/3/5) answers the
	# carried !_ likewise. The surviving-side law above
	# already answered a !_ side.
	cmpq $2, 16(%rsp)
	je .Lpfcmp_void
	cmpq $4, 16(%rsp)
	je .Lpfcmp_void
	cmpq $6, 16(%rsp)
	je .Lpfcmp_void
	cmpq $7, 16(%rsp)
	je .Lpfcmp_void
	cmpq $8, 16(%rsp)
	je .Lpfcmp_void
	cmpq $11, 16(%rsp)
	je .Lpfcmp_void
	cmpq $2, 32(%rsp)
	je .Lpfcmp_void
	cmpq $4, 32(%rsp)
	je .Lpfcmp_void
	cmpq $6, 32(%rsp)
	je .Lpfcmp_void
	cmpq $7, 32(%rsp)
	je .Lpfcmp_void
	cmpq $8, 32(%rsp)
	je .Lpfcmp_void
	cmpq $11, 32(%rsp)
	je .Lpfcmp_void
	cmpq $10, 16(%rsp)
	je .Lpfcmp_neq_place_l
	cmpq $10, 32(%rsp)
	jne .Lpfcmp_neq_seat_ok
	cmpq $1, 16(%rsp)
	je .Lpfcmp_void
	cmpq $3, 16(%rsp)
	je .Lpfcmp_void
	cmpq $5, 16(%rsp)
	je .Lpfcmp_void
	jmp .Lpfcmp_neq_seat_ok
.Lpfcmp_neq_place_l:
	cmpq $1, 32(%rsp)
	je .Lpfcmp_void
	cmpq $3, 32(%rsp)
	je .Lpfcmp_void
	cmpq $5, 32(%rsp)
	je .Lpfcmp_void
.Lpfcmp_neq_seat_ok:
	movl 0(%rsp), %eax
	andq $4, %rax
	jz .Lpfcmp_neq_eq
	cmpq $1, 16(%rsp)
	jne .Lpfcmp_void
	cmpq $1, 32(%rsp)
	jne .Lpfcmp_void
.Lpfcmp_neq_eq:
	movq 8(%rsp), %rdi
	movq 16(%rsp), %rsi
	call cell_push
	movq 24(%rsp), %rdi
	movq 32(%rsp), %rsi
	call cell_push
	movl $4, %edi
	call arith_cell
	movq (%rbx), %rax
	movq 8(%rbx), %rcx
	addq $16, %rbx
	cmpq $0, %rcx
	je .Lpfcmp_witness_l
	testq %rax, %rax
	jnz .Lpfcmp_void
	jmp .Lpfcmp_witness_l
.Lpfcmp_neq_deep:
	leaq 8(%rsp), %rdi
	leaq 24(%rsp), %rsi
	call deep_eq
	testq %rax, %rax
	jnz .Lpfcmp_void
	jmp .Lpfcmp_witness_l
.Lpfcmp_neq_lvoid:
	cmpq $0, 32(%rsp)
	je .Lpfcmp_void
	jmp .Lpfcmp_witness_r
.Lpfcmp_witness_l:
	movq 8(%rsp), %rdi
	movq 16(%rsp), %rsi
	call cell_push
	jmp .Lpfcmp_ret
.Lpfcmp_witness_r:
	movq 24(%rsp), %rdi
	movq 32(%rsp), %rsi
	call cell_push
	jmp .Lpfcmp_ret
.Lpfcmp_void:
	xorl %edi, %edi
	xorl %esi, %esi
	call cell_push
.Lpfcmp_ret:
	addq $64, %rsp
	popq %r13
	popq %r12
	ret
# product_cell: %edi = n. Stack n factors -> the comma
# product: !_ factors drop; one standing factor stands;
# with two or more, whole-function factors void together.
# loop-vessel-return: the many path's accumulator is born
# here at capacity n and each standing factor is written
# into it in place; the finish compacts it in place.
product_cell:
	pushq %r12
	pushq %r13
	pushq %r14
	pushq %r15
	subq $48, %rsp
	movq %rdi, 0(%rsp)
	xorl %r14d, %r14d
	xorl %ecx, %ecx
.Lproduct_count:
	cmpq 0(%rsp), %rcx
	jae .Lproduct_counted
	movq %rcx, %rax
	shlq $4, %rax
	cmpq $0, 8(%rbx,%rax)
	je .Lproduct_count_next
	incq %r14
.Lproduct_count_next:
	incq %rcx
	jmp .Lproduct_count
.Lproduct_counted:
	movq $0, 8(%rsp)
	movq $0, 16(%rsp)
	cmpq $1, %r14
	ja .Lproduct_many
	xorl %ecx, %ecx
.Lproduct_find:
	cmpq 0(%rsp), %rcx
	jae .Lproduct_collapse
	movq %rcx, %rax
	shlq $4, %rax
	cmpq $0, 8(%rbx,%rax)
	je .Lproduct_find_next
	movq (%rbx,%rax), %rdx
	movq %rdx, 8(%rsp)
	movq 8(%rbx,%rax), %rdx
	movq %rdx, 16(%rsp)
	jmp .Lproduct_collapse
.Lproduct_find_next:
	incq %rcx
	jmp .Lproduct_find
.Lproduct_many:
	movq 0(%rsp), %rdi
	incq %rdi
	shlq $4, %rdi
	call alloc
	movq %rax, 24(%rsp)
	movq $0, (%rax)
	subq $16, %rbx
	movq %rax, (%rbx)
	movq $2, 8(%rbx)
	xorl %r15d, %r15d
.Lproduct_loop:
	cmpq 0(%rsp), %r15
	jae .Lproduct_finish
	movq 0(%rsp), %rax
	subq %r15, %rax
	shlq $4, %rax
	cmpq $0, 8(%rbx,%rax)
	je .Lproduct_next
	cmpq $8, 8(%rbx,%rax)
	je .Lproduct_next
	movq (%rbx,%rax), %rdx
	movq 8(%rbx,%rax), %rsi
	movq 24(%rsp), %rcx
	movq (%rcx), %rax
	movq %rax, %rdi
	shlq $4, %rdi
	movq %rdx, 16(%rcx,%rdi)
	movq %rsi, 24(%rcx,%rdi)
	incq %rax
	movq %rax, (%rcx)
.Lproduct_next:
	incq %r15
	jmp .Lproduct_loop
.Lproduct_finish:
	call rowfinish_owned_cell
	movq (%rbx), %rax
	movq %rax, 8(%rsp)
	movq 8(%rbx), %rax
	movq %rax, 16(%rsp)
	addq $16, %rbx
.Lproduct_collapse:
	movq 0(%rsp), %rax
	decq %rax
	shlq $4, %rax
	addq %rax, %rbx
	movq 8(%rsp), %rax
	movq %rax, (%rbx)
	movq 16(%rsp), %rax
	movq %rax, 8(%rbx)
	addq $48, %rsp
	popq %r15
	popq %r14
	popq %r13
	popq %r12
	ret
# xorval_cell: stack l, r -> exactly one value side stands.
xorval_cell:
	cmpq $0, 24(%rbx)
	je .Lxor_lvoid
	cmpq $0, 8(%rbx)
	je .Lxor_rvoid
	cmpq $8, 24(%rbx)
	je .Lxor_lfn
	cmpq $8, 8(%rbx)
	je .Lxor_lstands
	jmp .Lxor_void
.Lxor_lfn:
	cmpq $8, 8(%rbx)
	je .Lxor_void
	movq (%rbx), %rax
	movq 8(%rbx), %rcx
	jmp .Lxor_store
.Lxor_lstands:
	movq 16(%rbx), %rax
	movq 24(%rbx), %rcx
	jmp .Lxor_store
.Lxor_lvoid:
	movq (%rbx), %rax
	movq 8(%rbx), %rcx
	jmp .Lxor_store
.Lxor_rvoid:
	movq 16(%rbx), %rax
	movq 24(%rbx), %rcx
	jmp .Lxor_store
.Lxor_void:
	xorl %eax, %eax
	xorl %ecx, %ecx
.Lxor_store:
	addq $16, %rbx
	movq %rax, (%rbx)
	movq %rcx, 8(%rbx)
	ret
# addr_cell: $ lifts a function to its address in place.
addr_cell:
	cmpq $8, 8(%rbx)
	je .Laddr_lift
	cmpq $9, 8(%rbx)
	je .Laddr_done
	movq $0, (%rbx)
	movq $0, 8(%rbx)
	ret
.Laddr_lift:
	movq $9, 8(%rbx)
.Laddr_done:
	ret
# stdin region (ask wiring, 2026-12-24): standard input
# stands bound at place 0x10000000, FileStream region
# protocol -- word 0 length, words 1.. code points. The
# binding is host work; the program only reads a place.
# Loaded lazily on the first place read, all of stdin at
# once (one bulk read loop, not a syscall per word).
# Caps: 196608 bytes / 65536 code points; past either the
# process exits 98, a named refusal, never a truncated
# region. Invalid UTF-8 answers U+FFFD per bad byte
# (approximation of the host TextDecoder reading).
# stdin_word: %rdi = place -> %rax payload, %rcx tag.
stdin_word:
	pushq %r12
	movq %rdi, %r12
	subq $268435456, %r12
	jl .Lstdin_word_void
	movq %r12, %rax
	andq $7, %rax
	jne .Lstdin_word_void
	shrq $3, %r12
	call stdin_ensure
	cmpq $1, %rax
	jne .Lstdin_word_void
	cmpq stdin_len(%rip), %r12
	ja .Lstdin_word_void
	leaq stdin_words(%rip), %rcx
	movq %r12, %rax
	shlq $3, %rax
	movq (%rcx,%rax), %rax
	movl $1, %ecx
	popq %r12
	ret
.Lstdin_word_void:
	xorl %eax, %eax
	xorl %ecx, %ecx
	popq %r12
	ret
# stdin_ensure: -> %rax state (1 stands, 2 failed).
stdin_ensure:
	movq stdin_state(%rip), %rax
	cmpq $0, %rax
	jne .Lstdin_ensure_done
	pushq %r12
	pushq %r13
	pushq %r14
	pushq %r15
	pushq %rbp
	xorl %r12d, %r12d
.Lstdin_read:
	cmpq $196608, %r12
	jae .Lstdin_full
	xorl %edi, %edi
	leaq stdin_bytes(%rip), %rsi
	addq %r12, %rsi
	movq $196608, %rdx
	subq %r12, %rdx
	xorl %eax, %eax
	syscall
	cmpq $0, %rax
	je .Lstdin_decode
	jl .Lstdin_read_err
	addq %rax, %r12
	jmp .Lstdin_read
.Lstdin_read_err:
	cmpq $-4, %rax
	je .Lstdin_read
	jmp .Lstdin_failed
.Lstdin_full:
	subq $16, %rsp
	xorl %edi, %edi
	movq %rsp, %rsi
	movl $1, %edx
	xorl %eax, %eax
	syscall
	addq $16, %rsp
	cmpq $0, %rax
	je .Lstdin_decode
	jl .Lstdin_full_err
	jmp .Lstdin_overflow
.Lstdin_full_err:
	cmpq $-4, %rax
	je .Lstdin_full
	jmp .Lstdin_failed
.Lstdin_decode:
	xorl %r13d, %r13d
	xorl %r14d, %r14d
	xorl %r15d, %r15d
	xorl %ebp, %ebp
	xorl %r8d, %r8d
.Lstdin_loop:
	cmpq %r12, %r14
	jae .Lstdin_end
	leaq stdin_bytes(%rip), %rax
	movl (%rax,%r14), %eax
	andq $255, %rax
	movq %rax, %r9
	incq %r14
	cmpq $0, %r15
	jne .Lstdin_cont
	cmpq $128, %r9
	jb .Lstdin_emit_byte
	cmpq $194, %r9
	jb .Lstdin_emit_fffd
	cmpq $224, %r9
	jb .Lstdin_lead2
	cmpq $240, %r9
	jb .Lstdin_lead3
	cmpq $245, %r9
	jb .Lstdin_lead4
	jmp .Lstdin_emit_fffd
.Lstdin_lead2:
	movq %r9, %rbp
	andq $31, %rbp
	movl $1, %r15d
	movq $128, %r8
	jmp .Lstdin_loop
.Lstdin_lead3:
	movq %r9, %rbp
	andq $15, %rbp
	movl $2, %r15d
	movq $2048, %r8
	jmp .Lstdin_loop
.Lstdin_lead4:
	movq %r9, %rbp
	andq $7, %rbp
	movl $3, %r15d
	movq $65536, %r8
	jmp .Lstdin_loop
.Lstdin_cont:
	movq %r9, %rax
	andq $192, %rax
	cmpq $128, %rax
	jne .Lstdin_bad_cont
	shlq $6, %rbp
	movq %r9, %rax
	andq $63, %rax
	orq %rax, %rbp
	decq %r15
	jne .Lstdin_loop
	cmpq %r8, %rbp
	jb .Lstdin_emit_fffd
	cmpq $55296, %rbp
	jb .Lstdin_emit_cp
	cmpq $57344, %rbp
	jb .Lstdin_emit_fffd
	cmpq $1114112, %rbp
	jae .Lstdin_emit_fffd
.Lstdin_emit_cp:
	movq %rbp, %rax
	jmp .Lstdin_emit
.Lstdin_bad_cont:
	xorl %r15d, %r15d
	decq %r14
	jmp .Lstdin_emit_fffd
.Lstdin_emit_byte:
	movq %r9, %rax
	jmp .Lstdin_emit
.Lstdin_emit_fffd:
	movq $65533, %rax
.Lstdin_emit:
	cmpq $65536, %r13
	jae .Lstdin_overflow
	leaq stdin_words(%rip), %rcx
	movq %r13, %rdx
	shlq $3, %rdx
	movq %rax, 8(%rcx,%rdx)
	incq %r13
	jmp .Lstdin_loop
.Lstdin_end:
	cmpq $0, %r15
	je .Lstdin_done
	xorl %r15d, %r15d
	movq $65533, %rax
	cmpq $65536, %r13
	jae .Lstdin_overflow
	leaq stdin_words(%rip), %rcx
	movq %r13, %rdx
	shlq $3, %rdx
	movq %rax, 8(%rcx,%rdx)
	incq %r13
.Lstdin_done:
	movq %r13, stdin_len(%rip)
	leaq stdin_words(%rip), %rcx
	movq %r13, (%rcx)
	movq $1, stdin_state(%rip)
	movl $1, %eax
	jmp .Lstdin_ensure_ret
.Lstdin_failed:
	movq $2, stdin_state(%rip)
	movl $2, %eax
.Lstdin_ensure_ret:
	popq %rbp
	popq %r15
	popq %r14
	popq %r13
	popq %r12
.Lstdin_ensure_done:
	ret
.Lstdin_overflow:
	movl $98, %edi
	movl $60, %eax
	syscall
# force_cell: @ lowers a function address back to the
# function, and reads one word at a place (ask).
force_cell:
	cmpq $9, 8(%rbx)
	je .Lforce_lower
	cmpq $10, 8(%rbx)
	je .Lforce_place
	movq $0, (%rbx)
	movq $0, 8(%rbx)
	ret
.Lforce_lower:
	movq $8, 8(%rbx)
	ret
.Lforce_place:
	movq (%rbx), %rdi
	call stdin_word
	movq %rax, (%rbx)
	movq %rcx, 8(%rbx)
	ret
# site_cell: a leftover function at an evaluation site is !_.
site_cell:
	cmpq $8, 8(%rbx)
	jne .Lsite_done
	movq $0, (%rbx)
	movq $0, 8(%rbx)
.Lsite_done:
	ret
# isfn_cell: top cell -> Int 1/0.
isfn_cell:
	xorl %ecx, %ecx
	cmpq $8, 8(%rbx)
	jne .Lisfn_done
	movl $1, %ecx
.Lisfn_done:
	movq %rcx, (%rbx)
	movq $1, 8(%rbx)
	ret
# checkfn_cell: %edi = identity code, %esi = voidFn code.
# A function stands, !_ becomes identity, anything else
# becomes the void function.
checkfn_cell:
	cmpq $8, 8(%rbx)
	je .Lcheckfn_done
	pushq %r12
	cmpq $0, 8(%rbx)
	je .Lcheckfn_id
	movl %esi, %r12d
	jmp .Lcheckfn_build
.Lcheckfn_id:
	movl %edi, %r12d
.Lcheckfn_build:
	movl $32, %edi
	call alloc
	movq $1, (%rax)
	movq %r12, 16(%rax)
	movq $1, 24(%rax)
	movq %rax, (%rbx)
	movq $8, 8(%rbx)
	popq %r12
.Lcheckfn_done:
	ret
	.data
heap_ptr:
	.quad arena
float_1e6:
	.quad 4696837146684686336
float_half:
	.quad 4602678819172646912
float_9e12:
	.quad 4800941603149578240
	.bss
	.align 16
arena:
	.skip 1073741824
arena_end:
	.align 16
vstack:
	.skip 1048576
vstack_guard:
	.skip 32505856
vstack_top:
	.align 16
stdin_state:
	.skip 8
stdin_len:
	.skip 8
stdin_words:
	.skip 524296
stdin_bytes:
	.skip 262160
`;

// ----------------------------------------------------------------
// AArch64 direct emission (2026-12-26). Same Cell layout
// and seat reading as x64: x19 = value stack pointer
// (grows down, 16B cells, top at [x19]), x20 = call
// depth. Lowered today: the inline stack words (LIT FLIT
// CLIT PLACE VOID DUP SWAP DROP PICK SLIDE PRESENT),
// typed Int ADD SUB MUL LT LE EQ DEQ, control JMP JZ
// CALL RET HALT, the arena Cell bundle NIL LIST
// STRMAKE STRUCT through alloc/list_new/struct_new,
// and the seq Cell bundle HEAD TAIL EMPTY BOUNDARY
// GETFIELD PGET through head_cell/tail_cell/empty_cell/
// boundary_cell/getfield_cell/pget_cell bodies, and the
// range Cell bundle RANGE GET REST SLICE GETONE SPREAD
// MAT through range_new/get_cell/rest_cell/slice_cell
// plus the range_crossed/next/count/store/term_at
// machinery (which the seq helpers' range seat reads
// too), the arith Cell bundle DIV MOD NEG XORVAL
// through arith_cell/neg_cell/xorval_cell, and the
// fn Cell bundle CLOSURE APPLY MAPAPPLY ADDR SITE
// ISFN CHECKFN FOLDOP PFCMP ROWSTEP ROWFINISH
// PRODUCT through the same-named helpers plus
// fn_table/list_append/deep_eq/str_cmp machinery,
// all generated from the same relation rows as x64
// (same object layout, same index arithmetic; a !_
// struct field keeps its seat), and EMIT
// through emit_cell (the output half of the io bundle;
// the value stays, Int/Float/Char/Str write once with
// a newline, other kinds write nothing), and FORCE
// through force_cell with the stdin region machinery
// (the input half; the GET/PGET place seat reads the
// same machinery). 58 of 58 words. Only the Cell/Float
// seat of a typed word is a named refusal: an open
// entry plus exit 97 at runtime, never a silent wrong
// value. Direct ELF assembly landed 2026-12-26
// (elf-aarch64.ts): the driver assembles this text
// itself; clang/lld in tests is the oracle it is
// measured against. Helper bodies and the arena
// are emitted only when a word that needs them is used.
export function emitAarch64(
  prog: ForthProgram,
  pins: Map<string, Pin>,
): EmitResult {
  const { main, defs, open, typedFoldop, maybeIntArith,
    typedDivmodNegXorval, distributiveFactor,
    overflowWidthSeat, gpgpuKernelSeat, timerSeat,
    inferredEntry, entryGuardClone, guardClones,
    lengthSeat, pinLengthSeat,
    nameSeatClaim, structKeyParam, listStringEntry,
    seatClaimTransport,
    productClaim,
    consClaim, escapeClaim, presentNarrowing,
    cellKindNarrowing, cellJoinGuard,
    spreadApplyClaim, captureClaim } =
    annotateProgram(prog, pins, true);
  // Function table: code id = definition order, the
  // same reading as x64. A closure cell carries its
  // code id; APPLY dispatches through fn_table.
  const codeIds = new Map<string, number>();
  for (const name of defs.keys()) codeIds.set(name, codeIds.size);
  const KIND_CODE: Record<string, number> = {
    plain: 0, pattern: 1, seats: 2, compose: 3, pf: 4,
    fold: 5, map: 6, range: 7, identity: 8,
  };
  let uid = 0;
  const lines: string[] = [
    "// SNIR -> AArch64 direct (no LLVM). Cell = payload+tag,",
    "// x19 = vsp, x20 = call depth (past 100000 exits 99).",
    "\t.text",
    "\t.globl _start",
    "_start:",
    "\tadrp x19, vstack_top",
    "\tadd x19, x19, :lo12:vstack_top",
    "\tmov x20, #0",
  ];
  const vstackCheck = [
    "\tadrp x9, vstack_guard",
    "\tadd x9, x9, :lo12:vstack_guard",
    "\tcmp x19, x9",
    "\tb.lo depth_overflow",
  ];
  // imm64 into a register by 16-bit chunks; a zero chunk
  // past the first is skipped, the value is exact.
  const loadImm = (reg: string, value: bigint): void => {
    let v = BigInt.asUintN(64, value);
    let shift = 0;
    let first = true;
    while (v !== 0n || first) {
      const chunk = Number(v & 0xffffn);
      if (chunk !== 0 || first) {
        lines.push(first
          ? `\tmovz ${reg}, #${chunk}, lsl #${shift}`
          : `\tmovk ${reg}, #${chunk}, lsl #${shift}`);
        first = false;
      }
      v >>= 16n;
      shift += 16;
    }
  };
  const refuse = (op: string, why: string): void => {
    open.push(`aarch64: ${op} ${why} named-open`);
    lines.push(`\t// ${op} ${why}: named refusal at runtime`,
      "\tmov x0, #97", "\tmov x8, #93", "\tsvc #0");
  };
  let usedAlloc = false;
  let usedListNew = false;
  let usedStructNew = false;
  let usedSeq = false;
  let usedRange = false;
  let usedRangeNew = false;
  let usedGet = false;
  let usedRest = false;
  let usedArithCell = false;
  let usedNeg = false;
  let usedXorval = false;
  const usedFn = new Set<string>();
  let usedTypedFoldop = false;
  let usedTypedFloatFoldop = false;
  let usedEmit = false;
  let usedForce = false;
  const selfTailJmp: string[] = [];
  const typedRegisterNotag: string[] = [];
  const floatSeat: string[] = [];
  const loopVesselReturn: string[] = [];
  const namedComposeDirect: string[] = [];
  // float-seat binary lowering, the x64 reading:
  // maybe tag reads inline, survival cell as it
  // stands, Int/Char converted by value, zero
  // divisor / non-finite result !_ , == kind-strict
  // across a mixed pair. MOD is not here: it rides
  // arith_cell's exact-remainder loop
  // (float-seat-aarch64-mod-helper).
  const emitFloatBinary = (
    streamName: string, op: string,
    maybe: Annotated["maybe"],
    operandSeats: Annotated["operandSeats"], u: number,
  ): void => {
    floatSeat.push(`${streamName}: ${op}`);
    const compare = ["LT", "LE", "EQ", "DEQ"].includes(op);
    const [seatA, seatB] = operandSeats ?? ["Float", "Float"];
    lines.push("\tldr x9, [x19, #16]", "\tldr x10, [x19]");
    if (maybe === "a" || maybe === "ab") {
      lines.push("\tldr x11, [x19, #24]", "\tcmp x11, #0",
        `\tb.eq .LfloatA${u}`);
    }
    if (maybe === "b" || maybe === "ab") {
      lines.push("\tldr x11, [x19, #8]", "\tcmp x11, #0",
        `\tb.eq .LfloatB${u}`);
    }
    lines.push(baseSeat(seatA) === "Float"
      ? "\tfmov d0, x9" : "\tscvtf d0, x9");
    lines.push(baseSeat(seatB) === "Float"
      ? "\tfmov d1, x10" : "\tscvtf d1, x10");
    if (compare) {
      if (op === "DEQ" && baseSeat(seatA) !== baseSeat(seatB)) {
        lines.push("\tmov x9, #0");
      } else {
        const cond = op === "LT" ? "lt"
          : op === "LE" ? "le" : "eq";
        lines.push("\tfcmp d0, d1", `\tcset x9, ${cond}`);
      }
      lines.push("\tadd x19, x19, #16", "\tmov x11, #1",
        "\tstp x9, x11, [x19]");
    } else {
      if (op === "DIV") {
        lines.push("\tfcmp d1, #0.0",
          `\tb.eq .LfloatVoid${u}`);
      }
      const insn = op === "ADD" ? "fadd"
        : op === "SUB" ? "fsub"
        : op === "MUL" ? "fmul" : "fdiv";
      lines.push(`\t${insn} d0, d0, d1`,
        "\tfmov x9, d0", "\tlsr x11, x9, #52",
        "\tand x11, x11, #2047", "\tcmp x11, #2047",
        `\tb.eq .LfloatVoid${u}`,
        "\tadd x19, x19, #16", "\tstr x9, [x19]");
      if (baseSeat(seatA) === "Float") {
        // typed-register-notag, the x64 reading.
        typedRegisterNotag.push(`${streamName}: ${op}`);
      } else {
        lines.push("\tmov x11, #3", "\tstr x11, [x19, #8]");
      }
      lines.push(`\tb .Ldone${u}`,
        `.LfloatVoid${u}:`,
        "\tadd x19, x19, #16", "\tstp xzr, xzr, [x19]");
    }
    if (maybe) lines.push(`\tb .Ldone${u}`);
    if (maybe === "a" || maybe === "ab") {
      lines.push(`.LfloatA${u}:`);
      if (compare) {
        lines.push("\tadd x19, x19, #16",
          "\tstp xzr, xzr, [x19]");
      } else {
        lines.push("\tldr x11, [x19, #8]",
          "\tadd x19, x19, #16", "\tstp x10, x11, [x19]");
      }
      if (maybe === "ab") lines.push(`\tb .Ldone${u}`);
    }
    if (maybe === "b" || maybe === "ab") {
      lines.push(`.LfloatB${u}:`, "\tadd x19, x19, #16");
      if (compare) lines.push("\tstp xzr, xzr, [x19]");
    }
    if (maybe || !compare) lines.push(`.Ldone${u}:`);
  };
  const emitStream = (
    stream: Annotated[], prefix: string, isDef: boolean,
    selfName?: string, cellArithHelper = false,
  ): void => {
    const streamName = selfName ?? "main";
    stream.forEach(({ word, mode, kind, maybe, voidSeats, operandSeats, directStages, fieldSlot }, i) => {
      const [op, arg] = word;
      lines.push(`${prefix}_${i}:`);
      const u = uid++;
      const pushLit = (value: bigint, tag: number): void => {
        lines.push("\tsub x19, x19, #16");
        loadImm("x9", value);
        lines.push(`\tmov x10, #${tag}`, "\tstp x9, x10, [x19]");
      };
      if (op === "LIT") pushLit(BigInt(arg as number), 1);
      else if (op === "PLACE") pushLit(BigInt(arg as number), 10);
      else if (op === "CLIT") pushLit(BigInt(arg as number), 5);
      else if (op === "FLIT") {
        const buf = new DataView(new ArrayBuffer(8));
        buf.setFloat64(0, arg as number, true);
        pushLit(buf.getBigInt64(0, true), 3);
      } else if (op === "VOID") pushLit(0n, 0);
      else if (op === "NIL" || op === "LIST" ||
               op === "STRMAKE" || op === "STRUCT") {
        // Arena bundle: same helper and discriminator
        // as the x64/LLVM relation row.
        usedAlloc = true;
        const n = op === "NIL" ? 0 : (arg as number);
        loadImm("x0", BigInt(n));
        if (op === "STRUCT") {
          usedStructNew = true;
          lines.push("\tbl struct_new");
        } else {
          usedListNew = true;
          lines.push(`\tmov x1, #${op === "STRMAKE" ? 4 : 2}`,
            "\tbl list_new");
        }
      } else if ((op === "GETFIELD" || op === "PGET") &&
                 fieldSlot) {
        // struct-key-param: the absent seat writes !_
        // with no read; an ordered claim reads its
        // pair slot directly, no field-id search (a
        // Maybe structure keeps its tag check).
        if ("absent" in fieldSlot) {
          lines.push("\tstp xzr, xzr, [x19]");
        } else {
          const off = 16 + fieldSlot.index * 16;
          if (fieldSlot.maybeStruct) {
            lines.push("\tldr x11, [x19, #8]",
              "\tcmp x11, #6",
              `\tb.ne .Lfieldvoid${u}`);
          }
          lines.push("\tldr x9, [x19]");
          if (off <= 32760) {
            lines.push(`\tldr x9, [x9, #${off}]`);
          } else {
            loadImm("x10", BigInt(off));
            lines.push("\tldr x9, [x9, x10]");
          }
          lines.push("\tldp x10, x11, [x9, #32]",
            "\tstp x10, x11, [x19]");
          if (fieldSlot.maybeStruct) {
            lines.push(`\tb .Ldone${u}`,
              `.Lfieldvoid${u}:`,
              "\tstp xzr, xzr, [x19]",
              `.Ldone${u}:`);
          }
        }
      } else if (op === "HEAD" || op === "TAIL" ||
                 op === "EMPTY" || op === "BOUNDARY" ||
                 op === "GETFIELD" || op === "PGET") {
        // Seq bundle: same helper and discriminator as
        // the x64/LLVM relation row.
        usedAlloc = true;
        usedSeq = true;
        if (op === "GETFIELD" || op === "PGET") {
          loadImm("x0", BigInt(arg as number));
        }
        lines.push(`\tbl ${SNIR_CELL_RELATION[op]?.helper}`);
      } else if (op === "RANGE" || op === "GET" ||
                 op === "REST" || op === "SLICE" ||
                 op === "GETONE" || op === "SPREAD" ||
                 op === "MAT") {
        // Range bundle: same helper and discriminator
        // as the x64/LLVM relation row.
        usedAlloc = true;
        usedRange = true;
        if (op === "RANGE") {
          usedRangeNew = true;
          loadImm("x0", BigInt(arg as number));
          lines.push("\tbl range_new");
        } else if (op === "GET") {
          usedGet = true;
          lines.push("\tbl get_cell");
        } else if (op === "REST") {
          usedRest = true;
          loadImm("x0", BigInt(arg as number));
          lines.push("\tbl rest_cell");
        } else {
          const mode = op === "SLICE" ? 0 :
            op === "GETONE" ? 1 : op === "SPREAD" ? 2 : 3;
          lines.push(`\tmov x0, #${mode}`, "\tbl slice_cell");
        }
      } else if (op === "DIV" || op === "MOD" ||
                 op === "NEG" || op === "XORVAL") {
        if (op === "XORVAL" && mode === "typed" &&
            kind === "float") {
          floatSeat.push(`${streamName}: ${op}`);
        }
        if (mode !== "typed") {
          // Arith bundle fallback: same helper and
          // discriminator as the x64/LLVM relation row.
          // No arena: these helpers read and write the
          // stack cells only, so a Cell/Float/Char/Fn
          // seat answers here instead of refusing.
          if (op === "DIV" || op === "MOD") {
            usedArithCell = true;
            lines.push(`\tmov x0, #${op === "DIV" ? 5 : 8}`,
              "\tbl arith_cell");
          } else if (op === "NEG") {
            usedNeg = true;
            lines.push("\tbl neg_cell");
          } else {
            usedXorval = true;
            lines.push("\tbl xorval_cell");
          }
        } else if (voidSeats && op !== "XORVAL") {
          // Known !_ side (present-narrowing absent
          // side), the x64 reading: the surviving cell
          // stands, NEG of !_ is !_ -- no tag read.
          if (kind === "float") {
            floatSeat.push(`${streamName}: ${op}`);
          }
          if (op === "NEG") {
            lines.push("\tstp xzr, xzr, [x19]");
          } else if (voidSeats === "ab") {
            lines.push("\tadd x19, x19, #16",
              "\tstp xzr, xzr, [x19]");
          } else if (voidSeats === "a") {
            lines.push("\tldp x9, x10, [x19]",
              "\tadd x19, x19, #16",
              "\tstp x9, x10, [x19]");
          } else {
            lines.push("\tadd x19, x19, #16");
          }
        } else if ((op === "DIV" || op === "MOD") &&
                   kind === "float") {
          // float-seat: DIV inline; MOD rides
          // arith_cell's exact-remainder loop
          // (float-seat-aarch64-mod-helper).
          if (op === "MOD") {
            usedArithCell = true;
            lines.push("\tmov x0, #8", "\tbl arith_cell");
          } else {
            emitFloatBinary(streamName, op, maybe,
              operandSeats, u);
          }
        } else if (op === "DIV" || op === "MOD") {
          // snir-typed-divmod-neg-xorval, the x64
          // reading: survival select, divisor-zero and
          // INT_MIN/-1 checks standing (DIV !_ / MOD 0,
          // branched around the sdiv result), then
          // sdiv and, for MOD, msub for the remainder
          // with the dividend's sign. The present
          // branch's tag 1 stands in the left slot
          // (typed-register-notag); the void branch
          // writes its tag explicitly.
          lines.push("\tldr x9, [x19, #16]",
            "\tldr x10, [x19]");
          if (maybe === "a" || maybe === "ab") {
            lines.push("\tldr x11, [x19, #24]",
              "\tcmp x11, #0", `\tb.eq .LmaybeA${u}`);
          }
          if (maybe === "b" || maybe === "ab") {
            lines.push("\tldr x11, [x19, #8]",
              "\tcmp x11, #0", `\tb.eq .LmaybeB${u}`);
          }
          lines.push(`\tcbz x10, .Ldivvoid${u}`,
            "\tcmp x10, #-1",
            `\tb.ne .Ldodiv${u}`,
            "\tmov x11, #1", "\tlsl x11, x11, #63",
            "\tcmp x9, x11",
            `\tb.ne .Ldodiv${u}`);
          if (op === "MOD") {
            lines.push("\tmov x9, #0",
              `\tb .Ldivpresent${u}`);
          } else {
            lines.push(`\tb .Ldivvoid${u}`);
          }
          lines.push(`.Ldodiv${u}:`,
            "\tsdiv x11, x9, x10");
          if (op === "MOD") {
            lines.push("\tmsub x9, x11, x10, x9");
          } else {
            lines.push("\tmov x9, x11");
          }
          // typed-register-notag, the x64 reading:
          // tag 1 stands in the left slot on the
          // present branch (and beside a !_ right
          // side below); payload store only.
          typedRegisterNotag.push(`${streamName}: ${op}`);
          lines.push(`.Ldivpresent${u}:`,
            "\tadd x19, x19, #16",
            "\tstr x9, [x19]", `\tb .Ldone${u}`,
            `.Ldivvoid${u}:`,
            "\tadd x19, x19, #16",
            "\tstp xzr, xzr, [x19]");
          if (maybe) lines.push(`\tb .Ldone${u}`);
          if (maybe === "a" || maybe === "ab") {
            lines.push(`.LmaybeA${u}:`,
              "\tldr x11, [x19, #8]",
              "\tadd x19, x19, #16",
              "\tstp x10, x11, [x19]");
            if (maybe === "ab") lines.push(`\tb .Ldone${u}`);
          }
          if (maybe === "b" || maybe === "ab") {
            lines.push(`.LmaybeB${u}:`,
              "\tadd x19, x19, #16",
              "\tstr x9, [x19]");
          }
          lines.push(`.Ldone${u}:`);
        } else if (op === "NEG" && kind === "float") {
          // float-seat: sign flip in place, the x64
          // reading; tag 3 stands (notag).
          floatSeat.push(`${streamName}: ${op}`);
          typedRegisterNotag.push(`${streamName}: ${op}`);
          lines.push("\tldr x9, [x19]");
          if (maybe) {
            lines.push("\tldr x10, [x19, #8]",
              "\tcmp x10, #0", `\tb.eq .Lnegvoid${u}`);
          }
          lines.push("\tmov x10, #1", "\tlsl x10, x10, #63",
            "\teor x9, x9, x10", "\tstr x9, [x19]");
          if (maybe) {
            lines.push(`\tb .Ldone${u}`,
              `.Lnegvoid${u}:`,
              "\tstp xzr, xzr, [x19]", `.Ldone${u}:`);
          }
        } else if (op === "NEG") {
          // Wrapping neg in place; a MaybeInt side's tag
          // is read once and !_ answers !_ (zeroed, as
          // neg_cell). typed-register-notag: a present
          // side's tag 1 stands in place.
          typedRegisterNotag.push(`${streamName}: ${op}`);
          lines.push("\tldr x9, [x19]");
          if (maybe) {
            lines.push("\tldr x10, [x19, #8]",
              "\tcmp x10, #0", `\tb.eq .Lnegvoid${u}`,
              "\tneg x9, x9",
              "\tstr x9, [x19]", `\tb .Ldone${u}`,
              `.Lnegvoid${u}:`,
              "\tstp xzr, xzr, [x19]", `.Ldone${u}:`);
          } else {
            lines.push("\tneg x9, x9",
              "\tstr x9, [x19]");
          }
        } else if (voidSeats === "ab" ||
                   !maybe && !voidSeats) {
          // Both Void, or Int beside Int: !_ by seat.
          lines.push("\tadd x19, x19, #16",
            "\tstp xzr, xzr, [x19]");
        } else if (voidSeats === "a") {
          lines.push("\tldp x9, x10, [x19]",
            "\tadd x19, x19, #16",
            "\tstp x9, x10, [x19]");
        } else if (voidSeats === "b") {
          lines.push("\tldp x9, x10, [x19, #16]",
            "\tadd x19, x19, #16",
            "\tstp x9, x10, [x19]");
        } else {
          // A MaybeInt side leaves XORVAL open: the tag
          // comparison stands, exactly one present side
          // stands, both present or both !_ is !_.
          lines.push("\tldp x9, x10, [x19]",
            "\tldp x11, x12, [x19, #16]",
            "\tadd x19, x19, #16",
            `\tcbz x12, .Lxorr${u}`,
            `\tcbz x10, .Lxorl${u}`,
            "\tstp xzr, xzr, [x19]", `\tb .Ldone${u}`,
            `.Lxorr${u}:`,
            `\tcbz x10, .Lxorvoid${u}`,
            "\tstp x9, x10, [x19]", `\tb .Ldone${u}`,
            `.Lxorl${u}:`,
            "\tstp x11, x12, [x19]", `\tb .Ldone${u}`,
            `.Lxorvoid${u}:`,
            "\tstp xzr, xzr, [x19]", `.Ldone${u}:`);
        }
      } else if (["CLOSURE", "APPLY", "MAPAPPLY", "ADDR",
                   "SITE", "ISFN", "CHECKFN", "FOLDOP",
                   "PFCMP", "ROWSTEP", "ROWFINISH",
                   "PRODUCT"].includes(op)) {
        // Fn bundle: same helper and discriminator as
        // the x64/LLVM relation row.
        if (op === "APPLY" && directStages !== undefined &&
            directStages.every((n) => defs.has(n))) {
          // named-compose-direct, the x64 reading:
          // drop the compose closure cell under the
          // argument, call each named stage label.
          namedComposeDirect.push(
            `${streamName}: APPLY ${directStages.join(" ")}`);
          lines.push("\tldp x9, x10, [x19]",
            "\tadd x19, x19, #16", "\tstp x9, x10, [x19]");
          for (const n of directStages) {
            lines.push(`\tbl ${defLabel(n)}`);
          }
        } else {
        usedFn.add(op);
        if (op === "MAPAPPLY" || op === "ROWSTEP" ||
            op === "PRODUCT") {
          loopVesselReturn.push(`${streamName}: ${op}`);
        }
        if (op === "CLOSURE") {
          const text = arg as string;
          const cut = text.lastIndexOf(":");
          const name = text.slice(0, cut);
          const n = Number(text.slice(cut + 1));
          loadImm("x0", BigInt(codeIdOf(codeIds, name, op)));
          loadImm("x1", BigInt(n));
          lines.push("\tbl closure_new");
        } else if (op === "CHECKFN") {
          const [idName, voidName] = (arg as string).split(":");
          loadImm("x0", BigInt(codeIdOf(codeIds, idName as string, op)));
          loadImm("x1", BigInt(codeIdOf(codeIds, voidName as string, op)));
          lines.push("\tbl checkfn_cell");
        } else if (op === "APPLY" || op === "FOLDOP" ||
                   op === "PFCMP" || op === "ROWSTEP" ||
                   op === "ROWFINISH" || op === "PRODUCT") {
          loadImm("x0", BigInt(arg as number));
          if (op === "FOLDOP" && mode === "typed" &&
              kind === "float") {
            // float-seat fold, the x64 reading.
            usedTypedFloatFoldop = true;
            floatSeat.push(`${streamName}: ${op}`);
            lines.push("\tbl foldop_float_cell");
          } else if (op === "FOLDOP" && mode === "typed") {
            // snir-typed-foldop-int, the x64 reading:
            // typed Int loop, lodging guard inside the
            // helper falls back to foldop_cell.
            usedTypedFoldop = true;
            lines.push("\tbl foldop_int_cell");
          } else {
            lines.push(`\tbl ${SNIR_CELL_RELATION[op]?.helper}`);
          }
        } else {
          lines.push(`\tbl ${SNIR_CELL_RELATION[op]?.helper}`);
        }
        }
      } else if (op === "DUP") {
        lines.push("\tldp x9, x10, [x19]", "\tsub x19, x19, #16",
          "\tstp x9, x10, [x19]");
      } else if (op === "SWAP") {
        lines.push("\tldp x9, x10, [x19]", "\tldp x11, x12, [x19, #16]",
          "\tstp x11, x12, [x19]", "\tstp x9, x10, [x19, #16]");
      } else if (op === "DROP") {
        lines.push("\tadd x19, x19, #16");
      } else if (op === "PICK") {
        const off = (arg as number) * 16;
        if (off <= 504) lines.push(`\tldp x9, x10, [x19, #${off}]`);
        else {
          loadImm("x11", BigInt(off));
          lines.push("\tadd x11, x19, x11", "\tldp x9, x10, [x11]");
        }
        lines.push("\tsub x19, x19, #16", "\tstp x9, x10, [x19]");
      } else if (op === "SLIDE") {
        const bytes = (arg as number) * 16;
        lines.push("\tldp x9, x10, [x19]");
        if (bytes <= 4095) lines.push(`\tadd x19, x19, #${bytes}`);
        else {
          loadImm("x11", BigInt(bytes));
          lines.push("\tadd x19, x19, x11");
        }
        lines.push("\tstp x9, x10, [x19]");
      } else if (op === "EMIT") {
        // Io bundle, output half: same helper as the
        // x64/LLVM relation row; the value stays.
        usedEmit = true;
        lines.push("\tbl emit_cell");
      } else if (op === "FORCE") {
        // Io bundle, input half: same helper as the
        // x64/LLVM relation row; an address lowers back
        // to the function, a place reads one stdin
        // region word, anything else is !_.
        usedForce = true;
        lines.push("\tbl force_cell");
      } else if (op === "PRESENT") {
        lines.push("\tldr x10, [x19, #8]", "\tcmp x10, #0",
          "\tcset x9, ne", "\tmov x10, #1", "\tstp x9, x10, [x19]");
      } else if (["ADD", "SUB", "MUL", "LT", "LE", "EQ", "DEQ"]
        .includes(op)) {
        if (mode === "typed" && voidSeats) {
          // Known !_ side, the x64 reading.
          if (kind === "float") {
            floatSeat.push(`${streamName}: ${op}`);
          }
          const compare = ["LT", "LE", "EQ", "DEQ"]
            .includes(op);
          if (compare || voidSeats === "ab") {
            lines.push("\tadd x19, x19, #16",
              "\tstp xzr, xzr, [x19]");
          } else if (voidSeats === "a") {
            lines.push("\tldp x9, x10, [x19]",
              "\tadd x19, x19, #16",
              "\tstp x9, x10, [x19]");
          } else {
            lines.push("\tadd x19, x19, #16");
          }
        } else if (mode === "typed" && kind === "float") {
          emitFloatBinary(streamName, op, maybe,
            operandSeats, u);
        } else if (mode === "typed" && kind === "int" && maybe) {
          // snir-maybe-int-arith, the x64 reading: one
          // tag read per MaybeInt side, then the
          // survival select; arithmetic beside !_ leaves
          // the surviving side standing, a comparison
          // beside !_ answers !_.
          const compare = ["LT", "LE", "EQ", "DEQ"].includes(op);
          lines.push("\tldr x9, [x19, #16]", "\tldr x10, [x19]");
          if (maybe !== "b") {
            lines.push("\tldr x11, [x19, #24]",
              "\tcmp x11, #0", `\tb.eq .LmaybeA${u}`);
          }
          if (maybe !== "a") {
            lines.push("\tldr x11, [x19, #8]",
              "\tcmp x11, #0", `\tb.eq .LmaybeB${u}`);
          }
          if (op === "ADD") lines.push("\tadd x9, x9, x10");
          else if (op === "SUB") lines.push("\tsub x9, x9, x10");
          else if (op === "MUL") lines.push("\tmul x9, x9, x10");
          else {
            const cond = op === "LT" ? "lt" : op === "LE" ? "le" : "eq";
            lines.push("\tcmp x9, x10", `\tcset x9, ${cond}`);
          }
          // typed-register-notag, the x64 reading.
          typedRegisterNotag.push(`${streamName}: ${op}`);
          lines.push("\tadd x19, x19, #16",
            "\tstr x9, [x19]", `\tb .Ldone${u}`);
          if (maybe !== "b") {
            lines.push(`.LmaybeA${u}:`);
            if (compare) {
              lines.push("\tadd x19, x19, #16",
                "\tstp xzr, xzr, [x19]");
            } else {
              lines.push("\tldr x11, [x19, #8]",
                "\tadd x19, x19, #16",
                "\tstp x10, x11, [x19]");
            }
            if (maybe === "ab") lines.push(`\tb .Ldone${u}`);
          }
          if (maybe !== "a") {
            lines.push(`.LmaybeB${u}:`, "\tadd x19, x19, #16");
            if (compare) lines.push("\tstp xzr, xzr, [x19]");
            else {
              lines.push("\tstr x9, [x19]");
            }
          }
          lines.push(`.Ldone${u}:`);
        } else if (mode === "typed" && kind === "int") {
          lines.push("\tldr x9, [x19, #16]", "\tldr x10, [x19]");
          if (op === "ADD") lines.push("\tadd x9, x9, x10");
          else if (op === "SUB") lines.push("\tsub x9, x9, x10");
          else if (op === "MUL") lines.push("\tmul x9, x9, x10");
          else {
            const cond = op === "LT" ? "lt" : op === "LE" ? "le" : "eq";
            lines.push("\tcmp x9, x10", `\tcset x9, ${cond}`);
          }
          // typed-register-notag, the x64 reading.
          typedRegisterNotag.push(`${streamName}: ${op}`);
          lines.push("\tadd x19, x19, #16",
            "\tstr x9, [x19]");
        } else {
          if (cellArithHelper && mode !== "typed") {
            // entry-guard-clone clone side: the Cell
            // arithmetic rides arith_cell (full code
            // set, the x64/LLVM Cell reading) instead of
            // refusing -- the absent side of a guard
            // clone is the one stream whose Cell seats
            // are stated by the guard itself.
            usedArithCell = true;
            const code = ["ADD", "SUB", "LT", "MUL", "EQ",
              "DIV", "LE", "DEQ", "MOD"].indexOf(op);
            lines.push(`\tmov x0, #${code}`, "\tbl arith_cell");
          } else {
            refuse(op, mode === "typed" ? "typed seat" : "Cell seat");
          }
        }
      } else if (op === "JMP") {
        if ((arg as number) <= i) lines.push(...vstackCheck);
        lines.push(`\tb ${prefix}_${arg as number}`);
      } else if (op === "JZ") {
        if ((arg as number) <= i) lines.push(...vstackCheck);
        if (mode === "typed" && kind === "float") {
          // float-seat: never an Int zero; drop only.
          floatSeat.push(`${streamName}: ${op}`);
          lines.push("\tadd x19, x19, #16");
        } else if (mode === "typed" && !maybe) {
          lines.push("\tldr x9, [x19]", "\tadd x19, x19, #16",
            `\tcbz x9, ${prefix}_${arg as number}`);
        } else {
          // Cell seat, and the MaybeInt seat of
          // snir-maybe-int-arith alike, as x64: jump
          // only on an Int zero; !_ falls through.
          lines.push("\tldp x9, x10, [x19]", "\tadd x19, x19, #16",
            "\tcmp x10, #1", `\tb.ne .Ldone${u}`,
            `\tcbz x9, ${prefix}_${arg as number}`, `.Ldone${u}:`);
        }
      } else if (op === "CALL") {
        const tailArity = isDef && selfName !== undefined &&
          arg === selfName
          ? selfTailJmpArity(prog, selfName, stream, i)
          : undefined;
        if (tailArity !== undefined) {
          // snir-self-tail-jmp, the x64 reading: copy the
          // arg row over the mouth row, drop the arg
          // copies, branch to the body head. Depth (x20)
          // and the saved x29/x30 stand; the SLIDE/RET
          // after this site stays for the other entries.
          selfTailJmp.push(selfName as string);
          lines.push(`\t// snir-self-tail-jmp ${selfName}`);
          for (let j = 0; j < tailArity; j++) {
            const src = (tailArity - 1 - j) * 16;
            const dst = (2 * tailArity - 1 - j) * 16;
            if (src <= 504 && dst <= 504) {
              lines.push(`\tldp x9, x10, [x19, #${src}]`,
                `\tstp x9, x10, [x19, #${dst}]`);
            } else {
              loadImm("x11", BigInt(src));
              lines.push("\tadd x11, x19, x11",
                "\tldp x9, x10, [x11]");
              loadImm("x11", BigInt(dst));
              lines.push("\tadd x11, x19, x11",
                "\tstp x9, x10, [x11]");
            }
          }
          const bytes = tailArity * 16;
          if (bytes <= 4095) lines.push(`\tadd x19, x19, #${bytes}`);
          else {
            loadImm("x11", BigInt(bytes));
            lines.push("\tadd x19, x19, x11");
          }
          lines.push(...vstackCheck, `\tb ${prefix}_0`);
        } else {
          lines.push(`\tbl ${defLabel(arg as string)}`);
        }
      } else if (op === "RET") {
        if (isDef) {
          lines.push("\tsub x20, x20, #1",
            "\tldp x29, x30, [sp], #16");
        }
        lines.push("\tret");
      } else if (op === "HALT") {
        lines.push("\tmov x0, #0", "\tldr x10, [x19, #8]",
          "\tcmp x10, #1", `\tb.ne .Ldone${u}`,
          "\tldr x0, [x19]", `.Ldone${u}:`,
          "\tmov x8, #93", "\tsvc #0");
      } else {
        // The refusal names the mutual relation that
        // closes this seat: the shared Cell helper and
        // the bundle whose bodies land it on AArch64.
        const r = SNIR_CELL_RELATION[op];
        refuse(op, r
          ? `word (relation ${r.helper} ${r.arg}, ` +
            `${r.bundle} bundle)`
          : "word");
      }
    });
  };
  emitStream(main, "main", false);
  for (const [name, stream] of defs) {
    lines.push(`${defLabel(name)}:`,
      "\tstp x29, x30, [sp, #-16]!",
      "\tadd x20, x20, #1");
    loadImm("x9", 100000n);
    lines.push("\tcmp x20, x9",
      "\tb.hi depth_overflow",
      ...vstackCheck);
    const guard = guardClones.get(name);
    if (!guard) {
      emitStream(stream, defLabel(name), true, name);
      continue;
    }
    // entry-guard-clone, the x64 reading: checked
    // mouth tags select the present side, any other
    // tag the clone, whose Cell arithmetic rides
    // arith_cell instead of refusing.
    lines.push(`\t// entry-guard-clone ${name}`);
    guard.checks.forEach((check, ci) => {
      const off = (guard.arity - 1 - check.mouth) * 16 + 8;
      const next = ci + 1 < guard.checks.length
        ? `${defLabel(name)}_guard_${ci + 1}`
        : `${defLabel(name)}_present_0`;
      if (off <= 504) lines.push(`\tldr x9, [x19, #${off}]`);
      else {
        loadImm("x11", BigInt(off));
        lines.push("\tadd x11, x19, x11", "\tldr x9, [x11]");
      }
      for (const tag of check.tags) {
        lines.push(`\tcmp x9, #${tag}`, `\tb.eq ${next}`);
      }
      lines.push(`\tb ${defLabel(name)}_clone`);
      if (ci + 1 < guard.checks.length) {
        lines.push(`${defLabel(name)}_guard_${ci + 1}:`);
      }
    });
    emitStream(guard.present, `${defLabel(name)}_present`,
      true, name);
    lines.push(`\tb ${defLabel(name)}_guard_end`,
      `${defLabel(name)}_clone:`);
    emitStream(stream, defLabel(name), true, name, true);
    lines.push(`${defLabel(name)}_guard_end:`);
  }
  // Fn bundle dependencies: closure/row machinery
  // allocates through the arena; the fold/pf kernels
  // read arith_cell (full code set) and deep_eq.
  if ([...usedFn].some((w) =>
    ["CLOSURE", "APPLY", "MAPAPPLY", "ROWSTEP",
     "ROWFINISH", "PRODUCT", "CHECKFN"].includes(w))) {
    usedAlloc = true;
  }
  if (usedFn.has("FOLDOP") || usedFn.has("PFCMP")) {
    usedArithCell = true;
  }
  if (usedAlloc) {
    // Arena/seq bundle bodies, generated from the same
    // relation as x64: alloc bumps a 1GiB arena
    // (overflow exits 99), list_new pops n cells into
    // one vessel object [len, cells...], struct_new
    // pops n (id, value) pairs into pair objects,
    // keeping !_ field seats. Only the bodies
    // a used word needs are emitted.
    lines.push(
      "// alloc: x0 = bytes -> x0 = ptr (bump arena).",
      "alloc:",
      "\tadrp x9, heap_ptr",
      "\tadd x9, x9, :lo12:heap_ptr",
      "\tldr x10, [x9]",
      "\tadd x11, x0, #15",
      "\tand x11, x11, #-16",
      "\tadd x11, x10, x11",
      "\tadrp x12, arena_end",
      "\tadd x12, x12, :lo12:arena_end",
      "\tcmp x11, x12",
      "\tb.hi arena_oom",
      "\tstr x11, [x9]",
      "\tmov x0, x10",
      "\tret",
      "arena_oom:",
      "\tmov x0, #99", "\tmov x8, #93", "\tsvc #0",
    );
    if (usedListNew) lines.push(
      "// list_new: x0 = n, x1 = tag (2 list / 4 Str).",
      "// Pop n cells, push one vessel cell.",
      "list_new:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tmov x21, x0",
      "\tmov x23, x1",
      "\tadd x0, x21, #1",
      "\tlsl x0, x0, #4",
      "\tbl alloc",
      "\tmov x22, x0",
      "\tstr x21, [x22]",
      "\tmov x24, #0",
      ".Llist_loop:",
      "\tcmp x24, x21",
      "\tb.hs .Llist_done",
      "\tsub x9, x21, x24",
      "\tsub x9, x9, #1",
      "\tlsl x9, x9, #4",
      "\tadd x9, x19, x9",
      "\tldp x10, x11, [x9]",
      "\tlsl x9, x24, #4",
      "\tadd x9, x22, x9",
      "\tstp x10, x11, [x9, #16]",
      "\tadd x24, x24, #1",
      "\tb .Llist_loop",
      ".Llist_done:",
      "\tlsl x9, x21, #4",
      "\tadd x19, x19, x9",
      "\tsub x19, x19, #16",
      "\tstp x22, x23, [x19]",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
    );
    if (usedStructNew) lines.push(
      "// struct_new: x0 = n (field-id, value) pairs on",
      "// the stack, first pair deepest. A !_ field keeps",
      "// its seat (struct-field-void-seat, as x64).",
      "struct_new:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tmov x21, x0",
      "\tmov x23, x21",
      "\tcbz x23, .Lstruct_void",
      "\tadd x0, x23, #1",
      "\tlsl x0, x0, #4",
      "\tbl alloc",
      "\tmov x22, x0",
      "\tstr x23, [x22]",
      "\tmov x23, #0",
      "\tmov x24, #0",
      ".Lstruct_loop:",
      "\tcmp x24, x21",
      "\tb.hs .Lstruct_done",
      "\tmov x0, #48",
      "\tbl alloc",
      "\tmov x10, #2",
      "\tstr x10, [x0]",
      "\tsub x9, x21, x24",
      "\tsub x9, x9, #1",
      "\tlsl x9, x9, #5",
      "\tadd x9, x19, x9",
      "\tldp x10, x11, [x9, #16]",
      "\tstp x10, x11, [x0, #16]",
      "\tldp x10, x11, [x9]",
      "\tstp x10, x11, [x0, #32]",
      "\tlsl x9, x23, #4",
      "\tadd x9, x22, x9",
      "\tmov x10, #2",
      "\tstp x0, x10, [x9, #16]",
      "\tadd x23, x23, #1",
      ".Lstruct_next:",
      "\tadd x24, x24, #1",
      "\tb .Lstruct_loop",
      ".Lstruct_done:",
      "\tlsl x9, x21, #5",
      "\tadd x19, x19, x9",
      "\tsub x19, x19, #16",
      "\tmov x10, #6",
      "\tstp x22, x10, [x19]",
      "\tb .Lstruct_ret",
      ".Lstruct_void:",
      "\tlsl x9, x21, #5",
      "\tadd x19, x19, x9",
      "\tsub x19, x19, #16",
      "\tstp xzr, xzr, [x19]",
      ".Lstruct_ret:",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
    );
    if (usedSeq || usedRange) lines.push(
      "// Range machinery bodies: same descriptor layout",
      "// [6 start op operand end hasEnd char] and index",
      "// arithmetic as x64. The seq helpers' range seat and",
      "// the range bundle words share these bodies.",
      "// view_new: x0=len x1=base x2=offset x3=base tag.",
      "view_new:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tmov x21, x0",
      "\tmov x22, x1",
      "\tmov x23, x2",
      "\tmov x24, x3",
      "\tmov x0, #32",
      "\tbl alloc",
      "\tstp x21, x22, [x0]",
      "\tstp x23, x24, [x0, #16]",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      "// range_crossed: x0 = obj, x1 = term -> x0 = 1/0.",
      "range_crossed:",
      "\tldr x9, [x0, #40]",
      "\tcbz x9, .Lcross_a_no",
      "\tldr x9, [x0, #32]",
      "\tldr x10, [x0, #8]",
      "\tcmp x9, x10",
      "\tb.lt .Lcross_a_desc",
      "\tcmp x1, x9",
      "\tb.gt .Lcross_a_yes",
      "\tb .Lcross_a_no",
      ".Lcross_a_desc:",
      "\tcmp x1, x9",
      "\tb.lt .Lcross_a_yes",
      ".Lcross_a_no:",
      "\tmov x0, #0",
      "\tret",
      ".Lcross_a_yes:",
      "\tmov x0, #1",
      "\tret",
      "// range_next: x0 = obj, x1 = cur -> x0 = next,",
      "// x1 = 1 ok / 0 no arrow (overflow, bad char, /0).",
      "range_next:",
      "\tldr x9, [x0, #16]",
      "\tldr x10, [x0, #24]",
      "\tcmp x9, #0",
      "\tb.eq .Lnext_a_unit",
      "\tcmp x9, #1",
      "\tb.eq .Lnext_a_add",
      "\tcmp x9, #2",
      "\tb.eq .Lnext_a_sub",
      "\tcmp x9, #3",
      "\tb.eq .Lnext_a_mul",
      "\tcmp x9, #4",
      "\tb.eq .Lnext_a_div",
      "\tcmp x9, #5",
      "\tb.eq .Lnext_a_pow",
      "\tb .Lnext_a_none",
      ".Lnext_a_unit:",
      "\tldr x11, [x0, #32]",
      "\tldr x12, [x0, #8]",
      "\tcmp x11, x12",
      "\tb.lt .Lnext_a_down",
      "\tadd x11, x1, #1",
      "\tb .Lnext_a_check",
      ".Lnext_a_down:",
      "\tsub x11, x1, #1",
      "\tb .Lnext_a_check",
      ".Lnext_a_add:",
      "\tadds x11, x1, x10",
      "\tb.vs .Lnext_a_none",
      "\tb .Lnext_a_check",
      ".Lnext_a_sub:",
      "\tsubs x11, x1, x10",
      "\tb.vs .Lnext_a_none",
      "\tb .Lnext_a_check",
      ".Lnext_a_mul:",
      "\tmul x11, x1, x10",
      "\tsmulh x12, x1, x10",
      "\tasr x13, x11, #63",
      "\tcmp x12, x13",
      "\tb.ne .Lnext_a_none",
      "\tb .Lnext_a_check",
      ".Lnext_a_div:",
      "\tcbz x10, .Lnext_a_none",
      "\tcmp x10, #-1",
      "\tb.ne .Lnext_a_dodiv",
      "\tmov x12, #-9223372036854775808",
      "\tcmp x1, x12",
      "\tb.eq .Lnext_a_none",
      ".Lnext_a_dodiv:",
      "\tsdiv x11, x1, x10",
      "\tb .Lnext_a_check",
      ".Lnext_a_pow:",
      "\tcmp x10, #0",
      "\tb.lt .Lnext_a_none",
      "\tcmp x1, #-1",
      "\tb.lt .Lnext_a_pow_big",
      "\tcmp x1, #1",
      "\tb.gt .Lnext_a_pow_big",
      "\tcbz x1, .Lnext_a_pow_zero",
      "\tcmp x1, #1",
      "\tb.eq .Lnext_a_pow_one",
      "\tand x11, x10, #1",
      "\tcbz x11, .Lnext_a_pow_one",
      "\tmov x11, #-1",
      "\tb .Lnext_a_check",
      ".Lnext_a_pow_zero:",
      "\tcbz x10, .Lnext_a_pow_one",
      "\tmov x11, #0",
      "\tb .Lnext_a_check",
      ".Lnext_a_pow_one:",
      "\tmov x11, #1",
      "\tb .Lnext_a_check",
      ".Lnext_a_pow_big:",
      "\tcmp x10, #64",
      "\tb.gt .Lnext_a_none",
      "\tmov x11, #1",
      "\tmov x12, x10",
      ".Lnext_a_pow_loop:",
      "\tcbz x12, .Lnext_a_check",
      "\tmul x13, x11, x1",
      "\tsmulh x14, x11, x1",
      "\tasr x15, x13, #63",
      "\tcmp x14, x15",
      "\tb.ne .Lnext_a_none",
      "\tmov x11, x13",
      "\tsub x12, x12, #1",
      "\tb .Lnext_a_pow_loop",
      ".Lnext_a_check:",
      "\tldr x12, [x0, #48]",
      "\tcbz x12, .Lnext_a_ok",
      "\tcmp x11, #0",
      "\tb.lt .Lnext_a_none",
      "\tldr x12, =1114111",
      "\tcmp x11, x12",
      "\tb.gt .Lnext_a_none",
      "\tmov x12, #55296",
      "\tcmp x11, x12",
      "\tb.lt .Lnext_a_ok",
      "\tmov x12, #57343",
      "\tcmp x11, x12",
      "\tb.le .Lnext_a_none",
      ".Lnext_a_ok:",
      "\tmov x0, x11",
      "\tmov x1, #1",
      "\tret",
      ".Lnext_a_none:",
      "\tmov x1, #0",
      "\tret",
      "// range_count: x0 = obj, x1 = cap -> x0 = count",
      "// (<= cap), x1 = 1 complete / 0 cut by the cap.",
      "range_count:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tmov x21, x0",
      "\tmov x22, x1",
      "\tldr x23, [x21, #8]",
      "\tmov x24, #0",
      ".Lrcount_a_loop:",
      "\tmov x0, x21",
      "\tmov x1, x23",
      "\tbl range_crossed",
      "\tcbnz x0, .Lrcount_a_complete",
      "\tadd x24, x24, #1",
      "\tmov x0, x21",
      "\tmov x1, x23",
      "\tbl range_next",
      "\tcbz x1, .Lrcount_a_complete",
      "\tcmp x0, x23",
      "\tb.eq .Lrcount_a_complete",
      "\tcmp x24, x22",
      "\tb.hs .Lrcount_a_atcap",
      "\tmov x23, x0",
      "\tb .Lrcount_a_loop",
      ".Lrcount_a_atcap:",
      "\tmov x1, x0",
      "\tmov x0, x21",
      "\tbl range_crossed",
      "\tcbnz x0, .Lrcount_a_complete",
      "\tmov x0, x24",
      "\tmov x1, #0",
      "\tb .Lrcount_a_ret",
      ".Lrcount_a_complete:",
      "\tmov x0, x24",
      "\tmov x1, #1",
      ".Lrcount_a_ret:",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      "// range_store: x0 = obj, x1 = dest qwords,",
      "// x2 = count. Store the first count terms.",
      "range_store:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tstp x25, x26, [sp, #-16]!",
      "\tmov x21, x0",
      "\tmov x22, x1",
      "\tmov x23, x2",
      "\tldr x24, [x21, #8]",
      "\tmov x25, #0",
      ".Lrstore_a_loop:",
      "\tcmp x25, x23",
      "\tb.hs .Lrstore_a_done",
      "\tlsl x9, x25, #3",
      "\tadd x9, x22, x9",
      "\tstr x24, [x9]",
      "\tadd x25, x25, #1",
      "\tcmp x25, x23",
      "\tb.hs .Lrstore_a_done",
      "\tmov x0, x21",
      "\tmov x1, x24",
      "\tbl range_next",
      "\tcbz x1, .Lrstore_a_done",
      "\tmov x24, x0",
      "\tb .Lrstore_a_loop",
      ".Lrstore_a_done:",
      "\tldp x25, x26, [sp], #16",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      "// range_term_at: x0 = obj, x1 = index (may be",
      "// negative) -> x0 = code, x1 = tag (1/5),",
      "// x2 = 1 found / 0.",
      "range_term_at:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tmov x21, x0",
      "\tmov x22, x1",
      "\tcmp x22, #0",
      "\tb.lt .Lrterm_a_neg",
      ".Lrterm_a_pos:",
      "\tldr x9, =1000000",
      "\tcmp x22, x9",
      "\tb.gt .Lrterm_a_none",
      "\tldr x23, [x21, #8]",
      "\tmov x24, #0",
      ".Lrterm_a_loop:",
      "\tmov x0, x21",
      "\tmov x1, x23",
      "\tbl range_crossed",
      "\tcbnz x0, .Lrterm_a_none",
      "\tcmp x24, x22",
      "\tb.eq .Lrterm_a_found",
      "\tmov x0, x21",
      "\tmov x1, x23",
      "\tbl range_next",
      "\tcbz x1, .Lrterm_a_none",
      "\tcmp x0, x23",
      "\tb.eq .Lrterm_a_none",
      "\tmov x23, x0",
      "\tadd x24, x24, #1",
      "\tb .Lrterm_a_loop",
      ".Lrterm_a_found:",
      "\tmov x0, x23",
      "\tldr x9, [x21, #48]",
      "\tcbz x9, .Lrterm_a_int",
      "\tmov x1, #5",
      "\tb .Lrterm_a_ok",
      ".Lrterm_a_int:",
      "\tmov x1, #1",
      ".Lrterm_a_ok:",
      "\tmov x2, #1",
      "\tb .Lrterm_a_ret",
      ".Lrterm_a_neg:",
      "\tmov x0, x21",
      "\tldr x1, =100000",
      "\tbl range_count",
      "\tcbz x1, .Lrterm_a_none",
      "\tadd x0, x0, x22",
      "\tcmp x0, #0",
      "\tb.lt .Lrterm_a_none",
      "\tmov x22, x0",
      "\tb .Lrterm_a_pos",
      ".Lrterm_a_none:",
      "\tmov x2, #0",
      ".Lrterm_a_ret:",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      "// slice_cell: x0 = mode (0 slice, 1 one, 2 spread,",
      "// 3 materialize, 4 tail-range internal). Stack by",
      "// mode: 0: target from to|void; 1/2/4: target",
      "// at/from; 3: target. Locals at sp: 0 len, 8 start,",
      "// 16 last, 24 step, 32 count, 40 terms, 48 target",
      "// payload, 56 target tag, 64 from, 72 to, 80 hasTo,",
      "// 88 needsFull.",
      "slice_cell:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tsub sp, sp, #96",
      "\tmov x21, x0",
      "\tstr xzr, [sp, #40]",
      "\tcmp x21, #0",
      "\tb.eq .Lslice_a_m0",
      "\tcmp x21, #3",
      "\tb.eq .Lslice_a_m3",
      "\tldp x9, x10, [x19]",
      "\tldp x11, x12, [x19, #16]",
      "\tadd x19, x19, #16",
      "\tcmp x10, #1",
      "\tb.ne .Lslice_a_void",
      "\tstr x9, [sp, #64]",
      "\tstp x11, x12, [sp, #48]",
      "\tstr xzr, [sp, #80]",
      "\tcmp x21, #1",
      "\tb.ne .Lslice_a_have",
      "\tstr x9, [sp, #72]",
      "\tmov x9, #1",
      "\tstr x9, [sp, #80]",
      "\tb .Lslice_a_have",
      ".Lslice_a_m3:",
      "\tldp x11, x12, [x19]",
      "\tstp x11, x12, [sp, #48]",
      "\tstr xzr, [sp, #64]",
      "\tstr xzr, [sp, #80]",
      "\tb .Lslice_a_have",
      ".Lslice_a_m0:",
      "\tldp x9, x10, [x19]",
      "\tldp x11, x12, [x19, #16]",
      "\tldp x13, x14, [x19, #32]",
      "\tadd x19, x19, #32",
      "\tcmp x12, #1",
      "\tb.ne .Lslice_a_void",
      "\tstr x11, [sp, #64]",
      "\tstp x13, x14, [sp, #48]",
      "\tcbz x10, .Lslice_a_toend",
      "\tcmp x10, #1",
      "\tb.ne .Lslice_a_void",
      "\tstr x9, [sp, #72]",
      "\tmov x9, #1",
      "\tstr x9, [sp, #80]",
      "\tb .Lslice_a_have",
      ".Lslice_a_toend:",
      "\tstr xzr, [sp, #80]",
      ".Lslice_a_have:",
      "\tldr x9, [sp, #56]",
      "\tcmp x9, #10",
      "\tb.eq .Lslice_a_place",
      "\tcbz x9, .Lslice_a_void",
      "\tcmp x9, #11",
      "\tb.eq .Lslice_a_seqlen",
      "\tcmp x9, #2",
      "\tb.eq .Lslice_a_seqlen",
      "\tcmp x9, #4",
      "\tb.eq .Lslice_a_seqlen",
      "\tcmp x9, #6",
      "\tb.eq .Lslice_a_seqlen",
      "\tcmp x9, #7",
      "\tb.eq .Lslice_a_rangelen",
      "\tcmp x9, #1",
      "\tb.eq .Lslice_a_scalarlen",
      "\tcmp x9, #3",
      "\tb.eq .Lslice_a_scalarlen",
      "\tcmp x9, #5",
      "\tb.eq .Lslice_a_scalarlen",
      "\tcmp x9, #8",
      "\tb.ne .Lslice_a_void",
      "\tcmp x21, #2",
      "\tb.ne .Lslice_a_void",
      "\tb .Lslice_a_empty_vessel",
      ".Lslice_a_seqlen:",
      "\tldr x9, [sp, #48]",
      "\tldr x9, [x9]",
      "\tstr x9, [sp, #0]",
      "\tb .Lslice_a_indices",
      ".Lslice_a_scalarlen:",
      "\tcbnz x21, .Lslice_a_scalar_ok",
      "\tldr x9, [sp, #56]",
      "\tcmp x9, #1",
      "\tb.ne .Lslice_a_void",
      ".Lslice_a_scalar_ok:",
      "\tmov x9, #1",
      "\tstr x9, [sp, #0]",
      "\tb .Lslice_a_indices",
      ".Lslice_a_rangelen:",
      "\tcmp x21, #1",
      "\tb.ne .Lslice_a_range_capcalc",
      "\tldr x9, [sp, #64]",
      "\tldr x10, =1000000",
      "\tcmp x9, x10",
      "\tb.gt .Lslice_a_void",
      ".Lslice_a_range_capcalc:",
      "\tmov x9, #1",
      "\tstr x9, [sp, #88]",
      "\tldr x22, =100000",
      "\tcbnz x21, .Lslice_a_range_fullcap",
      "\tldr x22, =100001",
      ".Lslice_a_range_fullcap:",
      "\tldr x9, [sp, #80]",
      "\tcbz x9, .Lslice_a_rangecap",
      "\tldr x9, [sp, #64]",
      "\tcmp x9, #0",
      "\tb.lt .Lslice_a_rangecap",
      "\tldr x10, [sp, #72]",
      "\tcmp x10, #0",
      "\tb.lt .Lslice_a_rangecap",
      "\tstr xzr, [sp, #88]",
      "\tcmp x9, x10",
      "\tb.ge .Lslice_a_range_mm",
      "\tmov x11, x9",
      "\tmov x9, x10",
      "\tmov x10, x11",
      ".Lslice_a_range_mm:",
      "\tldr x11, =100000",
      "\tadd x10, x10, x11",
      "\tcmp x9, x10",
      "\tb.le .Lslice_a_range_capset",
      "\tmov x9, x10",
      ".Lslice_a_range_capset:",
      "\tadd x22, x9, #1",
      ".Lslice_a_rangecap:",
      "\tldr x0, [sp, #48]",
      "\tmov x1, x22",
      "\tbl range_count",
      "\tldr x9, [sp, #88]",
      "\tcbz x9, .Lslice_a_range_store",
      "\tcbz x1, .Lslice_a_void",
      ".Lslice_a_range_store:",
      "\tstr x0, [sp, #0]",
      "\tadd x0, x0, #1",
      "\tlsl x0, x0, #3",
      "\tbl alloc",
      "\tstr x0, [sp, #40]",
      "\tmov x1, x0",
      "\tldr x0, [sp, #48]",
      "\tldr x2, [sp, #0]",
      "\tbl range_store",
      ".Lslice_a_indices:",
      "\tldr x9, [sp, #64]",
      "\tcmp x9, #0",
      "\tb.ge .Lslice_a_start",
      "\tldr x10, [sp, #0]",
      "\tadd x9, x9, x10",
      ".Lslice_a_start:",
      "\tstr x9, [sp, #8]",
      "\tcmp x9, #0",
      "\tb.lt .Lslice_a_empty",
      "\tldr x10, [sp, #0]",
      "\tcmp x9, x10",
      "\tb.hs .Lslice_a_empty",
      "\tldr x9, [sp, #80]",
      "\tcbz x9, .Lslice_a_last_end",
      "\tldr x9, [sp, #72]",
      "\tcmp x9, #0",
      "\tb.ge .Lslice_a_last",
      "\tldr x10, [sp, #0]",
      "\tadd x9, x9, x10",
      "\tb .Lslice_a_last",
      ".Lslice_a_last_end:",
      "\tldr x9, [sp, #0]",
      "\tsub x9, x9, #1",
      ".Lslice_a_last:",
      "\tstr x9, [sp, #16]",
      "\tldr x10, [sp, #8]",
      "\tcmp x9, x10",
      "\tb.ge .Lslice_a_step_down",
      "\tmov x9, #-1",
      "\tstr x9, [sp, #24]",
      "\tldr x9, [sp, #16]",
      "\tcmp x9, #0",
      "\tb.ge .Lslice_a_count",
      "\tstr xzr, [sp, #16]",
      "\tb .Lslice_a_count",
      ".Lslice_a_step_down:",
      "\tmov x9, #1",
      "\tstr x9, [sp, #24]",
      "\tldr x10, [sp, #0]",
      "\tsub x10, x10, #1",
      "\tldr x9, [sp, #16]",
      "\tcmp x9, x10",
      "\tb.le .Lslice_a_count",
      "\tstr x10, [sp, #16]",
      ".Lslice_a_count:",
      "\tldr x9, [sp, #16]",
      "\tldr x10, [sp, #8]",
      "\tsub x9, x9, x10",
      "\tcmp x9, #0",
      "\tb.ge .Lslice_a_count2",
      "\tneg x9, x9",
      ".Lslice_a_count2:",
      "\tadd x9, x9, #1",
      "\tstr x9, [sp, #32]",
      "\tldr x10, [sp, #56]",
      "\tcmp x10, #7",
      "\tb.ne .Lslice_a_shape",
      "\tldr x10, =100000",
      "\tcmp x9, x10",
      "\tb.gt .Lslice_a_void",
      ".Lslice_a_shape:",
      "\tldr x9, [sp, #56]",
      "\tcmp x9, #6",
      "\tb.eq .Lslice_a_build_struct",
      "\tcmp x21, #1",
      "\tb.eq .Lslice_a_one",
      "\tldr x9, [sp, #32]",
      "\tcmp x9, #1",
      "\tb.eq .Lslice_a_single",
      "\tb .Lslice_a_build_seq",
      ".Lslice_a_one:",
      "\tldr x9, [sp, #56]",
      "\tcmp x9, #4",
      "\tb.eq .Lslice_a_single",
      "\tcmp x9, #2",
      "\tb.eq .Lslice_a_build_seq",
      "\tcmp x9, #7",
      "\tb.eq .Lslice_a_build_seq",
      "\tb .Lslice_a_single",
      ".Lslice_a_single:",
      "\tcmp x21, #3",
      "\tb.ne .Lslice_a_single_m4",
      "\tldr x9, [sp, #56]",
      "\tcmp x9, #2",
      "\tb.eq .Lslice_a_build_seq",
      "\tcmp x9, #11",
      "\tb.eq .Lslice_a_build_seq",
      "\tb .Lslice_a_single_elem",
      ".Lslice_a_single_m4:",
      "\tcmp x21, #4",
      "\tb.eq .Lslice_a_build_seq",
      "\tcmp x21, #2",
      "\tb.ne .Lslice_a_single_m0",
      "\tldr x9, [sp, #56]",
      "\tcmp x9, #1",
      "\tb.eq .Lslice_a_single_elem",
      "\tcmp x9, #3",
      "\tb.eq .Lslice_a_single_elem",
      "\tcmp x9, #5",
      "\tb.eq .Lslice_a_single_elem",
      "\tb .Lslice_a_build_seq",
      ".Lslice_a_single_m0:",
      "\tcbnz x21, .Lslice_a_single_elem",
      "\tldr x9, [sp, #56]",
      "\tcmp x9, #2",
      "\tb.eq .Lslice_a_single_check",
      "\tcmp x9, #11",
      "\tb.ne .Lslice_a_single_elem",
      ".Lslice_a_single_check:",
      "\tldr x0, [sp, #8]",
      "\tbl slice_elem",
      "\tcmp x1, #2",
      "\tb.eq .Lslice_a_build_seq",
      "\tcmp x1, #4",
      "\tb.eq .Lslice_a_build_seq",
      "\tcmp x1, #6",
      "\tb.eq .Lslice_a_build_seq",
      "\tcmp x1, #7",
      "\tb.eq .Lslice_a_build_seq",
      "\tcmp x1, #8",
      "\tb.eq .Lslice_a_build_seq",
      "\tcmp x1, #9",
      "\tb.eq .Lslice_a_build_seq",
      "\tcmp x1, #10",
      "\tb.eq .Lslice_a_build_seq",
      "\tcmp x1, #11",
      "\tb.eq .Lslice_a_build_seq",
      "\tb .Lslice_a_single_elem",
      ".Lslice_a_single_elem:",
      "\tldr x0, [sp, #8]",
      "\tbl slice_elem",
      "\tstp x0, x1, [x19]",
      "\tb .Lslice_a_ret",
      ".Lslice_a_build_struct:",
      "\tmov x24, #6",
      "\tb .Lslice_a_build",
      ".Lslice_a_build_seq:",
      "\tmov x24, #2",
      "\tcbz x21, .Lslice_a_strtag",
      "\tcmp x21, #2",
      "\tb.ne .Lslice_a_build",
      ".Lslice_a_strtag:",
      "\tldr x9, [sp, #56]",
      "\tcmp x9, #4",
      "\tb.eq .Lslice_a_strtag_yes",
      "\tcmp x9, #11",
      "\tb.ne .Lslice_a_build",
      "\tldr x9, [sp, #48]",
      "\tldr x9, [x9, #24]",
      "\tcmp x9, #4",
      "\tb.ne .Lslice_a_build",
      ".Lslice_a_strtag_yes:",
      "\tmov x24, #4",
      ".Lslice_a_build:",
      "\tcmp x21, #3",
      "\tb.eq .Lslice_a_copy_build",
      "\tldr x9, [sp, #24]",
      "\tcmp x9, #1",
      "\tb.ne .Lslice_a_copy_build",
      "\tldr x9, [sp, #56]",
      "\tcmp x9, #2",
      "\tb.eq .Lslice_a_view_build",
      "\tcmp x9, #4",
      "\tb.eq .Lslice_a_view_build",
      "\tcmp x9, #11",
      "\tb.ne .Lslice_a_copy_build",
      ".Lslice_a_view_build:",
      "\tldr x0, [sp, #32]",
      "\tldr x1, [sp, #48]",
      "\tldr x2, [sp, #8]",
      "\tldr x9, [sp, #56]",
      "\tcmp x9, #11",
      "\tb.ne .Lslice_a_view_go",
      "\tldr x9, [x1, #16]",
      "\tadd x2, x2, x9",
      "\tldr x1, [x1, #8]",
      ".Lslice_a_view_go:",
      "\tmov x3, x24",
      "\tbl view_new",
      "\tmov x9, #11",
      "\tstp x0, x9, [x19]",
      "\tb .Lslice_a_ret",
      ".Lslice_a_copy_build:",
      "\tldr x0, [sp, #32]",
      "\tadd x0, x0, #1",
      "\tlsl x0, x0, #4",
      "\tbl alloc",
      "\tmov x23, x0",
      "\tldr x9, [sp, #32]",
      "\tstr x9, [x23]",
      "\tmov x22, #0",
      ".Lslice_a_copy:",
      "\tldr x9, [sp, #32]",
      "\tcmp x22, x9",
      "\tb.hs .Lslice_a_built",
      "\tldr x9, [sp, #24]",
      "\tmul x0, x22, x9",
      "\tldr x9, [sp, #8]",
      "\tadd x0, x0, x9",
      "\tbl slice_elem",
      "\tlsl x9, x22, #4",
      "\tadd x9, x23, x9",
      "\tstp x0, x1, [x9, #16]",
      "\tadd x22, x22, #1",
      "\tb .Lslice_a_copy",
      ".Lslice_a_built:",
      "\tstp x23, x24, [x19]",
      "\tb .Lslice_a_ret",
      ".Lslice_a_empty:",
      "\tcmp x21, #4",
      "\tb.eq .Lslice_a_empty_vessel",
      "\tcmp x21, #2",
      "\tb.ne .Lslice_a_void",
      "\tldr x9, [sp, #56]",
      "\tcmp x9, #6",
      "\tb.eq .Lslice_a_void",
      "\tcmp x9, #11",
      "\tb.eq .Lslice_a_empty_vessel",
      "\tcmp x9, #2",
      "\tb.eq .Lslice_a_empty_vessel",
      "\tcmp x9, #4",
      "\tb.eq .Lslice_a_empty_vessel",
      "\tcmp x9, #7",
      "\tb.eq .Lslice_a_empty_vessel",
      "\tcmp x9, #1",
      "\tb.eq .Lslice_a_empty_vessel",
      "\tcmp x9, #3",
      "\tb.eq .Lslice_a_empty_vessel",
      "\tcmp x9, #5",
      "\tb.ne .Lslice_a_void",
      ".Lslice_a_empty_vessel:",
      "\tmov x0, #16",
      "\tbl alloc",
      "\tstr xzr, [x0]",
      "\tmov x9, #2",
      "\tstp x0, x9, [x19]",
      "\tldr x9, [sp, #56]",
      "\tcmp x9, #4",
      "\tb.eq .Lslice_a_empty_str",
      "\tcmp x9, #11",
      "\tb.ne .Lslice_a_ret",
      "\tldr x9, [sp, #48]",
      "\tldr x9, [x9, #24]",
      "\tcmp x9, #4",
      "\tb.ne .Lslice_a_ret",
      ".Lslice_a_empty_str:",
      "\tmov x9, #4",
      "\tstr x9, [x19, #8]",
      "\tb .Lslice_a_ret",
      ".Lslice_a_place:",
      "\tcmp x21, #3",
      "\tb.eq .Lslice_a_ret",
      "\tldr x9, [sp, #64]",
      "\tcmp x9, #0",
      "\tb.lt .Lslice_a_void",
      "\tcmp x21, #1",
      "\tb.eq .Lslice_a_place_one",
      "\tcbnz x21, .Lslice_a_place_advance",
      "\tldr x9, [sp, #80]",
      "\tcbnz x9, .Lslice_a_void",
      ".Lslice_a_place_advance:",
      "\tldr x9, [sp, #64]",
      "\tlsl x9, x9, #3",
      "\tldr x10, [sp, #48]",
      "\tadd x9, x10, x9",
      "\tmov x10, #10",
      "\tstp x9, x10, [x19]",
      "\tb .Lslice_a_ret",
      ".Lslice_a_place_one:",
      "\tmov x0, #32",
      "\tbl alloc",
      "\tmov x9, #1",
      "\tstr x9, [x0]",
      "\tldr x9, [sp, #64]",
      "\tlsl x9, x9, #3",
      "\tldr x10, [sp, #48]",
      "\tadd x9, x10, x9",
      "\tstr x9, [x0, #16]",
      "\tmov x9, #10",
      "\tstr x9, [x0, #24]",
      "\tmov x9, #2",
      "\tstp x0, x9, [x19]",
      "\tb .Lslice_a_ret",
      ".Lslice_a_void:",
      "\tstp xzr, xzr, [x19]",
      ".Lslice_a_ret:",
      "\tadd sp, sp, #96",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      "// slice_elem: x0 = index -> x0 payload, x1 tag.",
      "// Reads the slice_cell locals at sp; leaf.",
      "slice_elem:",
      "\tldr x9, [sp, #56]",
      "\tcmp x9, #11",
      "\tb.eq .Lelem_a_view",
      "\tcmp x9, #7",
      "\tb.eq .Lelem_a_range",
      "\tcmp x9, #2",
      "\tb.eq .Lelem_a_seq",
      "\tcmp x9, #4",
      "\tb.eq .Lelem_a_seq",
      "\tcmp x9, #6",
      "\tb.eq .Lelem_a_seq",
      "\tldr x0, [sp, #48]",
      "\tmov x1, x9",
      "\tret",
      ".Lelem_a_view:",
      "\tldr x9, [sp, #48]",
      "\tldr x10, [x9, #16]",
      "\tadd x10, x10, x0",
      "\tlsl x10, x10, #4",
      "\tldr x9, [x9, #8]",
      "\tadd x9, x9, x10",
      "\tldp x0, x1, [x9, #16]",
      "\tret",
      ".Lelem_a_seq:",
      "\tldr x9, [sp, #48]",
      "\tlsl x10, x0, #4",
      "\tadd x9, x9, x10",
      "\tldp x0, x1, [x9, #16]",
      "\tret",
      ".Lelem_a_range:",
      "\tldr x9, [sp, #40]",
      "\tlsl x10, x0, #3",
      "\tadd x9, x9, x10",
      "\tldr x0, [x9]",
      "\tldr x9, [sp, #48]",
      "\tldr x9, [x9, #48]",
      "\tcbz x9, .Lelem_a_int",
      "\tmov x1, #5",
      "\tret",
      ".Lelem_a_int:",
      "\tmov x1, #1",
      "\tret",
    );
    if (usedRangeNew) lines.push(
      "// range_new: x0 = op code. Pop right, left; push",
      "// descriptor or !_. A cap/re-step copies the",
      "// descriptor (no aliasing).",
      "range_new:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tstp x25, x26, [sp, #-16]!",
      "\tmov x21, x0",
      "\tldp x24, x25, [x19]",
      "\tldp x22, x23, [x19, #16]",
      "\tadd x19, x19, #16",
      "\tcbz x23, .Lrange_a_void",
      "// A written !_ end/step seat voids the whole",
      "// range (range-end-void).",
      "\tcbz x25, .Lrange_a_void",
      "\tcmp x25, #1",
      "\tb.eq .Lrange_a_code",
      "\tcmp x25, #5",
      "\tb.eq .Lrange_a_code",
      "\tb .Lrange_a_void",
      ".Lrange_a_code:",
      "\tcmp x23, #7",
      "\tb.eq .Lrange_a_copy",
      "\tcmp x23, #5",
      "\tb.eq .Lrange_a_new_char",
      "\tcmp x23, #1",
      "\tb.eq .Lrange_a_new_int",
      "\tb .Lrange_a_void",
      ".Lrange_a_copy:",
      "\tmov x0, #56",
      "\tbl alloc",
      "\tmov x9, #0",
      ".Lrange_a_copy_loop:",
      "\tcmp x9, #7",
      "\tb.hs .Lrange_a_copied",
      "\tlsl x10, x9, #3",
      "\tadd x11, x22, x10",
      "\tldr x11, [x11]",
      "\tadd x12, x0, x10",
      "\tstr x11, [x12]",
      "\tadd x9, x9, #1",
      "\tb .Lrange_a_copy_loop",
      ".Lrange_a_copied:",
      "\tcbnz x21, .Lrange_a_restep",
      "\tstr x24, [x0, #32]",
      "\tmov x9, #1",
      "\tstr x9, [x0, #40]",
      "\tb .Lrange_a_store",
      ".Lrange_a_restep:",
      "\tstr x21, [x0, #16]",
      "\tstr x24, [x0, #24]",
      ".Lrange_a_store:",
      "\tmov x9, #7",
      "\tstp x0, x9, [x19]",
      "\tb .Lrange_a_ret",
      ".Lrange_a_new_char:",
      "\tmov x26, #1",
      "\tb .Lrange_a_new",
      ".Lrange_a_new_int:",
      "\tmov x26, #0",
      ".Lrange_a_new:",
      "\tmov x0, #56",
      "\tbl alloc",
      "\tmov x9, #6",
      "\tstr x9, [x0]",
      "\tstr x22, [x0, #8]",
      "\tstr x21, [x0, #16]",
      "\tcbnz x21, .Lrange_a_new_step",
      "\tmov x9, #1",
      "\tstr x9, [x0, #24]",
      "\tstr x24, [x0, #32]",
      "\tstr x9, [x0, #40]",
      "\tb .Lrange_a_new_elem",
      ".Lrange_a_new_step:",
      "\tstr x24, [x0, #24]",
      "\tstr xzr, [x0, #32]",
      "\tstr xzr, [x0, #40]",
      ".Lrange_a_new_elem:",
      "\tstr x26, [x0, #48]",
      "\tmov x9, #7",
      "\tstp x0, x9, [x19]",
      "\tb .Lrange_a_ret",
      ".Lrange_a_void:",
      "\tstp xzr, xzr, [x19]",
      ".Lrange_a_ret:",
      "\tldp x25, x26, [sp], #16",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
    );
    if (usedGet) lines.push(
      "// get_cell: pop idx, target; push element or !_.",
      "// The place seat reads one stdin region word",
      "// (the io bundle machinery, as x64).",
      "get_cell:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tldp x21, x9, [x19]",
      "\tldp x22, x23, [x19, #16]",
      "\tadd x19, x19, #16",
      "\tcmp x9, #1",
      "\tb.ne .Lget_a_void",
      "\tcmp x23, #11",
      "\tb.eq .Lget_a_view",
      "\tcmp x23, #2",
      "\tb.eq .Lget_a_seq",
      "\tcmp x23, #4",
      "\tb.eq .Lget_a_seq",
      "\tcmp x23, #6",
      "\tb.eq .Lget_a_struct",
      "\tcmp x23, #7",
      "\tb.eq .Lget_a_range",
      "\tcmp x23, #1",
      "\tb.eq .Lget_a_scalar",
      "\tcmp x23, #3",
      "\tb.eq .Lget_a_scalar",
      "\tcmp x23, #5",
      "\tb.eq .Lget_a_scalar",
      "\tcmp x23, #9",
      "\tb.eq .Lget_a_scalar",
      "\tcmp x23, #10",
      "\tb.eq .Lget_a_place",
      "\tb .Lget_a_void",
      ".Lget_a_place:",
      "\tcmp x21, #0",
      "\tb.lt .Lget_a_void",
      "\tlsl x0, x21, #3",
      "\tadd x0, x0, x22",
      "\tbl stdin_word",
      "\tstp x0, x1, [x19]",
      "\tb .Lget_a_ret",
      ".Lget_a_seq:",
      "\tldr x10, [x22]",
      "\tmov x9, x21",
      "\tcmp x9, #0",
      "\tb.ge .Lget_a_seq_at",
      "\tadd x9, x9, x10",
      ".Lget_a_seq_at:",
      "\tcmp x9, #0",
      "\tb.lt .Lget_a_void",
      "\tcmp x9, x10",
      "\tb.hs .Lget_a_void",
      "\tlsl x9, x9, #4",
      "\tadd x9, x22, x9",
      "\tldp x9, x10, [x9, #16]",
      "\tstp x9, x10, [x19]",
      "\tb .Lget_a_ret",
      ".Lget_a_view:",
      "\tldr x10, [x22]",
      "\tmov x9, x21",
      "\tcmp x9, #0",
      "\tb.ge .Lget_a_view_at",
      "\tadd x9, x9, x10",
      ".Lget_a_view_at:",
      "\tcmp x9, #0",
      "\tb.lt .Lget_a_void",
      "\tcmp x9, x10",
      "\tb.hs .Lget_a_void",
      "\tldr x11, [x22, #16]",
      "\tadd x9, x9, x11",
      "\tlsl x9, x9, #4",
      "\tldr x11, [x22, #8]",
      "\tadd x9, x11, x9",
      "\tldp x9, x10, [x9, #16]",
      "\tstp x9, x10, [x19]",
      "\tb .Lget_a_ret",
      ".Lget_a_struct:",
      "\tldr x10, [x22]",
      "\tmov x9, x21",
      "\tcmp x9, #0",
      "\tb.ge .Lget_a_struct_at",
      "\tadd x9, x9, x10",
      ".Lget_a_struct_at:",
      "\tcmp x9, #0",
      "\tb.lt .Lget_a_void",
      "\tcmp x9, x10",
      "\tb.hs .Lget_a_void",
      "\tlsl x9, x9, #4",
      "\tadd x9, x22, x9",
      "\tldr x9, [x9, #16]",
      "\tldp x9, x10, [x9, #32]",
      "\tstp x9, x10, [x19]",
      "\tb .Lget_a_ret",
      ".Lget_a_range:",
      "\tmov x0, x22",
      "\tmov x1, x21",
      "\tbl range_term_at",
      "\tcbz x2, .Lget_a_void",
      "\tstp x0, x1, [x19]",
      "\tb .Lget_a_ret",
      ".Lget_a_scalar:",
      "\tcbz x21, .Lget_a_self",
      "\tcmp x21, #-1",
      "\tb.ne .Lget_a_void",
      ".Lget_a_self:",
      "\tstp x22, x23, [x19]",
      "\tb .Lget_a_ret",
      ".Lget_a_void:",
      "\tstp xzr, xzr, [x19]",
      ".Lget_a_ret:",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
    );
    if (usedRest) lines.push(
      "// rest_cell: x0 = index<<20 | idCount. Stack:",
      "// vessel, then idCount field-id cells. A",
      "// structure's rest is its unused fields; anything",
      "// else spreads from the index position.",
      "rest_cell:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tstp x25, x26, [sp, #-16]!",
      "\tmov x21, x0",
      "\tand x22, x21, #1048575",
      "\tlsl x9, x22, #4",
      "\tadd x9, x19, x9",
      "\tldr x10, [x9, #8]",
      "\tcmp x10, #6",
      "\tb.ne .Lrest_a_spread",
      "\tldr x23, [x9]",
      "\tmov x24, #0",
      "\tmov x25, #0",
      ".Lrest_a_count:",
      "\tldr x9, [x23]",
      "\tcmp x25, x9",
      "\tb.hs .Lrest_a_counted",
      "\tlsl x9, x25, #4",
      "\tadd x9, x23, x9",
      "\tldr x9, [x9, #16]",
      "\tldr x26, [x9, #16]",
      "\tmov x10, #0",
      ".Lrest_a_count_ids:",
      "\tcmp x10, x22",
      "\tb.hs .Lrest_a_count_take",
      "\tlsl x11, x10, #4",
      "\tadd x11, x19, x11",
      "\tldr x11, [x11]",
      "\tcmp x11, x26",
      "\tb.eq .Lrest_a_count_skip",
      "\tadd x10, x10, #1",
      "\tb .Lrest_a_count_ids",
      ".Lrest_a_count_take:",
      "\tadd x24, x24, #1",
      ".Lrest_a_count_skip:",
      "\tadd x25, x25, #1",
      "\tb .Lrest_a_count",
      ".Lrest_a_counted:",
      "\tcbz x24, .Lrest_a_void",
      "\tadd x0, x24, #1",
      "\tlsl x0, x0, #4",
      "\tbl alloc",
      "\tmov x26, x0",
      "\tstr x24, [x26]",
      "\tmov x24, #0",
      "\tmov x25, #0",
      ".Lrest_a_loop:",
      "\tldr x9, [x23]",
      "\tcmp x25, x9",
      "\tb.hs .Lrest_a_done",
      "\tlsl x9, x25, #4",
      "\tadd x9, x23, x9",
      "\tldr x9, [x9, #16]",
      "\tldr x9, [x9, #16]",
      "\tmov x10, #0",
      ".Lrest_a_ids:",
      "\tcmp x10, x22",
      "\tb.hs .Lrest_a_take",
      "\tlsl x11, x10, #4",
      "\tadd x11, x19, x11",
      "\tldr x11, [x11]",
      "\tcmp x11, x9",
      "\tb.eq .Lrest_a_skip",
      "\tadd x10, x10, #1",
      "\tb .Lrest_a_ids",
      ".Lrest_a_take:",
      "\tlsl x9, x25, #4",
      "\tadd x9, x23, x9",
      "\tldp x10, x11, [x9, #16]",
      "\tlsl x12, x24, #4",
      "\tadd x12, x26, x12",
      "\tstp x10, x11, [x12, #16]",
      "\tadd x24, x24, #1",
      ".Lrest_a_skip:",
      "\tadd x25, x25, #1",
      "\tb .Lrest_a_loop",
      ".Lrest_a_done:",
      "\tadd x9, x22, #1",
      "\tlsl x9, x9, #4",
      "\tadd x19, x19, x9",
      "\tsub x19, x19, #16",
      "\tmov x9, #6",
      "\tstp x26, x9, [x19]",
      "\tb .Lrest_a_ret",
      ".Lrest_a_void:",
      "\tadd x9, x22, #1",
      "\tlsl x9, x9, #4",
      "\tadd x19, x19, x9",
      "\tsub x19, x19, #16",
      "\tstp xzr, xzr, [x19]",
      "\tb .Lrest_a_ret",
      ".Lrest_a_spread:",
      "\tlsl x9, x22, #4",
      "\tadd x19, x19, x9",
      "\tlsr x9, x21, #20",
      "\tsub x19, x19, #16",
      "\tmov x10, #1",
      "\tstp x9, x10, [x19]",
      "\tmov x0, #2",
      "\tbl slice_cell",
      "\tlsr x9, x21, #20",
      "\tcbnz x9, .Lrest_a_ret",
      "\tldr x9, [x19, #8]",
      "\tcmp x9, #2",
      "\tb.eq .Lrest_a_collapse",
      "\tcmp x9, #4",
      "\tb.eq .Lrest_a_collapse",
      "\tcmp x9, #11",
      "\tb.ne .Lrest_a_ret",
      ".Lrest_a_collapse:",
      "\tldr x10, [x19]",
      "\tldr x11, [x10]",
      "\tcmp x11, #1",
      "\tb.ne .Lrest_a_ret",
      "\tcmp x9, #11",
      "\tb.ne .Lrest_a_plain",
      "\tldr x11, [x10, #16]",
      "\tlsl x11, x11, #4",
      "\tldr x10, [x10, #8]",
      "\tadd x10, x10, x11",
      "\tadd x10, x10, #16",
      "\tb .Lrest_a_take_elem",
      ".Lrest_a_plain:",
      "\tadd x10, x10, #16",
      ".Lrest_a_take_elem:",
      "\tldp x9, x11, [x10]",
      "\tstp x9, x11, [x19]",
      ".Lrest_a_ret:",
      "\tldp x25, x26, [sp], #16",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
    );
    if (usedSeq) lines.push(
      "// Seq bundle bodies: same object layout and index",
      "// arithmetic as x64. The range seat (tag 7) reads",
      "// the range machinery below; PGET's place seat",
      "// (tag 10) reads one stdin region word.",
      "// head_cell: top cell in place.",
      "head_cell:",
      "\tldr x10, [x19, #8]",
      "\tcmp x10, #11",
      "\tb.eq .Lhead_a_view",
      "\tcmp x10, #2",
      "\tb.eq .Lhead_a_seq",
      "\tcmp x10, #4",
      "\tb.eq .Lhead_a_seq",
      "\tcmp x10, #6",
      "\tb.eq .Lhead_a_struct",
      "\tcmp x10, #7",
      "\tb.eq .Lhead_a_range",
      "\tb .Lhead_a_void",
      ".Lhead_a_seq:",
      "\tldr x9, [x19]",
      "\tldr x11, [x9]",
      "\tcbz x11, .Lhead_a_void",
      "\tldp x11, x12, [x9, #16]",
      "\tstp x11, x12, [x19]",
      "\tret",
      ".Lhead_a_view:",
      "\tldr x9, [x19]",
      "\tldr x11, [x9]",
      "\tcbz x11, .Lhead_a_void",
      "\tldr x11, [x9, #16]",
      "\tlsl x11, x11, #4",
      "\tldr x9, [x9, #8]",
      "\tadd x9, x9, x11",
      "\tldp x11, x12, [x9, #16]",
      "\tstp x11, x12, [x19]",
      "\tret",
      ".Lhead_a_struct:",
      "\tldr x9, [x19]",
      "\tldr x11, [x9]",
      "\tcbz x11, .Lhead_a_void",
      "\tldr x9, [x9, #16]",
      "\tldp x11, x12, [x9, #32]",
      "\tstp x11, x12, [x19]",
      "\tret",
      ".Lhead_a_range:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tldr x21, [x19]",
      "\tmov x0, x21",
      "\tldr x1, [x21, #8]",
      "\tbl range_crossed",
      "\tcbnz x0, .Lhead_a_range_void",
      "\tldr x9, [x21, #8]",
      "\tldr x10, [x21, #48]",
      "\tcmp x10, #0",
      "\tmov x10, #1",
      "\tb.eq .Lhead_a_range_store",
      "\tmov x10, #5",
      ".Lhead_a_range_store:",
      "\tstp x9, x10, [x19]",
      "\tb .Lhead_a_range_ret",
      ".Lhead_a_range_void:",
      "\tstp xzr, xzr, [x19]",
      ".Lhead_a_range_ret:",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      ".Lhead_a_void:",
      "\tstp xzr, xzr, [x19]",
      "\tret",
      "// tail_cell: top cell in place. A list/Str/view",
      "// tail is a view (no copy); a struct tail copies",
      "// the remaining pair cells; [] -> [].",
      "tail_cell:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tldp x21, x22, [x19]",
      "\tcmp x22, #7",
      "\tb.eq .Ltail_a_range",
      "\tcmp x22, #11",
      "\tb.eq .Ltail_a_seq",
      "\tcmp x22, #2",
      "\tb.eq .Ltail_a_seq",
      "\tcmp x22, #4",
      "\tb.eq .Ltail_a_seq",
      "\tcmp x22, #6",
      "\tb.eq .Ltail_a_struct",
      "\tstp xzr, xzr, [x19]",
      "\tb .Ltail_a_ret",
      ".Ltail_a_seq:",
      "\tldr x23, [x21]",
      "\tcmp x22, #11",
      "\tb.ne .Ltail_a_btag",
      "\tldr x24, [x21, #24]",
      "\tb .Ltail_a_len",
      ".Ltail_a_btag:",
      "\tmov x24, x22",
      ".Ltail_a_len:",
      "\tcmp x23, #1",
      "\tb.hi .Ltail_a_view",
      "\tmov x0, #16",
      "\tbl alloc",
      "\tstr xzr, [x0]",
      "\tstp x0, x24, [x19]",
      "\tb .Ltail_a_ret",
      ".Ltail_a_view:",
      "\tsub x0, x23, #1",
      "\tcmp x22, #11",
      "\tb.ne .Ltail_a_plain",
      "\tldr x1, [x21, #8]",
      "\tldr x2, [x21, #16]",
      "\tadd x2, x2, #1",
      "\tb .Ltail_a_mkview",
      ".Ltail_a_plain:",
      "\tmov x1, x21",
      "\tmov x2, #1",
      ".Ltail_a_mkview:",
      "\tmov x3, x24",
      "\tbl view_new",
      "\tmov x9, #11",
      "\tstp x0, x9, [x19]",
      "\tb .Ltail_a_ret",
      ".Ltail_a_struct:",
      "\tldr x23, [x21]",
      "\tcbnz x23, .Ltail_a_scopy",
      "\tmov x0, #16",
      "\tbl alloc",
      "\tstr xzr, [x0]",
      "\tmov x9, #6",
      "\tstp x0, x9, [x19]",
      "\tb .Ltail_a_ret",
      ".Ltail_a_scopy:",
      "\tlsl x0, x23, #4",
      "\tbl alloc",
      "\tmov x24, x0",
      "\tsub x9, x23, #1",
      "\tstr x9, [x24]",
      "\tmov x10, #0",
      ".Ltail_a_sloop:",
      "\tsub x9, x23, #1",
      "\tcmp x10, x9",
      "\tb.hs .Ltail_a_sdone",
      "\tlsl x9, x10, #4",
      "\tadd x11, x21, x9",
      "\tldp x12, x13, [x11, #32]",
      "\tadd x11, x24, x9",
      "\tstp x12, x13, [x11, #16]",
      "\tadd x10, x10, #1",
      "\tb .Ltail_a_sloop",
      ".Ltail_a_sdone:",
      "\tmov x9, #6",
      "\tstp x24, x9, [x19]",
      "\tb .Ltail_a_ret",
      ".Ltail_a_range:",
      "\tsub x19, x19, #16",
      "\tmov x9, #1",
      "\tstp x9, x9, [x19]",
      "\tmov x0, #4",
      "\tbl slice_cell",
      "\tb .Ltail_a_ret",
      ".Ltail_a_ret:",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      "// empty_cell: top cell in place -> Int 0/1.",
      "empty_cell:",
      "\tmov x9, #0",
      "\tldr x10, [x19, #8]",
      "\tcmp x10, #7",
      "\tb.eq .Lempty_a_range",
      "\tcmp x10, #11",
      "\tb.eq .Lempty_a_seq",
      "\tcmp x10, #2",
      "\tb.eq .Lempty_a_seq",
      "\tcmp x10, #4",
      "\tb.eq .Lempty_a_seq",
      "\tcmp x10, #6",
      "\tb.ne .Lempty_a_done",
      ".Lempty_a_seq:",
      "\tldr x11, [x19]",
      "\tldr x11, [x11]",
      "\tcbnz x11, .Lempty_a_done",
      "\tmov x9, #1",
      "\tb .Lempty_a_done",
      ".Lempty_a_range:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tldr x0, [x19]",
      "\tldr x1, [x0, #8]",
      "\tbl range_crossed",
      "\tmov x9, x0",
      "\tldp x29, x30, [sp], #16",
      "\tb .Lempty_a_done",
      ".Lempty_a_done:",
      "\tmov x10, #1",
      "\tstp x9, x10, [x19]",
      "\tret",
      "// boundary_cell: top cell in place -> ||x||",
      "// surface length Int alone (the internal",
      "// descriptor rides the seat annotation). !_",
      "// stays !_ (absent); a vessel reads its length",
      "// word; a scalar/place is one present seat; a",
      "// function/address refuses (exit 99), as x64.",
      "boundary_cell:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tldr x10, [x19, #8]",
      "\tcbz x10, .Lboundary_a_ret",
      "\tcmp x10, #7",
      "\tb.eq .Lboundary_a_range",
      "\tcmp x10, #11",
      "\tb.eq .Lboundary_a_seq",
      "\tcmp x10, #2",
      "\tb.eq .Lboundary_a_seq",
      "\tcmp x10, #4",
      "\tb.eq .Lboundary_a_seq",
      "\tcmp x10, #6",
      "\tb.eq .Lboundary_a_seq",
      "\tcmp x10, #1",
      "\tb.eq .Lboundary_a_one",
      "\tcmp x10, #3",
      "\tb.eq .Lboundary_a_one",
      "\tcmp x10, #5",
      "\tb.eq .Lboundary_a_one",
      "\tcmp x10, #10",
      "\tb.ne depth_overflow",
      ".Lboundary_a_one:",
      "\tmov x21, #1",
      "\tb .Lboundary_a_make",
      ".Lboundary_a_range:",
      "\tldr x0, [x19]",
      "\tldr x1, =100000",
      "\tbl range_count",
      "\tcbz x1, .Lboundary_a_void",
      "\tmov x21, x0",
      "\tb .Lboundary_a_make",
      ".Lboundary_a_void:",
      "\tstp xzr, xzr, [x19]",
      "\tb .Lboundary_a_ret",
      ".Lboundary_a_seq:",
      "\tldr x9, [x19]",
      "\tldr x21, [x9]",
      ".Lboundary_a_make:",
      "\tmov x9, #1",
      "\tstp x21, x9, [x19]",
      ".Lboundary_a_ret:",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      "// getfield_cell: x0 = field id. Top cell in place.",
      "getfield_cell:",
      "\tldr x10, [x19, #8]",
      "\tcmp x10, #6",
      "\tb.ne .Lfield_a_void",
      "\tldr x9, [x19]",
      "\tldr x10, [x9]",
      "\tmov x11, #0",
      ".Lfield_a_loop:",
      "\tcmp x11, x10",
      "\tb.hs .Lfield_a_void",
      "\tlsl x12, x11, #4",
      "\tadd x12, x9, x12",
      "\tldr x12, [x12, #16]",
      "\tldr x13, [x12, #16]",
      "\tcmp x13, x0",
      "\tb.eq .Lfield_a_found",
      "\tadd x11, x11, #1",
      "\tb .Lfield_a_loop",
      ".Lfield_a_found:",
      "\tldp x11, x12, [x12, #32]",
      "\tstp x11, x12, [x19]",
      "\tret",
      ".Lfield_a_void:",
      "\tstp xzr, xzr, [x19]",
      "\tret",
      "// pget_cell: x0 = index<<20 | field id. Top cell",
      "// in place: a structure binds by name, anything",
      "// else by position (the get_cell reading, inlined).",
      "pget_cell:",
      "\tldr x11, [x19, #8]",
      "\tcmp x11, #6",
      "\tb.ne .Lpget_a_pos",
      "\tand x0, x0, #1048575",
      "\tb getfield_cell",
      ".Lpget_a_pos:",
      "\tlsr x9, x0, #20",
      "\tldr x10, [x19]",
      "\tcmp x11, #7",
      "\tb.eq .Lpget_a_range",
      "\tcmp x11, #10",
      "\tb.eq .Lpget_a_place",
      "\tcmp x11, #11",
      "\tb.eq .Lpget_a_view",
      "\tcmp x11, #2",
      "\tb.eq .Lpget_a_seq",
      "\tcmp x11, #4",
      "\tb.ne .Lpget_a_scalar",
      ".Lpget_a_seq:",
      "\tldr x12, [x10]",
      "\tcmp x9, x12",
      "\tb.hs .Lpget_a_void",
      "\tlsl x9, x9, #4",
      "\tadd x10, x10, x9",
      "\tldp x11, x12, [x10, #16]",
      "\tstp x11, x12, [x19]",
      "\tret",
      ".Lpget_a_view:",
      "\tldr x12, [x10]",
      "\tcmp x9, x12",
      "\tb.hs .Lpget_a_void",
      "\tldr x13, [x10, #16]",
      "\tadd x9, x9, x13",
      "\tlsl x9, x9, #4",
      "\tldr x10, [x10, #8]",
      "\tadd x10, x10, x9",
      "\tldp x11, x12, [x10, #16]",
      "\tstp x11, x12, [x19]",
      "\tret",
      ".Lpget_a_scalar:",
      "\tcmp x11, #1",
      "\tb.eq .Lpget_a_self",
      "\tcmp x11, #3",
      "\tb.eq .Lpget_a_self",
      "\tcmp x11, #5",
      "\tb.eq .Lpget_a_self",
      "\tcmp x11, #9",
      "\tb.ne .Lpget_a_void",
      ".Lpget_a_self:",
      "\tcbnz x9, .Lpget_a_void",
      "\tret",
      ".Lpget_a_range:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tmov x1, x9",
      "\tmov x0, x10",
      "\tbl range_term_at",
      "\tcbz x2, .Lpget_a_range_void",
      "\tstp x0, x1, [x19]",
      "\tb .Lpget_a_range_ret",
      ".Lpget_a_range_void:",
      "\tstp xzr, xzr, [x19]",
      ".Lpget_a_range_ret:",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      ".Lpget_a_place:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tlsl x0, x9, #3",
      "\tadd x0, x0, x10",
      "\tbl stdin_word",
      "\tstp x0, x1, [x19]",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      ".Lpget_a_void:",
      "\tstp xzr, xzr, [x19]",
      "\tret",
    );
    lines.push(
      "\t.data",
      "\t.align 3",
      "heap_ptr:",
      "\t.quad arena",
      "\t.text",
    );
  }
  if (usedArithCell) lines.push(
    "// arith_cell: x0 = 0 add, 1 sub, 2 lt, 3 mul,",
    "// 4 eq (=), 5 div, 6 le, 7 deq (==), 8 mod. Pop",
    "// b, a; push result. The full code set landed",
    "// with the fn bundle (the fold/pf kernels read",
    "// it); the typed words' Cell seats stay named-open",
    "// in the stream, and DIV/MOD call it directly",
    "// only on a Cell/Float/Char seat (区切り4b typed",
    "// their Int seats inline). The surviving-side",
    "// law holds for arithmetic, comparisons on !_",
    "// answer !_, a function/address side leaves the",
    "// other standing unless both are, /0 is !_,",
    "// INT_MIN/-1 is !_ for div and 0 for mod, exactly",
    "// one Char side with + or - answers a Char, and a",
    "// Float result that is not finite is !_ (same",
    "// reading as x64, NaN comparisons included).",
    "arith_cell:",
    "\tcmp x0, #8",
    "\tb.hi .Larith_a_refuse",
    "\tstp x29, x30, [sp, #-16]!",
    "\tstp x21, x22, [sp, #-16]!",
    "\tmov x13, x0",
    "\tmov x21, x0",
    "\tldp x9, x10, [x19]",
    "\tldp x11, x12, [x19, #16]",
    "\tadd x19, x19, #16",
    "\tcbz x12, .Larith_a_avoid",
    "\tcbz x10, .Larith_a_bvoid",
    "\tcmp x12, #8",
    "\tb.eq .Larith_a_fn_a",
    "\tcmp x12, #9",
    "\tb.eq .Larith_a_fn_a",
    "\tcmp x10, #8",
    "\tb.eq .Larith_a_fn_b",
    "\tcmp x10, #9",
    "\tb.eq .Larith_a_fn_b",
    "\tcmp x12, #1",
    "\tb.eq .Larith_a_a_num",
    "\tcmp x12, #3",
    "\tb.eq .Larith_a_a_num",
    "\tcmp x12, #5",
    "\tb.ne .Larith_a_nonnum",
    ".Larith_a_a_num:",
    "\tcmp x10, #1",
    "\tb.eq .Larith_a_numeric",
    "\tcmp x10, #3",
    "\tb.eq .Larith_a_numeric",
    "\tcmp x10, #5",
    "\tb.ne .Larith_a_nonnum",
    "\tb .Larith_a_numeric",
    ".Larith_a_avoid:",
    "\tcmp x13, #2",
    "\tb.eq .Larith_a_void",
    "\tcmp x13, #4",
    "\tb.eq .Larith_a_void",
    "\tcmp x13, #6",
    "\tb.eq .Larith_a_void",
    "\tcmp x13, #7",
    "\tb.eq .Larith_a_void",
    "\tb .Larith_a_b_stands",
    ".Larith_a_bvoid:",
    "\tcmp x13, #2",
    "\tb.eq .Larith_a_void",
    "\tcmp x13, #4",
    "\tb.eq .Larith_a_void",
    "\tcmp x13, #6",
    "\tb.eq .Larith_a_void",
    "\tcmp x13, #7",
    "\tb.eq .Larith_a_void",
    "\tb .Larith_a_a_stands",
    ".Larith_a_numeric:",
    "\tcmp x12, #3",
    "\tb.eq .Larith_a_float",
    "\tcmp x10, #3",
    "\tb.eq .Larith_a_float",
    "\tcmp x13, #2",
    "\tb.eq .Larith_a_order",
    "\tcmp x13, #6",
    "\tb.eq .Larith_a_order",
    "\tcmp x13, #4",
    "\tb.eq .Larith_a_eqnum",
    "\tcmp x13, #7",
    "\tb.eq .Larith_a_deqnum",
    "\tcmp x13, #0",
    "\tb.eq .Larith_a_add",
    "\tcmp x13, #1",
    "\tb.eq .Larith_a_sub",
    "\tcmp x13, #3",
    "\tb.eq .Larith_a_mul",
    "\tcbz x9, .Larith_a_void",
    "\tcmp x9, #-1",
    "\tb.ne .Larith_a_dodiv",
    "\tmov x14, #1",
    "\tlsl x14, x14, #63",
    "\tcmp x11, x14",
    "\tb.ne .Larith_a_dodiv",
    "\tcmp x13, #8",
    "\tb.ne .Larith_a_void",
    "\tmov x14, #0",
    "\tb .Larith_a_int_result",
    ".Larith_a_dodiv:",
    "\tsdiv x14, x11, x9",
    "\tcmp x13, #8",
    "\tb.ne .Larith_a_int_result",
    "\tmsub x14, x14, x9, x11",
    ".Larith_a_int_result:",
    "\tmov x15, #1",
    "\tb .Larith_a_done",
    ".Larith_a_float:",
    "\tcmp x12, #3",
    "\tb.eq .Larith_a_fa_bits",
    "\tscvtf d0, x11",
    "\tb .Larith_a_fb",
    ".Larith_a_fa_bits:",
    "\tfmov d0, x11",
    ".Larith_a_fb:",
    "\tcmp x10, #3",
    "\tb.eq .Larith_a_fb_bits",
    "\tscvtf d1, x9",
    "\tb .Larith_a_fop",
    ".Larith_a_fb_bits:",
    "\tfmov d1, x9",
    ".Larith_a_fop:",
    "\tcmp x13, #7",
    "\tb.eq .Larith_a_fdeq",
    "\tcmp x13, #2",
    "\tb.eq .Larith_a_flt",
    "\tcmp x13, #6",
    "\tb.eq .Larith_a_fle",
    "\tcmp x13, #4",
    "\tb.eq .Larith_a_feq",
    "\tcmp x13, #5",
    "\tb.eq .Larith_a_fdiv",
    "\tcmp x13, #8",
    "\tb.eq .Larith_a_fmod",
    "\tcmp x13, #0",
    "\tb.eq .Larith_a_fadd",
    "\tcmp x13, #1",
    "\tb.eq .Larith_a_fsub",
    "\tfmul d0, d0, d1",
    "\tb .Larith_a_fresult",
    ".Larith_a_fadd:",
    "\tfadd d0, d0, d1",
    "\tb .Larith_a_fresult",
    ".Larith_a_fsub:",
    "\tfsub d0, d0, d1",
    "\tb .Larith_a_fresult",
    ".Larith_a_fdiv:",
    "\tfcmp d1, #0.0",
    "\tb.eq .Larith_a_void",
    "\tfdiv d0, d0, d1",
    "\tb .Larith_a_fresult",
    ".Larith_a_fmod:",
    "\tfcmp d1, #0.0",
    "\tb.eq .Larith_a_void",
    "// Exact remainder (the x64 fprem / LLVM frem",
    "// reading): a non-finite a or a NaN b is !_, an",
    "// infinite b leaves a standing, |a| < |b| leaves",
    "// a standing. Otherwise subtract b scaled by a",
    "// power of two to just under |r| -- each",
    "// subtraction is exact, so the loop lands on the",
    "// exact remainder with a's sign.",
    "\tfmov x14, d0",
    "\tlsr x15, x14, #52",
    "\tand x15, x15, #2047",
    "\tcmp x15, #2047",
    "\tb.eq .Larith_a_void",
    "\tfmov x14, d1",
    "\tlsr x15, x14, #52",
    "\tand x15, x15, #2047",
    "\tcmp x15, #2047",
    "\tb.ne .Larith_a_fmod_finite_b",
    "\tlsl x15, x14, #12",
    "\tcbnz x15, .Larith_a_void",
    "\tb .Larith_a_fresult",
    ".Larith_a_fmod_finite_b:",
    "\tfabs d2, d0",
    "\tfabs d3, d1",
    "\tfcmp d2, d3",
    "\tb.lo .Larith_a_fresult",
    "\tfmov x16, d1",
    "\tlsr x15, x16, #52",
    "\tand x15, x15, #2047",
    "\tcbnz x15, .Larith_a_fmod_loop",
    "// A subnormal b: normalize it by 2^64 (exact) so",
    "// its mantissa can be re-exponented below.",
    "\tmov x15, #1087",
    "\tlsl x15, x15, #52",
    "\tfmov d5, x15",
    "\tfmul d5, d1, d5",
    "\tfmov x16, d5",
    ".Larith_a_fmod_loop:",
    "\tfabs d2, d0",
    "\tfabs d3, d1",
    "\tfcmp d2, d3",
    "\tb.lo .Larith_a_fresult",
    "\tfmov x14, d0",
    "\tlsr x15, x14, #52",
    "\tand x15, x15, #2047",
    "\tcbz x15, .Larith_a_fmod_subnormal_r",
    "\tmov x17, #1",
    "\tlsl x17, x17, #63",
    "\tand x17, x14, x17",
    "\tlsl x15, x15, #52",
    "\torr x17, x17, x15",
    "\tmov x15, #1",
    "\tlsl x15, x15, #52",
    "\tsub x15, x15, #1",
    "\tand x15, x16, x15",
    "\torr x17, x17, x15",
    "\tfmov d4, x17",
    "\tfabs d2, d0",
    "\tfabs d3, d4",
    "\tfcmp d3, d2",
    "\tb.ls .Larith_a_fmod_sub",
    "\tmov x15, #1",
    "\tlsl x15, x15, #52",
    "\tsub x17, x17, x15",
    "\tfmov d4, x17",
    "\tb .Larith_a_fmod_sub",
    ".Larith_a_fmod_subnormal_r:",
    "// Both subnormal: subtract b itself, signed as r.",
    "\tfmov x17, d1",
    "\tmov x15, #1",
    "\tlsl x15, x15, #63",
    "\tbic x17, x17, x15",
    "\tand x14, x14, x15",
    "\torr x17, x17, x14",
    "\tfmov d4, x17",
    ".Larith_a_fmod_sub:",
    "\tfsub d0, d0, d4",
    "\tb .Larith_a_fmod_loop",
    ".Larith_a_fresult:",
    "\tfmov x14, d0",
    "\tlsr x15, x14, #52",
    "\tand x15, x15, #2047",
    "\tcmp x15, #2047",
    "\tb.eq .Larith_a_void",
    "\tmov x15, #3",
    "\tb .Larith_a_done",
    ".Larith_a_fn_a:",
    "\tcmp x13, #4",
    "\tb.eq .Larith_a_fn_eq",
    "\tcmp x13, #7",
    "\tb.eq .Larith_a_fn_eq",
    "\tcmp x13, #2",
    "\tb.eq .Larith_a_void",
    "\tcmp x13, #6",
    "\tb.eq .Larith_a_void",
    "\tcmp x10, #8",
    "\tb.eq .Larith_a_void",
    "\tcmp x10, #9",
    "\tb.eq .Larith_a_void",
    "\tb .Larith_a_b_stands",
    ".Larith_a_fn_b:",
    "\tcmp x13, #4",
    "\tb.eq .Larith_a_zero",
    "\tcmp x13, #7",
    "\tb.eq .Larith_a_zero",
    "\tcmp x13, #2",
    "\tb.eq .Larith_a_void",
    "\tcmp x13, #6",
    "\tb.eq .Larith_a_void",
    "\tb .Larith_a_a_stands",
    ".Larith_a_fn_eq:",
    "\tcmp x12, #9",
    "\tb.eq .Larith_a_addr_eq",
    "\tcmp x13, #7",
    "\tb.eq .Larith_a_zero",
    "\tcmp x10, #8",
    "\tb.ne .Larith_a_zero",
    "\tcmp x11, x9",
    "\tb.eq .Larith_a_one",
    "\tb .Larith_a_zero",
    ".Larith_a_addr_eq:",
    "\tcmp x10, #9",
    "\tb.ne .Larith_a_zero",
    "\tb .Larith_a_deep",
    ".Larith_a_nonnum:",
    "\tcmp x13, #7",
    "\tb.eq .Larith_a_deep",
    "\tcmp x13, #4",
    "\tb.eq .Larith_a_identity",
    "\tcmp x13, #2",
    "\tb.eq .Larith_a_strorder",
    "\tcmp x13, #6",
    "\tb.eq .Larith_a_strorder",
    "\tb .Larith_a_void",
    ".Larith_a_deep:",
    "\tmov x0, x19",
    "\tsub x1, x19, #16",
    "\tbl deep_eq",
    "\tmov x14, x0",
    "\tmov x15, #1",
    "\tb .Larith_a_done",
    ".Larith_a_identity:",
    "// The scalar seat of = (eq-scalar-seat): a present",
    "// non-scalar side answers 0, so the witness is !_;",
    "// a place (tag 10) beside a place compares by",
    "// address. A lifted function's address (tag 9)",
    "// took the fn path above.",
    "\tcmp x12, #10",
    "\tb.ne .Larith_a_zero",
    "\tcmp x10, #10",
    "\tb.ne .Larith_a_zero",
    "\tcmp x11, x9",
    "\tb.eq .Larith_a_one",
    "\tb .Larith_a_zero",
    ".Larith_a_strorder:",
    "\tcmp x12, #4",
    "\tb.eq .Larith_a_strorder_a",
    "\tcmp x12, #11",
    "\tb.ne .Larith_a_void",
    "\tldr x16, [x11, #24]",
    "\tcmp x16, #4",
    "\tb.ne .Larith_a_void",
    ".Larith_a_strorder_a:",
    "\tcmp x10, #4",
    "\tb.eq .Larith_a_strorder_go",
    "\tcmp x10, #11",
    "\tb.ne .Larith_a_void",
    "\tldr x16, [x9, #24]",
    "\tcmp x16, #4",
    "\tb.ne .Larith_a_void",
    ".Larith_a_strorder_go:",
    "\tmov x0, x11",
    "\tmov x1, x9",
    "\tmov x2, x12",
    "\tmov x3, x10",
    "\tbl str_cmp",
    "\tcmp x21, #2",
    "\tb.eq .Larith_a_strlt",
    "\tcmp x0, #0",
    "\tcset x14, le",
    "\tmov x15, #1",
    "\tb .Larith_a_done",
    ".Larith_a_strlt:",
    "\tcmp x0, #0",
    "\tcset x14, lt",
    "\tmov x15, #1",
    "\tb .Larith_a_done",
    ".Larith_a_add:",
    "\tadd x14, x11, x9",
    "\tb .Larith_a_birth",
    ".Larith_a_sub:",
    "\tsub x14, x11, x9",
    "\tb .Larith_a_birth",
    ".Larith_a_mul:",
    "\tmul x14, x11, x9",
    "\tb .Larith_a_birth",
    ".Larith_a_birth:",
    "\tcmp x12, #5",
    "\tb.eq .Larith_a_a_char",
    "\tcmp x10, #5",
    "\tb.eq .Larith_a_b_char",
    "\tmov x15, #1",
    "\tb .Larith_a_done",
    ".Larith_a_a_char:",
    "\tcmp x10, #5",
    "\tb.eq .Larith_a_int_result",
    "\tcmp x13, #0",
    "\tb.eq .Larith_a_char_result",
    "\tcmp x13, #1",
    "\tb.eq .Larith_a_char_result",
    "\tb .Larith_a_int_result",
    ".Larith_a_b_char:",
    "\tcmp x13, #0",
    "\tb.eq .Larith_a_char_result",
    "\tcmp x13, #1",
    "\tb.eq .Larith_a_char_result",
    "\tb .Larith_a_int_result",
    ".Larith_a_char_result:",
    "\tcmp x14, #0",
    "\tb.lt .Larith_a_void",
    "\tldr x16, =1114111",
    "\tcmp x14, x16",
    "\tb.gt .Larith_a_void",
    "\tmov x16, #55296",
    "\tcmp x14, x16",
    "\tb.lt .Larith_a_char_ok",
    "\tmov x16, #57343",
    "\tcmp x14, x16",
    "\tb.le .Larith_a_void",
    ".Larith_a_char_ok:",
    "\tmov x15, #5",
    "\tb .Larith_a_done",
    ".Larith_a_order:",
    "\tcmp x13, #2",
    "\tb.eq .Larith_a_setlt",
    "\tcmp x11, x9",
    "\tcset x14, le",
    "\tmov x15, #1",
    "\tb .Larith_a_done",
    ".Larith_a_setlt:",
    "\tcmp x11, x9",
    "\tcset x14, lt",
    "\tmov x15, #1",
    "\tb .Larith_a_done",
    ".Larith_a_eqnum:",
    "\tcmp x11, x9",
    "\tcset x14, eq",
    "\tmov x15, #1",
    "\tb .Larith_a_done",
    ".Larith_a_deqnum:",
    "\tcmp x12, x10",
    "\tb.ne .Larith_a_zero",
    "\tcmp x11, x9",
    "\tcset x14, eq",
    "\tmov x15, #1",
    "\tb .Larith_a_done",
    ".Larith_a_fdeq:",
    "\tcmp x12, #3",
    "\tb.ne .Larith_a_zero",
    "\tcmp x10, #3",
    "\tb.ne .Larith_a_zero",
    "\tb .Larith_a_feq",
    ".Larith_a_flt:",
    "\tfcmp d0, d1",
    "\tb.vs .Larith_a_one",
    "\tcset x14, lt",
    "\tmov x15, #1",
    "\tb .Larith_a_done",
    ".Larith_a_fle:",
    "\tfcmp d0, d1",
    "\tb.vs .Larith_a_one",
    "\tcset x14, le",
    "\tmov x15, #1",
    "\tb .Larith_a_done",
    ".Larith_a_feq:",
    "\tfcmp d0, d1",
    "\tb.vs .Larith_a_one",
    "\tcset x14, eq",
    "\tmov x15, #1",
    "\tb .Larith_a_done",
    ".Larith_a_one:",
    "\tmov x14, #1",
    "\tmov x15, #1",
    "\tb .Larith_a_done",
    ".Larith_a_zero:",
    "\tmov x14, #0",
    "\tmov x15, #1",
    "\tb .Larith_a_done",
    ".Larith_a_b_stands:",
    "\tmov x14, x9",
    "\tmov x15, x10",
    "\tb .Larith_a_done",
    ".Larith_a_a_stands:",
    "\tmov x14, x11",
    "\tmov x15, x12",
    "\tb .Larith_a_done",
    ".Larith_a_void:",
    "\tmov x14, #0",
    "\tmov x15, #0",
    ".Larith_a_done:",
    "\tstp x14, x15, [x19]",
    "\tldp x21, x22, [sp], #16",
    "\tldp x29, x30, [sp], #16",
    "\tret",
    ".Larith_a_refuse:",
    "\tmov x0, #97", "\tmov x8, #93", "\tsvc #0",
  );
  if (usedArithCell) lines.push(
      "// str_cmp: x0 = Str/view obj A, x1 = Str/view obj",
      "// B, x2 = tag A, x3 = tag B -> x0 = -1/0/1 by code",
      "// point sequence (same reading as x64).",
      "str_cmp:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tstp x25, x26, [sp, #-16]!",
      "\tldr x21, [x0]",
      "\tadd x22, x0, #16",
      "\tldr x23, [x1]",
      "\tadd x24, x1, #16",
      "\tcmp x2, #11",
      "\tb.ne .Lstrcmp_a_a_ready",
      "\tldr x22, [x0, #8]",
      "\tldr x9, [x0, #16]",
      "\tlsl x9, x9, #4",
      "\tadd x22, x22, x9",
      "\tadd x22, x22, #16",
      ".Lstrcmp_a_a_ready:",
      "\tcmp x3, #11",
      "\tb.ne .Lstrcmp_a_b_ready",
      "\tldr x24, [x1, #8]",
      "\tldr x9, [x1, #16]",
      "\tlsl x9, x9, #4",
      "\tadd x24, x24, x9",
      "\tadd x24, x24, #16",
      ".Lstrcmp_a_b_ready:",
      "\tmov x25, #0",
      ".Lstrcmp_a_loop:",
      "\tcmp x25, x21",
      "\tb.hs .Lstrcmp_a_len",
      "\tcmp x25, x23",
      "\tb.hs .Lstrcmp_a_len",
      "\tlsl x9, x25, #4",
      "\tadd x11, x22, x9",
      "\tldr x11, [x11]",
      "\tadd x12, x24, x9",
      "\tldr x12, [x12]",
      "\tcmp x11, x12",
      "\tb.lt .Lstrcmp_a_less",
      "\tb.gt .Lstrcmp_a_greater",
      "\tadd x25, x25, #1",
      "\tb .Lstrcmp_a_loop",
      ".Lstrcmp_a_len:",
      "\tcmp x21, x23",
      "\tb.lt .Lstrcmp_a_less",
      "\tb.gt .Lstrcmp_a_greater",
      "\tmov x0, #0",
      "\tb .Lstrcmp_a_ret",
      ".Lstrcmp_a_less:",
      "\tmov x0, #-1",
      "\tb .Lstrcmp_a_ret",
      ".Lstrcmp_a_greater:",
      "\tmov x0, #1",
      ".Lstrcmp_a_ret:",
      "\tldp x25, x26, [sp], #16",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      "// deep_eq: x0 = ptr to cell A, x1 = ptr to cell B",
      "// -> x0 = 1/0. == : the data itself, kind-strict",
      "// except a string against a char sequence. A view",
      "// reads as its base sequence's data (offset",
      "// window), so == sees the elements, never the",
      "// lodging (same reading as x64, NaN included: the",
      "// x64 comisd equality holds unordered, so b.vs",
      "// answers yes here too).",
      "deep_eq:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tstp x25, x26, [sp, #-16]!",
      "\tmov x21, x0",
      "\tmov x22, x1",
      "\tldr x9, [x21, #8]",
      "\tldr x10, [x22, #8]",
      "// Absent seat against absent seat holds.",
      "\tcbnz x9, .Ldeep_a_a_present",
      "\tcbz x10, .Ldeep_a_yes",
      "\tb .Ldeep_a_no",
      ".Ldeep_a_a_present:",
      "\tcbz x10, .Ldeep_a_no",
      "\tcmp x9, #11",
      "\tb.ne .Ldeep_a_a_ready",
      "\tldr x11, [x21]",
      "\tldr x9, [x11, #24]",
      ".Ldeep_a_a_ready:",
      "\tcmp x10, #11",
      "\tb.ne .Ldeep_a_b_ready",
      "\tldr x11, [x22]",
      "\tldr x10, [x11, #24]",
      ".Ldeep_a_b_ready:",
      "\tcmp x9, x10",
      "\tb.eq .Ldeep_a_same",
      "\tcmp x9, #4",
      "\tb.eq .Ldeep_a_strlist",
      "\tcmp x10, #4",
      "\tb.eq .Ldeep_a_liststr",
      "\tb .Ldeep_a_no",
      ".Ldeep_a_strlist:",
      "\tcmp x10, #2",
      "\tb.ne .Ldeep_a_no",
      "\tb .Ldeep_a_seq",
      ".Ldeep_a_liststr:",
      "\tcmp x9, #2",
      "\tb.ne .Ldeep_a_no",
      "\tb .Ldeep_a_seq",
      ".Ldeep_a_same:",
      "\tcmp x9, #1",
      "\tb.eq .Ldeep_a_payload",
      "\tcmp x9, #5",
      "\tb.eq .Ldeep_a_payload",
      "\tcmp x9, #3",
      "\tb.eq .Ldeep_a_float",
      "\tcmp x9, #7",
      "\tb.eq .Ldeep_a_range",
      "\tcmp x9, #2",
      "\tb.eq .Ldeep_a_seq",
      "\tcmp x9, #4",
      "\tb.eq .Ldeep_a_seq",
      "\tcmp x9, #6",
      "\tb.eq .Ldeep_a_seq",
      "\tcmp x9, #9",
      "\tb.eq .Ldeep_a_seq",
      "\tb .Ldeep_a_no",
      ".Ldeep_a_payload:",
      "\tldr x9, [x21]",
      "\tldr x10, [x22]",
      "\tcmp x9, x10",
      "\tb.eq .Ldeep_a_yes",
      "\tb .Ldeep_a_no",
      ".Ldeep_a_float:",
      "\tldr x9, [x21]",
      "\tfmov d0, x9",
      "\tldr x10, [x22]",
      "\tfmov d1, x10",
      "\tfcmp d0, d1",
      "\tb.eq .Ldeep_a_yes",
      "\tb.vs .Ldeep_a_yes",
      "\tb .Ldeep_a_no",
      ".Ldeep_a_range:",
      "\tldr x23, [x21]",
      "\tldr x24, [x22]",
      "\tmov x25, #0",
      ".Ldeep_a_range_loop:",
      "\tcmp x25, #7",
      "\tb.hs .Ldeep_a_yes",
      "\tlsl x9, x25, #3",
      "\tadd x11, x23, x9",
      "\tldr x11, [x11]",
      "\tadd x12, x24, x9",
      "\tldr x12, [x12]",
      "\tcmp x11, x12",
      "\tb.ne .Ldeep_a_no",
      "\tadd x25, x25, #1",
      "\tb .Ldeep_a_range_loop",
      ".Ldeep_a_seq:",
      "\tldr x23, [x21]",
      "\tadd x25, x23, #16",
      "\tldr x9, [x21, #8]",
      "\tcmp x9, #11",
      "\tb.ne .Ldeep_a_a_elems",
      "\tldr x9, [x23, #16]",
      "\tlsl x9, x9, #4",
      "\tldr x11, [x23, #8]",
      "\tadd x25, x11, x9",
      "\tadd x25, x25, #16",
      ".Ldeep_a_a_elems:",
      "\tldr x24, [x22]",
      "\tadd x26, x24, #16",
      "\tldr x9, [x22, #8]",
      "\tcmp x9, #11",
      "\tb.ne .Ldeep_a_b_elems",
      "\tldr x9, [x24, #16]",
      "\tlsl x9, x9, #4",
      "\tldr x11, [x24, #8]",
      "\tadd x26, x11, x9",
      "\tadd x26, x26, #16",
      ".Ldeep_a_b_elems:",
      "\tldr x9, [x23]",
      "\tldr x10, [x24]",
      "\tcmp x9, x10",
      "\tb.ne .Ldeep_a_no",
      "\tmov x23, x9",
      "\tmov x24, #0",
      ".Ldeep_a_seq_loop:",
      "\tcmp x24, x23",
      "\tb.hs .Ldeep_a_yes",
      "\tlsl x9, x24, #4",
      "\tadd x0, x25, x9",
      "\tadd x1, x26, x9",
      "\tbl deep_eq",
      "\tcbz x0, .Ldeep_a_no",
      "\tadd x24, x24, #1",
      "\tb .Ldeep_a_seq_loop",
      ".Ldeep_a_yes:",
      "\tmov x0, #1",
      "\tb .Ldeep_a_ret",
      ".Ldeep_a_no:",
      "\tmov x0, #0",
      ".Ldeep_a_ret:",
      "\tldp x25, x26, [sp], #16",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
  );
  if (usedNeg) lines.push(
    "// neg_cell: top cell in place. Int/Char negate",
    "// to Int, Float flips its sign bit, anything",
    "// else is !_ (same reading as x64).",
    "neg_cell:",
    "\tldp x9, x10, [x19]",
    "\tcmp x10, #1",
    "\tb.eq .Lneg_a_int",
    "\tcmp x10, #5",
    "\tb.eq .Lneg_a_char",
    "\tcmp x10, #3",
    "\tb.eq .Lneg_a_float",
    "\tstp xzr, xzr, [x19]",
    "\tret",
    ".Lneg_a_int:",
    "\tneg x9, x9",
    "\tstp x9, x10, [x19]",
    "\tret",
    ".Lneg_a_char:",
    "\tneg x9, x9",
    "\tmov x10, #1",
    "\tstp x9, x10, [x19]",
    "\tret",
    ".Lneg_a_float:",
    "\tmov x11, #1",
    "\tlsl x11, x11, #63",
    "\teor x9, x9, x11",
    "\tstp x9, x10, [x19]",
    "\tret",
  );
  if (usedXorval) lines.push(
    "// xorval_cell: stack l, r -> exactly one value",
    "// side stands. A !_ side leaves the other, a",
    "// function side leaves the other unless both are",
    "// functions, two present values are !_ (same",
    "// reading as x64).",
    "xorval_cell:",
    "\tldp x9, x10, [x19]",
    "\tldp x11, x12, [x19, #16]",
    "\tadd x19, x19, #16",
    "\tcbz x12, .Lxor_a_r_stands",
    "\tcbz x10, .Lxor_a_l_stands",
    "\tcmp x12, #8",
    "\tb.eq .Lxor_a_l_fn",
    "\tcmp x10, #8",
    "\tb.eq .Lxor_a_l_stands",
    "\tb .Lxor_a_void",
    ".Lxor_a_l_fn:",
    "\tcmp x10, #8",
    "\tb.eq .Lxor_a_void",
    ".Lxor_a_r_stands:",
    "\tstp x9, x10, [x19]",
    "\tret",
    ".Lxor_a_l_stands:",
    "\tstp x11, x12, [x19]",
    "\tret",
    ".Lxor_a_void:",
    "\tstp xzr, xzr, [x19]",
    "\tret",
  );
  if (usedFn.size > 0) {
    // Fn bundle bodies, only the ones a used word
    // needs: the row machinery (cell_push/nil_push/
    // fn_info/has_open_mouth/list_append) rides with
    // the words that step rows, rowfinish and apply
    // ride with their callers, and fn_table rides
    // with any word that can inspect a closure.
    const needMachinery = [...usedFn].some((w) =>
      ["APPLY", "MAPAPPLY", "ROWSTEP", "ROWFINISH",
       "PRODUCT"].includes(w));
    const needApply = [...usedFn].some((w) =>
      ["APPLY", "MAPAPPLY", "ROWSTEP"].includes(w));
    const needRowfinish = [...usedFn].some((w) =>
      ["APPLY", "MAPAPPLY", "ROWSTEP", "ROWFINISH",
       "PRODUCT"].includes(w));
    const needFnTable = [...usedFn].some((w) =>
      ["CLOSURE", "APPLY", "MAPAPPLY", "ROWSTEP",
       "ROWFINISH", "PRODUCT", "CHECKFN"].includes(w));
    if (needMachinery || usedFn.has("FOLDOP") ||
        usedFn.has("PFCMP")) lines.push(
      "// cell_push: x0/x1 = payload/tag. Push one cell.",
      "cell_push:",
      "\tsub x19, x19, #16",
      "\tstp x0, x1, [x19]",
      "\tret",
    );
    if (needMachinery) lines.push(
      "// Fn bundle machinery, generated from the same",
      "// relation as x64: tag 8 Fn / tag 9 Addr carry an",
      "// object [len, code cell, bound cells...], len =",
      "// 1 + bound, bound cells captures first then",
      "// partially applied arguments. fn_table entry:",
      "// code ptr, arity, captures, kind, seatMask.",
      "// nil_push: push an empty list cell (row accumulator).",
      "nil_push:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tmov x0, #16",
      "\tbl alloc",
      "\tstr xzr, [x0]",
      "\tsub x19, x19, #16",
      "\tmov x1, #2",
      "\tstp x0, x1, [x19]",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      "// fn_info: x0 = closure object -> x0 = fn_table entry.",
      "fn_info:",
      "\tldr x9, [x0, #16]",
      "\tmov x10, #40",
      "\tmul x9, x9, x10",
      "\tadrp x0, fn_table",
      "\tadd x0, x0, :lo12:fn_table",
      "\tadd x0, x0, x9",
      "\tret",
      "// has_open_mouth: x0 = cell ptr -> x0 = 1/0.",
      "has_open_mouth:",
      "\tldr x9, [x0, #8]",
      "\tcmp x9, #8",
      "\tb.ne .Lhom_a_no",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tldr x21, [x0]",
      "\tmov x0, x21",
      "\tbl fn_info",
      "\tldr x9, [x21]",
      "\tsub x9, x9, #1",
      "\tldr x10, [x0, #8]",
      "\tldr x11, [x0, #16]",
      "\tadd x10, x10, x11",
      "\tcmp x9, x10",
      "\tcset x0, lo",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      ".Lhom_a_no:",
      "\tmov x0, #0",
      "\tret",
      "// list_append: x0 = spread flag. Stack acc, item ->",
      "// acc'. A !_ item drops; a spreading sequence melts",
      "// in (present elements only), same reading as x64.",
      "// Locals: 0 item, 16 spread, 24 item base, 32 item",
      "// offset, 40 acc base, 48 acc offset.",
      "list_append:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tsub sp, sp, #96",
      "\tstr x0, [sp, #16]",
      "\tldp x9, x10, [x19]",
      "\tstp x9, x10, [sp, #0]",
      "\tstr x9, [sp, #24]",
      "\tstr xzr, [sp, #32]",
      "\tcmp x10, #11",
      "\tb.ne .Lappend_a_item_ready",
      "\tldr x11, [x9, #8]",
      "\tstr x11, [sp, #24]",
      "\tldr x11, [x9, #16]",
      "\tstr x11, [sp, #32]",
      ".Lappend_a_item_ready:",
      "\tldp x9, x10, [x19, #16]",
      "\tstr x9, [sp, #40]",
      "\tstr xzr, [sp, #48]",
      "\tcmp x10, #11",
      "\tb.ne .Lappend_a_acc_ready",
      "\tldr x11, [x9, #8]",
      "\tstr x11, [sp, #40]",
      "\tldr x11, [x9, #16]",
      "\tstr x11, [sp, #48]",
      ".Lappend_a_acc_ready:",
      "\tldr x9, [x9]",
      "\tmov x21, x9",
      "\tmov x22, #0",
      "\tldr x10, [sp, #8]",
      "\tcbz x10, .Lappend_a_build",
      "\tldr x9, [sp, #16]",
      "\tcbz x9, .Lappend_a_one",
      "\tcmp x10, #2",
      "\tb.eq .Lappend_a_count_go",
      "\tcmp x10, #4",
      "\tb.eq .Lappend_a_count_go",
      "\tcmp x10, #11",
      "\tb.ne .Lappend_a_one",
      "\tldr x9, [sp, #0]",
      "\tldr x9, [x9, #24]",
      "\tcmp x9, #2",
      "\tb.eq .Lappend_a_count_go",
      "\tcmp x9, #4",
      "\tb.ne .Lappend_a_one",
      ".Lappend_a_count_go:",
      "\tldr x9, [sp, #0]",
      "\tldr x23, [x9]",
      "\tmov x24, #0",
      ".Lappend_a_count:",
      "\tcmp x24, x23",
      "\tb.hs .Lappend_a_build",
      "\tldr x9, [sp, #32]",
      "\tadd x9, x9, x24",
      "\tlsl x9, x9, #4",
      "\tldr x11, [sp, #24]",
      "\tadd x11, x11, x9",
      "\tldr x11, [x11, #24]",
      "\tcbz x11, .Lappend_a_count_next",
      "\tadd x22, x22, #1",
      ".Lappend_a_count_next:",
      "\tadd x24, x24, #1",
      "\tb .Lappend_a_count",
      ".Lappend_a_one:",
      "\tmov x22, #1",
      ".Lappend_a_build:",
      "\tadd x0, x21, x22",
      "\tadd x0, x0, #1",
      "\tlsl x0, x0, #4",
      "\tbl alloc",
      "\tmov x23, x0",
      "\tadd x9, x21, x22",
      "\tstr x9, [x23]",
      "\tmov x24, #0",
      ".Lappend_a_copy:",
      "\tcmp x24, x21",
      "\tb.hs .Lappend_a_fill",
      "\tldr x9, [sp, #48]",
      "\tadd x9, x9, x24",
      "\tlsl x9, x9, #4",
      "\tldr x11, [sp, #40]",
      "\tadd x11, x11, x9",
      "\tldp x12, x13, [x11, #16]",
      "\tlsl x9, x24, #4",
      "\tadd x11, x23, x9",
      "\tstp x12, x13, [x11, #16]",
      "\tadd x24, x24, #1",
      "\tb .Lappend_a_copy",
      ".Lappend_a_fill:",
      "\tldr x10, [sp, #8]",
      "\tcbz x10, .Lappend_a_done",
      "\tldr x9, [sp, #16]",
      "\tcbz x9, .Lappend_a_single",
      "\tcmp x10, #2",
      "\tb.eq .Lappend_a_spread_go",
      "\tcmp x10, #4",
      "\tb.eq .Lappend_a_spread_go",
      "\tcmp x10, #11",
      "\tb.ne .Lappend_a_single",
      "\tldr x9, [sp, #0]",
      "\tldr x9, [x9, #24]",
      "\tcmp x9, #2",
      "\tb.eq .Lappend_a_spread_go",
      "\tcmp x9, #4",
      "\tb.ne .Lappend_a_single",
      ".Lappend_a_spread_go:",
      "\tldr x9, [sp, #0]",
      "\tldr x22, [x9]",
      "\tmov x24, #0",
      ".Lappend_a_spread:",
      "\tcmp x24, x22",
      "\tb.hs .Lappend_a_done",
      "\tldr x9, [sp, #32]",
      "\tadd x9, x9, x24",
      "\tlsl x9, x9, #4",
      "\tldr x11, [sp, #24]",
      "\tadd x11, x11, x9",
      "\tldp x12, x13, [x11, #16]",
      "\tcbz x13, .Lappend_a_spread_next",
      "\tlsl x9, x21, #4",
      "\tadd x11, x23, x9",
      "\tstp x12, x13, [x11, #16]",
      "\tadd x21, x21, #1",
      ".Lappend_a_spread_next:",
      "\tadd x24, x24, #1",
      "\tb .Lappend_a_spread",
      ".Lappend_a_single:",
      "\tlsl x9, x21, #4",
      "\tadd x11, x23, x9",
      "\tldp x12, x13, [sp, #0]",
      "\tstp x12, x13, [x11, #16]",
      ".Lappend_a_done:",
      "\tadd x19, x19, #16",
      "\tmov x9, #2",
      "\tstp x23, x9, [x19]",
      "\tadd sp, sp, #96",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
    );
    if (needRowfinish) lines.push(
      "// rowfinish_cell: x0 = vessel flag. Top acc list ->",
      "// the row's value in place: !_ drops, a bare row",
      "// drops a leftover open mouth beside a value, one",
      "// standing cell stands alone, none is !_.",
      "rowfinish_cell:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tsub sp, sp, #32",
      "\tstr x0, [sp, #0]",
      "\tldr x21, [x19]",
      "\tldr x22, [x21]",
      "\tstr xzr, [sp, #8]",
      "\tmov x24, #0",
      ".Lfinish_a_scan:",
      "\tcmp x24, x22",
      "\tb.hs .Lfinish_a_count",
      "\tlsl x9, x24, #4",
      "\tadd x11, x21, x9",
      "\tldr x11, [x11, #24]",
      "\tcbz x11, .Lfinish_a_scan_next",
      "\tcmp x11, #8",
      "\tb.eq .Lfinish_a_scan_next",
      "\tmov x9, #1",
      "\tstr x9, [sp, #8]",
      ".Lfinish_a_scan_next:",
      "\tadd x24, x24, #1",
      "\tb .Lfinish_a_scan",
      ".Lfinish_a_count:",
      "\tmov x23, #0",
      "\tmov x24, #0",
      ".Lfinish_a_count_loop:",
      "\tcmp x24, x22",
      "\tb.hs .Lfinish_a_build",
      "\tlsl x9, x24, #4",
      "\tadd x11, x21, x9",
      "\tldr x11, [x11, #24]",
      "\tcbz x11, .Lfinish_a_count_next",
      "\tldr x9, [sp, #0]",
      "\tcbnz x9, .Lfinish_a_count_take",
      "\tldr x9, [sp, #8]",
      "\tcbz x9, .Lfinish_a_count_take",
      "\tlsl x9, x24, #4",
      "\tadd x0, x21, x9",
      "\tadd x0, x0, #16",
      "\tbl has_open_mouth",
      "\tcbnz x0, .Lfinish_a_count_next",
      ".Lfinish_a_count_take:",
      "\tadd x23, x23, #1",
      ".Lfinish_a_count_next:",
      "\tadd x24, x24, #1",
      "\tb .Lfinish_a_count_loop",
      ".Lfinish_a_build:",
      "\tcbz x23, .Lfinish_a_void",
      "\tcmp x23, #1",
      "\tb.ne .Lfinish_a_list",
      "\tldr x9, [sp, #0]",
      "\tcmp x9, #2",
      "\tb.eq .Lfinish_a_list",
      "\tcmp x9, #3",
      "\tb.ne .Lfinish_a_single",
      "\tmov x24, #0",
      ".Lfinish_a_elem_scan:",
      "\tcmp x24, x22",
      "\tb.hs .Lfinish_a_single",
      "\tlsl x9, x24, #4",
      "\tadd x11, x21, x9",
      "\tldr x11, [x11, #24]",
      "\tcbz x11, .Lfinish_a_elem_next",
      "\tcmp x11, #2",
      "\tb.eq .Lfinish_a_list",
      "\tcmp x11, #4",
      "\tb.eq .Lfinish_a_list",
      "\tcmp x11, #6",
      "\tb.eq .Lfinish_a_list",
      "\tcmp x11, #7",
      "\tb.eq .Lfinish_a_list",
      "\tcmp x11, #11",
      "\tb.eq .Lfinish_a_list",
      "\tb .Lfinish_a_single",
      ".Lfinish_a_elem_next:",
      "\tadd x24, x24, #1",
      "\tb .Lfinish_a_elem_scan",
      ".Lfinish_a_list:",
      "\tadd x0, x23, #1",
      "\tlsl x0, x0, #4",
      "\tbl alloc",
      "\tstr x0, [sp, #16]",
      "\tstr x23, [x0]",
      "\tmov x23, #0",
      "\tmov x24, #0",
      ".Lfinish_a_fill:",
      "\tcmp x24, x22",
      "\tb.hs .Lfinish_a_list_done",
      "\tlsl x9, x24, #4",
      "\tadd x11, x21, x9",
      "\tldr x11, [x11, #24]",
      "\tcbz x11, .Lfinish_a_fill_next",
      "\tldr x9, [sp, #0]",
      "\tcbnz x9, .Lfinish_a_fill_take",
      "\tldr x9, [sp, #8]",
      "\tcbz x9, .Lfinish_a_fill_take",
      "\tlsl x9, x24, #4",
      "\tadd x0, x21, x9",
      "\tadd x0, x0, #16",
      "\tbl has_open_mouth",
      "\tcbnz x0, .Lfinish_a_fill_next",
      ".Lfinish_a_fill_take:",
      "\tlsl x9, x24, #4",
      "\tadd x11, x21, x9",
      "\tldp x12, x13, [x11, #16]",
      "\tlsl x9, x23, #4",
      "\tldr x11, [sp, #16]",
      "\tadd x11, x11, x9",
      "\tstp x12, x13, [x11, #16]",
      "\tadd x23, x23, #1",
      ".Lfinish_a_fill_next:",
      "\tadd x24, x24, #1",
      "\tb .Lfinish_a_fill",
      ".Lfinish_a_list_done:",
      "\tldr x9, [sp, #16]",
      "\tmov x10, #2",
      "\tstp x9, x10, [x19]",
      "\tb .Lfinish_a_ret",
      ".Lfinish_a_single:",
      "\tmov x24, #0",
      ".Lfinish_a_single_loop:",
      "\tlsl x9, x24, #4",
      "\tadd x11, x21, x9",
      "\tldr x11, [x11, #24]",
      "\tcbz x11, .Lfinish_a_single_next",
      "\tldr x9, [sp, #0]",
      "\tcbnz x9, .Lfinish_a_single_take",
      "\tldr x9, [sp, #8]",
      "\tcbz x9, .Lfinish_a_single_take",
      "\tlsl x9, x24, #4",
      "\tadd x0, x21, x9",
      "\tadd x0, x0, #16",
      "\tbl has_open_mouth",
      "\tcbnz x0, .Lfinish_a_single_next",
      ".Lfinish_a_single_take:",
      "\tlsl x9, x24, #4",
      "\tadd x11, x21, x9",
      "\tldp x12, x13, [x11, #16]",
      "\tstp x12, x13, [x19]",
      "\tb .Lfinish_a_ret",
      ".Lfinish_a_single_next:",
      "\tadd x24, x24, #1",
      "\tb .Lfinish_a_single_loop",
      ".Lfinish_a_void:",
      "\tstp xzr, xzr, [x19]",
      ".Lfinish_a_ret:",
      "\tadd sp, sp, #32",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      "// rowfinish_owned_cell: top cell is a loop vessel",
      "// the caller born and owns alone (loop-vessel-",
      "// return, the x64 reading). Flag-0 finish in place:",
      "// compact kept cells, one stands alone, none is",
      "// !_, two or more stand as this same vessel.",
      "rowfinish_owned_cell:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tsub sp, sp, #16",
      "\tldr x21, [x19]",
      "\tldr x22, [x21]",
      "\tstr xzr, [sp, #0]",
      "\tmov x24, #0",
      ".Lfinish_owned_a_scan:",
      "\tcmp x24, x22",
      "\tb.hs .Lfinish_owned_a_compact",
      "\tlsl x9, x24, #4",
      "\tadd x11, x21, x9",
      "\tldr x11, [x11, #24]",
      "\tcbz x11, .Lfinish_owned_a_scan_next",
      "\tcmp x11, #8",
      "\tb.eq .Lfinish_owned_a_scan_next",
      "\tmov x9, #1",
      "\tstr x9, [sp, #0]",
      ".Lfinish_owned_a_scan_next:",
      "\tadd x24, x24, #1",
      "\tb .Lfinish_owned_a_scan",
      ".Lfinish_owned_a_compact:",
      "\tmov x23, #0",
      "\tmov x24, #0",
      ".Lfinish_owned_a_loop:",
      "\tcmp x24, x22",
      "\tb.hs .Lfinish_owned_a_done",
      "\tlsl x9, x24, #4",
      "\tadd x11, x21, x9",
      "\tldr x11, [x11, #24]",
      "\tcbz x11, .Lfinish_owned_a_next",
      "\tldr x9, [sp, #0]",
      "\tcbz x9, .Lfinish_owned_a_take",
      "\tcmp x11, #8",
      "\tb.ne .Lfinish_owned_a_take",
      "\tlsl x9, x24, #4",
      "\tadd x0, x21, x9",
      "\tadd x0, x0, #16",
      "\tbl has_open_mouth",
      "\tcbnz x0, .Lfinish_owned_a_next",
      ".Lfinish_owned_a_take:",
      "\tlsl x9, x24, #4",
      "\tadd x11, x21, x9",
      "\tldp x12, x13, [x11, #16]",
      "\tlsl x9, x23, #4",
      "\tadd x11, x21, x9",
      "\tstp x12, x13, [x11, #16]",
      "\tadd x23, x23, #1",
      ".Lfinish_owned_a_next:",
      "\tadd x24, x24, #1",
      "\tb .Lfinish_owned_a_loop",
      ".Lfinish_owned_a_done:",
      "\tcbz x23, .Lfinish_owned_a_void",
      "\tcmp x23, #1",
      "\tb.eq .Lfinish_owned_a_single",
      "\tstr x23, [x21]",
      "\tmov x10, #2",
      "\tstp x21, x10, [x19]",
      "\tb .Lfinish_owned_a_ret",
      ".Lfinish_owned_a_single:",
      "\tldp x9, x10, [x21, #16]",
      "\tstp x9, x10, [x19]",
      "\tb .Lfinish_owned_a_ret",
      ".Lfinish_owned_a_void:",
      "\tstp xzr, xzr, [x19]",
      ".Lfinish_owned_a_ret:",
      "\tadd sp, sp, #16",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
    );
    if (usedFn.has("CLOSURE")) lines.push(
      "// closure_new: x0 = code id, x1 = capture count.",
      "// Pop the captures, push the Fn cell.",
      "closure_new:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tmov x21, x0",
      "\tmov x22, x1",
      "\tadd x0, x22, #2",
      "\tlsl x0, x0, #4",
      "\tbl alloc",
      "\tmov x23, x0",
      "\tadd x9, x22, #1",
      "\tstr x9, [x23]",
      "\tmov x9, #1",
      "\tstp x21, x9, [x23, #16]",
      "\tmov x24, #0",
      ".Lclosure_a_loop:",
      "\tcmp x24, x22",
      "\tb.hs .Lclosure_a_done",
      "\tsub x9, x22, x24",
      "\tsub x9, x9, #1",
      "\tlsl x9, x9, #4",
      "\tadd x11, x19, x9",
      "\tldp x12, x13, [x11]",
      "\tadd x9, x24, #1",
      "\tlsl x9, x9, #4",
      "\tadd x11, x23, x9",
      "\tstp x12, x13, [x11, #16]",
      "\tadd x24, x24, #1",
      "\tb .Lclosure_a_loop",
      ".Lclosure_a_done:",
      "\tlsl x9, x22, #4",
      "\tadd x19, x19, x9",
      "\tsub x19, x19, #16",
      "\tmov x9, #8",
      "\tstp x23, x9, [x19]",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
    );
    if (needApply) lines.push(
      "// apply_cell: x0 = mode (0 whole, 1 written vessel,",
      "// 2 force). Stack fn, arg -> result. A !_ argument",
      "// binds nothing, a !_ head lets the argument stand,",
      "// a non-function head stacks surplus, a spreading",
      "// vessel feeds mouth by mouth, a partial binds one",
      "// more cell, a full mouth row calls through",
      "// fn_table. Locals: 0 mode, 8 arg, 24 fn, 40 cur,",
      "// 56 index, 72 result, 88 view offset, 96 view base.",
      "apply_cell:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tsub sp, sp, #112",
      "\tstr x0, [sp, #0]",
      "\tldp x9, x10, [x19]",
      "\tstp x9, x10, [sp, #8]",
      "\tldp x9, x10, [x19, #16]",
      "\tstp x9, x10, [sp, #24]",
      "\tadd x19, x19, #32",
      "\tldr x10, [sp, #16]",
      "\tcbz x10, .Lapply_a_fn_stands",
      "\tldr x10, [sp, #32]",
      "\tcbz x10, .Lapply_a_arg_stands",
      "\tcmp x10, #8",
      "\tb.ne .Lapply_a_surplus",
      "\tldr x21, [sp, #24]",
      "\tmov x0, x21",
      "\tbl fn_info",
      "\tmov x22, x0",
      "\tldr x23, [x21]",
      "\tsub x23, x23, #1",
      "\tldr x9, [sp, #0]",
      "\tcbz x9, .Lapply_a_bind",
      "\tldr x10, [sp, #16]",
      "\tcmp x10, #2",
      "\tb.eq .Lapply_a_spread_check",
      "\tcmp x10, #11",
      "\tb.ne .Lapply_a_bind",
      "\tldr x9, [sp, #8]",
      "\tldr x9, [x9, #24]",
      "\tcmp x9, #2",
      "\tb.ne .Lapply_a_bind",
      ".Lapply_a_spread_check:",
      "\tldr x9, [x22, #16]",
      "\tcmp x23, x9",
      "\tb.ne .Lapply_a_bind",
      "\tldr x9, [x22, #24]",
      "\tcmp x9, #2",
      "\tb.eq .Lapply_a_spread_seats",
      "\tcmp x9, #7",
      "\tb.eq .Lapply_a_spread",
      "\tcbnz x9, .Lapply_a_bind",
      "\tldr x9, [x22, #8]",
      "\tcmp x9, #1",
      "\tb.ls .Lapply_a_bind",
      "\tb .Lapply_a_spread",
      ".Lapply_a_spread_seats:",
      "\tldr x9, [x22, #8]",
      "\tcmp x9, #1",
      "\tb.ls .Lapply_a_bind",
      "\tldr x9, [x22, #32]",
      "\tand x9, x9, #1",
      "\tcbnz x9, .Lapply_a_bind",
      ".Lapply_a_spread:",
      "\tldp x9, x10, [sp, #24]",
      "\tstp x9, x10, [sp, #40]",
      "\tstr xzr, [sp, #56]",
      "\tstr xzr, [sp, #88]",
      "\tldr x10, [sp, #16]",
      "\tcmp x10, #11",
      "\tb.ne .Lapply_a_spread_loop",
      "\tldr x9, [sp, #8]",
      "\tldr x11, [x9, #16]",
      "\tstr x11, [sp, #88]",
      "\tldr x11, [x9, #8]",
      "\tstr x11, [sp, #96]",
      ".Lapply_a_spread_loop:",
      "\tldr x9, [sp, #8]",
      "\tldr x9, [x9]",
      "\tldr x11, [sp, #56]",
      "\tcmp x11, x9",
      "\tb.hs .Lapply_a_cur_done",
      "\tldr x9, [sp, #56]",
      "\tldr x11, [sp, #88]",
      "\tadd x9, x9, x11",
      "\tlsl x9, x9, #4",
      "\tldr x11, [sp, #8]",
      "\tldr x12, [sp, #16]",
      "\tcmp x12, #11",
      "\tb.ne .Lapply_a_spread_present",
      "\tldr x11, [sp, #96]",
      ".Lapply_a_spread_present:",
      "\tadd x11, x11, x9",
      "\tldr x12, [x11, #24]",
      "\tcbz x12, .Lapply_a_spread_next",
      "\tadd x0, sp, #40",
      "\tbl has_open_mouth",
      "\tcbz x0, .Lapply_a_spread_surplus",
      "\tldp x0, x1, [sp, #40]",
      "\tbl cell_push",
      "\tldr x9, [sp, #56]",
      "\tldr x11, [sp, #88]",
      "\tadd x9, x9, x11",
      "\tlsl x9, x9, #4",
      "\tldr x11, [sp, #8]",
      "\tldr x12, [sp, #16]",
      "\tcmp x12, #11",
      "\tb.ne .Lapply_a_spread_elem",
      "\tldr x11, [sp, #96]",
      ".Lapply_a_spread_elem:",
      "\tadd x11, x11, x9",
      "\tldp x0, x1, [x11, #16]",
      "\tbl cell_push",
      "\tmov x0, #0",
      "\tbl apply_cell",
      "\tldp x9, x10, [x19]",
      "\tstp x9, x10, [sp, #40]",
      "\tadd x19, x19, #16",
      ".Lapply_a_spread_next:",
      "\tldr x9, [sp, #56]",
      "\tadd x9, x9, #1",
      "\tstr x9, [sp, #56]",
      "\tb .Lapply_a_spread_loop",
      ".Lapply_a_cur_done:",
      "\tldp x9, x10, [sp, #40]",
      "\tstp x9, x10, [sp, #72]",
      "\tb .Lapply_a_done",
      ".Lapply_a_spread_surplus:",
      "\tbl nil_push",
      "\tldp x0, x1, [sp, #40]",
      "\tbl cell_push",
      "\tmov x0, #1",
      "\tbl list_append",
      ".Lapply_a_surplus_rest:",
      "\tldr x9, [sp, #8]",
      "\tldr x9, [x9]",
      "\tldr x11, [sp, #56]",
      "\tcmp x11, x9",
      "\tb.hs .Lapply_a_surplus_finish",
      "\tldr x9, [sp, #56]",
      "\tldr x11, [sp, #88]",
      "\tadd x9, x9, x11",
      "\tlsl x9, x9, #4",
      "\tldr x11, [sp, #8]",
      "\tldr x12, [sp, #16]",
      "\tcmp x12, #11",
      "\tb.ne .Lapply_a_surplus_elem",
      "\tldr x11, [sp, #96]",
      ".Lapply_a_surplus_elem:",
      "\tadd x11, x11, x9",
      "\tldp x0, x1, [x11, #16]",
      "\tbl cell_push",
      "\tmov x0, #0",
      "\tbl list_append",
      "\tldr x9, [sp, #56]",
      "\tadd x9, x9, #1",
      "\tstr x9, [sp, #56]",
      "\tb .Lapply_a_surplus_rest",
      ".Lapply_a_surplus_finish:",
      "\tmov x0, #0",
      "\tbl rowfinish_cell",
      "\tldp x9, x10, [x19]",
      "\tstp x9, x10, [sp, #72]",
      "\tadd x19, x19, #16",
      "\tb .Lapply_a_done",
      ".Lapply_a_bind:",
      "\tadd x9, x23, #1",
      "\tldr x11, [x22, #8]",
      "\tldr x12, [x22, #16]",
      "\tadd x11, x11, x12",
      "\tcmp x9, x11",
      "\tb.hs .Lapply_a_call",
      "\tldr x9, [x21]",
      "\tadd x0, x9, #2",
      "\tlsl x0, x0, #4",
      "\tbl alloc",
      "\tmov x24, x0",
      "\tldr x9, [x21]",
      "\tadd x9, x9, #1",
      "\tstr x9, [x24]",
      "\tldr x23, [x21]",
      "\tmov x11, #0",
      ".Lapply_a_partial_copy:",
      "\tcmp x11, x23",
      "\tb.hs .Lapply_a_partial_arg",
      "\tlsl x12, x11, #4",
      "\tadd x13, x21, x12",
      "\tldp x14, x15, [x13, #16]",
      "\tadd x13, x24, x12",
      "\tstp x14, x15, [x13, #16]",
      "\tadd x11, x11, #1",
      "\tb .Lapply_a_partial_copy",
      ".Lapply_a_partial_arg:",
      "\tlsl x12, x23, #4",
      "\tadd x13, x24, x12",
      "\tldp x14, x15, [sp, #8]",
      "\tstp x14, x15, [x13, #16]",
      "\tstr x24, [sp, #72]",
      "\tmov x9, #8",
      "\tstr x9, [sp, #80]",
      "\tb .Lapply_a_done",
      ".Lapply_a_call:",
      "\tmov x24, #0",
      ".Lapply_a_call_loop:",
      "\tcmp x24, x23",
      "\tb.hs .Lapply_a_call_arg",
      "\tadd x9, x24, #1",
      "\tlsl x9, x9, #4",
      "\tadd x11, x21, x9",
      "\tldp x0, x1, [x11, #16]",
      "\tbl cell_push",
      "\tadd x24, x24, #1",
      "\tb .Lapply_a_call_loop",
      ".Lapply_a_call_arg:",
      "\tldp x0, x1, [sp, #8]",
      "\tbl cell_push",
      "\tldr x9, [x22]",
      "\tblr x9",
      "\tldp x9, x10, [x19]",
      "\tstp x9, x10, [sp, #72]",
      "\tadd x19, x19, #16",
      "\tb .Lapply_a_done",
      ".Lapply_a_surplus:",
      "\tbl nil_push",
      "\tldp x0, x1, [sp, #24]",
      "\tbl cell_push",
      "\tmov x0, #1",
      "\tbl list_append",
      "\tldp x0, x1, [sp, #8]",
      "\tbl cell_push",
      "\tmov x0, #1",
      "\tbl list_append",
      "\tmov x0, #0",
      "\tbl rowfinish_cell",
      "\tldp x9, x10, [x19]",
      "\tstp x9, x10, [sp, #72]",
      "\tadd x19, x19, #16",
      "\tb .Lapply_a_done",
      ".Lapply_a_fn_stands:",
      "\tldp x9, x10, [sp, #24]",
      "\tstp x9, x10, [sp, #72]",
      "\tb .Lapply_a_done",
      ".Lapply_a_arg_stands:",
      "\tldp x9, x10, [sp, #8]",
      "\tstp x9, x10, [sp, #72]",
      ".Lapply_a_done:",
      "\tldp x0, x1, [sp, #72]",
      "\tbl cell_push",
      "\tadd sp, sp, #112",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
    );
    if (usedFn.has("ROWSTEP")) lines.push(
      "// rowstep_cell: x0 = packed (vessel|bracket<<1|",
      "// spread<<2|mode<<3). Stack acc, item -> acc'.",
      "rowstep_cell:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tsub sp, sp, #48",
      "\tstr x0, [sp, #0]",
      "\tldp x9, x10, [x19]",
      "\tstp x9, x10, [sp, #8]",
      "\tldp x9, x10, [x19, #16]",
      "\tstp x9, x10, [sp, #24]",
      "\tadd x19, x19, #32",
      "\tldr x10, [sp, #16]",
      "\tcbz x10, .Lrowstep_a_acc_stands",
      "\tldr x21, [sp, #24]",
      "\tldr x22, [x21]",
      "\tcbz x22, .Lrowstep_a_append",
      "\tsub x9, x22, #1",
      "\tlsl x9, x9, #4",
      "\tadd x0, x21, x9",
      "\tadd x0, x0, #16",
      "\tbl has_open_mouth",
      "\tcbz x0, .Lrowstep_a_append",
      "// loop-vessel-return rest buffer, the x64 reading:",
      "// capacity acc length - 1, written in place.",
      "\tlsl x0, x22, #4",
      "\tbl alloc",
      "\tmov x23, x0",
      "\tstr xzr, [x23]",
      "\tsub x19, x19, #16",
      "\tmov x10, #2",
      "\tstp x23, x10, [x19]",
      "\tmov x24, #0",
      ".Lrowstep_a_rest:",
      "\tsub x9, x22, #1",
      "\tcmp x24, x9",
      "\tb.hs .Lrowstep_a_apply",
      "\tlsl x9, x24, #4",
      "\tadd x11, x21, x9",
      "\tldp x12, x13, [x11, #16]",
      "\tcbz x13, .Lrowstep_a_rest_next",
      "\tldr x9, [x23]",
      "\tlsl x10, x9, #4",
      "\tadd x11, x23, x10",
      "\tstp x12, x13, [x11, #16]",
      "\tadd x9, x9, #1",
      "\tstr x9, [x23]",
      ".Lrowstep_a_rest_next:",
      "\tadd x24, x24, #1",
      "\tb .Lrowstep_a_rest",
      ".Lrowstep_a_apply:",
      "\tsub x9, x22, #1",
      "\tlsl x9, x9, #4",
      "\tadd x11, x21, x9",
      "\tldp x0, x1, [x11, #16]",
      "\tbl cell_push",
      "\tldp x0, x1, [sp, #8]",
      "\tbl cell_push",
      "\tldr x0, [sp, #0]",
      "\tlsr x0, x0, #3",
      "\tbl apply_cell",
      "\tldr x10, [x19, #8]",
      "\tcbz x10, .Lrowstep_a_drop_result",
      "\tldr x0, [sp, #0]",
      "\tand x0, x0, #1",
      "\teor x0, x0, #1",
      "\tbl list_append",
      "\tb .Lrowstep_a_ret",
      ".Lrowstep_a_drop_result:",
      "\tadd x19, x19, #16",
      "\tb .Lrowstep_a_ret",
      ".Lrowstep_a_append:",
      "\tldp x0, x1, [sp, #24]",
      "\tbl cell_push",
      "\tldp x0, x1, [sp, #8]",
      "\tbl cell_push",
      "\tldr x9, [sp, #0]",
      "\tand x10, x9, #4",
      "\tcbnz x10, .Lrowstep_a_spread",
      "\tand x10, x9, #1",
      "\tcbnz x10, .Lrowstep_a_whole",
      ".Lrowstep_a_spread:",
      "\tmov x0, #1",
      "\tbl list_append",
      "\tb .Lrowstep_a_ret",
      ".Lrowstep_a_whole:",
      "\tmov x0, #0",
      "\tbl list_append",
      "\tb .Lrowstep_a_ret",
      ".Lrowstep_a_acc_stands:",
      "\tldp x0, x1, [sp, #24]",
      "\tbl cell_push",
      ".Lrowstep_a_ret:",
      "\tadd sp, sp, #48",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
    );
    if (usedFn.has("MAPAPPLY")) lines.push(
      "// mapapply_cell: stack fn, arg -> mapped row. Items",
      "// are a sequence's cells, a string's chars, or the",
      "// single value; !_ answers drop. loop-vessel-return:",
      "// accumulator born at item-count capacity, answers",
      "// written in place, finish compacts in place.",
      "mapapply_cell:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tsub sp, sp, #80",
      "\tldp x9, x10, [x19]",
      "\tstp x9, x10, [sp, #8]",
      "\tldp x9, x10, [x19, #16]",
      "\tstp x9, x10, [sp, #24]",
      "\tadd x19, x19, #32",
      "\tstr xzr, [sp, #40]",
      "\tstr xzr, [sp, #56]",
      "\tldr x10, [sp, #16]",
      "\tcmp x10, #11",
      "\tb.eq .Lmap_a_view",
      "\tcmp x10, #2",
      "\tb.eq .Lmap_a_seq",
      "\tcmp x10, #4",
      "\tb.eq .Lmap_a_seq",
      "\tmov x9, #1",
      "\tstr x9, [sp, #48]",
      "\tb .Lmap_a_buffer",
      ".Lmap_a_view:",
      "\tldr x9, [sp, #8]",
      "\tldr x11, [x9, #16]",
      "\tstr x11, [sp, #56]",
      ".Lmap_a_seq:",
      "\tldr x9, [sp, #8]",
      "\tldr x9, [x9]",
      "\tstr x9, [sp, #48]",
      ".Lmap_a_buffer:",
      "\tldr x0, [sp, #48]",
      "\tadd x0, x0, #1",
      "\tlsl x0, x0, #4",
      "\tbl alloc",
      "\tstr x0, [sp, #64]",
      "\tstr xzr, [x0]",
      "\tsub x19, x19, #16",
      "\tmov x10, #2",
      "\tstp x0, x10, [x19]",
      ".Lmap_a_loop:",
      "\tldr x9, [sp, #40]",
      "\tldr x11, [sp, #48]",
      "\tcmp x9, x11",
      "\tb.hs .Lmap_a_done",
      "\tldp x0, x1, [sp, #24]",
      "\tbl cell_push",
      "\tldr x10, [sp, #16]",
      "\tcmp x10, #11",
      "\tb.eq .Lmap_a_item_seq",
      "\tcmp x10, #2",
      "\tb.eq .Lmap_a_item_seq",
      "\tcmp x10, #4",
      "\tb.eq .Lmap_a_item_seq",
      "\tldp x0, x1, [sp, #8]",
      "\tbl cell_push",
      "\tb .Lmap_a_apply",
      ".Lmap_a_item_seq:",
      "\tldr x9, [sp, #40]",
      "\tldr x11, [sp, #56]",
      "\tadd x9, x9, x11",
      "\tlsl x9, x9, #4",
      "\tldr x11, [sp, #8]",
      "\tldr x12, [sp, #16]",
      "\tcmp x12, #11",
      "\tb.ne .Lmap_a_item_go",
      "\tldr x11, [x11, #8]",
      ".Lmap_a_item_go:",
      "\tadd x11, x11, x9",
      "\tldp x0, x1, [x11, #16]",
      "\tbl cell_push",
      ".Lmap_a_apply:",
      "\tmov x0, #2",
      "\tbl apply_cell",
      "\tldr x10, [x19, #8]",
      "\tcbz x10, .Lmap_a_drop",
      "\tldr x11, [sp, #64]",
      "\tldr x9, [x11]",
      "\tlsl x10, x9, #4",
      "\tadd x11, x11, x10",
      "\tldp x12, x13, [x19]",
      "\tstp x12, x13, [x11, #16]",
      "\tldr x11, [sp, #64]",
      "\tadd x9, x9, #1",
      "\tstr x9, [x11]",
      ".Lmap_a_drop:",
      "\tadd x19, x19, #16",
      ".Lmap_a_next:",
      "\tldr x9, [sp, #40]",
      "\tadd x9, x9, #1",
      "\tstr x9, [sp, #40]",
      "\tb .Lmap_a_loop",
      ".Lmap_a_done:",
      "\tbl rowfinish_owned_cell",
      "\tadd sp, sp, #80",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
    );
    if (usedFn.has("FOLDOP")) lines.push(
      "// foldop_cell: x0 = fold op (0 + 1 - 2 * 3 / 4 <",
      "// 5 <= 6 > 7 >= 8 = 9 == 10 %). Top arg -> folded",
      "// value in place. Locals: 0 op, 8 arg, 24 acc,",
      "// 40 index, 48 count, 56 has, 64 item, 80 view off.",
      "foldop_cell:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tsub sp, sp, #96",
      "\tstr x0, [sp, #0]",
      "\tldp x9, x10, [x19]",
      "\tstp x9, x10, [sp, #8]",
      "\tstr xzr, [sp, #40]",
      "\tstr xzr, [sp, #56]",
      "\tstr xzr, [sp, #80]",
      "\tcmp x10, #11",
      "\tb.eq .Lfold_a_view",
      "\tcmp x10, #2",
      "\tb.eq .Lfold_a_seq",
      "\tcmp x10, #4",
      "\tb.eq .Lfold_a_seq",
      "\tmov x9, #1",
      "\tstr x9, [sp, #48]",
      "\tb .Lfold_a_loop",
      ".Lfold_a_view:",
      "\tldr x9, [sp, #8]",
      "\tldr x11, [x9, #16]",
      "\tstr x11, [sp, #80]",
      ".Lfold_a_seq:",
      "\tldr x9, [sp, #8]",
      "\tldr x9, [x9]",
      "\tstr x9, [sp, #48]",
      ".Lfold_a_loop:",
      "\tldr x9, [sp, #40]",
      "\tldr x11, [sp, #48]",
      "\tcmp x9, x11",
      "\tb.hs .Lfold_a_done",
      "\tldr x10, [sp, #16]",
      "\tcmp x10, #11",
      "\tb.eq .Lfold_a_item_seq",
      "\tcmp x10, #2",
      "\tb.eq .Lfold_a_item_seq",
      "\tcmp x10, #4",
      "\tb.eq .Lfold_a_item_seq",
      "\tldp x9, x10, [sp, #8]",
      "\tstp x9, x10, [sp, #64]",
      "\tb .Lfold_a_item",
      ".Lfold_a_item_seq:",
      "\tldr x9, [sp, #40]",
      "\tldr x11, [sp, #80]",
      "\tadd x9, x9, x11",
      "\tlsl x9, x9, #4",
      "\tldr x11, [sp, #8]",
      "\tldr x12, [sp, #16]",
      "\tcmp x12, #11",
      "\tb.ne .Lfold_a_item_go",
      "\tldr x11, [x11, #8]",
      ".Lfold_a_item_go:",
      "\tadd x11, x11, x9",
      "\tldp x12, x13, [x11, #16]",
      "\tstp x12, x13, [sp, #64]",
      ".Lfold_a_item:",
      "\tldr x9, [sp, #0]",
      "\tcmp x9, #3",
      "\tb.ls .Lfold_a_arith",
      "\tcmp x9, #10",
      "\tb.eq .Lfold_a_arith",
      "\tldr x10, [sp, #72]",
      "\tcbz x10, .Lfold_a_next",
      "\tldr x9, [sp, #56]",
      "\tcbz x9, .Lfold_a_take",
      "\tldr x9, [sp, #0]",
      "\tcmp x9, #8",
      "\tb.hs .Lfold_a_deep",
      "\tcmp x9, #5",
      "\tb.ls .Lfold_a_min",
      "\tldp x0, x1, [sp, #24]",
      "\tbl cell_push",
      "\tldp x0, x1, [sp, #64]",
      "\tbl cell_push",
      "\tb .Lfold_a_order_kernel",
      ".Lfold_a_min:",
      "\tldp x0, x1, [sp, #64]",
      "\tbl cell_push",
      "\tldp x0, x1, [sp, #24]",
      "\tbl cell_push",
      ".Lfold_a_order_kernel:",
      "\tmov x0, #2",
      "\tbl arith_cell",
      "\tldr x10, [x19, #8]",
      "\tcbz x10, .Lfold_a_void_pop",
      "\tldr x9, [x19]",
      "\tcbz x9, .Lfold_a_keep_pop",
      "\tadd x19, x19, #16",
      "\tb .Lfold_a_take",
      ".Lfold_a_keep_pop:",
      "\tadd x19, x19, #16",
      "\tb .Lfold_a_next",
      ".Lfold_a_void_pop:",
      "\tadd x19, x19, #16",
      "\tb .Lfold_a_void",
      ".Lfold_a_deep:",
      "\tadd x0, sp, #24",
      "\tadd x1, sp, #64",
      "\tbl deep_eq",
      "\tcbz x0, .Lfold_a_void",
      "\tb .Lfold_a_next",
      ".Lfold_a_arith:",
      "\tldr x9, [sp, #56]",
      "\tcbz x9, .Lfold_a_take",
      "\tldp x0, x1, [sp, #24]",
      "\tbl cell_push",
      "\tldp x0, x1, [sp, #64]",
      "\tbl cell_push",
      "\tldr x9, [sp, #0]",
      "\tcmp x9, #0",
      "\tb.eq .Lfold_a_op0",
      "\tcmp x9, #1",
      "\tb.eq .Lfold_a_op1",
      "\tcmp x9, #2",
      "\tb.eq .Lfold_a_op3",
      "\tcmp x9, #10",
      "\tb.eq .Lfold_a_op8",
      "\tmov x0, #5",
      "\tb .Lfold_a_op_go",
      ".Lfold_a_op0:",
      "\tmov x0, #0",
      "\tb .Lfold_a_op_go",
      ".Lfold_a_op1:",
      "\tmov x0, #1",
      "\tb .Lfold_a_op_go",
      ".Lfold_a_op3:",
      "\tmov x0, #3",
      "\tb .Lfold_a_op_go",
      ".Lfold_a_op8:",
      "\tmov x0, #8",
      ".Lfold_a_op_go:",
      "\tbl arith_cell",
      "\tldp x9, x10, [x19]",
      "\tstp x9, x10, [sp, #24]",
      "\tadd x19, x19, #16",
      "\tb .Lfold_a_next",
      ".Lfold_a_take:",
      "\tldp x9, x10, [sp, #64]",
      "\tstp x9, x10, [sp, #24]",
      "\tmov x9, #1",
      "\tstr x9, [sp, #56]",
      ".Lfold_a_next:",
      "\tldr x9, [sp, #40]",
      "\tadd x9, x9, #1",
      "\tstr x9, [sp, #40]",
      "\tb .Lfold_a_loop",
      ".Lfold_a_done:",
      "\tldr x9, [sp, #56]",
      "\tcbz x9, .Lfold_a_void",
      "\tldp x9, x10, [sp, #24]",
      "\tstp x9, x10, [x19]",
      "\tb .Lfold_a_ret",
      ".Lfold_a_void:",
      "\tstp xzr, xzr, [x19]",
      ".Lfold_a_ret:",
      "\tadd sp, sp, #96",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
    );
    if (usedTypedFoldop) lines.push(
      "// foldop_int_cell (snir-typed-foldop-int), the",
      "// x64 reading: x0 = fold op (0 + 1 - 2 *), top",
      "// cell seated [Int ~Int] -> MaybeInt in place",
      "// (empty vessel is !_). Payload-only loop, stride",
      "// 16, wrapping i64, zero calls per element; one",
      "// lodging guard (list 2 / view 11 over a list",
      "// base) falls back to foldop_cell with the input",
      "// cell and x0 untouched.",
      "foldop_int_cell:",
      "\tldp x9, x10, [x19]",
      "\tcmp x10, #2",
      "\tb.eq .Lfti_a_list",
      "\tcmp x10, #11",
      "\tb.ne foldop_cell",
      "\tldr x14, [x9, #24]",
      "\tcmp x14, #2",
      "\tb.ne foldop_cell",
      "\tldr x12, [x9]",
      "\tldr x13, [x9, #16]",
      "\tldr x11, [x9, #8]",
      "\tb .Lfti_a_go",
      ".Lfti_a_list:",
      "\tmov x11, x9",
      "\tldr x12, [x9]",
      "\tmov x13, #0",
      ".Lfti_a_go:",
      "\tcbz x12, .Lfti_a_void",
      "\tlsl x13, x13, #4",
      "\tadd x11, x11, x13",
      "\tldr x9, [x11, #16]",
      "\tmov x13, #1",
      "\tcmp x0, #0",
      "\tb.eq .Lfti_a_add",
      "\tcmp x0, #1",
      "\tb.eq .Lfti_a_sub",
      ".Lfti_a_mul:",
      "\tcmp x13, x12",
      "\tb.hs .Lfti_a_done",
      "\tadd x11, x11, #16",
      "\tldr x10, [x11, #16]",
      "\tmul x9, x9, x10",
      "\tadd x13, x13, #1",
      "\tb .Lfti_a_mul",
      ".Lfti_a_add:",
      "\tcmp x13, x12",
      "\tb.hs .Lfti_a_done",
      "\tadd x11, x11, #16",
      "\tldr x10, [x11, #16]",
      "\tadd x9, x9, x10",
      "\tadd x13, x13, #1",
      "\tb .Lfti_a_add",
      ".Lfti_a_sub:",
      "\tcmp x13, x12",
      "\tb.hs .Lfti_a_done",
      "\tadd x11, x11, #16",
      "\tldr x10, [x11, #16]",
      "\tsub x9, x9, x10",
      "\tadd x13, x13, #1",
      "\tb .Lfti_a_sub",
      ".Lfti_a_done:",
      "\tmov x10, #1",
      "\tstp x9, x10, [x19]",
      "\tret",
      ".Lfti_a_void:",
      "\tstp xzr, xzr, [x19]",
      "\tret",
    );
    if (usedTypedFloatFoldop) lines.push(
      "// foldop_float_cell (float-seat), the x64",
      "// reading: x0 = fold op (0 + 1 - 2 * 3 /), top",
      "// cell seated [Float ~Float] -> MaybeFloat in",
      "// place (empty vessel is !_). Payload loop,",
      "// lodging guard falls back to foldop_cell with",
      "// the input cell and x0 untouched; the",
      "// accumulator present flag (x14) carries the",
      "// survival law across a non-finite / zero-",
      "// divisor step, exactly as foldop_cell reads.",
      "foldop_float_cell:",
      "\tldp x9, x10, [x19]",
      "\tcmp x10, #2",
      "\tb.eq .Lftf_a_list",
      "\tcmp x10, #11",
      "\tb.ne foldop_cell",
      "\tldr x14, [x9, #24]",
      "\tcmp x14, #2",
      "\tb.ne foldop_cell",
      "\tldr x12, [x9]",
      "\tldr x13, [x9, #16]",
      "\tldr x11, [x9, #8]",
      "\tb .Lftf_a_go",
      ".Lftf_a_list:",
      "\tmov x11, x9",
      "\tldr x12, [x9]",
      "\tmov x13, #0",
      ".Lftf_a_go:",
      "\tcbz x12, .Lftf_a_void",
      "\tlsl x13, x13, #4",
      "\tadd x11, x11, x13",
      "\tldr x9, [x11, #16]",
      "\tmov x13, #1",
      "\tmov x14, #1",
      ".Lftf_a_loop:",
      "\tcmp x13, x12",
      "\tb.hs .Lftf_a_done",
      "\tadd x11, x11, #16",
      "\tldr x10, [x11, #16]",
      "\tcbz x14, .Lftf_a_take",
      "\tfmov d0, x9",
      "\tfmov d1, x10",
      "\tcmp x0, #0",
      "\tb.eq .Lftf_a_add",
      "\tcmp x0, #1",
      "\tb.eq .Lftf_a_sub",
      "\tcmp x0, #2",
      "\tb.eq .Lftf_a_mul",
      "\tfcmp d1, #0.0",
      "\tb.eq .Lftf_a_voidacc",
      "\tfdiv d0, d0, d1",
      "\tb .Lftf_a_result",
      ".Lftf_a_add:",
      "\tfadd d0, d0, d1",
      "\tb .Lftf_a_result",
      ".Lftf_a_sub:",
      "\tfsub d0, d0, d1",
      "\tb .Lftf_a_result",
      ".Lftf_a_mul:",
      "\tfmul d0, d0, d1",
      ".Lftf_a_result:",
      "\tfmov x9, d0",
      "\tlsr x15, x9, #52",
      "\tand x15, x15, #2047",
      "\tcmp x15, #2047",
      "\tb.eq .Lftf_a_voidacc",
      "\tb .Lftf_a_next",
      ".Lftf_a_take:",
      "\tmov x9, x10",
      "\tmov x14, #1",
      "\tb .Lftf_a_next",
      ".Lftf_a_voidacc:",
      "\tmov x14, #0",
      ".Lftf_a_next:",
      "\tadd x13, x13, #1",
      "\tb .Lftf_a_loop",
      ".Lftf_a_done:",
      "\tcbz x14, .Lftf_a_void",
      "\tmov x10, #3",
      "\tstp x9, x10, [x19]",
      "\tret",
      ".Lftf_a_void:",
      "\tstp xzr, xzr, [x19]",
      "\tret",
    );
    if (usedFn.has("PFCMP")) lines.push(
      "// pfcmp_cell: x0 = packed (op<<3 | pointfree<<2 |",
      "// missingRight<<1 | unit). Ops 0 < 1 <= 2 > 3 >=",
      "// 4 = 5 == 6 != 7 !==. Stack l, r -> witness or !_.",
      "pfcmp_cell:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tsub sp, sp, #64",
      "\tstr x0, [sp, #0]",
      "\tldp x9, x10, [x19]",
      "\tstp x9, x10, [sp, #24]",
      "\tldp x9, x10, [x19, #16]",
      "\tstp x9, x10, [sp, #8]",
      "\tadd x19, x19, #32",
      "\tldr x9, [sp, #0]",
      "\tlsr x9, x9, #3",
      "\tstr x9, [sp, #40]",
      "\tcmp x9, #6",
      "\tb.hs .Lpfcmp_a_neq",
      "\tldr x10, [sp, #16]",
      "\tcbz x10, .Lpfcmp_a_void",
      "\tldr x10, [sp, #32]",
      "\tcbz x10, .Lpfcmp_a_void",
      "\tldr x9, [sp, #40]",
      "\tcmp x9, #5",
      "\tb.eq .Lpfcmp_a_deep",
      "\tldr x9, [sp, #0]",
      "\tand x9, x9, #4",
      "\tcbz x9, .Lpfcmp_a_void",
      "\tldr x10, [sp, #16]",
      "\tcmp x10, #1",
      "\tb.ne .Lpfcmp_a_void",
      "\tldr x10, [sp, #32]",
      "\tcmp x10, #1",
      "\tb.ne .Lpfcmp_a_void",
      "\tldr x9, [sp, #8]",
      "\tldr x11, [sp, #24]",
      "\tldr x12, [sp, #40]",
      "\tcmp x12, #0",
      "\tb.eq .Lpfcmp_a_lt",
      "\tcmp x12, #1",
      "\tb.eq .Lpfcmp_a_le",
      "\tcmp x12, #2",
      "\tb.eq .Lpfcmp_a_gt",
      "\tcmp x12, #3",
      "\tb.eq .Lpfcmp_a_ge",
      "\tcmp x9, x11",
      "\tb.eq .Lpfcmp_a_holds",
      "\tb .Lpfcmp_a_void",
      ".Lpfcmp_a_lt:",
      "\tcmp x9, x11",
      "\tb.lt .Lpfcmp_a_holds",
      "\tb .Lpfcmp_a_void",
      ".Lpfcmp_a_le:",
      "\tcmp x9, x11",
      "\tb.le .Lpfcmp_a_holds",
      "\tb .Lpfcmp_a_void",
      ".Lpfcmp_a_gt:",
      "\tcmp x9, x11",
      "\tb.gt .Lpfcmp_a_holds",
      "\tb .Lpfcmp_a_void",
      ".Lpfcmp_a_ge:",
      "\tcmp x9, x11",
      "\tb.ge .Lpfcmp_a_holds",
      "\tb .Lpfcmp_a_void",
      ".Lpfcmp_a_holds:",
      "\tldr x9, [sp, #0]",
      "\tand x9, x9, #1",
      "\tcbnz x9, .Lpfcmp_a_witness_r",
      "\tb .Lpfcmp_a_witness_l",
      ".Lpfcmp_a_deep:",
      "\tadd x0, sp, #8",
      "\tadd x1, sp, #24",
      "\tbl deep_eq",
      "\tcbz x0, .Lpfcmp_a_void",
      "\tb .Lpfcmp_a_witness_l",
      ".Lpfcmp_a_neq:",
      "\tldr x9, [sp, #0]",
      "\tand x9, x9, #4",
      "\tcbnz x9, .Lpfcmp_a_neq_sides",
      "\tldr x10, [sp, #16]",
      "\tcmp x10, #8",
      "\tb.ne .Lpfcmp_a_neq_r",
      "\tstr xzr, [sp, #8]",
      "\tstr xzr, [sp, #16]",
      ".Lpfcmp_a_neq_r:",
      "\tldr x10, [sp, #32]",
      "\tcmp x10, #8",
      "\tb.ne .Lpfcmp_a_neq_sides",
      "\tstr xzr, [sp, #24]",
      "\tstr xzr, [sp, #32]",
      ".Lpfcmp_a_neq_sides:",
      "\tldr x10, [sp, #16]",
      "\tcbz x10, .Lpfcmp_a_neq_lvoid",
      "\tldr x10, [sp, #32]",
      "\tcbz x10, .Lpfcmp_a_witness_l",
      "\tldr x9, [sp, #40]",
      "\tcmp x9, #7",
      "\tb.eq .Lpfcmp_a_neq_deep",
      "// The scalar seat of != (eq-scalar-seat): a present",
      "// non-scalar side (list 2, Str 4, struct 6, range 7,",
      "// fn 8, view 11) answers !_; the place-number mix",
      "// (tag 10 beside 1/3/5) answers the carried !_.",
      "\tldr x10, [sp, #16]",
      "\tcmp x10, #2",
      "\tb.eq .Lpfcmp_a_void",
      "\tcmp x10, #4",
      "\tb.eq .Lpfcmp_a_void",
      "\tcmp x10, #6",
      "\tb.eq .Lpfcmp_a_void",
      "\tcmp x10, #7",
      "\tb.eq .Lpfcmp_a_void",
      "\tcmp x10, #8",
      "\tb.eq .Lpfcmp_a_void",
      "\tcmp x10, #11",
      "\tb.eq .Lpfcmp_a_void",
      "\tldr x11, [sp, #32]",
      "\tcmp x11, #2",
      "\tb.eq .Lpfcmp_a_void",
      "\tcmp x11, #4",
      "\tb.eq .Lpfcmp_a_void",
      "\tcmp x11, #6",
      "\tb.eq .Lpfcmp_a_void",
      "\tcmp x11, #7",
      "\tb.eq .Lpfcmp_a_void",
      "\tcmp x11, #8",
      "\tb.eq .Lpfcmp_a_void",
      "\tcmp x11, #11",
      "\tb.eq .Lpfcmp_a_void",
      "\tcmp x10, #10",
      "\tb.eq .Lpfcmp_a_neq_place_l",
      "\tcmp x11, #10",
      "\tb.ne .Lpfcmp_a_neq_seat_ok",
      "\tcmp x10, #1",
      "\tb.eq .Lpfcmp_a_void",
      "\tcmp x10, #3",
      "\tb.eq .Lpfcmp_a_void",
      "\tcmp x10, #5",
      "\tb.eq .Lpfcmp_a_void",
      "\tb .Lpfcmp_a_neq_seat_ok",
      ".Lpfcmp_a_neq_place_l:",
      "\tcmp x11, #1",
      "\tb.eq .Lpfcmp_a_void",
      "\tcmp x11, #3",
      "\tb.eq .Lpfcmp_a_void",
      "\tcmp x11, #5",
      "\tb.eq .Lpfcmp_a_void",
      ".Lpfcmp_a_neq_seat_ok:",
      "\tldr x9, [sp, #0]",
      "\tand x9, x9, #4",
      "\tcbz x9, .Lpfcmp_a_neq_eq",
      "\tldr x10, [sp, #16]",
      "\tcmp x10, #1",
      "\tb.ne .Lpfcmp_a_void",
      "\tldr x10, [sp, #32]",
      "\tcmp x10, #1",
      "\tb.ne .Lpfcmp_a_void",
      ".Lpfcmp_a_neq_eq:",
      "\tldp x0, x1, [sp, #8]",
      "\tbl cell_push",
      "\tldp x0, x1, [sp, #24]",
      "\tbl cell_push",
      "\tmov x0, #4",
      "\tbl arith_cell",
      "\tldp x9, x10, [x19]",
      "\tadd x19, x19, #16",
      "\tcbz x10, .Lpfcmp_a_witness_l",
      "\tcbnz x9, .Lpfcmp_a_void",
      "\tb .Lpfcmp_a_witness_l",
      ".Lpfcmp_a_neq_deep:",
      "\tadd x0, sp, #8",
      "\tadd x1, sp, #24",
      "\tbl deep_eq",
      "\tcbnz x0, .Lpfcmp_a_void",
      "\tb .Lpfcmp_a_witness_l",
      ".Lpfcmp_a_neq_lvoid:",
      "\tldr x10, [sp, #32]",
      "\tcbz x10, .Lpfcmp_a_void",
      "\tb .Lpfcmp_a_witness_r",
      ".Lpfcmp_a_witness_l:",
      "\tldp x0, x1, [sp, #8]",
      "\tbl cell_push",
      "\tb .Lpfcmp_a_ret",
      ".Lpfcmp_a_witness_r:",
      "\tldp x0, x1, [sp, #24]",
      "\tbl cell_push",
      "\tb .Lpfcmp_a_ret",
      ".Lpfcmp_a_void:",
      "\tmov x0, #0",
      "\tmov x1, #0",
      "\tbl cell_push",
      ".Lpfcmp_a_ret:",
      "\tadd sp, sp, #64",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
    );
    if (usedFn.has("PRODUCT")) lines.push(
      "// product_cell: x0 = n. Stack n factors -> the",
      "// comma product: !_ factors drop; one standing",
      "// factor stands; with two or more, whole-function",
      "// factors void together. loop-vessel-return: many",
      "// path accumulator born at capacity n, in place.",
      "product_cell:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tsub sp, sp, #48",
      "\tstr x0, [sp, #0]",
      "\tmov x23, #0",
      "\tmov x24, #0",
      ".Lproduct_a_count:",
      "\tldr x9, [sp, #0]",
      "\tcmp x24, x9",
      "\tb.hs .Lproduct_a_counted",
      "\tlsl x9, x24, #4",
      "\tadd x11, x19, x9",
      "\tldr x11, [x11, #8]",
      "\tcbz x11, .Lproduct_a_count_next",
      "\tadd x23, x23, #1",
      ".Lproduct_a_count_next:",
      "\tadd x24, x24, #1",
      "\tb .Lproduct_a_count",
      ".Lproduct_a_counted:",
      "\tstr xzr, [sp, #8]",
      "\tstr xzr, [sp, #16]",
      "\tcmp x23, #1",
      "\tb.hi .Lproduct_a_many",
      "\tmov x24, #0",
      ".Lproduct_a_find:",
      "\tldr x9, [sp, #0]",
      "\tcmp x24, x9",
      "\tb.hs .Lproduct_a_collapse",
      "\tlsl x9, x24, #4",
      "\tadd x11, x19, x9",
      "\tldr x11, [x11, #8]",
      "\tcbz x11, .Lproduct_a_find_next",
      "\tlsl x9, x24, #4",
      "\tadd x11, x19, x9",
      "\tldp x12, x13, [x11]",
      "\tstp x12, x13, [sp, #8]",
      "\tb .Lproduct_a_collapse",
      ".Lproduct_a_find_next:",
      "\tadd x24, x24, #1",
      "\tb .Lproduct_a_find",
      ".Lproduct_a_many:",
      "\tldr x0, [sp, #0]",
      "\tadd x0, x0, #1",
      "\tlsl x0, x0, #4",
      "\tbl alloc",
      "\tstr x0, [sp, #24]",
      "\tstr xzr, [x0]",
      "\tsub x19, x19, #16",
      "\tmov x10, #2",
      "\tstp x0, x10, [x19]",
      "\tmov x24, #0",
      ".Lproduct_a_loop:",
      "\tldr x9, [sp, #0]",
      "\tcmp x24, x9",
      "\tb.hs .Lproduct_a_finish",
      "\tsub x9, x9, x24",
      "\tlsl x9, x9, #4",
      "\tadd x11, x19, x9",
      "\tldr x11, [x11, #8]",
      "\tcbz x11, .Lproduct_a_next",
      "\tcmp x11, #8",
      "\tb.eq .Lproduct_a_next",
      "\tldr x9, [sp, #0]",
      "\tsub x9, x9, x24",
      "\tlsl x9, x9, #4",
      "\tadd x11, x19, x9",
      "\tldp x12, x13, [x11]",
      "\tldr x11, [sp, #24]",
      "\tldr x9, [x11]",
      "\tlsl x10, x9, #4",
      "\tadd x11, x11, x10",
      "\tstp x12, x13, [x11, #16]",
      "\tldr x11, [sp, #24]",
      "\tadd x9, x9, #1",
      "\tstr x9, [x11]",
      ".Lproduct_a_next:",
      "\tadd x24, x24, #1",
      "\tb .Lproduct_a_loop",
      ".Lproduct_a_finish:",
      "\tbl rowfinish_owned_cell",
      "\tldp x9, x10, [x19]",
      "\tstp x9, x10, [sp, #8]",
      "\tadd x19, x19, #16",
      ".Lproduct_a_collapse:",
      "\tldr x9, [sp, #0]",
      "\tsub x9, x9, #1",
      "\tlsl x9, x9, #4",
      "\tadd x19, x19, x9",
      "\tldp x9, x10, [sp, #8]",
      "\tstp x9, x10, [x19]",
      "\tadd sp, sp, #48",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
    );
    if (usedFn.has("ADDR")) lines.push(
      "// addr_cell: $ lifts a function to its address in",
      "// place.",
      "addr_cell:",
      "\tldr x10, [x19, #8]",
      "\tcmp x10, #8",
      "\tb.eq .Laddr_a_lift",
      "\tcmp x10, #9",
      "\tb.eq .Laddr_a_done",
      "\tstp xzr, xzr, [x19]",
      "\tret",
      ".Laddr_a_lift:",
      "\tmov x10, #9",
      "\tstr x10, [x19, #8]",
      ".Laddr_a_done:",
      "\tret",
    );
    if (usedFn.has("SITE")) lines.push(
      "// site_cell: a leftover function at an evaluation",
      "// site is !_.",
      "site_cell:",
      "\tldr x10, [x19, #8]",
      "\tcmp x10, #8",
      "\tb.ne .Lsite_a_done",
      "\tstp xzr, xzr, [x19]",
      ".Lsite_a_done:",
      "\tret",
    );
    if (usedFn.has("ISFN")) lines.push(
      "// isfn_cell: top cell -> Int 1/0.",
      "isfn_cell:",
      "\tmov x9, #0",
      "\tldr x10, [x19, #8]",
      "\tcmp x10, #8",
      "\tb.ne .Lisfn_a_done",
      "\tmov x9, #1",
      ".Lisfn_a_done:",
      "\tmov x10, #1",
      "\tstp x9, x10, [x19]",
      "\tret",
    );
    if (usedFn.has("CHECKFN")) lines.push(
      "// checkfn_cell: x0 = identity code, x1 = voidFn",
      "// code. A function stands, !_ becomes identity,",
      "// anything else becomes the void function.",
      "checkfn_cell:",
      "\tldr x10, [x19, #8]",
      "\tcmp x10, #8",
      "\tb.eq .Lcheckfn_a_done",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tcbz x10, .Lcheckfn_a_id",
      "\tmov x21, x1",
      "\tb .Lcheckfn_a_build",
      ".Lcheckfn_a_id:",
      "\tmov x21, x0",
      ".Lcheckfn_a_build:",
      "\tmov x0, #32",
      "\tbl alloc",
      "\tmov x9, #1",
      "\tstr x9, [x0]",
      "\tmov x10, #1",
      "\tstp x21, x10, [x0, #16]",
      "\tmov x10, #8",
      "\tstp x0, x10, [x19]",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      ".Lcheckfn_a_done:",
      "\tret",
    );
    if (needFnTable) {
      // fn_table entry: code ptr, arity, captures,
      // kind, seatMask (same layout as x64).
      lines.push("\t.data", "\t.align 3", "fn_table:");
      for (const name of defs.keys()) {
        const info = prog.fns?.get(name);
        lines.push(`\t.quad ${defLabel(name)}`,
          `\t.quad ${info?.arity ?? 0}`,
          `\t.quad ${info?.captures ?? 0}`,
          `\t.quad ${KIND_CODE[info?.kind ?? "plain"] ?? 0}`,
          `\t.quad ${info?.seatMask ?? 0}`);
      }
      lines.push("fn_table_end:", "\t.text");
    }
  }

  if (usedEmit) {
    // emit_cell: # writes once; value stays. Int
    // decimal, Float fixed 6 decimals, Char/Str (and a
    // Str view) as UTF-8 text, each + newline. Other
    // kinds write nothing. Same reading as x64,
    // NaN included: the comisd unordered path prints
    // the cvttsd2si indefinite value, so the fcmp
    // unordered path sets INT_MIN by hand.
    lines.push(
      "// emit_cell: top cell stays; writes once.",
      "emit_cell:",
      "\tldr x10, [x19, #8]",
      "\tcmp x10, #1",
      "\tb.eq .Lemit_a_int",
      "\tcmp x10, #3",
      "\tb.eq .Lemit_a_float",
      "\tcmp x10, #5",
      "\tb.eq .Lemit_a_char",
      "\tcmp x10, #4",
      "\tb.eq .Lemit_a_str",
      "\tcmp x10, #11",
      "\tb.ne .Lemit_a_none",
      "\tldr x9, [x19]",
      "\tldr x10, [x9, #24]",
      "\tcmp x10, #4",
      "\tb.eq .Lemit_a_str_view",
      ".Lemit_a_none:",
      "\tret",
      ".Lemit_a_int:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tldr x0, [x19]",
      "\tbl print_int",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      ".Lemit_a_float:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tldr x0, [x19]",
      "\tbl print_float",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      ".Lemit_a_char:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tldr x0, [x19]",
      "\tbl print_char",
      "\tbl print_newline",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      ".Lemit_a_str:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tldr x21, [x19]",
      "\tmov x22, #0",
      ".Lemit_a_str_loop:",
      "\tldr x9, [x21]",
      "\tcmp x22, x9",
      "\tb.hs .Lemit_a_str_done",
      "\tlsl x9, x22, #4",
      "\tadd x9, x21, x9",
      "\tldr x0, [x9, #16]",
      "\tbl print_char",
      "\tadd x22, x22, #1",
      "\tb .Lemit_a_str_loop",
      ".Lemit_a_str_done:",
      "\tbl print_newline",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      ".Lemit_a_str_view:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tldr x21, [x19]",
      "\tldr x22, [x21, #16]",
      "\tldr x23, [x21]",
      "\tadd x23, x23, x22",
      "\tldr x21, [x21, #8]",
      ".Lemit_a_view_loop:",
      "\tcmp x22, x23",
      "\tb.hs .Lemit_a_view_done",
      "\tlsl x9, x22, #4",
      "\tadd x9, x21, x9",
      "\tldr x0, [x9, #16]",
      "\tbl print_char",
      "\tadd x22, x22, #1",
      "\tb .Lemit_a_view_loop",
      ".Lemit_a_view_done:",
      "\tbl print_newline",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      "// print_newline: one LF to stdout.",
      "print_newline:",
      "\tsub sp, sp, #16",
      "\tmov w9, #10",
      "\tstrb w9, [sp]",
      "\tmov x0, #1",
      "\tmov x1, sp",
      "\tmov x2, #1",
      "\tmov x8, #64",
      "\tsvc #0",
      "\tadd sp, sp, #16",
      "\tret",
      "// print_char: x0 = code point, UTF-8 to stdout.",
      "print_char:",
      "\tsub sp, sp, #16",
      "\tcmp x0, #128",
      "\tb.lt .Lpchar_a_1",
      "\tcmp x0, #2048",
      "\tb.lt .Lpchar_a_2",
      "\tcmp x0, #65536",
      "\tb.lt .Lpchar_a_3",
      "\tlsr x9, x0, #18",
      "\tadd x9, x9, #240",
      "\tstrb w9, [sp]",
      "\tlsr x9, x0, #12",
      "\tand x9, x9, #63",
      "\tadd x9, x9, #128",
      "\tstrb w9, [sp, #1]",
      "\tlsr x9, x0, #6",
      "\tand x9, x9, #63",
      "\tadd x9, x9, #128",
      "\tstrb w9, [sp, #2]",
      "\tand x9, x0, #63",
      "\tadd x9, x9, #128",
      "\tstrb w9, [sp, #3]",
      "\tmov x2, #4",
      "\tb .Lpchar_a_write",
      ".Lpchar_a_3:",
      "\tlsr x9, x0, #12",
      "\tadd x9, x9, #224",
      "\tstrb w9, [sp]",
      "\tlsr x9, x0, #6",
      "\tand x9, x9, #63",
      "\tadd x9, x9, #128",
      "\tstrb w9, [sp, #1]",
      "\tand x9, x0, #63",
      "\tadd x9, x9, #128",
      "\tstrb w9, [sp, #2]",
      "\tmov x2, #3",
      "\tb .Lpchar_a_write",
      ".Lpchar_a_2:",
      "\tlsr x9, x0, #6",
      "\tadd x9, x9, #192",
      "\tstrb w9, [sp]",
      "\tand x9, x0, #63",
      "\tadd x9, x9, #128",
      "\tstrb w9, [sp, #1]",
      "\tmov x2, #2",
      "\tb .Lpchar_a_write",
      ".Lpchar_a_1:",
      "\tstrb w0, [sp]",
      "\tmov x2, #1",
      ".Lpchar_a_write:",
      "\tmov x0, #1",
      "\tmov x1, sp",
      "\tmov x8, #64",
      "\tsvc #0",
      "\tadd sp, sp, #16",
      "\tret",
      "// print_float: x0 = f64 bits. Fixed 6 decimals,",
      "// rounded; |v| >= 9e12 writes nothing (named",
      "// bound of this device, same as x64).",
      "print_float:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tfmov d0, x0",
      "\tlsr x21, x0, #63",
      "\tfabs d0, d0",
      "\tmov x23, #0",
    );
    loadImm("x9", 4800941603149578240n);
    lines.push(
      "\tfmov d1, x9",
      "\tfcmp d0, d1",
      "\tb.vs .Lpfloat_a_nan",
      "\tb.hs .Lpfloat_a_done",
      "\tb .Lpfloat_a_go",
      ".Lpfloat_a_nan:",
      "\tmov x23, #1",
      ".Lpfloat_a_go:",
    );
    loadImm("x9", 4696837146684686336n);
    lines.push("\tfmov d1, x9", "\tfmul d0, d0, d1");
    loadImm("x9", 4602678819172646912n);
    lines.push(
      "\tfmov d1, x9",
      "\tfadd d0, d0, d1",
      "\tfcvtzs x22, d0",
      "\tcbz x23, .Lpfloat_a_sign",
      "\tmov x22, #1",
      "\tlsl x22, x22, #63",
      ".Lpfloat_a_sign:",
      "\tcbz x21, .Lpfloat_a_int",
      "\tsub sp, sp, #16",
      "\tmov w9, #45",
      "\tstrb w9, [sp]",
      "\tmov x0, #1",
      "\tmov x1, sp",
      "\tmov x2, #1",
      "\tmov x8, #64",
      "\tsvc #0",
      "\tadd sp, sp, #16",
      ".Lpfloat_a_int:",
      "\tmovz x9, #16960",
      "\tmovk x9, #15, lsl #16",
      "\tudiv x0, x22, x9",
      "\tmsub x22, x0, x9, x22",
      "\tbl print_uint",
      "\tsub sp, sp, #16",
      "\tmov w9, #46",
      "\tstrb w9, [sp]",
      "\tmov x0, #1",
      "\tmov x1, sp",
      "\tmov x2, #1",
      "\tmov x8, #64",
      "\tsvc #0",
      "\tadd sp, sp, #16",
      "\tmovz x21, #34464",
      "\tmovk x21, #1, lsl #16",
      ".Lpfloat_a_frac:",
      "\tcbz x21, .Lpfloat_a_nl",
      "\tudiv x9, x22, x21",
      "\tmsub x22, x9, x21, x22",
      "\tadd x9, x9, #48",
      "\tsub sp, sp, #16",
      "\tstrb w9, [sp]",
      "\tmov x0, #1",
      "\tmov x1, sp",
      "\tmov x2, #1",
      "\tmov x8, #64",
      "\tsvc #0",
      "\tadd sp, sp, #16",
      "\tmov x9, #10",
      "\tudiv x21, x21, x9",
      "\tb .Lpfloat_a_frac",
      ".Lpfloat_a_nl:",
      "\tbl print_newline",
      ".Lpfloat_a_done:",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      "// print_uint: x0 unsigned decimal, no newline.",
      "print_uint:",
      "\tsub sp, sp, #48",
      "\tadd x9, sp, #40",
      "\tmov x10, #10",
      ".Lpuint_a_loop:",
      "\tudiv x11, x0, x10",
      "\tmsub x12, x11, x10, x0",
      "\tadd x12, x12, #48",
      "\tsub x9, x9, #1",
      "\tstrb w12, [x9]",
      "\tmov x0, x11",
      "\tcbnz x0, .Lpuint_a_loop",
      "\tadd x2, sp, #40",
      "\tsub x2, x2, x9",
      "\tmov x1, x9",
      "\tmov x0, #1",
      "\tmov x8, #64",
      "\tsvc #0",
      "\tadd sp, sp, #48",
      "\tret",
      "// print_int: x0 signed decimal + newline.",
      "print_int:",
      "\tsub sp, sp, #48",
      "\tadd x9, sp, #39",
      "\tmov w11, #10",
      "\tstrb w11, [x9]",
      "\tmov x13, #0",
      "\tcmp x0, #0",
      "\tb.ge .Lprint_a_digits",
      "\tneg x0, x0",
      "\tmov x13, #1",
      ".Lprint_a_digits:",
      "\tmov x10, #10",
      ".Lprint_a_loop:",
      "\tudiv x11, x0, x10",
      "\tmsub x14, x11, x10, x0",
      "\tadd x14, x14, #48",
      "\tsub x9, x9, #1",
      "\tstrb w14, [x9]",
      "\tmov x0, x11",
      "\tcbnz x0, .Lprint_a_loop",
      "\tcbz x13, .Lprint_a_write",
      "\tsub x9, x9, #1",
      "\tmov w14, #45",
      "\tstrb w14, [x9]",
      ".Lprint_a_write:",
      "\tadd x2, sp, #40",
      "\tsub x2, x2, x9",
      "\tmov x1, x9",
      "\tmov x0, #1",
      "\tmov x8, #64",
      "\tsvc #0",
      "\tadd sp, sp, #48",
      "\tret",
    );
  }
  if (usedForce || usedGet || usedSeq) {
    // Stdin region (ask wiring): standard input stands
    // bound at place 0x10000000, FileStream region
    // protocol -- word 0 length, words 1.. code points.
    // Loaded lazily on the first place read, all of
    // stdin at once (one bulk read loop). Caps: 196608
    // bytes / 65536 code points; past either the process
    // exits 98, a named refusal, never a truncated
    // region. Invalid UTF-8 answers U+FFFD per bad byte.
    // Same reading as x64.
    lines.push(
      "// stdin_word: x0 = place -> x0 payload, x1 tag.",
      "stdin_word:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tmovz x9, #4096, lsl #16",
      "\tsub x21, x0, x9",
      "\tcmp x0, x9",
      "\tb.lo .Lstdin_a_word_void",
      "\tand x10, x21, #7",
      "\tcbnz x10, .Lstdin_a_word_void",
      "\tlsr x21, x21, #3",
      "\tbl stdin_ensure",
      "\tcmp x0, #1",
      "\tb.ne .Lstdin_a_word_void",
      "\tadrp x9, stdin_len",
      "\tadd x9, x9, :lo12:stdin_len",
      "\tldr x9, [x9]",
      "\tcmp x21, x9",
      "\tb.hi .Lstdin_a_word_void",
      "\tadrp x9, stdin_words",
      "\tadd x9, x9, :lo12:stdin_words",
      "\tlsl x10, x21, #3",
      "\tldr x0, [x9, x10]",
      "\tmov x1, #1",
      "\tb .Lstdin_a_word_ret",
      ".Lstdin_a_word_void:",
      "\tmov x0, #0",
      "\tmov x1, #0",
      ".Lstdin_a_word_ret:",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      "\tret",
      "// stdin_ensure: -> x0 state (1 stands, 2 failed).",
      "stdin_ensure:",
      "\tadrp x9, stdin_state",
      "\tadd x9, x9, :lo12:stdin_state",
      "\tldr x0, [x9]",
      "\tcbnz x0, .Lstdin_a_ensure_done",
      "\tstp x29, x30, [sp, #-16]!",
      "\tstp x21, x22, [sp, #-16]!",
      "\tstp x23, x24, [sp, #-16]!",
      "\tstp x25, x26, [sp, #-16]!",
      "\tmov x21, #0",
      ".Lstdin_a_read:",
      "\tmovz x9, #3, lsl #16",
      "\tcmp x21, x9",
      "\tb.hs .Lstdin_a_full",
      "\tmov x0, #0",
      "\tadrp x1, stdin_bytes",
      "\tadd x1, x1, :lo12:stdin_bytes",
      "\tadd x1, x1, x21",
      "\tmovz x2, #3, lsl #16",
      "\tsub x2, x2, x21",
      "\tmov x8, #63",
      "\tsvc #0",
      "\tcbz x0, .Lstdin_a_decode",
      "\tcmp x0, #0",
      "\tb.lt .Lstdin_a_read_err",
      "\tadd x21, x21, x0",
      "\tb .Lstdin_a_read",
      ".Lstdin_a_read_err:",
      "\tcmn x0, #4",
      "\tb.eq .Lstdin_a_read",
      "\tb .Lstdin_a_failed",
      ".Lstdin_a_full:",
      "\tsub sp, sp, #16",
      "\tmov x0, #0",
      "\tmov x1, sp",
      "\tmov x2, #1",
      "\tmov x8, #63",
      "\tsvc #0",
      "\tadd sp, sp, #16",
      "\tcbz x0, .Lstdin_a_decode",
      "\tcmp x0, #0",
      "\tb.lt .Lstdin_a_full_err",
      "\tb .Lstdin_a_overflow",
      ".Lstdin_a_full_err:",
      "\tcmn x0, #4",
      "\tb.eq .Lstdin_a_full",
      "\tb .Lstdin_a_failed",
      ".Lstdin_a_decode:",
      "\tmov x22, #0",
      "\tmov x23, #0",
      "\tmov x24, #0",
      "\tmov x25, #0",
      "\tmov x26, #0",
      ".Lstdin_a_loop:",
      "\tcmp x23, x21",
      "\tb.hs .Lstdin_a_end",
      "\tadrp x9, stdin_bytes",
      "\tadd x9, x9, :lo12:stdin_bytes",
      "\tldrb w9, [x9, x23]",
      "\tadd x23, x23, #1",
      "\tcbnz x24, .Lstdin_a_cont",
      "\tcmp x9, #128",
      "\tb.lo .Lstdin_a_emit_byte",
      "\tcmp x9, #194",
      "\tb.lo .Lstdin_a_emit_fffd",
      "\tcmp x9, #224",
      "\tb.lo .Lstdin_a_lead2",
      "\tcmp x9, #240",
      "\tb.lo .Lstdin_a_lead3",
      "\tcmp x9, #245",
      "\tb.lo .Lstdin_a_lead4",
      "\tb .Lstdin_a_emit_fffd",
      ".Lstdin_a_lead2:",
      "\tand x25, x9, #31",
      "\tmov x24, #1",
      "\tmov x26, #128",
      "\tb .Lstdin_a_loop",
      ".Lstdin_a_lead3:",
      "\tand x25, x9, #15",
      "\tmov x24, #2",
      "\tmov x26, #2048",
      "\tb .Lstdin_a_loop",
      ".Lstdin_a_lead4:",
      "\tand x25, x9, #7",
      "\tmov x24, #3",
      "\tmovz x26, #1, lsl #16",
      "\tb .Lstdin_a_loop",
      ".Lstdin_a_cont:",
      "\tand x10, x9, #192",
      "\tcmp x10, #128",
      "\tb.ne .Lstdin_a_bad_cont",
      "\tlsl x25, x25, #6",
      "\tand x10, x9, #63",
      "\torr x25, x25, x10",
      "\tsub x24, x24, #1",
      "\tcbnz x24, .Lstdin_a_loop",
      "\tcmp x25, x26",
      "\tb.lo .Lstdin_a_emit_fffd",
      "\tmov x10, #55296",
      "\tcmp x25, x10",
      "\tb.lo .Lstdin_a_emit_cp",
      "\tmov x10, #57344",
      "\tcmp x25, x10",
      "\tb.lo .Lstdin_a_emit_fffd",
      "\tmovz x10, #17, lsl #16",
      "\tcmp x25, x10",
      "\tb.hs .Lstdin_a_emit_fffd",
      ".Lstdin_a_emit_cp:",
      "\tmov x0, x25",
      "\tb .Lstdin_a_emit",
      ".Lstdin_a_bad_cont:",
      "\tmov x24, #0",
      "\tsub x23, x23, #1",
      "\tb .Lstdin_a_emit_fffd",
      ".Lstdin_a_emit_byte:",
      "\tmov x0, x9",
      "\tb .Lstdin_a_emit",
      ".Lstdin_a_emit_fffd:",
      "\tmovz x0, #65533",
      ".Lstdin_a_emit:",
      "\tmovz x9, #1, lsl #16",
      "\tcmp x22, x9",
      "\tb.hs .Lstdin_a_overflow",
      "\tadrp x9, stdin_words",
      "\tadd x9, x9, :lo12:stdin_words",
      "\tlsl x10, x22, #3",
      "\tadd x10, x10, #8",
      "\tstr x0, [x9, x10]",
      "\tadd x22, x22, #1",
      "\tb .Lstdin_a_loop",
      ".Lstdin_a_end:",
      "\tcbz x24, .Lstdin_a_done",
      "\tmov x24, #0",
      "\tmovz x0, #65533",
      "\tmovz x9, #1, lsl #16",
      "\tcmp x22, x9",
      "\tb.hs .Lstdin_a_overflow",
      "\tadrp x9, stdin_words",
      "\tadd x9, x9, :lo12:stdin_words",
      "\tlsl x10, x22, #3",
      "\tadd x10, x10, #8",
      "\tstr x0, [x9, x10]",
      "\tadd x22, x22, #1",
      ".Lstdin_a_done:",
      "\tadrp x9, stdin_len",
      "\tadd x9, x9, :lo12:stdin_len",
      "\tstr x22, [x9]",
      "\tadrp x9, stdin_words",
      "\tadd x9, x9, :lo12:stdin_words",
      "\tstr x22, [x9]",
      "\tadrp x9, stdin_state",
      "\tadd x9, x9, :lo12:stdin_state",
      "\tmov x10, #1",
      "\tstr x10, [x9]",
      "\tmov x0, #1",
      "\tb .Lstdin_a_ensure_ret",
      ".Lstdin_a_failed:",
      "\tadrp x9, stdin_state",
      "\tadd x9, x9, :lo12:stdin_state",
      "\tmov x10, #2",
      "\tstr x10, [x9]",
      "\tmov x0, #2",
      ".Lstdin_a_ensure_ret:",
      "\tldp x25, x26, [sp], #16",
      "\tldp x23, x24, [sp], #16",
      "\tldp x21, x22, [sp], #16",
      "\tldp x29, x30, [sp], #16",
      ".Lstdin_a_ensure_done:",
      "\tret",
      ".Lstdin_a_overflow:",
      "\tmov x0, #98",
      "\tmov x8, #93",
      "\tsvc #0",
    );
  }
  if (usedForce) {
    lines.push(
      "// force_cell: @ lowers a function address back",
      "// to the function, and reads one word at a place",
      "// (ask). Anything else is !_. Top cell in place.",
      "force_cell:",
      "\tldr x10, [x19, #8]",
      "\tcmp x10, #9",
      "\tb.eq .Lforce_a_lower",
      "\tcmp x10, #10",
      "\tb.eq .Lforce_a_place",
      "\tstp xzr, xzr, [x19]",
      "\tret",
      ".Lforce_a_lower:",
      "\tmov x10, #8",
      "\tstr x10, [x19, #8]",
      "\tret",
      ".Lforce_a_place:",
      "\tstp x29, x30, [sp, #-16]!",
      "\tldr x0, [x19]",
      "\tbl stdin_word",
      "\tstp x0, x1, [x19]",
      "\tldp x29, x30, [sp], #16",
      "\tret",
    );
  }
  lines.push(
    "depth_overflow:",
    "\tmov x0, #99", "\tmov x8, #93", "\tsvc #0",
    "\t.bss",
    "\t.align 4",
    ...(usedAlloc ? [
      "arena:",
      "\t.skip 1073741824",
      "arena_end:",
      "\t.align 4",
    ] : []),
    "vstack:",
    "\t.skip 1048576",
    "vstack_guard:",
    "\t.skip 32505856",
    "vstack_top:",
    ...((usedForce || usedGet || usedSeq) ? [
      "\t.align 4",
      "stdin_state:",
      "\t.skip 8",
      "stdin_len:",
      "\t.skip 8",
      "stdin_words:",
      "\t.skip 524296",
      "stdin_bytes:",
      "\t.skip 262160",
    ] : []),
  );
  const c = counts([main, ...defs.values(),
    ...[...guardClones.values()].map((g) => g.present)]);
  return {
    text: lines.join("\n") + "\n", open, ...c,
    selfTailJmp, typedFoldop, maybeIntArith,
    typedDivmodNegXorval, distributiveFactor,
    overflowWidthSeat, gpgpuKernelSeat, timerSeat, inferredEntry,
    entryGuardClone, lengthSeat, pinLengthSeat, nameSeatClaim,
    seatClaimTransport, productClaim, consClaim, escapeClaim,
    presentNarrowing, cellKindNarrowing,
    cellJoinGuard, spreadApplyClaim, captureClaim,
    typedRegisterNotag, floatSeat, loopVesselReturn,
    namedComposeDirect, structKeyParam, listStringEntry,
  };
}

// ----------------------------------------------------------------
// RISC-V direct emission, first bundle (2026-12-28,
// snir-riscv64-first-bundle). Shinichi: RISC-V on the
// selfhost axis, landing at minimum steps. The same
// first bundle AArch64 landed 2026-12-26, word for
// word: the inline stack words, the typed Int
// arithmetic/comparison words (MaybeInt survival and
// known-!_ seats inline, the x64/AArch64 reading), and
// control -- 27 of the 58 SNIR words. The 31
// Cell-helper words refuse by name, each naming the
// mutual relation (helper, discriminator, bundle)
// that closes it, in the dependency order the bundles
// landed on AArch64: arena, seq, range, arith, fn,
// io. DIV/MOD/NEG/XORVAL are typed-only here (their
// Cell fallback is the arith bundle); ADD..DEQ
// Cell seats refuse, and the Float FP sites refuse
// Float seat (float-seat-riscv-no-fd: no F/D; the
// integer-shaped Float sites lower). A refusal is
// an open-ledger line plus exit 97 if reached, never
// a silent wrong answer and never x64 bytes.
//
// Seat effects are the SNIR_WORDS rows, shared with
// every target; only the lowering is new. Cell =
// payload+tag, 16 bytes, s0 = vsp, s1 = call depth
// (past 100000 exits 99), t6 reserved as the far-jump
// scratch (elf-riscv64.ts `j`), ra saved per
// definition. ISA seat: RV64I + M, no C (fixed
// 4-byte words -- the width seat's fixed length), no
// F/D. Linux user ABI: HALT/refusal/depth exit via
// ecall 93, code in a0, as x64/AArch64. The
// bare-metal tree route (src/riscv.ts) and real
// hardware stay named opens beside this bundle; the
// entry-guard-clone present/clone split is
// entry-guard-clone-riscv64 named-open (the clone's
// Cell arithmetic rides the arith bundle), so a
// guarded definition emits its Cell-entry stream and
// its Cell seats refuse by name.
export function emitRiscv64(
  prog: ForthProgram,
  pins: Map<string, Pin>,
): EmitResult {
  const { main, defs, open, typedFoldop, maybeIntArith,
    typedDivmodNegXorval, distributiveFactor,
    overflowWidthSeat, gpgpuKernelSeat, timerSeat,
    inferredEntry, entryGuardClone, guardClones,
    lengthSeat, pinLengthSeat,
    nameSeatClaim, structKeyParam, listStringEntry,
    seatClaimTransport,
    productClaim,
    consClaim, escapeClaim, presentNarrowing,
    cellKindNarrowing, cellJoinGuard,
    spreadApplyClaim, captureClaim } =
    annotateProgram(prog, pins, true);
  let uid = 0;
  const lines: string[] = [
    "// SNIR -> RISC-V 64 direct (no LLVM), first bundle.",
    "// Cell = payload+tag, s0 = vsp, s1 = call depth",
    "// (past 100000 exits 99). RV64IM, no C/F/D.",
    "\t.option norvc",
    "\t.text",
    "\t.globl _start",
    "_start:",
    "\tla s0, vstack_top",
    "\tli s1, 0",
  ];
  const vstackCheck = (u: number): string[] => [
    "\tla t0, vstack_guard",
    `\tbgeu s0, t0, .Lvok${u}`,
    "\tj depth_overflow",
    `.Lvok${u}:`,
  ];
  const refuse = (op: string, why: string): void => {
    open.push(`riscv64: ${op} ${why} named-open`);
    lines.push(`\t// ${op} ${why}: named refusal at runtime`,
      "\tli a0, 97", "\tli a7, 93", "\tecall");
  };
  const selfTailJmp: string[] = [];
  const typedRegisterNotag: string[] = [];
  const floatSeat: string[] = [];
  const loopVesselReturn: string[] = [];
  const namedComposeDirect: string[] = [];
  const emitStream = (
    stream: Annotated[], prefix: string, isDef: boolean,
    selfName?: string,
  ): void => {
    const streamName = selfName ?? "main";
    stream.forEach(({ word, mode, kind, maybe, voidSeats, operandSeats, directStages, fieldSlot }, i) => {
      const [op, arg] = word;
      lines.push(`${prefix}_${i}:`);
      const u = uid++;
      const pushLit = (value: bigint, tag: number): void => {
        lines.push("\taddi s0, s0, -16",
          `\tli t0, ${value}`, `\tli t1, ${tag}`,
          "\tsd t0, 0(s0)", "\tsd t1, 8(s0)");
      };
      if (op === "LIT") pushLit(BigInt(arg as number), 1);
      else if (op === "PLACE") pushLit(BigInt(arg as number), 10);
      else if (op === "CLIT") pushLit(BigInt(arg as number), 5);
      else if (op === "FLIT") {
        const buf = new DataView(new ArrayBuffer(8));
        buf.setFloat64(0, arg as number, true);
        pushLit(buf.getBigInt64(0, true), 3);
      } else if (op === "VOID") pushLit(0n, 0);
      else if (op === "DUP") {
        lines.push("\tld t0, 0(s0)", "\tld t1, 8(s0)",
          "\taddi s0, s0, -16",
          "\tsd t0, 0(s0)", "\tsd t1, 8(s0)");
      } else if (op === "SWAP") {
        lines.push("\tld t0, 0(s0)", "\tld t1, 8(s0)",
          "\tld t2, 16(s0)", "\tld t3, 24(s0)",
          "\tsd t2, 0(s0)", "\tsd t3, 8(s0)",
          "\tsd t0, 16(s0)", "\tsd t1, 24(s0)");
      } else if (op === "DROP") {
        lines.push("\taddi s0, s0, 16");
      } else if (op === "PICK") {
        const off = (arg as number) * 16;
        if (off <= 2040) {
          lines.push(`\tld t0, ${off}(s0)`,
            `\tld t1, ${off + 8}(s0)`);
        } else {
          lines.push(`\tli t2, ${off}`, "\tadd t2, s0, t2",
            "\tld t0, 0(t2)", "\tld t1, 8(t2)");
        }
        lines.push("\taddi s0, s0, -16",
          "\tsd t0, 0(s0)", "\tsd t1, 8(s0)");
      } else if (op === "SLIDE") {
        const bytes = (arg as number) * 16;
        lines.push("\tld t0, 0(s0)", "\tld t1, 8(s0)");
        if (bytes <= 2047) lines.push(`\taddi s0, s0, ${bytes}`);
        else lines.push(`\tli t2, ${bytes}`, "\tadd s0, s0, t2");
        lines.push("\tsd t0, 0(s0)", "\tsd t1, 8(s0)");
      } else if (op === "PRESENT") {
        lines.push("\tld t1, 8(s0)", "\tsnez t0, t1",
          "\tli t1, 1", "\tsd t0, 0(s0)", "\tsd t1, 8(s0)");
      } else if ((op === "GETFIELD" || op === "PGET") &&
                 fieldSlot) {
        // struct-key-param: the absent seat writes !_
        // with no read; an ordered claim reads its
        // pair slot directly, no field-id search, so
        // the site lowers inline where the unclaimed
        // projection still refuses in the seq bundle
        // below. A Maybe structure keeps its tag check.
        if ("absent" in fieldSlot) {
          lines.push("\tsd zero, 0(s0)",
            "\tsd zero, 8(s0)");
        } else {
          const off = 16 + fieldSlot.index * 16;
          if (fieldSlot.maybeStruct) {
            lines.push("\tld t1, 8(s0)", "\tli t2, 6",
              `\tbne t1, t2, .Lfieldvoid${u}`);
          }
          lines.push("\tld t0, 0(s0)");
          if (off <= 2040) {
            lines.push(`\tld t0, ${off}(t0)`);
          } else {
            lines.push(`\tli t2, ${off}`,
              "\tadd t0, t0, t2", "\tld t0, 0(t0)");
          }
          lines.push("\tld t1, 32(t0)", "\tld t2, 40(t0)",
            "\tsd t1, 0(s0)", "\tsd t2, 8(s0)");
          if (fieldSlot.maybeStruct) {
            lines.push(`\tj .Ldone${u}`,
              `.Lfieldvoid${u}:`,
              "\tsd zero, 0(s0)", "\tsd zero, 8(s0)",
              `.Ldone${u}:`);
          }
        }
      } else if (op === "DIV" || op === "MOD" ||
                 op === "NEG" || op === "XORVAL") {
        if (op === "XORVAL" && mode === "typed" &&
            kind === "float") {
          floatSeat.push(`${streamName}: ${op}`);
        }
        if (mode !== "typed") {
          // Cell fallback is the arith bundle, named-open
          // on RISC-V (typed-only in the first bundle).
          const r = SNIR_CELL_RELATION[op];
          refuse(op, `Cell seat (relation ${r?.helper} ` +
            `${r?.arg}, ${r?.bundle} bundle)`);
        } else if (voidSeats && op !== "XORVAL") {
          // Known !_ side, the x64/AArch64 reading.
          if (kind === "float") {
            floatSeat.push(`${streamName}: ${op}`);
          }
          if (op === "NEG") {
            lines.push("\tsd zero, 0(s0)", "\tsd zero, 8(s0)");
          } else if (voidSeats === "ab") {
            lines.push("\taddi s0, s0, 16",
              "\tsd zero, 0(s0)", "\tsd zero, 8(s0)");
          } else if (voidSeats === "a") {
            lines.push("\tld t0, 0(s0)", "\tld t1, 8(s0)",
              "\taddi s0, s0, 16",
              "\tsd t0, 0(s0)", "\tsd t1, 8(s0)");
          } else {
            lines.push("\taddi s0, s0, 16");
          }
        } else if ((op === "DIV" || op === "MOD") &&
                   kind === "float") {
          // float-seat-riscv-no-fd: RV64IM has no FP
          // registers; the Float DIV/MOD seat refuses
          // by name, never an integer reading of the
          // f64 bits.
          refuse(op, "Float seat");
        } else if (op === "DIV" || op === "MOD") {
          // Typed DIV/MOD, the AArch64 reading: survival
          // select, divisor-zero and INT_MIN/-1 checks
          // standing (DIV !_ / MOD 0) -- RV64M div/rem
          // are defined at those points (-1 / dividend /
          // INT_MIN / 0) but the seat semantics are not
          // the hardware's, so the checks stand.
          typedRegisterNotag.push(`${streamName}: ${op}`);
          lines.push("\tld t0, 16(s0)", "\tld t1, 0(s0)");
          if (maybe === "a" || maybe === "ab") {
            lines.push("\tld t2, 24(s0)",
              `\tbeq t2, zero, .LmaybeA${u}`);
          }
          if (maybe === "b" || maybe === "ab") {
            lines.push("\tld t2, 8(s0)",
              `\tbeq t2, zero, .LmaybeB${u}`);
          }
          lines.push(`\tbeq t1, zero, .Ldivvoid${u}`,
            "\tli t2, -1", `\tbne t1, t2, .Ldodiv${u}`,
            "\tli t2, 1", "\tslli t2, t2, 63",
            `\tbne t0, t2, .Ldodiv${u}`);
          if (op === "MOD") {
            lines.push("\tli t0, 0", `\tj .Ldivpresent${u}`);
          } else {
            lines.push(`\tj .Ldivvoid${u}`);
          }
          lines.push(`.Ldodiv${u}:`,
            op === "MOD" ? "\trem t0, t0, t1" : "\tdiv t0, t0, t1",
            `.Ldivpresent${u}:`,
            // typed-register-notag, the x64 reading:
            // tag 1 stands in the left slot here and
            // beside a !_ right side below.
            "\taddi s0, s0, 16",
            "\tsd t0, 0(s0)",
            `\tj .Ldone${u}`,
            `.Ldivvoid${u}:`,
            "\taddi s0, s0, 16",
            "\tsd zero, 0(s0)", "\tsd zero, 8(s0)");
          if (maybe) lines.push(`\tj .Ldone${u}`);
          if (maybe === "a" || maybe === "ab") {
            lines.push(`.LmaybeA${u}:`,
              "\tld t2, 8(s0)", "\taddi s0, s0, 16",
              "\tsd t1, 0(s0)", "\tsd t2, 8(s0)");
            if (maybe === "ab") lines.push(`\tj .Ldone${u}`);
          }
          if (maybe === "b" || maybe === "ab") {
            lines.push(`.LmaybeB${u}:`,
              "\taddi s0, s0, 16",
              "\tsd t0, 0(s0)");
          }
          lines.push(`.Ldone${u}:`);
        } else if (op === "NEG" && kind === "float") {
          // float-seat: sign flip in integer registers
          // (no F/D needed); tag 3 stands (notag).
          floatSeat.push(`${streamName}: ${op}`);
          typedRegisterNotag.push(`${streamName}: ${op}`);
          lines.push("\tld t0, 0(s0)");
          if (maybe) {
            lines.push("\tld t1, 8(s0)",
              `\tbeq t1, zero, .Lnegvoid${u}`);
          }
          lines.push("\tli t1, 1", "\tslli t1, t1, 63",
            "\txor t0, t0, t1", "\tsd t0, 0(s0)");
          if (maybe) {
            lines.push(`\tj .Ldone${u}`,
              `.Lnegvoid${u}:`,
              "\tsd zero, 0(s0)", "\tsd zero, 8(s0)",
              `.Ldone${u}:`);
          }
        } else if (op === "NEG") {
          // typed-register-notag, the x64 reading.
          typedRegisterNotag.push(`${streamName}: ${op}`);
          lines.push("\tld t0, 0(s0)");
          if (maybe) {
            lines.push("\tld t1, 8(s0)",
              `\tbeq t1, zero, .Lnegvoid${u}`,
              "\tneg t0, t0",
              "\tsd t0, 0(s0)",
              `\tj .Ldone${u}`,
              `.Lnegvoid${u}:`,
              "\tsd zero, 0(s0)", "\tsd zero, 8(s0)",
              `.Ldone${u}:`);
          } else {
            lines.push("\tneg t0, t0",
              "\tsd t0, 0(s0)");
          }
        } else if (voidSeats === "ab" ||
                   !maybe && !voidSeats) {
          lines.push("\taddi s0, s0, 16",
            "\tsd zero, 0(s0)", "\tsd zero, 8(s0)");
        } else if (voidSeats === "a") {
          lines.push("\tld t0, 0(s0)", "\tld t1, 8(s0)",
            "\taddi s0, s0, 16",
            "\tsd t0, 0(s0)", "\tsd t1, 8(s0)");
        } else if (voidSeats === "b") {
          lines.push("\tld t0, 16(s0)", "\tld t1, 24(s0)",
            "\taddi s0, s0, 16",
            "\tsd t0, 0(s0)", "\tsd t1, 8(s0)");
        } else {
          // MaybeInt XORVAL: exactly one present side
          // stands, both present or both !_ is !_.
          lines.push("\tld t0, 0(s0)", "\tld t1, 8(s0)",
            "\tld t2, 16(s0)", "\tld t3, 24(s0)",
            "\taddi s0, s0, 16",
            `\tbeq t3, zero, .Lxorr${u}`,
            `\tbeq t1, zero, .Lxorl${u}`,
            "\tsd zero, 0(s0)", "\tsd zero, 8(s0)",
            `\tj .Ldone${u}`,
            `.Lxorr${u}:`,
            `\tbeq t1, zero, .Lxorvoid${u}`,
            "\tsd t0, 0(s0)", "\tsd t1, 8(s0)",
            `\tj .Ldone${u}`,
            `.Lxorl${u}:`,
            "\tsd t2, 0(s0)", "\tsd t3, 8(s0)",
            `\tj .Ldone${u}`,
            `.Lxorvoid${u}:`,
            "\tsd zero, 0(s0)", "\tsd zero, 8(s0)",
            `.Ldone${u}:`);
        }
      } else if (["ADD", "SUB", "MUL", "LT", "LE", "EQ", "DEQ"]
        .includes(op)) {
        const compare = ["LT", "LE", "EQ", "DEQ"].includes(op);
        const compute = (): void => {
          // t0 = left, t1 = right -> t0, wrapping i64
          // (the fixed-64 seat; wide-exact intermediates
          // ride the low bits, as x64/AArch64).
          if (op === "ADD") lines.push("\tadd t0, t0, t1");
          else if (op === "SUB") lines.push("\tsub t0, t0, t1");
          else if (op === "MUL") lines.push("\tmul t0, t0, t1");
          else if (op === "LT") lines.push("\tslt t0, t0, t1");
          else if (op === "LE") {
            lines.push("\tslt t0, t1, t0", "\txori t0, t0, 1");
          } else {
            lines.push("\tsub t0, t0, t1", "\tseqz t0, t0");
          }
        };
        if (mode === "typed" && voidSeats) {
          if (kind === "float") {
            floatSeat.push(`${streamName}: ${op}`);
          }
          if (compare || voidSeats === "ab") {
            lines.push("\taddi s0, s0, 16",
              "\tsd zero, 0(s0)", "\tsd zero, 8(s0)");
          } else if (voidSeats === "a") {
            lines.push("\tld t0, 0(s0)", "\tld t1, 8(s0)",
              "\taddi s0, s0, 16",
              "\tsd t0, 0(s0)", "\tsd t1, 8(s0)");
          } else {
            lines.push("\taddi s0, s0, 16");
          }
        } else if (mode === "typed" && kind === "int" && maybe) {
          lines.push("\tld t0, 16(s0)", "\tld t1, 0(s0)");
          if (maybe !== "b") {
            lines.push("\tld t2, 24(s0)",
              `\tbeq t2, zero, .LmaybeA${u}`);
          }
          if (maybe !== "a") {
            lines.push("\tld t2, 8(s0)",
              `\tbeq t2, zero, .LmaybeB${u}`);
          }
          compute();
          // typed-register-notag, the x64 reading.
          typedRegisterNotag.push(`${streamName}: ${op}`);
          lines.push("\taddi s0, s0, 16",
            "\tsd t0, 0(s0)",
            `\tj .Ldone${u}`);
          if (maybe !== "b") {
            lines.push(`.LmaybeA${u}:`);
            if (compare) {
              lines.push("\taddi s0, s0, 16",
                "\tsd zero, 0(s0)", "\tsd zero, 8(s0)");
            } else {
              lines.push("\tld t2, 8(s0)",
                "\taddi s0, s0, 16",
                "\tsd t1, 0(s0)", "\tsd t2, 8(s0)");
            }
            if (maybe === "ab") lines.push(`\tj .Ldone${u}`);
          }
          if (maybe !== "a") {
            lines.push(`.LmaybeB${u}:`, "\taddi s0, s0, 16");
            if (compare) {
              lines.push("\tsd zero, 0(s0)", "\tsd zero, 8(s0)");
            } else {
              lines.push("\tsd t0, 0(s0)");
            }
          }
          lines.push(`.Ldone${u}:`);
        } else if (mode === "typed" && kind === "int") {
          lines.push("\tld t0, 16(s0)", "\tld t1, 0(s0)");
          compute();
          // typed-register-notag, the x64 reading.
          typedRegisterNotag.push(`${streamName}: ${op}`);
          lines.push("\taddi s0, s0, 16",
            "\tsd t0, 0(s0)");
        } else {
          refuse(op, mode === "typed" ? "Float seat" : "Cell seat");
        }
      } else if (op === "JMP") {
        if ((arg as number) <= i) lines.push(...vstackCheck(u));
        lines.push(`\tj ${prefix}_${arg as number}`);
      } else if (op === "JZ") {
        if ((arg as number) <= i) lines.push(...vstackCheck(u));
        if (mode === "typed" && kind === "float") {
          // float-seat: never an Int zero; drop only.
          floatSeat.push(`${streamName}: ${op}`);
          lines.push("\taddi s0, s0, 16");
        } else if (mode === "typed" && !maybe) {
          lines.push("\tld t0, 0(s0)", "\taddi s0, s0, 16",
            `\tbne t0, zero, .Ljzskip${u}`,
            `\tj ${prefix}_${arg as number}`,
            `.Ljzskip${u}:`);
        } else {
          // Cell / MaybeInt seat, as x64/AArch64: jump
          // only on an Int zero; !_ falls through.
          lines.push("\tld t0, 0(s0)", "\tld t1, 8(s0)",
            "\taddi s0, s0, 16", "\tli t2, 1",
            `\tbne t1, t2, .Ljzskip${u}`,
            `\tbne t0, zero, .Ljzskip${u}`,
            `\tj ${prefix}_${arg as number}`,
            `.Ljzskip${u}:`);
        }
      } else if (op === "APPLY" &&
          directStages !== undefined &&
          directStages.every((n) => defs.has(n))) {
        // named-compose-direct: the APPLY site itself
        // lowers here (CALL stands in the first
        // bundle) -- drop the compose closure cell
        // under the argument, call each named stage
        // label. The closure construction before the
        // site still refuses in the fn bundle, named
        // as before; a declined APPLY refuses below.
        namedComposeDirect.push(
          `${streamName}: APPLY ${directStages.join(" ")}`);
        lines.push("\tld t0, 0(s0)", "\tld t1, 8(s0)",
          "\taddi s0, s0, 16",
          "\tsd t0, 0(s0)", "\tsd t1, 8(s0)");
        for (const n of directStages) {
          lines.push(`\tcall ${defLabel(n)}`);
        }
      } else if (op === "CALL") {
        const tailArity = isDef && selfName !== undefined &&
          arg === selfName
          ? selfTailJmpArity(prog, selfName, stream, i)
          : undefined;
        if (tailArity !== undefined) {
          // snir-self-tail-jmp, the x64/AArch64 reading.
          selfTailJmp.push(selfName as string);
          lines.push(`\t// snir-self-tail-jmp ${selfName}`);
          for (let j = 0; j < tailArity; j++) {
            const src = (tailArity - 1 - j) * 16;
            const dst = (2 * tailArity - 1 - j) * 16;
            if (dst + 8 <= 2040) {
              lines.push(`\tld t0, ${src}(s0)`,
                `\tld t1, ${src + 8}(s0)`,
                `\tsd t0, ${dst}(s0)`,
                `\tsd t1, ${dst + 8}(s0)`);
            } else {
              lines.push(`\tli t2, ${src}`, "\tadd t2, s0, t2",
                "\tld t0, 0(t2)", "\tld t1, 8(t2)",
                `\tli t2, ${dst}`, "\tadd t2, s0, t2",
                "\tsd t0, 0(t2)", "\tsd t1, 8(t2)");
            }
          }
          const bytes = tailArity * 16;
          if (bytes <= 2047) lines.push(`\taddi s0, s0, ${bytes}`);
          else lines.push(`\tli t2, ${bytes}`, "\tadd s0, s0, t2");
          lines.push(...vstackCheck(u), `\tj ${prefix}_0`);
        } else {
          lines.push(`\tcall ${defLabel(arg as string)}`);
        }
      } else if (op === "RET") {
        if (isDef) {
          lines.push("\taddi s1, s1, -1",
            "\tld ra, 0(sp)", "\taddi sp, sp, 16");
        }
        lines.push("\tret");
      } else if (op === "HALT") {
        lines.push("\tli a0, 0", "\tld t1, 8(s0)",
          "\tli t2, 1", `\tbne t1, t2, .Ldone${u}`,
          "\tld a0, 0(s0)", `.Ldone${u}:`,
          "\tli a7, 93", "\tecall");
      } else {
        // The 31 Cell-helper words (and any unknown
        // word): the refusal names the mutual relation
        // that closes the seat -- the shared Cell
        // helper and the bundle whose bodies land it
        // on RISC-V, in AArch64's dependency order.
        const r = SNIR_CELL_RELATION[op];
        refuse(op, r
          ? `word (relation ${r.helper} ${r.arg}, ` +
            `${r.bundle} bundle)`
          : "word");
      }
    });
  };
  emitStream(main, "main", false);
  for (const [name, stream] of defs) {
    lines.push(`${defLabel(name)}:`,
      "\taddi sp, sp, -16", "\tsd ra, 0(sp)",
      "\taddi s1, s1, 1");
    const u = uid++;
    lines.push("\tli t0, 100000",
      `\tbge t0, s1, .Ldok${u}`,
      "\tj depth_overflow",
      `.Ldok${u}:`,
      ...vstackCheck(u));
    if (guardClones.has(name)) {
      open.push(`riscv64: entry-guard-clone ${name} ` +
        "named-open (entry-guard-clone-riscv64; the " +
        "clone Cell arithmetic rides the arith bundle)");
    }
    emitStream(stream, defLabel(name), true, name);
  }
  lines.push(
    "depth_overflow:",
    "\tli a0, 99", "\tli a7, 93", "\tecall",
    "\t.bss",
    "\t.align 4",
    "vstack:",
    "\t.skip 1048576",
    "vstack_guard:",
    "\t.skip 32505856",
    "vstack_top:",
  );
  const c = counts([main, ...defs.values()]);
  return {
    text: lines.join("\n") + "\n", open, ...c,
    selfTailJmp, typedFoldop, maybeIntArith,
    typedDivmodNegXorval, distributiveFactor,
    overflowWidthSeat, gpgpuKernelSeat, timerSeat, inferredEntry,
    entryGuardClone, lengthSeat, pinLengthSeat, nameSeatClaim,
    seatClaimTransport, productClaim, consClaim, escapeClaim,
    presentNarrowing, cellKindNarrowing,
    cellJoinGuard, spreadApplyClaim, captureClaim,
    typedRegisterNotag, floatSeat, loopVesselReturn,
    namedComposeDirect, structKeyParam, listStringEntry,
  };
}

// ----------------------------------------------------------------
// LLVM IR emission of the same word stream, for value/size/
// speed comparison. Same Cell stack semantics; pinned words
// use payload-only helpers, open words the Cell helpers.
// clang -O2 is the LLVM path being left.
export function emitLlvm(
  prog: ForthProgram,
  pins: Map<string, Pin>,
): EmitResult {
  const { main, defs, open, typedFoldop, maybeIntArith,
    typedDivmodNegXorval, gpgpuKernelSeat, timerSeat,
    inferredEntry, entryGuardClone,
    guardClones, lengthSeat, pinLengthSeat,
    nameSeatClaim, structKeyParam, listStringEntry,
    seatClaimTransport,
    productClaim,
    consClaim, escapeClaim, presentNarrowing,
    cellKindNarrowing, cellJoinGuard,
    spreadApplyClaim, captureClaim } =
    annotateProgram(prog, pins);
  const codeIds = new Map<string, number>();
  for (const name of defs.keys()) codeIds.set(name, codeIds.size);
  const KIND_CODE: Record<string, number> = {
    plain: 0, pattern: 1, seats: 2, compose: 3, pf: 4,
    fold: 5, map: 6, range: 7, identity: 8,
  };
  const floatSeat: string[] = [];
  const loopVesselReturn: string[] = [];
  const namedComposeDirect: string[] = [];
  const lines: string[] = [LLVM_RUNTIME];
  const entries = [...defs.keys()].map((name) => {
    const info = prog.fns?.get(name);
    return `[5 x i64] [i64 ptrtoint (ptr @${defLabel(name)} to i64), ` +
      `i64 ${info?.arity ?? 0}, i64 ${info?.captures ?? 0}, ` +
      `i64 ${KIND_CODE[info?.kind ?? "plain"] ?? 0}, ` +
      `i64 ${info?.seatMask ?? 0}]`;
  });
  lines.push(entries.length === 0
    ? "@fn_table = global [0 x [5 x i64]] zeroinitializer"
    : `@fn_table = global [${entries.length} x [5 x i64]] ` +
      `[${entries.join(", ")}]`);
  const emitStream = (
    stream: Annotated[], prefix: string, isMain: boolean,
    ssaTag = "", streamName = prefix,
  ): void => {
    stream.forEach(({ word, mode, kind, maybe, voidSeats, operandSeats, directStages, fieldSlot }, i) => {
      const [op, arg] = word;
      lines.push(`${prefix}_${i}:`);
      const next = `${prefix}_${i + 1}`;
      let terminator = false;
      // Exact literal spelling, as the x64 route
      // (lit-decimal-spelling-past-safe-integer).
      if (op === "LIT") lines.push(`  call void @push(i64 ${BigInt(arg as number).toString()}, i64 1)`);
      else if (op === "PLACE") lines.push(`  call void @push(i64 ${BigInt(arg as number).toString()}, i64 10)`);
      else if (op === "CLIT") lines.push(`  call void @push(i64 ${BigInt(arg as number).toString()}, i64 5)`);
      else if (op === "FLIT") {
        const buf = new DataView(new ArrayBuffer(8));
        buf.setFloat64(0, arg as number, true);
        lines.push(
          `  call void @push(i64 ${buf.getBigInt64(0, true).toString()}, i64 3)`);
      } else if (op === "VOID") lines.push("  call void @push(i64 0, i64 0)");
      else if (op === "NIL") lines.push("  call void @list_new(i64 0, i64 2)");
      else if (op === "LIST" || op === "STRMAKE") {
        lines.push(
          `  call void @list_new(i64 ${arg as number}, i64 ${op === "LIST" ? 2 : 4})`);
      } else if (op === "STRUCT") {
        lines.push(`  call void @struct_new(i64 ${arg as number})`);
      } else if (op === "DUP") lines.push("  call void @dup_cell()");
      else if (op === "SWAP") lines.push("  call void @swap_cell()");
      else if (op === "DROP") lines.push("  call void @drop_cell()");
      else if (op === "HEAD") lines.push("  call void @head_cell()");
      else if (op === "TAIL") lines.push("  call void @tail_cell()");
      else if (op === "EMPTY") lines.push("  call void @empty_cell()");
      else if (op === "BOUNDARY") lines.push("  call void @boundary_cell()");
      else if (["ADD", "SUB", "MUL", "DIV", "MOD", "LT", "LE", "EQ", "DEQ"].includes(op)) {
        if (mode === "typed" && kind === "float" &&
            operandSeats?.[0] === "Float" &&
            operandSeats?.[1] === "Float" &&
            ["ADD", "SUB", "MUL", "LT", "LE", "EQ", "DEQ"]
              .includes(op)) {
          // float-seat, the LLVM reading: only the
          // present Float/Float payload helpers lower
          // here and record; maybe / mixed / DIV / MOD
          // / known-!_ sites keep arith_cell
          // (float-seat-llvm-helper) -- the payload
          // helpers read both payloads as present
          // f64 bits and would answer silently wrong
          // beside a !_ or an Int/Char cell.
          const h = { ADD: "add_float", SUB: "sub_float",
            MUL: "mul_float", LT: "lt_float",
            LE: "le_float", EQ: "eq_float",
            DEQ: "eq_float" }[op] as string;
          floatSeat.push(`${prefix}: ${op}`);
          lines.push(`  call void @${h}()`);
        } else if (mode === "typed" && kind === "float") {
          const code = ["ADD", "SUB", "LT", "MUL", "EQ",
            "DIV", "LE", "DEQ", "MOD"].indexOf(op);
          lines.push(`  call void @arith_cell(i64 ${code})`);
        } else if (mode === "typed" && !maybe && !voidSeats) {
          const h = { ADD: "add_int", SUB: "sub_int", MUL: "mul_int",
            LT: "lt_int", LE: "le_int", EQ: "eq_int", DEQ: "eq_int",
            DIV: "div_int", MOD: "mod_int" }[op] as string;
          lines.push(`  call void @${h}()`);
          // A typed MaybeInt seat (maybe set) keeps
          // arith_cell here: maybe-int-arith-llvm.
        } else {
          const code = ["ADD", "SUB", "LT", "MUL", "EQ", "DIV", "LE", "DEQ", "MOD"]
            .indexOf(op);
          lines.push(`  call void @arith_cell(i64 ${code})`);
        }
      } else if (op === "NEG") lines.push("  call void @neg_cell()");
      else if (op === "PICK") lines.push(`  call void @pick_cell(i64 ${arg as number})`);
      else if (op === "SLIDE") lines.push(`  call void @slide_cell(i64 ${arg as number})`);
      else if (op === "PRESENT") lines.push("  call void @present_cell()");
      else if (op === "GET") lines.push("  call void @get_cell()");
      else if ((op === "GETFIELD" || op === "PGET") &&
               fieldSlot && "absent" in fieldSlot) {
        // struct-key-param absent seat: pop the
        // structure, push !_ -- no search, no read.
        lines.push(`  %abs${ssaTag}${i} = call %Cell @pop()`,
          "  call void @push(i64 0, i64 0)");
      } else if ((op === "GETFIELD" || op === "PGET") &&
                 fieldSlot && "index" in fieldSlot) {
        // struct-key-param ordered claim: the pair
        // slot reads directly (the helper checks the
        // struct tag, so a Maybe structure answers !_
        // there), no field-id search.
        lines.push(
          `  call void @getfield_slot_cell(i64 ${fieldSlot.index})`);
      } else if (op === "GETFIELD") {
        lines.push(`  call void @getfield_cell(i64 ${arg as number})`);
      } else if (op === "PGET") {
        lines.push(`  call void @pget_cell(i64 ${arg as number})`);
      } else if (op === "REST") {
        lines.push(`  call void @rest_cell(i64 ${arg as number})`);
      } else if (op === "RANGE") {
        lines.push(`  call void @range_new(i64 ${arg as number})`);
      } else if (op === "SLICE" || op === "GETONE" ||
                 op === "SPREAD" || op === "MAT") {
        const modeCode = op === "SLICE" ? 0 : op === "GETONE" ? 1 :
          op === "SPREAD" ? 2 : 3;
        lines.push(`  call void @slice_cell(i64 ${modeCode})`);
      } else if (op === "JMP") {
        lines.push(`  br label %${prefix}_${arg as number}`);
        terminator = true;
      } else if (op === "EMIT") lines.push("  call void @emit_cell()");
      else if (op === "JZ") {
        lines.push(
          `  %c${ssaTag}${i} = call %Cell @pop()`,
          `  %v${ssaTag}${i} = extractvalue %Cell %c${ssaTag}${i}, 0`,
          `  %t${ssaTag}${i} = extractvalue %Cell %c${ssaTag}${i}, 1`,
          `  %isint${ssaTag}${i} = icmp eq i64 %t${ssaTag}${i}, 1`,
          `  %iszero${ssaTag}${i} = icmp eq i64 %v${ssaTag}${i}, 0`,
          `  %cond${ssaTag}${i} = and i1 %isint${ssaTag}${i}, %iszero${ssaTag}${i}`,
          `  br i1 %cond${ssaTag}${i}, label %${prefix}_${arg as number}, label %${next}`);
        terminator = true;
      } else if (op === "CLOSURE") {
        const text = arg as string;
        const cut = text.lastIndexOf(":");
        lines.push(`  call void @closure_new(i64 ` +
          `${codeIdOf(codeIds, text.slice(0, cut), op)}, i64 ` +
          `${Number(text.slice(cut + 1))})`);
      } else if (op === "APPLY") {
        if (directStages !== undefined &&
            directStages.every((n) => defs.has(n))) {
          // named-compose-direct, the direct reading:
          // swap the compose closure cell over the
          // argument and drop it, then call each
          // named stage function in order.
          namedComposeDirect.push(
            `${streamName}: APPLY ${directStages.join(" ")}`);
          lines.push("  call void @swap_cell()",
            "  call void @drop_cell()");
          for (const n of directStages) {
            lines.push(`  call void @${defLabel(n)}()`);
          }
        } else {
          lines.push(
            `  call void @apply_cell(i64 ${arg as number})`);
        }
      } else if (op === "MAPAPPLY") {
        loopVesselReturn.push(`${prefix}: ${op}`);
        lines.push("  call void @mapapply_cell()");
      }
      else if (op === "ADDR") lines.push("  call void @addr_cell()");
      else if (op === "FORCE") lines.push("  call void @force_cell()");
      else if (op === "SITE") lines.push("  call void @site_cell()");
      else if (op === "ISFN") lines.push("  call void @isfn_cell()");
      else if (op === "CHECKFN") {
        const [idName, voidName] = (arg as string).split(":");
        lines.push(`  call void @checkfn_cell(i64 ` +
          `${codeIdOf(codeIds, idName as string, op)}, i64 ` +
          `${codeIdOf(codeIds, voidName as string, op)})`);
      } else if (op === "FOLDOP") {
        lines.push(`  call void @foldop_cell(i64 ${arg as number})`);
      } else if (op === "PFCMP") {
        lines.push(`  call void @pfcmp_cell(i64 ${arg as number})`);
      } else if (op === "ROWSTEP") {
        loopVesselReturn.push(`${prefix}: ${op}`);
        lines.push(`  call void @rowstep_cell(i64 ${arg as number})`);
      } else if (op === "ROWFINISH") {
        lines.push(`  call void @rowfinish_cell(i64 ${arg as number})`);
      } else if (op === "PRODUCT") {
        loopVesselReturn.push(`${prefix}: ${op}`);
        lines.push(`  call void @product_cell(i64 ${arg as number})`);
      } else if (op === "XORVAL") lines.push("  call void @xorval_cell()");
      else if (op === "CALL") lines.push(`  call void @${defLabel(arg as string)}()`);
      else if (op === "RET") {
        if (!isMain) {
          lines.push(
            `  %d${ssaTag}${i} = load i64, ptr @call_depth`,
            `  %ddec${ssaTag}${i} = sub i64 %d${ssaTag}${i}, 1`,
            `  store i64 %ddec${ssaTag}${i}, ptr @call_depth`);
        }
        lines.push("  ret void"); terminator = true;
      }
      else if (op === "HALT" && isMain) {
        lines.push(
          `  %c${ssaTag}${i} = call %Cell @pop()`,
          `  %v${ssaTag}${i} = extractvalue %Cell %c${ssaTag}${i}, 0`,
          `  %t${ssaTag}${i} = extractvalue %Cell %c${ssaTag}${i}, 1`,
          `  %isint${ssaTag}${i} = icmp eq i64 %t${ssaTag}${i}, 1`,
          `  %code${ssaTag}${i} = select i1 %isint${ssaTag}${i}, i64 %v${ssaTag}${i}, i64 0`,
          `  %rc${ssaTag}${i} = trunc i64 %code${ssaTag}${i} to i32`,
          `  ret i32 %rc${ssaTag}${i}`);
        terminator = true;
      } else {
        lines.push("  call void @llvm.trap()", "  unreachable");
        terminator = true;
      }
      if (!terminator) lines.push(`  br label %${next}`);
    });
    lines.push(`${prefix}_${stream.length}:`,
      isMain ? "  ret i32 0" : "  ret void");
  };
  // Deep recursion used to segfault on the kernel's 8MiB
  // stack (a go-shaped frame at depth ~45000) before the
  // Cell-stack exit could stand. main raises RLIMIT_STACK
  // (3 on Linux) toward 512MiB, capped by the hard limit;
  // the main-thread stack grows to the new soft limit.
  // Every definition entry then counts call depth against
  // 100000, past which exit 99 stands, as on the direct
  // route. If the raise fails the old limit stands and a
  // frame-heavy recursion can still crash first: that
  // environment is a named open, not a silent answer.
  lines.push("define i32 @main() {",
    "entry:",
    "  %rl = alloca [2 x i64]",
    "  %gr = call i32 @getrlimit(i32 3, ptr %rl)",
    "  %grbad = icmp ne i32 %gr, 0",
    "  br i1 %grbad, label %main_0, label %raise_stack",
    "raise_stack:",
    "  %hardp = getelementptr [2 x i64], ptr %rl, i64 0, i64 1",
    "  %hard = load i64, ptr %hardp",
    "  %inf = icmp eq i64 %hard, -1",
    "  %big = icmp ugt i64 %hard, 536870912",
    "  %want512 = or i1 %inf, %big",
    "  %want = select i1 %want512, i64 536870912, i64 %hard",
    "  store i64 %want, ptr %rl",
    "  %sr = call i32 @setrlimit(i32 3, ptr %rl)",
    "  br label %main_0");
  emitStream(main, "main", true);
  lines.push("}");
  for (const [name, stream] of defs) {
    const guard = guardClones.get(name);
    lines.push(`define internal void @${defLabel(name)}() {`,
      "entry:",
      "  %depth = load i64, ptr @call_depth",
      "  %depth1 = add i64 %depth, 1",
      "  store i64 %depth1, ptr @call_depth",
      "  %toodeep = icmp ugt i64 %depth1, 100000",
      `  br i1 %toodeep, label %depth_overflow, label %` +
        (guard ? `${defLabel(name)}_guard`
          : `${defLabel(name)}_0`),
      "depth_overflow:",
      "  call void @exit(i32 99)",
      "  unreachable");
    if (guard) {
      // entry-guard-clone, the direct reading: checked
      // mouth tags (stack_at depth arity-1-mouth)
      // select the present side, any other tag the
      // clone. Both bodies stand in this function; the
      // present side's SSA names carry a p tag.
      lines.push(`${defLabel(name)}_guard:`);
      const conds: string[] = [];
      guard.checks.forEach((check, ci) => {
        const depth = guard.arity - 1 - check.mouth;
        lines.push(
          `  %gcc${ci} = call %Cell @stack_at(i64 ${depth})`,
          `  %gct${ci} = extractvalue %Cell %gcc${ci}, 1`);
        const tagConds = check.tags.map((tag, ti) => {
          lines.push(
            `  %gc${ci}_${ti} = icmp eq i64 %gct${ci}, ${tag}`);
          return `%gc${ci}_${ti}`;
        });
        let cond = tagConds[0] as string;
        tagConds.slice(1).forEach((tc, ti) => {
          lines.push(`  %gco${ci}_${ti} = or i1 ${cond}, ${tc}`);
          cond = `%gco${ci}_${ti}`;
        });
        conds.push(cond);
      });
      let all = conds[0] as string;
      conds.slice(1).forEach((cond, ci) => {
        lines.push(`  %gca${ci} = and i1 ${all}, ${cond}`);
        all = `%gca${ci}`;
      });
      lines.push(
        `  br i1 ${all}, label %${defLabel(name)}_present_0, ` +
        `label %${defLabel(name)}_0`);
      emitStream(guard.present, `${defLabel(name)}_present`,
        false, "p", name);
    }
    emitStream(stream, defLabel(name), false, "", name);
    lines.push("}");
  }
  const c = counts([main, ...defs.values(),
    ...[...guardClones.values()].map((g) => g.present)]);
  // self-tail-jmp-llvm / typed-foldop-llvm /
  // maybe-int-arith-llvm / typed-divmod-neg-xorval-llvm /
  // distributive-factor-llvm / typed-register-notag-llvm
  // (named open): this comparison route keeps CALL+RET
  // at a self tail, foldop_cell at a typed FOLDOP seat,
  // and the Cell helpers at typed MaybeInt and typed
  // DIV/MOD/NEG/XORVAL seats (div_int/mod_int delegate
  // to arith_cell, so the corrected MaybeInt result
  // seat's !_ is already the value here); the direct
  // x64/AArch64 lowerings jump / loop / select typed.
  // (JZ already reads the tag here, so its MaybeInt
  // reading stands.) The payload helpers keep their
  // tag stores here; the direct routes drop the
  // redundant one where the slot tag stands proven.
  void typedFoldop;
  void maybeIntArith;
  void typedDivmodNegXorval;
  return {
    text: lines.join("\n") + "\n", open, ...c,
    selfTailJmp: [], typedFoldop: [], maybeIntArith: [],
    typedDivmodNegXorval: [], distributiveFactor: [],
    overflowWidthSeat: [], gpgpuKernelSeat, timerSeat,
    // Entry inference and the length seat are seat
    // annotation, common to all routes: the widened
    // entry/out seats and the counted lengths stand
    // here too, so the records stand (unlike the
    // distributive rewrite, which this route does not
    // perform).
    inferredEntry, entryGuardClone, lengthSeat, pinLengthSeat,
    nameSeatClaim, structKeyParam, listStringEntry,
    seatClaimTransport,
    productClaim, consClaim,
    escapeClaim, presentNarrowing, cellKindNarrowing,
    cellJoinGuard, spreadApplyClaim, captureClaim,
    typedRegisterNotag: [],
    floatSeat, loopVesselReturn, namedComposeDirect,
  };
}

const LLVM_RUNTIME = `
; SNIR -> LLVM IR (comparison path). Cell = {payload, tag}.
; Tags: 0 void, 1 Int, 2 list, 3 Float (f64 bits), 4 Str
; (list of char cells), 5 Char, 6 Struct (pair cells),
; 7 Range (raw qwords [6, start, op, param, end, hasEnd, elem]),
; 8 Fn, 9 Addr (object [len, code cell, bound cells...]),
; 10 Place (payload = address), 11 View (object [len,
; base object, offset, base tag 2/4]): a rest/slice of a
; sequence sharing the base elements instead of copying
; the remainder, the same lodging the direct route uses.
; The seat shape is the base sequence's; walking [x ~xs]
; advances the offset by one, O(1) per step.
%Cell = type { i64, i64 }
%Next = type { i64, i1 }
@stack = global [196608 x %Cell] zeroinitializer
@sp = global i64 0
@call_depth = global i64 0
@arena = global [1073741824 x i8] zeroinitializer
@heap = global i64 0
@fmt = private unnamed_addr constant [6 x i8] c"%lld\\0A\\00"
@fmt_float = private unnamed_addr constant [15 x i8] c"%s%lld.%06lld\\0A\\00"
@str_minus = private unnamed_addr constant [2 x i8] c"-\\00"
@str_empty = private unnamed_addr constant [1 x i8] c"\\00"
@charbuf = global [8 x i8] zeroinitializer
@stdin_state = global i64 0
@stdin_len = global i64 0
@stdin_words = global [65537 x i64] zeroinitializer
@stdin_bytes = global [262144 x i8] zeroinitializer
declare i64 @read(i32, ptr, i64)
declare void @exit(i32) noreturn
declare i32 @getrlimit(i32, ptr)
declare i32 @setrlimit(i32, ptr)
@stdout = external global ptr
declare i32 @printf(ptr, ...)
declare i64 @fwrite(ptr, i64, i64, ptr)
declare i32 @putchar(i32)
declare void @llvm.trap()
declare double @llvm.fabs.f64(double)

; The Cell stack holds 196608 cells (3MiB). A list walk
; keeps about 4 cells per recursion level on this route,
; so the earlier 65536 still stopped sum 1..20000 by
; stack alone once rests became views; 196608 carries a
; 40000-deep walk and still stops a 100000-deep countdown
; (2 cells a level) at the named exit below. A push past
; the end exits
; 99 (the resource-exhaustion exit, as the direct arena
; overflow does): before, the stack was 4096 cells with
; no check, so a recursion deeper than 4096/frame cells
; wrote past the global and silently answered a wrong
; value (sum 1..1500 answered 524800, the sum to 1024).
define internal void @push(i64 %v, i64 %t) {
entry:
  %spv = load i64, ptr @sp
  %full = icmp sge i64 %spv, 196608
  br i1 %full, label %overflow, label %store
overflow:
  call void @exit(i32 99)
  unreachable
store:
  %slot = getelementptr [196608 x %Cell], ptr @stack, i64 0, i64 %spv
  %p0 = getelementptr %Cell, ptr %slot, i32 0, i32 0
  store i64 %v, ptr %p0
  %p1 = getelementptr %Cell, ptr %slot, i32 0, i32 1
  store i64 %t, ptr %p1
  %nsp = add i64 %spv, 1
  store i64 %nsp, ptr @sp
  ret void
}
define internal %Cell @pop() {
entry:
  %spv = load i64, ptr @sp
  %nsp = sub i64 %spv, 1
  store i64 %nsp, ptr @sp
  %slot = getelementptr [196608 x %Cell], ptr @stack, i64 0, i64 %nsp
  %c = load %Cell, ptr %slot
  ret %Cell %c
}
define internal %Cell @peek() {
entry:
  %spv = load i64, ptr @sp
  %idx = sub i64 %spv, 1
  %slot = getelementptr [196608 x %Cell], ptr @stack, i64 0, i64 %idx
  %c = load %Cell, ptr %slot
  ret %Cell %c
}
define internal %Cell @stack_at(i64 %depth) {
entry:
  %spv = load i64, ptr @sp
  %idx0 = sub i64 %spv, 1
  %idx = sub i64 %idx0, %depth
  %slot = getelementptr [196608 x %Cell], ptr @stack, i64 0, i64 %idx
  %c = load %Cell, ptr %slot
  ret %Cell %c
}
; Arena overflow exits 99, as on the direct route;
; before, an allocation past the 1GiB arena wrote past
; the global with no check.
define internal ptr @alloc(i64 %size) {
entry:
  %h = load i64, ptr @heap
  %s15 = add i64 %size, 15
  %aligned = and i64 %s15, -16
  %nh = add i64 %h, %aligned
  %over = icmp sgt i64 %nh, 1073741824
  %neg = icmp slt i64 %nh, 0
  %bad = or i1 %over, %neg
  br i1 %bad, label %overflow, label %store
overflow:
  call void @exit(i32 99)
  unreachable
store:
  store i64 %nh, ptr @heap
  %p = getelementptr [1073741824 x i8], ptr @arena, i64 0, i64 %h
  ret ptr %p
}
; view_new: a View object [len, base, offset, base tag].
define internal ptr @view_new(i64 %len, ptr %base, i64 %off, i64 %btag) {
entry:
  %obj = call ptr @alloc(i64 32)
  store i64 %len, ptr %obj
  %bp = getelementptr i8, ptr %obj, i64 8
  store ptr %base, ptr %bp
  %op = getelementptr i8, ptr %obj, i64 16
  store i64 %off, ptr %op
  %tp = getelementptr i8, ptr %obj, i64 24
  store i64 %btag, ptr %tp
  ret ptr %obj
}
; seq_elems: pointer to the first element cell of a
; sequence object; a view's window starts at its offset
; into the base. Length always sits at offset 0, view or
; not, so length reads need no branch.
define internal ptr @seq_elems(ptr %obj, i64 %tag) {
entry:
  %isview = icmp eq i64 %tag, 11
  br i1 %isview, label %view, label %plain
view:
  %bp = getelementptr i8, ptr %obj, i64 8
  %base = load ptr, ptr %bp
  %op = getelementptr i8, ptr %obj, i64 16
  %off = load i64, ptr %op
  %eoff0 = mul i64 %off, 16
  %eoff = add i64 %eoff0, 16
  %elems = getelementptr i8, ptr %base, i64 %eoff
  ret ptr %elems
plain:
  %pelems = getelementptr i8, ptr %obj, i64 16
  ret ptr %pelems
}
; seq_btag: the sequence kind a cell reads as; a view
; normalizes to its base tag, anything else stands.
define internal i64 @seq_btag(ptr %obj, i64 %tag) {
entry:
  %isview = icmp eq i64 %tag, 11
  br i1 %isview, label %view, label %plain
view:
  %tp = getelementptr i8, ptr %obj, i64 24
  %btag = load i64, ptr %tp
  ret i64 %btag
plain:
  ret i64 %tag
}
; is_strlike: Str, or a view whose base is a Str. Such a
; cell reads by its text for = and order, as on the
; direct route; a view of a list keeps pointer identity.
define internal i1 @is_strlike(i64 %v, i64 %t) {
entry:
  %isstr = icmp eq i64 %t, 4
  br i1 %isstr, label %yes, label %checkview
checkview:
  %isview = icmp eq i64 %t, 11
  br i1 %isview, label %view, label %no
view:
  %obj = inttoptr i64 %v to ptr
  %tp = getelementptr i8, ptr %obj, i64 24
  %btag = load i64, ptr %tp
  %is4 = icmp eq i64 %btag, 4
  ret i1 %is4
yes:
  ret i1 true
no:
  ret i1 false
}
; seq_cell: element i of a sequence/view object.
define internal %Cell @seq_cell(ptr %obj, i64 %tag, i64 %i) {
entry:
  %elems = call ptr @seq_elems(ptr %obj, i64 %tag)
  %off = mul i64 %i, 16
  %p = getelementptr i8, ptr %elems, i64 %off
  %c = load %Cell, ptr %p
  ret %Cell %c
}
define internal void @list_new(i64 %n, i64 %tag) {
entry:
  %np1 = add i64 %n, 1
  %bytes = mul i64 %np1, 16
  %obj = call ptr @alloc(i64 %bytes)
  store i64 %n, ptr %obj
  %spv = load i64, ptr @sp
  %base = sub i64 %spv, %n
  br label %loop
loop:
  %i = phi i64 [0, %entry], [%ni, %body]
  %done = icmp sge i64 %i, %n
  br i1 %done, label %finish, label %body
body:
  %srcidx = add i64 %base, %i
  %src = getelementptr [196608 x %Cell], ptr @stack, i64 0, i64 %srcidx
  %c = load %Cell, ptr %src
  %off = mul i64 %i, 16
  %doff = add i64 %off, 16
  %dst = getelementptr i8, ptr %obj, i64 %doff
  store %Cell %c, ptr %dst
  %ni = add i64 %i, 1
  br label %loop
finish:
  store i64 %base, ptr @sp
  %addr = ptrtoint ptr %obj to i64
  call void @push(i64 %addr, i64 %tag)
  ret void
}
define internal void @struct_new(i64 %n) {
entry:
  %livep = alloca i64
  store i64 0, ptr %livep
  br label %count
count:
  %i = phi i64 [0, %entry], [%ni, %countbody]
  %done = icmp sge i64 %i, %n
  br i1 %done, label %counted, label %countbody
countbody:
  %rev = sub i64 %n, 1
  %d0 = sub i64 %rev, %i
  %depth = mul i64 %d0, 2
  %vc = call %Cell @stack_at(i64 %depth)
  %vt = extractvalue %Cell %vc, 1
  %present = icmp ne i64 %vt, 0
  %live = load i64, ptr %livep
  %live1 = add i64 %live, 1
  %nlive = select i1 %present, i64 %live1, i64 %live
  store i64 %nlive, ptr %livep
  %ni = add i64 %i, 1
  br label %count
counted:
  ; A !_ field keeps its seat (struct-field-void-seat):
  ; the object holds all n seats, all-!_ included.
  %any = icmp ne i64 %n, 0
  br i1 %any, label %build, label %void
build:
  %lp1 = add i64 %n, 1
  %bytes = mul i64 %lp1, 16
  %obj = call ptr @alloc(i64 %bytes)
  store i64 %n, ptr %obj
  %jp = alloca i64
  store i64 0, ptr %jp
  br label %loop
loop:
  %k = phi i64 [0, %build], [%nk, %next]
  %ldone = icmp sge i64 %k, %n
  br i1 %ldone, label %finish, label %body
body:
  %rev2 = sub i64 %n, 1
  %e0 = sub i64 %rev2, %k
  %vdepth = mul i64 %e0, 2
  %val = call %Cell @stack_at(i64 %vdepth)
  %idepth = add i64 %vdepth, 1
  %idc = call %Cell @stack_at(i64 %idepth)
  %pairObj = call ptr @alloc(i64 48)
  store i64 2, ptr %pairObj
  %pairid = getelementptr i8, ptr %pairObj, i64 16
  store %Cell %idc, ptr %pairid
  %pairval = getelementptr i8, ptr %pairObj, i64 32
  store %Cell %val, ptr %pairval
  %j = load i64, ptr %jp
  %off = mul i64 %j, 16
  %doff = add i64 %off, 16
  %dst = getelementptr i8, ptr %obj, i64 %doff
  %pairaddr = ptrtoint ptr %pairObj to i64
  %paircell0 = insertvalue %Cell undef, i64 %pairaddr, 0
  %paircell = insertvalue %Cell %paircell0, i64 2, 1
  store %Cell %paircell, ptr %dst
  %nj = add i64 %j, 1
  store i64 %nj, ptr %jp
  br label %next
next:
  %nk = add i64 %k, 1
  br label %loop
finish:
  %spv = load i64, ptr @sp
  %pairs = mul i64 %n, 2
  %nsp = sub i64 %spv, %pairs
  store i64 %nsp, ptr @sp
  %addr = ptrtoint ptr %obj to i64
  call void @push(i64 %addr, i64 6)
  ret void
void:
  %spv2 = load i64, ptr @sp
  %pairs2 = mul i64 %n, 2
  %nsp2 = sub i64 %spv2, %pairs2
  store i64 %nsp2, ptr @sp
  call void @push(i64 0, i64 0)
  ret void
}
define internal void @dup_cell() {
entry:
  %c = call %Cell @peek()
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  call void @push(i64 %v, i64 %t)
  ret void
}
define internal void @swap_cell() {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %bt = extractvalue %Cell %b, 1
  %av = extractvalue %Cell %a, 0
  %at = extractvalue %Cell %a, 1
  call void @push(i64 %bv, i64 %bt)
  call void @push(i64 %av, i64 %at)
  ret void
}
define internal void @drop_cell() {
entry:
  %c = call %Cell @pop()
  ret void
}
define internal i1 @range_crossed(ptr %obj, i64 %term) {
entry:
  %hasp = getelementptr i8, ptr %obj, i64 40
  %has = load i64, ptr %hasp
  %nohas = icmp eq i64 %has, 0
  br i1 %nohas, label %no, label %check
check:
  %endp = getelementptr i8, ptr %obj, i64 32
  %end = load i64, ptr %endp
  %startp = getelementptr i8, ptr %obj, i64 8
  %start = load i64, ptr %startp
  %desc = icmp slt i64 %end, %start
  br i1 %desc, label %descend, label %ascend
ascend:
  %past = icmp sgt i64 %term, %end
  ret i1 %past
descend:
  %past2 = icmp slt i64 %term, %end
  ret i1 %past2
no:
  ret i1 false
}
define internal i1 @char_valid(i64 %code) {
entry:
  %ge0 = icmp sge i64 %code, 0
  %le = icmp sle i64 %code, 1114111
  %in = and i1 %ge0, %le
  %surr0 = icmp sge i64 %code, 55296
  %surr1 = icmp sle i64 %code, 57343
  %surr = and i1 %surr0, %surr1
  %ok = and i1 %in, %surr
  %valid = xor i1 %in, %ok
  ret i1 %valid
}
define internal %Next @range_next(ptr %obj, i64 %cur) {
entry:
  %opp = getelementptr i8, ptr %obj, i64 16
  %op = load i64, ptr %opp
  %parp = getelementptr i8, ptr %obj, i64 24
  %param = load i64, ptr %parp
  switch i64 %op, label %none [
    i64 0, label %unit
    i64 1, label %add
    i64 2, label %sub
    i64 3, label %mul
    i64 4, label %div
    i64 5, label %pow
  ]
unit:
  %endp = getelementptr i8, ptr %obj, i64 32
  %end = load i64, ptr %endp
  %startp = getelementptr i8, ptr %obj, i64 8
  %start = load i64, ptr %startp
  %desc = icmp slt i64 %end, %start
  %up = add i64 %cur, 1
  %down = sub i64 %cur, 1
  %unext = select i1 %desc, i64 %down, i64 %up
  br label %check
add:
  %addov = call { i64, i1 } @llvm.sadd.with.overflow.i64(i64 %cur, i64 %param)
  %anext = extractvalue { i64, i1 } %addov, 0
  %aov = extractvalue { i64, i1 } %addov, 1
  br i1 %aov, label %none, label %checkadd
checkadd:
  %unext2 = phi i64 [%anext, %add]
  br label %check
sub:
  %subov = call { i64, i1 } @llvm.ssub.with.overflow.i64(i64 %cur, i64 %param)
  %snext = extractvalue { i64, i1 } %subov, 0
  %sov = extractvalue { i64, i1 } %subov, 1
  br i1 %sov, label %none, label %checksub
checksub:
  %unext3 = phi i64 [%snext, %sub]
  br label %check
mul:
  %mulov = call { i64, i1 } @llvm.smul.with.overflow.i64(i64 %cur, i64 %param)
  %mnext = extractvalue { i64, i1 } %mulov, 0
  %mov = extractvalue { i64, i1 } %mulov, 1
  br i1 %mov, label %none, label %checkmul
checkmul:
  %unext4 = phi i64 [%mnext, %mul]
  br label %check
div:
  %pzero = icmp eq i64 %param, 0
  br i1 %pzero, label %none, label %divcheck
divcheck:
  %pneg = icmp eq i64 %param, -1
  %cmin = icmp eq i64 %cur, -9223372036854775808
  %bad = and i1 %pneg, %cmin
  br i1 %bad, label %none, label %dodiv
dodiv:
  %dnext = sdiv i64 %cur, %param
  br label %checkdiv
checkdiv:
  %unext5 = phi i64 [%dnext, %dodiv]
  br label %check
pow:
  %pneg2 = icmp slt i64 %param, 0
  br i1 %pneg2, label %none, label %powcur
powcur:
  %small = icmp sge i64 %cur, -1
  %small2 = icmp sle i64 %cur, 1
  %issmall = and i1 %small, %small2
  br i1 %issmall, label %powsmall, label %powbig
powsmall:
  %iszero = icmp eq i64 %cur, 0
  %isone = icmp eq i64 %cur, 1
  %pzero2 = icmp eq i64 %param, 0
  %poddc = and i64 %param, 1
  %podd = icmp eq i64 %poddc, 1
  %zeroans = select i1 %pzero2, i64 1, i64 0
  %negans = select i1 %podd, i64 -1, i64 1
  %smallans0 = select i1 %iszero, i64 %zeroans, i64 %negans
  %smallans = select i1 %isone, i64 1, i64 %smallans0
  br label %checkpow
checkpow:
  %unext6 = phi i64 [%smallans, %powsmall]
  br label %check
powbig:
  %toobig = icmp sgt i64 %param, 64
  br i1 %toobig, label %none, label %powloop
powloop:
  %acc = phi i64 [1, %powbig], [%nacc, %powbody]
  %k = phi i64 [%param, %powbig], [%nk, %powbody]
  %kdone = icmp eq i64 %k, 0
  br i1 %kdone, label %powdone, label %powbody
powbody:
  %pov = call { i64, i1 } @llvm.smul.with.overflow.i64(i64 %acc, i64 %cur)
  %nacc = extractvalue { i64, i1 } %pov, 0
  %povf = extractvalue { i64, i1 } %pov, 1
  %nk = sub i64 %k, 1
  br i1 %povf, label %none, label %powloop
powdone:
  br label %checkpow2
checkpow2:
  %unext7 = phi i64 [%acc, %powdone]
  br label %check
check:
  %next = phi i64 [%unext, %unit], [%unext2, %checkadd], [%unext3, %checksub], [%unext4, %checkmul], [%unext5, %checkdiv], [%unext6, %checkpow], [%unext7, %checkpow2]
  %elemp = getelementptr i8, ptr %obj, i64 48
  %elem = load i64, ptr %elemp
  %ischar = icmp eq i64 %elem, 1
  br i1 %ischar, label %charcheck, label %ok
charcheck:
  %valid = call i1 @char_valid(i64 %next)
  br i1 %valid, label %ok, label %none
ok:
  %r0 = insertvalue %Next undef, i64 %next, 0
  %r = insertvalue %Next %r0, i1 true, 1
  ret %Next %r
none:
  %r1 = insertvalue %Next undef, i64 0, 0
  %r2 = insertvalue %Next %r1, i1 false, 1
  ret %Next %r2
}
declare { i64, i1 } @llvm.sadd.with.overflow.i64(i64, i64)
declare { i64, i1 } @llvm.ssub.with.overflow.i64(i64, i64)
declare { i64, i1 } @llvm.smul.with.overflow.i64(i64, i64)
define internal %Next @range_count(ptr %obj, i64 %cap) {
entry:
  %startp = getelementptr i8, ptr %obj, i64 8
  %start = load i64, ptr %startp
  br label %loop
loop:
  %cur = phi i64 [%start, %entry], [%next, %step]
  %count = phi i64 [0, %entry], [%ncount, %step]
  %crossed = call i1 @range_crossed(ptr %obj, i64 %cur)
  br i1 %crossed, label %complete, label %take
take:
  %ncount0 = add i64 %count, 1
  %nr = call %Next @range_next(ptr %obj, i64 %cur)
  %next = extractvalue %Next %nr, 0
  %ok = extractvalue %Next %nr, 1
  %same = icmp eq i64 %next, %cur
  br i1 %ok, label %stepcheck, label %complete2
stepcheck:
  br i1 %same, label %complete2, label %atcap
atcap:
  %cut = icmp sge i64 %ncount0, %cap
  br i1 %cut, label %lookahead, label %step
lookahead:
  %nextcrossed = call i1 @range_crossed(ptr %obj, i64 %next)
  br i1 %nextcrossed, label %complete2, label %cutdone
step:
  %ncount = phi i64 [%ncount0, %atcap]
  br label %loop
complete:
  %r0 = insertvalue %Next undef, i64 %count, 0
  %r = insertvalue %Next %r0, i1 true, 1
  ret %Next %r
complete2:
  %r1 = insertvalue %Next undef, i64 %ncount0, 0
  %r2 = insertvalue %Next %r1, i1 true, 1
  ret %Next %r2
cutdone:
  %r3 = insertvalue %Next undef, i64 %ncount0, 0
  %r4 = insertvalue %Next %r3, i1 false, 1
  ret %Next %r4
}
define internal void @range_store(ptr %obj, ptr %dest, i64 %count) {
entry:
  %startp = getelementptr i8, ptr %obj, i64 8
  %start = load i64, ptr %startp
  br label %loop
loop:
  %cur = phi i64 [%start, %entry], [%next, %step]
  %i = phi i64 [0, %entry], [%ni, %step]
  %done = icmp sge i64 %i, %count
  br i1 %done, label %finish, label %body
body:
  %slot = getelementptr i8, ptr %dest, i64 0
  %off = mul i64 %i, 8
  %dst = getelementptr i8, ptr %dest, i64 %off
  store i64 %cur, ptr %dst
  %ni = add i64 %i, 1
  %last = icmp sge i64 %ni, %count
  br i1 %last, label %finish, label %step0
step0:
  %nr = call %Next @range_next(ptr %obj, i64 %cur)
  %next = extractvalue %Next %nr, 0
  %ok = extractvalue %Next %nr, 1
  br i1 %ok, label %step, label %finish
step:
  br label %loop
finish:
  ret void
}
define internal %Cell @range_term_at(ptr %obj, i64 %index) {
entry:
  %neg = icmp slt i64 %index, 0
  br i1 %neg, label %negidx, label %posidx
posidx:
  %toofar = icmp sgt i64 %index, 1000000
  br i1 %toofar, label %none, label %walk
walk:
  %startp = getelementptr i8, ptr %obj, i64 8
  %start = load i64, ptr %startp
  br label %loop
loop:
  %cur = phi i64 [%start, %walk], [%next, %step]
  %i = phi i64 [0, %walk], [%ni, %step]
  %crossed = call i1 @range_crossed(ptr %obj, i64 %cur)
  br i1 %crossed, label %none, label %checki
checki:
  %at = icmp eq i64 %i, %index
  br i1 %at, label %found, label %step0
step0:
  %nr = call %Next @range_next(ptr %obj, i64 %cur)
  %next = extractvalue %Next %nr, 0
  %ok = extractvalue %Next %nr, 1
  %same = icmp eq i64 %next, %cur
  br i1 %ok, label %stepcheck, label %none
stepcheck:
  br i1 %same, label %none, label %step
step:
  %ni = add i64 %i, 1
  br label %loop
found:
  %elemp = getelementptr i8, ptr %obj, i64 48
  %elem = load i64, ptr %elemp
  %ischar = icmp eq i64 %elem, 1
  %tag = select i1 %ischar, i64 5, i64 1
  %c0 = insertvalue %Cell undef, i64 %cur, 0
  %c = insertvalue %Cell %c0, i64 %tag, 1
  ret %Cell %c
negidx:
  %cr = call %Next @range_count(ptr %obj, i64 100000)
  %count = extractvalue %Next %cr, 0
  %complete = extractvalue %Next %cr, 1
  br i1 %complete, label %negcheck, label %none
negcheck:
  %at2 = add i64 %count, %index
  %bad = icmp slt i64 %at2, 0
  br i1 %bad, label %none, label %neggo
neggo:
  %rc = call %Cell @range_term_at(ptr %obj, i64 %at2)
  ret %Cell %rc
none:
  %c1 = insertvalue %Cell undef, i64 0, 0
  %c2 = insertvalue %Cell %c1, i64 0, 1
  ret %Cell %c2
}
define internal void @head_cell() {
entry:
  %c = call %Cell @pop()
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  switch i64 %t, label %void [
    i64 2, label %seq
    i64 4, label %seq
    i64 11, label %seq
    i64 6, label %struct
    i64 7, label %range
  ]
seq:
  %obj = inttoptr i64 %v to ptr
  %len = load i64, ptr %obj
  %empty = icmp eq i64 %len, 0
  br i1 %empty, label %void, label %seqhave
seqhave:
  %first = call ptr @seq_elems(ptr %obj, i64 %t)
  %hc = load %Cell, ptr %first
  %hv = extractvalue %Cell %hc, 0
  %ht = extractvalue %Cell %hc, 1
  call void @push(i64 %hv, i64 %ht)
  ret void
struct:
  %sobj = inttoptr i64 %v to ptr
  %slen = load i64, ptr %sobj
  %sempty = icmp eq i64 %slen, 0
  br i1 %sempty, label %void, label %structhave
structhave:
  %pairp = getelementptr i8, ptr %sobj, i64 16
  %pairc = load %Cell, ptr %pairp
  %pairv = extractvalue %Cell %pairc, 0
  %pair = inttoptr i64 %pairv to ptr
  %valp = getelementptr i8, ptr %pair, i64 32
  %valc = load %Cell, ptr %valp
  %valv = extractvalue %Cell %valc, 0
  %valt = extractvalue %Cell %valc, 1
  call void @push(i64 %valv, i64 %valt)
  ret void
range:
  %robj = inttoptr i64 %v to ptr
  %term = call %Cell @range_term_at(ptr %robj, i64 0)
  %tv = extractvalue %Cell %term, 0
  %tt = extractvalue %Cell %term, 1
  call void @push(i64 %tv, i64 %tt)
  ret void
void:
  call void @push(i64 0, i64 0)
  ret void
}
define internal void @tail_cell() {
entry:
  %top = call %Cell @peek()
  %topt = extractvalue %Cell %top, 1
  %isrange = icmp eq i64 %topt, 7
  br i1 %isrange, label %range, label %normal
range:
  call void @push(i64 1, i64 1)
  call void @slice_cell(i64 4)
  ret void
normal:
  %c = call %Cell @pop()
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  %isstruct = icmp eq i64 %t, 6
  br i1 %isstruct, label %struct, label %checkseq
checkseq:
  %islist = icmp eq i64 %t, 2
  %isstr = icmp eq i64 %t, 4
  %isview = icmp eq i64 %t, 11
  %isseq0 = or i1 %islist, %isstr
  %isseq = or i1 %isseq0, %isview
  br i1 %isseq, label %seq, label %void
seq:
  %obj = inttoptr i64 %v to ptr
  %len = load i64, ptr %obj
  %btag = call i64 @seq_btag(ptr %obj, i64 %t)
  %short = icmp sle i64 %len, 1
  br i1 %short, label %mkempty, label %have
mkempty:
  %eobj = call ptr @alloc(i64 16)
  store i64 0, ptr %eobj
  %eaddr = ptrtoint ptr %eobj to i64
  call void @push(i64 %eaddr, i64 %btag)
  ret void
have:
  %nlen = sub i64 %len, 1
  br i1 %isview, label %viewbase, label %plainbase
viewbase:
  %bp = getelementptr i8, ptr %obj, i64 8
  %vbase = load ptr, ptr %bp
  %op = getelementptr i8, ptr %obj, i64 16
  %voff0 = load i64, ptr %op
  %voff = add i64 %voff0, 1
  br label %mkview
plainbase:
  br label %mkview
mkview:
  %base = phi ptr [%vbase, %viewbase], [%obj, %plainbase]
  %off = phi i64 [%voff, %viewbase], [1, %plainbase]
  %vobj = call ptr @view_new(i64 %nlen, ptr %base, i64 %off, i64 %btag)
  %addr = ptrtoint ptr %vobj to i64
  call void @push(i64 %addr, i64 11)
  ret void
struct:
  %sobj = inttoptr i64 %v to ptr
  %slen = load i64, ptr %sobj
  %sempty = icmp eq i64 %slen, 0
  br i1 %sempty, label %semkempty, label %shave
semkempty:
  %seobj = call ptr @alloc(i64 16)
  store i64 0, ptr %seobj
  %seaddr = ptrtoint ptr %seobj to i64
  call void @push(i64 %seaddr, i64 6)
  ret void
shave:
  %sbytes = mul i64 %slen, 16
  %snobj = call ptr @alloc(i64 %sbytes)
  %snlen = sub i64 %slen, 1
  store i64 %snlen, ptr %snobj
  br label %sloop
sloop:
  %i = phi i64 [0, %shave], [%ni, %sbody]
  %done = icmp sge i64 %i, %snlen
  br i1 %done, label %sfinish, label %sbody
sbody:
  %soff0 = mul i64 %i, 16
  %soff = add i64 %soff0, 32
  %src = getelementptr i8, ptr %sobj, i64 %soff
  %sc = load %Cell, ptr %src
  %doff = add i64 %soff0, 16
  %dst = getelementptr i8, ptr %snobj, i64 %doff
  store %Cell %sc, ptr %dst
  %ni = add i64 %i, 1
  br label %sloop
sfinish:
  %saddr = ptrtoint ptr %snobj to i64
  call void @push(i64 %saddr, i64 6)
  ret void
void:
  call void @push(i64 0, i64 0)
  ret void
}
define internal void @empty_cell() {
entry:
  %c = call %Cell @pop()
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  switch i64 %t, label %no [
    i64 2, label %seq
    i64 4, label %seq
    i64 11, label %seq
    i64 6, label %seq
    i64 7, label %range
  ]
seq:
  %obj = inttoptr i64 %v to ptr
  %len = load i64, ptr %obj
  %empty = icmp eq i64 %len, 0
  br i1 %empty, label %yes, label %no
range:
  %robj = inttoptr i64 %v to ptr
  %startp = getelementptr i8, ptr %robj, i64 8
  %start = load i64, ptr %startp
  %crossed = call i1 @range_crossed(ptr %robj, i64 %start)
  br i1 %crossed, label %yes, label %no
yes:
  call void @push(i64 1, i64 1)
  ret void
no:
  call void @push(i64 0, i64 1)
  ret void
}
define internal void @boundary_cell() {
entry:
  %c = call %Cell @pop()
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  switch i64 %t, label %refuse [
    i64 0, label %void
    i64 2, label %seq
    i64 4, label %seq
    i64 11, label %seq
    i64 6, label %seq
    i64 7, label %range
    i64 1, label %one
    i64 3, label %one
    i64 5, label %one
    i64 10, label %one
  ]
seq:
  %obj = inttoptr i64 %v to ptr
  %slen = load i64, ptr %obj
  br label %make
range:
  %robj = inttoptr i64 %v to ptr
  %cr = call %Next @range_count(ptr %robj, i64 100000)
  %rlen = extractvalue %Next %cr, 0
  %complete = extractvalue %Next %cr, 1
  br i1 %complete, label %make, label %void
one:
  br label %make
make:
  %len = phi i64 [%slen, %seq], [%rlen, %range], [1, %one]
  call void @push(i64 %len, i64 1)
  ret void
void:
  call void @push(i64 0, i64 0)
  ret void
refuse:
  call void @exit(i32 99)
  unreachable
}
define internal void @neg_cell() {
entry:
  %c = call %Cell @pop()
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  switch i64 %t, label %void [
    i64 1, label %int
    i64 5, label %int
    i64 3, label %float
  ]
int:
  %nv = sub i64 0, %v
  call void @push(i64 %nv, i64 1)
  ret void
float:
  %fv = xor i64 %v, -9223372036854775808
  call void @push(i64 %fv, i64 3)
  ret void
void:
  call void @push(i64 0, i64 0)
  ret void
}
define internal i64 @str_cmp(ptr %a, ptr %b, i64 %at, i64 %bt) {
entry:
  %alen = load i64, ptr %a
  %blen = load i64, ptr %b
  %aelems = call ptr @seq_elems(ptr %a, i64 %at)
  %belems = call ptr @seq_elems(ptr %b, i64 %bt)
  br label %loop
loop:
  %i = phi i64 [0, %entry], [%ni, %next]
  %adone = icmp sge i64 %i, %alen
  %bdone = icmp sge i64 %i, %blen
  %either = or i1 %adone, %bdone
  br i1 %either, label %len, label %body
body:
  %off = mul i64 %i, 16
  %ap = getelementptr i8, ptr %aelems, i64 %off
  %ac = load %Cell, ptr %ap
  %av = extractvalue %Cell %ac, 0
  %bp = getelementptr i8, ptr %belems, i64 %off
  %bc = load %Cell, ptr %bp
  %bv = extractvalue %Cell %bc, 0
  %lt = icmp slt i64 %av, %bv
  br i1 %lt, label %less, label %checkgt
checkgt:
  %gt = icmp sgt i64 %av, %bv
  br i1 %gt, label %greater, label %next
next:
  %ni = add i64 %i, 1
  br label %loop
len:
  %llt = icmp slt i64 %alen, %blen
  br i1 %llt, label %less, label %checklen
checklen:
  %lgt = icmp sgt i64 %alen, %blen
  br i1 %lgt, label %greater, label %equal
less:
  ret i64 -1
greater:
  ret i64 1
equal:
  ret i64 0
}
define internal i1 @deep_eq(ptr %a, ptr %b) {
entry:
  %ac = load %Cell, ptr %a
  %bc = load %Cell, ptr %b
  %av = extractvalue %Cell %ac, 0
  %at = extractvalue %Cell %ac, 1
  %bv = extractvalue %Cell %bc, 0
  %bt = extractvalue %Cell %bc, 1
  %avoid = icmp eq i64 %at, 0
  %bvoid = icmp eq i64 %bt, 0
  ; Absent seat against absent seat holds
  ; (struct-field-void-seat).
  %bothvoid = and i1 %avoid, %bvoid
  br i1 %bothvoid, label %yes, label %voidcheck
voidcheck:
  %anyvoid = or i1 %avoid, %bvoid
  br i1 %anyvoid, label %no, label %tags
tags:
  %aobj0 = inttoptr i64 %av to ptr
  %bobj0 = inttoptr i64 %bv to ptr
  %atn = call i64 @seq_btag(ptr %aobj0, i64 %at)
  %btn = call i64 @seq_btag(ptr %bobj0, i64 %bt)
  %same = icmp eq i64 %atn, %btn
  br i1 %same, label %samekind, label %mix
mix:
  %astr = icmp eq i64 %atn, 4
  %blist = icmp eq i64 %btn, 2
  %mix1 = and i1 %astr, %blist
  %alist = icmp eq i64 %atn, 2
  %bstr = icmp eq i64 %btn, 4
  %mix2 = and i1 %alist, %bstr
  %ismix = or i1 %mix1, %mix2
  br i1 %ismix, label %seq, label %no
samekind:
  switch i64 %atn, label %no [
    i64 1, label %payload
    i64 5, label %payload
    i64 3, label %float
    i64 7, label %range
    i64 2, label %seq
    i64 4, label %seq
    i64 6, label %seq
    i64 9, label %seq
  ]
payload:
  %eq = icmp eq i64 %av, %bv
  ret i1 %eq
float:
  %fa = bitcast i64 %av to double
  %fb = bitcast i64 %bv to double
  %feq = fcmp oeq double %fa, %fb
  ret i1 %feq
range:
  %ra = inttoptr i64 %av to ptr
  %rb = inttoptr i64 %bv to ptr
  br label %rloop
rloop:
  %ri = phi i64 [0, %range], [%rni, %rbody]
  %rdone = icmp sge i64 %ri, 7
  br i1 %rdone, label %yes, label %rbody
rbody:
  %roff = mul i64 %ri, 8
  %rap = getelementptr i8, ptr %ra, i64 %roff
  %rav = load i64, ptr %rap
  %rbp = getelementptr i8, ptr %rb, i64 %roff
  %rbv = load i64, ptr %rbp
  %req = icmp eq i64 %rav, %rbv
  %rni = add i64 %ri, 1
  br i1 %req, label %rloop, label %no
seq:
  %oa = inttoptr i64 %av to ptr
  %ob = inttoptr i64 %bv to ptr
  %alen = load i64, ptr %oa
  %blen = load i64, ptr %ob
  %aelems = call ptr @seq_elems(ptr %oa, i64 %at)
  %belems = call ptr @seq_elems(ptr %ob, i64 %bt)
  %leneq = icmp eq i64 %alen, %blen
  br i1 %leneq, label %sloop, label %no
sloop:
  %si = phi i64 [0, %seq], [%sni, %sbody]
  %sdone = icmp sge i64 %si, %alen
  br i1 %sdone, label %yes, label %sbody
sbody:
  %soff = mul i64 %si, 16
  %sap = getelementptr i8, ptr %aelems, i64 %soff
  %sbp = getelementptr i8, ptr %belems, i64 %soff
  %seq2 = call i1 @deep_eq(ptr %sap, ptr %sbp)
  %sni = add i64 %si, 1
  br i1 %seq2, label %sloop, label %no
yes:
  ret i1 true
no:
  ret i1 false
}
define internal double @to_double(i64 %v, i64 %t) {
entry:
  %isfloat = icmp eq i64 %t, 3
  br i1 %isfloat, label %float, label %int
float:
  %f = bitcast i64 %v to double
  ret double %f
int:
  %d = sitofp i64 %v to double
  ret double %d
}
define internal void @push_float_result(double %x) {
entry:
  %abs = call double @llvm.fabs.f64(double %x)
  %finite = fcmp ult double %abs, 0x7FF0000000000000
  br i1 %finite, label %ok, label %void
ok:
  %bits = bitcast double %x to i64
  call void @push(i64 %bits, i64 3)
  ret void
void:
  call void @push(i64 0, i64 0)
  ret void
}
define internal void @arith_cell(i64 %op) {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %bt = extractvalue %Cell %b, 1
  %av = extractvalue %Cell %a, 0
  %at = extractvalue %Cell %a, 1
  %iscompare = icmp eq i64 %op, 2
  %iscompare2 = icmp eq i64 %op, 4
  %iscompare3 = icmp eq i64 %op, 6
  %iscompare4 = icmp eq i64 %op, 7
  %compare0 = or i1 %iscompare, %iscompare2
  %compare1 = or i1 %compare0, %iscompare3
  %compare = or i1 %compare1, %iscompare4
  %avoid = icmp eq i64 %at, 0
  br i1 %avoid, label %avoidcase, label %checkbvoid
avoidcase:
  %bfn8v = icmp eq i64 %bt, 8
  %bfn9v = icmp eq i64 %bt, 9
  %bfnv = or i1 %bfn8v, %bfn9v
  %avoidvoid = or i1 %compare, %bfnv
  br i1 %avoidvoid, label %void, label %pushb
pushb:
  call void @push(i64 %bv, i64 %bt)
  ret void
checkbvoid:
  %bvoid = icmp eq i64 %bt, 0
  br i1 %bvoid, label %bvoidcase, label %present
bvoidcase:
  %afn8v = icmp eq i64 %at, 8
  %afn9v = icmp eq i64 %at, 9
  %afnv = or i1 %afn8v, %afn9v
  %bvoidvoid = or i1 %compare, %afnv
  br i1 %bvoidvoid, label %void, label %pusha
pusha:
  call void @push(i64 %av, i64 %at)
  ret void
present:
  %afn8 = icmp eq i64 %at, 8
  %afn9 = icmp eq i64 %at, 9
  %afn = or i1 %afn8, %afn9
  %bfn8 = icmp eq i64 %bt, 8
  %bfn9 = icmp eq i64 %bt, 9
  %bfn = or i1 %bfn8, %bfn9
  %anyfn = or i1 %afn, %bfn
  br i1 %anyfn, label %fncase, label %numericcheck
fncase:
  %eqop4 = icmp eq i64 %op, 4
  %eqop7 = icmp eq i64 %op, 7
  %eqop = or i1 %eqop4, %eqop7
  br i1 %eqop, label %fneq, label %fnarith
fnarith:
  %ordop2 = icmp eq i64 %op, 2
  %ordop6 = icmp eq i64 %op, 6
  %ordop = or i1 %ordop2, %ordop6
  br i1 %ordop, label %void, label %fnsurvive
fnsurvive:
  %bothfn = and i1 %afn, %bfn
  br i1 %bothfn, label %void, label %fnone
fnone:
  br i1 %afn, label %pushb, label %pusha
fneq:
  %bothaddr = and i1 %afn9, %bfn9
  br i1 %bothaddr, label %deep, label %fneqcheck
fneqcheck:
  %isdeq = icmp eq i64 %op, 7
  br i1 %isdeq, label %zero, label %fneqfn
fneqfn:
  %bothfn2 = and i1 %afn8, %bfn8
  %sameobj = icmp eq i64 %av, %bv
  %fneqv = and i1 %bothfn2, %sameobj
  %fneqvi = zext i1 %fneqv to i64
  call void @push(i64 %fneqvi, i64 1)
  ret void
numericcheck:
  %anum = icmp eq i64 %at, 1
  %anum2 = icmp eq i64 %at, 3
  %anum3 = icmp eq i64 %at, 5
  %anum01 = or i1 %anum, %anum2
  %a_numeric = or i1 %anum01, %anum3
  %bnum = icmp eq i64 %bt, 1
  %bnum2 = icmp eq i64 %bt, 3
  %bnum3 = icmp eq i64 %bt, 5
  %bnum01 = or i1 %bnum, %bnum2
  %b_numeric = or i1 %bnum01, %bnum3
  %numeric = and i1 %a_numeric, %b_numeric
  br i1 %numeric, label %numericcase, label %nonnum
numericcase:
  %afloat = icmp eq i64 %at, 3
  %bfloat = icmp eq i64 %bt, 3
  %anyfloat = or i1 %afloat, %bfloat
  br i1 %anyfloat, label %floatcase, label %intcase
floatcase:
  %fa = call double @to_double(i64 %av, i64 %at)
  %fb = call double @to_double(i64 %bv, i64 %bt)
  switch i64 %op, label %void [
    i64 0, label %fadd
    i64 1, label %fsub
    i64 3, label %fmul
    i64 5, label %fdiv
    i64 8, label %fmod
    i64 2, label %flt
    i64 6, label %fle
    i64 4, label %feq
    i64 7, label %fdeq
  ]
fadd:
  %fsum = fadd double %fa, %fb
  call void @push_float_result(double %fsum)
  ret void
fsub:
  %fdiff = fsub double %fa, %fb
  call void @push_float_result(double %fdiff)
  ret void
fmul:
  %fprod = fmul double %fa, %fb
  call void @push_float_result(double %fprod)
  ret void
fdiv:
  %fbzero = fcmp oeq double %fb, 0.000000e+00
  br i1 %fbzero, label %void, label %dodiv
dodiv:
  %fquot = fdiv double %fa, %fb
  call void @push_float_result(double %fquot)
  ret void
fmod:
  %fbzero2 = fcmp oeq double %fb, 0.000000e+00
  br i1 %fbzero2, label %void, label %domod
domod:
  %frem = frem double %fa, %fb
  call void @push_float_result(double %frem)
  ret void
flt:
  %fltb = fcmp olt double %fa, %fb
  %fltv = zext i1 %fltb to i64
  call void @push(i64 %fltv, i64 1)
  ret void
fle:
  %fleb = fcmp ole double %fa, %fb
  %flev = zext i1 %fleb to i64
  call void @push(i64 %flev, i64 1)
  ret void
feq:
  %feqb = fcmp oeq double %fa, %fb
  %feqv = zext i1 %feqb to i64
  call void @push(i64 %feqv, i64 1)
  ret void
fdeq:
  %bothfloat = and i1 %afloat, %bfloat
  br i1 %bothfloat, label %feq, label %zero
intcase:
  switch i64 %op, label %void [
    i64 0, label %iadd
    i64 1, label %isub
    i64 3, label %imul
    i64 5, label %idiv
    i64 8, label %imod
    i64 2, label %iorder
    i64 6, label %iorder
    i64 4, label %ieq
    i64 7, label %ideq
  ]
iadd:
  %isum = add i64 %av, %bv
  br label %birth
isub:
  %idiff = sub i64 %av, %bv
  br label %birth
imul:
  %iprod = mul i64 %av, %bv
  br label %birth
idiv:
  %bzero = icmp eq i64 %bv, 0
  br i1 %bzero, label %void, label %idivcheck
idivcheck:
  %bneg = icmp eq i64 %bv, -1
  %amin = icmp eq i64 %av, -9223372036854775808
  %baddiv = and i1 %bneg, %amin
  br i1 %baddiv, label %void, label %doidiv
doidiv:
  %iquot = sdiv i64 %av, %bv
  br label %birth
imod:
  %bzero2 = icmp eq i64 %bv, 0
  br i1 %bzero2, label %void, label %imodcheck
imodcheck:
  %bneg2 = icmp eq i64 %bv, -1
  %amin2 = icmp eq i64 %av, -9223372036854775808
  %badmod = and i1 %bneg2, %amin2
  br i1 %badmod, label %modzero, label %doimod
modzero:
  br label %birth
doimod:
  %irem = srem i64 %av, %bv
  br label %birth
birth:
  %result = phi i64 [%isum, %iadd], [%idiff, %isub], [%iprod, %imul], [%iquot, %doidiv], [0, %modzero], [%irem, %doimod]
  %achar = icmp eq i64 %at, 5
  %bchar = icmp eq i64 %bt, 5
  %onechar = xor i1 %achar, %bchar
  %isadd = icmp eq i64 %op, 0
  %issub = icmp eq i64 %op, 1
  %shift = or i1 %isadd, %issub
  %charbirth = and i1 %onechar, %shift
  br i1 %charbirth, label %charresult, label %intresult
charresult:
  %valid = call i1 @char_valid(i64 %result)
  br i1 %valid, label %pushchar, label %void
pushchar:
  call void @push(i64 %result, i64 5)
  ret void
intresult:
  call void @push(i64 %result, i64 1)
  ret void
iorder:
  %islt = icmp eq i64 %op, 2
  %ltb = icmp slt i64 %av, %bv
  %leb = icmp sle i64 %av, %bv
  %ordb = select i1 %islt, i1 %ltb, i1 %leb
  %ordv = zext i1 %ordb to i64
  call void @push(i64 %ordv, i64 1)
  ret void
ieq:
  %ieqb = icmp eq i64 %av, %bv
  %ieqv = zext i1 %ieqb to i64
  call void @push(i64 %ieqv, i64 1)
  ret void
ideq:
  %sametag2 = icmp eq i64 %at, %bt
  %sameval = icmp eq i64 %av, %bv
  %ideqb = and i1 %sametag2, %sameval
  %ideqv = zext i1 %ideqb to i64
  call void @push(i64 %ideqv, i64 1)
  ret void
nonnum:
  switch i64 %op, label %void [
    i64 7, label %deep
    i64 4, label %identity
    i64 2, label %strorder
    i64 6, label %strorder
  ]
deep:
  %aptr = alloca %Cell
  %bptr = alloca %Cell
  store %Cell %a, ptr %aptr
  store %Cell %b, ptr %bptr
  %deq = call i1 @deep_eq(ptr %aptr, ptr %bptr)
  %deqv = zext i1 %deq to i64
  call void @push(i64 %deqv, i64 1)
  ret void
identity:
  ; The scalar seat of = (eq-scalar-seat): a present
  ; non-scalar side answers 0, so the witness is !_;
  ; a place (tag 10) beside a place compares by address.
  %aplace = icmp eq i64 %at, 10
  %bplace = icmp eq i64 %bt, 10
  %bothplace = and i1 %aplace, %bplace
  %sameaddr = icmp eq i64 %av, %bv
  %identb = and i1 %bothplace, %sameaddr
  %identv = zext i1 %identb to i64
  call void @push(i64 %identv, i64 1)
  ret void
strorder:
  %astr2 = call i1 @is_strlike(i64 %av, i64 %at)
  %bstr2 = call i1 @is_strlike(i64 %bv, i64 %bt)
  %bothstr2 = and i1 %astr2, %bstr2
  br i1 %bothstr2, label %strordgo, label %void
strordgo:
  %oa2 = inttoptr i64 %av to ptr
  %ob2 = inttoptr i64 %bv to ptr
  %cmp2 = call i64 @str_cmp(ptr %oa2, ptr %ob2, i64 %at, i64 %bt)
  %islt2 = icmp eq i64 %op, 2
  %sltb = icmp slt i64 %cmp2, 0
  %sleb = icmp sle i64 %cmp2, 0
  %sordb = select i1 %islt2, i1 %sltb, i1 %sleb
  %sordv = zext i1 %sordb to i64
  call void @push(i64 %sordv, i64 1)
  ret void
zero:
  call void @push(i64 0, i64 1)
  ret void
void:
  call void @push(i64 0, i64 0)
  ret void
}
define internal void @add_int() {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %av = extractvalue %Cell %a, 0
  %r = add i64 %av, %bv
  call void @push(i64 %r, i64 1)
  ret void
}
define internal void @sub_int() {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %av = extractvalue %Cell %a, 0
  %r = sub i64 %av, %bv
  call void @push(i64 %r, i64 1)
  ret void
}
define internal void @mul_int() {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %av = extractvalue %Cell %a, 0
  %r = mul i64 %av, %bv
  call void @push(i64 %r, i64 1)
  ret void
}
define internal void @div_int() {
entry:
  call void @arith_cell(i64 5)
  ret void
}
define internal void @mod_int() {
entry:
  call void @arith_cell(i64 8)
  ret void
}
define internal void @lt_int() {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %av = extractvalue %Cell %a, 0
  %ltb = icmp slt i64 %av, %bv
  %r = zext i1 %ltb to i64
  call void @push(i64 %r, i64 1)
  ret void
}
define internal void @le_int() {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %av = extractvalue %Cell %a, 0
  %leb = icmp sle i64 %av, %bv
  %r = zext i1 %leb to i64
  call void @push(i64 %r, i64 1)
  ret void
}
define internal void @eq_int() {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %av = extractvalue %Cell %a, 0
  %eqb = icmp eq i64 %av, %bv
  %r = zext i1 %eqb to i64
  call void @push(i64 %r, i64 1)
  ret void
}
define internal void @add_float() {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %av = extractvalue %Cell %a, 0
  %fa = bitcast i64 %av to double
  %fb = bitcast i64 %bv to double
  %r = fadd double %fa, %fb
  call void @push_float_result(double %r)
  ret void
}
define internal void @sub_float() {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %av = extractvalue %Cell %a, 0
  %fa = bitcast i64 %av to double
  %fb = bitcast i64 %bv to double
  %r = fsub double %fa, %fb
  call void @push_float_result(double %r)
  ret void
}
define internal void @mul_float() {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %av = extractvalue %Cell %a, 0
  %fa = bitcast i64 %av to double
  %fb = bitcast i64 %bv to double
  %r = fmul double %fa, %fb
  call void @push_float_result(double %r)
  ret void
}
define internal void @div_float() {
entry:
  call void @arith_cell(i64 5)
  ret void
}
define internal void @mod_float() {
entry:
  call void @arith_cell(i64 8)
  ret void
}
define internal void @lt_float() {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %av = extractvalue %Cell %a, 0
  %fa = bitcast i64 %av to double
  %fb = bitcast i64 %bv to double
  %ltb = fcmp olt double %fa, %fb
  %r = zext i1 %ltb to i64
  call void @push(i64 %r, i64 1)
  ret void
}
define internal void @le_float() {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %av = extractvalue %Cell %a, 0
  %fa = bitcast i64 %av to double
  %fb = bitcast i64 %bv to double
  %leb = fcmp ole double %fa, %fb
  %r = zext i1 %leb to i64
  call void @push(i64 %r, i64 1)
  ret void
}
define internal void @eq_float() {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %av = extractvalue %Cell %a, 0
  %fa = bitcast i64 %av to double
  %fb = bitcast i64 %bv to double
  %eqb = fcmp oeq double %fa, %fb
  %r = zext i1 %eqb to i64
  call void @push(i64 %r, i64 1)
  ret void
}
define internal void @pick_cell(i64 %depth) {
entry:
  %c = call %Cell @stack_at(i64 %depth)
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  call void @push(i64 %v, i64 %t)
  ret void
}
define internal void @slide_cell(i64 %n) {
entry:
  %c = call %Cell @pop()
  %spv = load i64, ptr @sp
  %nsp = sub i64 %spv, %n
  store i64 %nsp, ptr @sp
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  call void @push(i64 %v, i64 %t)
  ret void
}
define internal void @present_cell() {
entry:
  %c = call %Cell @pop()
  %t = extractvalue %Cell %c, 1
  %p = icmp ne i64 %t, 0
  %r = zext i1 %p to i64
  call void @push(i64 %r, i64 1)
  ret void
}

; stdin region (ask wiring, 2026-12-24): standard input
; bound at place 0x10000000, FileStream region protocol
; (word 0 length, words 1.. code points), loaded lazily
; on the first place read. Caps 262144 bytes / 65536
; code points; past either, exit 98 (named refusal, no
; truncated region). Invalid UTF-8 answers U+FFFD.
define internal i64 @stdin_ensure() {
entry:
  %bcp = alloca i64
  %wcp = alloca i64
  %bip = alloca i64
  %needp = alloca i64
  %cpp = alloca i64
  %minp = alloca i64
  %emitp = alloca i64
  %scratch = alloca i8
  %state = load i64, ptr @stdin_state
  %loaded = icmp ne i64 %state, 0
  br i1 %loaded, label %retstate, label %init
retstate:
  ret i64 %state
init:
  store i64 0, ptr %bcp
  br label %read
read:
  %bc = load i64, ptr %bcp
  %full = icmp sge i64 %bc, 262144
  br i1 %full, label %fullread, label %read1
read1:
  %buf = getelementptr [262144 x i8], ptr @stdin_bytes, i64 0, i64 %bc
  %rem = sub i64 262144, %bc
  %n = call i64 @read(i32 0, ptr %buf, i64 %rem)
  %eof = icmp eq i64 %n, 0
  br i1 %eof, label %decode, label %readcheck
readcheck:
  %neg = icmp slt i64 %n, 0
  br i1 %neg, label %readerr, label %readadd
readadd:
  %nbc = add i64 %bc, %n
  store i64 %nbc, ptr %bcp
  br label %read
readerr:
  %eintr = icmp eq i64 %n, -4
  br i1 %eintr, label %read, label %failed
fullread:
  %fn = call i64 @read(i32 0, ptr %scratch, i64 1)
  %feof = icmp eq i64 %fn, 0
  br i1 %feof, label %decode, label %fullcheck
fullcheck:
  %fneg = icmp slt i64 %fn, 0
  br i1 %fneg, label %fullerr, label %overflow
fullerr:
  %feintr = icmp eq i64 %fn, -4
  br i1 %feintr, label %fullread, label %failed
failed:
  store i64 2, ptr @stdin_state
  ret i64 2
overflow:
  call void @exit(i32 98)
  unreachable
decode:
  store i64 0, ptr %wcp
  store i64 0, ptr %bip
  store i64 0, ptr %needp
  store i64 0, ptr %cpp
  store i64 0, ptr %minp
  br label %loop
loop:
  %bi = load i64, ptr %bip
  %bc2 = load i64, ptr %bcp
  %done = icmp sge i64 %bi, %bc2
  br i1 %done, label %end, label %byte
byte:
  %bp = getelementptr [262144 x i8], ptr @stdin_bytes, i64 0, i64 %bi
  %b8 = load i8, ptr %bp
  %b = zext i8 %b8 to i64
  %nbi = add i64 %bi, 1
  store i64 %nbi, ptr %bip
  %need = load i64, ptr %needp
  %incont = icmp ne i64 %need, 0
  br i1 %incont, label %cont, label %lead
lead:
  %ascii = icmp ult i64 %b, 128
  br i1 %ascii, label %emitascii, label %leadcheck
emitascii:
  store i64 %b, ptr %emitp
  br label %emit
leadcheck:
  %low = icmp ult i64 %b, 194
  br i1 %low, label %emitfffd, label %lead2check
lead2check:
  %is2 = icmp ult i64 %b, 224
  br i1 %is2, label %lead2, label %lead3check
lead2:
  %cp2 = and i64 %b, 31
  store i64 %cp2, ptr %cpp
  store i64 1, ptr %needp
  store i64 128, ptr %minp
  br label %loop
lead3check:
  %is3 = icmp ult i64 %b, 240
  br i1 %is3, label %lead3, label %lead4check
lead3:
  %cp3 = and i64 %b, 15
  store i64 %cp3, ptr %cpp
  store i64 2, ptr %needp
  store i64 2048, ptr %minp
  br label %loop
lead4check:
  %is4 = icmp ult i64 %b, 245
  br i1 %is4, label %lead4, label %emitfffd
lead4:
  %cp4 = and i64 %b, 7
  store i64 %cp4, ptr %cpp
  store i64 3, ptr %needp
  store i64 65536, ptr %minp
  br label %loop
cont:
  %tag = and i64 %b, 192
  %istag = icmp eq i64 %tag, 128
  br i1 %istag, label %contok, label %badcont
badcont:
  store i64 0, ptr %needp
  %bi2 = load i64, ptr %bip
  %back = sub i64 %bi2, 1
  store i64 %back, ptr %bip
  br label %emitfffd
contok:
  %cp = load i64, ptr %cpp
  %shifted = shl i64 %cp, 6
  %bits = and i64 %b, 63
  %ncp = or i64 %shifted, %bits
  store i64 %ncp, ptr %cpp
  %need2 = load i64, ptr %needp
  %nneed = sub i64 %need2, 1
  store i64 %nneed, ptr %needp
  %more = icmp ne i64 %nneed, 0
  br i1 %more, label %loop, label %validate
validate:
  %min = load i64, ptr %minp
  %overlong = icmp ult i64 %ncp, %min
  br i1 %overlong, label %emitfffd, label %surrcheck
surrcheck:
  %surrlo = icmp ult i64 %ncp, 55296
  br i1 %surrlo, label %emitcp, label %surrhi
surrhi:
  %surr = icmp ult i64 %ncp, 57344
  br i1 %surr, label %emitfffd, label %maxcheck
maxcheck:
  %toobig = icmp ugt i64 %ncp, 1114111
  br i1 %toobig, label %emitfffd, label %emitcp
emitcp:
  store i64 %ncp, ptr %emitp
  br label %emit
emitfffd:
  store i64 65533, ptr %emitp
  br label %emit
emit:
  %wc = load i64, ptr %wcp
  %cap = icmp sge i64 %wc, 65536
  br i1 %cap, label %overflow, label %emitstore
emitstore:
  %slot = add i64 %wc, 1
  %wp = getelementptr [65537 x i64], ptr @stdin_words, i64 0, i64 %slot
  %ev = load i64, ptr %emitp
  store i64 %ev, ptr %wp
  %nwc = add i64 %wc, 1
  store i64 %nwc, ptr %wcp
  br label %loop
end:
  %need3 = load i64, ptr %needp
  %pending = icmp ne i64 %need3, 0
  br i1 %pending, label %endfffd, label %finish
endfffd:
  %wc2 = load i64, ptr %wcp
  %cap2 = icmp sge i64 %wc2, 65536
  br i1 %cap2, label %overflow, label %endstore
endstore:
  %slot2 = add i64 %wc2, 1
  %wp2 = getelementptr [65537 x i64], ptr @stdin_words, i64 0, i64 %slot2
  store i64 65533, ptr %wp2
  %nwc2 = add i64 %wc2, 1
  store i64 %nwc2, ptr %wcp
  br label %finish
finish:
  %len = load i64, ptr %wcp
  store i64 %len, ptr @stdin_len
  %lenp = getelementptr [65537 x i64], ptr @stdin_words, i64 0, i64 0
  store i64 %len, ptr %lenp
  store i64 1, ptr @stdin_state
  ret i64 1
}
define internal %Cell @stdin_word(i64 %at) {
entry:
  %off = sub i64 %at, 268435456
  %neg = icmp slt i64 %off, 0
  br i1 %neg, label %void, label %aligncheck
aligncheck:
  %rem = and i64 %off, 7
  %aligned = icmp eq i64 %rem, 0
  br i1 %aligned, label %ensure, label %void
ensure:
  %state = call i64 @stdin_ensure()
  %stands = icmp eq i64 %state, 1
  br i1 %stands, label %range, label %void
range:
  %index = lshr i64 %off, 3
  %len = load i64, ptr @stdin_len
  %in = icmp ule i64 %index, %len
  br i1 %in, label %have, label %void
have:
  %wp = getelementptr [65537 x i64], ptr @stdin_words, i64 0, i64 %index
  %w = load i64, ptr %wp
  %c0 = insertvalue %Cell undef, i64 %w, 0
  %c = insertvalue %Cell %c0, i64 1, 1
  ret %Cell %c
void:
  %v0 = insertvalue %Cell undef, i64 0, 0
  %v = insertvalue %Cell %v0, i64 0, 1
  ret %Cell %v
}
define internal void @get_cell() {
entry:
  %idxc = call %Cell @pop()
  %lc = call %Cell @pop()
  %idx = extractvalue %Cell %idxc, 0
  %it = extractvalue %Cell %idxc, 1
  %addr = extractvalue %Cell %lc, 0
  %lt = extractvalue %Cell %lc, 1
  %isint = icmp eq i64 %it, 1
  br i1 %isint, label %dispatch, label %void
dispatch:
  switch i64 %lt, label %void [
    i64 2, label %seq
    i64 4, label %seq
    i64 11, label %seq
    i64 6, label %struct
    i64 7, label %range
    i64 1, label %scalar
    i64 3, label %scalar
    i64 5, label %scalar
    i64 9, label %scalar
    i64 10, label %place
  ]
place:
  %pneg = icmp slt i64 %idx, 0
  br i1 %pneg, label %void, label %placehave
placehave:
  %poff = mul i64 %idx, 8
  %pat = add i64 %addr, %poff
  %pc = call %Cell @stdin_word(i64 %pat)
  call void @push_cell(%Cell %pc)
  ret void
seq:
  %obj = inttoptr i64 %addr to ptr
  %len = load i64, ptr %obj
  %neg = icmp slt i64 %idx, 0
  %norm = add i64 %len, %idx
  %at = select i1 %neg, i64 %norm, i64 %idx
  %ge0 = icmp sge i64 %at, 0
  %inrange = icmp slt i64 %at, %len
  %ok = and i1 %ge0, %inrange
  br i1 %ok, label %have, label %void
have:
  %c = call %Cell @seq_cell(ptr %obj, i64 %lt, i64 %at)
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  call void @push(i64 %v, i64 %t)
  ret void
struct:
  %sobj = inttoptr i64 %addr to ptr
  %slen = load i64, ptr %sobj
  %sneg = icmp slt i64 %idx, 0
  %snorm = add i64 %slen, %idx
  %sat = select i1 %sneg, i64 %snorm, i64 %idx
  %sge0 = icmp sge i64 %sat, 0
  %sinrange = icmp slt i64 %sat, %slen
  %sok = and i1 %sge0, %sinrange
  br i1 %sok, label %shave, label %void
shave:
  %soff0 = mul i64 %sat, 16
  %soff = add i64 %soff0, 16
  %spairp = getelementptr i8, ptr %sobj, i64 %soff
  %spairc = load %Cell, ptr %spairp
  %spairv = extractvalue %Cell %spairc, 0
  %spair = inttoptr i64 %spairv to ptr
  %svalp = getelementptr i8, ptr %spair, i64 32
  %svalc = load %Cell, ptr %svalp
  %svalv = extractvalue %Cell %svalc, 0
  %svalt = extractvalue %Cell %svalc, 1
  call void @push(i64 %svalv, i64 %svalt)
  ret void
range:
  %robj = inttoptr i64 %addr to ptr
  %term = call %Cell @range_term_at(ptr %robj, i64 %idx)
  %tv = extractvalue %Cell %term, 0
  %tt = extractvalue %Cell %term, 1
  call void @push(i64 %tv, i64 %tt)
  ret void
scalar:
  %is0 = icmp eq i64 %idx, 0
  %isneg1 = icmp eq i64 %idx, -1
  %self = or i1 %is0, %isneg1
  br i1 %self, label %pushself, label %void
pushself:
  call void @push(i64 %addr, i64 %lt)
  ret void
void:
  call void @push(i64 0, i64 0)
  ret void
}
define internal void @getfield_cell(i64 %id) {
entry:
  %c = call %Cell @pop()
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  %isstruct = icmp eq i64 %t, 6
  br i1 %isstruct, label %scan, label %void
scan:
  %obj = inttoptr i64 %v to ptr
  %len = load i64, ptr %obj
  br label %loop
loop:
  %i = phi i64 [0, %scan], [%ni, %next]
  %done = icmp sge i64 %i, %len
  br i1 %done, label %void, label %body
body:
  %off0 = mul i64 %i, 16
  %off = add i64 %off0, 16
  %pairp = getelementptr i8, ptr %obj, i64 %off
  %pairc = load %Cell, ptr %pairp
  %pairv = extractvalue %Cell %pairc, 0
  %pair = inttoptr i64 %pairv to ptr
  %idp = getelementptr i8, ptr %pair, i64 16
  %idc = load %Cell, ptr %idp
  %idv = extractvalue %Cell %idc, 0
  %match = icmp eq i64 %idv, %id
  br i1 %match, label %found, label %next
found:
  %valp = getelementptr i8, ptr %pair, i64 32
  %valc = load %Cell, ptr %valp
  %valv = extractvalue %Cell %valc, 0
  %valt = extractvalue %Cell %valc, 1
  call void @push(i64 %valv, i64 %valt)
  ret void
next:
  %ni = add i64 %i, 1
  br label %loop
void:
  call void @push(i64 0, i64 0)
  ret void
}
define internal void @getfield_slot_cell(i64 %index) {
entry:
  %c = call %Cell @pop()
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  %isstruct = icmp eq i64 %t, 6
  br i1 %isstruct, label %slot, label %void
slot:
  %obj = inttoptr i64 %v to ptr
  %off0 = mul i64 %index, 16
  %off = add i64 %off0, 16
  %pairp = getelementptr i8, ptr %obj, i64 %off
  %pairc = load %Cell, ptr %pairp
  %pairv = extractvalue %Cell %pairc, 0
  %pair = inttoptr i64 %pairv to ptr
  %valp = getelementptr i8, ptr %pair, i64 32
  %valc = load %Cell, ptr %valp
  %valv = extractvalue %Cell %valc, 0
  %valt = extractvalue %Cell %valc, 1
  call void @push(i64 %valv, i64 %valt)
  ret void
void:
  call void @push(i64 0, i64 0)
  ret void
}
define internal void @pget_cell(i64 %packed) {
entry:
  %top = call %Cell @peek()
  %topt = extractvalue %Cell %top, 1
  %isstruct = icmp eq i64 %topt, 6
  br i1 %isstruct, label %field, label %pos
field:
  %id = and i64 %packed, 1048575
  call void @getfield_cell(i64 %id)
  ret void
pos:
  %idx = lshr i64 %packed, 20
  call void @push(i64 %idx, i64 1)
  call void @get_cell()
  ret void
}
define internal ptr @range_desc(i64 %start, i64 %op, i64 %param, i64 %end, i64 %has, i64 %elem) {
entry:
  %obj = call ptr @alloc(i64 56)
  store i64 6, ptr %obj
  %p1 = getelementptr i8, ptr %obj, i64 8
  store i64 %start, ptr %p1
  %p2 = getelementptr i8, ptr %obj, i64 16
  store i64 %op, ptr %p2
  %p3 = getelementptr i8, ptr %obj, i64 24
  store i64 %param, ptr %p3
  %p4 = getelementptr i8, ptr %obj, i64 32
  store i64 %end, ptr %p4
  %p5 = getelementptr i8, ptr %obj, i64 40
  store i64 %has, ptr %p5
  %p6 = getelementptr i8, ptr %obj, i64 48
  store i64 %elem, ptr %p6
  ret ptr %obj
}
define internal void @range_new(i64 %op) {
entry:
  %r = call %Cell @pop()
  %l = call %Cell @pop()
  %rv = extractvalue %Cell %r, 0
  %rt = extractvalue %Cell %r, 1
  %lv = extractvalue %Cell %l, 0
  %lt = extractvalue %Cell %l, 1
  %lvoid = icmp eq i64 %lt, 0
  br i1 %lvoid, label %void, label %checkr
checkr:
  %rvoid = icmp eq i64 %rt, 0
  br i1 %rvoid, label %rvoidcase, label %code
; A written !_ end/step seat voids the whole range
; (range-end-void).
rvoidcase:
  br label %void
code:
  %rint = icmp eq i64 %rt, 1
  %rchar = icmp eq i64 %rt, 5
  %rcode = or i1 %rint, %rchar
  br i1 %rcode, label %leftkind, label %void
leftkind:
  %lisrange2 = icmp eq i64 %lt, 7
  br i1 %lisrange2, label %copy, label %newdesc
copy:
  %src = inttoptr i64 %lv to ptr
  %dst = call ptr @alloc(i64 56)
  br label %copyloop
copyloop:
  %i = phi i64 [0, %copy], [%ni, %copybody]
  %done = icmp sge i64 %i, 7
  br i1 %done, label %copied, label %copybody
copybody:
  %off = mul i64 %i, 8
  %sp = getelementptr i8, ptr %src, i64 %off
  %sv = load i64, ptr %sp
  %dp = getelementptr i8, ptr %dst, i64 %off
  store i64 %sv, ptr %dp
  %ni = add i64 %i, 1
  br label %copyloop
copied:
  %isunit2 = icmp eq i64 %op, 0
  br i1 %isunit2, label %cap, label %restep
cap:
  %endp = getelementptr i8, ptr %dst, i64 32
  store i64 %rv, ptr %endp
  %hasp = getelementptr i8, ptr %dst, i64 40
  store i64 1, ptr %hasp
  br label %pushdesc
restep:
  %opp = getelementptr i8, ptr %dst, i64 16
  store i64 %op, ptr %opp
  %parp = getelementptr i8, ptr %dst, i64 24
  store i64 %rv, ptr %parp
  br label %pushdesc
pushdesc:
  %daddr = ptrtoint ptr %dst to i64
  call void @push(i64 %daddr, i64 7)
  ret void
newdesc:
  %lchar2 = icmp eq i64 %lt, 5
  %lint2 = icmp eq i64 %lt, 1
  %lcode2 = or i1 %lchar2, %lint2
  br i1 %lcode2, label %newmake, label %void
newmake:
  %elem2 = select i1 %lchar2, i64 1, i64 0
  %isunit3 = icmp eq i64 %op, 0
  %param = select i1 %isunit3, i64 1, i64 %rv
  %end = select i1 %isunit3, i64 %rv, i64 0
  %has = select i1 %isunit3, i64 1, i64 0
  %nobj = call ptr @range_desc(i64 %lv, i64 %op, i64 %param, i64 %end, i64 %has, i64 %elem2)
  %naddr = ptrtoint ptr %nobj to i64
  call void @push(i64 %naddr, i64 7)
  ret void
void:
  call void @push(i64 0, i64 0)
  ret void
}
define internal %Cell @slice_elem(i64 %tv, i64 %tt, ptr %terms, i64 %idx) {
entry:
  switch i64 %tt, label %scalar [
    i64 2, label %seq
    i64 4, label %seq
    i64 11, label %seq
    i64 6, label %seq
    i64 7, label %range
  ]
seq:
  %obj = inttoptr i64 %tv to ptr
  %c = call %Cell @seq_cell(ptr %obj, i64 %tt, i64 %idx)
  ret %Cell %c
range:
  %toff = mul i64 %idx, 8
  %tp = getelementptr i8, ptr %terms, i64 %toff
  %term = load i64, ptr %tp
  %robj = inttoptr i64 %tv to ptr
  %elemp = getelementptr i8, ptr %robj, i64 48
  %elem = load i64, ptr %elemp
  %ischar = icmp eq i64 %elem, 1
  %tag = select i1 %ischar, i64 5, i64 1
  %c0 = insertvalue %Cell undef, i64 %term, 0
  %c2 = insertvalue %Cell %c0, i64 %tag, 1
  ret %Cell %c2
scalar:
  %c1 = insertvalue %Cell undef, i64 %tv, 0
  %c3 = insertvalue %Cell %c1, i64 %tt, 1
  ret %Cell %c3
}

; collapse1_cell: pattern whole-receive -- a vessel of
; one element binds the element itself (struct element).
define internal void @collapse1_cell() {
entry:
  %c = call %Cell @pop()
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  %t2 = icmp eq i64 %t, 2
  %t4 = icmp eq i64 %t, 4
  %t11 = icmp eq i64 %t, 11
  %ta = or i1 %t2, %t4
  %tb = or i1 %ta, %t11
  br i1 %tb, label %checklen, label %keep
checklen:
  %obj = inttoptr i64 %v to ptr
  %len = load i64, ptr %obj
  %one = icmp eq i64 %len, 1
  br i1 %one, label %take, label %keep
take:
  %elems = call ptr @seq_elems(ptr %obj, i64 %t)
  %elem = load %Cell, ptr %elems
  call void @push_cell(%Cell %elem)
  ret void
keep:
  call void @push_cell(%Cell %c)
  ret void
}
define internal void @rest_cell(i64 %packed) {
entry:
  %idCount = and i64 %packed, 1048575
  %index = lshr i64 %packed, 20
  %vessel = call %Cell @stack_at(i64 %idCount)
  %vt = extractvalue %Cell %vessel, 1
  %isstruct = icmp eq i64 %vt, 6
  br i1 %isstruct, label %struct, label %spread
spread:
  %spv = load i64, ptr @sp
  %nsp = sub i64 %spv, %idCount
  store i64 %nsp, ptr @sp
  call void @push(i64 %index, i64 1)
  call void @slice_cell(i64 2)
  %whole = icmp eq i64 %index, 0
  br i1 %whole, label %collapse, label %spreadret
collapse:
  call void @collapse1_cell()
  ret void
spreadret:
  ret void
struct:
  %vp = extractvalue %Cell %vessel, 0
  %vobj = inttoptr i64 %vp to ptr
  %len = load i64, ptr %vobj
  br label %count
count:
  %i = phi i64 [0, %struct], [%ni, %countnext]
  %kept = phi i64 [0, %struct], [%nkept2, %countnext]
  %done = icmp sge i64 %i, %len
  br i1 %done, label %counted, label %countbody
countbody:
  %fid = call i64 @field_id_at(ptr %vobj, i64 %i)
  %used = call i1 @id_used(i64 %fid, i64 %idCount)
  br label %countnext
countnext:
  %ni = add i64 %i, 1
  %kept1 = add i64 %kept, 1
  %nkept2 = select i1 %used, i64 %kept, i64 %kept1
  br label %count
counted:
  %any = icmp sgt i64 %kept, 0
  br i1 %any, label %build, label %void
void:
  %spv2 = load i64, ptr @sp
  %pop = add i64 %idCount, 1
  %nsp2 = sub i64 %spv2, %pop
  store i64 %nsp2, ptr @sp
  call void @push(i64 0, i64 0)
  ret void
build:
  %np1 = add i64 %kept, 1
  %bytes = mul i64 %np1, 16
  %obj = call ptr @alloc(i64 %bytes)
  store i64 %kept, ptr %obj
  br label %loop
loop:
  %j = phi i64 [0, %build], [%nj, %loopnext]
  %w = phi i64 [0, %build], [%nw, %loopnext]
  %ldone = icmp sge i64 %j, %len
  br i1 %ldone, label %finish, label %loopbody
loopbody:
  %fid2 = call i64 @field_id_at(ptr %vobj, i64 %j)
  %used2 = call i1 @id_used(i64 %fid2, i64 %idCount)
  br i1 %used2, label %loopnext, label %take
take:
  %soff0 = mul i64 %j, 16
  %soff = add i64 %soff0, 16
  %sp2 = getelementptr i8, ptr %vobj, i64 %soff
  %pair = load %Cell, ptr %sp2
  %doff0 = mul i64 %w, 16
  %doff = add i64 %doff0, 16
  %dp = getelementptr i8, ptr %obj, i64 %doff
  store %Cell %pair, ptr %dp
  br label %loopnext
loopnext:
  %nj = add i64 %j, 1
  %w1 = add i64 %w, 1
  %nw = select i1 %used2, i64 %w, i64 %w1
  br label %loop
finish:
  %spv3 = load i64, ptr @sp
  %pop3 = add i64 %idCount, 1
  %nsp3 = sub i64 %spv3, %pop3
  store i64 %nsp3, ptr @sp
  %addr = ptrtoint ptr %obj to i64
  call void @push(i64 %addr, i64 6)
  ret void
}
define internal i64 @field_id_at(ptr %obj, i64 %i) {
entry:
  %off0 = mul i64 %i, 16
  %off = add i64 %off0, 16
  %pp = getelementptr i8, ptr %obj, i64 %off
  %pair = load %Cell, ptr %pp
  %pv = extractvalue %Cell %pair, 0
  %pobj = inttoptr i64 %pv to ptr
  %idp = getelementptr i8, ptr %pobj, i64 16
  %idc = load %Cell, ptr %idp
  %id = extractvalue %Cell %idc, 0
  ret i64 %id
}
define internal i1 @id_used(i64 %fid, i64 %idCount) {
entry:
  br label %loop
loop:
  %i = phi i64 [0, %entry], [%ni, %next]
  %done = icmp sge i64 %i, %idCount
  br i1 %done, label %no, label %body
body:
  %c = call %Cell @stack_at(i64 %i)
  %v = extractvalue %Cell %c, 0
  %eq = icmp eq i64 %v, %fid
  br i1 %eq, label %yes, label %next
next:
  %ni = add i64 %i, 1
  br label %loop
yes:
  ret i1 true
no:
  ret i1 false
}
define internal void @slice_cell(i64 %mode) {
entry:
  %tvp = alloca i64
  %ttp = alloca i64
  %fromp = alloca i64
  %top = alloca i64
  %hasp = alloca i64
  %lenp = alloca i64
  %termsp = alloca ptr
  store ptr null, ptr %termsp
  %ism0 = icmp eq i64 %mode, 0
  br i1 %ism0, label %m0, label %checkm3
m0:
  %toc = call %Cell @pop()
  %fromc = call %Cell @pop()
  %target0 = call %Cell @pop()
  %tov = extractvalue %Cell %toc, 0
  %tot = extractvalue %Cell %toc, 1
  %fromv0 = extractvalue %Cell %fromc, 0
  %fromt0 = extractvalue %Cell %fromc, 1
  %tv0 = extractvalue %Cell %target0, 0
  %tt0 = extractvalue %Cell %target0, 1
  store i64 %tv0, ptr %tvp
  store i64 %tt0, ptr %ttp
  store i64 %fromv0, ptr %fromp
  store i64 %tov, ptr %top
  %has0 = icmp eq i64 %tot, 1
  %hasv0 = zext i1 %has0 to i64
  store i64 %hasv0, ptr %hasp
  %fromok0 = icmp eq i64 %fromt0, 1
  %took0 = icmp eq i64 %tot, 0
  %took1 = or i1 %took0, %has0
  %keysok0 = and i1 %fromok0, %took1
  br i1 %keysok0, label %length, label %void
checkm3:
  %ism3 = icmp eq i64 %mode, 3
  br i1 %ism3, label %m3, label %m124
m3:
  %target3 = call %Cell @pop()
  %tv3 = extractvalue %Cell %target3, 0
  %tt3 = extractvalue %Cell %target3, 1
  store i64 %tv3, ptr %tvp
  store i64 %tt3, ptr %ttp
  store i64 0, ptr %fromp
  store i64 0, ptr %top
  store i64 0, ptr %hasp
  br label %length
m124:
  %fromc2 = call %Cell @pop()
  %target2 = call %Cell @pop()
  %fromv2 = extractvalue %Cell %fromc2, 0
  %fromt2 = extractvalue %Cell %fromc2, 1
  %tv2 = extractvalue %Cell %target2, 0
  %tt2 = extractvalue %Cell %target2, 1
  store i64 %tv2, ptr %tvp
  store i64 %tt2, ptr %ttp
  store i64 %fromv2, ptr %fromp
  store i64 %fromv2, ptr %top
  %ism1 = icmp eq i64 %mode, 1
  %hasv2 = zext i1 %ism1 to i64
  store i64 %hasv2, ptr %hasp
  %fromok2 = icmp eq i64 %fromt2, 1
  br i1 %fromok2, label %length, label %void
length:
  %tt = load i64, ptr %ttp
  %tv = load i64, ptr %tvp
  switch i64 %tt, label %void [
    i64 2, label %seqlen
    i64 4, label %seqlen
    i64 11, label %seqlen
    i64 6, label %seqlen
    i64 7, label %rangelen
    i64 1, label %scalarlen
    i64 3, label %scalarlen
    i64 5, label %scalarlen
    i64 8, label %empty
    i64 10, label %placelen
  ]
placelen:
  %pfrom = load i64, ptr %fromp
  %phas = load i64, ptr %hasp
  %ism3p = icmp eq i64 %mode, 3
  br i1 %ism3p, label %placemat, label %placefrom
placemat:
  call void @push(i64 %tv, i64 10)
  ret void
placefrom:
  %pfromneg = icmp slt i64 %pfrom, 0
  br i1 %pfromneg, label %void, label %placemode
placemode:
  %pshift0 = mul i64 %pfrom, 8
  %pshifted = add i64 %tv, %pshift0
  %ism1p = icmp eq i64 %mode, 1
  br i1 %ism1p, label %placeone, label %placebound
placebound:
  %ism0p = icmp eq i64 %mode, 0
  %phasb = icmp ne i64 %phas, 0
  %bounded = and i1 %ism0p, %phasb
  br i1 %bounded, label %void, label %placeadvance
placeadvance:
  call void @push(i64 %pshifted, i64 10)
  ret void
placeone:
  %pobj = call ptr @alloc(i64 32)
  store i64 1, ptr %pobj
  %pcellp = getelementptr i8, ptr %pobj, i64 16
  store i64 %pshifted, ptr %pcellp
  %ptagp = getelementptr i8, ptr %pobj, i64 24
  store i64 10, ptr %ptagp
  %paddr = ptrtoint ptr %pobj to i64
  call void @push(i64 %paddr, i64 2)
  ret void
seqlen:
  %obj = inttoptr i64 %tv to ptr
  %slen = load i64, ptr %obj
  store i64 %slen, ptr %lenp
  br label %indices
scalarlen:
  %ismode0 = icmp eq i64 %mode, 0
  %isint = icmp eq i64 %tt, 1
  %notmode0 = xor i1 %ismode0, true
  %okscalar = or i1 %isint, %notmode0
  br i1 %okscalar, label %scalarok2, label %void
scalarok2:
  store i64 1, ptr %lenp
  br label %indices
rangelen:
  %from = load i64, ptr %fromp
  %to = load i64, ptr %top
  %has = load i64, ptr %hasp
  %ism1r = icmp eq i64 %mode, 1
  %frombig = icmp sgt i64 %from, 1000000
  %mode1big = and i1 %ism1r, %frombig
  br i1 %mode1big, label %void, label %rangelen2
rangelen2:
  %nohas = icmp eq i64 %has, 0
  %fromneg = icmp slt i64 %from, 0
  %toneg = icmp slt i64 %to, 0
  %full0 = or i1 %nohas, %fromneg
  %full = or i1 %full0, %toneg
  %maxft = icmp sgt i64 %from, %to
  %maxv = select i1 %maxft, i64 %from, i64 %to
  %minv = select i1 %maxft, i64 %to, i64 %from
  %boundv = add i64 %minv, 100000
  %capclamp = icmp sgt i64 %maxv, %boundv
  %capmax = select i1 %capclamp, i64 %boundv, i64 %maxv
  %capneed = add i64 %capmax, 1
  %ism0r = icmp eq i64 %mode, 0
  %fullcap = select i1 %ism0r, i64 100001, i64 100000
  %cap = select i1 %full, i64 %fullcap, i64 %capneed
  %robj = inttoptr i64 %tv to ptr
  %cr = call %Next @range_count(ptr %robj, i64 %cap)
  %rcomplete = extractvalue %Next %cr, 1
  %notcomplete = xor i1 %rcomplete, true
  %cutfull = and i1 %full, %notcomplete
  br i1 %cutfull, label %void, label %rangestore
rangestore:
  %rlen = extractvalue %Next %cr, 0
  store i64 %rlen, ptr %lenp
  %rlen1 = add i64 %rlen, 1
  %tbytes = mul i64 %rlen1, 8
  %terms = call ptr @alloc(i64 %tbytes)
  store ptr %terms, ptr %termsp
  call void @range_store(ptr %robj, ptr %terms, i64 %rlen)
  br label %indices
indices:
  %len = load i64, ptr %lenp
  %from2 = load i64, ptr %fromp
  %to2 = load i64, ptr %top
  %has2 = load i64, ptr %hasp
  %fromneg2 = icmp slt i64 %from2, 0
  %fromnorm = add i64 %len, %from2
  %start = select i1 %fromneg2, i64 %fromnorm, i64 %from2
  %startge0 = icmp sge i64 %start, 0
  %startin = icmp slt i64 %start, %len
  %startok = and i1 %startge0, %startin
  br i1 %startok, label %lastcalc, label %empty
lastcalc:
  %toneg2 = icmp slt i64 %to2, 0
  %tonorm = add i64 %len, %to2
  %toat = select i1 %toneg2, i64 %tonorm, i64 %to2
  %lenm1 = sub i64 %len, 1
  %hasb = icmp ne i64 %has2, 0
  %lastraw = select i1 %hasb, i64 %toat, i64 %lenm1
  %desc = icmp slt i64 %lastraw, %start
  %step = select i1 %desc, i64 -1, i64 1
  %clampdesc = icmp slt i64 %lastraw, 0
  %lastdesc = select i1 %clampdesc, i64 0, i64 %lastraw
  %clampasc = icmp sgt i64 %lastraw, %lenm1
  %lastasc = select i1 %clampasc, i64 %lenm1, i64 %lastraw
  %last = select i1 %desc, i64 %lastdesc, i64 %lastasc
  %span0 = sub i64 %last, %start
  %spanneg = icmp slt i64 %span0, 0
  %spanabs = sub i64 0, %span0
  %span = select i1 %spanneg, i64 %spanabs, i64 %span0
  %count = add i64 %span, 1
  %ttag = load i64, ptr %ttp
  %isrange7 = icmp eq i64 %ttag, 7
  %toobig = icmp sgt i64 %count, 100000
  %rangebig = and i1 %isrange7, %toobig
  br i1 %rangebig, label %void, label %shape0
shape0:
  %isinttag = icmp eq i64 %ttag, 1
  %isfloattag = icmp eq i64 %ttag, 3
  %ischartag = icmp eq i64 %ttag, 5
  %tv2b = load i64, ptr %tvp
  %terms2 = load ptr, ptr %termsp
  %isstruct = icmp eq i64 %ttag, 6
  br i1 %isstruct, label %buildstruct, label %shape
shape:
  %ism1b = icmp eq i64 %mode, 1
  br i1 %ism1b, label %one, label %checksingle
one:
  %isstr = icmp eq i64 %ttag, 4
  br i1 %isstr, label %single, label %checkonebuild
checkonebuild:
  %islist = icmp eq i64 %ttag, 2
  %isrange = icmp eq i64 %ttag, 7
  %buildone = or i1 %islist, %isrange
  br i1 %buildone, label %buildseq, label %single
checksingle:
  %iscount1 = icmp eq i64 %count, 1
  %ism4 = icmp eq i64 %mode, 4
  %ism2 = icmp eq i64 %mode, 2
  %isscalar = or i1 %isinttag, %isfloattag
  %isscalar2 = or i1 %isscalar, %ischartag
  %scalarspread = and i1 %ism2, %isscalar2
  %ism3c = icmp eq i64 %mode, 3
  %islistc = icmp eq i64 %ttag, 2
  %isviewc = icmp eq i64 %ttag, 11
  %matlist = or i1 %islistc, %isviewc
  %matkeep = and i1 %ism3c, %matlist
  %vessel00 = or i1 %ism4, %ism2
  %vessel0 = or i1 %vessel00, %matkeep
  %notscalarspread = xor i1 %scalarspread, true
  %vessel = and i1 %vessel0, %notscalarspread
  %singleok = and i1 %iscount1, %vessel
  %dosingle0 = xor i1 %iscount1, %singleok
  ; Slice seat (2026-12-25): a length-1 mode-0 slice of
  ; a seq/view whose element is itself a vessel keeps
  ; its 段 ([[0 8]] ' 0~ is the one-cell list), as the
  ; evaluator reads it; a scalar element collapses.
  %kelem = call %Cell @slice_elem(i64 %tv2b, i64 %ttag, ptr %terms2, i64 %start)
  %ket = extractvalue %Cell %kelem, 1
  %ke2 = icmp eq i64 %ket, 2
  %ke4 = icmp eq i64 %ket, 4
  %ke6 = icmp eq i64 %ket, 6
  %ke7 = icmp eq i64 %ket, 7
  %ke8 = icmp eq i64 %ket, 8
  %ke9 = icmp eq i64 %ket, 9
  %ke10 = icmp eq i64 %ket, 10
  %ke11 = icmp eq i64 %ket, 11
  %keve0 = or i1 %ke2, %ke4
  %keve1 = or i1 %keve0, %ke6
  %keve2 = or i1 %keve1, %ke7
  %keve3 = or i1 %keve2, %ke8
  %keve4 = or i1 %keve3, %ke9
  %keve5 = or i1 %keve4, %ke10
  %keve = or i1 %keve5, %ke11
  %ism0c = icmp eq i64 %mode, 0
  %ktseq = or i1 %islistc, %isviewc
  %keep0 = and i1 %ism0c, %iscount1
  %keep1 = and i1 %keep0, %ktseq
  %keep = and i1 %keep1, %keve
  %notkeep = xor i1 %keep, true
  %dosingle = and i1 %dosingle0, %notkeep
  br i1 %dosingle, label %single, label %buildseq
single:
  %elem = call %Cell @slice_elem(i64 %tv2b, i64 %ttag, ptr %terms2, i64 %start)
  %ev = extractvalue %Cell %elem, 0
  %et = extractvalue %Cell %elem, 1
  call void @push(i64 %ev, i64 %et)
  ret void
buildstruct:
  %rtag = phi i64 [6, %shape0]
  br label %build
buildseq:
  %ism0b = icmp eq i64 %mode, 0
  %ism2b = icmp eq i64 %mode, 2
  %strmode = or i1 %ism0b, %ism2b
  %strlike = call i1 @is_strlike(i64 %tv2b, i64 %ttag)
  %strtag = and i1 %strmode, %strlike
  %rtag2 = select i1 %strtag, i64 4, i64 2
  br label %checkviewbuild
checkviewbuild:
  %ism3b = icmp eq i64 %mode, 3
  %fwd = icmp eq i64 %step, 1
  %tlist = icmp eq i64 %ttag, 2
  %tstr = icmp eq i64 %ttag, 4
  %tview = icmp eq i64 %ttag, 11
  %tseq0 = or i1 %tlist, %tstr
  %tseq = or i1 %tseq0, %tview
  %notmat = xor i1 %ism3b, true
  %viewok0 = and i1 %notmat, %fwd
  %viewok = and i1 %viewok0, %tseq
  br i1 %viewok, label %viewbuild, label %build
viewbuild:
  %tobj = inttoptr i64 %tv2b to ptr
  br i1 %tview, label %viewofview, label %viewofplain
viewofview:
  %vbp = getelementptr i8, ptr %tobj, i64 8
  %vvbase = load ptr, ptr %vbp
  %vop = getelementptr i8, ptr %tobj, i64 16
  %vvoff0 = load i64, ptr %vop
  %vvoff = add i64 %vvoff0, %start
  br label %mkview
viewofplain:
  br label %mkview
mkview:
  %vbase = phi ptr [%vvbase, %viewofview], [%tobj, %viewofplain]
  %voff = phi i64 [%vvoff, %viewofview], [%start, %viewofplain]
  %vobj = call ptr @view_new(i64 %count, ptr %vbase, i64 %voff, i64 %rtag2)
  %vaddr = ptrtoint ptr %vobj to i64
  call void @push(i64 %vaddr, i64 11)
  ret void
build:
  %resulttag = phi i64 [%rtag, %buildstruct], [%rtag2, %checkviewbuild]
  %count1 = add i64 %count, 1
  %bytes = mul i64 %count1, 16
  %nobj = call ptr @alloc(i64 %bytes)
  store i64 %count, ptr %nobj
  br label %copyloop
copyloop:
  %j = phi i64 [0, %build], [%nj, %copybody]
  %cdone = icmp sge i64 %j, %count
  br i1 %cdone, label %built, label %copybody
copybody:
  %delta = mul i64 %j, %step
  %idx = add i64 %start, %delta
  %celem = call %Cell @slice_elem(i64 %tv2b, i64 %ttag, ptr %terms2, i64 %idx)
  %coff0 = mul i64 %j, 16
  %coff = add i64 %coff0, 16
  %cdst = getelementptr i8, ptr %nobj, i64 %coff
  store %Cell %celem, ptr %cdst
  %nj = add i64 %j, 1
  br label %copyloop
built:
  %naddr = ptrtoint ptr %nobj to i64
  call void @push(i64 %naddr, i64 %resulttag)
  ret void
empty:
  %ism4b = icmp eq i64 %mode, 4
  %ism2c = icmp eq i64 %mode, 2
  %emptyvessel = or i1 %ism4b, %ism2c
  br i1 %emptyvessel, label %emptycheck, label %void
emptycheck:
  %ett = load i64, ptr %ttp
  %eisstruct = icmp eq i64 %ett, 6
  %eislist = icmp eq i64 %ett, 2
  %eisstr = icmp eq i64 %ett, 4
  %eisview = icmp eq i64 %ett, 11
  %eisrange = icmp eq i64 %ett, 7
  %eisfn = icmp eq i64 %ett, 8
  %eok0 = or i1 %eislist, %eisstr
  %eok1 = or i1 %eok0, %eisrange
  %eok2 = or i1 %eok1, %eisfn
  %eok3 = or i1 %eok2, %eisview
  %eisint = icmp eq i64 %ett, 1
  %eisfloat = icmp eq i64 %ett, 3
  %eischar = icmp eq i64 %ett, 5
  %eok4 = or i1 %eok3, %eisint
  %eok5 = or i1 %eok4, %eisfloat
  %eok = or i1 %eok5, %eischar
  br i1 %eok, label %emptylist, label %void
emptylist:
  %eobj = call ptr @alloc(i64 16)
  store i64 0, ptr %eobj
  %eaddr = ptrtoint ptr %eobj to i64
  %etv = load i64, ptr %tvp
  %estr = call i1 @is_strlike(i64 %etv, i64 %ett)
  %etag = select i1 %estr, i64 4, i64 2
  call void @push(i64 %eaddr, i64 %etag)
  ret void
void:
  call void @push(i64 0, i64 0)
  ret void
}
define internal i64 @encode_utf8(i64 %code) {
entry:
  %lt128 = icmp slt i64 %code, 128
  br i1 %lt128, label %one, label %check2
one:
  %b0 = trunc i64 %code to i8
  store i8 %b0, ptr @charbuf
  ret i64 1
check2:
  %lt2048 = icmp slt i64 %code, 2048
  br i1 %lt2048, label %two, label %check3
two:
  %s6 = lshr i64 %code, 6
  %v0 = add i64 %s6, 192
  %b1 = trunc i64 %v0 to i8
  store i8 %b1, ptr @charbuf
  %m0 = and i64 %code, 63
  %v1 = add i64 %m0, 128
  %b2 = trunc i64 %v1 to i8
  %p1 = getelementptr [8 x i8], ptr @charbuf, i64 0, i64 1
  store i8 %b2, ptr %p1
  ret i64 2
check3:
  %lt65536 = icmp slt i64 %code, 65536
  br i1 %lt65536, label %three, label %four
three:
  %t12 = lshr i64 %code, 12
  %tv0 = add i64 %t12, 224
  %tb0 = trunc i64 %tv0 to i8
  store i8 %tb0, ptr @charbuf
  %t6 = lshr i64 %code, 6
  %tm0 = and i64 %t6, 63
  %tv1 = add i64 %tm0, 128
  %tb1 = trunc i64 %tv1 to i8
  %tp1 = getelementptr [8 x i8], ptr @charbuf, i64 0, i64 1
  store i8 %tb1, ptr %tp1
  %tm1 = and i64 %code, 63
  %tv2 = add i64 %tm1, 128
  %tb2 = trunc i64 %tv2 to i8
  %tp2 = getelementptr [8 x i8], ptr @charbuf, i64 0, i64 2
  store i8 %tb2, ptr %tp2
  ret i64 3
four:
  %f18 = lshr i64 %code, 18
  %fv0 = add i64 %f18, 240
  %fb0 = trunc i64 %fv0 to i8
  store i8 %fb0, ptr @charbuf
  %f12 = lshr i64 %code, 12
  %fm0 = and i64 %f12, 63
  %fv1 = add i64 %fm0, 128
  %fb1 = trunc i64 %fv1 to i8
  %fp1 = getelementptr [8 x i8], ptr @charbuf, i64 0, i64 1
  store i8 %fb1, ptr %fp1
  %f6 = lshr i64 %code, 6
  %fm1 = and i64 %f6, 63
  %fv2 = add i64 %fm1, 128
  %fb2 = trunc i64 %fv2 to i8
  %fp2 = getelementptr [8 x i8], ptr @charbuf, i64 0, i64 2
  store i8 %fb2, ptr %fp2
  %fm2 = and i64 %code, 63
  %fv3 = add i64 %fm2, 128
  %fb3 = trunc i64 %fv3 to i8
  %fp3 = getelementptr [8 x i8], ptr @charbuf, i64 0, i64 3
  store i8 %fb3, ptr %fp3
  ret i64 4
}
define internal void @print_char(i64 %code) {
entry:
  %len = call i64 @encode_utf8(i64 %code)
  %out = load ptr, ptr @stdout
  %written = call i64 @fwrite(ptr @charbuf, i64 1, i64 %len, ptr %out)
  ret void
}
define internal void @emit_cell() {
entry:
  %top = call %Cell @peek()
  %v = extractvalue %Cell %top, 0
  %t = extractvalue %Cell %top, 1
  switch i64 %t, label %done [
    i64 1, label %int
    i64 3, label %float
    i64 5, label %char
    i64 4, label %str
    i64 11, label %viewcheck
  ]
viewcheck:
  %strlike = call i1 @is_strlike(i64 %v, i64 %t)
  br i1 %strlike, label %str, label %done
int:
  %r = call i32 (ptr, ...) @printf(ptr @fmt, i64 %v)
  ret void
float:
  %f = bitcast i64 %v to double
  %abs = call double @llvm.fabs.f64(double %f)
  %toobig = fcmp uge double %abs, 9.000000e+12
  br i1 %toobig, label %done, label %floatgo
floatgo:
  %scaled0 = fmul double %abs, 1.000000e+06
  %scaled1 = fadd double %scaled0, 5.000000e-01
  %scaled = fptosi double %scaled1 to i64
  %intpart = sdiv i64 %scaled, 1000000
  %frac = srem i64 %scaled, 1000000
  %neg = fcmp olt double %f, 0.000000e+00
  %negzero = icmp slt i64 %v, 0
  %sign = select i1 %negzero, ptr @str_minus, ptr @str_empty
  %fr = call i32 (ptr, ...) @printf(ptr @fmt_float, ptr %sign, i64 %intpart, i64 %frac)
  ret void
char:
  call void @print_char(i64 %v)
  %pc = call i32 @putchar(i32 10)
  ret void
str:
  %obj = inttoptr i64 %v to ptr
  %len = load i64, ptr %obj
  %elems = call ptr @seq_elems(ptr %obj, i64 %t)
  br label %strloop
strloop:
  %i = phi i64 [0, %str], [%ni, %strbody]
  %sdone = icmp sge i64 %i, %len
  br i1 %sdone, label %strdone, label %strbody
strbody:
  %off = mul i64 %i, 16
  %cp = getelementptr i8, ptr %elems, i64 %off
  %cc = load %Cell, ptr %cp
  %code = extractvalue %Cell %cc, 0
  call void @print_char(i64 %code)
  %ni = add i64 %i, 1
  br label %strloop
strdone:
  %pc2 = call i32 @putchar(i32 10)
  ret void
done:
  ret void
}
; ---- function values (2026-12-24 capture slice) ----
; Tag 8 = Fn, tag 9 = Addr; object [len, code cell, bound
; cells...], len = 1 + bound. @fn_table entry fields:
; 0 code ptr (as i64), 1 arity, 2 captures, 3 kind, 4 seatMask.
define internal void @push_cell(%Cell %c) {
entry:
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  call void @push(i64 %v, i64 %t)
  ret void
}
define internal void @sp_add(i64 %d) {
entry:
  %spv = load i64, ptr @sp
  %nsp = add i64 %spv, %d
  store i64 %nsp, ptr @sp
  ret void
}
define internal %Cell @obj_cell(ptr %obj, i64 %i) {
entry:
  %off0 = mul i64 %i, 16
  %off = add i64 %off0, 16
  %p = getelementptr i8, ptr %obj, i64 %off
  %c = load %Cell, ptr %p
  ret %Cell %c
}
define internal void @obj_store(ptr %obj, i64 %i, %Cell %c) {
entry:
  %off0 = mul i64 %i, 16
  %off = add i64 %off0, 16
  %p = getelementptr i8, ptr %obj, i64 %off
  store %Cell %c, ptr %p
  ret void
}
define internal i64 @fn_field(i64 %code, i64 %field) {
entry:
  %p = getelementptr [0 x [5 x i64]], ptr @fn_table, i64 0, i64 %code, i64 %field
  %v = load i64, ptr %p
  ret i64 %v
}
define internal i1 @has_open_mouth(%Cell %c) {
entry:
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  %isfn = icmp eq i64 %t, 8
  br i1 %isfn, label %fn, label %no
fn:
  %obj = inttoptr i64 %v to ptr
  %len = load i64, ptr %obj
  %bound = sub i64 %len, 1
  %codec = call %Cell @obj_cell(ptr %obj, i64 0)
  %code = extractvalue %Cell %codec, 0
  %arity = call i64 @fn_field(i64 %code, i64 1)
  %caps = call i64 @fn_field(i64 %code, i64 2)
  %total = add i64 %arity, %caps
  %open = icmp slt i64 %bound, %total
  ret i1 %open
no:
  ret i1 false
}
define internal void @closure_new(i64 %code, i64 %ncap) {
entry:
  %cells = add i64 %ncap, 2
  %bytes = mul i64 %cells, 16
  %obj = call ptr @alloc(i64 %bytes)
  %len = add i64 %ncap, 1
  store i64 %len, ptr %obj
  %codec0 = insertvalue %Cell zeroinitializer, i64 %code, 0
  %codec = insertvalue %Cell %codec0, i64 1, 1
  call void @obj_store(ptr %obj, i64 0, %Cell %codec)
  %ip = alloca i64
  store i64 0, ptr %ip
  br label %loop
loop:
  %i = load i64, ptr %ip
  %done = icmp sge i64 %i, %ncap
  br i1 %done, label %finish, label %body
body:
  %rev = sub i64 %ncap, 1
  %depth = sub i64 %rev, %i
  %c = call %Cell @stack_at(i64 %depth)
  %at = add i64 %i, 1
  call void @obj_store(ptr %obj, i64 %at, %Cell %c)
  %ni = add i64 %i, 1
  store i64 %ni, ptr %ip
  br label %loop
finish:
  %neg = sub i64 0, %ncap
  call void @sp_add(i64 %neg)
  %addr = ptrtoint ptr %obj to i64
  call void @push(i64 %addr, i64 8)
  ret void
}
define internal void @list_append(i64 %spread) {
entry:
  %item = call %Cell @pop()
  %acc = call %Cell @pop()
  %av = extractvalue %Cell %acc, 0
  %at = extractvalue %Cell %acc, 1
  %aobj = inttoptr i64 %av to ptr
  %alen = load i64, ptr %aobj
  %iv = extractvalue %Cell %item, 0
  %it = extractvalue %Cell %item, 1
  %addp = alloca i64
  store i64 0, ptr %addp
  %void = icmp eq i64 %it, 0
  br i1 %void, label %build, label %checkspread
checkspread:
  %dospread = icmp ne i64 %spread, 0
  %isseq = icmp eq i64 %it, 2
  %isstr = icmp eq i64 %it, 4
  %isview = icmp eq i64 %it, 11
  %iobj0 = inttoptr i64 %iv to ptr
  %ibtag = call i64 @seq_btag(ptr %iobj0, i64 %it)
  %viewlist = icmp eq i64 %ibtag, 2
  %viewstr = icmp eq i64 %ibtag, 4
  %viewbase = or i1 %viewlist, %viewstr
  %viewmelts = and i1 %isview, %viewbase
  %seqstr = or i1 %isseq, %isstr
  %seqorview = or i1 %seqstr, %viewmelts
  %melts = and i1 %dospread, %seqorview
  br i1 %melts, label %count, label %one
one:
  store i64 1, ptr %addp
  br label %build
count:
  %iobj = inttoptr i64 %iv to ptr
  %ilen = load i64, ptr %iobj
  %ip = alloca i64
  store i64 0, ptr %ip
  br label %countloop
countloop:
  %i = load i64, ptr %ip
  %done = icmp sge i64 %i, %ilen
  br i1 %done, label %build, label %countbody
countbody:
  %c = call %Cell @seq_cell(ptr %iobj, i64 %it, i64 %i)
  %ct = extractvalue %Cell %c, 1
  %present = icmp ne i64 %ct, 0
  %add = load i64, ptr %addp
  %add1 = add i64 %add, 1
  %nadd = select i1 %present, i64 %add1, i64 %add
  store i64 %nadd, ptr %addp
  %ni = add i64 %i, 1
  store i64 %ni, ptr %ip
  br label %countloop
build:
  %addf = load i64, ptr %addp
  %nlen = add i64 %alen, %addf
  %cells = add i64 %nlen, 1
  %bytes = mul i64 %cells, 16
  %obj = call ptr @alloc(i64 %bytes)
  store i64 %nlen, ptr %obj
  %jp = alloca i64
  store i64 0, ptr %jp
  br label %copyloop
copyloop:
  %j = load i64, ptr %jp
  %cdone = icmp sge i64 %j, %alen
  br i1 %cdone, label %fill, label %copybody
copybody:
  %cc = call %Cell @seq_cell(ptr %aobj, i64 %at, i64 %j)
  call void @obj_store(ptr %obj, i64 %j, %Cell %cc)
  %nj = add i64 %j, 1
  store i64 %nj, ptr %jp
  br label %copyloop
fill:
  %void2 = icmp eq i64 %it, 0
  br i1 %void2, label %appenddone, label %fillcheck
fillcheck:
  %dospread2 = icmp ne i64 %spread, 0
  %isseq2 = icmp eq i64 %it, 2
  %isstr2 = icmp eq i64 %it, 4
  %isview2 = icmp eq i64 %it, 11
  %iobj3 = inttoptr i64 %iv to ptr
  %ibtag2 = call i64 @seq_btag(ptr %iobj3, i64 %it)
  %viewlist2 = icmp eq i64 %ibtag2, 2
  %viewstr2 = icmp eq i64 %ibtag2, 4
  %viewbase2 = or i1 %viewlist2, %viewstr2
  %viewmelts2 = and i1 %isview2, %viewbase2
  %seqstr2 = or i1 %isseq2, %isstr2
  %seqorview2 = or i1 %seqstr2, %viewmelts2
  %melts2 = and i1 %dospread2, %seqorview2
  br i1 %melts2, label %spreadfill, label %single
single:
  call void @obj_store(ptr %obj, i64 %alen, %Cell %item)
  br label %appenddone
spreadfill:
  %iobj2 = inttoptr i64 %iv to ptr
  %ilen2 = load i64, ptr %iobj2
  %kp = alloca i64
  store i64 0, ptr %kp
  %wp = alloca i64
  store i64 %alen, ptr %wp
  br label %spreadloop
spreadloop:
  %k = load i64, ptr %kp
  %sdone = icmp sge i64 %k, %ilen2
  br i1 %sdone, label %appenddone, label %spreadbody
spreadbody:
  %sc = call %Cell @seq_cell(ptr %iobj2, i64 %it, i64 %k)
  %sct = extractvalue %Cell %sc, 1
  %spresent = icmp ne i64 %sct, 0
  br i1 %spresent, label %spreadtake, label %spreadnext
spreadtake:
  %w = load i64, ptr %wp
  call void @obj_store(ptr %obj, i64 %w, %Cell %sc)
  %nw = add i64 %w, 1
  store i64 %nw, ptr %wp
  br label %spreadnext
spreadnext:
  %nk = add i64 %k, 1
  store i64 %nk, ptr %kp
  br label %spreadloop
appenddone:
  %addr = ptrtoint ptr %obj to i64
  call void @push(i64 %addr, i64 2)
  ret void
}
define internal i1 @row_live(%Cell %c, i64 %vessel, i1 %hasnonfn) {
entry:
  %t = extractvalue %Cell %c, 1
  %void = icmp eq i64 %t, 0
  br i1 %void, label %no, label %check
check:
  %isvessel = icmp ne i64 %vessel, 0
  br i1 %isvessel, label %yes, label %bare
bare:
  br i1 %hasnonfn, label %mouth, label %yes
mouth:
  %open = call i1 @has_open_mouth(%Cell %c)
  %live = xor i1 %open, true
  ret i1 %live
yes:
  ret i1 true
no:
  ret i1 false
}
define internal void @rowfinish_cell(i64 %vessel) {
entry:
  %acc = call %Cell @pop()
  %av = extractvalue %Cell %acc, 0
  %aobj = inttoptr i64 %av to ptr
  %alen = load i64, ptr %aobj
  %hnp = alloca i1
  store i1 false, ptr %hnp
  %ip = alloca i64
  store i64 0, ptr %ip
  br label %scanloop
scanloop:
  %i = load i64, ptr %ip
  %done = icmp sge i64 %i, %alen
  br i1 %done, label %countinit, label %scanbody
scanbody:
  %c = call %Cell @obj_cell(ptr %aobj, i64 %i)
  %ct = extractvalue %Cell %c, 1
  %isvalue = icmp ne i64 %ct, 0
  %notfn = icmp ne i64 %ct, 8
  %nonfn = and i1 %isvalue, %notfn
  %hn = load i1, ptr %hnp
  %nhn = or i1 %hn, %nonfn
  store i1 %nhn, ptr %hnp
  %ni = add i64 %i, 1
  store i64 %ni, ptr %ip
  br label %scanloop
countinit:
  %hasnonfn = load i1, ptr %hnp
  %countp = alloca i64
  store i64 0, ptr %countp
  store i64 0, ptr %ip
  br label %countloop
countloop:
  %ci = load i64, ptr %ip
  %cdone = icmp sge i64 %ci, %alen
  br i1 %cdone, label %build, label %countbody
countbody:
  %cc = call %Cell @obj_cell(ptr %aobj, i64 %ci)
  %live = call i1 @row_live(%Cell %cc, i64 %vessel, i1 %hasnonfn)
  %count = load i64, ptr %countp
  %count1 = add i64 %count, 1
  %ncount = select i1 %live, i64 %count1, i64 %count
  store i64 %ncount, ptr %countp
  %nci = add i64 %ci, 1
  store i64 %nci, ptr %ip
  br label %countloop
build:
  %countf = load i64, ptr %countp
  %is0 = icmp eq i64 %countf, 0
  br i1 %is0, label %void, label %check1
check1:
  %is1 = icmp eq i64 %countf, 1
  %keep = icmp eq i64 %vessel, 2
  %single = and i1 %is1, %keep
  br i1 %single, label %listbuild, label %checkelem
checkelem:
  %flag3 = icmp eq i64 %vessel, 3
  %elemcheck = and i1 %is1, %flag3
  br i1 %elemcheck, label %eleminit, label %checksingle
eleminit:
  store i64 0, ptr %ip
  br label %elemloop
elemloop:
  %ei = load i64, ptr %ip
  %edone = icmp sge i64 %ei, %alen
  br i1 %edone, label %checksingle, label %elembody
elembody:
  %ec = call %Cell @obj_cell(ptr %aobj, i64 %ei)
  %et = extractvalue %Cell %ec, 1
  %evoid = icmp eq i64 %et, 0
  br i1 %evoid, label %elemnext, label %elemtag
elemtag:
  %et2 = icmp eq i64 %et, 2
  %et4 = icmp eq i64 %et, 4
  %et6 = icmp eq i64 %et, 6
  %et7 = icmp eq i64 %et, 7
  %et11 = icmp eq i64 %et, 11
  %eta = or i1 %et2, %et4
  %etb = or i1 %eta, %et6
  %etc = or i1 %etb, %et7
  %etd = or i1 %etc, %et11
  br i1 %etd, label %listbuild, label %checksingle
elemnext:
  %nei = add i64 %ei, 1
  store i64 %nei, ptr %ip
  br label %elemloop
checksingle:
  br i1 %is1, label %singleinit, label %listbuild
void:
  call void @push(i64 0, i64 0)
  ret void
singleinit:
  store i64 0, ptr %ip
  br label %singleloop
singleloop:
  %si = load i64, ptr %ip
  %sc = call %Cell @obj_cell(ptr %aobj, i64 %si)
  %slive = call i1 @row_live(%Cell %sc, i64 %vessel, i1 %hasnonfn)
  br i1 %slive, label %singletake, label %singlenext
singletake:
  call void @push_cell(%Cell %sc)
  ret void
singlenext:
  %nsi = add i64 %si, 1
  store i64 %nsi, ptr %ip
  br label %singleloop
listbuild:
  %cells = add i64 %countf, 1
  %bytes = mul i64 %cells, 16
  %obj = call ptr @alloc(i64 %bytes)
  store i64 %countf, ptr %obj
  %wp = alloca i64
  store i64 0, ptr %wp
  store i64 0, ptr %ip
  br label %fillloop
fillloop:
  %fi = load i64, ptr %ip
  %fdone = icmp sge i64 %fi, %alen
  br i1 %fdone, label %listdone, label %fillbody
fillbody:
  %fc = call %Cell @obj_cell(ptr %aobj, i64 %fi)
  %flive = call i1 @row_live(%Cell %fc, i64 %vessel, i1 %hasnonfn)
  br i1 %flive, label %filltake, label %fillnext
filltake:
  %w = load i64, ptr %wp
  call void @obj_store(ptr %obj, i64 %w, %Cell %fc)
  %nw = add i64 %w, 1
  store i64 %nw, ptr %wp
  br label %fillnext
fillnext:
  %nfi = add i64 %fi, 1
  store i64 %nfi, ptr %ip
  br label %fillloop
listdone:
  %addr = ptrtoint ptr %obj to i64
  call void @push(i64 %addr, i64 2)
  ret void
}
; rowfinish_owned_cell: top cell is a loop vessel the
; caller born and owns alone (loop-vessel-return, the
; direct reading). Flag-0 finish in place: compact kept
; cells, one stands alone, none is !_, two or more stand
; as this same vessel with its length set to kept.
define internal void @rowfinish_owned_cell() {
entry:
  %acc = call %Cell @pop()
  %av = extractvalue %Cell %acc, 0
  %aobj = inttoptr i64 %av to ptr
  %alen = load i64, ptr %aobj
  %hnp = alloca i1
  store i1 false, ptr %hnp
  %ip = alloca i64
  store i64 0, ptr %ip
  br label %scanloop
scanloop:
  %i = load i64, ptr %ip
  %done = icmp sge i64 %i, %alen
  br i1 %done, label %compactinit, label %scanbody
scanbody:
  %c = call %Cell @obj_cell(ptr %aobj, i64 %i)
  %ct = extractvalue %Cell %c, 1
  %isvalue = icmp ne i64 %ct, 0
  %notfn = icmp ne i64 %ct, 8
  %nonfn = and i1 %isvalue, %notfn
  %hn = load i1, ptr %hnp
  %nhn = or i1 %hn, %nonfn
  store i1 %nhn, ptr %hnp
  %ni = add i64 %i, 1
  store i64 %ni, ptr %ip
  br label %scanloop
compactinit:
  %hasnonfn = load i1, ptr %hnp
  %wp = alloca i64
  store i64 0, ptr %wp
  store i64 0, ptr %ip
  br label %compactloop
compactloop:
  %ci = load i64, ptr %ip
  %cdone = icmp sge i64 %ci, %alen
  br i1 %cdone, label %finish, label %compactbody
compactbody:
  %cc = call %Cell @obj_cell(ptr %aobj, i64 %ci)
  %live = call i1 @row_live(%Cell %cc, i64 0, i1 %hasnonfn)
  br i1 %live, label %compacttake, label %compactnext
compacttake:
  %w = load i64, ptr %wp
  call void @obj_store(ptr %aobj, i64 %w, %Cell %cc)
  %nw = add i64 %w, 1
  store i64 %nw, ptr %wp
  br label %compactnext
compactnext:
  %nci = add i64 %ci, 1
  store i64 %nci, ptr %ip
  br label %compactloop
finish:
  %kept = load i64, ptr %wp
  %is0 = icmp eq i64 %kept, 0
  br i1 %is0, label %void, label %check1
check1:
  %is1 = icmp eq i64 %kept, 1
  br i1 %is1, label %single, label %list
void:
  call void @push(i64 0, i64 0)
  ret void
single:
  %sc = call %Cell @obj_cell(ptr %aobj, i64 0)
  call void @push_cell(%Cell %sc)
  ret void
list:
  store i64 %kept, ptr %aobj
  %addr = ptrtoint ptr %aobj to i64
  call void @push(i64 %addr, i64 2)
  ret void
}
define internal void @nil_push() {
entry:
  call void @list_new(i64 0, i64 2)
  ret void
}
define internal void @apply_cell(i64 %mode) {
entry:
  %arg = call %Cell @pop()
  %fn = call %Cell @pop()
  %argp = alloca %Cell
  store %Cell %arg, ptr %argp
  %fnp = alloca %Cell
  store %Cell %fn, ptr %fnp
  %curp = alloca %Cell
  store %Cell %fn, ptr %curp
  %resp = alloca %Cell
  %at = extractvalue %Cell %arg, 1
  %ft = extractvalue %Cell %fn, 1
  %argvoid = icmp eq i64 %at, 0
  br i1 %argvoid, label %fnstands, label %checkfnvoid
fnstands:
  store %Cell %fn, ptr %resp
  br label %done
checkfnvoid:
  %fnvoid = icmp eq i64 %ft, 0
  br i1 %fnvoid, label %argstands, label %checkfn
argstands:
  store %Cell %arg, ptr %resp
  br label %done
checkfn:
  %isfn = icmp eq i64 %ft, 8
  br i1 %isfn, label %fncase, label %surplus
surplus:
  call void @nil_push()
  call void @push_cell(%Cell %fn)
  call void @list_append(i64 1)
  call void @push_cell(%Cell %arg)
  call void @list_append(i64 1)
  call void @rowfinish_cell(i64 0)
  %sres = call %Cell @pop()
  store %Cell %sres, ptr %resp
  br label %done
fncase:
  %fv = extractvalue %Cell %fn, 0
  %fobj = inttoptr i64 %fv to ptr
  %flen = load i64, ptr %fobj
  %bound = sub i64 %flen, 1
  %codec = call %Cell @obj_cell(ptr %fobj, i64 0)
  %code = extractvalue %Cell %codec, 0
  %arity = call i64 @fn_field(i64 %code, i64 1)
  %caps = call i64 @fn_field(i64 %code, i64 2)
  %kind = call i64 @fn_field(i64 %code, i64 3)
  %mask = call i64 @fn_field(i64 %code, i64 4)
  %mode0 = icmp eq i64 %mode, 0
  %arglist = icmp eq i64 %at, 2
  %argview = icmp eq i64 %at, 11
  %argv0 = extractvalue %Cell %arg, 0
  %argobj0 = inttoptr i64 %argv0 to ptr
  %argbtag = call i64 @seq_btag(ptr %argobj0, i64 %at)
  %argviewlist = icmp eq i64 %argbtag, 2
  %argviewok = and i1 %argview, %argviewlist
  %argseq = or i1 %arglist, %argviewok
  %atcaps = icmp eq i64 %bound, %caps
  %spreadpre0 = and i1 %argseq, %atcaps
  %mode0not = xor i1 %mode0, true
  %spreadpre = and i1 %mode0not, %spreadpre0
  br i1 %spreadpre, label %spreadcheck, label %bindcheck
spreadcheck:
  %isseats = icmp eq i64 %kind, 2
  br i1 %isseats, label %spreadseats, label %spreadkind
spreadseats:
  %arity2 = icmp sgt i64 %arity, 1
  %mask0 = and i64 %mask, 1
  %maskclear = icmp eq i64 %mask0, 0
  %seatspread = and i1 %arity2, %maskclear
  br i1 %seatspread, label %spread, label %bindcheck
spreadkind:
  %isrange = icmp eq i64 %kind, 7
  br i1 %isrange, label %spread, label %spreadplain
spreadplain:
  %isplain = icmp eq i64 %kind, 0
  %arity2b = icmp sgt i64 %arity, 1
  %plainspread = and i1 %isplain, %arity2b
  br i1 %plainspread, label %spread, label %bindcheck
spread:
  %av = extractvalue %Cell %arg, 0
  %aobj = inttoptr i64 %av to ptr
  %alen = load i64, ptr %aobj
  %idxp = alloca i64
  store i64 0, ptr %idxp
  br label %spreadloop
spreadloop:
  %idx = load i64, ptr %idxp
  %sdone = icmp sge i64 %idx, %alen
  br i1 %sdone, label %curdone, label %spreadbody
spreadbody:
  %item = call %Cell @seq_cell(ptr %aobj, i64 %at, i64 %idx)
  %itemt = extractvalue %Cell %item, 1
  %itemvoid = icmp eq i64 %itemt, 0
  br i1 %itemvoid, label %spreadnext, label %spreadmouth
spreadmouth:
  %cur = load %Cell, ptr %curp
  %open = call i1 @has_open_mouth(%Cell %cur)
  br i1 %open, label %spreadapply, label %spreadsurplus
spreadapply:
  call void @push_cell(%Cell %cur)
  call void @push_cell(%Cell %item)
  call void @apply_cell(i64 0)
  %ncur = call %Cell @pop()
  store %Cell %ncur, ptr %curp
  br label %spreadnext
spreadnext:
  %nidx = add i64 %idx, 1
  store i64 %nidx, ptr %idxp
  br label %spreadloop
curdone:
  %curf = load %Cell, ptr %curp
  store %Cell %curf, ptr %resp
  br label %done
spreadsurplus:
  call void @nil_push()
  %cur2 = load %Cell, ptr %curp
  call void @push_cell(%Cell %cur2)
  call void @list_append(i64 1)
  br label %restloop
restloop:
  %ridx = load i64, ptr %idxp
  %rdone = icmp sge i64 %ridx, %alen
  br i1 %rdone, label %restdone, label %restbody
restbody:
  %ritem = call %Cell @seq_cell(ptr %aobj, i64 %at, i64 %ridx)
  call void @push_cell(%Cell %ritem)
  call void @list_append(i64 0)
  %nridx = add i64 %ridx, 1
  store i64 %nridx, ptr %idxp
  br label %restloop
restdone:
  call void @rowfinish_cell(i64 0)
  %rres = call %Cell @pop()
  store %Cell %rres, ptr %resp
  br label %done
bindcheck:
  %fed1 = add i64 %bound, 1
  %total = add i64 %arity, %caps
  %partial = icmp slt i64 %fed1, %total
  br i1 %partial, label %partialcase, label %callcase
partialcase:
  %nlen = add i64 %flen, 1
  %cells = add i64 %nlen, 1
  %bytes = mul i64 %cells, 16
  %obj = call ptr @alloc(i64 %bytes)
  store i64 %nlen, ptr %obj
  %ip = alloca i64
  store i64 0, ptr %ip
  br label %copyloop
copyloop:
  %i = load i64, ptr %ip
  %cdone = icmp sge i64 %i, %flen
  br i1 %cdone, label %partialarg, label %copybody
copybody:
  %cc = call %Cell @obj_cell(ptr %fobj, i64 %i)
  call void @obj_store(ptr %obj, i64 %i, %Cell %cc)
  %ni = add i64 %i, 1
  store i64 %ni, ptr %ip
  br label %copyloop
partialarg:
  call void @obj_store(ptr %obj, i64 %flen, %Cell %arg)
  %addr = ptrtoint ptr %obj to i64
  %pres0 = insertvalue %Cell zeroinitializer, i64 %addr, 0
  %pres = insertvalue %Cell %pres0, i64 8, 1
  store %Cell %pres, ptr %resp
  br label %done
callcase:
  %jp = alloca i64
  store i64 0, ptr %jp
  br label %pushloop
pushloop:
  %j = load i64, ptr %jp
  %pdone = icmp sge i64 %j, %bound
  br i1 %pdone, label %callgo, label %pushbody
pushbody:
  %at2 = add i64 %j, 1
  %bc = call %Cell @obj_cell(ptr %fobj, i64 %at2)
  call void @push_cell(%Cell %bc)
  %nj = add i64 %j, 1
  store i64 %nj, ptr %jp
  br label %pushloop
callgo:
  call void @push_cell(%Cell %arg)
  %codeptrv = call i64 @fn_field(i64 %code, i64 0)
  %codeptr = inttoptr i64 %codeptrv to ptr
  call void %codeptr()
  %cres = call %Cell @pop()
  store %Cell %cres, ptr %resp
  br label %done
done:
  %res = load %Cell, ptr %resp
  call void @push_cell(%Cell %res)
  ret void
}
define internal void @rowstep_cell(i64 %packed) {
entry:
  %item = call %Cell @pop()
  %acc = call %Cell @pop()
  %it = extractvalue %Cell %item, 1
  %itemvoid = icmp eq i64 %it, 0
  br i1 %itemvoid, label %accstands, label %checktop
accstands:
  call void @push_cell(%Cell %acc)
  ret void
checktop:
  %av = extractvalue %Cell %acc, 0
  %aobj = inttoptr i64 %av to ptr
  %alen = load i64, ptr %aobj
  %empty = icmp eq i64 %alen, 0
  br i1 %empty, label %append, label %topcheck
topcheck:
  %lastidx = sub i64 %alen, 1
  %last = call %Cell @obj_cell(ptr %aobj, i64 %lastidx)
  %open = call i1 @has_open_mouth(%Cell %last)
  br i1 %open, label %applytop, label %append
applytop:
  ; loop-vessel-return rest buffer, the direct reading:
  ; capacity acc length - 1, written in place.
  %rcells = add i64 %lastidx, 1
  %rbytes = mul i64 %rcells, 16
  %robj = call ptr @alloc(i64 %rbytes)
  store i64 0, ptr %robj
  %raddr = ptrtoint ptr %robj to i64
  call void @push(i64 %raddr, i64 2)
  %ip = alloca i64
  store i64 0, ptr %ip
  br label %restloop
restloop:
  %i = load i64, ptr %ip
  %done = icmp sge i64 %i, %lastidx
  br i1 %done, label %applygo, label %restbody
restbody:
  %c = call %Cell @obj_cell(ptr %aobj, i64 %i)
  %ct = extractvalue %Cell %c, 1
  %present = icmp ne i64 %ct, 0
  br i1 %present, label %resttake, label %restnext
resttake:
  %rw = load i64, ptr %robj
  call void @obj_store(ptr %robj, i64 %rw, %Cell %c)
  %nrw = add i64 %rw, 1
  store i64 %nrw, ptr %robj
  br label %restnext
restnext:
  %ni = add i64 %i, 1
  store i64 %ni, ptr %ip
  br label %restloop
applygo:
  call void @push_cell(%Cell %last)
  call void @push_cell(%Cell %item)
  %mode = lshr i64 %packed, 3
  call void @apply_cell(i64 %mode)
  %res = call %Cell @peek()
  %rest = extractvalue %Cell %res, 1
  %resvoid = icmp eq i64 %rest, 0
  br i1 %resvoid, label %dropres, label %appendres
dropres:
  %dropped = call %Cell @pop()
  ret void
appendres:
  %vessel = and i64 %packed, 1
  %spreadres = xor i64 %vessel, 1
  call void @list_append(i64 %spreadres)
  ret void
append:
  call void @push_cell(%Cell %acc)
  call void @push_cell(%Cell %item)
  %spreadbit = and i64 %packed, 4
  %haspread = icmp ne i64 %spreadbit, 0
  %low = and i64 %packed, 1
  %bare = icmp eq i64 %low, 0
  %dospread = or i1 %haspread, %bare
  %spreadv = select i1 %dospread, i64 1, i64 0
  call void @list_append(i64 %spreadv)
  ret void
}
; loop-vessel-return: accumulator born at item-count
; capacity, answers written in place, finish compacts
; in place (the direct reading).
define internal void @mapapply_cell() {
entry:
  %arg = call %Cell @pop()
  %fn = call %Cell @pop()
  %at = extractvalue %Cell %arg, 1
  %isseq = icmp eq i64 %at, 2
  %isstr = icmp eq i64 %at, 4
  %isview = icmp eq i64 %at, 11
  %seq0 = or i1 %isseq, %isstr
  %seq = or i1 %seq0, %isview
  %countp = alloca i64
  store i64 1, ptr %countp
  br i1 %seq, label %seqcount, label %loopinit
seqcount:
  %av = extractvalue %Cell %arg, 0
  %aobj = inttoptr i64 %av to ptr
  %alen = load i64, ptr %aobj
  store i64 %alen, ptr %countp
  br label %loopinit
loopinit:
  %count = load i64, ptr %countp
  %bcells = add i64 %count, 1
  %bbytes = mul i64 %bcells, 16
  %bobj = call ptr @alloc(i64 %bbytes)
  store i64 0, ptr %bobj
  %baddr = ptrtoint ptr %bobj to i64
  call void @push(i64 %baddr, i64 2)
  %ip = alloca i64
  store i64 0, ptr %ip
  br label %loop
loop:
  %i = load i64, ptr %ip
  %done = icmp sge i64 %i, %count
  br i1 %done, label %finish, label %body
body:
  call void @push_cell(%Cell %fn)
  br i1 %seq, label %itemseq, label %itemsingle
itemseq:
  %av2 = extractvalue %Cell %arg, 0
  %aobj2 = inttoptr i64 %av2 to ptr
  %item = call %Cell @seq_cell(ptr %aobj2, i64 %at, i64 %i)
  call void @push_cell(%Cell %item)
  br label %applygo
itemsingle:
  call void @push_cell(%Cell %arg)
  br label %applygo
applygo:
  call void @apply_cell(i64 2)
  %res = call %Cell @peek()
  %rest = extractvalue %Cell %res, 1
  %resvoid = icmp eq i64 %rest, 0
  br i1 %resvoid, label %dropres, label %appendres
dropres:
  %dropped = call %Cell @pop()
  br label %next
appendres:
  %res2 = call %Cell @pop()
  %bw = load i64, ptr %bobj
  call void @obj_store(ptr %bobj, i64 %bw, %Cell %res2)
  %nbw = add i64 %bw, 1
  store i64 %nbw, ptr %bobj
  br label %next
next:
  %ni = add i64 %i, 1
  store i64 %ni, ptr %ip
  br label %loop
finish:
  call void @rowfinish_owned_cell()
  ret void
}
define internal void @foldop_cell(i64 %op) {
entry:
  %arg = call %Cell @pop()
  %at = extractvalue %Cell %arg, 1
  %isseq = icmp eq i64 %at, 2
  %isstr = icmp eq i64 %at, 4
  %isview = icmp eq i64 %at, 11
  %seq0 = or i1 %isseq, %isstr
  %seq = or i1 %seq0, %isview
  %countp = alloca i64
  store i64 1, ptr %countp
  br i1 %seq, label %seqcount, label %loopinit
seqcount:
  %av = extractvalue %Cell %arg, 0
  %aobj = inttoptr i64 %av to ptr
  %alen = load i64, ptr %aobj
  store i64 %alen, ptr %countp
  br label %loopinit
loopinit:
  %count = load i64, ptr %countp
  %accp = alloca %Cell
  store %Cell zeroinitializer, ptr %accp
  %startedp = alloca i1
  store i1 false, ptr %startedp
  %voidp = alloca i1
  store i1 false, ptr %voidp
  %ip = alloca i64
  store i64 0, ptr %ip
  br label %loop
loop:
  %i = load i64, ptr %ip
  %done = icmp sge i64 %i, %count
  br i1 %done, label %finish, label %body
body:
  br i1 %seq, label %itemseq, label %itemsingle
itemseq:
  %av2 = extractvalue %Cell %arg, 0
  %aobj2 = inttoptr i64 %av2 to ptr
  %itemseqv = call %Cell @seq_cell(ptr %aobj2, i64 %at, i64 %i)
  br label %itemhave
itemsingle:
  br label %itemhave
itemhave:
  %item = phi %Cell [%itemseqv, %itemseq], [%arg, %itemsingle]
  %arithle = icmp sle i64 %op, 3
  %arithmod = icmp eq i64 %op, 10
  %arithop = or i1 %arithle, %arithmod
  br i1 %arithop, label %arithcase, label %cmpcase
arithcase:
  %started = load i1, ptr %startedp
  br i1 %started, label %arithgo, label %take
arithgo:
  %acc = load %Cell, ptr %accp
  call void @push_cell(%Cell %acc)
  call void @push_cell(%Cell %item)
  %code = select i1 %arithop, i64 %op, i64 0
  %isadd = icmp eq i64 %op, 0
  %issub = icmp eq i64 %op, 1
  %ismul = icmp eq i64 %op, 2
  %code1 = select i1 %isadd, i64 0, i64 5
  %code2 = select i1 %issub, i64 1, i64 %code1
  %code3 = select i1 %ismul, i64 3, i64 %code2
  %ismod = icmp eq i64 %op, 10
  %code4 = select i1 %ismod, i64 8, i64 %code3
  call void @arith_cell(i64 %code4)
  %nacc = call %Cell @pop()
  store %Cell %nacc, ptr %accp
  br label %next
cmpcase:
  %itemt = extractvalue %Cell %item, 1
  %itemvoid = icmp eq i64 %itemt, 0
  br i1 %itemvoid, label %next, label %cmpstarted
cmpstarted:
  %started2 = load i1, ptr %startedp
  br i1 %started2, label %cmpgo, label %take
cmpgo:
  %isdeep = icmp sge i64 %op, 8
  br i1 %isdeep, label %deepcase, label %ordercase
deepcase:
  %acc2 = load %Cell, ptr %accp
  %aptr = alloca %Cell
  store %Cell %acc2, ptr %aptr
  %iptr = alloca %Cell
  store %Cell %item, ptr %iptr
  %eq = call i1 @deep_eq(ptr %aptr, ptr %iptr)
  br i1 %eq, label %next, label %voidout
ordercase:
  %ismin = icmp sle i64 %op, 5
  %acc3 = load %Cell, ptr %accp
  br i1 %ismin, label %minpush, label %maxpush
minpush:
  call void @push_cell(%Cell %item)
  call void @push_cell(%Cell %acc3)
  br label %orderkernel
maxpush:
  call void @push_cell(%Cell %acc3)
  call void @push_cell(%Cell %item)
  br label %orderkernel
orderkernel:
  call void @arith_cell(i64 2)
  %kres = call %Cell @pop()
  %kt = extractvalue %Cell %kres, 1
  %kvoid = icmp eq i64 %kt, 0
  br i1 %kvoid, label %voidout, label %kcheck
kcheck:
  %kv = extractvalue %Cell %kres, 0
  %replace = icmp ne i64 %kv, 0
  br i1 %replace, label %take, label %next
take:
  store %Cell %item, ptr %accp
  store i1 true, ptr %startedp
  br label %next
voidout:
  store i1 true, ptr %voidp
  br label %finish
next:
  %ni = add i64 %i, 1
  store i64 %ni, ptr %ip
  br label %loop
finish:
  %isvoid = load i1, ptr %voidp
  %startedf = load i1, ptr %startedp
  %answer = and i1 %startedf, %isvoid
  %novoid = xor i1 %isvoid, true
  %have = and i1 %startedf, %novoid
  br i1 %have, label %pushacc, label %pushvoid
pushacc:
  %accf = load %Cell, ptr %accp
  call void @push_cell(%Cell %accf)
  ret void
pushvoid:
  call void @push(i64 0, i64 0)
  ret void
}
define internal void @pfcmp_cell(i64 %packed) {
entry:
  %r = call %Cell @pop()
  %l = call %Cell @pop()
  %lp = alloca %Cell
  store %Cell %l, ptr %lp
  %rp = alloca %Cell
  store %Cell %r, ptr %rp
  %op = lshr i64 %packed, 3
  %pfbit = and i64 %packed, 4
  %pointfree = icmp ne i64 %pfbit, 0
  %unitbit = and i64 %packed, 1
  %unit = icmp ne i64 %unitbit, 0
  %isneq = icmp sge i64 %op, 6
  br i1 %isneq, label %neq, label %cmp
cmp:
  %lt = extractvalue %Cell %l, 1
  %rt = extractvalue %Cell %r, 1
  %lvoid = icmp eq i64 %lt, 0
  %rvoid = icmp eq i64 %rt, 0
  %anyvoid = or i1 %lvoid, %rvoid
  br i1 %anyvoid, label %void, label %cmpgo
cmpgo:
  %isdeep = icmp eq i64 %op, 5
  br i1 %isdeep, label %deepcase, label %ordercase
deepcase:
  %deq = call i1 @deep_eq(ptr %lp, ptr %rp)
  br i1 %deq, label %witnessl, label %void
ordercase:
  br i1 %pointfree, label %orderpf, label %void
orderpf:
  %lint = icmp eq i64 %lt, 1
  %rint = icmp eq i64 %rt, 1
  %bothint = and i1 %lint, %rint
  br i1 %bothint, label %ordergo, label %void
ordergo:
  %lv = extractvalue %Cell %l, 0
  %rv = extractvalue %Cell %r, 0
  %holdslt = icmp slt i64 %lv, %rv
  %holdsle = icmp sle i64 %lv, %rv
  %holdsgt = icmp sgt i64 %lv, %rv
  %holdsge = icmp sge i64 %lv, %rv
  %holdseq = icmp eq i64 %lv, %rv
  %h0 = select i1 %holdslt, i1 true, i1 false
  %islt = icmp eq i64 %op, 0
  %isle = icmp eq i64 %op, 1
  %isgt = icmp eq i64 %op, 2
  %isge = icmp eq i64 %op, 3
  %h1 = select i1 %isle, i1 %holdsle, i1 %holdslt
  %h2 = select i1 %isgt, i1 %holdsgt, i1 %h1
  %h3 = select i1 %isge, i1 %holdsge, i1 %h2
  %holds = select i1 %islt, i1 %holdslt, i1 %h3
  %iseqop = icmp eq i64 %op, 4
  %holds2 = select i1 %iseqop, i1 %holdseq, i1 %holds
  br i1 %holds2, label %holdswitness, label %void
holdswitness:
  br i1 %unit, label %witnessr, label %witnessl
neq:
  br i1 %pointfree, label %neqsides, label %neqsite
neqsite:
  %lt2 = extractvalue %Cell %l, 1
  %lfn = icmp eq i64 %lt2, 8
  br i1 %lfn, label %lvoidset, label %rsitecheck
lvoidset:
  store %Cell zeroinitializer, ptr %lp
  br label %rsitecheck
rsitecheck:
  %rt2 = extractvalue %Cell %r, 1
  %rfn = icmp eq i64 %rt2, 8
  br i1 %rfn, label %rvoidset, label %neqsides
rvoidset:
  store %Cell zeroinitializer, ptr %rp
  br label %neqsides
neqsides:
  %l2 = load %Cell, ptr %lp
  %r2 = load %Cell, ptr %rp
  %lt3 = extractvalue %Cell %l2, 1
  %rt3 = extractvalue %Cell %r2, 1
  %lvoid2 = icmp eq i64 %lt3, 0
  %rvoid2 = icmp eq i64 %rt3, 0
  br i1 %lvoid2, label %neqlvoid, label %neqcheckr
neqlvoid:
  br i1 %rvoid2, label %void, label %witnessr2
neqcheckr:
  br i1 %rvoid2, label %witnessl2, label %neqgo
neqgo:
  %isndeep = icmp eq i64 %op, 7
  br i1 %isndeep, label %neqdeep, label %neqeqcheck
neqdeep:
  %ndeq = call i1 @deep_eq(ptr %lp, ptr %rp)
  br i1 %ndeq, label %void, label %witnessl2
neqeqcheck:
  ; The scalar seat of != (eq-scalar-seat): a present
  ; non-scalar side (list 2, Str 4, struct 6, range 7,
  ; fn 8, view 11) answers !_; the place-number mix
  ; (tag 10 beside 1/3/5) answers the carried !_.
  %lns2 = icmp eq i64 %lt3, 2
  %lns4 = icmp eq i64 %lt3, 4
  %lns6 = icmp eq i64 %lt3, 6
  %lns7 = icmp eq i64 %lt3, 7
  %lns8 = icmp eq i64 %lt3, 8
  %lns11 = icmp eq i64 %lt3, 11
  %lns01 = or i1 %lns2, %lns4
  %lns02 = or i1 %lns01, %lns6
  %lns03 = or i1 %lns02, %lns7
  %lns04 = or i1 %lns03, %lns8
  %lns = or i1 %lns04, %lns11
  %rns2 = icmp eq i64 %rt3, 2
  %rns4 = icmp eq i64 %rt3, 4
  %rns6 = icmp eq i64 %rt3, 6
  %rns7 = icmp eq i64 %rt3, 7
  %rns8 = icmp eq i64 %rt3, 8
  %rns11 = icmp eq i64 %rt3, 11
  %rns01 = or i1 %rns2, %rns4
  %rns02 = or i1 %rns01, %rns6
  %rns03 = or i1 %rns02, %rns7
  %rns04 = or i1 %rns03, %rns8
  %rns = or i1 %rns04, %rns11
  %anyns = or i1 %lns, %rns
  %lplace = icmp eq i64 %lt3, 10
  %rplace = icmp eq i64 %rt3, 10
  %lnum1 = icmp eq i64 %lt3, 1
  %lnum3 = icmp eq i64 %lt3, 3
  %lnum5 = icmp eq i64 %lt3, 5
  %lnum01 = or i1 %lnum1, %lnum3
  %lnum = or i1 %lnum01, %lnum5
  %rnum1 = icmp eq i64 %rt3, 1
  %rnum3 = icmp eq i64 %rt3, 3
  %rnum5 = icmp eq i64 %rt3, 5
  %rnum01 = or i1 %rnum1, %rnum3
  %rnum = or i1 %rnum01, %rnum5
  %mixl = and i1 %lplace, %rnum
  %mixr = and i1 %rplace, %lnum
  %mix = or i1 %mixl, %mixr
  %seatvoid = or i1 %anyns, %mix
  br i1 %seatvoid, label %void, label %neqseat
neqseat:
  br i1 %pointfree, label %neqpfint, label %neqeq
neqpfint:
  %lint2 = icmp eq i64 %lt3, 1
  %rint2 = icmp eq i64 %rt3, 1
  %bothint2 = and i1 %lint2, %rint2
  br i1 %bothint2, label %neqeq, label %void
neqeq:
  call void @push_cell(%Cell %l2)
  call void @push_cell(%Cell %r2)
  call void @arith_cell(i64 4)
  %kres = call %Cell @pop()
  %kt = extractvalue %Cell %kres, 1
  %kvoid = icmp eq i64 %kt, 0
  br i1 %kvoid, label %witnessl2, label %kcheck
kcheck:
  %kv = extractvalue %Cell %kres, 0
  %equal = icmp ne i64 %kv, 0
  br i1 %equal, label %void, label %witnessl2
witnessl:
  call void @push_cell(%Cell %l)
  ret void
witnessr:
  call void @push_cell(%Cell %r)
  ret void
witnessl2:
  %wl = load %Cell, ptr %lp
  call void @push_cell(%Cell %wl)
  ret void
witnessr2:
  %wr = load %Cell, ptr %rp
  call void @push_cell(%Cell %wr)
  ret void
void:
  call void @push(i64 0, i64 0)
  ret void
}
define internal void @product_cell(i64 %n) {
entry:
  %countp = alloca i64
  store i64 0, ptr %countp
  %ip = alloca i64
  store i64 0, ptr %ip
  br label %countloop
countloop:
  %i = load i64, ptr %ip
  %done = icmp sge i64 %i, %n
  br i1 %done, label %counted, label %countbody
countbody:
  %c = call %Cell @stack_at(i64 %i)
  %ct = extractvalue %Cell %c, 1
  %present = icmp ne i64 %ct, 0
  %count = load i64, ptr %countp
  %count1 = add i64 %count, 1
  %ncount = select i1 %present, i64 %count1, i64 %count
  store i64 %ncount, ptr %countp
  %ni = add i64 %i, 1
  store i64 %ni, ptr %ip
  br label %countloop
counted:
  %countf = load i64, ptr %countp
  %many = icmp sgt i64 %countf, 1
  br i1 %many, label %manycase, label %singlecase
singlecase:
  %resp = alloca %Cell
  store %Cell zeroinitializer, ptr %resp
  store i64 0, ptr %ip
  br label %findloop
findloop:
  %fi = load i64, ptr %ip
  %fdone = icmp sge i64 %fi, %n
  br i1 %fdone, label %singlefinish, label %findbody
findbody:
  %fc = call %Cell @stack_at(i64 %fi)
  %fct = extractvalue %Cell %fc, 1
  %fpresent = icmp ne i64 %fct, 0
  br i1 %fpresent, label %findtake, label %findnext
findtake:
  store %Cell %fc, ptr %resp
  br label %singlefinish
findnext:
  %nfi = add i64 %fi, 1
  store i64 %nfi, ptr %ip
  br label %findloop
singlefinish:
  %neg = sub i64 0, %n
  call void @sp_add(i64 %neg)
  %res = load %Cell, ptr %resp
  call void @push_cell(%Cell %res)
  ret void
manycase:
  ; loop-vessel-return: accumulator born at capacity n,
  ; standing factors written in place.
  %pcells = add i64 %n, 1
  %pbytes = mul i64 %pcells, 16
  %pobj = call ptr @alloc(i64 %pbytes)
  store i64 0, ptr %pobj
  %paddr = ptrtoint ptr %pobj to i64
  call void @push(i64 %paddr, i64 2)
  store i64 0, ptr %ip
  br label %manyloop
manyloop:
  %mi = load i64, ptr %ip
  %mdone = icmp sge i64 %mi, %n
  br i1 %mdone, label %manyfinish, label %manybody
manybody:
  %depth = sub i64 %n, %mi
  %mc = call %Cell @stack_at(i64 %depth)
  %mct = extractvalue %Cell %mc, 1
  %mpresent = icmp ne i64 %mct, 0
  %mnotfn = icmp ne i64 %mct, 8
  %standing = and i1 %mpresent, %mnotfn
  br i1 %standing, label %manytake, label %manynext
manytake:
  %pw = load i64, ptr %pobj
  call void @obj_store(ptr %pobj, i64 %pw, %Cell %mc)
  %npw = add i64 %pw, 1
  store i64 %npw, ptr %pobj
  br label %manynext
manynext:
  %nmi = add i64 %mi, 1
  store i64 %nmi, ptr %ip
  br label %manyloop
manyfinish:
  call void @rowfinish_owned_cell()
  %mres = call %Cell @pop()
  %neg2 = sub i64 0, %n
  call void @sp_add(i64 %neg2)
  call void @push_cell(%Cell %mres)
  ret void
}
define internal void @xorval_cell() {
entry:
  %r = call %Cell @pop()
  %l = call %Cell @pop()
  %lt = extractvalue %Cell %l, 1
  %rt = extractvalue %Cell %r, 1
  %lvoid = icmp eq i64 %lt, 0
  br i1 %lvoid, label %pushr, label %checkrvoid
checkrvoid:
  %rvoid = icmp eq i64 %rt, 0
  br i1 %rvoid, label %pushl, label %checkfn
checkfn:
  %lfn = icmp eq i64 %lt, 8
  %rfn = icmp eq i64 %rt, 8
  %same = icmp eq i1 %lfn, %rfn
  br i1 %same, label %void, label %value
value:
  br i1 %lfn, label %pushr, label %pushl
pushr:
  call void @push_cell(%Cell %r)
  ret void
pushl:
  call void @push_cell(%Cell %l)
  ret void
void:
  call void @push(i64 0, i64 0)
  ret void
}
define internal void @addr_cell() {
entry:
  %c = call %Cell @pop()
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  %isfn = icmp eq i64 %t, 8
  br i1 %isfn, label %lift, label %checkaddr
lift:
  call void @push(i64 %v, i64 9)
  ret void
checkaddr:
  %isaddr = icmp eq i64 %t, 9
  br i1 %isaddr, label %keep, label %void
keep:
  call void @push_cell(%Cell %c)
  ret void
void:
  call void @push(i64 0, i64 0)
  ret void
}
define internal void @force_cell() {
entry:
  %c = call %Cell @pop()
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  %isaddr = icmp eq i64 %t, 9
  br i1 %isaddr, label %lower, label %placecheck
lower:
  call void @push(i64 %v, i64 8)
  ret void
placecheck:
  %isplace = icmp eq i64 %t, 10
  br i1 %isplace, label %place, label %void
place:
  %pc = call %Cell @stdin_word(i64 %v)
  call void @push_cell(%Cell %pc)
  ret void
void:
  call void @push(i64 0, i64 0)
  ret void
}
define internal void @site_cell() {
entry:
  %c = call %Cell @pop()
  %t = extractvalue %Cell %c, 1
  %isfn = icmp eq i64 %t, 8
  br i1 %isfn, label %void, label %keep
keep:
  call void @push_cell(%Cell %c)
  ret void
void:
  call void @push(i64 0, i64 0)
  ret void
}
define internal void @isfn_cell() {
entry:
  %c = call %Cell @pop()
  %t = extractvalue %Cell %c, 1
  %isfn = icmp eq i64 %t, 8
  %v = zext i1 %isfn to i64
  call void @push(i64 %v, i64 1)
  ret void
}
define internal void @checkfn_cell(i64 %idcode, i64 %voidcode) {
entry:
  %c = call %Cell @pop()
  %t = extractvalue %Cell %c, 1
  %isfn = icmp eq i64 %t, 8
  br i1 %isfn, label %keep, label %build
keep:
  call void @push_cell(%Cell %c)
  ret void
build:
  %isvoid = icmp eq i64 %t, 0
  %code = select i1 %isvoid, i64 %idcode, i64 %voidcode
  call void @closure_new(i64 %code, i64 0)
  ret void
}
`;
