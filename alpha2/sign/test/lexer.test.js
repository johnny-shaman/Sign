/**
 * lexer.sn（Sign で書いた前処理）を、compiler でコンパイルして走らせた答えと、javascript/lexer.js の答えを突き合わせる。
 * 通るソースは返す文字列を、断るソースは行と理由を見る。
 *   node test/lexer.test.js [--target x64|aarch64] [--seed N] [--random N] [--size N]
 */
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { preprocess } from "../../javascript/lexer.js";
import { compile } from "../../compiler/compile.js";
import { runAll } from "../../compiler/test/machine.js";
import { CASES } from "../../compiler/test/cases.js";
import { FORMS } from "../../compiler/test/forms.js";

const args = process.argv.slice(2);
const take = (name, other) => (args.includes(name) ? args[args.indexOf(name) + 1] : other);
const target = take("--target", "x64");
const seed = Number(take("--seed", 1));
const RANDOM = Number(take("--random", 1500));
const BATCH = Number(take("--size", 60));

const root = fileURLToPath(new URL("../../../", import.meta.url));
const lib = fs.readFileSync(`${root}alpha2/sign/lexer.sn`, "utf8");

// ---------------------------------------------------------------- 手で選んだソース
const L = (...rows) => rows.join("\n");
const CHOSEN = [
  "", "\n", "a", "a\r\nb\rc\nd", "a\r\n\r\nb",
  "x : \\\n\t\t y", "x : `a\\`\ny", "x : \"a\\\" b\" + 1", "x : \"a", "x : \"a\\", "\\", "a \\\\ b", "\\\r\n\t\t\tx",
  "`コメント", "` c\na", "`c`\na", "`c` d\na", "`c`@ d", "`c`~", "`c`! x", "[a\n`c`\nb]", "\t`c`", "x\n`c\n\ny",
  "a+b*c", "a==b", "a===b", "a!==b", "a!=b", "a<=b", "a>=b", "a~+b", "a~-1", "a~*b", "a~/b", "a~^b", "a<<b", "a>>b", "a;;b", "a&&b", "a||b", "a|b", "|a+b|", "||a||", "a!!b", "!!a==b", "a!", "a~", "~a", "#a", "a#b", "a@b", "a-b", "-a", "$a", "xs'1", "a,b", "a;b", "a&b", "a%b", "a^b", "a?b", "a:b", "a=b", "a~=b", "a====b", "a<<=b", "a!!!=b", "a\\+b", "\\=\\=", "`a+b`*c", "\"a+b\"*c", "f:x?x+1",
  "a  b", "a   b", "a b", "[a  b]", "[ a  b ]", "[  a]", "[a  ]", "a  ", "  a", "a\n   b", "a  +  b", "`a  b`", "\\   b", "\\a  b", "\"a  b\"  c", "\t\ta", "a\tb", "a\t  b", "a :\n\t  b", "a:  b", "a  :b",
  L("f :", "\t\tx", "\t? x"), L("f : x", "\t? x"), L("f : x", "? x"), L("f :", "\t\tx", "\t\t? x"), L("f :", "\t\t\tx", "\t? x"), L("f : x", "\t\t? x"), L("f :", "\t\t\tx", "\t\ty", "\t? x"), L("? 5"), L("\t? 5"), L(" ? 5"), L("f : x", "\t ? x"), L("p :", "\tf : x", "\t\t? x"), L("p :", "\tf : x", "\t? x"),
  L("g : [", "\t\tx", "\t\ty", "]", "\t? x + y", "", "g [5 2]"), L("g : [", "\t\tx", "\t] ? x"), L("[", "\t\tx", "\t? x + 1", "] 5"), L("[", " ? x", "]"), L("[a", "\tb", " c", "d]"), L("[a", "", "b]"), L("[a", " `x`", "b]  c"),
  L("a", "", " b"), L("a", "", "? b"), L("a :", "\tb", "", " c"), L("a :", "\tb", "", "\t c"), L("a", "`c", " b"), L("a :", "`c", "\tb"), L("a :", "", "\tb"), L("a :", "\tb :", "", "\t\tc"), L("a :", "\tb :", "`c", "\t\tc"),
  L("a", "\tb"), L("a", "\t b"), L("a :", "\tb", "c"), L("a :", "\tb", "", "c"), L("a +", "\tb", "c"), L("|a : 1| +", "\tb", "c"), L("[a : 1] +", "\tb", "c"), L("\\: +", "\tb", "c"), L("`:` +", "\tb", "c"), L("a |", "\tb"), L("a ||", "\tb"), L("a -", "\tb"), L("a !!", "\tb"), L("a $", "\tb"), L("a \\+", "\tb"), L("a\\ +", "\tb"), L("a :", "\tb", " * 3", "c"), L("a :", "\tb", "`c", "c"),
  L("a :", "\t\tb", "\tc", "d"), L("a :", "\t\tb", "\tc", "", "d"), L("\ta", "\tb", "c"), L("a :", "\t\tb :", "\t\t\tc", "\td", "", "e"), L("a :", "\tb", "\t\t c", "\t\t? d"), L("a :", "\tb", "\t", "   ", "\tc"), "a :\n\tb\n \n c",
  "a \"x", "a `x", "a \\` b", "a `x\ny`", "a : `x`\n`x\nb",
  "f \\[  g", "f \\]  g", "f  \\]", "f  \\[", L("constructor", "\tx"), L("a \\n", "\tb"), L("x \\| : 1 +", "\ty", "z"), L("[x \\|] : 1 +", "\ty", "z"), L("x \\|| : 1 +", "\ty", "z"), L("", "\t? x", "\ty"), L("\t? x", "\ty"),
];
const REAL = [
  ...["alpha2/sign/lexer.sn", "alpha/sign/lexer.sn", "alpha/sign/preprocess.sn"].filter((p) => fs.existsSync(root + p)).map((p) => fs.readFileSync(root + p, "utf8")),
];

