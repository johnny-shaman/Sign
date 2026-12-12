/**
 * The QEMU stage: Sign -> RISC-V 64 machine code,
 * wrapped in a bare-metal ELF for QEMU's `virt`
 * machine. The WASM stage's sibling: the same slice
 * (the same checks, ported from compile.ts), the
 * same direct encoding with no assembler dependency,
 * but the output is real machine code — and the
 * machine has an address space, so `#` writes go to
 * real addresses and the UART at 0x10000000 is one of
 * them. RAM starts at 0x80000000 and spans 4 GiB
 * (the harness runs QEMU with `-m 4096`; QEMU only
 * commits the pages a run actually touches). The
 * layout, defined once at the constants below: the
 * code has the first 64 MiB to itself; the cells
 * (heap pointer, delay-stack pointer, call depth)
 * sit at 0x84000000; the static function objects
 * and then the heap occupy 0x84001000 up, and the
 * delay stack grows down from the dynamic-force
 * scratch at 0x100000000 — heap and delay stack
 * share a GiB-scale arena of just under 2 GiB,
 * growing toward each other; the input data area
 * sits at 0x140000000; and the stack grows down
 * from the top of RAM at 0x180000000, with a
 * GiB-scale region of its own, far from the heap's
 * growth path. A run ends by writing the pass code
 * 0x5555 to the test finisher at 0x100000, which
 * makes QEMU exit.
 *
 * The whole slice, in the WASM stage's order:
 *
 * 1. Values and functions. Every compiled function
 *    returns a pair (a0 value, a1 present): the
 *    present flag is how `!_` is placed. With it,
 *    the comparisons and the logic operators compile
 *    with the value stage's own readings, division
 *    by zero answers `!_`, and recursion really
 *    stops. Overflow wraps, as ruled for the
 *    compiled stage (2026-12-01). Plain lambdas take
 *    one argument per mouth in a0-a7 (eight mouths
 *    at most — the machine's registers are the
 *    limit); parameters are spilled to an
 *    s0-addressed frame.
 *
 * 2. Closures. A closure value is a delay record:
 *    function index, arity, captured count, addressed
 *    flag, captured values. `$` lifts a function
 *    together with all the arguments already given to
 *    it; `@` forces, counting the coproduct added
 *    behind (captured first, then added). A function
 *    input's record is read back and dispatched by a
 *    compare chain over the function indices.
 *    Compositions are unnamed functions, like
 *    anonymous lambdas. Where the records live is the
 *    WASM stage's discipline, ported: synthetic
 *    functions are interned by syntax tree — the same
 *    chain or lambda written twice is one function —
 *    and a bare function value is that function's
 *    static object at the heap's bottom, written once
 *    by the entry code and never overwritten. A delay
 *    with captured values is pushed on the delay
 *    stack: one evaluation (a call at depth 0) owns a
 *    segment, nested calls share it, and when the
 *    evaluation ends its result is snapshotted into
 *    the heap — the deep copy a definition takes of
 *    its object — and the segment is reclaimed. A
 *    result whose shape the snapshot cannot traverse
 *    leaves its segment standing.
 *
 * 3. Block bodies, sequences, structures, defaults:
 *    as in the WASM stage — procedures and branches;
 *    sequence records (a length slot, then the
 *    elements; a computed `!_` element drops);
 *    literal-key gets; folds; a written row spreading
 *    over a plain function's mouths (R35); vessel
 *    pattern seats; structure records holding the
 *    fields that stand as (value, flag) pairs (a
 *    field whose value is !_ is not in the structure
 *    — ruling, 2026-12-06 — so a certainly-!_ field
 *    leaves the shape and a field that may be !_ is
 *    outside the slice); parameter-block
 *    defaults filled in the prologue (R107), with
 *    (value, flag) argument pairs in the registers —
 *    at most four mouths, as pairs take two
 *    registers each.
 *
 * 4. Addresses and `#`. A literal address is an
 *    unsigned word with a born width; its arithmetic
 *    is the value stage's place arithmetic, and a
 *    get reads the machine's own memory. A `#` write
 *    hands its value to the store proc — a
 *    machine-side routine that loops the row at the
 *    place's width (the unit is the machine's, as
 *    ruled: the language does not fix it) — and a
 *    successful write answers the destination
 *    address (the user's ruling, 案1); a write that
 *    does not happen answers `!_`.
 *
 * 5. Inputs — the file's @ side, as in the WASM
 *    stage. A name the header states a host hands
 *    in, that the file uses without defining, is an
 *    input: its `def:` leaf loads a cell and answers
 *    (value, present) — always present, read at call
 *    time, never baked in. The cells sit in the
 *    cells area in header order, right after the
 *    depth cell: the k-th input's cell is at
 *    0x84000018 + 8k. An Int or Char input's cell
 *    holds the value itself (a character is its code
 *    point — this slice has no separate char kind);
 *    a sequence input's cell holds the address of a
 *    sequence record ([length, elements…], the
 *    heap's own layout). The host places the inputs
 *    before the run: when a program has inputs, the
 *    ELF carries two extra loadable segments — the
 *    cells, and an input data area at 0x140000000
 *    (1 MiB, file-backed zeros) — and the host
 *    patches the record bytes and the cells into the
 *    image, laying records from 0x140000008 up (the
 *    word at 0x140000000 itself stays zero: it is the
 *    empty record). An input that was not placed
 *    reads as the WASM side's unplaced input does:
 *    its cell is zero, so a number reads 0 and a
 *    sequence reads through the empty record —
 *    length 0, every get `!_`.
 *
 * 6. The header, for defined names — the precedence
 *    is the WASM compiler's, measured against it. The
 *    header speaks at read time: the (shared) reader
 *    registers each stated name's kind and mouths
 *    before anything is read, so a call folds the
 *    same inside its own definition or above the
 *    definition's line (a multi-mouth self-call —
 *    `gcd` — compiles only with the header, here as
 *    there). The checker itself takes no signature
 *    from the header: its provisional seeds are the
 *    body's own readings of its seats and its arms
 *    (a seat the body reads as a sequence is seeded
 *    as one; an arm plainly a sequence seeds the
 *    result), and the settled kinds are derived from
 *    the shape alone — so a header arity that
 *    contradicts the shape resolves exactly as on
 *    the WASM side (a too-wide arity still compiles
 *    and answers by the shape; a too-narrow one
 *    leaves the self-call unfolded, as with no
 *    header at all).
 *
 * 7. Shared values — value-definition memoization,
 *    ported from the WASM stage with its eligibility
 *    rule unchanged: a value definition is computed
 *    once and shared by every later reference,
 *    unless it is a function or a closure, an input,
 *    or `#`-tainted — taint starts at any body that
 *    writes with `#` and spreads to every definition
 *    whose body mentions a tainted name outside its
 *    own binders, so a tainted definition is
 *    recomputed at each reference and its writes
 *    happen as often as they did before sharing.
 *    Each shared definition owns a cell of three
 *    words — value, present, done — laid above the
 *    static function objects, in definition order;
 *    the heap starts above the cells and only grows
 *    away, and the entry code zeroes the cells
 *    before anything runs (a run is one boot: the
 *    entry calls each value definition once, in
 *    written order, and halts). Every reference
 *    and the entry alike arrive through
 *    `def:<name>` — the wrapper below — so a done
 *    test at the wrapper's head and a store call
 *    at its tail cover every path, both served by
 *    two small shared routines, since the code
 *    shares its arena with the data and
 *    per-definition code is kept lean.
 *
 * 8. Tail calls. Every definition is emitted
 *    twice, as on the WASM stage: a wrapper (at
 *    `def:`), which owns the definition boundary
 *    of section 7, and a raw twin (at `raw:`),
 *    which holds the body itself. RISC-V has no
 *    return_call: a call in tail position
 *    evaluates its arguments into the argument
 *    registers, tears the current raw frame down
 *    (restore the saved registers, reset the
 *    stack pointer) and jumps to the callee's raw
 *    twin without linking, so the callee returns
 *    straight to the wrapper that entered the
 *    chain and a chain of tail calls runs in
 *    constant stack under that one wrapper. The
 *    eligibility analysis is the WASM stage's,
 *    ported unchanged: a body root and a block's
 *    default row flow verbatim; a branch arm and
 *    a procedure's last row are tail positions
 *    only when the tree can never answer `!_`
 *    under the neverVoid greatest fixpoint (a
 *    `!_` arm would have fallen through); a tail
 *    reference to a shared value definition still
 *    enters through its wrapper, where the shared
 *    value lives. A dynamic force is never a tail
 *    call, as on the WASM stage.
 *
 *    How much of the WASM stage's machinery the
 *    port needs is decided by this runtime's shape,
 *    measured against compile.ts: the heap pointer
 *    never rewinds, but the delay stack DOES — a
 *    depth-0 boundary snapshots its result into the
 *    heap and resets the delay-stack pointer,
 *    reclaiming its segment. A value first computed
 *    inside a call can therefore point into the
 *    segment its caller's boundary is about to
 *    reclaim (a sequence of delays is the plain
 *    case), so the port keeps the WASM stage's
 *    dirty word: one word above the cells, set by
 *    any store made while the depth is not back to
 *    zero, and a boundary that finds it set clears
 *    it and leaves its segment standing instead of
 *    snapshotting and reclaiming. (The self-hosted
 *    mini stage needed no such word — its runtime
 *    never reclaims anything. This one does, at
 *    exactly one place, so exactly one word of the
 *    machinery crosses over.)
 *
 * Everything outside the slice is listed in
 * `skipped` with its reason, never guessed at.
 */

import { readProgram } from "./syntax.js";
import type { BlockBody, HeaderSig, ParamRow, PatternElem, Tree } from "./syntax.js";

export interface RiscvSkippedDef {
  readonly name: string;
  readonly reason: string;
}

export interface RiscvCompileResult {
  readonly elf: Uint8Array;
  readonly compiled: readonly string[];
  readonly arities: Readonly<Record<string, number>>;
  readonly closures: readonly string[];
  readonly sequences: readonly string[];
  readonly structures: readonly string[];
  readonly skipped: readonly RiscvSkippedDef[];
  /** The inputs the header states and the program
   *  uses, in header order: each has a cell in the
   *  cells area (its guest address) that a host
   *  patches into the ELF image before the run — an
   *  Int or Char input's cell holds the value itself,
   *  a sequence input's cell holds its record's
   *  address. */
  readonly inputs: readonly {
    readonly name: string;
    readonly cell: number;
    readonly kind: "int" | "char" | "seq-int" | "seq-char";
  }[];
  /** The guest address of the input data area: the
   *  host lays sequence records from here + 8 up;
   *  the word here itself is the empty record. */
  readonly inputDataBase: number;
}

const I64_MIN = -(2n ** 63n);
const I64_MAX = 2n ** 63n - 1n;
/* The memory map — the one place that defines it.
 * RAM is 4 GiB from RAM_BASE (the QEMU harness
 * passes `-m 4096` to match; guest RAM is sparsely
 * committed, so a run pays only for the pages it
 * touches). The regions, in address order:
 *   code          RAM_BASE .. +64 MiB: the emitted
 *                 code alone, no longer capped by
 *                 an adjacent cells area.
 *   cells         +64 MiB, one page: the heap,
 *                 delay-stack and depth cells, then
 *                 the input cells in header order.
 *   heap / delay  HEAP_BASE up and the delay stack
 *                 down from SCRATCH: a shared arena
 *                 of just under 2 GiB — the heap
 *                 bump-allocates and never frees,
 *                 so this is the room a long run
 *                 (and one day a self-compile) gets.
 *   scratch       SCRATCH: the dynamic-force
 *                 scratch page, at the delay
 *                 stack's top.
 *   input data    INPUT_DATA_BASE, 1 MiB: the
 *                 host-laid sequence records.
 *   stack         grows down from STACK_TOP (the
 *                 top of RAM) toward the input data
 *                 area: a GiB-scale region of its
 *                 own, far from the heap. */
const RAM_BASE = 0x80000000n;
const RAM_SIZE = 0x100000000n; // 4 GiB
const CODE_SIZE = 0x4000000n; // 64 MiB of code room
const CELLS_BASE = RAM_BASE + CODE_SIZE; // 0x84000000
const STACK_TOP = RAM_BASE + RAM_SIZE; // 0x180000000, the top of RAM
const UART = 0x10000000n;
const FINISHER = 0x100000n;
const HEAP_CELL = CELLS_BASE;
const DSP_CELL = CELLS_BASE + 8n; // the delay stack's pointer cell
const DEPTH_CELL = CELLS_BASE + 16n; // the call depth cell
const INPUT_CELLS_BASE = CELLS_BASE + 24n; // the k-th input's cell: base + 8k, in header order
const INPUT_DATA_BASE = RAM_BASE + 0xc0000000n; // 0x140000000: host-laid sequence records, from base + 8 up
const INPUT_DATA_SIZE = 0x100000; // the input data area's size (1 MiB)
const HEAP_BASE = CELLS_BASE + 0x1000n; // 0x84001000
const STATIC_BASE = HEAP_BASE; // the static function objects, then the heap
const SCRATCH = RAM_BASE + 0x80000000n; // 0x100000000: dynamic force scratch; the delay stack's top

/* Register numbers. */
const ZERO = 0;
const RA = 1;
const SP = 2;
const T0 = 5;
const T1 = 6;
const T2 = 7;
const FP = 8; // s0, the frame pointer
const T3 = 28;
const T4 = 29;
const T5 = 30;
const T6 = 31;
const A = (i: number): number => 10 + i; // a0-a7
const A0 = 10;
const A1 = 11;
const A2 = 12;

/** Instruction encoders (RV64I + M). */
const rType = (f7: number, rs2: number, rs1: number, f3: number, rd: number, op: number): number =>
  ((f7 << 25) | (rs2 << 20) | (rs1 << 15) | (f3 << 12) | (rd << 7) | op) >>> 0;
const iType = (imm: number, rs1: number, f3: number, rd: number, op: number): number =>
  (((imm & 0xfff) << 20) | (rs1 << 15) | (f3 << 12) | (rd << 7) | op) >>> 0;
const sType = (imm: number, rs2: number, rs1: number, f3: number, op: number): number =>
  ((((imm >> 5) & 0x7f) << 25) | (rs2 << 20) | (rs1 << 15) | (f3 << 12) | ((imm & 0x1f) << 7) | op) >>> 0;

const add = (rd: number, a: number, b: number): number => rType(0x00, b, a, 0, rd, 0x33);
const sub = (rd: number, a: number, b: number): number => rType(0x20, b, a, 0, rd, 0x33);
const mul = (rd: number, a: number, b: number): number => rType(0x01, b, a, 0, rd, 0x33);
const div = (rd: number, a: number, b: number): number => rType(0x01, b, a, 4, rd, 0x33);
const rem = (rd: number, a: number, b: number): number => rType(0x01, b, a, 6, rd, 0x33);
const divu = (rd: number, a: number, b: number): number => rType(0x01, b, a, 5, rd, 0x33);
const remu = (rd: number, a: number, b: number): number => rType(0x01, b, a, 7, rd, 0x33);
const and_ = (rd: number, a: number, b: number): number => rType(0x00, b, a, 7, rd, 0x33);
const or_ = (rd: number, a: number, b: number): number => rType(0x00, b, a, 6, rd, 0x33);
const xor_ = (rd: number, a: number, b: number): number => rType(0x00, b, a, 4, rd, 0x33);
const sll = (rd: number, a: number, b: number): number => rType(0x00, b, a, 1, rd, 0x33);
const srl = (rd: number, a: number, b: number): number => rType(0x00, b, a, 5, rd, 0x33);
const sra = (rd: number, a: number, b: number): number => rType(0x20, b, a, 5, rd, 0x33);
const slt = (rd: number, a: number, b: number): number => rType(0x00, b, a, 2, rd, 0x33);
const sltu = (rd: number, a: number, b: number): number => rType(0x00, b, a, 3, rd, 0x33);
const addi = (rd: number, a: number, imm: number): number => iType(imm, a, 0, rd, 0x13);
const xori = (rd: number, a: number, imm: number): number => iType(imm, a, 4, rd, 0x13);
const slli = (rd: number, a: number, sh: number): number => iType(sh, a, 1, rd, 0x13);
const srli = (rd: number, a: number, sh: number): number => iType(sh, a, 5, rd, 0x13);
const ld = (rd: number, a: number, imm: number): number => iType(imm, a, 3, rd, 0x03);
const lbu = (rd: number, a: number, imm: number): number => iType(imm, a, 4, rd, 0x03);
const lb = (rd: number, a: number, imm: number): number => iType(imm, a, 0, rd, 0x03);
const jalr = (rd: number, a: number, imm: number): number => iType(imm, a, 0, rd, 0x67);
const sd = (v: number, a: number, imm: number): number => sType(imm, v, a, 3, 0x23);
const sw = (v: number, a: number, imm: number): number => sType(imm, v, a, 2, 0x23);
const sb = (v: number, a: number, imm: number): number => sType(imm, v, a, 0, 0x23);
const ret = (): number => jalr(ZERO, RA, 0);
const mv = (rd: number, a: number): number => addi(rd, a, 0);

type FixupKind = "jal" | "branch";
interface Fixup {
  readonly index: number;
  readonly kind: FixupKind;
  readonly label: string;
  readonly f3: number;
  readonly rd: number;
}

/** A tiny assembler: words plus labels and fixups. */
class Asm {
  readonly words: number[] = [];
  readonly labels = new Map<string, number>();
  private readonly fixups: Fixup[] = [];
  private counter = 0;

  uniq(prefix: string): string {
    return `${prefix}#${this.counter++}`;
  }
  here(label: string): void {
    this.labels.set(label, this.words.length * 4);
  }
  emit(word: number): void {
    this.words.push(word >>> 0);
  }
  jal(rd: number, label: string): void {
    this.fixups.push({ index: this.words.length, kind: "jal", label, f3: 0, rd });
    this.words.push(0);
  }
  branch(f3: number, a: number, b: number, label: string): void {
    this.fixups.push({ index: this.words.length, kind: "branch", label, f3, rd: 0 });
    this.words.push(rType(0, b, a, f3, 0, 0x63));
  }
  beq(a: number, b: number, label: string): void { this.branch(0, a, b, label); }
  bne(a: number, b: number, label: string): void { this.branch(1, a, b, label); }
  blt(a: number, b: number, label: string): void { this.branch(4, a, b, label); }
  bltu(a: number, b: number, label: string): void { this.branch(6, a, b, label); }
  bgeu(a: number, b: number, label: string): void { this.branch(7, a, b, label); }
  beqz(a: number, label: string): void { this.branch(0, a, ZERO, label); }
  bnez(a: number, label: string): void { this.branch(1, a, ZERO, label); }
  j(label: string): void { this.jal(ZERO, label); }
  /** Load a full 64-bit signed constant. */
  li(rd: number, value: bigint): void {
    const v = BigInt.asIntN(64, value);
    if (v >= -2048n && v < 2048n) {
      this.emit(addi(rd, ZERO, Number(v)));
      return;
    }
    let hi = v >> 12n;
    let low = v - (hi << 12n);
    if (low > 2047n) {
      low -= 4096n;
      hi += 1n;
    }
    this.li(rd, hi);
    this.emit(slli(rd, rd, 12));
    if (low !== 0n) this.emit(addi(rd, rd, Number(low)));
  }
  /** Load an unsigned 64-bit bit pattern. */
  liu(rd: number, value: bigint): void {
    this.li(rd, BigInt.asIntN(64, value));
  }
  finish(): number[] {
    for (const f of this.fixups) {
      const pc = f.index * 4;
      const target = this.labels.get(f.label);
      if (target === undefined) throw new Error(`unknown label ${f.label}`);
      const off = target - pc;
      if (f.kind === "jal") {
        const word =
          (((off >> 20) & 1) << 31) |
          (((off >> 1) & 0x3ff) << 21) |
          (((off >> 11) & 1) << 20) |
          (((off >> 12) & 0xff) << 12) |
          (f.rd << 7) |
          0x6f;
        this.words[f.index] = word >>> 0;
      } else {
        const prev = this.words[f.index] as number;
        const rs1 = (prev >> 15) & 0x1f;
        const rs2 = (prev >> 20) & 0x1f;
        const word =
          (((off >> 12) & 1) << 31) |
          (((off >> 5) & 0x3f) << 25) |
          (rs2 << 20) |
          (rs1 << 15) |
          (f.f3 << 12) |
          (((off >> 1) & 0xf) << 8) |
          (((off >> 11) & 1) << 7) |
          0x63;
        this.words[f.index] = word >>> 0;
      }
    }
    return this.words;
  }
}

/* ------------------------------------------------------------------ */
/* The check layer: ported from the WASM compiler (compile.ts). The   */
/* kinds an expression compiles to are target-independent.            */
/* ------------------------------------------------------------------ */

const INT_BINOP = new Set(["+", "-", "*", "/", "%"]);
const ADDR_EXTRA: ReadonlySet<string> = new Set(["<<", ">>", "^"]);
const COMPARE = new Set(["<", "<=", ">", ">=", "=", "==", "!=", "!=="]);
const ORDERING = new Set(["<", "<=", ">", ">="]);
const LOGIC = new Set(["&", "|", ";"]);
const FOLD_OPS = new Set(["+", "*", "<", "<=", ">", ">=", "=", "=="]);

interface ClosureDen {
  readonly target: string;
  readonly caps: readonly Tree[];
}

type CheckOk =
  | { readonly kind: "int" }
  | { readonly kind: "uint" }
  | { readonly kind: "addr"; readonly width: number }
  | { readonly kind: "closure"; readonly den?: ClosureDen }
  | { readonly kind: "seq"; readonly elem?: CheckOk }
  | {
      readonly kind: "struct";
      readonly fields: readonly { readonly name: string; readonly kind: CheckOk }[];
    };
type Check = CheckOk | { readonly reason: string };

function addrOfLiteral(text: string): { at: bigint; width: number } | undefined {
  const plain = /^0x([0-9a-fA-F]+)$/.exec(text);
  if (plain !== null) {
    const hex = plain[1] as string;
    return hex.length <= 16 ? { at: BigInt(`0x${hex}`), width: 1 } : undefined;
  }
  const wide = /^([0-9]+)x([0-9a-fA-F]+)$/.exec(text);
  if (wide !== null) {
    const width = Number.parseInt(wide[1] as string, 10);
    const hex = wide[2] as string;
    return width >= 1 && width <= 64 && hex.length <= 16
      ? { at: BigInt(`0x${hex}`), width }
      : undefined;
  }
  return undefined;
}

/** The unsigned word of a `0r` / `0b` literal (the
 *  signed spelling negates in the ring), or undefined
 *  when the text is not one. The reader has already
 *  refused malformed spellings, so the digits parse. */
function uintOfLiteral(text: string): bigint | undefined {
  const m = /^(-?)0(?:r([0-9A-Fa-f]+)|b([01]+))$/.exec(text);
  if (m === null) return undefined;
  const raw = m[2] !== undefined ? BigInt(`0x${m[2] as string}`) : BigInt(`0b${m[3] as string}`);
  const value = raw & (2n ** 64n - 1n);
  return (m[1] as string) === "-" ? (value === 0n ? 0n : 2n ** 64n - value) : value;
}

type ParamKind = "int" | "closure" | "seq";

interface FnInfo {
  readonly arity: number;
  readonly result: CheckOk;
  readonly params: readonly ParamKind[];
  readonly pattern?: readonly PatternElem[];
  readonly defaults?: readonly (Tree | undefined)[];
}

function fillsByDefaults(info: FnInfo, total: number): boolean {
  if (info.defaults === undefined) return false;
  for (let i = total; i < info.arity; i++) {
    if (info.defaults[i] === undefined) return false;
  }
  return info.defaults.some((d) => d !== undefined);
}

type DefInfo =
  | { readonly kind: "int"; readonly neverVoid: boolean }
  | { readonly kind: "uint"; readonly neverVoid: boolean }
  | { readonly kind: "addr"; readonly neverVoid: boolean; readonly width: number }
  | { readonly kind: "seq"; readonly neverVoid: boolean; readonly elem?: CheckOk }
  | {
      readonly kind: "struct";
      readonly neverVoid: boolean;
      readonly fields: readonly { readonly name: string; readonly kind: CheckOk }[];
    }
  | {
      readonly kind: "fn";
      readonly arity: number;
      readonly result: CheckOk;
      readonly params: readonly ParamKind[];
      readonly pattern?: readonly PatternElem[];
      readonly defaults?: readonly (Tree | undefined)[];
    }
  | {
      readonly kind: "closure";
      readonly den?: ClosureDen;
      readonly addressed: boolean;
      readonly result: CheckOk;
    };

interface CheckEnv {
  readonly params: ReadonlyMap<string, ParamKind>;
  readonly infos: ReadonlyMap<string, DefInfo>;
  readonly anon: ReadonlyMap<string, string>;
  readonly syn: ReadonlyMap<string, string>;
}

function spine(tree: Tree): { head: Tree; args: Tree[] } {
  const args: Tree[] = [];
  let head = tree;
  while (head.type === "apply") {
    args.unshift(head.arg);
    head = head.fn;
  }
  return { head, args };
}

function expandArgs(args: readonly Tree[]): Tree[] {
  const out: Tree[] = [];
  for (const a of args) {
    if (a.type === "bracket" && a.inner.type === "construct") out.push(...a.inner.items);
    else out.push(a);
  }
  return out;
}

function mentionsAny(tree: Tree, names: ReadonlySet<string>): boolean {
  if (tree.type === "name") return names.has(tree.text);
  for (const v of Object.values(tree)) {
    if (Array.isArray(v)) {
      if (v.some((x) => typeof x === "object" && x !== null && mentionsAny(x as Tree, names))) {
        return true;
      }
    } else if (typeof v === "object" && v !== null && "type" in v) {
      if (mentionsAny(v as Tree, names)) return true;
    }
  }
  return false;
}

function spreadArgs(den: ClosureDen, rawArgs: readonly Tree[], env: CheckEnv): Tree[] {
  const target = targetInfo(den, env);
  if (
    target === undefined ||
    target.pattern !== undefined ||
    target.arity <= 1 ||
    den.caps.length > 0 ||
    rawArgs.length === 0
  ) {
    return [...rawArgs];
  }
  // The value stage spreads a sequence over the
  // mouths when it becomes the first PRESENT argument
  // with nothing bound yet: the `!_` arguments before
  // it bind nothing, so a vessel that follows only
  // certainly-`!_` arguments — or a spread whose
  // elements are all certainly `!_` (an empty vessel
  // in effect, which binds nothing either) — is in
  // that same place, and its items take the seats.
  // (Ported from compile.ts.)
  const out: Tree[] = [];
  let open = true;
  for (const arg of rawArgs) {
    if (open && arg.type === "bracket" && arg.inner.type === "construct") {
      out.push(...arg.inner.items);
      open = arg.inner.items.every((item) => certainlyVoid(item, env));
      continue;
    }
    out.push(arg);
    open = open && certainlyVoid(arg, env);
  }
  return out;
}

