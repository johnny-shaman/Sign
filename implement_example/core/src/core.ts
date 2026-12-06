/**
 * sign-core-experimental — runtime core.
 *
 * What lives here is deliberately tiny:
 *   - opaque identifiers (no name, no type, no classification is stored on them)
 *   - arrows labelled by a verb (optionally verb + object, as one arrow)
 *   - identity arrows and composition (mismatched endpoints are refused)
 *   - declared equalities between paths (diagram commutativity), which
 *     hold inside larger paths too: an equal sub-path rewrites anywhere
 *   - Yoneda profiles: an identifier is read from the arrows in and out of it,
 *     never from attributes stored on the identifier itself.
 *
 * There is no parser, no evaluator, no operator table and no special-casing
 * of any verb (including "be") in this core.
 */

declare const signIdBrand: unique symbol;
declare const arrowIdBrand: unique symbol;

/** An opaque identifier. The brand exists only for the host type checker. */
export type SignId = string & { readonly [signIdBrand]: "SignId" };

/** The id of a primitive (declared, non-composite) arrow. */
export type ArrowId = string & { readonly [arrowIdBrand]: "ArrowId" };

/**
 * A verb, optionally with its object. `[+]` and `[+ 2]` are different arrows:
 * the object is part of the arrow, not a separate node.
 */
export interface Verb {
  readonly head: string;
  readonly object?: string;
}

export interface PrimitiveArrow {
  readonly kind: "primitive";
  readonly id: ArrowId;
  readonly from: SignId;
  readonly to: SignId;
  readonly verb: Verb;
}

export interface IdentityArrow {
  readonly kind: "identity";
  readonly at: SignId;
}

export interface CompositeArrow {
  readonly kind: "composite";
  readonly first: ArrowExpr;
  readonly second: ArrowExpr;
  readonly from: SignId;
  readonly to: SignId;
}

export type ArrowExpr = PrimitiveArrow | IdentityArrow | CompositeArrow;

export class CompositionError extends Error {
  override readonly name = "CompositionError";
}

export class CoreError extends Error {
  override readonly name = "CoreError";
}

export function fromOf(arrow: ArrowExpr): SignId {
  return arrow.kind === "identity" ? arrow.at : arrow.from;
}

export function toOf(arrow: ArrowExpr): SignId {
  return arrow.kind === "identity" ? arrow.at : arrow.to;
}

/** A snapshot of every primitive arrow touching one identifier. */
export interface YonedaProfile {
  readonly at: SignId;
  readonly incoming: readonly PrimitiveArrow[];
  readonly outgoing: readonly PrimitiveArrow[];
}

export class Core {
  readonly #nodes = new Set<SignId>();
  readonly #primitives = new Map<ArrowId, PrimitiveArrow>();
  #nodeSeq = 0;
  #arrowSeq = 0;

  // Union-find over primitive arrow ids for declared equalities between
  // primitives, and a rewrite system over canonical path sequences for
  // declared equalities between paths: a declared equality is a rule,
  // and the rules are completed (Knuth–Bendix, bounded) so that an
  // equality declared for one path is honoured inside any larger path
  // containing it.
  readonly #primParent = new Map<string, string>();
  #rules: { lhs: string[]; rhs: string[] }[] = [];

  /** Create a new opaque identifier. Nothing is stored on it but its id. */
  node(): SignId {
    this.#nodeSeq += 1;
    const id = `s${this.#nodeSeq}` as SignId;
    this.#nodes.add(id);
    return id;
  }

  hasNode(id: SignId): boolean {
    return this.#nodes.has(id);
  }

  /** Declare a primitive arrow: a verb from one identifier to another. */
  arrow(verb: Verb, from: SignId, to: SignId): PrimitiveArrow {
    if (verb.head.trim() === "") {
      throw new CoreError("a verb head must not be empty");
    }
    this.#requireNode(from);
    this.#requireNode(to);
    this.#arrowSeq += 1;
    const id = `a${this.#arrowSeq}` as ArrowId;
    const frozenVerb: Verb =
      verb.object === undefined
        ? Object.freeze({ head: verb.head })
        : Object.freeze({ head: verb.head, object: verb.object });
    const arrow: PrimitiveArrow = Object.freeze({
      kind: "primitive",
      id,
      from,
      to,
      verb: frozenVerb,
    });
    this.#primitives.set(id, arrow);
    return arrow;
  }

  /** The identity arrow at an identifier. */
  identity(at: SignId): IdentityArrow {
    this.#requireNode(at);
    return Object.freeze({ kind: "identity", at });
  }

  /**
   * Compose two arrows: `first` then `second`.
   * Refused unless the end of `first` is exactly the start of `second`.
   */
  compose(first: ArrowExpr, second: ArrowExpr): CompositeArrow {
    if (toOf(first) !== fromOf(second)) {
      throw new CompositionError(
        `cannot compose: first ends at ${toOf(first)}, second starts at ${fromOf(second)}`,
      );
    }
    return Object.freeze({
      kind: "composite",
      first,
      second,
      from: fromOf(first),
      to: toOf(second),
    });
  }

