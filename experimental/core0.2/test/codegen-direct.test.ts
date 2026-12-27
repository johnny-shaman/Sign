import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import {
  emitAarch64, emitLlvm, emitX64, SNIR_CELL_RELATION,
  SNIR_LOWERING,
  SNIR_TARGET_ORDER, snirDirectTargetOpen, type Pin,
} from "../src/codegen-direct.js";
import {
  SNIR_WORD_NAMES, type ForthProgram, type Word,
} from "../src/snir.js";
import { assembleElfAarch64 } from "../src/elf-aarch64.js";
import { assembleElfX64 } from "../src/elf-x64.js";
import { emitSnir, snirPinsFromSt } from "../src/snir-emit.js";
import { runStTest } from "../src/sttest.js";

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

test("codegen-direct: lowering table covers the whole word set", () => {
  assert.deepEqual(Object.keys(SNIR_LOWERING).sort(),
    [...SNIR_WORD_NAMES].sort());
  // DIV/MOD are Cell-only today; ADD is typed-or-cell.
  // The table names that instead of implying it.
  assert.deepEqual(SNIR_LOWERING['DIV'], {
    x64: "cell", llvm: "cell", aarch64: "cell",
    riscv64: "named-open", wasm: "named-open",
  });
  assert.deepEqual(SNIR_LOWERING['MOD'], SNIR_LOWERING['DIV']);
  // AArch64 first bundle: ADD lowers on the typed Int
  // path only; its Cell seat stays named-open there.
  assert.deepEqual(SNIR_LOWERING['ADD'], {
    x64: "typed-or-cell", llvm: "typed-or-cell",
    aarch64: "typed", riscv64: "named-open",
    wasm: "named-open",
  });
  // Target order and named absence: x64 is the reference
  // (58/58 words lower), AArch64 lowers its first bundle
  // plus the arena, seq, range, arith and fn Cell
  // bundles and the io bundle (58/58, no named-open
  // word; the typed words' Cell/Float seats stay
  // named-open),
  // RISC-V/WASM are named-open on every word, never a
  // silent x64 fallback.
  assert.deepEqual(SNIR_TARGET_ORDER,
    ["x64", "aarch64", "riscv64", "wasm"]);
  assert.equal(Object.values(SNIR_LOWERING)
    .filter((r) => r.aarch64 === "named-open").length, 0);
  assert.equal(Object.values(SNIR_LOWERING)
    .filter((r) => r.aarch64 !== "named-open").length, 58);
  assert.equal(snirDirectTargetOpen("aarch64"), null);
  for (const t of ["riscv64", "wasm"] as const) {
    assert.equal(Object.values(SNIR_LOWERING)
      .filter((r) => r[t] === "named-open").length, 58, t);
    assert.match(snirDirectTargetOpen(t) ?? "",
      new RegExp(`no SNIR direct emitter for ${t}`));
  }
  assert.equal(Object.values(SNIR_LOWERING)
    .filter((r) => r.x64 !== "named-open").length, 58);
  assert.equal(snirDirectTargetOpen("x64"), null);
  assert.match(snirDirectTargetOpen("sparc") ?? "",
    /unknown SNIR direct target sparc/);
  // Every canonical word passes the annotate/lowering gate
  // in both emitters: no word is unknown to either target.
  const defs = new Map<string, Word[]>([
    ["f", [["RET"]]], ["id", [["RET"]]], ["voidFn", [["RET"]]],
  ]);
  const operand = (op: string): Word => {
    if (op === "CALL") return [op, "f"];
    if (op === "CLOSURE") return [op, "f:0"];
    if (op === "CHECKFN") return [op, "id:voidFn"];
    if (op === "JMP" || op === "JZ") return [op, 1];
    return SNIR_WORD_NAMES.includes(op) &&
      ["LIT", "FLIT", "CLIT", "PLACE", "LIST", "STRMAKE", "STRUCT",
       "PICK", "SLIDE", "GETFIELD", "PGET", "RANGE", "REST",
       "APPLY", "FOLDOP", "PFCMP", "ROWSTEP", "ROWFINISH",
       "PRODUCT"].includes(op) ? [op, 0] : [op];
  };
  for (const op of SNIR_WORD_NAMES) {
    const p: ForthProgram = {
      defs, words: [operand(op), ["LIT", 0], ["HALT"]],
    };
    for (const emit of [emitX64, emitLlvm, emitAarch64]) {
      const r = emit(p, new Map());
      assert.ok(!r.open.some((o) => o.includes("unknown word")),
        `${op}: ${r.open.join("; ")}`);
    }
  }
  // Mutual relation of the 35 Cell-helper words: the
  // table covers exactly that set, 35 words share 29
  // Cell helpers (FOLDOP's row is its Cell fallback;
  // snir-typed-foldop-int lowers its [Int ~Int] +,-,*
  // seat typed-or-cell on the direct targets, Cell on
  // LLVM), and each word's main stream on both
  // x64 and LLVM really calls the named helper (sliced
  // before the runtime bodies, so the definition alone
  // cannot satisfy this). The arena bundle (4 words),
  // seq bundle (6 words), range bundle (7 words),
  // arith bundle (4 words), fn bundle (12 words) and
  // the io bundle have landed on AArch64 through the
  // same helpers; no word is still open there.
  const open1 = SNIR_WORD_NAMES
    .filter((op) => SNIR_LOWERING[op]?.aarch64 === "named-open");
  assert.deepEqual(open1, []);
  assert.ok(open1.every((op) => op in SNIR_CELL_RELATION));
  const cell35 = Object.keys(SNIR_CELL_RELATION);
  assert.equal(cell35.length, 35);
  assert.equal(new Set(Object.values(SNIR_CELL_RELATION)
    .map((r) => r.helper)).size, 29);
  const bundles = new Map<string, number>();
  for (const r of Object.values(SNIR_CELL_RELATION)) {
    bundles.set(r.bundle, (bundles.get(r.bundle) ?? 0) + 1);
  }
  assert.deepEqual(Object.fromEntries(bundles), {
    arena: 4, seq: 6, range: 7, arith: 4, fn: 12, io: 2,
  });
  for (const op of cell35) {
    const rel = SNIR_CELL_RELATION[op] as
      (typeof SNIR_CELL_RELATION)[string];
    assert.equal(SNIR_LOWERING[op]?.x64,
      op === "FOLDOP" ? "typed-or-cell" : "cell", op);
    assert.equal(SNIR_LOWERING[op]?.llvm, "cell", op);
    const p: ForthProgram = {
      defs, words: [operand(op), ["LIT", 0], ["HALT"]],
    };
    const x64Main = emitX64(p, new Map()).text
      .split("\t.data\nfn_table:")[0] as string;
    assert.ok(x64Main.includes(`call ${rel.helper}`),
      `${op}: x64 main calls ${rel.helper}`);
    const llvmMain = emitLlvm(p, new Map()).text
      .split("define i32 @main()")[1] as string;
    assert.ok(llvmMain.includes(`@${rel.helper}(`),
      `${op}: llvm main calls ${rel.helper}`);
    if (rel.bundle === "arena" || rel.bundle === "seq" ||
        rel.bundle === "range" || rel.bundle === "arith" ||
        rel.bundle === "fn" || rel.bundle === "io") {
      // Landed: AArch64 main calls the same helper and
      // carries no refusal for the word.
      assert.equal(SNIR_LOWERING[op]?.aarch64,
        op === "FOLDOP" ? "typed-or-cell" : "cell", op);
      const a = emitAarch64(p, new Map());
      assert.ok(a.text.includes(`bl ${rel.helper}`),
        `${op}: aarch64 main calls ${rel.helper}`);
      assert.ok(!a.open.some((o) => o.includes(`aarch64: ${op} `)),
        `${op}: no aarch64 refusal`);
    } else {
      assert.ok(emitAarch64(p, new Map()).open.some((o) =>
        o.includes(`aarch64: ${op} word (relation ` +
          `${rel.helper} ${rel.arg}, ${rel.bundle} bundle)`)),
        `${op}: aarch64 refusal names the relation`);
    }
  }
  // Outside the set: named open in every emitter.
  const bad: ForthProgram = { defs, words: [["NOPE"], ["HALT"]] };
  assert.ok(emitX64(bad, new Map()).open
    .some((o) => o.includes("unknown word NOPE")));
  assert.ok(emitLlvm(bad, new Map()).open
    .some((o) => o.includes("unknown word NOPE")));
  assert.ok(emitAarch64(bad, new Map()).open
    .some((o) => o.includes("unknown word NOPE")));
});

