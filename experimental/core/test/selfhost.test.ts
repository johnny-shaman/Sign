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
type BareExported = (...args: bigint[]) => bigint;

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
 *  sequence record laid high in freshly grown memory —
 *  the module's heap grows up from page 1 without a
 *  bound of its own, and compiling even a small program
 *  allocates past a page or two, so the record sits
 *  clear of its reach), call its `bytes` export, and
 *  read the emitted byte sequence back out of its
 *  memory. */
function runSignCompiler(programText: string): Uint8Array {
  const { module, srcCell: cell } = compileTheCompiler();
  const instance = new WebAssembly.Instance(module, {});
  const memory = (instance.exports as { memory: WebAssemblyMemory }).memory;
  memory.grow(64);
  const mem = new DataView(memory.buffer);
  const recAddr = 4_000_000;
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
 *  The emitted module's exports answer a bare i64; the
 *  TS module's answer a (value, present) pair, unwrapped
 *  here. Function exports are applied to sample args. */
function checkProgram(
  file: string,
  samples: Readonly<Record<string, readonly bigint[]>>,
  expected: Readonly<Record<string, bigint>>,
): void {
  const programText = readFileSync(new URL(`../../selfhost/spec/${file}`, import.meta.url), "utf8");
  const emitted = runSignCompiler(programText);
  const emittedInst = new WebAssembly.Instance(new WebAssembly.Module(emitted), {});
  const emittedExports = emittedInst.exports as Record<string, BareExported>;
  const ts = compileProgram(programText);
  const tsInst = new WebAssembly.Instance(new WebAssembly.Module(ts.wasm), {});
  const tsExports = tsInst.exports as Record<string, PairExported>;
  for (const [name, want] of Object.entries(expected)) {
    const args = samples[name] ?? [];
    const bare = emittedExports[name];
    assert.ok(bare !== undefined, `emitted module has no export ${name}`);
    assert.equal(bare(...args), want, `${file}: emitted ${name}(${args.join(", ")})`);
    const pair = tsExports[name];
    assert.ok(pair !== undefined, `TS module has no export ${name}`);
    const [value, present] = pair(...args);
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

test("self-hosting stage 2: a program with no definitions compiles to the bare module header", () => {
  // The text handed in is a lone newline: a truly empty
  // text cannot be handed in at all — an empty sequence
  // is !_ in Sign, so the src input would be void and
  // the lexer would never start. A newline-only program
  // has no definitions and exercises the same path.
  const emitted = runSignCompiler("\n");
  assert.deepEqual([...emitted], [0, 97, 115, 109, 1, 0, 0, 0]);
});
