/**
 * 名前の表：読んだ行の木から、どの名前がどの定義を指すかを決めて、定義1つに名前を1つずつ付ける（利用者 2027-01-01）。
 *
 * 決まりは3つだけ。
 *
 * - **中は新しい方、外はいつもの方**。名前は書いた順でなくブロックで決まる。括りやブロックの中に書いた定義は、その中の全部の行から見え、外へは出ない。
 * - **右辺は外側の名前を見る**。`x : x + 1` の右の x は、外の x（同じブロックの上の行の x も外）。外に無ければ自分で、これが再帰になる。
 * - **上書きではなく、新しく定義する**。同じブロックの2つ目の定義からは新しい表で、上の行は前の定義を見続ける。上に定義が無い名前は、下の定義を見る。
 *
 * 演算子も名前で、`[+] : a b ? …` が定義になる。結合の強さは演算子表のまま。中の `a + b` は `[+] a b`、`[+] 1 2 3` は畳み込み、`[+ 2]` は `[l ? [+] l 2]` になる。
 * 右辺に書いた `+` は外側の、いつもの `+`。
 *
 * 2行以上の括りやブロックに書いた、名前だけの行 `a` は、外に a が在れば `a : a`（利用者 2026-11-29「仮引数名と同じキー名を取る場合、:以下は省略可能」、2027-01-02）。
 * ここで開くので、後ろの段が見るのは、書いた `a : a` と同じ木になる。
 *
 * 後ろの段は、1つのブロックの名前1つに、定義1つとして読む。同じ名前が2つ以上在れば、終わりの定義が書いた名前のままで、前の方は `x'1` のような、ソースには
 * 書けない名前になる（keyOf が、書いた名前に戻す）。
 */

