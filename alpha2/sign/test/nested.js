/**
 * codegen.test.js が使う、並びの並びのソース：手で選んだ物と断る物（⏎ が改行、⇥ が TAB）、乱数の物。
 * 乱数の物（nests）は、`,`・複数行の括り・前置の ~ で作った並びの並びを、番号で引く、切り出す、繋ぐ、1段下ろす、数える、比べる、関数と再帰と構造体の欄で渡す、を当てる。
 */
import { dice } from "./common.js";

const Z = "z : n ?⏎⇥n > 100 : z (n - 1)⏎⇥n - 100⏎⏎";
const M = "m : [1 2] , [3 4]⏎";

export const HAND = [
  // 作る：, と、複数行の括りと、前置の ~
  `${M}m⏎||m||⏎m ' 0⏎m ' 1⏎m ' 1 ' 0⏎m ' -1⏎m ' 5⏎m ' 2~⏎(m ' 1~)~⏎m ' [1 ~ 0]⏎m~⏎||m~||⏎m ' 0 ' [1 ~ 0]`,
  // 利用者 2027-01-02
  "xs : 10 64⏎xs , 1⏎||xs , 1||⏎(xs , 1) ' 0⏎(xs , 1) ' 1⏎xs ' 0~ , 1",
  // 括りの中の ~ は、項の ~ ではない
  "xs : 10 64⏎[~(xs ' 0~) 1]⏎~(xs~) 1⏎||~(xs~) 1||⏎[0 ~(xs ' 1~) (xs ' 0)]⏎~(xs~)⏎f : x ? [~(xs ' 0~) x]⏎f 3",
  "[1 2] , 3⏎1 , [2 3]⏎1 , 2⏎||1 , 2 , 3||⏎[1 2] , [3 4] , 5 6⏎||([1 2] , 3) ' 1||⏎([1 2] , 3) ' 1 == 3",
  "m : [⏎⇥1 2⏎⇥3 4⏎]⏎m⏎[⏎⇥1⏎⇥2⏎]⏎[⏎⇥`ab`⏎⇥`c`⏎]⏎[⏎⇥[1 2]⏎⇥(3 < 2)⏎]⏎||[⏎⇥[1 2]⏎⇥(3 < 2)⏎]||⏎[1 2 , 3 4⏎5 6 , 7 8]",
  "~5⏎~[1 2]⏎||~[1 2]||⏎~(~[1 2])⏎~~5⏎||~~5||⏎~`ab`⏎||~`ab`||⏎(~5) [1 2]⏎xs : 1 2 3⏎~xs 3⏎0 ~xs 3⏎||0 ~xs 3||⏎(~xs) (~xs)⏎~xs ' 1~⏎[0 ~[1 2]]⏎||[0 ~[1 2]]||",
  "s : `ab` , `cde`⏎s⏎s ' 1⏎s ' 1 ' 2⏎s~⏎s `x`⏎`x` s⏎||s~||⏎s ' [1 ~ 0]⏎~s⏎s == (`ab` , `cde`)⏎s == (`ab` , `cdf`)⏎s !== (`ab` , `cdf`)",
  // 繋ぐ：段の浅い物は、要素1つになる
  `${M}m [5 6]⏎[7 8] m⏎m m⏎m 5⏎5 6 m⏎||m 5 6||⏎m m~⏎||m [5 6] [7 8]||⏎u : m , m⏎u⏎u ' 1 ' 0 ' 1⏎u [9 8]⏎||(u [9 8]) ' 2||⏎u~⏎(u~)~⏎u~ 5⏎u 5⏎||u 5||`,
  "a : [1 2]⏎b : a , a⏎c : b , b⏎c⏎c ' 0 ' 1⏎(c~)~⏎||c~||⏎c == c⏎c !== c⏎b == (c ' 1)⏎a : 7⏎c",
  // 比べる
  `${M}m == m⏎m !== m⏎m == ([1 2] , [3 5])⏎m !== ([1 2] , [3 5])⏎m != m⏎m != ([1 2] , [3 5])⏎m != (3 < 2)⏎m == [1 2 3 4]⏎(~[1 2]) == [1 2]⏎(~[1 2]) == (~[1 2])⏎m ; (3 < 2)⏎(3 < 2) | m⏎m ; m⏎!m | 5⏎m & 7`,
  // 渡す・返す・括りの口
  `${M}f : [x ~xs] ? x⏎g : [x ~xs] ? xs⏎h : [~t] ? t ' 0⏎k : a b ? a b⏎f m⏎g m⏎f m~⏎g m~⏎h m⏎h m~⏎k m [5 6]⏎k [1 2] [3 4]`,
  `${M}f : [[a b] [c d]] ? a * d - b * c⏎f m⏎g : [[a ~b] ~c] ? b⏎g m⏎h : [[a ~b] ~c] ? c⏎h m⏎i : x ? ~(~x)⏎i 5⏎i [1 2]⏎||i m||⏎p : a b ? a , b⏎p 1 2⏎p [1 2] [3 4]⏎p 1 [3 4]⏎p (p 1 2) (p 3 4)⏎p \`ab\` \`c\``,
  "f : [x ~xs] ? x , xs⏎f 1 2 3⏎f 1⏎||f 1||⏎||f 1 2||⏎f [1 2 3]⏎t : x ? x , x⏎t (t (t 1))",
  // 再帰で作る、再帰で畳む
  "m : [1 2 3] , [4 5 6]⏎sum : [x ~xs] ? x + (sum xs)⏎sums : [r ~rs] ? (sum r) (sums rs)⏎dbl : [x ~xs] ? (x * 2) (dbl xs)⏎each : [r ~rs] ? (~(dbl r)) (each rs)⏎tails : [r ~rs] ? (~(r ' 1~)) (tails rs)⏎sums m⏎sum m~⏎each m⏎each (each m)⏎(each m) ' 1 ' 2⏎tails m⏎(each m)~",
  "zip : [x ~xs] [y ~ys] ? (~[x y]) (zip xs ys)⏎unzip : [[a b] ~rs] ? a (unzip rs)⏎zip [1 2 3] [4 5 6]⏎unzip (zip [1 2 3] [4 5 6])⏎||zip [1 2 3] [4 5]||",
  "until : c xs ?⏎⇥!xs : 0 > 1⏎⇥xs ' 0 = c : 0 > 1⏎⇥(xs ' 0) (until c (xs ' 1~))⏎⏎after : c xs ?⏎⇥!xs : 0 > 1⏎⇥xs ' 0 = c : xs ' 1~⏎⇥after c (xs ' 1~)⏎⏎split : c xs ?⏎⇥!xs : 0 > 1⏎⇥(~(until c xs)) (split c (after c xs))⏎⏎split \\, `ab,cde,f`⏎||split \\, `ab,cde,f`||⏎(split \\, `ab,cde,f`) ' 1⏎(split \\, `ab,cde,f`)~",
  "s : `one` , `two` , `three`⏎long : [x ~xs] ? ||x|| (long xs)⏎rev : [x ~xs] ? (~(rev xs))~ (~x)⏎has : w [x ~xs] ?⏎⇥x == w : 1⏎⇥has w xs⏎⏎long s⏎rev s⏎rev (rev s)⏎(rev s) ' 0⏎has `two` s⏎has `six` s⏎flat : [r ~rs] ? r~ (flat rs)⏎flat s",
  `${M}n : [5 6] , [7 8]⏎dot : [x ~xs] [y ~ys] ? x * y + (dot xs ys)⏎col : i [r ~rs] ? (r ' (i)) (col i rs)⏎row : r n i ?⏎⇥i < ||n ' 0|| : (dot r (col i n))~ (row r n (i + 1))⏎⏎mul : [r ~rs] n ? (~(row r n 0)) (mul rs n)⏎mul m n⏎mul (mul m n) n⏎col 1 n`,
  "last : [r ~rs] ?⏎⇥!rs : r⏎⇥last rs⏎⏎last ([1 2] , [3 4] , [5 6 7])⏎last (~[9 8])⏎count : [r ~rs] ?⏎⇥rs : 1 + (count rs)⏎⇥1⏎⏎count ([1 2] , [3 4] , [5 6])⏎count ([1 2] , [3 4])~",
  "sel : [r ~rs] n ?⏎⇥r ' 0 > n : (~r) (sel rs n)⏎⇥sel rs n⏎⏎m : [1 2] , [3 4] , [5 6]⏎sel m 2⏎sel m 9⏎sel m 0⏎s : a i j ? a ' [i ~ j]⏎s m 0 1⏎s m 2 0⏎||s m 1 1||⏎s m 1 9⏎s m 5 9⏎at : a i ? a ' (i) ' 1⏎at m 2⏎at m -1⏎at m 7",
  // 末尾の輪で積む、多く積む
  "k : n acc ?⏎⇥n > 0 : k (n - 1) [acc (~[n n])]⏎⇥acc⏎⏎k 3 ([0 0] , [9 9])⏎||k 300 ([0 0] , [9 9])||⏎(k 300 ([0 0] , [9 9])) ' 5⏎big : n ?⏎⇥n > 0 : (~[n (n * n)]) (big (n - 1))⏎⏎tot : [r ~rs] ? (r ' 1) + (tot rs)⏎tot (big 1000)⏎tot (big 10)",
  // 枝と、構造体の欄
  `${Z}t : x ?⏎⇥x > 3 : [x x] , [x 1]⏎⏎t (z 104)⏎t (z 103)⏎||t (z 103)||⏎(t (z 103)) | ([0 0] , [1 1])⏎(t (z 104)) | ([0 0] , [1 1])⏎!(t 3) | 7⏎(t 4) & 8`,
  "p :⏎⇥rows : [1 2] , [3 4]⏎⇥names : `x` , `yz`⏎⇥one : ~[1 2]⏎⇥n : 5⏎⏎p⏎p ' rows⏎p ' rows ' 1⏎p ' names ' 1⏎||p ' one||⏎[⏎⇥p~⏎⇥n : 6⏎]⏎p == p⏎f : n ? [⏎⇥rows : [n n] , [n 1]⏎⇥k : n⏎]⏎f 3⏎(f 3) == (f 3)⏎(f 3) == (f 4)⏎(f 3) !== (f 4)⏎q : f 7⏎q ' rows ' 0⏎q",
];

