/**
 * 乱数で作った数のプログラムを、解釈器と突き合わせる。
 *   node test/random.js [種] [本数] [的] [all|sums|wide] [層]
 * 的の後ろに wide を付けると、口の数を 6〜8 にして席を溢れさせる。sums を付けると、足し上げ・掛け上げの再帰（accumulate.js）を、溢れの際の数で作る。
 * 再帰は、第1引数が 1 ずつ減る形だけ（必ず止まる）。`!=`・`!x`・絶対値は、解釈器がまだ持っていないので作らない（cases.js が手の答えで当てる）。
 */
import { compile } from "../compile.js";
import { oracle } from "./oracle.js";
import { runAll } from "./machine.js";
import { programs } from "./programs.js";

const [seed0 = "1", count = "200", target = "x64", kind = "all", layer = "4"] = process.argv.slice(2);
const next = programs(seed0, kind, Number(layer) >= 2);

const jobs = [];
let broken = 0;
const why = new Map();
const note = (w) => why.set(w, (why.get(w) || 0) + 1);
for (let tries = 0; jobs.length < Number(count) && tries < 20 * Number(count); tries++) {
  const src = next();
  const want = oracle(src, Number(layer));
  if (!want.lines) {
    note(`解釈器: ${want.why}`);
    continue;
  }
  try {
    jobs.push({ src, want: want.lines.join("\n") + "\n", asm: compile(src, target, { layer: Number(layer) }).asm });
  } catch (e) {
    if (e.reason === "compile-not-yet") note(`まだ: ${e.message}`);
    else {
      if (++broken <= 3) console.log(`コンパイラの誤り\n${src}\n${e.stack.split("\n").slice(0, 7).join("\n")}\n`);
      process.exitCode = 1;
      note("コンパイラの誤り");
    }
  }
}
let bad = 0;
runAll(jobs.map((j) => j.asm), target).forEach((r, i) => {
  if (r.out === jobs[i].want && r.code === "0") return;
  process.exitCode = 1;
  if (++bad <= 4) console.log(`食い違い（${r.code}）\n${jobs[i].src}\n解釈器：\n${jobs[i].want}\nコンパイルした物：\n${r.out}${r.err}\n`);
});
console.log(`種 ${seed0}・${target}${{ sums: "・足し上げ", wide: "・口が多い" }[kind] || ""}${Number(layer) < 2 ? "・整数だけの機械" : ""}：${jobs.length} 本のうち ${jobs.length - bad} 本が一致、${bad} 本が食い違い`);
for (const [w, n] of [...why].sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(`  飛ばした ${n} 本：${w.slice(0, 160)}`);
