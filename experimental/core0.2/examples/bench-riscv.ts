/**
 * Bench: the RISC-V stage, timed under QEMU — the
 * bench-substitution family as bare-metal RISC-V,
 * the same emulator the test harness uses. NOT a
 * test: timings are reported, never asserted.
 *
 * Run with QEMU on the PATH, the way `npm test` is
 * run in this sandbox:
 *
 *   PATH=$HOME/workspace/qemu-local/bin:$PATH \
 *     node dist/examples/bench-riscv.js
 *
 * Why the programs are shaped the way they are. The
 * WASM benches run one 300,000-turn tail-recursive
 * loop; this stage has no tail calls, so the loop is
 * ordinary recursion and its depth is the turn
 * count. The machine stack grows down from
 * 0x80200000 into the ~1 MiB arena it shares with
 * the heap (0x80101000 up), at ~72 bytes a frame for
 * this loop — measured: 14,500 turns of nesting
 * completes with the right answer, 15,000 never
 * finishes (the stack reaches the cells/heap and
 * the machine does not come back). So each program
 * here runs the same loop as 30 separate value
 * definitions of 10,000 turns each — the same
 * 300,000 turns of loop work per boot, at a depth
 * safely below the cliff. Each definition is
 * evaluated once at entry and printed on the UART;
 * the verification run checks every printed line.
 *
 * The timing is the QEMU process's wall clock
 * (spawn to exit), the median of seven runs after
 * one warm run, one QEMU process at a time. A
 * control program — the same source with 0-turn
 * repetitions, so it pays the same boot, entry and
 * UART printing but no loop work — is timed the
 * same way, and the reported loop time is the
 * program's median minus the control's.
 *
 * One measurement property dominates everything
 * below: under QEMU's TCG, the SAME binary times
 * reproducibly (two full runs of this bench agreed
 * within a few percent per program), but a
 * DIFFERENT binary doing identical work can land
 * up to ~2x away — the hot loop's translated-code
 * layout is luck of the binary's shape. Measured
 * demonstrations: A1 with an unrelated dummy
 * definition added halved its time (269 -> 127 ms
 * gross); A1's 300,000 turns split 60 x 5,000
 * instead of 30 x 10,000 measured 162 ms against
 * 269 ms. So the per-program figures are exact
 * for their binary and indicative as a family —
 * differences inside a ~2x band are layout, not
 * program structure, and the closing A1 run at
 * half the repetitions is reported as a layout
 * check, not a scaling proof.
 *
 * The C side of this comparison exists now: the
 * same programs in C (~/workspace/probes/bench-riscv/c/
 * bench-c-riscv.c), built freestanding for riscv64
 * with clang + ld.lld (installed for this, 18.1.3)
 * and timed by the driver in
 * ~/workspace/probes/bench-riscv/c-bench.mjs under
 * the identical method — same QEMU invocation, same
 * UART answers verified line for line, median of
 * seven, 0-turn control subtracted. This example
 * prints the C column from that driver's recorded
 * results (c-results.json beside it); rerun the
 * driver to refresh them. Two properties of the C
 * numbers, both verified in the disassembly: the
 * unbarriered -O2 build is constant-folded at
 * compile time outright (main stores the answer's
 * digit bytes and loops only over printing them),
 * so its times are boot cost only; and the barrier
 * build's loop — strength-reduced to one add a
 * turn — runs 300,000 turns inside the QEMU
 * process's boot noise (direct nets scatter around
 * zero), so its quotable rate comes from a 100x
 * scaled run (30,000,000 turns in one boot,
 * answers verified the same way): 0.70–1.02 ns a
 * turn across the family, against this stage's
 * 137–767. Even under the ~2x layout band above,
 * that is a two-to-three-orders-of-magnitude gap:
 * a call a turn with a (value, present) pair
 * against a single add in a register.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { compileProgramRiscv } from "../src/riscv.js";
import { deriveHeader } from "../src/types.js";

const TURNS = 10000;
const REPS = 30;

function loopSource(
  constant: string,
  refs: number,
  prelude: string[],
  turns: number,
  reps: number,
): string {
  const adds = Array.from({ length: refs }, () => constant).join(" + ");
  return [
    ...prelude,
    "down: n a?",
    "\tn = 0: a",
    `\tdown (n - 1) (a + ${adds})`,
    ...Array.from({ length: reps }, (_, i) => `r${i}: down ${turns} 0`),
  ].join("\n");
}

/** The void row, shaped exactly as in bench-mini:
 *  the body's third term is built from two
 *  certainly-void comparisons rescued by |, so it
 *  contributes 0 every turn and each repetition
 *  answers 10,000 * 42. */
