/**
 * 取り込み（後置 `@`）。ファイルごとに名前を決めてから、1本の並びにつなぐ。
 *
 * - `` `math.sn`@~ ``（`math@~` も同じ）の行は、`math.sn` が前置 `#` で外へ渡した定義を、書いたブロックの名前にする。`#` の無い定義は、外から見えない。
 * - `` `math.sn`@ `` は、渡した定義を欄に持つ構造体（`` add @ `math.sn`@ ``、`` m : `math.sn`@ `` の `m ' add`）。
 * - 名前が重なれば、例外無く先勝ち（利用者 2026-12-27）。同じブロックで先に書いた方（先に取り込んだ物か、先に書いた自分の定義）を使い、後の方は無かった事にして知らせる。
 *   内側のブロックの取り込みは、外側の名前に勝つ（利用者 2026-10-12）。
 * - 取り込むのは定義だけで、取り込んだファイルの式の行は走らせない。同じファイルは、何か所から取り込んでも1つ。
 * - ファイルが無ければ、止めずに知らせて、その名前は未定義の名前になる（利用者、Discussion 313 の問13-5）。
 *
 * 取り込んだファイルの定義には、`add'1` のような、ソースには書けない名前を付けてつなぐ（tables.js と同じ綴り）。だから、中の補助の名前は外とぶつからない。
 * 行の番号は、k 番目のファイルなら k * FILE_LINES を足した数で運び、見せる時に whereText で戻す。
 */
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { definedName, isImport, isImportRow, isOperatorName, marked } from "./tables.js";

const FILE_LINES = 2 ** 24;
/** 運んでいる行の番号 → { index, file, line }。index はファイルの番号。元のファイル（1つ目）なら file は無い。 */
export const placeOf = (line, files) => {
  const index = Math.floor(line / FILE_LINES);
  return { index, line: line % FILE_LINES, ...(index && { file: files[index] }) };
};
/** 知らせに書く行。 */
export const whereText = (line, files) => {
  const at = placeOf(line, files);
  return `${at.file === undefined ? "" : `${at.file.replace(/^.*[\\/]/, "")} の `}${at.line} 行目`;
};

/** ファイルを読む関数 load に、読んだ順の番号を覚えさせる。place は、知らせか断りの行を、そのファイルの行に戻す。 */
export function tracked(load, path) {
  const files = [path];
  return {
    load: (name, from) => {
      const got = load(name, from);
      if (got && !files.includes(got.path)) files.push(got.path);
      return got;
    },
    place: (d) => {
      if (d.line === undefined) return;
      const { file, line } = placeOf(d.line, files);
      d.line = line;
      if (file !== undefined) d.file = file;
    },
  };
}
/** 取り込むファイルを、書いたファイルの隣から読む（link の load）。 */
export const readBeside = (name, from) => {
  const path = resolve(from === undefined ? "." : dirname(from), name);
  return fs.existsSync(path) ? { path, source: fs.readFileSync(path, "utf8") } : null;
};

/** 取り込むファイルの名前（`math@` は math.sn）。 */
const fileName = (t) => (t.core.c === "name" ? `${t.core.name}.sn` : t.core.text.slice(1, -1));

/**
 * @param {string} source 元のファイル
 * @param {{ read: (source: string, base: number) => object, bind: (file: object, hooks: object) => object, lineOf: (row: object) => (number|undefined), note: (words: any[], line: number|undefined) => void, load: (name: string, from: string|undefined) => ({ path: string, source: string }|null), path?: string }} how
 */
