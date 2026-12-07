/**
 * Bench: the LLVM stage (src/llvm.ts), timed under
 * QEMU — the bench-substitution family as bare-metal
 * RISC-V through the product backend, built with
 * clang + lld and the stage's own runtime assets
 * (src/llvm/), the same build the test harness uses.
 * NOT a test: timings are reported, never asserted.
 *
 * Run with clang, ld.lld and QEMU on the PATH:
 *
 *   PATH=$HOME/workspace/qemu-local/bin:$PATH \
 *     node dist/examples/bench-llvm.js
 *
 * With --target=x86-64 the same bench builds with
 * the x86-64 target and runs natively on the host
 * (no QEMU): the wall clock is the native process's,
 * the fn.down disassembly and the C columns — both
 * RISC-V recordings — are not printed. Timings
 * across targets are not comparable; each run is
 * read on its own terms, like the sessions above.
 *
 * The family is bench-riscv.ts's (same preludes,
 * same loop bodies, same per-turn answers), shaped
 * the way test/llvm.test.ts shapes it: this stage
 * has real tail calls (musttail), so the loop is
 * ONE definition running the whole turn count in a
 * single boot, not bench-riscv.ts's 30 repetitions
 * of 10,000 (that shape was the no-tail-call RISC-V
 * stage's stack workaround). The turn count is
 * 30,000,000 — the scale the LLVM spike's
 * scaled.mjs used, and the scale the C barrier
 * column's quotable rates come from — because at
 * 300,000 turns the loop's work finishes inside the
 * QEMU process's boot noise.
 *
 * The timing is the QEMU process's wall clock
 * (spawn to exit), the median of seven runs after
 * one warm run, one QEMU process at a time. A
 * control program — the same source with 0 turns,
 * so it pays the same boot, entry and UART
 * printing but no loop work — is timed the same
 * way, and the reported loop time is the program's
 * median minus the control's. Before any timing,
 * each program is run at 1,000 turns and its
 * printed lines are checked against the value
 * stage's answers for the same source; the scaled
 * run's lines are checked the same way (the
 * repetition's answer is turns x the per-turn
 * answer). A program the backend skips is reported
 * with the backend's own reasons, never forced in.
 *
 * The C column is read from the C bench driver's
 * recorded results (~/workspace/probes/bench-riscv/
 * c-results.json, the barrier build's 100x scaled
 * rates); rerun ~/workspace/probes/bench-riscv/
 * c-bench.mjs to refresh them in the same session.
 *
 * The wobble caveat, inherited from bench-riscv.ts
 * and confirmed again by the spike: under QEMU's
 * TCG the SAME binary times reproducibly, but a
 * DIFFERENT binary doing identical work can land
 * up to ~2x away (translated-code layout), and
 * absolute numbers wobble between sessions (the
 * spike's unproven A1 measured 18.8 ns/turn in one
 * session and 58.1 in another). Ratios within one
 * session are the quotable claims; the numbers
 * below are one session's.
 *
 * RESULTS (2026-12-06, this bench's first run;
 * clang/LLD 18.1.3, QEMU 8.2.2 TCG, median of 7,
 * 0-turn control subtracted, 30,000,000 turns;
 * the C column and the probe column were re-run in
 * the same session):
 *
 *   program  Sign LLVM gross/control/net (ms)   ns/turn    C barrier   Sign/C
 *   A1       30.2 / 35.5 /  -5.3                ≈0 (floor)  0.84      —
 *   A2       30.9 / 31.2 /  -0.3                ≈0 (floor)  0.90      —
 *   A3       34.8 / 30.8 /   3.9                 0.13       1.03      0.13x
 *   A4       33.1 / 32.6 /   0.5                 0.02       1.12      0.02x
 *   B        31.3 / 29.6 /   1.8                 0.06       1.04      0.06x
 *   C        29.8 / 37.0 /  -7.2                ≈0 (floor)  0.93      —
 *   V        29.9 / 29.0 /   0.9                 0.03       0.83      0.04x
 *
 *   No program was skipped. Every program's lines
 *   were verified against the value stage at 1,000
 *   turns and at scale before timing. A second,
 *   confirmation run of this bench in the same
 *   session reproduced the table's shape (nets
 *   0.05–0.13 ns/turn; one control boot spiked and
 *   pushed B's net negative — the floor again).
 *
 *   Read the table the way the floor forces it to
 *   be read: every Sign binary's gross time is its
 *   0-turn control's gross time, inside the
 *   session's ±7 ms scatter between boot medians —
 *   at 30,000,000 turns the loop work is below the
 *   QEMU boot-noise floor, so the nets scatter
 *   around zero and the negative ones are printed
 *   as ≈0. The mechanism is in the disassembly
 *   (A1, this session): the whole IR holds exactly
 *   one select (the n = 0 comparison's own), and
 *   fn.down closed-forms the accumulation into a
 *   single mul; the only loop left is a bare
 *   two-instruction countdown over the counter,
 *   which costs nothing measurable next to boot.
 *   C's barrier rates are NOT at the floor: the
 *   barrier keeps an add executing every turn by
 *   construction, and its x100 gross times sit
 *   ~25–34 ms above their controls.
 *
 *   The probe emitter (~/workspace/probes/llvm-spike/
 *   emit-proven.ts), re-run in the same session at
 *   the same scale (median of 3, its own 0-turn
 *   control): A1 proven gross 31.7 ms, control
 *   31.0 ms — net ≈0, the same floor, the same
 *   closed form; A2 proven 0.27 ns/turn; A2
 *   unproven (the plain emitter) 19.27 ns/turn.
 *   So the product backend reproduces the probe's
 *   headline (1.64 ns/turn in the 2026-12-05
 *   session): product and probe A1 sit at the same
 *   floor in this session, and the presence
 *   analysis is what separates both from the
 *   unproven 19.27. Absolute ns/turn figures are
 *   NOT comparable across sessions (see the wobble
 *   caveat above); within this session, product,
 *   probe and C were all measured under the same
 *   conditions.
 *
 * RESULTS (2026-12-06, the countdown-erasure run;
 * same method and scale; the C columns are the
 * recorded ones, the barrier column as above and
 * the runtime-count column of
 * ~/workspace/probes/bench-riscv/c-runtime-bench.mjs):
 *
 *   program  erased?  Sign net ns/turn   C barrier   C runtime-count
 *   A1       yes      0.08               0.84        0.03
 *   A2       yes      0.04               0.90        0.04
 *   A3       yes      0.01               1.03        0.11
 *   A4       yes      0.02               1.12       -0.09
 *   B        yes      0.05               1.04        0.07
 *   C        yes      0.01               0.93        0.12
 *   V        yes     -0.03 (≈0, floor)   0.83        0.03
 *
 *   Every member of the family is inside the
 *   erasure proof, so fn.down is generated as its
 *   closed form and no loop is emitted at all.
 *   The disassembly (A1, this session): fn.down
 *   is 24 instructions with 0 backward branches —
 *   the only branches left are the memo getter's
 *   forward done-tests, inlined — and its
 *   computation is the increment fold followed by
 *   `mul a0, a1, a0` (a1 = 336, a0 = the count,
 *   delivered at runtime as fn.down's first
 *   argument) and `add a0, a0, a2` (the initial
 *   accumulator). Before the erasure the same
 *   function's -O2 code kept two backward-branch
 *   countdown loops (clang had already
 *   strength-reduced the accumulation to a mul,
 *   but the countdown itself stood). The shape
 *   now matches the C runtime-count bench's
 *   verdict for its column — the loop deleted
 *   outright, `ld` + `mul` the residue — and the
 *   timings sit at the same floor as that column:
 *   the erasure is a structural fact (no loop in
 *   the code), not a measurable speed difference
 *   at this scale, exactly as the first run's
 *   reading said of the bare countdown.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { evaluateProgram } from "../src/evaluate.js";
import { compileProgramLlvm } from "../src/llvm.js";
import type { LlvmCompileResult, LlvmTarget } from "../src/llvm.js";
import { deriveHeader } from "../src/types.js";

/** The runtime assets (startup, UART printer,
 *  linker script) live with the stage's source. */
