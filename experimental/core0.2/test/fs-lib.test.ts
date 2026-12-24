import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

import { evaluateProgram, printValue } from "../src/evaluate.js";
import { AsyncLibrary, FileStream } from "../src/fileio.js";
import { readProgram } from "../src/syntax.js";
import { emitSnir } from "../src/snir-emit.js";
import { runStTest } from "../src/sttest.js";

// fs.sn is an external library (2026-12-24): a file is a
// place (address); binding that address to a real file is
// the outside's work (SDK / datasheet / option.ms), here
// the host FileStream bound at BASE. The library faces
// speak address and seat only — open/read/write/close,
// !_ for end and failure — and never hand the address
// back out (say does not say an address; the answers are
// the length seat and the word seat). A function value is
// not written: a function-returning function's answer is
// an address, no solution, !_ with no trace.
const here = dirname(fileURLToPath(import.meta.url));
const fsLib = readFileSync(join(here, "..", "..", "lib", "fs.sn"), "utf8");
const imports = new Map([["fs", fsLib]]);
const BASE = 0x10000000n;
const dir = (): string => mkdtempSync(join(tmpdir(), "sign-fs-lib-"));

function run(main: string, stream: FileStream): Map<string, string> {
  const { values } = evaluateProgram(main, {
    imports,
    devices: new Map([[BASE, stream]]),
  });
  return new Map(values
    .filter((v) => !v.text.startsWith("#fs"))
    .map((v) => [v.text.split(" :")[0] as string,
      v.value ? printValue(v.value) : "not-yet"]));
}

test("fs lib: open, read, end is !_", () => {
  const path = join(dir(), "in.txt");
  writeFileSync(path, "hi!");
  const got = run([
    "fs@~",
    "o : fsOpen 8x10000000",
    "r0 : fsRead 8x10000000 0",
    "r2 : fsRead 8x10000000 2",
    "r3 : fsRead 8x10000000 3",
  ].join("\n"), FileStream.openRead(path));
  assert.equal(got.get("o"), "3"); // open answers the length seat
  assert.equal(got.get("r0"), "104");
  assert.equal(got.get("r2"), "33");
  assert.equal(got.get("r3"), "!_"); // past the end
});

test("fs lib: write grows the length, close commits, file stands", () => {
  const path = join(dir(), "out.txt");
  const got = run([
    "fs@~",
    "o : fsOpen 8x10000000",
    "w0 : fsWrite 8x10000000 0 104",
    "w1 : fsWrite 8x10000000 1 105",
    "w2 : fsWrite 8x10000000 2 33",
    "w0b : fsWrite 8x10000000 0 72",
    "c : fsClose 8x10000000",
    "r : fsRead 8x10000000 1",
  ].join("\n"), FileStream.openWrite(path));
  assert.equal(got.get("o"), "0");
  assert.equal(got.get("w0"), "1"); // answers are lengths, never the address
  assert.equal(got.get("w1"), "2");
  assert.equal(got.get("w2"), "3");
  assert.equal(got.get("w0b"), "3"); // overwrite does not grow
  assert.equal(got.get("c"), "3");
  assert.equal(got.get("r"), "105");
  assert.equal(readFileSync(path, "utf8"), "Hi!");
});

test("fs lib: a missing file is !_ on every face, named by absence", () => {
  const got = run([
    "fs@~",
    "o : fsOpen 8x10000000",
    "r : fsRead 8x10000000 0",
    "w : fsWrite 8x10000000 0 104",
    "c : fsClose 8x10000000",
  ].join("\n"), FileStream.openRead(join(dir(), "nope.txt")));
  assert.equal(got.get("o"), "!_");
  assert.equal(got.get("r"), "!_");
  assert.equal(got.get("w"), "!_");
  assert.equal(got.get("c"), "!_");
});

test("fs lib: a function or void argument fills no seat, nothing is written", () => {
  // The seat reading: a function argument composes rather
  // than filling the word seat, and !_ drops from the
  // coproduct — either way fsWrite stands partially applied
  // and no write is attempted. That is the error-collection
  // seat: an address answer is no solution, named here.
  const path = join(dir(), "fn.txt");
  const got = run([
    "fs@~",
    "f: x? x",
    "w : fsWrite 8x10000000 0 f",
    "v : fsWrite 8x10000000 0 !_",
    "o : fsOpen 8x10000000",
  ].join("\n"), FileStream.openWrite(path));
  assert.equal(got.get("w"), "<function>"); // partial, no write attempted
  assert.equal(got.get("v"), "<function>");
  assert.equal(got.get("o"), "0"); // length never moved
  assert.equal(existsSync(path), false); // nothing was written
});

test("fs lib: the type is remembered from tests against the bound device", () => {
  const path = join(dir(), "pin.txt");
  writeFileSync(path, "hi!");
  const st = runStTest(fsLib, [
    "fsOpen 8x10000000 == 3",
    "fsRead 8x10000000 0 == 104",
    "fsRead 8x10000000 2 == 33",
  ].join("\n"), { devices: new Map([[BASE, FileStream.openRead(path)]]) });
  assert.ok(st.tests.every((t) => t.pass), JSON.stringify(st.tests));
  const seat = (name: string) => st.pins.find((p) => p.name === name)?.seat;
  assert.equal(seat("fsOpen"), "Addr -> Int");
  assert.equal(seat("fsRead"), "Addr -> Int -> Int");
  // Untested faces stay open propositions, named in the ledger.
  assert.ok(st.ledger.some((l) => l.startsWith("fsWrite:")), st.ledger.join("; "));
  assert.ok(st.ledger.some((l) => l.startsWith("fsClose:")), st.ledger.join("; "));
});

