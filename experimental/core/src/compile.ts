/**
 * The compiler seed: Sign -> WebAssembly, for the slice
 * whose types are already determined.
 *
 * The type file is the contract. A definition whose
 * derived type is Int, built from Int literals, the
 * arithmetic operators `+ - * / %`, and names of other
 * such definitions, becomes a WebAssembly function
 * `() -> i64` exported under its name; evaluating it in
 * the module gives the same value the interpreter gives.
 * Division and remainder are the truncating ones, as in
 * the value stage (i64.div_s / i64.rem_s).
 *
 * Everything outside the slice is not guessed at: it is
 * listed in `skipped` with its reason, the compiler's
 * form of the interpreter's not-yet. Functions, sequences,
 * structures, addresses and writes belong to later pieces
 * (addresses will meet the linear memory; a `#` write is
 * the compiler stage's act, as its answer is V12 in the
 * spec). One known divergence of this slice: WASM i64
 * arithmetic wraps on overflow, where the value stage
 * answers `!_` with an int-overflow notice — whether the
 * compiled stage wraps (C's way) or pays for checks is a
 * decision for the compiler stage, not taken here.
 *
 * The module is encoded directly, with no assembler
 * dependency: magic, a type section (one type,
 * `() -> i64`), a function section, an export section
 * and a code section.
 */

import { readProgram } from "./syntax.js";
import type { Tree } from "./syntax.js";

export interface SkippedDef {
  readonly name: string;
  readonly reason: string;
}

export interface CompileResult {
  readonly wasm: Uint8Array;
  readonly compiled: readonly string[];
  readonly skipped: readonly SkippedDef[];
}

const I64_MIN = -(2n ** 63n);
const I64_MAX = 2n ** 63n - 1n;

function uleb(n: number): number[] {
  const out: number[] = [];
  let v = n;
  do {
    let byte = v % 128;
    v = Math.floor(v / 128);
    if (v > 0) byte += 128;
    out.push(byte);
  } while (v > 0);
  return out;
}

function sleb(n: bigint): number[] {
  const out: number[] = [];
  let v = n;
  for (;;) {
    const byte = Number(v & 0x7fn);
    v >>= 7n;
    const sign = (byte & 0x40) !== 0;
    if ((v === 0n && !sign) || (v === -1n && sign)) {
      out.push(byte);
      return out;
    }
    out.push(byte + 128);
  }
}

function section(id: number, payload: readonly number[]): number[] {
  return [id, ...uleb(payload.length), ...payload];
}

function vec(items: readonly (readonly number[])[]): number[] {
  return [...uleb(items.length), ...items.flat()];
}

function nameBytes(s: string): number[] {
  const bytes = [...new TextEncoder().encode(s)];
  return [...uleb(bytes.length), ...bytes];
}

const BINOP: ReadonlyMap<string, number> = new Map([
  ["+", 0x7c], // i64.add
  ["-", 0x7d], // i64.sub
  ["*", 0x7e], // i64.mul
  ["/", 0x7f], // i64.div_s (truncating)
  ["%", 0x81], // i64.rem_s
]);

/** The slice's reason a tree is not compilable, or
 *  undefined when it is: Int literals, `+ - * / %` over
 *  them, names, brackets, and a leading `-`. */
function sliceReason(tree: Tree, names: ReadonlySet<string>): string | undefined {
  switch (tree.type) {
    case "literal": {
      if (!/^-?[0-9]+$/.test(tree.text)) return "not an Int literal";
      const v = BigInt(tree.text);
      return v < I64_MIN || v > I64_MAX ? "an Int literal outside the i64 range" : undefined;
    }
    case "name":
      return names.has(tree.text) ? undefined : "a name outside the compiled slice";
    case "bracket":
      return sliceReason(tree.inner, names);
    case "marked":
      return tree.marks.length === 1 && tree.marks[0] === "-"
        ? sliceReason(tree.core, names)
        : "a marked form outside the slice";
    case "infix": {
      if (!BINOP.has(tree.op)) return `the operator ${tree.op} is outside the slice`;
      return sliceReason(tree.left, names) ?? sliceReason(tree.right, names);
    }
    default:
      return "a form outside the slice";
  }
}

/** Emit the instructions computing a tree's i64 value. */
function emit(tree: Tree, index: ReadonlyMap<string, number>, out: number[]): void {
  switch (tree.type) {
    case "literal":
      out.push(0x42, ...sleb(BigInt(tree.text))); // i64.const
      return;
    case "name":
      out.push(0x10, ...uleb(index.get(tree.text) as number)); // call
      return;
    case "bracket":
      emit(tree.inner, index, out);
      return;
    case "marked": // a leading `-`: 0 - core
      out.push(0x42, 0x00);
      emit(tree.core, index, out);
      out.push(0x7d); // i64.sub
      return;
    case "infix":
      emit(tree.left, index, out);
      emit(tree.right, index, out);
      out.push(BINOP.get(tree.op) as number);
      return;
    default:
      throw new Error("emit called outside the slice");
  }
}

/** Compile a Sign source to a WebAssembly module, for
 *  the Int-valued slice. Definitions outside the slice
 *  are listed in `skipped`, never guessed at. */
export function compileProgram(source: string): CompileResult {
  const { rows } = readProgram(source);
  const defs = rows.filter((r) => r.type === "define");

  // The slice, as a fixed point over names: a definition
  // is in when its tree is in and every name it uses is in.
  const skipped = new Map<string, string>();
  let inSlice = new Set<string>();
  for (const d of defs) {
    const reason = sliceReason(d.tree, new Set(defs.map((x) => x.name)));
    if (reason !== undefined) skipped.set(d.name, reason);
    else inSlice.add(d.name);
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const name of [...inSlice]) {
      const d = defs.find((x) => x.name === name) as (typeof defs)[number];
      const reason = sliceReason(d.tree, inSlice);
      if (reason !== undefined) {
        inSlice.delete(name);
        skipped.set(name, reason);
        changed = true;
      }
    }
  }

  const compiled = defs.filter((d) => inSlice.has(d.name));
  const index = new Map(compiled.map((d, i) => [d.name, i] as const));

  const types = section(1, vec([[0x60, 0x00, 0x01, 0x7e]])); // () -> i64
  const funcs = section(3, vec(compiled.map(() => [0x00])));
  const exportsSection = section(
    7,
    vec(compiled.map((d, i) => [...nameBytes(d.name), 0x00, ...uleb(i)])),
  );
  const codes = section(
    10,
    vec(
      compiled.map((d) => {
        const body: number[] = [];
        emit(d.tree, index, body);
        body.push(0x0b); // end
        return [...uleb(body.length + 1), 0x00, ...body]; // size, no locals, body
      }),
    ),
  );
  const wasm = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, // magic, version
    ...types, ...funcs, ...exportsSection, ...codes,
  ]);
  return {
    wasm,
    compiled: compiled.map((d) => d.name),
    skipped: defs
      .filter((d) => !inSlice.has(d.name))
      .map((d) => ({ name: d.name, reason: skipped.get(d.name) as string })),
  };
}
