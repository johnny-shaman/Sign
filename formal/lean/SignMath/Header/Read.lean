/-!
# 読む段の header：行の項を呼び出しへ畳む所（Mathlib を使わない）

muse の枝の TypeScript の読む段、experimental/core の src/syntax.ts（a67b291a）の readProgram が、
.st を読み戻した header（名前ごとの関数か値かと口の数、HeaderSig）を表に置いて、行の項の並びを
適用・並び・合成の木へ畳む所を、小さな模型に置く。

このファイルは import を持たず、Mathlib も SignMath の他のファイルも使わない。どの証明も
`Classical.choice` を使わない（`#print axioms` で確かめる）。

## 表と署名

表 `σ : Name → Sig` は、名前ごとに値（`val`）か、口が m 個開いた関数（`fn m`）かを持つ。実装の表の項
DefEntry {kind, arity?} の写しで、種類 A は `val`、種類 L で口の数のある項は `fn` その数、種類 L で
口の数の無い仮置き（木が unit）は `fn 1`（remainingArity と arityOf が unit に 1 を返す）。読み終えた
定義の項には、定義の行で読んだ署名（`readRhs` の2つ目）を置く。実装の読み終えた定義の項は、定義の行で
kindOf が数えた種類を持ち、口の数の欄を持たず（readProgram、syntax.ts:2153-2154）、口の数は使う時に名前の木
から数える（「数え方」の節）。表どうしは点ごとの一致 `Agree` で比べる。

## 写した所

- 1歩 `step` は feedTerm、`feedChain` は feedChain、`newStage` は newStage、`stageTree`・`entryTree` は
  同じ名前の関数の写し（syntax.ts:824-985）。項の Sig が `fn m` なら、積みの上が関数の鎖の時は段を足して
  合成し、そうでない時は段1つの鎖を積む。項が値なら、積みの上が鎖の時は鎖へ与え、そうでない時は値を積む。
  鎖へ与える時、段が2つ以上でどの段も手つかずで最初の段の口が1つなら、合成に丸ごと適用する。そうでない時は
  段を前から順に見て、口の尽きた段を飛ばし、与えた段の口を1つ減らし、口が残ればそこで止まり、尽きれば
  その段の木を次の段へ渡す。最後の段まで渡ると値になる。
- `step` は表に、項の署名 `sigTok σ t` を通してだけ触れる。
- `fn 0` の項も実装と同じく、口0の段として積む。`feedChain` はこの段を飛ばすので、後に来た値が鎖を
  置き換えて値として残る（header {f: fn 0} の下の `r : f 5` は、実装でも模型でも木 5 になる。`exZero`）。
- 終わり `finish` は stackTree の写しで、積みが1つならその木、2つ以上なら並び（construct）。
- 行の読み `readRhs`・`runFrom`・`run` は readProgram の定義の行の読み（syntax.ts:2097-2168）。ブロック本体の
  `name : params ?`（`Rhs.blk`）は自分を本物の lambda で引き、header を見ない。1行の定義（`Rhs.line`・
  `Rhs.expr`）は、読む間、自分を仮置き {unit, L, keptArity} で引く（`forceL`、syntax.ts:1873-1876・
  2148-2152）。
- 初めの表 `init H g` は、readProgram の P2 の推し `g`（syntax.ts:1775-1850。定義の名前の仮置きで、
  定義の無い名前は値）を、readProgram が header `H` の名指す名前で上書きした物（syntax.ts:1858-1866）。
  P2 は定義の行を上から順に見て推しを置き、同じ名前の後の行の推しで書き替える（syntax.ts:1802-1835）。
  模型は推しを引数 `g` に取る。

## 勝ち方

同じ名前の定義の行が2つ以上ある時に、表の項をどちらの定義の物にするかを、引数 `keep : Keep` に取る。
- `first`（先勝ち）は readProgram の definedHere と settleDefine（syntax.ts:2053-2069・2104-2107、呼ぶ所は
  2121・2130・2144・2156）の写し。前の行でその名前を定義していなければ、定義の行は読んだ署名で表の項を
  書き替える。定義していれば、右辺はふつうの定義と同じく自分の仮置きを先に置いて読み、行の木は木の列に残し、
  読み終えたら表の項を、行を読む前の項（先の定義の項）に戻す。
- `last`（後勝ち）は、どの定義の行も読んだ署名で表の項を書き替える。後の行は後の定義の署名で読む。alpha1 の
  仕様の P2 は、後の行が新しい定義を引くと決めている。

どちらの勝ち方が Sign の読みかは、模型は決めない。`runFrom` は前の行で定義した名前を列 D に積み、`seen D n` が
n を定義済みかを返し、`settle` が定義の行で表に置く署名を返す。どの名前も高々1度しか定義しない行の列では、
2つの勝ち方の読みは同じ（`run_once`）。

## 数え方

1行の式の定義の署名は、数え方 `cnt : (Name → Sig) → Tree → Sig`（`Cnt`）で、自分を仮置きにした表と読んだ木から
数える。`readRhs`・`runFrom`・`run`・`oracleRow`・`Consistent` は数え方を引数に取る。lambda（`Rhs.blk`・
`Rhs.line`）の署名は、どの数え方でも口の数 `fn p`。数え方の合同 `CntCongr cnt` は、表が点ごとに一致すればどの木の
署名も同じことで、芯と系はこれを前提に、どの数え方でも成り立つ形で書く。数え方を2つ置く。
- `sg`：kindOf と remainingArity の写し（syntax.ts:652-743）で、名前は表の項を引く。合成は kindOf のとおり
  関数で、口の数は頭の段の口の数（remainingArity の compose の枝）。頭の段が値の時（口の尽きた適用など）と段が
  無い時は口1つで、arityOf が合成に返す数と同じ。実装の remainingArity は、口の数の欄の無い名前（読み終えた
  定義の名前）では定義の木を辿って数え、通った名前に戻ると数えるのを止め（undefined）、その適用の種類は A
  になる。`sg` の数える種類が実装の kindOf の種類と同じになるのは、名前の表の項の口の数が、remainingArity が
  その名前に数える数の時。源 `c : c c`⏎`d : c 1`⏎`d 1` を header {c: fn 2, d: fn 1} で読むと、この header は
  `sg` と整合で、模型の `d 1` は (apply d 1)、実装の d は種類 A で `d 1` は (construct d 1) になる（`exCC_*`）。
- `useSig`：口の数は arityOf の写し `arityOfT`（lambda は口の数、名前は表の項が `fn m` なら m で値なら 1、
  ほかは 1）で、種類は `sg` が表の項から数える種類。experimental/core の src/syntax.ts（a67b291a）の newStage は
  段の口の数を arityOf で数え（867-871）、arityOf は口の数の欄の無い名前では定義の木を辿り、適用と合成の木に
  1 を返す（746-762）。`useSig` は、読み終えた定義の名前を使う時のこの段の口の数を、定義の行で数えて表の項に置く。

実装は、読み終えた1行の式の定義の名前に2つの数を使う。その名前を頭に置いた適用の種類は、kindOf の
remainingArity が定義の木を辿って数えた口の数で決まり、その名前の段の口の数は arityOf が数える。定義の木が
適用か合成の時、2つの数は分かれる（g が口3つの時の `p : g 1` では、remainingArity は 2、arityOf は 1）。模型の
表の項は1つの署名で、`sg` は1つ目の数を、`useSig` は2つ目の数を、定義の行で数えて項に置く。

どちらの数え方が Sign の口の数かは、模型は決めない。

模型は、名前の署名を定義の行で数えて表に置き、名前を使う時は表の項を引く。1行ずつ読んだ木 `oracleRow` は
勝ち方を引数に取らず、数え方に依らない（`oracleRow_cnt`）。だから、2つの合同な数え方のどちらとも整合な表の
下では、読んだ木の列は同じ（`run_cnt`）。`exF_*` の header {r: val, g: fn 3, p: fn 2, s: val} は `sg` と整合で
`useSig` と整合でなく、s の木が数え方で分かれる（`exF_trees`・`exF_use_trees`）。整合な表 τ の下では、読む間の
どの表も τ と点ごとに一致し（`run_eq_oracle`・`agree_prefix`）、表に署名を置く1行の式の定義の名前が関数なら、
その項は、定義を τ で読んだ木を、τ と点ごとに一致するどの表で数えた署名とも等しい（`recount_eq_entry`）。だから
整合の下では、関数の名前の表に置いた署名は、使う時の表で定義の木を同じ数え方で数え直した署名と同じ。

## 整合

`Consistent keep cnt τ rows` は、上から順に見て、どの定義の行も、数え方 cnt と表 τ で読んだ時に表に置く署名
（`settle`）が τ の項に等しいこと。header の (fn, arity) が、模型の読み（`readRhs` の2つ目、1行の式では cnt の
数）が表に署名を置く定義の行で数える種類と口の数に合うことを言う。表に署名を置く定義の行（`Placed`）は、
後勝ちではどの定義の行も、先勝ちではその名前の最初の定義の行。整合は、表に署名を置くどの定義の行も、τ で読んだ
署名が τ の項に等しいことと同じ（`consistent_iff_placed`）。後勝ちでは、どの定義の行も τ で読んだ署名が τ の項に
等しいことと同じ（`consistent_last_iff`）。名前の一意は前提にしない。
- 後勝ち：整合な表の下では、同じ名前の定義の行はどれも同じ署名を読む（`consistent_same_name`）。だから口の数の
  違う1行の lambda で同じ名前を2度定義する行の列は、どの数え方でも、どの表とも整合でない
  （`redefine_arity_not_consistent`）。
- 先勝ち：同じ名前の2つ目以後の定義の行は、除いても足しても整合を変えない（`consistent_first_redefine`）。だから
  同じ名前を1行の lambda で2度定義する2行だけの列 [n : line p₁ b₁, n : line p₂ b₂] は、2つの口の数が違っても、
  最初の定義の口の数 fn p₁ を名前の項に持つ表とは、どの数え方でも整合（`redefine_arity_first_consistent`）。
- 後勝ちで整合な表は、どちらの勝ち方でも整合で（`consistent_of_last`）、その下では2つの勝ち方の木の列は同じ
  （`run_keep`）。先勝ちで整合な表が後勝ちで整合とは限らない（`exR_consistent`）。
- 整合は、τ から読み始めて、行の列のどの頭の部分を読み終えても表が τ と点ごとに一致することと同じ
  （`consistent_iff_prefix`）。

## 模型の外

- 穴（口に置いた unit の `_`、R16・R34・R46）と、穴の後の関数の書き換え（G7）、括りの席（seat、R64）、
  unit の段の素通し（R74）。
- 構造体の欄の取り出し（getBirthKind）、中置の演算子、括弧と括り、裸の `name :` のブロック（仮引数の
  ブロックと欄のブロック）、包みの読み込み（spreadImport）、既定値、export の印。
- 仮引数と定義の名前の重なり。模型の仮引数は字句 `par` に分けて、いつも値とする。実装は仮引数の名前も
  表で引く。
- 名前の口の数の数え直し。数え方を引数に取ることで模型に入った所と、残る所がある。
  - 入った所：読み終えた定義の名前を使う時の段の口の数。`useSig` は、実装の newStage が使う時に arityOf で
    数える段の口の数を、定義の行で数えて表に置く。源 `r : p 2 3`⏎`g : a b c ? a`⏎`p : g 1`⏎`s : p 2 3` を
    deriveHeader の出す header {r: val, g: fn 3, p: fn 2, s: val} で読むと、実装の r は (apply (apply p 2) 3)、
    s は (construct (apply p 2) 3) になり、`useSig` で読んだ模型の木も同じ（`exF_use_trees`）。この header は
    `useSig` と整合でなく（`exF_use_not_consistent`）、`sg` と整合（`exF_consistent`）。
  - 残る所：種類と口の数を1つの署名で持つ所。読み終えた1行の式の定義の名前を頭に置いた適用の種類を、実装は
    remainingArity の数（「数え方」の節の1つ目の数）で決め、模型は表のその名前の項で決める。`useSig` の項は
    2つ目の数なので、その名前の定義の木が適用か合成で remainingArity の数が2以上の時、`useSig` と整合な表の
    下でも種類が分かれる。源 `g : a b c ? a`⏎`p : g 1`⏎`q : p 2`⏎`q 4` を header {g: fn 3, p: fn 1, q: val} で
    読むと、この header は `useSig` と整合で、模型の q は値で `q 4` は (construct q 4)、実装の q は種類 L で
    `q 4` は (apply q 4) になる（`exQ_use_*`）。header の項も口の数を1つ持つ。源 `a 1 1`⏎`q : a 1`⏎`q 5`⏎
    `a : b 1`⏎`a 1 1`⏎`r : a 1`⏎`r 5` を b が口3つの header で読むと、a・q・r の項を項無し・値・口0〜3の関数の
    どれにしても、実装では、a の定義の上と下の `a 1 1` どうしか、`q 5` と `r 5` の木の形が違う（header
    {a: fn 1} では `q 5` は (construct q 5)、`r 5` は (apply r 5)。header {a: fn 2} では上の `a 1 1` は
    (apply (apply a 1) 1)、下は (construct (apply a 1) 1)）。
  - 残る所：数え直しが終わらない所。arityOf は通った名前を覚えないので、名前の木が名前を通って自分へ戻る
    定義の後でその名前を使うと、実装の数え直しが終わらず、読む段が落ちる（RangeError）。`e : e` の後の `e 1`
    は header 無しでも header {e: fn 1} でも、`a : b`⏎`b : a` の後の `a 1` は header {a: fn 1, b: fn 1} で
    落ちる。模型（`sg`）では header {e: fn 1} は整合で、`e 1` は (apply e 1) になる（`exSelf_*`）。
  - 残る所：同じ名前の2つ目の1行の定義が自分を読む間の口の数。実装の仮置き（readProgram の keptArity、
    syntax.ts:1873-1876）は表の項の口の数の欄だけを引き、読み終えた定義の項はこの欄を持たない。だから header
    の有無によらず、2つ目の1行の定義は自分を口1つで引く。源 `f : x y ? x`⏎`f : x y ? f x y` を読むと、
    header 無しでも header {f: fn 2} でも、実装の2つ目の本体は (construct (apply f x) y) になる。模型は
    `forceL` を今の表の項に当て、どちらでも本体は (apply (apply f x) y) になる（`exG*`）。実装の先勝ちでは、
    この本体は木の列に残り、表の項は先の定義の物に戻る。源 `f : x y ? x`⏎`f : x y ? f x y`⏎`r : f 1 2` では、
    実装の r は (apply (apply f 1) 2) で、値の段（evaluateProgram）でも compileProgram でも r は 1。
  - 残る所：同じ名前の2つ目以後の定義の行が、名前だけの木で自分の名前へ戻る別名を引く時の口の数。実装の
    arityOf（syntax.ts:746-762）は、口の数の欄の無い別名の項から名前の木を辿り、読んでいる行の自分の仮置きで
    数える。ブロック本体の仮置きは2つ目の定義の lambda（syntax.ts:2139）で、口の数はその仮引数の数。1行の定義の
    仮置きは {unit, L, keptArity}（syntax.ts:2150）で、先の定義の項に口の数の欄が無いので口1つ。模型は、別名の
    定義の行で数えて表に置いた署名を引く。源 `e : x ? 1`⏎`b : e`⏎`e : x y ?`⏎`⇥b 1 1` を header 無しでも
    header {e: fn 1, b: fn 1} でも、実装の2つ目の本体は (apply (apply b 1) 1)。模型は、推し {e: fn 1, b: fn 1}
    の表が先勝ちと整合で、本体は (construct (apply b 1) 1)（`exAlias_first`）。源 `e : x y ? 1`⏎`b : e`⏎`e : b 1 1` を header
    {e: fn 2, b: fn 2} で読むと、実装の3行目は (construct (apply b 1) 1)。模型は、この header が先勝ちと整合で、
    3行目は (apply (apply b 1) 1)（`exAlias_line`）。実装でも模型でも、2つ目の e の行の後は表の e の項が先の
    定義の物に戻り、この2つの源で木が分かれるのは2つ目の e の行だけ。1つ目の源の後に足した `r : b 1 1` は、
    どちらでも (construct (apply b 1) 1)。
  - 残る所：整合でない表の下で、定義の行の後に表の項が変わる時の数え直し。模型は定義の行で数えた署名を表に
    置いたまま引き、実装は使う時の表で名前の木から数え直す。源 `p : g`⏎`g : a b c ? a`⏎`p 1 2 3` を header
    {g: fn 2} で読むと、p の定義の行の g の項は fn 2 で、g の定義の行で fn 3 に変わる。実装の `p 1 2 3` は
    (apply (apply (apply p 1) 2) 3)、模型はどちらの数え方でも (construct (apply (apply p 1) 2) 3) になる
    （`exLate`）。この header は、どの数え方とも整合でない（`exLate_not_consistent`）。
