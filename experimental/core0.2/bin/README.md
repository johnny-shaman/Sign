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
bin/sign input.sn --target x64|aarch64|riscv64 [-o out.ll]
bin/sign --llvm input.sn [-o out.ll]
bin/sign --version
```

Worker lookup: `$SIGN_WORKER`, else
`bin/sign-worker-<host>`, else `bin/sign-worker`. An absent
worker fails loudly with the build command. The wrapper
needs Node; the worker itself is native. (Slice 2 ports
the split merge into the worker for a fully native CLI.)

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
  main, merge (in the wrapper, for now), then gen. The
  bundle-scale path; the six-module compiler bundle
  reproduces the fixpoint byte-for-byte through it.
- **--llvm / native --target**: direct mode only (named
  limit, exit 2 with --split/--cut).

## Files

- `sign` — shell wrapper.
- `sign.mjs` — driver CLI over the native worker.
- `build-native.mjs` — build `sign-worker-<target>` from
  a seed fixpoint WASM.
- `sign-native.mjs` — phase-cut driver (worker build +
  direct/cut/split/seq), shared by the wrapper, the
  ladder, and the tests.
- `wasm2llvm.mjs` — seed WASM -> LLVM IR translator
  (mini-convention subset, loud refusal outside it;
  target triple/datalayout per host).
- `phaseio.mjs` — phase-file serialize/deserialize/merge.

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
