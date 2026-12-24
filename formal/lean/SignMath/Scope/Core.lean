import SignMath.Row

/-!
# N. `?` の左で積み、右で畳む：木・席・選び・大きい歩み（Mathlib を使わない）

1つの関数の木を置く。仮引数の並び `Params`（`?` の左）と、本体 `Body`（`?` の右）。
このファイルは、木の形と、本体の意味に依らない2つの関数（席の置き方 `seat` と、枝の選び
`caseVal`）と、本体の上の大きい歩み（`Eval`・`EvalArgs`・`EvalB`・`EvalArms`）と、その上の定理を
持つ。積みの機械は `Scope/Stack.lean` に、受ける側の定理は `Scope/Receive.lean` に置く。

`!_` は `Option` の `none` に置く（値の段の計算の `!_`。書いた `!_` は読む段が断る、R138）。
振り分けの演算 `andO`・`orO` と、口の段の消し `dropVoid`・行の模型 `row` は `Row.lean` の物を使う。

模型の範囲：
- 仮引数は、裸の口と既定値のある口の2つ。参照の口（括り）は入れない。
- 既定値の式は、前の席と字面と値の演算だけの式。呼び出しと Input の前置 `@` は入れない。
  値の演算は全域にする（既定値の式の答えが `!_` になる所は入れない）。
- `seat` は、評価する所（V4）での呼び出しの席の置き方を写す。何も受けていない関数は埋めない
  （R107）。0 口の関数（V12 のまだ）も、呼べば席の無い枠を作る。
- 並び `seq` は長さ2以上の約束（V2 の `[x] ≅ x`）を持ち、型には入れていない。約束は `Val.Long`
  （どの段の並びも長さ2以上）で書き、並びを受ける規則（`EvalArgs.cat`・`EvalArgs.catTilde`・
  `Eval.postTilde`・`Eval.callSeqLast`）はどれも前提に持つ。約束が立つのは、式に前置 `~` と参照の口が
  無いから。値の演算子と既定値の式の演算の答えと、外から来た枠（`frS` の形）の席の値が約束を
  満たすかは、その演算と枠次第。空の並び（R83）も入れない。
- `!_` が既定値のある口に当たるかは、前で消えた `!_` を除いて数える。R83 の「前から数えた位置」を
  こう数えるかは決まっていない（既定値の値は V12 のまだ）。割れる例は例の節に置く。
  `seat_front` と `row_eq_seat_bare` は、`!_` の無い実引数か裸の口だけの話で、この数え方に依らない。
- 枝の選び `caseVal` は 11-19 の枝の決め（問いと選択肢の文が主の Claude の物の問い
  「枝にも「潰すのは境目だけ」を当てる？」に U〔答え〕[2026-11-19 22:28:23 00bff48a]「枝にも当てる」。
  仕様・実装はまだ）に従う。仕様の V8・R128 は、値が `!_` の枝を次へ進める読み（鎖 `chainVal`）で
  書かれていて、2つが割れる所は `case_ne_chain_iff` が名指す。
- 既定の行は最後の裸の1行（R130）で、式にする。腕の無い `cases`（Sign では手続きになる）は、
  模型は許すが Sign の形でない。
- 素の口の繋ぎ（問1 の繋ぎ）：問い「問1：素の口や、最後でない括りの口に並び（List・String・名前で
  運んだ器）が来たら、どう受ける？」に U〔答え〕[2026-11-20 11:17:34 9f9fd58f]「1」（選択肢の文は主の
  Claude の物：素の口に来た並びは先に要素へ繋ぎ、口が前から取る）。席の実引数は、繋いだ後の列とする。
  問い「下の定義で、1〜4 をそれぞれ Y か N で返してくれる？」（定義 `vs : 1 2`・`add : x y ? x + y`・
  `pp : x ? x x`・`pa : a ? add a`。項の文は主の Claude の物で、1「`add (pp 3)` は `6`」・
  2「`add (pp 3)` は `!_` と warning」・3「`pa ~vs` は `3`」・4「`pa ~vs` は `!_` と warning」）に
  U〔答え〕[2026-11-29 23:47:47 c05aba40]「1 Y / 4 Y」。模型の `add (pp 3)` は 6（`add_pp3`）。
  模型が繋ぐのは次の2つで、どちらも呼ぶ関数が裸の口だけの時に限る。
  - 実引数の根が呼び出し（`.call`）で、答えが1階の並び（`EvalArgs.cat`）。
  - 根が呼び出しの実引数に後置 `~` を付けて、1段下ろした並びが1階（`EvalArgs.catTilde`）。
- 後置 `~`（`postTilde`）は1段下ろす：主の Claude の読み（2階の物の `m~` は値の段の中で1段動く）に
  U〔答え〕[2026-11-20 20:47:58 9f9fd58f]「1」。いつも1段で、見え方は受け手：問いと選択肢の文が主の
  Claude の物の U〔答え〕[2026-11-26 20:52:46 a30caddc]「1」。仕様の R51（撒く流れ）とは割れる。
  - 評価する所では、2階以上の並びを1段下ろした並び（`Eval.postTilde`・`lower1`）。
  - 根が呼び出しの実引数では、下ろした並びが1階なら、呼ぶ関数が裸の口だけの時に、その要素を繋ぐ
    （`EvalArgs.catTilde`）。1階の並びは下ろしても変わらない。`?` の関数の口では、1階の `xs~` は xs と
    同じで知らせは無い：U〔答え〕[2026-11-20 20:52:42 9f9fd58f]「1 だけど、メッセージは要らないと思う。」
    （選択肢の文は主の Claude の物）。模型がこれを写すのは、根が呼び出しの実引数（`Receive.lean` の
    `tilde_flat_port`）で、模型の `add (pp 3)~` は 6（`add_pp3_tilde`）。仮引数の名前の `a~` には規則を
    置かない（`add a~`）。
- 席の並びを最後の実引数に置いた呼び出し（`Eval.callSeqLast`）：実引数の列の最後が、席が並びを持つ
  仮引数の名前で、前の実引数に導出があり、呼ぶ関数が裸の口だけで、前の実引数の値から `!_` を除いて
  数えた残りの口（R83：裸の口に来た `!_` は口を使わない）が2つ以上なら、答えは `!_`。上の問いの 4 の
  `pa ~vs`（本体 `add a`）の形で、模型の枠 `frS` の `add a` は `!_`（`add_a`）。
  - 規則は、席の並びの読み3つ（(a) `~vs` は解けない包みで口1つ、(b) 裸の仮引数は1項、(c) 長さの
    見えない器）のどれでも `!_` になる形に限って置く。(c) の出どころは、問い「問3 は、この言い直した
    1 でいい？」に U〔答え〕[2026-11-20 20:03:57 9f9fd58f]「1」（言い直した 1 の文は主の Claude の物で、
    2つ以上の素の口の所は「長さの見えない器は括りの口で受ける物とする。2つ以上の素の口に来たら、書いた
    所で `!_` を返して、「括りの口で受けて」という warning を出す」）。どの読みかは、模型は言わない。
    答えは、実引数の根の形と席の値で決まる。
  - 席の並びは、前置 `~` で1項にして渡した器（`pa ~vs` の a）。どう来たかは模型の外。導出のある
    実引数の値の列には並びが無い（`evalArgs_notSeq`）ので、呼び出しで作る枠の席は、実引数から並びを
    受けない。
  - 模型の枠は、席の並びの出どころも口の種類も持たない。だから、次の形の枠にも同じ規則が当たる。
    - 既定値のある仮引数の席が並びを持つ形（既定値の式の演算が作る）。この形は読み (a)（`~vs`）と
      (b)（裸の仮引数）の外にあり、読み3つが揃うかも、問1 の繋ぎ（素の口に来た、名前で運んだ器）との
      関わりも、確かめていない。
    - 行を持つ裸の仮引数をまた素の口へ渡す形（`pf m`。下の名指し）の内側。x が行 `1 2` を持つ枠の上の
      本体 `add x` は、枠 `frS` の `add a` と同じ状態で、`Eval.callSeqLast` が当たる。`pf m` は読みが
      割れる所で、模型の枠は、その x の行と `pa ~vs` の a を分けない。
- 式に無い物：`;`・`,`・並置の合成・前置 `~`・関数の値・Input の `@`・鍵の所の `@`。例では、原子2つの
  並置と `,` を値の演算子（`pairI`・`commaI`）に置く。番地の同一性は名前で比べる（木の同一性は
  入れない）。
- プログラムは名前ごとに関数を1つ持つ（定義の無い名前は入れない）。
- 大きい歩みは燃料を持たない帰納的な関係で、言うのは答えのある走りだけ。止まらない走りには
  導出が無い。
- 大きい歩みが規則を置かない形（導出が無い）：
  - 席の後ろに余りが出る呼び出し（余りは I.1 の行の模型が運ぶ）。
  - 実引数の根で関数が残る形（Sign では合成へ進む、V3）、実引数の根の `|` で左の根に関数が残る形
    （Sign では V7 のとおり、右が値なら右、右も関数なら `!_`）、実引数の根に置いた口の無い関数
    （V12 のまだ）。
  - `@` の先が番地でない所（読む段で `!_` と分かる先は並置の単位、R78）。
  - 2階以上の呼び出しの答えを素の口へ渡す形（`fst (m2 1)`・`f3 (m2 1)`）。実装（alpha1）の R142 の
    試験は行を1段繋ぐ。
  - 既定値のある関数への繋ぎ（`sc (pp 3)`）。主の Claude の読み（[2026-11-24 22:56:34 828ee417]）では、
    既定値のある関数 `gq` に値の名前の並びを渡した `gq xs` は 3。
    U〔答え〕[2026-11-25 09:08:43 828ee417]「1」は、問い「この読み直しで合ってる？」（主の Claude の文。
    点なしの関数の対象の読み直し）への答えで、この行に及ぶかは確かめていない。実装（alpha1）は、既定値
    のある関数へ繋がない。
  - `@` の先の呼び出しの並び（`add (@$pp 3)`）。`$`・`@` の値の段は V12 のまだ。
  - 根が `&`・`|`・値の演算子で、答えが並びの実引数。
  - 席の並びを運ぶ仮引数の名前を置いた実引数の列のうち、`Eval.callSeqLast` の形でない物。
    - 残りの口1つに来る形（`inc a`・`add 1 a`）。参照なら、問い「問C：`~` の無い参照を、口1つの関数へ
      渡したら？」に U〔答え〕[2026-11-24 12:42:51 828ee417]「1」（問いと選択肢の文は主の Claude の物で、
      1 は「口の数に依らず `!_`＋warning」）があるが、裸の仮引数へ当てるかは訊いていない。
    - 後ろに実引数のある形（`add a 5`）。
    - 後置 `~` を付けた形（`add a~`）と、実引数の根の呼び出しの中に置いた形（`inc (add a)`）。
  - 行を持つ裸の仮引数をまた素の口へ渡す形（`pf m`。`pf : x ? add x` は例のために置いた綴りで、`rcP` の
    `pa` と同じ形。m は2階の並びで、x にその行が来る形）。模型では、外の呼び出し `pf m`（2階の並びの行を
    席へ繋ぐ呼び出し）に導出が無い。x が行を持つ枠の上の本体 `add x` には `Eval.callSeqLast` が当たる
    （上の、席の並びを最後の実引数に置いた呼び出しの項）。
  - 後置 `~` のうち、評価する所の1階の物（`(pp 3)~`）と、0階の物（`5~`）・`!_` に当てた物（`!_~`）・
    番地に当てた物（`$inc~`）。
  - 後置 `~` を重ねた実引数。
- 知らせ（warning）は模型の外。
- 実引数の位置は評価する所でない（V4）。関数は番地 `$f` で渡す。実引数の根の呼び出しは、既定値で
  埋めない（R107 は評価する所だけで、中が1項の括りの部分適用は関数のまま、R124）。実引数の中の
  `&` と値の演算子の被演算子は評価する所。`|` の辺は V7 のとおりで、規則は `RootOk` に置く。
- `$`・`@` は値の段では V12 のまだで、規則は仕様の R99（`$` は関数の番地を作り、番地を呼び出しへ
  戻すのは `@` だけ）に沿って置く。
- 層ごとに境目を名指す（問いと選択肢の文が主の Claude の物の問い「N.3 では、層ごとに境目を名指して
  書いていい？」に U〔答え〕[2026-11-28 11:58:02 729cdbf4]「層ごとに名指す」）。模型では、どの層も
  自分の境目で潰れる。
  - 枝の層（選ばれたか）は、ブロックの返す所：入れ子の枝のブロックは腕の所（`EvalArms.pick`）、
    本体は関数の返す所（`Eval.call`）。
  - 残った関数の層は、評価する所：席が置けない呼び出しは `!_`（`Eval.callShort`、V4）。実引数の
    位置では潰さない（`RootOk`）。
  - 打ち切りの層は、走っている行（V10）で、この模型の外。
  - 席の並びを最後の実引数に置いた呼び出しの `!_`（`Eval.callSeqLast`）を、どの層の境目に置くかは、
    模型は言わない。

このファイルの宣言は Mathlib を使わない。どの証明も `Classical.choice` を使わない
（`#print axioms` で確かめる）。次を示す。
- 定義 N.2(a)：枝は `Body.cases` にしか無い。`Expr` に枝の節は無い。
- 定義 N.4(a)：`k` 番目の席の既定値は、前の `k` 席だけを読む（V9）。型が言う。
- 定義 N.5(a)：木にくり返しの節は無い。くり返しは呼び出し（`call` と `callAt`）からしか来ない。
- N.4(a) 席の置き方。
  - 席の数は仮引数の数で、`!_` でない実引数は、並びの順のまま、実引数から来た席と、席の後ろの
    余りに分かれる（`seat_keeps`）。
  - `!_` の無い実引数は、前の `n` 個が実引数から来た席の値になり、残りが余りになる（`seat_front`）。
  - 裸の口だけの関数では、席の置き方は I.1 の行の模型と同じ答えになる（`row_eq_seat_bare`）。
- N.2(c) 場合分けと、腕を `(c₁ & v₁) | … | 既定` に並べた鎖の答えが違うのは、選んだ腕の値が
  `!_` で、後ろの鎖が値を持つ所だけ（`case_ne_chain_iff`。I.4(b) の `and_or_gap` を腕の列へ
  延ばした物）。
