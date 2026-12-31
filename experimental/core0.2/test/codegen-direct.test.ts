import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import {
  emitAarch64, emitLlvm, emitRiscv64, emitX64,
  SNIR_CELL_RELATION,
  SNIR_LOWERING,
  SNIR_TARGET_ORDER, snirDirectTargetOpen, type Pin,
} from "../src/codegen-direct.js";
import {
  SNIR_WORD_NAMES, type ForthProgram, type Word,
} from "../src/snir.js";
import { assembleElfAarch64 } from "../src/elf-aarch64.js";
import { assembleElfRiscv64 } from "../src/elf-riscv64.js";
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
  // The survival ADD (7 + !_) types by the absent
  // seat since present-narrowing's void lowering
  // (区切り4f): no Cell word stands in this program.
  assert.equal(x.cellWords, 0, "survival ADD typed");
  // h feeds HEAD's Maybe<[Int ~Int]> into f's present
  // pin mouth twice: h's entry is its plain pin seat
  // (the counted-length candidate [[Int]]@=2 stands
  // under it, entry inference widens past a pin but
  // never narrows below it), so entry inference
  // (区切り4e) widens f's effective entry to the Maybe
  // vessel seat and its result to MaybeInt, closing
  // the pin-entry-maybe-call boundary 4b named; the
  // record keeps the pin assert and the widened
  // execution entry apart (pin-entry-widened /
  // pin-out-widened), and the widening itself stands
  // in the open ledger.
  assert.deepEqual(x.open, [
    "def f pin-entry-widened, effective entry seats " +
      "[Maybe<[Int ~Int]>] widen past pin [[Int ~Int]]; " +
      "pin assert stands, execution entry rides the join",
  ]);
  assert.deepEqual(x.inferredEntry, [
    "f: [Maybe<[Int ~Int]>] -> [MaybeInt] " +
      "(call 4, apply 0) pin-entry-widened pin-out-widened",
    "h: [[[Int]]] -> [MaybeInt] " +
      "(call 1, apply 0) pin-out-widened",
  ]);
  // Without pins the same stream infers h's entry at
  // its counted length with the inner bound kept
  // ([[Int ~Int]@=2 ~[Int ~Int]@=2]@=2,
  // product-claim-vocab), HEAD/
  // TAIL/HEAD project present elements, and f's entry
  // closes plain with no Maybe widening.
  const open = emitX64(prog, new Map());
  assert.deepEqual(open.open, []);
  assert.deepEqual(open.inferredEntry, [
    "f: [[Int ~Int]] -> [MaybeInt] (call 4, apply 0)",
    "h: [[[Int ~Int]@=2 ~[Int ~Int]@=2]@=2] -> [MaybeInt] (call 1, apply 0)",
  ]);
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
  // DIV/MOD/NEG/XORVAL are typed-or-cell since
  // snir-typed-divmod-neg-xorval (区切り4b): Int seats
  // inline on the direct targets, the Cell helper
  // stands as fallback on every target, so unlike ADD
  // no seat of theirs refuses on AArch64.
  assert.deepEqual(SNIR_LOWERING['DIV'], {
    x64: "typed-or-cell", llvm: "typed-or-cell",
    aarch64: "typed-or-cell",
    // RISC-V first bundle: typed-only, the Cell
    // fallback is the arith bundle, named-open there.
    riscv64: "typed", wasm: "named-open",
  });
  assert.deepEqual(SNIR_LOWERING['MOD'], SNIR_LOWERING['DIV']);
  assert.deepEqual(SNIR_LOWERING['NEG'], SNIR_LOWERING['DIV']);
  assert.deepEqual(SNIR_LOWERING['XORVAL'], SNIR_LOWERING['DIV']);
  // AArch64 first bundle: ADD lowers on the typed Int
  // path only; its Cell seat stays named-open there.
  assert.deepEqual(SNIR_LOWERING['ADD'], {
    x64: "typed-or-cell", llvm: "typed-or-cell",
    aarch64: "typed", riscv64: "typed",
    wasm: "named-open",
  });
  // Target order and named absence: x64 is the reference
  // (58/58 words lower), AArch64 lowers its first bundle
  // plus the arena, seq, range, arith and fn Cell
  // bundles and the io bundle (58/58, no named-open
  // word; the typed words' Cell seats stay
  // named-open, float-seat lowers the Float seats),
  // RISC-V lowers its first bundle
  // (27/58: inline 11, typed 11, control 4, JZ
  // typed-or-cell-control; the 31 Cell-helper words
  // named-open bundle by bundle), WASM is named-open
  // on every word, never a silent x64 fallback.
  assert.deepEqual(SNIR_TARGET_ORDER,
    ["x64", "aarch64", "riscv64", "wasm"]);
  assert.equal(Object.values(SNIR_LOWERING)
    .filter((r) => r.aarch64 === "named-open").length, 0);
  assert.equal(Object.values(SNIR_LOWERING)
    .filter((r) => r.aarch64 !== "named-open").length, 58);
  assert.equal(snirDirectTargetOpen("aarch64"), null);
  assert.equal(Object.values(SNIR_LOWERING)
    .filter((r) => r.riscv64 === "named-open").length, 31);
  assert.equal(Object.values(SNIR_LOWERING)
    .filter((r) => r.riscv64 !== "named-open").length, 27);
  assert.equal(snirDirectTargetOpen("riscv64"), null);
  assert.equal(Object.values(SNIR_LOWERING)
    .filter((r) => r.wasm === "named-open").length, 58);
  assert.match(snirDirectTargetOpen("wasm") ?? "",
    /no SNIR direct emitter for wasm/);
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
    for (const emit of [emitX64, emitLlvm, emitAarch64,
                        emitRiscv64]) {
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
  // LLVM; DIV/MOD/NEG/XORVAL rows are their Cell-seat
  // fallback since 区切り4b typed their Int seats), and
  // each word's main stream on both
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
  const typedOrCell = new Set(
    ["FOLDOP", "DIV", "MOD", "NEG", "XORVAL"]);
  for (const op of cell35) {
    const rel = SNIR_CELL_RELATION[op] as
      (typeof SNIR_CELL_RELATION)[string];
    assert.equal(SNIR_LOWERING[op]?.x64,
      typedOrCell.has(op) ? "typed-or-cell" : "cell", op);
    assert.equal(SNIR_LOWERING[op]?.llvm,
      op === "FOLDOP" ? "cell"
        : typedOrCell.has(op) ? "typed-or-cell" : "cell", op);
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
        typedOrCell.has(op) ? "typed-or-cell" : "cell", op);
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
  assert.ok(emitRiscv64(bad, new Map()).open
    .some((o) => o.includes("unknown word NOPE")));
});

test("codegen-direct: riscv64 first bundle assembles, refuses Cell words by name", (t) => {
  // snir-riscv64-first-bundle: the inline / typed /
  // control words (27/58) lower with no refusal; the
  // Cell-helper words refuse naming the relation and
  // bundle that closes them. Direct ELF assembly
  // (elf-riscv64.ts, RV64IM) is the driver route;
  // outside its subset it refuses by name.
  const fib10: ForthProgram = {
    defs: fibProg.defs,
    words: [["LIT", 10], ["CALL", "fib"], ["HALT"]],
  };
  const v = emitRiscv64(fib10, fibPins);
  assert.deepEqual(v.open, []);
  const survival: ForthProgram = {
    defs: new Map(),
    words: [["LIT", 7], ["VOID"], ["ADD"], ["HALT"]],
  };
  assert.deepEqual(emitRiscv64(survival, new Map()).open, []);
  // Typed DIV/MOD checks stand (RV64M div/rem are
  // defined at zero / INT_MIN/-1, the seat is not).
  const divmod: ForthProgram = {
    defs: new Map(),
    words: [["LIT", -7], ["LIT", 2], ["MOD"], ["HALT"]],
  };
  assert.deepEqual(emitRiscv64(divmod, new Map()).open, []);
  for (const [words, pat] of [
    [[["LIT", 1], ["LIST", 1], ["HALT"]],
     /riscv64: LIST word \(relation list_new .*arena bundle\)/],
    [[["NIL"], ["HEAD"], ["HALT"]],
     /riscv64: HEAD word \(relation head_cell none, seq bundle\)/],
    [[["LIT", 1], ["EMIT"], ["HALT"]],
     /riscv64: EMIT word \(relation emit_cell none, io bundle\)/],
    [[["LIT", 1], ["FOLDOP", 0], ["HALT"]],
     /riscv64: FOLDOP word \(relation foldop_cell .*fn bundle\)/],
  ] as [Word[], RegExp][]) {
    const r = emitRiscv64({ defs: new Map(), words }, new Map());
    assert.ok(r.open.some((o) => pat.test(o)),
      `${pat}: ${r.open.join("; ")}`);
    assembleElfRiscv64(r.text); // refusal path assembles
  }
  assert.throws(
    () => assembleElfRiscv64(
      ".text\n.globl _start\n_start:\n\tfadd.d f0, f1, f2\n"),
    /unsupported instruction fadd\.d/);
  const dir = mkdtempSync(join(tmpdir(), "sign-riscv64-"));
  const build = (p: ForthProgram, pn: Map<string, Pin>,
                 tag: string) => {
    const xPath = join(dir, tag);
    const elf = assembleElfRiscv64(emitRiscv64(p, pn).text);
    // ELF64, RISC-V (0xf3), entry past the header page.
    assert.equal(elf[18]! | (elf[19]! << 8), 0xf3);
    writeFileSync(xPath, elf);
    chmodSync(xPath, 0o755);
    return xPath;
  };
  const fibBin = build(fib10, fibPins, "fib10");
  const survBin = build(survival, new Map(), "survival");
  if (!have("qemu-riscv64")) {
    t.skip("qemu-riscv64 is not installed; assembly only, " +
      "execution unconfirmed (skip is not a pass)");
    return;
  }
  // fib(10) = 55 and 7 + !_ = 7 through HALT's exit code,
  // the x64 oracle's answers.
  assert.equal(spawnSync("qemu-riscv64", [fibBin],
    { encoding: "utf8" }).status, 55);
  assert.equal(spawnSync("qemu-riscv64", [survBin],
    { encoding: "utf8" }).status, 7);
});

test("codegen-direct: aarch64 first bundle runs fib, refuses Cell seat by name", (t) => {
  // fib(10) = 55 leaves through HALT's exit code; the
  // survival ADD (7 + !_) types by the absent seat
  // since 区切り4f, so AArch64 answers it too instead
  // of refusing by name.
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
  assert.deepEqual(emitAarch64(survival, new Map()).open, []);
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
  // exposes the 7 below), a !_ struct field keeps its
  // seat and an all-!_ struct stands (present 1). Element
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
      ["STRUCT", 1], ["PRESENT"], ["HALT"]], 1],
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
      ["BOUNDARY"], ["HALT"]], 3],
    ["boundary-struct", [...struct([1, 11], [2, 42]),
      ["BOUNDARY"], ["HALT"]], 2],
    ["boundary-scalar", [lit(42), ["BOUNDARY"], ["HALT"]], 1],
    ["boundary-empty", [["NIL"], ["BOUNDARY"], ["HALT"]], 0],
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
      ["BOUNDARY"], ["HALT"]], 5],
    ["range-pget", [...rng(10, 10, 1), lit(50), ["RANGE", 0],
      ["PGET", 2 << 20], ["HALT"]], 30],
    ["range-get", [...rng(1, 5), lit(2), ["GET"], ["HALT"]], 3],
    ["range-get-neg", [...rng(1, 5), lit(-1), ["GET"], ["HALT"]], 5],
    ["range-get-oob", [...rng(1, 5), lit(9), ["GET"],
      ["PRESENT"], ["HALT"]], 0],
    ["range-step-get", [...rng(1, 2, 1), lit(10), ["RANGE", 0],
      lit(3), ["GET"], ["HALT"]], 7],
    ["range-end-void", [lit(3), ["VOID"], ["RANGE", 0],
      ["PRESENT"], ["HALT"]], 0],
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
  // 区切り4b: a typed Int DIV/NEG/XORVAL is inline, so
  // no helper body stands; float-seat DIV is inline
  // too, while Float MOD keeps the arith_cell
  // exact-remainder body (float-seat-aarch64-mod-
  // helper, no refusal either way).
  const arithOnly = emitAarch64({ defs: new Map(), words: [
    ["LIT", 7], ["LIT", 2], ["DIV"], ["HALT"]] },
    new Map()).text;
  assert.ok(!arithOnly.includes("arith_cell:"));
  assert.ok(!arithOnly.includes("neg_cell:"));
  assert.ok(!arithOnly.includes("xorval_cell:"));
  assert.ok(!arithOnly.includes("alloc:"));
  const floatDivSeat = emitAarch64({ defs: new Map(), words: [
    ["FLIT", 7], ["FLIT", 2], ["DIV"], ["HALT"]] },
    new Map());
  assert.deepEqual(floatDivSeat.floatSeat, ["main: DIV"]);
  assert.ok(!floatDivSeat.text.includes("arith_cell:"));
  const floatModSeat = emitAarch64({ defs: new Map(), words: [
    ["FLIT", 7], ["FLIT", 2], ["MOD"], ["HALT"]] },
    new Map());
  assert.deepEqual(floatModSeat.floatSeat, []);
  assert.ok(floatModSeat.text.includes("arith_cell:"));
  const negOnly = emitAarch64({ defs: new Map(), words: [
    ["LIT", 7], ["NEG"], ["HALT"]] }, new Map()).text;
  assert.ok(!negOnly.includes("neg_cell:"));
  assert.ok(!negOnly.includes("arith_cell:"));
  assert.ok(!negOnly.includes("alloc:"));
  // float-seat NEG is the inline sign flip.
  const negFloatSeat = emitAarch64({ defs: new Map(), words: [
    ["FLIT", 7], ["NEG"], ["HALT"]] }, new Map());
  assert.deepEqual(negFloatSeat.floatSeat, ["main: NEG"]);
  assert.ok(!negFloatSeat.text.includes("neg_cell:"));
  const xorOnly = emitAarch64({ defs: new Map(), words: [
    ["LIT", 7], ["VOID"], ["XORVAL"], ["HALT"]] },
    new Map()).text;
  assert.ok(!xorOnly.includes("xorval_cell:"));
  // float-seat XORVAL rides the generic tag select.
  const xorFloatSeat = emitAarch64({ defs: new Map(), words: [
    ["FLIT", 7], ["LIT", 1], ["XORVAL"], ["HALT"]] },
    new Map());
  assert.deepEqual(xorFloatSeat.floatSeat, ["main: XORVAL"]);
  assert.ok(!xorFloatSeat.text.includes("xorval_cell:"));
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
  assert.equal(spawnSync(qemu, [survBin]).status, 7);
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
// untouched. Declines stay named: an escaped closure
// declines by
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
  // The length seat (区切り4c) carries a vessel literal
  // straight into the fold entry, pin or no pin: the
  // ROWFINISH result stands at its counted length and
  // the spreading APPLY at a fold head takes the vessel
  // whole. A Maybe vessel mouth fires too -- only its
  // present part enters the fold APPLY, so the fold
  // entry is the present vessel seat and the void side
  // stands partial, never reaching the loop.
  for (const [tag, litSrc, litPins] of [
    ["literal", "main: [+] [1 2 3]", new Map()],
    ["unpinned", "sum: xs? [+] xs\nmain: sum [1 2 3]",
      new Map()],
    ["maybe-input", "f: xs? [+] xs\nmain: f [1 2]",
      new Map<string, Pin>([
        ["f", { in: ["Maybe<[Int ~Int]>"], out: ["Int"] }]])],
  ] as [string, string, Map<string, Pin>][]) {
    const litProg = emitSnir(litSrc,
      new Set(litPins.keys()), { preevaluate: false }).prog;
    assert.deepEqual(emitX64(litProg, litPins).typedFoldop,
      ["capture$fold0"], tag);
    assert.deepEqual(emitAarch64(litProg, litPins).typedFoldop,
      ["capture$fold0"], tag);
  }
});

