import SignMath.Scope.Core

/-!
# N. 1本の積みの機械：積む・取り出す・継ぎ（Mathlib を使わない）

`Core.lean` の木・値・枠・プログラムと、席の置き方 `seat`・`coversGo`、手続き `procExpr`、値の形
`NotSeq`、長さの約束 `Val.Long`、段 `deepB`、1段下ろす `lower1` の上に、1本の積み（頭が上）の機械を
置く。`!_` は `Option` の `none`。
- 積みの項目は2つ。呼び出しの枠 `frame f fr`（呼ばれた側の席）と、継ぎ `kont fr κ`（答えを待つ所と、
  答えが戻った後に走りを続ける枠）。
- 継ぎ `Kont` は8つ。実引数（`arg`。その実引数の受け方を持つ）・後置 `~` の中（`tilde`）・`@` の先
  （`callAt`）・`&` の左（`andR`）・`|` の左（`orR`）・値の演算子の左と右（`opL`・`opR`）・枝の条件
  （`arm`。腕の値・残りの腕・既定の行を持つ）。
- 実引数の受け方 `Recv` は3つで、根の形で決まる（`Expr.recv`）。仮引数の名前は `bare`、根が呼び出し
  （`.call`）の実引数と、それに後置 `~` を付けた物は `cat`、ほかは `one`。
- 状態 `St` は5つ。式を走らせる `ev`・本体を走らせる `evB`・実引数を読む `args`・答えを持って戻る
  `ret`・取り出した継ぎを続ける `resume`。`ret` は枠を持たず、答えは `Option (Val V)` の1層。
- 動き `Move` は、積む `push e`・取り出す `pop e`・変えない `stay` で、積んだ項目と取り出した項目を
  持つ。
- 位置の印 `Place` は `eval` と `root` の2つ。後置 `~` で下ろせる並び（`Place.Lowers`）は印で決まる。
- 1歩 `Step` は 32 本。
- 走り `Run`・`RunOn` は、積んだ数・取り出した数・そのうち積んだ枠の数・取り出した枠の数を添字に
  持つ。`RunOn P s` は、途中のどの状態の積みも `s` の上にある走り。
- 選びの道 `PickPath`、枝の無い着き先 `Body.NoArms`、走っている枠の不変 `St.FrameInv`
  （`nearFrame`・`KontFrames`）。

模型の範囲：
- Core の模型（木・値・席の置き方・大きい歩み）の上に立ち、木に無い物は機械にも無い。1歩の規則の
  前提は、席の置き方（`seat`・`coversGo`）と、値の形（`NotSeq`・`Val.Long`・`deepB`）と、呼ぶ関数が
  裸の口だけか（`allBareB`）と、残りの口の数（`dropVoid`・`Fn.n`）と、位置の印と実引数の受け方だけ。
- 積むのは、継ぎの要る所に入る8本と、呼び出しに入る `enter`（枠）。取り出すのは、答えを持って戻る
  状態 `ret` からの2本（`popKont`・`popFrame`）だけで、空の積みの上の `ret` からはどの1歩も無い。
- 走りを続ける枠は、状態と継ぎが持つ。呼び出しの枠の項目の席とは、走っている枠の不変で結ぶ。
- 位置の印：`eval` は `Eval` の規則がそのまま当たる所、`root` は実引数の根。実引数は `root` で走り、
  `root` は根に置いた `|` の両辺と、根に置いた `@` の先の呼び出しへ伝わる。後置 `~` は、中の式へ
  その所の印をそのまま伝える。`&` と値の演算子の被演算子・`@` の先の式・本体・枝の条件・腕の値・
  既定の行は `eval`。`root` の呼び出しは、口があり実引数だけで全部の口が埋まる時（`coversGo`）だけ
  本体に入る。席が置けない呼び出しを `!_` にする1歩（`short`）は `eval` にだけある。
- 実引数の答えは実引数の継ぎ `arg` に戻り、その実引数の受け方で読む。
  - 並びでない値は、1つ置く（`argOut`）。
  - 受け方 `cat` で並びが戻れば、呼ぶ関数が裸の口だけで、並びが長さの約束を満たす1階の並びの時だけ、
    その要素を前から置く（`argCat`。Core の `EvalArgs.cat`・`EvalArgs.catTilde` はここに写る）。
  - 受け方 `bare` で並びが戻れば、印 `eval` で、残りの実引数が無く、並びが長さの約束を満たし、呼ぶ
    関数が裸の口だけで、読み終えた値から `!_` を除いて数えた残りの口が2つ以上の時だけ、`!_` を持って
    戻る（`argSeqLast`。Core の `Eval.callSeqLast` はここに写る）。席の並びは、前置 `~` で1項にして
    渡した器（`pa ~vs` の a）で、どう来たかは模型の外。枠は席の並びの出どころも口の種類も持たないので、
    既定値のある仮引数の席が並びを持つ形（既定値の式の演算が作る）と、`pf m` の内側の枠（x が行を持つ枠の
    上の本体 `add x`）も、同じ1歩に当たる。この2つの形の名指しは `Core.lean` の頭書きにある。
- 後置 `~` は、中の式を走らせる前に継ぎ `tilde` を積み、戻った並びを1段下ろす（`tildeIn`・
  `tildeOut`）。下ろせるのは、印 `eval` では長さの約束を満たす2階以上の並び（Core の `Eval.postTilde`）、
  印 `root` では長さの約束を満たす並び。実引数の所で下ろした並びを置くかは、`argCat` が見る。
- 問1 の繋ぎ・後置 `~`・席の並びを最後の実引数に置いた呼び出しの規則の出どころと、長さの約束が立つ
  範囲と、規則を置かない所は、`Core.lean` の頭書きにある。
- `Eval` が規則を置かない所で、機械も止まる。席の後ろに余りが出る呼び出し（`stuck_rest`）、実引数の
  根で関数が残る形（根に置いた `|` の左で残る形と、口の無い関数も。`stuck_root`・`root_no_short`）、
  受け方 `one` の実引数の並び（`stuck_seq`）、受け方 `cat` で `argCat` の前提が欠ける並び
  （`stuck_cat`）、受け方 `bare` で `argSeqLast` の前提が欠ける並び（`stuck_bare`）、`@` の先が番地で
  ない所（`stuck_at`）、後置 `~` で下ろせない答え（`stuck_tilde`）。そこへ着くまでの歩みは走る。
- 導出のある式を空の積みで走らせると、大きい歩みの答えを持って空の積みへ戻り、そこからの1歩は無い。
  同じ状態から始めたどの2つの走りも片方がもう片方を延ばした物なので、空の積みで走らせた走りが
  止まらないか、答えを持って空の積みへ戻る前に止まる式には、大きい歩みの導出が無い（`eval_run_nil`・
  `run_prefix`・`no_step_ret_nil`）。
- 層ごとに境目を名指す（問いと選択肢の文が主の Claude の物の問い「N.3 では、層ごとに境目を名指して
  書いていい？」に U〔答え〕[2026-11-28 11:58:02 729cdbf4]「層ごとに名指す」）。機械では、境目は次の
  状態にある。
  - 残った関数の層は、`short` の1歩（印 `eval` の呼び出しで、実引数を読み終えた所）。Core の
    `Eval.callShort` はここに写る。
  - 枝の層は、ブロックに入った時の積み `t` の上の `ret _ t`（`armsNone` の1歩か、腕の値か既定の行の
    走りの終わり）。腕は継ぎを足さずに走るので、入れ子の枝のブロックの返す所は、外のブロックの返す所と
    同じ状態に重なり、Core の「腕の所」（`EvalArms.pick`）はこの状態に写る。本体のブロックの返す所
    `ret _ (frame f _ :: s)` が Core の「関数の返す所」（`Eval.call`）で、次の `popFrame` は答えを
    変えない。
  - 打ち切りの層は、走っている行（V10）で、この模型の外。
  - 1歩 `argSeqLast` の `!_`（Core の `Eval.callSeqLast`）を、どの層の境目に置くかは、模型は言わない。
- 腕の値と既定の行が末尾であることは、11-19 の枝の決め（問いと選択肢の文が主の Claude の物の問い
  「枝にも「潰すのは境目だけ」を当てる？」に U〔答え〕[2026-11-19 22:28:23 00bff48a]「枝にも当てる」）の
  側に立つ。仕様の V8 は鎖の読みで、最後でない枝の値を末尾でないとする。ここでの末尾は、呼ばれた側の
  枠の真上で走り始めること（導出があれば、答えの後に取り出すのは呼び出しの枠1つだけ。`body_returns`）。
- 評価する所の `|` の辺に置いた、既定値の口だけが開いた呼び出しを、R107 で埋めてから読むか、V7 の
  とおり関数のまま読むかは決まっていない。模型は埋める側（`seat`）で、機械では、印 `eval` が `|` の
  辺へ伝わる所（`orIn`・`orVoid`）にある。
- 入れない物：V10 の、末尾の呼び出しをループで回す形・参照の口と呼ぶ側の置き場・`$` で作った番地の
  中身の置き場・何本もの積み・打ち切りの時の積み・機械の走りから導出を作る向き（機械が答えを持って
  空の積みへ戻れば導出がある、という向き）。

このファイルの宣言は Mathlib を使わない。どの証明も `Classical.choice` を使わない
（`#print axioms` で確かめる）。次を示す。
- 定義 N.1(a)：1歩で積みが変わるのは上の1つだけで、取り出すのは `ret` からの2本だけ
  （`step_stack`・`pop_only_ret`）。空の積みの上で答えを持つ状態からは、どの1歩も無い
  （`no_step_ret_nil`）。枠を積むのは呼び出しに入る1歩だけ（`frame_push_enters`）。枠を取り出す
  1歩は答えを変えずに呼ぶ側の積みの上へ渡し、継ぎを取り出す1歩はその継ぎを続ける状態に入る
  （`frame_pop_keeps`・`kont_pop_resumes`）。
- N.1 は3段に分けて言う。
  - 作り。N.1(b)（作りの写し）：どの走りでも、積みの長さの差は積んだ数と取り出した数の差で、枠の
    数の差は積んだ枠の数と取り出した枠の数の差（`run_length`・`run_frames`）。だから、積み `s` の
    状態から答えを持って `s` へ戻る走りでは、どちらの数えでも積んだ数と取り出した数が等しい
    （`bal_of_ret`）。空の積みから始めたどの走りでも、取り出した数は積んだ数を超えず、枠の数でも
    同じ（`run_pop_le`・`run_popF_le`）。積み `s` の上から始めたどの走りも、`s` の上に居続けるか、
    `s` の項目を初めて取り出す1歩の手前で `ret _ s` を通る（`run_over_or_ret`）。`s` の上の走りが
    `ret _ s` を通れば、そこが走りの終わり（`runOn_ret_last`）。
  - 呼び出しごと：走っている枠の不変。空の積みで式を走らせ始めた走りの、どの状態でも、走っている枠は
    積みでいちばん近い呼び出しの枠の席で、各継ぎの枠も、その継ぎの下でいちばん近い呼び出しの枠の席。
    どちらも、呼び出しの枠が無ければ始めの枠（`run_frameInv_start`）。
  - 大きい歩みの導出から。N.1(c) が足すのは、導出のある式は、最初に答えを持って `s` へ戻る所に、
    大きい歩みの答えで着く、ということだけ（`eval_run_at`・`evalArgs_run_on`・`evalB_run`・
    `evalArms_run`、系に `evalArgs_run`・`eval_run`・`eval_run_root`・`eval_run_nil`。着く所が最初に
    `s` へ戻る所なのは `runOn_ret_last`）。実引数の並びの走りは、後ろに残りの実引数があっても同じ
    （`evalArgs_run_on`）。本体の走りの答えは、大きい歩みの本体の答え `o` を1度潰した `o.join`。
    数えの釣り合い（積んだ数と取り出した数が等しい）は、始めと終わりの積みが `s` であることと、作りから
    出る（`bal_of_ret`）。
- N.1(d)：1歩は1つに決まり（`step_det`）、同じ状態から始めたどの2つの走りも、片方がもう片方を
  延ばした物（`run_prefix`）。
- N.2(b) の機械の側。
  - 本体の導出から、条件を前から読む選びの道で、枝の無い着き先（1行・手続き・既定の行だけの
    ブロック・腕も既定の行も無いブロック）へ着く（`evalB_path`・`evalArms_path`）。
  - その着き先は末尾で、呼び出しは着き先に呼び出しの枠の真上で着く。着き先の走りは枠1つだけを
    取り出して答えを渡し、その答えは呼び出しの大きい歩みの答え（`call_arm_tail`・`arm_tail`。
    既定の行は `dflt_on_call_frame`）。呼び出しから始めたどの走りも、着き先に枠の真上で着く状態の
    手前か、その後（`arm_call_reached`）。
  - 枝のブロックに積み `t` で入ったどの走りも、入った所か、条件を読む途中か、条件の答えで腕の継ぎを
    続ける所に居るか、腕の値か残りの腕のブロックに積み `t` のまま入った後（`block_runs_to_arm`）。
  - 腕の値の根に置いた呼び出しは、実引数の導出があり、席が余り無く置ければ、腕に入った時の積みの
    真上に枠を積む（`arm_call_on_frame`）。`&` の左が値の時の右と、`|` の左が `!_` の時の右は、
    継ぎを足さずに走る（`and_right_on`・`or_right_on`）。
- N.2(d)：枝の条件は、腕の継ぎを1つ積んだ上で走る（`cond_on_kont`）。条件が値ならその腕の値へ、
  `!_` なら残りの腕へ、腕の継ぎを取り出してから、ブロックに入った時の積みのまま進む
  （`cond_pick_after`・`cond_skip_after`）。条件の根に置いた呼び出しは、実引数の導出があり、席が
  余り無く置ければ、腕の継ぎの真上に枠を積む（`cond_call_on_kont`）。
- 層の境目。残った関数の層の境目は1歩 `short`。選んだ腕の値が入れ子の枝のブロックで、その中のどの
  条件も通らず既定の行も無ければ、外の腕の継ぎが無いまま積み `t` で入れ子のブロックに着き、そこから
  `t` へ `!_` を持って戻る（`nested_run`）。導出のある本体を枠の真上で走らせると、枠1つだけを
  取り出して、本体の答えを1度潰した物を呼ぶ側の積みへ渡す（`body_returns`）。
- 止まる形：`stuck_rest`・`stuck_root`・`root_no_short`・`stuck_seq`・`stuck_cat`・`stuck_bare`・
  `stuck_at`・`stuck_tilde`。
- 例：`f2 (f2 1) 1 2` は、実引数の根 `f2 1` の実引数を読み終えた所に着き、そこからの1歩は無い。
  `g 1` は、腕の値 `3 < 2` に `g` の枠の真上で着く。`lp 0` の走りには、積みに枠が2つあり、積んだ枠が
  2つで取り出した枠が0の状態がある。`add (pp 3)` と `add (pp 3)~` は、空の積みで走らせると 6 を持って
  空の積みへ戻り、`pp 3` の答え `3 3` は1歩 `argCat` で要素2つとして置かれる。枠 `frS` の `add a` は、
  1歩 `argSeqLast` で `!_` を持って空の積みへ戻る。`fst (m2 1)` の `m2 1` の答えと、`sc (pp 3)` の
  `pp 3` の答えが実引数の継ぎに戻った所からの1歩は無く、枠 `frS` の `add a 5` の a の並びが戻った所も
  同じ。
-/

namespace SignMath.Scope

/-! ## 機械 -/

