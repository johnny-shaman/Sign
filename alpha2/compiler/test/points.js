/**
 * 点（プレフィックスの無い数・UInt・Char）の計算の試験。同じ意味の JS を横に置いて、乱数で組んだ式の答えを当てる。口は 13 まで（レジスタに入り切らない）。
 *   node test/points.js [種] [本数] [的] [層]
 *
 * JS の側の決まり：プレフィックスの無い数は Number（層 0・1 の機械の整数だけは BigInt）、UInt は { u }、Char は { c }。無いことは null で、算術とビットは残った方を返す（Float の演算なら、その型にそろえて）。
 * UInt か Char の居る演算は、片方が無ければ答えも無い（プレフィックスの付いた数では、`!_` は吸収元）。比べは、立てば後の口の名前を含む辺の値（並べば左）。
 */
import { compile } from "../compile.js";
import { runAll } from "./machine.js";
import { numberText } from "../../javascript/interpret.js";
import { power } from "../../javascript/float.js";

const [seed0 = "1", count = "150", target = "x64", layer = "4"] = process.argv.slice(2);
const real = Number(layer) >= 2;
let s = BigInt(seed0) * 15485863n + 11n;
const rnd = (n) => {
  s = (s * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n);
  return Number((s >> 33n) % BigInt(n));
};
const pick = (xs) => xs[rnd(xs.length)];
/** 式の種類。浮動小数点の無い機械には、小数（F）が無い。 */
const kinds = (...ks) => ks.filter((k) => real || k !== "F");
const [MIN, MAX] = [-(1n << 63n), (1n << 63n) - 1n];
const fit = (v) => (v < MIN || v > MAX ? null : v);
const U = (v) => ({ u: BigInt.asUintN(64, v) });
const num = (v) => (v === null ? null : typeof v === "bigint" ? v : v.u ?? v);
const F = (v) => (typeof v === "number" ? v : Number(num(v)));

/** 64 bit の整数の語にする（0 から遠い方への四捨五入）。入らなければ無い。 */
const word = (v) => {
  if (typeof v !== "number") return num(v);
  const t = Math.trunc(v);
  const r = Math.abs(v - t) >= 0.5 ? t + Math.sign(v) : t;
  return Math.abs(r) < 2 ** 63 ? BigInt(r) : null;
};
/** 語にした2つの計算を、プレフィックスの無い数で返す。 */
const words = (f) => (a, b) => ((x, y) => (x === null || y === null ? null : ((v) => (v === null ? null : Number(v)))(f(x, y))))(word(a), word(b));
const show = (v) => {
  if (v === null) return "!_";
  if (typeof v === "bigint") return String(v);
  if (typeof v === "number") return numberText(v);
  return v.c !== undefined ? String.fromCodePoint(Number(v.c)) : `0r${v.u.toString(16).toUpperCase()}`;
};

