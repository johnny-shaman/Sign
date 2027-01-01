/**
 * 点（プレフィックスの無い数・UInt・Char・番地）の計算と比べ。Elaborator に足す部品（elaborate.js の終わりで混ぜる）。
 *
 * どの演算も、在る値を2つ受け取って、答えの節を返す。片方が無い時の行き先は、演算ごとに infix が決めている（ここには来ない）。
 * プレフィックスの無い数は浮動小数点で、整数と分かる物だけを INT で持つ（types.js の real）。プレフィックスの付いた数と混ぜたら、付いた方に合わせる：
 * UInt とは UInt（2^64 で回る）、Char との足し引きは Char、番地の数倍は番地で、付かない方は四捨五入して整数で入る。
 * 番地と数の混ぜ、器どうしの算術には射が無いので `!_`。ただし長さ 1 の器は中の値と同じ（`[x] ≅ x`）なので、長さを見てから決める。
 */
import {
  NotYet, Widen, VOID, INT, UINT, ADDR, FLOAT, CHAR, WORD, WHOLE, INT_MIN, INT_MAX, list, sameType, kin, isReal, facing, isPoint, isText, charTop, arithRange, refine, nonZero,
} from "./types.js";
import { power } from "../javascript/float.js";
import { I, F, nothing, one, bind as mkBind, stop, ends } from "./core.js";

export const ARITH = new Set(["+", "-", "*", "/", "%", "^"]);
export const BITS = new Set(["<<", ">>", "||", ";;", "&&"]);
export const ORDER = new Set(["<", "<=", ">", ">="]);
export const FLIP = { "<": ">", "<=": ">=", ">": "<", ">=": "<=", "=": "=", "!=": "!=" };
const NAME = { "+": "add", "-": "sub", "*": "mul", "/": "div", "%": "mod" };
const holds = (sym, x, y) => ({ "<": x < y, "<=": x <= y, ">": x > y, ">=": x >= y, "=": x === y, "!=": x !== y })[sym];

export const value = (t, p) => ({ d: "val", t, p });
const int = (v) => value(INT, [I(v)]);
const u64 = (v) => BigInt.asUintN(64, v);
const s64 = (v) => BigInt.asIntN(64, v);
const lit = (d) => (d.p[0].a === "i" ? d.p[0].v : null);
/** プレフィックスの無い数の字面 v。整数のまま持てる物は INT で持つ。 */
export const number = (v) => (Number.isInteger(v) && Math.abs(v) <= 2 ** 53 ? int(v) : value(FLOAT, [F(v)]));
/** 0 から遠い方への四捨五入（番地の要る所の決まり、AArch64 の fcvtas と同じ）。 */
const round = (v) => ((t) => (Math.abs(v - t) >= 0.5 ? t + Math.sign(v) : t))(Math.trunc(v));
const whole = (r) => r.lo >= -WHOLE && r.hi <= WHOLE;
/** 番地の演算が無くした `!_`。ふつうの `!_` と違って、どの演算でも単位にならない（R62）。 */
const gone = (facts) => ({ ...nothing(facts), was: ADDR });
/**
 * 式の型。いつも無い式でも、在ったならなった型（was）を持つ。書き写して解いても、呼んでも、答えの型が変わらないように。
 * was は、要る時にだけ調べる（関数で持つ）。
 */
export const birth = (e) => {
  if (e.t.k !== "void") return e.t;
  if (e.was) return typeof e.was === "function" ? (e.was = e.was()) : e.was;
  if (e.n === "call") {
    const { spec } = e;
    if (!spec.body || spec.asked) return e.t;
    spec.asked = true; // 自分を呼ぶ所は、ほかの道から分かる
    try {
      return birth(spec.body);
    } finally {
      spec.asked = false;
    }
  }
  if (e.n !== "bind") return e.t;
  const t = birth(e.k);
  return t.k === "void" && e.a ? birth(e.a) : t;
};
/** いつも無い節に、在ったならなった型を添える。 */
export const born = (e, was) => (e.t.k === "void" && !e.was && !ends(e) ? { ...e, was } : e);
/** 両方が在って消えた `;` の、在ったならなった型。プレフィックスの付いた方が、次の演算の法則を選ぶ。 */
export const either = (a, b) => (a.d === "fn" || b.d === "fn" ? VOID : [b, a].find((d) => ["addr", "uint", "char"].includes(d.t.k)) || a).t || VOID;
/** s と t の2つに sym を当てた答えの型。どちらかが分からなければ null。 */
export const fruit = (sym, s, t) => {
  const [a, b] = [s, t].map((x) => (x.k === "list" || x.k === "range" ? x.el : x));
  if (!isPoint(a) || !isPoint(b) || a.k === "addr" || b.k === "addr") return null;
  const k = [a.k, b.k];
  if (sym === "<<" || sym === ">>") return a.k === "uint" ? UINT : INT;
  if (k.includes("uint") && (isReal() || !k.includes("float"))) return UINT;
  if (k.includes("float") && !((sym === "+" || sym === "-") && isReal() && k.includes("char"))) return FLOAT;
  return (sym === "+" || sym === "-") && (a.k === "char") !== (b.k === "char") ? CHAR : INT;
};
const kinds = (t) => (t.k === "list" || t.k === "range" ? kinds(t.el) : t.k === "tup" ? t.ts.flatMap(kinds) : [t.k]);
const among = (k, es) => es.some((e) => kinds(birth(e)).includes(k));
/** 算術とビットの片方が無い時に、残りも消える演算か。プレフィックスの付いた数（回る `0r`・`0b` も、回らない `0x`・`0u` も）では、`!_` は吸収元（ほかの数では単位元）。 */
export const sinks = (...es) => ["addr", "uint", "char"].some((k) => among(k, es));
/** その時の、無い答え。なったはずの型を持つので、次の演算も同じ法則を選ぶ。 */
export const sunk = (sym, l, r, facts) => born(nothing(facts), () => (among("addr", [l, r]) ? ADDR : fruit(sym, birth(l), birth(r)) || VOID));

