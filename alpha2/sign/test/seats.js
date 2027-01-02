/**
 * codegen.test.js が使う、口の多い関数のソース：手で選んだ物（⏎ が改行、⇥ が TAB）と、乱数の物。
 * 数・文字・文字列・数の並びの口を混ぜる。算術の数は浮動小数点のレジスタに、ほかは整数のレジスタに居るので、入り切らない口、入れ替えの輪、呼び出しを跨ぐ席、余りの計算を見る。
 */
import { dice } from "./common.js";

export const HAND = [
  // 呼び出しを跨いで残る数、左が無い事もある和
  "fib : n ?⏎⇥n < 2 : n⏎⇥(fib (n - 1)) + (fib (n - 2))⏎⏎fib 20⏎fib 1.5",
  // 口を入れ替える輪。数だけ、文字と混ぜて、並びと混ぜて
  "gcd : a b ?⏎⇥b = 0 : a⏎⇥gcd b (a % b)⏎⏎gcd 48 18⏎gcd 7.5 2.5",
  "turn : n a b c ?⏎⇥n > 0 : turn (n - 1) b c a⏎⇥a * 100 + b * 10 + c⏎⏎turn 4 1 2 3⏎turn 3 1 2 3⏎turn 2 0.5 2 3",
  "swap : n a x b y ?⏎⇥n > 0 : swap (n - 1) b y a x⏎⇥[a (x - y) b]⏎⏎swap 3 1 \\p 2 \\q⏎swap 2 1 \\p 2 \\q",
  "pass : n a xs b ys ?⏎⇥n > 0 : pass (n - 1) b ys (a + 0.5) xs⏎⇥[a xs~ b ys~]⏎⏎pass 3 1 [2 3] 4 [5 6 7]⏎pass 0 1 [2 3] 4 [5 6 7]",
  // 比べの答えは、変わらずに残る
  "most : a b ? a > b | b⏎least : a b ? a < b | b⏎mid : a x b ? a <= x <= b⏎most 1.5 2⏎most 2 1.5⏎least 1.5 2⏎mid 1 1.5 2⏎mid 1 2.5 2⏎near : a b ? (a - b) != (b - a)⏎near 3 1⏎near 1 1",
  "high : x c ? x > c⏎low : x c ? c > x⏎high 98 \\a⏎high 90 \\a⏎low 90 \\a⏎up : c x ? c + x⏎up \\a 2⏎up \\a 1.6⏎gap : a b ? a - b⏎gap \\d \\a",
  // 余り・割り算・ビットの前後に残る数
  "mix : a b c d ? (a % b) + (c % d) * (b % a) - a / b⏎mix 7 3 9 4⏎mix 7.5 2 9 2.5⏎mix 7 0 9 4⏎bits : a b c ? (a && b) + (b || c) - (a ;; c) + (a << 2) + (b >> 1)⏎bits 12 10 5⏎bits 12.4 9.6 5",
  "sign : a ? -a + ||a|| * 2⏎sign 3⏎sign (-3)⏎sign 0⏎sign (-2.5)",
  // 点と並びと構造体の欄
  "pair : a b ? [a b (a + b) (a * 0.1)]⏎pair 1 2⏎(pair 1 2) ' 3⏎one : a ? ||[a]~||⏎one 5⏎p : x c ? [⏎⇥a : x * 2⏎⇥b : c⏎⇥d : x - 1⏎]⏎p 1.5 \\k⏎(p 1.5 \\k) ' a⏎((p 1.5 \\k) ' d) + 1⏎k : 2.25⏎k⏎k + k",
  // 22 より多い口
  `far : n ${[..."abcdefghijklmopqrstuvwxy"].join(" ")} ?⏎⇥n > 0 : far (n - 1) ${[..."bcdefghijklmopqrstuvwxya"].join(" ")}⏎⇥a + b * 2 - c + d * x - y + (w % v)⏎⏎far 3 ${Array.from({ length: 24 }, (_, i) => i + 1).join(" ")}⏎far 25 ${Array.from({ length: 24 }, (_, i) => `${i}.5`).join(" ")}`,
].map((s) => s.split("⏎").join("\n").split("⇥").join("\t") + "\n");

