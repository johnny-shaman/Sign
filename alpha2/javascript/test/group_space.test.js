/**
 * 空白2つ以上の余積（alpha2）。
 *
 * 空白2つ以上は、空白1つの余積より結合度が低い余積である（演算子表の 10、利用者 2026-12-23。間に段 11 の比較演算がある、12-24）。
 * 利用者の例は `[+ 2] [* 4] 5` と `+ 2  * 4  5` が同じであること。空白3つ以上は2つと同じに読む。
 *
 * 期待値は書かずに、同じ物の2つの綴り（空白2つで書いた方と、括りで書いた方）を読む段と値の段で比べる。
 * 段の位置から出る帰結（`:`・`?`・`,` のように空白より緩い演算子は組を切らず、組はその内で切る）と、
 * 前処理の都合（文字列・文字の字面・行の頭と終わり・括りの縁・続きの行のつなぎ目の空白は組を作らない）も同じ形で見る。
 */
import { resolve, show } from "../resolve.js";
import { interpret, showValue } from "../interpret.js";
import { preprocess } from "../lexer.js";

let passed = 0;
let total = 0;

// 1つのソースの読みと値。断りは理由だけ、内部の例外は crash にして必ず落とす。
const outcome = (s) => {
	let tree, value;
	try {
		const r = resolve(s);
		tree = { trees: r.trees.map(show), diag: r.diagnostics.map((d) => d.reason).sort() };
	} catch (e) {
		tree = e.reason ? { refused: e.reason } : { crash: `${e.name}: ${e.message}` };
	}
	try {
		const r = interpret(s);
		value = { values: r.values.map((v) => showValue(v.value)), notices: r.notices.map((n) => n.reason) };
	} catch (e) {
		value = e.reason ? { refused: e.reason } : { crash: `${e.name}: ${e.message}` };
	}
	return { tree, value };
};

const crashed = (o) => !!(o.tree.crash || o.value.crash);

const same = (name, a, b) => {
	total++;
	const oa = outcome(a);
	const ob = outcome(b);
	const ja = JSON.stringify(oa);
	const jb = JSON.stringify(ob);
	if (ja === jb && !crashed(oa)) {
		console.log(`OK   ${name}`);
		passed++;
	} else {
		console.log(`FAIL ${name}`);
		console.log(`     ${JSON.stringify(a)}\n       → ${ja}`);
		console.log(`     ${JSON.stringify(b)}\n       → ${jb}`);
	}
};

const check = (name, cond, ...lines) => {
	total++;
	if (cond) {
		console.log(`OK   ${name}`);
		passed++;
	} else {
		console.log(`FAIL ${name}`);
		for (const l of lines) console.log(`     ${l}`);
	}
};

const DEFS = ["inc : x ? x + 1", "double : x ? x * 2", "x : 1", "y : 2", "z : 3"].join("\n") + "\n";

// --- 利用者の例 ---
same("利用者の例：`+ 2  * 4  5` は `[+ 2] [* 4] 5`", "+ 2  * 4  5", "[+ 2] [* 4] 5");
same("空白3つ以上は2つと同じ", "+ 2   * 4    5", "+ 2  * 4  5");
same("関数の名前でも同じ：`inc double  5` は `[inc double] 5`", DEFS + "inc double  5", DEFS + "[inc double] 5");

// --- 余積でリストを組む時の要素の区切り ---
same("要素の区切り：`x + 1  y * 2  z` は `[x + 1] [y * 2] z`", DEFS + "x + 1  y * 2  z", DEFS + "[x + 1] [y * 2] z");
same("呼び出しの答えを並べる：`inc 1  double 2` は `[inc 1] [double 2]`", DEFS + "inc 1  double 2", DEFS + "[inc 1] [double 2]");
same("項が1つの組は括らない：`inc  1` は `inc 1`", DEFS + "inc  1", DEFS + "inc 1");

// --- 段の位置：空白より緩い演算子は組を切らない ---
same("`,` の内で組む：`1 2  3 4 , 5  6` は `[1 2] [3 4] , 5 6`", "1 2  3 4 , 5  6", "[1 2] [3 4] , 5 6");
same("`:` の右で組む", DEFS + "n : inc 1  double 2\nn", DEFS + "n : [inc 1] [double 2]\nn");
same("`?` の隣の空白2つは組を作らない", "f : x ?  x + 1\nf 2", "f : x ? x + 1\nf 2");
same("`:` の隣の空白2つは組を作らない", DEFS + "n  :  inc 1\nn", DEFS + "n : inc 1\nn");
same("括りの中でも組む：`[+ 2  * 4] 5` は `[[+ 2] [* 4]] 5`", "[+ 2  * 4] 5", "[[+ 2] [* 4]] 5");

// --- 前処理の都合：組を作らない空白 ---
same("括りの縁の空白は組を作らない", "[  1 2  ]", "[1 2]");
same("行の終わりの空白は組を作らない", DEFS + "inc 1  ", DEFS + "inc 1");
same("続きの行のつなぎ目は組を作らない", "n : 1 2\n 3 4\nn", "n : 1 2 3 4\nn");
same("頭に空白を2つ置いた続きの行も同じ", "n : 1 2\n  3 4\nn", "n : 1 2 3 4\nn");
same("文字の字面の空白の後の空白2つ", "\\   \\a", "\\  \\a");
same("文字の字面の括りは、括りの縁ではない", "\\[  \\a \\b", "\\[ [\\a \\b]");
check("文字の字面の括りの後の空白2つに印を置く", preprocess("\\[  a").includes("\x1D"), JSON.stringify(preprocess("\\[  a")));
{
	const o = outcome("s : `a  b`\ns");
	// 値の段はまだ文字列を返さない（interpret-not-yet）ので、読む段の木で見る。
	check("文字列の中の空白2つはそのまま", (o.tree.trees || [])[0] === "(: s `a  b`)", JSON.stringify(o));
}
check("前処理は文字列の中に印を置かない", !preprocess("s : `a  b`").includes("\x1D"), JSON.stringify(preprocess("s : `a  b`")));
check("前処理は行の中の空白2つに印を置く", preprocess("a  b").includes("\x1D"), JSON.stringify(preprocess("a  b")));

// --- alpha1 の読みは変わらない ---
same("空白1つだけの行は alpha1 と同じ（点なしは括りの中だけ）", "+ 2 * 4 5", "+ 2 * 4 5");

console.log(`\n${passed}/${total} passed`);
process.exit(passed === total ? 0 : 1);
