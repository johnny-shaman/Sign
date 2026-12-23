/**
 * Sign言語 演算子テーブル (正引き・逆引き)
 * `operator_table.md` に基づく定義
 */

// 逆引き用: 優先順位順の配列 (precedens順)
// 配列のインデックスがそのまま優先順位 (precedence) を表します。インデックス0は未使用。
export const OPERATOR_BY_PRECEDENCE = [
  { // 1
    '\\n': { position: 'infix', name: 'newline' },
    '#': { position: 'prefix', name: 'export_internal' },
    '##': { position: 'prefix', name: 'export_external' },
    '###': { position: 'prefix', name: 'export_pin' },
  },
  { // 2
    ':': { position: 'infix', name: 'define' },
  },
  { // 3
    '?': { position: 'infix', name: 'lambda' },
  },
  { // 4
    '#': { position: 'infix', name: 'output' },
  },
  { // 5
    ';': { position: 'infix', name: 'xor' },
  },
  { // 6
    '|': { position: 'infix', name: 'or' },
  },
  { // 7
    '&': { position: 'infix', name: 'and' },
  },
  { // 8
    '===': { position: 'infix', name: 'same' },
    '==': { position: 'infix', name: 'equal' },
    '!==': { position: 'infix', name: 'not_equal' },
  },
  { // 9
    ',': { position: 'infix', name: 'product' },
  },
  { // 10: 空白2つ以上の余積（operator_table.md の 10、利用者 2026-12-23）。比較演算と空白1つの余積より緩い。
    '  ': { position: 'infix', name: 'group' },
    // 比較演算（operator_table.md の 10.1、利用者 2026-12-24）。空白2つ以上より強く、空白1つの余積より緩いので、比較の両側は空白1つの並びを丸ごと取る（`inc 4 < 5` は `[inc 4] < 5`）。
    '<': { position: 'infix', name: 'less', precedence: 10.1 },
    '<=': { position: 'infix', name: 'less_equal', precedence: 10.1 },
    '=': { position: 'infix', name: 'assign_equal', precedence: 10.1 },
    '>=': { position: 'infix', name: 'more_equal', precedence: 10.1 },
    '>': { position: 'infix', name: 'more', precedence: 10.1 },
    '!=': { position: 'infix', name: 'not_equal', precedence: 10.1 },
    // 空白1つの余積（適用、リスト構築等）は 10.2（空白1つの解決順の 10.2〜10.7 は operator_table.md ※6）。
    ' ': { position: 'infix', name: 'coproduct', precedence: 10.2 },
  },
  { // 11
    '~': { position: 'infix', name: 'range' },
    '~+': { position: 'infix', name: 'range_arithmetic' },
    '~-': { position: 'infix', name: 'range_arithmetic_rev' },
    '~*': { position: 'infix', name: 'range_geometric' },
    '~/': { position: 'infix', name: 'range_geometric_rev' },
    '~^': { position: 'infix', name: 'range_power' },
  },
  { // 12: 空の段（比較演算は段 10 の上の 10.1 へ移った、利用者 2026-12-23・12-24。配列の添字が段の番号なので、ほかの段の番号を保つために残す）
  },
  { // 13
    '+': { position: 'infix', name: 'add' },
    '-': { position: 'infix', name: 'sub' },
  },
  { // 14
    '*': { position: 'infix', name: 'mul' },
    '/': { position: 'infix', name: 'div' },
    '%': { position: 'infix', name: 'mod' },
  },
  { // 15
    '^': { position: 'infix', name: 'pow' },
  },
  { // 16
    // 囲みはここには居ない。自己完結しているので優先順位を持たず、ブロックと同じ段にある。
  },
  { // 17
    "'": { position: 'infix', name: 'get_prop' },
    '@': { position: 'infix', name: 'get_at' },
  },
  { // 18
    '<<': { position: 'infix', name: 'bit_shift_left' },
    '>>': { position: 'infix', name: 'bit_shift_right' },
  },
  { // 19
    '||': { position: 'infix', name: 'bit_or' },
  },
  { // 20
    ';;': { position: 'infix', name: 'bit_xor' },
  },
  { // 21
    '&&': { position: 'infix', name: 'bit_and' },
  },
  { // 22
    '!': { position: 'postfix', name: 'factorial' },
    '~': { position: 'postfix', name: 'expand' },
    '@': { position: 'postfix', name: 'import' },
  },
  { // 23
    '~': { position: 'prefix', name: 'continuous' },
    '!': { position: 'prefix', name: 'not' },
    '$': { position: 'prefix', name: 'address' },
    '@': { position: 'prefix', name: 'input' },
    '!!': { position: 'prefix', name: 'bit_not' },
    '-': { position: 'prefix', name: 'negate' }, // 仕様書に明記は無いが事実上の前置演算子
    '><': { position: 'prefix', name: 'reverse' },
  },
  { // 24
    // **囲みはすべてここに居る。** 自己完結しているので優先順位は参照されない
    // ——`pass2` は囲みの tier を一度も引かない（文法が先にブロックへ畳む）。
    // 絶対値だけ別の段に書かれていたのは帳簿のズレで、実装は最初からここと同じ挙動だった。
    '(...)': { position: 'enclosure', name: 'block_paren' },
    '{...}': { position: 'enclosure', name: 'block_brace' },
    '[...]': { position: 'enclosure', name: 'block_bracket' },
    '|...|': { position: 'enclosure', name: 'abs' },
    '||...||': { position: 'enclosure', name: 'norm' },
  },
  { // 25
    '\t': { position: 'prefix', name: 'indent' },
  },
  { // 26
    '\\': { position: 'prefix', name: 'escape' },
  }
];

