/**
 * The QEMU stage, beside the value stage: the same
 * program compiled to RISC-V 64 machine code, run on
 * QEMU's virt machine. The compiled side now covers
 * the whole slice — functions returning (value,
 * present) pairs, closures as delay records,
 * sequences, structures, defaults, literal addresses
 * and `#` writes through the store proc (the `hi`
 * definition writes "Hi" to the UART itself, from
 * inside the program). Run with:
 * npx tsx examples/demo-riscv.ts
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
  "b : inc 41",
  "sum : n ? (n < 1 & 0) | (n + (sum (n - 1)))",
  "s : sum 10",
  "p5 : $[add 5]",
  "w : @p5 37",
  "row : [10 20 30]",
  "tot : [+] row",
  "hi : 0x10000000 # [72 105 10]",
].join("\n");

console.log("--- program ---");
console.log(program);
console.log("--- values (value stage) / uart (QEMU, RISC-V) ---");

const { values, notices } = evaluateProgram(program);
const { elf, compiled, arities, closures, sequences, skipped } = compileProgramRiscv(program);

let uart: string[] | undefined;
if (spawnSync("qemu-system-riscv64", ["--version"]).status === 0) {
  const dir = mkdtempSync(join(tmpdir(), "sign-riscv-demo-"));
  const path = join(dir, "prog.elf");
  writeFileSync(path, elf);
  uart = execFileSync(
    "qemu-system-riscv64",
    ["-M", "virt", "-m", "4096", "-bios", "none", "-kernel", path, "-display", "none", "-monitor", "none", "-serial", "stdio"],
    { encoding: "utf8", timeout: 15000 },
  )
    .split("\n")
    .filter((l) => l.length > 0);
}

let ui = 0;
for (const row of values) {
  const name = row.text.split(" : ")[0] as string;
  let left =
    row.notYet !== undefined
      ? `not-yet (${row.notYet})`
      : row.value !== undefined
        ? printValue(row.value)
        : "!_";
  // The # row's notice text is long; its number
  // says it (V12), and the right side shows the
  // machine's answer.
  if (name === "hi") left = "not-yet (V12)";
  let right = "(skipped)";
  if (compiled.includes(name) && uart !== undefined) {
    if ((arities[name] as number | undefined) !== undefined) {
      right = `function, ${arities[name]} mouth(s)`;
    } else if (name === "hi") {
      // The definition's own write reaches the UART
      // first ("Hi"), then its answer — the
      // destination address — is printed.
      right = `writes "${uart[ui]}" itself, answers ${uart[ui + 1]}`;
      ui += 2;
    } else if (closures.includes(name) || sequences.includes(name)) {
      right = `a record, at ${uart[ui]}`;
      ui += 1;
    } else {
      right = uart[ui] as string;
      ui += 1;
    }
  } else if (compiled.includes(name)) {
    right = "(qemu not installed)";
  }
  console.log(`${row.text}  =>  ${left}  |  ${right}`);
}
for (const n of notices) console.log(`information: line ${n.line}: ${n.reason}`);
for (const s of skipped) console.log(`riscv skipped: ${s.name} — ${s.reason}`);
console.log(`elf: ${elf.length} bytes, no assembler — the words are encoded directly`);
