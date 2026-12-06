/**
 * Demo: input — the file's @ side. A name the file
 * uses without defining is an input: the header (the
 * `.st` beside the source) states the shape of value
 * a host hands in, and the compiled module takes it
 * in through a cell in its exported memory. An Int
 * or Char input's cell holds the value itself; a
 * sequence input's cell holds the address of a
 * sequence record ([length, elements…], the heap's
 * own layout) the host has laid in memory. Here the
 * host hands in a small Sign source text, and the
 * program reads it the way a compiler would: its
 * length, how many of a handed-in character it holds,
 * its first character. This is the last groundwork
 * piece for self-hosting: a compiler written in Sign
 * takes its source in exactly here.
 *
 * Run:  node dist/examples/demo-input.js
 */

import { compileProgram } from "../src/compile.js";
import { evaluateProgram, printValue } from "../src/evaluate.js";
import { headerFromTypeFile } from "../src/types.js";

/** The WebAssembly global, declared locally (the
 *  project's lib set does not carry it; Node has it). */
declare const WebAssembly: {
  Module: new (bytes: Uint8Array) => object;
  Instance: new (
    module: object,
    imports: Record<string, never>,
  ) => { readonly exports: Record<string, unknown> };
};

type Exported = (...args: bigint[]) => [bigint, number];

const program = [
  "`demo50 — 入力：ホストが @ の側から渡したソースを読む`",
  "len : s ? ((s ' 0) & 1 + len (s ' 1~)) | 0",
  "cnt : s ? ((s ' 0) & (((s ' 0) = ch & 1) | 0) + cnt (s ' 1~)) | 0",
  "n : len src",
  "c : cnt src",
  "top : src ' 0",
].join("\n");

console.log("--- program ---");
console.log(program);

// The header, written beside the source as its .st:
// the definitions' signatures, then the inputs under
// their comment line, with the shapes a host hands in.
const st = [
  "c   : A",
  "cnt : [Char ~Char] -> A",
  "len : [Char ~Char] -> A",
  "n   : A",
  "top : A",
  "`このファイルで定義されていない名前（入力）`",
  "ch  : Char",
  "src : [Char ~Char]",
].join("\n");
console.log("--- prog.st (ヘッダ：入力の形がここに住む) ---");
console.log(st);
const header = headerFromTypeFile(st);

console.log("--- values (値の段) ---");
const values = evaluateProgram(program, { header });
for (const v of values.values) {
  console.log(
    v.notYet !== undefined
      ? `line ${v.line}: ${v.text} => not-yet: ${v.notYet}`
      : `line ${v.line}: ${v.text} => ${v.value !== undefined ? printValue(v.value) : "!_"}`,
  );
}
console.log("(入力はコンパイル段の話：値の段では src は未定義で、答えは !_ や未適用の関数のまま)");

const { wasm, skipped, inputs } = compileProgram(program, header);
const instance = new WebAssembly.Instance(new WebAssembly.Module(wasm), {});
const exportsRec = instance.exports as Record<string, Exported | undefined>;
const memory = (instance.exports as { memory: { buffer: ArrayBuffer } }).memory;
const mem = new DataView(memory.buffer);

// The host hands the inputs in: a character to count,
// and the source text as a sequence record of codes.
const sourceText = ["f : x ? x + 1", "r : f 41"].join("\n");
const recAddr = 40960;
const codes = [...sourceText].map((c) => c.codePointAt(0) as number);
mem.setBigInt64(recAddr, BigInt(codes.length), true);
codes.forEach((code, i) => mem.setBigInt64(recAddr + 8 * (i + 1), BigInt(code), true));
for (const input of inputs) {
  if (input.name === "ch") mem.setBigInt64(input.cell, BigInt(":".codePointAt(0) as number), true);
  if (input.name === "src") mem.setBigInt64(input.cell, BigInt(recAddr), true);
}
console.log("--- host (入力を渡す) ---");
console.log(`渡す文字 ch : ':' (58)`);
console.log(`渡すソース src (アドレス ${recAddr} に [長さ, 符号…] の列レコード):`);
console.log(sourceText);
console.log(`入力のセル: ${inputs.map((i) => `${i.name} @ ${i.cell} (${i.kind})`).join(", ")}`);

const ex = (n: string): Exported => exportsRec[n] as Exported;
const val = (p: [bigint, number]): bigint | undefined => (p[1] === 1 ? p[0] : undefined);
console.log(`wasm module: ${wasm.length} bytes, skipped: ${skipped.length}`);
console.log("--- wasm ---");
console.log(`n   : len src  => ${val(ex("n")())}  (ソースの文字数)`);
console.log(`c   : cnt src  => ${val(ex("c")())}  (':' の個数)`);
console.log(`top : src ' 0  => ${val(ex("top")())}  (最初の文字 'f')`);