const cmp = { "<": (a, b) => a < b, "<=": (a, b) => a <= b, ">": (a, b) => a > b, ">=": (a, b) => a >= b, "=": (a, b) => a == b, "!=": (a, b) => a != b };
const whole = {
  "+": (a, b) => fit(a + b), "-": (a, b) => fit(a - b), "*": (a, b) => fit(a * b), "/": (a, b) => (b ? fit(a / b) : null), "%": (a, b) => (b ? a % b : null),
  "||": (a, b) => a | b, ";;": (a, b) => a ^ b, "&&": (a, b) => a & b,
  "<<": (a, b) => (b < 0n || b > 63n ? null : fit(a << b)), ">>": (a, b) => (b < 0n || b > 63n ? null : a >> b),
  "^": (a, b) => (b < 0n ? null : a === 0n || a === 1n ? (b ? a : 1n) : a === -1n ? (b % 2n ? -1n : 1n) : b > 64n ? null : fit(a ** b)),
};
const uints = {
  "+": (a, b) => a + b, "-": (a, b) => a - b, "*": (a, b) => a * b, "/": (a, b) => (b ? a / b : null), "%": (a, b) => (b ? a % b : null),
  "||": (a, b) => a | b, ";;": (a, b) => a ^ b, "&&": (a, b) => a & b,
};
const floats = { "+": (a, b) => a + b, "-": (a, b) => a - b, "*": (a, b) => a * b, "/": (a, b) => (b === 0 ? null : a / b), "%": (a, b) => (b === 0 ? null : a % b) };
const plain = {
  ...floats, "^": (a, b) => ((v) => (Number.isNaN(v) ? null : v))(power(a, b)),
  "||": words(whole["||"]), ";;": words(whole[";;"]), "&&": words(whole["&&"]),
  "<<": words((a, b) => (b < 0n || b > 63n ? null : Number(a) * 2 ** Number(b))), ">>": words(whole[">>"]),
};
const ints = real ? plain : whole;
/** 片方が無くて型の違う方が残った Int の計算は、答えの型が道で変わる（コンパイラは断る）。その行からは答えを当てない。 */
class Mixed extends Error {}
const same = (x) => {
  if (real) return x;
  if (typeof x !== "bigint") throw new Mixed();
  return x;
};
/** 両側の単位律。to は、残った方をそろえる型。 */
const unit = (f, to = same) => (a, b) => (a === null ? (b === null ? null : to(b)) : b === null ? to(a) : to === same ? f(same(a), same(b)) : f(a, b));
const sink = (f) => (a, b) => (a === null || b === null ? null : f(a, b));
const wrap = (v) => (v === null ? null : U(v));

const INTS = ["0", "1", "2", "3", "7", "10", "63", "64", "100", "255", "65537", "4294967296", "9223372036854775807", "4611686018427387904"];
const ilit = () => ((t, n) => [n ? `(0 - ${t})` : t, ((v) => (real ? Number(v) : v))(n ? -BigInt(t) : BigInt(t))])(rnd(4) ? pick(INTS.slice(0, 10)) : pick(INTS), rnd(3) === 0);
const ulit = () => ((t) => [`0r${t}`, U(BigInt(`0x${t}`))])(pick(["0", "1", "2", "A", "3F", "FF", "10000", "FFFFFFFFFFFFFFFF", "8000000000000000", "7FFFFFFFFFFFFFFF"]));
const flit = () => ((t, n) => [n ? `(0 - ${t})` : t, n ? 0 - Number(t) : Number(t)])(pick(["0.0", "0.5", "1.0", "2.5", "3.25", "10.0", "1000.125", "123456.75"]), rnd(3) === 0);
const clit = () => ((t) => [`\\${t}`, { c: BigInt(t.codePointAt(0)) }])(pick([..."azAZ09%&"]));
const LIT = { I: ilit, U: ulit, F: flit, C: clit };

