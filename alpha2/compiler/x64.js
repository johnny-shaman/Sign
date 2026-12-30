/**
 * x86-64（Linux、GNU as の Intel 記法）。演算子を命令へ写す所だけを持つ。
 *
 * rsp が呼び出しのスタック、r15 が器のスタックの端。ほかの 14 本は全部、値の席に使う。守るレジスタは無い（codegen.js の頭）。
 * 溢れの検査は、計算した命令の旗をそのまま見る `jo` の1つ。
 */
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
  stop(g, l) {
    g.put(`lea rdi, [rip+${l}]`);
    g.put(`lea rsi, [rip+${l}.end]`);
    g.put("call sign_stop");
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
    let [a, b] = e.args;
    let { op } = e;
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
    const cc = (e.c === "p" ? PC : CC)[op];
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
      g.put(e.c === "x" ? `movsd ${r}, qword ptr ${m}` : e.size === 1 ? `movzx ${low(r)}, byte ptr ${m}` : `mov ${r}, qword ptr ${m}`);
      return set(r);
    }
    if (e.t.k === "float") {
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
        g.put(r === p ? `${k < 0n ? "sub" : "add"} ${r}, ${k < 0n ? -k : k}` : `lea ${r}, ${plus(p, Number(k))}`);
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
    if (op === "div" || op === "mod") return this.divide(g, e, x, { st, later, kept, busy, dest, reg, set, want, lab });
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
    const mod = e.op === "mod";
    const [a, b] = e.args;
    const { ra, rb } = e;
    const saved = [];
    const save = (r) => {
      if (!kept.has(r)) return;
      const t = g.alloc("g", new Set([...busy, "rax", "rdx", ...saved.map((s) => s[1])]));
      g.put(`mov ${t}, ${r}`);
      saved.push([r, t]);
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
    if (b.a === "i") {
      const d = b.v;
      const abs = d < 0n ? -d : d;
      const pow = abs > 1n && (abs & (abs - 1n)) === 0n ? BigInt(abs.toString(2).length - 1) : null;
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
    if (rb.lo <= -1n && rb.hi >= -1n && (lab || ra.lo === -(1n << 63n))) {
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
    g.put("cqo");
    g.put(`idiv ${d}`);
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
    const o = l.s === null ? null : `qword ptr ${mem(this.slotOff(st.frame, l.s))}`;
    // 答えのレジスタが決まる前なので、使っていない1本を借りる。
    const r = g.alloc("g", g.keep(st, st.loc.keys()));
    if (o) g.put(`mov ${r}, ${o}`);
    g.put(`mov qword ptr [rip+sign_arena], ${o ? r : l.r}`);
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
    if (o.k === "i" && imm32(o.v)) return g.put(`mov qword ptr ${m}, ${hex(o.v)}`);
    const c = g.classOf(y);
    const r = g.reg(y, c, st, g.keep(st, live));
    return g.put(c === "x" ? `movsd qword ptr ${m}, ${r}` : `mov qword ptr ${m}, ${r}`);
  },
  // 短い字面は、読まずに直に置く。
  appendText(g, data, p, e, st, live) {
    const bytes = bytesOf([...data.values()].find((d) => d.label === p.label).cells).subarray(p.off, e.off);
    let i = 0;
    const put = (n) => {
      const v = n === 8 ? bytes.readBigInt64LE(i) : BigInt(n === 4 ? bytes.readInt32LE(i) : n === 2 ? bytes.readUInt16LE(i) : bytes[i]);
      const m = plus("r15", i);
      if (n === 8 && !imm32(v)) {
        const t = g.alloc("g", g.keep(st, live));
        g.put(`movabs ${t}, ${v}`);
        g.put(`mov qword ptr ${m}, ${t}`);
      } else g.put(`mov ${{ 8: "qword", 4: "dword", 2: "word", 1: "byte" }[n]} ptr ${m}, ${v}`);
      i += n;
    };
    for (const n of [8, 4, 2, 1]) while (bytes.length - i >= n) put(n);
    this.bumpTop(g, bytes.length);
  },

  // ---- ファイルの形
  head: () => ["\t.intel_syntax noprefix", "\t.text"],
  entry(g, globals, rows) {
    g.put("\t.globl sign_main", true);
    g.mark("sign_main");
    for (const s of globals) {
      const l = `g${s.id}`;
      if (s.ret.k === "list" && s.append) {
        this.alignTop(g);
        g.put(`mov qword ptr [rip+${l}], r15`);
        g.put(`call ${g.name(s)}`);
        g.put(`mov qword ptr [rip+${l}+8], r15`);
        continue;
      }
      g.put(`call ${g.name(s)}`);
      const skip = s.flag ? g.label() : null;
      if (skip) g.put(`jo ${skip}`);
      const cs = g.wordsOf(s.ret);
      const n = { g: 0, x: 0 };
      cs.forEach((c, i) => g.put(`${c === "x" ? "movsd" : "mov"} qword ptr [rip+${l}+${8 * i}], ${this.rets[c][n[c]++]}`));
      if (skip) {
        g.put(`mov qword ptr [rip+${l}+${8 * cs.length}], 1`);
        g.mark(skip);
      }
    }
    for (const s of rows) {
      g.put(`lea rdi, [rip+${g.name(s)}]`);
      g.put("call sign_row");
    }
    g.put("ret");
  },
  data(g, data, floats, stops, globals) {
    g.put("\t.section .rodata", true);
    for (const d of data.values()) {
      const b = bytesOf(d.cells);
      if (d.cells.some((c) => c.size === 8)) g.put("\t.p2align 3", true);
      g.mark(d.label);
      for (let i = 0; i < b.length; i += 16) g.put(`.byte ${[...b.subarray(i, i + 16)].join(", ")}`);
    }
    if (floats.size) g.put("\t.p2align 3", true);
    for (const [key, f] of floats) {
      g.mark(f.label);
      g.put(`.quad 0x${Buffer.from(key, "hex").readBigUInt64LE(0).toString(16)}   # ${f.v}`);
    }
    for (const [why, l] of stops) {
      g.mark(l);
      g.put(`.byte ${[...Buffer.from(why, "utf8")].join(", ")}`);
      g.mark(`${l}.end`);
    }
    if (!globals.length) return;
    g.put("\t.bss", true);
    g.put("\t.p2align 3", true);
    for (const s of globals) {
      g.mark(`g${s.id}`);
      g.put(`.zero ${8 * (g.wordsOf(s.ret).length + 1)}`);
    }
  },
};

/** 置いてある字面のバイト列（どちらの的もリトルエンディアン）。 */
export function bytesOf(cells) {
  const out = [];
  for (const c of cells) {
    if (c.size === 1) out.push(Buffer.from([Number(c.v)]));
    else {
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
