/**
 * codegen.test.js が使う、小さな関数のソース：手で選んだ物（⏎ が改行、⇥ が TAB）と、乱数の物。
 * 小さな関数は、呼び出した所へ開かれる（open.sn）。見るのは、解の無い実引数、2度読む口、読まない口、枝のある本体、関数を呼ぶ関数、呼び出しを跨いで残る席、必ず在る欄と無いかもしれない欄。
 */
import { dice } from "./common.js";

export const HAND = [
  // 実引数が無ければ、答えも無い。本体の中では、もう在る物として足される
  "inc : x ? x + 1⏎inc 5⏎inc (3 < 2)⏎(inc (3 < 2)) + 10⏎first : a b ? a⏎first 1 2⏎first 1 (3 < 2)⏎(first 1 (3 < 2)) | 7⏎five : x ? 5⏎five 1⏎five (3 < 2)⏎f : a b ? inc (a < b)⏎f 1 2⏎f 2 1",
  // 2度読む口と、重ねた呼び出し
  "sq : x ? x * x⏎sq 3⏎sq (sq 3)⏎sq ((sq 2) + 1)⏎sq (3 > 2)⏎sq (2 > 3)⏎quad : x ? sq (sq x)⏎quad 2⏎quad (quad 1.5)⏎hyp : a b ? (sq a) + (sq b)⏎hyp 3 4⏎hyp (sq 2) (sq (1 + 2))⏎hyp 1 (2 > 3)",
  // 枝のある本体が、式の途中に来る
  "sign : x ?⏎⇥x < 0 : -1⏎⇥x > 0 : 1⏎⇥0⏎⏎(sign 3) + (sign (-2)) * 10⏎sign 0⏎[(sign 3) (sign 0) (sign (-5))]⏎pos : x ?⏎⇥x > 0 : x⏎⏎pos 3⏎pos (-3)⏎(pos (-3)) + 5⏎5 + (pos (-3))⏎(pos (-3)) | 9⏎(pos 4) & 9⏎(pos (-4)) & 9⏎clamp : lo hi x ?⏎⇥x < lo : lo⏎⇥x > hi : hi⏎⇥x⏎⏎clamp 0 10 (-5)⏎clamp 0 10 15⏎clamp 0 10 (sign 4)⏎step : x ?⏎⇥!(x > 0) : 0⏎⇥1⏎⏎(step 3) + (step (-3))",
  // 文字と並びの口
  "hd : [x ~xs] ? x⏎second : xs ? xs ' 1⏎size : xs ? ||xs||⏎last : xs ? xs ' -1⏎second [4 5 6]⏎second [4]⏎(second [4]) | 9⏎size [1 2 3]⏎size `abc`⏎last `abc`⏎ends : xs ? (second xs) + (last xs)⏎ends [1 2 3]⏎digit : c ? c - \\0⏎digit \\7⏎(digit \\7) * 2⏎up : c ? c + 1⏎up \\a⏎[`x` (up \\a) (up (up \\a))]⏎rest : xs ? xs ' 1~⏎rest [1 2 3]⏎size (rest [1 2 3])⏎rest [1]",
  // 呼び出しを跨いで残る席、再帰の中の小さな関数
  "sq : x ? x * x⏎fib : n ?⏎⇥n < 2 : n⏎⇥(fib (n - 1)) + (fib (n - 2))⏎⏎f : x y ? (sq (x + y)) + (fib (sq y)) + (sq (fib x))⏎f 5 3⏎sum : n acc ?⏎⇥n < 1 : acc⏎⇥sum (n - 1) (acc + (sq (n - 0.5)))⏎⏎sum 10 0⏎go : n ?⏎⇥n < 1 : 0⏎⇥(sq (n + 1)) + (go (n - 1)) * (sq (n - 1))⏎⏎go 5⏎total : n ? sum n 0⏎total 10⏎(total 3) + (total 4)",
  // 置いた実引数が、中の小さな関数や、中の呼び出しの後でも残る
  "sq : x ? x * x⏎mix : x ? (sq (x + 1)) + x⏎mix (1 + 2)⏎mix ((mix 2) * 2)⏎fib : n ?⏎⇥n < 2 : n⏎⇥(fib (n - 1)) + (fib (n - 2))⏎⏎wide : x ? (fib x) + x * x⏎wide (2 + 3)⏎wide ((wide 3) - 2)⏎wide (5 / 0)⏎first : a b ? a⏎g : x ? first 1 (5 / x)⏎g 5⏎g 0⏎z : 5 / 0⏎z | 7⏎both : c n ? [(fib n) n (c - \\a) (fib (c - \\a))]⏎both (\\c + 1) (2 + 3)",
  // 途中の席が、レジスタに入り切らない
  "mul : a b ? a * b + a + b⏎mul (mul (mul 1 2) (mul 3 4)) (mul (mul 5 6) (mul 7 8))⏎far : a b c d ? mul (mul (a + b) (b + c)) (mul (mul (c + d) (d + a)) (mul (a - c) (b - d)))⏎far 1 2 3 4⏎far 1.5 2 3 (-4)⏎sub : a b ? (a - b) * (a + b)⏎deep : a b ? sub (sub (sub a b) (sub b a)) (sub (sub (a + 1) b) (sub b (a + 1)))⏎deep 1 2",
  // 必ず在る欄
  "this :⏎⇥foo : 1⏎⇥bar : 2⏎⏎rd : s ? (s ' foo) + (s ' bar)⏎inner : j acc ?⏎⇥j < 1 : acc⏎⇥inner (j - 1) (acc + (rd this))⏎⏎inner 10 0⏎rd this",
  "add : p q ? [⏎⇥x : (p ' x) + (q ' x)⏎⇥y : (p ' y) + (q ' y)⏎]⏎dot : p q ? (p ' x) * (q ' x) + (p ' y) * (q ' y)⏎a :⏎⇥x : 1⏎⇥y : 2⏎⏎b :⏎⇥x : 3.5⏎⇥y : 4⏎⏎add a b⏎dot a b⏎dot (add a b) a⏎norm : p ? dot p p⏎norm a⏎norm (add a a)",
  // 0 でない字面で割る欄は、必ず在る
  "lp : p n ?⏎⇥n = 0 : p⏎⇥lp [⏎⇥⇥a : (p ' a) + n⏎⇥⇥b : (p ' a) * 2 % 7⏎⇥] (n - 1)⏎⏎lp [⏎⇥a : 0⏎⇥b : 0⏎] 10⏎cut : x y ? [⏎⇥q : x / 2⏎⇥r : x % 2⏎⇥s : x / y⏎]⏎cut 7 2⏎cut 7 0⏎(cut 7 0) ' r⏎((cut 7 0) ' s) + 1",
  // 左は無いかもしれず、右は必ず在る
  "p :⏎⇥a : 3 < 2⏎⇥b : 4⏎⏎q :⏎⇥a : 5⏎⇥c : 7⏎⏎mix : x y ? [⏎⇥s : (x ' a) + (y ' c)⏎⇥t : (y ' c) - (x ' a)⏎⇥u : (x ' a) * (y ' c)⏎]⏎mix p q⏎mix q q⏎[((p ' a) + (q ' c)) ((q ' a) + (q ' c))]⏎z : n ? n > 9⏎(z 3) + (q ' c * 2)⏎(z 12) + (q ' c * 2)",
  // 無いかもしれない欄。ほかの構造体の、同じ名前の欄も
  "p :⏎⇥a : 3 < 2⏎⇥b : 5⏎⏎ra : s ? (s ' a) + 1⏎rb : s ? (s ' b) + 1⏎ra p⏎rb p⏎p ' a⏎(p ' a) | 8⏎q :⏎⇥a : 4⏎⇥b : 6⏎⇥c : 7⏎⏎ra q⏎(q ' a) + (q ' c)⏎both : s ? (s ' a) & (s ' b)⏎both q⏎both p",
  "mk : x y ? [⏎⇥lo : x < y⏎⇥hi : y⏎]⏎lo : s ? s ' lo⏎hi : s ? s ' hi⏎lo (mk 1 2)⏎lo (mk 2 1)⏎hi (mk 2 1)⏎(lo (mk 2 1)) + 3⏎(lo (mk 1 2)) + 3⏎w : x ? [⏎⇥q : x⏎⇥r : x + 1⏎]⏎(w 3) ' q⏎(w 3) ' r⏎sum : s ? (s ' q) + (s ' r)⏎sum (w 3)⏎sum (w (3 < 2))",
  // 撒いた欄
  "base :⏎⇥a : 1⏎⇥b : 2⏎⏎set : x ? [⏎⇥a : x⏎⇥base~⏎]⏎(set 9) ' a⏎(set 9) ' b⏎get : s ? (s ' a) * 10 + (s ' b)⏎get (set 9)⏎get base⏎void :⏎⇥a : 2 < 1⏎⇥b : 3⏎⏎put : x ? [⏎⇥c : x⏎⇥void~⏎]⏎see : s ? (s ' a) | (s ' c)⏎see (put 4)",
  // 器の欄
  "box :⏎⇥xs : [1 2 3]⏎⇥name : `ab`⏎⏎at : s i ? s ' xs ' (i)⏎len : s ? ||s ' xs||⏎at box 1⏎at box 7⏎(at box 7) + 1⏎len box⏎tag : s ? s ' name⏎tag box⏎[(tag box)~ \\c]",
  // 定義の値を読む
  "k : 3 + 4⏎n : 3 < 2⏎t : k * 2⏎f : x ? x + k⏎g : x ? x + n⏎f 1⏎g 1⏎t⏎t + n⏎h : x ? (x < t) & k⏎h 5⏎h 50",
].map((s) => s.split("⏎").join("\n").split("⇥").join("\t") + "\n");

