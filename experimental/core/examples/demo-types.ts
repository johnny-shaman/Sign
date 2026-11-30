import { deriveTypes } from "../src/types.js";

// The type file generator: plain Sign code carries no
// annotations; the types are derived on their own and
// written with ->, for a separate file. The conversion
// rules are followed through uses — a partial application
// is the rest of the arrow, a composition chains arrows,
// a get on a structure is the field's type — and what
// cannot be followed stays ? rather than being guessed.
const program = [
  "`型ファイルの例：素のコードは無注釈のまま`",
  "inc : x ? x + 1",
  "add : a b ? a + b",
  "plus1 : add 1",
  "go : x ? plus1 (inc x)",
  "comp : inc inc",
  "pt :",
  "\tx : 3",
  "\ty : 4",
  "gx : pt ' x",
  "mn : [<]",
  "prod : inc, inc",
  "sum : n ? (n < 1 & 0) | n + sum (n - 1)",
  "use : f x ? @f x",
].join("\n");

console.log("--- program ---");
console.log(program);
console.log("--- values (値の段) ---");
console.log("generated type file:");
for (const line of deriveTypes(program).text.split("\n")) {
  console.log(line);
}
