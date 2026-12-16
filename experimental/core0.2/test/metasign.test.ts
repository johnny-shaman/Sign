import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { evaluateProgram, printValue } from "../src/evaluate.js";

// bin/metasign.mjs is the driver's reader; import it the
// way wasm2llvm.test.ts imports bin/wasm2llvm.mjs.
const { parseMetasign, readMetasign, checkMetasign, metasignFor } =
  await import(join(process.cwd(), "bin/metasign.mjs"));

const SELFHOST = new URL("../../selfhost/", import.meta.url).pathname;

test("metasign: selfhost declaration reads and agrees with main.sn", () => {
  const meta = readMetasign(SELFHOST);
  assert.deepEqual(meta, {
    entry: "main",
    modules: ["tools", "lexer", "parser", "front", "codegen", "llvm", "phaseio"],
    face: ["bytes", "bytesNF", "ir"],
    options: { target: "wasm", mode: "split" },
    linker: { cc: "clang", args: ["-O2", "-lpthread", "-lm"] },
    targets: {
      x64: {
        triple: "x86_64-pc-linux-gnu",
        datalayout: "e-m:e-p270:32:32-p271:32:32-p272:64:64-i64:64-i128:128-f80:128-n8:16:32:64-S128",
      },
      aarch64: {
        triple: "aarch64-unknown-linux-gnu",
        datalayout: "e-m:e-i8:8:32-i16:16:32-i64:64-i128:128-n32:64-S128",
      },
      riscv64: {
        triple: "riscv64-unknown-elf",
        datalayout: "e-m:e-p:64:64-i64:64-i128:128-n64-S128",
      },
      wasm: { triple: "wasm32-unknown-unknown" },
    },
  });
  // Spread order and face are checked against the folder.
  const main = readFileSync(join(SELFHOST, "main.sn"), "utf8");
  assert.equal(checkMetasign(SELFHOST, meta, main), meta);
  assert.deepEqual(metasignFor(SELFHOST, join(SELFHOST, "main.sn")), meta);
  // Another entry borrowing the folder is not governed.
  assert.equal(metasignFor(SELFHOST, join(SELFHOST, "type.sn")), null);
});

test("metasign: the file is an ordinary Sign structure", () => {
  const src = readFileSync(join(SELFHOST, "option.ms"), "utf8");
  const { values } = evaluateProgram(
    `${src}\noption ' entry\n(option ' modules) ' 0\n(option ' exports) ' 2` +
    `\n(option ' options) ' target\n(option ' linker) ' cc` +
    `\n((option ' targets) ' x64) ' triple`,
  );
  const lines = values
    .filter((v) => !v.text.includes(" : "))
    .map((v) => printValue(v.value as never));
  assert.deepEqual(lines.slice(-6), ["`main`", "`tools`", "`ir`", "`wasm`", "`clang`", "`x86_64-pc-linux-gnu`"]);
});

test("metasign: unknown fields and disagreements are loud", () => {
  const good = "#metasign:\n\tentry: `main`\n\tmodules: [`a`]\n\tface: [`x`]\n";
  assert.deepEqual(parseMetasign(good), { entry: "main", modules: ["a"], face: ["x"] });
  assert.throws(
    () => parseMetasign(good + "\tsections: [`a`]\n"),
    /unknown field sections/,
  );
  assert.throws(() => parseMetasign(good.replace("`a`", "a")), /string literals/);
  assert.throws(
    () => parseMetasign(good.replace("modules: [`a`]", "modules: [`main`]")),
    /also listed as a module/,
  );
  assert.throws(() => parseMetasign("#metasign:\n\tentry: `main`\n"), /missing field modules/);

  const dir = mkdtempSync(join(tmpdir(), "metasign-"));
  writeFileSync(join(dir, "a.sn"), "#y : 1\n");
  const meta = parseMetasign(good);
  // Spread disagreement with the entry source.
  assert.throws(() => checkMetasign(dir, meta, "b@~\n"), /disagree with the entry spread/);
  // Missing face definition.
  assert.throws(() => checkMetasign(dir, meta, "a@~\n#y : 2\n"), /exported name x is not defined/);
  // The agreeing folder stands; a folder without metasign is plain.
  assert.equal(checkMetasign(dir, meta, "a@~\n#x : 2\n"), meta);
  assert.equal(readMetasign(dir), null);
});

