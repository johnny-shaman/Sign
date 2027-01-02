/**
 * coproduct.sn（Sign で書いた余積解決器）を、compiler でコンパイルして走らせ、2つの物と突き合わせる。
 *   綴り直し：解いた木を、括りを全部書いたソースに綴り直す（`add inc 1 2` は `inc [add 1 2]`）。compiler は、元のソースと綴り直したソースから、
 *             同じ命令を出すか、走らせて同じ答えを出す。compiler の畳み方（elaborate.js）を、値で確かめる事になる。
 *   JS の木：javascript/resolve.js の木と、開いた適用の形で比べる。種類が決まらない（未知の）木は比べない。
 * 前処理から解決までを、Sign だけで通す。
 *   node test/coproduct.test.js [--target x64|aarch64] [--seed N] [--random N] [--size N] [--only 1〜9]
 */
import { compile } from "../../compiler/compile.js";
import { runAll } from "../../compiler/test/machine.js";
import { preprocessWithLines } from "../../javascript/lexer.js";
import { kindOf, resolve, show } from "../../javascript/resolve.js";
import { COMPILER, dice, option, read, report, runSources } from "./common.js";

const target = option("--target", "x64");
const seed = Number(option("--seed", 1));
const count = Number(option("--random", 500));
const size = Number(option("--size", 120));

const before = `${["lexer", "parser", "tree", "tables", "coproduct"].map((f) => read(`alpha2/sign/${f}.sn`)).join("\n")}
solution : s ? settle s (tabled s (arrange s))
blamed : s ? said (snag (settle s (tabled s (arrange s))))

said : [h w] ? [(digits h)~ space (reason w)~]

digits : n ?
	n > 9 : [(digits (n / 10))~ (\\0 + n % 10)]
	[(\\0 + n)]
`;

// ---------------------------------------------------------------- 節の並びを読む
const [ROW, BRACKET, NORM, ABS, INDENT, TERM, POST] = [0, 1, 2, 3, 4, 5, 7];
const [NAME, UNIT, DEFINE, LAMBDA, PRODUCT, VOID, HOLE] = [14, 15, 18, 19, 28, 40, 42];
const [CALL, SHORT, COMPOSE, ANY, STREAM, WHICH] = [43, 44, 45, 46, 47, 48];
/** 節の綴り。演算子の名前は括り、作った口（綴りの無い名前）には名前を付け、作った `~` と `:`（頭と尻が 0）は、そのまま書く（tables.sn）。 */
const lettersOf = (k, from, to, text) => {
  const s = text.slice(from, to);
  if (!to && (k === POST || k === DEFINE)) return k === POST ? "~" : ":";
  return k !== NAME ? s : s ? (/^\w/.test(s) ? s : `[${s}]`) : `gap_${from}`;
};
/** 節を { k, text, kids } の木にする。大きさが合わなければ断る。 */
function nodes(ns, text) {
  const read = (i) => {
    const kids = [];
    let j = i + 4;
    for (; j < i + ns[i + 3]; j += ns[j + 3]) kids.push(read(j));
    if (!(ns[i + 3] >= 4) || j !== i + ns[i + 3]) throw new Error(`節の大きさが合いません（番号 ${i}）`);
    return { k: ns[i], text: lettersOf(ns[i], ns[i + 1], ns[i + 2], text), kids };
  };
  const rows = [];
  for (let i = 0; i < ns.length; i += ns[i + 3]) rows.push(read(i));
  return rows;
}

// ---------------------------------------------------------------- 綴り直し
const tabs = (n) => "\t".repeat(n);
/**
 * 適用・合成・構築を括って書く。d は、いまの行の字下げ。
 * 構築の中の、既定値の口が残った物は、括っても後ろの値を受けてしまう。既定値のある関数を書いたソース（shuts）では、`[1 & c]` と書いて値にする。
 * 撒いた流れを受けた適用は、答えの後ろに残りの要素が並ぶので、括った物を `~` で撒く。呼ぶ時に決まる並び（ANY）は、書いた順のまま並べる。
 */
