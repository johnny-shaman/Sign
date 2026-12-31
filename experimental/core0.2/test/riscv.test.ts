import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileProgramRiscv } from "../src/riscv.js";
import type { RiscvCompileResult } from "../src/riscv.js";
import { readProgram } from "../src/syntax.js";
import { evaluateProgram, printValue } from "../src/evaluate.js";
import { deriveHeader, headerFromTypeFile } from "../src/types.js";
import type { HeaderSig } from "../src/syntax.js";

const HAS_QEMU =
  spawnSync("qemu-system-riscv64", ["--version"], { encoding: "utf8" }).status === 0;
const qemuSkip = HAS_QEMU ? false : "qemu-system-riscv64 is not installed";

/** Compile, run under QEMU's virt machine, and
 *  return the lines printed on the UART. */
function runQemu(source: string): string[] {
  const { elf } = compileProgramRiscv(source);
  const dir = mkdtempSync(join(tmpdir(), "sign-riscv-"));
  const path = join(dir, "prog.elf");
  writeFileSync(path, elf);
  const out = execFileSync(
    "qemu-system-riscv64",
    ["-M", "virt", "-m", "4096", "-bios", "none", "-kernel", path, "-display", "none", "-monitor", "none", "-serial", "stdio"],
    { encoding: "utf8", timeout: 15000 },
  );
  return out.split("\n").filter((l) => l.length > 0);
}

/** The same run, with a package map handed to the
 *  reader: the host's name → source table that the
 *  `imports` option carries. */
function runQemuImports(source: string, imports: ReadonlyMap<string, string>): string[] {
  const { elf } = compileProgramRiscv(source, undefined, { imports });
  const dir = mkdtempSync(join(tmpdir(), "sign-riscv-"));
  const path = join(dir, "prog.elf");
  writeFileSync(path, elf);
  const out = execFileSync(
    "qemu-system-riscv64",
    ["-M", "virt", "-m", "4096", "-bios", "none", "-kernel", path, "-display", "none", "-monitor", "none", "-serial", "stdio"],
    { encoding: "utf8", timeout: 15000 },
  );
  return out.split("\n").filter((l) => l.length > 0);
}

/** Patch bytes into an ELF image at a guest address,
 *  through the loadable segment that holds it. */
function patchImage(elf: Uint8Array, vaddr: number, bytes: Uint8Array): void {
  const dv = new DataView(elf.buffer, elf.byteOffset, elf.byteLength);
  const phoff = Number(dv.getBigUint64(32, true));
  const phentsize = dv.getUint16(54, true);
  const phnum = dv.getUint16(56, true);
  for (let i = 0; i < phnum; i++) {
    const ph = phoff + i * phentsize;
    if (dv.getUint32(ph, true) !== 1) continue; // PT_LOAD
    const off = Number(dv.getBigUint64(ph + 8, true));
    const va = Number(dv.getBigUint64(ph + 16, true));
    const fsz = Number(dv.getBigUint64(ph + 32, true));
    if (vaddr >= va && vaddr + bytes.length <= va + fsz) {
      elf.set(bytes, off + (vaddr - va));
      return;
    }
  }
  throw new Error(`no loadable segment holds 0x${vaddr.toString(16)}`);
}

function putWord(elf: Uint8Array, vaddr: number, value: bigint): void {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigInt64(0, value, true);
  patchImage(elf, vaddr, bytes);
}

/** Lay a sequence record ([length, elements…], the
 *  heap's own layout) at a guest address in the
 *  image. */
function placeSeq(elf: Uint8Array, at: number, values: readonly bigint[]): void {
  putWord(elf, at, BigInt(values.length));
  values.forEach((v, i) => putWord(elf, at + 8 * (i + 1), v));
}

const cellOf = (result: RiscvCompileResult, name: string): number =>
  (result.inputs.find((i) => i.name === name) as { cell: number }).cell;

/** Compile with a header, let the caller patch the
 *  inputs into the image, then run under QEMU. */
function runQemuInputs(
  source: string,
  header: ReadonlyMap<string, HeaderSig>,
  place: (elf: Uint8Array, result: RiscvCompileResult) => void,
): string[] {
  const result = compileProgramRiscv(source, header);
  place(result.elf, result);
  const dir = mkdtempSync(join(tmpdir(), "sign-riscv-"));
  const path = join(dir, "prog.elf");
  writeFileSync(path, result.elf);
  const out = execFileSync(
    "qemu-system-riscv64",
    ["-M", "virt", "-m", "4096", "-bios", "none", "-kernel", path, "-display", "none", "-monitor", "none", "-serial", "stdio"],
    { encoding: "utf8", timeout: 15000 },
  );
  return out.split("\n").filter((l) => l.length > 0);
}

function interpreterInts(source: string): Map<string, bigint> {
  const { values } = evaluateProgram(source);
  const map = new Map<string, bigint>();
  for (const v of values) {
    if (v.value?.type === "int") map.set(v.text.split(" : ")[0] as string, v.value.value);
  }
  return map;
}