// ---------------------------------------------------------------- 乱数のソース
let s0 = seed * 7919 + 17;
const rnd = (n) => ((s0 = (Math.imul(s0, 1103515245) + 12345) & 0x7fffffff) >>> 8) % n;
const pick = (xs) => xs[rnd(xs.length)];
const PIECES = [..."abx01:?;,&|=<>!~+-*/%^'@#$[](){}\"`\\", ..."    ", "  ", "   ", " : ", " ? ", " + ", "`s t`", "\"q  r\"", "\\`", "\\\n\t", "|", "||", "\t", "==", "!==", "f : x", "x  y", "\\[", "\\]  ", "\\|", "\\n", "constructor"];
const row = () => {
  const tabs = "\t".repeat(pick([0, 0, 0, 1, 1, 1, 2, 2, 3]));
  const kind = rnd(12);
  if (kind === 0) return pick(["", "\t", "  "]);
  if (kind === 1) return pick(["`c", "` c", "`c` d", "\t`c`"]);
  if (kind < 8) return tabs + pick(["a :", "f : x ?", "x", "x + y", "? x", " y", "x : 1", "f : x", "a b :", "[x", "y]", "a +", " ? y", "[", "] ? x", "|a : b| :", "  * 3", "f : [x ~xs]", "a ' b", "x < 0 : 1"]);
  return tabs + Array.from({ length: 1 + rnd(8) }, () => pick(PIECES)).join("");
};
// `"…"` は、文法のどこでも通らない保留の綴り。行の中で閉じた物だけを当てる。
const odd = (s) => s.split(/[\r\n]+/).some((r) => r.replace(/\\.|`[^`]*`|"[^"\\]*"/g, "").includes('"'));
const random = [...new Set(Array.from({ length: RANDOM }, () => Array.from({ length: 1 + rnd(7) }, row).join(pick(["\n", "\n", "\n", "\r\n", "\r"]))).filter((s) => !odd(s)))];

// ---------------------------------------------------------------- 正しい答え
const KINDS = [["閉じていません", "unclosed-string"], ["続ける行がありません（字下げ", "leading-space"], ["前の行へ続けられません", "continue-after-comment"], ["空行の後なので続ける行がありません", "continue-after-blank"], ["コメントの行の後なので、前の行の下に", "block-after-comment"], ["空行の後なので、前の行の下に", "block-after-blank"]];
function expected(source) {
  try {
    return preprocess(source);
  } catch (e) {
    const reason = e.reason || KINDS.find(([w]) => e.message.includes(w))?.[1];
    if (!reason) throw e;
    return `!${e.line} ${reason}`;
  }
}

// ---------------------------------------------------------------- 走らせる
const NAMES = new Map([["\t", "tab"], ["\n", "lf"], ["\r", "cr"], ["`", "quote"], ["\x02", "indent"], ["\x03", "dedent"], ["\x1D", "group"]]);
/** 文字列を、Sign の式に綴る。 */
function spell(source) {
  const parts = source.match(/[\t\n\r`\x02\x03\x1D]|[^\t\n\r`\x02\x03\x1D]+/g);
  return parts ? `[${parts.map((p) => NAMES.get(p) || `\`${p}\``).join(" ")}]` : "_";
}
/** 長いソースは、小分けの定義をつなぐ（1つの括りに並べられる数は、コンパイラの再帰の深さで決まる）。 */
function spellLong(source, k) {
  const size = 1500;
  if (source.length <= size) return { defs: "", s: spell(source) };
  const parts = [];
  for (let i = 0; i < source.length; i += size) parts.push(source.slice(i, i + size));
  return { defs: parts.map((p, i) => `part${k}_${i} : ${spell(p)}\n`).join(""), s: `[${parts.map((_, i) => `part${k}_${i}~`).join(" ")}]` };
}
const shown = (x) => JSON.stringify(x);
function check(name, sources, batch = BATCH) {
  const ascii = [], wide = [];
  for (const s of sources) (/^[\0-\x7f]*$/.test(s) ? ascii : wide).push(s);
  const jobs = [];
  for (const group of [ascii, wide]) for (let i = 0; i < group.length; i += batch) jobs.push(group.slice(i, i + batch));
  const asm = jobs.map((job) => compile(`${lib}\nask : s ? answer (rows 0 1 0 0 s)\n\nanswer : rs ?\n\tverdict rs : [\\! ~(told (verdict rs))]\n\tlayout rs\n\ntold : [n why] ? [~(digits n) space why~]\n\ndigits : n ?\n\tn > 9 : [~(digits (n / 10)) (\\0 + n % 10)]\n\t[(\\0 + n)]\n\n${job.map(spellLong).map(({ defs, s }) => `${defs}ask ${s}\n[\`#next\` dedent]`).join("\n")}\n`, target).asm);
  const results = runAll(asm, target, 60);
  let good = 0;
  const reasons = {};
  const bad = [];
  jobs.forEach((job, j) => {
    const { out, err, code } = results[j];
    const answers = out.split("#next\x03\n");
    job.forEach((source, i) => {
      const want = expected(source);
      const got = answers[i];
      const reason = /^!\d+ (\S+)$/.exec(want)?.[1] ?? "通る";
      reasons[reason] = (reasons[reason] || 0) + 1;
      // 空のソースと、無い行だけのソースの答えは、`!_`。
      if (got === `${want}\n` || (want === "" && got === "!_\n")) good++;
      else bad.push({ source, want, got: got === undefined || i >= answers.length - 1 ? `（途中で止まった：${code} ${err.slice(0, 200)}）` : got });
    });
  });
  console.log(`${name}：${good} / ${good + bad.length}（${Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([r, n]) => `${r} ${n}`).join("、")}）`);
  for (const b of bad.slice(0, 12)) console.log(`  ${shown(b.source).slice(0, 200)}\n    正 ${shown(b.want).slice(0, 300)}\n    出 ${shown(b.got).slice(0, 300)}`);
  return bad.length;
}

let bad = 0;
bad += check("手で選んだソース", CHOSEN);
bad += check("compiler の試験のソース", [...new Set([...CASES.map((c) => (Array.isArray(c) ? c[0] : c.source ?? c.src)), ...FORMS.map((f) => f[0])])].filter((s) => typeof s === "string"));
bad += check(`乱数のソース（種 ${seed}）`, random);
bad += check("ファイル", REAL, 1);
process.exit(bad ? 1 : 0);
