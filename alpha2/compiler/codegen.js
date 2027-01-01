/**
 * 型の付いた木 → ASM の字面。命令の綴りは的（x64.js・aarch64.js）が持ち、ここは席の置き場だけを持つ。
 *
 * - 値は素のままレジスタに置く。型も印も「在る」の語も置かない。
 * - 呼び出しをまたいで要る値だけを、呼ぶ前にスタックへ積む。積んだ数は道ごとに分かっているので、降ろす数はいつも合う。守るレジスタの取り決めは無い。
 * - 無いことは道の行き先。関数から返る時だけ、溢れの旗（x64 は OF、AArch64 は V）で伝える。呼んだ所は次の1命令で分かれる。
 *   溢れない足し算の後は旗がもう立っていないので、返す所の命令はふつう増えない。
 * - 返り番地をレジスタに受ける的（AArch64）では、それも呼び出しをまたぐ値の1つとして扱う（link）。葉の道は積まずに返る。
 * - 末尾の呼び出しは全部ジャンプ。自分への末尾の呼び出しは、頭へ戻るループになる。
 * - 器は器のスタック（x64 は r15、AArch64 は x28 が端）に前から置く。器を返す関数は、答えを端に続けて置くだけなので、`[n ~(build (n - 1))]` の
 *   ような末尾の撒きもジャンプになる。器は、最後に使った所で端を元へ戻す（囲い Region）。ループの1回で作った器は、その回で返る。
 * - 答えの頭に撒く器が、いちばん下に作った器そのものなら（`f : s x ? [x~ ~(g s x)]` を `f s (h s)` と呼ぶ形）、写さずに、その後ろへ続けて置く（Region.grow）。
 *   呼ぶ先がその形なら、器ごと渡して末尾のまま跳ぶ（owned）。
 * - 器の要素になる器は、別の積み場（arena）へ移してから番地を置く。だから器のスタックの上の物を下へ詰めても、要素の指す先は動かない。
 */
import { NotYet, INT, words, sizeOf, layout, sameType, hasList, showType } from "./types.js";
import { placeOf, whereText } from "../javascript/files.js";
import { fv, V, val, nothing, fresh, leaves, walk, isNew, ends, sameAtom } from "./core.js";

/** 置いてある字面のバイト列（どちらの的もリトルエンディアン）。 */
export function bytesOf(cells) {
  const out = [];
  for (const c of cells) {
    if (c.size === 1) out.push(Buffer.from([Number(c.v)]));
    else if (c.size === 4) {
      const b = Buffer.alloc(4);
      b.writeUInt32LE(Number(c.v));
      out.push(b);
    } else {
      const b = Buffer.alloc(8);
      if (c.c === "x") b.writeDoubleLE(c.v);
      else b.writeBigInt64LE(c.v);
      out.push(b);
    }
  }
  return Buffer.concat(out);
}

/** 符号付き 64 bit を字面 d で割るための、掛ける数と桁ずらし（Hacker's Delight 10-1 の求め方を、BigInt でそのまま）。 */
export function magic(d) {
  const ad = d < 0n ? -d : d;
  const two63 = 1n << 63n;
  const t = two63 + (d < 0n ? 1n : 0n);
  const anc = t - 1n - (t % ad);
  let p = 63n;
  for (;;) {
    p++;
    const delta = ad - ((1n << p) % ad);
    if (1n << p > anc * delta) {
      const m = ((1n << p) + delta) / ad;
      return { m: BigInt.asIntN(64, d < 0n ? -m : m), sh: Number(p - 64n) };
    }
  }
}

const NOTICE = {
  "zero-division": "0 で割ったので `!_` です",
  "int-overflow": "Int（64 bit）に入らないので `!_` です",
  "no-operation": "当たる演算が無いので `!_` です",
  "address-cross-kind": "場所の生まれた種類と違う値なので、何も書かずに `!_` です",
  "address-layer4": "番地（`0x…`）を書けるのは、option.ms の layer が 0〜3 の機械だけなので `!_` です",
  "field-key-not-string": "構造体の欄の鍵が文字列でないので `!_` です",
  "spread-write": "撒いて（`~`）受け取った器の、元の場所に書きました",
};
/** 危険のある事の知らせ。 */
const WARN = new Set(["address-cross-kind", "address-layer4", "field-key-not-string", "spread-write"]);
/** information の文（理由の名前の後ろに、名前が付くことがある）。 */
const noticeText = (why) => NOTICE[why] || `まだ引けない定義の名前 ${why.split(" ")[1]} を引いたので、この行の答えは \`!_\` です`;

const union = (...ss) => {
  const s = new Set();
  for (const x of ss) for (const y of x) s.add(y);
  return s;
};
const minus = (s, ps) => {
  const r = new Set(s);
  for (const p of ps) r.delete(p.id);
  return r;
};

class State {
  constructor(loc = new Map(), slots = []) {
    this.loc = loc; // 席の id → { p, r: レジスタ | null, s: 段 | null }
    this.slots = slots; // 積んだ段 → 席の id | null
  }
  clone() {
    return new State(new Map([...this.loc].map(([k, l]) => [k, { ...l }])), [...this.slots]);
  }
  get frame() {
    return this.slots.length;
  }
}

/** e の中（末尾も含む）に、レジスタを全部使ってしまう所（呼び出し・外の呼び出し・器の写し）があるか。 */
const callCache = new WeakMap();
function calls(n) {
  if (!n) return false;
  if (callCache.has(n)) return callCache.get(n);
  let r = false;
  if (n.n === "call" || n.n === "ext") r = true;
  else if (n.n === "bind") r = calls(n.e) || calls(n.k) || calls(n.a);
  else if (n.n === "build") r = n.items.some((it) => it.e && copies(it.e));
  callCache.set(n, r);
  return r;
}
/** 端に置く式として出す時に、レジスタを使ってしまうか（答えの器を写す所も、ランタイムの呼び出しになる）。 */
function copies(n) {
  let r = calls(n);
  leaves(n, (m) => (r ||= m.n === "val" && m.t.k === "list" && !brief(m.d)));
  return r;
}
/** 字面のまま端に書ける、短い置いてある器か。 */
const brief = ({ p: [p, e] }) => p.a === "l" && e.a === "l" && e.off - p.off <= 32;
const weight = (n) => (n && !(n.n === "call" && n.spec.cold) && !(n.n === "bind" && n.e.n === "note") ? (calls(n) ? 1000 : 0) + (n.n === "bind" ? 1 + weight(n.k) + weight(n.a) : n.n === "void" || ends(n) ? 0 : 1) : 0);
const DIV = new Set(["div", "mod", "udiv", "umod"]);
/** 節のどこかに割り算があるか（x64 は rax と rdx を使う）。 */
const divCache = new WeakMap();
function divides(n) {
  if (!n || typeof n !== "object") return false;
  if (divCache.has(n)) return divCache.get(n);
  let r = false;
  if (n.n === "prim") r = DIV.has(n.op);
  else if (n.n === "bind") r = divides(n.e) || divides(n.k) || divides(n.a);
  else if (n.n === "build") r = n.items.some((it) => divides(it.e));
  divCache.set(n, r);
  return r;
}
/** 器の答えを、番地の組でなく「端に置いた物」として作る節か。 */
function places(n) {
  let r = false;
  leaves(n, (m) => (r ||= m.n === "build" || (m.n === "val" && m.t.k !== "list") || (m.n === "call" && (m.spec.append || (m.t.k !== "list" && m.t.k !== "never")))));
  return r;
}

