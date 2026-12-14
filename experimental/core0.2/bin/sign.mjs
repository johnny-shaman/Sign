#!/usr/bin/env node
// sign — compiler driver for the fixpoint Sign compiler.
//
// The compiler inside is the self-hosted fixpoint binary
// (llvm.sn wired into main.sn with kp bare twins: C1 == C2
// byte-identical via the native split ladder, 2026-12-14,
// 2,748,640B, sha256 6ea2fc9d…; see bin/README.md),
// embedded as base64
// text in compiler-wasm.mjs and sha256-checked before use.
// This driver only feeds inputs and carries phase files; all
// compilation is done by the Sign-written compiler itself.
//
// Usage:
//   sign input.sn [-o out.wasm] [--st file.st] [--pkgs dir]
//                  [--split | --cut] [--quiet]
//   sign --llvm input.sn [-o out.ll] [--pkgs dir] [--quiet]
//   sign --version | --help
//
// Modes:
//   direct (default)  one compiler instance, bytes export.
//   --llvm            one compiler instance, ir export: LLVM
//                     IR text from the Sign-written emitter
//                     (llvm.sn, wired into main.sn). Direct
//                     mode only; --split/--cut phase files
//                     carry stage1 for bytes generation, not
//                     ir (named limit).
//   --cut             stage1 -> analysis -> gen, each in a
//                     fresh process/heap (phase files).
//   --split           per-package stage1 in fresh processes,
//                     stub main, merge, then --cut gen.
//                     The bundle-scale path (needs --pkgs).
//
// Exit codes: 0 ok, 1 compile/IO failure, 2 usage error.
import { readFileSync, writeFileSync, readdirSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { COMPILER_SHA256, COMPILER_SIZE, INPUT_CELLS, compilerBytes } from "./compiler-wasm.mjs";
import { serializeStage1, deserializeStage1, mergeStage1, decodeStage1 } from "./phaseio.mjs";

const SELF = fileURLToPath(import.meta.url);
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const tc = (t) => [...t].map((c) => c.codePointAt(0));

// ---- compiler instance -------------------------------------------
function readUleb(b, i) { let v = 0, s = 0; for (;;) { const c = b[i++]; v |= (c & 127) << s; s += 7; if (!(c & 128)) break; } return [v, i]; }
function uleb(v) { const o = []; do { let c = v & 127; v >>>= 7; if (v) c |= 128; o.push(c); } while (v); return o; }
// Export the two runtime globals the host needs to observe and
// steer the bump heap (heapTop) and delay stack (delayTop).
function patchGlobals(wasm) {
  const bytes = Array.from(wasm); let i = 8;
  while (i < bytes.length) {
    const id = bytes[i]; const [size, j] = readUleb(bytes, i + 1);
    if (id === 7) {
      const [count, k] = readUleb(bytes, j); const end = j + size; const extra = [];
      for (const [n, x] of [["heapTop", 0], ["delayTop", 1]]) {
        const nb = Array.from(Buffer.from(n));
        extra.push(...uleb(nb.length), ...nb, 3, ...uleb(x));
      }
      const p = [...uleb(count + 2), ...bytes.slice(k, end), ...extra];
      return new Uint8Array([...bytes.slice(0, i), 7, ...uleb(p.length), ...p, ...bytes.slice(end)]);
    }
    i = j + size;
  }
  throw new Error("compiler wasm has no export section");
}

function instantiate() {
  const bytes = compilerBytes();
  if (bytes.length !== COMPILER_SIZE || sha256(bytes) !== COMPILER_SHA256) {
    throw new Error(`embedded compiler failed sha256 check (want ${COMPILER_SHA256})`);
  }
  const inst = new WebAssembly.Instance(new WebAssembly.Module(patchGlobals(bytes)), {});
  const memory = inst.exports.memory;
  const mem = () => new DataView(memory.buffer);
  // Input sequences live high in memory, clear of the heap and
  // of the delay stack descending from 8 GiB.
  let top = 1800000000;
  if (memory.buffer.byteLength < 1900000000) {
    memory.grow(BigInt(Math.ceil((1900000000 - memory.buffer.byteLength) / 65536)));
  }
  const putCodes = (codes) => {
    top -= 8 * (codes.length + 1) + 8192;
    mem().setBigInt64(top, BigInt(codes.length), true);
    codes.forEach((c, i) => mem().setBigInt64(top + 8 * (i + 1), BigInt(c), true));
    return top;
  };
  const setInputs = (src, pkgs, st) => {
    const bundle = [];
    for (const [name, source] of Object.entries(pkgs ?? {})) {
      const nc = tc(name); const sc = tc(source);
      bundle.push(nc.length, ...nc, sc.length, ...sc);
    }
    mem().setBigInt64(INPUT_CELLS.pkgs, BigInt(putCodes(bundle)), true);
    mem().setBigInt64(INPUT_CELLS.src, BigInt(putCodes(tc(src))), true);
    mem().setBigInt64(INPUT_CELLS.stText, BigInt(putCodes(tc(st ?? ""))), true);
  };
  const readBytes = (addr) => {
    const len = Number(mem().getBigInt64(Number(addr), true));
    if (!(len >= 0) || len > 500000000) throw new Error(`implausible output length ${len}`);
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) out[i] = Number(mem().getBigInt64(Number(addr) + 8 * (i + 1), true));
    return out;
  };
  const readSeq = (addr) => {
    const len = Number(mem().getBigInt64(Number(addr), true));
    if (!(len >= 0) || len > 500000000) throw new Error(`implausible output length ${len}`);
    const codes = [];
    for (let i = 0; i < len; i++) codes.push(Number(mem().getBigInt64(Number(addr) + 8 * (i + 1), true)));
    return String.fromCodePoint(...codes);
  };
  return { inst, memory, mem, setInputs, readBytes, readSeq, heap: () => Number(inst.exports.heapTop.value) };
}