let shuts = false;
const poured = (t) => t.k === TERM && t.kids[t.kids.length - 1].text === "~" && t.kids[t.kids.length - 1].k === POST;
/** 並びの残りを丸ごと受ける関数か（撒いた流れを、頭だけでなく全部受ける）。 */
const restful = (t) => (t.k === SHORT ? restful(t.kids[0]) : t.k === COMPOSE ? restful(t.kids[0]) : /^(hd|put|fd|\[[-+]\]|\[.*,\])$/.test(t.text));
/** 仮引数を綴る間は、`[1 & c]` にしない。 */
function asMouths(f) {
  const kept = shuts;
  shuts = false;
  const s = f();
  shuts = kept;
  return s;
}
/** 残りの口の数。閉じた適用の子の数より1つ少なければ、撒いた流れは頭だけが当たる（2つ残った所へなら、左から畳んだ1つの値）。 */
const ARITY = { add: 2, thr: 3, al: 3, pt: 2, ho: 2, "[+]": 2, "[-]": 2, "p ' f": 2 };
const mouths = (t) => {
  if (t.k === SHORT) return mouths(t.kids[0]) - t.kids.slice(1).filter((x) => x.k !== UNIT).length;
  if (t.k === COMPOSE) return t.kids.reduce((n, x) => n + mouths(x) - 1, 1);
  if (t.k === BRACKET && t.kids.length === 1) return mouths(t.kids[0].kids[0]);
  return ARITY[spell(t, 0)] ?? 1;
};
function spell(t, d, tight = false) {
  const wrap = (s) => (!tight ? s : tight === PRODUCT && t.k === CALL && poured(t.kids[t.kids.length - 1]) && !restful(t.kids[0]) && mouths(t.kids[0]) - t.kids.length === -1 ? `[${s}]~` : shuts && t.k === CALL ? `[1 & ${s}]` : `[${s}]`);
  const rows = (kids, e) => kids.map((r) => tabs(e) + spell(r, e)).join("\n");
  switch (t.k) {
    case ROW: return spell(t.kids[0], d);
    case PRODUCT: return wrap(t.kids.map((x) => (x.k === ANY ? spell(x, d) : shuts && [NAME, BRACKET, SHORT, COMPOSE].includes(x.k) ? `[1 & ${spell(x, d, true)}]` : spell(x, d, PRODUCT))).join(" "));
    // 既定値で閉じうる `[f x]` の後ろに関数を書くと、そこで閉じてしまう。関数を先に並べて、受けた値を後ろに置く。始めから値を受けている関数（括りの物）は、何もしない関数の後ろに置けば、次の関数の前で閉じない。
    case COMPOSE: if (shuts && t.kids[0].k === SHORT && !t.kids[0].kids.some((x) => x.k === UNIT)) {
      const [f, ...args] = t.kids[0].kids;
      return wrap((f.k === BRACKET ? "[x ? x] " : "") + [f, ...t.kids.slice(1), ...args].map((x) => spell(x, d, true)).join(" "));
    }
    // 下へ
    case CALL: case SHORT: case ANY: return wrap(t.kids.map((x) => spell(x, d, true)).join(" "));
    case STREAM: case WHICH: throw new Error("断る形の節です");
    case BRACKET: case NORM: case ABS: {
      const [l, r] = t.k === BRACKET ? ["[", "]"] : t.k === NORM ? ["||", "||"] : ["|", "|"];
      return t.kids.length > 1 || (t.kids.length && t.kids[0].kids[0].k === DEFINE) ? `${l}\n${rows(t.kids, d + 1)}\n${tabs(d)}${r}` : `${l}${t.kids.map((r) => spell(r, d)).join("")}${r}`;
    }
    case INDENT: {
      const [r] = t.kids;
      // 仮引数のブロックは2段、`?` の行は1段、本体のブロックは2段。
      if (r.kids[0].k === LAMBDA && r.kids[0].kids[0].k === INDENT) {
        const [l, body] = r.kids[0].kids;
        return `\n${asMouths(() => rows(l.kids, d + 2))}\n${tabs(d + 1)}? ${spell(body, d + 1)}`;
      }
      return `\n${rows(t.kids, d + 1)}`;
    }
    case TERM: return t.kids.map((x) => spell(x, d, true)).join("");
    case HOLE: return "";
    case LAMBDA: {
      const [l, r] = t.kids;
      const params = asMouths(() => (l.k === PRODUCT ? l.kids.map((x) => spell(x, d)).join(" ") : spell(l, d)));
      return wrap(`${params} ? ${spell(r, d)}`);
    }
    default:
      if (!t.kids.length) return t.text;
      return wrap(`${spell(t.kids[0], d)} ${t.text} ${spell(t.kids[1], d)}`.trim());
  }
}
const respell = (rows, source) => ((shuts = /\n\t\t\S+ : .*(\n\t\t.*)*\n\t\?/.test(source)), `${rows.map((r) => spell(r, 0)).join("\n\n")}\n`);

// ---------------------------------------------------------------- JS の木
/**
 * 行の木を、{ 関数の並び, 実引数の並び } か、字面か、構築の並びにして比べる。合成して当てた物は、関数を流れる順に、実引数を来た順に並べる。
 * 括りの中は、綴りだけを比べる（JS は、括りを1つの項として持つ）。
 * 2つ以上の値を口へ渡す行は比べない（resolve.js は alpha1 のまま、並びを繋いで口を前から埋める。compiler は、器1つを口1つで受ける）。
 */
