/**
 * 値の段（alpha1 の解釈器の片1）。仕様は alpha1/docs/value_spec.md の V1〜V12。
 *
 * 入口は `interpret(source)` の1つ。先に resolve を通し（読む段。断りはファイルごと止める、R119）、値は書いた行の木（resolve の rows）を左から
 * 2つずつ畳んで決める（R118）。解決器の木と種類は予想なので、ここでは読まない（試験が値と種類を突き合わせるだけ、V1）。
 *
 * 返す物は `{ values, notices, diagnostics, trees }`。values は定義でない行ごとの `{ index, line, value }`（index は resolve の行の番号。ファイルでは捨てる値で、試験の口、V9）、notices は値の段の
 * 知らせ（information。`!_` の生まれた行を持つ。打ち切りの知らせは、入れなかった所の行と、走っている行 row を持つ、V11）、diagnostics と trees は resolve の物のまま（trees は試験が値と種類を突き合わせるためだけに返す）。
 *
 * 片1 で持っていない形は「まだ」で、行を名指しして止める（V12。言語の `!_` ではなく実装の限り。`!_` を返すと観測した型にその答えが焼き付くので返さない）。
 */
import { resolve } from "./resolve.js";
import { OperationError } from "./errors.js";
import { tracked } from "./files.js";
import { power } from "./float.js";

const SPEC = "alpha1/docs/value_spec.md";

// ---------------------------------------------------------------------------
// 値（V2）
// ---------------------------------------------------------------------------

/** void の値（今の綴りの `!_`。Symbol の名の "_" は前の綴りのまま）。値の口でも並びでも消える（R105・R106・R112）。 */
export const UNIT = Symbol("_");
// プレフィックスの無い数は、倍精度の浮動小数点（利用者 2027-01-01「一番理想的なのは、通常の数値リテラルならばNumPyやjavascriptのそれと同一となります。」）。
// 浮動小数点の無い機械（option.ms の layer 0・1）だけは 64 bit の Int で、値は BigInt で持つ（U〔答え〕[2026-10-27 23:57:45 UTC 438d5b1a]）。
const INT_MIN = -(1n << 63n);
const INT_MAX = (1n << 63n) - 1n;

/** 2つ以上の値の並び（行の並び・`,` の積・本体が返した並び）。`[x] ≅ x` なので、1つの並びは値そのもの。 */
export class Seq {
  constructor(items) {
    this.items = items;
  }
}

/**
 * 関数の値。段の並びで、段は `{ f, recv }`（受けた実引数）。段が2つ以上なら合成で、左の段から実行する（R11）。
 * f は `{ name, params, body, env, line }`（素の関数：仮引数が全部裸の名前）。値は書き換えない（部分適用は新しい値を作る）ので、定義の記録に置いても写さない。
 * lacking は、渡した物の解が無くて口が残った印。本体の返す所では `!_` になる（利用者 2026-12-31「内部で評価しきれなくて関数残ったら!_」）。印の無い関数は、
 * 関数のまま返る（`k : x ? inc` の `k 1 5` は 6、利用者 2027-01-01）。
 */
export class Fn {
  constructor(stages, lacking = false) {
    this.stages = stages;
    this.lacking = lacking;
  }
}

// id（恒等射の項、仕様 R74。V2）：書いた `_`・`i : _` の i・それを括った物・それどうしの合成。口は並び全体で、受けた物をそのまま返す（本体は無く、applyStep が流す）。
// 値は1つ（ID_FN）で、合成は単位律で id の段を落とす（composeFn。`inc i inc` は `inc inc`、`i i` は id。仕様 R74）。
const ID_F = { name: "_", params: ["x"], id: true };
const ID_FN = new Fn([{ f: ID_F, recv: [] }]);
const isIdFn = (v) => v instanceof Fn && v.stages.length === 1 && v.stages[0].f === ID_F;
function composeFn(a, b) {
  const stages = [...a.stages, ...b.stages].filter((s) => s.f !== ID_F);
  return stages.length ? new Fn(stages, a.lacking || b.lacking) : ID_FN;
}

// 本体の返す所の、最後の1歩が呼び出しになる形（V10 の末尾呼び出し）。呼んだ側のループが受けて回す。
// orElse は「呼んだ答えが `!_` なら、この所の答えはこの関数」（括りの中の `,`・`|`・`;` で、単位律が関数1つを残す形。11-04、2026-11-07 の誤2・誤4）。
// drop は「呼んだ答えが関数なら、この所の答えは `!_`」（隣の辺も関数の `,`・`|`・`;`（R123）と、値だけを受ける `;`・`&`）。
// 当てるのは、後ろに項が続いて呼ぶ所（callPending）と、callFn のループ（回ってきた分を1つに畳んで持つ）。
class TailCall {
  constructor(f, args, line, orElse = null, drop = false) {
    this.f = f;
    this.args = args;
    this.line = line;
    this.orElse = orElse;
    this.drop = drop;
  }
}

// 取っておいた末尾呼び出しを、後ろに `!_` でない物が来たので呼ぶ。呼び手が3つ（evalRow の畳み・product・xorRow）なので溶かさず、生成器のまま呼ぶ（呼び手は yield で頼む）。
function* callPending(cx, tc) {
  const r = yield callFn(cx, tc.f, tc.args, tc.line);
  if (r === UNIT && tc.orElse) return tc.orElse;
  return tc.drop && r instanceof Fn ? UNIT : r;
}
// 値だけを受ける所の答え：関数は `!_`。
const valueOnly = (r) => (r instanceof TailCall ? new TailCall(r.f, r.args, r.line, null, true) : lone(r) ? [] : r);

/** 数の字面。元の数に戻る、いちばん短い十進（JavaScript と同じ）。 */
export const numberText = (v) => (Number.isNaN(v) ? "nan" : Number.isFinite(v) ? String(v === 0 ? 0 : v) : v < 0 ? "-inf" : "inf");

/** 値を書く。並びは空白でつなぎ、入れ子の並びは `[…]`、関数は `関数(名前)`。 */
export function showValue(v, top = true) {
  if (v === UNIT) return "!_";
  if (typeof v === "bigint") return String(v);
  if (typeof v === "number") return numberText(v);
  if (v instanceof Seq) {
    const s = v.items.map((x) => showValue(x, false)).join(" ");
    return top ? s : `[${s}]`;
  }
  if (v instanceof Fn) return `関数(${v.stages.map((s) => s.f.name).join(" ")})`;
  return String(v);
}

// ---------------------------------------------------------------------------
// 資源（V10）
// ---------------------------------------------------------------------------

// 評価の入れ子（末尾でない呼び出し・項・行）の深さの上限。超える所で打ち切り、走っている行まで抜ける（V10）。JS のスタックの溢れに頼らない。評価の入れ子は
// JS のスタックに積まず、ヒープ上の配列に積む（drive）ので、届く深さは JS のスタックの大きさに依らず、この上限とメモリで決まる。数えるのは enter。1段の重さは
// その段で読んでいる行の項の数にほぼ比例し、ヒープが溢れるとプロセスごと落ちて catch できないので、ふつうの幅の行が小さいヒープでも収まる所に置く（V10 の注、
// 2026-11-07 の誤5）。`interpret(source, { nestLimit })` で変えられる（試験が小さくして確かめる）。
const NEST_LIMIT = 10_000;
// 走っている行（V10）の計算の量の上限。入れ子に入った回数で数え、走っている行ごとに数え直す（問16「行は別々」）。超える所で打ち切り、走っている行まで抜ける（V10）。
// 上限の所では計算が終わるかどうかを見分けないので、終わる重い計算も止まらない計算も打ち切る（同じ状態へ戻らない輪 `f : x ? f (x + 1)` も、見つけるまでが
// 長いアイドルも）。既定の 2000 万回は、この機械で数秒にあたる。
const WORK_LIMIT = 20_000_000;

// ---------------------------------------------------------------------------
// 駆動（V10、2026-11-07 の誤5）：評価の入れ子を JS のスタックでなく、ヒープ上の配列に積む
// ---------------------------------------------------------------------------

// 評価を呼び返す関数は生成器で、子の評価は `yield 子の生成器` で頼む。ここが子を走らせ、答えを .next(答え) で親へ返す。子が投げた例外は
// .throw(例外) で親へ渡す（親が捕まえなければ、親も終わって更に上へ）。どの生成器も、終わるか例外を受けるまで積まれているので、finally は元と同じに走る。
// 輪の外から呼ぶのは interpret の2か所だけで、drive の中で drive は呼ばない（JS のスタックの深さは drive＋生成器1つ＋書いた形の深さで抑えられる葉で頭打ち）。
// export は試験の口（interpret.test.js が作り物の生成器で駆動の輪だけを確かめる）。入口は interpret の1つのまま（V1）。
export function drive(root) {
  const stack = [root];
  let input;
  let error;
  let failed = false;
  for (;;) {
    const g = stack[stack.length - 1];
    let r;
    try {
      r = failed ? g.throw(error) : g.next(input);
    } catch (e) {
      stack.pop();
      if (!stack.length) throw e;
      error = e;
      failed = true;
      continue;
    }
    failed = false;
    error = undefined;
    if (r.done) {
      stack.pop();
      if (!stack.length) return r.value;
      input = r.value;
    } else {
      stack.push(r.value);
      input = undefined;
    }
  }
}

