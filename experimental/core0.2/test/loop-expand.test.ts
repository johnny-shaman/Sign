import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProgramLlvm } from "../src/llvm.js";
import type { LlvmCompileResult } from "../src/llvm.js";
import { compileProgram } from "../src/compile.js";
import { evaluateProgram } from "../src/evaluate.js";
import { readProgram } from "../src/syntax.js";
import type { ReadRow } from "../src/syntax.js";
import { expandLoopRows } from "../src/expand.js";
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

/* The loop -> down expansion (src/expand.ts): the
 * writer writes the ordinary loop version; during
 * compilation the loop is expanded into the down
 * form. These tests pin the two writings to the
 * same computation on every stage that reads
 * them: the value stage evaluates both as written
 * (it never sees the expansion), the compiled
 * stages compile the loop writing through the
 * generated down — for the bench family, to the
 * very IR the hand-written down compiles to. */

/** The runtime assets (startup, UART printer,
 *  linker script) live with the stage's source. */
const ASSET_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../src/llvm");

const HAS_CLANG =
  spawnSync("clang", ["--version"], { encoding: "utf8" }).status === 0;
const HAS_QEMU =
  spawnSync("qemu-system-riscv64", ["--version"], { encoding: "utf8" }).status === 0;
const toolSkip =
  !HAS_CLANG || !HAS_QEMU
    ? "clang and/or qemu-system-riscv64 is not installed"
    : false;

/** test/llvm.test.ts's buildElf, unchanged. */
function buildElf(ir: string): string {
  const dir = mkdtempSync(join(tmpdir(), "sign-llvm-"));
  const ll = join(dir, "prog.ll");
  const elf = join(dir, "prog.elf");
  writeFileSync(ll, ir);
  execFileSync(
    "clang",
    [
      "--target=riscv64", "-march=rv64gc", "-mabi=lp64d", "-mcmodel=medany",
      "-O2", "-ffreestanding", "-nostdlib", "-static",
      "-Wno-override-module",
      ll, join(ASSET_DIR, "rt.c"), join(ASSET_DIR, "start.S"),
      "-fuse-ld=lld", "-Wl,-T," + join(ASSET_DIR, "link.ld"), "-Wl,--no-relax",
      "-o", elf,
    ],
    { encoding: "utf8", timeout: 60000 },
  );
  return elf;
}

/** test/llvm.test.ts's runLlvm, unchanged: compile,
 *  build, run under QEMU, and return the UART lines
 *  plus the compile result. Asserts no skips. */
function runLlvm(source: string, timeout = 15000): { lines: string[]; result: LlvmCompileResult } {
  const { header } = deriveHeader(source);
  const result = compileProgramLlvm(source, header);
  assert.deepEqual(
    result.skipped,
    [],
    `expected no skips, got ${JSON.stringify(result.skipped)}`,
  );
  const elf = buildElf(result.ir);
  const out = execFileSync(
    "qemu-system-riscv64",
    ["-M", "virt", "-m", "4096", "-bios", "none", "-kernel", elf, "-display", "none", "-monitor", "none", "-serial", "stdio"],
    { encoding: "utf8", timeout },
  );
  return { lines: out.split("\n").filter((l) => l.length > 0), result };
}

/** The value stage's Int/void answers by definition
 *  name — the UART's own spellings. */
function answersOf(source: string): Map<string, string> {
  const { values } = evaluateProgram(source);
  const byName = new Map<string, string>();
  for (const v of values) {
    const name = (v.text.split(" : ")[0] as string).split(":")[0]?.trim() as string;
    if (v.value?.type === "int") byName.set(name, v.value.value.toString());
    else if (v.value?.type === "void") byName.set(name, "!_");
  }
  return byName;
}

/** One bench-family program in its two writings.
 *  `adds` is the down body's per-turn addition as
 *  written after `a + `; `step` is the loop map's
 *  added term — the same computation, folded. */
interface Family {
  readonly label: string;
  readonly prelude: readonly string[];
  readonly preludeLines: readonly string[];
  readonly adds: string;
  readonly step: string;
  readonly perTurn: bigint;
}

const bigBody = Array.from({ length: 40 }, (_, i) => `${i + 1} * ${i + 2}`).join(" + ");

