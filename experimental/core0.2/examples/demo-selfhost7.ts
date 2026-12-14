/**
 * Demo: value definitions are shared — the
 * memoization parity port, and what it closed.
 *
 * A definition is a snapshot (a deep copy) at its
 * definition point, and a name must stay
 * substitutable by its content. Computing that
 * snapshot ONCE and sharing it preserves the meaning
 * exactly; re-evaluating a value definition at every
 * reference was the deviation. The TypeScript
 * emitter has memoized value definitions all along —
 * this piece brings the mini codegen in compiler.sn
 * (now selfhost/codegen.sn) up to parity with it,
 * along the deliberately simple first line: value
 * definitions are shared, functions are not inlined.
 *
 * In the emitted module, each arity-0 definition
 * gets a wrapper at its own function index and a raw
 * twin after all the definitions (the helpers move
 * behind the twins). The wrapper checks a 16-byte
 * cell in the static area — [value, present, done],
 * laid out after the input cells — and on first use
 * calls the twin, stores the pair, and answers from
 * the cell ever after. The mini runtime never frees,
 * so a stored snapshot simply stands: no dirty or
 * depth machinery (the TS side needs $memoDirty only
 * because its runtime reclaims segments). The TS
 * exclusions map like this: functions (arity > 0)
 * are never wrapped; inputs are not definitions, so
 * they cannot be wrapped; and `#`-taint is vacuous —
 * the mini slice's trees have no output operation.
 * Cells are assigned only while they fit below the
 * heap at 65536.
 *
 * What it closed: `pkgTab`, the decoded package
 * bundle, is now decoded once per instance instead
 * of once per reference (the front end references it
 * once per segment — at the modular bundle's scale
 * that was >100 GiB of cumulative allocation, and
 * C2 died inside stage 1). Below, C2's stage 1 over
 * its own modular source and bundle completes, at a
 * heap high-water of about 3.98 GiB.
 *
 * One honest remainder: the full bytes() self-
 * compile still has to hold stage 1's ~3.98 GiB and
 * the code generator's ~2 GiB in the same never-
 * freeing heap, which is over this sandbox's 6 GiB
 * of shared memory (the run traps cleanly at 4 and
 * 5 GiB memory bounds, and is host-killed at 8 GiB).
 * So the C2 == C3 byte comparison itself is not
 * shown here; the two harness fixpoint tests carry
 * it, skipped with this reason stated, for a host
 * with more room.
 *
 * Run:  node dist/examples/demo-selfhost7.js
 */

import { readFileSync } from "node:fs";

import { compileProgram } from "../src/compile.js";
import { deriveHeader } from "../src/types.js";

/** The WebAssembly global and its instance/module
 *  shapes, declared locally (the project's lib set
 *  does not carry them; Node has them). */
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

/** The number of functions in a module's function
 *  section: definitions (wrappers), then the raw
 *  twins of the shared value definitions, then the
 *  five helpers. */
function functionCount(bytes: Uint8Array): number {
  let i = 8;
  const uleb = (): number => {
    let v = 0;
    let s = 0;
    for (;;) {
      const b = bytes[i] as number;
      i += 1;
      v += (b & 0x7f) * 2 ** s;
      if ((b & 0x80) === 0) return v;
      s += 7;
    }
  };
  while (i < bytes.length) {
    const id = bytes[i] as number;
    i += 1;
    const size = uleb();
    if (id === 3) return uleb();
    i += size;
  }
  return -1;
}

console.log("--- program ---");
console.log("`demo62 — 値定義は一度だけ計算して共有する: mini 発行系へのメモ化 parity 移植`");
const totalDefs = defCount(flatSource);
console.log(`モジュール化されたコンパイラ: ${totalDefs} 定義 (tools/lexer/parser/front/codegen/llvm + main.sn の接着部)`);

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

/** Lay the three inputs into a fresh instance's
 *  generously grown memory and return the instance
 *  and its memory view. */
function layInputs(
  module: object,
  cells: { src: number; pkgs: number; st: number },
  programText: string,
  bundle?: ReadonlyMap<string, string>,
  stText?: string,
): { instance: { exports: Record<string, unknown> }; mem: DataView; top: number } {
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
  return { instance: instance as { exports: Record<string, unknown> }, mem, top };
}

/** Run a compiler module's `bytes` over a program
 *  text with the bundle and an optional .st text. */
function runBytesBig(
  module: object,
  cells: { src: number; pkgs: number; st: number },
  programText: string,
  bundle?: ReadonlyMap<string, string>,
  stText?: string,
): Uint8Array {
  const { instance, mem } = layInputs(module, cells, programText, bundle, stText);
  const bytesFn = (instance.exports as Record<string, PairExported>)["bytes"] as PairExported;
  const [addr, present] = bytesFn();
  if (present !== 1) throw new Error("the compiler answered !_");
  const len = Number(mem.getBigInt64(Number(addr), true));
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = Number(mem.getBigInt64(Number(addr) + 8 * (i + 1), true));
  }
  return bytes;
}

/** Run a compiler module's `stage1` export over its
 *  own source and bundle: read back the definition
 *  count from the stage-1 result record and the heap
 *  high-water (the highest non-zero word below the
 *  input records). */
function runStage1Big(
  module: object,
  cells: { src: number; pkgs: number; st: number },
  programText: string,
  bundle?: ReadonlyMap<string, string>,
): { defs: number; highWaterGiB: string } {
  const { instance, mem, top } = layInputs(module, cells, programText, bundle);
  const stage1Fn = (instance.exports as Record<string, PairExported>)["stage1"] as PairExported;
  const [addr, present] = stage1Fn();
  if (present !== 1) throw new Error("stage1 answered !_");
  const elem = (rec: number, i: number): number => Number(mem.getBigInt64(rec + 8 * (i + 1), true));
  // stage1's value is [pp, tab, 0]; pp is
  // [defs, sig, pats, marks]; defs is a cons chain of
  // [head, tail] records ending at 0.
  let cell = elem(elem(Number(addr), 0), 0);
  let defs = 0;
  while (cell !== 0 && defs < 100000) {
    defs += 1;
    cell = elem(cell, 1);
  }
  let hw = 0;
  for (let a = top - 4_000_000; a > 0; a -= 65536) {
    if (mem.getBigUint64(a, true) !== 0n) {
      hw = a;
      break;
    }
  }
  return { defs, highWaterGiB: (hw / 2 ** 30).toFixed(2) };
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
const fns = functionCount(c2);
console.log(
  `第2段 (C2): ${c2.length} バイト、関数 ${fns} 個 = 定義 ${totalDefs} (包み) + 生の双子 ${fns - totalDefs - 5} (共有される値定義) + ヘルパ 5`,
);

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

console.log("--- stage 1 over itself (the pkgTab wall, closed) ---");
const s1 = runStage1Big(c2Module, c2Cells, mainSource, moduleSources);
console.log(
  `C2 の stage1 が自分自身 (main.sn + バンドル) を読み終えた: 定義 ${s1.defs}、ヒープ最高水位 約 ${s1.highWaterGiB} GiB (pkgTab は1回だけ復号される。前は再評価の累計が 100 GiB を超えて stage1 の中で死んでいた)`,
);
console.log(
  "照合 (C2 == C3): bytes の自己コンパイルは stage1 (約 3.98 GiB) と codegen (約 2 GiB) を同じ解放しないヒープに抱えるため、この sandbox の 6 GiB を超える。テスト側の fixpoint 2件はその理由を明記して skip 中 (広いホストで外す)",
);
