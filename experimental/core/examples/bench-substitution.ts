/**
 * Bench: substitution against sharing — the
 * measurements the substitution threshold in
 * compile.ts stands on. NOT a test: timings are
 * reported, never asserted.
 *
 * Method: each program is compiled once, then run
 * on a FRESH instance per round — two warm-up runs
 * of the whole loop, then seven timed runs; the
 * reported figure is the median. Every program is
 * the same tail-recursive loop (300,000 turns);
 * they differ only in how the loop body gets its
 * constant:
 *
 *   A1  k : 42, referenced 8 times a turn (a
 *       one-node body, shared through its cell)
 *   A2  k : 6 * 7, the same loop (a three-node body)
 *   A3  base : 40 / k : base + 2, the same loop
 *       (a chain of two small definitions)
 *   A4  k : a fifteen-node arithmetic body, the
 *       same loop
 *   B   big : a ~119-node arithmetic body,
 *       referenced once a turn (sharing computes
 *       it once; substitution must not touch it)
 *   C   control: the literal 42 written in the
 *       loop body — no definition at all, the
 *       inline ideal the A programs are read
 *       against
 *
 * Run:  node dist/examples/bench-substitution.js
 */

import { compileProgram } from "../src/compile.js";

declare const WebAssembly: {
  Module: new (bytes: Uint8Array) => object;
  Instance: new (
    module: object,
    imports: Record<string, never>,
  ) => { readonly exports: Record<string, () => [bigint, number]> };
};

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

function bench(label: string, source: string): void {
  const result = compileProgram(source);
  if (result.skipped.length > 0) {
    console.log(`${label}: SKIPPED ${JSON.stringify(result.skipped)}`);
    return;
  }
  const mod = new WebAssembly.Module(result.wasm);
  const runOnce = (): bigint => {
    const instance = new WebAssembly.Instance(mod, {});
    const [value, present] = (instance.exports["r"] as () => [bigint, number])();
    if (present !== 1) throw new Error(`${label}: r answered !_`);
    return value;
  };
  const answer = runOnce();
  runOnce(); // warm-up (the second full run)
  const times: number[] = [];
  for (let i = 0; i < 7; i++) {
    const t0 = performance.now();
    runOnce();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)] as number;
  console.log(
    `${label}: median ${median.toFixed(2)} ms, answer ${answer}, module ${result.wasm.length} bytes`,
  );
}

const bigBody = Array.from({ length: 40 }, (_, i) => `${i + 1} * ${i + 2}`).join(" + ");

bench("A1 k=42 (1 node), 8 refs/turn ", loopProgram("k", 8, ["k: 42"]));
bench("A2 k=6*7 (3 nodes), 8 refs/turn", loopProgram("k", 8, ["k: 6 * 7"]));
bench("A3 k=base+2 (chain), 8 refs/turn", loopProgram("k", 8, ["base: 40", "k: base + 2"]));
bench(
  "A4 k=15-node body, 8 refs/turn  ",
  loopProgram("k", 8, ["k: (6 * 7) + (8 * 9) + (10 * 11) + (12 * 13)"]),
);
bench("B  big (~119 nodes), 1 ref/turn", loopProgram("big", 1, [`big: ${bigBody}`]));
bench("C  control, literal in the body", loopProgram("42", 8));
