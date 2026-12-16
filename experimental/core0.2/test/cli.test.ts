import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// The native CLI parent in src/llvm/rt-x64-harness.c
// (slice A of CLI standalone): the worker binary is also
// `sign`, fork/execing itself per phase. These tests link
// the harness against a stub compiler (canned bytes/ir
// exports), so argv/option/header/report behavior needs
// neither a seed rung nor Node at run time. The real
// worker A/B against bin/sign.mjs is probe work
// (probes/auto-cli), not this suite.

const clangMissing =
  spawnSync("clang", ["--version"], { encoding: "utf8" }).status !== 0;

const STUB_C = `
#include <stdint.h>
#include <string.h>
extern char *sign_mem_base;
const int64_t sign_input_cells[3] = {8, 16, 24};
static int64_t heap_top = 65536;
int64_t sign_heap_top(void) { return heap_top; }
void sign_set_heap_top(int64_t v) { heap_top = v; }
int64_t sign_delay_top(void) { return 24LL << 30; }
typedef struct { int64_t v; int32_t p; } Pair;
Pair sign_exp_bytes(void) {
  static const unsigned char wasm[] = {0, 'a', 's', 'm', 1, 0, 0, 0};
  int64_t addr = 1 << 20;
  int64_t *cell = (int64_t *)(sign_mem_base + addr);
  cell[0] = 8;
  for (int i = 0; i < 8; i++) cell[i + 1] = wasm[i];
  Pair p = { addr, 1 };
  return p;
}
Pair sign_exp_ir(void) {
  const char *ir = "; Sign-written LLVM emitter\\ndefine i64 @f() { ret i64 1 }\\n";
  int64_t addr = 1 << 20;
  int64_t *cell = (int64_t *)(sign_mem_base + addr);
  long n = strlen(ir);
  cell[0] = n;
  for (long i = 0; i < n; i++) cell[i + 1] = (unsigned char)ir[i];
  Pair p = { addr, 1 };
  return p;
}
`;

function buildCli(dir: string): string {
  const stub = join(dir, "stub.c");
  writeFileSync(stub, STUB_C);
  const exe = join(dir, "sign-stub");
  execFileSync("clang", [
    "-O2",
    join(process.cwd(), "src/llvm/rt-x64-harness.c"),
    stub, "-o", exe, "-lpthread", "-lm",
  ], { encoding: "utf8", timeout: 120000 });
  return exe;
}

