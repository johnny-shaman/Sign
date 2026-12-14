/**
 * Demo: shared values on the QEMU stage —
 * value-definition memoization, ported from the
 * WASM stage with its eligibility rule unchanged.
 * A value definition is computed once and shared
 * by every later reference, unless it is a
 * function or a closure, an input, or `#`-tainted
 * (taint starts at any body that writes with `#`
 * and spreads to every definition standing on a
 * tainted name). Each shared definition owns a
 * cell — value, present, done — above the static
 * function objects; a store made from inside a
 * call marks the segment dirty, so the enclosing
 * boundary leaves it standing (a stored row of
 * delays may point into it).
 *
 * Below: a pure chain, shared — each definition
 * doubles the one before, and the whole ladder
 * costs thirty-one evaluations where a naive
 * reading costs 2^30. Then a tainted chain, not
 * shared: w writes on every evaluation, a and b
 * stand on w and are tainted through it, and the
 * read-back counts every write — three, exactly
 * as often as the definitions are referenced.
 *
 * Run:  node dist/examples/demo-riscv-memo.js
 * (needs qemu-system-riscv64 on the PATH).
 */

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileProgramRiscv } from "../src/riscv.js";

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

const chain = ["a0 : 1"];
for (let i = 1; i <= 30; i++) chain.push(`a${i} : a${i - 1} + a${i - 1}`);
const pure = chain.join("\n");

const tainted = [
  "cell : 0x80010000",
  "w : cell # ((cell ' 0) + 1)",
  "a : w",
  "b : w",
  "r : cell ' 0",
].join("\n");

console.log("--- program ---");
console.log("`demo66 — RISC-V の共有値：純粋な定義は一度だけ計算され、書く定義は参照のたびに走る`");
console.log("共有される側（各定義が前のものを二度引く梯子）:");
console.log(pure);
console.log("共有されない側（`#` で書く定義と、その上に立つ定義）:");
console.log(tainted);

console.log("--- values ---");
if (spawnSync("qemu-system-riscv64", ["--version"]).status !== 0) {
  console.log("(qemu-system-riscv64 が無いので、ここまで)");
} else {
  const t0 = Date.now();
  const lines = run(compileProgramRiscv(pure).elf);
  const ms = Date.now() - t0;
  console.log(`梯子: a17 → ${lines[17]}, a30 → ${lines[30]}（QEMU の実行 ${ms} ミリ秒）`);
  console.log("共有が無ければ a30 は 2^30 回の評価になり、制限時間には終わらない。共有されたので 31 回で済んだ。");
  const t = run(compileProgramRiscv(tainted).elf);
  console.log(`書く側: w の答え → ${t[1]}（宛先のアドレス）, a → ${t[2]}, b → ${t[3]}`);
  console.log(`読み戻し r → ${t[4]}: w は共有されないので、自分の行・a・b の評価で 3 回書かれた（共有されていたら 1 回で、r は 1 と読めたはず）。`);
}
