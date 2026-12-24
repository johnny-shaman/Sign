/**
 * Phase files (2026-12-12, designer direction: compiler
 * intermediate results written to files one by one).
 *
 * The stage1 -> codegen cut: stage1's live output
 * (defs, pats, sig, tab) is serialized structure-aware
 * into a word stream (FileStream "words" mode holds it),
 * and rebuilt into a fresh heap where genModule2 runs.
 * Only live records cross; the bump heap's dead copies
 * stay behind, so peak heap becomes the larger phase
 * instead of the sum of both phases' garbage.
 *
 * Structure-aware, never pointer-guessing: tree literals
 * such as 65536 and 4294967296 lie inside heap range, so
 * a generic graph copy would silently remap scalars.
 * Every shape here is the mini convention as written in
 * parser.sn / front.sn; an unknown tag or shape throws
 * loudly rather than approximating.
 *
 * Shapes (mini convention, records [len, slots...]):
 *   cons(T)  cell len2 [head, rest]; terminator scalar 0
 *            or vessel len1 [0] (form preserved)
 *   def      [id, params flat record, body tree]
 *   patEntry scalar 0 (struct) or vessel len1 [seatCons]
 *   seat     [2 id] | [13 id] | [14 cons(seat)] | [28 id defaultTree]
 *   sigEntry [id, arity] | [id, arity, size, assertCons]
 *   assert   cons([mouth, cons([len, kind])])
 *   tab      cons(cons(code))
 *   tree     tags per parser.sn (0..22 as dispatched)
 */

export interface Stage1Roots {
  defs: bigint;
  pats: bigint;
  sig: bigint;
  tab: bigint;
}

const VERSION = 1n;

class Reader {
  private view: DataView;
  constructor(private memory: { buffer: ArrayBuffer }) {
    this.view = new DataView(memory.buffer);
  }
  len(addr: bigint): number {
    return Number(this.view.getBigInt64(Number(addr), true));
  }
  slot(addr: bigint, i: number): bigint {
    return this.view.getBigInt64(Number(addr) + 8 * (i + 1), true);
  }
  record(addr: bigint, what: string): bigint[] {
    if (addr < 65536n || addr % 8n !== 0n) throw new Error(`phaseio: ${what} is not a record address (${addr})`);
    const n = this.len(addr);
    if (n < 0 || n > 1_000_000) throw new Error(`phaseio: ${what} has implausible length ${n}`);
    return Array.from({ length: n }, (_, i) => this.slot(addr, i));
  }
}

/** Serialize stage1's live output to content words
 *  (the FileStream region length word is the stream's). */