export class Generator {
  constructor(target, program) {
    this.T = target;
    this.P = program;
    this.lines = [];
    this.labels = 0;
    this.floats = new Map();
    this.stops = new Map();
    this.arenas = new Set();
    this.nested = program.nested;
    this.quads = new Map();
    this.areaWords = 0;
    this.handed = new Map(); // 器ごと受け取る形の関数（owned）
    this.narrow = [...program.data.values()].some((d) => d.cells.some((c) => c.size < 8));
  }

  // -------------------------------------------------------------------------
  // 全体
  // -------------------------------------------------------------------------
  text() {
    const { P, T } = this;
    this.flags();
    this.leavers();
    for (const s of P.live) this.func(s);
    for (const s of this.handed.values()) this.func(s);
    const body = this.lines;
    this.lines = [];
    T.entry(this, P.sequence);
    const main = this.lines;
    this.lines = [];
    this.data(P.globals);
    return [...T.head(P), ...main, ...body, ...this.lines].join("\n") + "\n";
  }
  // 置いてある字面と、値の定義の置き場。
  data(globals) {
    this.put("\t.section .rodata", true);
    for (const d of this.P.data.values()) {
      const b = bytesOf(d.cells);
      // 幅の違う字面が並ぶので、要素の幅に揃える（AArch64 の `ldr w0, [x16, :lo12:…]` は、揃っていない番地を書けない）。
      const wide = Math.max(...d.cells.map((c) => c.size || 0));
      if (wide > 1) this.put(`\t.p2align ${Math.log2(wide)}`, true);
      this.mark(d.label);
      for (let i = 0; i < b.length; i += 16) this.put(`.byte ${[...b.subarray(i, i + 16)].join(", ")}`);
    }
    if (this.floats.size || this.quads.size) this.put("\t.p2align 3", true);
    for (const [v, l] of this.quads) {
      this.mark(l);
      this.put(`.quad ${v}`);
    }
    for (const [key, f] of this.floats) {
      this.mark(f.label);
      this.put(`.quad 0x${Buffer.from(key, "hex").readBigUInt64LE(0).toString(16)}   ${this.T.comment} ${f.v}`);
    }
    // information の文。番号 → 頭と終わりの番地。
    const notes = [...this.P.notes.values()];
    notes.forEach((n) => {
      this.mark(`i${n.id}`);
      this.put(`.byte ${[...Buffer.from(`${WARN.has(n.why) ? "warning" : "information"}: ${noticeText(n.why)}（${whereText(n.line, this.P.files)}）\n`, "utf8")].join(", ")}`);
      this.mark(`i${n.id}.end`);
    });
    this.put("\t.p2align 3", true);
    this.put("\t.globl sign_note_text, sign_notes, sign_notes_end", true);
    this.mark("sign_note_text");
    for (const n of notes) this.put(`.quad i${n.id}, i${n.id}.end`);
    for (const [why, l] of this.stops) {
      this.mark(l);
      this.put(`.byte ${[...Buffer.from(why, "utf8")].join(", ")}`);
      this.mark(`${l}.end`);
    }
    this.put("\t.bss", true);
    this.put("\t.p2align 3", true);
    for (const s of globals) {
      this.mark(`g${s.id}`);
      this.put(`.zero ${8 * (words(s.ret).length + 1)}`);
    }
    this.area();
  }
  area() {
    this.mark("sign_notes");
    this.put(`.zero ${Math.max(1, this.P.notes.size)}`);
    this.mark("sign_notes_end");
    this.put("\t.p2align 3", true);
    this.mark("sign_area");
    if (this.areaWords) this.put(`.zero ${8 * this.areaWords}`);
  }
  name(s) {
    return `${s.name.replace(/[^A-Za-z0-9_.]/g, "_").replace(/^([0-9])/, "_$1")}.${s.id}`;
  }
  // 器を残して返る関数（Generator.leaves）。
  leavers() {
    for (let more = true; more; ) {
      more = false;
      for (const s of this.P.live) if (!s.leaves && !s.append && this.leaves(s.body)) s.leaves = more = true;
    }
  }
  // 「無い」を旗で返す関数。無いことの無い関数でも、旗を見る関数の末尾から呼ばれるなら、旗を下ろして返す。
  flags() {
    const live = this.P.live;
    for (const s of live) s.flag = s.mv && s.ret.k !== "list";
    for (let more = true; more; ) {
      more = false;
      for (const s of live) {
        if (!s.flag) continue;
        walk(s.body, (n, tail) => {
          if (tail && n.n === "call" && this.sameReturn(n.spec, s) && !n.spec.flag) n.spec.flag = more = true;
        });
      }
    }
  }
  sameReturn(from, to) {
    return !!from.append === !!to.append && sameType(from.ret, to.ret);
  }

