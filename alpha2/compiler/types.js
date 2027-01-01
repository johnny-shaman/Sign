/**
 * 型と区間。型はコンパイルの間だけ在り、出した ASM には1つも残らない。
 *
 * 型は書いた人から受け取らない。値の生まれ（字面・演算子・器の形）から出して、枝の合う所で合わせる（join）だけで全部決まる。
 * 種類は Lambek の席（`ReturnDispatch.lean` の Seat）に合わせた：点（Int・UInt・Float・Char・番地）、番地の範囲（List）、積（Tup・Struct）、関数。
 * 関数は種類でなく値（どの木か）で持つ（elaborate.js の fn）。欄にしまう時と `$` で持ち上げた時だけ、木を鍵に、束ねた値を語にして、ここの型になる。
 */
import { OperationError } from "../javascript/errors.js";

/** まだ持っていない形。黙って違う答えを出さずに、行を名指しして止める（値の段の V12 と同じ役）。 */
export class NotYet extends OperationError {
  constructor(what, line) {
    super(`コンパイラは、まだ${what}を持っていません。`, { reason: "compile-not-yet" });
    this.what = what;
    if (line !== undefined) this.line = line;
  }
}

/** 的の機械が持っていない物（option.ms の layer）。 */
export class Beyond extends OperationError {
  constructor(text, line) {
    super(`浮動小数点の無い機械（option.ms の layer が 0 か 1）では、小数 \`${text}\` を持てません。`, { reason: "compile-beyond-layer" });
    if (line !== undefined) this.line = line;
  }
}

/** Char の幅を変えてやり直す合図（字面か計算が ASCII の外へ出た）。 */
export class Widen extends Error {}
/** 書き写しで式が大きくなりすぎた合図。大きい被演算子を呼び出しに分けて、始めからやり直す。 */
export class TooBig extends Error {}

export const NEVER = { k: "never" }; // 返らない・まだ決まっていない（不動点の出発点）
export const VOID = { k: "void" }; // `!_`
export const ONE = { k: "one" }; // 在ることだけ（`!x` が立った時。語を持たない）
export const INT = { k: "int" };
export const UINT = { k: "uint" }; // `0r…`・`0b…`。2^64 で回る
export const ADDR = { k: "addr" }; // `0x…`。番地どうしの足し引きと比べだけが在る
export const FLOAT = { k: "float" };
export const CHAR = { k: "char" };
export const list = (el) => ({ k: "list", el });
export const tup = (ts) => ({ k: "tup", ts });
export const struct = (names, ts) => ({ k: "struct", names, ts });
/** 構造体の欄のうち、走るまで在るか分からない物。語は、在るかの印（0 か 1）と、在る時の値。いつも無い欄の型は VOID（語は無い）。 */
export const opt = (t) => ({ k: "opt", of: t, ts: [INT, t] });
/** 解の無い（かもしれない）欄の席があるか。 */
export const gaps = (t) => t.k === "struct" && t.ts.some((u) => u.k === "void" || u.k === "opt");
/**
 * 範囲。要素を並べずに、いまの値・刻み・終わりだけを持つ（語は ts の順）。op は次の値の作り方で、"~" は終わりへ向かって1つずつ。
 * 刻みが字面なら型の側に持つ（lit）。終わりが無ければ閉じていない（closed が偽）。
 */
export const range = (op, el, { lit = null, by = null, closed = true } = {}) => ({ k: "range", op, el, lit, closed, ts: [el, ...(op === "~" || lit !== null ? [] : [by]), ...(closed ? [el] : [])] });
/** 関数を値として運ぶ時の型。k は "code"（欄の関数）か "ref"（`$` で持ち上げた番地）。語は束ねた値だけで、どの関数かは型が持つ。 */
export const code = (k, key, ts, make, name) => ({ k, key, ts, make, name });

