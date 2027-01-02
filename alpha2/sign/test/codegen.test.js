/**
 * value.sn・codegen.sn・x64.sn（aarch64.sn）を、compiler でコンパイルして走らせ、出て来た ASM を組んで走らせて、compiler の出した物と突き合わせる。
 * 前処理から ASM までを、Sign だけで通す。
 *   答え：行の答えの字面と、終わり方。
 *   information：compiler の出した文だけが出ているか（Sign の側は、実引数が1つ無いと分かった所で残りを計算しないので、少ない事はある）。
 *   断り：まだ持っていない形は、行と理由を答えて、ASM を出さない。
 * 1〜7 と 12 は整数だけの層（layer0.sn）、8〜11 と 13 と 15 と 18 と 20 は、プレフィックスの無い数が浮動小数点の層（layer4.sn）。12 と 13 は構造体、14 と 15 はその書き換え（structs.js）、16 と 17 は並びの並び（nested.js）、18 は口の多い関数（seats.js）、19 と 20 は小さな関数（opens.js）。19 は整数だけの層。
 *   node test/codegen.test.js [--target x64|aarch64] [--seed N] [--random N] [--only 1〜20]
 */
import { compile } from "../../compiler/compile.js";
import { runAll } from "../../compiler/test/machine.js";
import { oracle } from "../../compiler/test/oracle.js";
import { programs } from "../../compiler/test/programs.js";
import { adrift, COMPILER, option, read, report, runSources } from "./common.js";
import { HAND as NESTED, nests, REFUSED as UNNESTED } from "./nested.js";
import { HAND as OPENED, opens } from "./opens.js";
import { HAND as SEATED, seats } from "./seats.js";
import { HAND as SHAPES, REFUSED as UNSHAPED, rewrites, structs } from "./structs.js";

const target = option("--target", "x64");
const seed = Number(option("--seed", 1));
const count = Number(option("--random", 300));
const only = option("--only", null);

const before = (layer) => ["lexer", "parser", "tree", "tables", "coproduct", "real", `layer${layer}`, "value", "kind", "struct", "open", "codegen", target].map((f) => read(`alpha2/sign/${f}.sn`)).join("\n");

