/**
 * Compile-time tests. This file is never run; `tsc` checks it.
 * Every `@ts-expect-error` line must fail to type-check — if one of them
 * starts compiling, `tsc` itself reports an error.
 */
import { TypedCore, type Node, type TArrow } from "../src/typed.js";

type A = { readonly token: "A" };
type B = { readonly token: "B" };
type C = { readonly token: "C" };

const tc = new TypedCore();
const a: Node<A> = tc.node<A>();
const b: Node<B> = tc.node<B>();
const c: Node<C> = tc.node<C>();

const f: TArrow<A, B> = tc.arrow({ head: "f" }, a, b);
const g: TArrow<B, C> = tc.arrow({ head: "g" }, b, c);

// Composing in the order the endpoints allow is fine.
const fg: TArrow<A, C> = tc.compose(f, g);
void fg;

// @ts-expect-error g starts at B, not at the A where f's reverse would need it
tc.compose(g, f);

// @ts-expect-error an A -> B arrow is not an A -> C arrow
const wrong: TArrow<A, C> = f;
void wrong;

// @ts-expect-error a Node<B> cannot stand where a Node<A> is required
const needsA: Node<A> = b;
void needsA;

// @ts-expect-error identity at A is A -> A, not A -> B
const wrongId: TArrow<A, B> = tc.identity(a);
void wrongId;

// @ts-expect-error equality can only be declared between arrows over the same endpoints
tc.declareEqual(f, g);

void c;
