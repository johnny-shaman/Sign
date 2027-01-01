/** 場所への書き込み（中置 `#`）。[プログラム, 答え, 知らせの reason（在れば）, 印]。印 "two" は解釈器とも突き合わせる。 `node test/writes.js [的]` */
import { compile } from "../compile.js";
import { oracle } from "./oracle.js";
import { runAll } from "./machine.js";

const t = (s) => s.split("⇥").join("\t").split(" ⏎ ").join("\n") + "\n";
const WRITES = [
  ["a : 3 ⏎ a # 7 ⏎ a", "7 ‖ 7", "", "two"],
  ["a : 3 ⏎ b : a ⏎ a # 7.5 ⏎ a ⏎ b ⏎ a # (3 < 2) ⏎ a", "7.5 ‖ 7.5 ‖ 3 ‖ 7.5 ‖ 7.5", "", "two"],
  ["n : 0 ⏎ up : k ? ⏎ ⇥k < 1 : n ⏎ ⇥(n # (n + k)) & (up (k - 1)) ⏎  ⏎ up 10 ⏎ n ⏎ up 1000 ⏎ n", "55 ‖ 55 ‖ 500555 ‖ 500555", "", "two"],
  ["n : 5 ⏎ down : x ? ⏎ ⇥n < 1 : 0 ⏎ ⇥(n # (n - 1)) & (down x) ⏎  ⏎ down 1 ⏎ n", "0 ‖ 0", "", "two"],
  ["a : 3 ⏎ f : x ? x # 5 ⏎ f a ⏎ a ⏎ 3 # 4 ⏎ (a + 0) # 4 ⏎ a", "!_ ‖ 3 ‖ !_ ‖ !_ ‖ 3", "", "two"],
  ["a : 3 ⏎ f : x ? ⏎ ⇥a # x ⏎ ⇥a + 1 ⏎  ⏎ f 10 ⏎ a", "11 ‖ 10", "", "two"],
  ["a : 1 / 0 ⏎ a ⏎ a # 7 ⏎ a", "!_ ‖ 7 ‖ 7", "zero-division", "two"],
  ["d : x ? 10 / x ⏎ a : d 0 ⏎ a ⏎ a # 7 ⏎ a", "!_ ‖ 7 ‖ 7", "zero-division", "two"],
  // 括りの仮引数が丸ごと受けた場所（R116）
  ["a : 3 ⏎ wr : [~q] ? q # 7 ⏎ wr a ⏎ a", "7 ‖ 7"],
  ["a : 3 ⏎ wr : [~q] ? q # 7 ⏎ wr (a + 0) ⏎ a ⏎ wr 3 ⏎ wr (a) ⏎ a", "!_ ‖ 3 ‖ !_ ‖ !_ ‖ 3"],
  ["us : 1 2 3 ⏎ wr : [~q] ? q # [7 8 9] ⏎ vs : us ⏎ wr us ⏎ us ⏎ vs ⏎ us ' 0 ⏎ wr [us] ⏎ wr (us)", "7 8 9 ‖ 7 8 9 ‖ 1 2 3 ‖ 7 ‖ !_ ‖ !_"],
  ["us : 1 2 3 ⏎ wr : [~q] ? q # [7 8 9] ⏎ g : [~t] ? t ⏎ wr (g us) ⏎ us", "!_ ‖ 1 2 3"],
  ["m : 1 2 , 3 4 ⏎ wr : [~q] ? q # 7 ⏎ wr m~ ⏎ m ' 0", "!_ ‖ 1 2"],
  ["us : 1 2 3 ⏎ wr : [~q] ? q # [7 8 9] ⏎ wr us~ ⏎ us ' 0", "7 8 9 ‖ 7", "spread-write"],
  ["us : 1 2 3 ⏎ wr : [~q] ? q # [7 8 9] ⏎ w2 : [~r] ? wr r ⏎ w2 us~ ⏎ us", "7 8 9 ‖ 7 8 9", "spread-write"],
  ["us : 1 2 3 ⏎ sm : [~q] ? [+] q~ ⏎ sm us~ ⏎ us # [4 5] ⏎ sm us", "6 ‖ 4 5 ‖ 9"],
  // 要素と欄
  ["us : 1 2 3 ⏎ us ' 0 # 9 ⏎ us ⏎ us ' -1 # 8.5 ⏎ us ⏎ us ' 5 # 1 ⏎ 1 @ us # 4 ⏎ us ⏎ [+] us", "9 ‖ 9 2 3 ‖ 8.5 ‖ 9 2 8.5 ‖ !_ ‖ 4 ‖ 9 4 8.5 ‖ 21.5"],
  ["us : 1 2 3 ⏎ put : i x ? us ' (i) # x ⏎ put 1 20 ⏎ us ⏎ put -1 30 ⏎ put 3 5 ⏎ us ⏎ put 0 1.5 ⏎ us", "20 ‖ 1 20 3 ‖ 30 ‖ !_ ‖ 1 20 30 ‖ 1.5 ‖ 1.5 20 30"],
  ["us : 1 2 3 ⏎ sq : [~q] i ? ⏎ ⇥i >= ||q|| : q ⏎ ⇥(q ' (i) # (q ' (i) * 2)) & (sq q (i + 1)) ⏎  ⏎ sq us 0 ⏎ us", "2 4 6 ‖ 2 4 6"],
  ["xs : 5 3 9 1 4 ⏎ swap : [~q] i j ? q ' (i) , q ' (j) ⏎ sink : [~q] j ? ⏎ ⇥j < 1 : j ⏎ ⇥q ' (j - 1) <= q ' (j) : j ⏎ ⇥turn q j (q ' (j)) (q ' (j - 1)) ⏎  ⏎ turn : [~q] j a b ? (q ' (j - 1) # a) & (q ' (j) # b) & (sink q (j - 1)) ⏎ sort : [~q] i ? ⏎ ⇥i >= ||q|| : q ⏎ ⇥(sink q i) & (sort q (i + 1)) ⏎  ⏎ sort xs 1 ⏎ xs", "1 3 4 5 9 ‖ 1 3 4 5 9"],
  ["m : 1 2 , 3 4 ⏎ m ' 0 # [8 9] ⏎ m ⏎ m ' 0 ' 1", "8 9 ‖ [8 9] [3 4] ‖ 9"],
  ["p : ⏎ ⇥a : 1 ⏎ ⇥b : 2 ⏎  ⏎ p ' b # 5 ⏎ p ⏎ p ' c # 1 ⏎ b @ p # 6 ⏎ p ' 0 # 3 ⏎ p", "5 ‖ a:1 b:5 ‖ !_ ‖ 6 ‖ 3 ‖ a:3 b:6"],
  ["p : ⏎ ⇥a : 1 ⏎ ⇥b : 2 ⏎  ⏎ up : [~q] n ? q ' a # (q ' a + n) ⏎ up p 4 ⏎ up p 5 ⏎ p", "5 ‖ 10 ‖ a:10 b:2"],
  ["s : `abc` ⏎ s # `hello` ⏎ s ⏎ ||s||", "hello ‖ hello ‖ 5"],
  ["a : 3 ⏎ a # [1 2] ⏎ a ⏎ ||a||", "1 2 ‖ 1 2 ‖ 2"],
  // 種類を跨ぐ書き込み（R62）は、何も書かずに `!_`
  ["a : 3 ⏎ a # \\c ⏎ a", "!_ ‖ 3", "address-cross-kind"],
  ["us : 1 2 3 ⏎ us # `ab` ⏎ us ' 1 # \\c ⏎ us", "!_ ‖ !_ ‖ 1 2 3", "address-cross-kind"],
  ["p : ⏎ ⇥a : 1 ⏎ ⇥b : 2 ⏎  ⏎ p ' a # \\x ⏎ p", "!_ ‖ a:1 b:2", "address-cross-kind"],
  ["tb : 0x10 0x20 ⏎ tb # [0x30 0x40] ⏎ tb ⏎ tb # [5 6] ⏎ tb", "0x30 0x40 ‖ 0x30 0x40 ‖ !_ ‖ 0x30 0x40", "address-cross-kind"],
];
/** layer 4 のプログラムに直に書いた番地は `!_`（R62）。 */
const APPS = [["0x1000 # [1 2] ⏎ 0x1000 # 5 ⏎ @0x1000 ⏎ 0x10 + 0x20 ⏎ p : 0x10 ⏎ p ⏎ 3", "!_ ‖ !_ ‖ !_ ‖ !_ ‖ !_ ‖ 3", "address-layer4"]];
/** コンパイルの時の知らせ。番地をしまう行に1つずつ（R62）。 */
const STORED = [
  ["uart : ⏎ ⇥DR : 0x9000000 ⏎ ⇥n : 3 ⏎  ⏎ fr : 0x18 ⏎ uart ' DR + fr ⏎ @(uart ' DR)", "2 5"],
  ["inc : x ? x + 1 ⏎ g : $inc ⏎ h : inc ⏎ tb : 0x10 0x20 ⏎ tb ' 0 # 0x30 ⏎ 0x4000 # 0x10 ⏎ 0x4000 # 65 ⏎ mk : y ? 0x10 * y ⏎ k : mk 3", "2 4 5 6 9"],
  ["a : 3 ⏎ a # 0x10 ⏎ p : 0x10 + (3 < 2) ⏎ f : x y ? x + y ⏎ f 0x10 0x20", ""],
];
/** 番地の先の読み書き。読んだ語は `0r…`（ただの bit の並び）。0x20000000 に、読み書きできる 4 KiB を置いて走らせる。 */
const MEMORY = [
  ["0x20000000 # 65 ⏎ @0x20000000 ⏎ (@(0x20000000 # 7)) + 1 ⏎ @0x20000000", "0x20000000 ‖ 0r41 ‖ 0r8 ‖ 0r7"],
  ["0x20000008 # \\a ⏎ @0x20000008 ⏎ 0x20000009 # \\b ⏎ @0x20000008", "0x20000008 ‖ 0r61 ‖ 0x20000009 ‖ 0r6261"],
  ["0x20000010 # [1 2] ⏎ @0x20000010 ⏎ 0x20000010 # (3 < 2) ⏎ 0x20000010 # 2.5 ⏎ @0x20000010 ⏎ 0x20000010 # 0x4f ⏎ @0x20000010", "!_ ‖ 0r0 ‖ 0x20000010 ‖ 0x20000010 ‖ 0r3 ‖ 0x20000010 ‖ 0r4F"],
  ["p : 0x20000018 ⏎ p # 5 ⏎ p ⏎ @p", "0x20000018 ‖ 0x20000018 ‖ 0r5"],
  ["uart : ⏎ ⇥CR : 0x20000020 ⏎ ⇥DR : 0x20000028 ⏎  ⏎ uart ' DR # 72 ⏎ (CR @ uart) # 0x301 ⏎ @(uart ' DR) ⏎ @(uart ' CR) ⏎ uart", "0x20000028 ‖ 0x20000020 ‖ 0r48 ‖ 0r301 ‖ CR:0x20000020 DR:0x20000028"],
  ["fill : p n ? ⏎ ⇥n < 1 : 0 ⏎ ⇥(p # (n * n)) & (fill (p + 0x8) (n - 1)) ⏎  ⏎ sum : p n ? ⏎ ⇥n < 1 : 0r0 ⏎ ⇥(@p) + (sum (p + 0x8) (n - 1)) ⏎  ⏎ fill 0x20000100 10 ⏎ sum 0x20000100 10", "0 ‖ 0r181"],
  ["wr : p v ? p # v ⏎ rd : p ? @p ⏎ wr 0x20000040 12 ⏎ rd 0x20000040 ⏎ wr 0x20000040 ((rd 0x20000040) * 0r2) ⏎ rd 0x20000040", "0x20000040 ‖ 0rC ‖ 0x20000040 ‖ 0r18"],
];