  // -------------------------------------------------------------------------
  // 関数1つ
  // -------------------------------------------------------------------------
  func(s) {
    const { T } = this;
    this.spec = s;
    this.queue = [];
    this.retry = new Map();
    this.notes = new Map();
    this.start = this.lines.length;
    const { index, line } = placeOf(s.line || 0, this.P.files);
    const src = s.line ? (this.P.texts[index][line - 1] || "").trim() : "";
    this.put(`${T.comment} ${s.name}${src ? `   ${line}: ${src}` : ""}   →  ${showType(s.ret)}${s.mv ? " か !_" : ""}`, true);
    T.funcHead(this, this.name(s));
    let loops = false;
    walk(s.body, (n, tail) => (loops ||= tail && n.n === "call" && n.spec === s));
    if (this.argRegs(s.args.map((p) => p.c)).some((r) => typeof r === "number")) loops = false;
    this.head = this.name(s);
    this.from = new Map(); // 席の id → その席の指す器を持つ囲いの目印の id
    const st = new State();
    let live = new Set();
    let C = new Return(this, s);
    this.link = null;
    if (T.link) {
      [this.link] = fresh(INT).x;
      live = this.linked();
      st.loc.set(this.link.id, { p: this.link, r: T.link, s: null });
      // 回る関数が中で呼ぶなら、返り番地は輪の外で1度だけ積む。
      let inner = false;
      walk(s.body, (n, tail) => (inner ||= !tail && (n.n === "call" || n.n === "ext")));
      if (loops && inner && !s.pins) {
        this.spill(st, live);
        st.loc.get(this.link.id).r = null;
      }
    }
    // 足し上げの輪は、返り番地と、呼ばれた時の引数を、もう積んだ所から始まる。
    if (s.pins) {
      const held = [...(this.link ? [this.link] : []), ...s.pins];
      held.forEach((p, i) => st.loc.set(p.id, { p, r: null, s: i }));
      st.slots.push(...held.map((p) => p.id));
      live = union(live, s.pins.map((p) => p.id));
    }
    // 口がレジスタに入り切らない関数は、いつも頭から入り直す（溢れた口は、ランタイムの置き場で渡して、入口でスタックへ積む）。
    const regs = this.argRegs(s.args.map((p) => p.c));
    const wide = regs.some((r) => typeof r === "number");
    if (wide) loops = false;
    s.moving = loops ? this.movingVessel(s) : null;
    if (s.moving !== null) {
      const [mark] = fresh(INT).x;
      T.pushTop(this, mark, st);
      C = new Region(this, C, mark, "top", live, true);
      live = union(live, [mark.id]);
      const from = new Set([mark.id]);
      this.from.set(s.args[s.moving].id, from).set(s.args[s.moving + 1].id, from);
    }
    // 器ごと受け取る形：口の器は、答えを置く所に在り、その終わりが端。
    if (s.own !== undefined) {
      const x = s.args.slice(s.own, s.own + 2);
      C = new Region(this, C, x[0], "top", live);
      C.vessel = x;
      live = union(live, [x[0].id]);
      for (const p of x) this.from.set(p.id, new Set([x[0].id]));
    }
    this.base = st.frame;
    regs.forEach((r, i) => typeof r === "string" && st.loc.set(s.args[i].id, { p: s.args[i], r, s: null }));
    this.fromArea(s.args, regs, st);
    if (loops) {
      this.head = this.label();
      let calls = false;
      walk(s.body, (n, tail) => (calls ||= (n.n === "call" && !tail) || n.n === "ext"));
      T.loopHead(this, this.head, !calls);
    }
    this.gen(s.body, live, C, st);
    while (this.queue.length) this.queue.shift()();
    this.tidy();
  }
  // 自分への末尾の呼び出しが、いつも同じ1つの口にだけ新しい器を渡すか（`it (k - 1) (map xs)` の形）。ほかの器の口は素通しの時だけ。
  // そうなら、回るたびに新しい器を同じ所へ詰めて、頭へ跳べる（前の回の器はもう誰も見ない）。
  movingVessel(s) {
    if (s.append) return null;
    const moved = new Set();
    let made = false;
    walk(s.body, (n, tail) => {
      if (!tail || n.n !== "call" || n.spec !== s) return;
      s.args.forEach((p, i) => {
        if (!p.vessel) return;
        if (n.args[i].a !== "v" || n.args[i].p !== p) moved.add(p.vessel === "plain" ? i - (i > 0 && s.args[i - 1].pair === p.pair ? 1 : 0) : -1);
        made ||= isNew(n.args[i]);
      });
    });
    const [i] = moved;
    return made && moved.size === 1 && i >= 0 ? i : null;
  }
  /** s の i 番目の口（器の頭）から始まる答えの道があるか。 */
  grows(s, i, seen = new Set()) {
    const key = `${s.id}/${i}`;
    if (!s.append || seen.has(key)) return false;
    seen.add(key);
    const head = (d) => d.t.k === "list" && d.p[0].a === "v" && d.p[0].p === s.args[i];
    let r = false;
    leaves(s.body, (n) => {
      if (n.n === "val") r ||= head(n.d);
      else if (n.n === "build") r ||= n.items[0]?.e?.n === "val" && head(n.items[0].e.d);
      else if (n.n === "call") r ||= n.args.some((at, j) => at.a === "v" && at.p === s.args[i] && this.grows(n.spec, j, seen));
    });
    return r;
  }
  /** s の、i 番目の口の器を、答えを置く所ごと受け取る形。 */
  owned(s, i) {
    const key = `${s.id}/${i}`;
    if (!this.handed.has(key)) this.handed.set(key, { ...s, own: i, name: `${s.name}.own${i}` });
    return this.handed.get(key);
  }
  /** 語の級の並び → 渡すレジスタ。入り切らない語は、ランタイムの置き場（sign_area）の番号。 */
  assign(classes, bank) {
    const n = { g: 0, x: 0 };
    let k = 0;
    const out = classes.map((c) => bank[c][n[c]++] ?? k++);
    this.areaWords = Math.max(this.areaWords, k);
    return out;
  }
  argRegs(classes) {
    return this.assign(classes, this.T.args);
  }
  retRegs(classes) {
    return this.assign(classes, this.T.rets);
  }
  /** 語をまとめて渡す：置き場の分を先に、それからレジスタの分をいちどきに。 */
  hand(atoms, dst, st, more = []) {
    atoms.forEach((at, i) => typeof dst[i] === "number" && this.T.put64(this, this.T.areaMem(this, dst[i]), this.op(at, st)));
    this.T.moves(this, [...atoms.map((at, i) => ({ c: this.classOf(at), dst: dst[i], src: this.op(at, st) })).filter((m) => typeof m.dst === "string"), ...more]);
  }
  /** 置き場で受けた語を、スタックに積む。 */
  fromArea(x, regs, st) {
    const over = x.filter((_, i) => typeof regs[i] === "number");
    this.reserve(over, st);
    x.forEach((p, i) => typeof regs[i] === "number" && this.T.copy64(this, this.T.slotMem(this.T.slotOff(st.frame, st.loc.get(p.id).s)), this.T.areaMem(this, regs[i])));
  }
  /** 席の置き場を、スタックに空ける。 */
  reserve(ps, st) {
    if (!ps.length) return;
    this.T.reserve(this, ps.length);
    for (const p of ps) {
      st.loc.set(p.id, { p, r: null, s: st.slots.length });
      st.slots.push(p.id);
    }
  }
  /** 計算の前に、使えるレジスタを空けておく（need は級ごとの本数）。足りない分は、この計算で使わない値をスタックへ移す。 */
  room(st, need, later, ids = new Set()) {
    for (const c of ["g", "x"]) {
      if (!need[c]) continue;
      const held = [...st.loc].filter(([id, l]) => l.r && l.p.c === c && this.T.pool[c].includes(l.r) && (later.has(id) || ids.has(id)));
      const over = held.length + need[c] - this.T.pool[c].length;
      if (over <= 0) continue;
      const out = held.filter(([id]) => !ids.has(id)).sort(([, l], [, m]) => (l.s === null) - (m.s === null)).slice(0, over);
      this.spill(st, new Set(out.map(([id]) => id)));
      for (const [, l] of out) l.r = null;
    }
  }

  put(line, raw = false) {
    this.lines.push(raw ? line : `\t${line}`);
  }
  wordsOf(t) {
    return words(t);
  }
  label() {
    return `.L${this.labels++}`;
  }
  mark(l) {
    this.lines.push(`${l}:`);
  }
  later(f) {
    const l = this.label();
    this.queue.push(() => {
      this.mark(l);
      f();
    });
    return l;
  }
  // すぐ次の行へのジャンプを消す。
  tidy() {
    const head = this.lines.slice(0, this.start);
    let body = this.lines.slice(this.start);
    for (let again = true; again; ) {
      again = false;
      const out = [];
      for (let i = 0; i < body.length; i++) {
        const m = this.T.jumpOf(body[i]);
        if (m) {
          let j = i + 1;
          while (j < body.length && /^\S+:$/.test(body[j]) && body[j] !== `${m}:`) j++;
          if (body[j] === `${m}:`) {
            again = true;
            continue;
          }
        }
        out.push(body[i]);
      }
      body = out;
    }
    this.lines = [...head, ...body];
  }