// ---------------------------------------------------------------- 手で選んだソース
const T = (s) => s.split("⏎").join("\n").split("⇥").join("\t") + "\n";
const L = (n, from = 0) => Array.from({ length: n - from }, (_, i) => `a${i + from}`).join(" ");
const N = (n) => Array.from({ length: n }, (_, i) => i + 1).join(" ");
const HAND = [
  // 関数を渡す $f と、渡された物への適用 @f x
  "inc : x ? x + 1⏎dbl : x ? x * 2⏎ap : f x ? @f x⏎ap $inc 5⏎ap $dbl 5⏎ap [$inc] 5⏎h : $inc⏎ap h 5⏎@h 7⏎ap $inc 5 6",
  "inc : x ? x + 1⏎dbl : x ? x * 2⏎ap : f x ? @f x⏎pick : n ? n > 0 & $inc⏎ap (pick 1) 5⏎ap (pick 0) 5⏎(ap (pick 0) 5) + 1",
  "inc : x ? x + 1⏎dbl : x ? x * 2⏎ap : f x ? @f x⏎map : f [x ~xs] ? (@f x) (map f xs)⏎map $inc 1 2 3⏎map $dbl [4 5]",
  "up : c ? c - \\a + \\A⏎each : f [c ~cs] ? (@f c) (each f cs)⏎each $up `hello`⏎len : xs ? ||xs||⏎ap : f xs ? @f xs⏎ap $len `abc`⏎ap $len [1 2 3 4]",
  "v : 3⏎h : x ? x + v⏎g : $h⏎@g 5⏎a : g ? @g 1⏎b : x ? a $c⏎c : x ? x + 1⏎b 3",
  "twice : f x ? @f (@f x)⏎q : x ? 100 / x⏎twice $q 5⏎twice $q 0⏎(twice $q 0) | 7⏎fib : f n ?⏎⇥n < 2 : n⏎⇥(@f (n - 1)) + (@f (n - 2))⏎⏎id : n ? n⏎fib $id 10",
  "add : a b ? a + b⏎fold : f a [x ~xs] ? fold f (@f a x) xs | a⏎fold $add 0 1 2 3 4",
  "dig : c ? \\0 <= c <= \\9⏎run : f s p ?⏎⇥@f (s ' (p)) : run f s (p + 1)⏎⇥p⏎⏎run $dig `123ab` 0⏎run $dig `ab` 0",
  // 文字の居る計算は、片方が無ければ答えも無い。左が無くても、右の知らせは出る
  "f : a b ? (a < \\b) + (1 / b)⏎⏎g : a b ? (1 / b) + a⏎⏎h : a b ? (a < \\b) - (b % b)⏎⏎f \\a 1⏎f \\c 1⏎f \\c 0⏎f \\a 0⏎g \\a 1⏎g \\a 0⏎h \\a 2⏎h \\c 0",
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
  "k + 1⏎k : 5⏎a + x⏎a : 3⏎x : a * 2⏎a + x⏎y : z / 0⏎1⏎z : 9⏎y + 2",
  "g : x ? h x⏎⏎1 + (g 2)⏎h : x ? x * w⏎⏎w : 2 + v⏎v : f 7⏎f : x ?⏎⇥x < 1 : u⏎⇥f (x - 1)⏎⏎u : 40",
  // 並びは同じ階に積む。括りの中で、渡した物の解が無くて残った関数は `!_`
  "xs : 1 2⏎ys : 3 4⏎[1 [2 3]]⏎xs 9 ys⏎||xs ys||⏎xs ys 5⏎0 xs⏎xs~ ys~⏎z : xs ys⏎||z||⏎z ' 2⏎len : [~t] ? ||t||⏎⏎len xs ys⏎s : `ab`⏎s `cd` s⏎||s s||⏎s \\c",
  "f : a b ? a + b⏎⏎[(f 1 (2 / 0))~ 3]⏎p : f 1 (2 / 0)⏎p~ 3⏎q : x ? (f 1 (x / 0))~ x 7⏎⏎q 5",
  "s ' 1⏎t⏎||t||⏎s : `abc`⏎t : [s~ s~]⏎n : [m 4]⏎n ' 1~⏎m : [1 2 3]⏎[n m]",
  "y : n ?⏎⇥n > 0 : y (n / 0)⏎⏎g : n ? [(y n) 2]⏎⏎g 3",
  "f : x ? x⏎⏎nope⏎nope + 1⏎f nope⏎f⏎f + 1⏎_⏎[[3]]⏎((f 2))",
  // 同じ名前の2つ目の定義：上の行と、上で書いた関数と、2つ目の右辺は、前の定義を見る
  "x : 5⏎x⏎x : 6⏎x", "x : 5⏎⏎f : n ? n + x⏎⏎f 1⏎x : 6⏎f 1⏎x", "rate : 100⏎rate : rate + 8⏎rate : rate * 2⏎rate", "k + 1⏎k : 5⏎k : 7⏎k",
  "fare : d ? d * 20⏎⏎fare 3⏎fare : d ? (fare d) + 100⏎⏎fare 3⏎fare : d ?⏎⇥d < 1 : 0⏎⇥(fare (d - 1)) + 1⏎⏎fare 2", "x : 2⏎⏎f : x ? x * 10⏎⏎x : 3⏎f x⏎g : y ? y + x⏎⏎x : 4⏎g x",
  // 演算子の定義：右辺はいつもの演算子、結合の強さは表のまま、両側・左・右の欠けた形、比べと論理、2つ目の定義
  "[+] : a b ? (a + b) % 7⏎⏎5 + 4 + 6⏎([+ 2]) 6⏎[6 +] 3⏎10 * 2 + 3⏎f : x ? x + x * 3⏎⏎f 5", "[-] : a b ? b - a⏎⏎10 - 3⏎([- 3]) 10⏎-4 - 1⏎1 - 2 - 3",
  "area : w h ? w + h⏎⏎area 3 4⏎[+] : a b ? a * b⏎⏎[+] : a b ? (a + b) - 1⏎⏎area 3 4⏎3 + 4", "[<] : a b ? b - a⏎⏎3 < 10⏎[<] : a b ? a * b⏎⏎3 < 10⏎3 <= 10",
  "[|] : a b ? a * 100 + b⏎⏎3 | 4⏎(1 / 0) | 4⏎3 & 4 | 5", "[%] : a b ?⏎⇥b < 1 : a⏎⇥(a % b) + 1⏎⏎7 % 3⏎7 % 0⏎(7 % 3) * 10", "[+] : a b ? a * 10 + b⏎⏎add : c d ? c + d + 1⏎⏎add 2 3⏎xs : 3 4⏎||xs|| + (xs ' 1)",
  // 文字：足し引き・比べ・終わりの外
  "\\a + 1⏎(\\a - \\b)⏎(\\a + 9223372036854775807)⏎(\\a + 2000000)⏎(\\a - 200)⏎\\a < \\b⏎\\b < \\a⏎0u3042⏎0u110000⏎0uD800⏎0u41 = \\A⏎\\あ⏎`あいう`⏎f : c ? c + 1⏎⏎g : c d ? c - d⏎⏎f \\a⏎f (f \\a)⏎g \\z \\a⏎f 0u10FFFF⏎f 0uD7FF⏎(g \\z \\a) * 2",
  // 引く・切り出す：前から、後ろから、外れ、向きの逆
  "s : `abcde`⏎n : [1 2 3 4 5]⏎⏎s⏎n⏎s ' 1⏎n ' 2⏎n ' 1~⏎s ' 1~⏎s ' ~1⏎n ' ~2⏎s ' (0 - 1)⏎n ' (0 - 2)~⏎n ' (0 - 9)⏎s ' 5⏎s ' 5~⏎s ' [1 ~ 3]⏎n ' [3 ~ 1]⏎n ' [1 ~ 9]⏎n ' [9 ~ 1]⏎n ' [2 ~ 2]⏎n ' [0 ~ (1 / 0)]⏎s ' (1 / 0)⏎s ' (1 / 0)~⏎s ' 9223372036854775807⏎s ' 9223372036854775807~⏎n ' (0 - 9223372036854775807)⏎n ' 0 + 1⏎n ' 5 + 1",
  "at : xs i ? xs ' (i)⏎⏎from : xs i ? xs ' (i)~⏎⏎cut : xs i j ? xs ' [i ~ j]⏎⏎at `abc` 2⏎at `abc` 3⏎at `abc` -3⏎at `abc` -4⏎from [1 2 3] 1⏎from [1 2 3] 3⏎from [1 2 3] -1⏎from [1 2 3] -4⏎cut `abcdef` 1 3⏎cut `abcdef` 3 1⏎cut `abcdef` 4 99⏎cut `abcdef` 99 4⏎cut `abcdef` -3 -1⏎cut [1 2 3 4] -1 0⏎cut [1 2 3 4] 2 2⏎at (cut [1 2 3 4] 1 2) 1",
  // 並べる：点・器を撒く・無い物・1つだけ・空
  "s : `abc`⏎n : [1 2 3]⏎⏎[s~ \\d]⏎[n 4]⏎[n n]⏎[0 n 4]⏎[1 (1 / 0) 3]⏎[(1 / 0)]⏎[(1 / 0) (2 / 0)]⏎[(s ' 9~)~ \\x s]⏎[(n ' 9~)~ (n ' 7~)]⏎||[1 (1 / 0)]||⏎||s||⏎||[n n 7]||⏎||(n ' 9~)||⏎[s ' 0  s]⏎`a \\ b`",
  "z : n ?⏎⇥n > 100 : n⏎⏎x : [1 2 3]⏎y : [x~ (z 5)]⏎w : [(z 101) x~ (z 7) (z 102)]⏎v : `ab`⏎u : [v~ v~ \\-]⏎⏎y⏎w⏎u⏎||w||⏎w ' 0⏎u ' ~1⏎[w y]⏎y == x⏎y == w",
  // 器どうしの == ・ !== ・ != ・ | ・ & ・ ;
  "f : x y ? x !== y⏎⏎g : x ? `ab` !== x⏎⏎h : x ? x !== `ab`⏎⏎k : x y ? x == y⏎⏎w : x y ? x != y⏎⏎s : `ab`⏎⏎f `ab` `cd`⏎g `cd`⏎h `cd`⏎g `ab`⏎`xy` !== s⏎s !== `xy`⏎k `ab` `ab`⏎k `ab` `abc`⏎k `ab` `ac`⏎f 1 2⏎f 1 1⏎w 1 2⏎w 1 1⏎f \\a \\b⏎w \\a \\b⏎w `ab` `cd`⏎(s ' 9~) != s⏎s != (s ' 9~)⏎s !== (s ' 9~)⏎(s ' 9~) !== s⏎(s ' 7~) !== (s ' 8~)⏎[`ab` !== s] | `zz`⏎[(`abc` !== s)~ \\z]⏎||(`abc` !== s)||⏎[1 2 3] !== [1 2 4]⏎\\a !== `a`⏎`a` == \\a⏎(s ' 1~) == \\b",
  "n : [1 2 3]⏎⏎n ; (1 / 0)⏎(1 / 0) ; n⏎n ; n⏎(n ' 7~) | n⏎(n ' 7) | 5⏎n & 5⏎5 & n⏎(n ' 7) & 5⏎n | 5⏎(n ' 9~) | 5⏎!(n ' 7)⏎!!(n ' 1)⏎pick : a b c ?⏎⇥a > 0 : b⏎⇥a = 0 : c⏎⇥[b c]⏎⏎pick 1 `x` `yz`⏎pick 0 `x` `yz`⏎pick -1 `x` `yz`⏎pick -1 [1 2] 3",
  // 型：文字と数の差は、相手の型が後で決まっても同じ
  "id : x ? x⏎⏎rev : [x ~xs] ? [(rev xs)~ x]⏎⏎head : xs ? xs ' 0⏎⏎s : `987`⏎⏎(id \\a) - \\A⏎((id s) ' 1) - \\0⏎((rev s) ' 0) - \\0⏎(head (rev s)) - (head s)⏎(head [(rev s)~ \\a]) - \\0⏎head [(rev [1 2])~ 7]⏎rev (rev s)⏎(rev (rev s)) == s⏎(id (rev s)) ' 1",
  // 器の !== と != 。!= は、要素が1つずつになった時だけ、その要素を比べる
  "k : a ? [1 10 10 0 10] ' [4 ~ (a)]⏎⏎j : a ? [1 7 5 0 7] ' [(a) ~ 4]⏎⏎s : a ? `abcb` ' [(a) ~ 3]⏎⏎rev : [x ~xs] ? [(rev xs)~ x]⏎⏎(k 4) !== (j 4)⏎(k 4) !== [1 2]⏎[1 2] !== (k 4)⏎(j 3) !== [2 1]⏎(rev [1 2]) !== (j 3)⏎(j 3) !== (rev [1 2])⏎(j 3) !== (j 3)⏎(k (0 - 9)) !== (j 3)⏎(j 3) !== (k (0 - 9))⏎(s 3) !== (s 1)⏎⏎(k 4) != (j 4)⏎(j 4) != (k 4)⏎(j 4) != (j 4)⏎(j 4) != (j 3)⏎(j 3) != (j 2)⏎(j (1 / 0)) != (k 4)⏎(k 4) != (j (1 / 0))⏎(s 3) != (s 0)⏎(s 3) != (s 1)⏎(rev `a`) != (s 3)⏎(rev `a`) != `a`⏎[((j 4) != (k 4))~ 8]⏎||(j 4) != (k 4)||",
  // 括りの口：頭と残り、入れ子、末尾の輪、並べて返す再帰
  "rev : [x ~xs] ? [(rev xs)~ x]⏎⏎sum : [x ~xs] a ?⏎⇥!xs : a + x⏎⇥sum xs (a + x)⏎⏎twice : [x ~xs] ? [(x * 2) (twice xs)]⏎⏎big : k [x ~xs] ?⏎⇥x > k : [x (big k xs)]⏎⇥big k xs⏎⏎three : [a b ~c] d ? [c d b a]⏎⏎rev [1 2 3 4 5]⏎rev `hello`⏎rev [7]⏎sum [1 2 3 4] 0⏎twice [1 2 3]⏎big 3 [1 5 2 6 3 7]⏎big 9 [1 5 2 6 3 7]⏎three [1 2 3 4] 9⏎three [1 2] 9⏎three [1 2 3] 9",
  "last : [c ~cs] ?⏎⇥!cs : c⏎⇥last cs⏎⏎find : c i xs ?⏎⇥xs ' (i) = c : i⏎⇥i < ||xs|| : find c (i + 1) xs⏎⏎split : c i xs ?⏎⇥i >= ||xs|| : xs⏎⇥xs ' (i) = c : xs ' [0 ~ (i - 1)]⏎⇥split c (i + 1) xs⏎⏎tag : c xs ? [c xs~ c]⏎⏎last `hello`⏎last [1 2 3]⏎find \\c 0 `abcabc`⏎find \\z 0 `abcabc`⏎split \\  0 `hello world`⏎split \\x 0 `hello world`⏎tag \\| `abc`⏎tag 0 [1 2]⏎`abc` ' (find \\b 0 `abc`)~⏎||(tag 0 [1 2])||",
  "g : p q ? [p `x` q]⏎⏎h : [x ~zs] a ? [x zs a]⏎⏎m : [x ~zs] a ? [x (m zs (zs ' 2))]⏎⏎n : [x ~zs] a xs ? [x (n zs (a + 1) [64 0 7])~ a]⏎⏎s : `abc`⏎⏎g \\a (s ' 9)⏎g (s ' 9) \\a⏎h `ab` (s ' 9)⏎h `ab` (s ' 1)⏎m `abcd` \\c⏎n [1 2 3] 4 [2 3]⏎e : [x ~xs] ? [(x + 1000) xs]⏎⏎e 1 2 3⏎e (1 / 0) 1 2⏎e [[1 2] 3]",
  // 器のスタック：輪で溜まる物を片付ける、引数に作った器が答えの頭になる、呼び出しを跨いで残す
  "range : a b ?⏎⇥a > b : 0 > 1⏎⇥[a (range (a + 1) b)]⏎⏎sum : i a xs ?⏎⇥i < ||xs|| : sum (i + 1) (a + (xs ' (i))) xs⏎⇥a⏎⏎acc : n xs ?⏎⇥n < 1 : xs⏎⇥acc (n - 1) [xs n]⏎⏎roll : n xs ?⏎⇥n < 1 : xs⏎⇥roll (n - 1) [(xs ' 1~)~ (xs ' 0)]⏎⏎two : n xs ys ?⏎⇥n < 1 : [xs ys]⏎⇥two (n - 1) [ys n] xs⏎⏎sum 0 0 (range 1 100000)⏎sum 0 0 (acc 3000 [1 2])⏎roll 200000 [1 2 3 4 5 6 7]⏎two 7 [1 2] [3]⏎sum 0 0 (two 2000 [1 2] [3])⏎[(range 1 3)~ (range 5 4)~ (acc 2 [9])]⏎sum 0 (sum 0 0 (range 1 9)) (range 1 (sum 0 0 [1 2]))⏎range 5 4⏎sum 0 0 (range 5 4)⏎(range 1 50) ' [9 ~ 3]⏎||(range 1 50)||",
  "f : n s ?⏎⇥n < 1 : s⏎⇥[s~ (g n s)]⏎⏎g : n s ? f (n - 1) [`a` (s ' 0)]⏎⏎up : n ?⏎⇥n < 10 : [(\\0 + n)]⏎⇥[(up (n / 10))~ (\\0 + n % 10)]⏎⏎join : [x ~xs] ?⏎⇥!xs : up x⏎⇥[(up x)~ \\, (join xs)]⏎⏎f 2 `xy`⏎||f 300000 `xy`||⏎up 1234567⏎join [10 200 3000]⏎(up 987) == `987`⏎((up 987) ' ~1) - \\0",
  "p : a b c ? [c b a]⏎⏎q : xs ?⏎⇥||xs|| > 40 : xs⏎⇥q [(p xs [0] xs)~ (xs ' [2 ~ 0])]⏎⏎r : n xs ys ?⏎⇥n < 1 : ys⏎⇥n % 3 = 0 : r (n - 1) ys [(xs ' 1~)~ n]⏎⇥r (n - 1) [xs (ys ' [0 ~ 1])] (xs ' [2 ~ 0])⏎⏎p [1 2] [3] [4 5]⏎q [1 2 3]⏎r 9 [1 2 3 4] [5 6 7]⏎r 8 [1 2 3 4] [5 6 7]⏎r 300 [1 2 3 4] [5 6 7]",
  // 口が多い、器と数が混ざる（組で席を使う）
  "g : a xs b ys c zs d ? [a xs b ys c zs d]⏎⏎s : a xs b ys c zs d ?⏎⇥a > 0 : s (a - 1) ys c zs b xs (d + 1)⏎⇥[(g a xs b ys c zs d)~ ||(g d zs c ys b xs a)||]⏎⏎s 0 [1 2] 3 [4 5] 6 [7 8 9] 10⏎s 1 [1 2] 3 [4 5] 6 [7 8 9] 10⏎s 5 [1 2] 3 [4 5] 6 [7 8 9] 10",
  // 器の尻：呼び出しの後で読む器の口、比べの左に作った器、引く器、書き足す関数の中の | と、番地で返る関数
  "rev : [x ~xs] ? [(rev xs)~ x]⏎⏎g : n ? n * 2⏎⏎a : xs k ? xs !== (rev k)⏎⏎b : x ? [x 2] !== (rev [1 3])⏎⏎c : x ? (rev [x 2]) !== (rev [1 3])⏎⏎d : xs n ? (rev xs) ' ((g n) - (g 1))⏎⏎o : xs ? [0 ((xs ' 1~) | [7 8])~ 9]⏎⏎v : xs ? xs ' 1~⏎⏎w : xs ? [1 (v xs)]⏎⏎a [1 2 3] [1 2 3]⏎a [1 2 3] [3 2 1]⏎b 1⏎b 3⏎c 1⏎c 3⏎d [5 6 7 8] 2⏎d [5 6 7 8] 5⏎o [1 2 3]⏎o [1]⏎w [5 6 7]⏎w [5]",
  // 途中の型：いつも無い関数が並びの中に居る時、互いに呼ぶ2つの関数
  "z : n ?⏎⇥n > 0 : z (n - 1)⏎⏎g : n ? [(z n) \\b]⏎⏎f : n ? (g n) - \\a⏎⏎f 3⏎g 3⏎z 3⏎p : n ?⏎⇥n < 1 : 5⏎⇥(q (n - 1)) - \\a⏎⏎q : n ?⏎⇥n < 1 : \\b⏎⇥(p (n - 1)) & \\c⏎⏎q 3⏎p 3⏎p 2⏎q 2",
  // いつも無い要素、型の違う ==、文字の番号の外
  "[1 nope 2]⏎[(nope + (1 / 0)) 2]⏎1 == \\a⏎[1 2] == `ab`⏎(1 / 0) == \\a⏎k : x y ? x == y⏎⏎k 1 \\a⏎k (1 / 0) \\a⏎f : c ? c + 1⏎⏎f 0uD7FF⏎f 0uD7FE",
  // 行番号（コメント・空行・続きの行の後ろ）
  "`注釈だけ",
  "`一つ⏎⏎a : 1⏎`二つ⏎f : x ?⏎⇥x / 0⏎⏎f⏎ 3⏎⏎(1 / 0)⏎a / 0",
  // いつも両方在る `;` は、いつも無い。型にも残らない
  ...SHAPES,
  ...NESTED,
  "g : a ? \\d - (a ; a)⏎⏎h : a ? 1 + (\\b ; a)⏎⏎k : a ? (\\b ; \\c)⏎⏎p : a ? (a ; 3)⏎⏎g \\b⏎h \\b⏎\\d - (k 1)⏎(k 1) + 1⏎(k 1) == \\b⏎p 1⏎(p 2) | 9⏎\\d - (`ab` ; `c`)⏎\\d - (\\b ; 1)⏎[(1 2 ; 3 4)~ 5]⏎(1 2 ; 3 4)⏎((\\b ; \\c) | \\a) - 1",
].map(T);

