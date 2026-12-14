/**
 * Demo: the self-hosted compiler, modularized plainly.
 *
 * The monolith compiler.sn is split along its own
 * section boundaries into six module files plus the
 * entry file — the entry is the FILE main.sn, not a
 * main function (the user's ruling):
 *
 *     tools.sn    the generic cell/list utilities
 *     lexer.sn    codes -> tokens and the name table
 *     parser.sn   tokens -> definitions
 *     front.sn    package expansion, the .st reader,
 *                 stage 1
 *     codegen.sn  definitions -> the WASM binary
 *     llvm.sn     definitions -> LLVM IR text
 *     main.sn     the header comment, the six @~
 *                 spreads, and the driver definitions
 *
 * Each module spreads what it needs with its own @~
 * lines (the reader decides call-vs-construct per
 * read, so a file must declare its dependencies), and
 * a definition carries the export mark `#` exactly
 * when another module (or the glue) references it —
 * the faces are computed, not chosen. Two definitions
 * the monolith carried but nothing referenced (fdiv,
 * skipNl) are dropped: fewer definitions is better
 * code. cons is never defined — `,` is cons, and
 * cells are written [head, rest] as ever.
 *
 * The split uses only the package machinery that was
 * already there (the heavy expansion: pkgStage1
 * sub-parses, the spreadFix closure, filterSpread).
 * Two small things the modular scale did need:
 * codesTake now accumulates by prepending and
 * reverses in 256-cell blocks — the codebase's own
 * idiom — because appending with snocI made decoding
 * a module-sized bundle quadratic; and the TS reader
 * spreads a package's rows in the package's own
 * order and threads the header into package reads.
 *
 * Below, C1 (the TS-compiled modular compiler)
 * compiles main.sn against the module bundle into
 * C2, and C2 compiles the spec programs. One honest
 * open point, measured while building this: C2
 * compiling the modular source over the bundle does
 * not fit — the mini codegen re-evaluates value
 * definitions at every reference, pkgTab costs about
 * 0.25 GiB per evaluation at this bundle's scale, and
 * the front end references it once per segment, so
 * the run needs well over 100 GiB of cumulative
 * allocation. The bootstrap fixpoint over the bundle
 * waits on the memoization question; the two harness
 * tests for it are skipped with that reason stated.
 *
 * Run:  node dist/examples/demo-selfhost6.js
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

const selfhost = "../../selfhost/";
const moduleNames = ["tools", "lexer", "parser", "front", "codegen", "llvm"];
const moduleSources = new Map(
  moduleNames.map((n) => [
    n,
    readFileSync(new URL(`${selfhost}${n}.sn`, import.meta.url), "utf8"),
  ]),
);
const mainSource = readFileSync(new URL(`${selfhost}main.sn`, import.meta.url), "utf8");
const flatSource =
  [...moduleSources.values()].join("\n") +
  "\n" +
  mainSource
    .split("\n")
    .filter((l) => !moduleNames.some((n) => l === `${n}@~`))
    .join("\n");
const defCount = (text: string): number =>
  text.split("\n").filter((l) => /^#?[A-Za-z][A-Za-z0-9_]*\s*:/.test(l)).length;

console.log("--- program ---");
console.log("`demo61 — セルフホストのモジュール化: 入口は main.sn、撒きは @~、顔は #`");
for (const n of moduleNames) {
  console.log(`${n}.sn: ${defCount(moduleSources.get(n) as string)} 定義`);
}
console.log(`main.sn (接着部): ${defCount(mainSource)} 定義`);
console.log(`合計 ${defCount(flatSource)} 定義 (モノリスから fdiv / skipNl の2つを落とした)`);

/** Encode a package bundle the way the compiler's
 *  pkgs input states it. */
function encodeBundle(bundle: ReadonlyMap<string, string>): number[] {
  const codes: number[] = [];
  for (const [name, source] of bundle) {
    const nc = [...name].map((c) => c.codePointAt(0) as number);
    const sc = [...source].map((c) => c.codePointAt(0) as number);
    codes.push(nc.length, ...nc, sc.length, ...sc);
  }
  return codes;
}

