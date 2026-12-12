# sign — Sign compiler driver

The compiler inside is the self-hosted fixpoint binary
(C3 == C4 byte-identical, 2026-12-12, 1,289,898B,
sha256 `0aaf3d9caa6f1ec1db1c246e5ff03e4f7e7485dec7714351a52527f2c8d4f645`),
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

Verified 2026-12-12: a small program compiles and answers
42; a medium multi-module program answers identically in all
three modes (direct and --cut byte-identical); the compiler
bundle itself, compiled through `--split`, reproduces the
embedded fixpoint binary byte-for-byte in ~42 s.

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

Verified 2026-12-13: C3 (heap-list compiler) native split
compile of the bundle produced C4 byte-identical to C3
(1,411,381B, sha256 be6a35fc…) — fixpoint reached natively
where the wasm ladder OOMed at stage1-codegen (heap
8.68 GiB, RSS 5.24 GiB file-backed). The embed above is
that fixpoint. Native medium --cut is byte-identical to
the wasm driver.