// ---------------------------------------------------------------- 浮動小数点の在る層
const REAL = [
  // 字面と計算
  "7 / 2⏎0.1 + 0.2⏎-2.5 * 2⏎1.5⏎0.0⏎-0.0⏎00012.50⏎9007199254740993⏎123456789012345678901234567890⏎0.1000000000000000055511151231257827⏎100000000000000000000 / 3⏎1 / 3 * 3⏎10 - 2.5 - 2.5⏎2 * 3.5 + 1",
  "f : x ? x⏎⏎(f 7) % 2.5⏎(f -7) % 2⏎(f 7) % 0⏎(f 7) / 0⏎(f 5.5) % (f -2)⏎-9 % 5⏎(f 1) / 3⏎(f 1000000) * 1000000 * 1000000 * 1000000⏎(f 99999999999999999999) % 7⏎(f 1) / 0.0⏎(f 1) / -0.0⏎((f 1) / 0) + 2.5⏎2.5 - ((f 1) / 0)⏎-(f 2.5)⏎|f -2.5|⏎-((f 1) / 0)⏎1 / -(f 4)",
  // ビットの演算と桁のずらしは、両方が在る時だけ、四捨五入して整数で
  "f : x ? x⏎⏎(f 2.5) << 1⏎(f 1) << (f 62)⏎(f 1) << (f 63)⏎(f 1) << (f 64)⏎(f -1) >> (f 70)⏎(f 1.5) >> (f 0.4)⏎((f 1) / 0) << 3⏎2.5 << 1⏎1 << 63⏎7 && 2.6⏎!!2.5⏎!!0⏎2.4 ;; 1⏎99999999999999999999 && 1⏎(1 / 0) || 2.5⏎2.5 || (1 / 0)⏎-3 >> 1⏎1 << 64⏎(f 6.5) && (f 3.5)⏎(f -2.5) || (f 0.5)⏎(f 3) << 63⏎(f 99999999999999999999) >> 1⏎(f 1) << (f 99999999999999999999)",
  // 無限大と NaN。比べは != だけが立つ
  "f : x ? x⏎⏎g : b n ?⏎⇥n < 1 : b⏎⇥g (b * b) (n - 1)⏎⏎i : g 100000000000000000000 5⏎n : i - i⏎i⏎-i⏎|-i|⏎n⏎n = n⏎n != 3⏎n == n⏎n !== n⏎n < 3⏎3 > n⏎3 <= n⏎n >= 3⏎i * 0⏎i > 1000⏎1 / i⏎i % 3⏎3 % i⏎!!i⏎[n 1] == [n 1]⏎[n 1] !== [n 1]⏎[(f 0) 1] == [((f -1) * 0) 1]⏎(f 0) == ((f -1) * 0)⏎[0 1] == [0 1]⏎[0.5 1] != [0.5 1]",
  // 文字と混ざる所：足し引きは、数の方を整数にして文字に。ほかは、文字を数にして
  "f : x ? x⏎⏎-(f \\a)⏎|f \\a|⏎!!(f \\a)⏎(f \\a) || 1⏎(f \\a) / 2⏎(f \\a) + (f \\b)⏎(f \\a) << 1⏎(f \\a) + 99999999999999999999⏎(f \\a) + (1 / 0)⏎(f \\a) % 2.5⏎(f \\a) * (1 / 0)⏎(f \\a) + 9223372036854775000⏎(f \\a) + 0.5⏎(f \\a) - 0.5⏎(f \\a) + -0.5⏎(f 200) - (f \\a)⏎(f 5) - (f \\a)⏎(f \\z) - (f \\a)⏎\\a + 1.5⏎98.6 + \\a⏎\\a * 2.5",
  "f : x ? x⏎⏎(f 1) < (f 2.5) < (f 3)⏎(f \\a) < (f \\b) < (f 99.5)⏎(f 96.5) < (f \\a) < (f 97.5)⏎(f \\a) == (f \\a)⏎(f 1) != (f 1.5)⏎(f 1) !== (f 1)⏎(f \\a) < (f 97)⏎(f \\a) <= (f 97)⏎(f 97) >= (f \\a)⏎(f 97) = (f \\a)⏎(f 97.5) > (f \\a)⏎\\a == 97⏎\\a = 97⏎\\a < 98.5⏎98.5 > \\a",
  "0.1 < 0.2⏎0.3 < 0.2⏎-1 < -2⏎-2 < -1⏎-0.0 = 0⏎1 == 1.0⏎-0.5 < 0⏎0 < -0.5⏎-0.5 < 0.5⏎0.25 <= 0.25 < 0.5⏎f : x ? 0.5 < x⏎⏎g : x ? x = 0.1 + 0.2⏎⏎f 0.6⏎f 0.5⏎g 0.3⏎g 0.30000000000000004⏎h : x ? -1.5 <= x < 1.5⏎⏎h -1.5⏎h 1.5⏎h -2",
  // 番号と長さ
  "xs : 5 6 7⏎f : x ? x⏎⏎xs ' 1.5⏎xs ' (f 0.5)⏎xs ' (f 0.4)⏎xs ' (f -0.5)⏎xs ' ((f 1) / 0)⏎||xs|| / 2⏎||5||⏎||(1 / 0)|| - 0.5⏎xs ' [(f 0.6) ~ (f 1.6)]⏎xs ' 99999999999999999999⏎xs ' (f 99999999999999999999)⏎xs ' -1⏎xs ' -0.4⏎xs ' 1~⏎xs ' (f 1.4)~⏎[1.5 2.5 xs]⏎[0.5 (f 1.5)]⏎xs !== [5 6 7.5]⏎xs == [5 6 7]⏎[(f 1.5) 2] != [(f 2.5) 2]⏎`abc` ' (f 1.2)⏎`abc` ' (||xs|| - 1)⏎(f 5) ' 0⏎(f 5) ' (f 0.2)",
  // 呼び出し、再帰、並び、渡す関数、値の定義
  "fib : n ?⏎⇥n < 2 : n⏎⇥(fib (n - 1)) + (fib (n - 2))⏎⏎fib 20⏎sum : [x ~xs] a ?⏎⇥!xs : a + x⏎⇥sum xs (a + x)⏎⏎sum [0.1 0.2 0.3] 0⏎newton : x n ?⏎⇥n < 1 : x⏎⇥newton ((x + 2 / x) / 2) (n - 1)⏎⏎newton 1 6⏎ap : f x ? @f x⏎half : x ? x / 2⏎ap $half 5⏎pi : 3.14159⏎area : r ? pi * r * r⏎⏎area 2⏎map : f [x ~xs] ? (@f x) (map f xs)⏎map $half 1 2 3",
  "up : n ?⏎⇥n < 10 : [(\\0 + n)]⏎⇥[(up ((n - n % 10) / 10))~ (\\0 + n % 10)]⏎⏎up 1234567⏎gcd : a b ?⏎⇥b = 0 : a⏎⇥gcd b (a % b)⏎⏎gcd 1071 462⏎mid : a b c d ? (a % b) + (c % d) * (b % d) - (a % c)⏎⏎mid 17.5 5 9 4⏎mid 17 5 9 0⏎both : x ? (x % 3) < (x % 5)⏎⏎both 4⏎both 9",
  `g : a b c d e u h i j k l m n p ?⏎⇥a < 1 : b + c * 2 + d * 3 + e * 4 + u * 5 + h * 6 + i * 7 + j * 8 + k * 9 + l % 10 + m / 11 + n * 12 + p * 13⏎⇥g (a - 1) c d e u h i j k l m n p b⏎⏎s : a b c d e u h i j k l m n p ? (g a p n m l k j i h u e d c b) / 2 + p - (g a b c d e u h i j k l m n p)⏎⏎g 0 1 2 3 4 5 6 7 8 9 10 11 12 13⏎g 3 1 2 3 4 5.5 6 7 8 9 10 11 12 13⏎s 2 1 2 3 4 5 6 7 8 9.25 10 11 12 13⏎w : a b c d e u h i j k l m n p ? (a < n) + (p = 13) + (m && p) + (n << 1) + (p % m) - (h > n) + (-n) + |m|⏎⏎w 1 2 3 4 5 6 7 8 9 10 11 12 12.5 13`,
].map(T);