// ---------------------------------------------------------------------------
// まだ（V12）と知らせ（V11）
// ---------------------------------------------------------------------------

function notYet(what, line) {
  const e = new OperationError(`値の段の片1 では、まだ${what}を持っていません（${SPEC} V12）。`, { spec: `${SPEC} V12`, reason: "interpret-not-yet" });
  if (line !== undefined) e.line = line;
  return e;
}

// 打ち切りの知らせの文の後ろ半分は、走っている行の種類で分ける（V11）。行の番号は文に入れない（R127。行は line と row の欄で持つ）。
const cutRow = (cx) => (cx.rowDef ? "走っている行の定義は覚えずに、引かれたらまた走ります（V10）。" : "走っている行の答えは `!_` です（V10）。");
const NOTICE_TEXT = {
  "zero-division": "0 で割ったので `!_` です（V5）。",
  "int-overflow": "Int（64 bit）に入らないので `!_` です（V5）。",
  "no-operation": "当たる演算が無いので `!_` です（V5）。",
  "address-cross-kind": "場所の生まれた種類と違う値なので、何も書かずに `!_` です（仕様 R62）。",
  "resource-depth": (cx) => `評価の入れ子（呼び出し・項・行）が深さの上限（${cx.nestLimit}）を超えたので打ち切りました。${cutRow(cx)}`,
  "resource-work": (cx) => `走っている行の計算の量が上限（${cx.workLimit}）を超えたので打ち切りました。${cutRow(cx)}`,
};

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

/**
 * ソースを読んで値の段で走らせる。
 * @param {string} source
 * @param {{ workLimit?: number, nestLimit?: number, layer?: number, load?: Function, path?: string }} [options] load は、取り込むファイルを読む関数（files.js）、path は元のファイル。workLimit は走っている行の計算の量の上限、nestLimit は評価の入れ子の深さの上限（どちらも試験が小さくして確かめる）
 * @returns {{ values: { index: number, line: number|undefined, value: any }[], notices: object[], diagnostics: object[], trees: object[] }}
 */
export function interpret(source, { load, path, ...how } = {}) {
  if (!load) return run(source, how);
  const files = tracked(load, path);
  try {
    const got = run(source, { ...how, load: files.load, path });
    [...got.diagnostics, ...got.notices, ...got.values].forEach(files.place);
    return got;
  } catch (e) {
    files.place(e);
    throw e;
  }
}
function run(source, { workLimit = WORK_LIMIT, nestLimit = NEST_LIMIT, layer = 4, load, path }) {
  const { trees, diagnostics, rows, lineOf } = resolve(source, { load, path });
  // frames は答えを出している途中の呼び出しを関数ごとに（callFn）。row と rowDef は走っている行と、それが定義の行か（行の輪が置き、打ち切りの知らせが読む、V11）。
  const cx = { whole: layer < 2, defs: new Map(), notices: [], noticed: new Set(), lineOf, nest: 0, nestLimit, work: 0, workLimit, writes: 0, frames: new Map() };
  // ファイルのいちばん外が取り込み（後置 `@`）のある範囲か（P2）。取り込みのある範囲（ここか、名前を書いた所を囲む関数の本体、importedAt）の定義の見えない名前は
  // 取り込み先の名前かもしれないので、値はまだ（V12）。取り込みの無い範囲なら未定義の名前で `!_`（R21）。範囲は読む段と同じ（resolve.js の hasImportIn）。
  cx.fileImports = rows.some(importsInRow);

  // ファイルのいちばん外の定義（順序に依らない。同じ名前の2つ目は読む段が name-duplicate で止める）。前は、右辺が書いた `!_` 1つの定義を書かなかったことと
  // 同じにしていた（R113、isUnitRow）。2026-11-09 の R138 の片2 から、その行は読む段の void-written が先に断る。
  for (const row of rows) {
    const name = defName(row, lineOf(row));
    if (name === null) continue;
    if (!cx.defs.has(name)) cx.defs.set(name, { name, rhs: row.right, line: lineOf(row) });
  }

  const values = [];
  rows.forEach((row, index) => {
    const line = lineOf(row);
    cx.work = 0; // 走っている行ごとに数え直す（問16「行は別々」）
    cx.row = line;
    const name = defName(row, line);
    cx.rowDef = name !== null;
    if (name !== null) {
      // 定義は自分の行で1回走る。先に引かれていれば、その時に走っている（V9）。打ち切った定義は覚えないので、後で引かれたらまた走る（V10）。
      rowCut(cx, () => drive(lookup(cx, name, null, line)));
      return;
    }
    if (isOp(row, ":")) throw notYet("名前だけの並びか鍵の綴りを左に書いたファイルの `:` の行（仕様 §5 Q134）", line);
    // 打ち切った行の答えは `!_`（V10）。
    values.push({ index, line, value: rowCut(cx, () => valueOf(drive(evalRow(cx, row, null, line, "eval")), line)) });
  });
  return { values, notices: cx.notices, diagnostics, trees };
}

// 打ち切り（V10）。値にせず、走っている行の輪（rowCut）まで抜ける。行の中のどの演算も捕まえない（drive は親へ渡すだけで、抜ける途中では finally だけが走る）。
// interpret.js の中だけの物で、OperationError にしない（まだ・読む段の断りとは別）。
class Cut {
  constructor(reason, line) {
    this.reason = reason;
    this.line = line;
  }
}

// 入れ子を1段入る。先に深さを確かめ、次に計算の量を数える。超えたら入る前（nest を増やす前）に打ち切る（V10。同じ所で両方を超える時は resource-depth、V11）。
function enter(cx, line) {
  if (cx.nest >= cx.nestLimit) throw new Cut("resource-depth", line);
  if (++cx.work > cx.workLimit) throw new Cut("resource-work", line);
  cx.nest++;
}

// 走っている行の輪だけが打ち切りを受ける（まだ・内部の誤りは投げ直す）。受けたら知らせて、答えは `!_`（定義の行は捨てる、V10）。
function rowCut(cx, run) {
  try {
    return run();
  } catch (e) {
    if (!(e instanceof Cut)) throw e;
    // 抜ける途中の finally が、入れ子の深さと途中の呼び出しを戻している。
    if (cx.nest !== 0 || cx.frames.size !== 0) throw new Error("内部の誤り：打ち切りの後片付けが残った");
    notice(cx, e.reason, e.line);
    return UNIT;
  }
}

function notice(cx, reason, line) {
  // 打ち切りの知らせは、走っている行も組に入れ、row の欄に持つ（V11）。
  const cut = reason.startsWith("resource-");
  const key = cut ? `${reason}@${line}#${cx.row}` : `${reason}@${line}`;
  if (cx.noticed.has(key)) return;
  cx.noticed.add(key);
  const text = NOTICE_TEXT[reason];
  cx.notices.push({ severity: "information", reason, line, ...(cut ? { row: cx.row } : {}), message: typeof text === "function" ? text(cx) : text });
}

// ---------------------------------------------------------------------------
// 行の形を見る小物
// ---------------------------------------------------------------------------

const isOp = (row, sym) => !!row && row.type === "op" && row.sym === sym;
const bareAtom = (t) => !!t && t.type === "atom" && t.pre.length === 0 && t.post.length === 0;
const bareName = (t) => (bareAtom(t) && t.core.c === "name" ? t.core.name : null);
const singleTerm = (row) => (row && row.type === "seq" && row.terms.length === 1 ? row.terms[0] : null);
// 取り込み（後置 `@`、P2）のある範囲か。範囲は読む段と同じく、ファイルのいちばん外と関数の本体（resolve.js の hasImportIn）：行の木のどこか（括り・中置の辺も）に
// 後置 `@` があるか。入れ子の `?` の中は、その関数の本体の範囲なので見ない。
function importsInRow(row) {
  if (!row) return false;
  if (row.type === "seq") return row.terms.some(importsInTerm);
  if (row.sym === "?") return false;
  return importsInRow(row.left) || importsInRow(row.right);
}
function importsInTerm(t) {
  if (!t) return false;
  if (t.type === "infix") return importsInTerm(t.left) || importsInTerm(t.right);
  return t.post.includes("@") || (!!t.core.rows && t.core.rows.some(importsInRow));
}
// 関数の本体ごとの答えを覚える（呼ぶたびに本体を歩かない）。
const bodyImports = new WeakMap();
function importsInBody(body) {
  if (!body) return false;
  if (!bodyImports.has(body)) bodyImports.set(body, importsInRow(body));
  return bodyImports.get(body);
}
// 名前を書いた所（env は囲む関数の本体の範囲の鎖）が取り込みのある範囲か。
function importedAt(cx, env) {
  for (let e = env; e; e = e.parent) if (e.imports) return true;
  return cx.fileImports;
}