test("direct: snir-typed-foldop-int declines stay named", () => {
  const pin = (inn: Pin["in"][number], out: Pin["out"][number]) =>
    new Map<string, Pin>([["f", { in: [inn], out: [out] }]]);
  const sumPin = new Map<string, Pin>([
    ["sum", { in: ["[Int ~Int]"], out: ["Int"] }],
  ]);
  const cases: [string, string, Map<string, Pin>, string][] = [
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
    // float-seat: the Float fold +,-,*,/ fires (its
    // own test below); the order and % folds stay
    // named declines on foldop_cell.
    ["float-compare", "f: xs? [<] xs\nmain: f [1.5 2.5]",
      pin("[Float ~Float]", "Float"),
      "typed-foldop-float-compare"],
    ["float-mod", "f: xs? [%] xs\nmain: f [1.5 2.5]",
      pin("[Float ~Float]", "Float"),
      "typed-foldop-float-mod"],
    ["divmod", "f: xs? [/] xs\nmain: f [8 2]",
      pin("[Int ~Int]", "Int"), "typed-foldop-divmod"],
    ["compare", "f: xs? [<] xs\nmain: f [3 1]",
      pin("[Int ~Int]", "Int"), "typed-foldop-compare"],
    ["char-str", "f: xs? [+] xs\nmain: f `ab`",
      pin("Str", "Int"), "typed-foldop-char-str"],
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
  // Outside the pin contract the Cell survival reading
  // stands (Str chars sum, a scalar is its own fold,
  // !_ is !_). Entry inference (区切り4e) now sees the
  // known incompatible candidate at the CALL site and
  // declines f's entry to Cell by name
  // (entry-inference-cell-join / entry-guard-clone), so
  // the fold rides foldop_cell directly instead of the
  // typed loop's lodging guard; the value is the same.
  ["lodging-str", 0, [["CLIT", 97], ["CLIT", 98],
    ["STRMAKE", 2], ...foldCallPrint],
    foldHandPins, false, "195\n"],
  ["lodging-str-view", 0, [["CLIT", 97], ["CLIT", 98],
    ["CLIT", 99], ["STRMAKE", 3], ["TAIL"],
    ...foldCallPrint], foldHandPins, false, "197\n"],
  ["lodging-scalar", 0, [foldLit(42), ...foldCallPrint],
    foldHandPins, false, "42\n"],
  // A !_ at the pin mouth widens f's entry to the Maybe
  // vessel, and only its present part enters the fold
  // APPLY (区切り4c/4e), so the typed loop stands for
  // the present side and the void side answers the
  // partial identity: no print, as before.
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
// struct/range projections ride Cell by name. (DIV/MOD
// stayed Cell in this slice; 区切り4b typed them and
// corrected their result seat -- its firing pins are
// below, where the div-cell/div-zero shapes moved.)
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
// MaybeInt sources: a DIV result seat (区切り4b). The
// HEAD-of-list sources this set once used are settled
// present/void by the length seat (区切り4c), so the
// Maybe seat now arrives where length cannot decide.
const maybeVal = (n: number): Word[] =>
  [maybeLit(n), maybeLit(1), ["DIV"]];
const maybeVoid: Word[] = [maybeLit(7), maybeLit(0), ["DIV"]];
// [tag, main words, defs, pins, maybeIntArith sites, stdout]
const maybeCases: [string, Word[], [string, Word[]][],
  Map<string, Pin>, string[], string][] = [
  ["add-left-present",
    [...maybeVal(7), maybeLit(10), ["ADD"],
     ...maybePrint], [], new Map(), ["main"], "17\n"],
  ["add-left-empty",
    [...maybeVoid, maybeLit(10), ["ADD"],
     ...maybePrint], [], new Map(), ["main"], "10\n"],
  ["sub-left-empty",
    [...maybeVoid, maybeLit(10), ["SUB"],
     ...maybePrint], [], new Map(), ["main"], "10\n"],
  ["sub-right-empty",
    [maybeLit(10), ...maybeVoid, ["SUB"],
     ...maybePrint], [], new Map(), ["main"], "10\n"],
  ["mul-left-empty",
    [...maybeVoid, maybeLit(7), ["MUL"],
     ...maybePrint], [], new Map(), ["main"], "7\n"],
  ["mul-both-present",
    [...maybeVal(6), ...maybeVal(7),
     ["MUL"], ...maybePrint],
    [], new Map(), ["main"], "42\n"],
  ["add-both-void",
    [...maybeVoid, ...maybeVoid, ["ADD"],
     ...maybePresentPrint], [], new Map(), ["main"], "0\n"],
  ["add-both-left-void",
    [...maybeVoid, ...maybeVal(5), ["ADD"],
     ...maybePrint], [], new Map(), ["main"], "5\n"],
  ["add-both-right-void",
    [...maybeVal(5), ...maybeVoid, ["ADD"],
     ...maybePrint], [], new Map(), ["main"], "5\n"],
  ["lt-present",
    [...maybeVal(3), maybeLit(5), ["LT"],
     ...maybePrint], [], new Map(), ["main"], "1\n"],
  ["lt-void",
    [...maybeVoid, maybeLit(5), ["LT"],
     ...maybePresentPrint], [], new Map(), ["main"], "0\n"],
  ["eq-void-right",
    [maybeLit(5), ...maybeVoid, ["EQ"],
     ...maybePresentPrint], [], new Map(), ["main"], "0\n"],
  ["deq-present",
    [...maybeVal(5), maybeLit(5), ["DEQ"],
     ...maybePrint], [], new Map(), ["main"], "1\n"],
  ["le-void-both",
    [...maybeVoid, ...maybeVoid, ["LE"],
     ...maybePresentPrint], [], new Map(), ["main"], "0\n"],
  // JZ on MaybeInt: !_ and a nonzero present fall
  // through, a present zero jumps.
  ["jz-void",
    [...maybeVoid, ["JZ", 6], maybeLit(1), ["JMP", 7],
     maybeLit(2), ...maybePrint],
    [], new Map(), ["main"], "1\n"],
  ["jz-zero",
    [...maybeVal(0), ["JZ", 6], maybeLit(1),
     ["JMP", 7], maybeLit(2), ...maybePrint],
    [], new Map(), ["main"], "2\n"],
  ["jz-nonzero",
    [...maybeVal(3), ["JZ", 6], maybeLit(1),
     ["JMP", 7], maybeLit(2), ...maybePrint],
    [], new Map(), ["main"], "1\n"],
  // Result-seat refinement: MaybeInt beside Int answers
  // Int, so the second ADD is present-typed and records
  // no second maybe site; MaybeInt beside MaybeInt
  // stays MaybeInt, so the second ADD records again.
  ["refined-then-add",
    [...maybeVoid, maybeLit(10), ["ADD"], maybeLit(1),
     ["ADD"], ...maybePrint],
    [], new Map(), ["main"], "11\n"],
  ["both-maybe-then-add",
    [...maybeVoid, ...maybeVal(5), ["ADD"],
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
    // MaybeFloat from a Float DIV result seat (the
    // HEAD-of-list source is present-settled by the
    // length seat, 区切り4c). float-seat fires here
    // now (named "" below): no decline stands.
    ["maybe-float",
      { defs: new Map(), words: [["FLIT", 1.5], ["FLIT", 1],
        ["DIV"], ["FLIT", 2.5], ["ADD"],
        ...maybePresentPrint] },
      new Map(), "", "1\n"],
    // MaybeChar from a past-the-end Char ADD result.
    ["maybe-char",
      { defs: new Map(), words: [["CLIT", 1114111],
        maybeLit(1), ["ADD"], maybeLit(1), ["ADD"],
        ...maybePrint] },
      new Map(), "maybe-char-arith", "1\n"],
    // The maybe vessel seat carries its element seat:
    // HEAD of a maybe Float vessel is MaybeFloat and
    // float-seat lowers it, never a MaybeInt reading
    // of Float bits.
    ["maybe-float-vessel-head",
      { defs: new Map([["f", [["DUP"], ["HEAD"],
          ["FLIT", 1], ["ADD"], ["SLIDE", 1], ["RET"]]]]),
        words: [["FLIT", 1.5], ["LIST", 1], ["CALL", "f"],
          ...maybePresentPrint] },
      new Map<string, Pin>([
        ["f", { in: ["Maybe<[Float ~Float]>"], out: ["Float"] }]]),
      "", "1\n"],
    ["getfield-struct",
      { defs: new Map(), words: [...struct([1, 41]),
        ["GETFIELD", 1], maybeLit(1), ["ADD"],
        ...maybePrint] },
      new Map(), "getfield-field-seat", "42\n"],
    ["pget-struct",
      { defs: new Map(), words: [...struct([1, 41]),
        ["PGET", 1], maybeLit(1), ["ADD"], ...maybePrint] },
      new Map(), "pget-struct-field-seat", "42\n"],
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
    } else {
      // float-seat fired: the record stands on both
      // direct targets and no ADD refusal stands.
      assert.ok(x.floatSeat.length > 0, tag);
      const a = emitAarch64(prog, pins);
      assert.ok(a.floatSeat.length > 0, tag);
      assert.ok(!a.open.some((o) =>
        o.includes("aarch64: ADD")), tag);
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

// snir-typed-divmod-neg-xorval (区切り4b, 2026-12-27):
// the result seat is corrected first -- DIV/MOD answer
// MaybeInt always, Float arithmetic MaybeFloat, Char
// ADD/SUB MaybeChar -- so a !_ result (divisor zero,
// INT_MIN/-1, non-finite Float, past-the-end Char) can
// no longer ride a present seat into downstream typed
// arithmetic that trusts the payload: (10/0)*5 answered
// 0 with no open before this slice, oracle 5. On the
// corrected seats DIV/MOD/NEG type on Int/MaybeInt and
// XORVAL on Int/MaybeInt/Void, inline on both direct
// targets, with every present check the seat does not
// carry standing (tag read per MaybeInt side, divisor
// zero, INT_MIN/-1 branched around the trap; MOD there
// answers 0 present). Float/Char/Fn mixes decline by
// name to the Cell helpers, and a Maybe seat at a
// present pin mouth is named pin-entry-maybe-call (the
// entry seat itself widens in 4e, not here).
const intMinWords: Word[] =
  [maybeLit(1073741824), ["DUP"], ["MUL"], maybeLit(-8), ["MUL"]];
// MaybeInt sources by DIV result seat, as in the 4a set
// above (HEAD sources are length-settled since 区切り4c).
const headEmpty: Word[] = maybeVoid;
const headOf = (n: number): Word[] => maybeVal(n);
// [tag, main words, defs, pins, typedDivmodNegXorval
// sites, maybeIntArith sites, stdout, named opens]
const divmodCases: [string, Word[], [string, Word[]][],
  Map<string, Pin>, string[], string[], string, string[]][] = [
  // Moved from the 4a declines: DIV types now, and the
  // downstream ADD reads its MaybeInt seat typed.
  ["div-present-add",
    [maybeLit(7), maybeLit(2), ["DIV"], maybeLit(1), ["ADD"],
     ...maybePrint],
    [], new Map(), ["main"], ["main"], "4\n", []],
  ["div-zero-present",
    [maybeLit(7), maybeLit(0), ["DIV"], ...maybePresentPrint],
    [], new Map(), ["main"], [], "0\n", []],
  // The silent-wrong shapes, oracle values.
  ["div0-mul",
    [maybeLit(10), maybeLit(0), ["DIV"], maybeLit(5), ["MUL"],
     ...maybePrint],
    [], new Map(), ["main"], ["main"], "5\n", []],
  ["mod0-mul",
    [maybeLit(10), maybeLit(0), ["MOD"], maybeLit(5), ["MUL"],
     ...maybePrint],
    [], new Map(), ["main"], ["main"], "5\n", []],
  // INT_MIN by doubling (an LIT straight write rounds
  // through JS number String on the x64 route).
  ["intmin-div-mul",
    [...intMinWords, maybeLit(-1), ["DIV"], maybeLit(5),
     ["MUL"], ...maybePrint],
    [], new Map(), ["main"], ["main"], "5\n", []],
  ["intmin-mod-mul",
    [...intMinWords, maybeLit(-1), ["MOD"], maybeLit(5),
     ["MUL"], ...maybePrint],
    [], new Map(), ["main"], ["main"], "0\n", []],
  ["intmin-mod-present",
    [...intMinWords, maybeLit(-1), ["MOD"],
     ...maybePresentPrint],
    [], new Map(), ["main"], [], "1\n", []],
  ["div0-lt-present",
    [maybeLit(10), maybeLit(0), ["DIV"], maybeLit(5), ["LT"],
     ...maybePresentPrint],
    [], new Map(), ["main"], ["main"], "0\n", []],
  ["div0-jz",
    [maybeLit(10), maybeLit(0), ["DIV"], ["JZ", 6],
     maybeLit(1), ["JMP", 7], maybeLit(2), ...maybePrint],
    [], new Map(), ["main"], ["main"], "1\n", []],
  ["div0-div",
    [maybeLit(10), maybeLit(0), ["DIV"], maybeLit(2), ["DIV"],
     ...maybePrint],
    [], new Map(), ["main", "main"], [], "2\n", []],
  ["divmod-present",
    [maybeLit(17), ["DUP"], maybeLit(2), ["DIV"], ["SWAP"],
     maybeLit(3), ["MOD"], ["ADD"], ...maybePrint],
    [], new Map(), ["main", "main"], ["main"], "10\n", []],
  // Maybe sides: the survival select stands inline.
  ["div-maybe-a",
    [...headEmpty, maybeLit(2), ["DIV"], maybeLit(5), ["ADD"],
     ...maybePrint],
    [], new Map(), ["main", "main"], ["main"], "7\n", []],
  ["div-maybe-b",
    [maybeLit(10), ...headEmpty, ["DIV"], maybeLit(5),
     ["ADD"], ...maybePrint],
    [], new Map(), ["main", "main"], ["main"], "15\n", []],
  ["div-maybe-ab-void",
    [...headEmpty, ...headEmpty, ["DIV"], ...maybePresentPrint],
    [], new Map(), ["main", "main", "main"], [], "0\n", []],
  // Truncation and remainder signs, as arith_cell.
  ["div-neg-sign",
    [maybeLit(-7), maybeLit(2), ["DIV"], maybeLit(10), ["ADD"],
     ...maybePrint],
    [], new Map(), ["main"], ["main"], "7\n", []],
  ["div-neg-divisor",
    [maybeLit(7), maybeLit(-2), ["DIV"], maybeLit(10), ["ADD"],
     ...maybePrint],
    [], new Map(), ["main"], ["main"], "7\n", []],
  ["mod-neg-sign",
    [maybeLit(-7), maybeLit(2), ["MOD"], maybeLit(10), ["ADD"],
     ...maybePrint],
    [], new Map(), ["main"], ["main"], "9\n", []],
  ["mod-neg-divisor",
    [maybeLit(7), maybeLit(-2), ["MOD"], ...maybePrint],
    [], new Map(), ["main"], [], "1\n", []],
  // A MaybeInt element no longer seats the vessel as
  // [Int ~Int], so the fold declines to its Cell helper
  // by name and answers the survival value.
  ["div-list-foldmul",
    [maybeLit(10), maybeLit(0), ["DIV"], maybeLit(5),
     ["LIST", 2], ["FOLDOP", 2], ...maybePrint],
    [], new Map(), ["main"], [], "5\n",
    ["FOLDOP of open cell"]],
  // NEG: present, maybe both ways, and the SNIR wrapping
  // reading at INT_MIN (the oracle answers !_ there; the
  // seat is sound for the SNIR meaning neg_cell carries).
  ["neg-pin",
    [maybeLit(41), ["CALL", "f"], ...maybePrint],
    [["f", [["NEG"], ["RET"]]]],
    new Map<string, Pin>([["f", { in: ["Int"], out: ["Int"] }]]),
    ["f"], [], "-41\n", []],
  ["neg-present",
    [maybeLit(-7), ["NEG"], ...maybePrint],
    [], new Map(), ["main"], [], "7\n", []],
  ["neg-maybe-empty",
    [...headEmpty, ["NEG"], maybeLit(5), ["ADD"], ...maybePrint],
    [], new Map(), ["main", "main"], ["main"], "5\n", []],
  ["neg-maybe-present",
    [...headOf(7), ["NEG"], maybeLit(10), ["ADD"], ...maybePrint],
    [], new Map(), ["main", "main"], ["main"], "3\n", []],
  ["neg-intmin-wrapping",
    [...intMinWords, ["NEG"], ...maybePrint],
    [], new Map(), ["main"], [], "-9223372036854775808\n", []],
  // XORVAL seat table: Int/Int and Void/Void fold to
  // Void, a Void side leaves the other standing, a
  // MaybeInt side answers MaybeInt for the downstream
  // typed ADD to read by tag.
  ["xor-int-int",
    [maybeLit(3), maybeLit(4), ["XORVAL"], ...maybePresentPrint],
    [], new Map(), ["main"], [], "0\n", []],
  ["xor-void-int",
    [["VOID"], maybeLit(4), ["XORVAL"], ...maybePrint],
    [], new Map(), ["main"], [], "4\n", []],
  ["xor-int-void",
    [maybeLit(3), ["VOID"], ["XORVAL"], ...maybePrint],
    [], new Map(), ["main"], [], "3\n", []],
  ["xor-void-void",
    [["VOID"], ["VOID"], ["XORVAL"], ...maybePresentPrint],
    [], new Map(), ["main"], [], "0\n", []],
  ["xor-maybe-empty-int",
    [...headEmpty, maybeLit(4), ["XORVAL"], maybeLit(10),
     ["ADD"], ...maybePrint],
    [], new Map(), ["main", "main"], ["main"], "14\n", []],
  ["xor-int-maybe-present",
    [maybeLit(3), ...headOf(4), ["XORVAL"], maybeLit(10),
     ["ADD"], ...maybePrint],
    [], new Map(), ["main", "main"], ["main"], "10\n", []],
  ["xor-int-maybe-empty",
    [maybeLit(3), ...headEmpty, ["XORVAL"], maybeLit(10),
     ["ADD"], ...maybePrint],
    [], new Map(), ["main", "main"], ["main"], "13\n", []],
  ["xor-maybe-empty-maybe-present",
    [...headEmpty, ...headOf(4), ["XORVAL"], maybeLit(10),
     ["ADD"], ...maybePrint],
    [], new Map(), ["main", "main", "main"], ["main"], "14\n", []],
  ["xor-maybe-present-maybe-empty",
    [...headOf(3), ...headEmpty, ["XORVAL"], maybeLit(10),
     ["ADD"], ...maybePrint],
    [], new Map(), ["main", "main", "main"], ["main"], "13\n", []],
  ["xor-maybe-both-present",
    [...headOf(3), ...headOf(4), ["XORVAL"], maybeLit(10),
     ["ADD"], ...maybePrint],
    [], new Map(), ["main", "main", "main"], ["main"], "10\n", []],
  ["xor-maybe-both-empty",
    [...headEmpty, ...headEmpty, ["XORVAL"],
     ...maybePresentPrint],
    [], new Map(), ["main", "main", "main"], [], "0\n", []],
];

test("direct: snir-typed-divmod-neg-xorval fires, values agree on x64", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-divmod-x64-"));
  for (const [tag, words, defs, pins, sites, maybeSites,
    want, named] of divmodCases) {
    const prog = maybeProgOf(words, defs);
    const x = emitX64(prog, pins);
    assert.deepEqual(x.typedDivmodNegXorval, sites, tag);
    assert.deepEqual(x.maybeIntArith, maybeSites, tag);
    for (const n of named) {
      assert.ok(x.open.some((o) => o.includes(n)),
        `${tag}: ${x.open.join("; ")}`);
    }
    if (named.length === 0) assert.deepEqual(x.open, [], tag);
    // LLVM comparison route keeps the Cell helpers by
    // name and records no firing
    // (typed-divmod-neg-xorval-llvm); the corrected
    // result seat is shared, so its value reading stands.
    const l = emitLlvm(prog, pins);
    assert.deepEqual(l.typedDivmodNegXorval, [], tag);
    assert.deepEqual(l.maybeIntArith, [], tag);
    const path = join(dir, tag);
    writeFileSync(path, assembleElfX64(x.text));
    chmodSync(path, 0o755);
    const run = spawnSync(path, [], { encoding: "utf8" });
    assert.equal(run.status, 0, `${tag}: exit ${run.status}`);
    assert.equal(run.stdout, want, tag);
  }
});

test("direct: snir-typed-divmod-neg-xorval values agree on aarch64", (t) => {
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "sign-divmod-a64-"));
  for (const [tag, words, defs, pins, sites, maybeSites,
    want] of divmodCases) {
    const a = emitAarch64(maybeProgOf(words, defs), pins);
    assert.deepEqual(a.typedDivmodNegXorval, sites, tag);
    assert.deepEqual(a.maybeIntArith, maybeSites, tag);
    // Typed-or-cell: no seat of these words refuses.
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

test("direct: snir-typed-divmod-neg-xorval declines stay named", () => {
  const incDefs = new Map<string, Word[]>([["inc", [["RET"]]]]);
  const incFns = new Map([["inc", { arity: 1, captures: 0 }]]);
  const incPins = new Map<string, Pin>(
    [["inc", { in: ["Int"], out: ["Int"] }]]);
  const gDefs = new Map<string, Word[]>(
    [["g", [maybeLit(5), ["MUL"], ["RET"]]]]);
  const gPins = new Map<string, Pin>(
    [["g", { in: ["Int"], out: ["Int"] }]]);
  // [tag, prog, pins, named opens, aarch64 refusals,
  //  typedDivmodNegXorval sites, maybeIntArith sites, stdout]
  const cases: [string, ForthProgram, Map<string, Pin>,
    string[], number, string[], string[], string][] = [
    // float-seat: the Float shapes this test once
    // pinned as declines now fire on both direct
    // targets (no named open, no AArch64 refusal);
    // the non-finite / zero-divisor !_ is read by tag
    // downstream, never as payload 0.0, and the
    // survival answer stands as it stands.
    ["float-nonfinite-mul",
      { defs: new Map(), words: [["FLIT", 1e308],
        ["FLIT", 1e308], ["ADD"], ["FLIT", 5], ["MUL"],
        ...maybePrint] },
      new Map(), [], 0, [], [],
      "5.000000\n"],
    ["float-div0-mul",
      { defs: new Map(), words: [["FLIT", 1], ["FLIT", 0],
        ["DIV"], ["FLIT", 5], ["MUL"], ...maybePrint] },
      new Map(), [], 0, [], [], "5.000000\n"],
    ["float-mod0-mul",
      { defs: new Map(), words: [["FLIT", 1], ["FLIT", 0],
        ["MOD"], ["FLIT", 5], ["MUL"], ...maybePrint] },
      new Map(), [], 0, [], [], "5.000000\n"],
    ["float-present-add",
      { defs: new Map(), words: [["FLIT", 1.5], ["FLIT", 2.5],
        ["ADD"], ["FLIT", 1], ["ADD"], ...maybePrint] },
      new Map(), [], 0, [], [],
      "5.000000\n"],
    ["float-lt-nonfinite",
      { defs: new Map(), words: [["FLIT", 1e308], ["FLIT", 2],
        ["MUL"], ["FLIT", 5], ["LT"], ...maybePresentPrint] },
      new Map(), [], 0, [], [], "0\n"],
    ["neg-float",
      { defs: new Map(), words: [["FLIT", 1.5], ["NEG"],
        ...maybePrint] },
      new Map(), [], 0, [], [],
      "-1.500000\n"],
    ["neg-char",
      { defs: new Map(), words: [["CLIT", 97], ["NEG"],
        ...maybePrint] },
      new Map(), ["typed-neg-char"], 0, [], [], "-97\n"],
    // Char ADD/SUB result seat corrected (char-result-
    // maybe, same root): boundary and surrogate !_ read
    // by tag downstream.
    ["char-boundary",
      { defs: new Map(), words: [["CLIT", 0x10ffff],
        maybeLit(1), ["ADD"], maybeLit(1), ["ADD"],
        ...maybePrint] },
      new Map(), ["maybe-char-arith"], 2, [], [], "1\n"],
    ["char-surrogate",
      { defs: new Map(), words: [["CLIT", 0xd7ff],
        maybeLit(1), ["ADD"], maybeLit(1), ["ADD"],
        ...maybePrint] },
      new Map(), ["maybe-char-arith"], 2, [], [], "1\n"],
    ["char-add-add",
      { defs: new Map(), words: [["CLIT", 97], maybeLit(1),
        ["ADD"], maybeLit(1), ["ADD"], ...maybePrint] },
      new Map(), ["maybe-char-arith"], 2, [], [], "c\n"],
    ["char-div-add",
      { defs: new Map(), words: [["CLIT", 97], maybeLit(2),
        ["DIV"], maybeLit(1), ["ADD"], ...maybePrint] },
      new Map(), ["typed-divmod-char"], 0, [], ["main"],
      "49\n"],
    ["xor-fn-int",
      { defs: incDefs, fns: incFns, words: [
        ["CLOSURE", "inc:0"], maybeLit(4), ["XORVAL"],
        ...maybePrint] },
      incPins, ["xorval-fn-seat"], 0, [], [], "4\n"],
    ["xor-int-fn",
      { defs: incDefs, fns: incFns, words: [
        maybeLit(3), ["CLOSURE", "inc:0"], ["XORVAL"],
        ...maybePrint] },
      incPins, ["xorval-fn-seat"], 0, [], [], "3\n"],
    ["xor-float-int",
      { defs: new Map(), words: [["FLIT", 1.5], maybeLit(4),
        ["XORVAL"], ...maybePresentPrint] },
      new Map(), [], 0, [], [], "0\n"],
    // NEG of the absent seat types since 区切り4f
    // (the void lowering writes !_); no decline
    // stands for this shape any more.
    ["neg-void",
      { defs: new Map(), words: [["VOID"], ["NEG"],
        ...maybePresentPrint] },
      new Map(), [], 0, [], [], "0\n"],
    // pin-entry-maybe-call: named in 4b, executed closed
    // in 4e -- the entry seat widens to MaybeInt, the
    // body MUL reads the tag inline (maybeIntArith in
    // g), and the answer is the oracle 5. The widening
    // itself stands in the ledger (pin-entry-widened).
    ["call-pin-div0",
      { defs: gDefs, words: [maybeLit(10), maybeLit(0),
        ["DIV"], ["CALL", "g"], ...maybePrint] },
      gPins, ["def g pin-entry-widened"], 0, ["main"],
      ["g"], "5\n"],
    ["call-pin-head-empty",
      { defs: gDefs, words: [...headEmpty, ["CALL", "g"],
        ...maybePrint] },
      gPins, ["def g pin-entry-widened"], 0, ["main"], ["g"],
      "5\n"],
  ];
  const dir = mkdtempSync(join(tmpdir(), "sign-divmod-decline-"));
  for (const [tag, prog, pins, named, refusals, sites,
    maybeSites, want] of cases) {
    const x = emitX64(prog, pins);
    assert.deepEqual(x.typedDivmodNegXorval, sites, tag);
    assert.deepEqual(x.maybeIntArith, maybeSites, tag);
    for (const n of named) {
      assert.ok(x.open.some((o) => o.includes(n)),
        `${tag}: ${x.open.join("; ")}`);
    }
    const a = emitAarch64(prog, pins);
    assert.equal(
      a.open.filter((o) => o.startsWith("aarch64:")).length,
      refusals, `${tag}: ${a.open.join("; ")}`);
    // Assembles on AArch64 even where a seat refuses.
    assembleElfAarch64(a.text);
    const path = join(dir, tag);
    writeFileSync(path, assembleElfX64(x.text));
    chmodSync(path, 0o755);
    const run = spawnSync(path, [], { encoding: "utf8" });
    assert.equal(run.status, 0, `${tag}: exit ${run.status}`);
    assert.equal(run.stdout, want, tag);
  }
});

test("direct: snir-typed-divmod-neg-xorval seat numbers", () => {
  // Representative typed/cell and AArch64 refusal counts
  // (定数分 EMIT 等込み), before -> after in comments.
  const shapes: [string, ForthProgram, Map<string, Pin>,
    number, number, number][] = [
    // (10/0)*5: 2/1 -> 3/0, refusals 0
    ["div0-mul",
      { defs: new Map(), words: [maybeLit(10), maybeLit(0),
        ["DIV"], maybeLit(5), ["MUL"], ...maybePrint] },
      new Map(), 3, 0, 0],
    // (17/2)+(17%3): 2/2 -> 4/0
    ["divmod-present",
      { defs: new Map(), words: [maybeLit(17), ["DUP"],
        maybeLit(2), ["DIV"], ["SWAP"], maybeLit(3), ["MOD"],
        ["ADD"], ...maybePrint] },
      new Map(), 4, 0, 0],
    // (1e308+1e308)*5.0: 2/1 -> 3/0, refusals 2 -> 0
    // (float-seat: the MaybeFloat MUL reads the tag
    // inline and answers the survival 5.0)
    ["float-nonfinite-mul",
      { defs: new Map(), words: [["FLIT", 1e308],
        ["FLIT", 1e308], ["ADD"], ["FLIT", 5], ["MUL"],
        ...maybePrint] },
      new Map(), 3, 0, 0],
    // (HEAD[] ; 4)+10: 1/3 -> 4/0, refusals 1 -> 0
    ["xor-maybe-int",
      { defs: new Map(), words: [...headEmpty, maybeLit(4),
        ["XORVAL"], maybeLit(10), ["ADD"], ...maybePrint] },
      new Map(), 4, 0, 0],
    // 3 ; 4 PRESENT: 1/2 -> 3/0
    ["xor-int-int",
      { defs: new Map(), words: [maybeLit(3), maybeLit(4),
        ["XORVAL"], ...maybePresentPrint] },
      new Map(), 3, 0, 0],
    // Char boundary: 1/2 and refusals 2, unchanged; the
    // downstream decline is named now.
    ["char-boundary",
      { defs: new Map(), words: [["CLIT", 0x10ffff],
        maybeLit(1), ["ADD"], maybeLit(1), ["ADD"],
        ...maybePrint] },
      new Map(), 1, 2, 2],
  ];
  for (const [tag, prog, pins, typed, cell, refusals]
    of shapes) {
    const x = emitX64(prog, pins);
    assert.equal(x.typedWords, typed, `${tag} typed`);
    assert.equal(x.cellWords, cell, `${tag} cell`);
    const a = emitAarch64(prog, pins);
    assert.equal(
      a.open.filter((o) => o.startsWith("aarch64:")).length,
      refusals, `${tag} aarch64 refusals`);
  }
  // Source pin shapes (say/main constant words included):
  // (x/2)+(x%3) 2/7 -> 4/5; (x/2.0)+1.0 1/7 -> 3/5
  // (float-seat: DIV and the MaybeFloat ADD fire, the
  // AArch64 ADD Cell refusal is gone).
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const imports = new Map([["io",
    readFileSync(join(root, "lib", "io.sn"), "utf8")]]);
  const srcShape = (sn0: string, st: string) => {
    const sn = "io@~\n" + sn0;
    const interp = runStTest(sn, st, { imports });
    const { pins } = snirPinsFromSt(interp.pins);
    const { prog } = emitSnir(sn, new Set(pins.keys()),
      { preevaluate: false, imports });
    return { prog, pins };
  };
  const divmod = srcShape(
    "f: x? (x / 2) + (x % 3)\nmain: say (f 17)\n",
    "f 17 == 10\nf 10 == 6\n");
  const dx = emitX64(divmod.prog, divmod.pins);
  assert.equal(dx.typedWords, 4);
  assert.equal(dx.cellWords, 5);
  assert.deepEqual(dx.typedDivmodNegXorval, ["f", "f"]);
  assert.deepEqual(dx.maybeIntArith, ["f"]);
  assert.ok(!emitAarch64(divmod.prog, divmod.pins).open
    .some((o) => o.startsWith("aarch64:")));
  const floatDiv = srcShape(
    "f: x? (x / 2.0) + 1.0\nmain: say (f 7.0)\n",
    "f 7.0 == 4.5\nf 9.0 == 5.5\n");
  const fx = emitX64(floatDiv.prog, floatDiv.pins);
  assert.equal(fx.typedWords, 3);
  assert.equal(fx.cellWords, 5);
  assert.deepEqual(fx.floatSeat, ["f: DIV", "f: ADD"]);
  assert.ok(!fx.open.some((o) => /float/u.test(o)),
    fx.open.join("; "));
  const fa = emitAarch64(floatDiv.prog, floatDiv.pins);
  assert.deepEqual(fa.floatSeat, ["f: DIV", "f: ADD"]);
  assert.deepEqual(
    fa.open.filter((o) => o.startsWith("aarch64:")), []);
});

// Driver real entrance: (10 / y) * 5 with the divisor
// read from stdin length -- empty input is the zero
// divisor, and the answer is the survival 5 on both
// targets, with no DIV/MUL open in the ledger.
test("direct: snir-typed-divmod-neg-xorval through the --direct driver", (t) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const driver = join(root, "bin", "sign.mjs");
  const dir = mkdtempSync(join(tmpdir(), "sign-divmod-driver-"));
  writeFileSync(join(dir, "main.sn"),
    "io@~\nf: x y? (x / y) * 5\n" +
    "main: f 10 (ask 8x10000000)\n");
  writeFileSync(join(dir, "main.st"),
    "f 10 2 = 25\nf 10 0 = 5\n");
  const progPath = join(dir, "prog");
  const built = spawnSync("node",
    [driver, "--direct", join(dir, "main.sn"), "-o", progPath],
    { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  assert.ok(!built.stderr.includes("f: DIV"), built.stderr);
  assert.ok(!built.stderr.includes("f: MUL"), built.stderr);
  assert.ok(!built.stderr.includes("pin-entry-maybe-call"),
    built.stderr);
  for (const [input, want] of [["", "5\n"], ["ab", "25\n"]]) {
    const run = spawnSync(progPath, [],
      { input, encoding: "utf8" });
    assert.equal(run.status, 0);
    assert.equal(run.stdout, want);
  }
  const aPath = join(dir, "prog-a64");
  const builtA = spawnSync("node",
    [driver, "--direct", "--target", "aarch64",
     join(dir, "main.sn"), "-o", aPath],
    { encoding: "utf8" });
  assert.equal(builtA.status, 0, builtA.stderr);
  assert.ok(!builtA.stderr.includes("aarch64:"),
    builtA.stderr);
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  for (const [input, want] of [["", "5\n"], ["ab", "25\n"]]) {
    const runA: { status: number | null; stdout: string } =
      spawnSync(qemu, [aPath], { input, encoding: "utf8" });
    assert.equal(runA.status, 0);
    assert.equal(runA.stdout, want);
  }
});

// 区切りD1 snir-distributive-factor-int: the expanded
// form (a*b) +/- (a*c) rewrites to a*(b +/- c) only
// where the ZeroRing condition closes in seats -- b, c
// present Int, a Int/MaybeInt/Void, factor segment
// pure -- and the width exploration closes at the
// fixed 64 (overflow-width-exploration, 2026-12-28:
// overflow is the trigger to search the upper bits, a
// static width comes out, the RISC fixed length
// settles it): a known !_ or 0 factor, or intervals
// proving every intermediate and the final sum /
// i64 (the A safety valve), or past
// 64 under the wide-exact seat
// (wide-exact-128-carry, required width at most
// 129 = 128+carry carried as a seat claim, Shinichi's
// ruling that wide exact is 128+carry and nothing
// else): the exact reading agrees in both forms at
// that width -- final-only (width 65),
// both-products-out, a one-sided intermediate
// overflow (wide-intermediate), a b +/- c past i64
// (sum-wide), and the width-129 full mouth
// (full-width-129, the carry bit itself) --
// implemented on x64/AArch64 by the fixed-64
// wrapping ADD/SUB/MUL, whose low bits are the exact
// total's exactly. Where the exact total provably
// stands in i64 the surface is the exact value (the
// conditional theorem in the closed seat); past i64
// the exact-gated surface is !_ and the typed
// wrapping surface is not correct -- the named open
// wide-exact-surface-void-open, stated in the claim;
// no new word stands.
// An entry Int mouth carries the full i64 present-case
// interval, so a pin factor over literal summands
// closes where the summands' widths allow, and pin
// a, b, c closes at width 129. A required width past
// 129 declines by name with the width stated
// (distributive-overflow-oracle / wide-exact-exceeds-
// 128-carry; overflow-width-open where no interval
// states a width); the wrapping ring's identity
// alone does not fire. A Maybe summand
// declines by seat (the DIV result is MaybeInt since
// 4b): 2*(3+!_) = 6 against the expanded 8. A CALL
// factor declines (distributive-effectful-factor, D1b).
const distPin = (inn: Pin["in"]): Map<string, Pin> =>
  new Map([["f", { in: inn, out: ["Int"] }]]);
const witnessBody: Word[] = [
  ["PICK", 0], maybeLit(5), ["LT"], maybeLit(2), ["ADD"],
  maybeLit(3), ["MUL"],
  ["PICK", 1], maybeLit(5), ["LT"], maybeLit(2), ["ADD"],
  maybeLit(4), ["MUL"], ["ADD"], ["SLIDE", 1], ["RET"],
];
// [tag, main words, defs, pins, distributiveFactor
// sites, stdout, typed, cell, aarch64 refusals]
const distCases: [string, Word[], [string, Word[]][],
  Map<string, Pin>, string[], string, number, number,
  number][] = [
  // Literal intervals close the range seat; the word
  // count drops by the second factor segment plus one
  // MUL (7 pattern words -> 5), typed 4 -> 3.
  ["lit-left",
    [maybeLit(2), maybeLit(3), ["MUL"], maybeLit(2),
     maybeLit(4), ["MUL"], ["ADD"], ...maybePrint],
    [], new Map(), ["main"], "14\n", 3, 0, 0],
  ["lit-right-sub",
    [maybeLit(3), maybeLit(2), ["MUL"], maybeLit(4),
     maybeLit(2), ["MUL"], ["SUB"], ...maybePrint],
    [], new Map(), ["main"], "-2\n", 3, 0, 0],
  // !_ factor: both forms answer b + c for present
  // summands, overflow !_ included. The surviving MUL
  // types by the absent seat since 区切り4f (the
  // AArch64 refusal that stood here is gone).
  ["void-factor",
    [maybeLit(3), maybeLit(4), ["CALL", "f"], ...maybePrint],
    [["f", [["VOID"], ["PICK", 2], ["MUL"], ["VOID"],
      ["PICK", 2], ["MUL"], ["ADD"], ["SLIDE", 2],
      ["RET"]]]],
    distPin(["Int", "Int"]), ["f"], "7\n", 4, 0, 0],
  // 0 factor over unknown present summands.
  ["zero-factor",
    [maybeLit(3), maybeLit(4), ["CALL", "f"], ...maybePrint],
    [["f", [maybeLit(0), ["PICK", 2], ["MUL"], maybeLit(0),
      ["PICK", 2], ["MUL"], ["ADD"], ["SLIDE", 2],
      ["RET"]]]],
    distPin(["Int", "Int"]), ["f"], "0\n", 4, 0, 0],
  // MaybeInt factor from a DIV result: the present
  // interval [-6, 6] closes the range, and the absent
  // reading answers b + c in both forms.
  ["maybe-factor-div",
    [maybeLit(6), maybeLit(2), ["DIV"], maybeLit(3),
     ["MUL"], maybeLit(6), maybeLit(2), ["DIV"],
     maybeLit(4), ["MUL"], ["ADD"], ...maybePrint],
    [], new Map(), ["main"], "21\n", 4, 0, 0],
  ["maybe-factor-div0",
    [maybeLit(6), maybeLit(0), ["DIV"], maybeLit(3),
     ["MUL"], maybeLit(6), maybeLit(0), ["DIV"],
     maybeLit(4), ["MUL"], ["ADD"], ...maybePrint],
    [], new Map(), ["main"], "7\n", 4, 0, 0],
  // A witness-bounded factor ((x<5)+2 in [2,3]) over
  // literal summands: the second factor segment picks
  // the entry slot one deeper and still names it.
  ["witness-factor",
    [maybeLit(3), ["CALL", "f"], ...maybePrint],
    [["f", witnessBody]],
    distPin(["Int"]), ["f"], "21\n", 6, 0, 0],
  ["witness-factor-9",
    [maybeLit(9), ["CALL", "f"], ...maybePrint],
    [["f", witnessBody]],
    distPin(["Int"]), ["f"], "14\n", 6, 0, 0],
  // Nested: the first rewrite's result is the next
  // candidate's summand segment, and it fires again.
  ["nested",
    [maybeLit(2), maybeLit(3), ["MUL"], maybeLit(2),
     maybeLit(4), ["MUL"], ["ADD"], maybeLit(2),
     maybeLit(5), ["MUL"], ["ADD"], ...maybePrint],
    [], new Map(), ["main", "main"], "24\n", 4, 0, 0],
  // A jump over the pattern remaps past the shrink.
  ["jump-over-taken",
    [maybeLit(0), ["JZ", 10], maybeLit(2), maybeLit(3),
     ["MUL"], maybeLit(2), maybeLit(4), ["MUL"], ["ADD"],
     ["JMP", 11], maybeLit(99), ...maybePrint],
    [], new Map(), ["main"], "99\n", 4, 0, 0],
  ["jump-over-fallthrough",
    [maybeLit(1), ["JZ", 10], maybeLit(2), maybeLit(3),
     ["MUL"], maybeLit(2), maybeLit(4), ["MUL"], ["ADD"],
     ["JMP", 11], maybeLit(99), ...maybePrint],
    [], new Map(), ["main"], "14\n", 4, 0, 0],
  // Width exploration over a pin mouth: the entry Int
  // seat carries the full i64 interval, so a*0 + a*1
  // closes -- every intermediate and the final inside
  // i64 (overflow-width-fixed-64). The a*1 + a*1 form
  // over the same mouth fires under the width seat:
  // a*1, a*1 and 1+1 stand inside i64 and only the
  // final needs width 65 (final-only), both oracle
  // forms answering the sum in i64 and !_ past it;
  // the compiled wrapping value at 2^62 is INT_MIN,
  // the expanded form's exactly, on both targets.
  ["pin-a-zero-one",
    [maybeLit(21), ["CALL", "f"], ...maybePrint],
    [["f", [["PICK", 0], maybeLit(0), ["MUL"],
      ["PICK", 1], maybeLit(1), ["MUL"], ["ADD"],
      ["SLIDE", 1], ["RET"]]]],
    distPin(["Int"]), ["f"], "21\n", 4, 0, 0],
  ["pin-a-ones-final-only",
    [maybeLit(4611686018427387904), ["CALL", "f"],
     ...maybePrint],
    [["f", [["PICK", 0], maybeLit(1), ["MUL"],
      ["PICK", 1], maybeLit(1), ["MUL"], ["ADD"],
      ["SLIDE", 1], ["RET"]]]],
    distPin(["Int"]), ["f"], "-9223372036854775808\n",
    4, 0, 0],
  // Wide-exact: a one-sided intermediate overflow
  // fires at width 65 (wide-intermediate); the exact
  // total 2^62 stands in i64, where the checked
  // expanded oracle answered -2^62 by survival.
  ["lit-one-side-wide",
    [maybeLit(4611686018427387904), maybeLit(2),
     ["MUL"], maybeLit(4611686018427387904),
     maybeLit(-1), ["MUL"], ["ADD"], ...maybePrint],
    [], new Map(), ["main"], "4611686018427387904\n",
    3, 0, 0],
  // Pin a, b, c at full i64: required width 129 =
  // 128+carry (full-width-129), the carry bit carried
  // in the claim, never folded into the 128 seat.
  ["pin-abc-full-width-129",
    [maybeLit(2), maybeLit(3), maybeLit(4),
     ["CALL", "f"], ...maybePrint],
    [["f", [["PICK", 2], ["PICK", 2], ["MUL"],
      ["PICK", 3], ["PICK", 2], ["MUL"], ["ADD"],
      ["SLIDE", 3], ["RET"]]]],
    distPin(["Int", "Int", "Int"]), ["f"], "14\n",
    4, 0, 0],
];

test("direct: snir-distributive-factor-int fires, values agree on x64", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-dist-x64-"));
  for (const [tag, words, defs, pins, sites, want,
    typed, cell, refusals] of distCases) {
    const prog = maybeProgOf(words, defs);
    const x = emitX64(prog, pins);
    assert.deepEqual(x.distributiveFactor, sites, tag);
    assert.deepEqual(x.overflowWidthSeat,
      tag === "pin-a-ones-final-only"
        ? ["f: wide-exact-128-carry (required width " +
           "65, final-only, 128+carry, " +
           "wide-exact-surface-void-open)"]
        : tag === "lit-one-side-wide"
        ? ["main: wide-exact-128-carry (required " +
           "width 65, wide-intermediate, 128+carry)"]
        : tag === "pin-abc-full-width-129"
        ? ["f: wide-exact-128-carry (required width " +
           "129, full-width-129, 128+carry, " +
           "wide-exact-surface-void-open)"]
        : [], tag);
    assert.deepEqual(x.open, [], tag);
    assert.equal(x.typedWords, typed, `${tag} typed`);
    assert.equal(x.cellWords, cell, `${tag} cell`);
    // The LLVM comparison route keeps the expanded
    // form (distributive-factor-llvm): no firing, and
    // strictly more counted words (the dropped second
    // factor segment and its MUL).
    const l = emitLlvm(prog, pins);
    assert.deepEqual(l.distributiveFactor, [], tag);
    assert.deepEqual(l.overflowWidthSeat, [], tag);
    assert.ok(l.typedWords + l.cellWords > typed + cell,
      `${tag} llvm words`);
    const a = emitAarch64(prog, pins);
    assert.deepEqual(a.distributiveFactor, sites, tag);
    assert.equal(
      a.open.filter((o) => o.startsWith("aarch64:")).length,
      refusals, `${tag}: ${a.open.join("; ")}`);
    assembleElfAarch64(a.text);
    const path = join(dir, tag);
    writeFileSync(path, assembleElfX64(x.text));
    chmodSync(path, 0o755);
    const run = spawnSync(path, [], { encoding: "utf8" });
    assert.equal(run.status, 0, `${tag}: exit ${run.status}`);
    assert.equal(run.stdout, want, tag);
  }
});

test("direct: snir-distributive-factor-int values agree on aarch64", (t) => {
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "sign-dist-a64-"));
  for (const [tag, words, defs, pins, sites, want,
    , , refusals] of distCases) {
    const a = emitAarch64(maybeProgOf(words, defs), pins);
    assert.deepEqual(a.distributiveFactor, sites, tag);
    // A refused seat (the !_ factor's Cell MUL) exits
    // 97 by name there; only refusal-free shapes run.
    if (refusals > 0) continue;
    const path = join(dir, tag);
    writeFileSync(path, assembleElfAarch64(a.text));
    chmodSync(path, 0o755);
    const run: { status: number | null; stdout: string } =
      spawnSync(qemu as string, [path], { encoding: "utf8" });
    assert.equal(run.status, 0, `${tag}: exit ${run.status}`);
    assert.equal(run.stdout, want, tag);
  }
});

test("direct: snir-distributive-factor-int declines stay named", () => {
  const gDefs = new Map<string, Word[]>([
    ["g", [["PICK", 0], ["PICK", 1], ["MUL"],
      ["SLIDE", 1], ["RET"]]],
    ["f", [["PICK", 2], ["CALL", "g"], ["PICK", 2],
      ["MUL"], ["PICK", 3], ["CALL", "g"], ["PICK", 2],
      ["MUL"], ["ADD"], ["SLIDE", 3], ["RET"]]],
  ]);
  const gPins = new Map<string, Pin>([
    ["g", { in: ["Int"], out: ["Int"] }],
    ["f", { in: ["Int", "Int", "Int"], out: ["Int"] }],
  ]);
  // [tag, prog, pins, named decline, aarch64 refusals,
  //  stdout] -- every shape keeps the expanded form
  // and its expanded value.
  const cases: [string, ForthProgram, Map<string, Pin>,
    string, number, string][] = [
    // Pin a, b, c (width 129) and the literal one-sided
    // overflow (width 65) fired under wide-exact-128-
    // carry above; the declines left are the seat and
    // shape names below, plus overflow-width-open and
    // wide-exact-exceeds-128-carry in the width test.
    // Maybe summand, present DIV result: the seat
    // alone declines (4b MaybeInt), value expanded.
    ["maybe-summand-div",
      { defs: new Map(), words: [
          maybeLit(2), maybeLit(7), maybeLit(2), ["DIV"],
          ["MUL"], maybeLit(2), maybeLit(3), ["MUL"],
          ["ADD"], ...maybePrint] },
      new Map(), "distributive-maybe-summand", 0, "12\n"],
    // Maybe summand absent: expanded 2*!_ + 2*3 = 8,
    // where the factored form would answer 6.
    ["maybe-summand-head",
      { defs: new Map(), words: [
          maybeLit(2), ...maybeVoid, ["MUL"],
          maybeLit(2), maybeLit(3), ["MUL"], ["ADD"],
          ...maybePrint] },
      new Map(), "distributive-maybe-summand", 0, "8\n"],
    ["float-summand",
      { defs: new Map(), words: [
          maybeLit(2), ["FLIT", 1.5], ["MUL"], maybeLit(2),
          ["FLIT", 2.5], ["MUL"], ["ADD"], ...maybePrint] },
      // float-seat lowers the expanded form on
      // AArch64 too; the factoring decline stands.
      new Map(), "distributive-float", 0, "8.000000\n"],
    ["char-summand",
      { defs: new Map(), words: [
          maybeLit(2), ["CLIT", 97], ["MUL"], maybeLit(2),
          maybeLit(1), ["MUL"], ["ADD"], ...maybePrint] },
      new Map(), "distributive-char", 1, "196\n"],
    ["vessel-summand",
      { defs: new Map(), words: [
          maybeLit(2), ...maybeList(1, 2), ["MUL"],
          maybeLit(2), ...maybeList(3, 4), ["MUL"],
          ["ADD"], ...maybePresentPrint] },
      new Map(), "distributive-vessel", 3, "0\n"],
    ["product-summand",
      { defs: new Map(), words: [
          maybeLit(2), maybeLit(3), maybeLit(4),
          ["PRODUCT", 2], ["MUL"], maybeLit(2),
          maybeLit(5), maybeLit(6), ["PRODUCT", 2],
          ["MUL"], ["ADD"], ...maybePresentPrint] },
      new Map(), "distributive-product", 3, "0\n"],
    // CALL factor: evaluation count would change;
    // pure-CALL factoring is D1b.
    ["call-factor",
      { defs: gDefs, words: [maybeLit(3), maybeLit(4),
          maybeLit(5), ["CALL", "f"], ...maybePrint] },
      gPins, "distributive-effectful-factor", 0, "81\n"],
    ["fn-factor",
      { defs: new Map([["inc", [["RET"]]]]),
        fns: new Map([["inc", { arity: 1, captures: 0 }]]),
        words: [["CLOSURE", "inc:0"], maybeLit(3), ["MUL"],
          ["CLOSURE", "inc:0"], maybeLit(4), ["MUL"],
          ["ADD"], ...maybePrint] },
      new Map([["inc", { in: ["Int"], out: ["Int"] }]]),
      "distributive-fn-factor", 2, "7\n"],
    // The c segment reads the first product slot,
    // whose value the rewrite would move.
    ["segment-shape",
      { defs: new Map(), words: [
          maybeLit(2), maybeLit(3), ["MUL"], maybeLit(2),
          ["PICK", 1], ["MUL"], ["ADD"], ...maybePrint] },
      new Map(), "distributive-segment-shape", 0, "18\n"],
    // A jump target strictly inside the pattern.
    ["branch-target",
      { defs: new Map([["f", [
          maybeLit(2), maybeLit(3), ["MUL"], maybeLit(2),
          maybeLit(4), ["MUL"], ["ADD"], ["RET"],
          ["JMP", 2]]]]),
        words: [["CALL", "f"], ...maybePrint] },
      distPin([]), "distributive-branch-target", 0,
      "14\n"],
  ];
  const dir = mkdtempSync(join(tmpdir(), "sign-dist-decline-"));
  for (const [tag, prog, pins, named, refusals, want]
    of cases) {
    const x = emitX64(prog, pins);
    assert.deepEqual(x.distributiveFactor, [], tag);
    assert.ok(x.open.some((o) => o.includes(named)),
      `${tag}: ${x.open.join("; ")}`);
    assert.deepEqual(
      emitLlvm(prog, pins).distributiveFactor, [], tag);
    const a = emitAarch64(prog, pins);
    assert.deepEqual(a.distributiveFactor, [], tag);
    assert.equal(
      a.open.filter((o) => o.startsWith("aarch64:")).length,
      refusals, `${tag}: ${a.open.join("; ")}`);
    assembleElfAarch64(a.text);
    const path = join(dir, tag);
    writeFileSync(path, assembleElfX64(x.text));
    chmodSync(path, 0o755);
    const run = spawnSync(path, [], { encoding: "utf8" });
    assert.equal(run.status, 0, `${tag}: exit ${run.status}`);
    assert.equal(run.stdout, want, tag);
  }
});

test("direct: snir-distributive-factor-int seat numbers", () => {
  // Source shapes (say/main constant words included,
  // preevaluate off as in the design measurement):
  // expand pin a, b, c fires under wide-exact-128-
  // carry at width 129, typed 4 -> 3, cell 5; the
  // !_ factor fires, cell 7 -> 6;
  // the 0 factor fires, typed 4 -> 3. AArch64 refusals
  // move only where a Cell MUL leaves the stream.
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const imports = new Map([["io",
    readFileSync(join(root, "lib", "io.sn"), "utf8")]]);
  const srcShape = (sn0: string, st: string) => {
    const sn = "io@~\n" + sn0;
    const interp = runStTest(sn, st, { imports });
    const { pins } = snirPinsFromSt(interp.pins);
    const { prog } = emitSnir(sn, new Set(pins.keys()),
      { preevaluate: false, imports });
    return { prog, pins };
  };
  const expand = srcShape(
    "f: a b c? (a * b) + (a * c)\nmain: say (f 2 3 4)\n",
    "f 2 3 4 == 14\nf 1 1 1 == 2\n");
  const ex = emitX64(expand.prog, expand.pins);
  assert.deepEqual(ex.distributiveFactor, ["f"]);
  assert.deepEqual(ex.overflowWidthSeat,
    ["f: wide-exact-128-carry (required width 129, " +
     "full-width-129, 128+carry, " +
     "wide-exact-surface-void-open)"]);
  assert.equal(ex.typedWords, 3);
  assert.equal(ex.cellWords, 5);
  assert.ok(!emitAarch64(expand.prog, expand.pins).open
    .some((o) => o.startsWith("aarch64:")));
  const voidSrc = srcShape(
    "f: b c? (!_ * b) + (!_ * c)\nmain: say (f 3 4)\n",
    "f 3 4 == 7\nf 1 1 == 2\n");
  const vx = emitX64(voidSrc.prog, voidSrc.pins);
  assert.deepEqual(vx.distributiveFactor, ["f"]);
  // The surviving !_ MUL types by the absent seat
  // since 区切り4f: typed 2 -> 3, cell 6 -> 5, and
  // the AArch64 refusal is gone.
  assert.equal(vx.typedWords, 3);
  assert.equal(vx.cellWords, 5);
  assert.equal(
    emitAarch64(voidSrc.prog, voidSrc.pins).open
      .filter((o) => o.startsWith("aarch64:")).length, 0);
  const zeroSrc = srcShape(
    "f: b c? (0 * b) + (0 * c)\nmain: say (f 3 4)\n",
    "f 3 4 == 0\nf 1 1 == 0\n");
  const zx = emitX64(zeroSrc.prog, zeroSrc.pins);
  assert.deepEqual(zx.distributiveFactor, ["f"]);
  assert.equal(zx.typedWords, 3);
  assert.equal(zx.cellWords, 5);
  assert.ok(!emitAarch64(zeroSrc.prog, zeroSrc.pins).open
    .some((o) => o.startsWith("aarch64:")));
});

// overflow-width-exploration A, the B static width
// seat, and wide-exact-128-carry (all 2026-12-28):
// the seat carries the required width, at most
// 129 = 128+carry, where the exact reading agrees
// in both forms -- final-only at width 65,
// both-products-out, wide-intermediate (a one-sided
// intermediate overflow), sum-wide (b +/- c past
// i64), and full-width-129 (pin a, b, c: a*b width
// 128, the sum 129, the 129th bit the carry, never
// folded into the 128 seat; a __int128 intermediate
// alone does not close it) -- x64/AArch64
// implementing it with the fixed-64 wrapping
// ADD/SUB/MUL, the wide exact value never
// materialised, the result seat Int present with
// the exact total's low bits. Past 129 the decline
// is wide-exact-exceeds-128-carry with its width; a
// summand computed past its interval (x + 1 over a
// pin mouth) states no width: overflow-width-open.
// Endpoint regressions, pinned with their seat /
// open names asserted, never silent: pin-a-ones
// fires final-only, wrapping INT_MIN exact since
// lit-decimal-spelling-past-safe-integer closed the
// x64 LIT spelling divergence, both checked oracle
// forms !_ at 2^62; both-products-out literals fire
// at width 66 in ADD and SUB form; a=MIN, b=1, c=-1
// fires wide-intermediate at width 65 with the
// exact 0 (the checked expanded oracle answered
// MIN by survival); the literal one-sided shape
// fires with the exact 2^62; sum-wide fires with
// the wrapping INT_MIN (exact 2^63, gated !_); and
// pin-a-zero-one at 2^62 fires at the fixed 64 with
// the exact value.
test("direct: overflow-width-exploration claims and endpoints", (t) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const imports = new Map([["io",
    readFileSync(join(root, "lib", "io.sn"), "utf8")]]);
  const srcShape = (sn0: string, st: string) => {
    const sn = "io@~\n" + sn0;
    const interp = runStTest(sn, st, { imports });
    const { pins } = snirPinsFromSt(interp.pins);
    const { prog } = emitSnir(sn, new Set(pins.keys()),
      { preevaluate: false, imports });
    return { prog, pins };
  };
  const full129 = srcShape(
    "f: a b c? (a * b) + (a * c)\nmain: say (f 2 3 4)\n",
    "f 2 3 4 == 14\nf 1 1 1 == 2\n");
  const ex = emitX64(full129.prog, full129.pins);
  assert.deepEqual(ex.distributiveFactor, ["f"]);
  assert.deepEqual(ex.overflowWidthSeat,
    ["f: wide-exact-128-carry (required width 129, " +
     "full-width-129, 128+carry, " +
     "wide-exact-surface-void-open)"]);
  assert.deepEqual(
    emitLlvm(full129.prog, full129.pins)
      .overflowWidthSeat, []);
  const lit65 = srcShape(
    "main: say ((4611686018427387904 * 2) + " +
    "(4611686018427387904 * -1))\n", "");
  const lx = emitX64(lit65.prog, lit65.pins);
  assert.deepEqual(lx.distributiveFactor, ["main"]);
  assert.deepEqual(lx.overflowWidthSeat,
    ["main: wide-exact-128-carry (required width " +
     "65, wide-intermediate, 128+carry)"]);
  const widthOpen = srcShape(
    "f: x? (2 * (x + 1)) + (2 * 3)\nmain: say (f 4)\n",
    "f 4 == 16\nf 1 == 10\n");
  const wx = emitX64(widthOpen.prog, widthOpen.pins);
  assert.deepEqual(wx.distributiveFactor, []);
  assert.deepEqual(wx.overflowWidthSeat, []);
  assert.ok(wx.open.some((o) => o.includes(
    "overflow-width-open (b width not statically " +
    "determined from the seats)")), wx.open.join("; "));
  const hand = (
    b: number, c: number, arg: number,
  ): ForthProgram => ({
    defs: new Map([["f", [["PICK", 0], maybeLit(b),
      ["MUL"], ["PICK", 1], maybeLit(c), ["MUL"],
      ["ADD"], ["SLIDE", 1], ["RET"]]]]),
    words: [maybeLit(arg), ["CALL", "f"], ...maybePrint],
  });
  const handPins = distPin(["Int"]);
  const dir = mkdtempSync(join(tmpdir(), "sign-ovf-width-"));
  const runBoth = (
    tag: string, prog: ForthProgram, want: string,
  ): void => {
    const x = emitX64(prog, handPins);
    const xPath = join(dir, `${tag}-x64`);
    writeFileSync(xPath, assembleElfX64(x.text));
    chmodSync(xPath, 0o755);
    const xRun = spawnSync(xPath, [], { encoding: "utf8" });
    assert.equal(xRun.status, 0, tag);
    assert.equal(xRun.stdout, want, `${tag} x64`);
    const a = emitAarch64(prog, handPins);
    assert.equal(
      a.open.filter((o) => o.startsWith("aarch64:")).length,
      0, tag);
    const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
      .find((cmd) => have(cmd));
    if (!qemu) return;
    const aPath = join(dir, `${tag}-a64`);
    writeFileSync(aPath, assembleElfAarch64(a.text));
    chmodSync(aPath, 0o755);
    const aRun: { status: number | null; stdout: string } =
      spawnSync(qemu, [aPath], { encoding: "utf8" });
    assert.equal(aRun.status, 0, tag);
    assert.equal(aRun.stdout, want, `${tag} a64`);
  };
  // pin-a-ones-final-ovf: final width 65, fires
  // final-only under the width seat, wrapping INT_MIN
  // exact both targets, no decline standing.
  const ones = hand(1, 1, 4611686018427387904);
  const ox = emitX64(ones, handPins);
  assert.deepEqual(ox.distributiveFactor, ["f"]);
  assert.deepEqual(ox.overflowWidthSeat,
    ["f: wide-exact-128-carry (required width 65, " +
     "final-only, 128+carry, " +
     "wide-exact-surface-void-open)"]);
  assert.deepEqual(ox.open, []);
  assert.deepEqual(
    emitAarch64(ones, handPins).overflowWidthSeat,
    ox.overflowWidthSeat);
  assert.deepEqual(
    emitLlvm(ones, handPins).overflowWidthSeat, []);
  runBoth("ones", ones, "-9223372036854775808\n");
  // both-products-out: 2^62*3 +/- 2^62*(+/-3), both
  // products wholly past i64, b +/- c = 6 inside, the
  // factored product wholly past it -- both oracle
  // forms !_ -- fires at width 66, wrapping INT_MIN
  // exact both targets in ADD and SUB form.
  for (const [tag, c, op] of [
    ["both-out-add", 3, "ADD"],
    ["both-out-sub", -3, "SUB"],
  ] as [string, number, string][]) {
    const prog: ForthProgram = {
      defs: new Map(), words: [
        maybeLit(4611686018427387904), maybeLit(3),
        ["MUL"], maybeLit(4611686018427387904),
        maybeLit(c), ["MUL"], [op], ...maybePrint] };
    const bx = emitX64(prog, new Map());
    assert.deepEqual(bx.distributiveFactor, ["main"], tag);
    assert.deepEqual(bx.overflowWidthSeat,
      ["main: wide-exact-128-carry (required width " +
       "66, both-products-out, 128+carry, " +
       "wide-exact-surface-void-open)"], tag);
    assert.deepEqual(bx.open, [], tag);
    runBoth(tag, prog, "-9223372036854775808\n");
  }
  // a=MIN, b=1, c=-1: the a*c endpoint needs width
  // 65, wide-intermediate; the exact total is 0.
  const minEnd = hand(1, -1, -9223372036854775808);
  const mx = emitX64(minEnd, handPins);
  assert.deepEqual(mx.distributiveFactor, ["f"]);
  assert.deepEqual(mx.overflowWidthSeat,
    ["f: wide-exact-128-carry (required width 65, " +
     "wide-intermediate, 128+carry)"]);
  assert.deepEqual(mx.open, []);
  runBoth("min-end", minEnd, "0\n");
  // sum-wide: 1*2^62 + 1*2^62, b + c = 2^63 past
  // i64; exact total 2^63 (gated !_), wrapping
  // INT_MIN stands.
  const sumWide: ForthProgram = {
    defs: new Map(), words: [
      maybeLit(1), maybeLit(4611686018427387904),
      ["MUL"], maybeLit(1),
      maybeLit(4611686018427387904), ["MUL"], ["ADD"],
      ...maybePrint] };
  const sx = emitX64(sumWide, new Map());
  assert.deepEqual(sx.distributiveFactor, ["main"]);
  assert.deepEqual(sx.overflowWidthSeat,
    ["main: wide-exact-128-carry (required width " +
     "65, sum-wide, 128+carry, " +
     "wide-exact-surface-void-open)"]);
  assert.deepEqual(sx.open, []);
  runBoth("sum-wide", sumWide,
    "-9223372036854775808\n");
  // Past 128+carry: a literal factor at 2^70 needs
  // width 142; the carry bit is the last extension
  // the seat states, so the decline stands named
  // and the expanded form answers.
  const exceeds: ForthProgram = {
    defs: new Map(), words: [
      maybeLit(2 ** 70), maybeLit(2 ** 70), ["MUL"],
      maybeLit(2 ** 70), maybeLit(1), ["MUL"], ["ADD"],
      ...maybePrint] };
  const wx2 = emitX64(exceeds, new Map());
  assert.deepEqual(wx2.distributiveFactor, []);
  assert.deepEqual(wx2.overflowWidthSeat, []);
  assert.ok(wx2.open.some((o) => o.includes(
    "wide-exact-exceeds-128-carry (required width " +
    "142, 128+carry)")), wx2.open.join("; "));
  runBoth("exceeds-128-carry", exceeds, "0\n");
  // pin-a-zero-one: width closes at 64, fires, exact
  // 2^62 on both targets.
  const zeroOne = hand(0, 1, 4611686018427387904);
  const zx = emitX64(zeroOne, handPins);
  assert.deepEqual(zx.distributiveFactor, ["f"]);
  assert.deepEqual(zx.overflowWidthSeat, []);
  assert.deepEqual(zx.open, []);
  runBoth("zero-one", zeroOne, "4611686018427387904\n");
  if (!["qemu-aarch64", "qemu-aarch64-static"]
      .some((cmd) => have(cmd))) {
    t.skip("qemu-aarch64 not available; assembled only");
  }
});

// gpgpu-kernel-seat (2026-12-28): the analytic
// (massively parallel) seat claim named before any
// execution -- a MAPAPPLY/FOLDOP over a present
// vessel records buffer/length/element/result, the
// SPU value/address/length/result registers read as
// seats, with execution declining by name
// (gpgpu-kernel-execution-open). No kernel launches
// and no new word stands: the CPU lowering is the
// execution, so the printed values are the oracle's
// on both direct targets, and the record stands on
// LLVM too (seat annotation, common to all routes).
// A Maybe/Cell buffer states no claim and records
// nothing (gpgpu-kernel-buffer-seat-open, ledger
// name, not per site).
test("direct: gpgpu-kernel-seat candidate claims", (t) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const imports = new Map([["io",
    readFileSync(join(root, "lib", "io.sn"), "utf8")]]);
  const srcShape = (sn0: string, st: string) => {
    const sn = "io@~\n" + sn0;
    const interp = runStTest(sn, st, { imports });
    const { pins } = snirPinsFromSt(interp.pins);
    const { prog } = emitSnir(sn, new Set(pins.keys()),
      { preevaluate: false, imports });
    return { prog, pins };
  };
  const dir = mkdtempSync(join(tmpdir(), "sign-gpgpu-seat-"));
  const runX64 = (
    tag: string, prog: ForthProgram,
    pins: Map<string, Pin>, want: string,
  ): void => {
    const x = emitX64(prog, pins);
    const xPath = join(dir, `${tag}-x64`);
    writeFileSync(xPath, assembleElfX64(x.text));
    chmodSync(xPath, 0o755);
    const run = spawnSync(xPath, [], { encoding: "utf8" });
    assert.equal(run.status, 0, tag);
    assert.equal(run.stdout, want, tag);
    const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
      .find((cmd) => have(cmd));
    if (!qemu) return;
    const a = emitAarch64(prog, pins);
    assert.deepEqual(a.gpgpuKernelSeat, x.gpgpuKernelSeat, tag);
    const aPath = join(dir, `${tag}-a64`);
    writeFileSync(aPath, assembleElfAarch64(a.text));
    chmodSync(aPath, 0o755);
    const aRun = spawnSync(qemu, [aPath], { encoding: "utf8" });
    assert.equal(aRun.status, 0, tag);
    assert.equal(aRun.stdout, want, `${tag} a64`);
  };
  // Fold over a counted vessel: exact length claim,
  // present Int result, typed loop still the
  // execution (6 on both targets).
  const fold = srcShape("main: say ([+] [1 2 3])\n", "");
  const fx = emitX64(fold.prog, fold.pins);
  assert.deepEqual(fx.gpgpuKernelSeat,
    ["capture$fold0: gpgpu-kernel-seat candidate " +
     "(fold op 0, buffer [Int ~Int]@=3, length =3, " +
     "element Int, result Int, execution " +
     "gpgpu-kernel-execution-open)"]);
  assert.deepEqual(
    emitLlvm(fold.prog, fold.pins).gpgpuKernelSeat,
    fx.gpgpuKernelSeat);
  runX64("fold", fold.prog, fold.pins, "6\n6\n");
  // Fold over a pin mouth: the length claim is the
  // observed lower bound, not an exact lane count.
  const pinFold = srcShape(
    "f: xs? [+] xs\nmain: say (f [1 2 3])\n",
    "f [1 2 3] = 6\nf [4 5] = 9\n");
  assert.deepEqual(
    emitX64(pinFold.prog, pinFold.pins).gpgpuKernelSeat,
    ["capture$fold0: gpgpu-kernel-seat candidate " +
     "(fold op 0, buffer [Int ~Int]@>=2, length >=2, " +
     "element Int, result Int, execution " +
     "gpgpu-kernel-execution-open)"]);
  runX64("pin-fold", pinFold.prog, pinFold.pins, "6\n6\n");
  // Float fold: the analytic element seat stands as
  // a candidate; float-seat lowers the fold loop
  // itself, result keeps its Maybe seat, the error
  // boundary unstated.
  const floatFold = srcShape(
    "main: say ([+] [1.5 2.5])\n", "");
  const ffx = emitX64(floatFold.prog, floatFold.pins);
  assert.deepEqual(ffx.gpgpuKernelSeat,
    ["capture$fold0: gpgpu-kernel-seat candidate " +
     "(fold op 0, buffer [Float ~Float]@=2, length =2, " +
     "element Float, result MaybeFloat, execution " +
     "gpgpu-kernel-execution-open)"]);
  assert.deepEqual(ffx.floatSeat, ["capture$fold0: FOLDOP"]);
  assert.ok(!ffx.open.some((o) =>
    o.includes("typed-foldop-float")), ffx.open.join("; "));
  // Map over a counted vessel: elementwise lane
  // shape, result Cell (mapapply-result-collapse
  // stands); execution is not asserted here, the
  // claim record is this slice's object.
  const map = srcShape("main: say ([+ 1,] [1 2 3])\n", "");
  const mx = emitX64(map.prog, map.pins);
  assert.equal(mx.gpgpuKernelSeat.length, 1);
  assert.ok(mx.gpgpuKernelSeat[0]?.includes(
    "gpgpu-kernel-seat candidate (map, buffer " +
    "[Int ~Int]@=3, length =3, element Int, " +
    "result Cell, execution " +
    "gpgpu-kernel-execution-open)"),
    mx.gpgpuKernelSeat.join("; "));
  // No vessel seat, no claim: a scalar fold input
  // records nothing.
  const scalar: ForthProgram = {
    defs: new Map(),
    words: [["LIT", 7], ["FOLDOP", 0], ...maybePrint],
  };
  assert.deepEqual(
    emitX64(scalar, new Map()).gpgpuKernelSeat, []);
  if (!["qemu-aarch64", "qemu-aarch64-static"]
      .some((cmd) => have(cmd))) {
    t.skip("qemu-aarch64 not available; assembled only");
  }
});

// timer-seat (2026-12-28): the analytic / algebraic
// IO boundary named before any clock stands -- a
// write-once EMIT of a present scalar seat and a
// read-once FORCE of a Place seat record the claim
// (value/address/result present, one word once) with
// deadline, clock source, and write completion
// declining by name (timer-deadline-open,
// timer-clock-source-open, timer-completion-open).
// No clock is read and no new word stands: the
// lowering that already stands is the execution, so
// the printed values are the oracle's on both direct
// targets, and the record stands on LLVM too (seat
// annotation, common to all routes). A Cell/Maybe
// seat states no claim and records nothing
// (timer-seat-io-seat-open, ledger name, not per
// site); FORCE of an Addr is the algebraic delay
// force and records nothing by design.
test("direct: timer-seat candidate claims", (t) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const imports = new Map([["io",
    readFileSync(join(root, "lib", "io.sn"), "utf8")]]);
  const srcShape = (sn0: string, st: string) => {
    const sn = "io@~\n" + sn0;
    const interp = runStTest(sn, st, { imports });
    const { pins } = snirPinsFromSt(interp.pins);
    const { prog } = emitSnir(sn, new Set(pins.keys()),
      { preevaluate: false, imports });
    return { prog, pins };
  };
  const dir = mkdtempSync(join(tmpdir(), "sign-timer-seat-"));
  const runBoth = (
    tag: string, prog: ForthProgram,
    pins: Map<string, Pin>, want: string,
    input?: string,
  ): void => {
    const x = emitX64(prog, pins);
    const xPath = join(dir, `${tag}-x64`);
    writeFileSync(xPath, assembleElfX64(x.text));
    chmodSync(xPath, 0o755);
    const run = spawnSync(xPath, [], {
      encoding: "utf8", input });
    assert.equal(run.status, 0, tag);
    assert.equal(run.stdout, want, tag);
    const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
      .find((cmd) => have(cmd));
    if (!qemu) return;
    const a = emitAarch64(prog, pins);
    assert.deepEqual(a.timerSeat, x.timerSeat, tag);
    const aPath = join(dir, `${tag}-a64`);
    writeFileSync(aPath, assembleElfAarch64(a.text));
    chmodSync(aPath, 0o755);
    const aRun = spawnSync(qemu, [aPath], {
      encoding: "utf8", input });
    assert.equal(aRun.status, 0, tag);
    assert.equal(aRun.stdout, want, `${tag} a64`);
  };
  // Write face: say pinned Int -> Int, so the EMIT
  // inside say stands at a present Int seat; the
  // value writes once and crosses back unchanged
  // (42 twice: say's write, then main's own EMIT,
  // whose Cell seat records nothing).
  const say = srcShape("main: say 42\n",
    "say 42 = 42\nsay 0 = 0\n");
  const sx = emitX64(say.prog, say.pins);
  assert.deepEqual(sx.timerSeat,
    ["say: timer-seat candidate (write-once, " +
     "value Int, result Int unchanged, present " +
     "stated, completion timer-completion-open, " +
     "deadline timer-deadline-open, clock " +
     "timer-clock-source-open)"]);
  assert.deepEqual(
    emitLlvm(say.prog, say.pins).timerSeat, sx.timerSeat);
  runBoth("say", say.prog, say.pins, "42\n42\n");
  // Read face: @ of the stdin place reads one word
  // once; present is the length word (2 for "56",
  // 0 on empty input -- the length word itself
  // stands present), and past the written words
  // the answer is !_ (no output), never a
  // fabricated word and never a block.
  const ask = srcShape("main: @8x10000000\n", "");
  const ax = emitX64(ask.prog, ask.pins);
  assert.deepEqual(ax.timerSeat,
    ["main: timer-seat candidate (read-once, " +
     "address Place, result MaybeInt, present " +
     "arrived-or-!_, deadline timer-deadline-open, " +
     "clock timer-clock-source-open)"]);
  assert.deepEqual(
    emitLlvm(ask.prog, ask.pins).timerSeat, ax.timerSeat);
  runBoth("ask", ask.prog, ask.pins, "2\n", "56");
  runBoth("ask-empty", ask.prog, ask.pins, "0\n", "");
  const past = srcShape("main: @8x10000010\n", "");
  assert.deepEqual(
    emitX64(past.prog, past.pins).timerSeat, ax.timerSeat);
  runBoth("ask-past", past.prog, past.pins, "", "5");
  // No seat claim, no record: say unpinned rides as
  // Cell at its mouth (io-mouth-seat), and the
  // algebraic delay force (@ of an Addr) is not an
  // IO read.
  const unpinned = srcShape("main: say 42\n", "");
  assert.deepEqual(
    emitX64(unpinned.prog, unpinned.pins).timerSeat, []);
  const delay = srcShape(
    "g: x? x + 1\nd : $[g]\nmain: (@d) 41\n",
    "g 41 = 42\ng 0 = 1\n");
  assert.deepEqual(
    emitX64(delay.prog, delay.pins).timerSeat, []);
  runBoth("delay", delay.prog, delay.pins, "42\n");
  if (!["qemu-aarch64", "qemu-aarch64-static"]
      .some((cmd) => have(cmd))) {
    t.skip("qemu-aarch64 not available; assembled only");
  }
});

// Driver real entrance: (!_ * b) + (!_ * 4) with b read
// from stdin length -- the !_ factor fires in f, the
// answer is b + 4 on x64, and no distributive decline
// stands in the ledger. AArch64 builds with the one
// Cell MUL refusal named; execution needs qemu.
test("direct: snir-distributive-factor-int through the --direct driver", (t) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const driver = join(root, "bin", "sign.mjs");
  const dir = mkdtempSync(join(tmpdir(), "sign-dist-driver-"));
  writeFileSync(join(dir, "main.sn"),
    "io@~\nf: b c? (!_ * b) + (!_ * c)\n" +
    "main: f (ask 8x10000000) 4\n");
  writeFileSync(join(dir, "main.st"),
    "f 3 4 = 7\nf 1 1 = 2\n");
  const progPath = join(dir, "prog");
  const built = spawnSync("node",
    [driver, "--direct", join(dir, "main.sn"), "-o", progPath],
    { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  assert.ok(!built.stderr.includes("distributive-"),
    built.stderr);
  for (const [input, want] of [["abc", "7\n"], ["", "4\n"]]) {
    const run = spawnSync(progPath, [],
      { input, encoding: "utf8" });
    assert.equal(run.status, 0);
    assert.equal(run.stdout, want);
  }
  const aPath = join(dir, "prog-a64");
  const builtA = spawnSync("node",
    [driver, "--direct", "--target", "aarch64",
     join(dir, "main.sn"), "-o", aPath],
    { encoding: "utf8" });
  assert.equal(builtA.status, 0, builtA.stderr);
  assert.ok(!builtA.stderr.includes("distributive-"),
    builtA.stderr);
  // The !_ MUL types by the absent seat since
  // 区切り4f: no AArch64 refusal stands.
  assert.ok(!builtA.stderr.includes("aarch64:"),
    builtA.stderr);
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  const runA: { status: number | null; stdout: string } =
    spawnSync(qemu, [aPath], { input: "abc", encoding: "utf8" });
  assert.equal(runA.status, 0);
  assert.equal(runA.stdout, "7\n");
});

// 区切り4e snir-entry-seat-inference: the effective
// entry seat is the join of the pin seat with every
// CALL candidate row and every APPLY present-part
// contribution, the result seat is the RET join at
// that entry, both widened monotonically from Bottom
// in one fixed point. A Maybe argument at a present
// pin mouth widens the entry to the Maybe seat and
// the body reads the tag inline (4a), so g(!_) answers
// the survival 5 instead of the void payload 0; an
// unpinned definition whose sites agree closes typed
// with no pin at all. Declines stay named: escape,
// partial apply, capture, kind, io mouth, Cell join,
// no site -- and where widening past a pin drops a
// typed seat (vessel/float/char mouth or result), the
// mouth guard plus absent-side clone
// (entry-guard-clone) keeps the present side typed
// where the tag check determines the seat kind
// uniquely, and declines by name where the claim
// stands deeper than the mouth tag, with the widened
// entry standing so the answer still closes.
const entrySrc = (sn0: string, st = "") => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const imports = new Map([["io",
    readFileSync(join(root, "lib", "io.sn"), "utf8")]]);
  const sn = "io@~\n" + sn0;
  const interp = st ? runStTest(sn, st, { imports }) : null;
  const { pins } = interp
    ? snirPinsFromSt(interp.pins) : { pins: new Map() };
  const { prog } = emitSnir(sn, new Set(pins.keys()),
    { preevaluate: false, imports });
  return { prog, pins };
};
const entryRun = (
  dir: string, tag: string, prog: ForthProgram,
  pins: Map<string, Pin>,
): string => {
  const x = emitX64(prog, pins);
  const path = join(dir, tag);
  writeFileSync(path, assembleElfX64(x.text));
  chmodSync(path, 0o755);
  const run = spawnSync(path, [], { encoding: "utf8" });
  assert.equal(run.status, 0, `${tag}: exit ${run.status}`);
  return run.stdout;
};
const a64Refusals = (
  prog: ForthProgram, pins: Map<string, Pin>,
): number => emitAarch64(prog, pins).open
  .filter((o) => o.startsWith("aarch64:")).length;

test("direct: snir-entry-seat-inference fires, values agree on x64", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-entry-x64-"));
  // Pin widening: g pin Int fed a MaybeInt CALL row.
  // The entry widens, pin-entry-maybe-call closes, the
  // record marks pin-entry-widened and the open ledger
  // carries the widening itself, and the present
  // control g(41) records nothing (closed by pin).
  const gProg = (words: Word[]): ForthProgram => ({
    defs: new Map([["g", [["PICK", 0], maybeLit(5), ["MUL"],
      ["SLIDE", 1], ["RET"]]]]),
    fns: new Map([["g",
      { arity: 1, captures: 0, kind: "plain" as const }]]),
    words,
  });
  const gPins = new Map<string, Pin>(
    [["g", { in: ["Int"], out: ["Int"] }]]);
  const gMaybe = gProg([maybeLit(10), maybeLit(0), ["DIV"],
    ["CALL", "g"], ...maybePrint]);
  const gx = emitX64(gMaybe, gPins);
  assert.deepEqual(gx.open, [
    "def g pin-entry-widened, effective entry seats " +
      "[MaybeInt] widen past pin [Int]; pin assert " +
      "stands, execution entry rides the join",
  ]);
  assert.deepEqual(gx.inferredEntry, [
    "g: [MaybeInt] -> [Int] (call 1, apply 0) " +
      "pin-entry-widened",
  ]);
  assert.deepEqual(gx.maybeIntArith, ["g"]);
  assert.equal(gx.typedWords, 4);
  assert.equal(gx.cellWords, 0);
  assert.equal(a64Refusals(gMaybe, gPins), 0);
  assert.equal(entryRun(dir, "g-maybe", gMaybe, gPins), "5\n");
  // The LLVM route shares the seat annotation, so the
  // record stands there too.
  assert.deepEqual(emitLlvm(gMaybe, gPins).inferredEntry,
    gx.inferredEntry);
  assert.deepEqual(emitLlvm(gMaybe, gPins).open, gx.open);
  const gPresent = gProg([maybeLit(41), ["CALL", "g"],
    ...maybePrint]);
  assert.deepEqual(emitX64(gPresent, gPins).inferredEntry, []);
  assert.equal(entryRun(dir, "g-present", gPresent, gPins),
    "205\n");
  // Result widening: sq(!_) answers !_ , the downstream
  // MUL reads the MaybeInt result seat typed: 2, not 0.
  const sqProg: ForthProgram = {
    defs: new Map([["sq", [["PICK", 0], ["PICK", 1], ["MUL"],
      ["SLIDE", 1], ["RET"]]]]),
    fns: new Map([["sq",
      { arity: 1, captures: 0, kind: "plain" as const }]]),
    words: [...headEmpty, ["CALL", "sq"], maybeLit(2), ["MUL"],
      ...maybePrint],
  };
  const sqPins = new Map<string, Pin>(
    [["sq", { in: ["Int"], out: ["Int"] }]]);
  const sqx = emitX64(sqProg, sqPins);
  assert.deepEqual(sqx.open, [
    "def sq pin-entry-widened, effective entry seats " +
      "[MaybeInt] widen past pin [Int]; pin assert " +
      "stands, execution entry rides the join",
  ]);
  assert.deepEqual(sqx.inferredEntry, [
    "sq: [MaybeInt] -> [MaybeInt] (call 1, apply 0) " +
      "pin-entry-widened pin-out-widened",
  ]);
  assert.deepEqual(sqx.maybeIntArith, ["sq", "main"]);
  assert.equal(sqx.typedWords, 5);
  assert.equal(sqx.cellWords, 0);
  assert.equal(entryRun(dir, "sq-maybe", sqProg, sqPins),
    "2\n");
  // Unpinned sites agreeing close typed with no pin:
  // inc Int rows, val arity 0, add2 two seats, and the
  // cd recursion (external CALL Int plus self APPLY
  // present part Int; Bottom start is what lets the
  // self candidate close instead of sticking at Cell).
  // Source shapes print twice (say plus the main
  // result); typed/cell include the io constant words.
  const shapes: [string, string, string, string[], number,
    number, string][] = [
    ["inc", "inc: x? x + 1\nmain: say ((inc 41) + (inc 1))\n",
      "", ["inc: [Int] -> [Int] (call 2, apply 0)"], 4, 5,
      "44\n44\n"],
    ["val", "val: 41\nmain: say (val + 1)\n",
      "", ["val: [] -> [Int] (call 1, apply 0)"], 2, 5,
      "42\n42\n"],
    ["add2", "add2: x y? x + y\nmain: say ((add2 40 1) + 1)\n",
      "", ["add2: [Int, Int] -> [Int] (call 1, apply 0)"],
      3, 5, "42\n42\n"],
    ["cd", "cd: n?\n\tn = 0: 0\n\t(cd (n - 1)) + 1\n" +
      "main: say (cd 5)\n",
      "", ["cd: [Int] -> [Int] (call 1, apply 1)"], 9, 8,
      "5\n5\n"],
  ];
  for (const [tag, sn, st, inferred, typed, cell, want]
    of shapes) {
    const { prog, pins } = entrySrc(sn, st);
    const x = emitX64(prog, pins);
    assert.deepEqual(x.inferredEntry, inferred, tag);
    assert.equal(x.typedWords, typed, `${tag} typed`);
    assert.equal(x.cellWords, cell, `${tag} cell`);
    assert.equal(a64Refusals(prog, pins), 0, tag);
    assert.ok(!x.open.some((o) =>
      o.includes("unpinned") && !o.includes("CALL main") &&
      !o.includes("CALL say")), `${tag}: ${x.open.join("; ")}`);
    assert.equal(entryRun(dir, tag, prog, pins), want, tag);
  }
  // The walk chain: once's entry is the Int its APPLY
  // site in lp feeds it, its result Int closes the lp
  // seat, big's result stands at its counted length
  // ([Int ~Int]@=64, 区切り4c) under sum's pin
  // ([Int ~Int]@>=3 since the pin-length-bound-cap
  // widening, the plain bound capped at 3) -- the
  // CALL sum seat
  // mismatch that stood here is gone -- and the one
  // AArch64 refusal (once's ADD) is gone. What stands
  // named: the io mouths and sum's length widening
  // (the recursive xs candidate stands plain, so the
  // entry widens past the pin's bound by name).
  const bigRow = Array.from({ length: 64 }, (_, i) => i + 1)
    .join(" ");
  const walk = entrySrc(
    "sum: [x ~xs]?\n\txs ' 0: x + (sum xs)\n\tx\n" +
    `big: [${bigRow}]\n` +
    "once: a? a + ((sum big) | 0)\n" +
    "lp: n a?\n\tn = 0: a\n\tlp (n - 1) (once a)\n" +
    "main: say (lp 3 0)\n",
    "sum [1 2 3] == 6\nlp 3 0 == 6240\n");
  const wx = emitX64(walk.prog, walk.pins);
  assert.deepEqual(wx.inferredEntry, [
    "sum: [[Int ~Int]] -> [MaybeInt] (call 2, apply 0) " +
      "pin-entry-widened pin-out-widened",
    "big: [] -> [[Int ~Int]@=64] (call 1, apply 0)",
    "once: [Int] -> [Int] (call 0, apply 1)",
  ]);
  // once's ADD reads the | result at Int since
  // present-narrowing (区切り4f) closes the ternary
  // seat; sum's guard-row ADD still reads MaybeInt.
  assert.deepEqual(wx.maybeIntArith, ["sum"]);
  assert.deepEqual(wx.lengthSeat, ["big"]);
  assert.equal(wx.typedWords, 22);
  assert.equal(wx.cellWords, 77);
  assert.equal(a64Refusals(walk.prog, walk.pins), 0);
  assert.ok(!wx.open.some((o) => o.includes("CALL sum")),
    wx.open.join("; "));
  assert.ok(wx.open.some((o) => o.includes("io-mouth-seat")),
    wx.open.join("; "));
  assert.ok(wx.open.some((o) =>
    o.includes("def sum pin-entry-widened") &&
    o.includes("widen past pin [[Int ~Int]@>=3]")),
    wx.open.join("; "));
  assert.ok(!wx.open.some((o) =>
    o.includes("CALL big") || o.includes("CALL once") ||
    o.includes("CALL lp")), wx.open.join("; "));
  assert.equal(entryRun(dir, "walk", walk.prog, walk.pins),
    "6240\n6240\n");
});

