/**
 * 木 → 型の付いた木（core.js）。
 *
 * やることは1つ：値の段（alpha2/javascript/interpret.js）と同じ順に行を畳む。ただし値の代わりに、型と原子（まだ値の決まらない席）を流す。
 * だから型は、書いた人に訊かず、値の生まれから全部出る。関数は種類でなく「どの木か」で流れるので、合成・部分適用・関数を渡す口は、ここで
 * 全部ほどけて、残るのは直に呼ぶ呼び出しだけになる（閉包も間接呼び出しも出さない）。
 *
 * 再帰する関数は、渡す物の型ごとに1つの実体（spec）にする。答えの型と「無いことがあるか」は、返らない（NEVER）から始めて変わらなくなるまで
 * 回す。型の生まれは有限なので止まる（呼ぶたびに型が大きくなる再帰だけは、名指しして断る）。
 *
 * 枝は場合分け：条件の在る最初の枝を選び、その値が答え（`!_` でも。次の枝へは落ちない）。どの枝の値も末尾になる。
 */
import { resolve } from "../javascript/resolve.js";
import {
  NotYet, NEVER, VOID, ONE, INT, FLOAT, CHAR, INT_MIN, INT_MAX, FULL, list, tup, struct, typeKey, sameType, showType, sizeOf, layout, words, hasList, join,
  arithRange, refine, nonZero,
} from "./types.js";
import { I, F, V, L, Facts, fv, bind as mkBind, val, nothing, one, stop, leaves, walk, rangeOf, fresh, isNew } from "./core.js";

const ARITH = new Set(["+", "-", "*", "/", "%", "^"]);
const ORDER = new Set(["<", "<=", ">", ">="]);
const FLIP = { "<": ">", "<=": ">=", ">": "<", ">=": "<=", "=": "=", "!=": "!=" };
const INLINE_SIZE = 80;
const INLINE_DEPTH = 40;
const NODE_LIMIT = 200_000;

// ---------------------------------------------------------------------------
// 木を見る小物（interpret.js と同じ形）
// ---------------------------------------------------------------------------
const isOp = (row, sym) => !!row && row.type === "op" && row.sym === sym;
const bareAtom = (t) => !!t && t.type === "atom" && t.pre.length === 0 && t.post.length === 0;
const bareName = (t) => (bareAtom(t) && t.core.c === "name" ? t.core.name : null);
const singleTerm = (row) => (row && row.type === "seq" && row.terms.length === 1 ? row.terms[0] : null);
const isIdAtom = (t) => !!t && t.type === "atom" && t.pre.length === 1 && t.pre[0] === "!" && !t.post.length && t.core.c === "unit" && !!t.core.nId;
const spreads = (t) => !!t && t.type === "atom" && ((t.post.length === 1 && t.post[0] === "~" && !t.pre.length) || (t.pre.length === 1 && t.pre[0] === "~" && !t.post.length));
const naked = (t) => ({ ...t, pre: [], post: [] });
const blockOf = (row) => {
  const t = singleTerm(row);
  return bareAtom(t) && t.core.c === "indent" ? t.core.rows : null;
};

function lambdaOf(rhs) {
  let r = rhs;
  for (let t = singleTerm(r); bareAtom(t) && (t.core.c === "bracket" || t.core.c === "indent") && t.core.rows.length === 1; t = singleTerm(r)) r = t.core.rows[0];
  return isOp(r, "?") ? r : null;
}

// 木に出る名前（束ねた名前は除かない。広めに集める）と大きさ。
const nameCache = new WeakMap();
function namesIn(x) {
  if (!x || typeof x !== "object") return new Set();
  if (nameCache.has(x)) return nameCache.get(x);
  const s = new Set();
  nameCache.set(x, s);
  const go = (y) => {
    if (!y || typeof y !== "object") return;
    if (Array.isArray(y)) return y.forEach(go);
    if (y.c === "name") s.add(y.name);
    for (const k of ["left", "right", "terms", "core", "rows"]) if (y[k]) go(y[k]);
  };
  go(x);
  return s;
}
const sizeCache = new WeakMap();
function treeSize(x) {
  if (!x || typeof x !== "object") return 0;
  if (sizeCache.has(x)) return sizeCache.get(x);
  let n = 1;
  for (const k of ["left", "right", "core"]) if (x[k]) n += treeSize(x[k]);
  for (const k of ["terms", "rows"]) if (x[k]) for (const y of x[k]) n += treeSize(y);
  sizeCache.set(x, n);
  return n;
}

const ID = { id: "_", name: "_", params: [{ k: "name", name: "x" }], native: (el, [d], facts) => el.leaf(d, facts), inline: true };
const fnDesc = (f, recv = []) => ({ d: "fn", stages: [{ f, recv }] });
const isId = (d) => d.d === "fn" && d.stages.length === 1 && d.stages[0].f === ID;
const value = (t, p) => ({ d: "val", t, p });

/** 積と構造体の中の器は、いつも空でない（無い物は欄にも要素にもならない）。 */
function solid(d, facts) {
  let i = 0;
  const go = (t, inner) => {
    if (t.k === "list") {
      if (inner) facts = facts.with(d.p[i], { ne: true });
      i += 2;
    } else if (t.ts) t.ts.forEach((u) => go(u, true));
    else i += words(t).length;
  };
  if (hasList(d.t)) go(d.t, false);
  return facts;
}

export class Elaborator {
  constructor(source) {
    const { rows, diagnostics, lineOf } = resolve(source);
    this.source = source.split(/\r\n|\r|\n/);
    this.diagnostics = diagnostics;
    this.lineOf = lineOf;
    this.defs = new Map();
    this.roots = [];
    this.lambdas = new WeakMap();
    this.lambdaCount = 0;
    this.data = new Map();
    this.specs = new Map();
    for (const row of rows) {
      const name = this.defName(row);
      if (name === null) this.roots.push(row);
      else if (!this.defs.has(name)) this.defs.set(name, { name, rhs: row.right, line: lineOf(row), op: lambdaOf(row.right) });
    }
    this.run();
  }

