/**
 * tree.sn（Sign で書いた木を組む段）を、compiler でコンパイルして走らせた木と、javascript/resolve.js（stageRows）の木を突き合わせる。
 * 前処理から木までを、Sign だけで通す。通るソースは木の全部と、中置と項の位置を見る。断るソースは、行と理由を見る。
 * 前処理と文法が断るソースは、lexer.test.js と parser.test.js が見ているので、ここでは答えが無い事だけを見る。
 *   node test/tree.test.js [--target x64|aarch64] [--seed N] [--random N] [--size N] [--only 1〜5]
 */
import { preprocessWithLines } from "../../javascript/lexer.js";
import { OPERATOR_DICT } from "../../javascript/operator_table.js";
import { stageRows } from "../../javascript/resolve.js";
import { CHOSEN, COMPILER, ROWS, dice, grammatical, option, randomSources, read, report, runSources } from "./common.js";

const target = option("--target", "x64");
const seed = Number(option("--seed", 1));
const count = Number(option("--random", 1500));
const size = Number(option("--size", 40));

const before = `${["lexer", "parser", "tree"].map((f) => read(`alpha2/sign/${f}.sn`)).join("\n")}
refused : s ? said (fault s (grow s (parse s)))

said : [h w] ? [(digits h)~ space (reason w)~]

digits : n ?
	n > 9 : [(digits (n / 10))~ (\\0 + n % 10)]
	[(\\0 + n)]
`;

// ---------------------------------------------------------------- 正しい答え
const REASONS = new Set(["operator-unknown", "operator-removed", "pointfree-tree-notation", "infix-missing-operand", "infix-mixed-assoc", "compare-chain"]);
/** 木（{ rows }）か、この段の断り（{ line, reason }）か、前の段の断り（{ earlier }）。 */
function expected(source) {
  let front;
  try {
    front = stageRows(source);
  } catch (e) {
    if (REASONS.has(e.reason)) return { line: e.line, reason: e.reason };
    if (e.name === "SyntaxError" || e.line !== undefined) return { earlier: true };
    throw e;
  }
  return { rows: front.rows.map(tree) };
}
/** resolve.js の木を、突き合わせる形にする。中置は [左 綴り 右]、余積は { terms }、項は { pre, core, post }。 */
function tree(t) {
  if (t === null) return null;
  if (t.type === "seq") return t.terms.length === 1 ? tree(t.terms[0]) : { terms: t.terms.map(tree) };
  if (t.type === "op" || t.type === "infix") return [tree(t.left), t.sym, tree(t.right)];
  const { core } = t;
  // 書いた綴りから、意味を写した分（tokenize）を戻す。void は1つの字面で、id は _、席の _ は別の物。
  const pre = core.nId ? t.pre.slice(0, -1) : t.pre;
  const what = core.c === "unit" ? (core.nVoid ? "!_" : core.nId ? "_" : "席") : core.c === "name" ? `<${core.name}>` : core.c === "lit" ? core.text : { [core.c]: core.rows.map(tree) };
  return { pre: pre.join(" "), core: what, post: t.post.join(" ") };
}

