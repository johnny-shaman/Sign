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

// A real .sn program, no hand-written word stream:
// fib (scalar seat, & / | guards), f (pattern seat, block
// branch), h (list of lists through a pattern seat).
const SN = [
  "fib : n ? (n < 2 & n) | (fib (n - 1)) + (fib (n - 2))",
  "f : [x ~xs] ?",
  "\txs ' 0: x + (f xs)",
  "\tx",
  "h : [r ~rs] ? (f r) + (f (rs ' 0))",
  "main : (fib 15) + (h [[1 2 3] [4 5]])",
].join("\n");
const ST = "fib 10 == 55\nfib 0 == 0\nf [1 2 3] == 6\nf [4] == 4";

test("snir-emit: tree -> SNIR -> interpreter, direct ELF, LLVM agree", () => {
  const st = runStTest(SN, ST);
  const { pins } = snirPinsFromSt(st.pins);
  const { prog, open } = emitSnir(SN, new Set(pins.keys()), { preevaluate: false });
  assert.deepEqual(open, []);
  const io = { log: [] as number[] };
  runForth(prog, io);
  assert.deepEqual(io.log, [625]); // fib 15 = 610, h = 6 + 9

  // The scalar pin fib: Int -> Int has no asserted-mouth
  // surface in compileProgram, but the CALL word asserts it.
  assert.deepEqual(pins.get("fib"), { in: ["Int"], out: ["Int"] });
  assert.deepEqual(pins.get("f"), { in: ["[Int ~Int]"], out: ["Int"] });

  const x = emitX64(prog, pins);
  assert.ok(!x.open.some((o) => o.startsWith("fib:")), x.open.join("; "));
  assert.ok(x.typedWords > 0);

  const dir = mkdtempSync(join(tmpdir(), "snir-emit-"));
  const elfPath = join(dir, "cell-elf");
  const elf = assembleElfX64(x.text);
  assert.deepEqual([...elf.slice(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  writeFileSync(elfPath, elf);
  chmodSync(elfPath, 0o755);
  const runElf = spawnSync(elfPath, [], { encoding: "utf8" });
  assert.equal(runElf.status, 0, `elf exit ${runElf.status}`);
  assert.equal(runElf.stdout, "625\n");

  if (spawnSync("clang", ["--version"], { encoding: "utf8" }).status === 0) {
    const llPath = join(dir, "cell.ll");
    const lPath = join(dir, "cell-llvm");
    writeFileSync(llPath, emitLlvm(prog, pins).text);
    const cc = spawnSync("clang", ["-O2", llPath, "-o", lPath],
      { encoding: "utf8" });
    assert.equal(cc.status, 0, `clang: ${cc.stderr}`);
    const runL = spawnSync(lPath, [], { encoding: "utf8" });
    assert.equal(runL.stdout, "625\n");
  }
});

test("st: assert grain is per name; a failing proposition blocks only its head", () => {
  const sn = [
    "f : [x ~xs] ?",
    "\txs ' 0: x + (f xs)",
    "\tx",
    "g : [y ~ys] ?",
    "\tys ' 0: y + (g ys)",
    "\ty",
  ].join("\n");
  // f has a failing proposition; g's propositions all hold.
  const r = runStTest(sn, "f [4] == 4\nf [1 2] == 99\ng [1 2] == 3\ng [4] == 4");
  assert.equal(r.pins.find((p) => p.name === "g")?.asserted, true);
  assert.equal(r.pins.find((p) => p.name === "f")?.asserted, false);
  const { pins, open } = snirPinsFromSt(r.pins);
  assert.ok(pins.has("g"));
  assert.ok(open.some((o) => o.startsWith("g:")) === false);
});

test("snir-emit: unsupported shapes are named open, never silent", () => {
  const { open } = emitSnir("main : 0x10");
  assert.ok(open.some((o) => o.includes("literal 0x10")), open.join("; "));
  const elf = (): Uint8Array => assembleElfX64(
    "\t.text\n\t.globl _start\n_start:\n\tfrobnicate %rax\n");
  assert.throws(elf, /unsupported instruction frobnicate/u);
});

test("preeval: beforehand interpreter answer becomes literal words", () => {
  // 2026-12-24 ruling: an answer the interpreter produces
  // beforehand may be used. [+] [1 ~ 28]~ and fib are the
  // bench shapes; the runtime stream carries only the answer.
  for (const [src, answer, log] of [
    ["main : [+] [1 ~ 28]~", "406", [406]],
    ["fib : n ? (n < 2 & n) | (fib (n - 1)) + (fib (n - 2))\nmain : fib 10",
      "55", [55]],
    ["main : `hi`", "`hi`", ["hi"]],
  ] as const) {
    const r = emitSnir(src);
    assert.deepEqual(r.preevaluated, [{ name: "main", answer }], src);
    assert.deepEqual(r.preevalOpen, [], src);
    assert.deepEqual(r.open, [], src);
    const io = { log: [] as (number | string)[] };
    runForth(r.prog, io);
    assert.deepEqual(io.log, [...log], src);
  }
  const range = emitSnir("main : [+] [1 ~ 28]~");
  assert.deepEqual(range.prog.defs.get("main"), [["LIT", 406], ["RET"]]);
  // Turning it off keeps the runtime computation in the stream.
  const off = emitSnir("main : [+] [1 ~ 28]~", new Set(),
    { preevaluate: false });
  assert.deepEqual(off.preevaluated, []);
  assert.ok((off.prog.defs.get("main")?.length ?? 0) > 2);
});

test("preeval: boundary answers decline by name, never erased", () => {
  for (const [src, reason] of [
    ["main : say 42", "unknown name say"],
    ["main : 0x10", "address literal 0x10"],
    ["inc : x ? x + 1\nmain : (@$inc) 5", "@ mark"],
    ["main : [1 ~ 5]", "range answer is not baked"],
  ] as const) {
    const r = emitSnir(src);
    assert.deepEqual(r.preevaluated, [], src);
    assert.ok(r.preevalOpen.some((o) => o.includes(reason)),
      `${src}: ${r.preevalOpen.join("; ")}`);
  }
  // A work budget too small for the answer is not an answer:
  // the runtime stream stands.
  const starved = emitSnir(
    "fib : n ? (n < 2 & n) | (fib (n - 1)) + (fib (n - 2))\nmain : fib 20",
    new Set(), { preevaluate: { workLimit: 10 } });
  assert.deepEqual(starved.preevaluated, []);
  assert.ok(starved.preevalOpen.some((o) => o.includes("resource-work")),
    starved.preevalOpen.join("; "));
});