  defName(row) {
    if (!isOp(row, ":")) return null;
    const t = singleTerm(row.left);
    if (t && t.type === "atom" && t.core.c === "name" && !t.post.length && t.pre.every((p) => /^#+$/.test(p))) return t.core.name;
    throw new NotYet("名前1つでない左の `:` の行", this.lineOf(row));
  }

  // -------------------------------------------------------------------------
  // 不動点
  // -------------------------------------------------------------------------
  run() {
    for (let round = 0; ; round++) {
      if (round > 60) throw new Error("内部の誤り：型の不動点が 60 回で落ち着かない");
      this.changed = false;
      this.round = round;
      this.nodes = 0;
      this.depth = 0;
      this.globals = [];
      this.rows = this.roots.map((row, i) => this.visit(this.rowSpec(row, i)));
      if (!this.changed) break;
    }
    this.live = [...this.specs.values()].filter((s) => s.round === this.round);
    this.count = this.specs.size;
    for (const s of this.live) if (s.global && s.ret === NEVER && s.body.n === "stop") throw new NotYet("自分に戻る値の定義の輪", s.line);
  }

  spec(key, make) {
    let s = this.specs.get(key);
    if (!s) this.specs.set(key, (s = { key, id: this.specs.size, ret: NEVER, mv: false, append: false, round: -1, ...make() }));
    return this.visit(s);
  }

  // この回でまだなら、実体の本体を畳む。呼ぶ側より先に決まるので、輪でなければ1回で型が出る。
  visit(s) {
    if (s.round === this.round) return s;
    s.round = this.round;
    const depth = this.depth;
    this.depth = 0;
    const { args, body } = s.build();
    this.depth = depth;
    const ret = join(s.ret, body.t, s.line);
    s.args = args;
    s.body = body.n === "fn" ? body : this.fit(body, ret);
    const mv = s.mv || body.mv;
    let append = s.append;
    if (ret.k === "list") leaves(s.body, (n) => (append ||= n.n === "build" || (n.n === "val" && n.t.k !== "list") || (n.n === "call" && (n.spec.append || (n.t.k !== "list" && n.t.k !== "never")))));
    if (!sameType(ret, s.ret) || mv !== s.mv || append !== s.append) this.changed = true;
    Object.assign(s, { ret, mv, append });
    if (s.global && !this.globals.includes(s)) this.globals.push(s);
    return s;
  }

  // -------------------------------------------------------------------------
  // 節を作る口
  // -------------------------------------------------------------------------
  leaf(d, facts) {
    if (d.d === "fn") return { n: "fn", d, t: NEVER, mv: false, facts };
    if (d.t.k === "list") {
      const f = this.vesselFact(d, facts);
      if (f === "em") return nothing(facts);
      return val(d, facts, f !== "ne");
    }
    return val(d, facts);
  }
  vesselFact(d, facts) {
    const p = d.p[0];
    if (p.a === "l") return "ne";
    const f = facts.m.get(p.p.id);
    return f && f.ne ? "ne" : f && f.em ? "em" : null;
  }

  /** e が在れば K(値, 証拠)、無ければ A(証拠)。在る・無いの分かれ目は、全部ここを通る。 */
  bind(e, facts, K, none) {
    // 無い時の道でまだ持っていない形に当たっても、その道へ来るとは限らない。来た時に名指しして止まる。
    const A = (f) => this.hedge(() => none(f));
    if (++this.nodes > NODE_LIMIT) throw new NotYet("この大きさの式（無いことの分かれ道が多すぎる）", this.line);
    const f = e.facts || facts;
    switch (e.n) {
      case "val":
        if (!e.me) return K(e.d, f);
        return this.compare("<", value(INT, [e.d.p[0]]), value(INT, [e.d.p[1]]), f, (g) => K(e.d, g), A, "p");
      case "void":
        return A(f);
      case "stop":
        return e;
      case "fn":
        return K(e.d, f);
    }
    if (e.n === "bind") {
      e = this.fit(e, e.t);
      let present = 0;
      let absent = 0;
      let fns = 0;
      leaves(e, (n) => {
        if (n.n === "void") absent++;
        else if (n.n !== "stop") present++, (absent += n.mv ? 1 : 0), (fns += n.n === "fn" ? 1 : 0);
      });
      let cheap = null;
      if (present <= 1 && absent > 1) {
        cheap = A(facts);
        if (cheap.n !== "void" && !(cheap.n === "val" && !cheap.me)) cheap = null;
      }
      if (present <= 1 && (absent <= 1 || cheap)) return this.splice(e, f, K, A);
      if (fns) return this.splice(e, f, K, A);
    }
    if (e.t.k === "never") return e;
    if (e.t.k === "void") return e.n === "bind" ? this.splice(e, f, K, A) : mkBind([], e, stop("来ない道", this.line), A(f), this.line);
    let nw = false;
    leaves(e, (n) => (nw ||= n.n === "build" || (n.n === "call" && (n.spec.append || n.args.some(isNew))) || (n.n === "val" && (n.t.k !== "list" || n.d.p.some(isNew)))));
    const { x, d } = fresh(e.t, nw && e.t.k === "list");
    let g = f;
    if (e.t.k === "int") g = g.with(V(x[0]), rangeOf(e, f));
    if (e.t.k === "list") g = g.with(V(x[0]), { ne: true });
    const k = K(d, solid(d, g));
    return mkBind(x, e, k, e.mv ? A(f) : null, this.line);
  }
  // 在る出口が1つだけの節は、その出口に続きを直に繋ぐ（合流の席を作らない）。道によって関数が残る節（`inc (a / b)` の 0 除算の道など）も、道ごとに続ける。
  splice(e, facts, K, A) {
    if (e.n === "fn") return this.hedge(() => this.bind(e, facts, K, A));
    if (e.n !== "bind") return this.bind(e, facts, K, A);
    return mkBind(e.x, e.e, this.splice(e.k, facts, K, A), e.a && this.splice(e.a, facts, K, A), this.line);
  }
  /** 道ごとの答えを、合わせた型にそろえる（点や並びを器に置く。器を1つの要素として置く）。 */
  fit(e, t) {
    if (e.n === "bind") {
      const [k, a] = [this.fit(e.k, t), e.a && this.fit(e.a, t)];
      return k === e.k && a === e.a ? e : mkBind(e.x, e.e, k, a, this.line);
    }
    if (["void", "stop", "fn"].includes(e.n) || e.t.k === "never" || sameType(e.t, t)) return e;
    const f = e.facts || new Facts();
    if (e.n === "val" && !e.me) return this.coerce(e.d, t, f, (d, g) => this.leaf(d, g));
    return this.bind(e, f, (d, g) => this.coerce(d, t, g, (x, h) => this.leaf(x, h)), (g) => nothing(g));
  }
  hedge(path) {
    try {
      return path();
    } catch (err) {
      if (!(err instanceof NotYet)) throw err;
      return stop(err.what, err.line);
    }
  }
  // 評価する所：残った関数は `!_`。
  settle(e, facts) {
    if (e.n === "fn") return nothing(e.facts || facts);
    if (e.n !== "bind") return e;
    let fns = false;
    leaves(e, (n) => (fns ||= n.n === "fn"));
    return fns ? mkBind(e.x, e.e, this.settle(e.k, facts), e.a && this.settle(e.a, facts), this.line) : e;
  }

  prim(op, args, t, facts, more = {}) {
    return { n: "prim", op, args, t, mv: false, facts, ...more };
  }
  // 無い出口の無い計算を置いて、続ける。
  let1(e, facts, K) {
    return this.bind(e, facts, K, () => {
      throw new Error("内部の誤り：無い出口の無い計算に無い道が来た");
    });
  }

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
      return ({ "<": x.v < y.v, "<=": x.v <= y.v, ">": x.v > y.v, ">=": x.v >= y.v, "=": x.v === y.v, "!=": x.v !== y.v })[sym] ? K(facts) : A(facts);
    } else if (c === "p") {
      g = facts.with(x, { ne: true });
      h = facts.with(x, { em: true });
    }
    if (x.a !== "v" && y.a === "v") [x, y, sym] = [y, x, FLIP[sym]];
    return mkBind([], { n: "cmp", op: sym, args: [x, y], c, t: VOID, mv: true }, K(g), A(h), this.line);
  }

  // -------------------------------------------------------------------------
  // 型を合わせる（字面の Int は Float の相手に合わせる。器の要る所では、並べた物を器に置く）
  // -------------------------------------------------------------------------
  coerce(d, t, facts, K) {
    if (d.d === "fn" || sameType(d.t, t)) return K(d, facts);
    if (d.t.k === "int" && t.k === "float" && d.p[0].a === "i") return K(value(FLOAT, [F(Number(d.p[0].v))]), facts);
    if (d.t.k === "tup" && t.k === "tup" && d.t.ts.length === t.ts.length) {
      const parts = this.fields(d);
      const go = (i, p, f) => (i === parts.length ? K(value(t, p), f) : this.coerce(parts[i], t.ts[i], f, (x, g) => go(i + 1, [...p, ...x.p], g)));
      return go(0, [], facts);
    }
    if (t.k === "list" && (d.t.k !== "list" || t.el.k === "list")) {
      const items = d.t.k === "tup" && !sameType(d.t, t.el) ? this.fields(d) : [d];
      const go = (i, out, f) => {
        if (i < items.length) return this.coerce(items[i], t.el, f, (x, g) => go(i + 1, [...out, x], g));
        if (out.every((x) => x.p.every((at) => at.a === "i" || at.a === "f"))) return K(this.constant(t, out), f);
        return this.lodge(out, f, (ds, g) => this.let1({ n: "build", el: t.el, items: ds.map((x) => ({ p: x.p })), t, mv: false, facts: g }, g, K));
      };
      return go(0, [], facts);
    }
    throw new NotYet(`${showType(d.t)} を ${showType(t)} の所へ渡す形`, this.line);
  }
  // 器の要素になる値の中の器は、要素より先に無くならないように、別の積み場（arena）へ移す。
  lodge(ds, facts, K) {
    const done = ds.map((d) => [...d.p]);
    const jobs = [];
    ds.forEach((d, j) => {
      let i = 0;
      const go = (t) => {
        if (t.k === "list") {
          if (d.p[i].a !== "l") jobs.push([j, i, t]);
          i += 2;
        } else if (t.ts) t.ts.forEach(go);
        else i += words(t).length;
      };
      if (hasList(d.t)) go(d.t);
    });
    const go = (n, f) => {
      if (n === jobs.length) return K(ds.map((d, j) => value(d.t, done[j])), f);
      const [j, i, t] = jobs[n];
      const { x } = fresh(t);
      const e = { n: "ext", name: "sign_lodge", args: done[j].slice(i, i + 2), t, mv: false };
      done[j].splice(i, 2, ...x.map(V));
      this.nested = true;
      return mkBind(x, e, go(n + 1, f.with(V(x[0]), { ne: true })), null, this.line);
    };
    return go(0, facts);
  }
  // 全部が字面の器は、置いてある字面にする。
  constant(t, items) {
    const cells = items.flatMap((x) => x.p.map((at, i) => ({ ...layout(t.el)[i], v: at.v })));
    const key = `${sizeOf(t.el)}:${cells.map((c) => `${c.c}${c.size}${c.v}`).join(",")}`;
    if (!this.data.has(key)) this.data.set(key, { label: `d${this.data.size}`, cells });
    const { label } = this.data.get(key);
    return value(t, [L(label), L(label, sizeOf(t.el) * items.length)]);
  }
  text(s) {
    const chars = [...s];
    if (chars.some((c) => c.codePointAt(0) > 127)) throw new NotYet("ASCII でない文字の字面", this.line);
    return this.constant(list(CHAR), chars.map((c) => value(CHAR, [I(c.codePointAt(0))])));
  }

