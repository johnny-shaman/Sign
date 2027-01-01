/**
 * 型の付いた木（コンパイラの真ん中で持つ、ただ1つの形）。
 *
 * 書いた行の木を、値の段と同じ順に左から畳んで、呼ぶ関数と型が決まった所だけを書き直した物。命令の列には均さない。
 *
 * 評価の出口は2つある：在る（値を持って次へ）と、無い（`!_`、もう片方の道へ）。無いことを表す値や印は作らず、道の行き先だけで持つ。
 * 口（仮引数）に来た値はいつも在る。無い値は口へ渡る前に、生まれた所の枝が運んでいる。
 *
 * 原子（語1つ）：
 *   { a: "i", v }       Int・Char の字面（BigInt）
 *   { a: "f", v }       Float の字面
 *   { a: "v", p }       仮の席 p（{ id, c, nw }。c は級、nw はこの関数が作った器を指すか）
 *   { a: "l", label, off } 置いてある字面の番地
 *
 * 節：
 *   val  { d }                    在る値 d（{ t, p: 原子の列 }）が答え。me は、器が空かもしれない（空なら無い）
 *   void                          無い
 *   fn   { d }                    関数が答え（コンパイルの間だけ在る）
 *   stop { why, line }            まだ持っていない形に走っている時に来たら、名指しして止まる
 *   prim { op, args, … }          命令1つか2つの計算。mv なら無い出口もある（溢れ・0 除算）。io なら外の番地の読み書き（ld・st）
 *   store { label, off, args }    定義の置き場に、語を1つ置く
 *   cmp  { op, args, c }          比べ。値は持たず、在る・無いの2つの出口だけ
 *   call { spec, args }           呼び出し（pins は、足し上げの輪が積んで持つ引数。accumulate.js）
 *   ext  { name, args }           ランタイムの呼び出し（外へ書く・Float の冪と余り）
 *   note { id }                   information の印を1つ立てる（無い道の途中に置く。書くのは行の終わり）
 *   cut  { id }                   走っている行をここで打ち切る（答えは `!_`。まだ引けない定義の名前を引いた時）
 *   build { el, items }           器を1つ、要素を前から置いて作る
 *   bind { x, e, k, a }           e が在れば席 x に置いて k へ、無ければ a へ（a が null なら e はいつも在る）
 */
import { NEVER, VOID, ONE, join, words, hull, FULL, point, sameType } from "./types.js";

let ids = 0;
export const seat = (c, nw = false) => ({ id: ++ids, c, nw });
export const I = (v) => ({ a: "i", v: BigInt(v) });
export const F = (v) => ({ a: "f", v });
export const V = (p) => ({ a: "v", p });
export const L = (label, off = 0) => ({ a: "l", label, off });
export const isNew = (at) => at.a === "v" && at.p.nw;
export const sameAtom = (x, y) =>
  x.a === y.a && (x.a === "v" ? x.p === y.p : x.a === "l" ? x.label === y.label && x.off === y.off : x.a === "f" ? Object.is(x.v, y.v) : x.v === y.v);

/** 枝の証拠。席の id → 区間（Int）か、器が空でない（ne）・空（em）。書き換えずに足す。 */
export class Facts {
  constructor(m = new Map()) {
    this.m = m;
  }
  get(at) {
    if (at.a === "i") return point(at.v);
    return (at.a === "v" && this.m.get(at.p.id)) || FULL;
  }
  with(at, fact) {
    if (at.a !== "v" || !fact) return this;
    const m = new Map(this.m);
    m.set(at.p.id, fact);
    return new Facts(m);
  }
}

const EMPTY = new Set();
/** 節の中で使われて、節の外で決まった席の id。 */
export function fv(n) {
  if (!n) return EMPTY;
  if (n.fv) return n.fv;
  const s = new Set();
  const add = (at) => at.a === "v" && s.add(at.p.id);
  const all = (m) => fv(m).forEach((id) => s.add(id));
  switch (n.n) {
    case "val":
      n.d.p.forEach(add);
      break;
    case "prim":
    case "cmp":
    case "call":
    case "ext":
    case "store":
      n.args.forEach(add);
      if (n.pins) n.pins.forEach(add);
      break;
    case "fn":
      if (n.held) n.held().forEach(add); // 関数が捕まえている値
      break;
    case "build":
      for (const it of n.items) it.e ? all(it.e) : it.p.forEach(add);
      break;
    case "bind":
      all(n.k);
      for (const p of n.x) s.delete(p.id);
      all(n.e);
      if (n.a) all(n.a);
      break;
  }
  return (n.fv = s);
}

/** 場所か番地の先を、読み書きする節か（答えを使わなくても消せない）。 */
export const acts = (n) => n.n === "store" || (n.n === "prim" && !!n.io);
/** 副作用も無い出口も持たない計算か（答えを使わないなら消せる）。 */
const pure = (e) => e.n === "prim" && !e.mv && !e.io;

export const val = (d, facts, me = false) => ({ n: "val", d, t: d.t, mv: me, me, facts });
export const nothing = (facts) => ({ n: "void", t: VOID, mv: true, facts });
export const one = (facts) => val({ d: "val", t: ONE, p: [] }, facts);
export const stop = (why, line) => ({ n: "stop", why, line, t: NEVER, mv: false });
export const cut = (id) => ({ n: "cut", id, t: NEVER, mv: false });
/** 続きの無い節か（まだ持っていない形か、行の打ち切り）。 */
export const ends = (n) => n.n === "stop" || n.n === "cut";

export function bind(x, e, k, a, line) {
  // 答えがそのまま e の答えなら、包まない（末尾の呼び出しが末尾のまま残る）。
  if (e.n !== "cmp" && k.n === "val" && !k.me && k.d.p.length === x.length && x.length > 0 && k.d.p.every((at, i) => at.a === "v" && at.p === x[i]) && (!a || a.n === "void")) {
    if (sameType(k.t, e.t)) return e;
    if (e.n === "prim") return { ...e, t: k.t }; // 同じ語を、別の型として読む（文字の番号と Int など）
  }
  if (pure(e) && x.every((p) => !fv(k).has(p.id))) return k;
  return { n: "bind", x, e, k, a, t: a ? join(k.t, a.t, line) : k.t, mv: k.mv || (!!a && a.mv) };
}

/** 答えの出る所（末尾）の節を順に渡す。 */
export function leaves(n, f) {
  if (n.n === "bind") {
    leaves(n.k, f);
    if (n.a) leaves(n.a, f);
  } else f(n);
}
/** 節の中の全部の節を渡す（末尾の呼び出しは tail = true）。 */
export function walk(n, f, tail = true) {
  if (!n) return;
  f(n, tail);
  if (n.n === "bind") {
    walk(n.e, f, false);
    walk(n.k, f, tail);
    walk(n.a, f, tail);
  } else if (n.n === "build") for (const it of n.items) it.e && walk(it.e, f, false);
}

/** 答えの Int の区間（1語の Int の時だけ）。 */
export function rangeOf(n, facts) {
  let r = null;
  leaves(n, (m) => {
    if (m.n === "void" || ends(m)) return;
    const x = m.n === "val" && m.d.p.length === 1 ? (m.facts || facts).get(m.d.p[0]) : m.n === "prim" && m.r ? m.r : FULL;
    r = r ? hull(r, x) : x;
  });
  return r || FULL;
}

export const fresh = (t, nw = false) => {
  const x = words(t).map((c) => seat(c, nw));
  return { x, d: { d: "val", t, p: x.map(V) } };
};
