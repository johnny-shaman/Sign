/**
 * Demo: self-hosting, stage 2 — a small compiler written
 * in Sign itself (selfhost/compiler.sn: a lexer, a parser
 * and a WASM code generator, ~100 definitions), compiled
 * by the TypeScript compiler into a WASM module. Fed a
 * program's text through the `src` input, it emits a
 * WASM module of its own; the emitted module's answers
 * are compared with the TypeScript compiler's, on the
 * spec programs under selfhost/spec/.
 *
 * The mini language of this stage: single-line
 * definitions, Int literals, names, + - * / %,
 * parentheses, and calls folded by the callee's arity
 * from the signature table. The emitted convention is
 * deliberately simpler than the TS compiler's: one
 * function per definition, a bare i64 in and out, and
 * division by zero traps (the spec programs avoid it).
 *
 * Run:  node dist/examples/demo-selfhost.js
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
type BareExported = (...args: bigint[]) => bigint;

interface Memory {
  readonly buffer: ArrayBuffer;
  grow: (pages: number) => number;
}

const compilerSource = readFileSync(
  new URL("../../selfhost/compiler.sn", import.meta.url),
  "utf8",
);
const spec = (file: string): string =>
  readFileSync(new URL(`../../selfhost/spec/${file}`, import.meta.url), "utf8");

console.log("--- program ---");
console.log("`demo52 — セルフホスト第2段：Sign で書いたコンパイラに、プログラムをコンパイルさせる`");
for (const file of ["prog1.sn", "prog2.sn", "prog3.sn"]) {
  console.log(`-- ${file} --`);
  console.log(spec(file).trimEnd());
}

console.log("--- values ---");
const { header } = deriveHeader(compilerSource);
header.set("src", { fn: false, input: { kind: "seq", elem: "int" } });
const compiled = compileProgram(compilerSource, header);
const srcCell = (compiled.inputs.find((i) => i.name === "src") as { cell: number }).cell;
console.log(
  `compiler.sn: ${compilerSource.split("\n").length} 行 → TS コンパイラで WASM 化 ` +
    `(${compiled.wasm.length} バイト、skip ${compiled.skipped.length}、入力セル ${srcCell})`,
);
const compilerModule = new WebAssembly.Module(compiled.wasm);

/** Run the Sign-written compiler over a program text
 *  and return the bytes it emits. The text's record is
 *  laid high in grown memory: the compiler module's own
 *  heap grows up from page 1 and would reach a low
 *  record mid-run. */
function runSignCompiler(programText: string): Uint8Array {
  const instance = new WebAssembly.Instance(compilerModule, {});
  const memory = (instance.exports as { memory: Memory }).memory;
  memory.grow(64);
  const mem = new DataView(memory.buffer);
  const recAddr = 4_000_000;
  const codes = [...programText].map((c) => c.codePointAt(0) as number);
  mem.setBigInt64(recAddr, BigInt(codes.length), true);
  codes.forEach((code, i) => mem.setBigInt64(recAddr + 8 * (i + 1), BigInt(code), true));
  mem.setBigInt64(srcCell, BigInt(recAddr), true);
  const [addr, present] = ((instance.exports as Record<string, PairExported>)["bytes"] as PairExported)();
  if (present !== 1) throw new Error("the Sign-written compiler answered !_");
  const out = new DataView(memory.buffer);
  const len = Number(out.getBigInt64(Number(addr), true));
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = Number(out.getBigInt64(Number(addr) + 8 * (i + 1), true));
  }
  return bytes;
}

const samples: Readonly<Record<string, Readonly<Record<string, readonly bigint[]>>>> = {
  "prog1.sn": { x: [], y: [], f: [3n, 4n], r: [] },
  "prog2.sn": { g: [5n], s: [], t: [] },
  "prog3.sn": { add: [10n, 20n], mul: [6n, 7n], r: [], q: [] },
};

for (const [file, calls] of Object.entries(samples)) {
  const text = spec(file);
  const emitted = runSignCompiler(text);
  const mine = new WebAssembly.Instance(new WebAssembly.Module(emitted), {});
  const mineExports = mine.exports as Record<string, BareExported>;
  const ts = compileProgram(text);
  const tsInstance = new WebAssembly.Instance(new WebAssembly.Module(ts.wasm), {});
  const tsExports = tsInstance.exports as Record<string, PairExported>;
  console.log(`${file}: Sign 製コンパイラ → ${emitted.length} バイトの WASM`);
  for (const [name, args] of Object.entries(calls)) {
    const a = (mineExports[name] as BareExported)(...args);
    const [b, present] = (tsExports[name] as PairExported)(...args);
    const shown = args.length > 0 ? `${name}(${args.join(", ")})` : `${name}()`;
    console.log(
      `  ${shown} = ${a}  (TS 製: ${present === 1 ? b : "!_"} — ${a === b && present === 1 ? "一致" : "不一致!"})`,
    );
  }
}

const bare = runSignCompiler("\n");
console.log(
  `定義なし (改行のみ): ${bare.length} バイト — モジュールヘッダだけ [${[...bare].join(" ")}]`,
);
