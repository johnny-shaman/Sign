/**
 * 乱数で作った Int のプログラムを、解釈器と突き合わせる。
 *   node test/random.js [種] [本数] [的] [sums|wide]
 * 的の後ろに wide を付けると、口の数を 6〜8 にして席を溢れさせる。sums を付けると、足し上げ・掛け上げの再帰（accumulate.js）を、溢れの際の数で作る。
 * 再帰は、第1引数が 1 ずつ減る形だけ（必ず止まる）。`!=`・`!x`・絶対値は、解釈器がまだ持っていないので作らない（cases.js が手の答えで当てる）。
 */
import { compile } from "../compile.js";
import { oracle } from "./oracle.js";
import { runAll } from "./machine.js";

const [seed0 = "1", count = "200", target = "x64", kind = "all"] = process.argv.slice(2);
let s = BigInt(seed0) * 7919n + 17n;
const rnd = (n) => {
  s = (s * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n);
  return Number((s >> 33n) % BigInt(n));
};
const pick = (xs) => xs[rnd(xs.length)];
const INTS = ["0", "1", "2", "3", "5", "7", "10", "64", "100", "1000003", "4294967296", "9223372036854775807", "4611686018427387904"];
const lit = () => (rnd(4) ? pick(INTS.slice(0, 9)) : pick(INTS));

function expr(d, vars, fns) {
  const k = d <= 0 ? rnd(2) : rnd(13);
  if (k === 0 || (k === 1 && !vars.length)) return lit();
  if (k === 1) return pick(vars);
  const e = () => expr(d - 1, vars, fns);
  if (k < 7) return `(${e()} ${pick(["+", "-", "*", "/", "%", "+", "-"])} ${e()})`;
  if (k === 7) return `(${e()} ${pick(["<", "<=", ">", ">=", "="])} ${e()})`;
  if (k === 8) return `[${e()} ${pick(["&", "|", ";"])} ${e()}]`;
  if (k === 9) return `(${e()} ${pick(["<", "<="])} ${e()} ${pick(["<", "<="])} ${e()})`;
  if (k === 10) return `(0 - ${e()})`;
  if (!fns.length) return lit();
  const f = pick(fns);
  return `(${f.name} ${Array.from({ length: f.n }, (_, i) => (i || !f.rec ? e() : `${rnd(6)}`)).join(" ")})`;
}
function program() {
  const fns = [];
  let src = "";
  const n = 1 + rnd(4);
  for (let i = 0; i < n; i++) {
    const vars = ["a", "b", "c", "x", "d", "e", "g", "h"].slice(0, kind === "wide" ? 6 + rnd(3) : 1 + rnd(4));
    const f = { name: `f${i}`, n: vars.length, rec: rnd(2) === 1 };
    const d = 1 + rnd(3);
    const self = () => `(${f.name} (a - 1)${vars.slice(1).map(() => ` ${expr(1, vars, fns)}`).join("")})`;
    const tail = () => `${f.name} (a - 1)${vars.slice(1).map(() => ` ${expr(1, vars, fns)}`).join("")}`;
    const rows = [];
    if (f.rec) rows.push(`a < 1 : ${expr(d, vars, fns)}`);
    for (let j = rnd(3); j > 0; j--) rows.push(`${expr(1, vars, fns)} ${pick(["<", ">", "=", "<=", ">="])} ${expr(1, vars, fns)} : ${f.rec && rnd(3) === 0 ? tail() : expr(d, vars, fns)}`);
    if (f.rec) rows.push(pick([tail, () => `${self()} ${pick(["+", "-", "*"])} ${expr(d - 1, vars, fns)}`, () => `${expr(d - 1, vars, fns)} ${pick(["+", "-", "%"])} ${self()}`, () => `${self()} + ${self()}`])());
    else if (!rows.length || rnd(4)) rows.push(expr(d, vars, fns));
    src += `${f.name} : ${vars.join(" ")} ?\n${rows.map((r) => `\t${r}\n`).join("")}\n`;
    fns.push(f);
  }
  const one = fns.filter((f) => f.n === 1 && !f.rec);
  for (let i = 1 + rnd(4); i > 0; i--) {
    const f = pick(fns);
    src += one.length > 1 && rnd(3) === 0 ? `${pick(one).name} ${pick(one).name} ${lit()}\n` : `${f.name} ${Array.from({ length: f.n }, (_, i) => (i || !f.rec ? (rnd(3) ? lit() : `(0 - ${lit()})`) : `${rnd(7)}`)).join(" ")}\n`;
  }
  return src;
}

// 際の数を選びやすくした、足し上げの再帰。
const EDGE = ["1", "2", "3", "9223372036854775807", "4611686018427387904", "4611686018427387903", "2147483648", "3037000500", "6000000000000000000", "0"];
function sums() {
  const val = () => (rnd(3) ? pick(EDGE) : `(0 - ${pick(EDGE)})`);
  const term = () => pick([() => "b", () => "a", () => "c", val, () => "(0 - b)", () => "(b * a)", () => "(c + b)", () => "(b % 7)", () => "(0 - 1)", () => "(b / 3)"])();
  const next = () => `(f (a - 1) ${pick(["b", "c", "(0 - b)", "(b / 2)", "a"])} ${pick(["c", "b", "(c * 2)", "(0 - c)"])})`;
  const op = pick(["+", "*"]);
  const up = () => (rnd(2) ? `${term()} ${op} ${next()}` : `${next()} ${op} ${term()}`);
  const rows = [`a < 1 : ${pick([term, () => "b < 0"])()}`];
  for (let i = rnd(3); i > 0; i--) rows.push(`${pick(["b < 0", "b >= 0", "c > b", "(a % 2) = 0", "(a % 3) = 1", "0 <= b < 1000"])} : ${pick([up, up, () => next().slice(1, -1), term])()}`);
  rows.push(up());
  let src = `f : a b c ?\n${rows.map((r) => `\t${r}\n`).join("")}\n`;
  for (let i = 0; i < 6; i++) src += `f ${rnd(8)} ${val()} ${val()}\n`;
  return src;
}

const jobs = [];
let broken = 0;
const why = new Map();
const note = (w) => why.set(w, (why.get(w) || 0) + 1);
for (let tries = 0; jobs.length < Number(count) && tries < 20 * Number(count); tries++) {
  const src = kind === "sums" ? sums() : program();
  const want = oracle(src);
  if (!want.lines) {
    note(`解釈器: ${want.why}`);
    continue;
  }
  try {
    jobs.push({ src, want: want.lines.join("\n") + "\n", asm: compile(src, target).asm });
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
console.log(`種 ${seed0}・${target}${{ sums: "・足し上げ", wide: "・口が多い" }[kind] || ""}：${jobs.length} 本のうち ${jobs.length - bad} 本が一致、${bad} 本が食い違い`);
for (const [w, n] of [...why].sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(`  飛ばした ${n} 本：${w.slice(0, 160)}`);