// ---- words phase files (i64 LE, length word first) --------------
function writeWords(path, words) {
  const buf = Buffer.alloc(8 * (words.length + 1));
  buf.writeBigInt64LE(BigInt(words.length), 0);
  words.forEach((w, i) => buf.writeBigInt64LE(BigInt(w), 8 * (i + 1)));
  writeFileSync(path, buf);
}
function readWords(path) {
  const buf = readFileSync(path);
  if (buf.length % 8 !== 0 || buf.length < 8) throw new Error(`bad words file ${path}`);
  const n = Number(buf.readBigInt64LE(0));
  if (buf.length < 8 * (n + 1)) throw new Error(`truncated words file ${path}`);
  const out = [];
  for (let i = 0; i < n; i++) out.push(buf.readBigInt64LE(8 * (i + 1)));
  return out;
}

// ---- workers (fresh process per phase) ---------------------------
function workerStage1(cfg) {
  const c = instantiate();
  c.setInputs(cfg.src, cfg.pkgs, cfg.st);
  const [addr, present] = c.inst.exports.stage1();
  if (!present) throw new Error("stage1 answered !_");
  const slot = (a, i) => c.mem().getBigInt64(Number(a) + 8 * (i + 1), true);
  const pp = slot(addr, 0); const tab = slot(addr, 1);
  const roots = { defs: slot(pp, 0), sig: slot(pp, 1), pats: slot(pp, 2), tab };
  // C3 stage1 pats entries are the seat cons itself (seats
  // form), unlike the TS-compiled stage wrapper form.
  const words = serializeStage1(c.memory, roots, { pats: "seats" });
  writeWords(cfg.outWords, words);
  return { words: words.length, heap: c.heap() };
}

function consItems(c, addr) {
  const out = []; let cur = Number(addr);
  for (;;) {
    const len = Number(c.mem().getBigInt64(cur, true));
    if (len !== 2) break;
    out.push(c.mem().getBigInt64(cur + 8, true));
    const rest = Number(c.mem().getBigInt64(cur + 16, true));
    if (rest === 0) break;
    cur = rest;
  }
  return out;
}

