import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
const { translateWasm } = await import(join(process.cwd(), "bin/wasm2llvm.mjs"));

// Minimal mini-convention module: one pair-returning def r = 42,
// one memory64, globals heap/delay, export r.
function tinyModule(): Uint8Array {
  const sec = (id: number, body: number[]) => [id, body.length, ...body];
  const bytes = [
    0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...sec(1, [1, 0x60, 0, 2, 0x7e, 0x7f]),
    ...sec(3, [1, 0]),
    ...sec(5, [1, 4, 4]),
    ...sec(6, [2, 0x7e, 1, 0x42, 0x80, 0x80, 0x04, 0x0b, 0x7e, 1, 0x42, 0x80, 0x80, 0x80, 0x80, 0x20, 0x0b]),
    ...sec(7, [1, 1, 0x72, 0, 0]),
    ...sec(10, [1, 6, 0, 0x42, 42, 0x41, 1, 0x0b]),
  ];
  return new Uint8Array(bytes);
}

test("wasm2llvm translates pair def and export wrapper", () => {
  const ir = translateWasm(tinyModule(), [8, 16, 24], 24n << 30n);
  assert.match(ir, /define %pair @f0\(/);
  assert.match(ir, /define %pair @sign_exp_r\(\)/);
  assert.match(ir, /@g1 = internal global i64 25769803776/);
  assert.match(ir, /ret %pair/);
});

test("wasm2llvm refuses non-wasm loudly", () => {
  assert.throws(() => translateWasm(new Uint8Array([1, 2, 3])), /refused/);
});
