/**
 * codegen.test.js が使う、構造体のソース：手で選んだ物と断る物（⏎ が改行、⇥ が TAB）、乱数の物。
 * 乱数の物（structs）は、欄の計算（前の欄、0 で割って無くなる欄、並び、文字列、文字、中の構造体）と、終わりに撒く土台を混ぜて作り、
 * 名前・番号・括りの口で引く、数える、比べる、並びへ撒く、末尾の輪で渡す、を当てる。
 * rewrites は、始めに撒いた書き換えを、関数・括りの口・再帰・中の括りから走らせて、その前と後で、欄と全体を読む。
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
  // 呼び出しの答えを撒く定義は、途中の物の側も使う
  "s0 : x ? [⏎⇥p : x⏎⇥q : x + 1⏎]⏎s1 : x ? [⏎⇥r : x * 2⏎⇥(s0 x)~⏎]⏎1 + 1⏎k : s1 4⏎k⏎k ' r",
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
  // 名前だけの行は、外に在る名前なら a : a。口も、トップレベルの名前も、外の括りの欄も同じ
  "a : 6⏎⏎p :⏎⇥a : 3⏎⇥xs : [4 3]⏎⏎q :⏎⇥a⏎⇥xs : [4 3]⏎⏎q ' a = 6⏎q⏎p⏎||q||⏎q ' 0⏎q == p⏎xs : 1 2⏎ys : 3 4⏎t : [⏎⇥xs⏎⇥ys⏎]⏎t ' xs⏎t",
  "r :⏎⇥w⏎⇥e : [⏎⇥⇥w⏎⇥⇥v : w + 1⏎⇥]⏎⏎r⏎(r ' e) ' v⏎n : 1⏎f : n ? [⏎⇥n⏎⇥w⏎⇥b : [⏎⇥⇥n⏎⇥⇥c : n + w⏎⇥]⏎]⏎f 2⏎g : [w n] ? w * 10 + n⏎g (f 4)⏎g [⏎⇥w⏎⇥n⏎]⏎w : 6",
  "a : 1 / 0⏎q :⏎⇥a⏎⇥b : 2⏎⏎q⏎||q||⏎(q ' a) + 1⏎p :⏎⇥u : 1⏎⇥b : 2⏎⏎u : 6⏎[⏎⇥p~⏎⇥u⏎]⏎p⏎h : b ? [⏎⇥p~⏎⇥u⏎⇥b⏎]⏎h 9⏎p",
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
  `${P}a : 100⏎r :⏎⇥f : x ? x + a⏎⇥g : x ? x + p ' a⏎⇥p~⏎⏎(r ' f) 1⏎(r ' g) 1⏎r ' a`,
  // 始めに撒けば、その構造体を書き換える。写した物と、答えに付けた名前は、その時の値のまま
  `${P}h : x ? [⏎⇥p~⏎⇥b : 10 / x⏎]⏎h 2⏎p⏎h 0⏎p⏎p ' b⏎||p||⏎[⏎⇥p~⏎⇥b : p ' b + 1⏎]⏎[⏎⇥p~⏎⇥b : 5⏎]⏎[⏎⇥p~⏎⇥b : p ' b + 1⏎⇥a : b + 10⏎]⏎p`,
  `${P}d : p⏎x : [⏎⇥p~⏎⇥b : 99⏎]⏎p ' b⏎[⏎⇥p~⏎⇥b : 1⏎]⏎x ' b⏎d⏎p⏎[⏎⇥d~⏎⇥a : 8⏎]⏎[⏎⇥x~⏎⇥a : 9⏎]⏎p⏎d⏎x`,
  `${P}id : x ? x⏎d : id p⏎e : id d⏎[⏎⇥d~⏎⇥a : 5⏎]⏎[⏎⇥e~⏎⇥a : 6⏎]⏎p⏎d⏎e⏎id p⏎f : n ?⏎⇥n > 0 : p⏎⇥d⏎⏎g : f 1⏎[⏎⇥g~⏎⇥b : 0⏎]⏎p⏎g`,
  // 書いた順に計算する
  `${P}((p ' b) + ([⏎⇥p~⏎⇥b : 50⏎] ' b)) + (p ' b)⏎[(p ' b) ([⏎⇥p~⏎⇥b : 4⏎] ' b) (p ' b)]⏎p == [⏎⇥p~⏎⇥b : 5⏎]⏎p == [⏎⇥p~⏎⇥b : 5⏎]⏎(p ' b) < ([⏎⇥p~⏎⇥b : 8⏎] ' b)⏎[p~ 9]`,
  `${P}(1 / 0) < ([⏎⇥p~⏎⇥b : 8⏎] ' b)⏎p⏎((p ' a) > 3) & ([⏎⇥p~⏎⇥b : 9⏎] ' b)⏎p⏎(p ' a) | ([⏎⇥p~⏎⇥b : 9⏎] ' b)⏎p⏎(1 / 0) + ([⏎⇥p~⏎⇥b : 7⏎] ' b)⏎p`,
  `${P}loop : n ?⏎⇥n > 0 : [⏎⇥⇥p~⏎⇥⇥b : p ' b + n⏎⇥] & (loop (n - 1))⏎⇥p ' b⏎⏎loop 100⏎p⏎sum : n ?⏎⇥n > 0 : ([⏎⇥⇥p~⏎⇥⇥a : p ' a + 1⏎⇥] ' a) + (sum (n - 1))⏎⇥0⏎⏎sum 10⏎p`,
  `${P}[⏎⇥c : [⏎⇥⇥p~⏎⇥⇥b : 9⏎⇥] ' b⏎⇥p~⏎]⏎[⏎⇥p~⏎⇥b : [⏎⇥⇥p~⏎⇥⇥a : 7⏎⇥] ' a⏎]⏎p⏎x : [⏎⇥b : 50⏎⇥c : [⏎⇥⇥p~⏎⇥⇥a : b⏎⇥]⏎]⏎x⏎p`,
  // 括りの口で丸ごと受けた名前は、渡した構造体の場所。ほかの口は、渡した時の値
  `${P}f : [~q] ? ([⏎⇥p~⏎⇥b : 50⏎] ' b) + (q ' b)⏎g : q ? ([⏎⇥p~⏎⇥b : 70⏎] ' b) + (q ' b)⏎h : [b ~q] ? ([⏎⇥p~⏎⇥b : 90⏎] ' b) + (q ' b) + b⏎f p⏎g p⏎h p⏎p`,
  `${P}q :⏎⇥a : 10⏎⇥b : 20⏎⏎set : v [~this] ? [⏎⇥this~⏎⇥b : v⏎]⏎twice : [~o] ? (set 5 o) & (set 6 o)⏎twice p⏎set 2 q⏎p⏎q⏎inc : [a ~this] ? [⏎⇥this~⏎⇥b : a + this ' b⏎]⏎inc q⏎inc q⏎p⏎q`,
  `${P}lp : n [~q] ?⏎⇥n > 0 : [⏎⇥⇥q~⏎⇥⇥b : q ' b + n⏎⇥] & (lp (n - 1) q)⏎⇥q ' b⏎⏎lp 100 p⏎p`,
  // 撒いた構造体の欄は `q ' a` と書いて引く。書き換えの前の値。裸の a は、同じ括りに書いた欄の、新しい値
  "q :⏎⇥a : 6⏎⇥xs : [4 3]⏎⏎[⏎⇥q~⏎⇥xs : [q ' a 3]⏎⇥a : q ' a⏎]⏎[⏎⇥q~⏎⇥xs : [(q ' a) a]⏎⇥a : q ' a + 1⏎]⏎q⏎[⏎⇥q~⏎⇥xs : [a 3]⏎]⏎up : n [~this] ? [⏎⇥this~⏎⇥a : this ' a + n⏎]⏎up 1 q⏎q ' a",
  "p :⏎⇥a : 1⏎⇥xs : [4 5]⏎⇥t : `ab`⏎⏎add : x y ? x * 10 + y⏎f : x [~this] ? [⏎⇥this~⏎⇥xs : [8 (this ' a) (this ' a + x) (this ' a)]⏎⇥t : [(this ' t)~ \\!]⏎]⏎f 1 p⏎f 2 p⏎p⏎g : [~this] ? [⏎⇥this~⏎⇥a : add (this ' a) (this ' a)⏎]⏎g p⏎p ' a",
  // 欄を、同じ欄の前の値のまま書く
  "q :⏎⇥a : 6⏎⇥t : `ab`⏎⇥xs : [4 3]⏎⏎w : x ? [⏎⇥q~⏎⇥xs : [a x]⏎⇥a : q ' a⏎⇥t : q ' t⏎]⏎w 1⏎w 2⏎q⏎v : [~o] ? [⏎⇥o~⏎⇥xs : o ' xs⏎⇥a : ||xs 5||⏎]⏎v q⏎q⏎d : [⏎⇥q~⏎⇥xs : [a 8]⏎⇥a : q ' a⏎⇥t : [(q ' t)~ (q ' t)~]⏎]⏎d⏎[(d ' a) 7 (d ' a)]",
  // 器と、中の構造体の欄
  "k : n ?⏎⇥n > 0 : [n (k (n - 1))]⏎⏎p :⏎⇥xs : [1 2 3]⏎⇥n : 1⏎⏎r : m ? [⏎⇥p~⏎⇥xs : k m⏎]⏎r 5⏎k 9⏎p⏎r 0⏎p⏎s : m [~this] ? [⏎⇥this~⏎⇥xs : [n m (this ' xs)~]⏎⇥n : m⏎]⏎s 3 p⏎s 4 p⏎p ' xs⏎[⏎⇥p~⏎⇥xs : 8⏎]⏎p",
  "p :⏎⇥name : `abc`⏎⇥n : 1⏎⏎r : s ? [⏎⇥p~⏎⇥name : s `!` s⏎]⏎r `hello`⏎r `12345678901234567890`⏎r `q`⏎p⏎d : p⏎r `zz`⏎d⏎p⏎[⏎⇥p~⏎⇥name : [(p ' name)~ (p ' name)~]⏎]⏎p",
  "m :⏎⇥s :⏎⇥⇥a : 1⏎⇥⇥b : 2⏎⇥n : 3⏎⏎f : x ? [⏎⇥m~⏎⇥s : [⏎⇥⇥a : x⏎⇥⇥(m ' s)~⏎⇥]⏎⇥n : (m ' s) ' a⏎]⏎f 5⏎f 6⏎(m ' s) ' a⏎m⏎d : m ' s⏎[⏎⇥d~⏎⇥a : 8⏎]⏎m⏎d",
  "p :⏎⇥n : 1 / 0⏎⇥m : 1⏎⏎[⏎⇥p~⏎⇥n : 5⏎]⏎p ' n⏎[⏎⇥p~⏎⇥n : 1 / 0⏎]⏎p",
  // 裸の名前は、外の名前か、同じ括りに書いた欄
  `${P}h : a ? [⏎⇥p~⏎⇥b : a⏎]⏎h 7⏎b : 100⏎g : x ? [⏎⇥p~⏎⇥a : b + x⏎⇥b : b + 1⏎]⏎g 1⏎p`,
  // 名前だけの行も、書いた a : a と同じ順
  "k : 9⏎f : a x ? [⏎⇥a⏎⇥q : x < a⏎⇥r : a > x⏎]⏎f 5 2⏎g : x ? [⏎⇥k⏎⇥q : x < k⏎]⏎g 2⏎g 10",
  // 立った比べが返す辺：辺の中で作る構造体の欄は、辺の外から来た名前でないので、数えない
  `${P}(p ' b) < ([⏎⇥b : 8⏎⇥c : 9⏎] ' b)⏎f : x ? x < ([⏎⇥b : 8⏎⇥c : b⏎] ' c)⏎f 1⏎g : x y ? ([⏎⇥b : x⏎] ' b) < ([⏎⇥b : y⏎] ' b)⏎g 1 2`,
  // 立った比べが返す辺：撒いた構造体から読む欄は、字面と並ぶ
  `k : 9⏎${P}[⏎⇥p~⏎⇥b : p ' b < k⏎]⏎[⏎⇥p~⏎⇥a : 5⏎⇥b : k > a⏎]⏎f : v ? [⏎⇥p~⏎⇥b : p ' b < v⏎]⏎f 9⏎f 9⏎f 3⏎p`,
];

/** まだ持っていない形。行と理由まで見る。 */
export const REFUSED = [
  // 並べて2つ撒く形は、書き方が違う
  ["5 value-fields", `${P}p~ [b : 5]~`],
  // 書き換え：場所の無い構造体、新しい欄、鍵の無い要素、さらに撒く形、構造体でない物
  ["5 value-fields", `${P}f : r ? [⏎⇥r~⏎⇥b : 9⏎]⏎f p`],
  ["5 value-fields", `${P}set : v [~this] ? [⏎⇥this~⏎⇥b : v⏎]⏎set 1 [p]`],
  ["5 value-fields", `${P}[⏎⇥p~⏎⇥c : 5⏎]`],
  ["5 value-fields", `${P}[⏎⇥p~⏎⇥5⏎⇥b : 1⏎]`],
  ["5 value-fields", `${P}[⏎⇥p~⏎⇥b : 5⏎⇥p~⏎]`],
  ["2 value-fields", "xs : [1 2 3]⏎[⏎⇥xs~⏎⇥b : 9⏎]"],
  // 書き換え：関数の欄が見ている欄、型の変わる欄、無いかもしれない構造体
  ["6 value-fields", "o :⏎⇥a : 1⏎⇥b : 2⏎⇥f : x ? x + a⏎⏎[⏎⇥o~⏎⇥a : 7⏎] ' b"],
  ["5 value-fields", `${P}[⏎⇥p~⏎⇥b : 1 2 3⏎]`],
  ["8 value-fields", "m : x ?⏎⇥x > 0 : [⏎⇥⇥a : 1⏎⇥⇥b : x⏎⇥]⏎⏎p : m 3⏎[⏎⇥p~⏎⇥b : 5⏎]"],
  ["6 value-function", `${P}add : x y ? x + y⏎f : x ? [⏎⇥p~⏎⇥b : 1 (add x (p ' a)) 2⏎]⏎f 1`],
  // 書き換え：計算しないかもしれない実引数の中と、書き換えの後の行の定義を前から引く行
  ["6 value-fields", `${P}f : x y ? y⏎f (1 / 0) ([⏎⇥p~⏎⇥b : 7⏎] ' b)`],
  ["5 value-definition", `${P}q⏎[⏎⇥p~⏎⇥b : 7⏎]⏎q : p ' b`],
  // 書いた欄の間に撒く形、同じ欄を持つ構造体を2つ撒く形
  ["5 value-fields", `${P}[⏎⇥c : 1⏎⇥p~⏎⇥b : 5⏎]`],
  ["8 value-fields", `${P}q :⏎⇥b : 3⏎⏎r :⏎⇥c : 9⏎⇥p~⏎⇥q~⏎⏎r`],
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
/** 乱数の道具：選ぶ、混ぜる。 */
const tools = (rnd) => ({
  pick: (xs) => xs[rnd(xs.length)],
  shuffle: (xs) => xs.map((x) => [rnd(1000), x]).sort(([a], [b]) => a - b).map(([, x]) => x),
});
const NAMES = ["p", "q", "r", "t", "u", "v"];
const LIB = T(`${Z}b : n ?⏎⇥n > 0 : [n (b (n - 1))]⏎⏎shout : s ? s \`!\`⏎`);

/** 乱数の構造体のプログラムを n 本。real なら、小数の欄も混ぜる。 */
export function structs(seed, n, real) {
  const rnd = dice(seed);
  const { pick, shuffle } = tools(rnd);
  const small = () => rnd(7) - 3;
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
  // tops は、トップレベルに定義した名前 → 種類。その名前の欄は、たまに名前だけの行にする。
  const define = (name, defs, tops) => {
    const rows = [];
    for (const n of shuffle(NAMES).slice(0, 1 + rnd(4))) {
      const short = tops.has(n) && rnd(2);
      const [src, kind] = short ? [n, tops.get(n)] : field(defs, rows);
      rows.push({ name: n, src: short ? n : `${n} : ${src}`, kind });
    }
    // 1行だけの括りは、ただの括り
    if (rows.length === 1 && rows[0].src === rows[0].name) rows[0].src = `${rows[0].name} : ${rows[0].name}`;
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
    const given = shuffle(NAMES).slice(0, rnd(3)).map((n) => [n, ...pick([[`${1 + rnd(9)}`, "int"], [`(${2 + rnd(20)} / (x0 ${num(small())}))`, "int"], [`[${1 + rnd(9)} ${rnd(9)}]`, "list"], ["`top`", "text"]])]);
    for (let i = 0; i < 2 + rnd(2); i++) defs.push(define(`s${i}`, defs, new Map(given.map(([n, , kind]) => [n, kind]))));
    const tops = given.map(([n, v]) => `${n} : ${v}\n`).join("");
    const late = rnd(2);
    let src = `${LIB}x0 : x ? x\n${late ? "" : tops}${defs.map((d) => d.src).join("")}${late ? tops : ""}`;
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

/** 乱数の、構造体を書き換えるプログラムを n 本。p と q を、名前と、括りの口で受けた名前から書き換える。 */
export function rewrites(seed, n) {
  const rnd = dice(seed);
  const { pick, shuffle } = tools(rnd);
  const num = () => {
    const v = rnd(7) - 2;
    return rnd(3) ? `(z ${100 + v})` : v < 0 ? `(0 - ${-v})` : `${v}`;
  };
  const first = { int: () => `${1 + rnd(9)}`, list: () => `[${1 + rnd(9)} ${rnd(9)}]`, text: () => "`ab`" };
  const struct = (name) => {
    const fields = shuffle(["a", "c", "e", "xs", "t"]).slice(0, 2 + rnd(3)).map((n) => ({ n, kind: n === "xs" ? "list" : n === "t" ? "text" : "int" }));
    if (!fields.some((f) => f.kind === "int")) fields.push({ n: "a", kind: "int" });
    return { name, by: name, fields, ints: fields.filter((f) => f.kind === "int").map((f) => f.n) };
  };
  // 欄の右辺：口、数、同じ括りに書いた欄（名前だけ。書いていない名前は、たまに）、引いた欄。own は、その欄より先に決まる、同じ括りの欄
  const value = ({ n, kind }, h, x, homes, own) => {
    const base = pick([x, `${1 + rnd(9)}`, own.length ? pick(own) : x, rnd(12) ? x : pick(h.ints), `(${h.name} ' ${pick(h.ints)})`, `(${h.name} ' ${pick(h.ints)})`]);
    const was = `(${h.name} ' ${n})~`;
    const g = pick(homes);
    if (kind === "int")
      return pick([`${base} + ${1 + rnd(9)}`, `${base} + ${x}`, `${2 + rnd(20)} / ${x}`, `(${x} > ${rnd(4)})`, `(${base} < ${5 + rnd(9)})`, `(${g.name} ' ${pick(g.ints)}) + ${base}`, `${base} * 2`, base]);
    if (kind === "list") return pick([`b ${x}`, `[${base} ${1 + rnd(9)}]`, `[${x} (b 2)]`, `[${was} ${x}]`, `${1 + rnd(9)}`]);
    return pick([`[${was} \`!\`]`, "`cde`", `[\`x\` ${was}]`]);
  };
  // トップレベルに定義した名前。その名前の欄は、たまに名前だけの行にする
  let tops = new Set();
  const write = (h, x, homes) => {
    const own = shuffle(h.fields).slice(0, 1 + rnd(3));
    const before = (i) => own.slice(0, i).filter((f) => f.kind === "int").map((f) => f.n);
    return `[\n\t${h.name}~\n${shuffle(own.map((f, i) => (f.kind === "int" && tops.has(f.n) && !rnd(3) ? `\t${f.n}\n` : `\t${f.n} : ${value(f, h, x, homes, before(i))}\n`))).join("")}]`;
  };
  const program = () => {
    const homes = [struct("p"), struct("q")];
    tops = new Set(["a", "c", "e"].filter(() => !rnd(3)));
    let src = T(`${Z}b : n ?⏎⇥n > 0 : [n (b (n - 1))]⏎`);
    for (const n of tops) src += `${n} : ${num()}\n`;
    for (const h of homes) src += `${h.name} :\n${h.fields.map((f) => `\t${f.n} : ${first[f.kind]()}\n`).join("")}\n`;
    for (const h of homes) {
      const [n, whole] = [h.name, { ...h, name: "this" }];
      src += `w${n} : x ? ${write(h, "x", homes)}\n`;
      src += `s${n} : x [~this] ? ${write(whole, "x", homes)}\n`;
      src += `o${n} : [${h.ints[0]} ~this] ? ${write(whole, h.ints[0], homes)}\n`;
      src += `l${n} : n ?\n\tn > 0 : ((w${n} n) ' ${pick(h.ints)} & 1 | 2) & (l${n} (n - 1))\n\t${n} ' ${pick(h.ints)}\n\n`;
      src += `m${n} : n [~this] ?\n\tn > 0 : (s${n} n this) & (m${n} (n - 1) this)\n\tthis\n\n`;
    }
    // 走らせる行は、書き換えの前と後の値を混ぜて読む。d は、写した物か、書き換えの答えに付けた名前
    const all = [...homes];
    for (let i = 0; i < 14; i++) {
      const h = pick(all);
      const wrote = () => pick([`(w${h.by} ${num()})`, `(s${h.by} ${num()} ${h.name})`, `(o${h.by} ${h.name})`, `(m${h.by} ${rnd(4)} ${h.name})`]);
      const [a, c] = [pick(h.ints), pick(h.ints)];
      const read = `(${h.name} ' ${a})`;
      const plain = h.fields.every((f) => f.kind === "int");
      const row = pick([
        h.name,
        h.name,
        wrote(),
        wrote(),
        `${read} + (${wrote()} ' ${c}) + ${read}`,
        `[${read} (${wrote()} ' ${c}) ${read}]`,
        `l${h.by} ${rnd(4)}`,
        `${h.name} == ${wrote()}`,
        `${wrote()} == ${wrote()}`,
        `||${h.name}|| + ${read}`,
        plain ? `[${h.name}~ ${rnd(9)}]` : read,
        `[\n\tnew : ${wrote()} ' ${c}\n\t${h.name}~\n]`,
        write(h, `${rnd(4)}`, homes),
        `(${wrote()} ' ${c}) | ${read}`,
        `(${read} > 3) & (${wrote()} ' ${a})`,
        `${h.name} ' ${pick(h.fields).n}`,
        null,
      ]);
      if (row !== null) src += `${row}\n`;
      else {
        src += `d${i} : ${pick([h.name, wrote(), write(h, "4", homes)])}\n`;
        all.push({ ...h, name: `d${i}` });
      }
    }
    return src;
  };
  return Array.from({ length: n }, program);
}
