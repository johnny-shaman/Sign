/** Sign のソース → ASM の字面。 */
import { Elaborator } from "./elaborate.js";
import { Generator } from "./codegen.js";
import { x64 } from "./x64.js";

export const TARGETS = { x64 };

export function compile(source, target = "x64") {
  const program = new Elaborator(source);
  return { asm: new Generator(TARGETS[target], program).text(), program };
}