export function serializeStage1(
  memory: { buffer: ArrayBuffer },
  roots: Stage1Roots,
  options?: { pats?: "vessel" | "seats" },
): bigint[] {
  const r = new Reader(memory);
  const out: bigint[] = [VERSION];

  const cons = (addr: bigint, what: string, item: (head: bigint) => void): void => {
    // First pass counts, so the stream is count-prefixed;
    // terminator form (0 scalar / [0] vessel) is kept.
    const heads: bigint[] = [];
    let cell = addr;
    let terminator = 0n;
    for (;;) {
      if (cell === 0n) { terminator = 0n; break; }
      const slots = r.record(cell, what);
      if (slots.length === 1 && slots[0] === 0n) { terminator = 1n; break; }
      if (slots.length !== 2) throw new Error(`phaseio: ${what} cons cell length ${slots.length}`);
      heads.push(slots[0] as bigint);
      cell = slots[1] as bigint;
    }
    out.push(BigInt(heads.length), terminator);
    for (const head of heads) item(head);
  };

  const tree = (addr: bigint): void => {
    const s = r.record(addr, "tree");
    const tag = s[0] as bigint;
    out.push(tag);
    const sub = (i: number): void => tree(s[i] as bigint);
    const scalar = (i: number): void => { out.push(s[i] as bigint); };
    switch (Number(tag)) {
      case 0: case 1: case 2: case 20: case 21: case 22:
        if (s.length !== (tag === 20n ? 3 : 2)) throw new Error(`phaseio: tree tag ${tag} length ${s.length}`);
        for (let i = 1; i < s.length; i++) scalar(i);
        break;
      case 3: case 7: case 19: // [tag, op, left, right]
        if (s.length !== 4) throw new Error(`phaseio: tree tag ${tag} length ${s.length}`);
        scalar(1); sub(2); sub(3);
        break;
      case 8: case 9: // [tag, left, right]
        if (s.length !== 3) throw new Error(`phaseio: tree tag ${tag} length ${s.length}`);
        sub(1); sub(2);
        break;
      case 4: case 23: // [tag, fid, args cons]
        if (s.length !== 3) throw new Error(`phaseio: call tree length ${s.length}`);
        scalar(1); cons(s[2] as bigint, "call args", (a) => tree(a));
        break;
      case 5: case 6: // [tag, target, scalar position]
        if (s.length !== 3) throw new Error(`phaseio: get tree length ${s.length}`);
        sub(1); scalar(2);
        break;
      case 10: // [10, rows cons]
        if (s.length !== 2) throw new Error(`phaseio: block tree length ${s.length}`);
        cons(s[1] as bigint, "block rows", (row) => tree(row));
        break;
      case 11: // [11, condition, value]
        if (s.length !== 3) throw new Error(`phaseio: branch row length ${s.length}`);
        sub(1); sub(2);
        break;
      case 12: case 15: // [tag, inner]
        if (s.length !== 2) throw new Error(`phaseio: tree tag ${tag} length ${s.length}`);
        sub(1);
        break;
      case 16: case 17: // [tag, items cons]
        if (s.length !== 2) throw new Error(`phaseio: construct tree length ${s.length}`);
        cons(s[1] as bigint, "construct items", (item) => tree(item));
        break;
      case 18: // [18, target, lo, hi]
        if (s.length !== 4) throw new Error(`phaseio: bounded slice length ${s.length}`);
        sub(1); sub(2); sub(3);
        break;
      default:
        throw new Error(`phaseio: unknown tree tag ${tag} (refused, not approximated)`);
    }
  };

  const seat = (addr: bigint): void => {
    const s = r.record(addr, "seat pattern");
    const tag = s[0] as bigint;
    out.push(tag);
    if (tag === 2n || tag === 13n || tag === 15n) {
      if (s.length !== 2) throw new Error(`phaseio: seat tag ${tag} length ${s.length}`);
      out.push(s[1] as bigint);
    } else if (tag === 16n) {
      if (s.length !== 4) throw new Error(`phaseio: byLength seat length ${s.length}`);
      out.push(s[1] as bigint, s[2] as bigint);
      cons(s[3] as bigint, "byLength seat shapes", (pair) => {
        const ps = r.record(pair, "shape pair");
        if (ps.length !== 2) throw new Error(`phaseio: shape pair length ${ps.length}`);
        out.push(ps[0] as bigint, ps[1] as bigint);
      });
    } else if (tag === 14n) {
      if (s.length !== 2) throw new Error(`phaseio: bracket seat length ${s.length}`);
      cons(s[1] as bigint, "bracket seat elements", (el) => seat(el));
    } else if (tag === 28n) {
      if (s.length !== 3) throw new Error(`phaseio: default seat length ${s.length}`);
      out.push(s[1] as bigint);
      tree(s[2] as bigint);
    } else {
      throw new Error(`phaseio: unknown seat tag ${tag} (refused, not approximated)`);
    }
  };

  cons(roots.defs, "defs", (def) => {
    const s = r.record(def, "def");
    if (s.length !== 3) throw new Error(`phaseio: def length ${s.length}`);
    out.push(s[0] as bigint);
    const params = r.record(s[1] as bigint, "def params");
    out.push(BigInt(params.length), ...params);
    tree(s[2] as bigint);
  });

  cons(roots.pats, "pats", (entry) => {
    if (entry === 0n) { out.push(0n); return; }
    const s = r.record(entry, "pat entry");
    if (options?.pats === "seats") {
      // Analysis pats (asPats/roPats/rwPats output): the entry
      // is the seat cons itself, or the [0] empty vessel.
      if (s.length === 1 && s[0] === 0n) { out.push(0n); return; }
      out.push(1n);
      cons(entry, "pat seats", (el) => seat(el));
      return;
    }
    if (s.length !== 1) throw new Error(`phaseio: pat entry length ${s.length}`);
    out.push(1n);
    cons(s[0] as bigint, "pat seats", (el) => seat(el));
  });

  cons(roots.sig, "sig", (entry) => {
    const s = r.record(entry, "sig entry");
    out.push(BigInt(s.length));
    if (s.length === 2) {
      out.push(s[0] as bigint, s[1] as bigint);
    } else if (s.length === 6 || s.length === 7 || s.length === 8) {
      out.push(...(s as bigint[]));
    } else if (s.length === 4 || s.length === 5) {
      out.push(s[0] as bigint, s[1] as bigint, s[2] as bigint);
      cons(s[3] as bigint, "sig assertions", (a) => {
        const as = r.record(a, "assertion");
        if (as.length !== 2) throw new Error(`phaseio: assertion length ${as.length}`);
        out.push(as[0] as bigint);
        cons(as[1] as bigint, "assertion shapes", (pair) => {
          const ps = r.record(pair, "shape pair");
          if (ps.length !== 2) throw new Error(`phaseio: shape pair length ${ps.length}`);
          out.push(ps[0] as bigint, ps[1] as bigint);
        });
      });
      if (s.length === 5) out.push(s[4] as bigint);
    } else {
      throw new Error(`phaseio: sig entry length ${s.length}`);
    }
  });

  cons(roots.tab, "tab", (codes) => {
    cons(codes, "tab codes", (code) => { out.push(code); });
  });

  return out;
}