// 式は [字面, 環境 → 値]。
const lit = (k) => (([t, v]) => [t, () => v])(LIT[k]());
const VARS = [["a", "I"], ["b", "I"], ["d", "I"], ["e", "I"], ["g", "I"], ["u", "U"], ["v", "U"], ["w", "U"], ["x", "F"], ["y", "F"], ["z", "F"], ["p", "C"], ["q", "C"]].filter(([, k]) => kinds(k).length);
const name = (k, vars) => ((of) => (of.length ? ((n) => [n, (env) => env[n]])(pick(of)[0]) : lit(k)))(vars.filter(([, t]) => t === k));
const bin = (op, l, r, f) => [`(${l[0]} ${op} ${r[0]})`, (env) => f(l[1](env), r[1](env))];
/** 字面に出る名前のうち、いちばん後の口の番号（文字の `\\a` と UInt の `0rFF` の字は名前ではない）。名前が無ければ -1。 */
const late = ([t], vars) => Math.max(-1, ...[...t.replace(/\\.|0r[0-9A-F]+/g, "")].map((c) => vars.findIndex(([x]) => x === c)));
function expr(k, d, vars) {
  if (d <= 0) return rnd(3) ? name(k, vars) : lit(k);
  const e = (t = k) => expr(t, d - 1, vars);
  if (k === "C") {
    // 文字 ± 数。範囲の外は無い（文字は、いつも在る名前から）。
    const to = (f) => (a, b) => (a === null || b === null ? null : ((v) => ({ c: v }))(f(word(a.c ?? a), word(b.c ?? b))));
    const small = [`(${name("I", vars)[0]} % 5)`, null];
    small[1] = ((n) => (env) => env[n] % (real ? 5 : 5n))(small[0].slice(1, -5));
    return vars.some(([, t]) => t === "I") && rnd(3) ? bin("+", rnd(2) ? name("C", vars) : lit("C"), small, to((a, b) => a + b)) : name("C", vars);
  }
  const m = rnd(k === "I" ? 14 : 10);
  if (m === 0) return ((l, r) => [`[${l[0]} | ${r[0]}]`, (env) => l[1](env) ?? r[1](env)])(e(), e());
  if (m === 1) return ((l, r) => [`[${l[0]} & ${r[0]}]`, (env) => (l[1](env) === null ? null : r[1](env))])(expr(pick(kinds("I", "U", "F")), d - 1, vars), e());
  if (m === 2) {
    // 比べ：型を跨いでもよい。答えは、後の口の名前を含む辺。並べば左。
    const [op, t] = [pick(Object.keys(cmp)), k === "F" ? pick(["F", "I"]) : pick(["I", "U"])];
    const l = e();
    let r = expr(t, d - 1, vars);
    // 右が答えになるなら、式の型 k にそろえる。
    if (late(r, vars) > late(l, vars) && t !== k) r = name(k, vars);
    const right = late(r, vars) > late(l, vars);
    return bin(op, l, r, (a, b) => (a === null || b === null ? (op === "!=" ? a ?? b : null) : cmp[op](...(typeof a === typeof b ? [num(a), num(b)] : [F(a), F(b)])) ? (right ? b : a) : null));
  }
  if (k === "F") {
    const op = pick(["+", "-", "*", "/", "%"]);
    const t = pick(["I", "U"]);
    const mix = rnd(3) === 0 && (!real || t === "I");
    const [l, r] = !mix ? [e(), e()] : rnd(2) ? [e(), e(t)] : [e(t), e()];
    if (m === 3) return ((x) => [`(0 - ${x[0]})`, (env) => ((v) => (v === null ? 0 : 0 - v))(x[1](env))])(e());
    return bin(op, l, r, (a, b) => (mix && t === "U" ? sink : (f) => unit(f, F))(floats[op])(a === null ? null : F(a), b === null ? null : F(b)));
  }
  if (k === "U") {
    if (m === 3) return ((x) => [`(!!${x[0]})`, (env) => ((v) => (v === null ? null : U(~v.u)))(x[1](env))])(name("U", vars));
    if (m === 4) {
      const [op, n] = [pick(["<<", ">>"]), expr("I", 0, vars)];
      return bin(op, name("U", vars), n, (a, m) => ((b) => (b < 0n || b > 63n ? null : U(op === "<<" ? a.u << b : a.u >> b)))(word(m)));
    }
    const op = pick(Object.keys(uints));
    const other = () => expr(real ? pick(["I", "F"]) : "I", d - 1, vars);
    const [l, r] = rnd(3) ? [e(), e()] : rnd(2) ? [e(), other()] : [other(), e()];
    return bin(op, l, r, sink((x, y) => ((p, q) => (p === null || q === null ? null : wrap(uints[op](U(p).u, U(q).u))))(word(x), word(y))));
  }
  if (m === 3) return ((x) => [`(!!${x[0]})`, (env) => ((v) => (v === null ? null : real ? Number(~v) : ~v))(((v) => (real && v !== null ? word(v) : v))(x[1](env)))])(name("I", vars));
  if (m === 4) return bin("-", name("C", vars), name("C", vars), (a, b) => (real ? Number(a.c - b.c) : a.c - b.c));
  if (m === 5) return bin("*", name("C", vars), e(), (a, b) => (b === null ? null : real ? Number(a.c) * b : fit(a.c * b)));
  if (m === 6) return ((x) => [`|${x[0][0] === "|" ? `(${x[0]})` : x[0]}|`, (env) => ((v) => (v === null ? null : real ? Math.abs(v) : fit(v < 0n ? -v : v)))(x[1](env))])(e());
  const op = pick(Object.keys(ints));
  return bin(op, e(), e(), unit(ints[op]));
}

