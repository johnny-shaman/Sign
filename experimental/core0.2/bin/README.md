# sign — Sign compiler driver (native worker)

The compiler is the self-hosted fixpoint, built as a
native binary per host machine — x64 / AArch64 / RISC-V —
via LLVM. No compiler WASM is embedded, shipped, or run:
WASM is an output target only. A seed fixpoint WASM (from
a previous release or a ladder rung) is a build-time input
to `build-native.mjs` and nothing more.

## Build the worker (once per host)

```sh
node bin/build-native.mjs --compiler <seed.wasm> \
     --target x64            # or aarch64 / riscv64
# -> bin/sign-worker-x64
```

The seed is translated to LLVM IR (`wasm2llvm.mjs`, target
triple/datalayout named) and linked with the portable
harness runtime (`src/llvm/rt-x64-harness.c`) by clang.
Cross targets need a target libc (`--sysroot dir`); without
one the link fails loudly. Release binaries belong in
GitHub Releases, not in the repo.

## Usage

```sh
bin/sign input.sn [-o out.wasm] [--st file.st] [--pkgs dir]
         [--split | --cut] [--quiet]
--st names the same-name test file (type-collection proxy),
never a generated type header; pins ride option.ms types.library.
bin/sign input.sn --target x64|aarch64|riscv64 [-o out.ll]
bin/sign --llvm input.sn [-o out.ll]
node bin/sign.mjs --direct input.sn [-o out] [--llvm]
     [--target x64|aarch64|riscv64]
     [--st file.st] [--pkgs dir] [--quiet]
bin/sign --version
```

