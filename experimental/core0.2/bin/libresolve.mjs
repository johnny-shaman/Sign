// libresolve — host library resolution shared by the
// driver (bin/sign.mjs --direct) and the language server
// (bin/sign-lsp.mjs). One shape everywhere: a spread name
// (`io@~`) resolves to the same-folder package first
// (io.sn beside the input wins), then the --pkgs folder,
// then the standard external libraries in lib/ (operators,
// io, fs). A name with no file is unresolved and named by
// the caller — never silently dropped, never a fallback
// to some other package.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB_DIR = join(HERE, "..", "lib");

/** Standard external libraries: spread name -> lib/ file.
 *  Only these fall through to lib/; any other name must
 *  stand beside the input or in the pkgs folder. */
export const STANDARD_LIBS = {
  operators: "operators.sn",
  "operators.sn": "operators.sn",
  io: "io.sn",
  "io.sn": "io.sn",
  fs: "fs.sn",
  "fs.sn": "fs.sn",
};

/** Package names a source names: @~ spreads (plain and
 *  backtick-spelled) and selective pulls (`say @ io@`),
 *  whose package must resolve so the reader's stop is
 *  diagnosed against a real package, not a missing one. */
export function directives(source) {
  const names = [];
  for (const line of source.split("\n")) {
    const m = /^`([^`]+)`@~$/u.exec(line.trim()) ??
      /^([A-Za-z_][A-Za-z0-9_]*)@~$/u.exec(line.trim());
    if (m) names.push(m[1]);
    for (const pull of line.matchAll(/@\s*([A-Za-z_][A-Za-z0-9_]*)@/gu)) {
      names.push(pull[1]);
    }
  }
  return names;
}

/** Candidate paths for one package name, in winning
 *  order: same folder, pkgs folder, standard lib/. */
export function candidatePaths(name, dir, pkgsDir) {
  const file = name.endsWith(".sn") ? name : `${name}.sn`;
  const candidates = [];
  if (dir !== null && dir !== undefined) {
    candidates.push(join(dir, file));
    candidates.push(join(dir, name));
  }
  if (pkgsDir !== null && pkgsDir !== undefined && pkgsDir !== dir) {
    candidates.push(join(pkgsDir, file));
    candidates.push(join(pkgsDir, name));
  }
  const standard = STANDARD_LIBS[name];
  if (standard !== undefined) candidates.push(join(LIB_DIR, standard));
  return candidates;
}

/** Resolve every package the input spreads, transitively
 *  (a resolved package's own spreads queue behind it, in
 *  the same folder shape). Returns the imports map the
 *  reader consumes, where each name was found, and the
 *  names that resolved nowhere. */
export function resolveImportsForFile(inputPath, source, pkgsDir = null) {
  const dir = dirname(inputPath);
  const imports = new Map();
  const resolvedPaths = new Map();
  const unresolved = [];
  const queue = directives(source);
  const seen = new Set();
  while (queue.length > 0) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    let found = null;
    for (const path of candidatePaths(name, dir, pkgsDir)) {
      if (path === inputPath) continue; // a file is not its own package
      if (existsSync(path)) { found = path; break; }
    }
    if (found === null) {
      unresolved.push(name);
      continue;
    }
    const text = readFileSync(found, "utf8");
    imports.set(name, text);
    resolvedPaths.set(name, found);
    queue.push(...directives(text));
  }
  return { imports, resolvedPaths, unresolved };
}
