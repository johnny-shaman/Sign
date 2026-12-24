#!/usr/bin/env node
// sign — Sign compiler driver over the native worker.
//
// The compiler is the self-hosted fixpoint, built as a
// native binary per host machine (bin/build-native.mjs:
// x64 / aarch64 / riscv64). No compiler WASM is embedded,
// shipped, or run: WASM is an output target only. This
// wrapper feeds inputs to the worker and carries phase
// files (split merge stays here for now — slice 2 ports
// it into the worker); all compilation is the Sign-written
// compiler itself.
//
// Worker lookup: $SIGN_WORKER, else bin/sign-worker-<host>,
// else bin/sign-worker. Absent worker fails loudly with
// the build command.
//
// Usage:
//   sign input.sn [-o out] [--target wasm|x64|aarch64|riscv64]
//        [--st file.st] [--pkgs dir] [--split | --cut] [--quiet]
// --st names the same-name test file (default: the sibling
// <stem>.st): evaluated by the same evaluator as the .sn,
// it is the proxy type pins are collected from. It is
// never fed to the worker as a type header; asserted pins
// ride option.ms types.library.
//   sign --llvm input.sn [-o out.ll] [--target x64|...]
//   sign --version | --help
//
// --target wasm (default) emits a WASM module (bytes
// export). Native targets emit LLVM IR (ir export) headed
// with that target's triple/datalayout; linking IR to an
// executable is clang/lld's job (named dependency). Every
// host worker accepts every target: host and target axes
// are independent (cross-surjective).
//
// A option.ms beside the input (or in --pkgs) whose entry
// is the input governs defaults: options.target/mode stand
// unless the CLI says otherwise, and its linker/targets
// description heads native IR. *.ms is yaml-equivalent
// (bin/metasign.mjs); linking stays clang/lld's job.
// Exit codes: 0 ok, 1 compile/IO failure, 2 usage error.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, basename, dirname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { compileWithWorker } from "./sign-native.mjs";
import { TARGETS } from "./wasm2llvm.mjs";
import { metasignFor } from "./metasign.mjs";
import { parsePinLibrary, carriedStLines, sourceHashOf } from "./typecarry.mjs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const HOST = { x64: "x64", arm64: "aarch64", riscv64: "riscv64" }[process.arch] ?? process.arch;

function findWorker() {
  const candidates = [
    process.env.SIGN_WORKER,
    join(HERE, `sign-worker-${HOST}`),
    join(HERE, "sign-worker"),
  ].filter(Boolean);
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error(
    `no native sign worker found (looked for ${candidates.join(", ")}); ` +
    `build one: node bin/build-native.mjs --compiler <seed.wasm> --target ${HOST}`);
}

const USAGE = `sign — Sign compiler driver (native worker, host ${HOST})
usage: sign input.sn [-o out] [--target wasm|x64|aarch64|riscv64]
             [--st file.st] [--pkgs dir] [--split | --cut] [--quiet]
       sign --llvm input.sn [-o out.ll] [--target x64|aarch64|riscv64]
       sign --version | --help`;

function wordsToText(buf) {
  const n = Number(buf.readBigInt64LE(0));
  const codes = [];
  for (let i = 0; i < n; i++) codes.push(Number(buf.readBigInt64LE(8 * (i + 1))));
  return String.fromCodePoint(...codes);
}

