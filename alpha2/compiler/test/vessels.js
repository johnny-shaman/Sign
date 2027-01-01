/**
 * 器・構造体・文字列の試験。解釈器がまだ持っていない形なので、同じ意味の JS を横に置いて、乱数で組んだ式の答えを当てる。
 *   node test/vessels.js [種] [本数] [的] [層]
 *
 * JS の側の決まり：器は配列、無いことは null（空の器は無い）、要素1つの器は点と同じ（書いた字面で比べるので違いは出ない）。
 * 無い器を渡した呼び出しは起きず、残った関数は `!_`。
 */
import { compile } from "../compile.js";
import { runAll } from "./machine.js";

const LIB = `build : n ?
	n > 0 : [n (build (n - 1))]

map : [x ~xs] ?
	xs : [((x * 37) % 101) (map xs)]
	(x * 37) % 101

even : [x ~xs] ?
	x % 2 = 0 : [x (even xs)]
	even xs

rev : [x ~xs] ?
	xs : [(rev xs)~ x]
	x

app : a b ? [a~ b~]
mid : a b ? [a~ 5 b~]
take : n [x ~xs] ?
	n > 0 : [x (take (n - 1) xs)]

drop : n xs ?
	n < 1 : xs
	drop (n - 1) (xs ' 1~)

it : k xs ?
	k < 1 : xs
	it (k - 1) (map xs)

them : k xs ?
	k < 1 : [xs~ 7]
	them (k - 1) (map xs)

sum : [x ~xs] ?
	xs : x + (sum xs)
	x

add : [~xs] ? [+] xs~
len : [x ~xs] ?
	xs : 1 + (len xs)
	1

last : [x ~xs] ?
	xs : last xs
	x

roll : k xs acc ?
	k < 1 : acc
	roll (k - 1) (map xs) (acc + (sum xs))

both : k xs ys acc ?
	k < 1 : acc + (len ys)
	both (k - 1) (rev xs) ys (acc + (last xs))

swap : k xs ys acc ?
	k < 1 : acc
	swap (k - 1) ys (map xs) ((acc * 3 % 1009) + (sum ys))

pairs : n ?
	n > 0 : (~[n (n + 100)]) (pairs (n - 1))

snd : [p ~ps] ?
	ps : (p ' 1) + (snd ps)
	p ' 1

groups : n ?
	n > 0 : (~(app (build n) (build 2))) (groups (n - 1))

lens : [g ~gs] ?
	gs : [(len g) (lens gs)]
	len g

flat : [g ~gs] ?
	gs : [g~ (flat gs)]
	g

turn : [g ~gs] ?
	gs : (~(rev g)) (turn gs)
	(rev g) , (rev g)

rec : n xs ? [
	foo : n
	all : xs
	bar : [n (n + 1)]
]

poke : s d ? [
	foo : (s ' foo) + d
	s~
]
str : n ?
	n < 2 : \`xy\`
	\`ab\` (str (n - 1))

climb : k xs ? [xs~ (next k (last xs) (len xs))]
next : k a n ?
	k > 0 : climb (k - 1) (build (a % 5 + n % 3))

pick : k xs ?
	(len xs) > k + 4 : [k xs~]
	k = 0 : xs
	k = 1 : xs ' 2~
	k = 2 : [xs~ (rev xs)]
	k = 3 : twin ((len xs) % 5) xs xs
	[(rev xs)~ xs~]

twin : k xs ys ?
	k > 3 : [(sum ys) (map ys)]
	k > 2 : [xs~ k ys~]
	k > 1 : [ys~ (map xs)]
	[xs~ (even ys)]

cut : k xs ? xs ' (k)~
head : k xs ? [(xs ' [0 ~ k])~ (map xs)]
lap : k xs ? app (xs ' [0 ~ k]) xs
clip : k xs ?
	k > 1 : xs ' [0 ~ k]
	k > 0 : app (xs ' [0 ~ k]) (build k)
	[xs~ k]

heard : k xs s ?
	k > 2 : [xs~ (len s) (map xs)]
	k > 1 : [xs~ (build k)]
	[(cut k xs)~ (len s)]

stairs : k ps ?
	k > 0 : [ps (stairs (k - 1) (pairs k))]
	ps

chant : k s ?
	k > 0 : [s~ (chant (k - 1) (str k))]
	s

`;

const seq = (n) => Array.from({ length: Math.max(0, n) }, (_, i) => n - i);
const some = (xs) => (xs && xs.length ? xs : null);
const step = (xs) => xs.map((x) => (x * 37) % 101);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

const climb = (k, x) => {
  const n = (x[x.length - 1] % 5) + (x.length % 3);
  return [...x, ...(k > 0 && n > 0 ? climb(k - 1, seq(n)) : [])];
};
const twin = (k, x, y) => (k > 3 ? [sum(y), ...step(y)] : k > 2 ? [...x, k, ...y] : k > 1 ? [...y, ...step(x)] : [...x, ...y.filter((v) => v % 2 === 0)]);
const pick = (k, x) => {
  if (x.length > k + 4) return [k, ...x];
  if (k < 2) return some(x.slice(2 * k));
  const r = [...x].reverse();
  return k === 2 ? [...x, ...r] : k === 3 ? twin(x.length % 5, x, x) : [...r, ...x];
};

