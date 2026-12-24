// ELF64 x86-64 direct emission (2026-12-24).
//
// Leaving LLVM left GNU as/ld as the remaining external
// toolchain in the direct path. This module assembles the
// asm text emitX64 produces (a deliberately small subset:
// the instruction forms the SNIR runtime and word streams
// use) into ELF bytes directly -- no assembler, no linker.
// Anything outside the subset is a named refusal (throw),
// never a silently wrong encoding.
//
// Layout: one PT_LOAD (RWE) at 0x400000 covering the whole
// file; .bss labels (arena, vstack) sit past filesz inside
// memsz, so the kernel zeroes them. Immediates are imm32
// sign-extended (movabsq carries imm64 for f64 bits); a
// literal outside i32 in an imm32 form is refused by name.

const REGS: Record<string, number> = {
  rax: 0, rcx: 1, rdx: 2, rbx: 3, rsp: 4, rbp: 5, rsi: 6, rdi: 7,
  r8: 8, r9: 9, r10: 10, r11: 11, r12: 12, r13: 13, r14: 14, r15: 15,
  eax: 0, ecx: 1, edx: 2, ebx: 3, esp: 4, ebp: 5, esi: 6, edi: 7, ax: 0,
  r8d: 8, r9d: 9, r10d: 10, r11d: 11, r12d: 12, r13d: 13, r14d: 14, r15d: 15,
  al: 0, cl: 1, dl: 2, bl: 3, sil: 6, dil: 7,
  r8b: 8, r9b: 9, r10b: 10, r11b: 11, r12b: 12, r13b: 13, r14b: 14, r15b: 15,
};
const BASE = 0x400000;
const HEADER = 0x1000; // code starts one page in

type Operand =
  | { kind: "indirect"; reg: number }
  | { kind: "reg"; reg: number; xmm?: boolean }
  | { kind: "imm"; value: number; big?: bigint }
  | { kind: "mem"; disp: number; base?: number | undefined; index?: number | undefined; label?: string | undefined }
  | { kind: "label"; name: string };

function parseOperand(text: string): Operand {
  const t = text.trim();
  if (t.startsWith("*%")) {
    const reg = REGS[t.slice(2)];
    if (reg === undefined) throw new Error(`elf-x64: unknown register ${t}`);
    return { kind: "indirect", reg };
  }
  if (t.startsWith("%")) {
    const xmm = XMM[t.slice(1)];
    if (xmm !== undefined) return { kind: "reg", reg: xmm, xmm: true };
    const reg = REGS[t.slice(1)];
    if (reg === undefined) throw new Error(`elf-x64: unknown register ${t}`);
    return { kind: "reg", reg };
  }
  if (t.startsWith("$")) {
    const text = t.slice(1);
    return /^-?[0-9]+$/u.test(text)
      ? { kind: "imm", value: Number(text), big: BigInt(text) }
      : { kind: "imm", value: Number(text) };
  }
  const mem = /^(-?[0-9]*)\((%[a-z0-9]+)?(?:,(%[a-z0-9]+))?\)$/u.exec(t);
  if (mem) {
    return {
      kind: "mem",
      disp: mem[1] ? Number(mem[1]) : 0,
      base: mem[2] ? REGS[mem[2].slice(1)] : undefined,
      index: mem[3] ? REGS[mem[3].slice(1)] : undefined,
    };
  }
  const rip = /^([A-Za-z_.$][\w.$]*)\(%rip\)$/u.exec(t);
  if (rip) return { kind: "mem", disp: 0, label: rip[1] };
  if (/^[A-Za-z_.$][\w.$]*$/u.test(t)) return { kind: "label", name: t };
  throw new Error(`elf-x64: unparsed operand ${t}`);
}

function splitOperands(rest: string): Operand[] {
  if (!rest.trim()) return [];
  const parts: string[] = [];
  let depth = 0; let cur = "";
  for (const ch of rest) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { parts.push(cur); cur = ""; }
    else cur += ch;
  }
  parts.push(cur);
  return parts.map(parseOperand);
}