test("riscv: the ELF is a RISC-V executable loaded at the RAM base", () => {
  const { elf, compiled, skipped } = compileProgramRiscv(
    ["a : 6 * 7", "inc : x ? x + 1", "s : `text`"].join("\n"),
  );
  assert.deepEqual([...elf.slice(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(elf[4], 2); // ELF64
  const dv = new DataView(elf.buffer, elf.byteOffset, elf.byteLength);
  assert.equal(dv.getUint16(18, true), 243); // EM_RISCV
  assert.equal(dv.getBigUint64(24, true), 0x80000000n); // entry
  assert.deepEqual(compiled, ["a", "inc"]);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0]?.name, "s");
});

test("riscv: QEMU runs the seed slice and prints what the interpreter computes", { skip: qemuSkip }, () => {
  const src = [
    "a : 6 * 7",
    "b : a + 8",
    "c : 100 / 7",
    "d : 100 % 7",
    "e : 0 - 123456789",
    "f : 9223372036854775807",
    "g : f + 1", // wraps, by the compiled stage's ruling
    "h : (3 + 4) * (10 - 25)",
  ].join("\n");
  const lines = runQemu(src);
  const ints = interpreterInts(src);
  const names = ["a", "b", "c", "d", "e", "f", "g", "h"];
  // The interpreter reads g as !_ (its own overflow
  // notice); the machine wraps, so compare a-f and h
  // against it and g against the wrapped value.
  names.forEach((name, i) => {
    const expected = name === "g" ? (-(2n ** 63n)).toString() : (ints.get(name) as bigint).toString();
    assert.equal(lines[i], expected, `${name}: qemu printed ${lines[i]}, expected ${expected}`);
  });
});

test("riscv: a zero divisor answers !_ — the pair discipline places it", { skip: qemuSkip }, () => {
  const lines = runQemu(["h : 5 / 0", "i : 5 % 0", "j : 0 - 5 / 0"].join("\n"));
  // j: !_ is the unit, so 0 - !_ is 0.
  assert.deepEqual(lines, ["!_", "!_", "0"]);
});

test("riscv: definitions outside the slice are skipped with reasons", () => {
  const { compiled, skipped } = compileProgramRiscv(
    ["s : `text`", "f : x ? x", "ok : 3 + 4", "uses : ok * f"].join("\n"),
  );
  assert.deepEqual(compiled, ["f", "ok"]);
  assert.deepEqual(skipped.map((s) => s.name), ["s", "uses"]);
  assert.ok(skipped.every((s) => s.reason.length > 0));
});

test("riscv: functions take their mouths in a0-a7 and calls nest", { skip: qemuSkip }, () => {
  const src = [
    "inc : x ? x + 1",
    "add : x y ? x + y",
    "sq : x ? x * x",
    "b : inc 41",
    "c : add 20 22",
    "d : add (inc 5) (sq 3)",
    "e : add (add 1 2) (add 3 4)",
  ].join("\n");
  const { arities } = compileProgramRiscv(src);
  assert.equal(arities["inc"], 1);
  assert.equal(arities["add"], 2);
  assert.deepEqual(runQemu(src), ["42", "42", "15", "10"]);
});

test("riscv: a definition may call itself (it compiles; branches end it later)", () => {
  const { compiled } = compileProgramRiscv("sum : n ? sum (n - 1)");
  assert.deepEqual(compiled, ["sum"]);
});

test("riscv: partial applications are delays, and a delay forces", { skip: qemuSkip }, () => {
  const src = [
    "add : x y ? x + y",
    "p5 : $[add 5]",
    "w : @p5 37",
    "v : add",
    "use : v 1 2",
  ].join("\n");
  const { compiled, closures } = compileProgramRiscv(src);
  assert.deepEqual(compiled, ["add", "p5", "w", "v", "use"]);
  assert.deepEqual(closures, ["p5", "v"]);
  // p5 and v print as record addresses; the forces print values.
  const lines = runQemu(src);
  assert.match(lines[0] as string, /^[0-9]+$/);
  assert.equal(lines[1], "42");
  assert.match(lines[2] as string, /^[0-9]+$/);
  assert.equal(lines[3], "3");
});

test("riscv: forcing a bare function value answers !_ — a function is not a delay", { skip: qemuSkip }, () => {
  // The minimal reproducer, no packages: v holds
  // the bare function add; the program applies it
  // and also forces it. A bare function value is
  // its static object (addressed flag 0), so the
  // force reads the real flag word and answers !_ —
  // as the WASM stage does. This used to hang: the
  // name was emitted as a call, the function ran on
  // the boot registers, and its arithmetic answer
  // stood where a delay record belongs, so the
  // dynamic force read a record's fields out of
  // unrelated memory and never returned.
  const applied = [
    "add: x y? x + y",
    "v: add",
    "a: v 1 2",
    "b: @v 9",
  ].join("\n");
  const { compiled, closures } = compileProgramRiscv(applied);
  assert.deepEqual(compiled, ["add", "v", "a", "b"]);
  assert.deepEqual(closures, ["v"]);
  // v prints add's unaddressed static object: add is
  // the first function, so it sits at the static base.
  assert.deepEqual(runQemu(applied), [(0x84001000n).toString(), "3", "!_"]);
  // The force alone, and the force written before
  // the application, answer the same way.
  const forceOnly = ["add: x y? x + y", "v: add", "b: @v 9"].join("\n");
  assert.deepEqual(runQemu(forceOnly), [(0x84001000n).toString(), "!_"]);
  const forceFirst = ["add: x y? x + y", "v: add", "b: @v 9", "a: v 1 2"].join("\n");
  assert.deepEqual(runQemu(forceFirst), [(0x84001000n).toString(), "!_", "3"]);
  // Forcing the function name itself, with no
  // holding definition in between.
  const direct = ["inc: x? x + 1", "b: @inc 41"].join("\n");
  assert.deepEqual(runQemu(direct), ["!_"]);
});

test("riscv: forcing a struct-extracted function that is also applied answers !_", { skip: qemuSkip }, () => {
  // The function comes out of a structure's field;
  // the program both applies the extracted value
  // and forces it. The stored field is the
  // function's static object, so the force answers
  // !_ and the run completes. (The applied line is
  // a function value, as in the value stage, where
  // `g 1 2` also answers a function.)
  const src = [
    "add: x y? x + y",
    "box:",
    "\tf: add",
    "\tn: 40",
    "g: box ' f",
    "t: g 1 2",
    "u: @g 9",
  ].join("\n");
  const { compiled, closures } = compileProgramRiscv(src);
  assert.deepEqual(compiled, ["add", "box", "g", "t", "u"]);
  assert.deepEqual(closures, ["g"]);
  const lines = runQemu(src);
  assert.match(lines[0] as string, /^[0-9]+$/); // box, a record
  assert.equal(lines[1], (0x84001000n).toString()); // g: add's static object
  assert.match(lines[2] as string, /^[0-9]+$/); // t: a function value
  assert.equal(lines[3], "!_"); // u: the force answers !_
});

test("riscv: a repeated definition is inert — the first definition wins", { skip: qemuSkip }, () => {
  // The def collection keeps the first row of a name,
  // as on the WASM stage (its seen-name guard is the
  // same shape); the value stage resolves the same way.
  const src = [
    "a: 1",
    "a: 2",
    "f: x? x + 1",
    "f: x? x + 10",
    "b: f a",
  ].join("\n");
  const { compiled } = compileProgramRiscv(src);
  assert.deepEqual(compiled, ["a", "f", "b"]);
  assert.deepEqual(runQemu(src), ["1", "2"]); // a, then b = f a from both firsts
});

test("riscv: a true delay forces twice, with the added arguments counted each time", { skip: qemuSkip }, () => {
  // $[add 5] is an addressed delay: forcing it is
  // the ordinary path, and it stays forceable —
  // each force counts its own added arguments
  // behind the captured one.
  const src = [
    "add: x y? x + y",
    "d: $[add 5]",
    "b: @d 9",
    "c: @d 10",
  ].join("\n");
  const lines = runQemu(src);
  assert.match(lines[0] as string, /^[0-9]+$/); // d, a delay record
  assert.deepEqual(lines.slice(1), ["14", "15"]);
});

test("riscv: forcing a $ lift with too few arguments returns the captured function", { skip: qemuSkip }, () => {
  // $add is an addressed delay (unlike a bare function
  // value, whose force answers !_): @v 9 undershoots
  // the two mouths and hands back add with 9 captured,
  // as a record address. That answer is a plain
  // function value, not a delay, so @b 5 answers !_ —
  // the same reading as the WASM and value stages.
  const src = [
    "add: x y? x + y",
    "v: $add",
    "b: @v 9",
    "c: @b 5",
  ].join("\n");
  const { compiled, closures } = compileProgramRiscv(src);
  assert.deepEqual(compiled, ["add", "v", "b", "c"]);
  assert.deepEqual(closures, ["v", "b"]);
  const lines = runQemu(src);
  assert.match(lines[0] as string, /^[0-9]+$/); // v, the $ lift
  assert.match(lines[1] as string, /^[0-9]+$/); // b, the captured function
  assert.equal(lines[2], "!_"); // c
});

test("riscv: $[add 9] forces with no added arguments, $add 9 is a row", { skip: qemuSkip }, () => {
  // The capture is written $[add 9]: forcing it with
  // nothing added hands the captured function back
  // (a record address), and with the last argument
  // it computes.
  const src = [
    "add: x y? x + y",
    "v: $[add 9]",
    "b: @v",
    "d: @v 5",
  ].join("\n");
  const { compiled, closures } = compileProgramRiscv(src);
  assert.deepEqual(compiled, ["add", "v", "b", "d"]);
  assert.deepEqual(closures, ["v", "b"]);
  const lines = runQemu(src);
  assert.match(lines[0] as string, /^[0-9]+$/); // v, the delay record
  assert.match(lines[1] as string, /^[0-9]+$/); // b, the captured function
  assert.equal(lines[2], "14"); // d
  // Written without the brackets, $add 9 is a row of
  // the delay and 9 — not a delay — so @ of it skips,
  // with the WASM stage's reason.
  const row = compileProgramRiscv(["add: x y? x + y", "v: $add 9", "b: @v"].join("\n"));
  assert.deepEqual(row.compiled, ["add", "v"]);
  assert.deepEqual(row.skipped.map((s) => s.name), ["b"]);
  assert.match(row.skipped[0]?.reason ?? "", /not a delay/);
});

test("riscv: branches — comparisons, chains, logic, and recursion that stops", { skip: qemuSkip }, () => {
  const src = [
    "abs : x ? (x < 0 & (0 - x)) | x",
    "a1 : abs (0 - 7)",
    "a2 : abs 5",
    "sum : n ? (n < 1 & 0) | (n + (sum (n - 1)))",
    "s5 : sum 5",
    "fib : n ? (n < 2 & n) | ((fib (n - 1)) + (fib (n - 2)))",
    "f10 : fib 10",
    "w : 3 < 5",
    "ch : 1 < 2 < 3",
    "eq : 4 == 4",
    "ne : (4 = 5 & 9) | 4",
    "ne2 : (4 != 5 & 9) | 4", // the revived negation: 9
    "ne3 : (3 < 2) != 3", // the surviving-side law: 3
    "ne4 : 1 != 2 != 1", // the right fold: 1
    "x1 : (2 < 1 ; 7)",
    "x2 : (2 < 3 ; 7)",
    "u : (5 / 0) + 3",
  ].join("\n");
  assert.deepEqual(runQemu(src), [
    "7", "5", "15", "55", "3", "2", "4", "4", "9", "3", "1", "7", "!_", "3",
  ]);
});

test("riscv: closures — $ lifts with its arguments, @ forces, inputs dispatch", { skip: qemuSkip }, () => {
  const src = [
    "inc : x ? x + 1",
    "add : x y ? x + y",
    "via : @$inc",
    "q : via 41",
    "hold : $add",
    "r : @hold [20 22]",
    "dyn : f ? @f 10",
    "s : dyn $inc",
    "pf : f ? @f 5",
    "w : pf $add",
  ].join("\n");
  const { compiled } = compileProgramRiscv(src);
  assert.deepEqual(compiled, ["inc", "add", "via", "q", "hold", "r", "dyn", "s", "pf", "w"]);
  const lines = runQemu(src);
  // via and hold print as record addresses.
  assert.match(lines[0] as string, /^[0-9]+$/);
  assert.equal(lines[1], "42");
  assert.match(lines[2] as string, /^[0-9]+$/);
  assert.equal(lines[3], "42");
  assert.equal(lines[4], "11");
  // w is an undershot delay: a record address, in the heap.
  assert.match(lines[5] as string, /^[0-9]+$/);
  assert.ok(BigInt(lines[5] as string) >= 0x84001000n);
});

test("riscv: compositions run their stages in written order", { skip: qemuSkip }, () => {
  const src = [
    "inc : x ? x + 1",
    "dbl : x ? x * 2",
    "add : x y ? x + y",
    "c : inc dbl",
    "r : c 5",
    "comp : [add 10] dbl",
    "r2 : comp 5",
    "via : @$[inc dbl]",
    "r3 : via 5",
  ].join("\n");
  const lines = runQemu(src);
  assert.match(lines[0] as string, /^[0-9]+$/); // c, a delay
  assert.equal(lines[1], "12");
  assert.match(lines[2] as string, /^[0-9]+$/); // comp, a delay
  assert.equal(lines[3], "30");
  assert.match(lines[4] as string, /^[0-9]+$/); // via, a delay
  assert.equal(lines[5], "12");
});

test("riscv: block bodies — branches in order, a taken !_ answers as it stands, the bare row defaults (branch-void-no-fallthrough)", { skip: qemuSkip }, () => {
  const src = [
    "abs : x ?",
    "  x < 0 : -x",
    "  x",
    "sgn : x ?",
    "  x < 0 : -1",
    "  x = 0 : 0",
    "  1",
    "fall : x ?",
    "  x < 0 : 2 < 1",
    "  x * 3",
    "a5 : abs -5",
    "s0 : sgn 0",
    "s9 : sgn -9",
    "s7 : sgn 7",
    "f1 : fall -2",
  ].join("\n");
  assert.deepEqual(runQemu(src), ["5", "0", "-1", "1", "!_"]); // fall -2: never the default -6
});

test("riscv: sequences — builds, gets, slices, folds, spread, pattern seats", { skip: qemuSkip }, () => {
  const src = [
    "row : [10 20 30]",
    "s : [+] row",
    "g0 : row ' 0",
    "gl : row ' -1",
    "one : [+] (row ' [1])",
    "sl : [+] (row ' [0 ~ 1])",
    "ds : [+] (row ' [2 ~ 0])",
    "emp : [5 / 0]",
    "fe : [+] emp",
    "add3 : x y z ? x + y + z",
    "sp : add3 [1 2 3]",
    "fp : [a b c] ? a + b",
    "fr : fp [1 2 3]",
    "wr : [x ~xs] ? [+] xs",
    "wr2 : wr [1 2 3]",
    "np : [[a b] c] ? a + c",
    "nr : np [[1 2] 9]",
  ].join("\n");
  const lines = runQemu(src);
  // row prints as a record address; emp is empty, so !_.
  assert.match(lines[0] as string, /^[0-9]+$/);
  assert.deepEqual(lines.slice(1), [
    "60", "10", "30", "20", "30", "60", "!_", "!_", "6", "3", "5", "10",
  ]);
});

test("riscv: structures hold the fields that stand; defaults fill in order", { skip: qemuSkip }, () => {
  const src = [
    "pt :",
    "\tx : 3",
    "\ty : 4",
    "gx : pt ' x",
    "gp : pt ' 1",
    "bad :",
    "\ta : 5 / 0",
    "\tb : 7",
    "gb : bad ' b",
    "ga : bad ' a",
    "gq :",
    "\t\tx",
    "\t\ty : x + 1",
    "\t? x + y",
    "d1 : gq 5",
    "d2 : gq 5 10",
    "d3 : gq (5 / 0) 10",
  ].join("\n");
  const lines = runQemu(src);
  // pt and bad print as record addresses.
  assert.match(lines[0] as string, /^[0-9]+$/);
  assert.equal(lines[1], "3");
  assert.equal(lines[2], "4");
  assert.match(lines[3] as string, /^[0-9]+$/);
  // d3 (gq (5 / 0) 10) answers 21 since the binding
  // law (2026-12-06): the !_ argument binds nothing,
  // 10 binds x, and y's default x + 1 = 11 fills.
  // (The old force law answered !_ here.)
  assert.deepEqual(lines.slice(4), ["7", "!_", "11", "15", "21"]);
});

test("riscv: a !_ field is not in the structure — positions shift, an all-!_ structure is !_ (ruling, 2026-12-06)", { skip: qemuSkip }, () => {
  // The same alignment as the WASM stage's: a field
  // whose value is certainly !_ leaves the shape, a
  // field that may be !_ is skipped by name (a compiled
  // shape is static), and a structure whose fields all
  // drop answers !_ itself.
  const src = [
    "s :",
    "\ta : 1 / 0", // certainly !_ : not in the structure
    "\tb : 7",
    "p0 : s ' 0", // positions count the kept fields: b stands at 0
    "p1 : s ' 1", // past the kept fields: !_
    "na : s ' a", // the dropped field reads as a missing field
    "af :",
    "\ta : 1 / 0",
    "\tb : 1 / 0", // every field drops: the structure is !_
  ].join("\n");
  const lines = runQemu(src);
  assert.match(lines[0] as string, /^[0-9]+$/); // s, a record
  assert.deepEqual(lines.slice(1), ["7", "!_", "!_", "!_"]);
  const open = compileProgramRiscv("mf :\n\ta : 2 < 1\n\tb : 9\nmv : mf ' b");
  assert.deepEqual(open.skipped.map((s) => [s.name, s.reason]), [
    ["mf", "a structure field that may be !_ (a later piece)"],
    ["mv", "a name outside the compiled slice"],
  ]);
  // Range values are outside this slice as they stand;
  // the void-end forms skip with the family's reasons.
  const range = compileProgramRiscv("r : (1 ~+ 2 ~ (1 / 0))\nw : 3");
  assert.deepEqual(range.skipped.map((s) => [s.name, s.reason]), [
    ["r", "the operator ~+ is outside the slice"],
  ]);
  assert.deepEqual(range.compiled, ["w"]);
});

test("riscv: the binding law — a !_ argument binds nothing (2026-12-06)", { skip: qemuSkip }, () => {
  // The same differential corpus as the WASM stage's,
  // against the value stage. h's mouths both carry
  // defaults: a !_ argument binds nothing, the
  // present ones bind in order, and the defaults
  // fill what is left — the body runs.
  const h = [
    "h :",
    "\t\tx : 10",
    "\t\ty : 1",
    "\t? x + y",
    "a : h (1 / 0)",
    "b : h 5 (2 < 1)",
    "c : h (2 < 1) 5",
    "d : h (1 / 0) (1 / 0)",
  ].join("\n");
  // (The literal !_ spellings of the WASM corpus are
  // outside this stage's slice: it never ported the
  // literal !_ term, and skips those defs by name.)
  assert.deepEqual(runQemu(h), ["11", "6", "6", "11"]);
  // A mixed function (first mouth bare, second
  // defaulted): the !_ compresses out and the
  // present argument binds the FIRST mouth.
  const m = [
    "m :",
    "\t\tx",
    "\t\ty : 1",
    "\t? x + y",
    "a : m (1 / 0) 5",
    "b : m 5 (1 / 0)",
    "c : m (1 / 0)",
  ].join("\n");
  assert.deepEqual(runQemu(m), ["6", "6", "!_"]);
  // The mirror (first defaulted, second bare): one
  // present argument never completes it, so each
  // def holds the function itself — on this stage a
  // held function prints as its record's address
  // (the stage's standing spelling, as with pt and
  // bad above): a is m2's own static object, the
  // very address the bare alias prints; b and c are
  // records holding the one present argument.
  const m2 = [
    "m2 :",
    "\t\tx : 10",
    "\t\ty",
    "\t? x + y",
    "a : m2 (1 / 0)",
    "bare : m2",
    "b : m2 5 (1 / 0)",
    "c : m2 (1 / 0) 5",
  ].join("\n");
  const m2l = runQemu(m2);
  assert.equal(m2l[0], m2l[1]); // a is m2 itself
  // b and c are written-saturating defs: the partial
  // stands in the cell, and the def's own pair is
  // read at its root the way the boundary reads it.
  assert.equal(m2l[2], "!_");
  assert.equal(m2l[3], "!_");
  // A no-default function: the application answers
  // the function itself. A value def holding it
  // reports !_ at the boundary while its cell keeps
  // it (an operand reads it as absent); all-!_
  // against add answers add itself, the very object
  // the bare alias names; a lift of the vanished
  // call is the addressed static object, and forcing
  // it runs the body.
  const g = [
    "add : x y ? x + y",
    "g : x ? x + 1",
    "c : g (1 / 0)",
    "e : c + 1",
    "z : (g (1 / 0)) + 1",
    "bad : add (2 < 1)",
    "bare : add",
    "use : bad 5",
    "v : $[g (1 / 0)]",
    "v2 : $g",
    "w : @v 5",
  ].join("\n");
  const gl = runQemu(g);
  assert.equal(gl[0], "!_");
  assert.equal(gl[1], "1");
  assert.equal(gl[2], "1");
  assert.equal(gl[3], gl[4]); // bad is add itself
  assert.equal(gl[5], "!_"); // use, at the boundary
  assert.equal(gl[6], gl[7]); // the lift is $g itself
  assert.equal(gl[8], "6");
  // A dynamic force compresses its added arguments
  // the same way.
  const dyn = ["f : x ? x + 1", "p : $f", "a : @p (1 / 0)", "b : @p 2"].join("\n");
  const dynl = runQemu(dyn);
  assert.match(dynl[0] as string, /^[0-9]+$/); // p, the addressed object
  assert.deepEqual(dynl.slice(1), ["!_", "3"]);
  // A branch condition that answers a function is
  // not taken: the condition reads as absent there.
  const br = ["g : x ? x + 1", "f : n ?", "\tg (1 / 0) : 10", "\t20", "a : f 0"].join("\n");
  assert.deepEqual(runQemu(br), ["20"]);
});

test("riscv: a vessel after a !_ argument spreads over the mouths; only a possible shift across seat kinds is skipped by name", { skip: qemuSkip }, () => {
  // The binding law's spread (R35 in the value
  // stage), as on the WASM stage: a sequence
  // argument spreads over the name seats when it
  // becomes the first PRESENT argument with nothing
  // bound yet — and a `!_` argument before it binds
  // nothing, so a vessel written after
  // certainly-`!_` arguments is in that same place.
  // (An earlier reading of this shape as a "seat
  // shift" was wrong: the vessel never lands whole
  // on a seat at all.) The seat checks judge each
  // argument at the seat it lands on, and the wrap
  // at emission follows the same landing seat.
  {
    // The over-application shape: the `!_` compresses
    // out, [1 2] spreads (a = 1, b = 2, the body
    // answers 3), and the leftover written argument
    // 7 stacks behind the answer — the sequence
    // `3 7`, exactly the value stage's reading. A
    // sequence prints as its record address on this
    // stage, so the elements are read back with
    // gets.
    const src = ["h : a b ? a + (b ' 0)", "d : h (1 / 0) [1 2] 7", "e0 : d ' 0", "e1 : d ' 1"].join("\n");
    const { compiled, skipped } = compileProgramRiscv(src);
    assert.ok(compiled.includes("d"));
    assert.deepEqual(skipped, []);
    const lines = runQemu(src);
    assert.match(lines[0] as string, /^[0-9]+$/);
    assert.deepEqual(lines.slice(1), ["3", "7"]);
  }
  {
    // The smaller shape: the vessel spreads and the
    // body runs. (This block pinned `!_` under the
    // old divergence — the partial-application
    // reading of a vessel that never spread.)
    const src = ["f :", "\t\tx", "\t\ty", "\t? x + (y ' 0)", "d : f (1 / 0) [1 2]"].join("\n");
    assert.deepEqual(runQemu(src), ["3"]);
  }
  {
    // The shift refusal itself, on a case that
    // genuinely triggers it: v may be `!_` (the get
    // can miss), so the scalar 9 MAY land on a's
    // sequence seat — unwrapped, since its landing
    // seat when v is present is a number seat — and
    // the shifted call still stands (b's default
    // completes it), so the body would read 9 as a
    // record. Skipped by name. (The value stage
    // answers 14: v is `!_` on this run, 9 binds a,
    // b's default fills.)
    const F = ["f :", "\t\ta", "\t\tb : 5", "\t? (a ' 0) + b"].join("\n");
    const src = ["s : [7]", "v : s ' 5", F, "d : f v 9"].join("\n");
    const { compiled, skipped } = compileProgramRiscv(src);
    assert.ok(!compiled.includes("d"));
    assert.match(skipped.find((s) => s.name === "d")?.reason ?? "", /shift across seat kinds/);
    // The certainly-`!_` first argument is not a
    // possible shift: 9 lands on a's seat on every
    // run, the wrap follows it there, and the call
    // runs — 9 as a one-element sequence, b filled
    // by its default.
    assert.deepEqual(runQemu(F + "\nd : f (1 / 0) 9"), ["14"]);
    // And where the shifted call cannot stand (b
    // has no default), no refusal: the answer is
    // the partial application, read as !_ at the
    // boundary.
    const G = ["g :", "\t\ta", "\t\tb", "\t? (a ' 0) + b"].join("\n");
    assert.deepEqual(runQemu(["s : [7]", "v : s ' 5", G, "d : g v 9"].join("\n")), ["7", "!_", "!_"]);
  }
});

test("riscv: addresses and # — the single write stores, gets read, the UART is a place", { skip: qemuSkip }, () => {
  const src = [
    "cell : 0x80010000",
    "w : cell # 77",
    "r : cell ' 0",
    // `#` is a single write and does not loop over a
    // row: "Hi\n" reaches the UART as three single
    // writes (a program loops by recursion or map).
    "hi1 : 0x10000000 # 72",
    "hi2 : 0x10000000 # 105",
    "hi : 0x10000000 # 10",
    "off : cell + 0x10",
    "w2 : cell ' 16~ # 66", // a shifted get on a named base is a place (G21); a named sum is not
    "r2 : cell ' 16",
    "df : (cell + 0x10) - cell",
  ].join("\n");
  const { compiled } = compileProgramRiscv(src);
  assert.deepEqual(compiled, ["cell", "w", "r", "hi1", "hi2", "hi", "off", "w2", "r2", "df"]);
  // Each hi definition writes its byte to the UART
  // as it is evaluated, before its own answer (the
  // destination) is printed on the same line.
  assert.deepEqual(runQemu(src), [
    "2147549184", "2147549184", "77",
    "H268435456", "i268435456", "268435456",
    "2147549200", "2147549200", "66", "16",
  ]);
});

test("riscv: a bare function value is one static object, shared by every lift", { skip: qemuSkip }, () => {
  const src = [
    "inc : x ? x + 1",
    "dbl : x ? x * 2",
    "a : $inc",
    "b : $inc",
    "c : $[inc dbl]",
    "d : $[inc dbl]",
  ].join("\n");
  const lines = runQemu(src);
  // a and b are the same static object (inc is the
  // first function: its addressed variant sits at
  // the static base + 32); c and d are the interned
  // composition's object — the same chain, written
  // twice, is one function at one address.
  assert.equal(lines[0], (0x84001000n + 32n).toString());
  assert.equal(lines[1], lines[0]);
  assert.equal(lines[3], lines[2]);
  assert.notEqual(lines[2], lines[0]);
});

test("riscv: the boundary snapshot is a deep copy — a returned delay survives later records", { skip: qemuSkip }, () => {
  const src = [
    "add : x y ? x + y",
    "mk : x ? $[add x]",
    "p5 : mk 5",
    "use : h ? @h 1",
    "churn : x ? use $[add x]",
    "k1 : churn 100",
    "k2 : churn 200",
    "k3 : churn 300",
    "force : h ? @h 37",
    "r : force p5",
  ].join("\n");
  const lines = runQemu(src);
  // p5 prints its snapshot's address; the churn
  // evaluations build their delays where p5's was
  // built, so only the snapshot keeps p5 at 42.
  assert.match(lines[0] as string, /^[0-9]+$/);
  assert.deepEqual(lines.slice(1), ["101", "201", "301", "42"]);
});

test("riscv: snapshots traverse sequences — a held row survives later evaluations", { skip: qemuSkip }, () => {
  const src = [
    "add : x y ? x + y",
    "row : [$[add 5] $[add 5]]",
    "use : h ? @h 1",
    "churn : x ? use $[add x]",
    "k1 : churn 100",
    "k2 : churn 200",
    "go : h ? @h 37",
    "e0 : go (row ' 0)",
    "e1 : go (row ' 1)",
  ].join("\n");
  const lines = runQemu(src);
  assert.match(lines[0] as string, /^[0-9]+$/);
  assert.deepEqual(lines.slice(1), ["101", "201", "42", "42"]);
});

test("riscv: delay-stack bookkeeping holds across many evaluations", { skip: qemuSkip }, () => {
  // Each definition is its own evaluation: its delay
  // segment is reclaimed at the boundary, so two
  // thousand of them run in the same region, each
  // still forcing its own delay correctly.
  const defs = ["add : x y ? x + y", "use : h ? @h 1", "churn : x ? use $[add x]"];
  for (let i = 0; i < 2000; i++) defs.push(`u${i} : churn ${i}`);
  const lines = runQemu(defs.join("\n"));
  assert.equal(lines.length, 2000);
  assert.equal(lines[0], "1");
  assert.equal(lines[999], "1000");
  assert.equal(lines[1999], "2000");
});

test("riscv shared values: a definition is computed once, however many references stand on it", { skip: qemuSkip }, () => {
  // Each definition doubles the one before: read
  // naively, a30's value costs 2^30 evaluations.
  // Shared, it costs thirty-one — the value stage's
  // reading, where a definition is evaluated where
  // it stands and the object is then simply there.
  // (Unshared, this run would not finish inside
  // the harness's timeout at all.)
  const lines = ["a0 : 1"];
  for (let i = 1; i <= 30; i++) lines.push(`a${i} : a${i - 1} + a${i - 1}`);
  const src = lines.join("\n");
  const { compiled, skipped } = compileProgramRiscv(src);
  assert.deepEqual(skipped, []);
  assert.equal(compiled.length, 31);
  const out = runQemu(src);
  assert.equal(out.length, 31);
  assert.equal(out[0], "1");
  assert.equal(out[17], "131072");
  assert.equal(out[30], "1073741824");
});

test("riscv shared values: a value first computed inside a call stands for later references", { skip: qemuSkip }, () => {
  // r is written before v, so the entry meets r
  // first: r's evaluation computes v from inside
  // use's body — nested, not at a boundary — and
  // the stored record must still read back whole
  // afterwards, for every definition standing on
  // it.
  const src = [
    "use : x ? (v ' 0) + x",
    "r : use 5",
    "v : [10 20 30]",
    "pick : v ' 1",
    "sum : (v ' 0) + (v ' 2)",
  ].join("\n");
  const lines = runQemu(src);
  assert.equal(lines[0], "15"); // r
  assert.match(lines[1] as string, /^[0-9]+$/); // v: its record's address
  assert.equal(lines[2], "20"); // pick
  assert.equal(lines[3], "40"); // sum
});

test("riscv shared values: a row of delays first computed inside a call stands — later evaluations do not overwrite it", { skip: qemuSkip }, () => {
  // row's elements are delay records, built on the
  // delay stack of whichever evaluation computes
  // row first — here, first's. row's store is made
  // at depth, so it marks first's segment dirty
  // and the segment stands; the churn evaluations
  // then build their own records elsewhere, and
  // row reads back whole. (Measured against a
  // build with the dirty word disabled: there the
  // segment is reclaimed, churn 200's record lands
  // where row's first record stood, and `again`
  // answers 237 instead of 42.)
  const src = [
    "add : x y ? x + y",
    "use : h ? @h 1",
    "churn : x ? use $[add x]",
    "go : h ? @h 37",
    "first : go (row ' 0)",
    "row : [$[add 5] $[add 5]]",
    "k1 : churn 100",
    "k2 : churn 200",
    "again : go (row ' 0)",
    "last : go (row ' 1)",
  ].join("\n");
  const lines = runQemu(src);
  assert.equal(lines[0], "42"); // first
  assert.match(lines[1] as string, /^[0-9]+$/); // row: its record's address
  assert.deepEqual(lines.slice(2), ["101", "201", "42", "42"]);
});

test("riscv shared values: a definition that writes is recomputed at each reference — its writes all happen", { skip: qemuSkip }, () => {
  // w bumps the word at cell on every evaluation.
  // Were w shared, the bump would happen once (at
  // its own line) and r would read 1; recomputed
  // at each reference — its own line, then a's and
  // b's evaluations — it happens three times. a
  // and b are tainted through w, so they are
  // recomputed too, exactly as on the WASM stage.
  const src = [
    "cell : 0x80010000",
    "w : cell # ((cell ' 0) + 1)",
    "a : w",
    "b : w",
    "r : cell ' 0",
  ].join("\n");
  const { compiled, skipped } = compileProgramRiscv(src);
  assert.deepEqual(skipped, []);
  assert.deepEqual(compiled, ["cell", "w", "a", "b", "r"]);
  assert.deepEqual(runQemu(src), [
    "2147549184", "2147549184", "2147549184", "2147549184", "3",
  ]);
});

test("riscv shared values: a definition standing on an input is shared; the input itself is not a definition", { skip: qemuSkip }, () => {
  // n stands on the input k and is shared — m,
  // standing on n twice over, reads the one
  // computed value. k itself is no definition: it
  // has a cell, not a shared-value slot, it is not
  // among the compiled definitions, and another
  // boot with another k placed answers afresh.
  const src = ["n : k + 1", "m : n + n", "f : x ? k + x"].join("\n");
  const header = headerFromTypeFile(
    ["f : A -> A", "m : A", "n : A", "inputs", "k : Int"].join("\n"),
  );
  const { compiled, inputs, skipped } = compileProgramRiscv(src, header);
  assert.deepEqual(skipped, []);
  assert.deepEqual(compiled, ["n", "m", "f"]);
  assert.deepEqual(
    inputs.map((i) => [i.name, i.kind]),
    [["k", "int"]],
  );
  const placed = runQemuInputs(src, header, (elf, r) => putWord(elf, cellOf(r, "k"), 21n));
  assert.deepEqual(placed, ["22", "44"]);
  const replaced = runQemuInputs(src, header, (elf, r) => putWord(elf, cellOf(r, "k"), 1n));
  assert.deepEqual(replaced, ["2", "4"]);
});

test("riscv: a mixed header's bracket seats wait; the rest of the file runs", { skip: qemuSkip }, () => {
  const src = ["a : 40", "tw : d [~s] ? d + (s ' 0)", "b : a + 2"].join("\n");
  const { skipped } = compileProgramRiscv(src);
  assert.ok(skipped.some((s) => s.name === "tw"));
  assert.deepEqual(runQemu(src), ["40", "42"]);
});

test("riscv inputs: an Int input is handed in through its cell", { skip: qemuSkip }, () => {
  const src = ["n : k + 1", "m : k * 2"].join("\n");
  const header = headerFromTypeFile(["m : A", "n : A", "inputs", "k : Int"].join("\n"));
  const { inputs, skipped } = compileProgramRiscv(src, header);
  assert.deepEqual(skipped, []);
  assert.deepEqual(
    inputs.map((i) => [i.name, i.kind]),
    [["k", "int"]],
  );
  // The first input's cell sits right after the
  // depth cell, in the cells area.
  assert.equal(inputs[0]?.cell, 0x84000018);
  const placed = runQemuInputs(src, header, (elf, r) => putWord(elf, cellOf(r, "k"), 21n));
  assert.deepEqual(placed, ["22", "42"]);
  // Unplaced, the cell is zero and a number reads 0 —
  // the WASM side's unplaced reading.
  assert.deepEqual(runQemuInputs(src, header, () => {}), ["1", "0"]);
});

test("riscv inputs: a Char input and a sequence of chars, read as a compiler reads its source", { skip: qemuSkip }, () => {
  const src = [
    "up : ch + 1", // a char handed in, shifted by one (a code point here)
    "c0 : src ' 0",
    "last : src ' -1",
    "past : src ' 3", // outside the handed-in text: !_
    "sum : [+] src", // a fold over the handed-in codes
    "whole : src", // the input itself, as a definition
    "w1 : whole ' 1", // ... and read back through it
    // The length and the count, by probing the
    // positions: demo50's recursive walk over an
    // open slice waits for a later piece in this
    // slice (a recursive plain lambda's sequence
    // parameter is seeded as a number — measured at
    // HEAD, with or without inputs).
    "n : ((src ' 2) & 3) | ((src ' 1) & 2) | ((src ' 0) & 1) | 0",
    "c : (((src ' 0) = ch & 1) | 0) + (((src ' 1) = ch & 1) | 0) + (((src ' 2) = ch & 1) | 0)",
    "pick : (n > 2 & 100) | 200", // a branch standing on the input's length
    "pick2 : (n > 5 & 100) | 200",
  ].join("\n");
  const header = headerFromTypeFile(
    [
      "c : A", "c0 : A", "last : A",
      "n : A", "past : A", "pick : A", "pick2 : A", "sum : A", "up : A", "w1 : A", "whole : A",
      "inputs", "ch : Char", "src : [Char ~Char]",
    ].join("\n"),
  );
  const { inputs, skipped, inputDataBase } = compileProgramRiscv(src, header);
  assert.deepEqual(skipped, []);
  assert.deepEqual(
    inputs.map((i) => [i.name, i.kind]),
    [
      ["ch", "char"],
      ["src", "seq-char"],
    ],
  );
  const lines = runQemuInputs(src, header, (elf, r) => {
    putWord(elf, cellOf(r, "ch"), 105n); // 'i'
    placeSeq(elf, r.inputDataBase + 8, [..."Hi!"].map((c) => BigInt(c.codePointAt(0) as number)));
    putWord(elf, cellOf(r, "src"), BigInt(r.inputDataBase + 8));
  });
  assert.deepEqual(lines, [
    "106", // up: 'i' + 1
    "72", // c0: 'H'
    "33", // last: '!'
    "!_", // past
    "210", // sum of the codes
    (inputDataBase + 8).toString(), // whole: the record's address
    "105", // w1: 'i', read back through the definition
    "3", // n: the length
    "1", // c: one 'i' in "Hi!"
    "100", // pick: n > 2
    "200", // pick2: n is not > 5
  ]);
  // Unplaced, the sequence reads as the empty
  // record: a get answers !_, the fold over zero
  // elements answers 0 (the WASM side's reading of
  // an empty record, measured — it is the all-void
  // construct, not the empty record, that answers
  // !_), the length is 0, and `whole` stands on the
  // empty record at the data area's base.
  const bare = runQemuInputs(
    ["c0 : src ' 0", "sum : [+] src", "whole : src", "n : ((src ' 2) & 3) | ((src ' 1) & 2) | ((src ' 0) & 1) | 0"].join("\n"),
    headerFromTypeFile(["c0 : A", "n : A", "sum : A", "whole : A", "inputs", "src : [Char ~Char]"].join("\n")),
    () => {},
  );
  assert.deepEqual(bare, ["!_", "0", inputDataBase.toString(), "0"]);
});

test("riscv inputs: a sequence of Ints, forwarded through a function", { skip: qemuSkip }, () => {
  // (The WASM test forwards through a parameter
  // block; a parameter block with no defaults
  // crashed this emitter at H1 — measured, with or
  // without inputs. That crash is fixed now, with
  // its own test below; the forwarding here stays
  // through a pattern seat, as written.)
  const src = [
    "first : [t ~rest] ? t",
    "f : first nums",
    "t : [+] nums",
  ].join("\n");
  const header = headerFromTypeFile(
    ["f : A", "first : A -> A", "t : A", "inputs", "nums : [Int ~Int]"].join("\n"),
  );
  const { inputs, skipped } = compileProgramRiscv(src, header);
  assert.deepEqual(skipped, []);
  assert.deepEqual(
    inputs.map((i) => [i.name, i.kind]),
    [["nums", "seq-int"]],
  );
  const lines = runQemuInputs(src, header, (elf, r) => {
    placeSeq(elf, r.inputDataBase + 8, [10n, 20n, 30n]);
    putWord(elf, cellOf(r, "nums"), BigInt(r.inputDataBase + 8));
  });
  assert.deepEqual(lines, ["10", "60"]);
});

test("riscv inputs: what the header leaves open is not handed in, and a definition wins over an input", { skip: qemuSkip }, () => {
  // An input whose stated type is A states no shape a
  // host can hand in: the definition standing on it
  // is skipped, as on the WASM side.
  const open = compileProgramRiscv("n : k + 1", headerFromTypeFile("inputs\nk : A"));
  assert.deepEqual(open.inputs, []);
  assert.deepEqual(
    open.skipped.map((s) => s.name),
    ["n"],
  );
  // A name the file defines is a definition even when
  // the header also lists it as an input.
  const definedSrc = ["k : 5", "n : k + 1"].join("\n");
  const definedHeader = headerFromTypeFile(["k : Int", "n : A", "inputs", "k : Int"].join("\n"));
  const defined = compileProgramRiscv(definedSrc, definedHeader);
  assert.deepEqual(defined.inputs, []);
  assert.deepEqual(defined.skipped, []);
  assert.deepEqual(runQemuInputs(definedSrc, definedHeader, () => {}), ["5", "6"]);
  // An input the program never stands on is not
  // reported (and gets no cell).
  const unused = compileProgramRiscv("n : 1", headerFromTypeFile(["n : A", "inputs", "k : Int"].join("\n")));
  assert.deepEqual(unused.inputs, []);
});

test("riscv header: a recursive walk over an open slice — len and cnt, with the derived header and without one", { skip: qemuSkip }, () => {
  // demo50's walk, self-contained: the recursive
  // call hands the open slice `s ' 1~` back to the
  // function's own sequence seat. At H1 this
  // emitter seeded every seat as a number, so the
  // walk met its own seed at the recursive call
  // and was pruned ("a sequence where a number
  // goes") — with or without a header. The seeds
  // are now the body's own readings of its seats,
  // as on the WASM side (whose suite compiles this
  // shape with no header at all), so both walks
  // compile and answer either way; the header's
  // own part in this piece is the reader's
  // registration, exercised by the next test.
  const src = [
    "len : s ? ((s ' 0) & 1 + (len (s ' 1~))) | 0",
    "cnt : s ? ((s ' 0) & (((s ' 0) = 97 & 1) | 0) + (cnt (s ' 1~))) | 0",
    "n1 : len [1 2 3]",
    "n2 : cnt [97 98 97]",
    "n3 : len [5]",
  ].join("\n");
  const { header } = deriveHeader(src);
  assert.deepEqual(compileProgramRiscv(src, header).skipped, []);
  assert.deepEqual(compileProgramRiscv(src).skipped, []);
  assert.deepEqual(runQemuInputs(src, header, () => {}), ["3", "2", "1"]);
  assert.deepEqual(runQemu(src), ["3", "2", "1"]);
});

test("riscv header: the header speaks at read time — a multi-mouth self-call, and a contradicting arity", { skip: qemuSkip }, () => {
  // gcd's self-call folds as a call only when the
  // header has registered gcd's two mouths before
  // the body is read. The reader is shared with
  // the WASM stage and the behavior matches it
  // exactly: without the header the call stays a
  // row, and the definition is outside the slice.
  const gcd = ["gcd: a b ? (b = 0) & a | gcd b (a % b)", "r: gcd 12 18"].join("\n");
  assert.deepEqual(
    compileProgramRiscv(gcd).skipped.map((s) => s.name),
    ["gcd", "r"],
  );
  const { header } = deriveHeader(gcd);
  assert.deepEqual(compileProgramRiscv(gcd, header).skipped, []);
  assert.deepEqual(runQemuInputs(gcd, header, () => {}), ["6"]);
  // A header arity that contradicts the shape
  // resolves as on the WASM side: the checker
  // takes no signature from the header, so a
  // too-wide arity still compiles — the shape
  // speaks — and the walk answers by the shape.
  const walk = [
    "len : s ? ((s ' 0) & 1 + (len (s ' 1~))) | 0",
    "n1 : len [1 2 3]",
  ].join("\n");
  const wide = headerFromTypeFile(["len : A -> A -> A", "n1 : A"].join("\n"));
  assert.deepEqual(compileProgramRiscv(walk, wide).skipped, []);
  assert.deepEqual(runQemuInputs(walk, wide, () => {}), ["3"]);
});

test("riscv header: demo50's walk over a handed-in source — the recursive len and cnt, as written", { skip: qemuSkip }, () => {
  // The program demo63 had to unroll by hand over
  // four probed positions, because the recursive
  // walk was outside the slice. With the seeds
  // fixed, len and cnt compile as written, over
  // the input's open slice.
  const src = [
    "len : s ? ((s ' 0) & 1 + (len (s ' 1~))) | 0",
    "cnt : s ? ((s ' 0) & (((s ' 0) = ch & 1) | 0) + (cnt (s ' 1~))) | 0",
    "n : len src",
    "c : cnt src",
    "top : src ' 0",
  ].join("\n");
  const header = headerFromTypeFile(
    [
      "c : A",
      "cnt : [Char ~Char] -> A",
      "len : [Char ~Char] -> A",
      "n : A",
      "top : A",
      "inputs",
      "ch : Char",
      "src : [Char ~Char]",
    ].join("\n"),
  );
  const { inputs, skipped } = compileProgramRiscv(src, header);
  assert.deepEqual(skipped, []);
  assert.deepEqual(
    inputs.map((i) => [i.name, i.kind]),
    [
      ["ch", "char"],
      ["src", "seq-char"],
    ],
  );
  const lines = runQemuInputs(src, header, (elf, r) => {
    placeSeq(
      elf,
      r.inputDataBase + 8,
      [..."banana"].map((c) => BigInt(c.codePointAt(0) as number)),
    );
    putWord(elf, cellOf(r, "src"), BigInt(r.inputDataBase + 8));
    putWord(elf, cellOf(r, "ch"), BigInt("a".codePointAt(0) as number));
  });
  assert.deepEqual(lines, ["6", "3", "98"]);
});

test("riscv: a parameter block with no defaults compiles and runs — it crashed the emitter", { skip: qemuSkip }, () => {
  // defInfo derives a no-default block as a plain
  // function, but the emitter's plain branch read
  // the mouths from shape.params, which a block
  // does not carry: compileProgramRiscv threw a
  // TypeError on this shape, with or without a
  // header (measured at H1, and noted in the
  // sequence-of-Ints input test above). The names
  // now come from the seat rows, as the WASM
  // emitter takes them from the seat list.
  const src = [
    "add2 :",
    "\t\tx",
    "\t\ty",
    "\t? x + y",
    "r : add2 3 4",
    "sp : add2 [10 3]", // a written vessel spreads over the block's mouths (R35)
  ].join("\n");
  assert.deepEqual(compileProgramRiscv(src).skipped, []);
  const { header } = deriveHeader(src);
  assert.deepEqual(compileProgramRiscv(src, header).skipped, []);
  assert.deepEqual(runQemu(src), ["7", "13"]);
});

test("riscv: packages — an import spreads the package's marked definitions in, as on the WASM stage", { skip: qemuSkip }, () => {
  const lib = "#inc: x? x + 1\nbase: 40\n#answer: base + 2\nsecret: 99\n";
  const main = "`lib.sn`@~\ndoubled: inc 41\nr: inc 5\n";
  const imports = new Map([["lib.sn", lib]]);
  const result = compileProgramRiscv(main, undefined, { imports });
  assert.deepEqual(result.skipped, []);
  // The face crossed over and the private `base` rode
  // along (answer stands on it); `secret` — neither
  // marked nor needed — stayed home.
  assert.deepEqual(result.compiled, ["inc", "base", "answer", "doubled", "r"]);
  // The value definitions print in order (inc is a
  // function and does not print): base, answer, then
  // the local definitions standing on the spread one.
  assert.deepEqual(runQemuImports(main, imports), ["40", "42", "42", "6"]);
});

test("riscv: packages — a local definition wins over a spread name", { skip: qemuSkip }, () => {
  const lib = "#inc: x? x + 1\nbase: 40\n#answer: base + 2\nsecret: 99\n";
  const main = "`lib.sn`@~\ninc: x? x * 10\nr: inc 5\n";
  const imports = new Map([["lib.sn", lib]]);
  const result = compileProgramRiscv(main, undefined, { imports });
  assert.deepEqual(result.skipped, []);
  // The file's own inc is the one compiled — the
  // spread one was skipped, not merged — while the
  // rest of the face still crossed over.
  assert.deepEqual(result.compiled, ["base", "answer", "inc", "r"]);
  // r answers through the local inc: 5 * 10.
  assert.deepEqual(runQemuImports(main, imports), ["40", "42", "50"]);
});

test("riscv: packages — a package reference is stopped at the reader (the pull)", { skip: qemuSkip }, () => {
  // For now a package is used by the @~ spread only:
  // `foo @ Foo@` brings nothing in, the definition
  // stays a marked form outside the slice, and the
  // call standing on it skips with it — the WASM
  // stage's reading, exactly.
  const lib = "#foo: x? x + 1\nbase: 40\n#answer: base + 2\nsecret: 99\n";
  const imports = new Map([["Foo", lib]]);
  const main = "foo: foo @ Foo@\nr: foo 41\n";
  const result = compileProgramRiscv(main, undefined, { imports });
  assert.deepEqual(result.compiled, []);
  assert.deepEqual(result.skipped.map((s) => s.name), ["foo", "r"]);
  assert.deepEqual(readProgram(main, undefined, { imports }).imports, [
    { name: "Foo", resolved: false, note: "not permitted: a package is used by the @~ spread only, for now" },
  ]);
});

test("riscv: packages — a package reference is stopped at the reader (the hold)", { skip: qemuSkip }, () => {
  // `lib: Foo@` builds no structure: the hold and
  // every read standing on it skip, and the rest of
  // the file still compiles and runs.
  const lib = "#foo: x? x + 1\nbase: 40\n#answer: base + 2\nsecret: 99\n";
  const imports = new Map([["Foo", lib]]);
  const gets = "lib: Foo@\nr: lib ' answer\ns: lib ' 1\nok: 7\n";
  const held = compileProgramRiscv(gets, undefined, { imports });
  assert.deepEqual(held.compiled, ["ok"]);
  assert.deepEqual(held.skipped.map((s) => s.name), ["lib", "r", "s"]);
  assert.deepEqual(held.structures, []);
  assert.deepEqual(runQemuImports(gets, imports), ["7"]);
  // A function field pulled out by position is
  // stopped the same way, and forcing it is moot.
  const applied = "lib: Foo@\nf: lib ' 0\nt: f 41\n";
  const pulled = compileProgramRiscv(applied, undefined, { imports });
  assert.deepEqual(pulled.compiled, []);
  assert.deepEqual(pulled.skipped.map((s) => s.name), ["lib", "f", "t"]);
});

test("riscv: packages — an unresolved import is recorded, not fatal", { skip: qemuSkip }, () => {
  const main = "`nowhere.sn`@~\nx: 1\nr: x + 1\n";
  // The reader records the miss in its imports, the
  // same record the reader's own tests read.
  assert.deepEqual(readProgram(main).imports, [{ name: "nowhere.sn", resolved: false }]);
  // The compile carries on with what the file itself
  // defines, and the run answers.
  const result = compileProgramRiscv(main, undefined, { imports: new Map() });
  assert.deepEqual(result.compiled, ["x", "r"]);
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(runQemuImports(main, new Map()), ["1", "2"]);
  // An unresolved hold is recorded the same way; the
  // name that stood on it is skipped as the marked
  // form it stayed, and the rest still runs.
  const held = "x: Nope@\nr: 7\n";
  assert.deepEqual(readProgram(held).imports, [
    { name: "Nope", resolved: false, note: "not permitted: a package is used by the @~ spread only, for now" },
  ]);
  const heldResult = compileProgramRiscv(held, undefined, { imports: new Map() });
  assert.deepEqual(heldResult.compiled, ["r"]);
  assert.deepEqual(heldResult.skipped.map((s) => s.name), ["x"]);
  assert.deepEqual(runQemuImports(held, new Map()), ["7"]);
});

test("riscv: 0r / 0b literals are UInt words — wrap, unsigned division, unsigned comparison", { skip: qemuSkip }, () => {
  const src = [
    "a : 0r10",
    "b : 0b101",
    "c : 0rFFFFFFFFFFFFFFFF + 0r1", // wraps to 0
    "d : 0rFFFFFFFFFFFFFFFF / 0r2", // divu: 2^63 - 1
    "e : 0rFFFFFFFFFFFFFFFF > 0r1", // unsigned holds; the witness word prints signed
    "f : 0r10 = 16", // = reads a UInt and an Int numerically; witness 16
    "g : -0r1", // the ring negation: the all-ones word
  ].join("\n");
  const { compiled, skipped } = compileProgramRiscv(src);
  assert.deepEqual(compiled, ["a", "b", "c", "d", "e", "f", "g"]);
  assert.deepEqual(skipped, []);
  assert.deepEqual(runQemu(src), ["16", "5", "0", "9223372036854775807", "-1", "16", "-1"]);
});

/** The same QEMU run as runQemu, with a longer
 *  leash: a deep tail-recursive boot does its work
 *  in a single run and should not be timed by the
 *  ordinary harness's 15-second timeout. */
function runQemuLong(source: string): string[] {
  const { elf } = compileProgramRiscv(source);
  const dir = mkdtempSync(join(tmpdir(), "sign-riscv-"));
  const path = join(dir, "prog.elf");
  writeFileSync(path, elf);
  const out = execFileSync(
    "qemu-system-riscv64",
    ["-M", "virt", "-m", "4096", "-bios", "none", "-kernel", path, "-display", "none", "-monitor", "none", "-serial", "stdio"],
    { encoding: "utf8", timeout: 120000 },
  );
  return out.split("\n").filter((l) => l.length > 0);
}

test("riscv tail calls: a 300,000-turn tail-recursive loop completes in one boot", { skip: qemuSkip }, () => {
  // Before this piece the loop was ordinary
  // recursion: each turn's frame (~72 bytes) nested
  // on the stack growing down from 0x80200000 into
  // the ~1 MiB arena it then shared with the heap
  // (the map as it stood before the GiB layout),
  // and the
  // run died between 14,500 and 15,000 turns (the
  // RISC-V bench works around exactly this with
  // 30 definitions x 10,000 turns). As a tail call
  // the default row's call tears the raw frame down
  // and jumps, so all 300,000 turns run in one boot
  // at constant stack, under the one wrapper that
  // entered the chain.
  const src = [
    "loop : n acc ?",
    "  n < 1 : acc",
    "  loop (n - 1) (acc + 1)",
    "r : loop 300000 0",
  ].join("\n");
  assert.deepEqual(compileProgramRiscv(src).skipped, []);
  assert.deepEqual(runQemuLong(src), ["300000"]);
  // A tail chain across two functions likewise:
  // even and odd hand the turn to each other, and
  // neither frame outlives the hand-off.
  const mutual = [
    "even : n ?",
    "  n < 1 : 1",
    "  odd (n - 1)",
    "odd : n ?",
    "  n < 1 : 0",
    "  even (n - 1)",
    "r : even 300000",
  ].join("\n");
  assert.deepEqual(compileProgramRiscv(mutual).skipped, []);
  assert.deepEqual(runQemuLong(mutual), ["1"]);
});

test("riscv tail calls: branch arms answer as the value stage answers", { skip: qemuSkip }, () => {
  // Each program's value definitions are compared
  // against the interpreter's own answers. The
  // corpus walks the eligibility rule's edges: a
  // branch arm's pair is verbatim as it stands, !_
  // included (branch-void-no-fallthrough), so its
  // call may tail-jump without a never-void proof;
  // a default row flows verbatim (including to a
  // function the defaults complete, and to a
  // shared value definition entered through its
  // wrapper).
  const corpus: readonly { src: string; names: readonly string[] }[] = [
    {
      src: [
        "count : n acc ?",
        "  n < 1 : acc",
        "  count (n - 1) (acc + n)",
        "s : count 100 0",
        "t : count 0 7",
      ].join("\n"),
      names: ["s", "t"],
    },
    {
      src: [
        "pick : n ?",
        "  n < 0 : 5 / 0",
        "  n * 10",
        "a : pick (0 - 3)",
        "b : pick 4",
      ].join("\n"),
      names: ["a", "b"],
    },
    {
      src: [
        "dbl : x ? x * 2",
        "go : n ?",
        "  n < 0 : 1 / 0",
        "  n = 0 : dbl 21",
        "  99",
        "x : go 0",
        "y : go (0 - 1)",
        "z : go 3",
      ].join("\n"),
      names: ["x", "y", "z"],
    },
    {
      src: ["base : 41", "get : x ? base", "r : get 0"].join("\n"),
      names: ["base", "r"],
    },
  ];
  for (const { src, names } of corpus) {
    assert.deepEqual(compileProgramRiscv(src).skipped, [], src);
    const ints = interpreterInts(src);
    const lines = runQemu(src);
    assert.deepEqual(
      lines,
      names.map((n) => (ints.get(n) as bigint).toString()),
      src,
    );
  }
  // A default row's tail call to a function the
  // defaults complete: the padded call happens at
  // the callee's raw twin and its prologue fills
  // the open mouth. (Asserted directly, not
  // through the interpreter: the value stage holds
  // `gq 4` as a partial application — the compiled
  // stages fill defaults eagerly at the call, the
  // value stage at the nearest evaluation site, as
  // compile.ts's header records.)
  const defaulted = [
    "gq :",
    "\t\tx",
    "\t\ty : x + 1",
    "\t? x + y",
    "wrap : n ?",
    "  n < 1 : 0",
    "  gq (n - 1)",
    "w : wrap 5",
  ].join("\n");
  assert.deepEqual(compileProgramRiscv(defaulted).skipped, []);
  assert.deepEqual(runQemu(defaulted), ["9"]);
});

test("riscv tail calls: non-tail recursion still nests and answers as before", { skip: qemuSkip }, () => {
  // sum's recursive call stands inside an addition
  // and fib's inside two: neither is in tail
  // position, both still arrive through the
  // wrapper as ordinary calls, and the answers are
  // the value stage's.
  const src = [
    "sum : n ? (n < 1 & 0) | (n + (sum (n - 1)))",
    "fib : n ? (n < 2 & n) | ((fib (n - 1)) + (fib (n - 2)))",
    "s : sum 100",
    "f : fib 15",
  ].join("\n");
  assert.deepEqual(compileProgramRiscv(src).skipped, []);
  const ints = interpreterInts(src);
  assert.deepEqual(runQemu(src), [
    (ints.get("s") as bigint).toString(),
    (ints.get("f") as bigint).toString(),
  ]);
});

test("riscv pins: a 0u char literal is outside the slice, like \\a; bit ops over plain numbers stay outside", () => {
  // The RISC-V slice has never carried char/string
  // literals (\a is refused with this same reason), so
  // 0u… is refused with it rather than miscompiled.
  // Bit operations over plain numbers (Int or UInt) are
  // likewise outside this stage — only the address
  // domain has them.
  const chr = compileProgramRiscv("x : 0u3042");
  assert.deepEqual(chr.compiled, []);
  assert.equal(chr.skipped[0]?.reason, "a char literal is outside the slice");
  const bits = compileProgramRiscv("x : 0r5 && 0r3");
  assert.deepEqual(bits.compiled, []);
  assert.match(bits.skipped[0]?.reason ?? "", /outside the slice/u);
  const pow = compileProgramRiscv("x : 0r2 ^ 0r10");
  assert.deepEqual(pow.compiled, []);
  assert.match(pow.skipped[0]?.reason ?? "", /outside the slice/u);
});

test("riscv pins: the question = over composites and the char mix are outside the slice, by name (2026-12-06)", () => {
  // The value stage answers `=` over composites with
  // `!_` (the scalar seat, eq-scalar-seat); this
  // stage's slice
  // has never carried a composite as a comparison
  // operand (nor char literals at all), so the
  // definitions are skipped with their standing
  // reasons rather than miscompiled.
  const seq = compileProgramRiscv("a : [1 2]\nsame : a = a");
  assert.deepEqual(seq.compiled, ["a"]);
  assert.deepEqual(seq.skipped.map((s) => [s.name, s.reason]), [["same", "a sequence as an operand (a later piece)"]]);
  const chr = compileProgramRiscv("ci : \\a = 97");
  assert.deepEqual(chr.compiled, []);
  assert.equal(chr.skipped[0]?.reason, "not an Int literal");
});

test("riscv pins: != over composites and the char mix are outside the slice, by name (2026-12-06)", () => {
  // The value stage answers `!=` over composites
  // with `!_` (the scalar seat); this stage's
  // slice has never carried a composite as a
  // comparison operand (nor char literals at all),
  // so the definitions are skipped with their
  // standing reasons — the same posture as for `=`.
  const seq = compileProgramRiscv("a : [1 2]\nb : [1 2]\nw : a != b");
  assert.deepEqual(seq.compiled, ["a", "b"]);
  assert.deepEqual(seq.skipped.map((s) => [s.name, s.reason]), [["w", "a sequence as an operand (a later piece)"]]);
  const chr = compileProgramRiscv("ci : \\a != 97");
  assert.deepEqual(chr.compiled, []);
  assert.equal(chr.skipped[0]?.reason, "not an Int literal");
});

test("riscv: the unit form answers the subject, as the value stage does (2026-12-06)", { skip: qemuSkip }, () => {
  // The six unit forms carry the subject on this
  // stage too; `1 < x` is not one of them and keeps
  // the left witness. A UInt subject answers its
  // word; a word spelling is not the unit.
  const src = [
    "x : 5",
    "a : 0 < x",
    "b : 1 <= x",
    "v : (0 < x) + 1",
    "y : 0 - 3",
    "c : 0 > y",
    "z : 7",
    "d : 5 < z", // a non-unit bound keeps the left witness
    "e : 0 < 5", // a unit beside a bare literal keeps the left
    "n : 1 < x", // not a unit form: the unit 1 pairs only with <= / >=
    "u : 0r10",
    "g : 0 < u",
    "h : 0r0 < x", // a word spelling is not the unit: the left stands
    "m : 2",
    "k : 0 < m < 3", // a chain still answers the middle
  ].join("\n");
  assert.deepEqual(runQemu(src), ["5", "5", "5", "6", "-3", "-3", "7", "5", "0", "1", "16", "16", "0", "2", "2"]);
  // The Float spelling of a unit is outside this
  // slice, by name — the same skip any float literal
  // gets.
  const fl = compileProgramRiscv("x : 5\nw : 0.0 < x");
  assert.deepEqual(fl.skipped.map((s) => [s.name, s.reason]), [["w", "not an Int literal"]]);
});

test("riscv pins: a point-free unit form is outside the slice, by name (2026-12-06)", () => {
  // The value stage's point-free core answers its
  // subject under the unit mark now; this stage's
  // slice has never carried a one-sided point-free
  // form at all (arithmetic ones included), so the
  // definitions are skipped with their standing
  // reasons rather than miscompiled — the same
  // posture as for the composite comparisons above.
  // Bare folds are in the slice and stay.
  const def = compileProgramRiscv("p : [0 <]\nw : p 5");
  assert.deepEqual(def.compiled, []);
  assert.deepEqual(def.skipped.map((s) => [s.name, s.reason]), [
    ["p", "a form outside the slice"],
    ["w", "a name outside the compiled slice"],
  ]);
  const inline = compileProgramRiscv("w : [0 <] 5");
  assert.deepEqual(inline.skipped.map((s) => [s.name, s.reason]), [["w", "a form outside the slice"]]);
  const fold = compileProgramRiscv("w : [<] [3 1 2]");
  assert.deepEqual(fold.skipped, []);
  assert.deepEqual(fold.compiled, ["w"]);
});

test("riscv layout: the GiB-scale map — code room, cells, heap base and input data stand far apart", () => {
  // The layout constants are not exported; their
  // relationships are read off what the compiler
  // does hand out: the input cells, the input data
  // base, and the ELF's own code segment.
  const src = ["n : k + 1", "inc : x ? x + 1"].join("\n");
  const header = headerFromTypeFile(["inc : A -> A", "n : A", "inputs", "k : Int"].join("\n"));
  const result = compileProgramRiscv(src, header);
  assert.deepEqual(result.skipped, []);
  // The cells sit 64 MiB into RAM — the code's own
  // region — not the old 1 MiB in: the first input's
  // cell is the cells base + 24 (heap, delay-stack
  // and depth cells ahead of it).
  assert.equal(result.inputs[0]?.cell, 0x84000018);
  assert.equal(result.inputs[0]?.cell - 0x80000000, 64 * 1024 * 1024 + 24);
  // The input data area sits 3 GiB into RAM, far
  // above the heap base (the static objects' home,
  // asserted as 0x84001000 by the bare-function
  // tests above): over 2.9 GiB of heap headroom
  // stands between them.
  assert.equal(result.inputDataBase, 0x140000000);
  assert.ok(result.inputDataBase - 0x84001000 > 2_900_000_000);
  // Code headroom, by relationship rather than by
  // generating a giant program: the 2,000-definition
  // program of the delay-stack test (ELF 627,708
  // bytes before this piece, already close to the
  // old 1 MiB code ceiling) now occupies a small
  // fraction of the 64 MiB code region.
  const defs = ["add : x y ? x + y", "use : h ? @h 1", "churn : x ? use $[add x]"];
  for (let i = 0; i < 2000; i++) defs.push(`u${i} : churn ${i}`);
  const big = compileProgramRiscv(defs.join("\n"));
  const dv = new DataView(big.elf.buffer, big.elf.byteOffset, big.elf.byteLength);
  const codeSize = Number(dv.getBigUint64(64 + 32, true)); // first phdr's filesz
  assert.equal(Number(dv.getBigUint64(64 + 16, true)), 0x80000000); // the code loads at the RAM base
  assert.ok(codeSize > 500_000, `the 2,000-def program's code is ${codeSize} bytes`);
  assert.ok(codeSize * 32 < 64 * 1024 * 1024, `code ${codeSize} leaves the 64 MiB region mostly empty`);
});

test("riscv layout: allocation well past the old 1 MiB arena — the heap has GiB-scale headroom", { skip: qemuSkip }, () => {
  // Each turn of the tail-recursive loop builds a
  // fresh 100-element sequence record on the heap
  // (101 words, 808 bytes) and folds it; the heap
  // bump-allocates and never frees, so 20,000 turns
  // put over 16 MiB through the heap — more than
  // sixteen times the old arena, whose heap ran
  // from 0x80101000 into the delay scratch and the
  // stack inside 1 MiB and could not have held even
  // a tenth of this. The answer is the value
  // stage's: every turn's row folded whole, so the
  // data laid down across the whole run read back
  // correctly, not just the last turn's.
  const row = Array.from({ length: 100 }, (_, i) => i + 1).join(" ");
  const src = [
    `mk : x ? [${row}]`,
    "spin : n acc ?",
    "  n < 1 : acc",
    "  spin (n - 1) (acc + ([+] (mk n)))",
    "r : spin 20000 0",
  ].join("\n");
  assert.deepEqual(compileProgramRiscv(src).skipped, []);
  const ints = interpreterInts(src);
  assert.equal((ints.get("r") as bigint).toString(), "101000000");
  assert.deepEqual(runQemuLong(src), [(ints.get("r") as bigint).toString()]);
});

test("riscv: a literal !_ runs as the void pair, exactly as a produced !_ does", { skip: qemuSkip }, () => {
  // The literal calls the prescribed value
  // (2026-12-06): on this stage it is the void pair
  // itself, and the printed answers agree with the
  // produced form's, line for line.
  const tpl = ["x : V", "y : x + 3", "z : V * 9", "w : 0 - V", "a : V != 3", "b : 3 != V"].join("\n");
  const lit = runQemu(tpl.replaceAll("V", "!_"));
  assert.deepEqual(lit, ["!_", "3", "9", "0", "3", "3"]);
  assert.deepEqual(lit, runQemu(tpl.replaceAll("V", "(1 / 0)")));
  // A bare !_ as a branch condition: the row does
  // not fire (it is not the refused equality form).
  const cond = "f : n ?\n\tV : 1\n\t2\nr : f 9";
  assert.deepEqual(runQemu(cond.replaceAll("V", "!_")), ["2"]);
  assert.deepEqual(runQemu(cond.replaceAll("V", "(1 / 0)")), ["2"]);
});

test("riscv: a dynamic key is outside this stage's slice, refused by name (2026-12-11)", () => {
  // (The spec's mixed header `[~xs] i ?` is refused
  // earlier in this stage, a pre-existing named gap;
  // this form reaches the key check.)
  const dyn = compileProgramRiscv("xs : [10 20]\ng : i ? xs ' i\na : g 1");
  assert.deepEqual(dyn.skipped.map((s) => [s.name, s.reason]), [
    ["g", "a dynamic key of ' is outside this stage's slice (a later piece)"],
    ["a", "a name outside the compiled slice"],
  ]);
});
