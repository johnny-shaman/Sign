/**
 * The QEMU stage, beside the value stage: the same
 * program compiled to RISC-V 64 machine code, run on
 * QEMU's virt machine, its values printed on the
 * UART. Run with: npx tsx examples/demo-riscv.ts
 * (needs qemu-system-riscv64 for the UART column).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluateProgram, printValue } from "../src/evaluate.js";
import { compileProgramRiscv } from "../src/riscv.js";

const program = [
  "a : 6 * 7",
  "inc : x ? x + 1",
  "add : x y ? x + y",
  "sq : x ? x * x",
  "b : inc 41",
  "c : add 20 22",
  "d : add (inc 5) (sq 3)",
  "e : 0 - 123456789",
  "f : 9223372036854775807",
  "g : f + 1",
  "h : 5 / 0",
].join("\n");

console.log("--- program ---");
console.log(program);
console.log("--- values (value stage) / uart (QEMU, RISC-V) ---");

const { values, notices } = evaluateProgram(program);
const { elf, compiled, arities, skipped } = compileProgramRiscv(program);

let uart: string[] | undefined;
if (spawnSync("qemu-system-riscv64", ["--version"]).status === 0) {
  const dir = mkdtempSync(join(tmpdir(), "sign-riscv-demo-"));
  const path = join(dir, "prog.elf");
  writeFileSync(path, elf);
  uart = execFileSync(
    "qemu-system-riscv64",
    ["-M", "virt", "-bios", "none", "-kernel", path, "-display", "none", "-monitor", "none", "-serial", "stdio"],
    { encoding: "utf8", timeout: 15000 },
  )
    .split("\n")
    .filter((l) => l.length > 0);
}

let ui = 0;
for (const row of values) {
  const name = row.text.split(" : ")[0] as string;
  const left =
    row.notYet !== undefined
      ? `not-yet (${row.notYet})`
      : row.value !== undefined
        ? printValue(row.value)
        : "!_";
  let right = "(skipped)";
  if (compiled.includes(name)) {
    if ((arities[name] as number) > 0) {
      right = `function, ${arities[name]} mouth(s)`;
    } else {
      right = uart !== undefined ? (uart[ui] as string) : "(qemu not installed)";
      ui += 1;
    }
  }
  console.log(`${row.text}  =>  ${left}  |  ${right}`);
}
for (const n of notices) console.log(`information: line ${n.line}: ${n.reason}`);
for (const s of skipped) console.log(`riscv skipped: ${s.name} — ${s.reason}`);
console.log(`elf: ${elf.length} bytes, no assembler — the words are encoded directly`);
