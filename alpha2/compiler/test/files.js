/** ファイルの取り込み（後置 `@`）。[名前, ファイルの組（main が元）, 答え, 知らせの reason（在れば）]。 `node test/files.js [的]` */
import { compile } from "../compile.js";
import { interpret } from "../../javascript/interpret.js";
import { oracle } from "./oracle.js";
import { runAll } from "./machine.js";

const t = (s) => s.split("⇥").join("\t").split(" ⏎ ").join("\n") + "\n";
const MATH = "helper : x ? x + 1 ⏎ #inc : x ? helper x ⏎ #twice : x ? inc (inc x) ⏎ #pi : 3.14";
export const FILES = [
  ["外へ渡した定義だけが見える", { main: "`math.sn`@~ ⏎ inc 4 ⏎ twice 5 ⏎ helper 3 ⏎ pi", math: MATH }, "5 ‖ 7 ‖ 3 ‖ 3.14", "name-undefined"],
  ["名前だけの綴り", { main: "math@~ ⏎ inc 4", math: MATH }, "5"],
  ["中の補助は、外の同じ名前とぶつからない", { main: "helper : x ? x * 100 ⏎ math@~ ⏎ inc 4 ⏎ helper 3", math: MATH }, "5 ‖ 300"],
  ["構造体として読む", { main: "m : `math.sn`@ ⏎ (m ' inc) 4 ⏎ (inc @ `math.sn`@) 5 ⏎ pi @ math@ ⏎ m ' helper", math: MATH }, "5 ‖ 6 ‖ 3.14 ‖ !_", "compiler"],
  ["無いファイルは、止めずに知らせる", { main: "none@~ ⏎ inc 4 ⏎ 3" }, "4 ‖ 3", "import-missing"],
  ["取り込みどうしは先勝ち。取り込まれた側は自分の定義を見続ける", { main: "a@~ ⏎ b@~ ⏎ f 1 ⏎ g 1", a: "#f : x ? x + 1", b: "#f : x ? x + 2 ⏎ #g : x ? f x" }, "2 ‖ 3", "name-duplicate"],
  ["先に取り込んだ物が、後の自分の定義に勝つ", { main: "a@~ ⏎ f : x ? x * 100 ⏎ f 1", a: "#f : x ? x + 1" }, "2", "name-duplicate"],
  ["先に書いた自分の定義が、後の取り込みに勝つ", { main: "f : x ? x * 100 ⏎ a@~ ⏎ f 1 ⏎ g 1", a: "#f : x ? x + 1 ⏎ #g : x ? f x" }, "100 ‖ 2", "name-duplicate"],
  ["中で宣言した取り込みが勝ち、外では見えない", { main: "a@~ ⏎ f : x ? ⏎ ⇥b@~ ⏎ ⇥v + x ⏎  ⏎ f 1 ⏎ v", a: "#v : 100", b: "#v : 1" }, "2 ‖ 100"],
  ["括りの中の取り込み", { main: "r : [math@~ ⏎ b : inc 3] ⏎ r ⏎ inc 3", math: MATH }, "b:4 ‖ 3", "compiler"],
  ["互いに取り込むファイル", { main: "a@~ ⏎ even 10 ⏎ even 7", a: "b@~ ⏎ #even : n ? ⏎ ⇥n = 0 : 1 ⏎ ⇥odd (n - 1)", b: "a@~ ⏎ #odd : n ? ⏎ ⇥n = 0 : 0 ⏎ ⇥even (n - 1)" }, "1 ‖ 0"],
  ["付け直した演算子は、ファイルの外へ出ない", { main: "a@~ ⏎ add 3 5 ⏎ 3 + 5", a: "[+] : a b ? (a + b) % 7 ⏎ #add : x y ? x + y" }, "1 ‖ 8"],
  ["取り込まれたファイルから、元のファイルの名前は見えない", { main: "y : 5 ⏎ a@~ ⏎ f 1", a: "#f : x ? x + y" }, "1", "name-undefined"],
  ["2つのファイルが同じファイルを取り込む", { main: "a@~ ⏎ b@~ ⏎ c ⏎ d", a: "k@~ ⏎ #c : k 1", b: "k@~ ⏎ #d : k 2", k: "#k : x ? x * 10" }, "10 ‖ 20"],
  ["式の行は走らせない", { main: "a@~ ⏎ q", a: "#q : 3 ⏎ 99 ⏎ q" }, "3"],
  ["2つ目の定義が在れば、終わりの定義を渡す", { main: "a@~ ⏎ x ⏎ y", a: "#x : 1 ⏎ #y : x ⏎ #x : 2" }, "2 ‖ 1", "name-duplicate"],
  ["構造体の定義を渡す", { main: "a@~ ⏎ q ⏎ q ' x", a: "#q : ⏎ ⇥x : 1 ⏎ ⇥y : 2" }, "x:1 y:2 ‖ 1", "compiler"],
  ["走っている時の知らせは、書いたファイルの行を言う", { main: "a@~ ⏎ f 0", a: "#g : 1 ⏎ #f : x ? 1 / x" }, "!_", "a.sn の 2 行目"],
];

const open = (all) => (name) => (all[name.replace(/\.sn$/, "")] === undefined ? null : { path: name, source: t(all[name.replace(/\.sn$/, "")]) });
const target = process.argv[2] || "x64";
let bad = 0;
const miss = (name, want, got) => (bad++, console.log(`食い違い（${target}）：${name}\n  望む答え ${want}\n  出た答え ${got}`));
const made = FILES.map(([, all]) => compile(t(all.main), target, { load: open(all), path: "main.sn" }));
runAll(made.map((m) => m.asm), target, 10).forEach((r, i) => {
  const [name, all, want, say] = FILES[i];
  const out = r.out.trim().split("\n").join(" ‖ ");
  const said = made[i].program.diagnostics.map((d) => d.reason).join(" ") + r.err;
  if (out !== want || (say && say !== "compiler" && !said.includes(say)) || (!say && said)) return miss(name, `${want} ${say || ""}`, `${out} ${said}`);
  if (say === "compiler") return; // 解釈器は、構造体と `'` をまだ持っていない
  const seen = oracle(t(all.main), 4, { load: open(all), path: "main.sn" });
  const theirs = seen.lines ? seen.lines.join(" ‖ ") : seen.why;
  if (theirs !== want) miss(`${name}（解釈器）`, want, theirs);
});
// 取り込んだファイルの断りは、そのファイルの行を言う。
try {
  compile(t("a@~ ⏎ f 1"), target, { load: open({ a: "#f : x ? x + 1 ⏎ h : x ? x ]" }), path: "main.sn" });
  miss("取り込んだファイルの文法の誤り", "断り", "通った");
} catch (e) {
  if (e.file !== "a.sn" || e.line !== 2) miss("取り込んだファイルの文法の誤り", "a.sn の 2", `${e.file} の ${e.line}`);
}
console.log(`取り込み・${target}：${FILES.length + 1} 本のうち ${FILES.length + 1 - bad} 本が一致`);
process.exitCode = bad ? 1 : 0;