const ASSET_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../src/llvm",
);

const TURNS = 30_000_000;
const VERIFY_TURNS = 1_000;

/** The bench's target: riscv64 under QEMU by
 *  default, x86-64 native with --target=x86-64. */
const TARGET: LlvmTarget =
  process.argv.find((a) => a.startsWith("--target="))?.slice("--target=".length) ===
  "x86-64"
    ? "x86-64"
    : "riscv64";

/** bench-riscv.ts's loopSource with the repetitions
 *  folded into the single deep loop this stage's
 *  tail calls allow: the prelude, the loop, and one
 *  repetition definition running all the turns. */
function loopSource(
  constant: string,
  refs: number,
  prelude: string[],
  turns: number,
): string {
  const adds = Array.from({ length: refs }, () => constant).join(" + ");
  return [
    ...prelude,
    "down: n a?",
    "\tn = 0: a",
    `\tdown (n - 1) (a + ${adds})`,
    `r0: down ${turns} 0`,
  ].join("\n");
}

/** The void row, shaped exactly as in bench-riscv.ts:
 *  the body's third term is built from two
 *  certainly-void comparisons rescued by |, so it
 *  contributes 0 every turn and the repetition
 *  answers turns * 42. */
function voidSource(turns: number): string {
  return [
    "down: n a?",
    "\tn = 0: a",
    "\tdown (n - 1) (a + 42 + (((3 < 2) | (4 < 3)) | 0))",
    `r0: down ${turns} 0`,
  ].join("\n");
}