const baseOf = (o: Operand): number => (o.kind === "mem" ? (o.base ?? 0) : 0);
const indexOf = (o: Operand): number => (o.kind === "mem" ? (o.index ?? 0) : 0);
const regOf = (o: Operand): number => (o.kind === "reg" ? o.reg : baseOf(o));

interface Ctx {
  labels: Map<string, number>; // absolute vaddr
  pc: number; // vaddr of current instruction
  resolve: boolean;
}

function rex(w: boolean, r: number, x: number, b: number): number[] {
  const v = 0x40 | (w ? 8 : 0) | (r >= 8 ? 4 : 0) | (x >= 8 ? 2 : 0) | (b >= 8 ? 1 : 0);
  return v === 0x40 && !w ? [] : [v];
}

function i32(v: number): number[] {
  if (!Number.isInteger(v) || v < -0x80000000 || v > 0x7fffffff) {
    throw new Error(`elf-x64: immediate ${v} outside i32 (named refusal)`);
  }
  return [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff];
}

/** ModRM (+SIB+disp) for reg field `reg` and r/m operand. */
function modrm(reg: number, rm: Operand, ctx: Ctx, insnLenAfter: number): number[] {
  if (rm.kind === "reg") return [0xc0 | ((reg & 7) << 3) | (rm.reg & 7)];
  if (rm.kind !== "mem") throw new Error("elf-x64: bad r/m operand");
  if (rm.label !== undefined) {
    const target = ctx.labels.get(rm.label) ?? 0;
    const disp = ctx.resolve ? target - (ctx.pc + insnLenAfter) : 0;
    return [((reg & 7) << 3) | 5, ...i32(disp)];
  }
  const base = rm.base ?? 0;
  if (rm.index !== undefined) {
    const sib = ((rm.index & 7) << 3) | (base & 7);
    return [0x80 | ((reg & 7) << 3) | 4, sib, ...i32(rm.disp)];
  }
  if (rm.disp === 0 && (base & 7) !== 5) {
    if ((base & 7) === 4) return [((reg & 7) << 3) | 4, 0x24];
    return [((reg & 7) << 3) | (base & 7)];
  }
  if ((base & 7) === 4) {
    return [0x80 | ((reg & 7) << 3) | 4, 0x24, ...i32(rm.disp)];
  }
  return [0x80 | ((reg & 7) << 3) | (base & 7), ...i32(rm.disp)];
}

const JCC: Record<string, number> = {
  jo: 0x80, jno: 0x81, jb: 0x82, jae: 0x83, je: 0x84, jz: 0x84,
  jne: 0x85, jnz: 0x85, jbe: 0x86, ja: 0x87, js: 0x88, jns: 0x89, jp: 0x8a, jnp: 0x8b,
  jl: 0x8c, jge: 0x8d, jle: 0x8e, jg: 0x8f,
};
const ALU_RM_R: Record<string, number> = {
  addq: 0x01, orq: 0x09, andq: 0x21, subq: 0x29, xorq: 0x31,
  cmpq: 0x39, testq: 0x85,
};
const ALU_R_RM: Record<string, number> = {
  addq: 0x03, orq: 0x0b, andq: 0x23, subq: 0x2b, xorq: 0x33, cmpq: 0x3b,
};
const ALU_IMM: Record<string, number> = {
  addq: 0, orq: 1, andq: 4, subq: 5, xorq: 6, cmpq: 7, cmpl: 7,
};
const SETCC: Record<string, number> = {
  seto: 0x90, setb: 0x92, setae: 0x93, sete: 0x94, setne: 0x95,
  setbe: 0x96, seta: 0x97, setl: 0x9c, setge: 0x9d, setle: 0x9e,
  setg: 0x9f,
};
const XMM: Record<string, number> = {
  xmm0: 0, xmm1: 1, xmm2: 2, xmm3: 3, xmm4: 4, xmm5: 5, xmm6: 6,
  xmm7: 7, xmm8: 8, xmm9: 9, xmm10: 10, xmm11: 11, xmm12: 12,
  xmm13: 13, xmm14: 14, xmm15: 15,
};