// ---------------------------------------------------------------- 途中の物を片付けるか：置き場を小さくして走らせる
/** 器のスタックは 16 MB と 8 MB だけ（2本は、呼ぶ時に役が入れ替わる）、64 バイト溜まったら片付ける。片付け忘れは、足りなくなって止まる。片付けすぎは、答えが化ける。 */
const SMALL = { VESSEL_BYTES: 1 << 24, SPARE_BYTES: 1 << 23, ROOM_BYTES: 64 };
const TIDY = [
  // 行と、値の定義
  "range : a b ?⏎⇥a > b : 0 > 1⏎⇥[a (range (a + 1) b)]⏎⏎tail : xs ? xs ' 1~⏎⏎||(range 1 100000)||⏎||(range 1 100001)||⏎||(range 1 100002)||⏎||(range 1 100003)||⏎||(range 1 100004)||⏎||(range 1 100005)||⏎||(range 1 100006)||⏎||(range 1 100007)||⏎||(range 1 100008)||⏎||(range 1 100009)||⏎||(range 1 100010)||⏎||(range 1 100011)||⏎||(range 1 100012)||⏎||(range 1 100013)||⏎d0 : [(tail (range 1 100000))~ 0]⏎d1 : [(tail (range 1 100001))~ 1]⏎d2 : [(tail (range 1 100002))~ 2]⏎d3 : [(tail (range 1 100003))~ 3]⏎d4 : [(tail (range 1 100004))~ 4]⏎d5 : [(tail (range 1 100005))~ 5]⏎d6 : [(tail (range 1 100006))~ 6]⏎d7 : [(tail (range 1 100007))~ 7]⏎d8 : [(tail (range 1 100008))~ 8]⏎d9 : [(tail (range 1 100009))~ 9]⏎d10 : [(tail (range 1 100010))~ 10]⏎d11 : [(tail (range 1 100011))~ 11]⏎d12 : [(tail (range 1 100012))~ 12]⏎d13 : [(tail (range 1 100013))~ 13]⏎d3 ' 7⏎||d13||",
  // 末尾の輪が、器の口を2つ・3つ持つ
  "range : a b ?⏎⇥a > b : 0 > 1⏎⇥[a (range (a + 1) b)]⏎⏎two : n xs ys ?⏎⇥n < 1 : [xs ys]⏎⇥two (n - 1) [ys n] xs⏎⏎three : n xs a ys zs ?⏎⇥n < 1 : [xs a ys a zs]⏎⇥three (n - 1) [n ys] (a + n) [zs n] xs⏎⏎keep : n xs ys ?⏎⇥n < 1 : [xs ys]⏎⇥keep (n - 1) xs [n (ys ' 1~)]⏎⏎two 7 [1 2] [3]⏎three 6 [1 2] 0 [3] [4 5]⏎keep 1000000 [1 2 3] [4 5 6]⏎sum : i a xs ?⏎⇥i < ||xs|| : sum (i + 1) (a + (xs ' (i))) xs⏎⇥a⏎⏎sum 0 0 (two 1000 [1 2] [3])",
  // 途中の物を置く関数を、末尾で呼ぶだけの関数。向きを逆にした切り出し
  "range : a b ?⏎⇥a > b : 0 > 1⏎⇥[a (range (a + 1) b)]⏎⏎many : n ? ||(range 1 n)||⏎⏎also : n ? many n⏎⏎times : k a ?⏎⇥k < 1 : a⏎⇥times (k - 1) (a + (also 100000))⏎⏎back : xs ? ||(xs ' [(||xs|| - 1) ~ 0])||⏎⏎turns : k a xs ?⏎⇥k < 1 : a⏎⇥turns (k - 1) (a + (back xs)) xs⏎⏎times 14 0⏎turns 14 0 (range 1 100000)",
].map(T);