  /**
   * Declare two arrows (usually two different paths) equal.
   * Both must run between the same pair of identifiers.
   * This is how a diagram is made to commute; it is a declaration by the
   * person writing in Sign, not something the core invents.
   */
  declareEqual(left: ArrowExpr, right: ArrowExpr): void {
    if (fromOf(left) !== fromOf(right) || toOf(left) !== toOf(right)) {
      throw new CoreError("only arrows between the same endpoints can be declared equal");
    }
    if (
      left.kind === "primitive" &&
      right.kind === "primitive"
    ) {
      this.#union(this.#primParent, left.id, right.id);
    }
    const l = this.#seqOf(left);
    const r = this.#seqOf(right);
    if (!Core.#seqEqual(l, r)) {
      this.#rules.push(Core.#orient(l, r));
      this.#complete();
    }
  }

  /**
   * Are two arrows equal, given the identity laws, associativity and the
   * declared equalities — including equalities that sit inside the two
   * paths as sub-paths?
   *
   * Both paths are flattened to sequences of primitive representatives
   * and reduced by the rewrite system built from the declared
   * equalities (each rule rewrites its larger side, in length-then-
   * spelling order, to its smaller side, so reduction always
   * terminates). The system is completed over critical pairs at
   * declaration time, boundedly (at most 500 rules, derived paths at
   * most 64 arrows long): within that bound, two paths are equal
   * exactly when their reduced forms agree. Past the bound the check
   * stays sound — it never equates paths the declarations do not
   * force equal — but an equality whose derivation would need more
   * rules can be missed.
   */
  equal(left: ArrowExpr, right: ArrowExpr): boolean {
    if (fromOf(left) !== fromOf(right) || toOf(left) !== toOf(right)) {
      return false;
    }
    const rules = this.#resolvedRules();
    const l = this.#normalize(this.#seqOf(left), rules);
    const r = this.#normalize(this.#seqOf(right), rules);
    return Core.#seqEqual(l, r);
  }

  /**
   * The Yoneda profile of an identifier: the bundle of primitive arrows
   * going out of it and coming into it. Computed on demand from the arrow
   * log; the identifier itself carries no description.
   */
  yoneda(at: SignId): YonedaProfile {
    this.#requireNode(at);
    const incoming: PrimitiveArrow[] = [];
    const outgoing: PrimitiveArrow[] = [];
    for (const arrow of this.#primitives.values()) {
      if (arrow.to === at) incoming.push(arrow);
      if (arrow.from === at) outgoing.push(arrow);
    }
    return Object.freeze({
      at,
      incoming: Object.freeze(incoming),
      outgoing: Object.freeze(outgoing),
    });
  }

  /** Every primitive arrow declared so far, in declaration order. */
  arrows(): readonly PrimitiveArrow[] {
    return Object.freeze([...this.#primitives.values()]);
  }

  #requireNode(id: SignId): void {
    if (!this.#nodes.has(id)) {
      throw new CoreError(`unknown identifier: ${id}`);
    }
  }

  /**
   * Canonical form of an arrow expression: the flat list of primitive
   * arrow ids after removing identities and flattening composition,
   * each replaced by its declared-equality representative.
   * Associativity and the identity laws hold by construction here.
   */
  #canonical(arrow: ArrowExpr, out: string[]): void {
    switch (arrow.kind) {
      case "identity":
        return;
      case "primitive":
        out.push(this.#find(this.#primParent, arrow.id));
        return;
      case "composite":
        this.#canonical(arrow.first, out);
        this.#canonical(arrow.second, out);
        return;
    }
  }

  #seqOf(arrow: ArrowExpr): string[] {
    const parts: string[] = [];
    this.#canonical(arrow, parts);
    return parts;
  }

