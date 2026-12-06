/**
 * Typed layer over the runtime core.
 *
 * The type parameters here are host-language (TypeScript) tokens only.
 * They are NOT classifications inside Sign: a `Node<A>` stores exactly the
 * same opaque SignId at runtime as any other identifier. The token exists so
 * the type checker can refuse, at compile time, to compose arrows whose
 * endpoints do not line up — the foundation a later type system can build on.
 *
 * A token is declared by the user as a unique type, e.g.
 *   type A = { readonly token: "A" };
 * Distinct tokens are distinct endpoint identities for the checker.
 */

import {
  Core,
  type ArrowExpr,
  type PrimitiveArrow,
  type SignId,
  type Verb,
  type YonedaProfile,
} from "./core.js";

declare const nodeToken: unique symbol;

/** A SignId carrying a compile-time-only endpoint token. */
export type Node<T> = SignId & { readonly [nodeToken]: T };

/** An arrow whose endpoints are known to the type checker. */
export interface TArrow<A, B> {
  readonly from: Node<A>;
  readonly to: Node<B>;
  readonly expr: ArrowExpr;
}

export class TypedCore {
  readonly core = new Core();

  node<T>(): Node<T> {
    return this.core.node() as Node<T>;
  }

  arrow<A, B>(verb: Verb, from: Node<A>, to: Node<B>): TArrow<A, B> {
    const expr: PrimitiveArrow = this.core.arrow(verb, from, to);
    return Object.freeze({ from, to, expr });
  }

  identity<A>(at: Node<A>): TArrow<A, A> {
    return Object.freeze({ from: at, to: at, expr: this.core.identity(at) });
  }

  /** Only type-checks when `first` ends where `second` begins. */
  compose<A, B, C>(first: TArrow<A, B>, second: TArrow<B, C>): TArrow<A, C> {
    return Object.freeze({
      from: first.from,
      to: second.to,
      expr: this.core.compose(first.expr, second.expr),
    });
  }

  declareEqual<A, B>(left: TArrow<A, B>, right: TArrow<A, B>): void {
    this.core.declareEqual(left.expr, right.expr);
  }

  equal<A, B>(left: TArrow<A, B>, right: TArrow<A, B>): boolean {
    return this.core.equal(left.expr, right.expr);
  }

  yoneda<T>(at: Node<T>): YonedaProfile {
    return this.core.yoneda(at);
  }
}
