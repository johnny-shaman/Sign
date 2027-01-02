/**
 * 乱数で作った構造体を、手で書いた模型と突き合わせる（解釈器は、まだ字下げのブロックを持っていない）。
 *   node test/structs.js [種] [本数] [的] [層]
 *
 * 模型の決まりは4つ。書いた欄は、解が無くても席が残る。終わりに撒いた土台は、書いていない欄だけを埋める。並びへ撒くと、解の無い欄は消える。始めに
 * 撒いた構造体は、書いた欄だけがその場所で変わり、写した物（`k0 : h0`）は変わらない。
 * 名前は、書いた順でなくブロックで決まり、名前だけの行 `p` は、外に p が在れば `p : p`：欄の右辺から見えるのは、同じ括りに書いた欄の新しい値で、自分の名前だけは、外（口）を見る（`c0`）。始めに撒いた構造体の欄は、`h0 ' p` と書いて引く。
 */
import { compile } from "../compile.js";
import { runAll } from "./machine.js";

const [seed0 = "1", count = "40", target = "x64", layer = "4"] = process.argv.slice(2);
const real = Number(layer) >= 2;
let s = BigInt(seed0) * 104729n + 31n;
const rnd = (n) => {
  s = (s * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n);
  return Number((s >> 33n) % BigInt(n));
};
const pick = (xs) => xs[rnd(xs.length)];

// z は、コンパイルの時には値の分からない 0 以下の数（`z 97` は -3）。
const LIB = "z : n ?\n\tn > 100 : z (n - 1)\n\tn - 100\n\nb : n ?\n\tn > 0 : [n (b (n - 1))]\n\nshout : s ? s `!`\n\n";
const num = (v) => (rnd(3) ? (v > 0 ? `(0 - (z ${100 - v}))` : `(z ${100 + v})`) : v < 0 ? `(0 - ${-v})` : `${v}`);
const small = () => rnd(7) - 3;

// 値の模型：数、{ f: 小数 }、文字列、並び（配列）、{ s: [[名前, 値か null], …] }。
const show = (v, top = true) => {
  if (Array.isArray(v) && v.length === 1 && typeof v[0] !== "object") return show(v[0], top);
  if (v === null) return "!_";
  if (typeof v === "number") return `${v}`;
  if (typeof v === "string") return top ? v : `\`${v}\``;
  if (Array.isArray(v)) return top ? v.join(" ") : `[${v.join(" ")}]`;
  if ("f" in v) return String(v.f);
  const t = v.s.map(([n, x]) => `${n}:${show(x, false)}`).join(" ");
  return top ? t : `[${t}]`;
};
// 構造体は、欄を書いた順に依らずに比べる。
const sorted = (v) => (v && v.s ? { s: v.s.map(([n, x]) => [n, sorted(x)]).sort(([m], [n]) => (m < n ? -1 : 1)) } : v);
const same = (a, b) => show(sorted(a), false) === show(sorted(b), false);
const div = (k, x) => (x === 0 ? null : real ? k / x : Math.trunc(k / x) + 0);