function voidSource(turns: number, reps: number): string {
  return [
    "down: n a?",
    "\tn = 0: a",
    "\tdown (n - 1) (a + 42 + (((3 < 2) | (4 < 3)) | 0))",
    ...Array.from({ length: reps }, (_, i) => `r${i}: down ${turns} 0`),
  ].join("\n");
}

interface Program {
  label: string;
  /** (turns, reps) -> source */
  make: (turns: number, reps: number) => string;
  /** The prelude's printed values, in order. */
  preludeLines: string[];
  /** One repetition's answer. */
  perRep: bigint;
}

const bigBody = Array.from({ length: 40 }, (_, i) => `${i + 1} * ${i + 2}`).join(" + ");

const programs: Program[] = [
  {
    label: "A1 k=42 (1 node), 8 refs/turn ",
    make: (t, r) => loopSource("k", 8, ["k: 42"], t, r),
    preludeLines: ["42"],
    perRep: 3360000n,
  },
  {
    label: "A2 k=6*7 (3 nodes), 8 refs/turn",
    make: (t, r) => loopSource("k", 8, ["k: 6 * 7"], t, r),
    preludeLines: ["42"],
    perRep: 3360000n,
  },
  {
    label: "A3 k=base+2 (chain), 8 refs/turn",
    make: (t, r) => loopSource("k", 8, ["base: 40", "k: base + 2"], t, r),
    preludeLines: ["40", "42"],
    perRep: 3360000n,
  },
  {
    label: "A4 k=15-node body, 8 refs/turn  ",
    make: (t, r) => loopSource("k", 8, ["k: (6 * 7) + (8 * 9) + (10 * 11) + (12 * 13)"], t, r),
    preludeLines: ["380"],
    perRep: 30400000n,
  },
  {
    label: "B  big (~119 nodes), 1 ref/turn",
    make: (t, r) => loopSource("big", 1, [`big: ${bigBody}`], t, r),
    preludeLines: ["22960"],
    perRep: 229600000n,
  },
  {
    label: "C  control, literal in the body",
    make: (t, r) => loopSource("42", 8, [], t, r),
    preludeLines: [],
    perRep: 3360000n,
  },
  {
    label: "V  void subtree in the body   ",
    make: (t, r) => voidSource(t, r),
    preludeLines: [],
    perRep: 420000n,
  },
];

interface BuiltElf {
  path: string;
  bytes: number;
}

/** Compile one source to an ELF in a fresh temp
 *  directory; throws with the skip reasons when the
 *  stage refuses any definition. The header is
 *  handed in because a multi-mouth self-call folds
 *  as a call only with the header's registration —
 *  the harness's own convention. */
function build(source: string): BuiltElf {
  const { header } = deriveHeader(source);
  const result = compileProgramRiscv(source, header);
  if (result.skipped.length > 0) {
    throw new Error(
      `skipped: ${result.skipped.map((s) => `${s.name} (${s.reason})`).join(", ")}`,
    );
  }
  const dir = mkdtempSync(join(tmpdir(), "sign-bench-riscv-"));
  const path = join(dir, "prog.elf");
  writeFileSync(path, result.elf);
  return { path, bytes: result.elf.length };
}

/** One QEMU run of an already-built ELF: the wall
 *  clock of the process and its UART lines. */
