// option.ms — per-folder assembly/settings declaration
// (linker-script shape), read by the driver, never spread
// into the program. (The module keeps its metasign.mjs
// name in this slice; the declaration file is option.ms,
// legacy metasign.ms / metasign.sn still read, more than
// one spelling in a folder is a loud ambiguity.)
//
//   #option:
//     entry: `main`
//     modules: [`tools` `lexer` `parser`]
//     face: [`bytes` `ir`]
//     options:
//       target: `wasm`
//       mode: `split`
//     linker:
//       cc: `clang`
//       args: [`-O2` `-lpthread` `-lm`]
//     targets:
//       x64:
//         triple: `x86_64-pc-linux-gnu`
//         datalayout: `e-m:e-...`
//
// The *.ms format is a yaml-equivalent expression: indented
// maps, block or flow lists, and string/number/bool/null
// scalars — the same data yaml carries, spelled as a Sign
// structure (names as string literals, as in
// lib/operators.sn; no reserved words). Because it can
// carry nested maps, it carries compiler options, the
// linker, and per-architecture target descriptions beside
// the assembly proper: entry names the folder's main file
// (the entry point is a file, not a function), modules is
// the spread order (first-wins makes order semantic), face
// is the exported names the folder promises.
//
// Hierarchy: a child folder's option.ms wins over its
// parent's, field by field (options/linker per key,
// targets per architecture per key); a folder without one
// follows its parent for settings. Assembly (entry/
// modules/exports) is the folder's own: it comes from the
// folder's file or a file it imports, never silently from
// an ancestor. imports: [`path.ms`] pulls another *.ms in
// at lower priority (the importing file wins; cycles are
// loud), so architecture descriptions can live in their
// own file and be imported where they apply. exports is
// the promised face (face is the legacy spelling; both
// present is loud).
//
// options.target/mode/out/st/quiet/llvm are driver
// defaults, so a declared folder needs no command-line
// options at all (an explicit CLI flag still wins, the
// nearer writing); out/st paths are relative to the
// metasign folder. options.opt is carried and named in the IR
// header (applying it to the emitter is a later slice, not
// silently pretended). linker and targets describe how IR
// for an architecture is headed and linked; the driver
// names them in the header, linking stays clang/lld's job.
// An unknown field at any level is a loud refusal, never
// silently ignored — sections, operators, numbers, trust
// and assert join by later slices, each wired to its
// mechanism. A folder without a metasign file is a plain
// package folder (previous behaviour, unchanged).
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export const OPTION_FILE = "option.ms";
export const OPTION_FILES = ["option.ms", "metasign.ms", "metasign.sn"];
export const METASIGN_FILE = OPTION_FILE;
export const METASIGN_FILES = OPTION_FILES;
const FIELDS = ["entry", "modules", "face", "exports", "imports", "options", "linker", "targets", "types"];
const TARGET_NAMES = ["wasm", "x64", "aarch64", "riscv64"];
const MODES = ["direct", "cut", "split"];
const OPTS = ["O0", "O1", "O2", "O3"];
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function fail(where, msg) {
  throw new Error(`option.ms ${where}: ${msg}`);
}

// --- yaml-equivalent subset parser -------------------------
// Node shapes: { scalar, quoted } | [node...] | Map<key,node>.
// Indentation is structure (tab counts as two spaces);
// backtick lines are comments, as in Sign source.

function scalarNode(tok, where) {
  const t = tok.trim();
  const quoted = t.match(/^`([^`]*)`$/) || t.match(/^"([^"]*)"$/) || t.match(/^'([^']*)'$/);
  if (quoted) return { scalar: quoted[1], quoted: true };
  if (/^-?\d+$/.test(t)) return { scalar: Number(t), quoted: false };
  if (t === "true" || t === "false") return { scalar: t === "true", quoted: false };
  if (t === "null" || t === "~") return { scalar: null, quoted: false };
  if (/^[^\s\[\]{},]+$/.test(t)) return { scalar: t, quoted: false };
  fail(where, `unreadable scalar: ${tok}`);
}

function flowList(text, where) {
  const inner = text.slice(1, -1).trim();
  if (!inner) return [];
  const toks = [];
  let cur = "", quote = null;
  for (const ch of inner) {
    if (quote) { cur += ch; if (ch === quote) quote = null; }
    else if (ch === "`" || ch === '"' || ch === "'") { quote = ch; cur += ch; }
    else if (ch === "," || /\s/.test(ch)) {
      if (cur) { toks.push(cur); cur = ""; }
    } else cur += ch;
  }
  if (quote) fail(where, `unterminated string in list: ${text}`);
  if (cur) toks.push(cur);
  return toks.map((t) => scalarNode(t, where));
}

