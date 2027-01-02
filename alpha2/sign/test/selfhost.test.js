/**
 * 往復を閉じる。Sign で書いたコンパイラ（sign/*.sn）に、自分自身をコンパイルさせる。
 *   1代目：compiler/ がコンパイルした、Sign のコンパイラ。
 *   2代目：1代目が、同じ .sn から出した ASM を組んだ物。
 * 2代目にも同じソースを渡して、出て来た ASM が1代目の物と1字も違わないかを見る。渡すのは、道具そのものと、乱数のプログラム。
 * --layer 4 なら、2代目に浮動小数点の層（layer4.sn）をつなぐ。1代目の側は、compiler/ が、同じ層をつないだ道具をコンパイルした物。
 *   node test/selfhost.test.js [--target x64|aarch64] [--layer 0|4] [--seed N] [--random N] [--keep ファイル（2代目の ASM を残す所）]
 */
import fs from "node:fs";
import { compile } from "../../compiler/compile.js";
import { runAll } from "../../compiler/test/machine.js";
import { programs } from "../../compiler/test/programs.js";
import { option, read, spellLong } from "./common.js";

const target = option("--target", "x64");
const layer = option("--layer", "0");
const keep = option("--keep", null);

const tools = (layer) => ["lexer", "parser", "tree", "tables", "coproduct", "real", `layer${layer}`, "value", "kind", "struct", "open", "codegen", target].map((f) => read(`alpha2/sign/${f}.sn`)).join("\n").split("\r\n").join("\n");
const END = "\n#next\n";
let count = 0;
/** 道具に、ソースごとの「コンパイルして、ASM か、断る行と理由を書く」行を足したプログラム。 */
const program = (sources, layer = 0) => `${tools(layer)}\n${sources.map((source) => {
  const { defs, s } = spellLong(source, `n${count++}x`);
  return `${defs}(compile ${s}) | [\`refused \` (complaint ${s})]\n[\`#next\`]`;
}).join("\n")}\n`;

const started = Date.now();
const seconds = () => `${((Date.now() - started) / 1000).toFixed(0)} 秒`;
const go = (asm) => {
  const [r] = runAll([asm], target, 600);
  if (r.code !== "0") throw new Error(`途中で止まった：${r.code} ${r.err.slice(0, 400)}`);
  return r.out.split(END).slice(0, -1);
};

const next = programs(Number(option("--seed", 1)), "all", layer === "4");
const lists = programs(Number(option("--seed", 1)), "lists", layer === "4");
const few = Array.from({ length: Number(option("--random", 24)) }, (_, i) => (i % 2 ? lists() : next()));
const whole = program(["1 + 2\n"]); // 道具そのもの（走らせる行は1つ）
const sources = [whole, ...few];
const second = program(sources, layer); // 2代目のソース

const [asm, ...rest] = go(compile(program([second, ...(layer === "0" ? sources : [])]), target, { layer: 0 }).asm);
const first = layer === "0" ? rest : go(compile(program(sources, layer), target, { layer: 0 }).asm);
if (asm.startsWith("refused")) throw new Error(`1代目が、自分のソースを断る：${asm}`);
console.log(`1代目：自分のソース ${second.split("\n").length} 行を、ASM ${asm.split("\n").length} 行に（ここまで ${seconds()}）`);
if (keep) fs.writeFileSync(keep, `${asm}\n`);

const again = go(`${asm}\n`);
const bad = sources.map((source, i) => ({ source, want: first[i], got: again[i] })).filter((x) => x.want !== x.got);
const passed = first.filter((x) => !x.startsWith("refused")).length;
console.log(`2代目：道具そのものの ASM ${first[0].length} 字が、1代目の物と${first[0] === again[0] ? "同じ" : "違う"}`);
console.log(`2代目：乱数のプログラムも入れて ${sources.length - bad.length} / ${sources.length} で同じ（ASM を出す ${passed}、断る ${sources.length - passed}）。全部で ${seconds()}`);
for (const { source, want, got } of bad.slice(0, 3)) console.log(JSON.stringify(source.slice(0, 200)), "\n  1代目", JSON.stringify(want?.slice(0, 200)), "\n  2代目", JSON.stringify(got?.slice(0, 200)));
process.exit(bad.length || again.length !== sources.length ? 1 : 0);