const [seed0 = "1", count = "120", target = "x64", layer = "4"] = process.argv.slice(2);
let s = BigInt(seed0) * 104729n + 3n;
const rnd = (n) => {
  s = (s * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n);
  return Number((s >> 33n) % BigInt(n));
};

// 式は [Sign の字面, 値]。
const on = (f, ...as) => (as.some((a) => a === null) ? null : f(...as));
function ints(d) {
  const [t, v] = maybeInt(d);
  return [`[${t} | 0]`, v === null ? 0 : v];
}
function maybeInt(d) {
  const k = d <= 0 ? 0 : rnd(14);
  if (k === 0) return ((n) => [`${n}`, n])(rnd(12));
  if (k === 1) {
    const [a, b] = [ints(d - 1), ints(d - 1)];
    return [`(${a[0]} + ${b[0]})`, a[1] + b[1]];
  }
  if (k === 2) return ((n) => [`(len (str ${n}))`, 2 * Math.max(1, n)])(rnd(20));
  if (k === 3) return ((n) => [`(snd (pairs ${n}))`, n < 1 ? null : sum(seq(n)) + 100 * n])(rnd(9));
  if (k === 4) return ((n, a) => [`(sum (lens (groups ${n})))`, n < 1 ? null : sum(seq(n)) + 2 * n])(rnd(6));
  // 続けて置く形（codegen.js の Region.grow・give）を、2語の要素と文字の器でも。
  if (k === 12) return ((n, m) => [`(snd (stairs ${n} (pairs ${m})))`, m < 1 ? null : [...seq(m), ...seq(n).flatMap(seq)].reduce((a, b) => a + b + 100, 0)])(rnd(5), rnd(5));
  if (k === 13) return ((n, m) => [`(len (chant ${n} (str ${m})))`, 2 * (Math.max(1, m) + sum(seq(n)))])(rnd(5), rnd(9));
  const [t, xs] = ints2(d - 1);
  if (k === 5) return [`(sum ${t})`, on(sum, xs)];
  if (k === 6) return [`(len ${t})`, on((x) => x.length, xs)];
  if (k === 7) return [`(last ${t})`, on((x) => x[x.length - 1], xs)];
  if (k === 8) return ((i) => [`(${t} ' ${i})`, on((x) => x[i] ?? null, xs)])(rnd(5));
  if (k === 9) return ((i) => [`(add ${t})`, on(sum, xs)])();
  const n = rnd(5);
  if (k === 10) {
    return [`(roll ${n} ${t} 1)`, on((x) => {
      let acc = 1;
      for (let i = 0; i < n; i++) (acc += sum(x)), (x = step(x));
      return acc;
    }, xs)];
  }
  const [u, ys] = ints2(d - 1);
  if (rnd(2)) return [`(both ${n} ${t} ${u} 0)`, on((x, y) => {
    let acc = 0;
    for (let i = 0; i < n; i++) (acc += x[x.length - 1]), (x = [...x].reverse());
    return acc + y.length;
  }, xs, ys)];
  return [`(swap ${n} ${t} ${u} 0)`, on((x, y) => {
    let acc = 0;
    for (let i = 0; i < n; i++) (acc = ((acc * 3) % 1009) + sum(y)), ([x, y] = [y, step(x)]);
    return acc;
  }, xs, ys)];
}
/** 並びの途中に置く項。答えの無い項には後置 `~` が要る（無いと、残った関数が次の項を取る）。答えの在る項は、付けても付けなくても同じ。 */
const laid = (t, v) => (v === null || rnd(2) ? `${t}~` : t);
function ints2(d) {
  const k = d <= 0 ? rnd(2) : rnd(25);
  if (k === 0) return ((n) => [`(build ${n})`, some(seq(n))])(rnd(8));
  if (k === 1) {
    const xs = Array.from({ length: 2 + rnd(4) }, () => rnd(60));
    return [`[${xs.join(" ")}]`, xs];
  }
  if (k === 2) return ((n) => [`(build ${n[0]})`, some(seq(n[1]))])(ints(0));
  if (k === 3) return ((n) => [`(lens (groups ${n}))`, some(seq(n).map((x) => x + 2))])(rnd(6));
  if (k === 4) return ((n) => [`(flat (groups ${n}))`, some(seq(n).flatMap((x) => [...seq(x), 2, 1]))])(rnd(5));
  if (k === 5) return ((n) => [`(flat (turn (groups ${n})))`, some(seq(n).flatMap((x) => (x > 1 ? [1, 2, ...seq(x).reverse()] : [1, 2, 1, 1, 2, 1])))])(rnd(5));
  const [t, xs] = ints2(d - 1);
  if (k === 6) return [`(map ${t})`, on(step, xs)];
  if (k === 7) return [`(even ${t})`, on((x) => some(x.filter((y) => y % 2 === 0)), xs)];
  if (k === 8) return [`(rev ${t})`, on((x) => [...x].reverse(), xs)];
  const n = rnd(5);
  if (k === 9) return [`(take ${n} ${t})`, on((x) => some(x.slice(0, n)), xs)];
  if (k === 10) return [`(drop ${n} ${t})`, on((x) => some(x.slice(n)), xs)];
  if (k === 11) return [`(it ${n} ${t})`, on((x) => Array.from({ length: n }).reduce(step, x), xs)];
  if (k === 12) return [`(them ${n} ${t})`, on((x) => [...Array.from({ length: n }).reduce(step, x), 7], xs)];
  if (k === 13) return [`(${t} ' ${1 + (n % 3)}~)`, on((x) => some(x.slice(1 + (n % 3))), xs)];
  const [u, ys] = ints2(d - 1);
  if (k === 14) return [`(app ${t} ${u})`, on((x, y) => [...x, ...y], xs, ys)];
  if (k === 15) return [`(mid ${t} ${u})`, on((x, y) => [...x, 5, ...y], xs, ys)];
  if (k === 17) return [`(climb ${n} ${t})`, on((x) => climb(n, x), xs)];
  if (k === 18) return [`(pick ${n} ${t})`, on((x) => pick(n, x), xs)];
  if (k === 19) return [`(twin ${n} ${t} ${u})`, on((x, y) => twin(n, x, y), xs, ys)];
  if (k === 20) return [`(cut ${n} ${t})`, on((x) => some(x.slice(n)), xs)];
  if (k === 21) return [`(head ${n} ${t})`, on((x) => [...x.slice(0, n + 1), ...step(x)], xs)];
  if (k === 23) return [`(lap ${n} ${t})`, on((x) => [...x.slice(0, n + 1), ...x], xs)];
  if (k === 24) return [`(clip ${n} ${t})`, on((x) => (n < 1 ? [...x, n] : [...x.slice(0, n + 1), ...(n > 1 ? [] : seq(n))]), xs)];
  if (k === 22) return ((m) => [`(heard ${n} ${t} (str ${m}))`, on((x) => (n > 2 ? [...x, 2 * m, ...step(x)] : n > 1 ? [...x, ...seq(n)] : [...x.slice(n), 2 * m]), xs)])(1 + rnd(9));
  const [a, b] = [ints(d - 1), ints(d - 1)];
  return [`[${laid(t, xs)} ${a[0]} ${laid(u, ys)} ${b[0]}]`, [...(xs || []), a[1], ...(ys || []), b[1]]];
}

