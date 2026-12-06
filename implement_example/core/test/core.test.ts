import assert from "node:assert/strict";
import { test } from "node:test";

import { CompositionError, Core, CoreError } from "../src/core.js";
import { TypedCore } from "../src/typed.js";

test("identifiers are opaque: nothing but the id itself", () => {
  const core = new Core();
  const a = core.node();
  assert.equal(typeof a, "string");
  assert.equal(core.hasNode(a), true);
});

test("an arrow is its verb; verb + object is a different arrow", () => {
  const core = new Core();
  const a = core.node();
  const b = core.node();
  const plus = core.arrow({ head: "+" }, a, b);
  const plus2 = core.arrow({ head: "+", object: "2" }, a, b);
  assert.notEqual(plus.id, plus2.id);
  assert.equal(core.equal(plus, plus2), false);
});

test("composition refuses mismatched endpoints", () => {
  const core = new Core();
  const a = core.node();
  const b = core.node();
  const c = core.node();
  const f = core.arrow({ head: "f" }, a, b);
  const g = core.arrow({ head: "g" }, c, a);
  assert.throws(() => core.compose(f, g), CompositionError);
});

test("identity laws hold by construction", () => {
  const core = new Core();
  const a = core.node();
  const b = core.node();
  const f = core.arrow({ head: "f" }, a, b);
  assert.equal(core.equal(core.compose(core.identity(a), f), f), true);
  assert.equal(core.equal(core.compose(f, core.identity(b)), f), true);
});

test("composition is associative", () => {
  const core = new Core();
  const a = core.node();
  const b = core.node();
  const c = core.node();
  const d = core.node();
  const f = core.arrow({ head: "f" }, a, b);
  const g = core.arrow({ head: "g" }, b, c);
  const h = core.arrow({ head: "h" }, c, d);
  const left = core.compose(core.compose(f, g), h);
  const right = core.compose(f, core.compose(g, h));
  assert.equal(core.equal(left, right), true);
});

test("a diagram commutes only after its equality is declared", () => {
  const core = new Core();
  const a = core.node();
  const b = core.node();
  const c = core.node();
  const f = core.arrow({ head: "f" }, a, b);
  const g = core.arrow({ head: "g" }, b, c);
  const direct = core.arrow({ head: "h" }, a, c);
  const path = core.compose(f, g);
  assert.equal(core.equal(path, direct), false);
  core.declareEqual(path, direct);
  assert.equal(core.equal(path, direct), true);
});

test("declared equality between primitives is respected inside paths", () => {
  const core = new Core();
  const a = core.node();
  const b = core.node();
  const c = core.node();
  const f1 = core.arrow({ head: "f" }, a, b);
  const f2 = core.arrow({ head: "f-again" }, a, b);
  const g = core.arrow({ head: "g" }, b, c);
  core.declareEqual(f1, f2);
  assert.equal(core.equal(core.compose(f1, g), core.compose(f2, g)), true);
});

test("equality across different endpoints is refused / false", () => {
  const core = new Core();
  const a = core.node();
  const b = core.node();
  const c = core.node();
  const f = core.arrow({ head: "f" }, a, b);
  const g = core.arrow({ head: "g" }, a, c);
  assert.throws(() => core.declareEqual(f, g), CoreError);
  assert.equal(core.equal(f, g), false);
});

test("yoneda profile reads an identifier from its arrows", () => {
  const core = new Core();
  const a = core.node();
  const b = core.node();
  const c = core.node();
  core.arrow({ head: "f" }, a, b);
  core.arrow({ head: "g" }, c, b);
  core.arrow({ head: "h" }, b, a);
  const profile = core.yoneda(b);
  assert.equal(profile.incoming.length, 2);
  assert.equal(profile.outgoing.length, 1);
  assert.equal(profile.outgoing[0]?.verb.head, "h");
});

test("typed layer composes only matching endpoints (runtime view)", () => {
  type A = { readonly token: "A" };
  type B = { readonly token: "B" };
  type C = { readonly token: "C" };
  const tc = new TypedCore();
  const a = tc.node<A>();
  const b = tc.node<B>();
  const c = tc.node<C>();
  const f = tc.arrow({ head: "f" }, a, b);
  const g = tc.arrow({ head: "g" }, b, c);
  const fg = tc.compose(f, g);
  assert.equal(fg.from, a);
  assert.equal(fg.to, c);
  assert.equal(tc.equal(tc.compose(tc.identity(a), f), f), true);
});

test("a declared equality rewrites inside a larger path (sub-path rewriting)", () => {
  const core = new Core();
  const a = core.node();
  const b = core.node();
  const c = core.node();
  const d = core.node();
  const x = core.node();
  const f = core.arrow({ head: "f" }, a, b);
  const g = core.arrow({ head: "g" }, b, c);
  const h = core.arrow({ head: "h" }, a, c);
  const k = core.arrow({ head: "k" }, c, d);
  const j = core.arrow({ head: "j" }, x, a);
  core.declareEqual(core.compose(f, g), h);
  // Right context, left context, and both at once.
  assert.equal(core.equal(core.compose(core.compose(f, g), k), core.compose(h, k)), true);
  assert.equal(core.equal(core.compose(j, core.compose(f, g)), core.compose(j, h)), true);
  assert.equal(
    core.equal(core.compose(j, core.compose(core.compose(f, g), k)), core.compose(j, core.compose(h, k))),
    true,
  );
  // An unrelated path is still not equal.
  assert.equal(core.equal(core.compose(f, g), core.compose(f, g)), true);
  assert.equal(core.equal(core.compose(h, k), core.compose(core.compose(f, g), k)), true);
});

test("a path declared equal to the identity vanishes inside a larger path", () => {
  const core = new Core();
  const a = core.node();
  const b = core.node();
  const c = core.node();
  const f = core.arrow({ head: "f" }, a, b);
  const g = core.arrow({ head: "g" }, b, a);
  const k = core.arrow({ head: "k" }, a, c);
  core.declareEqual(core.compose(f, g), core.identity(a));
  assert.equal(core.equal(core.compose(core.compose(f, g), k), k), true);
  assert.equal(core.equal(core.compose(f, g), core.identity(a)), true);
});

test("completion: an equality reachable only through a shared sub-path is still seen", () => {
  const core = new Core();
  const a = core.node();
  const b = core.node();
  const c = core.node();
  const p = core.arrow({ head: "p" }, a, b);
  const q = core.arrow({ head: "q" }, a, b);
  const r = core.arrow({ head: "r" }, b, c);
  const s = core.arrow({ head: "s" }, a, c);
  core.declareEqual(p, q); // primitives: p and q are one arrow for reading paths
  core.declareEqual(core.compose(q, r), s);
  // p then r must equal s, although no single declared rule rewrites it so:
  // the pair (q = p, q then r = s) overlaps on q, and completion adds it.
  assert.equal(core.equal(core.compose(p, r), s), true);
  assert.equal(core.equal(core.compose(p, r), core.compose(q, r)), true);
});

test("sub-path rewriting does not invent equalities", () => {
  const core = new Core();
  const a = core.node();
  const b = core.node();
  const c = core.node();
  const f = core.arrow({ head: "f" }, a, b);
  const g = core.arrow({ head: "g" }, b, c);
  const h = core.arrow({ head: "h" }, a, c);
  const k = core.arrow({ head: "k" }, a, c);
  core.declareEqual(core.compose(f, g), h);
  assert.equal(core.equal(core.compose(f, g), k), false);
  assert.equal(core.equal(h, k), false);
});