function run(exe: string, args: string[], cwd: string) {
  const r = spawnSync(exe, args, { cwd, encoding: "utf8", timeout: 60000 });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

test("cli: native parent argv, direct, llvm header, named limits",
  { skip: clangMissing ? "clang is not available" : false }, () => {
    const dir = mkdtempSync(join(tmpdir(), "sign-cli-"));
    const exe = buildCli(dir);
    writeFileSync(join(dir, "prog.sn"), "#answer : 40\n");

    const help = run(exe, ["--help"], dir);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /usage: sign input\.sn/);

    const version = run(exe, ["--version"], dir);
    assert.equal(version.status, 0);
    assert.match(version.stdout,
      /^sign native worker driver \(host (x64|aarch64|riscv64), worker .+\)\n$/);

    // Sequential argv: help before an unknown flag wins,
    // after it loses (sign.mjs loop order).
    assert.equal(run(exe, ["--help", "--bogus"], dir).status, 0);
    const bogus = run(exe, ["--bogus", "--help"], dir);
    assert.equal(bogus.status, 2);
    assert.match(bogus.stderr, /sign: unknown option --bogus/);

    const missing = run(exe, ["missing.sn"], dir);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /sign: no such input missing\.sn/);

    // Missing flag value is usage (JS silently defaults;
    // named tightening).
    assert.equal(run(exe, ["prog.sn", "-o"], dir).status, 2);

    const unknownTarget = run(exe, ["prog.sn", "--target", "sparc"], dir);
    assert.equal(unknownTarget.status, 2);
    assert.match(unknownTarget.stderr, /sign: unknown target sparc/);

    const llvmSplit = run(exe, ["prog.sn", "--llvm", "--split"], dir);
    assert.equal(llvmSplit.status, 2);
    assert.match(llvmSplit.stderr, /--llvm is direct-mode only/);

    // Direct: canned wasm written, report sha256 agrees
    // with Node's (pins the C SHA-256).
    const direct = run(exe, ["prog.sn"], dir);
    assert.equal(direct.status, 0, direct.stderr);
    const wasm = readFileSync(join(dir, "prog.wasm"));
    assert.deepEqual([...wasm], [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
    const sha = createHash("sha256").update(wasm).digest("hex");
    assert.match(direct.stdout,
      new RegExp(`^prog\\.wasm: 8B sha256 ${sha} \\(direct/wasm, \\d+ms\\)\n$`));

    // Quiet suppresses the report.
    const quiet = run(exe, ["prog.sn", "-q", "-o", "q.wasm"], dir);
    assert.equal(quiet.status, 0);
    assert.equal(quiet.stdout, "");

    // LLVM headers pin the built-in TARGETS copy against
    // bin/wasm2llvm.mjs for all three targets.
    const headers: Record<string, [string, string]> = {
      x64: ["x86_64-pc-linux-gnu",
        "e-m:e-p270:32:32-p271:32:32-p272:64:64-i64:64-i128:128-f80:128-n8:16:32:64-S128"],
      aarch64: ["aarch64-unknown-linux-gnu",
        "e-m:e-i8:8:32-i16:16:32-i64:64-i128:128-n32:64-S128"],
      riscv64: ["riscv64-unknown-elf",
        "e-m:e-p:64:64-i64:64-i128:128-n64-S128"],
    };
    for (const [target, [triple, datalayout]] of Object.entries(headers)) {
      const r = run(exe, ["prog.sn", "--target", target, "-o", `${target}.ll`], dir);
      assert.equal(r.status, 0, r.stderr);
      const ll = readFileSync(join(dir, `${target}.ll`), "utf8");
      assert.ok(ll.startsWith(
        `; sign --target ${target} (link with clang/lld for ${triple})\n` +
        `target datalayout = "${datalayout}"\n` +
        `target triple = "${triple}"\n` +
        "; Sign-written LLVM emitter\n"), ll);
      assert.match(r.stdout, new RegExp(`\\(llvm/${target}, \\d+ms\\)`));
    }

    // --split and a governing option.ms are named loud
    // limits, never silently different answers.
    const split = run(exe, ["prog.sn", "--split"], dir);
    assert.equal(split.status, 1);
    assert.match(split.stderr, /--split is not in the native CLI yet/);

    const governed = join(dir, "governed");
    mkdirSync(governed);
    writeFileSync(join(governed, "prog.sn"), "#answer : 40\n");
    writeFileSync(join(governed, "option.ms"),
      "#option:\n\toptions:\n\t\ttarget: `x64`\n");
    const decl = run(exe, ["governed/prog.sn"], dir);
    assert.equal(decl.status, 1);
    assert.match(decl.stderr, /option\.ms governs this folder/);
    assert.ok(!existsSync(join(governed, "prog.wasm")));

    // Cut against the stub (no stage1 export) maps the
    // child failure to a named phase failure.
    const cut = run(exe, ["prog.sn", "--cut"], dir);
    assert.equal(cut.status, 1);
    assert.match(cut.stderr, /sign: stage1 failed \(exit 1\)/);

    // Internal worker shape still dispatches as a worker.
    const worker = run(exe, ["bytes", "--src", "prog.sn", "--out", "w.wasm"], dir);
    assert.equal(worker.status, 0, worker.stderr);
    assert.match(worker.stdout, /^\{"heap":\d+,"rss_kb":\d+,"ms":\d+,"bytes":8\}\n$/);
  });