test("codegen-direct: aarch64 first bundle runs fib, refuses Cell seat by name", (t) => {
  // fib(10) = 55 leaves through HALT's exit code; the
  // survival ADD (7 + !_) is a Cell seat, named-open on
  // AArch64 today, so its program must refuse by name
  // instead of answering a silent wrong value.
  const fib10: ForthProgram = {
    defs: fibProg.defs,
    words: [["LIT", 10], ["CALL", "fib"], ["HALT"]],
  };
  const a = emitAarch64(fib10, fibPins);
  assert.deepEqual(a.open, []);
  const survival: ForthProgram = {
    defs: new Map(),
    words: [["LIT", 7], ["VOID"], ["ADD"], ["HALT"]],
  };
  assert.ok(emitAarch64(survival, new Map()).open
    .some((o) => o.includes("aarch64: ADD Cell seat named-open")));
  // Direct ELF assembly (elf-aarch64.ts) is the driver
  // route now: every shape below is assembled by it, no
  // clang/lld in the path. Outside the subset it refuses
  // by name, never a silently wrong encoding.
  assert.throws(
    () => assembleElfAarch64(
      ".text\n.globl _start\n_start:\n\tudf #0\n"),
    /unsupported instruction udf/);
  const dir = mkdtempSync(join(tmpdir(), "sign-aarch64-"));
  const build = (p: ForthProgram, pn: Map<string, Pin>, tag: string) => {
    const xPath = join(dir, tag);
    writeFileSync(xPath, assembleElfAarch64(emitAarch64(p, pn).text));
    chmodSync(xPath, 0o755);
    return xPath;
  };
  const fibBin = build(fib10, fibPins, "fib10");
  const survBin = build(survival, new Map(), "survival");
  // Arena bundle shapes, read through HALT's exit code:
  // an empty vessel is present, LIST/STRMAKE/STRUCT
  // consume exactly their operand cells (DROP then
  // exposes the 7 below), a !_ struct field drops out
  // and an all-!_ struct is !_ (present 0). Element
  // contents become observable with the seq bundle;
  // the object layout and index arithmetic are the
  // x64 relation row's, generated not re-derived.
  const arenaShapes: [string, Word[], number][] = [
    ["nil", [["NIL"], ["PRESENT"], ["HALT"]], 1],
    ["list", [["LIT", 7], ["LIT", 1], ["LIT", 2], ["LIT", 3],
      ["LIST", 3], ["DROP"], ["HALT"]], 7],
    ["strmake", [["LIT", 7], ["CLIT", 97], ["CLIT", 98],
      ["STRMAKE", 2], ["DROP"], ["HALT"]], 7],
    ["struct", [["LIT", 7], ["LIT", 1], ["LIT", 42],
      ["STRUCT", 1], ["DROP"], ["HALT"]], 7],
    ["struct-mixed", [["LIT", 1], ["VOID"], ["LIT", 2],
      ["LIT", 42], ["STRUCT", 2], ["PRESENT"], ["HALT"]], 1],
    ["struct-void", [["LIT", 1], ["VOID"],
      ["STRUCT", 1], ["PRESENT"], ["HALT"]], 0],
  ];
  const arenaBins = arenaShapes.map(([tag, words]) => {
    const p: ForthProgram = { defs: new Map(), words };
    assert.deepEqual(emitAarch64(p, new Map()).open, [], tag);
    return build(p, new Map(), tag);
  });
  // Seq bundle shapes, read through HALT's exit code:
  // element contents are observable now. HEAD/TAIL/
  // EMPTY/BOUNDARY read list, Str, view and struct
  // seats; GETFIELD binds by name; PGET binds a struct
  // by name and anything else by position.
  const lit = (n: number): Word => ["LIT", n];
  const list = (...xs: number[]): Word[] =>
    [...xs.map(lit), ["LIST", xs.length]];
  const struct = (...pairs: [number, number][]): Word[] =>
    [...pairs.flatMap(([id, v]) => [lit(id), lit(v)]),
     ["STRUCT", pairs.length]];
  const seqShapes: [string, Word[], number][] = [
    ["head-list", [...list(10, 20), ["HEAD"], ["HALT"]], 10],
    ["head-empty", [["NIL"], ["HEAD"], ["PRESENT"], ["HALT"]], 0],
    ["head-struct", [...struct([1, 11], [2, 42]),
      ["HEAD"], ["HALT"]], 11],
    ["head-scalar", [lit(42), ["HEAD"], ["PRESENT"], ["HALT"]], 0],
    ["head-str", [["CLIT", 97], ["CLIT", 98], ["STRMAKE", 2],
      ["HEAD"], ["PRESENT"], ["HALT"]], 1],
    ["tail-head", [...list(10, 20, 30),
      ["TAIL"], ["HEAD"], ["HALT"]], 20],
    ["tail-tail-head", [...list(10, 20, 30),
      ["TAIL"], ["TAIL"], ["HEAD"], ["HALT"]], 30],
    ["tail-singleton-empty", [...list(10),
      ["TAIL"], ["EMPTY"], ["HALT"]], 1],
    ["tail-nil-empty", [["NIL"], ["TAIL"], ["EMPTY"], ["HALT"]], 1],
    ["tail-struct-head", [...struct([1, 11], [2, 42]),
      ["TAIL"], ["HEAD"], ["HALT"]], 42],
    ["tail-scalar", [lit(42), ["TAIL"], ["PRESENT"], ["HALT"]], 0],
    ["empty-nil", [["NIL"], ["EMPTY"], ["HALT"]], 1],
    ["empty-list", [...list(10), ["EMPTY"], ["HALT"]], 0],
    ["empty-scalar", [lit(42), ["EMPTY"], ["HALT"]], 0],
    ["empty-void", [["VOID"], ["EMPTY"], ["HALT"]], 0],
    ["boundary-list", [...list(10, 20, 30),
      ["BOUNDARY"], ["HEAD"], ["HALT"]], 3],
    ["boundary-struct", [...struct([1, 11], [2, 42]),
      ["BOUNDARY"], ["HEAD"], ["HALT"]], 2],
    ["boundary-scalar", [lit(42), ["BOUNDARY"], ["HEAD"], ["HALT"]], 1],
    ["boundary-empty", [["NIL"], ["BOUNDARY"], ["HEAD"], ["HALT"]], 0],
    ["boundary-void", [["VOID"], ["BOUNDARY"],
      ["PRESENT"], ["HALT"]], 0],
    ["getfield", [...struct([1, 11], [2, 42]),
      ["GETFIELD", 2], ["HALT"]], 42],
    ["getfield-missing", [...struct([1, 11]),
      ["GETFIELD", 2], ["PRESENT"], ["HALT"]], 0],
    ["getfield-list", [...list(10, 20),
      ["GETFIELD", 1], ["PRESENT"], ["HALT"]], 0],
    ["pget-struct", [...struct([1, 11], [2, 42]),
      ["PGET", 2], ["HALT"]], 42],
    ["pget-list", [...list(10, 20, 30),
      ["PGET", 1 << 20], ["HALT"]], 20],
    ["pget-view", [...list(10, 20, 30), ["TAIL"],
      ["PGET", 1 << 20], ["HALT"]], 30],
    ["pget-scalar", [lit(42), ["PGET", 0], ["HALT"]], 42],
    ["pget-oob", [...list(10, 20), ["PGET", 5 << 20],
      ["PRESENT"], ["HALT"]], 0],
  ];
  const seqBins = seqShapes.map(([tag, words]) => {
    const p: ForthProgram = { defs: new Map(), words };
    assert.ok(!emitAarch64(p, new Map()).open
      .some((o) => o.startsWith("aarch64:")), tag);
    return build(p, new Map(), tag);
  });
  // Range bundle shapes, read through HALT's exit
  // code: construction (cap, step, open, char,
  // re-step, void seats), GET by position (negative
  // and out-of-range included), REST of a struct and
  // a spread rest, the slice family (slice/getone/
  // spread/mat, reversed and empty seats), and the
  // seq helpers' range seat (head/tail/empty/
  // boundary/pget) reading the same machinery.
  const rng = (a: number, b: number, op = 0): Word[] =>
    [lit(a), lit(b), ["RANGE", op]];
  const rangeShapes: [string, Word[], number][] = [
    ["range-head", [...rng(1, 5), ["HEAD"], ["HALT"]], 1],
    ["range-tail-head", [...rng(1, 5),
      ["TAIL"], ["HEAD"], ["HALT"]], 2],
    ["range-tail-empty", [...rng(5, 5),
      ["TAIL"], ["EMPTY"], ["HALT"]], 1],
    ["range-empty", [...rng(5, 1), ["EMPTY"], ["HALT"]], 0],
    ["range-desc-head", [...rng(5, 1), ["HEAD"], ["HALT"]], 5],
    ["range-boundary", [...rng(1, 5),
      ["BOUNDARY"], ["HEAD"], ["HALT"]], 5],
    ["range-pget", [...rng(10, 10, 1), lit(50), ["RANGE", 0],
      ["PGET", 2 << 20], ["HALT"]], 30],
    ["range-get", [...rng(1, 5), lit(2), ["GET"], ["HALT"]], 3],
    ["range-get-neg", [...rng(1, 5), lit(-1), ["GET"], ["HALT"]], 5],
    ["range-get-oob", [...rng(1, 5), lit(9), ["GET"],
      ["PRESENT"], ["HALT"]], 0],
    ["range-step-get", [...rng(1, 2, 1), lit(10), ["RANGE", 0],
      lit(3), ["GET"], ["HALT"]], 7],
    ["range-open-head", [lit(3), ["VOID"], ["RANGE", 0],
      ["HEAD"], ["HALT"]], 3],
    ["range-char-head", [["CLIT", 97], ["CLIT", 99],
      ["RANGE", 0], ["HEAD"], ["PRESENT"], ["HALT"]], 1],
    ["range-void-left", [["VOID"], lit(5), ["RANGE", 0],
      ["PRESENT"], ["HALT"]], 0],
    ["range-void-right-step", [lit(1), ["VOID"], ["RANGE", 1],
      ["PRESENT"], ["HALT"]], 0],
    ["get-list", [...list(10, 20, 30), lit(1), ["GET"], ["HALT"]], 20],
    ["get-list-neg", [...list(10, 20, 30), lit(-1),
      ["GET"], ["HALT"]], 30],
    ["get-struct", [...struct([1, 11], [2, 42]), lit(1),
      ["GET"], ["HALT"]], 42],
    ["get-scalar", [lit(42), lit(0), ["GET"], ["HALT"]], 42],
    ["get-void-idx", [...list(10), ["VOID"], ["GET"],
      ["PRESENT"], ["HALT"]], 0],
    ["rest-struct-head", [...struct([1, 11], [2, 42]), lit(1),
      ["REST", 1], ["HEAD"], ["HALT"]], 42],
    ["rest-struct-void", [...struct([1, 11]), lit(1),
      ["REST", 1], ["PRESENT"], ["HALT"]], 0],
    ["rest-spread-head", [...list(10, 20, 30), ["REST", 1 << 20],
      ["HEAD"], ["HALT"]], 20],
    ["rest-whole-single", [...list(42), ["REST", 0], ["HALT"]], 42],
    ["slice-head", [...list(10, 20, 30, 40), lit(1), lit(2),
      ["SLICE"], ["HEAD"], ["HALT"]], 20],
    ["slice-rev-head", [...list(10, 20, 30), lit(2), lit(0),
      ["SLICE"], ["HEAD"], ["HALT"]], 30],
    ["slice-single", [...list(10, 20, 30), lit(1), lit(1),
      ["SLICE"], ["HALT"]], 20],
    ["slice-range-head", [...rng(1, 9), lit(2), lit(4),
      ["SLICE"], ["HEAD"], ["HALT"]], 3],
    ["slice-oob", [...list(10, 20), lit(5), lit(6),
      ["SLICE"], ["PRESENT"], ["HALT"]], 0],
    ["getone-head", [...list(10, 20, 30), lit(1),
      ["GETONE"], ["HEAD"], ["HALT"]], 20],
    ["getone-range-head", [...rng(1, 9), lit(2),
      ["GETONE"], ["HEAD"], ["HALT"]], 3],
    ["spread-head", [...list(10, 20, 30), lit(1),
      ["SPREAD"], ["HEAD"], ["HALT"]], 20],
    ["spread-range-head", [...rng(1, 5), lit(2),
      ["SPREAD"], ["HEAD"], ["HALT"]], 3],
    ["spread-past-empty", [...list(10, 20), lit(5),
      ["SPREAD"], ["EMPTY"], ["HALT"]], 1],
    ["mat-head", [...rng(1, 5), ["MAT"], ["HEAD"], ["HALT"]], 1],
    ["mat-tail-head", [...rng(1, 5), ["MAT"],
      ["TAIL"], ["HEAD"], ["HALT"]], 2],
    ["mat-list-head", [...list(10, 20), ["MAT"],
      ["HEAD"], ["HALT"]], 10],
  ];
  const rangeBins = rangeShapes.map(([tag, words]) => {
    const p: ForthProgram = { defs: new Map(), words };
    assert.ok(!emitAarch64(p, new Map()).open
      .some((o) => o.startsWith("aarch64:")), tag);
    return build(p, new Map(), tag);
  });
  // Arith bundle shapes, read through HALT's exit
  // code: int div/mod (truncation, /0, INT_MIN/-1),
  // the surviving side beside !_, a non-numeric seat,
  // Char seats answering Int, Float seats (present
  // and void readings: /0, overflow to non-finite,
  // exact-remainder loop incl. subnormal and huge
  // ratio, infinite divisor), NEG of Int/Char/Float/
  // void/vessel, and XORVAL's exactly-one-side law.
  const flit = (n: number): Word => ["FLIT", n];
  const arithShapes: [string, Word[], number][] = [
    ["div", [lit(7), lit(2), ["DIV"], ["HALT"]], 3],
    ["div-neg", [lit(-7), lit(2), ["DIV"], ["NEG"], ["HALT"]], 3],
    ["div-neg-b", [lit(7), lit(-2), ["DIV"], ["NEG"], ["HALT"]], 3],
    ["mod", [lit(7), lit(2), ["MOD"], ["HALT"]], 1],
    ["mod-neg", [lit(-7), lit(2), ["MOD"], ["NEG"], ["HALT"]], 1],
    ["mod-neg-b", [lit(7), lit(-2), ["MOD"], ["HALT"]], 1],
    ["div-zero", [lit(7), lit(0), ["DIV"],
      ["PRESENT"], ["HALT"]], 0],
    ["mod-zero", [lit(7), lit(0), ["MOD"],
      ["PRESENT"], ["HALT"]], 0],
    ["div-intmin", [lit(-9223372036854775808), lit(-1),
      ["DIV"], ["PRESENT"], ["HALT"]], 0],
    ["mod-intmin", [lit(-9223372036854775808), lit(-1),
      ["MOD"], ["PRESENT"], ["HALT"]], 1],
    ["div-void-a", [["VOID"], lit(7), ["DIV"], ["HALT"]], 7],
    ["div-void-b", [lit(7), ["VOID"], ["DIV"], ["HALT"]], 7],
    ["mod-void-both", [["VOID"], ["VOID"], ["MOD"],
      ["PRESENT"], ["HALT"]], 0],
    ["div-list", [...list(1), lit(2), ["DIV"],
      ["PRESENT"], ["HALT"]], 0],
    ["div-char", [["CLIT", 97], lit(2), ["DIV"], ["HALT"]], 48],
    ["mod-char", [["CLIT", 97], lit(2), ["MOD"], ["HALT"]], 1],
    ["div-float", [flit(7), flit(2), ["DIV"],
      ["PRESENT"], ["HALT"]], 1],
    ["div-float-zero", [flit(7), flit(0), ["DIV"],
      ["PRESENT"], ["HALT"]], 0],
    ["div-float-overflow", [flit(1e308), flit(1e-308), ["DIV"],
      ["PRESENT"], ["HALT"]], 0],
    ["div-mixed", [lit(7), flit(2), ["DIV"],
      ["PRESENT"], ["HALT"]], 1],
    ["mod-float", [flit(5.5), flit(2), ["MOD"],
      ["PRESENT"], ["HALT"]], 1],
    ["mod-float-neg", [flit(-5.5), flit(2), ["MOD"],
      ["PRESENT"], ["HALT"]], 1],
    ["mod-float-inf-b", [flit(5.5), flit(Infinity), ["MOD"],
      ["PRESENT"], ["HALT"]], 1],
    ["mod-float-inf-a", [flit(Infinity), flit(2), ["MOD"],
      ["PRESENT"], ["HALT"]], 0],
    ["mod-float-huge-ratio", [flit(1e308), flit(1e-308), ["MOD"],
      ["PRESENT"], ["HALT"]], 1],
    ["mod-float-subnormal-b", [flit(1), flit(5e-324), ["MOD"],
      ["PRESENT"], ["HALT"]], 1],
    ["mod-float-subnormal-both", [flit(1e-320), flit(5e-324),
      ["MOD"], ["PRESENT"], ["HALT"]], 1],
    ["neg-int", [lit(-7), ["NEG"], ["HALT"]], 7],
    ["neg-char", [["CLIT", 97], ["NEG"], ["NEG"], ["HALT"]], 97],
    ["neg-float", [flit(1.5), ["NEG"], ["PRESENT"], ["HALT"]], 1],
    ["neg-void", [["VOID"], ["NEG"], ["PRESENT"], ["HALT"]], 0],
    ["neg-list", [...list(1), ["NEG"], ["PRESENT"], ["HALT"]], 0],
    ["xor-l", [lit(7), ["VOID"], ["XORVAL"], ["HALT"]], 7],
    ["xor-r", [["VOID"], lit(7), ["XORVAL"], ["HALT"]], 7],
    ["xor-both", [lit(7), lit(8), ["XORVAL"],
      ["PRESENT"], ["HALT"]], 0],
    ["xor-neither", [["VOID"], ["VOID"], ["XORVAL"],
      ["PRESENT"], ["HALT"]], 0],
  ];
  const arithBins = arithShapes.map(([tag, words]) => {
    const p: ForthProgram = { defs: new Map(), words };
    assert.ok(!emitAarch64(p, new Map()).open
      .some((o) => o.startsWith("aarch64:")), tag);
    return build(p, new Map(), tag);
  });
  // Fn bundle shapes, read through HALT's exit code:
  // closure construction (captures, partial binding,
  // spread feeding, surplus stacking, !_ seats),
  // map over a sequence and a scalar, addr/site/isfn
  // seats, checkfn identity/void substitution, the
  // fold kernels (arith, order, deep equality, Char
  // and Float seats), pointfree comparison witnesses
  // (order, deep, != with !_ sides), row stepping
  // into an open mouth, row finishing (bare row drops
  // a leftover open mouth), and the comma product
  // (whole-function factors drop).
  const fnDefs = new Map<string, Word[]>([
    ["inc", [lit(1), ["LIST", 2], ["FOLDOP", 0], ["RET"]]],
    ["add2", [["LIST", 2], ["FOLDOP", 0], ["RET"]]],
    ["cap", [["LIST", 2], ["FOLDOP", 0], ["RET"]]],
    ["id", [["RET"]]],
    ["voidFn", [["DROP"], ["VOID"], ["RET"]]],
  ]);
  const fnFns = new Map([
    ["inc", { arity: 1, captures: 0 }],
    ["add2", { arity: 2, captures: 0 }],
    ["cap", { arity: 1, captures: 1 }],
    ["id", { arity: 1, captures: 0, kind: "identity" as const }],
    ["voidFn", { arity: 1, captures: 0 }],
  ]);
  const clo = (n: string, c = 0): Word => ["CLOSURE", `${n}:${c}`];
  const fnShapes: [string, Word[], number][] = [
    ["apply-inc", [clo("inc"), lit(41), ["APPLY", 0], ["HALT"]], 42],
    ["partial", [clo("add2"), lit(30), ["APPLY", 0],
      lit(12), ["APPLY", 0], ["HALT"]], 42],
    ["capture", [lit(30), clo("cap", 1), lit(12),
      ["APPLY", 0], ["HALT"]], 42],
    ["apply-void-arg", [clo("inc"), ["VOID"], ["APPLY", 0],
      ["ISFN"], ["HALT"]], 1],
    ["apply-void-head", [["VOID"], lit(42), ["APPLY", 0], ["HALT"]], 42],
    ["apply-surplus", [lit(10), lit(20), ["APPLY", 0],
      ["HEAD"], ["HALT"]], 10],
    ["apply-spread", [clo("add2"), ...list(30, 12),
      ["APPLY", 1], ["HALT"]], 42],
    ["map-head", [clo("inc"), ...list(1, 2, 3),
      ["MAPAPPLY"], ["HEAD"], ["HALT"]], 2],
    ["map-tail-head", [clo("inc"), ...list(1, 2, 3),
      ["MAPAPPLY"], ["TAIL"], ["HEAD"], ["HALT"]], 3],
    ["map-scalar", [clo("inc"), lit(41), ["MAPAPPLY"], ["HALT"]], 42],
    ["addr-present", [clo("inc"), ["ADDR"], ["PRESENT"], ["HALT"]], 1],
    ["addr-isfn", [clo("inc"), ["ADDR"], ["ISFN"], ["HALT"]], 0],
    ["addr-scalar", [lit(1), ["ADDR"], ["PRESENT"], ["HALT"]], 0],
    ["site-fn", [clo("inc"), ["SITE"], ["PRESENT"], ["HALT"]], 0],
    ["site-scalar", [lit(42), ["SITE"], ["HALT"]], 42],
    ["isfn-fn", [clo("inc"), ["ISFN"], ["HALT"]], 1],
    ["isfn-scalar", [lit(42), ["ISFN"], ["HALT"]], 0],
    ["checkfn-id", [["VOID"], ["CHECKFN", "id:voidFn"],
      lit(42), ["APPLY", 0], ["HALT"]], 42],
    ["checkfn-void", [lit(7), ["CHECKFN", "id:voidFn"],
      lit(42), ["APPLY", 0], ["PRESENT"], ["HALT"]], 0],
    ["checkfn-fn", [clo("inc"), ["CHECKFN", "id:voidFn"],
      lit(41), ["APPLY", 0], ["HALT"]], 42],
    ["fold-add", [...list(1, 2, 3, 4), ["FOLDOP", 0], ["HALT"]], 10],
    ["fold-sub", [...list(10, 1, 2), ["FOLDOP", 1], ["HALT"]], 7],
    ["fold-mul", [...list(2, 3, 4), ["FOLDOP", 2], ["HALT"]], 24],
    ["fold-div", [...list(100, 5, 2), ["FOLDOP", 3], ["HALT"]], 10],
    ["fold-min", [...list(3, 1, 2), ["FOLDOP", 4], ["HALT"]], 1],
    ["fold-max", [...list(3, 1, 2), ["FOLDOP", 6], ["HALT"]], 3],
    ["fold-eq", [...list(5, 5), ["FOLDOP", 8], ["HALT"]], 5],
    ["fold-eq-false", [...list(5, 6), ["FOLDOP", 8],
      ["PRESENT"], ["HALT"]], 0],
    ["fold-mod", [...list(100, 30, 7), ["FOLDOP", 10], ["HALT"]], 3],
    ["fold-empty", [["NIL"], ["FOLDOP", 0], ["PRESENT"], ["HALT"]], 0],
    ["fold-single", [lit(42), ["FOLDOP", 0], ["HALT"]], 42],
    ["fold-void-elem", [lit(1), ["VOID"], lit(2), ["LIST", 3],
      ["FOLDOP", 0], ["HALT"]], 3],
    ["fold-char", [["CLIT", 97], lit(1), ["LIST", 2],
      ["FOLDOP", 0], ["PRESENT"], ["HALT"]], 1],
    ["fold-float", [flit(1.5), flit(2.5), ["LIST", 2],
      ["FOLDOP", 0], ["PRESENT"], ["HALT"]], 1],
    ["pf-lt", [lit(1), lit(2), ["PFCMP", 4], ["HALT"]], 1],
    ["pf-lt-false", [lit(2), lit(1), ["PFCMP", 4],
      ["PRESENT"], ["HALT"]], 0],
    ["pf-le", [lit(2), lit(2), ["PFCMP", 12], ["HALT"]], 2],
    ["pf-gt", [lit(3), lit(2), ["PFCMP", 20], ["HALT"]], 3],
    ["pf-eq", [lit(5), lit(5), ["PFCMP", 36], ["HALT"]], 5],
    ["pf-deep", [...list(1, 2), ...list(1, 2),
      ["PFCMP", 44], ["HEAD"], ["HALT"]], 1],
    ["pf-neq", [lit(1), lit(2), ["PFCMP", 48], ["HALT"]], 1],
    ["pf-neq-eq", [lit(5), lit(5), ["PFCMP", 48],
      ["PRESENT"], ["HALT"]], 0],
    ["pf-neq-deep", [...list(1, 2), ...list(1, 3),
      ["PFCMP", 56], ["HEAD"], ["HALT"]], 1],
    ["pf-neq-void", [["VOID"], lit(7), ["PFCMP", 48], ["HALT"]], 7],
    ["rowstep", [["NIL"], lit(42), ["ROWSTEP", 0],
      ["HEAD"], ["HALT"]], 42],
    ["rowstep-apply", [["NIL"], clo("inc"), ["ROWSTEP", 0],
      lit(41), ["ROWSTEP", 0], ["HEAD"], ["HALT"]], 42],
    ["rowfinish-single", [...list(42), ["ROWFINISH", 0], ["HALT"]], 42],
    ["rowfinish-list", [...list(1, 2), ["ROWFINISH", 0],
      ["HEAD"], ["HALT"]], 1],
    ["rowfinish-empty", [["NIL"], ["ROWFINISH", 0],
      ["PRESENT"], ["HALT"]], 0],
    ["rowfinish-void", [["VOID"], lit(42), ["LIST", 2],
      ["ROWFINISH", 0], ["HALT"]], 42],
    ["rowfinish-vessel", [...list(42), ["ROWFINISH", 2],
      ["HEAD"], ["HALT"]], 42],
    ["rowfinish-open", [clo("inc"), lit(42), ["LIST", 2],
      ["ROWFINISH", 0], ["HALT"]], 42],
    ["product-head", [lit(30), lit(12), ["PRODUCT", 2],
      ["HEAD"], ["HALT"]], 30],
    ["product-single", [["VOID"], lit(42), ["PRODUCT", 2], ["HALT"]], 42],
    ["product-void", [["VOID"], ["VOID"], ["PRODUCT", 2],
      ["PRESENT"], ["HALT"]], 0],
    ["product-fn-drop", [clo("inc"), lit(42), lit(7),
      ["PRODUCT", 3], ["HEAD"], ["HALT"]], 42],
  ];
  const fnBins = fnShapes.map(([tag, words]) => {
    const p: ForthProgram = { defs: fnDefs, fns: fnFns, words };
    assert.ok(!emitAarch64(p, new Map()).open
      .some((o) => o.startsWith("aarch64:")), tag);
    return build(p, new Map(), tag);
  });
  // EMIT shapes, read through stdout: the value stays,
  // Int/Float/Char/Str (and a Str view) write once
  // with a newline, other kinds write nothing. The
  // Float bound and NaN reading match x64.
  const clit = (n: number): Word => ["CLIT", n];
  const str = (t: string): Word[] =>
    [...[...t].map((c) => clit(c.codePointAt(0) as number)),
     ["STRMAKE", [...t].length]];
  const emitShapes: [string, Word[], string][] = [
    ["emit-int", [lit(42), ["EMIT"], ["HALT"]], "42\n"],
    ["emit-int-neg", [lit(-7), ["EMIT"], ["HALT"]], "-7\n"],
    ["emit-int-large", [lit(1234567890123), ["EMIT"], ["HALT"]],
      "1234567890123\n"],
    ["emit-float", [flit(1.5), ["EMIT"], ["HALT"]], "1.500000\n"],
    ["emit-float-neg", [flit(-2.25), ["EMIT"], ["HALT"]],
      "-2.250000\n"],
    ["emit-float-round", [flit(0.0000005), ["EMIT"], ["HALT"]],
      "0.000001\n"],
    ["emit-float-bound", [flit(9e12), ["EMIT"], lit(1),
      ["EMIT"], ["HALT"]], "1\n"],
    ["emit-float-nan", [flit(NaN), ["EMIT"], ["HALT"]],
      "9223372036854.775808\n"],
    ["emit-char", [clit(65), ["EMIT"], ["HALT"]], "A\n"],
    ["emit-char-utf8", [clit(12354), ["EMIT"], ["HALT"]],
      "\u3042\n"],
    ["emit-char-4byte", [clit(128512), ["EMIT"], ["HALT"]],
      "\u{1f600}\n"],
    ["emit-str", [...str("hi"), ["EMIT"], ["HALT"]], "hi\n"],
    ["emit-str-view", [...str("abc"), ["TAIL"], ["EMIT"],
      ["HALT"]], "bc\n"],
    ["emit-void", [["VOID"], ["EMIT"], lit(3), ["EMIT"],
      ["HALT"]], "3\n"],
    ["emit-list", [...list(1, 2), ["EMIT"], lit(4), ["EMIT"],
      ["HALT"]], "4\n"],
    ["emit-stays", [lit(42), ["EMIT"], ["EMIT"], ["HALT"]],
      "42\n42\n"],
  ];
  const emitBins = emitShapes.map(([tag, words]) => {
    const p: ForthProgram = { defs: new Map(), words };
    assert.ok(!emitAarch64(p, new Map()).open
      .some((o) => o.startsWith("aarch64:")), tag);
    return build(p, new Map(), tag);
  });
  // FORCE shapes, read through stdout/exit with stdin
  // bound at place 0x10000000 (word 0 length, words
  // 1.. code points, loaded lazily): an address lowers
  // back to the function, a place reads one region
  // word, anything else is !_ ; GET/PGET place seats
  // read the same machinery; invalid UTF-8 answers
  // U+FFFD; past the caps the process exits 98.
  const place = (n: number): Word => ["PLACE", 268435456 + n * 8];
  const forceShapes: [string, Word[], string, string, number][] = [
    ["force-len", [place(0), ["FORCE"], ["EMIT"], ["HALT"]],
      "abc", "3\n", 3],
    ["force-word", [place(2), ["FORCE"], ["EMIT"], ["HALT"]],
      "abc", "98\n", 98],
    ["force-beyond", [place(4), ["FORCE"], ["PRESENT"], ["HALT"]],
      "abc", "", 0],
    ["force-empty", [place(1), ["FORCE"], ["PRESENT"], ["HALT"]],
      "", "", 0],
    ["force-utf8", [place(1), ["FORCE"], ["EMIT"], ["HALT"]],
      "\u3042", "12354\n", 66],
    ["force-invalid", [place(1), ["FORCE"], ["EMIT"], ["HALT"]],
      "\ufffd", "65533\n", 253],
    ["force-void", [["VOID"], ["FORCE"], ["PRESENT"], ["HALT"]],
      "", "", 0],
    ["force-int", [lit(42), ["FORCE"], ["PRESENT"], ["HALT"]],
      "", "", 0],
    ["get-place", [place(0), lit(2), ["GET"], ["EMIT"], ["HALT"]],
      "abc", "98\n", 98],
    ["get-place-neg", [place(0), lit(-1), ["GET"],
      ["PRESENT"], ["HALT"]], "abc", "", 0],
    ["pget-place", [place(0), ["PGET", 1 << 20],
      ["EMIT"], ["HALT"]], "abc", "97\n", 97],
    ["force-cap", [place(0), ["FORCE"], ["HALT"]],
      "a".repeat(65537), "", 98],
  ];
  const forceBins = forceShapes.map(([tag, words]) => {
    const p: ForthProgram = { defs: new Map(), words };
    assert.ok(!emitAarch64(p, new Map()).open
      .some((o) => o.startsWith("aarch64:")), tag);
    return build(p, new Map(), tag);
  });
  const addrLower = emitAarch64({ defs: fnDefs, fns: fnFns, words: [
    ["CLOSURE", "inc:0"], ["ADDR"], ["FORCE"], ["ISFN"],
    ["HALT"]] }, new Map());
  assert.ok(!addrLower.open.some((o) => o.startsWith("aarch64:")));
  const addrLowerBin = build({ defs: fnDefs, fns: fnFns, words: [
    ["CLOSURE", "inc:0"], ["ADDR"], ["FORCE"], ["ISFN"],
    ["HALT"]] }, new Map(), "addr-lower");
  // Only the needed bodies are emitted: fib carries no
  // arena/seq body, a seq-only program carries alloc
  // and head_cell but no list_new/struct_new, and an
  // arena-only program carries no seq body.
  assert.ok(!a.text.includes("head_cell:"));
  assert.ok(!a.text.includes("alloc:"));
  const seqOnly = emitAarch64({ defs: new Map(), words: [
    ["LIT", 42], ["HEAD"], ["HALT"]] }, new Map()).text;
  assert.ok(seqOnly.includes("head_cell:"));
  assert.ok(seqOnly.includes("alloc:"));
  assert.ok(!seqOnly.includes("list_new:"));
  assert.ok(!seqOnly.includes("struct_new:"));
  const arenaOnly = emitAarch64({ defs: new Map(), words: [
    ["NIL"], ["HALT"]] }, new Map()).text;
  assert.ok(arenaOnly.includes("list_new:"));
  assert.ok(!arenaOnly.includes("head_cell:"));
  assert.ok(!arenaOnly.includes("struct_new:"));
  assert.ok(!arenaOnly.includes("slice_cell:"));
  const rangeOnly = emitAarch64({ defs: new Map(), words: [
    ["LIT", 1], ["LIT", 5], ["RANGE", 0], ["HALT"]] },
    new Map()).text;
  assert.ok(rangeOnly.includes("range_new:"));
  assert.ok(rangeOnly.includes("slice_cell:"));
  assert.ok(!rangeOnly.includes("head_cell:"));
  assert.ok(!rangeOnly.includes("get_cell:"));
  assert.ok(!rangeOnly.includes("rest_cell:"));
  const arithOnly = emitAarch64({ defs: new Map(), words: [
    ["LIT", 7], ["LIT", 2], ["DIV"], ["HALT"]] },
    new Map()).text;
  assert.ok(arithOnly.includes("arith_cell:"));
  assert.ok(!arithOnly.includes("neg_cell:"));
  assert.ok(!arithOnly.includes("xorval_cell:"));
  assert.ok(!arithOnly.includes("alloc:"));
  const negOnly = emitAarch64({ defs: new Map(), words: [
    ["LIT", 7], ["NEG"], ["HALT"]] }, new Map()).text;
  assert.ok(negOnly.includes("neg_cell:"));
  assert.ok(!negOnly.includes("arith_cell:"));
  assert.ok(!negOnly.includes("alloc:"));
  const foldOnly = emitAarch64({ defs: new Map(), words: [
    ["LIT", 1], ["LIT", 2], ["LIST", 2],
    ["FOLDOP", 0], ["HALT"]] }, new Map()).text;
  assert.ok(foldOnly.includes("foldop_cell:"));
  assert.ok(foldOnly.includes("arith_cell:"));
  assert.ok(foldOnly.includes("deep_eq:"));
  assert.ok(!foldOnly.includes("apply_cell:"));
  assert.ok(!foldOnly.includes("rowfinish_cell:"));
  assert.ok(!foldOnly.includes("list_append:"));
  assert.ok(!foldOnly.includes("fn_table:"));
  const addrOnly = emitAarch64({ defs: fnDefs, fns: fnFns, words: [
    ["CLOSURE", "inc:0"], ["ADDR"], ["HALT"]] },
    new Map()).text;
  assert.ok(addrOnly.includes("addr_cell:"));
  assert.ok(addrOnly.includes("closure_new:"));
  assert.ok(addrOnly.includes("fn_table:"));
  assert.ok(!addrOnly.includes("apply_cell:"));
  assert.ok(!addrOnly.includes("list_append:"));
  const emitOnly = emitAarch64({ defs: new Map(), words: [
    ["LIT", 42], ["EMIT"], ["HALT"]] }, new Map()).text;
  assert.ok(emitOnly.includes("emit_cell:"));
  assert.ok(emitOnly.includes("print_int:"));
  assert.ok(!emitOnly.includes("force_cell:"));
  assert.ok(!emitOnly.includes("stdin_word:"));
  assert.ok(!emitOnly.includes("alloc:"));
  const forceOnly = emitAarch64({ defs: new Map(), words: [
    ["PLACE", 268435456], ["FORCE"], ["HALT"]] },
    new Map()).text;
  assert.ok(forceOnly.includes("force_cell:"));
  assert.ok(forceOnly.includes("stdin_word:"));
  assert.ok(forceOnly.includes("stdin_ensure:"));
  assert.ok(!forceOnly.includes("emit_cell:"));
  assert.ok(!forceOnly.includes("alloc:"));
  const getOnly = emitAarch64({ defs: new Map(), words: [
    ["LIT", 1], ["LIT", 2], ["LIST", 2], ["LIT", 0],
    ["GET"], ["HALT"]] }, new Map()).text;
  assert.ok(getOnly.includes("get_cell:"));
  assert.ok(getOnly.includes("stdin_word:"));
  assert.ok(!getOnly.includes("force_cell:"));
  console.log(`codegen-direct aarch64 bytes: fib10=${statSync(fibBin).size}`);
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  assert.equal(spawnSync(qemu, [fibBin]).status, 55);
  assert.equal(spawnSync(qemu, [survBin]).status, 97);
  arenaShapes.forEach(([tag, , want], i) => {
    assert.equal(spawnSync(qemu, [arenaBins[i] as string]).status,
      want, tag);
  });
  seqShapes.forEach(([tag, , want], i) => {
    assert.equal(spawnSync(qemu, [seqBins[i] as string]).status,
      want, tag);
  });
  rangeShapes.forEach(([tag, , want], i) => {
    assert.equal(spawnSync(qemu, [rangeBins[i] as string]).status,
      want, tag);
  });
  arithShapes.forEach(([tag, , want], i) => {
    assert.equal(spawnSync(qemu, [arithBins[i] as string]).status,
      want, tag);
  });
  fnShapes.forEach(([tag, , want], i) => {
    assert.equal(spawnSync(qemu, [fnBins[i] as string]).status,
      want, tag);
  });
  emitShapes.forEach(([tag, , want], i) => {
    assert.equal(spawnSync(qemu, [emitBins[i] as string],
      { encoding: "utf8" }).stdout, want, tag);
  });
  forceShapes.forEach(([tag, , input, want, code], i) => {
    const r = spawnSync(qemu, [forceBins[i] as string],
      { input, encoding: "utf8", maxBuffer: 1 << 24 });
    assert.equal(r.stdout, want, tag);
    assert.equal(r.status, code, tag);
  });
  assert.equal(spawnSync(qemu, [addrLowerBin]).status, 1);
});