interface Program {
  label: string;
  /** turns -> source */
  make: (turns: number) => string;
  /** The prelude's printed values, in order. */
  preludeLines: string[];
  /** One turn's contribution to the repetition's answer. */
  perTurn: bigint;
}

const bigBody = Array.from({ length: 40 }, (_, i) => `${i + 1} * ${i + 2}`).join(" + ");

const programs: Program[] = [
  {
    label: "A1 k=42 (1 node), 8 refs/turn ",
    make: (t) => loopSource("k", 8, ["k: 42"], t),
    preludeLines: ["42"],
    perTurn: 336n,
  },
  {
    label: "A2 k=6*7 (3 nodes), 8 refs/turn",
    make: (t) => loopSource("k", 8, ["k: 6 * 7"], t),
    preludeLines: ["42"],
    perTurn: 336n,
  },
  {
    label: "A3 k=base+2 (chain), 8 refs/turn",
    make: (t) => loopSource("k", 8, ["base: 40", "k: base + 2"], t),
    preludeLines: ["40", "42"],
    perTurn: 336n,
  },
  {
    label: "A4 k=15-node body, 8 refs/turn  ",
    make: (t) => loopSource("k", 8, ["k: (6 * 7) + (8 * 9) + (10 * 11) + (12 * 13)"], t),
    preludeLines: ["380"],
    perTurn: 3040n,
  },
  {
    label: "B  big (~119 nodes), 1 ref/turn",
    make: (t) => loopSource("big", 1, [`big: ${bigBody}`], t),
    preludeLines: ["22960"],
    perTurn: 22960n,
  },
  {
    label: "C  control, literal in the body",
    make: (t) => loopSource("42", 8, [], t),
    preludeLines: [],
    perTurn: 336n,
  },
  {
    label: "V  void subtree in the body   ",
    make: (t) => voidSource(t),
    preludeLines: [],
    perTurn: 42n,
  },
];

interface BuiltElf {
  path: string;
  bytes: number;
  result: LlvmCompileResult;
}

/** Compile one source with the product backend and
 *  build the binary with clang + lld and the stage's
 *  runtime assets for the bench's target —
 *  test/llvm.test.ts's buildElf, unchanged. Returns
 *  undefined (with the reasons printed by the
 *  caller) when the backend skips any definition. */
function build(source: string): BuiltElf | undefined {
  const { header } = deriveHeader(source);
  const result = compileProgramLlvm(source, header, undefined, TARGET);
  if (result.skipped.length > 0) return undefined;
  const dir = mkdtempSync(join(tmpdir(), "sign-bench-llvm-"));
  const ll = join(dir, "prog.ll");
  const elf = join(dir, TARGET === "x86-64" ? "prog" : "prog.elf");
  writeFileSync(ll, result.ir);
  if (TARGET === "x86-64") {
    execFileSync(
      "clang",
      [
        "--target=x86_64-pc-linux-gnu",
        "-O2", "-ffreestanding", "-nostdlib", "-static",
        "-Wno-override-module",
        ll, join(ASSET_DIR, "rt-x64.c"), join(ASSET_DIR, "start-x64.S"),
        "-fuse-ld=lld",
        "-o", elf,
      ],
      { encoding: "utf8", timeout: 60000 },
    );
  } else {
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
  }
  return { path: elf, bytes: result.ir.length, result };
}