  fields(d) {
    if (d.t.k !== "tup" && d.t.k !== "struct") return [d];
    let i = 0;
    return d.t.ts.map((t) => value(t, d.p.slice(i, (i += words(t).length))));
  }

  // -------------------------------------------------------------------------
  // 行
  // -------------------------------------------------------------------------
  row(row, env, place, facts, line) {
    if (!row) throw new NotYet("被演算子の欠けた行（点なし）", line);
    this.line = line = this.lineOf(row) ?? line;
    const rows = blockOf(row);
    if (rows) return this.block(rows, env, place, facts, line);
    if (row.type === "seq") return this.fold({ terms: row.terms, env, place, line }, 0, [], null, facts);
    const side = place === "keep" ? "keep" : "eval";
    switch (row.sym) {
      case "?":
        return place === "keep" ? this.leaf(fnDesc(this.lambda(row, env, null, line)), facts) : nothing(facts);
      case "&":
        return this.bind(this.row(row.left, env, "eval", facts, line), facts, (d, f) => this.row(row.right, env, "eval", f, line), (f) => nothing(f));
      case "|": {
        const l = this.row(row.left, env, side, facts, line);
        if (l.n === "fn") {
          const r = this.row(row.right, env, side, facts, line);
          if (r.n === "void") return l;
          return r.n === "fn" ? nothing(facts) : r.mv ? this.bind(r, facts, (d, f) => this.leaf(d, f), (f) => this.leaf(l.d, f)) : r;
        }
        return this.bind(this.settle(l, facts), facts, (d, f) => this.leaf(d, f), (f) => this.row(row.right, env, place, f, line));
      }
      case ";": {
        const right = (f) => this.settle(this.row(row.right, env, "eval", f, line), f);
        const left = this.settle(this.row(row.left, env, "eval", facts, line), facts);
        return this.bind(left, facts, (d, f) => this.bind(right(f), f, (_, g) => nothing(g), (g) => this.leaf(d, g)), (f) => right(f));
      }
      case ",":
        return this.product(row, env, place, facts, line);
      case "==":
      case "!==": {
        const sym = row.sym === "==" ? "=" : "!=";
        return this.bind(this.row(row.left, env, "eval", facts, line), facts, (a, f) =>
          this.bind(this.row(row.right, env, "eval", f, line), f, (b, g) => this.compareTo(sym, a, b, g, (h) => this.leaf(a, h), (h) => nothing(h)), (g) => nothing(g)), (f) => nothing(f));
      }
      case ":":
        return this.structure([row], env, facts, line);
      default:
        throw new NotYet(`段 ${row.stage} の \`${row.sym}\``, line);
    }
  }

  compareTo(sym, a, b, facts, K, A) {
    const line = this.line;
    const go = (x, y, f) => {
      if (!sameType(x.t, y.t) || !["int", "float", "char"].includes(x.t.k)) throw new NotYet(`${showType(a.t)} と ${showType(b.t)} の比べ`, line);
      return this.compare(sym, x, y, f, K, A);
    };
    if (a.d === "fn" || b.d === "fn") return A(facts);
    if (a.t.k === "float") return this.coerce(b, FLOAT, facts, (y, f) => go(a, y, f));
    if (b.t.k === "float") return this.coerce(a, FLOAT, facts, (x, f) => go(x, b, f));
    return go(a, b, facts);
  }

  // `,` の積：無い辺は消え、丸ごとの関数は（2つ以上残れば）消える。辺が全部1つの値なら1次元。
  product(row, env, place, facts, line) {
    const sides = [];
    let r = row;
    for (; isOp(r, ","); r = r.right) sides.push(r.left);
    sides.push(r);
    const go = (i, kept, f) => {
      if (i === sides.length) {
        if (kept.length <= 1) return this.close(kept, place, f, line);
        const vals = kept.filter((d) => d.d !== "fn");
        if (vals.length <= 1) return this.close(vals, place, f, line);
        return this.leaf(value(tup(vals.map((d) => d.t)), vals.flatMap((d) => d.p)), f);
      }
      return this.bind(this.row(sides[i], env, "keep", f, line), f, (d, g) => go(i + 1, [...kept, d], g), (g) => go(i + 1, kept, g));
    };
    return go(0, [], facts);
  }

  // 字下げのブロック：欄の並び（定義の右辺・括りの中）か、枝（場合分け）か、手続き（`l1 & … & ln`）。
  block(rows, env, place, facts, line) {
    if (place === "keep" && rows.every((r) => isOp(r, ":") && bareName(singleTerm(r.left)))) return this.structure(rows, env, facts, line);
    if (rows.length === 1 && !isOp(rows[0], ":")) return this.row(rows[0], env, place, facts, line);
    const branches = rows.some((r) => isOp(r, ":"));
    const go = (i, f) => {
      const row = rows[i];
      if (!row) return nothing(f);
      if (branches && isOp(row, ":")) return this.bind(this.condition(row.left, env, f, line), f, (_, g) => this.settle(this.row(row.right, env, "eval", g, line), g), (g) => go(i + 1, g));
      const r = this.settle(this.row(row, env, "eval", f, line), f);
      return i === rows.length - 1 ? r : this.bind(r, f, (_, g) => go(i + 1, g), (g) => nothing(g));
    };
    return go(0, facts);
  }

  // 枝の条件。`!x` は x が無い時に立つ。
  condition(row, env, facts, line) {
    const t = singleTerm(row);
    if (t && t.type === "atom" && t.pre.length === 1 && t.pre[0] === "!" && !t.post.length && !t.core.nId) {
      const e = this.settle(this.term(naked(t), env, facts, line), facts);
      return this.bind(e, facts, (_, f) => nothing(f), (f) => one(f));
    }
    return this.settle(this.row(row, env, "eval", facts, line), facts);
  }