// 定義の行（左が名前1つの `:`）なら名前、ほかは null。公開の印 `#` の付いた名前はまだ（V12）。
function defName(row, line) {
  if (!isOp(row, ":")) return null;
  const t = singleTerm(row.left);
  if (!t || t.type !== "atom" || t.core.c !== "name" || t.post.length) return null;
  if (t.pre.length === 0) return t.core.name;
  if (t.pre.every((p) => /^#+$/.test(p))) throw notYet("公開の印 `#` の付いた定義", line);
  return null;
}

// 左から畳んだ並び → 値。空は `!_`、1つはその値、2つ以上は並び（V2）。
function valueOf(stack, line) {
  if (stack instanceof TailCall) throw new Error("内部の誤り：末尾呼び出しが返す所の外に出た");
  if (stack.length === 0) return UNIT;
  if (stack.length === 1) return stack[0];
  if (stack.some((x) => x instanceof Seq)) throw notYet("並びを中に持つ並び（器の片）", line);
  return new Seq(stack);
}

// ---------------------------------------------------------------------------
// 名前と定義（V9）
// ---------------------------------------------------------------------------

// 走らせずに分かる名前の値（仮引数・覚えた値・未定義の名前）。定義を走らせる要る時と、取り込みのある範囲の定義の見えない名前は NEED（呼ぶ側が lookup で回す）。
const NEED = Symbol("need");
function known(cx, name, env) {
  for (let e = env; e; e = e.parent) if (e.vars.has(name)) return e.vars.get(name);
  const d = cx.defs.get(name);
  if (d && "value" in d) return d.value;
  // 取り込みの無い範囲の未定義の名前は `!_`（R21。読む段が warning の name-undefined で知らせる）。
  if (!d && !importedAt(cx, env)) return UNIT;
  return NEED;
}

function* lookup(cx, name, env, line) {
  const k = known(cx, name, env);
  if (k !== NEED) return k;
  const d = cx.defs.get(name);
  // 定義の見えない名前がここへ来るのは、取り込み（後置 `@`）のある範囲だけ（known の注）。取り込み先の値はまだ持っていない（V12）。
  if (!d) throw notYet(`取り込みの先にあるかもしれない名前 \`${name}\` の値`, line);
  if (d.busy) throw notYet("値の定義の輪", line);
  d.busy = true;
  try {
    // 自分の行か、先に引かれた時に一度だけ走らせて覚える（V9）。打ち切り（V10）は値にならずにここを抜けるので、打ち切った定義は覚えず、後で引かれたらまた走る。
    const v = yield defValue(cx, d);
    d.value = v;
    return v;
  } finally {
    d.busy = false;
  }
}

function* defValue(cx, d) {
  const lam = lambdaOf(d.rhs);
  // 括りに包んだ関数は、括りをその場で書いた時と同じ点なしの門を通る（`f : [x ? x |]` ⏎ `f 5` は `[x ? x |] 5` と同じまだ。字下げの1行に置いた括りも。
  // 名前は右辺を閉じた1つの項、R42 の読み7。2026-11-07 の誤1）。括らない `f : x ? x |` は読む段が止めるので、ここへは来ない。
  if (lam && rowMissing(lam)) throw notYet("被演算子の欠けた行（点なし）", cx.lineOf(lam) ?? d.line);
  if (lam) return makeLambda(cx, lam, null, d.name, cx.lineOf(lam) ?? d.line);
  // 定義の右辺は評価する所ではない。1つだけ残った関数は関数のまま（`w : add 1`）、値の上の関数は `!_`（R52）。
  return valueOf(yield evalRow(cx, d.rhs, null, d.line, "keep"), d.line);
}

// 右辺が関数の綴りなら `?` の行。1行の括りに包んだ `?` も同じ（[x] ≅ x）。字下げの1行（仮引数のブロックの `?` の行）も剥がす（resolve の unwrapLambda と同じ）。
function lambdaOf(rhs) {
  let r = rhs;
  for (let t = singleTerm(r); bareAtom(t) && (t.core.c === "bracket" || t.core.c === "indent") && t.core.rows.length === 1; t = singleTerm(r)) r = t.core.rows[0];
  return isOp(r, "?") ? r : null;
}

function makeLambda(cx, op, env, name, line) {
  const params = [];
  for (const t of (op.left && op.left.type === "seq" && op.left.terms) || []) {
    const n = bareName(t);
    if (n === null) throw notYet("括りの仮引数・既定値・仮引数のブロック（解2 の片）", line);
    params.push(n);
  }
  if (!params.length) throw notYet("仮引数の無い関数", line);
  return new Fn([{ f: { name: name || "?", params, body: op.right, env, line }, recv: [] }]);
}

// ---------------------------------------------------------------------------
// 行（V3・V4・V6・V7）
// ---------------------------------------------------------------------------

/**
 * 1行を畳んで並び（値の配列）にする。place は置かれた所：
 * - "eval"：評価する所（根・演算子の被演算子・手続きの行・枝の条件と値）。余った関数は `!_`（V4）。
 * - "keep"：定義の右辺と括りの中。1つだけ残った関数は関数のまま、値の上の関数は `!_`（R52）。
 * - "tail"：本体の返す所。1つだけ残った関数は関数のまま返り（渡した物の解が無くて残った物は `!_`）、行の答えが最後の呼び出しの答えそのものなら、
 *   呼ばずに TailCall を返す（V10）。
 * - "tailkeep"：返す所に置いた括りの中。"keep" と同じで、TailCall も返す。
 * 返す所かどうかは綴りでなく意味で決める：後ろの項が全部 `!_` の呼び出し、括りの中、`&`・`|` の右（`|` の左が丸ごとの関数でも）、`,`・`;` の辺の呼び出しで
 * 後ろの辺が全部 `!_` の物（`;` は後ろの辺が丸ごとの関数でも。`!_` は出どころに依らず消えるので、隣の辺が行の答え。11-04、2026-11-07 の誤2・誤4）も返す所。
 */
function* evalRow(cx, row, env, line, place) {
  if (!row) throw notYet("被演算子の欠けた行（点なし）", line);
  enter(cx, line);
  try {
    let r;
    if (row.type === "seq") {
      // 書いた項の並びを左から2つずつ畳む（R40・R47・R120。前の foldTerms を溶かした）。
      // 返す所では、並びを空にする最後の呼び出しを呼ばずに取っておき（pending）、後ろの項が全部 `!_` ならそれを TailCall で返す。`!_` でない項が来たら呼んで畳みを続ける。
      const tail = isTail(place);
      const stack = [];
      let pending = null;
      // 取っておいた呼び出しの後ろに id が来たか（2026-11-16、恒等射の片）。呼んだ答えは関数にならない（TailCall の注）ので、答えの後ろの id は根と同じく
      // 値の後ろの関数（置かれた所の終わりで `!_`、括りの中なら答えが `!_` の時に id が残る）。`cd (q - 1) _` も返す所の呼び出し（V10）。
      let idAfter = false;
      for (const t of row.terms) {
        // 取っておいた呼び出しが、答えが `!_` の時に関数を残す（orElse）なら、書いた `_` の前に呼ぶ（その関数の口を `_` が埋めるかを、根と同じく下で見る）。
        if (pending && pending.orElse && isIdAtom(t)) {
          const c = yield callPending(cx, pending);
          pending = null;
          if (stepNow(cx, stack, c, line) === NEED) yield applyStep(cx, stack, c, line, false);
        }
        // 関数の口を埋める書いた `_` は穴（仕様 R16・R34、解2 の片で V12 のまだ）。口の数の決まった関数に口が1つだけ残っている所は、穴と読んでも恒等射と読んでも
        // 同じ関数なので（仕様 R46）、恒等射として合成する（単位律で消える。`inc _ 5` は 6）。
        if (isIdAtom(t) && stack.length && stack[stack.length - 1] instanceof Fn && !onePort(stack[stack.length - 1])) throw notYet("穴 `_`（素の関数の口を埋める書いた `_`。解2 の片）", line);
        let v = termNow(cx, t, env, line);
        // 返す所の括りの中の最後の呼び出しは、並びが空か、頭が id だけの所（`_ (cd (q - 1))`。id は受けた物をそのまま返す、R74）なら取っておける。
        const headId = stack.length === 1 && isIdFn(stack[0]);
        if (v === NEED) v = yield evalTerm(cx, t, env, line, tail && !pending && (!stack.length || headId) ? (row.terms.length === 1 ? place : "tailkeep") : "keep");
        if (v instanceof TailCall) {
          // 並びが空の所の括りの中の最後の呼び出し。頭の id は答えの前で消える（答えが `!_` なら id が残る、根の `_ !_` と同じ）。
          if (stack.length) {
            stack.pop();
            if (!v.orElse) v = new TailCall(v.f, v.args, v.line, ID_FN, v.drop);
          }
          pending = v;
          continue;
        }
        if (v === UNIT) {
          const top = pending ? null : stack[stack.length - 1];
          if (top instanceof Fn && !top.lacking) stack[stack.length - 1] = new Fn(top.stages, true);
          continue;
        }
        if (pending && !pending.orElse && isIdFn(v)) {
          idAfter = true;
          continue;
        }
        if (pending) {
          const c = yield callPending(cx, pending);
          pending = null;
          if (stepNow(cx, stack, c, line) === NEED) yield applyStep(cx, stack, c, line, false);
          if (idAfter) stepNow(cx, stack, ID_FN, line);
          idAfter = false;
        }
        pending = stepNow(cx, stack, v, line);
        if (pending === NEED) pending = yield applyStep(cx, stack, v, line, tail);
      }
      // 答えの後ろの id は、答えが値なら置かれた所の終わりで落ち、`!_` なら id が残る（括りの中。根・返す所では `!_`）。
      r = pending ? (idAfter ? new TailCall(pending.f, pending.args, pending.line, ID_FN, pending.drop) : pending) : close(stack, place);
    } else r = yield rowOf(cx, row, env, line, place);
    // 返す所では、渡した物の解が無くて残った関数は `!_`（close と同じ）。id が残るのも `!_` と同じ（受けた物をそのまま返す）。
    if (place !== "tail") return r;
    if (lone(r) && r[0].lacking) return [];
    return r instanceof TailCall && r.orElse && (r.orElse.lacking || r.orElse === ID_FN) ? new TailCall(r.f, r.args, r.line, null, r.drop) : r;
  } finally {
    cx.nest--;
  }
}

// 演算子の行（項の並びの行は evalRow が畳む）。
function* rowOf(cx, row, env, line, place) {
  switch (row.sym) {
    case "?":
      return close([makeLambda(cx, row, env, null, line)], place);
    case ",":
      return yield product(cx, row, env, line, place);
    case "&": {
      // 左が `!_` なら右を読まない（V7）。右の答えが行の答え。
      const l = valueOf(yield evalRow(cx, row.left, env, line, "eval"), line);
      return l === UNIT ? [] : yield sideRow(cx, row.right, env, line, place);
    }
    case "|": {
      // 左が `!_` でなければ右を読まない（V7）。右の答えが行の答え。
      // 評価する所では残った関数も `!_` なので、左の関数は `!_` と同じ。括りの中・定義の右辺・返す所では、関数が残りうる（orKeep）。
      if (place !== "eval") return yield orKeep(cx, row, env, line, place);
      const l = valueOf(yield evalRow(cx, row.left, env, line, "eval"), line);
      return l !== UNIT ? spread(l) : yield sideRow(cx, row.right, env, line, place);
    }
    case ";":
      return yield xorRow(cx, row, env, line, place);
    case "==": {
      // 深く比べて、等しければ左（U〔答え〕10-27 23:54）。どちらかが `!_` なら `!_`（U 11-04、R .8）。並びの比べは器の片（V12）。
      const l = valueOf(yield evalRow(cx, row.left, env, line, "eval"), line);
      const r = valueOf(yield evalRow(cx, row.right, env, line, "eval"), line);
      if (l instanceof Seq || r instanceof Seq) throw notYet("並びを `==` で比べる形（器の片）", line);
      return l === UNIT || r === UNIT || l !== r ? [] : spread(l);
    }
    case "#": {
      // 書く場所は、ファイルのいちばん外で定義した名前（R116）。ほかは場所でないので、右を計算するだけで `!_`。右に値が無ければ、何も書かずに場所を返す。
      const name = bareName(singleTerm(row.left));
      let own = false;
      for (let e = env; e; e = e.parent) own ||= e.vars.has(name);
      const d = own ? undefined : cx.defs.get(name);
      const v = valueOf(yield evalRow(cx, row.right, env, line, "eval"), line);
      if (!d) return [];
      const now = yield lookup(cx, name, env, line);
      if (v === UNIT) return spread(now);
      if (now instanceof Fn) {
        notice(cx, "address-cross-kind", line);
        return [];
      }
      d.value = v;
      cx.writes++;
      return spread(v);
    }
    default:
      throw notYet(`段 ${row.stage} の \`${row.sym}\``, line);
  }
}

// 関数 f の口が、ちょうど1つ残っているか（仕様 R46。id の口は並び全体なので数えない）。
const onePort = (f) => f.stages[0].f !== ID_F && f.stages[0].f.params.length - f.stages[0].recv.length === 1;
// 比べ・論理の被演算子は評価する所（R76）：呼ぶ所で `valueOf(yield evalRow(…, "eval"), line)`（前の sideValue。生成器を1つ減らすため開いた）。
const spread = (v) => (v === UNIT ? [] : [v]);
const isTail = (place) => place === "tail" || place === "tailkeep";
const isKeep = (place) => place === "keep" || place === "tailkeep";
// 辺を関数のまま（keep）読んだ並びが、丸ごとの関数1つか。
const lone = (s) => Array.isArray(s) && s.length === 1 && s[0] instanceof Fn;
// keep で読んだ辺の並びを、論理の辺の形（関数1つ・`!_`・値1つ。2つ以上の値は並び）にする（評価する所の `valueOf(yield evalRow(…, "eval"), line)` と同じ形）。
const asSide = (s, line) => (s instanceof TailCall || lone(s) ? s : spread(valueOf(s, line)));

// 括りの中・定義の右辺・返す所の `|`（V7、2026-11-07 の誤4。U〔答え〕11-04 05:34「6 に揃える」・06:04「消える」）。`!_` は両側の単位で出どころに依らず先に消え、
// 残った辺は行の置かれた所のまま。消えた後にも `|` が残れば丸ごとの関数は `!_`（R123）で、それも単位で消える。左が値なら右を読まない（V7）。
function* orKeep(cx, row, env, line, place) {
  const l = yield evalRow(cx, row.left, env, line, "keep");
  if (!l.length) return asSide(yield evalRow(cx, row.right, env, line, place), line);
  if (!lone(l)) return asSide(l, line);
  // 左が関数：右が `!_` なら左の関数だけが残り、右が値なら左の関数は `!_`、右も関数なら両方 `!_`。右が返す所の呼び出しなら、呼んだ答えが `!_` の時に左の関数。
  const r = yield evalRow(cx, row.right, env, line, place);
  if (r instanceof TailCall) return new TailCall(r.f, r.args, r.line, r.orElse ? null : l[0], true);
  if (!r.length) return l;
  // 両方とも丸ごとの関数なら、どちらも `!_`（V7 の字面）。id もほかの関数と同じ（2026-11-16、恒等射の片：`(_ | inc) 5`・`(inc | i) 5` は 5）。
  return lone(r) ? [] : asSide(r, line);
}

// `;`（V7）：片方だけが値ならその値、両方とも値か両方とも `!_` なら `!_`（U 10-27 23:56）。`!_` は両側の単位で、残った辺は行の置かれた所のまま。
// 消えた後にも `;` が残れば丸ごとの関数は `!_`（R123）で、それも消える（2026-11-07 の誤4）。評価する所では残った関数は `!_` なので、前と同じ答え。
// 返す所では、左の最後の呼び出しを取っておき（V10。右が `!_` か関数なら左が答えで、右が関数なら呼んだ答えが `!_` の時にその関数）、
// 左が `!_` か関数なら右を行の置かれた所のまま（返す所なら返す所）に読む。
// 辺を関数のまま（keep）読むのは括りの中・定義の右辺・返す所。評価する所の辺は評価する所のまま読む（評価する所に丸ごと残った関数は `!_` なので、
// 辺の関数も `!_` で単位に消える。`inc , double , add 1 ; 7` は 7。V4・V7）。
function* xorRow(cx, row, env, line, place) {
  const side = place === "eval" ? "eval" : "keep";
  const l = yield evalRow(cx, row.left, env, line, isTail(place) ? "tailkeep" : place);
  if (l instanceof TailCall) {
    const r = asSide(yield evalRow(cx, row.right, env, line, side), line);
    if (!r.length) return l;
    if (lone(r)) return new TailCall(l.f, l.args, l.line, l.orElse ? null : r[0], true);
    return close(xorOf(spread(yield callPending(cx, l)), r), place);
  }
  if (!l.length || lone(l)) {
    const r = yield evalRow(cx, row.right, env, line, place);
    if (r instanceof TailCall) return lone(l) ? new TailCall(r.f, r.args, r.line, r.orElse ? null : l[0], true) : r;
    return close(xorOf(l, asSide(r, line)), place);
  }
  return close(xorOf(asSide(l, line), asSide(yield evalRow(cx, row.right, env, line, side), line)), place);
}

// `;` の2つの辺（`!_`・関数1つ・値1つ）。
function xorOf(l, r) {
  if (!l.length) return r;
  if (!r.length) return l;
  if (lone(l)) return lone(r) ? [] : r;
  if (lone(r)) return l;
  return [];
}

// 答えが行の答えになる辺（`&`・`|` の右）。行が返す所なら辺も返す所で、残った関数は関数のまま返る。括りの中では評価する所。
function* sideRow(cx, row, env, line, place) {
  const r = yield evalRow(cx, row, env, line, isTail(place) ? "tail" : "eval");
  const out = r instanceof TailCall ? r : spread(valueOf(r, line));
  return place === "tailkeep" ? valueOnly(out) : out;
}

// `,` の積（V4、2026-11-07 の誤2）。括らない `,` の鎖は1つの平らな積で、辺（因子。括った `(…)` は1つの因子）を左から、関数のまま（keep）読む（R121）。
// 1. 単位律：`!_` の辺は出どころ（書いた・名前・括り・計算・0 除算・`!_` を返す呼び出し）に依らず消える（R61、U 11-04 04:26）。
// 2. 1つだけ残った辺は行の置かれた所のまま（`w : inc , !_` は inc、根では `!_`）。
// 3. 2つ以上残れば `,` が残るので、丸ごとの関数は一斉に `!_`（R61 の 2）で、それも単位で消える（U〔答え〕11-04 06:04）。1 に戻って数え直さない（平らな積、
//    仕様 R61・§5 Q89。関数だけが2つ以上残る鎖は、その数と置かれた所に依らず `!_`：`(inc , double , double) 5` は 5）。
// 返す所では、前の辺が関数だけの辺の最後の呼び出しを取っておき（evalRow の畳みの pending と同じ）、後ろの辺が全部 `!_` ならそれが行の答え（V10）。
// 前の関数の数に依らず、行の答えは呼んだ答えそのもの：値なら前の関数は R61 の 2 で消えてその値、`!_` なら残るのは前の関数と中の括りが残す関数（orElse）で、
// 1つならその関数、2つ以上なら一斉に `!_`（`(inc , double , (add 1 , lz n)) 5` は根と同じ 5）。
function* product(cx, row, env, line, place) {
  const sides = [];
  let r = row;
  for (; isOp(r, ","); r = r.right) sides.push(r.left);
  sides.push(r);
  const kept = []; // 消えなかった辺（keep で読んだ並び）
  let pending = null;
  for (const side of sides) {
    const tailHere = isTail(place) && !pending && kept.every(lone);
    const s = yield evalRow(cx, side, env, line, tailHere ? "tailkeep" : "keep");
    if (s instanceof TailCall) {
      pending = s;
      continue;
    }
    // `!_` の辺は積の単位で消える（取っておいた呼び出しも呼ばない）。辺に丸ごと立った id は、ほかの丸ごとの関数と同じ辺（2026-11-16、恒等射の片。U「関数に演算子が
    // 当ってる段階で !_」）：`,` が残れば `!_`（R123）で消え、1つだけ残れば行の置かれた所のまま（`(i i , inc) 5` は 5、`w : _ , (3 < 2)` の w は id）。
    if (!s.length) continue;
    if (pending) {
      const v = yield callPending(cx, pending);
      pending = null;
      if (v !== UNIT) kept.push([v]);
    }
    kept.push(s);
  }
  if (pending) {
    // 後ろの辺は全部 `!_`、前の辺は関数だけ。呼んだ答えが `!_` でなければそれが答え（前の関数は R61 の 2 で消える）、`!_` なら残るのは関数だけで、
    // 1つならその関数（orElse）、2つ以上なら `,` が残るので一斉に `!_`（3）。
    const fns = [...kept.map((s) => s[0]), ...(pending.orElse ? [pending.orElse] : [])];
    return kept.length === 0 ? pending : new TailCall(pending.f, pending.args, pending.line, fns.length === 1 ? fns[0] : null, true);
  }
  if (kept.length <= 1) return close(kept[0] || [], place);
  const vals = kept.filter((s) => !lone(s));
  if (vals.length <= 1) return vals[0] || [];
  if (vals.some((s) => s.some((x) => x instanceof Seq))) throw notYet("並びを `,` の辺に置く形（器の片）", line);
  // 4. `,` は段を保つ（V4、2026-11-07 の誤3）。辺が2つ以上の値なら2次元（`1 2 , 3 4` は `[1 2] , [3 4]`）で器の片。門は単位律と R123 の後
  //    （前に置くと `1 2 , !_`・`1 2 , inc` が止まる）。辺がどれも1つの値なら1次元（`1 , 2 , 3` は `1 2 3`）。
  if (vals.some((s) => s.length > 1)) throw notYet("2つ以上の値を `,` の辺に置く形（`,` は段を保つので2次元、器の片）", line);
  return vals.map((s) => s[0]);
}

function close(stack, place) {
  const top = stack[stack.length - 1];
  if (top instanceof Fn && (place === "eval" || stack.length > 1 || (place === "tail" && top.lacking))) stack.pop();
  return stack;
}

// 畳みの1歩（V3）：関数の後ろの値は適用、関数の後ろの関数は合成、ほかは積む。`!_` は値の口でも並びでも消える。
// 適用でない1歩（`!_`・合成・積む）はここで済ませて null、適用の1歩は何もせず NEED を返す（呼ぶ側が applyStep で回す。前の step を2つに分けた）。
function stepNow(cx, stack, v, line) {
  if (v === UNIT) return null;
  const top = stack[stack.length - 1];
  if (top instanceof Fn) {
    if (v instanceof Fn) {
      stack[stack.length - 1] = composeFn(top, v);
      return null;
    }
    return NEED;
  }
  if ((v instanceof Seq && stack.length) || stack.some((x) => x instanceof Seq)) throw notYet("並びの隣に項を積む形（器の片）", line);
  stack.push(v);
  return null;
}

// 適用の1歩（並びの頭が関数で、v が関数でない値）。tail なら、並びを空にする最後の呼び出しを呼ばずに TailCall で返す（ほかは null）。
// 関数の値に値を1つ当てる（前の feed を溶かした）。段の口が埋まれば呼び、答えは次の段へ流し、段が尽きた後の答えは並びに出す（R11・R40）。
// 段の並びはループで回す（書いた合成が長くても積まない）。
function* applyStep(cx, stack, v, line, tail) {
  const fn = stack.pop();
  const last = tail && !stack.length;
  let rest = null;
  let out = UNIT;
  let stages = fn.stages;
  for (;;) {
    const [st, ...later] = stages;
    if (st.f === ID_F) {
      // id は受けた物をそのまま返す（口は並び全体、V2）。合成は id の段を落とす（composeFn）ので、ふつうは id だけの関数。
      if (!later.length) {
        out = v;
        break;
      }
      stages = later;
      continue;
    }
    if (v instanceof Seq) throw notYet("並びを関数の口へ渡す形（器の片）", line);
    const recv = [...st.recv, v];
    if (recv.length < st.f.params.length) {
      rest = new Fn([{ f: st.f, recv }, ...later], fn.lacking);
      break;
    }
    if (last && !later.length) return new TailCall(st.f, recv, line);
    const r = yield callFn(cx, st.f, recv, line);
    if (!later.length) {
      out = r;
      break;
    }
    if (r === UNIT) {
      rest = new Fn(later, true);
      break;
    }
    // 途中の段が関数を返したら、後ろの段との合成になる（関数の後ろの関数は合成）。
    if (r instanceof Fn) {
      rest = composeFn(new Fn(later, fn.lacking), r);
      break;
    }
    stages = later;
    v = r;
  }
  if (rest) stack.push(rest);
  if (out !== UNIT && stepNow(cx, stack, out, line) === NEED) yield applyStep(cx, stack, out, line, false);
  return null;
}

// ---------------------------------------------------------------------------
// 呼び出しと本体（V8・V10）
// ---------------------------------------------------------------------------

// 呼び出しは、関数と実引数で決まる（値は書き換えず、同じ呼び出しは同じ答え）。だから次の2つは止まらない輪で、回さずに止める（V10・V12）：
// - 答えを出している途中の呼び出しを、同じ実引数でもう一度呼ぶ（必ず読む所なら問10 で読む段が断る輪で、読む段にまだ無い。枝の中なら同じ引数の輪で眠る）。
//   戻る前に深さか計算の量が上限を超えれば、打ち切りが先（V10）。
// - 末尾呼び出しのループが前に通った状態へ戻る（アイドル。問12「アイドルでいい」の `!_ !_ = !_` の永久ループで、解釈器にはまだ無い）。Brent の方法で見つける。
//   見つける前に計算の量が上限を超えれば、量の打ち切りが先（V10）。
function* callFn(cx, f, args, line) {
  const key = stateKey(cx, args);
  if (reentered(cx, f, key, null)) throw notYet(REENTER, line);
  enter(cx, line);
  const frame = { f, args, key };
  pushFrame(cx, frame);
  try {
    let saved = frame.args;
    let savedF = f;
    let savedAt = cx.writes;
    let power = 1;
    let lam = 0;
    // 回ってきた返す所の後始末（TailCall の orElse と drop）を畳んだ物。答えが `!_` なら ifUnit、関数なら ifFn（null は、その関数のまま）。値はそのまま通る。
    let ifUnit = UNIT;
    let ifFn = null;
    const settle = (v) => (v === UNIT ? ifUnit : v instanceof Fn && ifFn !== null ? ifFn : v);
    for (;;) {
      // 本体を走らせる（前の runBody を溶かした）。
      const bf = frame.f;
      const env = { vars: new Map(bf.params.map((p, i) => [p, frame.args[i]])), parent: bf.env, imports: importsInBody(bf.body) };
      const bline = cx.lineOf(bf.body) ?? bf.line;
      // 字下げのブロック（V8。前の evalBlock を溶かした）から、答えになる行を1つ選ぶ。枝の値がブロックなら、本体と同じに読み直す。
      // - 枝（`:` の行）が有れば選び：条件の在る最初の枝の値が答えで、`!_` でも次の枝へは進まない（alpha2/README.md の「選んだ枝の値が答え」。
      //   alpha1 の V8 は次の枝へ進む）。条件が全部外れたら既定の行、それも無ければ `!_`。本体の `:` の行は左が何でも枝で、何も定義しない（寄せ1 の R128、
      //   U〔答え〕10-29 12:18「ガイドに戻す」）。左が名前1つでも、条件として読む（未定義の名前は読む段が断る、R138）。
      // - 無ければ手続き `l1 & … & ln`（R76）：`!_` の行で止まり、最後の行が答え。
      let pick = { row: bf.body, line: bline };
      for (let bt = singleTerm(pick.row); bareAtom(bt) && bt.core.c === "indent"; bt = pick && singleTerm(pick.row)) {
        const rows = bt.core.rows;
        const branched = rows.some((x) => isOp(x, ":"));
        pick = null;
        for (let i = 0; i < rows.length && !pick; i++) {
          const row = rows[i];
          const rl = cx.lineOf(row) ?? bline;
          if (isOp(row, ":")) {
            if (valueOf(yield evalRow(cx, row.left, env, rl, "eval"), rl) !== UNIT) pick = { row: row.right, line: rl };
          } else if (i === rows.length - 1) pick = { row, line: rl };
          // 枝の前か間の裸の行と2つ目からの既定の行は、読む段が名指しして止める（寄せ1 の R130、body-bare-row-between）ので、ここには来ない。来たら読む段の
          // 抜けなので、言語の `!_` に倒さず「まだ」で止める。
          else if (branched) throw notYet("枝の間に置いた既定の行（読む段の R130 の抜け）", rl);
          else if (valueOf(yield evalRow(cx, row, env, rl, "eval"), rl) === UNIT) break;
        }
      }
      let r = pick ? yield evalRow(cx, pick.row, env, pick.line, "tail") : UNIT;
      if (Array.isArray(r)) r = valueOf(r, bline);
      if (!(r instanceof TailCall)) return settle(r);
      const unit = settle(r.orElse || UNIT);
      if (r.drop) ifFn = ifUnit;
      ifUnit = unit;
      if (r.f === savedF && savedAt === cx.writes && sameArgs(r.args, saved)) throw notYet("前に通った状態へ戻る末尾の輪（アイドル、問12）", r.line);
      if (++lam === power) {
        savedF = r.f;
        saved = r.args;
        savedAt = cx.writes;
        power *= 2;
        lam = 0;
      }
      const rkey = stateKey(cx, r.args);
      if (reentered(cx, r.f, rkey, frame)) throw notYet(REENTER, r.line);
      popFrame(cx, frame);
      frame.f = r.f;
      frame.args = r.args;
      frame.key = rkey;
      pushFrame(cx, frame);
    }
  } finally {
    popFrame(cx, frame);
    cx.nest--;
  }
}

const REENTER = "答えを出している途中の呼び出しを同じ実引数で呼ぶ輪（止まらない。読む段が断る必ず読む輪（問10）か、眠る輪（問12））";
const sameArgs = (a, b) => a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));

