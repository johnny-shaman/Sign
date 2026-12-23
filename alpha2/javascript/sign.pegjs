{
  // 状態管理（Depth）はLexerの前処理に完全に委譲したため、
  // グローバルな変数は一切不要になりました。

  // **絶対値・ノルムの囲みのすぐ中には定義を置けない**（利用者 2026-10-17）。`:` は名前を付ける定義（メタ）で、
  // 値を返す射ではないので、`|_|`（数 → 数）の域にも `||_||`（器 → 数）の域にも入らない。括りの中に入れた
  // 構造体（`|[x : 1] ' x|`）は値なので通す——括りは印つきの1つの項なので、行の上には `:` が出てこない。
  function refuseDefineInEnclosure(exprs, name) {
    if (exprs.some((line) => Array.isArray(line) && line.includes(":"))) {
      error(`${name} の囲みの中には定義（\`:\`）を置けません。\`:\` は名前を付ける定義で値を返さないので、${name} の域に入りません。`);
    }
  }

  // 項の並びを行（語の平たい配列）にする。
  function rowOf(items) {
    return items.map((x) => x[0]).flat();
  }

  // 括りの項（Term が括りを返す形：印 BRACKET_ の1項を1段包む）と、その書き始めの位置。
  function bracketItem(piece) {
    const inner = rowOf(piece);
    if (options.rowAt) options.rowAt.set(inner, piece[0][1]);
    return [[[`"BRACKET_"`, [inner]]], piece[0][1]];
  }
  const opWord = (it) => typeof it[0] === "string";

  // 行の形（alpha2）。並べた項を括りにする所が2つある（段は演算子表の 10・10.1、利用者 2026-12-23・12-24）：
  // - **空白2つ以上の余積**（演算子表の 10）。比較演算と空白1つの余積より緩いので、`+ 2  * 4  5` は `[+ 2] [* 4] 5`
  //   と同じ行になる（groupItems）。
  // - **比較演算**（`<`・`<=`・`=`・`>=`・`>`・`!=`、演算子表の 10.1。`==`・`!==` は段 8 のまま）。空白2つ以上より強く、空白1つの
  //   余積より緩いので、比較の両側は空白1つの並びを丸ごと取る：`inc 4 < 5` は `[inc 4] < 5`（compareItems）。
  // 空白2つ以上の組の中で比較の辺を括り、その後で組を括る（`x + 1  inc 1 < 9` は `[x + 1] [[inc 1] < 9]`）。
  // どちらも、書いた括りと同じ行を作る（括りの意味は付け替えない）。
  function shapeRow(items, seps) {
    if (seps.includes("group")) return rowOf(groupItems(items, seps));
    return rowOf(hasCompare(items) ? compareItems(items) : items);
  }
  const hasCompare = (items) => items.some((it) => opWord(it) && options.compareAt && options.compareAt(it[0]));

  // 空白2つ以上の組。空白2つ以上より緩い中置の演算子（options.groupCut、`:`・`?`・`,`・`==` など）は組を切らない——行をその演算子で
  // 切り、切った内を空白2つ以上で組に分ける（`1 2  3 4 , 5  6` は `[1 2] [3 4] , 5 6`）。比較演算は空白2つ以上より強いので組を切らず、
  // 組の中で比較の辺を括る（`1 2  3 < 4` は `[1 2] [3 < 4]`）。項が2つ以上の組は括りにし、項が1つの組はそのまま置く（利用者の例の `5`）。
  // 緩い演算子の隣の空白2つは組の境にならない（`f : x ?  x + 1` は `f : x ? x + 1`）。
  function groupItems(items, seps) {
    const cut = options.groupCut;
    if (!cut) error("空白2つ以上の余積を読むには、空白2つ以上より緩い中置の演算子を見分ける options.groupCut が要ります。");
    const out = [];
    // 今の切った内の組。切った内に組が1つしか無ければ（空白2つ以上が緩い演算子の隣にしか無ければ）、括らずに置く。
    let groups = [[]];
    const endPiece = () => {
      const real = groups.filter((g) => g.length).map((g) => (hasCompare(g) ? compareItems(g) : g));
      for (const g of real) {
        if (real.length >= 2 && g.length >= 2) out.push(bracketItem(g));
        else out.push(...g);
      }
      groups = [[]];
    };
    items.forEach((it, i) => {
      if (opWord(it) && cut(it[0])) {
        endPiece();
        out.push(it);
        return;
      }
      if (i > 0 && seps[i - 1] === "group" && groups[groups.length - 1].length) groups.push([]);
      groups[groups.length - 1].push(it);
    });
    endPiece();
    return out;
  }

  // 比較の辺。並び（行か、空白2つ以上の組の1つ）を、比較演算（options.compareAt）と、それより緩い中置の演算子（options.groupCut）で
  // 切り、比較演算の隣の切れ端のうち、空白1つの余積の項が2つ以上ある物を括りにする。余積の項は、空白1つより強い中置
  // （options.tightInfix、`+`・`'`・`~` など）で繋がった語を1つに数える（`x + 1 < 3` の左は1項なので括らない。木は alpha1 と同じ）。
  // 比較演算の隣でない切れ端（`f : inc 4` の右）は触らない。
  function compareItems(items) {
    const cmp = (it) => !!it && opWord(it) && options.compareAt(it[0]);
    const cut = (it) => cmp(it) || (opWord(it) && options.groupCut(it[0]));
    const tight = (it) => opWord(it) && options.tightInfix && options.tightInfix(it[0]);
    const terms = (piece) => {
      let n = 0;
      let joined = false;
      for (const it of piece) {
        if (tight(it)) {
          joined = true;
          continue;
        }
        if (!joined || n === 0) n++;
        joined = false;
      }
      return n;
    };
    const out = [];
    let piece = [];
    let before = null;
    const flush = (after) => {
      if (piece.length && (cmp(before) || cmp(after)) && terms(piece) >= 2) out.push(bracketItem(piece));
      else out.push(...piece);
      piece = [];
    };
    for (const it of items) {
      if (cut(it)) {
        flush(it);
        out.push(it);
        before = it;
      } else piece.push(it);
    }
    flush(null);
    return out;
  }
}