const bare = (w) => {
  // JS は、同じ名前の前の方の定義を `x'1`、作った口を `l'1` と書く（tables.js）。
  const s = w.replace(/\b[lr]'\d+|gap_\d+/g, "gap").replace(/(?<=\S)'\d+/g, "").replace(/[\s[\](){}·]/g, "");
  return s === "id" ? "_" : s;
};
/** 節の綴り。中置は、JS と同じに演算子を先に書く。 */
const lettered = (t) => (t.k > PRODUCT - 13 && t.k < VOID && t.k !== PRODUCT ? t.text + t.kids.map(lettered).join("") : t.text);
function called(fns, args) {
  // 最初の実引数が、括りの無い適用なら、合成して来た物。
  if (args[0]?.f) return called([...args[0].f, ...fns], [...args[0].a, ...args.slice(1)]);
  const f = fns.filter((x) => x !== "_");
  const a = [...args];
  while (a.length && a[a.length - 1] === "_") a.pop();
  if (!f.length) return a.length ? rowed(a) : "_";
  return !a.length && f.length === 1 ? f[0] : { f, a };
}
/** 恒等射に当てた並びは、並びそのもの。 */
const rowed = (xs) => {
  const row = xs.flatMap((x) => x.row ?? [x]).filter((x) => x !== "_");
  return row.length === 1 ? row[0] : { row };
};
function ofSign(t) {
  if (t.k === PRODUCT) return rowed(t.kids.map(ofSign));
  if (t.k === COMPOSE) return joined(t.kids.map(ofSign), []);
  if (t.k === ANY) throw new Unknown();
  if (t.k !== CALL && t.k !== SHORT) return bare(lettered(t));
  const [f, ...args] = t.kids;
  return joined([ofSign(f)], args.map(ofSign));
}
const joined = (xs, args) => called(xs.flatMap((x) => x.f ?? [x]), [...xs.flatMap((x) => x.a ?? []), ...args]);
function ofJs(t) {
  switch (t.t) {
    case "leaf": case "raw":
      if (t.kind?.k === "U") throw new Unknown();
      return t.view.v === "atom" ? bare(t.view.text) : bare(show(t));
    case "unit": return ofJs(t.inner);
    case "construct": return rowed(t.items.map(ofJs));
    case "compose": return joined(t.items.map(ofJs), []);
    case "apply": {
      const args = t.arg.t === "construct" ? t.arg.items : [t.arg];
      if (args.some((x) => x.kind?.shape && x.kind.shape.s !== "scalar")) throw new Unknown();
      return joined([ofJs(t.head)], args.map(ofJs));
    }
    case "hole": {
      const seat = (x) => (typeof x === "string" ? (/^\$p\d+~?$/.test(x) ? "_" : x) : { f: x.f, a: x.a.map(seat) });
      const { f, a } = seat(ofJs(t.body));
      return called(f, a);
    }
    default: throw new Unknown();
  }
}
class Unknown extends Error {}
/** 終わりの行の、穴を残した ho を add に替える（resolve.js は、ho が並びの残りを全部受けると読む）。 */
const holed = (s) => s.replace(/(?<![\w`])ho(?!\w)(?=[^\n]*$)/g, "add");
/** 終わりの行の、値から始まる括りと並びの名前を、1つの値に替える（resolve.js は、並びを繋いで口を前から埋める）。 */
const single = (s) => {
  const t = s.replace(/(\[(\d|w|xs)[^[\]]*\]|(?<![\w`])xs(?![\w~]))(?=[^\n]*$)/g, "1");
  return t === s ? s : single(t);
};

/** 終わりの行の木を比べる。比べない物は undefined、合えば null、合わなければ理由。 */
function likeJs(source, rows, no) {
  let trees;
  try {
    ({ trees } = resolve(source, { typed: true }));
  } catch (e) {
    if (!e.reason) throw e;
    if (no) return /^coproduct-/.test(e.reason) ? null : `JS は ${e.reason}`;
    return { no: e.reason };
  }
  const tree = trees[trees.length - 1];
  if (kindOf(tree) === "未知") return undefined;
  if (no) return `JS は通る ${show(tree)}`;
  try {
    const [a, b] = [ofSign(rows[rows.length - 1].kids[0]), ofJs(tree)].map((x) => JSON.stringify(x));
    return a === b ? null : `Sign ${a} JS ${b}`;
  } catch (e) {
    if (e instanceof Unknown) return undefined;
    throw e;
  }
}

