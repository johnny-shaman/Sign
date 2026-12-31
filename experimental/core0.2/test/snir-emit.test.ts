import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  emitAarch64, emitLlvm, emitX64, type Pin,
} from "../src/codegen-direct.js";
import { evaluateProgram, printValue } from "../src/evaluate.js";
import { assembleElfAarch64 } from "../src/elf-aarch64.js";
import { assembleElfX64 } from "../src/elf-x64.js";
import { runForth } from "../src/snir.js";
import { emitSnir, snirPinsFromSt } from "../src/snir-emit.js";
import { runStTest } from "../src/sttest.js";

// A real .sn program, no hand-written word stream:
// fib (scalar seat, & / | guards), f (pattern seat, block
// branch), h (list of lists through a pattern seat).
const SN = [
  "fib : n ? (n < 2 & n) | (fib (n - 1)) + (fib (n - 2))",
  "f : [x ~xs] ?",
  "\txs ' 0: x + (f xs)",
  "\tx",
  "h : [r ~rs] ? (f r) + (f (rs ' 0))",
  "main : (fib 15) + (h [[1 2 3] [4 5]])",
].join("\n");
const ST = "fib 10 == 55\nfib 0 == 0\nf [1 2 3] == 6\nf [4] == 4";

test("snir-emit: tree -> SNIR -> interpreter, direct ELF, LLVM agree", () => {
  const st = runStTest(SN, ST);
  const { pins } = snirPinsFromSt(st.pins);
  const { prog, open } = emitSnir(SN, new Set(pins.keys()), { preevaluate: false });
  assert.deepEqual(open, []);
  const io = { log: [] as number[] };
  runForth(prog, io);
  assert.deepEqual(io.log, [625]); // fib 15 = 610, h = 6 + 9

  // The scalar pin fib: Int -> Int has no asserted-mouth
  // surface in compileProgram, but the CALL word asserts it.
  assert.deepEqual(pins.get("fib"), { in: ["Int"], out: ["Int"] });
  assert.deepEqual(pins.get("f"), { in: ["[Int ~Int]@>=1"], out: ["Int"] });

  const x = emitX64(prog, pins);
  assert.ok(!x.open.some((o) => o.startsWith("fib:")), x.open.join("; "));
  assert.ok(x.typedWords > 0);

  const dir = mkdtempSync(join(tmpdir(), "snir-emit-"));
  const elfPath = join(dir, "cell-elf");
  const elf = assembleElfX64(x.text);
  assert.deepEqual([...elf.slice(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  writeFileSync(elfPath, elf);
  chmodSync(elfPath, 0o755);
  const runElf = spawnSync(elfPath, [], { encoding: "utf8" });
  assert.equal(runElf.status, 0, `elf exit ${runElf.status}`);
  assert.equal(runElf.stdout, "625\n");

  if (spawnSync("clang", ["--version"], { encoding: "utf8" }).status === 0) {
    const llPath = join(dir, "cell.ll");
    const lPath = join(dir, "cell-llvm");
    writeFileSync(llPath, emitLlvm(prog, pins).text);
    const cc = spawnSync("clang", ["-O2", llPath, "-o", lPath],
      { encoding: "utf8" });
    assert.equal(cc.status, 0, `clang: ${cc.stderr}`);
    const runL = spawnSync(lPath, [], { encoding: "utf8" });
    assert.equal(runL.stdout, "625\n");
  }
});

test("st: assert grain is per name; a failing proposition blocks only its head", () => {
  const sn = [
    "f : [x ~xs] ?",
    "\txs ' 0: x + (f xs)",
    "\tx",
    "g : [y ~ys] ?",
    "\tys ' 0: y + (g ys)",
    "\ty",
  ].join("\n");
  // f has a failing proposition; g's propositions all hold.
  const r = runStTest(sn, "f [4] == 4\nf [1 2] == 99\ng [1 2] == 3\ng [4] == 4");
  assert.equal(r.pins.find((p) => p.name === "g")?.asserted, true);
  assert.equal(r.pins.find((p) => p.name === "f")?.asserted, false);
  const { pins, open } = snirPinsFromSt(r.pins);
  assert.ok(pins.has("g"));
  assert.ok(open.some((o) => o.startsWith("g:")) === false);
});

test("snir-emit: unsupported shapes are named open, never silent", () => {
  const { open } = emitSnir("main : 0x10");
  assert.ok(open.some((o) => o.includes("literal 0x10")), open.join("; "));
  const elf = (): Uint8Array => assembleElfX64(
    "\t.text\n\t.globl _start\n_start:\n\tfrobnicate %rax\n");
  assert.throws(elf, /unsupported instruction frobnicate/u);
});

test("preeval: beforehand interpreter answer becomes literal words", () => {
  // 2026-12-24 ruling: an answer the interpreter produces
  // beforehand may be used. [+] [1 ~ 28]~ and fib are the
  // bench shapes; the runtime stream carries only the answer.
  for (const [src, answer, log] of [
    ["main : [+] [1 ~ 28]~", "406", [406]],
    ["fib : n ? (n < 2 & n) | (fib (n - 1)) + (fib (n - 2))\nmain : fib 10",
      "55", [55]],
    ["main : `hi`", "`hi`", ["hi"]],
  ] as const) {
    const r = emitSnir(src);
    assert.deepEqual(r.preevaluated, [{ name: "main", answer }], src);
    assert.deepEqual(r.preevalOpen, [], src);
    assert.deepEqual(r.open, [], src);
    const io = { log: [] as (number | string)[] };
    runForth(r.prog, io);
    assert.deepEqual(io.log, [...log], src);
  }
  const range = emitSnir("main : [+] [1 ~ 28]~");
  assert.deepEqual(range.prog.defs.get("main"), [["LIT", 406], ["RET"]]);
  // Turning it off keeps the runtime computation in the stream.
  const off = emitSnir("main : [+] [1 ~ 28]~", new Set(),
    { preevaluate: false });
  assert.deepEqual(off.preevaluated, []);
  assert.ok((off.prog.defs.get("main")?.length ?? 0) > 2);
});

test("preeval: boundary answers decline by name, never erased", () => {
  for (const [src, reason] of [
    ["main : say 42", "unknown name say"],
    ["main : 0x10", "address literal 0x10"],
    ["inc : x ? x + 1\nmain : (@$inc) 5", "@ mark"],
    ["main : [1 ~ 5]", "range answer is not baked"],
  ] as const) {
    const r = emitSnir(src);
    assert.deepEqual(r.preevaluated, [], src);
    assert.ok(r.preevalOpen.some((o) => o.includes(reason)),
      `${src}: ${r.preevalOpen.join("; ")}`);
  }
  // A work budget too small for the answer is not an answer:
  // the runtime stream stands.
  const starved = emitSnir(
    "fib : n ? (n < 2 & n) | (fib (n - 1)) + (fib (n - 2))\nmain : fib 20",
    new Set(), { preevaluate: { workLimit: 10 } });
  assert.deepEqual(starved.preevaluated, []);
  assert.ok(starved.preevalOpen.some((o) => o.includes("resource-work")),
    starved.preevalOpen.join("; "));
});

// List walk view (2026-12-25): [x ~xs] rest on the direct
// route is a view (base + offset + length), not a copy of
// the remainder. Before, each step copied the remaining
// cells into the bump arena (O(n^2) bytes, never freed):
// sum 1..12000 exited 99 against the 1GiB arena. The seat
// shape is unchanged; == sees the elements, = keeps
// pointer identity (two rests are not identical, a rest
// is itself), and a singleton rest stays a vessel.
test("direct list walk: rest is a view, sum 1..20000 stands", () => {
  const dir = mkdtempSync(join(tmpdir(), "snir-listview-"));
  const run = (src: string, tag: string): string => {
    const { prog, open } = emitSnir(src, new Set(),
      { preevaluate: false });
    assert.deepEqual(open, [], tag);
    const elfPath = join(dir, tag);
    writeFileSync(elfPath,
      assembleElfX64(emitX64(prog, new Map()).text));
    chmodSync(elfPath, 0o755);
    const r = spawnSync(elfPath, [], { encoding: "utf8" });
    assert.equal(r.status, 0, `${tag} exit ${r.status}`);
    return r.stdout;
  };
  const sum = "sum: [x ~xs]?\n\txs ' 0: x + (sum xs)\n\tx\n";
  assert.equal(run(sum + "main: sum [1 ~ 1500]~", "sum1500"),
    "1125750\n");
  assert.equal(run(sum + "main: sum [1 ~ 20000]~", "sum20000"),
    "200010000\n");
  assert.equal(run(
    "e: [x ~xs]? ((xs == [2 3]) & 1) | 0\nmain: e [1 2 3]",
    "view-eq"), "1\n");
  assert.equal(run(
    "t: [x ~xs]? xs\n" +
    "main: (((t [1 2]) = (t [1 2])) & 1) | 0",
    "two-rests"), "0\n");
  assert.equal(run(
    "g: [x ~xs]? xs ' 0\nmain: g [10 33]", "singleton-rest"),
    "33\n");
  assert.equal(run(
    "s: [x ~xs]? xs\nmain: s `abc`", "str-view"), "bc\n");
  assert.equal(run(
    "f: [x ~xs]? [+] xs~\nmain: f [0 1 2 3]", "fold-view"),
    "6\n");
});

// LLVM Cell-stack overflow (2026-12-25): the LLVM route's
// Cell stack was 4096 cells with no bounds check, so a
// recursion deeper than 4096/frame cells wrote past the
// global and silently answered a wrong value — sum
// 1..1500 answered 524800 (the sum to 1024) with exit 0,
// where the interpreter and the direct route answer
// 1125750. The stack held 65536 cells after that fix and
// a push or arena allocation past the end exits 99, the
// resource-exhaustion exit, never a wrong value. The
// LLVM rest copy was a separate named open then: sum
// 1..20000 exhausted the arena copying rests and exited
// 99 there, while the direct view answered. The view
// test below closes that open.
test("llvm sum 1..1500: interpreter, direct, LLVM agree", () => {
  const sum = "sum: [x ~xs]?\n\txs ' 0: x + (sum xs)\n\tx\n";
  const dir = mkdtempSync(join(tmpdir(), "snir-llvm-sum-"));
  const routes = (src: string, tag: string) => {
    const { prog, open } = emitSnir(src, new Set(),
      { preevaluate: false });
    assert.deepEqual(open, [], tag);
    const io = { log: [] as number[] };
    runForth(prog, io);
    const elfPath = join(dir, tag);
    writeFileSync(elfPath,
      assembleElfX64(emitX64(prog, new Map()).text));
    chmodSync(elfPath, 0o755);
    const direct = spawnSync(elfPath, [], { encoding: "utf8" });
    let llvm: { status: number | null; stdout: string } | undefined;
    if (spawnSync("clang", ["--version"],
      { encoding: "utf8" }).status === 0) {
      const llPath = join(dir, tag + ".ll");
      const lPath = join(dir, tag + "-llvm");
      writeFileSync(llPath, emitLlvm(prog, new Map()).text);
      const cc = spawnSync("clang", ["-O3", llPath, "-o", lPath],
        { encoding: "utf8" });
      assert.equal(cc.status, 0, `clang: ${cc.stderr}`);
      llvm = spawnSync(lPath, [], { encoding: "utf8" });
    }
    return { forth: io.log, direct, llvm };
  };
  for (const [n, want] of [[1025, 525825], [1500, 1125750]] as const) {
    const r = routes(sum + `main: sum [1 ~ ${n}]~`, "sum" + n);
    assert.deepEqual(r.forth, [want], `forth sum${n}`);
    assert.equal(r.direct.status, 0, `direct sum${n} exit`);
    assert.equal(r.direct.stdout, want + "\n", `direct sum${n}`);
    if (r.llvm) {
      assert.equal(r.llvm.status, 0, `llvm sum${n} exit`);
      assert.equal(r.llvm.stdout, want + "\n", `llvm sum${n}`);
    }
  }
  // Past the Cell stack the LLVM route exits 99 by name
  // of resource exhaustion; it must not answer a value.
  const deep = routes(
    "cd: n?\n\tn < 1: 0\n\t1 + (cd (n - 1))\nmain: cd 100000",
    "cd100000");
  if (deep.llvm) {
    assert.equal(deep.llvm.status, 99, "llvm deep exit");
    assert.equal(deep.llvm.stdout, "", "llvm deep stdout");
  }
});

// LLVM list walk view (2026-12-25): the LLVM route now
// carries the same tag-11 View lodging as the direct
// route — REST/TAIL and a forward slice/spread answer a
// view (base + offset + length) instead of copying the
// remainder, and HEAD/GET/==/Str identity and order,
// emit, fold, map, apply spread, and list_append read
// the window. The seat shape is unchanged. A walk also
// keeps about 4 Cell-stack cells a level on this route,
// so the Cell stack grew 65536 -> 196608 cells: sum
// 1..40000 stands, and a 100000-deep countdown (2 cells
// a level) still stops at the named exit 99 above.
test("llvm list walk: rest is a view, sum 1..40000 stands", () => {
  const dir = mkdtempSync(join(tmpdir(), "snir-llvm-view-"));
  const hasClang = spawnSync("clang", ["--version"],
    { encoding: "utf8" }).status === 0;
  const routes = (src: string, tag: string) => {
    const { prog, open } = emitSnir(src, new Set(),
      { preevaluate: false });
    assert.deepEqual(open, [], tag);
    const elfPath = join(dir, tag);
    writeFileSync(elfPath,
      assembleElfX64(emitX64(prog, new Map()).text));
    chmodSync(elfPath, 0o755);
    const direct = spawnSync(elfPath, [], { encoding: "utf8" });
    let llvm: { status: number | null; stdout: string } | undefined;
    if (hasClang) {
      const llPath = join(dir, tag + ".ll");
      const lPath = join(dir, tag + "-llvm");
      writeFileSync(llPath, emitLlvm(prog, new Map()).text);
      const cc = spawnSync("clang", ["-O3", llPath, "-o", lPath],
        { encoding: "utf8" });
      assert.equal(cc.status, 0, `clang: ${cc.stderr}`);
      llvm = spawnSync(lPath, [], { encoding: "utf8" });
    }
    return { direct, llvm };
  };
  const sum = "sum: [x ~xs]?\n\txs ' 0: x + (sum xs)\n\tx\n";
  const cells: [string, string, string][] = [
    ["sum1500", sum + "main: sum [1 ~ 1500]~", "1125750\n"],
    ["sum20000", sum + "main: sum [1 ~ 20000]~", "200010000\n"],
    ["sum40000", sum + "main: sum [1 ~ 40000]~", "800020000\n"],
    ["view-eq",
      "e: [x ~xs]? ((xs == [2 3]) & 1) | 0\nmain: e [1 2 3]",
      "1\n"],
    ["view-eq-self-seat",
      // eq-scalar-seat: a view beside itself is still
      // outside ='s scalar seat — !_ , the 0 arm.
      "e: [x ~xs]? ((xs = xs) & 1) | 0\nmain: e [1 2 3]", "0\n"],
    ["view-deq-self",
      "e: [x ~xs]? ((xs == xs) & 1) | 0\nmain: e [1 2 3]", "1\n"],
    ["two-rests",
      "t: [x ~xs]? xs\n" +
      "main: (((t [1 2]) = (t [1 2])) & 1) | 0", "0\n"],
    ["singleton-rest", "g: [x ~xs]? xs ' 0\nmain: g [10 33]",
      "33\n"],
    ["str-view", "s: [x ~xs]? xs\nmain: s `abc`", "bc\n"],
    ["str-view-eq-seat",
      // eq-scalar-seat: a string is outside ='s seat.
      "s: [x ~xs]? xs\nmain: (((s `abc`) = `bc`) & 1) | 0",
      "0\n"],
    ["str-view-deq",
      "s: [x ~xs]? xs\nmain: (((s `abc`) == `bc`) & 1) | 0",
      "1\n"],
    ["str-view-order",
      "s: [x ~xs]? xs\nmain: (((s `abc`) < `bd`) & 1) | 0",
      "1\n"],
    ["fold-view", "f: [x ~xs]? [+] xs~\nmain: f [0 1 2 3]",
      "6\n"],
    ["map-view", "f: [x ~xs]? [+] [* 2,] xs~\nmain: f [0 1 2 3]",
      "12\n"],
    ["apply-spread-view",
      "g: a b? (a * 10) + b\nf: [x ~xs]? g xs~\n" +
      "main: f [0 3 4]", "34\n"],
    ["slice-of-view",
      "t: [x ~xs]? xs ' [1 ~ 2]\nmain: (t [0 1 2 3 4]) ' 1",
      "3\n"],
    ["view-struct-field",
      "h: [x ~xs]? [ys: xs]\nmain: ((h [1 2 3]) ' ys) ' 0",
      "2\n"],
    ["view-in-vessel",
      "h: [x ~xs]? [xs]\nmain: ((h [1 2 3]) ' 0) ' 0", "2\n"],
  ];
  for (const [tag, src, want] of cells) {
    const r = routes(src, tag);
    assert.equal(r.direct.status, 0, `direct ${tag} exit`);
    assert.equal(r.direct.stdout, want, `direct ${tag}`);
    if (r.llvm) {
      assert.equal(r.llvm.status, 0, `llvm ${tag} exit`);
      assert.equal(r.llvm.stdout, want, `llvm ${tag}`);
    }
  }
});

// Range materialization bound (2026-12-25): a range asked
// for its terms whole stands up to 100000 terms inclusive
// in every route; past it -- or open -- the answer is !_
// (empty stdout, exit 0), never a truncated sequence read
// as the range. Before this, [+] [1 ~ 200000]~ answered
// 5000150001 (the first 100001 terms) on the compiled
// routes while the interpreter answered !_, and exactly
// 100001 stood compiled but not in the interpreter: the
// cap was a sentinel whose complete flag the slice path
// ignored. Whether the bound is a semantic limit or only
// a resource limit is a ruling still open (named); this
// aligns every route to the interpreter's existing
// reading and decides nothing about the value. A bounded
// slice pulls only its result and stands past the bound
// when the result fits, and a slice key of a 100001-term
// range whose result fits stands as it did.
test("range cap: 1..100000 stands, past it is !_ everywhere", () => {
  const dir = mkdtempSync(join(tmpdir(), "snir-range-cap-"));
  const hasClang = spawnSync("clang", ["--version"],
    { encoding: "utf8" }).status === 0;
  const cells: [string, string, string][] = [
    ["sum100000", "main: [+] [1 ~ 100000]~", "5000050000\n"],
    ["sum100001", "main: [+] [1 ~ 100001]~", ""],
    ["sum200000", "main: [+] [1 ~ 200000]~", ""],
    ["open-mat", "main: [+] [1 ~+ 1]~", ""],
    ["neg-get", "main: [1 ~ 100000] ' -1", "100000\n"],
    ["neg-get-past", "main: [1 ~ 200000] ' -1", ""],
    ["neg-slice", "main: ([1 ~ 100001] ' -10~) ' 0", "99992\n"],
    ["neg-slice-past", "main: ([1 ~ 200000] ' -10~) ' 0", ""],
    ["slice-1-of-100001",
      "main: ([1 ~ 100001] ' 1~) ' -1", "100001\n"],
    ["slice-bounded-past",
      "main: ([1 ~ 200000] ' [0 ~ 150000]) ' -1", ""],
    ["slice-bounded-far",
      "main: ([1 ~ 200000] ' [150000 ~ 150010]) ' 0",
      "150001\n"],
    ["slice-open-full", "main: ([1 ~+ 1] ' 5~) ' 0", ""],
  ];
  for (const [tag, src, want] of cells) {
    const { prog, open } = emitSnir(src, new Set(),
      { preevaluate: false });
    assert.deepEqual(open, [], tag);
    const io = { log: [] as (number | string)[] };
    runForth(prog, io);
    assert.equal(io.log.length === 0 ? "" : io.log[0] + "\n",
      want, `forth ${tag}`);
    const elfPath = join(dir, tag);
    writeFileSync(elfPath,
      assembleElfX64(emitX64(prog, new Map()).text));
    chmodSync(elfPath, 0o755);
    const direct = spawnSync(elfPath, [], { encoding: "utf8" });
    assert.equal(direct.status, 0, `direct ${tag} exit`);
    assert.equal(direct.stdout, want, `direct ${tag}`);
    if (hasClang) {
      const llPath = join(dir, tag + ".ll");
      const lPath = join(dir, tag + "-llvm");
      writeFileSync(llPath, emitLlvm(prog, new Map()).text);
      const cc = spawnSync("clang", ["-O2", llPath, "-o", lPath],
        { encoding: "utf8" });
      assert.equal(cc.status, 0, `clang ${tag}: ${cc.stderr}`);
      const llvm = spawnSync(lPath, [], { encoding: "utf8" });
      assert.equal(llvm.status, 0, `llvm ${tag} exit`);
      assert.equal(llvm.stdout, want, `llvm ${tag}`);
    }
  }
});

// Deep recursion exit (2026-12-25): a recursion deeper
// than the kernel's 8MiB native stack segfaulted with no
// named exit -- direct at depth ~32000 (go-shaped frame)
// to ~49000 (list walk), LLVM go at ~45000, before its
// Cell-stack exit could stand; the direct value stack was
// 1MiB with no check and underflowed silently into the
// arena. Now the direct route mmaps a 512MiB native stack
// at startup and carries a 32MiB value stack with a guard
// line checked at definition entry and backward jumps,
// the LLVM route raises RLIMIT_STACK toward 512MiB, and
// both count call depth at definition entry against
// 100000: within the bound the value is exact, past it
// exit 99 with empty stdout, never a segfault. Route
// resource bounds still differ where they did: the LLVM
// Cell stack (196608 cells, ~4 a walk level) stops a
// 50000-deep walk at exit 99 where the direct route
// answers.
test("deep recursion: exact within bound, exit 99 past it", () => {
  const dir = mkdtempSync(join(tmpdir(), "snir-deep-"));
  const hasClang = spawnSync("clang", ["--version"],
    { encoding: "utf8" }).status === 0;
  const routes = (src: string, tag: string) => {
    const { prog, open } = emitSnir(src, new Set(),
      { preevaluate: false });
    assert.deepEqual(open, [], tag);
    const elfPath = join(dir, tag);
    writeFileSync(elfPath,
      assembleElfX64(emitX64(prog, new Map()).text));
    chmodSync(elfPath, 0o755);
    const direct = spawnSync(elfPath, [], { encoding: "utf8" });
    let llvm: { status: number | null; stdout: string } | undefined;
    if (hasClang) {
      const llPath = join(dir, tag + ".ll");
      const lPath = join(dir, tag + "-llvm");
      writeFileSync(llPath, emitLlvm(prog, new Map()).text);
      const cc = spawnSync("clang", ["-O3", llPath, "-o", lPath],
        { encoding: "utf8" });
      assert.equal(cc.status, 0, `clang ${tag}: ${cc.stderr}`);
      llvm = spawnSync(lPath, [], { encoding: "utf8" });
    }
    return { direct, llvm };
  };
  const sum = "sum: [x ~xs]?\n\txs ' 0: x + (sum xs)\n\tx\n";
  const cells: [string, string, [number, string], [number, string]][] = [
    ["sum40000", sum + "main: sum [1 ~ 40000]~",
      [0, "800020000\n"], [0, "800020000\n"]],
    ["sum50000", sum + "main: sum [1 ~ 50000]~",
      [0, "1250025000\n"], [99, ""]],
    ["go100000",
      "go: n a b? (n < 1 & a) | go (n - 1) b (a + b)\n" +
      "main: go 100000 0 1",
      [99, ""], [99, ""]],
    ["cd100000",
      "cd: n?\n\tn < 1: 0\n\t1 + (cd (n - 1))\nmain: cd 100000",
      [99, ""], [99, ""]],
  ];
  for (const [tag, src, wantDirect, wantLlvm] of cells) {
    const r = routes(src, tag);
    assert.equal(r.direct.status, wantDirect[0],
      `direct ${tag} exit`);
    assert.equal(r.direct.stdout, wantDirect[1], `direct ${tag}`);
    if (r.llvm) {
      assert.equal(r.llvm.status, wantLlvm[0], `llvm ${tag} exit`);
      assert.equal(r.llvm.stdout, wantLlvm[1], `llvm ${tag}`);
    }
  }
});

// Recursive build consumed (2026-12-25): the 2026-12-24
// bench named a segfault on both compiled routes when a
// recursively built list was consumed (`head1 (build 3)`,
// `sum (build 3)`), so listsum was measured on a literal
// list. Re-measured after the list-view, LLVM view,
// Cell-stack, and deep-recursion bundles, no build form
// segfaults: block-branch build, accumulator build, cat
// build, and pattern-copy build all answer the same on
// runForth, direct ELF, and LLVM, at 3 and at 500, with
// and without .st pins on the consumer. This test locks
// that range; the bench's exact build text was not
// recorded, so the forms here are the measured set.
test("recursive build consumed: head and sum stand, no segfault", () => {
  const dir = mkdtempSync(join(tmpdir(), "snir-build-consume-"));
  const hasClang = spawnSync("clang", ["--version"],
    { encoding: "utf8" }).status === 0;
  const routes = (src: string, tag: string) => {
    const { prog, open } = emitSnir(src, new Set(),
      { preevaluate: false });
    assert.deepEqual(open, [], tag);
    const io = { log: [] as number[] };
    runForth(prog, io);
    const elfPath = join(dir, tag);
    writeFileSync(elfPath,
      assembleElfX64(emitX64(prog, new Map()).text));
    chmodSync(elfPath, 0o755);
    const direct = spawnSync(elfPath, [], { encoding: "utf8" });
    let llvm: { status: number | null; stdout: string } | undefined;
    if (hasClang) {
      const llPath = join(dir, tag + ".ll");
      const lPath = join(dir, tag + "-llvm");
      writeFileSync(llPath, emitLlvm(prog, new Map()).text);
      const cc = spawnSync("clang", ["-O3", llPath, "-o", lPath],
        { encoding: "utf8" });
      assert.equal(cc.status, 0, `clang ${tag}: ${cc.stderr}`);
      llvm = spawnSync(lPath, [], { encoding: "utf8" });
    }
    return { forth: io.log, direct, llvm };
  };
  const sum = "sum: [x ~xs]?\n\txs ' 0: x + (sum xs)\n\tx\n";
  const gsum = "sum: [x ~xs]? (x & (x + (sum xs))) | 0\n";
  const head1 = "head1: [x ~xs]? x\n";
  const builds: [string, string][] = [
    ["block",
      "build: n?\n\tn < 1: []\n\t[n ~(build (n - 1))]\n"],
    ["acc",
      "go: n acc?\n\tn < 1: acc\n\tgo (n - 1) [n ~acc]\n" +
      "build: n? go n []\n"],
    ["cat",
      "cat: [x ~xs] ys?\n\txs ' 0: [x ~(cat xs ys)]\n" +
      "\t[x ~ys]\nbuild: n?\n\tn < 1: []\n" +
      "\tcat [n] (build (n - 1))\n"],
  ];
  for (const [name, build] of builds) {
    const head = name === "acc" ? 1 : 3;
    const cells: [string, string, number][] = [
      ["head3", build + head1 + "main: head1 (build 3)", head],
      ["sum3", build + sum + "main: sum (build 3)", 6],
      ["gsum3", build + gsum + "main: sum (build 3)", 6],
      ["sum500", build + sum + "main: sum (build 500)", 125250],
    ];
    for (const [tag, src, want] of cells) {
      const r = routes(src, name + "-" + tag);
      assert.deepEqual(r.forth, [want], `forth ${name} ${tag}`);
      assert.equal(r.direct.status, 0, `direct ${name} ${tag} exit`);
      assert.equal(r.direct.stdout, want + "\n",
        `direct ${name} ${tag}`);
      if (r.llvm) {
        assert.equal(r.llvm.status, 0, `llvm ${name} ${tag} exit`);
        assert.equal(r.llvm.stdout, want + "\n",
          `llvm ${name} ${tag}`);
      }
    }
  }
  // The bench's own consumer shape: iter over the built
  // list, guard-form sum, pins on the consumer.
  const bench = (builds[0] as [string, string])[1] + gsum +
    "iter: k xs acc? (k < 1 & acc) | " +
    "(iter (k - 1) xs (acc + (sum xs)))\n" +
    "main: iter 200 (build 500) 0";
  const st = runStTest(bench,
    "sum [1 2 3] == 6\nsum [5] == 5\niter 2 [1 2] 0 == 6");
  const { pins } = snirPinsFromSt(st.pins);
  const { prog, open } = emitSnir(bench, new Set(pins.keys()),
    { preevaluate: false });
  assert.deepEqual(open, [], "bench open");
  const elfPath = join(dir, "bench-iter");
  writeFileSync(elfPath,
    assembleElfX64(emitX64(prog, pins).text));
  chmodSync(elfPath, 0o755);
  const direct = spawnSync(elfPath, [], { encoding: "utf8" });
  assert.equal(direct.status, 0, "direct bench exit");
  assert.equal(direct.stdout, "25050000\n", "direct bench");
  if (hasClang) {
    const llPath = join(dir, "bench-iter.ll");
    const lPath = join(dir, "bench-iter-llvm");
    writeFileSync(llPath, emitLlvm(prog, pins).text);
    const cc = spawnSync("clang", ["-O3", llPath, "-o", lPath],
      { encoding: "utf8" });
    assert.equal(cc.status, 0, `clang bench: ${cc.stderr}`);
    const llvm = spawnSync(lPath, [], { encoding: "utf8" });
    assert.equal(llvm.status, 0, "llvm bench exit");
    assert.equal(llvm.stdout, "25050000\n", "llvm bench");
  }
});

// Product + spread / vessel 段 (2026-12-25): [1, ~[2 3]]
// is a product of two factors, [2 3] kept whole as one
// element -- not the flat list [1 ~[2 3]] walks as. The
// interpreter melted it three ways (a ~ spread term
// nested in a vessel row, a singleton pattern rest
// collapsed to its element, arithmetic over a sequence
// refused by name where the word stream answers !_),
// A list of vessels recounted its last vessel. The
// remaining product/struct-literal melt is the named
// PF/OP singleton-collapse divergence, ruling waiting:
// fixing it in the interpreter alone breaks the
// selfhost propositions written against the collapse.
test("product spread keeps its factor; vessel levels agree", () => {
  const dir = mkdtempSync(join(tmpdir(), "snir-product-spread-"));
  const hasClang = spawnSync("clang", ["--version"],
    { encoding: "utf8" }).status === 0;
  const routes = (src: string, tag: string) => {
    const { prog, open } = emitSnir(src, new Set(),
      { preevaluate: false });
    assert.deepEqual(open, [], tag);
    const io = { log: [] as number[] };
    runForth(prog, io);
    const elfPath = join(dir, tag);
    writeFileSync(elfPath,
      assembleElfX64(emitX64(prog, new Map()).text));
    chmodSync(elfPath, 0o755);
    const direct = spawnSync(elfPath, [], { encoding: "utf8" });
    let llvm: { status: number | null; stdout: string } | undefined;
    if (hasClang) {
      const llPath = join(dir, tag + ".ll");
      const lPath = join(dir, tag + "-llvm");
      writeFileSync(llPath, emitLlvm(prog, new Map()).text);
      const cc = spawnSync("clang", ["-O3", llPath, "-o", lPath],
        { encoding: "utf8" });
      assert.equal(cc.status, 0, `clang ${tag}: ${cc.stderr}`);
      llvm = spawnSync(lPath, [], { encoding: "utf8" });
    }
    return { forth: io.log, direct, llvm };
  };
  const sum = "sum: [x ~xs]?\n\txs ' 0: x + (sum xs)\n\tx\n";
  const len = "len: [x ~xs]?\n\txs ' 0: 1 + (len xs)\n\t1\n";
  const buildP = "build: n?\n\tn < 1: []\n\t[n, ~(build (n - 1))]\n";
  const buildS = "build: n?\n\tn < 1: []\n" +
    "\t[[n n] ~(build (n - 1))]\n";
  const fS = "f: [x ~xs]?\n\txs ' 0: (x ' 0) + (f xs)\n\tx ' 0\n";
  const cells: [string, string, number | null][] = [
    ["len-prod", len + "main: len [1, ~[2 3]]", 2],
    // branch-void-no-fallthrough: the taken arm
    // x + (sum xs) is !_ (arithmetic over the kept
    // factor), so the answer is !_ on every route —
    // the old reading fell through to the default x.
    ["sum-prod", sum + "main: sum [1, ~[2 3]]", null],
    ["sum-coprod", sum + "main: sum [1 ~[2 3]]", 6],
    ["build-prod-sum", buildP + sum + "main: sum (build 3)", null],
    ["build-prod-len", buildP + len + "main: len (build 3)", 2],
    ["build-struct", buildS + fS + "main: f (build 3)", 6],
    ["struct-literal", fS + "main: f [[3 3] [2 2] [1 1]]", 6],
    // Struct element (2026-12-25, guard A vessel-present):
    // a vessel whose one element is itself a vessel keeps
    // both length seats -- [[5 6]] has length 1, [5 6]
    // length 2. Collapsing the single vessel element
    // melted the seats and recounted the last vessel.
    ["len-single-vessel", len + "main: len [[5 6]]", 1],
    ["f-single-vessel", fS + "main: f [[1 1]]", 1],
    ["head-double", "f: [x ~xs]? x ' 0\nmain: f [[2 3]]", 2],
    ["guard-empty", "main: (1 < 2 & []) | 7", 7],
    // Guard empty vessel (2026-12-25, ruling waiting):
    // current reading is vessel-present -- an empty rest
    // is present as a vessel, so the branch/& seat is
    // taken; element presence is asked with t ' 0.
    // All routes agree; whether the guard seat should
    // instead read element presence is the named ruling.
    ["guard-empty-rest-branch",
      "f: [a ~t]?\n\tt: 111\n\t222\nmain: f [1]", 111],
    ["guard-empty-rest-and",
      "f: [a ~t]? (t & 111) | 222\nmain: f [1]", 111],
    ["guard-empty-rest-elem",
      "f: [a ~t]?\n\tt ' 0: 111\n\t222\nmain: f [1]", 222],
    // Slice seat (2026-12-25): a length-1 slice whose
    // element is itself a vessel keeps its 段 --
    // [[0 8]] ' 0~ is the one-cell list (len 1), not
    // the cell [0 8] (len 2). A scalar element still
    // collapses ([5 6] ' 1~ is 6).
    ["slice-single-vessel", len + "main: len ([[0 8]] ' 0~)", 1],
    ["slice-tail-vessel",
      len + "main: len ([[0 8] [9 9]] ' 1~)", 1],
    ["slice-bounded-vessel",
      len + "main: len ([[0 8] [9]] ' [0 ~ 0])", 1],
    ["slice-single-scalar", "main: [5 6] ' 1~", 6],
    ["slice-vessel-head",
      "main: (([[0 8]] ' 0~) ' 0) ' 1", 8],
    // Coproduct concat (2026-12-25 ruling): adjacent
    // vessels in the same coproduct flow concatenate
    // flat -- [1 2] [3 4] is 1 2 3 4 (len 4, sum 10),
    // and strings are char vessels (`ab` `cd` len 4).
    // A vessel standing as a product factor or as a
    // vessel element keeps its seat: 1 2 , 3 4 and
    // [1 2], [3 4] are two factors, [[1 2] [3 4]] and
    // [`ab` `cd`] have two elements. The comma is what
    // separates factors; no brackets are needed.
    ["concat-len", len + "main: len [1 2] [3 4]", 4],
    ["concat-sum", sum + "main: sum [1 2] [3 4]", 10],
    ["concat-str-len", len + "main: len `ab` `cd`", 4],
    ["concat-vessel-elem", len + "main: len [[1 2] [3 4]]", 2],
    ["concat-str-elem", len + "main: len [`ab` `cd`]", 2],
    ["concat-product", len + "main: len ([1 2], [3 4])", 2],
    ["concat-product-bare", len + "main: len [1 2 , 3 4]", 2],
    ["concat-scalar", len + "main: len [1 2] 3", 3],
  ];
  for (const [tag, src, want] of cells) {
    const r = routes(src, tag);
    // A null want is a !_ answer: nothing is emitted.
    assert.deepEqual(r.forth, want === null ? [] : [want], `forth ${tag}`);
    assert.equal(r.direct.status, 0, `direct ${tag} exit`);
    assert.equal(r.direct.stdout, want === null ? "" : want + "\n", `direct ${tag}`);
    if (r.llvm) {
      assert.equal(r.llvm.status, 0, `llvm ${tag} exit`);
      assert.equal(r.llvm.stdout, want === null ? "" : want + "\n", `llvm ${tag}`);
    }
  }
  const interp = (src: string): string => {
    const v = evaluateProgram(src).values.at(-1);
    return v?.value ? printValue(v.value) : "!_";
  };
  // Interpreter agrees where the spread row and the
  // sequence-arithmetic !_ were the root.
  assert.equal(interp(sum + "main: sum [1 ~[2 3]]"), "6");
  // Struct-element build now agrees: the last vessel
  // is walked once (6, as the struct literal).
  assert.equal(interp(buildS + fS + "main: f (build 3)"), "6");
  assert.equal(interp("main: (1 < 2 & []) | 7"), "7");
  assert.equal(interp(
    "f: [a ~t]?\n\tt: 111\n\t222\nmain: f [1]"), "111");
  assert.equal(interp(
    "f: [a ~t]? (t & 111) | 222\nmain: f [1]"), "111");
  assert.equal(interp(
    "f: [a ~t]?\n\tt ' 0: 111\n\t222\nmain: f [1]"), "222");
  // Vessel keep (2026-12-25 ruling A): the interpreter's
  // pattern rest is a vessel at length 0/1 too, so the
  // product factor stands. The taken arm's arithmetic
  // over that factor is !_ and answers !_ with no
  // fall-through to the default (branch-void-no-
  // fallthrough), agreeing with the compiled routes
  // above. The length-1 vessel is written [[33]]; [33]
  // alone is grouping.
  assert.equal(interp(sum + "main: sum [1, ~[2 3]]"), "!_");
  assert.equal(interp(len + "main: len [1, ~[2 3]]"), "2");
  assert.equal(interp(fS + "main: f [[3 3] [2 2] [1 1]]"), "6");
  assert.equal(interp("main: ([[x ~xs] ? xs] [1 33]) == [[33]]"), "33");
});

// Label collision (2026-12-25, found by Shinichi): f's
// block 12 and f_12's entry were both def_f_12, so
// f 9 answered 1010 for 11. Labels now carry the name
// length (def_1_f_12 vs def_4_f_12), injective.
test("definition labels are injective: f and f_12", () => {
  const src = "f: x?\n\tx < 10: f (x + 1) + 1\n\tx\n" +
    "f_12: x? x + 1000\nmain: f 9";
  const { prog, open } = emitSnir(src, new Set(),
    { preevaluate: false });
  assert.deepEqual(open, []);
  const io = { log: [] as number[] };
  runForth(prog, io);
  assert.deepEqual(io.log, [11], "forth");
  const dir = mkdtempSync(join(tmpdir(), "snir-label-"));
  const elfPath = join(dir, "label");
  writeFileSync(elfPath,
    assembleElfX64(emitX64(prog, new Map()).text));
  chmodSync(elfPath, 0o755);
  const direct = spawnSync(elfPath, [], { encoding: "utf8" });
  assert.equal(direct.stdout, "11\n", "direct");
  if (spawnSync("clang", ["--version"],
    { encoding: "utf8" }).status === 0) {
    const llPath = join(dir, "label.ll");
    const lPath = join(dir, "label-llvm");
    writeFileSync(llPath, emitLlvm(prog, new Map()).text);
    const cc = spawnSync("clang", ["-O3", llPath, "-o", lPath],
      { encoding: "utf8" });
    assert.equal(cc.status, 0, `clang: ${cc.stderr}`);
    const llvm = spawnSync(lPath, [], { encoding: "utf8" });
    assert.equal(llvm.stdout, "11\n", "llvm");
  }
});

test("boundary norm ||x||: forth, direct, LLVM agree", () => {
  // BOUNDARY word: surface length Int alone (the internal
  // descriptor [length forward backward present] rides
  // the seat annotation, never the surface); ||!_||
  // absent (empty stdout), ||[]|| present length 0,
  // adjacency length adds with !_ contributing 0, and
  // the descriptor fields are not surface-readable
  // (' 3 is !_, [+] folds the length alone).
  const dir = mkdtempSync(join(tmpdir(), "snir-boundary-"));
  const cases: [string, string, string][] = [
    ["len-void", "main : ||!_||", ""],
    ["len-empty", "main : ||[]||", "0\n"],
    ["present-field", "main : ||[]|| ' 3", ""],
    ["len-zero", "main : ||0||", "1\n"],
    ["len-adj", "main : ||[1 2] [3 4]||", "4\n"],
    ["len-ident", "main : ||[1 2] !_||", "2\n"],
    ["sum-len", "main : [+] ||[1 2]||", "2\n"],
    ["len-str", "main : ||`ab` `cd`||", "4\n"],
    ["len-compare", "main : ||1 2 3|| = ||4 5 6||", "3\n"],
    ["get3", "main : ||[1 2]|| ' 3", ""],
  ];
  for (const [tag, src, want] of cases) {
    const { prog, open } = emitSnir(src, new Set(),
      { preevaluate: false });
    assert.deepEqual(open, [], tag);
    const io = { log: [] as number[] };
    runForth(prog, io);
    assert.equal(io.log.length === 0 ? "" : io.log[0] + "\n", want,
      `forth ${tag}`);
    const elfPath = join(dir, tag);
    writeFileSync(elfPath,
      assembleElfX64(emitX64(prog, new Map()).text));
    chmodSync(elfPath, 0o755);
    const direct = spawnSync(elfPath, [], { encoding: "utf8" });
    assert.equal(direct.status, 0, `direct ${tag} exit`);
    assert.equal(direct.stdout, want, `direct ${tag}`);
    if (spawnSync("clang", ["--version"],
      { encoding: "utf8" }).status === 0) {
      const llPath = join(dir, tag + ".ll");
      const lPath = join(dir, tag + "-llvm");
      writeFileSync(llPath, emitLlvm(prog, new Map()).text);
      const cc = spawnSync("clang", ["-O2", llPath, "-o", lPath],
        { encoding: "utf8" });
      assert.equal(cc.status, 0, `clang ${tag}: ${cc.stderr}`);
      const llvm = spawnSync(lPath, [], { encoding: "utf8" });
      assert.equal(llvm.status, 0, `llvm ${tag} exit`);
      assert.equal(llvm.stdout, want, `llvm ${tag}`);
    }
  }
});

test("boundary norm of a function: named refusal, never !_", () => {
  // boundary-fn-addr-path-divergence: the interpreter
  // refuses ||fn|| by name; compiled routes exit 99 and
  // the word stream throws by name. Answering !_ would
  // break result preservation; this form is outside the
  // proof and never Certified.
  const src = "main : ||[+ 1]|| ' 0";
  const { prog, open } = emitSnir(src, new Set(),
    { preevaluate: false });
  assert.deepEqual(open, []);
  assert.throws(() => runForth(prog, { log: [] }),
    /boundary-fn-addr-path-divergence/u);
  const dir = mkdtempSync(join(tmpdir(), "snir-boundary-fn-"));
  const elfPath = join(dir, "fn");
  writeFileSync(elfPath,
    assembleElfX64(emitX64(prog, new Map()).text));
  chmodSync(elfPath, 0o755);
  const direct = spawnSync(elfPath, [], { encoding: "utf8" });
  assert.equal(direct.status, 99, "direct exit");
  assert.equal(direct.stdout, "", "direct stdout");
  if (spawnSync("clang", ["--version"],
    { encoding: "utf8" }).status === 0) {
    const llPath = join(dir, "fn.ll");
    const lPath = join(dir, "fn-llvm");
    writeFileSync(llPath, emitLlvm(prog, new Map()).text);
    const cc = spawnSync("clang", ["-O2", llPath, "-o", lPath],
      { encoding: "utf8" });
    assert.equal(cc.status, 0, `clang: ${cc.stderr}`);
    const llvm = spawnSync(lPath, [], { encoding: "utf8" });
    assert.equal(llvm.status, 99, "llvm exit");
    assert.equal(llvm.stdout, "", "llvm stdout");
  }
});

// snir-dead-def-elim (2026-12-27): a definition unreachable
// from the entry stream plus options.roots, over the
// post-pre-evaluation word streams, is removed with its
// open entries; living streams are not rewritten (seat
// effect invariant). The removed names are the firing
// record, never a silent drop.
test("snir-dead-def-elim: dead definitions leave, living ones stand", () => {
  const run = (src: string, options?: Parameters<typeof emitSnir>[2]) => {
    const r = emitSnir(src, new Set(), options);
    const io = { log: [] as (number | string)[] };
    runForth(r.prog, io);
    return { ...r, log: io.log };
  };
  // Every name a living stream references stands in defs:
  // CALL, CLOSURE (the $ road), CHECKFN both sides.
  const refsStand = (r: ReturnType<typeof run>, tag: string) => {
    for (const words of [r.prog.words, ...r.prog.defs.values()]) {
      for (const [op, arg] of words) {
        if (typeof arg !== "string") continue;
        const names = op === "CALL" ? [arg]
          : op === "CLOSURE" ? [arg.slice(0, arg.lastIndexOf(":"))]
          : op === "CHECKFN" ? arg.split(":")
          : [];
        for (const name of names) {
          assert.ok(r.prog.defs.has(name),
            `${tag}: ${op} ${arg} names a removed definition`);
        }
      }
    }
  };

  // A dead function and a dead mutually-recursive pair
  // leave; main's answer and stream stand.
  const dead = run(
    "dead : x ? x + 1\na : x ? b x\nb : x ? a x\nmain : 3",
    { preevaluate: false });
  assert.deepEqual(dead.deadDefElim, ["dead", "a", "b"]);
  assert.deepEqual([...dead.prog.defs.keys()], ["main"]);
  assert.deepEqual(dead.log, [3]);
  refsStand(dead, "dead");

  // The ELF is byte-size identical to the same program
  // written without the dead definitions, both targets:
  // no body, no fn_table row, no helper demand stands.
  const base = run("main : 3", { preevaluate: false });
  assert.deepEqual(base.deadDefElim, []);
  assert.equal(
    assembleElfX64(emitX64(dead.prog, new Map()).text).length,
    assembleElfX64(emitX64(base.prog, new Map()).text).length);
  assert.equal(
    assembleElfAarch64(emitAarch64(dead.prog, new Map()).text).length,
    assembleElfAarch64(emitAarch64(base.prog, new Map()).text).length);
  // Annotate-level open follows the same reading: no
  // unpinned entry for a definition that no longer stands.
  assert.ok(!emitX64(dead.prog, new Map()).open
    .some((o) => o.includes("dead")), "dead unpinned open stands");

  // A dead definition's own open entry leaves with it
  // (dead-def-open-ledger); the same shape in main stands
  // (the unsupported-shapes test above).
  const deadOpen = run("dead : 0x10\nmain : 3");
  assert.deepEqual(deadOpen.deadDefElim, ["dead"]);
  assert.deepEqual(deadOpen.open, []);
  assert.deepEqual(deadOpen.log, [3]);

  // Living roads keep their definitions: a direct CALL,
  // a $-lifted function (CLOSURE + nameless ADDR/FORCE),
  // and a compose stage (CHECKFN's identity/void pair).
  const called = run("inc : x ? x + 1\nmain : inc 2",
    { preevaluate: false });
  assert.deepEqual(called.deadDefElim, []);
  assert.ok(called.prog.defs.has("inc"));
  assert.deepEqual(called.log, [3]);
  refsStand(called, "called");

  const lifted = run("inc : x ? x + 1\nmain : (@$inc) 5",
    { preevaluate: false });
  assert.deepEqual(lifted.deadDefElim, []);
  assert.ok(lifted.prog.defs.has("inc"));
  assert.deepEqual(lifted.log, [6]);
  refsStand(lifted, "lifted");

  const composed = run(
    "inc : x ? x + 1\ndbl : x ? x * 2\nmain : inc dbl 5",
    { preevaluate: false });
  assert.deepEqual(composed.log, [12]); // stages in written order
  refsStand(composed, "composed");

  // Roots keep what the entry stream cannot reach (the
  // stcompiled stCheck road); without the root the same
  // definition is dead. A root naming nothing is named
  // open, never a silent no-op.
  const rooted = run("helper : x ? x + 1\nmain : 3",
    { preevaluate: false, roots: ["helper"] });
  assert.deepEqual(rooted.deadDefElim, []);
  assert.ok(rooted.prog.defs.has("helper"));
  const unrooted = run("helper : x ? x + 1\nmain : 3",
    { preevaluate: false });
  assert.deepEqual(unrooted.deadDefElim, ["helper"]);
  const badRoot = run("main : 3", { roots: ["nope"] });
  assert.ok(badRoot.open.some(
    (o) => o.includes("dead-def-root-unknown")), badRoot.open.join("; "));
  assert.deepEqual(badRoot.log, [3]);

  // No main and no roots: nothing is removed
  // (dead-def-no-main stands as current behaviour).
  // Naming a root fires the pass without a main.
  const noMain = emitSnir("helper : x ? x + 1\ndead : x ? x + 2");
  assert.deepEqual(noMain.deadDefElim, []);
  assert.equal(noMain.prog.defs.size, 2);
  const noMainRooted = emitSnir(
    "helper : x ? x + 1\ndead : x ? x + 2",
    new Set(), { roots: ["helper"] });
  assert.deepEqual(noMainRooted.deadDefElim, ["dead"]);
  assert.deepEqual([...noMainRooted.prog.defs.keys()], ["helper"]);
});

test("snir-dead-def-elim: pre-evaluation orphan leaves with the cut", () => {
  // The beforehand answer folds main to a literal; the
  // fib body the fold orphaned is removed, and the ELF
  // shrinks against the same program with folding off
  // (where fib stands and answers at runtime).
  const src =
    "fib : n ? (n < 2 & n) | (fib (n - 1)) + (fib (n - 2))\n" +
    "main : fib 20";
  const folded = emitSnir(src);
  assert.deepEqual(folded.preevaluated, [{ name: "main", answer: "6765" }]);
  assert.deepEqual(folded.deadDefElim, ["fib"]);
  assert.deepEqual([...folded.prog.defs.keys()], ["main"]);
  assert.deepEqual(folded.prog.defs.get("main"), [["LIT", 6765], ["RET"]]);
  assert.ok(!folded.open.some((o) => o.startsWith("fib:")),
    folded.open.join("; "));
  const io = { log: [] as number[] };
  runForth(folded.prog, io);
  assert.deepEqual(io.log, [6765]);

  const standing = emitSnir(src, new Set(), { preevaluate: false });
  assert.deepEqual(standing.deadDefElim, []);
  assert.ok(standing.prog.defs.has("fib"));
  const io2 = { log: [] as number[] };
  runForth(standing.prog, io2);
  assert.deepEqual(io2.log, [6765]);
  assert.ok(
    assembleElfX64(emitX64(folded.prog, new Map()).text).length <
    assembleElfX64(emitX64(standing.prog, new Map()).text).length,
    "folded ELF does not shrink");
  assert.ok(
    assembleElfAarch64(emitAarch64(folded.prog, new Map()).text).length <
    assembleElfAarch64(emitAarch64(standing.prog, new Map()).text).length,
    "folded AArch64 ELF does not shrink");
});

// snir-self-tail-jmp (2026-12-27): a pinned definition
// whose stream ends CALL <self>, SLIDE arity, RET jumps
// back to its body head on the direct targets, so a
// self-tail recursion past the 100000 depth bound
// completes with the same answer instead of exit 99.
// Declined shapes keep CALL+RET and the bound: mutual
// tail (self-tail-mutual), the unpinned APPLY tail
// (self-tail-apply), a branch-row tail
// (self-tail-branch), and a non-tail self CALL.
test("snir-self-tail-jmp: deep self tail completes, declines keep exit 99", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "snir-self-tail-"));
  const qemu = ["qemu-aarch64", "qemu-aarch64-static"].find(
    (c) => spawnSync(c, ["--version"], { encoding: "utf8" }).status === 0);
  const pin = (...names: [string, number][]): Map<string, Pin> =>
    new Map(names.map(([name, arity]) => [name, {
      in: Array.from({ length: arity }, () => "Int" as const),
      out: ["Int" as const],
    }]));
  const run = (
    src: string, pins: Map<string, Pin>, tag: string,
  ) => {
    const { prog, open } = emitSnir(src, new Set(pins.keys()),
      { preevaluate: false });
    assert.deepEqual(open, [], tag);
    const x = emitX64(prog, pins);
    const a = emitAarch64(prog, pins);
    assert.deepEqual(a.selfTailJmp, x.selfTailJmp, tag);
    const xPath = join(dir, `${tag}.x64`);
    writeFileSync(xPath, assembleElfX64(x.text));
    chmodSync(xPath, 0o755);
    const xr = spawnSync(xPath, [], { encoding: "utf8" });
    let ar: { status: number | null; stdout: string } | undefined;
    if (qemu) {
      const aPath = join(dir, `${tag}.a64`);
      writeFileSync(aPath, assembleElfAarch64(a.text));
      chmodSync(aPath, 0o755);
      ar = spawnSync(qemu, [aPath], { encoding: "utf8" });
    }
    return { x, a, xr, ar };
  };
  const cd = (n: number) =>
    "cd : n a ?\n\tn = 0: a\n\tcd (n - 1) (a + 1)\n" +
    `main : cd ${n} 0`;
  // Fires: 200000 deep was exit 99 before this slice.
  const deep = run(cd(200000), pin(["cd", 2]), "cd-deep");
  assert.deepEqual(deep.x.selfTailJmp, ["cd"]);
  assert.ok(deep.x.text.includes("\tjmp def_2_cd_0\n"));
  assert.ok(deep.a.text.includes("\tb def_2_cd_0\n"));
  // The only machine call to cd left is main's entry call.
  assert.equal(deep.x.text.split("\tcall def_2_cd\n").length - 1, 1);
  assert.equal(deep.xr.status, 0);
  assert.equal(deep.xr.stdout, "200000\n");
  if (deep.ar) {
    assert.equal(deep.ar.status, 0);
    assert.equal(deep.ar.stdout, "200000\n");
  } else t.diagnostic("qemu-aarch64 not available; A64 assembled only");
  // Small answer unchanged, and the guard form at arity 1.
  const small = run(cd(5), pin(["cd", 2]), "cd-small");
  assert.equal(small.xr.stdout, "5\n");
  const guard1 = run(
    "cd : n ? (n = 0 & 7) | cd (n - 1)\nmain : cd 200000",
    pin(["cd", 1]), "cd-guard1");
  assert.deepEqual(guard1.x.selfTailJmp, ["cd"]);
  assert.equal(guard1.xr.stdout, "7\n");
  // Arity 3 with a mouth swap in the arg row.
  const go = run(
    "go : n a b ?\n\tn = 0: a\n\tgo (n - 1) b a\n" +
    "main : go 200001 0 1",
    pin(["go", 3]), "go-deep");
  assert.deepEqual(go.x.selfTailJmp, ["go"]);
  assert.equal(go.xr.stdout, "1\n");
  if (go.ar) assert.equal(go.ar.stdout, "1\n");
  // Argument overwrite: sw (b - 1) a reads the mouth it
  // overwrites; the arg row is evaluated before any
  // mouth moves, so the answer stands.
  const swap = run(
    "sw : a b ?\n\ta = 0: b\n\tsw (b - 1) a\nmain : sw 3 10",
    pin(["sw", 2]), "swap");
  assert.deepEqual(swap.x.selfTailJmp, ["sw"]);
  assert.equal(swap.xr.stdout, "7\n");
  if (swap.ar) assert.equal(swap.ar.stdout, "7\n");
  const gcd = run(
    "gcd : a b ?\n\tb = 0: a\n\tgcd b (a % b)\n" +
    "main : gcd 1071 462",
    pin(["gcd", 2]), "gcd");
  assert.deepEqual(gcd.x.selfTailJmp, ["gcd"]);
  assert.equal(gcd.xr.stdout, "21\n");
  // Declines: same answers small, exit 99 deep.
  const mutual = run(
    "ev : n ?\n\tn = 0: 1\n\tod (n - 1)\n" +
    "od : n ?\n\tn = 0: 0\n\tev (n - 1)\nmain : ev 200000",
    pin(["ev", 1], ["od", 1]), "mutual-deep");
  assert.deepEqual(mutual.x.selfTailJmp, []);
  assert.equal(mutual.xr.status, 99);
  if (mutual.ar) assert.equal(mutual.ar.status, 99);
  const unpinned = run(cd(200000), new Map(), "cd-unpinned");
  assert.deepEqual(unpinned.x.selfTailJmp, []);
  assert.equal(unpinned.xr.status, 99);
  const unpinnedSmall = run(cd(5), new Map(), "cd-unpinned-small");
  assert.equal(unpinnedSmall.xr.stdout, "5\n");
  const branch = run(
    "cd : n a ?\n\tn > 0: cd (n - 1) (a + 1)\n\ta\n" +
    "main : cd 200000 0",
    pin(["cd", 2]), "cd-branch-deep");
  assert.deepEqual(branch.x.selfTailJmp, []);
  assert.equal(branch.xr.status, 99);
  const nontail = run(
    "sum : n ?\n\tn = 0: 0\n\tn + (sum (n - 1))\n" +
    "main : sum 200000",
    pin(["sum", 1]), "sum-deep");
  assert.deepEqual(nontail.x.selfTailJmp, []);
  assert.equal(nontail.xr.status, 99);
  // LLVM comparison route keeps CALL+RET (self-tail-jmp-llvm).
  const { prog } = emitSnir(cd(5), new Set(["cd"]),
    { preevaluate: false });
  assert.deepEqual(emitLlvm(prog, pin(["cd", 2])).selfTailJmp, []);
});

