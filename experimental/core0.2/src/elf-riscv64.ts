// ELF64 RISC-V direct emission (2026-12-28,
// snir-riscv64-first-bundle).
//
// The RISC-V word emitter (emitRiscv64, the inline /
// typed / control first bundle of the 58 SNIR words;
// the Cell bundles stay named-open there) produces asm
// text; this module assembles that text (the
// deliberately small RV64IM subset the emitter uses)
// into ELF bytes directly -- no assembler, no linker,
// same shape as elf-aarch64.ts. Anything outside the
// subset is a named refusal (throw), never a silently
// wrong encoding. Encodings are measured against
// clang's riscv64 output in the probe record.
//
// ISA seat, stated once: RV64I + M (mul/div/rem), no
// C (every instruction is one fixed 4-byte word --
// the fixed length the width seat reads), no F/D
// (float-seat: the FP sites refuse by name in the
// emitter, float-seat-riscv-no-fd; the integer-
// shaped Float sites -- NEG sign flip, JZ, XORVAL,
// known-!_ survival -- lower in integer registers).
// Linux user ABI, as the x64/AArch64 direct
// routes: exit is ecall 93 with the code in a0. The
// bare-metal tree route (src/riscv.ts, UART / test
// finisher under QEMU virt) is a different seat and
// stays where it is; real hardware is a named open.
//
// Layout: one PT_LOAD (RWE) at 0x10000 covering the
// whole file; .bss labels (vstack) sit past filesz
// inside memsz, so the kernel zeroes them.

const BASE = 0x10000;
const HEADER = 0x1000; // code starts one page in

const REGS: Record<string, number> = {
  zero: 0, ra: 1, sp: 2, gp: 3, tp: 4,
  t0: 5, t1: 6, t2: 7, s0: 8, fp: 8, s1: 9,
  a0: 10, a1: 11, a2: 12, a3: 13, a4: 14, a5: 15,
  a6: 16, a7: 17, s2: 18, s3: 19, s4: 20, s5: 21,
  s6: 22, s7: 23, s8: 24, s9: 25, s10: 26, s11: 27,
  t3: 28, t4: 29, t5: 30, t6: 31,
};
function reg(text: string): number {
  const named = REGS[text];
  if (named !== undefined) return named;
  const m = /^x([0-9]+)$/u.exec(text);
  if (!m || Number(m[1]) > 31) {
    throw new Error(`elf-riscv64: unknown register ${text}`);
  }
  return Number(m[1]);
}
function imm12(text: string): number {
  if (!/^-?[0-9]+$/u.test(text.trim())) {
    throw new Error(`elf-riscv64: bad immediate ${text}`);
  }
  const v = Number(text);
  if (v < -2048 || v > 2047) {
    throw new Error(
      `elf-riscv64: immediate ${v} outside imm12 (named refusal)`);
  }
  return v & 0xfff;
}

interface Ctx {
  labels: Map<string, number>;
  pc: number;
  resolve: boolean;
}

function splitOps(rest: string): string[] {
  if (!rest.trim()) return [];
  const parts: string[] = [];
  let depth = 0; let cur = "";
  for (const ch of rest) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { parts.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  parts.push(cur.trim());
  return parts;
}

/** off(rs1) memory operand. */
function mem(text: string): { rs1: number; off: number } {
  const m = /^(-?[0-9]+)\(([^)]+)\)$/u.exec(text.trim());
  if (!m) throw new Error(`elf-riscv64: bad memory operand ${text}`);
  return { rs1: reg(m[2] as string), off: imm12(m[1] as string) };
}

const R_TYPE: Record<string, [number, number]> = {
  // mn: [funct7, funct3]
  add: [0x00, 0], sub: [0x20, 0], mul: [0x01, 0],
  div: [0x01, 4], rem: [0x01, 6],
  slt: [0x00, 2], sltu: [0x00, 3], xor: [0x00, 4],
};
const I_TYPE: Record<string, number> = {
  addi: 0, sltiu: 3, xori: 4,
};
const BRANCH: Record<string, number> = {
  beq: 0, bne: 1, blt: 4, bge: 5, bltu: 6, bgeu: 7,
};

/** hi/lo split for an auipc pair reaching `label` from
 *  the auipc at ctx.pc: off = hi<<12 + lo, lo in
 *  [-2048, 2047]. */
function hiLo(ctx: Ctx, label: string): [number, number] {
  if (!ctx.resolve) return [0, 0];
  const target = ctx.labels.get(label);
  if (target === undefined) {
    throw new Error(`elf-riscv64: unknown label ${label}`);
  }
  const off = target - ctx.pc;
  const hi = Math.floor((off + 0x800) / 0x1000);
  const lo = off - hi * 0x1000;
  if (hi < -(1 << 19) || hi >= (1 << 19)) {
    throw new Error(`elf-riscv64: ${label} out of auipc range`);
  }
  return [hi & 0xfffff, lo & 0xfff];
}

