/** 全部の試験。`node test/run.js [的 …]`（既定は x64）。 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { compile, TARGETS } from "../compile.js";
import { CASES } from "./cases.js";
import { runAll } from "./machine.js";

const targets = process.argv.slice(2).length ? process.argv.slice(2) : ["x64"];
let bad = 0;
for (const t of targets) {
  if (!TARGETS[t]) throw new Error(`的 ${t} が無い`);
  const asm = CASES.map((k) => compile(k.src, t).asm);
  runAll(asm, t, 20).forEach((r, i) => {
    if (r.out === CASES[i].want && r.code === "0") return;
    bad++;
    console.log(`食い違い（${t}、${r.code}）：${CASES[i].name}\n${CASES[i].src}\n望む答え：\n${CASES[i].want}出た答え：\n${r.out}${r.err}`);
  });
  console.log(`手の答え・${t}：${CASES.length} 本のうち ${CASES.length - bad} 本が一致`);
}
const run = (file, ...args) =>
  new Promise((done) => {
    const p = spawn(process.execPath, [fileURLToPath(new URL(file, import.meta.url)), ...args], { stdio: "inherit" });
    p.on("exit", (code) => ((bad += code ? 1 : 0), done()));
  });
for (const t of targets) await Promise.all([run("random.js", "1", "200", t), run("random.js", "2", "200", t), run("vessels.js", "1", "40", t), run("random.js", "1", "200", t, "sums"), run("random.js", "1", "100", t, "wide")]);
process.exitCode = bad ? 1 : 0;
