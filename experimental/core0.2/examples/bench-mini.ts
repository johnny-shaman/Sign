/**
 * Bench: the mini stage's optimizations, timed — what
 * substitution and constant folding actually buy on the
 * mini (value, present) convention. NOT a test: timings
 * are reported, never asserted.
 *
 * The TS stage has had bench-substitution.ts all along
 * (its numbers are what the substitution threshold
 * stands on); the mini stage had only ever been measured
 * in bytes. This bench closes that gap: the same program
 * family (A1–A4, B, C — the same 300,000-turn
 * tail-recursive loop, differing only in how the loop
 * body gets its constant), compiled by the Sign-written
 * compiler through the selfhost test harness's path, and
 * timed the same way — each program compiled once per
 * configuration, then run on a FRESH instance per round:
 * an answer run, a warm-up run, then seven timed runs;
 * the reported figure is the median.
 *
 * Two axes, four combinations per program:
 *
 *   substitution off / on — compile with no .st handed
 *     in (no def goes live, every reference reads its
 *     cell) vs with the program's deriveTypes .st (live
 *     defs are inlined at reference sites).
 *   folding off / on — the compiler's bytesNF export
 *     (folding disabled) vs its bytes export.
 *
 * The TS stage's own numbers for the same programs
 * (compile.ts, substitution on — the bench-substitution
 * method) are printed per program as the cross-stage
 * reference. Every configuration's answer is checked
 * against the hand-computed value before it is timed; a
 * configuration that does not answer it is reported as
 * excluded, with the reason, never silently dropped.
 *
 * Two reading notes. A2 (k : 6 * 7) is exactly what
 * constant folding eats — that is signal, not a
 * confound: the fold axis makes its effect visible (and
 * with substitution on, the inlined 6 * 7 becomes
 * foldable inside the loop body too). And the mini
 * runtime bump-allocates per turn and never frees, so a
 * 300,000-turn run needs real headroom: each timed
 * instance's memory is grown by 1024 pages (64 MiB —
 * about 16 MiB is touched) before its export runs. The
 * TS modules need no such grow.
 *
 * The V row is a loop whose body carries certainly-
 * void closed subtrees, (((3 < 2) | (4 < 3)) | 0),
 * which contribute 0 every turn: it exists to give the
 * void fold (folding a certainly-void subtree to the
 * backend void constant) a timing row of its own. The
 * term is built from comparisons and | only, on
 * purpose: arithmetic over a void operand is exactly
 * where the mini stage's pair arithmetic diverges from
 * the value stage — the mini runtime absorbs the void
 * ((1 / 0) + 3 answers !_), the semantic reference
 * answers the surviving side (3), and the TS compiled
 * stage agrees with the reference — so a void carried
 * through arithmetic would measure that divergence,
 * not the fold. Through | the stages agree: a void
 * left side answers the right side everywhere.
 *
 * Run:  node dist/examples/bench-mini.js
 */

import { readFileSync } from "node:fs";

import { compileProgram } from "../src/compile.js";
import { deriveHeader, deriveTypes } from "../src/types.js";

/** The WebAssembly global, declared locally: the project's
 *  lib set (ES2022 only) does not carry it, and the bench
 *  runs under Node, where it exists. */
declare const WebAssembly: {
  Module: new (bytes: Uint8Array) => object;
  Instance: new (
    module: object,
    imports: Record<string, never>,
  ) => { readonly exports: Record<string, unknown> };
};

type PairExported = (...args: bigint[]) => [bigint, number];

interface WebAssemblyMemory {
  readonly buffer: ArrayBuffer;
  /** A memory64 memory takes and returns a BigInt page
   *  count; a wasm32 memory takes and returns a number. */
  grow: (pages: number | bigint) => number | bigint;
}

/** The self-hosted compiler is modular: the entry is
 *  the FILE selfhost/main.sn, which spreads the six
 *  module files with @~. The flat concatenation is what
 *  the type derivation sees. (The harness path of
 *  test/selfhost.test.ts, replicated the way the demos
 *  replicate it.) */
const moduleNames = ["tools", "lexer", "parser", "front", "codegen", "llvm"];
const moduleSources = new Map(
  moduleNames.map((n) => [
    n,
    readFileSync(new URL(`../../selfhost/${n}.sn`, import.meta.url), "utf8"),
  ]),
);
const mainSource = readFileSync(
  new URL("../../selfhost/main.sn", import.meta.url),
  "utf8",
);
const flatSource =
  [...moduleSources.values()].join("\n") +
  "\n" +
  mainSource
    .split("\n")
    .filter((l) => !moduleNames.some((n) => l === `${n}@~`))
    .join("\n");

