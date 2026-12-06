/**
 * Demo: where closures live, on the RISC-V stage —
 * the WASM stage's discipline, ported. A function is
 * an object interned by its syntax tree: the same
 * point-free chain written twice is one function, and
 * a bare function value is that function's static
 * object at the heap's bottom, written once by the
 * entry code and never overwritten, so every lift of
 * it is the same address (a and b; c and d). A delay
 * with captured values is pushed on a delay stack:
 * an evaluation owns a segment, and at the boundary
 * the result is snapshotted into the heap — the deep
 * copy a definition takes of its object — so p5's
 * snapshot still forces to 42 after the churn
 * evaluations have built their delays where p5's was
 * built, and the segment is reclaimed for the next
 * evaluation.
 *
 * Run:  node dist/examples/demo-riscv-closures.js
 * (needs qemu-system-riscv64 on the PATH).
 */

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluateProgram, printValue } from "../src/evaluate.js";
import { compileProgramRiscv } from "../src/riscv.js";

const program = [
  "`クロージャの置き場（RISC-V）：関数は構文木で一意化された静的オブジェクト、捕まえた値を持つ delay はスタック、定義はスナップショットを取る`",
  "inc : x ? x + 1",
  "dbl : x ? x * 2",
  "add : x y ? x + y",
  "a : $inc",
  "b : $inc",
  "c : $[inc dbl]",
  "d : $[inc dbl]",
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

console.log("--- program ---");
console.log(program);
console.log("--- values (値の段) / uart (QEMU, RISC-V) ---");

const { values } = evaluateProgram(program);
const { elf, compiled, arities, closures, skipped } = compileProgramRiscv(program);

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
const addr: Record<string, string> = {};
for (const row of values) {
  const name = row.text.split(" : ")[0] as string;
  const left =
    row.notYet !== undefined
      ? `not-yet (${row.notYet})`
      : row.value !== undefined
        ? printValue(row.value)
        : "!_";
  let right = "(skipped)";
  if (compiled.includes(name) && uart !== undefined) {
    if ((arities[name] as number | undefined) !== undefined) {
      right = `function, ${arities[name]} mouth(s)`;
    } else if (closures.includes(name)) {
      right = `a record, at ${uart[ui]}`;
      addr[name] = uart[ui] as string;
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
for (const s of skipped) console.log(`riscv skipped: ${s.name} — ${s.reason}`);
console.log("--- what the addresses say ---");
console.log(`a and b: ${addr["a"]} — the same static object ($inc, lifted twice)`);
console.log(`c and d: ${addr["c"]} — the same interned chain ($[inc dbl], written twice)`);
console.log(`p5: a snapshot at ${addr["p5"]} — it survives the churn evaluations, and r is 42`);
console.log(`elf: ${elf.length} bytes, no assembler — the words are encoded directly`);
