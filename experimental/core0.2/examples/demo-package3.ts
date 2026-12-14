/**
 * Demo: packages inside the self-hosted compiler.
 *
 * The compiler written in Sign (selfhost/compiler.sn)
 * now carries the package machinery itself: a second
 * input, `pkgs`, hands it a bundle of named sources,
 * and its reader expands `@~` spreads, `foo @ Foo@`
 * pulls and `lib: Foo@` holds before parsing — the
 * same three forms the TypeScript reader offers.
 *
 * So this demo runs prog6.sn (a spread, a pull and a
 * hold over one small library) through two compilers:
 * C1, the Sign-written compiler as compiled by
 * TypeScript, and C2, the module that compiler emits
 * for its own source. Both compile the package
 * program to a module that answers the same values.
 * And C2 still compiles compiler.sn itself to the
 * very bytes C1 produced for it — the bootstrap
 * fixpoint holds with packages inside.
 *
 * One honest boundary of the small compiler's slice:
 * a held package is the construct of its face's
 * values in field order, so `lib ' 1` reads the
 * first marked definition's value positionally;
 * the TypeScript stage's named fields do not exist
 * in the small compiler's structures yet.
 *
 * Run:  node dist/examples/demo-package3.js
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
const prog6 = readFileSync(
  new URL("../../selfhost/spec/prog6.sn", import.meta.url),
  "utf8",
);
const fooSource = readFileSync(
  new URL("../../selfhost/spec/prog6-foo.sn", import.meta.url),
  "utf8",
);

console.log("--- program ---");
console.log("`demo56 — セルフホストのパッケージ: Sign で書いたコンパイラ自身が @~ と @ を捌く`");
console.log("prog6.sn:");
console.log(prog6.trimEnd());
console.log("Foo (バンドルで渡すライブラリ):");
console.log(fooSource.trimEnd());

/** The bundle as the small compiler's `pkgs` input:
 *  one flat sequence of code points —
 *  [name length, name codes…, source length, source
 *  codes…, …] per package. */
function encodeBundle(bundle: ReadonlyMap<string, string>): number[] {
  const flat: number[] = [];
  for (const [name, source] of bundle) {
    const nameCodes = [...name].map((c) => c.codePointAt(0) as number);
    const srcCodes = [...source].map((c) => c.codePointAt(0) as number);
    flat.push(nameCodes.length, ...nameCodes, srcCodes.length, ...srcCodes);
  }
  return flat;
}

/** Run a compiler module's `bytes` over a program
 *  text, with an optional package bundle, in
 *  bootstrap-sized memory (compiling compiler.sn
 *  allocates gigabytes; the inputs sit below the
 *  top of the grown memory). `cells` says where the
 *  src / pkgs input records' addresses go: the TS
 *  compiler reports them for C1, and the emitted
 *  convention puts the k-th input at 8 + 8k for C2
 *  (src is its first input, pkgs the second). */
function runBytesBig(
  module: object,
  cells: { src: number; pkgs: number },
  programText: string,
  bundle?: ReadonlyMap<string, string>,
): Uint8Array {
  const instance = new WebAssembly.Instance(module, {});
  const memory = (instance.exports as { memory: Memory }).memory;
  memory.grow(65536 - memory.buffer.byteLength / 65536);
  const mem = new DataView(memory.buffer);
  const top = memory.buffer.byteLength;
  const put = (cell: number, codes: readonly number[], at: number): void => {
    mem.setBigInt64(at, BigInt(codes.length), true);
    codes.forEach((code, i) => mem.setBigInt64(at + 8 * (i + 1), BigInt(code), true));
    mem.setBigInt64(cell, BigInt(at), true);
  };
  put(cells.src, [...programText].map((c) => c.codePointAt(0) as number), top - 1_000_000);
  put(cells.pkgs, bundle === undefined ? [] : encodeBundle(bundle), top - 8_000_000);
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

/** Instantiate a small emitted module and read its
 *  zero-mouth definitions as numbers. */
function readValues(moduleBytes: Uint8Array, names: readonly string[]): string {
  const instance = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes), {});
  (instance.exports as { memory: Memory }).memory.grow(1024);
  const exports2 = instance.exports as Record<string, PairExported>;
  return names
    .map((name) => {
      const [v, p] = (exports2[name] as PairExported)();
      return `${name} = ${p === 1 ? `${v}` : "!_"}`;
    })
    .join(", ");
}

console.log("--- values ---");
const { header } = deriveHeader(compilerSource);
header.set("src", { fn: false, input: { kind: "seq", elem: "int" } });
header.set("pkgs", { fn: false, input: { kind: "seq", elem: "int" } });
const compiled = compileProgram(compilerSource, header);
const cellOf = (name: string): number =>
  (compiled.inputs.find((i) => i.name === name) as { cell: number }).cell;
const c1Cells = { src: cellOf("src"), pkgs: cellOf("pkgs") };
const bundle = new Map([["Foo", fooSource]]);
console.log(
  `第1段 (TS コンパイラ): compiler.sn → ${compiled.wasm.length} バイトの WASM (skip ${compiled.skipped.length})`,
);

const viaC1 = runBytesBig(new WebAssembly.Module(compiled.wasm), c1Cells, prog6, bundle);
console.log(
  `C1 が prog6.sn をコンパイル → ${readValues(viaC1, ["r1", "r2", "r3", "r4"])} (撒く・引く・保持するの3形)`,
);

const c2 = runBytesBig(new WebAssembly.Module(compiled.wasm), c1Cells, compilerSource);
console.log(`第2段 (C2): そのコンパイラが自分のソースをコンパイル → ${c2.length} バイト`);

const c2Module = new WebAssembly.Module(c2);
const c2Cells = { src: 8, pkgs: 16 };
const viaC2 = runBytesBig(c2Module, c2Cells, prog6, bundle);
console.log(
  `C2 が prog6.sn をコンパイル → ${readValues(viaC2, ["r1", "r2", "r3", "r4"])} (同じ答え)`,
);

const c3 = runBytesBig(c2Module, c2Cells, compilerSource);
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
    ? `照合: C2 == C3 — 全 ${c2.length} バイト一致。パッケージを内蔵しても fixpoint は保たれる`
    : `照合: ${firstDiff} バイト目で不一致!`,
);
