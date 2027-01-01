/**
 * x86-64（Linux、GNU as の Intel 記法）。演算子を命令へ写す所だけを持つ。
 *
 * rsp が呼び出しのスタック、r15 が器のスタックの端。ほかの 14 本は全部、値の席に使う。守るレジスタは無い（codegen.js の頭）。
 * 溢れの検査は、計算した命令の旗をそのまま見る `jo` の1つ。
 */
import { bytesOf, magic } from "./codegen.js";

const LOW = { rax: "eax", rbx: "ebx", rcx: "ecx", rdx: "edx", rsi: "esi", rdi: "edi", rbp: "ebp", rsp: "esp" };
const BYTE = { rax: "al", rbx: "bl", rcx: "cl", rdx: "dl", rsi: "sil", rdi: "dil", rbp: "bpl" };
const low = (r) => LOW[r] || `${r}d`;
const byte = (r) => BYTE[r] || `${r}b`;
const imm32 = (v) => v >= -(1n << 31n) && v < 1n << 31n;
const hex = (v) => String(v);
const CC = { "<": ["l", "ge"], "<=": ["le", "g"], ">": ["g", "le"], ">=": ["ge", "l"], "=": ["e", "ne"], "!=": ["ne", "e"] };
const PC = { "<": ["b", "ae"], "<=": ["be", "a"], ">": ["a", "be"], ">=": ["ae", "b"], "=": ["e", "ne"], "!=": ["ne", "e"] };

const mem = (off) => (off ? `[rsp+${off}]` : "[rsp]");
const at = (o) => (o.off ? `[rip+${o.label}+${o.off}]` : `[rip+${o.label}]`);
const plus = (r, off) => (off > 0 ? `[${r}+${off}]` : off < 0 ? `[${r}-${-off}]` : `[${r}]`);

