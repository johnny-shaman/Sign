/**
 * 立った2項の比べが返す辺（alpha2）。
 *
 * 答えは、最後に具体化される名前を含む辺（利用者 2026-12-31「構文木で取れるなら、常に変数項が答え」「より抽象度が高い方が具体化されたときの結果になると言えるなら？」
 * 「言えそうだね」）。具体化の順は束ねた順で、字面、`:` の名前、外の `?` の仮引数、内の `?` の仮引数。同じ `?` の中では前の口が先。並べば左、3項の範囲は真ん中。
 *
 * 1 は手で出した答え、2 は期待値を書かずに、口を1つ埋めた関数と、埋めた後の姿を手で書いた関数を比べる。
 */
import { interpret, showValue } from "../interpret.js";

let passed = 0;
let total = 0;
const run = (s) => {
	try {
		return interpret(s).values.map((v) => showValue(v.value)).join(" ‖ ");
	} catch (e) {
		return e.reason ? `断り ${e.reason}：${e.message}` : `内部 ${e.stack}`;
	}
};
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

// ---------------------------------------------------------------------------
// 1. 答え
// ---------------------------------------------------------------------------
const answers = [
	["`:` の名前は字面より後", "x : 5\n0 < x\n3 < x\nx > 3\n7 < x", "5 ‖ 5 ‖ 5 ‖ !_"],
	["`:` の名前どうしは並ぶので左", "a : 1\nb : 2\na < b\nb > a", "1 ‖ 2"],
	["字面どうしは並ぶので左", "0 < 5\n3 < 5\n(1 + 2) < 5", "0 ‖ 3 ‖ 3"],
	["仮引数は `:` の名前より後", "limit : 3\nf : x ? limit < x\nf 5\ng : x ? x > limit\ng 5", "5 ‖ 5"],
	["同じ `?` の中では、後の口", "f : x y ? x < y\nf 1 2\nf 2 1\ng : x y ? y > x\ng 1 2", "2 ‖ !_ ‖ 2"],
	["辺の式の値が答え", "f : x y ? x * 2 < x + y\nf 1 5\ng : x ? 0 < x * 2\ng 4", "6 ‖ 8"],
	["同じ名前が両辺にあれば左", "f : x ? x < x * x\nf 3", "3"],
	["内の `?` は外より後", "f : x ? [y ? y < x * 10] 2\nf 1\ng : x ? [y ? x * 10 > y] 2\ng 1", "2 ‖ 2"],
	["辺の中の関数が自分で束ねた名前は数えない", "f : x ? ([x ? x + 1] 3) < x\nf 9", "9"],
	["外れたら `!_`", "f : x ? 3 < x\nf 3", "!_"],
	["3項の範囲は、口の順に依らず真ん中", "f : x ? 0 < x < 10\nf 5\ng : x lo hi ? lo <= x <= hi\ng 5 1 9\ng 5 6 9\nh : lo hi x ? lo <= x <= hi\nh 1 9 5", "5 ‖ 5 ‖ !_ ‖ 5"],
	["括って2項ずつ読んでも同じ", "f : x ? (0 < x) < 10\nf 5\nf 0\nf 10", "5 ‖ !_ ‖ !_"],
	["単位の名前は数えない（右の単位律）", "0 < 5 nope\ni : _\n0 < 5 i\nj : i i\n0 < 5 j\nq : nope\n0 < 5 q", "0 ‖ 0 ‖ 0 ‖ 0"],
	["答えは次の計算に入る", "f : x ? (0 < x) + 1\nf 4\nf 0", "5 ‖ 1"],
];
for (const [name, src, want] of answers) {
	const got = run(src);
	report(`答え ${name}`, got === want, [JSON.stringify(src), `望む答え ${want}`, `出た答え ${got}`]);
}

// ---------------------------------------------------------------------------
// 2. 法則：先の口を埋めても、答えの辺は動かない（`f 1` と `y ? 1 < y` は同じ物）
// ---------------------------------------------------------------------------
const SIDES = ["x", "y", "3", "x * 2", "y + 1", "x + y", "(1 + 2)", "y * x"];
for (const op of ["<", "<=", ">", ">="]) {
	for (const l of SIDES) {
		for (const r of SIDES) {
			// 後の口がどちらの辺にも無い形は、埋めた後が字面どうしになり、残る名前が無いので比べない。
			if (!(l + r).includes("y")) continue;
			const pairs = [[1, 2], [2, 1], [3, 3], [4, 7]];
			const whole = `f : x y ? ${l} ${op} ${r}\n${pairs.map(([a, b]) => `f ${a} ${b}`).join("\n")}`;
			const first = `f : x y ? ${l} ${op} ${r}\n${pairs.map(([a, b], i) => `g${i} : f ${a}\ng${i} ${b}`).join("\n")}`;
			const put = (s, a) => s.split("x").join(String(a));
			const filled = pairs.map(([a, b], i) => `h${i} : y ? ${put(l, a)} ${op} ${put(r, a)}\nh${i} ${b}`).join("\n");
			const [a, b, c] = [whole, first, filled].map(run);
			report(`法則 \`${l} ${op} ${r}\``, a === b && b === c && !/断り|内部/.test(a), [`まとめて渡す ${a}`, `1つずつ渡す   ${b}`, `埋めて書く   ${c}`]);
		}
	}
}

console.log(`\n${passed}/${total} passed`);
process.exit(passed === total ? 0 : 1);
