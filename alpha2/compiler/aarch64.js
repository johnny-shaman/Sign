/**
 * AArch64（Linux、GNU 記法。clang か GNU as で組む）。演算子を命令へ写す所だけを持つ。
 *
 * x29 が呼び出しのスタック、x28 が器のスタックの端。sp は使わない（16 バイトそろえの決まりが、8 バイトずつ積むのに合わない）。
 * x16・x17・d31（と、Float の計算の d30）は、1つの命令の組の中だけで使う借り場。x18 は環境の物なので触らない。
 * 返り番地 x30 も値の1つとして扱い、呼び出しをまたぐ道でだけ積む（codegen.js の link）。
 */
import { bytesOf, magic } from "./codegen.js";

const w = (r) => (r === "xzr" ? "wzr" : `w${r.slice(1)}`);
const CC = { "<": ["lt", "ge"], "<=": ["le", "gt"], ">": ["gt", "le"], ">=": ["ge", "lt"], "=": ["eq", "ne"], "!=": ["ne", "eq"] };
const PC = { "<": ["lo", "hs"], "<=": ["ls", "hi"], ">": ["hi", "ls"], ">=": ["hs", "lo"], "=": ["eq", "ne"], "!=": ["ne", "eq"] };
// Float は、比べられない時（NaN）に偽になる条件を選ぶ。
const FC = { "<": ["mi", "pl"], "<=": ["ls", "hi"], ">": ["gt", "le"], ">=": ["ge", "lt"], "=": ["eq", "ne"], "!=": ["ne", "eq"] };
const SP = "x29";
const TOP = "x28";
const mem = (r, off) => (off ? `[${r}, #${off}]` : `[${r}]`);
const small = (v) => v >= 0n && (v < 4096n || (v < 1n << 24n && (v & 4095n) === 0n));
const u64 = (v) => BigInt.asUintN(64, v);
const LOAD = { 1: "ldrb", 4: "ldr", 8: "ldr" };
/** 1つの場所。`@名札` は、番地の上の桁を x17 に取ってから触る。 */
const place = (g, m) => {
  if (m[0] !== "@") return m;
  g.put(`adrp x17, ${m.slice(1)}`);
  return `[x17, :lo12:${m.slice(1)}]`;
};

/** fmov の字面に入る Float か（±n/16 × 2^r、n は 16〜31、r は -3〜4）。 */
function fimm(v) {
  for (let r = -3; r <= 4; r++) {
    const n = (Math.abs(v) / 2 ** r) * 16;
    if (Number.isInteger(n) && n >= 16 && n <= 31) return true;
  }
  return false;
}
/** 論理演算の字面に入る、下から続く 1 の列か。 */
const mask = (v) => v > 0n && (v & (v + 1n)) === 0n;