export const x64 = {
  name: "x64",
  comment: "#",
  link: null,
  args: { g: ["rdi", "rsi", "rcx", "r8", "r9", "r10", "r11", "rbx"], x: ["xmm0", "xmm1", "xmm2", "xmm3", "xmm4", "xmm5", "xmm6", "xmm7"] },
  rets: { g: ["rax", "rdx", "rcx", "rdi", "rsi", "r8", "r9", "r10"], x: ["xmm0", "xmm1", "xmm2", "xmm3", "xmm4", "xmm5", "xmm6", "xmm7"] },
  pool: {
    g: ["rax", "rdx", "rcx", "rdi", "rsi", "r8", "r9", "r10", "r11", "rbx", "rbp", "r12", "r13", "r14"],
    x: ["xmm0", "xmm1", "xmm2", "xmm3", "xmm4", "xmm5", "xmm6", "xmm7", "xmm8", "xmm9", "xmm10", "xmm11", "xmm12", "xmm13", "xmm14"],
  },
  divRegs: new Set(["rax", "rdx"]),
  slotOff: (frame, s) => 8 * (frame - 1 - s),

  // ---- 移す
  load(g, c, r, o) {
    if (c === "x") {
      if (o.k === "f") return Object.is(o.v, 0) ? g.put(`xorps ${r}, ${r}`) : g.put(`movsd ${r}, ${this.fp(g, o.v)}`);
      return g.put(o.k === "s" ? `movsd ${r}, qword ptr ${mem(o.off)}` : `movaps ${r}, ${o.r}`);
    }
    if (o.k === "i") return g.put(o.v >= 0n && o.v < 1n << 32n ? `mov ${low(r)}, ${hex(o.v)}` : imm32(o.v) ? `mov ${r}, ${hex(o.v)}` : `movabs ${r}, ${hex(o.v)}`);
    if (o.k === "l") return g.put(`lea ${r}, ${at(o)}`);
    return g.put(`mov ${r}, ${o.k === "s" ? `qword ptr ${mem(o.off)}` : o.r}`);
  },
  // ---- レジスタに入り切らない語（xmm15 だけを借りる）
  need: (e) => ({ g: ["div", "mod", "udiv", "umod"].includes(e.op) ? 6 : 3, x: 3 }),
  slotMem: (off) => mem(off),
  /** 値の定義の置き場。 */
  homeMem: (l, off) => `[rip+${l}${off ? `+${off}` : ""}]`,
  areaMem: (g, k) => `[rip+sign_area${k ? `+${8 * k}` : ""}]`,
  reserve: (g, n) => g.put(`lea rsp, [rsp-${8 * n}]`),
  copy64(g, to, from) {
    g.put(`movsd xmm15, qword ptr ${from}`);
    g.put(`movsd qword ptr ${to}, xmm15`);
  },
  put64(g, to, o) {
    if (o.k === "r") return g.put(`${o.r[0] === "x" ? "movsd" : "mov"} qword ptr ${to}, ${o.r}`);
    if (o.k === "i" && imm32(o.v)) return g.put(`mov qword ptr ${to}, ${hex(o.v)}`);
    if (o.k === "s") return this.copy64(g, to, mem(o.off));
    const v = o.k === "l" ? `${o.label}+${o.off}` : null;
    if (o.k === "f") g.put(`movsd xmm15, ${this.fp(g, o.v)}`);
    else {
      const key = v || hex(o.v);
      if (!g.quads.has(key)) g.quads.set(key, `q${g.quads.size}`);
      g.put(`movsd xmm15, qword ptr [rip+${g.quads.get(key)}]`);
    }
    return g.put(`movsd qword ptr ${to}, xmm15`);
  },
  move(g, r, o) {
    if (o.k !== "r" || o.r !== r) this.load(g, "g", r, o);
  },
  store(g, c, r, off) {
    g.put(c === "x" ? `movsd qword ptr ${mem(off)}, ${r}` : `mov qword ptr ${mem(off)}, ${r}`);
  },
  fp(g, v) {
    const b = Buffer.alloc(8);
    b.writeDoubleLE(v);
    const key = b.toString("hex");
    if (!g.floats.has(key)) g.floats.set(key, { label: `n${g.floats.size}`, v });
    return `qword ptr [rip+${g.floats.get(key).label}]`;
  },
  // 同時に移す。レジスタどうしを先に（輪は入れ替えで解く）、字面と段は後で。
  moves(g, ms) {
    let regs = ms.filter((m) => m.src.k === "r" && m.src.r !== m.dst).map((m) => ({ ...m, src: { ...m.src } }));
    while (regs.length) {
      const i = regs.findIndex((m) => !regs.some((o) => o !== m && o.src.r === m.dst));
      const m = regs[i < 0 ? 0 : i];
      if (i >= 0) {
        g.put(m.c === "x" ? `movaps ${m.dst}, ${m.src.r}` : m.byte ? `movzx ${low(m.dst)}, ${byte(m.src.r)}` : `mov ${m.dst}, ${m.src.r}`);
        regs.splice(i, 1);
      } else if (m.c === "x") {
        g.put(`movaps xmm15, ${m.dst}`);
        for (const o of regs) if (o.src.r === m.dst) o.src.r = "xmm15";
      } else {
        const [d, s] = [m.dst, m.src.r];
        g.put(`xchg ${d}, ${s}`);
        regs = regs.filter((o) => o !== m);
        for (const o of regs) o.src.r = o.src.r === d ? s : o.src.r === s ? d : o.src.r;
        regs = regs.filter((o) => o.src.r !== o.dst);
      }
    }
    for (const m of ms) if (m.src.k !== "r") this.load(g, m.c, m.dst, m.src);
  },
  pushAll(g, need, st) {
    for (const l of need) {
      if (l.p.c === "x") {
        g.put("lea rsp, [rsp-8]");
        g.put(`movsd qword ptr [rsp], ${l.r}`);
      } else g.put(`push ${l.r}`);
      l.s = st.slots.length;
      st.slots.push(l.p.id);
    }
  },
  release(g, n) {
    if (n) g.put(`lea rsp, [rsp+${8 * n}]`);
  },

  // ---- 流れ
  jumpOf: (line) => (/^\tjmp (\S+)$/.exec(line) || [])[1] || null,
  jump: (g, l) => g.put(`jmp ${l}`),
  call: (g, l) => g.put(`call ${l}`),
  ret: (g) => g.put("ret"),
  sink() {},
  trap: (g) => g.put("ud2"),
  ifAbsent: (g, l) => g.put(`jo ${l}`),
  absent(g) {
    g.put("mov eax, 0x7fffffff");
    g.put("add eax, 1");
  },
  // 旗を下ろして返す。溢れなかった計算のすぐ後なら、もう下りている。
  present(g) {
    for (let i = g.lines.length - 1; i > g.start; i--) {
      const m = /^\t(\S+)/.exec(g.lines[i]);
      if (!m) break;
      if (/^(mov|lea|xorps)/.test(m[1])) continue;
      if (/^(jo|test|and|or|xor)$/.test(m[1])) return;
      break;
    }
    g.put("test eax, eax");
  },
  empty(g) {
    g.put("mov eax, 0");
    g.put("mov edx, 0");
  },
  // information の印を立てる。行の打ち切りは、印を立ててから、行の始まりへ戻る。
  note: (g, id) => g.put(`or byte ptr [rip+sign_notes+${id}], 1`),
  cut(g, id) {
    g.put(`mov edi, ${id}`);
    g.put("jmp sign_cut");
  },
  stop(g, l) {
    g.put(`lea rdi, [rip+${l}]`);
    g.put(`lea rsi, [rip+${l}.end]`);
    g.put("call sign_stop");
  },
  funcHead(g, name) {
    g.put("\t.p2align 4", true);
    g.mark(name);
  },
  /** 中で何も呼ばない短い輪は、命令の置き場の1段（32 バイト）に収まると速い。 */
  loopHead(g, l, tight) {
    g.put(`\t.p2align ${tight ? 5 : 4}`, true);
    g.mark(l);
  },

  // ---- 比べ
  cmp(g, e, later, st) {
    let [a, b] = e.args;
    let { op } = e;
    if (e.c === "52" || e.c === "53") {
      // ±2^52（2^53）の中か。同じだけずらして、上の桁が残らないかを見る。
      const busy = g.keep(st, new Set([...later, a.p?.id]));
      const s = g.reg(a, "g", st, busy);
      const t = g.alloc("g", new Set([...busy, s]));
      g.put(`movabs ${t}, ${1n << BigInt(e.c)}`);
      g.put(`add ${t}, ${s}`);
      g.put(`shr ${t}, ${Number(e.c) + 1}`);
      return ["e", "ne"];
    }
    if (e.c === "half") {
      const busy = g.keep(st, new Set([...later, a.p?.id]));
      const s = g.reg(a, "g", st, busy);
      const t = g.alloc("g", new Set([...busy, s]));
      g.put(`mov ${t}, ${s}`);
      g.put(`add ${t}, ${s}`);
      return ["no", "o"];
    }
    const busy = g.keep(st, new Set([...later, ...e.args.filter((x) => x.a === "v").map((x) => x.p.id)]));
    if (e.c === "x") {
      if (op === "<" || op === "<=") [a, b, op] = [b, a, op === "<" ? ">" : ">="];
      const r = g.reg(a, "x", st, busy);
      busy.add(r);
      const o = g.op(b, st);
      if (o.k === "f" && Object.is(o.v, 0)) {
        const z = g.alloc("x", busy);
        g.put(`xorps ${z}, ${z}`);
        g.put(`ucomisd ${r}, ${z}`);
      } else g.put(`ucomisd ${r}, ${o.k === "f" ? this.fp(g, o.v) : o.k === "s" ? `qword ptr ${mem(o.off)}` : o.r}`);
      return op === ">" ? ["a", "be"] : op === ">=" ? ["ae", "b"] : { eq: op === "=" };
    }
    const cc = (e.c === "p" || e.c === "u" ? PC : CC)[op];
    const oa = g.op(a, st);
    const ob = g.op(b, st);
    if (ob.k === "i" && ob.v === 0n && e.c !== "p") {
      if (oa.k === "s" && !later.has(a.p.id)) g.put(`cmp qword ptr ${mem(oa.off)}, 0`);
      else {
        const r = g.reg(a, "g", st, busy);
        g.put(`test ${r}, ${r}`);
      }
      return cc;
    }
    let x;
    if (oa.k === "s" && !later.has(a.p.id) && (ob.k === "r" || (ob.k === "i" && imm32(ob.v)))) x = `qword ptr ${mem(oa.off)}`;
    else busy.add((x = g.reg(a, "g", st, busy)));
    const y = ob.k === "i" && imm32(ob.v) ? hex(ob.v) : ob.k === "s" && !(b.a === "v" && later.has(b.p.id)) ? `qword ptr ${mem(ob.off)}` : g.reg(b, "g", st, busy);
    g.put(`cmp ${x}, ${y}`);
    return cc;
  },
  branch(g, cc, label, holds) {
    if (Array.isArray(cc)) return g.put(`j${cc[holds ? 0 : 1]} ${label}`);
    if (cc.eq !== holds) {
      g.put(`jne ${label}`);
      return g.put(`jp ${label}`);
    }
    const skip = g.label();
    g.put(`jp ${skip}`);
    g.put(`je ${label}`);
    return g.mark(skip);
  },

  // ---- 計算
  prim(g, e, x, later, st, want, lab) {
    const ids = e.args.filter((y) => y.a === "v").map((y) => y.p.id);
    const kept = g.keep(st, later);
    const busy = g.keep(st, new Set([...later, ...ids]));
    // 答えを置いた所に、段から読み直しただけの席が居たら、段の方だけを覚えておく。
    const set = (r) => {
      for (const l of st.loc.values()) if (l.r === r) l.r = null;
      st.loc.set(x.id, { p: x, r, s: null });
    };
    const dying = (y) => y.a === "v" && !later.has(y.p.id);
    /** 答えのレジスタ。行き先が空いていればそこ、でなければ死ぬ被演算子の所。 */
    const dest = (a, not = []) => {
      const taken = new Set([...kept, ...not]);
      const ok = (r) => r && !taken.has(r) && !(want.avoid && want.avoid.has(r));
      if (ok(want.hint)) return want.hint;
      const o = a && dying(a) ? g.op(a, st) : null;
      if (o && o.k === "r" && ok(o.r)) return o.r;
      return g.alloc(x.c, new Set([...busy, ...not]), want);
    };
    const reg = (y, c = "g", more) => {
      const r = g.reg(y, c, st, busy, more);
      busy.add(r);
      return r;
    };
    const src = (y) => {
      const o = g.op(y, st);
      if (o.k === "i") return imm32(o.v) ? hex(o.v) : reg(y);
      return o.k === "s" ? `qword ptr ${mem(o.off)}` : o.k === "r" ? o.r : reg(y);
    };
    const { op } = e;
    const [a, b] = e.args;

    if (op === "ld") {
      const base = a.a === "l" ? null : reg(a);
      const m = base ? plus(base, e.off) : at({ label: a.label, off: a.off + e.off });
      const r = dest(e.c === "x" ? null : a);
      g.put(e.c === "x" ? `movsd ${r}, qword ptr ${m}` : e.size === 1 ? `movzx ${low(r)}, byte ptr ${m}` : e.size === 4 ? `mov ${low(r)}, dword ptr ${m}` : `mov ${r}, qword ptr ${m}`);
      return set(r);
    }
    if (op === "st") {
      const [p, r] = [reg(a), reg(b, e.c)];
      const m = plus(p, e.off);
      return g.put(e.c === "x" ? `movsd qword ptr ${m}, ${r}` : e.size === 1 ? `mov byte ptr ${m}, ${byte(r)}` : e.size === 4 ? `mov dword ptr ${m}, ${low(r)}` : `mov qword ptr ${m}, ${r}`);
    }
    if (op === "i2f" || op === "u2f") {
      const o = g.op(a, st);
      const r = dest(null);
      g.put(`xorps ${r}, ${r}`);
      if (op === "i2f") {
        g.put(`cvtsi2sd ${r}, ${o.k === "s" ? `qword ptr ${mem(o.off)}` : reg(a)}`);
        return set(r);
      }
      // 上の桁の立った数は、半分にして写してから倍にする（落ちる桁は、丸めのために残す）。
      const s = reg(a);
      const done = g.label();
      const big = g.later(() => {
        const [t, u] = ["rax", "rdx"];
        g.put(`push ${t}`);
        g.put(`push ${u}`);
        g.put(`mov ${t}, ${s}`);
        g.put(`mov ${u}, ${t}`);
        g.put(`shr ${t}, 1`);
        g.put(`and ${low(u)}, 1`);
        g.put(`or ${t}, ${u}`);
        g.put(`cvtsi2sd ${r}, ${t}`);
        g.put(`addsd ${r}, ${r}`);
        g.put(`pop ${u}`);
        g.put(`pop ${t}`);
        g.put(`jmp ${done}`);
      });
      g.put(`test ${s}, ${s}`);
      g.put(`js ${big}`);
      g.put(`cvtsi2sd ${r}, ${s}`);
      g.mark(done);
      return set(r);
    }
    if (op === "clip") {
      const r = dest(a);
      const s = reg(a);
      if (r !== s) g.put(`mov ${r}, ${s}`);
      const t = g.alloc("g", new Set([...busy, r]));
      g.put(`movabs ${t}, ${b.v}`);
      g.put(`cmp ${r}, ${t}`);
      g.put(`${b.v > 0n ? "cmovg" : "cmovl"} ${r}, ${t}`);
      return set(r);
    }
    if (op === "f2i") {
      // 0 から遠い方への四捨五入：0.5 の1つ手前を、数の符号で足してから切り捨てる。入らない数は 0x8000000000000000 になる。
      const s = reg(a, "x");
      const t = g.alloc("x", busy);
      const r = dest(null);
      g.put(`movapd ${t}, ${s}`);
      g.put(`andpd ${t}, xmmword ptr [rip+sign_signs]`);
      g.put(`orpd ${t}, xmmword ptr [rip+sign_halves]`);
      g.put(`addsd ${t}, ${s}`);
      g.put(`cvttsd2si ${r}, ${t}`);
      g.put(`cmp ${r}, 1`);
      if (lab) g.put(`jo ${lab}`);
      return set(r);
    }
    if (x.c === "x") {
      const ins = { fadd: "addsd", fsub: "subsd", fmul: "mulsd", fdiv: "divsd" }[op];
      const comm = op === "fadd" || op === "fmul";
      let [p, q] = [a, b];
      if (comm && (p.a === "f" || (!dying(p) && dying(q)))) [p, q] = [q, p];
      let oq = g.op(q, st);
      const r = dest(p, oq.k === "r" && g.op(p, st).r !== oq.r ? [oq.r] : []);
      const op1 = g.op(p, st);
      if (op1.k !== "r" || op1.r !== r) this.load(g, "x", r, op1);
      oq = g.op(q, st);
      g.put(`${ins} ${r}, ${oq.k === "f" ? this.fp(g, oq.v) : oq.k === "s" ? `qword ptr ${mem(oq.off)}` : oq.r}`);
      return set(r);
    }
    if (op === "padd" || (!lab && (op === "add" || op === "sub"))) {
      const k = op === "padd" ? BigInt(e.k) : b.a === "i" ? (op === "sub" ? -b.v : b.v) : null;
      if (k !== null && imm32(k)) {
        const p = reg(a, "g", { hint: want.hint });
        const r = dest(a);
        g.put(r === p ? `${k < 0n && imm32(-k) ? "sub" : "add"} ${r}, ${k < 0n && imm32(-k) ? -k : k}` : `lea ${r}, ${plus(p, Number(k))}`);
        return set(r);
      }
      if (op === "add") {
        const [p, q] = [reg(a), reg(b)];
        const r = dest(dying(a) ? a : b);
        g.put(r === p ? `add ${r}, ${q}` : r === q ? `add ${r}, ${p}` : `lea ${r}, [${p}+${q}]`);
        return set(r);
      }
    }
    if (op === "add" || op === "sub" || op === "mul") {
      let [p, q] = [a, b];
      if (op !== "sub" && (p.a === "i" || (!dying(p) && dying(q) && q.a !== "i"))) [p, q] = [q, p];
      if (op === "mul" && q.a === "i" && imm32(q.v)) {
        const sh = !lab && q.v > 0n && (q.v & (q.v - 1n)) === 0n ? q.v.toString(2).length - 1 : 0;
        if (sh) {
          const s = reg(p);
          const r = dest(p);
          if (sh <= 3 && r !== s) g.put(`lea ${r}, [${s}*${1 << sh}]`);
          else {
            if (r !== s) g.put(`mov ${r}, ${s}`);
            g.put(`shl ${r}, ${sh}`);
          }
          return set(r);
        }
        const s = src(p);
        const r = dest(p);
        g.put(`imul ${r}, ${s}, ${hex(q.v)}`);
        if (lab) g.put(`jo ${lab}`);
        return set(r);
      }
      const y = src(q);
      const r = dest(p, [y].filter((s) => /^r\w+$/.test(s) && s !== g.op(p, st).r));
      const o = g.op(p, st);
      if (o.k !== "r" || o.r !== r) this.load(g, "g", r, o);
      g.put(`${op === "mul" ? "imul" : op} ${r}, ${y}`);
      if (lab) g.put(`jo ${lab}`);
      return set(r);
    }
    if (op === "and" || op === "or" || op === "xor") {
      const [p, q] = b.a !== "i" && !dying(a) && dying(b) ? [b, a] : [a, b];
      const y = src(q);
      const r = dest(p, [y].filter((s) => /^r\w+$/.test(s) && s !== g.op(p, st).r));
      this.move(g, r, g.op(p, st));
      g.put(`${op} ${r}, ${y}`);
      return set(r);
    }
    if (op === "not") {
      const r = dest(a);
      this.move(g, r, g.op(a, st));
      g.put(`not ${r}`);
      return set(r);
    }
    if (op === "shl" || op === "sar" || op === "shr") {
      if (b.a === "i") {
        const r = dest(a);
        this.move(g, r, g.op(a, st));
        if (b.v) g.put(`${op} ${r}, ${b.v}`);
        return set(r);
      }
      // 桁の数は cl に置く決まりなので、rcx に居る値は借りた所へ退ける。
      const [s, n] = [reg(a), reg(b)];
      const r = dest(a, ["rcx", n]);
      if (r !== s) g.put(`mov ${r}, ${s}`);
      let t = null;
      if (n !== "rcx") {
        if (kept.has("rcx")) {
          t = g.alloc("g", new Set([...busy, r]));
          g.put(`mov ${t}, rcx`);
        }
        g.put(`mov ecx, ${low(n)}`);
      }
      g.put(`${op} ${r}, cl`);
      if (t) g.put(`mov rcx, ${t}`);
      else if (n !== "rcx") for (const l of st.loc.values()) if (l.r === "rcx") l.r = null;
      return set(r);
    }
    if (op === "plen") {
      const p = src(a);
      const r = dest(b, [p].filter((s) => /^r\w+$/.test(s)));
      const o = g.op(b, st);
      if (o.k !== "r" || o.r !== r) this.load(g, "g", r, o);
      g.put(`sub ${r}, ${p}`);
      this.exact(g, r, e.k, busy);
      return set(r);
    }
    if (op === "pidx") {
      const p = reg(a);
      const i = reg(b);
      const r = dest(null);
      if ([1, 2, 4, 8].includes(e.k)) g.put(`lea ${r}, [${p}+${i}*${e.k}]`);
      else {
        const t = r === p ? g.alloc("g", busy) : r;
        g.put(`imul ${t}, ${i}, ${e.k}`);
        g.put(`lea ${r}, [${p}+${t}]`);
      }
      return set(r);
    }
    if (["div", "mod", "udiv", "umod"].includes(op)) return this.divide(g, e, x, { st, later, kept, busy, dest, reg, set, want, lab });
    throw new Error(`内部の誤り：x64 に無い計算 ${op}`);
  },
  // 割り切れる長さの割り算（k は要素の大きさ）。2 の冪は桁ずらし、残りの奇数は逆元を掛ける。
  exact(g, r, k, busy) {
    let s = 0;
    while (k % 2 === 0) (k /= 2), s++;
    if (s) g.put(`sar ${r}, ${s}`);
    if (k === 1) return;
    let inv = 1n;
    for (let i = 0; i < 6; i++) inv = BigInt.asUintN(64, inv * (2n - BigInt(k) * inv));
    const t = g.alloc("g", new Set([...busy, r]));
    g.put(`movabs ${t}, ${BigInt.asIntN(64, inv)}`);
    g.put(`imul ${r}, ${t}`);
  },

  // 0 へ切り捨てる割り算と余り。割る数が 0 でないことは、枝がもう見ている。
  divide(g, e, x, { st, later, kept, busy, dest, reg, set, want, lab }) {
    const mod = e.op === "mod" || e.op === "umod";
    const un = e.op[0] === "u";
    const [a, b] = e.args;
    const [ra, rb] = un ? [{ lo: 0n }, {}] : [e.ra, e.rb];
    const saved = [];
    const save = (r) => {
      if (!kept.has(r)) return;
      const t = g.alloc("g", new Set([...busy, "rax", "rdx", ...saved.map((s) => s[1])]));
      g.put(`mov ${t}, ${r}`);
      saved.push([r, t]);
      busy.add(t); // 退けた値は最後まで要る。割る数を段から読む先に選ばせない
    };
    const finish = (r) => {
      let d = r;
      if (saved.some(([s]) => s === r) || (want.avoid && want.avoid.has(r))) {
        d = dest(null, ["rax", "rdx", ...saved.map((s) => s[1])]);
        g.put(`mov ${d}, ${r}`);
      }
      for (const [r0, t] of saved) g.put(`mov ${r0}, ${t}`);
      // rax と rdx は割り算が書き換えた。段から読んでここに居た席は、段の方だけを覚えておく。
      for (const l of st.loc.values()) if ((l.r === "rax" || l.r === "rdx") && !saved.some(([s]) => s === l.r)) l.r = null;
      return set(d);
    };
    if (b.a === "i" && (!un || (b.v > 0n && (b.v & (b.v - 1n)) === 0n))) {
      const d = b.v;
      const abs = d < 0n ? -d : d;
      const pow = abs > (un ? 0n : 1n) && (abs & (abs - 1n)) === 0n ? BigInt(abs.toString(2).length - 1) : null;
      if (pow !== null && ra.lo >= 0n && (mod || d > 0n)) {
        const s = reg(a);
        const mask = abs - 1n;
        const r = dest(a);
        if (r !== s && !(mod && !imm32(mask))) g.put(`mov ${r}, ${s}`);
        if (!mod) g.put(`shr ${r}, ${pow}`);
        else if (imm32(mask)) g.put(`and ${r}, ${mask}`);
        else {
          const t = r === s ? g.alloc("g", busy) : r;
          g.put(`movabs ${t}, ${mask}`);
          g.put(`and ${r}, ${r === s ? t : s}`);
        }
        return set(r);
      }
      if (d === -1n) {
        const r = dest(a);
        if (mod) g.put(`mov ${low(r)}, 0`);
        else {
          const o = reg(a);
          if (o !== r) g.put(`mov ${r}, ${o}`);
          g.put(`neg ${r}`);
          if (lab) g.put(`jo ${lab}`);
        }
        return set(r);
      }
      // 字面で割る：逆数を掛けて上の 64 bit を取る。
      save("rax");
      save("rdx");
      let s = reg(a);
      if (s === "rax" || s === "rdx") {
        const t = g.alloc("g", new Set([...busy, "rax", "rdx", ...saved.map((v) => v[1])]));
        g.put(`mov ${t}, ${s}`);
        busy.add((s = t));
      }
      const { m, sh } = magic(d);
      g.put(`movabs rax, ${m}`);
      g.put(`imul ${s}`);
      if (d > 0n && m < 0n) g.put(`add rdx, ${s}`);
      if (d < 0n && m > 0n) g.put(`sub rdx, ${s}`);
      if (sh) g.put(`sar rdx, ${sh}`);
      if (ra.lo < 0n || d < 0n) {
        g.put("mov rax, rdx");
        g.put("shr rax, 63");
        g.put("add rdx, rax");
      }
      if (!mod) return finish("rdx");
      if (imm32(d)) g.put(`imul rdx, rdx, ${d}`);
      else {
        g.put(`movabs rax, ${d}`);
        g.put("imul rdx, rax");
      }
      g.put(`mov rax, ${s}`);
      g.put("sub rax, rdx");
      return finish("rax");
    }
    save("rax");
    save("rdx");
    const oa = g.op(a, st);
    let d = reg(b, "g", { avoid: this.divRegs });
    if (d === "rax" || d === "rdx") {
      const t = g.alloc("g", new Set([...busy, "rax", "rdx", ...saved.map((v) => v[1])]));
      g.put(`mov ${t}, ${d}`);
      busy.add((d = t));
    }
    const done = g.label();
    const slim = g.later(() => {
      g.put("xor edx, edx");
      g.put(`div ${low(d)}`);
      g.put(`jmp ${done}`);
    });
    if (!un && rb.lo <= -1n && rb.hi >= -1n && (lab || ra.lo === -(1n << 63n))) {
      const minus = g.later(() => {
        if (mod) g.put("mov edx, 0");
        else {
          this.move(g, "rax", oa);
          g.put("neg rax");
          if (lab && !saved.length) g.put(`jo ${lab}`);
          else if (lab) {
            g.put(`jno ${done}`);
            for (const [r0, t] of saved) g.put(`mov ${r0}, ${t}`);
            g.put(`jmp ${lab}`);
          }
        }
        g.put(`jmp ${done}`);
      });
      g.put(`cmp ${d}, -1`);
      g.put(`je ${minus}`);
    }
    this.move(g, "rax", oa);
    // 2つとも 32 bit に収まる時は、短い割り算で済む。
    g.put("mov rdx, rax");
    g.put(`or rdx, ${d}`);
    g.put("shr rdx, 32");
    g.put(`je ${slim}`);
    g.put(un ? "xor edx, edx" : "cqo");
    g.put(`${un ? "div" : "idiv"} ${d}`);
    g.mark(done);
    return finish(mod ? "rdx" : "rax");
  },

  // ---- 器のスタック
  pushTop(g, p, st) {
    let i = st.slots.indexOf(null);
    if (i >= 0) g.put(`mov qword ptr ${mem(this.slotOff(st.frame, i))}, r15`);
    else {
      i = st.slots.length;
      g.put("push r15");
      st.slots.push(null);
    }
    st.slots[i] = p.id;
    st.loc.set(p.id, { p, r: null, s: i });
  },
  top: "r15",
  pushArena(g, p, st) {
    g.put("push qword ptr [rip+sign_arena]");
    st.loc.set(p.id, { p, r: null, s: st.slots.length });
    st.slots.push(p.id);
  },
  writeArena(g, p, st) {
    const l = st.loc.get(p.id);
    if (l.s === null) return g.put(`mov qword ptr [rip+sign_arena], ${l.r}`);
    g.put(`movsd xmm15, qword ptr ${mem(this.slotOff(st.frame, l.s))}`);
    return g.put("movsd qword ptr [rip+sign_arena], xmm15");
  },
  readTop: (g, r) => g.put(`mov ${r}, r15`),
  writeTop(g, o) {
    this.load(g, "g", "r15", o);
  },
  bumpTop: (g, n) => g.put(`add r15, ${n}`),
  alignTop(g) {
    g.put("add r15, 7");
    g.put("and r15, -8");
  },
  cmpTop(g, p, st) {
    const o = g.op({ a: "v", p }, st);
    g.put(`cmp r15, ${o.k === "s" ? `qword ptr ${mem(o.off)}` : o.r}`);
    return ["e", "ne"];
  },
  storeTop(g, y, cell, off, st, live) {
    const o = g.op(y, st);
    const m = plus("r15", off);
    if (cell.size === 1) {
      const r = o.k === "i" ? null : g.reg(y, "g", st, g.keep(st, live));
      return g.put(`mov byte ptr ${m}, ${r ? byte(r) : o.v}`);
    }
    if (cell.size === 4) return g.put(`mov dword ptr ${m}, ${o.k === "i" ? o.v : low(g.reg(y, "g", st, g.keep(st, live)))}`);
    if (o.k === "i" && imm32(o.v)) return g.put(`mov qword ptr ${m}, ${hex(o.v)}`);
    const c = g.classOf(y);
    const r = g.reg(y, c, st, g.keep(st, live));
    return g.put(c === "x" ? `movsd qword ptr ${m}, ${r}` : `mov qword ptr ${m}, ${r}`);
  },
  // 短い字面は、読まずに直に置く。
  appendText(g, data, p, e) {
    const bytes = bytesOf([...data.values()].find((d) => d.label === p.label).cells).subarray(p.off, e.off);
    let i = 0;
    const put = (n) => {
      const v = n === 8 ? bytes.readBigInt64LE(i) : BigInt(n === 4 ? bytes.readInt32LE(i) : n === 2 ? bytes.readUInt16LE(i) : bytes[i]);
      const m = plus("r15", i);
      if (n === 8 && !imm32(v)) {
        g.put(`mov dword ptr ${m}, ${bytes.readInt32LE(i)}`);
        g.put(`mov dword ptr ${plus("r15", i + 4)}, ${bytes.readInt32LE(i + 4)}`);
      } else g.put(`mov ${{ 8: "qword", 4: "dword", 2: "word", 1: "byte" }[n]} ptr ${m}, ${v}`);
      i += n;
    };
    for (const n of [8, 4, 2, 1]) while (bytes.length - i >= n) put(n);
    this.bumpTop(g, bytes.length);
  },

  // ---- ファイルの形
  head: () => ["\t.intel_syntax noprefix", "\t.text"],
  // 定義と根の行を、書いた順に走らせる。定義の答えは、置き場（語の並びと、終わりに在るかどうか）へ置く。
  entry(g, all) {
    g.put("\t.globl sign_main", true);
    g.mark("sign_main");
    for (const s of all) {
      g.put(`lea rdi, [rip+${s.global ? `init${s.id}` : g.name(s)}]`);
      g.put(`call ${s.global ? "sign_define" : "sign_row"}`);
    }
    g.put("ret");
    for (const s of all) if (s.global) this.define(g, s);
  },
  define(g, s) {
    const l = `g${s.id}`;
    const cs = g.wordsOf(s.ret);
    const has = (v) => g.put(`mov qword ptr [rip+${l}+${8 * cs.length}], ${v}`);
    g.mark(`init${s.id}`);
    if (s.ret.k === "list" && s.append) {
      this.alignTop(g);
      g.put(`mov qword ptr [rip+${l}], r15`);
      g.put(`call ${g.name(s)}`);
      g.put(`mov qword ptr [rip+${l}+8], r15`);
      g.put(`sub r15, qword ptr [rip+${l}]`);
      has("r15");
      g.put(`mov r15, qword ptr [rip+${l}+8]`);
      return g.put("ret");
    }
    g.put(`call ${g.name(s)}`);
    const skip = s.flag ? g.label() : null;
    if (skip) g.put(`jo ${skip}`);
    g.retRegs(cs).forEach((r, i) => (typeof r === "number" ? this.copy64(g, `[rip+${l}+${8 * i}]`, this.areaMem(g, r)) : this.put64(g, `[rip+${l}+${8 * i}]`, { k: "r", r })));
    has(s.ret.k === "list" ? "rax" : 1);
    if (skip) g.mark(skip);
    return g.put("ret");
  },
};