// ---------------------------------------------------------------- 節の並びを、同じ形に戻す
const [ROW, BRACKET, NORM, ABS, INDENT, TERM, PRE, POST] = [0, 1, 2, 3, 4, 5, 6, 7];
const [NAME, UNIT, SIGN, PRODUCT, VOID, SEAT, HOLE] = [14, 15, 16, 28, 40, 41, 42];
const BLOCK = { [BRACKET]: "bracket", [NORM]: "norm", [ABS]: "abs", [INDENT]: "indent" };
const stageOf = (w) => OPERATOR_DICT[w]?.find((d) => d.position === "infix")?.precedence ?? 0;
function decode(ns, text) {
  let at = 0; // 読んだ所。字面と中置の綴りは、書いた順に、すき間なく並ぶ
  const need = (ok, what, i) => {
    if (!ok) throw new Error(`${what}（番号 ${i}）`);
  };
  const reach = (i, to) => {
    const between = text.slice(at, to);
    need(to >= at && /^[ \r\x1D\x02\x03]*$/.test(between), `書いた字を飛ばしているか、戻っています（${JSON.stringify(between)}）`, i);
    at = to;
  };
  const spelled = (i) => {
    reach(i, ns[i + 1]);
    at = ns[i + 2];
    return text.slice(ns[i + 1], ns[i + 2]);
  };
  const kids = (i) => {
    const out = [];
    let j = i + 4;
    for (; j < i + ns[i + 3]; j += ns[j + 3]) out.push(j);
    need(j === i + ns[i + 3], "節の大きさが合いません", i);
    return out;
  };
  const row = (i) => {
    need(ns[i] === ROW && kids(i).length === 1, "行の子が1つではありません", i);
    reach(i, ns[i + 1]);
    const t = node(i + 4);
    need(at === ns[i + 2], "行の尻が合いません", i);
    return t;
  };
  const term = (i, parts) => {
    const pre = [], post = [];
    let core;
    for (const j of parts) {
      if (ns[j] === PRE) need(core === undefined, "核の後ろに前置の印があります", j), pre.push(spelled(j));
      else if (ns[j] === POST) need(core !== undefined, "核の前に後置の印があります", j), post.push(spelled(j));
      else need(core === undefined, "核が2つあります", j), (core = body(j));
    }
    need(core !== undefined, "核がありません", i);
    return { pre: pre.join(" "), core, post: post.join(" ") };
  };
  const body = (i) => {
    const k = ns[i];
    if (BLOCK[k]) {
      // 文法が足した括り（空白2つ以上の組と、比較の辺）は、綴りを持たない。中の行と同じ所から始まる。
      const wide = k === NORM ? 2 : kids(i).length && ns[i + 5] === ns[i + 1] ? 0 : 1;
      reach(i, ns[i + 1]);
      at += wide;
      const rows = kids(i).map(row);
      reach(i, ns[i + 2] - wide);
      at += wide;
      return { [BLOCK[k]]: rows };
    }
    need(ns[i + 3] === 4, "字面が子を持っています", i);
    const w = spelled(i);
    if (k === VOID) return need(w === "!_", "void の綴りが合いません", i), "!_";
    if (k === UNIT || k === SEAT) return need(w === "_", "単位の綴りが合いません", i), k === UNIT ? "_" : "席";
    need(k >= 8 && k <= NAME, `核でない種類です（${k}）`, i);
    return k === NAME ? `<${w}>` : w;
  };
  const node = (i) => {
    const k = ns[i];
    if (k === HOLE) return null;
    if (k === PRODUCT) {
      reach(i, ns[i + 1]);
      const terms = kids(i).map(node);
      need(terms.length > 1 && at === ns[i + 2], "余積の項の数か、尻が合いません", i);
      return { terms };
    }
    if (k >= SIGN && k < VOID) {
      const [l, r, ...more] = kids(i);
      need(r !== undefined && !more.length, "中置の子が2つではありません", i);
      const left = node(l);
      const sym = spelled(i);
      need(k - SIGN === stageOf(sym), `段が表と合いません（\`${sym}\`）`, i);
      return [left, sym, node(r)];
    }
    if (k !== TERM) return term(i, [i]);
    reach(i, ns[i + 1]);
    const t = term(i, kids(i));
    need(at === ns[i + 2] && kids(i).length > 1, "項の尻か、子の数が合いません", i);
    return t;
  };
  const rows = [];
  for (let i = 0; i < ns.length; i += ns[i + 3]) rows.push(row(i));
  return { rows };
}