/** 定義の名前 → 書いた名前（構造体の鍵）。 */
export const keyOf = (name) => name.replace(/'\d+$/, "");
/** 演算子の定義の名前か。構造体の欄にはならず、外から引けない。 */
export const isOperatorName = (name) => name[0] === "[";

const BRACKET = '"BRACKET_"';
// 文の形を作る演算子（定義・関数・積・出力・欄を引く演算・余積）は、付け直せない。
const SHAPES = new Set([":", "?", ",", "#", "'", "@", " ", "  "]);

const isSeq = (t) => !!t && t.type === "seq";
const bare = (t) => !!t && t.type === "atom" && !t.pre.length && !t.post.length;
const onlyTerm = (t) => (isSeq(t) && t.terms.length === 1 ? t.terms[0] : null);
const isBlock = (t) => ((x) => bare(x) && x.core.c === "indent")(onlyTerm(t));
const isColon = (t) => !!t && !isSeq(t) && t.sym === ":";
/** 括りの中が演算子1つだけの項（`[+]`）の、演算子の節。 */
const loneOperator = (t) => {
  if (!t || t.type !== "atom" || t.core.c !== "bracket" || t.core.rows.length !== 1) return null;
  const row = t.core.rows[0];
  const n = isSeq(row) ? onlyTerm(row) : row;
  return n && n.type !== "atom" && n.left === null && n.right === null && !SHAPES.has(n.sym) ? n : null;
};
/** 取り込みの項（`math@`・`` `math.sn`@ ``）か。 */
export const isImport = (t) => t.type === "atom" && t.post[0] === "@" && !t.pre.length && (t.core.c === "name" || (t.core.c === "lit" && /^`.+`$/.test(t.core.text)));
/** 渡した定義を、書いたブロックへ撒く行（`math@~`）か。 */
export const isImportRow = (row) => ((t) => !!t && isImport(t) && t.post.length === 2 && t.post[1] === "~")(onlyTerm(row));
/** `:` の左が名前1つか演算子1つなら、その名前。 */
export const definedName = (row) => {
  const t = isColon(row) ? onlyTerm(row.left) : null;
  if (!t || t.type !== "atom" || t.post.length || t.pre.length > 1 || !t.pre.every((p) => /^#+$/.test(p))) return null;
  if (t.core.c === "name") return t.core.name;
  const op = loneOperator(t);
  return op && `[${op.sym}]`;
};

/** 名前だけの行なら、その名前。 */
const aloneName = (row) => ((t) => (bare(t) && t.core.c === "name" ? t.core.name : null))(onlyTerm(row));

/** 前置 `#` の付いた定義（外へ渡す物）か。 */
export const marked = (row) => definedName(row) !== null && onlyTerm(row.left).pre.length > 0;

/**
 * 行の木 rows を読んで、書き直す所があれば語の並び words をその場で書き直す。
 * @param {object[]} rows 行の木
 * @param {any[][]} words 行ごとの語の並び（前段の物）
 * @param {{ spanOf: (term: object) => object, scopesOf: (op: object) => object[], lineOf: (row: object) => (number|undefined), newRow: (words: any[], line: number|undefined) => void }} how
 *   files.js がファイルをつなぐ時は、ほかに、取り込んだファイルのいちばん外の名前に付ける名前（keys）と、取り込みを読む関数（brought・fileOf・clash・strange）も持つ
 * @returns {{ changed: boolean, notices: Map<number, object[]>, gone: Set<object> }} notices は、いちばん外の行の番号 → 2つ目の定義の知らせ。gone は、読み終えて消す行
 */
export function bindTables(rows, words, { spanOf, scopesOf, lineOf, newRow, made = new Map(), keys = null, brought = () => null, clash, fileOf = null, strange = () => null }) {
  const renamed = new Map(); // 名前の項 → 付けた名前（定義の左と、それを引く所）
  const calls = new Map(); // 中置の節 → 呼ぶ演算子の名前
  const short = new Map(); // 名前だけの行 → [付けた名前, 右辺の名前]
  const gone = new Set(); // 取り込みの行と、先に取り込んだ名前に負けた定義
  const asFile = new Set(); // 構造体として読む取り込みの項
  const given = new Set(); // 前置 `#` の付いた定義の左。渡す先が決まったら、印は要らない
  const fresh = (name) => {
    made.set(name, (made.get(name) || 0) + 1);
    return `${name}'${made.get(name)}`;
  };
  const notices = new Map();
  let top = 0;

  // ---- 範囲。{parent, params} か {parent, defs, at, own}。at は今いる行、own はその行が定義なら名前。
  const find = (env, name) => {
    for (let s = env; s; s = s.parent) {
      if (s.params) {
        if (s.params.has(name)) return name;
        continue;
      }
      const ds = s.defs.get(name);
      if (!ds) continue;
      const above = ds.filter((d) => d.at < s.at).pop();
      if (above) return above.to;
      if (s.own !== name) return ds[0].to;
      const outer = find(s.parent, name);
      return outer ?? (isOperatorName(name) ? null : ds[0].to);
    }
    return null;
  };
  /** 取り込みの行が、渡された名前をブロックの名前に足す。先に在る名前が勝つ。 */
  const bring = (row, at, defs) => {
    const names = brought(row);
    if (!names) return;
    gone.add(row);
    for (const [name, to] of names) {
      const old = defs.get(name);
      if (!old) defs.set(name, [{ at, to, from: true }]);
      else if (old[0].to !== to) clash(name, lineOf(row));
    }
  };
  const block = (rs, parent, names) => {
    const defs = new Map();
    names.forEach((name, at) => {
      if (name === null) return bring(rs[at], at, defs);
      if (defs.has(name) && defs.get(name)[0].from) {
        gone.add(rs[at]);
        return clash(name, lineOf(rs[at]));
      }
      const last = names.lastIndexOf(name) === at;
      const to = !last ? fresh(name) : !parent && keys ? keys.get(name) : name;
      const t = isColon(rs[at]) ? onlyTerm(rs[at].left) : null;
      if (!t) short.set(rs[at], [to, name]);
      else {
        if (fileOf && !parent && t.pre.length) given.add(t);
        if (to !== name || t.core.c !== "name") renamed.set(t, to);
      }
      if (defs.has(name)) {
        const row = parent ? top : at;
        notices.set(row, [...(notices.get(row) || []), { name, line: lineOf(rs[at]) }]);
      }
      defs.set(name, [...(defs.get(name) || []), { at, to }]);
    });
    return { parent, defs, at: -1, own: null };
  };
  // vessel は、括りか字下げのブロック。そこでは、外に在る名前だけの行も定義になる。
  const visitRows = (rs, parent, vessel = false) => {
    const names = rs.map((r) => definedName(r) ?? (vessel && rs.length > 1 && aloneName(r) !== null && find(parent, aloneName(r)) !== null ? aloneName(r) : null));
    const env = block(rs, parent, names);
    rs.forEach((r, at) => {
      if (gone.has(r)) return;
      if (!parent) top = at;
      env.at = at;
      env.own = names[at];
      if (short.has(r)) short.get(r)[1] = find(env, env.own);
      else visit(env.own === null ? r : r.right, env);
    });
  };
  // 関数の本体と枝の値のブロックでは、`:` の行は枝で、左は条件。
  const visitBody = (t, env) => {
    if (!isBlock(t)) return visit(t, env);
    const defs = new Map();
    t.terms[0].core.rows.forEach((r, at) => bring(r, at, defs));
    if (defs.size) env = { parent: env, defs, at: Infinity, own: null };
    for (const r of t.terms[0].core.rows) {
      if (gone.has(r)) continue;
      if (isColon(r)) {
        visit(r.left, env);
        visitBody(r.right, env);
      } else visitBody(r, env);
    }
  };
  const visit = (t, env) => {
    if (!t) return;
    if (isSeq(t)) return t.terms.forEach((x) => visitTerm(x, env));
    if (t.sym === "?") {
      for (const part of scopesOf(t)) (part.body ? visitBody : visit)(part.tree, { parent: env, params: new Set(part.bound) });
      return;
    }
    note(t, env);
    if (definedName(t) === null) visit(t.left, env);
    visit(t.right, env);
  };
  const note = (n, env) => {
    const to = SHAPES.has(n.sym) ? null : find(env, `[${n.sym}]`);
    if (to !== null) calls.set(n, to);
  };
  const visitTerm = (t, env) => {
    if (!t) return;
    if (t.type === "infix") {
      note(t, env);
      // `'` の右と中置 `@` の左の裸の名前は鍵で、名前の表から引かない。
      if (!(t.sym === "@" && bare(t.left) && t.left.core.c === "name")) visitTerm(t.left, env);
      if (!(t.sym === "'" && bare(t.right) && t.right.core.c === "name")) visitTerm(t.right, env);
      return;
    }
    if (fileOf && isImport(t)) {
      asFile.add(t);
      renamed.set(t, fileOf(t));
    } else if (t.core.c === "name") {
      const to = find(env, t.core.name) ?? strange(t.core.name);
      if (to !== null && to !== t.core.name) renamed.set(t, to);
    } else if (t.core.rows) visitRows(t.core.rows, env, t.core.c === "bracket" || t.core.c === "indent");
  };
  visitRows(rows, null);
  if (!renamed.size && !calls.size && !gone.size && !given.size && !short.size) return { changed: false, notices, gone };

  // ---- 語の並びへ書き直す。
  let line;
  let hole = null;
  let holes = 0;
  const word = (name) => `<${name}>`;
  const bracket = (row) => (newRow(row, line), [BRACKET, [row]]);
  const isGap = (x) => x === null || (isSeq(x) && x.terms.length === 1 && x.terms[0] === null);
  /** 被演算子の欠けた演算子の木（`+ 2`・`| 5`）で、付け直した演算子を通る物か。 */
  const section = (n) => {
    let [gap, named] = [false, false];
    const go = (x) => {
      const y = isSeq(x) ? onlyTerm(x) : x;
      if (!y || y.type === "atom" || SHAPES.has(y.sym)) return;
      gap ||= isGap(y.left) || isGap(y.right);
      named ||= calls.has(y);
      go(y.left);
      go(y.right);
    };
    go(n);
    return gap && named;
  };
  const rewrite = (row, ws) => {
    if (gone.has(row)) return;
    const before = line;
    line = lineOf(row) ?? line;
    const out = short.has(row) ? short.get(row).flatMap((name, k) => [...(k ? [":"] : []), word(name)]) : tree(row);
    line = before;
    ws.splice(0, ws.length, ...out);
  };
  const side = (x, at) => {
    if (!isGap(x)) return x.type === "atom" || x.type === "infix" ? term(x) : tree(x);
    if (!hole) return [];
    hole[at] ??= `${at}'${++holes}`;
    return [word(hole[at])];
  };
  // 演算子の節。付け直した演算子なら、両側を1つずつ口に渡して呼ぶ。
  const node = (n) => {
    if (section(n) && !hole) {
      if (isGap(n.left) && isGap(n.right)) return [word(calls.get(n))];
      hole = {};
      const body = node(n);
      const params = ["l", "r"].flatMap((at) => (hole[at] ? [word(hole[at])] : []));
      hole = null;
      return [bracket([...params, "?", ...body])];
    }
    const [l, r] = [side(n.left, "l"), side(n.right, "r")];
    if (!calls.has(n)) return [...l, n.sym, ...r];
    const one = (ws) => (ws.length === 1 ? ws[0] : bracket(ws));
    return [bracket([word(calls.get(n)), one(l), one(r)])];
  };
  const tree = (t) => {
    if (!t) return [];
    if (!isSeq(t)) return SHAPES.has(t.sym) ? [...tree(t.left), t.sym, ...tree(t.right)] : node(t);
    const [head, ...rest] = t.terms;
    const op = rest.length && bare(head) ? loneOperator(head) : null;
    // `[+] 1 2 3` は畳み込み：2つの口を持つ関数へ、並びを撒いて渡すのと同じ。
    if (op && calls.has(op)) return [word(calls.get(op)), bracket(rest.flatMap(term)), "_~"];
    return t.terms.flatMap(term);
  };
  const term = (t) => {
    if (!t) return [];
    if (t.type === "infix") return SHAPES.has(t.sym) ? [...term(t.left), t.sym, ...term(t.right)] : node(t);
    const { words: ws, from, at, to } = spanOf(t);
    const op = loneOperator(t);
    const core = renamed.has(t) ? word(renamed.get(t)) : op && calls.has(op) ? word(calls.get(op)) : ws[at];
    if (core === ws[at] && t.core.rows) {
      const own = hole;
      hole = null;
      t.core.rows.forEach((r, k) => rewrite(r, ws[at][1][k]));
      if (t.core.rows.some((r) => gone.has(r))) ws[at][1].splice(0, Infinity, ...ws[at][1].filter((_, k) => !gone.has(t.core.rows[k])));
      hole = own;
    }
    return [...(given.has(t) ? [] : ws.slice(from, at)), core, ...ws.slice(at + (asFile.has(t) ? 2 : 1), to)];
  };
  rows.forEach((r, k) => rewrite(r, words[k]));
  return { changed: true, notices, gone };
}
