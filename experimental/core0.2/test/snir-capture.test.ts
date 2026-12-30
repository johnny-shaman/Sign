import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { emitLlvm, emitX64 } from "../src/codegen-direct.js";
import { assembleElfX64 } from "../src/elf-x64.js";
import { runForth } from "../src/snir.js";
import { emitSnir } from "../src/snir-emit.js";

// Capture slice cells (2026-12-24): $ address / @ force,
// capture, partial and over-application, function values,
// point-free forms, and composition. Each program is a real
// .sn source read against evaluate.ts; the value must agree
// across runForth, direct ELF, and LLVM/clang. A fifth field
// names the one open form the cell is allowed to carry.
const CELLS: [string, string, (number | string)[], string,
  (string | undefined)?][] = [
  ["partial", "add : x y ? x + y\ng : add 3\nmain : g 4", [7], "7\n"],
  ["partial-bracket", "main : ([x y ? x + y] 3) 4", [7], "7\n"],
  ["over", "add : x y ? x + y\nmain : (add 3 4 5) ' 1", [5], "5\n"],
  ["surplus-row", "inc : x ? x + 1\nmain : (inc 5 6) ' 1", [6], "6\n"],
  ["spread", "add : x y ? x + y\nmain : add [3 4]", [7], "7\n"],
  ["spread-one", "add : x y ? x + y\nmain : add [3] 4", [7], "7\n"],
  ["name-whole",
    "f : x y ? (x ' 0) + y\nvs : [3 4]\nmain : (f vs) 10", [13], "13\n"],
  ["pattern", "f : [x y] ? x + y\nmain : f 3 4", [7], "7\n"],
  ["seats", "f : x [a b] ? x + a + b\nmain : f 1 [2 3]", [6], "6\n"],
  // param-bracket-ref-mismatch (2026-12-30 ruling):
  // tight brackets are two reference seats, first
  // element each, on every route.
  ["seats-tight-refs", "f : [x][y] ? x + y\nmain : f[30 99][12 88]", [42], "42\n"],
  ["capture", "mk : n ? [x ? x + n]\nmain : (mk 10) 5", [15], "15\n"],
  // Capture through a list/structure cell rides a dynamic
  // seat: the $/@ A/B ruling is pending, so the seat is
  // named open in annotation, never silently typed.
  ["capture-list", "mk : n ? [x ? x + (n ' 0)]\nmain : (mk [10 20]) 5",
    [15], "15\n"],
  ["capture-struct",
    "pt :\n\ta : 10\nmk : n ? [x ? x + (n ' a)]\nmain : (mk pt) 5",
    [15], "15\n"],
  ["addr", "inc : x ? x + 1\nmain : (@$inc) 5", [6], "6\n"],
  ["addr-param", "inc : x ? x + 1\nrun : g ? (@g) 5\nmain : run $inc",
    [6], "6\n", "@ of a value not statically an address"],
  ["addr-list", "inc : x ? x + 1\nfs : [$inc]\nmain : (@(fs ' 0)) 5",
    [6], "6\n", "@ of a value not statically an address"],
  ["addr-struct",
    "inc : x ? x + 1\nbox :\n\tf : $inc\nmain : (@(box ' f)) 5",
    [6], "6\n", "@ of a value not statically an address"],
  ["addr-eq", "inc : x ? x + 1\nmain : (($inc == $inc) & 7) | 9",
    [7], "7\n"],
  ["compose", "inc : x ? x + 1\ndbl : x ? x * 2\nmain : inc dbl 5",
    [12], "12\n"],
  ["compose-pf", "main : [+ 2] [* 3] 5", [21], "21\n"],
  ["compose-seq",
    "f : x ? [x x + 1]\nadd : a b ? a + b\nmain : f add 3", [7], "7\n"],
  ["compose-partial",
    "add : a b ? a + b\ndbl : x ? x * 2\nh : add dbl\nmain : h 3",
    [2], "2\n"],
  ["identity", "inc : x ? x + 1\nmain : _ inc 5", [6], "6\n"],
  ["map", "main : [+] ([+ 2,] [1 2 3])", [12], "12\n"],
  ["map-filter", "main : [+] ([< 5,] [3 9 4])", [7], "7\n"],
  ["map-str", "main : [+] ([+ 1,] `ab`)", [197], "197\n"],
  ["fold", "main : [+] [1 2 3]", [6], "6\n"],
  ["fold-sub", "main : [-] [10 1 2]", [7], "7\n"],
  ["fold-min", "main : [<] [3 1 2]", [1], "1\n"],
  ["fold-eq", "main : ([==] [2 3]) | 9", [9], "9\n"],
  ["fold-map", "main : [+ ,] [1 2]", [3], "3\n"],
  ["range-pf", "main : ([~ 5] 3) ' 2", [5], "5\n"],
  ["range-bare", "main : ([~] 1 5) ' 2", [3], "3\n"],
  ["range-map", "main : (([1 ~,] [2 3]) ' 1) ' 2", [3], "3\n"],
  ["pf-left", "main : [2 +] 5", [7], "7\n"],
  ["pf-cmp", "main : [< 5] 3", [3], "3\n"],
  ["pf-unit", "main : [0 <] 3", [3], "3\n"],
  ["pf-neq", "main : [!= 5] 3", [3], "3\n"],
  ["neq", "main : 3 != 5", [3], "3\n"],
  ["product", "inc : x ? x + 1\nmain : inc, 5", [5], "5\n"],
  ["or-fn", "inc : x ? x + 1\nmain : inc | 5", [5], "5\n"],
  ["xor-fn", "inc : x ? x + 1\nmain : inc ; 5", [5], "5\n"],
  ["arith-fn", "inc : x ? x + 1\nmain : inc + 2", [2], "2\n"],
  ["void-arg", "inc : x ? x + 1\nmain : inc !_ 5", [6], "6\n"],
  ["hole", "f : x y ? x - y\nmain : (f _ 3) 10", [7], "7\n"],
  // Struct element (2026-12-25): the outer bracket holds
  // the vessel [[1 2] 3] as its one element, so ' 0 is
  // that vessel and ' 1 is 3, as the interpreter reads.
  ["nested-vessel", "main : (([[1 2] 3]) ' 0) ' 1", [3], "3\n"],
  ["bracket-fn", "f : x ? x + 1\nmain : [f] 5", [6], "6\n"],
  ["construct-row", "add : x y ? x + y\nmain : [add 3 4] ' 0", [7], "7\n"],
  ["recursion",
    "fib : n ? (n < 2 & n) | (fib (n - 1)) + (fib (n - 2))\nmain : fib 10",
    [55], "55\n"],
];