test("direct: snir-entry-seat-inference declines stay named", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-entry-decline-"));
  // [tag, source, st, named open, typed, cell, refusals,
  //  stdout] -- the answer agrees with the oracle in
  // every decline shape; only the seat claim drops.
  const shapes: [string, string, string, string, number,
    number, number, string][] = [
    // Int/Str rows join to Cell; the scalar side
    // closes by mouth guard (cell-join-guard): the
    // Int tag rides the typed present side, the Str
    // tag the Cell clone on arith_cell, so one
    // AArch64 refusal (main's own Cell ADD) stands.
    ["cell-join-mixed",
      "id2: x? x + 1\nmain: say ((id2 41) + (id2 `a`))\n",
      "", "def id2 entry-inference-cell-join", 1, 9, 1,
      "42\n42\n"],
    // A vessel candidate at its counted length
    // ([Int ~Int]@=3, 区切り4c) beside an Int row:
    // the entry joins as the cons claim
    // [Int ~[Int ~Int]] (cons-claim), and the ADD
    // over it declines by name -- arithmetic over a
    // collapse union has no one seat.
    ["cell-join-cell",
      "inc: x? x + 1\nbig: [1 2 3]\n" +
      "main: say ((inc 41) + (inc big))\n",
      "", "inc: ADD over non-numeric seats", 1, 14, 2,
      "42\n42\n"],
    // Identity stored in a vessel: escape.
    ["escape-vessel",
      "inc: x? x + 1\nmain: say (([inc] ' 0) 41)\n",
      "", "def inc entry-inference-escape", 0, 11, 1,
      "41\n41\n"],
    // Identity handed to twice through the compose
    // capture, pin standing: pin-entry-escape stands,
    // and the kind-checking mouth guard plus clone
    // (entry-guard-clone) keeps the present side
    // typed -- inc ADD typed on the present side, the
    // Cell clone's ADD on arith_cell, so the AArch64
    // refusal the Cell entry carried is gone.
    ["escape-twice-pin",
      "twice: f x? f (f x)\ninc: x? x + 1\n" +
      "main: say (twice inc 40)\n",
      "inc 41 == 42\ninc 0 == 1\n",
      "def inc pin-entry-escape", 1, 22, 0, ""],
    ["escape-twice-unpinned",
      "twice: f x? f (f x)\ninc: x? x + 1\n" +
      "main: say ((inc 1) + (twice inc 40))\n",
      "", "def inc entry-inference-escape", 0, 22, 2,
      "2\n2\n"],
    // Arity 2 fed a Maybe at the first mouth: the
    // bound count itself is undecided (it binds or it
    // does not), so no seat claim stands and the
    // partial application declines by name
    // (seat-claim-transport). A Maybe at the last
    // mouth fulfills instead: the bound row joins.
    ["partial-apply",
      "add2: x y? x + y\nmain: say (add2 (10 / 0) 2)\n",
      "", "def add2 entry-inference-partial-apply", 1, 9, 1,
      ""],
  ];
  for (const [tag, sn, st, named, typed, cell, refusals,
    want] of shapes) {
    const { prog, pins } = entrySrc(sn, st);
    const x = emitX64(prog, pins);
    assert.ok(x.open.some((o) => o.includes(named)),
      `${tag}: ${x.open.join("; ")}`);
    assert.equal(x.typedWords, typed, `${tag} typed`);
    assert.equal(x.cellWords, cell, `${tag} cell`);
    assert.equal(a64Refusals(prog, pins), refusals, tag);
    assert.equal(entryRun(dir, tag, prog, pins), want, tag);
  }
  // A Str present argument at a pin Int mouth through
  // APPLY: the known incompatible candidate joins the
  // entry to Cell, the body rides the Cell helper, and
  // the answer is the survival !_ (no print), never
  // the typed payload reading of a Str cell.
  const strProg: ForthProgram = {
    defs: new Map([["g", [["PICK", 0], maybeLit(5), ["MUL"],
      ["SLIDE", 1], ["RET"]]]]),
    fns: new Map([["g",
      { arity: 1, captures: 0, kind: "plain" as const }]]),
    words: [["CLOSURE", "g:0"], ["CLIT", 97], ["STRMAKE", 1],
      ["APPLY", 0], ...maybePrint],
  };
  const strPins = new Map<string, Pin>(
    [["g", { in: ["Int"], out: ["Int"] }]]);
  const sx = emitX64(strProg, strPins);
  assert.ok(sx.open.some((o) =>
    o.includes("def g entry-inference-cell-join")),
    sx.open.join("; "));
  assert.equal(entryRun(dir, "str-apply", strProg, strPins),
    "");
});

test("direct: snir-entry-seat-inference guard-clone shapes", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-entry-guard-"));
  // Vessel mouth: f pin [Int ~Int] fed a Maybe vessel
  // row (g's pin out seat; a HEAD source is length-
  // settled present since 区切り4c). The entry widens
  // to Maybe<[Int ~Int]> and the guard clone lands:
  // the present side keeps the typed fold loop, the
  // absent clone keeps foldop_cell under
  // foldop-input-maybe, and the answer closes on both
  // sides (13 present; the absent side answers the
  // survival 10 in the oracle shapes below).
  const foldProg: ForthProgram = {
    defs: new Map([
      ["f", [["PICK", 0], ["FOLDOP", 0],
        ["SLIDE", 1], ["RET"]]],
      ["g", [maybeLit(1), maybeLit(2), ["LIST", 2],
        ["LIST", 1], ["HEAD"], ["RET"]]],
    ]),
    fns: new Map([
      ["f", { arity: 1, captures: 0, kind: "plain" as const }],
      ["g", { arity: 0, captures: 0, kind: "plain" as const }],
    ]),
    words: [["CALL", "g"], ["CALL", "f"], maybeLit(10),
      ["ADD"], ...maybePrint],
  };
  const foldPins = new Map<string, Pin>([
    ["f", { in: ["[Int ~Int]"], out: ["Int"] }],
    ["g", { in: [], out: ["Maybe<[Int ~Int]>"] }],
  ]);
  const fx = emitX64(foldProg, foldPins);
  assert.deepEqual(fx.inferredEntry, [
    "f: [Maybe<[Int ~Int]>] -> [MaybeInt] (call 1, apply 0) " +
      "pin-entry-widened pin-out-widened",
  ]);
  assert.deepEqual(fx.typedFoldop, ["f"]);
  assert.deepEqual(fx.entryGuardClone, [
    "f: guard mouth0:2/11 present typed/cell 1/0 clone 0/1",
  ]);
  assert.ok(!fx.open.some((o) =>
    o.includes("def f entry-guard-clone")), fx.open.join("; "));
  assert.equal(a64Refusals(foldProg, foldPins), 0);
  assert.ok(fx.open.some((o) =>
    o.includes("def f pin-entry-widened")), fx.open.join("; "));
  assert.ok(fx.open.some((o) =>
    o.includes("foldop-input-maybe")), fx.open.join("; "));
  assert.equal(entryRun(dir, "fold-maybe", foldProg, foldPins),
    "13\n");
  // Vessel result: [x 1] at a MaybeInt entry answers
  // the cons claim [Int ~[Int ~Int]] (cons-claim:
  // the maybe element drops to the collapsed [1] or
  // stands in the vessel), the downstream fold over
  // it is typed, and the survival answer 1 stands.
  // No typed seat drops, so no guard-clone stands.
  const vessel = entrySrc(
    "f: x? [x 1]\nmain: say ([+] (f (10 / 0)))\n",
    "f 1 == [1 1]\nf 2 == [2 1]\n");
  const vx = emitX64(vessel.prog, vessel.pins);
  assert.deepEqual(vx.inferredEntry, [
    "f: [MaybeInt] -> [[Int ~[Int ~Int]]] (call 1, apply 0) " +
      "pin-entry-widened pin-out-widened",
  ]);
  assert.ok(!vx.open.some((o) =>
    o.includes("def f entry-guard-clone")), vx.open.join("; "));
  assert.ok(vx.open.some((o) =>
    o.includes("def f pin-entry-widened")), vx.open.join("; "));
  assert.equal(entryRun(dir, "vessel", vessel.prog,
    vessel.pins), "1\n1\n");
  // Float mouth: float-seat lowers the MaybeFloat
  // widening itself (tag read inline, survival 5.0),
  // so the guard clone buys no typed seat and
  // declines by name
  // (entry-guard-clone-no-typed-gain); no AArch64
  // refusal stands.
  const float = entrySrc(
    "f: x? x * 5.0\nmain: say (f (([1.5] ' 5)))\n",
    "f 1.0 == 5.0\nf 2.0 == 10.0\n");
  const flx = emitX64(float.prog, float.pins);
  assert.deepEqual(flx.inferredEntry, [
    "f: [MaybeFloat] -> [MaybeFloat] (call 1, apply 0) " +
      "pin-entry-widened pin-out-widened",
  ]);
  assert.deepEqual(flx.entryGuardClone, []);
  assert.deepEqual(flx.floatSeat, ["f: MUL"]);
  assert.ok(flx.open.some((o) =>
    o.includes("entry-guard-clone-no-typed-gain")),
    flx.open.join("; "));
  assert.ok(flx.open.some((o) =>
    o.includes("def f pin-entry-widened")), flx.open.join("; "));
  const fla = emitAarch64(float.prog, float.pins);
  assert.deepEqual(fla.floatSeat, ["f: MUL"]);
  assert.deepEqual(
    fla.open.filter((o) => o.startsWith("aarch64:")), []);
  assert.deepEqual(emitLlvm(float.prog, float.pins).entryGuardClone,
    flx.entryGuardClone);
  assert.equal(entryRun(dir, "float", float.prog, float.pins),
    "5.000000\n5.000000\n");
});