Start = Program

// 空白・改行の定義
// !! スペースは「見た目の区切り」ではなく「コプロダクト演算子そのもの」である !!
// 1つ以上の半角スペース = Sign言語におけるコプロダクト（余積）演算子
// この「演算子としてのスペース」が Expression 層でフラットリストを生成し、
// Shunting Yard（演算子テーブル）に渡される入力となる。
// coproduct operator。`&"\x02"` は、演算子の直後に空白なしで字下げのブロックが続くケースを先読みで許容する（\x02 自体は
// 消費しない、Block 側が消費する）。値や語の直後に字下げのブロックを置くこと（ブロックを余積の項にすること）は、
// 前処理（lexer.js の refuseBlockAfterValue）が名指しで断るので、ここへは来ない。
__ = " "+ { return null; } / &"\x02" { return null; }
// 空白2つ以上の余積（alpha2、演算子表の 10）。前処理（lexer.js の markGroupSpaces）が行の中の空白2つ以上を " \x1D " に替えて渡す
// （separateInfix が中置の前後に空白を足すので、ここでは幅を数えられない）。
___ = " "* "\x1D" " "* { return "group"; }
// 項の間。空白2つ以上を先に試す。
Sep = ___ / __
_  = " "* { return null; } // optional (used only at line edges)
_e = (" " / EOL)* { return null; } // ブロックの縁（`[` の直後・`]` の直前）。ここだけ EOL を許す
// **行の区切りは CR だけである**（preprocessor.md §0）。前処理の最初の走査が、`\` の直後の改行を LF
// （文字の改行）に、それ以外を CR（処理の区切り）に分けて渡す。LF は `charactor` が `\` と組んで取る。
// 行頭も物理的な列ではなく「ファイルの先頭か、直前が CR」である——列で見ていたので、`\` + 改行の次の
// 行が0列目だと区切りにもなり、値が黙って変わっていた。
SOL = &{ const o = location().start.offset; return o === 0 || input[o - 1] === "\r"; }
EOL = "\r"
EOF = !.