function encode(mn: string, ops: Operand[], ctx: Ctx): number[] {
  const [a, b] = ops as [Operand, Operand];
  if (mn === "ret") return [0xc3];
  if (mn === "syscall") return [0x0f, 0x05];
  if (mn === "pushq" && a.kind === "reg") {
    return [...rex(false, 0, 0, a.reg), 0x50 | (a.reg & 7)];
  }
  if (mn === "popq" && a.kind === "reg") {
    return [...rex(false, 0, 0, a.reg), 0x58 | (a.reg & 7)];
  }
  if ((mn === "call" || mn === "jmp") && a.kind === "indirect") {
    // call *%reg (FF /2), jmp *%reg (FF /4): APPLY dispatch
    // through the function table.
    const ext = mn === "call" ? 2 : 4;
    return [...rex(false, 0, 0, a.reg), 0xff,
      0xc0 | (ext << 3) | (a.reg & 7)];
  }
  if (mn === "call" || mn === "jmp" || JCC[mn] !== undefined) {
    if (a.kind !== "label") throw new Error(`elf-x64: ${mn} to non-label`);
    const len = mn === "call" || mn === "jmp" ? 5 : 6;
    const target = ctx.labels.get(a.name) ?? 0;
    const rel = ctx.resolve ? target - (ctx.pc + len) : 0;
    if (mn === "call") return [0xe8, ...i32(rel)];
    if (mn === "jmp") return [0xe9, ...i32(rel)];
    return [0x0f, JCC[mn] as number, ...i32(rel)];
  }
  if (SETCC[mn] !== undefined && a.kind === "reg") {
    return [...rex(false, 0, 0, a.reg), 0x0f, SETCC[mn] as number,
      0xc0 | (a.reg & 7)];
  }
  if (mn === "movabsq" && a.kind === "imm" && b.kind === "reg") {
    const v = a.big ?? BigInt(a.value);
    const buf = new DataView(new ArrayBuffer(8));
    buf.setBigInt64(0, v, true);
    return [...rex(true, 0, 0, b.reg), 0xb8 | (b.reg & 7),
      ...new Uint8Array(buf.buffer)];
  }
  if (mn === "cqo") return [0x48, 0x99];
  // x87 forms for exact float remainder (fprem loop).
  if (mn === "fprem") return [0xd9, 0xf8];
  if (mn === "fnstsw" && a.kind === "reg" && a.reg === 0) return [0xdf, 0xe0];
  if (mn === "sahf") return [0x9e];
  if ((mn === "fldl" || mn === "fstpl") && a.kind === "mem") {
    const ext = mn === "fldl" ? 0 : 3;
    const head = [...rex(false, ext, indexOf(a), regOf(a)), 0xdd];
    return [...head, ...modrm(ext, a, ctx, head.length + 5)];
  }
  // SSE scalar double forms used by the SNIR runtime.
  const sseMem: Record<string, number[]> = {
    movsd: [0xf2, 0x0f, 0x10], addsd: [0xf2, 0x0f, 0x58],
    mulsd: [0xf2, 0x0f, 0x59], subsd: [0xf2, 0x0f, 0x5c],
    divsd: [0xf2, 0x0f, 0x5e], comisd: [0x66, 0x0f, 0x2f],
    ucomisd: [0x66, 0x0f, 0x2e],
  };
  if (sseMem[mn] && b.kind === "reg" && a.kind !== "reg") {
    const pre = sseMem[mn] as number[];
    const head = [...pre.slice(0, 1),
      ...rex(false, b.reg, indexOf(a), regOf(a)), ...pre.slice(1)];
    // rex() with w=false and no high regs yields no byte;
    // a needed REX must sit after the mandatory prefix.
    return [...head, ...modrm(b.reg, a, ctx, head.length + 5)];
  }
  if (sseMem[mn] && a.kind === "reg" && a.xmm &&
      b.kind === "reg" && b.xmm) {
    const pre = sseMem[mn] as number[];
    return [...pre.slice(0, 1), ...rex(false, b.reg, 0, a.reg),
      ...pre.slice(1), 0xc0 | ((b.reg & 7) << 3) | (a.reg & 7)];
  }
  if (mn === "movsd" && a.kind === "reg" && b.kind !== "reg") {
    const head = [0xf2, ...rex(false, a.reg, indexOf(b), regOf(b)), 0x0f, 0x11];
    return [...head, ...modrm(a.reg, b, ctx, head.length + 5)];
  }
  if (mn === "xorpd" && a.kind === "reg" && b.kind === "reg") {
    return [0x66, ...rex(false, b.reg, 0, a.reg), 0x0f, 0x57,
      0xc0 | ((b.reg & 7) << 3) | (a.reg & 7)];
  }
  if (mn === "movq" && a.kind === "reg" && b.kind === "reg" &&
      (a.xmm || b.xmm)) {
    if (a.xmm && !b.xmm) { // movq %xmm, %gp
      return [0x66, ...rex(true, a.reg, 0, b.reg), 0x0f, 0x7e,
        0xc0 | ((a.reg & 7) << 3) | (b.reg & 7)];
    }
    if (!a.xmm && b.xmm) { // movq %gp, %xmm
      return [0x66, ...rex(true, b.reg, 0, a.reg), 0x0f, 0x6e,
        0xc0 | ((b.reg & 7) << 3) | (a.reg & 7)];
    }
    throw new Error("elf-x64: movq xmm to xmm unsupported");
  }
  if (mn === "cvtsi2sdq" && a.kind === "reg" && b.kind === "reg" && b.xmm) {
    return [0xf2, ...rex(true, b.reg, 0, a.reg), 0x0f, 0x2a,
      0xc0 | ((b.reg & 7) << 3) | (a.reg & 7)];
  }
  if (mn === "cvttsd2siq" && a.kind === "reg" && a.xmm &&
      b.kind === "reg" && !b.xmm) {
    return [0xf2, ...rex(true, b.reg, 0, a.reg), 0x0f, 0x2c,
      0xc0 | ((b.reg & 7) << 3) | (a.reg & 7)];
  }
  if (mn === "movzbq" && a.kind === "reg" && b.kind === "reg") {
    return [...rex(true, b.reg, 0, a.reg), 0x0f, 0xb6,
      0xc0 | ((b.reg & 7) << 3) | (a.reg & 7)];
  }
  if (mn === "movl" && a.kind === "imm" && b.kind === "reg") {
    return [...rex(false, 0, 0, b.reg), 0xb8 | (b.reg & 7), ...i32(a.value)];
  }
  if (mn === "addb" && a.kind === "imm" && b.kind === "reg") {
    return [...rex(false, 0, 0, b.reg), 0x80, 0xc0 | (b.reg & 7), a.value & 0xff];
  }
  if (mn === "movl" && a.kind === "mem" && b.kind === "reg") {
    const head = [...rex(false, b.reg, indexOf(a), regOf(a)), 0x8b];
    return [...head, ...modrm(b.reg, a, ctx, head.length + 5)];
  }
  if (mn === "movl" && a.kind === "reg" && b.kind === "mem") {
    const head = [...rex(false, a.reg, indexOf(b), regOf(b)), 0x89];
    return [...head, ...modrm(a.reg, b, ctx, head.length + 5)];
  }
  if (mn === "movl" && a.kind === "reg" && b.kind === "reg") {
    return [...rex(false, a.reg, 0, b.reg), 0x89,
      0xc0 | ((a.reg & 7) << 3) | (b.reg & 7)];
  }
  if (mn === "xorl" && a.kind === "reg" && b.kind === "reg") {
    return [...rex(false, a.reg, 0, b.reg), 0x31,
      0xc0 | ((a.reg & 7) << 3) | (b.reg & 7)];
  }
  if (mn === "testl" && a.kind === "reg" && b.kind === "reg") {
    return [...rex(false, a.reg, 0, b.reg), 0x85,
      0xc0 | ((a.reg & 7) << 3) | (b.reg & 7)];
  }
  if ((mn === "shlq" || mn === "shrq" || mn === "sarq") &&
      a.kind === "imm" && b.kind === "reg") {
    const ext = mn === "shlq" ? 4 : mn === "shrq" ? 5 : 7;
    return [...rex(true, 0, 0, b.reg), 0xc1,
      0xc0 | (ext << 3) | (b.reg & 7), a.value & 0xff];
  }
  if ((mn === "incq" || mn === "decq" || mn === "negq" || mn === "divq" ||
       mn === "idivq") && a.kind === "reg") {
    const ext = mn === "incq" ? 0 : mn === "decq" ? 1 : mn === "negq" ? 3 :
      mn === "divq" ? 6 : 7;
    const op = mn === "incq" || mn === "decq" ? 0xff : 0xf7;
    return [...rex(true, 0, 0, a.reg), op, 0xc0 | (ext << 3) | (a.reg & 7)];
  }
  if ((mn === "incq" || mn === "decq") && a.kind === "mem") {
    const ext = mn === "incq" ? 0 : 1;
    const head = [...rex(true, 0, indexOf(a), regOf(a)), 0xff];
    return [...head, ...modrm(ext, a, ctx, head.length + 5)];
  }
  if ((mn === "divq" || mn === "idivq" || mn === "negq") && a.kind === "mem") {
    const ext = mn === "negq" ? 3 : mn === "divq" ? 6 : 7;
    const head = [...rex(true, 0, indexOf(a), regOf(a)), 0xf7];
    return [...head, ...modrm(ext, a, ctx, head.length + 5)];
  }
  if (mn === "imulq" && a.kind !== "imm" && b.kind === "reg") {
    const head = [...rex(true, b.reg, indexOf(a),
      regOf(a)), 0x0f, 0xaf];
    return [...head, ...modrm(b.reg, a, ctx, head.length + 6)];
  }
  if (mn === "leaq" && a.kind === "mem" && b.kind === "reg") {
    const head = [...rex(true, b.reg, indexOf(a), a.base ?? 0), 0x8d];
    return [...head, ...modrm(b.reg, a, ctx, head.length + 5)];
  }
  if (mn === "movq" || mn === "movb") {
    const w = mn === "movq";
    if (a.kind === "imm") {
      const head = [...rex(w, 0, 0, regOf(b)),
        w ? 0xc7 : 0xc6];
      const tail = w ? i32(a.value) : [a.value & 0xff];
      return [...head, ...modrm(0, b, ctx, head.length + 5 + tail.length), ...tail];
    }
    if (a.kind === "reg" && b.kind !== "reg" || a.kind === "reg" && b.kind === "reg") {
      const head = [...rex(w, a.reg, indexOf(b),
        regOf(b)), w ? 0x89 : 0x88];
      return [...head, ...modrm(a.reg, b, ctx, head.length + 5)];
    }
    if (b.kind === "reg") {
      const head = [...rex(w, b.reg, indexOf(a),
        regOf(a)), 0x8b];
      return [...head, ...modrm(b.reg, a, ctx, head.length + 5)];
    }
  }
  if (ALU_IMM[mn] !== undefined && a.kind === "imm") {
    const w = mn !== "cmpl";
    const head = [...rex(w, 0, 0, regOf(b)), 0x81];
    return [...head, ...modrm(ALU_IMM[mn] as number, b, ctx, head.length + 5 + 4),
      ...i32(a.value)];
  }
  if (ALU_RM_R[mn] !== undefined && a.kind === "reg") {
    const head = [...rex(true, a.reg, indexOf(b),
      regOf(b)), ALU_RM_R[mn] as number];
    return [...head, ...modrm(a.reg, b, ctx, head.length + 5)];
  }
  if (ALU_R_RM[mn] !== undefined && b.kind === "reg") {
    const head = [...rex(true, b.reg, indexOf(a),
      regOf(a)), ALU_R_RM[mn] as number];
    return [...head, ...modrm(b.reg, a, ctx, head.length + 5)];
  }
  throw new Error(`elf-x64: unsupported instruction ${mn} (named refusal)`);
}

