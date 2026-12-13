import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { evaluateProgram } from "../src/evaluate.js";
import {
  compileSplitNative,
  nativeTest,
  runSeqNative,
} from "./native-harness.js";

/** llvm.sn — the Sign-written LLVM IR emitter, first
 *  slice — is a standalone module in type.sn's shape: it
 *  spreads tools / lexer / parser with @~, reads the
 *  program handed in through its `src` input (Int code
 *  points), and answers LLVM IR text as the exported
 *  value definition `ir`, again Int code points.
 *
 *  The slice is i64 arithmetic definitions: value
 *  definitions and function definitions whose seats are
 *  plain names, bodies over Int literals, seat names,
 *  zero-arity value names, `+ - *`, brackets, and calls
 *  to known definitions. Presence pairs are not carried
 *  yet, so a definition needing comparison, branching,
 *  or `!_` is outside the slice and is named in an IR
 *  comment (`; skipped` shape: `; <name> sign.<id>:
 *  outside the first slice`) instead of being silently
 *  dropped or guessed at. Symbols are `@sign.<name id>`
 *  with the source name in the preceding comment, so a
 *  name that is not an LLVM identifier cannot break the
 *  module.
 *
 *  The harness compiles llvm.sn once with the embedded
 *  fixpoint compiler in --split mode over its module
 *  bundle and runs its `ir` export natively (the
 *  typehost arrangement); clang then builds the emitted
 *  IR with a small C harness and the answers are checked
 *  against the value-stage oracle. */
const moduleNames = ["tools", "lexer", "parser"];
const moduleSources = new Map(
  moduleNames.map((n) => [
    n,
    readFileSync(new URL(`../../selfhost/${n}.sn`, import.meta.url), "utf8"),
  ]),
);
const llvmSource = readFileSync(
  new URL("../../selfhost/llvm.sn", import.meta.url),
  "utf8",
);

let llvmWasm: Uint8Array | undefined;
function compileLlvmSn(): Uint8Array {
  llvmWasm ??= compileSplitNative(llvmSource, moduleSources);
  return llvmWasm;
}

/** Run llvm.sn over a program text and read the emitted
 *  IR back. */
function runLlvmSn(programText: string): string {
  const codes = runSeqNative(compileLlvmSn(), [0, 8, 0], programText, false, "ir");
  return String.fromCodePoint(...codes.map(Number));
}

/** The emitted symbol for a source name, from the
 *  `; <name> sign.<id>` comment the emitter leaves. */
function symbolOf(ir: string, name: string): string {
  const m = ir.match(new RegExp(`^; ${name} (sign\\.\\d+)`, "m"));
  assert.ok(m !== null, `no symbol comment for ${name} in:\n${ir}`);
  return m[1]!;
}

/** Build the emitted IR with clang plus a C harness that
 *  prints the given calls, and return the answer lines. */
function runIr(ir: string, calls: string[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), "sign-llvmhost-"));
  const ll = join(dir, "prog.ll");
  const c = join(dir, "main.c");
  const exe = join(dir, "prog");
  writeFileSync(ll, ir);
  writeFileSync(
    c,
    [
      "#include <stdio.h>",
      "#include <stdint.h>",
      // @sign.<id> is not a C identifier; bind an alias
      // to the emitted symbol with an asm label.
      ...calls.map((call) => {
        const sym = call.split("(")[0]!;
        return `extern int64_t ${sym.replace(".", "_")}() asm("${sym}");`;
      }),
      "int main(void) {",
      ...calls.map(
        (call) =>
          `  printf("%lld\\n", (long long)${call.replace(".", "_")});`,
      ),
      "  return 0;",
      "}",
      "",
    ].join("\n"),
  );
  execFileSync("clang", ["-O2", ll, c, "-o", exe], {
    encoding: "utf8",
    timeout: 60000,
  });
  const out = execFileSync(exe, [], { encoding: "utf8", timeout: 15000 });
  return out.split("\n").filter((l) => l.length > 0);
}

const program = [
  "x : 12 + 34",
  "y : x * 2",
  "f : a b ? a + b",
  "r : f x y",
  "g : n ? n * n - 1",
  "h : n ? (g n) + (f n 2)",
  "neg : 0 - 5",
  "bad : [1 2 3]",
  "cmp : 1 < 2",
  "",
].join("\n");

nativeTest("llvm.sn first slice: Sign-written emitter, clang answers match the oracle", () => {
  const ir = runLlvmSn(program);
  // The slice boundary is named in the IR, not silent:
  // the vessel and the comparison are skipped by name.
  assert.match(ir, /^; bad sign\.\d+: outside the first slice$/m);
  assert.match(ir, /^; cmp sign\.\d+: outside the first slice$/m);
  assert.doesNotMatch(ir, new RegExp(`define i64 @${symbolOf(ir, "bad")}\\b`));
  // Oracle answers for the value definitions.
  const oracle = new Map(
    evaluateProgram(program).values.map((v) => [
      v.text.split(" ")[0]!,
      v.value,
    ]),
  );
  const want = (name: string): string => {
    const v = oracle.get(name);
    assert.ok(v !== undefined && v.type === "int", `oracle ${name}`);
    return v.value.toString();
  };
  const lines = runIr(ir, [
    `${symbolOf(ir, "x")}()`,
    `${symbolOf(ir, "y")}()`,
    `${symbolOf(ir, "r")}()`,
    `${symbolOf(ir, "neg")}()`,
    `${symbolOf(ir, "f")}(3, 4)`,
    `${symbolOf(ir, "g")}(5)`,
    `${symbolOf(ir, "h")}(3)`,
  ]);
  assert.deepEqual(lines, [
    want("x"),
    want("y"),
    want("r"),
    want("neg"),
    "7",
    "24",
    "13",
  ]);
});

nativeTest("llvm.sn first slice: forward reference emits a plain call", () => {
  const src = [
    "twice1 : n ? (step n)",
    "step : n ? n * 2 + 1",
    "answer : twice1 21",
    "",
  ].join("\n");
  const ir = runLlvmSn(src);
  const lines = runIr(ir, [`${symbolOf(ir, "answer")}()`]);
  assert.deepEqual(lines, ["43"]);
});
