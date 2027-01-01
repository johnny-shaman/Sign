/** 全部の試験。`node test/run.js [的 …]`（既定は x64）。どの的でも、ふつうの機械と、浮動小数点の無い機械（option.ms の layer が 0 か 1）の両方で見る。 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { compile, TARGETS } from "../compile.js";
import { CASES } from "./cases.js";
import { FORMS } from "./forms.js";
import { runAll } from "./machine.js";

/** 浮動小数点の無い機械では、小数の字面は断る（refusal）。 */
const held = (src, layer) => layer >= 2 || !/(^|[^\w`])\d+\.\d/.test(src);

/** 手の答え。 */
function cases(t, layer) {
  let miss = 0;
  const ks = CASES.filter((k) => held(k.src, layer));
  runAll(ks.map((k) => compile(k.src, t, { layer }).asm), t, 20).forEach((r, i) => {
    const want = layer < 2 ? ks[i].whole : ks[i].want;
    if (r.out === want && r.code === "0") return;
    miss++;
    console.log(`食い違い（${t}、層 ${layer}、${r.code}）：${ks[i].name}\n${ks[i].src}\n望む答え：\n${want}出た答え：\n${r.out}${r.err}`);
  });
  console.log(`手の答え・${t}・層 ${layer}：${ks.length} 本のうち ${ks.length - miss} 本が一致`);
  return miss;
}

/** 形ごとの答え。断りも、断りの文まで見る。 */
function forms(t, layer) {
  const jobs = [];
  const rows = FORMS.filter(([src]) => held(src, layer));
  const made = rows.map(([src]) => {
    try {
      return { at: jobs.push(compile(src + "\n", t, { layer }).asm) - 1 };
    } catch (e) {
      return { no: e.reason ? `断り：${e.message}` : e.stack };
    }
  });
  const out = runAll(jobs, t, 20);
  let miss = 0;
  rows.forEach(([src, answer, say, whole], i) => {
    const [want, info] = layer < 2 && whole ? whole : [answer, say];
    const r = made[i].no ? { out: made[i].no, err: "", code: "0" } : out[made[i].at];
    const got = r.out.trim().split("\n").join(" ‖ ");
    if (got === want && r.code === "0" && (!info || r.err.includes(info))) return;
    miss++;
    console.log(`食い違い（${t}、層 ${layer}、${r.code}）：\n${src}\n望む答え：${want}${info ? `（information：${info}）` : ""}\n出た答え：${got}\n${r.err}`);
  });
  console.log(`形ごとの答え・${t}・層 ${layer}：${rows.length} 本のうち ${rows.length - miss} 本が一致`);
  return miss;
}

/** 浮動小数点の無い機械は、小数の字面を行つきで断る。 */
function refusal(t) {
  try {
    compile("1\n1.5 + 2\n", t, { layer: 1 });
  } catch (e) {
    if (e.reason === "compile-beyond-layer" && e.line === 2) return 0;
  }
  console.log(`食い違い（${t}）：層 1 で小数を断らない`);
  return 1;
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
  for (const layer of [3, 0]) bad += cases(t, layer) + forms(t, layer);
  bad += brackets(t) + refusal(t);
}
const run = (file, ...args) =>
  new Promise((done) => {
    const p = spawn(process.execPath, [fileURLToPath(new URL(file, import.meta.url)), ...args], { stdio: "inherit" });
    p.on("exit", (code) => ((bad += code ? 1 : 0), done()));
  });
for (const t of targets) {
  for (const [layer, k] of [["4", 1], ["0", 0.5]]) {
    const n = (x) => String(x * k);
    await Promise.all([run("random.js", "1", n(200), t, "all", layer), run("random.js", "2", n(200), t, "all", layer), run("vessels.js", "1", n(40), t, layer), run("structs.js", "1", n(60), t, layer), run("random.js", "1", n(200), t, "sums", layer), run("random.js", "1", n(100), t, "wide", layer), run("points.js", "1", n(150), t, layer), ...(layer === "4" ? [run("ranges.js", "1", "60", t), run("files.js", t), run("writes.js", t)] : [])]);
  }
}
process.exitCode = bad ? 1 : 0;