/** Rebuild stage1's output into a fresh heap starting at
 *  `base` (bump allocation, same record shapes). Answers
 *  the roots and the new heap top; the caller points the
 *  module's heapTop global there before genModule2. */
export function deserializeStage1(
  memory: { buffer: ArrayBuffer },
  words: readonly bigint[],
  base = 65536n,
  options?: { pats?: "vessel" | "seats" },
): { roots: Stage1Roots; top: bigint } {
  const view = new DataView(memory.buffer);
  let at = 0;
  const next = (): bigint => {
    if (at >= words.length) throw new Error("phaseio: word stream ended early (refused)");
    return words[at++] as bigint;
  };
  if (next() !== VERSION) throw new Error("phaseio: unknown phase-file version (refused)");

  let top = base;
  const alloc = (slots: readonly bigint[]): bigint => {
    const addr = top;
    top += 8n * BigInt(slots.length + 1);
    if (Number(top) > memory.buffer.byteLength) throw new Error("phaseio: rebuilt heap exceeds memory (refused)");
    view.setBigInt64(Number(addr), BigInt(slots.length), true);
    slots.forEach((v, i) => view.setBigInt64(Number(addr) + 8 * (i + 1), v, true));
    return addr;
  };

  const cons = (item: () => bigint): bigint => {
    const count = Number(next());
    const terminator = next();
    if (count < 0 || (terminator !== 0n && terminator !== 1n)) throw new Error("phaseio: bad cons header (refused)");
    const heads = Array.from({ length: count }, () => item());
    let rest = terminator === 1n ? alloc([0n]) : 0n;
    for (let i = heads.length - 1; i >= 0; i--) rest = alloc([heads[i] as bigint, rest]);
    return rest;
  };

  const tree = (): bigint => {
    const tag = next();
    switch (Number(tag)) {
      case 0: case 1: case 2: case 21: case 22:
        return alloc([tag, next()]);
      case 20:
        return alloc([tag, next(), next()]);
      case 3: case 7: case 19: {
        const op = next(); const l = tree(); const rgt = tree();
        return alloc([tag, op, l, rgt]);
      }
      case 8: case 9: case 11: {
        const l = tree(); const rgt = tree();
        return alloc([tag, l, rgt]);
      }
      case 4: case 23: {
        const fid = next(); const args = cons(tree);
        return alloc([tag, fid, args]);
      }
      case 5: case 6: {
        const target = tree(); const pos = next();
        return alloc([tag, target, pos]);
      }
      case 10: case 16: case 17: {
        const items = cons(tree);
        return alloc([tag, items]);
      }
      case 12: case 15:
        return alloc([tag, tree()]);
      case 18: {
        const target = tree(); const lo = tree(); const hi = tree();
        return alloc([tag, target, lo, hi]);
      }
      default:
        throw new Error(`phaseio: unknown tree tag ${tag} in phase file (refused)`);
    }
  };

  const seat = (): bigint => {
    const tag = next();
    if (tag === 2n || tag === 13n || tag === 15n) return alloc([tag, next()]);
    if (tag === 16n) {
      const h = next(); const t = next();
      const shapes = cons(() => alloc([next(), next()]));
      return alloc([tag, h, t, shapes]);
    }
    if (tag === 14n) return alloc([tag, cons(seat)]);
    if (tag === 28n) { const id = next(); return alloc([tag, id, tree()]); }
    throw new Error(`phaseio: unknown seat tag ${tag} in phase file (refused)`);
  };

  const defs = cons(() => {
    const id = next();
    const paramCount = Number(next());
    if (paramCount < 0) throw new Error("phaseio: bad params length (refused)");
    const params = alloc(Array.from({ length: paramCount }, () => next()));
    const body = tree();
    return alloc([id, params, body]);
  });

  const pats = cons(() => {
    const kind = next();
    if (kind === 0n) return options?.pats === "seats" ? alloc([0n]) : 0n;
    if (kind !== 1n) throw new Error("phaseio: bad pat entry kind (refused)");
    const seats = cons(seat);
    return options?.pats === "seats" ? seats : alloc([seats]);
  });

  const sig = cons(() => {
    const length = next();
    if (length === 2n) return alloc([next(), next()]);
    if (length === 6n || length === 7n || length === 8n) return alloc(Array.from({ length: Number(length) }, () => next()));
    if (length !== 4n && length !== 5n) throw new Error(`phaseio: sig entry length ${length} in phase file (refused)`);
    const id = next(); const arity = next(); const size = next();
    const assertions = cons(() => {
      const mouth = next();
      const shapes = cons(() => alloc([next(), next()]));
      return alloc([mouth, shapes]);
    });
    return length === 5n ? alloc([id, arity, size, assertions, next()]) : alloc([id, arity, size, assertions]);
  });

  const tab = cons(() => cons(() => next()));

  if (at !== words.length) throw new Error(`phaseio: ${words.length - at} trailing words in phase file (refused)`);
  return { roots: { defs, pats, sig, tab }, top };
}

