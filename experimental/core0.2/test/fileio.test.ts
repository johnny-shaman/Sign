import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { compileProgram } from "../src/compile.js";
import { evaluateProgram, printValue } from "../src/evaluate.js";
import { extractRegion, FileStream, preloadRegion } from "../src/fileio.js";

/** File-IO stream library (2026-12-12): a host file
 *  device bound at a place address. Region protocol
 *  [length, word...] at 8-byte width; !_ for end and
 *  failure; chars by code point, birth erased. */

declare const WebAssembly: {
  Module: new (bytes: Uint8Array) => object;
  Instance: new (
    module: object,
    imports: Record<string, never>,
  ) => { readonly exports: Record<string, unknown> };
};

type Exported = (...args: bigint[]) => [bigint, number];
const BASE = 0x10000000n;
const dir = (): string => mkdtempSync(join(tmpdir(), "sign-fileio-"));

function oracle(source: string, stream: FileStream): Map<string, string> {
  const { values } = evaluateProgram(source, { devices: new Map([[BASE, stream]]) });
  return new Map(values.map((v) => [v.text.split(" :")[0] as string, v.value ? printValue(v.value) : "not-yet"]));
}

test("fileio oracle: write words to a file one # at a time and read them back", () => {
  const path = join(dir(), "out.txt");
  const stream = FileStream.openWrite(path);
  // `#` is a single write and does not loop over a
  // row: the length and each word take their own `#`
  // (a program loops by recursion or map).
  const written = oracle(
    [
      "l : 8x10000000 # 3",
      "a : 8x10000000 ' 1~ # 104",
      "b : 8x10000000 ' 2~ # 105",
      "w : 8x10000000 ' 3~ # 33",
    ].join("\n"),
    stream,
  );
  assert.equal(written.get("w"), "0x10000018"); // success answers the destination
  assert.equal(readFileSync(path, "utf8"), "hi!");

  const back = FileStream.openRead(path);
  const read = oracle(
    ["len : 8x10000000 ' 0", "a : 8x10000000 ' 1", "b : 8x10000000 ' 2", "c : 8x10000000 ' 3", "end : 8x10000000 ' 4"].join("\n"),
    back,
  );
  assert.equal(read.get("len"), "3");
  assert.equal(read.get("a"), "104");
  assert.equal(read.get("b"), "105");
  assert.equal(read.get("c"), "33");
  assert.equal(read.get("end"), "!_"); // end of stream
});

test("fileio oracle: a string loops by map, one single # per char", () => {
  const stream = FileStream.openWrite(join(dir(), "map.txt"), "words");
  // The designer's form: [place #,] str~ — the map
  // loops, `#` itself writes once per char.
  oracle("m : [8x10000000 ' 1~ #,] `Hi`~", stream);
  assert.equal(stream.readWord(1), 105n); // the last single write stands
});

test("fileio oracle: @[place] input is a single read", () => {
  const path = join(dir(), "in.txt");
  writeFileSync(path, "hi!");
  const stream = FileStream.openRead(path);
  const read = oracle(
    ["len : @[8x10000000]", "a : @[8x10000000 ' 1~]"].join("\n"),
    stream,
  );
  assert.equal(read.get("len"), "3"); // one read, one word
  assert.equal(read.get("a"), "104");
});

test("fileio oracle: failure answers !_ — missing file, void and function writes", () => {
  const missing = FileStream.openRead(join(dir(), "nope.txt"));
  assert.equal(missing.failed, true);
  const read = oracle(["a : 8x10000000 ' 0", "w : 8x10000000 # 1"].join("\n"), missing);
  assert.equal(read.get("a"), "!_");
  assert.equal(read.get("w"), "!_");

  const stream = FileStream.openWrite(join(dir(), "x.txt"));
  const voids = oracle(["v : 8x10000000 # !_", "f : x ? x", "g : 8x10000000 # f"].join("\n"), stream);
  assert.equal(voids.get("v"), "!_");
  assert.equal(voids.get("g"), "!_");
});

test("fileio oracle: chars write by code point and read back as Int codes", () => {
  const path = join(dir(), "chars.txt");
  const stream = FileStream.openWrite(path);
  oracle(["l : 8x10000000 # 2", "a : 8x10000000 ' 1~ # 0u3042", "w : 8x10000000 ' 2~ # 0u3044"].join("\n"), stream);
  assert.equal(readFileSync(path, "utf8"), "あい");
  const read = oracle("a : 8x10000000 ' 1", FileStream.openRead(path));
  assert.equal(read.get("a"), "12354"); // 0u3042, birth erased
});