/-- 位置の印。`eval` は `Eval` の規則がそのまま当たる所、`root` は実引数の根（`RootOk` の所）。 -/
inductive Place where
  | eval
  | root

/-- 呼び出しが本体に入れる時。`eval` では条件が無い。`root` では、口があり、実引数だけで全部の口が
埋まる（`RootOk.call` の、実引数の値の上の条件）。 -/
def Place.Admits {V : Type} : Place → Fn V → List (Option (Val V)) → Prop
  | .eval, _, _ => True
  | .root, fn, w => fn.n ≠ 0 ∧ coversGo fn.params w = true

/-- 位置の印が式に求める物。`eval` では何も求めず、`root` では `RootOk`。定理の前提にだけ出る。 -/
def PlaceOk {V : Type} (P : Prog V) {k : Nat} (fr : Frame V k) : Place → Expr V k → Prop
  | .eval, _ => True
  | .root, e => RootOk P fr e

/-- `seat` で置いた席の値の枠。 -/
def seatFrame {V : Type} {n : Nat} {ps : Params V 0 n} {w : List (Option (Val V))}
    {sfr : List (Val V × Src)} {r : List (Val V)} (hs : seat ps w = some (sfr, r)) : Frame V n :=
  ⟨sfr.map Prod.fst, seat_frame_length hs⟩

/-- 実引数の受け方。答えが並びの時の読み方を決める。
- `one`：値を1つ置く所。並びには規則が無い。
- `cat`：並びの要素を前から置く所（1歩 `argCat` の前提の下で）。
- `bare`：仮引数の名前。並びなら呼び出しの答えを `!_` にする所（1歩 `argSeqLast` の前提の下で）。 -/
inductive Recv where
  | one
  | cat
  | bare

/-- 実引数の受け方は根の形で決まる。仮引数の名前（`.var`）は `bare`、呼び出し（`.call`）と、それに
後置 `~` を付けた物は `cat`、ほか（`@` の呼び出しとそれに後置 `~` を付けた物も）は `one`。 -/
def Expr.recv {V : Type} {k : Nat} : Expr V k → Recv
  | .var _ => .bare
  | .call _ _ => .cat
  | .postTilde (.call _ _) => .cat
  | _ => .one

/-- 根が呼び出しの実引数の受け方は `cat`。 -/
theorem recv_callRoot {V : Type} {k : Nat} {e : Expr V k} (h : CallRoot e) : e.recv = .cat := by
  cases e with
  | call _ _ => rfl
  | _ => exact h.elim

/-- 根が呼び出しの実引数に後置 `~` を付けた物の受け方は `cat`。 -/
theorem recv_tilde_callRoot {V : Type} {k : Nat} {e : Expr V k} (h : CallRoot e) :
    (Expr.postTilde e).recv = .cat := by
  cases e with
  | call _ _ => rfl
  | _ => exact h.elim

/-- 後置 `~` で下ろせる並び。印 `eval` では、長さの約束を満たす2階以上の並び（`Eval.postTilde` の
前提）。印 `root` では、長さの約束を満たす並び。 -/
def Place.Lowers {V : Type} : Place → List (Val V) → Prop
  | .eval, xs => Val.Long (.seq xs) ∧ deepB xs = true
  | .root, xs => Val.Long (.seq xs)

/-- 継ぎ：式の途中で、戻ってくる答えを待つ所。
- `arg`：実引数の答え（`p` は呼び出しの所の印、`f` は呼ぶ関数、`w` は読み終えた値、`as` は残りの
  実引数、`c` はその実引数の受け方）
- `tilde`：後置 `~` の中の答え（`p` は後置 `~` の所の印）
- `callAt`：`@` の先の答え（`p` は `@` の所の印、`as` は実引数）
- `andR`：`&` の左の答え（`b` は右）
- `orR`：`|` の左の答え（`p` は `|` の所の印、`b` は右）
- `opL`：値の演算子の左の答え（`b` は右）
- `opR`：値の演算子の右の答え（`ra` は左の答え）
- `arm`：枝の条件の答え（`b` はその腕の値、`arms` は残りの腕、`d` は既定の行） -/
inductive Kont (V : Type) (k : Nat) where
  | arg (p : Place) (f : FnName) (w : List (Option (Val V))) (as : List (Expr V k)) (c : Recv)
  | tilde (p : Place)
  | callAt (p : Place) (as : List (Expr V k))
  | andR (b : Expr V k)
  | orR (p : Place) (b : Expr V k)
  | opL (op : Option (Val V) → Option (Val V) → Option (Val V)) (b : Expr V k)
  | opR (op : Option (Val V) → Option (Val V) → Option (Val V)) (ra : Option (Val V))
  | arm (b : Body V k) (arms : List (Expr V k × Body V k)) (d : Option (Expr V k))

/-- 積みの項目。`frame f fr` は呼び出しの枠で、呼ばれた側の席（`seat` で置いた枠）。`kont fr κ` は
継ぎ `κ` と、答えが戻った後に走りを続ける枠 `fr`。 -/
inductive Ent (V : Type) where
  | frame (f : FnName) {k : Nat} (fr : Frame V k)
  | kont {k : Nat} (fr : Frame V k) (κ : Kont V k)

/-- 機械の状態（積み `s` は頭が上）。
- `ev`：位置の印 `p` の所で、式 `e` を枠 `fr` の上で走らせる。
- `evB`：本体 `b` を枠 `fr` の上で走らせる。
- `args`：呼び出しの実引数を読む（`w` は読み終えた値、`as` は残りの実引数）。
- `ret`：答え `r` を持って戻る。枠を持たない。
- `resume`：取り出した継ぎ `κ` を、戻った答え `r` で、枠 `fr` の上で続ける。 -/
inductive St (V : Type) where
  | ev {k : Nat} (p : Place) (e : Expr V k) (fr : Frame V k) (s : List (Ent V))
  | evB {k : Nat} (b : Body V k) (fr : Frame V k) (s : List (Ent V))
  | args {k : Nat} (p : Place) (f : FnName) (w : List (Option (Val V))) (as : List (Expr V k))
      (fr : Frame V k) (s : List (Ent V))
  | ret (r : Option (Val V)) (s : List (Ent V))
  | resume {k : Nat} (κ : Kont V k) (r : Option (Val V)) (fr : Frame V k) (s : List (Ent V))

/-- 状態の積み。 -/
def St.stk {V : Type} : St V → List (Ent V)
  | .ev _ _ _ s => s
  | .evB _ _ s => s
  | .args _ _ _ _ _ s => s
  | .ret _ s => s
  | .resume _ _ _ s => s

/-- 1歩の積みの動き：積む項目、取り出す項目、変えない。 -/
inductive Move (V : Type) where
  | push (e : Ent V)
  | pop (e : Ent V)
  | stay

/-- 項目が呼び出しの枠なら 1、継ぎなら 0。 -/
def Ent.nFrame {V : Type} : Ent V → Nat
  | .frame _ _ => 1
  | .kont _ _ => 0

/-- 積んだ数。 -/
def Move.nPush {V : Type} : Move V → Nat
  | .push _ => 1
  | .pop _ => 0
  | .stay => 0

/-- 取り出した数。 -/
def Move.nPop {V : Type} : Move V → Nat
  | .push _ => 0
  | .pop _ => 1
  | .stay => 0

/-- 積んだ枠の数。 -/
def Move.nPushF {V : Type} : Move V → Nat
  | .push e => e.nFrame
  | .pop _ => 0
  | .stay => 0

/-- 取り出した枠の数。 -/
def Move.nPopF {V : Type} : Move V → Nat
  | .push _ => 0
  | .pop e => e.nFrame
  | .stay => 0

/-- 積みの中の、呼び出しの枠の項目の数。 -/
def frames {V : Type} : List (Ent V) → Nat
  | [] => 0
  | e :: l => e.nFrame + frames l

/-- 動きが積みに当たる形：上に1つ足す・上の1つを取る・変えない。 -/
def Move.Acts {V : Type} : Move V → List (Ent V) → List (Ent V) → Prop
  | .push e, l, l' => l' = e :: l
  | .pop e, l, l' => l = e :: l'
  | .stay, l, l' => l' = l

/-- 定義 N.1(a)：機械の1歩（32 本）。1歩は、上に1つ積む・上の1つを取り出す・積みを変えない、の
どれか1つ。積むのは、継ぎの要る所に入る8本と、呼び出しに入る `enter`（枠）。取り出すのは、答えを
持って戻る状態 `ret` からの `popKont`・`popFrame` だけ。席が置けない呼び出しを `!_` にする `short` と、
席の並びを最後の実引数に置いた呼び出しを `!_` にする `argSeqLast` は、印 `eval` にだけある。 -/
inductive Step {V : Type} (P : Prog V) : St V → Move V → St V → Prop
  | lit {k : Nat} {p : Place} {v : V} {fr : Frame V k} {s : List (Ent V)} :
      Step P (.ev p (.lit v) fr s) .stay (.ret (some (.atom v)) s)
  | var {k : Nat} {p : Place} {i : Fin k} {fr : Frame V k} {s : List (Ent V)} :
      Step P (.ev p (.var i) fr s) .stay (.ret (some (fr.get i)) s)
  | addrOf {k : Nat} {p : Place} {f : FnName} {fr : Frame V k} {s : List (Ent V)} :
      Step P (.ev p (.addrOf f) fr s) .stay (.ret (some (.addr f)) s)
  | call {k : Nat} {p : Place} {f : FnName} {as : List (Expr V k)} {fr : Frame V k}
      {s : List (Ent V)} :
      Step P (.ev p (.call f as) fr s) .stay (.args p f [] as fr s)
  | argIn {k : Nat} {p : Place} {f : FnName} {w : List (Option (Val V))} {a : Expr V k}
      {as : List (Expr V k)} {fr : Frame V k} {s : List (Ent V)} :
      Step P (.args p f w (a :: as) fr s) (.push (.kont fr (.arg p f w as a.recv)))
        (.ev .root a fr (.kont fr (.arg p f w as a.recv) :: s))
  | enter {k : Nat} {p : Place} {f : FnName} {w : List (Option (Val V))} {fr : Frame V k}
      {s : List (Ent V)} {sfr : List (Val V × Src)} :
      p.Admits (P f) w → (hs : seat (P f).params w = some (sfr, [])) →
      Step P (.args p f w [] fr s) (.push (.frame f (seatFrame hs)))
        (.evB (P f).body (seatFrame hs) (.frame f (seatFrame hs) :: s))
  | short {k : Nat} {f : FnName} {w : List (Option (Val V))} {fr : Frame V k} {s : List (Ent V)} :
      seat (P f).params w = none → Step P (.args .eval f w [] fr s) .stay (.ret none s)
  | atIn {k : Nat} {p : Place} {e : Expr V k} {as : List (Expr V k)} {fr : Frame V k}
      {s : List (Ent V)} :
      Step P (.ev p (.callAt e as) fr s) (.push (.kont fr (.callAt p as)))
        (.ev .eval e fr (.kont fr (.callAt p as) :: s))
  | andIn {k : Nat} {p : Place} {a b : Expr V k} {fr : Frame V k} {s : List (Ent V)} :
      Step P (.ev p (.and a b) fr s) (.push (.kont fr (.andR b)))
        (.ev .eval a fr (.kont fr (.andR b) :: s))
  | orIn {k : Nat} {p : Place} {a b : Expr V k} {fr : Frame V k} {s : List (Ent V)} :
      Step P (.ev p (.or a b) fr s) (.push (.kont fr (.orR p b)))
        (.ev p a fr (.kont fr (.orR p b) :: s))
  | opIn {k : Nat} {p : Place} {op : Option (Val V) → Option (Val V) → Option (Val V)}
      {a b : Expr V k} {fr : Frame V k} {s : List (Ent V)} :
      Step P (.ev p (.prim op a b) fr s) (.push (.kont fr (.opL op b)))
        (.ev .eval a fr (.kont fr (.opL op b) :: s))
  | bodyExpr {k : Nat} {e : Expr V k} {fr : Frame V k} {s : List (Ent V)} :
      Step P (.evB (.expr e) fr s) .stay (.ev .eval e fr s)
  | bodyProc {k : Nat} {rows : List (Expr V k)} {last : Expr V k} {fr : Frame V k}
      {s : List (Ent V)} :
      Step P (.evB (.proc rows last) fr s) .stay (.ev .eval (procExpr rows last) fr s)
  | armsNone {k : Nat} {fr : Frame V k} {s : List (Ent V)} :
      Step P (.evB (.cases [] none) fr s) .stay (.ret none s)
  | armsDflt {k : Nat} {e : Expr V k} {fr : Frame V k} {s : List (Ent V)} :
      Step P (.evB (.cases [] (some e)) fr s) .stay (.ev .eval e fr s)
  | condIn {k : Nat} {c : Expr V k} {b : Body V k} {arms : List (Expr V k × Body V k)}
      {d : Option (Expr V k)} {fr : Frame V k} {s : List (Ent V)} :
      Step P (.evB (.cases ((c, b) :: arms) d) fr s) (.push (.kont fr (.arm b arms d)))
        (.ev .eval c fr (.kont fr (.arm b arms d) :: s))
  | popKont {k : Nat} {fr : Frame V k} {κ : Kont V k} {r : Option (Val V)} {s : List (Ent V)} :
      Step P (.ret r (.kont fr κ :: s)) (.pop (.kont fr κ)) (.resume κ r fr s)
  | popFrame {f : FnName} {k : Nat} {fr : Frame V k} {r : Option (Val V)} {s : List (Ent V)} :
      Step P (.ret r (.frame f fr :: s)) (.pop (.frame f fr)) (.ret r s)
  | argOut {k : Nat} {p : Place} {f : FnName} {w : List (Option (Val V))} {as : List (Expr V k)}
      {c : Recv} {r : Option (Val V)} {fr : Frame V k} {s : List (Ent V)} :
      NotSeq r → Step P (.resume (.arg p f w as c) r fr s) .stay (.args p f (w ++ [r]) as fr s)
  /-- 受け方 `cat` の実引数の答えが並びで、呼ぶ関数が裸の口だけで、並びが長さの約束を満たす1階の並びなら、
  その要素を前から読み終えた値に置く。 -/
  | argCat {k : Nat} {p : Place} {f : FnName} {w : List (Option (Val V))} {as : List (Expr V k)}
      {xs : List (Val V)} {fr : Frame V k} {s : List (Ent V)} :
      (P f).params.allBareB = true → Val.Long (.seq xs) → deepB xs = false →
      Step P (.resume (.arg p f w as .cat) (some (.seq xs)) fr s) .stay
        (.args p f (w ++ xs.map some) as fr s)
  /-- 印 `eval` の呼び出しの最後の実引数（受け方 `bare`）の答えが、長さの約束を満たす並びで、呼ぶ関数が
  裸の口だけで、読み終えた値から `!_` を除いて数えた残りの口が2つ以上なら、`!_` を持って戻る。 -/
  | argSeqLast {k : Nat} {f : FnName} {w : List (Option (Val V))} {xs : List (Val V)}
      {fr : Frame V k} {s : List (Ent V)} :
      Val.Long (.seq xs) → (P f).params.allBareB = true → (dropVoid w).length + 2 ≤ (P f).n →
      Step P (.resume (.arg .eval f w [] .bare) (some (.seq xs)) fr s) .stay (.ret none s)
  /-- 後置 `~` は、継ぎ `tilde` を積んで、中の式をその所の印で走らせる。 -/
  | tildeIn {k : Nat} {p : Place} {e : Expr V k} {fr : Frame V k} {s : List (Ent V)} :
      Step P (.ev p (.postTilde e) fr s) (.push (.kont fr (.tilde p)))
        (.ev p e fr (.kont fr (.tilde p) :: s))
  /-- 後置 `~` の中の答えが、その所の印で下ろせる並びなら、1段下ろした並びを持って戻る。 -/
  | tildeOut {k : Nat} {p : Place} {xs : List (Val V)} {fr : Frame V k} {s : List (Ent V)} :
      p.Lowers xs → Step P (.resume (.tilde p) (some (.seq xs)) fr s) .stay
        (.ret (some (.seq (lower1 xs))) s)
  | atOut {k : Nat} {p : Place} {f : FnName} {as : List (Expr V k)} {fr : Frame V k}
      {s : List (Ent V)} :
      Step P (.resume (.callAt p as) (some (.addr f)) fr s) .stay (.ev p (.call f as) fr s)
  | andVoid {k : Nat} {b : Expr V k} {fr : Frame V k} {s : List (Ent V)} :
      Step P (.resume (.andR b) none fr s) .stay (.ret none s)
  | andVal {k : Nat} {b : Expr V k} {x : Val V} {fr : Frame V k} {s : List (Ent V)} :
      Step P (.resume (.andR b) (some x) fr s) .stay (.ev .eval b fr s)
  | orVal {k : Nat} {p : Place} {b : Expr V k} {x : Val V} {fr : Frame V k} {s : List (Ent V)} :
      Step P (.resume (.orR p b) (some x) fr s) .stay (.ret (some x) s)
  | orVoid {k : Nat} {p : Place} {b : Expr V k} {fr : Frame V k} {s : List (Ent V)} :
      Step P (.resume (.orR p b) none fr s) .stay (.ev p b fr s)
  | opMid {k : Nat} {op : Option (Val V) → Option (Val V) → Option (Val V)} {b : Expr V k}
      {ra : Option (Val V)} {fr : Frame V k} {s : List (Ent V)} :
      Step P (.resume (.opL op b) ra fr s) (.push (.kont fr (.opR op ra)))
        (.ev .eval b fr (.kont fr (.opR op ra) :: s))
  | opOut {k : Nat} {op : Option (Val V) → Option (Val V) → Option (Val V)}
      {ra rb : Option (Val V)} {fr : Frame V k} {s : List (Ent V)} :
      Step P (.resume (.opR op ra) rb fr s) .stay (.ret (op ra rb) s)
  | condVoid {k : Nat} {b : Body V k} {arms : List (Expr V k × Body V k)} {d : Option (Expr V k)}
      {fr : Frame V k} {s : List (Ent V)} :
      Step P (.resume (.arm b arms d) none fr s) .stay (.evB (.cases arms d) fr s)
  | condVal {k : Nat} {b : Body V k} {arms : List (Expr V k × Body V k)} {d : Option (Expr V k)}
      {x : Val V} {fr : Frame V k} {s : List (Ent V)} :
      Step P (.resume (.arm b arms d) (some x) fr s) .stay (.evB b fr s)