function valueNode(text, where) {
  const t = text.trim();
  if (t.startsWith("[") && t.endsWith("]")) return flowList(t, where);
  return scalarNode(t, where);
}

function parseTree(text, where) {
  const lines = [];
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (!line.trim() || line.trimStart().startsWith("`")) continue;
    const indent = line.match(/^[ \t]*/)[0].replace(/\t/g, "  ").length;
    lines.push({ indent, text: line.trim() });
  }
  if (!lines.length || lines[0].indent !== 0 ||
      !/^#?(option|metasign)\s*:\s*$/.test(lines[0].text)) {
    fail(where, "expected the option structure (#option:)");
  }
  let i = 1;
  const parseBlock = (minIndent) => {
    if (i >= lines.length || lines[i].indent < minIndent) {
      fail(where, "expected an indented block");
    }
    const indent = lines[i].indent;
    if (lines[i].text.startsWith("- ") || lines[i].text === "-") {
      const list = [];
      while (i < lines.length && lines[i].indent === indent &&
             (lines[i].text.startsWith("- ") || lines[i].text === "-")) {
        const item = lines[i].text.slice(1).trim();
        if (!item) fail(where, "nested block list items are outside the *.ms subset");
        list.push(valueNode(item, where));
        i++;
      }
      return list;
    }
    const map = new Map();
    while (i < lines.length && lines[i].indent === indent) {
      const m = lines[i].text.match(/^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/);
      if (!m) fail(where, `unreadable field line: ${lines[i].text}`);
      const [, key, rest] = m;
      if (map.has(key)) fail(where, `duplicate field ${key}`);
      i++;
      if (rest) map.set(key, valueNode(rest, where));
      else if (i < lines.length && lines[i].indent > indent) {
        map.set(key, parseBlock(indent + 1));
      } else fail(where, `field ${key} has no value`);
    }
    return map;
  };
  const root = parseBlock(1);
  if (i !== lines.length) fail(where, `unreadable line: ${lines[i].text}`);
  if (!(root instanceof Map)) fail(where, "option is a structure of fields");
  return root;
}

// --- schema ------------------------------------------------

function asMap(node, field, where) {
  if (!(node instanceof Map)) fail(where, `${field} is a nested structure`);
  return node;
}
function asList(node, field, where) {
  if (!Array.isArray(node)) fail(where, `${field} is a list`);
  return node;
}
function scalarOf(node, field, where, quotedOnly = false) {
  if (!node || typeof node !== "object" || !("scalar" in node)) {
    fail(where, `${field} is a scalar value`);
  }
  if (quotedOnly && !node.quoted) {
    fail(where, `${field} names are string literals, got: ${node.scalar}`);
  }
  return node.scalar;
}
function stringOf(node, field, where) {
  const v = scalarOf(node, field, where);
  if (typeof v !== "string" || /[\u0000-\u001f]/.test(v)) {
    fail(where, `${field} is a string, got: ${v}`);
  }
  return v;
}
function nameList(node, field, where) {
  const names = asList(node, field, where).map((n) => {
    const v = scalarOf(n, field, where, true);
    if (typeof v !== "string" || !NAME.test(v)) {
      fail(where, `${field} names are identifiers, got: ${v}`);
    }
    return v;
  });
  if (new Set(names).size !== names.length) fail(where, `${field} has a duplicate name`);
  return names;
}
function checkKeys(map, allowed, field, where) {
  for (const k of map.keys()) {
    if (!allowed.includes(k)) {
      fail(where, `unknown field ${field}.${k} (this slice reads ${allowed.join("/")})`);
    }
  }
}
function enumOf(map, key, allowed, field, where) {
  if (!map.has(key)) return undefined;
  const v = stringOf(map.get(key), `${field}.${key}`, where);
  if (!allowed.includes(v)) {
    fail(where, `${field}.${key} is one of ${allowed.join("|")}, got: ${v}`);
  }
  return v;
}

