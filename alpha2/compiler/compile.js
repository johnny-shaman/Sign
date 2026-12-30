/** Sign のソース → ASM の字面。 */
import { Elaborator } from "./elaborate.js";
import { Generator } from "./codegen.js";
import { accumulate } from "./accumulate.js";
import { x64 } from "./x64.js";
import { aarch64 } from "./aarch64.js";

export const TARGETS = { x64, aarch64 };

export function compile(source, target = "x64") {
  const T = TARGETS[target];
  const make = (turn) => {
    const program = new Elaborator(source);
    if (turn) accumulate(program, T);
    return { asm: new Generator(T, program).text(), program };
  };
  try {
    return make(true);
  } catch (e) {
    if (e.reason !== "compile-not-yet") throw e;
    // 輪は席を余計に使う。入り切らないなら、書いたとおりの再帰のまま。
    return make(false);
  }
}
