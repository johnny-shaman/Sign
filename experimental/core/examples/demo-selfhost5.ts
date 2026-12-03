/**
 * Demo: the i64-premise world — memory64 and the FPU.
 *
 * The rebuild of 2026-12-03 (the user's rulings: the
 * patch-and-diet direction is dropped, everything is
 * built on the i64 premise, and pure numbers ride the
 * maximum-precision FPU):
 *
 * - Both emitters — the TypeScript compiler and the
 *   mini compiler inside compiler.sn — now emit
 *   memory64 modules. Addresses are i64 end to end;
 *   the 2^32 ceiling that the self-host kept hitting
 *   is simply gone (the self-compile's heap high
 *   water is about 3.8 GiB, now with headroom instead
 *   of wrapping).
 * - Pure-number arithmetic (+ - * / % on Int operands,
 *   folds included) is computed in f64: convert,
 *   compute, saturate back. What stays on the integer
 *   unit is what carries a representation inside —
 *   addresses (0x…), chars (0u…), bit-words. The type
 *   decides which unit an operation rides.
 * - The honest consequence, visible below: 2^53 + 1
 *   rounds to 2^53, and overflow saturates instead of
 *   wrapping. Unit-bearing representations are a
 *   library's business, not the kernel's.
 *
 * And the bootstrap fixpoint holds in the new world:
 * C2 — itself a memory64 module now — compiles
 * compiler.sn to exactly its own bytes.
 *
 * Run:  node dist/examples/demo-selfhost5.js
 */

import { readFileSync } from "node:fs";

import { compileProgram } from "../src/compile.js";
import { deriveHeader, deriveTypes } from "../src/types.js";

/** The WebAssembly global and its instance/module
 *  shapes, declared locally (the project's lib set does
 *  not carry them; Node has them). */
declare const WebAssembly: {
  Module: new (bytes: Uint8Array) => object;
  Instance: new (
    module: object,
    imports: Record<string, never>,
  ) => { readonly exports: Record<string, unknown> };
};

type PairExported = (...args: bigint[]) => [bigint, number];

interface Memory {
  readonly buffer: ArrayBuffer;
  grow: (pages: number | bigint) => number | bigint;
}

const compilerSource = readFileSync(
  new URL("../../selfhost/compiler.sn", import.meta.url),
  "utf8",
);
const compilerSt = deriveTypes(compilerSource).text;

console.log("--- program ---");
console.log("`demo60 — i64 前提の世界: memory64 と FPU 算術で積み直したセルフホスト`");

/** The limits flag of a module's memory section:
 *  0x04 is memory64 (an i64 address type). */
function memoryFlag(bytes: Uint8Array): number {
  let i = 8;
  while (i < bytes.length) {
    const id = bytes[i] as number;
    let size = 0;
    let shift = 0;
    i += 1;
    for (;;) {
      const b = bytes[i] as number;
      i += 1;
      size += (b & 0x7f) * 2 ** shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    if (id === 5) return bytes[i + 1] as number; // vec count, then the flag
    i += size;
  }
  return -1;
}

/** Compile a small program with the TS emitter and
 *  read one of its value exports. */
function runSmall(source: string, name: string): string {
  const compiled = compileProgram(source);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(compiled.wasm), {});
  (instance.exports as { memory: Memory }).memory.grow(64n);
  const [v, p] = ((instance.exports as Record<string, PairExported>)[name] as PairExported)();
  return p === 1 ? `${v}` : "!_";
}

const arith = [
  "over : 9223372036854775807 + 1",
  "round : 9007199254740992 + 1",
  "div : 7 / 2",
  "rem : (0 - 7) % 2",
  "addr : 0x10000000 + 0x8",
  "chr : \\a + 1",
].join("\n");
console.log("--- values ---");
console.log(`over  : 9223372036854775807 + 1 → ${runSmall(arith, "over")} (FPU: 飽和する。以前は回って負になっていた)`);
console.log(`round : 9007199254740992 + 1 → ${runSmall(arith, "round")} (2^53 + 1 は 2^53 に丸まる — FPU に乗せるということ)`);
console.log(`div   : 7 / 2 → ${runSmall(arith, "div")}, rem: (0 - 7) % 2 → ${runSmall(arith, "rem")} (切り捨てと符号の意味は値の段と一致)`);
console.log(`addr  : 0x10000000 + 0x8 → ${runSmall(arith, "addr")} (アドレスは整数ユニットのまま、正確)`);
console.log(`chr   : \\a + 1 → ${runSmall(arith, "chr")} (文字も整数ユニットのまま)`);

