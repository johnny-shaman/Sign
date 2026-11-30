/**
 * The QEMU stage: Sign -> RISC-V 64 machine code,
 * wrapped in a bare-metal ELF for QEMU's `virt`
 * machine. The WASM stage's sibling: same slice
 * discipline, same direct encoding with no assembler
 * dependency, but the output is real machine code for
 * a machine QEMU emulates — and the machine has an
 * address space, so a definition's value can be
 * printed by writing bytes to the UART at 0x10000000,
 * and the run ends by writing the pass code 0x5555 to
 * the test finisher at 0x100000, which makes QEMU
 * exit. RAM starts at 0x80000000; the stack grows
 * down from 0x80200000.
 *
 * One piece so far:
 *
 * 1. Values. A definition built from Int literals,
 *    the arithmetic operators `+ - * / %`, and names
 *    of other compiled definitions becomes a
 *    subroutine (its value returned in a0). The entry
 *    code calls each compiled definition in written
 *    order and prints its value in decimal on the
 *    UART. Division and remainder are the truncating
 *    RV64M instructions; where the value stage
 *    answers `!_` for a zero divisor, the machine's
 *    own reading holds (quotient -1, remainder the
 *    dividend — RISC-V defines it, nothing traps).
 *    Overflow wraps, as ruled for the compiled stage
 *    (2026-12-01).
 *
 * Everything outside the slice is listed in
 * `skipped` with its reason, never guessed at.
 */

import { readProgram } from "./syntax.js";
import type { Tree } from "./syntax.js";

export interface RiscvSkippedDef {
  readonly name: string;
  readonly reason: string;
}

export interface RiscvCompileResult {
  readonly elf: Uint8Array;
  readonly compiled: readonly string[];
  readonly skipped: readonly RiscvSkippedDef[];
}

const I64_MIN = -(2n ** 63n);
const I64_MAX = 2n ** 63n - 1n;
const RAM_BASE = 0x80000000n;
const STACK_TOP = 0x80200000n;
const UART = 0x10000000n;
const FINISHER = 0x100000n;

/* Register numbers. */
const ZERO = 0;
const RA = 1;
const SP = 2;
const T0 = 5;
const T1 = 6;
const T2 = 7;
const T3 = 28;
const T4 = 29;
const T5 = 30;
const A0 = 10;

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
const addi = (rd: number, a: number, imm: number): number => iType(imm, a, 0, rd, 0x13);
const slli = (rd: number, a: number, sh: number): number => iType(sh, a, 1, rd, 0x13);
const ld = (rd: number, a: number, imm: number): number => iType(imm, a, 3, rd, 0x03);
const jalr = (rd: number, a: number, imm: number): number => iType(imm, a, 0, rd, 0x67);
const sd = (v: number, a: number, imm: number): number => sType(imm, v, a, 3, 0x23);
const sw = (v: number, a: number, imm: number): number => sType(imm, v, a, 2, 0x23);
const sb = (v: number, a: number, imm: number): number => sType(imm, v, a, 0, 0x23);
const ret = (): number => jalr(ZERO, RA, 0);

type FixupKind = "jal" | "branch";
interface Fixup {
  readonly index: number;
  readonly kind: FixupKind;
  readonly label: string;
  readonly f3: number; // branch only
  readonly rd: number; // jal only
}

/** A tiny assembler: words plus labels and fixups. */
class Asm {
  readonly words: number[] = [];
  readonly labels = new Map<string, number>();
  private readonly fixups: Fixup[] = [];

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
    // B-type layout is assembled in finish(); the
    // placeholder carries rs1/rs2/funct3 already.
    this.fixups.push({ index: this.words.length, kind: "branch", label, f3, rd: 0 });
    this.words.push(rType(0, b, a, f3, 0, 0x63));
  }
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

/** The print routine: a0's signed decimal + newline
 *  to the UART. A leaf: clobbers t0-t5 only. */
function emitPrint(a: Asm): void {
  a.here("print");
  a.emit(addi(T3, ZERO, 0)); // t3: sign flag
  a.emit(addi(SP, SP, -32));
  a.emit(addi(T2, SP, 32)); // t2: digit cursor, walks down
  a.emit(addi(T0, A0, 0)); // t0: magnitude bits
  a.branch(4, A0, ZERO, "print_mag"); // blt a0, zero -> negative
  a.jal(ZERO, "print_loop");
  a.here("print_mag");
  a.emit(addi(T3, ZERO, 1));
  a.emit(sub(T0, ZERO, A0)); // unsigned magnitude; INT64_MIN stays 2^63
  a.here("print_loop");
  a.emit(addi(T1, ZERO, 10));
  a.emit(remu(T4, T0, T1));
  a.emit(divu(T0, T0, T1));
  a.emit(addi(T4, T4, 48)); // '0'
  a.emit(addi(T2, T2, -1));
  a.emit(sb(T4, T2, 0));
  a.branch(1, T0, ZERO, "print_loop"); // bne t0, zero
  a.branch(0, T3, ZERO, "print_out"); // beq t3, zero: no sign
  a.li(T5, UART);
  a.emit(addi(T4, ZERO, 45)); // '-'
  a.emit(sb(T4, T5, 0));
  a.here("print_out");
  a.li(T5, UART);
  a.here("print_chars");
  a.emit(iType(0, T2, 0, T4, 0x03)); // lb t4, 0(t2)
  a.emit(sb(T4, T5, 0));
  a.emit(addi(T2, T2, 1));
  a.emit(addi(T1, SP, 32));
  a.branch(1, T2, T1, "print_chars"); // bne t2, buffer end
  a.emit(addi(T4, ZERO, 10)); // newline
  a.emit(sb(T4, T5, 0));
  a.emit(addi(SP, SP, 32));
  a.emit(ret());
}

