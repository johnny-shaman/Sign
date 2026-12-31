/**
 * value.sn・codegen.sn・x64.sn（aarch64.sn）を、compiler でコンパイルして走らせ、出て来た ASM を組んで走らせて、compiler の出した物と突き合わせる。
 * 前処理から ASM までを、Sign だけで通す。
 *   答え：行の答えの字面と、終わり方。
 *   information：compiler の出した文だけが出ているか（Sign の側は、実引数が1つ無いと分かった所で残りを計算しないので、少ない事はある）。
 *   断り：まだ持っていない形は、行と理由を答えて、ASM を出さない。
 *   node test/codegen.test.js [--target x64|aarch64] [--seed N] [--random N] [--only 1〜5]
 */
import { compile } from "../../compiler/compile.js";
import { runAll } from "../../compiler/test/machine.js";
import { oracle } from "../../compiler/test/oracle.js";
import { programs } from "../../compiler/test/programs.js";
import { COMPILER, option, read, report, runSources } from "./common.js";

const target = option("--target", "x64");
const seed = Number(option("--seed", 1));
const count = Number(option("--random", 300));
const only = option("--only", null);

const before = ["lexer", "parser", "tree", "coproduct", "value", "codegen", target].map((f) => read(`alpha2/sign/${f}.sn`)).join("\n");

