/**
 * 答え合わせの相手：alpha2 の解釈器（interpret.js）。決まりは同じで、答えの出し方が違う（解釈器は木をそのまま走らせ、値に種類を持たせる）。
 * 立った比べが返す辺も、コンパイラは木を先に1度歩いて決め、解釈器は走っている環境の連なりから数える。
 */
import { interpret, showValue } from "../../javascript/interpret.js";

/** ソース → 行ごとの答えの字面。解釈器が断る・持っていない形なら null と、その訳。 */
export function oracle(source, layer = 4, how = {}) {
  try {
    const { values } = interpret(source, { layer, ...how });
    return { lines: values.map((v) => showValue(v.value)) };
  } catch (e) {
    return { lines: null, why: e.reason === "interpret-not-yet" ? e.message : e.reason || e.message };
  }
}