// 途中の呼び出しは、関数ごとに実引数の鍵で数える（cx.frames は f → (鍵 → 数)）。鍵が等しい ⟺ sameArgs（Int は値、関数は同じ値、並びは中身）。
// 並べて全部と比べると、入れ子が深い時に1回の呼び出しが深さぶんかかる（深さの2乗。上限を上げると効く）ので、数で引く（2026-11-07 の誤5）。
// 知らない種類の値は鍵を持たず、内部の誤りで止める（器の片で新しい値が入ったら足す）。
const fnIds = new WeakMap();
let fnCount = 0;
function valueKey(v) {
  if (typeof v === "bigint" || typeof v === "number") return String(v);
  if (v === UNIT) return "_";
  if (v instanceof Fn) {
    let id = fnIds.get(v);
    if (id === undefined) fnIds.set(v, (id = ++fnCount));
    return `f${id}`;
  }
  if (v instanceof Seq) return `[${v.items.map(valueKey).join(" ")}]`;
  throw new Error("内部の誤り：鍵を持たない値");
}
// 1つの数の実引数は値そのものを鍵にする（Map は数を値で引くので、文字の鍵と混ざらない）。
// `#` で書いた後は、同じ実引数でも同じ状態ではない。
const stateKey = (cx, args) => (cx.writes ? `${cx.writes}:${argsKey(args)}` : argsKey(args));
const argsKey = (args) => (args.length === 1 && (typeof args[0] === "bigint" || typeof args[0] === "number") ? args[0] : args.map(valueKey).join(","));