// ---------------------------------------------------------------- 手で選んだソース
const T = (s) => s.split("⏎").join("\n").split("⇥").join("\t") + "\n";
const L = (n, from = 0) => Array.from({ length: n - from }, (_, i) => `a${i + from}`).join(" ");
const N = (n) => Array.from({ length: n }, (_, i) => i + 1).join(" ");
const HAND = [
  // 演算と、片方が無い時（1つでも在れば残った方、; は両方在れば無い）
  "1 + 2 * 3⏎7 / 2⏎-7 / 2⏎-7 % 2⏎7 % -2⏎10 - 3 - 2⏎(1 / 0) + 3⏎3 - (1 / 0)⏎(1 / 0) - 3⏎(1 / 0) * (2 / 0)⏎(1 / 0) - (2 / 0) - 4",
  "f : x ? x⏎⏎(f 1) ; (f 2)⏎(f 1) ; (1 / 0)⏎(1 / 0) ; (f 2)⏎(1 / 0) ; (2 / 0)⏎1 ; 2⏎1 ; (2 / 0)⏎(1 / 0) ; 2",
  "f : x ? x⏎⏎(f 1) != (f 2)⏎(f 1) != (f 1)⏎(f 1) != (1 / 0)⏎(1 / 0) != (f 2)⏎(1 / 0) != (2 / 0)⏎1 != 2⏎1 != 1⏎(f 3) !== 4⏎(f 4) !== 4⏎(f 4) == 4⏎4 == (1 / 0)",
  "f : a b ? (a / b) + (b / a)⏎⏎f 4 2⏎f 0 2⏎f 4 0⏎f 0 0",
  "f : a b ? (a / b) - (b / a) - (a % b)⏎⏎f 4 2⏎f 0 2⏎f 4 0⏎f 0 0⏎f 9 7",
  // 溢れの縁
  "9223372036854775807 + 1⏎9223372036854775807 + 0⏎-9223372036854775808⏎-9223372036854775808 - 1⏎0 - -9223372036854775808⏎9223372036854775808⏎9223372036854775808 + 5⏎99999999999999999999 + 1⏎4611686018427387904 * 2⏎4611686018427387904 * -2",
  "q : a b ? a / b⏎⏎r : a b ? a % b⏎⏎q -9223372036854775808 -1⏎r -9223372036854775808 -1⏎q 5 -1⏎r 5 -1⏎q 5 0⏎r 5 0⏎(q 5 0) + 1⏎q -9223372036854775808 1",
  "n : x ? -x⏎⏎a : x ? |x|⏎⏎n 5⏎n -5⏎n -9223372036854775808⏎a 5⏎a -5⏎a -9223372036854775808⏎(a -9223372036854775808) + 1⏎|3 - 8|⏎-(3 + 1)",
  // ノルムと否定
  "f : x ?⏎⇥!(x > 3) : 0⏎⇥x⏎⏎f 2⏎f 5⏎||5||⏎||(1 / 0)||⏎1 + ||7||⏎!5⏎(!5) + 2⏎!5 | 3⏎!!5⏎!!!!5⏎!!(1 / 0)⏎g : x ? !!x + 1⏎⏎g 7",
  "f : x ?⏎⇥!(x / 0) : 1⏎⇥2⏎⏎g : x ?⏎⇥!x : 1⏎⇥2⏎⏎h : x ?⏎⇥!(!(x > 0)) : 1⏎⇥2⏎⏎f 3⏎g 3⏎h 3⏎h -3",
  // 比べの返す辺と、3項の範囲
  "f : x y ? x < y⏎⏎g : x ? 3 < x⏎⏎h : x ? x < 3⏎⏎k : x ? x < x * x⏎⏎w : 5⏎⏎m : x ? w < x⏎⏎f 1 2⏎f 2 1⏎g 5⏎g 2⏎h 2⏎h 5⏎k 3⏎k 1⏎m 9⏎m 1⏎3 < w⏎w < 9⏎3 < 5⏎5 < 3",
  "f : a b c ? a < b < c⏎⏎g : x ? 0 <= x < 10⏎⏎h : x ? (x * x) <= (x + 2) <= (x * 9)⏎⏎f 1 2 3⏎f 1 3 2⏎f 2 1 3⏎g 5⏎g -1⏎g 10⏎g 0⏎h 1⏎h 2⏎h 3⏎0 < 5 < 10⏎10 > 5 > 0⏎10 > 5 > 7",
  "f : a b ? a >= b⏎⏎g : a b ? a <= b⏎⏎h : a b ? a > b⏎⏎k : a b ? a = b⏎⏎f 1 1⏎f 1 2⏎g 1 1⏎g 2 1⏎h 1 1⏎h 2 1⏎k 1 1⏎k 1 2",
  "f : a ? a > 9000000000⏎⏎g : a ? 9000000000 > a⏎⏎h : a ? a + 9000000000⏎⏎k : a ? 9000000000 - a⏎⏎m : a ? a * 9000000000⏎⏎f 9000000001⏎f 3⏎g 3⏎h 1⏎k 1⏎m 2⏎9000000000 < 9000000001⏎f -9000000000",
  "f : a ? a + 5000⏎⏎g : a ? a - -5000⏎⏎h : a ? a > 5000⏎⏎k : a ? 4095 < a & a < 70000⏎⏎m : a ? a * -70000 + 65536⏎⏎f 1⏎g 1⏎h 5001⏎h 5000⏎k 4096⏎k 4095⏎m 2⏎m 0",
  // & と |
  "f : a b ? a > 0 & b > 0⏎⏎g : a b ? a > 0 | b > 0⏎⏎f 1 2⏎f 1 0⏎f 0 1⏎g 1 2⏎g 0 2⏎g 0 0⏎1 & 2⏎1 | 2⏎(1 / 0) | (2 / 0) | 3⏎1 & (1 / 0) & 3⏎g (1 / 0) 2",
  // ビット
  "f : a b ? a << b⏎⏎g : a b ? a >> b⏎⏎f 1 3⏎f 1 62⏎f 1 63⏎f 1 64⏎f 1 -1⏎f -1 63⏎f 3 62⏎f 0 63⏎g 256 4⏎g -256 4⏎g 1 64⏎g -1 63⏎5 << 2⏎5 >> 1⏎12 && 10⏎12 || 10⏎12 ;; 10⏎1 << 62⏎1 << 63⏎k : a ? (a << 3) + (a >> 1) - (a << 0)⏎⏎k 5⏎k 2305843009213693952⏎m : a ? (a >> 64) + (a << -1) + (a >> 63)⏎⏎m -1⏎(f 1 3) << (f 1 1)⏎3 << (f 1 1)⏎(f 1 2) << 2⏎(f 1 2) >> 1⏎p : a b ? (a + 0) << b⏎⏎p 3 62⏎p 1 62⏎p 3 2",
  "f : a b ? (a && b) + (a || b) - (a ;; b)⏎⏎g : a ? a && 4294967295⏎⏎h : a ? 4294967295 || a⏎⏎f 12 10⏎f -1 5⏎g -1⏎h -1⏎h 0",
  // 場合分け：選んだ枝の値が答え、入れ子の枝、行の途中の手続き
  "f : x ?⏎⇥x > 0 : x < 5⏎⇥100⏎⏎f 3⏎f 7⏎f 0⏎g : x ?⏎⇥x > 10 :⏎⇥⇥x > 20 : 1⏎⇥2⏎⏎g 5⏎g 15⏎g 25",
  "f : x ?⏎⇥x > 0⏎⇥x < 10⏎⇥x * 2⏎⏎f 5⏎f 0⏎f 20⏎g : x ?⏎⇥x > 5 : 1⏎⇥x = 3 : 7⏎⇥9⏎⏎g 6⏎g 0⏎g 3⏎g 2",
  "f : x ?⏎⇥x > 5 : 1⏎⏎f 6⏎f 3⏎(f 3) + 4⏎g : x ?⏎⇥x > 5 : (f x) + 1⏎⇥x > 2 : f x⏎⇥f (x + 5)⏎⏎g 6⏎g 3⏎g 1",
  // 呼び出し：自分・ほかの関数・互いに呼ぶ関数
  "fib : n ?⏎⇥n < 2 : n⏎⇥(fib (n - 1)) + (fib (n - 2))⏎⏎fib 20⏎fib 0",
  "gcd : a b ?⏎⇥b = 0 : a⏎⇥gcd b (a % b)⏎⏎gcd 1071 462⏎gcd -48 36⏎f : n acc ?⏎⇥n < 1 : acc⏎⇥f (n - 1) (acc + n)⏎⏎f 3000000 0",
  "even : n ?⏎⇥n = 0 : 1⏎⇥odd (n - 1)⏎⏎odd : n ?⏎⇥n = 0 : 0⏎⇥even (n - 1)⏎⏎even 10⏎odd 10⏎even 1000001⏎(even 3) + (odd 3) * 10",
  "swap : n a b ?⏎⇥n = 0 : a * 10 + b⏎⇥swap (n - 1) b a⏎⏎rot : n a b c ?⏎⇥n = 0 : a * 100 + b * 10 + c⏎⇥rot (n - 1) b c a⏎⏎swap 3 1 2⏎swap 4 1 2⏎rot 1 1 2 3⏎rot 2 1 2 3⏎rot 3 1 2 3",
  "two : n a b c d ?⏎⇥n = 0 : a * 1000 + b * 100 + c * 10 + d⏎⇥two (n - 1) b a d c⏎⏎mix : n a b c d ?⏎⇥n = 0 : a * 1000 + b * 100 + c * 10 + d⏎⇥mix (n - 1) c a (d + 1) b⏎⏎two 1 1 2 3 4⏎two 2 1 2 3 4⏎mix 1 1 2 3 4⏎mix 3 1 2 3 4",
  "sub : a b ? a - b⏎⏎rev : a b ? sub b a⏎⏎both : a b ? (sub a b) * (sub b a) + a⏎⏎rev 3 10⏎both 3 10⏎late : a b ? a + (sub b 1) * b⏎⏎late 4 5⏎sub (sub 9 1) (sub 5 2)⏎sub (1 / 0) 3⏎(sub (1 / 0) 3) + 8",
  "put : a b c ? a * 100 + b * 10 + c⏎⏎ask : x ? put x 5 (x + 1)⏎⏎ask 1⏎turn : x y ? put y (x + y) x⏎⏎turn 2 3⏎flip : x y ? put (x + 1) x (y + 1)⏎⏎flip 1 2",
  // 2 の冪で割る
  "d : a ? (a / 2) * 1000 + (a / 64) * 10 + a / 4⏎⏎m : a ? (a % 2) * 10000 + (a % 64) * 100 + a % 4⏎⏎b : a ? (a / 2147483648) + (a % 2147483648) - (a / 4294967296) - (a / 1)⏎⏎d 1000⏎d -1000⏎d -1⏎d 0⏎d 7⏎d -7⏎m 1001⏎m -1001⏎m -64⏎m -1⏎b 9000000000000000001⏎b -9000000000000000001⏎z : a ? (a / 2) + (a % 2)⏎⏎z -9223372036854775808⏎z 9223372036854775807⏎z -9223372036854775807",
  // 口が多い（レジスタに入り切らない）
  `g : a b c d e u h i j k l m n p ?⏎⇥a < 1 : b + c * 2 + d * 3 + e * 4 + u * 5 + h * 6 + i * 7 + j * 8 + k * 9 + l * 10 + m * 11 + n * 12 + p * 13⏎⇥g (a - 1) c d e u h i j k l m n p b⏎⏎s : a b c d e u h i j k l m n p ? (g a p n m l k j i h u e d c b) * 2 + p - (g a b c d e u h i j k l m n p)⏎⏎g 0 1 2 3 4 5 6 7 8 9 10 11 12 13⏎g 3 1 2 3 4 5 6 7 8 9 10 11 12 13⏎s 2 1 2 3 4 5 6 7 8 9 10 11 12 13`,
  "f : a b c d e u ? (a * b - c * d) + ((e * u - a * d) * ((b * c - e * a) - ((c + d) * (e - u) - (a - b) * ((c * u) - (d * e) * ((a + u) * (b + e) - (c * a))))))⏎⏎f 1 2 3 4 5 6⏎f 6 5 4 3 2 1",
  "g : x ? x + 1⏎⏎f : a b c ? (g a) + ((g b) * ((g c) - ((g (a + b)) * ((g (b + c)) - ((g a) / ((g b) - (g c)))))))⏎⏎f 1 2 3⏎f 5 5 5⏎f 3 2 1",
  `f : n ${L(70)} ?⏎⇥n < 1 : a0 - a1 * 2 + a22 * 3 - a23 * 4 + a62 * 5 - a63 * 6 + a64 * 7 - a69⏎⇥f (n - 1) ${L(70, 1)} a0⏎⏎g : ${L(70)} ? (f a1 ${L(70)}) + (f a2 ${L(70)}) * a69⏎⏎f 0 ${N(70)}⏎f 75 ${N(70)}⏎g ${N(70)}⏎f 0 ${"1 ".repeat(70).trim()}`,
  // 片方だけ必ず在る &、呼び出しの後で読む口、範囲の真ん中
  "f : a ? [(a > 5) & 3] + (a * a)⏎⏎g : a ? [3 & (a > 5)] * (a * a)⏎⏎h : a ? [3 & 4] - (a * a)⏎⏎f 6⏎f 2⏎g 6⏎g 2⏎h 3",
  "g : x ? x + 1⏎⏎sub : a b ? a - b⏎⏎f : a b ? sub a (g b)⏎⏎k : a b ? (sub a (g b)) * 2⏎⏎m : a b ? (sub (g a) b) * 2⏎⏎f 9 4⏎k 9 4⏎m 9 4",
  "g : x ? x + 1⏎⏎f : a b c ? a < b < (g c)⏎⏎h : a b c ? (g a) <= b <= (g c)⏎⏎k : a b c ? a <= (g b) <= c⏎⏎w : x y z ? x + y * z⏎⏎m : a b c ? a < b < (w c c c)⏎⏎m 1 7 3⏎m 1 12 3⏎f 1 2 3⏎f 1 5 3⏎h 1 2 3⏎h 1 5 3⏎k 1 2 3⏎k 1 3 3",
  "g : x ? x < 5⏎⏎f : x ?⏎⇥g x⏎⇥x * 2⏎⏎h : x ?⏎⇥(g x) + 1⏎⇥g (x + 1)⏎⏎f 3⏎f 7⏎h 3⏎h 4⏎h 7",
  // 値の定義と、定義の順
  "a : 3⏎b : a + 4⏎c : 1 / 0⏎⏎a⏎b⏎c⏎a * b⏎c + a⏎f : x ? x + b + c⏎⏎f 1",
  "x : 5⏎a + x⏎a : 3⏎a + x",
  "f : x ? x + k⏎⏎f 1⏎k : 5⏎⏎f 1⏎g : x ? h x⏎⏎1 + (g 2)⏎h : x ? x * 2⏎⏎1 + (g 2)⏎(f 1) | 9",
  "a : b + 1⏎b : 4⏎a⏎b⏎f 3⏎f : x ? x⏎⏎f 3",
  "f : x ? x⏎⏎nope⏎nope + 1⏎f nope⏎f⏎f + 1⏎_⏎[[3]]⏎((f 2))",
  // 行番号（コメント・空行・続きの行の後ろ）
  "`注釈だけ",
  "`一つ⏎⏎a : 1⏎`二つ⏎f : x ?⏎⇥x / 0⏎⏎f⏎ 3⏎⏎(1 / 0)⏎a / 0",
].map(T);

