import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/** Native-driver harness for the selfhost / typehost suites
 *  (designer, 2026-12-13: ハーネスを native ドライバー経由に).
 *
 *  The Sign-written compiler under test is the embedded
 *  fixpoint binary (bin/compiler-wasm.mjs), driven as a
 *  native x64 worker through bin/sign-native.mjs — the same
 *  path the ladder uses — instead of compiling the bundle
 *  with the TS compiler, whose slice no longer admits it
 *  (the uleb sequence cascade). Programs that export a
 *  sequence of Ints as `st` (type.sn, the tree probe, the
 *  counts driver) are compiled once by that compiler
 *  (--split over their module bundle, cached by source
 *  hash in the temp dir) and then run natively through
 *  the worker's st mode.
 *
 *  The native worker is AOT-built by clang on first use
 *  and cached by content hash (bin/sign-native.mjs), so
 *  the first test in a cold temp dir pays the build and
 *  the rest are process spawns. Without clang the suites
 *  skip, named, the way the aarch64 qemu tests skip. */

const here = fileURLToPath(new URL(".", import.meta.url));
// dist/test/ -> the package root is two levels up, the
// same arrangement the suites' ../../selfhost reads use.
const root = join(here, "..", "..");
const signNative = join(root, "bin", "sign-native.mjs");
const cacheDir = join(tmpdir(), "sign-native-harness");
mkdirSync(cacheDir, { recursive: true });

const sha256 = (data: string | Uint8Array): string =>
  createHash("sha256").update(data).digest("hex");

/** Why the native suites cannot run here, or undefined. */
export const nativeSkip: string | undefined =
  spawnSync("clang", ["--version"], { encoding: "utf8" }).status === 0
    ? undefined
    : "clang is not available, so the native x64 worker cannot be built";

/** Register a test that needs the native driver; it skips
 *  (named) when clang is absent. */
export function nativeTest(name: string, fn: () => void): void {
  test(name, nativeSkip === undefined ? {} : { skip: nativeSkip }, fn);
}

function runNative(args: string[]): void {
  execFileSync(process.execPath, [signNative, ...args, "--quiet"], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
    stdio: ["ignore", "pipe", "inherit"],
  });
}

/** The embedded fixpoint compiler, extracted once to the
 *  cache dir (its sha256 is checked by the driver module
 *  itself on import in bin/sign.mjs; here the extraction
 *  is keyed by the embedded module's own hash). */
let compilerPath: string | undefined;
let compilerKey: string | undefined;
/** Content key of the embedded compiler, folded into every
 *  output cache key so a new fixpoint embed never reuses
 *  bytes an older compiler emitted. */
