/**
 * 小数を含む範囲を、JavaScript の数で作った模型と比べる。 `node test/ranges.js [種] [本数] [的]`
 * 範囲は刻みを1回ずつ足して（掛けて）進むので、`0.1 ~+ 0.1 ~ 1` の要素は JavaScript で同じ事をした数と1つずつ同じになる。
 */
import { compile } from "../compile.js";
import { runAll } from "./machine.js";

const [seed0 = "1", count = "60", target = "x64"] = process.argv.slice(2);
let seed = Number(seed0) * 7919;
const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648), Math.floor(seed / 65536) % n);
const pick = (xs) => xs[rnd(xs.length)];
const MOST = 50;
const shown = (v) => (v === undefined ? "!_" : String(v));

/** 始め a から、終わり e まで。k は刻み（`a ~ e` なら null）。 */
function model(a, sym, k, e) {
  const up = k === null ? a <= e : sym === "+" ? true : sym === "-" ? false : a < e;
  const step = { "~": (_, i) => a + (up ? i : -i), "+": (x) => x + k, "-": (x) => x - k, "*": (x) => x * k, "/": (x) => x / k }[sym];
  const out = [];
  for (let x = a; out.length <= MOST && (up ? x <= e : x >= e); x = step(x, out.length)) out.push(x);
  return out;
}
function one() {
  const sym = pick(["~", "+", "-", "*", "/", "+", "*"]);
  const some = () => pick([0, 1, 2, 3, 5, 0.5, 0.1, 1.5, 2.25, 10, 7]);
  let [a, k, e] = [some(), pick([0.5, 1, 2, 3, 0.25, 0.1, 1.5]), some() * pick([1, 2, 3])];
  if (sym === "*" || sym === "/") {
    [a, k] = [pick([1, 2, 0.5, 3]), pick([2, 3, 1.5])];
    e = sym === "*" ? a * pick([5, 9, 20]) : a / pick([5, 9, 20]);
  } else if (sym !== "~" && a <= e !== (sym === "+")) [a, e] = [e, a];
  e = Number(e.toFixed(3));
  const xs = model(a, sym, sym === "~" ? null : k, e);
  return xs.length < 2 || xs.length > MOST ? one() : { a, k, e, sym, xs, src: sym === "~" ? `${a} ~ ${e}` : `${a} ~${sym} ${k} ~ ${e}` };
}
function program() {
  const [src, want] = [[], []];
  for (let i = 0; i < 8; i++) {
    const { a, k, e, sym, xs, src: r } = one();
    const j = rnd(xs.length + 1);
    const row = (ys) => ys.map(shown).join(" ");
    const [s, w] = pick([
      [r, row(xs)],
      [`[${r}] ' ${j}`, shown(xs[j])],
      [`r${i} : ${r}\n||r${i}||`, shown(xs.length)],
      [`r${i} : ${r}\n[+] r${i}~`, shown(xs.reduce((p, q) => p + q))],
      [`[* 2,] (${r})`, row(xs.map((x) => x * 2))],
      [`r${i} : a b c ? ${sym === "~" ? "a ~ c" : `a ~${sym} b ~ c`}\nr${i} ${a} ${k} ${e}`, row(xs)],
      [`${sym === "~" ? `[${r}]` : `[${a} ~${sym} ${k}]`} ' ${j % xs.length}`, shown(xs[j % xs.length])],
    ]);
    src.push(s);
    want.push(w);
  }
  return { src: src.join("\n") + "\n", want: want.join("\n") + "\n" };
}

const jobs = Array.from({ length: Number(count) }, program);
let bad = 0;
runAll(jobs.map((j) => compile(j.src, target).asm), target, 10).forEach((r, i) => {
  if (r.out === jobs[i].want && r.code === "0") return;
  if (bad++ < 3) console.log(`食い違い（${r.code}）\n${jobs[i].src}\n望む答え：\n${jobs[i].want}\n出た答え：\n${r.out}${r.err}`);
});
console.log(`種 ${seed0}・${target}・範囲：${jobs.length} 本のうち ${jobs.length - bad} 本が一致、${bad} 本が食い違い`);
process.exitCode = bad ? 1 : 0;
