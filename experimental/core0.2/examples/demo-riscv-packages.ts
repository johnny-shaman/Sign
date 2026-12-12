/**
 * Demo: packages on the QEMU stage — the `imports`
 * option of the WASM compiler (demo54/demo55's
 * ground), threaded through compileProgramRiscv.
 * The host hands a name → source map in, and the
 * shared reader does the rest: a package spreads
 * its marked face in with `Name@~`, one function is
 * pulled out of another with `sq @ Extra@`, and a
 * name the file defines itself would win over a
 * spread one. The private helper a marked definition
 * stands on rides along unmarked; a definition
 * neither marked nor needed stays home — `secret`
 * below never crosses into the compiled module.
 *
 * The modular self-hosted compiler's main.sn rides
 * on exactly this: five `Name@~` lines and a bundle
 * handed over as the imports map. That compile is a
 * later piece (the memory map and memoization come
 * first); this demo is the option working on
 * ordinary packages, with the answers read back off
 * the UART.
 *
 * One honest edge, measured while porting: forcing
 * (@) a bare function value that the same program
 * also applies never returns on this stage — with
 * or without packages in sight. Nothing here forces
 * a function value; the pull below only applies it.
 *
 * Run:  node dist/examples/demo-riscv-packages.js
 * (needs qemu-system-riscv64 on the PATH).
 */

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileProgramRiscv } from "../src/riscv.js";

const tools = [
  "#inc: x? x + 1",
  "#triple: x? x * 3",
  "base: 40",
  "#answer: base + 2",
  "secret: 99",
].join("\n");

const extra = "#sq: x? x * x";

const program = [
  "Tools@~",
  "sq: sq @ Extra@",
  "a: inc 41",
  "b: triple 14",
  "c: sq 7",
  "r: answer",
].join("\n");

console.log("--- packages ---");
console.log("`demo65 — RISC-V のパッケージ：@~ で撒いて、@ で引き出す`");
console.log("Tools:");
console.log(tools);
console.log("Extra:");
console.log(extra);
console.log("--- program ---");
console.log(program);

function run(elf: Uint8Array): string[] {
  const dir = mkdtempSync(join(tmpdir(), "sign-riscv-demo-"));
  const path = join(dir, "prog.elf");
  writeFileSync(path, elf);
  return execFileSync(
    "qemu-system-riscv64",
    ["-M", "virt", "-m", "4096", "-bios", "none", "-kernel", path, "-display", "none", "-monitor", "none", "-serial", "stdio"],
    { encoding: "utf8", timeout: 15000 },
  )
    .split("\n")
    .filter((l) => l.length > 0);
}

const imports = new Map([
  ["Tools", tools],
  ["Extra", extra],
]);
const result = compileProgramRiscv(program, undefined, { imports });

console.log("--- values ---");
console.log(`compiled: ${result.compiled.join(", ")}`);
console.log(`skipped : ${result.skipped.length === 0 ? "(なし)" : result.skipped.map((s) => s.name).join(", ")}`);
console.log("secret は compiled に無い — 印も要も無い定義は渡ってこない");

if (spawnSync("qemu-system-riscv64", ["--version"]).status !== 0) {
  console.log("(qemu-system-riscv64 が無いので、ここまで)");
} else {
  const lines = run(result.elf);
  // The value definitions print in compiled order:
  // base, answer, sq itself, then a, b, c, r.
  console.log(`base   : パッケージの私有の値（answer の土台）→ ${lines[0]}`);
  console.log(`answer : 印付きの値がそのまま渡ってきた → ${lines[1]}`);
  console.log(`sq     : 引き出した関数そのものの行 → ${lines[2]}（関数値の語。答えは c に出る）`);
  console.log(`a : inc 41    → ${lines[3]}（spread で入った関数）`);
  console.log(`b : triple 14 → ${lines[4]}（spread で入った関数）`);
  console.log(`c : sq 7      → ${lines[5]}（引き出した関数）`);
  console.log(`r : answer    → ${lines[6]}`);
}