- 長さの約束は計算でき（`longB_iff`）、1段下ろしても保たれる（`lower1_long`）。
- 導出のある実引数の値の列には並びが無い（`evalArgs_notSeq`）。席の並びを最後の実引数に
  置いた呼び出しの形（`SeqLast`）では、実引数の列に導出が無い（`seqLast_no_args`）。
- N.3(d) 答えは1つで（`eval_det`）、実引数の値の列が出る呼び出しでは、答えはその列と関数だけで決まり、
  呼ぶ側の枠に依らない（`call_encap`）。
- N.3(c) 層ごとの境目。呼び出しの答えは、席が置けなければ `!_`、置けて余りが無ければ本体の答えを
  関数の返す所で1度だけ潰した物、席の並びを最後の実引数に置いた形なら `!_`（`call_iff`）。口のある
  関数を何も受けずに置けば、評価する所で `!_`（`bare_fn_void`）。
- N.2(e)・N.3(c) 選ばれた腕の値が入れ子の枝のブロックで、その中のどの条件も通らず既定の行も無ければ、
  外の腕の答えが `!_` で、外の後ろの腕や既定の行へは進まない（`nested_no_fallthrough`）。
- N.3(a) `@$f` は `f` の呼び出しと同じ答えで（`at_dollar`）、`@` の答えは、先が指す関数の呼び出しの
  答え（`at_inv`）。
- N.2(b) 全部の腕と既定の行に導出がある時、枝のブロックの答えは `caseVal` の答え
  （`cases_eq_caseVal`）。N.2(c) を枝のブロックの答えへ延ばした物（`cases_ne_chain_iff`）。
- N.4(b) 枝の条件は、値か `!_` かとしてだけ効く（`cases_sameCond`）。
- N.4(c) `|` は、左が値なら右を読まずに左で、左が `!_` の時だけ右を探す（`or_left_val`・`or_inv`）。
  両側に導出がある時、`|`・`&` の答えは `orO`・`andO`（`or_eq_orO`・`and_eq_andO`）。
- N.5(a) 呼び出しと後置 `~` の無い本体には答えがある（`callFree_evalB`）。答えの無い走りが出るのは、
  呼び出しか後置 `~` の所だけ。
-/

namespace SignMath.Scope

/-- 関数の名前。 -/
abbrev FnName := Nat

/-- 定義 N.3：値。`atom` は Int などの値、`seq` は並び、`addr f` は `$f` の番地。 -/
inductive Val (V : Type) where
  | atom (v : V)
  | seq (xs : List (Val V))
  | addr (f : FnName)

/-- 定義 N.4(a)：既定値の式。`k` は前に置いた席の数で、`prev i` は前から `i` 番目の席を読む。 -/
inductive CExpr (V : Type) (k : Nat) where
  | lit (v : V)
  | prev (i : Fin k)
  | prim (op : Val V → Val V → Val V) (a b : CExpr V k)

/-- 既定値の式の値。`prev` は前の `k` 席の値。 -/
def CExpr.eval {V : Type} {k : Nat} (prev : List (Val V)) (h : prev.length = k) :
    CExpr V k → Val V
  | .lit v => .atom v
  | .prev i => prev[i.val]'(h ▸ i.isLt)
  | .prim op a b => op (a.eval prev h) (b.eval prev h)

/-- 定義 N.4(a)：仮引数の並び（`?` の左）。`k` は前に置いた席の数、`n` はこれから置く席の数。
`bare` は既定値の無い口、`dflt d` は既定値 `d` のある口で、`d` は前の `k` 席だけを読む。 -/
inductive Params (V : Type) : Nat → Nat → Type where
  | nil {k : Nat} : Params V k 0
  | bare {k n : Nat} (rest : Params V (k + 1) n) : Params V k (n + 1)
  | dflt {k n : Nat} (d : CExpr V k) (rest : Params V (k + 1) n) : Params V k (n + 1)

/-- 定義 N.2(a)・N.5(a)：式。`k` は関数の席の数で、`var i` は `i` 番目の席を読む。
`call f as` は呼び出し、`addrOf f` は `$f`、`callAt e as` は `@` で番地を呼び出しに戻す所、
`postTilde e` は後置 `~`、`and`・`or` は値の段の `&`・`|`、`prim` は値の演算子で、被演算子の
`!_` の扱いは演算子が決める。枝の節もくり返しの節も無い。 -/
inductive Expr (V : Type) (k : Nat) where
  | lit (v : V)
  | var (i : Fin k)
  | call (f : FnName) (args : List (Expr V k))
  | addrOf (f : FnName)
  | callAt (e : Expr V k) (args : List (Expr V k))
  | postTilde (e : Expr V k)
  | and (a b : Expr V k)
  | or (a b : Expr V k)
  | prim (op : Option (Val V) → Option (Val V) → Option (Val V)) (a b : Expr V k)

/-- 定義 N.2(a)：本体（`?` の右）。`expr e` は1行、`proc rows last` は枝の無いブロック
（手続き `l1 & … & ln`）、`cases arms d` は枝のブロックで、腕は `条件 : 値` の対、`d` は既定の行。
腕の値は本体なので、入れ子の枝のブロックも置ける。枝を書けるのはここだけ。 -/
inductive Body (V : Type) (k : Nat) where
  | expr (e : Expr V k)
  | proc (rows : List (Expr V k)) (last : Expr V k)
  | cases (arms : List (Expr V k × Body V k)) (dflt : Option (Expr V k))

/-- 定義 N.2(a)：関数。`n` 個の仮引数と、その席を読む本体。 -/
structure Fn (V : Type) where
  n : Nat
  params : Params V 0 n
  body : Body V n

/-! ## N.4(a) 席の置き方 -/

/-- 席に置いた値の出どころ。実引数から来たか、既定値か。 -/
inductive Src where
  | arg
  | dflt
  deriving DecidableEq

/-- 並びの頭の `!_` を消して、最初の値と、その後ろを返す。値が無ければ `none`。 -/
def skipVoid {α : Type} : List (Option α) → Option (α × List (Option α))
  | [] => none
  | none :: w => skipVoid w
  | some v :: w => some (v, w)

/-- 席を前から置く。`prev` は前に置いた `k` 席の値。答えは、置いた席（値と出どころ）と、
席の後ろの余り（`!_` を消した物）。裸の口が残れば関数が残り、`none`（評価する所で `!_`）。
- 裸の口に来た `!_` は消えて口を使わない（R83）。
- 既定値のある口に来た `!_` は既定値になる（R83）。どの口に来たかは、前で消えた `!_` を除いて
  数える（この模型の数え方）。
