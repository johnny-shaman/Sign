/**
 * 器（List・積・構造体・範囲）を読む、切り出す、畳む、写す。Elaborator に足す部品（elaborate.js の終わりで混ぜる）。
 *
 * 範囲は要素を並べないまま流し、要素の並びが要る所（器に置く・撒く・後ろから数える）でだけ並べる。前から1つずつ見る所は each の1か所なので、
 * 畳みも写しも、器でも範囲でも長さの分かる並びでも同じ書き方になる。
 */
import { NotYet, VOID, INT, UINT, FLOAT, CHAR, FULL, list, tup, struct, gaps, range, join, sizeOf, layout, words, sameType, typeKey, showType, isPoint, isText, tier, arithRange, kin, common, isReal } from "./types.js";
import { I, V, L, val, nothing, one, stop, bind as mkBind, fresh, isNew } from "./core.js";
import { ARITH, BITS, FLIP, value, born } from "./numbers.js";

export const int = (v) => value(INT, [I(v)]);
const lit = (d) => (d.p[0].a === "i" ? d.p[0].v : null);
/** 器のどのスタックよりも長い（足場の VESSEL_BYTES など）。これだけ先の要素は、どの器にも無い。番地に足すと、命令に書けず、64 bit で回り込みもする。 */
const LONGEST = 2 ** 30;
/** 番号にできる数か。プレフィックスの無い数は、四捨五入して番号にする。 */
export const seats = (t) => t.k === "int" || kin(t, INT);
/** 要素の並び。1つだけ残った物は、数・文字・関数ならその値で、並びや構造体なら長さ1の並びのまま（利用者 2027-01-01「スカラーが確定してる時だけ、[x] ⇒ x」）。 */
export const row = (ds) => (ds.length === 1 && (ds[0].d === "fn" || (!tier(ds[0].t) && ds[0].t.k !== "struct")) ? ds[0] : value(tup(ds.map((d) => d.t)), ds.flatMap((d) => d.p)));