function reentered(cx, f, key, self) {
  const active = cx.frames.get(f);
  if (!active) return false;
  const n = active.get(key) || 0;
  return n - (self && self.f === f && self.key === key ? 1 : 0) > 0;
}

function pushFrame(cx, frame) {
  const active = cx.frames.get(frame.f);
  if (active) active.set(frame.key, (active.get(frame.key) || 0) + 1);
  else cx.frames.set(frame.f, new Map([[frame.key, 1]]));
}

// 途中の呼び出しを1つ外す。
function popFrame(cx, frame) {
  const active = cx.frames.get(frame.f);
  const n = active.get(frame.key) - 1;
  if (n) active.set(frame.key, n);
  else active.delete(frame.key);
  if (!active.size) cx.frames.delete(frame.f);
}

// ---------------------------------------------------------------------------
// 項（V5・V6）
// ---------------------------------------------------------------------------

// 子を走らせずに値が出る項は、生成器を作らずにここで畳む（速道）：印の無い字面・`!_`・走らせずに分かる名前（known）と、それを中置で1段つないだ物
// （3項の比べの連鎖も）。enter・知らせ・断りは evalTerm と同じ所で同じ順に出る。ほかの項は NEED（呼ぶ側が evalTerm で回す）。
// evalTerm の入口の順を2か所で持つので、印・芯の種類を増やす時は termNow と plainAtom も見る。
function termNow(cx, t, env, line) {
  if (!t) return NEED;
  if (t.type === "infix") {
    if (!t.left || !t.right || !INFIX.has(t.sym)) return NEED;
    const ops = infixOperands(t);
    for (const x of ops) if (!plainAtom(cx, x, env)) return NEED;
    enter(cx, line);
    try {
      const vals = [];
      for (const x of ops) vals.push(operandOf(atomNow(cx, x, env, line), line));
      return infixValue(cx, t, vals, line, env);
    } finally {
      cx.nest--;
    }
  }
  return plainAtom(cx, t, env) ? atomNow(cx, t, env, line) : NEED;
}
const plainAtom = (cx, t, env) =>
  !!t && t.type === "atom" && !t.pre.length && !t.post.length &&
  (t.core.c === "lit" || t.core.c === "unit" || (t.core.c === "name" && known(cx, t.core.name, env) !== NEED));