// 断る物。後ろは、行と理由
export const REFUSED = [
  // 並びが1つだけ残ると、段が変わる
  ["1 value-list", "f : x ? [1 2] , (x > 3 & [7 8])⏎f 5"],
  // 段の違う並びどうし、文字1つと文字列、文字を並べただけの器
  ["2 value-list", "m : [1 2] , [3 4]⏎[1 2] , m"],
  ["1 value-list", "\\a , `bc`"],
  ["1 value-list", "~[\\a \\b]"],
  ["1 value-list", "1 , `ab`"],
  ["2 value-list", "p : [a : 1]⏎p , p"],
  // 枝で段の変わる答え
  ["1 value-join", "f : n ?⏎⇥n > 2 : [1 2] , [3 4]⏎⇥[5 6]⏎⏎f 3"],
  ["2 value-operator", "m : [1 2] , [3 4]⏎m + 1"],
  // 並びの並びの欄は、まだ書き換えられない
  ["4 value-list", "p :⏎⇥m : [1 2] , [3 4]⏎⏎f : x ? [⏎⇥p~⏎⇥m : [5 6] , [7 8]⏎]⏎f 1"],
];

const LIB = [
  Z,
  "dbl : [x ~xs] ? (x * 2) (dbl xs)⏎",
  "sum : [x ~xs] ? x + (sum xs)⏎",
  "up : n ?⏎⇥n > 0 : [n (up (n - 1))]⏎⏎",
  "each : [r ~rs] ? (~(dbl r)) (each rs)⏎",
  "rev : [r ~rs] ? (~(rev rs))~ (~r)⏎",
  "heads : [r ~rs] ? (r ' 0) (heads rs)⏎",
  "sel : [r ~rs] n ?⏎⇥r ' 0 > n : (~r) (sel rs n)⏎⇥sel rs n⏎⏎",
  "zip : [x ~xs] [y ~ys] ? (~[x y]) (zip xs ys)⏎",
  "lens : [r ~rs] ? ||r|| (lens rs)⏎",
  "loop : n acc ?⏎⇥n > 0 : loop (n - 1) [acc (~[n n])]⏎⇥acc⏎⏎",
  "two : a b ? a , b⏎",
  "gate : n a ?⏎⇥n > 2 : a⏎⏎",
  "box : a s ? [⏎⇥rows : a⏎⇥names : s⏎⇥k : ||a||⏎]⏎",
].join("").split("⏎").join("\n").split("⇥").join("\t");