test("direct: entry-guard-clone escape rescue and deep decline", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-guard-esc-"));
  // Escaped scalar pin: inc stored in a vessel (the
  // identity escapes, pin-entry-escape) and applied
  // directly. The guard reads the mouth tag kind:
  // Int enters the present side (42), a Str present
  // and !_ ride the Cell clone and answer the
  // survival !_ (no print), never the typed payload
  // reading of a Str cell. The clone's Cell ADD rides
  // arith_cell on AArch64, so no refusal stands.
  for (const [tag, argWords, want] of [
    ["esc-int", [maybeLit(41)], "42\n"],
    ["esc-str", [["CLIT", 97], ["STRMAKE", 1]], ""],
    ["esc-void", [["VOID"]], ""],
  ] as [string, Word[], string][]) {
    const prog: ForthProgram = {
      defs: new Map([
        ["inc", [["PICK", 0], maybeLit(1), ["ADD"],
          ["SLIDE", 1], ["RET"]]],
        ["keep", [["PICK", 0], ["LIST", 1],
          ["SLIDE", 1], ["RET"]]],
      ]),
      fns: new Map([
        ["inc", { arity: 1, captures: 0, kind: "plain" as const }],
        ["keep", { arity: 1, captures: 0, kind: "plain" as const }],
      ]),
      words: [["CLOSURE", "inc:0"], ["CALL", "keep"], ["DROP"],
        ["CLOSURE", "inc:0"], ...argWords, ["APPLY", 0],
        ...maybePrint],
    };
    const pins = new Map<string, Pin>(
      [["inc", { in: ["Int"], out: ["Int"] }]]);
    const x = emitX64(prog, pins);
    assert.deepEqual(x.entryGuardClone, [
      "inc: guard mouth0:1 present typed/cell 1/0 " +
        "clone 0/1 pin-entry-escape",
    ], tag);
    assert.ok(x.open.some((o) =>
      o.includes("def inc pin-entry-escape, mouth guard")),
      `${tag}: ${x.open.join("; ")}`);
    assert.equal(a64Refusals(prog, pins), 0, tag);
    assert.equal(entryRun(dir, tag, prog, pins), want, tag);
  }
  // Deep seat decline: a cons widening (vessel pin,
  // collapsed scalar candidate beside a vessel row)
  // states a shape the mouth tag alone cannot
  // establish, so no clone lands and the widened
  // entry stands; the answer still closes. Where a
  // typed seat drops under such a widening the
  // decline names entry-guard-clone-deep-seat.
  const deep = entrySrc(
    "f: [x ~xs]? x + 1\nmain: say ((f [40 1]) + (f 2))\n",
    "f [1 2] == 2\nf [3 4] == 4\n");
  const dx = emitX64(deep.prog, deep.pins);
  assert.deepEqual(dx.entryGuardClone, []);
  assert.equal(entryRun(dir, "deep-cons", deep.prog, deep.pins),
    "44\n44\n");
  // A vessel pin under escape is the same deep shape:
  // the mouth tag cannot state the element seats, so
  // the clone declines by name and the Cell entry
  // stands, answer closing through foldop_cell.
  const deepProg: ForthProgram = {
    defs: new Map([
      ["f", [["PICK", 0], ["FOLDOP", 0],
        ["SLIDE", 1], ["RET"]]],
      ["keep", [["PICK", 0], ["LIST", 1],
        ["SLIDE", 1], ["RET"]]],
    ]),
    fns: new Map([
      ["f", { arity: 1, captures: 0, kind: "plain" as const }],
      ["keep", { arity: 1, captures: 0, kind: "plain" as const }],
    ]),
    words: [["CLOSURE", "f:0"], ["CALL", "keep"], ["DROP"],
      ["CLOSURE", "f:0"], maybeLit(40), maybeLit(2),
      ["LIST", 2], ["APPLY", 0], ...maybePrint],
  };
  const deepPins = new Map<string, Pin>(
    [["f", { in: ["[Int ~Int]"], out: ["Int"] }]]);
  const ddx = emitX64(deepProg, deepPins);
  assert.deepEqual(ddx.entryGuardClone, []);
  assert.ok(ddx.open.some((o) =>
    o.includes("def f pin-entry-escape") &&
    o.includes("entry-guard-clone-deep-seat")),
    ddx.open.join("; "));
  assert.equal(entryRun(dir, "deep-fold", deepProg, deepPins),
    "42\n");
});

test("direct: entry-guard-clone through the --direct driver", (t) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const driver = join(root, "bin", "sign.mjs");
  const dir = mkdtempSync(join(tmpdir(), "sign-guard-driver-"));
  writeFileSync(join(dir, "main.sn"),
    "io@~\nf: x? x * 5.0\nmain: say (f (([1.5] ' 5)))\n");
  writeFileSync(join(dir, "main.st"),
    "f 1.0 == 5.0\nf 2.0 == 10.0\n");
  const progPath = join(dir, "prog");
  const built = spawnSync("node",
    [driver, "--direct", join(dir, "main.sn"), "-o", progPath],
    { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  assert.ok(built.stderr.includes("def f pin-entry-widened"),
    built.stderr);
  // float-seat lowers the widened mouth itself; the
  // guard clone declines by name, no typed gain.
  assert.ok(built.stderr.includes(
    "entry-guard-clone-no-typed-gain"), built.stderr);
  const run = spawnSync(progPath, [], { encoding: "utf8" });
  assert.equal(run.status, 0);
  assert.equal(run.stdout, "5.000000\n5.000000\n");
  const aPath = join(dir, "prog-a64");
  const builtA = spawnSync("node",
    [driver, "--direct", "--target", "aarch64",
     join(dir, "main.sn"), "-o", aPath],
    { encoding: "utf8" });
  assert.equal(builtA.status, 0, builtA.stderr);
  // float-seat lowers the MaybeFloat MUL on AArch64
  // too; no MUL refusal stands.
  assert.ok(!builtA.stderr.includes("MUL Float seat"),
    builtA.stderr);
  assert.ok(!builtA.stderr.includes("MUL Cell seat"),
    builtA.stderr);
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  const runA: { status: number | null; stdout: string } =
    spawnSync(qemu, [aPath], { encoding: "utf8" });
  // The absent side rides the clone's arith_cell and
  // answers the survival 5.0; the present side's
  // typed Float MUL refusal word is not executed on
  // this path (it stands named in the ledger above).
  assert.equal(runA.status, 0);
  assert.equal(runA.stdout, "5.000000\n5.000000\n");
});

// Driver real entrance: h pin Int fed the stdin
// length, g pin Int fed h's 10 / y -- empty input is
// the zero divisor, the MaybeInt row widens g's
// entry, and the answer is the survival 5 with the
// pin-entry-widened ledger entry standing, no
// pin-entry-maybe-call, and no AArch64 refusal in the
// ledger (the CALL h Cell seat mismatch at the io
// boundary stands named, as the walk sum mouth does).
// AArch64 execution needs qemu; assembled only
// without it, never counted as a pass.
test("direct: snir-entry-seat-inference through the --direct driver", (t) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const driver = join(root, "bin", "sign.mjs");
  const dir = mkdtempSync(join(tmpdir(), "sign-entry-driver-"));
  writeFileSync(join(dir, "main.sn"),
    "io@~\ng: x? x * 5\nh: y? g (10 / y)\n" +
    "main: h (ask 8x10000000)\n");
  writeFileSync(join(dir, "main.st"),
    "g 1 = 5\ng 0 = 0\nh 2 = 25\nh 5 = 10\n");
  const progPath = join(dir, "prog");
  const built = spawnSync("node",
    [driver, "--direct", join(dir, "main.sn"), "-o", progPath],
    { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  assert.ok(built.stderr.includes("def g pin-entry-widened"),
    built.stderr);
  assert.ok(!built.stderr.includes("pin-entry-maybe-call"),
    built.stderr);
  for (const [input, want] of [["", "5\n"], ["ab", "25\n"]]) {
    const run = spawnSync(progPath, [],
      { input, encoding: "utf8" });
    assert.equal(run.status, 0);
    assert.equal(run.stdout, want);
  }
  const aPath = join(dir, "prog-a64");
  const builtA = spawnSync("node",
    [driver, "--direct", "--target", "aarch64",
     join(dir, "main.sn"), "-o", aPath],
    { encoding: "utf8" });
  assert.equal(builtA.status, 0, builtA.stderr);
  assert.ok(builtA.stderr.includes("def g pin-entry-widened"),
    builtA.stderr);
  assert.ok(!builtA.stderr.includes("pin-entry-maybe-call"),
    builtA.stderr);
  assert.ok(!builtA.stderr.includes("aarch64:"),
    builtA.stderr);
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  for (const [input, want] of [["", "5\n"], ["ab", "25\n"]]) {
    const runA: { status: number | null; stdout: string } =
      spawnSync(qemu, [aPath], { input, encoding: "utf8" });
    assert.equal(runA.status, 0);
    assert.equal(runA.stdout, want);
  }
});

// snir-rowfinish-length-seat (区切り4c, 2026-12-27): the
// ROWSTEP chain counts its length and element seat into
// an internal length seat ([Int ~Int]@=64 exact,
// @>=2 lower bound, Maybe forms), ROWFINISH settles its
// collapse by that length (0 -> !_, 1 -> the element,
// 2+ -> the vessel; keep flag keeps the vessel at 1),
// BOUNDARY answers the surface length Int alone
// (Int/MaybeInt seat; the internal descriptor rides
// the seat annotation), and
// HEAD/PGET/TAIL/REST/FOLDOP drop the present check
// exactly where the lower bound carries it. No new
// word, no pin vocabulary: a length seat stands under
// its plain vessel seat, so big's counted result is
// covered by sum's plain pin and the CALL sum seat
// mismatch closes. Declines stay named where the
// length cannot settle the seat.
test("direct: snir-rowfinish-length-seat fires, values agree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-length-"));
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  const runBoth = (
    tag: string, prog: ForthProgram, pins: Map<string, Pin>,
    want: string,
  ): void => {
    assert.equal(entryRun(dir, tag, prog, pins), want, tag);
    assert.equal(a64Refusals(prog, pins), 0, tag);
    if (!qemu) return;
    const a = emitAarch64(prog, pins);
    const path = join(dir, `${tag}-a64`);
    writeFileSync(path, assembleElfAarch64(a.text));
    chmodSync(path, 0o755);
    const run: { status: number | null; stdout: string } =
      spawnSync(qemu as string, [path], { encoding: "utf8" });
    assert.equal(run.status, 0, `${tag} a64 exit`);
    assert.equal(run.stdout, want, `${tag} a64`);
  };
  // big at its counted length under sum's pin
  // ([Int ~Int]@>=2, 区切り4d): no CALL sum mismatch,
  // lengthSeat records big, and the recursive xs
  // candidate widens the entry past the pin's bound
  // by name (pin-entry-widened).
  const s1 = entrySrc(
    "sum: [x ~xs]?\n\txs ' 0: x + (sum xs)\n\tx\n" +
    "big: [1 2 3]\nmain: say (sum big)\n",
    "sum [1 2 3] == 6\n");
  const s1x = emitX64(s1.prog, s1.pins);
  assert.deepEqual(s1x.inferredEntry, [
    "sum: [[Int ~Int]] -> [MaybeInt] (call 2, apply 0) " +
      "pin-entry-widened pin-out-widened",
    "big: [] -> [[Int ~Int]@=3] (call 1, apply 0)",
  ]);
  assert.deepEqual(s1x.lengthSeat, ["big"]);
  assert.equal(s1x.typedWords, 8);
  assert.equal(s1x.cellWords, 11);
  assert.ok(!s1x.open.some((o) => o.includes("CALL sum")),
    s1x.open.join("; "));
  runBoth("sum-big", s1.prog, s1.pins, "6\n6\n");
  // Source shapes: [tag, source, typedFoldop, lengthSeat
  // sites, stdout]. The fold literal fires the typed
  // loop, the Maybe element drops out of the counted
  // row, the double vessel keeps its outer length, and
  // the boundary surface length reads typed.
  const shapes: [string, string, string[], string[],
    string][] = [
    ["fold-literal", "main: say ([+] [1 2 3])\n",
      ["capture$fold0"], ["main"], "6\n6\n"],
    ["fold-maybe-elem", "main: say ([+] [1 (10 / 0) 3])\n",
      ["capture$fold0"], ["main"], "4\n4\n"],
    ["double-vessel", "main: say ([+] ([[5 6]] ' 0))\n",
      ["capture$fold0"], ["main", "main"], "11\n11\n"],
    ["vessel-of-vessels",
      "main: say ([+] ([[1 2] [3 4]] ' 0))\n",
      ["capture$fold0"], ["main", "main", "main"], "3\n3\n"],
    ["boundary-length",
      "main: say (((||[1 2 3]||) ' 0) + 10)\n",
      [], ["main", "main"], "13\n13\n"],
    ["boundary-scalar", "main: say ((||42||) ' 0)\n",
      [], ["main"], "1\n1\n"],
    ["boundary-void", "main: say ((||!_||) ' 0)\n",
      [], [], ""],
    ["boundary-maybe",
      "main: say ((||([1 2] ' 5)||) ' 0)\n",
      [], ["main", "main"], ""],
    ["row-head", "main: say (([10 20] ' 0) + 1)\n",
      [], ["main"], "11\n11\n"],
  ];
  for (const [tag, sn, foldop, lengthSites, want] of shapes) {
    const { prog, pins } = entrySrc(sn);
    const x = emitX64(prog, pins);
    assert.deepEqual(x.typedFoldop, foldop, tag);
    assert.deepEqual(x.lengthSeat, lengthSites, tag);
    assert.ok(!x.open.some((o) =>
      o.includes("FOLDOP of open cell") ||
      o.includes("GET of Cell") ||
      o.includes("rowfinish-") || o.includes("rowstep-")),
      `${tag}: ${x.open.join("; ")}`);
    runBoth(tag, prog, pins, want);
  }
  // Hand shapes: HEAD/PGET present element at the lower
  // bound (no maybe site stands), TAIL length transfer,
  // BOUNDARY surface length, ROWFINISH keep/single/
  // empty collapse, FOLDOP over a counted row.
  const hand: [string, Word[], string][] = [
    ["list-head", [maybeLit(10), maybeLit(20), ["LIST", 2],
      ["HEAD"], maybeLit(1), ["ADD"], ...maybePrint], "11\n"],
    ["list-pget", [maybeLit(10), maybeLit(20), maybeLit(30),
      ["LIST", 3], ["PGET", 1 << 20], maybeLit(1), ["ADD"],
      ...maybePrint], "21\n"],
    ["list-tail-head", [maybeLit(10), maybeLit(20),
      maybeLit(30), ["LIST", 3], ["TAIL"], ["HEAD"],
      maybeLit(1), ["ADD"], ...maybePrint], "21\n"],
    ["boundary-length", [maybeLit(10), maybeLit(20),
      ["LIST", 2], ["BOUNDARY"], maybeLit(10),
      ["ADD"], ...maybePrint], "12\n"],
    ["boundary-nil", [["NIL"], ["BOUNDARY"],
      maybeLit(10), ["ADD"], ...maybePrint], "10\n"],
    ["rowfinish-keep", [["NIL"], maybeLit(42),
      ["ROWSTEP", 1], ["ROWFINISH", 2], ["HEAD"],
      maybeLit(1), ["ADD"], ...maybePrint], "43\n"],
    ["rowfinish-single", [["NIL"], maybeLit(42),
      ["ROWSTEP", 1], ["ROWFINISH", 1], maybeLit(1),
      ["ADD"], ...maybePrint], "43\n"],
    ["rowfinish-empty", [["NIL"], ["ROWFINISH", 1],
      ["PRESENT"], ...maybePrint], "0\n"],
    ["rowstep-maybe-fold", [["NIL"], maybeLit(1),
      ["ROWSTEP", 1], maybeLit(10), maybeLit(0), ["DIV"],
      ["ROWSTEP", 1], maybeLit(3), ["ROWSTEP", 1],
      ["ROWFINISH", 1], ["FOLDOP", 0], ...maybePrint],
      "4\n"],
  ];
  for (const [tag, words, want] of hand) {
    const prog: ForthProgram = { defs: new Map(), words };
    const x = emitX64(prog, new Map());
    assert.deepEqual(x.open, [], tag);
    assert.deepEqual(x.maybeIntArith, [], tag);
    runBoth(tag, prog, new Map(), want);
  }
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
  }
});

test("direct: snir-rowfinish-length-seat declines stay named", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-length-decline-"));
  // Lower bound 1 under a collapsing ROWFINISH: the
  // element/vessel union stands as the cons claim
  // [Int ~[Int ~Int]] (cons-claim), the fold over it
  // is typed, and the answer closes.
  const union = entrySrc(
    "f: x? [x 1]\nmain: say ([+] (f (10 / 0)))\n",
    "f 1 == [1 1]\nf 2 == [2 1]\n");
  const ux = emitX64(union.prog, union.pins);
  assert.ok(ux.consClaim.includes(
    "f: ROWFINISH [Int ~Int]@>=1 -> [Int ~[Int ~Int]]"),
    ux.consClaim.join("; "));
  assert.ok(!ux.open.some((o) =>
    o.includes("rowfinish-collapse-union")), ux.open.join("; "));
  assert.equal(entryRun(dir, "union", union.prog, union.pins),
    "1\n1\n");
  // Hand declines: [tag, words, named open, stdout or
  // null where the shape is emit-only]. The answer
  // agrees wherever the shape runs; only the seat
  // claim drops.
  const cases: [string, Word[], string, string | null][] = [
    // A spreading Struct item: its elements have no
    // element seat to count into the row.
    ["spread-struct",
      [["NIL"], maybeLit(1), maybeLit(41), ["STRUCT", 1],
       ["ROWSTEP", 5], ["ROWFINISH", 1],
       ["PRESENT"], ...maybePrint],
      "rowstep-element-seat", "1\n"],
    // A spreading Range item likewise: its elements
    // have no element seat counted into the row. (A
    // non-spreading Str item now stands whole as a
    // sequence-claim element, product-claim-vocab.)
    ["spread-range",
      [["NIL"], maybeLit(1), maybeLit(3), ["RANGE", 0],
       ["ROWSTEP", 5], ["ROWFINISH", 1],
       ["PRESENT"], ...maybePrint],
      "rowstep-element-seat", "1\n"],
    // A vessel slice now stands as the Maybe cons
    // claim (list-string-entry), so no slice decline
    // stands; the only open is the uncalled f.
    ["slice-vessel",
      [maybeLit(10), maybeLit(20), ["LIST", 2], maybeLit(0),
       maybeLit(0), ["SLICE"], ["PRESENT"], ...maybePrint],
      "def f entry-inference-no-site", "1\n"],
    // A lower-bound-1 rest at position 0: single
    // element or vessel stands as the cons claim
    // (cons-claim), so no rest decline stands; the
    // only open is the hand program's uncalled f.
    ["rest-union",
      [["NIL"], maybeLit(1), ["ROWSTEP", 1], maybeLit(10),
       maybeLit(0), ["DIV"], ["ROWSTEP", 1], maybeLit(2),
       ["ROWSTEP", 1], ["ROWFINISH", 1], ["TAIL"],
       ["REST", 0],
       ["PRESENT"], ...maybePrint],
      "def f entry-inference-no-site", "1\n"],
    ["boundary-fn",
      [["CLOSURE", "f:0"], ["BOUNDARY"], ["PRESENT"],
       ...maybePrint],
      "boundary-fn-addr-path-divergence", null],
    ["rowstep-acc",
      [maybeLit(42), maybeLit(1), ["ROWSTEP", 1],
       ["PRESENT"], ...maybePrint],
      "rowstep-acc-seat", null],
    ["rowfinish-acc",
      [maybeLit(42), ["ROWFINISH", 1], ["PRESENT"],
       ...maybePrint],
      "rowfinish-acc-seat", null],
  ];
  for (const [tag, words, named, want] of cases) {
    const prog: ForthProgram = {
      defs: new Map([["f", [["RET"]]]]),
      fns: new Map([["f",
        { arity: 1, captures: 0, kind: "plain" as const }]]),
      words,
    };
    const x = emitX64(prog, new Map());
    assert.ok(x.open.some((o) => o.includes(named)),
      `${tag}: ${x.open.join("; ")}`);
    if (want !== null) {
      assert.equal(entryRun(dir, tag, prog, new Map()),
        want, tag);
    }
  }
  // The Fn boundary refusal itself stands at runtime:
  // exit 99, never a length answer.
  const fnProg: ForthProgram = {
    defs: new Map([["f", [["RET"]]]]),
    fns: new Map([["f",
      { arity: 1, captures: 0, kind: "plain" as const }]]),
    words: [["CLOSURE", "f:0"], ["BOUNDARY"], ["PRESENT"],
      ...maybePrint],
  };
  const fnPath = join(dir, "boundary-fn-run");
  writeFileSync(fnPath,
    assembleElfX64(emitX64(fnProg, new Map()).text));
  chmodSync(fnPath, 0o755);
  assert.equal(spawnSync(fnPath, [], { encoding: "utf8" }).status,
    99);
});

// Driver real entrance: big's counted length under
// sum's pin plus the boundary surface length, through
// --direct on both targets; the ledger carries no CALL
// sum mismatch and no AArch64 refusal. AArch64
// execution needs qemu; assembled only without it,
// never counted as a pass.
test("direct: snir-rowfinish-length-seat through the --direct driver", (t) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const driver = join(root, "bin", "sign.mjs");
  const dir = mkdtempSync(join(tmpdir(), "sign-length-driver-"));
  writeFileSync(join(dir, "main.sn"),
    "io@~\nsum: [x ~xs]?\n\txs ' 0: x + (sum xs)\n\tx\n" +
    "big: [1 2 3]\n" +
    "main: say ((sum big) + ((||big||) ' 0))\n");
  writeFileSync(join(dir, "main.st"), "sum [1 2 3] = 6\n");
  const progPath = join(dir, "prog");
  const built = spawnSync("node",
    [driver, "--direct", join(dir, "main.sn"), "-o", progPath],
    { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  assert.ok(!built.stderr.includes("CALL sum"), built.stderr);
  assert.ok(!built.stderr.includes("rowfinish-"), built.stderr);
  const run = spawnSync(progPath, [], { encoding: "utf8" });
  assert.equal(run.status, 0);
  assert.equal(run.stdout, "9\n9\n");
  const aPath = join(dir, "prog-a64");
  const builtA = spawnSync("node",
    [driver, "--direct", "--target", "aarch64",
     join(dir, "main.sn"), "-o", aPath],
    { encoding: "utf8" });
  assert.equal(builtA.status, 0, builtA.stderr);
  assert.ok(!builtA.stderr.includes("CALL sum"), builtA.stderr);
  assert.ok(!builtA.stderr.includes("aarch64:"), builtA.stderr);
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  const runA = spawnSync(qemu, [aPath], { encoding: "utf8" });
  assert.equal(runA.status, 0);
  assert.equal(runA.stdout, "9\n9\n");
});

// snir-pin-length-seat (区切り4d, 2026-12-27): the
// observed pin carries the proposition literal's
// counted length as a lower bound in the pin seat
// (`[Int ~Int]@>=2`, joined at the smaller bound
// across propositions; the plain vessel / Str bound
// caps at 3 since the pin-length-bound-cap widening,
// a sequence claim's outer bound at 2 --
// pin-length-claim-bound-cap), so the length
// present travels with the pin assert into the
// entry/out seat: a pattern PGET inside the bound
// projects a present element and a fold over the
// mouth answers present Int, where the plain vessel
// pin kept the Maybe seat and its downstream tag
// check. Measured on the selfhost bundles before
// landing: cap 2 typed/cell 28257/199716 ->
// 28290/199683, open 98115 -> 98063, AArch64
// refusals 10659 -> 10644, answers unchanged on the
// whole stCheck stream; the MaybeInt arith sites
// rise 66 -> 69 where a Cell seat became a Maybe
// seat carrying present/absent typed -- named in
// the record, not a silent wrong answer. A candidate
// standing shorter widens the entry past the pin by
// name and the body is read at the join.
test("direct: snir-pin-length-seat fires, values agree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-pinlen-"));
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  const runBoth = (
    tag: string, prog: ForthProgram, pins: Map<string, Pin>,
    want: string,
  ): void => {
    assert.equal(entryRun(dir, tag, prog, pins), want, tag);
    assert.equal(a64Refusals(prog, pins), 0, tag);
    if (!qemu) return;
    const a = emitAarch64(prog, pins);
    const path = join(dir, `${tag}-a64`);
    writeFileSync(path, assembleElfAarch64(a.text));
    chmodSync(path, 0o755);
    const run: { status: number | null; stdout: string } =
      spawnSync(qemu as string, [path], { encoding: "utf8" });
    assert.equal(run.status, 0, `${tag} a64 exit`);
    assert.equal(run.stdout, want, `${tag} a64`);
  };
  // [tag, source, st, pinLengthSeat, stdout]: pattern
  // projection inside the bound, fold over the pin
  // mouth, fold over a counted row straight in, the
  // out bound feeding a downstream fold, and the Str
  // bound. No maybe site stands in any of them: the
  // present check the plain pin carried is gone.
  const shapes: [string, string, string, string[], string][] = [
    ["pat2", "f: [x y ~ys]? x + y\nmain: say (f [10 20 30])\n",
      "f [1 2] == 3\nf [5 6 7] == 11\n",
      ["f: [[Int ~Int]@>=2] -> [Int]"], "30\n30\n"],
    ["fold-mouth", "f: xs? [+] xs\nmain: say ((f [10 20]) + 1)\n",
      "f [1 2] == 3\n",
      ["f: [[Int ~Int]@>=2] -> [Int]"], "31\n31\n"],
    ["fold-literal", "main: say (([+] [1 2 3]) + 1)\n",
      "", [], "7\n7\n"],
    ["out-fold",
      "g: x? [x (x + 1)]\nmain: say (([+] (g 10)) + 1)\n",
      "g 1 == [1 2]\n",
      ["g: [Int] -> [[Int ~Int]@>=2]"], "22\n22\n"],
    ["str-pat", "f: [x y ~ys]? y\nmain: say (f `xy`)\n",
      "f `ab` == \\b\n",
      ["f: [Str@>=2] -> [Char]"], "y\ny\n"],
    // Pattern position 2 (pin-length-bound-cap
    // widening): the plain bound at cap 3 projects
    // the third element present, where cap 2 kept
    // its Maybe seat and downstream tag check.
    ["pat3", "f: [x y z ~ys]? x + y + z\n" +
      "main: say (f [10 20 30 40])\n",
      "f [1 2 3] == 6\nf [5 6 7 8] == 18\n",
      ["f: [[Int ~Int]@>=3] -> [Int]"], "60\n60\n"],
    ["out-pget2",
      "g: x? [x (x + 1) (x + 2)]\nmain: say ((g 10) ' 2)\n",
      "g 1 == [1 2 3]\n",
      ["g: [Int] -> [[Int ~Int]@>=3]"], "12\n12\n"],
  ];
  for (const [tag, sn, st, pinLen, want] of shapes) {
    const { prog, pins } = entrySrc(sn, st);
    const x = emitX64(prog, pins);
    assert.deepEqual(x.pinLengthSeat, pinLen, tag);
    assert.deepEqual(x.maybeIntArith, [], tag);
    assert.ok(!x.open.some((o) =>
      o.includes("pin-entry-widened") ||
      o.includes("entry-guard-clone")), `${tag}: ${x.open.join("; ")}`);
    runBoth(tag, prog, pins, want);
  }
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
  }
});

test("direct: snir-pin-length-seat declines stay named", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-pinlen-decline-"));
  // A shorter candidate than the pin bound: the entry
  // widens past the pin by name, the answer still
  // closes at the join (the singleton collapses to
  // the scalar, the survival reading stands).
  const short = entrySrc(
    "f: [x y ~ys]? x + y\nmain: say (f [10])\n",
    "f [1 2] == 3\n");
  const sx = emitX64(short.prog, short.pins);
  assert.ok(sx.open.some((o) =>
    o.includes("def f pin-entry-widened") &&
    o.includes("widen past pin [[Int ~Int]@>=2]")),
    sx.open.join("; "));
  assert.equal(entryRun(dir, "short", short.prog, short.pins),
    "10\n10\n");
  // A definition entry inference does not cover
  // (captures): the CALL check reads the widen form --
  // a counted row at the bound stands covered with no
  // open, a shorter row is named at the site.
  const capProg = (n: number): ForthProgram => ({
    defs: new Map([["f", [["PICK", 0], ["SLIDE", 1], ["RET"]]]]),
    fns: new Map([["f",
      { arity: 1, captures: 1, kind: "plain" as const }]]),
    words: [
      ...Array.from({ length: n }, (_, i) => maybeLit(i + 10)),
      ["LIST", n], ["CALL", "f"], ["HEAD"], ...maybePrint,
    ] as Word[],
  });
  const capPins = new Map<string, Pin>(
    [["f", { in: ["[Int ~Int]@>=2"], out: ["[Int ~Int]@>=2"] }]]);
  const covered = emitX64(capProg(3), capPins);
  assert.ok(!covered.open.some((o) => o.includes("CALL f")),
    covered.open.join("; "));
  assert.deepEqual(covered.pinLengthSeat,
    ["f: [[Int ~Int]@>=2] -> [[Int ~Int]@>=2]"]);
  const uncovered = emitX64(capProg(1), capPins);
  assert.ok(uncovered.open.some((o) =>
    o.includes("CALL f seat 0 want [Int ~Int]@>=2 got [Int ~Int]@=1")),
    uncovered.open.join("; "));
});

// Driver real entrance: the pattern projection and
// the fold mouth under the length pin, through
// --direct on both targets; the ledger carries no
// pin widening and no AArch64 refusal.
test("direct: snir-pin-length-seat through the --direct driver", (t) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const driver = join(root, "bin", "sign.mjs");
  const dir = mkdtempSync(join(tmpdir(), "sign-pinlen-driver-"));
  writeFileSync(join(dir, "main.sn"),
    "io@~\nf: [x y ~ys]? x + y\ng: xs? [+] xs\n" +
    "main: say ((f [10 20 30]) + (g [1 2]))\n");
  writeFileSync(join(dir, "main.st"),
    "f [1 2] == 3\ng [1 2] == 3\n");
  const progPath = join(dir, "prog");
  const built = spawnSync("node",
    [driver, "--direct", join(dir, "main.sn"), "-o", progPath],
    { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  assert.ok(!built.stderr.includes("pin-entry-widened"),
    built.stderr);
  const run = spawnSync(progPath, [], { encoding: "utf8" });
  assert.equal(run.status, 0);
  assert.equal(run.stdout, "33\n33\n");
  const aPath = join(dir, "prog-a64");
  const builtA = spawnSync("node",
    [driver, "--direct", "--target", "aarch64",
     join(dir, "main.sn"), "-o", aPath],
    { encoding: "utf8" });
  assert.equal(builtA.status, 0, builtA.stderr);
  assert.ok(!builtA.stderr.includes("aarch64:"), builtA.stderr);
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  const runA = spawnSync(qemu, [aPath], { encoding: "utf8" });
  assert.equal(runA.status, 0);
  assert.equal(runA.stdout, "33\n33\n");
});

// name-as-seat-claim: the function name stands as the
// structure tag key, and destructuring by that name
// spends the claim -- no tag cell is carried. A claimed
// present field drops the Cell seat and its downstream
// tag/present check; joining two tags widens the field
// to Maybe (name-tag-exhaustiveness); projecting a tag
// proven absent answers !_ under function-selection-
// bias. Selection executes at fulfill: the APPLY site
// that fulfills the mouth records the selection, a !_
// argument records none.
test("direct: name-as-seat-claim fires, values agree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-nameseat-"));
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  const cases: [string, string, string[], string][] = [
    ["tag-ok",
      "ok: v? [\n\tok: v\n]\nhandle: [ok]? ok + 1\n" +
      "main: handle (ok 41)\n",
      ["ok: STRUCT ok:Int", "handle: PGET ok:Int slot 0",
       "main: APPLY handle selection ok:Int fulfill"],
      "42\n"],
    ["tag-getfield",
      "ok: v? [\n\tok: v\n]\nmain: ((ok 41) ' ok) + 1\n",
      ["ok: STRUCT ok:Int", "main: GETFIELD ok:Int slot 0"],
      "42\n"],
    // The guard condition reads a MaybeInt get: a
    // present-certain condition would close the union
    // by the seat-determined witness (区切り4f) and
    // the join would not stand to be measured.
    ["tag-join",
      "ok: v? [\n\tok: v\n]\nerr: v? [\n\terr: v\n]\n" +
      "handle: [ok]? ok + 1\npick: xs?\n\txs ' 1 : ok 41\n" +
      "\terr 41\nmain: handle (pick [0 1])\n",
      ["ok: STRUCT ok:Int", "err: STRUCT err:Int",
       "handle: PGET ok:MaybeInt"],
      "42\n"],
    ["tag-absent-bias",
      "err: v? [\n\terr: v\n]\nhandle: [ok]? ok + 1\n" +
      "main: handle (err 41)\n",
      ["err: STRUCT err:Int"],
      "1\n"],
    ["fulfill-void",
      "handle: [ok]? ok + 1\nmain: handle !_\n",
      [],
      ""],
  ];
  for (const [tag, src, claim, want] of cases) {
    const { prog, open: emitOpen } = emitSnir(
      src, new Set(), { preevaluate: false });
    assert.deepEqual(emitOpen, [], tag);
    const x = emitX64(prog, new Map());
    const a = emitAarch64(prog, new Map());
    assert.deepEqual(x.nameSeatClaim, claim, tag);
    assert.deepEqual(a.nameSeatClaim, claim, tag);
    if (tag === "tag-join") {
      assert.ok(x.open.some((o) =>
        o.includes("name-tag-exhaustiveness")), tag);
      assert.ok(!a.open.some((o) => o.startsWith("aarch64:")),
        a.open.join("; "));
    }
    if (tag === "tag-absent-bias") {
      // ok names no definition here, so the absent
      // seat is the ordinary key claim's
      // (struct-key-param-absent-key), recorded there.
      assert.ok(x.open.some((o) =>
        o.includes("struct-key-param-absent-key")), tag);
      assert.deepEqual(x.structKeyParam,
        ["handle: PGET ok:Void absent"], tag);
    }
    if (tag === "tag-ok") {
      assert.ok(!a.open.some((o) => o.startsWith("aarch64:")),
        a.open.join("; "));
      assert.ok(x.inferredEntry.some((o) =>
        o.includes("handle: [Struct{ok:Int;}] -> [Int]")),
        x.inferredEntry.join("; "));
    }
    const xPath = join(dir, tag);
    writeFileSync(xPath, assembleElfX64(x.text));
    chmodSync(xPath, 0o755);
    const runX = spawnSync(xPath, [], { encoding: "utf8" });
    assert.equal(runX.status, 0, `${tag} x64 exit`);
    assert.equal(runX.stdout, want, `${tag} x64`);
    if (!qemu) continue;
    const aPath = join(dir, tag + "-a64");
    writeFileSync(aPath, assembleElfAarch64(a.text));
    chmodSync(aPath, 0o755);
    const runA = spawnSync(qemu, [aPath], { encoding: "utf8" });
    if (tag === "fulfill-void") {
      // The partial application still rides a Cell
      // seat on AArch64: refused by name there,
      // answered on x64. (tag-absent-bias's survival
      // ADD types by the absent seat since 区切り4f
      // and runs on both.)
      assert.ok(a.open.some((o) => o.startsWith("aarch64:")),
        tag);
      continue;
    }
    assert.equal(runA.status, 0, `${tag} a64 exit`);
    assert.equal(runA.stdout, want, `${tag} a64`);
  }
  if (!qemu) t.skip("qemu-aarch64 not available; assembled only");
});