  // -------------------------------------------------------------------------
  // 席
  // -------------------------------------------------------------------------
  op(at, st) {
    if (at.a === "i") return { k: "i", v: at.v };
    if (at.a === "f") return { k: "f", v: at.v };
    if (at.a === "l") return { k: "l", label: at.label, off: at.off };
    const l = st.loc.get(at.p.id);
    if (!l) throw new Error(`内部の誤り：席 %${at.p.id} の置き場が無い（${this.spec.name}）`);
    return l.r ? { k: "r", r: l.r } : { k: "s", off: this.T.slotOff(st.frame, l.s) };
  }
  keep(st, live) {
    const s = new Set();
    for (const id of live) {
      const l = st.loc.get(id);
      if (l && l.r) s.add(l.r);
    }
    return s;
  }
  alloc(c, busy, { hint = null, avoid = null } = {}) {
    if (hint && !busy.has(hint) && !(avoid && avoid.has(hint))) return hint;
    for (const r of this.T.pool[c]) if (!busy.has(r) && !(avoid && avoid.has(r))) return r;
    for (const r of this.T.pool[c]) if (!busy.has(r)) return r;
    throw new Error(`内部の誤り：レジスタが空いていない（\`${this.spec.name}\`、${this.spec.line} 行目）`);
  }
  /** 原子をレジスタに置く。席なら、読んだ所を覚えておく。 */
  reg(at, c, st, busy, more) {
    const o = this.op(at, st);
    if (o.k === "r") return o.r;
    const r = this.alloc(c, busy, more);
    this.T.load(this, c, r, o);
    if (at.a === "v") st.loc.get(at.p.id).r = r;
    return r;
  }
  prune(st, live) {
    for (const [id, l] of st.loc) {
      if (live.has(id)) continue;
      if (l.s !== null) st.slots[l.s] = null;
      st.loc.delete(id);
    }
  }
  linked() {
    return new Set(this.link ? [this.link.id] : []);
  }
  linkAt(st) {
    const l = this.link && st.loc.get(this.link.id);
    return l ? l.r || l.s : null;
  }
  /** 合流の所で、続きがレジスタに在るつもりの席。 */
  holds(base) {
    return [...base.loc.values()].filter((l) => l.r).map(({ p, r }) => ({ p, r }));
  }
  /** 中の道が席をスタックへ移していたら、合流の前に、続きの見る所へ戻す。 */
  back(hold, st) {
    return hold.filter(({ p, r }) => st.loc.get(p.id).r !== r).map(({ p, r }) => ({ c: p.c, dst: r, src: this.op(V(p), st) }));
  }
  /** 関数を出る（か、頭へ戻る）前に、返り番地を戻して、n 段降ろす。 */
  unwind(st, n) {
    const at = this.linkAt(st);
    if (typeof at === "number" && at >= st.frame - n) this.T.relink(this, this.T.slotOff(st.frame, at), n);
    else this.T.release(this, n);
  }
  /** 呼ぶ前に、後で要る値を積む。 */
  spill(st, live) {
    const need = [];
    for (const id of live) {
      const l = st.loc.get(id);
      if (l && l.s === null) need.push(l);
    }
    for (let i = 0; i < st.slots.length && need.length; i++) {
      if (st.slots[i] !== null) continue;
      const l = need.shift();
      this.T.store(this, l.p.c, l.r, this.T.slotOff(st.frame, i));
      l.s = i;
      st.slots[i] = l.p.id;
    }
    // 返り番地と引数を下に積む。輪へ跳ぶ時に、そのまま残しておける（enter）。
    const rank = (l) => (l.p === this.link ? -2 : this.spec.args.includes(l.p) ? this.spec.args.indexOf(l.p) - 1 : 1e9);
    need.sort((l, m) => rank(l) - rank(m));
    if (need.length) this.T.pushAll(this, need, st);
  }
  /** 足し上げの輪へ跳ぶ。段には、返り番地と、輪が持っておく引数（pins）だけを残す。 */
  enter(n, st) {
    const { T } = this;
    const held = [...(this.link ? [V(this.link)] : []), ...n.pins];
    const ready = held.every((at, i) => at.a === "v" && st.slots[i] === at.p.id && st.loc.get(at.p.id).s === i);
    const regs = this.argRegs(n.args.map((at) => this.classOf(at)));
    const ms = n.args.map((at, i) => ({ c: this.classOf(at), dst: regs[i], src: this.op(at, st) }));
    if (ready) {
      T.moves(this, ms);
      T.release(this, st.frame - held.length);
    } else {
      const used = new Set(regs);
      const stay = held.map((at) => {
        const c = this.classOf(at);
        const l = at === held[0] && this.link ? T.link : T.pool[c].find((r) => !used.has(r));
        used.add(l);
        return { p: at.p, c, r: l };
      });
      T.moves(this, [...ms, ...stay.map((l, i) => ({ c: l.c, dst: l.r, src: this.op(held[i], st) }))]);
      T.release(this, st.frame);
      T.pushAll(this, stay.map((l) => ({ p: l.p, r: l.r, s: null })), new State());
    }
    return T.jump(this, this.name(n.spec));
  }
  forget(st) {
    for (const [id, l] of st.loc) {
      l.r = null;
      if (l.s === null) st.loc.delete(id);
    }
  }
  setRegs(x, regs, st) {
    x.forEach((p, i) => st.loc.set(p.id, typeof regs[i] === "number" ? { p, r: null, s: regs[i] } : { p, r: regs[i], s: null }));
  }

  /** 席 p を次に使う所のレジスタ（そこで生まれれば、移す命令が要らない）。 */
  hint(p, n, C) {
    for (let i = 0; i < 40 && n; i++) {
      if (n.n === "bind") {
        const { e } = n;
        const at = e.args ? e.args.findIndex((x) => x.a === "v" && x.p === p) : -1;
        if (at >= 0 && (e.n === "call" || e.n === "ext")) return this.argOf(e, at);
        if (at === 0 && e.n === "prim" && n.x.length === 1 && n.x[0].c === p.c && !e.op !== "ld" && !DIV.has(e.op) && !fv(n.k).has(p.id)) p = n.x[0];
        n = n.a && weight(n.a) > weight(n.k) && fv(n.a).has(p.id) ? n.a : fv(n.k).has(p.id) ? n.k : n.a;
        continue;
      }
      if (n.n === "val") {
        const at = n.d.p.findIndex((x) => x.a === "v" && x.p === p);
        return at < 0 ? null : C.place(n, at);
      }
      if (n.n === "call") {
        const at = n.args.findIndex((x) => x.a === "v" && x.p === p);
        return at < 0 ? null : this.argOf(n, at);
      }
      return null;
    }
    return null;
  }
  argOf(e, i) {
    const c = this.classOf(e.args[i]);
    let k = 0;
    for (let j = 0; j < i; j++) if (this.classOf(e.args[j]) === c) k++;
    return this.T.args[c][k] || null;
  }
  classOf(at) {
    return at.a === "f" ? "x" : at.a === "v" ? at.p.c : "g";
  }