/** Compile the modular compiler once with the TS
 *  compiler and keep the module: every mini compile in
 *  this bench reuses it (a fresh instance per compile,
 *  the way the harness runs it). */
let compilerModule: object | undefined;
let srcCell = 0;
let pkgsCell = 0;
let stCell = 0;
function compileTheCompiler(): { module: object; srcCell: number; pkgsCell: number; stCell: number } {
  if (compilerModule !== undefined) return { module: compilerModule, srcCell, pkgsCell, stCell };
  const { header } = deriveHeader(flatSource);
  header.set("src", { fn: false, input: { kind: "seq", elem: "int" } });
  header.set("pkgs", { fn: false, input: { kind: "seq", elem: "int" } });
  header.set("stText", { fn: false, input: { kind: "seq", elem: "int" } });
  const result = compileProgram(mainSource, header, { imports: moduleSources });
  if (!result.compiled.includes("bytes")) {
    throw new Error(
      `the modular compiler's bytes did not compile (skipped: ${result.skipped
        .map((s) => s.name)
        .join(", ")})`,
    );
  }
  const cellOf = (name: string): number => {
    const input = result.inputs.find((i) => i.name === name);
    if (input === undefined) throw new Error(`the modular compiler has no ${name} input`);
    return input.cell;
  };
  srcCell = cellOf("src");
  pkgsCell = cellOf("pkgs");
  stCell = cellOf("stText");
  compilerModule = new WebAssembly.Module(result.wasm);
  return { module: compilerModule, srcCell, pkgsCell, stCell };
}

/** Run the Sign-written compiler over a program text:
 *  the text rides the src input, an optional .st text
 *  rides stText, no packages ride pkgs, and the chosen
 *  export (bytes, or bytesNF for folding disabled) is
 *  called; the emitted byte sequence is read back out
 *  of the compiler's memory. The records are laid out
 *  from their own sizes below the top of grown memory
 *  (the harness layout, post-fix). */
function runSignCompiler(
  programText: string,
  stText?: string,
  exportName = "bytes",
): Uint8Array {
  const { module, srcCell: cell, pkgsCell: pc, stCell: sc } = compileTheCompiler();
  const instance = new WebAssembly.Instance(module, {});
  const memory = (instance.exports as { memory: WebAssemblyMemory }).memory;
  memory.grow(16384n); // the TS-compiled module's memory is memory64: a BigInt page count
  const mem = new DataView(memory.buffer);
  const recAddr = 16384 * 65536 - 1_000_000;
  const put = (addr: number, codes: number[]): void => {
    mem.setBigInt64(addr, BigInt(codes.length), true);
    codes.forEach((code, i) => mem.setBigInt64(addr + 8 * (i + 1), BigInt(code), true));
  };
  put(recAddr, [...programText].map((c) => c.codePointAt(0) as number));
  mem.setBigInt64(cell, BigInt(recAddr), true);
  const bundleAddr = recAddr - 8 - 8192;
  put(bundleAddr, []);
  mem.setBigInt64(pc, BigInt(bundleAddr), true);
  const stCodes = [...(stText ?? "")].map((c) => c.codePointAt(0) as number);
  const stAddr = bundleAddr - 8 * (stCodes.length + 1) - 8192;
  put(stAddr, stCodes);
  mem.setBigInt64(sc, BigInt(stAddr), true);
  const bytesFn = (instance.exports as Record<string, PairExported>)[exportName];
  if (bytesFn === undefined) throw new Error(`no ${exportName} export`);
  const [addr, present] = bytesFn();
  if (present !== 1) throw new Error("the Sign-written compiler answered !_");
  const out = new DataView(memory.buffer);
  const len = Number(out.getBigInt64(Number(addr), true));
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = Number(out.getBigInt64(Number(addr) + 8 * (i + 1), true));
  }
  return bytes;
}

const TURNS = 300000;

function loopProgram(constant: string, refs: number, prelude: string[] = []): string {
  const adds = Array.from({ length: refs }, () => constant).join(" + ");
  return [
    ...prelude,
    "down: n a?",
    "\tn = 0: a",
    `\tdown (n - 1) (a + ${adds})`,
    `r: down ${TURNS} 0`,
  ].join("\n");
}