function workerAnalyze(cfg) {
  const c = instantiate();
  c.setInputs("r : 1\n", {}, "");
  const words = readWords(cfg.words);
  const base = c.inst.exports.heapTop.value;
  const { roots, top: liveTop } = deserializeStage1(c.memory, words, base, { pats: "seats" });
  c.inst.exports.heapTop.value = liveTop;
  const { defs, pats, sig, tab } = roots;
  const step = (name, fn) => {
    const [addr, present] = fn();
    if (!present) throw new Error(`analysis ${name} answered !_`);
    return addr;
  };
  const inputs = step("inputsList", () => c.inst.exports.inputsList(defs, sig, tab));
  const memoPair = step("memoAssign", () => c.inst.exports.memoAssign(defs, sig, inputs));
  const memos = c.mem().getBigInt64(Number(memoPair) + 8, true);
  const patsA = step("asPats", () => c.inst.exports.asPats(defs, pats, sig));
  const patsR = step("roPats", () => c.inst.exports.roPats(defs, patsA, sig));
  const gates = step("rwGates", () => c.inst.exports.rwGates(defs, patsR, sig));
  const fr = step("rwFreshRet", () => c.inst.exports.rwFreshRet(defs, sig));
  const needed = step("rwNeeded", () => c.inst.exports.rwNeeded(defs, patsR, gates, fr, sig));
  const patsW = step("rwPats", () => c.inst.exports.rwPats(defs, patsR, gates, needed));
  const ds2 = step("rwDefs", () => c.inst.exports.rwDefs(defs, patsR, gates, needed, fr, sig));
  const rels = step("hlRels", () => c.inst.exports.hlRels(ds2, patsW, sig, gates, needed, memos));
  const sigPair = step("rwSig", () => c.inst.exports.rwSig(ds2, sig, memos, gates, needed, rels));
  let sig2 = c.mem().getBigInt64(Number(sigPair) + 8, true);
  if (c.inst.exports.projSig) sig2 = step("projSig", () => c.inst.exports.projSig(ds2, patsW, sig2));
  const rawCount = Number(c.mem().getBigInt64(Number(sigPair) + 16, true));
  const ds2count = consItems(c, ds2).length;
  const cutWords = serializeStage1(c.memory, { defs: ds2, pats: patsW, sig: sig2, tab }, { pats: "seats" });
  writeWords(cfg.cutWords, cutWords);
  const side = {
    inputs: consItems(c, inputs).map(String),
    memos: consItems(c, memos).map((a) => [0, 1, 2].map((i) => String(c.mem().getBigInt64(Number(a) + 8 * (i + 1), true)))),
    nv0: rawCount - ds2count,
  };
  writeFileSync(cfg.side, JSON.stringify(side));
  return { cutWords: cutWords.length, heap: c.heap() };
}

function workerGen(cfg) {
  const c = instantiate();
  c.setInputs("r : 1\n", {}, "");
  const words = readWords(cfg.cutWords);
  const side = JSON.parse(readFileSync(cfg.side, "utf8"));
  const base = c.inst.exports.heapTop.value;
  const { roots, top: liveTop } = deserializeStage1(c.memory, words, base, { pats: "seats" });
  c.inst.exports.heapTop.value = liveTop;
  const alloc = (slots) => {
    const a = c.inst.exports.heapTop.value;
    c.inst.exports.heapTop.value = a + 8n * BigInt(slots.length + 1);
    c.mem().setBigInt64(Number(a), BigInt(slots.length), true);
    slots.forEach((v, i) => c.mem().setBigInt64(Number(a) + 8 * (i + 1), BigInt(v), true));
    return a;
  };
  const consOf = (heads) => { let rest = 0n; for (let i = heads.length - 1; i >= 0; i--) rest = alloc([heads[i], rest]); return rest; };
  const inputs = consOf(side.inputs.map(BigInt));
  const memos = consOf(side.memos.map((m) => alloc(m.map(BigInt))));
  const [addr, present] = c.inst.exports.genModuleGo5(
    roots.defs, roots.pats, roots.sig, roots.tab, inputs, memos, BigInt(side.nv0), 1n);
  if (!present) throw new Error("genModuleGo5 answered !_");
  const bytes = c.readBytes(addr);
  writeFileSync(cfg.outBytes, bytes);
  return { bytes: bytes.length, sha256: sha256(bytes), heap: c.heap() };
}

