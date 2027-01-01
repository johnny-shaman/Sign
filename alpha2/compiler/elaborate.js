/**
 * 木 → 型の付いた木（core.js）。
 *
 * やることは1つ：値の段（alpha2/javascript/interpret.js）と同じ順に行を畳む。ただし値の代わりに、型と原子（まだ値の決まらない席）を流す。
 * だから型は、書いた人に訊かず、値の生まれから全部出る。関数は種類でなく「どの木か」で流れるので、合成・部分適用・関数を渡す口・関数の欄は、
 * ここで全部ほどけて、残るのは直に呼ぶ呼び出しだけになる（閉包も間接呼び出しも出さない）。
 *
 * 再帰する関数は、渡す物の型ごとに1つの実体（spec）にする。答えの型と「無いことがあるか」は、返らない（NEVER）から始めて変わらなくなるまで
 * 回す。型の生まれは有限なので止まる（呼ぶたびに型が大きくなる再帰だけは、名指しして断る）。
 *
 * 枝は場合分け：条件の在る最初の枝を選び、その値が答え（`!_` でも。次の枝へは落ちない）。どの枝の値も末尾になる。
 *
 * 点の計算と比べは numbers.js、器と範囲は vessels.js。どちらも、終わりでこのクラスに混ぜる。
 */
import { resolve } from "../javascript/resolve.js";
import { keyOf, isOperatorName } from "../javascript/tables.js";
import {
  NotYet, Beyond, Widen, TooBig, NEVER, VOID, ONE, INT, UINT, ADDR, FLOAT, CHAR, INT_MIN, INT_MAX, list, tup, struct, opt, gaps, sameNames, code, typeKey, sameType, showType, sizeOf, layout, words, hasList, holdsAddress, tier, join,
  isText, isPoint, setCharBytes, charTop, setReal, isReal, kin, common,
} from "./types.js";
import { I, F, V, L, Facts, fv, bind as mkBind, val, nothing, one, stop, cut, ends, acts, leaves, walk, rangeOf, fresh, isNew } from "./core.js";
import { numbers, ARITH, BITS, ORDER, FLIP, value, number, sinks, sunk, either, birth, born, fruit } from "./numbers.js";
import { vessels, int, seats, row as rowOf } from "./vessels.js";

const INLINE_SIZE = 30;
const OUTLINE_SIZE = 9;
const INLINE_DEPTH = 40;
const NODE_LIMIT = 200_000;
/** 両側の欠けた点なしのうち、並びを畳む物（R31）。ほかは2つの口の関数。 */
const FOLDS = new Set([...ARITH, "||", ";;", "&&", "|", "&", ";", ",", ...ORDER, "=", "=="]);
const ROWS = new Set(["==", "!==", "|", "&", ";", ","]);

// ---------------------------------------------------------------------------
// 木を見る小物（interpret.js と同じ形）
// ---------------------------------------------------------------------------
const isOp = (row, sym) => !!row && row.type === "op" && row.sym === sym;
const bareAtom = (t) => !!t && t.type === "atom" && t.pre.length === 0 && t.post.length === 0;
const bareName = (t) => (bareAtom(t) && t.core.c === "name" ? t.core.name : null);
const singleTerm = (row) => (row && row.type === "seq" && row.terms.length === 1 ? row.terms[0] : null);
const isIdAtom = (t) => !!t && t.type === "atom" && t.pre.length === 1 && t.pre[0] === "!" && !t.post.length && t.core.c === "unit" && !!t.core.nId;
/** 印の付いた点なしの席（`-_`・`!_`・`!!_`・`_!`）。 */
const isSeat = (t) => !!t && t.type === "atom" && t.core.c === "unit" && !t.core.nId && t.pre.length + t.post.length > 0;
/** 囲みの中が、括らない `_` 1つか（`||_||`・`|_|`）。 */
const isHollow = (row) => isIdAtom(singleTerm(row));
const naked = (t) => ({ ...t, pre: [], post: [] });
/** 後置 `~` の付いた項なら、付ける前の項（`xs~`・`~x~`）。違えば null。 */
const spreadOf = (t) => (t && t.type === "atom" && t.post[t.post.length - 1] === "~" ? { ...t, pre: t.pre[0] === "~" ? t.pre.slice(1) : t.pre, post: t.post.slice(0, -1) } : null);
/** 前置 `~` で始まる項なら、付ける前の項。余積より緩い（演算子表の段 10）ので、そこから行の終わりまでに掛かる。違えば null。 */
function raisedOf(t) {
  if (t && t.type === "infix") return ((l) => l && { ...t, left: l })(raisedOf(t.left));
  return t && t.type === "atom" && t.pre[0] === "~" && !spreadOf(t) ? { ...t, pre: t.pre.slice(1) } : null;
}
const blockOf = (row) => {
  const t = singleTerm(row);
  return bareAtom(t) && t.core.c === "indent" ? t.core.rows : null;
};

/** 撒くだけの行か（`p~`）。構造体の欄と撒きは、改行だけで区切る。 */
const pours = (row) => ((t) => !!t && t.type === "atom" && t.post[t.post.length - 1] === "~")(singleTerm(row));
/** 場所へ書く所が、木のどこかにあるか：中置 `#` と、始めの行で撒いて後の行で欄を書く並び（撒いた構造体の書き換え）。 */
function rewrites(x) {
  if (!x || typeof x !== "object") return false;
  if (Array.isArray(x)) return x.some(rewrites);
  if (x.type !== "atom" && x.sym === "#") return true;
  if (x.rows && x.rows.length) {
    const [first, ...rest] = x.rows;
    if (pours(first) && rest.some((r) => isOp(r, ":") || bareName(singleTerm(r)) !== null)) return true;
  }
  return ["left", "right", "core", "terms", "rows"].some((k) => rewrites(x[k]));
}

/** 器から鍵で1つ引く項か（`x ' k`・`k @ x`）。 */
const gets = (t) => !!t && t.type === "infix" && (t.sym === "'" || t.sym === "@") && !!t.left && !!t.right;
/** 次の口が、残りを丸ごと1つの場所として受ける括り（`[~q]`）の関数か。 */
const whole1 = (d) => {
  if (!d || d.d !== "fn") return false;
  const { f, recv } = d.stages[0];
  return !f.native && !f.sec && holds(f.params[recv.length]) && !f.params[recv.length].pats.length;
};
/** 書く場所の綴り。引く項1つを包んだ括りは、外して読む（`(DR @ uart) # 65`）。 */
function spot(row) {
  const t = singleTerm(row);
  const inner = bareAtom(t) && t.core.c === "bracket" && t.core.rows.length === 1 ? spot(t.core.rows[0]) : null;
  return gets(inner) ? inner : t;
}
/** 引く項の、いちばん元の項。 */
const rootOf = (t) => (gets(t) ? rootOf(t.sym === "'" ? t.left : t.right) : t);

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
/** 木の大きさ：名前・字面・演算の数。括りと並びの入れ物は数えないので、括りを足しても外しても、関数を開くかどうかは変わらない。 */
function treeSize(x) {
  if (!x || typeof x !== "object") return 0;
  if (sizeCache.has(x)) return sizeCache.get(x);
  let n = x.type === "op" || x.type === "infix" || (x.c && x.c !== "bracket" && x.c !== "indent") ? 1 : 0;
  if (x.type === "atom") n += x.pre.length + x.post.length;
  for (const k of ["left", "right", "core"]) if (x[k]) n += treeSize(x[k]);
  for (const k of ["terms", "rows"]) if (x[k]) for (const y of x[k]) n += treeSize(y);
  sizeCache.set(x, n);
  return n;
}

// ---------------------------------------------------------------------------
// 立った比べが返す辺。木だけで決まる：最後に具体化される名前を含む辺（いちばん抽象度の高い辺）。
//
// 具体化の順は、束ねた順である。字面は初めから値（0）、`:` の名前は定義した所で値（1）、仮引数は口に渡した所で値になり、外の `?` が先、
// 同じ `?` の中では前の口が先。だから `f : x y ? x < y` の答えは y で、`f 1` と `y ? 1 < y` のどちらで呼んでも変わらない。
// 単位の名前（未定義の名前と、恒等射の名前）は並びに何も足さないので 0（`0 < 5 nope` は `0 < 5`）。
// 並べば左。3項の範囲は、2つの比べの両方に出る真ん中で、ここでは決めない。
// ---------------------------------------------------------------------------
const COMPARE = new Set([...Object.keys(FLIP), "==", "!=="]);
/** 木に出る、外で束ねた名前。鍵の字面（`x ' k` の k）と、欄の名前は除く。 */
function freeIn(x, bound = new Set(), out = new Set()) {
  if (!x || typeof x !== "object") return out;
  if (x.c === "name") return bound.has(x.name) ? out : out.add(x.name);
  const go = (y, b = bound) => freeIn(y, b, out);
  if (isOp(x, "?")) go(x.right, new Set([...bound, ...namesIn(x.left)]));
  else {
    if (!((x.sym === "@" || isOp(x, ":")) && bareName(isOp(x, ":") ? singleTerm(x.left) : x.left))) go(x.left);
    if (!(x.sym === "'" && bareName(x.right))) go(x.right);
    go(x.core);
    for (const k of ["terms", "rows"]) if (x[k]) x[k].forEach((y) => go(y));
  }
  return out;
}
/** 木を見れば単位と分かる名前か：未定義の名前と、右辺が恒等射と単位の名前だけの名前（`i : _`・`j : i i`）。 */
function unitName(name, defs, seen = new Set()) {
  if (!defs.has(name)) return true;
  if (seen.has(name)) return false;
  const inner = new Set(seen).add(name);
  const unit = (t) => {
    if (isIdAtom(t)) return true;
    if (!bareAtom(t)) return false;
    return t.core.c === "name" ? unitName(t.core.name, defs, inner) : t.core.c === "bracket" && t.core.rows.length === 1 && units(t.core.rows[0]);
  };
  const units = (row) => !!row && row.type === "seq" && row.terms.every(unit);
  return units(defs.get(name).rhs);
}
/** 右の辺が答えになる比べの節を、answers へ集める。at は名前 → 具体化の順、level はそれまでに束ねた物の数、body は関数の本体か枝の値か。 */
function rankSides(x, at, level, body, defs, answers) {
  if (!x || typeof x !== "object") return;
  const go = (y, inBody = false) => rankSides(y, at, level, inBody, defs, answers);
  if (isOp(x, "?")) {
    const inner = new Map(at);
    const rows = blockOf(x.left);
    let n = level;
    for (const m of rows ? rows.flatMap((r) => (isOp(r, ":") ? [r] : r.terms || [])) : (x.left && x.left.terms) || []) {
      n++;
      if (isOp(m, ":")) rankSides(m.right, new Map(inner), n, false, defs, answers);
      for (const name of namesIn(isOp(m, ":") ? m.left : m)) inner.set(name, n);
    }
    return rankSides(x.right, inner, n, true, defs, answers);
  }
  if (COMPARE.has(x.sym) && x.left && x.right) {
    const rank = (side) => Math.max(0, ...[...freeIn(side)].map((n) => at.get(n) ?? (unitName(n, defs) ? 0 : 1)));
    if (rank(x.right) > rank(x.left)) answers.add(x);
  }
  const rows = blockOf(x) || (x.c === "bracket" && x.rows.length > 1 ? x.rows : null);
  if (rows && !(body && blockOf(x)) && (rows.length > 1 || isOp(rows[0], ":"))) {
    // 器の欄：欄は、置いた所で値になる名前。欄どうしは並ぶ。値の欄からは前の欄だけ、関数の欄からは全部の欄が見える。
    const inner = new Map(at);
    const names = rows.map((r) => (isOp(r, ":") ? bareName(singleTerm(r.left)) : null));
    const all = new Map([...at, ...names.filter((n) => n !== null).map((n) => [n, level + 1])]);
    rows.forEach((r, i) => {
      const value = isOp(r, ":") ? r.right : r;
      rankSides(value, isOp(value, "?") ? all : new Map(inner), level + 1, false, defs, answers);
      if (names[i] !== null) inner.set(names[i], level + 1);
    });
    return;
  }
  if (rows) return rows.forEach((r) => (isOp(r, ":") ? (go(r.left), go(r.right, true)) : go(r, true)));
  for (const k of ["left", "right", "core"]) go(x[k]);
  for (const k of ["terms", "rows"]) if (x[k]) x[k].forEach((y) => go(y));
}

const ID = { id: "_", name: "_", params: [{ k: "name", name: "x" }], native: (el, [d], facts) => el.leaf(d, facts), inline: true };
const fnDesc = (f, recv = []) => ({ d: "fn", stages: [{ f, recv }] });
/** 型 t の、解の無い席。語は 0 で埋める（印を見てから読むので、読まれない）。 */
const vacant = (t) => value(opt(t), [I(0), ...words(t).map((c) => (c === "x" ? F(0) : I(0)))]);
/** 名前の付いた関数の口に置いた `_`。 */
const HOLE = { d: "hole" };
const holes = (s) => s.recv.some((d) => d === HOLE);
/** 書いた側の順で、次の値を口に入れる。閉じた後（括り・定義の右辺を出た後）は、穴が先。 */
function receive(s, d) {
  const recv = [...s.recv];
  const i = recv.indexOf(HOLE);
  if (d !== HOLE && i >= 0 && (s.closed || recv.length === s.f.params.length)) recv[i] = d;
  else recv.push(d);
  return { ...s, recv };
}
const full = (s) => s.recv.length === s.f.params.length && !holes(s);
/** 器を丸ごと受ける名前の在る口か（`[~this]`）。 */
const holds = (m) => !!m && m.k === "vessel" && m.rest !== null;
/** 並びの残りを丸ごと受ける口（括りの口と、点なしの畳み・写し）だけが残っているか。 */
const takesRest = (fn) => {
  const { f, recv } = fn.stages[0];
  return f.params.length - recv.length === 1 && f.params[recv.length].k !== "name" && !holes(fn.stages[0]);
};
/** 1つ以上受けて、残りの口に全部既定値があるか（R107）。 */
const ready = (d) => {
  if (d.d !== "fn") return false;
  const [s] = d.stages;
  return s.recv.length > 0 && s.recv.length < s.f.params.length && !holes(s) && s.f.params.slice(s.recv.length).every((p) => p.def);
};

/** 並びの端の関数に渡した物の解が無かった、という印を付ける。 */
const lacking = (stack) => ((top) => (top && top.d === "fn" ? [...stack.slice(0, -1), { ...top, lacking: true }] : stack))(stack[stack.length - 1]);

/** 環境 e から、名前 name を除いた物。関数の欄の本体が、自分の名前で外の物を見る。 */
const without = (e, name) => ({ ...e, vars: new Map([...e.vars].filter(([n]) => n !== name)), all: new Set([...(e.all || [])].filter((n) => n !== name)) });

