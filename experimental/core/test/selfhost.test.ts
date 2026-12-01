import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { compileProgram } from "../src/compile.js";
import { deriveHeader } from "../src/types.js";

/** The WebAssembly global, declared locally: the project's
 *  lib set (ES2022 only) does not carry it, and the tests
 *  run under Node, where it exists. */
declare const WebAssembly: {
  Module: new (bytes: Uint8Array) => object;
  Instance: new (
    module: object,
    imports: Record<string, never>,
  ) => { readonly exports: Record<string, unknown> };
};

type PairExported = (...args: bigint[]) => [bigint, number];

const compilerSource = readFileSync(
  new URL("../../selfhost/compiler.sn", import.meta.url),
  "utf8",
);

/** Compile compiler.sn once with the TS compiler. Its one
 *  input is `src`, the source text of the program to
 *  compile, handed in as a sequence of characters: the
 *  header states that shape (the generator leaves an
 *  input's shape open, so the .st line is written here,
 *  the way a beside-the-source .st would state it). */
let compilerModule: object | undefined;
let srcCell = 0;
function compileTheCompiler(): { module: object; srcCell: number } {
  if (compilerModule !== undefined) return { module: compilerModule, srcCell };
  const { header } = deriveHeader(compilerSource);
  header.set("src", { fn: false, input: { kind: "seq", elem: "int" } });
  const result = compileProgram(compilerSource, header);
  assert.ok(
    result.compiled.includes("bytes"),
    `compiler.sn's bytes did not compile (skipped: ${result.skipped
      .map((s) => s.name)
      .join(", ")})`,
  );
  const src = result.inputs.find((i) => i.name === "src");
  assert.ok(src !== undefined, "compiler.sn has no src input");
  srcCell = src.cell;
  compilerModule = new WebAssembly.Module(result.wasm);
  return { module: compilerModule, srcCell };
}

/** Run the Sign-written compiler over a program text:
 *  hand the text in through the src input's cell (a
 *  sequence record laid near the top of generously
 *  grown memory — the module's heap grows up from the
 *  statics without a bound of its own, and the stage-3
 *  code generator's accumulator copying allocates
 *  megabytes even for a small program, so the record
 *  sits clear of its reach), call its `bytes` export,
 *  and read the emitted byte sequence back out of its
 *  memory. */
function runSignCompiler(programText: string): Uint8Array {
  const { module, srcCell: cell } = compileTheCompiler();
  const instance = new WebAssembly.Instance(module, {});
  const memory = (instance.exports as { memory: WebAssemblyMemory }).memory;
  memory.grow(16384);
  const mem = new DataView(memory.buffer);
  const recAddr = 16384 * 65536 - 1_000_000;
  const codes = [...programText].map((c) => c.codePointAt(0) as number);
  mem.setBigInt64(recAddr, BigInt(codes.length), true);
  codes.forEach((code, i) => mem.setBigInt64(recAddr + 8 * (i + 1), BigInt(code), true));
  mem.setBigInt64(cell, BigInt(recAddr), true);
  const bytesFn = (instance.exports as Record<string, PairExported>)["bytes"];
  assert.ok(bytesFn !== undefined, "no bytes export");
  const [addr, present] = bytesFn();
  assert.equal(present, 1, "the Sign-written compiler answered !_");
  const out = new DataView(memory.buffer);
  const len = Number(out.getBigInt64(Number(addr), true));
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = Number(out.getBigInt64(Number(addr) + 8 * (i + 1), true));
  }
  return bytes;
}

interface WebAssemblyMemory {
  readonly buffer: ArrayBuffer;
  grow: (pages: number) => number;
}

/** Compile a spec program with BOTH compilers — the
 *  Sign-written one (through runSignCompiler) and the TS
 *  one — and check that every export answers the same.
 *  Both modules' exports answer a (value, present) pair
 *  (the Sign-written compiler's output convention grew
 *  to match in stage 3). The emitted module's heap starts
 *  at address 65536, past its single declared page, so
 *  its memory is grown before any export runs. Function
 *  exports are applied to sample args. */
function checkProgram(
  file: string,
  samples: Readonly<Record<string, readonly bigint[]>>,
  expected: Readonly<Record<string, bigint>>,
): void {
  const programText = readFileSync(new URL(`../../selfhost/spec/${file}`, import.meta.url), "utf8");
  const emitted = runSignCompiler(programText);
  const emittedInst = new WebAssembly.Instance(new WebAssembly.Module(emitted), {});
  const emittedMemory = (emittedInst.exports as { memory?: WebAssemblyMemory }).memory;
  assert.ok(emittedMemory !== undefined, "emitted module has no memory export");
  emittedMemory.grow(64);
  const emittedExports = emittedInst.exports as Record<string, PairExported>;
  const ts = compileProgram(programText);
  const tsInst = new WebAssembly.Instance(new WebAssembly.Module(ts.wasm), {});
  const tsExports = tsInst.exports as Record<string, PairExported>;
  for (const [name, want] of Object.entries(expected)) {
    const args = samples[name] ?? [];
    const pair = emittedExports[name];
    assert.ok(pair !== undefined, `emitted module has no export ${name}`);
    const [eValue, ePresent] = pair(...args);
    assert.equal(ePresent, 1, `${file}: emitted ${name} answered !_`);
    assert.equal(eValue, want, `${file}: emitted ${name}(${args.join(", ")})`);
    const tsPair = tsExports[name];
    assert.ok(tsPair !== undefined, `TS module has no export ${name}`);
    const [value, present] = tsPair(...args);
    assert.equal(present, 1, `${file}: TS ${name} answered !_`);
    assert.equal(value, want, `${file}: TS ${name}(${args.join(", ")})`);
  }
}

