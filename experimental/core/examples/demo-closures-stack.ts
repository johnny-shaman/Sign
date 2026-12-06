/**
 * Demo: where closures live. A function is an object
 * interned by its syntax tree — the same point-free
 * chain written twice is one function — and a bare
 * function value is that function's static object,
 * written once and never overwritten, so every lift
 * of it is the same address. A delay with captured
 * values is pushed on a delay stack: an evaluation
 * owns a segment, nested calls share it, and at the
 * boundary the result is snapshotted into the heap
 * (the deep copy a definition takes of its object),
 * so the segment can be reclaimed and reused by the
 * next evaluation — twenty thousand of them here.
 *
 * Run:  node dist/examples/demo-closures-stack.js
 */

import { compileProgram } from "../src/compile.js";
import { evaluateProgram, printValue } from "../src/evaluate.js";

/** The WebAssembly global, declared locally (the
 *  project's lib set does not carry it; Node has it). */
declare const WebAssembly: {
  Module: new (bytes: Uint8Array) => object;
  Instance: new (
    module: object,
    imports: Record<string, never>,
  ) => { readonly exports: Record<string, unknown> };
};

type Exported = (...args: bigint[]) => [bigint, number];

const program = [
  "`クロージャの置き場：関数は構文木で一意化された静的オブジェクト、捕まえた値を持つ delay はスタック、定義はスナップショットを取る`",
  "inc : x ? x + 1",
  "dbl : x ? x * 2",
  "add : x y ? x + y",
  "a : $inc",
  "b : $inc",
  "c : $[inc dbl]",
  "d : $[inc dbl]",
  "mk : x ? $[add x]",
  "p5 : mk 5",
  "r : @p5 37",
  "use : h ? @h 1",
  "churn : x ? use $[add x]",
  "force : h ? @h 37",
].join("\n");

console.log("--- program ---");
console.log(program);
console.log("--- values (値の段) ---");

const { values } = evaluateProgram(program);
for (const v of values) {
  console.log(
    v.notYet !== undefined
      ? `line ${v.line}: ${v.text} => not-yet: ${v.notYet}`
      : `line ${v.line}: ${v.text} => ${v.value !== undefined ? printValue(v.value) : "!_"}`,
  );
}

const { wasm, skipped } = compileProgram(program);
const instance = new WebAssembly.Instance(new WebAssembly.Module(wasm), {});
const exportsRec = instance.exports as Record<string, Exported | undefined>;
const ex = (n: string): Exported => exportsRec[n] as Exported;
console.log(`wasm module: ${wasm.length} bytes, skipped: ${skipped.length}`);
console.log("--- wasm ---");
const val = (p: [bigint, number]): bigint | undefined => (p[1] === 1 ? p[0] : undefined);
console.log(`a : $inc        => address ${val(ex("a")())}`);
console.log(`b : $inc        => address ${val(ex("b")())}  (the same static object)`);
console.log(`c : $[inc dbl]  => address ${val(ex("c")())}`);
console.log(`d : $[inc dbl]  => address ${val(ex("d")())}  (the same chain, interned)`);
console.log(`r : @p5 37      => ${val(ex("r")())}`);

// Hold p5's snapshot outside any evaluation, churn
// the delay stack with other evaluations whose
// records land where p5's was built, then force it.
const [p5Addr] = ex("p5")();
for (let i = 0; i < 50; i++) ex("churn")(100n);
console.log(`p5 held, 50 evaluations churned, force p5 37 => ${val(ex("force")(p5Addr))}`);

// The segment is reclaimed at every boundary:
// twenty thousand evaluations, each building and
// forcing a delay, fit the module's one page.
let last: bigint | undefined;
for (let i = 0; i < 20000; i++) last = val(ex("churn")(5n));
console.log(`churn x 20000   => last ${last} (the stack segment is reused, not piled up)`);