function isFoldHead(tree: Tree): boolean {
  return (
    tree.type === "bracket" &&
    tree.inner.type === "pointfree" &&
    tree.inner.args.length === 0 &&
    FOLD_OPS.has(tree.inner.op)
  );
}

function looksAddr(tree: Tree, env: CheckEnv): boolean {
  switch (tree.type) {
    case "literal": return addrOfLiteral(tree.text) !== undefined;
    case "name": return env.infos.get(tree.text)?.kind === "addr";
    case "bracket": return looksAddr(tree.inner, env);
    case "infix": return looksAddr(tree.left, env) || looksAddr(tree.right, env);
    default: return false;
  }
}

function mayBeVoid(tree: Tree, env: CheckEnv): boolean {
  switch (tree.type) {
    case "literal":
      return !/^-?[0-9]+$/.test(tree.text) && addrOfLiteral(tree.text) === undefined;
    case "name": {
      if (env.params.has(tree.text)) return false;
      const info = env.infos.get(tree.text);
      return info?.kind === "int" || info?.kind === "seq" || info?.kind === "struct" || info?.kind === "addr"
        ? !info.neverVoid
        : true;
    }
    case "struct":
      // A structure is !_ only when every field drops:
      // a field whose value is !_ is not in the structure
      // (ruling, 2026-12-06), as with a sequence's items.
      return tree.fields.every((f) => mayBeVoid(f.value, env));
    case "construct":
    case "product":
      return tree.items.every((item) => mayBeVoid(item, env));
    case "bracket":
      return mayBeVoid(tree.inner, env);
    case "lambda":
    case "compose":
      return false;
    case "marked":
      return tree.marks.length === 1 && (tree.marks[0] === "-" || tree.marks[0] === "!!")
        ? mayBeVoid(tree.core, env)
        : true;
    case "infix": {
      if (!INT_BINOP.has(tree.op)) return true;
      if (looksAddr(tree.left, env) || looksAddr(tree.right, env)) return true;
      if (mayBeVoid(tree.left, env) || mayBeVoid(tree.right, env)) return true;
      if (tree.op === "/" || tree.op === "%") {
        return !(tree.right.type === "literal" && /^-?[0-9]+$/.test(tree.right.text) && BigInt(tree.right.text) !== 0n);
      }
      return false;
    }
    default:
      return true;
  }
}

/** Whether binding exactly `k` of a function's
 *  mouths — the present arguments, after the `!_`
 *  ones are compressed out — completes the call:
 *  either every mouth is bound, or every mouth still
 *  open carries a default the prologue can fill
 *  (R107). The dividing line of the void-argument
 *  binding law (the designer's caution, 2026-12-06:
 *  規定値の有無が分かれ目). Ported from compile.ts. */
function completableAt(info: FnInfo, k: number): boolean {
  if (k >= info.arity) return true;
  if (info.defaults === undefined) return false;
  for (let i = k; i < info.arity; i++) {
    if (info.defaults[i] === undefined) return false;
  }
  return true;
}

/** Can this argument tree answer `!_` at run time,
 *  for the binding law's counting? A tree whose kind
 *  is a closure or a structure is a present value as
 *  it stands; anything else follows mayBeVoid.
 *  Ported from compile.ts. */
function argMayBeVoid(tree: Tree, env: CheckEnv): boolean {
  const c = checkExpr(tree, env);
  if ("reason" in c) return true;
  if (c.kind === "closure" || c.kind === "struct") return false;
  return mayBeVoid(tree, env);
}

/** Is this tree's value `!_` on EVERY run? A narrow,
 *  sound under-approximation: the literal itself, and
 *  a division or remainder by the literal 0 whose
 *  dividend is certainly present (a `!_` dividend
 *  answers the divisor instead — the surviving side
 *  answers, as the surviving-side law states).
 *  Everything else is
 *  left open: too narrow only loses cases, it never
 *  misjudges one. The binding law's bookkeeping uses
 *  it to tell a deterministic vacancy (the arguments
 *  after it land one seat earlier, always) from a
 *  possible one (they may land on either seat).
 *  (Ported from compile.ts.) */
function certainlyVoid(tree: Tree, env: CheckEnv): boolean {
  switch (tree.type) {
    case "void":
      return true;
    case "bracket":
      return certainlyVoid(tree.inner, env);
    case "struct":
      // A structure whose fields are all certainly !_ is
      // certainly !_ itself: every field drops (ruling,
      // 2026-12-06), as an all-void sequence is !_.
      return tree.fields.every((f) => certainlyVoid(f.value, env));
    case "infix":
      return (
        (tree.op === "/" || tree.op === "%") &&
        tree.right.type === "literal" &&
        /^-?[0-9]+$/.test(tree.right.text) &&
        BigInt(tree.right.text) === 0n &&
        certainlyPresent(tree.left, env)
      );
    default:
      return false;
  }
}

/** Is this tree's value present on EVERY run? The
 *  companion under-approximation: the written
 *  literals `mayBeVoid` counts present, parameters
 *  (a mouth never holds `!_`), value definitions the
 *  derivation proved never answer `!_`, a structure
 *  with a certainly-present field, a vessel with a
 *  certainly-present element, and
 *  `+` / `-` / `*` over certainly-present operands.
 *  (Ported from compile.ts.) */
function certainlyPresent(tree: Tree, env: CheckEnv): boolean {
  switch (tree.type) {
    case "literal":
      return !mayBeVoid(tree, env);
    case "name": {
      if (env.params.has(tree.text)) return true;
      const info = env.infos.get(tree.text);
      return (
        (info?.kind === "int" ||
          info?.kind === "uint" ||
          info?.kind === "seq" ||
          info?.kind === "struct" ||
          info?.kind === "addr") &&
        info.neverVoid
      );
    }
    case "bracket":
      return certainlyPresent(tree.inner, env);
    case "struct":
      // A structure stands when one field stands: the
      // fields that drop are the !_ ones (ruling,
      // 2026-12-06), as with a vessel's elements.
      return tree.fields.some((f) => certainlyPresent(f.value, env));
    case "construct":
    case "product":
      return tree.items.some((item) => certainlyPresent(item, env));
    case "infix":
      return (
        (tree.op === "+" || tree.op === "-" || tree.op === "*") &&
        certainlyPresent(tree.left, env) &&
        certainlyPresent(tree.right, env)
      );
    default:
      return false;
  }
}

/** How a structure field's presence settles, for the
 *  shape the checker carries (ruling, 2026-12-06):
 *  "drops" when the value is certainly `!_` (the field
 *  is not in the structure), "stands" when it is
 *  certainly present, "open" when the value settles
 *  it at runtime — an open field is outside the
 *  slice, a compiled shape being static. The forms
 *  the blunt approximations miss are read directly:
 *  a written literal stands as it stands (the empty
 *  string aside — it is `!_` itself, R84), a `$`
 *  lift stands as the address it answers, and a
 *  function value — the function a name denotes, a
 *  point-free form — stands as it stands, a field
 *  not being an evaluation site.
 *  (Ported from compile.ts.) */
function fieldPresence(tree: Tree, env: CheckEnv): "drops" | "stands" | "open" {
  if (certainlyVoid(tree, env)) return "drops";
  if (tree.type === "bracket") return fieldPresence(tree.inner, env);
  if (tree.type === "literal") return tree.text === "``" ? "drops" : "stands";
  if (tree.type === "marked") {
    const key = tree.marks.join(" ");
    if (key === "$" || key === "$ $" || key === "@ $") {
      return "reason" in markedDen(tree.marks, tree.core, env) ? "open" : "stands";
    }
  }
  // A function value stands as it stands — a field is
  // not an evaluation site, so the function a name or
  // a point-free form denotes is present in the field
  // (the check below still gates the slice).
  if (tree.type === "name" && env.infos.get(tree.text)?.kind === "fn") return "stands";
  if (tree.type === "pointfree") return "stands";
  if (certainlyPresent(tree, env)) return "stands";
  return mayBeVoid(tree, env) ? "open" : "stands";
}

/** The binding law's static shadow: may this
 *  application answer the function itself — a
 *  partial application as a value? Exactly when
 *  some argument may be `!_` and the present count
 *  can land on a number of bound mouths that the
 *  defaults do not complete. Ported from
 *  compile.ts. */
function mayFnApply(den: ClosureDen, args: readonly Tree[], env: CheckEnv): boolean {
  const target = targetInfo(den, env);
  if (target === undefined) return false;
  const all = [...den.caps, ...args];
  let voidable = 0;
  for (const t of all) if (argMayBeVoid(t, env)) voidable++;
  if (voidable === 0) return false;
  const total = all.length;
  for (let k = Math.max(0, total - voidable); k <= Math.min(total, target.arity); k++) {
    if (!completableAt(target, k)) return true;
  }
  return false;
}

/** May this tree's value be a function — the partial
 *  application the binding law answers when a call's
 *  present arguments do not complete it? Only an
 *  application (or a bracket around one, or a
 *  transmitting `|` / `&` / `;` over one) can newly
 *  answer a function this way. A name answers what
 *  its definition answers, and a definition that may
 *  hold a function is converted at its own root, so
 *  a reference already reads as the boundary does.
 *  Ported from compile.ts. */
function treeMayAnswerFn(tree: Tree, env: CheckEnv): boolean {
  if (tree.type === "bracket") return treeMayAnswerFn(tree.inner, env);
  if (tree.type === "infix") {
    if (tree.op === "|") {
      return (
        treeMayAnswerFn(tree.left, env) ||
        (treeMayAnswerFn(tree.right, env) && mayBeVoid(tree.left, env))
      );
    }
    if (tree.op === "&") return treeMayAnswerFn(tree.right, env);
    if (tree.op === ";") return treeMayAnswerFn(tree.left, env) || treeMayAnswerFn(tree.right, env);
    return false;
  }
  if (tree.type !== "apply") return false;
  const { head, args: rawArgs } = spine(tree);
  if (isFoldHead(head)) return false;
  let den: ClosureDen | undefined;
  if (head.type === "name") {
    den = denOfName(head.text, env);
  } else if (head.type === "marked" && (head.marks[0] === "@" || head.marks[0] === "$")) {
    const d = markedDen(head.marks, head.core, env);
    if (!("reason" in d)) den = d;
  } else if (head.type === "bracket" || head.type === "compose" || head.type === "lambda") {
    const inner = checkExpr(head, env);
    if (!("reason" in inner) && inner.kind === "closure") den = inner.den;
  }
  if (den === undefined) return false;
  return mayFnApply(den, spreadArgs(den, rawArgs, env), env);
}

/** The environment of the tail-call analysis: the
 *  names that arrive as parameters (any of them can
 *  be `!_`), the check environment, and the set of
 *  definitions currently proven never to answer `!_`.
 *  Ported from the WASM compiler (compile.ts), word
 *  for word where this stage's kinds allow. */
interface VoidEnv {
  readonly params: ReadonlySet<string>;
  readonly cenv: CheckEnv;
  readonly neverVoid: ReadonlySet<string>;
}

/** Whether a tree can answer `!_` — the tail-call
 *  analysis. Conservative wherever mayBeVoid is, and
 *  stricter in two places: a parameter name can be
 *  `!_` (it arrives as a pair, and V3 lets it vanish),
 *  and an application is read as the call it makes
 *  (a partial application in fact answers a present
 *  record, but reading it as a call only ever costs
 *  a tail call, never soundness). A branch block is
 *  present whenever its default is: a matched branch
 *  whose value is `!_` falls through to it, and a
 *  branch answering present is present itself. */
function treeMayVoid(t: Tree | BlockBody, ve: VoidEnv): boolean {
  if (t.type === "block") {
    const rows = t.rows;
    if (!rows.some((r) => r.type === "branch")) {
      return rows.some((r) => r.type === "row" && treeMayVoid(r.tree, ve));
    }
    let bare: Tree | undefined;
    for (const r of rows) if (r.type === "row") bare = r.tree;
    return bare === undefined ? true : treeMayVoid(bare, ve);
  }
  switch (t.type) {
    case "apply": {
      const { head } = spine(t);
      if (head.type !== "name") return true;
      const info = ve.cenv.infos.get(head.text);
      return info?.kind === "fn" ? !ve.neverVoid.has(head.text) : true;
    }
    case "name": {
      if (ve.params.has(t.text)) return true;
      const info = ve.cenv.infos.get(t.text);
      if (info?.kind === "fn") return false; // a delay record, present as it stands
      return !ve.neverVoid.has(t.text);
    }
    case "construct":
    case "product":
      return t.items.every((item) => treeMayVoid(item, ve));
    case "bracket":
      return treeMayVoid(t.inner, ve);
    default:
      return mayBeVoid(t, ve.cenv);
  }
}

/** Whether a tree standing in a verbatim tail
 *  position — its pair becomes the function's answer
 *  exactly as it stands — may be emitted with tail
 *  calls inside it. At a branch arm the position is
 *  verbatim only when the tree can never answer `!_`
 *  (a `!_` there would have fallen through to the
 *  next arm), which is the test applied here; the
 *  caller passes tail unconditionally only where the
 *  pair already flows verbatim today (a body root, a
 *  block's default row). A block or bracket delegates
 *  to what it wraps. */
function tailEligible(t: Tree | BlockBody, ve: VoidEnv): boolean {
  if (t.type === "block") return !treeMayVoid(t, ve);
  switch (t.type) {
    case "apply": {
      const { head, args } = spine(t);
      if (head.type !== "name") return false;
      const info = ve.cenv.infos.get(head.text);
      if (info?.kind !== "fn" || !ve.neverVoid.has(head.text)) return false;
      const den = denOfName(head.text, ve.cenv);
      if (den === undefined) return false;
      const total = den.caps.length + spreadArgs(den, args, ve.cenv).length;
      return total >= info.arity || fillsByDefaults(info, total);
    }
    case "name": {
      if (ve.params.has(t.text)) return false;
      const info = ve.cenv.infos.get(t.text);
      return info !== undefined && info.kind !== "fn" && ve.neverVoid.has(t.text);
    }
    case "bracket":
      return tailEligible(t.inner, ve);
    default:
      return false;
  }
}

function denOfName(name: string, env: CheckEnv): ClosureDen | undefined {
  const info = env.infos.get(name);
  if (info?.kind === "fn") return { target: name, caps: [] };
  if (info?.kind === "closure") return info.den;
  return undefined;
}

function liftDen(tree: Tree, env: CheckEnv): ClosureDen | { reason: string } {
  if (tree.type === "name") {
    const den = denOfName(tree.text, env);
    return den ?? { reason: "lifting a name that is not a compiled function" };
  }
  if (tree.type === "lambda") {
    const name = env.anon.get(treeKey(tree));
    if (name === undefined) return { reason: "an anonymous function lifted (a later piece)" };
    return env.infos.has(name)
      ? { target: name, caps: [] }
      : { reason: "an anonymous function lifted (a later piece)" };
  }
  if (tree.type === "compose") {
    const name = env.syn.get(treeKey(tree));
    if (name === undefined || !env.infos.has(name)) {
      return { reason: "a composition outside the compiled slice" };
    }
    return { target: name, caps: [] };
  }
  if (tree.type === "bracket") {
    const inner = tree.inner;
    if (
      inner.type === "apply" ||
      inner.type === "name" ||
      inner.type === "lambda" ||
      inner.type === "compose"
    ) {
      return liftDen(inner, env);
    }
    return { reason: "lifting a form that is not a function" };
  }
  if (tree.type === "apply") {
    const { head, args } = spine(tree);
    if (head.type !== "name") return { reason: "lifting a form that is not a function" };
    return applyDen(head.text, expandArgs(args), env) ?? { reason: "lifting a form that is not a function" };
  }
  return { reason: "lifting a form that is not a function" };
}

function applyDen(headName: string, args: readonly Tree[], env: CheckEnv): ClosureDen | undefined {
  const den = denOfName(headName, env);
  if (den === undefined) return undefined;
  return { target: den.target, caps: [...den.caps, ...args] };
}

function targetInfo(den: ClosureDen, env: CheckEnv): FnInfo | undefined {
  const info = env.infos.get(den.target);
  return info?.kind === "fn" ? info : undefined;
}

function addressDen(tree: Tree, env: CheckEnv): ClosureDen | { reason: string } {
  if (tree.type === "name") {
    const info = env.infos.get(tree.text);
    if (info?.kind === "closure" && info.addressed && info.den !== undefined) return info.den;
    if (info?.kind === "fn") {
      return { reason: "@ takes an address; a bare function is not one (lift it with $ first)" };
    }
    return { reason: "taking @ of a name that is not a delay" };
  }
  if (tree.type === "marked" && tree.marks[0] === "$") return liftDen(tree.core, env);
  if (tree.type === "bracket") return addressDen(tree.inner, env);
  return { reason: "taking @ of a form that is not a delay" };
}

function markedDen(
  marks: readonly string[],
  core: Tree,
  env: CheckEnv,
): ClosureDen | { reason: string } {
  const key = marks.join(" ");
  if (key === "$" || key === "$ $" || key === "@ $") return liftDen(core, env);
  if (key === "@" || key === "$ @") return addressDen(core, env);
  return { reason: "a marked form outside the slice" };
}

function checkApplyDen(den: ClosureDen, args: readonly Tree[], env: CheckEnv): Check {
  const target = targetInfo(den, env);
  if (target === undefined) return { reason: "a name outside the compiled slice" };
  const total = den.caps.length + args.length;
  const all = [...den.caps, ...args];
  let voidable = 0;
  for (const t of all) if (argMayBeVoid(t, env)) voidable++;
  // Over-application is refused only when the present
  // count must pass the arity: a `!_` argument binds
  // nothing (the binding law), so a written count
  // above the arity can still land within it.
  if (total > target.arity && total - voidable > target.arity) {
    return { reason: "more arguments than the function takes" };
  }
  const seat = (expr: Tree, at: number): Check | undefined => {
    const c = checkExpr(expr, env);
    if ("reason" in c) return c;
    const want = target.params[at] ?? "int";
    if (want === "closure" && c.kind !== "closure") {
      return { reason: "a number where a function input goes" };
    }
    if (want === "seq" && c.kind !== "seq" && c.kind !== "int" && c.kind !== "uint") {
      return {
        reason:
          target.pattern !== undefined && c.kind === "struct"
            ? "a structure at a pattern seat (a later piece)"
            : "a function where a sequence goes",
      };
    }
    // A UInt at a number seat is a word at a word seat,
    // as on the WASM stage: the body's operations decide.
    if (want === "int" && c.kind !== "int" && c.kind !== "uint") {
      return {
        reason:
          c.kind === "seq"
            ? "a sequence where a number goes (a later piece)"
            : c.kind === "struct"
              ? "a structure where a number goes (a later piece)"
              : c.kind === "addr"
                ? "an address where a number goes (a later piece)"
                : "a function as an argument (a later piece)",
      };
    }
    // A call that may answer the function itself (the
    // binding law) is not refused here: its answer is
    // a present record — the partial application,
    // materialized by the force machinery — and a
    // record can be bound to any mouth, as any record
    // on a foreign seat is bound. What is refused is
    // an argument KNOWN to be a function at a seat
    // whose kind promises a value — the kind checks
    // above. (As on the WASM stage; treeMayAnswerFn
    // still governs the def-root conversion and the
    // substitution exclusion, where a function answer
    // changes what a definition is.)
    return undefined;
  };
  // The seat an argument is judged at is the seat it
  // LANDS on: a certainly-`!_` argument binds nothing
  // (it is not judged at all — no seat ever sees it),
  // and the arguments after it land one seat earlier
  // for each such vacancy before them, on every run.
  // A merely possible `!_` leaves the written seat in
  // place: the argument may land there, and the shift
  // check below guards the other landings.
  const cvBefore: number[] = [];
  {
    let n = 0;
    for (const t of all) {
      cvBefore.push(n);
      if (certainlyVoid(t, env)) n++;
    }
  }
  for (let i = 0; i < all.length; i++) {
    if (certainlyVoid(all[i] as Tree, env)) continue;
    const bad = seat(all[i] as Tree, i - (cvBefore[i] as number));
    if (bad !== undefined) return bad;
  }
  // The binding law compresses: a `!_` argument binds
  // nothing and the present ones shift left over the
  // mouths. A shift is refused only where it would
  // make the callee READ A SCALAR AS A RECORD while
  // its body runs: a pattern seat's projection and a
  // sequence or function seat's operations
  // dereference the value that lands on them, so a
  // scalar landing there — without the wrap its
  // written seat would have given it — would be read
  // as an address. Two conditions must both hold: the
  // scalar actually lands on such a seat, and the
  // shifted call still STANDS (every mouth bound or
  // defaulted), so the body runs with the shifted
  // binding. Where the shifted call does not stand,
  // its answer is the partial application's record
  // and the scalar only ever sits in it as a captured
  // value; a later force binds the captures by the
  // positions they then occupy, under that call's own
  // seat treatment. A certainly-`!_` argument is not
  // a shift at all: it vacates deterministically, so
  // the seat checks above judge every later argument
  // at the seat it lands on, and only a possible `!_`
  // leaves a landing open for this check to guard.
  // The other shifts stand outright: a record landing
  // on a scalar seat is
  // read as its address (a wrong number, never a
  // dereference), a scalar landing on a scalar seat
  // keeps its bits, and a wrapped scalar arrives as
  // a record wherever it lands. (The same rule as
  // the WASM stage's.)
  {
    const scalar = (k: string): boolean =>
      k === "int" || k === "uint" || k === "char" || k === "addr";
    const kinds: string[] = all.map((t) => {
      const c = checkExpr(t, env);
      return "reason" in c ? "seq" : c.kind;
    });
    // A certainly-`!_` argument is not a possible
    // shift: it vacates its place on every run, so
    // the arguments after it land deterministically
    // one seat earlier per vacancy — the seat checks
    // above already judged them there, and the wrap
    // at emission follows the same landing seat. Only
    // a merely possible `!_` leaves a landing open.
    const certain: boolean[] = all.map((t) => certainlyVoid(t, env));
    const voidable: boolean[] = all.map((t, i) => !certain[i] && argMayBeVoid(t, env));
    const totalBindings = total - certain.filter(Boolean).length;
    for (let i = 0; i < all.length; i++) {
      if (certain[i] || !scalar(kinds[i] as string)) continue;
      // The seat this argument lands on when every
      // merely possible `!_` before it is present (its
      // wrap at emission is placed by this seat).
      const base = i - (cvBefore[i] as number);
      const written = target.params[base] ?? "int";
      if (written === "seq") continue; // wrapped at its landing seat
      let vBefore = 0;
      for (let j = 0; j < i; j++) if (voidable[j]) vBefore++;
      if (vBefore === 0) continue;
      let vAfter = 0;
      for (let j = i + 1; j < all.length; j++) if (voidable[j]) vAfter++;
      for (let s = base - vBefore; s < base; s++) {
        const seatKind = target.params[s] ?? "int";
        if (
          !(target.pattern !== undefined && s === 0) &&
          seatKind !== "seq" &&
          seatKind !== "closure"
        ) {
          continue;
        }
        // Landing arg i on seat s drops exactly
        // base - s of the possible-`!_` arguments
        // before it; the ones after it are free, so
        // the binding count of such a subset ranges
        // over [totalBindings - (base - s) - vAfter,
        // totalBindings - (base - s)]. The body runs
        // only if one of those counts completes the
        // call.
        const dropped = base - s;
        const kMax = totalBindings - dropped;
        const kMin = kMax - vAfter;
        let completes = false;
        for (let k = Math.max(0, kMin); k <= Math.min(kMax, target.arity); k++) {
          if (completableAt(target, k)) {
            completes = true;
            break;
          }
        }
        if (completes) {
          return { reason: "a !_ argument could shift across seat kinds (a later piece)" };
        }
      }
    }
  }
  if (total < target.arity) {
    if (fillsByDefaults(target, total)) return target.result;
    // A `!_` among the captured arguments binds
    // nothing: the record holds only the present
    // ones, compressed in order (the binding law),
    // so a capture that may be `!_` is no longer
    // refused.
    return { kind: "closure", den: { target: den.target, caps: [...den.caps, ...args] } };
  }
  return target.result;
}

function bareName(tree: Tree): string | undefined {
  if (tree.type === "name") return tree.text;
  if (tree.type === "bracket") return bareName(tree.inner);
  return undefined;
}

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

function checkGet(tree: Extract<Tree, { type: "infix" }>, env: CheckEnv): Check {
  if (tree.right.type === "unit") return { kind: "int" };
  if (
    tree.right.type === "marked" &&
    (tree.right.marks[0] === "dynpos" || tree.right.marks[0] === "dynname")
  ) {
    return { reason: "a dynamic key of ' is outside this stage's slice (a later piece)" };
  }
  const key = staticKey(tree.right);
  if (key === undefined) return { reason: "a computed key of ' (a later piece)" };
  const c = checkExpr(tree.left, env);
  if ("reason" in c) return c;
  if (c.kind === "closure") return { reason: "a get on a function (a later piece)" };
  if (c.kind === "addr") {
    if (key.kind === "name") return { kind: "int" };
    if (key.kind === "pos") return { kind: "int" };
    if (key.kind === "one") {
      return key.at < 0
        ? { kind: "int" }
        : { kind: "seq", elem: { kind: "addr", width: c.width } };
    }
    if (key.from < 0 || (key.to !== undefined && key.to < 0)) return { kind: "int" };
    return key.to === undefined
      ? { kind: "addr", width: c.width }
      : { kind: "seq", elem: { kind: "addr", width: c.width } };
  }
  if (c.kind === "struct") {
    if (key.kind === "name") {
      const f = c.fields.find((x) => x.name === key.name);
      return f !== undefined ? f.kind : { kind: "int" };
    }
    if (key.kind === "pos") {
      const i = key.at < 0 ? c.fields.length + key.at : key.at;
      const f = i >= 0 && i < c.fields.length ? c.fields[i] : undefined;
      return f !== undefined ? f.kind : { kind: "int" };
    }
    if (key.kind === "one") {
      const i = key.at < 0 ? c.fields.length + key.at : key.at;
      const f = i >= 0 && i < c.fields.length ? c.fields[i] : undefined;
      return f !== undefined ? { kind: "struct", fields: [f] } : { kind: "int" };
    }
    const idx = sliceIndicesOf(c.fields.length, key.from, key.to);
    if (idx.length === 0) return { kind: "int" };
    return { kind: "struct", fields: idx.map((i) => c.fields[i] as { name: string; kind: CheckOk }) };
  }
  if (key.kind === "name") return { kind: "int" };
  if (c.kind === "int") return { kind: "int" };
  if (c.kind === "uint") return { kind: "uint" }; // a UInt scalar reads as a sequence of length 1
  if (key.kind === "pos") return c.elem ?? { kind: "int" };
  return { kind: "seq", ...(c.elem !== undefined ? { elem: c.elem } : {}) };
}

