import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync, mkdtempSync, readFileSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { emitLlvm, emitX64 } from "../src/codegen-direct.js";
import { assembleElfX64 } from "../src/elf-x64.js";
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

// ask wiring (2026-12-24): standard input stands bound at
// place 8x10000000 in the FileStream region protocol
// (word 0 length, words 1.. code points), the host-side
// binding. The program reads digits through io.sn's ask
// face, one word per ask, advancing the place by slice;
// the answer is not decided at compile time, so
// pre-evaluation declines by name and the runtime stream
// stands. Invalid / empty input answers !_ (no output),
// never a fabricated number.
test("io lib ask: stdin place reads through SNIR, direct ELF, LLVM", () => {
  const prog = [
    "io@~",
    "parse: p n seen?",
    "\t(48 <= (ask p) <= 57) & parse (p ' 1~) " +
      "((n * 10) + ((ask p) - 48)) 1 | [seen n]",
    "fib: n? (n < 2 & n) | (fib (n - 1)) + (fib (n - 2))",
    "run: [seen n]? (0 < seen) & fib n | !_",
    "main: run (parse (8x10000000 ' 1~) 0 0)",
  ].join("\n");
  const emitted = emitSnir(prog, new Set(), { imports });
  assert.deepEqual(emitted.preevaluated, []);
  assert.ok(emitted.preevalOpen.some(
    (o) => o.includes("address literal 8x10000000")),
    emitted.preevalOpen.join("; "));
  // The only emitter open is the named boundary face
  // this program stands: ask's @ of a local seat. say's
  // EMIT address side left with say itself, which
  // snir-dead-def-elim removed as unreachable from main
  // (dead-def-open-ledger).
  assert.ok(emitted.deadDefElim.includes("say"),
    emitted.deadDefElim.join(", "));
  assert.equal(emitted.open.length, 1, emitted.open.join("; "));
  const forth = (input: string) => {
    const io2 = {
      log: [] as (number | string)[],
      input: [...input].map((c) => c.codePointAt(0) as number),
    };
    runForth(emitted.prog, io2);
    return io2.log;
  };
  assert.deepEqual(forth("10\n"), [55]);
  assert.deepEqual(forth("0\n"), [0]);
  assert.deepEqual(forth("x\n"), []);
  assert.deepEqual(forth(""), []);
  // A place get reads the region word at a position, and
  // ask at the base reads the length word.
  const len = emitSnir("io@~\nmain: ask 8x10000000\n",
    new Set(), { imports });
  const lenIo = { log: [] as (number | string)[],
    input: [104, 105, 33] };
  runForth(len.prog, lenIo);
  assert.deepEqual(lenIo.log, [3]);

  const dir = mkdtempSync(join(tmpdir(), "sign-ask-stdin-"));
  const elfPath = join(dir, "ask-elf");
  writeFileSync(elfPath,
    assembleElfX64(emitX64(emitted.prog, new Map()).text));
  chmodSync(elfPath, 0o755);
  const runElf = (input: string) =>
    spawnSync(elfPath, [], { input, encoding: "utf8" });
  assert.equal(runElf("28\n").stdout, "317811\n");
  assert.equal(runElf("10\n").stdout, "55\n");
  assert.equal(runElf("x\n").stdout, "");
  assert.equal(runElf("").stdout, "");
  assert.equal(runElf("28\n").status, 0);

  if (spawnSync("clang", ["--version"],
      { encoding: "utf8" }).status === 0) {
    const llPath = join(dir, "ask.ll");
    const llvmPath = join(dir, "ask-llvm");
    writeFileSync(llPath, emitLlvm(emitted.prog, new Map()).text);
    const cc = spawnSync("clang", ["-O3", llPath, "-o", llvmPath],
      { encoding: "utf8" });
    assert.equal(cc.status, 0, cc.stderr);
    const runLlvm = (input: string) =>
      spawnSync(llvmPath, [], { input, encoding: "utf8" });
    assert.equal(runLlvm("28\n").stdout, "317811\n");
    assert.equal(runLlvm("x\n").stdout, "");
    assert.equal(runLlvm("").stdout, "");
  }
});