function atomNow(cx, t, env, line) {
  enter(cx, line);
  try {
    const c = t.core;
    return c.c === "lit" ? literal(cx, c.text, line) : c.c === "unit" ? UNIT : known(cx, c.name, env);
  } finally {
    cx.nest--;
  }
}

// place は項の並びの置かれた所で、効くのは印の無い括りだけ（"tailkeep" なら括りの中も返す所）。
function* evalTerm(cx, t, env, line, place = "keep") {
  if (!t) throw notYet("被演算子の欠けた項（点なし）", line);
  enter(cx, line);
  try {
    // 項の値（前の termOf・evalInfix・bracketValue を溶かした）。
    if (t.type === "infix") {
      if (!t.left || !t.right) throw notYet("点なしの区間", line);
      if (!INFIX.has(t.sym)) throw notYet(`中置 \`${t.sym}\``, line);
      const vals = [];
      for (const x of infixOperands(t)) {
        let v = termNow(cx, x, env, line);
        if (v === NEED) v = yield evalTerm(cx, x, env, line);
        vals.push(operandOf(v, line));
      }
      return infixValue(cx, t, vals, line, env);
    }
    // 識別子の id（2026-11-09、R138。value_spec V5）：芯が id の値の印は、印に依らず `!_`（下の idMarked）。
    if (idMarked(t)) return UNIT;
    if (t.post.length) throw notYet(`後置の印 \`${t.post.join("")}\``, line);
    for (let k = 0; k < t.pre.length; k++) {
      const p = t.pre[k];
      if (p === "-") continue;
      // 書いた恒等射 `_` は、内部ではいちばん内側に前置 `!` を持つ（読む段の tokenize が足した物で、書いた印ではない。resolve.js の seatRows の注）。値は id（V2）。
      // 値の印を当てた形（`-_`）は上の idMarked が先に返すので、ここに来るのは印の無い `_` だけ。
      if (k === t.pre.length - 1 && t.core.c === "unit" && t.core.nId) return ID_FN;
      throw notYet(`前置の印 \`${p}\``, line);
    }
    // 前置 `-` は、芯の中の演算子が算術の範囲の時だけ（U [2026-10-30 14:47]、渡された仮引数は見ない U〔答え〕14:52「通す」）。読む段がまだ線を引かないので、
    // 線の外と言い切れない芯（定義の名前・適用・比べ）もまだで止める。
    if (t.pre.length && !arithCore(cx, t.core, env)) throw notYet("前置 `-` を算術と言い切れない物に当てる形（10-30 の算術の線）", line);
    let v;
    const c = t.core;
    switch (c.c) {
      case "lit":
        v = literal(cx, c.text, line);
        break;
      case "name":
        v = known(cx, c.name, env);
        if (v === NEED) v = yield lookup(cx, c.name, env, line);
        break;
      case "unit":
        v = UNIT;
        break;
      case "bracket": {
        // 括り（1行だけ。前の bracketValue）。中身を畳んで、空なら `!_`、1つならその値（[x] ≅ x。関数も）。2つ以上は器でまだ。
        // 中身が点なし（区間・前置と後置の点なし `[-_]`・片側の欠けた中置の行 `[5 |]`）なら、括り1つではないので V12 のまだ（V5・V12、2026-11-07 の誤1）。
        // 印の無い括りで place が "tailkeep" か "tail"（括り1つだけの行。[x] ≅ x）なら中身も返す所で、最後の呼び出しは TailCall で返る。
        // 書いた空の括りは、読む段の empty-written が先に断る（R138。前はここで「書いた `[]`」のまだ）。
        if (c.rows.length !== 1) throw notYet("2行以上の括り（器の片）", line);
        const row = c.rows[0];
        const inner = cx.lineOf(row) ?? line;
        if (row && row.type === "seq" && row.terms.some(hasMissing)) throw notYet("点なしの区間", inner);
        if (row && row.type === "seq" && row.terms.length === 1 && valueMarkUnit(row.terms[0])) throw notYet("前置・後置の点なし", inner);
        if (row && row.type === "op" && rowMissing(row)) throw notYet("被演算子の欠けた行（点なし）", inner);
        const st = yield evalRow(cx, row, env, inner, !t.pre.length && isTail(place) ? place : "keep");
        if (st instanceof TailCall) return st;
        if (st.length >= 2) throw notYet("2つ以上の値の括り（器の片）", inner);
        v = st.length ? st[0] : UNIT;
        break;
      }
      default:
        throw notYet(c.c === "indent" ? "項に置いた字下げのブロック" : "絶対値・ノルム", line);
    }
    for (let i = t.pre.length - 1; i >= 0; i--) v = negate(cx, operandOf(v, line), line);
    return v;
  } finally {
    cx.nest--;
  }
}

