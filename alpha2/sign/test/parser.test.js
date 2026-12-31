/**
 * parser.sn（Sign で書いた構文の段）を、compiler でコンパイルして走らせた木と、javascript/sign.pegjs（peggy）の木を突き合わせる。
 * 文字列は lexer.sn が作る（前処理から構文までを、Sign だけで通す）。通るソースは木の全部と、行の書き始めの位置と、中置の段を見る。
 * 断るソースは、断る事だけを見る。前処理が断るソースは、lexer.test.js が見ているので、ここでは当てない。
 *   node test/parser.test.js [--target x64|aarch64] [--seed N] [--random N] [--size N]
 */
import { createRequire } from "node:module";
import { preprocess } from "../../javascript/lexer.js";
import { OPERATOR_DICT } from "../../javascript/operator_table.js";
import { CHOSEN, COMPILER, dice, option, randomSources, read, report, root, runSources } from "./common.js";

const target = option("--target", "x64");
const seed = Number(option("--seed", 1));
const count = Number(option("--random", 1500));
const size = Number(option("--size", 60));

const before = `${read("alpha2/sign/lexer.sn")}\n${read("alpha2/sign/parser.sn")}`;

// ---------------------------------------------------------------- 正しい答え（javascript/resolve.js の frontEnd と同じ渡し方）
const peggy = createRequire(`${root}alpha2/javascript/package.json`)("peggy");
const grammar = peggy.generate(read("alpha2/javascript/sign.pegjs"));
const stageOf = (w) => (/^[!"#$%&'\-=^~|@;+:*,<>/?]+$/.test(w) && OPERATOR_DICT[w]?.find((d) => d.position === "infix")?.precedence) || 0;
const options = {
  groupCut: (w) => stageOf(w) > 0 && stageOf(w) < stageOf("=") - 1,
  compareAt: (w) => stageOf(w) === stageOf("="),
  tightInfix: (w) => stageOf(w) > stageOf("=") + 1,
};
function expected(text) {
  const rowAt = new Map();
  let rows;
  try {
    rows = grammar.parse(text, { ...options, rowAt });
  } catch (e) {
    if (e.name === "SyntaxError" || /囲みの中には定義/.test(e.message)) return null;
    throw e;
  }
  // 木の行の、書き始めの位置（書いた順）。
  const starts = [];
  const visit = (row) => {
    starts.push(rowAt.get(row));
    for (const w of row) if (Array.isArray(w)) w[1].forEach(visit);
  };
  rows.forEach(visit);
  return { rows, starts };
}

// ---------------------------------------------------------------- 節の並びを、peggy と同じ木に戻す
const [ROW, BRACKET, NORM, ABS, INDENT, TERM, PRE, POST, , , , , , , NAME, UNIT, SIGN] = Array.from({ length: 17 }, (_, i) => i);
const TAG = { [BRACKET]: "BRACKET_", [NORM]: "NORM_", [ABS]: "ABS_", [INDENT]: "INDENT_" };
function decode(ns, text) {
  const starts = [];
  const need = (ok, what, i) => {
    if (!ok) throw new Error(`${what}（番号 ${i}）`);
  };
  // 番号 i の子の番号。子は親の内にあり、書いた順に重ならずに並ぶ。
  const inside = (i) => {
    const out = [];
    let at = ns[i + 1];
    let j = i + 4;
    for (; j < i + ns[i + 3]; j += ns[j + 3]) {
      need(ns[j + 1] >= at && ns[j + 2] <= ns[i + 2] && ns[j + 1] <= ns[j + 2] && ns[j + 3] >= 4, "節の位置が親や兄弟と合いません", j);
      at = ns[j + 2];
      out.push(j);
    }
    need(j === i + ns[i + 3], "節の大きさが合いません", i);
    return out;
  };
  const row = (i) => {
    need(ns[i] === ROW, "行ではない節です", i);
    const kids = inside(i);
    need(kids.length && ns[kids[0] + 1] === ns[i + 1] && ns[kids[kids.length - 1] + 2] === ns[i + 2], "行の両端が、項の両端と合いません", i);
    starts.push(ns[i + 1]);
    return kids.flatMap(item);
  };
  const item = (i) => (ns[i] === TERM ? inside(i).flatMap(item) : [word(i)]);
  const word = (i) => {
    const w = text.slice(ns[i + 1], ns[i + 2]);
    if (TAG[ns[i]]) return [`"${TAG[ns[i]]}"`, inside(i).map(row), ...(ns[i] === INDENT ? ['"_DEDENT"'] : [])];
    need(ns[i + 3] === 4, "字面が子を持っています", i);
    if (ns[i] >= SIGN) need(ns[i] - SIGN === stageOf(w), `段が表と合いません（\`${w}\` は ${stageOf(w)}）`, i);
    else need(ns[i] > UNIT || ns[i] >= PRE, "種類が合いません", i);
    return ns[i] === PRE ? `${w}_` : ns[i] === POST ? `_${w}` : ns[i] === NAME ? `<${w}>` : w;
  };
  const rows = [];
  for (let i = 0; i < ns.length; i += ns[i + 3]) rows.push(row(i));
  return { rows, starts };
}
/** 字面の種類（節の種類の 8〜15）は peggy の木に出ないので、綴りから決めて当てる。 */
const LITERAL = [[/^`/, 8], [/^\\/, 9], [/^\d+x/, 10], [/^0[rb]/, 11], [/^\d+u/, 12], [/^-?\d/, 13], [/^(?:[A-Za-z]|_.)/, 14], [/^_$/, 15]];
function kindsHold(ns, text) {
  for (let i = 0; i < ns.length; i += 4) {
    if (ns[i] < 8 || ns[i] > 15) continue;
    const w = text.slice(ns[i + 1], ns[i + 2]);
    if (LITERAL.find(([re]) => re.test(w))?.[1] !== ns[i]) return `字面 \`${w}\` の種類が ${ns[i]}`;
  }
  return null;
}

// ---------------------------------------------------------------- 手で選んだソース（構文の段の決まりを、1つずつ）
const ROWS = [
  "a + b c < d", "a b < c d", "a + b < c", "5 < a b", "a b = c = d e", "f : a b < 3", "a b == c d", "- a < 1", "a b < 3 , 1 2", "a < b c ? d", "a ~ b < c", "a -| b < 1", "a -| b c  d",
  "+ 2  * 4  5", "1 2  3 4 , 5  6", "f : x ?  x + 1", "a ,  b  c", "a  b  ,  c", "a  +  b", "x + 1  inc 1 < 9", "1 2  3 < 4", "~x  y", "[a]  b", "a  b!", "[a b  c]  d e", "a : b  c : d  e f",
  "-1", "- 1", "-x", "-[x]", "-_", "--x", "a -1", "a - 1", "a-1", "~-5", "~-x", "-|x|", "-`a`", "$-3", "!!!x", "####x", "##x ###y #z", "x!~@", "x!!", "~", "!!", "$ x", "$@x~!",
  "|a|", "|a b|", "|a|b", "|a| b", "[|a|]", "||a||", "||a|| b", "||a| + b|", "|a + |b||", "| a |", "a | b | c", "|a : 1|", "||a : 1||", "|[a : 1] ' a|", "|a|!", "|-|", "||", "|", "|||a|||",
  "[]", "[ ]", "()", "{}", "[[]]", "(a]", "[a", "a]", "[a\nb]", "[ a b ]", "{a (b)}", "[a]b", "[a][b]", "a[b]",
  "0x1F", "0xg", "8x1", "0r1f", "00r1", "0b102", "0b2", "0u41", "12u4", "1.5", "1.", "1..5", ".5", "1a", "_", "__", "_a", "_1", "a_1", "\\", "\\a b", "\\ab", "`a`", "`a` b", "x `a``b`", "\"a\"",
  "=== b", "a === b", "a !== b", "a =! b", "a ** b", "a @ b", "a ' 1", "a # b", "a << b >> c || d ;; e && f", "a ~+ 1 ~- 2 ~/ 3 ~^ 4", "a # b ; c | d & e",
  "f : x ?\n\tx + 1 : 2\n\t3\n\na", "a :\n\tb :\n\t\tc  d\n\te < f g\n\nh", "a :\n\tb\n c", "[f : x ?\n\tx]", "a ? [\n\tb : 1\n\tc : 2\n]",
];

// ---------------------------------------------------------------- 文法に沿った乱数のソース
function grammatical(rnd, count) {
  const pick = (xs) => xs[rnd(xs.length)];
  const some = (n, f) => Array.from({ length: n }, f);
  const LITERALS = ["a", "b", "x", "xs", "inc", "_", "_x", "__", "f_1", "0", "1", "42", "-5", "2.5", "3.", "0x1F", "8x10", "0r2", "0b101", "0u41", "4u00e9", "`s`", "`a  b`", "``", "\\a", "\\ ", "\\[", "\\|", "\\+", "-x", "-_"];
  const INFIX = ["+", "-", "*", "/", "%", "^", "'", "@", "~", "~+", "~*", "<", "<=", "=", ">=", ">", "!=", "==", "!==", "===", "|", "&", ";", ",", ":", "?", "#", "<<", ">>", "||", ";;", "&&", "-|", "!", "$"];
  const gap = () => pick([" ", " ", " ", " ", "  ", "   "]);
  const term = (d) => {
    const core = d > 0 && rnd(3) === 0 ? enclosed(d - 1) : pick(LITERALS);
    return pick(["", "", "", "", "", "~", "!", "!!", "-", "$", "@", "#", "##", "###", "~-", "$!"]) + core + pick(["", "", "", "", "", "", "~", "!", "@", "~~", "!@"]);
  };
  const enclosed = (d) => {
    const [l, r] = pick([["[", "]"], ["[", "]"], ["(", ")"], ["{", "}"], ["|", "|"], ["||", "||"]]);
    const inner = rnd(12) ? some(1 + (rnd(6) === 0 ? 1 : 0), () => row(d)).join("\n\t".slice(0, 1 + rnd(2))) : "";
    return l + pick(["", "", "", " "]) + inner + pick(["", "", "", " "]) + r;
  };
  const row = (d) => {
    let s = term(d);
    for (let n = rnd(6); n > 0; n--) s += rnd(5) < 2 ? gap() + pick(INFIX) + gap() + term(d) : gap() + term(d);
    if (rnd(12) === 0) s = pick(INFIX) + gap() + s;
    if (rnd(12) === 0) s += gap() + pick(INFIX);
    return s;
  };
  const block = (t) => {
    const tabs = "\t".repeat(t);
    if (t < 3 && rnd(4) === 0) return [`${tabs}${row(1)}${pick([" :", " ?", " : x ?", " +", " ,", " |"])}`, ...some(1 + rnd(3), () => block(t + 1)).flat()];
    return [tabs + row(2)];
  };
  const source = () => {
    const s = some(1 + rnd(2), () => block(0)).flat().join("\n");
    if (rnd(3)) return s;
    // 1字を消すか、足すか、替える（断る側の近く）。
    const i = rnd(s.length + 1);
    return s.slice(0, i) + pick(["", "", " ", "|", "]", "[", "-", "~", ":", "a", "1"]) + s.slice(i + rnd(2));
  };
  // 通る物を多めに取る（組み合わせの半分ほどは、文法が断る）。
  const pass = new Set(), refused = new Set();
  while (pass.size < (count * 2) / 3 || refused.size < count / 3) {
    const s = source();
    let text;
    try {
      text = preprocess(s);
    } catch {
      continue;
    }
    if (expected(text)) pass.add(s);
    else if (refused.size < count / 3) refused.add(s);
  }
  return [...pass, ...refused];
}

// ---------------------------------------------------------------- 突き合わせ
function check(name, sources, batch = size) {
  const kinds = {};
  const bad = [];
  let good = 0;
  const texts = new Map();
  for (const s of sources) {
    try {
      texts.set(s, preprocess(s));
    } catch {
      /* 前処理が断るソース */
    }
  }
  for (const { source, got, stopped } of runSources([...texts.keys()], { before, ask: (s) => `parse (preprocess ${s})`, ends: "\n", batch, target })) {
    const text = texts.get(source);
    const want = expected(text);
    const kind = want ? "通る" : "断る";
    kinds[kind] = (kinds[kind] || 0) + 1;
    let answer = stopped;
    if (!stopped) {
      const ns = got === "!_" ? null : got.split(" ").map(Number);
      try {
        // 空のソースの答えは、`!_`。
        answer = ns ? decode(ns, text) : text === "" ? { rows: [], starts: [] } : null;
        answer = (ns && kindsHold(ns, text)) ?? answer;
      } catch (e) {
        answer = `${e.message} ${got}`;
      }
    }
    if (JSON.stringify(answer) === JSON.stringify(want)) good++;
    else bad.push({ source, want, got: answer });
  }
  return report(name, good, bad, kinds);
}

let bad = 0;
bad += check("手で選んだソース", [...CHOSEN, ...ROWS]);
bad += check("compiler の試験のソース", COMPILER);
bad += check(`乱数のソース（種 ${seed}）`, randomSources(dice(seed), count));
bad += check(`文法に沿った乱数のソース（種 ${seed}）`, grammatical(dice(seed + 1000), count));
bad += check("ファイル", ["alpha2/sign/lexer.sn", "alpha2/sign/parser.sn", "alpha/sign/lexer.sn", "alpha/sign/preprocess.sn"].map(read), 1);
process.exit(bad ? 1 : 0);