function checkAddrInfix(op: string, l: CheckOk, r: CheckOk): Check {
  if (
    l.kind === "seq" || l.kind === "struct" || l.kind === "closure" ||
    r.kind === "seq" || r.kind === "struct" || r.kind === "closure"
  ) {
    return { reason: "an address combined with a value that is not a number (a later piece)" };
  }
  if (LOGIC.has(op)) return { reason: "a logic operator over an address (a later piece)" };
  const la = l.kind === "addr" ? l : undefined;
  const ra = r.kind === "addr" ? r : undefined;
  if (COMPARE.has(op)) {
    return la !== undefined && ra !== undefined
      ? { kind: "int" }
      : { reason: "an address compared with a number (a later piece)" };
  }
  if (la !== undefined && ra !== undefined) {
    if (op === "/") return { kind: "int" };
    if (op === "+" || op === "-" || op === "%" || op === "&&" || op === "||" || op === ";;") {
      return { kind: "addr", width: la.width };
    }
    return { kind: "int" };
  }
  if (la !== undefined) {
    if (op === "*" || op === "<<") return { kind: "addr", width: la.width };
    return { kind: "int" };
  }
  return { kind: "int" };
}

function checkOutput(tree: Extract<Tree, { type: "infix" }>, env: CheckEnv): Check {
  const l = checkExpr(tree.left, env);
  if ("reason" in l) return l;
  if (l.kind === "closure") return { reason: "writing to a function address (a level mismatch)" };
  if (l.kind !== "addr") return { reason: "writing to a value that is not a place" };
  const r = checkExpr(tree.right, env);
  if ("reason" in r) return r;
  if (r.kind === "int" || r.kind === "uint" || r.kind === "addr") return { kind: "addr", width: l.width };
  if (
    r.kind === "seq" &&
    r.elem !== undefined &&
    (r.elem.kind === "int" || r.elem.kind === "uint" || r.elem.kind === "addr")
  ) {
    return { kind: "addr", width: l.width };
  }
  return { reason: "writing a value that is not a word or a row of words (a later piece)" };
}

function checkExpr(tree: Tree, env: CheckEnv): Check {
  switch (tree.type) {
    case "literal": {
      if (/^-?[0-9]+$/.test(tree.text)) {
        const v = BigInt(tree.text);
        return v < I64_MIN || v > I64_MAX
          ? { reason: "an Int literal outside the i64 range" }
          : { kind: "int" };
      }
      // A `0u` literal is a Char written by code point:
      // char literals are outside this slice, exactly as
      // the \a spelling is — refused, never miscompiled.
      if (/^-?0u[0-9A-Fa-f]+$/.test(tree.text)) {
        return { reason: "a char literal is outside the slice" };
      }
      // A `0r` / `0b` literal is a UInt: a bit-word on
      // the integer unit.
      if (uintOfLiteral(tree.text) !== undefined) return { kind: "uint" };
      const addr = addrOfLiteral(tree.text);
      if (addr !== undefined) return { kind: "addr", width: addr.width };
      if (tree.text.startsWith("-") && addrOfLiteral(tree.text.slice(1)) !== undefined) {
        return { kind: "int" };
      }
      return { reason: "not an Int literal" };
    }
    case "void":
      // The literal `!_`: a void pair, of the integer
      // family like a produced `!_`.
      return { kind: "int" };
    case "name": {
      const pk = env.params.get(tree.text);
      if (pk !== undefined) {
        return pk === "closure" ? { kind: "closure" } : pk === "seq" ? { kind: "seq" } : { kind: "int" };
      }
      const info = env.infos.get(tree.text);
      if (info === undefined) return { reason: "a name outside the compiled slice" };
      if (info.kind === "int") return { kind: "int" };
      if (info.kind === "uint") return { kind: "uint" };
      if (info.kind === "addr") return { kind: "addr", width: info.width };
      if (info.kind === "seq") {
        return { kind: "seq", ...(info.elem !== undefined ? { elem: info.elem } : {}) };
      }
      if (info.kind === "struct") return { kind: "struct", fields: info.fields };
      if (info.kind === "fn") return { kind: "closure", den: { target: tree.text, caps: [] } };
      return info.den !== undefined ? { kind: "closure", den: info.den } : { kind: "closure" };
    }
    case "bracket":
      return checkExpr(tree.inner, env);
    case "lambda": {
      const name = env.anon.get(treeKey(tree));
      return name !== undefined && env.infos.has(name)
        ? { kind: "closure", den: { target: name, caps: [] } }
        : { reason: "an anonymous function outside the compiled slice" };
    }
    case "compose": {
      const name = env.syn.get(treeKey(tree));
      return name !== undefined && env.infos.has(name)
        ? { kind: "closure", den: { target: name, caps: [] } }
        : { reason: "a composition outside the compiled slice" };
    }
    case "construct":
    case "product": {
      let elem: CheckOk | undefined;
      let mixed = false;
      for (const item of tree.items) {
        const c = checkExpr(item, env);
        if ("reason" in c) return c;
        if (elem === undefined && !mixed) elem = c;
        else if (JSON.stringify(elem) !== JSON.stringify(c)) mixed = true;
      }
      return { kind: "seq", ...(elem !== undefined && !mixed ? { elem } : {}) };
    }
    case "struct": {
      // A structure: its fields, in written order, each
      // with the kind its value compiles to. A field
      // whose value is certainly !_ is not in the
      // structure (the value stage drops it — ruling,
      // 2026-12-06), so it leaves the shape here too;
      // a field that may be !_ settles the shape at
      // runtime, and a compiled shape is static, so the
      // construction is outside the slice, by name. A
      // structure whose fields all drop answers !_ —
      // it checks as the scalar a certainly-!_ value
      // checks as, and its emission is the !_ pair.
      const fields: { name: string; kind: CheckOk }[] = [];
      for (const f of tree.fields) {
        const presence = fieldPresence(f.value, env);
        if (presence === "drops") continue;
        const c = checkExpr(f.value, env);
        if ("reason" in c) return c;
        if (presence === "open") return { reason: "a structure field that may be !_ (a later piece)" };
        fields.push({ name: f.name, kind: c });
      }
      if (fields.length === 0) return { kind: "int" };
      return { kind: "struct", fields };
    }
    case "marked": {
      const head = tree.marks[0];
      if (tree.marks.length === 1 && head === "-") {
        const c = checkExpr(tree.core, env);
        if ("reason" in c) return c;
        if (c.kind === "addr") return { kind: "int" };
        return c.kind === "int" || c.kind === "uint" ? c : { reason: "negating a function (a later piece)" };
      }
      if (tree.marks.length === 1 && head === "!!") {
        const c = checkExpr(tree.core, env);
        if ("reason" in c) return c;
        return c.kind === "int" || c.kind === "addr" || c.kind === "uint"
          ? c
          : { reason: "bit-not of a value that is not a word (a later piece)" };
      }
      if (head === "$" || head === "@") {
        const den = markedDen(tree.marks, tree.core, env);
        if (!("reason" in den)) return { kind: "closure", den };
        const name = bareName(tree.core);
        if (name !== undefined && env.params.get(name) === "closure") {
          return { kind: "closure" };
        }
        return den;
      }
      return { reason: "a marked form outside the slice" };
    }
    case "infix": {
      if (tree.op === "'") return checkGet(tree, env);
      if (tree.op === "#") return checkOutput(tree, env);
      const lc = checkExpr(tree.left, env);
      if ("reason" in lc) return lc;
      const rc = checkExpr(tree.right, env);
      if ("reason" in rc) return rc;
      if (lc.kind === "addr" || rc.kind === "addr") {
        if (
          !INT_BINOP.has(tree.op) && !COMPARE.has(tree.op) && !LOGIC.has(tree.op) &&
          !ADDR_EXTRA.has(tree.op)
        ) {
          return { reason: `the operator ${tree.op} is outside the slice` };
        }
        if (
          COMPARE.has(tree.op) &&
          tree.left.type === "infix" &&
          ORDERING.has(tree.left.op)
        ) {
          return { reason: "a comparison chain over an address (a later piece)" };
        }
        return checkAddrInfix(tree.op, lc, rc);
      }
      if (!INT_BINOP.has(tree.op) && !COMPARE.has(tree.op) && !LOGIC.has(tree.op)) {
        return { reason: `the operator ${tree.op} is outside the slice` };
      }
      for (const c of [lc, rc]) {
        if (c.kind === "seq") return { reason: "a sequence as an operand (a later piece)" };
        if (c.kind === "struct") return { reason: "a structure as an operand (a later piece)" };
        if (c.kind !== "int" && c.kind !== "uint") return { reason: "a function as an operand (a later piece)" };
      }
      if (
        COMPARE.has(tree.op) &&
        tree.left.type === "infix" &&
        ORDERING.has(tree.left.op)
      ) {
        // A three-term chain over a UInt: the value
        // stage's chain case is Int-only, so the chain
        // stays outside the slice.
        const ac = checkExpr(tree.left.left, env);
        const bc = checkExpr(tree.left.right, env);
        if (
          (!("reason" in ac) && ac.kind === "uint") ||
          (!("reason" in bc) && bc.kind === "uint") ||
          rc.kind === "uint"
        ) {
          return { reason: "a comparison chain over a UInt (a later piece)" };
        }
      }
      // A UInt on either side keeps the word birth
      // through the operation, as on the WASM stage.
      if (lc.kind === "uint" || rc.kind === "uint") return { kind: "uint" };
      return { kind: "int" };
    }
    case "apply": {
      const { head, args: rawArgs } = spine(tree);
      if (isFoldHead(head)) {
        if (rawArgs.length !== 1) return { reason: "a fold over a row of arguments (a later piece)" };
        const c = checkExpr(rawArgs[0] as Tree, env);
        if ("reason" in c) return c;
        if (c.kind === "closure") return { reason: "a fold over a function (a later piece)" };
        if (c.kind === "addr") return c;
        if (c.kind === "uint") return c; // over a UInt, a fold answers the UInt itself
        if (c.kind === "seq" && c.elem?.kind === "addr") {
          return { reason: "a fold over addresses (a later piece)" };
        }
        if (c.kind === "seq" && c.elem?.kind === "uint") return { kind: "uint" };
        return { kind: "int" };
      }
      if (head.type === "name") {
        if (env.params.has(head.text)) {
          return { reason: "applying a parameter, a function input (a later piece)" };
        }
        const info = env.infos.get(head.text);
        if (info === undefined) return { reason: "a name outside the compiled slice" };
        if (info.kind === "int" || info.kind === "uint" || info.kind === "seq" || info.kind === "struct" || info.kind === "addr") return { reason: "applying a value" };
        const den = info.kind === "fn" ? { target: head.text, caps: [] } : info.den;
        if (den === undefined) {
          return { reason: "applying a closure whose target is not static (a later piece)" };
        }
        return checkApplyDen(den, spreadArgs(den, rawArgs, env), env);
      }
      if (head.type === "marked" && (head.marks[0] === "@" || head.marks[0] === "$")) {
        const args = expandArgs(rawArgs);
        const den = markedDen(head.marks, head.core, env);
        if (!("reason" in den)) return checkApplyDen(den, spreadArgs(den, rawArgs, env), env);
        const name = bareName(head.core);
        if (name !== undefined && env.params.get(name) === "closure") {
          for (const arg of args) {
            const c = checkExpr(arg, env);
            if ("reason" in c) return c;
          }
          return { kind: "int" };
        }
        const coreCheck = checkExpr(head.core, env);
        if (!("reason" in coreCheck) && coreCheck.kind === "closure") {
          for (const arg of args) {
            const c = checkExpr(arg, env);
            if ("reason" in c) return c;
          }
          return { kind: "int" };
        }
        return den;
      }
      if (head.type === "bracket" || head.type === "compose" || head.type === "lambda") {
        const inner = checkExpr(head, env);
        if ("reason" in inner) return inner;
        if (inner.kind === "closure" && inner.den !== undefined) {
          return checkApplyDen(inner.den, spreadArgs(inner.den, rawArgs, env), env);
        }
        return { reason: "applying a form that is not a static function (a later piece)" };
      }
      return { reason: "an inline function applied (a later piece)" };
    }
    default:
      return { reason: "a form outside the slice" };
  }
}

function defShape(tree: Tree): {
  params: readonly string[] | undefined;
  pattern?: readonly PatternElem[];
  rows?: readonly ParamRow[];
  reason?: string;
} {
  if (tree.type !== "lambda") return { params: undefined };
  if (tree.pattern !== undefined) return { params: undefined, pattern: tree.pattern };
  if (tree.seats !== undefined) {
    // A mixed header's bracket seats wait for the
    // per-seat pattern prologue to be ported here.
    if (tree.seats.some((s) => s.type === "bracket")) {
      return { params: undefined, reason: "a bracket seat in a mixed parameter header (a later piece)" };
    }
    return { params: undefined, rows: tree.seats };
  }
  if (tree.rows !== undefined) {
    if (tree.rows.some((r) => r.type === "bracket")) {
      return { params: undefined, reason: "a bracket row in a parameter block (a later piece)" };
    }
    return { params: undefined, rows: tree.rows };
  }
  return { params: tree.params };
}

function patternNames(elems: readonly unknown[], out: Set<string>): void {
  for (const el of elems) {
    const e = el as { type?: string; name?: string; elems?: unknown[] };
    if (e.name !== undefined) out.add(e.name);
    if (e.elems !== undefined) patternNames(e.elems, out);
  }
}

/** The names one seat binds, in order. */
function seatNames(seat: ParamRow): string[] {
  if (seat.type === "name") return [seat.name];
  const names = new Set<string>();
  patternNames(seat.elems, names);
  return [...names];
}

function collectSpreads(elems: readonly PatternElem[], out: Set<string>): void {
  for (const el of elems) {
    const e = el as { type?: string; name?: string; elems?: PatternElem[] };
    if (e.type === "spread" && e.name !== undefined) out.add(e.name);
    if (e.elems !== undefined) collectSpreads(e.elems, out);
  }
}

function scanParamNeeds(
  body: Tree,
  params: readonly string[],
): Map<string, Set<ParamKind>> {
  const needs = new Map<string, Set<ParamKind>>();
  const add = (name: string, kind: ParamKind, active: ReadonlySet<string>): void => {
    if (!active.has(name)) return;
    let s = needs.get(name);
    if (s === undefined) needs.set(name, (s = new Set()));
    s.add(kind);
  };
  const children = (tree: Tree, active: ReadonlySet<string>, denote: ParamKind | undefined): void => {
    for (const v of Object.values(tree)) {
      if (Array.isArray(v)) {
        for (const x of v) {
          if (typeof x === "object" && x !== null && "type" in x) walk(x as Tree, active, denote);
        }
      } else if (typeof v === "object" && v !== null && "type" in v) {
        walk(v as Tree, active, denote);
      }
    }
  };
  const walk = (tree: Tree, active: ReadonlySet<string>, denote: ParamKind | undefined): void => {
    if (tree.type === "name") {
      add(tree.text, denote ?? "int", active);
      return;
    }
    if (tree.type === "lambda") {
      const inner = new Set(active);
      for (const p of tree.params) inner.delete(p);
      if (tree.pattern !== undefined) {
        const bound = new Set<string>();
        patternNames(tree.pattern, bound);
        for (const b of bound) inner.delete(b);
      }
      walk(tree.body as Tree, inner, undefined);
      return;
    }
    if (tree.type === "marked" && (tree.marks[0] === "$" || tree.marks[0] === "@")) {
      walk(tree.core, active, "closure");
      return;
    }
    if (tree.type === "infix" && tree.op === "'") {
      walk(tree.left, active, "seq");
      return;
    }
    if (tree.type === "apply" && isFoldHead(tree.fn)) {
      walk(tree.arg, active, "seq");
      return;
    }
    if (denote === "closure" && tree.type === "apply") {
      walk(tree.fn, active, "closure");
      walk(tree.arg, active, undefined);
      return;
    }
    children(tree, active, denote === "closure" && tree.type === "bracket" ? "closure" : undefined);
  };
  walk(body, new Set(params), undefined);
  return needs;
}

function composeFnInfo(
  tree: Extract<Tree, { type: "compose" }>,
  infos: ReadonlyMap<string, DefInfo>,
  anon: ReadonlyMap<string, string>,
  syn: ReadonlyMap<string, string>,
): { info: DefInfo } | { reason: string } {
  const env: CheckEnv = { params: new Map(), infos, anon, syn };
  const dens: ClosureDen[] = [];
  for (const stage of tree.stages) {
    const d = liftDen(stage, env);
    if ("reason" in d) return d;
    dens.push(d);
  }
  const targets: FnInfo[] = [];
  for (const d of dens) {
    const t = targetInfo(d, env);
    if (t === undefined) return { reason: "a name outside the compiled slice" };
    targets.push(t);
  }
  for (const d of dens) {
    const c = checkApplyDen(d, [], env);
    if ("reason" in c) return c;
  }
  const first = targets[0] as FnInfo;
  const firstDen = dens[0] as ClosureDen;
  const remaining = first.arity - firstDen.caps.length;
  if (remaining < 1) return { reason: "a composition whose first stage takes no input" };
  if (remaining > 8) return { reason: "more than eight mouths (a later piece)" };
  for (let i = 1; i < dens.length; i++) {
    const t = targets[i] as FnInfo;
    const den = dens[i] as ClosureDen;
    if (t.arity - den.caps.length !== 1) {
      return { reason: "a composition stage that does not take exactly one input (a later piece)" };
    }
    if ((t.params[den.caps.length] ?? "int") !== "int") {
      return { reason: "a composition stage whose input is a function (a later piece)" };
    }
    if ((targets[i - 1] as FnInfo).result.kind !== "int") {
      return { reason: "a composition stage handing a function to the next stage (a later piece)" };
    }
  }
  return {
    info: {
      kind: "fn",
      arity: remaining,
      result: (targets[targets.length - 1] as FnInfo).result,
      params: first.params.slice(firstDen.caps.length),
    },
  };
}

function checkBody(body: BlockBody, env: CheckEnv): Check {
  const rows = body.rows;
  if (!rows.some((r) => r.type === "branch")) {
    let last: Check = { kind: "int" };
    for (const row of rows) {
      if (row.type !== "row") continue;
      const c = checkExpr(row.tree, env);
      if ("reason" in c) return c;
      last = c;
    }
    return last;
  }
  let result: CheckOk | undefined;
  const merge = (c: CheckOk): { reason: string } | undefined => {
    if (result === undefined) {
      result = c;
      return undefined;
    }
    if (result.kind !== c.kind) {
      return { reason: "block branches answering different kinds (a later piece)" };
    }
    if (
      result.kind === "closure" &&
      c.kind === "closure" &&
      JSON.stringify(result.den) !== JSON.stringify(c.den)
    ) {
      result = { kind: "closure" };
    }
    return undefined;
  };
  for (const row of rows) {
    if (row.type === "row") {
      const c = checkExpr(row.tree, env);
      if ("reason" in c) return c;
      const bad = merge(c);
      if (bad !== undefined) return bad;
      continue;
    }
    const cc = checkExpr(row.cond, env);
    if ("reason" in cc) return cc;
    if (cc.kind !== "int") return { reason: "a branch condition that is a function (a later piece)" };
    const cv = row.value.type === "block" ? checkBody(row.value, env) : checkExpr(row.value, env);
    if ("reason" in cv) return cv;
    const bad = merge(cv);
    if (bad !== undefined) return bad;
  }
  return result ?? { kind: "int" };
}

function defInfo(
  tree: Tree,
  infos: ReadonlyMap<string, DefInfo>,
  anon: ReadonlyMap<string, string>,
  syn: ReadonlyMap<string, string>,
): { info: DefInfo } | { reason: string } {
  const shape = defShape(tree);
  if (shape.reason !== undefined) return { reason: shape.reason };
  if (shape.pattern !== undefined) {
    if (tree.type !== "lambda") return { reason: "a form outside the slice" };
    const bound = new Set<string>();
    patternNames(shape.pattern, bound);
    const spreads = new Set<string>();
    collectSpreads(shape.pattern, spreads);
    const needs = scanParamNeeds(tree.body as Tree, [...bound]);
    const kinds = new Map<string, ParamKind>();
    for (const p of bound) {
      if (spreads.has(p)) {
        kinds.set(p, "seq");
        continue;
      }
      const s = needs.get(p);
      if (s !== undefined && s.size > 1) {
        return {
          reason: s.has("seq")
            ? "a parameter used as both a sequence and something else (a later piece)"
            : "a parameter used as both a number and a function input (a later piece)",
        };
      }
      kinds.set(p, s?.has("closure") === true ? "closure" : s?.has("seq") === true ? "seq" : "int");
    }
    const env: CheckEnv = { params: kinds, infos, anon, syn };
    const c = tree.body.type === "block" ? checkBody(tree.body, env) : checkExpr(tree.body, env);
    if ("reason" in c) return c;
    const result: CheckOk =
      c.kind === "closure" &&
      c.den !== undefined &&
      c.den.caps.some((cap) => mentionsAny(cap, bound))
        ? { kind: "closure" }
        : c;
    return {
      info: { kind: "fn", arity: 1, result, params: ["seq"], pattern: shape.pattern },
    };
  }
  if (shape.rows !== undefined) {
    if (tree.type !== "lambda") return { reason: "a form outside the slice" };
    const rows = shape.rows.filter(
      (r): r is Extract<ParamRow, { type: "name" }> => r.type === "name",
    );
    const names = rows.map((r) => r.name);
    const needs = scanParamNeeds(tree.body as Tree, names);
    for (const r of rows) {
      if (r.default !== undefined) {
        const dn = scanParamNeeds(r.default, names);
        for (const [k, v] of dn) {
          const cur = needs.get(k) ?? new Set<ParamKind>();
          for (const x of v) cur.add(x);
          needs.set(k, cur);
        }
      }
    }
    const kinds = new Map<string, ParamKind>();
    for (const p of names) {
      const s = needs.get(p);
      if (s !== undefined && s.size > 1) {
        return {
          reason: s.has("seq")
            ? "a parameter used as both a sequence and something else (a later piece)"
            : "a parameter used as both a number and a function input (a later piece)",
        };
      }
      kinds.set(p, s?.has("closure") === true ? "closure" : s?.has("seq") === true ? "seq" : "int");
    }
    const env: CheckEnv = { params: kinds, infos, anon, syn };
    const c = tree.body.type === "block" ? checkBody(tree.body, env) : checkExpr(tree.body, env);
    if ("reason" in c) return c;
    const result: CheckOk =
      c.kind === "closure" &&
      c.den !== undefined &&
      c.den.caps.some((cap) => mentionsAny(cap, new Set(names)))
        ? { kind: "closure" }
        : c;
    const defaults = rows.map((r) => r.default);
    if (!defaults.some((d) => d !== undefined)) {
      // No default anywhere: the pair convention has
      // nothing to fill, and the function is a plain
      // one (a vanished argument already stops the
      // call at the call site).
      return {
        info: {
          kind: "fn",
          arity: names.length,
          result,
          params: names.map((p) => kinds.get(p) as ParamKind),
        },
      };
    }
    if (names.length > 4) {
      // (value, flag) pairs travel two to a register
      // pair; eight registers hold four mouths.
      return { reason: "more than four mouths with defaults (a later piece)" };
    }
    return {
      info: {
        kind: "fn",
        arity: names.length,
        result,
        params: names.map((p) => kinds.get(p) as ParamKind),
        defaults,
      },
    };
  }
  if (shape.params !== undefined) {
    if (tree.type !== "lambda") return { reason: "a form outside the slice" };
    if (shape.params.length > 8) return { reason: "more than eight mouths (a later piece)" };
    const needs = scanParamNeeds(tree.body as Tree, shape.params);
    const kinds = new Map<string, ParamKind>();
    for (const p of shape.params) {
      const s = needs.get(p);
      if (s !== undefined && s.size > 1) {
        return {
          reason: s.has("seq")
            ? "a parameter used as both a sequence and something else (a later piece)"
            : "a parameter used as both a number and a function input (a later piece)",
        };
      }
      kinds.set(p, s?.has("closure") === true ? "closure" : s?.has("seq") === true ? "seq" : "int");
    }
    const env: CheckEnv = { params: kinds, infos, anon, syn };
    const c = tree.body.type === "block" ? checkBody(tree.body, env) : checkExpr(tree.body, env);
    if ("reason" in c) return c;
    const result: CheckOk =
      c.kind === "closure" &&
      c.den !== undefined &&
      c.den.caps.some((cap) => mentionsAny(cap, new Set(shape.params)))
        ? { kind: "closure" }
        : c;
    return {
      info: {
        kind: "fn",
        arity: shape.params.length,
        result,
        params: shape.params.map((p) => kinds.get(p) as ParamKind),
      },
    };
  }
  const env: CheckEnv = { params: new Map(), infos, anon, syn };
  const c = checkExpr(tree, env);
  if ("reason" in c) return c;
  if (c.kind === "int") return { info: { kind: "int", neverVoid: !mayBeVoid(tree, env) } };
  if (c.kind === "uint") return { info: { kind: "uint", neverVoid: !mayBeVoid(tree, env) } };
  if (c.kind === "addr") {
    return { info: { kind: "addr", neverVoid: !mayBeVoid(tree, env), width: c.width } };
  }
  if (c.kind === "seq") {
    return {
      info: {
        kind: "seq",
        neverVoid: !mayBeVoid(tree, env),
        ...(c.elem !== undefined ? { elem: c.elem } : {}),
      },
    };
  }
  if (c.kind === "struct") {
    return { info: { kind: "struct", neverVoid: !mayBeVoid(tree, env), fields: c.fields } };
  }
  const addressed =
    (tree.type === "marked" && tree.marks[0] === "$") ||
    (tree.type === "name" &&
      (infos.get(tree.text)?.kind === "closure" &&
        (infos.get(tree.text) as { addressed: boolean }).addressed)) ||
    (tree.type === "bracket" && tree.inner.type === "marked" && tree.inner.marks[0] === "$");
  return {
    info: {
      kind: "closure",
      ...(c.den !== undefined ? { den: c.den } : {}),
      addressed: Boolean(addressed),
      result:
        c.den !== undefined
          ? ((infos.get(c.den.target) as { result: CheckOk } | undefined)?.result ?? { kind: "int" })
          : { kind: "int" },
    },
  };
}

/** The structural key of a syntax tree: two trees
 *  with the same shape and text share a key, wherever
 *  they were written. Row line numbers are not part
 *  of a tree's identity. Synthetic functions are
 *  interned by this key — the same point-free chain
 *  or anonymous lambda, written twice, is one
 *  function at one address. */
function treeKey(tree: Tree): string {
  return JSON.stringify(tree, (k, v) => (k === "line" ? undefined : v));
}

