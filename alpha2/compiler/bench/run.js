/**
 * コンパイルした物と C を、同じ機械で続けて測る。 `node bench/run.js [--layer 0] [倍率] [名前 …]`
 * プレフィックスの無い数は倍精度の浮動小数点なので、C も double の版と並べる（参考に long の版も）。--layer 0 は、整数だけの機械で、C は long。
 * 答えを確かめてから、1回慣らして、7回の中央値を取り、大きさ 0 の時の中央値を引く（プロセスの立ち上げの分）。
 * 倍率は回す数に掛ける。短すぎて測れない核が多いので、既定は 10。
 */
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { compile } from "../compile.js";
import { inside, shell } from "../test/machine.js";
import { KERNELS, double } from "./kernels.js";

const args = process.argv.slice(2);
const layer = args[0] === "--layer" ? Number(args.splice(0, 2)[1]) : 4;
const [times = "10", ...only] = args;
const here = fileURLToPath(new URL("../", import.meta.url));
const dir = fs.mkdtempSync(`${here}bench/.build-`);
try {
  const ks = KERNELS.filter((k) => (!only.length || only.includes(k.id)) && (layer >= 2 || k.id !== "float"));
  const jobs = ks.map((k) => {
    const n = k.id === "fib" ? k.size : k.size * Number(times);
    fs.writeFileSync(`${dir}/${k.id}.s`, compile(k.sign(n), "x64", { layer }).asm);
    fs.writeFileSync(`${dir}/${k.id}.0.s`, compile(k.sign(0), "x64", { layer }).asm);
    fs.writeFileSync(`${dir}/${k.id}.c`, layer >= 2 ? double(k.c) : k.c);
    fs.writeFileSync(`${dir}/${k.id}.l.c`, k.c);
    return { id: k.id, n, want: Number(times) === 1 || k.id === "fib" ? k.want : null };
  });
  fs.writeFileSync(`${dir}/measure.cjs`, `
const { spawnSync } = require("child_process");
const once = (f, a) => { const t = process.hrtime.bigint(); const r = spawnSync(f, a, { encoding: "utf8" }); const ms = Number(process.hrtime.bigint() - t) / 1e6; if (r.status !== 0) throw new Error(f + ": " + r.status + r.stderr); return [ms, r.stdout.trim()]; };
const mid = (f, a) => { once(f, a); const xs = []; for (let i = 0; i < 7; i++) xs.push(once(f, a)[0]); return xs.sort((a, b) => a - b)[3]; };
const out = {};
for (const { id, n, want } of ${JSON.stringify(jobs)}) {
  const [sign, c, c3] = [once("./" + id + ".x", [])[1], once("./" + id + ".c2", [n])[1], once("./" + id + ".c3", [n])[1]].map((s) => s.trim());
  if (sign !== c || c !== c3 || (want && c !== want)) throw new Error(id + " の答えが違う: " + [sign, c, c3, want]);
  out[id] = [mid("./" + id + ".x", []) - mid("./" + id + ".0.x", []), mid("./" + id + ".c2", [n]) - mid("./" + id + ".c2", [0]), mid("./" + id + ".c3", [n]) - mid("./" + id + ".c3", [0]), mid("./" + id + ".l.c3", [n]) - mid("./" + id + ".l.c3", [0])];
}
console.log(JSON.stringify(out));
`);
  const r = shell(`d=$(mktemp -d); cp ${inside(dir)}/* $d/; cd $d; set -e
as -o rt.o ${inside(here)}runtime/x64-linux.s
for f in *.s; do b=\${f%.s}; as -o $b.o $f; ld -o $b.x $b.o rt.o; done
for f in *.c; do b=\${f%.c}; clang -O2 -static -o $b.c2 $f -lm & clang -O3 -static -o $b.c3 $f -lm & wait; done
node measure.cjs
cd /; rm -rf "$d"`, 280_000);
  if (r.status !== 0) throw new Error(r.stderr);
  const got = JSON.parse(r.stdout);
  const f = (x) => x.toFixed(1).padStart(8);
  console.log(`核（回す数は ${times} 倍、ms）          Sign   clang -O2   clang -O3   Sign / -O3${layer >= 2 ? "   （long の -O3）" : ""}`);
  for (const k of ks) {
    const [s, c2, c3, long] = got[k.id];
    console.log(`${k.id.padEnd(8)} ${f(s)}   ${f(c2)}    ${f(c3)}     ${(s / c3).toFixed(2).padStart(6)}${layer >= 2 ? f(long).padStart(15) : ""}   ${k.what}${k.note ? `（C は${k.note}）` : ""}`);
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