const A1: Family = {
  label: "A1",
  prelude: ["k: 42"],
  preludeLines: ["42"],
  adds: "k + k + k + k + k + k + k + k",
  step: "k + k + k + k + k + k + k + k",
  perTurn: 336n,
};
const V: Family = {
  label: "V",
  prelude: [],
  preludeLines: [],
  adds: "42 + (((3 < 2) | (4 < 3)) | 0)",
  step: "42 + (((3 < 2) | (4 < 3)) | 0)",
  perTurn: 42n,
};
const B: Family = {
  label: "B",
  prelude: [`big: ${bigBody}`],
  preludeLines: ["22960"],
  adds: "big",
  step: "big",
  perTurn: 22960n,
};

/** The hand-written down writing (the bench's). */
function downSource(f: Family, turns: number): string {
  return [
    ...f.prelude,
    "down: n a?",
    "\tn = 0: a",
    `\tdown (n - 1) (a + ${f.adds})`,
    `r0: down ${turns} 0`,
  ].join("\n");
}

/** The ordinary loop writing: a step map over the
 *  count sequence, consed onto the initial value,
 *  folded. The count (0 ~ T) ' [1 ~ T] has exactly
 *  T terms for T >= 1 and is void at T = 0, where
 *  the folded sequence is the lone initial value. */
function loopSource(f: Family, turns: number): string {
  return [
    ...f.prelude,
    `m: [* 0,] [+ (${f.step}),]`,
    `acc: 0 (m ((0 ~ ${turns}) ' [1 ~ ${turns}]))~`,
    "r0: [+] acc",
  ].join("\n");
}

/** The loop writing with the count and the steps
 *  factored through their own definitions. */
function loopFactoredSource(f: Family, turns: number): string {
  return [
    ...f.prelude,
    `m: [* 0,] [+ (${f.step}),]`,
    `cnt: (0 ~ ${turns}) ' [1 ~ ${turns}]`,
    "steps: m cnt",
    "acc: 0 steps~",
    "r0: [+] acc",
  ].join("\n");
}

test("loop-expand: the value stage answers the loop writing and the down writing alike", () => {
  const cases: [Family, number[]][] = [
    [A1, [0, 1, 2, 5, 100]],
    [V, [0, 1, 5, 100]],
    [B, [0, 1, 3, 100]],
  ];
  for (const [f, counts] of cases) {
    for (const turns of counts) {
      const down = answersOf(downSource(f, turns));
      for (const loop of [loopSource(f, turns), loopFactoredSource(f, turns)]) {
        const got = answersOf(loop);
        for (const [name, want] of down) {
          assert.equal(
            got.get(name),
            want,
            `${f.label} at ${turns} turns: ${name} differs between the writings`,
          );
        }
        assert.equal(
          got.get("r0"),
          (f.perTurn * BigInt(turns)).toString(),
          `${f.label} at ${turns} turns: the loop's repetition answer`,
        );
      }
    }
  }
});

/** A tree with the source-line fields removed: the
 *  generated rows carry the loop definition's line,
 *  not a hand-written row's, and that is the only
 *  difference the comparison should forgive. */
function stripLines(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripLines);
  if (typeof v === "object" && v !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (k !== "line") out[k] = stripLines(x);
    }
    return out;
  }
  return v;
}

test("loop-expand: the expansion generates the hand-written down's trees", () => {
  for (const make of [loopSource, loopFactoredSource]) {
    const expanded = expandLoopRows(readProgram(make(A1, 5)).rows);
    const written = readProgram(downSource(A1, 5)).rows;
    const shape = (rows: readonly ReadRow[]) =>
      rows.map((r) => (r.type === "define" ? { name: r.name, kind: r.kind, tree: stripLines(r.tree) } : { line: true }));
    assert.deepEqual(shape(expanded), shape(written));
  }
});