function runOnce(path: string): { ms: number; lines: string[] } {
  const t0 = performance.now();
  const out = spawnSync(
    "qemu-system-riscv64",
    ["-M", "virt", "-bios", "none", "-kernel", path, "-display", "none", "-monitor", "none", "-serial", "stdio"],
    { encoding: "utf8", timeout: 120000 },
  );
  const ms = performance.now() - t0;
  if (out.error !== undefined) throw out.error;
  if (out.status !== 0) {
    throw new Error(`qemu exited ${out.status}: ${(out.stderr ?? "").slice(0, 200)}`);
  }
  return { ms, lines: (out.stdout ?? "").split("\n").filter((l) => l.length > 0) };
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
  barrier: Record<string, { grossMs: number; controlMs: number; netMs: number }>;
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

const cResults = loadCResults();
/** The C driver's program ids, parallel to `programs`. */
const cIds = ["a1", "a2", "a3", "a4", "b", "c", "v"];

console.log(
  `RISC-V bench: ${REPS} repetitions x ${TURNS} turns = ${REPS * TURNS} turns of loop work per boot,`,
);
console.log("wall clock of the QEMU process, median of 7, control-subtracted.\n");

let a1Net: number | undefined;

for (const [i, program] of programs.entries()) {
  console.log(`${program.label} — per-repetition answer ${program.perRep}`);
  try {
    const built = build(program.make(TURNS, REPS));
    const expectedLines = [
      ...program.preludeLines,
      ...Array.from({ length: REPS }, () => program.perRep.toString()),
    ];
    const median = bench(built.path, expectedLines);
    const control = build(program.make(0, REPS));
    const controlLines = [
      ...program.preludeLines,
      ...Array.from({ length: REPS }, () => "0"),
    ];
    const controlMedian = bench(control.path, controlLines);
    const net = median - controlMedian;
    console.log(
      `  Sign RISC-V: median ${fmt(median)}, control ${fmt(controlMedian)}, ` +
        `net ${fmt(net)} per ${REPS * TURNS} turns (${((net * 1e6) / (REPS * TURNS)).toFixed(1)} ns/turn), ELF ${built.bytes} bytes`,
    );
    if (program.label.startsWith("A1")) {
      a1Net = net;
    }
  } catch (e) {
    console.log(`  Sign RISC-V: EXCLUDED — ${(e as Error).message}`);
  }
  const cId = cIds[i] as string;
  const direct = cResults?.barrier[cId];
  const scaled = cResults?.barrierScaled100[cId];
  if (direct !== undefined && scaled !== undefined) {
    console.log(
      `  C RISC-V (barrier, recorded): median ${fmt(direct.grossMs)}, control ${fmt(direct.controlMs)}, ` +
        `direct net ${fmt(direct.netMs)} — below the boot-noise floor; scaled rate ` +
        `${scaled.netPer300kMs.toFixed(2)} ms per ${REPS * TURNS} turns (${scaled.nsPerTurn.toFixed(2)} ns/turn)`,
    );
  }
}

// The layout check: A1 at half the repetitions
// is a different binary doing half the work —
// reported to show the between-binary spread the
// header describes, not as a scaling proof.
if (a1Net !== undefined) {
  try {
    const a1 = programs[0] as Program;
    const half = build(a1.make(TURNS, REPS / 2));
    const halfLines = [
      ...a1.preludeLines,
      ...Array.from({ length: REPS / 2 }, () => a1.perRep.toString()),
    ];
    const halfMedian = bench(half.path, halfLines);
    const halfControl = build(a1.make(0, REPS / 2));
    const halfControlLines = [
      ...a1.preludeLines,
      ...Array.from({ length: REPS / 2 }, () => "0"),
    ];
    const halfControlMedian = bench(halfControl.path, halfControlLines);
    const halfNet = halfMedian - halfControlMedian;
    console.log(
      `\nLayout check (A1, ${REPS / 2} repetitions, a different binary): net ${fmt(halfNet)}; ` +
        `half of the ${REPS}-repetition net would be ${fmt(a1Net / 2)} — the spread is the layout effect`,
    );
  } catch (e) {
    console.log(`\nLayout check: EXCLUDED — ${(e as Error).message}`);
  }
}

if (cResults !== undefined) {
  console.log(
    `\nC RISC-V: measured with ${cResults.toolchain.clang} / ${cResults.toolchain.lld}, ` +
      "freestanding riscv64 -O2 (recorded run; see the header note).",
  );
} else {
  console.log(
    "\nC RISC-V: no recorded results found — run ~/workspace/probes/bench-riscv/c-bench.mjs to measure.",
  );
}