/** The void row: the body's third term is built from
 *  two certainly-void comparisons rescued by | — each
 *  comparison answers !_ on every stage, a void |
 *  operand answers the other side on every stage, so
 *  the term contributes 0 every turn and r is
 *  300,000 * 42. (See the header note for why no
 *  arithmetic carries the void here.) */
const voidProgram = [
  "down: n a?",
  "\tn = 0: a",
  "\tdown (n - 1) (a + 42 + (((3 < 2) | (4 < 3)) | 0))",
  `r: down ${TURNS} 0`,
].join("\n");

interface Program {
  label: string;
  source: string;
  want: bigint;
}

const bigBody = Array.from({ length: 40 }, (_, i) => `${i + 1} * ${i + 2}`).join(" + ");

const programs: Program[] = [
  { label: "A1 k=42 (1 node), 8 refs/turn ", source: loopProgram("k", 8, ["k: 42"]), want: 100800000n },
  { label: "A2 k=6*7 (3 nodes), 8 refs/turn", source: loopProgram("k", 8, ["k: 6 * 7"]), want: 100800000n },
  { label: "A3 k=base+2 (chain), 8 refs/turn", source: loopProgram("k", 8, ["base: 40", "k: base + 2"]), want: 100800000n },
  {
    label: "A4 k=15-node body, 8 refs/turn  ",
    source: loopProgram("k", 8, ["k: (6 * 7) + (8 * 9) + (10 * 11) + (12 * 13)"]),
    want: 912000000n,
  },
  { label: "B  big (~119 nodes), 1 ref/turn", source: loopProgram("big", 1, [`big: ${bigBody}`]), want: 6888000000n },
  { label: "C  control, literal in the body", source: loopProgram("42", 8), want: 100800000n },
  { label: "V  void subtree in the body   ", source: voidProgram, want: 12600000n },
];

/** Time one already-compiled module the bench way: a
 *  fresh instance per round (the mini modules' memory
 *  grown by `growPages` first — see the header note),
 *  an answer run, a warm-up run, seven timed runs, the
 *  median. The answer run must answer `want`. */
function timeModule(
  mod: object,
  want: bigint,
  growPages: bigint,
): { median: number } {
  const runOnce = (): bigint => {
    const instance = new WebAssembly.Instance(mod, {});
    if (growPages > 0n) {
      const memory = (instance.exports as { memory: WebAssemblyMemory }).memory;
      memory.grow(growPages);
    }
    const [value, present] = (instance.exports["r"] as () => [bigint, number])();
    if (present !== 1) throw new Error("r answered !_");
    return value;
  };
  const answer = runOnce();
  if (answer !== want) throw new Error(`r answered ${answer}, want ${want}`);
  runOnce(); // warm-up (the second full run)
  const times: number[] = [];
  for (let i = 0; i < 7; i++) {
    const t0 = performance.now();
    runOnce();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  return { median: times[Math.floor(times.length / 2)] as number };
}

function fmt(ms: number): string {
  return `${ms.toFixed(2)} ms`;
}

for (const { label, source, want } of programs) {
  console.log(`${label} — want ${want}`);
  // The TS stage's reference for this program
  // (compile.ts, substitution on), timed the same way.
  try {
    const ts = compileProgram(source);
    if (ts.skipped.length > 0) {
      console.log(`  TS stage (subst on)      : EXCLUDED — skipped ${ts.skipped.map((s) => s.name).join(", ")}`);
    } else {
      const { median } = timeModule(new WebAssembly.Module(ts.wasm), want, 0n);
      console.log(`  TS stage (subst on)      : median ${fmt(median)}, module ${ts.wasm.length} bytes`);
    }
  } catch (e) {
    console.log(`  TS stage (subst on)      : EXCLUDED — ${(e as Error).message}`);
  }
  // The four mini combinations.
  const stText = deriveTypes(source).text;
  const combos: { name: string; st?: string; exportName: string }[] = [
    { name: "subst off, fold off", exportName: "bytesNF" },
    { name: "subst off, fold on ", exportName: "bytes" },
    { name: "subst on , fold off", st: stText, exportName: "bytesNF" },
    { name: "subst on , fold on ", st: stText, exportName: "bytes" },
  ];
  for (const { name, st, exportName } of combos) {
    try {
      const bytes = runSignCompiler(source, st, exportName);
      const { median } = timeModule(new WebAssembly.Module(bytes), want, 1024n);
      console.log(`  mini ${name}: median ${fmt(median)}, module ${bytes.length} bytes`);
    } catch (e) {
      console.log(`  mini ${name}: EXCLUDED — ${(e as Error).message}`);
    }
  }
}