// ---------------------------------------------------------------- 断るソース：行と理由
/** 整数の層で断ってはいけないソース。 */
const SHAPED = new Set([...[...SHAPES, ...NESTED].map(T), ...OPENED]);
const REFUSED = [
  ["4 value-join", "inc : x ? x + 1⏎dbl : x ? x * 2⏎ap : f x ? @f x⏎pick : n ?⏎⇥n > 0 : $inc⏎⇥$dbl⏎⏎ap (pick 1) 5"],
  ["3 value-function", "inc : x ? x + 1⏎dbl : x ? x * 2⏎ap : f x ? @f x⏎ap 3 5"],
  ["4 value-list", "inc : x ? x + 1⏎dbl : x ? x * 2⏎ap : f x ? @f x⏎g : f ? f 5⏎g $inc"],
  ["2 value-function", "inc : x ? x + 1⏎$inc"],
  ["2 value-operator", "inc : x ? x + 1⏎$inc + 1"],
  ["2 value-function", "add : a b ? a + b⏎ap : f x ? @f x⏎ap $add 5"],
  ["1 value-mark", "$3"],
  ["3 body-bare-row-between", "f : x ?⏎⇥x > 5 : 1⏎⇥x > 0⏎⇥x = 3 : 7⏎⇥9⏎⏎f 1"],
  ["1 name-cycle", "a : b + 1⏎b : a + 1⏎a"],
  ["1 name-cycle", "x : x⏎x"],
  ["4 name-cycle", "f : x ? v⏎⏎1⏎v : f 1⏎v"],
  ["2 value-function", "inc : x ? x + 1⏎k : x ? inc⏎k 1 5"],
  ["3 value-function", "add : a b ? a + b⏎k : x ?⏎⇥x > 0 : add x⏎⇥x⏎⏎k 1 5"],
  ["2 value-function", "inc : x ? x + 1⏎q : x ? [inc ; (1 / x)]⏎q 1"],
  ["1 value-function", "i : x ? _⏎i 1 5"],
  ["2 name-duplicate", "a : 1⏎f : x y x ? x⏎f 1 2 3"],
  ["1 value-literal", "2.5 + 1"],
  ["1 value-list", "[\\a \\b]"],
  ["3 value-list", "s : `ab`⏎⏎[s 1]"],
  // 文字を並べただけの器は、書き方が決まるまで断る（README の「文字を並べただけの行」）
  ["3 value-list", "f : xs ? xs⏎⏎f [\\a \\b]"],
  ["5 value-list", "h : x ? x > 5 & \\c⏎⏎g : x ? [\\a (h x)]⏎⏎g 9"],
  ["1 value-list", "[\\c [\\a \\b]]"],
  ["2 value-operator", "1⏎[1 2] + 3"],
  ["1 value-join", "f : x ?⏎⇥x > 0 : 1⏎⇥`ab`⏎⏎f 1"],
  ["3 value-function", "f : a b ? a + b⏎⏎f 1 (2 / 0) 3"],
  ["3 value-function", "f : a b ? a + b⏎⏎[(f 1 (2 / 0)) 3]"],
  ["4 value-function", "f : a b ? a + b⏎⏎p : f 1 (2 / 0)⏎p 3"],
  ["3 value-function", "f : a [x ~xs] ? [a x xs]⏎⏎f (1 / 0) 1 2"],
  // 関数の残るかもしれない節が、並びの中で後ろの物を取る形
  ["2 value-function", "inc : x ? x + 1⏎((1 / 0) | inc) 3"],
  ["2 value-function", "inc : x ? x + 1⏎(inc ; (1 / 0)) 3"],
  ["3 value-function", "inc : x ? x + 1⏎p : (1 / 0) | inc⏎p 3"],
  ["2 value-function", "inc : x ? x + 1⏎h : n ? [((n > 3) | inc) 3]⏎h 1"],
  ["3 value-function", "inc : x ? x + 1⏎f : x ? x⏎(f ((1 / 0) | inc)) 5"],
  ...UNSHAPED,
  ...UNNESTED,
  ["1 value-operator", "2 ^ 3"],
  ["1 value-mark", "3!"],
  ["4 value-function", "k : a b ? b⏎⏎1⏎(k _ 2) 1"],
  ["1 value-definition", "f :⏎⇥⇥x⏎⇥⇥y : 3⏎⇥? x + y⏎⏎f 1"],
  ["2 value-definition", "f : x ? x⏎g : f"],
  ["1 value-join", "f : x ?⏎⇥x > 0 : \\a⏎⇥x⏎⏎f 1"]
];