// 識別子の id（2026-11-09、R138。value_spec V5）：芯が id の値の印か。芯が id なのは、書いた `_`（内部ではいちばん内側に前置 `!` を足した、印 nId の核。resolve.js の tokenize の
// 写し）と、それだけを1行で括った物（`(_)`・`[[_]]`。R24 の [x] ≅ x）。印は、内部で足した `!` を外した前置が `-`・`!!` だけで、後置が `!` だけの物（`-_`・`!!_`・`_!`・`-_!`・
// `!!_!`・`-(_)`）。括らない値の印の `_` は識別子が当たり、名前の id（`i : _` の i）と同じく、関数に演算子を直接充てた解なし（R87）なので `!_`。印の中身（`-`・`!!`・`!`）に
// 依らないので、前置 `-` の算術の線（10-30）の外の答えで、`!!`・後置 `!` がまだ（V12）でも同じ所で返す。根拠：U [2026-11-09 13:18:07 2617ea04]「他方で括らないというなら、
// 識別子が当たるよね。」と R87。値は、前の綴りの同じ源（void に印。U〔答え〕[2026-10-28 00:17:32 438d5b1a]「単項の -_・!!_・_! は _」、前の綴り）で repo の 3283f019 が出していた値と同じ
// （`-_ 5` は 5）。印に否定の `!` が混ざる物（`!-_`）は、否定がまだなので今のまま止まる。名前の芯（`i : _` ⏎ `-i`）も今のまま止まる（V12、定義の名前の芯）。
function idMarked(t) {
  const c = t.core;
  const own = c.c === "unit" && !!c.nId && t.pre.length > 0 && t.pre[t.pre.length - 1] === "!";
  if (!own && !bracketedId(c)) return false;
  const marks = own ? t.pre.slice(0, -1) : t.pre;
  return marks.length + t.post.length > 0 && marks.every((p) => p === "-" || p === "!!") && t.post.every((p) => p === "!");
}
// 書いた `_`（id）だけの項（内部の綴りで前置 `!` 1つと印 nId の核）。
const isIdAtom = (t) => !!t && t.type === "atom" && t.pre.length === 1 && t.pre[0] === "!" && !t.post.length && t.core.c === "unit" && !!t.core.nId;
// 芯が、id だけを1行で括った物か（`(_)`・`[[_]]`）。
function bracketedId(c) {
  if (c.c !== "bracket" || c.rows.length !== 1) return false;
  const t = singleTerm(c.rows[0]);
  return isIdAtom(t) || (bareAtom(t) && bracketedId(t.core));
}

// 芯が算術の線の内か：字面・`!_`・仮引数・定義の見えない名前と、それを算術の中置でつないだ物、それを1つ括った物。定義の見えない名前は、取り込みの無い範囲なら
// 未定義の名前で値は `!_`（R21、known）、取り込みのある範囲なら lookup が V12 のまだで止める。
function arithCore(cx, c, env) {
  switch (c.c) {
    case "lit":
    case "unit":
      return true;
    case "name":
      return isParam(env, c.name) || !cx.defs.has(c.name);
    case "bracket":
      return c.rows.length === 1 && arithTerm(cx, singleTerm(c.rows[0]), env);
    default:
      return false;
  }
}

function arithTerm(cx, t, env) {
  if (!t) return false;
  if (t.type === "infix") return ARITH.has(t.sym) && arithTerm(cx, t.left, env) && arithTerm(cx, t.right, env);
  return !t.post.length && t.pre.every((p) => p === "-") && arithCore(cx, t.core, env);
}

function isParam(env, name) {
  for (let e = env; e; e = e.parent) if (e.vars.has(name)) return true;
  return false;
}

function literal(cx, text, line) {
  if (!cx.whole && /^-?[0-9]+(\.[0-9]+)?$/.test(text)) return Number(text);
  if (!/^-?[0-9]+$/.test(text)) throw notYet(`字面 \`${text}\`（${cx.whole ? "数は 10 進の Int だけ" : "数はプレフィックスの無い物だけ"}）`, line);
  const n = BigInt(text);
  if (n < INT_MIN || n > INT_MAX) throw notYet(`Int に入らない字面 \`${text}\``, line);
  return n;
}