// ---------------------------------------------------------------- compiler の答え
/** コンパイルした命令と、断りの言い分。行番号（注釈と、知らせの「N 行目」）は、綴り直すと変わるので消す。 */
function built(source) {
  try {
    const { asm } = compile(source, target, { layer: 0 });
    const bare = asm.replace(/^\s*(#|\/\/).*$/gm, "").replace(/\.byte ([\d, ]+)/g, (_, b) => JSON.stringify(plain(Buffer.from(b.split(",").map(Number)).toString("utf8"))));
    return { asm, bare };
  } catch (e) {
    if (!e.message || /is not a function|Cannot read/.test(e.message)) throw e;
    return { no: e.message };
  }
}
const plain = (s) => s.replace(/\d+ 行目/g, "行目");
/** `[x]` は x と同じ物。段の違う道を1つの型に合わせると、点が `[5]` と出る（関数を呼ぶ所へ開くかで変わる）。 */
const flat = (s) => {
  const t = s.replace(/\[([^\s[\]]+)\]/g, "$1");
  return t === s ? s : flat(t);
};
/** 閉じていない関数で終わる行か（手で書いた答えは、終わりに `…` を付ける）。 */
const opened = (t) => (t.k === DEFINE ? opened(t.kids[1]) : t.k === SHORT || t.k === COMPOSE);
/** 木の中の、閉じた適用。 */
const calls = (t) => [...t.kids.flatMap(calls), ...(t.k === CALL ? [t] : [])];
/** 元のソースと綴り直したソースの組が、同じ答えを出すか。命令が同じなら走らせない。答えは、合わない理由（合えば null）の並び。 */
function agree(pairs, tally, rows) {
  const made = pairs.map(([a, b]) => [built(a), built(b)]);
  const out = made.map(([a, b]) => (a.no !== undefined || b.no !== undefined ? (a.no !== undefined ? (tally(`compiler が断る`), null) : `断り ${a.no ?? ""} ‖ ${b.no ?? ""}`) : a.bare === b.bare ? null : undefined));
  // 解いて括った物を見て、読む段が「中身に関数か種類の未知な物が見える」と断る事がある（§6.2 の G7）。元のソースは通るので、比べない。
  made.forEach(([a, b], i) => a.no === undefined && /種類の未知な物が見え|関数が見える器を撒いて/.test(b.no ?? "") && ((out[i] = null), tally("綴り直した方が断られる")));
  const left = out.flatMap((x, i) => (x === undefined ? [i] : []));
  const ran = runAll(left.flatMap((i) => made[i].map((x) => x.asm)), target, 20);
  left.forEach((i, j) => {
    const [a, b] = [ran[2 * j], ran[2 * j + 1]].map((r) => JSON.stringify([r.out, plain(r.err), r.code]));
    out[i] = a === b ? null : flat(a) === flat(b) ? (tally("`[x]` と x だけ違う"), null) : `${a} ‖ ${b}`;
  });
  // 値の口や並びに来た `!_` は、走る時に消える（alpha1/docs/value_spec.md の V3）。途中の適用が `!_` なら、解いた木の形は変わる。
  const odd = made.flatMap(([a], i) => (a.no === undefined && out[i] !== null && rows[i] ? [i] : []));
  const parts = odd.flatMap((i) => calls(rows[i]).map((t) => ({ i, asm: built(pairs[i][0].replace(/[^\n]*\n$/, "") + spell(t, 0) + "\n").asm }))).filter((x) => x.asm);
  runAll(parts.map((x) => x.asm), target, 20).forEach((r, j) => {
    const { i } = parts[j];
    if (r.out === "!_\n" && out[i] !== null) (out[i] = null), tally("途中の適用が `!_`");
  });
  return { out, same: out.length - left.length };
}

// ---------------------------------------------------------------- 突き合わせ
function check(name, sources, { batch = size, js = false, wants = null, values = false } = {}) {
  const kinds = {};
  const tally = (w) => (kinds[w] = (kinds[w] || 0) + 1);
  const bad = [];
  let good = 0;
  const pairs = [];
  for (const { source, got, stopped } of runSources(sources, { before, ask: (s) => "solution (preprocess " + s + ")\nblamed (preprocess " + s + ")\n[~#next~]".replaceAll("~", String.fromCharCode(96)), ends: "#next\n", batch, target })) {
    if (stopped) {
      bad.push({ source, got: stopped });
      continue;
    }
    const [made, no] = got.split("\n");
    if (made === "!_") {
      good++, tally("前の段が断る");
      continue;
    }
    try {
      const rows = nodes(made.split(" ").map(Number), preprocessWithLines(source).text);
      const reason = no === "!_" ? null : no;
      const want = wants?.get(source);
      const last = reason ? reason.replace(/^\d+ /, "") : respell(rows.slice(-1), source).trimEnd() + (opened(rows.at(-1).kids[0]) ? "…" : "");
      if (want !== undefined && want !== last) bad.push({ source, want, got: last });
      const like = js ? likeJs(source, rows, reason) : undefined;
      if (like?.no) tally("JS だけが断る " + like.no), process.argv.includes("--more") && console.log("  JS だけが断る", like.no, source.replace(DEFS, ""));
      else if (like) bad.push({ source, got: like });
      else if (like === null) tally(reason ? "JS も断る" : "JS と同じ木");
      if (typeof like === "string") continue;
      if (!reason) pairs.push({ source, back: respell(rows, source), row: rows.at(-1) });
      else if (built(source + "\n").no) good++, tally(reason.replace(/^\d+ /, ""));
      else if (/stream-arity/.test(reason) && [holed(source), single(holed(source))].some((s) => built(s + "\n").no)) good++, tally("並びを1つの値にすれば、compiler も断る");
      else if (/(?<![\w`])(df|dg|ea|dp|dc|di)(?!\w)[^\n]*$/.test(source)) good++, tally("既定値のある関数は、JS が種類を決めずに通す");
      else bad.push({ source, want: "通る", got: reason });
    } catch (e) {
      bad.push({ source, got: e.message + " " + made });
    }
  }
  const { out, same } = agree(pairs.map((r) => [r.source + "\n", r.back]), tally, pairs.map((r) => (values ? null : r.row)));
  pairs.forEach((r, i) => (out[i] === null ? good++ : bad.push({ source: r.source, want: r.back, got: out[i] })));
  kinds["綴り直して同じ命令"] = same;
  kinds["綴り直して走らせた"] = pairs.length - same;
  return report(name, good, bad.map((b) => ({ ...b, source: b.source.replace(DEFS + DEFAULTS, "").replace(FREE + FREE_DEFAULTS, "").replace(DEFS, "").replace(FREE, "") })), kinds);
}

// ---------------------------------------------------------------- 手で選んだ行と、その答え
const DEFS = `inc : x ? x + 1
dbl : x ? x * 2
add : x y ? x + y * 2
xs : 1 2 3
w : 5
hd : [x ~xs] ? x
put : a [x ~xs] ? a * 3 + x
thr : x y z ? x * 100 + y * 10 + z
cp : inc dbl
al : thr
pt : thr 1
ho : thr _ 2
fd : [-]
id : _
p : [
	f : add
	k : 7
]

`;
const DEFAULTS = `df :
		x
		y : 3
	? x * 10 + y

dg :
		x
		y : 3
		z : 4
	? x * 100 + y * 10 + z

ea :
		x : 1
		y : 2
	? x * 10 + y

dp : df 5
dc : df add
di : inc df

`;

/** 最後の行を綴り直した物。断る形は理由。どれも、決まり（coproduct_resolver.md）から手で書いた。 */
const HAND = [
  // 口が埋まれば適用が閉じ、後ろの値は並ぶ。関数の後ろの関数は、左から流れる合成。
  ["add 1 2", "add 1 2"], ["inc 1 2", "[inc 1] 2"], ["1 inc 2", "1 [inc 2]"], ["1 inc", "1 inc"], ["add 1", "add 1…"], ["add inc", "add inc…"],
  ["add inc 1 2", "inc [add 1 2]"], ["inc add 1 2", "add [inc 1] 2"], ["thr 1 inc 2 3 4", "[inc [thr 1 2 3]] 4"], ["add add 1 2 3", "add [add 1 2] 3"], ["add add 1 2", "add [add 1 2]…"],
  ["cp 5", "cp 5"], ["cp add 5 6", "add [cp 5] 6"], ["[inc dbl] 7", "[inc dbl] 7"], ["[inc 1] 2", "[inc 1] 2"], ["pt 2 3 4", "[pt 2 3] 4"],
  // 前置の ~ は段 10 なので、行の残りを丸ごと取る。段 9 の , からは外。
  ["~xs 3", "~[xs 3]"], ["1 ~xs 3", "1 ~[xs 3]"], ["add 1 ~xs inc 3", "add 1 ~[xs [inc 3]]"], ["~xs", "~xs"], ["~xs ' 0", "~[xs ' 0]"], ["1 ~~xs 3", "1 ~[~[xs 3]]"], ["~xs , 3", "~xs , 3"], ["~1 < 2", "~[1 < 2]"], ["xs~ ~xs 1", "xs~ ~[xs 1]"], ["~(xs~) 1", "~[[xs~] 1]"], ["1 ~(xs ' 0~) 2", "1 ~[[xs ' 0~] 2]"],
  // 最後の口が並びの残りを受ける関数と、点なし。
  ["put 1 2 inc 3", "inc [put 1 2 3]"], ["1 put 2 3 4", "1 [put 2 3 4]"], ["put inc hd 1 2 3", "hd [inc [put 1 2 3]]"], ["[+] 1 2 3", "[+] 1 2 3"], ["[/] 1 2 3", "[/] 1 2 3"],
  ["[* 2,] 1 2 inc", "inc [[* 2 ,] 1 2]"], ["[+ 1] 2 3", "[[+ 1] 2] 3"], ["[< 3,] 1 dbl 2", "dbl [[< 3 ,] 1 2]"], ["[!=] 1 2 inc 3", "[[!=] 1 2] [inc 3]"],
  ["[-_] 1 2 inc", "inc [[-_] 1 2]"], ["[-_ ,] 1 2 inc", "inc [[-_ ,] 1 2]"], ["||_|| 5 6 inc", "inc [||_|| 5 6]"], ["1 |_| 5", "1 [|_| 5]"],
  // 撒いた流れ。残りの口が1つなら頭を当て、2つなら左から畳む。
  ["inc xs~ 5", "[inc xs~]~ 5"], ["add xs~", "add xs~"], ["add inc xs~", "[add inc] xs~"], ["add 1 xs~", "add 1 xs~"], ["put 1 xs~ 2", "put 1 xs~ 2"], ["hd xs~", "hd xs~"], ["1 xs~ 2", "1 xs~ 2"],
  ["thr xs~", "coproduct-stream-arity"], ["add add xs~", "coproduct-stream-arity"], ["1 thr xs~ 2", "coproduct-stream-arity"],
  // _。口の決まった関数の口なら穴で、ほかの口が埋まってから埋まる。口が1つなら恒等射。
  ["thr 1 _ 3 4", "thr 1 4 3"], ["add _ 5", "add _ 5…"], ["[add _ 5] 6", "[add _ 5] 6"], ["ho 1 3", "ho 1 3"], ["_ 1 2", "[_ 1] 2"], ["inc _ 5", "inc 5"], ["inc _ hd 5", "hd [inc 5]"], ["thr _ _ 5 1 2", "thr 1 2 5"], ["add _ inc", "coproduct-unknown-kind"], ["put 1 _ 2", "coproduct-unknown-kind"], ["[inc hd] 1 _ 2", "coproduct-unknown-kind"], ["[+] 1 _ 2", "coproduct-unknown-kind"],
  // どこにも無い名前は、並びから消える。
  ["nope 1 2", "1 2"], ["add nope 1 2", "add 1 2"], ["add 1 nope", "add 1…"], ["ad 1 2", "1 2"], ["put 1 2 nope 3", "put 1 2 3"],
  // 器から取る物。切り出しは値。
  ["p ' f 1 2", "[p ' f] 1 2"], ["p ' k 1", "[p ' k] 1"], ["inc p ' k 1", "[inc [p ' k]] 1"], ["xs ' [1 ~ 2] 3", "[xs ' [1 ~ 2]] 3"], ["inc xs ' 1~ 3", "[inc [xs ' 1~]] 3"],
  // 呼ぶ時に決まる並び。
  ["g : q ? @q inc 2", "g : q ? @q inc 2"], ["g : q ? add 1 @q 2", "g : q ? [add 1] @q 2"], ["g : q ? inc 1 @q 2", "g : q ? [inc 1] @q 2"], ["g : q ? put 1 @q 2", "g : q ? [put 1] @q 2"], ["g : q ? put 1 2 @q", "g : q ? [put 1] 2 @q"], ["g : q ? inc hd 1 @q", "g : q ? hd [inc 1] @q"], ["g : q ? [inc hd] 1 2 @q 6", "g : q ? [inc hd] 1 2 @q 6"], ["g : q ? thr 1 [inc hd] 2 3 @q 6", "g : q ? [inc hd] [thr 1 2 3] @q 6"], ["[inc | dbl] 5 inc 2", "[inc | dbl] 5 inc 2"], ["[1 | 2] 5 inc 2", "[1 | 2] 5 [inc 2]"], ["g : [q] ? add 1 q 2", "g : [q] ? [add 1] q 2"],
  // ファイルの行の定義は、下の行からも引ける。括りの欄も、後ろの行の欄を引ける。
  ["a : [b _]\n\nb : add\n\na 1 inc 2", "inc [a 1 2]"], ["b : add\n\na : [b _]\n\na 1 inc 2", "inc [a 1 2]"], ["a : [\n\tk : b\n]\n\nb : add\n\nput 1 a", "put 1 a"], ["a : [\n\tb : 1\n\tc : b\n]\n\nb : add\n\nput 1 a", "put 1 a"], ["a : [\n\tc : b\n\tb : 1\n]\n\nput 1 a", "put 1 a"], ["a : x ? b x 1\n\nb : add\n\ninc a 1 2", "[a [inc 1]] 2"], ["a : p ' b\n\nb : add\n\nadd 1 a 2", "[add 1] a 2"],
  // 同じ名前の2つ目の定義からは、新しい表。上の行と、2つ目の定義の右辺は、前の定義を見る（tables.sn）。
  ["g : add\n\ng : inc\n\ng 1 2", "[g 1] 2"], ["g : add\n\nh : [g _ 5]\n\ng : inc\n\nh 1 2", "[h 1] 2"], ["g : add\n\nh : x y ? g x y inc\n\ng : inc\n\ng : x y ? g x y\n\ng 1 2", "g 1 2"],
  ["inc : add\n\ninc 1 2", "inc 1 2"], ["r : [\n\tadd : inc\n\ta : add 1 2\n\tadd : add 7\n]\nr ' add 2 3", "[r ' add] 2 3"],
  // 演算子の定義。付け直した演算子を通る所は、呼び出しになる。結合の強さは、演算子表のまま。
  ["[+] : a b ? a * b\n\ninc 2 + 3 * 4", "inc [[+] 2 [3 * 4]]"], ["[+] : a b ? a * b\n\n[+] 1 2 3", "[+] [1 2 3]~"], ["[+] : a b ? a * b\n\nthr 1 2 3 + 4", "thr 1 2 [[+] 3 4]"], ["[+] : a b ? a * b\n\nt : w h ? w + h\n\ninc t 2 3", "t [inc 2] 3"],
  // 仮引数の名前は、外の関数を隠す値。
  ["g : inc ? add 1 inc 2", "g : inc ? [add 1 inc] 2"], ["g : inc ? inc 1", "g : inc ? inc 1"], ["g : x ? add x inc 2", "g : x ? inc [add x 2]"],
  // 欄は、括りの中の全部の行から見える。
  ["r : [\n\tadd : inc\n\ta : add 1 inc 2\n]", "r : [\n\tadd : inc\n\ta : [add 1] [inc 2]\n]"], ["r : [\n\ta : add 1 inc 2\n\tadd : inc\n]", "r : [\n\ta : [add 1] [inc 2]\n\tadd : inc\n]"],
  ["r : [\n\ta : x ? add 1 inc 2\n\tadd : inc\n]", "r : [\n\ta : x ? [add 1] [inc 2]\n\tadd : inc\n]"], ["r : [\n\tm : add\n\tn : m 1\n]\nr ' n 2 3", "[[r ' n] 2] 3"],
  // 撒いた構造体の欄は、裸の名前では見えない。引いて使う。
  ["q : [\n\tp~\n\tc : p ' f 1 inc 2\n]", "q : [\n\tp~\n\tc : inc [[p ' f] 1 2]\n]"], ["q : [\n\tp~\n\tc : f 1 inc 2\n]", "q : [\n\tp~\n\tc : 1 [inc 2]\n]"], ["q : [\n\tp~\n\tk : inc\n]\nq ' k 2 3", "[[q ' k] 2] 3"],
  // 名前だけの行は、外に在る名前なら、その名前の欄。
  ["r : [\n\tadd\n\tk : 1\n]\nr ' add 1 inc 2", "inc [[r ' add] 1 2]"], ["r : [\n\tadd\n\tk : 1\n]", "r : [\n\tadd : add\n\tk : 1\n]"],
  ["f : inc\nq : [\n\tp~\n\tc : f 1 inc 2\n]", "q : [\n\tp~\n\tc : [f 1] [inc 2]\n]"],
].map(([row, want]) => [DEFS + row, want]);
/** 既定値のある関数。並びの終わりと、次の関数の前で閉じる。括りの中と定義の右辺では、開いたまま。閉じた物は `[1 & c]` と綴る。 */
const HAND2 = [
  ["df 5", "df 5"], ["df 5 7", "df 5 7"], ["df 5 7 8", "[1 & df 5 7] 8"], ["df 5 inc 3", "[1 & df 5] [1 & inc 3]"], ["df inc 5", "inc [1 & df 5]"], ["df add 1 2", "add [1 & df 1 2]…"], ["add df 1 2", "df [1 & add 1 2]"],
  ["[df 5] 7", "[df 5] 7"], ["g : df 5", "g : df 5…"], ["ea inc 3", "inc [1 & ea 3]"], ["[df _ 5] inc 3", "inc [1 & [df _ 5] 3]"], ["kb :\n\t\tx : 1\n\t\t[y ~ys]\n\t? x + y\n\nkb 5 inc 3", "inc [1 & kb 5 3]"], ["dp 7", "dp 7"], ["dp inc 7", "[1 & dp] [1 & inc 7]"], ["df add 4 inc 3", "inc 3"], ["[df add 4 inc] 3", "[inc] 3"], ["1 df add 4 inc 3", "1 [1 & inc 3]"], ["dg 1 2 inc 3", "[1 & dg 1 2] [1 & inc 3]"], ["dg 1 2 3 4", "[1 & dg 1 2 3] 4"], ["df xs~", "coproduct-stream-arity"], ["df 5 _", "df 5 _…"], ["[df 5 _] 7", "[df 5 _] 7"],
].map(([row, want]) => [DEFS + DEFAULTS + row, want]);
/** Sign で書いた道具そのもの。解いて綴り直した物から、同じ命令が出る。 */
const ASKS = [["lexer", "preprocess `a+b  c`"], ["parser", "parse (preprocess `a+b  c`)"], ["tree", "arrange (preprocess `a+b  c`)"], ["tables", "tabled `a+b  c` (arrange (preprocess `a+b  c`))"], ["coproduct", "blamed `a+b  c`"]];
const TOOLS = ASKS.map(([name, ask], i) => `${i === 4 ? before : ASKS.slice(0, i + 1).map(([f]) => read(`alpha2/sign/${f}.sn`)).join("\n")}\n${ask}\n`);

/** 数を計算せず、受けた物を印を付けて並べるだけの定義。答えに適用の形がそのまま出て、途中に `!_` が出ない。 */
const FREE = DEFS.replace("x + 1", "[91 x]").replace("x * 2\n", "[92 x]\n").replace("x + y * 2", "[93 x y]").replace("[x ~xs] ? x\n", "[x ~xs] ? [97 x]\n").replace("a * 3 + x", "[95 a x xs]").replace("x * 100 + y * 10 + z", "[94 x y z]").replace("fd : [-]", "fd : [~xs] ? [96 xs~]");
const FREE_DEFAULTS = DEFAULTS.replace("? x * 10 + y\n\ndg", "? [81 x y]\n\ndg").replace("x * 100 + y * 10 + z", "[82 x y z]").replace("? x * 10 + y\n\ndp", "? [83 x y]\n\ndp");
const FREE_POINTS = ["[inc,]", "[dbl]"];

// ---------------------------------------------------------------- 乱数の並び
/** 並びの項。d は括りの深さ。 */
function rowOf(rnd, atoms, d, points = ["[+ 1]", "[3 *]", "[+]", "[-]", "[* 2,]", "[inc,]"]) {
  const pick = (xs) => xs[rnd(xs.length)];
  const item = () => {
    if (d > 0 && rnd(6) === 0) return "[" + rowOf(rnd, atoms, d - 1, points) + "]";
    if (d > 0 && rnd(24) === 0) return pick(points);
    return pick(atoms);
  };
  return Array.from({ length: 1 + rnd(6) }, item).join(" ");
}
const FUNCTIONS = ["inc", "dbl", "add", "add", "hd", "put", "thr", "cp", "al", "pt", "ho", "fd", "id"];
const VALUES = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "w", "xs", "nope"];
/**
 * JS の木と比べる並び。形が違っても同じ物になる所は、除いてある：どこにも無い名前（JS は、解なしの項として木に残す）、
 * 穴を残して閉じた関数（ho。JS は、並びの残りを全部受ける λ にする）、関数の後ろの恒等射（JS は、並びの残りを全部通す段として残す）。
 */
function plainRows(rnd, count) {
  const pick = (xs) => xs[rnd(xs.length)];
  const one = () => pick(["1", "2", "3", "4", "5", "6", "7", "8", "9", "w"]);
  const f = () => pick([...FUNCTIONS.filter((x) => x !== "ho" && x !== "id"), "[+ 1]", "[3 *]", "[+]", "[-]", "[* 2,]", "[inc,]", "p ' f"]);
  const group = () => `[${[f(), ...Array.from({ length: rnd(4) }, () => pick([f, f, one, one, () => "_"])())].join(" ")}]`;
  const item = () => pick([f, f, f, one, one, one, one, group, () => pick(["xs~", "p ' k"])])();
  const row = () => pick(["", "", "", "_ ", "id "]) + Array.from({ length: 1 + rnd(6) }, item).join(" ");
  return [...new Set(Array.from({ length: count }, row))].map((r) => DEFS + r);
}
function randomRows(rnd, count, more = [], defs = DEFS, points = undefined) {
  const atoms = [...FUNCTIONS, ...more, ...VALUES, ...VALUES, ...more, "xs~", ...(more.length ? ["_"] : [])];
  return [...new Set(Array.from({ length: count }, () => rowOf(rnd, atoms, 2, points)))].map((r) => defs + r);
}
/** 並びを、関数の本体・枝・欄・渡した関数の中に置いたプログラム。 */
/** 互いを使う定義を、並べ替えた物。下の行の定義も引けるので、どの順でも同じ木になる。 */
function shuffled(rnd) {
  const any = (xs) => xs[Math.floor(rnd() * xs.length)];
  const rows = [1, 2, 3, 4].map((i) => {
    const n = i === 4 ? any(["add", "inc", "thr"]) : `h${i + 1 + Math.floor(rnd() * (4 - i))}`;
    return `h${i} : ${any([n, n, `${n} dbl`, `[${n} _ 6]`, `${n} 7`, `x ? ${n} x`, `x y ? ${n} x y`, `[\n\tk : ${n}\n]`])}`;
  });
  for (let i = 3; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [rows[i], rows[j]] = [rows[j], rows[i]]; }
  return FREE + [...rows, "h1 1 inc 2 3", "h2 1 inc 2 3", "h3 1 2 inc 3"].join("\n");
}
function randomPrograms(rnd, count) {
  const inside = (names) => rowOf(rnd, [...FUNCTIONS, ...VALUES, ...VALUES, ...names, ...names, ...names, ...names, "(p ' f)", "(p ' k)"], 1, ["[inc,]"]);
  return Array.from({ length: count }, () => {
    const [a, b, c, d, e, f, g] = [["a", "b"], ["a", "b"], ["a"], ["@q", "a"], ["@q", "a"], ["r"], ["inc"]].map(inside);
    return FREE + [
      "f1 : a b ? " + a,
      "f2 : a b ?\n\ta > 3 : " + b + "\n\tb > 3 :\n\t\ta > 1 : " + a + "\n\t\t" + c + "\n\t" + b + "\n",
      "f3 : q a ? " + d, "f4 : q a ? [" + e + "] a",
      "r : [\n\ta : " + c.replace(/\ba\b/g, "4") + "\n\tb : dbl\n\tadd : inc\n\tc : add a 3\n]",
      "f5 : inc a ? inc a dbl",
      "f1 4 5", "f1 1 2", "f2 4 2", "f2 2 5", "f2 1 1", "f3 $inc 5", "f3 $add 5", "f4 $thr 5", "f5 1 2", "r ' c", "r ' b 5 6", f.replace(/\br\b/g, "(r ' add)"), g,
    ].join("\n");
  });
}

const CHECKS = [
  () => check("手で選んだ行", [...HAND, ...HAND2].map(([r]) => r), { wants: new Map([...HAND, ...HAND2]) }),
  () => check("compiler の試験のソース", COMPILER),
  () => check("JS と比べる乱数の並び（種 " + seed + "）", plainRows(dice(seed), count), { js: true }),
  () => check("乱数の並び（種 " + seed + "）", randomRows(dice(seed + 250), count)),
  () => check("答えに形の出る乱数の並び（種 " + seed + "）", randomRows(dice(seed + 750), count, [], FREE, FREE_POINTS), { values: true }),
  () => check("既定値のある乱数の並び（種 " + seed + "）", randomRows(dice(seed + 500), Math.ceil(count / 3), ["df", "dg", "ea", "dp", "dc", "di", "df", "dp"], FREE + FREE_DEFAULTS, FREE_POINTS), { values: true }),
  () => check("乱数のプログラム（種 " + seed + "）", randomPrograms(dice(seed + 1000), Math.ceil(count / 10)), { values: true }),
  () => check("定義を並べ替えたプログラム（種 " + seed + "）", Array.from({ length: Math.ceil(count / 5) }, (_, i) => shuffled(dice(seed * 1000 + i))), { values: true }),
  () => check("Sign で書いた道具", TOOLS, { batch: 1 }),
];
const only = Number(option("--only", 0));
process.exit(CHECKS.filter((_, i) => !only || i + 1 === only).reduce((bad, run) => bad + run(), 0) ? 1 : 0);