/** li expansion, fixed length per value (the label
 *  pass reads the same length): imm12 in one addi, a
 *  signed-32 value in lui (+addiw), anything wider in
 *  11-bit chunks (slli/addi) over the unsigned bits --
 *  exact modulo 2^64, the wrapping seat. */
function liWords(rd: number, value: bigint): number[] {
  const v = BigInt.asIntN(64, value);
  if (v >= -2048n && v <= 2047n) {
    return [((Number(v) & 0xfff) << 20) | (rd << 7) | 0x13];
  }
  if (v >= -(1n << 31n) && v < (1n << 31n)) {
    const n = Number(v);
    const hi = Math.floor((n + 0x800) / 0x1000);
    const lo = n - hi * 0x1000;
    const words = [((hi & 0xfffff) << 12) | (rd << 7) | 0x37];
    if (lo !== 0) {
      words.push(((lo & 0xfff) << 20) | (rd << 15) |
        (rd << 7) | 0x1b); // addiw
    }
    return words;
  }
  const u = BigInt.asUintN(64, value);
  const chunks: number[] = [];
  for (let s = 0; s < 64; s += 11) {
    chunks.push(Number((u >> BigInt(s)) & 0x7ffn));
  }
  while (chunks.length > 1 && chunks[chunks.length - 1] === 0) {
    chunks.pop();
  }
  const top = chunks[chunks.length - 1] as number;
  const words = [(top << 20) | (rd << 7) | 0x13];
  for (let i = chunks.length - 2; i >= 0; i--) {
    words.push((11 << 20) | (rd << 15) | (1 << 12) |
      (rd << 7) | 0x13); // slli rd, rd, 11
    const c = chunks[i] as number;
    if (c !== 0) {
      words.push((c << 20) | (rd << 15) | (rd << 7) | 0x13);
    }
  }
  return words;
}

function encode(mn: string, ops: string[], ctx: Ctx): number[] {
  const [a, b, c] = ops as [string, string, string];
  if (mn === "ecall") return [0x00000073];
  if (mn === "nop") return [0x00000013];
  if (mn === "ret") return [(1 << 15) | 0x67]; // jalr zero, 0(ra)
  if (mn === "mv") {
    return [(reg(b) << 15) | (reg(a) << 7) | 0x13];
  }
  if (mn === "neg") { // sub rd, zero, rs
    return [(0x20 << 25) | (reg(b) << 20) | (reg(a) << 7) | 0x33];
  }
  if (mn === "seqz") { // sltiu rd, rs, 1
    return [(1 << 20) | (reg(b) << 15) | (3 << 12) |
      (reg(a) << 7) | 0x13];
  }
  if (mn === "snez") { // sltu rd, zero, rs
    return [(reg(b) << 20) | (3 << 12) | (reg(a) << 7) | 0x33];
  }
  if (mn === "li") {
    if (!/^-?[0-9]+$/u.test(b)) {
      throw new Error(`elf-riscv64: bad li immediate ${b}`);
    }
    return liWords(reg(a), BigInt(b));
  }
  if (mn === "la" || mn === "call" || mn === "j") {
    // auipc pair, fixed two words. call rides ra itself;
    // j rides t6, the emitter's reserved jump scratch
    // (no live value crosses a j in t6).
    const rd = mn === "la" ? reg(a) : mn === "call" ? 1 : 31;
    const label = mn === "la" ? b : a;
    const [hi, lo] = hiLo(ctx, label);
    const link = mn === "call" ? 1 : 0;
    return [
      (hi << 12) | (rd << 7) | 0x17, // auipc rd, hi
      (lo << 20) | (rd << 15) | (link << 7) | 0x67, // jalr
    ].map((w, i) => mn === "la" && i === 1
      ? (lo << 20) | (rd << 15) | (rd << 7) | 0x13 // addi
      : w);
  }
  if (R_TYPE[mn] !== undefined) {
    const [f7, f3] = R_TYPE[mn] as [number, number];
    return [(f7 << 25) | (reg(c) << 20) | (reg(b) << 15) |
      (f3 << 12) | (reg(a) << 7) | 0x33];
  }
  if (I_TYPE[mn] !== undefined) {
    return [(imm12(c) << 20) | (reg(b) << 15) |
      ((I_TYPE[mn] as number) << 12) | (reg(a) << 7) | 0x13];
  }
  if (mn === "slli") {
    const sh = Number(c);
    if (!Number.isInteger(sh) || sh < 0 || sh > 63) {
      throw new Error(`elf-riscv64: bad slli shift ${c}`);
    }
    return [(sh << 20) | (reg(b) << 15) | (1 << 12) |
      (reg(a) << 7) | 0x13];
  }
  if (mn === "ld") {
    const m = mem(b);
    return [(m.off << 20) | (m.rs1 << 15) | (3 << 12) |
      (reg(a) << 7) | 0x03];
  }
  if (mn === "sd") {
    const m = mem(b);
    return [(((m.off >> 5) & 0x7f) << 25) | (reg(a) << 20) |
      (m.rs1 << 15) | (3 << 12) | ((m.off & 0x1f) << 7) | 0x23];
  }
  if (BRANCH[mn] !== undefined) {
    let off = 0;
    if (ctx.resolve) {
      const target = ctx.labels.get(c);
      if (target === undefined) {
        throw new Error(`elf-riscv64: branch to unknown label ${c}`);
      }
      off = target - ctx.pc;
      if (off % 2 !== 0 || off < -4096 || off > 4094) {
        throw new Error(
          `elf-riscv64: branch to ${c} out of range (${off})`);
      }
    }
    const v = off & 0x1fff;
    return [(((v >> 12) & 1) << 31) | (((v >> 5) & 0x3f) << 25) |
      (reg(b) << 20) | (reg(a) << 15) |
      ((BRANCH[mn] as number) << 12) |
      (((v >> 1) & 0xf) << 8) | (((v >> 11) & 1) << 7) | 0x63];
  }
  throw new Error(
    `elf-riscv64: unsupported instruction ${mn} (named refusal)`);
}