  // 欄の並び。書いた行が勝ち、終わりに撒いた土台（`this~`）は、書いていない欄だけを埋める。
  structure(rows, env, facts, line) {
    const names = [];
    const vals = [];
    const put = (name, d) => names.includes(name) || (names.push(name), vals.push(d));
    const go = (i, f) => {
      if (i === rows.length) return names.length ? this.leaf(value(struct([...names], vals.map((d) => d.t)), vals.flatMap((d) => d.p)), f) : nothing(f);
      const row = rows[i];
      const name = isOp(row, ":") ? bareName(singleTerm(row.left)) : null;
      if (!name) throw new NotYet("鍵が名前でない欄", line);
      const terms = row.right && row.right.type === "seq" ? row.right.terms : null;
      let n = terms ? terms.length : 0;
      if (i === rows.length - 1 && terms) while (n > 1 && terms[n - 1].type === "atom" && terms[n - 1].post.join("") === "~") n--;
      const rhs = terms && n < terms.length ? { type: "seq", terms: terms.slice(0, n) } : row.right;
      const bases = (j, g) => {
        if (!terms || j === terms.length || n === terms.length) return go(i + 1, g);
        return this.bind(this.term(naked(terms[j]), env, g, line), g, (d, h) => {
          if (d.d === "fn" || d.t.k !== "struct") throw new NotYet(`構造体でない土台（${d.d === "fn" ? "関数" : showType(d.t)}）`, line);
          this.fields(d).forEach((x, k) => put(d.t.names[k], x));
          return bases(j + 1, h);
        }, (h) => bases(j + 1, h));
      };
      const e = this.row(rhs, env, "keep", f, this.lineOf(row) ?? line);
      const missing = e.n === "void" ? (g) => bases(n, g) : () => stop(`欄 \`${name}\` の値が無い構造体`, line);
      return this.bind(e, f, (d, g) => {
        if (d.d === "fn") throw new NotYet("関数を持つ欄", line);
        put(name, d);
        return bases(n, g);
      }, missing);
    };
    return go(0, facts);
  }

  // -------------------------------------------------------------------------
  // 並び（空白の余積）：左から畳む。関数の後ろの値は適用、関数の後ろの関数は合成、ほかは積む。
  // 最後の口が括りの関数は、並びの残りを1つの器で受ける（仕様 852 行）。col がその時の、受ける関数と、その前までの並び。
  // -------------------------------------------------------------------------
  fold(cx, i, stack, col, facts) {
    const { terms, env, line } = cx;
    if (i === terms.length) {
      if (!col) return this.close(stack, cx.place, facts, line);
      const e = this.close(stack, "keep", facts, line);
      return this.bind(e, facts, (d, f) => this.apply(cx, i, col.base, col.fn, d, f), (f) => this.close([...col.base, col.fn], cx.place, f, line));
    }
    const t = terms[i];
    if (spreads(t)) return this.spread(cx, i, stack, col, facts);
    const e = this.term(t, env, facts, line);
    if (i === terms.length - 1 && !stack.length && !col) return cx.place === "keep" ? e : this.settle(e, facts);
    return this.bind(e, facts, (d, f) => this.step(cx, i + 1, stack, col, d, f), (f) => this.fold(cx, i + 1, stack, col, f));
  }
  step(cx, i, stack, col, d, facts) {
    const top = stack[stack.length - 1];
    if (!top || top.d !== "fn") return this.fold(cx, i, [...stack, d], col, facts);
    const base = stack.slice(0, -1);
    if (d.d === "fn") {
      const stages = [...top.stages, ...d.stages].filter((s) => s.f !== ID);
      return this.fold(cx, i, [...base, stages.length ? { d: "fn", stages } : fnDesc(ID)], col, facts);
    }
    if (!col && this.takesRest(top) && i < cx.terms.length) return this.fold(cx, i, [d], { base, fn: top }, facts);
    return this.apply(cx, i, base, top, d, facts, col);
  }
  takesRest(fn) {
    const { f, recv } = fn.stages[0];
    return !!f.params && f.params.length - recv.length === 1 && f.params[recv.length].k === "vessel";
  }
  apply(cx, i, base, fn, d, facts, col = null) {
    const [{ f, recv }, ...later] = fn.stages;
    const got = [...recv, d];
    const rest = later.length ? [{ d: "fn", stages: later }] : [];
    if (got.length < f.params.length) return this.fold(cx, i, [...base, { d: "fn", stages: [{ f, recv: got }, ...later] }], col, facts);
    const e = this.call(f, got, facts, cx.line);
    if (!later.length && !base.length && !col && i === cx.terms.length) return e;
    return this.bind(e, facts, (v, g) => (later.length ? this.apply(cx, i, base, rest[0], v, g, col) : this.step(cx, i, base, col, v, g)), (g) => this.fold(cx, i, [...base, ...rest], col, g));
  }

  // 撒いた項（`xs~`・`~e`）。関数の口へは要素を前から渡し、並びの中では要素を並べる。
  spread(cx, i, stack, col, facts) {
    const { env, line } = cx;
    const e = this.settle(this.term(naked(cx.terms[i]), env, facts, line), facts);
    const top = stack[stack.length - 1];
    if (top && top.d === "fn") {
      if (!col && this.takesRest(top)) return this.fold(cx, i, [], { base: stack.slice(0, -1), fn: top }, facts);
      return this.bind(e, facts, (d, f) => {
        const { f: g, recv } = top.stages[0];
        if (g.sec && g.params.length === 2 && !recv.length && top.stages.length === 1) {
          const r = this.foldAll(g, d, f, line);
          return this.bind(r, f, (v, h) => this.step(cx, i + 1, stack.slice(0, -1), col, v, h), (h) => this.fold(cx, i + 1, stack.slice(0, -1), col, h));
        }
        if (d.t.k !== "tup" || i + 1 < cx.terms.length) throw new NotYet("長さの分からない器を撒いて関数の口へ渡す形", line);
        const feed = (j, st, h) => {
          const parts = this.fields(d);
          if (j === parts.length) return this.fold(cx, i + 1, st, col, h);
          const sub = { ...cx, terms: [], place: "keep" };
          return this.bind(this.step(sub, 0, st, null, parts[j], h), h, (v, m) => feed(j + 1, [v], m), (m) => feed(j + 1, [], m));
        };
        return feed(0, stack, f);
      }, (f) => this.fold(cx, i + 1, stack, col, f));
    }
    if (e.n === "void") return this.fold(cx, i + 1, stack, col, facts);
    const sp = e.n === "val" ? { d: "sp", t: e.t, v: e.d, e } : { d: "sp", t: e.t, e };
    return this.fold(cx, i + 1, [...stack, sp], col, facts);
  }

  // 並びの終わり：関数が値の後ろに残れば `!_`、値が1つならその値、2つ以上なら器。
  close(stack, place, facts, line) {
    let s = stack;
    const top = s[s.length - 1];
    if (top && top.d === "fn" && (place !== "keep" || s.length > 1)) s = s.slice(0, -1);
    if (!s.length) return nothing(facts);
    if (s.length === 1 && s[0].d !== "sp") return this.leaf(s[0], facts);
    if (s.length === 1) return s[0].e;
    // 撒いた積（長さの分かる物）は、その場で並べる。
    s = s.flatMap((d) => (d.d === "sp" && d.v && d.t.k !== "list" ? this.fields(d.v) : [d]));
    const isText = (d) => d.t.k === "list" && d.t.el.k === "char";
    const text = s.some((d) => isText(d)) && s.every((d) => isText(d) || d.t.k === "char");
    if (!text && !s.some((d) => d.d === "sp")) return this.leaf(value(tup(s.map((d) => d.t)), s.flatMap((d) => d.p)), facts);
    // 文字列どうしの隣は繋がる。撒いた物があれば、要素を前から置いた1つの器。
    const flows = (d) => d.d === "sp" || (text && isText(d));
    let el = NEVER;
    for (const d of s) el = join(el, !flows(d) || !["list", "tup"].includes(d.t.k) ? d.t : d.t.k === "list" ? d.t.el : d.t.ts.reduce((x, y) => join(x, y, line)), line);
    if (el.k === "never" || el.k === "void") return stop("まだ型の決まらない器", line);
    const go = (i, items, f) => {
      if (i === s.length) {
        const mv = items.every((it) => it.e && it.e.mv);
        const own = items.filter((it) => it.d).map((it) => it.d);
        return this.lodge(own, f, (ds, g) => {
          let j = 0;
          return { n: "build", el, items: items.map((it) => (it.d ? { p: ds[j++].p } : it)), t: list(el), mv, facts: g };
        });
      }
      const d = s[i];
      if (flows(d)) return go(i + 1, [...items, { e: d.e || this.leaf(d, f) }], f);
      return this.coerce(d, el, f, (x, g) => go(i + 1, [...items, { d: x }], g));
    };
    return go(0, [], facts);
  }