test("metasign: *.ms yaml-equivalent options/linker/targets", () => {
  // Block lists, nested maps, bare scalars: the same data
  // yaml carries, spelled as a Sign structure.
  const ms = [
    "#metasign:",
    "\tentry: `main`",
    "\tmodules:",
    "\t\t- `a`",
    "\tface: [`x`]",
    "\toptions:",
    "\t\ttarget: x64",
    "\t\tmode: `direct`",
    "\t\topt: O2",
    "\t\tout: `build/main.ll`",
    "\t\tquiet: true",
    "\tlinker:",
    "\t\tcc: clang",
    "\t\targs: [`-O2`, `-lm`]",
    "\ttargets:",
    "\t\tx64:",
    "\t\t\ttriple: `x86_64-unknown-linux-musl`",
    "\t\t\tdatalayout: `e-m:e-i64:64-f80:128-n8:16:32:64-S128`",
    "\t\t\tcpu: `x86-64-v2`",
    "",
  ].join("\n");
  const meta = parseMetasign(ms, "option.ms");
  assert.deepEqual(meta.options, {
    target: "x64", mode: "direct", opt: "O2", out: "build/main.ll", quiet: true,
  });
  assert.deepEqual(meta.linker, { cc: "clang", args: ["-O2", "-lm"] });
  assert.equal(meta.targets.x64.cpu, "x86-64-v2");
  // Unknown nested fields and bad values are loud, not ignored.
  assert.throws(() => parseMetasign(ms.replace("opt: O2", "opt: O9")), /options\.opt/);
  assert.throws(() => parseMetasign(ms.replace("cc: clang", "ld: lld")), /unknown field linker\.ld/);
  assert.throws(() => parseMetasign(ms.replace("x64:", "sparc:")), /unknown target architecture sparc/);
  assert.throws(
    () => parseMetasign(ms.replace("\t\t\tdatalayout: `e-m:e-i64:64-f80:128-n8:16:32:64-S128`\n", "")),
    /triple and datalayout together/,
  );
  // Both spellings in one folder is a loud ambiguity.
  const dir = mkdtempSync(join(tmpdir(), "metasign-ms-"));
  writeFileSync(join(dir, "option.ms"), ms);
  assert.deepEqual(readMetasign(dir), meta);
  writeFileSync(join(dir, "metasign.ms"), ms);
  assert.throws(() => readMetasign(dir), /both option\.ms and metasign\.ms/);
});

test("metasign: driver defaults from *.ms, CLI wins, header names linker/target", () => {
  const dir = mkdtempSync(join(tmpdir(), "metasign-driver-"));
  writeFileSync(join(dir, "a.sn"), "#y : 1\n");
  writeFileSync(join(dir, "main.sn"), "a@~\n#x : 2\n");
  writeFileSync(join(dir, "option.ms"), [
    "#metasign:",
    "\tentry: `main`",
    "\tmodules: [`a`]",
    "\tface: [`x`]",
    "\toptions:",
    "\t\ttarget: `x64`",
    "\t\tmode: `direct`",
    "\t\topt: `O2`",
    "\t\tout: `declared.ll`",
    "\t\tst: `main.st`",
    "\t\tquiet: true",
    "\t\tllvm: true",
    "\tlinker:",
    "\t\tcc: `clang`",
    "\t\targs: [`-O2` `-lm`]",
    "\ttargets:",
    "\t\tx64:",
    "\t\t\ttriple: `x86_64-unknown-linux-musl`",
    "\t\t\tdatalayout: `e-m:e-i64:64-f80:128-n8:16:32:64-S128`",
    "\t\t\tcpu: `x86-64-v2`",
    "",
  ].join("\n"));
  // Fake worker: answers the ir export with a words file.
  const worker = join(dir, "fake-worker");
  writeFileSync(worker, [
    "#!/usr/bin/env node",
    "const fs = require('node:fs');",
    "const out = process.argv[process.argv.indexOf('--out') + 1];",
    "const text = '; Sign-written LLVM emitter\\ndefine i64 @x() { ret i64 2 }\\n';",
    "const codes = [...text].map((c) => c.codePointAt(0));",
    "const buf = Buffer.alloc(8 * (codes.length + 1));",
    "buf.writeBigInt64LE(BigInt(codes.length), 0);",
    "codes.forEach((c, i) => buf.writeBigInt64LE(BigInt(c), 8 * (i + 1)));",
    "fs.writeFileSync(out, buf);",
    "console.log(JSON.stringify({ heap: 0 }));",
    "",
  ].join("\n"));
  chmodSync(worker, 0o755);
  const sign = join(process.cwd(), "bin/sign.mjs");
  const env = { ...process.env, SIGN_WORKER: worker };
  writeFileSync(join(dir, "main.st"), "");
  const out = join(dir, "declared.ll");
  // No command-line options at all: option.ms beside the
  // input governs target/mode/out/st/quiet/llvm.
  const stdout = execFileSync(process.execPath, [sign, join(dir, "main.sn")], { env });
  assert.equal(stdout.toString(), "");
  const ir = readFileSync(out, "utf8");
  assert.match(ir, /^; sign --target x64/m);
  assert.match(ir, /; sign linker: clang -O2 -lm \(option\.ms\)/);
  assert.match(ir, /; sign options\.opt: O2/);
  assert.match(ir, /; sign target cpu: x86-64-v2/);
  assert.match(ir, /target triple = "x86_64-unknown-linux-musl"/);
  // Explicit CLI target wins over the declared default.
  execFileSync(process.execPath,
    [sign, join(dir, "main.sn"), "--target", "aarch64", "-o", out, "--quiet"], { env });
  assert.match(readFileSync(out, "utf8"), /target triple = "aarch64-unknown-linux-gnu"/);
});