const jobs = [];
const RECS = 3;
for (let i = 0; i < Number(count); i++) {
  let src = LIB;
  const want = [];
  for (let j = 0; j < 4; j++) {
    const [t, v] = ints2(3);
    src += `${t}\n`;
    want.push(v === null ? "!_" : v.join(" "));
    const [u, w] = maybeInt(3);
    src += `${u}\n`;
    want.push(w === null ? "!_" : `${w}`);
  }
  for (let j = 0; j < RECS; j++) {
    const [t, v] = ints2(1);
    const n = rnd(9);
    const xs = v || [];
    const row = `[${laid(t, v)} 1 2]`;
    src += `(poke (rec ${n} ${row}) 3) ' foo\n(poke (rec ${n} ${row}) 3) ' all\n`;
    want.push(`${n + 3}`, [...xs, 1, 2].join(" "));
  }
  jobs.push({ src, want: want.join("\n") + "\n" });
}
let failed = 0;
for (const j of jobs) {
  try {
    j.asm = compile(j.src, target, { layer: Number(layer) }).asm;
  } catch (e) {
    process.exitCode = 1;
    if (++failed <= 2) console.log(`コンパイルできない：${e.reason ? e.message : e.stack.split("\n").slice(0, 8).join("\n")}\n${j.src.slice(LIB.length)}`);
  }
}
const ran = jobs.filter((j) => j.asm);
let bad = 0;
runAll(ran.map((j) => j.asm), target).forEach((r, i) => {
  const { src, want } = ran[i];
  if (r.out === want && r.code === "0") return;
  process.exitCode = 1;
  if (++bad > 3) return;
  const rows = src.slice(LIB.length).split("\n");
  const [w, o] = [want.split("\n"), r.out.split("\n")];
  const k = w.findIndex((x, n) => x !== o[n]);
  console.log(`食い違い（${r.code}）\n${rows[k]}\n望む答え：${w[k]}\n出た答え：${o[k]}\n${r.err}`);
});
console.log(`種 ${seed0}・${target}：${ran.length} 本（1本に ${8 + 2 * RECS} 行）のうち ${ran.length - bad} 本が一致、${bad} 本が食い違い、${failed} 本がコンパイルできない`);
