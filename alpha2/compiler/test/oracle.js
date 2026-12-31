/**
 * 答え合わせの相手：alpha2 の解釈器（interpret.js）。
 *
 * 決まりが2つ違う。ここでは interpret.js の字面を読んで、その所だけを替えた写しを走らせる（元のファイルは変えない）。
 *   枝：コンパイラは「条件の在る最初の枝の値が答え（`!_` でも）」、いまの interpret.js は「値が `!_` の枝は次の枝へ」。
 *   立った比べ：コンパイラは「最後に具体化される名前を含む辺、並べば左」、いまの interpret.js は「いつも左」。コンパイラは木を先に1度歩いて決めるが、
 *   ここでは走っている環境の連なりから数える（別の道で同じ答えになるかを見る）。
 */
import fs from "node:fs";

const at = new URL("../../javascript/interpret.js", import.meta.url);
let text = fs.readFileSync(at, "utf8").replace(/\r\n/g, "\n");
const swap = (what, old, now, times = 1) => {
  if (text.split(old).length !== times + 1) throw new Error(`interpret.js の${what}の所が見つからない（形が変わった）`);
  text = text.split(old).join(now);
};
swap("枝", `            if (v !== UNIT) {
              r = v;
              break;
            }`, "            r = v;\n            break;");
swap("比べ", "    return holds(t.sym, a, b) ? a : UNIT;", "    return holds(t.sym, a, b) ? (late(t.right, env) > late(t.left, env) ? b : a) : UNIT;");
swap("比べを呼ぶ", "return infixValue(cx, t, vals, line);", "return infixValue(cx, t, vals, line, env);", 2);
swap("比べの口", "function infixValue(cx, t, vals, line) {", "function infixValue(cx, t, vals, line, env) {");
text += `
// 木に出る名前のうち、いちばん後に束ねた物の順。字面だけなら 0、仮引数でない名前は 1、仮引数は外の関数の口から数えて 2 から。
function late(x, env) {
  if (!x || typeof x !== "object") return 0;
  if (x.c !== "name") return Math.max(0, ...Object.values(x).map((y) => late(y, env)));
  for (let e = env; e; e = e.parent) {
    if (!e.vars.has(x.name)) continue;
    let n = 2 + [...e.vars.keys()].indexOf(x.name);
    for (let o = e.parent; o; o = o.parent) n += o.vars.size;
    return n;
  }
  return 1;
}
`;
text = text.replace(/from "(\.[^"]+)"/g, (_, p) => `from "${new URL(p, at).href}"`);
const { interpret, showValue } = await import(`data:text/javascript;base64,${Buffer.from(text).toString("base64")}`);

/** ソース → 行ごとの答えの字面。解釈器が断る・持っていない形なら null と、その訳。 */
export function oracle(source) {
  try {
    const { values } = interpret(source);
    return { lines: values.map((v) => showValue(v.value)) };
  } catch (e) {
    return { lines: null, why: e.reason === "interpret-not-yet" ? e.message : e.reason || e.message };
  }
}
