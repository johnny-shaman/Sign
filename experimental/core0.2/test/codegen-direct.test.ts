import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  emitLlvm, emitX64, type Pin,
} from "../src/codegen-direct.js";
import type { ForthProgram } from "../src/snir.js";

// Same cell as snir.test.ts, combined into one main so both
// code paths print their io and result:
//   emit (f [1 2 3]) + 10   -> io 6, result 16
//   h [[1 2] [3 4]]         -> 10 (list of lists, vessel cell)
//   7 + !_                  -> 7 (survival, open Cell dispatch)
// Pins close f and h; the survival ADD stays on the Cell path.
const prog: ForthProgram = {
  defs: new Map([
    ["f", [
      ["DUP"], ["TAIL"], ["EMPTY"], ["JZ", 6],
      ["HEAD"], ["RET"],
      ["DUP"], ["HEAD"], ["SWAP"], ["TAIL"], ["CALL", "f"],
      ["ADD"], ["RET"],
    ]],
    ["h", [
      ["DUP"], ["HEAD"], ["CALL", "f"],
      ["SWAP"], ["TAIL"], ["HEAD"], ["CALL", "f"], ["ADD"], ["RET"],
    ]],
  ]),
  words: [
    ["LIT", 1], ["LIT", 2], ["LIT", 3], ["LIST", 3],
    ["CALL", "f"], ["EMIT"], ["LIT", 10], ["ADD"], ["EMIT"], ["DROP"],
    ["LIT", 1], ["LIT", 2], ["LIST", 2],
    ["LIT", 3], ["LIT", 4], ["LIST", 2],
    ["LIST", 2], ["CALL", "h"], ["EMIT"], ["DROP"],
    ["LIT", 7], ["VOID"], ["ADD"], ["EMIT"], ["DROP"],
    ["LIT", 0], ["HALT"],
  ],
};

const pins = new Map<string, Pin>([
  ["f", { in: ["[Int ~Int]"], out: ["Int"] }],
  ["h", { in: ["[[Int]]"], out: ["Int"] }],
]);

// Bench cell: fib with SUB/LT/DROP vocabulary extension.
// iter k: k times fib(25), returns 0. fib(25) = 75025.
const fibProg: ForthProgram = {
  defs: new Map([
    ["fib", [
      ["DUP"], ["LIT", 2], ["LT"], ["JZ", 5], ["RET"],
      ["DUP"], ["LIT", 1], ["SUB"], ["CALL", "fib"],
      ["SWAP"], ["LIT", 2], ["SUB"], ["CALL", "fib"],
      ["ADD"], ["RET"],
    ]],
    ["iter", [
      ["DUP"], ["JZ", 9],
      ["LIT", 25], ["CALL", "fib"], ["DROP"],
      ["LIT", 1], ["SUB"], ["CALL", "iter"], ["RET"],
      ["DROP"], ["LIT", 0], ["RET"],
    ]],
  ]),
  words: [
    ["LIT", 20], ["CALL", "fib"], ["EMIT"], ["DROP"],
    ["LIT", 0], ["HALT"],
  ],
};
const fibPins = new Map<string, Pin>([
  ["fib", { in: ["Int"], out: ["Int"] }],
  ["iter", { in: ["Int"], out: ["Int"] }],
]);

function have(cmd: string): boolean {
  return spawnSync(cmd, ["--version"], { encoding: "utf8" }).status === 0;
}

function buildAndRun(
  p: ForthProgram, pn: Map<string, Pin>, dir: string, tag: string,
): { direct: string; llvm: string; directBytes: number; llvmBytes: number } {
  const x = emitX64(p, pn);
  const l = emitLlvm(p, pn);
  const sPath = join(dir, `${tag}.s`);
  const oPath = join(dir, `${tag}.o`);
  const xPath = join(dir, `${tag}-direct`);
  const llPath = join(dir, `${tag}.ll`);
  const lPath = join(dir, `${tag}-llvm`);
  writeFileSync(sPath, x.text);
  writeFileSync(llPath, l.text);
  let r = spawnSync("as", ["--64", "-o", oPath, sPath], { encoding: "utf8" });
  assert.equal(r.status, 0, `as: ${r.stderr}`);
  r = spawnSync("ld", ["-o", xPath, oPath], { encoding: "utf8" });
  assert.equal(r.status, 0, `ld: ${r.stderr}`);
  r = spawnSync("clang", ["-O2", llPath, "-o", lPath], { encoding: "utf8" });
  assert.equal(r.status, 0, `clang: ${r.stderr}`);
  const runX = spawnSync(xPath, [], { encoding: "utf8" });
  const runL = spawnSync(lPath, [], { encoding: "utf8" });
  assert.equal(runX.status, 0, `direct exit ${runX.status}`);
  assert.equal(runL.status, 0, `llvm exit ${runL.status}`);
  return {
    direct: runX.stdout,
    llvm: runL.stdout,
    directBytes: statSync(xPath).size,
    llvmBytes: statSync(lPath).size,
  };
}

test("codegen-direct: pins type the seat, open seat rides as Cell", () => {
  const x = emitX64(prog, pins);
  assert.ok(x.typedWords > 0, "pinned words on typed path");
  assert.ok(x.cellWords > 0, "survival ADD on Cell path");
  assert.deepEqual(x.open, []);
  // Without pins the same stream names its open seats instead
  // of silently asserting them.
  const open = emitX64(prog, new Map());
  assert.ok(open.open.some((s) => s.includes("CALL f unpinned")));
  assert.ok(open.open.some((s) => s.includes("consumes open cell")));
});

test("codegen-direct: x64 direct and LLVM agree on values", (t) => {
  if (!have("as") || !have("ld") || !have("clang")) {
    t.skip("as/ld/clang not available");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "sign-codegen-"));
  const r = buildAndRun(prog, pins, dir, "cell");
  assert.equal(r.direct, "6\n16\n10\n7\n");
  assert.equal(r.llvm, r.direct);
  console.log(
    `codegen-direct cell bytes: direct=${r.directBytes} llvm=${r.llvmBytes}`);

  const f = buildAndRun(fibProg, fibPins, dir, "fib");
  assert.equal(f.direct, "6765\n"); // fib(20)
  assert.equal(f.llvm, f.direct);
  console.log(
    `codegen-direct fib bytes: direct=${f.directBytes} llvm=${f.llvmBytes}`);
});