  // -------------------------------------------------------------------------
  // 項
  // -------------------------------------------------------------------------
  term(t, env, facts, line) {
    if (!t) throw new NotYet("被演算子の欠けた項（点なし）", line);
    this.line = line;
    if (t.type === "infix") return this.infix(t, env, facts, line);
    if (isIdAtom(t)) return this.leaf(fnDesc(ID), facts);
    if (t.post.length) throw new NotYet(`後置の印 \`${t.post.join("")}\``, line);
    let e = this.core(t.core, env, facts, line);
    for (let i = t.pre.length - 1; i >= 0; i--) {
      const p = t.pre[i];
      if (p === "!" && !t.core.nId) {
        e = this.bind(this.settle(e, facts), facts, (_, f) => nothing(f), (f) => this.leaf(fnDesc(ID), f));
        continue;
      }
      if (p !== "-") throw new NotYet(`前置の印 \`${p}\``, line);
      e = this.bind(this.settle(e, facts), facts, (d, f) => this.negate(d, f), (f) => nothing(f));
    }
    return e;
  }

  core(c, env, facts, line) {
    switch (c.c) {
      case "lit":
        return this.leaf(this.literal(c.text, line), facts);
      case "unit":
        return nothing(facts);
      case "name":
        return this.name(c.name, env, facts, line);
      case "bracket":
        if (c.rows.length !== 1) return this.block(c.rows, env, "keep", facts, line);
        return this.section(c.rows[0], env, facts, line) || this.row(c.rows[0], env, "keep", facts, line);
      case "indent":
        return this.block(c.rows, env, "keep", facts, line);
      case "abs":
        return this.bind(this.row(c.rows[0], env, "eval", facts, line), facts, (d, f) => this.absolute(d, f), (f) => nothing(f));
      case "norm":
        return this.bind(this.row(c.rows[0], env, "eval", facts, line), facts, (d, f) => this.length(d, f), (f) => this.leaf(value(INT, [I(0)]), f));
      default:
        throw new NotYet(`\`${c.c}\``, line);
    }
  }

  literal(text, line) {
    if (/^-?[0-9]+$/.test(text)) {
      const v = BigInt(text);
      if (v < INT_MIN || v > INT_MAX) throw new NotYet(`Int に入らない字面 \`${text}\``, line);
      return value(INT, [I(v)]);
    }
    if (/^-?[0-9]+\.[0-9]+$/.test(text)) return value(FLOAT, [F(Number(text))]);
    if (/^`[^]+`$/.test(text)) return this.text(text.slice(1, -1));
    if (/^\\[^]$/.test(text)) return value(CHAR, [I(text.codePointAt(1))]);
    throw new NotYet(`字面 \`${text}\``, line);
  }

  name(name, env, facts, line) {
    for (let e = env; e; e = e.parent) {
      const b = e.vars.get(name);
      if (!b) continue;
      if (b.b === "d") return this.leaf(b.d, facts);
      if (b.b === "none") return nothing(facts);
      return b.b === "get" ? this.at(b.d, b.i, facts) : this.from(b.d, b.i, facts);
    }
    const def = this.defs.get(name);
    if (!def) return nothing(facts); // 未定義の名前は、読む段が warning で知らせて `!_`
    if (def.op) return this.leaf(fnDesc(this.lambda(def.op, null, name, def.line)), facts);
    return this.global(def, facts);
  }

  // 値の定義。畳んだ答えが字面か関数だけなら、その場で使う。そうでなければ、始めに1度だけ計算して置いた場所から読む。
  global(def, facts) {
    const s = this.spec(`:${def.name}`, () => ({
      name: def.name, line: def.line, global: true,
      build: () => ({ args: [], body: this.row(def.rhs, null, "keep", new Facts(), def.line) }),
    }));
    const b = s.body;
    if (!b || s.ret.k === "never") return b && b.n === "fn" ? this.leaf(b.d, facts) : stop(`まだ値の無い定義 \`${def.name}\``, def.line);
    if (b.n === "fn") return this.leaf(b.d, facts);
    if (b.n === "val" && b.d.p.every((at) => at.a !== "v")) return this.leaf(b.d, facts);
    if (b.n === "void") return nothing(facts);
    s.used = this.round;
    const read = (f) => this.load(L(`g${s.id}`), 0, s.ret, f, (d, g) => this.leaf(d, g));
    if (!s.mv || s.ret.k === "list") return read(facts);
    return this.let1(this.prim("ld", [L(`g${s.id}`, 8 * words(s.ret).length)], INT, facts, { off: 0, size: 8 }), facts, (p, f) => this.compare("!=", p, value(INT, [I(0)]), f, read, (g) => nothing(g)));
  }

  // 番地 p + off から型 t の値を読む。使わない語は、後で消える。
  load(p, off, t, facts, K) {
    const cells = t.k === "char" ? layout(t) : words(t).map((c, i) => ({ off: 8 * i, c, size: 8 }));
    const go = (i, out, f) => {
      if (i === cells.length) {
        const d = value(t, out);
        return K(d, solid(d, t.k === "list" ? f.with(out[0], { ne: true }) : f));
      }
      const { off: o, c, size } = cells[i];
      const e = this.prim("ld", [p], c === "x" ? FLOAT : size === 1 ? CHAR : INT, f, { off: off + o, size, c });
      const { x } = fresh(e.t, isNew(p));
      return mkBind(x, e, go(i + 1, [...out, V(x[0])], size === 1 ? f.with(V(x[0]), { lo: 0n, hi: 255n, nz: false }) : f), null, this.line);
    };
    return go(0, [], facts);
  }

  move(p, k, facts, K) {
    if (k === 0) return K(p, facts);
    if (p.a === "l") return K(L(p.label, p.off + k), facts);
    const { x } = fresh(INT, isNew(p));
    return mkBind(x, this.prim("padd", [p], INT, facts, { k }), K(V(x[0]), facts), null, this.line);
  }

  // 前から i 番目（負なら後ろから）。
  at(d, i, facts) {
    if (d.t.k !== "list") {
      const parts = this.fields(d);
      const x = parts[i < 0 ? parts.length + i : i];
      return x ? this.leaf(x, facts) : nothing(facts);
    }
    const w = sizeOf(d.t.el);
    const [p, e] = d.p;
    if (i === 0 && this.vesselFact(d, facts) === "ne") return this.load(p, 0, d.t.el, facts, (x, f) => this.leaf(x, f));
    const read = (q) => (f) => this.load(q, 0, d.t.el, f, (x, g) => this.leaf(x, g));
    if (i >= 0) return this.move(p, i * w, facts, (q, f) => this.compare("<", value(INT, [q]), value(INT, [e]), f, read(q), (g) => nothing(g), "p"));
    return this.move(e, i * w, facts, (q, f) => this.compare("<=", value(INT, [p]), value(INT, [q]), f, read(q), (g) => nothing(g), "p"));
  }
  // i 番目から後ろ全部。
  from(d, i, facts) {
    if (i === 0) return this.leaf(d, facts);
    if (d.t.k !== "list") {
      const parts = this.fields(d).slice(i);
      if (!parts.length || i < 0) return i < 0 ? this.leaf(d, facts) : nothing(facts);
      if (parts.length === 1) return this.leaf(parts[0], facts);
      return this.leaf(value(d.t.k === "struct" ? struct(d.t.names.slice(i), d.t.ts.slice(i)) : tup(parts.map((x) => x.t)), parts.flatMap((x) => x.p)), facts);
    }
    if (i < 0) throw new NotYet("後ろから数えた始まりの範囲", this.line);
    const [p, e] = d.p;
    return this.move(p, i * sizeOf(d.t.el), facts, (q, f) => this.compare("<", value(INT, [q]), value(INT, [e]), f, (g) => this.leaf(value(d.t, [q, e]), g), (g) => nothing(g), "p"));
  }
  // 計算した番号。負なら後ろから。
  pick(d, i, facts) {
    if (d.t.k !== "list") {
      if (d.t.k !== "tup") throw new NotYet("計算した番号で構造体を引く形", this.line);
      return this.coerce(d, list(d.t.ts.reduce((x, y) => join(x, y, this.line))), facts, (x, f) => this.pick(x, i, f));
    }
    const w = sizeOf(d.t.el);
    const [p, e] = d.p;
    const zero = value(INT, [I(0)]);
    const hit = (j, n) => (f) => this.compare("<", j, n, f, (g) => this.let1(this.prim("pidx", [p, j.p[0]], INT, g, { k: w }), g, (q, h) => this.load(q.p[0], 0, d.t.el, h, (x, m) => this.leaf(x, m))), (g) => nothing(g));
    return this.let1(this.prim("plen", [p, e], INT, facts, { k: w, r: { lo: 1n, hi: 1n << 48n, nz: true } }), facts, (n, f) =>
      this.compare(">=", i, zero, f, hit(i, n), (g) => this.let1(this.prim("add", [i.p[0], n.p[0]], INT, g, { r: arithRange("+", g.get(i.p[0]), g.get(n.p[0])).r }), g, (j, h) => this.compare(">=", j, zero, h, hit(j, n), (m) => nothing(m)))));
  }

