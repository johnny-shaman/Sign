// ELF64 AArch64 direct emission (2026-12-26).
//
// The AArch64 word emitter (emitAarch64, 58/58 words)
// produced asm text assembled by clang/lld in tests; the
// driver route stayed a named refusal until ELF assembly
// landed. This module assembles that text (the deliberately
// small subset the SNIR runtime and word streams use) into
// ELF bytes directly -- no assembler, no linker, same shape
// as elf-x64.ts. Anything outside the subset is a named
// refusal (throw), never a silently wrong encoding.
// Encodings were measured against clang's output for every
// form below before landing.
//
// Layout: one PT_LOAD (RWE) at 0x400000 covering the whole
// file; .bss labels (arena, vstack, stdin) sit past filesz
// inside memsz, so the kernel zeroes them. Every
// instruction is one 4-byte word; `ldr xN, =imm` literals
// ride a pool at the end of .data.

const BASE = 0x400000;
const HEADER = 0x1000; // code starts one page in

function reg(text: string): number {
  if (text === "sp" || text === "xzr" || text === "wzr") return 31;
  const m = /^[xw]([0-9]+)$/u.exec(text);
  if (!m || Number(m[1]) > 30) {
    throw new Error(`elf-aarch64: unknown register ${text}`);
  }
  return Number(m[1]);
}
function dreg(text: string): number {
  const m = /^d([0-9]+)$/u.exec(text);
  if (!m || Number(m[1]) > 31) {
    throw new Error(`elf-aarch64: unknown FP register ${text}`);
  }
  return Number(m[1]);
}
function imm(text: string): number {
  const m = /^#(-?[0-9]+)$/u.exec(text.trim());
  if (!m) throw new Error(`elf-aarch64: bad immediate ${text}`);
  return Number(m[1]);
}

const COND: Record<string, number> = {
  eq: 0, ne: 1, hs: 2, lo: 3, mi: 4, pl: 5, vs: 6, vc: 7,
  hi: 8, ls: 9, ge: 10, lt: 11, gt: 12, le: 13, al: 14,
};

/** Bitmask immediate (logical imm): search the element
 *  size/rotation the encoding names; refuse by name when
 *  the value is not a bitmask immediate. */
function logicalImm(value: bigint): number {
  const v = BigInt.asUintN(64, value);
  if (v === 0n || v === BigInt.asUintN(64, -1n)) {
    throw new Error(`elf-aarch64: ${value} is not a bitmask immediate`);
  }
  for (const size of [64, 32, 16, 8, 4, 2]) {
    const mask = (1n << BigInt(size)) - 1n;
    let elem = v & mask;
    // The 64-bit value must be the element replicated.
    let replicated = 0n;
    for (let s = 0; s < 64; s += size) replicated |= elem << BigInt(s);
    if (replicated !== v) continue;
    // Element: a run of ones, possibly rotated.
    for (let rot = 0; rot < size; rot++) {
      const r = ((elem >> BigInt(rot)) |
        (elem << BigInt(size - rot))) & mask;
      // r must be 2^k - 1 for some 1 <= k < size.
      if (r !== 0n && (r & (r + 1n)) === 0n) {
        const ones = r.toString(2).length;
        if (ones >= size) continue;
        const n = size === 64 ? 1 : 0;
        const imms = ((~(size - 1)) & 0x3f) | (ones - 1);
        // immr is the right rotation that carries the run
        // of ones to the element's set bits: the inverse
        // of the left rotation found above.
        const immr = (size - rot) % size;
        return (n << 22) | (immr << 16) | ((imms & 0x3f) << 10);
      }
    }
  }
  throw new Error(`elf-aarch64: ${value} is not a bitmask immediate`);
}

interface Ctx {
  labels: Map<string, number>;
  pc: number;
  resolve: boolean;
  literals: Map<number, number>; // value -> pool vaddr
}