test("direct: name-as-seat-claim declines stay named", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-nameseat-dec-"));
  const srcCases: [string, string, string, string][] = [
    ["maybe-field",
      "ok: v? [\n\tok: v / 0\n]\nhandle: [ok]? ok + 1\n" +
      "main: handle (ok 41)\n",
      "name-seat-claim-open-field", "1\n"], // absent seat stands: ok binds !_ and +1 survives
    ["fn-field",
      "inc: x? x + 1\nok: v? [\n\tok: inc\n]\n" +
      "main: ((ok 41) ' ok) 41\n",
      "name-seat-claim-fn-field", "42\n"],
    ["duplicate-tag",
      "ok: v? [\n\tok: v\n\tok: v + 1\n]\n" +
      "main: ((ok 41) ' ok) + 1\n",
      "name-tag-namespace-collision", "42\n"],
  ];
  for (const [tag, src, named, want] of srcCases) {
    const { prog } = emitSnir(src, new Set(),
      { preevaluate: false });
    const x = emitX64(prog, new Map());
    assert.deepEqual(x.nameSeatClaim, [], tag);
    assert.ok(x.open.some((o) => o.includes(named)),
      `${tag}: ${x.open.join("; ")}`);
    const path = join(dir, tag);
    writeFileSync(path, assembleElfX64(x.text));
    chmodSync(path, 0o755);
    const run = spawnSync(path, [], { encoding: "utf8" });
    assert.equal(run.status, 0, `${tag} exit`);
    assert.equal(run.stdout, want, tag);
  }
  // Two field ids for one name (import-shaped
  // collision) and no fieldNames at all (selfhost
  // parity shape) both decline by name / field seat.
  const hand = (fieldNames?: Map<number, string>): ForthProgram => ({
    defs: new Map([["ok", [["PICK", 0], ["SLIDE", 1], ["RET"]]]]),
    fns: new Map([["ok",
      { arity: 1, captures: 0, kind: "plain" as const }]]),
    ...(fieldNames ? { fieldNames } : {}),
    words: [["LIT", 0], ["LIT", 41], ["STRUCT", 1],
      ["GETFIELD", 0], ["LIT", 1], ["ADD"], ["EMIT"],
      ["DROP"], ["LIT", 0], ["HALT"]] as Word[],
  });
  const collided = emitX64(
    hand(new Map([[0, "ok"], [1, "ok"]])), new Map());
  assert.deepEqual(collided.nameSeatClaim, []);
  assert.ok(collided.open.some((o) =>
    o.includes("name-tag-namespace-collision")),
    collided.open.join("; "));
  const unnamed = emitX64(hand(), new Map());
  assert.deepEqual(unnamed.nameSeatClaim, []);
  assert.ok(unnamed.open.some((o) =>
    o.includes("getfield-field-seat")),
    unnamed.open.join("; "));
  // A plain Struct pin drops the claim at the join,
  // named name-seat-claim-pin; a pin stating the claim
  // seat keeps it.
  const src = "ok: v? [\n\tok: v\n]\nhandle: [ok]? ok + 1\n" +
    "main: handle (ok 41)\n";
  const { prog } = emitSnir(src, new Set(),
    { preevaluate: false });
  const plainPin = emitX64(prog, new Map<string, Pin>(
    [["handle", { in: ["Struct"], out: ["Int"] }]]));
  assert.ok(plainPin.open.some((o) =>
    o.includes("name-seat-claim-pin")),
    plainPin.open.join("; "));
  assert.ok(!plainPin.nameSeatClaim.some((o) =>
    o.includes("PGET")), plainPin.nameSeatClaim.join("; "));
  const claimPin = emitX64(prog, new Map<string, Pin>(
    [["handle", { in: ["Struct{ok:Int}"], out: ["Int"] }]]));
  assert.ok(claimPin.nameSeatClaim.some((o) =>
    o.includes("handle: PGET ok:Int")),
    claimPin.nameSeatClaim.join("; "));
  assert.ok(!claimPin.open.some((o) =>
    o.includes("name-seat-claim-pin")),
    claimPin.open.join("; "));
});


// struct-key-param: ordinary keys ride the seat claim
// through a parameter mouth -- key name, pair order
// and absent seat in the claim itself -- so the
// pattern projection reads its pair slot directly
// instead of re-searching by field id into a Cell
// seat. A shape join stands unordered (search
// stands, Maybe field), a written !_ field stands as
// the absent seat, and the struct-join spread form
// claims its written-then-filled order.
test("direct: struct-key-param fires, values agree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-structkey-"));
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  const cases: [string, string, string[], string][] = [
    ["plain-param",
      "pt:\n\tx: 3\n\ty: 4\nf: [x y]? x + y\nmain: f pt\n",
      ["pt: STRUCT x:Int", "pt: STRUCT y:Int",
       "f: PGET x:Int slot 0", "f: PGET y:Int slot 1",
       "main: APPLY f selection x:Int fulfill",
       "main: APPLY f selection y:Int fulfill"],
      "7\n"],
    ["plain-getfield",
      "pt:\n\tx: 3\n\ty: 4\nmain: (pt ' x) + (pt ' y)\n",
      ["pt: STRUCT x:Int", "pt: STRUCT y:Int",
       "main: GETFIELD x:Int slot 0",
       "main: GETFIELD y:Int slot 1"],
      "7\n"],
    ["absent-key",
      "pt:\n\tx: 3\nf: [x z]? x + z\nmain: f pt\n",
      ["pt: STRUCT x:Int", "f: PGET x:Int slot 0",
       "f: PGET z:Void absent",
       "main: APPLY f selection x:Int fulfill"],
      "3\n"],
    ["void-field",
      "pt:\n\tx: 3\n\ty: !_\nf: [x y]? x + y\nmain: f pt\n",
      ["pt: STRUCT x:Int", "pt: STRUCT y:Void absent",
       "f: PGET x:Int slot 0", "f: PGET y:Void absent",
       "main: APPLY f selection x:Int fulfill"],
      "3\n"],
    ["rest-keys",
      "pt:\n\tx: 3\n\ty: 4\n\tz: 5\n" +
      "f: [x ~r]? x + (r ' z)\nmain: f pt\n",
      ["pt: STRUCT x:Int", "pt: STRUCT y:Int",
       "pt: STRUCT z:Int", "f: PGET x:Int slot 0",
       "f: REST Struct{x:Int;y:Int;z:Int} -> " +
         "Struct{y:Int;z:Int}",
       "f: GETFIELD z:Int slot 1",
       "main: APPLY f selection x:Int fulfill",
       "main: APPLY f selection z:Int fulfill"],
      "8\n"],
    ["nested-key",
      "pt:\n\tp: [x: 3]\n\tq: 4\n" +
      "f: [p q]? (p ' x) + q\nmain: f pt\n",
      ["pt: STRUCT x:Int", "pt: STRUCT p:Struct{x:Int;}",
       "pt: STRUCT q:Int",
       "f: PGET p:Struct{x:Int;} slot 0",
       "f: PGET q:Int slot 1",
       "f: GETFIELD x:Int slot 0",
       "main: APPLY f selection p:Struct{x:Int;} fulfill",
       "main: APPLY f selection q:Int fulfill"],
      "7\n"],
    ["join-spread",
      "pt:\n\tx: 3\n\ty: 4\nf: [x y]? x + y\n" +
      "main: f [y: 40 pt~]\n",
      ["pt: STRUCT x:Int", "pt: STRUCT y:Int",
       "f: PGET x:Int slot 1", "f: PGET y:Int slot 0",
       "main: GETFIELD x:Int slot 0",
       "main: STRUCT y:Int", "main: STRUCT x:Int",
       "main: CALL f selection y:Int fulfill",
       "main: CALL f selection x:Int fulfill"],
      "43\n"],
    ["shape-join",
      "a:\n\tx: 3\n\tz: 9\nb:\n\tx: 4\nf: [x]? x + 1\n" +
      "g: c?\n\tc : f a\n\tf b\nmain: g 1\n",
      ["a: STRUCT x:Int", "a: STRUCT z:Int",
       "b: STRUCT x:Int", "f: PGET x:Int",
       "g: APPLY f selection x:Int fulfill",
       "g: APPLY f selection x:Int fulfill"],
      "4\n"],
    ["order-join",
      "a:\n\tx: 3\n\ty: 4\nb:\n\ty: 5\n\tx: 6\n" +
      "f: [x y]? x + y\ng: c?\n\tc : f a\n\tf b\nmain: g 1\n",
      ["a: STRUCT x:Int", "a: STRUCT y:Int",
       "b: STRUCT y:Int", "b: STRUCT x:Int",
       "f: PGET x:Int", "f: PGET y:Int",
       "g: APPLY f selection x:Int fulfill",
       "g: APPLY f selection y:Int fulfill",
       "g: APPLY f selection y:Int fulfill",
       "g: APPLY f selection x:Int fulfill"],
      "7\n"],
  ];
  for (const [tag, src, claim, want] of cases) {
    const { prog, open: emitOpen } = emitSnir(
      src, new Set(), { preevaluate: false });
    assert.deepEqual(emitOpen, [], tag);
    const x = emitX64(prog, new Map());
    const a = emitAarch64(prog, new Map());
    const rv = emitRiscv64(prog, new Map());
    const ll = emitLlvm(prog, new Map());
    assert.deepEqual(x.structKeyParam, claim, tag);
    assert.deepEqual(a.structKeyParam, claim, tag);
    assert.deepEqual(rv.structKeyParam, claim, tag);
    assert.deepEqual(ll.structKeyParam, claim, tag);
    assert.ok(!a.open.some((o) => o.startsWith("aarch64:")),
      `${tag}: ${a.open.join("; ")}`);
    if (tag === "shape-join" || tag === "order-join") {
      assert.ok(x.open.some((o) =>
        o.includes("struct-key-param-shape-join")), tag);
      // The unordered projection still searches, so
      // RISC-V refuses it in the seq bundle by name.
      assert.ok(rv.open.some((o) =>
        o.startsWith("riscv64: PGET")), tag);
    } else {
      // A slot projection lowers inline on RISC-V:
      // no GETFIELD/PGET refusal stands for it.
      assert.ok(!rv.open.some((o) =>
        o.startsWith("riscv64: PGET") ||
        o.startsWith("riscv64: GETFIELD")),
        `${tag}: ${rv.open.join("; ")}`);
    }
    if (tag === "plain-param") {
      assert.ok(x.inferredEntry.some((o) =>
        o.includes(
          "f: [Struct{x:Int;y:Int}] -> [Int]")),
        x.inferredEntry.join("; "));
    }
    if (tag === "absent-key") {
      assert.ok(x.open.some((o) =>
        o.includes("struct-key-param-absent-key")), tag);
    }
    const xPath = join(dir, tag);
    writeFileSync(xPath, assembleElfX64(x.text));
    chmodSync(xPath, 0o755);
    const runX = spawnSync(xPath, [], { encoding: "utf8" });
    assert.equal(runX.status, 0, `${tag} x64 exit`);
    assert.equal(runX.stdout, want, `${tag} x64`);
    const aPath = join(dir, tag + "-a64");
    writeFileSync(aPath, assembleElfAarch64(a.text));
    chmodSync(aPath, 0o755);
    assembleElfRiscv64(rv.text);
    if (qemu) {
      const runA = spawnSync(qemu, [aPath],
        { encoding: "utf8" });
      assert.equal(runA.status, 0, `${tag} a64 exit`);
      assert.equal(runA.stdout, want, `${tag} a64`);
    }
    if (have("clang")) {
      const llPath = join(dir, tag + ".ll");
      const lPath = join(dir, tag + "-llvm");
      writeFileSync(llPath, ll.text);
      const cc = spawnSync("clang",
        ["-O2", llPath, "-o", lPath, "-lm"],
        { encoding: "utf8" });
      assert.equal(cc.status, 0, `${tag} clang: ${cc.stderr}`);
      const runL = spawnSync(lPath, [], { encoding: "utf8" });
      assert.equal(runL.stdout, want, `${tag} llvm`);
    }
  }
  if (!qemu) t.skip("qemu-aarch64 not available; assembled only");
});

test("direct: struct-key-param declines stay named", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-structkey-dec-"));
  const cases: [string, string, string, string][] = [
    // A Maybe field stands at a Cell placeholder: the
    // other key still slots, this projection declines
    // by the field-seat name with the same value.
    ["maybe-field",
      "pt:\n\tx: 3\n\ty: 4 / 0\nf: [x y]? x + y\nmain: f pt\n",
      "struct-key-param-open-field", "3\n"],
    // A duplicate ordinary key: the first pair wins
    // the search, the claim stands unordered and open.
    ["duplicate-key",
      "pt:\n\tx: 3\n\tx: 4\nf: [x]? x + 1\nmain: f pt\n",
      "struct-key-param-duplicate-key", "4\n"],
    // A shape join's Maybe key: present check stands.
    ["maybe-key",
      "a:\n\tx: 3\nb:\n\ty: 4\nf: [x]? x + 1\n" +
      "g: c?\n\tc : f a\n\tf b\nmain: g 1\n",
      "struct-key-param-maybe-field", "4\n"],
  ];
  for (const [tag, src, named, want] of cases) {
    const { prog } = emitSnir(src, new Set(),
      { preevaluate: false });
    const x = emitX64(prog, new Map());
    assert.ok(x.open.some((o) => o.includes(named)),
      `${tag}: ${x.open.join("; ")}`);
    const path = join(dir, tag);
    writeFileSync(path, assembleElfX64(x.text));
    chmodSync(path, 0o755);
    const run = spawnSync(path, [], { encoding: "utf8" });
    assert.equal(run.status, 0, `${tag} exit`);
    assert.equal(run.stdout, want, tag);
  }
  // A plain Struct pin drops the key claim at the
  // entry join, named; a pin stating the ordered key
  // claim keeps the slot projection.
  const src = "pt:\n\tx: 3\n\ty: 4\nf: [x y]? x + y\n" +
    "main: f pt\n";
  const { prog } = emitSnir(src, new Set(),
    { preevaluate: false });
  const plainPin = emitX64(prog, new Map<string, Pin>(
    [["f", { in: ["Struct"], out: ["Int"] }]]));
  assert.ok(plainPin.open.some((o) =>
    o.includes("name-seat-claim-pin")),
    plainPin.open.join("; "));
  assert.ok(!plainPin.structKeyParam.some((o) =>
    o.includes("PGET")), plainPin.structKeyParam.join("; "));
  const claimPin = emitX64(prog, new Map<string, Pin>(
    [["f", { in: ["Struct{x:Int;y:Int}"], out: ["Int"] }]]));
  assert.ok(claimPin.structKeyParam.some((o) =>
    o.includes("f: PGET x:Int slot 0")),
    claimPin.structKeyParam.join("; "));
  assert.ok(!claimPin.open.some((o) =>
    o.includes("name-seat-claim-pin")),
    claimPin.open.join("; "));
});

// list-string-entry: a string and a written-out char
// sequence are one char sequence at the words that
// walk it, so their entry join stands as the CharSeq
// seat with its length bound, and slice / rest / head
// state the element and length seats at the entrance
// instead of opening to Cell. Kind-deciding words
// (EMIT, order, whole-receive rest collapse, MAT of a
// plain CharSeq) decline by name; a heterogeneous
// product's GETONE states no first-factor seat (the
// position is runtime), and a Char fold's result seat
// is Cell, since the fold kind alternates by length.
test("direct: list-string-entry fires, values agree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-liststr-"));
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  const cases: [string, string, string[], string][] = [
    ["charseq-entry",
      "hd: s? s ' 0\n" +
      "main: (hd `abc`) + (hd [0u61 0u62])\n",
      ["hd: GET CharSeq@>=2 -> MaybeChar",
       "hd: JOIN mouth0 [str beside vessel] -> CharSeq@>=2"],
      "194\n"],
    ["charseq-pattern",
      "f: [a b ~cs]? a + b + (cs ' 0)\n" +
      "main: (f `abcd`) + (f [0u61 0u62 0u63])\n",
      ["f: PGET CharSeq@>=3 ' 0 -> Char",
       "f: PGET CharSeq@>=3 ' 1 -> Char",
       "f: REST CharSeq@>=3 -> CharSeq@>=1",
       "f: GET CharSeq@>=1 -> MaybeChar",
       "f: JOIN mouth0 [str beside vessel] -> CharSeq@>=3"],
      "588\n"],
    ["charseq-tail",
      "f: s? (s ' 1~) ' 0\n" +
      "main: (f `abc`) + (f [0u61 0u62 0u63])\n",
      ["f: SLICE CharSeq@=3 -> Maybe<[Char ~CharSeq@>=1]>",
       "f: JOIN mouth0 [str beside vessel] -> CharSeq@=3"],
      "196\n"],
    ["charseq-boundary",
      "f: s? ||s||\nmain: (f `abc`) + (f [0u61 0u62])\n",
      ["f: JOIN mouth0 [str beside vessel] -> CharSeq@>=2"],
      "5\n"],
    ["slice-entry",
      "sum: xs? [+] xs\n" +
      "main: sum ([10 20 30 40] ' [1 ~ 3])\n",
      ["main: SLICE [Int ~Int]@=4 -> " +
       "Maybe<[Int ~[Int ~Int]@>=1]>"],
      "90\n"],
    ["slice-head",
      "main: ([10 20 30] ' [1 ~ 2]) ' 0\n",
      ["main: SLICE [Int ~Int]@=3 -> " +
       "Maybe<[Int ~[Int ~Int]@>=1]>"],
      "20\n"],
    ["mat-str",
      "main: ((`abc`)~) ' 0\n",
      ["main: MAT Str@=3 -> Maybe<[Char ~[Char ~Char]@>=1]>"],
      "a\n"],
    ["str-walk",
      "len: s?\n\t(s ' 0): 1 + (len (s ' 1~))\n\t0\n" +
      "main: len `abc`\n",
      ["len: SLICE [Char ~CharSeq@>=1] -> " +
       "Maybe<[Char ~[Char ~Char]@>=1]>"],
      "3\n"],
    // A Maybe cons slice result bound before the
    // last mouth states its Maybe seat in the bound
    // row instead of declining the entry to Cell.
    ["maybe-bind",
      "lenGo: [~s] i?\n" +
      "\t(s ' 2): lenGo (s ' 2~) (i + 2)\n\ti\n" +
      "len: s? lenGo s 0\nmain: len `abcde`\n",
      ["lenGo: SLICE Maybe<[Char ~CharSeq@>=1]> -> " +
       "Maybe<[Char ~[Char ~Char]@>=1]>",
       "lenGo: APPLY lenGo maybe-bind " +
       "[Maybe<[Char ~[Char ~Char]@>=1]>] (1/2)"],
      "4\n"],
    ["walk-plain",
      "sum: xs?\n" +
      "\t(xs ' 0): (xs ' 0) + (sum (xs ' 1~))\n\t0\n" +
      "main: sum [1 2 3]\n",
      ["sum: SLICE [Int ~[Int ~Int]@>=1] -> " +
       "Maybe<[Int ~[Int ~Int]@>=1]>"],
      "6\n"],
  ];
  for (const [tag, src, claim, want] of cases) {
    const { prog, open: emitOpen } = emitSnir(
      src, new Set(), { preevaluate: false });
    assert.deepEqual(emitOpen, [], tag);
    const x = emitX64(prog, new Map());
    const a = emitAarch64(prog, new Map());
    const rv = emitRiscv64(prog, new Map());
    const ll = emitLlvm(prog, new Map());
    assert.deepEqual(x.listStringEntry, claim, tag);
    assert.deepEqual(a.listStringEntry, claim, tag);
    assert.deepEqual(rv.listStringEntry, claim, tag);
    assert.deepEqual(ll.listStringEntry, claim, tag);
    assert.ok(!x.open.some((o) =>
      o.includes("entry-inference-cell-join")), tag);
    if (tag === "charseq-entry") {
      assert.ok(x.inferredEntry.some((o) =>
        o.includes("hd: [CharSeq@>=2] -> [MaybeChar]")),
        x.inferredEntry.join("; "));
    }
    if (tag === "str-walk") {
      assert.ok(x.inferredEntry.some((o) =>
        o.includes("len: [[Char ~CharSeq@>=1]]")),
        x.inferredEntry.join("; "));
    }
    if (tag === "slice-entry") {
      assert.ok(x.inferredEntry.some((o) =>
        o.includes("sum: [[Int ~[Int ~Int]@>=1]] -> [Int]")),
        x.inferredEntry.join("; "));
    }
    const xPath = join(dir, tag);
    writeFileSync(xPath, assembleElfX64(x.text));
    chmodSync(xPath, 0o755);
    const runX = spawnSync(xPath, [], { encoding: "utf8" });
    assert.equal(runX.status, 0, `${tag} x64 exit`);
    assert.equal(runX.stdout, want, `${tag} x64`);
    const aPath = join(dir, tag + "-a64");
    writeFileSync(aPath, assembleElfAarch64(a.text));
    chmodSync(aPath, 0o755);
    assembleElfRiscv64(rv.text);
    if (qemu) {
      const runA = spawnSync(qemu, [aPath],
        { encoding: "utf8" });
      assert.equal(runA.status, 0, `${tag} a64 exit`);
      assert.equal(runA.stdout, want, `${tag} a64`);
    }
    if (have("clang")) {
      const llPath = join(dir, tag + ".ll");
      const lPath = join(dir, tag + "-llvm");
      writeFileSync(llPath, ll.text);
      const cc = spawnSync("clang",
        ["-O2", llPath, "-o", lPath, "-lm"],
        { encoding: "utf8" });
      assert.equal(cc.status, 0, `${tag} clang: ${cc.stderr}`);
      const runL = spawnSync(lPath, [], { encoding: "utf8" });
      assert.equal(runL.stdout, want, `${tag} llvm`);
    }
  }
  if (!qemu) t.skip("qemu-aarch64 not available; assembled only");
});

test("direct: list-string-entry declines stay named", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-liststr-dec-"));
  const runMain = (tag: string, prog: ForthProgram,
      pins: Map<string, Pin>, named: string,
      want: string): void => {
    const x = emitX64(prog, pins);
    assert.ok(x.open.some((o) => o.includes(named)),
      `${tag}: ${x.open.join("; ")}`);
    const path = join(dir, tag);
    writeFileSync(path, assembleElfX64(x.text));
    chmodSync(path, 0o755);
    const run = spawnSync(path, [], { encoding: "utf8" });
    assert.equal(run.status, 0, `${tag} exit`);
    assert.equal(run.stdout, want, tag);
  };
  const srcCases: [string, string, string, string][] = [
    ["slice-range",
      "main: ((1 ~ 5) ' [1 ~ 2]) ' 0\n",
      "list-string-entry-slice-range", "2\n"],
    ["mat-range",
      "main: ((1 ~ 5)~) ' 0\n",
      "list-string-entry-mat-range", "1\n"],
    // A Char fold's kind alternates by length (Char,
    // Int sum, shifted Char or !_), so no MaybeChar
    // result seat stands; the helper answers.
    ["char-fold",
      "main: ([+] `ab`) + 1\n",
      "typed-foldop-char-str", "196\n"],
  ];
  for (const [tag, src, named, want] of srcCases) {
    const { prog } = emitSnir(src, new Set(),
      { preevaluate: false });
    runMain(tag, prog, new Map(), named, want);
  }
  const print: [string, ...unknown[]][] = [
    ["EMIT"], ["DROP"], ["LIT", 0], ["HALT"]];
  const str2: [string, ...unknown[]][] = [
    ["CLIT", 97], ["CLIT", 98], ["STRMAKE", 2]];
  const handDef = (tag: string,
      fwords: [string, ...unknown[]][], out: Pin["out"][number],
      named: string, want: string): void => {
    runMain(tag, {
      defs: new Map([["f", fwords as ForthProgram["words"]]]),
      words: [...str2, ["CALL", "f"], ...print] as
        ForthProgram["words"],
    }, new Map<string, Pin>(
      [["f", { in: ["CharSeq"], out: [out] }]]), named, want);
  };
  // Whole-receive rest of a plain CharSeq collapses
  // by kind (Str stands, a one-char vessel answers
  // the Char), so no one seat stands.
  handDef("rest-collapse",
    [["REST", 0], ["HEAD"], ["RET"]], "Cell",
    "list-string-entry-rest-collapse", "a\n");
  handDef("order",
    [...str2, ["LT"], ["RET"]], "MaybeInt",
    "list-string-entry-order", "0\n");
  handDef("emit",
    [["EMIT"], ["LIT", 0], ["RET"]], "Int",
    "list-string-entry-emit", "ab\n0\n");
  handDef("mat-charseq",
    [["MAT"], ["HEAD"], ["RET"]], "Cell",
    "list-string-entry-mat-charseq", "a\n");
  // A heterogeneous product's GETONE: the position is
  // runtime, so the first factor's seat does not
  // stand for the wrapped element; the decline keeps
  // the value (the Str element) on the Cell path.
  runMain("getone-hetero", {
    defs: new Map(),
    words: [
      ["LIT", 10], ...str2, ["LIST", 2], ["LIT", 1],
      ["GETONE"], ["HEAD"], ...print,
    ] as ForthProgram["words"],
  }, new Map(), "list-string-entry-getone-seat", "ab\n");
  // == over a CharSeq beside a Str is deepEqual's one
  // kind exception: the result seat closes Int.
  const deq = emitX64({
    defs: new Map([["f",
      [...str2, ["DEQ"], ["RET"]] as ForthProgram["words"]]]),
    words: [...str2, ["CALL", "f"], ...print] as
      ForthProgram["words"],
  }, new Map<string, Pin>(
    [["f", { in: ["CharSeq"], out: ["Int"] }]]));
  assert.deepEqual(deq.listStringEntry,
    ["f: DEQ CharSeq == Str@=2"]);
});

// Driver real entrance: constructor name as tag key
// through --direct on both targets; the ledger carries
// no selection bias and no AArch64 refusal.
test("direct: name-as-seat-claim through the --direct driver", (t) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const driver = join(root, "bin", "sign.mjs");
  const dir = mkdtempSync(join(tmpdir(), "sign-nameseat-driver-"));
  writeFileSync(join(dir, "main.sn"),
    "io@~\nok: v? [\n\tok: v\n]\nhandle: [ok]? ok + 1\n" +
    "main: say (handle (ok 41))\n");
  const progPath = join(dir, "prog");
  const built = spawnSync("node",
    [driver, "--direct", join(dir, "main.sn"), "-o", progPath],
    { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  assert.ok(!built.stderr.includes("function-selection-bias"),
    built.stderr);
  assert.ok(!built.stderr.includes("pget-struct-field-seat"),
    built.stderr);
  const run = spawnSync(progPath, [], { encoding: "utf8" });
  assert.equal(run.status, 0);
  assert.equal(run.stdout, "42\n42\n");
  const aPath = join(dir, "prog-a64");
  const builtA = spawnSync("node",
    [driver, "--direct", "--target", "aarch64",
     join(dir, "main.sn"), "-o", aPath],
    { encoding: "utf8" });
  assert.equal(builtA.status, 0, builtA.stderr);
  assert.ok(!builtA.stderr.includes("aarch64:"), builtA.stderr);
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  const runA = spawnSync(qemu, [aPath], { encoding: "utf8" });
  assert.equal(runA.status, 0);
  assert.equal(runA.stdout, "42\n42\n");
});

// seat-claim-transport: a partial application's bound
// seats travel in the identity seat (`Fn:add2<Int>`)
// until the fulfill APPLY, where the whole row joins
// the entry seat in that step. The general form: name,
// pin, length bound and present seat are all seat
// claims; the bound row is the claim a function value
// carries. Declines stay named where no one row is
// determined: a Maybe before the last mouth, a
// spreading APPLY, an escaped bound claim.
test("direct: seat-claim-transport fires, values agree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-seatclaim-"));
  const shapes: [string, string, string[], string[], number,
    number, number, string][] = [
    // Maybe at the last mouth: bind Int, fulfill with
    // the present part, body typed; the !_ itself
    // binds nothing, the partial application stands
    // and say prints nothing, on both targets.
    ["maybe-final",
      "add2: x y? x + y\nmain: say (add2 40 (10 / 0))\n",
      ["main: APPLY add2 bind [Int] (1/2)",
       "main: APPLY add2 fulfill [Int, Int]"],
      ["add2: [Int, Int] -> [Int] (call 0, apply 1)"],
      2, 8, 0, ""],
    // A name claim bound at the first mouth travels
    // with the partial application and is spent at
    // the projection after fulfill.
    ["tag-bound",
      "ok: v? [ ok: v ]\nhandle: s n? (s ' ok) + n\n" +
      "main: say (handle (ok 41) 1)\n",
      ["main: APPLY handle bind [Struct{ok:Int}] (1/2)",
       "main: APPLY handle fulfill [Struct{ok:Int}, Int]"],
      ["ok: [Int] -> [Struct{ok:Int}] (call 1, apply 0)",
       "handle: [Struct{ok:Int}, Int] -> [Int] " +
       "(call 0, apply 1)"],
      3, 8, 0, "42\n42\n"],
  ];
  for (const [tag, sn, transport, inferred, typed, cell,
    refusals, want] of shapes) {
    const { prog, pins } = entrySrc(sn);
    const x = emitX64(prog, pins);
    const a = emitAarch64(prog, pins);
    assert.deepEqual(x.seatClaimTransport, transport, tag);
    assert.deepEqual(a.seatClaimTransport, transport, tag);
    assert.deepEqual(emitLlvm(prog, pins).seatClaimTransport,
      transport, tag);
    assert.deepEqual(x.inferredEntry, inferred, tag);
    assert.equal(x.typedWords, typed, `${tag} typed`);
    assert.equal(x.cellWords, cell, `${tag} cell`);
    assert.equal(a64Refusals(prog, pins), refusals, tag);
    assert.equal(entryRun(dir, tag, prog, pins), want, tag);
    const aPath = join(dir, `${tag}-a64`);
    writeFileSync(aPath, assembleElfAarch64(a.text));
    chmodSync(aPath, 0o755);
    const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
      .find((c) => have(c));
    if (!qemu) {
      t.skip("qemu-aarch64 not available; assembled only");
      return;
    }
    const runA = spawnSync(qemu, [aPath], { encoding: "utf8" });
    assert.equal(runA.status, 0, `${tag} a64 exit`);
    assert.equal(runA.stdout, want, `${tag} a64`);
  }
});

test("direct: seat-claim-transport declines stay named", () => {
  const shapes: [string, string, string][] = [
    // Maybe before the last mouth: bound count
    // undecided, no claim stands.
    ["maybe-first",
      "add2: x y? x + y\nmain: say (add2 (10 / 0) 2)\n",
      "def add2 entry-inference-partial-apply"],
    // Bound claim stored in a vessel: escape, the
    // candidate list cannot exhaust the mouths.
    ["stored",
      "add2: x y? x + y\nmain: say (([add2 40] ' 0) 2)\n",
      "def add2 entry-inference-escape"],
  ];
  for (const [tag, sn, named] of shapes) {
    const { prog, pins } = entrySrc(sn);
    const x = emitX64(prog, pins);
    assert.ok(x.open.some((o) => o.includes(named)),
      `${tag}: ${x.open.join("; ")}`);
    assert.ok(!x.inferredEntry.some((o) =>
      o.startsWith("add2:")),
      `${tag}: ${x.inferredEntry.join("; ")}`);
  }
});


// spread-apply-claim: a spreading APPLY (mode 1
// written vessel) reads whole or element by element,
// and the claim states which where the seat kind is
// unique. Whole: a bracket seat lifts the vessel
// whole, a bound plain definition takes it whole at
// the next mouth. Element-feed: at no bound mouth a
// counted vessel feeds its elements mouth by mouth,
// bind short of the last mouth, fulfill at it, and
// surplus past it stacks behind the answer (Cell
// result seat). Declines stay named in the
// partial-apply def line.
test("direct: spread-apply-claim fires, values agree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-spreadclaim-"));
  const shapes: [string, string, string[], string[],
    number, number, number, string][] = [
    // Exact element-feed fulfill.
    ["spread-exact",
      "add2: x y? x + y\n" +
      "main: say ((add2 [40 2]) + 0)\n",
      ["main: APPLY add2 spread fulfill [Int, Int]"],
      ["add2: [Int, Int] -> [Int] (call 0, apply 1)"],
      2, 10, 0, "42\n42\n"],
    // Short exact row binds, the next argument
    // fulfills the claim it carried.
    ["spread-short",
      "add3: x y z? x + y + z\n" +
      "main: say ((add3 [40 1] 1) + 0)\n",
      ["main: APPLY add3 spread bind [Int, Int] (2/3)"],
      ["add3: [Int, Int, Int] -> [Int] " +
       "(call 0, apply 1)"],
      3, 11, 0, "42\n42\n"],
    // Surplus past the last mouth stacks behind the
    // answer; the entry row still closes.
    ["spread-surplus",
      "add2: x y? x + y\n" +
      "main: say (((add2 [40 2 9]) ' 1) + 0)\n",
      ["main: APPLY add2 spread fulfill [Int, Int] " +
       "surplus"],
      ["add2: [Int, Int] -> [Int] (call 0, apply 1)"],
      1, 13, 1, "9\n9\n"],
    // Bracket seat: the written vessel stands whole
    // at the open mouth, the next argument fulfills.
    ["seats-bracket-first",
      "f: [~xs] n? ([+] xs) + n\n" +
      "main: say ((f [40 1] 1) + 0)\n",
      ["main: APPLY f spread whole-bind " +
       "[[Int ~Int]@=2] (1/2)"],
      ["f: [[Int ~Int]@=2, Int] -> [Int] " +
       "(call 0, apply 1)"],
      3, 14, 0, "42\n42\n"],
    // Bound plain definition: the written vessel
    // stands whole at the next mouth.
    ["bound-whole",
      "f: a xs n? a + ([+] xs) + n\n" +
      "main: say ((f 1 [10 20] 11) + 0)\n",
      ["main: APPLY f spread whole-bind " +
       "[Int, [Int ~Int]@=2] (2/3)"],
      ["f: [Int, [Int ~Int]@=2, Int] -> [Int] " +
       "(call 0, apply 1)"],
      4, 14, 0, "42\n42\n"],
    // Seats bound to the last mouth: whole-fulfill.
    ["seats-bound-whole-last",
      "f: a [~xs]? a + ([+] xs)\n" +
      "main: say (((f 1) [40 1]) + 0)\n",
      ["main: APPLY f spread whole-fulfill " +
       "[Int, [Int ~Int]@=2]"],
      ["f: [Int, [Int ~Int]@=2] -> [Int] " +
       "(call 0, apply 1)"],
      3, 14, 0, "42\n42\n"],
  ];
  for (const [tag, sn, spread, inferred, typed, cell,
    refusals, want] of shapes) {
    const { prog, pins } = entrySrc(sn);
    const x = emitX64(prog, pins);
    const a = emitAarch64(prog, pins);
    assert.deepEqual(x.spreadApplyClaim, spread, tag);
    assert.deepEqual(a.spreadApplyClaim, spread, tag);
    assert.deepEqual(emitLlvm(prog, pins).spreadApplyClaim,
      spread, tag);
    assert.deepEqual(x.inferredEntry, inferred, tag);
    assert.equal(x.typedWords, typed, `${tag} typed`);
    assert.equal(x.cellWords, cell, `${tag} cell`);
    assert.equal(a64Refusals(prog, pins), refusals, tag);
    assert.equal(entryRun(dir, tag, prog, pins), want, tag);
    const aPath = join(dir, `${tag}-a64`);
    writeFileSync(aPath, assembleElfAarch64(a.text));
    chmodSync(aPath, 0o755);
    const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
      .find((c) => have(c));
    if (!qemu) {
      t.skip("qemu-aarch64 not available; assembled only");
      return;
    }
    const runA = spawnSync(qemu, [aPath], { encoding: "utf8" });
    if (refusals > 0) {
      // A named AArch64 refusal stands in this shape:
      // the refusal exit, not a silent wrong answer.
      assert.equal(runA.status, 97, `${tag} a64 exit`);
    } else {
      assert.equal(runA.status, 0, `${tag} a64 exit`);
      assert.equal(runA.stdout, want, `${tag} a64`);
    }
  }
});

test("direct: spread-apply-claim declines stay named", () => {
  const shapes: [string, string, string][] = [
    // Element count the claim does not state: the
    // written row's element join is Cell (a name
    // claim beside an Int), so no mouth row stands.
    ["spread-count",
      "ok: v? [ ok: v ]\n" +
      "handle: s n? (s ' ok) + n\n" +
      "main: say ((handle [(ok 41) 1]) + 0)\n",
      "def handle entry-inference-partial-apply, " +
      "entry seats ride as Cell " +
      "(spread-apply-claim-count)"],
    // Seats bound past a plain open seat: the
    // interpreter spreads, the compiled apply binds
    // whole (measured interp 42 beside x64 0), so no
    // one row covers both readings.
    ["seats-bound-divergence",
      "f: a x [~ys]? a + x + ([+] ys)\n" +
      "main: say (((f 1) [40 1]) + 0)\n",
      "def f entry-inference-partial-apply, " +
      "entry seats ride as Cell " +
      "(spread-apply-claim-seats-bound-divergence)"],
  ];
  for (const [tag, sn, named] of shapes) {
    const { prog, pins } = entrySrc(sn);
    const x = emitX64(prog, pins);
    assert.ok(x.open.some((o) => o.includes(named)),
      `${tag}: ${x.open.join("; ")}`);
    assert.deepEqual(x.spreadApplyClaim, [], tag);
  }
});