// ---------------------------------------------------------------- 手で選んだソース（組み方と断りの決まりを、1つずつ）
const TREES = [
  "a : b : c", "a ? b ? c", "a # b # c", "a , b , c", "a ^ b ^ c", "a @ b @ c", "a ; b ; c", "a | b & c | d", "a - b - c", "a / b * c % d", "a ' b ' c", "a << b >> c", "a || b || c", "a ~ b ~+ c", "a : b ? c # d ; e | f & g == h , i", "a , b == c & d | e ; f # g ? h : i",
  "a * b + c * d", "a + b * c + d", "a ^ b * c ^ d", "a b + c d * e f", "a + b c + d", "a b , c d", "a ' b ^ c ' d", "x : a b ? c d , e", "a << b + c", "a && b ;; c || d", "a ~ b + c ~ d",
  "_", "!_", "!!_", "-_", "~!_", "$!_", "!_~", "!_!", "_!", "_~", "~_", "!!!_", "[_]", "[!_]", "[-_]", "[!!_]", "[_!]", "[!_,]", "[-_,]", "[_!,]", "[!!_ ,]", "[~_]", "[_~]", "[!_!]", "[-_ 1]", "[!_ _]", "[-_\n\t!_]", "(-_)", "|!_|", "f [!_] 1", "[[!_]]", "[!_ , 1]", "[1 , !_]", "a :\n\t!_\n\n_", "[-x]", "[- _]", "[!_ ; 1]", "[_ , !_]",
  "[+]", "[+ 2]", "[2 +]", "[+ 2,]", "[2 + 3 +]", "[* 2 + 3]", "[+ 1 2]", "[1 2 +]", "[+ 1 _]", "[+ 2 3 , 4]", "[+ 1 , 2]", "[,]", "[1 ,]", "[, 1]", "[| 5]", "[== 3]", "[a |]", "[< 3]", "[< 3,]", "[& a b]", "[+ 1 | 2]", "[1 | + 2]", "[1 + | 2]", "[1 | 2 +]", "[a\n+ 2 3]", "[a\n+ 2]", "[a : + 1]", "[+ : 1]", "[a + + b]", "[+ +]", "[+ -]", "[' a]", "[a ']", "[@]", "[a b < c]", "[< a b]", "[a b <]", "[+ 2  * 4]", "[+ 2 * 4]",
  "+ 1", "1 +", "+", "a + + b", "a , , b", "a :", ": a", "a ? ", "f : x ?", "a | | b", "|+|", "|a +|", "|+ a|", "a :\n\t+ 1", "a :\n\tb\n\t+ 1", "[+ 1] +", "a & \n\tb", "a :\n\tb :\n\t\tc", "a ,\n\tb\n\tc",
  "[:]", "[?]", "[z ?]", "[? z]", "[: z]", "[z :]", "[a : b]", "[z ? z]", "[a\nz ?]", "[a : b :]", "[: a : b]", "[a ? b ?]", "(z ?)", "[z ?\na]", "[: 1\nb]", "[[a === b] ?]", "[[a\n+ 1 2] :]", "{: 1}", "[[z ?] 1]", "[a  :  ]", "|z ? 1|",
  "a < b < c", "a < b <= c", "a > b >= c", "a <= b <= c", "a < b > c", "a > b < c", "a < b < c < d", "a >= b > c > d", "a = b = c = d", "a == b == c == d", "a != b", "a != b != c", "a !== b", "a !== b !== c", "a == b !== c", "a !== b == c", "a = b < c", "a < b = c", "a = b != c", "a == b = c", "a = b == c", "a < b == c", "a == b < c", "a == b < c < d", "a < b == c < d", "a b < c < d", "[a < b] < c", "a < [b < c]", "a < b + c < d", "a b == c d", "a b == c = d", "a < b , c < d", "a < b & b > c", "a < b  c > d", "a < b < c  d", "a == b < c d", "[a < b < c < d]", "f : x ? x < 1 > 2", "a == (b < c)", "a != b < c", "a < b == c == d", "[< a <]", "[< a < b]", "[< a < b < c]", "[a < b < c <]", "[== a ==]", "[== a !==]",
  "a ' b @ c", "a @ b ' c", "a ' b ' c @ d", "a ' [b @ c]", "a @ b @ c ' d", "a ' b + c @ d", "[' a @ b]", "[a ' b @]",
  "a === b", "a =! b", "a ** b", "a ! b", "a $ b", "a !! b", "a : b === c", "[a === b]", "a =! b + + c", "+ [a === b]", "[z ? === 1]", "[a =! b] [z ?]", "[z ?] [a =! b]", "a :\n\tb === c\n\td =! e", "a === b\nc =! d", "a\nb\n[c\n\td\n\t+ 1 2]", "a\n\n`x`\nb < c > d", "a :\n\tb\n\t c +\n", "a :\n\tb < c < d < e\n\t+ 1",
  "x : [\n\ta : 1\n\tb : 2 +\n]", "x : [\n\ta : 1\n\tb : [+ 2]\n]", "f : x ?\n\tx > 1 : 2\n\t3", "a  b , c  d", "a b  c d < e f", "a < b c  d", "~x~ !y! $-z@", "-[+ 1]", "![z ?]", "||a < b < c < d||",
];

// ---------------------------------------------------------------- 突き合わせ
function check(name, sources, batch = size) {
  const kinds = {};
  const bad = [];
  let good = 0;
  for (const { source, got, stopped } of runSources(sources, { before, ask: (s) => `arrange (preprocess ${s})\nrefused (preprocess ${s})\n[\`#next\`]`, ends: "#next\n", batch, target })) {
    const want = expected(source);
    const kind = want.rows ? "通る" : want.reason ?? "前の段が断る";
    kinds[kind] = (kinds[kind] || 0) + 1;
    let answer = stopped;
    if (!stopped) {
      const [made, no] = got.split("\n");
      const held = /^(\d+) (\S+)$/.exec(no);
      try {
        if (held && made === "!_") answer = { line: preprocessWithLines(source).lineAt(Number(held[1])), reason: held[2] };
        else if (no !== "!_") answer = got;
        // 空のソースの答えは、`!_`。
        else if (made === "!_") answer = want.rows?.length === 0 ? want : { earlier: true };
        else answer = decode(made.split(" ").map(Number), preprocessWithLines(source).text);
      } catch (e) {
        answer = `${e.message} ${made}`;
      }
    }
    if (JSON.stringify(answer) === JSON.stringify(want)) good++;
    else bad.push({ source, want, got: answer });
  }
  return report(name, good, bad, kinds);
}
/** 前の段が断る物は当てない。 */
function holds(source) {
  const want = expected(source);
  return want.earlier ? undefined : want.rows !== undefined;
}

const CHECKS = [
  () => check("手で選んだソース", [...new Set([...CHOSEN, ...ROWS, ...TREES])]),
  () => check("compiler の試験のソース", COMPILER),
  () => check(`乱数のソース（種 ${seed}）`, randomSources(dice(seed), count)),
  () => check(`文法に沿った乱数のソース（種 ${seed}）`, grammatical(dice(seed + 1000), count, holds)),
  () => check("ファイル", ["alpha2/sign/lexer.sn", "alpha2/sign/parser.sn", "alpha2/sign/tree.sn", "alpha/sign/lexer.sn", "alpha/sign/preprocess.sn"].map(read), 1),
];
const only = Number(option("--only", 0));
process.exit(CHECKS.filter((_, i) => !only || i + 1 === only).reduce((bad, run) => bad + run(), 0) ? 1 : 0);