function splitOps(rest: string): string[] {
  if (!rest.trim()) return [];
  const parts: string[] = [];
  let depth = 0; let cur = "";
  for (const ch of rest) {
    if (ch === "[") depth++;
    if (ch === "]") depth--;
    if (ch === "," && depth === 0) { parts.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  parts.push(cur.trim());
  return parts;
}

/** [rn], [rn, #imm], [rn, rm], [rn], #imm, [rn, #imm]! */
interface Mem { rn: number; off: number; rm?: number; mode: "off" | "pre" | "post" }
function mem(text: string, post?: string): Mem {
  const m = /^\[([^\]]+)\](!)?$/u.exec(text.trim());
  if (!m) throw new Error(`elf-aarch64: bad memory operand ${text}`);
  const inner = (m[1] as string).split(",").map((s) => s.trim());
  const rn = reg(inner[0] as string);
  if (post !== undefined) return { rn, off: imm(post), mode: "post" };
  if (m[2]) return { rn, off: imm(inner[1] as string), mode: "pre" };
  if (inner.length === 1) return { rn, off: 0, mode: "off" };
  const second = inner[1] as string;
  if (second.startsWith("#")) return { rn, off: imm(second), mode: "off" };
  return { rn, off: 0, rm: reg(second), mode: "off" };
}

function branchImm(ctx: Ctx, label: string, bits: number, scale: number): number {
  if (!ctx.resolve) return 0;
  const target = ctx.labels.get(label);
  if (target === undefined) {
    throw new Error(`elf-aarch64: branch to unknown label ${label}`);
  }
  const off = (target - ctx.pc) / scale;
  const lo = -(1 << (bits - 1)); const hi = (1 << (bits - 1)) - 1;
  if (!Number.isInteger(off) || off < lo || off > hi) {
    throw new Error(`elf-aarch64: branch to ${label} out of range`);
  }
  return off & ((1 << bits) - 1);
}

function encode(mn: string, ops: string[], ctx: Ctx): number {
  const [a, b, c, d] = ops as [string, string, string, string];
  // Branches and control.
  if (mn === "ret") return 0xd65f03c0 | ((a ? reg(a) : 30) << 5);
  if (mn === "svc") return 0xd4000001 | (imm(a) << 5);
  if (mn === "b" || mn === "bl") {
    return (mn === "b" ? 0x14000000 : 0x94000000) |
      branchImm(ctx, a, 26, 4);
  }
  if (mn.startsWith("b.")) {
    const cond = COND[mn.slice(2)];
    if (cond === undefined) throw new Error(`elf-aarch64: bad condition ${mn}`);
    return 0x54000000 | (branchImm(ctx, a, 19, 4) << 5) | cond;
  }
  if (mn === "cbz" || mn === "cbnz") {
    return (mn === "cbz" ? 0xb4000000 : 0xb5000000) |
      (branchImm(ctx, b, 19, 4) << 5) | reg(a);
  }
  if (mn === "blr") return 0xd63f0000 | (reg(a) << 5);
  if (mn === "adrp") {
    if (!ctx.resolve) return 0x90000000 | reg(a);
    const target = ctx.labels.get(b);
    if (target === undefined) {
      throw new Error(`elf-aarch64: adrp of unknown label ${b}`);
    }
    const page = Math.floor(target / 0x1000) - Math.floor(ctx.pc / 0x1000);
    if (page < -(1 << 20) || page >= (1 << 20)) {
      throw new Error(`elf-aarch64: adrp ${b} out of range`);
    }
    const v = page & 0x1fffff;
    return 0x90000000 | ((v & 3) << 29) | (((v >> 2) & 0x7ffff) << 5) | reg(a);
  }
  // Moves.
  if (mn === "mov") {
    const rd = reg(a);
    if (b.startsWith("#")) {
      const sf = a.startsWith("x") ? 0x80000000 : 0;
      const width = a.startsWith("x") ? 64n : 32n;
      const v = BigInt.asUintN(Number(width), BigInt(b.slice(1)));
      // One instruction only: a single movz chunk, or a
      // single movn chunk of the inverted value (mov #-1,
      // mov #INT_MIN). Wider constants ride loadImm's
      // movz/movk sequence in the emitter, never one mov.
      for (let hw = 0; hw < Number(width) / 16; hw++) {
        const chunk = Number((v >> BigInt(hw * 16)) & 0xffffn);
        if ((v & ~(0xffffn << BigInt(hw * 16))) === 0n) {
          return sf | 0x52800000 | (hw << 21) | (chunk << 5) | rd;
        }
        const inv = BigInt.asUintN(Number(width), ~v);
        const ichunk = Number((inv >> BigInt(hw * 16)) & 0xffffn);
        if ((inv & ~(0xffffn << BigInt(hw * 16))) === 0n) {
          return sf | 0x12800000 | (hw << 21) | (ichunk << 5) | rd;
        }
      }
      throw new Error(`elf-aarch64: mov immediate ${b} outside one movz/movn`);
    }
    if (a === "sp" || b === "sp") {
      // mov to/from sp is add with #0.
      return 0x91000000 | (reg(b) << 5) | rd;
    }
    return 0xaa0003e0 | (reg(b) << 16) | rd; // orr rd, xzr, rm
  }
  if (mn === "movz" || mn === "movk") {
    const shift = c ? imm(c.replace("lsl", "").trim()) : 0;
    if (shift % 16 !== 0 || shift < 0 || shift > 48) {
      throw new Error(`elf-aarch64: bad ${mn} shift ${shift}`);
    }
    return (mn === "movz" ? 0xd2800000 : 0xf2800000) |
      ((shift / 16) << 21) | ((imm(b) & 0xffff) << 5) | reg(a);
  }
  if (mn === "neg") return 0xcb0003e0 | (reg(b) << 16) | reg(a);
  if (mn === "cset") {
    const cond = COND[b];
    if (cond === undefined) throw new Error(`elf-aarch64: bad cset condition ${b}`);
    return 0x9a9f07e0 | ((cond ^ 1) << 12) | reg(a);
  }
  // Shifts by immediate (bitfield aliases).
  if (mn === "lsl" || mn === "lsr" || mn === "asr") {
    const shift = imm(c);
    if (shift < 0 || shift > 63) {
      throw new Error(`elf-aarch64: bad shift ${shift}`);
    }
    const base = mn === "asr" ? 0x93400000 : 0xd3400000;
    const immr = mn === "lsl" ? (64 - shift) % 64 : shift;
    const imms = mn === "lsl" ? 63 - shift : 63;
    return base | (immr << 16) | (imms << 10) | (reg(b) << 5) | reg(a);
  }
  // Arithmetic/logical, immediate and register.
  const ALU_IMM: Record<string, number> = {
    add: 0x91000000, adds: 0xb1000000, sub: 0xd1000000,
    subs: 0xf1000000, cmp: 0xf1000000, cmn: 0xb1000000,
  };
  const ALU_REG: Record<string, number> = {
    add: 0x8b000000, adds: 0xab000000, sub: 0xcb000000,
    subs: 0xeb000000, cmp: 0xeb000000, cmn: 0xab000000,
    and: 0x8a000000, orr: 0xaa000000, eor: 0xca000000,
    bic: 0x8a200000,
  };
  const LOG_IMM: Record<string, number> = {
    and: 0x92000000, orr: 0xb2000000, eor: 0xd2000000,
  };
  if (mn === "cmp" || mn === "cmn") {
    if (b.startsWith("#")) {
      return encode(mn === "cmp" ? "subs" : "adds", ["xzr", a, b], ctx);
    }
    return (ALU_REG[mn] as number) | (reg(b) << 16) | (reg(a) << 5) | 31;
  }
  if (ALU_IMM[mn] !== undefined && c?.startsWith("#")) {
    let v = imm(c);
    // The assembler flips a negative add/sub immediate to
    // the opposite operation (cmp #-1 is adds xzr, rn, #1).
    let op = mn;
    if (v < 0) {
      const flip: Record<string, string> = {
        add: "sub", sub: "add", adds: "subs", subs: "adds",
      };
      op = flip[mn] as string;
      v = -v;
    }
    let sh = 0;
    if (v < 0 || v > 0xfff) {
      if (v >= 0 && v % 0x1000 === 0 && v / 0x1000 <= 0xfff) {
        v /= 0x1000; sh = 1;
      } else {
        throw new Error(`elf-aarch64: ${mn} immediate ${imm(c)} outside imm12`);
      }
    }
    return (ALU_IMM[op] as number) | (sh << 22) | (v << 10) |
      (reg(b) << 5) | reg(a);
  }
  if (mn === "add" && c?.startsWith(":lo12:")) {
    const label = c.slice(6);
    let low = 0;
    if (ctx.resolve) {
      const target = ctx.labels.get(label);
      if (target === undefined) {
        throw new Error(`elf-aarch64: :lo12: of unknown label ${label}`);
      }
      low = target & 0xfff;
    }
    return 0x91000000 | (low << 10) | (reg(b) << 5) | reg(a);
  }
  if (LOG_IMM[mn] !== undefined && c?.startsWith("#")) {
    return (LOG_IMM[mn] as number) | logicalImm(BigInt(imm(c))) |
      (reg(b) << 5) | reg(a);
  }
  if (ALU_REG[mn] !== undefined && c !== undefined) {
    return (ALU_REG[mn] as number) | (reg(c) << 16) |
      (reg(b) << 5) | reg(a);
  }
  // Multiply/divide.
  const MULDIV: Record<string, number> = {
    mul: 0x9b007c00, smulh: 0x9b407c00,
    sdiv: 0x9ac00c00, udiv: 0x9ac00800,
  };
  if (MULDIV[mn] !== undefined) {
    return (MULDIV[mn] as number) | (reg(c) << 16) |
      (reg(b) << 5) | reg(a);
  }
  if (mn === "msub") {
    return 0x9b008000 | (reg(c) << 16) | (reg(d) << 10) |
      (reg(b) << 5) | reg(a);
  }
  // Loads/stores.
  if (mn === "ldr" && b?.startsWith("=")) {
    const value = Number(b.slice(1));
    if (!ctx.resolve) return 0x58000000 | reg(a);
    const pool = ctx.literals.get(value);
    if (pool === undefined) {
      throw new Error(`elf-aarch64: literal ${value} has no pool slot`);
    }
    const off = (pool - ctx.pc) / 4;
    if (!Number.isInteger(off) || off < -(1 << 18) || off >= (1 << 18)) {
      throw new Error(`elf-aarch64: literal ${value} out of range`);
    }
    return 0x58000000 | ((off & 0x7ffff) << 5) | reg(a);
  }
  if (mn === "ldp" || mn === "stp") {
    const m = mem(c, d);
    if (m.off % 8 !== 0 || m.off / 8 < -64 || m.off / 8 > 63) {
      throw new Error(`elf-aarch64: ${mn} offset ${m.off} outside imm7`);
    }
    const base = mn === "ldp"
      ? { off: 0xa9400000, pre: 0xa9c00000, post: 0xa8c00000 }
      : { off: 0xa9000000, pre: 0xa9800000, post: 0xa8800000 };
    return base[m.mode] | (((m.off / 8) & 0x7f) << 15) |
      (reg(b) << 10) | (m.rn << 5) | reg(a);
  }
  if (mn === "ldr" || mn === "str" || mn === "ldrb" || mn === "strb") {
    const byte = mn.endsWith("b");
    const m = mem(b, c);
    if (m.mode !== "off") {
      throw new Error(`elf-aarch64: ${mn} pre/post-index unsupported`);
    }
    if (m.rm !== undefined) {
      const base = byte
        ? (mn === "ldrb" ? 0x38606800 : 0x38206800)
        : (mn === "ldr" ? 0xf8606800 : 0xf8206800);
      return base | (m.rm << 16) | (m.rn << 5) | reg(a);
    }
    const scale = byte ? 1 : 8;
    if (m.off < 0 || m.off % scale !== 0 || m.off / scale > 0xfff) {
      throw new Error(`elf-aarch64: ${mn} offset ${m.off} outside imm12`);
    }
    const base = byte
      ? (mn === "ldrb" ? 0x39400000 : 0x39000000)
      : (mn === "ldr" ? 0xf9400000 : 0xf9000000);
    return base | ((m.off / scale) << 10) | (m.rn << 5) | reg(a);
  }
  // FP scalar double.
  const FP3: Record<string, number> = {
    fadd: 0x1e602800, fsub: 0x1e603800,
    fmul: 0x1e600800, fdiv: 0x1e601800,
  };
  if (FP3[mn] !== undefined) {
    return (FP3[mn] as number) | (dreg(c) << 16) |
      (dreg(b) << 5) | dreg(a);
  }
  if (mn === "fabs") return 0x1e60c000 | (dreg(b) << 5) | dreg(a);
  if (mn === "fcmp") {
    if (b === "#0.0") return 0x1e602008 | (dreg(a) << 5);
    return 0x1e602000 | (dreg(b) << 16) | (dreg(a) << 5);
  }
  if (mn === "fmov") {
    if (a.startsWith("d")) return 0x9e670000 | (reg(b) << 5) | dreg(a);
    return 0x9e660000 | (dreg(b) << 5) | reg(a);
  }
  if (mn === "scvtf") return 0x9e620000 | (reg(b) << 5) | dreg(a);
  if (mn === "fcvtzs") return 0x9e780000 | (dreg(b) << 5) | reg(a);
  throw new Error(`elf-aarch64: unsupported instruction ${mn} (named refusal)`);
}

interface Item {
  label?: string | undefined;
  mn?: string | undefined;
  ops?: string[] | undefined;
  quad?: string | undefined;
  skip?: number | undefined;
  align?: number | undefined;
  section: "text" | "data" | "bss";
}

export function assembleElfAarch64(asm: string): Uint8Array {
  const items: Item[] = [];
  let section: Item["section"] = "text";
  const literalValues = new Set<number>();
  for (const raw of asm.split("\n")) {
    const line = raw.replace(/\/\/.*$/u, "").trim();
    if (!line) continue;
    if (line === ".text") { section = "text"; continue; }
    if (line === ".data") { section = "data"; continue; }
    if (line === ".bss") { section = "bss"; continue; }
    if (line.startsWith(".globl")) continue;
    const label = /^([A-Za-z_.$][\w.$]*):$/u.exec(line);
    if (label) { items.push({ label: label[1], section }); continue; }
    if (line.startsWith(".align")) {
      // GNU AArch64 .align n means 2^n bytes.
      items.push({ align: 1 << Number(line.split(/\s+/u)[1]), section });
      continue;
    }
    if (line.startsWith(".skip")) {
      items.push({ skip: Number(line.split(/\s+/u)[1]), section });
      continue;
    }
    if (line.startsWith(".quad")) {
      items.push({ quad: line.split(/\s+/u)[1], section });
      continue;
    }
    const sp = line.search(/\s/u);
    const mn = sp < 0 ? line : line.slice(0, sp);
    const ops = splitOps(sp < 0 ? "" : line.slice(sp + 1));
    if (mn === "ldr" && ops[1]?.startsWith("=")) {
      literalValues.add(Number(ops[1].slice(1)));
    }
    items.push({ mn, ops, section });
  }

  // Pass 1: label addresses. Text at BASE+HEADER, data
  // right after text (8-aligned) with the literal pool at
  // its end, bss after file end.
  const labels = new Map<string, number>();
  const literals = new Map<number, number>();
  const ctx: Ctx = { labels, pc: 0, resolve: false, literals };
  let pc = BASE + HEADER;
  for (const item of items) {
    if (item.section !== "text") continue;
    if (item.label) labels.set(item.label, pc);
    if (item.mn) {
      ctx.pc = pc;
      encode(item.mn, item.ops ?? [], ctx); // subset check
      pc += 4;
    }
  }
  const textEnd = pc;
  let dataPc = Math.ceil(textEnd / 8) * 8;
  for (const item of items) {
    if (item.section !== "data") continue;
    if (item.align) dataPc = Math.ceil(dataPc / item.align) * item.align;
    if (item.label) labels.set(item.label, dataPc);
    if (item.quad) dataPc += 8;
    if (item.skip) dataPc += item.skip;
  }
  for (const value of literalValues) {
    literals.set(value, dataPc);
    dataPc += 8;
  }
  const fileEnd = dataPc;
  let bssPc = Math.ceil(fileEnd / 16) * 16;
  for (const item of items) {
    if (item.section !== "bss") continue;
    if (item.align) bssPc = Math.ceil(bssPc / item.align) * item.align;
    if (item.label) labels.set(item.label, bssPc);
    if (item.skip) bssPc += item.skip;
  }
  const memEnd = bssPc;
  const entry = labels.get("_start");
  if (entry === undefined) throw new Error("elf-aarch64: no _start label");

  // Pass 2: bytes.
  const fileSize = fileEnd - BASE;
  const out = new Uint8Array(fileSize);
  const dv = new DataView(out.buffer);
  pc = BASE + HEADER;
  ctx.resolve = true;
  for (const item of items) {
    if (item.section !== "text" || !item.mn) continue;
    ctx.pc = pc;
    dv.setUint32(pc - BASE, encode(item.mn, item.ops ?? [], ctx) >>> 0, true);
    pc += 4;
  }
  dataPc = Math.ceil(textEnd / 8) * 8;
  for (const item of items) {
    if (item.section !== "data") continue;
    if (item.align) dataPc = Math.ceil(dataPc / item.align) * item.align;
    if (item.quad) {
      if (/^-?[0-9]+$/u.test(item.quad)) {
        dv.setBigInt64(dataPc - BASE, BigInt(item.quad), true);
      } else {
        const target = labels.get(item.quad);
        if (target === undefined) {
          throw new Error(`elf-aarch64: .quad of unknown label ${item.quad}`);
        }
        dv.setBigUint64(dataPc - BASE, BigInt(target), true);
      }
      dataPc += 8;
    }
    if (item.skip) dataPc += item.skip;
  }
  for (const [value, at] of literals) {
    dv.setBigInt64(at - BASE, BigInt(value), true);
  }

  // ELF header + one program header in the first page.
  out.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0], 0);
  dv.setUint16(16, 2, true); // ET_EXEC
  dv.setUint16(18, 0xb7, true); // AArch64
  dv.setUint32(20, 1, true);
  dv.setBigUint64(24, BigInt(entry), true);
  dv.setBigUint64(32, 64n, true); // phoff
  dv.setUint16(52, 64, true); // ehsize
  dv.setUint16(54, 56, true); // phentsize
  dv.setUint16(56, 1, true); // phnum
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