test("direct: seat-claim-transport through the --direct driver", (t) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const driver = join(root, "bin", "sign.mjs");
  const dir = mkdtempSync(join(tmpdir(), "sign-seatclaim-driver-"));
  writeFileSync(join(dir, "main.sn"),
    "io@~\nok: v? [ ok: v ]\n" +
    "handle: s n? (s ' ok) + n\n" +
    "main: say (handle (ok 41) 1)\n");
  const progPath = join(dir, "prog");
  const built = spawnSync("node",
    [driver, "--direct", join(dir, "main.sn"), "-o", progPath],
    { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  assert.ok(!built.stderr.includes("partial-apply"), built.stderr);
  const run = spawnSync(progPath, [], { encoding: "utf8" });
  assert.equal(run.status, 0);
  assert.equal(run.stdout, "42\n42\n");
  const aPath = join(dir, "prog-a64");
  const builtA = spawnSync("node",
    [driver, "--direct", "--target", "aarch64",
     join(dir, "main.sn"), "-o", aPath],
    { encoding: "utf8" });
  assert.equal(builtA.status, 0, builtA.stderr);
  assert.ok(!builtA.stderr.includes("aarch64:"), builtA.stderr);
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  const runA = spawnSync(qemu, [aPath], { encoding: "utf8" });
  assert.equal(runA.status, 0);
  assert.equal(runA.stdout, "42\n42\n");
});

// product-claim-vocab: the observed pin states the
// factor seats of a comma product and the element
// seat of a nested vessel in the literal's birth
// spelling; the seat vocabulary now reads the same
// spelling, so the claim stands in the seat and is
// spent at pattern projection, fold, and == (the
// structural-agreement kernel). Declines stay named
// where no one seat is determined: a Maybe factor
// (the collapse union), a heterogeneous dynamic
// GET, a factor outside the vocabulary (the Cell
// mouth stands).
test("direct: product-claim-vocab fires, values agree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-prodclaim-"));
  const shapes: [string, string, string, string[],
    number, number, number, string][] = [
    // Product pin: pattern projection spends each
    // factor seat present, no Cell mouth.
    ["prod-pin",
      "f: [x y]? x + y\nmain: say (f [40, 2])\n",
      "f [40, 2] == 42\nf [1, 2] == 3\n",
      ["f: PGET [Int Int] ' 0 -> Int",
       "f: PGET [Int Int] ' 1 -> Int",
       "main: PRODUCT [Int Int]"],
      4, 6, 0, "42\n42\n"],
    // Vessel factor inside a product: the inner
    // bound stands in the factor seat, the fold
    // over it answers present Int.
    ["prod-vessel-pin",
      "f: [xs n]? ([+] xs) + n\n" +
      "main: say (f [[40 1], 1])\n",
      "f [[40 1], 1] == 42\nf [[1 2], 3] == 6\n",
      ["f: PGET [[Int ~Int]@>=2 Int] ' 0 -> " +
       "[Int ~Int]@>=2",
       "f: PGET [[Int ~Int]@>=2 Int] ' 1 -> Int",
       "main: PRODUCT [[Int ~Int]@=2 Int]"],
      5, 11, 0, "42\n42\n"],
    // Nested vessel pin: the element claim keeps
    // its inner bound through projection and rest.
    ["nested-pin",
      "f: [xs ~tl]? [+] xs\n" +
      "main: say (f [[40 2] [1 2]])\n",
      "f [[40 2] [1 2]] == 42\n" +
      "f [[1 2] [3 4]] == 3\n",
      ["f: PGET [[Int ~Int]@>=2 ~[Int ~Int]@>=2]@>=2 " +
       "' 0 -> [Int ~Int]@>=2",
       "f: REST [[Int ~Int]@>=2 ~[Int ~Int]@>=2]@>=2 -> " +
       "[[Int ~Int]@>=2 ~[Int ~Int]@>=2]@>=1",
       "main: ROWSTEP [[Int ~Int]@=2 ~[Int ~Int]@=2]@=1",
       "main: ROWSTEP [[Int ~Int]@=2 ~[Int ~Int]@=2]@=2",
       "main: ROWFINISH [[Int ~Int]@=2 ~[Int ~Int]@=2]@=2" +
       " -> [[Int ~Int]@=2 ~[Int ~Int]@=2]@=2"],
      2, 19, 0, "42\n42\n"],
    // A row of products counts up as a sequence
    // claim; the fold over Int factors is typed.
    ["row-products",
      "f: [p ~tl]? ([+] p)\n" +
      "main: say (f [[40, 2] [1, 2]])\n",
      "",
      ["f: PGET [[Int Int] ~[Int Int]]@=2 ' 0 -> [Int Int]",
       "f: REST [[Int Int] ~[Int Int]]@=2 -> " +
       "[[Int Int] ~[Int Int]]@=1",
       "f: APPLY fold [Int Int] -> Int",
       "capture$fold0: FOLDOP [Int Int] -> Int",
       "main: PRODUCT [Int Int]",
       "main: ROWSTEP [[Int Int] ~[Int Int]]@=1",
       "main: PRODUCT [Int Int]",
       "main: ROWSTEP [[Int Int] ~[Int Int]]@=2",
       "main: ROWFINISH [[Int Int] ~[Int Int]]@=2 -> " +
       "[[Int Int] ~[Int Int]]@=2"],
      2, 15, 0, "42\n42\n"],
  ];
  for (const [tag, sn, st, claim, typed, cell,
    refusals, want] of shapes) {
    const { prog, pins } = entrySrc(sn, st);
    const x = emitX64(prog, pins);
    const a = emitAarch64(prog, pins);
    assert.deepEqual(x.productClaim, claim, tag);
    assert.deepEqual(a.productClaim, claim, tag);
    assert.deepEqual(emitLlvm(prog, pins).productClaim,
      claim, tag);
    assert.equal(x.typedWords, typed, `${tag} typed`);
    assert.equal(x.cellWords, cell, `${tag} cell`);
    assert.equal(a64Refusals(prog, pins), refusals, tag);
    assert.ok(!x.open.some((o) =>
      o.includes("Cell mouth") ||
      o.includes("PGET of open cell")), tag);
    assert.equal(entryRun(dir, tag, prog, pins), want, tag);
    const aPath = join(dir, `${tag}-a64`);
    writeFileSync(aPath, assembleElfAarch64(a.text));
    chmodSync(aPath, 0o755);
    const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
      .find((c) => have(c));
    if (!qemu) {
      t.skip("qemu-aarch64 not available; assembled only");
      return;
    }
    const runA = spawnSync(qemu, [aPath], { encoding: "utf8" });
    assert.equal(runA.status, 0, `${tag} a64 exit`);
    assert.equal(runA.stdout, want, `${tag} a64`);
  }
  // == over a claim: the structural-agreement
  // kernel's result seat closes Int and the witness
  // branch stands typed; the DEQ helper itself
  // still refuses on AArch64 by name (typed route),
  // as a vessel DEQ does.
  const deq = entrySrc(
    "f: p? ((p == [40, 2]) ' 0) + 2\n" +
    "main: say (f [40, 2])\n");
  const dx = emitX64(deq.prog, deq.pins);
  assert.ok(dx.productClaim.includes(
    "f: DEQ [Int Int] == [Int Int]"));
  assert.ok(!dx.open.some((o) =>
    o.includes("DEQ consumes open cell")));
  assert.deepEqual(dx.inferredEntry,
    ["f: [[Int Int]] -> [Int] (call 0, apply 1)"]);
  assert.equal(entryRun(dir, "deq-prod", deq.prog,
    deq.pins), "42\n42\n");
  assert.equal(a64Refusals(deq.prog, deq.pins), 1);
});

test("direct: product-claim-vocab declines stay named", () => {
  const shapes: [string, string, string, string][] = [
    // Maybe factor: it may drop, the collapse union
    // (factor alone beside the product) has no seat.
    ["maybe-factor",
      "f: [x y]? x + y\n" +
      "main: say (f [(10 / 0), 42])\n", "",
      "product-claim-maybe-factor"],
    // Dynamic position over heterogeneous factors:
    // the factor join is the cons claim
    // [Int ~[Int ~Int]] (cons-claim), so the GET
    // answers its Maybe seat and the ADD over it
    // declines by name instead.
    ["get-hetero",
      "f: p? (p ' (1 + 0)) + 0\n" +
      "main: say (f [[40 1], 1])\n",
      "f [[40 1], 1] == 41\n",
      "f: ADD over non-numeric seats"],
  ];
  for (const [tag, sn, st, named] of shapes) {
    const { prog, pins } = entrySrc(sn, st);
    const x = emitX64(prog, pins);
    assert.ok(x.open.some((o) => o.includes(named)),
      `${tag}: ${x.open.join("; ")}`);
  }
  // A UInt factor reads at its Int magnitude seat
  // (uint-pin-seat), the ring reading named in open;
  // the empty vessel birth reads exact-0.
  const pinOf = (seat: string) => snirPinsFromSt([{
    name: "f", seat, mouths: [], arity: 1, tests: [],
    covered: true, branchesClosed: true,
    conflicted: false, failingTest: false,
    asserted: true, openReasons: [], sourceHash: "x",
  }]);
  const uint = pinOf("[UInt Int] -> Int");
  assert.deepEqual(uint.pins.get("f")?.in, ["[Int Int]"]);
  assert.ok(uint.open.some((o) =>
    o.includes("uint-pin-seat-ring")));
  assert.ok(!uint.open.some((o) =>
    o.includes("Cell mouth")));
  const empty = pinOf("[] -> Int");
  assert.deepEqual(empty.pins.get("f")?.in,
    ["[Int ~Int]@=0"]);
  assert.deepEqual(empty.open, []);
});

test("direct: product-claim-vocab through the --direct driver", (t) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const driver = join(root, "bin", "sign.mjs");
  const dir = mkdtempSync(join(tmpdir(), "sign-prodclaim-driver-"));
  writeFileSync(join(dir, "main.sn"),
    "io@~\nf: [xs n]? ([+] xs) + n\n" +
    "main: say (f [[40 1], 1])\n");
  writeFileSync(join(dir, "main.st"),
    "f [[40 1], 1] == 42\nf [[1 2], 3] == 6\n");
  const progPath = join(dir, "prog");
  const built = spawnSync("node",
    [driver, "--direct", join(dir, "main.sn"), "-o", progPath],
    { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  assert.ok(!built.stderr.includes("Cell mouth"),
    built.stderr);
  assert.ok(!built.stderr.includes("PGET of open cell"),
    built.stderr);
  const run = spawnSync(progPath, [], { encoding: "utf8" });
  assert.equal(run.status, 0);
  assert.equal(run.stdout, "42\n42\n");
  const aPath = join(dir, "prog-a64");
  const builtA = spawnSync("node",
    [driver, "--direct", "--target", "aarch64",
     join(dir, "main.sn"), "-o", aPath],
    { encoding: "utf8" });
  assert.equal(builtA.status, 0, builtA.stderr);
  assert.ok(!builtA.stderr.includes("aarch64:"),
    builtA.stderr);
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  const runA = spawnSync(qemu, [aPath], { encoding: "utf8" });
  assert.equal(runA.status, 0);
  assert.equal(runA.stdout, "42\n42\n");
});

// cons-claim: `[A ~B]`, a head factor seat beside a
// tail vessel claim -- the length-1 collapse union
// ([x] standing as x, or the vessel [x ...tail]).
// A cons candidate [head, tail] meeting a vessel
// pin, and a scalar head meeting a vessel factor,
// join here instead of widening the entry to Cell
// (the tools/phaseio retreat product-claim-vocab
// recorded). Position 0 projects the head present
// under both readings, HEAD/TAIL keep the Maybe
// seat, a fold over Int elements answers present
// Int, and == closes its result seat. Declines
// stay named where no one seat is determined: a
// heterogeneous dynamic GET, a slice over a cons
// claim, a scalar tail in pin vocabulary.
test("direct: cons-claim fires, values agree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-consclaim-"));
  const shapes: [string, string, string, string[],
    number, number, number, string][] = [
    // Product candidate [x, y] into a vessel-pin
    // mouth: the entry joins as a sequence claim of
    // cons elements, the pattern factors fold typed.
    ["prod-into-vessel",
      "f: [[~h] [~t] ~tl]? ([+] h) + ([+] t)\n" +
      "g: x y? f [x, y]\nmain: say (g [40] [2])\n",
      "f [[40] [2]] == 42\nf [[1] [2 3]] == 6\n" +
      "g [40] [2] == 42\n",
      ["f: REST [Int ~[Int ~Int]] -> [Int ~[Int ~Int]]",
       "f: REST [Int ~[Int ~Int]] -> [Int ~[Int ~Int]]",
       "f: APPLY fold [Int ~[Int ~Int]] -> Int",
       "f: APPLY fold [Int ~[Int ~Int]] -> Int",
       "capture$fold0: FOLDOP [Int ~[Int ~Int]] -> Int"],
      6, 13, 0, "42\n42\n"],
    // Scalar candidate into a vessel pin: the entry
    // is the cons claim itself, the fold present Int
    // under both readings (collapsed head or vessel).
    ["scalar-into-vessel",
      "f: [~xs]? [+] xs\ng: x? f x\nmain: say (g 42)\n",
      "f [40 2] == 42\nf [1 2] == 3\ng 42 == 42\n",
      ["f: REST [Int ~[Int ~Int]] -> [Int ~[Int ~Int]]",
       "f: APPLY fold [Int ~[Int ~Int]] -> Int",
       "capture$fold0: FOLDOP [Int ~[Int ~Int]] -> Int"],
      3, 8, 0, "42\n42\n"],
    // Cons cell pin: the head factor joins scalar
    // and vessel readings as a cons element claim.
    ["conscell-pin",
      "headC: [[~h] [~t] ~tl]? h\n" +
      "main: say ([+] (headC [[40] [2]]))\n",
      "headC [[40] [2]] == [40]\n" +
      "headC [[1 2] [3]] == [1 2]\n",
      ["headC: REST [Int ~[Int ~Int]] -> " +
       "[Int ~[Int ~Int]]",
       "headC: REST [Int ~[Int ~Int]] -> " +
       "[Int ~[Int ~Int]]",
       "main: APPLY fold [Int ~[Int ~Int]] -> Int",
       "capture$fold0: FOLDOP [Int ~[Int ~Int]] -> Int"],
      3, 15, 0, "40\n40\n"],
  ];
  for (const [tag, sn, st, claim, typed, cell,
    refusals, want] of shapes) {
    const { prog, pins } = entrySrc(sn, st);
    const x = emitX64(prog, pins);
    const a = emitAarch64(prog, pins);
    assert.deepEqual(x.consClaim, claim, tag);
    assert.deepEqual(a.consClaim, claim, tag);
    assert.deepEqual(emitLlvm(prog, pins).consClaim,
      claim, tag);
    assert.equal(x.typedWords, typed, `${tag} typed`);
    assert.equal(x.cellWords, cell, `${tag} cell`);
    assert.equal(a64Refusals(prog, pins), refusals, tag);
    assert.ok(!x.open.some((o) =>
      o.includes("entry-inference-cell-join")), tag);
    assert.equal(entryRun(dir, tag, prog, pins), want, tag);
    const aPath = join(dir, `${tag}-a64`);
    writeFileSync(aPath, assembleElfAarch64(a.text));
    chmodSync(aPath, 0o755);
    const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
      .find((c) => have(c));
    if (!qemu) {
      t.skip("qemu-aarch64 not available; assembled only");
      return;
    }
    const runA = spawnSync(qemu, [aPath], { encoding: "utf8" });
    assert.equal(runA.status, 0, `${tag} a64 exit`);
    assert.equal(runA.stdout, want, `${tag} a64`);
  }
  // == over a cons claim: the structural-agreement
  // kernel's result seat closes Int, the witness
  // branch stands typed, and the scalar candidate
  // answers the mismatch witness (2), not a guess.
  const deq = entrySrc(
    "f: [~xs]? ((xs == [40 2]) ' 0) + 2\n" +
    "g: x? f x\nmain: say (g 40)\n",
    "f [40 2] == 42\nf [1 2] == 2\ng 40 == 2\n");
  const dx = emitX64(deq.prog, deq.pins);
  assert.ok(dx.consClaim.includes(
    "f: DEQ [Int ~[Int ~Int]] == [Int ~Int]@=2"));
  assert.ok(!dx.open.some((o) =>
    o.includes("DEQ consumes open cell")));
  assert.equal(entryRun(dir, "deq-cons", deq.prog,
    deq.pins), "2\n2\n");
  assert.equal(a64Refusals(deq.prog, deq.pins), 1);
});

test("direct: cons-claim declines stay named", () => {
  const pinOf = (seat: string) => snirPinsFromSt([{
    name: "f", seat, mouths: [], arity: 1, tests: [],
    covered: true, branchesClosed: true,
    conflicted: false, failingTest: false,
    asserted: true, openReasons: [], sourceHash: "x",
  }]);
  // A cons claim stated in pin vocabulary reads as
  // the claim seat; a scalar tail is outside the
  // vocabulary and declines to the Cell mouth.
  const cons = pinOf("[Int ~[Int ~Int]] -> Int");
  assert.deepEqual(cons.pins.get("f")?.in,
    ["[Int ~[Int ~Int]]"]);
  assert.deepEqual(cons.open, []);
  const scalarTail = pinOf("[Int ~Float] -> Int");
  assert.deepEqual(scalarTail.pins.get("f")?.in, ["Cell"]);
  assert.ok(scalarTail.open.some((o) =>
    o.includes("Cell mouth")));
  // Dynamic position over a heterogeneous cons
  // claim (Char head, Int tail): no one element
  // seat, named decline, Cell result stands.
  const hetero = entrySrc(
    "f: p? (p ' (1 + 0)) + 0\nmain: say (f [\\a 2])\n");
  const heteroPins = pinOf("[Char ~[Int ~Int]] -> Int").pins;
  const hx = emitX64(hetero.prog, heteroPins);
  assert.ok(hx.open.some((o) =>
    o.includes("get-cons-claim")),
    hx.open.join("; "));
});

test("direct: cons-claim through the --direct driver", (t) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const driver = join(root, "bin", "sign.mjs");
  const dir = mkdtempSync(join(tmpdir(), "sign-consclaim-driver-"));
  writeFileSync(join(dir, "main.sn"),
    "io@~\nf: [[~h] [~t] ~tl]? ([+] h) + ([+] t)\n" +
    "g: x y? f [x, y]\nmain: say (g [40] [2])\n");
  writeFileSync(join(dir, "main.st"),
    "f [[40] [2]] == 42\nf [[1] [2 3]] == 6\n" +
    "g [40] [2] == 42\n");
  const progPath = join(dir, "prog");
  const built = spawnSync("node",
    [driver, "--direct", join(dir, "main.sn"), "-o", progPath],
    { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  assert.ok(!built.stderr.includes("cell-join"),
    built.stderr);
  const run = spawnSync(progPath, [], { encoding: "utf8" });
  assert.equal(run.status, 0);
  assert.equal(run.stdout, "42\n42\n");
  const aPath = join(dir, "prog-a64");
  const builtA = spawnSync("node",
    [driver, "--direct", "--target", "aarch64",
     join(dir, "main.sn"), "-o", aPath],
    { encoding: "utf8" });
  assert.equal(builtA.status, 0, builtA.stderr);
  assert.ok(!builtA.stderr.includes("aarch64:"),
    builtA.stderr);
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  const runA = spawnSync(qemu, [aPath], { encoding: "utf8" });
  assert.equal(runA.status, 0);
  assert.equal(runA.stdout, "42\n42\n");
});

test("direct: escape-claim row head fires, values agree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-escapeclaim-"));
  // Source shape: a !_ argument leaves the partial
  // application standing, the row head stores it, and
  // the next row item fulfills the mouth the claim
  // states. Defining is cloning: the row head is the
  // snapshot, the item stands at its mouth position.
  const src = entrySrc(
    "add2: x y? x + y\nmain: say (add2 40 !_ 2)\n");
  const sx = emitX64(src.prog, src.pins);
  assert.deepEqual(sx.escapeClaim, [
    "main: ROWSTEP Fn:add2<Int> row-head",
    "main: ROWSTEP add2 fulfill [Int, Int]",
  ]);
  assert.deepEqual(emitAarch64(src.prog, src.pins)
    .escapeClaim, sx.escapeClaim);
  assert.deepEqual(emitLlvm(src.prog, src.pins)
    .escapeClaim, sx.escapeClaim);
  assert.ok(!sx.open.some((o) =>
    o.includes("add2") && o.includes("escape")));
  assert.equal(entryRun(dir, "row-void-src", src.prog,
    src.pins), "42\n42\n");
  // Hand-built row: head, !_ item (claim stands),
  // fulfill item, collapse.
  const prog: ForthProgram = {
    defs: new Map([
      ["add2", [["PICK", 1], ["PICK", 1], ["ADD"],
        ["SLIDE", 2], ["RET"]]],
    ]),
    fns: new Map([["add2",
      { arity: 2, captures: 0, kind: "plain" }]]),
    words: [
      ["NIL"], ["CLOSURE", "add2:0"], ["LIT", 40],
      ["APPLY", 0], ["ROWSTEP", 0],
      ["VOID"], ["ROWSTEP", 0],
      ["LIT", 2], ["ROWSTEP", 0],
      ["ROWFINISH", 0], ["EMIT"], ["DROP"],
      ["LIT", 0], ["HALT"],
    ],
  };
  const x = emitX64(prog, new Map());
  assert.deepEqual(x.escapeClaim, [
    "main: ROWSTEP Fn:add2<Int> row-head",
    "main: ROWSTEP add2 void-item, claim stands",
    "main: ROWSTEP add2 fulfill [Int, Int]",
  ]);
  assert.ok(x.inferredEntry.some((o) =>
    o.startsWith("add2: [Int, Int] -> [Int]")));
  assert.equal(x.typedWords, 2);
  assert.equal(a64Refusals(prog, new Map()), 0);
  assert.equal(entryRun(dir, "row-hand", prog,
    new Map()), "42\n");
  const a = emitAarch64(prog, new Map());
  const aPath = join(dir, "row-hand-a64");
  writeFileSync(aPath, assembleElfAarch64(a.text));
  chmodSync(aPath, 0o755);
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  const runA = spawnSync(qemu, [aPath], { encoding: "utf8" });
  assert.equal(runA.status, 0);
  assert.equal(runA.stdout, "42\n");
});

test("direct: escape-claim declines stay named", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-escapeclaim-"));
  // Stored claim returned at the frame edge: the
  // ROWFINISH collapse answers the identity, the RET
  // is an escape, entry rides Cell, answer closes
  // under both a present Int and a Char (survival).
  const mk: ForthProgram = {
    defs: new Map([
      ["inc", [["PICK", 0], ["LIT", 1], ["ADD"],
        ["SLIDE", 1], ["RET"]]],
      ["mk", [["NIL"], ["CLOSURE", "inc:0"],
        ["ROWSTEP", 0], ["ROWFINISH", 0], ["RET"]]],
    ]),
    fns: new Map([
      ["inc", { arity: 1, captures: 0, kind: "plain" }],
      ["mk", { arity: 0, captures: 0, kind: "plain" }],
    ]),
    words: [["CALL", "mk"], ["LIT", 41], ["APPLY", 0],
      ["EMIT"], ["DROP"], ["LIT", 0], ["HALT"]],
  };
  const mx = emitX64(mk, new Map());
  assert.ok(mx.escapeClaim.includes(
    "mk: ROWSTEP Fn:inc row-head"));
  assert.ok(mx.open.some((o) =>
    o.includes("def inc entry-inference-escape")));
  assert.equal(entryRun(dir, "mk-int", mk, new Map()),
    "42\n");
  const mkStr: ForthProgram = {
    defs: mk.defs,
    ...(mk.fns ? { fns: mk.fns } : {}),
    words: [["CALL", "mk"], ["CLIT", 97], ["APPLY", 0],
      ["EMIT"], ["DROP"], ["LIT", 0], ["HALT"]],
  };
  assert.equal(entryRun(dir, "mk-char", mkStr,
    new Map()), "b\n");
  // Identity stored into a non-empty row: no unique
  // mouth position stands, escape-claim-row decline.
  const nonempty: ForthProgram = {
    defs: mk.defs,
    ...(mk.fns ? { fns: mk.fns } : {}),
    words: [
      ["NIL"], ["LIT", 9], ["ROWSTEP", 1],
      ["CLOSURE", "inc:0"], ["ROWSTEP", 1],
      ["LIT", 41], ["ROWSTEP", 1], ["ROWFINISH", 1],
      ["DROP"], ["LIT", 0], ["HALT"],
    ],
  };
  const nx = emitX64(nonempty, new Map());
  assert.ok(nx.open.some((o) =>
    o.includes("escape-claim-row")), nx.open.join("; "));
  assert.ok(nx.open.some((o) =>
    o.includes("def inc entry-inference-escape")));
  // Maybe item before the last mouth: the bound
  // count is undecided, partial-apply decline, and
  // the answer still closes (the !_ item binds
  // nothing, the following items bind and fulfill).
  const maybeBind: ForthProgram = {
    defs: new Map([
      ["add3", [["PICK", 2], ["PICK", 2], ["ADD"],
        ["PICK", 1], ["ADD"], ["SLIDE", 3], ["RET"]]],
    ]),
    fns: new Map([["add3",
      { arity: 3, captures: 0, kind: "plain" }]]),
    words: [
      ["NIL"], ["CLOSURE", "add3:0"], ["LIT", 40],
      ["APPLY", 0], ["ROWSTEP", 0],
      ["LIT", 10], ["LIT", 0], ["DIV"], ["ROWSTEP", 0],
      ["LIT", 1], ["ROWSTEP", 0],
      ["LIT", 1], ["ROWSTEP", 0],
      ["ROWFINISH", 0], ["EMIT"], ["DROP"],
      ["LIT", 0], ["HALT"],
    ],
  };
  const bx = emitX64(maybeBind, new Map());
  assert.ok(bx.open.some((o) =>
    o.includes("entry-inference-partial-apply")),
    bx.open.join("; "));
  assert.equal(entryRun(dir, "maybe-bind", maybeBind,
    new Map()), "42\n");
});

test("direct: escape-claim through the --direct driver", (t) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const driver = join(root, "bin", "sign.mjs");
  const dir = mkdtempSync(join(tmpdir(), "sign-escapeclaim-driver-"));
  writeFileSync(join(dir, "main.sn"),
    "io@~\nadd2: x y? x + y\nmain: say (add2 40 !_ 2)\n");
  writeFileSync(join(dir, "main.st"), "");
  const progPath = join(dir, "prog");
  const built = spawnSync("node",
    [driver, "--direct", join(dir, "main.sn"), "-o", progPath],
    { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  assert.ok(!built.stderr.includes("escape"),
    built.stderr);
  const run = spawnSync(progPath, [], { encoding: "utf8" });
  assert.equal(run.status, 0);
  assert.equal(run.stdout, "42\n42\n");
  const aPath = join(dir, "prog-a64");
  const builtA = spawnSync("node",
    [driver, "--direct", "--target", "aarch64",
     join(dir, "main.sn"), "-o", aPath],
    { encoding: "utf8" });
  assert.equal(builtA.status, 0, builtA.stderr);
  assert.ok(!builtA.stderr.includes("aarch64:"),
    builtA.stderr);
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  const runA = spawnSync(qemu, [aPath], { encoding: "utf8" });
  assert.equal(runA.status, 0);
  assert.equal(runA.stdout, "42\n42\n");
});

// uint-pin-seat / unobserved-pin-seat: the last pin
// positions outside the seat vocabulary. A UInt
// position (the control integer, a 0r/0b bit-word)
// reads at the Int magnitude seat SNIR already
// carries its literal at, so wLo/wHi-shaped word
// accumulation stands typed; the ring reading the
// magnitude seat does not claim (unsigned
// order/div/mod/shift past 2^63, birth-sensitive
// == and printing, wrap magnitude) stays named
// uint-pin-seat-ring in the pin ledger. A bare ?
// position (a proposition argument whose birth
// observation did not state) claims nothing and
// rides as Bottom: the candidate join fills the
// mouth where the sites determine it, and a Cell
// candidate lands on Cell by name.
test("direct: uint-pin-seat fires, values agree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-uintpin-"));
  const shapes: [string, string, string, number,
    number, number, string][] = [
    ["uint-add",
      "f: x? x + 1\nmain: say (f 0r29)\n",
      "f 0r29 == 0r2A\n", 2, 5, 0, "42\n42\n"],
    // Word accumulation, the bundle shape: the
    // % 2^32 answer is the same under the ring and
    // magnitude readings, and the MOD stands typed.
    ["uint-wlo",
      "f: lo base d? (lo * base + d) % 4294967296\n" +
      "main: say (f 0rFFFFFFFF 16 0b1111)\n",
      "f 0r5 16 0b1 == 0r51\n" +
      "f 0rFFFFFFFF 16 0b1111 == 0rFFFFFFFF\n",
      4, 5, 0, "4294967295\n4294967295\n"],
    ["uint-whi",
      "f: hi lo base d? (hi * base + " +
      "(lo * base + d) / 4294967296) % 4294967296\n" +
      "main: say (f 0r0 0rFFFFFFFF 16 0b1111)\n",
      "f 0r0 0rFFFFFFFF 16 0b1111 == 0rF\n" +
      "f 0r1 0r0 16 0b0 == 0r10\n",
      7, 5, 0, "15\n15\n"],
    // = is magnitude equality across the birth:
    // the witness branch stands typed.
    ["uint-eq-mag",
      "f: x? (x = 42) & 7 | 9\n" +
      "main: say (f 0r2A)\n",
      "f 0r2A == 7\nf 0r1 == 9\n",
      11, 9, 0, "7\n7\n"],
  ];
  for (const [tag, sn, st, typed, cell, refusals,
    want] of shapes) {
    const { prog, pins } = entrySrc(sn, st);
    const x = emitX64(prog, pins);
    assert.equal(x.typedWords, typed, `${tag} typed`);
    assert.equal(x.cellWords, cell, `${tag} cell`);
    assert.equal(a64Refusals(prog, pins), refusals, tag);
    assert.ok(!x.open.some((o) =>
      o.includes("consumes open cell") ||
      o.includes("cell-join")), `${tag}: ${x.open}`);
    assert.equal(entryRun(dir, tag, prog, pins), want, tag);
    const a = emitAarch64(prog, pins);
    const aPath = join(dir, `${tag}-a64`);
    writeFileSync(aPath, assembleElfAarch64(a.text));
    chmodSync(aPath, 0o755);
    const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
      .find((c) => have(c));
    if (!qemu) {
      t.skip("qemu-aarch64 not available; assembled only");
      return;
    }
    const runA = spawnSync(qemu, [aPath],
      { encoding: "utf8" });
    assert.equal(runA.status, 0, `${tag} a64 exit`);
    assert.equal(runA.stdout, want, `${tag} a64`);
  }
});

test("direct: uint/unobserved pin seat reading and declines", () => {
  const pinOf = (seat: string) => snirPinsFromSt([{
    name: "f", seat, mouths: [], arity: 1, tests: [],
    covered: true, branchesClosed: true,
    conflicted: false, failingTest: false,
    asserted: true, openReasons: [], sourceHash: "x",
  }]);
  // UInt positions read Int, recursively through
  // factor, element and maybe spellings; the ring
  // reading is named once per definition.
  const uint = pinOf("UInt -> Int -> UInt -> UInt");
  assert.deepEqual(uint.pins.get("f"),
    { in: ["Int", "Int", "Int"], out: ["Int"] });
  assert.deepEqual(uint.uintPinSeat,
    ["f: UInt -> Int -> UInt -> UInt " +
     "read at Int magnitude seat"]);
  assert.equal(uint.open.filter((o) =>
    o.includes("uint-pin-seat-ring")).length, 1);
  assert.ok(!uint.open.some((o) =>
    o.includes("Cell mouth")));
  assert.deepEqual(pinOf("[UInt ~UInt] -> UInt")
    .pins.get("f")?.in, ["[Int ~Int]"]);
  assert.deepEqual(pinOf("Maybe<UInt> -> Int")
    .pins.get("f")?.in, ["MaybeInt"]);
  assert.deepEqual(pinOf("Struct{ok:UInt} -> Int")
    .pins.get("f")?.in, ["Struct{ok:Int}"]);
  // A bare ? claims nothing: Bottom, recorded, no
  // Cell mouth and no ring open. A nested ? declines
  // the whole claim to the Cell mouth, named.
  const unobs = pinOf("? -> Int");
  assert.deepEqual(unobs.pins.get("f"),
    { in: ["Bottom"], out: ["Int"] });
  assert.deepEqual(unobs.open, []);
  assert.equal(unobs.unobservedPinSeat.length, 1);
  for (const seat of ["[? Int] -> Int",
    "[? ~?] -> Int", "Maybe<?> -> Int",
    "Struct{ok:?} -> Int"]) {
    const declined = pinOf(seat);
    assert.deepEqual(declined.pins.get("f")?.in,
      ["Cell"], seat);
    assert.ok(declined.open.some((o) =>
      o.includes("Cell mouth")), seat);
  }
  // The candidate join fills an unobserved mouth:
  // the vessel candidate stands, no cell-join, and
  // filling a no-claim position is not a widening
  // past the pin.
  const dir = mkdtempSync(join(tmpdir(), "sign-unobs-"));
  const q = entrySrc(
    "vals: [40 2]\nf: [~xs]? [+] xs\n" +
    "main: say (f [40 2])\n", "f vals == 42\n");
  const qx = emitX64(q.prog, q.pins);
  assert.ok(!qx.open.some((o) =>
    o.includes("cell-join") ||
    o.includes("pin-entry-widened")), qx.open.join("; "));
  assert.equal(entryRun(dir, "q-vessel", q.prog,
    q.pins), "42\n42\n");
  // Candidates that disagree in kind at an
  // unobserved mouth join to Cell by name: the pin
  // asserts nothing there, so no candidate is
  // ignored beside it and no seat is guessed.
  const cellCand: ForthProgram = {
    defs: new Map([
      ["f", [["PICK", 0], ["LIT", 1], ["ADD"],
        ["SLIDE", 1], ["RET"]]],
    ]),
    fns: new Map([["f",
      { arity: 1, captures: 0, kind: "plain" }]]),
    words: [
      ["LIT", 40], ["CALL", "f"], ["DROP"],
      ["CLIT", 97], ["CALL", "f"], ["EMIT"], ["DROP"],
      ["LIT", 0], ["HALT"],
    ],
  };
  const cellPins = new Map<string, Pin>(
    [["f", { in: ["Bottom"], out: ["Int"] }]]);
  const cx = emitX64(cellCand, cellPins);
  assert.ok(cx.open.some((o) =>
    o.includes("def f entry-inference-cell-join")),
    cx.open.join("; "));
});

test("direct: uint-pin-seat through the --direct driver", (t) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const driver = join(root, "bin", "sign.mjs");
  const dir = mkdtempSync(join(tmpdir(), "sign-uintpin-driver-"));
  writeFileSync(join(dir, "main.sn"),
    "io@~\nf: lo base d? (lo * base + d) % 4294967296\n" +
    "main: say (f 0rFFFFFFFF 16 0b1111)\n");
  writeFileSync(join(dir, "main.st"),
    "f 0r5 16 0b1 == 0r51\n" +
    "f 0rFFFFFFFF 16 0b1111 == 0rFFFFFFFF\n");
  const progPath = join(dir, "prog");
  const built = spawnSync("node",
    [driver, "--direct", join(dir, "main.sn"),
     "-o", progPath], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  assert.ok(!built.stderr.includes("Cell mouth"),
    built.stderr);
  const run = spawnSync(progPath, [], { encoding: "utf8" });
  assert.equal(run.status, 0);
  assert.equal(run.stdout, "4294967295\n4294967295\n");
  const aPath = join(dir, "prog-a64");
  const builtA = spawnSync("node",
    [driver, "--direct", "--target", "aarch64",
     join(dir, "main.sn"), "-o", aPath],
    { encoding: "utf8" });
  assert.equal(builtA.status, 0, builtA.stderr);
  assert.ok(!builtA.stderr.includes("aarch64:"),
    builtA.stderr);
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  const runA = spawnSync(qemu, [aPath],
    { encoding: "utf8" });
  assert.equal(runA.status, 0);
  assert.equal(runA.stdout, "4294967295\n4294967295\n");
});