export class Elaborator {
  constructor(source, { wide = false, outline = false, layer = 4, load, path } = {}) {
    const { rows, diagnostics, lineOf, files, texts } = resolve(source, { typed: true, load, path });
    setCharBytes(wide ? 4 : 1);
    this.layer = layer;
    setReal(layer >= 2);
    this.outline = outline;
    this.apart = new WeakMap();
    this.files = files;
    this.texts = texts.map((s) => s.split(/\r\n|\r|\n/));
    this.diagnostics = diagnostics;
    this.lineOf = lineOf;
    this.defs = new Map();
    this.roots = [];
    this.lambdas = new WeakMap();
    this.lambdaCount = 0;
    this.data = new Map();
    this.specs = new Map();
    this.wides = new Map();
    this.notes = new Map();
    this.reached = new WeakMap();
    this.hush = 0;
    this.order = rows.length;
    this.tree = rows;
    this.answers = new WeakSet();
    rows.forEach((row, at) => {
      const name = this.defName(row);
      if (name === null) this.roots.push([row, at]);
      else if (!this.defs.has(name)) this.defs.set(name, { name, at, rhs: row.right, line: lineOf(row), op: lambdaOf(row.right) });
    });
    this.rewrites = rewrites(rows);
    for (const row of rows) rankSides(isOp(row, ":") ? row.right : row, new Map(), 1, false, this.defs, this.answers);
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
      if (round > 60) throw new NotYet(`自分の答えを中に持つ器（回るたびに型の入れ子が深くなる、\`${this.grew.name}\`）`, this.grew.line);
      this.changed = false;
      this.round = round;
      this.nodes = 0;
      this.depth = 0;
      this.stored = new Set();
      this.rows = this.roots.map(([row, at], i) => this.visit(this.rowSpec(row, i, at)));
      // 使われない値の定義も、information を出すか構造体を書き換えうるなら走らせる。
      this.spoken = [];
      for (const def of this.defs.values()) if (!def.op) this.idle(def);
      if (!this.changed) break;
    }
    this.noteStored();
    // 根の行と、走らせる定義から届く実体だけを出す。
    const seen = new Set();
    const reach = (s) => {
      if (seen.has(s)) return;
      seen.add(s);
      s.reads.forEach(reach);
      walk(s.body, (n) => n.n === "call" && reach(n.spec));
    };
    [...this.rows, ...this.spoken].forEach(reach);
    this.live = [...this.specs.values()].filter((s) => seen.has(s));
    this.globals = this.live.filter((s) => s.global).sort((a, b) => a.at - b.at);
    // 走らせる順：書いた順で、行か定義が引く定義は、その前に置く（輪は読む段が断っている）。
    this.sequence = [];
    const placed = new Set();
    const place = (s) => {
      if (placed.has(s)) return;
      placed.add(s);
      const needs = new Set();
      const look = (x) => {
        if (needs.has(x) || (x !== s && x.global)) return needs.add(x);
        needs.add(x);
        x.reads.forEach(look);
        walk(x.body, (n) => n.n === "call" && look(n.spec));
      };
      look(s);
      [...needs].filter((x) => x !== s && x.global).sort((a, b) => a.at - b.at).forEach(place);
      this.sequence.push(s);
    };
    [...this.globals, ...this.rows].sort((a, b) => a.at - b.at).forEach(place);
    this.count = this.specs.size;
  }
  /** 番地（`0x…` と `$f`）を、`:` か `#` で場所にしまう行を、行に1つ知らせる（R62）。構造体の欄は、欄の行ごと。 */
  noteStored() {
    const look = (rhs, t, line) => {
      const rows = t.k === "struct" && blockOf(rhs);
      if (!rows) return holdsAddress(t) && this.stored.add(line);
      for (const r of rows) {
        const k = isOp(r, ":") ? t.names.indexOf(keyOf(bareName(singleTerm(r.left)) ?? "")) : -1;
        if (k >= 0) look(r.right, t.ts[k], this.lineOf(r));
      }
    };
    for (const def of this.defs.values()) {
      const s = def.op ? null : this.globalSpec(def);
      if (s && !s.failed && s.body && s.body.n !== "fn") look(def.rhs, s.ret, def.line);
    }
    for (const line of [...this.stored].sort((a, b) => a - b)) this.diagnostics.push({ reason: "address-stored", severity: "warning", line, message: "番地を場所にしまう行です（`address-stored`）。" });
  }
  idle(def) {
    const writes = this.rewrites && (rewrites(def.rhs) || [...this.reaches(def.rhs)].some((d) => rewrites(d.rhs)));
    try {
      const s = this.visit(this.globalSpec(def));
      if (this.speaks(s, new Set()) || (writes && s.body.n === "stop")) this.spoken.push(s);
    } catch (e) {
      // 誰も読まない定義の、持っていない形は、答えに出ない。書き換えうる定義だけは、書かなかった事がほかの行の答えに出る。
      if (!(e instanceof NotYet) || writes) throw e;
    }
  }
  /** 走らせると、答えのほかに何か（information か、構造体の書き換え）を残しうる実体か。 */
  speaks(s, seen) {
    if (seen.has(s)) return false;
    seen.add(s);
    let r = false;
    walk(s.body, (n) => (r ||= n.n === "note" || n.n === "cut" || acts(n) || n.note !== undefined || (n.n === "call" && this.speaks(n.spec, seen))));
    return r;
  }

  spec(key, make) {
    let s = this.specs.get(key);
    if (!s) this.specs.set(key, (s = { key, id: this.specs.size, ret: NEVER, mv: false, append: false, round: -1, ...make() }));
    return this.visit(s);
  }

  // この回でまだなら、実体の本体を畳む。呼ぶ側より先に決まるので、輪でなければ1回で型が出る。
  visit(s) {
    if (s.round === this.round) {
      if (s.failed) throw s.failed;
      return s;
    }
    const { depth, hush, now, line, cur, nodes } = this;
    Object.assign(s, { round: this.round, failed: null, reads: new Set() });
    Object.assign(this, { depth: 0, hush: 0, nodes: 0, cur: s, now: s.at ?? now });
    try {
      return this.settled(s, s.build());
    } catch (e) {
      s.failed = e;
      throw e;
    } finally {
      Object.assign(this, { depth, hush, now, line, cur, nodes });
    }
  }
  settled(s, { args, body }) {
    const ret = join(s.ret, body.t, s.line);
    s.args = args;
    s.body = body.n === "fn" ? body : this.fit(body, ret);
    const mv = s.mv || body.mv;
    let append = s.append;
    if (ret.k === "list") leaves(s.body, (n) => (append ||= n.n === "build" || (n.n === "val" && n.t.k !== "list") || (n.n === "call" && (n.spec.append || (n.t.k !== "list" && n.t.k !== "never")))));
    if (!sameType(ret, s.ret) || mv !== s.mv || append !== s.append) {
      if (!this.changed) this.grew = s;
      this.changed = true;
    }
    return Object.assign(s, { ret, mv, append });
  }

  // -------------------------------------------------------------------------
  // 節を作る口
  // -------------------------------------------------------------------------
  leaf(d, facts) {
    if (d.d === "val" && d.t.k === "code") d = this.open(d);
    if (d.d === "fn") {
      const held = () => {
        const atoms = [];
        this.abstract(d, atoms);
        return atoms;
      };
      return { n: "fn", d, t: NEVER, mv: false, facts, held };
    }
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
  /** 積と構造体の中の器は、いつも空でない（無い物は要素にならず、解の無い欄は印を見てから読む）。 */
  solid(d, facts) {
    let i = 0;
    const go = (t, inner) => {
      if (t.k === "list") {
        if (inner) facts = facts.with(d.p[i], { ne: true });
        i += 2;
      } else if (t.ts && t.k !== "opt") t.ts.forEach((u) => go(u, true));
      else i += words(t).length;
    };
    if (hasList(d.t)) go(d.t, false);
    return facts;
  }
  /** 関数を値にする（欄と `$`）。語は束ねた値だけ。 */
  pack(d, k = "code") {
    const atoms = [];
    const plan = this.abstract(d, atoms);
    const ts = [];
    plan.make((t) => (ts.push(t), fresh(t).d));
    return value(code(k, plan.key, ts, plan.make, d.stages.map((s) => s.f.name).join(" ")), atoms);
  }
  /** 値にした関数を、関数に戻す。 */
  open(d) {
    if (d.d !== "val" || d.t.k !== "code") return d;
    const cells = this.cells(d);
    let i = 0;
    return d.t.make(() => cells[i++]);
  }

  /** e が在れば K(値, 証拠)、無ければ A(証拠)。在る・無いの分かれ目は、全部ここを通る。 */
  bind(e, facts, K, none) {
    // 無い時の道でまだ持っていない形に当たっても、その道へ来るとは限らない。来た時に名指しして止まる。
    const A = (f) => this.hedge(() => none(f));
    if (++this.nodes > NODE_LIMIT) {
      if (!this.outline) throw new TooBig();
      throw new NotYet("この大きさの式（無いことの分かれ道が多すぎる）", this.line);
    }
    const f = e.facts || facts;
    let kept = null; // 作ってみた無い道は、捨てずに使う（作り直すと、枝が並ぶたびに倍になる）
    switch (e.n) {
      case "val":
        if (!e.me) return K(e.d, f);
        return this.compare("<", value(INT, [e.d.p[0]]), value(INT, [e.d.p[1]]), f, (g) => K(e.d, g), A, "p");
      case "void":
        return A(f);
      case "stop":
      case "cut":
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
        else if (!ends(n)) present++, (absent += n.mv ? 1 : 0), (fns += n.n === "fn" ? 1 : 0);
      });
      let cheap = null;
      if (present <= 1 && absent > 1) {
        cheap = kept = A(f);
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
    const k = K(this.open(d), this.solid(d, g));
    return mkBind(x, e, k, e.mv ? kept || A(f) : null, this.line);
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
    if (["void", "stop", "cut", "fn"].includes(e.n) || e.t.k === "never" || sameType(e.t, t)) return e;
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
  // 評価する所：既定値の口だけが残った関数は既定値で埋め、ほかの残った関数は `!_`。
  /**
   * 残った関数を始末する。値の所（eval）では `!_`。本体の返す所（give）では、関数のまま返る（`k : x ? inc` の `k 1 5` は 6、利用者 2027-01-01）。
   * ただし、渡した物の解が無くて口が残った関数は、返す所でも `!_`（利用者 2026-12-31「内部で評価しきれなくて関数残ったら!_」）。
   */
  settle(e, facts, place = "eval") {
    if (e.n === "fn") return ready(e.d) ? this.complete(e.d, e.facts || facts) : place === "give" && !e.d.lacking ? e : nothing(e.facts || facts);
    if (e.n !== "bind") {
      if (e.t.k !== "code" || (place === "give" && !ready(this.open(fresh(e.t).d)))) return e;
      return this.bind(e, facts, (d, f) => this.settle(this.leaf(d, f), f, place), nothing);
    }
    let fns = false;
    leaves(e, (n) => (fns ||= n.n === "fn" || n.t.k === "code"));
    return fns ? mkBind(e.x, e.e, this.settle(e.k, facts, place), e.a && this.settle(e.a, facts, place), this.line) : e;
  }
  /** 実体の答えに残った関数は、束ねた値ごと、値にして返す。 */
  given(e) {
    let [fns, others] = [false, false];
    leaves(e, (n) => (n.n === "fn" ? (fns = true) : !ends(n) && !["never", "void", "code"].includes(n.t.k) && (others = true)));
    if (!fns) return e;
    if (others) throw new NotYet("枝によって、関数か値のどちらかが返る関数", this.line);
    const go = (n) => (n.n === "bind" ? mkBind(n.x, n.e, go(n.k), n.a && go(n.a), this.line) : n.n === "fn" ? val(this.pack(n.d), n.facts) : n);
    return go(e);
  }
  /** 既定値で埋めて呼ぶ。後ろに合成した段があれば、そこへ渡す。 */
  complete(d, facts) {
    const [{ f, recv }, ...later] = d.stages;
    const e = this.call(f, recv, facts, this.line);
    return later.length ? this.settle(this.bind(e, facts, (v, g) => this.give({ d: "fn", stages: later }, [v], g), nothing), facts) : e;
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

  // -------------------------------------------------------------------------
  // 型を合わせる（字面の Int は Float の相手に合わせる。器の要る所では、並べた物を器に置く）
  // -------------------------------------------------------------------------
  coerce(d, t, facts, K) {
    if (d.d === "fn") return K(t.k === "code" ? this.pack(d) : d, facts);
    if (sameType(d.t, t)) return K(d, facts);
    if (d.t.k === "int" && t.k === "float" && (isReal() || d.p[0].a === "i")) return this.toFloat(d, facts, K);
    if (d.t.k === "list" && t.k === "list" && isReal() && tier(d.t) === tier(t)) return this.bind(this.spill(this.leaf(d, facts), t.el, facts), facts, K, nothing);
    if (d.t.k === "code" && t.k === "code" && d.t.ts.length === t.ts.length) {
      const parts = this.cells(d);
      const go = (i, p, f) => (i === parts.length ? K(value(t, p), f) : this.coerce(parts[i], t.ts[i], f, (x, g) => go(i + 1, [...p, ...x.p], g)));
      return go(0, [], facts);
    }
    if (d.t.k === "range" && t.k === "list" && d.t.closed) return this.bind(this.fill(d, facts), facts, (x, f) => this.coerce(x, t, f, K), nothing);
    if (d.t.k === "tup" && t.k === "tup" && d.t.ts.length === t.ts.length) {
      const parts = this.cells(d);
      const go = (i, p, f) => (i === parts.length ? K(value(t, p), f) : this.coerce(parts[i], t.ts[i], f, (x, g) => go(i + 1, [...p, ...x.p], g)));
      return go(0, [], facts);
    }
    if (d.t.k === "struct" && t.k === "struct" && sameNames(d.t, t)) {
      const parts = this.cells(d);
      const go = (i, p, f) => (i === parts.length ? K(value(t, p), f) : this.seatTo(parts[i], t.ts[i], f, (q, g) => go(i + 1, [...p, ...q], g)));
      return go(0, [], facts);
    }
    if (t.k === "list" && (d.t.k !== "list" || t.el.k === "list")) {
      const items = d.t.k === "tup" && !sameType(d.t, t.el) ? this.cells(d) : [d];
      const go = (i, out, f) => {
        if (i < items.length) return this.coerce(items[i], t.el, f, (x, g) => go(i + 1, [...out, x], g));
        if (out.every((x) => x.p.every((at) => at.a === "i" || at.a === "f"))) return K(this.constant(t, out), f);
        return this.lodge(out, f, (ds, g) => this.let1({ n: "build", el: t.el, items: ds.map((x) => ({ p: x.p })), t, mv: false, facts: g }, g, K));
      };
      return go(0, [], facts);
    }
    throw new NotYet(`${showType(d.t)} を ${showType(t)} の所へ渡す形`, this.line);
  }
  // -------------------------------------------------------------------------
  // 欄の席。書いた欄は、解が無くても席が残る（名前で引けば `!_`、長さと位置には数え、撒いた土台では埋まらない）。
  // -------------------------------------------------------------------------
  /** 欄に書いた式 e を、席に置く値にする。走るまで在るか分からなければ、印の付いた語（opt）にして、道を分けない。 */
  seat(e, facts, K) {
    e = this.valued(e);
    const known = (t) => t.k !== "void" && t.k !== "never";
    let [there, gone, fns] = [0, 0, 0];
    leaves(e, (n) => {
      if (n.n === "void") gone++;
      else if (!ends(n)) there++, (gone += n.mv ? 1 : 0), (fns += n.n === "fn" ? 1 : 0);
    });
    if (!there || !gone || fns || !known(e.t)) return this.bind(e, facts, K, (f) => K(known(birth(e)) ? vacant(birth(e)) : value(VOID, []), f));
    const full = (d, f) => ((x) => this.leaf(value(opt(x.t), [I(1), ...x.p]), f))(d.d === "fn" ? this.pack(d) : d);
    return this.let1(this.bind(e, facts, full, (f) => this.leaf(vacant(e.t), f)), facts, K);
  }
  /** 席の中の値。解が無ければ `!_`。 */
  cell(x, facts) {
    if (x.d === "fn" || (x.t.k !== "opt" && x.t.k !== "void")) return this.leaf(x, facts);
    if (x.t.k === "void") return nothing(facts);
    const d = value(x.t.of, x.p.slice(1));
    return this.compare("!=", value(INT, [x.p[0]]), value(INT, [I(0)]), facts, (f) => this.leaf(d, this.solid(d, d.t.k === "list" ? f.with(d.p[0], { ne: true }) : f)), (f) => born(nothing(f), () => d.t));
  }
  /** 席の語を、合わせた型 t の語にする。 */
  seatTo(x, t, facts, K) {
    if (sameType(x.t, t)) return K(x.p, facts);
    if (t.k !== "opt") return this.coerce(x, t, facts, (y, f) => K(y.p, f));
    const to = (d, f) => this.coerce(d, t.of, f, (y, g) => this.leaf(value(t, [I(1), ...y.p]), g));
    const empty = (f) => this.leaf(vacant(t.of), f);
    return this.let1(x.t.k === "void" ? empty(facts) : x.t.k === "opt" ? this.bind(this.cell(x, facts), facts, to, empty) : to(x, facts), facts, (y, f) => K(y.p, f));
  }
  /** 構造体の、解の在る欄だけの並び（撒く所。並びでは `!_` は消える）。 */
  stand(d, facts, K) {
    const parts = this.fields(d);
    const go = (i, out, f) => (i === parts.length ? K(out, f) : this.bind(this.cell(parts[i], f), f, (x, g) => go(i + 1, [...out, x.d === "fn" ? this.pack(x) : x], g), (g) => go(i + 1, out, g)));
    return go(0, [], facts);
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
    const at = layout(t.el);
    const cells = items.flatMap((x) => x.p.map((a, i) => ({ ...at[i], v: a.v })));
    const { label } = this.place(cells, sizeOf(t.el));
    return value(t, [L(label), L(label, sizeOf(t.el) * items.length)]);
  }
  place(cells, w) {
    const key = `${w}:${cells.map((c) => `${c.c}${c.size}${c.v}`).join(",")}`;
    if (!this.data.has(key)) this.data.set(key, { label: `d${this.data.size}`, cells });
    return this.data.get(key);
  }
  /** 文字列の字面を、文字に分ける。 */
  spelled(d) {
    const [from, to] = d.p.map((x) => x.off / sizeOf(CHAR));
    return [...this.data.values()].find((x) => x.label === d.p[0].label).cells.slice(from, to).map((c) => value(CHAR, [I(c.v)]));
  }
  text(s) {
    const chars = [...s].map((c) => BigInt(c.codePointAt(0)));
    if (chars.some((c) => c > charTop())) throw new Widen();
    return this.constant(list(CHAR), chars.map((c) => value(CHAR, [I(c)])));
  }


  // -------------------------------------------------------------------------
  // 行
  // -------------------------------------------------------------------------
  row(row, env, place, facts, line) {
    if (!row) throw new NotYet("被演算子の欠けた行（点なし）", line);
    this.line = line = this.lineOf(row) ?? line;
    const rows = blockOf(row);
    if (rows) return this.block(rows, env, place, facts, line);
    if (row.type === "seq") {
      // 返す所に括りが1つだけなら、中も返す所（[x] ≅ x）。
      const t = place === "give" ? singleTerm(row) : null;
      if (bareAtom(t) && t.core.c === "bracket" && t.core.rows.length === 1) return this.section(t.core.rows[0], env, facts, line) || this.row(t.core.rows[0], env, place, facts, line);
      return this.fold({ terms: row.terms, env, place, line }, 0, [], null, facts);
    }
    // 辺の置き所。値の所では、丸ごとの関数の辺は `!_`。括りの中と返す所では、`!_` の辺が先に消えて、関数1つだけが残れば、それが答え。
    const side = place === "eval" ? "eval" : "keep";
    const fns = (e) => { let some = false; leaves(e, (n) => (some ||= n.n === "fn" || n.t.k === "code")); return some; };
    switch (row.sym) {
      case "?":
        return place !== "eval" ? this.leaf(fnDesc(this.lambda(row, env, null, line)), facts) : nothing(facts);
      case "&": {
        const right = (f) => this.row(row.right, env, place === "give" ? "give" : "eval", f, line);
        return born(this.bind(this.row(row.left, env, "eval", facts, line), facts, (d, f) => right(f), (f) => nothing(f)), () => birth(right(facts)));
      }
      case "|": {
        const l = this.row(row.left, env, side, facts, line);
        if (side === "keep" && fns(l)) {
          const beside = (fn, f) => this.bind(this.row(row.right, env, side, f, line), f, (d, g) => (d.d === "fn" ? nothing(g) : this.leaf(d, g)), (g) => this.leaf(fn, g));
          return this.bind(l, facts, (d, f) => (d.d === "fn" ? beside(d, f) : this.leaf(d, f)), (f) => this.row(row.right, env, place, f, line));
        }
        const e = this.settle(l, facts);
        return born(this.bind(e, facts, (d, f) => this.leaf(d, f), (f) => this.row(row.right, env, place, f, line)), () => birth(e));
      }
      case ";": {
        const at = (x, f) => (side === "keep" ? this.row(x, env, side, f, line) : this.settle(this.row(x, env, side, f, line), f));
        const both = (a, b, f) => (a.d !== "fn" && b.d === "fn" ? this.leaf(a, f) : a.d === "fn" && b.d !== "fn" ? this.leaf(b, f) : born(nothing(f), () => either(a, b)));
        return this.bind(at(row.left, facts), facts, (d, f) => this.bind(at(row.right, f), f, (b, g) => both(d, b, g), (g) => this.leaf(d, g)), (f) => at(row.right, f));
      }
      case ",":
        return this.product(row, env, place, facts, line);
      case "==":
      case "!==": {
        // `==` はどちらが無くても無い。`!==` は、片方が無ければもう片方（演算子表の恒等射）。
        const eq = row.sym === "==";
        const left = this.settle(this.row(row.left, env, "eval", facts, line), facts);
        const right = (f) => this.settle(this.row(row.right, env, "eval", f, line), f);
        return this.bind(left, facts, (a, f) => this.bind(right(f), f, (b, g) => {
          const yes = (h) => this.leaf(this.answers.has(row) ? b : a, h);
          return eq ? this.same(a, b, g, yes, nothing) : this.same(a, b, g, nothing, yes);
        }, (g) => (eq ? nothing(g) : this.leaf(a, g))), (f) => (eq ? nothing(f) : right(f)));
      }
      case ":":
        return this.structure([row], env, facts, line);
      case "#":
        return this.output(row, env, facts, line);
      default:
        throw new NotYet(`段 ${row.stage} の \`${row.sym}\``, line);
    }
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
        const k = kept.findIndex(ready);
        if (k >= 0) return this.bind(this.complete(kept[k], f), f, (d, g) => go(i, [...kept.slice(0, k), d, ...kept.slice(k + 1)], g), (g) => go(i, [...kept.slice(0, k), ...kept.slice(k + 1)], g));
        const vals = kept.filter((d) => d.d !== "fn");
        if (vals.length <= 1) return this.close(vals, place, f, line);
        return this.leaf(rowOf(vals), f);
      }
      return this.bind(this.row(sides[i], env, "keep", f, line), f, (d, g) => go(i + 1, [...kept, d], g), (g) => go(i + 1, kept, g));
    };
    return go(0, [], facts);
  }

  // 字下げのブロック：定義や欄の右辺なら、2行以上の括りと同じ器（欄と、鍵の無い要素の並び）。関数の本体と枝の値なら、枝（場合分け）か、手続き（`l1 & … & ln`）。
  block(rows, env, place, facts, line) {
    if (rows.length === 1 && !isOp(rows[0], ":")) return this.row(rows[0], env, place, facts, line);
    if (place === "keep") return this.structure(rows, env, facts, line, false);
    const branches = rows.some((r) => isOp(r, ":"));
    const go = (i, f) => {
      const row = rows[i];
      if (!row) return nothing(f);
      if (branches && isOp(row, ":")) {
        const at = (this.line = this.lineOf(row) ?? line); // information の行は、枝の行
        return this.bind(this.condition(row.left, env, f, at), f, (_, g) => this.settle(this.row(row.right, env, place, g, at), g, place), (g) => go(i + 1, g));
      }
      const here = i === rows.length - 1 ? place : "eval";
      const r = this.settle(this.row(row, env, here, f, line), f, here);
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

  // 欄の並び。1つの括りの中では、撒く順が挙動を決める（利用者 2026-12-31「最初に撒いてからなら構造体の上書き / 最後に撒けば構造体を新たに作る」）。
  // 終わりに撒けば新しい構造体で、書いた行が勝ち、撒いた土台（`this~`）は書いていない欄だけを埋める。書いた欄に解が無くても、土台では埋まらない。
  // 始めに撒けば、撒いた構造体そのものの書き換え（at.over、終わりに rewrite が書く）。
  // 欄の右辺からは、後ろの欄も見える（利用者 2027-01-01「問17は 引ける（6）が答え」）。引かれる欄から先に計算して、書いた順に並べる（fieldOrder）。
  // 同じ名前の欄は、後に書いた方が残る。前の方を引いた行は、前の値のまま。欄の右辺に書いた自分の名前は、外に同じ名前が在ればそれ、無ければ自分（再帰）。
  // 2行以上の括りでは、仮引数の名前だけの行は `x : x`、ほかの行は鍵の無い要素で、書いた順の位置で引ける。
  structure(rows, env, facts, line, bracket = true) {
    const all = new Set(rows.map((r) => (isOp(r, ":") ? bareName(singleTerm(r.left)) : null)).filter((n) => n !== null));
    const scope = (vars, own = null) => ({ vars, parent: env, fields: true, all: own === null ? all : new Set([...all].filter((n) => n !== own)) });
    // 器に入れた関数は、後から呼ばれる。その時には走っている欄を、入れる時に「まだ無い」と決めてしまわない。
    const hold = (d) => {
      for (const { f } of d.stages) {
        for (const m of f.env ? this.capture(f) : []) {
          for (const [n, b] of m) if (b.b === "later") throw new NotYet(`欄に入れた関数が、後ろの欄 \`${n}\` を見る形（関数をそのまま欄に書いた \`f : x ? …\` で、同じ構造体の欄を見る分は持っている）`, line);
        }
      }
      return this.pack(d);
    };
    // 置いた欄の並びと、欄の右辺から見える名前。道が分かれても混ざらないように、足すたびに新しく作る。base は、土台から来た欄の名前。
    const put = (at, i, name, d, bind) => {
      const vars = bind ? new Map(at.vars).set(name, bind) : at.vars;
      if (name !== null && isOperatorName(name)) return { ...at, vars };
      const key = name === null ? null : keyOf(name);
      if (at.over) {
        if (name === null) throw new NotYet("始めに撒いた構造体に、鍵の無い要素を足す形", line);
        if (!at.over.names.includes(key)) throw new NotYet(`始めに撒いた構造体に無い欄 \`${key}\` を足す形（型が変わる。新しく作るなら、終わりに撒く）`, line);
        if (d.knot || d.d === "fn") throw new NotYet(`始めに撒いた構造体の欄 \`${key}\` に、関数を書く形`, line);
        const { sets, rows: from } = at.over;
        if (from.get(key) > i) return { ...at, vars };
        return { ...at, vars, over: { ...at.over, sets: new Map(sets).set(key, d), rows: new Map(from).set(key, i) } };
      }
      const cell = { key, name, d: d.d === "fn" ? hold(d) : d, at: i, seat: i };
      const old = key === null ? -1 : at.cells.findIndex((c) => c.key === key);
      if (old < 0) return { ...at, vars, cells: [...at.cells, cell] };
      const seat = Math.min(i, at.cells[old].seat);
      return { ...at, vars, cells: at.cells.map((c, k) => (k === old ? { ...(c.at > i ? c : cell), seat } : c)) };
    };
    const spread = (at, i, d, here) => this.fields(d).reduce((to, x, k) => {
      const name = d.t.names[k];
      if (name === null) return put(to, i, null, x);
      if (to.base.has(name)) throw new NotYet(`同じ欄 \`${name}\` を持つ構造体を、1つの構造体へ2つ撒く形`, here);
      return to.cells.some((c) => c.key === name) ? to : { ...put(to, i, name, x, { b: "spread" }), base: new Set(to.base).add(name) };
    }, at);
    // 始めに撒いた構造体：欄は前の欄として見え、後の行は、その場所へ書く値になる。撒いた欄の名前はここに書いていないので、外に同じ名前が在れば、
    // 外が勝つ（利用者 2026-12-31「外の名前を勝たせよう」）。負けた欄は `p ' n` で引ける。
    const over = (d, base) => {
      if (d.d === "fn" || d.t.k !== "struct") throw new NotYet(`構造体でない物（${d.d === "fn" ? "関数" : showType(d.t)}）を始めに撒いて、欄を書く形`, line);
      const def = this.homeOf(base, env);
      if (!def) throw new NotYet("トップレベルの名前でない構造体を、始めに撒いて書き換える形（新しく作るなら、終わりに撒く）", line);
      const seen = this.fields(d).flatMap((x, k) => (this.outside(d.t.names[k], env) ? [] : [[d.t.names[k], { b: "d", d: x }]]));
      // ここに書いた欄の、書く前の値は、その欄の右辺からだけ見える。
      const vars = new Map(seen.filter(([n]) => !all.has(n)));
      return { cells: [], vars, old: new Map(seen.filter(([n]) => all.has(n))), base: new Set(), over: { def, names: d.t.names, sets: new Map(), rows: new Map() } };
    };
    const mine = (row) => ((n) => (n !== null && this.isMouth(n, env) ? n : null))(bareName(singleTerm(row)));
    const writes = pours(rows[0]) && rows.slice(1).some((r) => isOp(r, ":") || mine(r) !== null);
    const order = this.fieldOrder(rows);
    const go = (k, at, f) => {
      if (k === rows.length && at.over) return this.rewrite(at.over, f, line);
      if (k === rows.length) {
        const cells = [...at.cells].sort((a, b) => a.seat - b.seat);
        const names = cells.map((c) => c.key);
        if (!names.length) return nothing(f);
        // 関数の欄は、本体を呼ばれた時に読むので、後ろの欄も自分も見える。
        const env2 = scope(at.vars);
        const vals = cells.map(({ d, name }) => (d.knot ? hold(this.tied(d.knot, name, env2)) : d));
        if (names.every((n) => n === null)) return this.leaf(rowOf(vals), f);
        return this.leaf(value(struct(names, vals.map((d) => d.t)), vals.flatMap((d) => d.p)), f);
      }
      const i = order[k];
      const row = rows[i];
      const here = this.lineOf(row) ?? line;
      const mark = isOp(row, ":") ? bareName(singleTerm(row.left)) : null;
      const own = mark === null ? null : keyOf(mark);
      const was = at.old ? at.old.get(own) : null;
      const view = scope(was ? new Map(at.vars).set(mark, was).set(own, was) : at.vars, own !== null && this.outside(own, env) ? own : null);
      if (pours(row)) {
        return this.bind(this.settle(this.term(spreadOf(singleTerm(row)), view, f, here), f), f, (d, g) => {
          if (!i && writes) return go(k + 1, over(d, spreadOf(singleTerm(row))), g);
          if (at.over) throw new NotYet("始めに撒いた構造体を、さらに撒いて書き換える形", here);
          if (d.d === "fn" || d.t.k !== "struct") return go(k + 1, put(at, i, null, d), g);
          if (!i && rows.length > 1) throw new NotYet(rows.every(pours) ? "構造体を2つ以上撒くだけの形" : "始めに撒いた構造体に、鍵の無い要素を足す形", here);
          if (!rows.slice(i).every(pours)) throw new NotYet("書いた欄の間に構造体を撒く形（撒くのは、始めか終わり）", here);
          return go(k + 1, spread(at, i, d, here), g);
        }, (g) => {
          if (!i && writes) throw new NotYet("始めに撒く構造体に解が無い時の書き換え", here);
          return go(k + 1, at, g);
        });
      }
      if (!isOp(row, ":")) {
        const name = mine(row);
        if (name !== null) return this.seat(this.row(row, view, "keep", f, here), f, (d, g) => go(k + 1, put(at, i, name, d, { b: "d", d }), g));
        return this.bind(this.row(row, view, "keep", f, here), f, (d, g) => go(k + 1, put(at, i, null, d), g), (g) => go(k + 1, at, g));
      }
      const name = bareName(singleTerm(row.left));
      if (name) return field(k, at, name, row, here, view, f);
      // `[k~ : v]` は、k の運ぶ文字列が鍵の欄。文字列でない物が来れば、答えは `!_`（R144）。
      const key = singleTerm(row.left);
      if (!bracket || !key || key.type !== "atom" || key.core.c !== "name" || key.pre.length || key.post.join("") !== "~") throw new NotYet("鍵が名前でない欄", here);
      return this.bind(this.settle(this.name(key.core.name, view, f, here), f), f, (d, g) => {
        if (d.d === "fn" || !(isText(d.t) || d.t.k === "char")) return this.note("field-key-not-string", nothing(g));
        const cells = d.t.k === "char" ? d.p : (this.placed(d) || [{ c: "?" }]).map((c) => (c.c === "?" ? {} : I(c.v)));
        if (cells.some((c) => c.a !== "i")) throw new NotYet("走るまで決まらない文字列を鍵にする欄", here);
        return field(k, at, String.fromCodePoint(...cells.map((c) => Number(c.v))), row, here, view, g);
      }, nothing);
    };
    const field = (k, at, name, row, here, view, f) => {
      const i = order[k];
      if (isOp(row.right, "?")) {
        const knot = this.lambda(row.right, null, null, here);
        return go(k + 1, put(at, i, name, { knot }, { b: "knot", f: knot }), f);
      }
      return this.seat(this.row(row.right, view, "keep", f, here), f, (d, g) => go(k + 1, put(at, i, name, d, { b: "d", d }), g));
    };
    return go(0, { cells: [], vars: new Map(), base: new Set() }, facts);
  }
  /**
   * 欄を計算する順（行の番号の並び）：始めに撒く行、関数の欄（書くだけで、計算は呼ばれた時）、値の欄を引かれる方から、終わりに撒く行。
   * 関数を通して引く欄も、先にする（`v : f 3`・`f : n ? n + w`・`w : 10` は w、v の順）。値の輪は書いた順のままで、まだ来ていない欄を引いた行が `!_`。
   */
  fieldOrder(rows) {
    const names = rows.map((r) => (isOp(r, ":") ? bareName(singleTerm(r.left)) : null));
    const named = new Map(names.flatMap((n, i) => (n ? [[n, i]] : [])));
    const out = rows.length && pours(rows[0]) ? [0] : [];
    const seen = new Set(out);
    const isFn = (i) => isOp(rows[i], ":") && isOp(rows[i].right, "?");
    rows.forEach((_, i) => !seen.has(i) && isFn(i) && out.push(i));
    const visit = (i) => {
      if (seen.has(i)) return;
      seen.add(i);
      // 自分の名前は外側の物なので、同じ名前の2つ目の定義を待たない。
      for (const n of freeIn(rows[i])) if (named.has(n) && !(names[i] && n === keyOf(names[i]))) visit(named.get(n));
      if (!isFn(i)) out.push(i);
    };
    rows.forEach((r, i) => !pours(r) && visit(i));
    rows.forEach((_, i) => !seen.has(i) && out.push(i));
    return out;
  }
  /**
   * 始めに撒いた構造体の書き換え。書く値が全部揃ってから、定義 def の場所の、書いた欄にだけ置く。答えは、書いた後のその構造体（欄の順は変わらない）。
   * 場所の型は、始めの値と書く値の全部を置ける型にする。広がったら、始めの値も読む所も、次の回でその型になる。
   */
  rewrite({ def, sets }, facts, line) {
    const s = this.visit(this.globalSpec(def));
    this.cur.reads.add(s);
    if (!def.written) {
      this.changed = def.written = true;
      this.grew = s;
    }
    const { names } = s.ret;
    sets = new Map(sets);
    const seen = this.seers(def, s.ret);
    for (const n of sets.keys()) if (seen === null || seen.has(n)) throw new NotYet(`同じ構造体の関数の欄が見ている欄 \`${n}\` を書き換える形`, line);
    // 字面の Int は、Float の欄に合わせる。
    const suit = (k, f, K) => {
      if (k === names.length) return K(f);
      const d = sets.get(names[k]);
      const t = s.ret.ts[k].k === "opt" ? s.ret.ts[k].of : s.ret.ts[k];
      // 必ず解の無い値（`1 / 0`）は、型を言わない。
      if (d && d.t.k === "opt" && d.p[0].a === "i" && d.p[0].v === 0n) sets.set(names[k], value(VOID, []));
      if (!d || d.t.k !== "int" || t.k !== "float" || (!isReal() && d.p[0].a !== "i")) return suit(k + 1, f, K);
      return this.coerce(d, t, f, (x, g) => (sets.set(names[k], x), suit(k + 1, g, K)));
    };
    return suit(0, facts, (f0) => {
      const at = `g${s.id}`;
      const wide = names.reduce((t, n, k) => {
        if (!sets.has(n)) return t;
        try {
          return join(t, struct(names, t.ts.map((u, i) => (i === k ? sets.get(n).t : u))), line);
        } catch (e) {
          if (!(e instanceof NotYet)) throw e;
          throw new NotYet(`${showType(s.ret.ts[k])} の欄 \`${n}\` に、${showType(sets.get(n).t)} を書く形（書き換えでは、欄の型は変わらない）`, line);
        }
      }, s.ret);
      if (!sameType(wide, s.ret)) {
        if (!this.changed) this.grew = s;
        this.changed = true;
        s.ret = wide;
      }
      const offs = [];
      wide.ts.reduce((o, t) => (offs.push(o), o + 8 * words(t).length), 0);
      const jobs = names.flatMap((n, k) => (sets.has(n) ? [k] : []));
      // 値を全部、欄の型の語にしてから、置く。
      const ready = (i, out, f) => {
        if (i === jobs.length) return put(0, out.flat(), f);
        const k = jobs[i];
        return this.seatTo(sets.get(names[k]), wide.ts[k], f, (p, g) => this.keep(wide.ts[k], p, g, line, (q, h) => ready(i + 1, [...out, q.map((x, j) => [offs[k] + 8 * j, x])], h)));
      };
      const put = (i, all, f) => (i === all.length ? read(0, [], f) : mkBind([], { n: "store", label: at, off: all[i][0], args: [all[i][1]], t: ONE, mv: false }, put(i + 1, all, f), null, line));
      const read = (k, out, f) => {
        if (k === names.length) return this.leaf(value(struct(names, out.map((d) => d.t)), out.flatMap((d) => d.p)), f);
        if (sets.has(names[k])) return read(k + 1, [...out, sets.get(names[k])], f);
        return this.load(L(at), offs[k], wide.ts[k], f, (d, g) => read(k + 1, [...out, d.d === "fn" ? this.pack(d) : d], g));
      };
      return ready(0, [], f0);
    });
  }
  /**
   * 中置 `#`：右の値を、左の場所に書く。答えは、書いた後のその場所。場所は、トップレベルの名前（括りの仮引数が丸ごと受けた物も）、その欄と要素、
   * 番地の指す先。演算の答えや字面は場所でないので、何も書かずに `!_`（右は計算する）。右に値が無ければ、何も書かずに場所を返す（演算子表の段4）。
   */
  output(row, env, facts, line) {
    const right = (f, K, none) => this.bind(this.settle(this.row(row.right, env, "eval", f, line), f), f, K, none);
    const away = (f) => right(f, (d, g) => nothing(g), nothing);
    const t = spot(row.left);
    const [base, key] = gets(t) ? (t.sym === "'" ? [t.left, t.right] : [t.right, t.left]) : [t, null];
    const def = this.homeOf(base, env);
    if (!def) {
      const root = bareName(rootOf(base));
      const [b] = root === null ? [null] : this.lookup(root, env);
      if (b ? b.b === "home" || !this.isMouth(root, env) : gets(base) && this.defs.has(root)) throw new NotYet(b && b.b !== "home" ? "括りや字下げの中で定義した名前に `#` で書く形" : "欄や要素の、そのまた中に `#` で書く形", line);
    }
    const now = (f) => (t ? this.settle(this.term(t, env, f, line), f) : this.settle(this.row(row.left, env, "eval", f, line), f));
    const e = now(facts);
    // 左が番地なら、書くのは名前や欄でなく、その指す先。
    if (e.t.k === "addr" || !def) return this.bind(e, facts, (a, f) => (a.d !== "fn" && a.t.k === "addr" ? this.poke(a, right, f) : away(f)), away);
    const write = (d, f) => (key ? this.setAt(def, key, d, env, f, line) : this.setAll(def, d, f, line));
    return right(facts, (d, f) => (this.wasSpread(base, env) ? this.note("spread-write", write(d, f)) : write(d, f)), now);
  }
  /** 番地 a の指す先に書く。幅は値の型が言う（文字は1文字ぶん、ほかは語1つ）。語1つに入らない並びは、何も書かずに `!_`。 */
  poke(a, right, facts) {
    return right(facts, (d, f) => this.single(d, f, (x, g) => {
      this.stores(x, this.line);
      const put = (v, size, h) => mkBind([], this.prim("st", [a.p[0], v.p[0]], ONE, h, { off: 0, size, c: "g", io: true }), this.leaf(a, h), null, this.line);
      return x.t.k === "char" ? put(x, sizeOf(CHAR), g) : x.t.k === "float" ? this.toWord(x, g, (y, h) => put(y, 8, h)) : put(x, 8, g);
    }), (f) => this.leaf(a, f));
  }
  /** 番地 a の指す先の語を読む。読むたびに値が変わりうるので、消しも写しもしない。 */
  peek(a, facts) {
    const { x, d } = fresh(UINT);
    return mkBind(x, this.prim("ld", [a.p[0]], UINT, facts, { off: 0, size: 8, c: "g", io: true }), this.leaf(d, facts), null, this.line);
  }
  /** 値 d を場所に置く行が、番地をしまう行なら覚える。 */
  stores(d, line) {
    if (d.d !== "fn" && holdsAddress(d.t)) this.stored.add(line);
  }
  /** 定義 def の場所の型を、型 t の値も置ける型にする。広がったら、始めの値も読む所も、次の回でその型になる。 */
  stretch(s, def, t) {
    this.cur.reads.add(s);
    if (def.written && sameType(t, s.ret)) return;
    if (!this.changed) this.grew = s;
    this.changed = def.written = true;
    s.ret = t;
  }
  /** 型 t の場所に d も置ける型。数の場所に文字を書くような、生まれた種類を跨ぐ書き込みなら null。 */
  mates(t, d, line) {
    try {
      return d.d === "fn" ? null : join(t, d.t, line);
    } catch (e) {
      if (!(e instanceof NotYet)) throw e;
      return null;
    }
  }
  /** 定義 def の場所の値を、まるごと d に替える。 */
  setAll(def, d, facts, line) {
    const s = this.visit(this.globalSpec(def));
    if (!s.body) return stop(`まだ値の無い定義 \`${def.name}\``, def.line);
    const wide = s.body.n === "fn" ? null : this.mates(s.ret, d, line);
    if (!wide) return this.note("address-cross-kind", nothing(facts));
    this.stores(d, line);
    this.stretch(s, def, wide);
    return this.install(L(`g${s.id}`), d, wide, facts, line, (x, f) => {
      // 走るまで在るか分からなかった定義は、ここで在る物になる。
      const end = this.leaf(x, f);
      return s.flagged ? this.lay(L(`g${s.id}`, 8 * x.p.length), [I(1)], ["g"], end) : end;
    });
  }
  /** 定義 def の並びか構造体の、鍵 key の所だけを d に替える。 */
  setAt(def, key, d, env, facts, line) {
    const s = this.visit(this.globalSpec(def));
    if (!s.body) return stop(`まだ値の無い定義 \`${def.name}\``, def.line);
    const cross = (f) => this.note("address-cross-kind", nothing(f));
    // 場所に値が無ければ、その要素も無い。
    return this.bind(this.global(def, facts), facts, (_, f0) => this.keyOf(key, env, f0, line, (k, f) => {
      const { ret } = s;
      if (ret.k === "struct") {
        const at = k.k === "name" ? ret.names.indexOf(k.name) : k.k === "at" ? (k.i < 0 ? ret.names.length + k.i : k.i) : null;
        if (at === null || ret.names[at] === null) throw new NotYet("走るまで名前の分からない欄に `#` で書く形", line);
        if (!(at in ret.names)) return nothing(f);
        if (!this.mates(ret.ts[at], d, line)) return cross(f);
        this.stores(d, line);
        return this.bind(this.rewrite({ def, sets: new Map([[ret.names[at], d]]) }, f, line), f, (x, g) => this.cell(this.cells(x)[at], g), nothing);
      }
      if (k.k === "name") return nothing(f);
      if (ret.k !== "tup" || !(k.k === "at" || (k.k === "value" && k.d.d !== "fn" && seats(k.d.t)))) throw new NotYet(`${showType(ret)} の並びの要素に \`#\` で書く形`, line);
      const n = ret.ts.length;
      const home = (off = 0) => L(`g${s.id}`, off);
      if (k.k === "at") {
        const at = k.i < 0 ? n + k.i : k.i;
        if (!(at in ret.ts)) return nothing(f);
        const t = this.mates(ret.ts[at], d, line);
        if (!t) return cross(f);
        this.stores(d, line);
        this.stretch(s, def, tup(ret.ts.with(at, t)));
        return this.install(home(8 * s.ret.ts.slice(0, at).flatMap(words).length), d, t, f, line, (x, g) => this.leaf(x, g));
      }
      const el = common(ret.ts) && this.mates(common(ret.ts), d, line);
      if (!el) return cross(f);
      this.stores(d, line);
      this.stretch(s, def, tup(ret.ts.map(() => el)));
      const put = (j) => (g) => this.index(home(), j, 8 * words(el).length, g, (q, h) => this.install(q, d, el, h, line, (x, m) => this.leaf(x, m)));
      const ok = (j) => (g) => this.compare("<", j, int(n), g, put(j), nothing);
      return this.toWord(k.d, f, (i, g) => this.compare(">=", i, int(0), g, ok(i), (h) => this.bind(this.count("+", i, int(n), h), h, (j, m) => this.compare(">=", j, int(0), m, ok(j), nothing), nothing)));
    }), nothing);
  }
  /** 番地 q から、d を型 t の語にして置く。K には、置いた値を渡す。 */
  install(q, d, t, facts, line, K) {
    return this.seatTo(d, t, facts, (p, f) => this.keep(t, p, f, line, (xs, g) => this.lay(q, xs, words(t), K(value(t, xs), g))));
  }
  /** 語 xs（級は cs）を番地 q から順に置いて、続き k へ。 */
  lay(q, xs, cs, k) {
    const put = (i) => {
      if (i === xs.length) return k;
      const e = q.a === "l" ? { n: "store", label: q.label, off: q.off + 8 * i, args: [xs[i]], t: ONE, mv: false } : this.prim("st", [q, xs[i]], ONE, k.facts, { off: 8 * i, size: 8, c: cs[i], io: true });
      return mkBind([], e, put(i + 1), null, this.line);
    };
    return put(0);
  }
  /** 構造体の関数の欄が、名前で見ている欄。どの木から来た関数か分からなければ null。 */
  seers(def, t) {
    const rows = blockOf(def.rhs) || [];
    const own = new Map(rows.filter((r) => isOp(r, ":") && bareName(singleTerm(r.left))).map((r) => [keyOf(bareName(singleTerm(r.left))), r.right]));
    const s = new Set();
    for (const [k, n] of t.names.entries()) {
      if (t.ts[k].k !== "code") continue;
      if (!isOp(own.get(n), "?")) return null;
      for (const m of namesIn(own.get(n))) s.add(keyOf(m));
    }
    return s;
  }
  /** 欄に置く語 p（型 t）のうち、走って作った並びを、行が終わっても残る所へ写す。 */
  keep(t, p, facts, line, K) {
    const out = [...p];
    const jobs = [];
    let i = 0;
    const see = (u) => {
      if (u.k === "list") {
        if (hasList(u.el)) throw new NotYet("要素が器の並びを、構造体の欄に書く形", line);
        if (p[i].a === "v") jobs.push([i, u]);
        i += 2;
      } else if (u.ts) u.ts.forEach(see);
      else i += words(u).length;
    };
    see(t);
    const go = (n, f) => {
      if (n === jobs.length) return K(out, f);
      const [k, u] = jobs[n];
      const { x } = fresh(u);
      const e = { n: "ext", name: "sign_keep", args: out.slice(k, k + 2), t: u, mv: false };
      out.splice(k, 2, ...x.map(V));
      return mkBind(x, e, go(n + 1, f), null, this.line);
    };
    return go(0, facts);
  }
  /** 関数の仮引数の名前か（欄の名前でなく）。 */
  isMouth(name, env) {
    for (let e = env; e; e = e.parent) if (e.vars.has(name)) return !e.fields && !e.vars.get(name).field;
    return false;
  }

  // -------------------------------------------------------------------------
  // 並び（空白の余積）：左から畳む。関数の後ろの値は適用、関数の後ろの関数は合成、ほかは積む。
  // 最後の口が括りの関数と点なしの畳みは、並びの残りを1つの器で受ける。col がその時の、受ける関数と、その前までの並び。
  // 残りの途中に来た関数は、受ける関数の後ろに合成する（`[+] 5 inc 3` は `inc ([+] 5 3)`）。
  // -------------------------------------------------------------------------
  fold(cx, i, stack, col, facts) {
    const { terms, env, line } = cx;
    if (i === terms.length) {
      if (!col) return this.close(stack, cx.place, facts, line);
      const e = col.dead ? nothing(facts) : this.close(stack, "keep", facts, line);
      const none = (f) => this.close(lacking([...col.base, col.fn]), cx.place, f, line);
      const give = (d, f) => this.apply(cx, i, col.base, col.fn, d, f);
      // 撒いた構造体（`p~`）を前から割る括りは、名前でなく、並べた値の位置で受ける。
      const { f: to, recv } = col.fn.stages[0];
      const lined = stack.length === 1 && stack[0].d === "sp" && stack[0].t.k === "struct" && to.params[recv.length].pats?.length;
      return this.bind(e, facts, (d, f) => (lined ? this.stand(d, f, (ds, g) => (ds.length ? give(rowOf(ds), g) : none(g))) : give(d, f)), none);
    }
    const t = terms[i];
    if (t.given) return this.pour(cx, i, stack, col, this.leaf(t.given, facts), facts);
    const whole = raisedOf(t);
    if (whole) {
      const e = this.fold({ terms: [whole, ...terms.slice(i + 1)], env, place: "keep", line }, 0, [], null, facts);
      const end = terms.length;
      if (!stack.length && !col) return this.bind(e, facts, (d, f) => this.leaf(this.lift(d), f), nothing);
      return this.bind(e, facts, (d, f) => this.step(cx, end, stack, col, this.lift(d), f), (f) => this.fold(cx, end, col ? stack : lacking(stack), col, f));
    }
    const inner = spreadOf(t);
    if (inner) {
      // 1段の器を撒いた `xs~` は、`[~q]` にとっては xs そのもの（R64）。
      const home = !col && i === terms.length - 1 && whole1(stack[stack.length - 1]) ? this.homeOf(inner, env) : null;
      if (home && tier(this.visit(this.globalSpec(home)).ret) === 1) {
        return this.bind(this.term(inner, env, facts, line), facts, (d, f) => this.apply(cx, i + 1, stack.slice(0, -1), stack[stack.length - 1], this.homed(d, home, true), f), (f) => this.fold(cx, i + 1, lacking(stack), col, f));
      }
      const e = this.lower(this.settle(this.term(inner, env, facts, line), facts), facts);
      return this.pour(cx, i, stack, col, e, facts);
    }
    if (isIdAtom(t) && !col) {
      const top = stack[stack.length - 1];
      if (top && top.d === "fn") {
        const { f, recv } = top.stages[0];
        const left = f.params.length - recv.length;
        if (left > 1 || (left === 1 && (f.params[recv.length].def || holes(top.stages[0])))) return this.fold(cx, i + 1, [...stack.slice(0, -1), this.feed(top, HOLE)], col, facts);
      }
    }
    let e = this.term(t, env, facts, line);
    // 値の後ろの最後の項に残った関数は、取る物が無いので `!_`。
    if (i === terms.length - 1 && !col && stack.length && stack[stack.length - 1].d !== "fn") e = this.settle(e, facts);
    if (i === terms.length - 1 && !stack.length && !col) return cx.place === "keep" ? e : this.settle(e, facts, cx.place);
    // `[&]` だけは、無い項を飛ばさない（1つでも無ければ、答えも無い）。
    const strict = col && col.fn.stages[0].f.fold === "&";
    const home = this.homeOf(t, env);
    const spread = !!home && this.wasSpread(t, env);
    if (!strict && this.flows(e)) {
      const top = stack[stack.length - 1];
      const d = { d: "sp", t: e.t, e };
      if (!top || top.d !== "fn") return this.fold(cx, i + 1, [...stack, d], col, facts);
      if (!col && i + 1 < terms.length && takesRest(top)) return this.fold(cx, i + 1, [d], { base: stack.slice(0, -1), fn: top }, facts);
    }
    return this.bind(e, facts, (d, f) => this.step(cx, i + 1, stack, col, this.homed(d, home, spread), f), (f) => this.fold(cx, i + 1, col ? stack : lacking(stack), strict ? { ...col, dead: true } : col, f));
  }
  /** 並びの中で計算される器か。先に作ってから写すのでなく、繋ぐ先の器へ直に並べる。自分を呼ぶ再帰の1周目は、型がまだ出ていない（NEVER か VOID）。 */
  flows(e) {
    let fns = false;
    leaves(e, (n) => (fns ||= n.n === "fn"));
    return !fns && !["val", "void", "stop", "cut"].includes(e.n) && (["list", "never"].includes(e.t.k) || (e.t.k === "void" && e.n === "call"));
  }
  /** 項の値に、書き換えられる場所の印を付ける。 */
  homed(d, home, spread = false) {
    return d.d === "val" && (home || d.home) ? { ...d, home, spread } : d;
  }
  feed(fn, d) {
    return { d: "fn", stages: [receive(fn.stages[0], d), ...fn.stages.slice(1)], lacking: fn.lacking };
  }
  step(cx, i, stack, col, d, facts) {
    const top = stack[stack.length - 1];
    if (d.d === "fn" && col) return this.fold(cx, i, stack, { ...col, fn: this.compose(col.fn, d) }, facts);
    if (!top || top.d !== "fn") return this.fold(cx, i, [...stack, d], col, facts);
    const base = stack.slice(0, -1);
    if (d.d === "fn") {
      // 既定値の口だけが残った関数は、次の関数の前で閉じる（`f 5 inc 3` は `(f 5) (inc 3)`）。
      if (ready(top)) return this.bind(this.complete(top, facts), facts, (v, f) => this.fold(cx, i, [...base, v, d], col, f), (f) => this.fold(cx, i, [...base, d], col, f));
      return this.fold(cx, i, [...base, this.compose(top, d)], col, facts);
    }
    if (!col && takesRest(top) && i < cx.terms.length) return this.fold(cx, i, [d], { base, fn: top }, facts);
    return this.apply(cx, i, base, top, d, facts, col);
  }
  compose(f, g) {
    const stages = [...f.stages, ...g.stages].filter((s) => s.f !== ID);
    return stages.length ? { d: "fn", stages, lacking: f.lacking || g.lacking } : fnDesc(ID);
  }
  apply(cx, i, base, fn, d, facts, col = null) {
    const next = this.feed(fn, d);
    const [first, ...later] = next.stages;
    if (!full(first)) return this.fold(cx, i, [...base, next], col, facts);
    const rest = later.length ? [{ d: "fn", stages: later }] : [];
    const e = this.call(first.f, first.recv, facts, cx.line);
    if (!later.length && !base.length && !col && i === cx.terms.length) return cx.place === "keep" ? e : this.settle(e, facts, cx.place);
    if (!rest.length && base[base.length - 1]?.d !== "fn" && this.flows(e)) return this.fold(cx, i, [...base, { d: "sp", t: e.t, e }], col, facts);
    return this.bind(e, facts, (v, g) => this.step(cx, i, [...base, ...rest], col, v, g), (g) => this.fold(cx, i, lacking([...base, ...rest]), col, g));
  }

  // 撒いた流れ（`xs~`・`~e`）は1つの項（R51）。受ける関数全体の残りの口の数で受ける：1つなら頭を当てて残りは後ろに積み、2つなら左からの
  // 畳み込み、並びの残りを受ける口なら丸ごと。関数が居なければ、並びの中へ要素を並べる。
  pour(cx, i, stack, col, e, facts) {
    const { line } = cx;
    const top = stack[stack.length - 1];
    // 終わりの無い範囲は並べられない。丸ごと受ける口へ渡す時だけ、流れのまま渡る。
    const whole = i === cx.terms.length - 1 && (col ? !stack.length : top && top.d === "fn" && takesRest(top));
    if (e.n === "void" || (e.t.k === "range" && !e.t.closed && !whole)) return this.fold(cx, i + 1, stack, col, facts);
    if (!top || top.d !== "fn") {
      const sp = e.n === "val" ? { d: "sp", t: e.t, v: e.d, e } : { d: "sp", t: e.t, e };
      return this.fold(cx, i + 1, [...stack, sp], col, facts);
    }
    if (!col && takesRest(top)) return this.pour(cx, i, [], { base: stack.slice(0, -1), fn: top }, e, facts);
    const [first, ...later] = top.stages;
    const open = first.recv.filter((d) => d === HOLE).length + first.f.params.length - first.recv.length;
    const mouths = open + later.reduce((n, s) => n + s.f.params.length - s.recv.length - 1, 0);
    const give = (d, f) => {
      if (mouths === 2 && !later.some((s) => takesRest({ stages: [s] }))) {
        const base = stack.slice(0, -1);
        return this.bind(this.foldWith(top, d, f), f, (v, g) => this.step(cx, i + 1, base, col, v, g), (g) => this.fold(cx, i + 1, base, col, g));
      }
      if (open !== 1) throw new NotYet("口が3つ以上残った関数へ撒く形", line);
      const after = (r) => ({ ...cx, terms: [...(r ? [{ given: r }] : []), ...cx.terms.slice(i + 1)] });
      return this.each(d, f, (x, more, g) => more(g, (r, h) => this.step(after(r), 0, stack, col, x, h), (h) => this.step(after(null), 0, stack, col, x, h)));
    };
    const past = (f) => this.fold(cx, i + 1, lacking(stack), col, f);
    return this.bind(e, facts, (d, f) => (d.d !== "fn" && gaps(d.t) ? this.stand(d, f, (ds, g) => (ds.length ? give(rowOf(ds), g) : past(g))) : give(d, f)), past);
  }

  // 並びの終わり：関数が値の後ろに残れば `!_`、値が1つならその値、2つ以上なら器。
  close(stack, place, facts, line) {
    let s = stack;
    const top = s[s.length - 1];
    if (top && top.d === "fn") {
      if (place === "eval" || s.length > 1 || (place === "give" && ready(top))) {
        s = s.slice(0, -1);
        if (ready(top)) return this.bind(this.complete(top, facts), facts, (v, f) => this.close([...s, v], place, f, line), (f) => this.close(s, place, f, line));
      } else if (holes(top.stages[0])) return this.leaf({ d: "fn", stages: [{ ...top.stages[0], closed: true }, ...top.stages.slice(1)] }, facts);
    }
    if (!s.length) return nothing(facts);
    if (s.length === 1) return s[0].d === "sp" ? s[0].e : this.leaf(s[0], facts);
    const structs = s.filter((d) => d.d === "sp" && d.t.k === "struct");
    if (structs.length > 1) throw new NotYet("構造体を2つ並べて撒く形（`p~ [b : 5]~`。1つの括りの中で、`b : 5` の後に `p~` を書けば新しく作れる）", line);
    if (structs.length && (!structs[0].v || gaps(structs[0].t))) {
      const k = s.indexOf(structs[0]);
      const put = (ds, f) => this.close([...s.slice(0, k), ...ds, ...s.slice(k + 1)], place, f, line);
      return this.bind(structs[0].e, facts, (d, f) => this.stand(d, f, put), (f) => put([], f));
    }
    // 空白は同じ階に積む（演算子表の余積）：いちばん深い階の並びは平らに繋ぎ、浅い物はその階の要素1つに上げる。
    const top1 = Math.max(0, ...s.map((d) => (d.d === "fn" || (d.t.k === "range" && !d.t.closed) ? 0 : tier(d.t))));
    const low = s.findIndex((d) => d.d === "sp" && d.t.k !== "struct" && tier(d.t) && tier(d.t) < top1);
    if (low >= 0) return this.bind(s[low].e, facts, (d, f) => this.close(s.with(low, d), place, f, line), (f) => this.close(s.toSpliced(low, 1), place, f, line));
    if (top1) {
      const up = (d, n) => (n > 0 ? up(this.lift(d), n - 1) : d);
      s = s.map((d) => (d.d === "sp" || d.d === "fn" ? d : tier(d.t) === top1 ? { d: "sp", t: d.t, v: d, e: this.leaf(d, facts) } : tier(d.t) ? up(d, top1 - 1 - tier(d.t)) : d));
    }
    // 長さの分かる並びは、その場で並べる。文字列の字面も、数と並べる時は文字に分ける。
    const mixed = top1 < 2 && s.some((d) => isText(d.t)) && s.some((d) => d.d !== "fn" && d.d !== "sp" && !isText(d.t) && !["char", "never", "void"].includes(d.t.k));
    s = s.flatMap((d) => (d.d === "sp" && mixed && isText(d.t) && d.v?.p[0].a === "l" ? this.spelled(d.v) : d.d === "sp" && d.v && d.t.k !== "list" && d.t.k !== "range" ? this.fields(d.v).map((x) => (x.d === "fn" ? this.pack(x) : x)) : [d]));
    if (mixed && s.some((d) => d.d === "sp" && isText(d.t))) throw new NotYet("数と、走るまで長さの分からない文字列を空白で並べる形（`,` で区切れば、別々の要素になる）", line);
    // 自分を撒く再帰の1周目は、撒く物の型がまだ出ていない（NEVER か、無い道しか見えない VOID）。それは数えずに決める（1段ずつ剥がした形と、同じ答えになるように）。
    const text = top1 < 2 && s.some((d) => isText(d.t)) && s.every((d) => isText(d.t) || ["char", "never", "void"].includes(d.t.k));
    if (!text && !s.some((d) => d.d === "sp")) return this.leaf(rowOf(s), facts);
    // 文字列どうしの隣は繋がる。撒いた物があれば、要素を前から置いた1つの器。
    return this.vessel(s.map((d) => (d.d === "sp" ? { e: d.e } : text && isText(d.t) ? { e: this.leaf(d, facts) } : { d })), facts);
  }

  // -------------------------------------------------------------------------
  // 項
  // -------------------------------------------------------------------------
  term(t, env, facts, line) {
    if (!t) throw new NotYet("被演算子の欠けた項（点なし）", line);
    this.line = line;
    if (t.type === "infix") return this.infix(t, env, facts, line);
    if (isIdAtom(t)) return this.leaf(fnDesc(ID), facts);
    let e = this.core(t.core, env, facts, line);
    // 前置の印は、内（後ろに書いた方）から。後置より先に結ぶ（段 24 と 23）。
    const marks = [...[...t.pre].reverse().map((p) => [p, true]), ...t.post.map((p) => [p, false])];
    if (t.core.nId) marks.shift();
    for (const [p, before] of marks) e = this.mark(p, before, e, facts, line);
    return e;
  }
  /** 1つの数を、同じ型の数へ写す（文字は、その番号）。 */
  alike(e, facts, K) {
    return born(this.bind(e, facts, K, nothing), () => ((t) => (t.k === "char" ? INT : t))(birth(e)));
  }
  mark(p, before, e, facts, line) {
    const on = (K) => this.alike(this.settle(e, facts), facts, K);
    if (before) {
      switch (p) {
        case "!":
          return this.bind(this.settle(e, facts), facts, (_, f) => nothing(f), (f) => this.leaf(fnDesc(ID), f));
        case "-":
          return on((d, f) => this.negate(d, f));
        case "!!":
          return on((d, f) => this.bitNot(d, f));
        case "~":
          return this.bind(e, facts, (d, f) => this.leaf(this.lift(d), f), nothing);
        case "$":
          return this.bind(e, facts, (d, f) => (d.d === "fn" ? this.leaf(this.pack(d, "ref"), f) : d.t.k === "ref" ? this.leaf(d, f) : nothing(f)), nothing);
        case "@":
          return this.bind(e, facts, (d, f) => {
            if (d.d !== "fn" && d.t.k === "ref") return this.leaf({ ...d, t: { ...d.t, k: "code" } }, f);
            if (d.d !== "fn" && d.t.k === "addr") return this.peek(d, f);
            throw new NotYet("番地でない物の `@`", line);
          }, nothing);
      }
    } else if (p === "!") return on((d, f) => this.factorial(d, f));
    throw new NotYet(`${before ? "前置" : "後置"}の印 \`${p}\``, line);
  }

  core(c, env, facts, line) {
    switch (c.c) {
      case "lit":
        return this.literal(c.text, facts, line);
      case "unit":
        return nothing(facts);
      case "name":
        return this.name(c.name, env, facts, line);
      case "bracket":
        if (c.rows.length !== 1) return c.rows.length ? this.structure(c.rows, env, facts, line) : nothing(facts);
        return this.section(c.rows[0], env, facts, line) || this.row(c.rows[0], env, "keep", facts, line);
      case "indent":
        return this.block(c.rows, env, "keep", facts, line);
      case "abs":
        // `|_|` と `||_||` は、並び全体を受ける絶対値とノルム（仕様 R27）。
        if (isHollow(c.rows[0])) return this.leaf(fnDesc({ id: "|_|", name: "|_|", params: [{ k: "rest" }], inline: true, native: (el, [d], f) => el.alike(el.leaf(d, f), f, (x, g) => el.absolute(x, g)) }), facts);
        return this.alike(this.row(c.rows[0], env, "eval", facts, line), facts, (d, f) => this.absolute(d, f));
      case "norm":
        if (isHollow(c.rows[0])) return this.leaf(fnDesc({ id: "||_||", name: "||_||", params: [{ k: "rest" }], inline: true, native: (el, [d], f) => el.length(d, f) }), facts);
        return this.bind(this.settle(this.row(c.rows[0], env, "keep", facts, line), facts), facts, (d, f) => this.length(d, f), (f) => this.leaf(value(INT, [I(0)]), f));
      default:
        throw new NotYet(`\`${c.c}\``, line);
    }
  }

  literal(text, facts, line) {
    const put = (t, v) => this.leaf(value(t, [I(BigInt.asIntN(64, v))]), facts);
    if (isReal() && /^-?[0-9]+(\.[0-9]+)?$/.test(text)) return this.leaf(number(Number(text)), facts);
    if (/^-?[0-9]+$/.test(text)) {
      const v = BigInt(text);
      return v < INT_MIN || v > INT_MAX ? this.note("int-overflow", nothing(facts)) : put(INT, v);
    }
    if (/^-?[0-9]+\.[0-9]+$/.test(text)) throw new Beyond(text, line);
    if (/^`[^]*`$/.test(text)) return text.length === 2 ? nothing(facts) : this.leaf(this.text(text.slice(1, -1)), facts);
    if (/^\\[^]+$/.test(text) && [...text].length === 2) return this.letter(text.codePointAt(1), facts);
    const m = /^(-?)0([rbux])([0-9A-Fa-f]+)$/.exec(text);
    if (m) {
      const v = BigInt(m[2] === "b" ? `0b${m[3]}` : `0x${m[3]}`);
      if (m[2] === "u") return m[1] || v > 0x10ffffn ? nothing(facts) : this.letter(Number(v), facts);
      // layer 4（アプリ）は、番地を作る射を持たない（R62）。
      if (m[2] === "x" && !m[1] && v <= INT_MAX) return this.layer > 3 ? born(this.note("address-layer4", nothing(facts)), ADDR) : put(ADDR, v);
      if (m[2] !== "x" && v < 1n << 64n) return put(UINT, m[1] ? -v : v);
    }
    throw new NotYet(`字面 \`${text}\``, line);
  }
  letter(c, facts) {
    if (BigInt(c) > charTop()) throw new Widen();
    return this.leaf(value(CHAR, [I(c)]), facts);
  }

  name(name, env, facts, line) {
    for (let e = env; e; e = e.parent) {
      const b = e.vars.get(name);
      // 同じブロックの欄で、まだ計算していない物（欄の輪）。外に同じ名前が在っても、中は中の物を見る。
      if (!b && e.all && e.all.has(name)) return this.before(name, line);
      if (!b) continue;
      if (b.b === "none") return nothing(facts);
      if (b.b === "later") return this.before(name, line);
      if (b.b === "d") return this.cell(b.d, facts);
      if (b.b === "home") return this.global(b.def, facts);
      if (b.b === "spread") throw new NotYet(`撒いた構造体の欄 \`${name}\` を、同じ構造体のほかの欄から名前で見る形`, line);
      if (b.b === "knot") return this.leaf(this.tied(b.f, name, e), facts);
      // 括りの仮引数の中の名前：渡した物からの道。
      const go = (i, d, f) => (i === b.path.length ? this.leaf(d, f) : this.bind(this.received(d, b.path[i], f, line), f, (x, g) => go(i + 1, x, g), nothing));
      return go(0, b.d, facts);
    }
    const def = this.defs.get(name);
    if (!def) return nothing(facts); // 未定義の名前は、読む段が warning で知らせて `!_`
    if (this.blocked(def)) return this.before(name, line);
    if (def.op) return this.leaf(fnDesc(this.lambda(def.op, null, name, def.line)), facts);
    return this.global(def, facts);
  }
  /** 欄 name の関数 f に、欄の並ぶ環境 e を結ぶ。本体に書いた自分の名前は、外に同じ名前が在ればそれ、無ければ自分。 */
  tied(f, name, e) {
    const own = keyOf(name);
    return fnDesc({ ...f, env: this.outside(own, e.parent) ? without(e, own) : e });
  }
  /** 外の範囲に、その名前が在るか。 */
  outside(name, env) {
    return this.defs.has(name) || !!this.lookup(name, env)[0];
  }
  /** 名前の束縛と、それの居る環境。 */
  lookup(name, env) {
    for (let e = env; e; e = e.parent) {
      if (e.vars.has(name)) return [e.vars.get(name), e];
      if (e.all && e.all.has(name)) return [{ b: "later" }, null];
    }
    return [null, null];
  }
  /** 項が、書き換えられる場所（トップレベルの名前の値か、それを丸ごと受けた括りの名前）なら、その定義。 */
  homeOf(t, env) {
    const name = bareName(t);
    if (name === null || !this.rewrites) return null;
    const [b] = this.lookup(name, env);
    if (b) return b.b === "home" ? b.def : null;
    const def = this.defs.get(name);
    return def && !def.op ? def : null;
  }
  /** その場所を、撒いて（`xs~`）受け取った名前か。 */
  wasSpread(t, env) {
    const [b] = this.lookup(bareName(t), env);
    return !!b && b.b === "home" && !!b.spread;
  }
  /**
   * 下の行の定義も引ける（`k + 1` ⏎ `k : 5` は 6、利用者 2027-01-01）。引く行の前に走らせる（run の sequence）。
   * 間に構造体を書き換える行があれば、そこで書いた後の値になる定義なので、まだ引けない（利用者 2026-11-29「3 , 5」）。
   */
  blocked(def) {
    if (def.op || def.at < this.now) return false;
    for (let at = this.now + 1; this.rewrites && at <= def.at; at++) if (this.writes(at)) return true;
    return false;
  }
  /** ファイルの行 at を走らせると、構造体を書き換えうるか。 */
  writes(at) {
    const row = this.tree[at];
    const def = isOp(row, ":") ? this.defs.get(this.defName(row)) : null;
    if (def && def.op) return false;
    const x = def ? def.rhs : row;
    return rewrites(x) || [...this.reaches(x)].some((d) => rewrites(d.rhs));
  }
  /** 欄の順でまだ来ていない名前と、まだ引けない名前：走っている行の答えが `!_`。 */
  before(name, line) {
    const hush = this.hush;
    this.hush = 0;
    this.line = line ?? this.line;
    const id = this.noteId(`name-before-definition \`${keyOf(name)}\``);
    this.hush = hush;
    return cut(id);
  }

  // 値の定義。畳んだ答えが字面か関数だけなら、その場で使う。そうでなければ、始めに1度だけ計算して置いた場所から読む。
  globalSpec(def) {
    const key = `:${def.name}`;
    if (!this.specs.has(key)) {
      this.specs.set(key, {
        key, id: this.specs.size, name: def.name, line: def.line, at: def.at, global: true, ret: NEVER, mv: false, append: false, round: -1,
        build: () => ({ args: [], body: this.valued(this.row(def.rhs, null, "keep", new Facts(), def.line), true) }),
      });
    }
    return this.specs.get(key);
  }
  /**
   * 値か関数かが道で分かれる式（`m (a / b)` は、割り切れない道に、口の残った m が残る）。評価しきれずに関数が残った道は `!_`
   * （利用者 2026-12-31「内部で評価しきれなくて関数残ったら!_」）。どの道も関数なら、関数のまま（定義は、束ねた値ごと置き場に置く）。
   */
  valued(e, stored = false) {
    if (e.n !== "bind") return e;
    let [fns, others] = [false, false];
    leaves(e, (n) => (n.n === "fn" ? (fns = true) : n.n !== "void" && !ends(n) && (others = true)));
    if (!fns || !(others || stored)) return e;
    const go = (n) => {
      if (n.n === "bind") return mkBind(n.x, n.e, go(n.k), n.a && go(n.a), this.line);
      return n.n !== "fn" ? n : others ? nothing(n.facts) : val(this.pack(n.d), n.facts);
    };
    return go(e);
  }
  global(def, facts) {
    const s = this.visit(this.globalSpec(def));
    const b = s.body;
    if (!b) return stop(`まだ値の無い定義 \`${def.name}\``, def.line);
    if (b.n === "fn") return this.leaf(b.d, facts);
    if (!def.written && b.n === "val" && b.d.p.every((at) => at.a !== "v")) return this.leaf(b.d, facts);
    if (b.n === "void" && !def.written) return born(nothing(facts), () => birth(b));
    this.cur.reads.add(s);
    if (s.ret.k === "never" || s.ret.k === "void") return ends(b) && b.n === "stop" ? b : nothing(facts);
    // 途中で打ち切られうる定義は、在るかどうかの語も見る。
    let risky = s.mv;
    walk(b, (n) => (risky ||= n.n === "void" || n.n === "call" || n.n === "build" || ends(n)));
    s.flagged = risky;
    const read = (f) => this.load(L(`g${s.id}`), 0, s.ret, f, (d, g) => this.leaf(d, g));
    if (!risky) return read(facts);
    return this.let1(this.prim("ld", [L(`g${s.id}`, 8 * words(s.ret).length)], INT, facts, { off: 0, size: 8 }), facts, (p, f) => this.compare("!=", p, value(INT, [I(0)]), f, read, nothing));
  }

  // 中置。片方が無い時は、演算子表の Unit の欄：算術とビットは残った方、`!=` も残った方、ほかの比べと範囲と `'` は `!_`。
  infix(t, env, facts, line) {
    const { sym } = t;
    if (!t.left || !t.right) return this.sectionTerm(t, env, facts, line);
    const side = (x) => (f) => this.settle(this.outline && treeSize(x) > OUTLINE_SIZE ? this.aside(x, env, f, line) : this.term(x, env, f, line), f);
    const [l, r] = [side(t.left), side(t.right)];
    if (ARITH.has(sym) || BITS.has(sym)) {
      const op = (a, b, f) => born(ARITH.has(sym) ? this.arith(sym, a, b, f) : this.bits(sym, a, b, f), () => fruit(sym, a.t, b.t) || VOID);
      const e = l(facts);
      const made = (e, b0) => fruit(sym, birth(e), birth(b0));
      const none = (e, b0) => (f) => born(nothing(f), () => made(e, b0) || nothing(f).t);
      // 書き写しが要る時は、小さい方を写す。
      // ただし書き換えのあるプログラムでは、書いた順に計算する。
      if (!this.rewrites && e.mv && treeSize(t.right) > treeSize(t.left) && !sinks(e)) {
        const b0 = r(facts);
        const dead = sinks(b0);
        return this.bind(b0, facts, (b, f) => this.bind(l(f), f, (a, g) => op(a, b, g), (g) => (dead ? sunk(sym, e, b0, g) : this.rest(b, made(e, b0), g))), (f) => (dead ? this.bind(l(f), f, (_, g) => sunk(sym, e, b0, g), (g) => sunk(sym, e, b0, g)) : this.bind(l(f), f, (a, g) => this.rest(a, made(e, b0), g), none(e, b0))));
      }
      return this.bind(e, facts, (a, f) => {
        const b0 = r(f);
        return this.bind(b0, f, (b, g) => op(a, b, g), (g) => (sinks(e, b0) ? sunk(sym, e, b0, g) : this.rest(a, made(e, b0), g)));
      }, (f) => {
        const b0 = r(f);
        // 残った方も計算はする（中の information は、どの数でも同じに出る）。
        if (sinks(e, b0)) return this.bind(b0, f, (_, g) => sunk(sym, e, b0, g), (g) => sunk(sym, e, b0, g));
        // 残った方の型が変わらないなら、そのまま返す（末尾の呼び出しのまま）。
        const t = made(e, b0);
        return !t || !isPoint(b0.t) || sameType(t, b0.t) || kin(t, b0.t) || t.k === "char" ? (b0.t.k === "void" ? { ...b0, was: t || b0.was } : b0) : this.bind(b0, f, (b, g) => this.rest(b, t, g), none(e, b0));
      });
    }
    if (ORDER.has(sym) && t.left.type === "infix" && ORDER.has(t.left.sym) && t.left.left && t.left.right) {
      return this.bind(side(t.left.left)(facts), facts, (a, f) => this.bind(side(t.left.right)(f), f, (b, g) => this.bind(r(g), g, (c, h) =>
        this.compareTo(t.left.sym, a, b, h, (m) => this.compareTo(sym, b, c, m, (n) => this.leaf(b, n), nothing), nothing), nothing), nothing), nothing);
    }
    if (FLIP[sym]) {
      const alone = sym === "!=";
      const right = this.answers.has(t);
      const e = l(facts);
      return born(this.bind(e, facts, (a, f) => this.bind(r(f), f, (b, g) => this.compareTo(sym, a, b, g, (h) => this.leaf(right ? b : a, h), nothing), (g) => (alone ? this.leaf(a, g) : nothing(g))), (f) => (alone ? r(f) : nothing(f))), () => birth(right ? r(facts) : e));
    }
    // `x ' k` と、その鏡の `k @ x`。鍵は字面で読む。
    if (sym === "'" || sym === "@") {
      const [x, k] = sym === "'" ? [t.left, t.right] : [t.right, t.left];
      const e = this.settle(this.term(x, env, facts, line), facts);
      return born(this.bind(e, facts, (d, f) => this.keyOf(k, env, f, line, (key, g) => this.getKey(d, key, g)), nothing), () => birth(e).el || nothing(facts).t);
    }
    if (sym[0] === "~") return this.bind(l(facts), facts, (a, f) => this.bind(r(f), f, (b, g) => this.range(sym, a, b, g), nothing), nothing);
    throw new NotYet(`中置 \`${sym}\``, line);
  }

  /** 項を、口の無い関数の呼び出しにする（同じ項が何度も書き写されないように）。 */
  aside(t, env, facts, line) {
    if (!this.apart.has(t)) {
      const op = { type: "op", sym: "?", left: null, right: { type: "seq", terms: [t] } };
      const f = { id: `t${this.lambdaCount++}`, name: "part", params: [], body: op.right, line, op, apart: true, recursive: true };
      this.lambdas.set(op, f);
      this.apart.set(t, f);
    }
    return this.call({ ...this.apart.get(t), env }, [], facts, line);
  }

  // -------------------------------------------------------------------------
  // 点なし：`[+]`・`[+ 2]`・`[2 -]`・`[== 1]`・`[' 0]`・`[F,]`・`[-_]`
  // -------------------------------------------------------------------------
  section(row, env, facts, line) {
    if (row.type === "op") {
      if (!ROWS.has(row.sym) || (row.left && row.right)) return null;
      if (!row.left && !row.right) return this.leaf(this.sectionOf(row.sym, null, null), facts);
      if (row.sym === "," && row.left) {
        // `[F,]` は、並びの1つずつに F を当てる。F は点なしの席でもよい（`[-_ ,]`）。
        const t = singleTerm(row.left);
        if (isSeat(t)) return this.leaf(this.mapOf(this.marksOf(t)), facts);
        return this.bind(this.row(row.left, env, "keep", facts, line), facts, (d, f) => this.leaf(d.d === "fn" ? this.mapOf(d) : d, f), nothing);
      }
      const e = this.settle(this.row(row.left || row.right, env, "eval", facts, line), facts);
      return this.bind(e, facts, (d, f) => this.leaf(this.sectionOf(row.sym, row.left ? d : null, row.left ? null : d), f), (f) => this.leaf(this.sectionOf(row.sym, null, null), f));
    }
    const t = singleTerm(row);
    if (!t) return null;
    if (isSeat(t)) return this.leaf(this.marksOf(t), facts);
    return t.type === "infix" && !(t.left && t.right) ? this.sectionTerm(t, env, facts, line) : null;
  }
  sectionTerm(t, env, facts, line) {
    const { sym } = t;
    if (!t.left && !t.right) return this.leaf(this.sectionOf(sym, null, null), facts);
    const key = sym === "'" ? t.right : sym === "@" ? t.left : null;
    if (key) return this.keyOf(key, env, facts, line, (k, f) => this.leaf(this.sectionOf(sym, null, null, k), f));
    const e = this.settle(this.term(t.left || t.right, env, facts, line), facts);
    return this.bind(e, facts, (d, f) => this.leaf(this.sectionOf(sym, t.left ? d : null, t.left ? null : d), f), (f) => this.leaf(this.sectionOf(sym, null, null), f));
  }
  sectionOf(sym, l, r, key = null) {
    const name = `[${sym}]`;
    if (!l && !r && !key && FOLDS.has(sym)) return fnDesc({ id: name, name, fold: sym, params: [{ k: "rest" }], inline: true, native: (el, [d], facts) => el.foldAll(sym, d, facts) });
    const say = key ? `(${sym}${key.k}:${key.name ?? key.i ?? ""})` : `(${sym})`;
    // 計算した鍵は、束ねた値として持つ（切り出しの両端は l と r）。
    if (key && key.k === "slice") [l, r] = [key.a, key.b];
    else if (key && key.d) r = key.d;
    return fnDesc({ id: say, name, sec: sym, key: key ? { k: key.k, name: key.name, i: key.i } : null, l, r, params: Array(key ? 1 : (l ? 0 : 1) + (r ? 0 : 1)).fill({ k: "name" }) });
  }
  mapOf(fn) {
    return fnDesc({ id: "[,]", name: "[F,]", l: fn, r: null, params: [{ k: "rest" }], inline: true, native: (el, [d], facts, line, f) => el.mapAll(f.l, d, facts) });
  }
  /** 点なしの席。口は並び全体（仕様 R35）。 */
  marksOf(t) {
    const marks = [...[...t.pre].reverse().map((p) => [p, true]), ...t.post.map((p) => [p, false])];
    const name = `[${t.pre.join("")}_${t.post.join("")}]`;
    return fnDesc({ id: name, name, params: [{ k: "rest" }], inline: true, native: (el, [d], facts, line) => marks.reduce((e, [p, before]) => el.mark(p, before, e, facts, line), el.leaf(d, facts)) });
  }
  useSection(f, recv, facts) {
    if (f.key) {
      const k = f.key;
      return this.getKey(recv[0], k.k === "slice" ? { ...k, a: f.l, b: f.r } : { ...k, d: f.r }, facts);
    }
    // 比べの答えは、後から来る穴の方（`[p <]` は `x ? p < x`、`[!=]` は `x y ? x != y`）。
    return this.apply2(f.sec, f.l || recv[0], f.r || recv[recv.length - 1], facts, !f.r);
  }
  /** 在る2つの値に、中置の演算子を当てる。right は、立った比べが右を返す印。 */
  apply2(sym, a, b, facts, right = false) {
    if (ARITH.has(sym)) return this.arith(sym, a, b, facts);
    if (BITS.has(sym)) return this.bits(sym, a, b, facts);
    const yes = (f) => this.leaf(right ? b : a, f);
    if (FLIP[sym]) return this.compareTo(sym, a, b, facts, yes, nothing);
    if (sym[0] === "~") return this.range(sym, a, b, facts);
    switch (sym) {
      case "==":
        return this.same(a, b, facts, yes, nothing);
      case "!==":
        return this.same(a, b, facts, nothing, yes);
      case "|":
        return this.leaf(a, facts);
      case "&":
        return this.leaf(b, facts);
      case ";":
        return born(nothing(facts), () => either(a, b));
      case ",":
        return this.close([a, b].filter((d) => d.d !== "fn"), "keep", facts, this.line);
      case "'":
        return this.getKey(a, { k: "value", d: b }, facts);
      case "@":
        return this.getKey(b, { k: "value", d: a }, facts);
    }
    throw new NotYet(`点なしの \`${sym}\``, this.line);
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
  // 仮引数：名前、既定値の付いた名前（字下げの行の `x : 1`）、括り（渡す器の形。入れ子でも、終わりに `~残り` があってもよい）。
  patterns(left, line) {
    const rows = blockOf(left);
    if (!rows && (!left || left.type !== "seq" || !left.terms.length)) throw new NotYet("仮引数の無い関数か、この形の仮引数", line);
    const one = (t) => {
      const name = bareName(t);
      if (name !== null) return { k: "name", name };
      if (!bareAtom(t) || t.core.c !== "bracket" || t.core.rows.length !== 1 || t.core.rows[0].type !== "seq") throw new NotYet("この形の仮引数", line);
      const pats = [];
      let rest = null;
      for (const x of t.core.rows[0].terms) {
        const r = x.type === "atom" && x.pre.join("") === "~" && !x.post.length && x.core.c === "name" ? x.core.name : null;
        if (rest !== null) throw new NotYet("この形の括りの仮引数", line);
        if (r !== null) rest = r;
        else pats.push(one(x));
      }
      return { k: "vessel", pats, rest };
    };
    if (!rows) return left.terms.map(one);
    return rows.flatMap((r) => {
      if (!isOp(r, ":")) return this.patterns(r, line);
      const name = bareName(singleTerm(r.left));
      if (name === null) throw new NotYet("名前でない仮引数の既定値", line);
      return [{ k: "name", name, def: r.right }];
    });
  }

  // 括りの中の名前が受ける物。並びは、前からの位置と、その残り。構造体は、同じ名前の欄（無ければ `!_`。位置では当てない、R115）と、渡した構造体
  // そのもの（名前を挙げても、器からは何も減らない）。
  received(d, step, facts, line) {
    const struct = d.d !== "fn" && d.t.k === "struct";
    if (step.from !== undefined) return struct ? this.leaf(d, facts) : this.from(d, step.from, facts);
    if (!struct) return this.at(d, step.at, facts);
    if (step.name === null) throw new NotYet("構造体の欄を、入れ子の括りで受ける形（どの欄かを言う名前が無い）", line);
    return this.getKey(d, { k: "name", name: step.name }, facts);
  }

  // 口に渡した物を名前に束ねる。括りの中の名前は、渡した器からの道（received）。渡していない口は、既定値（前の口の名前が見える）。
  mouths(f, recv, facts, K) {
    const vars = new Map();
    const env = { vars, parent: f.env || null };
    const put = (m, d, path) => {
      if (m.k === "name") vars.set(m.name, path.length ? { b: "path", d, path } : { b: "d", d });
      else if (d.home && m.rest !== null && (d.t.k === "struct" || !m.pats.length)) {
        // トップレベルの名前の値を丸ごと受けた名前は、その場所を見る（書けば、渡した側にも見える、R116）。構造体は、名前を挙げても減らない。
        m.pats.forEach((p, j) => put(p, d, [...path, { at: j, name: p.k === "name" ? p.name : null }]));
        vars.set(m.rest, { b: "home", d, def: d.home, spread: d.spread });
      } else {
        m.pats.forEach((p, j) => put(p, d, [...path, { at: j, name: p.k === "name" ? p.name : null }]));
        if (m.rest !== null) put({ k: "name", name: m.rest }, d, m.pats.length ? [...path, { from: m.pats.length }] : path);
      }
    };
    const go = (i, g) => {
      if (i === f.params.length) return K(env, g);
      const m = f.params[i];
      if (i >= recv.length) {
        return this.bind(this.row(m.def, env, "keep", g, f.line), g, (d, h) => (vars.set(m.name, { b: "d", d }), go(i + 1, h)), (h) => (vars.set(m.name, { b: "none" }), go(i + 1, h)));
      }
      const d = recv[i];
      put(m, d, []);
      if (m.k === "vessel" && m.rest !== null && m.pats.length === 1 && m.pats[0].k === "name" && d.d !== "fn" && d.t.k === "list") {
        // 空でない器の頭を1つ進めた所。空になるかは、使う所の枝が見る。
        return this.move(d.p[0], sizeOf(d.t.el), g, (q, h) => (vars.set(m.rest, { b: "d", d: value(d.t, [q, d.p[1]]) }), go(i + 1, h)));
      }
      return go(i + 1, g);
    };
    return go(0, facts);
  }

  body(f, recv, facts, line) {
    if (f.native) return f.native(this, recv, facts, line, f);
    return this.mouths(f, recv, facts, (env, g) => this.settle(this.row(f.body, env, "give", g, f.line), g, "give"));
  }

  // 名前を辿って自分に戻る関数か。
  recursive(f) {
    if (f.recursive !== undefined) return f.recursive;
    if (f.native) return false;
    // 欄の関数どうしの輪（自分を呼ぶ欄も）。
    const seen = new Set();
    const back = (op, env) => [...namesIn(op)].some((n) => {
      const [b, e] = this.lookup(n, env);
      if (!b || b.b !== "knot" || seen.has(b.f.op)) return !!b && b.b === "knot" && b.f.op === f.op;
      seen.add(b.f.op);
      return b.f.op === f.op || back(b.f.op, e);
    });
    if (f.env && back(f.op, f.env)) return true;
    // 本体から着く定義の中に、この関数を書いた所があれば輪。
    const inside = (x, y) => x === y || (!!x && typeof x === "object" && ["left", "right", "core"].some((k) => inside(x[k], y)) || (!!x && ["terms", "rows"].some((k) => Array.isArray(x[k]) && x[k].some((z) => inside(z, y)))));
    let r = false;
    for (const def of this.reaches(f.op)) if (inside(def.rhs, f.op)) r = true;
    this.lambdas.get(f.op).recursive = r;
    return r;
  }
  /** 木から名前を辿って着く、全部の定義。 */
  reaches(op) {
    if (!this.reached.has(op)) {
      const seen = new Set();
      const reach = (x) => {
        const def = this.defs.get(x);
        if (!def || seen.has(def)) return;
        seen.add(def);
        namesIn(def.rhs).forEach(reach);
      };
      namesIn(op).forEach(reach);
      this.reached.set(op, seen);
    }
    return this.reached.get(op);
  }
  /** 着く定義のうち、まだ引けない物。同じ関数でも、これが違えば別の実体になる。 */
  late(op) {
    const s = [...this.reaches(op)].filter((d) => this.blocked(d)).map((d) => d.name).sort();
    return s.length ? `!${s.join(",")}` : "";
  }

  call(f, recv, facts, line = this.line) {
    if (f.sec) return this.useSection(f, recv, facts);
    // 場所を丸ごと受ける口（`[~q]`）へは、場所の名前だけが渡る。中身は、本体が読む所で場所から読む。
    recv = recv.map((d, i) => (!d.home ? d : !holds(f.params[i]) ? this.homed(d, null) : f.params[i].pats.length ? d : { d: "val", t: ONE, p: [], home: d.home, spread: d.spread }));
    const small = f.native ? f.inline : !this.recursive(f) && treeSize(f.op) <= INLINE_SIZE;
    if (small && this.depth < INLINE_DEPTH) {
      this.depth++;
      try {
        const e = this.body(f, recv, facts, line);
        return f.native || e.t.k !== "void" ? e : born(e, () => birth(this.instance(f, recv, facts, line)));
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
      if (d.d !== "fn" && t.k === "tup" && common(t.ts) && ((m.k === "vessel" && m.rest !== null) || t.ts.length > 3)) t = list(common(t.ts));
      if (d.d !== "fn" && t.k === "int" && this.wides.get(f.id)?.has(i)) t = FLOAT;
      return d.d === "fn" ? go(i + 1, [...ds, d], g) : this.coerce(d, t, g, (x, h) => go(i + 1, [...ds, x], h));
    };
    return go(0, [], facts);
  }

  widen(id, i) {
    if (!this.wides.has(id)) this.wides.set(id, new Set());
    if (this.wides.get(id).has(i)) return;
    this.wides.get(id).add(i);
    if (!this.changed) this.grew = this.cur;
    this.changed = true;
  }
  instance(f, recv, facts, line) {
    // 回るうちに浮動小数点になる口は、始めから浮動小数点で受ける（同じ本体を2つ作らない）。
    if (this.cur.of === f.id) this.cur.took.forEach((t, i) => t && t.k === "int" && recv[i].t?.k === "float" && this.widen(f.id, i));
    const atoms = [];
    const plan = this.abstract({ d: "fn", stages: [{ f, recv }] }, atoms);
    const n = (this.made ||= new Map()).get(f.id) || 0;
    if (!this.specs.has(plan.key)) this.made.set(f.id, n + 1);
    if (n > 60) throw new NotYet(`呼ぶたびに渡す型が大きくなる再帰（\`${f.name}\`）`, line);
    const { hush } = this;
    const s = this.spec(plan.key, () => ({
      name: f.name, line: f.line, of: f.id, took: recv.map((d) => d.t),
      build: () => {
        this.hush = f.op ? 0 : hush;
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
        for (const d of inner.recv) if (d.d === "val") g = this.solid(d, d.t.k === "list" ? g.with(d.p[0], { ne: true }) : g);
        return { args, body: this.given(this.body(inner.f, inner.recv, g, f.line)) };
      },
    }));
    this.line = line;
    return { n: "call", spec: s, args: atoms, t: s.ret, mv: s.mv, facts };
  }

  // 値の生まれを、型（鍵）と、渡す原子とに分ける。関数は木と、束ねた物の生まれで決まる。
  /** 関数の本体が要る名前の束縛。[関数の外の値, …欄の関数の居る構造体ごとに（内から）、その関数たちの要る名前]。 */
  capture(f) {
    const own = new Map();
    const groups = new Map();
    const see = (n, env, into) => {
      const [b, e] = this.lookup(n, env);
      if (!b) return;
      if (b.b !== "knot") return into.set(n, e && e.fields ? { ...b, field: true } : b);
      if (!groups.has(e)) groups.set(e, new Map());
      const g = groups.get(e);
      if (g.has(n)) return;
      g.set(n, b);
      for (const m of namesIn(b.f.op)) see(m, e, g);
    };
    for (const n of namesIn(f.op)) see(n, f.env, own);
    const depth = (x) => {
      let i = 0;
      for (let e = f.env; e && e !== x; e = e.parent) i++;
      return i;
    };
    return [own, ...[...groups].sort(([a], [b]) => depth(a) - depth(b)).map(([, g]) => g)];
  }
  abstract(d, atoms) {
    if (d === HOLE) return { key: "_", make: () => HOLE };
    if (d.d === "val") {
      atoms.push(...d.p);
      if (d.home) return { key: `${typeKey(d.t)}@${d.home.name}${d.spread ? "~" : ""}`, make: (take) => ({ ...take(d.t), home: d.home, spread: d.spread }) };
      return { key: typeKey(d.t), make: (take) => take(d.t) };
    }
    const stages = d.stages.map((stage) => {
      const { f, recv, closed } = stage;
      const rs = recv.map((x) => this.abstract(x, atoms));
      const parts = [];
      for (const s of ["l", "r"]) if (f[s]) parts.push([s, this.abstract(f[s], atoms)]);
      const envs = f.env ? this.capture(f).map((m) => [...m].sort(([p], [q]) => (p < q ? -1 : 1)).map(([n, b]) => [n, b, b.d ? this.abstract(b.d, atoms) : null])) : [];
      const show = ([n, b, a]) => `${n}=${b.b}${b.def ? `@${b.def.name}` : ""}${b.path ? b.path.map((s) => s.from !== undefined ? `~${s.from}` : `${s.at}${s.name ?? ""}`).join("/") : ""}${b.f ? `${b.f.id}${this.late(b.f.op)}` : ""}${b.field ? "." : ""}${a ? a.key : ""}`;
      return {
        key: `${f.id}${f.op ? this.late(f.op) : ""}{${[...parts.map(([s, a]) => `${s}=${a.key}`), ...envs.map((vars) => vars.map(show).join(","))].join(";")}}(${rs.map((r) => r.key).join(" ")}${closed ? ";" : ""})`,
        make: (take) => {
          const recv2 = rs.map((r) => r.make(take));
          let g = f;
          for (const [s, a] of parts) g = { ...g, [s]: a.make(take) };
          if (f.env) {
            const made = envs.map((vars, i) => ({ vars: new Map(vars.map(([n, b, a]) => [n, a ? { ...b, d: a.make(take) } : b])), parent: null, fields: i > 0 }));
            made.forEach((e, i) => (e.parent = made[i + 1] || null));
            g = { ...g, env: made[0] };
          }
          return { f: g, recv: recv2, closed };
        },
      };
    });
    return { key: stages.map((s) => s.key).join(" "), make: (take) => ({ d: "fn", stages: stages.map((s) => s.make(take)) }) };
  }

  // -------------------------------------------------------------------------
  // 根の行：値の段の答え（showValue）と同じ字面を、1行ずつ書く。
  // -------------------------------------------------------------------------
  rowSpec(row, i, at) {
    const key = `row${i}`;
    if (!this.specs.has(key)) {
      const line = this.lineOf(row);
      this.specs.set(key, {
        key, id: this.specs.size, name: `row${i + 1}`, line, at, root: true, ret: NEVER, mv: false, append: false, round: -1,
        build: () => {
          const facts = new Facts();
          const end = (f) => this.say("\n", f, (g) => one(g));
          const e = this.settle(this.row(row, null, "eval", facts, line), facts);
          return { args: [], body: this.bind(e, facts, (d, f) => this.show(d, true, f, end), (f) => this.say("!_\n", f, (g) => one(g))) };
        },
      });
    }
    return this.specs.get(key);
  }
  put(what, args, facts, K) {
    return mkBind([], { n: "ext", name: `sign_put_${what}`, args, t: ONE, mv: false }, K(facts), null, this.line);
  }
  /** 決まった字面を書く（文字の幅に依らない UTF-8）。 */
  say(s, facts, K) {
    const bytes = [...Buffer.from(s, "utf8")];
    const { label } = this.place(bytes.map((b) => ({ c: "g", size: 1, v: BigInt(b) })), 1);
    return this.put("text", [L(label), L(label, bytes.length)], facts, K);
  }
  show(d, top, facts, K) {
    if (d.d === "fn") return this.say(`関数(${d.stages.map((s) => s.f.name).join(" ")})`, facts, K);
    const seq = (parts, open, shut) => {
      const go = (i, f) => (i === parts.length ? (top ? K(f) : this.say(shut, f, K)) : (i ? (g, k) => this.say(" ", g, k) : (g, k) => k(g))(f, (g) => parts[i](g, (h) => go(i + 1, h))));
      return top ? go(0, facts) : this.say(open, facts, (f) => go(0, f));
    };
    switch (d.t.k) {
      case "one":
        return this.say("_", facts, K);
      case "int":
      case "uint":
      case "addr":
      case "float":
      case "char":
        return this.put(d.t.k, d.p, facts, K);
      case "tup":
        return seq(this.fields(d).map((x) => (f, k) => this.show(x, false, f, k)), "[", "]");
      case "struct":
        return seq(this.fields(d).map((x, i) => (f, k) => {
          if (d.t.names[i] === null) return this.show(x, false, f, k);
          return this.say(`${d.t.names[i]}:`, f, (g) => {
            if (x.d === "fn" || (x.t.k !== "opt" && x.t.k !== "void")) return this.show(x, false, g, k);
            return this.bind(this.bind(this.cell(x, g), g, (v, h) => this.show(v, false, h, one), (h) => this.say("!_", h, one)), g, (_, h) => k(h), nothing);
          });
        }), "[", "]");
      case "ref":
        return this.say(`$${d.t.name}`, facts, K);
      case "range":
        if (!d.t.closed) {
          // 終わりの無い範囲は、書いた形のまま。
          const { start, by } = this.parts(d);
          return (top ? (f, k) => k(f) : (f, k) => this.say("[", f, k))(facts, (f) => this.show(start, false, f, (g) => this.say(` ~${d.t.op} `, g, (h) => this.show(by, false, h, (m) => (top ? K(m) : this.say("]", m, K))))));
        }
      // falls through
      case "list": {
        const text = sizeOf(CHAR) === 1 ? "text" : "wide";
        if (isText(d.t)) return top ? this.put(text, d.p, facts, K) : this.say("`", facts, (f) => this.put(text, d.p, f, (g) => this.say("`", g, K)));
        const each = this.loop("show", 1, (el, [xs], f) => el.each(xs, f, (x, rest, g) => el.show(x, false, g, (h) => rest(h, (r, m) => el.say(" ", m, (o) => el.call(each, [r], o)), (m) => one(m)))));
        const go = (f) => this.bind(this.call(each, [d], f), f, (_, g) => (top ? K(g) : this.say("]", g, K)), nothing);
        // 数1つの行は、その数と同じ物なので、同じ字面で書く（`m 5` の最後の行は `5`）。
        if (!top && isPoint(d.t.el)) {
          const inner = this.loop("item", 1, (el, [xs], f) => el.bind(el.length(xs, f), f, (n, g) => el.compare("=", n, value(INT, [I(1)]), g, (h) => el.call(each, [xs], h), (h) => el.say("[", h, (m) => el.bind(el.call(each, [xs], m), m, (_, o) => el.say("]", o, one), nothing))), nothing));
          return this.bind(this.call(inner, [d], facts), facts, (_, g) => K(g), (g) => this.say("!_", g, K));
        }
        // 空の器は、値の段では `!_`。
        return this.bind(this.leaf(d, facts), facts, (_, g) => (top ? go(g) : this.say("[", g, go)), (g) => this.say("!_", g, K));
      }
      default:
        throw new NotYet(`${showType(d.t)} を書く形`, this.line);
    }
  }
}
Object.assign(Elaborator.prototype, numbers, vessels);
