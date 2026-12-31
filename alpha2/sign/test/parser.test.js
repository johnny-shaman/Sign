/**
 * parser.sn（Sign で書いた構文の段）を、compiler でコンパイルして走らせた木と、javascript/sign.pegjs（peggy）の木を突き合わせる。
 * 文字列は lexer.sn が作る（前処理から構文までを、Sign だけで通す）。通るソースは木の全部と、行の書き始めの位置と、中置の段を見る。
 * 断るソースは、断る事だけを見る。前処理が断るソースは、lexer.test.js が見ているので、ここでは当てない。
 *   node test/parser.test.js [--target x64|aarch64] [--seed N] [--random N] [--size N]
 */
import { createRequire } from "node:module";
import { preprocess } from "../../javascript/lexer.js";
import { OPERATOR_DICT } from "../../javascript/operator_table.js";
import { CHOSEN, COMPILER, ROWS, dice, grammatical, option, randomSources, read, report, root, runSources } from "./common.js";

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

// ---------------------------------------------------------------- 突き合わせ
/** 文法が通すか。前処理が断る物は当てない。 */
function holds(source) {
  let text;
  try {
    text = preprocess(source);
  } catch {
    return undefined;
  }
  return expected(text) !== null;
}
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
bad += check(`文法に沿った乱数のソース（種 ${seed}）`, grammatical(dice(seed + 1000), count, holds));
bad += check("ファイル", ["alpha2/sign/lexer.sn", "alpha2/sign/parser.sn", "alpha/sign/lexer.sn", "alpha/sign/preprocess.sn"].map(read), 1);
process.exit(bad ? 1 : 0);
