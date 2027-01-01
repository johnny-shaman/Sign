/**
 * 足し上げの再帰を、輪にする。
 *
 * `x + (f xs)` は、f から戻ってから足すので末尾でない。先に x を足し込んでから f へ進めば、戻る所が要らなくなる。違いが出るのは溢れだけである：
 * Sign の溢れは `!_` で、`x + !_` は x なので、どの続き（後ろからの和）が溢れたかで答えが変わる。そこで、
 *
 *   前からの和が、いつも ±2^62 の中に在れば、後ろからの和（＝全体 − 前からの和）はどれも Int に収まる。だから2つの答えは同じ。
 *   足す物が全部 0 以上と分かっているなら、後ろからの和は全体を超えないので、全体が溢れていないことだけでよい。
 *
 * 外れたら、呼ばれた時の引数（pins、スタックに積んである）で、書いたとおりの再帰（exact）をやり直す。値を書き換えない関数なら、やり直しても同じ答え。
 * 構造体を書き換えうる関数（stirs）は、2度書くことになるので、輪にしない。
 * 掛け算も同じ：0 が1つでも在れば、どこで溢れても答えは 0。無ければ、後ろからの積の大きさは全体を超えない。
 * ただ、大きさ 2^63 は負の側にだけ在るので（全体が MIN、後ろからの積が +2^63）、全体も見てから答える。
 *
 * プレフィックスの無い数は浮動小数点で、足す物が全部、整数と分かっている時だけ輪にする。和を整数で持って、
 *
 *   前からの和が、いつも ±2^52 の中に在れば、後ろからの和はどれも ±2^53 に収まるので、浮動小数点で足しても丸めは起きない。だから2つの答えは同じ。
 *   足す物が全部 0 以上なら、全体が 2^53 を超えないことだけでよい。掛け算は、全体が 0 でなくて ±2^53 に収まる時。
 */
import { INT, FLOAT, WHOLE, INT_MAX, FULL, arithRange, hasList, isReal } from "./types.js";
import { V, Facts, fresh, sameAtom, val, bind, walk, ends } from "./core.js";

const HALF = { lo: -(1n << 62n), hi: (1n << 62n) - 1n, nz: false };
const POS = { lo: 0n, hi: INT_MAX, nz: false };
const NAME = { "+": "add", "*": "mul" };
const INNER = { lo: -WHOLE / 2n, hi: WHOLE / 2n - 1n, nz: false };
const EXACT = { lo: -WHOLE, hi: WHOLE - 1n, nz: false };
const within = (r, all) => r.lo >= all.lo && r.hi <= all.hi;

/** 浮動小数点の数が、整数から来たと分かれば、その整数 { at, r, x }（x は、字面でない時に写す前の席）。 */
function wholeAt(at, from) {
  if (at.a === "f") return Number.isInteger(at.v) && Math.abs(at.v) <= 2 ** 53 ? { at: { a: "i", v: BigInt(at.v) }, r: { lo: BigInt(at.v), hi: BigInt(at.v), nz: at.v !== 0 } } : null;
  return at.a === "v" ? from.get(at.p) || null : null;
}
/** 終わりの節の値が、整数から来たと分かれば、その整数。 */
function wholeOf(n, from) {
  if (n.n === "prim" && n.op === "i2f" && n.ra) return { at: n.args[0], r: n.ra };
  if (n.n === "bind" && n.e.n === "prim" && n.e.op === "i2f" && !n.a) return wholeOf(n.k, learn(n, from));
  return n.n === "val" && !n.me && n.d.p.length === 1 ? wholeAt(n.d.p[0], from) : null;
}
/** 節 n までの道で、整数から写した浮動小数点の席を覚える。 */
const learn = (n, from) => (n.e.n === "prim" && n.e.op === "i2f" && n.e.ra ? new Map([...from, [n.x[0], { at: n.e.args[0], r: n.e.ra }]]) : from);
/** 呼んでから、足す物を写して足す形（`x = f args; y = i2f t; y + x`）も、写してから呼ぶ形も、{ args, t, r }。 */
function floatStep(n, s, op, from) {
  if (n.n !== "bind" || n.e.n !== "call" || n.e.spec !== s || n.x.length !== 1) return null;
  let { k } = n;
  while (k.n === "bind" && k.e.n === "prim" && k.e.op === "i2f" && !k.a) (from = learn(k, from)), (k = k.k);
  if (k.n !== "prim" || k.op !== `f${NAME[op]}`) return null;
  const i = k.args.findIndex((at) => at.a === "v" && at.p === n.x[0]);
  const t = i < 0 ? null : k.args[1 - i];
  const w = t && !(t.a === "v" && t.p === n.x[0]) ? wholeAt(t, from) : null;
  if (!w) return null;
  if (n.e.mv && !(n.a && same(wholeOf(n.a, from), w))) return null;
  return { args: n.e.args, t: w.at, r: w.r, line: n.line };
}
/** 整数のまま 1 を足し引きする形（`x = f args; y = x + 1; 端で止める`）。 */
function countStep(n, s, op) {
  if (op !== "+" || n.n !== "bind" || n.e.n !== "call" || n.e.spec !== s || n.x.length !== 1) return null;
  const { k, a } = n;
  if (k.n !== "bind" || k.a || k.e.op !== "add" || k.k.op !== "clip" || k.k.args[0].p !== k.x[0]) return null;
  const t = k.e.args.find((at) => at.a === "i");
  if (!t || !k.e.args.some((at) => at.a === "v" && at.p === n.x[0])) return null;
  if (n.e.mv && !(a && a.n === "val" && !a.me && a.d.p.length === 1 && sameAtom(a.d.p[0], t))) return null;
  return { args: n.e.args, t, r: { lo: t.v, hi: t.v, nz: t.v !== 0n }, line: n.line };
}
const same = (a, b) => !!a && sameAtom(a.at, b.at);

