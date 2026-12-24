#!/usr/bin/env node
// build-native — build the native Sign compiler worker for
// one host machine (x64 / aarch64 / riscv64) from a seed
// compiler WASM (the fixpoint artifact, obtained from a
// previous release or a ladder rung — it is a build-time
// input only and is never shipped or run as WASM).
//
//   node bin/build-native.mjs --compiler seed.wasm \
//        --target x64 [-o bin/sign-worker-x64] [--sysroot dir]
//
// The seed is translated to LLVM IR (wasm2llvm.mjs, target
// triple/datalayout named) and linked with the portable
// harness runtime by clang. Cross targets need a target
// libc: pass --sysroot, or the link fails loudly. The
// output worker speaks bytes/stage1/analyze/gen/ir modes
// and is what bin/sign.mjs drives. Every worker is a
// cross compiler: --target on the driver selects the
// output (wasm bytes, or LLVM IR headed for x64 /
// aarch64 / riscv64), independent of the host.
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { buildWorker } from "./sign-native.mjs";
import { copyFileSync, chmodSync } from "node:fs";

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
let compiler = null, target = "x64", out = null, sysroot = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--compiler") compiler = argv[++i];
  else if (a === "--target") target = argv[++i];
  else if (a === "-o") out = argv[++i];
  else if (a === "--sysroot") sysroot = argv[++i];
  else { console.error(`build-native: unknown option ${a}`); process.exit(2); }
}
if (!compiler || !existsSync(compiler)) {
  console.error("usage: build-native --compiler seed.wasm --target x64|aarch64|riscv64 [-o out] [--sysroot dir]");
  process.exit(2);
}
out ??= join(HERE, `sign-worker-${target}`);
try {
  const { worker, sha, size } = buildWorker(compiler, [8, 16, 24], target, sysroot);
  copyFileSync(worker, out);
  chmodSync(out, 0o755);
  console.log(`${out}: native ${target} worker from seed ${size}B sha256 ${sha}`);
} catch (e) {
  console.error(`build-native: ${e?.message ?? e}`);
  console.error("cross targets need a target libc (--sysroot); object code alone is not a worker");
  process.exit(1);
}