test("loop-expand: the LLVM stage compiles the loop writing to the down writing's IR", () => {
  for (const f of [A1, V, B]) {
    const loopHeader = deriveHeader(loopSource(f, 10)).header;
    const loop = compileProgramLlvm(loopSource(f, 10), loopHeader);
    const downHeader = deriveHeader(downSource(f, 10)).header;
    const down = compileProgramLlvm(downSource(f, 10), downHeader);
    assert.deepEqual(loop.skipped, [], `${f.label}: the loop writing is skipped`);
    assert.equal(loop.ir, down.ir, `${f.label}: the IR differs from the down writing's`);
  }
  // The factored writing lands on the same IR too.
  const factored = compileProgramLlvm(
    loopFactoredSource(A1, 10),
    deriveHeader(loopFactoredSource(A1, 10)).header,
  );
  const down = compileProgramLlvm(downSource(A1, 10), deriveHeader(downSource(A1, 10)).header);
  assert.equal(factored.ir, down.ir);
  // And the generated down has the hand-written
  // one's shape: since the countdown erasure
  // (piece 4 of the LLVM stage) both are the
  // closed form — no select, no musttail
  // self-call, a multiply. (Before the erasure
  // this pinned the loop's shape: one select,
  // the `n = 0` comparison's own, and the
  // musttail self-call.)
  const start = down.ir.indexOf("define %pair @fn.down");
  assert.ok(start >= 0, "no @fn.down in the module");
  const body = down.ir.slice(start, down.ir.indexOf("\n}", start));
  assert.equal((body.match(/= select /g) ?? []).length, 0, body);
  assert.ok(!body.includes("musttail"), body);
  assert.ok(body.includes("mul i64"), body);
});

test("loop-expand: the LLVM stage answers the loop writing and the down writing alike", { skip: toolSkip }, () => {
  const cases: [Family, number[]][] = [
    [A1, [0, 1, 10000]],
    [V, [5, 10000]],
    [B, [3, 10000]],
  ];
  for (const [f, counts] of cases) {
    for (const turns of counts) {
      const want = [...f.preludeLines, (f.perTurn * BigInt(turns)).toString()];
      const down = runLlvm(downSource(f, turns));
      assert.deepEqual(down.lines, want, `${f.label} down at ${turns} turns`);
      for (const make of [loopSource, loopFactoredSource]) {
        const loop = runLlvm(make(f, turns));
        assert.deepEqual(loop.lines, want, `${f.label} loop at ${turns} turns`);
        assert.deepEqual(loop.result.values, down.result.values);
      }
    }
  }
});

test("loop-expand: the WASM stage compiles the loop writing through the same down", () => {
  const run = (source: string) => {
    const { header } = deriveHeader(source);
    const result = compileProgram(source, header);
    const instance = new WebAssembly.Instance(new WebAssembly.Module(result.wasm), {});
    return { compiled: result.compiled, r0: (instance.exports["r0"] as () => unknown)() };
  };
  const down = run(downSource(A1, 7));
  const loop = run(loopSource(A1, 7));
  assert.deepEqual(loop.compiled, ["k", "down", "r0"]);
  assert.deepEqual(loop.compiled, down.compiled);
  assert.deepEqual(loop.r0, down.r0);
});

test("loop-expand: writings outside the idiom are left untouched", () => {
  const untouched = (source: string): void => {
    const rows = readProgram(source).rows;
    assert.equal(expandLoopRows(rows), rows, source);
  };
  // The down writing itself.
  untouched(downSource(A1, 5));
  // The accumulator is also read somewhere else:
  // removing its definition would dangle.
  untouched([loopSource(A1, 5), "s: acc ' 0"].join("\n"));
  // Two different counts are not one loop count.
  untouched(
    [
      "k: 42",
      "m: [* 0,] [+ (k + k),]",
      "acc: 0 (m ((0 ~ 5) ' [1 ~ 4]))~",
      "r0: [+] acc",
    ].join("\n"),
  );
  // No erasing stage: the fold would sum the count
  // terms themselves — a different computation.
  untouched(
    [
      "k: 42",
      "m: [+ (k + k),]",
      "acc: 0 (m ((0 ~ 5) ' [1 ~ 5]))~",
      "r0: [+] acc",
    ].join("\n"),
  );
  // A multiplying stage that does not erase.
  untouched(
    [
      "k: 42",
      "m: [* 1,] [+ (k + k),]",
      "acc: 0 (m ((0 ~ 5) ' [1 ~ 5]))~",
      "r0: [+] acc",
    ].join("\n"),
  );
});
