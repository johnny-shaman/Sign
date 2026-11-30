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

test("riscv: a zero divisor is the machine's own reading, not a trap", { skip: qemuSkip }, () => {
  const lines = runQemu(["h : 5 / 0", "i : 5 % 0", "j : 0 - 5 / 0"].join("\n"));
  assert.deepEqual(lines, ["-1", "5", "1"]);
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

test("riscv: partial applications and functions as values wait for closures", () => {
  const { compiled, skipped } = compileProgramRiscv(
    ["add : x y ? x + y", "plus1 : add 1", "v : add", "use : plus1 5"].join("\n"),
  );
  assert.deepEqual(compiled, ["add"]);
  assert.deepEqual(skipped.map((s) => s.name), ["plus1", "v", "use"]);
});