export const vessels = {
  // -------------------------------------------------------------------------
  // 番地から読む
  // -------------------------------------------------------------------------
  widthOf(d) {
    return sizeOf(d.t.el);
  },
  /** 語を、型 ts の並びに切り分ける。 */
  cells(d) {
    let i = 0;
    return d.t.ts.map((t) => value(t, d.p.slice(i, (i += words(t).length))));
  },
  /** 積と構造体なら要素の並び、ほかは1つ。欄の関数は、関数に戻して渡す。 */
  fields(d) {
    return d.t.k === "tup" || d.t.k === "struct" ? this.cells(d).map((x) => this.open(x)) : [d];
  },
  // 番地 p + off から型 t の値を読む。使わない語は、後で消える。
  load(p, off, t, facts, K) {
    const at = t.k === "char" ? layout(t) : words(t).map((c, i) => ({ off: 8 * i, c, size: 8 }));
    const go = (i, out, f) => {
      if (i === at.length) {
        const d = value(t, out);
        return K(this.open(d), this.solid(d, t.k === "list" ? f.with(out[0], { ne: true }) : f));
      }
      const { off: o, c, size } = at[i];
      const e = this.prim("ld", [p], c === "x" ? FLOAT : size < 8 ? CHAR : INT, f, { off: off + o, size, c });
      const { x } = fresh(e.t, isNew(p));
      return mkBind(x, e, go(i + 1, [...out, V(x[0])], size < 8 ? f.with(V(x[0]), this.span(value(CHAR, [V(x[0])]), f)) : f), null, this.line);
    };
    return go(0, [], facts);
  },
  move(p, k, facts, K) {
    if (k === 0) return K(p, facts);
    if (p.a === "l") return K(L(p.label, p.off + k), facts);
    const { x } = fresh(INT, isNew(p));
    return mkBind(x, this.prim("padd", [p], INT, facts, { k }), K(V(x[0]), facts), null, this.line);
  },
  /** p から i 要素ぶん先の番地。 */
  index(p, i, w, facts, K) {
    const n = lit(i);
    if (n !== null) return this.move(p, Number(n) * w, facts, K);
    return this.let1(this.prim("pidx", [p, i.p[0]], INT, facts, { k: w }), facts, (q, f) => K(q.p[0], f));
  },

  // -------------------------------------------------------------------------
  // 位置で引く
  // -------------------------------------------------------------------------
  // 前から i 番目（負なら後ろから）。
  at(d, i, facts) {
    if (d.d === "fn") return i === 0 || i === -1 ? this.leaf(d, facts) : nothing(facts);
    if (d.t.k === "range") return i >= 0 && i <= 3 ? this.skip(d, i, facts, (r, f) => this.leaf(this.parts(r).start, f)) : this.pick(d, int(i), facts);
    if (d.t.k !== "list") {
      const parts = this.fields(d);
      const x = parts[i < 0 ? parts.length + i : i];
      // 範囲の外でも、要素の型がそろっていれば、在ったならなった型は分かる。
      return x ? this.cell(x, facts) : born(nothing(facts), () => ((d.t.k === "tup" && common(d.t.ts)) || VOID));
    }
    const w = this.widthOf(d);
    if (Math.abs(i) * w >= LONGEST) return nothing(facts);
    const [p, e] = d.p;
    if (i === 0 && this.vesselFact(d, facts) === "ne") return this.load(p, 0, d.t.el, facts, (x, f) => this.leaf(x, f));
    const read = (q) => (f) => this.load(q, 0, d.t.el, f, (x, g) => this.leaf(x, g));
    if (i >= 0) return this.move(p, i * w, facts, (q, f) => this.compare("<", value(INT, [q]), value(INT, [e]), f, read(q), nothing, "p"));
    return this.move(e, i * w, facts, (q, f) => this.compare("<=", value(INT, [p]), value(INT, [q]), f, read(q), nothing, "q"));
  },
  // i 番目から後ろ全部。負なら後ろから数えた所から。始まりが器の外なら `!_`。
  from(d, i, facts) {
    if (d.d === "fn") return i === 0 ? this.leaf(d, facts) : nothing(facts);
    if (i === 0) return this.leaf(d, facts);
    if (d.t.k === "range") {
      if (i < 0) return d.t.closed ? this.coerce(d, list(d.t.el), facts, (x, f) => this.from(x, i, f)) : nothing(facts);
      return i <= 3 ? this.skip(d, i, facts, (r, f) => this.leaf(r, f)) : this.fromKey(d, int(i), facts);
    }
    if (d.t.k !== "list") {
      const all = this.fields(d);
      if (i < -all.length) return nothing(facts);
      return this.some(d, i < 0 ? all.length + i : i, all.length, 1, facts);
    }
    const [p, e] = d.p;
    const w = this.widthOf(d);
    if (Math.abs(i) * w >= LONGEST) return nothing(facts);
    if (i < 0) return this.move(e, i * w, facts, (q, f) => this.compare("<=", value(INT, [p]), value(INT, [q]), f, (g) => this.leaf(value(d.t, [q, e]), g.with(q, { ne: true })), nothing, "q"));
    return this.move(p, i * w, facts, (q, f) => this.compare("<", value(INT, [q]), value(INT, [e]), f, (g) => this.leaf(value(d.t, [q, e]), g), nothing, "p"));
  },
  /** 長さの分かる並びの i 番目から j 番目の手前まで（step が -1 なら、後ろから前へ）。構造体は欄の名前ごと。 */
  some(d, i, j, step, facts) {
    const all = this.fields(d).map((x, k) => [d.t.names ? d.t.names[k] : null, x]).slice(i, j);
    if (!all.length) return nothing(facts);
    if (step < 0) all.reverse();
    const xs = all.map(([, x]) => (x.d === "fn" ? this.pack(x) : x));
    return this.leaf(d.t.names ? value(struct(all.map(([n]) => n), xs.map((x) => x.t)), xs.flatMap((x) => x.p)) : row(xs), facts);
  },
  // 計算した番号。負なら後ろから。
  pick(d, i, facts) {
    if (d.d === "fn") return this.compare("=", i, int(0), facts, (f) => this.leaf(d, f), nothing);
    const n = lit(i);
    if (d.t.k === "range") return this.nth(d, i, facts);
    if (n !== null && (d.t.k !== "list" || (n > -(1n << 31n) && n < 1n << 31n))) return this.at(d, Number(n), facts);
    if (d.t.k !== "list") {
      const parts = this.fields(d);
      const { ts } = d.t.k === "tup" ? d.t : { ts: [] };
      if (ts.length > 1 && common(ts)) return this.coerce(d, list(common(ts)), facts, (x, f) => this.pick(x, i, f));
      // 型のそろわない並びと構造体：位置ごとに分ける。
      const go = (k, f) => (k === parts.length ? nothing(f) : this.compare("=", i, int(k), f, (g) => this.cell(parts[k], g), (g) => this.compare("=", i, int(k - parts.length), g, (h) => this.cell(parts[k], h), (h) => go(k + 1, h))));
      return go(0, facts);
    }
    const w = this.widthOf(d);
    const [p, e] = d.p;
    const hit = (j, len) => (f) => this.compare("<", j, len, f, (g) => this.index(p, j, w, g, (q, h) => this.load(q, 0, d.t.el, h, (x, m) => this.leaf(x, m))), nothing);
    return this.bind(this.length(d, facts), facts, (len, f) =>
      this.compare(">=", i, int(0), f, hit(i, len), (g) => this.bind(this.count("+", i, len, g), g, (j, h) => this.compare(">=", j, int(0), h, hit(j, len), nothing), nothing)));
  },
  /** 要素の数。Int の値。 */
  length(d, facts) {
    if (d.d === "fn") return this.leaf(int(1), facts);
    if (d.t.k === "range") {
      if (!d.t.closed) return nothing(facts);
      const { start, by, end } = this.parts(d);
      const [s, e] = [start, end].map((x) => value(INT, x.p));
      if (d.t.op === "~" && ["int", "char"].includes(d.t.el.k)) {
        const count = (a, b) => (f) => this.bind(this.count("-", b, a, f), f, (n, g) => this.count("+", n, int(1), g), nothing);
        return this.compare("<=", s, e, facts, count(s, e), count(e, s));
      }
      if ((d.t.op === "+" || d.t.op === "-") && ["int", "char"].includes(d.t.el.k) && d.t.lit) {
        return this.bind(d.t.op === "+" ? this.count("-", e, s, facts) : this.count("-", s, e, facts), facts, (n, f) => this.bind(this.count("/", n, by, f), f, (k, g) => this.count("+", k, int(1), g), nothing), nothing);
      }
      return this.coerce(d, list(d.t.el), facts, (x, f) => this.length(x, f));
    }
    if (d.t.k !== "list") return this.leaf(int(this.fields(d).length), facts);
    if (d.p.every((at) => at.a === "l")) return this.leaf(int((d.p[1].off - d.p[0].off) / this.widthOf(d)), facts);
    return this.prim("plen", d.p, INT, facts, { k: this.widthOf(d), r: { lo: 1n, hi: 1n << 48n, nz: true } });
  },

  // -------------------------------------------------------------------------
  // 前から1つずつ、後ろから1つずつ
  // -------------------------------------------------------------------------
  /** 頭 x と、残りへの行き方 rest(証拠, 在れば(残り, 証拠), 無ければ(証拠)) を K へ渡す。 */
  each(xs, facts, K) {
    if (xs.t.k === "list") return this.load(xs.p[0], 0, xs.t.el, facts, (x, f) => K(x, (g, more, none) => this.bind(this.from(xs, 1, g), g, more, none), f));
    if (xs.t.k === "range") return K(this.parts(xs).start, (g, more, none) => this.next(xs, g, more, none), facts);
    const parts = this.fields(xs);
    return K(parts[0], (g, more, none) => (parts.length > 1 ? more(row(parts.slice(1).map((x) => (x.d === "fn" ? this.pack(x) : x))), g) : none(g)), facts);
  },
  back(xs, facts, K) {
    const w = this.widthOf(xs);
    const [p, e] = xs.p;
    return this.move(e, -w, facts, (q, f) => this.load(q, 0, xs.t.el, f, (x, g) => K(x, (h, more, none) => this.compare("<", value(INT, [p]), value(INT, [q]), h, (m) => more(value(xs.t, [p, q]), m), none, "q"), g)));
  },
  /** 自分だけで回る、コンパイラの作った関数。loud に行を渡すと、中の溢れをその行の information にする。 */
  loop(name, n, native, loud = null) {
    const run = (el, recv, facts) => {
      if (loud === null) return el.quietly(() => native(el, recv, facts));
      const hush = el.hush;
      el.hush = 0;
      el.line = loud;
      try {
        return native(el, recv, facts);
      } finally {
        el.hush = hush;
      }
    };
    return { id: `~${name}${loud === null ? "" : `@${loud}`}`, name, params: Array(n).fill({ k: "name" }), native: run, recursive: true, line: loud ?? 0 };
  },

  // -------------------------------------------------------------------------
  // 範囲
  // -------------------------------------------------------------------------
  parts(d) {
    const { t } = d;
    const c = this.cells(d);
    const by = t.op === "~" ? null : t.lit !== null ? value(t.el.k === "uint" ? UINT : INT, [I(t.lit)]) : c[1];
    return { start: c[0], by, end: t.closed ? c[c.length - 1] : null };
  },
  /** `a ~ b`・`a ~+ b` ほか。左が範囲なら、終わりか刻みだけを付け替える（`1 ~+ 2 ~ 9` は、`1 ~+ 2` に終わりを付けた物）。 */
  range(sym, a, b, facts) {
    if (a.d === "fn" || b.d === "fn") return nothing(facts);
    if (a.t.k === "range") {
      const r = this.parts(a);
      return this.single(b, facts, (y, f) => {
        if (sym === "~") return this.ranged(a.t.op, r.start, r.by, y, f);
        if (sym === "~^") return this.bind(this.arith("^", r.start, y, f), f, (s, g) => this.ranged("*", s, r.start, r.end, g), nothing);
        return this.ranged(sym[1], r.start, y, r.end, f);
      });
    }
    return this.points([a, b], facts, (x, y, f) => {
      if (sym === "~") return this.ranged("~", x, null, y, f);
      // 冪の範囲は、a^e から a 倍ずつ（Lambek の powerSeats）。
      if (sym === "~^") return this.bind(this.arith("^", x, y, f), f, (s, g) => this.ranged("*", s, x, null, g), nothing);
      return this.ranged(sym[1], x, y, null, f);
    });
  },
  ranged(op, start, by, end, facts) {
    const all = [start, by, end];
    const kinds = all.filter(Boolean).map((d) => d.t.k);
    if (kinds.includes("addr")) return nothing(facts);
    if (kinds.includes("float") && kinds.some((k) => k !== "float")) {
      const go = (i, f) => (i === 3 ? this.ranged(op, ...all, f) : all[i] ? this.toFloat(all[i], f, (x, g) => ((all[i] = x), go(i + 1, g))) : go(i + 1, f));
      return go(0, facts);
    }
    // 終わりの無い掛け算の範囲と、割り算の範囲は、整数から出うる。
    if (isReal() && !kinds.includes("float") && kinds.every((k) => k === "int") && (op === "/" || (op === "*" && !end))) return this.toFloat(start, facts, (x, f) => this.toFloat(by, f, (y, g) => (end ? this.toFloat(end, g, (z, h) => this.ranged(op, x, y, z, h)) : this.ranged(op, x, y, null, g))));
    const uint = kinds.includes("uint");
    // 掛けて進む文字の範囲は、数の範囲。
    let [s, k, e] = all.map((d, i) => (!d || kinds.includes("float") ? d : uint ? value(UINT, d.p) : i === 1 || op === "*" || op === "/" ? value(INT, d.p) : d));
    if (e && e.t.k !== s.t.k) throw new NotYet("文字と数の間の範囲", this.line);
    const step = k && k.p[0].a === "i" ? k.p[0].v : null;
    const t = range(op, s.t, { lit: step, by: k && k.t, closed: !!e });
    const d = value(t, [...s.p, ...(k && step === null ? k.p : []), ...(e ? e.p : [])]);
    const make = (f) => this.leaf(d, f);
    if (!e || (op !== "+" && op !== "-") || step === 0n) return make(facts);
    // 終わりから離れていく刻みには、要素が無い。
    const [up, down] = op === "+" ? ["<=", ">="] : [">=", "<="];
    const reach = (sym) => (f) => this.compareTo(sym, s, e, f, make, nothing);
    if (step !== null) return reach(step > 0n || uint ? up : down)(facts);
    const zero = value(k.t, [k.t.k === "float" ? { a: "f", v: 0 } : I(0)]);
    return this.compareTo(">", k, zero, facts, reach(up), (f) => this.compareTo("<", k, zero, f, reach(down), make));
  },
  /** 次の範囲（頭を1つ進めた物）。終わりに着いたか、越えるか、溢れるか、進まなくなれば none。 */
  next(d, facts, K, none) {
    const { t } = d;
    const { start: x, by, end } = this.parts(d);
    const on = (n, f) => K(value(t, [...n.p, ...d.p.slice(1)]), f);
    // 字面どうしの計算は整数の字面になりうるので、範囲の要素の型に置き直す。
    const seat = (n, f, go) => (t.el.k === "float" ? this.toFloat(n, f, go) : go(n, f));
    const step = (op, k, sym) => (f) => this.bind(this.count(op, x, k, f), f, (v, h0) => seat(v, h0, (n, g) => {
      const inside = (h) => (sym && !(t.op === "~" && t.el.k !== "float") ? this.compareTo(sym, n, end, h, (m) => on(n, m), none) : on(n, h));
      return t.op === "~" || ((op === "+" || op === "-") && t.lit) ? inside(g) : this.compareTo("!=", n, x, g, inside, none);
    }), none);
    if (t.op === "~") return this.compareTo("<", x, end, facts, step("+", int(1), "<="), (f) => this.compareTo(">", x, end, f, step("-", int(1), ">="), none));
    if (!t.closed) return step(t.op, by, null)(facts);
    if ((t.op === "+" || t.op === "-") && t.lit) {
      const up = (t.op === "+") === (t.lit > 0n || t.el.k === "uint");
      return this.compareTo(up ? "<" : ">", x, end, facts, step(t.op, by, up ? "<=" : ">="), none);
    }
    return this.compareTo("<", x, end, facts, step(t.op, by, "<="), (f) => this.compareTo(">", x, end, f, step(t.op, by, ">="), none));
  },
  skip(d, i, facts, K) {
    return i === 0 ? K(d, facts) : this.next(d, facts, (r, f) => this.skip(r, i - 1, f, K), nothing);
  },
  /** 範囲の i 番目。1つずつの範囲と、刻みの字面の足し引きは、掛け算1つで届く。 */
  nth(d, i, facts) {
    const { t } = d;
    const { start, by, end } = this.parts(d);
    const back = (f) => (t.closed ? this.coerce(d, list(t.el), f, (x, g) => this.pick(x, i, g)) : nothing(f));
    return this.compare(">=", i, int(0), facts, (f) => {
      const jump = (op, k, sym) => (g) => this.bind(this.bind(this.count("*", i, k, g), g, (m, h) => this.count(op, start, m, h), nothing), g, (v, h) =>
        (sym ? this.compareTo(sym, v, end, h, (m) => this.leaf(v, m), nothing) : this.leaf(v, h)), nothing);
      const near = ["int", "char"].includes(t.el.k);
      if (t.op === "~" && near) return this.compareTo("<=", start, end, f, jump("+", int(1), "<="), jump("-", int(1), ">="));
      if ((t.op === "+" || t.op === "-") && t.lit && near) return jump(t.op, by, t.closed ? ((t.op === "+") === (t.lit > 0n) ? "<=" : ">=") : null)(f);
      const go = this.loop("nth", 2, (el, [r, k], g) => el.compare("=", k, int(0), g, (h) => el.leaf(el.parts(r).start, h), (h) =>
        el.next(r, h, (r2, m) => el.bind(el.count("-", k, int(1), m), m, (k2, o) => el.call(go, [r2, k2], o), nothing), nothing)));
      return this.call(go, [d, i], f);
    }, back);
  },
  /** 範囲の要素を、器に並べる。 */
  fill(d, facts) {
    if (!d.t.closed) throw new NotYet("終わりの無い範囲を並べる形", this.line);
    const go = this.loop("fill", 1, (el, [r], f) => el.each(r, f, (x, more, g) => more(g, (r2, h) => el.cons(x, el.call(go, [r2], h), h), (h) => el.cons(x, null, h))));
    return this.call(go, [d], facts);
  },

  // -------------------------------------------------------------------------
  // 切り出し
  // -------------------------------------------------------------------------
  /** `[a ~ b]` の切り出し。負は後ろから、始まりが外なら `!_`、終わりは器の端まで。a が b より後ろなら逆順。 */
  slice(d, a, b, facts) {
    const [i, j] = [lit(a), lit(b)];
    if (d.d === "fn") return this.slice(this.pack(d), a, b, facts);
    if (d.t.k === "range") {
      if (d.t.closed) return this.coerce(d, list(d.t.el), facts, (x, f) => this.slice(x, a, b, f));
      if (i === null || j === null || i < 0n || j < 0n) throw new NotYet("終わりの無い範囲を、字面でない番号で切り出す形", this.line);
      const [lo, hi] = i <= j ? [i, j] : [j, i];
      return this.bind(this.fromKey(d, int(lo), facts), facts, (r, f) => this.bind(this.take(r, int(hi - lo + 1n), f), f, (x, g) => (i <= j ? this.leaf(x, g) : this.reverse(x, g)), nothing), nothing);
    }
    if (d.t.k !== "list") {
      const n = BigInt(this.fields(d).length);
      if (i === null || j === null) {
        // 点は、要素1つの並び。
        if (isPoint(d.t)) return this.bind(this.fromEnd(a, int(1), facts), facts, (s, f) => this.compare("=", s, int(0), f, (g) => this.leaf(d, g), nothing), nothing);
        if (d.t.k !== "tup") throw new NotYet(`計算した番号で${showType(d.t)}を切り出す形`, this.line);
        return this.coerce(d, list(d.t.ts.reduce((x, y) => join(x, y, this.line))), facts, (x, f) => this.slice(x, a, b, f));
      }
      const [s, z] = [i, j].map((x) => (x < 0n ? x + n : x));
      if (s < 0n || s >= n) return nothing(facts);
      const e = z < 0n ? 0n : z >= n ? n - 1n : z;
      return s <= e ? this.some(d, Number(s), Number(e) + 1, 1, facts) : this.some(d, Number(e), Number(s) + 1, -1, facts);
    }
    const w = this.widthOf(d);
    const [p] = d.p;
    return this.bind(this.length(d, facts), facts, (n, f) => this.bind(this.fromEnd(a, n, f), f, (s, g) => this.within(s, 0n, 1n << 62n, g, (h) => this.compare("<", s, n, h, (m) =>
      this.bind(this.fromEnd(b, n, m), m, (z, o) => {
        const clip = this.compare("<", z, n, o, (q) => this.compare(">=", z, int(0), q, (r) => this.leaf(z, r), (r) => this.leaf(int(0), r)), (q) => this.count("-", n, int(1), q));
        return this.bind(clip, o, (e, q) => {
          const cut = (x, y, K) => (r) => this.index(p, x, w, r, (l, u) => this.index(p, y, w, u, (h2, v) => this.move(h2, w, v, (r2, k) => K(value(d.t, [l, r2]), k.with(l, { ne: true })))));
          return this.compare("<=", s, e, q, cut(s, e, (x, r) => this.leaf(x, r)), cut(e, s, (x, r) => this.reverse(x, r)));
        }, nothing);
      }, nothing), nothing), nothing), nothing), nothing);
  },
  /** 負の番号は、長さ n の器の後ろから数える。 */
  fromEnd(x, n, facts) {
    return this.compare(">=", x, int(0), facts, (f) => this.leaf(x, f), (f) => this.count("+", x, n, f));
  },
  /** 計算した番号から後ろ。器の終わりは動かないので、写さない。 */
  fromKey(d, i, facts) {
    const n = lit(i);
    if (n !== null && d.t.k !== "range") return this.from(d, Number(n), facts);
    if (d.t.k === "range") return this.bind(this.nth(d, i, facts), facts, (s, f) => this.leaf(value(d.t, [...s.p, ...d.p.slice(1)]), f), nothing);
    if (d.d === "fn" || d.t.k !== "list") return this.slice(d, i, int(-1), facts);
    const [p, end] = d.p;
    return this.bind(this.length(d, facts), facts, (n0, f) => this.bind(this.fromEnd(i, n0, f), f, (s, g) => this.within(s, 0n, 1n << 62n, g, (h) => this.compare("<", s, n0, h, (m) =>
      this.index(p, s, this.widthOf(d), m, (l, u) => this.leaf(value(d.t, [l, end]), u.with(l, { ne: true }))), nothing), nothing), nothing), nothing);
  },
  take(r, n, facts) {
    const go = this.loop("take", 2, (el, [xs, k], f) => el.each(xs, f, (x, more, g) => el.compare(">", k, int(1), g, (h) =>
      more(h, (ys, m) => el.bind(el.count("-", k, int(1), m), m, (k2, o) => el.cons(x, el.call(go, [ys, k2], o), o), nothing), (m) => el.cons(x, null, m)), (h) => el.cons(x, null, h))));
    return this.call(go, [r, n], facts);
  },
  reverse(d, facts) {
    if (d.t.k !== "list") return d.t.k === "tup" ? this.some(d, 0, d.t.ts.length, -1, facts) : this.leaf(d, facts);
    const go = this.loop("reverse", 1, (el, [xs], f) => el.back(xs, f, (x, more, g) => more(g, (r, h) => el.cons(x, el.call(go, [r], h), h), (h) => el.cons(x, null, h))));
    return this.call(go, [d], facts);
  },
  /** 番号の範囲 r の順に引いて並べる。外へ出たら、そこまで。 */
  gather(d, r, facts) {
    if (d.t.k !== "list" && d.t.k !== "range") return this.coerce(d, list(this.fields(d).reduce((t, x) => join(t, x.t, this.line), { k: "never" })), facts, (x, f) => this.gather(x, r, f));
    const go = this.loop("gather", 2, (el, [xs, is], f) => el.each(is, f, (i, more, g) => el.bind(el.toWord(i, g, (w, h) => el.pick(xs, w, h)), g, (x, h) =>
      more(h, (rest, m) => el.cons(x, el.call(go, [xs, rest], m), m), (m) => el.cons(x, null, m)), nothing)));
    return this.call(go, [d, r], facts);
  },

  // -------------------------------------------------------------------------
  // `x ' k`：鍵は字面で読む。名前は欄、整数は位置、`k~` はそこから後ろ、`[a ~ b]` は切り出し、括った式と `@i` は計算した鍵。
  // -------------------------------------------------------------------------
  keyOf(k, env, facts, line, K) {
    const none = nothing;
    const run = (t, f, J) => this.bind(this.settle(this.term(t, env, f, line), f), f, J, none);
    if (!k || k.type !== "atom") return run(k, facts, (d, f) => K({ k: "value", d }, f));
    const pre = k.pre.join("");
    const post = k.post.join("");
    if (post !== "" && post !== "~") throw new NotYet("鍵の形", line);
    const rest = post === "~";
    const bare = { ...k, pre: [], post: [] };
    const n = k.core.c === "lit" && /^-?[0-9]+$/.test(k.core.text) && ["", "-", "~"].includes(pre) ? Number(k.core.text) * (pre === "-" ? -1 : 1) : null;
    if (n !== null) return K({ k: rest ? "from" : "at", i: n }, facts);
    if (pre === "" && !rest && k.core.c === "name") return K({ k: "name", name: k.core.name }, facts);
    if (pre === "" && !rest && k.core.c === "bracket" && k.core.rows.length === 1) {
      const [r] = k.core.rows;
      const t = r && r.type === "seq" && r.terms.length === 1 ? r.terms[0] : null;
      if (t && t.type === "infix" && t.sym === "~" && t.left && t.right && !(t.left.type === "infix" && t.left.sym[0] === "~")) {
        return run(t.left, facts, (a, f) => run(t.right, f, (b, g) => this.points([a, b], g, (x, y, h) => {
          if (!seats(x.t) || !seats(y.t)) throw new NotYet(`${showType(seats(x.t) ? y.t : x.t)} の番号`, line);
          return this.toWord(x, h, (p, m) => this.toWord(y, m, (q, o) => K({ k: "slice", a: p, b: q }, o), none), none);
        })));
      }
    }
    // `@i`・`(i)`・`(i)~`・字面の文字列は、値を鍵にする。`~i` は長さ1の切り出しで、その要素と同じ。
    if (!["", "@", "~"].includes(pre)) throw new NotYet("鍵の形", line);
    if (rest && k.core.c === "name" && pre === "") throw new NotYet("名前に `~` を付けた鍵", line);
    return run(bare, facts, (d, f) => K({ k: rest ? "after" : "value", d }, f));
  },
  getKey(d, key, facts) {
    switch (key.k) {
      case "name": {
        const i = d.d !== "fn" && d.t.k === "struct" ? d.t.names.indexOf(key.name) : -1;
        return i < 0 ? nothing(facts) : this.cell(this.fields(d)[i], facts);
      }
      case "at":
        return this.at(d, key.i, facts);
      case "from":
        return this.from(d, key.i, facts);
      case "slice":
        return this.slice(d, key.a, key.b, facts);
      case "after":
        return this.single(key.d, facts, (i, f) => {
          if (!seats(i.t)) throw new NotYet(`${showType(i.t)} の番号`, this.line);
          return this.toWord(i, f, (w, g) => this.fromKey(d, w, g));
        });
    }
    const i = key.d;
    if (i.d === "fn") return nothing(facts);
    if (seats(i.t)) return this.toWord(i, facts, (w, f) => this.pick(d, w, f));
    if (i.t.k === "range" && seats(i.t.el)) return this.gather(d, i, facts);
    if (isText(i.t) || i.t.k === "char") {
      // 文字列の鍵は、欄の名前。
      if (d.d === "fn" || d.t.k !== "struct") return nothing(facts);
      const parts = this.fields(d);
      const go = (n, f) => (n === parts.length ? nothing(f) : this.same(i, this.text(d.t.names[n]), f, (g) => this.cell(parts[n], g), (g) => go(n + 1, g)));
      return go(0, facts);
    }
    if (isPoint(i.t)) throw new NotYet(`${showType(i.t)} の番号`, this.line);
    throw new NotYet(`${showType(i.t)} の鍵`, this.line);
  },

  // -------------------------------------------------------------------------
  // 器を作る
  // -------------------------------------------------------------------------
  /** 頭 x に、器を返す節 tail を続けた器（tail が null なら x だけの器）。 */
  cons(x, tail, facts, el) {
    const d = x.d === "fn" ? this.pack(x) : x;
    return this.vessel([{ d }, ...(tail ? [{ e: tail }] : [])], facts, el);
  },
  /** 要素（d）と撒く節（e）を、前から置いた1つの器。 */
  vessel(items, facts, el = { k: "never" }) {
    const line = this.line;
    for (const { d, e } of items) {
      const t = d ? d.t : e.t;
      el = join(el, d || !["list", "tup", "range"].includes(t.k) ? t : t.k === "tup" ? t.ts.reduce((x, y) => join(x, y, line)) : t.el, line);
    }
    if (el.k === "never" || el.k === "void") return stop("まだ型の決まらない器", line);
    const go = (i, out, f) => {
      if (i === items.length) {
        const mv = out.every((it) => it.e && it.e.mv);
        const own = out.filter((it) => it.d).map((it) => it.d);
        return this.lodge(own, f, (ds, g) => {
          let j = 0;
          return { n: "build", el, items: out.map((it) => (it.d ? { p: ds[j++].p } : it)), t: list(el), mv, facts: g };
        });
      }
      const { d, e } = items[i];
      if (d) return this.coerce(d, el, f, (x, g) => go(i + 1, [...out, { d: x }], g));
      return go(i + 1, [...out, { e: this.spill(e, el, f) }], f);
    };
    return go(0, [], facts);
  },
  /** 後置 `~`：1段下ろす。並びの並びは、中の並びを前から繋いだ1つの並びになる。1段の並びと、並びでない物は、そのまま。 */
  lower(e, facts) {
    if (tier(e.t) < 2) return e;
    return this.bind(e, facts, (d, f) => {
      if (d.t.k === "tup") return this.close(this.fields(d), "keep", f, this.line);
      const go = this.loop("lower", 1, (me, [xs], g) => me.each(xs, g, (x, more, h) => more(h, (r, m) => me.close([x, { d: "sp", t: d.t.el, e: me.call(go, [r], m) }], "keep", m, me.line), (m) => me.leaf(x, m))));
      return this.call(go, [d], f);
    }, nothing);
  },
  /** 前置 `~`：1段上げる。数・文字・関数は、上げても同じ物（1つの値と、それ1つの並びは見分けが付かない）。 */
  lift(d) {
    return d.d === "fn" || (!tier(d.t) && d.t.k !== "struct") ? d : value(tup([d.t]), d.p);
  },
  /** 撒く節の答えを、要素の型 el の器にそろえる（範囲は並べる）。 */
  spill(e, el, facts) {
    if (["never", "void"].includes(e.t.k) || sameType(e.t, list(el))) return e;
    return this.bind(e, facts, (d, f) => {
      if (d.t.k === "range") return this.spill(this.fill(d, f), el, f);
      if (d.t.k !== "list") return this.coerce(d, list(el), f, (x, g) => this.leaf(x, g));
      const go = this.loop(`recast ${typeKey(el)}`, 1, (me, [xs], g) => me.each(xs, g, (x, more, h) => more(h, (r, m) => me.cons(x, me.call(go, [r], m), m, el), (m) => me.cons(x, null, m, el))));
      return this.call(go, [d], f);
    }, nothing);
  },

  // -------------------------------------------------------------------------
  // 点なしの畳み `[op] x1 … xn`（R31）と、写し `[F,] x1 … xn`
  // -------------------------------------------------------------------------
  foldAll(sym, d, facts) {
    if (d.d === "fn") return nothing(facts);
    const { t } = d;
    if (!["list", "range", "tup"].includes(t.k)) return this.leaf(d, facts);
    const none = nothing;
    if (sym === ",") return this.leaf(d, facts);
    if (sym === "&") return this.at(d, -1, facts);
    if (sym === "|") return this.at(d, 0, facts);
    if (sym === ";") return this.bind(this.length(d, facts), facts, (n, f) => this.bind(this.logic("&&", n, int(1), INT, f), f, (b, g) => this.compare("=", b, int(1), g, (h) => this.at(d, -1, h), none), none), none);
    const right = sym === "^";
    if (right && t.k === "range") return this.coerce(d, list(t.el), facts, (x, f) => this.foldAll(sym, x, f));
    const eq = sym === "==" || sym === "=";
    // 2つを1つに。比べの点なしは積（小さい方・大きい方・同じ値）。
    const two = (el, a, x, f) => {
      if (ARITH.has(sym)) return right ? el.arith(sym, x, a, f) : el.arith(sym, a, x, f);
      if (BITS.has(sym)) return el.bits(sym, a, x, f);
      return el.compareTo(sym[0], a, x, f, (g) => el.leaf(a, g), (g) => el.leaf(x, g));
    };
    // 途中で溢れて無くなったら、次の要素から続ける（`!_` は両側の単位なので、並びをそのまま畳むのと同じ）。
    const again = (el, a, x, f, go, start) => (eq ? (sym === "=" ? el.compareTo("=", a, x, f, (g) => go(a, g), none) : el.same(a, x, f, (g) => go(a, g), none)) : el.bind(two(el, a, x, f), f, go, start));
    if (t.k === "tup") {
      const parts = this.fields(d);
      if (right) parts.reverse();
      const go = (i, acc, f) => (i === parts.length ? this.leaf(acc, f) : again(this, acc, parts[i], f, (v, g) => go(i + 1, v, g), (g) => (i + 1 < parts.length ? go(i + 2, parts[i + 1], g) : none(g))));
      return go(1, parts[0], facts);
    }
    const see = (el, xs, f, K) => (right ? el.back(xs, f, K) : el.each(xs, f, K));
    const { line } = this;
    const start = this.loop(`fold${sym}`, 1, (el, [xs], f) => see(el, xs, f, (x, more, g) => more(g, (r, h) => el.call(go, [x, r], h), (h) => el.leaf(x, h))), line);
    const go = this.loop(`fold${sym}.go`, 2, (el, [acc, xs], f) => see(el, xs, f, (x, more, g) =>
      again(el, acc, x, g, (s, h) => more(h, (r, m) => el.call(go, [s, r], m), (m) => el.leaf(s, m)), (h) => more(h, (r, m) => el.call(start, [r], m), none))), line);
    return this.call(start, [d], facts);
  },
  /** 名前の付いた2つの口の関数へ撒く：左からの畳み込み（R51）。要素が1つなら、口が1つ残った関数。 */
  foldWith(fn, d, facts) {
    const { line } = this;
    const start = this.loop("reduce", 2, (el, [g, xs], f) => el.each(xs, f, (x, more, h) => more(h, (r, m) => el.call(go, [g, x, r], m), nothing)), line);
    const go = this.loop("reduce.go", 3, (el, [g, acc, xs], f) => el.each(xs, f, (x, more, h) =>
      el.bind(el.give(g, [acc, x], h), h, (s, m) => more(m, (r, o) => el.call(go, [g, s, r], o), (o) => el.leaf(s, o)), (m) => more(m, (r, o) => el.call(start, [g, r], o), nothing))), line);
    return this.each(d, facts, (x, more, f) => more(f, (r, g) => {
      if (r.d === "fn" || r.t.k === "list" || r.t.k === "range") return this.call(go, [fn, x, r], g);
      const parts = this.fields(r);
      const step = (i, acc, h) => (i === parts.length ? this.leaf(acc, h) : this.bind(this.give(fn, [acc, parts[i]], h), h, (v, m) => step(i + 1, v, m), (m) => (i + 1 < parts.length ? step(i + 2, parts[i + 1], m) : nothing(m))));
      return step(0, x, g);
    }, (g) => this.give(fn, [x], g)));
  },
  /** 関数へ、値を順に渡した答え。 */
  give(fn, args, facts) {
    const cx = { terms: [], env: null, place: "keep", line: this.line };
    const go = (i, cur, f) => (i === args.length ? this.leaf(cur, f) : this.bind(this.step(cx, 0, [cur], null, args[i], f), f, (v, g) => go(i + 1, v, g), nothing));
    return go(0, fn, facts);
  },
  /** `[F,] x1 … xn`：要素ごとに F。無くなった要素は抜ける。 */
  mapAll(fn, d, facts) {
    if (d.d === "fn") return nothing(facts);
    if (gaps(d.t)) return this.stand(d, facts, (ds, f) => (ds.length ? this.mapAll(fn, row(ds), f) : nothing(f)));
    if (d.t.k !== "list" && d.t.k !== "range") {
      const parts = this.fields(d);
      const go = (i, out, f) => {
        if (i === parts.length) return out.length ? this.leaf(row(out), f) : nothing(f);
        return this.bind(this.settle(this.give(fn, [parts[i]], f), f), f, (v, g) => go(i + 1, [...out, v], g), (g) => go(i + 1, out, g));
      };
      return go(0, [], facts);
    }
    const go = this.loop("map", 2, (el, [g, xs], f) => el.each(xs, f, (x, more, h) => el.bind(el.settle(el.give(g, [x], h), h), h, (v, m) =>
      more(m, (r, o) => el.cons(v, el.call(go, [g, r], o), o), (o) => el.cons(v, null, o)), (m) => more(m, (r, o) => el.call(go, [g, r], o), nothing))), this.line);
    return this.call(go, [fn, d], facts);
  },
};
export { FLIP, FULL, arithRange, val, one };