- 推しの出どころ。模型は推し `g` を引数に取り、整合を前提に置く。P2 は同じ名前の後の行の推しで書き替える
  （syntax.ts:1802-1835）。header がその名前を名指さない時、初めの表のその名前の項が、先の定義の行で読む署名と
  違えば、先勝ちと整合でない。源 `q : f 1`⏎`f : x ? x`⏎`f : 7`⏎`r : f 1` を header 無しで読むと、両方の定義
  より上の q は (construct f 1)、下の r は (apply f 1) で、値の段では q は `<function> 1`、r は 1。模型の先勝ち
  でも、推し {f: val} の表の下で q は (construct f 1)、r は (apply f 1) で、この表は整合でない。推し {f: fn 1}
  の表は整合で、q も r も (apply f 1)（`exGuess_*`）。

## header を出す側

header を出す側、experimental/core の src/types.ts（a67b291a）の deriveHeader は模型に入れていない。
deriveHeader の書く矢の深さは、部分適用の名前 `p : g 1`（g は口3つ）では 2 で、`sg` の数 fn 2 と同じ
（`useSig` の数は fn 1）。lambda を返す lambda `k : a ? [b ? a - b]` では 2 で、どちらの数え方の数 fn 1 とも
違う。deriveHeader の出す header が、先勝ちの下で `sg` と整合でない源の形に、次の3つがある。3つ目の形には、
整合な源もある。
- 口の数。lambda を返す lambda では、矢の深さが口の数より多い。源 `u : k 1 2`⏎`k : a ? [b ? a - b]`⏎
  `v : k 1 2` で、deriveHeader は `k : Int -> Int -> Int`（{fn, 2}）と書き、読む段の k の口は1つ。この header
  は `sg` とも `useSig` とも整合でない。この header で読むと、u は (apply (apply k 1) 2)、v は
  (construct (apply k 1) 2) になる。
- `?` の型を値と書く所。源 `u : s 7`⏎`f : g f`⏎`g : a b ? a`⏎`s : f 2`⏎`v : s 7` で、deriveHeader は
  `s : ?`（値）と書き、読む段の s の種類は L。この header で読むと、u は (construct s 7)、v は (apply s 7)
  になる。この header は `useSig` と整合で、`useSig` で読んだ模型の u と v はどちらも (construct s 7)
  （`exDer_*`）。f の定義の木は合成で（remainingArity は 2、arityOf は 1）、s の種類は、実装では L、模型では
  値になる（「模型の外」の種類と口の数の所）。
- 同じ名前の2つの定義。deriveTypes は定義の行を全部 solve に渡し（types.ts:1056-1060）、solve は名前ごとに型を
  1つ持つ（types.ts:463-497）。同じ名前の2つの行の型の印字が違うと、型のまだ辿れていない量 lessKnown
  （types.ts:261-281）の小さい方が残り、等しいと `?` になる。先勝ちの模型では、整合な header は名前の項に
  最初の定義の署名を持つ（`consistent_iff_placed`）。
  - 整合な源：`f : x ? x`⏎`f : x y ? x`⏎`r : f 1 2` では、deriveHeader は f を {fn, 1}（先の定義の口の数）と
    書く。同じ口の数の2つの定義 `q : f 1 2`⏎`f : x y ? y`⏎`f : x y ? x`⏎`r : f 1 2` では f を {fn, 2} と書き、
    q も r も (apply (apply f 1) 2)。この2つの header は、どちらの数え方でも先勝ちと整合。
  - 整合でない源：前の源の定義の順を入れ替えて上に行を足した `q : f 1 2`⏎`f : x y ? x`⏎`f : x ? x`⏎`r : f 1 2`
    では、deriveHeader は f を {fn, 1}（後の定義の口の数）と書く。この header で読むと q は
    (construct (apply f 1) 2)、r は (apply (apply f 1) 2) で、値の段では q は `<function> 2`、r は 1。源
    `q : f 1`⏎`f : x ? x`⏎`f : 7`⏎`r : f 1` では f を値と書き、`q : f 1`⏎`f : x ? x`⏎`f : x y ? 1`⏎`r : f 1`
    では2つの行の型が `?` になって f を値と書く。どちらもこの header で読むと q は (construct f 1)、r は
    (apply f 1)。この3つの header は、どちらの数え方でも先勝ちと整合でない。

## 定理の並び

芯と系は、数え方の合同 `CntCongr cnt` を前提に取り、どちらの勝ち方でも成り立つ。
- 合同：`sigTok_congr`・`fold_congr`・`rd_congr`（表が点ごとに一致すれば、どの行も同じ木）、`sg_congr`、
  `upd_congr`、`readRhs_congr`（数え方の合同を前提に取る）、`oracleRow_congr`（どの数え方でも成り立つ）。表の
  書き替えの補題 `name_eq_or_ne`・`upd_same`・`upd_self_agree`・`upd_upd`・`rd_upd_self`。
- 数え方：`cntCongr_sg`、`arityOfT_congr`・`cntCongr_useSig`（2つの数え方は合同）、`oracleRow_cnt`（1行ずつ
  読んだ木は数え方に依らない）。
- 字句に無い名前：`fold_congr_on`（行の字句ごとに署名が同じなら同じ畳み）、`rd_upd_notin`（行の字句に無い
  名前の項を書き替えても同じ木）。
- 勝ち方の補題：`seen_cons_self`・`seen_cons_ne`・`seen_cons_of`、`settle_false`・`settle_last`・
  `settle_first_true`・`settle_fresh`・`settle_of_head`・`settle_agree`。
- 芯 `run_eq_oracle`（D を一般にした形は `runFrom_eq_oracle`）：合同な数え方 cnt と、勝ち方 keep で整合な表 τ に
  ついて、τ と点ごとに一致する表から読み始めると、各行の木は τ だけを与えて1行ずつ読んだ木 `oracleRow cnt τ`
  （定義の行は自分を仮置きで引く）に等しく、読み終えた表も τ と点ごとに一致する。
- 系 `run_init`：初めの表 `init H g` が整合なら、各行の木は `init H g` で1行ずつ読んだ木。系 `run_final`：
  整合なら、各行の木は読み終えた表で1行ずつ読んだ木（写しの補題 `map_pointwise`）。系 `run_cnt`：表が2つの
  合同な数え方のどちらとも整合なら、木の列はどちらの数え方でも同じ。
- 整合の言い替え：`consistent_iff_placed`（D を一般にした形は `consistentFrom_iff`、補題 `fresh_cons_define`・
  `fresh_cons_plain`）、`consistent_last_iff`（`placed_mem`・`placed_last_iff`、列の補題 `mem_append_cons`・
  `split_of_mem`）、`consistent_sub`（表に署名を置く行が元の列でも置く行なら、整合は移る）・`consistent_of_last`。
  後勝ちの `consistent_same_name`・`redefine_arity_not_consistent`。先勝ちの `consistent_first_redefine`（D を
  一般にした形は `consistentFrom_redefine`、補題 `consistentFrom_congr_seen`）・`redefine_arity_first_consistent`。
  `consistent_iff_prefix`（向きごとに `agree_prefix`・`consistentFrom_of_prefix`。頭の部分の補題
  `consistentFrom_take`）。
- 勝ち方の系：`run_once`（D を一般にした形は `runFrom_once`。どの名前も高々1度しか定義しない行の列では、2つの
  勝ち方の読みは同じ）、`run_keep`（後勝ちで整合な表の下では、2つの勝ち方の木の列は同じ）。
- 数え直し：`recount_eq_entry`（整合なら、表に署名を置く1行の式の定義の名前が関数の時、その項は、定義を τ で
  読んだ木を、τ と点ごとに一致するどの表で数えた署名とも等しい）。
- 自分の行：`self_expr`・`self_line`（`forceL (τ n) = τ n` なら、自分の行の本体は τ で読んだ木）、
  `self_expr_notin`（右辺の字句に自分の名前が無ければ、1行の式の定義の木は右辺を τ で読んだ木）、
  `self_line_of_consistent`・`self_blk_of_consistent`（整合なら、表に署名を置く lambda の定義の本体は τ で読んだ
  木）、`readRhs_blk_free`（ブロック本体の定義の読みは、表の自分の項に依らない）。
- 系（位置に依らない）：`run_at`（i 番の行の木は、その行を τ で読んだ木）、`run_same_tree`（τ で1行だけ
  読んだ木が同じ2つの行は、どこに立っていても同じ木）、`run_same_row`（同じ行は、どこに立っていても同じ木）、
  `run_same_expr`・`run_same_expr_plain`（右辺の字句が同じ1行の式の定義の行は、名前が違っても、どちらの
  名前も右辺の字句に無ければ同じ木で、同じ字句の平の行とも同じ木）、`consistent_perm`（後勝ちで整合な列を
  並べ替えた列は、どちらの勝ち方でも整合）、`run_perm`（並べ替えた2つの列がどちらも整合なら、木の列は並べ替えた
  行を τ で読んだ列で、元の木の列の並べ替え）・`run_perm_last`（元の列が後勝ちで整合な時）。並べ替えの補題
  `perm_map`。

## 例の並び

例は、`exF_use_*`・`exF1_use_*`・`exQ_use_*`・`exDer_use_*` は数え方 `useSig` で、`exF_p_sig`・`exLate*` は
両方の数え方で、ほかは `sg` で読む。`exR*`・`exGuess*`・`exAlias*` のほかの例は、行の列を読む所で勝ち方 keep を
引数に取り、どちらの勝ち方でも同じ答えを示す（`exG*` のほかは、どの名前も高々1度しか定義しない）。
- `exA_*`：add2 を1行の lambda（口2つ）で定義し、上と下の行で `add2 3 4` を読む。header {add2: fn 2} では
  上も下も (apply (apply add2 3) 4)（`exA_same_row` は `run_same_row` から）。header 無し（推しは fn 1）では
  整合でなく、上は (construct (apply add2 3) 4)、下は (apply (apply add2 3) 4) で、同じ行の木が違う
  （`exA_none_not_same_row`）。
- `exB_*`：1行の自己呼び出し `f : x y ? f y x`。header {f: fn 2} では本体が (apply (apply f y) x)、
  header 無しでは (construct (apply f y) x)。
- `exBblk_*`：ブロック本体の自己呼び出し `f : x y ?`⏎`⇥f y x`。header {f: fn 2} でも header 無しでも本体は
  (apply (apply f y) x) で、header 無しの1行の lambda の木と違う。
- `exC_*`：f は口1つの lambda なのに header {f: fn 2}。上の `f 3 4` は (apply (apply f 3) 4)、下は
  (construct (apply f 3) 4) で、同じ行の木が違う。整合でない。
- `exD_*`：`n : n 5` と平の行 `n 5`、header {n: val}。整合で、それでも自分の行は (apply n 5)、平の行は
  (construct n 5)。右辺が自分の名前を含むこの行では、`self_expr` の前提 `forceL (τ n) = τ n` が外せない。
- `exE*`：f・g を口1つの lambda で定義し、上と下の行で `f g 3` を読む。header {f: fn 1, g: fn 1} でも
  header 無しでも整合で、上も下も (apply (compose f g) 3)。
- `exF_*`：`r : p 2 3`⏎`g : a b c ? a`⏎`p : g 1`⏎`s : p 2 3` と header {r: val, g: fn 3, p: fn 2, s: val}。
  `sg` では整合で、r と s はどちらも (apply (apply p 2) 3)。r と s は名前が違い、右辺の字句が同じで、どちらの
  名前も右辺に無いので同じ木（`exF_same` は `run_same_expr` から）。実装の s は (construct (apply p 2) 3)。
  p の定義の行で読んだ署名は、`sg` では fn 2、`useSig` では fn 1（`exF_p_sig`）。
- `exF_use_*`：同じ源と header を `useSig` で読む。p の署名は fn 1 で、整合でない（`exF_use_not_consistent`）。
  r は (apply (apply p 2) 3)、s は (construct (apply p 2) 3) で、実装の読む段の木と同じ。r と s は右辺の字句が
  同じ1行の式の定義の行で、どちらの名前も右辺に無いのに木が違う（`exF_use_split`）。
- `exF1_use_*`：同じ源を header {r: val, g: fn 3, p: fn 1, s: val} と `useSig` で読む。整合で、r も s も
  (construct (apply p 2) 3)（`exF1_use_same` は `run_same_expr` から）。
- `exQ_use_*`：`g : a b c ? a`⏎`p : g 1`⏎`q : p 2`⏎`q 4` と header {g: fn 3, p: fn 1, q: val} を `useSig` で
  読む。整合で、q の定義の木は (apply p 2)、`q 4` は (construct q 4)。
- `exDer_*`：`u : s 7`⏎`f : g f`⏎`g : a b ? a`⏎`s : f 2`⏎`v : s 7` と deriveHeader の header {u: val, f: fn 1,
  g: fn 2, s: val, v: val}（f の口の数の無い項は fn 1）。`useSig` と整合で、u も v も (construct s 7)。`sg` とは
  整合でない（f の定義の行で読んだ署名は fn 2）。
- `exLate*`：`p : g`⏎`g : a b c ? a`⏎`p 1 2 3` と header {g: fn 2}。どちらの数え方でも、p の項は fn 2 で、
  g の項は g の定義の行で fn 3 になり（`exLate_entries`）、`p 1 2 3` は (construct (apply (apply p 1) 2) 3)。
  どの数え方とも整合でない。
- `exG*`：`f : x y ? x`⏎`f : x y ? f x y`。2つの定義の口の数が同じで、答えは勝ち方に依らない。header {f: fn 2}
  は整合で、模型の2つ目の本体は (apply (apply f x) y)。header 無しでは整合でなく、本体は同じ。
- `exSelf_*`：`e : e` と平の行 `e 1`、header {e: fn 1}。整合で、木は e と (apply e 1)。
- `exCC_*`：`c : c c`⏎`d : c 1`⏎`d 1` と header {c: fn 2, d: fn 1}。整合で、木は (compose c c)、(apply c 1)、
  (apply d 1)。
- `exZero*`：header {f: fn 0} の下の `r : f 5` は木 5 で、この header は整合。
- `exR*`：先勝ちと後勝ちで読みが分かれる最小の例。`f : x ? x`⏎`f : x y ? x`⏎`f 1 2` を header 無し（推しは
  fn 1）で読む。先勝ちでは整合で、`f 1 2` は (construct (apply f 1) 2)。後勝ちでは整合でなく、`f 1 2` は
  (apply (apply f 1) 2)（`exR_trees`・`exR_split`・`exR_consistent`）。実装の `f 1 2` は (construct (apply f 1) 2)
  で、header {f: fn 2} でも同じ。1つ目と2つ目の行を入れ替えた列は、同じ表と先勝ちで整合でなく、先勝ちの整合は
  並べ替えで移るとは限らない（`exR_perm`）。入れ替えた列の実装の `f 1 2` は (apply (apply f 1) 2)。
- `exGuess_*`：`q : f 1`⏎`f : x ? x`⏎`f : 7`⏎`r : f 1`。後の定義の綴りから来た推し {f: val} の表は先勝ちと整合で
  なく、先勝ちの q は (construct f 1)、r は (apply f 1)。後勝ちでは q も r も (construct f 1)。先の定義の綴りから
  来た推し {f: fn 1} の表は先勝ちと整合で、q も r も (apply f 1)。
- `exAlias_*`：同じ名前の2つ目の定義の行が、自分へ戻る別名 `b : e` を引く。`e : x ? 1`⏎`b : e`⏎`e : x y ?`⏎
  `⇥b 1 1`⏎`r : b 1 1` を header 無し（推しは e・b とも fn 1）で読むと、先勝ちと整合で、2つ目の e の本体は
  (construct (apply b 1) 1)、r も (construct (apply b 1) 1)（`exAlias_first`）。`e : x y ? 1`⏎`b : e`⏎`e : b 1 1`
  と header {e: fn 2, b: fn 2} は先勝ちと整合で、2つ目の e の木は (apply (apply b 1) 1)（`exAlias_line`）。
-/

namespace SignMath.Header

/-! ## 表・字句・木 -/

/-- 名前。 -/
abbrev Name := Nat

/-- 表の項の署名。`val` は値、`fn m` は口が m 個開いた関数。 -/
inductive Sig where
  | val
  | fn (m : Nat)

