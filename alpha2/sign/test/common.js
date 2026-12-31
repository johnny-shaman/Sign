/** lexer.test.js と parser.test.js が一緒に使う物：選んだソース、乱数のソース、文字列の綴り、走らせる所。 */
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { compile } from "../../compiler/compile.js";
import { runAll } from "../../compiler/test/machine.js";
import { CASES } from "../../compiler/test/cases.js";
import { FORMS } from "../../compiler/test/forms.js";

export const root = fileURLToPath(new URL("../../../", import.meta.url));
export const read = (p) => fs.readFileSync(root + p, "utf8");

/** `--name 値` を読む。 */
export function option(name, other) {
  const args = process.argv.slice(2);
  return args.includes(name) ? args[args.indexOf(name) + 1] : other;
}

// ---------------------------------------------------------------- 手で選んだソース
const L = (...rows) => rows.join("\n");
export const CHOSEN = [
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
/** コンパイラの試験のソース。 */
export const COMPILER = [...new Set([...CASES.map((c) => (Array.isArray(c) ? c[0] : c.source ?? c.src)), ...FORMS.map((f) => f[0])])].filter((s) => typeof s === "string");

// ---------------------------------------------------------------- 乱数のソース
/** 種から、0 以上 n 未満の数を返す関数を作る。 */
export function dice(seed) {
  let s = seed * 7919 + 17;
  return (n) => ((s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) >>> 8) % n;
}
const PIECES = [..."abx01:?;,&|=<>!~+-*/%^'@#$[](){}\"`\\", ..."    ", "  ", "   ", " : ", " ? ", " + ", "`s t`", "\"q  r\"", "\\`", "\\\n\t", "|", "||", "\t", "==", "!==", "f : x", "x  y", "\\[", "\\]  ", "\\|", "\\n", "constructor"];
// `"…"` は、文法のどこでも通らない保留の綴り。行の中で閉じた物だけを当てる。
const odd = (s) => s.split(/[\r\n]+/).some((r) => r.replace(/\\.|`[^`]*`|"[^"\\]*"/g, "").includes('"'));
/** 行の並びを、乱数で作る。 */
export function randomSources(rnd, count) {
  const pick = (xs) => xs[rnd(xs.length)];
  const row = () => {
    const tabs = "\t".repeat(pick([0, 0, 0, 1, 1, 1, 2, 2, 3]));
    const kind = rnd(12);
    if (kind === 0) return pick(["", "\t", "  "]);
    if (kind === 1) return pick(["`c", "` c", "`c` d", "\t`c`"]);
    if (kind < 8) return tabs + pick(["a :", "f : x ?", "x", "x + y", "? x", " y", "x : 1", "f : x", "a b :", "[x", "y]", "a +", " ? y", "[", "] ? x", "|a : b| :", "  * 3", "f : [x ~xs]", "a ' b", "x < 0 : 1"]);
    return tabs + Array.from({ length: 1 + rnd(8) }, () => pick(PIECES)).join("");
  };
  return [...new Set(Array.from({ length: count }, () => Array.from({ length: 1 + rnd(7) }, row).join(pick(["\n", "\n", "\n", "\r\n", "\r"]))).filter((s) => !odd(s)))];
}

// ---------------------------------------------------------------- 綴る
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

// ---------------------------------------------------------------- 走らせる
/**
 * ソースを小分けにして走らせ、ソースごとの答えを返す。before は最初に置く Sign の定義、ask はソースの綴りから根の行を作る。
 * ends は、1つのソースの答えの終わりに出る字。途中で止まったソースには、stopped を持たせる。
 */
export function runSources(sources, { before, ask, ends, batch, target }) {
  const ascii = [], wide = [];
  for (const s of sources) (/^[\0-\x7f]*$/.test(s) ? ascii : wide).push(s);
  const jobs = [];
  for (const group of [ascii, wide]) for (let i = 0; i < group.length; i += batch) jobs.push(group.slice(i, i + batch));
  const asm = jobs.map((job) => compile(`${before}\n${job.map(spellLong).map(({ defs, s }) => `${defs}${ask(s)}`).join("\n")}\n`, target).asm);
  const results = runAll(asm, target, 60);
  return jobs.flatMap((job, j) => {
    const { out, err, code } = results[j];
    const answers = out.split(ends);
    return job.map((source, i) => (i < answers.length - 1 ? { source, got: answers[i] } : { source, stopped: `（途中で止まった：${code} ${err.slice(0, 200)}）` }));
  });
}

/** 突き合わせの結果を1行にまとめ、合わない物を並べる。kinds は { 種類: 数 }。 */
export function report(name, good, bad, kinds) {
  const shown = (x) => JSON.stringify(x) ?? "undefined";
  console.log(`${name}：${good} / ${good + bad.length}（${Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([r, n]) => `${r} ${n}`).join("、")}）`);
  for (const b of bad.slice(0, 12)) console.log(`  ${shown(b.source).slice(0, 200)}\n    正 ${shown(b.want).slice(0, 300)}\n    出 ${shown(b.got).slice(0, 300)}`);
  return bad.length;
}