/** Run a compiler module's `bytes` over a program
 *  text, with an optional .st text, in bootstrap-sized
 *  memory. Both compilers emit memory64 now, so the
 *  memory is grown past the old i32 ceiling with a
 *  BigInt page count, and the input records sit below
 *  the top. `cells` says where the src / pkgs / stText
 *  input records' addresses go: the TS compiler
 *  reports them for C1, and the emitted convention
 *  puts the k-th input at 8 + 8k for C2. */
function runBytesBig(
  module: object,
  cells: { src: number; pkgs: number; st: number },
  programText: string,
  stText?: string,
): Uint8Array {
  const instance = new WebAssembly.Instance(module, {});
  const memory = (instance.exports as { memory: Memory }).memory;
  const pages = 65536 - memory.buffer.byteLength / 65536;
  try {
    memory.grow(BigInt(pages));
  } catch {
    memory.grow(pages);
  }
  try {
    memory.grow(BigInt(65536));
  } catch {
    // An engine limit keeps the room it already has.
  }
  const mem = new DataView(memory.buffer);
  const top = memory.buffer.byteLength;
  const put = (cell: number, text: string, at: number): void => {
    const codes = [...text].map((c) => c.codePointAt(0) as number);
    mem.setBigInt64(at, BigInt(codes.length), true);
    codes.forEach((code, i) => mem.setBigInt64(at + 8 * (i + 1), BigInt(code), true));
    mem.setBigInt64(cell, BigInt(at), true);
  };
  put(cells.src, programText, top - 1_000_000);
  put(cells.pkgs, "", top - 8_000_000);
  put(cells.st, stText ?? "", top - 16_000_000);
  const bytesFn = (instance.exports as Record<string, PairExported>)["bytes"] as PairExported;
  const [addr, present] = bytesFn();
  if (present !== 1) throw new Error("the compiler answered !_");
  const out = new DataView(memory.buffer);
  const len = Number(out.getBigInt64(Number(addr), true));
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = Number(out.getBigInt64(Number(addr) + 8 * (i + 1), true));
  }
  return bytes;
}

console.log("--- bootstrap ---");
const { header } = deriveHeader(compilerSource);
header.set("src", { fn: false, input: { kind: "seq", elem: "int" } });
header.set("pkgs", { fn: false, input: { kind: "seq", elem: "int" } });
header.set("stText", { fn: false, input: { kind: "seq", elem: "int" } });
const compiled = compileProgram(compilerSource, header);
const cellOf = (name: string): number =>
  (compiled.inputs.find((i) => i.name === name) as { cell: number }).cell;
const c1Cells = { src: cellOf("src"), pkgs: cellOf("pkgs"), st: cellOf("stText") };
console.log(
  `第1段 (TS コンパイラ): compiler.sn → ${compiled.wasm.length} バイト、メモリ節のフラグ = ${memoryFlag(compiled.wasm)} (0x04 = memory64)`,
);

const c1Module = new WebAssembly.Module(compiled.wasm);
const c2 = runBytesBig(c1Module, c1Cells, compilerSource, compilerSt);
console.log(
  `第2段 (C2): ミニ発行系が出したモジュールは ${c2.length} バイト、メモリ節のフラグ = ${memoryFlag(c2)} (こちらも memory64)`,
);

const c2Module = new WebAssembly.Module(c2);
const c2Cells = { src: 8, pkgs: 16, st: 24 };
const c3 = runBytesBig(c2Module, c2Cells, compilerSource, compilerSt);
let firstDiff = -1;
if (c2.length === c3.length) {
  for (let i = 0; i < c2.length; i += 1) {
    if (c2[i] !== c3[i]) { firstDiff = i; break; }
  }
} else {
  firstDiff = Math.min(c2.length, c3.length);
}
console.log(
  firstDiff === -1
    ? `照合: C2 == C3 — 全 ${c2.length} バイト一致。i64 前提の世界でも fixpoint は保たれる`
    : `照合: ${firstDiff} バイト目で不一致!`,
);