// A CLOSURE / CHECKFN naming a definition with no
// fn_table row is a named refusal on every target, never
// a placeholder code id (-1) baked into the stream: the
// over-removal shape snir-dead-def-elim must not be able
// to produce silently.
test("direct: CLOSURE/CHECKFN to a missing definition refuses by name", () => {
  const missingClosure: ForthProgram = {
    defs: new Map(),
    words: [["CLOSURE", "ghost:0"], ["DROP"], ["LIT", 0], ["HALT"]],
  };
  const missingCheckfn: ForthProgram = {
    defs: new Map([["id", [["PICK", 0], ["SLIDE", 1], ["RET"]]]]),
    fns: new Map([["id", { arity: 1, captures: 0, kind: "identity" }]]),
    words: [["VOID"], ["CHECKFN", "id:voidFn"], ["DROP"],
      ["LIT", 0], ["HALT"]],
  };
  for (const [tag, emit] of [
    ["x64", emitX64], ["aarch64", emitAarch64], ["llvm", emitLlvm],
  ] as const) {
    assert.throws(() => emit(missingClosure, new Map()),
      /CLOSURE names definition ghost.*dead-def-code-id-unknown/u, tag);
    assert.throws(() => emit(missingCheckfn, new Map()),
      /CHECKFN names definition voidFn.*dead-def-code-id-unknown/u, tag);
  }
});

