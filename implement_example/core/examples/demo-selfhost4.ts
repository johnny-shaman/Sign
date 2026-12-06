/**
 * Demo: the .st ledger inside the self-hosted compiler.
 *
 * The compiler written in Sign (selfhost/compiler.sn)
 * now takes a third input, `stText`: the program's
 * own .st file as a flat sequence of code points.
 * Where the .st speaks, the mini compiler builds its
 * signature from it instead of from the source's
 * shape alone — the same ledger the TypeScript side
 * derives (addresses written with `#`, seats measured
 * from shown code), now consumed by the Sign-written
 * compiler itself. A .st line only counts when its
 * type is an arrow chain: a line whose type stayed
 * `?` is the mark of "not measured", and the shape
 * keeps its say there.
 *
 * prog7.sn is the case the shape alone gets wrong:
 *
 *     g : a b ? a + b
 *     f : g 1
 *     r : f 5
 *
 * `f`'s shape is a value definition (a partial
 * application, no `?` header), so without the .st
 * the mini compiler emits `f` as a memoized value —
 * the construct `g 1` itself — and `r` answers that
 * construct's address. prog7's .st says
 * `f : Int -> Int` (measured from the shown use
 * `f 5`), so with the .st handed in, stage 1 rewrites
 * `f` into a one-mouth forwarder and `r` answers 6.
 *
 * And the bootstrap fixpoint holds with the ledger
 * handed in: C2, compiled by C1 with compiler.sn's
 * own .st in hand, compiles compiler.sn with the
 * same .st to exactly its own bytes.
 *
 * Run:  node dist/examples/demo-selfhost4.js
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
  grow: (pages: number) => number;
}

const compilerSource = readFileSync(
  new URL("../../selfhost/compiler.sn", import.meta.url),
  "utf8",
);
const prog7 = readFileSync(
  new URL("../../selfhost/spec/prog7.sn", import.meta.url),
  "utf8",
);
const prog7St = deriveTypes(prog7).text;
const compilerSt = deriveTypes(compilerSource).text;

console.log("--- program ---");
console.log("`demo59 — セルフホストの .st 台帳: Sign で書いたコンパイラが .st を読んで署名を作る`");
console.log("prog7.sn:");
console.log(prog7.trimEnd());
console.log("prog7.sn の .st (TS 側が導出・実測した台帳):");
console.log(prog7St.trimEnd());

/** Run a compiler module's `bytes` over a program
 *  text, with an optional .st text, in bootstrap-sized
 *  memory (compiling compiler.sn allocates gigabytes;
 *  the inputs sit below the top of the grown memory).
 *  `cells` says where the src / pkgs / stText input
 *  records' addresses go: the TS compiler reports
 *  them for C1, and the emitted convention puts the
 *  k-th input at 8 + 8k for C2 (src, pkgs, stText). */
function runBytesBig(
  module: object,
  cells: { src: number; pkgs: number; st: number },
  programText: string,
  stText?: string,
): Uint8Array {
  const instance = new WebAssembly.Instance(module, {});
  const memory = (instance.exports as { memory: Memory }).memory;
  memory.grow(65536 - memory.buffer.byteLength / 65536);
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

/** Instantiate a small emitted module and read two
 *  of its definitions: `r` with no mouths, `f` with
 *  one mouth fed 5. */
function readProg7(moduleBytes: Uint8Array): string {
  const instance = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes), {});
  (instance.exports as { memory: Memory }).memory.grow(1024);
  const exports2 = instance.exports as Record<string, PairExported>;
  const [rv, rp] = (exports2["r"] as PairExported)();
  const [fv, fp] = (exports2["f"] as PairExported)(5n);
  const show = (v: bigint, p: number): string => (p === 1 ? `${v}` : "!_");
  return `r = ${show(rv, rp)}, f 5 = ${show(fv, fp)}`;
}

console.log("--- values ---");
const { header } = deriveHeader(compilerSource);
header.set("src", { fn: false, input: { kind: "seq", elem: "int" } });
header.set("pkgs", { fn: false, input: { kind: "seq", elem: "int" } });
header.set("stText", { fn: false, input: { kind: "seq", elem: "int" } });
const compiled = compileProgram(compilerSource, header);
const cellOf = (name: string): number =>
  (compiled.inputs.find((i) => i.name === name) as { cell: number }).cell;
const c1Cells = { src: cellOf("src"), pkgs: cellOf("pkgs"), st: cellOf("stText") };
const c1Module = new WebAssembly.Module(compiled.wasm);
console.log(
  `第1段 (TS コンパイラ): compiler.sn → ${compiled.wasm.length} バイトの WASM (skip ${compiled.skipped.length})`,
);

const noSt = runBytesBig(c1Module, c1Cells, prog7);
console.log(
  `C1 が prog7.sn を .st なしでコンパイル → ${readProg7(noSt)} (r は \`g 1\` の construct のアドレス — 形だけでは f は値定義にしか見えない)`,
);

const withSt = runBytesBig(c1Module, c1Cells, prog7, prog7St);
console.log(
  `C1 が prog7.sn を .st つきでコンパイル → ${readProg7(withSt)} (.st の f : Int -> Int が署名に入り、f は1口の転送関数になる)`,
);

const c2 = runBytesBig(c1Module, c1Cells, compilerSource, compilerSt);
console.log(
  `第2段 (C2): そのコンパイラが自分の .st を手に自分のソースをコンパイル → ${c2.length} バイト`,
);

const c2Module = new WebAssembly.Module(c2);
const c2Cells = { src: 8, pkgs: 16, st: 24 };
const viaC2 = runBytesBig(c2Module, c2Cells, prog7, prog7St);
console.log(`C2 が prog7.sn を .st つきでコンパイル → ${readProg7(viaC2)} (同じ答え)`);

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
    ? `照合: C2 == C3 — 全 ${c2.length} バイト一致。.st を手渡しても fixpoint は保たれる`
    : `照合: ${firstDiff} バイト目で不一致!`,
);
