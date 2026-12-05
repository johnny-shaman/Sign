/**
 * Demo: the header for defined names, on the QEMU
 * stage. The program is demo50's, as written: `len`
 * and `cnt` are recursive walks over an open slice,
 * reading a source a host hands in. demo63 (the
 * inputs piece) had to unroll this walk over four
 * probed positions, because a recursive plain
 * lambda's sequence parameter was seeded as a
 * number in this emitter and the walk was pruned
 * ("a sequence where a number goes") — measured
 * then, with or without a header.
 *
 * The seeds are now the body's own readings of its
 * seats, as on the WASM stage: a seat the body
 * reads as a sequence is seeded as one, so the
 * recursive call meets honest seats from the first
 * round on. `len` alone therefore compiles even
 * with no header at all — but the program cannot
 * stand without one: `src` and `ch` have no shape
 * except the one the header states, so `cnt` and
 * everything standing on the inputs is skipped.
 * With the header — demo50's own .st, which states
 * the definitions' arrows and the inputs' shapes —
 * the whole file compiles as written, and QEMU
 * runs the walk itself over the handed-in text.
 *
 * (The header's other office, registering a name's
 * mouths before its body is read so a multi-mouth
 * self-call folds as a call — `gcd` — is the
 * reader's, shared with the WASM stage, and
 * behaves here exactly as there.)
 *
 * Run:  node dist/examples/demo-riscv-header.js
 * (needs qemu-system-riscv64 on the PATH).
 */

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileProgramRiscv } from "../src/riscv.js";
import type { RiscvCompileResult } from "../src/riscv.js";
import { headerFromTypeFile } from "../src/types.js";

const program = [
  "len : s ? ((s ' 0) & 1 + len (s ' 1~)) | 0",
  "cnt : s ? ((s ' 0) & (((s ' 0) = ch & 1) | 0) + cnt (s ' 1~)) | 0",
  "n : len src",
  "c : cnt src",
  "top : src ' 0",
].join("\n");

const st = [
  "c : A",
  "cnt : [Char ~Char] -> A",
  "len : [Char ~Char] -> A",
  "n : A",
  "top : A",
  "`このファイルで定義されていない名前（入力）`",
  "ch : Char",
  "src : [Char ~Char]",
].join("\n");

console.log("--- program ---");
console.log("`demo64 — RISC-V のヘッダ：再帰の歩行が、書いたまま QEMU で走る`");
console.log(program);
console.log("--- prog.st (ヘッダ：定義の矢印と、入力の形) ---");
console.log(st);

/** Patch bytes into an ELF image at a guest
 *  address, through the loadable segment that
 *  holds it. */
function patchImage(elf: Uint8Array, vaddr: number, bytes: Uint8Array): void {
  const dv = new DataView(elf.buffer, elf.byteOffset, elf.byteLength);
  const phoff = Number(dv.getBigUint64(32, true));
  const phentsize = dv.getUint16(54, true);
  const phnum = dv.getUint16(56, true);
  for (let i = 0; i < phnum; i++) {
    const ph = phoff + i * phentsize;
    if (dv.getUint32(ph, true) !== 1) continue;
    const off = Number(dv.getBigUint64(ph + 8, true));
    const va = Number(dv.getBigUint64(ph + 16, true));
    const fsz = Number(dv.getBigUint64(ph + 32, true));
    if (vaddr >= va && vaddr + bytes.length <= va + fsz) {
      elf.set(bytes, off + (vaddr - va));
      return;
    }
  }
  throw new Error(`no loadable segment holds 0x${vaddr.toString(16)}`);
}

function putWord(elf: Uint8Array, vaddr: number, value: bigint): void {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigInt64(0, value, true);
  patchImage(elf, vaddr, bytes);
}

function run(elf: Uint8Array): string[] {
  const dir = mkdtempSync(join(tmpdir(), "sign-riscv-demo-"));
  const path = join(dir, "prog.elf");
  writeFileSync(path, elf);
  return execFileSync(
    "qemu-system-riscv64",
    ["-M", "virt", "-m", "4096", "-bios", "none", "-kernel", path, "-display", "none", "-monitor", "none", "-serial", "stdio"],
    { encoding: "utf8", timeout: 15000 },
  )
    .split("\n")
    .filter((l) => l.length > 0);
}

console.log("--- ヘッダ無し ---");
const bare = compileProgramRiscv(program);
console.log(`compiled: ${bare.compiled.join(" ") || "(なし)"}`);
for (const s of bare.skipped) console.log(`skipped: ${s.name} — ${s.reason}`);
console.log("歩行そのもの (len) はもうヘッダ無しでも通る。落ちるのは入力に立つ側：");
console.log("src と ch の形はヘッダにしか無いので、cnt・n・c・top が立たない。");

const header = headerFromTypeFile(st);
const result: RiscvCompileResult = compileProgramRiscv(program, header);
const cellOf = (name: string): number =>
  (result.inputs.find((i) => i.name === name) as { cell: number }).cell;

console.log("--- values ---");
console.log(`compiled: ${result.compiled.join(" ")} / skipped: ${result.skipped.length}`);
console.log(
  `入力: ${result.inputs.map((i) => `${i.name} (cell 0x${i.cell.toString(16)}, ${i.kind})`).join(" / ")}`,
);

if (spawnSync("qemu-system-riscv64", ["--version"]).status !== 0) {
  console.log("(qemu-system-riscv64 が無いので、ここまで)");
} else {
  const text = "banana";
  const placed = new Uint8Array(result.elf);
  putWord(placed, cellOf("ch"), BigInt("a".codePointAt(0) as number));
  const recAt = result.inputDataBase + 8;
  putWord(placed, recAt, BigInt([...text].length));
  [...text].forEach((ch, i) => putWord(placed, recAt + 8 * (i + 1), BigInt(ch.codePointAt(0) as number)));
  putWord(placed, cellOf("src"), BigInt(recAt));
  const lines = run(placed);
  console.log(`ホストが渡したもの: src = "${text}", ch = 'a'`);
  console.log(`n   : len src → ${lines[0]} (再帰の歩行が数えた長さ)`);
  console.log(`c   : cnt src → ${lines[1]} ('a' の個数)`);
  console.log(`top : src ' 0 → ${lines[2]} ('b' の符号位置)`);
  const unplaced = run(new Uint8Array(result.elf));
  console.log(`置かなかった場合: n → ${unplaced[0]}, c → ${unplaced[1]}, top → ${unplaced[2]} (列は空のレコードとして読まれる)`);
}
