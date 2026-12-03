/**
 * Demo: type.sn — the type derivation, written in Sign.
 *
 * The .st used to be generated only by the TypeScript
 * implementation (src/types.ts). Piece T1 writes the
 * derivation itself in Sign: selfhost/type.sn spreads the
 * compiler's reader modules (tools / lexer / parser),
 * takes the program through its `src` input, and answers
 * the .st text as its exported `st` value. The TS
 * implementation remains the semantic oracle — type.sn's
 * text is proven against deriveTypes, never the other
 * way around.
 *
 * T1 covers the solve layer: the fixed point over typeOf
 * with the pins a body shows (a range operand pins its
 * seat Int, an argument passed to a known arrow takes
 * that seat's type). The measurement layer — evaluating
 * the applications a program shows and pinning by the
 * measured births — is a later piece: it needs an
 * evaluator in Sign.
 *
 * Run:  node dist/examples/demo-typehost.js
 */

import { readFileSync } from "node:fs";

import { compileProgram } from "../src/compile.js";
import { deriveHeader, deriveTypes } from "../src/types.js";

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
  grow: (pages: number | bigint) => number | bigint;
}

const moduleNames = ["tools", "lexer", "parser"];
const moduleSources = new Map(
  moduleNames.map((n) => [
    n,
    readFileSync(new URL(`../../selfhost/${n}.sn`, import.meta.url), "utf8"),
  ]),
);
const typeSource = readFileSync(
  new URL("../../selfhost/type.sn", import.meta.url),
  "utf8",
);
const flatSource =
  [...moduleSources.values()].join("\n") +
  "\n" +
  typeSource
    .split("\n")
    .filter((l) => !moduleNames.some((n) => l === `${n}@~`))
    .join("\n");

const { header } = deriveHeader(flatSource);
header.set("src", { fn: false, input: { kind: "seq", elem: "int" } });
const result = compileProgram(typeSource, header, { imports: moduleSources });
if (!result.compiled.includes("st")) {
  throw new Error(
    `type.sn's st did not compile (skipped: ${result.skipped.map((s) => s.name).join(", ")})`,
  );
}
const srcInput = result.inputs.find((i) => i.name === "src");
if (srcInput === undefined) throw new Error("type.sn has no src input");
const srcCell = srcInput.cell;
const typeModule = new WebAssembly.Module(result.wasm);

function runTypeSn(programText: string): string {
  const instance = new WebAssembly.Instance(typeModule, {});
  const memory = (instance.exports as { memory: WebAssemblyMemory }).memory;
  memory.grow(16384n);
  const mem = new DataView(memory.buffer);
  const recAddr = 16384 * 65536 - 1_000_000;
  const codes = [...programText].map((c) => c.codePointAt(0) as number);
  mem.setBigInt64(recAddr, BigInt(codes.length), true);
  codes.forEach((code, i) => mem.setBigInt64(recAddr + 8 * (i + 1), BigInt(code), true));
  mem.setBigInt64(srcCell, BigInt(recAddr), true);
  const stFn = (instance.exports as Record<string, PairExported>)["st"];
  if (stFn === undefined) throw new Error("no st export");
  const [addr, present] = stFn();
  if (present !== 1) throw new Error("type.sn answered !_");
  const out = new DataView(memory.buffer);
  const len = Number(out.getBigInt64(Number(addr), true));
  const textCodes: number[] = [];
  for (let i = 0; i < len; i += 1) {
    textCodes.push(Number(out.getBigInt64(Number(addr) + 8 * (i + 1), true)));
  }
  return String.fromCodePoint(...textCodes);
}

const cases: ReadonlyArray<{
  name: string;
  program: string;
  note?: string;
}> = [
  { name: "chain", program: "base : 40\nk : base + 2" },
  { name: "block", program: "f : x ?\n\tx > 0 : 1\n\t0" },
  {
    name: "bodyPin",
    program: "f : x ? (x ~ 5)",
    note: "the mini bracket reading stops at the ~ token: the tree holds only [15, [2, x]] and the tail leaks out as phantom defs, so no range tree and no pin stand (pinned in the tests)",
  },
];

console.log("--- program ---");
console.log("`demo — type.sn: the type derivation written in Sign (the TS implementation is the semantic oracle)`");
for (const c of cases) {
  console.log(`[${c.name}]`);
  console.log(c.program);
}

console.log("--- values ---");
for (const c of cases) {
  const oracle = deriveTypes(c.program).text;
  const mine = runTypeSn(c.program);
  console.log(`[${c.name}]`);
  console.log("TS (deriveTypes):");
  console.log(oracle);
  console.log("type.sn:");
  console.log(mine);
  console.log(
    oracle === mine ? "verdict: MATCH" : `verdict: DIVERGES — ${c.note ?? "see the pinned tests"}`,
  );
}
