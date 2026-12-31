/** Sign のソース → ASM の字面。 */
import { Elaborator } from "./elaborate.js";
import { Generator } from "./codegen.js";
import { accumulate } from "./accumulate.js";
import { NotYet, Widen, TooBig, setCharBytes } from "./types.js";
import { x64 } from "./x64.js";
import { aarch64 } from "./aarch64.js";

export const TARGETS = { x64, aarch64 };

export function compile(source, target = "x64") {
  const T = TARGETS[target];
  const how = { wide: false, outline: false };
  const make = () => {
    const program = new Elaborator(source, how);
    accumulate(program, T);
    return { asm: new Generator(T, program).text(), program };
  };
  try {
    for (;;) {
      try {
        return make();
      } catch (e) {
        // 文字が ASCII の外へ出るプログラムは、文字を 4 バイトで置いて、式が大きくなりすぎるプログラムは、大きい項を分けて、始めからやり直す。
        if (e instanceof Widen) how.wide = true;
        else if (e instanceof TooBig) how.outline = true;
        // 木は再帰で畳むので、項をとても多く並べた行では、コンパイラ自身のスタックが尽きる。
        else if (e instanceof RangeError && /call stack/.test(e.message)) throw new NotYet("この大きさの式（1行に並べた項が多すぎる）");
        else throw e;
      }
    }
  } finally {
    setCharBytes(1);
  }
}
