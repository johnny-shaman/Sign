#!/usr/bin/env node
// sign-native — drive a Sign compiler rung as a native x64
// worker (WASM -> LLVM IR via wasm2llvm.mjs, clang -O2,
// rt-x64-harness.c) through the same phase cuts as bin/sign.mjs:
// per-module stage1 in fresh processes, JS merge, analyze/gen
// cut. This is the ladder harness: each rung's WASM is AOT
// built once (cached by sha256) and then compiles the next
// rung natively, avoiding wasm64 heap overhead in the sandbox.
//
// Usage:
//   sign-native --compiler rung.wasm input.sn [-o out.wasm]
//               [--st pins] [--pkgs dir] [--split | --cut]
//               [--keep-dir dir] [--quiet]
// --st here is the internal pin/header transport file the
// worker consumes — not a *.st test file. A same-name .st
// beside a source is a test (type-collection proxy) and is
// never auto-read as a header.
import { readFileSync, writeFileSync, readdirSync, mkdtempSync, rmSync, existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { translateWasm, TARGETS } from "./wasm2llvm.mjs";
import { mergeStage1 } from "./phaseio.mjs";
import { metasignFor } from "./metasign.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

export function buildWorker(compilerWasmPath, cells = [8, 16, 24], target = "x64", sysroot = null) {
  const bytes = readFileSync(compilerWasmPath);
  const sha = sha256(bytes);
  const runtimePath = join(HERE, "..", "src", "llvm", "rt-x64-harness.c");
  const buildKey = sha256(Buffer.concat([bytes, readFileSync(runtimePath),
    readFileSync(join(HERE, "wasm2llvm.mjs")), Buffer.from(target + (sysroot ?? ""))]));
  const dir = join(tmpdir(), `sign-native-${buildKey.slice(0, 16)}`);
  const worker = join(dir, "worker");
  if (!existsSync(worker)) {
    mkdirSync(dir, { recursive: true });
    const ll = join(dir, "compiler.ll");
    writeFileSync(ll, translateWasm(bytes, cells, 40n << 30n, target));
    const ccArgs = ["-O2", "-target", TARGETS[target].triple];
    if (sysroot) ccArgs.push(`--sysroot=${sysroot}`);
    execFileSync(process.env.CLANG ?? "clang", [...ccArgs, ll, runtimePath, "-o", worker, "-lpthread", "-lm"],
      { stdio: ["ignore", "inherit", "inherit"] });
  }
  return { worker, sha, size: bytes.length };
}

// Derivation bound (safety valve, not the root fix): a phase
// that runs past the bound ends in a named refusal instead of
// heap explosion / SIGSEGV. The refused derivation stays an
// open seat in the ledger. Bound is per phase; ladder phases
// measured 2026-12-23 are <= ~110s, default 900s leaves
// contention headroom. SIGN_PHASE_BOUND_MS overrides (0 = off).
function runWorker(worker, args) {
  const t0 = Date.now();
  const bound = Number(process.env.SIGN_PHASE_BOUND_MS ?? 900000);
  let out;
  try {
    out = execFileSync(worker, args,
      { encoding: "utf8", maxBuffer: 1 << 24,
        ...(bound > 0 ? { timeout: bound, killSignal: "SIGKILL" } : {}) });
  } catch (e) {
    if (e.code === "ETIMEDOUT" || e.signal === "SIGKILL")
      throw new Error(
        `derivation bound exceeded: phase ${args[0]} over ${bound}ms ` +
        `(named refusal; derivation left as open ledger seat)`);
    throw e;
  }
  const stats = JSON.parse(out.trim().split("\n").at(-1));
  return { ...stats, wall_ms: Date.now() - t0 };
}

function writeWords(path, words) {
  const buf = Buffer.alloc(8 * (words.length + 1));
  buf.writeBigInt64LE(BigInt(words.length), 0);
  words.forEach((w, i) => buf.writeBigInt64LE(BigInt(w), 8 * (i + 1)));
  writeFileSync(path, buf);
}
function readWords(path) {
  const buf = readFileSync(path);
  const n = Number(buf.readBigInt64LE(0));
  const out = [];
  for (let i = 0; i < n; i++) out.push(buf.readBigInt64LE(8 * (i + 1)));
  return out;
}

export function compileNative({ compiler, srcPath, pkgsDir, stPath, mode, keepDir, log, exportName = "bytes" }) {
  const { worker, sha, size } = buildWorker(compiler);
  return { ...compileWithWorker({ worker, srcPath, pkgsDir, stPath, mode, keepDir, log, exportName }),
    compilerSha: sha, compilerSize: size };
}

/** Same phase cuts as compileNative, but the worker is a
 *  prebuilt native binary (bin/build-native.mjs output) —
 *  no compiler WASM is read or run. This is the shipped
 *  driver path: WASM is an output target, never the host. */
export function compileWithWorker({ worker, srcPath, pkgsDir, stPath, mode, keepDir, log, exportName = "bytes" }) {
  // An option.ms (or legacy metasign.ms/.sn) in the pkgs folder whose entry is this
  // source governs the assembly: validated loudly here,
  // and its modules list is the split order below. The
  // metasign file itself is never a package (the harness
  // skips it in the pkgs bundle too).
  const meta = metasignFor(pkgsDir, srcPath);
  // No *.st auto-read: the sibling .st is a test file, not
  // a type header. Only an explicit internal pin transport
  // (stPath) reaches the worker.
  const dir = keepDir ?? mkdtempSync(join(tmpdir(), "sign-native-"));
  mkdirSync(dir, { recursive: true });
  const phases = [];
  const run = (label, args) => {
    const stats = runWorker(worker, args);
    phases.push({ label, ...stats });
    if (log) log(label, stats);
    return stats;
  };
  const genFromWords = (wordsPath) => {
    const cut = join(dir, "cut.words");
    const side = join(dir, "cut.json");
    const out = join(dir, "out.wasm");
    run("analyze", ["analyze", "--words", wordsPath, "--cut", cut, "--side", side]);
    run("gen", ["gen", "--cut", cut, "--side", side, "--out", out]);
    return readFileSync(out);
  };
  let bytes;
  try {
    if (mode === "direct") {
      const out = join(dir, "out.wasm");
      const args = [exportName, "--src", srcPath, "--out", out];
      if (pkgsDir) args.push("--pkgs", pkgsDir);
      if (stPath) args.push("--st", stPath);
      run(exportName, args);
      bytes = readFileSync(out);
    } else if (mode === "stage1") {
      const out = join(dir, "stage1.words");
      const args = ["stage1", "--src", srcPath, "--out", out];
      if (pkgsDir) args.push("--pkgs", pkgsDir);
      if (stPath) args.push("--st", stPath);
      run("stage1", args);
      bytes = readFileSync(out);
    } else if (mode === "cut") {
      const words = join(dir, "stage1.words");
      const args = ["stage1", "--src", srcPath, "--out", words];
      if (pkgsDir) args.push("--pkgs", pkgsDir);
      if (stPath) args.push("--st", stPath);
      run("stage1", args);
      bytes = genFromWords(words);
    } else if (mode === "split") {
      if (!pkgsDir) throw new Error("--split needs --pkgs");
      const src = readFileSync(srcPath, "utf8");
      const spreadOrder = [...src.matchAll(/^([A-Za-z_][A-Za-z0-9_]*)@~/gm)].map((m) => m[1]);
      const pkgNames = readdirSync(pkgsDir)
        .filter((f) => f.endsWith(".sn") && f !== "metasign.sn")
        .map((f) => basename(f, ".sn"));
      // With a metasign for this entry, modules is exactly
      // the assembly (entry/type/other files in the folder
      // are not compiled as packages); without one, the
      // plain-folder reading stands.
      const names = meta?.modules ? [...meta.modules]
        : [...new Set([...spreadOrder.filter((n) => pkgNames.includes(n)),
          ...pkgNames.sort()])];
      // Under a metasign only the declared modules ride as
      // packages; other folder files (entry, type, spec
      // programs) stay out of the bundle the worker reads.
      let stagePkgs = pkgsDir;
      if (meta?.modules) {
        stagePkgs = join(dir, "option-pkgs");
        mkdirSync(stagePkgs, { recursive: true });
        for (const name of names) {
          writeFileSync(join(stagePkgs, `${name}.sn`),
            readFileSync(join(pkgsDir, `${name}.sn`)));
        }
      }
      const wordsFiles = [];
      for (const name of names) {
        const modSrc = join(dir, `${name}-src.sn`);
        writeFileSync(modSrc, `${name}@~\n`);
        const words = join(dir, `${name}.words`);
        const modArgs = ["stage1", "--src", modSrc, "--pkgs", stagePkgs, "--out", words];
        // No per-module .st: module test files are proxies
        // for pin collection, not headers to feed stage1.
        run(`stage1-${name}`, modArgs);
        wordsFiles.push(words);
      }
      const stubDir = join(dir, "stubs");
      mkdirSync(stubDir, { recursive: true });
      names.forEach((name, i) => {
        // Stub generation lives in the worker (stub mode),
        // not in this driver: one less JS piece on the
        // user path toward the standalone CLI.
        run(`stub-${name}`, ["stub", "--words", wordsFiles[i],
          "--out", join(stubDir, `${name}.sn`)]);
      });
      const mainWords = join(dir, "main.words");
      const args = ["stage1", "--src", srcPath, "--pkgs", stubDir, "--out", mainWords];
      if (stPath) args.push("--st", stPath);
      run("stage1-main", args);
      const inputs = [...wordsFiles, mainWords].map(readWords);
      const merged = mergeStage1(inputs, { stubInputs: [...names.map(() => false), true] });
      const mergedWords = join(dir, "merged.words");
      writeWords(mergedWords, merged);
      phases.push({ label: "merge", words: merged.length });
      if (log) log("merge", { words: merged.length });
      bytes = genFromWords(mergedWords);
    } else {
      throw new Error(`unknown mode ${mode}`);
    }
  } finally {
    if (!keepDir) rmSync(dir, { recursive: true, force: true });
  }
  if (mode !== "stage1" && exportName === "bytes") new WebAssembly.Module(bytes);
  return { bytes, phases, worker };
}

/** Run a program's sequence export (st, or ir for llvm.sn;
 *  a sequence of Ints) natively:
 *  the program WASM is AOT-built as a worker (cached), the
 *  src input cell is cells[1], and the answer sequence is
 *  returned as BigInts. fullInputs also sets the pkgs and
 *  stText cells (cells[0] and cells[2]) to empty sequences,
 *  for programs spreading the front half of the compiler. */
export function runSeqNative({ compiler, srcPath, cells = [0, 8, 0], fullInputs = false, exportName = "st", log }) {
  const { worker } = buildWorker(compiler, cells);
  const dir = mkdtempSync(join(tmpdir(), "sign-native-seq-"));
  try {
    const out = join(dir, "st.words");
    const args = [exportName, "--src", srcPath, "--out", out];
    if (fullInputs) args.push("--full-inputs");
    const stats = runWorker(worker, args);
    if (log) log(exportName, stats);
    return { values: readWords(out), stats, worker };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2);
  let compiler = null, input = null, out = null, stPath = null, pkgsDir = null;
  let mode = "direct", keepDir = null, quiet = false;
  let exportName = "bytes", seq = false, cells = [0, 8, 0], fullInputs = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--compiler") compiler = argv[++i];
    else if (a === "-o") out = argv[++i];
    else if (a === "--st") stPath = argv[++i];
    else if (a === "--pkgs") pkgsDir = argv[++i];
    else if (a === "--split") mode = "split";
    else if (a === "--cut") mode = "cut";
    else if (a === "--stage1") mode = "stage1";
    else if (a === "--export") exportName = argv[++i];
    else if (a === "--seq") seq = true;
    else if (a === "--cells") cells = argv[++i].split(",").map(Number);
    else if (a === "--full-inputs") fullInputs = true;
    else if (a === "--keep-dir") keepDir = argv[++i];
    else if (a === "--quiet" || a === "-q") quiet = true;
    else if (a.startsWith("-")) { console.error(`sign-native: unknown option ${a}`); process.exit(2); }
    else if (input === null) input = a;
    else { console.error(`sign-native: unexpected argument ${a}`); process.exit(2); }
  }
  if (!compiler || !input) {
    console.error("usage: sign-native --compiler rung.wasm input.sn [-o out.wasm] [--st f] [--pkgs dir] [--split|--cut|--stage1] [--export bytesNF] | --seq [--export st|ir] [--cells a,b,c] [--full-inputs]");
    process.exit(2);
  }
  out ??= join(dirname(input), `${basename(input).replace(/\.sn$/, "")}.wasm`);
  const t0 = Date.now();
  if (seq) {
    const { values } = runSeqNative({
      compiler, srcPath: input, cells, fullInputs,
      exportName: exportName === "bytes" ? "st" : exportName,
      log: quiet ? null : (label, s) => console.error(
        `${label}: heap ${s.heap ?? "-"} rss_kb ${s.rss_kb ?? "-"} ms ${s.ms ?? s.wall_ms ?? "-"}`),
    });
    writeWords(out, values);
    console.log(`${out}: ${values.length} words (seq, ${Date.now() - t0}ms)`);
    process.exit(0);
  }
  const { bytes, phases } = compileNative({
    compiler, srcPath: input, pkgsDir, stPath, mode, keepDir, exportName,
    log: quiet ? null : (label, s) => console.error(
      `${label}: heap ${s.heap ?? "-"} rss_kb ${s.rss_kb ?? "-"} ms ${s.ms ?? s.wall_ms ?? "-"}`),
  });
  writeFileSync(out, bytes);
  console.log(`${out}: ${bytes.length}B sha256 ${sha256(bytes)} (${mode}, ${Date.now() - t0}ms, phases ${phases.length})`);
}
