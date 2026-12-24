import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { runStTest } from "../src/sttest.js";

/**
 * Handwritten whole-selfhost tests (2026-12-24 ruling:
 * "書きましょう"). The propositions live in
 * selfhost/tests/<name>.st — separate from selfhost/<name>.st,
 * which is still the generated type header the compiler
 * consumes. Replacing the header form is a consumer-side
 * migration, not done here; the two coexist by directory.
 *
 * A proposition that does not pass is an open proposition:
 * it stays in the .st file and is named in
 * selfhost/tests/open-ledger.json with its reason class.
 * An unlisted failure, or a listed one that starts passing,
 * fails this test — the ledger is exact, never silently
 * stale. codegen/llvm/main bundles do not yet read in the
 * TS parser (named READ-FAILs); their ledger entry is the
 * exact parse error, so the day they read, this test says so.
 */

const read = (path: string): string =>
  readFileSync(new URL(`../../selfhost/${path}`, import.meta.url), "utf8");
const stripSpreads = (source: string): string =>
  source.split("\n").filter((l) => !/^[a-z]+@~$/u.test(l)).join("\n");
const bundle = (names: readonly string[]): string =>
  names.map((n) => stripSpreads(read(`${n}.sn`))).join("\n");
const ownDefs = (name: string): string[] =>
  [...read(`${name}.sn`).matchAll(/^#?([A-Za-z_][A-Za-z0-9_]*) :/gmu)].map((m) => m[1] as string);

interface LedgerEntry {
  readonly open?: readonly { readonly text: string; readonly reason: string }[];
  readonly parseError?: string;
}
const ledger = JSON.parse(read("tests/open-ledger.json")) as Record<string, LedgerEntry>;

/** name -> [deps, covered ratchet (own definitions)] */
const CASES: Readonly<Record<string, readonly [readonly string[], number]>> = {
  tools: [[], 41],
  lexer: [["tools"], 68],
  parser: [["tools"], 262],
  interp: [["tools"], 29],
  front: [["tools", "lexer", "parser"], 151],
  phaseio: [[], 146],
  type: [["tools", "lexer", "parser"], 136],
  codegen: [["tools", "lexer", "parser"], 0],
  llvm: [["tools", "lexer", "parser"], 0],
  main: [["tools", "lexer", "parser", "front", "codegen", "llvm", "phaseio"], 0],
};

for (const [name, [deps, coveredMin]] of Object.entries(CASES)) {
  test(`st-whole: ${name} handwritten propositions`, () => {
    const entry = ledger[name];
    assert.ok(entry !== undefined, `${name}: no ledger entry`);
    let result;
    try {
      result = runStTest(bundle([...deps, name]), read(`tests/${name}.st`));
    } catch (error) {
      assert.equal(
        error instanceof Error ? error.message : String(error),
        entry.parseError,
        `${name}: bundle parse error differs from the named ledger`,
      );
      return;
    }
    assert.equal(entry.parseError, undefined, `${name}: bundle reads now; update the ledger`);
    const open = result.tests.filter((t) => !t.pass).map((t) => t.text);
    assert.deepEqual(
      [...open].sort(),
      (entry.open ?? []).map((o) => o.text).sort(),
      `${name}: open propositions differ from the named ledger`,
    );
    assert.ok(result.tests.some((t) => t.pass), `${name}: no passing proposition`);
    const own = ownDefs(name);
    const covered = own.filter((n) => result.coverage.covered.includes(n));
    assert.ok(
      covered.length >= coveredMin,
      `${name}: covered ${covered.length}/${own.length} below ratchet ${coveredMin}`,
    );
  });
}
