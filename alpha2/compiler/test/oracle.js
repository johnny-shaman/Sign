/**
 * 答え合わせの相手：alpha2 の解釈器（interpret.js）。
 *
 * 決まりが2つ違う。ここでは interpret.js の字面を読んで、その2か所だけを替えた写しを走らせる（元のファイルは変えない）。
 *   枝：コンパイラは「条件の在る最初の枝の値が答え（`!_` でも）」、いまの interpret.js は「値が `!_` の枝は次の枝へ」。
 *   立った比べ：コンパイラは「構文木で1つに決まる変数の辺、決まらなければ左」、いまの interpret.js は「いつも左」。
 */
import fs from "node:fs";

const at = new URL("../../javascript/interpret.js", import.meta.url);
let text = fs.readFileSync(at, "utf8").replace(/\r\n/g, "\n");
const swap = (what, old, now) => {
  if (text.split(old).length !== 2) throw new Error(`interpret.js の${what}の所が見つからない（形が変わった）`);
  text = text.split(old).join(now);
};
swap("枝", `            if (v !== UNIT) {
              r = v;
              break;
            }`, "            r = v;\n            break;");
swap("比べ", "    return holds(t.sym, a, b) ? a : UNIT;", "    return holds(t.sym, a, b) ? (!named(t.left) && named(t.right) ? b : a) : UNIT;");
text += `
// 木のどこかに名前があるか。
function named(x) {
  return !!x && typeof x === "object" && (x.c === "name" || Object.values(x).some(named));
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