function collectSynthetics(roots: readonly Tree[]): {
  anon: Map<string, string>;
  syn: Map<string, string>;
  reps: Map<string, Tree>;
} {
  const anon = new Map<string, string>();
  const syn = new Map<string, string>();
  const reps = new Map<string, Tree>();
  const walk = (tree: Tree): void => {
    if (tree.type === "lambda" && !anon.has(treeKey(tree))) {
      const name = `anon#${anon.size}`;
      anon.set(treeKey(tree), name);
      reps.set(name, tree);
    }
    if (tree.type === "compose" && !syn.has(treeKey(tree))) {
      const name = `syn#${syn.size}`;
      syn.set(treeKey(tree), name);
      reps.set(name, tree);
    }
    for (const v of Object.values(tree)) {
      if (Array.isArray(v)) {
        for (const x of v) {
          if (typeof x === "object" && x !== null && "type" in x) walk(x as Tree);
        }
      } else if (typeof v === "object" && v !== null && "type" in v) {
        walk(v as Tree);
      }
    }
  };
  for (const r of roots) walk(r);
  return { anon, syn, reps };
}

/* ------------------------------------------------------------------ */
/* The emit layer. Every expression leaves a pair in (a0, a1): the   */
/* value and its present flag. Operands live on the stack in         */
/* 16-byte pair slots (value at 0, flag at 8); with N pairs pushed,  */
/* pair i's value is at byte offset 16*(N-1-i) from sp.              */
/* ------------------------------------------------------------------ */

interface REmit {
  readonly a: Asm;
  readonly infos: ReadonlyMap<string, DefInfo>;
  readonly anon: ReadonlyMap<string, string>;
  readonly syn: ReadonlyMap<string, string>;
  readonly index: ReadonlyMap<string, number>;
  readonly fnNames: readonly string[];
  readonly params: ReadonlyMap<string, ParamKind>;
  /** Frame slots by name: the value's offset from
   *  the frame pointer, and the flag's offset when
   *  the flag is a real slot (pattern seats and
   *  defaulted mouths); otherwise the flag is the
   *  constant 1. */
  readonly slots: ReadonlyMap<string, { v: number; f?: number }>;
  /** The shared-value dirty word's address, when
   *  the program has any shared definition: a store
   *  made from inside a call sets it, and the next
   *  depth-0 boundary leaves its delay-stack
   *  segment standing instead of reclaiming it. */
  readonly memoDirty: bigint | undefined;
  /** Definitions proven to answer a present value
   *  on every path (the greatest fixpoint over the
   *  settled table, as on the WASM stage). A branch
   *  arm whose value calls one can never fall
   *  through on `!_`, so that call may be emitted
   *  as a tail call without changing what the
   *  block answers. */
  readonly neverVoid: ReadonlySet<string>;
  /** The shared (memoized) value definitions: a
   *  tail reference to one enters it through its
   *  wrapper (`def:`), where the shared value
   *  lives, exactly as on the WASM stage. */
  readonly memoNames: ReadonlySet<string>;
  /** The definitions that have a raw twin
   *  (`raw:`): every compiled definition except
   *  the inputs, whose leaf is its wrapper alone. */
  readonly rawNames: ReadonlySet<string>;
  /** The frame the body being emitted stands in:
   *  its size and the saved return address / frame
   *  pointer's offsets from the frame pointer. A
   *  tail call tears exactly this frame down and
   *  jumps, leaving the wrapper that entered the
   *  chain to answer for the result. Set only
   *  while a raw twin's body is emitted. */
  readonly tailFrame?: {
    readonly frame: number;
    readonly raOff: number;
    readonly savedOff: number;
  };
}

function checkEnvOf(e: REmit): CheckEnv {
  return { params: e.params, infos: e.infos, anon: e.anon, syn: e.syn };
}

function voidEnvOf(e: REmit): VoidEnv {
  return {
    params: new Set([...e.params.keys(), ...e.slots.keys()]),
    cenv: checkEnvOf(e),
    neverVoid: e.neverVoid,
  };
}

/** Tear the current raw frame down (restore the
 *  return address and the caller's frame pointer,
 *  reset the stack) and jump to `label` without
 *  linking: the jump's target returns straight to
 *  this function's wrapper, whose boundary owns
 *  the chain's result. The argument registers are
 *  the caller's care — this sequence reads only
 *  the frame and t6. */
function emitTailJump(e: REmit, label: string): void {
  const a = e.a;
  const tf = e.tailFrame as { frame: number; raOff: number; savedOff: number };
  a.emit(ld(RA, FP, tf.raOff));
  a.emit(ld(T6, FP, tf.savedOff));
  a.emit(addi(SP, FP, tf.frame));
  a.emit(mv(FP, T6));
  a.jal(ZERO, label);
}

function pushPair(a: Asm): void {
  a.emit(addi(SP, SP, -16));
  a.emit(sd(A0, SP, 0));
  a.emit(sd(A1, SP, 8));
}

function dropPairs(a: Asm, n: number): void {
  if (n > 0) a.emit(addi(SP, SP, 16 * n));
}

const pairValOff = (n: number, i: number): number => 16 * (n - 1 - i);
const pairFlagOff = (n: number, i: number): number => 16 * (n - 1 - i) + 8;

/** Bump-allocate `sizeReg` bytes; the base lands in
 *  t6. Clobbers t2, t4, t6 (and reads sizeReg, which
 *  must be none of those). */
function emitAlloc(a: Asm, sizeReg: number): void {
  a.li(T4, HEAP_CELL);
  a.emit(ld(T6, T4, 0));
  a.emit(add(T2, T6, sizeReg));
  a.emit(sd(T2, T4, 0));
}

/** Push `sizeReg` bytes on the delay stack; the
 *  record's base lands in t6. The delay stack grows
 *  down from under the dynamic-force scratch; an
 *  evaluation's records live between its base and
 *  the pointer, and the boundary snapshot at a
 *  definition (see the module header) is what lets
 *  the region be reused. Clobbers t4, t6 (and reads
 *  sizeReg, which must be neither). */
function emitAllocDelay(a: Asm, sizeReg: number): void {
  a.li(T4, DSP_CELL);
  a.emit(ld(T6, T4, 0));
  a.emit(sub(T6, T6, sizeReg));
  a.emit(sd(T6, T4, 0));
}

/** Compact the `total` pair slots on the stack in
 *  place under the binding law: a `!_` pair binds
 *  nothing, so the present pairs' values shift down
 *  over the void ones, in order. Leaves the present
 *  count in t2; clobbers t0, t1, t3, t4. The slots'
 *  flags are not rewritten — only the first `count`
 *  value slots are read afterwards. */
function compactStackPairs(a: Asm, total: number): void {
  const loop = a.uniq("cmpct");
  const done = a.uniq("cmpctD");
  const next = a.uniq("cmpctN");
  a.li(T1, 0n);
  a.li(T2, 0n);
  a.emit(addi(T3, SP, pairValOff(total, 0))); // the first pair's value slot
  a.emit(mv(T4, T3));
  a.here(loop);
  a.li(T0, BigInt(total));
  a.branch(5, T1, T0, done); // bge i, total
  a.emit(ld(T0, T3, 8)); // the pair's flag
  a.beqz(T0, next);
  a.emit(ld(T0, T3, 0));
  a.emit(sd(T0, T4, 0));
  a.emit(addi(T4, T4, -16)); // the next pair slot down (the stack grows down)
  a.emit(addi(T2, T2, 1));
  a.here(next);
  a.emit(addi(T3, T3, -16));
  a.emit(addi(T1, T1, 1));
  a.j(loop);
  a.here(done);
}

/** Build a delay record from the `total` pair slots
 *  on the stack under the binding law: a `!_` pair
 *  binds nothing, so the stack is compacted first
 *  and the record holds the present values only —
 *  and when none is present, the record is the
 *  function's static object, so a lift of a call
 *  whose arguments all vanished is the bare function
 *  itself. Leaves (record, 1) in (a0, a1); the stack
 *  is left as it was. */
function buildRecordCompressed(
  a: Asm,
  fnIndex: number,
  arity: number,
  total: number,
  addressed: 0 | 1,
): void {
  const end = a.uniq("lift");
  const labels = new Map<number, string>();
  compactStackPairs(a, total);
  for (let k = total; k >= 0; k--) {
    const at = a.uniq("liftK");
    labels.set(k, at);
    a.li(T0, BigInt(k));
    a.beq(T2, T0, at);
  }
  a.j(end); // unreachable: the count always matches
  for (let k = total; k >= 0; k--) {
    a.here(labels.get(k) as string);
    buildRecordFromStack(a, fnIndex, arity, k, total, addressed);
    a.j(end);
  }
  a.here(end);
}

/** Build a delay record from the values of the first
 *  `nCaps` pair slots currently on the stack (of
 *  `total` pairs pushed). Leaves (record, 1) in
 *  (a0, a1); the stack is left as it was. A record
 *  with no captured values is not built at all: a
 *  bare function value is the function's static
 *  object, one per function and addressed flag, laid
 *  at the heap's bottom by the entry code and never
 *  overwritten — the same function, lifted anywhere,
 *  is the same address. A record with captured
 *  values is pushed on the delay stack. */
function buildRecordFromStack(
  a: Asm,
  fnIndex: number,
  arity: number,
  nCaps: number,
  total: number,
  addressed: 0 | 1,
): void {
  if (nCaps === 0) {
    a.li(A0, STATIC_BASE + BigInt(fnIndex * 64 + addressed * 32));
    a.li(A1, 1n);
    return;
  }
  a.li(T0, BigInt((4 + nCaps) * 8));
  emitAllocDelay(a, T0);
  a.li(T1, BigInt(fnIndex));
  a.emit(sd(T1, T6, 0));
  a.li(T1, BigInt(arity));
  a.emit(sd(T1, T6, 8));
  a.li(T1, BigInt(nCaps));
  a.emit(sd(T1, T6, 16));
  a.li(T1, BigInt(addressed));
  a.emit(sd(T1, T6, 24));
  for (let i = 0; i < nCaps; i++) {
    a.emit(ld(T1, SP, pairValOff(total, i)));
    a.emit(sd(T1, T6, (4 + i) * 8));
  }
  a.emit(mv(A0, T6));
  a.li(A1, 1n);
}

/** Emit a comparison of x and y into rd as 0/1. */
function emitCmpReg(a: Asm, op: string, rd: number, x: number, y: number, unsigned: boolean): void {
  switch (op) {
    case "<": a.emit(unsigned ? sltu(rd, x, y) : slt(rd, x, y)); return;
    case ">": a.emit(unsigned ? sltu(rd, y, x) : slt(rd, y, x)); return;
    case "<=":
      a.emit(unsigned ? sltu(rd, y, x) : slt(rd, y, x));
      a.emit(xori(rd, rd, 1));
      return;
    case ">=":
      a.emit(unsigned ? sltu(rd, x, y) : slt(rd, x, y));
      a.emit(xori(rd, rd, 1));
      return;
    case "!=":
    case "!==":
      a.emit(xor_(rd, x, y));
      a.emit(sltu(rd, ZERO, rd)); // rd = (x ^ y) != 0
      return;
    default: // "=", "=="
      a.emit(xor_(rd, x, y));
      a.emit(iType(1, rd, 3, rd, 0x13)); // sltiu rd, rd, 1 — rd == 0
      return;
  }
}

/** Emit the instructions computing a tree's pair
 *  in (a0, a1). With `tail`, the pair the tree
 *  computes is the function's own answer, flowing
 *  verbatim to its return: a call standing here
 *  may tear the raw frame down and jump to the
 *  callee's raw twin instead of calling, so a
 *  chain of tail calls runs in constant stack
 *  under the one outermost wrapper. The caller
 *  passes tail only where that flow already holds
 *  — a body root, a block's default row — or
 *  where tailEligible has proven the tree can
 *  never answer `!_` (a branch arm, whose `!_`
 *  would have fallen through). */
function emit(e: REmit, tree: Tree, tail = false, site = false): void {
  const a = e.a;
  const env = checkEnvOf(e);
  switch (tree.type) {
    case "literal": {
      if (/^-?[0-9]+$/.test(tree.text)) {
        a.li(A0, BigInt(tree.text));
        a.li(A1, 1n);
        return;
      }
      const uintLit = uintOfLiteral(tree.text);
      if (uintLit !== undefined) {
        // A UInt literal: the word itself, as the signed
        // word of the same bits.
        const bits = uintLit >= 2n ** 63n ? uintLit - 2n ** 64n : uintLit;
        a.li(A0, bits);
        a.li(A1, 1n);
        return;
      }
      const addr = addrOfLiteral(tree.text);
      if (addr !== undefined) {
        a.liu(A0, addr.at);
        a.li(A1, 1n);
        return;
      }
      a.li(A0, 0n); // a negated address spelling: !_
      a.li(A1, 0n);
      return;
    }
    case "void":
      // The literal `!_`: the void pair itself.
      a.li(A0, 0n);
      a.li(A1, 0n);
      return;
    case "name": {
      const slot = e.slots.get(tree.text);
      if (slot !== undefined) {
        a.emit(ld(A0, FP, slot.v));
        if (slot.f !== undefined) a.emit(ld(A1, FP, slot.f));
        else a.li(A1, 1n);
        return;
      }
      const info = e.infos.get(tree.text);
      if (info?.kind === "fn") {
        // A bare function value is the function's
        // static object (addressed flag 0), never a
        // call: calling it would run it on whatever
        // the argument registers happen to hold, and
        // the arithmetic answer would stand where a
        // delay record belongs — a dynamic force
        // would then read a record's fields out of
        // unrelated memory. The WASM stage builds
        // the record the same way.
        buildRecordFromStack(a, e.index.get(tree.text) as number, info.arity, 0, 0, 0);
        return;
      }
      if (tail && e.tailFrame !== undefined) {
        // A shared value definition is entered
        // through its wrapper even in tail
        // position: the pair the wrapper answers
        // is the raw twin's own, read from the
        // cell once it stands. Any other compiled
        // definition is entered at its raw twin;
        // an input has no twin and keeps its leaf.
        const label = e.memoNames.has(tree.text)
          ? `def:${tree.text}`
          : e.rawNames.has(tree.text)
            ? `raw:${tree.text}`
            : `def:${tree.text}`;
        emitTailJump(e, label);
        return;
      }
      a.jal(RA, `def:${tree.text}`);
      return;
    }
    case "bracket":
      emit(e, tree.inner, tail, site);
      return;
    case "lambda":
    case "compose": {
      const name = tree.type === "lambda" ? e.anon.get(treeKey(tree)) : e.syn.get(treeKey(tree));
      const info = name !== undefined ? e.infos.get(name) : undefined;
      if (name === undefined || info?.kind !== "fn") throw new Error("emit: synthetic outside the slice");
      buildRecordFromStack(a, e.index.get(name) as number, info.arity, 0, 0, 0);
      return;
    }
    case "construct":
    case "product":
      emitSeqBuild(e, tree.items);
      return;
    case "struct": {
      // The record holds the fields the checker kept:
      // a certainly-!_ field is not in the structure
      // (ruling, 2026-12-06), and a structure whose
      // fields all drop answers !_ itself.
      const env = checkEnvOf(e);
      const kept = tree.fields.filter((f) => fieldPresence(f.value, env) !== "drops");
      if (kept.length === 0) {
        a.li(A0, 0n);
        a.li(A1, 0n); // the void pair itself
        return;
      }
      emitStructBuild(e, kept);
      return;
    }
    case "marked":
      emitMarked(e, tree);
      return;
    case "infix":
      emitInfix(e, tree);
      return;
    case "apply":
      emitApply(e, tree, tail, site);
      return;
    default:
      throw new Error(`emit: ${tree.type} outside the slice`);
  }
}

function emitSeqBuild(e: REmit, items: readonly Tree[]): void {
  const a = e.a;
  const n = items.length;
  for (const item of items) {
    emit(e, item);
    pushPair(a);
  }
  a.li(T0, BigInt((1 + n) * 8));
  emitAlloc(a, T0); // base in t6
  a.emit(mv(T1, ZERO)); // t1: stored count
  for (let i = 0; i < n; i++) {
    const skip = a.uniq("seqskip");
    a.emit(ld(T0, SP, pairFlagOff(n, i)));
    a.beqz(T0, skip);
    a.emit(ld(T0, SP, pairValOff(n, i)));
    a.emit(slli(T2, T1, 3));
    a.emit(add(T2, T6, T2));
    a.emit(sd(T0, T2, 8));
    a.emit(addi(T1, T1, 1));
    a.here(skip);
  }
  a.emit(sd(T1, T6, 0));
  // Hand the slack back: the heap ends after the
  // stored elements.
  a.li(T4, HEAP_CELL);
  a.emit(slli(T2, T1, 3));
  a.emit(add(T2, T6, T2));
  a.emit(addi(T2, T2, 8));
  a.emit(sd(T2, T4, 0));
  dropPairs(a, n);
  a.emit(mv(A0, T6));
  // Present exactly when something was stored: an
  // empty row is !_.
  a.emit(sltu(A1, ZERO, T1));
}

function emitStructBuild(
  e: REmit,
  fields: readonly { readonly name: string; readonly value: Tree }[],
): void {
  const a = e.a;
  const n = fields.length;
  for (const f of fields) {
    emit(e, f.value);
    pushPair(a);
  }
  a.li(T0, BigInt((1 + 2 * n) * 8));
  emitAlloc(a, T0);
  a.li(T1, BigInt(n));
  a.emit(sd(T1, T6, 0));
  for (let i = 0; i < n; i++) {
    a.emit(ld(T0, SP, pairValOff(n, i)));
    a.emit(sd(T0, T6, (1 + 2 * i) * 8));
    a.emit(ld(T0, SP, pairFlagOff(n, i)));
    a.emit(sd(T0, T6, (2 + 2 * i) * 8));
  }
  dropPairs(a, n);
  a.emit(mv(A0, T6));
  a.li(A1, 1n);
}

function emitMarked(e: REmit, tree: Extract<Tree, { type: "marked" }>): void {
  const a = e.a;
  const env = checkEnvOf(e);
  const head = tree.marks[0];
  if (tree.marks.length === 1 && head === "-") {
    emit(e, tree.core);
    const c = checkExpr(tree.core, env);
    if (!("reason" in c) && c.kind === "addr") {
      a.li(A1, 0n); // no arrow out of an address: !_
      return;
    }
    const end = a.uniq("neg");
    a.beqz(A1, end);
    a.emit(sub(A0, ZERO, A0));
    a.here(end);
    return;
  }
  if (tree.marks.length === 1 && head === "!!") {
    emit(e, tree.core);
    const end = a.uniq("not");
    a.beqz(A1, end);
    a.emit(xori(A0, A0, -1));
    a.here(end);
    return;
  }
  if (head === "$" || head === "@") {
    const den = markedDen(tree.marks, tree.core, env);
    if (!("reason" in den)) {
      const key = tree.marks.join(" ");
      const addressed: 0 | 1 = key === "$" || key === "$ $" || key === "$ @" ? 1 : 0;
      const info = targetInfo(den, env) as FnInfo;
      for (const cap of den.caps) {
        emit(e, cap);
        pushPair(a);
      }
      // A `!_` among the captured arguments binds
      // nothing: the record holds the present ones,
      // compressed (the binding law).
      if (den.caps.some((cap) => argMayBeVoid(cap, env))) {
        buildRecordCompressed(a, e.index.get(den.target) as number, info.arity, den.caps.length, addressed);
      } else {
        buildRecordFromStack(a, e.index.get(den.target) as number, info.arity, den.caps.length, den.caps.length, addressed);
      }
      dropPairs(a, den.caps.length);
      return;
    }
    // A function input under the marks: `$f` is the
    // address itself, `@f` the function it holds —
    // copies of the record with the flag set or
    // cleared; `@$f` is the record itself.
    const name = bareName(tree.core);
    if (name !== undefined && env.params.get(name) === "closure") {
      const key = tree.marks.join(" ");
      if (key === "@ $") {
        emit(e, { type: "name", text: name });
        return;
      }
      emit(e, { type: "name", text: name }); // the record in a0
      a.li(A1, key === "@" ? 0n : 1n);
      a.jal(RA, "copyrec");
      a.li(A1, 1n);
      return;
    }
    throw new Error("emit: marked form outside the slice");
  }
  throw new Error("emit: marked form outside the slice");
}

/** Emit both operands of an infix: the left pair
 *  lands in (a0, a1), the right pair in (t0, t1).
 *  With `site`, the operands are read as data: an
 *  application among them that answers the function
 *  itself under the binding law reads as `!_`
 *  instead (the value stage's site conversion). */
function emitOperands(e: REmit, tree: Extract<Tree, { type: "infix" }>, site = false): void {
  const a = e.a;
  emit(e, tree.left, false, site);
  pushPair(a);
  emit(e, tree.right, false, site);
  a.emit(mv(T0, A0));
  a.emit(mv(T1, A1));
  a.emit(ld(A0, SP, 0));
  a.emit(ld(A1, SP, 8));
  a.emit(addi(SP, SP, 16));
}

function emitArith(e: REmit, tree: Extract<Tree, { type: "infix" }>): void {
  const a = e.a;
  emitOperands(e, tree, true);
  const end = a.uniq("arith");
  const useRight = a.uniq("arithR");
  a.beqz(A1, useRight); // !_ is the unit: the right side stands
  a.beqz(T1, end); // and the left side stands
  if (tree.op === "/" || tree.op === "%") {
    const nonzero = a.uniq("arithNZ");
    a.bnez(T0, nonzero);
    a.li(A1, 0n); // division by zero answers !_
    a.j(end);
    a.here(nonzero);
  }
  // A UInt on either side: division and remainder are
  // the unsigned ones (add/sub/mul wrap in the word on
  // their own — the ring needs no extra machinery).
  const env = checkEnvOf(e);
  const lc = checkExpr(tree.left, env);
  const rc = checkExpr(tree.right, env);
  const uintOp =
    (!("reason" in lc) && lc.kind === "uint") || (!("reason" in rc) && rc.kind === "uint");
  const opFn = {
    "+": add,
    "-": sub,
    "*": mul,
    "/": uintOp ? divu : div,
    "%": uintOp ? remu : rem,
  }[tree.op] as (rd: number, x: number, y: number) => number;
  a.emit(opFn(A0, A0, T0));
  a.li(A1, 1n);
  a.j(end);
  a.here(useRight);
  a.emit(mv(A0, T0));
  a.emit(mv(A1, T1));
  a.j(end);
  a.here(end);
}

/** The unit a literal tree carries, when it is the
 *  number family's 0 or 1 written as a literal: Int or
 *  Float spelling (the value decides, so -0 is the
 *  unit 0 too). Word spellings are bit-words, not
 *  units — the value stage's reading, mirrored. */
function unitLiteralValue(tree: Tree): number | undefined {
  if (tree.type === "bracket") return unitLiteralValue(tree.inner);
  if (tree.type !== "literal") return undefined;
  if (/^-?[0-9]+$/u.test(tree.text)) {
    const n = BigInt(tree.text);
    return n === 0n ? 0 : n === 1n ? 1 : undefined;
  }
  if (/^-?[0-9]+\.[0-9]+$/u.test(tree.text)) {
    const v = Number(tree.text);
    return v === 0 ? 0 : v === 1 ? 1 : undefined;
  }
  return undefined;
}

/** Whether a tree is a bare literal (any spelling). */
function isBareLiteral(tree: Tree): boolean {
  return tree.type === "bracket" ? isBareLiteral(tree.inner) : tree.type === "literal";
}

/** The unit form's witness choice, mirroring the value
 *  stage (2026-12-06): in one of the six unit forms —
 *  the unit on the left, a subject expression (not a
 *  bare literal) on the right, the unit 0 with any
 *  order operator or the unit 1 with only `<=` / `>=`
 *  — the answer's value is the subject's, not the
 *  left's. `1 < x` and `1 > x` are not unit forms and
 *  keep the left. */
function unitFormSubjectOnRight(op: string, left: Tree, right: Tree): boolean {
  if (!ORDERING.has(op)) return false;
  const lu = unitLiteralValue(left);
  if (lu === undefined) return false;
  if (unitLiteralValue(right) !== undefined || isBareLiteral(right)) return false;
  return lu === 0 || op === "<=" || op === ">=";
}

function emitCompareSingle(e: REmit, tree: Extract<Tree, { type: "infix" }>): void {
  const a = e.a;
  emitOperands(e, tree, true);
  // A UInt on either side compares unsigned.
  const env = checkEnvOf(e);
  const lc = checkExpr(tree.left, env);
  const rc = checkExpr(tree.right, env);
  const unsigned =
    (!("reason" in lc) && lc.kind === "uint") || (!("reason" in rc) && rc.kind === "uint");
  if (tree.op === "!=" || tree.op === "!==") {
    // The surviving-side law (2026-12-04): exactly one
    // side present — that side stands; both present —
    // the left stands when unequal; both absent, or
    // equal — absent.
    const end = a.uniq("cmp");
    const leftVoid = a.uniq("cmpLV");
    a.beqz(A1, leftVoid);
    a.beqz(T1, end); // the right is !_ — the left stands as it is
    emitCmpReg(a, tree.op, A1, A0, T0, unsigned);
    a.j(end);
    a.here(leftVoid);
    a.emit(mv(A0, T0)); // the right stands (its flag too:
    a.emit(mv(A1, T1)); // both absent leaves the flag 0)
    a.here(end);
    return;
  }
  const end = a.uniq("cmp");
  const isVoid = a.uniq("cmpV");
  a.beqz(A1, isVoid);
  a.beqz(T1, isVoid);
  emitCmpReg(a, tree.op, A1, A0, T0, unsigned); // the witness is the left value
  if (unitFormSubjectOnRight(tree.op, tree.left, tree.right)) {
    // The unit form: the subject on the right is the
    // witness. (When the comparison fails the flag is
    // 0 and the value is inert, as it is for the left.)
    a.emit(mv(A0, T0));
  }
  a.j(end);
  a.here(isVoid);
  a.li(A1, 0n);
  a.here(end);
}

function emitCompareChain(e: REmit, tree: Extract<Tree, { type: "infix" }>): void {
  const a = e.a;
  const left = tree.left as Extract<Tree, { type: "infix" }>;
  emit(e, left.left, false, true);
  pushPair(a);
  emit(e, left.right, false, true);
  pushPair(a);
  emit(e, tree.right, false, true);
  a.emit(mv(T0, A0)); // c
  a.emit(mv(T1, A1));
  a.emit(ld(T2, SP, 0)); // b
  a.emit(ld(T3, SP, 8));
  a.emit(addi(SP, SP, 16));
  a.emit(ld(T4, SP, 0)); // a
  a.emit(ld(T5, SP, 8));
  a.emit(addi(SP, SP, 16));
  const end = a.uniq("chain");
  const isVoid = a.uniq("chainV");
  a.beqz(T5, isVoid);
  a.beqz(T3, isVoid);
  a.beqz(T1, isVoid);
  emitCmpReg(a, left.op, T5, T4, T2, false);
  if (tree.op === "=" || tree.op === "==" || tree.op === "!=" || tree.op === "!==") {
    // The value stage's compare() knows only the ordering
    // operators: a chain whose second leg is an equality
    // operator never holds (the WASM stage's compareInto
    // emits the same constant).
    a.li(T3, 0n);
  } else {
    emitCmpReg(a, tree.op, T3, T2, T0, false);
  }
  a.emit(and_(A1, T5, T3));
  a.emit(mv(A0, T2)); // the witness is the middle
  a.j(end);
  a.here(isVoid);
  a.li(A1, 0n);
  a.here(end);
}