function boolOf(map, key, field, where) {
  if (!map.has(key)) return undefined;
  const v = scalarOf(map.get(key), `${field}.${key}`, where);
  if (typeof v !== "boolean") fail(where, `${field}.${key} is true or false, got: ${v}`);
  return v;
}
function pathOf(map, key, field, where) {
  if (!map.has(key)) return undefined;
  const v = stringOf(map.get(key), `${field}.${key}`, where);
  if (!/^[A-Za-z0-9_./-]+$/.test(v)) fail(where, `${field}.${key} is a path, got: ${v}`);
  return v;
}

function parseOptions(node, where) {
  const map = asMap(node, "options", where);
  checkKeys(map, ["target", "mode", "opt", "out", "st", "quiet", "llvm"], "options", where);
  const out = {};
  const target = enumOf(map, "target", TARGET_NAMES, "options", where);
  const mode = enumOf(map, "mode", MODES, "options", where);
  const opt = enumOf(map, "opt", OPTS, "options", where);
  if (target) out.target = target;
  if (mode) out.mode = mode;
  if (opt) out.opt = opt;
  const outPath = pathOf(map, "out", "options", where);
  const stPath = pathOf(map, "st", "options", where);
  if (outPath) out.out = outPath;
  if (stPath) out.st = stPath;
  const quiet = boolOf(map, "quiet", "options", where);
  const llvm = boolOf(map, "llvm", "options", where);
  if (quiet !== undefined) out.quiet = quiet;
  if (llvm !== undefined) out.llvm = llvm;
  if (!Object.keys(out).length) fail(where, "options declares nothing");
  return out;
}

function parseLinker(node, where) {
  const map = asMap(node, "linker", where);
  checkKeys(map, ["cc", "args", "sysroot"], "linker", where);
  const out = {};
  if (map.has("cc")) {
    out.cc = stringOf(map.get("cc"), "linker.cc", where);
    if (!/^[A-Za-z0-9_./-]+$/.test(out.cc)) fail(where, `linker.cc is a command name, got: ${out.cc}`);
  }
  if (map.has("args")) {
    out.args = asList(map.get("args"), "linker.args", where)
      .map((n) => stringOf(n, "linker.args", where));
  }
  if (map.has("sysroot")) out.sysroot = stringOf(map.get("sysroot"), "linker.sysroot", where);
  if (!Object.keys(out).length) fail(where, "linker declares nothing");
  return out;
}

// types: management of the type-pin library (typecarry.ts).
// library names the pin file, enable turns the carry on or
// off, scope lists the names it may assert for (absent:
// every name in the library). It only narrows what may
// assert; an open pin is never promoted by declaration.
function parseTypes(node, where) {
  const map = asMap(node, "types", where);
  checkKeys(map, ["library", "enable", "scope"], "types", where);
  const out = {};
  const library = pathOf(map, "library", "types", where);
  if (library) out.library = library;
  const enable = boolOf(map, "enable", "types", where);
  if (enable !== undefined) out.enable = enable;
  if (map.has("scope")) out.scope = nameList(map.get("scope"), "types.scope", where);
  if (!Object.keys(out).length) fail(where, "types declares nothing");
  return out;
}