// 正引き用: 記号をキーとした辞書型 (symbol -> definitions array)
// 逆引きの配列から動的に生成する
export const OPERATOR_DICT = {};

// 配列の添字は 0 始まりで、段の番号は添字＋1（ja-jp の写しと同じ直し）。前は `prec = 1` から始め、添字をそのまま段にしていたので、
// 段 1（改行・前置の export）が登録されず、ほかの段も1つ小さい値になっていた。段 10 の上の番号（10.1・10.2）を明示で置くので揃えた。
for (let prec = 0; prec < OPERATOR_BY_PRECEDENCE.length; prec++) {
  const opsAtPrec = OPERATOR_BY_PRECEDENCE[prec];
  if (!opsAtPrec) continue;

  for (const symbol in opsAtPrec) {
    if (!OPERATOR_DICT[symbol]) {
      OPERATOR_DICT[symbol] = [];
    }
    // 元の構造と同等のオブジェクトを再構築して正引き辞書に追加
    OPERATOR_DICT[symbol].push({
      precedence: prec + 1,
      symbol: symbol,
      ...opsAtPrec[symbol]
    });
  }
}

/**
 * ユーティリティ: 多義的演算子（複数の position を持つか、enclosure として機能するもの）を取得する
 */
export function getPolysemousOperators() {
  const polysemous = new Set();
  for (const [symbol, defs] of Object.entries(OPERATOR_DICT)) {
    if (symbol === ' ' || symbol === '  ' || symbol === '\t') continue; // 空白系は除外
    const positions = new Set(defs.map(d => d.position));
    if (positions.size > 1 || positions.has('enclosure')) {
      polysemous.add(symbol);
    }
  }
  // 絶対値ブロック |...| の存在により、中置演算子の | も実質的に多義的な振る舞いをするため追加
  polysemous.add('|');
  return Array.from(polysemous);
}

/**
 * ユーティリティ: 純粋な中置演算子（中置機能しか持たないもの）を取得する
 */
export function getStrictInfixOperators() {
  const strictInfix = [];
  for (const [symbol, defs] of Object.entries(OPERATOR_DICT)) {
    // 空白は除外。また、| は絶対値ブロックと記号が被るため、自動空白挿入の対象外とする
    if (symbol === ' ' || symbol === '  ' || symbol === '|') continue;

    const positions = new Set(defs.map(d => d.position));
    if (positions.size === 1 && positions.has('infix')) {
      strictInfix.push(symbol);
    }
  }
  return strictInfix;
}

/**
 * ユーティリティ: Lexer用の正規表現生成器
 * strict infix のみを長い順にマッチさせる正規表現などを生成できる
 */
export function buildLexerRegex() {
  const escapeRegExp = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // 多義的演算子などを除いた、確実に前後に空白を挿入してよい演算子のリスト
  const strictInfix = getStrictInfixOperators();
  // 長い順にソート (例: !== が != や = より先にマッチするように)
  strictInfix.sort((a, b) => b.length - a.length);

  // 例: (!==|!=|==|<=|>=|<<|>>|\|\||;;|&&|~\+|~-|~\*|~\/|~\^|...)
  const infixPattern = strictInfix.map(escapeRegExp).join('|');

  // 今回はユーザーの `separateInfix` に合わせて、 `!!` などを保護対象に含める
  // （ユーザーの元の正規表現を踏襲しつつ、動的に生成する）
  const regexStr = `(\`[^\`\\r\\n]*\`|\`[^\\r\\n]*|"(\\\\.|[^"\\r\\n])*"|\\\\.|!!)|(${infixPattern})`;

  return new RegExp(regexStr, 'g');
}