function emitLogic(e: REmit, tree: Extract<Tree, { type: "infix" }>): void {
  const a = e.a;
  if (tree.op === "&") {
    emit(e, tree.left);
    const end = a.uniq("and");
    a.beqz(A1, end); // a !_ on the left answers !_ unread
    emit(e, tree.right, false, true);
    a.here(end);
    return;
  }
  if (tree.op === "|") {
    emit(e, tree.left);
    const end = a.uniq("or");
    a.bnez(A1, end); // a value on the left wins unread
    emit(e, tree.right);
    a.here(end);
    return;
  }
  // ";": exactly one side a value.
  emit(e, tree.left);
  pushPair(a);
  emit(e, tree.right);
  a.emit(mv(T0, A0));
  a.emit(mv(T1, A1));
  a.emit(ld(T3, SP, 0)); // left value
  a.emit(ld(T2, SP, 8)); // left flag
  a.emit(addi(SP, SP, 16));
  const end = a.uniq("xor");
  const isVoid = a.uniq("xorV");
  const takeLeft = a.uniq("xorL");
  a.emit(xor_(T4, T2, T1));
  a.beqz(T4, isVoid);
  a.bnez(T2, takeLeft);
  a.emit(mv(A0, T0));
  a.li(A1, 1n);
  a.j(end);
  a.here(takeLeft);
  a.emit(mv(A0, T3));
  a.li(A1, 1n);
  a.j(end);
  a.here(isVoid);
  a.li(A1, 0n);
  a.here(end);
}

function emitInfix(e: REmit, tree: Extract<Tree, { type: "infix" }>): void {
  const env = checkEnvOf(e);
  if (tree.op === "'") {
    emitGet(e, tree);
    return;
  }
  if (tree.op === "#") {
    emitOutput(e, tree);
    return;
  }
  const lc = checkExpr(tree.left, env);
  const rc = checkExpr(tree.right, env);
  if ("reason" in lc || "reason" in rc) throw new Error("emit: infix outside the slice");
  if (lc.kind === "addr" || rc.kind === "addr") {
    emitAddrInfix(e, tree, lc, rc);
    return;
  }
  if (LOGIC.has(tree.op)) {
    emitLogic(e, tree);
    return;
  }
  if (COMPARE.has(tree.op)) {
    if (
      tree.left.type === "infix" &&
      ORDERING.has(tree.left.op)
    ) {
      emitCompareChain(e, tree);
    } else {
      emitCompareSingle(e, tree);
    }
    return;
  }
  emitArith(e, tree);
}

function emitAddrInfix(
  e: REmit,
  tree: Extract<Tree, { type: "infix" }>,
  lc: CheckOk,
  rc: CheckOk,
): void {
  const a = e.a;
  emitOperands(e, tree);
  const end = a.uniq("addr");
  const isVoid = a.uniq("addrV");
  const op = tree.op;
  if ((op === "!=" || op === "!==") && lc.kind === "addr" && rc.kind === "addr") {
    // The surviving-side law, before the absorbing reading
    // below: exactly one side present — that side stands;
    // both present — the left stands when unequal
    // (unsigned, as addresses compare).
    const leftVoid = a.uniq("addrNeV");
    a.beqz(A1, leftVoid);
    a.beqz(T1, end); // the right is !_ — the left stands as it is
    emitCmpReg(a, op, A1, A0, T0, true);
    a.j(end);
    a.here(leftVoid);
    a.emit(mv(A0, T0));
    a.emit(mv(A1, T1));
    a.j(end);
  }
  // An address absorbs !_ rather than treating it
  // as a unit (the value stage's carried void).
  a.beqz(A1, isVoid);
  a.beqz(T1, isVoid);
  if (lc.kind === "addr" && rc.kind === "addr") {
    if (COMPARE.has(op)) {
      emitCmpReg(a, op, A1, A0, T0, true); // unsigned; the witness is the left
      a.j(end);
    } else if (op === "+") {
      a.emit(add(T2, A0, T0));
      a.bltu(T2, A0, isVoid); // wrapped out of the word
      a.emit(mv(A0, T2));
      a.li(A1, 1n);
      a.j(end);
    } else if (op === "-") {
      a.bltu(A0, T0, isVoid);
      a.emit(sub(A0, A0, T0));
      a.li(A1, 1n);
      a.j(end);
    } else if (op === "%") {
      a.beqz(T0, isVoid);
      a.emit(remu(A0, A0, T0));
      a.li(A1, 1n);
      a.j(end);
    } else if (op === "/") {
      a.beqz(T0, isVoid);
      a.emit(remu(T2, A0, T0));
      a.bnez(T2, isVoid); // only an exact quotient is a number
      a.emit(divu(T2, A0, T0));
      a.blt(T2, ZERO, isVoid); // the quotient must fit a signed word
      a.emit(mv(A0, T2));
      a.li(A1, 1n);
      a.j(end);
    } else if (op === "&&" || op === "||" || op === ";;") {
      const fn = op === "&&" ? and_ : op === "||" ? or_ : xor_;
      a.emit(fn(A0, A0, T0));
      a.li(A1, 1n);
      a.j(end);
    } else {
      a.j(isVoid); // *, ^, <<, >> over two addresses: !_
    }
  } else if (lc.kind === "addr") {
    if (op === "*") {
      const neg = a.uniq("addrNeg");
      const ok = a.uniq("addrOk");
      a.blt(T0, ZERO, neg);
      a.emit(mul(T2, A0, T0));
      a.beqz(T0, ok);
      a.emit(divu(T3, T2, T0)); // divide back, unsigned
      a.bne(T3, A0, isVoid);
      a.here(ok);
      a.emit(mv(A0, T2));
      a.li(A1, 1n);
      a.j(end);
      a.here(neg);
      a.bnez(A0, isVoid); // a negative count on a nonzero place falls out of the word
      a.li(A0, 0n);
      a.li(A1, 1n);
      a.j(end);
    } else if (op === "<<") {
      a.blt(T0, ZERO, isVoid);
      a.li(T2, 64n);
      a.branch(5, T0, T2, isVoid); // bge count, 64
      a.emit(sll(T2, A0, T0));
      a.emit(srl(T3, T2, T0));
      a.bne(T3, A0, isVoid);
      a.emit(mv(A0, T2));
      a.li(A1, 1n);
      a.j(end);
    } else {
      a.j(isVoid); // the mix: !_
    }
  } else {
    a.j(isVoid); // a number first: the mix, whatever the operator
  }
  a.here(isVoid);
  a.li(A1, 0n);
  a.here(end);
}

function emitOutput(e: REmit, tree: Extract<Tree, { type: "infix" }>): void {
  const a = e.a;
  const env = checkEnvOf(e);
  const lc = checkExpr(tree.left, env);
  const rc = checkExpr(tree.right, env);
  if ("reason" in lc || "reason" in rc) throw new Error("emit: # outside the slice");
  if (lc.kind !== "addr") throw new Error("emit: # outside the slice");
  emit(e, tree.left);
  pushPair(a);
  emit(e, tree.right);
  a.emit(mv(T2, A0));
  a.emit(mv(T3, A1));
  a.emit(ld(A0, SP, 0)); // the destination
  a.emit(ld(A1, SP, 8));
  a.emit(addi(SP, SP, 16));
  const end = a.uniq("out");
  const isVoid = a.uniq("outV");
  a.beqz(A1, isVoid);
  a.beqz(T3, isVoid);
  // Hand the value to the store proc; it loops the
  // row at the place's width and answers nothing —
  // the write itself answers the destination (案1).
  a.emit(addi(SP, SP, -16));
  a.emit(sd(A0, SP, 0));
  a.emit(mv(A2, T2));
  a.li(A1, BigInt(lc.width));
  a.jal(RA, rc.kind === "seq" ? "out_store_seq" : "out_store_scalar");
  a.emit(ld(A0, SP, 0));
  a.emit(addi(SP, SP, 16));
  a.li(A1, 1n);
  a.j(end);
  a.here(isVoid);
  a.li(A1, 0n);
  a.here(end);
}


function emitGet(e: REmit, tree: Extract<Tree, { type: "infix" }>): void {
  const a = e.a;
  const env = checkEnvOf(e);
  if (tree.right.type === "unit") {
    emit(e, tree.left);
    a.li(A1, 0n); // the key _ is always !_
    return;
  }
  const key = staticKey(tree.right) as StaticKey;
  const lc = checkExpr(tree.left, env);
  if ("reason" in lc) throw new Error("emit: get outside the slice");
  const end = a.uniq("get");

  if (lc.kind === "int" || lc.kind === "uint") {
    emit(e, tree.left);
    if (key.kind === "name") {
      a.li(A1, 0n);
      return;
    }
    if (key.kind === "pos") {
      if (key.at !== 0 && key.at !== -1) a.li(A1, 0n);
      return; // the scalar itself, or !_
    }
    if (key.kind === "one") {
      if (key.at !== 0 && key.at !== -1) {
        a.li(A1, 0n);
        return;
      }
      const done = a.uniq("getOne");
      a.beqz(A1, done);
      a.li(T0, 16n);
      emitAlloc(a, T0);
      a.li(T1, 1n);
      a.emit(sd(T1, T6, 0));
      a.emit(sd(A0, T6, 8));
      a.emit(mv(A0, T6));
      a.li(A1, 1n);
      a.here(done);
      return;
    }
    const idx = sliceIndicesOf(1, key.from, key.to);
    if (idx.length === 0) {
      a.li(A1, 0n);
      return;
    }
    const done = a.uniq("getSlice");
    a.beqz(A1, done);
    a.li(T0, BigInt((1 + idx.length) * 8));
    emitAlloc(a, T0);
    a.li(T1, BigInt(idx.length));
    a.emit(sd(T1, T6, 0));
    for (let j = 0; j < idx.length; j++) a.emit(sd(A0, T6, (1 + j) * 8));
    a.emit(mv(A0, T6));
    a.li(A1, 1n);
    a.here(done);
    return;
  }

  if (lc.kind === "seq") {
    emit(e, tree.left);
    pushPair(a); // the record at 0(sp), its flag at 8(sp)
    const isVoid = a.uniq("getV");
    a.emit(ld(T0, SP, 8));
    a.beqz(T0, isVoid);
    if (key.kind === "name") {
      a.j(isVoid); // no such field on a sequence: !_
    } else {
      a.emit(ld(T5, SP, 0)); // the record
      a.emit(ld(T0, T5, 0)); // its length
      if (key.kind === "pos" || key.kind === "one") {
        a.li(T1, BigInt(key.at));
        if (key.at < 0) a.emit(add(T1, T0, T1));
        a.blt(T1, ZERO, isVoid);
        a.branch(5, T1, T0, isVoid); // bge idx, length
        a.emit(slli(T1, T1, 3));
        a.emit(add(T1, T5, T1));
        if (key.kind === "pos") {
          a.emit(ld(A0, T1, 8));
          a.li(A1, 1n);
          a.emit(addi(SP, SP, 16));
          a.j(end);
        } else {
          a.emit(ld(T3, T1, 8)); // the element, in a register alloc spares
          a.li(T0, 16n);
          emitAlloc(a, T0);
          a.li(T1, 1n);
          a.emit(sd(T1, T6, 0));
          a.emit(sd(T3, T6, 8));
          a.emit(mv(A0, T6));
          a.li(A1, 1n);
          a.emit(addi(SP, SP, 16));
          a.j(end);
        }
      } else {
        // A slice: walk from `from` toward `to` (or
        // the far end), in either direction.
        a.li(T1, BigInt(key.from));
        if (key.from < 0) a.emit(add(T1, T0, T1));
        a.blt(T1, ZERO, isVoid);
        a.branch(5, T1, T0, isVoid);
        if (key.to === undefined) a.emit(addi(T2, T0, -1));
        else {
          a.li(T2, BigInt(key.to));
          if (key.to < 0) a.emit(add(T2, T0, T2));
        }
        const stepOk = a.uniq("sliceStep");
        a.li(T3, 1n); // the step
        a.branch(5, T2, T1, stepOk); // bge end, start: forward
        a.li(T3, -1n);
        a.here(stepOk);
        a.emit(sub(T4, T2, T1)); // the count, before the sign fix
        const cntOk = a.uniq("sliceCnt");
        a.branch(5, T4, ZERO, cntOk);
        a.emit(sub(T4, ZERO, T4));
        a.here(cntOk);
        a.emit(addi(T4, T4, 1));
        a.emit(addi(SP, SP, -16)); // keep the count over the allocation
        a.emit(sd(T4, SP, 0));
        a.emit(slli(T0, T4, 3));
        a.emit(addi(T0, T0, 8));
        emitAlloc(a, T0); // the new record in t6
        a.emit(ld(T4, SP, 0));
        a.emit(addi(SP, SP, 16));
        a.emit(sd(T4, T6, 0));
        a.emit(addi(T2, T6, 8)); // the destination cursor
        const loop = a.uniq("sliceLoop");
        const done = a.uniq("sliceDone");
        a.here(loop);
        a.beqz(T4, done);
        a.emit(slli(T0, T1, 3));
        a.emit(add(T0, T5, T0));
        a.emit(ld(T0, T0, 8));
        a.emit(sd(T0, T2, 0));
        a.emit(addi(T2, T2, 8));
        a.emit(add(T1, T1, T3));
        a.emit(addi(T4, T4, -1));
        a.j(loop);
        a.here(done);
        a.emit(mv(A0, T6));
        a.li(A1, 1n);
        a.emit(addi(SP, SP, 16));
        a.j(end);
      }
    }
    a.here(isVoid);
    a.emit(addi(SP, SP, 16));
    a.li(A0, 0n);
    a.li(A1, 0n);
    a.here(end);
    return;
  }

  if (lc.kind === "struct") {
    const fields = lc.fields;
    const indexOf = (k: StaticKey): number => {
      if (k.kind === "name") return fields.findIndex((f) => f.name === k.name);
      if (k.kind === "pos" || k.kind === "one") {
        const i = k.at < 0 ? fields.length + k.at : k.at;
        return i >= 0 && i < fields.length ? i : -1;
      }
      return -1;
    };
    emit(e, tree.left);
    if (key.kind === "slice") {
      const idx = sliceIndicesOf(fields.length, key.from, key.to);
      if (idx.length === 0) {
        a.li(A1, 0n);
        return;
      }
      const done = a.uniq("getStructSlice");
      a.beqz(A1, done);
      a.li(T0, BigInt((1 + 2 * idx.length) * 8));
      emitAlloc(a, T0);
      a.li(T1, BigInt(idx.length));
      a.emit(sd(T1, T6, 0));
      idx.forEach((src, j) => {
        a.emit(ld(T0, A0, (1 + 2 * src) * 8));
        a.emit(sd(T0, T6, (1 + 2 * j) * 8));
        a.emit(ld(T0, A0, (2 + 2 * src) * 8));
        a.emit(sd(T0, T6, (2 + 2 * j) * 8));
      });
      a.emit(mv(A0, T6));
      a.li(A1, 1n);
      a.here(done);
      return;
    }
    const i = indexOf(key);
    if (i < 0) {
      a.li(A1, 0n);
      return;
    }
    if (key.kind === "one") {
      const done = a.uniq("getStructOne");
      a.beqz(A1, done);
      a.li(T0, 24n);
      emitAlloc(a, T0);
      a.li(T1, 1n);
      a.emit(sd(T1, T6, 0));
      a.emit(ld(T0, A0, (1 + 2 * i) * 8));
      a.emit(sd(T0, T6, 8));
      a.emit(ld(T0, A0, (2 + 2 * i) * 8));
      a.emit(sd(T0, T6, 16));
      a.emit(mv(A0, T6));
      a.li(A1, 1n);
      a.here(done);
      return;
    }
    // A field's own pair, flags and all.
    const done = a.uniq("getField");
    a.beqz(A1, done);
    a.emit(ld(T0, A0, (1 + 2 * i) * 8));
    a.emit(ld(A1, A0, (2 + 2 * i) * 8));
    a.emit(mv(A0, T0));
    a.here(done);
    return;
  }

  // An address: the machine's own memory is read.
  if (lc.kind !== "addr") throw new Error("emit: get target outside the slice");
  const width = lc.width;
  emit(e, tree.left);
  if (key.kind === "name") {
    a.li(A1, 0n);
    return;
  }
  if (key.kind === "pos") {
    if (key.at < 0) {
      a.li(A1, 0n);
      return;
    }
    const done = a.uniq("getWord");
    a.beqz(A1, done);
    a.li(T0, BigInt(key.at * width));
    a.emit(add(T5, A0, T0)); // the word's address
    a.emit(mv(T0, ZERO)); // the value, byte by byte
    const bytes = Math.min(width, 8);
    for (let i = 0; i < bytes; i++) {
      a.emit(lbu(T1, T5, i));
      if (i > 0) a.emit(slli(T1, T1, 8 * i));
      a.emit(or_(T0, T0, T1));
    }
    a.emit(mv(A0, T0));
    a.li(A1, 1n);
    a.here(done);
    return;
  }
  if (key.kind === "one") {
    if (key.at < 0) {
      a.li(A1, 0n);
      return;
    }
    const done = a.uniq("getPlaceOne");
    a.beqz(A1, done);
    a.li(T0, BigInt(key.at * width));
    a.emit(add(A0, A0, T0)); // the shifted place
    a.li(T0, 16n);
    emitAlloc(a, T0);
    a.li(T1, 1n);
    a.emit(sd(T1, T6, 0));
    a.emit(sd(A0, T6, 8));
    a.emit(mv(A0, T6));
    a.li(A1, 1n);
    a.here(done);
    return;
  }
  if (key.from < 0 || (key.to !== undefined && key.to < 0)) {
    a.li(A1, 0n);
    return;
  }
  if (key.to === undefined) {
    // `k~`: the address itself, shifted by k words.
    const done = a.uniq("getShift");
    a.beqz(A1, done);
    a.li(T0, BigInt(key.from * width));
    a.emit(add(A0, A0, T0));
    a.here(done);
    return;
  }
  // A bounded slice of an address: the row of the
  // places there.
  const count = Math.abs(key.to - key.from) + 1;
  const step = key.to >= key.from ? 1 : -1;
  const done = a.uniq("getPlaces");
  a.beqz(A1, done);
  a.li(T0, BigInt((1 + count) * 8));
  emitAlloc(a, T0);
  a.li(T1, BigInt(count));
  a.emit(sd(T1, T6, 0));
  for (let j = 0; j < count; j++) {
    a.li(T0, BigInt((key.from + j * step) * width));
    a.emit(add(T0, A0, T0));
    a.emit(sd(T0, T6, (1 + j) * 8));
  }
  a.emit(mv(A0, T6));
  a.li(A1, 1n);
  a.here(done);
}

function emitFold(
  e: REmit,
  fold: Extract<Tree, { type: "pointfree" }>,
  argTree: Tree,
): void {
  const a = e.a;
  const env = checkEnvOf(e);
  emit(e, argTree);
  const kc = checkExpr(argTree, env);
  if ("reason" in kc || kc.kind !== "seq") return; // over a scalar, the scalar itself
  pushPair(a); // the record at 0(sp), its flag at 8(sp)
  const end = a.uniq("fold");
  const isVoid = a.uniq("foldV");
  a.emit(ld(T0, SP, 8));
  a.beqz(T0, isVoid);
  a.emit(ld(T5, SP, 0)); // the record
  a.emit(ld(T0, T5, 0)); // its length
  const op = fold.op;
  // A UInt element folds unsigned in its min/max, the
  // way its comparisons do.
  const foldUnsigned = kc.elem?.kind === "uint";
  // t2: the accumulator; t3: the all-equal flag (for
  // the equality folds); t1: the index.
  if (op === "+") {
    a.li(T2, 0n);
    a.li(T1, 0n);
  } else if (op === "*") {
    a.li(T2, 1n);
    a.li(T1, 0n);
  } else {
    a.emit(ld(T2, T5, 8)); // the first element
    a.li(T3, 1n);
    a.li(T1, 1n);
  }
  const loop = a.uniq("foldLoop");
  const done = a.uniq("foldDone");
  a.here(loop);
  a.branch(5, T1, T0, done); // bge index, length
  a.emit(slli(T4, T1, 3));
  a.emit(add(T4, T5, T4));
  a.emit(ld(T6, T4, 8)); // the element
  if (op === "+") a.emit(add(T2, T2, T6));
  else if (op === "*") a.emit(mul(T2, T2, T6));
  else if (op === "<" || op === "<=") {
    const skip = a.uniq("foldSkip");
    a.emit(foldUnsigned ? sltu(T4, T6, T2) : slt(T4, T6, T2));
    a.beqz(T4, skip);
    a.emit(mv(T2, T6));
    a.here(skip);
  } else if (op === ">" || op === ">=") {
    const skip = a.uniq("foldSkip");
    a.emit(foldUnsigned ? sltu(T4, T2, T6) : slt(T4, T2, T6));
    a.beqz(T4, skip);
    a.emit(mv(T2, T6));
    a.here(skip);
  } else {
    const skip = a.uniq("foldSkip");
    a.emit(xor_(T4, T6, T2));
    a.beqz(T4, skip);
    a.li(T3, 0n);
    a.here(skip);
  }
  a.emit(addi(T1, T1, 1));
  a.j(loop);
  a.here(done);
  a.emit(mv(A0, T2));
  a.li(A1, 1n);
  if (op === "=" || op === "==") a.emit(mv(A1, T3));
  a.emit(addi(SP, SP, 16));
  a.j(end);
  a.here(isVoid);
  a.emit(addi(SP, SP, 16));
  a.li(A0, 0n);
  a.li(A1, 0n);
  a.here(end);
}

/** Force a statically known denotation with `total`
 *  pair slots already on the stack (captured first,
 *  then added). The seats' kinds decide the sequence
 *  wraps; `argKinds` aligns with the pairs when the
 *  arguments were trees. With `tail`, the force is
 *  this function's own answer: when it happens, it
 *  tears the raw frame down and jumps to the
 *  callee's raw twin instead of calling; when an
 *  argument is `!_` the force still answers the
 *  void pair in place, exactly as the plain path
 *  does. A target with defaults is entered at its
 *  raw twin the same way — the call always happens
 *  there, padded with `!_` where mouths are still
 *  open, and its prologue fills or refuses.
 *
 *  This is the COMPOSITION channel's force: a
 *  composition's flowing value is the chain's own
 *  business, and a `!_` in its flow stops the flow
 *  (the pinned reading). Applications go through
 *  emitBindForceFromPairs, which follows the
 *  binding law. */
function emitForceFromPairs(
  e: REmit,
  den: ClosureDen,
  total: number,
  argKinds: readonly (CheckOk | undefined)[] | undefined,
  tail = false,
): void {
  const a = e.a;
  const env = checkEnvOf(e);
  const target = targetInfo(den, env) as FnInfo;
  if (total < target.arity && !fillsByDefaults(target, total)) {
    // Undershooting is a bigger delay, not a call.
    buildRecordFromStack(a, e.index.get(den.target) as number, target.arity, total, total, 0);
    dropPairs(a, total);
    return;
  }
  const canTail = tail && e.tailFrame !== undefined;
  const end = a.uniq("force");
  const isVoid = a.uniq("forceV");
  for (let i = 0; i < total; i++) {
    a.emit(ld(T0, SP, pairFlagOff(total, i)));
    a.beqz(T0, isVoid); // a !_ at a mouth: the call does not happen
  }
  const wrapSeq = (i: number): void => {
    // An Int at a sequence seat is wrapped into a
    // one-element record, and the slot is rewritten.
    if (target.params[i] !== "seq" || argKinds?.[i]?.kind !== "int") return;
    a.emit(ld(T3, SP, pairValOff(total, i)));
    a.li(T0, 16n);
    emitAlloc(a, T0);
    a.li(T1, 1n);
    a.emit(sd(T1, T6, 0));
    a.emit(sd(T3, T6, 8));
    a.emit(sd(T6, SP, pairValOff(total, i)));
  };
  if (target.defaults !== undefined) {
    for (let i = 0; i < total; i++) {
      wrapSeq(i);
      a.emit(ld(A(2 * i), SP, pairValOff(total, i)));
      a.emit(ld(A(2 * i + 1), SP, pairFlagOff(total, i)));
    }
    for (let i = total; i < target.arity; i++) {
      a.li(A(2 * i), 0n);
      a.li(A(2 * i + 1), 0n);
    }
  } else {
    for (let i = 0; i < total; i++) {
      wrapSeq(i);
      a.emit(ld(A(i), SP, pairValOff(total, i)));
    }
  }
  dropPairs(a, total);
  if (canTail) {
    // The arguments stand in the registers and the
    // pair slots are dropped: tear the raw frame
    // down and jump — the callee's raw twin returns
    // straight to this function's wrapper.
    emitTailJump(e, `raw:${den.target}`);
  } else {
    a.jal(RA, `def:${den.target}`);
    a.j(end);
  }
  a.here(isVoid);
  dropPairs(a, total);
  a.li(A0, 0n);
  a.li(A1, 0n);
  a.here(end);
}

/** The application force, under the void-argument
 *  binding law (ported from compile.ts): a `!_`
 *  argument binds nothing. The pairs on the stack
 *  are compressed — the present ones shift down over
 *  the void ones — and the present count decides:
 *  past the arity, the void pair; completed by the
 *  target's defaults, the call (the prologue fills
 *  the mouths still open); otherwise the function
 *  itself, a record holding the present arguments —
 *  or, at a site that reads its value as data, the
 *  void pair, since a function value there behaves
 *  as absent. When no argument may be `!_` the plain
 *  force answers, exactly as before. */
