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
 *   seat     [2 id] | [13 id] | [14 cons(seat)]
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
export function serializeStage1(memory: { buffer: ArrayBuffer }, roots: Stage1Roots): bigint[] {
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
      case 4: // [4, fid, args cons]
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
    if (tag === 2n || tag === 13n) {
      if (s.length !== 2) throw new Error(`phaseio: seat tag ${tag} length ${s.length}`);
      out.push(s[1] as bigint);
    } else if (tag === 14n) {
      if (s.length !== 2) throw new Error(`phaseio: bracket seat length ${s.length}`);
      cons(s[1] as bigint, "bracket seat elements", (el) => seat(el));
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
    if (s.length !== 1) throw new Error(`phaseio: pat entry length ${s.length}`);
    out.push(1n);
    cons(s[0] as bigint, "pat seats", (el) => seat(el));
  });

  cons(roots.sig, "sig", (entry) => {
    const s = r.record(entry, "sig entry");
    out.push(BigInt(s.length));
    if (s.length === 2) {
      out.push(s[0] as bigint, s[1] as bigint);
    } else if (s.length === 4) {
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
      case 4: {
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
    if (tag === 2n || tag === 13n) return alloc([tag, next()]);
    if (tag === 14n) return alloc([tag, cons(seat)]);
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
    if (kind === 0n) return 0n;
    if (kind !== 1n) throw new Error("phaseio: bad pat entry kind (refused)");
    return alloc([cons(seat)]);
  });

  const sig = cons(() => {
    const length = next();
    if (length === 2n) return alloc([next(), next()]);
    if (length !== 4n) throw new Error(`phaseio: sig entry length ${length} in phase file (refused)`);
    const id = next(); const arity = next(); const size = next();
    const assertions = cons(() => {
      const mouth = next();
      const shapes = cons(() => alloc([next(), next()]));
      return alloc([mouth, shapes]);
    });
    return alloc([id, arity, size, assertions]);
  });

  const tab = cons(() => cons(() => next()));

  if (at !== words.length) throw new Error(`phaseio: ${words.length - at} trailing words in phase file (refused)`);
  return { roots: { defs, pats, sig, tab }, top };
}