/** 乱数の、小さな関数のプログラムを count 本。N は数、C は文字、S は文字列、L は数の並び、P と Q は構造体（欄 a と b、欄 a と b と c）。real は、小数も書くか。 */
export function opens(seed, count, real) {
  const rnd = dice(seed);
  const pick = (xs) => xs[rnd(xs.length)];
  const letter = () => pick([..."abcdefgh"]);
  const point = { N: () => pick([`${rnd(9)}`, `${rnd(30)}`, real ? `${rnd(6)}.5` : `${rnd(6)}`]), C: () => `\\${letter()}`, S: () => `\`${letter()}${letter()}${rnd(2) ? letter() : ""}\``, L: () => `[${point.N()} ${point.N()}${rnd(2) ? ` ${point.N()}` : ""}]`, P: () => pick(["p0", "p1"]), Q: () => pick(["q0", "q1"]) };
  const make = (t, d, mouths, made) => {
    const own = mouths.filter((m) => m[0] === t.toLowerCase());
    const near = () => (own.length && rnd(6) ? pick(own) : point[t]());
    if (d <= 0) return near();
    const go = (k, e = d - 1) => make(k, e, mouths, made);
    const callee = made.filter((f) => f.result === t);
    if (callee.length && rnd(5) < 2) { const f = pick(callee); return `(${f.name} ${f.types.map((k, i) => (f.loop && i === 0 ? `${rnd(4)}` : go(k, Math.min(d - 1, rnd(3))))).join(" ")})`; }
    if (t === "N")
      return pick([near, () => `(${go("N")} + ${go("N")})`, () => `(${go("N")} - ${go("N")})`, () => `(${go("N")} * ${go("N")})`, () => `(${go("N")} / ${pick(["4", "2", real ? "0.5" : "3", go("N")])})`, () => `(${go("N")} % ${pick(["3", "5", go("N")])})`, () => `(${go("N")} ${pick(["<", ">", "<=", ">=", "=", "!="])} ${go("N")})`, () => `(${go("N")} ${pick(["<", ">"])} ${go("N")})`, () => `((${go("N")} ${pick(["<", ">"])} ${go("N")}) | ${go("N")})`, () => `((${go("N")} > ${go("N")}) & ${go("N")})`, () => `(${go("C")} - ${go("C")})`, () => `||${go("S")}||`, () => `||${go("N").replace(/^\|.*$/, "($&)")}||`, () => `(${go("L")} ' ${pick(["0", "1", "-1", "2"])})`, () => `(${go("P")} ' ${pick(["a", "b"])})`, () => `(${go("Q")} ' ${pick(["a", "b", "c"])})`, () => `(-${go("N")})`])();
    if (t === "C") return pick([near, near, () => `(${go("C")} + ${pick(["1", "2"])})`, () => `(${go("S")} ' ${pick(["0", "1", "-1", "2"])})`, () => `(${go("C")} ${pick(["<", ">="])} ${go("C")})`, () => `((${go("N")} < ${go("N")} & ${go("C")}) | ${go("C")})`])();
    if (t === "S") return pick([near, near, () => `[${go("S")} ${go("C")}]`, () => `(${go("S")} ' 1~)`])();
    if (t === "L") return pick([near, near, () => `[${go("N")} ${go("N")}]`, () => `[${go("L")} ${go("N")}]`, () => `(${go("L")} ' 1~)`])();
    return near();
  };
  const made1 = (k, made) => {
    const loop = rnd(5) === 0;
    const types = [...(loop ? ["N"] : []), ...Array.from({ length: 1 + rnd(3) }, () => pick("NNNNNCSLPQ"))];
    const mouths = types.map((t, i) => `${t.toLowerCase()}${i}x`);
    const f = { name: `f${k}`, types, result: pick("NNNNNNCCSL"), loop };
    const value = (d) => make(f.result, d, mouths, made);
    const test = () => pick([() => `${make("N", 1, mouths, made)} ${pick(["<", ">", ">="])} ${make("N", 1, mouths, made)}`, () => `!(${make("N", 1, mouths, made)} < ${make("N", 1, mouths, made)})`])();
    const again = () => mouths.map((m, i) => (i === 0 ? "(n0x - 1)" : make(types[i], 1, mouths, made))).join(" ");
    const body = loop ? [`n0x < 1 : ${value(1)}`, f.result === "N" ? `(f${k} ${again()}) ${pick(["+", "-"])} ${value(2)}` : `f${k} ${again()}`] : rnd(3) ? [] : Array.from({ length: 1 + rnd(2) }, () => `${test()} : ${value(1)}`);
    const text = body.length ? `${f.name} : ${mouths.join(" ")} ?\n${[...body, ...(loop || rnd(5) === 0 ? [] : [value(1)])].map((b) => `\t${b}\n`).join("")}` : `${f.name} : ${mouths.join(" ")} ? ${value(1 + rnd(2))}\n`;
    made.push(f);
    return text;
  };
  const field = (weak) => (weak ? pick([`${rnd(5)} < ${rnd(5)}`, `${rnd(5)} / ${rnd(3)}`]) : pick([point.N, () => `${rnd(9)} + ${rnd(5)}`, () => `${rnd(30)} ${pick(["/", "%"])} ${1 + rnd(6)}`])());
  const program = () => {
    const made = [];
    const weak = rnd(3) === 0; // 欄 a が、無いかもしれない
    const late = rnd(3) === 0; // 欄 c が、無いかもしれない
    const two = (x) => `${x} :\n\ta : ${field(weak)}\n\tb : ${point.N()}\n`;
    const three = (x) => `${two(x)}\tc : ${field(late)}\n`;
    const defs = [two("p0"), two("p1"), three("q0"), three("q1")].join("\n");
    const rows = Array.from({ length: 2 + rnd(4) }, (_, k) => made1(k, made));
    const asks = made.flatMap((f) => [0, 1, 2].map((n) => `${f.name} ${f.types.map((t, i) => (f.loop && i === 0 ? `${rnd(4)}` : n === 2 ? make(t, 1, [], made) : point[t]())).join(" ")}`));
    return `${defs}\n${rows.join("\n")}\n${asks.join("\n")}\n`;
  };
  return Array.from({ length: count }, program);
}