/-- 走り。添字は、積んだ数・取り出した数・そのうち積んだ枠の数・取り出した枠の数。 -/
inductive Run {V : Type} (P : Prog V) : St V → St V → Nat → Nat → Nat → Nat → Prop
  | refl (st : St V) : Run P st st 0 0 0 0
  | step {st st' st'' : St V} {m : Move V} {a b af bf : Nat} :
      Step P st m st' → Run P st' st'' a b af bf →
        Run P st st'' (m.nPush + a) (m.nPop + b) (m.nPushF + af) (m.nPopF + bf)

/-- 積み `l` は `s` の上にある（`s` を尾に持つ）。 -/
def Over {V : Type} (s l : List (Ent V)) : Prop := ∃ t, l = t ++ s

/-- `s` の上の走り：途中のどの状態の積みも `s` の上にある。 -/
inductive RunOn {V : Type} (P : Prog V) (s : List (Ent V)) :
    St V → St V → Nat → Nat → Nat → Nat → Prop
  | refl {st : St V} : Over s st.stk → RunOn P s st st 0 0 0 0
  | step {st st' st'' : St V} {m : Move V} {a b af bf : Nat} :
      Over s st.stk → Step P st m st' → RunOn P s st' st'' a b af bf →
        RunOn P s st st'' (m.nPush + a) (m.nPop + b) (m.nPushF + af) (m.nPopF + bf)

/-- 枝の選びの道：本体 `b` から本体 `b'` へ、条件を前から読んで進む。条件が `!_` なら残りの腕の
ブロックへ、値ならその腕の値へ進む。道の長さは 0 でもよい（`here`）。 -/
inductive PickPath {V : Type} (P : Prog V) {k : Nat} (fr : Frame V k) : Body V k → Body V k → Prop
  | here (b : Body V k) : PickPath P fr b b
  | skip {c : Expr V k} {b b' : Body V k} {arms : List (Expr V k × Body V k)}
      {d : Option (Expr V k)} :
      Eval P fr c none → PickPath P fr (.cases arms d) b' →
        PickPath P fr (.cases ((c, b) :: arms) d) b'
  | pick {c : Expr V k} {b b' : Body V k} {arms : List (Expr V k × Body V k)}
      {d : Option (Expr V k)} {x : Val V} :
      Eval P fr c (some x) → PickPath P fr b b' → PickPath P fr (.cases ((c, b) :: arms) d) b'

/-- 枝の無い着き先：1行、手続き、腕が無く既定の行だけのブロック、腕も既定の行も無いブロック。 -/
inductive Body.NoArms {V : Type} {k : Nat} : Body V k → Prop
  | expr (e : Expr V k) : Body.NoArms (.expr e)
  | proc (rows : List (Expr V k)) (last : Expr V k) : Body.NoArms (.proc rows last)
  | dflt (e : Expr V k) : Body.NoArms (.cases [] (some e))
  | noDflt : Body.NoArms (.cases [] none)

/-- 積みでいちばん近い呼び出しの枠の席。積みに呼び出しの枠が無ければ始めの枠 `base`。 -/
def nearFrame {V : Type} (base : Σ k, Frame V k) : List (Ent V) → Σ k, Frame V k
  | [] => base
  | .frame _ fr :: _ => ⟨_, fr⟩
  | .kont _ _ :: l => nearFrame base l

/-- 積みの各継ぎの枠は、その継ぎの下でいちばん近い呼び出しの枠の席（その下に呼び出しの枠が無ければ
始めの枠 `base`）。 -/
def KontFrames {V : Type} (base : Σ k, Frame V k) : List (Ent V) → Prop
  | [] => True
  | .frame _ _ :: l => KontFrames base l
  | .kont fr _ :: l => (⟨_, fr⟩ : Σ k, Frame V k) = nearFrame base l ∧ KontFrames base l

/-- 走っている枠の不変：状態の枠は、積みでいちばん近い呼び出しの枠の席で、積みの各継ぎの枠も
その継ぎの下でいちばん近い呼び出しの枠の席。どちらも、呼び出しの枠が無ければ始めの枠 `base`。
答えを持って戻る状態 `ret` は枠を持たず、継ぎの側だけを言う。 -/
def St.FrameInv {V : Type} (base : Σ k, Frame V k) : St V → Prop
  | .ev _ _ fr s => (⟨_, fr⟩ : Σ k, Frame V k) = nearFrame base s ∧ KontFrames base s
  | .evB _ fr s => (⟨_, fr⟩ : Σ k, Frame V k) = nearFrame base s ∧ KontFrames base s
  | .args _ _ _ _ fr s => (⟨_, fr⟩ : Σ k, Frame V k) = nearFrame base s ∧ KontFrames base s
  | .ret _ s => KontFrames base s
  | .resume _ _ fr s => (⟨_, fr⟩ : Σ k, Frame V k) = nearFrame base s ∧ KontFrames base s

/-! ## 定義 N.1(a) 1歩の作りを写した補題 -/

section
variable {V : Type} {P : Prog V}

/-- 定義 N.1(a)：1歩の積みの変わり方は、その1歩の動きのとおり。上に1つ積むか、上の1つを取り出すか、
変えないか。 -/
theorem step_stack {st st' : St V} {m : Move V} (h : Step P st m st') : m.Acts st.stk st'.stk := by
  cases h <;> exact rfl

/-- 定義 N.1(a)：取り出す1歩は、答えを持って戻る状態からだけで、取り出すのは上の1つ。 -/
theorem pop_only_ret {st st' : St V} {e : Ent V} (h : Step P st (.pop e) st') :
    ∃ r, st = .ret r (e :: st'.stk) := by
  cases h <;> exact ⟨_, rfl⟩

/-- 定義 N.1(a)：空の積みの上で答えを持つ状態からは、どの1歩も無い。 -/
theorem no_step_ret_nil (r : Option (Val V)) (m : Move V) (st' : St V) :
    ¬ Step P (.ret r []) m st' := by
  intro h
  cases h

/-- 定義 N.1(a)：枠を積むのは、実引数を読み終えて呼び出しに入る1歩だけ。 -/
theorem frame_push_enters {st st' : St V} {f : FnName} {k' : Nat} {fr' : Frame V k'}
    (h : Step P st (.push (.frame f fr')) st') :
    ∃ (p : Place) (w : List (Option (Val V))) (k : Nat) (fr : Frame V k),
      st = .args p f w [] fr st.stk := by
  cases h
  exact ⟨_, _, _, _, rfl⟩

/-- 定義 N.1(a)：枠を取り出す1歩は、答えを変えずに、呼ぶ側の積みの上へ渡す。 -/
theorem frame_pop_keeps {st st' : St V} {f : FnName} {k' : Nat} {fr' : Frame V k'}
    (h : Step P st (.pop (.frame f fr')) st') :
    ∃ r, st = .ret r (.frame f fr' :: st'.stk) ∧ st' = .ret r st'.stk := by
  cases h
  exact ⟨_, rfl, rfl⟩

/-- 定義 N.1(a)：継ぎを取り出す1歩は、答えを変えずに、その継ぎを続ける状態に入る。 -/
theorem kont_pop_resumes {st st' : St V} {k' : Nat} {fr' : Frame V k'} {κ : Kont V k'}
    (h : Step P st (.pop (.kont fr' κ)) st') :
    ∃ r, st = .ret r (.kont fr' κ :: st'.stk) ∧ st' = .resume κ r fr' st'.stk := by
  cases h
  exact ⟨_, rfl, rfl⟩

/-! ## N.1(b) 作りの写し：2つの数え -/

/-- 定理 N.1(b)：どの走りでも、積みの長さの差は、積んだ数と取り出した数の差。 -/
theorem run_length {st st' : St V} {a b af bf : Nat} (h : Run P st st' a b af bf) :
    st'.stk.length + b = st.stk.length + a := by
  induction h with
  | refl _ => rfl
  | @step st₀ st₁ st₂ m a' b' af' bf' hs _ ih =>
    have hm := step_stack hs
    cases m with
    | push e =>
      change st₁.stk = e :: st₀.stk at hm
      show st₂.stk.length + (0 + b') = st₀.stk.length + (1 + a')
      rw [hm, List.length_cons] at ih
      rw [Nat.zero_add, ih, Nat.add_assoc]
    | pop e =>
      change st₀.stk = e :: st₁.stk at hm
      show st₂.stk.length + (1 + b') = st₀.stk.length + (0 + a')
      rw [hm, List.length_cons, Nat.zero_add, Nat.add_right_comm _ 1 a', ← ih, Nat.add_comm 1 b',
        ← Nat.add_assoc]
    | stay =>
      change st₁.stk = st₀.stk at hm
      show st₂.stk.length + (0 + b') = st₀.stk.length + (0 + a')
      rw [hm] at ih
      rw [Nat.zero_add, Nat.zero_add, ih]

/-- 定理 N.1(b)：どの走りでも、積みの中の枠の数の差は、積んだ枠の数と取り出した枠の数の差。 -/
theorem run_frames {st st' : St V} {a b af bf : Nat} (h : Run P st st' a b af bf) :
    frames st'.stk + bf = frames st.stk + af := by
  induction h with
  | refl _ => rfl
  | @step st₀ st₁ st₂ m a' b' af' bf' hs _ ih =>
    have hm := step_stack hs
    cases m with
    | push e =>
      change st₁.stk = e :: st₀.stk at hm
      rw [hm] at ih
      show frames st₂.stk + (0 + bf') = frames st₀.stk + (e.nFrame + af')
      rw [Nat.zero_add, ih]
      show e.nFrame + frames st₀.stk + af' = frames st₀.stk + (e.nFrame + af')
      rw [Nat.add_comm e.nFrame, Nat.add_assoc]
    | pop e =>
      change st₀.stk = e :: st₁.stk at hm
      show frames st₂.stk + (e.nFrame + bf') = frames st₀.stk + (0 + af')
      rw [hm, Nat.zero_add]
      show frames st₂.stk + (e.nFrame + bf') = e.nFrame + frames st₁.stk + af'
      rw [Nat.add_assoc, ← ih, Nat.add_left_comm]
    | stay =>
      change st₁.stk = st₀.stk at hm
      show frames st₂.stk + (0 + bf') = frames st₀.stk + (0 + af')
      rw [hm] at ih
      rw [Nat.zero_add, Nat.zero_add, ih]

/-- 定理 N.1(b)：空の積みから始めたどの走りでも、取り出した数は積んだ数を超えない。 -/
theorem run_pop_le {st st' : St V} {a b af bf : Nat} (h : Run P st st' a b af bf)
    (h0 : st.stk = []) : b ≤ a := by
  have hl := run_length h
  rw [h0] at hl
  exact Nat.le.intro ((Nat.add_comm b _).trans (hl.trans (Nat.zero_add a)))

/-- 定理 N.1(b)：空の積みから始めたどの走りでも、取り出した枠の数は積んだ枠の数を超えない。 -/
theorem run_popF_le {st st' : St V} {a b af bf : Nat} (h : Run P st st' a b af bf)
    (h0 : st.stk = []) : bf ≤ af := by
  have hl := run_frames h
  rw [h0] at hl
  exact Nat.le.intro ((Nat.add_comm bf _).trans (hl.trans (Nat.zero_add af)))

/-! ## 走りの道具 -/

/-- 積みは自分の上にある。 -/
theorem over_self (s : List (Ent V)) : Over s s := ⟨[], rfl⟩

/-- `s` の上の積みに1つ積んでも、`s` の上にある。 -/
theorem over_cons {s l : List (Ent V)} (e : Ent V) (h : Over s l) : Over s (e :: l) := by
  obtain ⟨t, ht⟩ := h
  exact ⟨e :: t, by rw [ht]; rfl⟩

/-- `e :: s` の上の積みは、`s` の上にある。 -/
theorem over_weaken {e : Ent V} {s l : List (Ent V)} (h : Over (e :: s) l) : Over s l := by
  obtain ⟨t, ht⟩ := h
  exact ⟨t ++ [e], by rw [ht, List.append_assoc]; rfl⟩

/-- `s` の上の走りは、同じ数えの走り。 -/
theorem RunOn.toRun {s : List (Ent V)} {st st' : St V} {a b af bf : Nat}
    (h : RunOn P s st st' a b af bf) : Run P st st' a b af bf := by
  induction h with
  | refl _ => exact Run.refl _
  | step _ hs _ ih => exact Run.step hs ih

/-- `s` の上の走りの始めの積みは、`s` の上にある。 -/
theorem RunOn.start_over {s : List (Ent V)} {st st' : St V} {a b af bf : Nat}
    (h : RunOn P s st st' a b af bf) : Over s st.stk := by
  cases h with
  | refl ho => exact ho
  | step ho _ _ => exact ho

/-- `s` の上の走りの終わりの積みは、`s` の上にある。 -/
theorem RunOn.end_over {s : List (Ent V)} {st st' : St V} {a b af bf : Nat}
    (h : RunOn P s st st' a b af bf) : Over s st'.stk := by
  induction h with
  | refl ho => exact ho
  | step _ _ _ ih => exact ih

/-- 積み `e :: s` の上の走りは、`s` の上の走り。 -/
theorem RunOn.weaken {e : Ent V} {s : List (Ent V)} {st st' : St V} {a b af bf : Nat}
    (h : RunOn P (e :: s) st st' a b af bf) : RunOn P s st st' a b af bf := by
  induction h with
  | refl ho => exact RunOn.refl (over_weaken ho)
  | step ho hs _ ih => exact RunOn.step (over_weaken ho) hs ih

/-- 数えの添字を、等しい数に置き替える。 -/
theorem RunOn.cast {s : List (Ent V)} {st st' : St V} {a b af bf a' b' af' bf' : Nat}
    (h : RunOn P s st st' a b af bf) (ha : a = a') (hb : b = b') (haf : af = af') (hbf : bf = bf') :
    RunOn P s st st' a' b' af' bf' := by
  subst ha hb haf hbf
  exact h

/-- `s` の上の2つの走りを繋いだ物は、`s` の上の走り。数えは足し合わせ。 -/
theorem RunOn.trans {s : List (Ent V)} {st₁ st₂ st₃ : St V} {a b af bf a' b' af' bf' : Nat}
    (h₁ : RunOn P s st₁ st₂ a b af bf) (h₂ : RunOn P s st₂ st₃ a' b' af' bf') :
    RunOn P s st₁ st₃ (a + a') (b + b') (af + af') (bf + bf') := by
  induction h₁ with
  | refl _ =>
    rw [Nat.zero_add, Nat.zero_add, Nat.zero_add, Nat.zero_add]
    exact h₂
  | step ho hs _ ih =>
    rw [Nat.add_assoc, Nat.add_assoc, Nat.add_assoc, Nat.add_assoc]
    exact RunOn.step ho hs (ih h₂)

/-- 2つの走りを繋いだ物は走り。数えは足し合わせ。 -/
theorem Run.trans {st₁ st₂ st₃ : St V} {a b af bf a' b' af' bf' : Nat}
    (h₁ : Run P st₁ st₂ a b af bf) (h₂ : Run P st₂ st₃ a' b' af' bf') :
    Run P st₁ st₃ (a + a') (b + b') (af + af') (bf + bf') := by
  induction h₁ with
  | refl _ =>
    rw [Nat.zero_add, Nat.zero_add, Nat.zero_add, Nat.zero_add]
    exact h₂
  | step hs _ ih =>
    rw [Nat.add_assoc, Nat.add_assoc, Nat.add_assoc, Nat.add_assoc]
    exact Run.step hs (ih h₂)

/-- 積みを変えない1歩は、`s` の上の、数えの全部が 0 の走り。 -/
theorem RunOn.stay1 {s : List (Ent V)} {st st' : St V} (h0 : Over s st.stk)
    (h : Step P st .stay st') (h1 : Over s st'.stk) : RunOn P s st st' 0 0 0 0 :=
  RunOn.step h0 h (RunOn.refl h1)

/-- 継ぎを積む1歩は、`s` の上の、積んだ数が 1 の走り。 -/
theorem RunOn.pushK1 {s : List (Ent V)} {st st' : St V} {k : Nat} {fr : Frame V k} {κ : Kont V k}
    (h0 : Over s st.stk) (h : Step P st (.push (.kont fr κ)) st') (h1 : Over s st'.stk) :
    RunOn P s st st' 1 0 0 0 :=
  RunOn.step h0 h (RunOn.refl h1)

/-- 枠を積む1歩は、`s` の上の、積んだ数も積んだ枠の数も 1 の走り。 -/
theorem RunOn.pushF1 {s : List (Ent V)} {st st' : St V} {f : FnName} {k : Nat} {fr : Frame V k}
    (h0 : Over s st.stk) (h : Step P st (.push (.frame f fr)) st') (h1 : Over s st'.stk) :
    RunOn P s st st' 1 0 1 0 :=
  RunOn.step h0 h (RunOn.refl h1)

/-- 継ぎを取り出す1歩は、`s` の上の、取り出した数が 1 の走り。 -/
theorem RunOn.popK1 {s : List (Ent V)} {st st' : St V} {k : Nat} {fr : Frame V k} {κ : Kont V k}
    (h0 : Over s st.stk) (h : Step P st (.pop (.kont fr κ)) st') (h1 : Over s st'.stk) :
    RunOn P s st st' 0 1 0 0 :=
  RunOn.step h0 h (RunOn.refl h1)

/-- 枠を取り出す1歩は、`s` の上の、取り出した数も取り出した枠の数も 1 の走り。 -/
theorem RunOn.popF1 {s : List (Ent V)} {st st' : St V} {f : FnName} {k : Nat} {fr : Frame V k}
    (h0 : Over s st.stk) (h : Step P st (.pop (.frame f fr)) st') (h1 : Over s st'.stk) :
    RunOn P s st st' 0 1 0 1 :=
  RunOn.step h0 h (RunOn.refl h1)

/-- 歩まない走りは、数えの釣り合った `s` の上の走り。 -/
theorem bal_refl {s : List (Ent V)} {st : St V} (h : Over s st.stk) :
    ∃ n nf, RunOn P s st st n n nf nf :=
  ⟨0, 0, RunOn.refl h⟩

/-- 数えの釣り合った `s` の上の2つの走りを繋いだ物も、数えが釣り合う。 -/
theorem bal_trans {s : List (Ent V)} {st₁ st₂ st₃ : St V}
    (h₁ : ∃ n nf, RunOn P s st₁ st₂ n n nf nf) (h₂ : ∃ n nf, RunOn P s st₂ st₃ n n nf nf) :
    ∃ n nf, RunOn P s st₁ st₃ n n nf nf := by
  obtain ⟨n, nf, h₁⟩ := h₁
  obtain ⟨n', nf', h₂⟩ := h₂
  exact ⟨n + n', nf + nf', h₁.trans h₂⟩

/-- 積みを変えない1歩の後ろに数えの釣り合った走りを繋いでも、数えが釣り合う。 -/
theorem bal_stay {s : List (Ent V)} {st st' st'' : St V} (h0 : Over s st.stk)
    (h : Step P st .stay st') (h₂ : ∃ n nf, RunOn P s st' st'' n n nf nf) :
    ∃ n nf, RunOn P s st st'' n n nf nf := by
  obtain ⟨n, nf, h₂⟩ := h₂
  exact ⟨n, nf, (RunOn.step h0 h h₂).cast (Nat.zero_add n) (Nat.zero_add n) (Nat.zero_add nf)
    (Nat.zero_add nf)⟩

/-- 継ぎを1つ積む1歩の後ろに、その継ぎの上で数えの釣り合った、答えを持ってその継ぎの上へ戻る走りを
繋ぎ、継ぎを取り出すと、`s` の上の数えの釣り合った走りで、その継ぎを続ける状態に着く。 -/
theorem bal_kont {s : List (Ent V)} {st₀ st₁ : St V} {k : Nat} {fr : Frame V k} {κ : Kont V k}
    {r : Option (Val V)} (h0 : Over s st₀.stk) (hpush : Step P st₀ (.push (.kont fr κ)) st₁)
    (h : ∃ n nf, RunOn P (.kont fr κ :: s) st₁ (.ret r (.kont fr κ :: s)) n n nf nf) :
    ∃ n nf, RunOn P s st₀ (.resume κ r fr s) n n nf nf := by
  obtain ⟨n, nf, h⟩ := h
  have h1 := RunOn.pushK1 h0 hpush (over_weaken h.start_over)
  have h3 : RunOn P s (.ret r (.kont fr κ :: s)) (.resume κ r fr s) 0 1 0 0 :=
    RunOn.popK1 (over_cons _ (over_self s)) Step.popKont (over_self s)
  exact ⟨n + 1, nf, ((h1.trans h.weaken).trans h3).cast (by rw [Nat.add_zero, Nat.add_comm])
    (by rw [Nat.zero_add]) (by rw [Nat.add_zero, Nat.zero_add]) (by rw [Nat.add_zero, Nat.zero_add])⟩

/-- 枠を1つ積む1歩の後ろに、その枠の上で数えの釣り合った、答えを持ってその枠の上へ戻る走りを繋ぎ、
枠を取り出すと、`s` の上の数えの釣り合った走りで、答えを持って `s` へ戻る。 -/
theorem bal_frame {s : List (Ent V)} {st₀ st₁ : St V} {f : FnName} {k : Nat} {fr : Frame V k}
    {r : Option (Val V)} (h0 : Over s st₀.stk) (hpush : Step P st₀ (.push (.frame f fr)) st₁)
    (h : ∃ n nf, RunOn P (.frame f fr :: s) st₁ (.ret r (.frame f fr :: s)) n n nf nf) :
    ∃ n nf, RunOn P s st₀ (.ret r s) n n nf nf := by
  obtain ⟨n, nf, h⟩ := h
  have h1 := RunOn.pushF1 h0 hpush (over_weaken h.start_over)
  have h3 : RunOn P s (.ret r (.frame f fr :: s)) (.ret r s) 0 1 0 1 :=
    RunOn.popF1 (over_cons _ (over_self s)) Step.popFrame (over_self s)
  exact ⟨n + 1, nf + 1, ((h1.trans h.weaken).trans h3).cast (by rw [Nat.add_zero, Nat.add_comm])
    (by rw [Nat.zero_add]) (by rw [Nat.add_zero, Nat.add_comm]) (by rw [Nat.zero_add])⟩

/-- 定理 N.1(b)：積みが `s` の状態から、答えを持って `s` へ戻る走りは、全部の数えでも枠だけの
数えでも、積んだ数と取り出した数が等しい。 -/
theorem bal_of_ret {s : List (Ent V)} {st : St V} {r : Option (Val V)} {c d cf df : Nat}
    (h : Run P st (.ret r s) c d cf df) (hs : st.stk = s) : d = c ∧ df = cf := by
  have hl : s.length + d = s.length + c := by
    have h' := run_length h
    rw [hs] at h'
    exact h'
  have hf : frames s + df = frames s + cf := by
    have h' := run_frames h
    rw [hs] at h'
    exact h'
  exact ⟨Nat.add_left_cancel hl, Nat.add_left_cancel hf⟩

/-! ## 作り：呼ぶ側の積みを取り出すのは、そこへ戻った後だけ -/

/-- 定理 N.1(b)：積み `s` の上から始めたどの走りも、`s` の上に居続けるか、`s` の項目を初めて取り出す
1歩の手前で、答えを持って `s` へ戻る状態 `ret r s` を通る。そこまでは `s` の上の走りで、その次の1歩が
`s` の頭を取り出す。 -/
theorem run_over_or_ret {s : List (Ent V)} {st st' : St V} {a b af bf : Nat}
    (h : Run P st st' a b af bf) : Over s st.stk →
      RunOn P s st st' a b af bf ∨
        ∃ (r : Option (Val V)) (e : Ent V) (st₁ : St V),
          (∃ c d cf df, RunOn P s st (.ret r s) c d cf df) ∧ Step P (.ret r s) (.pop e) st₁ ∧
            ∃ c d cf df, Run P st₁ st' c d cf df := by
  induction h with
  | refl _ => exact fun ho => Or.inl (RunOn.refl ho)
  | @step st₀ st₁ st₂ m a' b' af' bf' hs hr ih =>
    intro ho
    have keep : Over s st₁.stk →
        RunOn P s st₀ st₂ (m.nPush + a') (m.nPop + b') (m.nPushF + af') (m.nPopF + bf') ∨
          ∃ (r : Option (Val V)) (e : Ent V) (st₃ : St V),
            (∃ c d cf df, RunOn P s st₀ (.ret r s) c d cf df) ∧ Step P (.ret r s) (.pop e) st₃ ∧
              ∃ c d cf df, Run P st₃ st₂ c d cf df := by
      intro h1
      rcases ih h1 with h2 | ⟨r, e, st₃, ⟨_, _, _, _, h2⟩, h3, h4⟩
      · exact Or.inl (RunOn.step ho hs h2)
      · exact Or.inr ⟨r, e, st₃, ⟨_, _, _, _, RunOn.step ho hs h2⟩, h3, h4⟩
    have hm := step_stack hs
    cases m with
    | push e =>
      change st₁.stk = e :: st₀.stk at hm
      exact keep (by rw [hm]; exact over_cons e ho)
    | stay =>
      change st₁.stk = st₀.stk at hm
      exact keep (by rw [hm]; exact ho)
    | pop e =>
      change st₀.stk = e :: st₁.stk at hm
      obtain ⟨t, ht⟩ := ho
      cases t with
      | nil =>
        obtain ⟨r, hr0⟩ := pop_only_ret hs
        have hs' : e :: st₁.stk = s := hm.symm.trans ht
        subst hr0
        have hs2 : Step P (.ret r s) (.pop e) st₁ := by
          rw [← hs']
          exact hs
        refine Or.inr ⟨r, e, st₁, ⟨0, 0, 0, 0, ?_⟩, hs2, ⟨_, _, _, _, hr⟩⟩
        rw [hs']
        exact RunOn.refl (over_self s)
      | cons e' t' =>
        have h2 : e :: st₁.stk = e' :: (t' ++ s) := hm.symm.trans ht
        exact keep ⟨t', (List.cons.inj h2).2⟩

/-- 積み `s` は、`s` の上に1つ積んだ積みの上には無い。 -/
theorem not_over_cons (e : Ent V) (s : List (Ent V)) : ¬ Over (e :: s) s := by
  intro h
  obtain ⟨t, ht⟩ := h
  have hl : s.length = t.length + (s.length + 1) := by
    have h' := congrArg List.length ht
    rw [List.length_append, List.length_cons] at h'
    exact h'
  have hle : s.length + 1 ≤ t.length + (s.length + 1) := Nat.le_add_left _ _
  rw [← hl] at hle
  exact Nat.not_succ_le_self _ hle

/-- 定理 N.1(b)：`s` の上の走りが、答えを持って `s` へ戻る状態 `ret r s` を通れば、そこが走りの
終わり。そこからの1歩は `s` の頭を取り出し、`s` の上を出る。 -/
theorem runOn_ret_last {s : List (Ent V)} {r : Option (Val V)} {st' : St V} {a b af bf : Nat}
    (h : RunOn P s (.ret r s) st' a b af bf) : st' = .ret r s := by
  cases h with
  | refl _ => rfl
  | step _ hs hr =>
    exfalso
    cases hs with
    | popKont => exact not_over_cons _ _ hr.start_over
    | popFrame => exact not_over_cons _ _ hr.start_over

/-! ## 呼び出しごと：走っている枠 -/

/-- 1歩は、走っている枠の不変を保つ。 -/
theorem step_frameInv {base : Σ k, Frame V k} {st st' : St V} {m : Move V}
    (h : Step P st m st') (hi : st.FrameInv base) : st'.FrameInv base := by
  cases h <;> first
    | exact hi
    | exact hi.2
    | exact ⟨hi.1, hi.1, hi.2⟩
    | exact ⟨rfl, hi.2⟩

/-- 走りは、走っている枠の不変を保つ。 -/
theorem run_frameInv {base : Σ k, Frame V k} {st st' : St V} {a b af bf : Nat}
    (h : Run P st st' a b af bf) : st.FrameInv base → st'.FrameInv base := by
  induction h with
  | refl _ => exact id
  | step hs _ ih => exact fun hi => ih (step_frameInv hs hi)

/-- 空の積みで式を走らせ始める状態では、その枠を始めの枠にして、不変が成り立つ。 -/
theorem start_frameInv {k : Nat} (p : Place) (e : Expr V k) (fr : Frame V k) :
    (St.ev p e fr []).FrameInv ⟨k, fr⟩ :=
  ⟨rfl, trivial⟩

/-- 空の積みで式を走らせ始めた走りの、どの状態でも、走っている枠は積みでいちばん近い呼び出しの枠の
席で、積みの各継ぎの枠もその継ぎの下でいちばん近い呼び出しの枠の席。どちらも、呼び出しの枠が無ければ
始めの枠。 -/
theorem run_frameInv_start {k : Nat} {p : Place} {e : Expr V k} {fr : Frame V k} {st : St V}
    {a b af bf : Nat} (h : Run P (.ev p e fr []) st a b af bf) : st.FrameInv ⟨k, fr⟩ :=
  run_frameInv h (start_frameInv p e fr)

/-! ## 実引数の根の道具 -/

private theorem aux_map_none {α β : Type} {f : α → β} {x : Option α} (h : x.map f = none) :
    x = none := by
  cases x with
  | none => rfl
  | some _ => cases h

/-- 実引数だけで全部の口が埋まれば、`seatGo` は席を置ける。 -/
theorem seatGo_ne_none_of_covers :
    ∀ {k n : Nat} (ps : Params V k n) (prev : List (Val V)) (h : prev.length = k)
      (w : List (Option (Val V))), coversGo ps w = true → seatGo ps prev h w ≠ none
  | _, _, .nil, _, _, _, _ => by
    intro hs
    simp only [seatGo] at hs
    cases hs
  | _, _, .bare rest, prev, h, w, hc => by
    intro hs
    cases hsv : skipVoid w with
    | none =>
      simp only [coversGo, hsv] at hc
      cases hc
    | some q =>
      obtain ⟨v, w'⟩ := q
      simp only [coversGo, hsv] at hc
      simp only [seatGo, hsv] at hs
      exact seatGo_ne_none_of_covers rest _ _ w' hc (aux_map_none hs)
  | _, _, .dflt d rest, prev, h, w, hc => by
    intro hs
    cases w with
    | nil =>
      simp only [coversGo] at hc
      cases hc
    | cons a w' =>
      simp only [coversGo] at hc
      cases a with
      | none =>
        simp only [seatGo] at hs
        exact seatGo_ne_none_of_covers rest _ _ w' hc (aux_map_none hs)
      | some v =>
        simp only [seatGo] at hs
        exact seatGo_ne_none_of_covers rest _ _ w' hc (aux_map_none hs)

/-- 口があり、実引数だけで全部の口が埋まれば、席は置ける。 -/
theorem seat_ne_none_of_covers {n : Nat} {ps : Params V 0 n} {w : List (Option (Val V))}
    (hn : n ≠ 0) (hc : coversGo ps w = true) : seat ps w ≠ none := by
  cases w with
  | nil =>
    cases ps with
    | nil => exact absurd rfl hn
    | bare rest =>
      simp only [coversGo, skipVoid] at hc
      cases hc
    | dflt d rest =>
      simp only [coversGo] at hc
      cases hc
  | cons a w => exact seatGo_ne_none_of_covers ps [] rfl (a :: w) hc

/-- 位置の印が呼び出しに求める物を満たせば、実引数の値は、その印で本体に入る時の条件を満たす。 -/
theorem admits_of_placeOk {k : Nat} {fr : Frame V k} {p : Place} {f : FnName}
    {as : List (Expr V k)} {w : List (Option (Val V))} (ha : EvalArgs P f fr as w)
    (h : PlaceOk P fr p (.call f as)) : p.Admits (P f) w := by
  cases p with
  | eval => trivial
  | root =>
    change RootOk P fr _ at h
    cases h with
    | call ha' hn hc =>
      have hw := evalArgs_det ha _ ha'
      subst hw
      exact ⟨hn, hc⟩

/-- 位置の印が `|` に求める物を満たせば、左の辺にも満たす。 -/
theorem placeOk_orL {k : Nat} {fr : Frame V k} {p : Place} {a b : Expr V k}
    (h : PlaceOk P fr p (.or a b)) : PlaceOk P fr p a := by
  cases p with
  | eval => trivial
  | root =>
    change RootOk P fr _ at h
    change RootOk P fr _
    cases h with
    | orS _ ha => exact ha
    | orN _ ha _ => exact ha

/-- 位置の印が `|` に求める物を満たし、左が `!_` なら、右の辺にも満たす。 -/
theorem placeOk_orR {k : Nat} {fr : Frame V k} {p : Place} {a b : Expr V k}
    (ha : Eval P fr a none) (h : PlaceOk P fr p (.or a b)) : PlaceOk P fr p b := by
  cases p with
  | eval => trivial
  | root =>
    change RootOk P fr _ at h
    change RootOk P fr _
    cases h with
    | orS ha' _ => cases eval_det ha _ ha'
    | orN _ _ hb => exact hb

/-- 位置の印が `@` に求める物を満たし、先が番地 `$f` なら、`f` の呼び出しにも満たす。 -/
theorem placeOk_callAt {k : Nat} {fr : Frame V k} {p : Place} {e : Expr V k}
    {as : List (Expr V k)} {f : FnName} (he : Eval P fr e (some (.addr f)))
    (h : PlaceOk P fr p (.callAt e as)) : PlaceOk P fr p (.call f as) := by
  cases p with
  | eval => trivial
  | root =>
    change RootOk P fr _ at h
    change RootOk P fr _
    cases h with
    | callAt he' hc =>
      have hf := eval_det he _ he'
      cases hf
      exact hc

/-- 実引数の根で関数が残らない（`RootOk`）呼び出しは、その実引数の値で席が置ける。 -/
theorem root_not_short {k : Nat} {fr : Frame V k} {f : FnName} {as : List (Expr V k)}
    {w : List (Option (Val V))} (ha : EvalArgs P f fr as w) (h : RootOk P fr (.call f as))
    (hs : seat (P f).params w = none) : False := by
  cases h with
  | call ha' hn hc =>
    have hw := evalArgs_det ha _ ha'
    subst hw
    exact seat_ne_none_of_covers hn hc hs

end

/-! ## N.1(c) 大きい歩みの導出から -/

mutual
/-- 定理 N.1(c)：導出のある式は、印 `p` が式に求める物を満たせば、どの積み `s` の上からでも、`s` の
上を走って、大きい歩みの答えを持って `s` へ戻る。全部の数えでも枠だけの数えでも、積んだ数と取り出した
数が等しい。 -/
theorem eval_run_at {V : Type} {P : Prog V} :
    ∀ {k : Nat} {fr : Frame V k} {e : Expr V k} {r : Option (Val V)}, Eval P fr e r →
      ∀ (p : Place), PlaceOk P fr p e → ∀ (s : List (Ent V)),
        ∃ n nf, RunOn P s (.ev p e fr s) (.ret r s) n n nf nf
  | _, _, _, _, .lit _ => fun _ _ s => bal_stay (over_self s) Step.lit (bal_refl (over_self s))
  | _, _, _, _, .var _ => fun _ _ s => bal_stay (over_self s) Step.var (bal_refl (over_self s))
  | _, _, _, _, .addrOf _ => fun _ _ s =>
    bal_stay (over_self s) Step.addrOf (bal_refl (over_self s))
  | _, _, _, _, .call ha hs hb => by
    have ihA := evalArgs_run_on ha
    have ihB := evalB_run hb
    intro p hok s
    have hA := ihA p [] [] s
    rw [List.append_nil] at hA
    exact bal_stay (over_self s) Step.call
      (bal_trans hA
        (bal_frame (over_self s) (Step.enter (admits_of_placeOk ha hok) hs) (ihB _)))
  | _, _, _, _, .callShort ha hs => by
    have ihA := evalArgs_run_on ha
    intro p hok s
    cases p with
    | eval =>
      have hA := ihA .eval [] [] s
      rw [List.append_nil] at hA
      exact bal_stay (over_self s) Step.call
        (bal_trans hA
          (bal_stay (over_self s) (Step.short hs) (bal_refl (over_self s))))
    | root => exact (root_not_short ha hok hs).elim
  | _, _, _, _, .callSeqLast (fr := fr) (f := f) (i := i) (w := w) has hpre hfi hl hb hn => by
    have ihA := evalArgs_run_on hpre
    intro p hok s
    cases p with
    | root =>
      change RootOk P _ _ at hok
      cases hok with
      | call ha _ _ => exact absurd ha (seqLast_no_args ⟨_, _, _, _, has, hpre, hfi, hl, hb, hn⟩)
    | eval =>
      subst has
      have hk := bal_kont (over_self s) (Step.argIn (P := P) (p := .eval) (f := f) (w := [] ++ w)
        (a := .var i) (as := []) (fr := fr) (s := s))
        (bal_stay (over_self _) Step.var (bal_refl (over_self _)))
      rw [hfi] at hk
      exact bal_stay (over_self s) Step.call (bal_trans (ihA .eval [] [.var i] s)
        (bal_trans hk
          (bal_stay (over_self s) (Step.argSeqLast hl hb hn) (bal_refl (over_self s)))))
  | _, _, _, _, .postTilde he hl hd hr => by
    have ihE := eval_run_at he
    intro p hok s
    subst hr
    cases p with
    | eval =>
      exact bal_trans (bal_kont (over_self s) Step.tildeIn (ihE .eval trivial _))
        (bal_stay (over_self s) (Step.tildeOut (p := .eval) ⟨hl, hd⟩) (bal_refl (over_self s)))
    | root =>
      change RootOk P _ _ at hok
      cases hok
  | _, _, _, _, .callAt he hc => by
    have ihE := eval_run_at he
    have ihC := eval_run_at hc
    intro p hok s
    exact bal_trans (bal_kont (over_self s) Step.atIn (ihE .eval trivial _))
      (bal_stay (over_self s) Step.atOut (ihC p (placeOk_callAt he hok) s))
  | _, _, _, _, .andN ha => by
    have ihA := eval_run_at ha
    intro _ _ s
    exact bal_trans (bal_kont (over_self s) Step.andIn (ihA .eval trivial _))
      (bal_stay (over_self s) Step.andVoid (bal_refl (over_self s)))
  | _, _, _, _, .andS ha hb => by
    have ihA := eval_run_at ha
    have ihB := eval_run_at hb
    intro _ _ s
    exact bal_trans (bal_kont (over_self s) Step.andIn (ihA .eval trivial _))
      (bal_stay (over_self s) Step.andVal (ihB .eval trivial s))
  | _, _, _, _, .orS ha => by
    have ihA := eval_run_at ha
    intro p hok s
    exact bal_trans (bal_kont (over_self s) Step.orIn (ihA p (placeOk_orL hok) _))
      (bal_stay (over_self s) Step.orVal (bal_refl (over_self s)))
  | _, _, _, _, .orN ha hb => by
    have ihA := eval_run_at ha
    have ihB := eval_run_at hb
    intro p hok s
    exact bal_trans (bal_kont (over_self s) Step.orIn (ihA p (placeOk_orL hok) _))
      (bal_stay (over_self s) Step.orVoid (ihB p (placeOk_orR ha hok) s))
  | _, _, _, _, .prim ha hb hr => by
    have ihA := eval_run_at ha
    have ihB := eval_run_at hb
    intro _ _ s
    subst hr
    exact bal_trans (bal_kont (over_self s) Step.opIn (ihA .eval trivial _))
      (bal_trans (bal_kont (over_self s) Step.opMid (ihB .eval trivial _))
        (bal_stay (over_self s) Step.opOut (bal_refl (over_self s))))

/-- 定理 N.1(c)：関数 `f` を呼ぶ実引数の並びの導出があれば、`f` の実引数を読む状態は、`s` の上を数えの
釣り合った走りで、読み終えた値の後ろに実引数の値を足し、後ろの実引数 `rest` が残った状態に着く。 -/
theorem evalArgs_run_on {V : Type} {P : Prog V} :
    ∀ {f : FnName} {k : Nat} {fr : Frame V k} {as : List (Expr V k)} {w : List (Option (Val V))},
      EvalArgs P f fr as w →
      ∀ (p : Place) (w₀ : List (Option (Val V))) (rest : List (Expr V k)) (s : List (Ent V)),
        ∃ n nf, RunOn P s (.args p f w₀ (as ++ rest) fr s) (.args p f (w₀ ++ w) rest fr s) n n nf nf
  | _, _, _, _, _, .nil => fun _ w₀ _ s => by
    rw [List.append_nil]
    exact bal_refl (over_self s)
  | _, _, _, _, _, .cons he hns hro ha => by
    have ihE := eval_run_at he
    have ihA := evalArgs_run_on ha
    intro p w₀ rest s
    have h := bal_trans (bal_kont (over_self s) Step.argIn (ihE .root hro _))
      (bal_stay (over_self s) (Step.argOut hns) (ihA p (w₀ ++ [_]) rest s))
    rw [List.append_assoc] at h
    exact h
  | _, _, _, _, _, .cat (f := f) (fr := fr) (e := e) (as := as) (xs := xs) he hc hro hb hl hd ha hw => by
    have ihE := eval_run_at he
    have ihA := evalArgs_run_on ha
    intro p w₀ rest s
    subst hw
    have hst : Step P (.resume (.arg p f w₀ (as ++ rest) e.recv) (some (.seq xs)) fr s) .stay
        (.args p f (w₀ ++ xs.map some) (as ++ rest) fr s) := by
      rw [recv_callRoot hc]
      exact Step.argCat hb hl hd
    have h := bal_trans (bal_kont (over_self s) Step.argIn (ihE .root hro _))
      (bal_stay (over_self s) hst (ihA p (w₀ ++ xs.map some) rest s))
    rw [List.append_assoc] at h
    exact h
  | _, _, _, _, _, .catTilde (f := f) (fr := fr) (e := e) (as := as) (xs := xs) he hc hro hb hl hd ha
      hw => by
    have ihE := eval_run_at he
    have ihA := evalArgs_run_on ha
    intro p w₀ rest s
    subst hw
    have hst : Step P (.resume (.arg p f w₀ (as ++ rest) (Expr.postTilde e).recv)
        (some (.seq (lower1 xs))) fr s) .stay
        (.args p f (w₀ ++ (lower1 xs).map some) (as ++ rest) fr s) := by
      rw [recv_tilde_callRoot hc]
      exact Step.argCat hb (lower1_long hl) hd
    have hin : ∀ s' : List (Ent V), ∃ n nf, RunOn P s' (.ev .root (.postTilde e) fr s')
        (.ret (some (.seq (lower1 xs))) s') n n nf nf := fun s' =>
      bal_trans (bal_kont (over_self s') Step.tildeIn (ihE .root hro _))
        (bal_stay (over_self s') (Step.tildeOut (p := .root) hl) (bal_refl (over_self s')))
    have h := bal_trans (bal_kont (over_self s) Step.argIn (hin _))
      (bal_stay (over_self s) hst (ihA p (w₀ ++ (lower1 xs).map some) rest s))
    rw [List.append_assoc] at h
    exact h

/-- 定理 N.1(c)：導出のある本体は、どの積み `s` の上からでも、`s` の上を数えの釣り合った走りで、
本体の答えを1度潰した物を持って `s` へ戻る。 -/
theorem evalB_run {V : Type} {P : Prog V} :
    ∀ {k : Nat} {fr : Frame V k} {b : Body V k} {o : Option (Option (Val V))}, EvalB P fr b o →
      ∀ (s : List (Ent V)), ∃ n nf, RunOn P s (.evB b fr s) (.ret o.join s) n n nf nf
  | _, _, _, _, .expr he => by
    have ih := eval_run_at he
    intro s
    exact bal_stay (over_self s) Step.bodyExpr (ih .eval trivial s)
  | _, _, _, _, .proc he => by
    have ih := eval_run_at he
    intro s
    exact bal_stay (over_self s) Step.bodyProc (ih .eval trivial s)
  | _, _, _, _, .cases ha => by
    have ih := evalArms_run ha
    intro s
    exact ih s

/-- 定理 N.1(c)：導出のある枝のブロックも同じ。 -/
theorem evalArms_run {V : Type} {P : Prog V} :
    ∀ {k : Nat} {fr : Frame V k} {arms : List (Expr V k × Body V k)} {d : Option (Expr V k)}
      {o : Option (Option (Val V))}, EvalArms P fr arms d o →
      ∀ (s : List (Ent V)), ∃ n nf, RunOn P s (.evB (.cases arms d) fr s) (.ret o.join s) n n nf nf
  | _, _, _, _, _, .noDflt => fun s =>
    bal_stay (over_self s) Step.armsNone (bal_refl (over_self s))
  | _, _, _, _, _, .dflt he => by
    have ih := eval_run_at he
    intro s
    exact bal_stay (over_self s) Step.armsDflt (ih .eval trivial s)
  | _, _, _, _, _, .skip hc ha => by
    have ihC := eval_run_at hc
    have ihA := evalArms_run ha
    intro s
    exact bal_trans (bal_kont (over_self s) Step.condIn (ihC .eval trivial _))
      (bal_stay (over_self s) Step.condVoid (ihA s))
  | _, _, _, _, _, .pick hc hb => by
    have ihC := eval_run_at hc
    have ihB := evalB_run hb
    intro s
    exact bal_trans (bal_kont (over_self s) Step.condIn (ihC .eval trivial _))
      (bal_stay (over_self s) Step.condVal (ihB s))
end

section
variable {V : Type} {P : Prog V}

/-- 定理 N.1(c)：関数 `f` を呼ぶ実引数の並びの導出があれば、`f` の実引数を読む状態は、`s` の上を数えの
釣り合った走りで、読み終えた値の後ろに実引数の値を足し、残りの実引数の無い状態に着く。 -/
theorem evalArgs_run {f : FnName} {k : Nat} {fr : Frame V k} {as : List (Expr V k)}
    {w : List (Option (Val V))} (h : EvalArgs P f fr as w) (p : Place) (w₀ : List (Option (Val V)))
    (s : List (Ent V)) :
    ∃ n nf, RunOn P s (.args p f w₀ as fr s) (.args p f (w₀ ++ w) [] fr s) n n nf nf := by
  have h' := evalArgs_run_on h p w₀ [] s
  rw [List.append_nil] at h'
  exact h'

/-- 系 N.1(c)：導出のある式は、印 `eval` で走らせると、`s` の上を走って、大きい歩みの答えを持って
`s` へ戻る。 -/
theorem eval_run {k : Nat} {fr : Frame V k} {e : Expr V k} {r : Option (Val V)}
    (h : Eval P fr e r) (s : List (Ent V)) :
    ∃ n nf, RunOn P s (.ev .eval e fr s) (.ret r s) n n nf nf :=
  eval_run_at h .eval trivial s

/-- 系 N.1(c)：導出があり実引数の根で関数が残らない式は、印 `root` で走らせても同じ。 -/
theorem eval_run_root {k : Nat} {fr : Frame V k} {e : Expr V k} {r : Option (Val V)}
    (h : Eval P fr e r) (hr : RootOk P fr e) (s : List (Ent V)) :
    ∃ n nf, RunOn P s (.ev .root e fr s) (.ret r s) n n nf nf :=
  eval_run_at h .root hr s

/-- 系 N.1(c)：導出のある式は、空の積みで走らせると、積んだ物を全部取り出して、大きい歩みの答えを持って
空の積みへ戻る。 -/
theorem eval_run_nil {k : Nat} {fr : Frame V k} {e : Expr V k} {r : Option (Val V)}
    (h : Eval P fr e r) : ∃ n nf, Run P (.ev .eval e fr []) (.ret r []) n n nf nf := by
  obtain ⟨n, nf, h⟩ := eval_run h []
  exact ⟨n, nf, h.toRun⟩

/-! ## N.1(d) 1歩は1つに決まる -/

/-- 定理 N.1(d)：どの状態からも、1歩の動きと次の状態は1つに決まる。 -/
theorem step_det {st st₁ st₂ : St V} {m₁ m₂ : Move V} (h₁ : Step P st m₁ st₁)
    (h₂ : Step P st m₂ st₂) : m₁ = m₂ ∧ st₁ = st₂ := by
  cases h₁
  case enter hp hs =>
    cases h₂ with
    | enter _ hs' =>
      cases hs.symm.trans hs'
      exact ⟨rfl, rfl⟩
    | short hs' =>
      rw [hs] at hs'
      cases hs'
  case short hs =>
    cases h₂ with
    | enter _ hs' =>
      rw [hs] at hs'
      cases hs'
    | short _ => exact ⟨rfl, rfl⟩
  case argOut hns =>
    cases h₂ with
    | argOut _ => exact ⟨rfl, rfl⟩
    | argCat _ _ _ => exact False.elim hns
    | argSeqLast _ _ _ => exact False.elim hns
  case argCat =>
    cases h₂ with
    | argOut hns => exact False.elim hns
    | argCat _ _ _ => exact ⟨rfl, rfl⟩
  case argSeqLast =>
    cases h₂ with
    | argOut hns => exact False.elim hns
    | argSeqLast _ _ _ => exact ⟨rfl, rfl⟩
  all_goals (cases h₂ <;> exact ⟨rfl, rfl⟩)

/-- 定理 N.1(d)：同じ状態から始めたどの2つの走りも、片方がもう片方を延ばした物。 -/
theorem run_prefix : ∀ {st st₁ st₂ : St V} {a b af bf a' b' af' bf' : Nat},
    Run P st st₁ a b af bf → Run P st st₂ a' b' af' bf' →
      (∃ c d cf df, Run P st₁ st₂ c d cf df) ∨ (∃ c d cf df, Run P st₂ st₁ c d cf df)
  | _, _, _, _, _, _, _, _, _, _, _, .refl _, h₂ => Or.inl ⟨_, _, _, _, h₂⟩
  | _, _, _, _, _, _, _, _, _, _, _, .step hs₁ r₁, .refl _ => Or.inr ⟨_, _, _, _, .step hs₁ r₁⟩
  | _, _, _, _, _, _, _, _, _, _, _, .step hs₁ r₁, .step hs₂ r₂ => by
    obtain ⟨_, he⟩ := step_det hs₁ hs₂
    subst he
    exact run_prefix r₁ r₂

/-! ## 止まる形：大きい歩みが規則を置かない形で、機械も止まる -/

/-- 席の後ろに余りが出る呼び出しは、実引数を読み終えた所で止まる。 -/
theorem stuck_rest {k : Nat} {p : Place} {f : FnName} {w : List (Option (Val V))}
    {fr : Frame V k} {s : List (Ent V)} {sfr : List (Val V × Src)} {r : List (Val V)}
    (hs : seat (P f).params w = some (sfr, r)) (hr : r ≠ []) (m : Move V) (st' : St V) :
    ¬ Step P (.args p f w [] fr s) m st' := by
  intro h
  cases h with
  | enter _ hs' =>
    rw [hs] at hs'
    cases hs'
    exact hr rfl
  | short hs' =>
    rw [hs] at hs'
    cases hs'

/-- 印 `root` の呼び出しは、口が無いか、実引数だけでは全部の口が埋まらなければ、実引数を読み終えた所で
止まる。 -/
theorem stuck_root {k : Nat} {f : FnName} {w : List (Option (Val V))} {fr : Frame V k}
    {s : List (Ent V)} (hn : ¬ Place.root.Admits (P f) w) (m : Move V) (st' : St V) :
    ¬ Step P (.args .root f w [] fr s) m st' := by
  intro h
  cases h with
  | enter hp _ => exact hn hp

/-- 印 `root` で席が置けない呼び出しは、実引数を読み終えた所で止まる。 -/
theorem root_no_short {k : Nat} {f : FnName} {w : List (Option (Val V))} {fr : Frame V k}
    {s : List (Ent V)} (hs : seat (P f).params w = none) (m : Move V) (st' : St V) :
    ¬ Step P (.args .root f w [] fr s) m st' :=
  stuck_root (fun hp => seat_ne_none_of_covers hp.1 hp.2 hs) m st'

/-- 受け方 `one` の実引数の答えが並びなら、その答えが戻って実引数の継ぎを続ける所で止まる。 -/
theorem stuck_seq {k : Nat} {p : Place} {f : FnName} {w : List (Option (Val V))}
    {as : List (Expr V k)} {xs : List (Val V)} {fr : Frame V k} {s : List (Ent V)}
    (m : Move V) (st' : St V) :
    ¬ Step P (.resume (.arg p f w as .one) (some (.seq xs)) fr s) m st' := by
  intro h
  cases h with
  | argOut hns => exact hns

/-- 受け方 `cat` の実引数の答えが並びで、呼ぶ関数が裸の口だけでないか、並びが長さの約束を満たさないか、
並びが2階以上なら（`argCat` の前提が欠ければ）、その答えが戻って実引数の継ぎを続ける所で止まる。 -/
theorem stuck_cat {k : Nat} {p : Place} {f : FnName} {w : List (Option (Val V))}
    {as : List (Expr V k)} {xs : List (Val V)} {fr : Frame V k} {s : List (Ent V)}
    (hn : ¬ ((P f).params.allBareB = true ∧ Val.Long (.seq xs) ∧ deepB xs = false))
    (m : Move V) (st' : St V) :
    ¬ Step P (.resume (.arg p f w as .cat) (some (.seq xs)) fr s) m st' := by
  intro h
  cases h with
  | argOut hns => exact hns
  | argCat hb hl hd => exact hn ⟨hb, hl, hd⟩

/-- 受け方 `bare` の実引数（仮引数の名前）の答えが並びで、`argSeqLast` の前提（印 `eval`・残りの実引数が
無い・並びが長さの約束を満たす・呼ぶ関数が裸の口だけ・読み終えた値から `!_` を除いて数えた残りの口が
2つ以上）が欠ければ、その答えが戻って実引数の継ぎを続ける所で止まる。 -/
theorem stuck_bare {k : Nat} {p : Place} {f : FnName} {w : List (Option (Val V))}
    {as : List (Expr V k)} {xs : List (Val V)} {fr : Frame V k} {s : List (Ent V)}
    (hn : ¬ (p = .eval ∧ as = [] ∧ Val.Long (.seq xs) ∧ (P f).params.allBareB = true ∧
      (dropVoid w).length + 2 ≤ (P f).n))
    (m : Move V) (st' : St V) :
    ¬ Step P (.resume (.arg p f w as .bare) (some (.seq xs)) fr s) m st' := by
  intro h
  cases h with
  | argOut hns => exact hns
  | argSeqLast hl hb hc => exact hn ⟨rfl, rfl, hl, hb, hc⟩

/-- 後置 `~` の中の答えが、その所の印で下ろせる並びでなければ、後置 `~` の継ぎを続ける所で止まる。 -/
theorem stuck_tilde {k : Nat} {p : Place} {r : Option (Val V)} {fr : Frame V k}
    {s : List (Ent V)} (hr : ∀ xs, r = some (.seq xs) → ¬ p.Lowers xs) (m : Move V) (st' : St V) :
    ¬ Step P (.resume (.tilde p) r fr s) m st' := by
  intro h
  cases h with
  | tildeOut hl => exact hr _ rfl hl

/-- `@` の先の答えが番地でなければ、その答えで `@` の継ぎを続ける所で止まる。 -/
theorem stuck_at {k : Nat} {p : Place} {as : List (Expr V k)} {r : Option (Val V)}
    {fr : Frame V k} {s : List (Ent V)} (hr : ∀ g, r ≠ some (.addr g)) (m : Move V) (st' : St V) :
    ¬ Step P (.resume (.callAt p as) r fr s) m st' := by
  intro h
  cases h with
  | atOut => exact hr _ rfl

end

/-! ## N.2(b)（機械の側）・N.2(d) -/

mutual
/-- 定理 N.2(b)（機械の側）：本体の導出があれば、条件を前から読む選びの道で、本体から枝の無い着き先へ
着く。着き先にも導出があり、その答えを1度潰した物は、本体の答えを1度潰した物。 -/
theorem evalB_path {V : Type} {P : Prog V} :
    ∀ {k : Nat} {fr : Frame V k} {b : Body V k} {o : Option (Option (Val V))}, EvalB P fr b o →
      ∃ (b' : Body V k) (o' : Option (Option (Val V))), PickPath P fr b b' ∧ b'.NoArms ∧
        EvalB P fr b' o' ∧ o'.join = o.join
  | _, _, _, _, .expr he => ⟨_, _, .here _, .expr _, .expr he, rfl⟩
  | _, _, _, _, .proc he => ⟨_, _, .here _, .proc _ _, .proc he, rfl⟩
  | _, _, _, _, .cases ha => evalArms_path ha

/-- 定理 N.2(b)（機械の側）：枝のブロックの導出があっても同じ。 -/
theorem evalArms_path {V : Type} {P : Prog V} :
    ∀ {k : Nat} {fr : Frame V k} {arms : List (Expr V k × Body V k)} {d : Option (Expr V k)}
      {o : Option (Option (Val V))}, EvalArms P fr arms d o →
      ∃ (b' : Body V k) (o' : Option (Option (Val V))), PickPath P fr (.cases arms d) b' ∧
        b'.NoArms ∧ EvalB P fr b' o' ∧ o'.join = o.join
  | _, _, _, _, _, .noDflt => ⟨_, _, .here _, .noDflt, .cases .noDflt, rfl⟩
  | _, _, _, _, _, .dflt he => ⟨_, _, .here _, .dflt _, .cases (.dflt he), rfl⟩
  | _, _, _, _, _, .skip hc ha => by
    have ih := evalArms_path ha
    obtain ⟨b', o', hp, hk, hb, he⟩ := ih
    exact ⟨b', o', .skip hc hp, hk, hb, he⟩
  | _, _, _, _, _, .pick hc hb => by
    have ih := evalB_path hb
    obtain ⟨b', o', hp, hk, hb', he⟩ := ih
    exact ⟨b', o', .pick hc hp, hk, hb', he⟩
end

section
variable {V : Type} {P : Prog V}

/-- 選びの道の始めの本体を、ブロックに入った時の積み `t` で走らせると、条件を前から読み、道の着き先に、
積み `t` のまま、`t` の上の数えの釣り合った走りで着く。 -/
theorem arm_on_block {k : Nat} {fr : Frame V k} {b b' : Body V k} (h : PickPath P fr b b')
    (t : List (Ent V)) : ∃ n nf, RunOn P t (.evB b fr t) (.evB b' fr t) n n nf nf := by
  induction h with
  | here _ => exact bal_refl (over_self t)
  | skip hc _ ih =>
    exact bal_trans (bal_kont (over_self t) Step.condIn (eval_run hc _))
      (bal_stay (over_self t) Step.condVoid ih)
  | pick hc _ ih =>
    exact bal_trans (bal_kont (over_self t) Step.condIn (eval_run hc _))
      (bal_stay (over_self t) Step.condVal ih)

/-- 選びの道の始めの本体から積み `t` で始めたどの走りも、道の着き先に積み `t` で着く状態の手前か、
その後。 -/
theorem arm_reached {k : Nat} {fr : Frame V k} {b b' : Body V k} (h : PickPath P fr b b')
    (t : List (Ent V)) {st : St V} {a c af cf : Nat} (hr : Run P (.evB b fr t) st a c af cf) :
    (∃ a' c' af' cf', Run P st (.evB b' fr t) a' c' af' cf') ∨
      (∃ a' c' af' cf', Run P (.evB b' fr t) st a' c' af' cf') := by
  obtain ⟨_, _, h1⟩ := arm_on_block h t
  exact run_prefix hr h1.toRun

/-- 選びの道の着き先に導出があれば、道の始めの本体にも導出があり、2つの答えを1度潰した物は
等しい。 -/
theorem pickPath_answer {k : Nat} {fr : Frame V k} {b b' : Body V k}
    {o : Option (Option (Val V))} (h : PickPath P fr b b') (hb : EvalB P fr b' o) :
    ∃ o₂, EvalB P fr b o₂ ∧ o₂.join = o.join := by
  induction h with
  | here _ => exact ⟨o, hb, rfl⟩
  | skip hc _ ih =>
    obtain ⟨o₂, h₂, he⟩ := ih hb
    cases h₂ with
    | cases ha => exact ⟨o₂, EvalB.cases (EvalArms.skip hc ha), he⟩
  | pick hc _ ih =>
    obtain ⟨o₂, h₂, he⟩ := ih hb
    exact ⟨some o₂.join, EvalB.cases (EvalArms.pick hc h₂), he⟩

/-- 実引数の導出があり、印が本体に入るのを許し、席が余り無く置ければ、呼び出しは `s` の上を走って、
置いた席の枠を `s` に1つ積んだ積みで、その枠の上の本体に着く。積んだ数は取り出した数より1つ多く、
その1つは枠。 -/
theorem call_on_frame {k : Nat} {fr : Frame V k} {p : Place} {f : FnName} {as : List (Expr V k)}
    {w : List (Option (Val V))} {sfr : List (Val V × Src)} (ha : EvalArgs P f fr as w)
    (hp : p.Admits (P f) w) (hs : seat (P f).params w = some (sfr, [])) (s : List (Ent V)) :
    ∃ n nf, RunOn P s (.ev p (.call f as) fr s)
      (.evB (P f).body (seatFrame hs) (.frame f (seatFrame hs) :: s)) (n + 1) n (nf + 1) nf := by
  obtain ⟨n, nf, h⟩ := evalArgs_run ha p [] s
  have h1 : RunOn P s (.ev p (.call f as) fr s) (.args p f [] as fr s) 0 0 0 0 :=
    RunOn.stay1 (over_self s) Step.call (over_self s)
  have h2 : RunOn P s (.args p f w [] fr s)
      (.evB (P f).body (seatFrame hs) (.frame f (seatFrame hs) :: s)) 1 0 1 0 :=
    RunOn.pushF1 (over_self s) (Step.enter hp hs) (over_cons _ (over_self s))
  exact ⟨n, nf, ((h1.trans h).trans h2).cast (by rw [Nat.zero_add]) (by rw [Nat.add_zero, Nat.zero_add])
    (by rw [Nat.zero_add]) (by rw [Nat.add_zero, Nat.zero_add])⟩

/-- 呼び出しは、本体の選びの道の着き先に、呼び出しの枠の真上で着く（前提は `call_on_frame` の物と、
本体の選びの道）。 -/
theorem arm_on_call_frame {k : Nat} {fr : Frame V k} {p : Place} {f : FnName}
    {as : List (Expr V k)} {w : List (Option (Val V))} {sfr : List (Val V × Src)}
    {b' : Body V (P f).n} (ha : EvalArgs P f fr as w) (hp : p.Admits (P f) w)
    (hs : seat (P f).params w = some (sfr, [])) (hpath : PickPath P (seatFrame hs) (P f).body b')
    (s : List (Ent V)) :
    ∃ n nf, RunOn P s (.ev p (.call f as) fr s)
      (.evB b' (seatFrame hs) (.frame f (seatFrame hs) :: s)) (n + 1) n (nf + 1) nf := by
  obtain ⟨n, nf, h1⟩ := call_on_frame ha hp hs s
  obtain ⟨m, mf, h2⟩ := arm_on_block hpath (.frame f (seatFrame hs) :: s)
  exact ⟨n + m, nf + mf, (h1.trans h2.weaken).cast (Nat.add_right_comm n 1 m) rfl
    (Nat.add_right_comm nf 1 mf) rfl⟩

/-- 定理 N.2(b)（機械の側）：前提が `arm_on_call_frame` と同じなら、呼び出しから始めたどの走りも、
本体の選びの道の着き先に呼び出しの枠の真上で着く状態の手前か、その後。 -/
theorem arm_call_reached {k : Nat} {fr : Frame V k} {p : Place} {f : FnName}
    {as : List (Expr V k)} {w : List (Option (Val V))} {sfr : List (Val V × Src)}
    {b' : Body V (P f).n} (ha : EvalArgs P f fr as w) (hp : p.Admits (P f) w)
    (hs : seat (P f).params w = some (sfr, [])) (hpath : PickPath P (seatFrame hs) (P f).body b')
    (s : List (Ent V)) {st : St V} {a c af cf : Nat}
    (hr : Run P (.ev p (.call f as) fr s) st a c af cf) :
    (∃ a' c' af' cf', Run P st (.evB b' (seatFrame hs) (.frame f (seatFrame hs) :: s)) a' c' af' cf') ∨
      (∃ a' c' af' cf', Run P (.evB b' (seatFrame hs) (.frame f (seatFrame hs) :: s)) st a' c' af' cf') := by
  obtain ⟨_, _, h1⟩ := arm_on_call_frame ha hp hs hpath s
  exact run_prefix hr h1.toRun

/-- 定理 N.2(b)（機械の側）：`call_on_frame` の前提があり、本体の選びの道が既定の行に着けば、既定の行の
式は、呼び出しの枠の真上で、印 `eval` で走り始める。 -/
theorem dflt_on_call_frame {k : Nat} {fr : Frame V k} {p : Place} {f : FnName}
    {as : List (Expr V k)} {w : List (Option (Val V))} {sfr : List (Val V × Src)}
    {e : Expr V (P f).n} (ha : EvalArgs P f fr as w) (hp : p.Admits (P f) w)
    (hs : seat (P f).params w = some (sfr, []))
    (hpath : PickPath P (seatFrame hs) (P f).body (.cases [] (some e))) (s : List (Ent V)) :
    ∃ n nf, RunOn P s (.ev p (.call f as) fr s)
      (.ev .eval e (seatFrame hs) (.frame f (seatFrame hs) :: s)) (n + 1) n (nf + 1) nf := by
  obtain ⟨n, nf, h1⟩ := arm_on_call_frame ha hp hs hpath s
  have h2 : RunOn P s (.evB (.cases [] (some e)) (seatFrame hs) (.frame f (seatFrame hs) :: s))
      (.ev .eval e (seatFrame hs) (.frame f (seatFrame hs) :: s)) 0 0 0 0 :=
    RunOn.stay1 (over_cons _ (over_self s)) Step.armsDflt (over_cons _ (over_self s))
  exact ⟨n, nf, (h1.trans h2).cast (Nat.add_zero _) (Nat.add_zero _) (Nat.add_zero _)
    (Nat.add_zero _)⟩

/-- 導出のある本体を、同じ枠 `fr` を持つ呼び出しの枠 `frame f fr` の真上で走らせると、本体の中で
積んだ物を全部取り出し、さらに枠1つだけを取り出して、本体の答えを1度潰した物を持って呼ぶ側の積み `s`
へ戻る。 -/
theorem body_returns {k : Nat} {fr : Frame V k} {b : Body V k} {o : Option (Option (Val V))}
    (hb : EvalB P fr b o) (f : FnName) (s : List (Ent V)) :
    ∃ n nf, RunOn P s (.evB b fr (.frame f fr :: s)) (.ret o.join s) n (n + 1) nf (nf + 1) := by
  obtain ⟨n, nf, h⟩ := evalB_run hb (.frame f fr :: s)
  have h2 : RunOn P s (.ret o.join (.frame f fr :: s)) (.ret o.join s) 0 1 0 1 :=
    RunOn.popF1 (over_cons _ (over_self s)) Step.popFrame (over_self s)
  exact ⟨n, nf, (h.weaken.trans h2).cast (Nat.add_zero n) rfl (Nat.add_zero nf) rfl⟩

/-- 本体の選びの道の着き先に導出があれば、その答えを1度潰した物が、呼び出しの答え。 -/
theorem call_eq_arm {k : Nat} {fr : Frame V k} {f : FnName} {as : List (Expr V k)}
    {w : List (Option (Val V))} {sfr : List (Val V × Src)} {b' : Body V (P f).n}
    {o : Option (Option (Val V))} (ha : EvalArgs P f fr as w)
    (hs : seat (P f).params w = some (sfr, [])) (hpath : PickPath P (seatFrame hs) (P f).body b')
    (hb : EvalB P (seatFrame hs) b' o) : Eval P fr (.call f as) o.join := by
  obtain ⟨o₂, h₂, he⟩ := pickPath_answer hpath hb
  rw [← he]
  exact Eval.call ha hs h₂

/-- 定理 N.2(b)（機械の側）：腕の値の根に置いた呼び出し（1行の本体 `g as`）は、実引数の導出があり、
席が余り無く置ければ、その腕に入った時の積み `t` の真上に枠を積んで、`g` の本体に着く。 -/
theorem arm_call_on_frame {k : Nat} {fr : Frame V k} {g : FnName} {as : List (Expr V k)}
    {w : List (Option (Val V))} {sfr : List (Val V × Src)} (ha : EvalArgs P g fr as w)
    (hs : seat (P g).params w = some (sfr, [])) (t : List (Ent V)) :
    ∃ n nf, RunOn P t (.evB (.expr (.call g as)) fr t)
      (.evB (P g).body (seatFrame hs) (.frame g (seatFrame hs) :: t)) (n + 1) n (nf + 1) nf := by
  obtain ⟨n, nf, h⟩ := call_on_frame (p := .eval) ha trivial hs t
  have h1 : RunOn P t (.evB (.expr (.call g as)) fr t) (.ev .eval (.call g as) fr t) 0 0 0 0 :=
    RunOn.stay1 (over_self t) Step.bodyExpr (over_self t)
  exact ⟨n, nf, (h1.trans h).cast (Nat.zero_add _) (Nat.zero_add _) (Nat.zero_add _)
    (Nat.zero_add _)⟩

/-- 定理 N.2(b)（機械の側）：`call_on_frame` の前提があり、本体の選びの道の着き先に導出があれば、
着き先は末尾（呼ばれた側の枠の真上で走り始める）。呼び出しは着き先に呼び出しの枠の真上
（`frame f _ :: s`）で着く。着き先の走りは枠1つだけを取り出して答え `o.join` を `s` へ渡し、`o.join` は
呼び出しの大きい歩みの答え。 -/
theorem arm_tail {k : Nat} {fr : Frame V k} {p : Place} {f : FnName} {as : List (Expr V k)}
    {w : List (Option (Val V))} {sfr : List (Val V × Src)} {b' : Body V (P f).n}
    {o : Option (Option (Val V))} (ha : EvalArgs P f fr as w) (hp : p.Admits (P f) w)
    (hs : seat (P f).params w = some (sfr, [])) (hpath : PickPath P (seatFrame hs) (P f).body b')
    (hb : EvalB P (seatFrame hs) b' o) (s : List (Ent V)) :
    (∃ n nf, RunOn P s (.ev p (.call f as) fr s)
      (.evB b' (seatFrame hs) (.frame f (seatFrame hs) :: s)) (n + 1) n (nf + 1) nf) ∧
    (∃ n nf, RunOn P s (.evB b' (seatFrame hs) (.frame f (seatFrame hs) :: s)) (.ret o.join s)
      n (n + 1) nf (nf + 1)) ∧
    Eval P fr (.call f as) o.join :=
  ⟨arm_on_call_frame ha hp hs hpath s, body_returns hb f s, call_eq_arm ha hs hpath hb⟩

/-- 定理 N.2(b)（機械の側）：呼び出しの導出（実引数の値・席・本体の導出）があれば、本体の選びの道で
枝の無い着き先へ着き、その着き先は末尾（呼ばれた側の枠の真上で走り始める）。呼び出しは着き先に呼び出しの
枠の真上（`frame f _ :: s`）で着く。着き先の走りは枠1つだけを取り出して答え `o.join` を `s` へ渡し、
`o.join` は呼び出しの大きい歩みの答え。 -/
theorem call_arm_tail {k : Nat} {fr : Frame V k} {p : Place} {f : FnName} {as : List (Expr V k)}
    {w : List (Option (Val V))} {sfr : List (Val V × Src)} {o : Option (Option (Val V))}
    (ha : EvalArgs P f fr as w) (hp : p.Admits (P f) w) (hs : seat (P f).params w = some (sfr, []))
    (hb : EvalB P (seatFrame hs) (P f).body o) (s : List (Ent V)) :
    ∃ b' : Body V (P f).n, PickPath P (seatFrame hs) (P f).body b' ∧ b'.NoArms ∧
      (∃ n nf, RunOn P s (.ev p (.call f as) fr s)
        (.evB b' (seatFrame hs) (.frame f (seatFrame hs) :: s)) (n + 1) n (nf + 1) nf) ∧
      (∃ n nf, RunOn P s (.evB b' (seatFrame hs) (.frame f (seatFrame hs) :: s)) (.ret o.join s)
        n (n + 1) nf (nf + 1)) ∧
      Eval P fr (.call f as) o.join := by
  obtain ⟨b', o', hpath, hk, hb', he⟩ := evalB_path hb
  obtain ⟨h1, h2, h3⟩ := arm_tail ha hp hs hpath hb' s
  rw [he] at h2 h3
  exact ⟨b', hpath, hk, h1, h2, h3⟩

/-- 定理 N.2(d)：導出のある枝の条件は、その腕の継ぎを1つ積んでから印 `eval` で走り、継ぎの上を
数えの釣り合った走りで、答えを持って継ぎの上へ戻る。 -/
theorem cond_on_kont {k : Nat} {fr : Frame V k} {c : Expr V k} {b : Body V k}
    {arms : List (Expr V k × Body V k)} {d : Option (Expr V k)} {r : Option (Val V)}
    (hc : Eval P fr c r) (s : List (Ent V)) :
    Step P (.evB (.cases ((c, b) :: arms) d) fr s) (.push (.kont fr (.arm b arms d)))
        (.ev .eval c fr (.kont fr (.arm b arms d) :: s)) ∧
      ∃ n nf, RunOn P (.kont fr (.arm b arms d) :: s)
        (.ev .eval c fr (.kont fr (.arm b arms d) :: s)) (.ret r (.kont fr (.arm b arms d) :: s))
        n n nf nf :=
  ⟨Step.condIn, eval_run hc _⟩

/-- 定理 N.2(d)：条件が値で戻ると、腕の継ぎを取り出してから、その腕の値へ、ブロックに入った時の積みの
まま入る。 -/
theorem cond_pick_after {k : Nat} {fr : Frame V k} {b : Body V k}
    {arms : List (Expr V k × Body V k)} {d : Option (Expr V k)} {x : Val V} (s : List (Ent V)) :
    RunOn P s (.ret (some x) (.kont fr (.arm b arms d) :: s)) (.evB b fr s) 0 1 0 0 :=
  (RunOn.popK1 (over_cons _ (over_self s)) Step.popKont (over_self s)).trans
    (RunOn.stay1 (over_self s) Step.condVal (over_self s))

/-- 定理 N.2(d)：条件が `!_` で戻ると、腕の継ぎを取り出してから、残りの腕のブロックへ、ブロックに
入った時の積みのまま進む。 -/
theorem cond_skip_after {k : Nat} {fr : Frame V k} {b : Body V k}
    {arms : List (Expr V k × Body V k)} {d : Option (Expr V k)} (s : List (Ent V)) :
    RunOn P s (.ret none (.kont fr (.arm b arms d) :: s)) (.evB (.cases arms d) fr s) 0 1 0 0 :=
  (RunOn.popK1 (over_cons _ (over_self s)) Step.popKont (over_self s)).trans
    (RunOn.stay1 (over_self s) Step.condVoid (over_self s))

/-- 定理 N.2(b)（機械の側）：枝のブロックに積み `t` で入ったどの走りも、次のどれかに居る。
- 入った所。
- 条件を、腕の継ぎを積んだ積みの上で読む途中。
- 条件の答えで腕の継ぎを続ける所。
- 条件が値で戻り、腕の値に積み `t` のまま、数えの釣り合った走りで着いた後。
- 条件が `!_` で戻り、残りの腕のブロックに積み `t` のまま、数えの釣り合った走りで着いた後。 -/
theorem block_runs_to_arm {k : Nat} {fr : Frame V k} {c : Expr V k} {b : Body V k}
    {arms : List (Expr V k × Body V k)} {d : Option (Expr V k)} {t : List (Ent V)} {st : St V}
    {a₀ b₀ af₀ bf₀ : Nat} (h : Run P (.evB (.cases ((c, b) :: arms) d) fr t) st a₀ b₀ af₀ bf₀) :
    st = .evB (.cases ((c, b) :: arms) d) fr t ∨
    (∃ n m nf mf, RunOn P (.kont fr (.arm b arms d) :: t)
      (.ev .eval c fr (.kont fr (.arm b arms d) :: t)) st n m nf mf) ∨
    (∃ r, st = .resume (.arm b arms d) r fr t) ∨
    (∃ x, (∃ n nf, RunOn P (.kont fr (.arm b arms d) :: t)
        (.ev .eval c fr (.kont fr (.arm b arms d) :: t))
        (.ret (some x) (.kont fr (.arm b arms d) :: t)) n n nf nf) ∧
      (∃ n nf, RunOn P t (.evB (.cases ((c, b) :: arms) d) fr t) (.evB b fr t) n n nf nf) ∧
      ∃ n m nf mf, Run P (.evB b fr t) st n m nf mf) ∨
    ((∃ n nf, RunOn P (.kont fr (.arm b arms d) :: t)
        (.ev .eval c fr (.kont fr (.arm b arms d) :: t))
        (.ret none (.kont fr (.arm b arms d) :: t)) n n nf nf) ∧
      (∃ n nf, RunOn P t (.evB (.cases ((c, b) :: arms) d) fr t) (.evB (.cases arms d) fr t)
        n n nf nf) ∧
      ∃ n m nf mf, Run P (.evB (.cases arms d) fr t) st n m nf mf) := by
  cases h with
  | refl _ => exact Or.inl rfl
  | step hs h1 =>
    cases hs with
    | condIn =>
      rcases run_over_or_ret h1 (over_self (.kont fr (.arm b arms d) :: t)) with
        h2 | ⟨r, e, st₂, ⟨_, _, _, _, h2⟩, h3, ⟨_, _, _, _, h4⟩⟩
      · exact Or.inr (Or.inl ⟨_, _, _, _, h2⟩)
      · obtain ⟨e1, e2⟩ := bal_of_ret h2.toRun rfl
        have hb : ∃ n nf, RunOn P (.kont fr (.arm b arms d) :: t)
            (.ev .eval c fr (.kont fr (.arm b arms d) :: t)) (.ret r (.kont fr (.arm b arms d) :: t))
            n n nf nf := ⟨_, _, h2.cast rfl e1 rfl e2⟩
        have hk := bal_kont (over_self t) Step.condIn hb
        cases h3 with
        | popKont =>
          cases h4 with
          | refl _ => exact Or.inr (Or.inr (Or.inl ⟨r, rfl⟩))
          | step hs5 h5 =>
            cases hs5 with
            | condVoid =>
              exact Or.inr (Or.inr (Or.inr (Or.inr ⟨hb, bal_trans hk
                (bal_stay (over_self t) Step.condVoid (bal_refl (over_self t))), _, _, _, _, h5⟩)))
            | condVal =>
              exact Or.inr (Or.inr (Or.inr (Or.inl ⟨_, hb, bal_trans hk
                (bal_stay (over_self t) Step.condVal (bal_refl (over_self t))), _, _, _, _, h5⟩)))

/-- 定理 N.2(b)（機械の側）：`&` の左が値なら、右は継ぎを足さずに、`&` に入った時の積みのまま、印 `eval`
で走り始める。そこまでの走りは数えが釣り合う。 -/
theorem and_right_on {k : Nat} {fr : Frame V k} {p : Place} {a b : Expr V k} {x : Val V}
    (ha : Eval P fr a (some x)) (s : List (Ent V)) :
    ∃ n nf, RunOn P s (.ev p (.and a b) fr s) (.ev .eval b fr s) n n nf nf :=
  bal_trans (bal_kont (over_self s) Step.andIn (eval_run ha _))
    (bal_stay (over_self s) Step.andVal (bal_refl (over_self s)))

/-- 定理 N.2(b)（機械の側）：`|` の左が `!_` で、印が左に求める物を満たせば、右は継ぎを足さずに、`|` に
入った時の積みのまま、`|` の所の印で走り始める。そこまでの走りは数えが釣り合う。 -/
theorem or_right_on {k : Nat} {fr : Frame V k} {p : Place} {a b : Expr V k}
    (ha : Eval P fr a none) (hok : PlaceOk P fr p a) (s : List (Ent V)) :
    ∃ n nf, RunOn P s (.ev p (.or a b) fr s) (.ev p b fr s) n n nf nf :=
  bal_trans (bal_kont (over_self s) Step.orIn (eval_run_at ha p hok _))
    (bal_stay (over_self s) Step.orVoid (bal_refl (over_self s)))

/-- 定理 N.2(d)：条件の根に置いた呼び出し `g as` は、実引数の導出があり、席が余り無く置ければ、腕の継ぎの
真上に枠を積んで、`g` の本体に着く。 -/
theorem cond_call_on_kont {k : Nat} {fr : Frame V k} {b : Body V k}
    {arms : List (Expr V k × Body V k)} {d : Option (Expr V k)} {g : FnName}
    {as : List (Expr V k)} {w : List (Option (Val V))} {sfr : List (Val V × Src)}
    (ha : EvalArgs P g fr as w) (hs : seat (P g).params w = some (sfr, [])) (s : List (Ent V)) :
    ∃ n nf, RunOn P (.kont fr (.arm b arms d) :: s)
      (.ev .eval (.call g as) fr (.kont fr (.arm b arms d) :: s))
      (.evB (P g).body (seatFrame hs) (.frame g (seatFrame hs) :: .kont fr (.arm b arms d) :: s))
      (n + 1) n (nf + 1) nf :=
  call_on_frame (p := .eval) ha trivial hs _

/-- 選んだ腕の値が入れ子の枝のブロックで、その中のどの条件も通らず既定の行も無ければ、走りは、外の腕の
継ぎを取り出した後の積み `t` のまま入れ子のブロックに着き、そこから `t` へ `!_` を持って戻る。どちらの
走りも数えが釣り合う。 -/
theorem nested_run {k : Nat} {fr : Frame V k} {c : Expr V k} {x : Val V}
    {inner arms : List (Expr V k × Body V k)} {d : Option (Expr V k)}
    (hc : Eval P fr c (some x)) (hi : EvalArms P fr inner none none) (t : List (Ent V)) :
    (∃ n nf, RunOn P t (.evB (.cases ((c, .cases inner none) :: arms) d) fr t)
      (.evB (.cases inner none) fr t) n n nf nf) ∧
    (∃ n nf, RunOn P t (.evB (.cases inner none) fr t) (.ret none t) n n nf nf) :=
  ⟨arm_on_block (PickPath.pick hc (.here _)) t, evalB_run (EvalB.cases hi) t⟩

end

/-! ## 例 -/

section StackExamples

/-- `f2 (f2 1) 1 2` を空の積みで走らせると、実引数の根 `f2 1` の実引数 1 を読み終えた所（印 `root`）に、
外の呼び出しの実引数の継ぎ1つを積んだ積みで着く。 -/
example : ∃ a b af bf, Run exP (.ev .eval (.call 0 [.call 0 [.lit 1], .lit 1, .lit 2]) fr0 [])
    (.args .root 0 [some (.atom 1)] [] fr0 [.kont fr0 (.arg .eval 0 [] [.lit 1, .lit 2] .cat)])
    a b af bf :=
  ⟨_, _, _, _, .step Step.call (.step Step.argIn (.step Step.call (.step Step.argIn
    (.step Step.lit (.step Step.popKont (.step (Step.argOut trivial) (.refl _)))))))⟩

/-- そこからの1歩は無い：印 `root` の `f2 1` は、実引数だけでは `f2` の口2つが埋まらない。 -/
example (m : Move Int) (st' : St Int) :
    ¬ Step exP (.args .root 0 [some (.atom 1)] [] fr0
      [.kont fr0 (.arg .eval 0 [] [.lit 1, .lit 2] .cat)]) m st' :=
  stuck_root (fun hp => absurd hp.2 (by decide)) m st'

/-- `g 1` は、腕の値 `3 < 2` に、`g` の枠1つだけを積んだ積みで着く。 -/
example : ∃ n nf, RunOn exP [] (.ev .eval (.call 1 [.lit 1]) fr0 [])
    (.evB (.expr (.prim ltI (.lit 3) (.lit 2))) ⟨[.atom 1], rfl⟩
      [.frame 1 (⟨[.atom 1], rfl⟩ : Frame Int 1)]) (n + 1) n (nf + 1) nf :=
  arm_on_call_frame (P := exP) (f := 1) (w := [some (.atom 1)]) (sfr := [(.atom 1, .arg)])
    (p := .eval) (.cons (.lit 1) trivial (.lit 1) .nil) trivial rfl
    (.pick (x := .atom 1) (.prim (.var _) (.lit 0) rfl) (.here _)) []

/-- `lp 0`（`lp : x ? lp x`）：本体の根に置いた呼び出し `lp x` は枠を1つ積む。`lp 0` の走りには、
積みに枠が2つあり、積んだ枠が2つで取り出した枠が0の状態がある。 -/
example : ∃ (st : St Int) (a b af bf : Nat),
    Run exP (.ev .eval (.call 2 [.lit 0]) fr0 []) st a b af bf ∧ frames st.stk = 2 ∧ af = 2 ∧
      bf = 0 :=
  ⟨_, _, _, _, _,
    .step Step.call (.step Step.argIn (.step Step.lit (.step Step.popKont
      (.step (Step.argOut trivial) (.step (Step.enter (p := .eval) (f := 2) (sfr := [(.atom 0, .arg)]) trivial rfl)
        (.step Step.bodyExpr (.step Step.call (.step Step.argIn (.step Step.var
          (.step Step.popKont (.step (Step.argOut trivial)
            (.step (Step.enter (p := .eval) (f := 2) (sfr := [(.atom 0, .arg)]) trivial rfl) (.refl _))))))))))))),
    rfl, rfl, rfl⟩

/-- `add (pp 3)` を空の積みで走らせると、6 を持って空の積みへ戻る（大きい歩みの導出 `add_pp3` から）。 -/
example : ∃ n nf, Run rcP (.ev .eval (.call 0 [.call 1 [.lit 3]]) fr0 [])
    (.ret (some (.atom 6)) []) n n nf nf :=
  eval_run_nil add_pp3

/-- `add (pp 3)` の実引数 `pp 3`（受け方 `cat`）の答え `3 3` は、1歩 `argCat` で、要素2つとして読み終えた
値に置かれる。 -/
example : Step rcP (.resume (.arg .eval 0 [] [] .cat) (some (.seq [.atom 3, .atom 3])) fr0 []) .stay
    (.args .eval 0 [some (.atom 3), some (.atom 3)] [] fr0 []) :=
  Step.argCat rfl ((longB_iff _).mp rfl) rfl

/-- `add (pp 3)~` を空の積みで走らせると、6 を持って空の積みへ戻る（大きい歩みの導出 `add_pp3_tilde`
から）。 -/
example : ∃ n nf, Run rcP (.ev .eval (.call 0 [.postTilde (.call 1 [.lit 3])]) fr0 [])
    (.ret (some (.atom 6)) []) n n nf nf :=
  eval_run_nil add_pp3_tilde

/-- 枠 `frS`（席 a に並び `1 2`。`pa ~vs` の a で、前置 `~` で1項にして渡した器。どう来たかは模型の外）の
`add a` を空の積みで走らせると、a の並びが実引数の継ぎに戻った所の1歩 `argSeqLast` で、`!_` を持って
空の積みへ戻る。 -/
example : ∃ a b af bf, Run rcP (.ev .eval (.call 0 [.var ⟨0, by decide⟩]) frS []) (.ret none [])
    a b af bf :=
  ⟨_, _, _, _, .step Step.call (.step Step.argIn (.step Step.var (.step Step.popKont
    (.step (Step.argSeqLast (xs := [.atom 1, .atom 2]) ((longB_iff _).mp rfl) rfl (by decide))
      (.refl _)))))⟩

/-- `fst (m2 1)` の実引数 `m2 1`（受け方 `cat`）の答え（行 `1 2` と行 `3 4` の2階の並び）が実引数の継ぎに
戻った所からの1歩は無い（`argCat` の前提の、1階の並びが欠ける）。 -/
example (m : Move Int) (st' : St Int) :
    ¬ Step rcP (.resume (.arg .eval 4 [] [] .cat)
      (some (.seq [.seq [.atom 1, .atom 2], .seq [.atom 3, .atom 4]])) fr0 []) m st' :=
  stuck_cat (fun h => absurd h.2.2 (by decide)) m st'

/-- `sc (pp 3)` の実引数 `pp 3`（受け方 `cat`）の答え `3 3` が実引数の継ぎに戻った所からの1歩は無い
（`argCat` の前提の、呼ぶ関数が裸の口だけ、が欠ける）。 -/
example (m : Move Int) (st' : St Int) :
    ¬ Step rcP (.resume (.arg .eval 8 [] [] .cat) (some (.seq [.atom 3, .atom 3])) fr0 []) m st' :=
  stuck_cat (fun h => absurd h.1 (by decide)) m st'

/-- 枠 `frS` の `add a 5` で、a（受け方 `bare`）の並びが実引数の継ぎに戻った所からの1歩は無い
（`argSeqLast` の前提の、残りの実引数が無い、が欠ける）。 -/
example (m : Move Int) (st' : St Int) :
    ¬ Step rcP (.resume (.arg .eval 0 [] [.lit 5] .bare) (some (.seq [.atom 1, .atom 2])) frS [])
      m st' :=
  stuck_bare (fun h => by cases h.2.1) m st'

end StackExamples

end SignMath.Scope