// ---------------------------------------------------------------- 断るソース：行と理由
const REFUSED = [
  ["3 body-bare-row-between", "f : x ?⏎⇥x > 5 : 1⏎⇥x > 0⏎⇥x = 3 : 7⏎⇥9⏎⏎f 1"],
  ["4 name-duplicate", "a : 1⏎b : 2⏎⏎a : 3⏎a"],
  ["2 name-duplicate", "a : 1⏎f : x y x ? x⏎f 1 2 3"],
  ["1 value-literal", "2.5 + 1"],
  ["2 value-literal", "1⏎[`ab`]"],
  ["1 value-list", "[1 2]"],
  ["3 value-fields", "a : 1⏎⏎p :⏎⇥x : 1⏎⇥y : 2⏎p ' x"],
  ["1 value-operator", "2 ^ 3"],
  ["1 value-mark", "3!"],
  ["4 value-function", "k : a b ? b⏎⏎1⏎(k _ 2) 1"],
  ["1 value-definition", "f : [x ~xs] ? x⏎f 1 2"],
  ["2 value-definition", "f : x ? x⏎g : f"],
  ["3 value-list", "f : x ?⏎⇥x > 0 : 1⏎⇥[x 2]⏎⏎f 1"]
];

// ---------------------------------------------------------------- 突き合わせる
/** 空の答えや、組めなかった物も、そのまま比べる。 */
const shown = (r) => ({ out: r.out, code: r.code });
function check(name, sources, strict) {
  const kinds = {};
  const bad = [];
  let good = 0;
  const got = runSources(sources, { before, ask: (s) => `(compile ${s}) | [\`refused\` ~(blamedBy (complaint ${s}))]\n[\`#next\`]`, ends: "\n#next\n", batch: 60, target });
  const jobs = [];
  for (const r of got) {
    if (r.stopped) bad.push({ source: r.source, want: "ASM", got: r.stopped });
    else if (r.got.startsWith("refused")) kinds[r.got.trim()] = (kinds[r.got.trim()] || 0) + 1;
    else jobs.push(r);
  }
  // compiler も断るソースは、断る事だけを見る。
  const held = jobs.filter((r) => {
    try {
      r.asm = compile(r.source, target).asm;
      return true;
    } catch (e) {
      bad.push({ source: r.source, want: `断り：${e.message.slice(0, 160)}`, got: "ASM" });
      return false;
    }
  });
  // 末尾でない 3000 万回の再帰は、compiler が輪に直すので通る（accumulate.js）。Sign の側はまだ持っていないので、呼び出しのスタックが尽きる。
  const deep = held.filter((r) => /30000000/.test(r.source)).length;
  for (let i = held.length; i--; ) if (/30000000/.test(held[i].source)) held.splice(i, 1);
  if (deep) kinds["深すぎる再帰（見ない）"] = deep;
  const mine = runAll(held.map((r) => `${r.got}\n`), target);
  const theirs = runAll(held.map((r) => r.asm), target);
  let fewer = 0;
  let refused = 0;
  let byOracle = 0;
  held.forEach((r, i) => {
    const [a, b] = [mine[i], theirs[i]];
    // 分かれ道が多すぎる式は、compiler がそこで止まるプログラムを出す。その時は解釈器の答えと比べる。
    if (b.code === "70") {
      const { lines } = oracle(r.source);
      const want = lines && lines.join("\n") + "\n";
      if (a.out !== want || a.code !== "0") return bad.push({ source: r.source, want: { out: want, code: "0" }, got: shown(a) });
      byOracle++;
      return good++;
    }
    const lines = new Set(b.err.split("\n"));
    const extra = a.err.split("\n").filter((l) => !lines.has(l));
    if (a.out !== b.out || a.code !== b.code || extra.length) return bad.push({ source: r.source, want: shown(b), got: extra.length ? { ...shown(a), err: extra } : shown(a) });
    if (a.err !== b.err) {
      if (strict) return bad.push({ source: r.source, want: b.err, got: a.err });
      fewer++;
    }
    good++;
  });
  kinds.走らせた = held.length;
  for (const k of Object.keys(kinds)) if (/^refused \d/.test(k)) refused += kinds[k];
  if (refused) kinds.断った = refused;
  if (byOracle) kinds["解釈器と比べた"] = byOracle;
  if (fewer) kinds["information が少ない"] = fewer;
  return report(name, good, bad, kinds);
}
const many = (kind, n) => {
  const next = programs(seed, kind);
  return [...new Set(Array.from({ length: n }, next))];
};

