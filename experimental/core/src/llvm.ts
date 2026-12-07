/**
 * The LLVM stage: Sign -> LLVM IR for real-machine
 * targets (the user's ruling, 2026-12-05: LLVM is
 * for real machines only; WASM stays direct code
 * generation in compile.ts and the self-host). The
 * IR is text; a host turns it into a freestanding
 * binary with clang + lld and the runtime assets
 * in src/llvm/. Two targets stand side by side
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
 * code), and x86-64 Linux (a startup that calls
 * the entry from the kernel-provided stack, a
 * printer writing to stdout with the write
 * syscall). The module body is target-free: only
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
 * Outside this piece's slice, each with its skip
 * reason below: FPU arithmetic (floats), UInt and
 * address literals, chars and strings, sequences
 * and structures, compositions and point-free
 * forms, delays and closures (`$` / `@`, function
 * values — including a call a void argument may
 * leave partially applied, where the resulting
 * function value would be observed inside the
 * program (bound into a call's mouth, or answered
 * by a function definition), and written partial
 * applications and over-application),
 * pattern seats and parameter defaults, inputs
 * and `#` outputs, and the GiB-scale memory
 * layout (the runtime assets still use a small
 * fixed stack; the heap machinery arrives with
 * sequences).
 */

import { readProgram } from "./syntax.js";
import { expandLoopRows, staticCountOf } from "./expand.js";
import type { BlockBody, HeaderSig, Tree } from "./syntax.js";

export interface LlvmSkippedDef {
  readonly name: string;
  readonly reason: string;
}

/** The machine the module is generated for. The
 *  module body is the same for both; only the
 *  header's target triple / datalayout lines (and
 *  the runtime assets a host links) differ. */
export type LlvmTarget = "riscv64" | "x86-64";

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
}

const I64_MIN = -(2n ** 63n);
const I64_MAX = 2n ** 63n - 1n;

interface Def {
  readonly name: string;
  readonly fn: boolean;
  readonly params: readonly string[];
  readonly body: Tree | BlockBody;
  readonly deps: Set<string>;
  reason: string | undefined;
}

/* ------------------------------------------------------------------ */
/* The slice check: a definition's own reading, then the pruning of    */
/* anything that stands on a skipped definition.                       */
/* ------------------------------------------------------------------ */

const ARITH_OPS = new Set(["+", "-", "*", "/"]);
const COMPARE_OPS = new Set(["<", ">", "<=", ">=", "=", "=="]);