  // -------------------------------------------------------------------------
  // 節
  // -------------------------------------------------------------------------
  /** n を出す。live は n の後でも要る席、C は答えの行き先。 */
  gen(n, live, C, st) {
    switch (n.n) {
      case "val":
        return C.value(n, live, st);
      case "void":
        return this.T.jump(this, C.absent(st));
      case "stop":
        return this.T.stop(this, this.why(n));
      case "cut":
        return this.T.cut(this, n.id);
      case "bind":
        return this.genBind(n, live, C, st);
      case "call":
        return C.call(n, live, st);
      case "build":
        if (!C.append) break;
        if (C.region) {
          const [first, ...rest] = n.items;
          const to = first?.e?.n === "val" && C.grow(first.e.d);
          if (to) return this.genBuild({ ...n, items: rest }, to.live, to.C, st);
          ({ C, live } = C.open(live, st));
        }
        return this.genBuild(n, live, C, st);
    }
    return this.bound(n, live, C, st);
  }
  /** 無い道の頭で、information の印を立ててから行く。 */
  noted(id, to) {
    if (id === undefined) return to;
    const key = `${id}/${to}`;
    if (!this.notes.has(key)) {
      this.notes.set(key, this.later(() => {
        this.T.note(this, id);
        this.T.jump(this, to);
      }));
    }
    return this.notes.get(key);
  }
  why(n) {
    const key = `${n.why}${n.line ? `（${whereText(n.line, this.P.files)}）` : ""}`;
    if (!this.stops.has(key)) this.stops.set(key, `s${this.stops.size}`);
    return this.stops.get(key);
  }
  // 末尾の節を、席に受けてから答えにする。
  bound(n, live, C, st) {
    if (n.t.k === "never") {
      // 返らない呼び出し。続きは無い。
      this.passArgs(n, st);
      this.T.call(this, this.name(n.spec));
      return this.T.trap(this);
    }
    const { x, d } = fresh(n.t, true);
    const k = val(d);
    return this.genBind({ n: "bind", x, e: n, k, a: n.mv ? nothing() : null, t: n.t, mv: n.mv }, live, C, st);
  }
  // 「無い」の行き先。続きが無いだけなら、答えの行き先の「無い」へ直に行く。
  edge(n, live, C, st) {
    if (n.n === "void") return C.absent(st);
    const s = st.clone();
    this.prune(s, union(fv(n), live));
    const out = () => this.later(() => this.follow(n, live, C, s));
    if (!(n.n === "call" && n.spec.cold)) return out();
    // やり直しへの道は、段の形が同じなら1つで足りる。
    const key = `${n.spec.id}/${s.frame}/${this.linkAt(s)}/${n.args.map((at) => Object.values(this.op(at, s)).join(":"))}`;
    if (!this.retry.has(key)) this.retry.set(key, out());
    return this.retry.get(key);
  }
  /** 続きを出す。続きがもう見ない器の囲いは、ここで閉じる（端を元へ戻す）。 */
  follow(n, live, C, st) {
    const seen = this.marks(fv(n));
    const open = { top: null, arena: null };
    while (C.region && !C.pinned && !seen.has(C.mark.id)) {
      open[C.kind] = C;
      live = C.live;
      C = C.C;
    }
    this.close(open, st);
    this.prune(st, union(fv(n), live));
    return this.gen(n, live, C, st);
  }
  close({ top, arena }, st) {
    if (top) this.T.writeTop(this, this.op(V(top.mark), st));
    if (arena) this.T.writeArena(this, arena.mark, st);
  }
  /** 席たちの指す器の、囲いの目印。 */
  marks(ids) {
    const s = new Set();
    for (const id of ids) for (const m of this.from.get(id) || []) s.add(m);
    return s;
  }
  /** 囲いの列の目印（vessels なら器の端の物だけ）。 */
  chain(C) {
    const s = new Set();
    for (; C.region; C = C.C) s.add(C.mark.id);
    return s;
  }

  genBind(n, live, C, st) {
    const { T } = this;
    const { x, e, k, a } = n;
    let later = union(minus(fv(k), x), a ? fv(a) : [], live);
    switch (e.n) {
      case "prim": {
        this.prune(st, union(later, fv(e)));
        this.room(st, T.need(e), later, fv(e));
        const lab = e.mv ? this.noted(e.note, this.edge(a, live, C, this.after(st, later))) : null;
        T.prim(this, e, x[0], later, st, { hint: x[0] ? this.hint(x[0], k, C) : null, avoid: divides(k) ? T.divRegs : null }, lab);
        const from = this.marks(fv(e));
        if (from.size && e.op === "padd") this.from.set(x[0].id, from);
        // 要素の持つ器は arena に在る。読んだ番地は、器のスタックの囲いには縛られない。
        if (from.size && e.op === "ld" && this.nested) this.from.set(x[0].id, new Set([...from].filter((m) => this.arenas.has(m))));
        return this.follow(k, live, C, st);
      }
      case "cmp":
        return this.genCmp(n, live, C, st, later);
      case "note":
        this.prune(st, later);
        T.note(this, e.id);
        return this.follow(k, live, C, st);
      case "store":
        this.prune(st, union(later, fv(e)));
        T.put64(this, T.homeMem(e.label, e.off), this.op(e.args[0], st));
        return this.follow(k, live, C, st);
      case "ext":
      case "call":
        if (e.n === "ext" || !(e.t.k === "list" && e.spec.append)) return this.genCall(n, live, C, st, later);
    }
    if (e.t.k === "list" && (e.n === "build" || places(e))) return this.genPlace(n, live, C, st, later);
    // 道の分かれる式：答えを席に置いて、1か所に合流する。
    this.prune(st, union(later, fv(e)));
    const count = (ps, c) => ps.filter((p) => p.c === c).length;
    const kin = [...later].map((id) => st.loc.get(id)).filter((l) => l).map((l) => l.p);
    const tight = ["g", "x"].some((c) => count(x, c) + count(kin, c) + 4 > T.pool[c].length);
    const busy = calls(e) || later.size > 7 || tight;
    if (busy) this.spill(st, later);
    const own = this.fence(e, live, C, st);
    ({ C, live } = own);
    later = union(later, live);
    // レジスタに入り切らない席は、始めからスタックで受ける。
    const used = { g: 0, x: 0 };
    const over = x.filter((p) => ++used[p.c] > T.pool[p.c].length - 4);
    this.reserve(over, st);
    const base = st.clone();
    this.prune(base, union(later, over.map((p) => p.id)));
    if (busy) this.forget(base);
    const kept = this.keep(base, later);
    const regs = x.map((p) => {
      if (over.includes(p)) return base.loc.get(p.id).s;
      const r = this.alloc(p.c, kept, { hint: this.hint(p, k, C), avoid: divides(k) ? T.divRegs : null });
      kept.add(r);
      return r;
    });
    const [yes, no] = [this.label(), a ? this.label() : null];
    this.gen(e, union(later, over.map((p) => p.id)), new Join(this, base, regs, x, yes, no), st);
    if (a) {
      const s = base.clone();
      this.queue.push(() => {
        this.mark(no);
        this.prune(s, union(fv(a), live));
        this.follow(a, live, C, s);
      });
    }
    this.mark(yes);
    this.setRegs(x, regs, base);
    this.trace(x, e, own.mark);
    this.follow(k, live, C, base);
  }
  /** 器のスタックに、答えの指す器を残していく計算なら、その前の端に目印を置いて、続きを囲いに入れる。 */
  fence(e, live, C, st) {
    if (!this.leaves(e)) return { C, live, mark: null };
    const [mark] = fresh(INT).x;
    this.T.pushTop(this, mark, st);
    return { C: new Region(this, C, mark, "top", live), live: union(live, [mark.id]), mark };
  }
  /** 答え（器か、器を持つ積）が、中で作って残した器を指すかもしれないか。 */
  leaves(n) {
    if (!n || !hasList(n.t)) return false;
    if (n.n === "call") return !n.spec.append && !!n.spec.leaves;
    if (n.n !== "bind") return n.n === "build";
    const { e } = n;
    const placed = e.t.k === "list" && (e.n === "build" || (e.n === "call" && e.spec.append) || (e.n === "bind" && places(e)));
    return placed || this.leaves(e) || this.leaves(n.k) || this.leaves(n.a);
  }
  /** 器を指すかもしれない答えは、渡した物の指す器と、残した器（mark）を指す。 */
  trace(x, e, mark) {
    if (!hasList(e.t)) return;
    const from = union(this.marks(fv(e)), mark ? [mark.id] : []);
    if (from.size) for (const p of x) this.from.set(p.id, from);
  }
  after(st, later) {
    const s = st.clone();
    this.prune(s, later);
    return s;
  }