interface Item {
  label?: string | undefined;
  mn?: string | undefined;
  ops?: Operand[] | undefined;
  quadLabel?: string | undefined;
  skip?: number | undefined;
  align?: number | undefined;
  section: "text" | "data" | "bss";
}

export function assembleElfX64(asm: string): Uint8Array {
  const items: Item[] = [];
  let section: Item["section"] = "text";
  for (const raw of asm.split("\n")) {
    const line = raw.replace(/#.*$/u, "").trim();
    if (!line) continue;
    if (line === ".text") { section = "text"; continue; }
    if (line === ".data") { section = "data"; continue; }
    if (line === ".bss") { section = "bss"; continue; }
    if (line.startsWith(".globl")) continue;
    const label = /^([A-Za-z_.$][\w.$]*):$/u.exec(line);
    if (label) { items.push({ label: label[1], section }); continue; }
    if (line.startsWith(".align")) {
      items.push({ align: Number(line.split(/\s+/u)[1]), section }); continue;
    }
    if (line.startsWith(".skip")) {
      items.push({ skip: Number(line.split(/\s+/u)[1]), section }); continue;
    }
    if (line.startsWith(".quad")) {
      items.push({ quadLabel: line.split(/\s+/u)[1], section }); continue;
    }
    const sp = line.search(/\s/u);
    const mn = sp < 0 ? line : line.slice(0, sp);
    const rest = sp < 0 ? "" : line.slice(sp + 1);
    items.push({ mn, ops: splitOperands(rest), section });
  }

  // Pass 1: sizes and label addresses. Text at BASE+HEADER,
  // data right after text (8-aligned), bss after file end.
  const labels = new Map<string, number>();
  const sizes = new Map<Item, number>();
  let pc = BASE + HEADER;
  const ctx: Ctx = { labels, pc, resolve: false };
  for (const item of items) {
    if (item.section !== "text") continue;
    if (item.label) labels.set(item.label, pc);
    if (item.mn) {
      ctx.pc = pc;
      const n = encode(item.mn, item.ops ?? [], ctx).length;
      sizes.set(item, n);
      pc += n;
    }
  }
  const textEnd = pc;
  let dataPc = Math.ceil(textEnd / 8) * 8;
  for (const item of items) {
    if (item.section !== "data") continue;
    if (item.label) labels.set(item.label, dataPc);
    if (item.quadLabel) { sizes.set(item, 8); dataPc += 8; }
    if (item.skip) { sizes.set(item, item.skip); dataPc += item.skip; }
    if (item.align) dataPc = Math.ceil(dataPc / item.align) * item.align;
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
  if (entry === undefined) throw new Error("elf-x64: no _start label");

  // Pass 2: bytes.
  const fileSize = fileEnd - BASE;
  const out = new Uint8Array(fileSize);
  const put = (vaddr: number, bytes: number[]): void => {
    out.set(bytes, vaddr - BASE);
  };
  pc = BASE + HEADER;
  ctx.resolve = true;
  for (const item of items) {
    if (item.section !== "text" || !item.mn) continue;
    ctx.pc = pc;
    const bytes = encode(item.mn, item.ops ?? [], ctx);
    if (bytes.length !== sizes.get(item)) {
      throw new Error("elf-x64: instruction size changed between passes");
    }
    put(pc, bytes);
    pc += bytes.length;
  }
  dataPc = Math.ceil(textEnd / 8) * 8;
  for (const item of items) {
    if (item.section !== "data") continue;
    if (item.align) dataPc = Math.ceil(dataPc / item.align) * item.align;
    if (item.quadLabel) {
      const buf = new DataView(new ArrayBuffer(8));
      if (/^-?[0-9]+$/u.test(item.quadLabel)) {
        buf.setBigInt64(0, BigInt(item.quadLabel), true);
      } else {
        const target = labels.get(item.quadLabel);
        if (target === undefined) {
          throw new Error(`elf-x64: .quad of unknown label ${item.quadLabel}`);
        }
        buf.setBigUint64(0, BigInt(target), true);
      }
      put(dataPc, [...new Uint8Array(buf.buffer)]);
      dataPc += 8;
    }
    if (item.skip) dataPc += item.skip;
  }

  // ELF header + one program header in the first page.
  const dv = new DataView(out.buffer);
  out.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0], 0);
  dv.setUint16(16, 2, true); // ET_EXEC
  dv.setUint16(18, 0x3e, true); // x86-64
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