/** 21! から先は Int に入らない。UInt は回るので、66! から先はずっと 0。 */
const FACT = Array.from({ length: 171 }, () => 1n);
for (let i = 1; i < 171; i++) FACT[i] = FACT[i - 1] * BigInt(i);

export const numbers = {
  // -------------------------------------------------------------------------
  // information（V11）。無い道の頭で印を立てるだけで、書くのは行の終わり。
  // -------------------------------------------------------------------------
  note(why, node) {
    if (this.hush) return node;
    return mkBind([], { n: "note", id: this.noteId(why), t: { k: "void" }, mv: false }, node, null, this.line);
  },
  noteId(why) {
    const key = `${why}:${this.line}`;
    if (!this.notes.has(key)) this.notes.set(key, { id: this.notes.size, why, line: this.line });
    return this.notes.get(key).id;
  },
  quietly(f) {
    this.hush++;
    try {
      return f();
    } finally {
      this.hush--;
    }
  },

  // -------------------------------------------------------------------------
  // 点にそろえる
  // -------------------------------------------------------------------------
  /** 器なら、長さが 1 の時だけ中の値（`[x] ≅ x`）。ほかは none。 */
  single(d, facts, K, none = nothing) {
    if (d.d === "fn") return none(facts);
    if (isPoint(d.t)) return K(d, facts);
    if (d.t.k === "list") return this.bind(this.length(d, facts), facts, (n, f) => this.compare("=", n, int(1), f, (g) => this.load(d.p[0], 0, d.t.el, g, K), none));
    if (d.t.k === "range" && d.t.closed) {
      const r = this.parts(d);
      return this.compareTo("=", r.start, r.end, facts, (f) => K(r.start, f), none);
    }
    return none(facts);
  },
  points([a, b], facts, K, none = nothing) {
    return this.single(a, facts, (x, f) => this.single(b, f, (y, g) => K(x, y, g), none), none);
  },
  toFloat(d, facts, K) {
    if (d.t.k === "float") return K(d, facts);
    const v = lit(d);
    if (v !== null) return K(value(FLOAT, [F(Number(d.t.k === "uint" ? u64(v) : v))]), facts);
    return this.let1(this.prim(d.t.k === "uint" ? "u2f" : "i2f", d.p, FLOAT, facts, { ra: this.span(d, facts) }), facts, K);
  },
  /** プレフィックスの無い数を、64 bit の整数の語にする。四捨五入で、入らない数（無限大も）は none。 */
  toWord(d, facts, K, none = nothing) {
    if (d.t.k !== "float") return K(d, facts);
    if (d.p[0].a !== "f") return this.bind(this.prim("f2i", d.p, WORD, facts, { mv: true }), facts, K, none);
    const v = round(d.p[0].v);
    return Math.abs(v) < 2 ** 63 ? K(value(WORD, [I(v)]), facts) : none(facts);
  },
  /** 64 bit の整数の語を、プレフィックスの無い数にする。±2^53 を出うるなら、いちばん近い浮動小数点。 */
  fromWord(d, facts) {
    if (!isReal() || d.t.k !== "int") return this.leaf(d, facts);
    if (whole(this.span(d, facts))) return this.leaf(value(INT, d.p), facts);
    return this.toFloat(d, facts, (x, f) => this.leaf(x, f));
  },
  /** 2つの被演算子のうち、プレフィックスの無い小数を語にして、やり直す。 */
  asWords(a, b, facts, K, none) {
    return this.toWord(a, facts, (x, f) => this.toWord(b, f, (y, g) => K(x, y, g), none), none);
  },
  /** 片方の無い算術で残った方を、その演算の答えの型 t にそろえる（`(a / b) * 2` の 2 は、a と b が Float なら 2.000000）。 */
  rest(d, t, facts) {
    if (!t || d.d === "fn" || !isPoint(d.t) || d.t.k === t.k || t.k === "char" || kin(d.t, t)) return this.leaf(d, facts);
    if (isReal() && t.k === "float") return this.leaf(value(INT, d.p), facts);
    if (t.k === "float") return this.toFloat(d, facts, (x, f) => this.leaf(x, f));
    return this.leaf(d.t.k === "float" ? d : value(t, d.p), facts);
  },
  /** 語の値の居る所（型から分かる分も足す）。 */
  span(d, facts) {
    const r = facts.get(d.p[0]);
    const [lo, hi] = d.t.k === "char" ? [0n, charTop()] : d.t.k === "addr" ? [0n, INT_MAX] : isReal() && d.t.k === "int" && !d.t.word ? [-WHOLE, WHOLE] : [INT_MIN, INT_MAX];
    return { lo: r.lo < lo ? lo : r.lo, hi: r.hi > hi ? hi : r.hi, nz: r.nz };
  },
  /** Int の答えを Char にする。文字の番号でなければ `!_`。 */
  toChar(d, facts) {
    const r = facts.get(d.p[0]);
    if (r.hi < 0n || r.lo > 0x10ffffn) return nothing(facts);
    if (r.hi > charTop() && charTop() < 0x10ffffn) throw new Widen();
    const yes = (f) => this.leaf(value(CHAR, d.p), f);
    const high = (f) => this.compare("<", d, int(0xd800), f, yes, (g) => this.compare(">", d, int(0xdfff), g, yes, nothing));
    return this.within(d, 0n, charTop(), facts, high, nothing);
  },
  within(d, lo, hi, facts, K, none, over = none) {
    const x = value(INT, d.p);
    return this.compare(">=", x, int(lo), facts, (f) => this.compare("<=", x, int(hi), f, K, over), none);
  },

  // -------------------------------------------------------------------------
  // 算術
  // -------------------------------------------------------------------------
  arith(sym, a, b, facts) {
    if (!isPoint(a.t) || !isPoint(b.t)) return this.points([a, b], facts, (x, y, f) => this.arith(sym, x, y, f));
    const kinds = [a.t.k, b.t.k];
    if (kinds.includes("addr")) return this.addrArith(sym, a, b, facts);
    if (isReal()) {
      const letter = (sym === "+" || sym === "-") && (a.t.k === "char") !== (b.t.k === "char");
      if (kinds.includes("float") && (letter || kinds.includes("uint"))) return this.asWords(a, b, facts, (x, y, f) => this.arith(sym, x, y, f), (f) => born(nothing(f), fruit(sym, a.t, b.t)));
      if (letter) return this.bind(this.quietly(() => this.intArith(sym, a, b, facts)), facts, (d, f) => this.toChar(d, f), nothing);
      if (!kinds.includes("uint")) return this.plainArith(sym, a, b, facts);
    }
    if (kinds.includes("float")) return this.toFloat(a, facts, (x, f) => this.toFloat(b, f, (y, g) => this.floatArith(sym, x, y, g)));
    if (kinds.includes("uint")) return this.uintArith(sym, a, b, facts);
    const e = this.intArith(sym, a, b, facts);
    // 文字 ± 数 は文字、文字どうしの差と、ほかの演算の答えは数。
    if ((sym !== "+" && sym !== "-") || (a.t.k === "char") === (b.t.k === "char")) return e;
    return this.bind(e, facts, (d, f) => this.toChar(d, f), nothing);
  },
  /** プレフィックスの無い数の計算。答えが ±2^53 の整数と分かれば整数のまま、そうでなければ浮動小数点で。 */
  plainArith(sym, a, b, facts) {
    if (sym === "^") return this.plainPower(a, b, facts);
    const ints = a.t.k !== "float" && b.t.k !== "float";
    let op = (x, y, f) => this.floatArith(sym, x, y, f);
    if ((sym === "/" || sym === "%") && b.t.k !== "float") {
      // 0 かどうかは、整数のまま見る。
      const r = this.span(b, facts);
      const none = (f) => this.note("zero-division", nothing(f));
      if (r.lo === 0n && r.hi === 0n) return none(facts);
      if (!nonZero(r)) return this.compare("!=", value(INT, b.p), int(0), facts, (f) => this.plainArith(sym, a, b, f), none);
      if (sym === "/" && lit(b) === 1n) return this.leaf(a.t.k === "char" ? value(INT, a.p) : a, facts);
      if (sym === "/" && ints && lit(a) !== null && lit(b) !== null) return this.leaf(number(Number(lit(a)) / Number(lit(b))), facts);
      op = (x, y, f) => this.floatOp(sym, x.p[0], y.p[0], f);
    }
    if (ints && (sym === "%" || (sym !== "/" && whole(arithRange(sym, this.span(a, facts), this.span(b, facts)).r)))) return this.intArith(sym, a, b, facts);
    // 1 を足し引きして ±2^53 を1つ越える所は、浮動小数点では 2^53 に丸まる。だから整数のまま、端で止めればよい。
    if (ints && (sym === "+" || sym === "-") && (Math.abs(Number(lit(b) ?? 0n)) === 1 || (sym === "+" && Math.abs(Number(lit(a) ?? 0n)) === 1))) {
      const { r } = arithRange(sym, this.span(a, facts), this.span(b, facts));
      return this.bind(this.intArith(sym, a, b, facts), facts, (d, f) => {
        if (lit(d) !== null) return this.leaf(number(Number(lit(d))), f);
        return this.prim("clip", [d.p[0], I(r.hi > WHOLE ? WHOLE : -WHOLE)], INT, f, { r: { lo: r.lo < -WHOLE ? -WHOLE : r.lo, hi: r.hi > WHOLE ? WHOLE : r.hi, nz: false } });
      }, nothing);
    }
    return this.toFloat(a, facts, (x, f) => this.toFloat(b, f, (y, g) => op(x, y, g)));
  },
  /** 整数のまま数える計算（器の番号・長さ・範囲の刻み）。出てしまえば無い。 */
  count(sym, a, b, facts) {
    if (!isReal() || a.t.k !== "int" || b.t.k !== "int") return this.quietly(() => this.arith(sym, a, b, facts));
    const e = this.quietly(() => this.intArith(sym, a, b, facts));
    if (whole(arithRange(sym, this.span(a, facts), this.span(b, facts)).r)) return e;
    return this.bind(e, facts, (d, f) => this.within(d, -WHOLE, WHOLE, f, (g) => this.leaf(d, g), nothing), nothing);
  },
  intArith(sym, a, b, facts) {
    if (sym === "^") return this.power(a, b, INT, facts);
    const [x, y] = [a.p[0], b.p[0]];
    const [ra, rb] = [this.span(a, facts), this.span(b, facts)];
    if (sym === "/" || sym === "%") {
      if (rb.lo === 0n && rb.hi === 0n) return this.note("zero-division", nothing(facts));
      if (!nonZero(rb)) return this.compare("!=", value(INT, b.p), int(0), facts, (f) => this.intArith(sym, a, b, f), (f) => this.note("zero-division", nothing(f)));
      if (y.a === "i" && y.v === 1n) return this.leaf(sym === "/" ? value(INT, a.p) : int(0), facts);
    }
    const { r, ov } = arithRange(sym, ra, rb);
    if (x.a === "i" && y.a === "i") {
      const v = { "+": x.v + y.v, "-": x.v - y.v, "*": x.v * y.v, "/": y.v && x.v / y.v, "%": y.v && x.v % y.v }[sym];
      return v < INT_MIN || v > INT_MAX ? this.note("int-overflow", nothing(facts)) : this.leaf(int(v), facts);
    }
    if (y.a === "i" && y.v === 0n && (sym === "+" || sym === "-")) return this.leaf(value(INT, a.p), facts);
    if (x.a === "i" && x.v === 0n && sym === "+") return this.leaf(value(INT, b.p), facts);
    if (sym === "*") {
      const [c, o] = x.a === "i" ? [x, b] : [y, a];
      if (c.a === "i" && c.v === 1n) return this.leaf(value(INT, o.p), facts);
      if (c.a === "i" && c.v === 0n) return this.leaf(int(0), facts);
    }
    const more = { mv: ov, r, ...(ov && !this.hush ? { note: this.noteId("int-overflow") } : {}) };
    if ((sym === "+" || sym === "*") && x.a === "i") return this.prim(NAME[sym], [y, x], INT, facts, { ...more, ra: rb, rb: ra });
    return this.prim(NAME[sym], [x, y], INT, facts, { ...more, ra, rb });
  },
  uintArith(sym, a, b, facts) {
    if (sym === "^") return this.power(a, b, UINT, facts);
    let [x, y] = [a.p[0], b.p[0]];
    const div = sym === "/" || sym === "%";
    if (div) {
      if (y.a !== "i") {
        if (!nonZero(facts.get(y))) return this.compare("!=", value(INT, [y]), int(0), facts, (f) => this.uintArith(sym, a, b, f), (f) => this.note("zero-division", { ...nothing(f), was: UINT }));
      } else if (y.v === 0n) return this.note("zero-division", { ...nothing(facts), was: UINT });
    }
    if (x.a === "i" && y.a === "i") {
      const [p, q] = [u64(x.v), u64(y.v)];
      return this.leaf(value(UINT, [I(s64({ "+": p + q, "-": p - q, "*": p * q, "/": q && p / q, "%": q && p % q }[sym]))]), facts);
    }
    if ((sym === "+" || sym === "*") && x.a === "i") [x, y] = [y, x];
    return this.prim((div ? "u" : "") + NAME[sym], [x, y], UINT, facts);
  },
  // 番地どうしの足し引きは番地。番地の数倍も番地。ほかは射が無い。負と溢れは `!_`。
  addrArith(sym, a, b, facts) {
    const pair = a.t.k === "addr" && b.t.k === "addr" && (sym === "+" || sym === "-");
    if (isReal() && b.t.k === "float" && sym === "*") return this.toWord(b, facts, (y, f) => this.addrArith(sym, a, y, f), gone);
    if (!pair && !(sym === "*" && a.t.k === "addr" && ["int", "uint", "char"].includes(b.t.k))) return gone(facts);
    const e = this.intArith(sym, a, b, facts);
    return this.bind(e, facts, (d, f) => this.compare(">=", d, int(0), f, (g) => this.leaf(value(ADDR, d.p), g), gone), gone);
  },
  floatArith(sym, a, b, facts) {
    const [x, y] = [a.p[0], b.p[0]];
    if (sym === "/" || sym === "%") {
      const zero = (f) => this.note("zero-division", { ...nothing(f), was: FLOAT });
      if (y.a === "f" && y.v === 0) return zero(facts);
      if (y.a !== "f") return this.compare("!=", b, value(FLOAT, [F(0)]), facts, (f) => this.floatOp(sym, x, y, f), zero);
    }
    return this.floatOp(sym, x, y, facts);
  },
  floatOp(sym, x, y, facts) {
    if (sym === "^") {
      // 負の底の整数でない冪と、0 の負の冪（0 で割る）には射が無い（NaN は自分と等しくない）。
      const e = { n: "ext", name: "sign_pow", args: [x, y], t: FLOAT, mv: false, facts };
      if ((x.a === "f" && x.v > 0) || (y.a === "f" && Number.isInteger(y.v) && y.v >= 0)) return e;
      return this.let1(e, facts, (d, f) => mkBind([], { n: "cmp", op: "=", args: [d.p[0], d.p[0]], c: "x", t: { k: "void" }, mv: true }, this.leaf(d, f), this.note("no-operation", { ...nothing(f), was: FLOAT }), this.line));
    }
    if (x.a === "f" && y.a === "f") {
      const v = { "+": x.v + y.v, "-": x.v - y.v, "*": x.v * y.v, "/": x.v / y.v, "%": x.v % y.v }[sym];
      return this.leaf(isReal() ? number(v) : value(FLOAT, [F(v)]), facts);
    }
    if (sym === "%") return { n: "ext", name: "sign_fmod", args: [x, y], t: FLOAT, mv: false, facts };
    return this.prim("f" + NAME[sym], [x, y], FLOAT, facts);
  },
  /** プレフィックスの無い数の冪。1度だけ丸めた答え（足場の sign_pow）で、整数のまま収まる小さい冪は、掛けて出す。 */
  plainPower(a, b, facts) {
    const [x, y] = [a, b].map((d) => (d.p[0].a === "f" || d.p[0].a === "i" ? Number(d.p[0].v) : null));
    if (x !== null && y !== null) {
      const v = power(x, y);
      return Number.isNaN(v) ? this.note("no-operation", nothing(facts)) : this.leaf(number(v), facts);
    }
    if (y === 0) return this.leaf(int(1), facts);
    if (y === 1) return this.leaf(a.t.k === "char" ? value(INT, a.p) : a, facts);
    if (y === 2) return this.plainArith("*", a, a, facts);
    if (a.t.k !== "float" && Number.isInteger(y) && y > 0 && y <= 8) {
      const r = this.span(a, facts);
      let all = r;
      let fits = true;
      for (let k = 1; k < y && fits; k++) fits = whole((all = arithRange("*", all, r).r));
      const go = (k, acc, f) => (k === 0 ? this.leaf(acc, f) : this.bind(this.intArith("*", acc, a, f), f, (d, g) => go(k - 1, d, g), nothing));
      if (fits) return go(y - 1, value(INT, a.p), facts);
    }
    return this.toFloat(a, facts, (p, f) => this.toFloat(b, f, (q, g) => this.floatOp("^", p.p[0], q.p[0], g)));
  },
  // 整数の冪。負の指数に射は無い。小さい字面の指数は書き下し、ほかは2乗していく輪（途中で溢れるなら、答えも必ず溢れている）。
  power(a, b, t, facts) {
    const bad = (f) => this.note("no-operation", nothing(f));
    const over = (f) => this.note("int-overflow", nothing(f));
    const n = lit(b);
    const x = lit(a);
    const base = value(t, a.p);
    if (n === null) return this.compare("<", value(INT, b.p), int(0), facts, bad, (f) => this.bind(this.squares(base, b, t, f), f, (d, g) => this.leaf(d, g), over));
    if (n < 0n) return bad(facts);
    if (n === 0n) return this.leaf(value(t, [I(1)]), facts);
    if (x !== null) {
      if (t.k === "int" && (x > 1n || x < -1n) && n > 63n) return over(facts);
      let v = 1n;
      for (let q = t.k === "uint" ? u64(x) : x, k = n; k > 0n; k >>= 1n, q = t.k === "uint" ? u64(q * q) : k > 0n ? q * q : q) if (k & 1n) v = t.k === "uint" ? u64(v * q) : v * q;
      return t.k === "int" && (v < INT_MIN || v > INT_MAX) ? over(facts) : this.leaf(value(t, [I(s64(v))]), facts);
    }
    if (n > 8n) return this.bind(this.squares(base, b, t, facts), facts, (d, g) => this.leaf(d, g), over);
    const go = (k, acc, f) => (k === 0n ? this.leaf(acc, f) : this.bind(this.arith("*", acc, base, f), f, (d, g) => go(k - 1n, d, g), nothing));
    return go(n - 1n, base, facts);
  },
  squares(base, n, t, facts) {
    const go = this.loop(`pow.${t.k}`, 3, (el, [acc, x, k], f) =>
      el.let1(el.prim("and", [k.p[0], I(1)], INT, f, { r: { lo: 0n, hi: 1n, nz: false } }), f, (bit, g) => {
        const on = (acc2) => (h) => el.let1(el.prim("sar", [k.p[0], I(1)], INT, h, {}), h, (half, m) =>
          el.compare("=", half, int(0), m, (o) => el.leaf(acc2, o), (o) => el.bind(el.arith("*", x, x, o), o, (sq, q) => el.call(go, [acc2, sq, half], q), nothing)));
        return el.compare("=", bit, int(0), g, on(acc), (h) => el.bind(el.arith("*", acc, x, h), h, (d, m) => on(d)(m), nothing));
      }));
    return this.call(go, [value(t, [I(1)]), base, value(INT, n.p)], facts);
  },
  factorial(d, facts) {
    if (!isPoint(d.t)) return this.single(d, facts, (x, f) => this.factorial(x, f));
    if (d.t.k === "addr") return gone(facts);
    if (isReal() && d.t.k !== "uint") return this.plainFactorial(d, facts);
    if (d.t.k === "float") return nothing(facts); // Float の階乗に射は無い
    const u = d.t.k === "uint";
    const t = u ? UINT : INT;
    const top = u ? 65 : 20;
    const v = lit(d);
    const over = (f) => (u ? this.leaf(value(UINT, [I(0)]), f) : this.note("int-overflow", nothing(f)));
    const bad = (f) => (u ? over(f) : this.note("no-operation", nothing(f)));
    if (v !== null) return v < 0n ? bad(facts) : v > BigInt(top) ? over(facts) : this.leaf(value(t, [I(s64(FACT[Number(v)]))]), facts);
    const table = this.constant(list(t), FACT.slice(0, top + 1).map((x) => value(t, [I(s64(x))])));
    return this.within(d, 0n, BigInt(top), facts, (f) => this.let1(this.prim("pidx", [table.p[0], d.p[0]], INT, f, { k: 8 }), f, (q, g) => this.load(q.p[0], 0, t, g, (x, h) => this.leaf(x, h))), bad, over);
  },
  /** プレフィックスの無い数の階乗。負の数と、整数でない数に射は無い。170! までは、いちばん近い浮動小数点の表。その先は、どれも入りきらない。 */
  plainFactorial(d, facts) {
    const bad = (f) => this.note("no-operation", nothing(f));
    if (d.p[0].a !== "v") {
      const v = Number(d.p[0].v);
      return !Number.isInteger(v) || v < 0 ? bad(facts) : this.leaf(number(v > 170 ? Infinity : Number(FACT[v])), facts);
    }
    if (d.t.k === "float") {
      // 整数にして戻した数が、元と同じか。入らない数は、無限大まで全部 170 より大きい整数。
      const far = (f) => this.compare(">", d, value(FLOAT, [F(0)]), f, (g) => this.leaf(value(FLOAT, [F(Infinity)]), g), bad);
      return this.toWord(d, facts, (w, f) => this.toFloat(w, f, (x, g) => this.compare("=", x, d, g, (h) => this.plainFactorial(value(WORD, w.p), h), bad)), far);
    }
    const r = this.span(d, facts);
    const small = r.hi <= 18n;
    const top = small ? 18 : 170;
    const t = small ? INT : FLOAT;
    const cells = this.constant(list(t), FACT.slice(0, top + 1).map((x) => (small ? int(x) : value(FLOAT, [F(Number(x))]))));
    return this.within(d, 0n, BigInt(top), facts, (f) => this.let1(this.prim("pidx", [cells.p[0], d.p[0]], INT, f, { k: 8 }), f, (q, g) => this.load(q.p[0], 0, t, g, (x, h) => this.leaf(x, h))), bad, (f) => this.leaf(value(FLOAT, [F(Infinity)]), f));
  },
  negate(d, facts) {
    if (!isPoint(d.t)) return this.single(d, facts, (x, f) => this.negate(x, f));
    if (d.t.k === "addr") return gone(facts);
    if (d.t.k === "float") return this.floatOp("-", F(-0), d.p[0], facts);
    return d.t.k === "uint" ? this.uintArith("-", value(UINT, [I(0)]), d, facts) : this.intArith("-", int(0), d, facts);
  },
  absolute(d, facts) {
    if (!isPoint(d.t)) return this.single(d, facts, (x, f) => this.absolute(x, f));
    if (d.t.k === "uint" || d.t.k === "addr") return this.leaf(d, facts);
    const x = d.t.k === "char" ? value(INT, d.p) : d;
    return this.compare("<", x, d.t.k === "float" ? value(FLOAT, [F(0)]) : int(0), facts, (f) => this.negate(x, f), (f) => this.leaf(x, f));
  },

  // -------------------------------------------------------------------------
  // ビット
  // -------------------------------------------------------------------------
  bitNot(d, facts) {
    if (!isPoint(d.t)) return this.single(d, facts, (x, f) => this.bitNot(x, f));
    if (isReal() && d.t.k === "float") return this.toWord(d, facts, (x, f) => this.bitNot(x, f));
    if (d.t.k === "float" || d.t.k === "addr") throw new NotYet(`${d.t.k === "float" ? "Float" : "番地"}の \`!!\``, this.line);
    const t = d.t.k === "uint" ? UINT : INT;
    const v = lit(d);
    if (v !== null) return this.fromWord(value(t === INT ? WORD : t, [I(~v)]), facts);
    const r = this.span(d, facts);
    return this.numbered(this.prim("not", d.p, t === INT ? WORD : t, facts, t === INT ? { r: { lo: -r.hi - 1n, hi: -r.lo - 1n, nz: false } } : {}), facts);
  },
  /** 語を返す節 e の答えを、プレフィックスの無い数にそろえる。 */
  numbered(e, facts) {
    return isReal() && e.t.k === "int" ? this.bind(e, facts, (d, f) => this.fromWord(d, f), nothing) : e;
  },
  bits(sym, a, b, facts) {
    if (!isPoint(a.t) || !isPoint(b.t)) return this.points([a, b], facts, (x, y, f) => this.bits(sym, x, y, f));
    const [s, t] = [a.t.k, b.t.k];
    if (isReal() && (s === "float" || t === "float")) return this.asWords(a, b, facts, (x, y, f) => this.bits(sym, x, y, f), (f) => born(nothing(f), () => fruit(sym, a.t, b.t) || VOID));
    if (s === "float" || t === "float") throw new NotYet(`Float の \`${sym}\``, this.line);
    const shift = sym === "<<" || sym === ">>";
    if (s === "addr" || t === "addr") {
      // 番地どうしの論理は番地。番地の左への桁ずらしは 2 の冪倍。ほかは射が無い。
      if (shift ? s !== "addr" || t === "addr" || sym === ">>" : s !== t) return gone(facts);
      const e = shift ? this.shift(sym, value(WORD, a.p), b, WORD, facts) : this.logic(sym, a, b, ADDR, facts);
      return shift ? this.bind(e, facts, (d, f) => this.compare(">=", d, int(0), f, (g) => this.leaf(value(ADDR, d.p), g), gone), gone) : e;
    }
    if (shift) return this.shift(sym, a, b, s === "uint" ? UINT : INT, facts);
    return this.numbered(this.logic(sym, a, b, s === "uint" || t === "uint" ? UINT : WORD, facts), facts);
  },
  logic(sym, a, b, t, facts) {
    let [x, y] = [a.p[0], b.p[0]];
    if (x.a === "i" && y.a === "i") return this.leaf(value(t, [I({ "||": x.v | y.v, ";;": x.v ^ y.v, "&&": x.v & y.v }[sym])]), facts);
    let [p, q] = [this.span(a, facts), this.span(b, facts)];
    if (x.a === "i") [x, y, p, q] = [y, x, q, p];
    let r = {};
    if (t.k === "int") {
      const up = (v) => (1n << BigInt(v.toString(2).length)) - 1n;
      const pos = [p, q].filter((z) => z.lo >= 0n).map((z) => z.hi);
      if (sym === "&&" && pos.length) r = { r: { lo: 0n, hi: pos.reduce((m, z) => (z < m ? z : m)), nz: false } };
      else if (pos.length === 2) r = { r: { lo: 0n, hi: up(pos[0] > pos[1] ? pos[0] : pos[1]), nz: false } };
    }
    return this.prim({ "||": "or", ";;": "xor", "&&": "and" }[sym], [x, y], t, facts, r);
  },
  // Int の `<<` は 2 の冪倍（溢れは `!_`）、`>>` は符号を保つ。UInt はどちらも 0 が入る。桁が 0〜63 でなければ射が無い。
  shift(sym, a, b, t, facts) {
    const bad = (f) => this.note("no-operation", nothing(f));
    const k = lit(b);
    const v = lit(a);
    if (k !== null && (k < 0n || k > 63n)) return bad(facts);
    if (k === null) {
      const r = facts.get(b.p[0]);
      if (r.lo < 0n || r.hi > 63n) return this.within(b, 0n, 63n, facts, (f) => this.shift(sym, a, b, t, f), bad);
    }
    const left = sym === "<<";
    if (t.k === "uint") {
      if (k !== null && v !== null) return this.leaf(value(UINT, [I(s64(left ? u64(v) << k : u64(v) >> k))]), facts);
      return this.prim(left ? "shl" : "shr", [a.p[0], b.p[0]], UINT, facts);
    }
    if (isReal() && t !== WORD) return this.plainShift(left, a, b, facts);
    if (!left) {
      if (k !== null && v !== null) return this.leaf(int(v >> k), facts);
      const r = this.span(a, facts);
      return this.prim("sar", [a.p[0], b.p[0]], INT, facts, { r: { lo: r.lo < 0n ? r.lo : 0n, hi: r.hi < 0n ? -1n : r.hi, nz: false } });
    }
    if (k !== null && k < 63n) return this.intArith("*", a, int(1n << k), facts);
    const over = (f) => this.note("int-overflow", nothing(f));
    return this.let1(this.prim("shl", [a.p[0], b.p[0]], INT, facts), facts, (d, f) => this.let1(this.prim("sar", [d.p[0], b.p[0]], INT, f), f, (z, g) =>
      this.compare("=", z, value(INT, a.p), g, (h) => this.leaf(d, h), over)));
  },

  /** プレフィックスの無い数（語にした整数）の桁ずらし。左は 2 の冪倍、右は符号を保つ。桁は 0〜63 と分かっている。 */
  plainShift(left, a, b, facts) {
    const k = lit(b);
    if (!left) {
      if (k !== null && lit(a) !== null) return this.fromWord(value(WORD, [I(lit(a) >> k)]), facts);
      const r = this.span(a, facts);
      return this.numbered(this.prim("sar", [a.p[0], b.p[0]], WORD, facts, { r: { lo: r.lo < 0n ? r.lo : 0n, hi: r.hi < 0n ? -1n : r.hi, nz: false } }), facts);
    }
    return this.bind(this.fromWord(a.t.k === "char" ? value(INT, a.p) : a, facts), facts, (x, f) => {
      if (k !== null) return this.plainArith("*", x, number(2 ** Number(k)), f);
      const top = f.get(b.p[0]).hi;
      if (x.t.k === "int" && top <= 62n) {
        const { r } = arithRange("*", this.span(x, f), { lo: 1n, hi: 1n << top, nz: true });
        if (whole(r)) return this.prim("shl", [x.p[0], b.p[0]], INT, f, { r });
      }
      const cells = this.constant(list(FLOAT), Array.from({ length: 64 }, (_, i) => value(FLOAT, [F(2 ** i)])));
      return this.let1(this.prim("pidx", [cells.p[0], b.p[0]], INT, f, { k: 8 }), f, (q, g) => this.load(q.p[0], 0, FLOAT, g, (y, h) => this.plainArith("*", x, y, h)));
    }, nothing);
  },

  // -------------------------------------------------------------------------
  // 比べ。立てば K(証拠)、立たなければ A(証拠)。
  // -------------------------------------------------------------------------
  compare(sym, a, b, facts, K, A, cls) {
    let [x] = a.p;
    let [y] = b.p;
    const c = cls || (a.t.k === "float" ? "x" : "g");
    let g = facts;
    let h = facts;
    if (c === "g") {
      const [ra, rb] = [facts.get(x), facts.get(y)];
      const yes = refine(sym, ra, rb, true);
      const no = refine(sym, ra, rb, false);
      if (!yes) return A(facts);
      if (!no) return K(facts);
      g = facts.with(x, yes[0]).with(y, yes[1]);
      h = facts.with(x, no[0]).with(y, no[1]);
    } else if (c === "x" && x.a === "f" && y.a === "f") {
      return holds(sym, x.v, y.v) ? K(facts) : A(facts);
    } else if (c === "u" && x.a === "i" && y.a === "i") {
      return holds(sym, u64(x.v), u64(y.v)) ? K(facts) : A(facts);
    } else if (c === "p") {
      g = facts.with(x, { ne: true });
      h = facts.with(x, { em: true });
    }
    if (x.a !== "v" && y.a === "v") [x, y, sym] = [y, x, FLIP[sym]];
    return mkBind([], { n: "cmp", op: sym, args: [x, y], c, t: { k: "void" }, mv: true }, K(g), A(h), this.line);
  },
  /** 数の比べ（`<`・`=` ほか）。型を跨いでも、数として比べる。 */
  compareTo(sym, a, b, facts, K, A) {
    if (a.d === "fn" || b.d === "fn") return A(facts);
    if (!isPoint(a.t) || !isPoint(b.t)) {
      const text = (d) => isText(d.t) || d.t.k === "char";
      if (ORDER.has(sym) && text(a) && text(b)) {
        return this.asText(a, facts, (x, f) => this.asText(b, f, (y, g) => this.bind(this.textOrder(x, y, g), g, (o, h) => this.compare(sym, o, int(0), h, K, A), A)));
      }
      const none = ORDER.has(sym) ? () => stop("並びの大小の比べ", this.line) : A;
      return this.points([a, b], facts, (x, y, f) => this.compareTo(sym, x, y, f, K, A), none);
    }
    const [s, t] = [a.t.k, b.t.k];
    if (s === "addr" || t === "addr") return s === t ? this.compare(sym, a, b, facts, K, A) : A(facts);
    if (s === "float" || t === "float") return this.toFloat(a, facts, (x, f) => this.toFloat(b, f, (y, g) => this.compare(sym, x, y, g, K, A)));
    if (s === "uint" || t === "uint") {
      // 負の数は、どの UInt よりも小さい。
      const n = s !== "uint" ? a : t !== "uint" ? b : null;
      const u = (f) => this.compare(sym, a, b, f, K, A, "u");
      if (!n) return u(facts);
      return this.compare("<", value(INT, n.p), int(0), facts, (f) => (holds(sym, n === a ? 0 : 1, n === a ? 1 : 0) ? K(f) : A(f)), u);
    }
    // 型から分かる、値の居る所も、枝の証拠に使う。
    const seen = [a, b].reduce((f, d) => ((isReal() || d.t.k === "char") && d.p[0].a === "v" ? f.with(d.p[0], this.span(d, f)) : f), facts);
    return this.compare(sym, value(INT, a.p), value(INT, b.p), seen, K, A);
  },
  /** 置いてある字面の器なら、その語の並び。 */
  placed(d) {
    const [p, e] = d.p;
    if (p.a !== "l" || e.a !== "l") return null;
    const w = this.widthOf(d);
    const { cells } = [...this.data.values()].find((x) => x.label === p.label);
    const n = cells.length / ((e.off - (p.off % w)) / w || 1);
    return Number.isInteger(n) && p.off === 0 && e.off === cells.reduce((s, c) => s + c.size, 0) ? cells : null;
  },
  asText(d, facts, K) {
    return isText(d.t) ? K(d, facts) : this.coerce(d, list(CHAR), facts, K);
  },
  // 文字列を前から比べて、-1・0・1。
  textOrder(a, b, facts) {
    const go = this.loop("order", 2, (el, [xs, ys], f) => el.each(xs, f, (x, more, g) => el.each(ys, g, (y, next, h) => {
      const [p, q] = [value(INT, x.p), value(INT, y.p)];
      return el.compare("<", p, q, h, (m) => el.leaf(int(-1), m), (m) => el.compare(">", p, q, m, (o) => el.leaf(int(1), o), (o) =>
        more(o, (r, s) => next(s, (r2, u) => el.call(go, [r, r2], u), (u) => el.leaf(int(1), u)), (s) => next(s, (_, u) => el.leaf(int(-1), u), (u) => el.leaf(int(0), u)))));
    })));
    return this.call(go, [a, b], facts);
  },
  /** 構造の中まで見る比べ（`==`）。生まれの型が違えば等しくない。 */
  same(a, b, facts, K, A) {
    if (a.d === "fn" || b.d === "fn") return A(facts);
    const [s, t] = [a.t, b.t];
    // 欄の席どうし：どちらにも解が無ければ、同じ。
    if ([s, t].some((u) => u.k === "opt" || u.k === "void")) {
      const both = (x, f) => this.bind(this.cell(b, f), f, (y, g) => this.same(x, y, g, one, nothing), nothing);
      return this.bind(this.bind(this.cell(a, facts), facts, both, (f) => this.bind(this.cell(b, f), f, (_, g) => nothing(g), one)), facts, (_, f) => K(f), A);
    }
    if (isPoint(s) && isPoint(t)) {
      if (kin(s, t) && s.k !== t.k) return this.compareTo("=", a, b, facts, K, A);
      if (s.k !== t.k) return A(facts);
      return this.compare("=", s.k === "char" ? value(INT, a.p) : a, t.k === "char" ? value(INT, b.p) : b, facts, K, A);
    }
    const pairs = (xs, ys, f) => {
      const go = (i, g) => (i === xs.length ? K(g) : this.same(xs[i], ys[i], g, (h) => go(i + 1, h), A));
      return xs.length === ys.length ? go(0, f) : A(f);
    };
    if (s.k === "ref" || t.k === "ref") {
      if (s.k !== t.k) return A(facts);
      if (s.key !== t.key) throw new NotYet("書いた所の違う関数どうしの `==`（木の同一性）", this.line);
      return pairs(this.cells(a), this.cells(b), facts);
    }
    for (const d of [a, b]) if (d.t.k === "range") return this.coerce(d, list(d.t.el), facts, (x, f) => (d === a ? this.same(x, b, f, K, A) : this.same(a, x, f, K, A)));
    if (s.k === "struct" || t.k === "struct") {
      const to = s.k === t.k && facing(s, t);
      if (!to) return A(facts);
      const ys = this.fields(b);
      return pairs(this.fields(a), to.map((i) => ys[i]), facts);
    }
    if (s.k !== "list" && t.k !== "list") return pairs(this.fields(a), this.fields(b), facts);
    if (s.k !== "list" || t.k !== "list") {
      // 長さの分かる並びと器：長さがそろう時だけ、要素ごとに。
      const [l, o] = s.k === "list" ? [a, b] : [b, a];
      const parts = this.fields(o);
      const w = this.widthOf(l);
      const go = (i, f) => (i === parts.length ? K(f) : this.load(l.p[0], i * w, l.t.el, f, (x, g) => this.same(x, parts[i], g, (h) => go(i + 1, h), A)));
      return this.bind(this.length(l, facts), facts, (n, f) => this.compare("=", n, int(parts.length), f, (g) => go(0, g), A), A);
    }
    if (isPoint(s.el) && isPoint(t.el) && s.el.k !== t.el.k && !kin(s.el, t.el)) return A(facts);
    // 置いてある字面どうしは、いま比べられる。
    const [u, v] = sameType(s, t) ? [a, b].map((d) => this.placed(d)) : [];
    if (u && v) return u.length === v.length && u.every((c, i) => c.c === v[i].c && c.v === v[i].v) ? K(facts) : A(facts);
    const go = this.loop("same", 2, (el, [xs, ys], f) => el.each(xs, f, (x, more, g) => el.each(ys, g, (y, next, h) => el.same(x, y, h, (m) =>
      more(m, (r, o) => next(o, (r2, q) => el.call(go, [r, r2], q), nothing), (o) => next(o, (_, q) => nothing(q), one)), nothing))));
    return this.bind(this.length(a, facts), facts, (n, f) => this.bind(this.length(b, f), f, (m, g) =>
      this.compare("=", n, m, g, (h) => this.bind(this.call(go, [a, b], h), h, (_, o) => K(o), A), A), A), A);
  },
};