// snir-self-tail-jmp firing condition, hand streams: the
// jump stands only for CALL <self>, SLIDE arity, RET at
// the stream end with a plain mouth-only frame. Every
// other shape keeps its call/dispatch (named declines in
// selfTailJmpArity: self-tail-mutual / -apply / -frame /
// -branch), on both direct targets.
test("direct: snir-self-tail-jmp fires only on the plain self tail", () => {
  const prog = (
    body: Word[], info?: { arity: number; captures: number;
      kind?: "plain" | "pattern" },
  ): ForthProgram => ({
    defs: new Map([["f", body]]),
    ...(info ? { fns: new Map([["f", info]]) } : {}),
    words: [["LIT", 1], ["CALL", "f"], ["EMIT"], ["DROP"],
      ["LIT", 0], ["HALT"]],
  });
  const tail: Word[] = [["PICK", 0], ["CALL", "f"],
    ["SLIDE", 1], ["RET"]];
  const fires = prog(tail, { arity: 1, captures: 0, kind: "plain" });
  assert.deepEqual(emitX64(fires, new Map()).selfTailJmp, ["f"]);
  assert.deepEqual(emitAarch64(fires, new Map()).selfTailJmp, ["f"]);
  const declines: [string, ForthProgram][] = [
    // No FnInfo: frame shape unknown, never guessed.
    ["no-info", prog(tail)],
    // Pattern frame: SLIDE past the arity (projections).
    ["pattern-frame", prog(
      [["PICK", 0], ["CALL", "f"], ["SLIDE", 3], ["RET"]],
      { arity: 1, captures: 0, kind: "pattern" })],
    // Captures stand in the frame before the mouths.
    ["captures", prog(
      [["PICK", 0], ["CALL", "f"], ["SLIDE", 2], ["RET"]],
      { arity: 1, captures: 1, kind: "plain" })],
    // Arity 0: nothing to move, the bound stands.
    ["arity0", prog([["CALL", "f"], ["RET"]],
      { arity: 0, captures: 0, kind: "plain" })],
    // Non-tail: work stands after the CALL.
    ["non-tail", prog(
      [["PICK", 0], ["CALL", "f"], ["LIT", 1], ["ADD"],
       ["SLIDE", 1], ["RET"]],
      { arity: 1, captures: 0, kind: "plain" })],
    // APPLY tail: dispatch through a runtime cell.
    ["apply-tail", prog(
      [["CLOSURE", "f:0"], ["PICK", 1], ["APPLY", 0],
       ["SLIDE", 1], ["RET"]],
      { arity: 1, captures: 0, kind: "plain" })],
  ];
  for (const [tag, p] of declines) {
    assert.deepEqual(emitX64(p, new Map()).selfTailJmp, [], tag);
    assert.deepEqual(emitAarch64(p, new Map()).selfTailJmp, [], tag);
  }
});

