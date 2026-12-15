import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
    modules: ["tools", "lexer", "parser", "front", "codegen", "llvm"],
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
  const src = readFileSync(join(SELFHOST, "metasign.ms"), "utf8");
  const { values } = evaluateProgram(
    `${src}\nmetasign ' entry\n(metasign ' modules) ' 0\n(metasign ' face) ' 2` +
    `\n(metasign ' options) ' target\n(metasign ' linker) ' cc` +
    `\n((metasign ' targets) ' x64) ' triple`,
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
  assert.throws(() => checkMetasign(dir, meta, "a@~\n#y : 2\n"), /face name x is not defined/);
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
  const meta = parseMetasign(ms, "metasign.ms");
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
  writeFileSync(join(dir, "metasign.ms"), ms);
  assert.deepEqual(readMetasign(dir), meta);
  writeFileSync(join(dir, "metasign.sn"), ms);
  assert.throws(() => readMetasign(dir), /both metasign\.ms and metasign\.sn/);
});

test("metasign: driver defaults from *.ms, CLI wins, header names linker/target", () => {
  const dir = mkdtempSync(join(tmpdir(), "metasign-driver-"));
  writeFileSync(join(dir, "a.sn"), "#y : 1\n");
  writeFileSync(join(dir, "main.sn"), "a@~\n#x : 2\n");
  writeFileSync(join(dir, "metasign.ms"), [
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
  // No command-line options at all: metasign.ms beside the
  // input governs target/mode/out/st/quiet/llvm.
  const stdout = execFileSync(process.execPath, [sign, join(dir, "main.sn")], { env });
  assert.equal(stdout.toString(), "");
  const ir = readFileSync(out, "utf8");
  assert.match(ir, /^; sign --target x64/m);
  assert.match(ir, /; sign linker: clang -O2 -lm \(metasign\.ms\)/);
  assert.match(ir, /; sign options\.opt: O2/);
  assert.match(ir, /; sign target cpu: x86-64-v2/);
  assert.match(ir, /target triple = "x86_64-unknown-linux-musl"/);
  // Explicit CLI target wins over the declared default.
  execFileSync(process.execPath,
    [sign, join(dir, "main.sn"), "--target", "aarch64", "-o", out, "--quiet"], { env });
  assert.match(readFileSync(out, "utf8"), /target triple = "aarch64-unknown-linux-gnu"/);
});