/** The skip reasons for a source, for the report. */
function skipsOf(source: string): string {
  const { header } = deriveHeader(source);
  const result = compileProgramLlvm(source, header, undefined, TARGET);
  return result.skipped.map((s) => `${s.name} (${s.reason})`).join(", ");
}

/** The shape of fn.down in a built module: since
 *  the countdown erasure (llvm.ts piece 4), a
 *  proven countdown is generated as its closed
 *  form — no self-call, no musttail, a multiply —
 *  and an unproven one keeps the loop. */
function downShape(ir: string): { erased: boolean; selects: number } {
  const start = ir.indexOf("define %pair @fn.down");
  if (start < 0) return { erased: false, selects: 0 };
  const body = ir.slice(start, ir.indexOf("\n}", start));
  return {
    erased: !body.includes("musttail") && !body.includes("call %pair @fn.down"),
    selects: (body.match(/= select /g) ?? []).length,
  };
}

/** Disassemble fn.down of a built ELF and measure
 *  it: the instruction count, and the backward
 *  branches (a branch to an earlier address — a
 *  loop). After the erasure the only branches in
 *  fn.down are the memo getters' forward
 *  done-tests; the count itself arrives as the
 *  function's first argument, at runtime. */
function disassembleDown(elfPath: string): { instructions: number; backwardBranches: number; core: string[] } | undefined {
  const objdump = ["llvm-objdump-18", "llvm-objdump"].find(
    (tool) => spawnSync(tool, ["--version"], { encoding: "utf8" }).status === 0,
  );
  if (objdump === undefined) return undefined;
  const out = execFileSync(objdump, ["-d", elfPath], { encoding: "utf8", timeout: 60000 });
  const lines = out.split("\n");
  const start = lines.findIndex((l) => l.includes("<fn.down>:"));
  if (start < 0) return undefined;
  const body: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i] as string;
    if (l.trim() === "" || /^\s*[0-9a-f]+ </.test(l)) break;
    body.push(l);
  }
  const instr = body.filter((l) => /^\s*[0-9a-f]+:/.test(l));
  let backward = 0;
  const core: string[] = [];
  for (const l of instr) {
    const m = /^(\s*)([0-9a-f]+):\s+(?:[0-9a-f]{2} )+\s*\t(\S+)\s*(.*)$/.exec(l);
    if (m === null) continue;
    const addr = parseInt(m[2] as string, 16);
    const text = `${m[3]} ${m[4]}`.trim();
    const target = /0x([0-9a-f]+)/.exec(m[4] as string);
    if (/^(beq|bne|blt|bge|bltu|bgeu|beqz|bnez|j|jal)$/.test(m[3] as string) && target !== null) {
      if (parseInt(target[1] as string, 16) < addr) backward++;
    }
    if (/^(mul|add|ret)$/.test(m[3] as string)) core.push(text);
  }
  return { instructions: instr.length, backwardBranches: backward, core };
}

/** One run of an already-built binary: the wall
 *  clock of the process and its answer lines. For
 *  riscv64 the process is QEMU and the lines are
 *  the UART's; the -m 4096 is the test harness's:
 *  the stage's memory map is GiB-scale. For x86-64
 *  the binary runs natively and the lines are its
 *  stdout. */
function runOnce(path: string): { ms: number; lines: string[] } {
  const t0 = performance.now();
  const out =
    TARGET === "x86-64"
      ? spawnSync(path, [], { encoding: "utf8", timeout: 300000 })
      : spawnSync(
          "qemu-system-riscv64",
          ["-M", "virt", "-m", "4096", "-bios", "none", "-kernel", path, "-display", "none", "-monitor", "none", "-serial", "stdio"],
          { encoding: "utf8", timeout: 300000 },
        );
  const ms = performance.now() - t0;
  if (out.error !== undefined) throw out.error;
  if (out.status !== 0) {
    throw new Error(`run exited ${out.status}: ${(out.stderr ?? "").slice(0, 200)}`);
  }
  return { ms, lines: (out.stdout ?? "").split("\n").filter((l) => l.length > 0) };
}

