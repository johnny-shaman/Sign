import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// The native CLI parent in src/llvm/rt-x64-harness.c
// (CLI standalone): the worker binary is also `sign`,
// fork/execing itself per phase, reading option.ms in C
// and merging split stage1 through the mergeWords
// export. These tests link the harness against a stub
// compiler (canned bytes/ir/stage1/analyze/gen/merge
// exports), so argv/option/header/report behavior needs
// neither a seed rung nor Node at run time. The real
// worker A/B against bin/sign.mjs is probe work
// (probes/auto-cli, probes/auto-cli2), not this suite.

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
static int64_t *rec_at(int64_t addr) {
  return (int64_t *)(sign_mem_base + addr);
}
static Pair pair_at(int64_t addr) { Pair p = { addr, 1 }; return p; }
/* Empty cons: a [0] record. */
static int64_t empty_cons(void) {
  int64_t addr = 2 << 20;
  rec_at(addr)[0] = 1; rec_at(addr)[1] = 0;
  return addr;
}
Pair sign_exp_stage1(void) {
  int64_t pp = 3 << 20, root = 4 << 20;
  rec_at(pp)[0] = 3;
  rec_at(pp)[1] = rec_at(pp)[2] = rec_at(pp)[3] = empty_cons();
  rec_at(root)[0] = 2;
  rec_at(root)[1] = pp; rec_at(root)[2] = empty_cons();
  return pair_at(root);
}
Pair sign_exp_inputsListPats(int64_t a, int64_t b, int64_t c, int64_t d) {
  (void)a; (void)b; (void)c; (void)d; return pair_at(empty_cons());
}
static Pair pair_rec(void) {
  int64_t addr = 5 << 20;
  rec_at(addr)[0] = 2; rec_at(addr)[1] = empty_cons(); rec_at(addr)[2] = 0;
  return pair_at(addr);
}
Pair sign_exp_memoAssign(int64_t a, int64_t b, int64_t c) {
  (void)a; (void)b; (void)c; return pair_rec();
}
Pair sign_exp_asPats(int64_t a, int64_t b, int64_t c) {
  (void)a; (void)b; (void)c; return pair_at(empty_cons());
}
Pair sign_exp_roPats(int64_t a, int64_t b, int64_t c) {
  (void)a; (void)b; (void)c; return pair_at(empty_cons());
}
Pair sign_exp_rwGates(int64_t a, int64_t b, int64_t c) {
  (void)a; (void)b; (void)c; return pair_at(empty_cons());
}
Pair sign_exp_rwFreshRet(int64_t a, int64_t b) {
  (void)a; (void)b; return pair_at(empty_cons());
}
Pair sign_exp_rwNeeded(int64_t a, int64_t b, int64_t c, int64_t d, int64_t e) {
  (void)a; (void)b; (void)c; (void)d; (void)e; return pair_at(empty_cons());
}
Pair sign_exp_rwPats(int64_t a, int64_t b, int64_t c, int64_t d) {
  (void)a; (void)b; (void)c; (void)d; return pair_at(empty_cons());
}
Pair sign_exp_rwDefs(int64_t a, int64_t b, int64_t c, int64_t d, int64_t e, int64_t f) {
  (void)a; (void)b; (void)c; (void)d; (void)e; (void)f;
  return pair_at(empty_cons());
}
Pair sign_exp_hlRels(int64_t a, int64_t b, int64_t c, int64_t d, int64_t e, int64_t f) {
  (void)a; (void)b; (void)c; (void)d; (void)e; (void)f;
  return pair_at(empty_cons());
}
Pair sign_exp_rwSig(int64_t a, int64_t b, int64_t c, int64_t d, int64_t e, int64_t f) {
  (void)a; (void)b; (void)c; (void)d; (void)e; (void)f; return pair_rec();
}
Pair sign_exp_genModuleGo5(int64_t a, int64_t b, int64_t c, int64_t d,
                           int64_t e, int64_t f, int64_t g, int64_t h) {
  (void)a; (void)b; (void)c; (void)d; (void)e; (void)f; (void)g; (void)h;
  return sign_exp_bytes();
}
Pair sign_exp_mergeWords(int64_t a, int64_t b) {
  (void)a; (void)b;
  static const int64_t words[] = {1, 0, 0, 0, 0, 0, 0, 0, 0};
  int64_t addr = 6 << 20;
  rec_at(addr)[0] = 9;
  for (int i = 0; i < 9; i++) rec_at(addr)[i + 1] = words[i];
  return pair_at(addr);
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

test("cli: native parent argv, option.ms, split merge, bin/sign switch",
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

    // Cut through the stub phases stands.
    const cut = run(exe, ["prog.sn", "--cut", "-o", "cut.wasm"], dir);
    assert.equal(cut.status, 0, cut.stderr);
    assert.match(cut.stdout, /\(cut\/wasm, \d+ms\)/);

    // Split without --pkgs (and no governing declaration)
    // is the JS driver's named refusal.
    const splitNoPkgs = run(exe, ["prog.sn", "--split"], dir);
    assert.equal(splitNoPkgs.status, 1);
    assert.match(splitNoPkgs.stderr, /sign: --split needs --pkgs/);

    // A governing option.ms: declared target/mode/out/
    // quiet/linker/targets stand with no CLI options, and
    // the IR header names them (metasign.test.ts shape).
    const governed = join(dir, "governed");
    mkdirSync(governed);
    writeFileSync(join(governed, "a.sn"), "#y : 1\n");
    writeFileSync(join(governed, "main.sn"), "a@~\n#x : 2\n");
    writeFileSync(join(governed, "option.ms"), [
      "#option:",
      "\tentry: `main`",
      "\tmodules: [`a`]",
      "\texports: [`x`]",
      "\toptions:",
      "\t\ttarget: `x64`",
      "\t\tmode: `direct`",
      "\t\topt: `O2`",
      "\t\tout: `declared.ll`",
      "\t\tquiet: true",
      "\tlinker:",
      "\t\tcc: `clang`",
      "\t\targs: [`-O2` `-lm`]",
      "\ttargets:",
      "\t\tx64:",
      "\t\t\ttriple: `x86_64-unknown-linux-musl`",
      "\t\t\tdatalayout: `e-m:e-i64:64-f80:128-n8:16:32:64-S128`",
      "\t\t\tcpu: `x86-64-v2`",
      "",
    ].join("\n"));
    const decl = run(exe, ["governed/main.sn"], dir);
    assert.equal(decl.status, 0, decl.stderr);
    assert.equal(decl.stdout, "");
    const declared = readFileSync(join(governed, "declared.ll"), "utf8");
    assert.match(declared, /^; sign --target x64/m);
    assert.match(declared, /; sign linker: clang -O2 -lm \(option\.ms\)/);
    assert.match(declared, /; sign options\.opt: O2/);
    assert.match(declared, /; sign target cpu: x86-64-v2/);
    assert.match(declared, /target triple = "x86_64-unknown-linux-musl"/);
    // Explicit CLI target wins over the declared default.
    const cliWins = run(exe,
      ["governed/main.sn", "--target", "aarch64", "-o", "governed/cli.ll", "-q"], dir);
    assert.equal(cliWins.status, 0, cliWins.stderr);
    assert.match(readFileSync(join(governed, "cli.ll"), "utf8"),
      /target triple = "aarch64-unknown-linux-gnu"/);
    // Another entry borrowing the folder is not governed:
    // plain direct wasm, no declared defaults.
    writeFileSync(join(governed, "other.sn"), "#z : 3\n");
    const borrowed = run(exe, ["governed/other.sn"], dir);
    assert.equal(borrowed.status, 0, borrowed.stderr);
    assert.match(borrowed.stdout, /other\.wasm: 8B .* \(direct\/wasm,/);

    // Declared split mode: `sign main.sn` alone splits,
    // merging through the mergeWords export.
    const splitDir = join(dir, "splitfold");
    mkdirSync(splitDir);
    writeFileSync(join(splitDir, "a.sn"), "#y : 1\n");
    writeFileSync(join(splitDir, "main.sn"), "a@~\n#x : 2\n");
    writeFileSync(join(splitDir, "option.ms"), [
      "#option:",
      "\tentry: `main`",
      "\tmodules: [`a`]",
      "\texports: [`x`]",
      "\toptions:",
      "\t\tmode: `split`",
      "",
    ].join("\n"));
    const split = run(exe, ["splitfold/main.sn"], dir);
    assert.equal(split.status, 0, split.stderr);
    assert.match(split.stdout, /main\.wasm: 8B .* \(split\/wasm,/);
    assert.ok(existsSync(join(splitDir, "main.wasm")));

    // Hierarchy + imports: parent settings inherit into a
    // child without option.ms, child wins per field.
    const hier = join(dir, "hier");
    const hierChild = join(hier, "child");
    mkdirSync(hierChild, { recursive: true });
    writeFileSync(join(hier, "arch.ms"),
      "#option:\n\toptions:\n\t\ttarget: `x64`\n");
    writeFileSync(join(hier, "option.ms"),
      "#option:\n\timports: [`arch.ms`]\n\toptions:\n\t\tquiet: true\n");
    writeFileSync(join(hierChild, "prog.sn"), "#answer : 40\n");
    const inherited = run(exe, ["hier/child/prog.sn"], dir);
    assert.equal(inherited.status, 0, inherited.stderr);
    assert.equal(inherited.stdout, "");
    assert.ok(existsSync(join(hierChild, "prog.ll")));
    writeFileSync(join(hierChild, "option.ms"),
      "#option:\n\toptions:\n\t\ttarget: `wasm`\n\t\tquiet: false\n");
    const childWins = run(exe, ["hier/child/prog.sn", "-o", "hier/child/p.wasm"], dir);
    assert.equal(childWins.status, 0, childWins.stderr);
    assert.match(childWins.stdout, /\(direct\/wasm,/);

    // Loudness: unknown field, two spellings, import
    // cycle, spread disagreement — named, exit 1, no
    // output written under different defaults.
    const loud = join(dir, "loud");
    mkdirSync(loud);
    writeFileSync(join(loud, "prog.sn"), "#answer : 40\n");
    writeFileSync(join(loud, "option.ms"),
      "#option:\n\tsections: [`a`]\n");
    const unknown = run(exe, ["loud/prog.sn"], dir);
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /unknown field sections/);
    writeFileSync(join(loud, "metasign.ms"),
      "#option:\n\toptions:\n\t\tquiet: true\n");
    const both = run(exe, ["loud/prog.sn"], dir);
    assert.equal(both.status, 1);
    assert.match(both.stderr, /both option\.ms and metasign\.ms/);
    const cycle = join(dir, "cycle");
    mkdirSync(cycle);
    writeFileSync(join(cycle, "prog.sn"), "#answer : 40\n");
    writeFileSync(join(cycle, "option.ms"),
      "#option:\n\timports: [`loop.ms`]\n");
    writeFileSync(join(cycle, "loop.ms"),
      "#option:\n\timports: [`option.ms`]\n");
    const cyc = run(exe, ["cycle/prog.sn"], dir);
    assert.equal(cyc.status, 1);
    assert.match(cyc.stderr, /import cycle/);
    const disagree = join(dir, "disagree");
    mkdirSync(disagree);
    writeFileSync(join(disagree, "a.sn"), "#y : 1\n");
    writeFileSync(join(disagree, "main.sn"), "b@~\n#x : 2\n");
    writeFileSync(join(disagree, "option.ms"),
      "#option:\n\tentry: `main`\n\tmodules: [`a`]\n\texports: [`x`]\n");
    const dis = run(exe, ["disagree/main.sn"], dir);
    assert.equal(dis.status, 1);
    assert.match(dis.stderr, /disagree with the entry spread/);
    assert.ok(!existsSync(join(disagree, "main.wasm")));

    // bin/sign execs the native binary (SIGN_WORKER names
    // it whole); absent worker is loud, no Node fallback.
    const signSh = join(process.cwd(), "bin/sign");
    const viaSh = spawnSync("sh", [signSh, "--help"],
      { cwd: dir, encoding: "utf8", env: { ...process.env, SIGN_WORKER: exe } });
    assert.equal(viaSh.status, 0);
    assert.match(viaSh.stdout, /usage: sign input\.sn/);
    const lonely = join(dir, "lonely");
    mkdirSync(lonely);
    writeFileSync(join(lonely, "sign"), readFileSync(signSh));
    const absent = spawnSync("sh", [join(lonely, "sign"), "--help"],
      { cwd: dir, encoding: "utf8",
        env: { ...process.env, SIGN_WORKER: "" } });
    assert.equal(absent.status, 1);
    assert.match(absent.stderr, /no native sign worker found/);

    // Internal worker shape still dispatches as a worker.
    const worker = run(exe, ["bytes", "--src", "prog.sn", "--out", "w.wasm"], dir);
    assert.equal(worker.status, 0, worker.stderr);
    assert.match(worker.stdout, /^\{"heap":\d+,"rss_kb":\d+,"ms":\d+,"bytes":8\}\n$/);
  });
