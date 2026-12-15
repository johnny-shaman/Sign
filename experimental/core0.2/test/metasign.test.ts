import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
  });
  // Spread order and face are checked against the folder.
  const main = readFileSync(join(SELFHOST, "main.sn"), "utf8");
  assert.equal(checkMetasign(SELFHOST, meta, main), meta);
  assert.deepEqual(metasignFor(SELFHOST, join(SELFHOST, "main.sn")), meta);
  // Another entry borrowing the folder is not governed.
  assert.equal(metasignFor(SELFHOST, join(SELFHOST, "type.sn")), null);
});

test("metasign: the file is an ordinary Sign structure", () => {
  const src = readFileSync(join(SELFHOST, "metasign.sn"), "utf8");
  const { values } = evaluateProgram(
    `${src}\nmetasign ' entry\n(metasign ' modules) ' 0\n(metasign ' face) ' 2`,
  );
  const lines = values
    .filter((v) => !v.text.includes(" : "))
    .map((v) => printValue(v.value as never));
  assert.deepEqual(lines.slice(-3), ["`main`", "`tools`", "`ir`"]);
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