/-- 行の字句。`nm` は表で引く名前、`lit` は字面、`par` は囲む lambda の仮引数（いつも値）。 -/
inductive Tok where
  | nm (x : Name)
  | lit (k : Nat)
  | par (i : Nat)

/-- 読んだ木。`app` は適用、`cons` は並び（construct）、`comp` は合成、`lam p b` は口が p 個の lambda。 -/
inductive Tree where
  | lit (k : Nat)
  | nm (x : Name)
  | par (i : Nat)
  | app (f a : Tree)
  | cons (ts : List Tree)
  | comp (ts : List Tree)
  | lam (p : Nat) (b : Tree)

/-- 表どうしの点ごとの一致。 -/
def Agree (σ τ : Name → Sig) : Prop := ∀ x, σ x = τ x

/-- 名前 n の項を s に書き替えた表。 -/
def upd (σ : Name → Sig) (n : Name) (s : Sig) : Name → Sig :=
  fun x => if x = n then s else σ x

/-- 字句の署名。名前は表で引き、字面と仮引数は値。 -/
def sigTok (σ : Name → Sig) : Tok → Sig
  | .nm x => σ x
  | .lit _ => .val
  | .par _ => .val

/-- 字句の木。 -/
def tokTree : Tok → Tree
  | .nm x => .nm x
  | .lit k => .lit k
  | .par i => .par i

/-- 1行の定義が自分を読む間の仮置きの署名。値は口1つの関数として、関数はその口の数のまま引く。 -/
def forceL : Sig → Sig
  | .val => .fn 1
  | .fn m => .fn m

/-! ## 積みの機械 -/

/-- 関数の鎖の段（ChainStage の写し）。`fed` は与えた順の実引数、`left` は残りの口、`init` は初めの口。 -/
structure Stage where
  fn : Tree
  fed : List Tree
  left : Nat
  init : Nat

/-- 新しい段（newStage の写し）。口の数は項の署名の数。 -/
def newStage (t : Tree) (m : Nat) : Stage := ⟨t, [], m, m⟩

/-- 段の木（stageTree の写し）。頭に与えた実引数を順に適用する。 -/
def stageTree (s : Stage) : Tree := s.fed.foldl Tree.app s.fn

/-- 鎖の木（entryTree の写し）。段1つならその段の木、2つ以上なら合成。 -/
def entryTree : List Stage → Tree
  | [s] => stageTree s
  | ch => .comp (ch.map stageTree)

/-- 積みの項。`val` は値の木、`fnc` は実引数を待つ関数の鎖。 -/
inductive Item where
  | val (t : Tree)
  | fnc (ch : List Stage)

/-- 積みの項の木。 -/
def itemTree : Item → Tree
  | .val t => t
  | .fnc ch => entryTree ch

/-- 鎖の頭に段を1つ戻す。値はそのまま。 -/
def consI (s : Stage) : Item → Item
  | .val t => .val t
  | .fnc ch => .fnc (s :: ch)

/-- 鎖の段を前から順に見て、来た木を与える（feedChain の段ごとの部分の写し）。
口の尽きた段は飛ばし、口が残ればそこで止め、尽きればその段の木を次の段へ渡す。 -/
def feedGo (inc : Tree) : List Stage → Item
  | [] => .val inc
  | s :: rest =>
    match s.left with
    | 0 => consI s (feedGo inc rest)
    | 1 =>
      let s' : Stage := ⟨s.fn, s.fed ++ [inc], 0, s.init⟩
      consI s' (feedGo (stageTree s') rest)
    | k + 2 => .fnc (⟨s.fn, s.fed ++ [inc], k + 1, s.init⟩ :: rest)

/-- 段が手つかず（何も与えていず、口が初めのまま）か。 -/
def fresh (s : Stage) : Bool := s.fed.isEmpty && Nat.beq s.left s.init

/-- 鎖へ値を1つ与える（feedChain の写し）。段が2つ以上でどれも手つかずで、最初の段の口が1つなら、
合成に丸ごと適用する。そうでない時は `feedGo`。 -/
def feedChain (ch : List Stage) (arg : Tree) : Item :=
  match ch with
  | s1 :: _ :: _ =>
    match ch.all fresh && Nat.beq s1.left 1 with
    | true => .val (.app (.comp (ch.map stageTree)) arg)
    | false => feedGo arg ch
  | _ => feedGo arg ch

/-- 1歩（feedTerm の写し）。項の署名 s が関数なら、上の鎖に段を足すか、新しい鎖を積む。
値なら、上の鎖へ与えるか、値を積む。積みは頭が上。 -/
def step (s : Sig) (st : List Item) (t : Tok) : List Item :=
  match s, st with
  | .fn m, .fnc ch :: rest => .fnc (ch ++ [newStage (tokTree t) m]) :: rest
  | .fn m, _ => .fnc [newStage (tokTree t) m] :: st
  | .val, .fnc ch :: rest => feedChain ch (tokTree t) :: rest
  | .val, _ => .val (tokTree t) :: st

/-- 終わり（stackTree の写し）。積みを読んだ順に戻し、1つならその木、そうでなければ並び。 -/
def finish (st : List Item) : Tree :=
  match st.reverse.map itemTree with
  | [t] => t
  | ts => .cons ts

/-- 表 σ で1行の字句の列を読んだ木。 -/
def rd (σ : Name → Sig) (w : List Tok) : Tree :=
  finish (w.foldl (fun st t => step (sigTok σ t) st t) [])

/-! ## 数え方 -/

/-- 1行の式の定義の署名の数え方。表と読んだ木から署名を返す。 -/
abbrev Cnt := (Name → Sig) → Tree → Sig

/-- 数え方の合同：表が点ごとに一致すれば、どの木の署名も同じ。 -/
def CntCongr (cnt : Cnt) : Prop := ∀ σ τ t, Agree σ τ → cnt σ t = cnt τ t

/-- 適用の署名（remainingArity の apply の枝）。頭の口が2つ以上なら1つ減った関数、そうでなければ値。 -/
def appSig : Sig → Sig
  | .fn (m + 2) => .fn (m + 1)
  | _ => .val

/-- 木の署名（kindOf と remainingArity の写し）。合成は kindOf のとおり関数で、口の数は頭の段の口の数。
頭の段が値の時（口の尽きた適用など）と段が無い時は口1つで、arityOf が合成に返す数と同じ。 -/
def sg (σ : Name → Sig) : Tree → Sig
  | .lit _ => .val
  | .par _ => .val
  | .cons _ => .val
  | .nm x => σ x
  | .app f _ => appSig (sg σ f)
  | .comp [] => .fn 1
  | .comp (s :: _) => forceL (sg σ s)
  | .lam p _ => .fn p

/-- 署名の口の数。`fn m` は m、値は 1。 -/
def sigArity : Sig → Nat
  | .fn m => m
  | .val => 1

/-- 木の口の数（experimental/core の src/syntax.ts（a67b291a）の arityOf の写し（746-762））。lambda は口の数、
名前は表の項の口の数（値なら 1）、ほかは 1。 -/
def arityOfT (σ : Name → Sig) : Tree → Nat
  | .lam p _ => p
  | .nm x => sigArity (σ x)
  | _ => 1

/-- 種類を s から、口の数を m から取った署名。s が値なら値、関数なら口が m 個の関数。 -/
def withArity : Sig → Nat → Sig
  | .val, _ => .val
  | .fn _, m => .fn m

/-- 使う時の数え方。種類は `sg` と同じで、口の数は `arityOfT`。experimental/core の src/syntax.ts（a67b291a）の
newStage が段の口の数を arityOf で数える所（867-871）の写し。 -/
def useSig (σ : Name → Sig) (t : Tree) : Sig := withArity (sg σ t) (arityOfT σ t)

/-! ## 行の読み -/

/-- 定義の右辺。`blk p body` はブロック本体の `name : params ?`、`line p body` は1行の lambda、
`expr w` は1行の式。 -/
inductive Rhs where
  | blk (p : Nat) (body : List Tok)
  | line (p : Nat) (body : List Tok)
  | expr (w : List Tok)

/-- 行。`define n r` は定義、`plain w` は平の行。 -/
inductive Row where
  | define (n : Name) (r : Rhs)
  | plain (w : List Tok)

/-- 定義の右辺を数え方 cnt と表 σ で読み、木と、その名前の署名を返す。ブロック本体は自分を本物の lambda で、
1行の定義は自分を仮置き `forceL (σ n)` で引く。lambda の署名は口の数、1行の式の署名は、読んだ木を仮置きの
表で cnt で数えた物。 -/
def readRhs (cnt : Cnt) (σ : Name → Sig) (n : Name) : Rhs → Tree × Sig
  | .blk p b => (.lam p (rd (upd σ n (.fn p)) b), .fn p)
  | .line p b => (.lam p (rd (upd σ n (forceL (σ n))) b), .fn p)
  | .expr w =>
    let σs := upd σ n (forceL (σ n))
    let t := rd σs w
    (t, cnt σs t)

/-- 同じ名前の定義の行が2つ以上ある時に、表の項に残す定義。`first` は先の定義（先勝ち）、`last` は後の定義
（後勝ち）。 -/
inductive Keep where
  | first
  | last

/-- 名前の列 D に名前 n があるか。 -/
def seen : List Name → Name → Bool
  | [], _ => false
  | m :: D, n => if n = m then true else seen D n

/-- 定義の行が表の名前の項に置く署名。`b` はその名前を前の行で定義したか、`old` は行を読む前の項、`new` は
行で読んだ署名。先勝ちで前に定義していれば `old`（先の定義の項に戻す）、ほかは `new`。 -/
def settle (keep : Keep) (b : Bool) (old new : Sig) : Sig :=
  match b, keep with
  | true, .first => old
  | _, _ => new

/-- 行の列を勝ち方 keep、数え方 cnt と表 σ で上から順に読む。D は前の行で定義した名前の列。定義の行は、表の
その名前の項を `settle` の署名に書き替え、その名前を D に積む。木の列と読み終えた表を返す。 -/
def runFrom (keep : Keep) (cnt : Cnt) :
    List Name → (Name → Sig) → List Row → List Tree × (Name → Sig)
  | _, σ, [] => ([], σ)
  | D, σ, .define n r :: rows =>
    let p := readRhs cnt σ n r
    let q := runFrom keep cnt (n :: D) (upd σ n (settle keep (seen D n) (σ n) p.2)) rows
    (p.1 :: q.1, q.2)
  | D, σ, .plain w :: rows =>
    let q := runFrom keep cnt D σ rows
    (rd σ w :: q.1, q.2)

/-- 行の列を、どの名前もまだ定義していない所から読む。 -/
def run (keep : Keep) (cnt : Cnt) (σ : Name → Sig) (rows : List Row) : List Tree × (Name → Sig) :=
  runFrom keep cnt [] σ rows

/-- 初めの表。header `H` の名指す名前はその署名、ほかは P2 の推し `g`。 -/
def init (H : Name → Option Sig) (g : Name → Sig) (x : Name) : Sig :=
  match H x with
  | some s => s
  | none => g x

/-- 定数の表 τ で1行だけ読んだ木。定義の行は自分を仮置きで引く。 -/
def oracleRow (cnt : Cnt) (τ : Name → Sig) : Row → Tree
  | .define n r => (readRhs cnt τ n r).1
  | .plain w => rd τ w

/-- 整合の本体。D は前の行で定義した名前の列。上から順に見て、どの定義の行も、数え方 cnt と表 τ で読んだ時に
表に置く署名（`settle`）が τ の項に等しい。 -/
def ConsistentFrom (keep : Keep) (cnt : Cnt) (τ : Name → Sig) : List Name → List Row → Prop
  | _, [] => True
  | D, .define n r :: rows =>
    settle keep (seen D n) (τ n) (readRhs cnt τ n r).2 = τ n ∧
      ConsistentFrom keep cnt τ (n :: D) rows
  | D, .plain _ :: rows => ConsistentFrom keep cnt τ D rows

/-- 整合：どの名前もまだ定義していない所から上から順に見て、どの定義の行も、数え方 cnt と表 τ で読んだ時に
表に置く署名が τ の項に等しい。 -/
def Consistent (keep : Keep) (cnt : Cnt) (τ : Name → Sig) (rows : List Row) : Prop :=
  ConsistentFrom keep cnt τ [] rows

/-- 頭の部分 pre の後に来る名前 n の定義の行が、表に署名を置くか。D は pre より前に定義した名前の列。
後勝ちではいつも置き、先勝ちでは D にも pre にも n の定義が無い時に置く。 -/
def Fresh : Keep → List Name → List Row → Name → Prop
  | .first, D, pre, n => seen D n = false ∧ ∀ r, Row.define n r ∉ pre
  | .last, _, _, _ => True

/-- 行の列 rows の定義の行 `define n r` が、表に署名を置く行であること。後勝ちではどの定義の行も、先勝ちでは
その名前の最初の定義の行。 -/
def Placed (keep : Keep) (rows : List Row) (n : Name) (r : Rhs) : Prop :=
  ∃ pre post, rows = pre ++ .define n r :: post ∧ Fresh keep [] pre n

/-- 名前の列 D にも前の行にも、同じ名前の定義が無い。D が空なら、どの名前も高々1度しか定義しない。 -/
def OnceFrom : List Name → List Row → Prop
  | _, [] => True
  | D, .define n _ :: rows => seen D n = false ∧ OnceFrom (n :: D) rows
  | D, .plain _ :: rows => OnceFrom D rows

/-! ## 合同 -/

/-- 点ごとの一致は反射的。 -/
theorem agree_refl (σ : Name → Sig) : Agree σ σ := fun _ => rfl

/-- 点ごとの一致は対称。 -/
theorem agree_symm {σ τ : Name → Sig} (h : Agree σ τ) : Agree τ σ := fun x => (h x).symm

/-- 点ごとの一致は推移的。 -/
theorem agree_trans {σ τ ρ : Name → Sig} (hst : Agree σ τ) (htr : Agree τ ρ) : Agree σ ρ :=
  fun x => (hst x).trans (htr x)

/-- 字句の署名は、表が点ごとに一致すれば同じ。 -/
theorem sigTok_congr {σ τ : Name → Sig} (h : Agree σ τ) : ∀ t, sigTok σ t = sigTok τ t
  | .nm x => h x
  | .lit _ => rfl
  | .par _ => rfl

/-- `step` を通した畳みは、表が点ごとに一致すれば、どの積みから始めても同じ。 -/
theorem fold_congr {σ τ : Name → Sig} (h : Agree σ τ) :
    ∀ (w : List Tok) (st : List Item),
      w.foldl (fun st t => step (sigTok σ t) st t) st =
        w.foldl (fun st t => step (sigTok τ t) st t) st
  | [], _ => rfl
  | t :: w, st => by
    simp only [List.foldl_cons]
    rw [sigTok_congr h t]
    exact fold_congr h w _

/-- 行の読みの合同：表が点ごとに一致すれば、どの行も同じ木。 -/
theorem rd_congr {σ τ : Name → Sig} (h : Agree σ τ) (w : List Tok) : rd σ w = rd τ w :=
  congrArg finish (fold_congr h w [])

/-- 木の署名の合同。 -/
theorem sg_congr {σ τ : Name → Sig} (h : Agree σ τ) : ∀ t, sg σ t = sg τ t
  | .lit _ => rfl
  | .par _ => rfl
  | .cons _ => rfl
  | .nm x => h x
  | .app f _ => by
    show appSig (sg σ f) = appSig (sg τ f)
    rw [sg_congr h f]
  | .comp [] => rfl
  | .comp (s :: _) => by
    show forceL (sg σ s) = forceL (sg τ s)
    rw [sg_congr h s]
  | .lam _ _ => rfl

/-- 数え方 `sg` は合同。 -/
theorem cntCongr_sg : CntCongr sg := fun _ _ t h => sg_congr h t

/-- 木の口の数の合同。 -/
theorem arityOfT_congr {σ τ : Name → Sig} (h : Agree σ τ) : ∀ t, arityOfT σ t = arityOfT τ t
  | .lam _ _ => rfl
  | .nm x => by
    show sigArity (σ x) = sigArity (τ x)
    rw [h x]
  | .lit _ => rfl
  | .par _ => rfl
  | .app _ _ => rfl
  | .cons _ => rfl
  | .comp _ => rfl

/-- 数え方 `useSig` は合同。 -/
theorem cntCongr_useSig : CntCongr useSig := by
  intro σ τ t h
  show withArity (sg σ t) (arityOfT σ t) = withArity (sg τ t) (arityOfT τ t)
  rw [sg_congr h t, arityOfT_congr h t]