function parseTargets(node, where) {
  const map = asMap(node, "targets", where);
  const out = {};
  for (const [arch, desc] of map) {
    if (!TARGET_NAMES.includes(arch)) {
      fail(where, `unknown target architecture ${arch} (${TARGET_NAMES.join("|")})`);
    }
    const d = asMap(desc, `targets.${arch}`, where);
    checkKeys(d, ["triple", "datalayout", "cpu", "features"], `targets.${arch}`, where);
    const entry = {};
    for (const k of ["triple", "datalayout", "cpu", "features"]) {
      if (d.has(k)) {
        entry[k] = stringOf(d.get(k), `targets.${arch}.${k}`, where);
        if (!/^[A-Za-z0-9_.,:+-]+$/.test(entry[k])) {
          fail(where, `targets.${arch}.${k} has unreadable characters: ${entry[k]}`);
        }
      }
    }
    if (arch !== "wasm" && (!entry.triple || !entry.datalayout)) {
      fail(where, `targets.${arch} describes triple and datalayout together`);
    }
    out[arch] = entry;
  }
  if (!Object.keys(out).length) fail(where, "targets declares no architecture");
  return out;
}

/** Parse one option.ms text into a partial declaration.
 *  A file may declare settings only (options/linker/
 *  targets/imports); assembly fields are validated after
 *  imports and hierarchy merge. Loud outside the slice. */
export function parseOption(text, where = OPTION_FILE) {
  const root = parseTree(text, where);
  for (const k of root.keys()) {
    if (!FIELDS.includes(k)) {
      fail(where, `unknown field ${k} (this slice reads ${FIELDS.join("/")}; ` +
        `sections/operators/numbers/trust are later slices, not ignored)`);
    }
  }
  if (root.has("face") && root.has("exports")) {
    fail(where, "both face and exports present; one writing (exports)");
  }
  const meta = {};
  if (root.has("entry")) {
    const entry = scalarOf(root.get("entry"), "entry", where, true);
    if (typeof entry !== "string" || !NAME.test(entry)) {
      fail(where, `entry is an identifier, got: ${entry}`);
    }
    meta.entry = entry;
  }
  if (root.has("modules")) meta.modules = nameList(root.get("modules"), "modules", where);
  const faceNode = root.get("exports") ?? root.get("face");
  if (faceNode) {
    meta.face = nameList(faceNode, "exports", where);
    if (meta.face.length === 0) fail(where, "exports promises no exported name");
  }
  if (root.has("imports")) {
    meta.imports = asList(root.get("imports"), "imports", where).map((n) => {
      const v = scalarOf(n, "imports", where, true);
      if (typeof v !== "string" || !/^[A-Za-z0-9_./-]+\.ms$/.test(v)) {
        fail(where, `imports are *.ms paths, got: ${v}`);
      }
      return v;
    });
    if (new Set(meta.imports).size !== meta.imports.length) {
      fail(where, "imports has a duplicate path");
    }
  }
  if (meta.entry && meta.modules?.includes(meta.entry)) {
    fail(where, `entry ${meta.entry} is also listed as a module`);
  }
  if (meta.modules?.includes("metasign") || meta.modules?.includes("option")) {
    fail(where, "option is assembly, not a module");
  }
  if (root.has("options")) meta.options = parseOptions(root.get("options"), where);
  if (root.has("linker")) meta.linker = parseLinker(root.get("linker"), where);
  if (root.has("targets")) meta.targets = parseTargets(root.get("targets"), where);
  if (root.has("types")) meta.types = parseTypes(root.get("types"), where);
  if (!Object.keys(meta).length) fail(where, "option declares nothing");
  return meta;
}

function validateAssembly(meta, where) {
  const present = ["entry", "modules", "face"].filter((f) => meta[f] !== undefined);
  if (present.length && present.length !== 3) {
    fail(where, `assembly declares entry/modules/exports together, got ${present.join("/")}`);
  }
  if (meta.entry && meta.modules.includes(meta.entry)) {
    fail(where, `entry ${meta.entry} is also listed as a module`);
  }
  return meta;
}

/** Parse a complete assembly declaration (legacy entry
 *  point; settings-only files go through readMetasign). */
export function parseMetasign(text, where = OPTION_FILE) {
  const meta = parseOption(text, where);
  for (const f of ["entry", "modules", "face"]) {
    if (meta[f] === undefined && !meta.imports) fail(where, `missing field ${f}`);
  }
  return validateAssembly(meta, where);
}