/** Run a compiler module's `bytes` over a program
 *  text with the bundle and an optional .st text, in
 *  bootstrap-sized memory. Both compilers emit
 *  memory64, so the memory is grown with a BigInt page
 *  count. `cells` is where the src / pkgs / stText
 *  input records' addresses go: the TS compiler
 *  reports them for C1, and the emitted convention
 *  puts the k-th input at 8 + 8k for C2. */
function runBytesBig(
  module: object,
  cells: { src: number; pkgs: number; st: number },
  programText: string,
  bundle?: ReadonlyMap<string, string>,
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
  const put = (cell: number, codes: number[], at: number): void => {
    mem.setBigInt64(at, BigInt(codes.length), true);
    codes.forEach((code, i) => mem.setBigInt64(at + 8 * (i + 1), BigInt(code), true));
    mem.setBigInt64(cell, BigInt(at), true);
  };
  const codesOf = (text: string): number[] => [...text].map((c) => c.codePointAt(0) as number);
  put(cells.src, codesOf(programText), top - 1_000_000);
  put(cells.pkgs, encodeBundle(bundle ?? new Map()), top - 2_000_000);
  put(cells.st, codesOf(stText ?? ""), top - 3_000_000);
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

/** Instantiate a small emitted module and read the
 *  given exports with no arguments. */
function readAnswers(moduleBytes: Uint8Array, namesToRead: string[]): string {
  const instance = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes), {});
  (instance.exports as { memory: Memory }).memory.grow(64n);
  const exports2 = instance.exports as Record<string, PairExported>;
  return namesToRead
    .map((n) => {
      const [v, p] = (exports2[n] as PairExported)();
      return `${n} = ${p === 1 ? `${v}` : "!_"}`;
    })
    .join(", ");
}

console.log("--- bootstrap (C1 -> C2) ---");
const { header } = deriveHeader(flatSource);
header.set("src", { fn: false, input: { kind: "seq", elem: "int" } });
header.set("pkgs", { fn: false, input: { kind: "seq", elem: "int" } });
header.set("stText", { fn: false, input: { kind: "seq", elem: "int" } });
const compiled = compileProgram(mainSource, header, { imports: moduleSources });
const cellOf = (name: string): number =>
  (compiled.inputs.find((i) => i.name === name) as { cell: number }).cell;
const c1Cells = { src: cellOf("src"), pkgs: cellOf("pkgs"), st: cellOf("stText") };
console.log(
  `第1段 (TS コンパイラ): main.sn + 6モジュール → C1 ${compiled.wasm.length} バイト (skip ${compiled.skipped.length})`,
);
const c1Module = new WebAssembly.Module(compiled.wasm);
const c2 = runBytesBig(c1Module, c1Cells, mainSource, moduleSources);
console.log(`第2段 (C2): C1 がバンドルを撒いて自分自身をコンパイル → ${c2.length} バイト`);

const c2Module = new WebAssembly.Module(c2);
const c2Cells = { src: 8, pkgs: 16, st: 24 };
const spec = "../../selfhost/spec/";
const prog1 = readFileSync(new URL(`${spec}prog1.sn`, import.meta.url), "utf8");
console.log(`C2 が prog1.sn をコンパイル → ${readAnswers(runBytesBig(c2Module, c2Cells, prog1), ["x", "r"])}`);
const prog6 = readFileSync(new URL(`${spec}prog6.sn`, import.meta.url), "utf8");
const foo = readFileSync(new URL(`${spec}prog6-foo.sn`, import.meta.url), "utf8");
console.log(
  `C2 が prog6.sn をコンパイル (Foo バンドル) → ${readAnswers(runBytesBig(c2Module, c2Cells, prog6, new Map([["Foo", foo]])), ["r1", "r3", "r4"])}`,
);
console.log("照合 (C2 == C3): バンドル越しの自己コンパイルは pkgTab の再評価が壁になり保留中 (本文冒頭の注記参照)。C2 の生成とプログラムのコンパイルは上記の通り通っている");