// Driver wiring (2026-12-24): bin/sign.mjs --direct
// resolves io@~/fs@~ by the shared host shape (same
// folder first, then --pkgs, then lib/), collects pins
// from the sibling .st propositions, and writes a direct
// x64 ELF (LLVM IR text with --llvm). The stdin fib cell
// runs native through the driver; pre-evaluation declines
// by name on the address literal. An unresolved package
// or an unknown name is a loud refusal, no output.
test("io lib driver: --direct resolves io/fs, stdin fib runs native", () => {
  const root = join(here, "..", "..");
  const driver = join(root, "bin", "sign.mjs");
  const dir = mkdtempSync(join(tmpdir(), "sign-driver-direct-"));
  const main = [
    "io@~",
    "parse: p n seen?",
    "\t(48 <= (ask p) <= 57) & parse (p ' 1~) " +
      "((n * 10) + ((ask p) - 48)) 1 | [seen n]",
    "go: n a b? (n < 1 & a) | go (n - 1) b (a + b)",
    "run: [seen n]? (0 < seen) & go n 0 1 | !_",
    "main: run (parse (8x10000000 ' 1~) 0 0)",
  ].join("\n");
  writeFileSync(join(dir, "main.sn"), main + "\n");
  writeFileSync(join(dir, "main.st"),
    "go 10 0 1 == 55\ngo 0 0 1 == 0\nrun [1 10] == 55\n");
  const prog = join(dir, "prog");
  const built = spawnSync("node",
    [driver, "--direct", join(dir, "main.sn"), "-o", prog],
    { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  assert.match(built.stdout, /\(direct\/x64, \d+ms\)/);
  // Pre-evaluation declines by name; the run pattern mouth
  // pin stays open by name (its guard's void side answers
  // !_ , which no comparison proposition can pass on).
  assert.match(built.stderr,
    /direct open: main: main: address literal 8x10000000/);
  assert.match(built.stderr, /direct open: run: pin not closed/);
  const run = (input: string) =>
    spawnSync(prog, [], { input, encoding: "utf8" });
  assert.equal(run("28\n").stdout, "317811\n");
  assert.equal(run("10\n").stdout, "55\n");
  assert.equal(run("0\n").stdout, "0\n");
  assert.equal(run("x\n").stdout, "");
  assert.equal(run("").stdout, "");
  assert.equal(run("28\n").status, 0);

  // LLVM text through the same driver route.
  if (spawnSync("clang", ["--version"],
      { encoding: "utf8" }).status === 0) {
    const ll = join(dir, "prog.ll");
    const llvmProg = join(dir, "prog-llvm");
    const builtLl = spawnSync("node",
      [driver, "--direct", "--llvm", join(dir, "main.sn"),
        "-o", ll, "-q"],
      { encoding: "utf8" });
    assert.equal(builtLl.status, 0, builtLl.stderr);
    const cc = spawnSync("clang", ["-O3", ll, "-o", llvmProg],
      { encoding: "utf8" });
    assert.equal(cc.status, 0, cc.stderr);
    assert.equal(spawnSync(llvmProg, [],
      { input: "28\n", encoding: "utf8" }).stdout, "317811\n");
    assert.equal(spawnSync(llvmProg, [],
      { input: "", encoding: "utf8" }).stdout, "");
  }

  // fs@~ reading side resolves from lib/ the same way.
  const fsDir = mkdtempSync(join(tmpdir(), "sign-driver-fs-"));
  writeFileSync(join(fsDir, "main.sn"),
    "fs@~\nmain: fsRead 8x10000000 0\n");
  const fsProg = join(fsDir, "prog");
  const builtFs = spawnSync("node",
    [driver, "--direct", join(fsDir, "main.sn"), "-o", fsProg, "-q"],
    { encoding: "utf8" });
  assert.equal(builtFs.status, 0, builtFs.stderr);
  assert.equal(spawnSync(fsProg, [],
    { input: "hi!", encoding: "utf8" }).stdout, "104\n");

  // A same-folder io.sn wins over lib/io.sn.
  const localDir = mkdtempSync(join(tmpdir(), "sign-driver-local-"));
  writeFileSync(join(localDir, "io.sn"), "#say: x? x + 1\n");
  writeFileSync(join(localDir, "main.sn"), "io@~\nmain: say 41\n");
  const localProg = join(localDir, "prog");
  const builtLocal = spawnSync("node",
    [driver, "--direct", join(localDir, "main.sn"),
      "-o", localProg, "-q"],
    { encoding: "utf8" });
  assert.equal(builtLocal.status, 0, builtLocal.stderr);
  assert.equal(spawnSync(localProg, [],
    { encoding: "utf8" }).stdout, "42\n");

  // Unresolved package and unknown name: loud refusal,
  // exit 1, no output written, no fallback.
  const badDir = mkdtempSync(join(tmpdir(), "sign-driver-bad-"));
  writeFileSync(join(badDir, "main.sn"), "nosuch@~\nmain: 1\n");
  const badOut = join(badDir, "prog");
  const bad = spawnSync("node",
    [driver, "--direct", join(badDir, "main.sn"), "-o", badOut],
    { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /unresolved package nosuch/);
  assert.throws(() => readFileSync(badOut));
  writeFileSync(join(badDir, "main2.sn"), "main: say 42\n");
  const bad2Out = join(badDir, "prog2");
  const bad2 = spawnSync("node",
    [driver, "--direct", join(badDir, "main2.sn"), "-o", bad2Out],
    { encoding: "utf8" });
  assert.equal(bad2.status, 1);
  assert.match(bad2.stderr, /unknown name say/);
  assert.throws(() => readFileSync(bad2Out));
});

// Partial pre-evaluation (2026-12-24): a value decided
// beforehand is computed to completion at compile time.
// The target is what has no input operation in its reach;
// output stands outside the known part and keeps its
// order in the residual stream.
test("partial preeval: say over a known part, IO order kept", () => {
  const fib =
    "fib: n? (n < 2 & n) | (fib (n - 1)) + (fib (n - 2))";
  const emitted = emitSnir(
    ["io@~", fib, "main: say (fib 20)"].join("\n"),
    new Set(), { imports });
  assert.deepEqual(emitted.preevaluated,
    [{ name: "main: (apply fib 20)", answer: "6765" }]);
  assert.ok(emitted.preevalOpen.some(
    (o) => o.includes("# mark")), emitted.preevalOpen.join("; "));
  const mainWords = emitted.prog.defs.get("main") ?? [];
  assert.ok(mainWords.some(
    (w) => w[0] === "LIT" && w[1] === 6765), JSON.stringify(mainWords));
  assert.ok(!mainWords.some(
    (w) => w[0] === "CALL" && w[1] === "fib"),
    JSON.stringify(mainWords));
  const log = { log: [] as (number | string)[] };
  runForth(emitted.prog, log);
  // say's write, then the main stream's EMIT of the seat.
  assert.deepEqual(log.log, [6765, 6765]);

  // A known part beside an output: the output still
  // happens first at runtime, in written order.
  const ordered = emitSnir(
    ["io@~", fib, "main: say ((fib 10) + (say 2))"].join("\n"),
    new Set(), { imports });
  assert.deepEqual(ordered.preevaluated,
    [{ name: "main: (apply fib 10)", answer: "55" }]);
  const orderedLog = { log: [] as (number | string)[] };
  runForth(ordered.prog, orderedLog);
  assert.deepEqual(orderedLog.log, [2, 57, 57]);

  // A budget too small declines by name and the runtime
  // stream still answers correctly.
  const starved = emitSnir(
    ["io@~", fib, "main: say (fib 20)"].join("\n"),
    new Set(), { imports, preevaluate: { workLimit: 10 } });
  assert.deepEqual(starved.preevaluated, []);
  assert.ok(starved.preevalOpen.some(
    (o) => o.includes("partial (apply fib 20) declined") &&
      o.includes("resource-work")), starved.preevalOpen.join("; "));
  const starvedLog = { log: [] as (number | string)[] };
  runForth(starved.prog, starvedLog);
  assert.deepEqual(starvedLog.log, [6765, 6765]);

  // Past the range materialization bound (100000 terms)
  // the answer is !_ in every route, and its cap-shaped
  // absence is not baked over the runtime reading either:
  // the RANGE/MAT stream stands, named. Inside the bound
  // the same shape answers truly (1..100000 below).
  const capped = emitSnir(
    "io@~\nmain: say ([+] [1 ~ 200000]~)\n",
    new Set(), { imports });
  assert.deepEqual(capped.preevaluated, []);
  assert.ok(capped.preevalOpen.some(
    (o) => o.includes("fn answer is not baked")),
    capped.preevalOpen.join("; "));
  const cappedWords = capped.prog.defs.get("main") ?? [];
  assert.ok(cappedWords.some((w) => w[0] === "RANGE") &&
    cappedWords.some((w) => w[0] === "MAT"),
    JSON.stringify(cappedWords));
  assert.ok(!cappedWords.some(
    (w) => w[0] === "LIT" && w[1] === 5000150001),
    JSON.stringify(cappedWords));
  const inside = emitSnir("main: [+] [1 ~ 100000]~");
  assert.deepEqual(inside.preevaluated,
    [{ name: "main", answer: "5000050000" }]);
});

test("partial preeval: known part beside an ask seat, native agree", () => {
  const prog = [
    "io@~",
    "parse: p n seen?",
    "\t(48 <= (ask p) <= 57) & parse (p ' 1~) " +
      "((n * 10) + ((ask p) - 48)) 1 | [seen n]",
    "fib: n? (n < 2 & n) | (fib (n - 1)) + (fib (n - 2))",
    "run: [seen n]? (0 < seen) & ((fib 10) + n) | !_",
    "main: run (parse (8x10000000 ' 1~) 0 0)",
  ].join("\n");
  const emitted = emitSnir(prog, new Set(), { imports });
  assert.deepEqual(emitted.preevaluated,
    [{ name: "run: (apply fib 10)", answer: "55" }]);
  assert.ok(emitted.preevalOpen.some(
    (o) => o.includes("address literal 8x10000000")),
    emitted.preevalOpen.join("; "));
  const runWords = emitted.prog.defs.get("run") ?? [];
  assert.ok(runWords.some(
    (w) => w[0] === "LIT" && w[1] === 55), JSON.stringify(runWords));
  assert.ok(!runWords.some(
    (w) => w[0] === "CALL" && w[1] === "fib"),
    JSON.stringify(runWords));
  const forth = (input: string) => {
    const io2 = {
      log: [] as (number | string)[],
      input: [...input].map((c) => c.codePointAt(0) as number),
    };
    runForth(emitted.prog, io2);
    return io2.log;
  };
  assert.deepEqual(forth("10\n"), [65]);
  assert.deepEqual(forth("0\n"), [55]);
  // Invalid / empty input still answers !_ (no output),
  // never the known part alone.
  assert.deepEqual(forth("x\n"), []);
  assert.deepEqual(forth(""), []);

  const dir = mkdtempSync(join(tmpdir(), "sign-partial-"));
  const elfPath = join(dir, "partial-elf");
  writeFileSync(elfPath,
    assembleElfX64(emitX64(emitted.prog, new Map()).text));
  chmodSync(elfPath, 0o755);
  const runElf = (input: string) =>
    spawnSync(elfPath, [], { input, encoding: "utf8" });
  assert.equal(runElf("10\n").stdout, "65\n");
  assert.equal(runElf("0\n").stdout, "55\n");
  assert.equal(runElf("x\n").stdout, "");
  assert.equal(runElf("").stdout, "");
  assert.equal(runElf("10\n").status, 0);

  if (spawnSync("clang", ["--version"],
      { encoding: "utf8" }).status === 0) {
    const llPath = join(dir, "partial.ll");
    const llvmPath = join(dir, "partial-llvm");
    writeFileSync(llPath, emitLlvm(emitted.prog, new Map()).text);
    const cc = spawnSync("clang", ["-O3", llPath, "-o", llvmPath],
      { encoding: "utf8" });
    assert.equal(cc.status, 0, cc.stderr);
    const runLlvm = (input: string) =>
      spawnSync(llvmPath, [], { input, encoding: "utf8" });
    assert.equal(runLlvm("10\n").stdout, "65\n");
    assert.equal(runLlvm("x\n").stdout, "");
    assert.equal(runLlvm("").stdout, "");
  }
});