test("snir-capture: $@/capture/partial/pointfree/compose agree", (t) => {
  const haveClang =
    spawnSync("clang", ["--version"], { encoding: "utf8" }).status === 0;
  const dir = mkdtempSync(join(tmpdir(), "snir-capture-"));
  for (const [name, src, log, stdout, allowedOpen] of CELLS) {
    const { prog, open } = emitSnir(src, new Set(), { preevaluate: false });
    assert.ok(open.every((o) => allowedOpen !== undefined &&
      o.includes(allowedOpen)), `${name}: ${open.join("; ")}`);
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

test("snir-capture: dynamic capture seat is named, not typed", () => {
  // preevaluate off: with the beforehand answer (15) main
  // folds to a literal and snir-dead-def-elim removes mk
  // with its open entry (dead-def-open-ledger); the named
  // seat is measured on the standing runtime stream.
  const { prog } = emitSnir(
    "mk : n ? [x ? x + (n ' 0)]\nmain : (mk [10 20]) 5",
    new Set(), { preevaluate: false });
  const x = emitX64(prog, new Map());
  assert.ok(x.open.some((o) => o.includes("dynamic seat") &&
    o.includes("A/B ruling pending")), x.open.join("; "));
});

test("snir-capture: boundary forms stay named open", () => {
  assert.ok(emitSnir("main : (@5) 3").open
    .some((o) => o.includes("@ of a value not statically an address")));
  // A dynamic compose stage (a parameter) is not named
  // open: CHECKFN carries it, void stage drops, non-function
  // stage voids (evaluate refuses that by name).
  assert.deepEqual(
    emitSnir("inc : x ? x + 1\nmk : g ? inc g\nmain : (mk inc) 3").open,
    []);
  assert.ok(emitSnir("main : [< `b`] `a`", new Set(),
    { preevaluate: false }).open
    .some((o) => o.includes("point-free comparison over non-Int")));
  // % closed in the compiled-proposition slice.
  assert.deepEqual(emitSnir("main : 1 % 2").open, []);
});