  // 比べ：重い方（呼び出しのある方）を下へ流し、軽い方へ跳ぶ。
  genCmp(n, live, C, st, later) {
    const { e, k, a } = n;
    this.prune(st, union(later, fv(e)));
    this.room(st, { g: 3, x: 3 }, later, fv(e));
    const cc = this.T.cmp(this, e, later, st);
    const s = this.after(st, later);
    const [hot, cold, holds] = weight(k) >= weight(a) ? [k, a, false] : [a, k, true];
    const lab = this.edge(cold, live, C, s);
    this.T.branch(this, cc, lab, holds);
    this.follow(hot, live, C, s);
  }

  passArgs(e, st) {
    this.hand(e.args, this.argRegs(e.args.map((at) => this.classOf(at))), st);
  }
  genCall(n, live, C, st, later) {
    const { x, e, k, a } = n;
    this.prune(st, union(later, fv(e)));
    this.spill(st, later);
    const own = e.n === "call" ? this.fence(e, live, C, st) : { C, live, mark: null };
    ({ C, live } = own);
    later = union(later, live);
    this.passArgs(e, st);
    this.T.call(this, e.n === "ext" ? e.name : this.name(e.spec));
    this.prune(st, later);
    this.forget(st);
    if (e.t.k === "void") return this.T.jump(this, this.edge(a, live, C, st));
    if (x.length) {
      const regs = this.retRegs(x.map((p) => p.c));
      const inside = (_, i) => typeof regs[i] === "string";
      this.setRegs(x.filter(inside), regs.filter((r) => typeof r === "string"), st);
      // 後で割り算をまたぐなら、割り算の使わない所へ移しておく。
      if (a && e.t.k === "list") {
        this.T.branch(this, this.T.cmp(this, { op: "=", args: x.map(V), c: "p" }, union(later, x.map((p) => p.id)), st), this.edge(a, live, C, this.after(st, later)), true);
      } else if (a) this.T.ifAbsent(this, this.edge(a, live, C, this.after(st, later)));
      this.fromArea(x, regs, st);
      if (divides(k)) {
        const kept = this.keep(st, union(fv(k), live));
        for (const p of x) {
          const l = st.loc.get(p.id);
          if (!this.T.divRegs.has(l.r) || !fv(k).has(p.id)) continue;
          const r = this.alloc(p.c, kept, { avoid: this.T.divRegs, hint: this.hint(p, k, C) });
          this.T.moves(this, [{ c: p.c, dst: r, src: { k: "r", r: l.r } }]);
          kept.add(r);
          l.r = r;
        }
      }
    } else if (a && e.n === "call" && e.mv) this.T.ifAbsent(this, this.edge(a, live, C, this.after(st, later)));
    if (e.n === "call") this.trace(x, e, own.mark);
    else if (x.length) this.from.set(x[0].id, new Set([...this.marks(fv(e)), ...this.chain(C)].filter((m) => this.arenas.has(m))));
    this.follow(k, live, C, st);
  }

  // -------------------------------------------------------------------------
  // 器
  // -------------------------------------------------------------------------
  // 器を端に作って、（頭, 終わり）を席に受ける。囲いの目印は、作る前の端。
  genPlace(n, live, C, st, later) {
    const { T } = this;
    const { x, e, k, a } = n;
    const [p, end] = x;
    const busy = copies(e);
    this.prune(st, union(later, fv(e)));
    if (busy) this.spill(st, later);
    else this.room(st, { g: 2 }, later, fv(e));
    let mark = p;
    let arena = null;
    if (this.nested && hasList(e.t.el) && !C.append) {
      [arena] = fresh(INT).x;
      T.pushArena(this, arena, st);
      this.arenas.add(arena.id);
    }
    // 答えを置く所へじかに置くなら、揃えは外の器のまま（隙間を空けない）。
    const flush = C.append && !C.region && sameType(C.el, e.t.el);
    if (this.narrow && e.t.el.k !== "char" && !flush) {
      [mark] = fresh(INT).x;
      T.pushTop(this, mark, st);
      T.alignTop(this);
    }
    if (busy) T.pushTop(this, p, st);
    const marks = [mark.id, ...(arena ? [arena.id] : [])];
    const base = st.clone();
    this.prune(base, union(later, [p.id, ...marks]));
    if (busy) this.forget(base);
    else {
      const r = this.alloc("g", union(this.keep(base, later), this.keep(st, fv(e))), { hint: this.hint(p, k, C) });
      T.readTop(this, r);
      base.loc.set(p.id, { p, r, s: null });
      st.loc.set(p.id, { p, r, s: null });
    }
    const yes = this.label();
    this.gen(e, union(later, [p.id, ...marks]), new AppendJoin(this, base, yes, e.t.el), st);
    this.mark(yes);
    const from = new Set([mark.id]);
    if (hasList(e.t.el)) for (const m of [...this.marks(fv(e)), ...(arena ? [arena.id] : [])]) if (this.arenas.has(m)) from.add(m);
    this.from.set(p.id, from).set(end.id, from);
    let outer = live;
    if (arena) {
      C = new Region(this, C, arena, "arena", outer);
      outer = union(outer, [arena.id]);
    }
    C = new Region(this, C, mark, "top", outer);
    if (mark === p) C.vessel = x;
    outer = union(outer, [mark.id]);
    if (fv(k).has(end.id)) {
      this.room(base, { g: 1 }, union(later, [p.id, ...marks]));
      const r = this.alloc("g", this.keep(base, union(later, [p.id, ...marks])), { hint: this.hint(end, k, C) });
      T.readTop(this, r);
      base.loc.set(end.id, { p: end, r, s: null });
    }
    if (a) T.branch(this, T.cmpTop(this, p, base), this.edge(a, outer, C, this.after(base, union(later, marks))), true);
    this.follow(k, outer, C, base);
  }

  /** 要素を前から端に置く。撒いた物は、その場で端に作らせる。最後の撒きは末尾のまま。 */
  genBuild(n, live, C, st) {
    const { T } = this;
    const w = sizeOf(n.el);
    let off = 0;
    const rest = (i) => {
      const s = new Set(live);
      for (const it of n.items.slice(i)) it.e ? fv(it.e).forEach((id) => s.add(id)) : it.p.forEach((at) => at.a === "v" && s.add(at.p.id));
      return s;
    };
    for (let i = 0; i < n.items.length; i++) {
      const it = n.items[i];
      const need = rest(i + 1);
      if (!it.e) {
        this.cells(it.p, n.el, off, need, st);
        off += w;
        this.prune(st, need);
        continue;
      }
      if (off) T.bumpTop(this, off);
      off = 0;
      if (i === n.items.length - 1) return this.gen(it.e, live, C, st);
      const busy = copies(it.e);
      this.prune(st, union(need, fv(it.e)));
      if (busy) this.spill(st, need);
      const base = st.clone();
      this.prune(base, need);
      if (busy) this.forget(base);
      const next = this.label();
      this.gen(it.e, need, new AppendJoin(this, base, next, n.el), st);
      this.mark(next);
      st = base;
    }
    if (off) T.bumpTop(this, off);
    return C.done(st);
  }
  /** 1つの要素の語を、端から off の所へ置く。 */
  cells(p, el, off, live, st) {
    layout(el).forEach((cell, j) => {
      const left = fv({ n: "val", d: { p: p.slice(j) } });
      this.room(st, { g: 1, x: 1 }, union(live, left));
      this.T.storeTop(this, p[j], cell, off + cell.off, st, union(live, left));
    });
  }
  /** 値を端に置く（器なら要素を写す、点なら1つの要素）。 */
  append(d, el, live, st) {
    const { T } = this;
    if (d.t.k === "list") {
      if (!sameType(d.t.el, el)) throw new NotYet(`${showType(d.t)} を ${showType(el)} の器へ撒く形`, this.spec.line);
      const [p, e] = d.p;
      if (brief(d)) return T.appendText(this, this.P.data, p, e, st, live);
      this.spill(st, live);
      T.moves(this, [{ c: "g", dst: T.args.g[0], src: this.op(p, st) }, { c: "g", dst: T.args.g[1], src: this.op(e, st) }]);
      T.call(this, "sign_append");
      this.prune(st, live);
      return this.forget(st);
    }
    if (d.t.k === "tup" && !sameType(d.t, el)) {
      let i = 0;
      const all = union(live, fv({ n: "val", d }));
      for (const t of d.t.ts) this.append({ t, p: d.p.slice(i, (i += words(t).length)) }, el, all, st);
      return undefined;
    }
    if (!sameType(d.t, el)) throw new NotYet(`${showType(d.t)} を ${showType(el)} の器へ置く形`, this.spec.line);
    this.cells(d.p, el, 0, live, st);
    return T.bumpTop(this, sizeOf(el));
  }
}