  infix(t, env, facts, line) {
    const { sym } = t;
    if (!t.left || !t.right) throw new NotYet("点なしの区間", line);
    const side = (x) => (f) => this.settle(this.term(x, env, f, line), f);
    if (ARITH.has(sym)) {
      const [l, r] = [side(t.left), side(t.right)];
      const e = l(facts);
      // 片方が無ければ、もう片方がそのまま答え（`!_` は両側の単位）。書き写しが要る時は、小さい方を写す。
      if (e.mv && treeSize(t.right) > treeSize(t.left))
        return this.bind(r(facts), facts, (b, f) => this.bind(l(f), f, (a, g) => this.arith(sym, a, b, g), (g) => this.leaf(b, g)), (f) => l(f));
      return this.bind(e, facts, (a, f) => this.bind(r(f), f, (b, g) => this.arith(sym, a, b, g), (g) => this.leaf(a, g)), (f) => r(f));
    }
    if (ORDER.has(sym) && t.left.type === "infix" && ORDER.has(t.left.sym)) {
      const none = (f) => nothing(f);
      return this.bind(side(t.left.left)(facts), facts, (a, f) => this.bind(side(t.left.right)(f), f, (b, g) => this.bind(side(t.right)(g), g, (c, h) =>
        this.compareTo(t.left.sym, a, b, h, (m) => this.compareTo(sym, b, c, m, (n) => this.leaf(b, n), none), none), none), none), none);
    }
    if (FLIP[sym]) {
      const none = (f) => nothing(f);
      return this.bind(side(t.left)(facts), facts, (a, f) => this.bind(side(t.right)(f), f, (b, g) => this.compareTo(sym, a, b, g, (h) => this.leaf(a, h), none), none), none);
    }
    if (sym === "'") return this.get(t, env, facts, line);
    throw new NotYet(`中置 \`${sym}\``, line);
  }

  // `x ' k`：鍵は字面で読む。名前は欄、整数は位置、`k~` はそこから後ろ、括った式は計算した番号。
  get(t, env, facts, line) {
    const k = t.right;
    const e = this.settle(this.term(t.left, env, facts, line), facts);
    const none = (f) => nothing(f);
    if (k.type !== "atom") throw new NotYet("鍵の形", line);
    if (bareAtom(k) && k.core.c === "bracket") {
      return this.bind(e, facts, (d, f) => this.bind(this.settle(this.term(k, env, f, line), f), f, (i, g) => {
        if (i.t.k !== "int") throw new NotYet(`${showType(i.t)} の番号`, line);
        return this.pick(d, i, g);
      }, none), none);
    }
    const name = bareName(k);
    const lit = k.core.c === "lit" && /^[0-9]+$/.test(k.core.text) && !(k.pre.length && k.pre.join("") !== "-") ? Number(k.core.text) * (k.pre.length ? -1 : 1) : null;
    const neg = lit === null && k.core.c === "lit" && /^-[0-9]+$/.test(k.core.text) && !k.pre.length ? Number(k.core.text) : lit;
    const rest = k.post.join("") === "~";
    if (name === null && (neg === null || (k.post.length && !rest))) throw new NotYet("鍵の形", line);
    return this.bind(e, facts, (d, f) => {
      if (name !== null) {
        const i = d.t.k === "struct" ? d.t.names.indexOf(name) : -1;
        return i < 0 ? nothing(f) : this.leaf(this.fields(d)[i], f);
      }
      return rest ? this.from(d, neg, f) : this.at(d, neg, f);
    }, none);
  }

  arith(sym, a, b, facts) {
    const line = this.line;
    const [s, t] = [a.t.k, b.t.k];
    if (s === "float" || t === "float") {
      if (s !== t && (s !== "float" ? a : b).t.k !== "int") throw new NotYet(`${showType(a.t)} と ${showType(b.t)} の \`${sym}\``, line);
      return this.coerce(a, FLOAT, facts, (x, f) => this.coerce(b, FLOAT, f, (y, g) => this.floatArith(sym, x, y, g)));
    }
    if (s === "char" && t === "char" && sym === "-") return this.prim("sub", [a.p[0], b.p[0]], INT, facts, { r: { lo: -255n, hi: 255n, nz: false } });
    if (s !== "int" || t !== "int") throw new NotYet(`${showType(a.t)} と ${showType(b.t)} の \`${sym}\``, line);
    const [x, y] = [a.p[0], b.p[0]];
    if (sym === "^") return this.power(a, b, facts);
    const [ra, rb] = [facts.get(x), facts.get(y)];
    if (sym === "/" || sym === "%") {
      if (rb.lo === 0n && rb.hi === 0n) return nothing(facts);
      if (!nonZero(rb)) return this.compare("!=", b, value(INT, [I(0)]), facts, (f) => this.arith(sym, a, b, f), (f) => nothing(f));
      if (y.a === "i" && y.v === 1n) return this.leaf(sym === "/" ? a : value(INT, [I(0)]), facts);
    }
    const { r, ov } = arithRange(sym, ra, rb);
    if (x.a === "i" && y.a === "i") {
      const v = { "+": x.v + y.v, "-": x.v - y.v, "*": x.v * y.v, "/": y.v && x.v / y.v, "%": y.v && x.v % y.v }[sym];
      return v < INT_MIN || v > INT_MAX ? nothing(facts) : this.leaf(value(INT, [I(v)]), facts);
    }
    if (y.a === "i" && y.v === 0n && (sym === "+" || sym === "-")) return this.leaf(a, facts);
    if (x.a === "i" && x.v === 0n && sym === "+") return this.leaf(b, facts);
    if (sym === "*") {
      const [c, o] = x.a === "i" ? [x, b] : [y, a];
      if (c.a === "i" && c.v === 1n) return this.leaf(o, facts);
      if (c.a === "i" && c.v === 0n) return this.leaf(value(INT, [I(0)]), facts);
    }
    const op = { "+": "add", "-": "sub", "*": "mul", "/": "div", "%": "mod" }[sym];
    if ((sym === "+" || sym === "*") && x.a === "i") return this.prim(op, [y, x], INT, facts, { mv: ov, r, ra: rb, rb: ra });
    return this.prim(op, [x, y], INT, facts, { mv: ov, r, ra, rb });
  }
  floatArith(sym, a, b, facts) {
    const [x, y] = [a.p[0], b.p[0]];
    if (sym === "%" || sym === "^") throw new NotYet(`Float の \`${sym}\``, this.line);
    const op = { "+": "fadd", "-": "fsub", "*": "fmul", "/": "fdiv" }[sym];
    if (sym === "/" && y.a === "f" && y.v === 0) return nothing(facts);
    if (x.a === "f" && y.a === "f") return this.leaf(value(FLOAT, [F({ fadd: x.v + y.v, fsub: x.v - y.v, fmul: x.v * y.v, fdiv: x.v / y.v }[op])]), facts);
    if (sym === "/" && y.a !== "f") return this.compare("!=", b, value(FLOAT, [F(0)]), facts, (f) => this.prim(op, [x, y], FLOAT, f), (f) => nothing(f));
    return this.prim(op, [x, y], FLOAT, facts);
  }
  power(a, b, facts) {
    const n = b.p[0].a === "i" ? b.p[0].v : null;
    if (n === null || n > 63n) throw new NotYet("字面の 0〜63 でない指数の `^`", this.line);
    if (n < 0n) return nothing(facts);
    const go = (k, acc, f) => (k === 0n ? this.leaf(acc, f) : this.bind(this.arith("*", acc, a, f), f, (d, g) => go(k - 1n, d, g), (g) => nothing(g)));
    return n === 0n ? this.leaf(value(INT, [I(1)]), facts) : go(n - 1n, a, facts);
  }
  negate(d, facts) {
    if (d.t.k === "float") return this.floatArith("-", value(FLOAT, [F(-0)]), d, facts);
    if (d.t.k !== "int") throw new NotYet(`${showType(d.t)} に前置 \`-\``, this.line);
    return this.arith("-", value(INT, [I(0)]), d, facts);
  }
  absolute(d, facts) {
    const zero = d.t.k === "float" ? value(FLOAT, [F(0)]) : value(INT, [I(0)]);
    if (d.t.k !== "float" && d.t.k !== "int") throw new NotYet(`${showType(d.t)} の絶対値`, this.line);
    return this.compare("<", d, zero, facts, (f) => this.negate(d, f), (f) => this.leaf(d, f));
  }
  length(d, facts) {
    if (d.t.k !== "list") return this.leaf(value(INT, [I(this.fields(d).length)]), facts);
    if (d.p.every((at) => at.a === "l")) return this.leaf(value(INT, [I((d.p[1].off - d.p[0].off) / sizeOf(d.t.el))]), facts);
    return this.prim("plen", d.p, INT, facts, { k: sizeOf(d.t.el), r: { lo: 1n, hi: 1n << 48n, nz: true } });
  }