export function typeKey(t) {
  switch (t.k) {
    case "list":
      return `[~${typeKey(t.el)}]`;
    case "tup":
      return `[${t.ts.map(typeKey).join(" ")}]`;
    case "struct":
      return `[${t.names.map((n, i) => `${n}:${typeKey(t.ts[i])}`).join(" ")}]`;
    case "opt":
      return `${typeKey(t.of)}?`;
    case "range":
      return `${typeKey(t.el)}~${t.op}${t.lit ?? "?"}${t.closed ? "~" : ""}`;
    case "code":
    case "ref":
      return `${t.k}<${t.key}>`;
    default:
      return t.k;
  }
}
export const sameType = (a, b) => typeKey(a) === typeKey(b);

/**
 * プレフィックスの無い数は、倍精度の浮動小数点（利用者 2027-01-01「一番理想的なのは、通常の数値リテラルならばNumPyやjavascriptのそれと同一となります。」）。
 * 浮動小数点の無い機械（option.ms の layer 0・1）でだけ、64 bit の Int になる（real が偽）。
 *
 * 浮動小数点の数のうち、±2^53 の整数と分かっている物は、整数のまま持つ（INT）。この中の整数は、どれも倍精度でそのまま表せるので、どちらで持っても答えは同じ。
 * 出るかもしれない計算は、始めから浮動小数点でする（numbers.js の plainArith）。だから INT と FLOAT は、機械での持ち方が違うだけの、同じ数。
 */
let real = true;
export const setReal = (on) => (real = on);
export const isReal = () => real;
export const WHOLE = 1n << 53n;
/** 64 bit の整数の語（ビットの演算の被演算子や、プレフィックスの付いた数へ合わせる数）。±2^53 に収まるとは限らない。 */
export const WORD = { k: "int", word: true };
const plain = (t) => t.k === "int" || t.k === "float";
/** 持ち方が違うだけの、同じ数の型か。 */
export const kin = (a, b) => real && plain(a) && plain(b);
/** 並びの要素が全部そろう型。そろわなければ null。 */
export const common = (ts) => (ts.every((t) => sameType(t, ts[0])) ? ts[0] : ts.every((t) => kin(t, ts[0])) ? FLOAT : null);

/** 値がレジスタに持つ語の級。"g" は汎用レジスタ、"x" は浮動小数点レジスタ。List は（頭の番地, 終わりの番地）。 */
export function words(t) {
  switch (t.k) {
    case "int":
    case "uint":
    case "addr":
    case "char":
      return ["g"];
    case "float":
      return ["x"];
    case "list":
      return ["g", "g"];
    default:
      return t.ts ? t.ts.flatMap(words) : [];
  }
}

/** 文字列の1文字の幅（バイト）。プログラムの中の Char が全部 ASCII と分かれば 1、そうでなければ 4。 */
let charBytes = 1;
export const setCharBytes = (n) => (charBytes = n);
export const charTop = () => (charBytes === 1 ? 127n : 0x10ffffn);
/** 器の中の1要素の大きさ（バイト）。Char だけが詰まる。積の中の語は 8 ずつ並ぶ。 */
export const sizeOf = (t) => (t.k === "char" ? charBytes : 8 * words(t).length);
/** 器の中の1要素の語の置き場：{ off, c, size }。 */
export const layout = (t) => (t.k === "char" ? [{ off: 0, c: "g", size: charBytes }] : words(t).map((c, i) => ({ off: 8 * i, c, size: 8 })));

/** 番地（`0x…` と、`$f` の関数の番地）を、中のどこかに持つ型か。 */
export const holdsAddress = (t) => t.k === "addr" || t.k === "ref" || (t.ts || [t.el].filter(Boolean)).some(holdsAddress);
export const hasList = (t) => t.k === "list" || (!!t.ts && t.ts.some(hasList));
export const isText = (t) => t.k === "list" && t.el.k === "char";
/** 並びの階。数・文字・構造体・関数は 0、その並びは 1、並びの並びは 2。 */
export const tier = (t) => (t.k === "list" ? 1 + tier(t.el) : t.k === "tup" ? 1 + Math.max(0, ...t.ts.map(tier)) : t.k === "range" ? 1 : 0);
/** 数か文字か番地（語1つの点）。 */
export const isPoint = (t) => ["int", "uint", "float", "char", "addr"].includes(t.k);