- 実引数が尽きた後の既定値の口は既定値で埋める（R107。何も受けていない関数の所は `seat`）。 -/
def seatGo {V : Type} : {k n : Nat} → Params V k n → (prev : List (Val V)) → prev.length = k →
    List (Option (Val V)) → Option (List (Val V × Src) × List (Val V))
  | _, _, .nil, _, _, w => some ([], dropVoid w)
  | _, _, .bare rest, prev, h, w =>
    match skipVoid w with
    | none => none
    | some (v, w') =>
      (seatGo rest (prev ++ [v]) (by rw [List.length_append, h]; rfl) w').map
        fun p => ((v, .arg) :: p.1, p.2)
  | _, _, .dflt d rest, prev, h, w =>
    match w with
    | [] =>
      (seatGo rest (prev ++ [d.eval prev h]) (by rw [List.length_append, h]; rfl) []).map
        fun p => ((d.eval prev h, .dflt) :: p.1, p.2)
    | none :: w' =>
      (seatGo rest (prev ++ [d.eval prev h]) (by rw [List.length_append, h]; rfl) w').map
        fun p => ((d.eval prev h, .dflt) :: p.1, p.2)
    | some v :: w' =>
      (seatGo rest (prev ++ [v]) (by rw [List.length_append, h]; rfl) w').map
        fun p => ((v, .arg) :: p.1, p.2)

/-- 定義 N.4(a)：評価する所での、関数の席の置き方。何も受けていない関数は埋めない（R107）ので、
実引数が無ければ、口の無い関数だけが席の無い枠を作る。 -/
def seat {V : Type} {n : Nat} (ps : Params V 0 n) :
    List (Option (Val V)) → Option (List (Val V × Src) × List (Val V))
  | [] => if n = 0 then some ([], []) else none
  | a :: w => seatGo ps [] rfl (a :: w)

/-- 実引数から来た席の値（並びの順）。 -/
def fromArgs {V : Type} : List (Val V × Src) → List (Val V)
  | [] => []
  | (v, .arg) :: fr => v :: fromArgs fr
  | (_, .dflt) :: fr => fromArgs fr

private theorem aux_map_some {α β : Type} {f : α → β} {x : Option α} {b : β}
    (h : x.map f = some b) : ∃ a, x = some a ∧ f a = b := by
  cases x with
  | none => cases h
  | some a => exact ⟨a, rfl, Option.some.inj h⟩

private theorem aux_dropVoid_map_some {α : Type} : ∀ l : List α, dropVoid (l.map some) = l
  | [] => rfl
  | a :: l => congrArg (a :: ·) (aux_dropVoid_map_some l)

/-- `skipVoid` が値を返せば、`!_` を消した並びはその値から始まる。 -/
theorem skipVoid_dropVoid {α : Type} :
    ∀ (w : List (Option α)) (v : α) (w' : List (Option α)),
      skipVoid w = some (v, w') → dropVoid w = v :: dropVoid w'
  | [], _, _, h => by cases h
  | none :: w, v, w', h => skipVoid_dropVoid w v w' h
  | some _ :: _, _, _, h => by
    cases h
    rfl

/-- `skipVoid` が値を返さなければ、並びは `!_` だけ。 -/
theorem skipVoid_none {α : Type} :
    ∀ (w : List (Option α)), skipVoid w = none → dropVoid w = []
  | [], _ => rfl
  | none :: w, h => skipVoid_none w h
  | some _ :: _, h => by cases h

/-- 席の数は仮引数の数。 -/
theorem seatGo_length {V : Type} :
    ∀ {k n : Nat} (ps : Params V k n) (prev : List (Val V)) (h : prev.length = k)
      (w : List (Option (Val V))) (fr : List (Val V × Src)) (r : List (Val V)),
      seatGo ps prev h w = some (fr, r) → fr.length = n
  | _, _, .nil, _, _, _, _, _, hs => by
    simp only [seatGo, Option.some.injEq, Prod.mk.injEq] at hs
    rw [← hs.1]
    rfl
  | _, _, .bare rest, prev, h, w, _, _, hs => by
    cases hsv : skipVoid w with
    | none => simp only [seatGo, hsv] at hs; cases hs
    | some q =>
      obtain ⟨v, w'⟩ := q
      simp only [seatGo, hsv] at hs
      obtain ⟨p, hp, he⟩ := aux_map_some hs
      cases he
      exact congrArg (· + 1) (seatGo_length rest _ _ w' p.1 p.2 hp)
  | _, _, .dflt d rest, prev, h, w, _, _, hs => by
    cases w with
    | nil =>
      simp only [seatGo] at hs
      obtain ⟨p, hp, he⟩ := aux_map_some hs
      cases he
      exact congrArg (· + 1) (seatGo_length rest _ _ [] p.1 p.2 hp)
    | cons a w' =>
      cases a with
      | none =>
        simp only [seatGo] at hs
        obtain ⟨p, hp, he⟩ := aux_map_some hs
        cases he
        exact congrArg (· + 1) (seatGo_length rest _ _ w' p.1 p.2 hp)
      | some v =>
        simp only [seatGo] at hs
        obtain ⟨p, hp, he⟩ := aux_map_some hs
        cases he
        exact congrArg (· + 1) (seatGo_length rest _ _ w' p.1 p.2 hp)

/-- `!_` でない実引数は、並びの順のまま、実引数から来た席と余りに分かれる。 -/
theorem seatGo_keeps {V : Type} :
    ∀ {k n : Nat} (ps : Params V k n) (prev : List (Val V)) (h : prev.length = k)
      (w : List (Option (Val V))) (fr : List (Val V × Src)) (r : List (Val V)),
      seatGo ps prev h w = some (fr, r) → dropVoid w = fromArgs fr ++ r
  | _, _, .nil, _, _, _, _, _, hs => by
    simp only [seatGo, Option.some.injEq, Prod.mk.injEq] at hs
    rw [← hs.1, ← hs.2]
    rfl
  | _, _, .bare rest, prev, h, w, _, _, hs => by
    cases hsv : skipVoid w with
    | none => simp only [seatGo, hsv] at hs; cases hs
    | some q =>
      obtain ⟨v, w'⟩ := q
      simp only [seatGo, hsv] at hs
      obtain ⟨p, hp, he⟩ := aux_map_some hs
      cases he
      rw [skipVoid_dropVoid w v w' hsv, seatGo_keeps rest _ _ w' p.1 p.2 hp]
      rfl
  | _, _, .dflt d rest, prev, h, w, _, _, hs => by
    cases w with
    | nil =>
      simp only [seatGo] at hs
      obtain ⟨p, hp, he⟩ := aux_map_some hs
      cases he
      exact seatGo_keeps rest _ _ [] p.1 p.2 hp
    | cons a w' =>
      cases a with
      | none =>
        simp only [seatGo] at hs
        obtain ⟨p, hp, he⟩ := aux_map_some hs
        cases he
        exact seatGo_keeps rest _ _ w' p.1 p.2 hp
      | some v =>
        simp only [seatGo] at hs
        obtain ⟨p, hp, he⟩ := aux_map_some hs
        cases he
        exact congrArg (v :: ·) (seatGo_keeps rest _ _ w' p.1 p.2 hp)

/-- `!_` の無い実引数は、前の `n` 個が実引数から来た席の値になり、残りが余りになる。 -/
theorem seatGo_front {V : Type} :
    ∀ {k n : Nat} (ps : Params V k n) (prev : List (Val V)) (h : prev.length = k)
      (l : List (Val V)) (fr : List (Val V × Src)) (r : List (Val V)),
      seatGo ps prev h (l.map some) = some (fr, r) → fromArgs fr = l.take n ∧ r = l.drop n
  | _, _, .nil, _, _, l, _, _, hs => by
    simp only [seatGo, Option.some.injEq, Prod.mk.injEq] at hs
    rw [← hs.1, ← hs.2, aux_dropVoid_map_some l]
    exact ⟨rfl, rfl⟩
  | _, _, .bare rest, prev, h, l, _, _, hs => by
    cases l with
    | nil => simp only [List.map, seatGo, skipVoid] at hs; cases hs
    | cons v l' =>
      simp only [List.map, seatGo, skipVoid] at hs
      obtain ⟨p, hp, he⟩ := aux_map_some hs
      cases he
      obtain ⟨h1, h2⟩ := seatGo_front rest _ _ l' p.1 p.2 hp
      exact ⟨congrArg (v :: ·) h1, h2⟩
  | _, _, .dflt d rest, prev, h, l, _, _, hs => by
    cases l with
    | nil =>
      simp only [List.map, seatGo] at hs
      obtain ⟨p, hp, he⟩ := aux_map_some hs
      cases he
      obtain ⟨h1, h2⟩ := seatGo_front rest _ _ [] p.1 p.2 hp
      exact ⟨h1.trans List.take_nil, h2.trans List.drop_nil⟩
    | cons v l' =>
      simp only [List.map, seatGo] at hs
      obtain ⟨p, hp, he⟩ := aux_map_some hs
      cases he
      obtain ⟨h1, h2⟩ := seatGo_front rest _ _ l' p.1 p.2 hp
      exact ⟨congrArg (v :: ·) h1, h2⟩

/-- 定理 N.4(a)：席の数は仮引数の数で、`!_` でない実引数は、並びの順のまま、実引数から来た席と、
席の後ろの余りに分かれる。 -/
theorem seat_keeps {V : Type} {n : Nat} (ps : Params V 0 n) (w : List (Option (Val V)))
    (fr : List (Val V × Src)) (r : List (Val V)) (hs : seat ps w = some (fr, r)) :
    fr.length = n ∧ dropVoid w = fromArgs fr ++ r := by
  cases w with
  | nil =>
    simp only [seat] at hs
    split at hs
    · rename_i hn
      cases hs
      exact ⟨hn.symm, rfl⟩
    · cases hs
  | cons a w => exact ⟨seatGo_length ps [] rfl _ fr r hs, seatGo_keeps ps [] rfl _ fr r hs⟩

/-- 定理 N.4(a)：`!_` の無い実引数は、前の `n` 個が実引数から来た席の値になり、残りが余りになる。 -/
theorem seat_front {V : Type} {n : Nat} (ps : Params V 0 n) (l : List (Val V))
    (fr : List (Val V × Src)) (r : List (Val V)) (hs : seat ps (l.map some) = some (fr, r)) :
    fromArgs fr = l.take n ∧ r = l.drop n := by
  cases l with
  | nil =>
    simp only [List.map, seat] at hs
    split at hs
    · rename_i hn
      cases hs
      subst hn
      exact ⟨rfl, rfl⟩
    · cases hs
  | cons a l => exact seatGo_front ps [] rfl (a :: l) fr r hs

/-- 裸の口だけの仮引数の並び。 -/
def Params.AllBare {V : Type} : {k n : Nat} → Params V k n → Prop
  | _, _, .nil => True
  | _, _, .bare rest => rest.AllBare
  | _, _, .dflt _ _ => False

private theorem aux_map_fst {α β : Type} (b : β) :
    ∀ l : List α, (l.map fun x => (x, b)).map Prod.fst = l
  | [] => rfl
  | x :: l => congrArg (x :: ·) (aux_map_fst b l)

/-- 裸の口だけなら、`!_` を消した実引数が足りなければ関数が残り、足りれば前から席を取る。 -/
theorem seatGo_bare {V : Type} :
    ∀ {k n : Nat} (ps : Params V k n), ps.AllBare →
      ∀ (prev : List (Val V)) (h : prev.length = k) (w : List (Option (Val V))),
      seatGo ps prev h w =
        if (dropVoid w).length < n then none
        else some (((dropVoid w).take n).map fun v => (v, Src.arg), (dropVoid w).drop n)
  | _, _, .nil, _, _, _, w => by
    rw [ite_eq_right (Nat.not_lt_zero _)]
    rfl
  | _, n + 1, .bare rest, hb, prev, h, w => by
    cases hsv : skipVoid w with
    | none =>
      simp only [seatGo, hsv]
      rw [skipVoid_none w hsv,
        ite_eq_left (show ([] : List (Val V)).length < n + 1 from Nat.zero_lt_succ n)]
    | some q =>
      obtain ⟨v, w'⟩ := q
      simp only [seatGo, hsv]
      rw [skipVoid_dropVoid w v w' hsv, seatGo_bare rest hb _ _ w']
      rcases Nat.lt_or_ge (dropVoid w').length n with hl | hl
      · rw [ite_eq_left hl,
          ite_eq_left (show (v :: dropVoid w').length < n + 1 from Nat.succ_lt_succ hl)]
        rfl
      · rw [ite_eq_right (Nat.not_lt.mpr hl),
          ite_eq_right (show ¬ (v :: dropVoid w').length < n + 1 from
            Nat.not_lt.mpr (Nat.succ_le_succ hl))]
        rfl
  | _, _, .dflt _ _, hb, _, _, _ => hb.elim

/-- 定理 N.4(a)：裸の口だけの関数では、席の置き方は I.1 の行の模型と同じ答えになる。
`g` は席の値を受ける本体の意味で、行の模型の `f` に当たる。 -/
theorem row_eq_seat_bare {V : Type} {n : Nat} (ps : Params V 0 n) (hb : ps.AllBare)
    (g : List (Val V) → Option (Val V)) (w : List (Option (Val V))) :
    row n g [] w =
      match seat ps w with
      | none => []
      | some (fr, r) => (g (fr.map Prod.fst)).toList ++ r := by
  cases w with
  | nil =>
    cases n with
    | zero => rfl
    | succ m => rfl
  | cons a w =>
    show row n g [] (a :: w) =
      match seatGo ps [] rfl (a :: w) with
      | none => []
      | some (fr, r) => (g (fr.map Prod.fst)).toList ++ r
    rw [seatGo_bare ps hb [] rfl (a :: w)]
    unfold row
    rcases Nat.lt_or_ge (dropVoid (a :: w)).length n with hl | hl
    · rw [ite_eq_left hl, ite_eq_left hl]
    · rw [ite_eq_right (Nat.not_lt.mpr hl), ite_eq_right (Nat.not_lt.mpr hl)]
      simp only [aux_map_fst, List.nil_append]

/-! ## N.2(c) 枝の選びと鎖 -/

/-- 並びの中の、最初の値の位置。 -/
def firstSome {α : Type} : List (Option α) → Option Nat
  | [] => none
  | none :: l => (firstSome l).map (· + 1)
  | some _ :: _ => some 0

/-- 定義 N.2：枝の選び（11-19 の枝の決め）。腕は（条件の値, 腕の値）の対。`d` は既定の行で、`none` は
既定の行が無い、`some o` は既定の行の値 `o`。答えの外の層は「選ばれたか」。条件が `!_` でない
最初の腕の値を選ぶ（その値が `!_` でも）。どの条件も通らなければ既定の行。 -/
def caseVal {α β : Type} : List (Option α × Option β) → Option (Option β) → Option (Option β)
  | [], d => d
  | (none, _) :: arms, d => caseVal arms d
  | (some _, v) :: _, _ => some v

/-- 腕を `(c₁ & v₁) | … | 既定` に並べた鎖（仕様の V8・R128 の読み）。 -/
def chainVal {α β : Type} : List (Option α × Option β) → Option (Option β) → Option β
  | [], d => d.join
  | (c, v) :: arms, d => orO (andO c v) (chainVal arms d)

/-- 定理 N.2(c)：場合分けの答え（選ばれたかの層を境目で潰した物）と、鎖の答えが違うのは、
選んだ腕の値が `!_` で、その後ろの鎖が値を持つ所だけ。 -/
theorem case_ne_chain_iff {α β : Type} :
    ∀ (arms : List (Option α × Option β)) (d : Option (Option β)),
      (caseVal arms d).join ≠ chainVal arms d ↔
        ∃ i, firstSome (arms.map (·.1)) = some i ∧ (arms[i]?).map (·.2) = some none ∧
          (chainVal (arms.drop (i + 1)) d).isSome = true
  | [], d => by
    constructor
    · intro h
      exact absurd rfl h
    · intro ⟨_, hi, _⟩
      cases hi
  | (none, v) :: arms, d => by
    have ih := case_ne_chain_iff arms d
    constructor
    · intro h
      obtain ⟨j, hj, hj2, hj3⟩ := ih.mp h
      refine ⟨j + 1, ?_, hj2, hj3⟩
      show (firstSome (arms.map (·.1))).map (· + 1) = some (j + 1)
      rw [hj]
      rfl
    · intro ⟨i, hi, hi2, hi3⟩
      obtain ⟨j, hj, he⟩ := aux_map_some hi
      cases he
      exact ih.mpr ⟨j, hj, hi2, hi3⟩
  | (some c, v) :: arms, d => by
    cases v with
    | none =>
      show (none : Option β) ≠ chainVal arms d ↔ _
      constructor
      · intro h
        refine ⟨0, rfl, rfl, ?_⟩
        show (chainVal arms d).isSome = true
        cases hc : chainVal arms d with
        | none => exact absurd hc.symm h
        | some _ => rfl
      · intro ⟨i, hi, _, hi3⟩ he
        cases hi
        change (chainVal arms d).isSome = true at hi3
        rw [← he] at hi3
        cases hi3
    | some x =>
      show (some x : Option β) ≠ some x ↔ _
      constructor
      · intro h
        exact absurd rfl h
      · intro ⟨i, hi, hi2, _⟩
        cases hi
        cases hi2

/-! ## 例 -/

section Examples

/-- `f2 : x y ? x - y`（裸の口2つ）。 -/
def psAB : Params Int 0 2 := .bare (.bare .nil)

/-- R83 の例 `f2 (3 < 2) 1 2`：`!_` は消えて口を使わないので、1 と 2 が席を取る。 -/
example : seat psAB [none, some (.atom 1), some (.atom 2)] =
    some ([(.atom 1, .arg), (.atom 2, .arg)], []) := rfl

/-- 席の後ろの余り。 -/
example : seat psAB [some (.atom 1), some (.atom 2), none, some (.atom 3)] =
    some ([(.atom 1, .arg), (.atom 2, .arg)], [.atom 3]) := rfl

/-- `sc` の形：裸の口 `n` と、既定値 0 の口 `acc`。 -/
def psSc : Params Int 0 2 := .bare (.dflt (.lit 0) .nil)

/-- 既定値の口に実引数が来なければ既定値。 -/
example : seat psSc [some (.atom 5)] = some ([(.atom 5, .arg), (.atom 0, .dflt)], []) := rfl

/-- 既定値の口に `!_` が来れば既定値（R83）。 -/
example : seat psSc [some (.atom 5), none] =
    some ([(.atom 5, .arg), (.atom 0, .dflt)], []) := rfl

/-- 裸の口に来た `!_` は消える。 -/
example : seat psSc [none, some (.atom 5)] =
    some ([(.atom 5, .arg), (.atom 0, .dflt)], []) := rfl

/-- 裸の口が残れば関数が残る（`none`）。 -/
example : seat psSc [none] = none := rfl

/-- 既定値の口1つの関数。 -/
def psD : Params Int 0 1 := .dflt (.lit 1) .nil

/-- 何も受けていない関数は埋めない（R107）。 -/
example : seat psD [] = none := rfl

/-- `!_` を1つ受ければ、既定値の口は既定値。 -/
example : seat psD [none] = some ([(.atom 1, .dflt)], []) := rfl

/-- 既定値は前の席を読む：`acc : n` の既定値は n の席の値。 -/
def psCopy : Params Int 0 2 := .bare (.dflt (.prev ⟨0, by decide⟩) .nil)

example : seat psCopy [some (.atom 7)] = some ([(.atom 7, .arg), (.atom 7, .dflt)], []) := rfl

/-- 裸・既定値 9・裸の3口。 -/
def psBDB : Params Int 0 3 := .bare (.dflt (.lit 9) (.bare .nil))

/-- この模型の数え方（前で消えた `!_` を除いて数える）の例。1つ目の `!_` は裸の口 a で消え、
1 が a に入る。2つ目の `!_` は既定値の口 b に当たって既定値になり、2 が c に入る。
書いた位置で数える読みなら、2つ目の `!_` は3番目（裸の口 c）の位置なので消え、2 が b に入って
c が開いたまま残る。どちらの読みかは、値の段では決まっていない（V12）。 -/
example : seat psBDB [none, some (.atom 1), none, some (.atom 2)] =
    some ([(.atom 1, .arg), (.atom 9, .dflt), (.atom 2, .arg)], []) := rfl

/-- 場合分けと鎖が違う例：選んだ腕の値が `!_` で、後ろの腕が値を持つ。 -/
example : (caseVal [(some 1, (none : Option Nat)), (some 2, some 5)] none).join = none := rfl
example : chainVal [(some 1, (none : Option Nat)), (some 2, some 5)] none = some 5 := rfl

/-- どの条件も通らなければ既定の行。既定の行が無ければ `!_`。 -/
example : caseVal [((none : Option Nat), some 1)] (some (some 9)) = some (some 9) := rfl
example : (caseVal [((none : Option Nat), some 1)] (none : Option (Option Nat))).join = none := rfl

end Examples



/-! ## 大きい歩み -/

/-- 枠：長さ `k` の席の値の並び。 -/
abbrev Frame (V : Type) (k : Nat) := {l : List (Val V) // l.length = k}

/-- 枠の `i` 番目の席の値。 -/
def Frame.get {V : Type} {k : Nat} (fr : Frame V k) (i : Fin k) : Val V :=
  fr.1[i.val]'(by rw [fr.2]; exact i.isLt)

/-- プログラム：名前ごとに関数が1つ。 -/
abbrev Prog (V : Type) := FnName → Fn V

/-- 置いた席の値の数は仮引数の数。 -/
theorem seat_frame_length {V : Type} {n : Nat} {ps : Params V 0 n} {w : List (Option (Val V))}
    {sfr : List (Val V × Src)} {r : List (Val V)} (hs : seat ps w = some (sfr, r)) :
    (sfr.map Prod.fst).length = n := by
  rw [List.length_map]
  exact (seat_keeps ps w sfr r hs).1

/-- 定義 N.2(a)：手続き `l1 & … & ln`（V8）。 -/
def procExpr {V : Type} {k : Nat} (rows : List (Expr V k)) (last : Expr V k) : Expr V k :=
  rows.foldr Expr.and last

/-- 実引数だけで全部の口が埋まる（既定値で埋めない）。裸の口に来た `!_` は消えて口を使わず、
既定値のある口に来た `!_` は口を使う（R83）。 -/
def coversGo {V : Type} : {k n : Nat} → Params V k n → List (Option (Val V)) → Bool
  | _, _, .nil, _ => true
  | _, _, .bare rest, w =>
    match skipVoid w with
    | none => false
    | some (_, w') => coversGo rest w'
  | _, _, .dflt _ rest, w =>
    match w with
    | [] => false
    | _ :: w' => coversGo rest w'

/-- 値が並びでない（`!_` も入る）。 -/
def NotSeq {V : Type} : Option (Val V) → Prop
  | some (.seq _) => False
  | _ => True

/-- 実引数の根が呼び出し（`.call`）。`@` の先の呼び出し（`.callAt`）は入らない。 -/
def CallRoot {V : Type} {k : Nat} : Expr V k → Prop
  | .call _ _ => True
  | _ => False

/-- 要素に並びがある（2階以上の並び）。 -/
def deepB {V : Type} : List (Val V) → Bool
  | [] => false
  | .seq _ :: _ => true
  | .atom _ :: xs => deepB xs
  | .addr _ :: xs => deepB xs

/-- 1段下ろす。要素の並びは中身を繋ぎ、並びでない要素はそのまま置く。 -/
def lower1 {V : Type} : List (Val V) → List (Val V)
  | [] => []
  | .seq ys :: xs => ys ++ lower1 xs
  | .atom v :: xs => .atom v :: lower1 xs
  | .addr f :: xs => .addr f :: lower1 xs

/-- 仮引数が裸の口だけ。 -/
def Params.allBareB {V : Type} : {k n : Nat} → Params V k n → Bool
  | _, _, .nil => true
  | _, _, .bare rest => rest.allBareB
  | _, _, .dflt _ _ => false

/-! ## 長さの約束 -/

/-- 長さの約束（V2 の `[x] ≅ x`）：どの段の並びも長さ2以上。 -/
inductive Val.Long {V : Type} : Val V → Prop
  | atom (v : V) : Val.Long (.atom v)
  | addr (f : FnName) : Val.Long (.addr f)
  | seq {xs : List (Val V)} : 2 ≤ xs.length → (∀ x ∈ xs, Val.Long x) → Val.Long (.seq xs)

mutual
/-- 長さの約束を計算する。 -/
def Val.longB {V : Type} : Val V → Bool
  | .atom _ => true
  | .addr _ => true
  | .seq xs => Nat.ble 2 xs.length && longBL xs

/-- 並びの要素がどれも長さの約束を満たすかを計算する。 -/
def longBL {V : Type} : List (Val V) → Bool
  | [] => true
  | x :: xs => x.longB && longBL xs
end

private theorem aux_and_true {a b : Bool} (h : (a && b) = true) : a = true ∧ b = true := by
  cases a <;> cases b <;> cases h <;> exact ⟨rfl, rfl⟩

mutual
/-- `Val.longB` は長さの約束 `Val.Long` を計算する。 -/
theorem longB_iff {V : Type} : ∀ (v : Val V), v.longB = true ↔ Val.Long v
  | .atom a => ⟨fun _ => .atom a, fun _ => rfl⟩
  | .addr f => ⟨fun _ => .addr f, fun _ => rfl⟩
  | .seq xs => by
    constructor
    · intro h
      change (Nat.ble 2 xs.length && longBL xs) = true at h
      have h' := aux_and_true h
      exact .seq (Nat.le_of_ble_eq_true h'.1) ((longBL_iff xs).mp h'.2)
    · intro h
      cases h with
      | seq hl hall =>
        show (Nat.ble 2 xs.length && longBL xs) = true
        rw [Nat.ble_eq_true_of_le hl, (longBL_iff xs).mpr hall]
        rfl

/-- `longBL` は、並びの要素がどれも長さの約束を満たすかを計算する。 -/
theorem longBL_iff {V : Type} : ∀ (xs : List (Val V)), longBL xs = true ↔ ∀ x ∈ xs, Val.Long x
  | [] => ⟨fun _ _ hx => (by cases hx), fun _ => rfl⟩
  | x :: xs => by
    constructor
    · intro h y hy
      change (x.longB && longBL xs) = true at h
      have h' := aux_and_true h
      cases hy with
      | head => exact (longB_iff x).mp h'.1
      | tail _ hy' => exact (longBL_iff xs).mp h'.2 y hy'
    · intro h
      show (x.longB && longBL xs) = true
      rw [(longB_iff x).mpr (h x (List.Mem.head _)),
        (longBL_iff xs).mpr (fun y hy => h y (List.Mem.tail _ hy))]
      rfl
end

/-- 繋いだ列の要素は、前か後ろの要素。 -/
theorem mem_append_inv {α : Type} {x : α} : ∀ {l₁ l₂ : List α}, x ∈ l₁ ++ l₂ → x ∈ l₁ ∨ x ∈ l₂
  | [], _, h => Or.inr h
  | a :: l₁, l₂, h => by
    change x ∈ a :: (l₁ ++ l₂) at h
    cases h with
    | head => exact Or.inl (List.Mem.head _)
    | tail _ h' =>
      rcases mem_append_inv h' with h1 | h2
      · exact Or.inl (List.Mem.tail _ h1)
      · exact Or.inr h2

/-- 長さの約束を満たす並びの要素も、長さの約束を満たす。 -/
theorem long_elems {V : Type} {xs : List (Val V)} (h : Val.Long (.seq xs)) :
    ∀ x ∈ xs, Val.Long x := by
  cases h with
  | seq _ hall => exact hall

/-- 要素が長さの約束を満たせば、1段下ろしても短くならない。 -/
theorem lower1_length {V : Type} : ∀ {xs : List (Val V)}, (∀ x ∈ xs, Val.Long x) →
    xs.length ≤ (lower1 xs).length
  | [], _ => Nat.le_refl _
  | .seq ys :: xs, h => by
    have hy : 2 ≤ ys.length := by
      have h0 := h (.seq ys) (List.Mem.head _)
      cases h0 with
      | seq hl _ => exact hl
    have ih := lower1_length (xs := xs) (fun x hx => h x (List.Mem.tail _ hx))
    show xs.length + 1 ≤ (ys ++ lower1 xs).length
    rw [List.length_append]
    have h1 : 1 ≤ ys.length := Nat.le_trans (Nat.le_succ 1) hy
    calc xs.length + 1 ≤ (lower1 xs).length + 1 := Nat.succ_le_succ ih
      _ = 1 + (lower1 xs).length := Nat.add_comm _ _
      _ ≤ ys.length + (lower1 xs).length := Nat.add_le_add_right h1 _
  | .atom _ :: xs, h =>
    Nat.succ_le_succ (lower1_length (xs := xs) (fun x hx => h x (List.Mem.tail _ hx)))
  | .addr _ :: xs, h =>
    Nat.succ_le_succ (lower1_length (xs := xs) (fun x hx => h x (List.Mem.tail _ hx)))

/-- 要素が長さの約束を満たせば、1段下ろした並びの要素も満たす。 -/
theorem lower1_mem_long {V : Type} : ∀ {xs : List (Val V)}, (∀ x ∈ xs, Val.Long x) →
    ∀ {y : Val V}, y ∈ lower1 xs → Val.Long y
  | [], _, _, hy => by cases hy
  | .seq ys :: xs, h, y, hy => by
    have hy' : y ∈ ys ++ lower1 xs := hy
    rcases mem_append_inv hy' with h1 | h2
    · exact long_elems (h (.seq ys) (List.Mem.head _)) y h1
    · exact lower1_mem_long (fun x hx => h x (List.Mem.tail _ hx)) h2
  | .atom v :: xs, h, y, hy => by
    change y ∈ .atom v :: lower1 xs at hy
    cases hy with
    | head => exact .atom v
    | tail _ hy' => exact lower1_mem_long (fun x hx => h x (List.Mem.tail _ hx)) hy'
  | .addr f :: xs, h, y, hy => by
    change y ∈ .addr f :: lower1 xs at hy
    cases hy with
    | head => exact .addr f
    | tail _ hy' => exact lower1_mem_long (fun x hx => h x (List.Mem.tail _ hx)) hy'

/-- 1段下ろしても、長さの約束は保たれる。 -/
theorem lower1_long {V : Type} {xs : List (Val V)} (h : Val.Long (.seq xs)) :
    Val.Long (.seq (lower1 xs)) := by
  cases h with
  | seq hl hall =>
    exact .seq (Nat.le_trans hl (lower1_length hall)) (fun _ hy => lower1_mem_long hall hy)

/-! ## 大きい歩みの規則 -/

mutual
/-- 定義 N.3：式の大きい歩み。`Eval P fr e r` は、枠 `fr` の上で式 `e` の答えが `r`。
- `&` は左が `!_` なら右を読まずに `!_`、`|` は左が値なら右を読まずに左（V7）。
- 呼び出しは、実引数の値の列で席を置き、本体の答えの「選ばれたか」の層を、関数の返す所で1度だけ
  潰す。席が置けなければ（裸の口が残るか、口のある関数が何も受けていなければ、R107）、関数が
  残り、評価する所で `!_`（V4）。
- `@` は、先が番地 `$f` の時に、`f` の呼び出しへ戻す。
- 後置 `~` は、2階以上の並びを1段下ろす（`postTilde`）。
- 席の並びを最後の実引数に置いた呼び出しは、呼ぶ関数が裸の口だけで、前の実引数の値から `!_` を
  除いて数えた残りの口が2つ以上なら `!_`（`callSeqLast`）。 -/
inductive Eval {V : Type} (P : Prog V) : {k : Nat} → Frame V k → Expr V k → Option (Val V) → Prop
  | lit {k : Nat} {fr : Frame V k} (v : V) : Eval P fr (.lit v) (some (.atom v))
  | var {k : Nat} {fr : Frame V k} (i : Fin k) : Eval P fr (.var i) (some (fr.get i))
  | call {k : Nat} {fr : Frame V k} {f : FnName} {as : List (Expr V k)}
      {w : List (Option (Val V))} {sfr : List (Val V × Src)} {o : Option (Option (Val V))} :
      EvalArgs P f fr as w → (hs : seat (P f).params w = some (sfr, [])) →
      EvalB P (k := (P f).n) ⟨sfr.map Prod.fst, seat_frame_length hs⟩ (P f).body o →
      Eval P fr (.call f as) o.join
  | callShort {k : Nat} {fr : Frame V k} {f : FnName} {as : List (Expr V k)}
      {w : List (Option (Val V))} :
      EvalArgs P f fr as w → seat (P f).params w = none → Eval P fr (.call f as) none
  | addrOf {k : Nat} {fr : Frame V k} (f : FnName) : Eval P fr (.addrOf f) (some (.addr f))
  | callAt {k : Nat} {fr : Frame V k} {e : Expr V k} {as : List (Expr V k)} {f : FnName}
      {r : Option (Val V)} :
      Eval P fr e (some (.addr f)) → Eval P fr (.call f as) r → Eval P fr (.callAt e as) r
  | andN {k : Nat} {fr : Frame V k} {a b : Expr V k} :
      Eval P fr a none → Eval P fr (.and a b) none
  | andS {k : Nat} {fr : Frame V k} {a b : Expr V k} {x : Val V} {r : Option (Val V)} :
      Eval P fr a (some x) → Eval P fr b r → Eval P fr (.and a b) r
  | orS {k : Nat} {fr : Frame V k} {a b : Expr V k} {x : Val V} :
      Eval P fr a (some x) → Eval P fr (.or a b) (some x)
  | orN {k : Nat} {fr : Frame V k} {a b : Expr V k} {r : Option (Val V)} :
      Eval P fr a none → Eval P fr b r → Eval P fr (.or a b) r
  | prim {k : Nat} {fr : Frame V k} {op : Option (Val V) → Option (Val V) → Option (Val V)}
      {a b : Expr V k} {ra rb r : Option (Val V)} :
      Eval P fr a ra → Eval P fr b rb → r = op ra rb → Eval P fr (.prim op a b) r
  /-- 後置 `~`：中の答えが長さの約束を満たす2階以上の並びなら、1段下ろした並び。 -/
  | postTilde {k : Nat} {fr : Frame V k} {e : Expr V k} {xs : List (Val V)} {r : Option (Val V)} :
      Eval P fr e (some (.seq xs)) → Val.Long (.seq xs) → deepB xs = true →
      r = some (.seq (lower1 xs)) → Eval P fr (.postTilde e) r
  /-- 席の並びを最後の実引数に置いた呼び出し：実引数の列が `pre ++ [.var i]` で、`pre` に導出があり、
  席 `i` の値が長さの約束を満たす並びで、呼ぶ関数が裸の口だけで、`pre` の値から `!_` を除いて数えた
  残りの口が2つ以上なら、答えは `!_`。 -/
  | callSeqLast {k : Nat} {fr : Frame V k} {f : FnName} {as pre : List (Expr V k)} {i : Fin k}
      {w : List (Option (Val V))} {ys : List (Val V)} :
      as = pre ++ [.var i] → EvalArgs P f fr pre w → fr.get i = .seq ys → Val.Long (.seq ys) →
      (P f).params.allBareB = true → (dropVoid w).length + 2 ≤ (P f).n →
      Eval P fr (.call f as) none

/-- `EvalArgs P f fr as w`：枠 `fr` の上で、関数 `f` を呼ぶ実引数 `as` の値の列が `w`。
- 値が並びでない実引数は、その値を1つ置く（`cons`）。
- 根が呼び出し（`.call`）の実引数の答えが1階の並びなら、その要素を前から置く（`cat`、問1 の繋ぎ）。
  根が呼び出しの実引数に後置 `~` を付けた物は、1段下ろした並びが1階なら、その要素を前から置く
  （`catTilde`）。どちらも、呼ぶ関数が裸の口だけで、並びが長さの約束を満たす時に限る。
- ほかの、値が並びの実引数と、根で関数が残る実引数には規則を置かない。 -/
inductive EvalArgs {V : Type} (P : Prog V) :
    FnName → {k : Nat} → Frame V k → List (Expr V k) → List (Option (Val V)) → Prop
  | nil {f : FnName} {k : Nat} {fr : Frame V k} : EvalArgs P f fr [] []
  | cons {f : FnName} {k : Nat} {fr : Frame V k} {e : Expr V k} {as : List (Expr V k)}
      {r : Option (Val V)} {w : List (Option (Val V))} :
      Eval P fr e r → NotSeq r → RootOk P fr e → EvalArgs P f fr as w →
        EvalArgs P f fr (e :: as) (r :: w)
  /-- 根が呼び出しの実引数の答えが長さの約束を満たす1階の並びで、呼ぶ関数が裸の口だけなら、その要素を
  前から置く。 -/
  | cat {f : FnName} {k : Nat} {fr : Frame V k} {e : Expr V k} {as : List (Expr V k)}
      {xs : List (Val V)} {w w' : List (Option (Val V))} :
      Eval P fr e (some (.seq xs)) → CallRoot e → RootOk P fr e → (P f).params.allBareB = true →
      Val.Long (.seq xs) → deepB xs = false → EvalArgs P f fr as w → w' = xs.map some ++ w →
        EvalArgs P f fr (e :: as) w'
  /-- 根が呼び出しの実引数に後置 `~` を付けた物は、根の答えが長さの約束を満たす並びで、1段下ろした並びが
  1階で、呼ぶ関数が裸の口だけなら、下ろした並びの要素を前から置く。 -/
  | catTilde {f : FnName} {k : Nat} {fr : Frame V k} {e : Expr V k} {as : List (Expr V k)}
      {xs : List (Val V)} {w w' : List (Option (Val V))} :
      Eval P fr e (some (.seq xs)) → CallRoot e → RootOk P fr e → (P f).params.allBareB = true →
      Val.Long (.seq xs) → deepB (lower1 xs) = false → EvalArgs P f fr as w →
      w' = (lower1 xs).map some ++ w → EvalArgs P f fr (.postTilde e :: as) w'

/-- 実引数の根で関数が残らない。
- 根の呼び出しは、口があり、実引数だけで全部の口が埋まる（`coversGo`。既定値で埋めない）。
  `@` の先の呼び出しも同じ。
- `|` の辺は関数のまま読み、`!_` の辺は単位として先に消え、残った辺は置かれた所のまま（V7）。だから
  左が値なら右は読まず、左が `!_` なら右の根で関数が残らない時だけ。左の根で関数が残る形には
  規則を置かない。
- `&` と値の演算子の被演算子は評価する所なので、根が `&`・値の演算子なら関数は残らない。 -/
inductive RootOk {V : Type} (P : Prog V) : {k : Nat} → Frame V k → Expr V k → Prop
  | lit {k : Nat} {fr : Frame V k} (v : V) : RootOk P fr (.lit v)
  | var {k : Nat} {fr : Frame V k} (i : Fin k) : RootOk P fr (.var i)
  | addrOf {k : Nat} {fr : Frame V k} (f : FnName) : RootOk P fr (.addrOf f)
  | and {k : Nat} {fr : Frame V k} (a b : Expr V k) : RootOk P fr (.and a b)
  | prim {k : Nat} {fr : Frame V k} (op : Option (Val V) → Option (Val V) → Option (Val V))
      (a b : Expr V k) : RootOk P fr (.prim op a b)
  | call {k : Nat} {fr : Frame V k} {f : FnName} {as : List (Expr V k)}
      {w : List (Option (Val V))} :
      EvalArgs P f fr as w → (P f).n ≠ 0 → coversGo (P f).params w = true →
        RootOk P fr (.call f as)
  | callAt {k : Nat} {fr : Frame V k} {e : Expr V k} {as : List (Expr V k)} {f : FnName} :
      Eval P fr e (some (.addr f)) → RootOk P fr (.call f as) → RootOk P fr (.callAt e as)
  | orS {k : Nat} {fr : Frame V k} {a b : Expr V k} {x : Val V} :
      Eval P fr a (some x) → RootOk P fr a → RootOk P fr (.or a b)
  | orN {k : Nat} {fr : Frame V k} {a b : Expr V k} :
      Eval P fr a none → RootOk P fr a → RootOk P fr b → RootOk P fr (.or a b)

/-- 本体の大きい歩み。答えの外の層は「選ばれたか」で、1行と手続きはいつも選ばれた側。 -/
inductive EvalB {V : Type} (P : Prog V) :
    {k : Nat} → Frame V k → Body V k → Option (Option (Val V)) → Prop
  | expr {k : Nat} {fr : Frame V k} {e : Expr V k} {r : Option (Val V)} :
      Eval P fr e r → EvalB P fr (.expr e) (some r)
  | proc {k : Nat} {fr : Frame V k} {rows : List (Expr V k)} {last : Expr V k}
      {r : Option (Val V)} :
      Eval P fr (procExpr rows last) r → EvalB P fr (.proc rows last) (some r)
  | cases {k : Nat} {fr : Frame V k} {arms : List (Expr V k × Body V k)}
      {d : Option (Expr V k)} {o : Option (Option (Val V))} :
      EvalArms P fr arms d o → EvalB P fr (.cases arms d) o

/-- 枝のブロックの大きい歩み（11-19 の枝の決め）。条件を前から読み、条件が `!_` でない最初の腕の
値を選んで（その値が `!_` でも）、腕の値の「選ばれたか」の層を、その腕の所で1度だけ潰す。どの
条件も通らなければ既定の行、それも無ければ選ばれない（`none`）。 -/
inductive EvalArms {V : Type} (P : Prog V) :
    {k : Nat} → Frame V k → List (Expr V k × Body V k) → Option (Expr V k) →
      Option (Option (Val V)) → Prop
  | noDflt {k : Nat} {fr : Frame V k} : EvalArms P fr [] none none
  | dflt {k : Nat} {fr : Frame V k} {e : Expr V k} {r : Option (Val V)} :
      Eval P fr e r → EvalArms P fr [] (some e) (some r)
  | skip {k : Nat} {fr : Frame V k} {c : Expr V k} {b : Body V k}
      {arms : List (Expr V k × Body V k)} {d : Option (Expr V k)} {o : Option (Option (Val V))} :
      Eval P fr c none → EvalArms P fr arms d o → EvalArms P fr ((c, b) :: arms) d o
  | pick {k : Nat} {fr : Frame V k} {c : Expr V k} {b : Body V k}
      {arms : List (Expr V k × Body V k)} {d : Option (Expr V k)} {x : Val V}
      {o : Option (Option (Val V))} :
      Eval P fr c (some x) → EvalB P fr b o → EvalArms P fr ((c, b) :: arms) d (some o.join)
end

/-! ## 席の並びを最後の実引数に置いた呼び出し -/

/-- 列を `pre ++ [x]` に割った所の `x` は、その列の要素。 -/
theorem var_mem_of_split {α : Type} {as pre : List α} {x : α} (h : as = pre ++ [x]) :
    x ∈ as := by
  subst h
  induction pre with
  | nil => exact List.Mem.head _
  | cons a pre ih => exact List.Mem.tail _ ih

/-- `allBareB` は `AllBare` の `Bool` 版。 -/
theorem allBareB_iff {V : Type} : ∀ {k n : Nat} (ps : Params V k n), ps.allBareB = true ↔ ps.AllBare
  | _, _, .nil => ⟨fun _ => trivial, fun _ => rfl⟩
  | _, _, .bare rest => allBareB_iff rest
  | _, _, .dflt _ _ => ⟨fun h => Bool.noConfusion h, fun h => h.elim⟩

/-- 実引数の列を前と後ろに割ると、値の列も前と後ろに割れる。 -/
theorem evalArgs_append {V : Type} {P : Prog V} {f : FnName} {k : Nat} {fr : Frame V k} :
    ∀ {pre rest : List (Expr V k)} {w : List (Option (Val V))}, EvalArgs P f fr (pre ++ rest) w →
      ∃ w₁ w₂, EvalArgs P f fr pre w₁ ∧ EvalArgs P f fr rest w₂ ∧ w = w₁ ++ w₂
  | [], _, _, h => ⟨[], _, .nil, h, rfl⟩
  | e :: pre, rest, w, h => by
    change EvalArgs P f fr (e :: (pre ++ rest)) w at h
    cases h with
    | cons he hns hro ha =>
      obtain ⟨w₁, w₂, h1, h2, hw⟩ := evalArgs_append ha
      exact ⟨_ :: w₁, w₂, .cons he hns hro h1, h2, by rw [hw]; rfl⟩
    | cat he hc hro hb hl hd ha hw =>
      obtain ⟨w₁, w₂, h1, h2, hw'⟩ := evalArgs_append ha
      exact ⟨_, w₂, .cat he hc hro hb hl hd h1 rfl, h2, by rw [hw, hw', List.append_assoc]⟩
    | catTilde he hc hro hb hl hd ha hw =>
      obtain ⟨w₁, w₂, h1, h2, hw'⟩ := evalArgs_append ha
      exact ⟨_, w₂, .catTilde he hc hro hb hl hd h1 rfl, h2, by rw [hw, hw', List.append_assoc]⟩

/-- 並びを運ぶ仮引数の名前から始まる実引数の列には、導出が無い。 -/
theorem evalArgs_var_seq {V : Type} {P : Prog V} {f : FnName} {k : Nat} {fr : Frame V k}
    {i : Fin k} {ys : List (Val V)} {rest : List (Expr V k)} {w : List (Option (Val V))}
    (hfi : fr.get i = .seq ys) : ¬ EvalArgs P f fr (.var i :: rest) w := by
  intro h
  cases h with
  | cons he hns _ _ =>
    cases he
    rw [hfi] at hns
    exact hns
  | cat _ hc _ _ _ _ _ _ => exact hc

/-- 席の並びを最後の実引数に置いた呼び出しの形：実引数の列が `pre ++ [.var i]` で、`pre` に導出があり、
席 `i` の値が長さの約束を満たす並びで、呼ぶ関数は裸の口だけで、`pre` の値から `!_` を除いて数えた
残りの口が2つ以上。 -/
def SeqLast {V : Type} (P : Prog V) {k : Nat} (fr : Frame V k) (f : FnName)
    (as : List (Expr V k)) : Prop :=
  ∃ (pre : List (Expr V k)) (i : Fin k) (w : List (Option (Val V))) (ys : List (Val V)),
    as = pre ++ [.var i] ∧ EvalArgs P f fr pre w ∧ fr.get i = .seq ys ∧ Val.Long (.seq ys) ∧
    (P f).params.allBareB = true ∧ (dropVoid w).length + 2 ≤ (P f).n

/-- `SeqLast` の形の実引数の列には、どの関数を呼ぶ時も導出が無い。 -/
theorem seqLast_no_args {V : Type} {P : Prog V} {k : Nat} {fr : Frame V k} {f g : FnName}
    {as : List (Expr V k)} {w : List (Option (Val V))} (hc : SeqLast P fr f as) :
    ¬ EvalArgs P g fr as w := by
  obtain ⟨pre, i, _, ys, has, _, hfi, _, _, _⟩ := hc
  intro h
  subst has
  obtain ⟨_, _, _, h2, _⟩ := evalArgs_append h
  exact evalArgs_var_seq hfi h2

/-- 1階の並びの要素を `some` で包んだ列のどの要素も、並びでない。 -/
theorem flat_map_notSeq {V : Type} : ∀ {xs : List (Val V)}, deepB xs = false →
    ∀ {r : Option (Val V)}, r ∈ xs.map some → NotSeq r
  | [], _, _, hr => by cases hr
  | .seq _ :: _, h, _, _ => by cases h
  | .atom v :: xs, h, r, hr => by
    change r ∈ some (Val.atom v) :: xs.map some at hr
    cases hr with
    | head => exact trivial
    | tail _ hr' => exact flat_map_notSeq (xs := xs) h hr'
  | .addr g :: xs, h, r, hr => by
    change r ∈ some (Val.addr g) :: xs.map some at hr
    cases hr with
    | head => exact trivial
    | tail _ hr' => exact flat_map_notSeq (xs := xs) h hr'

/-- 導出のある実引数の値の列には、並びが無い。 -/
theorem evalArgs_notSeq {V : Type} {P : Prog V} {f : FnName} {k : Nat} {fr : Frame V k} :
    ∀ {as : List (Expr V k)} {w : List (Option (Val V))}, EvalArgs P f fr as w →
      ∀ r, r ∈ w → NotSeq r
  | [], _, h, r, hr => by
    cases h
    cases hr
  | _ :: _, _, h, r, hr => by
    cases h with
    | cons _ hns _ ha =>
      cases hr with
      | head => exact hns
      | tail _ hr' => exact evalArgs_notSeq ha r hr'
    | cat _ _ _ _ _ hd ha hw =>
      subst hw
      rcases mem_append_inv hr with h1 | h2
      · exact flat_map_notSeq hd h1
      · exact evalArgs_notSeq ha r h2
    | catTilde _ _ _ _ _ hd ha hw =>
      subst hw
      rcases mem_append_inv hr with h1 | h2
      · exact flat_map_notSeq hd h1
      · exact evalArgs_notSeq ha r h2

/-! ## N.3(d) 実引数の値の列が出る呼び出しの答えは、その列と関数だけで決まる -/

mutual
/-- 定理 N.3(d)：式の答えは1つ（同じ枠の同じ式は同じ答え）。 -/
theorem eval_det {V : Type} {P : Prog V} :
    ∀ {k : Nat} {fr : Frame V k} {e : Expr V k} {r : Option (Val V)},
      Eval P fr e r → ∀ (r' : Option (Val V)), Eval P fr e r' → r = r'
  | _, _, _, _, .lit _ => fun _ h2 => by cases h2; rfl
  | _, _, _, _, .var _ => fun _ h2 => by cases h2; rfl
  | _, _, _, _, .call ha hs hb => by
    have ihA := evalArgs_det ha
    have ihB := evalB_det hb
    intro r' h2
    cases h2 with
    | call ha' hs' hb' =>
      have hw := ihA _ ha'
      subst hw
      rw [hs] at hs'
      cases hs'
      exact congrArg Option.join (ihB _ hb')
    | callShort ha' hs' =>
      have hw := ihA _ ha'
      subst hw
      rw [hs] at hs'
      cases hs'
    | callSeqLast has hpre hfi hl hb' hn =>
      exact absurd ha (seqLast_no_args ⟨_, _, _, _, has, hpre, hfi, hl, hb', hn⟩)
  | _, _, _, _, .callShort ha hs => by
    have ihA := evalArgs_det ha
    intro r' h2
    cases h2 with
    | call ha' hs' _ =>
      have hw := ihA _ ha'
      subst hw
      rw [hs] at hs'
      cases hs'
    | callShort => rfl
    | callSeqLast has hpre hfi hl hb' hn =>
      exact absurd ha (seqLast_no_args ⟨_, _, _, _, has, hpre, hfi, hl, hb', hn⟩)
  | _, _, _, _, .callSeqLast has hpre hfi hl hb hn => by
    intro r' h2
    cases h2 with
    | call ha' _ _ =>
      exact absurd ha' (seqLast_no_args ⟨_, _, _, _, has, hpre, hfi, hl, hb, hn⟩)
    | callShort ha' _ =>
      exact absurd ha' (seqLast_no_args ⟨_, _, _, _, has, hpre, hfi, hl, hb, hn⟩)
    | callSeqLast => rfl
  | _, _, _, _, .postTilde he _ _ hr => by
    have ihE := eval_det he
    intro r' h2
    cases h2 with
    | postTilde he' _ _ hr' =>
      have hx := ihE _ he'
      cases hx
      rw [hr, hr']
  | _, _, _, _, .addrOf _ => fun _ h2 => by cases h2; rfl
  | _, _, _, _, .callAt he hc => by
    have ihE := eval_det he
    have ihC := eval_det hc
    intro r' h2
    cases h2 with
    | callAt he' hc' =>
      have hf := ihE _ he'
      cases hf
      exact ihC _ hc'
  | _, _, _, _, .andN ha => by
    have ihA := eval_det ha
    intro r' h2
    cases h2 with
    | andN => rfl
    | andS ha' _ => cases ihA _ ha'
  | _, _, _, _, .andS ha hb => by
    have ihA := eval_det ha
    have ihB := eval_det hb
    intro r' h2
    cases h2 with
    | andN ha' => cases ihA _ ha'
    | andS _ hb' => exact ihB _ hb'
  | _, _, _, _, .orS ha => by
    have ihA := eval_det ha
    intro r' h2
    cases h2 with
    | orS ha' => exact ihA _ ha'
    | orN ha' _ => cases ihA _ ha'
  | _, _, _, _, .orN ha hb => by
    have ihA := eval_det ha
    have ihB := eval_det hb
    intro r' h2
    cases h2 with
    | orS ha' => cases ihA _ ha'
    | orN _ hb' => exact ihB _ hb'
  | _, _, _, _, .prim ha hb hr => by
    have ihA := eval_det ha
    have ihB := eval_det hb
    intro r' h2
    cases h2 with
    | prim ha' hb' hr' => rw [hr, hr', ihA _ ha', ihB _ hb']

/-- 実引数の値の列は1つ。 -/
theorem evalArgs_det {V : Type} {P : Prog V} :
    ∀ {f : FnName} {k : Nat} {fr : Frame V k} {as : List (Expr V k)} {w : List (Option (Val V))},
      EvalArgs P f fr as w → ∀ (w' : List (Option (Val V))), EvalArgs P f fr as w' → w = w'
  | _, _, _, _, _, .nil => fun _ h2 => by cases h2; rfl
  | _, _, _, _, _, .cons he hns _ ha => by
    have ihE := eval_det he
    have ihA := evalArgs_det ha
    intro w' h2
    cases h2 with
    | cons he' _ _ ha' => rw [ihE _ he', ihA _ ha']
    | cat he' _ _ _ _ _ _ _ =>
      have hx := ihE _ he'
      subst hx
      exact False.elim hns
    | catTilde _ _ _ _ _ _ _ _ =>
      cases he with
      | postTilde _ _ _ hr =>
        subst hr
        exact False.elim hns
  | _, _, _, _, _, .cat he hc _ _ _ _ ha hw => by
    have ihE := eval_det he
    have ihA := evalArgs_det ha
    intro w' h2
    cases h2 with
    | cons he' hns' _ _ =>
      have hx := ihE _ he'
      rw [← hx] at hns'
      exact False.elim hns'
    | cat he' _ _ _ _ _ ha' hw' =>
      have hx := ihE _ he'
      cases hx
      rw [hw, hw', ihA _ ha']
    | catTilde _ _ _ _ _ _ _ _ => exact False.elim hc
  | _, _, _, _, _, .catTilde he _ _ _ _ _ ha hw => by
    have ihE := eval_det he
    have ihA := evalArgs_det ha
    intro w' h2
    cases h2 with
    | cons he' hns' _ _ =>
      cases he' with
      | postTilde _ _ _ hr =>
        subst hr
        exact False.elim hns'
    | cat _ hc' _ _ _ _ _ _ => exact False.elim hc'
    | catTilde he' _ _ _ _ _ ha' hw' =>
      have hx := ihE _ he'
      cases hx
      rw [hw, hw', ihA _ ha']

/-- 本体の答えは1つ。 -/
theorem evalB_det {V : Type} {P : Prog V} :
    ∀ {k : Nat} {fr : Frame V k} {b : Body V k} {o : Option (Option (Val V))},
      EvalB P fr b o → ∀ (o' : Option (Option (Val V))), EvalB P fr b o' → o = o'
  | _, _, _, _, .expr he => by
    have ih := eval_det he
    intro o' h2
    cases h2 with
    | expr he' => exact congrArg some (ih _ he')
  | _, _, _, _, .proc he => by
    have ih := eval_det he
    intro o' h2
    cases h2 with
    | proc he' => exact congrArg some (ih _ he')
  | _, _, _, _, .cases ha => by
    have ih := evalArms_det ha
    intro o' h2
    cases h2 with
    | cases ha' => exact ih _ ha'

/-- 枝のブロックの答えは1つ。 -/
theorem evalArms_det {V : Type} {P : Prog V} :
    ∀ {k : Nat} {fr : Frame V k} {arms : List (Expr V k × Body V k)} {d : Option (Expr V k)}
      {o : Option (Option (Val V))},
      EvalArms P fr arms d o → ∀ (o' : Option (Option (Val V))), EvalArms P fr arms d o' → o = o'
  | _, _, _, _, _, .noDflt => fun _ h2 => by cases h2; rfl
  | _, _, _, _, _, .dflt he => by
    have ih := eval_det he
    intro o' h2
    cases h2 with
    | dflt he' => exact congrArg some (ih _ he')
  | _, _, _, _, _, .skip hc ha => by
    have ihC := eval_det hc
    have ihA := evalArms_det ha
    intro o' h2
    cases h2 with
    | skip _ ha' => exact ihA _ ha'
    | pick hc' _ => cases ihC _ hc'
  | _, _, _, _, _, .pick hc hb => by
    have ihC := eval_det hc
    have ihB := evalB_det hb
    intro o' h2
    cases h2 with
    | skip hc' _ => cases ihC _ hc'
    | pick _ hb' => exact congrArg (fun x => some (Option.join x)) (ihB _ hb')
end

/-- 定理 N.3(d)：実引数の値の列が出る呼び出しでは、答えはその列と関数だけで決まり、呼ぶ側の枠に
依らない。 -/
theorem call_encap {V : Type} {P : Prog V} {k k' : Nat} {fr : Frame V k} {fr' : Frame V k'}
    {f : FnName} {as : List (Expr V k)} {as' : List (Expr V k')} {w : List (Option (Val V))}
    {r : Option (Val V)} (h : Eval P fr (.call f as) r) (ha : EvalArgs P f fr as w)
    (ha' : EvalArgs P f fr' as' w) : Eval P fr' (.call f as') r := by
  cases h with
  | call ha0 hs hb =>
    have hw := evalArgs_det ha0 _ ha
    subst hw
    exact Eval.call ha' hs hb
  | callShort ha0 hs =>
    have hw := evalArgs_det ha0 _ ha
    subst hw
    exact Eval.callShort ha' hs
  | callSeqLast has hpre hfi hl hb hn =>
    exact absurd ha (seqLast_no_args ⟨_, _, _, _, has, hpre, hfi, hl, hb, hn⟩)

/-! ## N.3(c) 層ごとの境目 -/

/-- 定理 N.3(c)：呼び出しの答え。実引数の値の列が出る時は、席が置けなければ（残った関数の層）評価する
所で `!_`、置けて余りが無ければ、本体の答えの「選ばれたか」の層を、関数の返す所で1度だけ潰した物
（余りが出る呼び出しには導出が無い）。席の並びを最後の実引数に置いた形（`SeqLast`）なら `!_`。 -/
theorem call_iff {V : Type} {P : Prog V} {k : Nat} {fr : Frame V k} {f : FnName}
    {as : List (Expr V k)} {r : Option (Val V)} :
    Eval P fr (.call f as) r ↔
      (∃ w, EvalArgs P f fr as w ∧
        ((seat (P f).params w = none ∧ r = none) ∨
          ∃ sfr, ∃ hs : seat (P f).params w = some (sfr, []), ∃ o,
            EvalB P (k := (P f).n) ⟨sfr.map Prod.fst, seat_frame_length hs⟩ (P f).body o ∧
              r = o.join)) ∨
      (SeqLast P fr f as ∧ r = none) := by
  constructor
  · intro h
    cases h with
    | call ha hs hb => exact Or.inl ⟨_, ha, Or.inr ⟨_, hs, _, hb, rfl⟩⟩
    | callShort ha hs => exact Or.inl ⟨_, ha, Or.inl ⟨hs, rfl⟩⟩
    | callSeqLast has hpre hfi hl hb hn =>
      exact Or.inr ⟨⟨_, _, _, _, has, hpre, hfi, hl, hb, hn⟩, rfl⟩
  · intro h
    rcases h with ⟨w, ha, ⟨hs, hr⟩ | ⟨sfr, hs, o, hb, hr⟩⟩ |
      ⟨⟨_, _, _, _, has, hpre, hfi, hl, hb, hn⟩, hr⟩
    · subst hr
      exact Eval.callShort ha hs
    · subst hr
      exact Eval.call ha hs hb
    · subst hr
      exact Eval.callSeqLast has hpre hfi hl hb hn

/-- 定理 N.3(c)：口のある関数を、実引数を1つも受けずに置いた呼び出しは、評価する所で `!_`（V4。
本体の返す所に残った裸の関数は R125）。 -/
theorem bare_fn_void {V : Type} {P : Prog V} {k : Nat} {fr : Frame V k} {f : FnName}
    (hn : (P f).n ≠ 0) : Eval P fr (.call f []) none :=
  Eval.callShort EvalArgs.nil (ite_eq_right hn)

/-- 定理 N.2(e)・N.3(c)：選ばれた腕（条件が値の腕）の値が入れ子の枝のブロックで、その中のどの条件も
通らず既定の行も無ければ、外の腕の答えが `!_` で、外の後ろの腕や既定の行へは進まない。 -/
theorem nested_no_fallthrough {V : Type} {P : Prog V} {k : Nat} {fr : Frame V k}
    {c : Expr V k} {x : Val V} {inner arms : List (Expr V k × Body V k)} {d : Option (Expr V k)}
    {o : Option (Option (Val V))} (hc : Eval P fr c (some x)) (hi : EvalArms P fr inner none none)
    (h : EvalB P fr (.cases ((c, .cases inner none) :: arms) d) o) : o = some none :=
  evalB_det h _ (EvalB.cases (EvalArms.pick hc (EvalB.cases hi)))

/-! ## N.3(a) `$` と `@` -/

/-- 定理 N.3(a)：`@$f` は `f` の呼び出しと同じ答え。 -/
theorem at_dollar {V : Type} {P : Prog V} {k : Nat} {fr : Frame V k} {f : FnName}
    {as : List (Expr V k)} {r : Option (Val V)} :
    Eval P fr (.callAt (.addrOf f) as) r ↔ Eval P fr (.call f as) r := by
  constructor
  · intro h
    cases h with
    | callAt he hc =>
      cases he
      exact hc
  · intro h
    exact Eval.callAt (Eval.addrOf f) h

/-- 定理 N.3(a)：`@` に答えがあるのは先が番地 `$f` の時だけで、その答えは `f` の呼び出しの答え。 -/
theorem at_inv {V : Type} {P : Prog V} {k : Nat} {fr : Frame V k} {e : Expr V k}
    {as : List (Expr V k)} {r : Option (Val V)} (h : Eval P fr (.callAt e as) r) :
    ∃ f, Eval P fr e (some (.addr f)) ∧ Eval P fr (.call f as) r := by
  cases h with
  | callAt he hc => exact ⟨_, he, hc⟩

/-! ## N.2(b)(c) 枝のブロックの答え -/

/-- 腕の全部の条件と値の導出。`vs` は（条件の値, 腕の値を腕の返す所で潰した物）の並び。 -/
inductive AllArms {V : Type} (P : Prog V) {k : Nat} (fr : Frame V k) :
    List (Expr V k × Body V k) → List (Option (Val V) × Option (Val V)) → Prop
  | nil : AllArms P fr [] []
  | cons {c : Expr V k} {b : Body V k} {arms : List (Expr V k × Body V k)} {cv : Option (Val V)}
      {bo : Option (Option (Val V))} {vs : List (Option (Val V) × Option (Val V))} :
      Eval P fr c cv → EvalB P fr b bo → AllArms P fr arms vs →
        AllArms P fr ((c, b) :: arms) ((cv, bo.join) :: vs)

/-- 既定の行の導出。`none` は既定の行が無い。 -/
inductive DfltVal {V : Type} (P : Prog V) {k : Nat} (fr : Frame V k) :
    Option (Expr V k) → Option (Option (Val V)) → Prop
  | none : DfltVal P fr none none
  | some {e : Expr V k} {r : Option (Val V)} : Eval P fr e r → DfltVal P fr (some e) (some r)

/-- 全部の腕と既定の行に導出がある時、腕の並びの答えは `caseVal` の答え。 -/
theorem evalArms_caseVal {V : Type} {P : Prog V} {k : Nat} {fr : Frame V k}
    {d : Option (Expr V k)} {dv : Option (Option (Val V))} (hD : DfltVal P fr d dv) :
    ∀ {arms : List (Expr V k × Body V k)} {vs : List (Option (Val V) × Option (Val V))},
      AllArms P fr arms vs → ∀ {o : Option (Option (Val V))}, EvalArms P fr arms d o →
        o = caseVal vs dv
  | _, _, .nil, _, h => by
    cases h with
    | noDflt => cases hD; rfl
    | dflt he =>
      cases hD with
      | some he' => exact congrArg some (eval_det he _ he')
  | _, _, .cons hc hb hA, _, h => by
    cases h with
    | skip hc' ha =>
      cases eval_det hc _ hc'
      exact evalArms_caseVal hD hA ha
    | pick hc' hb' =>
      cases eval_det hc _ hc'
      cases evalB_det hb _ hb'
      rfl

/-- 定理 N.2(b)：全部の腕と既定の行に導出がある時、枝のブロックの答えは、枝の選び `caseVal` の
答え（選んだ腕の答えそのもの）。 -/
theorem cases_eq_caseVal {V : Type} {P : Prog V} {k : Nat} {fr : Frame V k}
    {arms : List (Expr V k × Body V k)} {vs : List (Option (Val V) × Option (Val V))}
    {d : Option (Expr V k)} {dv : Option (Option (Val V))} {o : Option (Option (Val V))}
    (hA : AllArms P fr arms vs) (hD : DfltVal P fr d dv)
    (h : EvalB P fr (.cases arms d) o) : o = caseVal vs dv := by
  cases h with
  | cases ha => exact evalArms_caseVal hD hA ha

/-- 定理 N.2(c)：全部の腕と既定の行に導出がある時、枝のブロックの答え（返す所で潰した物）と、
腕を `(c₁ & v₁) | … | 既定` に並べた鎖の答えが違うのは、選んだ腕の値が `!_` で、後ろの鎖が値を
持つ所だけ。 -/
theorem cases_ne_chain_iff {V : Type} {P : Prog V} {k : Nat} {fr : Frame V k}
    {arms : List (Expr V k × Body V k)} {vs : List (Option (Val V) × Option (Val V))}
    {d : Option (Expr V k)} {dv : Option (Option (Val V))} {o : Option (Option (Val V))}
    (hA : AllArms P fr arms vs) (hD : DfltVal P fr d dv)
    (h : EvalB P fr (.cases arms d) o) :
    o.join ≠ chainVal vs dv ↔
      ∃ i, firstSome (vs.map (·.1)) = some i ∧ (vs[i]?).map (·.2) = some none ∧
        (chainVal (vs.drop (i + 1)) dv).isSome = true := by
  rw [cases_eq_caseVal hA hD h]
  exact case_ne_chain_iff vs dv

/-! ## N.4(b) 枝の条件は前提が残ったかだけで効く -/

/-- 2つの腕の並びの腕の値が同じで、元の条件に答えがあれば、替えた条件にも、値か `!_` かが同じ答えが
ある（元から替えた方への片向き）。 -/
inductive SameCond {V : Type} (P : Prog V) {k : Nat} (fr : Frame V k) :
    List (Expr V k × Body V k) → List (Expr V k × Body V k) → Prop
  | nil : SameCond P fr [] []
  | cons {c c' : Expr V k} {b : Body V k} {arms arms' : List (Expr V k × Body V k)} :
      (∀ r, Eval P fr c r → ∃ r', Eval P fr c' r' ∧ r.isSome = r'.isSome) →
        SameCond P fr arms arms' → SameCond P fr ((c, b) :: arms) ((c', b) :: arms')

/-- 腕の並びの答えは、条件を `SameCond` で替えても同じ。 -/
theorem evalArms_sameCond {V : Type} {P : Prog V} {k : Nat} {fr : Frame V k}
    {d : Option (Expr V k)} :
    ∀ {arms arms' : List (Expr V k × Body V k)}, SameCond P fr arms arms' →
      ∀ {o : Option (Option (Val V))}, EvalArms P fr arms d o → EvalArms P fr arms' d o
  | _, _, .nil, _, h => h
  | _, _, .cons hcc hs, _, h => by
    cases h with
    | skip hc ha =>
      obtain ⟨r', hc', hiso⟩ := hcc none hc
      cases r' with
      | none => exact EvalArms.skip hc' (evalArms_sameCond hs ha)
      | some _ => cases hiso
    | pick hc hb =>
      obtain ⟨r', hc', hiso⟩ := hcc _ hc
      cases r' with
      | none => cases hiso
      | some _ => exact EvalArms.pick hc' hb

/-- 定理 N.4(b)：枝の条件は「前提が残ったか」（値か `!_` か）としてだけ効く。元のブロックに答えが
あれば、条件を値か `!_` かが同じ別の式（たとえば、成り立てば前提を返し、外れたら `!_` を返す証人）に
替えたブロックの答えも同じ。 -/
theorem cases_sameCond {V : Type} {P : Prog V} {k : Nat} {fr : Frame V k}
    {arms arms' : List (Expr V k × Body V k)} {d : Option (Expr V k)}
    {o : Option (Option (Val V))} (hs : SameCond P fr arms arms')
    (h : EvalB P fr (.cases arms d) o) : EvalB P fr (.cases arms' d) o := by
  cases h with
  | cases ha => exact EvalB.cases (evalArms_sameCond hs ha)

/-! ## N.4(c) `|` は `!_` の時だけ他を探す -/

/-- 定理 N.4(c)：`|` の左が値なら、右を読まずに左（右の導出は要らない）。 -/
theorem or_left_val {V : Type} {P : Prog V} {k : Nat} {fr : Frame V k} {a b : Expr V k}
    {v : Val V} (ha : Eval P fr a (some v)) : Eval P fr (.or a b) (some v) :=
  Eval.orS ha

/-- 定理 N.4(c)：`|` の答えは、左が値ならその値、左が `!_` の時だけ右の答え。 -/
theorem or_inv {V : Type} {P : Prog V} {k : Nat} {fr : Frame V k} {a b : Expr V k}
    {r : Option (Val V)} (h : Eval P fr (.or a b) r) :
    (∃ v, Eval P fr a (some v) ∧ r = some v) ∨ (Eval P fr a none ∧ Eval P fr b r) := by
  cases h with
  | orS ha => exact Or.inl ⟨_, ha, rfl⟩
  | orN ha hb => exact Or.inr ⟨ha, hb⟩

/-- `&` の答えは、左が `!_` なら `!_`、左が値の時だけ右の答え。 -/
theorem and_inv {V : Type} {P : Prog V} {k : Nat} {fr : Frame V k} {a b : Expr V k}
    {r : Option (Val V)} (h : Eval P fr (.and a b) r) :
    (Eval P fr a none ∧ r = none) ∨ (∃ x, Eval P fr a (some x) ∧ Eval P fr b r) := by
  cases h with
  | andN ha => exact Or.inl ⟨ha, rfl⟩
  | andS ha hb => exact Or.inr ⟨_, ha, hb⟩

/-- 定理 N.4(c)：両側に導出がある時、`|` の答えは I.4 の `orO`（`!_` は `|` の両側の単位、
`orO_laws`。`&` は `and_eq_andO` で `andO`、`!_` は両側の零、`andO_laws`）。 -/
theorem or_eq_orO {V : Type} {P : Prog V} {k : Nat} {fr : Frame V k} {a b : Expr V k}
    {ra rb r : Option (Val V)} (ha : Eval P fr a ra) (hb : Eval P fr b rb)
    (h : Eval P fr (.or a b) r) : r = orO ra rb := by
  cases h with
  | orS ha' =>
    cases eval_det ha _ ha'
    rfl
  | orN ha' hb' =>
    cases eval_det ha _ ha'
    exact (eval_det hb _ hb').symm

/-- 両側に導出がある時、`&` の答えは `andO`。 -/
theorem and_eq_andO {V : Type} {P : Prog V} {k : Nat} {fr : Frame V k} {a b : Expr V k}
    {ra rb r : Option (Val V)} (ha : Eval P fr a ra) (hb : Eval P fr b rb)
    (h : Eval P fr (.and a b) r) : r = andO ra rb := by
  cases h with
  | andN ha' =>
    cases eval_det ha _ ha'
    rfl
  | andS ha' hb' =>
    cases eval_det ha _ ha'
    exact (eval_det hb _ hb').symm

/-! ## N.5(a) くり返しは呼び出しからしか来ない -/

/-- 呼び出し（`call`・`callAt`）と後置 `~` の無い式。 -/
def Expr.CallFree {V : Type} {k : Nat} : Expr V k → Prop
  | .lit _ => True
  | .var _ => True
  | .call _ _ => False
  | .addrOf _ => True
  | .callAt _ _ => False
  | .postTilde _ => False
  | .and a b => a.CallFree ∧ b.CallFree
  | .or a b => a.CallFree ∧ b.CallFree
  | .prim _ a b => a.CallFree ∧ b.CallFree

mutual
/-- 呼び出しと後置 `~` の無い本体。 -/
def Body.CallFree {V : Type} {k : Nat} : Body V k → Prop
  | .expr e => e.CallFree
  | .proc rows last => (procExpr rows last).CallFree
  | .cases arms d => armsCallFree arms ∧ d.elim True fun e => e.CallFree

/-- 呼び出しと後置 `~` の無い腕の並び。 -/
def armsCallFree {V : Type} {k : Nat} : List (Expr V k × Body V k) → Prop
  | [] => True
  | (c, b) :: arms => c.CallFree ∧ b.CallFree ∧ armsCallFree arms
end

/-- 呼び出しと後置 `~` の無い式には答えがある。 -/
theorem callFree_eval {V : Type} {P : Prog V} {k : Nat} {fr : Frame V k} :
    ∀ (e : Expr V k), e.CallFree → ∃ r, Eval P fr e r
  | .lit v, _ => ⟨_, Eval.lit v⟩
  | .var i, _ => ⟨_, Eval.var i⟩
  | .call _ _, h => h.elim
  | .addrOf f, _ => ⟨_, Eval.addrOf f⟩
  | .callAt _ _, h => h.elim
  | .postTilde _, h => h.elim
  | .and a b, ⟨ha, hb⟩ =>
    match callFree_eval a ha with
    | ⟨none, hA⟩ => ⟨_, Eval.andN hA⟩
    | ⟨some _, hA⟩ =>
      match callFree_eval b hb with
      | ⟨_, hB⟩ => ⟨_, Eval.andS hA hB⟩
  | .or a b, ⟨ha, hb⟩ =>
    match callFree_eval a ha with
    | ⟨some _, hA⟩ => ⟨_, Eval.orS hA⟩
    | ⟨none, hA⟩ =>
      match callFree_eval b hb with
      | ⟨_, hB⟩ => ⟨_, Eval.orN hA hB⟩
  | .prim _ a b, ⟨ha, hb⟩ =>
    match callFree_eval a ha, callFree_eval b hb with
    | ⟨_, hA⟩, ⟨_, hB⟩ => ⟨_, Eval.prim hA hB rfl⟩

mutual
/-- 定理 N.5(a)：呼び出しと後置 `~` の無い本体には答えがある。答えの無い走りが出るのは、呼び出しか
後置 `~` の所だけ。 -/
theorem callFree_evalB {V : Type} {P : Prog V} {k : Nat} {fr : Frame V k} :
    ∀ (b : Body V k), b.CallFree → ∃ o, EvalB P fr b o
  | .expr e, h =>
    match callFree_eval (P := P) (fr := fr) e h with
    | ⟨_, he⟩ => ⟨_, EvalB.expr he⟩
  | .proc rows last, h =>
    match callFree_eval (P := P) (fr := fr) (procExpr rows last) h with
    | ⟨_, he⟩ => ⟨_, EvalB.proc he⟩
  | .cases arms d, ⟨ha, hd⟩ =>
    match callFree_evalArms arms d ha hd with
    | ⟨_, h⟩ => ⟨_, EvalB.cases h⟩

/-- 呼び出しと後置 `~` の無い枝のブロックには答えがある。 -/
theorem callFree_evalArms {V : Type} {P : Prog V} {k : Nat} {fr : Frame V k} :
    ∀ (arms : List (Expr V k × Body V k)) (d : Option (Expr V k)), armsCallFree arms →
      (d.elim True fun e => e.CallFree) → ∃ o, EvalArms P fr arms d o
  | [], none, _, _ => ⟨_, EvalArms.noDflt⟩
  | [], some e, _, hd =>
    match callFree_eval (P := P) (fr := fr) e hd with
    | ⟨_, he⟩ => ⟨_, EvalArms.dflt he⟩
  | (c, b) :: arms, d, ⟨hc, hb, ha⟩, hd =>
    match callFree_eval (P := P) (fr := fr) c hc with
    | ⟨none, hC⟩ =>
      match callFree_evalArms arms d ha hd with
      | ⟨_, h⟩ => ⟨_, EvalArms.skip hC h⟩
    | ⟨some _, hC⟩ =>
      match callFree_evalB b hb with
      | ⟨_, h⟩ => ⟨_, EvalArms.pick hC h⟩
end

/-! ## 大きい歩みの例 -/

section EvalExamples

/-- 例の値の演算 `-`：両側が整数ならその差。`!_` は両側の単位（V5）。並びと番地は `!_`。 -/
def subI : Option (Val Int) → Option (Val Int) → Option (Val Int)
  | some (.atom a), some (.atom b) => some (.atom (a - b))
  | some (.atom a), none => some (.atom a)
  | none, some (.atom b) => some (.atom b)
  | _, _ => none

/-- 例の比べ `<`：成り立てば左、外れたら `!_`（V6）。 -/
def ltI : Option (Val Int) → Option (Val Int) → Option (Val Int)
  | some (.atom a), some (.atom b) => if a < b then some (.atom a) else none
  | _, _ => none

/-- 例の比べ `>`：成り立てば左、外れたら `!_`（V6）。 -/
def gtI : Option (Val Int) → Option (Val Int) → Option (Val Int)
  | some (.atom a), some (.atom b) => if b < a then some (.atom a) else none
  | _, _ => none

/-- 例のプログラム。名前 0 は `f2 : x y ? x - y`、名前 1 は `g : x ?` ⏎ `⇥x > 0 : 3 < 2` ⏎ `⇥9`、
名前 2 は `lp : x ? lp x`、名前 3 は `h :` ⏎ `⇥⇥x` ⏎ `⇥⇥y : 0` ⏎ `⇥? x - y`（既定値 0 の y を持つ）。
ほかの名前は、名前 2 を呼ぶ `lp` と同じ本体。 -/
def exP : Prog Int
  | 0 => ⟨2, psAB, .expr (.prim subI (.var ⟨0, by decide⟩) (.var ⟨1, by decide⟩))⟩
  | 1 => ⟨1, .bare .nil,
      .cases [(.prim gtI (.var ⟨0, by decide⟩) (.lit 0), .expr (.prim ltI (.lit 3) (.lit 2)))]
        (some (.lit 9))⟩
  | 3 => ⟨2, psSc, .expr (.prim subI (.var ⟨0, by decide⟩) (.var ⟨1, by decide⟩))⟩
  | _ => ⟨1, .bare .nil, .expr (.call 2 [.var ⟨0, by decide⟩])⟩

/-- 席の無い枠。 -/
def fr0 : Frame Int 0 := ⟨[], rfl⟩

/-- R83 の例 `f2 (3 < 2) 1 2` は -1：`!_` は消えて口を使わない。 -/
example : Eval exP fr0 (.call 0 [.prim ltI (.lit 3) (.lit 2), .lit 1, .lit 2])
    (some (.atom (-1))) := by
  have h := Eval.call (P := exP) (fr := fr0) (f := 0)
    (as := [.prim ltI (.lit 3) (.lit 2), .lit 1, .lit 2])
    (w := [none, some (.atom 1), some (.atom 2)]) (sfr := [(.atom 1, .arg), (.atom 2, .arg)])
    (.cons (.prim (.lit 3) (.lit 2) rfl) trivial (.prim _ _ _)
      (.cons (.lit 1) trivial (.lit 1) (.cons (.lit 2) trivial (.lit 2) .nil)))
    rfl (.expr (.prim (.var _) (.var _) rfl))
  exact h

/-- 裸の `f2` は、評価する所で `!_`。 -/
example : Eval exP fr0 (.call 0 []) none := bare_fn_void (by decide)

/-- 11-19 の枝の決め：`g 1` は、選んだ腕の値 `3 < 2` が `!_` なので `!_` で、既定の行 9 へは進まない。 -/
example : Eval exP fr0 (.call 1 [.lit 1]) none := by
  have h := Eval.call (P := exP) (fr := fr0) (f := 1) (w := [some (.atom 1)])
    (sfr := [(.atom 1, .arg)]) (.cons (.lit 1) trivial (.lit 1) .nil) rfl
    (.cases (.pick (x := .atom 1) (.prim (.var _) (.lit 0) rfl) (.expr (.prim (.lit 3) (.lit 2) rfl))))
  exact h

/-- 同じ腕を鎖 `(x > 0 & 3 < 2) | 9` に並べると 9（仕様の V8 の読み）。 -/
example : chainVal [((some (.atom 1) : Option (Val Int)), (none : Option (Val Int)))]
    (some (some (.atom 9))) = some (.atom 9) := rfl

/-- 既定値の無い口に `!_` が来れば、関数が残って本体に入らず `!_`：`lp (3 < 2)` は `!_`。 -/
example : Eval exP fr0 (.call 2 [.prim ltI (.lit 3) (.lit 2)]) none :=
  Eval.callShort (w := [none]) (.cons (.prim (.lit 3) (.lit 2) rfl) trivial (.prim _ _ _) .nil) rfl

/-- 実引数の根で関数が残る形には規則を置かない：`f2 (f2 1) 1 2` は、実引数の根の `f2 1` で関数が
残るので、導出が無い（Sign では合成へ進む、V3）。 -/
example : ¬ ∃ r, Eval exP fr0 (.call 0 [.call 0 [.lit 1], .lit 1, .lit 2]) r := by
  intro ⟨r, h⟩
  have hno : ¬ RootOk exP fr0 (.call 0 [.lit 1]) := by
    intro hr
    cases hr with
    | call hw _ hs =>
      cases hw with
      | cons he _ _ hn =>
        cases hn
        cases he
        exact absurd hs (by decide)
      | cat _ hc _ _ _ _ _ _ => exact hc
  have ha : ∃ w, EvalArgs exP 0 fr0 [.call 0 [.lit 1], .lit 1, .lit 2] w := by
    cases h with
    | call ha _ _ => exact ⟨_, ha⟩
    | callShort ha _ => exact ⟨_, ha⟩
    | @callSeqLast _ _ _ _ _ i _ _ _ _ _ _ _ _ => exact i.elim0
  obtain ⟨w, ha⟩ := ha
  cases ha with
  | cons _ _ hr _ => exact hno hr
  | cat _ _ hr _ _ _ _ _ => exact hno hr

/-- 評価する所では、既定値の口だけが開いた `h 5` を既定値で埋める（R107）：`h 5` は 5。 -/
example : Eval exP fr0 (.call 3 [.lit 5]) (some (.atom 5)) := by
  have h := Eval.call (P := exP) (fr := fr0) (f := 3) (as := [.lit 5]) (w := [some (.atom 5)])
    (sfr := [(.atom 5, .arg), (.atom 0, .dflt)]) (.cons (.lit 5) trivial (.lit 5) .nil) rfl
    (.expr (.prim (.var _) (.var _) rfl))
  exact h

/-- 実引数の根では既定値で埋めない：実引数の根に置いた `h 5` は関数が残る（中が1項の括りの部分適用は
関数のまま、R124）。 -/
example : ¬ RootOk exP fr0 (.call 3 [.lit 5]) := by
  intro hr
  cases hr with
  | call hw _ hc =>
    cases hw with
    | cons he _ _ hn =>
      cases hn
      cases he
      exact absurd hc (by decide)
    | cat _ hc' _ _ _ _ _ _ => exact hc'

/-- 既定値のある口に `!_` が来れば口を使う（R83）ので、実引数の根に置いた `h 5 (3 < 2)` は関数が
残らない。 -/
example : RootOk exP fr0 (.call 3 [.lit 5, .prim ltI (.lit 3) (.lit 2)]) :=
  .call (w := [some (.atom 5), none])
    (.cons (.lit 5) trivial (.lit 5) (.cons (.prim (.lit 3) (.lit 2) rfl) trivial (.prim _ _ _) .nil))
    (by decide) rfl

/-- `|` の左が値なら右を読まない：`1 | lp 0` は 1 で、右の `lp 0`（席に値を置いて自分を呼ぶ）の
導出は要らない。 -/
example : Eval exP fr0 (.or (.lit 1) (.call 2 [.lit 0])) (some (.atom 1)) :=
  Eval.orS (Eval.lit 1)


/-- 例の値の演算 `+`。 -/
def plusI : Option (Val Int) → Option (Val Int) → Option (Val Int)
  | some (.atom a), some (.atom b) => some (.atom (a + b))
  | some (.atom a), none => some (.atom a)
  | none, some (.atom b) => some (.atom b)
  | _, _ => none

/-- 例の値の演算：原子2つの並置。両側が原子の時だけ、その2つの並び。ほかは `!_`。 -/
def pairI : Option (Val Int) → Option (Val Int) → Option (Val Int)
  | some (.atom a), some (.atom b) => some (.seq [.atom a, .atom b])
  | _, _ => none

/-- 例の値の演算：`,` に当たる演算。両側の値を要素にした並び（答えの段は、両側の段のいちばん上より
1つ上）。どちらかが `!_` なら `!_`。 -/
def commaI : Option (Val Int) → Option (Val Int) → Option (Val Int)
  | some a, some b => some (.seq [a, b])
  | _, _ => none

/-- 裸の口3つ。 -/
def psABC : Params Int 0 3 := .bare (.bare (.bare .nil))

/-- 裸の口4つ。 -/
def psABCD : Params Int 0 4 := .bare (.bare (.bare (.bare .nil)))

/-- 例のプログラム。
- 0 `add : x y ? x + y`、1 `pp : x ? x x`、2 `pa : a ? add a`。
- 3 `m2`：口1つ x で、本体は、`x` と `x + 1` の並置と、`x + 2` と `x + 3` の並置を `,` で並べた物。
- 4 `fst : x y ? x`、5 `f4`（裸の口4つ a b c d で、本体は `a + b + c + d`）、6 `f3`（裸の口3つで、本体は
  3つの和）、7 `inc : x ? x + 1`、8 `sc`（裸の口 x と既定値 0 の口 y で、本体は `x + y`）。
- 並置は `pairI`、`,` は `commaI` に置く。ほかの名前は口の無い関数。 -/
def rcP : Prog Int
  | 0 => ⟨2, psAB, .expr (.prim plusI (.var ⟨0, by decide⟩) (.var ⟨1, by decide⟩))⟩
  | 1 => ⟨1, .bare .nil, .expr (.prim pairI (.var ⟨0, by decide⟩) (.var ⟨0, by decide⟩))⟩
  | 2 => ⟨1, .bare .nil, .expr (.call 0 [.var ⟨0, by decide⟩])⟩
  | 3 => ⟨1, .bare .nil, .expr (.prim commaI
      (.prim pairI (.var ⟨0, by decide⟩) (.prim plusI (.var ⟨0, by decide⟩) (.lit 1)))
      (.prim pairI (.prim plusI (.var ⟨0, by decide⟩) (.lit 2))
        (.prim plusI (.var ⟨0, by decide⟩) (.lit 3))))⟩
  | 4 => ⟨2, psAB, .expr (.var ⟨0, by decide⟩)⟩
  | 5 => ⟨4, psABCD, .expr (.prim plusI (.prim plusI (.var ⟨0, by decide⟩) (.var ⟨1, by decide⟩))
      (.prim plusI (.var ⟨2, by decide⟩) (.var ⟨3, by decide⟩)))⟩
  | 6 => ⟨3, psABC, .expr (.prim plusI (.prim plusI (.var ⟨0, by decide⟩) (.var ⟨1, by decide⟩))
      (.var ⟨2, by decide⟩))⟩
  | 7 => ⟨1, .bare .nil, .expr (.prim plusI (.var ⟨0, by decide⟩) (.lit 1))⟩
  | 8 => ⟨2, psSc, .expr (.prim plusI (.var ⟨0, by decide⟩) (.var ⟨1, by decide⟩))⟩
  | _ => ⟨0, .nil, .expr (.lit 0)⟩

/-- 席に並び `1 2` を持つ枠（`pa ~vs` の a：前置 `~` で1項にして渡した器。どう来たかは模型の外）。 -/
def frS : Frame Int 1 := ⟨[.seq [.atom 1, .atom 2]], rfl⟩

/-- `pp 3` は `3 3`。 -/
theorem pp3 : Eval rcP fr0 (.call 1 [.lit 3]) (some (.seq [.atom 3, .atom 3])) := by
  have h := Eval.call (P := rcP) (fr := fr0) (f := 1) (as := [.lit 3]) (w := [some (.atom 3)])
    (sfr := [(.atom 3, .arg)]) (.cons (.lit 3) trivial (.lit 3) .nil) rfl
    (.expr (.prim (.var _) (.var _) rfl))
  exact h

/-- 実引数の根に置いた `pp 3` は、関数が残らない。 -/
theorem pp3_root : RootOk rcP fr0 (.call 1 [.lit 3]) :=
  .call (w := [some (.atom 3)]) (.cons (.lit 3) trivial (.lit 3) .nil) (by decide) rfl

/-- `m2 1` は、行 `1 2` と行 `3 4` の2階の並び。 -/
theorem m21 : Eval rcP fr0 (.call 3 [.lit 1])
    (some (.seq [.seq [.atom 1, .atom 2], .seq [.atom 3, .atom 4]])) := by
  have h := Eval.call (P := rcP) (fr := fr0) (f := 3) (as := [.lit 1]) (w := [some (.atom 1)])
    (sfr := [(.atom 1, .arg)]) (.cons (.lit 1) trivial (.lit 1) .nil) rfl
    (.expr (.prim (.prim (.var _) (.prim (.var _) (.lit 1) rfl) rfl)
      (.prim (.prim (.var _) (.lit 2) rfl) (.prim (.var _) (.lit 3) rfl) rfl) rfl))
  exact h

/-- 実引数の根に置いた `m2 1` は、関数が残らない。 -/
theorem m21_root : RootOk rcP fr0 (.call 3 [.lit 1]) :=
  .call (w := [some (.atom 1)]) (.cons (.lit 1) trivial (.lit 1) .nil) (by decide) rfl

/-- `add (pp 3)` は 6：根の呼び出しの答えの1階の並び `3 3` を、裸の口2つへ繋ぐ（`EvalArgs.cat`）。 -/
theorem add_pp3 : Eval rcP fr0 (.call 0 [.call 1 [.lit 3]]) (some (.atom 6)) := by
  have h := Eval.call (P := rcP) (fr := fr0) (f := 0) (as := [.call 1 [.lit 3]])
    (w := [some (.atom 3), some (.atom 3)]) (sfr := [(.atom 3, .arg), (.atom 3, .arg)])
    (.cat pp3 trivial pp3_root rfl ((longB_iff _).mp rfl) rfl .nil rfl) rfl
    (.expr (.prim (.var _) (.var _) rfl))
  exact h

/-- `add (pp 3)~` は 6：1階の並び `3 3` は1段下ろしても変わらず、その要素を裸の口2つへ繋ぐ
（`EvalArgs.catTilde`）。 -/
theorem add_pp3_tilde : Eval rcP fr0 (.call 0 [.postTilde (.call 1 [.lit 3])]) (some (.atom 6)) := by
  have h := Eval.call (P := rcP) (fr := fr0) (f := 0) (as := [.postTilde (.call 1 [.lit 3])])
    (w := [some (.atom 3), some (.atom 3)]) (sfr := [(.atom 3, .arg), (.atom 3, .arg)])
    (.catTilde pp3 trivial pp3_root rfl ((longB_iff _).mp rfl) rfl .nil rfl) rfl
    (.expr (.prim (.var _) (.var _) rfl))
  exact h

/-- 枠 `frS`（席 a に並び `1 2`）の `add a` は `!_`（`Eval.callSeqLast`）。`pa ~vs` の本体の形。 -/
theorem add_a : Eval rcP frS (.call 0 [.var ⟨0, by decide⟩]) none :=
  Eval.callSeqLast (pre := []) (i := ⟨0, by decide⟩) (w := []) (ys := [.atom 1, .atom 2])
    rfl .nil rfl ((longB_iff _).mp rfl) rfl (by decide)

end EvalExamples

end SignMath.Scope