interface Item {
  label?: string | undefined;
  mn?: string | undefined;
  ops?: string[] | undefined;
  skip?: number | undefined;
  align?: number | undefined;
  section: "text" | "bss";
}

export function assembleElfRiscv64(asm: string): Uint8Array {
  const items: Item[] = [];
  let section: Item["section"] = "text";
  for (const raw of asm.split("\n")) {
    const line = raw.replace(/\/\/.*$/u, "").trim();
    if (!line) continue;
    if (line === ".text") { section = "text"; continue; }
    if (line === ".bss") { section = "bss"; continue; }
    if (line.startsWith(".globl") || line.startsWith(".option")) {
      continue;
    }
    const label = /^([A-Za-z_.$][\w.$]*):$/u.exec(line);
    if (label) { items.push({ label: label[1], section }); continue; }
    if (line.startsWith(".align")) {
      // GNU .align n means 2^n bytes here, as elf-aarch64.
      items.push({ align: 1 << Number(line.split(/\s+/u)[1]), section });
      continue;
    }
    if (line.startsWith(".skip")) {
      items.push({ skip: Number(line.split(/\s+/u)[1]), section });
      continue;
    }
    const sp = line.search(/\s/u);
    const mn = sp < 0 ? line : line.slice(0, sp);
    const ops = splitOps(sp < 0 ? "" : line.slice(sp + 1));
    items.push({ mn, ops, section });
  }

  // Pass 1: label addresses. Text at BASE+HEADER, bss
  // after file end (8-aligned). li/la/call/j lengths
  // are value-fixed, so the pass is exact.
  const labels = new Map<string, number>();
  const ctx: Ctx = { labels, pc: 0, resolve: false };
  let pc = BASE + HEADER;
  for (const item of items) {
    if (item.section !== "text") continue;
    if (item.label) labels.set(item.label, pc);
    if (item.mn) {
      ctx.pc = pc;
      pc += 4 * encode(item.mn, item.ops ?? [], ctx).length;
    }
  }
  const fileEnd = pc;
  let bssPc = Math.ceil(fileEnd / 16) * 16;
  for (const item of items) {
    if (item.section !== "bss") continue;
    if (item.align) bssPc = Math.ceil(bssPc / item.align) * item.align;
    if (item.label) labels.set(item.label, bssPc);
    if (item.skip) bssPc += item.skip;
  }
  const memEnd = bssPc;
  const entry = labels.get("_start");
  if (entry === undefined) {
    throw new Error("elf-riscv64: no _start label");
  }

  // Pass 2: bytes.
  const fileSize = fileEnd - BASE;
  const out = new Uint8Array(fileSize);
  const dv = new DataView(out.buffer);
  pc = BASE + HEADER;
  ctx.resolve = true;
  for (const item of items) {
    if (item.section !== "text" || !item.mn) continue;
    ctx.pc = pc;
    for (const word of encode(item.mn, item.ops ?? [], ctx)) {
      dv.setUint32(pc - BASE, word >>> 0, true);
      pc += 4;
    }
  }

  // ELF header + one program header in the first page.
  out.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0], 0);
  dv.setUint16(16, 2, true); // ET_EXEC
  dv.setUint16(18, 0xf3, true); // RISC-V
  dv.setUint32(20, 1, true);
  dv.setBigUint64(24, BigInt(entry), true);
  dv.setBigUint64(32, 64n, true); // phoff
  dv.setUint16(52, 64, true); // ehsize
  dv.setUint16(54, 56, true); // phentsize
  dv.setUint16(56, 1, true); // phnum
  // e_flags 0: no RVC -- fixed 4-byte words only.
  const ph = 64;
  dv.setUint32(ph, 1, true); // PT_LOAD
  dv.setUint32(ph + 4, 7, true); // RWE
  dv.setBigUint64(ph + 8, 0n, true);
  dv.setBigUint64(ph + 16, BigInt(BASE), true);
  dv.setBigUint64(ph + 24, BigInt(BASE), true);
  dv.setBigUint64(ph + 32, BigInt(fileSize), true);
  dv.setBigUint64(ph + 40, BigInt(memEnd - BASE), true);
  dv.setBigUint64(ph + 48, 0x1000n, true);
  return out;
}