/-- 書き替えの合同。 -/
theorem upd_congr {σ τ : Name → Sig} (h : Agree σ τ) (n : Name) (s : Sig) :
    Agree (upd σ n s) (upd τ n s) := by
  intro x
  show (if x = n then s else σ x) = (if x = n then s else τ x)
  rw [h x]

/-- 名前は等しいか、等しくないか。 -/
theorem name_eq_or_ne (x n : Name) : x = n ∨ x ≠ n :=
  match Nat.decEq x n with
  | .isTrue h => .inl h
  | .isFalse h => .inr h

/-- 書き替えた表の、書き替えた名前の項は、書き替えた署名。 -/
theorem upd_same (σ : Name → Sig) (n : Name) (s : Sig) : upd σ n s n = s := by
  show (if n = n then s else σ n) = s
  exact ite_eq_left rfl

/-- τ と点ごとに一致する表の n を τ n に書き替えても、τ と点ごとに一致する。 -/
theorem upd_self_agree {σ τ : Name → Sig} {n : Name} (h : Agree σ τ) :
    Agree (upd σ n (τ n)) τ := by
  intro x
  show (if x = n then τ n else σ x) = τ x
  split
  · next hx => rw [hx]
  · exact h x

/-- 同じ名前を2度書き替えた表は、後の書き替えだけの表と点ごとに一致する。 -/
theorem upd_upd (σ : Name → Sig) (n : Name) (s t : Sig) :
    Agree (upd (upd σ n s) n t) (upd σ n t) := by
  intro x
  show (if x = n then t else upd σ n s x) = (if x = n then t else σ x)
  cases name_eq_or_ne x n with
  | inl hx => rw [ite_eq_left hx, ite_eq_left hx]
  | inr hx =>
    rw [ite_eq_right hx, ite_eq_right hx]
    exact ite_eq_right hx

/-- 表の n をその項のまま書き替えても、読んだ木は同じ。 -/
theorem rd_upd_self (σ : Name → Sig) (n : Name) (w : List Tok) : rd (upd σ n (σ n)) w = rd σ w :=
  rd_congr (upd_self_agree (agree_refl σ)) w

/-- `step` を通した畳みは、行の字句ごとに署名が同じなら、どの積みから始めても同じ。 -/
theorem fold_congr_on {σ τ : Name → Sig} :
    ∀ (w : List Tok), (∀ t, t ∈ w → sigTok σ t = sigTok τ t) → ∀ (st : List Item),
      w.foldl (fun st t => step (sigTok σ t) st t) st =
        w.foldl (fun st t => step (sigTok τ t) st t) st
  | [], _, _ => rfl
  | t :: w, h, st => by
    simp only [List.foldl_cons]
    rw [h t (List.Mem.head _)]
    exact fold_congr_on w (fun t' ht' => h t' (List.Mem.tail _ ht')) _

/-- 行の字句に無い名前の項を書き替えても、読んだ木は同じ。 -/
theorem rd_upd_notin (σ : Name → Sig) (n : Name) (s : Sig) (w : List Tok)
    (hn : ∀ x, Tok.nm x ∈ w → x ≠ n) : rd (upd σ n s) w = rd σ w := by
  have hw : ∀ t, t ∈ w → sigTok (upd σ n s) t = sigTok σ t := by
    intro t ht
    cases t with
    | nm x =>
      show (if x = n then s else σ x) = σ x
      exact ite_eq_right (hn x ht)
    | lit _ => rfl
    | par _ => rfl
  exact congrArg finish (fold_congr_on w hw [])

/-- 定義の右辺の読みの合同。 -/
theorem readRhs_congr {cnt : Cnt} (hcg : CntCongr cnt) {σ τ : Name → Sig} (h : Agree σ τ)
    (n : Name) : ∀ r, readRhs cnt σ n r = readRhs cnt τ n r
  | .blk p b => by
    show (Tree.lam p (rd (upd σ n (.fn p)) b), Sig.fn p) =
      (Tree.lam p (rd (upd τ n (.fn p)) b), Sig.fn p)
    rw [rd_congr (upd_congr h n _) b]
  | .line p b => by
    show (Tree.lam p (rd (upd σ n (forceL (σ n))) b), Sig.fn p) =
      (Tree.lam p (rd (upd τ n (forceL (τ n))) b), Sig.fn p)
    rw [h n, rd_congr (upd_congr h n _) b]
  | .expr w => by
    show (rd (upd σ n (forceL (σ n))) w,
        cnt (upd σ n (forceL (σ n))) (rd (upd σ n (forceL (σ n))) w)) =
      (rd (upd τ n (forceL (τ n))) w,
        cnt (upd τ n (forceL (τ n))) (rd (upd τ n (forceL (τ n))) w))
    rw [h n, rd_congr (upd_congr h n _) w, hcg _ _ _ (upd_congr h n _)]

/-- 1行だけ読んだ木の合同。どの数え方でも成り立つ。 -/
theorem oracleRow_congr {cnt : Cnt} {σ τ : Name → Sig} (h : Agree σ τ) :
    ∀ row, oracleRow cnt σ row = oracleRow cnt τ row
  | .define n (.blk k b) => by
    show Tree.lam k (rd (upd σ n (.fn k)) b) = Tree.lam k (rd (upd τ n (.fn k)) b)
    rw [rd_congr (upd_congr h n _) b]
  | .define n (.line k b) => by
    show Tree.lam k (rd (upd σ n (forceL (σ n))) b) = Tree.lam k (rd (upd τ n (forceL (τ n))) b)
    rw [h n, rd_congr (upd_congr h n _) b]
  | .define n (.expr w) => by
    show rd (upd σ n (forceL (σ n))) w = rd (upd τ n (forceL (τ n))) w
    rw [h n, rd_congr (upd_congr h n _) w]
  | .plain w => by
    show rd σ w = rd τ w
    exact rd_congr h w