function runWorker(mode, cfg, dir, name) {
  const cfgPath = join(dir, `${name}.json`);
  writeFileSync(cfgPath, JSON.stringify(cfg));
  const out = execFileSync(process.execPath,
    ["--stack-size=262144", SELF, "--worker", mode, cfgPath],
    { encoding: "utf8", maxBuffer: 1 << 24 });
  return JSON.parse(out.trim().split("\n").at(-1));
}

// Stub package: marked dummy defs with correct arities, so the
// main module parses calls correctly without expanding the real
// package (its real defs arrive through the merge).
function stubSource(words) {
  const d = decodeStage1(words);
  const name = (id) => String.fromCodePoint(...d.tab.items[Number(id) - 1].items.map(Number));
  const lines = [];
  for (const s of d.sig.items) {
    const n = name(s.id);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(n)) continue;
    const arity = Number(s.arity);
    lines.push(arity === 0 ? `#${n} : 0`
      : `#${n} : ${Array.from({ length: arity }, (_, i) => `q${i}`).join(" ")} ? 0`);
  }
  return lines.join("\n") + "\n";
}

// ---- compile paths -------------------------------------------------
function compileDirect(src, pkgs, st) {
  const c = instantiate();
  c.setInputs(src, pkgs, st);
  const [addr, present] = c.inst.exports.bytes();
  if (!present) throw new Error("compiler answered !_ (bytes)");
  return c.readBytes(addr);
}

function compileLlvmDirect(src, pkgs, st) {
  const c = instantiate();
  if (typeof c.inst.exports.ir !== "function") {
    throw new Error("embedded compiler has no ir export (llvm.sn is not wired into this fixpoint)");
  }
  c.setInputs(src, pkgs, st);
  const [addr, present] = c.inst.exports.ir();
  if (!present) throw new Error("compiler answered !_ (ir)");
  return c.readSeq(addr);
}

function compileCut(src, pkgs, st, dir) {
  const words = join(dir, "stage1.words");
  runWorker("stage1", { src, pkgs, st, outWords: words }, dir, "stage1");
  return genFromWords(words, dir);
}

function genFromWords(words, dir) {
  const cutWords = join(dir, "cut.words");
  const side = join(dir, "cut.json");
  const outBytes = join(dir, "out.wasm");
  runWorker("analyze", { words, cutWords, side }, dir, "analyze");
  runWorker("gen", { cutWords, side, outBytes }, dir, "gen");
  return readFileSync(outBytes);
}

function compileSplit(src, pkgs, st, dir) {
  // Merge order follows the main source's spread order first
  // (the ladder order), then any remaining packages by name.
  const spreadOrder = [...src.matchAll(/^([A-Za-z_][A-Za-z0-9_]*)@~/gm)].map((m) => m[1]);
  const names = [...new Set([...spreadOrder.filter((n) => n in pkgs),
    ...Object.keys(pkgs).sort()])];
  if (names.length === 0) throw new Error("--split needs --pkgs (nothing to split)");
  const wordsFiles = [];
  for (const name of names) {
    const words = join(dir, `${name}.words`);
    runWorker("stage1", { src: `${name}@~\n`, pkgs, st: "", outWords: words }, dir, `stage1-${name}`);
    wordsFiles.push(words);
  }
  const stubPkgs = {};
  names.forEach((name, i) => { stubPkgs[name] = stubSource(readWords(wordsFiles[i])); });
  const mainWords = join(dir, "main.words");
  runWorker("stage1", { src, pkgs: stubPkgs, st, outWords: mainWords }, dir, "stage1-main");
  const inputs = [...wordsFiles, mainWords].map(readWords);
  const merged = mergeStage1(inputs, { stubInputs: [...names.map(() => false), true] });
  const mergedWords = join(dir, "merged.words");
  writeWords(mergedWords, merged);
  return genFromWords(mergedWords, dir);
}

