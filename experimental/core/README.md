# sign-core-experimental

An experimental minimal core for Sign, written in strict TypeScript.
This is **not** a replacement for `alpha1/` and does not change its spec.
It tests one idea: how small can the kernel be if identifiers carry no
labels and meaning is read from arrows alone?

## What is in the core

- **Identifiers** (`src/core.ts`) — opaque ids. No name, type or
  classification is stored on them.
- **Arrows** — labelled by a verb; a verb + object (e.g. `[+ 2]`) is a
  single arrow. No verb is special-cased, including "be".
- **Identity and composition** — mismatched endpoints are refused.
  Identity laws and associativity hold by construction (arrows are
  compared in a flattened canonical form with identities removed).
- **Declared equalities** — two paths between the same endpoints can be
  declared equal, which is how a diagram is made to commute.
- **Yoneda profiles** — `yoneda(id)` computes, on demand, the bundle of
  primitive arrows into and out of an identifier. Nothing about the
  identifier is stored anywhere else.

## Typed layer (`src/typed.ts`)

Endpoints are also tracked at compile time: `TArrow<A, B>` only composes
with `TArrow<B, C>`. The tokens `A`, `B`, `C` are TypeScript-only phantom
types declared by the user — at runtime every node is the same opaque id.
They are not classifications inside Sign; they exist so a later type
system has checked composition to build on.

Type checking is strict: `strict`, `noUncheckedIndexedAccess`,
`exactOptionalPropertyTypes`, `verbatimModuleSyntax`, and more in
`tsconfig.json`. Compile-time negative tests live in
`type-tests/typed.test-d.ts` (`@ts-expect-error` lines must not compile).

## Syntax layer (`src/syntax.ts`)

A line-based notation over the core, so diagrams can be written as text.
Names live only in this layer; the core still sees opaque ids. Writing the
same arrow again refers to the same arrow (interning).

```text
node a b c                  # declare identifiers
f = a -買う-> b              # name an arrow (verb between - and ->)
g = b -届く-> c
direct = a -手に入る-> c
? f ; g == direct           # query: false
f ; g == direct             # declare the paths equal
? f ; g == direct           # query: true
? yoneda b                  # incoming [買う], outgoing [届く]
a -[+ 2]-> b                # verb + object is one arrow: [+ 2]
```

Statements: `node`, inline arrows `-verb->` / `-[verb object]->`, naming
with `=`, composition with `;`, `_` for identity (its endpoint is read from
its neighbours, as in alpha1's spelling of id), `==` to declare equality,
`? ... == ...` and `? yoneda <name>` as queries. Errors carry line numbers.
A runnable version is in `examples/demo-text.ts`.

## Run

```sh
npm install
npm run typecheck   # tsc --noEmit, includes the compile-time tests
npm test            # builds, then runs the runtime tests with node --test
```

## Deliberately not in this core (v0.1)

- No parser, no evaluator, no operator table.
- No sub-path rewriting: `equal` compares whole paths after flattening
  (plus declared equalities between primitive arrows). Rewriting a
  declared equality inside a larger path belongs to the theory layer
  on top of this core.
- No persistence; the arrow log is in memory.