/** 乱数の、口の多いプログラムを count 本。N は数、C は文字、S は文字列、L は数の並び。 */
export function seats(seed, count) {
  const rnd = dice(seed);
  const pick = (xs) => xs[rnd(xs.length)];
  const letter = () => pick([..."abcdefgh"]);
  const point = { N: () => pick([`${rnd(12)}`, `${rnd(40)}`, `${rnd(9)}.${pick(["5", "25", "125", "1", "75"])}`]), C: () => `\\${letter()}`, S: () => `\`${letter()}${letter()}${rnd(2) ? letter() : ""}\``, L: () => `[${point.N()} ${point.N()}${rnd(2) ? ` ${point.N()}` : ""}]` };
  const make = (t, d, mouths, made) => {
    const own = mouths.filter((m) => m[0] === t.toLowerCase());
    const near = () => (own.length && rnd(5) ? pick(own) : point[t]());
    if (d <= 0) return near();
    const go = (k, e = d - 1) => make(k, e, mouths, made);
    const callee = made.filter((f) => f.result === t);
    if (callee.length && rnd(4) === 0) { const f = pick(callee); return `(${f.name} ${f.types.map((k, i) => (i ? go(k, Math.min(d - 1, rnd(2))) : `${rnd(3)}`)).join(" ")})`; }
    if (t === "N")
      return pick([near, () => `(${go("N")} + ${go("N")})`, () => `(${go("N")} - ${go("N")})`, () => `(${go("N")} * ${pick(["2", "0.5", "3", "1.25"])})`, () => `(${go("N")} % ${go("N")})`, () => `(${go("N")} / ${pick(["4", "3", "0.5"])})`, () => `(${go("C")} - ${go("C")})`, () => `||${go("S")}||`, () => `(${go("L")} ' ${pick(["0", "1", "-1", "2"])})`, () => `((${go("N")} ${pick(["<", ">", "<=", ">=", "=", "!="])} ${go("N")}) | ${go("N")})`, () => `(0 - ${go("N")})`, () => `-(${go("N")})`, () => `||(${go("N")})||`, () => `(${go("C")} < ${go("C")} & ${go("N")})`, () => `(${go("N", 0)} <= ${go("N")} <= ${go("N", 0)})`])();
    if (t === "C") return pick([near, near, () => `(${go("C")} + ${pick(["1", "2"])})`, () => `(${go("S")} ' ${pick(["0", "1", "-1"])})`, () => `((${go("C")} ${pick(["<", ">="])} ${go("C")}) | ${go("C")})`, () => `((${go("N")} < ${go("N")} & ${go("C")}) | ${go("C")})`])();
    if (t === "S") return pick([near, near, () => `[${go("S")} ${go("C")}]`, () => `[${go("C")} ${go("S")}]`, () => `(${go("S")} ' 1~)`])();
    return pick([near, near, () => `[${go("N")} ${go("N")}]`, () => `[${go("L")} ${go("N")}]`, () => `[${go("N")} ${go("L")}]`, () => `(${go("L")} ' 1~)`])();
  };
  const program = () => {
    const made = [];
    const rows = [];
    for (let k = 0, wide = pick([3, 5, 8, 12, 14, 25]); k < 2 + rnd(2); k++) {
      const types = ["N", ...Array.from({ length: 1 + rnd(wide) }, () => pick("NNNNCCSL"))];
      const mouths = types.map((t, i) => `${t.toLowerCase()}${i}`);
      const f = { name: `f${k}`, types, result: pick("NNNNCSL") };
      const again = (d) => mouths.map((m, i) => (i === 0 ? "(n0 - 1)" : rnd(3) ? pick(mouths.slice(1).filter((x) => x[0] === m[0])) : make(types[i], d, mouths, made))).join(" ");
      const body = [`n0 < 1 : ${make(f.result, 2, mouths, made)}`];
      const more = (d) => (f.result === "N" ? `(${f.name} ${again(0)}) ${pick(["+", "-"])} ${make("N", d, mouths, made)}` : f.result === "C" ? make("C", d, mouths, made) : `[${make(f.result === "S" ? "C" : "N", d, mouths, made)} (${f.name} ${again(0)})~]`);
      if (rnd(3)) body.push(`${make("N", 1, mouths, made)} ${pick(["<", ">", "!="])} ${make("N", 1, mouths, made)} : ${f.name} ${again(1)}`);
      body.push(rnd(2) ? `${f.name} ${again(1)}` : more(2));
      rows.push(`${f.name} : ${mouths.join(" ")} ?\n${body.map((b) => `\t${b}\n`).join("")}`);
      made.push(f);
    }
    return `${rows.join("\n")}\n${made.flatMap((f) => [0, 1].map(() => `${f.name} ${f.types.map((t, i) => (i ? point[t]() : `${rnd(5)}`)).join(" ")}`)).join("\n")}\n`;
  };
  return Array.from({ length: count }, program);
}