// ---------------------------------------------------------------------------
// 答えの行き先
// ---------------------------------------------------------------------------

/** 関数の答え。 */
class Return {
  constructor(g, spec) {
    this.g = g;
    this.spec = spec;
    this.append = !!spec.append;
    this.el = spec.append ? spec.ret.el : null;
    this.stubs = new Map();
  }
  place(n, i) {
    if (this.append || n.t.k === "one") return null;
    const c = n.d.p.map((at) => this.g.classOf(at));
    let k = 0;
    for (let j = 0; j < i; j++) if (c[j] === c[i]) k++;
    return this.g.T.rets[c[i]][k] || null;
  }
  value(n, live, st) {
    const { g, spec } = this;
    if (this.append) {
      g.append(n.d, spec.ret.el, live, st);
      return this.done(st);
    }
    g.hand(n.d.p, g.retRegs(n.d.p.map((at) => g.classOf(at))), st);
    g.unwind(st, st.frame);
    if (spec.flag) g.T.present(g);
    return g.T.ret(g);
  }
  done(st) {
    this.g.unwind(st, st.frame);
    this.g.T.ret(this.g);
  }
  absent(st) {
    const { g, spec } = this;
    const key = `${st.frame}/${g.linkAt(st)}`;
    if (!this.stubs.has(key)) {
      const s = st.clone();
      this.stubs.set(key, g.later(() => {
        g.unwind(s, s.frame);
        if (!this.append && spec.ret.k === "list") g.T.empty(g);
        else if (spec.flag) g.T.absent(g);
        g.T.ret(g);
      }));
    }
    return this.stubs.get(key);
  }
  call(n, live, st) {
    const { g, spec } = this;
    if (n.t.k !== "never" && !g.sameReturn(n.spec, spec)) return g.bound(n, live, this, st);
    // 答えの無い再帰は、跳ばずに呼ぶ。いつか段が尽きて、行が `!_` になる。
    if (n.t.k === "never" && spec.ret.k === "never") return (g.T.sink(g), g.bound(n, live, this, st));
    if (n.pins && n.spec !== spec) return g.enter(n, st);
    g.passArgs(n, st);
    const again = n.spec === spec && (n.pins || g.head !== g.name(spec));
    g.unwind(st, again ? st.frame - g.base : st.frame);
    return g.T.jump(g, again ? g.head : g.name(n.spec));
  }
}

/** 式の答えを席に置いて、続きへ合流する。 */
const backKey = (n, back) => `${n}/${back.map((m) => `${m.dst}=${m.src.r || m.src.off}`)}`;
class Join {
  constructor(g, base, regs, x, yes, no) {
    // 合流の所の段の数。base は続きの節が書き換えていくので、いまの数を取っておく。
    Object.assign(this, { g, frame: base.frame, hold: g.holds(base), regs, x, yes, no, append: false, stubs: new Map() });
  }
  place(n, i) {
    return typeof this.regs[i] === "string" ? this.regs[i] : null;
  }
  value(n, live, st) {
    const { g } = this;
    if (n.me) {
      const cc = g.T.cmp(g, { op: "=", args: n.d.p, c: "p" }, union(live, fv(n)), st);
      g.T.branch(g, cc, this.absent(st), true);
    }
    if (n.d.p.length !== this.regs.length) throw new Error("内部の誤り：合流の語の数が合わない");
    // スタックで受ける席を先に置いてから、レジスタの分をいちどきに。
    const ms = n.d.p.map((at, i) => ({ c: g.classOf(at), dst: this.regs[i], src: g.op(at, st) }));
    for (const m of ms) if (typeof m.dst === "number") g.T.put64(g, g.T.slotMem(g.T.slotOff(st.frame, m.dst)), m.src);
    g.T.moves(g, [...ms.filter((m) => typeof m.dst === "string"), ...g.back(this.hold, st)]);
    g.T.release(g, st.frame - this.frame);
    g.T.jump(g, this.yes);
  }
  absent(st) {
    const { g } = this;
    const n = st.frame - this.frame;
    const back = g.back(this.hold, st);
    if (!n && !back.length) return this.no;
    const key = backKey(n, back);
    if (!this.stubs.has(key)) {
      this.stubs.set(key, g.later(() => {
        g.T.moves(g, back);
        g.T.release(g, n);
        g.T.jump(g, this.no);
      }));
    }
    return this.stubs.get(key);
  }
  call(n, live, st) {
    return this.g.bound(n, live, this, st);
  }
}

/** 端に置いて、続きへ。無い物は何も置かないだけ。 */
class AppendJoin {
  constructor(g, base, next, el) {
    Object.assign(this, { g, frame: base.frame, hold: g.holds(base), next, el, append: true, stubs: new Map() });
  }
  place() {
    return null;
  }
  value(n, live, st) {
    this.g.append(n.d, this.el, live, st);
    this.done(st);
  }
  done(st) {
    const { g } = this;
    g.T.moves(g, g.back(this.hold, st));
    g.T.release(g, st.frame - this.frame);
    g.T.jump(g, this.next);
  }
  absent(st) {
    const { g } = this;
    const n = st.frame - this.frame;
    const back = g.back(this.hold, st);
    if (!n && !back.length) return this.next;
    const key = backKey(n, back);
    if (!this.stubs.has(key)) {
      const s = st.clone();
      this.stubs.set(key, g.later(() => this.done(s)));
    }
    return this.stubs.get(key);
  }
  call(n, live, st) {
    const { g } = this;
    if (n.t.k === "never") return g.bound(n, live, this, st);
    if (!n.spec.append || !sameType(n.t.el, this.el)) return g.bound(n, live, this, st);
    g.prune(st, union(live, fv(n)));
    g.spill(st, live);
    g.passArgs(n, st);
    g.T.call(g, g.name(n.spec));
    g.prune(st, live);
    g.forget(st);
    return this.done(st);
  }
}

/**
 * 器を使う計算の囲い。中で器を作る前の端（目印 mark）を覚えていて、中の答えを外（C）へ渡す所で、端をそこへ戻す。
 * 続きが器をもう見なくなれば、答えを待たずに閉じる（Generator.follow）。kind が arena の物は、要素の器の積み場の端を戻す。
 * pinned は、回るたびに新しい器を渡す末尾のループの囲い（関数の頭から終わりまで。movingVessel）。
 * vessel は、目印の所に作った器の席（頭と終わり）。
 */
