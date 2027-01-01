/**
 * codegen.test.js が使う、構造体のソース：手で選んだ物と断る物（⏎ が改行、⇥ が TAB）、乱数の物。
 * 乱数の物は、欄の計算（前の欄、0 で割って無くなる欄、並び、文字列、文字、中の構造体）と、終わりに撒く土台を混ぜて作り、
 * 名前・番号・括りの口で引く、数える、比べる、並びへ撒く、末尾の輪で渡す、を当てる。
 */
import { dice } from "./common.js";

const T = (s) => s.split("⏎").join("\n").split("⇥").join("\t") + "\n";
const Z = "z : n ?⏎⇥n > 100 : z (n - 1)⏎⇥n - 100⏎⏎";
const P = "p :⏎⇥a : 1⏎⇥b : 2⏎⏎";

export const HAND = [
  // トップレベルの構造体：名前・番号・鍵の文字列で引く、数える、書く、写す
  `${P}p ' a⏎p ' b⏎(p ' a) + (p ' b)⏎p⏎||p||⏎p ' 0⏎p ' 1⏎p ' -1⏎p ' 5⏎p ' zz`,
  "p :⏎⇥a : 1 / 0⏎⇥b : 2⏎⏎p⏎||p||⏎p ' a⏎p ' 0⏎(p ' a) + 7",
  "p :⏎⇥s : `hi`⏎⇥c : \\x⏎⇥xs : 1 2 3⏎⇥q : [⏎⇥⇥a : 1⏎⇥⇥b : `yo`⏎⇥]⏎⏎p⏎p ' q⏎(p ' q) ' b⏎(p ' xs) ' 1⏎p ' s",
  `${P}a @ p⏎(\`a\`) @ p⏎k : \`b\`⏎p ' (k)⏎i : 1⏎p ' (i)⏎p ' \`a\`⏎q : p⏎q⏎q ' b⏎f : x ? x ' b⏎f q⏎f p`,
  "p :⏎⇥a : b + 1⏎⇥b : 5⏎⇥c : (3 < 2)⏎⏎p⏎p ' a⏎(p ' c) + 1⏎e : [b : 1 / 0]⏎e⏎||e||⏎e ' b⏎[e~ 3]",
  "m :⏎⇥greet :⏎⇥⇥hello : `hello,`⏎⇥⇥welcome : `welcome,`⏎⇥world : ` world`⏎⏎m ' greet ' hello⏎(m ' greet) ' welcome⏎m",
  "p :⏎⇥a : 1⏎⏎inc : x ? x + 1⏎q :⏎⇥b : inc (p ' a)⏎⇥c : p⏎⏎q⏎q ' c ' a⏎(q ' c) == p⏎p | p⏎!p⏎p & 5",
  // 関数の中で作る構造体。欄は、書いた順に依らずに引ける。名前だけの行は、口
  "f : a b ? [⏎⇥x : a⏎⇥y : b⏎]⏎⏎f 1 2⏎f 1⏎f (1 / 0) 2⏎(f (1 / 0) 2) ' x⏎f `ab` \\c⏎(f 3 4) ' y",
  "f : x ? [⏎⇥a : b + 1⏎⇥b : x⏎⇥c : 100 / b⏎]⏎⏎f 1⏎f 0⏎(f 7) ' c⏎g : x y ? [⏎⇥x⏎⇥y⏎]⏎g 1 2⏎(g 1 2) ' y⏎||g 1 2||",
  "f : x ? [⏎⇥a : x⏎⇥7 8⏎⇥b : 2⏎]⏎f 1⏎m : [x y ~rest] ? [⏎⇥x⏎⇥y⏎⇥n : ||rest||⏎]⏎m [1 2 3 4 5]⏎m [7 8]",
  "f : x ? [⏎⇥a : x⏎⇥c : \\z⏎⇥e : [⏎⇥⇥u : 1⏎⇥⇥v : a + 1⏎⇥]⏎]⏎f 2⏎((f 2) ' e) ' v⏎(f 2) == (f 2)⏎(f 2) == (f 3)",
  "b : n ?⏎⇥n > 0 : [n (b (n - 1))]⏎⏎f : x ? [⏎⇥l : b x⏎⇥m : b (x - 2)⏎⇥n : ||l||⏎]⏎f 4⏎f 2⏎f 0⏎(f 5) ' l⏎(f 1) ' m",
  "f : x ? [⏎⇥a : (x > 0 & 1 | 2)⏎⇥b : (x > 1 & a | a + 1)⏎⇥c : a + b⏎]⏎f 0⏎f 1⏎f 2",
  "a : x ? [⏎⇥p : x⏎⇥q : (x > 1 & [⏎⇥⇥r : x⏎⇥])⏎]⏎a 1⏎a 2⏎(a 1) == (a 1)⏎(a 1) == (a 2)⏎(a 2) == (a 2)⏎(a 1) ' q⏎((a 1) ' q) ' r⏎((a 2) ' q) ' r",
  "f : a b c d e g h i j k l ? [⏎⇥p : a + l⏎⇥q : [⏎⇥⇥r : b + k⏎⇥⇥s : p + r⏎⇥]⏎⇥t : c + d + e + g + h + i + j⏎]⏎f 1 2 3 4 5 6 7 8 9 10 11",
  // 立った比べが返す辺：欄は、口より後に値になる。欄どうしは並ぶ
  "f : x y ? [⏎⇥b : y⏎⇥a : x + 1⏎⇥q : a <= b⏎⇥r : b >= a⏎⇥s : x < a⏎⇥t : a > x⏎⇥u : [⏎⇥⇥c : a + 3⏎⇥⇥d : a < c⏎⇥⇥g : c > a⏎⇥]⏎]⏎f 3 5⏎h : x ? [⏎⇥a : x⏎⇥b : a < 5⏎⇥c : 5 > a⏎⇥d : x < a⏎]⏎h 3⏎h 8",
  "k : 9⏎p :⏎⇥a : 3⏎⇥b : a < k⏎⇥c : k > a⏎⇥f : x ? x > a⏎⇥g : x ? a < x⏎⏎p ' b⏎p ' c⏎(p ' f) 5⏎(p ' g) 5",
  // 関数の欄
  "o :⏎⇥sq : x ? x * x⏎⇥n : 3⏎⏎(o ' sq) 5⏎o ' sq 5⏎o ' n⏎(o ' sq) (o ' n)⏎shop :⏎⇥total : n ? n * base⏎⇥base : 120⏎⏎(shop ' total) 3⏎1 + (shop ' total) 2",
  "fs :⏎⇥a : x ? x + 1⏎⇥b : x ? x * 2⏎⏎ap : o x ? (o ' a) ((o ' b) x)⏎ap fs 5⏎s :⏎⇥fact : n ?⏎⇥⇥n < 2 : 1⏎⇥⇥n * (fact (n - 1))⏎⏎(s ' fact) 5",
  "a : [say] ? say 21⏎b : [say ~rest] ? say 21⏎c : [~rest] ? (rest ' say) 21⏎m :⏎⇥other : 5⏎⇥say : x ? x * 2⏎⏎a m⏎b m⏎c m",
  // 括りの口は、同じ名前の欄を受ける。`~r` は、渡した構造体そのもの
  "p :⏎⇥b : 2⏎⇥a : 1⏎⇥c : 7 8⏎⏎h1 : [a b] ? a * 10 + b⏎h2 : [a ~r] ? r⏎h3 : [a ~r] ? ||r||⏎h4 : [~r] ? r⏎h5 : [c] ? c⏎h6 : [a zz] ? zz⏎h1 p⏎h2 p⏎h3 p⏎h4 p⏎h5 p⏎h6 p",
  "w : [n acc] ?⏎⇥n = 0 : acc⏎⇥w [⏎⇥⇥acc : acc + n⏎⇥⇥n : n - 1⏎⇥]⏎⏎w [⏎⇥n : 10⏎⇥acc : 0⏎]⏎w [⏎⇥acc : 0⏎⇥n : 100000⏎]",
  // 末尾の輪で渡す、積み上げる
  "lp : p n ?⏎⇥n = 0 : p⏎⇥lp [⏎⇥⇥a : (p ' a) + n⏎⇥⇥b : (p ' a) * 2 % 1000⏎⇥] (n - 1)⏎⏎lp [⏎⇥a : 0⏎⇥b : 0⏎] 10⏎lp [⏎⇥a : 0⏎⇥b : 0⏎] 300000",
  "mk : n ?⏎⇥n < 2 : [⏎⇥⇥v : n⏎⇥⇥t : `leaf`⏎⇥]⏎⇥up (mk (n - 1)) n⏎⏎up : q n ? [⏎⇥v : (q ' v) + n⏎⇥t : [(q ' t) \\!]⏎]⏎⏎mk 1⏎mk 5⏎(mk 9) ' t",
  "d : a b ? (a ' x - b ' x) * (a ' x - b ' x) + (a ' y - b ' y) * (a ' y - b ' y)⏎p : x y ? [⏎⇥x⏎⇥y⏎]⏎d (p 1 2) (p 4 6)",
  // 枝：形は同じで、在る欄が違う。無い構造体
  `${Z}m : x ?⏎⇥x > 0 : [⏎⇥⇥a : 1⏎⇥⇥b : x⏎⇥]⏎⇥[⏎⇥⇥a : 1 / 0⏎⇥⇥b : 5⏎⇥]⏎⏎m (z 200)⏎m 3⏎(m (z 95)) ' a⏎f : x ?⏎⇥x > 3 : [a : x]⏎⏎f 5⏎f 1⏎||f 1||⏎||f 5||⏎(f 1) ' a⏎(f 1) == (f 1)⏎f (z 104)`,
  // 比べる：順に依らず、同じ名前の欄どうし。両方に解が無い欄は同じ
  "c : n ? [⏎⇥a : 10 / n⏎⇥b : 1⏎]⏎(c 0) == (c 0)⏎(c 0) == (c 5)⏎(c 2) == (c 2)⏎(c 2) !== (c 5)⏎(c 2) !== (c 2)⏎p :⏎⇥x : 3⏎⇥y : 4⏎⏎q :⏎⇥y : 4⏎⇥x : 3⏎⏎p == q⏎q == p⏎p ' 0⏎q ' 0",
  "c : n ? [⏎⇥a : 10 / n⏎⇥l : (n > 1 & 1 2 3)⏎⇥q : [⏎⇥⇥z : n⏎⇥⇥t : (n > 2 & `abc` | `abd`)⏎⇥]⏎]⏎(c 0) == (c 0)⏎(c 1) == (c 2)⏎(c 2) == (c 2)⏎(c 3) !== (c 2)⏎(c 3) !== (c 3)⏎(c 2) == (c 3)⏎c 3",
  "c : a b ? [⏎⇥x : a⏎⇥y : b⏎]⏎d : a b ? [⏎⇥y : a⏎⇥x : b⏎]⏎(c 1 2) !== (d 1 2)⏎(c 1 2) !== (d 2 1)⏎(c 1 2) == (d 2 1)⏎(d 1 2) == (c 1 2)",
  // 撒く：終わりに撒けば新しく作る。並びへ撒けば、在る欄だけ
  `${P}f : x ? [⏎⇥b : 10 / x⏎⇥p~⏎]⏎f 2⏎f 0⏎(f 2) ' b⏎(f 2) ' a⏎(f 0) ' b⏎||f 0||⏎[p~ 9]⏎sum : [x ~xs] ?⏎⇥!xs : x⏎⇥x + (sum xs)⏎⏎sum p~`,
  "p :⏎⇥a : 1⏎⇥b : 2⏎⇥c : 3⏎⏎f : x ? [⏎⇥b : x⏎⇥p~⏎]⏎g : x ? [⏎⇥d : x⏎⇥b : x⏎⇥p~⏎]⏎h : q ? [⏎⇥z : 0⏎⇥q~⏎]⏎f 9⏎g 9⏎h p⏎h (g 7)⏎(h (g 7)) ' z",
  "p :⏎⇥x : 1⏎⇥s : `ab`⏎⇥l : 7 8 9⏎⏎up : q n ? [⏎⇥x : n⏎⇥q~⏎]⏎up p 5⏎(up p 5) ' l⏎up (up p 5) 6",
  "one : x ? [a : x]⏎[(one 3)~ 4]⏎two : x ? [⏎⇥a : x⏎⇥b : x * 2⏎]⏎g : x ? [⏎⇥e : [⏎⇥⇥k : x⏎⇥⇥(two x)~⏎⇥]⏎⇥b : 3⏎⇥(two x)~⏎]⏎g 2⏎[(two 4)~ 9]⏎[0 (two 4)~]",
  "mk : x ?⏎⇥x > 0 : [⏎⇥⇥a : x⏎⇥⇥b : x * 2⏎⇥]⏎⇥[⏎⇥⇥a : 0⏎⇥⇥b : x⏎⇥]⏎⏎f : x ? [⏎⇥c : 7⏎⇥(mk x)~⏎]⏎f 1⏎f 0⏎[(mk 3)~ 9]",
  // 撒いた構造体の欄は、ほかの欄の右辺からは見えない。同じ名前は、外の名前
  `a : 100⏎${P}r :⏎⇥c : a + 1⏎⇥p~⏎⏎r⏎f : a ? [⏎⇥c : a + 1⏎⇥p~⏎]⏎f 50⏎g : x ? [⏎⇥b : x⏎⇥c : b + x⏎⇥e : [⏎⇥⇥d : a + b⏎⇥]⏎⇥p~⏎]⏎g 50`,
  `${P}r :⏎⇥f : a ? a + 1⏎⇥p~⏎⏎(r ' f) 1⏎r ' b`,
];