export const aarch64 = {
  name: "aarch64",
  comment: "//",
  args: { g: ["x0", "x1", "x2", "x3", "x4", "x5", "x6", "x7", "x8", "x9", "x10", "x11"], x: ["d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7"] },
  rets: { g: ["x0", "x1", "x2", "x3", "x4", "x5", "x6", "x7"], x: ["d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7"] },
  pool: {
    g: [...Array(16).keys()].map((i) => `x${i}`).concat(["x19", "x20", "x21", "x22", "x23", "x24", "x25", "x26", "x27"]),
    x: [...Array(31).keys()].map((i) => `d${i}`),
  },
  divRegs: new Set(),
  top: TOP,
  link: "x30",
  slotOff: (frame, s) => 8 * (frame - 1 - s),

  // ---- 移す
  imm(g, r, v) {
    const u = u64(v);
    const parts = [0n, 16n, 32n, 48n].map((s) => [(u >> s) & 0xffffn, s]);
    const ones = parts.filter(([p]) => p === 0xffffn).length;
    const zeros = parts.filter(([p]) => p === 0n).length;
    const [skip, first] = ones > zeros ? [0xffffn, "movn"] : [0n, "movz"];
    const rest = parts.filter(([p]) => p !== skip);
    if (!rest.length) return g.put(skip ? `mov ${r}, #-1` : `mov ${r}, #0`);
    rest.forEach(([p, s], i) => g.put(`${i ? "movk" : first} ${r}, #${!i && skip ? p ^ 0xffffn : p}${s ? `, lsl #${s}` : ""}`));
  },
  addr(g, r, o) {
    const l = o.off ? `${o.label}+${o.off}` : o.label;
    g.put(`adrp ${r}, ${l}`);
    g.put(`add ${r}, ${r}, :lo12:${l}`);
  },
  load(g, c, r, o) {
    if (c === "x") {
      if (o.k === "f") {
        if (Object.is(o.v, 0)) return g.put(`movi ${r}, #0`);
        if (fimm(o.v)) return g.put(`fmov ${r}, #${o.v}`);
        const l = this.fp(g, o.v);
        g.put(`adrp x16, ${l}`);
        return g.put(`ldr ${r}, [x16, :lo12:${l}]`);
      }
      return g.put(o.k === "s" ? `ldr ${r}, ${mem(SP, o.off)}` : `fmov ${r}, ${o.r}`);
    }
    if (o.k === "i") return this.imm(g, r, o.v);
    if (o.k === "l") return this.addr(g, r, o);
    return g.put(o.k === "s" ? `ldr ${r}, ${mem(SP, o.off)}` : `mov ${r}, ${o.r}`);
  },
  // ---- レジスタに入り切らない語
  need: () => ({ g: 3, x: 3 }),
  slotMem: (off) => mem(SP, off),
  /** 値の定義の置き場。 */
  homeMem: (l, off) => `@${l}${off ? `+${off}` : ""}`,
  areaMem: (g, k) => `@sign_area${k ? `+${8 * k}` : ""}`,
  reserve: (g, n) => g.put(`sub ${SP}, ${SP}, #${8 * n}`),
  copy64(g, to, from) {
    g.put(`ldr x16, ${place(g, from)}`);
    g.put(`str x16, ${place(g, to)}`);
  },
  put64(g, to, o) {
    let r = o.r;
    if (o.k === "i" && o.v === 0n) r = "xzr";
    else if (o.k !== "r") this.load(g, o.k === "f" ? "x" : "g", (r = o.k === "f" ? "d31" : "x16"), o);
    g.put(`str ${r}, ${place(g, to)}`);
  },
  store(g, c, r, off) {
    g.put(`str ${r}, ${mem(SP, off)}`);
  },
  fp(g, v) {
    const b = Buffer.alloc(8);
    b.writeDoubleLE(v);
    const key = b.toString("hex");
    if (!g.floats.has(key)) g.floats.set(key, { label: `n${g.floats.size}`, v });
    return g.floats.get(key).label;
  },
  moves(g, ms) {
    const regs = ms.filter((m) => m.src.k === "r" && m.src.r !== m.dst).map((m) => ({ ...m, src: { ...m.src } }));
    while (regs.length) {
      const i = regs.findIndex((m) => !regs.some((o) => o !== m && o.src.r === m.dst));
      const m = regs[i < 0 ? 0 : i];
      const mv = m.c === "x" ? "fmov" : "mov";
      if (i >= 0) {
        g.put(`${mv} ${m.dst}, ${m.src.r}`);
        regs.splice(i, 1);
        continue;
      }
      const t = m.c === "x" ? "d31" : "x16";
      g.put(`${mv} ${t}, ${m.dst}`);
      for (const o of regs) if (o.src.r === m.dst) o.src.r = t;
    }
    for (const m of ms) if (m.src.k !== "r") this.load(g, m.c, m.dst, m.src);
  },
  pushAll(g, need, st) {
    for (let i = 0; i < need.length; i++) {
      const [l, m] = [need[i], need[i + 1]];
      const pair = m && m.p.c === l.p.c;
      g.put(pair ? `stp ${m.r}, ${l.r}, [${SP}, #-16]!` : `str ${l.r}, [${SP}, #-8]!`);
      for (const y of pair ? [l, m] : [l]) {
        y.s = st.slots.length;
        st.slots.push(y.p.id);
      }
      if (pair) i++;
    }
  },
  release(g, n) {
    if (n) g.put(`add ${SP}, ${SP}, #${8 * n}`);
  },
  relink(g, off, n) {
    if (off === 0 && n <= 31) return g.put(`ldr x30, [${SP}], #${8 * n}`);
    g.put(`ldr x30, ${mem(SP, off)}`);
    return this.release(g, n);
  },

  // ---- 流れ
  jumpOf: (line) => (/^\tb (\S+)$/.exec(line) || [])[1] || null,
  jump: (g, l) => g.put(`b ${l}`),
  call: (g, l) => g.put(`bl ${l}`),
  ret: (g) => g.put("ret"),
  sink: (g) => g.put("str x30, [x29, #-8]!"),
  trap: (g) => g.put("brk #1"),
  ifAbsent: (g, l) => g.put(`b.vs ${l}`),
  absent(g) {
    g.put("mov w0, #0x80000000");
    g.put("cmp w0, #1");
  },
  present(g) {
    for (let i = g.lines.length - 1; i > g.start; i--) {
      const m = /^\t(\S+)/.exec(g.lines[i]);
      if (!m) break;
      if (/^(mov|movz|movn|movk|movi|fmov|ldr|ldrb|ldp|str|strb|stp|add|sub|lsl|lsr|asr|and|orr|eor|mvn|mul|madd|msub|sdiv|udiv|scvtf|ucvtf|fadd|fsub|fmul|fdiv|adrp)$/.test(m[1])) continue;
      if (/^(b\.vs|tst|ands)$/.test(m[1]) || (m[1] === "b.ne" && /asr #63$/.test(g.lines[i - 1]))) return;
      break;
    }
    g.put("tst x0, x0");
  },
  empty(g) {
    g.put("mov x0, #0");
    g.put("mov x1, #0");
  },
  // information の印を立てる。行の打ち切りは、印を立ててから、行の始まりへ戻る。
  note(g, id) {
    const l = `sign_notes+${id}`;
    g.put(`adrp x16, ${l}`);
    g.put(`ldrb w17, [x16, :lo12:${l}]`);
    g.put("orr w17, w17, #1");
    g.put(`strb w17, [x16, :lo12:${l}]`);
  },
  cut(g, id) {
    this.imm(g, "x0", BigInt(id));
    g.put("b sign_cut");
  },
  stop(g, l) {
    this.addr(g, "x0", { label: l, off: 0 });
    this.addr(g, "x1", { label: `${l}.end`, off: 0 });
    g.put("bl sign_stop");
  },
  funcHead(g, name) {
    g.put("\t.p2align 4", true);
    g.mark(name);
  },
  loopHead(g, l) {
    g.put("\t.p2align 4", true);
    g.mark(l);
  },

  // ---- 比べ
  cmp(g, e, later, st) {
    const [a, b] = e.args;
    if (e.c === "52" || e.c === "53") {
      const r = g.reg(a, "g", st, g.keep(st, new Set([...later, a.p?.id])));
      g.put(`mov x16, #${1n << BigInt(e.c)}`);
      g.put(`add x16, x16, ${r}`);
      g.put(`lsr x16, x16, #${Number(e.c) + 1}`);
      return { eq: true, zero: "x16" };
    }
    if (e.c === "half") {
      const r = g.reg(a, "g", st, g.keep(st, new Set([...later, a.p?.id])));
      g.put(`cmn ${r}, ${r}`);
      return ["vc", "vs"];
    }
    const busy = g.keep(st, new Set([...later, ...e.args.filter((x) => x.a === "v").map((x) => x.p.id)]));
    if (e.c === "x") {
      const r = g.reg(a, "x", st, busy);
      busy.add(r);
      const o = g.op(b, st);
      if (o.k === "f" && o.v === 0) g.put(`fcmp ${r}, #0.0`);
      else if (o.k === "f") {
        this.load(g, "x", "d31", o);
        g.put(`fcmp ${r}, d31`);
      } else g.put(`fcmp ${r}, ${g.reg(b, "x", st, busy)}`);
      return FC[e.op];
    }
    const x = g.reg(a, "g", st, busy);
    busy.add(x);
    const o = g.op(b, st);
    if (o.k === "i" && o.v === 0n && (e.op === "=" || e.op === "!=")) return { zero: x, eq: e.op === "=" };
    if (o.k === "i") this.against(g, x, o.v);
    else g.put(`cmp ${x}, ${g.reg(b, "g", st, busy)}`);
    return (e.c === "p" || e.c === "u" ? PC : CC)[e.op];
  },
  against(g, x, v) {
    if (small(v)) return g.put(`cmp ${x}, #${v}`);
    if (small(-v)) return g.put(`cmn ${x}, #${-v}`);
    this.imm(g, "x16", v);
    return g.put(`cmp ${x}, x16`);
  },
  branch(g, cc, label, holds) {
    if (!Array.isArray(cc)) return g.put(`${cc.eq === holds ? "cbz" : "cbnz"} ${cc.zero}, ${label}`);
    return g.put(`b.${cc[holds ? 0 : 1]} ${label}`);
  },

  // ---- 計算
  prim(g, e, x, later, st, want, lab) {
    const ids = e.args.filter((y) => y.a === "v").map((y) => y.p.id);
    const kept = g.keep(st, later);
    const busy = g.keep(st, new Set([...later, ...ids]));
    const set = (r) => {
      for (const l of st.loc.values()) if (l.r === r) l.r = null;
      st.loc.set(x.id, { p: x, r, s: null });
    };
    const dying = (y) => y.a === "v" && !later.has(y.p.id);
    const dest = (a) => {
      const ok = (r) => r && !kept.has(r);
      if (ok(want.hint)) return want.hint;
      const o = a && dying(a) ? g.op(a, st) : null;
      return o && o.k === "r" && ok(o.r) ? o.r : g.alloc(x.c, busy);
    };
    // 字面は借り場 t へ。席はレジスタへ。
    const reg = (y, c = "g", t = c === "x" ? "d31" : "x16") => {
      const o = g.op(y, st);
      if (o.k === "i" && o.v === 0n) return "xzr";
      if (o.k !== "r" && o.k !== "s") {
        this.load(g, c, t, o);
        return t;
      }
      const r = g.reg(y, c, st, busy);
      busy.add(r);
      return r;
    };
    /** 番地の入ったレジスタ。xzr は番地の所では sp と読まれる。 */
    const base = (y) => {
      const r = reg(y);
      if (r === "xzr") g.put("mov x16, xzr");
      return r === "xzr" ? "x16" : r;
    };
    const { op } = e;
    const [a, b] = e.args;

    if (op === "ld") {
      const ins = LOAD[e.size];
      const wide = (r) => (e.size === 8 ? r : w(r));
      if (a.a === "l") {
        const l = a.off + e.off ? `${a.label}+${a.off + e.off}` : a.label;
        g.put(`adrp x16, ${l}`);
        const r = dest(null);
        g.put(`${ins} ${wide(r)}, [x16, :lo12:${l}]`);
        return set(r);
      }
      const p = base(a);
      const r = dest(e.c === "x" ? null : a);
      g.put(`${ins} ${wide(r)}, ${mem(p, e.off)}`);
      return set(r);
    }
    if (op === "st") {
      const [p, r] = [base(a), reg(b, e.c, e.c === "x" ? "d31" : "x17")];
      return g.put(`${e.size === 1 ? "strb" : "str"} ${e.size === 8 ? r : w(r)}, ${mem(p, e.off)}`);
    }
    if (op === "i2f" || op === "u2f") {
      const p = reg(a);
      const r = dest(null);
      g.put(`${op === "i2f" ? "scvtf" : "ucvtf"} ${r}, ${p}`);
      return set(r);
    }
    if (op === "clip") {
      const s = reg(a);
      const r = dest(null);
      g.put(`mov x16, #${b.v}`);
      g.put(`cmp ${s}, x16`);
      g.put(`csel ${r}, ${s}, x16, ${b.v > 0n ? "le" : "ge"}`);
      return set(r);
    }
    if (op === "f2i") {
      // 0 から遠い方への四捨五入（fcvtas）。2^63 以上と NaN は無い。
      const s = reg(a, "x");
      const r = dest(null);
      g.put(`fabs d31, ${s}`);
      g.put("mov x16, #0x43e0000000000000");
      g.put("fmov d30, x16");
      g.put("fcmp d31, d30");
      if (lab) g.put(`b.pl ${lab}`);
      g.put(`fcvtas ${r}, ${s}`);
      return set(r);
    }
    if (op === "and" || op === "or" || op === "xor") {
      const p = reg(a);
      const q = b.a === "i" && mask(b.v) ? `#${b.v}` : reg(b, "g", "x17");
      const r = dest(dying(a) ? a : b);
      g.put(`${{ and: "and", or: "orr", xor: "eor" }[op]} ${r}, ${p}, ${q}`);
      return set(r);
    }
    if (op === "not") {
      const p = reg(a);
      const r = dest(a);
      g.put(`mvn ${r}, ${p}`);
      return set(r);
    }
    if (op === "shl" || op === "sar" || op === "shr") {
      const p = reg(a);
      const q = b.a === "i" ? `#${b.v}` : reg(b, "g", "x17");
      const r = dest(dying(a) || b.a === "i" ? a : b);
      g.put(`${{ shl: "lsl", sar: "asr", shr: "lsr" }[op]} ${r}, ${p}, ${q}`);
      return set(r);
    }
    if (x.c === "x") {
      const [p, q] = [reg(a, "x", "d31"), reg(b, "x", "d30")];
      const r = dest(dying(a) ? a : b);
      g.put(`${op} ${r}, ${p}, ${q}`);
      return set(r);
    }
    if (op === "padd" || op === "add" || op === "sub") {
      const s = lab ? "s" : "";
      const k = op === "padd" ? BigInt(e.k) : b.a === "i" ? b.v : null;
      const neg = op === "sub";
      const p = reg(a);
      if (k !== null && p !== "xzr" && (small(k) || small(-k))) {
        const r = dest(a);
        g.put(`${neg !== k < 0n ? "sub" : "add"}${s} ${r}, ${p}, #${k < 0n ? -k : k}`);
        if (lab) g.put(`b.vs ${lab}`);
        return set(r);
      }
      let q = "x17";
      if (k !== null) this.imm(g, q, k);
      else q = reg(b, "g", "x17");
      const r = dest(dying(a) ? a : b);
      g.put(`${neg ? "sub" : "add"}${s} ${r}, ${p}, ${q}`);
      if (lab) g.put(`b.vs ${lab}`);
      return set(r);
    }
    if (op === "mul") {
      const c = b.a === "i" ? b.v : null;
      const p = reg(a);
      if (!lab && c !== null && c > 0n && (c & (c - 1n)) === 0n) {
        const r = dest(a);
        g.put(`lsl ${r}, ${p}, #${c.toString(2).length - 1}`);
        return set(r);
      }
      const q = reg(b, "g", "x17");
      const r = dest(dying(a) ? a : b);
      if (lab) g.put(`smulh x16, ${p}, ${q}`);
      g.put(`mul ${r}, ${p}, ${q}`);
      if (lab) {
        g.put(`cmp x16, ${r}, asr #63`);
        g.put(`b.ne ${lab}`);
      }
      return set(r);
    }
    if (op === "plen") {
      const [p, q] = [reg(a), reg(b, "g", "x17")];
      const r = dest(b);
      g.put(`sub ${r}, ${q}, ${p}`);
      this.exact(g, r, e.k);
      return set(r);
    }
    if (op === "pidx") {
      const [p, i] = [reg(a), reg(b, "g", "x17")];
      const r = dest(b);
      const sh = [1, 2, 4, 8, 16].indexOf(e.k);
      if (sh >= 0) g.put(`add ${r}, ${p}, ${i}${sh ? `, lsl #${sh}` : ""}`);
      else {
        this.imm(g, "x17", BigInt(e.k));
        g.put(`madd ${r}, ${i}, x17, ${p}`);
      }
      return set(r);
    }
    if (["div", "mod", "udiv", "umod"].includes(op)) return this.divide(g, e, { set, dest, reg, lab });
    throw new Error(`内部の誤り：AArch64 に無い計算 ${op}`);
  },
  exact(g, r, k) {
    let s = 0;
    while (k % 2 === 0) (k /= 2), s++;
    if (s) g.put(`asr ${r}, ${r}, #${s}`);
    if (k === 1) return;
    let inv = 1n;
    for (let i = 0; i < 6; i++) inv = BigInt.asUintN(64, inv * (2n - BigInt(k) * inv));
    this.imm(g, "x16", inv);
    g.put(`mul ${r}, ${r}, x16`);
  },
  // 0 へ切り捨てる割り算と余り。割る数が 0 でないことは、枝がもう見ている。MIN / -1 だけ、溢れとして見る（余りは式のまま 0 になる）。
  divide(g, e, { set, dest, reg, lab }) {
    const mod = e.op === "mod" || e.op === "umod";
    const un = e.op[0] === "u";
    const [a, b] = e.args;
    const ra = un ? { lo: 0n } : e.ra;
    const p = reg(a);
    if (b.a === "i" && (!un || (b.v > 0n && (b.v & (b.v - 1n)) === 0n))) {
      const d = b.v;
      const abs = d < 0n ? -d : d;
      const pow = abs > (un ? 0n : 1n) && (abs & (abs - 1n)) === 0n ? abs.toString(2).length - 1 : null;
      if (pow !== null && ra.lo >= 0n && (mod || d > 0n)) {
        const r = dest(a);
        g.put(mod && !pow ? `mov ${r}, #0` : mod ? `and ${r}, ${p}, #${abs - 1n}` : `lsr ${r}, ${p}, #${pow}`);
        return set(r);
      }
      if (d === -1n) {
        const r = dest(a);
        if (mod) g.put(`mov ${r}, #0`);
        else {
          g.put(`${lab ? "negs" : "neg"} ${r}, ${p}`);
          if (lab) g.put(`b.vs ${lab}`);
        }
        return set(r);
      }
      const { m, sh } = magic(d);
      this.imm(g, "x17", m);
      const q = "x17";
      g.put(`smulh ${q}, ${p}, x17`);
      if (d > 0n && m < 0n) g.put(`add ${q}, ${q}, ${p}`);
      if (d < 0n && m > 0n) g.put(`sub ${q}, ${q}, ${p}`);
      if (ra.lo >= 0n && d > 0n) {
        if (sh) g.put(`asr ${q}, ${q}, #${sh}`);
      } else {
        if (sh) g.put(`asr ${q}, ${q}, #${sh}`);
        g.put(`add ${q}, ${q}, ${q}, lsr #63`);
      }
      const r = dest(a);
      if (!mod) g.put(`mov ${r}, ${q}`);
      else {
        this.imm(g, "x16", d);
        g.put(`msub ${r}, ${q}, x16, ${p}`);
      }
      return set(r);
    }
    const q = reg(b, "g", "x17");
    if (lab) {
      g.put(`cmp xzr, ${p}`);
      g.put(`ccmn ${q}, #1, #0, vs`);
      g.put(`b.eq ${lab}`);
    }
    if (mod) {
      // 借り場に商を置く。被演算子が借り場に居ても、msub が読むのは商を置く前の所ではないので、別の方を使う。
      const t = q === "x17" ? "x16" : "x17";
      if (p === t) throw new Error("内部の誤り：借り場が足りない余り");
      g.put(`${un ? "udiv" : "sdiv"} ${t}, ${p}, ${q}`);
      const r = dest(a);
      g.put(`msub ${r}, ${t}, ${q}, ${p}`);
      return set(r);
    }
    const r = dest(a);
    g.put(`${un ? "udiv" : "sdiv"} ${r}, ${p}, ${q}`);
    return set(r);
  },

  // ---- 器のスタック
  pushTop(g, p, st) {
    let i = st.slots.indexOf(null);
    if (i >= 0) g.put(`str ${TOP}, ${mem(SP, this.slotOff(st.frame, i))}`);
    else {
      i = st.slots.length;
      g.put(`str ${TOP}, [${SP}, #-8]!`);
      st.slots.push(null);
    }
    st.slots[i] = p.id;
    st.loc.set(p.id, { p, r: null, s: i });
  },
  pushArena(g, p, st) {
    g.put("adrp x16, sign_arena");
    g.put("ldr x16, [x16, :lo12:sign_arena]");
    g.put(`str x16, [${SP}, #-8]!`);
    st.loc.set(p.id, { p, r: null, s: st.slots.length });
    st.slots.push(p.id);
  },
  writeArena(g, p, st) {
    const l = st.loc.get(p.id);
    if (!l.r) g.put(`ldr x17, ${mem(SP, this.slotOff(st.frame, l.s))}`);
    g.put("adrp x16, sign_arena");
    g.put(`str ${l.r || "x17"}, [x16, :lo12:sign_arena]`);
  },
  readTop: (g, r) => g.put(`mov ${r}, ${TOP}`),
  writeTop(g, o) {
    this.load(g, "g", TOP, o);
  },
  // 置いてすぐ端を進めるなら、1つの命令にする。
  bumpTop(g, n) {
    const last = g.lines[g.lines.length - 1];
    if (n <= 255 && /^\t(str|strb) \S+, \[x28\]$/.test(last)) g.lines[g.lines.length - 1] = `${last}, #${n}`;
    else if (n <= 504 && /^\tstp \S+, \S+, \[x28\]$/.test(last)) g.lines[g.lines.length - 1] = `${last}, #${n}`;
    else g.put(`add ${TOP}, ${TOP}, #${n}`);
  },
  alignTop(g) {
    g.put(`add ${TOP}, ${TOP}, #7`);
    g.put(`and ${TOP}, ${TOP}, #-8`);
  },
  cmpTop(g, p, st) {
    const o = g.op({ a: "v", p }, st);
    if (o.k === "s") g.put(`ldr x16, ${mem(SP, o.off)}`);
    g.put(`cmp ${TOP}, ${o.k === "s" ? "x16" : o.r}`);
    return ["eq", "ne"];
  },
  storeTop(g, y, cell, off, st, live) {
    const o = g.op(y, st);
    const c = g.classOf(y);
    let r;
    if (o.k === "i" && o.v === 0n) r = "xzr";
    else if (o.k === "r" || o.k === "s") r = g.reg(y, c, st, g.keep(st, live));
    else this.load(g, c, (r = c === "x" ? "d31" : "x16"), o);
    if (cell.size !== 8) return g.put(`${cell.size === 1 ? "strb" : "str"} ${w(r)}, ${mem(TOP, off)}`);
    // 隣り合う2語は、まとめて置く。
    const m = /^\tstr ([xd]\w+), \[x28(?:, #(\d+))?\]$/.exec(g.lines[g.lines.length - 1]);
    if (m && m[1][0] === r[0] && m[1] !== "x16" && m[1] !== "d31" && Number(m[2] || 0) === off - 8 && off <= 504) {
      g.lines[g.lines.length - 1] = `\tstp ${m[1]}, ${r}, ${mem(TOP, off - 8)}`;
      return undefined;
    }
    return g.put(`str ${r}, ${mem(TOP, off)}`);
  },
  appendText(g, data, p, e) {
    const bytes = bytesOf([...data.values()].find((d) => d.label === p.label).cells).subarray(p.off, e.off);
    let i = 0;
    const put = (n) => {
      let v = 0n;
      for (let j = n - 1; j >= 0; j--) v = (v << 8n) | BigInt(bytes[i + j]);
      if (v) this.imm(g, "x16", v);
      const r = v ? "x16" : "xzr";
      g.put(`${{ 8: "str", 4: "str", 2: "strh", 1: "strb" }[n]} ${n === 8 ? r : w(r)}, ${mem(TOP, i)}`);
      i += n;
    };
    for (const n of [8, 4, 2, 1]) while (bytes.length - i >= n) put(n);
    this.bumpTop(g, bytes.length);
  },

  // ---- ファイルの形
  head: () => ["\t.text"],
  // 定義と根の行を、書いた順に走らせる。定義の答えは、置き場（語の並びと、終わりに在るかどうか）へ置く。
  entry(g, all) {
    g.put("\t.globl sign_main", true);
    g.mark("sign_main");
    g.put(`str x30, [${SP}, #-8]!`);
    for (const s of all) {
      this.addr(g, "x0", { label: s.global ? `init${s.id}` : g.name(s), off: 0 });
      g.put(`bl ${s.global ? "sign_define" : "sign_row"}`);
    }
    g.put(`ldr x30, [${SP}], #8`);
    g.put("ret");
    for (const s of all) if (s.global) this.define(g, s);
  },
  define(g, s) {
    const l = `g${s.id}`;
    const cs = g.wordsOf(s.ret);
    const cell = (i) => `@${l}${i ? `+${8 * i}` : ""}`;
    const put = (i, r) => this.put64(g, cell(i), { k: "r", r });
    g.mark(`init${s.id}`);
    g.put(`str x30, [${SP}, #-8]!`);
    if (s.ret.k === "list" && s.append) {
      this.alignTop(g);
      put(0, TOP);
      g.put(`bl ${g.name(s)}`);
      put(1, TOP);
      g.put(`ldr x16, ${place(g, cell(0))}`);
      g.put(`sub x16, ${TOP}, x16`);
      put(2, "x16");
    } else {
      g.put(`bl ${g.name(s)}`);
      const skip = s.flag ? g.label() : null;
      if (skip) g.put(`b.vs ${skip}`);
      g.retRegs(cs).forEach((r, i) => (typeof r === "number" ? this.copy64(g, cell(i), this.areaMem(g, r)) : put(i, r)));
      if (s.ret.k !== "list") g.put("mov x16, #1");
      put(cs.length, s.ret.k === "list" ? "x0" : "x16");
      if (skip) g.mark(skip);
    }
    g.put(`ldr x30, [${SP}], #8`);
    g.put("ret");
  },
};