// ---- CLI -------------------------------------------------------------
const USAGE = `sign — Sign compiler driver (fixpoint compiler ${COMPILER_SHA256.slice(0, 12)}…)
usage: sign input.sn [-o out.wasm] [--st file.st] [--pkgs dir]
             [--split | --cut] [--quiet]
       sign --llvm input.sn [-o out.ll] [--pkgs dir] [--quiet]
       sign --version | --help`;

function main(argv) {
  if (argv[0] === "--worker") {
    const cfg = JSON.parse(readFileSync(argv[2], "utf8"));
    const fn = { stage1: workerStage1, analyze: workerAnalyze, gen: workerGen }[argv[1]];
    if (!fn) { console.error(`sign: unknown worker ${argv[1]}`); process.exit(2); }
    console.log(JSON.stringify(fn(cfg)));
    return;
  }
  let input = null, out = null, stPath = null, pkgsDir = null, mode = "direct", quiet = false, llvm = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") { console.log(USAGE); return; }
    else if (a === "--version") { console.log(`sign fixpoint compiler ${COMPILER_SIZE}B sha256 ${COMPILER_SHA256}`); return; }
    else if (a === "-o") out = argv[++i];
    else if (a === "--st") stPath = argv[++i];
    else if (a === "--pkgs") pkgsDir = argv[++i];
    else if (a === "--llvm") llvm = true;
    else if (a === "--split") mode = "split";
    else if (a === "--cut") mode = "cut";
    else if (a === "--quiet" || a === "-q") quiet = true;
    else if (a.startsWith("-")) { console.error(`sign: unknown option ${a}\n${USAGE}`); process.exit(2); }
    else if (input === null) input = a;
    else { console.error(`sign: unexpected argument ${a}\n${USAGE}`); process.exit(2); }
  }
  if (!input) { console.error(USAGE); process.exit(2); }
  if (llvm && mode !== "direct") {
    console.error("sign: --llvm is direct-mode only (named limit: --split/--cut phase files carry stage1 for bytes generation, not ir)");
    process.exit(2);
  }
  if (!existsSync(input)) { console.error(`sign: no such input ${input}`); process.exit(1); }
  const src = readFileSync(input, "utf8");
  const st = stPath ? readFileSync(stPath, "utf8") : "";
  const pkgs = {};
  if (pkgsDir) {
    for (const f of readdirSync(pkgsDir).filter((f) => f.endsWith(".sn")).sort()) {
      pkgs[basename(f, ".sn")] = readFileSync(join(pkgsDir, f), "utf8");
    }
  }
  out ??= join(dirname(input), `${basename(input).replace(/\.sn$/, "")}.${llvm ? "ll" : "wasm"}`);
  const t0 = Date.now();
  if (llvm) {
    const ir = compileLlvmDirect(src, pkgs, st);
    if (!ir.startsWith("; Sign-written LLVM emitter")) {
      throw new Error("ir export did not answer LLVM IR text");
    }
    writeFileSync(out, ir);
    if (!quiet) {
      const b = Buffer.from(ir, "utf8");
      console.log(`${out}: ${b.length}B sha256 ${sha256(b)} (llvm, ${Date.now() - t0}ms)`);
    }
    return;
  }
  let bytes;
  if (mode === "direct") {
    bytes = compileDirect(src, pkgs, st);
  } else {
    const dir = mkdtempSync(join(tmpdir(), "sign-"));
    try {
      bytes = mode === "cut" ? compileCut(src, pkgs, st, dir) : compileSplit(src, pkgs, st, dir);
    } finally {
      if (!process.env.SIGNC_KEEP_TMP) rmSync(dir, { recursive: true, force: true });
      else console.error(`sign: phase files kept in ${dir}`);
    }
  }
  // The output must at least be a valid module; a compiler
  // failure that produced garbage fails here, loudly.
  new WebAssembly.Module(bytes);
  writeFileSync(out, bytes);
  if (!quiet) {
    console.log(`${out}: ${bytes.length}B sha256 ${sha256(bytes)} (${mode}, ${Date.now() - t0}ms)`);
  }
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`sign: ${e?.message ?? e}`);
  process.exit(1);
}