  // 点なしの区間 `[+]`・`[+ 2]`・`[2 -]`。
  section(row, env, facts, line) {
    const t = singleTerm(row);
    if (!t || t.type !== "infix" || (t.left && t.right) || !(ARITH.has(t.sym) || FLIP[t.sym])) return null;
    const make = (l, r, f) => this.leaf(fnDesc({ id: `(${t.sym})`, name: `[${t.sym}]`, sec: t.sym, l, r, params: Array((l ? 0 : 1) + (r ? 0 : 1)).fill({ k: "name" }) }), f);
    if (!t.left && !t.right) return make(null, null, facts);
    const e = this.settle(this.term(t.left || t.right, env, facts, line), facts);
    return this.bind(e, facts, (d, f) => make(t.left ? d : null, t.right ? d : null, f), (f) => make(null, null, f));
  }
  useSection(f, recv, facts) {
    const a = f.l || recv[0];
    const b = f.r || recv[recv.length - 1];
    if (ARITH.has(f.sec)) return this.arith(f.sec, a, b, facts);
    return this.compareTo(f.sec, a, b, facts, (g) => this.leaf(a, g), (g) => nothing(g));
  }

  // `[+] xs~`：前から2つずつ畳む。途中で溢れて無くなったら、次の要素から続ける（`!_` は両側の単位なので、並びをそのまま畳むのと同じ）。
  foldAll(sec, d, facts, line) {
    if (d.t.k !== "list") {
      const go = (parts, f) => (parts.length === 1 ? this.leaf(parts[0], f) : this.bind(this.useSection(sec, parts.slice(0, 2), f), f, (v, g) => go([v, ...parts.slice(2)], g), (g) => (parts.length > 2 ? go(parts.slice(2), g) : nothing(g))));
      return go(this.fields(d), facts);
    }
    const start = this.loop(`fold${sec.sec}`, 1, (el, [xs], f) => el.each(xs, f, (x, rest, g) => rest(g, (r, h) => el.call(go, [x, r], h, line), (h) => el.leaf(x, h))), line);
    const go = this.loop(`fold${sec.sec}.go`, 2, (el, [acc, xs], f) => el.each(xs, f, (x, rest, g) =>
      el.bind(el.useSection(sec, [acc, x], g), g, (s, h) => rest(h, (r, m) => el.call(go, [s, r], m, line), (m) => el.leaf(s, m)), (h) => rest(h, (r, m) => el.call(start, [r], m, line), (m) => nothing(m)))), line);
    return this.call(start, [d], facts, line);
  }
  loop(name, n, native, line) {
    return { id: `~${name}`, name, params: Array(n).fill({ k: "name" }), native, recursive: true, line };
  }
  // 空でない器の先頭 x と、残り（在れば K(残り)、無ければ A）。
  each(xs, facts, K) {
    return this.load(xs.p[0], 0, xs.t.el, facts, (x, f) => K(x, (g, more, none) => this.bind(this.from(xs, 1, g), g, more, none), f));
  }

  // -------------------------------------------------------------------------
  // 関数
  // -------------------------------------------------------------------------
  lambda(op, env, name, line) {
    if (!this.lambdas.has(op)) {
      const f = { id: `f${this.lambdaCount++}`, name: name || "?", params: this.patterns(op.left, line), body: op.right, line, op };
      this.lambdas.set(op, f);
    }
    const f = this.lambdas.get(op);
    return env ? { ...f, env } : f;
  }
  patterns(left, line) {
    if (blockOf(left)) throw new NotYet("仮引数のブロック", line);
    if (!left || left.type !== "seq" || !left.terms.length) throw new NotYet("仮引数の無い関数か、この形の仮引数", line);
    return left.terms.map((t) => {
      const name = bareName(t);
      if (name !== null) return { k: "name", name };
      if (!bareAtom(t) || t.core.c !== "bracket" || t.core.rows.length !== 1 || t.core.rows[0].type !== "seq") throw new NotYet("この形の仮引数", line);
      const names = [];
      let rest = null;
      for (const x of t.core.rows[0].terms) {
        const n = bareName(x);
        const r = x.type === "atom" && x.pre.join("") === "~" && !x.post.length && x.core.c === "name" ? x.core.name : null;
        if ((n === null && r === null) || rest !== null) throw new NotYet("この形の括りの仮引数", line);
        if (n !== null) names.push(n);
        else rest = r;
      }
      return { k: "vessel", names, rest };
    });
  }

  // 口に渡した物を名前に束ねる。括りの中の名前は、渡した器の前からの射影。
  mouths(f, recv, facts, K) {
    const vars = new Map();
    const go = (i, g) => {
      if (i === recv.length) return K({ vars, parent: f.env || null }, g);
      const m = f.params[i];
      const d = recv[i];
      if (m.k === "name") return vars.set(m.name, { b: "d", d }), go(i + 1, g);
      m.names.forEach((n, j) => vars.set(n, d.d === "fn" ? (j ? { b: "none" } : { b: "d", d }) : { b: "get", d, i: j }));
      if (m.rest === null) return go(i + 1, g);
      if (!m.names.length) return vars.set(m.rest, { b: "d", d }), go(i + 1, g);
      if (d.d === "fn") return vars.set(m.rest, { b: "none" }), go(i + 1, g);
      if (d.t.k === "list" && m.names.length === 1) {
        // 空でない器の頭を1つ進めた所。空になるかは、使う所の枝が見る。
        return this.move(d.p[0], sizeOf(d.t.el), g, (q, h) => (vars.set(m.rest, { b: "d", d: value(d.t, [q, d.p[1]]) }), go(i + 1, h)));
      }
      return vars.set(m.rest, { b: "from", d, i: m.names.length }), go(i + 1, g);
    };
    return go(0, facts);
  }

  body(f, recv, facts, line) {
    if (f.native) return f.native(this, recv, facts, line);
    return this.mouths(f, recv, facts, (env, g) => this.settle(this.row(f.body, env, "eval", g, f.line), g));
  }