/** 乱数の、並びの並びのプログラムを n 本。N は数、L は数の並び、M は数の並びの並び、T は文字列、S は文字列の並び、U は M の並び。 */
export function nests(seed, n) {
  const rnd = dice(seed);
  const pick = (xs) => xs[rnd(xs.length)];
  const num = () => (rnd(3) ? `${rnd(10)}` : `(z ${100 + rnd(6)})`);
  const at = () => pick(["0", "1", "-1", "2", `(z ${100 + rnd(4)})`]);
  const list = () => `[${Array.from({ length: 2 + rnd(3) }, num).join(" ")}]`;
  const text = () => `\`${Array.from({ length: 2 + rnd(3) }, () => pick("abcd")).join("")}\``;
  const make = (t, d) => {
    const go = (k) => make(k, d - 1);
    if (t === "N") return d <= 0 ? num() : pick([num, () => `(${go("M")} ' ${at()} ' ${at()})`, () => `(||${go(pick(["L", "M", "S", "U"]))}||)`, () => `(sum ${go("L")})`, () => `(${go("N")} + ${go("N")})`, () => `(${go("L")} ' ${at()})`])();
    if (t === "L")
      return d <= 0
        ? list()
        : pick([list, () => `(${go("M")} ' ${at()})`, () => `(${go("M")})~`, () => `(dbl ${go("L")})`, () => `[${go("L")} ${go("N")}]`, () => `(${go("L")} ' 1~)`, () => `(heads ${go("M")})`, () => `(lens ${go(pick(["M", "S"]))})`, () => `(up ${num()})`])();
    if (t === "M")
      return d <= 0
        ? pick(["m", "k", `(${list()} , ${list()})`])
        : pick([
            () => "m",
            () => `(${go("L")} , ${go("L")})`,
            () => `(${go("L")} , ${go("N")} , ${go("L")})`,
            () => `[\n\t${go("L")}\n\t${go("L")}\n]`,
            () => `(~${go("L")})`,
            () => `[${go("M")} ${go(pick(["L", "M", "N"]))}]`,
            () => `[${go(pick(["L", "N"]))} ${go("M")}]`,
            () => `(each ${go("M")})`,
            () => `(rev ${go("M")})`,
            () => `(${go("M")} ' ${pick(["1", "0", "-1"])}~)`,
            () => `(${go("M")} ' [${rnd(3)} ~ ${rnd(4)}])`,
            () => `(sel ${go("M")} ${num()})`,
            () => `(zip ${go("L")} ${go("L")})`,
            () => `(loop ${rnd(5)} ${go("M")})`,
            () => `(two ${go("L")} ${go("L")})`,
            () => `(gate ${num()} ${go("M")})`,
            () => `(${go("M")} | ${go("M")})`,
            () => `(${go("N")} & ${go("M")})`,
            () => `(${go("U")} ' ${at()})`,
            () => `(${go("U")})~`,
            () => `((box ${go("M")} s) ' rows)`,
          ])();
    if (t === "T") return d <= 0 ? text() : pick([text, () => `(${go("S")} ' ${at()})`, () => `(${go("S")})~`, () => `[${go("T")} ${go("T")}]`, () => `(${go("T")} ' 1~)`])();
    if (t === "S")
      return d <= 0
        ? pick(["s", `(${text()} , ${text()})`])
        : pick([() => "s", () => `(${go("T")} , ${go("T")})`, () => `(~${go("T")})`, () => `[${go("S")} ${go(pick(["T", "S"]))}]`, () => `(rev ${go("S")})`, () => `(${go("S")} ' [${rnd(3)} ~ ${rnd(3)}])`, () => `(${go("S")} ' 1~)`, () => `(gate ${num()} ${go("S")})`, () => `((box m ${go("S")}) ' names)`])();
    return d <= 0 ? "u" : pick([() => "u", () => `(${go("M")} , ${go("M")})`, () => `(~${go("M")})`, () => `[${go("U")} ${go(pick(["M", "U"]))}]`, () => `(${go("U")} ' 1~)`, () => `(rev ${go("U")})`])();
  };
  const row = () => {
    const t = pick(["M", "M", "M", "S", "U", "L", "N", "T"]);
    const e = make(t, 1 + rnd(3));
    const body = e.startsWith("[\n") ? `0 > 1 | ${e}` : e;
    return pick([() => body, () => body, () => `||${e.startsWith("||") ? `(${e})` : e}||`, () => `${e} ${pick(["==", "==", "!==", "!="])} ${rnd(2) ? e : make(t, 1)}`, () => `box ${make("M", 1)} ${make("S", 1)}`, () => `(box ${make("M", 1)} s) == (box ${make("M", 1)} s)`])();
  };
  return Array.from({ length: n }, () => `${LIB}m : ${Array.from({ length: 2 + rnd(3) }, list).join(" , ")}\nk : ${pick(["[9 (z 101)] , [5 6 7]", "~[7 8]", "[1 2 3] , 4"])}\ns : ${Array.from({ length: 2 + rnd(2) }, text).join(" , ")}\nu : m , k\n${row()}\n`);
}