/**
 * Per-module cut inside stage1 (2026-12-12): each module's
 * package expansion runs in its own fresh heap and crosses
 * as a phase file; the merge below joins them in import
 * order. Name ids are tab positions and depend on lex
 * order, so ids are remapped by name into one global tab.
 * Defs are first-wins by name (standing duplicate rule);
 * a duplicate def or pat that differs after remapping, or
 * a sig arity conflict, throws loudly — the merge never
 * silently picks between different meanings. Eta synthetic
 * seat ids (beyond the tab) are remapped per input and
 * alpha-normalized when duplicates are compared.
 */

export interface PhaseCons<T> { items: T[]; terminator: 0 | 1 }
export interface PhaseTree {
  tag: number;
  /** scalar slots in order (op, position, literal parts, call fid, name id) */
  scalars: bigint[];
  /** subtree slots in order */
  subs: PhaseTree[];
  /** cons slot where the tag carries one (call args, rows, items) */
  cons?: PhaseCons<PhaseTree>;
}
export interface PhaseSeat { tag: number; id?: bigint; seats?: PhaseCons<PhaseSeat>; h?: bigint; t?: bigint; shapes?: PhaseCons<[bigint, bigint]>; def?: PhaseTree }
export interface PhaseDef { id: bigint; params: bigint[]; body: PhaseTree }
export interface PhaseSig {
  id: bigint; arity: bigint;
  size?: bigint;
  assertions?: PhaseCons<{ mouth: bigint; shapes: PhaseCons<[bigint, bigint]> }>;
  count?: bigint;
  raw?: bigint; mask?: bigint; rel?: bigint; proj?: bigint; dmask?: bigint;
}
export interface Stage1Data {
  defs: PhaseCons<PhaseDef>;
  pats: PhaseCons<PhaseCons<PhaseSeat> | null>;
  sig: PhaseCons<PhaseSig>;
  tab: PhaseCons<PhaseCons<bigint>>;
}

