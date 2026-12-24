import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { evaluateProgram, printValue } from "../src/evaluate.js";
import { FileStream } from "../src/fileio.js";
import { runForth } from "../src/snir.js";
import { emitSnir, snirPinsFromSt } from "../src/snir-emit.js";
import { runStTest } from "../src/sttest.js";

// io.sn is an external library (2026-12-24): the #/@
// primitives stay in the language, their use lives
// outside it. The boundary is address and seat; IO
// carries no type and the ledger stays empty. A user
// spreads it with io@~; the host hands the source in
// by name, as with every package.
const here = dirname(fileURLToPath(import.meta.url));
const io = readFileSync(join(here, "..", "..", "lib", "io.sn"), "utf8");
const imports = new Map([["io", io]]);

test("io lib: say writes once and returns its seat", () => {
  const main = "io@~\nmain: say 42\n";
  const values = evaluateProgram(main, { imports }).values;
  const row = values.find((v) => v.text.startsWith("main"));
  assert.equal(row?.value !== undefined ? printValue(row.value) : "!_", "42");

  const { prog, open } = emitSnir(main, new Set(), { imports });
  assert.ok(!open.some((o) => o.includes("unknown name")), open.join("; "));
  const log = { log: [] as (number | string)[] };
  runForth(prog, log);
  // say's EMIT, then main's own EMIT: the write happened
  // once inside say, the value crossed back unchanged.
  assert.deepEqual(log.log, [42, 42]);
});

test("io lib: the type is remembered from tests, not carried by IO", () => {
  const st = runStTest(io, "say 42 == 42\nsay 0 == 0");
  const pin = st.pins.find((p) => p.name === "say");
  assert.ok(pin !== undefined, JSON.stringify(st.pins));
  assert.equal(pin.seat, "Int -> Int");
  // The scalar seat asserts on the SNIR CALL word.
  assert.deepEqual(snirPinsFromSt(st.pins).pins.get("say"),
    { in: ["Int"], out: ["Int"] });
  // ask is untested: an open proposition, named.
  assert.ok(st.ledger.some((l) => l.startsWith("ask:")), st.ledger.join("; "));
});

test("io lib: without the spread, say is an open name", () => {
  const { open } = emitSnir("main: say 42\n");
  assert.ok(open.some((o) => o.includes("unknown name say")), open.join("; "));
});

// Ordinary IO async (2026-12-24): say/ask are held as
// delays first. sayLater does not write, askLater does
// not read; force does it once. Not-yet / end / failure
// all answer !_ at force, and nothing blocks.
test("io lib async: sayLater holds, force writes once; askLater force before arrival is !_ ", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-io-lib-"));
  const path = join(dir, "in.txt");
  writeFileSync(path, "hi!");
  const stream = FileStream.openReadAsync(path);
  const prog = [
    "io@~",
    "held : sayLater",
    "x : @held 42",
    "later : askLater",
    "y : @later 8x10000000",
  ].join("\n");
  const run = () => new Map(evaluateProgram(prog, {
    imports, devices: new Map([[0x10000000n, stream]]),
  }).values.filter((v) => !v.text.startsWith("#"))
    .map((v) => [v.text.split(" :")[0] as string,
      v.value ? printValue(v.value) : "not-yet"]));
  const early = run();
  assert.match(early.get("held") ?? "", /^\$#/); // a delay, not yet written
  assert.equal(early.get("x"), "42"); // force writes once, seat returns
  assert.equal(early.get("y"), "!_"); // not arrived, and nothing blocked
  assert.equal(stream.deliver(), true);
  assert.equal(run().get("y"), "3"); // force after arrival reads (length word)
});

test("io lib async: forcing sayLater with a function is no solution, no trace", () => {
  const { values } = evaluateProgram(
    "io@~\nf: x? x\nheld : sayLater\nx : @held f\n", { imports });
  const x = values.find((v) => v.text.startsWith("x :"));
  assert.equal(x?.value ? printValue(x.value) : "not-yet", "<function>");
});