test("option.ms: hierarchy child wins, parent settings inherit, imports lower", () => {
  const root = mkdtempSync(join(tmpdir(), "option-hier-"));
  const child = join(root, "child");
  mkdirSync(child);
  writeFileSync(join(root, "arch.ms"), [
    "#option:",
    "\toptions:",
    "\t\ttarget: `x64`",
    "\t\tmode: `cut`",
    "\ttargets:",
    "\t\tx64:",
    "\t\t\ttriple: `x86_64-unknown-linux-musl`",
    "\t\t\tdatalayout: `e-m:e-i64:64-S128`",
    "\t\t\tcpu: `x86-64-v2`",
    "",
  ].join("\n"));
  writeFileSync(join(root, "option.ms"), [
    "#option:",
    "\timports: [`arch.ms`]",
    "\toptions:",
    "\t\tmode: `split`",
    "\t\tquiet: true",
    "\tlinker:",
    "\t\tcc: `clang`",
    "",
  ].join("\n"));
  // Child without option.ms follows the parent's settings;
  // assembly is not inherited.
  assert.deepEqual(readMetasign(child), {
    options: { target: "x64", mode: "split", quiet: true },
    linker: { cc: "clang" },
    targets: { x64: {
      triple: "x86_64-unknown-linux-musl",
      datalayout: "e-m:e-i64:64-S128", cpu: "x86-64-v2",
    } },
  });
  // Child wins field by field; untouched parent fields stand.
  writeFileSync(join(child, "option.ms"), [
    "#option:",
    "\toptions:",
    "\t\ttarget: `aarch64`",
    "\t\tquiet: false",
    "\ttargets:",
    "\t\tx64:",
    "\t\t\ttriple: `x86_64-pc-linux-gnu`",
    "\t\t\tdatalayout: `e-m:e-i64:64-S128`",
    "",
  ].join("\n"));
  const merged = readMetasign(child);
  assert.deepEqual(merged.options, { target: "aarch64", mode: "split", quiet: false });
  assert.equal(merged.targets.x64.cpu, "x86-64-v2");
  assert.equal(merged.targets.x64.triple, "x86_64-pc-linux-gnu");
  // Settings-only declaration governs any input in the folder.
  assert.deepEqual(metasignFor(child, join(child, "anything.sn")), merged);
  // Import cycles and missing imports are loud.
  writeFileSync(join(child, "option.ms"), "#option:\n\timports: [`loop.ms`]\n");
  writeFileSync(join(child, "loop.ms"), "#option:\n\timports: [`option.ms`]\n");
  assert.throws(() => readMetasign(child), /import cycle/);
  writeFileSync(join(child, "option.ms"), "#option:\n\timports: [`nope.ms`]\n");
  assert.throws(() => readMetasign(child), /does not exist/);
  // exports and legacy face together is one-writing loud.
  assert.throws(
    () => parseMetasign("#option:\n\tentry: `main`\n\tmodules: [`a`]\n\tface: [`x`]\n\texports: [`x`]\n"),
    /both face and exports/,
  );
});

test("option.sn: the settings merge written in Sign, child wins", () => {
  const src = readFileSync(join(process.cwd(), "bin/option.sn"), "utf8");
  const { values } = evaluateProgram(
    `${src}\nchild:\n\ttarget: \`aarch64\`\n\tquiet: 0\n` +
    `parent:\n\ttarget: \`wasm\`\n\tmode: \`split\`\n\tquiet: 1\n` +
    `(optionMerge child parent) ' target\n` +
    `(optionMerge child parent) ' mode\n` +
    `(optionMerge child parent) ' quiet\n` +
    `(optionMerge child parent) ' opt`,
  );
  const lines = values
    .filter((v) => !v.text.includes(" : "))
    .map((v) => printValue(v.value as never));
  assert.deepEqual(lines.slice(-4), ["`aarch64`", "`split`", "0", "!_"]);
});
