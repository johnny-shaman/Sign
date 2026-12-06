import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileProgramRiscv } from "../src/riscv.js";
import { evaluateProgram, printValue } from "../src/evaluate.js";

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
    ["-M", "virt", "-bios", "none", "-kernel", path, "-display", "none", "-monitor", "none", "-serial", "stdio"],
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

test("riscv: branches — comparisons, chains, logic, and recursion that stops", { skip: qemuSkip }, () => {
  const src = [
    "abs : x ? (x < 0 & (0 - x)) | x",
    "a1 : abs (0 - 7)",
    "a2 : abs 5",
    "sum : n ? (n < 1 & 0) | (n + sum (n - 1))",
    "s5 : sum 5",
    "fib : n ? (n < 2 & n) | (fib (n - 1) + fib (n - 2))",
    "f10 : fib 10",
    "w : 3 < 5",
    "ch : 1 < 2 < 3",
    "eq : 4 == 4",
    "ne : 4 != 5",
    "x1 : (2 < 1 ; 7)",
    "x2 : (2 < 3 ; 7)",
    "u : (5 / 0) + 3",
  ].join("\n");
  assert.deepEqual(runQemu(src), [
    "7", "5", "15", "55", "3", "2", "4", "4", "7", "!_", "3",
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
  assert.ok(BigInt(lines[5] as string) >= 0x80101000n);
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

test("riscv: block bodies — branches in order, !_ falls through, the bare row defaults", { skip: qemuSkip }, () => {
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
  assert.deepEqual(runQemu(src), ["5", "0", "-1", "1", "-6"]);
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

test("riscv: structures keep their fields' flags; defaults fill in order", { skip: qemuSkip }, () => {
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
  assert.deepEqual(lines.slice(4), ["7", "!_", "11", "15", "!_"]);
});

test("riscv: addresses and # — the store proc writes, gets read, the UART is a place", { skip: qemuSkip }, () => {
  const src = [
    "cell : 0x80010000",
    "w : cell # 77",
    "r : cell ' 0",
    "hi : 0x10000000 # [72 105 10]",
    "off : cell + 0x10",
    "w2 : cell ' 16~ # 66", // a shifted get on a named base is a place (G21); a named sum is not
    "r2 : cell ' 16",
    "df : (cell + 0x10) - cell",
  ].join("\n");
  const { compiled } = compileProgramRiscv(src);
  assert.deepEqual(compiled, ["cell", "w", "r", "hi", "off", "w2", "r2", "df"]);
  // hi writes "Hi\n" to the UART as its definition
  // is evaluated, before its own answer is printed.
  assert.deepEqual(runQemu(src), [
    "2147549184", "2147549184", "77", "Hi", "268435456",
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
  assert.equal(lines[0], (0x80101000n + 32n).toString());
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

test("riscv: a mixed header's bracket seats wait; the rest of the file runs", { skip: qemuSkip }, () => {
  const src = ["a : 40", "tw : d [~s] ? d + (s ' 0)", "b : a + 2"].join("\n");
  const { skipped } = compileProgramRiscv(src);
  assert.ok(skipped.some((s) => s.name === "tw"));
  assert.deepEqual(runQemu(src), ["40", "42"]);
});