const NAMES = ["p", "q", "r", "t", "u", "v"];
/** 欄の式：[綴り, (x, 前の欄) → 値, 種類]。前の欄に text が在れば、その綴りで引く。 */
function field(defs, before) {
  const [j, k] = [small(), 2 + rnd(20)];
  const kinds = [
    () => [`x + ${k}`, (x) => x + k, "int"],
    () => [`${k} / x`, (x) => div(k, x), "int"],
    () => [`${k} / x`, (x) => div(k, x), "int"],
    () => [`${k} / (x - ${j < 0 ? `(0 - ${-j})` : j})`, (x) => div(k, x - j), "int"],
    () => [`x > ${Math.abs(j)}`, (x) => (x > Math.abs(j) ? x : null), "int"],
    ...(real ? [() => ["1.5 / x", (x) => (x === 0 ? null : { f: 1.5 / x }), "float"]] : []),
    () => ["b x", (x) => (x > 0 ? Array.from({ length: x }, (_, i) => x - i) : null), "list"],
    () => ["`ab`", () => "ab", "text"],
    () => ["(shout `c`)", () => "c!", "text"],
  ];
  const ints = before.filter((f) => f.kind === "int");
  if (ints.length) kinds.push(() => ((f) => [`${f.text ?? f.name} + 1`, (x, own) => (own.get(f.name) ?? 0) + 1, "int"])(pick(ints)));
  if (defs.length) kinds.push(() => ((d) => [`${d.name} x`, (x) => d.make(x), `struct ${d.name}`])(pick(defs)));
  return pick(kinds)();
}
/** 並べ替えた写し。 */
function shuffle(xs) {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) ((j) => ([out[i], out[j]] = [out[j], out[i]]))(rnd(i + 1));
  return out;
}
/** tops は、トップレベルに定義した名前 → 値。その名前の欄は、たまに名前だけの行（`p` は `p : p`）にする。 */
function define(name, defs, tops) {
  const names = [...NAMES].sort(() => rnd(3) - 1).slice(0, 1 + rnd(4));
  const rows = [];
  for (const n of names) {
    if (tops.has(n) && rnd(2)) {
      rows.push({ name: n, src: n, value: () => tops.get(n), kind: "int" });
      continue;
    }
    const [src, value, kind] = field(defs, rows);
    rows.push({ name: n, src: `${n} : ${src}`, value, kind });
  }
  // 1行だけの括りは、ただの括り。
  if (rows.length === 1 && rows[0].src === rows[0].name) rows[0].src = `${rows[0].name} : ${rows[0].name}`;
  const seats = shuffle(rows);
  // 土台は2つまで。同じ欄を持つ土台どうしは断るので、重ならない物だけ。
  const taken = new Set();
  for (const d of defs) {
    if (rows.filter((r) => r.base).length > 1 || !rnd(2) || d.names.some((n) => taken.has(n))) continue;
    d.names.forEach((n) => taken.add(n));
    rows.push({ base: d, src: `(${d.name} x)~` });
    seats.push(rows.at(-1));
  }
  const make = (x) => {
    const own = new Map();
    for (const r of rows) if (!r.base) own.set(r.name, r.value(x, own));
    const out = [];
    for (const r of seats) {
      if (r.base) out.push(...r.base.make(x).s.filter(([n]) => !own.has(n)));
      else out.push([r.name, own.get(r.name)]);
    }
    return { s: out };
  };
  const ints = rows.every((r) => (r.base ? r.base.ints : r.kind === "int"));
  const kinds = new Map(rows.flatMap((r) => (r.base ? [...r.base.kinds].filter(([n]) => !rows.some((o) => o.name === n)) : [[r.name, r.kind]])));
  return { name, names: make(1).s.map(([n]) => n), ints, kinds, make, src: `${name} : x ? [\n${seats.map((r) => `\t${r.src}\n`).join("")}]\n` };
}

/** 構造体を持つトップレベルの名前と、それを書き換える関数。値は、書き換えるたびに模型の中でも変わる。 */
function holder(i, d, defs) {
  const x = small();
  const h = { name: `h${i}`, d, v: d.make(x), copies: [] };
  const kinds = [...d.kinds];
  const now = () => new Map(h.v.s);
  const set = (sets) => (h.v = { s: h.v.s.map(([n, u]) => [n, sets.has(n) ? sets.get(n) : u]) });
  // 始めに撒いて、いくつかの欄を書く関数。裸の名前は、書いた欄の新しい値。ほかの欄と、自分の書く前の値は `h0 ' n` と引く。own は計算する順で、書く順は乱数。
  const rows = [];
  const own = [...kinds].sort(() => rnd(3) - 1).slice(0, 1 + rnd(3));
  const ints = kinds.filter(([, k]) => k === "int").map(([name]) => ({ name, kind: "int" }));
  for (const [i, [n, kind]] of own.entries()) {
    let f;
    const before = ints.filter((x) => !own.slice(i + 1).some(([m]) => m === x.name)).map((x) => (own.slice(0, i).some(([m]) => m === x.name) ? x : { ...x, text: `${h.name} ' ${x.name}` }));
    do f = field(defs, before);
    while (f[2] !== kind);
    rows.push([n, f[0], f[1]]);
  }
  let src = `h${i} : ${d.name} ${num(x)}\n`;
  src += `e${i} : x ? [\n\th${i}~\n${shuffle(rows).map(([n, t]) => `\t${n} : ${t}\n`).join("")}]\n`;
  h.write = (y) => {
    const seen = now();
    const sets = new Map();
    for (const [n, , value] of rows) {
      const u = value(y, seen);
      seen.set(n, u);
      sets.set(n, u);
    }
    return set(sets);
  };
  const at = ints.length ? pick(ints).name : null;
  if (at) {
    // 輪の中の書き換えと、括りの口で丸ごと受けた物の書き換え。
    src += `o${i} : n ?\n\tn > 0 : [\n\t\th${i}~\n\t\t${at} : h${i} ' ${at} + n\n\t] & (o${i} (n - 1))\n\th${i} ' ${at}\n\n`;
    src += `a${i} : n [~all] ? ([\n\tall~\n\t${at} : n + all ' ${at}\n] ' ${at}) , (all ' ${at}) , (h${i} ' ${at})\n`;
    h.loop = (n) => {
      let u = now().get(at);
      for (; n > 0; n--) u = (u ?? 0) + n;
      set(new Map([[at, u]]));
      return u;
    };
    // 口の名前が、撒いた欄と同じ。その欄の右辺は口を見て、ほかの行は、書いた欄の新しい値を見る。
    const to = pick(ints).name;
    src += `c${i} : ${at} ? [\n\th${i}~\n\t${to} : ${at} * 2 + (h${i} ' ${at})\n\t${at} : ${at} + 1\n]\n`;
    h.clash = (n) => {
      const u = (to === at ? n : n + 1) * 2 + (now().get(at) ?? 0);
      return set(new Map([[to, u], [at, (to === at ? u : n) + 1]]));
    };
    h.mouth = (n) => {
      const u = n + (now().get(at) ?? 0);
      set(new Map([[at, u]]));
      return [u, u, u];
    };
  }
  return { h, src };
}