  // 名前を辿って自分に戻る関数か。
  recursive(f) {
    if (f.recursive !== undefined) return f.recursive;
    if (f.native) return false;
    const seen = new Set();
    const reach = (x) => {
      if (seen.has(x)) return;
      seen.add(x);
      const def = this.defs.get(x);
      if (def) namesIn(def.rhs).forEach(reach);
    };
    namesIn(f.op).forEach(reach);
    // 本体から着く定義の中に、この関数を書いた所があれば輪。
    const inside = (x, y) => x === y || (!!x && typeof x === "object" && ["left", "right", "core"].some((k) => inside(x[k], y)) || (!!x && ["terms", "rows"].some((k) => Array.isArray(x[k]) && x[k].some((z) => inside(z, y)))));
    let r = false;
    for (const x of seen) if (this.defs.has(x) && inside(this.defs.get(x).rhs, f.op)) r = true;
    this.lambdas.get(f.op).recursive = r;
    return r;
  }

  call(f, recv, facts, line) {
    if (f.sec) return this.useSection(f, recv, facts);
    const small = f.native ? f.inline : !this.recursive(f) && treeSize(f.op) <= INLINE_SIZE;
    if (small && this.depth < INLINE_DEPTH) {
      this.depth++;
      try {
        return this.body(f, recv, facts, line);
      } finally {
        this.depth--;
        this.line = line;
      }
    }
    // 再帰へ渡す並びは、長さを型から落とした器にする（回るたびに型が変わらないように）。
    const go = (i, ds, g) => {
      if (i === recv.length) return this.instance(f, ds, g, line);
      const d = recv[i];
      const m = f.params[i];
      let t = d.t;
      if (d.d !== "fn" && t.k === "tup" && t.ts.every((x) => sameType(x, t.ts[0])) && ((m.k === "vessel" && m.rest !== null) || t.ts.length > 3)) t = list(t.ts[0]);
      return d.d === "fn" ? go(i + 1, [...ds, d], g) : this.coerce(d, t, g, (x, h) => go(i + 1, [...ds, x], h));
    };
    return go(0, [], facts);
  }

  instance(f, recv, facts, line) {
    const atoms = [];
    const plan = this.abstract({ d: "fn", stages: [{ f, recv }] }, atoms);
    const n = (this.made ||= new Map()).get(f.id) || 0;
    if (!this.specs.has(plan.key)) this.made.set(f.id, n + 1);
    if (n > 60) throw new NotYet(`呼ぶたびに渡す型が大きくなる再帰（\`${f.name}\`）`, line);
    const s = this.spec(plan.key, () => ({
      name: f.name, line: f.line,
      build: () => {
        const args = [];
        let g = new Facts();
        const take = (t) => {
          const { x, d } = fresh(t);
          // 器の口の席に印を付ける（plain は、口が器そのもの）。
          let i = 0;
          const tag = (u, plain) => {
            if (u.k === "list") for (const p of x.slice(i, (i += 2))) Object.assign(p, { vessel: plain ? "plain" : "field", pair: x });
            else if (u.ts) u.ts.forEach((v) => tag(v, false));
            else i += words(u).length;
          };
          tag(t, true);
          args.push(...x);
          return d;
        };
        const inner = plan.make(take).stages[0];
        // 口に来た器は、いつも空でない。
        for (const d of inner.recv) if (d.d === "val") g = solid(d, d.t.k === "list" ? g.with(d.p[0], { ne: true }) : g);
        return { args, body: this.body(inner.f, inner.recv, g, f.line) };
      },
    }));
    this.line = line;
    return { n: "call", spec: s, args: atoms, t: s.ret, mv: s.mv, facts };
  }

  // 値の生まれを、型（鍵）と、渡す原子とに分ける。関数は木と、束ねた物の生まれで決まる。
  abstract(d, atoms) {
    if (d.d === "val") {
      atoms.push(...d.p);
      return { key: typeKey(d.t), make: (take) => take(d.t) };
    }
    const stages = d.stages.map(({ f, recv }) => {
      const rs = recv.map((x) => this.abstract(x, atoms));
      const parts = [];
      if (f.sec) for (const s of ["l", "r"]) if (f[s]) parts.push([s, this.abstract(f[s], atoms)]);
      const vars = [];
      if (f.env) {
        for (const n of [...namesIn(f.op)].sort()) {
          let b = null;
          for (let e = f.env; e && !b; e = e.parent) b = e.vars.get(n) || null;
          if (b) vars.push([n, b, b.d ? this.abstract(b.d, atoms) : null]);
        }
      }
      return {
        key: `${f.id}{${[...parts.map(([s, a]) => `${s}=${a.key}`), ...vars.map(([n, b, a]) => `${n}=${b.b}${b.i ?? ""}${a ? a.key : ""}`)].join(",")}}(${rs.map((r) => r.key).join(" ")})`,
        make: (take) => {
          const recv2 = rs.map((r) => r.make(take));
          let g = f;
          for (const [s, a] of parts) g = { ...g, [s]: a.make(take) };
          if (f.env) g = { ...g, env: { vars: new Map(vars.map(([n, b, a]) => [n, a ? { ...b, d: a.make(take) } : b])), parent: null } };
          return { f: g, recv: recv2 };
        },
      };
    });
    return { key: stages.map((s) => s.key).join(" "), make: (take) => ({ d: "fn", stages: stages.map((s) => s.make(take)) }) };
  }

  // -------------------------------------------------------------------------
  // 根の行：値の段の答え（showValue）と同じ字面を、1行ずつ書く。
  // -------------------------------------------------------------------------
  rowSpec(row, i) {
    const key = `row${i}`;
    if (!this.specs.has(key)) {
      const line = this.lineOf(row);
      this.specs.set(key, {
        key, id: this.specs.size, name: `row${i + 1}`, line, root: true, ret: NEVER, mv: false, append: false, round: -1,
        build: () => {
          const facts = new Facts();
          const end = (f) => this.put("text", [...this.text("\n").p], f, (g) => one(g));
          const e = this.settle(this.row(row, null, "eval", facts, line), facts);
          return { args: [], body: this.bind(e, facts, (d, f) => this.show(d, true, f, end), (f) => this.put("text", [...this.text("!_").p], f, end)) };
        },
      });
    }
    return this.specs.get(key);
  }
  put(what, args, facts, K) {
    return mkBind([], { n: "ext", name: `sign_put_${what}`, args, t: ONE, mv: false }, K(facts), null, this.line);
  }
  say(s, facts, K) {
    return this.put("text", [...this.text(s).p], facts, K);
  }
  show(d, top, facts, K) {
    const seq = (parts, open, shut) => {
      const go = (i, f) => (i === parts.length ? (top ? K(f) : this.say(shut, f, K)) : (i ? (g, k) => this.say(" ", g, k) : (g, k) => k(g))(f, (g) => parts[i](g, (h) => go(i + 1, h))));
      return top ? go(0, facts) : this.say(open, facts, (f) => go(0, f));
    };
    switch (d.t.k) {
      case "one":
        return this.say("_", facts, K);
      case "int":
      case "float":
      case "char":
        return this.put(d.t.k, d.p, facts, K);
      case "tup":
        return seq(this.fields(d).map((x) => (f, k) => this.show(x, false, f, k)), "[", "]");
      case "struct":
        return seq(this.fields(d).map((x, i) => (f, k) => this.say(`${d.t.names[i]}:`, f, (g) => this.show(x, false, g, k))), "[", "]");
      case "list": {
        if (d.t.el.k === "char") return top ? this.put("text", d.p, facts, K) : this.say("`", facts, (f) => this.put("text", d.p, f, (g) => this.say("`", g, K)));
        const each = this.loop("show", 1, (el, [xs], f) => el.each(xs, f, (x, rest, g) => el.show(x, false, g, (h) => rest(h, (r, m) => el.say(" ", m, (o) => el.call(each, [r], o, 0)), (m) => one(m)))), 0);
        const run = (f, k) => this.bind(this.call(each, [d], f, 0), f, (_, g) => k(g), (g) => k(g));
        const go = (f) => run(f, (g) => (top ? K(g) : this.say("]", g, K)));
        // 空の器は、値の段では `!_`。
        const some = (f) => this.bind(this.leaf(d, f), f, (_, g) => (top ? go(g) : this.say("[", g, go)), (g) => this.say("!_", g, K));
        return some(facts);
      }
      default:
        throw new NotYet(`${showType(d.t)} を書く形`, this.line);
    }
  }
}
