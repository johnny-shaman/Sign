/** 全部の試験。`node test/run.js [的 …]`（既定は x64）。 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { compile, TARGETS } from "../compile.js";
import { CASES } from "./cases.js";
import { FORMS } from "./forms.js";
import { runAll } from "./machine.js";

/** 形ごとの答え。断りも、断りの文まで見る。 */
function forms(t) {
  const jobs = [];
  const made = FORMS.map(([src]) => {
    try {
      return { at: jobs.push(compile(src + "\n", t).asm) - 1 };
    } catch (e) {
      return { no: e.reason ? `断り：${e.message}` : e.stack };
    }
  });
  const out = runAll(jobs, t, 20);
  let miss = 0;
  FORMS.forEach(([src, want, info], i) => {
    const r = made[i].no ? { out: made[i].no, err: "", code: "0" } : out[made[i].at];
    const got = r.out.trim().split("\n").join(" ‖ ");
    if (got === want && r.code === "0" && (!info || r.err.includes(info))) return;
    miss++;
    console.log(`食い違い（${t}、${r.code}）：\n${src}\n望む答え：${want}${info ? `（information：${info}）` : ""}\n出た答え：${got}\n${r.err}`);
  });
  console.log(`形ごとの答え・${t}：${FORMS.length} 本のうち ${FORMS.length - miss} 本が一致`);
  return miss;
}

/** 余分な括りは、出る命令を変えない（`[x] ≅ x`）。関数を開くかどうかの際でも同じになるように、いろいろな大きさの本体で見る。 */
function brackets(t) {
  const made = (body) => compile(`up : n x ?\n\tn < 1 : x\n\tup (n - 1) (x % 7 + 1)\n\nf : x ?\n${body}\n\nf (up 9 1)\nf (up 9 2)\n`, t).asm.split("\n").filter((l) => !/^\s*(#|\/\/) /.test(l)).join("\n");
  let miss = 0;
  for (let n = 4; n <= 40; n++) {
    const sum = Array.from({ length: n }, (_, i) => `x * ${i + 2}`).join(" + ");
    const plain = made(`\tx > 3 : ${sum}\n\tx - 1`);
    for (const body of [`\tx > 3 : [${sum}]\n\tx - 1`, `\t(x > 3) : ((${sum}))\n\t[x - 1]`, `\t(x) > 3 : ${sum}\n\t(x) - 1`]) if (made(body) !== plain) (miss++, console.log(`食い違い（${t}）：括りで命令が変わる（項 ${n}）\n${body}`));
  }
  console.log(`余分な括り・${t}：${37 * 3 - miss} / ${37 * 3} 組で同じ命令`);
  return miss;
}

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
  bad += forms(t) + brackets(t);
}
const run = (file, ...args) =>
  new Promise((done) => {
    const p = spawn(process.execPath, [fileURLToPath(new URL(file, import.meta.url)), ...args], { stdio: "inherit" });
    p.on("exit", (code) => ((bad += code ? 1 : 0), done()));
  });
for (const t of targets) await Promise.all([run("random.js", "1", "200", t), run("random.js", "2", "200", t), run("vessels.js", "1", "40", t), run("structs.js", "1", "60", t), run("random.js", "1", "200", t, "sums"), run("random.js", "1", "100", t, "wide"), run("points.js", "1", "150", t)]);
process.exitCode = bad ? 1 : 0;