test("fileio oracle: an unbound place keeps the V12 refusal, loudly", () => {
  const { values } = evaluateProgram("r : 8x10000000 ' 0\nw : 8x10000000 # 1");
  assert.deepEqual(values.map((v) => v.value), [undefined, undefined]);
});

test("fileio host stream: next and n-back over the read cache", () => {
  const path = join(dir(), "seq.txt");
  writeFileSync(path, "abcd");
  const stream = FileStream.openRead(path);
  assert.equal(stream.next(), 97n);
  assert.equal(stream.next(), 98n);
  assert.equal(stream.back(0), 98n); // last read
  assert.equal(stream.back(1), 97n);
  assert.equal(stream.back(2), undefined); // before the start: !_
  assert.equal(stream.next(), 99n);
  assert.equal(stream.next(), 100n);
  assert.equal(stream.next(), undefined); // end: !_
});

test("fileio host stream: words mode carries i64 intermediates", () => {
  const path = join(dir(), "phase.bin");
  const stream = FileStream.openWrite(path, "words");
  for (const [i, word] of [3n, 9007199254740993n, -5n, 42n].entries()) {
    assert.equal(stream.writeWord(i, word), true);
  }
  const back = FileStream.openRead(path, "words");
  assert.deepEqual(back.content(), [9007199254740993n, -5n, 42n]);
});

test("fileio compiled: # writes the region, host extracts it to the file", () => {
  const path = join(dir(), "compiled.txt");
  const result = compileProgram(
    ["l : 8x10000000 # 3", "a : 8x10000000 ' 1~ # 104", "b : 8x10000000 ' 2~ # 105", "w : 8x10000000 ' 3~ # 33"].join("\n"),
  );
  assert.deepEqual(result.skipped, []);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(result.wasm), {});
  const exports = instance.exports as Record<string, unknown>;
  // Each definition is one `#` write; calling them
  // in order is the loop here (a program loops by
  // recursion or map).
  for (const name of ["l", "a", "b"]) (exports[name] as Exported)();
  const answer = (exports["w"] as Exported)();
  assert.deepEqual(answer, [BASE + 24n, 1]);
  const stream = FileStream.openWrite(path);
  assert.equal(extractRegion(exports["memory"] as { buffer: ArrayBuffer }, BASE, stream), true);
  assert.equal(readFileSync(path, "utf8"), "hi!");
});

test("fileio compiled: preloaded region reads back, end checked in Sign", () => {
  const path = join(dir(), "in.txt");
  writeFileSync(path, "hi!");
  const src = [
    "at2 : n ?",
    "\tn < (8x10000000 ' 0) : 8x10000000 ' 3",
    "\t!_",
    "hit : at2 2",
    "end : at2 3",
  ].join("\n");
  const result = compileProgram(src);
  assert.deepEqual(result.skipped, []);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(result.wasm), {});
  const exports = instance.exports as Record<string, unknown>;
  preloadRegion(exports["memory"] as { buffer: ArrayBuffer }, BASE, FileStream.openRead(path));
  assert.deepEqual((exports["hit"] as Exported)(), [33n, 1]);
  assert.equal((exports["end"] as Exported)()[1], 0); // !_ past the end
});

test("fileio lib: nth and back over the read cache, oracle and compiled", () => {
  const lib = readFileSync(new URL("../../lib/file.sn", import.meta.url), "utf8");
  const main = [
    "`file.sn`@~",
    "a : nth [10 20 30] 1",
    "b : back [10 20 30] 0",
    "c : back [10 20 30] 2",
    "d : back [10 20 30] 3",
  ].join("\n");
  const imports = new Map([["file.sn", lib]]);
  const { values } = evaluateProgram(main, { imports });
  const byName = new Map(values.map((v) => [v.text.split(" :")[0] as string, v.value ? printValue(v.value) : "not-yet"]));
  assert.equal(byName.get("a"), "20");
  assert.equal(byName.get("b"), "30");
  assert.equal(byName.get("c"), "10");
  assert.equal(byName.get("d"), "!_");

  const result = compileProgram(main, undefined, { imports });
  assert.deepEqual(result.skipped, []);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(result.wasm), {});
  const exports = instance.exports as Record<string, Exported | undefined>;
  assert.deepEqual(exports["a"]?.(), [20n, 1]);
  assert.deepEqual(exports["b"]?.(), [30n, 1]);
  assert.deepEqual(exports["c"]?.(), [10n, 1]);
  assert.equal(exports["d"]?.()[1], 0);
});