function literalReason(text: string): string | undefined {
  if (/^-?\d+$/.test(text)) {
    const v = BigInt(text);
    return v < I64_MIN || v > I64_MAX ? "an Int literal outside the i64 range" : undefined;
  }
  if (text.startsWith("`")) return "a string literal is outside the slice (a later piece)";
  if (text.startsWith("0u") || text.startsWith("\\")) return "a char literal is outside the slice";
  if (text.startsWith("0r") || text.startsWith("0b")) return "a UInt literal is outside the slice (a later piece)";
  if (text.startsWith("0x")) return "an address literal is outside the slice (a later piece)";
  if (text.includes(".")) return "a float literal is outside the slice (a later piece)";
  return "a literal outside the slice";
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
      if (target.params.length !== args.length) {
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
    case "construct":
      return "a sequence is outside the slice (a later piece)";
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
 *  into `deps`. */
function checkDef(def: Def, tree: Tree, defs: ReadonlyMap<string, Def>): string | undefined {
  let locals: ReadonlySet<string> = new Set();
  if (tree.type === "lambda") {
    if (tree.pattern !== undefined) return "a pattern seat is outside the slice (a later piece)";
    for (const row of [...(tree.rows ?? []), ...(tree.seats ?? [])]) {
      if (row.type === "bracket") return "a bracket seat is outside the slice (a later piece)";
      if (row.default !== undefined) return "a parameter default is outside the slice (a later piece)";
    }
    locals = new Set(tree.params);
  }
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
  /** Per function definition, one flag per
   *  parameter position: true when every call site
   *  in the closed program passes a kp argument. */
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
    case "literal":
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
      if (op === "+" || op === "-" || op === "*") {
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
  if (!def.fn || def.params.length === 0 || def.body.type !== "block") return false;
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
  if (!def.fn || def.params.length !== 2 || def.body.type !== "block") return undefined;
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
function analyzePresence(
  compiled: readonly Def[],
  counts: ReadonlyMap<string, number>,
  trees: ReadonlyMap<string, Tree>,
): PresenceInfo {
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
  for (const d of fnDefs) paramKp.set(d.name, d.params.map(() => true));
  const resultKp = new Set<string>(fnDefs.map((d) => d.name));
  const countedKp = new Set<string>(fnDefs.map((d) => d.name));
  const fnInfo: PresenceInfo = {
    valueKp: smallValueKp,
    paramKp,
    resultKp,
    countedKp,
    counts,
    staticOf,
  };
  const scopeOf = (d: Def): Map<string, boolean> => {
    const scope = new Map<string, boolean>();
    const flags = paramKp.get(d.name) as boolean[];
    d.params.forEach((p, i) => scope.set(p, flags[i] as boolean));
    return scope;
  };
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
  const fullInfo: PresenceInfo = {
    valueKp,
    paramKp,
    resultKp,
    countedKp,
    counts,
    staticOf,
  };
  grew = true;
  while (grew) {
    grew = false;
    for (const d of valueDefs) {
      if (valueKp.has(d.name)) continue;
      if (bodyResultKp(d.body, NO_PARAMS, fullInfo, d.name)) {
        valueKp.add(d.name);
        grew = true;
      }
    }
  }
  return fullInfo;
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
): boolean {
  switch (node.type) {
    case "block":
      return node.rows.some((row) =>
        row.type === "branch"
          ? mayFnValue(row.value, scope, presence, siteDef, fnNames)
          : mayFnValue(row.tree, scope, presence, siteDef, fnNames),
      );
    case "bracket":
      return mayFnValue(node.inner, scope, presence, siteDef, fnNames);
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
        mayFnValue(node.right, scope, presence, siteDef, fnNames) &&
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
function defMayFnViolation(def: Def, presence: PresenceInfo, fnNames: ReadonlySet<string>): boolean {
  const flags = presence.paramKp.get(def.name) ?? def.params.map(() => false);
  const scope = new Map<string, boolean>();
  def.params.forEach((p, i) => scope.set(p, flags[i] as boolean));
  let bad = false;
  walkApplies(def.body, (_head, args) => {
    if (args.some((a) => mayFnValue(a, scope, presence, def.name, fnNames))) bad = true;
  });
  if (bad) return true;
  if (def.fn) return mayFnValue(def.body, scope, presence, def.name, fnNames);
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
const getSym = (name: string): string => sym(`get.${name}`);
const memoSym = (name: string, part: "val" | "pres" | "done"): string => sym(`memo.${name}.${part}`);

/** One function's worth of basic blocks under construction. */
class FnGen {
  blocks: { label: string; lines: string[] }[] = [];
  private cur = 0;
  private n = 0;
  env = new Map<string, Pair>();
  /** When set, retPair routes through this hook
   *  instead of returning directly (a memo getter's
   *  store-on-the-way-out). */
  retHook?: (pair: Pair) => void;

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
  /** Countdown definitions whose loop is erased
   *  (piece 4): name -> the increment operands of
   *  the proven closed form (see closedFormOf). */
  readonly closedForms: ReadonlyMap<string, readonly Tree[]>;
}

function genArith(g: FnGen, op: string, l: Tree, r: Tree, selfName: string | undefined, site: string | undefined, ctx: GenCtx): Pair {
  const L = genExpr(g, l, false, selfName, site, ctx) as Pair;
  const R = genExpr(g, r, false, selfName, site, ctx) as Pair;
  // Proven path: both operands known present — the
  // plain operation, no surviving-side selects.
  // Division also needs a divisor known nonzero
  // (a nonzero literal), otherwise the result's
  // presence still depends on the divisor's value.
  if (L.kp && R.kp && (op !== "/" || isNonzeroLiteral(r))) {
    const opV = g.fresh("op.");
    if (op === "/") {
      g.emit(`${opV} = sdiv i64 ${L.v}, ${R.v}`);
    } else {
      const instr = op === "+" ? "add" : op === "-" ? "sub" : "mul";
      g.emit(`${opV} = ${instr} i64 ${L.v}, ${R.v}`);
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

function genCompare(g: FnGen, op: string, l: Tree, r: Tree, selfName: string | undefined, site: string | undefined, ctx: GenCtx): Pair {
  const L = genExpr(g, l, false, selfName, site, ctx) as Pair;
  const R = genExpr(g, r, false, selfName, site, ctx) as Pair;
  const lp = pres1(g, L);
  const rp = pres1(g, R);
  const pred =
    op === "<" ? "slt" : op === ">" ? "sgt" : op === "<=" ? "sle" : op === ">=" ? "sge" : "eq";
  const c = g.fresh("cmp.");
  g.emit(`${c} = icmp ${pred} i64 ${L.v}, ${R.v}`);
  const both = g.fresh("both.");
  g.emit(`${both} = and i1 ${lp}, ${rp}`);
  const t = g.fresh("t.");
  g.emit(`${t} = and i1 ${both}, ${c}`);
  // A true comparison carries the left value (only its
  // presence is ever consumed in this slice) — or the
  // subject's, under the unit form; false is void.
  const carried = unitFormSubjectOnRight(op, l, r) ? R.v : L.v;
  const val = g.fresh("val.");
  g.emit(`${val} = select i1 ${t}, i64 ${carried}, i64 0`);
  const pres = g.fresh("pres32.");
  g.emit(`${pres} = zext i1 ${t} to i32`);
  // A comparison's presence depends on its truth —
  // never kp, whatever its operands are.
  return { v: val, p: pres, kp: false };
}

function genOr(g: FnGen, l: Tree, r: Tree, selfName: string | undefined, site: string | undefined, ctx: GenCtx): Pair {
  const L = genExpr(g, l, false, selfName, site, ctx) as Pair;
  const R = genExpr(g, r, false, selfName, site, ctx) as Pair;
  // `|` answers the left side when present; a kp
  // left side is always the answer. (Both sides
  // were still generated above — evaluation is
  // unchanged.)
  if (L.kp) return { v: L.v, p: "1", kp: true };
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
    case "literal":
      // The check has already confined literals to
      // integers inside the i64 range.
      return { v: tree.text, p: "1", kp: true };
    case "void":
      return { v: "0", p: "0", kp: false };
    case "unit":
      return { v: "0", p: "1", kp: true };
    case "bracket":
      return genExpr(g, tree.inner, tail, selfName, site, ctx);
    case "name": {
      const bound = g.env.get(tree.text);
      if (bound) return bound;
      // A value definition: reference through the memo getter.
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
      const argPairs = args.map((a) => genExpr(g, a, false, selfName, site, ctx) as Pair);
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
        if (tailSelf) {
          g.emit(`${res} = musttail call %pair ${fnSym(callee)}(${flat})`);
          g.emit(`ret %pair ${res}`);
          return null;
        }
        g.emit(`${res} = call %pair ${fnSym(callee)}(${flat})`);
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
      if (tail && selfName !== undefined) {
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
      return { v: mv, p: mp, kp: false };
    }
    default:
      // The slice check keeps every other form out;
      // reaching here is an emitter bug, not a
      // program outside the slice.
      throw new Error(`llvm: tree outside the checked slice: ${tree.type}`);
  }
}

/** Generate a block body: a branch row answers only
 *  when its condition is present AND its value is
 *  present — a `!_` arm falls through to the next
 *  row, as the value stage reads it. The plain rows
 *  answer as they come; a block no row answers
 *  answers `!_`. */
function genBlock(g: FnGen, body: BlockBody, selfName: string | undefined, site: string | undefined, ctx: GenCtx): void {
  body.rows.forEach((row, i) => {
    const last = i === body.rows.length - 1;
    if (row.type === "branch") {
      const cond = genExpr(g, row.cond, false, selfName, site, ctx) as Pair;
      const cp = pres1(g, cond);
      const id = g.uniq();
      const take = `take.${id}`;
      const yld = `yield.${id}`;
      const next = `next.${id}`;
      g.emit(`br i1 ${cp}, label %${take}, label %${next}`);
      g.newBlock(take);
      const val = genExpr(g, row.value as Tree, false, selfName, site, ctx) as Pair;
      const vp = pres1(g, val);
      g.emit(`br i1 ${vp}, label %${yld}, label %${next}`);
      g.newBlock(yld);
      retPair(g, val);
      g.newBlock(next);
    } else {
      const val = genExpr(g, row.tree, last, selfName, site, ctx);
      if (val !== null) retPair(g, val);
      if (!last) g.newBlock();
    }
  });
  if (!g.terminated()) retPair(g, { v: "0", p: "0", kp: false });
}

function genBody(g: FnGen, body: Tree | BlockBody, selfName: string | undefined, site: string | undefined, ctx: GenCtx): void {
  if (body.type === "block") {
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
): LlvmCompileResult {
  const { rows: readRows } = readProgram(source, header);
  // The loop -> down expansion: an ordinary loop
  // writing is compiled as the down form it
  // expands to (src/expand.ts). The value stage
  // never sees this; it reads the loop as written.
  const rows = expandLoopRows(readRows, header ? new Set(header.keys()) : undefined);
  const defs: Def[] = [];
  const byName = new Map<string, Def>();
  for (const r of rows) {
    if (r.type !== "define" || byName.has(r.name)) continue;
    const tree = r.tree;
    const def: Def =
      tree.type === "lambda"
        ? { name: r.name, fn: true, params: tree.params, body: tree.body, deps: new Set(), reason: undefined }
        : { name: r.name, fn: false, params: [], body: tree, deps: new Set(), reason: undefined };
    defs.push(def);
    byName.set(r.name, def);
  }

  // Each definition's own reading.
  const trees = new Map<string, Tree>();
  for (const r of rows) {
    if (r.type === "define" && !trees.has(r.name)) trees.set(r.name, r.tree);
  }
  for (const def of defs) {
    def.reason = checkDef(def, trees.get(def.name) as Tree, byName);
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
  {
    const candidates = defs.filter((d) => d.reason === undefined);
    const presence = analyzePresence(candidates, counts ?? new Map(), trees);
    const fnNames = fnHoldingDefs(candidates, presence);
    for (const def of defs) {
      if (def.reason === undefined && defMayFnViolation(def, presence, fnNames)) {
        def.reason = PARTIAL_REASON;
      }
    }
    pruneStandsOn();
  }

  const compiledDefs = defs.filter((d) => d.reason === undefined);
  const presence = analyzePresence(compiledDefs, counts ?? new Map(), trees);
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
  const ctx: GenCtx = {
    fnArity: new Map(compiledDefs.filter((d) => d.fn).map((d) => [d.name, d.params.length])),
    presence,
    closedForms,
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
  } else {
    out.push(`target datalayout = "e-m:e-p:64:64-i64:64-i128:128-n64-S128"`);
    out.push(`target triple = "riscv64-unknown-elf"`);
  }
  out.push(`%pair = type { i64, i32 }`);
  out.push(`declare void @sign_print_result(i64, i32)`);
  out.push(``);

  const valueDefs = compiledDefs.filter((d) => !d.fn);
  const fnDefs = compiledDefs.filter((d) => d.fn);

  // Memo cells for value definitions.
  for (const d of valueDefs) {
    out.push(`${memoSym(d.name, "val")} = internal global i64 0`);
    out.push(`${memoSym(d.name, "pres")} = internal global i32 0`);
    out.push(`${memoSym(d.name, "done")} = internal global i32 0`);
  }
  if (valueDefs.length > 0) out.push(``);

  // Memoized getters: the done-test every reference pays.
  for (const d of valueDefs) {
    const g = new FnGen();
    const done = g.fresh("done.");
    g.emit(`${done} = load i32, ptr ${memoSym(d.name, "done")}`);
    const isDone = g.fresh("isdone.");
    g.emit(`${isDone} = icmp ne i32 ${done}, 0`);
    g.emit(`br i1 ${isDone}, label %have, label %calc`);
    g.newBlock("have");
    const hv = g.fresh("hv.");
    const hp = g.fresh("hp.");
    g.emit(`${hv} = load i64, ptr ${memoSym(d.name, "val")}`);
    g.emit(`${hp} = load i32, ptr ${memoSym(d.name, "pres")}`);
    retPair(g, { v: hv, p: hp, kp: false });
    g.newBlock("calc");
    // Every return out of the body stores the pair
    // into the memo cells and sets the done flag
    // first — the store-on-the-way-out hook.
    g.retHook = (pair: Pair): void => {
      g.emit(`store i64 ${pair.v}, ptr ${memoSym(d.name, "val")}`);
      g.emit(`store i32 ${pair.p}, ptr ${memoSym(d.name, "pres")}`);
      g.emit(`store i32 1, ptr ${memoSym(d.name, "done")}`);
      emitRetPair(g, pair);
    };
    genBody(g, d.body, undefined, d.name, ctx);
    out.push(g.render(`%pair ${getSym(d.name)}()`));
    out.push(``);
  }

  // Function definitions.
  for (const d of fnDefs) {
    const g = new FnGen();
    const kpFlags = ctx.presence.paramKp.get(d.name) ?? d.params.map(() => false);
    const params = d.params
      .map((p, i) => {
        // A kp parameter: every call site passes a
        // present value, so the pair's flag is the
        // constant 1 (the declared i32 parameter
        // remains in the signature, unused).
        g.env.set(
          p,
          kpFlags[i] === true
            ? { v: `%a${i}.v`, p: "1", kp: true }
            : { v: `%a${i}.v`, p: `%a${i}.p`, kp: false },
        );
        return `i64 %a${i}.v, i32 %a${i}.p`;
      })
      .join(", ");
    const increments = ctx.closedForms.get(d.name);
    if (increments !== undefined) {
      genClosedForm(g, d, increments, ctx);
    } else {
      genBody(g, d.body, d.name, d.name, ctx);
    }
    out.push(g.render(`%pair ${fnSym(d.name)}(${params})`));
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
      g.emit(`${res} = call %pair ${getSym(d.name)}()`);
      const pair = splitPair(g, res);
      g.emit(`call void @sign_print_result(i64 ${pair.v}, i32 ${pair.p})`);
    }
    g.emit(`ret void`);
    out.push(g.render(`void @main()`));
  }

  return {
    ir: out.join("\n") + "\n",
    compiled: compiledDefs.map((d) => d.name),
    values: valueDefs.map((d) => d.name),
    arities: Object.fromEntries(fnDefs.map((d) => [d.name, d.params.length])),
    skipped: defs
      .filter((d) => d.reason !== undefined)
      .map((d) => ({ name: d.name, reason: d.reason as string })),
  };
}
