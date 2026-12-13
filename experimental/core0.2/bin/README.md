# sign — Sign compiler driver

The compiler inside is the self-hosted fixpoint binary
(spec reading, negative/range reading, and the
mini cond-get/arm-projection CSE: a name get tested in a branch
condition is shared in the arm; C2 == C3 byte-identical
via the native split ladder, 2026-12-13, 1,505,042B,
sha256 `a4c1316e290a529059bd62600d6342e2bc2be4e26d569dbc9fb68e40299c484d`),
embedded as base64 text in `compiler-wasm.mjs` because the
repository push path carries UTF-8 text only. The driver
checks the sha256 before instantiating; a corrupted embed
fails loudly. All compilation is done by the Sign-written
compiler itself — this driver only feeds inputs and carries
phase files between fresh processes.

## Usage

```sh
bin/sign input.sn [-o out.wasm] [--st file.st] [--pkgs dir]
          [--split | --cut] [--quiet]
bin/sign --version
```

Requires Node >= 22 (memory64). After cloning, `chmod +x
bin/sign` once (or call `sh bin/sign ...` / `node
bin/sign.mjs ...`).

- `--pkgs dir`: every `*.sn` in the directory is a package,
  spread from source with `name@~`.
- `--st file.st`: type/assertion ledger text handed to the
  compiler's `stText` input.
- Default output: input name with `.wasm` beside the input.
  The driver prints output size, sha256, mode, and time.

## Modes

- **direct** (default): one compiler instance, `bytes`
  export. Small and medium programs.
- **--cut**: stage1, analysis, and generation each run in a
  fresh process/heap, joined by phase files (words). Peak
  memory becomes the largest phase, not the sum.
- **--split**: per-package stage1 in fresh processes, a stub
  main (marked dummy defs with correct arities), merge in
  main-source spread order, then the `--cut` generation.
  This is the bundle-scale path.

Verified 2026-12-13: `f : x ? x * 10` with
`#answer : f 3 + 1` compiles and answers 40 (the TS oracle
also answers 40); selfhost/spec/prog8.sn answers
40/40/200/30/299/-10; prog10.sn (comparison chains)
answers 5/2/3/0/1, and `0 <= 5 <= 10` answers 5;
prog11.sn (cond-arm CSE) answers 40/0/30/61/20/120. The
compiler bundle itself, compiled through the native
`--split` ladder, reproduces the embedded fixpoint binary
byte-for-byte (C2 == C3).

## Files

- `sign` — shell wrapper (sets the V8 stack size).
- `sign.mjs` — the driver (CLI, workers, stub/merge glue).
- `compiler-wasm.mjs` — generated embed; do not edit by hand.
- `make-compiler-wasm.mjs` — regenerate the embed from a new
  fixpoint wasm: `node bin/make-compiler-wasm.mjs <wasm>`.
  Input cells are recorded in the generated header; if a new
  compiler's input order changes, update them there.
- `phaseio.mjs` — phase-file serialize/deserialize/merge,
  copied from `dist/src/phaseio.js` (source: `src/phaseio.ts`).
  Refresh the copy when the phase format changes.

## Limits

- Node is required; there is no native executable yet. The
  embedded compiler declares an 8 GiB memory minimum
  (virtual; pages commit on use).
- Bundle scale needs `--split`; direct mode on the full
  bundle exceeds a 6 GiB heap.
- `--split` output can differ in bytes from direct output
  (stub/merge defs are retained); answers agree where tested.

## Native x64 harness

`sign-native.mjs` drives a compiler rung natively: the rung's
WASM is AOT-translated to LLVM IR (`wasm2llvm.mjs`, mini
convention subset, loud refusal outside it), built by clang
with `src/llvm/rt-x64-harness.c` (file-backed 32 GiB virtual
memory, delay stack relocated to 24 GiB, input cells, words
phase files), and run through the same per-module stage1 /
merge / analyze / gen cuts in fresh native workers.

Verified 2026-12-13: the previous fixpoint (1,411,381B,
sha256 be6a35fc…) compiled the bracketed spec-reading bundle
to C1 (1,437,136B, bc2dcbb4…); C1 compiled it to C2 and C2
reproduced itself byte-identically as C3 (1,446,939B,
ef79cb4b…) — the embed above is that fixpoint. The bundle
package directory for `--split` is the five modules
(tools/lexer/parser/front/codegen); pointing `--pkgs` at
selfhost/ itself also splits main/type and merge refuses a
duplicate `len`. Native medium --cut is byte-identical to
the wasm driver.

The selfhost / typehost test suites drive this native path
(`test/native-harness.ts`): the embedded fixpoint compiler
compiles the spec programs directly (`--export bytesNF` for
the unfolded generation, `--stage1` for stage-1 words), and
programs exporting a sequence of Ints as `st` (type.sn, the
tree probe, the counts driver) or `ir` (llvm.sn, the
Sign-written LLVM emitter's first slice) are split-compiled
once and run through the worker's sequence mode (`--seq
--export st|ir`, `--cells
pkgs,src,stText`, `--full-inputs` when pkgs/stText must read
as empty sequences). Without clang those suites skip, named.