const RV_BINOP: ReadonlyMap<string, (rd: number, a: number, b: number) => number> = new Map([
  ["+", add],
  ["-", sub],
  ["*", mul],
  ["/", div],
  ["%", rem],
]);

type Check = { readonly ok: true } | { readonly ok: false; readonly reason: string };

function checkSeed(tree: Tree, compiled: ReadonlySet<string>): Check {
  switch (tree.type) {
    case "literal": {
      if (!/^-?[0-9]+$/.test(tree.text)) return { ok: false, reason: "not an Int literal (a later piece)" };
      const v = BigInt(tree.text);
      if (v < I64_MIN || v > I64_MAX) return { ok: false, reason: "an Int outside the 64-bit word" };
      return { ok: true };
    }
    case "name":
      return compiled.has(tree.text)
        ? { ok: true }
        : { ok: false, reason: `\`${tree.text}\` does not compile in this slice` };
    case "infix": {
      if (!RV_BINOP.has(tree.op)) return { ok: false, reason: `the operator \`${tree.op}\` (a later piece)` };
      const l = checkSeed(tree.left, compiled);
      if (!l.ok) return l;
      return checkSeed(tree.right, compiled);
    }
    case "bracket":
      return checkSeed(tree.inner, compiled);
    case "lambda":
      return { ok: false, reason: "a function (a later piece)" };
    default:
      return { ok: false, reason: `a ${tree.type} (a later piece)` };
  }
}

function emitExpr(a: Asm, tree: Tree): void {
  switch (tree.type) {
    case "literal":
      a.li(A0, BigInt(tree.text));
      return;
    case "name":
      a.jal(RA, `def:${tree.text}`);
      return;
    case "bracket":
      emitExpr(a, tree.inner);
      return;
    case "infix": {
      const op = RV_BINOP.get(tree.op) as (rd: number, x: number, y: number) => number;
      emitExpr(a, tree.left);
      a.emit(addi(SP, SP, -8));
      a.emit(sd(A0, SP, 0));
      emitExpr(a, tree.right);
      a.emit(addi(T0, A0, 0));
      a.emit(ld(A0, SP, 0));
      a.emit(addi(SP, SP, 8));
      a.emit(op(A0, A0, T0));
      return;
    }
    default:
      throw new Error(`emitExpr: ${tree.type} outside the slice`);
  }
}

function buildElf(code: readonly number[]): Uint8Array {
  const headerSize = 64 + 56;
  const total = headerSize + code.length * 4;
  const out = new Uint8Array(total);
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
  dv.setUint16(56, 1, true); // phnum
  const ph = 64;
  dv.setUint32(ph, 1, true); // PT_LOAD
  dv.setUint32(ph + 4, 5, true); // R + X
  dv.setBigUint64(ph + 8, BigInt(headerSize), true); // offset: the code only
  dv.setBigUint64(ph + 16, RAM_BASE, true); // vaddr
  dv.setBigUint64(ph + 24, RAM_BASE, true); // paddr
  dv.setBigUint64(ph + 32, BigInt(code.length * 4), true); // filesz
  dv.setBigUint64(ph + 40, BigInt(code.length * 4), true); // memsz
  dv.setBigUint64(ph + 48, 0x1000n, true); // align
  code.forEach((w, i) => dv.setUint32(headerSize + i * 4, w, true));
  return out;
}

export function compileProgramRiscv(source: string): RiscvCompileResult {
  const { rows } = readProgram(source);
  // First definition of a name wins, as in the value
  // stage and the WASM compiler.
  type DefineRow = Extract<(typeof rows)[number], { type: "define" }>;
  const defs: DefineRow[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (r.type !== "define" || seen.has(r.name)) continue;
    seen.add(r.name);
    defs.push(r);
  }
  // Fixed point over names: a definition joins the
  // slice when everything it mentions has joined.
  const inSlice = new Set<string>();
  const reasons = new Map<string, string>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const d of defs) {
      if (inSlice.has(d.name)) continue;
      if (d.kind === "L") {
        reasons.set(d.name, "a function (a later piece)");
        continue;
      }
      const c = checkSeed(d.tree, inSlice);
      if (c.ok) {
        inSlice.add(d.name);
        reasons.delete(d.name);
        grew = true;
      } else {
        reasons.set(d.name, c.reason);
      }
    }
  }

  const a = new Asm();
  // Entry: set the stack, run each definition and
  // print its value, then exit through the finisher.
  a.li(SP, STACK_TOP);
  for (const d of defs) {
    if (!inSlice.has(d.name)) continue;
    a.jal(RA, `def:${d.name}`);
    a.jal(RA, "print");
  }
  a.li(T0, FINISHER);
  a.li(T1, 0x5555n);
  a.emit(sw(T1, T0, 0));
  a.here("halt");
  a.jal(ZERO, "halt");
  emitPrint(a);
  for (const d of defs) {
    if (!inSlice.has(d.name)) continue;
    a.here(`def:${d.name}`);
    a.emit(addi(SP, SP, -8));
    a.emit(sd(RA, SP, 0));
    emitExpr(a, d.tree);
    a.emit(ld(RA, SP, 0));
    a.emit(addi(SP, SP, 8));
    a.emit(ret());
  }
  const elf = buildElf(a.finish());
  return {
    elf,
    compiled: defs.filter((d) => inSlice.has(d.name)).map((d) => d.name),
    skipped: defs
      .filter((d) => !inSlice.has(d.name))
      .map((d) => ({ name: d.name, reason: reasons.get(d.name) ?? "outside the slice" })),
  };
}