const target = process.argv[2] || "x64";
let bad = 0;
const miss = (src, want, got) => (bad++, console.log(`食い違い（${target}）：${src}\n  望む答え ${want}\n  出た答え ${got}`));
function check(list, layer, sizes, flags, tail = "") {
  const made = list.map(([src]) => {
    try {
      return compile(t(src), target, { layer }).asm + tail;
    } catch (e) {
      return `\t.error "${e.message.replace(/["\n]/g, " ")}"\n`;
    }
  });
  runAll(made, target, 10, sizes, flags).forEach((r, i) => {
    const [src, want, say = ""] = list[i];
    const out = r.out.trim().split("\n").join(" ‖ ");
    if (out !== want || (say ? !r.err.includes(TEXT[say]) : r.err)) miss(src, `${want} ${say}`, `${out} ${r.err.slice(0, 300)}`);
  });
}
const TEXT = { "zero-division": "0 で割った", "spread-write": "元の場所に書きました", "address-cross-kind": "生まれた種類と違う", "address-layer4": "layer が 0〜3" };
check(WRITES, 3);
check(APPS, 4);
for (const [src, want] of STORED) {
  const got = compile(t(src), target, { layer: 3 }).program.diagnostics.filter((d) => d.reason === "address-stored").map((d) => d.line).join(" ");
  if (got !== want) miss(src, want, got);
}
check(MEMORY, 3, {}, "--section-start=.mem=0x20000000", '\n\t.section .mem,"aw",%nobits\n\t.zero 4096\n');
for (const [src, want, , two] of WRITES) {
  if (!two) continue;
  const seen = oracle(t(src));
  const theirs = seen.lines ? seen.lines.join(" ‖ ") : seen.why;
  if (theirs !== want) miss(`${src}（解釈器）`, want, theirs);
}
const all = WRITES.length + APPS.length + STORED.length + MEMORY.length;
console.log(`書き込み・${target}：${all} 本のうち ${all - bad} 本が一致`);
process.exitCode = bad ? 1 : 0;