/** まだ持っていない形。行と理由まで見る。 */
export const REFUSED = [
  // 始めに撒くのは書き換え。並べて2つ撒く形は、書き方が違う
  ["5 value-fields", `${P}h : x ? [⏎⇥p~⏎⇥b : x⏎]⏎h 7`],
  ["5 value-fields", `${P}p~ [b : 5]~`],
  // 書いた欄の間に撒く形、同じ欄を持つ構造体を2つ撒く形、撒いた欄を関数の欄から見る形
  ["5 value-fields", `${P}[⏎⇥c : 1⏎⇥p~⏎⇥b : 5⏎]`],
  ["8 value-fields", `${P}q :⏎⇥b : 3⏎⏎r :⏎⇥c : 9⏎⇥p~⏎⇥q~⏎⏎r`],
  ["5 value-fields", `${P}r :⏎⇥f : x ? x + a⏎⇥p~⏎⏎(r ' f) 1`],
  // 無いかもしれない土台は、欄ごと無くなる
  ["4 value-fields", "mk : x ?⏎⇥x > 0 : [a : x]⏎⏎f : x ? [⏎⇥c : 7⏎⇥(mk x)~⏎]⏎f 1"],
  // 口を覚える関数の欄、関数を持つ構造体の書き方、無いかもしれない構造体から引いた関数
  ["2 value-definition", "mk : k ? [⏎⇥add : x ? x + k⏎⇥k⏎]⏎((mk 5) ' add) 3"],
  ["5 value-function", "o :⏎⇥sq : x ? x * x⏎⇥n : 3⏎⏎o"],
  ["7 value-function", "fs :⏎⇥a : x ? x + 1⏎⏎pick : n ?⏎⇥n > 0 : fs⏎⏎((pick 0) ' a) 5"],
  // 走らせるまで決まらない番号、構造体の並び
  ["5 value-fields", `${P}f : n ? p ' (n)⏎f 0`],
  ["5 value-list", `${P}[p p]`],
  ["2 name-cycle", "p :⏎⇥a : b + 1⏎⇥b : a + 1⏎⏎p"],
];