// snir-typed-foldop-int (区切り3a, 2026-12-27): the seat
// wiring (Fn identity seat + APPLY seat transfer +
// synthetic entry join + escape decline) lets a pin-closed
// [Int ~Int] seat reach the synthetic fold definition, and
// its FOLDOP (+,-,*) lowers to the typed loop helper
// foldop_int_cell on both direct targets. Result seat
// stays MaybeInt (empty vessel is !_); the word stream is
// untouched. Declines stay named: unpinned/literal seats
// ride Cell, an escaped closure declines by
// synthetic-seat-escape, and Float/divmod/compare/Char-Str/
// Maybe-input seats name their open instead of silently
// riding the Cell helper.
test("direct: snir-typed-foldop-int fires on the pin-closed seat", () => {
  const src = "sum: xs? [+] xs\nmain: sum [1 2 3]";
  const st = runStTest(src, "sum [1 2 3] = 6");
  const { pins: stPins } = snirPinsFromSt(st.pins);
  const { prog } = emitSnir(src, new Set(stPins.keys()),
    { preevaluate: false });
  const x = emitX64(prog, stPins);
  const a = emitAarch64(prog, stPins);
  assert.deepEqual(x.typedFoldop, ["capture$fold0"]);
  assert.deepEqual(a.typedFoldop, ["capture$fold0"]);
  // LLVM comparison route keeps foldop_cell by name.
  assert.deepEqual(emitLlvm(prog, stPins).typedFoldop, []);
  assert.ok(x.text.includes("\tcall foldop_int_cell"));
  assert.ok(a.text.includes("\tbl foldop_int_cell"));
  assert.ok(a.text.includes("foldop_int_cell:"));
  // The typed loop spends zero calls per element: no call
  // stands in the helper body at all (the lodging guard
  // tail-jumps to foldop_cell), where the Cell helper
  // spends cell_push x2 + arith_cell per element.
  const xBody = x.text.slice(x.text.indexOf("\nfoldop_int_cell:"),
    x.text.indexOf("\n# foldop_cell:"));
  assert.ok(!xBody.includes("\tcall "), xBody);
  const aStart = a.text.indexOf("\nfoldop_int_cell:");
  const aBody = a.text.slice(aStart,
    a.text.indexOf(".Lfti_a_void:", aStart) + 80);
  assert.ok(!aBody.includes("\tbl "), aBody);
  assert.ok(aBody.includes("\tb.ne foldop_cell"), aBody);
  // Seat closed end to end: no fold open stands.
  assert.ok(!x.open.some((o) => o.includes("capture$fold0")),
    x.open.join("; "));
  // APPLY seat transfer: the fold result reaches the
  // downstream ADD as MaybeInt, not an open Cell, and
  // snir-maybe-int-arith (区切り4a) reads that ADD
  // typed beside the present 10: no AArch64 refusal.
  const addSrc = "f: xs? ([+] xs) + 10\nmain: f [1 2 3]";
  const addPins = new Map<string, Pin>([
    ["f", { in: ["[Int ~Int]"], out: ["Int"] }],
  ]);
  const addProg = emitSnir(addSrc, new Set(addPins.keys()),
    { preevaluate: false }).prog;
  const addX = emitX64(addProg, addPins);
  assert.deepEqual(addX.typedFoldop, ["capture$fold0"]);
  assert.ok(!addX.open.some((o) => o.includes("ADD consumes")),
    addX.open.join("; "));
  assert.deepEqual(addX.maybeIntArith, ["f"]);
  assert.ok(!emitAarch64(addProg, addPins).open
    .some((o) => o.includes("aarch64: ADD")));
  // Two synthetic folds in one program both fire.
  const twoPins = new Map<string, Pin>([
    ["sum", { in: ["[Int ~Int]"], out: ["Int"] }],
    ["prod", { in: ["[Int ~Int]"], out: ["Int"] }],
  ]);
  const two = emitSnir(
    "sum: xs? [+] xs\nprod: xs? [*] xs\n" +
    "main: (sum [1 2]) + (prod [3 4])",
    new Set(twoPins.keys()), { preevaluate: false }).prog;
  assert.deepEqual(emitX64(two, twoPins).typedFoldop,
    ["capture$fold0", "capture$fold2"]);
});

