// Generate src/operators.ts from lib/operators.sn — the operator
// table's home is the Sign structure; this script is the bridge
// until the reader itself is Sign-written. Run after editing
// lib/operators.sn: node bin/make-operators.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "lib/operators.sn"), "utf8");

export function parseOperators(text) {
  const rows = [];
  let current = undefined;
  for (const line of text.split(/\r?\n/u)) {
    const field = /^ {2}([A-Za-z_][A-Za-z0-9_]*):$/u.exec(line);
    if (field !== null) {
      current = { arrow: field[1] };
      rows.push(current);
      continue;
    }
    const kv = /^ {4}([A-Za-z_][A-Za-z0-9_]*): (.+)$/u.exec(line);
    if (kv !== null && current !== undefined) {
      const raw = kv[2].trim();
      current[kv[1]] = raw.startsWith("`") ? raw.slice(1, -1) : Number(raw);
    }
  }
  for (const row of rows) {
    for (const key of ["spelling", "tier", "assoc", "arrow", "chain", "plain", "range", "code"]) {
      if (row[key] === undefined) throw new Error(`operators.sn: ${row.arrow} is missing ${key}`);
    }
    if (row.assoc !== "left" && row.assoc !== "right") {
      throw new Error(`operators.sn: ${row.arrow} assoc must be left or right`);
    }
  }
  return rows;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rows = parseOperators(src);
  const body = rows
    .map((r) => `  { spelling: ${JSON.stringify(r.spelling)}, tier: ${r.tier}, assoc: ${JSON.stringify(r.assoc)}, arrow: ${JSON.stringify(r.arrow)}, chain: ${r.chain === 1}, plain: ${r.plain === 1}, range: ${r.range === 1}, code: ${r.code} },`)
    .join("\n");
  writeFileSync(join(root, "src/operators.ts"), `/**
 * The operator table, generated from lib/operators.sn by
 * bin/make-operators.mjs — do not edit by hand. The table's
 * home is the Sign structure in operators.sn (2026-12-12
 * separation); the reader derives its tiers, names, and
 * families from this data. A test parses operators.sn and
 * checks this table against it, so the two cannot drift.
 */

export interface OperatorRow {
  readonly spelling: string;
  readonly tier: number;
  readonly assoc: "left" | "right";
  readonly arrow: string;
  /** Equality family: right-associative chain (2026-12-04). */
  readonly chain: boolean;
  /** Point-free reads as a plain two-argument function (R32). */
  readonly plain: boolean;
  /** The tier-12 range family. */
  readonly range: boolean;
  /** The mini parser's tree operator code: the spelling's
   *  character codes composed (== is 6161, ~+ is 12643). */
  readonly code: number;
}

export const OPERATOR_TABLE: readonly OperatorRow[] = [
${body}
];
`);
  console.log(`src/operators.ts: ${rows.length} operators from lib/operators.sn`);
}