function emitBindForceFromPairs(
  e: REmit,
  den: ClosureDen,
  trees: readonly Tree[],
  tail: boolean,
  site: boolean,
): void {
  const a = e.a;
  const env = checkEnvOf(e);
  const target = targetInfo(den, env) as FnInfo;
  const total = trees.length;
  let voidable = 0;
  for (const t of trees) if (argMayBeVoid(t, env)) voidable++;
  const fnIndex = e.index.get(den.target) as number;
  if (total < target.arity && !fillsByDefaults(target, total)) {
    if (voidable === 0) {
      buildRecordFromStack(a, fnIndex, target.arity, total, total, 0);
      dropPairs(a, total);
      return;
    }
    // Every present count undershoots here (a count
    // the defaults completed would make the written
    // count completable too), so each is a record.
    const endU = a.uniq("bind");
    const labelsU = new Map<number, string>();
    compactStackPairs(a, total);
    for (let k = total; k >= 0; k--) {
      const at = a.uniq("bindK");
      labelsU.set(k, at);
      a.li(T0, BigInt(k));
      a.beq(T2, T0, at);
    }
    a.j(endU); // unreachable: the count always matches
    for (let k = total; k >= 0; k--) {
      a.here(labelsU.get(k) as string);
      buildRecordFromStack(a, fnIndex, target.arity, k, total, 0);
      dropPairs(a, total);
      a.j(endU);
    }
    a.here(endU);
    return;
  }
  if (voidable === 0) {
    emitForceFromPairs(e, den, total, undefined, tail);
    return;
  }
  const canTail = tail && e.tailFrame !== undefined;
  const end = a.uniq("bind");
  const labels = new Map<number, string>();
  compactStackPairs(a, total);
  for (let k = total; k >= 0; k--) {
    const at = a.uniq("bindK");
    labels.set(k, at);
    a.li(T0, BigInt(k));
    a.beq(T2, T0, at);
  }
  a.j(end); // unreachable: the count always matches
  for (let k = total; k >= 0; k--) {
    a.here(labels.get(k) as string);
    if (k > target.arity) {
      dropPairs(a, total);
      a.li(A0, 0n);
      a.li(A1, 0n);
    } else if (completableAt(target, k)) {
      if (target.defaults !== undefined) {
        for (let i = 0; i < k; i++) {
          a.emit(ld(A(2 * i), SP, pairValOff(total, i)));
          a.li(A(2 * i + 1), 1n);
        }
        for (let i = k; i < target.arity; i++) {
          a.li(A(2 * i), 0n);
          a.li(A(2 * i + 1), 0n);
        }
      } else {
        for (let i = 0; i < k; i++) a.emit(ld(A(i), SP, pairValOff(total, i)));
      }
      dropPairs(a, total);
      if (canTail) {
        emitTailJump(e, `raw:${den.target}`);
      } else {
        a.jal(RA, `def:${den.target}`);
      }
    } else if (site) {
      dropPairs(a, total);
      a.li(A0, 0n);
      a.li(A1, 0n);
    } else {
      buildRecordFromStack(a, fnIndex, target.arity, k, total, 0);
      dropPairs(a, total);
    }
    a.j(end);
  }
  a.here(end);
}

function emitForce(e: REmit, den: ClosureDen, args: readonly Tree[], tail = false, site = false): void {
  const env = checkEnvOf(e);
  const target = targetInfo(den, env);
  const all = [...den.caps, ...args];
  const kinds = all.map((t) => {
    const c = checkExpr(t, env);
    return "reason" in c ? undefined : c;
  });
  // The wrap below follows the seat each argument
  // LANDS on: the arguments before it that are
  // certainly `!_` bind nothing, so it lands one seat
  // earlier per such vacancy — the landing the check
  // judged (as on the WASM stage).
  const cvBefore: number[] = [];
  {
    let n = 0;
    for (const t of all) {
      cvBefore.push(n);
      if (certainlyVoid(t, env)) n++;
    }
  }
  all.forEach((t, i) => {
    emit(e, t);
    pushPair(e.a);
    // An Int at a sequence seat is wrapped into a
    // one-element record here, at its landing seat:
    // the binding law's compression moves the wrapped
    // value, and the seat-kind check guarantees a
    // shift never carries a value across a kind
    // boundary.
    if (
      target !== undefined &&
      target.params[i - (cvBefore[i] as number)] === "seq" &&
      kinds[i]?.kind === "int"
    ) {
      const a = e.a;
      a.emit(ld(T3, SP, 0));
      a.li(T0, 16n);
      emitAlloc(a, T0);
      a.li(T1, 1n);
      a.emit(sd(T1, T6, 0));
      a.emit(sd(T3, T6, 8));
      a.emit(sd(T6, SP, 0));
    }
  });
  emitBindForceFromPairs(e, den, all, tail, site);
}

/** Force a delay whose record is read back at run
 *  time. On entry, `1 + added` pairs are on the
 *  stack: the record's pair first, then the added
 *  arguments'. The captured arguments go first and
 *  the added ones behind them. Undershooting copies
 *  the record and appends; saturating dispatches on
 *  the function index through a compare chain;
 *  overshooting answers `!_`. With `checkAddressed`,
 *  a record that was not made by `$` answers `!_`. */
function emitDynamicForceInline(e: REmit, added: number, checkAddressed: boolean): void {
  const a = e.a;
  const n = 1 + added;
  const end = a.uniq("dyn");
  const isVoid = a.uniq("dynV");
  const under = a.uniq("dynU");
  a.emit(ld(T5, SP, pairValOff(n, 0))); // the record
  a.emit(ld(T0, SP, pairFlagOff(n, 0)));
  a.beqz(T0, isVoid);
  if (checkAddressed) {
    a.emit(ld(T0, T5, 24)); // the addressed flag
    a.beqz(T0, isVoid);
  }
  // A `!_` added argument binds nothing (the binding
  // law): compact the added pairs in place, the
  // present ones shifting down over the void ones,
  // and count only the present ones toward the
  // total. (The record's own captured values were
  // compacted when the record was built.)
  const dLoop = a.uniq("dynCmp");
  const dDone = a.uniq("dynCmpD");
  const dNext = a.uniq("dynCmpN");
  a.li(T1, 0n);
  a.li(T2, 0n); // the present count
  a.emit(addi(T3, SP, pairValOff(n, 1)));
  a.emit(mv(T4, T3));
  a.here(dLoop);
  a.li(T0, BigInt(added));
  a.branch(5, T1, T0, dDone); // bge j, added
  a.emit(ld(T0, T3, 8));
  a.beqz(T0, dNext);
  a.emit(ld(T0, T3, 0));
  a.emit(sd(T0, T4, 0));
  a.emit(addi(T4, T4, -16)); // the next pair slot down (the stack grows down)
  a.emit(addi(T2, T2, 1));
  a.here(dNext);
  a.emit(addi(T3, T3, -16));
  a.emit(addi(T1, T1, 1));
  a.j(dLoop);
  a.here(dDone);
  a.emit(ld(T3, T5, 16)); // the captured count
  a.emit(add(T4, T3, T2)); // the total: caps + present
  a.emit(ld(T2, T5, 8)); // the arity
  a.blt(T4, T2, under);
  a.bne(T4, T2, isVoid);
  // Saturating: gather the chosen values — captured
  // first, then added — into the scratch block.
  a.li(T6, SCRATCH);
  const capLoop = a.uniq("dynCap");
  const capDone = a.uniq("dynCapD");
  a.li(T1, 0n);
  a.here(capLoop);
  a.branch(5, T1, T3, capDone); // bge i, caps
  a.emit(slli(T0, T1, 3));
  a.emit(add(T0, T5, T0));
  a.emit(ld(T0, T0, 32));
  a.emit(slli(T2, T1, 3));
  a.emit(add(T2, T6, T2));
  a.emit(sd(T0, T2, 0));
  a.emit(addi(T1, T1, 1));
  a.j(capLoop);
  a.here(capDone);
  for (let j = 0; j < added; j++) {
    a.emit(ld(T0, SP, pairValOff(n, 1 + j)));
    a.emit(addi(T2, T3, j));
    a.emit(slli(T2, T2, 3));
    a.emit(add(T2, T6, T2));
    a.emit(sd(T0, T2, 0));
  }
  a.emit(ld(T4, T5, 0)); // the function index
  // Only real functions can sit in a record, so only
  // they get dispatch stubs.
  const dispatchable = e.fnNames.filter((name) => e.infos.get(name)?.kind === "fn");
  const stubs = new Map<string, string>();
  for (const name of dispatchable) {
    const stub = a.uniq(`stub_${name}`);
    stubs.set(name, stub);
    a.li(T0, BigInt(e.index.get(name) as number));
    a.beq(T4, T0, stub);
  }
  a.j(isVoid);
  for (const name of dispatchable) {
    const info = e.infos.get(name) as FnInfo & DefInfo;
    a.here(stubs.get(name) as string);
    if (info.defaults !== undefined) {
      for (let i = 0; i < info.arity; i++) {
        a.emit(ld(A(2 * i), T6, 8 * i));
        a.li(A(2 * i + 1), 1n);
      }
    } else {
      for (let i = 0; i < info.arity; i++) a.emit(ld(A(i), T6, 8 * i));
    }
    dropPairs(a, n);
    a.jal(RA, `def:${name}`);
    a.j(end);
  }
  // Undershooting: a bigger delay, the record copied
  // and the added values appended, flag cleared.
  a.here(under);
  a.emit(addi(SP, SP, -16));
  a.emit(sd(T4, SP, 0)); // keep the total over the allocation
  a.emit(slli(T0, T4, 3));
  a.emit(addi(T0, T0, 32));
  emitAllocDelay(a, T0); // the new record in t6, on the delay stack
  a.emit(ld(T4, SP, 0));
  a.emit(addi(SP, SP, 16));
  a.emit(ld(T0, T5, 0));
  a.emit(sd(T0, T6, 0));
  a.emit(ld(T0, T5, 8));
  a.emit(sd(T0, T6, 8));
  a.emit(sd(T4, T6, 16));
  a.li(T0, 0n);
  a.emit(sd(T0, T6, 24));
  const uLoop = a.uniq("dynULoop");
  const uDone = a.uniq("dynUDone");
  a.li(T1, 0n);
  a.here(uLoop);
  a.branch(5, T1, T3, uDone);
  a.emit(slli(T0, T1, 3));
  a.emit(add(T0, T5, T0));
  a.emit(ld(T0, T0, 32));
  a.emit(slli(T2, T1, 3));
  a.emit(add(T2, T6, T2));
  a.emit(sd(T0, T2, 32));
  a.emit(addi(T1, T1, 1));
  a.j(uLoop);
  a.here(uDone);
  // Only the present added values were compacted
  // into the first slots: append exactly those (the
  // present count is the total minus the captured).
  a.emit(sub(T1, T4, T3));
  for (let j = 0; j < added; j++) {
    const skip = a.uniq("dynUSkip");
    a.li(T0, BigInt(j));
    a.branch(5, T0, T1, skip); // bge j, present
    a.emit(ld(T0, SP, pairValOff(n, 1 + j)));
    a.emit(addi(T2, T3, j));
    a.emit(slli(T2, T2, 3));
    a.emit(add(T2, T6, T2));
    a.emit(sd(T0, T2, 32));
    a.here(skip);
  }
  a.emit(mv(A0, T6));
  a.li(A1, 1n);
  dropPairs(a, n);
  a.j(end);
  a.here(isVoid);
  dropPairs(a, n);
  a.li(A0, 0n);
  a.li(A1, 0n);
  a.here(end);
}

function emitDynamicSite(
  e: REmit,
  recordTree: Tree,
  args: readonly Tree[],
  mode: "checked" | "plain" | "lift",
): void {
  const a = e.a;
  emit(e, recordTree);
  if (mode === "lift") {
    // `$f` applied: the address itself is forced, so
    // the record first becomes an addressed copy.
    a.li(A1, 1n);
    a.jal(RA, "copyrec");
    a.li(A1, 1n);
  }
  pushPair(a);
  for (const arg of args) {
    emit(e, arg);
    pushPair(a);
  }
  emitDynamicForceInline(e, args.length, mode !== "plain");
}

function emitApply(e: REmit, tree: Extract<Tree, { type: "apply" }>, tail = false, site = false): void {
  const env = checkEnvOf(e);
  const { head, args: rawArgs } = spine(tree);
  if (isFoldHead(head)) {
    emitFold(
      e,
      (head as Extract<Tree, { type: "bracket" }>).inner as Extract<Tree, { type: "pointfree" }>,
      rawArgs[0] as Tree,
    );
    return;
  }
  if (head.type === "name") {
    const info = e.infos.get(head.text);
    if (info?.kind === "fn") {
      const den: ClosureDen = { target: head.text, caps: [] };
      emitForce(e, den, spreadArgs(den, rawArgs, env), tail, site);
      return;
    }
    if (info?.kind === "closure" && info.den !== undefined) {
      emitForce(e, info.den, spreadArgs(info.den, rawArgs, env), tail, site);
      return;
    }
    throw new Error("emit: apply outside the slice");
  }
  if (head.type === "marked" && (head.marks[0] === "@" || head.marks[0] === "$")) {
    const den = markedDen(head.marks, head.core, env);
    if (!("reason" in den)) {
      emitForce(e, den, spreadArgs(den, rawArgs, env), tail, site);
      return;
    }
    const key = head.marks.join(" ");
    const mode = key === "@ $" ? "plain" : key === "$" || key === "$ $" ? "lift" : "checked";
    emitDynamicSite(e, head.core, expandArgs(rawArgs), mode);
    return;
  }
  if (head.type === "bracket" || head.type === "compose" || head.type === "lambda") {
    const inner = checkExpr(head, env);
    if (!("reason" in inner) && inner.kind === "closure" && inner.den !== undefined) {
      emitForce(e, inner.den, spreadArgs(inner.den, rawArgs, env), tail, site);
      return;
    }
    throw new Error("emit: apply outside the slice");
  }
  throw new Error("emit: apply outside the slice");
}

function emitBlock(e: REmit, body: BlockBody, tail = false): void {
  const a = e.a;
  const end = a.uniq("block");
  const ve = tail ? voidEnvOf(e) : undefined;
  if (!body.rows.some((r) => r.type === "branch")) {
    // A procedure: rows in order; a !_ row ends it.
    body.rows.forEach((row, i) => {
      if (row.type !== "row") return;
      // Only the last row's pair leaves the block,
      // and only when it can never be !_ (a !_ row
      // ends the block with the canonical void pair,
      // which a tail call would not reproduce). A
      // procedure row is a statement, read as data:
      // a row answering a function ends the block
      // with !_ (the site conversion).
      emit(e, row.tree, tail && i === body.rows.length - 1 && tailEligible(row.tree, ve as VoidEnv), true);
      if (i < body.rows.length - 1) a.beqz(A1, end);
    });
    a.here(end);
    return;
  }
  body.rows.forEach((row, i) => {
    if (row.type === "row") {
      // The default row: its pair becomes the
      // block's answer exactly as it stands — but
      // only from the trailing row, whose answer
      // nothing after it can override.
      emit(e, row.tree, tail && i === body.rows.length - 1);
      a.j(end);
      return;
    }
    const next = a.uniq("branch");
    emit(e, row.cond, false, true);
    a.beqz(A1, next);
    // A branch arm's !_ falls through to the next
    // arm, so its calls are tail calls only when
    // the value can never be !_ (tailEligible).
    const elig = tail && tailEligible(row.value, ve as VoidEnv);
    if (row.value.type === "block") emitBlock(e, row.value, elig);
    else emit(e, row.value, elig);
    a.beqz(A1, next); // a !_ value moves to the next branch
    a.j(end);
    a.here(next);
  });
  a.li(A0, 0n);
  a.li(A1, 0n);
  a.here(end);
}

/** A composition's body: force the first stage with
 *  the function's own arguments, then each later
 *  stage with the value that flows out of the one
 *  before. The arguments sit in the frame's slots,
 *  mouth i at byte offset 8*i from the frame
 *  pointer. */
function emitComposeBody(
  e: REmit,
  tree: Extract<Tree, { type: "compose" }>,
  arity: number,
  tail = false,
): void {
  const a = e.a;
  const env = checkEnvOf(e);
  tree.stages.forEach((stage, si) => {
    const den = liftDen(stage, env);
    if ("reason" in den) throw new Error("emit: composition outside the slice");
    const stageTail = tail && si === tree.stages.length - 1;
    if (si === 0) {
      for (const cap of den.caps) {
        emit(e, cap);
        pushPair(a);
      }
      for (let i = 0; i < arity; i++) {
        a.emit(ld(A0, FP, 8 * i));
        a.li(A1, 1n);
        pushPair(a);
      }
      emitForceFromPairs(e, den, den.caps.length + arity, undefined, stageTail);
    } else {
      // The flowing value is saved beneath the
      // stage's captured pairs, then restacked behind
      // them: captured first, the added one behind.
      pushPair(a);
      for (const cap of den.caps) {
        emit(e, cap);
        pushPair(a);
      }
      const n = den.caps.length;
      a.emit(ld(A0, SP, 16 * n));
      a.emit(ld(A1, SP, 16 * n + 8));
      pushPair(a);
      emitForceFromPairs(e, den, n + 1, undefined, stageTail);
      a.emit(addi(SP, SP, 16)); // the saved slot
    }
  });
}

/** Project a vessel pattern from the sequence
 *  record in t5 into the frame slots. A missing
 *  element binds `!_`; a spread binds the rest as a
 *  sequence; a nested pattern reads the element as
 *  a sequence of its own. */
function projectPattern(
  e: REmit,
  elems: readonly PatternElem[],
  slots: ReadonlyMap<string, { v: number; f?: number }>,
): void {
  const a = e.a;
  a.emit(ld(T3, T5, 0)); // this level's length
  const bindVoid = (list: readonly PatternElem[]): void => {
    const names = new Set<string>();
    patternNames(list as readonly unknown[], names);
    for (const n of names) {
      const slot = slots.get(n) as { v: number; f?: number };
      a.li(T0, 0n);
      a.emit(sd(T0, FP, slot.v));
      a.emit(sd(T0, FP, slot.f as number));
    }
  };
  elems.forEach((el, i) => {
    const elem = el as { type?: string; name?: string; elems?: PatternElem[] };
    if (elem.type === "spread") {
      const slot = slots.get(elem.name as string) as { v: number; f?: number };
      const has = a.uniq("spreadHas");
      const stored = a.uniq("spreadDone");
      a.li(T0, BigInt(i));
      a.blt(T0, T3, has); // i < length: there is a rest
      a.li(T0, 0n);
      a.emit(sd(T0, FP, slot.v));
      a.emit(sd(T0, FP, slot.f as number));
      a.j(stored);
      a.here(has);
      a.li(T0, BigInt(i));
      a.emit(sub(T4, T3, T0)); // the rest's count
      a.emit(slli(T0, T4, 3));
      a.emit(addi(T0, T0, 8));
      emitAlloc(a, T0); // the rest's record in t6
      a.li(T0, BigInt(i));
      a.emit(sub(T4, T3, T0));
      a.emit(sd(T4, T6, 0));
      const loop = a.uniq("spreadLoop");
      const done = a.uniq("spreadLoopD");
      a.li(T1, 0n);
      a.here(loop);
      a.branch(5, T1, T4, done); // bge j, count
      a.emit(addi(T2, T1, i));
      a.emit(slli(T2, T2, 3));
      a.emit(add(T2, T5, T2));
      a.emit(ld(T2, T2, 8));
      a.emit(slli(T0, T1, 3));
      a.emit(add(T0, T6, T0));
      a.emit(sd(T2, T0, 8));
      a.emit(addi(T1, T1, 1));
      a.j(loop);
      a.here(done);
      a.emit(sd(T6, FP, slot.v));
      a.li(T0, 1n);
      a.emit(sd(T0, FP, slot.f as number));
      a.here(stored);
      return;
    }
    if (elem.type === "bracket" && elem.elems !== undefined) {
      const hit = a.uniq("patHit");
      const bound = a.uniq("patBound");
      a.li(T0, BigInt(i));
      a.blt(T0, T3, hit);
      bindVoid(elem.elems); // no element: every nested name is !_
      a.j(bound);
      a.here(hit);
      a.emit(ld(T0, T5, (1 + i) * 8)); // the element, a record of its own
      a.emit(addi(SP, SP, -16));
      a.emit(sd(T5, SP, 0));
      a.emit(mv(T5, T0));
      projectPattern(e, elem.elems, slots);
      a.emit(ld(T5, SP, 0));
      a.emit(addi(SP, SP, 16));
      a.emit(ld(T3, T5, 0)); // restore this level's length
      a.here(bound);
      return;
    }
    // A plain name.
    const slot = slots.get(elem.name as string) as { v: number; f?: number };
    const hit = a.uniq("patName");
    const stored = a.uniq("patNameD");
    a.li(T0, BigInt(i));
    a.blt(T0, T3, hit);
    a.li(T0, 0n);
    a.li(T1, 0n);
    a.j(stored);
    a.here(hit);
    a.emit(ld(T0, T5, (1 + i) * 8));
    a.li(T1, 1n);
    a.here(stored);
    a.emit(sd(T0, FP, slot.v));
    a.emit(sd(T1, FP, slot.f as number));
  });
}

/** The print routine: a0's signed decimal + newline
 *  to the UART. A leaf: clobbers t0-t5 only. */
function emitPrint(a: Asm): void {
  a.here("print");
  a.emit(addi(T3, ZERO, 0));
  a.emit(addi(SP, SP, -32));
  a.emit(addi(T2, SP, 32));
  a.emit(addi(T0, A0, 0));
  a.branch(4, A0, ZERO, "print_mag");
  a.j("print_loop");
  a.here("print_mag");
  a.emit(addi(T3, ZERO, 1));
  a.emit(sub(T0, ZERO, A0));
  a.here("print_loop");
  a.emit(addi(T1, ZERO, 10));
  a.emit(remu(T4, T0, T1));
  a.emit(divu(T0, T0, T1));
  a.emit(addi(T4, T4, 48));
  a.emit(addi(T2, T2, -1));
  a.emit(sb(T4, T2, 0));
  a.branch(1, T0, ZERO, "print_loop");
  a.branch(0, T3, ZERO, "print_out");
  a.li(T5, UART);
  a.emit(addi(T4, ZERO, 45));
  a.emit(sb(T4, T5, 0));
  a.here("print_out");
  a.li(T5, UART);
  a.here("print_chars");
  a.emit(lb(T4, T2, 0));
  a.emit(sb(T4, T5, 0));
  a.emit(addi(T2, T2, 1));
  a.emit(addi(T1, SP, 32));
  a.branch(1, T2, T1, "print_chars");
  a.emit(addi(T4, ZERO, 10));
  a.emit(sb(T4, T5, 0));
  a.emit(addi(SP, SP, 32));
  a.emit(ret());
}

/** Print a (value, present) pair: the value, or `!_`. */
function emitPrintPair(a: Asm): void {
  a.here("print_pair");
  a.beqz(A1, "print_pair_void");
  a.j("print");
  a.here("print_pair_void");
  a.li(T5, UART);
  a.li(T4, 33n); // '!'
  a.emit(sb(T4, T5, 0));
  a.li(T4, 95n); // '_'
  a.emit(sb(T4, T5, 0));
  a.li(T4, 10n);
  a.emit(sb(T4, T5, 0));
  a.emit(ret());
}

/** Copy the delay record at a0 into a fresh record
 *  with the addressed flag in a1; the new record's
 *  address comes back in a0. The copy is an
 *  evaluation-local record, so it is pushed on the
 *  delay stack. */
function emitCopyrec(a: Asm): void {
  a.here("copyrec");
  a.emit(ld(T3, A0, 16)); // the captured count
  a.emit(slli(T0, T3, 3));
  a.emit(addi(T0, T0, 32));
  emitAllocDelay(a, T0); // the new record in t6
  a.emit(addi(T5, T3, 4)); // the word count
  a.li(T1, 0n);
  const loop = "copyrec_loop";
  const done = "copyrec_done";
  a.here(loop);
  a.branch(5, T1, T5, done);
  a.emit(slli(T0, T1, 3));
  a.emit(add(T0, A0, T0));
  a.emit(ld(T0, T0, 0));
  a.emit(slli(T2, T1, 3));
  a.emit(add(T2, T6, T2));
  a.emit(sd(T0, T2, 0));
  a.emit(addi(T1, T1, 1));
  a.j(loop);
  a.here(done);
  a.emit(sd(A1, T6, 24));
  a.emit(mv(A0, T6));
  a.emit(ret());
}

/** The store proc for a scalar: write the value's
 *  bytes at the destination, the place's width of
 *  them (bytes past the eighth are zero). a0: the
 *  destination, a1: the width, a2: the value. The
 *  unit and the looping are the proc's — the
 *  machine side's — as the output ruling has it. */
function emitStoreScalar(a: Asm): void {
  a.here("out_store_scalar");
  a.emit(mv(T1, A0)); // the cursor
  a.li(T3, 0n); // the byte index
  const loop = "oss_loop";
  const done = "oss_done";
  const zeroB = "oss_zero";
  const store = "oss_store";
  a.here(loop);
  a.branch(5, T3, A1, done); // bge i, width
  a.li(T0, 8n);
  a.branch(5, T3, T0, zeroB); // bge i, 8: a zero byte
  a.emit(slli(T4, T3, 3));
  a.emit(srl(T4, A2, T4));
  a.j(store);
  a.here(zeroB);
  a.li(T4, 0n);
  a.here(store);
  a.emit(sb(T4, T1, 0));
  a.emit(addi(T1, T1, 1));
  a.emit(addi(T3, T3, 1));
  a.j(loop);
  a.here(done);
  a.emit(ret());
}

/** The store proc for a row: write each element in
 *  order, the place's width per element — exactly
 *  the row's length of writes (the MMIO guarantee
 *  the value itself carries). Where the elements
 *  land is the machine's fact, so it is the proc's:
 *  a RAM destination takes the row laid out at
 *  successive addresses; a device register takes
 *  every element at the register itself, once per
 *  element in order. a0: the destination, a1: the
 *  width, a2: the sequence record. */
function emitStoreSeq(a: Asm): void {
  a.here("out_store_seq");
  a.emit(mv(T6, A2)); // the record
  a.emit(ld(T0, T6, 0)); // the count
  a.emit(addi(SP, SP, -16));
  a.emit(sd(T0, SP, 0)); // keep the count on the stack
  a.li(T5, 0n); // the mode: 0 = same address, 1 = successive
  a.li(T0, RAM_BASE);
  a.bltu(A0, T0, "osq_mode"); // below RAM: a device register
  a.li(T5, 1n);
  a.here("osq_mode");
  a.emit(mv(T1, A0)); // the cursor
  a.li(T2, 0n); // the element index
  const eloop = "osq_eloop";
  const edone = "osq_done";
  const bloop = "osq_bloop";
  const enext = "osq_enext";
  const bzero = "osq_bzero";
  const bstore = "osq_bstore";
  a.here(eloop);
  a.emit(ld(T0, SP, 0));
  a.branch(5, T2, T0, edone); // bge index, count
  a.bnez(T5, "osq_elem");
  a.emit(mv(T1, A0)); // a register takes each element at itself
  a.here("osq_elem");
  a.emit(slli(T0, T2, 3));
  a.emit(add(T0, T6, T0));
  a.emit(ld(T4, T0, 8)); // the element
  a.li(T3, 0n); // the byte index
  a.here(bloop);
  a.branch(5, T3, A1, enext);
  a.li(T0, 8n);
  a.branch(5, T3, T0, bzero);
  a.emit(slli(T0, T3, 3));
  a.emit(srl(T0, T4, T0));
  a.j(bstore);
  a.here(bzero);
  a.li(T0, 0n);
  a.here(bstore);
  a.emit(sb(T0, T1, 0));
  a.emit(addi(T1, T1, 1));
  a.emit(addi(T3, T3, 1));
  a.j(bloop);
  a.here(enext);
  a.emit(addi(T2, T2, 1));
  a.j(eloop);
  a.here(edone);
  a.emit(addi(SP, SP, 16));
  a.emit(ret());
}