test("fs lib: without the spread, fsOpen is an open name", () => {
  const { open } = emitSnir("main: fsOpen 8x10000000\n");
  assert.ok(open.some((o) => o.includes("unknown name fsOpen")), open.join("; "));
  // With the spread the names resolve; the # write faces are
  // the named SNIR limit (address side open), not unknown.
  const spread = emitSnir("fs@~\nmain: fsRead 8x10000000 0\n", new Set(), { imports });
  assert.ok(!spread.open.some((o) => o.includes("unknown name")), spread.open.join("; "));
});

test("fs lib async: ask does not read, force before arrival is !_, after arrival the word", () => {
  const path = join(dir(), "later.txt");
  writeFileSync(path, "hi!");
  const stream = FileStream.openReadAsync(path);
  const prog = [
    "fs@~",
    "later : fsAsk 8x10000000",
    "x : @later 0",
    "o : fsOpen 8x10000000",
  ].join("\n");
  const early = run(prog, stream);
  assert.equal(early.get("x"), "!_"); // not yet, and nothing blocked
  assert.equal(early.get("o"), "!_"); // length seat not standing yet
  assert.equal(stream.isPending, true);
  assert.equal(stream.deliver(), true); // the host arrival event
  const late = run(prog, stream);
  assert.equal(late.get("x"), "104"); // force after arrival reads
  assert.equal(late.get("o"), "3");
});

test("fs lib async: a missing file arrives as failure, !_ thereafter", () => {
  const stream = FileStream.openReadAsync(join(dir(), "nope.txt"));
  const prog = ["fs@~", "later : fsAsk 8x10000000", "x : @later 0"].join("\n");
  assert.equal(run(prog, stream).get("x"), "!_"); // not yet
  assert.equal(stream.deliver(), false); // arrival is the failure
  assert.equal(run(prog, stream).get("x"), "!_"); // failed, same answer
});

test("fs lib async: tell does not write, force writes once", () => {
  const path = join(dir(), "tell.txt");
  const stream = FileStream.openWrite(path);
  const held = run([
    "fs@~",
    "later : fsTell 8x10000000 0",
    "o : fsOpen 8x10000000",
  ].join("\n"), stream);
  assert.equal(held.get("o"), "0"); // nothing written while held
  assert.equal(existsSync(path), false);
  const forced = run([
    "fs@~",
    "later : fsTell 8x10000000 0",
    "w : @later 104",
    "c : fsClose 8x10000000",
  ].join("\n"), stream);
  assert.equal(forced.get("w"), "1"); // new length, never the address
  assert.equal(readFileSync(path, "utf8"), "h");
});

test("fs lib async: forcing with a function is no solution, no trace", () => {
  // The address answer is not read as a binary: a function
  // in the word seat fills nothing, the write is not
  // attempted — the error-collection seat, named here.
  const path = join(dir(), "fnlater.txt");
  const got = run([
    "fs@~",
    "f: x? x",
    "later : fsTell 8x10000000 0",
    "w : @later f",
    "o : fsOpen 8x10000000",
  ].join("\n"), FileStream.openWrite(path));
  assert.equal(got.get("w"), "<function>"); // partial, no write attempted
  assert.equal(got.get("o"), "0");
  assert.equal(existsSync(path), false);
});

// Library loading itself is async (2026-12-24): ordinary
// IO is async, so fs.sn arriving is async too. While the
// source is pending the spread brings nothing in and the
// import record says not-yet by name; after delivery the
// same program spreads the face and runs.
test("fs lib async load: fs.sn pending spreads nothing named not-yet, delivered spreads and runs", () => {
  const path = join(dir(), "in.txt");
  writeFileSync(path, "hi!");
  const lib = AsyncLibrary.open(join(here, "..", "..", "lib", "fs.sn"));
  const prog = ["fs@~", "o : fsOpen 8x10000000", "r : fsRead 8x10000000 0"].join("\n");
  const asyncImports = new Map([["fs", lib]]);
  const pending = readProgram(prog, undefined, { imports: asyncImports });
  assert.equal(pending.imports[0]?.resolved, false);
  assert.match(pending.imports[0]?.note ?? "", /not yet/);
  assert.equal(lib.isPending, true);
  assert.equal(lib.deliver(), true); // the host arrival event
  const arrived = readProgram(prog, undefined, { imports: asyncImports });
  assert.equal(arrived.imports[0]?.resolved, true);
  const { values } = evaluateProgram(prog, {
    imports: asyncImports,
    devices: new Map([[BASE, FileStream.openRead(path)]]),
  });
  const got = new Map(values.filter((v) => !v.text.startsWith("#fs"))
    .map((v) => [v.text.split(" :")[0] as string,
      v.value ? printValue(v.value) : "not-yet"]));
  assert.equal(got.get("o"), "3");
  assert.equal(got.get("r"), "104");
});

test("fs lib async load: a missing library stays not-yet by name after delivery", () => {
  const lib = AsyncLibrary.open(join(dir(), "nope.sn"));
  assert.equal(lib.deliver(), false); // arrival is the failure
  const read = readProgram("fs@~\no : fsOpen 8x10000000\n", undefined,
    { imports: new Map([["fs", lib]]) });
  assert.equal(read.imports[0]?.resolved, false);
  assert.match(read.imports[0]?.note ?? "", /not yet/);
});