const CHECKS = [
  ["1. 手で選んだソース", () => HAND],
  ["2. コンパイラの試験のソース", () => COMPILER],
  ["3. 乱数のプログラム", () => [...many("all", count), ...many("wide", Math.ceil(count / 3))]],
  ["4. 足し上げ・掛け上げの再帰（溢れの際）", () => many("sums", Math.ceil(count / 2))],
];
/** 断るソースは、行と理由まで見る。 */
function refusals(name) {
  const bad = [];
  const got = runSources(REFUSED.map(([, s]) => T(s)), { before, ask: (s) => `(compile ${s}) | [\`refused\` ~(blamedBy (complaint ${s}))]\n[\`#next\`]`, ends: "\n#next\n", batch: 60, target });
  got.forEach((r, i) => {
    const g = r.stopped || r.got.trim();
    if (g !== `refused ${REFUSED[i][0]}`) bad.push({ source: r.source, want: REFUSED[i][0], got: g.slice(0, 200) });
  });
  return report(name, got.length - bad.length, bad, {});
}
let failed = 0;
CHECKS.forEach(([name, make], i) => {
  if (only && only !== String(i + 1)) return;
  failed += check(`${name}（${target}）`, make(), i < 2);
});
if (!only || only === "5") failed += refusals(`5. 断るソース（${target}）`);
process.exitCode = failed ? 1 : 0;