// 括りの中身の点なし（evalTerm の括りの門）。区間の形の項か。
const hasMissing = (t) => !t || (t.type === "infix" && (hasMissing(t.left) || hasMissing(t.right)));
// 前置・後置の点なしの項：値の前置の印1つ（`-`・`!`・`!!`）か後置の `!` 1つと、核の書いた `_` だけ（`-_`・`!_`・`!!_`・`_!`、点なしの席）。席の外の `_`（内部で前置 `!` を足した id、印 nId）は除く。
// resolve.js の同じ名前の形の写し（import すると V1 の口が増えるので写す）。芯を括った `-(_)` は核が括りなので入らない（V5）。
const VALUE_PREFIX = new Set(["-", "!", "!!"]);
const valueMarkUnit = (t) =>
  !!t && t.type === "atom" && t.core.c === "unit" && !t.core.nId && t.pre.length + t.post.length === 1 &&
  ((t.pre.length === 1 && VALUE_PREFIX.has(t.pre[0])) || (t.post.length === 1 && t.post[0] === "!"));
// 行の中置（段1〜9）のどこかの被演算子が欠けているか（`[5 |]`・入れ子の `[3 | 2 +]`・`[5 ; 3 |]`）。並びの項は区間の形だけを見て、中の括りへは降りない（V12）。
const rowMissing = (r) => !r || (r.type === "op" ? rowMissing(r.left) || rowMissing(r.right) : r.terms.some(hasMissing));

// 値の演算子の被演算子は評価する所（R87）：関数は `!_`。並びは器の片でまだ。
function operandOf(v, line) {
  if (v instanceof Fn) return UNIT;
  if (v instanceof Seq) throw notYet("並びを値の演算子に当てる形（器の片）", line);
  return v;
}

const ARITH = new Set(["+", "-", "*", "/", "%", "^"]);
const ORDER = new Set(["<", "<=", ">", ">="]);
// 値の段が持つ中置（ほかは V12 のまだ）。
const INFIX = new Set([...ARITH, ...ORDER, "="]);

// 中置の被演算子を、評価する順に。括らない3項の比べの連鎖は3つ（真ん中の中置は項として走らせない）。速道（termNow）と生成器（evalTerm）が同じ1か所を使う。
const infixOperands = (t) => (ORDER.has(t.sym) && t.left.type === "infix" && ORDER.has(t.left.sym) ? [t.left.left, t.left.right, t.right] : [t.left, t.right]);

// 被演算子の値（operandOf の後）から中置の値（前の evalInfix の値の計算）。
function infixValue(cx, t, vals, line, env) {
  if (ARITH.has(t.sym)) return arith(cx, t.sym, vals[0], vals[1], line);
  if (ORDER.has(t.sym)) {
    // 括らない3項の連鎖（読む段が通すのは向きの揃った3項の範囲だけで、`<` と `<=`、`>` と `>=` は混ぜてもいい。2026-11-06 の寄せ5）：
    // 成り立てば真ん中、外れたら `!_`（R119、U 11-04。`0 <= 0 < 5` は 0、`0 <= 5 < 5` は `!_`）。
    if (vals.length === 3) {
      const [a, b, c] = vals;
      if (a === UNIT || b === UNIT || c === UNIT) return UNIT;
      return holds(t.left.sym, a, b) && holds(t.sym, b, c) ? b : UNIT;
    }
    const [a, b] = vals;
    // 成り立てば、最後に具体化される名前を含む辺で、並べば左（alpha2/README.md の「立った比べが返す辺」、利用者 2026-12-31。alpha1 の V6 はいつも左）。
    // 外れたら `!_`、どちらかが `!_` なら `!_`（U 11-04）。
    if (a === UNIT || b === UNIT) return UNIT;
    return !holds(t.sym, a, b) ? UNIT : rightIsLater(cx, t, env) ? b : a;
  }
  // Int の `=`（2026-11-06 の寄せ5、R119・V6）：`==` と同じ値で、等しければ左、違えば `!_`、どちらかが `!_` なら `!_`。
  // 連鎖（`1 = 1 = 1`）は左の背骨の左畳みで、全部等しければその値、どこかが違えば `!_`。並び・番地・文字の `=` は V12 のまま（並びは operandOf が止める）。
  // 等しい Int は同じ値なので、どちらの辺を返しても変わらない（`==` も）。
  const [a, b] = vals;
  if (a === UNIT || b === UNIT) return UNIT;
  return a === b ? a : UNIT;
}

// 立った2項の比べ t の答えが右の辺か。木と束ねた順だけで決まるので、節ごとに1度だけ数える。
const laterSides = new WeakMap();
function rightIsLater(cx, t, env) {
  let right = laterSides.get(t);
  if (right === undefined) laterSides.set(t, (right = lastBound(cx, t.right, env) > lastBound(cx, t.left, env)));
  return right;
}
// 木に出る名前のうち、最後に具体化される物の順（辺の中の関数が自分で束ねた名前は除く）。名前が無ければ 0。
function lastBound(cx, tree, env) {
  let last = 0;
  const todo = [[tree, []]];
  while (todo.length) {
    const [x, own] = todo.pop();
    if (!x || typeof x !== "object") continue;
    if (x.c === "name") last = Math.max(last, own.includes(x.name) ? 0 : boundAt(cx, x.name, env));
    else if (x.type === "op" && x.sym === "?") todo.push([x.right, [...own, ...((x.left && x.left.terms) || []).map(bareName)]]);
    else for (const y of [x.left, x.right, x.core, ...(x.terms || []), ...(x.rows || [])]) todo.push([y, own]);
  }
  return last;
}
// 名前が具体化される順：`:` の名前は 1、仮引数は 2 からで、外の関数の口が先、同じ関数の中では前の口が先。単位の名前は並びに何も足さないので 0（`0 < 5 nope` は `0 < 5`）。
function boundAt(cx, name, env) {
  for (let e = env; e; e = e.parent) {
    if (!e.vars.has(name)) continue;
    let n = 2 + [...e.vars.keys()].indexOf(name);
    for (let o = e.parent; o; o = o.parent) n += o.vars.size;
    return n;
  }
  return unitName(cx, name) ? 0 : 1;
}
// 木を見れば単位と分かる名前か：未定義の名前（`!_`、R21）と、右辺が恒等射と単位の名前だけの名前（`i : _`・`j : i i`、R74）。
function unitName(cx, name, seen = []) {
  const d = cx.defs.get(name);
  const only = (row) =>
    !!row && row.type === "seq" &&
    row.terms.every((t) => isIdAtom(t) || (bareAtom(t) && (t.core.c === "name" ? unitName(cx, t.core.name, [...seen, name]) : t.core.c === "bracket" && t.core.rows.length === 1 && only(t.core.rows[0]))));
  return !d || (!seen.includes(name) && only(d.rhs));
}

function holds(sym, a, b) {
  return sym === "<" ? a < b : sym === "<=" ? a <= b : sym === ">" ? a > b : a >= b;
}

// 算術（V5）。`!_` は両側の単位（`!_ - 2` は 2）。0 で割ると `!_`。
function arith(cx, sym, a, b, line) {
  if (a === UNIT) return b;
  if (b === UNIT) return a;
  const none = (why) => (notice(cx, why, line), UNIT);
  if ((sym === "/" || sym === "%") && Number(b) === 0) return none("zero-division");
  switch (sym) {
    case "+":
      return fits(cx, a + b, line);
    case "-":
      return fits(cx, a - b, line);
    case "*":
      return fits(cx, a * b, line);
    case "/":
      return fits(cx, a / b, line); // Int の割り算は 0 へ切り捨て（BigInt の `/`）
    case "%":
      return fits(cx, a % b, line); // 符号は割られる数
  }
  if (!cx.whole) {
    const r = power(a, b);
    return Number.isNaN(r) ? none("no-operation") : r; // 負の底の整数でない冪と、0 の負の冪
  }
  if (b < 0n) return none("no-operation"); // Int の、負の指数の冪
  if ((a > 1n || a < -1n) && b > 63n) return none("int-overflow");
  return fits(cx, a ** b, line);
}

function negate(cx, v, line) {
  return v === UNIT ? UNIT : fits(cx, -v, line);
}

function fits(cx, r, line) {
  if (cx.whole && (r < INT_MIN || r > INT_MAX)) {
    notice(cx, "int-overflow", line);
    return UNIT;
  }
  return r;
}

// 実引数を深く比べる（同じ呼び出しを見つける、callFn）。関数は同じ値の時だけ等しいと見る（違う値でも同じ関数でありうるので、輪を見落とす側に倒れる）。
function deepEqual(a, b) {
  if (a instanceof Seq || b instanceof Seq) {
    return a instanceof Seq && b instanceof Seq && a.items.length === b.items.length && a.items.every((x, i) => deepEqual(x, b.items[i]));
  }
  return a === b;
}