export const sameNames = (a, b) => a.names.length === b.names.length && a.names.every((n, i) => n === b.names[i]);
/**
 * 構造体 a の欄ごとに、突き合わせる b の欄の番号。名前の付いた欄は同じ名前どうし（書いた順に依らない）、鍵の無い要素は書いた順に。
 * 欄の名前がそろわなければ null。
 */
export function facing(a, b) {
  if (a.names.length !== b.names.length) return null;
  const bare = b.names.flatMap((n, i) => (n === null ? [i] : []));
  const to = a.names.map((n) => (n === null ? bare.shift() ?? -1 : b.names.indexOf(n)));
  return to.includes(-1) ? null : to;
}
/** 欄の席どうし。片方の道に解が無ければ、走るまで在るか分からない欄になる。 */
function joinSeat(a, b, line) {
  if (sameType(a, b)) return a;
  const bare = (t) => (t.k === "opt" ? t.of : t);
  if (a.k === "void" || b.k === "void") return opt(bare(a.k === "void" ? b : a));
  return a.k === "opt" || b.k === "opt" ? opt(join(bare(a), bare(b), line)) : join(a, b, line);
}

/** 2つの道の型を合わせる。`!_` と「返らない」はどちらの型にも合う。階が違えば、浅い方を丸ごと1つの要素に上げる。 */
export function join(a, b, line) {
  if (a.k === "never" || a.k === "void") return b.k === "never" ? a : b;
  if (b.k === "never" || b.k === "void") return a;
  if (sameType(a, b)) return a;
  if (kin(a, b)) return FLOAT;
  if (a.k === "code" && b.k === "code" && alike(a, b)) return merged(a, b, line);
  if (a.k === "struct" && b.k === "struct" && sameNames(a, b)) return struct(a.names, a.ts.map((t, i) => joinSeat(t, b.ts[i], line)));
  // 閉じた範囲は、要素を並べた器と同じ物。
  if (a.k === "range" && a.closed) return join(list(a.el), b, line);
  if (b.k === "range" && b.closed) return join(a, list(b.el), line);
  const inner = (t) => (t.k === "list" ? [t.el] : t.ts);
  const row = (t) => t.k === "list" || t.k === "tup";
  if (row(a) || row(b)) {
    const [ta, tb] = [tier(a), tier(b)];
    if (a.k === "tup" && b.k === "tup" && ta === tb && a.ts.length === b.ts.length) return tup(a.ts.map((t, i) => join(t, b.ts[i], line)));
    const [hi, lo] = ta >= tb ? [a, b] : [b, a];
    return list([...(ta === tb ? inner(lo) : [lo]), ...inner(hi)].reduce((x, y) => join(x, y, line)));
  }
  throw new NotYet(`型の違う2つの道（${showType(a)} と ${showType(b)}）の合流`, line);
}

/** 束ねた数の持ち方（INT か FLOAT か）だけが違う、同じ関数か。 */
const HELD = /\b(int|float)\b/g;
const alike = (a, b) => real && a.ts.length === b.ts.length && a.key.replace(HELD, "#") === b.key.replace(HELD, "#");
function merged(a, b, line) {
  const ts = a.ts.map((t, i) => join(t, b.ts[i], line));
  const held = b.key.match(HELD);
  let i = 0;
  const key = a.key.replace(HELD, (w) => (held[i++] === w ? w : "float"));
  return code("code", key, ts, (take) => ((j) => a.make(() => take(ts[j++])))(0), a.name);
}

const NAMES = { int: "Int", uint: "UInt", addr: "番地", float: "Float", char: "Char", never: "返らない", void: "!_", one: "_" };
export function showType(t) {
  if (t.k === "list") return t.el.k === "char" ? "String" : `[~${showType(t.el)}]`;
  if (t.k === "tup") return `[${t.ts.map(showType).join(" ")}]`;
  if (t.k === "struct") return `[${t.names.map((n, i) => `${n}:${showType(t.ts[i])}`).join(" ")}]`;
  if (t.k === "opt") return `${showType(t.of)}?`;
  if (t.k === "range") return `${showType(t.el)} の範囲`;
  if (t.k === "code") return "関数";
  if (t.k === "ref") return "関数の番地";
  return NAMES[t.k];
}