test("snir-emit: struct join over known keys stands; unknown keys and rewriting refuse by name", () => {
  const base = "this:\n\tfoo:1\n\tbar:2\n";
  // Known base keys: written wins, filled key rides as a
  // GETFIELD pair; interp and the word stream agree.
  const keep = base + "main: ([foo:99 this~] ' foo) + ([foo:99 this~] ' bar)\n";
  const kept = emitSnir(keep, new Set(), { preevaluate: false });
  assert.ok(!kept.open.some((o) => o.includes("struct-join")), kept.open.join("; "));
  const io = { log: [] as number[] };
  runForth(kept.prog, io);
  assert.deepEqual(io.log, [101]);
  // Unknown keys (a parameter's structure): named open.
  const unknown = base + "regreet: [~this] ? ([foo:99 this~] ' bar)\nmain: regreet this\n";
  const unk = emitSnir(unknown, new Set(), { preevaluate: false });
  assert.ok(unk.open.some((o) => o.includes("struct-join-both-spread")), unk.open.join("; "));
  // The rewriting join: named open, and pre-evaluation
  // does not fold the write-back away.
  const mut = base + "main: (this~[foo:99]~ ' foo) + (this ' foo)\n";
  for (const preevaluate of [false, true]) {
    const m = emitSnir(mut, new Set(), { preevaluate });
    assert.ok(m.open.some((o) => o.includes("struct-join-both-spread")),
      `${preevaluate}: ${m.open.join("; ")}`);
  }
  // The spread-first overwrite seat ([this~ foo:99],
  // struct-join-order-seat): the same write-back open,
  // named for the order seat, pre-evaluation included.
  const over = base + "main: ([this~ foo:99] ' foo) + (this ' foo)\n";
  for (const preevaluate of [false, true]) {
    const m = emitSnir(over, new Set(), { preevaluate });
    assert.ok(m.open.some((o) => o.includes("struct-join-order-seat")),
      `${preevaluate}: ${m.open.join("; ")}`);
  }
});