// string_and_comment.md §2「先読みルール」: **行頭のバッククォートは、閉じの直後が
// 後置演算子か空白のときだけ式になる。それ以外はすべてコメントである。**
//
// 判別子を「後続があるか」から「閉じの直後が演算子か」へ狭めた。前者だと、散文の中で
// バッククォートを閉じただけの行まで式になってしまう——書き手から見れば明らかに
// コメントなのに、偶数個書くと構文エラーになっていた。言語の構文を説明するのが
// コメントの仕事である以上、その構文を引用できないのは実際に困る。
//
// 行頭から文字列で始まる式は、インポート（@）か連結（空白）である。散文では最初の
// 閉じバッククォートの直後は引用したい中身（非空白）なので、そこで分かれる。
//
// 否定先読みの中でバッククォート自身を文字クラスから除くのは変わらない。PEG の * は
// バックトラックしないので、除かないと走査が行末まで食い尽くして閉じを見つけられない。
comment = SOL "`" !([^\r\n`]* "`" [@~! ]) [^\r\n]* (EOL / EOF) { return null; }

// --- プログラムと行 ---
// コードとコメントが同じファイルに混在できるよう、行ごとに comment / Line のどちらでも
// 受け付ける（以前は「全部コードの行」か「全部コメントの行」かの二者択一だったため、
// 1行でもコメントが混ざると即パースエラーになっていた）。commentは`{ return null; }`
// ——Unit相当——を返すため、asListがUnitをリスト構築からフィルタするのと同じ考え方で、
// 最後にnullを除外する。
Program = lines:(SOL @(comment / Line) EOL*)* EOF { return lines.filter((l) => l !== null); }

Line
  = _ expr:Expression _ { return expr; }

// --- コプロダクト（空白）によるフラットリスト化の核心 ---
// スペース区切りの Term 列を「フラットな配列」として返す。
// この配列が Shunting Yard（演算子テーブル）への入力となる。
// 意味解決（apply/compose/concat の区別）はこの後の意味論フェーズで行う。
Expression
  = head:TermAt tail:(s:Sep t:TermAt { return [s, t]; })* {
      // 【修正済み】soloかどうかに関わらず常にflat()する（Termの返り値のwrapルールと対にするため。
      // 以前はsolo時にflat()をスキップしており、Blockが唯一の項の場合とそうでない場合とで
      // 結果の構造が一貫しなかった）。
      const items = [head, ...tail.map((x) => x[1])];
      // 空白2つ以上と比較演算（alpha2）の所は、並べた項を括りにする（shapeRow）。
      const seps = tail.map((x) => x[0]);
      const row = shapeRow(items, seps);
      // 行の書き始めの位置（resolve.js が断りに元のソースの行を持たせる、R127）。渡さない呼び手（前段だけの試験）には何もしない。
      if (options.rowAt) options.rowAt.set(row, offset());
      // 行の中の `?` の語の位置（左から順）。resolve.js が、行頭の `?` の行（仮引数のブロックか定義の行の下の `?` の行）に書いた本体の行を引く（R127）。
      if (options.qAt) {
        const qs = items.filter((x) => x[0] === "?").map((x) => x[1]);
        if (qs.length) options.qAt.set(row, qs);
      }
      return row;
  }
// 項とその書き始めの位置（Expression が `?` の語の位置を控える）。
TermAt = t:Term { return [t, offset()]; }

// --- 密着結合（Syntax = Type）の要 ---
// スペースなし = 同一 Term 内 = 「密着」
// これにより、同じ記号でもスペースの有無だけで役割が変わる：
//   @x   → 前置（@_ として記号化）: スペースなしで core の左に密着
//   x @ y → 中置: スペースありで Expression 層のコプロダクト列に入る
//   x@   → 後置（_@ として記号化）: スペースなしで core の右に密着
// 前置記号は末尾に "_" を付与、後置記号は先頭に "_" を付与することで
// Shunting Yard がフラットリスト内での役割を一意に識別できる。
Term
  = pre:Prefixes core:Core post:Postfixes {
      // プレフィックスもポストフィックスもない場合
      if (pre.length === 0 && post.length === 0) {
          // 【修正済み】coreが配列（Block）の場合、Expression側の.flat()で
          // 中身が漏れないよう1階層ラップする。（以前はcoreをそのまま返しており、
          // Blockが他の項と同じExpression内に混在すると flat() で中身が漏れるバグがあった）。
          return Array.isArray(core) ? [core] : core;
      }
      
      // 密着している場合はフラットな配列として返す
      // Expression層の flat() によって全体のリストに溶け込みます
      return [...pre, core, ...post];
  }
  / operator

// 前置演算子には後ろに "_" を付与（例: "@" → "@_"）
// → Shunting Yard が「この @ は前置」と識別できる
Prefixes
  = pre:prefix* { return pre.map(p => p + "_"); }

// 後置演算子には前に "_" を付与（例: "@" → "_@"）
// → Shunting Yard が「この @ は後置」と識別できる
Postfixes
  = post:postfix* { return post.map(p => "_" + p); }

Core
  = Block
  / Atom

// --- 空間的配置（ネスト構造） ---
// **括りには「括り」の印を付ける。** 印が無いと、括りの中身（行の配列）と行そのものが同じ形の配列になり、
// どちらなのかは根からの深さでしか分からなかった。`[...]`・`{...}`・`(...)` の意味は1つなので
// （利用者 2026-08-05「カッコの意味って統一されているから種類を問うていない」）、種類は残さず印は1つにする。
Block
  = "[" _e exprs:Expressions _e "]" { return [`"BRACKET_"`, exprs]; }
  / "{" _e exprs:Expressions _e "}" { return [`"BRACKET_"`, exprs]; }
  / "(" _e exprs:Expressions _e ")" { return [`"BRACKET_"`, exprs]; }
  // 空ブロック（`[]` / `{}` / `()`）。`_ = []`——空の器と単位は同じものであり、
  // `none : []` のように書けなければならない
  // （guide/example.sn 37行目）。Expressionsは1個以上を要求するため、非空の
  // 選択肢の「後ろ」に空専用の選択肢を置いて拾う（PEGは順序付き選択なので、
  // 非空の解釈が先に試される順序は変わらない）。
  / "[" _e "]" { return [`"BRACKET_"`, []]; }
  / "{" _e "}" { return [`"BRACKET_"`, []]; }
  / "(" _e ")" { return [`"BRACKET_"`, []]; }
  // ノルム（要素数）。**囲みの区別は空白の位置が決める**——絶対値（`|x|`）とまったく
  // 同じ規則である。密着していれば囲み、空白で区切られていれば中置演算子
  // （`||` は tier 22 の `bit_or`）：
  //
  //   ||xs||     ノルム（要素数）
  //   a || b     ビット毎の論理和
  //
  // 絶対値と分けるのは、**1要素の器が存在しない**からである。`[5] ≅ 5` なので `|[5]|` を
  // 絶対値と読むと 5、要素数と読むと 1 になり、同じ記号が長さ1で意味を変える
  // ——`count : xs ? |xs|` が `[7]` に対して 7 を返していた。数学のノルム記法（二重線）に
  // 揃えれば、どちらも曖昧さなく書ける（`|5|` は 5、`||5||` は 1）。
  //
  // **絶対値より先に試す。** 後だと `||5||` が `|` + `|5|` + `|` に読めてしまう。
  / "||" exprs:Expressions "||" &(__ / EOL / EOF / "]" / "}" / ")" / "\x03") { refuseDefineInEnclosure(exprs, "`||…||`"); return [`"NORM_"`, exprs]; }
  / "|" exprs:Expressions "|" &(__ / EOL / EOF / "]" / "}" / ")" / "\x03") { refuseDefineInEnclosure(exprs, "`|…|`"); return [`"ABS_"`, exprs]; }
  // Lexerが挿入した制御用ASCIIコードによるインデントブロックの切り出し
  // ※実際のLexerの実装に合わせて "\x02", "\x03" は変更してください
  // 【修正済み】以前は ...exprs と展開しており、bracket系(exprsをそのまま返す)より
  // 保護膜が1階層薄く、Expressionの.flat()で他の項と混在した際に中身が漏れる原因に
  // なっていた。exprs を展開せず1つの要素として保持することで、bracket系と同じ
  // 「1階層の保護」に揃える。
  / "\x02" _ exprs:Expressions _ "\x03" { return [`"INDENT_"`, exprs, `"_DEDENT"`]; }

// ブロック内で使われる複数行の式
Expressions
  = head:Expression tail:(EOL _ @Expression)* {
      return [head, ...tail].filter(e => e !== null);
  }

// --- 値（Atom）の定義（既存の正規表現ルールを踏襲） ---
Atom
  = string / charactor / address / register / unicode / number / identifier / unit

string = $("`" [^`\r\n]* "`")
// `\` の直後の1文字。**CR は取らない**——CR は処理の区切りであって文字ではない（値としての CR は `0u000D`
// でだけ書ける、preprocessor.md §0）。`.` のままだと、前処理と文法の判断が食い違ったときに CR が
// 黙って値へ紛れ込んでいた。
charactor = $("\\" [^\r])
number = $("-"? [0-9]+ "."? [0-9]*)
address = $([0-9]+ "x" Hex+)
register = $("0r" Hex+) / $("0b" ("0" / "1")+)
unicode = $([0-9]+ "u" Hex+)
// `_` の後に1文字以上続けば識別子（`_x`、`__` も）。`__` は言語に無く、ただの識別子である。
identifier = id:( $([a-zA-Z][a-zA-Z0-9_]*) / $("_" [a-zA-Z0-9_]+) ) {return `<${id}>`}
Hex = [0-9a-fA-F]
// 単位は `_` だけである。穴になるかどうかは書いた位置で決まり、それは意味解析の仕事なので、
// 文法は字面を1つの形で返すだけにする。
unit = "_"

// --- 演算子・記号（前置・後置・中置の振る舞い解決はShunting Yardへ） ---
prefix
  = "###" / "##" / "#" / $("-" &(Block / identifier / unit)) / "~" / "!!" / "!" / "$" / "@"

postfix
  = "!" / "~" / "@"

operator
  = $[!"#$%&'\-=^~\|@;+:*,<>/?]+