/** Can the boundary snapshot traverse this shape
 *  completely? A closure needs its denotation, with
 *  every captured argument's shape traversable in
 *  turn; a sequence needs its element shape; a
 *  structure, its fields'. Anything less, and the
 *  evaluation's delay stack is left standing — its
 *  records stay where they were built — rather than
 *  copied blind. Cyclic denotations (delays delaying
 *  each other by name) count as untraversable. */
function fullyShaped(ok: CheckOk, env: CheckEnv, seen: Set<ClosureDen> = new Set()): boolean {
  switch (ok.kind) {
    case "int":
    case "uint":
    case "addr":
      return true;
    case "closure": {
      if (ok.den === undefined || seen.has(ok.den)) return false;
      seen.add(ok.den);
      const r = ok.den.caps.every((t) => {
        const c = checkExpr(t, env);
        return !("reason" in c) && fullyShaped(c, env, seen);
      });
      seen.delete(ok.den);
      return r;
    }
    case "seq":
      return ok.elem !== undefined && fullyShaped(ok.elem, env, seen);
    case "struct":
      return ok.fields.every((f) => fullyShaped(f.kind, env, seen));
  }
}

/** The frame slots the definition boundary keeps, as
 *  offsets from the frame pointer. */
interface BoundarySlots {
  /** 1 when this call is the depth-0 boundary. */
  readonly bnd: number;
  /** The delay-stack pointer at entry (boundary only). */
  readonly base: number;
  /** The result pair, spilled across the snapshot. */
  readonly resV: number;
  readonly resF: number;
  /** The delay-stack pointer when the snapshot began. */
  readonly segLo: number;
}

/** The boundary prologue: a call at depth 0 owns a
 *  delay-stack segment — remember where it starts —
 *  and every call counts the depth. Runs after the
 *  frame is set up, before the body. */
function emitBoundaryPrologue(a: Asm, s: BoundarySlots): void {
  a.li(T4, DEPTH_CELL);
  a.emit(ld(T0, T4, 0)); // the depth
  a.emit(sltu(T1, ZERO, T0)); // depth > 0
  a.emit(xori(T1, T1, 1)); // is the boundary
  a.emit(sd(T1, FP, s.bnd));
  const inner = a.uniq("bndIn");
  a.beqz(T1, inner);
  a.li(T4, DSP_CELL);
  a.emit(ld(T2, T4, 0));
  a.emit(sd(T2, FP, s.base));
  a.here(inner);
  a.emit(addi(T0, T0, 1));
  a.li(T4, DEPTH_CELL);
  a.emit(sd(T0, T4, 0));
}

/** Copy the object whose address is in t5 into the
 *  heap: the snapshot a definition takes of its
 *  object (deep copy). The copied address comes back
 *  in t5. A delay record built in the dying segment
 *  [segLo, base) is copied, with everything it
 *  captured traversed in turn; a record from
 *  anywhere else — the heap, the static function
 *  objects, an outer segment — is already permanent
 *  and keeps its address. A sequence or structure
 *  record itself lives on the heap, but its elements
 *  and fields may point into the dying segment, so a
 *  container whose shape holds delays is always
 *  traversed and re-laid in the heap with the copied
 *  children inside. The copies go to the heap, never
 *  into the segment itself: a copy laid over an
 *  original that has not been read yet would corrupt
 *  the traversal. The shape drives the copy; only
 *  fully shaped values reach here. Clobbers t0-t4
 *  and t6; the machine stack is left as it was. */
function emitCopyValueR(e: REmit, shape: CheckOk, ctx: { base: number; segLo: number }): void {
  const a = e.a;
  const env = checkEnvOf(e);
  if (shape.kind === "int" || shape.kind === "uint" || shape.kind === "addr") return;
  if (shape.kind === "closure") {
    const den = shape.den as ClosureDen;
    const n = den.caps.length;
    const done = a.uniq("cpyDone");
    a.emit(ld(T0, FP, ctx.segLo));
    a.bltu(T5, T0, done); // below the segment: permanent
    a.emit(ld(T0, FP, ctx.base));
    a.bgeu(T5, T0, done); // at or above the base: an outer segment
    a.emit(addi(SP, SP, -16));
    a.emit(sd(T5, SP, 0)); // the source record
    den.caps.forEach((t, i) => {
      const capShape = checkExpr(t, env) as CheckOk;
      a.emit(ld(T0, SP, 16 * i)); // the source (i copies above it)
      a.emit(ld(T5, T0, (4 + i) * 8));
      emitCopyValueR(e, capShape, ctx);
      a.emit(addi(SP, SP, -16));
      a.emit(sd(T5, SP, 0)); // the copied cap
    });
    a.li(T0, BigInt((4 + n) * 8));
    emitAlloc(a, T0); // the copy, on the heap, in t6
    a.emit(ld(T0, SP, 16 * n)); // the source
    for (let s = 0; s < 4; s++) {
      a.emit(ld(T1, T0, 8 * s));
      a.emit(sd(T1, T6, 8 * s));
    }
    for (let i = n - 1; i >= 0; i--) {
      a.emit(ld(T1, SP, 0));
      a.emit(addi(SP, SP, 16));
      a.emit(sd(T1, T6, (4 + i) * 8));
    }
    a.emit(mv(T5, T6));
    a.emit(addi(SP, SP, 16)); // drop the source slot
    a.here(done);
    return;
  }
  if (shape.kind === "seq") {
    const elem = shape.elem as CheckOk;
    if (elem.kind === "int" || elem.kind === "uint" || elem.kind === "addr") return; // nothing inside can dangle
    // A workspace on the stack: i at 0, the length
    // at 8, the copy at 16, the source at 24.
    a.emit(addi(SP, SP, -32));
    a.emit(sd(T5, SP, 24));
    a.emit(ld(T0, T5, 0)); // the length
    a.emit(sd(T0, SP, 8));
    a.emit(addi(T0, T0, 1));
    a.emit(slli(T0, T0, 3));
    emitAlloc(a, T0); // the copy in t6
    a.emit(sd(T6, SP, 16));
    a.emit(ld(T0, SP, 8));
    a.emit(sd(T0, T6, 0));
    a.emit(sd(ZERO, SP, 0));
    const loop = a.uniq("cpySeq");
    const fin = a.uniq("cpySeqD");
    a.here(loop);
    a.emit(ld(T1, SP, 0));
    a.emit(ld(T0, SP, 8));
    a.branch(5, T1, T0, fin); // bge i, length
    a.emit(ld(T0, SP, 24));
    a.emit(slli(T2, T1, 3));
    a.emit(add(T0, T0, T2));
    a.emit(ld(T5, T0, 8)); // the element
    emitCopyValueR(e, elem, ctx);
    a.emit(ld(T0, SP, 16));
    a.emit(ld(T1, SP, 0));
    a.emit(slli(T2, T1, 3));
    a.emit(add(T0, T0, T2));
    a.emit(sd(T5, T0, 8)); // the copied element
    a.emit(ld(T1, SP, 0));
    a.emit(addi(T1, T1, 1));
    a.emit(sd(T1, SP, 0));
    a.j(loop);
    a.here(fin);
    a.emit(ld(T5, SP, 16));
    a.emit(addi(SP, SP, 32));
    return;
  }
  // A structure: the field count, then each field's
  // (value, flag) — the value copied by its shape,
  // the flag carried as it stands. A structure of
  // plain words has nothing inside that can dangle.
  if (shape.fields.every((f) => f.kind.kind === "int" || f.kind.kind === "uint" || f.kind.kind === "addr")) return;
  const n = shape.fields.length;
  a.emit(addi(SP, SP, -16));
  a.emit(sd(T5, SP, 0)); // the source record
  shape.fields.forEach((f, j) => {
    a.emit(ld(T0, SP, 16 * j)); // the source (j copies above it)
    a.emit(ld(T5, T0, (1 + 2 * j) * 8));
    emitCopyValueR(e, f.kind, ctx);
    a.emit(addi(SP, SP, -16));
    a.emit(sd(T5, SP, 0)); // the copied value
  });
  a.li(T0, BigInt((1 + 2 * n) * 8));
  emitAlloc(a, T0); // the copy in t6
  a.li(T1, BigInt(n));
  a.emit(sd(T1, T6, 0));
  for (let j = n - 1; j >= 0; j--) {
    a.emit(ld(T1, SP, 0));
    a.emit(addi(SP, SP, 16));
    a.emit(sd(T1, T6, (1 + 2 * j) * 8)); // the copied value
    a.emit(ld(T0, SP, 16 * j)); // the source (copies 0..j-1 above it)
    a.emit(ld(T1, T0, (2 + 2 * j) * 8));
    a.emit(sd(T1, T6, (2 + 2 * j) * 8)); // the flag, as it stands
  }
  a.emit(mv(T5, T6));
  a.emit(addi(SP, SP, 16)); // drop the source slot
}

/** The boundary epilogue: spill the result pair,
 *  balance the depth, and at the boundary snapshot
 *  the result into the heap and reclaim the segment.
 *  A shape the snapshot cannot traverse leaves the
 *  segment standing when the result is present; a
 *  `!_` result always reclaims. Runs with the result
 *  pair in (a0, a1) and leaves it there. */
function emitBoundaryEpilogue(
  e: REmit,
  s: BoundarySlots,
  shape: CheckOk,
  shaped: boolean,
): void {
  const a = e.a;
  a.emit(sd(A0, FP, s.resV));
  a.emit(sd(A1, FP, s.resF));
  a.li(T4, DEPTH_CELL);
  a.emit(ld(T0, T4, 0));
  a.emit(addi(T0, T0, -1));
  a.emit(sd(T0, T4, 0));
  const done = a.uniq("bndDone");
  a.emit(ld(T1, FP, s.bnd));
  a.beqz(T1, done); // a nested call: nothing to do
  if (e.memoDirty !== undefined) {
    // A shared value was stored from inside this
    // evaluation: it may point into this segment,
    // so the segment stands — no snapshot, no
    // reclaim — and the word is cleared for the
    // next boundary. The WASM stage's $memoDirty
    // discipline, with this runtime's one word.
    const clean = a.uniq("bndClean");
    a.li(T4, e.memoDirty);
    a.emit(ld(T0, T4, 0));
    a.beqz(T0, clean);
    a.emit(sd(ZERO, T4, 0));
    a.j(done);
    a.here(clean);
  }
  if (shaped) {
    const reclaim = a.uniq("bndReclaim");
    a.emit(ld(T0, FP, s.resF));
    a.beqz(T0, reclaim); // a !_ result: no snapshot
    a.li(T4, DSP_CELL);
    a.emit(ld(T0, T4, 0));
    a.emit(sd(T0, FP, s.segLo)); // the segment's low water
    a.emit(ld(T5, FP, s.resV));
    emitCopyValueR(e, shape, { base: s.base, segLo: s.segLo });
    a.emit(sd(T5, FP, s.resV));
    a.here(reclaim);
    a.li(T4, DSP_CELL);
    a.emit(ld(T0, FP, s.base));
    a.emit(sd(T0, T4, 0)); // the segment is reclaimed
  } else {
    a.emit(ld(T0, FP, s.resF));
    a.bnez(T0, done); // present but untraversable: leave it standing
    a.li(T4, DSP_CELL);
    a.emit(ld(T0, FP, s.base));
    a.emit(sd(T0, T4, 0));
  }
  a.here(done);
  a.emit(ld(A0, FP, s.resV));
  a.emit(ld(A1, FP, s.resF));
}

/** The shared hit routine: entered by a jump from
 *  a shared definition's head — so ra still names
 *  the definition's caller — with t0 at the cell's
 *  done word, the word known nonzero. The stored
 *  pair answers as it stands. One copy serves
 *  every shared definition: the code shares its
 *  arena with the data (the cells begin 64 MiB
 *  in), so per-definition code is kept lean. */
function emitMemoHit(a: Asm): void {
  a.here("memo_hit");
  a.emit(ld(A0, T0, -16)); // the value
  a.emit(ld(A1, T0, -8)); // its present word
  a.emit(ret());
}

/** The shared store routine: entered by a call
 *  from a shared definition's tail, with t0 at the
 *  cell, the computed pair in (a0, a1) and the
 *  frame still standing. Stands the pair in the
 *  cell — the value, its present word, and the
 *  done word last. The boundary epilogue has
 *  already balanced the depth, so the depth read
 *  here is the caller's: a store made from inside
 *  another evaluation (the depth is not zero)
 *  marks that evaluation's segment dirty, since
 *  the stored value may point into it, and its
 *  boundary will leave the segment standing.
 *  Clobbers t0, t1, t4; the pair is preserved. */
function emitMemoStore(a: Asm, dirty: bigint): void {
  a.here("memo_store");
  a.emit(sd(A0, T0, 0));
  a.emit(sd(A1, T0, 8));
  a.li(T1, 1n);
  a.emit(sd(T1, T0, 16)); // the done word, last
  const clean = a.uniq("memoStoreClean");
  a.li(T4, DEPTH_CELL);
  a.emit(ld(T0, T4, 0));
  a.beqz(T0, clean);
  a.li(T0, dirty);
  a.li(T1, 1n);
  a.emit(sd(T1, T0, 0));
  a.here(clean);
  a.emit(ret());
}

/** Whether the boundary snapshot of a shape emits
 *  no code at all: a scalar has nothing inside it,
 *  a sequence of scalars nothing that can dangle,
 *  and a structure of scalars the same — exactly
 *  the early returns in emitCopyValueR. Any other
 *  shape's copy is real code (a container's re-lay
 *  loop, a delay record's traversal). */
function copyIsEmpty(shape: CheckOk): boolean {
  switch (shape.kind) {
    case "int":
    case "uint":
    case "addr":
      return true;
    case "seq":
      return (
        shape.elem !== undefined &&
        (shape.elem.kind === "int" || shape.elem.kind === "uint" || shape.elem.kind === "addr")
      );
    case "struct":
      return shape.fields.every(
        (f) => f.kind.kind === "int" || f.kind.kind === "uint" || f.kind.kind === "addr",
      );
    case "closure":
      return false;
  }
}

/** The shape of a definition's result, for the
 *  boundary snapshot — the WASM stage's reading. */
function resultShapeOf(info: DefInfo): CheckOk {
  return info.kind === "fn"
    ? info.result
    : info.kind === "closure"
      ? { kind: "closure", ...(info.den !== undefined ? { den: info.den } : {}) }
      : info.kind === "seq"
        ? { kind: "seq", ...(info.elem !== undefined ? { elem: info.elem } : {}) }
        : info.kind === "struct"
          ? { kind: "struct", fields: info.fields }
          : info.kind === "addr"
            ? { kind: "addr", width: info.width }
            : info.kind === "uint"
              ? { kind: "uint" }
              : { kind: "int" };
}

/** One extra loadable segment: file-backed bytes at
 *  a guest address — the input cells and the input
 *  data area, present only when a program has inputs,
 *  so a host can patch the handed-in values into the
 *  image before the run. */
interface ElfSegment {
  readonly vaddr: bigint;
  readonly bytes: Uint8Array;
  readonly flags: number;
}

function buildElf(code: readonly number[], extra: readonly ElfSegment[] = []): Uint8Array {
  const phnum = 1 + extra.length;
  const headerSize = 64 + 56 * phnum;
  // Lay the segments out after the code, each offset
  // congruent to its vaddr modulo the page size.
  const laid: { seg: ElfSegment; offset: number }[] = [];
  let cursor = headerSize + code.length * 4;
  for (const seg of extra) {
    const want = Number(seg.vaddr % 0x1000n);
    const pad = (want - (cursor % 0x1000) + 0x1000) % 0x1000;
    cursor += pad;
    laid.push({ seg, offset: cursor });
    cursor += seg.bytes.length;
  }
  const out = new Uint8Array(cursor);
  const dv = new DataView(out.buffer);
  out.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0], 0); // magic, ELF64, LE
  dv.setUint16(16, 2, true); // ET_EXEC
  dv.setUint16(18, 243, true); // EM_RISCV
  dv.setUint32(20, 1, true);
  dv.setBigUint64(24, RAM_BASE, true); // entry = first code byte
  dv.setBigUint64(32, 64n, true); // phoff
  dv.setBigUint64(40, 0n, true); // shoff
  dv.setUint32(48, 0, true); // e_flags
  dv.setUint16(52, 64, true); // ehsize
  dv.setUint16(54, 56, true); // phentsize
  dv.setUint16(56, phnum, true); // phnum
  const phdr = (i: number, flags: number, offset: number, vaddr: bigint, size: number): void => {
    const ph = 64 + 56 * i;
    dv.setUint32(ph, 1, true); // PT_LOAD
    dv.setUint32(ph + 4, flags, true);
    dv.setBigUint64(ph + 8, BigInt(offset), true);
    dv.setBigUint64(ph + 16, vaddr, true);
    dv.setBigUint64(ph + 24, vaddr, true); // paddr
    dv.setBigUint64(ph + 32, BigInt(size), true); // filesz
    dv.setBigUint64(ph + 40, BigInt(size), true); // memsz
    dv.setBigUint64(ph + 48, 0x1000n, true); // align
  };
  phdr(0, 5, headerSize, RAM_BASE, code.length * 4); // R + X: the code only
  laid.forEach(({ seg, offset }, i) => {
    phdr(i + 1, seg.flags, offset, seg.vaddr, seg.bytes.length);
    out.set(seg.bytes, offset);
  });
  code.forEach((w, i) => dv.setUint32(headerSize + i * 4, w, true));
  return out;
}

