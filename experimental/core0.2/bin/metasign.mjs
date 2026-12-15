// metasign — per-folder assembly declaration (linker-script
// shape), read by the driver, never spread into the program.
//
// One file per folder, metasign.sn, defining one structure:
//
//   #metasign:
//     entry: `main`
//     modules: [`tools` `lexer` `parser`]
//     face: [`bytes` `ir`]
//
// entry names the folder's main file (the entry point is a
// file, not a function); modules is the spread order of the
// folder's files (first-wins definition resolution makes
// order semantic, so it is declared, not directory order);
// face is the exported names the folder promises. Names are
// string literals, as in lib/operators.sn: the file is an
// ordinary Sign structure, no reserved words.
//
// Smallest slice: these three fields only. An unknown field
// is a loud refusal, never silently ignored — sections,
// operators, numbers, memory/devices, trust, targets and
// assert join by later slices, each wired to its mechanism.
// A folder without metasign.sn is a plain package folder
// (previous behaviour, unchanged).
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

export const METASIGN_FILE = "metasign.sn";
const FIELDS = ["entry", "modules", "face"];
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function fail(where, msg) {
  throw new Error(`metasign ${where}: ${msg}`);
}

/** Parse metasign.sn text into { entry, modules, face }.
 *  Loud on anything outside the slice: unknown or duplicate
 *  fields, missing fields, non-name values, duplicate
 *  module/face names, the entry listed as a module. */
export function parseMetasign(text, where = METASIGN_FILE) {
  const fields = new Map();
  let inStruct = false;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (!line.trim() || line.startsWith("`")) continue; // comment / blank
    if (!inStruct) {
      if (/^#?metasign\s*:\s*$/.test(line)) { inStruct = true; continue; }
      fail(where, `expected the metasign structure, got: ${line.trim()}`);
    }
    const m = line.match(/^\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.+?)\s*$/);
    if (!m) fail(where, `unreadable field line: ${line.trim()}`);
    const [, field, value] = m;
    if (!FIELDS.includes(field)) {
      fail(where, `unknown field ${field} (this slice reads ${FIELDS.join("/")}; ` +
        `sections/operators/numbers/trust/targets are later slices, not ignored)`);
    }
    if (fields.has(field)) fail(where, `duplicate field ${field}`);
    fields.set(field, value);
  }
  if (!inStruct) fail(where, "no metasign structure found");
  for (const f of FIELDS) if (!fields.has(f)) fail(where, `missing field ${f}`);

  const nameOf = (tok, field) => {
    const m = tok.match(/^`([A-Za-z_][A-Za-z0-9_]*)`$/);
    if (!m) fail(where, `${field} names are string literals, got: ${tok}`);
    return m[1];
  };
  const listOf = (field) => {
    const v = fields.get(field);
    const m = v.match(/^\[(.*)\]$/);
    if (!m) fail(where, `${field} is a bracketed name list, got: ${v}`);
    const toks = m[1].trim() ? m[1].trim().split(/\s+/) : [];
    const names = toks.map((t) => nameOf(t, field));
    if (new Set(names).size !== names.length) fail(where, `${field} has a duplicate name`);
    return names;
  };
  const entry = nameOf(fields.get("entry"), "entry");
  const modules = listOf("modules");
  const face = listOf("face");
  if (modules.includes(entry)) fail(where, `entry ${entry} is also listed as a module`);
  if (modules.includes("metasign")) fail(where, "metasign is assembly, not a module");
  if (face.length === 0) fail(where, "face promises no exported name");
  return { entry, modules, face };
}

/** The folder's metasign, or null for a plain package folder. */
export function readMetasign(dir) {
  const path = join(dir, METASIGN_FILE);
  if (!existsSync(path)) return null;
  return parseMetasign(readFileSync(path, "utf8"), path);
}

/** Check the declaration against the folder and the entry
 *  source: module files exist, the entry's @~ spread order
 *  agrees with modules (both writings stand in this slice,
 *  asserted equal), and every face name is defined in the
 *  entry or a module. Loud on any disagreement. */
export function checkMetasign(dir, meta, entrySource) {
  const where = join(dir, METASIGN_FILE);
  const sources = [entrySource];
  for (const name of meta.modules) {
    const path = join(dir, `${name}.sn`);
    if (!existsSync(path)) fail(where, `module ${name} has no file ${path}`);
    sources.push(readFileSync(path, "utf8"));
  }
  const spread = [...entrySource.matchAll(/^([A-Za-z_][A-Za-z0-9_]*)@~/gm)].map((m) => m[1]);
  if (spread.join(" ") !== meta.modules.join(" ")) {
    fail(where, `modules [${meta.modules.join(" ")}] disagree with the entry spread ` +
      `[${spread.join(" ")}] in ${meta.entry}.sn`);
  }
  for (const name of meta.face) {
    const def = new RegExp(`^#?${name}\\s*[:?]`, "m");
    if (!sources.some((s) => def.test(s))) {
      fail(where, `face name ${name} is not defined in ${meta.entry}.sn or its modules`);
    }
  }
  return meta;
}

/** If pkgsDir carries a metasign whose entry is the source
 *  being compiled, validate it and return it; otherwise
 *  null (plain folder, or another entry borrowing the
 *  folder as packages — metasign governs its own assembly
 *  only in this slice). */
export function metasignFor(pkgsDir, srcPath) {
  if (!pkgsDir) return null;
  const meta = readMetasign(pkgsDir);
  if (!meta) return null;
  if (basename(srcPath) !== `${meta.entry}.sn`) return null;
  return checkMetasign(pkgsDir, meta, readFileSync(srcPath, "utf8"));
}
