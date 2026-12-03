/**
 * Demo: inputs on the QEMU stage — the file's @
 * side, as on the WASM stage (demo50's groundwork,
 * ported). A name the header states a host hands
 * in, that the file uses without defining, is an
 * input. Its cell sits in the cells area (the k-th
 * input at 0x80100018 + 8k): a Char input's cell
 * holds the code point, a sequence input's cell
 * holds its record's address. When a program has
 * inputs, the ELF carries the cells and an input
 * data area (0x81000000, 1 MiB) as extra loadable
 * segments, and the host patches the records and
 * the cells into the image before the run — here,
 * a small source text and the character to count.
 * The program reads them the way a compiler would:
 * its first character, its length, how many of the
 * handed-in character it holds. An input that was
 * not placed reads as the WASM side's unplaced
 * input does: a number reads 0, a sequence reads
 * through the empty record at the data area's base.
 *
 * The length and the count are written by probing
 * positions: demo50's recursive walk over an open
 * slice is outside this slice for now (a recursive
 * plain lambda's sequence parameter is seeded as a
 * number in this emitter — measured at HEAD, with
 * or without inputs), so the walk is unrolled over
 * the handed-in text's four positions.
 *
 * Run:  node dist/examples/demo-riscv-inputs.js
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
  "top : src ' 0",
  "n : ((src ' 3) & 4) | ((src ' 2) & 3) | ((src ' 1) & 2) | ((src ' 0) & 1) | 0",
  "c : (((src ' 0) = ch & 1) | 0) + (((src ' 1) = ch & 1) | 0) + (((src ' 2) = ch & 1) | 0) + (((src ' 3) = ch & 1) | 0)",
].join("\n");

const st = [
  "c : A",
  "n : A",
  "top : A",
  "`このファイルで定義されていない名前（入力）`",
  "ch : Char",
  "src : [Char ~Char]",
].join("\n");

console.log("--- program ---");
console.log("`demo63 — RISC-V の入力：ホストが @ の側から渡したソースを QEMU 上で読む`");
console.log(program);
console.log("--- prog.st (ヘッダ：入力の形がここに住む) ---");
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
    ["-M", "virt", "-bios", "none", "-kernel", path, "-display", "none", "-monitor", "none", "-serial", "stdio"],
    { encoding: "utf8", timeout: 15000 },
  )
    .split("\n")
    .filter((l) => l.length > 0);
}

const header = headerFromTypeFile(st);
const result: RiscvCompileResult = compileProgramRiscv(program, header);
const cellOf = (name: string): number =>
  (result.inputs.find((i) => i.name === name) as { cell: number }).cell;

console.log("--- values ---");
console.log(
  `入力: ${result.inputs.map((i) => `${i.name} (cell 0x${i.cell.toString(16)}, ${i.kind})`).join(" / ")}`,
);

if (spawnSync("qemu-system-riscv64", ["--version"]).status !== 0) {
  console.log("(qemu-system-riscv64 が無いので、ここまで)");
} else {
  const text = "x: 5";
  const placed = new Uint8Array(result.elf);
  putWord(placed, cellOf("ch"), BigInt(":".codePointAt(0) as number));
  const recAt = result.inputDataBase + 8;
  putWord(placed, recAt, BigInt([...text].length));
  [...text].forEach((ch, i) => putWord(placed, recAt + 8 * (i + 1), BigInt(ch.codePointAt(0) as number)));
  putWord(placed, cellOf("src"), BigInt(recAt));
  const lines = run(placed);
  console.log(`ホストが渡したもの: src = "${text}", ch = ':'`);
  console.log(`top : src ' 0 → ${lines[0]} ('x' の符号位置)`);
  console.log(`n   : 長さ → ${lines[1]}`);
  console.log(`c   : ':' の個数 → ${lines[2]}`);
  const bare = run(new Uint8Array(result.elf));
  console.log(`置かなかった場合: top → ${bare[0]}, n → ${bare[1]}, c → ${bare[2]} (数値は 0、列は空のレコードとして読まれる)`);
}