/-- 1行だけ読んだ木は、数え方に依らない。 -/
theorem oracleRow_cnt (cnt cnt' : Cnt) (τ : Name → Sig) :
    ∀ row, oracleRow cnt τ row = oracleRow cnt' τ row
  | .define _ (.blk _ _) => rfl
  | .define _ (.line _ _) => rfl
  | .define _ (.expr _) => rfl
  | .plain _ => rfl

/-! ## 勝ち方の補題 -/

/-- 名前を頭に積んだ列には、その名前がある。 -/
theorem seen_cons_self (n : Name) (D : List Name) : seen (n :: D) n = true := by
  show (if n = n then true else seen D n) = true
  exact ite_eq_left rfl

/-- 頭に積んだ名前と違う名前は、尾にあるかで決まる。 -/
theorem seen_cons_ne {m n : Name} (D : List Name) (h : n ≠ m) : seen (m :: D) n = seen D n := by
  show (if n = m then true else seen D n) = seen D n
  exact ite_eq_right h

/-- 列にある名前は、頭に名前を積んでも列にある。 -/
theorem seen_cons_of {m n : Name} {D : List Name} (h : seen D n = true) :
    seen (m :: D) n = true := by
  cases name_eq_or_ne n m with
  | inl e =>
    subst e
    exact seen_cons_self _ D
  | inr e => exact (seen_cons_ne D e).trans h

/-- 前に定義していなければ、どちらの勝ち方でも読んだ署名を置く。 -/
theorem settle_false (keep : Keep) (old new : Sig) : settle keep false old new = new := rfl

/-- 後勝ちは、いつも読んだ署名を置く。 -/
theorem settle_last (b : Bool) (old new : Sig) : settle .last b old new = new := by
  cases b <;> rfl

/-- 先勝ちで前に定義していれば、行を読む前の項を置く。 -/
theorem settle_first_true (old new : Sig) : settle .first true old new = old := rfl

/-- 表に署名を置く行なら、`settle` は読んだ署名。 -/
theorem settle_fresh {keep : Keep} {D : List Name} {pre : List Row} {n : Name} (old new : Sig)
    (hf : Fresh keep D pre n) : settle keep (seen D n) old new = new := by
  cases keep with
  | first =>
    have h : seen D n = false := hf.1
    rw [h, settle_false]
  | last => exact settle_last _ old new

/-- 表に署名を置く行で読んだ署名が a に等しいなら、`settle` の署名は a。 -/
theorem settle_of_head {keep : Keep} {D : List Name} {n : Name} {a new : Sig}
    (h : Fresh keep D [] n → new = a) : settle keep (seen D n) a new = a := by
  cases keep with
  | first =>
    cases hs : seen D n with
    | false => exact h ⟨hs, fun _ hm => by cases hm⟩
    | true => rfl
  | last => exact (settle_last _ a new).trans (h trivial)

/-- τ と点ごとに一致する表の n を、τ の下で τ n になる `settle` の署名に書き替えても、τ と点ごとに一致する。 -/
theorem settle_agree {keep : Keep} {σ τ : Name → Sig} {n : Name} {b : Bool} {s : Sig}
    (h : Agree σ τ) (e : settle keep b (τ n) s = τ n) :
    Agree (upd σ n (settle keep b (σ n) s)) τ := by
  rw [h n, e]
  exact upd_self_agree h

/-! ## 芯：整合なら、各行の木は定数の表で1行ずつ読んだ木 -/

/-- 芯の、前に定義した名前の列 D を一般にした形。σ と D を一般にした行の列の帰納。 -/
theorem runFrom_eq_oracle {keep : Keep} {cnt : Cnt} (hcg : CntCongr cnt) {τ : Name → Sig} :
    ∀ (rows : List Row) (D : List Name) (σ : Name → Sig), ConsistentFrom keep cnt τ D rows →
      Agree σ τ →
      (runFrom keep cnt D σ rows).1 = rows.map (oracleRow cnt τ) ∧
        Agree (runFrom keep cnt D σ rows).2 τ
  | [], _, _, _, h => ⟨rfl, h⟩
  | .define n r :: rows, D, σ, hc, h => by
    have e1 : readRhs cnt σ n r = readRhs cnt τ n r := readRhs_congr hcg h n r
    have h' : Agree (upd σ n (settle keep (seen D n) (σ n) (readRhs cnt σ n r).2)) τ := by
      rw [e1]
      exact settle_agree h hc.1
    have ih := runFrom_eq_oracle hcg rows (n :: D) _ hc.2 h'
    refine ⟨?_, ih.2⟩
    show (readRhs cnt σ n r).1 ::
        (runFrom keep cnt (n :: D) (upd σ n (settle keep (seen D n) (σ n) (readRhs cnt σ n r).2))
          rows).1 =
      (readRhs cnt τ n r).1 :: rows.map (oracleRow cnt τ)
    rw [ih.1, e1]
  | .plain w :: rows, D, σ, hc, h => by
    have ih := runFrom_eq_oracle hcg rows D σ hc h
    refine ⟨?_, ih.2⟩
    show rd σ w :: (runFrom keep cnt D σ rows).1 = rd τ w :: rows.map (oracleRow cnt τ)
    rw [ih.1, rd_congr h w]

/-- 芯。合同な数え方 cnt と、勝ち方 keep で整合な表 τ について、τ と点ごとに一致する表 σ から読み始めると、
各行の木は τ だけを与えて1行ずつ読んだ木（定義の行は自分を仮置きで引く）に等しく、読み終えた表も τ と
点ごとに一致する。 -/
theorem run_eq_oracle {keep : Keep} {cnt : Cnt} (hcg : CntCongr cnt) {τ : Name → Sig} :
    ∀ (rows : List Row) (σ : Name → Sig), Consistent keep cnt τ rows → Agree σ τ →
      (run keep cnt σ rows).1 = rows.map (oracleRow cnt τ) ∧ Agree (run keep cnt σ rows).2 τ :=
  fun rows σ => runFrom_eq_oracle hcg rows [] σ

/-- 系。初めの表 `init H g` が整合なら、各行の木は `init H g` で1行ずつ読んだ木。 -/
theorem run_init {keep : Keep} {cnt : Cnt} (hcg : CntCongr cnt) (H : Name → Option Sig)
    (g : Name → Sig) (rows : List Row) (hc : Consistent keep cnt (init H g) rows) :
    (run keep cnt (init H g) rows).1 = rows.map (oracleRow cnt (init H g)) :=
  (run_eq_oracle hcg rows (init H g) hc (agree_refl _)).1

/-- 要素ごとに等しい写しは、どの列にも同じ列を与える。 -/
theorem map_pointwise {α β : Type} {f g : α → β} (h : ∀ x, f x = g x) :
    ∀ l : List α, l.map f = l.map g
  | [] => rfl
  | x :: l => by
    show f x :: l.map f = g x :: l.map g
    rw [h x, map_pointwise h l]

/-- 系。整合なら、各行の木は、読み終えた表で1行ずつ読んだ木。 -/
theorem run_final {keep : Keep} {cnt : Cnt} (hcg : CntCongr cnt) {τ σ : Name → Sig}
    {rows : List Row} (hc : Consistent keep cnt τ rows) (h : Agree σ τ) :
    (run keep cnt σ rows).1 = rows.map (oracleRow cnt (run keep cnt σ rows).2) := by
  have hr := run_eq_oracle hcg rows σ hc h
  rw [hr.1]
  exact map_pointwise (oracleRow_congr (agree_symm hr.2)) rows

/-- 系。表 τ が2つの合同な数え方のどちらとも整合なら、τ と点ごとに一致する表から読んだ木の列は、どちらの
数え方でも同じ。 -/
theorem run_cnt {keep : Keep} {cnt cnt' : Cnt} (hcg : CntCongr cnt) (hcg' : CntCongr cnt')
    {τ σ : Name → Sig} {rows : List Row} (hc : Consistent keep cnt τ rows)
    (hc' : Consistent keep cnt' τ rows) (h : Agree σ τ) :
    (run keep cnt σ rows).1 = (run keep cnt' σ rows).1 := by
  rw [(run_eq_oracle hcg rows σ hc h).1, (run_eq_oracle hcg' rows σ hc' h).1]
  exact map_pointwise (oracleRow_cnt cnt cnt' τ) rows

/-! ## 整合の言い替え -/

/-- 頭の部分の頭に定義の行を足すと、D にその名前を積んだのと同じ。 -/
theorem fresh_cons_define {keep : Keep} {D : List Name} {m n : Name} {s : Rhs} {pre : List Row} :
    Fresh keep D (.define m s :: pre) n ↔ Fresh keep (m :: D) pre n := by
  cases keep with
  | first =>
    show (seen D n = false ∧ ∀ r, Row.define n r ∉ Row.define m s :: pre) ↔
      (seen (m :: D) n = false ∧ ∀ r, Row.define n r ∉ pre)
    constructor
    · intro hf
      have hne : n ≠ m := fun e => hf.2 s (by rw [e]; exact List.Mem.head _)
      exact ⟨(seen_cons_ne D hne).trans hf.1, fun r hm => hf.2 r (List.Mem.tail _ hm)⟩
    · intro hf
      have hne : n ≠ m := fun e => by
        have h := hf.1
        rw [e, seen_cons_self] at h
        exact Bool.noConfusion h
      refine ⟨(seen_cons_ne D hne).symm.trans hf.1, fun r hm => ?_⟩
      cases hm with
      | head => exact hne rfl
      | tail _ hm => exact hf.2 r hm
  | last => exact Iff.rfl

/-- 頭の部分の頭に平の行を足しても、表に署名を置くかは変わらない。 -/
theorem fresh_cons_plain {keep : Keep} {D : List Name} {n : Name} {w : List Tok}
    {pre : List Row} : Fresh keep D (.plain w :: pre) n ↔ Fresh keep D pre n := by
  cases keep with
  | first =>
    show (seen D n = false ∧ ∀ r, Row.define n r ∉ Row.plain w :: pre) ↔
      (seen D n = false ∧ ∀ r, Row.define n r ∉ pre)
    constructor
    · intro hf
      exact ⟨hf.1, fun r hm => hf.2 r (List.Mem.tail _ hm)⟩
    · intro hf
      refine ⟨hf.1, fun r hm => ?_⟩
      cases hm with
      | tail _ hm => exact hf.2 r hm
  | last => exact Iff.rfl

/-- 整合の本体は、行の列を頭の部分と定義の行と残りに分けたどの分け方でも、その定義の行が表に署名を置くなら、
τ で読んだ署名が τ の項に等しいことと同じ。 -/
theorem consistentFrom_iff {keep : Keep} {cnt : Cnt} {τ : Name → Sig} :
    ∀ (rows : List Row) (D : List Name),
      ConsistentFrom keep cnt τ D rows ↔
        ∀ pre n r post, rows = pre ++ .define n r :: post → Fresh keep D pre n →
          (readRhs cnt τ n r).2 = τ n
  | [], _ => by
    constructor
    · intro _ pre n r post e
      cases pre with
      | nil => exact absurd e.symm (List.cons_ne_nil _ _)
      | cons _ _ => exact absurd e.symm (List.cons_ne_nil _ _)
    · intro _
      exact trivial
  | .define m s :: rows, D => by
    have ih := consistentFrom_iff (keep := keep) (cnt := cnt) (τ := τ) rows (m :: D)
    constructor
    · intro hc pre n r post e hf
      cases pre with
      | nil =>
        have e' := List.cons.inj e
        have hm := Row.define.inj e'.1
        have hmn := hm.1
        have hsr := hm.2
        subst hmn
        subst hsr
        exact (settle_fresh (τ m) (readRhs cnt τ m s).2 hf).symm.trans hc.1
      | cons x pre =>
        have e' := List.cons.inj e
        have hf' : Fresh keep D (.define m s :: pre) n := by
          rw [e'.1]
          exact hf
        exact (ih.mp hc.2) pre n r post e'.2 (fresh_cons_define.mp hf')
    · intro H
      refine ⟨settle_of_head (fun hf => H [] m s rows rfl hf), ih.mpr ?_⟩
      intro pre n r post e hf
      exact H (.define m s :: pre) n r post (congrArg (List.cons _) e) (fresh_cons_define.mpr hf)
  | .plain w :: rows, D => by
    have ih := consistentFrom_iff (keep := keep) (cnt := cnt) (τ := τ) rows D
    constructor
    · intro hc pre n r post e hf
      cases pre with
      | nil => exact Row.noConfusion (List.cons.inj e).1
      | cons x pre =>
        have e' := List.cons.inj e
        have hf' : Fresh keep D (.plain w :: pre) n := by
          rw [e'.1]
          exact hf
        exact (ih.mp hc) pre n r post e'.2 (fresh_cons_plain.mp hf')
    · intro H
      exact ih.mpr (fun pre n r post e hf =>
        H (.plain w :: pre) n r post (congrArg (List.cons _) e) (fresh_cons_plain.mpr hf))

/-- 整合は、表に署名を置くどの定義の行も、τ で読んだ署名が τ の項に等しいことと同じ。 -/
theorem consistent_iff_placed {keep : Keep} {cnt : Cnt} {τ : Name → Sig} {rows : List Row} :
    Consistent keep cnt τ rows ↔ ∀ n r, Placed keep rows n r → (readRhs cnt τ n r).2 = τ n := by
  constructor
  · intro hc n r hp
    have hp' : ∃ pre post, rows = pre ++ .define n r :: post ∧ Fresh keep [] pre n := hp
    have ⟨pre, post, e, hf⟩ := hp'
    exact (consistentFrom_iff rows []).mp hc pre n r post e hf
  · intro H
    exact (consistentFrom_iff rows []).mpr (fun pre n r post e hf => H n r ⟨pre, post, e, hf⟩)

/-- 元 a は、a を真ん中に置いた列の元。 -/
theorem mem_append_cons {α : Type} (a : α) : ∀ (pre post : List α), a ∈ pre ++ a :: post
  | [], _ => List.Mem.head _
  | _ :: pre, post => List.Mem.tail _ (mem_append_cons a pre post)

/-- 列の元は、列をその元の前と後に分ける。 -/
theorem split_of_mem {α : Type} {a : α} :
    ∀ (l : List α), a ∈ l → ∃ pre post, l = pre ++ a :: post
  | [], hm => by cases hm
  | b :: l, hm => by
    cases hm with
    | head => exact ⟨[], l, rfl⟩
    | tail _ hm =>
      have ⟨pre, post, e⟩ := split_of_mem l hm
      exact ⟨b :: pre, post, congrArg (List.cons b) e⟩

/-- 表に署名を置く行は、行の列の元。 -/
theorem placed_mem {keep : Keep} {rows : List Row} {n : Name} {r : Rhs}
    (hp : Placed keep rows n r) : Row.define n r ∈ rows := by
  have hp' : ∃ pre post, rows = pre ++ .define n r :: post ∧ Fresh keep [] pre n := hp
  have ⟨pre, post, e, _⟩ := hp'
  rw [e]
  exact mem_append_cons _ pre post

/-- 後勝ちで表に署名を置く行は、行の列のどの定義の行とも同じ。 -/
theorem placed_last_iff {rows : List Row} {n : Name} {r : Rhs} :
    Placed .last rows n r ↔ Row.define n r ∈ rows := by
  constructor
  · exact placed_mem
  · intro hm
    have ⟨pre, post, e⟩ := split_of_mem rows hm
    exact ⟨pre, post, e, trivial⟩

/-- 後勝ちの整合は、どの定義の行も τ で読んだ署名が τ の項に等しいことと同じ。 -/
theorem consistent_last_iff {cnt : Cnt} {τ : Name → Sig} {rows : List Row} :
    Consistent .last cnt τ rows ↔ ∀ n r, Row.define n r ∈ rows → (readRhs cnt τ n r).2 = τ n :=
  ⟨fun hc n r hm => consistent_iff_placed.mp hc n r (placed_last_iff.mpr hm),
    fun H => consistent_iff_placed.mpr (fun n r hp => H n r (placed_mem hp))⟩

/-- 勝ち方 keep' で行の列 rows' の表に署名を置く行が、勝ち方 keep で rows の表に署名を置く行なら、keep で
rows と整合な表は、keep' で rows' と整合。 -/
theorem consistent_sub {keep keep' : Keep} {cnt : Cnt} {τ : Name → Sig} {rows rows' : List Row}
    (hsub : ∀ n r, Placed keep' rows' n r → Placed keep rows n r)
    (hc : Consistent keep cnt τ rows) : Consistent keep' cnt τ rows' :=
  consistent_iff_placed.mpr (fun n r hp => consistent_iff_placed.mp hc n r (hsub n r hp))

/-- 後勝ちで整合な表は、どちらの勝ち方でも整合。 -/
theorem consistent_of_last {keep : Keep} {cnt : Cnt} {τ : Name → Sig} {rows : List Row}
    (hc : Consistent .last cnt τ rows) : Consistent keep cnt τ rows :=
  consistent_sub (fun _ _ hp => placed_last_iff.mpr (placed_mem hp)) hc

/-- 後勝ちで整合な表の下では、同じ名前の定義の行は、τ で読んだ署名がどれも同じ。 -/
theorem consistent_same_name {cnt : Cnt} {τ : Name → Sig} {rows : List Row}
    (hc : Consistent .last cnt τ rows) {n : Name} {r₁ r₂ : Rhs} (hma : Row.define n r₁ ∈ rows)
    (hmb : Row.define n r₂ ∈ rows) : (readRhs cnt τ n r₁).2 = (readRhs cnt τ n r₂).2 :=
  (consistent_last_iff.mp hc n r₁ hma).trans (consistent_last_iff.mp hc n r₂ hmb).symm

/-- 口の数の違う1行の lambda で同じ名前を2度定義する行の列は、後勝ちでは、どの数え方でも、どの表とも
整合でない。 -/
theorem redefine_arity_not_consistent {cnt : Cnt} {τ : Name → Sig} {rows : List Row} {n : Name}
    {p₁ p₂ : Nat} {b₁ b₂ : List Tok} (hma : Row.define n (.line p₁ b₁) ∈ rows)
    (hmb : Row.define n (.line p₂ b₂) ∈ rows) (hp : p₁ ≠ p₂) :
    ¬ Consistent .last cnt τ rows := by
  intro hc
  have e : Sig.fn p₁ = Sig.fn p₂ := consistent_same_name hc hma hmb
  exact hp (Sig.fn.inj e)

/-- 整合の本体は、D の代わりに、どの名前についても同じ答えを返す列を置いても同じ。 -/
theorem consistentFrom_congr_seen {keep : Keep} {cnt : Cnt} {τ : Name → Sig} :
    ∀ (rows : List Row) (D D' : List Name), (∀ x, seen D x = seen D' x) →
      (ConsistentFrom keep cnt τ D rows ↔ ConsistentFrom keep cnt τ D' rows)
  | [], _, _, _ => Iff.rfl
  | .define n r :: rows, D, D', h => by
    have h' : ∀ x, seen (n :: D) x = seen (n :: D') x := by
      intro x
      cases name_eq_or_ne x n with
      | inl hx => rw [hx, seen_cons_self, seen_cons_self]
      | inr hx => rw [seen_cons_ne D hx, seen_cons_ne D' hx, h x]
    have ih := consistentFrom_congr_seen (keep := keep) (cnt := cnt) (τ := τ) rows (n :: D)
      (n :: D') h'
    show (settle keep (seen D n) (τ n) (readRhs cnt τ n r).2 = τ n ∧
        ConsistentFrom keep cnt τ (n :: D) rows) ↔
      (settle keep (seen D' n) (τ n) (readRhs cnt τ n r).2 = τ n ∧
        ConsistentFrom keep cnt τ (n :: D') rows)
    rw [h n]
    exact ⟨fun hc => ⟨hc.1, ih.mp hc.2⟩, fun hc => ⟨hc.1, ih.mpr hc.2⟩⟩
  | .plain _ :: rows, D, D', h => consistentFrom_congr_seen rows D D' h

/-- 先勝ちの整合の本体は、D か頭の部分 pre に n の定義があれば、pre の後の n の定義の行を除いても同じ。 -/
theorem consistentFrom_redefine {cnt : Cnt} {τ : Name → Sig} {n : Name} {r : Rhs}
    {post : List Row} : ∀ (pre : List Row) (D : List Name),
      (seen D n = true ∨ ∃ r₀, Row.define n r₀ ∈ pre) →
      (ConsistentFrom .first cnt τ D (pre ++ .define n r :: post) ↔
        ConsistentFrom .first cnt τ D (pre ++ post))
  | [], D, h => by
    have hD : seen D n = true := by
      cases h with
      | inl h => exact h
      | inr h =>
        have ⟨_, hm⟩ := h
        cases hm
    have hs : ∀ x, seen (n :: D) x = seen D x := by
      intro x
      cases name_eq_or_ne x n with
      | inl hx => rw [hx, seen_cons_self, hD]
      | inr hx => exact seen_cons_ne D hx
    have e := consistentFrom_congr_seen (keep := .first) (cnt := cnt) (τ := τ) post (n :: D) D hs
    show (settle .first (seen D n) (τ n) (readRhs cnt τ n r).2 = τ n ∧
        ConsistentFrom .first cnt τ (n :: D) post) ↔ ConsistentFrom .first cnt τ D post
    rw [hD, settle_first_true]
    exact ⟨fun hc => e.mp hc.2, fun hc => ⟨rfl, e.mpr hc⟩⟩
  | .define m s :: pre, D, h => by
    have h' : seen (m :: D) n = true ∨ ∃ r₀, Row.define n r₀ ∈ pre := by
      cases h with
      | inl h => exact .inl (seen_cons_of h)
      | inr h =>
        have ⟨r₀, hm⟩ := h
        cases hm with
        | head => exact .inl (seen_cons_self _ D)
        | tail _ hm => exact .inr ⟨r₀, hm⟩
    have ih := consistentFrom_redefine (cnt := cnt) (τ := τ) (r := r) (post := post) pre (m :: D) h'
    show (settle .first (seen D m) (τ m) (readRhs cnt τ m s).2 = τ m ∧
        ConsistentFrom .first cnt τ (m :: D) (pre ++ .define n r :: post)) ↔
      (settle .first (seen D m) (τ m) (readRhs cnt τ m s).2 = τ m ∧
        ConsistentFrom .first cnt τ (m :: D) (pre ++ post))
    exact ⟨fun hc => ⟨hc.1, ih.mp hc.2⟩, fun hc => ⟨hc.1, ih.mpr hc.2⟩⟩
  | .plain _ :: pre, D, h => by
    have h' : seen D n = true ∨ ∃ r₀, Row.define n r₀ ∈ pre := by
      cases h with
      | inl h => exact .inl h
      | inr h =>
        have ⟨r₀, hm⟩ := h
        cases hm with
        | tail _ hm => exact .inr ⟨r₀, hm⟩
    exact consistentFrom_redefine pre D h'

/-- 先勝ちでは、頭の部分 pre に名前 n の定義があれば、pre の後の n の定義の行は、除いても足しても整合を
変えない。 -/
theorem consistent_first_redefine {cnt : Cnt} {τ : Name → Sig} {pre post : List Row} {n : Name}
    {r r₀ : Rhs} (hm : Row.define n r₀ ∈ pre) :
    Consistent .first cnt τ (pre ++ .define n r :: post) ↔ Consistent .first cnt τ (pre ++ post) :=
  consistentFrom_redefine pre [] (.inr ⟨r₀, hm⟩)

/-- 先勝ちでは、同じ名前を1行の lambda で2度定義する2行だけの列 [n : line p₁ b₁, n : line p₂ b₂] は、2つの
口の数が違っても、名前の項に最初の定義の口の数 fn p₁ を持つ表とは、どの数え方でも整合。 -/
theorem redefine_arity_first_consistent (cnt : Cnt) {τ : Name → Sig} {n : Name} {p₁ p₂ : Nat}
    {b₁ b₂ : List Tok} (hτ : τ n = .fn p₁) :
    Consistent .first cnt τ [.define n (.line p₁ b₁), .define n (.line p₂ b₂)] := by
  refine ⟨hτ.symm, ?_, trivial⟩
  show settle .first (seen [n] n) (τ n) (Sig.fn p₂) = τ n
  rw [seen_cons_self, settle_first_true]

/-- 整合の本体は、行の列の頭の部分へ移る。 -/
theorem consistentFrom_take {keep : Keep} {cnt : Cnt} {τ : Name → Sig} :
    ∀ (k : Nat) (rows : List Row) (D : List Name), ConsistentFrom keep cnt τ D rows →
      ConsistentFrom keep cnt τ D (rows.take k)
  | 0, _, _, _ => trivial
  | _ + 1, [], _, _ => trivial
  | k + 1, .define n _ :: rows, D, hc => ⟨hc.1, consistentFrom_take k rows (n :: D) hc.2⟩
  | k + 1, .plain _ :: rows, D, hc => consistentFrom_take k rows D hc

/-- 整合なら、τ と点ごとに一致する表から読み始めて、行の列のどの頭の部分を読み終えた表も τ と点ごとに
一致する。 -/
theorem agree_prefix {keep : Keep} {cnt : Cnt} (hcg : CntCongr cnt) {τ σ : Name → Sig}
    {rows : List Row} (hc : Consistent keep cnt τ rows) (h : Agree σ τ) (k : Nat) :
    Agree (run keep cnt σ (rows.take k)).2 τ :=
  (run_eq_oracle hcg (rows.take k) σ (consistentFrom_take k rows [] hc) h).2

/-- 行の列のどの頭の部分を読み終えた表も τ と点ごとに一致するなら、整合の本体が成り立つ。 -/
theorem consistentFrom_of_prefix {keep : Keep} {cnt : Cnt} (hcg : CntCongr cnt) {τ : Name → Sig} :
    ∀ (rows : List Row) (D : List Name) (σ : Name → Sig),
      (∀ k, Agree (runFrom keep cnt D σ (rows.take k)).2 τ) → ConsistentFrom keep cnt τ D rows
  | [], _, _, _ => trivial
  | .define n r :: rows, D, σ, hk => by
    have hk0 : Agree σ τ := hk 0
    have hk1 : Agree (upd σ n (settle keep (seen D n) (σ n) (readRhs cnt σ n r).2)) τ := hk 1
    have e : settle keep (seen D n) (τ n) (readRhs cnt τ n r).2 = τ n := by
      have hn := hk1 n
      rw [upd_same, hk0 n, readRhs_congr hcg hk0 n r] at hn
      exact hn
    exact ⟨e, consistentFrom_of_prefix hcg rows (n :: D) _ (fun k => hk (k + 1))⟩
  | .plain _ :: rows, D, σ, hk => consistentFrom_of_prefix hcg rows D σ (fun k => hk (k + 1))

/-- 整合は、τ から読み始めて、行の列のどの頭の部分を読み終えても表が τ と点ごとに一致することと同じ。 -/
theorem consistent_iff_prefix {keep : Keep} {cnt : Cnt} (hcg : CntCongr cnt) (τ : Name → Sig)
    (rows : List Row) : Consistent keep cnt τ rows ↔ ∀ k, Agree (run keep cnt τ (rows.take k)).2 τ :=
  ⟨fun hc k => agree_prefix hcg hc (agree_refl τ) k, consistentFrom_of_prefix hcg rows [] τ⟩

/-! ## 勝ち方の系 -/

/-- D にも前の行にも同じ名前の定義が無ければ、2つの勝ち方の読みは同じ。 -/
theorem runFrom_once (cnt : Cnt) : ∀ (rows : List Row) (D : List Name) (σ : Name → Sig),
    OnceFrom D rows → runFrom .first cnt D σ rows = runFrom .last cnt D σ rows
  | [], _, _, _ => rfl
  | .define n r :: rows, D, σ, ho => by
    have hs : seen D n = false := ho.1
    have e : settle .first (seen D n) (σ n) (readRhs cnt σ n r).2 =
        settle .last (seen D n) (σ n) (readRhs cnt σ n r).2 := by
      rw [hs, settle_false, settle_false]
    show ((readRhs cnt σ n r).1 :: (runFrom .first cnt (n :: D)
          (upd σ n (settle .first (seen D n) (σ n) (readRhs cnt σ n r).2)) rows).1,
        (runFrom .first cnt (n :: D)
          (upd σ n (settle .first (seen D n) (σ n) (readRhs cnt σ n r).2)) rows).2) =
      ((readRhs cnt σ n r).1 :: (runFrom .last cnt (n :: D)
          (upd σ n (settle .last (seen D n) (σ n) (readRhs cnt σ n r).2)) rows).1,
        (runFrom .last cnt (n :: D)
          (upd σ n (settle .last (seen D n) (σ n) (readRhs cnt σ n r).2)) rows).2)
    rw [e, runFrom_once cnt rows (n :: D) _ ho.2]
  | .plain w :: rows, D, σ, ho => by
    show (rd σ w :: (runFrom .first cnt D σ rows).1, (runFrom .first cnt D σ rows).2) =
      (rd σ w :: (runFrom .last cnt D σ rows).1, (runFrom .last cnt D σ rows).2)
    rw [runFrom_once cnt rows D σ ho]

/-- どの名前も高々1度しか定義しない行の列では、どの表から読み始めても、2つの勝ち方の読みは同じ。 -/
theorem run_once (cnt : Cnt) (σ : Name → Sig) {rows : List Row} (ho : OnceFrom [] rows) :
    run .first cnt σ rows = run .last cnt σ rows :=
  runFrom_once cnt rows [] σ ho

/-- 系。表 τ が後勝ちと整合なら、τ と点ごとに一致する表から読んだ木の列は、2つの勝ち方で同じ。 -/
theorem run_keep {cnt : Cnt} (hcg : CntCongr cnt) {τ σ : Name → Sig} {rows : List Row}
    (hc : Consistent .last cnt τ rows) (h : Agree σ τ) :
    (run .first cnt σ rows).1 = (run .last cnt σ rows).1 := by
  rw [(run_eq_oracle hcg rows σ (consistent_of_last hc) h).1, (run_eq_oracle hcg rows σ hc h).1]

/-! ## 数え直し -/

/-- 整合なら、表に署名を置く1行の式の定義の名前が関数（`forceL (τ n) = τ n`）の時、その項は、定義を τ で
読んだ木を、τ と点ごとに一致するどの表で数えた署名とも等しい。表に置いた署名は、使う時の表で定義の木を
数え直した署名と同じ。 -/
theorem recount_eq_entry {keep : Keep} {cnt : Cnt} (hcg : CntCongr cnt) {τ : Name → Sig}
    {rows : List Row} {n : Name} {w : List Tok} (hc : Consistent keep cnt τ rows)
    (hp : Placed keep rows n (.expr w)) (hf : forceL (τ n) = τ n) {σ : Name → Sig}
    (h : Agree σ τ) : cnt σ (readRhs cnt τ n (.expr w)).1 = τ n := by
  have e : cnt (upd τ n (forceL (τ n))) (rd (upd τ n (forceL (τ n))) w) = τ n :=
    consistent_iff_placed.mp hc n _ hp
  have ha : Agree (upd τ n (forceL (τ n))) τ := by
    rw [hf]
    exact upd_self_agree (agree_refl τ)
  show cnt σ (rd (upd τ n (forceL (τ n))) w) = τ n
  exact (hcg σ τ _ h).trans ((hcg _ τ _ ha).symm.trans e)

/-! ## 自分の行 -/

/-- `forceL (τ n) = τ n` なら、1行の式の定義の木は、右辺を τ で読んだ木。 -/
theorem self_expr {cnt : Cnt} {τ : Name → Sig} {n : Name} (w : List Tok)
    (hf : forceL (τ n) = τ n) : (readRhs cnt τ n (.expr w)).1 = rd τ w := by
  show rd (upd τ n (forceL (τ n))) w = rd τ w
  rw [hf]
  exact rd_upd_self τ n w

/-- `forceL (τ n) = τ n` なら、1行の lambda の本体は τ で読んだ木。 -/
theorem self_line {cnt : Cnt} {τ : Name → Sig} {n : Name} (p : Nat) (b : List Tok)
    (hf : forceL (τ n) = τ n) : (readRhs cnt τ n (.line p b)).1 = .lam p (rd τ b) := by
  show Tree.lam p (rd (upd τ n (forceL (τ n))) b) = .lam p (rd τ b)
  rw [hf, rd_upd_self τ n b]

/-- 右辺の字句に自分の名前が無ければ、1行の式の定義の木は、右辺を τ で読んだ木。 -/
theorem self_expr_notin {cnt : Cnt} {τ : Name → Sig} {n : Name} (w : List Tok)
    (hn : ∀ x, Tok.nm x ∈ w → x ≠ n) : (readRhs cnt τ n (.expr w)).1 = rd τ w := by
  show rd (upd τ n (forceL (τ n))) w = rd τ w
  exact rd_upd_notin τ n (forceL (τ n)) w hn

/-- 整合なら、表に署名を置く1行の lambda の定義の本体は τ で読んだ木。 -/
theorem self_line_of_consistent {keep : Keep} {cnt : Cnt} {τ : Name → Sig} {rows : List Row}
    {n : Name} {p : Nat} {b : List Tok} (hc : Consistent keep cnt τ rows)
    (hp : Placed keep rows n (.line p b)) :
    (readRhs cnt τ n (.line p b)).1 = .lam p (rd τ b) := by
  have e : Sig.fn p = τ n := consistent_iff_placed.mp hc n _ hp
  apply self_line
  rw [← e]
  rfl

/-- 整合なら、表に署名を置くブロック本体の lambda の定義の本体は τ で読んだ木。 -/
theorem self_blk_of_consistent {keep : Keep} {cnt : Cnt} {τ : Name → Sig} {rows : List Row}
    {n : Name} {p : Nat} {b : List Tok} (hc : Consistent keep cnt τ rows)
    (hp : Placed keep rows n (.blk p b)) :
    (readRhs cnt τ n (.blk p b)).1 = .lam p (rd τ b) := by
  have e : Sig.fn p = τ n := consistent_iff_placed.mp hc n _ hp
  show Tree.lam p (rd (upd τ n (.fn p)) b) = .lam p (rd τ b)
  rw [e, rd_upd_self τ n b]

/-- ブロック本体の定義の読みは、表の自分の項に依らない。 -/
theorem readRhs_blk_free (cnt : Cnt) (σ : Name → Sig) (n : Name) (s : Sig) (p : Nat)
    (b : List Tok) : readRhs cnt (upd σ n s) n (.blk p b) = readRhs cnt σ n (.blk p b) := by
  show (Tree.lam p (rd (upd (upd σ n s) n (.fn p)) b), Sig.fn p) =
    (Tree.lam p (rd (upd σ n (.fn p)) b), Sig.fn p)
  rw [rd_congr (upd_upd σ n s (.fn p)) b]

/-! ## 系：位置に依らない -/

/-- i 番の行の木は、その行を τ で1行だけ読んだ木。 -/
theorem run_at {keep : Keep} {cnt : Cnt} (hcg : CntCongr cnt) {τ σ : Name → Sig} {rows : List Row}
    (hc : Consistent keep cnt τ rows) (h : Agree σ τ) {i : Nat} {row : Row}
    (hi : rows[i]? = some row) : (run keep cnt σ rows).1[i]? = some (oracleRow cnt τ row) := by
  rw [(run_eq_oracle hcg rows σ hc h).1, List.getElem?_map, hi]
  rfl

/-- τ で1行だけ読んだ木が同じ2つの行は、どこに立っていても同じ木。 -/
theorem run_same_tree {keep : Keep} {cnt : Cnt} (hcg : CntCongr cnt) {τ σ : Name → Sig}
    {rows : List Row} (hc : Consistent keep cnt τ rows) (h : Agree σ τ) {i j : Nat}
    {row row' : Row} (hi : rows[i]? = some row) (hj : rows[j]? = some row')
    (he : oracleRow cnt τ row = oracleRow cnt τ row') :
    (run keep cnt σ rows).1[i]? = (run keep cnt σ rows).1[j]? := by
  rw [run_at hcg hc h hi, run_at hcg hc h hj, he]

/-- 同じ行は、どこに立っていても同じ木。 -/
theorem run_same_row {keep : Keep} {cnt : Cnt} (hcg : CntCongr cnt) {τ σ : Name → Sig}
    {rows : List Row} (hc : Consistent keep cnt τ rows) (h : Agree σ τ) {i j : Nat} {row : Row}
    (hi : rows[i]? = some row) (hj : rows[j]? = some row) :
    (run keep cnt σ rows).1[i]? = (run keep cnt σ rows).1[j]? :=
  run_same_tree hcg hc h hi hj rfl

/-- 右辺の字句が同じ1行の式の定義の行は、名前が違っても、どちらの名前も右辺の字句に無ければ、
どこに立っていても同じ木。 -/
theorem run_same_expr {keep : Keep} {cnt : Cnt} (hcg : CntCongr cnt) {τ σ : Name → Sig}
    {rows : List Row} (hc : Consistent keep cnt τ rows) (h : Agree σ τ) {i j : Nat} {a b : Name}
    {w : List Tok} (hi : rows[i]? = some (.define a (.expr w)))
    (hj : rows[j]? = some (.define b (.expr w))) (ha : ∀ x, Tok.nm x ∈ w → x ≠ a)
    (hb : ∀ x, Tok.nm x ∈ w → x ≠ b) :
    (run keep cnt σ rows).1[i]? = (run keep cnt σ rows).1[j]? := by
  apply run_same_tree hcg hc h hi hj
  show (readRhs cnt τ a (.expr w)).1 = (readRhs cnt τ b (.expr w)).1
  rw [self_expr_notin w ha, self_expr_notin w hb]

/-- 右辺の字句に自分の名前の無い1行の式の定義の行と、同じ字句の平の行は、どこに立っていても同じ木。 -/
theorem run_same_expr_plain {keep : Keep} {cnt : Cnt} (hcg : CntCongr cnt) {τ σ : Name → Sig}
    {rows : List Row} (hc : Consistent keep cnt τ rows) (h : Agree σ τ) {i j : Nat} {a : Name}
    {w : List Tok} (hi : rows[i]? = some (.define a (.expr w))) (hj : rows[j]? = some (.plain w))
    (ha : ∀ x, Tok.nm x ∈ w → x ≠ a) :
    (run keep cnt σ rows).1[i]? = (run keep cnt σ rows).1[j]? := by
  apply run_same_tree hcg hc h hi hj
  show (readRhs cnt τ a (.expr w)).1 = rd τ w
  exact self_expr_notin w ha

/-- 後勝ちで整合な行の列を並べ替えた列は、どちらの勝ち方でも整合。 -/
theorem consistent_perm {keep : Keep} {cnt : Cnt} {τ : Name → Sig} {rows rows' : List Row}
    (hp : rows.Perm rows') (hc : Consistent .last cnt τ rows) : Consistent keep cnt τ rows' :=
  consistent_sub (fun _ _ hpl => placed_last_iff.mpr (hp.mem_iff.mpr (placed_mem hpl))) hc

/-- 並べ替えは、要素ごとに写しても並べ替え。 -/
theorem perm_map {α β : Type} (f : α → β) {l₁ l₂ : List α} (p : l₁.Perm l₂) :
    (l₁.map f).Perm (l₂.map f) := by
  induction p with
  | nil => exact .nil
  | cons x _ ih => exact .cons (f x) ih
  | swap x y l => exact .swap (f x) (f y) (l.map f)
  | trans _ _ ih₁ ih₂ => exact .trans ih₁ ih₂

/-- 並べ替えた2つの行の列がどちらも整合なら、並べ替えた列の木の列は、並べ替えた行を τ で1行ずつ読んだ列で、
元の木の列の並べ替え。 -/
theorem run_perm {keep : Keep} {cnt : Cnt} (hcg : CntCongr cnt) {τ : Name → Sig}
    {rows rows' : List Row} (hp : rows.Perm rows') (hc : Consistent keep cnt τ rows)
    (hc' : Consistent keep cnt τ rows') :
    (run keep cnt τ rows').1 = rows'.map (oracleRow cnt τ) ∧
      ((run keep cnt τ rows).1).Perm (run keep cnt τ rows').1 := by
  have e := (run_eq_oracle hcg rows τ hc (agree_refl τ)).1
  have e' := (run_eq_oracle hcg rows' τ hc' (agree_refl τ)).1
  refine ⟨e', ?_⟩
  rw [e, e']
  exact perm_map (oracleRow cnt τ) hp

/-- 元の行の列が後勝ちで整合なら、どちらの勝ち方でも、並べ替えた列の木の列は、並べ替えた行を τ で1行ずつ
読んだ列で、元の木の列の並べ替え。 -/
theorem run_perm_last {keep : Keep} {cnt : Cnt} (hcg : CntCongr cnt) {τ : Name → Sig}
    {rows rows' : List Row} (hp : rows.Perm rows') (hc : Consistent .last cnt τ rows) :
    (run keep cnt τ rows').1 = rows'.map (oracleRow cnt τ) ∧
      ((run keep cnt τ rows).1).Perm (run keep cnt τ rows').1 :=
  run_perm hcg hp (consistent_of_last hc) (consistent_perm hp hc)

/-! ## 例 -/

namespace Ex

/-- 例の名前 add2。 -/
def add2 : Name := 0
/-- 例の名前 f。 -/
def f : Name := 1
/-- 例の名前 g。 -/
def g : Name := 2
/-- 例の名前 n。 -/
def n : Name := 3

/-- header の無い表。 -/
def hNone : Name → Option Sig := fun _ => none

/-! ### (a) 上で呼ぶ：add2 を1行の lambda（口2つ、本体は仮引数1つ）で定義し、上と下で `add2 3 4` -/

/-- 上の行、add2 の定義、下の行。 -/
def rowsA : List Row :=
  [.plain [.nm add2, .lit 3, .lit 4], .define add2 (.line 2 [.par 0]),
    .plain [.nm add2, .lit 3, .lit 4]]

/-- header {add2: fn 2}。 -/
def hA : Name → Option Sig := fun x => if x = add2 then some (.fn 2) else none

/-- P2 の推し。add2 は右辺の括りの外に `?` があるので口の数の無い関数（fn 1）、ほかは値。 -/
def gA : Name → Sig := fun x => if x = add2 then .fn 1 else .val

/-- header {add2: fn 2} では、上も下も (apply (apply add2 3) 4)。 -/
theorem exA_header (keep : Keep) :
    (run keep sg (init hA gA) rowsA).1 =
      [.app (.app (.nm add2) (.lit 3)) (.lit 4), .lam 2 (.par 0),
        .app (.app (.nm add2) (.lit 3)) (.lit 4)] := rfl

/-- header {add2: fn 2} は整合。 -/
theorem exA_header_consistent (keep : Keep) : Consistent keep sg (init hA gA) rowsA :=
  ⟨rfl, trivial⟩

/-- header {add2: fn 2} では、上の行と下の行は同じ行で、同じ木（`run_same_row` から）。 -/
theorem exA_same_row (keep : Keep) :
    (run keep sg (init hA gA) rowsA).1[0]? = (run keep sg (init hA gA) rowsA).1[2]? :=
  run_same_row cntCongr_sg (exA_header_consistent keep) (agree_refl _) (i := 0) (j := 2) rfl rfl

/-- header 無しでは、上は (construct (apply add2 3) 4)、下は (apply (apply add2 3) 4)。 -/
theorem exA_none (keep : Keep) :
    (run keep sg (init hNone gA) rowsA).1 =
      [.cons [.app (.nm add2) (.lit 3), .lit 4], .lam 2 (.par 0),
        .app (.app (.nm add2) (.lit 3)) (.lit 4)] := rfl

/-- header 無しの推しの表は整合でない（読んだ署名は fn 2、推しは fn 1）。 -/
theorem exA_none_not_consistent (keep : Keep) : ¬ Consistent keep sg (init hNone gA) rowsA := by
  intro hc
  have e : Sig.fn 2 = Sig.fn 1 := hc.1
  cases e

/-- header 無しでは、上の行と下の行は同じ行なのに、読んだ木が違う（並びと適用）。`run_same_row` の
前提の整合は外せない。 -/
theorem exA_none_not_same_row (keep : Keep) :
    rowsA[0]? = rowsA[2]? ∧
      (run keep sg (init hNone gA) rowsA).1[0]? ≠ (run keep sg (init hNone gA) rowsA).1[2]? := by
  refine ⟨rfl, fun h => ?_⟩
  rw [exA_none] at h
  have h' : some (Tree.cons [.app (.nm add2) (.lit 3), .lit 4]) =
      some (.app (.app (.nm add2) (.lit 3)) (.lit 4)) := h
  exact Tree.noConfusion (Option.some.inj h')

/-! ### (b) 1行の自己呼び出し `f : x y ? f y x` -/

/-- f の定義だけの行の列。本体は f と仮引数 1・0。 -/
def rowsB : List Row := [.define f (.line 2 [.nm f, .par 1, .par 0])]

/-- header {f: fn 2}。 -/
def hB : Name → Option Sig := fun x => if x = f then some (.fn 2) else none

/-- P2 の推し。f は口の数の無い関数（fn 1）。 -/
def gB : Name → Sig := fun x => if x = f then .fn 1 else .val

/-- header {f: fn 2} では、本体は (apply (apply f y) x)。 -/
theorem exB_header (keep : Keep) :
    (run keep sg (init hB gB) rowsB).1 = [.lam 2 (.app (.app (.nm f) (.par 1)) (.par 0))] := rfl

/-- header {f: fn 2} は整合。 -/
theorem exB_header_consistent (keep : Keep) : Consistent keep sg (init hB gB) rowsB :=
  ⟨rfl, trivial⟩

/-- header 無しでは、本体は (construct (apply f y) x)。 -/
theorem exB_none (keep : Keep) :
    (run keep sg (init hNone gB) rowsB).1 = [.lam 2 (.cons [.app (.nm f) (.par 1), .par 0])] := rfl

/-- header 無しの推しの表は整合でない。 -/
theorem exB_none_not_consistent (keep : Keep) : ¬ Consistent keep sg (init hNone gB) rowsB := by
  intro hc
  have e : Sig.fn 2 = Sig.fn 1 := hc.1
  cases e

/-! ### (b') ブロック本体の自己呼び出し `f : x y ?`⏎`⇥f y x` -/

/-- f のブロック本体の定義だけの行の列。本体は f と仮引数 1・0。 -/
def rowsBblk : List Row := [.define f (.blk 2 [.nm f, .par 1, .par 0])]

/-- header {f: fn 2} では、本体は (apply (apply f y) x)。 -/
theorem exBblk_header (keep : Keep) :
    (run keep sg (init hB gB) rowsBblk).1 = [.lam 2 (.app (.app (.nm f) (.par 1)) (.par 0))] :=
  rfl

/-- header 無しでも、本体は (apply (apply f y) x)。 -/
theorem exBblk_none (keep : Keep) :
    (run keep sg (init hNone gB) rowsBblk).1 = [.lam 2 (.app (.app (.nm f) (.par 1)) (.par 0))] :=
  rfl

/-- header 無しでは、ブロック本体の定義の木と1行の lambda の定義の木が違う（適用と並び）。 -/
theorem exBblk_split (keep : Keep) :
    (run keep sg (init hNone gB) rowsBblk).1 ≠ (run keep sg (init hNone gB) rowsB).1 := by
  rw [exBblk_none, exB_none]
  intro h
  have hl := (List.cons.inj h).1
  have hb := (Tree.lam.inj hl).2
  exact Tree.noConfusion hb

/-! ### (c) 整合でない header：f は口1つの lambda なのに header {f: fn 2} -/

/-- 上の行、f の定義（口1つ）、下の行。 -/
def rowsC : List Row :=
  [.plain [.nm f, .lit 3, .lit 4], .define f (.line 1 [.par 0]), .plain [.nm f, .lit 3, .lit 4]]

/-- 上は (apply (apply f 3) 4)、下は (construct (apply f 3) 4)。 -/
theorem exC_trees (keep : Keep) :
    (run keep sg (init hB gB) rowsC).1 =
      [.app (.app (.nm f) (.lit 3)) (.lit 4), .lam 1 (.par 0),
        .cons [.app (.nm f) (.lit 3), .lit 4]] := rfl

/-- header {f: fn 2} は、この行の列と整合でない（読んだ署名は fn 1）。 -/
theorem exC_not_consistent (keep : Keep) : ¬ Consistent keep sg (init hB gB) rowsC := by
  intro hc
  have e : Sig.fn 1 = Sig.fn 2 := hc.1
  cases e

/-- 上の行と下の行は同じ行なのに、読んだ木が違う（適用と並び）。 -/
theorem exC_not_same_row (keep : Keep) :
    rowsC[0]? = rowsC[2]? ∧
      (run keep sg (init hB gB) rowsC).1[0]? ≠ (run keep sg (init hB gB) rowsC).1[2]? := by
  refine ⟨rfl, fun h => ?_⟩
  rw [exC_trees] at h
  have h' : some (Tree.app (.app (.nm f) (.lit 3)) (.lit 4)) =
      some (.cons [.app (.nm f) (.lit 3), .lit 4]) := h
  exact Tree.noConfusion (Option.some.inj h')

/-! ### (d) 自分の行の仮置き：`n : n 5` と平の行 `n 5`、header {n: val} -/

/-- 自分の行の右辺の字句。 -/
def wD : List Tok := [.nm n, .lit 5]

/-- n の定義と平の行。 -/
def rowsD : List Row := [.define n (.expr wD), .plain wD]

/-- header {n: val}。 -/
def hD : Name → Option Sig := fun x => if x = n then some .val else none

/-- P2 の推し。`n 5` の右辺に `?` は無いので値。 -/
def gD : Name → Sig := fun _ => .val

/-- header {n: val} は整合（自分の行の木 (apply n 5) の署名は値）。 -/
theorem exD_consistent (keep : Keep) : Consistent keep sg (init hD gD) rowsD :=
  ⟨rfl, trivial⟩

/-- 自分の行は (apply n 5)、平の行は (construct n 5)。 -/
theorem exD_trees (keep : Keep) :
    (run keep sg (init hD gD) rowsD).1 = [.app (.nm n) (.lit 5), .cons [.nm n, .lit 5]] := rfl

/-- 右辺が自分の名前を含む行では、`self_expr` の前提 `forceL (τ n) = τ n` が外せない：右辺 `n 5` は
n を含み、ここでは前提が成り立たず、自分の行の木は右辺を τ で読んだ木と違う（適用と並び）。右辺の字句に
自分の名前が無い行は、前提が無くても右辺を τ で読んだ木（`self_expr_notin`）。 -/
theorem exD_premise :
    forceL (init hD gD n) ≠ init hD gD n ∧
      (readRhs sg (init hD gD) n (.expr wD)).1 ≠ rd (init hD gD) wD := by
  constructor
  · intro e
    exact Sig.noConfusion e
  · intro e
    exact Tree.noConfusion e

/-! ### (e) 合成：f・g が口1つの関数なら `f g 3` は (apply (compose f g) 3) -/

/-- 上の行、f の定義（口1つ）、g の定義（口1つ）、下の行。 -/
def rowsE : List Row :=
  [.plain [.nm f, .nm g, .lit 3], .define f (.line 1 [.par 0]), .define g (.line 1 [.par 0]),
    .plain [.nm f, .nm g, .lit 3]]

/-- header {f: fn 1, g: fn 1}。 -/
def hE : Name → Option Sig := fun x =>
  if x = f then some (.fn 1) else if x = g then some (.fn 1) else none

/-- P2 の推し。f・g は右辺の括りの外に `?` があるので口の数の無い関数（fn 1）、ほかは値。 -/
def gE : Name → Sig := fun x => if x = f then .fn 1 else if x = g then .fn 1 else .val

/-- header {f: fn 1, g: fn 1} は整合。 -/
theorem exE_consistent (keep : Keep) : Consistent keep sg (init hE gE) rowsE :=
  ⟨rfl, rfl, trivial⟩

/-- 上も下も `f g 3` は (apply (compose f g) 3)。 -/
theorem exE (keep : Keep) :
    (run keep sg (init hE gE) rowsE).1 =
      [.app (.comp [.nm f, .nm g]) (.lit 3), .lam 1 (.par 0), .lam 1 (.par 0),
        .app (.comp [.nm f, .nm g]) (.lit 3)] := rfl

/-- header 無しでも推しの表は整合。 -/
theorem exE_none_consistent (keep : Keep) : Consistent keep sg (init hNone gE) rowsE :=
  ⟨rfl, rfl, trivial⟩

/-- header 無しでも、上も下も (apply (compose f g) 3)。 -/
theorem exE_none (keep : Keep) :
    (run keep sg (init hNone gE) rowsE).1 =
      [.app (.comp [.nm f, .nm g]) (.lit 3), .lam 1 (.par 0), .lam 1 (.par 0),
        .app (.comp [.nm f, .nm g]) (.lit 3)] := rfl

/-- 上の行と下の行は同じ行で、同じ木（`run_same_row` から）。 -/
theorem exE_same_row (keep : Keep) :
    (run keep sg (init hE gE) rowsE).1[0]? = (run keep sg (init hE gE) rowsE).1[3]? :=
  run_same_row cntCongr_sg (exE_consistent keep) (agree_refl _) (i := 0) (j := 3) rfl rfl

/-! ### (f) 適用の木の名前：`p : g 1`（g は口3つ）を上と下で `p 2 3` -/

/-- 例の名前 p。 -/
def p : Name := 4
/-- 例の名前 r。 -/
def r : Name := 5
/-- 例の名前 s。 -/
def s : Name := 6

/-- r と s の右辺の字句 `p 2 3`。 -/
def wF : List Tok := [.nm p, .lit 2, .lit 3]

/-- p を引く行 r、g の定義（口3つ）、p の定義、p を引く行 s。 -/
def rowsF : List Row :=
  [.define r (.expr wF), .define g (.line 3 [.par 0]), .define p (.expr [.nm g, .lit 1]),
    .define s (.expr wF)]

/-- header {r: val, g: fn 3, p: fn 2, s: val}。 -/
def hF : Name → Option Sig := fun x =>
  if x = g then some (.fn 3) else if x = p then some (.fn 2) else some .val

/-- この header は `sg` と整合。 -/
theorem exF_consistent (keep : Keep) : Consistent keep sg (init hF gD) rowsF :=
  ⟨rfl, rfl, rfl, rfl, trivial⟩

/-- `sg` では、r と s はどちらも (apply (apply p 2) 3)。 -/
theorem exF_trees (keep : Keep) :
    (run keep sg (init hF gD) rowsF).1 =
      [.app (.app (.nm p) (.lit 2)) (.lit 3), .lam 3 (.par 0), .app (.nm g) (.lit 1),
        .app (.app (.nm p) (.lit 2)) (.lit 3)] := rfl

/-- r は字句 `p 2 3` に無い。 -/
theorem wF_r : ∀ x, Tok.nm x ∈ wF → x ≠ r := by
  intro x hm
  cases hm with
  | head => decide
  | tail _ hm =>
    cases hm with
    | tail _ hm =>
      cases hm with
      | tail _ hm => cases hm

/-- s は字句 `p 2 3` に無い。 -/
theorem wF_s : ∀ x, Tok.nm x ∈ wF → x ≠ s := by
  intro x hm
  cases hm with
  | head => decide
  | tail _ hm =>
    cases hm with
    | tail _ hm =>
      cases hm with
      | tail _ hm => cases hm

/-- `sg` では、r と s は名前が違い、右辺の字句が同じで、どちらの名前も右辺に無いので、同じ木
（`run_same_expr` から）。 -/
theorem exF_same (keep : Keep) :
    (run keep sg (init hF gD) rowsF).1[0]? = (run keep sg (init hF gD) rowsF).1[3]? :=
  run_same_expr cntCongr_sg (exF_consistent keep) (agree_refl _) (i := 0) (j := 3) (a := r)
    (b := s) (w := wF) rfl rfl wF_r wF_s

/-- p の定義の行で読んだ署名は、`sg` では fn 2、`useSig` では fn 1。 -/
theorem exF_p_sig :
    (readRhs sg (init hF gD) p (.expr [.nm g, .lit 1])).2 = Sig.fn 2 ∧
      (readRhs useSig (init hF gD) p (.expr [.nm g, .lit 1])).2 = Sig.fn 1 :=
  ⟨rfl, rfl⟩

/-- この header は `useSig` と整合でない（p の定義の行で読んだ署名は fn 1（`exF_p_sig`）、header は fn 2）。 -/
theorem exF_use_not_consistent (keep : Keep) : ¬ Consistent keep useSig (init hF gD) rowsF := by
  intro hc
  have e : Sig.fn 1 = Sig.fn 2 := hc.2.2.1
  cases e

/-- `useSig` では、r は (apply (apply p 2) 3)、s は (construct (apply p 2) 3)。 -/
theorem exF_use_trees (keep : Keep) :
    (run keep useSig (init hF gD) rowsF).1 =
      [.app (.app (.nm p) (.lit 2)) (.lit 3), .lam 3 (.par 0), .app (.nm g) (.lit 1),
        .cons [.app (.nm p) (.lit 2), .lit 3]] := rfl

/-- `useSig` では、r と s は右辺の字句が同じ1行の式の定義の行で、どちらの名前も右辺の字句に無い（`wF_r`・
`wF_s`）のに、木が違う（適用と並び）。この header の下では、`run_same_expr` の前提の整合は外せない。 -/
theorem exF_use_split (keep : Keep) :
    rowsF[0]? = some (.define r (.expr wF)) ∧ rowsF[3]? = some (.define s (.expr wF)) ∧
      (run keep useSig (init hF gD) rowsF).1[0]? ≠ (run keep useSig (init hF gD) rowsF).1[3]? := by
  refine ⟨rfl, rfl, fun h => ?_⟩
  rw [exF_use_trees] at h
  have h' : some (Tree.app (.app (.nm p) (.lit 2)) (.lit 3)) =
      some (.cons [.app (.nm p) (.lit 2), .lit 3]) := h
  exact Tree.noConfusion (Option.some.inj h')

/-- header {r: val, g: fn 3, p: fn 1, s: val}。 -/
def hF1 : Name → Option Sig := fun x =>
  if x = g then some (.fn 3) else if x = p then some (.fn 1) else some .val

/-- header {r: val, g: fn 3, p: fn 1, s: val} は `useSig` と整合。 -/
theorem exF1_use_consistent (keep : Keep) : Consistent keep useSig (init hF1 gD) rowsF :=
  ⟨rfl, rfl, rfl, rfl, trivial⟩

/-- header {r: val, g: fn 3, p: fn 1, s: val} と `useSig` では、r も s も (construct (apply p 2) 3)。 -/
theorem exF1_use_trees (keep : Keep) :
    (run keep useSig (init hF1 gD) rowsF).1 =
      [.cons [.app (.nm p) (.lit 2), .lit 3], .lam 3 (.par 0), .app (.nm g) (.lit 1),
        .cons [.app (.nm p) (.lit 2), .lit 3]] := rfl

/-- header {r: val, g: fn 3, p: fn 1, s: val} と `useSig` では、r と s は同じ木（`run_same_expr` から）。 -/
theorem exF1_use_same (keep : Keep) :
    (run keep useSig (init hF1 gD) rowsF).1[0]? = (run keep useSig (init hF1 gD) rowsF).1[3]? :=
  run_same_expr cntCongr_useSig (exF1_use_consistent keep) (agree_refl _) (i := 0) (j := 3)
    (a := r) (b := s) (w := wF) rfl rfl wF_r wF_s

/-! ### 部分適用の名前を頭に置いた適用：`p : g 1` の後の `q : p 2` と `q 4` -/

/-- 例の名前 q。 -/
def q : Name := 8

/-- g の定義（口3つ）、p の定義、q の定義、平の行 `q 4`。 -/
def rowsQ : List Row :=
  [.define g (.line 3 [.par 0]), .define p (.expr [.nm g, .lit 1]), .define q (.expr [.nm p, .lit 2]),
    .plain [.nm q, .lit 4]]

/-- header {g: fn 3, p: fn 1, q: val}。 -/
def hQ : Name → Option Sig := fun x =>
  if x = g then some (.fn 3) else if x = p then some (.fn 1) else if x = q then some .val else none

/-- header {g: fn 3, p: fn 1, q: val} は `useSig` と整合。 -/
theorem exQ_use_consistent (keep : Keep) : Consistent keep useSig (init hQ gD) rowsQ :=
  ⟨rfl, rfl, rfl, trivial⟩

/-- `useSig` では、q の定義の木は (apply p 2) で、`q 4` は (construct q 4)。 -/
theorem exQ_use_trees (keep : Keep) :
    (run keep useSig (init hQ gD) rowsQ).1 =
      [.lam 3 (.par 0), .app (.nm g) (.lit 1), .app (.nm p) (.lit 2), .cons [.nm q, .lit 4]] := rfl

/-! ### deriveHeader の header：`u : s 7`⏎`f : g f`⏎`g : a b ? a`⏎`s : f 2`⏎`v : s 7` -/

/-- 例の名前 u。 -/
def u : Name := 9
/-- 例の名前 v。 -/
def v : Name := 10

/-- u の定義、f の定義、g の定義（口2つ）、s の定義、v の定義。 -/
def rowsDer : List Row :=
  [.define u (.expr [.nm s, .lit 7]), .define f (.expr [.nm g, .nm f]), .define g (.line 2 [.par 0]),
    .define s (.expr [.nm f, .lit 2]), .define v (.expr [.nm s, .lit 7])]

/-- deriveHeader の header {u: val, f: fn 1, g: fn 2, s: val, v: val}。f の口の数の無い項は fn 1。 -/
def hDer : Name → Option Sig := fun x =>
  if x = f then some (.fn 1) else if x = g then some (.fn 2) else some .val

/-- この header は `useSig` と整合。 -/
theorem exDer_use_consistent (keep : Keep) : Consistent keep useSig (init hDer gD) rowsDer :=
  ⟨rfl, rfl, rfl, rfl, rfl, trivial⟩

/-- `useSig` では、f の定義の木は (compose g f)、s の定義の木は (apply f 2) で、u も v も (construct s 7)。 -/
theorem exDer_use_trees (keep : Keep) :
    (run keep useSig (init hDer gD) rowsDer).1 =
      [.cons [.nm s, .lit 7], .comp [.nm g, .nm f], .lam 2 (.par 0), .app (.nm f) (.lit 2),
        .cons [.nm s, .lit 7]] := rfl

/-- この header は `sg` と整合でない（f の定義の行で読んだ署名は fn 2、header は fn 1）。 -/
theorem exDer_not_consistent (keep : Keep) : ¬ Consistent keep sg (init hDer gD) rowsDer := by
  intro hc
  have e : Sig.fn 2 = Sig.fn 1 := hc.2.1
  cases e

/-! ### (f') 定義の行の後に表の項が変わる：`p : g` の後に g を口3つで定義し、`p 1 2 3` -/

/-- p の定義、g の定義（口3つ）、平の行 `p 1 2 3`。 -/
def rowsL : List Row :=
  [.define p (.expr [.nm g]), .define g (.line 3 [.par 0]),
    .plain [.nm p, .lit 1, .lit 2, .lit 3]]

/-- header {g: fn 2}。 -/
def hL : Name → Option Sig := fun x => if x = g then some (.fn 2) else none

/-- どちらの数え方でも、p の定義の行で読んだ署名は、その時の g の項 fn 2。読み終えた表の p の項は fn 2、
g の項は g の定義の行で読んだ fn 3。 -/
theorem exLate_entries (keep : Keep) :
    (readRhs sg (init hL gD) p (.expr [.nm g])).2 = Sig.fn 2 ∧
      (readRhs useSig (init hL gD) p (.expr [.nm g])).2 = Sig.fn 2 ∧
      (run keep sg (init hL gD) rowsL).2 p = Sig.fn 2 ∧
      (run keep sg (init hL gD) rowsL).2 g = Sig.fn 3 ∧
      (run keep useSig (init hL gD) rowsL).2 p = Sig.fn 2 ∧
      (run keep useSig (init hL gD) rowsL).2 g = Sig.fn 3 :=
  ⟨rfl, rfl, rfl, rfl, rfl, rfl⟩

/-- どちらの数え方でも、p の項は g の定義の行の前の g の項 fn 2 で（`exLate_entries`）、`p 1 2 3` は
(construct (apply (apply p 1) 2) 3)。 -/
theorem exLate (keep : Keep) :
    (run keep sg (init hL gD) rowsL).1 =
        [.nm g, .lam 3 (.par 0), .cons [.app (.app (.nm p) (.lit 1)) (.lit 2), .lit 3]] ∧
      (run keep useSig (init hL gD) rowsL).1 =
        [.nm g, .lam 3 (.par 0), .cons [.app (.app (.nm p) (.lit 1)) (.lit 2), .lit 3]] :=
  ⟨rfl, rfl⟩

/-- header {g: fn 2} は、どの数え方とも整合でない（g の定義の行で読んだ署名は fn 3）。 -/
theorem exLate_not_consistent (keep : Keep) (cnt : Cnt) :
    ¬ Consistent keep cnt (init hL gD) rowsL := by
  intro hc
  have e : Sig.fn 3 = Sig.fn 2 := hc.2.1
  cases e

/-! ### (g) 同じ名前の2つ目の1行の定義 -/

/-- `f : x y ? x` と `f : x y ? f x y`。 -/
def rowsG : List Row := [.define f (.line 2 [.par 0]), .define f (.line 2 [.nm f, .par 0, .par 1])]

/-- header {f: fn 2} は整合。 -/
theorem exG_consistent (keep : Keep) : Consistent keep sg (init hB gB) rowsG := by
  cases keep with
  | first => exact ⟨rfl, rfl, trivial⟩
  | last => exact ⟨rfl, rfl, trivial⟩

/-- header {f: fn 2} では、2つ目の本体は (apply (apply f x) y)。 -/
theorem exG (keep : Keep) :
    (run keep sg (init hB gB) rowsG).1 =
      [.lam 2 (.par 0), .lam 2 (.app (.app (.nm f) (.par 0)) (.par 1))] := rfl

/-- header 無しでも、2つ目の本体は (apply (apply f x) y)。 -/
theorem exG_none (keep : Keep) :
    (run keep sg (init hNone gB) rowsG).1 =
      [.lam 2 (.par 0), .lam 2 (.app (.app (.nm f) (.par 0)) (.par 1))] := rfl

/-- header 無しの推しの表は整合でない（1つ目の読んだ署名は fn 2、推しは fn 1）。 -/
theorem exG_none_not_consistent (keep : Keep) : ¬ Consistent keep sg (init hNone gB) rowsG := by
  intro hc
  have e : Sig.fn 2 = Sig.fn 1 := hc.1
  cases e

/-! ### 名前を通って自分へ戻る定義 `e : e` -/

/-- 例の名前 e。 -/
def e : Name := 7

/-- `e : e` と平の行 `e 1`。 -/
def rowsSelf : List Row := [.define e (.expr [.nm e]), .plain [.nm e, .lit 1]]

/-- header {e: fn 1}。 -/
def hSelf : Name → Option Sig := fun x => if x = e then some (.fn 1) else none

/-- header {e: fn 1} は整合。 -/
theorem exSelf_consistent (keep : Keep) : Consistent keep sg (init hSelf gD) rowsSelf :=
  ⟨rfl, trivial⟩

/-- 木は e と (apply e 1)。 -/
theorem exSelf_trees (keep : Keep) :
    (run keep sg (init hSelf gD) rowsSelf).1 = [.nm e, .app (.nm e) (.lit 1)] := rfl

/-! ### 頭の段が自分の名前の合成 `c : c c` -/

/-- 例の名前 c。 -/
def c : Name := 11
/-- 例の名前 d。 -/
def d : Name := 12

/-- `c : c c`、`d : c 1` と平の行 `d 1`。 -/
def rowsCC : List Row :=
  [.define c (.expr [.nm c, .nm c]), .define d (.expr [.nm c, .lit 1]), .plain [.nm d, .lit 1]]

/-- header {c: fn 2, d: fn 1}。 -/
def hCC : Name → Option Sig := fun x =>
  if x = c then some (.fn 2) else if x = d then some (.fn 1) else none

/-- header {c: fn 2, d: fn 1} は `sg` と整合。 -/
theorem exCC_consistent (keep : Keep) : Consistent keep sg (init hCC gD) rowsCC :=
  ⟨rfl, rfl, trivial⟩

/-- 木は (compose c c)、(apply c 1)、(apply d 1)。 -/
theorem exCC_trees (keep : Keep) :
    (run keep sg (init hCC gD) rowsCC).1 =
      [.comp [.nm c, .nm c], .app (.nm c) (.lit 1), .app (.nm d) (.lit 1)] := rfl

/-! ### 口0の関数 -/

/-- header {f: fn 0}。 -/
def hZ : Name → Option Sig := fun x => if x = f then some (.fn 0) else none

/-- `r : f 5` だけの行の列。 -/
def rowsZ : List Row := [.define r (.expr [.nm f, .lit 5])]

/-- header {f: fn 0} の下の `r : f 5` は木 5。 -/
theorem exZero (keep : Keep) : (run keep sg (init hZ gD) rowsZ).1 = [.lit 5] := rfl

/-- header {f: fn 0} は整合。 -/
theorem exZero_consistent (keep : Keep) : Consistent keep sg (init hZ gD) rowsZ :=
  ⟨rfl, trivial⟩

/-! ### (h) 口の数の違う2つの定義：`f : x ? x`⏎`f : x y ? x`⏎`f 1 2` -/

/-- f の定義（口1つ）、f の定義（口2つ）、平の行 `f 1 2`。 -/
def rowsR : List Row :=
  [.define f (.line 1 [.par 0]), .define f (.line 2 [.par 0]), .plain [.nm f, .lit 1, .lit 2]]

/-- header 無し（推しは fn 1）では、先勝ちの `f 1 2` は (construct (apply f 1) 2)、後勝ちの `f 1 2` は
(apply (apply f 1) 2)。 -/
theorem exR_trees :
    (run .first sg (init hNone gB) rowsR).1 =
        [.lam 1 (.par 0), .lam 2 (.par 0), .cons [.app (.nm f) (.lit 1), .lit 2]] ∧
      (run .last sg (init hNone gB) rowsR).1 =
        [.lam 1 (.par 0), .lam 2 (.par 0), .app (.app (.nm f) (.lit 1)) (.lit 2)] :=
  ⟨rfl, rfl⟩

/-- 2つの勝ち方で、`f 1 2` の木が違う（並びと適用）。 -/
theorem exR_split :
    (run .first sg (init hNone gB) rowsR).1[2]? ≠ (run .last sg (init hNone gB) rowsR).1[2]? := by
  rw [exR_trees.1, exR_trees.2]
  intro h
  have h' : some (Tree.cons [.app (.nm f) (.lit 1), .lit 2]) =
      some (.app (.app (.nm f) (.lit 1)) (.lit 2)) := h
  exact Tree.noConfusion (Option.some.inj h')

/-- header 無しの推しの表は、先勝ちと整合（最初の定義の署名は fn 1）で、後勝ちと整合でない（2つ目の定義の
署名は fn 2）。 -/
theorem exR_consistent :
    Consistent .first sg (init hNone gB) rowsR ∧ ¬ Consistent .last sg (init hNone gB) rowsR := by
  refine ⟨⟨rfl, rfl, trivial⟩, fun hc => ?_⟩
  have e : Sig.fn 2 = Sig.fn 1 := hc.2.1
  cases e

/-- 1つ目と2つ目の行を入れ替えた列。 -/
def rowsR' : List Row :=
  [.define f (.line 2 [.par 0]), .define f (.line 1 [.par 0]), .plain [.nm f, .lit 1, .lit 2]]

/-- rowsR' は rowsR の並べ替えで、rowsR と先勝ちで整合な推しの表は、rowsR' と先勝ちで整合でない（最初の
定義の署名は fn 2）。 -/
theorem exR_perm :
    rowsR.Perm rowsR' ∧ Consistent .first sg (init hNone gB) rowsR ∧
      ¬ Consistent .first sg (init hNone gB) rowsR' := by
  refine ⟨.swap _ _ _, exR_consistent.1, fun hc => ?_⟩
  have e : Sig.fn 2 = Sig.fn 1 := hc.1
  cases e

/-! ### (i) 推しの出どころ：`q : f 1`⏎`f : x ? x`⏎`f : 7`⏎`r : f 1` -/

/-- q の定義、f の定義（口1つ）、f の定義（値）、r の定義。 -/
def rowsGuess : List Row :=
  [.define q (.expr [.nm f, .lit 1]), .define f (.line 1 [.par 0]), .define f (.expr [.lit 7]),
    .define r (.expr [.nm f, .lit 1])]

/-- 後の定義の綴りから来た推し {f: val} の表で読むと、先勝ちでは q は (construct f 1)、r は (apply f 1)。
後勝ちでは q も r も (construct f 1)。 -/
theorem exGuess_trees :
    (run .first sg (init hNone gD) rowsGuess).1 =
        [.cons [.nm f, .lit 1], .lam 1 (.par 0), .lit 7, .app (.nm f) (.lit 1)] ∧
      (run .last sg (init hNone gD) rowsGuess).1 =
        [.cons [.nm f, .lit 1], .lam 1 (.par 0), .lit 7, .cons [.nm f, .lit 1]] :=
  ⟨rfl, rfl⟩

/-- 推し {f: val} の表は、先勝ちと整合でない（最初の f の定義の署名は fn 1）。 -/
theorem exGuess_not_consistent : ¬ Consistent .first sg (init hNone gD) rowsGuess := by
  intro hc
  have e : Sig.fn 1 = Sig.val := hc.2.1
  cases e

/-- 先の定義の綴りから来た推し {f: fn 1} の表は、先勝ちと整合で、q も r も (apply f 1)。 -/
theorem exGuess_first :
    Consistent .first sg (init hNone gB) rowsGuess ∧
      (run .first sg (init hNone gB) rowsGuess).1 =
        [.app (.nm f) (.lit 1), .lam 1 (.par 0), .lit 7, .app (.nm f) (.lit 1)] :=
  ⟨⟨rfl, rfl, rfl, rfl, trivial⟩, rfl⟩

/-! ### (j) 自分へ戻る別名を引く2つ目の定義：`e : x ? 1`⏎`b : e`⏎`e : x y ?`⏎`⇥b 1 1` -/

/-- 例の名前 b。 -/
def b : Name := 13

/-- e の定義（1行の lambda、口1つ）、b の定義 `b : e`、e の定義（ブロック本体、口2つ、本体 `b 1 1`）、
r の定義 `r : b 1 1`。 -/
def rowsAlias : List Row :=
  [.define e (.line 1 [.lit 1]), .define b (.expr [.nm e]), .define e (.blk 2 [.nm b, .lit 1, .lit 1]),
    .define r (.expr [.nm b, .lit 1, .lit 1])]

/-- 推し {e: fn 1, b: fn 1}。ほかの名前は値。 -/
def gAlias : Name → Sig := fun x => if x = e then .fn 1 else if x = b then .fn 1 else .val

/-- header 無しの推しの表は先勝ちと整合で、2つ目の e の本体は (construct (apply b 1) 1)、r も
(construct (apply b 1) 1)。 -/
theorem exAlias_first :
    Consistent .first sg (init hNone gAlias) rowsAlias ∧
      (run .first sg (init hNone gAlias) rowsAlias).1 =
        [.lam 1 (.lit 1), .nm e, .lam 2 (.cons [.app (.nm b) (.lit 1), .lit 1]),
          .cons [.app (.nm b) (.lit 1), .lit 1]] :=
  ⟨⟨rfl, rfl, rfl, rfl, trivial⟩, rfl⟩

/-- e の定義（1行の lambda、口2つ）、b の定義 `b : e`、e の定義 `e : b 1 1`。 -/
def rowsAliasL : List Row :=
  [.define e (.line 2 [.lit 1]), .define b (.expr [.nm e]), .define e (.expr [.nm b, .lit 1, .lit 1])]

/-- header {e: fn 2, b: fn 2}。 -/
def hAliasL : Name → Option Sig := fun x =>
  if x = e then some (.fn 2) else if x = b then some (.fn 2) else none

/-- header {e: fn 2, b: fn 2} は先勝ちと整合で、2つ目の e の木は (apply (apply b 1) 1)。 -/
theorem exAlias_line :
    Consistent .first sg (init hAliasL gD) rowsAliasL ∧
      (run .first sg (init hAliasL gD) rowsAliasL).1 =
        [.lam 2 (.lit 1), .nm e, .app (.app (.nm b) (.lit 1)) (.lit 1)] :=
  ⟨⟨rfl, rfl, rfl, trivial⟩, rfl⟩

end Ex

end SignMath.Header
