/**
 * lexer.sn（Sign で書いた前処理）を、compiler でコンパイルして走らせた答えと、javascript/lexer.js の答えを突き合わせる。
 * 通るソースは返す文字列を、断るソースは行と理由を見る。
 *   node test/lexer.test.js [--target x64|aarch64] [--seed N] [--random N] [--size N]
 */
import { preprocess } from "../../javascript/lexer.js";
import { CHOSEN, COMPILER, dice, option, randomSources, read, report, runSources } from "./common.js";

const target = option("--target", "x64");
const seed = Number(option("--seed", 1));
const count = Number(option("--random", 1500));
const size = Number(option("--size", 60));

const before = `${read("alpha2/sign/lexer.sn")}
ask : s ? answer s (rows 0 1 0 0 s)

answer : s rs ?
	verdict s rs : [\\! (told (verdict s rs))]
	layout s rs

told : [n w] ? [(digits n)~ space (reason w)~]

digits : n ?
	n > 9 : [(digits (n / 10))~ (\\0 + n % 10)]
	[(\\0 + n)]
`;

// ---------------------------------------------------------------- 正しい答え
const KINDS = [["閉じていません", "unclosed-string"], ["続ける行がありません（字下げ", "leading-space"], ["前の行へ続けられません", "continue-after-comment"], ["空行の後なので続ける行がありません", "continue-after-blank"], ["コメントの行の後なので、前の行の下に", "block-after-comment"], ["空行の後なので、前の行の下に", "block-after-blank"]];
function expected(source) {
  try {
    return preprocess(source);
  } catch (e) {
    const reason = e.reason || KINDS.find(([w]) => e.message.includes(w))?.[1];
    if (!reason) throw e;
    return `!${e.line} ${reason}`;
  }
}

function check(name, sources, batch = size) {
  const kinds = {};
  const bad = [];
  let good = 0;
  for (const { source, got, stopped } of runSources(sources, { before, ask: (s) => `ask ${s}\n[\`#next\` dedent]`, ends: "#next\x03\n", batch, target })) {
    const want = expected(source);
    const reason = /^!\d+ (\S+)$/.exec(want)?.[1] ?? "通る";
    kinds[reason] = (kinds[reason] || 0) + 1;
    // 空のソースと、無い行だけのソースの答えは、`!_`。
    if (got === `${want}\n` || (want === "" && got === "!_\n")) good++;
    else bad.push({ source, want, got: stopped ?? got });
  }
  return report(name, good, bad, kinds);
}

let bad = 0;
bad += check("手で選んだソース", CHOSEN);
bad += check("compiler の試験のソース", COMPILER);
bad += check(`乱数のソース（種 ${seed}）`, randomSources(dice(seed), count));
bad += check("ファイル", ["alpha2/sign/lexer.sn", "alpha2/sign/parser.sn", "alpha/sign/lexer.sn", "alpha/sign/preprocess.sn"].map(read), 1);
process.exit(bad ? 1 : 0);
