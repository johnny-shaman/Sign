# sign — Sign compiler driver

The compiler inside is the self-hosted fixpoint binary
(the LLVM IR emitter `llvm.sn` wired into `main.sn` as the
sixth module, with kp presence erasure — bare twins for
definitions proven always-present; C1 == C2 byte-identical
via the native split ladder, 2026-12-14, 3,915,691B,
sha256 `955e8faae0307f64209e0a7267fb28e8245c9ab5e5b3ec11aacd689e4bb42751`),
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
bin/sign --llvm input.sn [-o out.ll] [--pkgs dir] [--quiet]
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
- **--llvm**: direct mode only, `ir` export instead of
  `bytes`: LLVM IR text from the Sign-written emitter
  (`selfhost/llvm.sn`, wired into `main.sn` with `llvm@~`).
  Default output is the input name with `.ll`. Presence
  pairs `{ i64, i1 }` are carried, and definitions proven
  always-present (kp) also get a bare twin
  `@sign.<id>.bare` (i64 seats, i64 result) that proven
  call sites use directly. Definitions outside the emitter
  slice are named in IR comments
  (`; <name> sign.<id>: outside the slice`), never silently
  dropped. `--llvm` with `--split`/`--cut` is a named limit
  (exit 2): the phase files carry stage1 for bytes
  generation, not `ir`.

Verified 2026-12-14: `f : x ? x * 10` with
`#answer : f 3 + 1` compiles and answers 40; `--llvm` on a
vessel/sum/half program emits IR with a bare twin for the
kp `half` (`@sign.5.bare`) and pair-only `sum`/`answer`.
The compiler bundle itself (six modules), compiled through
the native `--split` ladder, reproduces the embedded
fixpoint binary byte-for-byte (C1 == C2, 3,915,691B).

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
- `--llvm` is direct-mode only (see Modes), and the emitter
  slice covers scalar/vessel definitions in its documented
  shape; comparisons, vessels, bracket seats, and recursion
  stay pair-only (no bare twin — the kp proof's named
  limits).

## Native x64 harness

`sign-native.mjs` drives a compiler rung natively: the rung's
WASM is AOT-translated to LLVM IR (`wasm2llvm.mjs`, mini
convention subset, loud refusal outside it), built by clang
with `src/llvm/rt-x64-harness.c` (file-backed 32 GiB virtual
memory, delay stack relocated to 24 GiB, input cells, words
phase files), and run through the same per-module stage1 /
merge / analyze / gen cuts in fresh native workers.

Verified 2026-12-14: the previous fixpoint (2,748,640B,
sha256 6ea2fc9d…) compiled the six-module bundle to C1
(3,915,691B, 955e8faa…); C1 reproduced itself
byte-identically as C2 — the embed above is that
fixpoint. Nested vessels of one depth and finite ranges
(interval and ~+ ~- ~* stepped, lazy descriptor) are
admitted by the emitter; mixed depth, open ranges, ~/ ~^
steps, and unproven-present ends skip by name. The bundle
package directory for `--split` is the six modules
(tools/lexer/parser/front/codegen/llvm); pointing `--pkgs` at
selfhost/ itself also splits main/type and merge refuses a
duplicate `len`. Native medium --cut is byte-identical to
the wasm driver.

The selfhost / typehost test suites drive this native path
(`test/native-harness.ts`): the embedded fixpoint compiler
compiles the spec programs directly (`--export bytesNF` for
the unfolded generation, `--stage1` for stage-1 words), and
programs exporting a sequence of Ints as `st` (type.sn, the
tree probe, the counts driver) or `ir` (llvm.sn, the
Sign-written LLVM emitter) are split-compiled
once and run through the worker's sequence mode (`--seq
--export st|ir`, `--cells
pkgs,src,stText`, `--full-inputs` when pkgs/stText must read
as empty sequences). Without clang those suites skip, named.