test("self-hosting stage 2: the Sign-written compiler compiles prog1 (value defs, a function def, a call)", () => {
  checkProgram("prog1.sn", { f: [3n, 4n] }, { x: 46n, y: 92n, f: 7n, r: 138n });
});

test("self-hosting stage 2: prog2 (parentheses, precedence, a one-mouth call)", () => {
  checkProgram("prog2.sn", { g: [5n] }, { g: 25n, s: 55n, t: 25n });
});

test("self-hosting stage 2: prog3 (nested calls on both sides)", () => {
  checkProgram(
    "prog3.sn",
    { add: [10n, 20n], mul: [6n, 7n] },
    { add: 30n, mul: 42n, r: 15n, q: 45n },
  );
});

test("self-hosting stage 3: prog4 (gets, slices, comparisons, blocks, patterns)", () => {
  checkProgram(
    "prog4.sn",
    { lt: [3n, 5n], mx: [2n, 7n] },
    {
      g: 30n, c: 60n, o1: 50n, b1: 90n, s1: 10n, s2: 90n,
      lt: 1n, mx: 7n, c1: 1n, c2: 0n, c3: 7n, c4: 7n, n1: 109n,
    },
  );
});

test("self-hosting stage 3: prog5 (constructs, products, & |, branch fall-through)", () => {
  checkProgram(
    "prog5.sn",
    { fb: [1n] },
    { n1: 5n, n2: 7n, n3: 3n, u1: 10n, a1: 7n, a2: 7n, fb: 42n, f1: 42n, f2: 42n, ng: -5n, md: 1n },
  );
});

test("self-hosting stage 2: a program with no definitions compiles to the bare module header", () => {
  // The text handed in is a lone newline: a truly empty
  // text cannot be handed in at all — an empty sequence
  // is !_ in Sign, so the src input would be void and
  // the lexer would never start. A newline-only program
  // has no definitions and exercises the same path.
  const emitted = runSignCompiler("\n");
  assert.deepEqual([...emitted], [0, 97, 115, 109, 1, 0, 0, 0]);
});

/** Run a compiler module's `bytes` over a program text
 *  with room for a full bootstrap: the module's heap
 *  grows up from the statics without a bound of its own,
 *  and compiling compiler.sn itself allocates gigabytes,
 *  so memory is grown to the i32 ceiling and the input
 *  record sits a megabyte below the top. `cell` is the
 *  address of the cell the caller must write the input
 *  record's address into (the TS compiler reports it in
 *  its inputs; the Sign-written compiler's convention is
 *  8 + 8k for the k-th input, and src is its only one). */
function runBytesBig(
  module: object,
  cell: number,
  programText: string,
): Uint8Array {
  const instance = new WebAssembly.Instance(module, {});
  const memory = (instance.exports as { memory: WebAssemblyMemory }).memory;
  memory.grow(65535);
  const mem = new DataView(memory.buffer);
  const recAddr = memory.buffer.byteLength - 1_000_000;
  const codes = [...programText].map((c) => c.codePointAt(0) as number);
  mem.setBigInt64(recAddr, BigInt(codes.length), true);
  codes.forEach((code, i) => mem.setBigInt64(recAddr + 8 * (i + 1), BigInt(code), true));
  mem.setBigInt64(cell, BigInt(recAddr), true);
  const bytesFn = (instance.exports as Record<string, PairExported>)["bytes"];
  assert.ok(bytesFn !== undefined, "no bytes export");
  const [addr, present] = bytesFn();
  assert.equal(present, 1, "the compiler answered !_ for its own source");
  const out = new DataView(memory.buffer);
  const len = Number(out.getBigInt64(Number(addr), true));
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = Number(out.getBigInt64(Number(addr) + 8 * (i + 1), true));
  }
  return bytes;
}

test("self-hosting stage 3: bootstrap fixpoint — the Sign-written compiler compiles itself, byte for byte", () => {
  const { module, srcCell } = compileTheCompiler();
  // C2: the TS compiler's compilation of compiler.sn,
  // itself compiled by that compiler over its own source.
  const c2 = runBytesBig(module, srcCell, compilerSource);
  const c2Module = new WebAssembly.Module(c2);
  // C3: C2 compiled over the same source. Its src input
  // cell sits at 8 + 8*0 by the emitted convention.
  const c3 = runBytesBig(c2Module, 8, compilerSource);
  assert.deepEqual(c3, c2, "stage-3 output differs from stage-2 (no fixpoint)");
  // And C2's own output answers a spec program correctly.
  const prog1 = readFileSync(new URL("../../selfhost/spec/prog1.sn", import.meta.url), "utf8");
  const emitted = runBytesBig(c2Module, 8, prog1);
  const inst = new WebAssembly.Instance(new WebAssembly.Module(emitted), {});
  const emittedMemory = (inst.exports as { memory: WebAssemblyMemory }).memory;
  emittedMemory.grow(64);
  const exports2 = inst.exports as Record<string, PairExported>;
  const xFn = exports2["x"];
  const rFn = exports2["r"];
  assert.ok(xFn !== undefined && rFn !== undefined, "C2's prog1 module lacks x/r");
  assert.deepEqual(xFn(), [46n, 1]);
  assert.deepEqual(rFn(), [138n, 1]);
});
