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
//   sign --direct input.sn [-o out] [--target x64|aarch64|riscv64] [--llvm] [--st file.st]
//        [--pkgs dir] [--quiet]
//   sign --version | --help
//
// --direct is the SNIR direct route (tree -> SNIR words ->
// direct x64 ELF, or LLVM IR text with --llvm): the route
// the stdin place / io.sn ask wiring stands on. Library
// spreads resolve by the shared host shape
// (bin/libresolve.mjs: same folder first, then --pkgs,
// then lib/ for operators/io/fs); an unresolved package
// or an unknown name is a loud refusal, never a fallback.
// Pins are collected from the sibling .st propositions
// directly. Named limit: this route runs in this driver
// (the ladder/dev oracle, dist/ built by `npm run build`);
// the shipped bin/sign worker route does not carry the
// place/IO slice yet — the self-hosted compiler has no
// place literal or stdin runtime, so the same cell there
// stands outside its slice, named in the IR comments.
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
import { readFileSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, basename, dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compileWithWorker } from "./sign-native.mjs";
import { TARGETS } from "./wasm2llvm.mjs";
import { metasignFor } from "./metasign.mjs";
import { resolveImportsForFile } from "./libresolve.mjs";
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
       sign --direct input.sn [-o out] [--target x64|aarch64|riscv64] [--llvm] [--st file.st]
             [--pkgs dir] [--quiet]
       sign --version | --help`;

function wordsToText(buf) {
  const n = Number(buf.readBigInt64LE(0));
  const codes = [];
  for (let i = 0; i < n; i++) codes.push(Number(buf.readBigInt64LE(8 * (i + 1))));
  return String.fromCodePoint(...codes);
}

// The SNIR direct route: resolve library spreads by the
// shared host shape, collect pins from the sibling .st
// propositions, emit SNIR words, and write a direct x64
// ELF (or LLVM IR text). Open seats stay named on stderr
// (the ledger); an unresolved package, an unknown name,
// or no main is a loud refusal with no output written.
async function compileDirect({ input, out, stPath, pkgsDir, llvm, quiet, meta, target }) {
  const inputPath = resolve(input);
  const source = readFileSync(inputPath, "utf8");
  const { imports, unresolved } = resolveImportsForFile(
    inputPath, source, pkgsDir ? resolve(pkgsDir) : null);
  if (unresolved.length > 0) {
    throw new Error(
      `unresolved package ${unresolved.join(", ")} ` +
      `(searched the input folder, the --pkgs folder, and ` +
      `lib/ for operators/io/fs; no fallback taken)`);
  }
  let emitSnir, snirPinsFromSt, emitX64, emitAarch64, emitRiscv64, emitLlvm, snirDirectTargetOpen, assembleElfX64, assembleElfAarch64, assembleElfRiscv64, runStTest;
  try {
    ({ emitSnir, snirPinsFromSt } = await import("../dist/src/snir-emit.js"));
    ({ emitX64, emitAarch64, emitRiscv64, emitLlvm, snirDirectTargetOpen } = await import("../dist/src/codegen-direct.js"));
    ({ assembleElfX64 } = await import("../dist/src/elf-x64.js"));
    ({ assembleElfAarch64 } = await import("../dist/src/elf-aarch64.js"));
    ({ assembleElfRiscv64 } = await import("../dist/src/elf-riscv64.js"));
    ({ runStTest } = await import("../dist/src/sttest.js"));
  } catch (e) {
    throw new Error(
      `--direct needs the built TS stages (dist/): run ` +
      `\`npm run build\` first (${e?.message ?? e})`);
  }
  const ledger = [];
  if (meta?.types?.library) {
    ledger.push("option.ms types.library is not consumed by --direct; " +
      "pins are collected from the .st propositions directly");
  }
  // Pins from the .st propositions: the sibling test file
  // (or --st), evaluated by the same evaluator with the
  // same resolved imports. No device is bound at compile
  // time — stdin belongs to the running program, so a
  // proposition that needs device content fails by name
  // and blocks only its own head's pin.
  let pins = new Map();
  let stFile = stPath;
  if (!stFile && input.endsWith(".sn")) {
    const cand = input.slice(0, -3) + ".st";
    if (existsSync(cand)) stFile = cand;
  }
  if (stFile) {
    if (!existsSync(stFile)) {
      throw new Error(`no such test file ${stFile} (--st)`);
    }
    const st = runStTest(source, readFileSync(stFile, "utf8"), { imports });
    for (const t of st.tests) {
      if (!t.pass) {
        ledger.push(`st proposition not passing (line ${t.line}): ${t.text} -> ${t.value}`);
      }
    }
    const carried = snirPinsFromSt(st.pins);
    pins = carried.pins;
    ledger.push(...carried.open);
  }
  const emitted = emitSnir(source, new Set(pins.keys()), { imports });
  ledger.push(...emitted.preevalOpen);
  const refusals = emitted.open.filter((o) =>
    o.includes("unknown name") || o.startsWith("no main definition"));
  if (refusals.length > 0) {
    throw new Error(`direct route refused: ${refusals.join("; ")}`);
  }
  ledger.push(...emitted.open);
  const t0 = Date.now();
  let bytes;
  if (llvm) {
    const gen = emitLlvm(emitted.prog, pins);
    ledger.push(...gen.open);
    bytes = Buffer.from(gen.text, "utf8");
  } else if (target === "aarch64") {
    const gen = emitAarch64(emitted.prog, pins);
    ledger.push(...gen.open);
    bytes = Buffer.from(assembleElfAarch64(gen.text));
  } else if (target === "riscv64") {
    // First bundle (27/58 words): Cell-helper words and
    // Cell/Float seats stand in the ledger by name and
    // exit 97 if reached; nothing reroutes to x64.
    const gen = emitRiscv64(emitted.prog, pins);
    ledger.push(...gen.open);
    bytes = Buffer.from(assembleElfRiscv64(gen.text));
  } else {
    const gen = emitX64(emitted.prog, pins);
    ledger.push(...gen.open);
    bytes = Buffer.from(assembleElfX64(gen.text));
  }
  out ??= join(dirname(input),
    `${basename(input).replace(/\.sn$/, "")}${llvm ? ".ll" : ""}`);
  writeFileSync(out, bytes);
  if (!llvm) chmodSync(out, 0o755);
  if (!quiet) {
    for (const line of ledger) console.error(`sign: direct open: ${line}`);
    console.log(`${out}: ${bytes.length}B sha256 ${sha256(bytes)} ` +
      `(direct${llvm ? "-llvm" : ""}/${llvm ? "x64" : target}, ${Date.now() - t0}ms)`);
  }
}