class WordReader {
  at = 0;
  constructor(private words: readonly bigint[]) {}
  next(): bigint {
    if (this.at >= this.words.length) throw new Error("phaseio: word stream ended early (refused)");
    return this.words[this.at++] as bigint;
  }
  cons<T>(item: () => T): PhaseCons<T> {
    const count = Number(this.next());
    const terminator = this.next();
    if (count < 0 || (terminator !== 0n && terminator !== 1n)) throw new Error("phaseio: bad cons header (refused)");
    return { items: Array.from({ length: count }, item), terminator: Number(terminator) as 0 | 1 };
  }
  tree(): PhaseTree {
    const tag = Number(this.next());
    const t: PhaseTree = { tag, scalars: [], subs: [] };
    switch (tag) {
      case 0: case 1: case 2: case 21: case 22:
        t.scalars.push(this.next()); break;
      case 20:
        t.scalars.push(this.next(), this.next()); break;
      case 3: case 7: case 19:
        t.scalars.push(this.next()); t.subs.push(this.tree(), this.tree()); break;
      case 8: case 9: case 11:
        t.subs.push(this.tree(), this.tree()); break;
      case 4: case 23:
        t.scalars.push(this.next()); t.cons = this.cons(() => this.tree()); break;
      case 5: case 6:
        t.subs.push(this.tree()); t.scalars.push(this.next()); break;
      case 10: case 16: case 17:
        t.cons = this.cons(() => this.tree()); break;
      case 12: case 15:
        t.subs.push(this.tree()); break;
      case 18:
        t.subs.push(this.tree(), this.tree(), this.tree()); break;
      default:
        throw new Error(`phaseio: unknown tree tag ${tag} in phase file (refused)`);
    }
    return t;
  }
  seat(): PhaseSeat {
    const tag = Number(this.next());
    if (tag === 2 || tag === 13 || tag === 15) return { tag, id: this.next() };
    if (tag === 16) {
      const h = this.next(); const t = this.next();
      const shapes = this.cons<[bigint, bigint]>(() => [this.next(), this.next()]);
      return { tag, h, t, shapes };
    }
    if (tag === 14) return { tag, seats: this.cons(() => this.seat()) };
    if (tag === 28) { const id = this.next(); return { tag, id, def: this.tree() }; }
    throw new Error(`phaseio: unknown seat tag ${tag} in phase file (refused)`);
  }
}

/** Decode phase-file words into structured stage1 data. */
export function decodeStage1(words: readonly bigint[]): Stage1Data {
  const r = new WordReader(words);
  if (r.next() !== VERSION) throw new Error("phaseio: unknown phase-file version (refused)");
  const defs = r.cons<PhaseDef>(() => {
    const id = r.next();
    const paramCount = Number(r.next());
    if (paramCount < 0) throw new Error("phaseio: bad params length (refused)");
    const params = Array.from({ length: paramCount }, () => r.next());
    return { id, params, body: r.tree() };
  });
  const pats = r.cons<PhaseCons<PhaseSeat> | null>(() => {
    const kind = r.next();
    if (kind === 0n) return null;
    if (kind !== 1n) throw new Error("phaseio: bad pat entry kind (refused)");
    return r.cons(() => r.seat());
  });
  const sig = r.cons<PhaseSig>(() => {
    const length = r.next();
    if (length === 2n) return { id: r.next(), arity: r.next() };
    if (length === 6n || length === 7n || length === 8n) return { id: r.next(), arity: r.next(), size: r.next(), raw: r.next(), mask: r.next(), rel: r.next(), proj: length >= 7n ? r.next() : 0n, ...(length === 8n ? { dmask: r.next() } : {}) };
    if (length !== 4n && length !== 5n) throw new Error(`phaseio: sig entry length ${length} in phase file (refused)`);
    const id = r.next(); const arity = r.next(); const size = r.next();
    const assertions = r.cons(() => {
      const mouth = r.next();
      const shapes = r.cons<[bigint, bigint]>(() => [r.next(), r.next()]);
      return { mouth, shapes };
    });
    return length === 5n ? { id, arity, size, assertions, count: r.next() } : { id, arity, size, assertions };
  });
  const tab = r.cons<PhaseCons<bigint>>(() => r.cons(() => r.next()));
  if (r.at !== words.length) throw new Error(`phaseio: ${words.length - r.at} trailing words in phase file (refused)`);
  return { defs, pats, sig, tab };
}

/** Encode structured stage1 data back to phase-file words.
 *  Pat seat cons terminator is not carried in Stage1Data
 *  (seats list only); it re-encodes as scalar-0 terminator,
 *  matching how pat seats are built. Tab code cons likewise. */
