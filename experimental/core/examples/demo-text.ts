/**
 * The core, written as text. Run with:
 *   npm run build && node dist/examples/demo-text.js
 *
 * The program is printed first, then what the core answered.
 */
import { runProgram } from "../src/syntax.js";

export const PROGRAM = `# 小さな図式
node a b c
f = a -買う-> b
g = b -届く-> c
direct = a -手に入る-> c
? f ; g == direct
f ; g == direct
? f ; g == direct
? yoneda b
a -[+ 2]-> b
? yoneda b
`;

console.log("--- program ---");
console.log(PROGRAM);

const { queries } = runProgram(PROGRAM);
console.log("--- answers ---");
for (const q of queries) {
  if (q.kind === "equality") {
    console.log(`line ${q.line}: ${q.text}  =>  ${q.equal}`);
  } else {
    const incoming = q.profile.incoming.map((x) => x.verb.head + (x.verb.object === undefined ? "" : ` ${x.verb.object}`));
    const outgoing = q.profile.outgoing.map((x) => x.verb.head + (x.verb.object === undefined ? "" : ` ${x.verb.object}`));
    console.log(
      `line ${q.line}: ${q.text}  =>  incoming [${incoming.join(", ")}], outgoing [${outgoing.join(", ")}]`,
    );
  }
}