const jobs = [];
const why = new Map();
for (let i = 0; i < Number(count); i++) {
  const n = 1 + rnd(3);
  let src = "";
  const want = [];
  let mixed = false;
  for (let j = 0; j < n; j++) {
    const vars = rnd(3) ? VARS.filter(() => rnd(2)) : VARS;
    if (!vars.length) vars.push(VARS[0]);
    const k = pick(kinds("I", "I", "U", "F", "C"));
    const cond = rnd(2) ? expr(pick(kinds("I", "U", "F")), 2, vars) : null;
    const [yes, no] = [expr(k, 3, vars), expr(k, 3, vars)];
    src += `f${j} : ${vars.map(([x]) => x).join(" ")} ?\n${cond ? `\t${cond[0]} : ${yes[0]}\n` : ""}\t${no[0]}\n\n`;
    for (let c = 0; c < 4; c++) {
      const as = vars.map(([, t]) => LIT[t]());
      const env = Object.fromEntries(vars.map(([x], q) => [x, as[q][1]]));
      src += `f${j} ${as.map(([t]) => t).join(" ")}\n`;
      try {
        want.push(show(cond && cond[1](env) !== null ? yes[1](env) : no[1](env)));
      } catch (e) {
        if (!(e instanceof Mixed || e instanceof TypeError)) throw e;
        mixed = true;
      }
    }
  }
  if (mixed) {
    why.set("型の違う方が残る", (why.get("型の違う方が残る") || 0) + 1);
    continue;
  }
  try {
    jobs.push({ src, want: want.join("\n") + "\n", asm: compile(src, target, { layer: Number(layer) }).asm });
  } catch (e) {
    if (e.reason !== "compile-not-yet") {
      process.exitCode = 1;
      console.log(`コンパイラの誤り\n${src}\n${(e.stack || String(e)).split("\n").slice(0, 7).join("\n")}\n`);
    }
    why.set(e.message, (why.get(e.message) || 0) + 1);
  }
}
let bad = 0;
let met = 0;
runAll(jobs.map((j) => j.asm), target).forEach((r, i) => {
  // 片方の無い道でだけ型の違う答えになる形は、その道に来た時に名指しして止まる。来るまでの答えは合っている。
  if (r.err.includes("まだ持っていない形") && jobs[i].want.startsWith(r.out)) return met++;
  if (r.out === jobs[i].want && r.code === "0") return;
  process.exitCode = 1;
  if (++bad <= 3) {
    const [w, o] = [jobs[i].want.split("\n"), r.out.split("\n")];
    const at = w.findIndex((x, q) => x !== o[q]);
    console.log(`食い違い（${r.code}）${at + 1} つ目の答え\n${jobs[i].src}\n望む答え：${w[at]}\n出た答え：${o[at]}\n${r.err.split("\n").slice(0, 3).join("\n")}\n`);
  }
});
console.log(`種 ${seed0}・${target}・点の計算${real ? "" : "（整数だけの機械）"}：${jobs.length} 本のうち ${jobs.length - bad - met} 本が一致、${bad} 本が食い違い${met ? `、${met} 本が、持っていない形に来て止まった` : ""}`);
for (const [w, n] of [...why].sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(`  飛ばした ${n} 本：${w.slice(0, 160)}`);