export function encodeStage1(data: Stage1Data): bigint[] {
  const out: bigint[] = [VERSION];
  const cons = <T,>(c: PhaseCons<T>, item: (v: T) => void): void => {
    out.push(BigInt(c.items.length), BigInt(c.terminator));
    for (const v of c.items) item(v);
  };
  const tree = (t: PhaseTree): void => {
    out.push(BigInt(t.tag));
    switch (t.tag) {
      case 0: case 1: case 2: case 20: case 21: case 22:
        out.push(...t.scalars); break;
      case 3: case 7: case 19:
        out.push(t.scalars[0] as bigint); tree(t.subs[0] as PhaseTree); tree(t.subs[1] as PhaseTree); break;
      case 8: case 9: case 11:
        tree(t.subs[0] as PhaseTree); tree(t.subs[1] as PhaseTree); break;
      case 4: case 23:
        out.push(t.scalars[0] as bigint); cons(t.cons as PhaseCons<PhaseTree>, tree); break;
      case 5: case 6:
        tree(t.subs[0] as PhaseTree); out.push(t.scalars[0] as bigint); break;
      case 10: case 16: case 17:
        cons(t.cons as PhaseCons<PhaseTree>, tree); break;
      case 12: case 15:
        tree(t.subs[0] as PhaseTree); break;
      case 18:
        tree(t.subs[0] as PhaseTree); tree(t.subs[1] as PhaseTree); tree(t.subs[2] as PhaseTree); break;
      default:
        throw new Error(`phaseio: unknown tree tag ${t.tag} (refused, not approximated)`);
    }
  };
  const seat = (s: PhaseSeat): void => {
    out.push(BigInt(s.tag));
    if (s.tag === 2 || s.tag === 13 || s.tag === 15) out.push(s.id as bigint);
    else if (s.tag === 16) {
      out.push(s.h as bigint, s.t as bigint);
      cons(s.shapes as PhaseCons<[bigint, bigint]>, (pair) => out.push(pair[0], pair[1]));
    }
    else if (s.tag === 14) cons(s.seats as PhaseCons<PhaseSeat>, seat);
    else if (s.tag === 28) { out.push(s.id as bigint); tree(s.def as PhaseTree); }
    else throw new Error(`phaseio: unknown seat tag ${s.tag} (refused, not approximated)`);
  };
  cons(data.defs, (d) => {
    out.push(d.id, BigInt(d.params.length), ...d.params);
    tree(d.body);
  });
  cons(data.pats, (p) => {
    if (p === null) { out.push(0n); return; }
    out.push(1n);
    cons(p, seat);
  });
  cons(data.sig, (s) => {
    if (s.size === undefined) { out.push(2n, s.id, s.arity); return; }
    if (s.raw !== undefined) { if (s.dmask !== undefined) out.push(8n, s.id, s.arity, s.size, s.raw, s.mask as bigint, s.rel as bigint, (s.proj ?? 0n) as bigint, s.dmask); else out.push(7n, s.id, s.arity, s.size, s.raw, s.mask as bigint, s.rel as bigint, (s.proj ?? 0n) as bigint); return; }
    out.push(s.count === undefined ? 4n : 5n, s.id, s.arity, s.size);
    cons(s.assertions as PhaseCons<{ mouth: bigint; shapes: PhaseCons<[bigint, bigint]> }>, (a) => {
      out.push(a.mouth);
      cons(a.shapes, (pair) => out.push(pair[0], pair[1]));
    });
    if (s.count !== undefined) out.push(s.count);
  });
  cons(data.tab, (codes) => cons(codes, (c) => out.push(c)));
  return out;
}

/** Merge per-module stage1 phase files in import order.
 *  First def of a name wins; duplicates must agree. */