function embeddedKey(): string {
  compilerKey ??= sha256(
    readFileSync(join(root, "bin", "compiler-wasm.mjs"), "utf8"),
  ).slice(0, 16);
  return compilerKey;
}
export function embeddedCompiler(): string {
  if (compilerPath !== undefined) return compilerPath;
  const embed = readFileSync(join(root, "bin", "compiler-wasm.mjs"), "utf8");
  const path = join(cacheDir, `compiler-${sha256(embed).slice(0, 16)}.wasm`);
  if (!existsSync(path)) {
    const tmp = `${path}.tmp-${process.pid}`;
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { writeFileSync } from "node:fs";
         import { compilerBytes, COMPILER_SHA256 } from ${JSON.stringify(
           join(root, "bin", "compiler-wasm.mjs"),
         )};
         import { createHash } from "node:crypto";
         const bytes = compilerBytes();
         const sha = createHash("sha256").update(bytes).digest("hex");
         if (sha !== COMPILER_SHA256) throw new Error("embedded compiler sha256 mismatch");
         writeFileSync(${JSON.stringify(tmp)}, bytes);`,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
    );
    renameSync(tmp, path);
  }
  compilerPath = path;
  return path;
}

/** A bundle map as a package directory (one <name>.sn per
 *  entry), cached by content. */
function bundleDir(bundle: ReadonlyMap<string, string>): string {
  const key = sha256(
    [...bundle.entries()].map(([n, s]) => `${n}\0${s}`).join("\0"),
  ).slice(0, 16);
  const dir = join(cacheDir, `pkgs-${key}`);
  mkdirSync(dir, { recursive: true });
  for (const [name, source] of bundle) {
    const path = join(dir, `${name}.sn`);
    if (!existsSync(path)) writeFileSync(path, source);
  }
  return dir;
}

function textFile(text: string, ext: string): string {
  const path = join(cacheDir, `text-${sha256(text).slice(0, 16)}.${ext}`);
  if (!existsSync(path)) writeFileSync(path, text);
  return path;
}

/** Compile a program text with the Sign-written compiler,
 *  driven natively (direct mode: one worker, the bytes or
 *  bytesNF export). The bundle, when given, rides --pkgs;
 *  the .st text, when given, rides --st. */
export function runSignCompilerNative(
  programText: string,
  bundle?: ReadonlyMap<string, string>,
  stText?: string,
  exportName = "bytes",
): Uint8Array {
  const out = join(
    cacheDir,
    `out-${sha256(
      `${embeddedKey()}\0${exportName}\0${programText}\0${stText ?? ""}\0${
        bundle === undefined
          ? ""
          : [...bundle.entries()].map(([n, s]) => `${n}\0${s}`).join("\0")
      }`,
    ).slice(0, 16)}.wasm`,
  );
  if (!existsSync(out)) {
    const tmp = `${out}.tmp-${process.pid}.wasm`;
    const args = [
      "--compiler",
      embeddedCompiler(),
      textFile(programText, "sn"),
      "-o",
      tmp,
      "--export",
      exportName,
    ];
    if (bundle !== undefined) args.push("--pkgs", bundleDir(bundle));
    if (stText !== undefined) args.push("--st", textFile(stText, "st"));
    runNative(args);
    renameSync(tmp, out);
  }
  return readFileSync(out);
}

/** Compile a modular program (an entry source spreading
 *  its bundle with @~) with the Sign-written compiler in
 *  --split mode, cached by content. This is how type.sn,
 *  the tree probe and the counts driver are built, and —
 *  with the five compiler modules — the ladder rung. */
export function compileSplitNative(
  entrySource: string,
  bundle: ReadonlyMap<string, string>,
  stText?: string,
  compilerWasm?: Uint8Array,
): Uint8Array {
  const compiler =
    compilerWasm === undefined
      ? embeddedCompiler()
      : join(cacheDir, `rung-${sha256(compilerWasm).slice(0, 16)}.wasm`);
  if (compilerWasm !== undefined && !existsSync(compiler)) {
    writeFileSync(compiler, compilerWasm);
  }
  const key = sha256(
    `split\0${compilerWasm === undefined ? embeddedKey() : sha256(compilerWasm)}\0${entrySource}\0${stText ?? ""}\0${[...bundle.entries()]
      .map(([n, s]) => `${n}\0${s}`)
      .join("\0")}`,
  ).slice(0, 16);
  const out = join(cacheDir, `split-${key}.wasm`);
  if (!existsSync(out)) {
    const tmp = `${out}.tmp-${process.pid}.wasm`;
    const args = [
      "--compiler",
      compiler,
      textFile(entrySource, "sn"),
      "-o",
      tmp,
      "--split",
      "--pkgs",
      bundleDir(bundle),
    ];
    if (stText !== undefined) args.push("--st", textFile(stText, "st"));
    runNative(args);
    renameSync(tmp, out);
  }
  return readFileSync(out);
}

/** Stage 1 words for a program text (the worker's stage1
 *  mode), for bundle-encoding regression checks that must
 *  not pay a full generation. */
export function stage1WordsNative(
  programText: string,
  bundle?: ReadonlyMap<string, string>,
): Uint8Array {
  const out = join(
    cacheDir,
    `stage1-${sha256(
      `${embeddedKey()}\0${programText}\0${
        bundle === undefined
          ? ""
          : [...bundle.entries()].map(([n, s]) => `${n}\0${s}`).join("\0")
      }`,
    ).slice(0, 16)}.words`,
  );
  if (!existsSync(out)) {
    const tmp = `${out}.tmp-${process.pid}.words`;
    const args = [
      "--compiler",
      embeddedCompiler(),
      textFile(programText, "sn"),
      "-o",
      tmp,
      "--stage1",
    ];
    if (bundle !== undefined) args.push("--pkgs", bundleDir(bundle));
    runNative(args);
    renameSync(tmp, out);
  }
  return readFileSync(out);
}

/** Run a compiled program's sequence export (`st`, or
 *  `ir` for llvm.sn; a sequence of Ints) natively over a
 *  program text handed in through
 *  its src input. `cells` are the input cell addresses
 *  [pkgs, src, stText] of the compiled program: a lone
 *  src input sits at 8; a program spreading the compiler's
 *  front half carries all three at 8/16/24 and needs
 *  fullInputs so pkgs/stText read as empty sequences. */
export function runSeqNative(
  programWasm: Uint8Array,
  cells: readonly [number, number, number],
  programText: string,
  fullInputs = false,
  exportName = "st",
): bigint[] {
  const wasmPath = join(
    cacheDir,
    `prog-${sha256(programWasm).slice(0, 16)}.wasm`,
  );
  if (!existsSync(wasmPath)) writeFileSync(wasmPath, programWasm);
  const out = join(
    cacheDir,
    `seq-${sha256(
      `${sha256(programWasm)}\0${cells.join(",")}\0${fullInputs}\0${exportName}\0${programText}`,
    ).slice(0, 16)}.words`,
  );
  if (!existsSync(out)) {
    const tmp = `${out}.tmp-${process.pid}.words`;
    const args = [
      "--compiler",
      wasmPath,
      "--seq",
      "--export",
      exportName,
      "--cells",
      cells.join(","),
      textFile(programText, "txt"),
      "-o",
      tmp,
    ];
    if (fullInputs) args.push("--full-inputs");
    runNative(args);
    renameSync(tmp, out);
  }
  const buf = readFileSync(out);
  const n = Number(buf.readBigInt64LE(0));
  const values: bigint[] = [];
  for (let i = 0; i < n; i += 1) values.push(buf.readBigInt64LE(8 * (i + 1)));
  return values;
}