/** `t + (f args)` の形の節なら { args, t, r }（t の区間）。 */
function step(n, s, op, from) {
  if (isReal()) return s.ret.k === "float" ? floatStep(n, s, op, from) : countStep(n, s, op);
  if (n.n !== "bind" || n.e.n !== "call" || n.e.spec !== s || n.x.length !== 1) return null;
  const { k, a } = n;
  if (k.n !== "prim" || k.op !== NAME[op]) return null;
  const i = k.args.findIndex((at) => at.a === "v" && at.p === n.x[0]);
  const t = k.args[1 - i];
  if (i < 0 || (t.a === "v" && t.p === n.x[0])) return null;
  if (n.e.mv && !(a && a.n === "val" && !a.me && a.d.p.length === 1 && sameAtom(a.d.p[0], t))) return null;
  return { args: n.e.args, t, r: i ? k.ra : k.rb, line: n.line };
}

/** 輪は、いまの引数と、足した分と、呼ばれた時の引数を、いちどきに持つ。その分のレジスタが的に在るか。 */
function fits(s, T) {
  const n = { g: 0, x: 0 };
  for (const p of s.args) n[p.c === "x" ? "x" : "g"]++;
  return n.g + 1 <= T.args.g.length && 2 * n.g + 1 <= T.pool.g.length && 2 * n.x <= T.pool.x.length;
}

export function accumulate(program, T) {
  for (const s of [...program.live]) {
    for (const op of ["+", "*"]) {
      if ((s.ret.k !== "int" && s.ret.k !== "float") || (s.ret.k === "float" && !isReal()) || s.global || s.root || !s.args.length || !fits(s, T) || !plain(s) || stirs(s)) continue;
      let steps = 0;
      let calm = true; // 足す物も底の値も、全部 0 以上
      let sound = true; // 底の値が、全部、整数と分かる
      const scan = (n, from) => {
        const m = step(n, s, op, from);
        if (m) {
          steps++;
          calm &&= m.r.lo >= 0n;
        } else if (n.n === "bind" && !(n.e.op === "i2f" && !n.a && wholeOf(n, from))) {
          scan(n.k, learn(n, from));
          if (n.a) scan(n.a, from);
        } else if (s.ret.k === "float" && n.n !== "void" && !ends(n) && !(n.n === "call" && n.spec === s)) {
          const w = wholeOf(n, from);
          sound &&= !!w;
          calm &&= !!w && w.r.lo >= 0n;
        } else if (n.n !== "void" && !ends(n) && !(n.n === "call" && n.spec === s)) calm &&= rangeAt(n).lo >= 0n;
      };
      scan(s.body, new Map());
      if (!steps || !sound) continue;
      rewrite(program, s, op, calm);
      break;
    }
  }
}
const rangeAt = (n) => {
  const r = n.n === "val" ? (n.facts || new Facts()).get(n.d.p[0]) : n.n === "prim" && n.r ? n.r : FULL;
  return isReal() ? { lo: r.lo < -WHOLE ? -WHOLE : r.lo, hi: r.hi > WHOLE ? WHOLE : r.hi, nz: r.nz } : r;
};

/** 器を作らない関数だけ（作った器を持ったまま輪へ跳べない）。 */
function plain(s) {
  let ok = true;
  walk(s.body, (n) => (ok &&= n.n !== "build" && !(n.n === "call" && hasList(n.spec.ret))));
  return ok;
}

