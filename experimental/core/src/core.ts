/**
 * sign-core-experimental — runtime core.
 *
 * What lives here is deliberately tiny:
 *   - opaque identifiers (no name, no type, no classification is stored on them)
 *   - arrows labelled by a verb (optionally verb + object, as one arrow)
 *   - identity arrows and composition (mismatched endpoints are refused)
 *   - declared equalities between whole paths (diagram commutativity)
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

  // Union-find over canonical path keys (see #keyOf) for declared equalities,
  // and over primitive arrow ids for declared equalities between primitives.
  readonly #pathParent = new Map<string, string>();
  readonly #primParent = new Map<string, string>();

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
    this.#union(this.#pathParent, this.#keyOf(left), this.#keyOf(right));
  }

  /**
   * Are two arrows equal, given the identity laws, associativity and the
   * equalities declared so far?
   *
   * Scope of this check in v0.1: whole paths are compared after flattening
   * (identities removed, composites flattened, primitive arrows replaced by
   * their declared-equality representative). Rewriting a declared equality
   * inside a larger path (sub-path rewriting) is intentionally not done yet;
   * that belongs to the theory layer built on top of this core.
   */
  equal(left: ArrowExpr, right: ArrowExpr): boolean {
    if (fromOf(left) !== fromOf(right) || toOf(left) !== toOf(right)) {
      return false;
    }
    return this.#find(this.#pathParent, this.#keyOf(left)) ===
      this.#find(this.#pathParent, this.#keyOf(right));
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
   * Canonical form of an arrow expression: the flat list of primitive arrow
   * ids after removing identities and flattening composition. Associativity
   * and the identity laws hold by construction in this form.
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

  #keyOf(arrow: ArrowExpr): string {
    const parts: string[] = [];
    this.#canonical(arrow, parts);
    return parts.length === 0 ? `id@${fromOf(arrow)}` : parts.join(">");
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