// ---------------------------------------------------------------- 突き合わせる
/** 空の答えや、組めなかった物も、そのまま比べる。 */
const shown = (r) => ({ out: r.out, code: r.code });
// 数1つまで下がる要素は、何段でも裸の数で書く。compiler は、コンパイルする時に1つだと分からない並びでは `[5]` と書く（README の「要素1つの並びの書き方」）。
const bared = (out) => {
  const next = out.replace(/\[(-?[\d.]+)\]/g, "$1");
  return next === out ? out : bared(next);
};
function check(name, sources, strict, loose, sizes = {}, layer = 0, same = (out) => out) {
  const kinds = {};
  const bad = [];
  let good = 0;
  const got = runSources(sources, { before: before(layer), ask: (s) => `(compile ${s}) | [\`refused \` (complaint ${s})]\n[\`#next\`]`, ends: "\n#next\n", batch: 240, target });
  const jobs = [];
  for (const r of got) {
    if (r.stopped) bad.push({ source: r.source, want: "ASM", got: r.stopped });
    else if (r.got.startsWith("refused") && !layer && SHAPED.has(r.source)) bad.push({ source: r.source, want: "ASM", got: r.got.trim() });
    else if (r.got.startsWith("refused")) kinds[r.got.trim()] = (kinds[r.got.trim()] || 0) + 1;
    else jobs.push(r);
  }
  // compiler も断るソースは、断る事だけを見る。
  const held = jobs.filter((r) => {
    try {
      r.asm = compile(r.source, target, { layer }).asm;
      return true;
    } catch (e) {
      // 乱数の並びのプログラムには、余積の解き方の違う所（README の「器1つと口1つ」など）で、compiler の側だけが断る物が混ざる。
      if (loose) kinds["compiler だけが断った"] = (kinds["compiler だけが断った"] || 0) + 1;
      // 分かれ道が多すぎて、compiler がソースごと断る物は、解釈器の答えと比べる。
      else if (/分かれ道が多すぎる/.test(e.message)) return (r.asm = compile("1\n", target, { layer }).asm), (r.large = true);
      else bad.push({ source: r.source, want: `断り：${e.message.slice(0, 160)}`, got: "ASM" });
      return false;
    }
  });
  // 末尾でない 3000 万回の再帰は、compiler が輪に直すので通る（accumulate.js）。Sign の側はまだ持っていないので、呼び出しのスタックが尽きる。
  const deep = held.filter((r) => /\b30000000\b/.test(r.source)).length;
  for (let i = held.length; i--; ) if (/\b30000000\b/.test(held[i].source)) held.splice(i, 1);
  if (deep) kinds["深すぎる再帰（見ない）"] = deep;
  for (const r of held) {
    const rows = adrift(r.got, target);
    if (rows.length) bad.push({ source: r.source, want: "途中の物の側の端を、行の始めに置く", got: rows.join(" ") });
  }
  const mine = runAll(held.map((r) => `${r.got}\n`), target, 5, sizes);
  const theirs = runAll(held.map((r) => r.asm), target);
  let fewer = 0;
  let refused = 0;
  let byOracle = 0;
  held.forEach((r, i) => {
    const [a, b] = [mine[i], theirs[i]];
    // 分かれ道が多すぎる式は、compiler がそこで止まるプログラムを出す。その時は解釈器の答えと比べる。
    if (b.code === "70" || r.large) {
      const { lines } = oracle(r.source, layer);
      // 解釈器は、器をまだ持っていない。並びのプログラムでは、compiler が止まる所までの答えを比べる。
      if (loose && !lines) {
        if (!a.out.startsWith(b.out) || a.code !== "0") return bad.push({ source: r.source, want: shown(b), got: shown(a) });
        kinds["compiler だけが断った"] = (kinds["compiler だけが断った"] || 0) + 1;
        return good++;
      }
      const want = lines && lines.join("\n") + "\n";
      if (a.out !== want || a.code !== "0") return bad.push({ source: r.source, want: { out: want, code: "0" }, got: shown(a) });
      byOracle++;
      return good++;
    }
    const lines = new Set(b.err.split("\n"));
    const extra = a.err.split("\n").filter((l) => !lines.has(l));
    if (same(a.out) !== same(b.out) || a.code !== b.code || extra.length) return bad.push({ source: r.source, want: shown(b), got: extra.length ? { ...shown(a), err: extra } : shown(a) });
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
const many = (kind, n, small = false) => {
  const next = programs(seed, kind, small);
  return [...new Set(Array.from({ length: n }, next))];
};

const CHECKS = [
  ["1. 手で選んだソース", () => HAND],
  ["2. コンパイラの試験のソース", () => COMPILER],
  ["3. 乱数のプログラム", () => [...many("all", count), ...many("wide", Math.ceil(count / 3))]],
  ["4. 足し上げ・掛け上げの再帰（溢れの際）", () => many("sums", Math.ceil(count / 2))],
  ["5. 文字と並びの、乱数のプログラム", () => many("lists", count)],
];
/** 断るソースは、行と理由まで見る。 */
function refusals(name) {
  const bad = [];
  const got = runSources(REFUSED.map(([, s]) => T(s)), { before: before(0), ask: (s) => `(compile ${s}) | [\`refused \` (complaint ${s})]\n[\`#next\`]`, ends: "\n#next\n", batch: 240, target });
  got.forEach((r, i) => {
    const g = r.stopped || r.got.trim();
    if (g !== `refused ${REFUSED[i][0]}`) bad.push({ source: r.source, want: REFUSED[i][0], got: g.slice(0, 200) });
  });
  return report(name, got.length - bad.length, bad, {});
}
let failed = 0;
CHECKS.forEach(([name, make], i) => {
  if (only && only !== String(i + 1)) return;
  failed += check(`${name}（${target}）`, make(), i < 2, i === 4);
});
if (!only || only === "6") failed += refusals(`6. 断るソース（${target}）`);
if (!only || only === "7") failed += check(`7. 途中の物の片付け（${target}）`, [...TIDY, ...HAND], true, false, SMALL);
[
  ["8. 浮動小数点：手で選んだソース", () => REAL, true],
  ["9. 浮動小数点：1 と 2 と 7 のソース", () => [...HAND, ...COMPILER, ...TIDY], true],
  ["10. 浮動小数点：乱数のプログラム", () => [...many("all", count, true), ...many("wide", Math.ceil(count / 3), true), ...many("sums", Math.ceil(count / 3), true)], false],
  ["11. 浮動小数点：文字と並びの、乱数のプログラム", () => many("lists", count, true), false, true],
  ["12. 乱数の構造体", () => structs(seed, Math.ceil(count / 2), false), false, true, {}, 0],
  ["13. 浮動小数点：乱数の構造体（置き場を小さくして）", () => structs(seed + 100, Math.ceil(count / 2), true), false, true, SMALL],
  ["14. 乱数の、構造体の書き換え", () => rewrites(seed, Math.ceil(count / 2)), false, true, {}, 0],
  ["15. 浮動小数点：乱数の、構造体の書き換え（置き場を小さくして）", () => rewrites(seed + 100, Math.ceil(count / 2)), false, true, SMALL],
  ["16. 乱数の、並びの並び", () => nests(seed, count), false, true, {}, 0, bared],
  ["17. 浮動小数点：乱数の、並びの並び（置き場を小さくして）", () => nests(seed + 100, count), false, true, SMALL, 4, bared],
  ["18. 浮動小数点：乱数の、口の多い関数", () => [...SEATED, ...seats(seed, count)], false, true],
  ["19. 乱数の、小さな関数", () => [...OPENED.filter((s) => !/\d\.\d/.test(s)), ...opens(seed, count, false)], false, true, {}, 0],
  ["20. 浮動小数点：乱数の、小さな関数", () => [...OPENED, ...opens(seed + 100, count, true)], false, true],
].forEach(([name, make, strict, loose, sizes = {}, layer = 4, same], i) => {
  if (!only || only === String(i + 8)) failed += check(`${name}（${target}）`, make(), strict, loose, sizes, layer, same);
});
process.exitCode = failed ? 1 : 0;