// ---------------------------------------------------------------------------
// 区間（Int の値が居る所）。枝の条件が立った証拠を持ち歩いて、溢れない演算の検査を消すためだけに使う。
// ---------------------------------------------------------------------------

export const INT_MIN = -(1n << 63n);
export const INT_MAX = (1n << 63n) - 1n;
export const FULL = { lo: INT_MIN, hi: INT_MAX, nz: false };
export const point = (v) => ({ lo: v, hi: v, nz: v !== 0n });
export const nonZero = (r) => r.nz || r.lo > 0n || r.hi < 0n;
const min = (...xs) => xs.reduce((a, b) => (b < a ? b : a));
const max = (...xs) => xs.reduce((a, b) => (b > a ? b : a));
export const hull = (a, b) => ({ lo: min(a.lo, b.lo), hi: max(a.hi, b.hi), nz: nonZero(a) && nonZero(b) });

/** 値の段と同じ、0 へ切り捨てる割り算（BigInt の `/`）の区間を含めた、算術の答えの区間。ov は 64 bit に入らない値があり得るか。 */
export function arithRange(sym, a, b) {
  let r;
  if (sym === "+") r = { lo: a.lo + b.lo, hi: a.hi + b.hi };
  else if (sym === "-") r = { lo: a.lo - b.hi, hi: a.hi - b.lo };
  else if (sym === "*") {
    const c = [a.lo * b.lo, a.lo * b.hi, a.hi * b.lo, a.hi * b.hi];
    r = { lo: min(...c), hi: max(...c) };
  } else if (sym === "/") {
    const m = max(a.lo < 0n ? -a.lo : a.lo, a.hi < 0n ? -a.hi : a.hi);
    // 割る数が 1 以上だけなら符号は割られる数のまま、大きさは増えない。
    r = b.lo >= 1n ? { lo: min(a.lo / b.lo, a.lo / b.hi), hi: max(a.hi / b.lo, a.hi / b.hi) } : { lo: -m, hi: m };
    if (b.lo >= 1n || b.hi < -1n) r.lo = max(r.lo, INT_MIN);
  } else {
    // 余りの符号は割られる数、大きさは割る数より小さい。
    const m = max(b.lo < 0n ? -b.lo : b.lo, b.hi < 0n ? -b.hi : b.hi) - 1n;
    r = { lo: a.lo >= 0n ? 0n : max(a.lo, -m), hi: a.hi <= 0n ? 0n : min(a.hi, m) };
  }
  const ov = r.lo < INT_MIN || r.hi > INT_MAX;
  return { r: { lo: max(r.lo, INT_MIN), hi: min(r.hi, INT_MAX), nz: false }, ov };
}

/** `a sym b` が立った（立たなかった）後の2つの区間。どちらかが空なら null（その枝は来ない）。 */
export function refine(sym, a, b, holds) {
  const NOT = { "<": ">=", "<=": ">", ">": "<=", ">=": "<", "=": "!=", "!=": "=" };
  const s = holds ? sym : NOT[sym];
  let x = { ...a };
  let y = { ...b };
  if (s === "<") (x.hi = min(x.hi, y.hi - 1n)), (y.lo = max(y.lo, a.lo + 1n));
  else if (s === "<=") (x.hi = min(x.hi, y.hi)), (y.lo = max(y.lo, a.lo));
  else if (s === ">") (x.lo = max(x.lo, y.lo + 1n)), (y.hi = min(y.hi, a.hi - 1n));
  else if (s === ">=") (x.lo = max(x.lo, y.lo)), (y.hi = min(y.hi, a.hi));
  else if (s === "=") x = y = { lo: max(a.lo, b.lo), hi: min(a.hi, b.hi), nz: a.nz || b.nz };
  else {
    const cut = (p, q) => {
      if (q.lo !== q.hi) return;
      if (q.lo === 0n) p.nz = true;
      if (p.lo === q.lo) p.lo += 1n;
      if (p.hi === q.lo) p.hi -= 1n;
    };
    cut(x, b);
    cut(y, a);
  }
  if (x.lo > x.hi || y.lo > y.hi) return null;
  return [x, y];
}
