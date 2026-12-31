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
 */
import { INT, INT_MAX, FULL, arithRange, hasList } from "./types.js";
import { V, Facts, fresh, sameAtom, val, bind, walk, ends } from "./core.js";

const HALF = { lo: -(1n << 62n), hi: (1n << 62n) - 1n, nz: false };
const POS = { lo: 0n, hi: INT_MAX, nz: false };
const NAME = { "+": "add", "*": "mul" };

/** `t + (f args)` の形の節なら { args, t, r }（t の区間）。 */
function step(n, s, op) {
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
      if (s.ret.k !== "int" || s.global || s.root || !s.args.length || !fits(s, T) || !plain(s) || stirs(s)) continue;
      let steps = 0;
      let calm = true; // 足す物も底の値も、全部 0 以上
      const scan = (n) => {
        const m = step(n, s, op);
        if (m) {
          steps++;
          calm &&= m.r.lo >= 0n;
        } else if (n.n === "bind") {
          scan(n.k);
          if (n.a) scan(n.a);
        } else if (n.n !== "void" && !ends(n) && !(n.n === "call" && n.spec === s)) calm &&= rangeAt(n).lo >= 0n;
      };
      scan(s.body);
      if (!steps) continue;
      rewrite(program, s, op, calm);
      break;
    }
  }
}
const rangeAt = (n) => (n.n === "val" ? (n.facts || new Facts()).get(n.d.p[0]) : n.n === "prim" && n.r ? n.r : FULL);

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
  const held = calm ? POS : op === "+" ? HALF : FULL;
  const again = (from) => ({ n: "call", spec: exact, args: from.map(V), t: s.ret, mv: s.mv });
  // 和が収まっていれば続ける。外れたら、書いたとおりにやり直す。
  const check = (at, r, from, k) => (calm || (r.lo >= HALF.lo && r.hi <= HALF.hi) ? k : bind([], { n: "cmp", op: "=", args: [at, at], c: "half", t: { k: "void" }, mv: true }, k, again(from)));
  const add = (at, r, from, K) => {
    const { r: sum, ov } = arithRange(op, held, r);
    const { x } = fresh(INT);
    const e = { n: "prim", op: NAME[op], args: [V(acc), at], t: INT, mv: ov, r: sum, ra: held, rb: r };
    return bind(x, e, K(V(x[0]), sum), ov ? again(from) : null);
  };
  const jump = (args, at, from) => ({ n: "call", spec: go, args: [...args, at], pins: from.map(V), t: s.ret, mv: s.mv });
  const answer = (at) => val({ d: "val", t: INT, p: [at] }, new Facts());
  const total = (at, r) => check(at, r, pins, answer(at));
  const going = op === "+" ? check : (at, r, from, k) => k;

  // 輪に入る前：初めて足し上げに来た所で、足す物を持って輪へ跳ぶ。
  const first = (n) => {
    const m = step(n, s, op);
    if (m) return going(m.t, m.r, s.args, jump(m.args, m.t, s.args));
    return n.n === "bind" ? bind(n.x, n.e, first(n.k), n.a && first(n.a), n.line) : n;
  };
  const loop = (n) => {
    const m = step(n, s, op);
    if (m) return add(m.t, m.r, pins, (at, r) => going(at, r, pins, jump(m.args, at, pins)));
    if (n.n === "bind") return bind(n.x, n.e, loop(n.k), n.a && loop(n.a), n.line);
    if (n.n === "void") return answer(V(acc));
    if (ends(n)) return n;
    if (n.n === "call" && n.spec === s) return jump(n.args, V(acc), pins);
    if (n.n === "val") return add(n.d.p[0], rangeAt(n), pins, total);
    const { x } = fresh(INT);
    return bind(x, n, add(V(x[0]), rangeAt(n), pins, total), n.mv ? answer(V(acc)) : null, n.line);
  };
  go.body = loop(s.body);
  s.body = first(s.body);
  program.live.push(go, exact);
}

function retarget(n, from, to) {
  if (n.n === "call") return n.spec === from ? { ...n, spec: to, fv: undefined } : n;
  if (n.n === "bind") return { ...n, e: retarget(n.e, from, to), k: retarget(n.k, from, to), a: n.a && retarget(n.a, from, to), fv: undefined };
  return n;
}