test("direct: snir-typed-foldop-int declines stay named", () => {
  const pin = (inn: Pin["in"][number], out: Pin["out"][number]) =>
    new Map<string, Pin>([["f", { in: [inn], out: [out] }]]);
  const sumPin = new Map<string, Pin>([
    ["sum", { in: ["[Int ~Int]"], out: ["Int"] }],
  ]);
  const cases: [string, string, Map<string, Pin>, string][] = [
    // No pin: the entry seat never closes.
    ["unpinned", "sum: xs? [+] xs\nmain: sum [1 2 3]",
      new Map(), "FOLDOP of open cell"],
    // Vessel literal straight in: ROWFINISH seat is Cell
    // (exact-length seat is 区切り4).
    ["literal", "main: [+] [1 2 3]", new Map(),
      "FOLDOP of open cell"],
    // The same synthetic fold also fed an unpinned seat:
    // the entry join declines to Cell.
    ["mixed-seat",
      "sum: xs? [+] xs\nother: ys? [+] ys\n" +
      "main: (sum [1 2]) + (other [3 4])",
      sumPin, "FOLDOP of open cell"],
    // Closure handed to a consumer that applies it at a
    // seat the wiring never sees: escape decline.
    ["escape-arg",
      "sum: xs? [+] xs\ng: f? f [10 20]\n" +
      "main: (sum [1 2]) + (g [+])",
      sumPin, "synthetic-seat-escape: capture$fold0"],
    // Closure returned from a definition: escape decline.
    ["escape-return",
      "sum: xs? [+] xs\nmk: [+]\n" +
      "main: (sum [1 2]) + ((mk) [10 20])",
      sumPin, "synthetic-seat-escape: capture$fold0"],
    ["float", "f: xs? [+] xs\nmain: f [1.5 2.5]",
      pin("[Float ~Float]", "Float"), "typed-foldop-float"],
    ["divmod", "f: xs? [/] xs\nmain: f [8 2]",
      pin("[Int ~Int]", "Int"), "typed-foldop-divmod"],
    ["compare", "f: xs? [<] xs\nmain: f [3 1]",
      pin("[Int ~Int]", "Int"), "typed-foldop-compare"],
    ["char-str", "f: xs? [+] xs\nmain: f `ab`",
      pin("Str", "Int"), "typed-foldop-char-str"],
    ["maybe-input", "f: xs? [+] xs\nmain: f [1 2]",
      pin("Maybe<[Int ~Int]>", "Int"), "foldop-input-maybe"],
    // Map pf stays Cell in 3a: the pf MUL open is 3b's.
    ["map-pf", "f: xs? [* 2,] xs\nmain: f [1 2 3]",
      pin("[Int ~Int]", "[Int ~Int]"),
      "MUL consumes open cell"],
  ];
  for (const [tag, src, pins, named] of cases) {
    const { prog } = emitSnir(src, new Set(pins.keys()),
      { preevaluate: false });
    for (const emit of [emitX64, emitAarch64]) {
      const r = emit(prog, pins);
      assert.deepEqual(r.typedFoldop, [], tag);
      assert.ok(r.open.some((o) => o.includes(named)),
        `${tag}: ${r.open.join("; ")}`);
    }
  }
});

// Hand streams for value agreement: f is the pin-closed
// mouth, capture$foldN the synthetic fold definition the
// emitter writes. Main calls f and prints the answer.
const foldHandProg = (op: number, mainWords: Word[]): ForthProgram => ({
  defs: new Map<string, Word[]>([
    ["f", [["CLOSURE", `capture$fold${op}:0`], ["PICK", 1],
      ["APPLY", 0], ["SLIDE", 1], ["RET"]]],
    [`capture$fold${op}`, [["PICK", 0], ["FOLDOP", op],
      ["SLIDE", 1], ["RET"]]],
  ]),
  fns: new Map([
    ["f", { arity: 1, captures: 0, kind: "plain" as const }],
    [`capture$fold${op}`,
      { arity: 1, captures: 0, kind: "fold" as const }],
  ]),
  words: mainWords,
});
const foldHandPins = new Map<string, Pin>([
  ["f", { in: ["[Int ~Int]"], out: ["Int"] }],
]);
const foldLit = (n: number): Word => ["LIT", n];
const foldList = (...xs: number[]): Word[] =>
  [...xs.map(foldLit), ["LIST", xs.length]];
const foldCallPrint: Word[] =
  [["CALL", "f"], ["EMIT"], ["DROP"], foldLit(0), ["HALT"]];
// [tag, op, main words, pins, typed?, stdout]
const foldCases: [string, number, Word[], Map<string, Pin>,
  boolean, string][] = [
  ["sum", 0, [...foldList(1, 2, 3, 4), ...foldCallPrint],
    foldHandPins, true, "10\n"],
  ["sub", 1, [...foldList(10, 1, 2), ...foldCallPrint],
    foldHandPins, true, "7\n"],
  ["mul-neg", 2, [...foldList(-3, 4, -5), ...foldCallPrint],
    foldHandPins, true, "60\n"],
  // Empty vessel is !_ (MaybeInt result, present 0).
  ["empty", 0, [["NIL"], ["CALL", "f"], ["PRESENT"],
    ["EMIT"], ["DROP"], foldLit(0), ["HALT"]],
    foldHandPins, true, "0\n"],
  ["single", 2, [...foldList(42), ...foldCallPrint],
    foldHandPins, true, "42\n"],
  // View lodging (TAIL of a list): offset reads stand.
  ["view-tail", 0, [...foldList(0, 10, 20, 30), ["TAIL"],
    ...foldCallPrint], foldHandPins, true, "60\n"],
  // Wrapping i64, bit-equal to the Cell helper.
  ["wrap", 2, [...foldList(1000000007, 1000000007,
    1000000007), ...foldCallPrint],
    foldHandPins, true, "-4377642754154037417\n"],
  // Lodging guard: outside the pin contract the input
  // cell falls back to foldop_cell untouched, so the
  // Cell survival reading stands (Str chars sum, a
  // scalar is its own fold, !_ is !_).
  ["lodging-str", 0, [["CLIT", 97], ["CLIT", 98],
    ["STRMAKE", 2], ...foldCallPrint],
    foldHandPins, true, "195\n"],
  ["lodging-str-view", 0, [["CLIT", 97], ["CLIT", 98],
    ["CLIT", 99], ["STRMAKE", 3], ["TAIL"],
    ...foldCallPrint], foldHandPins, true, "197\n"],
  ["lodging-scalar", 0, [foldLit(42), ...foldCallPrint],
    foldHandPins, true, "42\n"],
  ["lodging-void", 2, [["VOID"], ...foldCallPrint],
    foldHandPins, true, ""],
  // !_ elements ride the decline path (no pin, Cell
  // helper): the survival law stands exactly as before.
  ["void-elem-decline", 2, [["VOID"], foldLit(7),
    ["LIST", 2], ...foldCallPrint], new Map(), false, "7\n"],
  ["void-elem-mid-decline", 2, [foldLit(3), ["VOID"],
    foldLit(4), ["LIST", 3], ...foldCallPrint],
    new Map(), false, "12\n"],
];