/** The value stage's printed answers for the given
 *  definitions, in order — test/llvm.test.ts's
 *  interpreterLines, unchanged. */
function interpreterLines(source: string, names: readonly string[]): string[] {
  const { values } = evaluateProgram(source);
  const byName = new Map<string, string>();
  for (const v of values) {
    const name = (v.text.split(" : ")[0] as string).split(":")[0]?.trim() as string;
    if (v.value?.type === "int") byName.set(name, v.value.value.toString());
    else if (v.value?.type === "void") byName.set(name, "!_");
  }
  return names.map((n) => {
    const s = byName.get(n);
    if (s === undefined) throw new Error(`the interpreter has no Int/void answer for ${n}`);
    return s;
  });
}

/** The bench method: a verification run (every
 *  printed line checked), a warm run, seven timed
 *  runs, the median. */
function bench(path: string, expectedLines: string[]): number {
  const first = runOnce(path);
  if (JSON.stringify(first.lines) !== JSON.stringify(expectedLines)) {
    throw new Error(
      `answers differ: got ${JSON.stringify(first.lines.slice(0, 4))}… (${first.lines.length} lines), ` +
        `want ${JSON.stringify(expectedLines.slice(0, 4))}… (${expectedLines.length} lines)`,
    );
  }
  runOnce(path); // warm
  const times: number[] = [];
  for (let i = 0; i < 7; i++) times.push(runOnce(path).ms);
  times.sort((a, b) => a - b);
  return times[Math.floor(times.length / 2)] as number;
}

function fmt(ms: number): string {
  return `${ms.toFixed(1)} ms`;
}

/** The C column: the recorded results of the C
 *  bench driver (~/workspace/probes/bench-riscv/
 *  c-bench.mjs), read from beside it. Absent on a
 *  machine that has not run the driver — the bench
 *  then prints the Sign column only. */
interface CResults {
  toolchain: { clang: string; lld: string };
  barrierScaled100: Record<
    string,
    { netPer300kMs: number; nsPerTurn: number }
  >;
}

function loadCResults(): CResults | undefined {
  try {
    const path = join(
      homedir(),
      "workspace/probes/bench-riscv/c-results.json",
    );
    return JSON.parse(readFileSync(path, "utf8")) as CResults;
  } catch {
    return undefined;
  }
}

/** The C runtime-count column: the same C programs
 *  with the turn count delivered at runtime (an
 *  extern in a separate translation unit, no LTO —
 *  ~/workspace/probes/bench-riscv/c-runtime-bench.mjs).
 *  Its disassembly verdict was that clang deletes
 *  the loop entirely, leaving `ld` + `mul` per
 *  repetition; it is the apples-to-apples column
 *  for the erased fn.down, whose count likewise
 *  arrives at runtime (as the function's first
 *  argument). */
interface CRuntimeResults {
  runtime: Record<string, { nsPerTurn: number }>;
}

function loadCRuntimeResults(): CRuntimeResults | undefined {
  try {
    const path = join(
      homedir(),
      "workspace/probes/bench-riscv/c-runtime-results.json",
    );
    return JSON.parse(readFileSync(path, "utf8")) as CRuntimeResults;
  } catch {
    return undefined;
  }
}

const cResults = loadCResults();
const cRuntimeResults = loadCRuntimeResults();
/** The C driver's program ids, parallel to `programs`. */
const cIds = ["a1", "a2", "a3", "a4", "b", "c", "v"];

console.log(
  `LLVM bench (${TARGET}): one deep loop of ${TURNS} turns per boot (this stage has tail calls),`,
);
console.log(
  TARGET === "x86-64"
    ? "wall clock of the native process, median of 7, control-subtracted.\n"
    : "wall clock of the QEMU process, median of 7, control-subtracted.\n",
);