/** 走らせると、構造体を書き換えうるか。 */
function stirs(s, seen = new Set()) {
  if (seen.has(s)) return false;
  seen.add(s);
  let r = false;
  walk(s.body, (n) => (r ||= n.n === "store" || (n.n === "call" && stirs(n.spec, seen))));
  return r;
}

function rewrite(program, s, op, calm) {
  const base = { ...s, args: s.args, body: s.body };
  const exact = { ...base, id: program.count++, name: `${s.name}.exact`, cold: true };
  exact.body = retarget(s.body, s, exact);
  const [acc] = fresh(INT).x;
  const pins = fresh({ k: "tup", ts: s.args.map((p) => (p.c === "x" ? { k: "float" } : INT)) }).x;
  const go = { ...base, id: program.count++, name: `${s.name}.go`, args: [...s.args, acc], pins };
  const real = isReal();
  const held = calm && op === "+" ? POS : op !== "+" ? FULL : real ? INNER : HALF;
  const again = (from) => ({ n: "call", spec: exact, args: from.map(V), t: s.ret, mv: s.mv });
  // 和が収まっていれば続ける。外れたら、書いたとおりにやり直す。
  const half = (at, r, from, k, c, all) => (within(r, all) ? k : bind([], { n: "cmp", op: "=", args: [at, at], c, t: { k: "void" }, mv: true }, k, again(from)));
  const check = (at, r, from, k) => (calm ? k : half(at, r, from, k, real ? "52" : "half", real ? INNER : HALF));
  const add = (at, r, from, K) => {
    const { r: sum, ov } = arithRange(op, held, r);
    const { x } = fresh(INT);
    const e = { n: "prim", op: NAME[op], args: [V(acc), at], t: INT, mv: ov, r: sum, ra: held, rb: r };
    return bind(x, e, K(V(x[0]), sum), ov ? again(from) : null);
  };
  const jump = (args, at, from) => ({ n: "call", spec: go, args: [...args, at], pins: from.map(V), t: s.ret, mv: s.mv });
  const answer = (at) => {
    if (s.ret.k === "int") return val({ d: "val", t: INT, p: [at] }, new Facts());
    const { x } = fresh(FLOAT);
    return bind(x, { n: "prim", op: "i2f", args: [at], t: FLOAT, mv: false }, val({ d: "val", t: FLOAT, p: [V(x[0])] }, new Facts()));
  };
  const some = (at, k) => (op === "+" ? k : bind([], { n: "cmp", op: "!=", args: [at, { a: "i", v: 0n }], c: "g", t: { k: "void" }, mv: true }, k, again(pins)));
  const total = (at, r) => (real ? half(at, r, pins, some(at, answer(at)), "53", EXACT) : check(at, r, pins, answer(at)));
  const going = op === "+" ? check : (at, r, from, k) => k;

  // 輪に入る前：初めて足し上げに来た所で、足す物を持って輪へ跳ぶ。
  const first = (n, from) => {
    const m = step(n, s, op, from);
    if (m) return going(m.t, m.r, s.args, jump(m.args, m.t, s.args));
    return n.n === "bind" && !(real && wholeOf(n, from)) ? bind(n.x, n.e, first(n.k, learn(n, from)), n.a && first(n.a, from), n.line) : n;
  };
  const loop = (n, from) => {
    const m = step(n, s, op, from);
    if (m) return add(m.t, m.r, pins, (at, r) => going(at, r, pins, jump(m.args, at, pins)));
    if (n.n === "bind" && !(s.ret.k === "float" && wholeOf(n, from))) return bind(n.x, n.e, loop(n.k, learn(n, from)), n.a && loop(n.a, from), n.line);
    if (n.n === "void") return real ? total(V(acc), held) : answer(V(acc));
    if (ends(n)) return n;
    if (n.n === "call" && n.spec === s) return jump(n.args, V(acc), pins);
    if (s.ret.k === "float") return ((w) => add(w.at, w.r, pins, total))(wholeOf(n, from));
    if (n.n === "val") return add(n.d.p[0], rangeAt(n), pins, total);
    const { x } = fresh(INT);
    return bind(x, n, add(V(x[0]), rangeAt(n), pins, total), n.mv ? answer(V(acc)) : null, n.line);
  };
  go.body = loop(s.body, new Map());
  s.body = first(s.body, new Map());
  program.live.push(go, exact);
}

function retarget(n, from, to) {
  if (n.n === "call") return n.spec === from ? { ...n, spec: to, fv: undefined } : n;
  if (n.n === "bind") return { ...n, e: retarget(n.e, from, to), k: retarget(n.k, from, to), a: n.a && retarget(n.a, from, to), fv: undefined };
  return n;
}