  static #seqEqual(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((x, i) => x === b[i]);
  }

  /** Length first, then spelling: a well-founded order on path
   *  sequences, so rewriting the larger side to the smaller always
   *  terminates. */
  static #compareSeq(a: readonly string[], b: readonly string[]): number {
    if (a.length !== b.length) return a.length - b.length;
    for (let i = 0; i < a.length; i++) {
      if ((a[i] as string) < (b[i] as string)) return -1;
      if ((a[i] as string) > (b[i] as string)) return 1;
    }
    return 0;
  }

  static #orient(a: string[], b: string[]): { lhs: string[]; rhs: string[] } {
    return Core.#compareSeq(a, b) >= 0 ? { lhs: a, rhs: b } : { lhs: b, rhs: a };
  }

  /**
   * The stored rules with every primitive replaced by its current
   * representative, re-oriented (a later primitive equality can
   * change which side is larger, or make a rule trivial).
   */
  #resolvedRules(): { lhs: string[]; rhs: string[] }[] {
    const out: { lhs: string[]; rhs: string[] }[] = [];
    for (const rule of this.#rules) {
      const l = rule.lhs.map((id) => this.#find(this.#primParent, id));
      const r = rule.rhs.map((id) => this.#find(this.#primParent, id));
      if (Core.#seqEqual(l, r)) continue;
      out.push(Core.#orient(l, r));
    }
    return out;
  }

  static #indexOfSub(hay: readonly string[], needle: readonly string[], from: number): number {
    outer: for (let i = from; i + needle.length <= hay.length; i++) {
      for (let j = 0; j < needle.length; j++) {
        if (hay[i + j] !== needle[j]) continue outer;
      }
      return i;
    }
    return -1;
  }

  /** Reduce a sequence by the rules until none fires. Every rewrite
   *  replaces a rule's larger side by its smaller, so the sequence
   *  strictly decreases in the length-then-spelling order and the
   *  reduction terminates. */
  #normalize(seq: readonly string[], rules: readonly { lhs: string[]; rhs: string[] }[]): string[] {
    let cur = [...seq];
    let changed = true;
    while (changed) {
      changed = false;
      for (const rule of rules) {
        let idx = Core.#indexOfSub(cur, rule.lhs, 0);
        while (idx !== -1) {
          cur = [...cur.slice(0, idx), ...rule.rhs, ...cur.slice(idx + rule.lhs.length)];
          changed = true;
          idx = Core.#indexOfSub(cur, rule.lhs, 0);
        }
      }
    }
    return cur;
  }

  /**
   * Knuth–Bendix completion, bounded: wherever two rules can rewrite
   * one path in two ways (their left sides overlapping, or one inside
   * the other), the two outcomes are themselves declared equal by the
   * existing rules, so the pair is added as a rule of its own. This
   * is what lets a later check see an equality that is only reachable
   * by rewriting a sub-path one way and the rest another. The bounds
   * (500 rules, derived sides at most 64 arrows) keep declaration
   * finite; reaching them stops the completion, never the soundness.
   */
  #complete(): void {
    const MAX_RULES = 500;
    const MAX_SIDE = 64;
    let added = true;
    while (added && this.#rules.length < MAX_RULES) {
      added = false;
      const rules = this.#resolvedRules();
      const additions: { lhs: string[]; rhs: string[] }[] = [];
      const consider = (a: string[], b: string[]): void => {
        if (a.length > MAX_SIDE || b.length > MAX_SIDE) return;
        const na = this.#normalize(a, rules);
        const nb = this.#normalize(b, rules);
        if (Core.#seqEqual(na, nb)) return;
        const rule = Core.#orient(na, nb);
        const known = (list: readonly { lhs: string[]; rhs: string[] }[]) =>
          list.some((x) => Core.#seqEqual(x.lhs, rule.lhs) && Core.#seqEqual(x.rhs, rule.rhs));
        if (!known(rules) && !known(additions) && !known(this.#rules)) additions.push(rule);
      };
      for (let i = 0; i < rules.length; i++) {
        for (let j = 0; j < rules.length; j++) {
          const r1 = rules[i] as { lhs: string[]; rhs: string[] };
          const r2 = rules[j] as { lhs: string[]; rhs: string[] };
          // Overlap: a suffix of r1's left is a prefix of r2's left.
          const maxK = Math.min(r1.lhs.length, r2.lhs.length);
          for (let k = 1; k <= maxK; k++) {
            if (i === j && k === r1.lhs.length) continue; // the same rule on the same word
            const suffix = r1.lhs.slice(r1.lhs.length - k);
            if (!Core.#seqEqual(suffix, r2.lhs.slice(0, k))) continue;
            const rest = r2.lhs.slice(k);
            consider([...r1.rhs, ...rest], [...r1.lhs.slice(0, r1.lhs.length - k), ...r2.rhs]);
          }
          // Containment: r2's left occurs inside r1's left.
          for (let at = 0; at + r2.lhs.length <= r1.lhs.length; at++) {
            if (i === j && at === 0) continue;
            if (!Core.#seqEqual(r1.lhs.slice(at, at + r2.lhs.length), r2.lhs)) continue;
            consider(
              r1.rhs,
              [...r1.lhs.slice(0, at), ...r2.rhs, ...r1.lhs.slice(at + r2.lhs.length)],
            );
          }
        }
      }
      if (additions.length > 0) {
        this.#rules.push(...additions.slice(0, MAX_RULES - this.#rules.length));
        added = additions.length > 0;
      }
    }
  }

  #find(parent: Map<string, string>, key: string): string {
    let root = key;
    while (parent.get(root) !== undefined && parent.get(root) !== root) {
      root = parent.get(root) as string;
    }
    let current = key;
    while (parent.get(current) !== undefined && parent.get(current) !== current) {
      const next = parent.get(current) as string;
      parent.set(current, root);
      current = next;
    }
    return root;
  }

  #union(parent: Map<string, string>, a: string, b: string): void {
    const ra = this.#find(parent, a);
    const rb = this.#find(parent, b);
    if (ra !== rb) parent.set(ra, rb);
  }
}