for (const [i, program] of programs.entries()) {
  console.log(`${program.label} — per-turn answer ${program.perTurn}`);
  const scaled = build(program.make(TURNS));
  if (scaled === undefined) {
    console.log(`  Sign LLVM: SKIPPED — ${skipsOf(program.make(TURNS))}`);
    continue;
  }
  try {
    // The small-count check against the value stage,
    // before any timing: the same source at
    // VERIFY_TURNS, its lines the interpreter's.
    const small = build(program.make(VERIFY_TURNS));
    if (small === undefined) {
      throw new Error(`skipped at ${VERIFY_TURNS} turns: ${skipsOf(program.make(VERIFY_TURNS))}`);
    }
    const smallLines = runOnce(small.path).lines;
    const wantLines = interpreterLines(program.make(VERIFY_TURNS), small.result.values);
    if (JSON.stringify(smallLines) !== JSON.stringify(wantLines)) {
      throw new Error(
        `value-stage check failed at ${VERIFY_TURNS} turns: got ${JSON.stringify(smallLines)}, want ${JSON.stringify(wantLines)}`,
      );
    }
    const expectedLines = [
      ...program.preludeLines,
      (program.perTurn * BigInt(TURNS)).toString(),
    ];
    const shape = downShape(scaled.result.ir);
    console.log(
      shape.erased
        ? `  countdown: ERASED — fn.down is the closed form (no self-call, ${shape.selects} selects in fn.down)`
        : `  countdown: KEPT — fn.down still loops (${shape.selects} selects in fn.down)`,
    );
    if (TARGET === "riscv64" && program.label.startsWith("A1")) {
      const dis = disassembleDown(scaled.path);
      if (dis !== undefined) {
        console.log(
          `  fn.down disassembly: ${dis.instructions} instructions, ${dis.backwardBranches} backward branches (loops); ` +
            `the count arrives as fn.down's first argument and the computation is: ${dis.core.join(" ; ")}`,
        );
      }
    }
    const median = bench(scaled.path, expectedLines);
    const control = build(program.make(0));
    if (control === undefined) {
      throw new Error(`control skipped: ${skipsOf(program.make(0))}`);
    }
    const controlLines = [...program.preludeLines, "0"];
    const controlMedian = bench(control.path, controlLines);
    const net = median - controlMedian;
    const nsPerTurn = (net * 1e6) / TURNS;
    console.log(
      `  Sign LLVM: median ${fmt(median)}, control ${fmt(controlMedian)}, ` +
        `net ${fmt(net)} per ${TURNS} turns (${nsPerTurn.toFixed(2)} ns/turn), IR ${scaled.bytes} bytes`,
    );
    // The C columns are RISC-V recordings; a native
    // run does not print them (its numbers would be
    // read against the wrong machine).
    if (TARGET === "riscv64") {
      const cId = cIds[i] as string;
      const cScaled = cResults?.barrierScaled100[cId];
      if (cScaled !== undefined) {
        console.log(
          nsPerTurn > 0
            ? `  C (barrier, recorded): ${cScaled.nsPerTurn.toFixed(2)} ns/turn — ` +
                `Sign/C ratio ${(nsPerTurn / cScaled.nsPerTurn).toFixed(2)}x`
            : `  C (barrier, recorded): ${cScaled.nsPerTurn.toFixed(2)} ns/turn — ` +
                `the Sign net is at/below the boot-noise floor (≈0 ns/turn), no ratio`,
        );
      }
      const cRuntime = cRuntimeResults?.runtime[cId];
      if (cRuntime !== undefined) {
        console.log(
          `  C (runtime count, recorded): ${cRuntime.nsPerTurn.toFixed(2)} ns/turn — ` +
            `clang closed-forms that column too (ld + mul per repetition, no loop)`,
        );
      }
    }
  } catch (e) {
    console.log(`  Sign LLVM: EXCLUDED — ${(e as Error).message}`);
  }
}

if (TARGET === "x86-64") {
  console.log(
    "\nNative run: no C column — the recorded C results are RISC-V measurements.",
  );
} else if (cResults !== undefined) {
  console.log(
    `\nC RISC-V: measured with ${cResults.toolchain.clang} / ${cResults.toolchain.lld}, ` +
      "freestanding riscv64 -O2, barrier build at 100x scale (recorded run; see the header note).",
  );
} else {
  console.log(
    "\nC RISC-V: no recorded results found — run ~/workspace/probes/bench-riscv/c-bench.mjs to measure.",
  );
}
