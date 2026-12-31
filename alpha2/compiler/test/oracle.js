/**
 * 答え合わせの相手：alpha2 の解釈器（interpret.js）。
 *
 * 枝の決まりだけが違う。コンパイラは「条件の在る最初の枝の値が答え（`!_` でも）」、いまの interpret.js は「値が `!_` の枝は次の枝へ」。
 * ここでは interpret.js の字面を読んで、その1か所だけを替えた写しを走らせる（元のファイルは変えない）。
 *
 * 立った比べが返す辺は、決まりは同じで数え方が違う。コンパイラは木を先に1度歩き、interpret.js は走っている環境の連なりから数える。
 */
import fs from "node:fs";

const at = new URL("../../javascript/interpret.js", import.meta.url);
let text = fs.readFileSync(at, "utf8").replace(/\r\n/g, "\n");
const old = `            if (v !== UNIT) {
              r = v;
              break;
            }`;
if (text.split(old).length !== 2) throw new Error("interpret.js の枝の所が見つからない（形が変わった）");
text = text.split(old).join("            r = v;\n            break;");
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
