/**
 * Demo: self-hosting, stage 3 — the bootstrap fixpoint.
 * The compiler written in Sign (selfhost/compiler.sn),
 * compiled once by the TypeScript compiler, is fed its
 * own source text: the module it emits (C2) is then fed
 * the same source again, and the two emissions are
 * compared byte for byte. They agree — the Sign-written
 * compiler is a fixed point of itself.
 *
 * Getting here took three pieces on top of stage 2:
 * the TS compiler now computes a value definition once
 * and shares it (compiler.sn's generator refers to the
 * parsed program constantly; re-evaluating it per
 * reference multiplied the heap beyond reach), the
 * Sign-written code generator emits return_call for
 * tail-position calls whose callee can never answer !_
 * (a never-void analysis over the program being
 * compiled), and the emitted locals are sized by the
 * body tree's actual depth instead of a flat cap, so
 * the emitted frames stay small enough for the deep
 * walks (the lexer over its own 65 KB source) to fit
 * the host stack.
 *
 * Run:  node dist/examples/demo-selfhost3.js
 */

import { readFileSync } from "node:fs";

import { compileProgram } from "../src/compile.js";
import { deriveHeader } from "../src/types.js";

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
  grow: (pages: number) => number;
}

const compilerSource = readFileSync(
  new URL("../../selfhost/compiler.sn", import.meta.url),
  "utf8",
);
const prog1 = readFileSync(
  new URL("../../selfhost/spec/prog1.sn", import.meta.url),
  "utf8",
);

console.log("--- program ---");
console.log("`demo53 — セルフホスト第3段：Sign で書いたコンパイラが、自分自身をコンパイルする (fixpoint)`");
console.log(`compiler.sn (${compilerSource.length} 文字) を、そのコンパイラ自身に渡す`);

/** Run a compiler module's `bytes` over a program text
 *  with bootstrap-sized memory: the module's heap grows
 *  up from the statics without a bound of its own, and
 *  compiling compiler.sn allocates gigabytes, so memory
 *  is grown to the i32 ceiling and the input record sits
 *  a megabyte below the top. `cell` is where the input
 *  record's address goes (the TS compiler reports it;
 *  the emitted convention is 8 + 8k for the k-th input,
 *  and src is the Sign-written compiler's only input). */
function runBytesBig(module: object, cell: number, programText: string): Uint8Array {
  const instance = new WebAssembly.Instance(module, {});
  const memory = (instance.exports as { memory: Memory }).memory;
  memory.grow(65535);
  const mem = new DataView(memory.buffer);
  const recAddr = memory.buffer.byteLength - 1_000_000;
  const codes = [...programText].map((c) => c.codePointAt(0) as number);
  mem.setBigInt64(recAddr, BigInt(codes.length), true);
  codes.forEach((code, i) => mem.setBigInt64(recAddr + 8 * (i + 1), BigInt(code), true));
  mem.setBigInt64(cell, BigInt(recAddr), true);
  const bytesFn = (instance.exports as Record<string, PairExported>)["bytes"] as PairExported;
  const [addr, present] = bytesFn();
  if (present !== 1) throw new Error("the compiler answered !_ for its own source");
  const out = new DataView(memory.buffer);
  const len = Number(out.getBigInt64(Number(addr), true));
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = Number(out.getBigInt64(Number(addr) + 8 * (i + 1), true));
  }
  return bytes;
}

console.log("--- values ---");
const { header } = deriveHeader(compilerSource);
header.set("src", { fn: false, input: { kind: "seq", elem: "int" } });
const compiled = compileProgram(compilerSource, header);
const srcCell = (compiled.inputs.find((i) => i.name === "src") as { cell: number }).cell;
console.log(
  `第1段 (TS コンパイラ): compiler.sn → ${compiled.wasm.length} バイトの WASM (skip ${compiled.skipped.length})`,
);

const c2 = runBytesBig(new WebAssembly.Module(compiled.wasm), srcCell, compilerSource);
console.log(`第2段 (C2): そのコンパイラが自分のソースをコンパイル → ${c2.length} バイト`);

const c2Module = new WebAssembly.Module(c2);
const c3 = runBytesBig(c2Module, 8, compilerSource);
console.log(`第3段 (C3): C2 が自分のソースをコンパイル → ${c3.length} バイト`);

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
    ? `照合: C2 == C3 — 全 ${c2.length} バイト一致。fixpoint に到達した`
    : `照合: ${firstDiff} バイト目で不一致!`,
);

const emitted = runBytesBig(c2Module, 8, prog1);
const inst = new WebAssembly.Instance(new WebAssembly.Module(emitted), {});
const emittedMemory = (inst.exports as { memory: Memory }).memory;
emittedMemory.grow(64);
const exports2 = inst.exports as Record<string, PairExported>;
const show = (name: string, args: readonly bigint[] = []): string => {
  const fn = exports2[name] as PairExported;
  const [v, p] = fn(...args);
  return p === 1 ? `${v}` : "!_";
};
console.log(
  `C2 が prog1.sn をコンパイルしたモジュール: x = ${show("x")}, y = ${show("y")}, ` +
    `f(3, 4) = ${show("f", [3n, 4n])}, r = ${show("r")} (期待どおり 46 / 92 / 7 / 138)`,
);