// present-narrowing (区切り4f): the condition is a
// present/absent witness, never a truth value.
// condition & x | y stands as the ternary form
// because the & fallthrough is exactly where the
// condition stands and the | value-wins fallthrough
// is exactly where the left value stands; a PRESENT
// witness read by JZ narrows every copy of the
// tested value, present part one way and Void the
// other, so the result seat closes Int instead of
// joining the absent !_ back in as Maybe. It stands
// only where witness and narrowed slot are copies
// of one value in a forward-jump stream; a
// re-evaluated expression is a different value, a
// Cell present side states no kind, an ISFN witness
// states kind not presence, and a backward jump
// declines by name. The !x : y / !xs : x void
// detection pattern is the same witness shape at
// the seat level; its syntax is V12 and not decided
// here (present-narrowing-bang-void, named open).
test("direct: present-narrowing fires, values agree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-present-"));
  const shapes: [string, string, string, string][] = [
    ["pattern-and",
      "f: [a b]? b & (b + 40) | 2\nmain: say (f [9 2])\n",
      "f [9 2] == 42\nf [9] == 2\n", "42\n42\n"],
    ["pattern-and-void",
      "f: [a b]? b & (b + 40) | 2\nmain: say (f [9])\n",
      "f [9 2] == 42\nf [9] == 2\n", "2\n2\n"],
    ["ternary-get",
      "f: xs? xs ' 1 & 40 | 2\nmain: say (f [9 8])\n",
      "f [9 8] == 40\nf [9] == 2\n", "40\n40\n"],
    ["guard-row",
      "f: [a b]?\n\tb : b + 40\n\t2\n" +
      "main: say (f [9 2])\n",
      "f [9 2] == 42\nf [9] == 2\n", "42\n42\n"],
    ["or-absent",
      "f: [a b]? b | (b + 40)\nmain: say (f [9])\n",
      "f [9 2] == 2\nf [9] == 40\n", "40\n40\n"],
    ["struct-coproduct",
      "ok: v? [\n\tok: v\n]\nerr: v? [\n\terr: v\n]\n" +
      "handle: [ok err]? ok & (ok + 1) | (err + 2)\n" +
      "pick: xs?\n\txs ' 1 : ok 41\n\terr 40\n" +
      "main: say (handle (pick [0]))\n",
      "handle (ok 41) == 42\nhandle (err 40) == 42\n",
      "42\n42\n"],
  ];
  for (const [tag, sn, st, want] of shapes) {
    const { prog, pins } = entrySrc(sn, st);
    const x = emitX64(prog, pins);
    assert.ok(x.presentNarrowing.length > 0,
      `${tag}: ${x.presentNarrowing}`);
    assert.ok(x.presentNarrowing.some((o) =>
      o.includes("MaybeInt->Int")), `${tag}: ` +
      x.presentNarrowing.join("; "));
    assert.deepEqual(emitAarch64(prog, pins)
      .presentNarrowing, x.presentNarrowing, tag);
    assert.deepEqual(emitLlvm(prog, pins)
      .presentNarrowing, x.presentNarrowing, tag);
    assert.equal(a64Refusals(prog, pins), 0, tag);
    assert.equal(entryRun(dir, tag, prog, pins), want, tag);
    const a = emitAarch64(prog, pins);
    const aPath = join(dir, `${tag}-a64`);
    writeFileSync(aPath, assembleElfAarch64(a.text));
    chmodSync(aPath, 0o755);
    const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
      .find((c) => have(c));
    if (!qemu) continue;
    const runA = spawnSync(qemu, [aPath],
      { encoding: "utf8" });
    assert.equal(runA.status, 0, `${tag} a64 exit`);
    assert.equal(runA.stdout, want, `${tag} a64`);
  }
  // The ternary result seat closes Int: no
  // pin-out-widened stands over the pattern shape.
  const closed = entrySrc(
    "f: [a b]? b & (b + 40) | 2\nmain: say (f [9 2])\n",
    "f [9 2] == 42\nf [9] == 2\n");
  const cx = emitX64(closed.prog, closed.pins);
  assert.equal(cx.maybeIntArith.length, 0,
    cx.maybeIntArith.join("; "));
  assert.ok(!cx.open.some((o) =>
    o.includes("pin-out-widened")), cx.open.join("; "));
  // The struct coproduct: ok present narrows, but ok
  // absent does not state err present -- the key
  // name does not drop, name-tag-exhaustiveness
  // stands (present-narrowing-struct-coproduct).
  const cop = entrySrc(
    "ok: v? [\n\tok: v\n]\nerr: v? [\n\terr: v\n]\n" +
    "handle: [ok err]? ok & (ok + 1) | (err + 2)\n" +
    "pick: xs?\n\txs ' 1 : ok 41\n\terr 40\n" +
    "main: say (handle (pick [0 1]))\n",
    "handle (ok 41) == 42\nhandle (err 40) == 42\n");
  const copx = emitX64(cop.prog, cop.pins);
  assert.ok(copx.open.some((o) =>
    o.includes("name-tag-exhaustiveness")),
    copx.open.join("; "));
  assert.equal(entryRun(dir, "cop-ok", cop.prog,
    cop.pins), "42\n42\n");
  if (!["qemu-aarch64", "qemu-aarch64-static"]
      .some((c) => have(c))) {
    t.skip("qemu-aarch64 not available; assembled only");
  }
});

test("direct: present-narrowing declines stay named", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-present-"));
  // Re-evaluation: two gets are two values, the
  // second present check stands (maybeIntArith).
  const re = entrySrc(
    "f: xs? (xs ' 1) & ((xs ' 1) + 40) | 2\n" +
    "main: say (f [9 2])\n",
    "f [9 2] == 42\nf [9] == 2\n");
  const rex = emitX64(re.prog, re.pins);
  assert.equal(rex.maybeIntArith.length, 1,
    rex.maybeIntArith.join("; "));
  assert.equal(entryRun(dir, "reeval", re.prog,
    re.pins), "42\n42\n");
  // Backward jump: copies of one push site could mix
  // executions, the stream declines by name.
  const back: ForthProgram = {
    defs: new Map(),
    words: [
      ["VOID"], ["DUP"], ["PRESENT"], ["JZ", 6],
      ["LIT", 1], ["JMP", 1],
      ["EMIT"], ["DROP"], ["LIT", 0], ["HALT"],
    ],
  };
  const bx = emitX64(back, new Map());
  assert.ok(bx.open.some((o) =>
    o.includes("present-narrowing-backward-jump")),
    bx.open.join("; "));
  assert.deepEqual(bx.presentNarrowing, []);
  // Cell present side states no kind: PRESENT of
  // open cell stands named, only the absent side
  // narrows (Cell->Void).
  const cell: ForthProgram = {
    defs: new Map([
      ["f", [["PICK", 0], ["SITE"], ["DUP"], ["PRESENT"],
        ["JZ", 9], ["DROP"], ["LIT", 40], ["SITE"],
        ["JMP", 9], ["SLIDE", 1], ["RET"]]],
    ]),
    fns: new Map([["f",
      { arity: 1, captures: 0, kind: "plain" }]]),
    words: [["LIT", 1], ["CALL", "f"], ["EMIT"],
      ["DROP"], ["LIT", 0], ["HALT"]],
  };
  const cellPins = new Map<string, Pin>(
    [["f", { in: ["Cell"], out: ["Cell"] }]]);
  const cellx = emitX64(cell, cellPins);
  assert.ok(cellx.open.some((o) =>
    o.includes("PRESENT of open cell")),
    cellx.open.join("; "));
  assert.ok(cellx.presentNarrowing.some((o) =>
    o.includes("absent Cell->Void")),
    cellx.presentNarrowing.join("; "));
  assert.ok(!cellx.presentNarrowing.some((o) =>
    o.includes("present Cell->")),
    cellx.presentNarrowing.join("; "));
  assert.equal(entryRun(dir, "cell-and", cell,
    cellPins), "40\n");
  // !x : y / !xs : x: the void-detection pattern is
  // not current syntax; the marks decline stays
  // named in emit open, no seat is guessed.
  for (const src of ["f: x y? !x : y\nmain: f 41 2\n",
      "f: xs x? !xs : x\nmain: f [40 2] 7\n"]) {
    const { open: emitOpen } = emitSnir(
      src, new Set(), { preevaluate: false });
    assert.ok(emitOpen.some((o) =>
      o.includes("marks ! outside SNIR subset")),
      emitOpen.join("; "));
  }
});

// cell-kind-narrowing: an ISFN witness states the Fn
// kind uniquely (tag 8) on its JZ fallthrough, so a
// Cell copy rides as Fn there and a MaybeFn copy as
// Fn; the jump side states non-Fn, exact only for
// MaybeFn (Void) -- a Cell copy there is present-or-
// absent non-Fn, which no seat states, and stands by
// name (cell-kind-isfn-nonfn). The PRESENT present
// side states presence, not kind, and keeps Cell
// (present-narrowing-cell-kind). Same copy condition
// and forward-jump condition as present-narrowing.
test("direct: cell-kind-narrowing fires, values agree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-cellkind-"));
  const applyWords: Word[] = [
    ["DUP"], ["DUP"], ["ISFN"], ["JZ", 7], ["LIT", 41],
    ["APPLY", 0], ["JMP", 9], ["DROP"], ["LIT", 7],
    ["SLIDE", 1], ["RET"],
  ];
  const hand = (
    words: Word[], pin: Pin, mainArg: Word,
  ): { prog: ForthProgram; pins: Map<string, Pin> } => ({
    prog: {
      defs: new Map<string, Word[]>([
        ["f", words],
        ["inc", [["LIT", 1], ["ADD"], ["SLIDE", 1],
          ["RET"]]],
      ]),
      fns: new Map([
        ["f", { arity: 1, captures: 0, kind: "plain" }],
        ["inc", { arity: 1, captures: 0, kind: "plain" }],
      ]),
      words: [mainArg, ["CALL", "f"], ["EMIT"], ["DROP"],
        ["LIT", 0], ["HALT"]],
    },
    pins: new Map<string, Pin>([["f", pin]]),
  });
  const shapes: [string, Word[], Pin, Word, string,
    string][] = [
    // Cell copy on the fn side is the APPLY head: the
    // APPLY of open cell open drops, value 42.
    ["isfn-cell-apply", applyWords,
      { in: ["Cell"], out: ["Cell"] },
      ["CLOSURE", "inc:0"], "42\n",
      "fn Cell->Fn"],
    // The non-fn side answers 7 for an Int argument.
    ["isfn-cell-apply-int", applyWords,
      { in: ["Cell"], out: ["Cell"] },
      ["LIT", 2], "7\n", "fn Cell->Fn"],
    // MaybeFn narrows both sides exactly.
    ["isfn-maybefn-apply", applyWords,
      { in: ["MaybeFn"], out: ["Cell"] },
      ["CLOSURE", "inc:0"], "42\n",
      "fn MaybeFn->Fn nonfn MaybeFn->Void"],
  ];
  for (const [tag, words, pin, mainArg, want, rec]
      of shapes) {
    const { prog, pins: hp } = hand(words, pin, mainArg);
    const x = emitX64(prog, hp);
    assert.ok(x.cellKindNarrowing.some((o) =>
      o.includes(rec)), `${tag}: ` +
      x.cellKindNarrowing.join("; "));
    assert.ok(!x.open.some((o) =>
      o.includes("APPLY of open cell")), `${tag}: ` +
      x.open.join("; "));
    assert.deepEqual(emitAarch64(prog, hp)
      .cellKindNarrowing, x.cellKindNarrowing, tag);
    assert.deepEqual(emitLlvm(prog, hp)
      .cellKindNarrowing, x.cellKindNarrowing, tag);
    assert.equal(entryRun(dir, tag, prog, hp), want, tag);
    const a = emitAarch64(prog, hp);
    const aPath = join(dir, `${tag}-a64`);
    writeFileSync(aPath, assembleElfAarch64(a.text));
    chmodSync(aPath, 0o755);
    const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
      .find((c) => have(c));
    if (!qemu) continue;
    const runA = spawnSync(qemu, [aPath],
      { encoding: "utf8" });
    // A64 refusals stand by name where they stand
    // (inc's Cell ADD); where the refused word stands
    // on the executed path the program exits 97 and
    // is not counted as an A64 pass, where it does
    // not the value still agrees.
    if (runA.status === 0) {
      assert.equal(runA.stdout, want, `${tag} a64`);
    } else {
      assert.equal(runA.status, 97, `${tag} a64 refusal`);
      assert.ok(a64Refusals(prog, hp) > 0, tag);
    }
  }
  // Source | form at a Cell entry: the fn side drops
  // the left copy, the non-fn side keeps Cell by name
  // and the PRESENT test there still stands open.
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const imports = new Map([["io",
    readFileSync(join(root, "lib", "io.sn"), "utf8")]]);
  const sn = "io@~\nf: x? x | (x + 40)\n" +
    "main: say (f 2)\n";
  const cellPins = new Map<string, Pin>(
    [["f", { in: ["Cell"], out: ["Cell"] }]]);
  const { prog: orProg } = emitSnir(
    sn, new Set(cellPins.keys()),
    { preevaluate: false, imports });
  const orx = emitX64(orProg, cellPins);
  assert.ok(orx.cellKindNarrowing.some((o) =>
    o.includes("fn Cell->Fn") &&
    o.includes("cell-kind-isfn-nonfn")),
    orx.cellKindNarrowing.join("; "));
  assert.ok(orx.open.some((o) =>
    o.includes("PRESENT of open cell")),
    orx.open.join("; "));
  // The re-read x + 40 on the fn side is Fn beside
  // Int: survival, no consumes-open-cell open.
  assert.ok(!orx.open.some((o) =>
    o.includes("ADD consumes open cell")),
    orx.open.join("; "));
  assert.equal(entryRun(dir, "or-cell-reread", orProg,
    cellPins), "2\n2\n");
  if (!["qemu-aarch64", "qemu-aarch64-static"]
      .some((c) => have(c))) {
    t.skip("qemu-aarch64 not available; assembled only");
  }
});

test("direct: cell-kind-narrowing declines stay named", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-cellkind-"));
  // Non-fn side arithmetic: non-Fn is not one kind,
  // the Cell seat and its open stand.
  const arith: ForthProgram = {
    defs: new Map<string, Word[]>([
      ["f", [["DUP"], ["DUP"], ["ISFN"], ["JZ", 7],
        ["DROP"], ["LIT", 7], ["JMP", 9], ["LIT", 40],
        ["ADD"], ["SLIDE", 1], ["RET"]]],
    ]),
    fns: new Map([["f",
      { arity: 1, captures: 0, kind: "plain" }]]),
    words: [["LIT", 2], ["CALL", "f"], ["EMIT"],
      ["DROP"], ["LIT", 0], ["HALT"]],
  };
  const arithPins = new Map<string, Pin>(
    [["f", { in: ["Cell"], out: ["Cell"] }]]);
  const ax = emitX64(arith, arithPins);
  assert.ok(ax.cellKindNarrowing.some((o) =>
    o.includes("cell-kind-isfn-nonfn")),
    ax.cellKindNarrowing.join("; "));
  assert.ok(ax.open.some((o) =>
    o.includes("ADD consumes open cell")),
    ax.open.join("; "));
  assert.equal(entryRun(dir, "nonfn-arith", arith,
    arithPins), "42\n");
  // Backward jump: copies of one push site could mix
  // executions, the stream declines by name and no
  // kind record stands.
  const back: ForthProgram = {
    defs: new Map(),
    words: [
      ["VOID"], ["DUP"], ["ISFN"], ["JZ", 6],
      ["LIT", 1], ["JMP", 1],
      ["EMIT"], ["DROP"], ["LIT", 0], ["HALT"],
    ],
  };
  const bx = emitX64(back, new Map());
  assert.ok(bx.open.some((o) =>
    o.includes("present-narrowing-backward-jump")),
    bx.open.join("; "));
  assert.deepEqual(bx.cellKindNarrowing, []);
});

// checkfn-capture-claim: a compose stage's claim
// travels through CHECKFN into the closure capture
// and the APPLY of the claim reads the chain in that
// step, so stage candidates join their entries
// instead of escaping unseen. The claim rides the
// closure instance (the shared compose body joins
// every instance's stages and states only the Fn
// kind, named checkfn-capture-claim-shared-body).
test("direct: checkfn-capture-claim fires, values agree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-captureclaim-"));
  // Source compose of two named stages applied at an
  // Int: both stage entries close Int, the answer
  // seat is Int, no escape stands, AArch64 refusals
  // drop with the Cell arithmetic.
  const src = entrySrc(
    "inc: x? x + 1\ndbl: x? x * 2\n" +
    "main: say (inc dbl 40)\n");
  const sx = emitX64(src.prog, src.pins);
  assert.deepEqual(sx.captureClaim, [
    "main: CHECKFN Fn:inc stands",
    "main: CHECKFN Fn:dbl stands",
    "main: CLOSURE capture$compose2 capture " +
      "[Fn:inc, Fn:dbl]",
    "main: APPLY capture$compose2 capture-chain " +
      "[Fn:inc, Fn:dbl] arg Int -> Int",
  ]);
  assert.deepEqual(emitAarch64(src.prog, src.pins)
    .captureClaim, sx.captureClaim);
  assert.deepEqual(emitLlvm(src.prog, src.pins)
    .captureClaim, sx.captureClaim);
  assert.ok(sx.inferredEntry.includes(
    "inc: [Int] -> [Int] (call 0, apply 1)"));
  assert.ok(sx.inferredEntry.includes(
    "dbl: [Int] -> [Int] (call 0, apply 1)"));
  assert.ok(!sx.open.some((o) => o.includes("escape")),
    sx.open.join("; "));
  assert.ok(sx.open.some((o) =>
    o.includes("checkfn-capture-claim-shared-body")),
    sx.open.join("; "));
  assert.equal(a64Refusals(src.prog, src.pins), 0);
  assert.equal(entryRun(dir, "compose-src", src.prog,
    src.pins), "82\n82\n");
  const a = emitAarch64(src.prog, src.pins);
  const aPath = join(dir, "compose-src-a64");
  writeFileSync(aPath, assembleElfAarch64(a.text));
  chmodSync(aPath, 0o755);
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (qemu) {
    const runA = spawnSync(qemu, [aPath],
      { encoding: "utf8" });
    assert.equal(runA.status, 0);
    assert.equal(runA.stdout, "82\n82\n");
  }
  // Bound stage and nested compose: the bound claim
  // and the inner capture claim both travel.
  const bound = entrySrc(
    "add2: x y? x + y\ndbl: x? x * 2\n" +
    "main: say ((add2 40) dbl 1)\n");
  const bx = emitX64(bound.prog, bound.pins);
  assert.ok(bx.captureClaim.includes(
    "main: CHECKFN Fn:add2<Int> stands"));
  assert.ok(bx.inferredEntry.includes(
    "add2: [Int, Int] -> [Int] (call 0, apply 1)"));
  assert.equal(entryRun(dir, "compose-bound",
    bound.prog, bound.pins), "82\n82\n");
  const nested = entrySrc(
    "inc: x? x + 1\ndbl: x? x * 2\ndec: x? x - 1\n" +
    "main: say ((inc dbl) dec 40)\n");
  const nx = emitX64(nested.prog, nested.pins);
  assert.ok(nx.captureClaim.some((o) =>
    o.includes("Fn:capture$compose2<Fn:inc;Fn:dbl>")));
  assert.equal(entryRun(dir, "compose-nested",
    nested.prog, nested.pins), "81\n81\n");
  // Hand-built CHECKFN gates: identity stands, Void
  // drops to the identity claim, a present non-Fn
  // seat answers the void claim; a !_ argument to a
  // compose claim binds nothing and the claim stands
  // for the next application; a !_ stage drops to
  // the identity and the chain seat travels through
  // it.
  const defs = new Map<string, Word[]>([
    ["inc", [["PICK", 0], ["LIT", 1], ["ADD"],
      ["SLIDE", 1], ["RET"]]],
    ["dbl", [["PICK", 0], ["LIT", 2], ["MUL"],
      ["SLIDE", 1], ["RET"]]],
    ["id", [["PICK", 0], ["SLIDE", 1], ["RET"]]],
    ["voidfn", [["VOID"], ["SLIDE", 1], ["RET"]]],
    ["capture$compose2", [["PICK", 2], ["PICK", 1],
      ["APPLY", 2], ["PICK", 2], ["SWAP"],
      ["APPLY", 2], ["SLIDE", 3], ["RET"]]],
  ]);
  const fns = new Map([
    ["inc", { arity: 1, captures: 0, kind: "plain" as const }],
    ["dbl", { arity: 1, captures: 0, kind: "plain" as const }],
    ["id", { arity: 1, captures: 0, kind: "identity" as const }],
    ["voidfn", { arity: 1, captures: 0, kind: "plain" as const }],
    ["capture$compose2",
      { arity: 1, captures: 2, kind: "compose" as const }],
  ]);
  const tail: Word[] = [["EMIT"], ["DROP"],
    ["LIT", 0], ["HALT"]];
  const hand = (words: Word[]): ForthProgram =>
    ({ defs, fns, words });
  const voidStage = hand([
    ["VOID"], ["CHECKFN", "id:voidfn"],
    ["CLOSURE", "inc:0"], ["CHECKFN", "id:voidfn"],
    ["CLOSURE", "capture$compose2:2"],
    ["LIT", 41], ["APPLY", 0], ...tail]);
  const vx = emitX64(voidStage, new Map());
  assert.ok(vx.captureClaim.includes(
    "main: CHECKFN Void -> Fn:id"));
  assert.ok(vx.captureClaim.includes(
    "main: APPLY capture$compose2 capture-chain " +
    "[Fn:id, Fn:inc] arg Int -> Int"));
  assert.equal(entryRun(dir, "void-stage", voidStage,
    new Map()), "42\n");
  const voidArg = hand([
    ["CLOSURE", "inc:0"], ["CHECKFN", "id:voidfn"],
    ["CLOSURE", "dbl:0"], ["CHECKFN", "id:voidfn"],
    ["CLOSURE", "capture$compose2:2"],
    ["VOID"], ["APPLY", 0],
    ["LIT", 40], ["APPLY", 0], ...tail]);
  const ax = emitX64(voidArg, new Map());
  assert.ok(ax.captureClaim.some((o) =>
    o.includes("void-arg, claim stands")));
  assert.equal(entryRun(dir, "void-arg", voidArg,
    new Map()), "82\n");
  const nonFn = hand([
    ["LIT", 7], ["CHECKFN", "id:voidfn"],
    ["LIT", 42], ["APPLY", 0], ...tail]);
  const fx = emitX64(nonFn, new Map());
  assert.ok(fx.captureClaim.includes(
    "main: CHECKFN Int -> Fn:voidfn"));
  assert.ok(fx.inferredEntry.includes(
    "voidfn: [Int] -> [Void] (call 0, apply 1)"));
  assert.equal(entryRun(dir, "nonfn-stage", nonFn,
    new Map()), "");
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
  }
});

test("direct: checkfn-capture-claim declines stay named", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-captureclaim-"));
  // Compose claim returned at the frame edge: the
  // RET escapes every stage identity it carries,
  // entry seats ride Cell, the answer still closes.
  const returned = entrySrc(
    "inc: x? x + 1\ndbl: x? x * 2\nmk: inc dbl\n" +
    "main: say (mk 40)\n");
  const rx = emitX64(returned.prog, returned.pins);
  assert.ok(rx.open.some((o) =>
    o.includes("def inc entry-inference-escape")),
    rx.open.join("; "));
  assert.ok(rx.open.some((o) =>
    o.includes("def dbl entry-inference-escape")),
    rx.open.join("; "));
  assert.equal(entryRun(dir, "returned", returned.prog,
    returned.pins), "82\n82\n");
  // Two compose claims joined at a branch: the bound
  // rows join to the plain Fn kind and the stage
  // identities escape at the join; the chain then
  // states no stage and answers Cell.
  const defs = new Map<string, Word[]>([
    ["inc", [["PICK", 0], ["LIT", 1], ["ADD"],
      ["SLIDE", 1], ["RET"]]],
    ["dbl", [["PICK", 0], ["LIT", 2], ["MUL"],
      ["SLIDE", 1], ["RET"]]],
    ["id", [["PICK", 0], ["SLIDE", 1], ["RET"]]],
    ["voidfn", [["VOID"], ["SLIDE", 1], ["RET"]]],
    ["capture$compose2", [["PICK", 2], ["PICK", 1],
      ["APPLY", 2], ["PICK", 2], ["SWAP"],
      ["APPLY", 2], ["SLIDE", 3], ["RET"]]],
  ]);
  const fns = new Map([
    ["inc", { arity: 1, captures: 0, kind: "plain" as const }],
    ["dbl", { arity: 1, captures: 0, kind: "plain" as const }],
    ["id", { arity: 1, captures: 0, kind: "identity" as const }],
    ["voidfn", { arity: 1, captures: 0, kind: "plain" as const }],
    ["capture$compose2",
      { arity: 1, captures: 2, kind: "compose" as const }],
  ]);
  const joined: ForthProgram = {
    defs, fns,
    words: [
      ["LIT", 1], ["JZ", 8],
      ["CLOSURE", "inc:0"], ["CHECKFN", "id:voidfn"],
      ["CLOSURE", "dbl:0"], ["CHECKFN", "id:voidfn"],
      ["CLOSURE", "capture$compose2:2"], ["JMP", 13],
      ["CLOSURE", "dbl:0"], ["CHECKFN", "id:voidfn"],
      ["CLOSURE", "inc:0"], ["CHECKFN", "id:voidfn"],
      ["CLOSURE", "capture$compose2:2"],
      ["LIT", 40], ["APPLY", 0],
      ["EMIT"], ["DROP"], ["LIT", 0], ["HALT"],
    ],
  };
  const jx = emitX64(joined, new Map());
  assert.ok(jx.captureClaim.includes(
    "main: APPLY capture$compose2 capture-chain " +
    "[Fn, Fn] arg Int -> Cell"), jx.captureClaim.join("; "));
  assert.ok(jx.open.some((o) =>
    o.includes("def inc entry-inference-escape")),
    jx.open.join("; "));
  assert.equal(entryRun(dir, "joined", joined,
    new Map()), "82\n");
  // Cell stage seat at CHECKFN: only the Fn kind
  // stands, the substituted definitions escape by
  // name (checkfn-capture-claim-unstated), and the
  // chain answers Cell. The stage value is the
  // identity closure handed through a Cell pin mouth.
  const cellStage: ForthProgram = {
    defs: new Map<string, Word[]>([
      ...defs,
      ["g", [["PICK", 0], ["CHECKFN", "id:voidfn"],
        ["CLOSURE", "inc:0"], ["CHECKFN", "id:voidfn"],
        ["CLOSURE", "capture$compose2:2"],
        ["LIT", 40], ["APPLY", 0], ["SLIDE", 1],
        ["RET"]]],
    ]),
    fns: new Map([
      ...fns,
      ["g", { arity: 1, captures: 0, kind: "plain" as const }],
    ]),
    words: [["CLOSURE", "inc:0"], ["CALL", "g"],
      ["EMIT"], ["DROP"], ["LIT", 0], ["HALT"]],
  };
  const cellPins = new Map<string, Pin>(
    [["g", { in: ["Cell"], out: ["Cell"] }]]);
  const cx = emitX64(cellStage, cellPins);
  assert.ok(cx.captureClaim.some((o) =>
    o.includes("CHECKFN Cell -> Fn " +
      "(checkfn-capture-claim-unstated)")),
    cx.captureClaim.join("; "));
  assert.ok(cx.open.some((o) =>
    o.includes("def voidfn entry-inference-escape")),
    cx.open.join("; "));
  assert.equal(entryRun(dir, "cell-stage", cellStage,
    cellPins), "42\n");
});

test("direct: present-narrowing through the --direct driver", (t) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const driver = join(root, "bin", "sign.mjs");
  const dir = mkdtempSync(join(tmpdir(), "sign-present-driver-"));
  writeFileSync(join(dir, "main.sn"),
    "io@~\nf: [a b]? b & (b + 40) | 2\n" +
    "main: say (f [9])\n");
  writeFileSync(join(dir, "main.st"),
    "f [9 2] == 42\nf [9] == 2\n");
  const progPath = join(dir, "prog");
  const built = spawnSync("node",
    [driver, "--direct", join(dir, "main.sn"),
     "-o", progPath], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const run = spawnSync(progPath, [], { encoding: "utf8" });
  assert.equal(run.status, 0);
  assert.equal(run.stdout, "2\n2\n");
  const aPath = join(dir, "prog-a64");
  const builtA = spawnSync("node",
    [driver, "--direct", "--target", "aarch64",
     join(dir, "main.sn"), "-o", aPath],
    { encoding: "utf8" });
  assert.equal(builtA.status, 0, builtA.stderr);
  assert.ok(!builtA.stderr.includes("aarch64:"),
    builtA.stderr);
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (!qemu) {
    t.skip("qemu-aarch64 not available; assembled only");
    return;
  }
  const runA = spawnSync(qemu, [aPath],
    { encoding: "utf8" });
  assert.equal(runA.status, 0);
  assert.equal(runA.stdout, "2\n2\n");
});

// cell-join-guard: the entry join that lands on Cell
// keeps its name, but a Cell mouth whose candidate
// rows carry a scalar side -- one scalar kind, its
// Maybe, or Void beside Cell or beside a conflicting
// kind -- is determined uniquely by the mouth tag, so
// the guard plus absent-side clone stands for the
// join itself. The bundle collision is mostly
// cell-only (every candidate Cell, the upstream Cell
// chain); that and the deep claim joins decline by
// name in the cell-join line, the widened entry
// standing so the answer still closes.
test("direct: cell-join-guard fires, values agree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-celljoin-"));
  // [tag, source, st, guard record, stdout] -- say
  // prints twice (the value and the main result).
  const shapes: [string, string, string, string,
    string][] = [
    // Typed conflict, Int side: the Str tag rides
    // the clone and answers the survival !_.
    ["int-str",
      "f: x? x + 1\nmain: say ((f 41) + (f `a`))\n",
      "", "f: guard mouth0:1=Int", "42\n42\n"],
    ["int-str-only",
      "f: x? x + 1\nmain: say (f `a`)\n",
      "f 41 == 42\n", "f: guard mouth0:1=Int", ""],
    // Int/Float and Int/Char conflicts: one scalar
    // side typed, the other kind on the clone.
    ["int-float",
      "f: x? x + 1\nmain: say ((f 41) + (f 1.5))\n",
      "", "f: guard mouth0:1=Int",
      "44.500000\n44.500000\n"],
    ["int-char",
      "f: x? x + 1\nmain: say ((f 41) + (f 0u61))\n",
      "", "f: guard mouth0:1=Int", "\u008c\n\u008c\n"],
    // Cell candidate beside Int (h's mouth is Cell):
    // the Int tag is the whole seat proof.
    ["cell-plus-int",
      "f: x? x + 1\nh: y? f y\n" +
      "main: say ((f 41) + (h `a`) + (h 1))\n",
      "", "f: guard mouth0:1=Int", "44\n44\n"],
    // Pin Int beside a Str candidate: the guard
    // replaces the deep-seat decline, pin-entry-
    // widened stands, no entry-guard-clone decline.
    ["pin-int-str",
      "f: x? x + 1\nmain: say ((f 41) + (f `a`))\n",
      "f 41 == 42\nf 1 == 2\n", "f: guard mouth0:1=Int",
      "42\n42\n"],
    // Two mouths, both scalar sides checked.
    ["two-mouth",
      "f: x y? x + y\nmain: say ((f 40 2) + (f `a` `b`))\n",
      "", "f: guard mouth0:1=Int mouth1:1=Int",
      "42\n42\n"],
    // Self recursion through the guard: each entry
    // re-reads the tag, the Str entry rides the clone.
    ["self-mixed",
      "cd: n?\n\tn = 0: 0\n\tcd (n - 1)\n" +
      "main: say ((cd 5) + (cd `a`))\n",
      "", "cd: guard mouth0:1=Int", "0\n0\n"],
    // Float side: present typed Float, the AArch64
    // Float refusal stands named, the clone MUL
    // rides arith_cell.
    ["float-str",
      "f: x? x * 5.0\nmain: say ((f 1.5) + (f `a`))\n",
      "f 1.0 == 5.0\nf 2.0 == 10.0\n",
      "f: guard mouth0:3=Float", "7.500000\n7.500000\n"],
  ];
  for (const [tag, sn, st, record, want] of shapes) {
    const { prog, pins } = entrySrc(sn, st);
    const x = emitX64(prog, pins);
    assert.ok(x.cellJoinGuard.some((o) =>
      o.startsWith(record)), `${tag}: ${x.cellJoinGuard}`);
    assert.ok(x.open.some((o) =>
      o.includes("entry-inference-cell-join, mouth " +
        "guard plus absent-side clone stands")),
      `${tag}: ${x.open.join("; ")}`);
    assert.ok(!x.open.some((o) =>
      o.includes("entry-guard-clone-deep-seat")),
      `${tag}: ${x.open.join("; ")}`);
    assert.deepEqual(emitAarch64(prog, pins).cellJoinGuard,
      x.cellJoinGuard, tag);
    assert.deepEqual(emitLlvm(prog, pins).cellJoinGuard,
      x.cellJoinGuard, tag);
    assert.deepEqual(emitLlvm(prog, pins).open, x.open, tag);
    assert.equal(entryRun(dir, tag, prog, pins), want, tag);
    const a = emitAarch64(prog, pins);
    const aPath = join(dir, `${tag}-a64`);
    writeFileSync(aPath, assembleElfAarch64(a.text));
    chmodSync(aPath, 0o755);
    const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
      .find((c) => have(c));
    // Where a Cell/Float refusal stands (main's own
    // Cell arithmetic, the present Float seat), the
    // assembled program refuses by name at runtime;
    // only the refusal-free shapes run here.
    if (!qemu || a64Refusals(prog, pins) > 0) continue;
    const runA = spawnSync(qemu, [aPath],
      { encoding: "utf8" });
    assert.equal(runA.status, 0, `${tag} a64 exit`);
    assert.equal(runA.stdout, want, `${tag} a64`);
  }
  // MaybeInt side by hand: CALL rows Int, Str and a
  // MaybeInt division row join to Cell; tags 1/0
  // enter the MaybeInt present side (the !_ row
  // answers the survival 1), the Str tag the clone.
  const maybeProg: ForthProgram = {
    defs: new Map([["f", [[ "PICK", 0], maybeLit(1),
      ["ADD"], ["SLIDE", 1], ["RET"]]]]),
    fns: new Map([["f",
      { arity: 1, captures: 0, kind: "plain" as const }]]),
    words: [
      maybeLit(41), ["CALL", "f"],
      ["CLIT", 97], ["STRMAKE", 1], ["CALL", "f"], ["ADD"],
      maybeLit(10), maybeLit(0), ["DIV"], ["CALL", "f"],
      ["ADD"], ...maybePrint,
    ],
  };
  const mx = emitX64(maybeProg, new Map());
  assert.ok(mx.cellJoinGuard.some((o) =>
    o.startsWith("f: guard mouth0:1/0=MaybeInt")),
    mx.cellJoinGuard.join("; "));
  assert.equal(entryRun(dir, "maybeint-side", maybeProg,
    new Map()), "43\n");
  // Void-only side by hand: a Cell row (g's mouth)
  // beside a Void row; tag 0 alone enters the Void
  // present side, every other tag the clone.
  const voidProg: ForthProgram = {
    defs: new Map([
      ["f", [["PICK", 0], maybeLit(1), ["ADD"],
        ["SLIDE", 1], ["RET"]]],
      ["g", [["PICK", 0], ["CALL", "f"], ["SLIDE", 1],
        ["RET"]]],
    ]),
    fns: new Map([
      ["f", { arity: 1, captures: 0, kind: "plain" as const }],
      ["g", { arity: 1, captures: 0, kind: "plain" as const }],
    ]),
    words: [
      ["VOID"], ["CALL", "f"],
      ["CLIT", 97], ["STRMAKE", 1], ["CALL", "g"], ["ADD"],
      maybeLit(41), ["CALL", "g"], ["ADD"], ...maybePrint,
    ],
  };
  const vx = emitX64(voidProg, new Map());
  assert.ok(vx.cellJoinGuard.some((o) =>
    o.startsWith("f: guard mouth0:0=Void")),
    vx.cellJoinGuard.join("; "));
  assert.equal(entryRun(dir, "void-side", voidProg,
    new Map()), "43\n");
  if (!["qemu-aarch64", "qemu-aarch64-static"]
      .some((c) => have(c))) {
    t.skip("qemu-aarch64 not available; assembled only");
  }
});

test("direct: cell-join-guard declines stay named", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-celljoin-"));
  // [tag, source, st, named decline, stdout]
  const shapes: [string, string, string, string,
    string][] = [
    // Cell-only: every candidate is Cell (the
    // upstream chain), no kind is stated anywhere.
    ["cell-only",
      "f: x? x + 1\nh: y? f y\n" +
      "main: say ((h `a`) + (h 1))\n",
      "", "cell-join-guard-cell-only", "2\n2\n"],
    // Deep join: vessel element seats disagree, the
    // mouth tag (list) does not state the element.
    ["vessel-deep",
      "f: xs? [+] xs\n" +
      "main: say ((f [40 2]) + (f [`a` `b`]))\n",
      "", "cell-join-guard-conflict-deep", "42\n42\n"],
    // Product factor conflict: same tag both sides.
    ["product-deep",
      "f: [a b]? a + 1\n" +
      "main: say ((f [41 1]) + (f [`a` 1]))\n",
      "", "cell-join-guard-cell-deep-join", "42\n42\n"],
    // Scalar side stands but the body gains no typed
    // word: no clone is emitted for nothing.
    ["no-gain",
      "f: x? 42\nmain: say ((f 1) + (f `a`))\n",
      "", "cell-join-guard-no-typed-gain", "84\n84\n"],
  ];
  for (const [tag, sn, st, named, want] of shapes) {
    const { prog, pins } = entrySrc(sn, st);
    const x = emitX64(prog, pins);
    assert.deepEqual(x.cellJoinGuard, [], tag);
    assert.ok(x.open.some((o) => o.includes(named)),
      `${tag}: ${x.open.join("; ")}`);
    assert.equal(entryRun(dir, tag, prog, pins), want, tag);
  }
});