function main(argv) {
  let input = null, out = null, stPath = null, pkgsDir = null;
  let mode = "direct", quiet = false, llvm = false, target = "wasm";
  let targetGiven = false, modeGiven = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") { console.log(USAGE); return; }
    else if (a === "--version") { console.log(`sign native worker driver (host ${HOST}, worker ${findWorker()})`); return; }
    else if (a === "-o") out = argv[++i];
    else if (a === "--st") stPath = argv[++i];
    else if (a === "--pkgs") pkgsDir = argv[++i];
    else if (a === "--target") { target = argv[++i]; targetGiven = true; }
    else if (a === "--llvm") llvm = true;
    else if (a === "--split") { mode = "split"; modeGiven = true; }
    else if (a === "--cut") { mode = "cut"; modeGiven = true; }
    else if (a === "--quiet" || a === "-q") quiet = true;
    else if (a.startsWith("-")) { console.error(`sign: unknown option ${a}\n${USAGE}`); process.exit(2); }
    else if (input === null) input = a;
    else { console.error(`sign: unexpected argument ${a}\n${USAGE}`); process.exit(2); }
  }
  if (!input) { console.error(USAGE); process.exit(2); }
  if (!existsSync(input)) { console.error(`sign: no such input ${input}`); process.exit(1); }
  // Option defaults: the folder's *.ms declaration stands
  // where the CLI is silent. Without --pkgs, a metasign
  // beside the input naming it as entry also makes its
  // folder the pkgs folder (the assembly it declares).
  const metaDir = pkgsDir ?? dirname(input);
  const meta = metasignFor(metaDir, input);
  if (meta) {
    pkgsDir ??= metaDir;
    const o = meta.options ?? {};
    if (!targetGiven && o.target) target = o.target;
    // Declared options stand where the CLI is silent, so a
    // folder with option.ms needs no command-line options:
    // `sign main.sn` alone carries target/mode/out/st/quiet.
    const cliLlvm = llvm;
    if (o.llvm) llvm = true;
    if (!out && o.out) out = isAbsolute(o.out) ? o.out : join(metaDir, o.out);
    if (!stPath && o.st) stPath = isAbsolute(o.st) ? o.st : join(metaDir, o.st);
    if (o.quiet) quiet = true;
    // An explicit --llvm is direct-only and wins over a
    // declared mode default (the CLI flag is the nearer
    // writing); a declared llvm beside a declared split
    // mode is a loud inconsistency below.
    if (!modeGiven && !cliLlvm && o.mode) mode = o.mode;
  }
  if (target !== "wasm" && !TARGETS[target]) {
    console.error(`sign: unknown target ${target} (wasm|x64|aarch64|riscv64)`); process.exit(2);
  }
  if (llvm && target === "wasm") target = HOST in TARGETS ? HOST : "x64";
  if (target !== "wasm") llvm = true;
  if (llvm && mode !== "direct") {
    console.error("sign: --llvm is direct-mode only (named limit: --split/--cut phase files carry stage1 for bytes generation, not ir)");
    process.exit(2);
  }
  // Type carry: option.ms types.library pins are picked
  // up automatically; fresh asserted pins ride as internal
  // pin lines, stale/open ones are named, never typed.
  // The .st test file only stamps pin freshness here.
  let pinPath = null;
  if (meta?.types?.library) {
    const libPath = isAbsolute(meta.types.library) ? meta.types.library : join(metaDir, meta.types.library);
    if (!existsSync(libPath)) { console.error(`sign: types.library not found ${libPath}`); process.exit(1); }
    const pins = parsePinLibrary(readFileSync(libPath, "utf8"));
    const snText = readFileSync(input, "utf8");
    if (!stPath && input.endsWith(".sn")) { const cand = input.slice(0, -3) + ".st"; if (existsSync(cand)) stPath = cand; }
    const stText = stPath && existsSync(stPath) ? readFileSync(stPath, "utf8") : "";
    const { stLines, ledger } = carriedStLines(pins, meta.types, sourceHashOf(snText, stText));
    if (!quiet) for (const l of ledger) console.error(`sign: ${l}`);
    if (stLines.length) {
      const dir = mkdtempSync(join(tmpdir(), "sign-typecarry-"));
      pinPath = join(dir, "carried.pins");
      writeFileSync(pinPath, `${stLines.join("\n")}\n`);
    }
  } else if (stPath && !quiet) {
    console.error(`sign: ${stPath} is a test file (type-collection proxy); ` +
      `without option.ms types.library its pins assert nothing (carried untyped into AOT)`);
  }
  const worker = findWorker();
  out ??= join(dirname(input),
    `${basename(input).replace(/\.sn$/, "")}.${llvm ? "ll" : "wasm"}`);
  const t0 = Date.now();
  const { bytes } = compileWithWorker({
    worker, srcPath: input, pkgsDir, stPath: pinPath, mode,
    exportName: llvm ? "ir" : "bytes",
  });
  if (llvm) {
    let ir = wordsToText(bytes);
    if (!ir.startsWith("; Sign-written LLVM emitter")) {
      throw new Error("ir export did not answer LLVM IR text");
    }
    const declared = meta?.targets?.[target];
    const t = { ...TARGETS[target], ...declared };
    const linker = meta?.linker;
    const linkLine = linker
      ? `; sign linker: ${linker.cc ?? "clang"}${linker.args?.length ? " " + linker.args.join(" ") : ""}` +
        `${linker.sysroot ? ` --sysroot=${linker.sysroot}` : ""} (option.ms)\n`
      : "";
    const optLine = meta?.options?.opt
      ? `; sign options.opt: ${meta.options.opt} (declared in option.ms; emitter application is a later slice)\n`
      : "";
    const cpuLine = t.cpu || t.features
      ? `; sign target cpu: ${t.cpu ?? "-"} features: ${t.features ?? "-"} (option.ms)\n`
      : "";
    ir = `; sign --target ${target} (link with clang/lld for ${t.triple})\n` +
      linkLine + optLine + cpuLine +
      `target datalayout = "${t.datalayout}"\ntarget triple = "${t.triple}"\n` + ir;
    writeFileSync(out, ir);
    if (!quiet) {
      const b = Buffer.from(ir, "utf8");
      console.log(`${out}: ${b.length}B sha256 ${sha256(b)} (llvm/${target}, ${Date.now() - t0}ms)`);
    }
    return;
  }
  new WebAssembly.Module(bytes);
  writeFileSync(out, bytes);
  if (!quiet) {
    console.log(`${out}: ${bytes.length}B sha256 ${sha256(bytes)} (${mode}/wasm, ${Date.now() - t0}ms)`);
  }
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`sign: ${e?.message ?? e}`);
  process.exit(1);
}