export function compileProgramRiscv(
  source: string,
  header?: ReadonlyMap<string, HeaderSig>,
  options?: { imports?: ReadonlyMap<string, string> },
): RiscvCompileResult {
  const { rows } = readProgram(source, header, { ...(options?.imports !== undefined ? { imports: options.imports } : {}) });
  const seen = new Set<string>();
  type DefineRow = Extract<(typeof rows)[number], { type: "define" }>;
  const defs: DefineRow[] = [];
  for (const r of rows) {
    if (r.type !== "define" || seen.has(r.name)) continue;
    seen.add(r.name);
    defs.push(r);
  }
  // The inputs: names the header states a host hands
  // in, that this file uses without defining — the
  // WASM compiler's rule, word for word. A name the
  // file also defines is a definition, not an input —
  // the definition wins. An input counts only when
  // some definition's tree stands on it.
  const defNames = new Set(defs.map((d) => d.name));
  const treeNames = (tree: Tree, out: Set<string>): void => {
    if (tree.type === "name") out.add(tree.text);
    for (const v of Object.values(tree)) {
      if (Array.isArray(v)) {
        for (const item of v) if (typeof item === "object" && item !== null) treeNames(item as Tree, out);
      } else if (typeof v === "object" && v !== null) treeNames(v as Tree, out);
    }
  };
  const usedNames = new Set<string>();
  for (const d of defs) treeNames(d.tree, usedNames);
  const inputSigs = [...(header ?? new Map<string, HeaderSig>())].filter(
    ([name, sig]) => sig.input !== undefined && !defNames.has(name) && usedNames.has(name),
  );
  // An input's info is stated by the header and never
  // changes: always present, as the WASM side states
  // it. A character has no kind of its own in this
  // slice — its cell holds the code point, which is
  // an Int word here.
  const inputInfoOf = (sig: HeaderSig): DefInfo => {
    const input = sig.input as NonNullable<HeaderSig["input"]>;
    if (input.kind === "seq") return { kind: "seq", neverVoid: true, elem: { kind: "int" } };
    return { kind: "int", neverVoid: true };
  };
  const inputCells = new Map<string, bigint>(
    inputSigs.map(([name], i) => [name, INPUT_CELLS_BASE + 8n * BigInt(i)] as const),
  );
  const { anon, syn, reps } = collectSynthetics(defs.map((d) => d.tree));
  const synNames = new Set(syn.values());
  const entries: { name: string; tree: Tree }[] = [
    ...defs.map((d) => ({ name: d.name, tree: d.tree })),
    ...[...anon.values()].map((name) => ({ name, tree: reps.get(name) as Tree })),
    ...[...syn.values()].map((name) => ({ name, tree: reps.get(name) as Tree })),
  ];
  const infoOf = (en: { name: string; tree: Tree }, map: ReadonlyMap<string, DefInfo>) =>
    synNames.has(en.name)
      ? composeFnInfo(en.tree as Extract<Tree, { type: "compose" }>, map, anon, syn)
      : defInfo(en.tree, map, anon, syn);

  // The slice, in two phases over the definitions'
  // kinds, as in the WASM compiler: phase A resolves
  // kinds against provisional infos; phase B prunes
  // with reasons.
  const skipped = new Map<string, string>();
  // A provisional seat is the body's own reading of
  // the parameter, taken seat-blind: a parameter the
  // body reads as a sequence or as a function input is
  // provisionally one, so a recursive call meets
  // honest seats from the first round on. (The WASM
  // compiler's seed, ported: this emitter used to seed
  // every seat as a number, so a recursive walk over
  // its own sequence parameter — demo50's `len` — met
  // its own seed at the recursive call and was pruned
  // as "a sequence where a number goes".)
  const provKinds = (body: Tree, names: readonly string[]): Map<string, ParamKind> => {
    const needs = scanParamNeeds(body, names);
    return new Map(
      names.map((p) => {
        const s = needs.get(p);
        const kind: ParamKind =
          s?.has("closure") === true ? "closure" : s?.has("seq") === true ? "seq" : "int";
        return [p, kind] as const;
      }),
    );
  };
  // A provisional RESULT kind, seeded from the body's
  // own shape: a definition whose arm is plainly a
  // sequence — a wide construct or product, an open
  // slice, a sequence parameter returned whole — is
  // provisionally a sequence, and so is one whose arm
  // is a bare call into a definition already seeded
  // that way (evidence propagates to a fixpoint). A
  // recursive call meets its own seed from the first
  // round on, so a cycle of definitions returning a
  // sequence through one another resolves without an
  // identity wrapper faking the kind. The seed is only
  // a starting point: Phase A still has to derive it,
  // and Phase B still prunes a definition whose check
  // fails against the settled table.
  const seqEvidence = new Map<string, boolean>();
  {
    const armsOf = (tree: Tree): Tree[] => {
      const out: Tree[] = [];
      const walk = (b: Tree | BlockBody): void => {
        if (b.type === "block") {
          for (const r of b.rows) walk(r.type === "branch" ? r.value : r.tree);
        } else out.push(b);
      };
      walk(tree.type === "lambda" ? tree.body : tree);
      return out;
    };
    const syntacticSeq = (t: Tree, seqParams: ReadonlySet<string>): boolean => {
      switch (t.type) {
        case "construct":
        case "product":
          return t.items.length >= 2;
        case "bracket":
          return (
            (t.inner.type === "construct" || t.inner.type === "product") &&
            t.inner.items.length >= 2
          );
        case "marked":
          return t.marks.includes("_~");
        case "infix":
          return t.op === "'" && t.right.type === "marked";
        case "name":
          return seqParams.has(t.text);
        default:
          return false;
      }
    };
    const bareTarget = (t: Tree): string | undefined => {
      if (t.type === "name") return t.text;
      if (t.type === "apply") {
        const { head } = spine(t);
        return head.type === "name" ? head.text : undefined;
      }
      return undefined;
    };
    const seqParamsOf = (tree: Tree): ReadonlySet<string> => {
      if (tree.type !== "lambda") return new Set();
      const shape = defShape(tree);
      // A name bound by a spread is the rest of a
      // sequence — a sequence by construction, the
      // same reading defInfo's derivation gives it.
      // The seed has to know it too, or a recursive
      // definition whose one arm returns that name
      // and whose other arm is the recursive call
      // itself meets its own provisional kind (a
      // number) at the merge and never settles.
      const spreads = new Set<string>();
      let names: readonly string[] = [];
      if (shape.pattern !== undefined) {
        const bound = new Set<string>();
        patternNames(shape.pattern, bound);
        collectSpreads(shape.pattern, spreads);
        names = [...bound];
      } else if (shape.rows !== undefined) {
        names = shape.rows.flatMap((r) => (r.type === "name" ? [r.name] : []));
      } else if (shape.params !== undefined) {
        names = shape.params;
      }
      const prov = provKinds(tree.body as Tree, names);
      return new Set(names.filter((n) => prov.get(n) === "seq" || spreads.has(n)));
    };
    for (const en of entries) {
      const sp = seqParamsOf(en.tree);
      seqEvidence.set(en.name, armsOf(en.tree).some((a) => syntacticSeq(a, sp)));
    }
    for (let changed = true; changed; ) {
      changed = false;
      for (const en of entries) {
        if (seqEvidence.get(en.name) === true) continue;
        const hit = armsOf(en.tree).some((a) => {
          const target = bareTarget(a);
          return target !== undefined && seqEvidence.get(target) === true;
        });
        if (hit) {
          seqEvidence.set(en.name, true);
          changed = true;
        }
      }
    }
  }
  let infos = new Map<string, DefInfo>();
  for (const en of entries) {
    if (synNames.has(en.name)) {
      infos.set(en.name, { kind: "fn", arity: 1, result: { kind: "int" }, params: ["int"] });
      continue;
    }
    const shape = defShape(en.tree);
    if (shape.reason !== undefined) {
      if (!en.name.startsWith("anon#")) skipped.set(en.name, shape.reason);
    } else if (shape.pattern !== undefined) {
      infos.set(en.name, {
        kind: "fn",
        arity: 1,
        result: seqEvidence.get(en.name) === true ? { kind: "seq" } : { kind: "int" },
        params: ["seq"],
      });
    } else if (shape.rows !== undefined) {
      const rows = shape.rows.filter(
        (r): r is Extract<ParamRow, { type: "name" }> => r.type === "name",
      );
      const names = rows.map((r) => r.name);
      const body = (en.tree as Extract<Tree, { type: "lambda" }>).body as Tree;
      const prov = provKinds(body, names);
      infos.set(en.name, {
        kind: "fn",
        arity: shape.rows.length,
        result: seqEvidence.get(en.name) === true ? { kind: "seq" } : { kind: "int" },
        params: names.map((n) => prov.get(n) as ParamKind),
        defaults: shape.rows.map((r) => (r.type === "name" ? r.default : undefined)),
      });
    } else if (shape.params !== undefined) {
      const body = (en.tree as Extract<Tree, { type: "lambda" }>).body as Tree;
      const prov = provKinds(body, shape.params);
      infos.set(en.name, {
        kind: "fn",
        arity: shape.params.length,
        result: seqEvidence.get(en.name) === true ? { kind: "seq" } : { kind: "int" },
        params: shape.params.map((p) => prov.get(p) as ParamKind),
      });
    } else infos.set(en.name, { kind: "int", neverVoid: false });
  }
  for (const [name, sig] of inputSigs) infos.set(name, inputInfoOf(sig));
  for (let round = 0; round <= entries.length + 2; round++) {
    const next = new Map<string, DefInfo>();
    for (const en of entries) {
      const provisional = infos.get(en.name);
      if (provisional === undefined) continue;
      const got = infoOf(en, infos);
      next.set(en.name, "reason" in got ? provisional : got.info);
    }
    // The inputs' infos are stated, not derived: they
    // ride along in every round, as on the WASM side.
    for (const [name, sig] of inputSigs) next.set(name, inputInfoOf(sig));
    const stable = JSON.stringify([...next]) === JSON.stringify([...infos]);
    infos = next;
    if (stable) break;
  }
  for (let pass = 0, changed = true; changed && pass <= entries.length + 2; pass++) {
    changed = false;
    for (const en of entries) {
      if (!infos.has(en.name)) continue;
      const got = infoOf(en, infos);
      if ("reason" in got) {
        infos.delete(en.name);
        skipped.set(en.name, got.reason);
        changed = true;
      } else if (JSON.stringify(got.info) !== JSON.stringify(infos.get(en.name))) {
        infos.set(en.name, got.info);
        changed = true;
      }
    }
  }

  const compiled = defs.filter((d) => infos.has(d.name));
  const anonLive = [...anon.values()].filter((name) => infos.has(name));
  const synLive = [...syn.values()].filter((name) => infos.has(name));
  const fnNames = [
    ...compiled.map((d) => d.name),
    ...anonLive,
    ...synLive,
    ...inputSigs.map(([n]) => n),
  ];
  const index = new Map(fnNames.map((n, i) => [n, i] as const));
  const treeOf = new Map(entries.map((en) => [en.name, en.tree] as const));
  // Which definitions can never answer `!_`: start
  // from every compiled name (and every input, whose
  // header states it present) and disqualify any
  // whose body can answer `!_` under the current set,
  // to a fixpoint. The property is coinductive — a
  // recursive definition stands as long as every arm
  // stands — so the greatest fixpoint is the honest
  // one, and treeMayVoid is conservative at every
  // step, so a name leaves the set on any doubt. A
  // closure definition's value is a record, present
  // as it stands, and is never disqualified. (The
  // WASM compiler's analysis, ported; its seat list
  // is this stage's shape — pattern-bound names take
  // their kinds from the body's own reading, as in
  // defInfo, and a parameter block's names are its
  // name rows'.)
  const neverVoid = new Set<string>();
  {
    const veOf = new Map<string, VoidEnv>();
    for (const en of entries) {
      const info = infos.get(en.name);
      if (info === undefined) continue;
      const shape = defShape(en.tree);
      let paramNames: readonly string[] = [];
      let paramKinds = new Map<string, ParamKind>();
      if (synNames.has(en.name)) {
        paramNames = Array.from(
          { length: info.kind === "fn" ? info.arity : 0 },
          (_, i) => `#${i}`,
        );
      } else if (info.kind === "fn" && shape.pattern !== undefined) {
        const bound = new Set<string>();
        patternNames(shape.pattern as readonly unknown[], bound);
        const spreads = new Set<string>();
        collectSpreads(shape.pattern, spreads);
        const body = (en.tree as Extract<Tree, { type: "lambda" }>).body as Tree;
        const needs = scanParamNeeds(body, [...bound]);
        paramNames = [...bound];
        paramKinds = new Map(
          paramNames.map((p) => {
            const s = needs.get(p);
            const kind: ParamKind = spreads.has(p)
              ? "seq"
              : s?.has("closure") === true
                ? "closure"
                : s?.has("seq") === true
                  ? "seq"
                  : "int";
            return [p, kind] as const;
          }),
        );
      } else if (info.kind === "fn" && shape.rows !== undefined) {
        const names = shape.rows
          .filter((r): r is Extract<ParamRow, { type: "name" }> => r.type === "name")
          .map((r) => r.name);
        paramNames = names;
        paramKinds = new Map(
          names.map((p, i) => [p, info.params[i] ?? "int"] as const),
        );
      } else if (info.kind === "fn" && shape.params !== undefined) {
        paramNames = shape.params;
        paramKinds = new Map(
          paramNames.map((p, i) => [p, info.params[i] ?? "int"] as const),
        );
      }
      veOf.set(en.name, {
        params: new Set(paramNames),
        cenv: { params: paramKinds, infos, anon, syn },
        neverVoid,
      });
    }
    for (const en of entries) if (infos.has(en.name)) neverVoid.add(en.name);
    for (const [name] of inputSigs) neverVoid.add(name);
    for (let changed = true; changed; ) {
      changed = false;
      for (const name of [...neverVoid]) {
        const ve = veOf.get(name);
        if (ve === undefined) continue; // an input: stated present
        if (infos.get(name)?.kind === "closure") continue; // a record is present
        const tree = treeOf.get(name) as Tree;
        const body = tree.type === "lambda" ? tree.body : tree;
        if (treeMayVoid(body, ve)) {
          neverVoid.delete(name);
          changed = true;
        }
      }
    }
  }
  // Which value definitions are computed once and
  // shared by every later reference — the WASM
  // stage's rule, word for word. A definition whose
  // computing writes output is recomputed at each
  // reference instead, so its writes happen as
  // often as they did before sharing: it is tainted.
  // Taint starts at any body that writes with `#`
  // and spreads to every definition whose body
  // mentions a tainted name outside its own
  // binders. The walk is syntactic and conservative
  // — a get's key is walked too, though the slice
  // only ever emits literal keys — because
  // under-tainting would drop a write.
  const memoNames: string[] = [];
  {
    const refsOf = new Map<string, { refs: Set<string>; writes: boolean }>();
    function walkTree(
      t: Tree,
      bound: ReadonlySet<string>,
      acc: { refs: Set<string>; writes: boolean },
    ): void {
      switch (t.type) {
        case "name":
          if (!bound.has(t.text)) acc.refs.add(t.text);
          return;
        case "literal":
        case "unit":
        case "void":
          return;
        case "bracket":
          walkTree(t.inner, bound, acc);
          return;
        case "lambda": {
          const inner = new Set(bound);
          for (const p of t.params) inner.add(p);
          if (t.pattern !== undefined) patternNames(t.pattern, inner);
          const rows = t.seats ?? t.rows;
          if (rows !== undefined) {
            for (const r of rows) for (const n of seatNames(r)) inner.add(n);
            for (const r of rows) {
              if (r.type === "name" && r.default !== undefined) walkTree(r.default, inner, acc);
            }
          }
          walkBody(t.body, inner, acc);
          return;
        }
        case "struct": {
          const inner = new Set(bound);
          for (const f of t.fields) inner.add(f.name);
          for (const f of t.fields) walkTree(f.value, inner, acc);
          return;
        }
        case "infix":
          if (t.op === "#") acc.writes = true;
          walkTree(t.left, bound, acc);
          walkTree(t.right, bound, acc);
          return;
        case "product":
        case "construct":
          for (const item of t.items) walkTree(item, bound, acc);
          return;
        case "compose":
          for (const s of t.stages) walkTree(s, bound, acc);
          return;
        case "apply":
          walkTree(t.fn, bound, acc);
          walkTree(t.arg, bound, acc);
          return;
        case "pointfree":
          for (const a of t.args) walkTree(a, bound, acc);
          return;
        case "marked":
          walkTree(t.core, bound, acc);
          return;
      }
    }
    function walkBody(
      body: Tree | BlockBody,
      bound: ReadonlySet<string>,
      acc: { refs: Set<string>; writes: boolean },
    ): void {
      if (body.type === "block") {
        for (const row of body.rows) {
          if (row.type === "row") walkTree(row.tree, bound, acc);
          else {
            walkTree(row.cond, bound, acc);
            walkBody(row.value, bound, acc);
          }
        }
        return;
      }
      walkTree(body, bound, acc);
    }
    for (const en of entries) {
      if (!infos.has(en.name)) continue;
      const acc = { refs: new Set<string>(), writes: false };
      walkTree(en.tree, new Set(), acc);
      refsOf.set(en.name, acc);
    }
    const tainted = new Set<string>();
    for (const [name, acc] of refsOf) if (acc.writes) tainted.add(name);
    for (let changed = true; changed; ) {
      changed = false;
      for (const [name, acc] of refsOf) {
        if (tainted.has(name)) continue;
        for (const r of acc.refs) {
          if (tainted.has(r)) {
            tainted.add(name);
            changed = true;
            break;
          }
        }
      }
    }
    const inputNames = new Set(inputSigs.map(([n]) => n));
    for (const n of fnNames) {
      const info = infos.get(n) as DefInfo;
      if (info.kind === "fn" || info.kind === "closure") continue;
      if (inputNames.has(n) || tainted.has(n)) continue;
      memoNames.push(n);
    }
  }
  const arities: Record<string, number> = {};
  const closures: string[] = [];
  const sequences: string[] = [];
  const structures: string[] = [];
  for (const d of compiled) {
    const info = infos.get(d.name) as DefInfo;
    if (info.kind === "fn") arities[d.name] = info.arity;
    else if (info.kind === "closure") closures.push(d.name);
    else if (info.kind === "seq") sequences.push(d.name);
    else if (info.kind === "struct") structures.push(d.name);
  }

  // The shared-value cells sit right above the
  // static function objects, one (value, present,
  // done) triple of words per shared definition, in
  // the order the eligibility walk found them, with
  // the dirty word above the last cell. The heap
  // starts above them all and only grows away, so
  // nothing a program allocates can overwrite a
  // stored value — the WASM stage's safe ground,
  // at this stage's addresses.
  const staticBytes = fnNames.length * 64;
  const memoCells = new Map<string, bigint>(
    memoNames.map(
      (name, j) => [name, STATIC_BASE + BigInt(staticBytes + 24 * j)] as const,
    ),
  );
  const memoDirty =
    memoNames.length === 0
      ? undefined
      : STATIC_BASE + BigInt(staticBytes + 24 * memoNames.length);
  const memoBytes = memoNames.length === 0 ? 0 : 24 * memoNames.length + 8;

  const a = new Asm();
  const rawNames = new Set(
    fnNames.filter((n) => !inputCells.has(n)),
  );
  const baseEmit: Omit<REmit, "params" | "slots" | "tailFrame"> = {
    a, infos, anon, syn, index, fnNames, memoDirty,
    neverVoid,
    memoNames: new Set(memoNames),
    rawNames,
  };
  // The one wrapper frame shape, shared by every
  // definition: the saved pair, then the boundary
  // slots — the value definitions' long-standing
  // layout, now every wrapper's.
  const wrapperSlots: BoundarySlots = { bnd: 16, base: 24, resV: 32, resF: 40, segLo: 48 };
  // Entry: the stack, the cells, the static function
  // objects (one per function and addressed flag,
  // written once here and never overwritten), each
  // compiled value definition in written order with
  // its pair printed, then the finisher.
  a.li(SP, STACK_TOP);
  a.li(T0, HEAP_BASE + BigInt(staticBytes + memoBytes));
  a.li(T1, HEAP_CELL);
  a.emit(sd(T0, T1, 0));
  a.li(T0, SCRATCH);
  a.li(T1, DSP_CELL);
  a.emit(sd(T0, T1, 0));
  a.li(T1, DEPTH_CELL);
  a.emit(sd(ZERO, T1, 0));
  if (memoDirty !== undefined) {
    // The shared-value cells and the dirty word
    // start zeroed: every done word reads "not
    // computed yet", and no store is outstanding.
    const zeroTop = a.uniq("memoZero");
    a.li(T0, memoCells.get(memoNames[0] as string) as bigint);
    a.li(T1, memoDirty + 8n);
    a.here(zeroTop);
    a.emit(sd(ZERO, T0, 0));
    a.emit(addi(T0, T0, 8));
    a.bltu(T0, T1, zeroTop);
  }
  fnNames.forEach((name, i) => {
    const info = infos.get(name) as DefInfo;
    const arity = info.kind === "fn" ? info.arity : 0;
    for (const addressed of [0, 1] as const) {
      a.li(T0, STATIC_BASE + BigInt(i * 64 + addressed * 32));
      a.li(T1, BigInt(i));
      a.emit(sd(T1, T0, 0));
      a.li(T1, BigInt(arity));
      a.emit(sd(T1, T0, 8));
      a.emit(sd(ZERO, T0, 16));
      a.li(T1, BigInt(addressed));
      a.emit(sd(T1, T0, 24));
    }
  });
  for (const d of compiled) {
    if ((infos.get(d.name) as DefInfo).kind === "fn") continue;
    a.jal(RA, `def:${d.name}`);
    a.jal(RA, "print_pair");
  }
  a.li(T0, FINISHER);
  a.li(T1, 0x5555n);
  a.emit(sw(T1, T0, 0));
  a.here("halt");
  a.j("halt");
  emitPrint(a);
  emitPrintPair(a);
  emitCopyrec(a);
  emitStoreScalar(a);
  emitStoreSeq(a);
  if (memoDirty !== undefined) {
    emitMemoHit(a);
    emitMemoStore(a, memoDirty);
  }
  // The wrappers' boundary bookkeeping, shared:
  // every wrapper's frame is the same shape (the
  // slots below), so the prologue and the two
  // copy-free epilogues are emitted once here and
  // called, not inlined per definition — the code
  // shares its arena with the data, and a program
  // of thousands of definitions must stay lean
  // (the memo routines' discipline, extended to
  // the boundary the tail-call split gave every
  // definition). A result whose snapshot copy is
  // real code keeps its inline epilogue in the
  // wrapper; these two cover the rest: a shaped
  // result the copy passes over (reclaim the
  // segment) and an unshaped one (a present result
  // leaves its segment standing).
  {
    const e: REmit = { ...baseEmit, params: new Map(), slots: new Map() };
    a.here("bnd_pro");
    emitBoundaryPrologue(a, wrapperSlots);
    a.emit(ret());
    a.here("bnd_epi_reclaim");
    emitBoundaryEpilogue(e, wrapperSlots, { kind: "int" }, true);
    a.emit(ret());
    a.here("bnd_epi_unshaped");
    emitBoundaryEpilogue(e, wrapperSlots, { kind: "int" }, false);
    a.emit(ret());
  }

  const epilogue = (frame: number, raOff: number, savedOff: number): void => {
    a.emit(ld(RA, FP, raOff));
    a.emit(ld(T6, FP, savedOff));
    a.emit(addi(SP, FP, frame));
    a.emit(mv(FP, T6));
    a.emit(ret());
  };

  // Every definition is emitted twice, as on the
  // WASM stage: a wrapper (at `def:`), which owns
  // the definition boundary — the call-depth
  // bookkeeping and the snapshot — and a raw twin
  // (at `raw:`), which holds the body itself. A
  // call in tail position tears the current raw
  // frame down and jumps to the callee's raw twin,
  // so a chain of tail calls runs in constant
  // stack under the one outermost wrapper, whose
  // boundary answers for the chain's result (with
  // the wrapper-owning definition's own result
  // shape, as on the WASM stage). The wrapper's
  // frame is the value definitions' long-standing
  // one: the saved pair, then the boundary slots.
  // Its setup and prologue read and write only the
  // frame and the t registers, so the argument
  // registers reach the raw twin as they arrived.
  const emitWrapper = (name: string, info: DefInfo, memoCell: bigint | undefined): void => {
    const e: REmit = { ...baseEmit, params: new Map(), slots: new Map() };
    if (memoCell !== undefined) {
      // A shared definition: if the done word
      // stands, the shared hit routine answers the
      // stored pair as it stands — no frame, no
      // depth count, no boundary. Every reference
      // and the entry's own call arrive here, so
      // this one test is the whole fast path. (A
      // jump, not a branch, and ra left untouched:
      // the routine may sit a whole program away,
      // and it returns straight to this
      // definition's caller.)
      const body = a.uniq("memoBody");
      a.li(T0, memoCell + 16n);
      a.emit(ld(T1, T0, 0)); // the done word
      a.beqz(T1, body);
      a.jal(ZERO, "memo_hit");
      a.here(body);
    }
    a.emit(addi(SP, SP, -56));
    a.emit(sd(RA, SP, 0));
    a.emit(sd(FP, SP, 8));
    a.emit(mv(FP, SP));
    a.jal(RA, "bnd_pro");
    a.jal(RA, `raw:${name}`);
    const shape = resultShapeOf(info);
    const shaped = fullyShaped(shape, checkEnvOf(e));
    if (!shaped) a.jal(RA, "bnd_epi_unshaped");
    else if (copyIsEmpty(shape)) a.jal(RA, "bnd_epi_reclaim");
    else emitBoundaryEpilogue(e, wrapperSlots, shape, true);
    if (memoCell !== undefined) {
      // Stand the computed pair in the cell, by way
      // of the shared store routine. ra is safe to
      // spend on the call: the frame teardown below
      // reloads it from its slot.
      a.li(T0, memoCell);
      a.jal(RA, "memo_store");
    }
    epilogue(56, 0, 8);
  };

  for (const name of fnNames) {
    const info = infos.get(name) as DefInfo;
    const tree = treeOf.get(name) as Tree;
    a.here(`def:${name}`);
    const inputCell = inputCells.get(name);
    if (inputCell !== undefined) {
      // An input: the value the host handed in through
      // the cell — a number or a character itself, or
      // a sequence record's address. The name is
      // always present, and the cell is read at call
      // time. A sequence cell still holding zero was
      // never placed: it reads through the empty
      // record at the input data area's base, whose
      // length word is always zero.
      a.li(T0, inputCell);
      a.emit(ld(A0, T0, 0));
      if (info.kind === "seq") {
        const placed = a.uniq("inputPlaced");
        a.bnez(A0, placed);
        a.li(A0, INPUT_DATA_BASE);
        a.here(placed);
      }
      a.li(A1, 1n);
      a.emit(ret());
      continue;
    }
    if (info.kind !== "fn") {
      // The wrapper owns the boundary (and the
      // shared cell, when this definition has one);
      // the raw twin holds the body alone, in a
      // frame of just the saved pair — a value
      // definition's body names no parameters, so
      // no slot is read through the frame pointer.
      emitWrapper(name, info, memoCells.get(name));
      a.here(`raw:${name}`);
      a.emit(addi(SP, SP, -16));
      a.emit(sd(RA, SP, 0));
      a.emit(sd(FP, SP, 8));
      a.emit(mv(FP, SP));
      const e: REmit = {
        ...baseEmit,
        params: new Map(),
        slots: new Map(),
        tailFrame: { frame: 16, raOff: 0, savedOff: 8 },
      };
      // A value definition whose body may answer the
      // function itself (the binding law) is read at
      // its own root the way the boundary reads it:
      // the function stays in the cell, and the
      // definition's pair is the void pair. A closure
      // definition's root keeps the record it makes.
      emit(e, tree, true, info.kind !== "closure");
      epilogue(16, 0, 8);
      continue;
    }
    if (synNames.has(name)) {
      // A composition: the wrapper owns the
      // boundary; the raw twin's plain frame holds
      // the arguments, the stages forced in written
      // order.
      const k = info.arity;
      const frame = 8 * k + 16;
      emitWrapper(name, info, undefined);
      a.here(`raw:${name}`);
      a.emit(addi(SP, SP, -frame));
      for (let i = 0; i < k; i++) a.emit(sd(A(i), SP, 8 * i));
      a.emit(sd(RA, SP, 8 * k));
      a.emit(sd(FP, SP, 8 * k + 8));
      a.emit(mv(FP, SP));
      const e: REmit = {
        ...baseEmit,
        params: new Map(),
        slots: new Map(),
        tailFrame: { frame, raOff: 8 * k, savedOff: 8 * k + 8 },
      };
      emitComposeBody(e, tree as Extract<Tree, { type: "compose" }>, k, true);
      epilogue(frame, 8 * k, 8 * k + 8);
      continue;
    }
    const shape = defShape(tree);
    const body = (tree as Extract<Tree, { type: "lambda" }>).body;
    if (shape.pattern !== undefined) {
      const boundSet = new Set<string>();
      patternNames(shape.pattern as readonly unknown[], boundSet);
      const names = [...boundSet];
      const spreads = new Set<string>();
      collectSpreads(shape.pattern, spreads);
      const needs = scanParamNeeds(body as Tree, names);
      const kinds = new Map<string, ParamKind>();
      for (const p of names) {
        if (spreads.has(p)) {
          kinds.set(p, "seq");
          continue;
        }
        const s = needs.get(p);
        kinds.set(p, s?.has("closure") === true ? "closure" : s?.has("seq") === true ? "seq" : "int");
      }
      const slots = new Map(names.map((n, j) => [n, { v: 16 * j, f: 16 * j + 8 }] as const));
      const frame = 16 * names.length + 16;
      emitWrapper(name, info, undefined);
      a.here(`raw:${name}`);
      a.emit(addi(SP, SP, -frame));
      a.emit(sd(RA, SP, 16 * names.length));
      a.emit(sd(FP, SP, 16 * names.length + 8));
      a.emit(mv(FP, SP));
      const e: REmit = {
        ...baseEmit,
        params: kinds,
        slots,
        tailFrame: { frame, raOff: 16 * names.length, savedOff: 16 * names.length + 8 },
      };
      a.emit(mv(T5, A0)); // the sequence being projected
      projectPattern(e, shape.pattern, slots);
      if (body.type === "block") emitBlock(e, body, true);
      else emit(e, body, true);
      epilogue(frame, 16 * names.length, 16 * names.length + 8);
      continue;
    }
    if (info.defaults !== undefined) {
      const rows = (shape.rows as readonly ParamRow[]).filter(
        (r): r is Extract<ParamRow, { type: "name" }> => r.type === "name",
      );
      const names = rows.map((r) => r.name);
      const kinds = new Map(names.map((n, i) => [n, info.params[i] as ParamKind] as const));
      const slots = new Map(names.map((n, i) => [n, { v: 16 * i, f: 16 * i + 8 }] as const));
      const k = names.length;
      const frame = 16 * k + 16;
      emitWrapper(name, info, undefined);
      a.here(`raw:${name}`);
      a.emit(addi(SP, SP, -frame));
      for (let i = 0; i < k; i++) {
        a.emit(sd(A(2 * i), SP, 16 * i));
        a.emit(sd(A(2 * i + 1), SP, 16 * i + 8));
      }
      a.emit(sd(RA, SP, 16 * k));
      a.emit(sd(FP, SP, 16 * k + 8));
      a.emit(mv(FP, SP));
      const e: REmit = {
        ...baseEmit,
        params: kinds,
        slots,
        tailFrame: { frame, raOff: 16 * k, savedOff: 16 * k + 8 },
      };
      const epi = a.uniq("defaultsEpi");
      const voidRet = a.uniq("defaultsVoid");
      rows.forEach((r, i) => {
        if (r.default === undefined) {
          // A plain mouth left !_ stops the call.
          a.emit(ld(T0, FP, 16 * i + 8));
          a.beqz(T0, voidRet);
        } else {
          const filled = a.uniq("defaultFilled");
          a.emit(ld(T0, FP, 16 * i + 8));
          a.bnez(T0, filled);
          emit(e, r.default);
          a.emit(sd(A0, FP, 16 * i));
          a.emit(sd(A1, FP, 16 * i + 8));
          a.here(filled);
        }
      });
      if (body.type === "block") emitBlock(e, body, true);
      else emit(e, body, true);
      a.j(epi);
      a.here(voidRet);
      a.li(A0, 0n);
      a.li(A1, 0n);
      a.here(epi);
      epilogue(frame, 16 * k, 16 * k + 8);
      continue;
    }
    // A plain lambda — or a parameter block (or a
    // mixed header's name seats) with no default
    // anywhere, which defInfo derives as a plain
    // function: the pair convention has nothing to
    // fill, so its arguments travel as plain values
    // and its mouths are the seat rows' names, in
    // seat order. (The WASM emitter takes every
    // function's names from the seat list, so the
    // shape stands there too.) This branch used to
    // read shape.params alone, which is undefined
    // for a rows shape — a no-default parameter
    // block crashed the emitter on exactly that
    // read.
    const names =
      shape.params ??
      (shape.rows as readonly ParamRow[])
        .filter((r): r is Extract<ParamRow, { type: "name" }> => r.type === "name")
        .map((r) => r.name);
    const kinds = new Map(names.map((n, i) => [n, info.params[i] as ParamKind] as const));
    const slots = new Map(names.map((n, i) => [n, { v: 8 * i }] as const));
    const k = names.length;
    const frame = 8 * k + 16;
    emitWrapper(name, info, undefined);
    a.here(`raw:${name}`);
    a.emit(addi(SP, SP, -frame));
    for (let i = 0; i < k; i++) a.emit(sd(A(i), SP, 8 * i));
    a.emit(sd(RA, SP, 8 * k));
    a.emit(sd(FP, SP, 8 * k + 8));
    a.emit(mv(FP, SP));
    const e: REmit = {
      ...baseEmit,
      params: kinds,
      slots,
      tailFrame: { frame, raOff: 8 * k, savedOff: 8 * k + 8 },
    };
    if (body.type === "block") emitBlock(e, body, true);
    else emit(e, body, true);
    epilogue(frame, 8 * k, 8 * k + 8);
  }

  // With inputs come the two extra loadable
  // segments: the cells and the input data area,
  // file-backed zeros a host patches before the run.
  // Without inputs the ELF is exactly what it was.
  const extra: ElfSegment[] =
    inputSigs.length === 0
      ? []
      : [
          {
            vaddr: INPUT_CELLS_BASE,
            bytes: new Uint8Array(8 * inputSigs.length),
            flags: 6, // R + W
          },
          {
            vaddr: INPUT_DATA_BASE,
            bytes: new Uint8Array(INPUT_DATA_SIZE),
            flags: 6, // R + W
          },
        ];
  return {
    elf: buildElf(a.finish(), extra),
    compiled: compiled.map((d) => d.name),
    arities,
    closures,
    sequences,
    structures,
    skipped: defs
      .filter((d) => !infos.has(d.name))
      .map((d) => ({ name: d.name, reason: skipped.get(d.name) ?? "outside the slice" })),
    inputs: inputSigs.map(([name, sig]) => {
      const input = sig.input as NonNullable<HeaderSig["input"]>;
      return {
        name,
        cell: Number(inputCells.get(name) as bigint),
        kind: (input.kind === "seq" ? `seq-${input.elem}` : input.kind) as
          | "int"
          | "char"
          | "seq-int"
          | "seq-char",
      };
    }),
    inputDataBase: Number(INPUT_DATA_BASE),
  };
}