test("direct: snir-typed-foldop-int values agree on x64", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-fold-x64-"));
  for (const [tag, op, words, pins, typed, want] of foldCases) {
    const prog = foldHandProg(op, words);
    const x = emitX64(prog, pins);
    assert.deepEqual(x.typedFoldop,
      typed ? [`capture$fold${op}`] : [], tag);
    const path = join(dir, tag);
    writeFileSync(path, assembleElfX64(x.text));
    chmodSync(path, 0o755);
    const run = spawnSync(path, [], { encoding: "utf8" });
    assert.equal(run.status, 0, `${tag}: exit ${run.status}`);
    assert.equal(run.stdout, want, tag);
  }
});

test("direct: snir-typed-foldop-int values agree on aarch64", (t) => {
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "sign-fold-a64-"));
  for (const [tag, op, words, pins, typed, want] of foldCases) {
    const prog = foldHandProg(op, words);
    const a = emitAarch64(prog, pins);
    assert.deepEqual(a.typedFoldop,
      typed ? [`capture$fold${op}`] : [], tag);
    const path = join(dir, tag);
    writeFileSync(path, assembleElfAarch64(a.text));
    chmodSync(path, 0o755);
    const run: { status: number | null; stdout: string } =
      spawnSync(qemu as string, [path], { encoding: "utf8" });
    assert.equal(run.status, 0, `${tag}: exit ${run.status}`);
    assert.equal(run.stdout, want, tag);
  }
});

// Driver real entrance: bin/sign.mjs --direct collects the
// sum pin from the sibling .st, and the stdin-length term
// keeps main at runtime (pre-evaluation declines on the
// address literal), so the typed fold really runs in the
// produced ELF. The open ledger carries no fold seat.
test("direct: snir-typed-foldop-int through the --direct driver", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const driver = join(root, "bin", "sign.mjs");
  const dir = mkdtempSync(join(tmpdir(), "sign-fold-driver-"));
  writeFileSync(join(dir, "main.sn"),
    "io@~\nsum: xs? [+] xs\n" +
    "main: sum [1 2 (ask 8x10000000)]\n");
  writeFileSync(join(dir, "main.st"), "sum [1 2 3] = 6\n");
  const progPath = join(dir, "prog");
  const built = spawnSync("node",
    [driver, "--direct", join(dir, "main.sn"), "-o", progPath],
    { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  assert.ok(!built.stderr.includes("capture$fold0"),
    built.stderr);
  assert.ok(!built.stderr.includes("FOLDOP"), built.stderr);
  const run = spawnSync(progPath, [],
    { input: "abcd", encoding: "utf8" });
  assert.equal(run.status, 0);
  assert.equal(run.stdout, "7\n"); // 1 + 2 + stdin length 4
});

// snir-maybe-int-arith (区切り4a, 2026-12-27): PGET of a
// vessel seat projects to Maybe<element seat>, and
// ADD/SUB/MUL/LT/LE/EQ/DEQ/JZ on Int/MaybeInt seats
// lower inline on both direct targets -- one tag read
// per MaybeInt side, then the survival select, exactly
// arith_cell's reading (arithmetic beside !_ answers
// the surviving side as it stands, a comparison beside
// !_ answers !_, JZ jumps only on a present Int zero).
// The result seat refines by the same law: MaybeInt
// beside a present Int answers Int, so the downstream
// present check the seat already carries drops out.
// Declines stay named: maybe Float/Char arithmetic and
// struct/range projections ride Cell by name, and
// DIV/MOD stay Cell (4b) without this slice widening
// their result-seat root.
const maybeLit = (n: number): Word => ["LIT", n];
const maybeList = (...xs: number[]): Word[] =>
  [...xs.map(maybeLit), ["LIST", xs.length]];
const maybePrint: Word[] =
  [["EMIT"], ["DROP"], maybeLit(0), ["HALT"]];
const maybePresentPrint: Word[] =
  [["PRESENT"], ...maybePrint];
const vesselPin = new Map<string, Pin>([
  ["f", { in: ["[Int ~Int]"], out: ["Int"] }],
]);
// [tag, main words, defs, pins, maybeIntArith sites, stdout]
const maybeCases: [string, Word[], [string, Word[]][],
  Map<string, Pin>, string[], string][] = [
  ["add-left-present",
    [...maybeList(7), ["HEAD"], maybeLit(10), ["ADD"],
     ...maybePrint], [], new Map(), ["main"], "17\n"],
  ["add-left-empty",
    [["NIL"], ["HEAD"], maybeLit(10), ["ADD"],
     ...maybePrint], [], new Map(), ["main"], "10\n"],
  ["sub-left-empty",
    [["NIL"], ["HEAD"], maybeLit(10), ["SUB"],
     ...maybePrint], [], new Map(), ["main"], "10\n"],
  ["sub-right-empty",
    [maybeLit(10), ["NIL"], ["HEAD"], ["SUB"],
     ...maybePrint], [], new Map(), ["main"], "10\n"],
  ["mul-left-empty",
    [["NIL"], ["HEAD"], maybeLit(7), ["MUL"],
     ...maybePrint], [], new Map(), ["main"], "7\n"],
  ["mul-both-present",
    [...maybeList(6), ["HEAD"], ...maybeList(7), ["HEAD"],
     ["MUL"], ...maybePrint],
    [], new Map(), ["main"], "42\n"],
  ["add-both-void",
    [["NIL"], ["HEAD"], ["NIL"], ["HEAD"], ["ADD"],
     ...maybePresentPrint], [], new Map(), ["main"], "0\n"],
  ["add-both-left-void",
    [["NIL"], ["HEAD"], ...maybeList(5), ["HEAD"], ["ADD"],
     ...maybePrint], [], new Map(), ["main"], "5\n"],
  ["add-both-right-void",
    [...maybeList(5), ["HEAD"], ["NIL"], ["HEAD"], ["ADD"],
     ...maybePrint], [], new Map(), ["main"], "5\n"],
  ["lt-present",
    [...maybeList(3), ["HEAD"], maybeLit(5), ["LT"],
     ...maybePrint], [], new Map(), ["main"], "1\n"],
  ["lt-void",
    [["NIL"], ["HEAD"], maybeLit(5), ["LT"],
     ...maybePresentPrint], [], new Map(), ["main"], "0\n"],
  ["eq-void-right",
    [maybeLit(5), ["NIL"], ["HEAD"], ["EQ"],
     ...maybePresentPrint], [], new Map(), ["main"], "0\n"],
  ["deq-present",
    [...maybeList(5), ["HEAD"], maybeLit(5), ["DEQ"],
     ...maybePrint], [], new Map(), ["main"], "1\n"],
  ["le-void-both",
    [["NIL"], ["HEAD"], ["NIL"], ["HEAD"], ["LE"],
     ...maybePresentPrint], [], new Map(), ["main"], "0\n"],
  // JZ on MaybeInt: !_ and a nonzero present fall
  // through, a present zero jumps.
  ["jz-void",
    [["NIL"], ["HEAD"], ["JZ", 5], maybeLit(1), ["JMP", 6],
     maybeLit(2), ...maybePrint],
    [], new Map(), ["main"], "1\n"],
  ["jz-zero",
    [...maybeList(0), ["HEAD"], ["JZ", 6], maybeLit(1),
     ["JMP", 7], maybeLit(2), ...maybePrint],
    [], new Map(), ["main"], "2\n"],
  ["jz-nonzero",
    [...maybeList(3), ["HEAD"], ["JZ", 6], maybeLit(1),
     ["JMP", 7], maybeLit(2), ...maybePrint],
    [], new Map(), ["main"], "1\n"],
  // Result-seat refinement: MaybeInt beside Int answers
  // Int, so the second ADD is present-typed and records
  // no second maybe site; MaybeInt beside MaybeInt
  // stays MaybeInt, so the second ADD records again.
  ["refined-then-add",
    [["NIL"], ["HEAD"], maybeLit(10), ["ADD"], maybeLit(1),
     ["ADD"], ...maybePrint],
    [], new Map(), ["main"], "11\n"],
  ["both-maybe-then-add",
    [["NIL"], ["HEAD"], ...maybeList(5), ["HEAD"], ["ADD"],
     maybeLit(1), ["ADD"], ...maybePrint],
    [], new Map(), ["main", "main"], "6\n"],
  // GET absent / present feeding the typed ADD.
  ["get-absent",
    [...maybeList(1, 2), ["CALL", "f"], ...maybePrint],
    [["f", [["DUP"], maybeLit(5), ["GET"], maybeLit(10),
      ["ADD"], ["SLIDE", 1], ["RET"]]]],
    vesselPin, ["f"], "10\n"],
  ["get-present",
    [...maybeList(1, 2, 3, 4, 5, 6), ["CALL", "f"],
     ...maybePrint],
    [["f", [["DUP"], maybeLit(5), ["GET"], maybeLit(10),
      ["ADD"], ["SLIDE", 1], ["RET"]]]],
    vesselPin, ["f"], "16\n"],
  // PGET projection: present element, empty vessel, and
  // a !_ element (outside the pin contract at runtime;
  // the tag check stands, so the survival answer does).
  ["pget-present",
    [...maybeList(7, 8), ["CALL", "f"], ...maybePrint],
    [["f", [["DUP"], ["PGET", 0], maybeLit(10), ["ADD"],
      ["SLIDE", 1], ["RET"]]]],
    vesselPin, ["f"], "17\n"],
  ["pget-empty",
    [["NIL"], ["CALL", "f"], ...maybePrint],
    [["f", [["DUP"], ["PGET", 0], maybeLit(10), ["ADD"],
      ["SLIDE", 1], ["RET"]]]],
    vesselPin, ["f"], "10\n"],
  ["pget-void-elem",
    [["VOID"], maybeLit(7), ["LIST", 2], ["CALL", "f"],
     ...maybePrint],
    [["f", [["DUP"], ["PGET", 0], maybeLit(10), ["ADD"],
      ["SLIDE", 1], ["RET"]]]],
    vesselPin, ["f"], "10\n"],
  ["head-void-elem",
    [["VOID"], maybeLit(7), ["LIST", 2], ["CALL", "f"],
     ...maybePrint],
    [["f", [["DUP"], ["HEAD"], maybeLit(10), ["ADD"],
      ["SLIDE", 1], ["RET"]]]],
    vesselPin, ["f"], "10\n"],
];
const maybeProgOf = (
  words: Word[], defs: [string, Word[]][],
): ForthProgram => ({ defs: new Map(defs), words });

test("direct: snir-maybe-int-arith fires, values agree on x64", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-maybe-x64-"));
  for (const [tag, words, defs, pins, sites, want]
    of maybeCases) {
    const prog = maybeProgOf(words, defs);
    const x = emitX64(prog, pins);
    assert.deepEqual(x.maybeIntArith, sites, tag);
    const path = join(dir, tag);
    writeFileSync(path, assembleElfX64(x.text));
    chmodSync(path, 0o755);
    const run = spawnSync(path, [], { encoding: "utf8" });
    assert.equal(run.status, 0, `${tag}: exit ${run.status}`);
    assert.equal(run.stdout, want, tag);
  }
  // LLVM comparison route keeps arith_cell by name and
  // records no firing (maybe-int-arith-llvm).
  const [, firstWords, firstDefs, firstPins] =
    maybeCases[0] as (typeof maybeCases)[number];
  const l = emitLlvm(maybeProgOf(firstWords, firstDefs),
    firstPins);
  assert.deepEqual(l.maybeIntArith, []);
  assert.ok((l.text.split("define i32 @main()")[1] as string)
    .includes("@arith_cell("));
});