export function link(source, { read, bind, lineOf, note, load, path }) {
  const files = [];
  const byPath = new Map();
  const order = []; // つなぐ順。取り込まれるファイルが先
  const made = new Map(); // 書いた名前 → 付けた数
  const notices = [];
  const fresh = (name) => {
    made.set(name, (made.get(name) || 0) + 1);
    return `${name}'${made.get(name)}`;
  };
  const say = (reason, name, line, message) => notices.push({ severity: reason === "import-missing" ? "warning" : "information", reason, name, message, ...(line !== undefined && { line }) });

  const enter = (text, at) => {
    const f = { path: at, text, asked: new Map(), struct: null, odd: new Map(), ...read(text, files.length * FILE_LINES) };
    files.push(f);
    byPath.set(at, f);
    f.rows = f.parse();
    forEachImport(f.rows, lineOf, (t, line) => {
      const name = fileName(t);
      if (!f.asked.has(name)) {
        const got = load(name, at);
        f.asked.set(name, got && (byPath.get(got.path) || enter(got.source, got.path)));
      }
      if (!f.asked.get(name)) say("import-missing", name, line, `取り込むファイル \`${name}\` がありません。`);
    });
    order.push(f);
    return f;
  };
  const main = enter(source, path);
  for (const f of files) {
    const names = f.rows.map(definedName).filter((n) => n !== null);
    f.keys = f === main ? null : new Map([...new Set(names)].map((n) => [n, fresh(n)]));
    f.marks = new Set(f.rows.filter((r) => marked(r) && !isOperatorName(definedName(r))).map(definedName));
  }
  const own = (f, n) => (f.keys ? f.keys.get(n) : n);
  /** ファイルのいちばん外の名前 → 付けた名前（先勝ち）。 */
  const top = (f) => {
    if (f.top) return f.top;
    f.top = new Map();
    for (const r of f.rows) {
      const n = definedName(r);
      if (n !== null) f.top.has(n) || f.top.set(n, own(f, n));
      else if (isImportRow(r)) for (const [m, to] of publics(f.asked.get(fileName(r.terms[0])))) f.top.has(m) || f.top.set(m, to);
    }
    return f.top;
  };
  const publics = (f) => (f ? new Map([...f.marks].map((n) => [n, top(f).get(n) ?? own(f, n)])) : new Map());
  const outer = new Set(main.rows.map(definedName));

  for (const f of files) {
    const { gone } = bind(f, {
      made,
      keys: f.keys,
      brought: (row) => (isImportRow(row) ? publics(f.asked.get(fileName(row.terms[0]))) : null),
      clash: (name, line) => say("name-duplicate", name, line, `\`${name}\` は、先に在る方を使います（取り込みは先勝ち）。`),
      fileOf: (t) => {
        const g = f.asked.get(fileName(t));
        if (!g || !g.marks.size) return fresh(fileName(t));
        return (g.struct ??= fresh(fileName(t)));
      },
      // 取り込んだファイルから見えない名前が、元のファイルの名前に当たらないようにする。
      strange: (name) => {
        if (f === main || !outer.has(name)) return null;
        if (!f.odd.has(name)) f.odd.set(name, fresh(name));
        return f.odd.get(name);
      },
    });
    const keep = f.rows.map((r) => !gone.has(r) && (f === main || (r && r.type !== "seq" && r.sym === ":")));
    f.was = f.rows.flatMap((_, i) => (keep[i] ? [i] : []));
    const kept = f.words.filter((_, i) => keep[i]);
    f.words.splice(0, f.words.length, ...kept);
  }
  for (const f of files) {
    if (!f.struct) continue;
    const line = lineOf(f.rows[0]);
    const row = (words) => (note(words, line), words);
    f.words.push(row([`<${f.struct}>`, ":", ['"INDENT_"', [...publics(f)].map(([n, to]) => row([`<${n}>`, ":", `<${to}>`])), '"_DEDENT"']]));
  }
  const out = { rows: [], lines: [], again: new Map(), notices, files: files.map((f) => f.path), texts: files.map((f) => f.text) };
  for (const f of order) {
    f.was.forEach((i, k) => f.again.has(i) && out.again.set(out.rows.length + k, f.again.get(i)));
    out.rows.push(...f.parse());
    out.lines.push(...f.words.map(f.lineOf));
  }
  return out;
}

function forEachImport(rows, lineOf, f) {
  const seen = (row, line) => {
    if (!row) return;
    const here = lineOf(row) ?? line;
    if (row.type === "seq") row.terms.forEach((t) => term(t, here));
    else if (row.type === "atom" || row.type === "infix") term(row, here);
    else {
      seen(row.left, here);
      seen(row.right, here);
    }
  };
  const term = (t, line) => {
    if (!t) return;
    if (t.type !== "atom") {
      seen(t.left, line);
      seen(t.right, line);
      return;
    }
    if (isImport(t)) f(t, line);
    if (t.core.rows) t.core.rows.forEach((r) => seen(r, line));
  };
  rows.forEach((r) => seen(r));
}