`--direct` is the SNIR direct route in the driver oracle
(`bin/sign.mjs`): library spreads (`io@~`, `fs@~`,
`operators@~`, same-folder packages) resolve by the
shared host shape — same folder first, then `--pkgs`,
then `lib/` for the standard external libraries
(`bin/libresolve.mjs`, the same resolution the language
server uses) — pins are collected from the sibling `.st`
propositions, and the output is a direct ELF
executable (x64, AArch64, or RISC-V first bundle --
27/58 SNIR words, the Cell bundles named-open in the
ledger), or LLVM IR text with `--llvm`. This is the
route the stdin place (`8x10000000`) and the `io.sn`
ask/say faces run native on: pre-evaluation declines by
name on the address literal, and open seats are named on
stderr. On the direct targets a typed result lodged in
a slot whose tag the seat already proves (the left Int
slot of typed arithmetic, the present branch of a
MaybeInt word, the finite branch of typed Float
arithmetic, typed NEG in place) stands with no tag
store (`typed-register-notag`); the cell in memory is
unchanged, and a fresh slot, a copy, a tag change, or
a helper-lodged result keeps its store under a named
decline in the emitter record. The LLVM route and the
self-hosted compiler keep their tag/present stores
(`typed-register-notag-llvm`,
`typed-register-notag-selfhost-parity`, named open).
The Float/MaybeFloat seat closes on the direct route
(`float-seat`): a Float slot is tag 3 with a finite
f64 payload, a MaybeFloat slot tag 0 (`!_`) or tag 3
finite; binary arithmetic/comparison/DIV/MOD with a
Float side over numeric seats (Int/Char join by
value), NEG, a known-`!_` side, JZ (never an Int
zero: drop only), XORVAL, and the `+,-,*,/` fold over
a present `[Float ~Float]` vessel or Float claim
lower inline on x64 and AArch64 (AArch64 binary MOD
rides `arith_cell`, `float-seat-aarch64-mod-helper`).
Arithmetic beside `!_` answers the surviving cell as
it stands, a comparison beside `!_` answers `!_`, a
non-finite result or zero divisor answers `!_`, `=`
is by value and `==` kind-strict. RISC-V (RV64IM, no
F/D) lowers the integer-shaped Float sites and
refuses the FP sites by name
(`float-seat-riscv-no-fd`); LLVM records only present
Float/Float payload-helper sites, the rest keep
`arith_cell` (`float-seat-llvm-helper`); the
self-hosted compiler is unchanged
(`float-seat-selfhost-parity`, named open). A loop
accumulator born inside its helper, capacity known at
entry and never escaping or aliasing during the loop,
is written in place turn by turn and finished in place
(`loop-vessel-return`): MAPAPPLY at item-count capacity,
PRODUCT's many path at factor-count capacity, and
ROWSTEP's open-mouth rest rebuild at acc-length-minus-1
capacity (the applied result's append still copies
once), on x64, AArch64, and the LLVM route. The input
vessel, the fn cell, and a partial application's bound
row are never written. A walk's view advanced in place
would change its aliases
(`loop-vessel-return-view-alias`), a stream row chain's
accumulator confinement is no seat claim yet
(`loop-vessel-return-row-chain-confinement`), a partial
clone returned to the next bind and apply's surplus
accumulator stay named open
(`loop-vessel-return-partial-clone`,
`loop-vessel-return-apply-surplus`), RISC-V refuses the
three words in the fn bundle as before, and the
self-hosted compiler is unchanged
(`loop-vessel-return-selfhost-parity`, named open). A
named composition applied where its bound claim states
the stages (`Fn:capture$compose2<Fn:inc;Fn:dbl>`) and
the argument and every intermediate answer seat are
present-certain lowers to direct calls of the stage
labels in written order (`named-compose-direct`), on
x64, AArch64, RISC-V (the APPLY site; the closure
construction still refuses in its fn bundle) and the
LLVM route: no outer `apply_cell`, no compose body
frame, no per-stage `apply_cell` or fn_table dispatch.
A bound, capturing, multi-mouth or unnamed stage, a
`!_`/Maybe/Cell argument, and an intermediate answer
that may be `!_` (the next stage then stands unbound
as a closure value) keep `apply_cell` under named
declines (`named-compose-direct-bound-stage`,
`-capture-stage`, `-arity-stage`, `-unstated-stage`,
`-void-arg`, `-maybe-arg`, `-cell-arg`,
`-intermediate-open`); the stage/CHECKFN/compose
closure construction itself still stands
(`named-compose-direct-closure-construction`), and the
self-hosted compiler is unchanged
(`named-compose-direct-selfhost-parity`, named open).
A structure's keys ride its seat claim through a
parameter mouth (`struct-key-param`): the ordered
claim `Struct{x:Int;y:Int}` states key name, pair
order and absent seat (`y:Void` for a written `!_`
field, a Cell placeholder for a present field no
seat states), so a pattern/field projection reads
its pair slot directly on x64, AArch64, RISC-V and
the LLVM route instead of re-searching by field id
into a Cell seat, and a proven absent key writes
`!_` with no read. A shape join (differing key sets
or pair orders) stands unordered — the search
stands, a key only one exact side carries widens
to its Maybe seat (`struct-key-param-shape-join`) —
a duplicate or unspellable ordinary key stands the
claim unordered and open, a plain `Struct` pin drops
the claim at the entry join (`name-seat-claim-pin`),
and the self-hosted compiler is unchanged
(`struct-key-param-selfhost-parity`, named open).
A list/string traversing entry closes in the seat
(`list-string-entry`): a string beside a written-out
char sequence joins at the mouth as the `CharSeq`
claim with its length bound, and head/tail/rest/
slice/position reads state the element seat and the
shorter sequence instead of opening to Cell, so a
recursive walk's slice result joins its own entry as
the cons/CharSeq claim. A slice collapse stands as
the Maybe cons claim its length readings state
(empty `!_`, a single scalar element alone, a longer
vessel; a vessel element keeps its level), MAT of a
string as the Maybe cons of its chars, and a
one-position GETONE at the element join of a
product/cons claim — the position is a runtime seat,
so the first factor alone never states it. A Maybe
cons/CharSeq slice result bound before the last
mouth states its Maybe seat in the bound row instead
of declining the entry to Cell. Where
the kind decides (EMIT, order, a whole-receive rest
or MAT over a plain `CharSeq`), over a Range whose
element kind no seat states, and for a char fold
whose result kind alternates with length, the seat
declines by name (`list-string-entry-emit` /
`-order` / `-rest-collapse` / `-mat-charseq` /
`-slice-range` / `-mat-range` / `-spread-range` /
`-getone-range`, `typed-foldop-char-str`) and the
cell helper stands; the self-hosted compiler is
unchanged (`list-string-entry-selfhost-parity`,
named open). No new SNIR word stands.
An unresolved package or an unknown name is a
loud refusal with no output; there is no fallback.
Named limits: `dist/` must be built
(`npm run build`), no device is bound at compile time
for `.st` propositions (stdin belongs to the running
program), and the shipped `bin/sign` worker route does
not carry the place/IO slice yet — the self-hosted
compiler has no place literal or stdin runtime, so the
same cell there stands outside its slice, named in the
IR comments.

Worker lookup: `$SIGN_WORKER` (names the whole binary),
else `bin/sign-worker-<host>`, else `bin/sign-worker`. An
absent worker fails loudly with the build command; there
is no silent Node fallback.