test("direct: snir-maybe-int-arith values agree on aarch64", (t) => {
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "sign-maybe-a64-"));
  for (const [tag, words, defs, pins, sites, want]
    of maybeCases) {
    const a = emitAarch64(maybeProgOf(words, defs), pins);
    assert.deepEqual(a.maybeIntArith, sites, tag);
    // The Cell-seat refusal is gone on this whole set:
    // no exit-97 site stands in any of these streams.
    assert.ok(!a.open.some((o) => o.startsWith("aarch64:")),
      `${tag}: ${a.open.join("; ")}`);
    const path = join(dir, tag);
    writeFileSync(path, assembleElfAarch64(a.text));
    chmodSync(path, 0o755);
    const run: { status: number | null; stdout: string } =
      spawnSync(qemu as string, [path], { encoding: "utf8" });
    assert.equal(run.status, 0, `${tag}: exit ${run.status}`);
    assert.equal(run.stdout, want, tag);
  }
});

// The walk sum shape: pattern projection PGET feeds the
// recursive ADD, and x's present never needs proving --
// the MaybeInt seat plus the survival select carry it.
// The AArch64 ADD refusal that stood here is gone.
test("direct: snir-maybe-int-arith closes the walk sum ADD", () => {
  const src = "sum: [x ~xs]?\n\txs ' 0: x + (sum xs)\n\tx\n" +
    "main: sum [1 2 3]\n";
  const st = runStTest(src, "sum [1 2 3] == 6\nsum [5] == 5\n");
  const { pins } = snirPinsFromSt(st.pins);
  const { prog } = emitSnir(src, new Set(pins.keys()),
    { preevaluate: false });
  const x = emitX64(prog, pins);
  const a = emitAarch64(prog, pins);
  assert.deepEqual(x.maybeIntArith, ["sum"]);
  assert.deepEqual(a.maybeIntArith, ["sum"]);
  assert.ok(!x.open.some((o) => o.includes("sum:")),
    x.open.join("; "));
  assert.ok(!a.open.some((o) => o.startsWith("aarch64:")),
    a.open.join("; "));
  const dir = mkdtempSync(join(tmpdir(), "sign-maybe-walk-"));
  const xPath = join(dir, "walk-x64");
  writeFileSync(xPath, assembleElfX64(x.text));
  chmodSync(xPath, 0o755);
  const runX = spawnSync(xPath, [], { encoding: "utf8" });
  assert.equal(runX.status, 0);
  assert.equal(runX.stdout, "6\n");
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (qemu) {
    const aPath = join(dir, "walk-a64");
    writeFileSync(aPath, assembleElfAarch64(a.text));
    chmodSync(aPath, 0o755);
    const runA = spawnSync(qemu, [aPath], { encoding: "utf8" });
    assert.equal(runA.status, 0);
    assert.equal(runA.stdout, "6\n");
  }
});

test("direct: snir-maybe-int-arith declines stay named", () => {
  const struct = (...pairs: [number, number][]): Word[] =>
    [...pairs.flatMap(([id, v]) => [maybeLit(id), maybeLit(v)]),
     ["STRUCT", pairs.length]];
  // [tag, prog, pins, named open, x64 stdout]
  const cases: [string, ForthProgram, Map<string, Pin>,
    string, string][] = [
    ["maybe-float",
      { defs: new Map(), words: [["FLIT", 1.5], ["LIST", 1],
        ["HEAD"], ["FLIT", 2.5], ["ADD"],
        ...maybePresentPrint] },
      new Map(), "maybe-float-arith", "1\n"],
    ["maybe-char",
      { defs: new Map(), words: [["CLIT", 97], ["STRMAKE", 1],
        ["HEAD"], maybeLit(1), ["ADD"], ...maybePrint] },
      new Map(), "maybe-char-arith", "b\n"],
    // The maybe vessel seat carries its element seat:
    // HEAD of a maybe Float vessel is MaybeFloat and
    // declines, never a MaybeInt reading of Float bits.
    ["maybe-float-vessel-head",
      { defs: new Map([["f", [["DUP"], ["HEAD"],
          ["FLIT", 1], ["ADD"], ["SLIDE", 1], ["RET"]]]]),
        words: [["FLIT", 1.5], ["LIST", 1], ["CALL", "f"],
          ...maybePresentPrint] },
      new Map<string, Pin>([
        ["f", { in: ["Maybe<[Float ~Float]>"], out: ["Float"] }]]),
      "maybe-float-arith", "1\n"],
    ["getfield-struct",
      { defs: new Map(), words: [...struct([1, 41]),
        ["GETFIELD", 1], maybeLit(1), ["ADD"],
        ...maybePrint] },
      new Map(), "getfield-field-seat", "42\n"],
    ["pget-struct",
      { defs: new Map(), words: [...struct([1, 41]),
        ["PGET", 1], maybeLit(1), ["ADD"], ...maybePrint] },
      new Map(), "pget-struct-field-seat", "42\n"],
    // DIV/MOD stay Cell in 4a (4b owns their typed form
    // and result seat); the value reading stands.
    ["div-cell",
      { defs: new Map(), words: [maybeLit(7), maybeLit(2),
        ["DIV"], maybeLit(1), ["ADD"], ...maybePrint] },
      new Map(), "", "4\n"],
    ["div-zero",
      { defs: new Map(), words: [maybeLit(7), maybeLit(0),
        ["DIV"], ...maybePresentPrint] },
      new Map(), "", "0\n"],
  ];
  const dir = mkdtempSync(join(tmpdir(), "sign-maybe-decline-"));
  for (const [tag, prog, pins, named, want] of cases) {
    const x = emitX64(prog, pins);
    assert.deepEqual(x.maybeIntArith, [], tag);
    if (named) {
      assert.ok(x.open.some((o) => o.includes(named)),
        `${tag}: ${x.open.join("; ")}`);
      // The decline is a Cell seat on AArch64: refused
      // by name there, answered by arith_cell on x64.
      assert.ok(emitAarch64(prog, pins).open
        .some((o) => o.includes("aarch64: ADD Cell seat")),
        tag);
    }
    const path = join(dir, tag);
    writeFileSync(path, assembleElfX64(x.text));
    chmodSync(path, 0o755);
    const run = spawnSync(path, [], { encoding: "utf8" });
    assert.equal(run.status, 0, `${tag}: exit ${run.status}`);
    assert.equal(run.stdout, want, tag);
  }
});

// Driver real entrance: the walk sum pattern through
// --direct on both targets; the stdin-length term keeps
// main at runtime, and the ledger carries no sum ADD /
// PRESENT open and no AArch64 refusal for it.
test("direct: snir-maybe-int-arith through the --direct driver", (t) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const driver = join(root, "bin", "sign.mjs");
  const dir = mkdtempSync(join(tmpdir(), "sign-maybe-driver-"));
  writeFileSync(join(dir, "main.sn"),
    "io@~\nsum: [x ~xs]?\n\txs ' 0: x + (sum xs)\n\tx\n" +
    "main: sum [1 2 (ask 8x10000000)]\n");
  writeFileSync(join(dir, "main.st"),
    "sum [1 2 3] = 6\nsum [5] = 5\n");
  const progPath = join(dir, "prog");
  const built = spawnSync("node",
    [driver, "--direct", join(dir, "main.sn"), "-o", progPath],
    { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  assert.ok(!built.stderr.includes("sum: ADD"), built.stderr);
  assert.ok(!built.stderr.includes("PRESENT of open cell"),
    built.stderr);
  const run = spawnSync(progPath, [],
    { input: "abcd", encoding: "utf8" });
  assert.equal(run.status, 0);
  assert.equal(run.stdout, "7\n"); // 1 + 2 + stdin length 4
  const aPath = join(dir, "prog-a64");
  const builtA = spawnSync("node",
    [driver, "--direct", "--target", "aarch64",
     join(dir, "main.sn"), "-o", aPath],
    { encoding: "utf8" });
  assert.equal(builtA.status, 0, builtA.stderr);
  assert.ok(!builtA.stderr.includes("aarch64: ADD"),
    builtA.stderr);
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  const runA = spawnSync(qemu, [aPath],
    { input: "abcd", encoding: "utf8" });
  assert.equal(runA.status, 0);
  assert.equal(runA.stdout, "7\n");
});
