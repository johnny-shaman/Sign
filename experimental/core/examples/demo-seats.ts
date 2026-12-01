/**
 * Demo: mixed headers — names and bracket seats in one
 * parameter row, the way the .sn sources write them
 * (`take_word : d [~s] ?`, `g2 : [~ts] i h [~ls] … ?`).
 * A name seat binds its thing whole; a bracket seat is
 * one reference seat — one mouth — whose inside is how
 * the received thing is taken apart (in a sense, its
 * type). Passing is always the bare value: no brackets
 * on the call side. A lone bracket stays the one-seat
 * pattern it always was. The seats ride the parameter
 * block's own seat shape, only without defaults, and
 * each bracket seat is projected by its own prologue
 * in the compiled stage.
 *
 * Run:  node dist/examples/demo-seats.js
 */

import { compileProgram } from "../src/compile.js";
import { evaluateProgram, printValue } from "../src/evaluate.js";
import { deriveHeader } from "../src/types.js";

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
  "`demo51 — 混在ヘッダ：名前の席と括りの席を1行に (.sn の書き方)`",
  "cd : n [~s] ?",
  "\tn = 0 : s ' 0",
  "\tcd (n - 1) (s ' 1~)",
  "tw : d [~s] ?",
  "\td + (s ' 0)",
  "head : [c ~rest] ?",
  "\tc",
  "tail : [c ~rest] ?",
  "\trest",
  "r : cd 2 [10 20 30]",
  "r1 : tw 10 [7 8 9]",
  "h : head `abc`",
  "t : tail `abc`",
].join("\n");

console.log("--- program ---");
console.log(program);

const { text: st, header } = deriveHeader(program);
console.log("--- prog.st (自動生成：括り座は矢印1段) ---");
console.log(st);

console.log("--- values (値の段) ---");
const values = evaluateProgram(program, { header });
for (const v of values.values) {
  console.log(
    v.notYet !== undefined
      ? `line ${v.line}: ${v.text} => not-yet: ${v.notYet}`
      : `line ${v.line}: ${v.text} => ${v.value !== undefined ? printValue(v.value) : "!_"}`,
  );
}

const { wasm, skipped } = compileProgram(program, header);
const instance = new WebAssembly.Instance(new WebAssembly.Module(wasm), {});
const exportsRec = instance.exports as Record<string, Exported | { buffer: ArrayBuffer } | undefined>;
const memory = (instance.exports as { memory: { buffer: ArrayBuffer } }).memory;
const mem = new DataView(memory.buffer);
const seqAt = (addr: number): number[] => {
  const n = Number(mem.getBigInt64(addr, true));
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(Number(mem.getBigInt64(addr + 8 * (i + 1), true)));
  return out;
};
const ex = (n: string): Exported => exportsRec[n] as Exported;
const val = (p: [bigint, number]): bigint | undefined => (p[1] === 1 ? p[0] : undefined);
console.log(`wasm module: ${wasm.length} bytes, skipped: ${skipped.length}`);
console.log("--- wasm ---");
console.log(`r  : cd 2 [10 20 30]  => ${val(ex("r")())}  (括り座を渡って再帰)`);
console.log(`r1 : tw 10 [7 8 9]    => ${val(ex("r1")())}  (名前の席 10 + 括り座の先頭 7)`);
console.log(`h  : head \`abc\`      => ${val(ex("h")())}  (文字 \\a の符号)`);
const tAddr = val(ex("t")());
console.log(`t  : tail \`abc\`      => "${tAddr !== undefined ? seqAt(Number(tAddr)).map((c) => String.fromCodePoint(c)).join("") : "!_"}"  (残りの列)`);