The worker binary is also the CLI: `bin/sign` execs it,
and it runs the argv/report contract itself — option.ms
read in C (hierarchy/imports, the same loudness as
`bin/metasign.mjs`, which stays the oracle), defaults,
IR header — fork/execing itself per phase. Node is off
the user path; `bin/sign.mjs` / `bin/sign-native.mjs`
remain the ladder/dev oracle. Named limits: wasm
validation is structural (magic, version, section
bounds), weaker than the Node driver's
`WebAssembly.Module` check; split merge calls the
Sign-written `mergeWords` export, so a rung built from a
bundle without `phaseio` spread refuses merge by name.

Every host worker is a cross compiler, surjective onto
all targets: `--target wasm` (default) emits a WASM module
(the compiler's `bytes` export); native targets emit LLVM
IR (the Sign-written emitter's `ir` export) headed with
that target's triple/datalayout. Linking IR to an
executable is clang/lld's job — a named dependency.
Emitter-slice limits apply to native targets: definitions
outside the slice are named in IR comments, never silently
dropped.

## Modes

- **direct** (default): one worker, `bytes` (or `ir`).
- **--cut**: stage1 / analyze / gen in fresh native
  workers, joined by phase files.
- **--split**: per-package stage1 in fresh workers, stub
  main, merge in a fresh worker (`merge` mode, the
  Sign-written `mergeWords` in `selfhost/phaseio.sn`),
  then analyze/gen. The bundle-scale path; the compiler
  bundle reproduces the fixpoint byte-for-byte through
  it, with no Node anywhere on the path.

A pkgs folder may carry `option.ms`, its assembly/settings
declaration (linker-script shape; legacy `metasign.ms`/
`metasign.sn` still read, two spellings fail loudly).
Settings inherit from parent folders, child winning
field by field; `imports: [`path.ms`]` pulls another
*.ms in at lower priority, and `exports` names the
promised face (`face` is the legacy spelling).
The `*.ms` format is a yaml-equivalent expression —
indented maps, block/flow lists, string/number/bool
scalars, spelled as a Sign structure — so beside `entry`
(the main file), `modules` (spread order), and `face`
(promised exports) it carries nested `options`
(`target`/`mode`/`out`/`st`/`quiet`/`llvm` driver
defaults — a declared folder needs no command-line
options, explicit CLI still wins; `out`/`st` are
relative to the option folder;
`opt` declared and named in the IR header, emitter
application is a later slice), `linker` (`cc`/`args`/
`sysroot`), and `targets` (per-architecture
`triple`/`datalayout`/`cpu`/`features` description).
When the compiled source is that entry, the driver
validates the declaration against the folder — spread
order must agree with the entry's `@~` lines, face names
must be defined — --split compiles exactly the declared
modules, and native IR is headed with the declared target
description and linker line. An option.ms beside the input
also governs when `--pkgs` is omitted. Unknown fields at
any level fail loudly. The option file is read by the
driver and never spread into the program; a folder
without one is a plain package folder.
`selfhost/option.ms` is the compiler bundle's own
declaration.
- **--llvm / native --target**: direct mode only (named
  limit, exit 2 with --split/--cut).

## Files

- `sign` — shell wrapper execing the native binary.
- `sign.mjs` — driver CLI over the native worker
  (ladder/dev oracle; not on the user path). Its
  `--direct` mode is the SNIR direct route above.
- `libresolve.mjs` — host library resolution shared by
  the driver and the language server (same folder, then
  `--pkgs`, then `lib/` for operators/io/fs).
- `build-native.mjs` — build `sign-worker-<target>` from
  a seed fixpoint WASM.
- `sign-native.mjs` — phase-cut driver (worker build +
  direct/cut/split/seq), shared by the ladder and the
  tests. Its split still merges in JS (`mergeStage1`),
  the oracle the Sign merge is pinned against.
- `wasm2llvm.mjs` — seed WASM -> LLVM IR translator
  (mini-convention subset, loud refusal outside it;
  target triple/datalayout per host).
- `phaseio.mjs` — phase-file serialize/deserialize/merge
  (JS oracle). The merge itself lives in Sign in
  `selfhost/phaseio.sn`, spread into the compiler bundle
  and called by the worker's `merge` mode; stub
  generation lives in the worker (`stub` mode).
- `metasign.mjs` — option.ms reader (hierarchy/imports),
  the oracle for the C reader in the harness;
  `option.sn` — the same settings merge written in Sign.

## Tests

The selfhost / typehost / llvmhost suites drive the
native path and need a seed artifact:
`SIGN_COMPILER_WASM=<seed.wasm> npm test`. Without it (or
without clang) they skip, named.

## Language server

`node bin/sign-lsp.mjs` speaks LSP over stdio (after
`npm run build`): diagnostics, document symbols, completion,
and hover types, all from core's own reader and type
derivation (`src/lsp.ts`, no dependencies). It replaces the
old root `LanguageServer/` folder once its ground is covered.
