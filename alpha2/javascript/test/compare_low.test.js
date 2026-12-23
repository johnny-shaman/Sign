/**
 * 比較演算は空白2つ以上と空白1つの間（alpha2）。
 *
 * 演算子表：構造比較 `==`・`!==` は 8、積 `,` は 9、空白2つ以上の余積は 10、比較演算 `<`・`<=`・`=`・`>=`・`>`・`!=` は 10.1、
 * 空白1つの余積は 10.2〜10.99（利用者 2026-12-23、12-24「比較演算は == と !== を除き、空白2と空白1の間の優先度になった」）。
 * だから比較演算の両側は空白1つの並び（並べた項）を丸ごと取る：`inc 4 < 5` は `[inc 4] < 5` で、`inc [4 < 5]` ではない。
 * 空白2つ以上は比較より緩いので、比較を含む組を作る：`x + 1  inc 1 < 9` は `[x + 1] [[inc 1] < 9]`。
 *
 * 期待値は書かずに、同じ物の2つの綴り（括らずに書いた方と、比較の両側を括りで書いた方）を読む段と値の段で比べる。
 * 並べた項の無い辺（`x + 1 < 3`）は alpha1 と同じ木になること、範囲（段 11）は比較より強いことも見る。
 */
import { resolve, show } from "../resolve.js";
import { interpret, showValue } from "../interpret.js";
import { resolve as resolve1, show as show1 } from "../../../alpha1/javascript/resolve.js";

let passed = 0;
let total = 0;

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

const report = (name, ok, lines) => {
	total++;
	if (ok) {
		console.log(`OK   ${name}`);
		passed++;
	} else {
		console.log(`FAIL ${name}`);
		for (const l of lines) console.log(`     ${l}`);
	}
};

const same = (name, a, b) => {
	const oa = outcome(a);
	const ob = outcome(b);
	const ja = JSON.stringify(oa);
	const jb = JSON.stringify(ob);
	report(name, ja === jb && !crashed(oa), [`${JSON.stringify(a)}\n       → ${ja}`, `${JSON.stringify(b)}\n       → ${jb}`]);
};

const differ = (name, a, b) => {
	const oa = outcome(a);
	const ob = outcome(b);
	const ja = JSON.stringify(oa);
	const jb = JSON.stringify(ob);
	report(name, ja !== jb && !crashed(oa) && !crashed(ob), [`${JSON.stringify(a)}\n       → ${ja}`, `${JSON.stringify(b)}\n       → ${jb}`]);
};

// 並べた項の無い行は、alpha1 と同じ木。
const sameAsAlpha1 = (name, s) => {
	let a, b;
	try {
		a = resolve(s).trees.map(show);
	} catch (e) {
		a = { refused: e.reason || `${e.name}: ${e.message}` };
	}
	try {
		b = resolve1(s).trees.map(show1);
	} catch (e) {
		b = { refused: e.reason || `${e.name}: ${e.message}` };
	}
	report(name, JSON.stringify(a) === JSON.stringify(b), [`alpha2 → ${JSON.stringify(a)}`, `alpha1 → ${JSON.stringify(b)}`]);
};

const DEFS = ["inc : x ? x + 1", "x : 1"].join("\n") + "\n";

// --- 比較の両側は余積を丸ごと取る ---
same("`inc 4 < 5` は `[inc 4] < 5`", DEFS + "inc 4 < 5", DEFS + "[inc 4] < 5");
differ("`inc 4 < 5` は `inc [4 < 5]` ではない", DEFS + "inc 4 < 5", DEFS + "inc [4 < 5]");
same("両側に並べた項：`inc 1 < inc 5` は `[inc 1] < [inc 5]`", DEFS + "inc 1 < inc 5", DEFS + "[inc 1] < [inc 5]");
same("`!=` も同じ：`inc 1 != 3` は `[inc 1] != 3`", DEFS + "inc 1 != 3", DEFS + "[inc 1] != 3");
same("`=` も同じ：`inc 1 = 2` は `[inc 1] = 2`", DEFS + "inc 1 = 2", DEFS + "[inc 1] = 2");
same("範囲の連鎖の辺：`inc 0 < 2 < 3` は `[inc 0] < 2 < 3`", DEFS + "inc 0 < 2 < 3", DEFS + "[inc 0] < 2 < 3");

// --- 比較より緩い演算子（段 1〜9）は、今までどおり比較の外 ---
same("`?` の右：`f : x ? inc x < 3` は `f : x ? [inc x] < 3`", DEFS + "f : y ? inc y < 3\nf 1", DEFS + "f : y ? [inc y] < 3\nf 1");
same("`,` は比較より緩い", DEFS + "inc 1 < 3 , 5", DEFS + "[inc 1] < 3 , 5");
same("`==` は比較より緩い", DEFS + "inc 1 < 3 == 2", DEFS + "[inc 1] < 3 == 2");

// --- 空白2つ以上の余積は比較より緩い（組の中で比較を読む） ---
same("`x + 1  inc 1 < 9` は `[x + 1] [[inc 1] < 9]`", DEFS + "x + 1  inc 1 < 9", DEFS + "[x + 1] [[inc 1] < 9]");
same("比較は空白2つ以上の組を切らない：`1 2  3 < 4` は `[1 2] [3 < 4]`", "1 2  3 < 4", "[1 2] [3 < 4]");
same("比較の右は空白2つ以上で止まる：`inc 1 < 3  5` は `[[inc 1] < 3] 5`", DEFS + "inc 1 < 3  5", DEFS + "[[inc 1] < 3] 5");
differ("`1 2  3 < 4` は `[1 2 3] < 4` ではない", "1 2  3 < 4", "[1 2 3] < 4");

// --- 並べた項の無い辺は alpha1 と同じ木 ---
sameAsAlpha1("`x + 1 < 3` は alpha1 と同じ木", DEFS + "x + 1 < 3");
sameAsAlpha1("`1 < 2 < 3` は alpha1 と同じ木", "1 < 2 < 3");
sameAsAlpha1("点なし `[< 3] 2` は alpha1 と同じ木", "[< 3] 2");

// --- 範囲（段 11）は比較（段 10）より強い ---
{
	let t;
	try {
		t = resolve("1 ~ 3 < 5").trees.map(show);
	} catch (e) {
		t = { refused: e.reason };
	}
	report("範囲は比較より強い：`1 ~ 3 < 5` の根は `<`", Array.isArray(t) && /^\(< /.test(t[0]), [JSON.stringify(t)]);
}

console.log(`\n${passed}/${total} passed`);
process.exit(passed === total ? 0 : 1);
