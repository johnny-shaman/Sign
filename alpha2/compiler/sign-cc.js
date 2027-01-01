#!/usr/bin/env node
/**
 * Sign のコンパイラの口。
 *   node sign-cc.js 元.sn [-o 目的] [--target x64|aarch64] [-S] [--run]
 * -S は ASM の字面だけを書いて止まる。--run は組んだ物をそのまま走らせる。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compile, TARGETS } from "./compile.js";
import { readBeside } from "../javascript/files.js";
import { readOption } from "./option.js";

const args = process.argv.slice(2);
const take = (name) => {
  const i = args.indexOf(name);
  return i < 0 ? null : args.splice(i, 2)[1];
};
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 && !!args.splice(i, 1);
};
const fail = (why) => {
  console.error(why);
  process.exit(1);
};

const option = readOption();
const target = take("--target") || option.target;
const [onlyAsm, run] = [flag("-S"), flag("--run")];
const output = take("-o");
const [file] = args;
if (!file || args.length > 1) fail("使い方：node sign-cc.js 元.sn [-o 目的] [--target x64|aarch64] [-S] [--run]");
if (!TARGETS[target] || !option.targets[target]) fail(`的 \`${target}\` は、まだ在りません。`);

/** 知らせと断りの頭に書く、ファイルと行。 */
const at = (d) => (d.file ? path.relative("", d.file) : file) + (d.line ? `:${d.line}` : "");
let built;
try {
  built = compile(fs.readFileSync(file, "utf8"), target, { layer: option.layer, load: readBeside, path: path.resolve(file) });
} catch (e) {
  if (!e.reason && e.name !== "SyntaxError") throw e;
  fail(`${at(e)}: ${e.message}`);
}
for (const d of built.program.diagnostics) console.error(`${at(d)}: ${d.severity || "information"}: ${d.message}`);

const stem = (output || file).replace(/\.(sn|s|out)$/, "");
if (onlyAsm) {
  fs.writeFileSync(output || `${stem}.s`, built.asm);
  process.exit(0);
}
const here = path.dirname(fileURLToPath(import.meta.url));
const exe = output || `${stem}.out`;
const dir = fs.mkdtempSync(path.join(path.dirname(path.resolve(exe)), ".sign-cc-"));
// Windows から WSL の道具を呼ぶ時は、番地の書き方を直す。
const reach = (p) => {
  const full = path.resolve(p);
  return option.host[0] === "wsl" ? full.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, d) => `/mnt/${d.toLowerCase()}`) : full;
};
const tool = (cmd, ...rest) => {
  const [head, ...tail] = [...option.host, ...cmd, ...rest];
  const r = spawnSync(head, tail, { stdio: "inherit" });
  if (r.error) fail(`\`${head}\` を呼べませんでした：${r.error.message}`);
  return r.status;
};
let status = 0;
try {
  const { as, ld } = option.targets[target];
  const [s, o, rt] = [path.join(dir, "p.s"), path.join(dir, "p.o"), path.join(dir, "rt.o")];
  fs.writeFileSync(s, built.asm);
  status = tool(as, "-o", reach(o), reach(s)) || tool(as, "-o", reach(rt), reach(path.join(here, "runtime", `${target}-linux.s`))) || tool(ld, "-o", reach(exe), reach(o), reach(rt));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
if (!status && run) status = tool(option.targets[target].run, reach(exe));
process.exit(status);