/** Merge declarations: overlay wins field by field.
 *  options/linker merge per key, targets per architecture
 *  per key; assembly fields replace whole. This is the
 *  child-over-parent and importer-over-imported rule;
 *  bin/option.sn carries the same merge in Sign. */
export function mergeOption(base, overlay) {
  if (!base) return overlay;
  if (!overlay) return base;
  const out = { ...base, ...overlay };
  if (base.options || overlay.options) out.options = { ...base.options, ...overlay.options };
  if (base.linker || overlay.linker) out.linker = { ...base.linker, ...overlay.linker };
  // types merges per key like options; scope replaces whole.
  if (base.types || overlay.types) out.types = { ...base.types, ...overlay.types };
  if (base.targets || overlay.targets) {
    out.targets = { ...base.targets };
    for (const [arch, desc] of Object.entries(overlay.targets ?? {})) {
      out.targets[arch] = { ...out.targets[arch], ...desc };
    }
  }
  delete out.imports;
  return out;
}

/** The folder's option file path, or null. More than one
 *  spelling present is a loud ambiguity. */
export function metasignPath(dir) {
  const found = OPTION_FILES.map((f) => join(dir, f)).filter((p) => existsSync(p));
  if (found.length > 1) fail(dir, `both ${found.map((p) => basename(p)).join(" and ")} present; one writing per folder`);
  return found[0] ?? null;
}
export const optionPath = metasignPath;

function readOptionFile(path, seen) {
  const real = resolve(path);
  if (seen.has(real)) fail(path, `import cycle through ${real}`);
  if (!existsSync(real)) fail(path, `imported option file does not exist: ${real}`);
  seen.add(real);
  let meta = parseOption(readFileSync(real, "utf8"), real);
  const imports = meta.imports ?? [];
  delete meta.imports;
  // Earlier imports win over later ones; the importing
  // file wins over all of them.
  for (const rel of [...imports].reverse()) {
    meta = mergeOption(readOptionFile(join(dirname(real), rel), seen), meta);
  }
  seen.delete(real);
  return meta;
}

/** The folder's declaration, or null for a plain folder.
 *  Settings inherit from ancestors (nearest wins per
 *  field); assembly comes only from the folder's own file
 *  or its imports. A settings-only result has no entry. */
export function readMetasign(dir) {
  const localPath = metasignPath(dir);
  let settings = null;
  const ancestors = [];
  for (let d = dirname(resolve(dir)); ; d = dirname(d)) {
    ancestors.push(d);
    if (dirname(d) === d) break;
  }
  for (const d of ancestors.reverse()) {
    const p = metasignPath(d);
    if (!p) continue;
    const m = readOptionFile(p, new Set());
    delete m.entry; delete m.modules; delete m.face;
    if (Object.keys(m).length) settings = mergeOption(settings, m);
  }
  if (!localPath) return settings;
  const local = readOptionFile(localPath, new Set());
  return validateAssembly(mergeOption(settings, local), localPath);
}
export const readOption = readMetasign;

/** Check the assembly against the folder and entry source:
 *  module files exist, @~ spread order agrees with
 *  modules, every exported name is defined. Settings-only
 *  declarations have nothing to check. */
export function checkMetasign(dir, meta, entrySource) {
  if (!meta.entry) return meta;
  const where = metasignPath(dir) ?? join(dir, OPTION_FILE);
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
      fail(where, `exported name ${name} is not defined in ${meta.entry}.sn or its modules`);
    }
  }
  return meta;
}

/** The declaration governing srcPath in pkgsDir: its own
 *  assembly when the source is the entry, settings-only
 *  when no assembly is declared for the folder, null when
 *  another entry's assembly is being borrowed. */
export function metasignFor(pkgsDir, srcPath) {
  if (!pkgsDir) return null;
  const meta = readMetasign(pkgsDir);
  if (!meta) return null;
  if (!meta.entry) return meta;
  if (basename(srcPath) !== `${meta.entry}.sn`) return null;
  return checkMetasign(pkgsDir, meta, readFileSync(srcPath, "utf8"));
}
export const optionFor = metasignFor;