class Region {
  constructor(g, C, mark, kind, live, pinned = false) {
    Object.assign(this, { g, C, mark, kind, live, pinned, region: true, append: C.append, el: C.el, stubs: new Map() });
  }
  place(n, i) {
    return this.C.place(n, i);
  }
  /** 答えが指さない囲いのうち、一番外の物。 */
  outermost(ids) {
    const seen = this.g.marks(ids);
    const open = { top: null, arena: null };
    const stuck = { top: false, arena: false };
    for (let C = this; C.region; C = C.C) {
      stuck[C.kind] ||= seen.has(C.mark.id);
      if (!stuck[C.kind]) open[C.kind] = C;
    }
    return { open, all: !stuck.top && !stuck.arena };
  }
  get outside() {
    let C = this;
    while (C.region) C = C.C;
    return C;
  }
  value(n, live, st) {
    const { g } = this;
    if (this.append) {
      const to = this.grow(n.d);
      if (to) return to.C.done(st);
      const o = this.open(live, st);
      return o.C.value(n, o.live, st);
    }
    g.close(this.outermost(fv(n)).open, st);
    this.outside.value(n, live, st);
  }
  /**
   * 器 d が、一番外の囲いの目印の所に作った物で、その終わりが端なら、そのまま答えの頭に成る。囲いの外の行き先を返す。
   * まだ見る器が上に残っているなら、成らない。
   */
  grow(d) {
    const { top } = this.outermost(new Set()).open;
    if (!top.vessel || d.t.k !== "list" || !sameType(d.t.el, this.el) || !top.vessel.every((p, i) => sameAtom(d.p[i], V(p)))) return null;
    let { live } = this;
    for (let C = this; C.region; C = C.C) {
      if (C.kind === "top" && C !== top) return null;
      live = C.live;
    }
    return { C: this.outside, live };
  }
  /** 器の答えを、中の器の上に作り始める。作り終わったら、一番外の目印まで詰める。 */
  open(live, st) {
    const { g } = this;
    const { open } = this.outermost(new Set());
    const [start] = fresh(INT).x;
    g.spill(st, new Set([open.top.mark.id]));
    g.T.pushTop(g, start, st);
    const inner = union(live, [open.top.mark.id, start.id]);
    return { C: new Settle(g, this.outside, open.top.mark, start), live: inner };
  }
  absent(st) {
    const { g } = this;
    const { open } = this.outermost(new Set());
    const key = JSON.stringify([st.frame, g.linkAt(st), ...["top", "arena"].map((k) => open[k] && g.op(V(open[k].mark), st))]);
    const { stubs } = this.outside;
    if (!stubs.has(key)) {
      const s = st.clone();
      stubs.set(key, g.later(() => {
        g.close(open, s);
        g.T.jump(g, this.outside.absent(s));
      }));
    }
    return stubs.get(key);
  }
  call(n, live, st) {
    const { g } = this;
    if (this.append) {
      const to = this.give(n);
      if (to) return to.C.call(to.n, to.live, st);
      const o = this.open(live, st);
      return o.C.call(n, o.live, st);
    }
    const { open, all } = this.outermost(fv(n));
    if (n.spec === g.spec && g.spec.moving !== null && this.outside instanceof Return) return this.again(n, st);
    // 中で作った器を渡すなら、呼んだ後まで器は要る（末尾にしない）。
    if (!all) return g.bound(n, live, this, st);
    g.close(open, st);
    return this.outside.call(n, live, st);
  }
  /** 一番外の器を口に渡して、そこから始まる答えを受ける呼び出しなら、器ごと渡す。ほかの口が同じ器を見ているなら、渡さない。 */
  give(n) {
    const { g } = this;
    const { top } = this.outermost(new Set()).open;
    if (!top.vessel || !n.spec.append) return null;
    const i = n.args.findIndex((at, j) => j + 1 < n.args.length && top.vessel.every((p, k) => sameAtom(n.args[j + k], V(p))));
    if (i < 0 || !g.grows(n.spec, i)) return null;
    const rest = fv({ n: "val", d: { p: n.args.filter((_, j) => j !== i && j !== i + 1) } });
    if (g.marks(rest).has(top.mark.id)) return null;
    const to = this.grow({ t: n.t, p: top.vessel.map(V) });
    return to && { ...to, n: { ...n, spec: g.owned(n.spec, i) } };
  }
  // 末尾のループの次の回：新しい器を、ループの目印の所へ詰めてから、頭へ跳ぶ。
  again(n, st) {
    const { g } = this;
    const { T } = g;
    const i = g.spec.moving;
    let loop = this;
    let inner = null;
    let arena = null;
    for (; !loop.pinned; loop = loop.C) loop.kind === "top" ? (inner = loop) : (arena = loop);
    const [p, e] = [n.args[i], n.args[i + 1]];
    const seen = g.marks(fv(n));
    if (arena && !seen.has(arena.mark.id)) T.writeArena(g, arena.mark, st);
    const made = [...seen].some((m) => m !== loop.mark.id && !g.arenas.has(m));
    const regs = g.argRegs(n.args.map((at) => g.classOf(at)));
    if (made) {
      const rest = n.args.filter((_, j) => j !== i && j !== i + 1);
      g.spill(st, union(fv({ n: "val", d: { p: rest } }), [loop.mark.id, ...g.linked()]));
      T.moves(g, [loop.mark, p, e].map((at, j) => ({ c: "g", dst: T.args.g[j], src: g.op(j ? at : V(at), st) })));
      T.call(g, "sign_move");
      g.forget(st);
      T.moves(g, n.args.map((at, j) => ({ c: g.classOf(at), dst: regs[j], src: j === i ? g.op(V(loop.mark), st) : j === i + 1 ? { k: "r", r: T.top } : g.op(at, st) })));
    } else {
      if (inner) T.writeTop(g, g.op(V(inner.mark), st));
      T.moves(g, n.args.map((at, j) => ({ c: g.classOf(at), dst: regs[j], src: g.op(at, st) })));
    }
    g.unwind(st, st.frame - g.base);
    T.jump(g, g.head);
  }
}

/** 囲いの中で作った器の答えを、[start, 端) から目印の所へ詰めて、外へ渡す。 */
class Settle {
  constructor(g, C, mark, start) {
    Object.assign(this, { g, C, mark, start, append: true, el: C.el, stubs: new Map() });
  }
  place() {
    return null;
  }
  value(n, live, st) {
    this.g.append(n.d, this.el, live, st);
    this.done(st);
  }
  done(st) {
    const { g } = this;
    const { T } = g;
    const live = new Set([...st.loc.keys()].filter((id) => id !== this.mark.id && id !== this.start.id));
    g.spill(st, live);
    T.moves(g, [this.mark, this.start].map((p, i) => ({ c: "g", dst: T.args.g[i], src: g.op(V(p), st) })));
    T.call(g, "sign_settle");
    g.forget(st);
    this.C.done(st);
  }
  absent(st) {
    const s = st.clone();
    return this.g.later(() => this.done(s));
  }
  call(n, live, st) {
    const { g } = this;
    if (n.t.k === "never" || !n.spec.append || !sameType(n.t.el, this.el)) return g.bound(n, live, this, st);
    g.prune(st, union(live, fv(n)));
    g.spill(st, live);
    g.passArgs(n, st);
    g.T.call(g, g.name(n.spec));
    g.prune(st, live);
    g.forget(st);
    return this.done(st);
  }
}