// typed-register-notag (opt-six #2, 2026-12-31): a
// typed result lodged in a slot whose tag the seat
// already proves stands with no tag store -- the left
// Int slot of typed arithmetic/comparison, the present
// branch of MaybeInt arithmetic and DIV/MOD (the tag
// read just proved tag 1 standing, the !_ -right
// survival branch likewise), the finite branch of
// typed Float ADD/SUB/MUL (tag 3 standing; the
// non-finite branch still writes the void cell), and
// typed NEG in place. The cell in memory is the cell
// the rewrite would have left, so a downstream Cell
// reader (EMIT here, PRESENT, an entry guard, an
// escape) reads the same tag; only the redundant
// store is gone. Declines keep the store and stay
// named in the EmitResult record comment: fresh slot
// (LIT), copy (DUP/PICK/SWAP/SLIDE), tag change
// (Float comparison answering Int, PRESENT, void
// writes), helper-lodged results, and the LLVM route
// (typed-register-notag-llvm, record empty there).
test("direct: typed-register-notag fires, values agree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-notag-"));
  const print: Word[] = [["EMIT"], ["DROP"], ["LIT", 0],
    ["HALT"]];
  // [tag, words, notag record, stdout]
  const shapes: [string, Word[], string[], string][] = [
    ["int-chain",
      [["LIT", 40], ["LIT", 1], ["ADD"], ["LIT", 1],
        ["ADD"], ...print],
      ["main: ADD", "main: ADD"], "42\n"],
    ["int-cmp",
      [["LIT", 3], ["LIT", 4], ["LT"], ["LIT", 41],
        ["ADD"], ...print],
      ["main: LT", "main: ADD"], "42\n"],
    ["neg", [["LIT", -42], ["NEG"], ...print],
      ["main: NEG"], "42\n"],
    // MaybeInt beside present Int: the present branch
    // and the survival branch both stand on tag 1
    // already in the left slot.
    ["maybe-present",
      [["LIT", 7], ["LIT", 1], ["DIV"], ["LIT", 35],
        ["ADD"], ...print],
      ["main: DIV", "main: ADD"], "42\n"],
    ["maybe-void-right",
      [["LIT", 42], ["LIT", 7], ["LIT", 0], ["DIV"],
        ["ADD"], ...print],
      ["main: DIV", "main: ADD"], "42\n"],
    ["maybe-void-left",
      [["LIT", 7], ["LIT", 0], ["DIV"], ["LIT", 42],
        ["ADD"], ...print],
      ["main: DIV", "main: ADD"], "42\n"],
    ["div-present",
      [["LIT", 84], ["LIT", 2], ["DIV"], ...print],
      ["main: DIV"], "42\n"],
    // The void branch still writes tag 0: PRESENT of
    // the !_ answer is 0, never the standing tag 1.
    ["div-void-present",
      [["LIT", 84], ["LIT", 0], ["DIV"], ["PRESENT"],
        ...print],
      ["main: DIV"], "0\n"],
    ["div-maybe-right-void",
      [["LIT", 42], ["LIT", 7], ["LIT", 0], ["DIV"],
        ["DIV"], ...print],
      ["main: DIV", "main: DIV"], "42\n"],
    ["float-add",
      [["FLIT", 1.5], ["FLIT", 2.25], ["ADD"], ...print],
      ["main: ADD"], "3.750000\n"],
    ["float-nonfinite-present",
      [["FLIT", 1e308], ["FLIT", 1e308], ["ADD"],
        ["PRESENT"], ...print],
      ["main: ADD"], "0\n"],
    // Tag change decline: the Float comparison answers
    // Int in a Float slot, so its tag store stands;
    // only the downstream Int ADD fires.
    ["float-cmp-tag-change",
      [["FLIT", 1.5], ["FLIT", 2.5], ["LT"], ["LIT", 41],
        ["ADD"], ...print],
      ["main: ADD"], "42\n"],
    // Fresh-slot decline: a bare LIT keeps its tag
    // store (the stale tag under a fresh slot is
    // unproven), record empty.
    ["lit-fresh-slot", [["LIT", 42], ...print], [],
      "42\n"],
    // Copy decline with escape: DUP copies the cell
    // (tag included) and the second ADD reads it.
    ["dup-copy",
      [["LIT", 21], ["LIT", 21], ["ADD"], ["DUP"],
        ["ADD"], ...print],
      ["main: ADD", "main: ADD"], "84\n"],
  ];
  for (const [tag, words, notag, want] of shapes) {
    const prog: ForthProgram = { defs: new Map(), words };
    const x = emitX64(prog, new Map());
    assert.deepEqual(x.typedRegisterNotag, notag, tag);
    assert.deepEqual(x.open, [], tag);
    assert.equal(entryRun(dir, tag, prog, new Map()),
      want, tag);
    // AArch64 fires on the same seats (float-seat
    // included) and assembles; RISC-V fires on the
    // Int seats and refuses the Float FP word by name
    // (float-seat-riscv-no-fd; a downstream Int word
    // still fires, float-cmp). Execution unconfirmed
    // without qemu.
    const a = emitAarch64(prog, new Map());
    assembleElfAarch64(a.text);
    const r = emitRiscv64(prog, new Map());
    assembleElfRiscv64(r.text);
    assert.deepEqual(a.typedRegisterNotag, notag,
      `${tag} a64`);
    assert.equal(a64Refusals(prog, new Map()), 0, tag);
    if (!tag.startsWith("float-")) {
      assert.deepEqual(r.typedRegisterNotag, notag,
        `${tag} riscv`);
    } else {
      assert.deepEqual(r.typedRegisterNotag,
        tag === "float-cmp-tag-change" ? ["main: ADD"]
          : [], tag);
      assert.ok(r.open.some((o) =>
        o.includes("Float seat named-open")), tag);
    }
    // LLVM comparison route: named open, record empty.
    assert.deepEqual(
      emitLlvm(prog, new Map()).typedRegisterNotag, [],
      `${tag} llvm`);
  }
  // Source shape through the pin/entry seat: the
  // definition body's typed chain fires under its own
  // stream name, the answer is the interpreter's.
  const src = entrySrc(
    "f: x? ((x + 1) * 2) - 2\nmain: say (f 20)\n",
    "f 20 = 40\nf 1 = 2\n");
  const sx = emitX64(src.prog, src.pins);
  assert.ok(sx.typedRegisterNotag.includes("f: ADD"),
    sx.typedRegisterNotag.join("; "));
  assert.ok(sx.typedRegisterNotag.includes("f: MUL"),
    sx.typedRegisterNotag.join("; "));
  assert.ok(sx.typedRegisterNotag.includes("f: SUB"),
    sx.typedRegisterNotag.join("; "));
  assert.equal(entryRun(dir, "src-f", src.prog, src.pins),
    "40\n40\n");
  if (!["qemu-aarch64", "qemu-aarch64-static"]
      .some((c) => have(c))) {
    t.skip("qemu-aarch64 not available; AArch64/RISC-V " +
      "assembled only, execution unconfirmed");
  }
});

// float-seat (opt-six #5, 2026-12-31): the Float /
// MaybeFloat seat closes. A Float slot carries tag 3
// with a finite f64 payload, a MaybeFloat slot tag 0
// (!_ ) or tag 3 finite, nothing else; the seat is
// spent at binary arithmetic / comparison / DIV / MOD
// with a Float side over numeric seats (Int/Char join
// by value), NEG, a known-!_ side beside Float, JZ
// (never an Int zero, 0.0 included: drop only),
// XORVAL, and the +,-,*,/ fold over a present
// [Float ~Float] vessel or Float product/cons claim.
// Maybe sides read the tag inline: arithmetic beside
// !_ answers the surviving cell as it stands (kind
// unchanged), a comparison beside !_ answers !_.
// A non-finite result or a zero divisor answers !_,
// never a silent infinity/NaN; = is by value across
// numeric kinds, == kind-strict (2.0 == 2 is 0).
// Result seats: arithmetic MaybeFloat (Cell by name,
// float-seat-mixed-survival-result, where the
// survival cell can stand Int/Char), comparison Int /
// MaybeInt, fold MaybeFloat (exact-0 Void), NEG keeps
// its seat. x64 lowers every site inline (MOD exact
// fprem); AArch64 likewise except binary MOD rides
// arith_cell (float-seat-aarch64-mod-helper, no
// record there); RISC-V lowers the integer-shaped
// sites (NEG sign flip, JZ, XORVAL, known-!_
// survival) and refuses the FP sites by name
// (float-seat-riscv-no-fd, no F/D); LLVM records
// only present Float/Float ADD/SUB/MUL/LT/LE/EQ/DEQ
// on its payload helpers, the rest keep arith_cell
// (float-seat-llvm-helper). Declines stay named:
// typed-foldop-float-mod / -compare,
// foldop-input-maybe, distributive-float.
test("direct: float-seat fires, values agree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-float-seat-"));
  const F = (n: number): Word => ["FLIT", n];
  const L = (n: number): Word => ["LIT", n];
  const C = (n: number): Word => ["CLIT", n];
  const print: Word[] = [["EMIT"], ["DROP"], L(0), ["HALT"]];
  const pprint: Word[] = [["PRESENT"], ...print];
  // [tag, words, stdout, floatSeat counts x64/a64/
  //  riscv/llvm, named open or ""]
  const shapes: [string, Word[], string,
    [number, number, number, number], string][] = [
    ["add", [F(1.5), F(2.25), ["ADD"], ...print],
      "3.750000\n", [1, 1, 0, 1], ""],
    ["nonfinite-survival",
      [F(1e308), F(1e308), ["ADD"], F(5), ["ADD"], ...print],
      "5.000000\n", [2, 2, 0, 1], ""],
    ["div", [F(7), F(2), ["DIV"], ...print],
      "3.500000\n", [1, 1, 0, 0], ""],
    ["div0-survival",
      [F(7), F(0), ["DIV"], F(3), ["ADD"], ...print],
      "3.000000\n", [2, 2, 0, 0], ""],
    ["mod", [F(-7.5), F(2), ["MOD"], ...print],
      "-1.500000\n", [1, 0, 0, 0], ""],
    ["mod0-survival",
      [F(7), F(0), ["MOD"], F(3), ["ADD"], ...print],
      "3.000000\n", [2, 1, 0, 0], ""],
    ["lt", [F(1.5), F(2.5), ["LT"], ...print],
      "1\n", [1, 1, 0, 1], ""],
    ["eq-mixed", [F(2), L(2), ["EQ"], ...print],
      "1\n", [1, 1, 0, 0], ""],
    ["deq-mixed", [F(2), L(2), ["DEQ"], ...print],
      "0\n", [1, 1, 0, 0], ""],
    ["deq-float", [F(2), F(2), ["DEQ"], ...print],
      "1\n", [1, 1, 0, 1], ""],
    ["int-float", [L(2), F(0.5), ["ADD"], ...print],
      "2.500000\n", [1, 1, 0, 0], ""],
    ["char-float", [C(65), F(0.5), ["ADD"], ...print],
      "65.500000\n", [1, 1, 0, 0], ""],
    ["maybe-cmp-void",
      [F(1e308), F(1e308), ["ADD"], F(1), ["LT"], ...pprint],
      "0\n", [2, 2, 0, 1], ""],
    // Mixed survival: the Int cell stands as Int
    // (prints 5, never 5.000000); the result seat is
    // Cell by name, the lowering still typed.
    ["mixed-survival",
      [F(1e308), F(1e308), ["ADD"], L(5), ["ADD"], ...print],
      "5\n", [2, 2, 0, 1],
      "float-seat-mixed-survival-result"],
    ["mixed-survival-left",
      [L(5), F(1e308), F(1e308), ["ADD"], ["ADD"], ...print],
      "5\n", [2, 2, 0, 1],
      "float-seat-mixed-survival-result"],
    ["neg", [F(1.5), ["NEG"], ...print],
      "-1.500000\n", [1, 1, 1, 0], ""],
    ["neg-maybe-void",
      [F(1e308), F(1e308), ["ADD"], ["NEG"], ...pprint],
      "0\n", [2, 2, 1, 1], ""],
    ["fold-add",
      [F(1.5), F(2.5), ["LIST", 2], ["FOLDOP", 0], ...print],
      "4.000000\n", [1, 1, 0, 0], ""],
    // Fold survival across the non-finite step: the
    // accumulator !_ lets the next element stand.
    ["fold-survival",
      [F(1e308), F(1e308), F(5), ["LIST", 3],
        ["FOLDOP", 0], ...print],
      "5.000000\n", [1, 1, 0, 0], ""],
    ["fold-div-survival",
      [F(8), F(0), F(2), ["LIST", 3], ["FOLDOP", 3],
        ...print],
      "2.000000\n", [1, 1, 0, 0], ""],
    ["jz-zero", [F(0), ["JZ", 3], L(7), ...print],
      "7\n", [1, 1, 1, 0], ""],
    ["xor-void", [F(1.5), ["VOID"], ["XORVAL"], ...print],
      "1.500000\n", [1, 1, 1, 0], ""],
    ["xor-both", [F(1.5), F(2.5), ["XORVAL"], ...pprint],
      "0\n", [1, 1, 1, 0], ""],
    ["void-add", [["VOID"], F(1.5), ["ADD"], ...print],
      "1.500000\n", [1, 1, 1, 0], ""],
    ["void-cmp", [["VOID"], F(1.5), ["LT"], ...pprint],
      "0\n", [1, 1, 1, 0], ""],
  ];
  for (const [tag, words, want, counts, named] of shapes) {
    const prog: ForthProgram = { defs: new Map(), words };
    const x = emitX64(prog, new Map());
    const a = emitAarch64(prog, new Map());
    const r = emitRiscv64(prog, new Map());
    const ll = emitLlvm(prog, new Map());
    assert.deepEqual(
      [x.floatSeat.length, a.floatSeat.length,
        r.floatSeat.length, ll.floatSeat.length],
      counts, tag);
    if (named) {
      assert.ok(x.open.some((o) => o.includes(named)),
        `${tag}: ${x.open.join("; ")}`);
    } else {
      assert.ok(!x.open.some((o) => /float/u.test(o)),
        `${tag}: ${x.open.join("; ")}`);
    }
    assert.equal(a64Refusals(prog, new Map()), 0, tag);
    assembleElfAarch64(a.text);
    assembleElfRiscv64(r.text);
    assert.equal(entryRun(dir, tag, prog, new Map()),
      want, tag);
    // LLVM values agree through clang where present;
    // the record above is the helper-seat claim.
    if (have("clang")) {
      const llPath = join(dir, `${tag}.ll`);
      const lPath = join(dir, `${tag}-llvm`);
      writeFileSync(llPath, ll.text);
      const cc = spawnSync("clang",
        ["-O2", llPath, "-o", lPath, "-lm"],
        { encoding: "utf8" });
      assert.equal(cc.status, 0, `${tag} clang: ${cc.stderr}`);
      const runL = spawnSync(lPath, [], { encoding: "utf8" });
      assert.equal(runL.stdout, want, `${tag} llvm`);
    }
  }
  // Pin mouths: Float and MaybeFloat entries fire in
  // the body; the st pin vocabulary reads Maybe<Float>
  // at the MaybeFloat seat (and [Float ~Float] at the
  // vessel seat), never a Cell mouth.
  const pinOf = (seat: string) => snirPinsFromSt([{
    name: "f", seat, mouths: [], arity: 1, tests: [],
    covered: true, branchesClosed: true,
    conflicted: false, failingTest: false,
    asserted: true, openReasons: [], sourceHash: "x",
  }]);
  assert.deepEqual(
    pinOf("Maybe<Float> -> Maybe<Float>").pins.get("f"),
    { in: ["MaybeFloat"], out: ["MaybeFloat"] });
  assert.deepEqual(
    pinOf("[Float ~Float] -> Maybe<Float>").pins.get("f"),
    { in: ["[Float ~Float]"], out: ["MaybeFloat"] });
  for (const inn of ["Float", "MaybeFloat"] as const) {
    const prog: ForthProgram = {
      defs: new Map([["f", [F(2.5), ["ADD"], ["RET"]]]]),
      words: [F(1.5), ["CALL", "f"], ...print],
    };
    const pins = new Map<string, Pin>(
      [["f", { in: [inn], out: ["MaybeFloat"] }]]);
    assert.deepEqual(emitX64(prog, pins).floatSeat,
      ["f: ADD"], inn);
    assert.equal(entryRun(dir, `pin-${inn}`, prog, pins),
      "4.000000\n", inn);
  }
  // Fold claims: vessel, product and cons mouths all
  // fire the typed Float loop.
  for (const inn of ["[Float ~Float]", "[Float Float]",
    "[Float ~[Float ~Float]]"] as const) {
    const prog: ForthProgram = {
      defs: new Map([["f", [["PICK", 0], ["FOLDOP", 0],
        ["SLIDE", 1], ["RET"]]]]),
      words: [F(1.5), F(2.5), ["LIST", 2], ["CALL", "f"],
        ...print],
    };
    const pins = new Map<string, Pin>(
      [["f", { in: [inn], out: ["MaybeFloat"] }]]);
    assert.deepEqual(emitX64(prog, pins).floatSeat,
      ["f: FOLDOP"], inn);
    assert.deepEqual(emitAarch64(prog, pins).floatSeat,
      ["f: FOLDOP"], inn);
    assert.equal(entryRun(dir, `fold-${inn}`, prog, pins),
      "4.000000\n", inn);
  }
  // Source shape: the pin mouth is Float, the DIV and
  // the MaybeFloat ADD fire, the answer is the
  // interpreter's.
  const src = entrySrc(
    "f: x? (x / 2.0) + 1.0\nmain: say (f 7.0)\n",
    "f 7.0 == 4.5\nf 9.0 == 5.5\n");
  assert.deepEqual(emitX64(src.prog, src.pins).floatSeat,
    ["f: DIV", "f: ADD"]);
  assert.equal(entryRun(dir, "src-float", src.prog, src.pins),
    "4.500000\n4.500000\n");
  if (!["qemu-aarch64", "qemu-aarch64-static"]
      .some((c) => have(c))) {
    t.skip("qemu-aarch64 not available; AArch64/RISC-V " +
      "assembled only, execution unconfirmed");
  }
});

// loop-vessel-return (opt-six #1, 2026-12-31): a loop
// accumulator born inside its helper, capacity known at
// entry, never escaping or aliasing during the loop, is
// written in place turn by turn and finished in place
// (rowfinish_owned_cell) instead of list_append
// allocating and copying it every turn. It fires at
// MAPAPPLY (capacity = item count), PRODUCT's many path
// (capacity = factor count), and ROWSTEP's open-mouth
// rest rebuild (capacity = acc length - 1, the applied
// result's append still copying once). The input vessel,
// the fn cell, and a partial application's bound row
// (definition is cloning) are never written. A walk's
// view advanced in place would change its aliases
// (loop-vessel-return-view-alias), a stream row chain's
// confinement is no seat claim yet
// (loop-vessel-return-row-chain-confinement), and
// RISC-V refuses the three words in the fn bundle
// (record empty there). AArch64/RISC-V assemble only
// where qemu is absent, execution unconfirmed.
test("direct: loop-vessel-return fires, values agree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-loop-vessel-"));
  const L = (n: number): Word => ["LIT", n];
  const clo = (n: string): Word => ["CLOSURE", `${n}:0`];
  const list = (...ns: number[]): Word[] =>
    [...ns.map(L), ["LIST", ns.length]];
  const print: Word[] = [["EMIT"], ["DROP"], L(0), ["HALT"]];
  const pprint: Word[] = [["PRESENT"], ...print];
  const partial = (n: string, bound: number): Word[] =>
    [clo(n), L(bound), ["APPLY", 0]];
  const defs = new Map<string, Word[]>([
    ["inc", [L(1), ["LIST", 2], ["FOLDOP", 0], ["RET"]]],
    ["voidFn", [["DROP"], ["VOID"], ["RET"]]],
    ["add2", [["LIST", 2], ["FOLDOP", 0], ["RET"]]],
    ["void2", [["DROP"], ["DROP"], ["VOID"], ["RET"]]],
    // cond: 0 answers the open add2 partial, else 7 --
    // the owned finish drops the open mouth beside the
    // value, and keeps both where no value stands.
    ["cond", [["DUP"], L(0), ["EQ"], ["JZ", 7], ["DROP"],
      clo("add2"), ["RET"], ["DROP"], L(7), ["RET"]]],
    ["mapInc", [clo("inc"), ["SWAP"], ["MAPAPPLY"], ["RET"]]],
  ]);
  const fns = new Map([
    ["inc", { arity: 1, captures: 0 }],
    ["voidFn", { arity: 1, captures: 0 }],
    ["add2", { arity: 2, captures: 0 }],
    ["void2", { arity: 2, captures: 0 }],
    ["cond", { arity: 1, captures: 0 }],
    ["mapInc", { arity: 1, captures: 0 }],
  ]);
  // [tag, words, stdout] -- every shape also carries
  // mapInc's MAPAPPLY site in its definitions, so the
  // record counts below are main sites plus that one.
  const shapes: [string, Word[], string][] = [
    ["map-64", [clo("inc"),
      ...list(...Array.from({ length: 64 }, (_, i) => i + 1)),
      ["MAPAPPLY"], ["FOLDOP", 0], ...print], "2144\n"],
    ["map-void-drop", [clo("voidFn"), ...list(1, 2, 3),
      ["MAPAPPLY"], ...pprint], "0\n"],
    ["map-single", [clo("inc"), ...list(41),
      ["MAPAPPLY"], ...print], "42\n"],
    ["map-empty", [clo("inc"), ["NIL"],
      ["MAPAPPLY"], ...pprint], "0\n"],
    ["map-scalar", [clo("inc"), L(41),
      ["MAPAPPLY"], ...print], "42\n"],
    ["map-view", [clo("inc"), ...list(1, 2, 3, 4), ["TAIL"],
      ["MAPAPPLY"], ["FOLDOP", 0], ...print], "12\n"],
    ["map-str", [clo("inc"), ["CLIT", 97], ["CLIT", 98],
      ["STRMAKE", 2], ["MAPAPPLY"], ["TAIL"], ["HEAD"],
      ...print], "c\n"],
    ["map-open-mouth-mixed", [clo("cond"), ...list(0, 1),
      ["MAPAPPLY"], ...print], "7\n"],
    ["map-open-mouth-all", [clo("cond"), ...list(0, 0),
      ["MAPAPPLY"], ["HEAD"], ["ISFN"], ...print], "1\n"],
    // The arg vessel stands unchanged beside the mapped
    // row: 9 (mapped sum) + 6 (original sum).
    ["map-alias-arg", [...list(1, 2, 3), ["DUP"], clo("inc"),
      ["SWAP"], ["MAPAPPLY"], ["FOLDOP", 0], ["SWAP"],
      ["FOLDOP", 0], ["ADD"], ...print], "15\n"],
    ["map-nested", [clo("mapInc"), ...list(1, 2), ...list(3),
      ["LIST", 2], ["MAPAPPLY"], ["HEAD"], ["FOLDOP", 0],
      ...print], "5\n"],
    ["product-many", [L(1), ["VOID"], L(2), clo("inc"), L(3),
      ["PRODUCT", 5], ["FOLDOP", 0], ...print], "6\n"],
    ["product-single", [["VOID"], L(42),
      ["PRODUCT", 2], ...print], "42\n"],
    ["product-none", [["VOID"], ["VOID"],
      ["PRODUCT", 2], ...pprint], "0\n"],
    ["product-fn-many", [clo("inc"), clo("inc"), L(7),
      ["PRODUCT", 3], ...print], "7\n"],
    ["product-vessel-factor", [...list(1, 2), L(10),
      ["PRODUCT", 2], ["HEAD"], ["FOLDOP", 0], ...print],
      "3\n"],
    // Rest [10 20] written in place, partial add2 bound
    // 30 applied to 5 answers 35 appended once: sum 65.
    ["rowstep-rest", [L(10), L(20), ...partial("add2", 30),
      ["LIST", 3], L(5), ["ROWSTEP", 0], ["FOLDOP", 0],
      ...print], "65\n"],
    ["rowstep-rest-void-result",
      [L(10), L(20), ...partial("void2", 30), ["LIST", 3],
        L(5), ["ROWSTEP", 0], ["FOLDOP", 0], ...print],
      "30\n"],
    ["rowstep-rest-void-cell",
      [L(10), ["VOID"], ...partial("add2", 30), ["LIST", 3],
        L(5), ["ROWSTEP", 0], ["FOLDOP", 0], ...print],
      "45\n"],
    // A plain row chain still rides rowstep_cell; its
    // accumulator confinement is the named open above,
    // the value is the row's either way.
    ["rowstep-plain", [["NIL"], L(1), ["ROWSTEP", 1], L(2),
      ["ROWSTEP", 1], ["ROWFINISH", 1], ["FOLDOP", 0],
      ...print], "3\n"],
  ];
  for (const [tag, words, want] of shapes) {
    const prog: ForthProgram = { defs, fns, words };
    const x = emitX64(prog, new Map());
    const a = emitAarch64(prog, new Map());
    const r = emitRiscv64(prog, new Map());
    const ll = emitLlvm(prog, new Map());
    assert.ok(x.loopVesselReturn.length >= 2, tag);
    assert.equal(a.loopVesselReturn.length,
      x.loopVesselReturn.length, tag);
    assert.equal(ll.loopVesselReturn.length,
      x.loopVesselReturn.length, tag);
    assert.equal(r.loopVesselReturn.length, 0, tag);
    assert.ok(r.open.some((o) =>
      o.startsWith("riscv64: MAPAPPLY") ||
      o.startsWith("riscv64: PRODUCT") ||
      o.startsWith("riscv64: ROWSTEP")), tag);
    assembleElfAarch64(a.text);
    assembleElfRiscv64(r.text);
    assert.equal(entryRun(dir, tag, prog, new Map()),
      want, tag);
    if (have("clang")) {
      const llPath = join(dir, `${tag}.ll`);
      const lPath = join(dir, `${tag}-llvm`);
      writeFileSync(llPath, ll.text);
      const cc = spawnSync("clang",
        ["-O2", llPath, "-o", lPath, "-lm"],
        { encoding: "utf8" });
      assert.equal(cc.status, 0, `${tag} clang: ${cc.stderr}`);
      const runL = spawnSync(lPath, [], { encoding: "utf8" });
      assert.equal(runL.stdout, want, `${tag} llvm`);
    }
  }
  // Source shape: the map synthetic definition carries
  // the MAPAPPLY site, the answer is the interpreter's.
  const src = entrySrc(
    "f: [x ~xs]? [+] [* 2,] xs~\n" +
    "main: say (f [0 1 2 3])\n",
    "f [0 1 2 3] == 12\n");
  assert.ok(emitX64(src.prog, src.pins).loopVesselReturn
    .some((o) => o.endsWith(": MAPAPPLY")));
  assert.equal(entryRun(dir, "src-map", src.prog, src.pins),
    "12\n12\n");
  if (!["qemu-aarch64", "qemu-aarch64-static"]
      .some((c) => have(c))) {
    t.skip("qemu-aarch64 not available; AArch64/RISC-V " +
      "assembled only, execution unconfirmed");
  }
});

// named-compose-direct (opt-six #3, 2026-12-31): a
// compose closure applied where its bound claim states
// the stages and the argument and every intermediate
// answer seat are present-certain lowers to direct
// calls of the named stage labels in written order --
// no outer apply_cell, no compose body frame, no
// per-stage apply_cell or fn_table dispatch. The
// intermediate present proof is load-bearing: a !_
// stage answer binds nothing at the next stage, whose
// closure then stands as the value, so a chain whose
// intermediate seat may be !_ never calls directly.
// Bound, capturing, multi-mouth and unnamed stages and
// a !_ / Maybe / Cell argument keep apply_cell under
// the named declines in the EmitResult record; the
// closure construction itself still stands
// (named-compose-direct-closure-construction), RISC-V
// lowers the APPLY site while that construction still
// refuses in its fn bundle, and the selfhost parity is
// named-compose-direct-selfhost-parity, named open.
test("direct: named-compose-direct fires, values agree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-named-compose-"));
  const incDbl = "inc: x? x + 1\ndbl: x? x * 2\n";
  // Source compose of two named stages: the record
  // stands on every target, the capture claim and the
  // typed seats stand as before, AArch64 refusals 0.
  const src = entrySrc(incDbl + "main: say (inc dbl 40)\n");
  const sx = emitX64(src.prog, src.pins);
  assert.deepEqual(sx.namedComposeDirect,
    ["main: APPLY inc dbl"]);
  assert.deepEqual(emitAarch64(src.prog, src.pins)
    .namedComposeDirect, sx.namedComposeDirect);
  assert.deepEqual(emitRiscv64(src.prog, src.pins)
    .namedComposeDirect, sx.namedComposeDirect);
  assert.deepEqual(emitLlvm(src.prog, src.pins)
    .namedComposeDirect, sx.namedComposeDirect);
  assert.ok(sx.captureClaim.includes(
    "main: APPLY capture$compose2 capture-chain " +
    "[Fn:inc, Fn:dbl] arg Int -> Int"));
  assert.equal(a64Refusals(src.prog, src.pins), 0);
  // RISC-V: the APPLY site lowers, the closure
  // construction before it still refuses by name.
  assert.ok(emitRiscv64(src.prog, src.pins).open.some(
    (o) => o.startsWith("riscv64: CLOSURE")));
  assert.equal(entryRun(dir, "basic", src.prog, src.pins),
    "82\n82\n");
  const a = emitAarch64(src.prog, src.pins);
  const aPath = join(dir, "basic-a64");
  writeFileSync(aPath, assembleElfAarch64(a.text));
  chmodSync(aPath, 0o755);
  assembleElfRiscv64(emitRiscv64(src.prog, src.pins).text);
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"]
    .find((c) => have(c));
  if (qemu) {
    const runA = spawnSync(qemu, [aPath],
      { encoding: "utf8" });
    assert.equal(runA.status, 0);
    assert.equal(runA.stdout, "82\n82\n");
  }
  if (have("clang")) {
    const llPath = join(dir, "basic.ll");
    const lPath = join(dir, "basic-llvm");
    writeFileSync(llPath,
      emitLlvm(src.prog, src.pins).text);
    const cc = spawnSync("clang",
      ["-O2", llPath, "-o", lPath, "-lm"],
      { encoding: "utf8" });
    assert.equal(cc.status, 0, `clang: ${cc.stderr}`);
    const runL = spawnSync(lPath, [], { encoding: "utf8" });
    assert.equal(runL.stdout, "82\n82\n");
  }
  // Nested compose flattens to one direct site; three
  // stages, a recursive stage and mutually recursive
  // stages call directly in written order.
  const shapes: [string, string, string, string][] = [
    ["nested",
      incDbl + "dec: x? x - 1\n" +
      "main: say ((inc dbl) dec 40)\n",
      "81\n81\n", "main: APPLY inc dbl dec"],
    ["three", "inc: x? x + 1\n" +
      "main: say (inc inc inc 40)\n",
      "43\n43\n", "main: APPLY inc inc inc"],
    ["recursion", "inc: x? x + 1\n" +
      "sum: n? (n < 1 & 0) | (n + (sum (n - 1)))\n" +
      "main: say (inc sum 4)\n",
      "15\n15\n", "main: APPLY inc sum"],
    ["vessel-mid", "pair: x? [x (x + 1)]\n" +
      "sumv: xs? [+] xs~\n" +
      "main: say (pair sumv 20)\n",
      "41\n41\n", "main: APPLY pair sumv"],
    ["mutual", "inc: x? x + 1\n" +
      "even: n? (n < 1 & 1) | (odd (n - 1))\n" +
      "odd: n? (n < 1 & 0) | (even (n - 1))\n" +
      "main: say (even inc 4)\n",
      "2\n2\n", "main: APPLY even inc"],
  ];
  for (const [tag, sn, want, record] of shapes) {
    const s = entrySrc(sn);
    assert.deepEqual(
      emitX64(s.prog, s.pins).namedComposeDirect,
      [record], tag);
    assert.equal(entryRun(dir, tag, s.prog, s.pins),
      want, tag);
  }
  // CHECKFN substitution stages: a !_ stage drops to
  // the identity claim and calls directly; a non-Fn
  // stage drops to the void function as the last
  // stage, its !_ answer standing as it is.
  const L = (n: number): Word => ["LIT", n];
  const clo = (n: string): Word => ["CLOSURE", `${n}:0`];
  const chk: Word = ["CHECKFN", "id:voidfn"];
  const compose2: Word = ["CLOSURE", "capture$compose2:2"];
  const print: Word[] = [["EMIT"], ["DROP"], L(0), ["HALT"]];
  const defs = new Map<string, Word[]>([
    ["inc", [["PICK", 0], L(1), ["ADD"], ["SLIDE", 1],
      ["RET"]]],
    ["id", [["PICK", 0], ["SLIDE", 1], ["RET"]]],
    ["voidfn", [["VOID"], ["SLIDE", 1], ["RET"]]],
    ["capture$compose2", [["PICK", 2], ["PICK", 1],
      ["APPLY", 2], ["PICK", 2], ["SWAP"], ["APPLY", 2],
      ["SLIDE", 3], ["RET"]]],
  ]);
  const fns = new Map([
    ["inc", { arity: 1, captures: 0, kind: "plain" as const }],
    ["id", { arity: 1, captures: 0,
      kind: "identity" as const }],
    ["voidfn", { arity: 1, captures: 0,
      kind: "plain" as const }],
    ["capture$compose2",
      { arity: 1, captures: 2, kind: "compose" as const }],
  ]);
  const voidStage: ForthProgram = {
    defs, fns,
    words: [["VOID"], chk, clo("inc"), chk, compose2,
      L(41), ["APPLY", 0], ...print],
  };
  assert.deepEqual(
    emitX64(voidStage, new Map()).namedComposeDirect,
    ["main: APPLY id inc"]);
  assert.equal(entryRun(dir, "void-stage", voidStage,
    new Map()), "42\n");
  const nonFnLast: ForthProgram = {
    defs, fns,
    words: [clo("inc"), chk, L(7), chk, compose2,
      L(41), ["APPLY", 0], ["PRESENT"], ...print],
  };
  assert.deepEqual(
    emitX64(nonFnLast, new Map()).namedComposeDirect,
    ["main: APPLY inc voidfn"]);
  assert.equal(entryRun(dir, "nonfn-last", nonFnLast,
    new Map()), "0\n");
  if (!qemu) {
    t.skip("qemu-aarch64 not available; AArch64/RISC-V " +
      "assembled only, execution unconfirmed");
  }
});

test("direct: named-compose-direct declines stay named", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-named-compose-"));
  const incDbl = "inc: x? x + 1\ndbl: x? x * 2\n";
  // Every decline keeps apply_cell and the interpreter
  // value: bound stage, pf/capture stage, !_ / Maybe
  // argument (the claim stands, then applies), a void
  // or Maybe intermediate (the next stage stands
  // unbound), and a returned compose whose claim
  // escaped (intermediate seat Cell).
  const shapes: [string, string, string][] = [
    ["bound", "add2: x y? x + y\ndbl: x? x * 2\n" +
      "main: say ((add2 40) dbl 1)\n", "82\n82\n"],
    ["pf", "dbl: x? x * 2\n" +
      "main: say ([+ 2] dbl 40)\n", "84\n84\n"],
    ["capture", "dbl: x? x * 2\n" +
      "f: x? [y? y + x] dbl 40\nmain: say (f 1)\n", "82\n82\n"],
    ["void-mid", "vf: x? !_\ndbl: x? x * 2\n" +
      "main: say ((vf dbl 40) 1)\n", "2\n2\n"],
    ["void-arg", incDbl +
      "main: say ((inc dbl !_) 40)\n", "82\n82\n"],
    ["maybe-arg", incDbl +
      "main: say ((inc dbl (7 / 0)) 40)\n", "82\n82\n"],
    ["maybe-mid", "half: x? x / 2\ndbl: x? x * 2\n" +
      "main: say (half dbl 40)\n", "40\n40\n"],
    ["returned", incDbl + "mk: inc dbl\n" +
      "main: say (mk 40)\n", "82\n82\n"],
  ];
  for (const [tag, sn, want] of shapes) {
    const s = entrySrc(sn);
    assert.deepEqual(
      emitX64(s.prog, s.pins).namedComposeDirect, [], tag);
    assert.deepEqual(
      emitAarch64(s.prog, s.pins).namedComposeDirect,
      [], tag);
    assert.deepEqual(
      emitLlvm(s.prog, s.pins).namedComposeDirect, [], tag);
    assert.equal(entryRun(dir, tag, s.prog, s.pins),
      want, tag);
  }
  // Hand shapes: a two-mouth stage binds partial and
  // the identity stage answers that partial; a
  // capturing stage reads its capture cell; two claims
  // joined at a branch state no stage name. All keep
  // apply_cell, values as the generic body reads.
  const L = (n: number): Word => ["LIT", n];
  const clo = (n: string): Word => ["CLOSURE", `${n}:0`];
  const chk: Word = ["CHECKFN", "id:voidfn"];
  const compose2: Word = ["CLOSURE", "capture$compose2:2"];
  const print: Word[] = [["EMIT"], ["DROP"], L(0), ["HALT"]];
  const defs = new Map<string, Word[]>([
    ["inc", [["PICK", 0], L(1), ["ADD"], ["SLIDE", 1],
      ["RET"]]],
    ["dbl", [["PICK", 0], L(2), ["MUL"], ["SLIDE", 1],
      ["RET"]]],
    ["add2", [["PICK", 1], ["PICK", 1], ["ADD"],
      ["SLIDE", 2], ["RET"]]],
    ["lam", [["PICK", 1], ["PICK", 1], ["ADD"],
      ["SLIDE", 2], ["RET"]]],
    ["id", [["PICK", 0], ["SLIDE", 1], ["RET"]]],
    ["voidfn", [["VOID"], ["SLIDE", 1], ["RET"]]],
    ["capture$compose2", [["PICK", 2], ["PICK", 1],
      ["APPLY", 2], ["PICK", 2], ["SWAP"], ["APPLY", 2],
      ["SLIDE", 3], ["RET"]]],
  ]);
  const fns = new Map([
    ["inc", { arity: 1, captures: 0, kind: "plain" as const }],
    ["dbl", { arity: 1, captures: 0, kind: "plain" as const }],
    ["add2", { arity: 2, captures: 0,
      kind: "plain" as const }],
    ["lam", { arity: 1, captures: 1,
      kind: "plain" as const }],
    ["id", { arity: 1, captures: 0,
      kind: "identity" as const }],
    ["voidfn", { arity: 1, captures: 0,
      kind: "plain" as const }],
    ["capture$compose2",
      { arity: 1, captures: 2, kind: "compose" as const }],
  ]);
  const hand: [string, Word[], string][] = [
    ["arity2", [clo("add2"), chk, clo("id"), chk,
      compose2, L(40), ["APPLY", 0], L(1), ["APPLY", 0],
      ...print], "41\n"],
    ["capture-hand", [L(100), ["CLOSURE", "lam:1"], chk,
      clo("dbl"), chk, compose2, L(40), ["APPLY", 0],
      ...print], "280\n"],
    ["joined", [L(1), ["JZ", 8], clo("inc"), chk,
      clo("dbl"), chk, compose2, ["JMP", 13], clo("dbl"),
      chk, clo("inc"), chk, compose2, L(40),
      ["APPLY", 0], ...print], "82\n"],
  ];
  for (const [tag, words, want] of hand) {
    const prog: ForthProgram = { defs, fns, words };
    assert.deepEqual(
      emitX64(prog, new Map()).namedComposeDirect, [], tag);
    assert.equal(entryRun(dir, tag, prog, new Map()),
      want, tag);
  }
});
