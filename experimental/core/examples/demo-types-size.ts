/**
 * Demo: the .st carries each definition's size.
 *
 * The substitution-versus-sharing decision — write a
 * small body out again at each reference, or compute
 * it once and share the answer — is made on
 * information, and the information lives in the .st.
 * Its final section records, per definition, the node
 * count of the definition's own body tree, in the
 * same count the compiled stage uses. Only the own
 * size stands there: the expanded size, through other
 * definitions' bodies, is the consumer's own
 * computation from these (compile.ts draws its line
 * at an expanded size of 8).
 *
 * Run:  node dist/examples/demo-types-size.js
 */

import { deriveTypes, parseTypeFile } from "../src/types.js";

const program = [
  "k : 42", // a tiny definition: one node
  "six : 6 * 7", // a small body: three nodes
  "base : 40", // the chain's foot: one node
  "top : base + 2", // its own body is three nodes; expanding base (1) keeps it three
  "big : 1 + 2 + 3 + 4 + 5 + 6", // a body past the line: eleven nodes
  "f : x ? x + 1", // a function: the lambda and its body, four nodes
].join("\n");

console.log("--- program ---");
console.log("`demo — .st に大きさが載る: 置換か共有かは、.st の情報で決める`");
console.log(program);

console.log("--- values ---");
const derived = deriveTypes(program);
console.log("導出した .st（最後の節が大きさ）:");
console.log(derived.text);

const back = parseTypeFile(derived.text);
console.log("読み戻した大きさ:");
for (const s of back.sizes) console.log(`${s.name} : ${s.size}`);

console.log("大きさと、展開サイズ8の線（自前の大きさで見た所）:");
for (const l of derived.lines) {
  const own = l.size as number;
  console.log(
    `${l.name} : 自前の大きさ ${own} — ${own <= 8 ? "8以下（自前の大きさでは線の下）" : "8超（線の上、共有が向く）"}`,
  );
}
console.log("（展開サイズは消費側の計算: top は base（1）を展開しても 3 のまま。ここに載るのは各定義の自前の大きさだけ）");