function program() {
  const defs = [];
  const tops = new Map(shuffle(NAMES).slice(0, rnd(3)).map((n) => [n, small()]));
  for (let i = 0; i < 2 + rnd(3); i++) defs.push(define(`s${i}`, defs, tops));
  let src = LIB + [...tops].map(([n, v]) => `${n} : ${num(v)}\n`).join("") + defs.map((d) => d.src).join("");
  // 枝で分かれる物、並びに入れた物、口で受ける物。
  for (const d of defs) src += `w${d.name} : x ?\n\tx > 0 : ${d.name} x\n\t${d.name} (x + 1)\n\nl${d.name} : n ?\n\tn > 0 : [(${d.name} (n - 2)) (l${d.name} (n - 1))]\n\n`;
  // 同じ欄を、違う順に書いた物。
  for (const d of defs) src += `m${d.name} : x ? [\n${[...d.names].map((n) => [rnd(1000), n]).sort(([p], [q]) => p - q).map(([, n]) => `\t${n} : (${d.name} x) ' ${n}\n`).join("")}]\n`;
  src += NAMES.map((n) => `g${n} : [~o] ? o ' ${n}\n`).join("");
  const held = [0, 1].map((i) => holder(i, pick(defs), defs));
  src += held.map((h) => h.src).join("");
  const want = [];
  const say = (t, v) => ((src += `${t}\n`), want.push(show(v)));
  const get = (v, n) => (v.s.find(([m]) => m === n) || [n, null])[1];
  for (let i = 0; i < 24; i++) {
    if (rnd(3) === 0) {
      const { h } = pick(held);
      const [y, m] = [small(), pick(NAMES)];
      const k = rnd(10);
      if (k < 2) say(`e${h.name.slice(1)} ${num(y)}`, h.write(y));
      else if (k === 2) say(`(e${h.name.slice(1)} ${num(y)}) ' ${m}`, get(h.write(y), m));
      else if (k === 3) say(h.name, h.v);
      else if (k === 4) say(`${h.name} ' ${m}`, get(h.v, m));
      else if (k === 5 && h.loop) say(`o${h.name.slice(1)} ${y + 3}`, h.loop(y + 3));
      else if (k === 6 && h.mouth) say(`a${h.name.slice(1)} ${num(y)} ${h.name}`, h.mouth(y));
      else if (k === 7 && h.clash) say(`c${h.name.slice(1)} ${num(y)}`, h.clash(y));
      else if (k === 8) {
        src += `k${i} : ${h.name}\n`;
        h.copies.push([`k${i}`, h.v]);
      } else if (h.copies.length) {
        const [c, v] = pick(h.copies);
        say(c, v);
      } else say(`${h.name} == ${h.name}`, h.v);
      continue;
    }
    const d = pick(defs);
    const x = small();
    let [t, v] = [`(${d.name} ${num(x)})`, d.make(x)];
    if (rnd(4) === 0) [t, v] = [`(w${d.name} ${num(x)})`, d.make(x > 0 ? x : x + 1)];
    else if (rnd(4) === 0) {
      const at = rnd(4);
      [t, v] = [`((l${d.name} 4) ' ${at})`, d.make(4 - at - 2)];
    }
    const size = v.s.length;
    const n = pick(NAMES);
    const k = rnd(13);
    if (k < 2) say(t, v);
    else if (k === 2) say(`${t} ' ${n}`, get(v, n));
    else if (k === 3) say(`g${n} ${t}`, get(v, n));
    else if (k === 4) {
      const at = rnd(size + 2) - 1;
      say(`${t} ' ${at}`, at < 0 ? v.s[size - 1][1] : at < size ? v.s[at][1] : null);
    } else if (k === 5) say(`||${t}||`, size);
    else if (k === 6) {
      const a = rnd(size);
      const z = a + rnd(size - a);
      say(`${t} ' [${a} ~ ${z}]`, { s: v.s.slice(a, z + 1) });
    } else if (k === 7) {
      const y = rnd(2) ? x : small();
      say(`${t} == (${d.name} ${num(y)})`, same(v, d.make(y)) ? v : null);
    } else if (k === 12) {
      const o = rnd(4) ? d : pick(defs);
      const y = rnd(3) ? x : small();
      // 左が無いかもしれないと、`!==` の答えがどちらの辺にもなって、順の違う構造体の合流で断る。左が字面の数から作った物の時だけ使う。
      const [is, eq] = [same(v, o.make(y)), rnd(3) > 0 || !/^\(s\d (\d+|\(0 - \d+\))\)$/.test(t)];
      say(`${t} ${eq ? "==" : "!=="} (m${o.name} ${num(y)})`, is === eq ? v : null);
    } else if (k === 8 || k === 9) {
      // 括りの名前：順に依らず、同じ名前の欄。無ければ `!_`。`~all` は、渡した構造体そのもの。
      const own = NAMES.map((m) => [rnd(1000), m]).sort(([p], [q]) => p - q).map(([, m]) => m).slice(0, 1 + rnd(3));
      const m = pick(own);
      const [body, u] = pick([[m, get(v, m)], ["all", v], ["||all||", size], [`all ' ${n}`, get(v, n)]]);
      if (body === m && rnd(2)) say(`([${own.join(" ")}] ? ${m}) ${t}`, u);
      else say(`([${own.join(" ")} ~all] ? ${body}) ${t}`, u);
    } else if (k === 10 && d.ints && !t.startsWith("((l")) {
      // 撒けば、並べた値の位置で受ける。
      const all = v.s.map(([, u]) => u).filter((u) => u !== null);
      const at = rnd(3);
      say(`([q0 q1 q2] ? q${at}) ${t}~`, at < all.length ? all[at] : null);
    } else {
      // 並びから引いた構造体を撒く形は、読む段が断る（G7）。
      if (d.ints && !t.startsWith("((l")) say(`[${t}~ 9]`, [...v.s.map(([, u]) => u).filter((u) => u !== null), 9]);
      else say(`(${t} ' ${n} & 1) | 0`, get(v, n) === null ? 0 : 1);
    }
  }
  return { src, want: want.join("\n") + "\n" };
}

