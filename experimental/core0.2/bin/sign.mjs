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
//   sign --llvm input.sn [-o out.ll] [--target x64|...]
//   sign --version | --help
//
// --target wasm (default) emits a WASM module (bytes
// export). Native targets emit LLVM IR (ir export) headed
// with that target's triple/datalayout; linking IR to an
// executable is clang/lld's job (named dependency). Every
// host worker accepts every target: host and target axes
// are independent (cross-surjective).
// Exit codes: 0 ok, 1 compile/IO failure, 2 usage error.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { compileWithWorker } from "./sign-native.mjs";
import { TARGETS } from "./wasm2llvm.mjs";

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
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") { console.log(USAGE); return; }
    else if (a === "--version") { console.log(`sign native worker driver (host ${HOST}, worker ${findWorker()})`); return; }
    else if (a === "-o") out = argv[++i];
    else if (a === "--st") stPath = argv[++i];
    else if (a === "--pkgs") pkgsDir = argv[++i];
    else if (a === "--target") target = argv[++i];
    else if (a === "--llvm") llvm = true;
    else if (a === "--split") mode = "split";
    else if (a === "--cut") mode = "cut";
    else if (a === "--quiet" || a === "-q") quiet = true;
    else if (a.startsWith("-")) { console.error(`sign: unknown option ${a}\n${USAGE}`); process.exit(2); }
    else if (input === null) input = a;
    else { console.error(`sign: unexpected argument ${a}\n${USAGE}`); process.exit(2); }
  }
  if (!input) { console.error(USAGE); process.exit(2); }
  if (target !== "wasm" && !TARGETS[target]) {
    console.error(`sign: unknown target ${target} (wasm|x64|aarch64|riscv64)`); process.exit(2);
  }
  if (llvm && target === "wasm") target = HOST in TARGETS ? HOST : "x64";
  if (target !== "wasm") llvm = true;
  if (llvm && mode !== "direct") {
    console.error("sign: --llvm is direct-mode only (named limit: --split/--cut phase files carry stage1 for bytes generation, not ir)");
    process.exit(2);
  }
  if (!existsSync(input)) { console.error(`sign: no such input ${input}`); process.exit(1); }
  const worker = findWorker();
  out ??= join(dirname(input),
    `${basename(input).replace(/\.sn$/, "")}.${llvm ? "ll" : "wasm"}`);
  const t0 = Date.now();
  const { bytes } = compileWithWorker({
    worker, srcPath: input, pkgsDir, stPath, mode,
    exportName: llvm ? "ir" : "bytes",
  });
  if (llvm) {
    let ir = wordsToText(bytes);
    if (!ir.startsWith("; Sign-written LLVM emitter")) {
      throw new Error("ir export did not answer LLVM IR text");
    }
    const t = TARGETS[target];
    ir = `; sign --target ${target} (link with clang/lld for ${t.triple})\n` +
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
