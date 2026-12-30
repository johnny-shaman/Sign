/**
 * 型と区間。型はコンパイルの間だけ在り、出した ASM には1つも残らない。
 *
 * 型は書いた人から受け取らない。値の生まれ（字面・演算子・器の形）から出して、枝の合う所で合わせる（join）だけで全部決まる。
 * 種類は Lambek の席（`ReturnDispatch.lean` の Seat）に合わせた：点（Int・Float・Char）、番地の範囲（List）、積（Tup・Struct）、関数。
 * 関数は種類でなく値（どの木か）で持つので、ここには無い（elaborate.js の fn）。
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

export const NEVER = { k: "never" }; // 返らない・まだ決まっていない（不動点の出発点）
export const VOID = { k: "void" }; // `!_`
export const ONE = { k: "one" }; // 在ることだけ（`!x` が立った時。語を持たない）
export const INT = { k: "int" };
export const FLOAT = { k: "float" };
export const CHAR = { k: "char" };
export const list = (el) => ({ k: "list", el });
export const tup = (ts) => ({ k: "tup", ts });
export const struct = (names, ts) => ({ k: "struct", names, ts });

export function typeKey(t) {
  switch (t.k) {
    case "list":
      return `[~${typeKey(t.el)}]`;
    case "tup":
      return `[${t.ts.map(typeKey).join(" ")}]`;
    case "struct":
      return `[${t.names.map((n, i) => `${n}:${typeKey(t.ts[i])}`).join(" ")}]`;
    default:
      return t.k;
  }
}
export const sameType = (a, b) => typeKey(a) === typeKey(b);

/** 値がレジスタに持つ語の級。"g" は汎用レジスタ、"x" は浮動小数点レジスタ。List は（頭の番地, 終わりの番地）。 */
export function words(t) {
  switch (t.k) {
    case "int":
    case "char":
      return ["g"];
    case "float":
      return ["x"];
    case "list":
      return ["g", "g"];
    case "tup":
    case "struct":
      return t.ts.flatMap(words);
    default:
      return [];
  }
}

/** 器の中の1要素の大きさ（バイト）。Char だけが詰まる（1）。積の中の語は 8 ずつ並ぶ。 */
export const sizeOf = (t) => (t.k === "char" ? 1 : 8 * words(t).length);
/** 器の中の1要素の語の置き場：{ off, c, size }。 */
export const layout = (t) => (t.k === "char" ? [{ off: 0, c: "g", size: 1 }] : words(t).map((c, i) => ({ off: 8 * i, c, size: 8 })));

export const hasList = (t) => t.k === "list" || ((t.k === "tup" || t.k === "struct") && t.ts.some(hasList));

/** 2つの道の型を合わせる。`!_` と「返らない」はどちらの型にも合う。`[x] ≅ x` なので、点と器は器に合う。 */
export function join(a, b, line) {
  if (a.k === "never" || a.k === "void") return b.k === "never" ? a : b;
  if (b.k === "never" || b.k === "void") return a;
  if (sameType(a, b)) return a;
  if (a.k === "list" || b.k === "list") {
    const [l, o] = a.k === "list" ? [a, b] : [b, a];
    if (o.k === "list") return list(join(l.el, o.el, line));
    if (o.k === "tup" && !(l.el.k === "tup" && sameType(l.el, o))) return list(o.ts.reduce((x, y) => join(x, y, line), l.el));
    return list(join(l.el, o, line));
  }
  if (a.k === "tup" && b.k === "tup") {
    if (a.ts.length === b.ts.length) return tup(a.ts.map((t, i) => join(t, b.ts[i], line)));
    return list([...a.ts, ...b.ts].reduce((x, y) => join(x, y, line)));
  }
  if (a.k === "tup" || b.k === "tup") {
    const [t, o] = a.k === "tup" ? [a, b] : [b, a];
    if (o.k !== "struct") return list(t.ts.reduce((x, y) => join(x, y, line), o));
  }
  throw new NotYet(`型の違う2つの道（${showType(a)} と ${showType(b)}）の合流`, line);
}

const NAMES = { int: "Int", float: "Float", char: "Char", never: "返らない", void: "!_", one: "_" };
export function showType(t) {
  if (t.k === "list") return t.el.k === "char" ? "String" : `[~${showType(t.el)}]`;
  if (t.k === "tup") return `[${t.ts.map(showType).join(" ")}]`;
  if (t.k === "struct") return `[${t.names.map((n, i) => `${n}:${showType(t.ts[i])}`).join(" ")}]`;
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
