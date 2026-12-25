import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { emitX64 } from "../src/codegen-direct.js";
import { assembleElfX64 } from "../src/elf-x64.js";
import { checkWords, runStCompiled } from "../src/stcompiled.js";

/**
 * The same *.st propositions after compilation
 * (2026-12-24). Every handwritten proposition in
 * selfhost/<name>.st is wrapped as a synthetic
 * definition, emitted with its bundle to SNIR, and run
 * compiled; the same word stream goes through direct
 * ELF generation (emitX64 + assembleElfX64, no LLVM,
 * no assembler/linker) and the ELF answers must agree
 * with SNIR proposition by proposition.
 *
 * The ledger below is exact by proposition index:
 *  - PF: interpreter pass, compiled open. Only main
 *    defPats: the no-src sentinel is the vessel [0 0]
 *    in the interpreter (vessel keep, 2026-12-25
 *    ruling A) and the scalar 0 compiled. take32/
 *    take32F healed under ruling A: the rest [33]
 *    stands as a vessel on both sides, written [[33]].
 *  - OP: interpreter open, compiled pass. The word
 *    stream keeps vessels the interpreter dissolves;
 *    named here, never counted as agreement.
 *  - crash: none. tyDec's compiled recursion crash
 *    healed under the struct-element fix (2026-12-25):
 *    the vessel element seat stands compiled as the
 *    interpreter reads it, and front OP180 healed with
 *    it. The proposition stays open on both sides.
 * An unlisted divergence, or a listed one that starts
 * agreeing, fails this test.
 */

const read = (path: string): string =>
  readFileSync(new URL(`../../selfhost/${path}`, import.meta.url), "utf8");
const stripSpreads = (source: string): string =>
  source.split("\n").filter((l) => !/^[a-z]+@~$/u.test(l)).join("\n");
const bundle = (names: readonly string[]): string =>
  names.map((n) => stripSpreads(read(`${n}.sn`))).join("\n");

interface Ledger {
  readonly deps: readonly string[];
  readonly pf: readonly number[];
  readonly op: readonly number[];
  readonly crash: readonly number[];
  readonly elfExclude?: readonly number[];
}

const CASES: Readonly<Record<string, Ledger>> = {
  tools: { deps: [], pf: [], op: [], crash: [] },
  lexer: {
    deps: ["tools"],
    pf: [],
    op: [30, 44, 48, 49, 51, 52, 54, 56, 57, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73],
    crash: [],
  },
  parser: {
    deps: ["tools"],
    pf: [],
    op: [47, 48, 51, 59, 72, 75, 76, 89, 90, 208, 209, 210, 211, 212, 223, 224, 228, 229, 230, 260, 261, 265, 266, 267, 270, 283, 284],
    crash: [],
  },
  interp: {
    deps: ["tools"],
    // Adjacency port (2026-12-25): the new interp
    // propositions pass the interpreter; the SNIR route
    // still opens on the flat-row forms they exercise.
    // Named PF, never counted as agreement.
    pf: [34, 35, 40, 44, 45, 48, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 89, 90],
    op: [],
    crash: [],
  },
  front: {
    deps: ["tools", "lexer", "parser"],
    pf: [],
    op: [171, 179, 183],
    crash: [],
  },
  phaseio: { deps: [], pf: [], op: [], crash: [] },
  type: {
    deps: ["tools", "lexer", "parser"],
    pf: [],
    op: [41, 90, 110],
    crash: [],
    // tyDec (79): SNIR answers open; the ELF stream
    // recurses past the depth bound and exits 99 by
    // name, so it is excluded from the ELF stream.
    // (Without --stack-size=16000 the SNIR side can
    // crash on stack depth instead: environment-named,
    // not a ledger entry under the gate condition.)
    elfExclude: [79],
  },
  codegen: { deps: ["tools", "lexer", "parser"], pf: [], op: [], crash: [] },
  llvm: { deps: ["tools", "lexer", "parser"], pf: [], op: [], crash: [] },
  main: {
    deps: ["tools", "lexer", "parser", "front", "codegen", "llvm", "phaseio"],
    pf: [4],
    op: [],
    crash: [],
  },
};

for (const [name, ledger] of Object.entries(CASES)) {
  test(`st-compiled: ${name} propositions compiled (SNIR + ELF)`, () => {
    const result = runStCompiled(
      bundle([...ledger.deps, name]),
      read(`${name}.st`),
    );
    const pf = result.rows
      .filter((r) => r.interpPass && r.snir === "open")
      .map((r) => r.index);
    const op = result.rows
      .filter((r) => !r.interpPass && r.snir === "pass")
      .map((r) => r.index);
    const crash = result.rows
      .filter((r) => r.snir === "crash")
      .map((r) => r.index);
    assert.deepEqual(pf, ledger.pf,
      `${name}: interp-pass/compiled-open differs from the named ledger`);
    assert.deepEqual(op, ledger.op,
      `${name}: interp-open/compiled-pass differs from the named ledger`);
    assert.deepEqual(crash, ledger.crash,
      `${name}: compiled crash differs from the named ledger`);

    // Direct ELF: every non-crashing check in one
    // stream, one 0/1 line per proposition.
    const included = result.rows.filter((r) => r.snir !== "crash" && !(ledger.elfExclude ?? []).includes(r.index));
    result.prog.words = checkWords(
      included.map((r) => r.index),
      included.map((r) => r.groupMembers),
    );
    const x = emitX64(result.prog, result.pins);
    const elf = assembleElfX64(x.text);
    assert.deepEqual([...elf.slice(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    const dir = mkdtempSync(join(tmpdir(), "st-compiled-"));
    const elfPath = join(dir, name);
    writeFileSync(elfPath, elf);
    chmodSync(elfPath, 0o755);
    const run = spawnSync(elfPath, [], {
      encoding: "utf8",
      timeout: 60000,
      maxBuffer: 1 << 24,
    });
    assert.equal(run.status, 0,
      `${name}: ELF exit ${run.status} signal ${run.signal}`);
    const got = run.stdout.trim().split("\n").filter(Boolean).map(Number);
    assert.equal(got.length, included.length,
      `${name}: ELF answered ${got.length} of ${included.length} propositions`);
    const diverge = included
      .filter((row, j) => (got[j] === 1) !== (row.snir === "pass"))
      .map((row) => row.index);
    assert.deepEqual(diverge, [],
      `${name}: ELF diverges from SNIR at propositions ${diverge.join(",")}`);
  });
}
