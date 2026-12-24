import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { emitLlvm, emitX64 } from "../src/codegen-direct.js";
import { assembleElfX64 } from "../src/elf-x64.js";
import { runForth } from "../src/snir.js";
import { emitSnir, snirPinsFromSt } from "../src/snir-emit.js";
import { runStTest } from "../src/sttest.js";

// Subset extension cells (2026-12-24): string/char, float,
// range, structure. Each program is a real .sn source; the
// value must agree across runForth, direct ELF, and LLVM.
// EMIT of a Float is fixed 6 decimals on both native paths
// (the named device format); runForth logs the number.
const CELLS: [string, string, (number | string)[], string][] = [
  ["float", "main : 1.5 + 2.25", [3.75], "3.750000\n"],
  ["float-mix-div", "main : 7.0 / 2", [3.5], "3.500000\n"],
  ["float-witness", "main : (1.5 < 2) + 10", [11.5], "11.500000\n"],
  // Surviving-side law for every arithmetic op (V5).
  ["survival", "main : (7 - !_) + (7 * !_) + (7 / !_)", [21], "21\n"],
  ["string-get", "s : `hello`\nmain : s ' 1", ["e"], "e\n"],
  ["string-slice", "s : `hello`\nmain : s ' [1 ~ 3]", ["ell"], "ell\n"],
  ["char-arith", "main : \\a + 1", ["b"], "b\n"],
  ["deep-eq-str", "main : (`ab` == [\\a \\b]) ' 1", ["b"], "b\n"],
  ["range-get", "main : (1 ~ 5) ' 2", [3], "3\n"],
  ["range-step", "main : (1 ~* 2 ~ 256) ' 3", [8], "8\n"],
  ["slice-get", "main : ([10 20 30 40] ' [1 ~ 2]) ' 1", [30], "30\n"],
  ["struct", "pt :\n\tx : 3\n\ty : x + 1\nmain : (pt ' y) + (pt ' 0)",
    [7], "7\n"],
  // A pattern seat receives a structure by field name, even
  // when the written field order differs.
  ["struct-pattern",
    "pt :\n\ty : 4\n\tx : 3\nf : [x y] ? x * 10 + y\nmain : f pt",
    [34], "34\n"],
  ["struct-slice", "pt :\n\tx : 3\n\ty : 4\nmain : (pt ' [1 ~ 1]) ' y",
    [4], "4\n"],
  ["pattern-range", "f : [x ~xs] ? x + (xs ' 0)\nmain : f (1 ~ 5)",
    [3], "3\n"],
  ["eq-identity", "main : ([1 2] = [1 2]) | 9", [9], "9\n"],
  ["unicode", "main : `あいう` ' 1", ["い"], "い\n"],
];

test("snir-subset: string/float/range/struct agree on all paths", (t) => {
  const haveClang =
    spawnSync("clang", ["--version"], { encoding: "utf8" }).status === 0;
  const dir = mkdtempSync(join(tmpdir(), "snir-subset-"));
  for (const [name, src, log, stdout] of CELLS) {
    const { prog, open } = emitSnir(src);
    assert.deepEqual(open, [], `${name}: ${open.join("; ")}`);
    const io = { log: [] as (number | string)[] };
    runForth(prog, io);
    assert.deepEqual(io.log, log, `${name} runForth`);

    const elfPath = join(dir, `${name}-elf`);
    writeFileSync(elfPath, assembleElfX64(emitX64(prog, new Map()).text));
    chmodSync(elfPath, 0o755);
    const runElf = spawnSync(elfPath, [], { encoding: "utf8" });
    assert.equal(runElf.status, 0, `${name} elf exit ${runElf.status}`);
    assert.equal(runElf.stdout, stdout, `${name} elf stdout`);

    if (haveClang) {
      const llPath = join(dir, `${name}.ll`);
      const lPath = join(dir, `${name}-llvm`);
      writeFileSync(llPath, emitLlvm(prog, new Map()).text);
      const cc = spawnSync("clang", ["-O2", llPath, "-o", lPath],
        { encoding: "utf8" });
      assert.equal(cc.status, 0, `${name} clang: ${cc.stderr}`);
      const runL = spawnSync(lPath, [], { encoding: "utf8" });
      assert.equal(runL.stdout, stdout, `${name} llvm stdout`);
    }
  }
  if (!haveClang) t.diagnostic("clang not available; LLVM path skipped");
});

test("snir-subset: Float and Str pins assert as CALL stack effects", () => {
  const sn = "f : x ? x * 2.0\ng : s ? s ' 0\nmain : f 1.5";
  const st = runStTest(sn, "f 1.5 == 3.0\nf 0.5 == 1.0\ng `ab` == \\a\ng `xy` == \\x");
  const { pins, open } = snirPinsFromSt(st.pins);
  assert.deepEqual(pins.get("f"), { in: ["Float"], out: ["Float"] });
  assert.deepEqual(pins.get("g"), { in: ["Str"], out: ["Char"] });
  assert.deepEqual(open, []);
  const { prog } = emitSnir(sn);
  const x = emitX64(prog, pins);
  assert.ok(!x.open.some((o) => o.startsWith("f:")), x.open.join("; "));
  assert.ok(!x.open.some((o) => o.startsWith("g:")), x.open.join("; "));
  assert.ok(x.typedWords > 0, "pinned Float MUL on the typed SSE path");
});

test("snir-subset: outside forms stay named open", () => {
  assert.ok(emitSnir("main : 1 % 2").open
    .some((o) => o.includes("operator %")));
  // Partial application closed in the capture slice: the
  // leftover mouth is a function value, no open form.
  assert.deepEqual(emitSnir("f : x y ? x + y\nmain : (f 1) 2").open, []);
  assert.ok(emitSnir("pt :\n\ty : x + 1\n\tx : 3\nmain : pt ' y").open
    .some((o) => o.includes("forward/cyclic field")));
  // Char beside Int has no order reading: the kernel answers
  // !_ (witness falls through), and the seat is named open.
  const { prog } = emitSnir("main : (\\a < 98) | 9");
  const io = { log: [] as (number | string)[] };
  runForth(prog, io);
  assert.deepEqual(io.log, [9]);
  assert.ok(emitX64(prog, new Map()).open
    .some((o) => o.includes("order over Char and Int")));
});