async function main(argv) {
  let input = null, out = null, stPath = null, pkgsDir = null;
  let mode = "direct", quiet = false, llvm = false, target = "wasm";
  let direct = false;
  let targetGiven = false, modeGiven = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") { console.log(USAGE); return; }
    else if (a === "--version") { console.log(`sign native worker driver, host ${HOST}, worker ${findWorker()})`); return; }
    else if (a === "-o") out = argv[++i];
    else if (a === "--st") stPath = argv[++i];
    else if (a === "--pkgs") pkgsDir = argv[++i];
    else if (a === "--target") { target = argv[++i]; targetGiven = true; }
    else if (a === "--llvm") llvm = true;
    else if (a === "--direct") direct = true;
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
  if (direct) {
    // The SNIR direct route lowers x64, aarch64 and
    // riscv64 (first bundle) end to
    // end (direct ELF assemblers, no toolchain); other
    // targets are a named refusal, not a silent reroute
    // to the worker path.
    if (mode !== "direct") {
      console.error("sign: --direct is direct-mode only (named limit: --split/--cut phase files belong to the worker route)");
      process.exit(2);
    }
    // An explicit target the lowering table still names
    // open (wasm) is a named refusal; no target
    // given means the x64 reference route. Explicit wasm
    // must not silently produce x64 ELF bytes.
    // A target declared in option.ms stands where the CLI
    // is silent, so it counts as given here too: a declared
    // aarch64 must emit AArch64 bytes, a declared wasm must
    // refuse by name, neither silently x64.
    const directTargetGiven = targetGiven || Boolean(meta?.options?.target);
    if (directTargetGiven) {
      let open = null;
      try {
        ({ snirDirectTargetOpen: open } =
          await import("../dist/src/codegen-direct.js"));
      } catch { /* dist missing: compileDirect names it */ }
      const why = open ? open(target) :
        (target === "x64" || target === "aarch64" ||
         target === "riscv64" ? null :
        `no SNIR direct emitter for ${target} yet (named-open)`);
      if (why) {
        console.error(`sign: --direct target refused (named limit: ${why})`);
        process.exit(2);
      }
    }
    await compileDirect({ input, out, stPath, pkgsDir, llvm, quiet, meta, target: directTargetGiven ? target : "x64" });
    return;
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

main(process.argv.slice(2)).catch((e) => {
  console.error(`sign: ${e?.message ?? e}`);
  process.exit(1);
});