const jobs = Array.from({ length: Number(count) }, program);
let failed = 0;
for (const j of jobs) {
  try {
    j.asm = compile(j.src, target, { layer: Number(layer) }).asm;
  } catch (e) {
    process.exitCode = 1;
    if (++failed <= 2) console.log(`コンパイルできない：${e.reason ? e.message : e.stack.split("\n").slice(0, 8).join("\n")}\n${j.src}`);
  }
}
const ran = jobs.filter((j) => j.asm);
let bad = 0;
runAll(ran.map((j) => j.asm), target).forEach((r, i) => {
  const { src, want } = ran[i];
  if (r.out === want && r.code === "0") return;
  process.exitCode = 1;
  if (++bad > 3) return;
  const [w, o] = [want.split("\n"), r.out.split("\n")];
  const k = w.findIndex((x, n) => x !== o[n]);
  const rows = src.split("\n");
  console.log(`食い違い（${r.code}）\n${src.slice(LIB.length)}\n${rows[rows.length - w.length + k]}\n望む答え：${w[k]}\n出た答え：${o[k]}\n${r.err}`);
});
console.log(`種 ${seed0}・${target}・構造体：${ran.length} 本（1本に 24 行まで）のうち ${ran.length - bad} 本が一致、${bad} 本が食い違い、${failed} 本がコンパイルできない`);