export function mergeStage1(
  inputs: readonly (readonly bigint[])[],
  options?: { stubInputs?: readonly boolean[] },
): bigint[] {
  const datas = inputs.map(decodeStage1);
  // Global tab: union of names by code sequence, first appearance.
  const globalTab: bigint[][] = [];
  const globalId = new Map<string, bigint>();
  const nameKey = (codes: readonly bigint[]): string => codes.join(",");
  for (const data of datas) {
    for (const codes of data.tab.items) {
      const key = nameKey(codes.items);
      if (!globalId.has(key)) {
        globalTab.push(codes.items);
        globalId.set(key, BigInt(globalTab.length));
      }
    }
  }
  let nextSynthetic = BigInt(globalTab.length) + 1n;
  const mergedDefs: PhaseDef[] = [];
  const mergedPats: (PhaseCons<PhaseSeat> | null)[] = [];
  const mergedSig: PhaseSig[] = [];
  const keptAt = new Map<bigint, number>();

  // Alpha-normalized equality: synthetic ids (> global tab)
  // compare by order of first appearance within the def.
  const eqTree = (a: PhaseTree, b: PhaseTree, syn: Map<bigint, bigint>): boolean => {
    if (a.tag !== b.tag || a.scalars.length !== b.scalars.length || a.subs.length !== b.subs.length) return false;
    for (let i = 0; i < a.scalars.length; i++) {
      const x = a.scalars[i] as bigint; const y = b.scalars[i] as bigint;
      const isId = (a.tag === 2 || a.tag === 4 || a.tag === 23) && i === 0;
      if (isId && x > BigInt(globalTab.length)) {
        if (syn.get(x) === undefined) syn.set(x, y);
        if (syn.get(x) !== y) return false;
      } else if (x !== y) return false;
    }
    for (let i = 0; i < a.subs.length; i++) {
      if (!eqTree(a.subs[i] as PhaseTree, b.subs[i] as PhaseTree, syn)) return false;
    }
    if ((a.cons === undefined) !== (b.cons === undefined)) return false;
    if (a.cons !== undefined && b.cons !== undefined) {
      if (a.cons.terminator !== b.cons.terminator || a.cons.items.length !== b.cons.items.length) return false;
      for (let i = 0; i < a.cons.items.length; i++) {
        if (!eqTree(a.cons.items[i] as PhaseTree, b.cons.items[i] as PhaseTree, syn)) return false;
      }
    }
    return true;
  };
  const eqSeat = (a: PhaseSeat, b: PhaseSeat, syn: Map<bigint, bigint>): boolean => {
    if (a.tag !== b.tag) return false;
    if (a.tag === 14) {
      const as = a.seats as PhaseCons<PhaseSeat>; const bs = b.seats as PhaseCons<PhaseSeat>;
      return as.terminator === bs.terminator && as.items.length === bs.items.length
        && as.items.every((s, i) => eqSeat(s, bs.items[i] as PhaseSeat, syn));
    }
    if (a.tag === 16) {
      const eqId = (x: bigint, y: bigint): boolean => {
        if (x > BigInt(globalTab.length)) {
          if (syn.get(x) === undefined) syn.set(x, y);
          return syn.get(x) === y;
        }
        return x === y;
      };
      const ash = a.shapes as PhaseCons<[bigint, bigint]>; const bsh = b.shapes as PhaseCons<[bigint, bigint]>;
      return eqId(a.h as bigint, b.h as bigint) && eqId(a.t as bigint, b.t as bigint)
        && ash.terminator === bsh.terminator && ash.items.length === bsh.items.length
        && ash.items.every((p, i) => p[0] === (bsh.items[i] as [bigint, bigint])[0] && p[1] === (bsh.items[i] as [bigint, bigint])[1]);
    }
    const x = a.id as bigint; const y = b.id as bigint;
    const idEq = x > BigInt(globalTab.length)
      ? (syn.get(x) === undefined ? (syn.set(x, y), true) : syn.get(x) === y)
      : x === y;
    if (!idEq) return false;
    if (a.tag === 28) return eqTree(a.def as PhaseTree, b.def as PhaseTree, syn);
    return true;
  };

  datas.forEach((data, inputIndex) => {
    if (data.pats.items.length !== data.defs.items.length) {
      throw new Error(`phaseio: input ${inputIndex} pats/defs not parallel (refused)`);
    }
    if (data.sig.items.length !== data.defs.items.length) {
      throw new Error(`phaseio: input ${inputIndex} sig/defs not parallel (${data.sig.items.length} vs ${data.defs.items.length}, refused)`);
    }
    const tabLen = BigInt(data.tab.items.length);
    const synthetic = new Map<bigint, bigint>();
    const remap = (id: bigint): bigint => {
      if (id === 0n) return 0n;
      if (id >= 1n && id <= tabLen) {
        const codes = (data.tab.items[Number(id) - 1] as PhaseCons<bigint>).items;
        return globalId.get(nameKey(codes)) as bigint;
      }
      if (id > tabLen) {
        let mapped = synthetic.get(id);
        if (mapped === undefined) { mapped = nextSynthetic++; synthetic.set(id, mapped); }
        return mapped;
      }
      throw new Error(`phaseio: input ${inputIndex} bad name id ${id} (refused)`);
    };
    const remapTree = (t: PhaseTree): PhaseTree => {
      const out: PhaseTree = {
        tag: t.tag,
        scalars: t.scalars.map((s, i) => ((t.tag === 2 || t.tag === 4 || t.tag === 23) && i === 0 ? remap(s) : s)),
        subs: t.subs.map(remapTree),
      };
      if (t.cons !== undefined) {
        out.cons = { items: t.cons.items.map(remapTree), terminator: t.cons.terminator };
      }
      return out;
    };
    const remapSeat = (s: PhaseSeat): PhaseSeat => (s.tag === 14
      ? { tag: 14, seats: { items: (s.seats as PhaseCons<PhaseSeat>).items.map(remapSeat), terminator: (s.seats as PhaseCons<PhaseSeat>).terminator } }
      : s.tag === 16
        ? { tag: 16, h: remap(s.h as bigint), t: remap(s.t as bigint), shapes: s.shapes as PhaseCons<[bigint, bigint]> }
        : s.tag === 28
          ? { tag: 28, id: remap(s.id as bigint), def: remapTree(s.def as PhaseTree) }
          : { tag: s.tag, id: remap(s.id as bigint) });

    data.defs.items.forEach((def, i) => {
      const id = remap(def.id);
      const remapped: PhaseDef = {
        id,
        params: def.params.map((p) => remap(p)),
        body: remapTree(def.body),
      };
      const pat = data.pats.items[i] as PhaseCons<PhaseSeat> | null;
      const remappedPat = pat === null ? null
        : { items: pat.items.map(remapSeat), terminator: pat.terminator };
      const sigEntry = data.sig.items[i] as PhaseSig;
      if (remap(sigEntry.id) !== id) {
        throw new Error(`phaseio: input ${inputIndex} sig/defs id mismatch at ${i} (refused)`);
      }
      // Normalize to the stMerge shape [id, arity, size,
      // assertions]: spread entries from an unfixed front
      // arrive len2, and codegen's assertion reader opens
      // the fourth seat unconditionally (march if absent).
      const remappedSig: PhaseSig = sigEntry.size === undefined
        ? { id, arity: sigEntry.arity, size: -1n, assertions: { items: [], terminator: 1 } }
        : { ...sigEntry, id };
      const at = keptAt.get(id);
      if (at === undefined) {
        keptAt.set(id, mergedDefs.length);
        mergedDefs.push(remapped);
        mergedPats.push(remappedPat);
        mergedSig.push(remappedSig);
        return;
      }
      const kept = mergedDefs[at] as PhaseDef;
      const syn = new Map<bigint, bigint>();
      const paramsEq = kept.params.length === remapped.params.length
        && kept.params.every((p, j) => {
          const q = remapped.params[j] as bigint;
          if (p > BigInt(globalTab.length)) {
            if (syn.get(p) === undefined) syn.set(p, q);
            return syn.get(p) === q;
          }
          return p === q;
        });
      const keptPat = mergedPats[at] as PhaseCons<PhaseSeat> | null;
      const patsEq = (keptPat === null && remappedPat === null)
        || (keptPat !== null && remappedPat !== null
          && keptPat.terminator === remappedPat.terminator
          && keptPat.items.length === remappedPat.items.length
          && keptPat.items.every((s, j) => eqSeat(s, remappedPat.items[j] as PhaseSeat, syn)));
      if (!paramsEq || !patsEq || !eqTree(kept.body, remapped.body, syn)) {
        // A stub input carries only sig knowledge (dummy
        // bodies so the last module parses calls correctly
        // without expanding every package in one heap);
        // its duplicates lose to the real defs by design.
        if (options?.stubInputs?.[inputIndex] !== true) {
          const codes = globalTab[Number(id) - 1] as bigint[];
          const name = String.fromCodePoint(...codes.map(Number));
          throw new Error(`phaseio: duplicate def ${name} differs between inputs (refused, not first-wins over different meanings)`);
        }
      }
      const keptSig = mergedSig[at] as PhaseSig;
      if (keptSig.arity !== remappedSig.arity) {
        throw new Error(`phaseio: sig arity conflict for def id ${id} (refused)`);
      }
      if (keptSig.size === undefined && remappedSig.size !== undefined) {
        mergedSig[at] = remappedSig;
      } else if (keptSig.size !== undefined && remappedSig.size !== undefined
        && (keptSig.size !== remappedSig.size
          || JSON.stringify(keptSig.assertions, (_, v) => (typeof v === "bigint" ? String(v) : v))
            !== JSON.stringify(remappedSig.assertions, (_, v) => (typeof v === "bigint" ? String(v) : v)))) {
        throw new Error(`phaseio: sig size/assertions conflict for def id ${id} (refused)`);
      }
    });
  });

  return encodeStage1({
    defs: { items: mergedDefs, terminator: 0 },
    pats: { items: mergedPats, terminator: 0 },
    sig: { items: mergedSig, terminator: 0 },
    tab: { items: globalTab.map((codes) => ({ items: codes, terminator: 0 as const })), terminator: 0 },
  });
}