// ---------------------------------------------------------------- 乱数のソース
const NAMES = ["p", "q", "r", "t", "u", "v"];
const LIB = T(`${Z}b : n ?⏎⇥n > 0 : [n (b (n - 1))]⏎⏎shout : s ? s \`!\`⏎`);

/** 乱数の構造体のプログラムを n 本。real なら、小数の欄も混ぜる。 */
export function structs(seed, n, real) {
  const rnd = dice(seed);
  const pick = (xs) => xs[rnd(xs.length)];
  const small = () => rnd(7) - 3;
  const shuffle = (xs) => xs.map((x) => [rnd(1000), x]).sort(([a], [b]) => a - b).map(([, x]) => x);
  // 半分ほどは、コンパイルの時には値の分からない数にする。
  const num = (v) => (rnd(3) ? (v > 0 ? `(0 - (z ${100 - v}))` : `(z ${100 + v})`) : v < 0 ? `(0 - ${-v})` : `${v}`);
  const field = (defs, before) => {
    const [k, j] = [2 + rnd(20), small()];
    const ints = before.filter((f) => f.kind === "int");
    return pick([
      [`x + ${k}`, "int"],
      [`${k} / x`, "int"],
      [`${k} / (x - ${j < 0 ? `(0 - ${-j})` : j})`, "int"],
      [`x > ${Math.abs(j)}`, "int"],
      ["b x", "list"],
      ["`ab`", "text"],
      ["(shout `c`)", "text"],
      ["(x > 0 & \\a)", "char"],
      ...(real ? [["1.5 / x", "int"]] : []),
      ...(ints.length ? [[`${pick(ints).name} + 1`, "int"], [`${pick(ints).name} + 1`, "int"]] : []),
      ...defs.map((d) => [`${d.name} x`, "struct"]),
    ]);
  };
  const define = (name, defs) => {
    const rows = [];
    for (const n of shuffle(NAMES).slice(0, 1 + rnd(4))) {
      const [src, kind] = field(defs, rows);
      rows.push({ name: n, src: `${n} : ${src}`, kind });
    }
    const seats = shuffle(rows);
    // 終わりに撒く土台は2つまで。同じ欄を持つ土台どうしは、重ねない。
    const taken = new Set();
    for (const d of defs) {
      if (seats.filter((r) => r.base).length > 1 || !rnd(2) || [...d.kinds.keys()].some((n) => taken.has(n))) continue;
      for (const n of d.kinds.keys()) taken.add(n);
      seats.push({ base: d, src: `(${d.name} x)~` });
    }
    const kinds = new Map();
    for (const r of seats)
      if (!r.base) kinds.set(r.name, r.kind);
      else for (const [n, k] of r.base.kinds) if (!rows.some((o) => o.name === n)) kinds.set(n, k);
    return { name, kinds, src: `${name} : x ? [\n${seats.map((r) => `\t${r.src}\n`).join("")}]\n` };
  };
  const program = () => {
    const defs = [];
    for (let i = 0; i < 2 + rnd(2); i++) defs.push(define(`s${i}`, defs));
    let src = LIB + defs.map((d) => d.src).join("");
    defs.forEach((d, i) => {
      // 枝で分かれる物、同じ欄を違う順に書いた物、末尾の輪で渡す物、値の定義
      src += `w${d.name} : x ?\n\tx > 0 : ${d.name} x\n\t${d.name} (x + 1)\n\n`;
      src += `h${d.name} : n ? [\n${shuffle([...d.kinds.keys()]).map((n) => `\t${n} : (${d.name} n) ' ${n}\n`).join("")}]\n`;
      src += `l${d.name} : o n ?\n\tn > 0 : l${d.name} (${d.name} n) (n - 1)\n\to\n\n`;
      src += `k${i} : ${d.name} ${num(small())}\n`;
    });
    for (const n of NAMES) src += `g${n} : [~o] ? o ' ${n}\n`;
    for (let i = 0; i < 12; i++) {
      const at = rnd(defs.length);
      const d = defs[at];
      const [x, n, own] = [small(), pick(NAMES), shuffle(NAMES).slice(0, 1 + rnd(3))];
      const t = pick([`(${d.name} ${num(x)})`, `(w${d.name} ${num(x)})`, `k${at}`, `(l${d.name} (${d.name} ${num(x)}) ${rnd(4)})`]);
      const plain = [...d.kinds.values()].every((k) => k === "int");
      const y = num(rnd(2) ? x : small());
      const first = d.kinds.keys().next().value;
      src += pick([
        `${t}\n`,
        `${t}\n`,
        `${t} ' ${n}\n`,
        `g${n} ${t}\n`,
        `${t} ' ${rnd(d.kinds.size + 2) - 1}\n`,
        `||${t}||\n`,
        `${t} == (${d.name} ${y})\n`,
        `${t} ${pick(["==", "==", "!=="])} (h${d.name} ${y})\n`,
        `m${i} : [${own.join(" ")}] ? ${pick(own)}\nm${i} ${t}\n`,
        `m${i} : [${own.join(" ")} ~all] ? ${pick(["all", "||all||", `all ' ${n}`, own[0]])}\nm${i} ${t}\n`,
        plain ? `[${t}~ 9]\n` : `(${t} ' ${n} & 1) | 0\n`,
        `(${t} ' ${first}) == (${t} ' ${first})\n`,
      ]);
    }
    return src;
  };
  return Array.from({ length: n }, program);
}
