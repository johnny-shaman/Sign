import SignMath.Scope.Stack

/-!
# N. 枠を替える機械：末尾の呼び出しと while（Mathlib を使わない）

`Stack.lean` の1本の積みの機械に、末尾の呼び出しで積みの上の枠を替える1歩を入れた機械と、その上の
while を置く。`!_` は `Option` の `none`。
- 動き `MoveT` は、積みの機械の動き `one m` と、上の1つを替える `swap e e'`。替える1歩は、積んだ
  数・取り出した数・積んだ枠の数・取り出した枠の数の4つに1ずつ数える。
- 末尾の呼び出しに入る1歩 `TailEnter st m` は、枠を積む1歩（`enter`）のうち、積みのいちばん上が
  呼ぶ側の枠である物（`m.PushesFrame ∧ TopFrame st.stk`）。
- 1歩 `StepT` は2本。`keep` は `Step` の1歩のうち `TailEnter` でない物で、32 本の規則をそのまま
  持つ。`swap` は、`enter` と同じ前提（`p.Admits` と、席が余り無く置けること）で、上の枠を呼ばれた
  側の枠に替え、その本体に入る。席が置けない時の `short` は `keep` に残る（枠を積む1歩は `enter`
  だけ、`frame_push_enters`）。
- 走り `RunT`・`RunTOn` の添字は、積みの機械と同じ4つの数え（積んだ数・取り出した数・積んだ枠の
  数・取り出した枠の数）。`RunTOn P s` の各1歩の前提は、その1歩で取り出した後の
  積み（`st.stk.drop m.nPop`）が `s` の上にあること。だから `RunTOn P s` の走りは、`s` の項目を
  取り出さず、替えもしない。
- 呼ぶ側へ戻る `ReturnsT P s st r` は、積み `s` の頭で3つに分かれる。空か継ぎなら `s` へ戻り、
  数えは `n n nf nf`。呼び出しの枠なら、その下の `t` へ戻り、数えは `n (n + 1) nf (nf + 1)`。
- 印 root の不変 `St.RootInv`（`TopKont`・`Place.KontTop`・`Kont.KontTop`・`RootKonts`）。
- 自分を末尾で呼ぶ関数 `TailSelf`（式 `TailE`・本体 `TailB`）と、回っている間の形 `TailInv`（継ぎ
  `TailK`・積み `TailStk`）。
- 呼び出しの無い式（`Expr.CallFree`。呼び出しと後置 `~` の無い式）の値 `Expr.cfVal`（式の字面から
  読む関数）。
- 次の枠 `nextSeat ps w : Option (Option (Frame V n))`。値に並びがあるか、席の後ろに余りが出れば
  `none`。席が置けなければ `some none`。置ければ `some (some 枠)`。並びかどうかは `Bool` の関数と
  `if` で見る。
- 席の並びを最後の実引数に置いた呼び出しの形を見る `Bool` の関数 `seqLastB ps x us`：仮引数が裸の口
  だけで、呼び出しの無い実引数 `us` を周の枠 `x` で読んだ最初の並びの値が、最後の実引数の席の値で、
  長さの約束を満たし、前の値から `!_` を除いて数えた残りの口が2つ以上なら `true`（`seqLastGo`）。
- while `WhileR test upd`：`test x = some o` なら `o` で抜け（`exit`）、`upd x = some none` なら
  `!_` で抜け（`void`）、`upd x = some (some x')` なら `x'` で回る（`next`）。抜けずに回った枠の
  軌道 `Rounds`。
- 末尾の自分の呼び出しで回る本体の2つの形 `WhileForm`：1行 `g | f us` と、腕1つ `c : x` と既定の行
  `f us`。`g`・`c`・`x`・`us` に呼び出しは無く、席の条件は置かない。while の次の状態は
  `whileNext P f us x`。周の枠 `x` で `seqLastB` が `true` なら `some none`、ほかは
  `nextSeat (P f).params (us.map (·.cfVal x))`。

模型の範囲：
- Stack の機械の上に立ち、木に無い物は機械にも無い。
- 問1 の繋ぎ・後置 `~`・席の並びを最後の実引数に置いた呼び出しの規則の出どころと、長さの約束が立つ
  範囲と、規則を置かない所は、`Core.lean` の頭書きにある。替える機械は、それらを写した `Stack.lean`
  の1歩（`argCat`・`argSeqLast`・`tildeIn`・`tildeOut`）を `keep` にそのまま持つ。
- 末尾の呼び出しは、積みの上の枠を替える1歩で回す（問い「「while に畳んでも、積んだ分だけ取り
  出すを破らない」を N.5 の定理に起こしていい？」に U〔答え〕[2026-11-29 06:42:59 c05aba40]
  「起こす」）。
- 呼び出しが末尾なのは、実引数を読み終えた所 `args p f w [] fr s` で、`s` の頭が呼び出しの枠の時。
  そこで枠を積む1歩は無い（`frame_push_T`）。印が本体に入るのを許し、席が余り無く置ければ、そこに
  当たる1歩は `swap` だけ（`stepT_swap_iff`・`stepT_det`）。
  - 末尾になる所：本体の1行の根・手続きの最後の行・`&` の右・`|` の右・`@` の先の呼び出し・腕の
    値と残りの腕・既定の行と、これらの中の同じ位置。
  - 末尾にならない所：値の演算子の被演算子・`&` と `|` の左・手続きの最後でない行・枝の
    条件・実引数・`@` の先の式・行の根（空の積み）と、これらの中のどの位置も。
  - 末尾の位置でも席が置けなければ、`short` の1歩で `!_` を持って戻る。枠は置きも替えもしない。
- 仕様の V10 とは次の所で割れる。
  - 仕組み：仕様の V10 は、末尾の呼び出しを「ループで回す（トランポリン）」と書く。模型は、積みの
    上の枠を替える1歩で回す。
  - 決め方：V10 は返す所を意味で決める（行の答えが最後の呼び出しの答えそのものなら末尾）。模型は
    積みの形で決める。だから行の根の呼び出しは、V10 では返す所で、模型では替える枠が無いので末尾に
    ならない。
- 模型の式には、`,`・`;`・並置の合成・括り・id の節が無い。だから V10 の返す所のうち、`,`・`;`
  の辺、`(f x)`、`_ (f x)`、`f x _` は、模型では名指せない。模型には関数の値も無い
  （`bare_fn_void`）ので、V10 の「`|` の左が丸ごとの関数でも」の行の答えは、模型の外にある。
- 腕の値と既定の行が末尾であることは、`Stack.lean` と同じく、11-19 の枝の決め（問いと選択肢の文が
  主の Claude の物の問い「枝にも「潰すのは境目だけ」を当てる？」に U〔答え〕[2026-11-19 22:28:23 00bff48a]
  「枝にも当てる」）の側に立つ。仕様の V8 は鎖の読みで、最後でない枝の値を末尾でないとする。仕様の
  V10 の上限の値の節は、`tv`（`tv : n ?` ⏎ `⇥n > 0 : tv (n - 1)` ⏎ `⇥0`）を最後でない枝の再帰に
  挙げ、上限 10,000 で約 5000 段とする。模型では `tv` は `TailSelf` で、枠1つで回る（例の
  `tv_tailSelf`・`tail_head_stack`・`tail_one_frame` と、席の値が 3 の本体の入口から 2 の本体の
  入口へ替える1歩で着く走り）。
- 次の枠は毎周、末尾の実引数の値から `seat` で置き直す。末尾の呼び出しが実引数を1つ以上渡す時、
  その呼び出しが埋めない既定値の口と、`!_` が来た既定値の口は、その周も既定値になる。初めの枠でも、
  実引数が1つ以上あれば、実引数の来ない既定値の口が既定値になる。
- 1行の形 `g | f us` では、末尾の呼び出しは `|` の右にある。そこに置いた、既定値の口だけが開いた
  呼び出しを埋めるのは、`Stack.lean` が決まっていないと名指した所の、模型の側（`seat`）。腕の形では、
  末尾の呼び出しは既定の行にある。
- 末尾の実引数のせいで `!_` で抜けるのは、周の枠で `test` が `none` で、次の状態が `some none` の
  時。それは2つ。
  - 末尾の呼び出しが、席の並びを最後の実引数に置いた形の時（`seqLastB`。Core の
    `Eval.callSeqLast`）。周の枠の席の並びは、前置 `~` で1項にして渡した器（`pa ~vs` の a）で、どう
    来たかは模型の外（例の `clFr`）。枠が席の並びの出どころを持たないことで同じ規則が当たる形の名指しは、
    `Core.lean` の頭書きにある。
  - 次の席が置けない時（値に並びが無く、`seat` が `none`）。`!_` を除いた値の数が裸の口の数より
    少なければ、そうなる（`seat_none_of_few`。十分条件で、口のある関数は、実引数を1つも受けなければ
    （既定値の口だけでも）置けない。R107、`seat psD [] = none`）。
- 腕の形では、腕の値が `!_` の時も `exit` で `!_` になる。
- 入れない物：止まる・止まらないの下限（燃料・Rice）・打ち切り（V10 の深さと量）・アイドルと同じ
  実引数の輪（V12 のまだ）・末尾でない再帰の深さ・M 節・トランポリンの形・相互再帰と `@$f` で
  自分を呼ぶ形の while・参照の口と呼ぶ側の置き場・何本もの積み（chunkStack）・機械から導出を作る
  向き・導出を介さない機械どうしの写し・枝で決まる多相な返値。

このファイルの宣言は Mathlib を使わない。どの証明も `Classical.choice` を使わない（`#print axioms`
で確かめる）。次を示す。
- 定義 N.5(b)：1歩で積みが変わるのは上の1つだけで、積みの機械の1歩か、上の1つを替える
  1歩（`stepT_stack`）。`keep` の1歩は、末尾の呼び出しに入る1歩でない `Step` の
  1歩（`stepT_one_iff`）。替える1歩は、末尾の呼び出しに入る `enter` の1歩と同じ所から、積んだ
  項目を上の枠と替えた積みへ進む（`stepT_swap_iff`・`tailEnter_shape`）。取り出す1歩は、`ret` から
  上の1つを取り出す1歩か、替える1歩（`stepT_pop_cases`）。空の積みの上で答えを持つ状態からは、どの
  1歩も無い（`no_stepT_ret_nil`）。枠を積む1歩は、積みの頭が枠でない所で呼び出しに入る
  1歩だけ（`frame_push_T`）。`StepT` の1歩があるのは `Step` の1歩がある時だけなので、`Eval` が
  規則を置かない所では、替える機械も同じ所で止まる（`step_stepT`・`stepT_step`・
  `stepT_stuck_iff`）。
- 作り（作りの写し）：どの走りでも、積みの長さの差は積んだ数と取り出した数の差で、枠の数の差は
  積んだ枠の数と取り出した枠の数の差（`runT_length`・`runT_frames`）。だから、積み `s` の状態から
  答えを持って `s` へ戻る走りでは、どちらの数えでも積んだ数と取り出した数が等しい
  （`balT_of_ret`）。空の積みから始めたどの走りでも、取り出した数は積んだ数を超えず、枠の数でも
  同じ（`runT_pop_le`・`runT_popF_le`）。`s` の上の走りが `ret r s` を通れば、そこが走りの
  終わり（`runTOn_ret_last`）。
- 積み `s` の上から始めたどの走りも、次の3つのどれか（`runT_over_or_ret`）。2つ目と3つ目の数えは、
  そこまでの `s` の上の走りの数えと、その1歩の数えと、その後の走りの数えの足し合わせ。
  - `s` の項目を取り出さずに `s` の上に居る。
  - `s` の項目を初めて取り出す1歩の手前で `ret r s` を通る。
  - `s` の頭が呼び出しの枠で、積みがちょうど `s` の所で実引数を読み終え、その枠を替える1歩で取り
    出す。
- `s` の上の走りで、`s` の上の1歩（取り出した後の積みが `s` の上にある1歩）が無い所に着けば、同じ
  状態から始めた `s` の上のどの走りも、4つの数えのどれでも、そこまでの走りの数えを超えない
  （`runTOn_le_of_stop`）。`ret r s` と、`s` の頭の枠を替える1歩のある所は、そういう所なので、
  `runT_over_or_ret` の2つ目と3つ目は、どちらも1つ目と重ならない（`over_or_ret_pop_excl`・
  `over_or_ret_swap_excl`）。`s` の頭が呼び出しの枠で席が余り無く置ける、実引数を読み終えた所
  `args p f w [] fr s` からは、`s` の上の走りは1歩も進まない（`runTOn_tail_args_stays`）。
- 呼び出しごと：替える機械の1歩も、走っている枠の不変を保つ（`stepT_frameInv`・`runT_frameInv`）。
  替える枠は、呼ぶ側が走っていた枠そのもの（`swap_running`）。印 root の不変も
  保たれ（`stepT_rootInv`・`runT_rootInv`）、空の積みから走らせると、印 root の呼び出しはいつも
  継ぎの上で実引数を読む（`root_enter_on_kont`）。だから替える1歩は、印 eval の呼び出しにだけ
  起きる（`swap_at_eval`）。
- 決定性：1歩は1つに決まり（`stepT_det`）、同じ状態から始めたどの2つの走りも、片方がもう片方を
  延ばした物（`runT_prefix`）。
- N.5(b)（大きい歩みの導出から）：導出のある式は、印が求める物を満たせば、どの積みの上からでも、
  大きい歩みの答えを持って `ReturnsT` で呼ぶ側へ戻る（`eval_runT_at`・`evalArgs_runT_on`・
  `evalB_runT`・`evalArms_runT`。系に `evalArgs_runT`・`eval_runT`・`eval_runT_frame`・`body_returnsT`・
  `eval_runT_nil`）。実引数の並びの走りは、後ろに残りの実引数があっても同じ（`evalArgs_runT_on`）。
  空の積みで走らせると、積みの機械と同じ答えで空の積みへ戻り、空の積みへ答えを持って戻るどの走りの
  答えもそれ（`same_answer`）。
  - 釣り合い：替える1歩を1と1に数えるのは定義で、釣り合いは作り（`runT_length` と、始めと終わりの
    積み）から出る。導出が足すのは、走りが着くことと、その答えが大きい歩みの答えであること。
    中身で示すのは、替えても答えが変わらないこと（`same_answer`）と、回っている間は積みの枠の数が
    `s` の分より1つ多いままであること（`tail_head_stack`・`tail_one_frame`）。
  - 呼び出しは、積みの頭が枠でなければその上に枠を1つ積み（`call_on_frameT`）、枠ならその枠を
    替えて（`tail_call_swaps`）、本体に入る。席が置けなければ、実引数を読み終えた所からの1歩は印
    eval の `short` だけで（`short_only`）、呼び出しは `!_` を持って呼ぶ側へ戻る（`void_exit`）。
- 末尾の位置：`&` の左が値の時の右・`|` の左が `!_` の時の右・`@` の先が番地 `$f` の時の `f` の
  呼び出し・選びの道の着き先・最後でない行がどれも値の時の手続きの最後の行は、どれも外の式に入った
  時の積みのまま、継ぎを足さずに走り始める（`and_right_onT`・`or_right_onT`・`at_call_onT`・
  `arm_on_blockT`・`proc_last_onT`）。
- N.5(c)：`TailSelf` の関数 `f` の本体を、`f` の枠と `s` の真上で走らせ始めると、回っている間の形
  `TailInv` が保たれる（`stepT_tailInv`・`tailInv_run`）。本体に入るどの所でも、積みは `f` の
  枠1つと `s` で（`tail_head_stack`）、枠を積む1歩は無く（`tail_no_frame_push`）、`s` へ戻るまで、
  積みの枠の数は `s` の分より1つ多い（`tailStk_frames`・`tail_one_frame`）。止まらない走り
  （`lp 0`）にもそのまま当たる。
- N.5(d)：呼び出しの無い式の答えは、その字面から読んだ値（`cfVal_eval`）で、呼び出しの無い実引数の
  導出の値の並びは `us.map (·.cfVal fr)`（`evalArgs_cfVal`）。呼び出しの無い実引数 `us` では、周の枠
  `x` の `seqLastB` が `true` なのは、`f us` が `x` で席の並びを最後の実引数に置いた形（`SeqLast`）の
  時だけ（`seqLastB_iff`）。その時、`f us` の答えは `!_`（`seqLast_eval`）で、while の次の状態は
  `some none`（`whileNext_seqLast`）。`WhileForm` の関数は、自分を末尾で呼ぶだけで回る
  （`whileForm_tailSelf`）。`WhileForm` の本体では、周の枠の上の本体の答えを1度潰した物と、その枠から
  始めた while の答えが等しい（`body_while`・`while_body`）。呼び出しの答えは、
  `seat` で置いた枠を初めの状態にし、末尾の実引数の値から置いた枠を次の状態にして、`test` で抜ける
  while の答え。初めの席が置けなければ `!_`、初めの呼び出しが席の並びを最後の実引数に置いた形
  （`SeqLast`）なら `!_`（`call_while`。仮定は `WhileForm` だけ）。while の答えは、
  替える機械が本体を `f` の枠と `s` の真上で走らせて `s` へ渡す答えで、取り出した数と取り出した枠の
  数は、積んだ数と積んだ枠の数より1つ多い（`while_runT`）。
- N.4(d)：軌道の各点に、替える機械は同じ積みの上の本体の入口として、数えの釣り合った走りで
  着く（`round_runT`・`rounds_runT`）。
- N.5(e)：周の枠で `test` が `none` で（末尾の呼び出しへ進む時）、次の状態が `some none` なら
  （末尾の呼び出しが席の並びを最後の実引数に置いた形か、末尾の実引数の値に並びが無く次の席が置けない
  時）、while は次の周の本体に入らずに `!_` で抜ける（`while_void`）。`!_` を除いた値の数が裸の
  口の数より少なければ、席は置けない（`seat_none_of_few`。十分条件）。裸の口だけの関数で、値の数が口
  の数以下で、どれかが `!_` なら、席は置けない（`bare_void_seat`）。裸の口だけの関数で、末尾の実引数
  が口の数以下で、周の枠で `test` が `none` で、末尾の実引数の値が並びでなく、どれかが `!_` なら、
  while は `!_` で抜ける（`while_void_bare`）。
- 例：
  - `lp 0`（`lp : x ? lp x`）の1周：本体の入口から、`lp` の枠1つの積みの上の走りで実引数を読み終えた
    所に着き、そこからの替える1歩で同じ本体の入口に戻る（`lp_round`）。1周の4つの数えは 2・2・1・1
    で、その数えで本体の入口から同じ本体の入口に着く、`lp` の枠1つの積みの上の走りは無い。実引数を
    読み終えたその所からは、`lp` の枠1つの積みの上の走りは1歩も進まない。始めから走らせて、積んだ枠が
    2つ・取り出した枠が1つの走りで本体の入口に着く所では、積みは `lp` の枠1つ（積みの機械では、
    `Stack.lean` の例のとおり、積んだ枠が2つで取り出した枠が0の所で、積みの枠は2つ）。どの本体の
    入口でも、積みは `lp` の枠1つ。
  - `lp (3 < 2)` は、枠を1つも積まずに `!_` を持って空の積みへ戻り、実引数を読み終えた所からの1歩は
    `short` だけ。
  - `f2 (f2 1) 1 2` は、替える機械でも、積みの機械と同じ所（実引数の根 `f2 1` の実引数を読み終えた
    所）に着き、そこからの1歩は無い。
  - `sc`（`sc :` ⏎ `⇥⇥n` ⏎ `⇥⇥acc : 0` ⏎ `⇥? (n < 1 & acc) | sc (n - 1) (acc + n)`）の `sc m` は
    `tri m` で、`acc` の初めの値は既定値 0。`sc 3` は 6 で、`call_while` からも出る。軌道
    (3,0)→(2,3)→(1,5)→(0,6) は `rounds_runT` の3周。腕の形の `sc` も同じ答え。
  - `sc (3 < 2) 7` は 28：7 が裸の口 `n` を取り、`acc` は既定値 0 で、`!_` で抜けずに本体に
    入る。`seat psSc [none]` と `seat (.bare .nil) [none]` は `none`（席が置けない）。
  - `cnt 3`（`cnt : n ? (n < 0 & 0) | cnt ((n - 1) > 0)`）は `!_` で、while は
    `next`・`next`・`void` の順。`call_while` の → で、`cnt 3` の答えから、席の値が 3 の枠から始めた
    while の答え `!_` が出る。`cnt` の本体を `cnt` の枠1つの真上で走らせると、空の積みへ戻るまで、
    積みの枠は1つ。
  - `tv 3` は 0 で、替える機械でも 0 を持って空の積みへ戻る。`tv` は `TailSelf` で、席の値が 3 の
    本体の入口から、`tv` の枠1つの積みのまま、替える1歩で席の値が 2 の本体の入口に着く。どの本体の
    入口でも積みは `tv` の枠1つで、空の積みへ戻るまで、積みの枠は1つ。
  - `add (pp 3)` と `add (pp 3)~` は、替える機械でも 6 を持って空の積みへ戻る。枠 `frS` の `add a` は、
    1歩 `argSeqLast` で `!_` を持って空の積みへ戻る。
  - `cl`（`cl : a b c ? (a < 0 & 0) | cl (a - 1) c`、裸の口3つ）の、席 c に並び `2 3` を持つ周の枠
    `clFr` では、末尾の `cl (a - 1) c` は席の並びを最後の実引数に置いた形で（`seqLastB`。前の値は1つで、
    残りの口は2つ）、その答えは `!_`。while は `!_` で抜け、替える機械も本体から `!_` を持って空の
    積みへ戻る。c が 5 の周の枠では、末尾の実引数の値が2つで席が置けず、次の状態も `some none`。a が
    -1 の周の枠では、while は 0 で抜ける。
-/

namespace SignMath.Scope

/-! ## 機械 -/

/-- 替える機械の1歩の積みの動き。`one m` は積みの機械の動き `m`、`swap e e'` は上の1つ `e` を `e'`
に替える。 -/
inductive MoveT (V : Type) where
  | one (m : Move V)
  | swap (e e' : Ent V)

/-- 積んだ数。替える1歩は 1。 -/
def MoveT.nPush {V : Type} : MoveT V → Nat
  | .one m => m.nPush
  | .swap _ _ => 1

/-- 取り出した数。替える1歩は 1。 -/
def MoveT.nPop {V : Type} : MoveT V → Nat
  | .one m => m.nPop
  | .swap _ _ => 1

/-- 積んだ枠の数。替える1歩は、替えた後の項目が枠なら 1。 -/
def MoveT.nPushF {V : Type} : MoveT V → Nat
  | .one m => m.nPushF
  | .swap _ e' => e'.nFrame

/-- 取り出した枠の数。替える1歩は、替える前の項目が枠なら 1。 -/
def MoveT.nPopF {V : Type} : MoveT V → Nat
  | .one m => m.nPopF
  | .swap e _ => e.nFrame

/-- 動きが積みに当たる形。`one m` は積みの機械と同じで、`swap e e'` は上の1つ `e` を `e'` に替える。 -/
def MoveT.Acts {V : Type} : MoveT V → List (Ent V) → List (Ent V) → Prop
  | .one m, l, l' => m.Acts l l'
  | .swap e e', l, l' => ∃ t, l = e :: t ∧ l' = e' :: t

/-- 呼び出しの枠を積む動き。 -/
def Move.PushesFrame {V : Type} : Move V → Prop
  | .push (.frame _ _) => True
  | .push (.kont _ _) => False
  | .pop _ => False
  | .stay => False

/-- 積みのいちばん上が呼び出しの枠。 -/
def TopFrame {V : Type} : List (Ent V) → Prop
  | [] => False
  | .frame _ _ :: _ => True
  | .kont _ _ :: _ => False

/-- 末尾の呼び出しに入る1歩：枠を積む1歩のうち、積みのいちばん上が呼ぶ側の枠である物。 -/
def TailEnter {V : Type} (st : St V) (m : Move V) : Prop := m.PushesFrame ∧ TopFrame st.stk

/-- 定義 N.5(b)：替える機械の1歩（2本）。
- `keep`：`Step` の1歩のうち、末尾の呼び出しに入る1歩（`TailEnter`）でない物。32 本の
  規則をそのまま持つ。
- `swap`：`enter` と同じ前提（`p.Admits` と、席が余り無く置けること）で、積みの上の枠 `frame g gfr`
  を呼ばれた側の枠に替え、その本体に入る。
席が置けない時の `short` は `keep` に残る。 -/
inductive StepT {V : Type} (P : Prog V) : St V → MoveT V → St V → Prop
  | keep {st st' : St V} {m : Move V} :
      Step P st m st' → ¬ TailEnter st m → StepT P st (.one m) st'
  | swap {k : Nat} {p : Place} {f : FnName} {w : List (Option (Val V))} {fr : Frame V k}
      {g : FnName} {k' : Nat} {gfr : Frame V k'} {t : List (Ent V)} {sfr : List (Val V × Src)} :
      p.Admits (P f) w → (hs : seat (P f).params w = some (sfr, [])) →
      StepT P (.args p f w [] fr (.frame g gfr :: t)) (.swap (.frame g gfr) (.frame f (seatFrame hs)))
        (.evB (P f).body (seatFrame hs) (.frame f (seatFrame hs) :: t))

/-- 状態の積みを `s` に置き替える。 -/
def St.setStk {V : Type} : St V → List (Ent V) → St V
  | .ev p e fr _, s => .ev p e fr s
  | .evB b fr _, s => .evB b fr s
  | .args p f w as fr _, s => .args p f w as fr s
  | .ret r _, s => .ret r s
  | .resume κ r fr _, s => .resume κ r fr s

/-- 替える機械の走り。添字は、積んだ数・取り出した数・そのうち積んだ枠の数・取り出した枠の数。 -/
inductive RunT {V : Type} (P : Prog V) : St V → St V → Nat → Nat → Nat → Nat → Prop
  | refl (st : St V) : RunT P st st 0 0 0 0
  | step {st st' st'' : St V} {m : MoveT V} {a b af bf : Nat} :
      StepT P st m st' → RunT P st' st'' a b af bf →
        RunT P st st'' (m.nPush + a) (m.nPop + b) (m.nPushF + af) (m.nPopF + bf)

/-- `s` の上の走り：終わりの状態の積みは `s` の上にあり、各1歩は、その1歩で取り出した後の
積み（`st.stk.drop m.nPop`）が `s` の上にある。だから `s` の項目を取り出さず、替えもしない。 -/
inductive RunTOn {V : Type} (P : Prog V) (s : List (Ent V)) :
    St V → St V → Nat → Nat → Nat → Nat → Prop
  | refl {st : St V} : Over s st.stk → RunTOn P s st st 0 0 0 0
  | step {st st' st'' : St V} {m : MoveT V} {a b af bf : Nat} :
      StepT P st m st' → Over s (st.stk.drop m.nPop) → RunTOn P s st' st'' a b af bf →
        RunTOn P s st st'' (m.nPush + a) (m.nPop + b) (m.nPushF + af) (m.nPopF + bf)

/-- 答え `r` を持って呼ぶ側へ戻る走り。積み `s` の頭で3つに分かれる。
- 空か継ぎ：`s` の上を走って `ret r s` に着き、全部の数えでも枠だけの数えでも、積んだ数と取り
  出した数が等しい。
- 呼び出しの枠：その下の `t` の上を走って `ret r t` に着き、取り出した数と取り出した枠の数は、
  積んだ数と積んだ枠の数より1つ多い（`s` の頭の枠の分）。 -/
def ReturnsT {V : Type} (P : Prog V) : List (Ent V) → St V → Option (Val V) → Prop
  | [], st, r => ∃ n nf, RunTOn P [] st (.ret r []) n n nf nf
  | .kont fr κ :: t, st, r =>
      ∃ n nf, RunTOn P (.kont fr κ :: t) st (.ret r (.kont fr κ :: t)) n n nf nf
  | .frame _ _ :: t, st, r => ∃ n nf, RunTOn P t st (.ret r t) n (n + 1) nf (nf + 1)

/-! ## 印 root の不変 -/

/-- 積みのいちばん上が継ぎ。 -/
def TopKont {V : Type} : List (Ent V) → Prop
  | [] => False
  | .frame _ _ :: _ => False
  | .kont _ _ :: _ => True

/-- 印が積みに求める物。`eval` は何も求めず、`root` は積みのいちばん上が継ぎであることを求める。 -/
def Place.KontTop {V : Type} : Place → List (Ent V) → Prop
  | .eval, _ => True
  | .root, s => TopKont s

/-- 継ぎが、その下の積みに求める物。実引数・後置 `~`・`@` の先・`|` の左の継ぎは、持っている印の求める物を
求める。ほかの継ぎは何も求めない。 -/
def Kont.KontTop {V : Type} {k : Nat} : Kont V k → List (Ent V) → Prop
  | .arg p _ _ _ _, l => p.KontTop l
  | .tilde p, l => p.KontTop l
  | .callAt p _, l => p.KontTop l
  | .orR p _, l => p.KontTop l
  | _, _ => True

/-- 積みの各継ぎが、その継ぎの下の積みに、求める物（`Kont.KontTop`）を満たす。 -/
def RootKonts {V : Type} : List (Ent V) → Prop
  | [] => True
  | .frame _ _ :: l => RootKonts l
  | .kont _ κ :: l => κ.KontTop l ∧ RootKonts l

/-- 印 root の不変：式を走らせる状態と実引数を読む状態では、その印が積みに求める物を満たし、取り
出した継ぎを続ける状態では、その継ぎが積みに求める物を満たす。どの状態でも、積みの各継ぎが、その
下の積みに求める物を満たす（`RootKonts`）。 -/
def St.RootInv {V : Type} : St V → Prop
  | .ev p _ _ s => p.KontTop s ∧ RootKonts s
  | .args p _ _ _ _ s => p.KontTop s ∧ RootKonts s
  | .resume κ _ _ s => κ.KontTop s ∧ RootKonts s
  | .evB _ _ s => RootKonts s
  | .ret _ s => RootKonts s

section
variable {V : Type} {P : Prog V}

/-! ## 1歩の作り -/

/-- 定義 N.5(b)：1歩の積みの変わり方は、その1歩の動きのとおり。積みの機械の1歩か、上の1つを替える
1歩。 -/
theorem stepT_stack {st st' : St V} {m : MoveT V} (h : StepT P st m st') :
    m.Acts st.stk st'.stk := by
  cases h with
  | keep hs _ => exact step_stack hs
  | swap _ _ => exact ⟨_, rfl, rfl⟩

/-- 定義 N.5(b)：動き `one m` の1歩は、`Step` の1歩のうち、末尾の呼び出しに入る1歩でない物。 -/
theorem stepT_one_iff {st st' : St V} {m : Move V} :
    StepT P st (.one m) st' ↔ Step P st m st' ∧ ¬ TailEnter st m := by
  constructor
  · intro h
    cases h with
    | keep hs hn => exact ⟨hs, hn⟩
  · intro ⟨hs, hn⟩
    exact StepT.keep hs hn

/-- 末尾の呼び出しに入る `Step` の1歩は、積みの頭が呼ぶ側の枠 `frame g gfr` で実引数を読み終えた
所から、呼ばれた側の枠を積んで本体に入る `enter`。 -/
theorem tailEnter_shape {st st' : St V} {m : Move V} (h : Step P st m st') (ht : TailEnter st m) :
    ∃ (p : Place) (f : FnName) (w : List (Option (Val V))) (k : Nat) (fr : Frame V k) (g : FnName)
      (k' : Nat) (gfr : Frame V k') (t : List (Ent V)) (sfr : List (Val V × Src))
      (hs : seat (P f).params w = some (sfr, [])),
      p.Admits (P f) w ∧ st = .args p f w [] fr (.frame g gfr :: t) ∧
        m = .push (.frame f (seatFrame hs)) ∧
        st' = .evB (P f).body (seatFrame hs) (.frame f (seatFrame hs) :: .frame g gfr :: t) := by
  obtain ⟨hpf, htf⟩ := ht
  cases h
  case enter s _ hp hs =>
    cases s with
    | nil => exact False.elim htf
    | cons e t =>
      cases e with
      | frame g gfr => exact ⟨_, _, _, _, _, g, _, gfr, t, _, hs, hp, rfl, rfl, rfl⟩
      | kont _ _ => exact False.elim htf
  all_goals exact False.elim hpf

/-- 定義 N.5(b)：替える1歩 `swap e e'` は、積みの頭 `e` が枠で、枠 `e'` を積む `Step` の1歩がある
所にだけある。替えた後の状態は、その1歩の後の状態の積みを、`e` の下の `t` に `e'` を積んだ積みに
置き替えた物。 -/
theorem stepT_swap_iff {st st' : St V} {e e' : Ent V} :
    StepT P st (.swap e e') st' ↔
      ∃ st'', Step P st (.push e') st'' ∧ (Move.push e').PushesFrame ∧ TopFrame st.stk ∧
        ∃ t, st.stk = e :: t ∧ st' = st''.setStk (e' :: t) := by
  constructor
  · intro h
    cases h with
    | swap hp hs => exact ⟨_, Step.enter hp hs, trivial, trivial, _, rfl, rfl⟩
  · intro ⟨st'', hs, hpf, htf, t, ht, he⟩
    cases hs
    case enter s _ hp hs' =>
      change s = e :: t at ht
      subst ht
      subst he
      cases e with
      | frame g gfr => exact StepT.swap hp hs'
      | kont _ _ => exact False.elim htf
    all_goals exact False.elim hpf

/-- 定義 N.5(b)：取り出した数が 1 の1歩は、答えを持って戻る状態 `ret` から上の1つを取り出す1歩か、
積みの上の呼び出しの枠を呼ばれた側の枠に替える1歩。 -/
theorem stepT_pop_cases {st st' : St V} {m : MoveT V} (h : StepT P st m st') (hm : m.nPop = 1) :
    (∃ r e, m = .one (.pop e) ∧ st = .ret r (e :: st'.stk)) ∨
    (∃ (g : FnName) (k : Nat) (gfr : Frame V k) (f : FnName) (k' : Nat) (sf : Frame V k')
        (t : List (Ent V)),
      m = .swap (.frame g gfr) (.frame f sf) ∧ st.stk = .frame g gfr :: t ∧
        st'.stk = .frame f sf :: t) := by
  cases h with
  | @keep _ _ m hs _ =>
    cases m with
    | push _ => cases hm
    | stay => cases hm
    | pop e =>
      obtain ⟨r, hr⟩ := pop_only_ret hs
      exact Or.inl ⟨r, e, rfl, hr⟩
  | swap _ _ => exact Or.inr ⟨_, _, _, _, _, _, _, rfl, rfl, rfl⟩

/-- 定義 N.5(b)：空の積みの上で答えを持つ状態からは、どの1歩も無い。 -/
theorem no_stepT_ret_nil (r : Option (Val V)) (m : MoveT V) (st' : St V) :
    ¬ StepT P (.ret r []) m st' := by
  intro h
  cases h with
  | keep hs _ => exact no_step_ret_nil r _ _ hs

/-- 定義 N.5(b)：枠を積む1歩は、実引数を読み終えて呼び出しに入る1歩で、その所の積みの頭は枠でない。 -/
theorem frame_push_T {st st' : St V} {f : FnName} {k' : Nat} {fr' : Frame V k'}
    (h : StepT P st (.one (.push (.frame f fr'))) st') :
    (∃ (p : Place) (w : List (Option (Val V))) (k : Nat) (fr : Frame V k),
      st = .args p f w [] fr st.stk) ∧ ¬ TopFrame st.stk := by
  cases h with
  | keep hs hn => exact ⟨frame_push_enters hs, fun ht => hn ⟨trivial, ht⟩⟩

/-- `Step` の1歩がある状態からは、`StepT` の1歩もある。 -/
theorem step_stepT {st st' : St V} {m : Move V} (h : Step P st m st') :
    ∃ m' st'', StepT P st m' st'' := by
  have h0 := h
  cases h
  case enter s _ hp hs =>
    cases s with
    | nil => exact ⟨_, _, StepT.keep h0 (fun hh => by exact hh.2)⟩
    | cons e t =>
      cases e with
      | frame g gfr => exact ⟨_, _, StepT.swap hp hs⟩
      | kont _ _ => exact ⟨_, _, StepT.keep h0 (fun hh => by exact hh.2)⟩
  all_goals exact ⟨_, _, StepT.keep h0 (fun hh => by exact hh.1)⟩

/-- `StepT` の1歩がある状態からは、`Step` の1歩もある。 -/
theorem stepT_step {st st' : St V} {m : MoveT V} (h : StepT P st m st') :
    ∃ m' st'', Step P st m' st'' := by
  cases h with
  | keep hs _ => exact ⟨_, _, hs⟩
  | swap hp hs => exact ⟨_, _, Step.enter hp hs⟩

/-- 定義 N.5(b)：替える機械で1歩も進めない状態は、積みの機械で1歩も進めない状態と同じ。 -/
theorem stepT_stuck_iff {st : St V} :
    (∀ m st', ¬ StepT P st m st') ↔ (∀ m st', ¬ Step P st m st') := by
  constructor
  · intro h m st' hs
    obtain ⟨m', st'', h'⟩ := step_stepT hs
    exact h m' st'' h'
  · intro h m st' hs
    obtain ⟨m', st'', h'⟩ := stepT_step hs
    exact h m' st'' h'

/-! ## 作りの写し -/

/-- 1歩の動きの後の積みの長さに取り出した数を足すと、前の積みの長さに積んだ数を足した物。 -/
theorem moveT_length {m : MoveT V} {l l' : List (Ent V)} (h : m.Acts l l') :
    l'.length + m.nPop = l.length + m.nPush := by
  cases m with
  | one m =>
    cases m with
    | push e =>
      change l' = e :: l at h
      subst h
      rfl
    | pop e =>
      change l = e :: l' at h
      subst h
      rfl
    | stay =>
      change l' = l at h
      subst h
      rfl
  | swap e e' =>
    obtain ⟨t, h1, h2⟩ := h
    subst h1 h2
    rfl

/-- 1歩の動きの後の積みの枠の数に取り出した枠の数を足すと、前の積みの枠の数に積んだ枠の数を
足した物。 -/
theorem moveT_frames {m : MoveT V} {l l' : List (Ent V)} (h : m.Acts l l') :
    frames l' + m.nPopF = frames l + m.nPushF := by
  cases m with
  | one m =>
    cases m with
    | push e =>
      change l' = e :: l at h
      subst h
      show e.nFrame + frames l + 0 = frames l + e.nFrame
      rw [Nat.add_zero, Nat.add_comm]
    | pop e =>
      change l = e :: l' at h
      subst h
      show frames l' + e.nFrame = e.nFrame + frames l' + 0
      rw [Nat.add_zero, Nat.add_comm]
    | stay =>
      change l' = l at h
      subst h
      rfl
  | swap e e' =>
    obtain ⟨t, h1, h2⟩ := h
    subst h1 h2
    show e'.nFrame + frames t + e.nFrame = e.nFrame + frames t + e'.nFrame
    rw [Nat.add_comm e'.nFrame, Nat.add_assoc, Nat.add_comm e'.nFrame, ← Nat.add_assoc,
      Nat.add_comm (frames t)]

/-- 作り：どの走りでも、積みの長さの差は、積んだ数と取り出した数の差。 -/
theorem runT_length {st st' : St V} {a b af bf : Nat} (h : RunT P st st' a b af bf) :
    st'.stk.length + b = st.stk.length + a := by
  induction h with
  | refl _ => rfl
  | @step st₀ st₁ st₂ m a' b' af' bf' hs _ ih =>
    have hm := moveT_length (stepT_stack hs)
    calc st₂.stk.length + (m.nPop + b') = m.nPop + (st₂.stk.length + b') := Nat.add_left_comm _ _ _
      _ = m.nPop + (st₁.stk.length + a') := by rw [ih]
      _ = (st₁.stk.length + m.nPop) + a' := by rw [← Nat.add_assoc, Nat.add_comm m.nPop]
      _ = (st₀.stk.length + m.nPush) + a' := by rw [hm]
      _ = st₀.stk.length + (m.nPush + a') := Nat.add_assoc _ _ _

/-- 作り：どの走りでも、積みの中の枠の数の差は、積んだ枠の数と取り出した枠の数の差。 -/
theorem runT_frames {st st' : St V} {a b af bf : Nat} (h : RunT P st st' a b af bf) :
    frames st'.stk + bf = frames st.stk + af := by
  induction h with
  | refl _ => rfl
  | @step st₀ st₁ st₂ m a' b' af' bf' hs _ ih =>
    have hm := moveT_frames (stepT_stack hs)
    calc frames st₂.stk + (m.nPopF + bf') = m.nPopF + (frames st₂.stk + bf') := Nat.add_left_comm _ _ _
      _ = m.nPopF + (frames st₁.stk + af') := by rw [ih]
      _ = (frames st₁.stk + m.nPopF) + af' := by rw [← Nat.add_assoc, Nat.add_comm m.nPopF]
      _ = (frames st₀.stk + m.nPushF) + af' := by rw [hm]
      _ = frames st₀.stk + (m.nPushF + af') := Nat.add_assoc _ _ _

/-- 作り：積みが `s` の状態から、答えを持って `s` へ戻る走りは、全部の数えでも枠だけの数えでも、
積んだ数と取り出した数が等しい。 -/
theorem balT_of_ret {s : List (Ent V)} {st : St V} {r : Option (Val V)} {c d cf df : Nat}
    (h : RunT P st (.ret r s) c d cf df) (hs : st.stk = s) : d = c ∧ df = cf := by
  have hl : s.length + d = s.length + c := by
    have h' := runT_length h
    rw [hs] at h'
    exact h'
  have hf : frames s + df = frames s + cf := by
    have h' := runT_frames h
    rw [hs] at h'
    exact h'
  exact ⟨Nat.add_left_cancel hl, Nat.add_left_cancel hf⟩

/-- 作り：空の積みから始めたどの走りでも、取り出した数は積んだ数を超えない。 -/
theorem runT_pop_le {st st' : St V} {a b af bf : Nat} (h : RunT P st st' a b af bf)
    (h0 : st.stk = []) : b ≤ a := by
  have hl := runT_length h
  rw [h0] at hl
  exact Nat.le.intro ((Nat.add_comm b _).trans (hl.trans (Nat.zero_add a)))

/-- 作り：空の積みから始めたどの走りでも、取り出した枠の数は積んだ枠の数を超えない。 -/
theorem runT_popF_le {st st' : St V} {a b af bf : Nat} (h : RunT P st st' a b af bf)
    (h0 : st.stk = []) : bf ≤ af := by
  have hl := runT_frames h
  rw [h0] at hl
  exact Nat.le.intro ((Nat.add_comm bf _).trans (hl.trans (Nat.zero_add af)))

/-! ## 走りの道具 -/

/-- 上からいくつか取り出した後の積みが `s` の上なら、取り出す前の積みも `s` の上。 -/
theorem over_of_drop {s : List (Ent V)} :
    ∀ (n : Nat) {l : List (Ent V)}, Over s (l.drop n) → Over s l
  | 0, _, h => h
  | _ + 1, [], h => h
  | n + 1, e :: _, h => over_cons e (over_of_drop n h)

/-- 1歩で取り出した後の積みが `s` の上なら、1歩の後の積みも `s` の上。 -/
theorem stepT_over_next {s : List (Ent V)} {st st' : St V} {m : MoveT V} (h : StepT P st m st')
    (ho : Over s (st.stk.drop m.nPop)) : Over s st'.stk := by
  have hm := stepT_stack h
  cases m with
  | one m =>
    cases m with
    | push e =>
      change st'.stk = e :: st.stk at hm
      rw [hm]
      exact over_cons e ho
    | pop e =>
      change st.stk = e :: st'.stk at hm
      rw [hm] at ho
      exact ho
    | stay =>
      change st'.stk = st.stk at hm
      rw [hm]
      exact ho
  | swap e e' =>
    obtain ⟨t, h1, h2⟩ := hm
    rw [h1] at ho
    rw [h2]
    exact over_cons e' ho

/-- `s` の上の走りは、同じ数えの走り。 -/
theorem RunTOn.toRun {s : List (Ent V)} {st st' : St V} {a b af bf : Nat}
    (h : RunTOn P s st st' a b af bf) : RunT P st st' a b af bf := by
  induction h with
  | refl _ => exact RunT.refl _
  | step hs _ _ ih => exact RunT.step hs ih

/-- `s` の上の走りの始めの積みは、`s` の上にある。 -/
theorem RunTOn.start_over {s : List (Ent V)} {st st' : St V} {a b af bf : Nat}
    (h : RunTOn P s st st' a b af bf) : Over s st.stk := by
  cases h with
  | refl ho => exact ho
  | step _ ho _ => exact over_of_drop _ ho

/-- `s` の上の走りの終わりの積みは、`s` の上にある。 -/
theorem RunTOn.end_over {s : List (Ent V)} {st st' : St V} {a b af bf : Nat}
    (h : RunTOn P s st st' a b af bf) : Over s st'.stk := by
  induction h with
  | refl ho => exact ho
  | step _ _ _ ih => exact ih

/-- 積み `e :: s` の上の走りは、`s` の上の走り。 -/
theorem RunTOn.weaken {e : Ent V} {s : List (Ent V)} {st st' : St V} {a b af bf : Nat}
    (h : RunTOn P (e :: s) st st' a b af bf) : RunTOn P s st st' a b af bf := by
  induction h with
  | refl ho => exact RunTOn.refl (over_weaken ho)
  | step hs ho _ ih => exact RunTOn.step hs (over_weaken ho) ih

/-- 数えの添字を、等しい数に置き替える。 -/
theorem RunTOn.cast {s : List (Ent V)} {st st' : St V} {a b af bf a' b' af' bf' : Nat}
    (h : RunTOn P s st st' a b af bf) (ha : a = a') (hb : b = b') (haf : af = af')
    (hbf : bf = bf') : RunTOn P s st st' a' b' af' bf' := by
  subst ha hb haf hbf
  exact h

/-- `s` の上の2つの走りを繋いだ物は、`s` の上の走り。数えは足し合わせ。 -/
theorem RunTOn.trans {s : List (Ent V)} {st₁ st₂ st₃ : St V} {a b af bf a' b' af' bf' : Nat}
    (h₁ : RunTOn P s st₁ st₂ a b af bf) (h₂ : RunTOn P s st₂ st₃ a' b' af' bf') :
    RunTOn P s st₁ st₃ (a + a') (b + b') (af + af') (bf + bf') := by
  induction h₁ with
  | refl _ =>
    rw [Nat.zero_add, Nat.zero_add, Nat.zero_add, Nat.zero_add]
    exact h₂
  | step hs ho _ ih =>
    rw [Nat.add_assoc, Nat.add_assoc, Nat.add_assoc, Nat.add_assoc]
    exact RunTOn.step hs ho (ih h₂)

/-- 積みを変えない `Step` の1歩は、替える機械の1歩。 -/
theorem stepT_stay {st st' : St V} (h : Step P st .stay st') : StepT P st (.one .stay) st' :=
  StepT.keep h (fun hh => hh.1)

/-- 継ぎを積む `Step` の1歩は、替える機械の1歩。 -/
theorem stepT_pushK {st st' : St V} {k : Nat} {fr : Frame V k} {κ : Kont V k}
    (h : Step P st (.push (.kont fr κ)) st') : StepT P st (.one (.push (.kont fr κ))) st' :=
  StepT.keep h (fun hh => hh.1)

/-- 取り出す `Step` の1歩は、替える機械の1歩。 -/
theorem stepT_pop {st st' : St V} {e : Ent V} (h : Step P st (.pop e) st') :
    StepT P st (.one (.pop e)) st' :=
  StepT.keep h (fun hh => hh.1)

/-- 歩まない走りは、数えの釣り合った `s` の上の走り。 -/
theorem balT_refl {s : List (Ent V)} {st : St V} (h : Over s st.stk) :
    ∃ n nf, RunTOn P s st st n n nf nf := ⟨0, 0, RunTOn.refl h⟩

/-- 数えの釣り合った `s` の上の2つの走りを繋いだ物も、数えが釣り合う。 -/
theorem balT_trans {s : List (Ent V)} {st₁ st₂ st₃ : St V}
    (h₁ : ∃ n nf, RunTOn P s st₁ st₂ n n nf nf) (h₂ : ∃ n nf, RunTOn P s st₂ st₃ n n nf nf) :
    ∃ n nf, RunTOn P s st₁ st₃ n n nf nf := by
  obtain ⟨n, nf, h₁⟩ := h₁
  obtain ⟨n', nf', h₂⟩ := h₂
  exact ⟨n + n', nf + nf', h₁.trans h₂⟩

/-- 積みを変えない1歩の後ろに数えの釣り合った走りを繋いでも、数えが釣り合う。 -/
theorem balT_stay {s : List (Ent V)} {st st' st'' : St V} (h0 : Over s st.stk)
    (h : Step P st .stay st') (h₂ : ∃ n nf, RunTOn P s st' st'' n n nf nf) :
    ∃ n nf, RunTOn P s st st'' n n nf nf := by
  obtain ⟨n, nf, h₂⟩ := h₂
  exact ⟨n, nf, (RunTOn.step (stepT_stay h) h0 h₂).cast (Nat.zero_add n) (Nat.zero_add n)
    (Nat.zero_add nf) (Nat.zero_add nf)⟩

/-- 継ぎを1つ積む1歩の後ろに、その継ぎの上で数えの釣り合った、答えを持ってその継ぎの上へ戻る走りを
繋ぎ、継ぎを取り出すと、`s` の上の数えの釣り合った走りで、その継ぎを続ける状態に着く。 -/
theorem balT_kont {s : List (Ent V)} {st₀ st₁ : St V} {k : Nat} {fr : Frame V k} {κ : Kont V k}
    {r : Option (Val V)} (h0 : Over s st₀.stk) (hpush : Step P st₀ (.push (.kont fr κ)) st₁)
    (h : ∃ n nf, RunTOn P (.kont fr κ :: s) st₁ (.ret r (.kont fr κ :: s)) n n nf nf) :
    ∃ n nf, RunTOn P s st₀ (.resume κ r fr s) n n nf nf := by
  obtain ⟨n, nf, h⟩ := h
  have h1 : RunTOn P s st₀ st₁ 1 0 0 0 :=
    RunTOn.step (stepT_pushK hpush) h0 (RunTOn.refl (over_weaken h.start_over))
  have h3 : RunTOn P s (.ret r (.kont fr κ :: s)) (.resume κ r fr s) 0 1 0 0 :=
    RunTOn.step (stepT_pop Step.popKont) (over_self s) (RunTOn.refl (over_self s))
  exact ⟨n + 1, nf, ((h1.trans h.weaken).trans h3).cast (by rw [Nat.add_zero, Nat.add_comm])
    (by rw [Nat.zero_add]) (by rw [Nat.add_zero, Nat.zero_add]) (by rw [Nat.add_zero, Nat.zero_add])⟩

/-- `balT_kont` の、継ぎの上へ戻る走りを `ReturnsT` で書いた形。 -/
theorem balT_kontT {s : List (Ent V)} {st₀ st₁ : St V} {k : Nat} {fr : Frame V k} {κ : Kont V k}
    {r : Option (Val V)} (h0 : Over s st₀.stk) (hpush : Step P st₀ (.push (.kont fr κ)) st₁)
    (h : ReturnsT P (.kont fr κ :: s) st₁ r) :
    ∃ n nf, RunTOn P s st₀ (.resume κ r fr s) n n nf nf :=
  balT_kont h0 hpush h

/-- `s` の上の数えの釣り合った走りで `ret r s` に着けば、`ReturnsT` で呼ぶ側へ戻る。`s` の頭が
枠なら、その枠を取り出す1歩を後ろに足す。 -/
theorem returnsT_of_ret {s : List (Ent V)} {st : St V} {r : Option (Val V)}
    (h : ∃ n nf, RunTOn P s st (.ret r s) n n nf nf) : ReturnsT P s st r := by
  match s, h with
  | [], h => exact h
  | .kont _ _ :: _, h => exact h
  | .frame g fr :: t, ⟨n, nf, h⟩ =>
    have h2 : RunTOn P t (.ret r (.frame g fr :: t)) (.ret r t) 0 1 0 1 :=
      RunTOn.step (stepT_pop Step.popFrame) (over_self t) (RunTOn.refl (over_self t))
    exact ⟨n, nf, (h.weaken.trans h2).cast (Nat.add_zero n) rfl (Nat.add_zero nf) rfl⟩

/-- `s` の上の数えの釣り合った走りの後ろに `ReturnsT` の走りを繋いだ物も、`ReturnsT`。 -/
theorem returnsT_prefix {s : List (Ent V)} {st st' : St V} {r : Option (Val V)}
    (h₁ : ∃ n nf, RunTOn P s st st' n n nf nf) (h₂ : ReturnsT P s st' r) : ReturnsT P s st r := by
  match s, h₁, h₂ with
  | [], h₁, h₂ => exact balT_trans h₁ h₂
  | .kont _ _ :: _, h₁, h₂ => exact balT_trans h₁ h₂
  | .frame _ _ :: _, ⟨n, nf, h₁⟩, ⟨m, mf, h₂⟩ => exact ⟨n + m, nf + mf, h₁.weaken.trans h₂⟩

/-- 積みを変えない1歩の後ろに `ReturnsT` の走りを繋いだ物も、`ReturnsT`。 -/
theorem returnsT_stay {s : List (Ent V)} {st st' : St V} {r : Option (Val V)}
    (h : Step P st .stay st') (h0 : Over s st.stk) (h1 : Over s st'.stk) (h₂ : ReturnsT P s st' r) :
    ReturnsT P s st r :=
  returnsT_prefix (balT_stay h0 h (balT_refl h1)) h₂

/-- 実引数を読み終えた所 `args p f w [] fr s` で、印が本体に入るのを許し、席が余り無く置け、どの
積みの上でも本体が `ReturnsT` で戻るなら、呼び出しも `ReturnsT` で戻る。`s` の頭が枠なら替える
1歩で、そうでなければ枠を積む1歩で本体に入る。 -/
theorem returnsT_enter {k : Nat} {fr : Frame V k} {p : Place} {f : FnName}
    {w : List (Option (Val V))} {sfr : List (Val V × Src)} {r : Option (Val V)}
    (hp : p.Admits (P f) w) (hs : seat (P f).params w = some (sfr, []))
    (hb : ∀ s', ReturnsT P s' (.evB (P f).body (seatFrame hs) s') r) (s : List (Ent V)) :
    ReturnsT P s (.args p f w [] fr s) r := by
  match s with
  | [] =>
    obtain ⟨n, nf, h⟩ := hb (.frame f (seatFrame hs) :: [])
    have h1 : RunTOn P [] (.args p f w [] fr []) (.evB (P f).body (seatFrame hs)
        (.frame f (seatFrame hs) :: [])) 1 0 1 0 :=
      RunTOn.step (StepT.keep (Step.enter hp hs) (fun hh => by exact hh.2)) (over_self _)
        (RunTOn.refl (over_cons _ (over_self _)))
    exact ⟨n + 1, nf + 1, (h1.trans h).cast (Nat.add_comm 1 n) (Nat.zero_add _) (Nat.add_comm 1 nf)
      (Nat.zero_add _)⟩
  | .kont fr' κ :: t =>
    obtain ⟨n, nf, h⟩ := hb (.frame f (seatFrame hs) :: .kont fr' κ :: t)
    have h1 : RunTOn P (.kont fr' κ :: t) (.args p f w [] fr (.kont fr' κ :: t))
        (.evB (P f).body (seatFrame hs) (.frame f (seatFrame hs) :: .kont fr' κ :: t)) 1 0 1 0 :=
      RunTOn.step (StepT.keep (Step.enter hp hs) (fun hh => by exact hh.2)) (over_self _)
        (RunTOn.refl (over_cons _ (over_self _)))
    exact ⟨n + 1, nf + 1, (h1.trans h).cast (Nat.add_comm 1 n) (Nat.zero_add _) (Nat.add_comm 1 nf)
      (Nat.zero_add _)⟩
  | .frame g gfr :: t =>
    obtain ⟨n, nf, h⟩ := hb (.frame f (seatFrame hs) :: t)
    have h1 : RunTOn P t (.args p f w [] fr (.frame g gfr :: t))
        (.evB (P f).body (seatFrame hs) (.frame f (seatFrame hs) :: t)) 1 1 1 1 :=
      RunTOn.step (StepT.swap hp hs) (over_self _)
        (RunTOn.refl (over_cons _ (over_self _)))
    exact ⟨1 + n, 1 + nf, (h1.trans h).cast rfl rfl rfl rfl⟩

/-! ## 積みの機械との差：取り出すのは ret からか、替える1歩 -/

/-- 作り：積み `s` の上から始めたどの走りも、次の3つのどれか。2つ目と3つ目の4つの数えは、そこまでの
`s` の上の走りの数えと、その1歩の数えと、その後の走りの数えの足し合わせ。
- `s` の項目を取り出さず、替えもせずに `s` の上を走る（`RunTOn P s`）。
- `s` の項目を初めて取り出す1歩の手前で `ret r s` を通る。そこまでは `s` の上の走りで、次の1歩が
  `s` の頭を取り出す。
- `s` の頭が呼び出しの枠で、積みがちょうど `s` の、実引数を読み終えた所 `args p f w [] fr s` を
  通り、そこから `s` の頭の枠を替える1歩で取り出す。 -/
theorem runT_over_or_ret {s : List (Ent V)} {st st' : St V} {a b af bf : Nat}
    (h : RunT P st st' a b af bf) : Over s st.stk →
      RunTOn P s st st' a b af bf ∨
      (∃ (r : Option (Val V)) (e : Ent V) (st₁ : St V) (c d cf df c' d' cf' df' : Nat),
        RunTOn P s st (.ret r s) c d cf df ∧ StepT P (.ret r s) (.one (.pop e)) st₁ ∧
        RunT P st₁ st' c' d' cf' df' ∧
        a = c + c' ∧ b = d + (1 + d') ∧ af = cf + cf' ∧ bf = df + (e.nFrame + df')) ∨
      (∃ (p : Place) (f : FnName) (w : List (Option (Val V))) (k : Nat) (fr : Frame V k)
         (g : FnName) (k' : Nat) (gfr : Frame V k') (t : List (Ent V)) (e' : Ent V) (st₁ : St V)
         (c d cf df c' d' cf' df' : Nat),
        s = .frame g gfr :: t ∧ RunTOn P s st (.args p f w [] fr s) c d cf df ∧
        StepT P (.args p f w [] fr s) (.swap (.frame g gfr) e') st₁ ∧
        RunT P st₁ st' c' d' cf' df' ∧
        a = c + (1 + c') ∧ b = d + (1 + d') ∧ af = cf + (e'.nFrame + cf') ∧
          bf = df + (1 + df')) := by
  induction h with
  | refl _ => exact fun ho => Or.inl (RunTOn.refl ho)
  | @step st₀ st₁ st₂ m a' b' af' bf' hs hr ih =>
    intro ho
    have keep : Over s (st₀.stk.drop m.nPop) →
        RunTOn P s st₀ st₂ (m.nPush + a') (m.nPop + b') (m.nPushF + af') (m.nPopF + bf') ∨
        (∃ (r : Option (Val V)) (e : Ent V) (st₃ : St V) (c d cf df c' d' cf' df' : Nat),
          RunTOn P s st₀ (.ret r s) c d cf df ∧ StepT P (.ret r s) (.one (.pop e)) st₃ ∧
          RunT P st₃ st₂ c' d' cf' df' ∧
          m.nPush + a' = c + c' ∧ m.nPop + b' = d + (1 + d') ∧ m.nPushF + af' = cf + cf' ∧
            m.nPopF + bf' = df + (e.nFrame + df')) ∨
        (∃ (p : Place) (f : FnName) (w : List (Option (Val V))) (k : Nat) (fr : Frame V k)
           (g : FnName) (k' : Nat) (gfr : Frame V k') (t : List (Ent V)) (e' : Ent V) (st₃ : St V)
           (c d cf df c' d' cf' df' : Nat),
          s = .frame g gfr :: t ∧ RunTOn P s st₀ (.args p f w [] fr s) c d cf df ∧
          StepT P (.args p f w [] fr s) (.swap (.frame g gfr) e') st₃ ∧
          RunT P st₃ st₂ c' d' cf' df' ∧
          m.nPush + a' = c + (1 + c') ∧ m.nPop + b' = d + (1 + d') ∧
            m.nPushF + af' = cf + (e'.nFrame + cf') ∧ m.nPopF + bf' = df + (1 + df')) := by
      intro h1
      rcases ih (stepT_over_next hs h1) with h2 |
          ⟨r, e, st₃, c, d, cf, df, c', d', cf', df', h2, h3, h4, ea, eb, eaf, ebf⟩ |
          ⟨p, f, w, k, fr, g, k', gfr, t, e', st₃, c, d, cf, df, c', d', cf', df', hst, h2, h3, h4,
            ea, eb, eaf, ebf⟩
      · exact Or.inl (RunTOn.step hs h1 h2)
      · refine Or.inr (Or.inl ⟨r, e, st₃, _, _, _, _, c', d', cf', df', RunTOn.step hs h1 h2, h3, h4,
          ?_, ?_, ?_, ?_⟩)
        · rw [ea, Nat.add_assoc]
        · rw [eb, Nat.add_assoc]
        · rw [eaf, Nat.add_assoc]
        · rw [ebf, Nat.add_assoc]
      · refine Or.inr (Or.inr ⟨p, f, w, k, fr, g, k', gfr, t, e', st₃, _, _, _, _, c', d', cf', df',
          hst, RunTOn.step hs h1 h2, h3, h4, ?_, ?_, ?_, ?_⟩)
        · rw [ea, Nat.add_assoc]
        · rw [eb, Nat.add_assoc]
        · rw [eaf, Nat.add_assoc]
        · rw [ebf, Nat.add_assoc]
    have hm := stepT_stack hs
    cases m with
    | one m =>
      cases m with
      | push e => exact keep ho
      | stay => exact keep ho
      | pop e =>
        change st₀.stk = e :: st₁.stk at hm
        obtain ⟨t, ht⟩ := ho
        cases t with
        | nil =>
          obtain ⟨r, hr0⟩ := pop_only_ret (stepT_one_iff.mp hs).1
          have hs' : e :: st₁.stk = s := hm.symm.trans ht
          subst hr0
          have hs2 : StepT P (.ret r s) (.one (.pop e)) st₁ := by
            rw [← hs']
            exact hs
          refine Or.inr (Or.inl ⟨r, e, st₁, 0, 0, 0, 0, a', b', af', bf', ?_, hs2, hr, rfl,
            (Nat.zero_add _).symm, rfl, (Nat.zero_add _).symm⟩)
          rw [hs']
          exact RunTOn.refl (over_self s)
        | cons e₀ t' =>
          have h2 : e :: st₁.stk = e₀ :: (t' ++ s) := hm.symm.trans ht
          exact keep (by rw [hm]; exact ⟨t', (List.cons.inj h2).2⟩)
    | swap e e' =>
      obtain ⟨u, h1, h2⟩ := hm
      obtain ⟨t, ht⟩ := ho
      cases t with
      | nil =>
        cases hs with
        | @swap k p f w fr g k' gfr t₀ sfr hp hsx =>
          have hs0 : (Ent.frame g gfr :: t₀) = s := ht
          subst hs0
          exact Or.inr (Or.inr ⟨p, f, w, k, fr, g, k', gfr, t₀, _, _, 0, 0, 0, 0, a', b', af', bf',
            rfl, RunTOn.refl (over_self _), StepT.swap hp hsx, hr, (Nat.zero_add _).symm,
            (Nat.zero_add _).symm, (Nat.zero_add _).symm, (Nat.zero_add _).symm⟩)
      | cons e₀ t' =>
        have h3 : e :: u = e₀ :: (t' ++ s) := h1.symm.trans ht
        have hu := (List.cons.inj h3).2
        exact keep (by rw [h1]; exact ⟨t', hu⟩)

/-- 作り：積み `s` の頭が呼び出しの枠で、席が余り無く置ける時、実引数を読み終えた所
`args p f w [] fr s` から始めた `s` の上の走りは、1歩も進まない。 -/
theorem runTOn_tail_args_stays {p : Place} {f : FnName} {w : List (Option (Val V))} {k : Nat}
    {fr : Frame V k} {g : FnName} {k' : Nat} {gfr : Frame V k'} {t : List (Ent V)}
    {sfr : List (Val V × Src)} (hseat : seat (P f).params w = some (sfr, [])) {st' : St V}
    {a b af bf : Nat}
    (h : RunTOn P (.frame g gfr :: t) (.args p f w [] fr (.frame g gfr :: t)) st' a b af bf) :
    st' = .args p f w [] fr (.frame g gfr :: t) ∧ a = 0 ∧ b = 0 ∧ af = 0 ∧ bf = 0 := by
  cases h with
  | refl _ => exact ⟨rfl, rfl, rfl, rfl, rfl⟩
  | step hst ho _ =>
    exfalso
    cases hst with
    | keep hs' hn =>
      cases hs' with
      | enter _ _ => exact hn ⟨trivial, trivial⟩
      | short hn' =>
        rw [hseat] at hn'
        cases hn'
    | swap _ _ => exact not_over_cons _ _ ho

/-- 作り：`s` の上の走りが、答えを持って `s` へ戻る状態 `ret r s` を通れば、そこが走りの終わり。 -/
theorem runTOn_ret_last {s : List (Ent V)} {r : Option (Val V)} {st' : St V} {a b af bf : Nat}
    (h : RunTOn P s (.ret r s) st' a b af bf) : st' = .ret r s := by
  cases h with
  | refl _ => rfl
  | step hs _ hr =>
    exfalso
    cases hs with
    | keep hs' _ =>
      cases hs' with
      | popKont => exact not_over_cons _ _ hr.start_over
      | popFrame => exact not_over_cons _ _ hr.start_over

/-! ## 走っている枠 -/

/-- 替える機械の1歩は、走っている枠の不変を保つ。 -/
theorem stepT_frameInv {base : Σ k, Frame V k} {st st' : St V} {m : MoveT V}
    (h : StepT P st m st') (hi : st.FrameInv base) : st'.FrameInv base := by
  cases h with
  | keep hs _ => exact step_frameInv hs hi
  | swap _ _ => exact ⟨rfl, hi.2⟩

/-- 替える機械の走りは、走っている枠の不変を保つ。 -/
theorem runT_frameInv {base : Σ k, Frame V k} {st st' : St V} {a b af bf : Nat}
    (h : RunT P st st' a b af bf) : st.FrameInv base → st'.FrameInv base := by
  induction h with
  | refl _ => exact id
  | step hs _ ih => exact fun hi => ih (stepT_frameInv hs hi)

/-- 呼び出しごと：替える枠は、呼ぶ側が走っていた枠そのもの。走っている枠の不変の下で、積みの頭が枠
`frame g gfr` の所で実引数を読み終えた状態の枠 `fr` は、その枠の席 `gfr`。 -/
theorem swap_running {base : Σ k, Frame V k} {k : Nat} {p : Place} {f : FnName}
    {w : List (Option (Val V))} {fr : Frame V k} {g : FnName} {k' : Nat} {gfr : Frame V k'}
    {t : List (Ent V)} (hi : (St.args p f w [] fr (.frame g gfr :: t)).FrameInv base) :
    (⟨k, fr⟩ : Σ k, Frame V k) = ⟨k', gfr⟩ := hi.1

/-! ## 決定性 -/

/-- 決定性：1歩は1つに決まる（動きも次の状態も）。 -/
theorem stepT_det {st st₁ st₂ : St V} {m₁ m₂ : MoveT V}
    (h₁ : StepT P st m₁ st₁) (h₂ : StepT P st m₂ st₂) : m₁ = m₂ ∧ st₁ = st₂ := by
  cases h₁ with
  | keep hs₁ hn₁ =>
    cases h₂ with
    | keep hs₂ _ =>
      obtain ⟨hm, he⟩ := step_det hs₁ hs₂
      exact ⟨congrArg MoveT.one hm, he⟩
    | swap hp hs =>
      obtain ⟨hm, _⟩ := step_det hs₁ (Step.enter hp hs)
      subst hm
      exact (hn₁ ⟨trivial, trivial⟩).elim
  | swap hp hs =>
    cases h₂ with
    | keep hs₂ hn₂ =>
      obtain ⟨hm, _⟩ := step_det (Step.enter hp hs) hs₂
      subst hm
      exact (hn₂ ⟨trivial, trivial⟩).elim
    | swap _ hs' =>
      cases hs.symm.trans hs'
      exact ⟨rfl, rfl⟩

/-- 決定性：同じ状態から始めたどの2つの走りも、片方がもう片方を延ばした物。 -/
theorem runT_prefix : ∀ {st st₁ st₂ : St V} {a b af bf a' b' af' bf' : Nat},
    RunT P st st₁ a b af bf → RunT P st st₂ a' b' af' bf' →
      (∃ c d cf df, RunT P st₁ st₂ c d cf df) ∨ (∃ c d cf df, RunT P st₂ st₁ c d cf df)
  | _, _, _, _, _, _, _, _, _, _, _, .refl _, h₂ => Or.inl ⟨_, _, _, _, h₂⟩
  | _, _, _, _, _, _, _, _, _, _, _, .step hs₁ r₁, .refl _ => Or.inr ⟨_, _, _, _, .step hs₁ r₁⟩
  | _, _, _, _, _, _, _, _, _, _, _, .step hs₁ r₁, .step hs₂ r₂ => by
    obtain ⟨_, he⟩ := stepT_det hs₁ hs₂
    subst he
    exact runT_prefix r₁ r₂

/-- 作り：`s` の上の走りで、`s` の上の1歩（取り出した後の積みが `s` の上にある1歩）が無い状態 `X` に
着けば、同じ状態から始めた `s` の上のどの走りも、4つの数えのどれでも、`X` までの走りの数えを超えない。 -/
theorem runTOn_le_of_stop {s : List (Ent V)} {X : St V}
    (hX : ∀ (m : MoveT V) (X' : St V), StepT P X m X' → ¬ Over s (X.stk.drop m.nPop))
    {st Y : St V} {a b af bf : Nat} (hA : RunTOn P s st Y a b af bf) :
    ∀ {c d cf df : Nat}, RunTOn P s st X c d cf df → a ≤ c ∧ b ≤ d ∧ af ≤ cf ∧ bf ≤ df := by
  induction hA with
  | refl _ => exact fun _ => ⟨Nat.zero_le _, Nat.zero_le _, Nat.zero_le _, Nat.zero_le _⟩
  | step hs ho _ ih =>
    intro c d cf df hB
    cases hB with
    | refl _ => exact absurd ho (hX _ _ hs)
    | step hs' _ hB' =>
      obtain ⟨hm, he⟩ := stepT_det hs hs'
      subst hm
      subst he
      obtain ⟨h1, h2, h3, h4⟩ := ih hB'
      exact ⟨Nat.add_le_add_left h1 _, Nat.add_le_add_left h2 _, Nat.add_le_add_left h3 _,
        Nat.add_le_add_left h4 _⟩

/-- 作り：`runT_over_or_ret` の2つ目が成り立てば、1つ目は成り立たない。`s` の上の走りで `ret r s` に
着けば、同じ状態から始めた `s` の上の走りは、そこまでの走りより多くは取り出さない。 -/
theorem over_or_ret_pop_excl {s : List (Ent V)} {st st' : St V} {r : Option (Val V)}
    {c d cf df d' a b af bf : Nat} (hB : RunTOn P s st (.ret r s) c d cf df)
    (hb : b = d + (1 + d')) : ¬ RunTOn P s st st' a b af bf := by
  intro hA
  have hX : ∀ (m : MoveT V) (X' : St V), StepT P (.ret r s) m X' →
      ¬ Over s ((St.ret r s).stk.drop m.nPop) := by
    intro m X' h ho
    cases h with
    | keep hs _ =>
      cases hs with
      | popKont => exact not_over_cons _ _ ho
      | popFrame => exact not_over_cons _ _ ho
  have hle := (runTOn_le_of_stop hX hA hB).2.1
  rw [hb] at hle
  exact Nat.not_succ_le_self d (Nat.le_trans (Nat.add_le_add_left (Nat.le_add_right 1 d') d) hle)

/-- 作り：`runT_over_or_ret` の3つ目が成り立てば、1つ目は成り立たない。`s` の上の走りで、実引数を
読み終えた所 `args p f w [] fr s` に着き、そこから `s` の頭を替える1歩があれば、同じ状態から始めた
`s` の上の走りは、そこまでの走りより多くは積まない。 -/
theorem over_or_ret_swap_excl {s : List (Ent V)} {st st' st₁ : St V} {p : Place} {f : FnName}
    {w : List (Option (Val V))} {k : Nat} {fr : Frame V k} {e e' : Ent V}
    {c d cf df c' a b af bf : Nat} (hB : RunTOn P s st (.args p f w [] fr s) c d cf df)
    (hsw : StepT P (.args p f w [] fr s) (.swap e e') st₁) (ha : a = c + (1 + c')) :
    ¬ RunTOn P s st st' a b af bf := by
  intro hA
  have hX : ∀ (m : MoveT V) (X' : St V), StepT P (.args p f w [] fr s) m X' →
      ¬ Over s ((St.args p f w [] fr s).stk.drop m.nPop) := by
    intro m X' h ho
    obtain ⟨hm, _⟩ := stepT_det h hsw
    subst hm
    obtain ⟨t, hst, _⟩ := stepT_stack hsw
    have hst' : s = e :: t := hst
    have ho' : Over s (s.drop 1) := ho
    rw [hst'] at ho'
    exact not_over_cons e t ho'
  have hle := (runTOn_le_of_stop hX hA hB).1
  rw [ha] at hle
  exact Nat.not_succ_le_self c (Nat.le_trans (Nat.add_le_add_left (Nat.le_add_right 1 c') c) hle)

/-! ## 印 root -/

/-- 積みのいちばん上が継ぎなら、どの印の求める物も満たす。 -/
theorem Place.kontTop_cons (p : Place) {k : Nat} (fr : Frame V k) (κ : Kont V k)
    (s : List (Ent V)) : p.KontTop (.kont fr κ :: s) := by
  cases p <;> trivial

/-- 替える機械の1歩は、印 root の不変を保つ。 -/
theorem stepT_rootInv {st st' : St V} {m : MoveT V} (h : StepT P st m st') (hi : st.RootInv) :
    st'.RootInv := by
  cases h with
  | swap _ _ => exact hi.2
  | keep hs _ =>
    cases hs <;> first
      | exact hi
      | exact hi.2
      | exact ⟨trivial, hi⟩
      | exact ⟨trivial, trivial, hi.2⟩
      | exact ⟨trivial, trivial, hi⟩
      | exact ⟨trivial, hi.2⟩
      | exact ⟨Place.kontTop_cons _ _ _ _, hi⟩

/-- 替える機械の走りは、印 root の不変を保つ。 -/
theorem runT_rootInv {st st' : St V} {a b af bf : Nat} (h : RunT P st st' a b af bf) :
    st.RootInv → st'.RootInv := by
  induction h with
  | refl _ => exact id
  | step hs _ ih => exact fun hi => ih (stepT_rootInv hs hi)

/-- 呼び出しごと：空の積みで式を走らせ始めた走りで、印 root の呼び出しの実引数を読む状態に着けば、
その積みのいちばん上は継ぎ。 -/
theorem root_enter_on_kont {k : Nat} {e : Expr V k} {fr : Frame V k} {f : FnName}
    {w : List (Option (Val V))} {k' : Nat} {as : List (Expr V k')} {fr' : Frame V k'}
    {s : List (Ent V)} {a b af bf : Nat}
    (h : RunT P (.ev .eval e fr []) (.args .root f w as fr' s) a b af bf) : TopKont s :=
  (runT_rootInv h ⟨trivial, trivial⟩).1

/-- 呼び出しごと：空の積みで式を走らせ始めた走りの替える1歩は、印 eval の呼び出しの、実引数を読み
終えた所からだけ起きる。 -/
theorem swap_at_eval {k : Nat} {e : Expr V k} {fr : Frame V k} {st st' : St V} {e₁ e₂ : Ent V}
    {a b af bf : Nat} (h : RunT P (.ev .eval e fr []) st a b af bf)
    (hs : StepT P st (.swap e₁ e₂) st') :
    ∃ (f : FnName) (w : List (Option (Val V))) (k' : Nat) (fr' : Frame V k') (t : List (Ent V)),
      st = .args .eval f w [] fr' t := by
  have hi := runT_rootInv h ⟨trivial, trivial⟩
  cases hs with
  | @swap k p f w fr g k' gfr t sfr hp hsx =>
    cases p with
    | eval => exact ⟨_, _, _, _, _, rfl⟩
    | root => exact False.elim hi.1

end

/-! ## N.5(b) 導出から：替える機械の走り -/

mutual
/-- 定理 N.5(b)：導出のある式は、印 `p` が式に求める物を満たせば、どの積み `s` の上からでも、
大きい歩みの答えを持って `ReturnsT` で呼ぶ側へ戻る。 -/
theorem eval_runT_at {V : Type} {P : Prog V} :
    ∀ {k : Nat} {fr : Frame V k} {e : Expr V k} {r : Option (Val V)}, Eval P fr e r →
      ∀ (p : Place), PlaceOk P fr p e → ∀ (s : List (Ent V)), ReturnsT P s (.ev p e fr s) r
  | _, _, _, _, .lit _ => fun _ _ s =>
    returnsT_of_ret (balT_stay (over_self s) Step.lit (balT_refl (over_self s)))
  | _, _, _, _, .var _ => fun _ _ s =>
    returnsT_of_ret (balT_stay (over_self s) Step.var (balT_refl (over_self s)))
  | _, _, _, _, .addrOf _ => fun _ _ s =>
    returnsT_of_ret (balT_stay (over_self s) Step.addrOf (balT_refl (over_self s)))
  | _, _, _, _, .call ha hs hb => by
    have ihA := evalArgs_runT_on ha
    have ihB := evalB_runT hb
    intro p hok s
    have hA := ihA p [] [] s
    rw [List.append_nil] at hA
    exact returnsT_prefix (balT_stay (over_self s) Step.call hA)
      (returnsT_enter (admits_of_placeOk ha hok) hs (fun s' => ihB s') s)
  | _, _, _, _, .callShort ha hs => by
    have ihA := evalArgs_runT_on ha
    intro p hok s
    cases p with
    | eval =>
      have hA := ihA .eval [] [] s
      rw [List.append_nil] at hA
      exact returnsT_of_ret (balT_stay (over_self s) Step.call
        (balT_trans hA
          (balT_stay (over_self s) (Step.short hs) (balT_refl (over_self s)))))
    | root => exact (root_not_short ha hok hs).elim
  | _, _, _, _, .callSeqLast (fr := fr) (f := f) (i := i) (w := w) has hpre hfi hl hb hn => by
    have ihA := evalArgs_runT_on hpre
    intro p hok s
    cases p with
    | root =>
      change RootOk P _ _ at hok
      cases hok with
      | call ha _ _ => exact absurd ha (seqLast_no_args ⟨_, _, _, _, has, hpre, hfi, hl, hb, hn⟩)
    | eval =>
      subst has
      have hk := balT_kont (over_self s) (Step.argIn (P := P) (p := .eval) (f := f) (w := [] ++ w)
        (a := .var i) (as := []) (fr := fr) (s := s))
        (balT_stay (over_self _) Step.var (balT_refl (over_self _)))
      rw [hfi] at hk
      exact returnsT_of_ret (balT_stay (over_self s) Step.call
        (balT_trans (ihA .eval [] [.var i] s)
          (balT_trans hk
            (balT_stay (over_self s) (Step.argSeqLast hl hb hn) (balT_refl (over_self s))))))
  | _, _, _, _, .postTilde he hl hd hr => by
    have ihE := eval_runT_at he
    intro p hok s
    subst hr
    cases p with
    | eval =>
      exact returnsT_of_ret (balT_trans (balT_kontT (over_self s) Step.tildeIn (ihE .eval trivial _))
        (balT_stay (over_self s) (Step.tildeOut (p := .eval) ⟨hl, hd⟩) (balT_refl (over_self s))))
    | root =>
      change RootOk P _ _ at hok
      cases hok
  | _, _, _, _, .callAt he hc => by
    have ihE := eval_runT_at he
    have ihC := eval_runT_at hc
    intro p hok s
    exact returnsT_prefix (balT_kontT (over_self s) Step.atIn (ihE .eval trivial _))
      (returnsT_stay Step.atOut (over_self s) (over_self s) (ihC p (placeOk_callAt he hok) s))
  | _, _, _, _, .andN ha => by
    have ihA := eval_runT_at ha
    intro _ _ s
    exact returnsT_of_ret (balT_trans (balT_kontT (over_self s) Step.andIn (ihA .eval trivial _))
      (balT_stay (over_self s) Step.andVoid (balT_refl (over_self s))))
  | _, _, _, _, .andS ha hb => by
    have ihA := eval_runT_at ha
    have ihB := eval_runT_at hb
    intro _ _ s
    exact returnsT_prefix (balT_kontT (over_self s) Step.andIn (ihA .eval trivial _))
      (returnsT_stay Step.andVal (over_self s) (over_self s) (ihB .eval trivial s))
  | _, _, _, _, .orS ha => by
    have ihA := eval_runT_at ha
    intro p hok s
    exact returnsT_of_ret (balT_trans (balT_kontT (over_self s) Step.orIn (ihA p (placeOk_orL hok) _))
      (balT_stay (over_self s) Step.orVal (balT_refl (over_self s))))
  | _, _, _, _, .orN ha hb => by
    have ihA := eval_runT_at ha
    have ihB := eval_runT_at hb
    intro p hok s
    exact returnsT_prefix (balT_kontT (over_self s) Step.orIn (ihA p (placeOk_orL hok) _))
      (returnsT_stay Step.orVoid (over_self s) (over_self s) (ihB p (placeOk_orR ha hok) s))
  | _, _, _, _, .prim ha hb hr => by
    have ihA := eval_runT_at ha
    have ihB := eval_runT_at hb
    intro _ _ s
    subst hr
    exact returnsT_of_ret (balT_trans (balT_kontT (over_self s) Step.opIn (ihA .eval trivial _))
      (balT_trans (balT_kontT (over_self s) Step.opMid (ihB .eval trivial _))
        (balT_stay (over_self s) Step.opOut (balT_refl (over_self s)))))

/-- 定理 N.5(b)：関数 `f` を呼ぶ実引数の並びの導出があれば、`f` の実引数を読む状態は、`s` の上を
数えの釣り合った走りで、読み終えた値の後ろに実引数の値を足し、後ろの実引数 `rest` が残った状態に
着く。 -/
theorem evalArgs_runT_on {V : Type} {P : Prog V} :
    ∀ {f : FnName} {k : Nat} {fr : Frame V k} {as : List (Expr V k)} {w : List (Option (Val V))},
      EvalArgs P f fr as w →
      ∀ (p : Place) (w₀ : List (Option (Val V))) (rest : List (Expr V k)) (s : List (Ent V)),
        ∃ n nf, RunTOn P s (.args p f w₀ (as ++ rest) fr s) (.args p f (w₀ ++ w) rest fr s) n n nf nf
  | _, _, _, _, _, .nil => fun _ w₀ _ s => by
    rw [List.append_nil]
    exact balT_refl (over_self s)
  | _, _, _, _, _, .cons he hns hro ha => by
    have ihE := eval_runT_at he
    have ihA := evalArgs_runT_on ha
    intro p w₀ rest s
    have h := balT_trans (balT_kontT (over_self s) Step.argIn (ihE .root hro _))
      (balT_stay (over_self s) (Step.argOut hns) (ihA p (w₀ ++ [_]) rest s))
    rw [List.append_assoc] at h
    exact h
  | _, _, _, _, _, .cat (f := f) (fr := fr) (e := e) (as := as) (xs := xs) he hc hro hb hl hd ha hw => by
    have ihE := eval_runT_at he
    have ihA := evalArgs_runT_on ha
    intro p w₀ rest s
    subst hw
    have hst : Step P (.resume (.arg p f w₀ (as ++ rest) e.recv) (some (.seq xs)) fr s) .stay
        (.args p f (w₀ ++ xs.map some) (as ++ rest) fr s) := by
      rw [recv_callRoot hc]
      exact Step.argCat hb hl hd
    have h := balT_trans (balT_kontT (over_self s) Step.argIn (ihE .root hro _))
      (balT_stay (over_self s) hst (ihA p (w₀ ++ xs.map some) rest s))
    rw [List.append_assoc] at h
    exact h
  | _, _, _, _, _, .catTilde (f := f) (fr := fr) (e := e) (as := as) (xs := xs) he hc hro hb hl hd ha
      hw => by
    have ihE := eval_runT_at he
    have ihA := evalArgs_runT_on ha
    intro p w₀ rest s
    subst hw
    have hst : Step P (.resume (.arg p f w₀ (as ++ rest) (Expr.postTilde e).recv)
        (some (.seq (lower1 xs))) fr s) .stay
        (.args p f (w₀ ++ (lower1 xs).map some) (as ++ rest) fr s) := by
      rw [recv_tilde_callRoot hc]
      exact Step.argCat hb (lower1_long hl) hd
    have hin : ∀ s' : List (Ent V), ReturnsT P s' (.ev .root (.postTilde e) fr s')
        (some (.seq (lower1 xs))) := fun s' =>
      returnsT_of_ret (balT_trans (balT_kontT (over_self s') Step.tildeIn (ihE .root hro _))
        (balT_stay (over_self s') (Step.tildeOut (p := .root) hl) (balT_refl (over_self s'))))
    have h := balT_trans (balT_kontT (over_self s) Step.argIn (hin _))
      (balT_stay (over_self s) hst (ihA p (w₀ ++ (lower1 xs).map some) rest s))
    rw [List.append_assoc] at h
    exact h

/-- 定理 N.5(b)：導出のある本体は、どの積み `s` の上からでも、本体の答えを1度潰した物を持って
`ReturnsT` で呼ぶ側へ戻る。 -/
theorem evalB_runT {V : Type} {P : Prog V} :
    ∀ {k : Nat} {fr : Frame V k} {b : Body V k} {o : Option (Option (Val V))}, EvalB P fr b o →
      ∀ (s : List (Ent V)), ReturnsT P s (.evB b fr s) o.join
  | _, _, _, _, .expr he => by
    have ih := eval_runT_at he
    intro s
    exact returnsT_stay Step.bodyExpr (over_self s) (over_self s) (ih .eval trivial s)
  | _, _, _, _, .proc he => by
    have ih := eval_runT_at he
    intro s
    exact returnsT_stay Step.bodyProc (over_self s) (over_self s) (ih .eval trivial s)
  | _, _, _, _, .cases ha => by
    have ih := evalArms_runT ha
    intro s
    exact ih s

/-- 定理 N.5(b)：導出のある枝のブロックも同じ。 -/
theorem evalArms_runT {V : Type} {P : Prog V} :
    ∀ {k : Nat} {fr : Frame V k} {arms : List (Expr V k × Body V k)} {d : Option (Expr V k)}
      {o : Option (Option (Val V))}, EvalArms P fr arms d o →
      ∀ (s : List (Ent V)), ReturnsT P s (.evB (.cases arms d) fr s) o.join
  | _, _, _, _, _, .noDflt => fun s =>
    returnsT_of_ret (balT_stay (over_self s) Step.armsNone (balT_refl (over_self s)))
  | _, _, _, _, _, .dflt he => by
    have ih := eval_runT_at he
    intro s
    exact returnsT_stay Step.armsDflt (over_self s) (over_self s) (ih .eval trivial s)
  | _, _, _, _, _, .skip hc ha => by
    have ihC := eval_runT_at hc
    have ihA := evalArms_runT ha
    intro s
    exact returnsT_prefix (balT_kontT (over_self s) Step.condIn (ihC .eval trivial _))
      (returnsT_stay Step.condVoid (over_self s) (over_self s) (ihA s))
  | _, _, _, _, _, .pick hc hb => by
    have ihC := eval_runT_at hc
    have ihB := evalB_runT hb
    intro s
    exact returnsT_prefix (balT_kontT (over_self s) Step.condIn (ihC .eval trivial _))
      (returnsT_stay Step.condVal (over_self s) (over_self s) (ihB s))
end

section
variable {V : Type} {P : Prog V}

/-- 定理 N.5(b)：関数 `f` を呼ぶ実引数の並びの導出があれば、`f` の実引数を読む状態は、`s` の上を
数えの釣り合った走りで、読み終えた値の後ろに実引数の値を足し、残りの実引数の無い状態に着く。 -/
theorem evalArgs_runT {f : FnName} {k : Nat} {fr : Frame V k} {as : List (Expr V k)}
    {w : List (Option (Val V))} (h : EvalArgs P f fr as w) (p : Place) (w₀ : List (Option (Val V)))
    (s : List (Ent V)) :
    ∃ n nf, RunTOn P s (.args p f w₀ as fr s) (.args p f (w₀ ++ w) [] fr s) n n nf nf := by
  have h' := evalArgs_runT_on h p w₀ [] s
  rw [List.append_nil] at h'
  exact h'

/-- 系 N.5(b)：積みの頭が枠でなければ、導出のある式は印 `eval` で、`s` の上を数えの釣り合った
走りで、大きい歩みの答えを持って `s` へ戻る。 -/
theorem eval_runT {k : Nat} {fr : Frame V k} {e : Expr V k} {r : Option (Val V)} (h : Eval P fr e r)
    {s : List (Ent V)} (hn : ¬ TopFrame s) :
    ∃ n nf, RunTOn P s (.ev .eval e fr s) (.ret r s) n n nf nf := by
  have h' := eval_runT_at h .eval trivial s
  match s, hn, h' with
  | [], _, h' => exact h'
  | .kont _ _ :: _, _, h' => exact h'
  | .frame _ _ :: _, hn, _ => exact (hn trivial).elim

/-- 系 N.5(b)：積みの頭が枠 `frame g gfr` なら、導出のある式は印 `eval` で、その下の `t` の上を
走って、大きい歩みの答えを持って `t` へ戻る。取り出した数と取り出した枠の数は、積んだ数と積んだ
枠の数より1つ多い。 -/
theorem eval_runT_frame {k : Nat} {fr : Frame V k} {e : Expr V k} {r : Option (Val V)}
    (h : Eval P fr e r) (g : FnName) {k' : Nat} (gfr : Frame V k') (t : List (Ent V)) :
    ∃ n nf, RunTOn P t (.ev .eval e fr (.frame g gfr :: t)) (.ret r t) n (n + 1) nf (nf + 1) :=
  eval_runT_at h .eval trivial (.frame g gfr :: t)

/-- 系 N.5(b)：導出のある本体を枠 `frame f fr` の真上で走らせると、その下の `t` の上を走って、
本体の答えを1度潰した物を持って `t` へ戻る。取り出した数と取り出した枠の数は、積んだ数と積んだ枠の
数より1つ多い。 -/
theorem body_returnsT {k : Nat} {fr : Frame V k} {b : Body V k} {o : Option (Option (Val V))}
    (hb : EvalB P fr b o) (f : FnName) (t : List (Ent V)) :
    ∃ n nf, RunTOn P t (.evB b fr (.frame f fr :: t)) (.ret o.join t) n (n + 1) nf (nf + 1) :=
  evalB_runT hb (.frame f fr :: t)

/-- 系 N.5(b)：導出のある式を空の積みで走らせると、大きい歩みの答えを持って空の積みへ戻る。全部の
数えでも枠だけの数えでも、積んだ数と取り出した数が等しい。 -/
theorem eval_runT_nil {k : Nat} {fr : Frame V k} {e : Expr V k} {r : Option (Val V)}
    (h : Eval P fr e r) : ∃ n nf, RunT P (.ev .eval e fr []) (.ret r []) n n nf nf := by
  obtain ⟨n, nf, h⟩ := eval_runT h (s := []) (fun h => h)
  exact ⟨n, nf, h.toRun⟩

/-- 定理 N.5(b)：導出のある式を空の積みで走らせると、積みの機械でも替える機械でも、大きい歩みの答え
`r` を持って、数えの釣り合った走りで空の積みへ戻る。どちらの機械でも、答えを持って空の積みへ
戻るどの走りの答えも `r`。 -/
theorem same_answer {k : Nat} {fr : Frame V k} {e : Expr V k} {r : Option (Val V)}
    (h : Eval P fr e r) :
    (∃ n nf, Run P (.ev .eval e fr []) (.ret r []) n n nf nf) ∧
    (∃ n nf, RunT P (.ev .eval e fr []) (.ret r []) n n nf nf) ∧
    (∀ r' a b af bf, Run P (.ev .eval e fr []) (.ret r' []) a b af bf → r' = r) ∧
    (∀ r' a b af bf, RunT P (.ev .eval e fr []) (.ret r' []) a b af bf → r' = r) := by
  obtain ⟨n, nf, h1⟩ := eval_run_nil h
  obtain ⟨m, mf, h2⟩ := eval_runT_nil h
  refine ⟨⟨n, nf, h1⟩, ⟨m, mf, h2⟩, ?_, ?_⟩
  · intro r' a b af bf h'
    rcases run_prefix h' h1 with ⟨_, _, _, _, h3⟩ | ⟨_, _, _, _, h3⟩
    · cases h3 with
      | refl _ => rfl
      | step hs _ => exact (no_step_ret_nil _ _ _ hs).elim
    · cases h3 with
      | refl _ => rfl
      | step hs _ => exact (no_step_ret_nil _ _ _ hs).elim
  · intro r' a b af bf h'
    rcases runT_prefix h' h2 with ⟨_, _, _, _, h3⟩ | ⟨_, _, _, _, h3⟩
    · cases h3 with
      | refl _ => rfl
      | step hs _ => exact (no_stepT_ret_nil _ _ _ hs).elim
    · cases h3 with
      | refl _ => rfl
      | step hs _ => exact (no_stepT_ret_nil _ _ _ hs).elim

/-! ## 末尾の位置 -/

/-- N.5(b)：積みの頭が枠でない所で、呼び出しの実引数の導出があり、印が本体に入るのを許し、席が余り
無く置ければ、呼び出しは `s` の真上に呼ばれた側の枠を積んで本体に入る。積んだ数と積んだ枠の数は、
取り出した数と取り出した枠の数より1つ多い。 -/
theorem call_on_frameT {k : Nat} {fr : Frame V k} {p : Place} {f : FnName} {as : List (Expr V k)}
    {w : List (Option (Val V))} {sfr : List (Val V × Src)} (ha : EvalArgs P f fr as w)
    (hp : p.Admits (P f) w) (hs : seat (P f).params w = some (sfr, [])) {s : List (Ent V)}
    (hn : ¬ TopFrame s) :
    ∃ n nf, RunTOn P s (.ev p (.call f as) fr s)
      (.evB (P f).body (seatFrame hs) (.frame f (seatFrame hs) :: s)) (n + 1) n (nf + 1) nf := by
  obtain ⟨n, nf, h⟩ := evalArgs_runT ha p [] s
  have h1 : RunTOn P s (.ev p (.call f as) fr s) (.args p f [] as fr s) 0 0 0 0 :=
    RunTOn.step (stepT_stay Step.call) (over_self s) (RunTOn.refl (over_self s))
  have h2 : RunTOn P s (.args p f w [] fr s)
      (.evB (P f).body (seatFrame hs) (.frame f (seatFrame hs) :: s)) 1 0 1 0 :=
    RunTOn.step (StepT.keep (Step.enter hp hs) (fun hh => hn hh.2)) (over_self s)
      (RunTOn.refl (over_cons _ (over_self s)))
  exact ⟨n, nf, ((h1.trans h).trans h2).cast (by rw [Nat.zero_add])
    (by rw [Nat.add_zero, Nat.zero_add]) (by rw [Nat.zero_add]) (by rw [Nat.add_zero, Nat.zero_add])⟩

/-- N.5(b)：積みの頭が枠 `frame g gfr` の所で、呼び出しの実引数の導出があり、印が本体に入るのを
許し、席が余り無く置ければ、呼び出しはその枠を呼ばれた側の枠に替えて本体に入る。走りはその下の `t`
の上で、積んだ数と取り出した数、積んだ枠の数と取り出した枠の数は等しい。 -/
theorem tail_call_swaps {k : Nat} {fr : Frame V k} {p : Place} {f : FnName} {as : List (Expr V k)}
    {w : List (Option (Val V))} {sfr : List (Val V × Src)} (ha : EvalArgs P f fr as w)
    (hp : p.Admits (P f) w) (hs : seat (P f).params w = some (sfr, [])) {g : FnName} {k' : Nat}
    (gfr : Frame V k') (t : List (Ent V)) :
    ∃ n nf, RunTOn P t (.ev p (.call f as) fr (.frame g gfr :: t))
      (.evB (P f).body (seatFrame hs) (.frame f (seatFrame hs) :: t)) (n + 1) (n + 1) (nf + 1)
        (nf + 1) := by
  obtain ⟨n, nf, h⟩ := evalArgs_runT ha p [] (.frame g gfr :: t)
  have h1 : RunTOn P (.frame g gfr :: t) (.ev p (.call f as) fr (.frame g gfr :: t))
      (.args p f [] as fr (.frame g gfr :: t)) 0 0 0 0 :=
    RunTOn.step (stepT_stay Step.call) (over_self _) (RunTOn.refl (over_self _))
  have h2 : RunTOn P t (.args p f w [] fr (.frame g gfr :: t))
      (.evB (P f).body (seatFrame hs) (.frame f (seatFrame hs) :: t)) 1 1 1 1 :=
    RunTOn.step (StepT.swap hp hs) (over_self t)
      (RunTOn.refl (over_cons _ (over_self t)))
  exact ⟨n, nf, (((h1.trans h).weaken).trans h2).cast (by rw [Nat.zero_add]) (by rw [Nat.zero_add])
    (by rw [Nat.zero_add]) (by rw [Nat.zero_add])⟩

/-! ## N.5(b) 席が置けなければ short だけ -/

/-- 席が置けなければ（`seat` が `none`）、実引数を読み終えた所からの1歩は、印 eval の時の `short`
だけで、積みを変えずに `!_` を持って戻る。印 root の時はどの1歩も無い。枠は置きも替えもしない。 -/
theorem short_only {k : Nat} {p : Place} {f : FnName} {w : List (Option (Val V))} {fr : Frame V k}
    {s : List (Ent V)} {m : MoveT V} {st' : St V} (hs : seat (P f).params w = none) :
    StepT P (.args p f w [] fr s) m st' ↔ p = .eval ∧ m = .one .stay ∧ st' = .ret none s := by
  constructor
  · intro h
    cases h with
    | keep hs' _ =>
      cases hs' with
      | enter _ hseat =>
        rw [hs] at hseat
        cases hseat
      | short _ => exact ⟨rfl, rfl, rfl⟩
    | swap _ hseat =>
      rw [hs] at hseat
      cases hseat
  · intro ⟨hp, hm, he⟩
    subst hp hm he
    exact StepT.keep (Step.short hs) (fun hh => by exact hh.1)

end

/-! ## N.5(c) 自分を末尾で呼ぶだけで回る関数 -/

/-- 自分 `f` を末尾で呼ぶだけの式。
- `free`：呼び出しの無い式。
- `self`：呼び出しの無い実引数で `f` を呼ぶ。
- `and`・`or`：左は呼び出しの無い式で、右は `TailE`。
`@` の呼び出しは入れない。 -/
inductive TailE {V : Type} (f : FnName) {k : Nat} : Expr V k → Prop
  | free {e : Expr V k} : e.CallFree → TailE f e
  | self {as : List (Expr V k)} : (∀ a ∈ as, a.CallFree) → TailE f (.call f as)
  | and {a b : Expr V k} : a.CallFree → TailE f b → TailE f (.and a b)
  | or {a b : Expr V k} : a.CallFree → TailE f b → TailE f (.or a b)

/-- 自分 `f` を末尾で呼ぶだけの本体。1行の式と手続きの式（`procExpr`）は `TailE`。枝のブロックは、
どの条件にも呼び出しが無く、腕の値は `TailB` で、既定の行は `TailE`（既定の行は無くてもよい）。 -/
inductive TailB {V : Type} (f : FnName) {k : Nat} : Body V k → Prop
  | expr {e : Expr V k} : TailE f e → TailB f (.expr e)
  | proc {rows : List (Expr V k)} {last : Expr V k} :
      TailE f (procExpr rows last) → TailB f (.proc rows last)
  | noDflt : TailB f (.cases [] none)
  | dflt {e : Expr V k} : TailE f e → TailB f (.cases [] (some e))
  | arm {c : Expr V k} {b : Body V k} {arms : List (Expr V k × Body V k)} {d : Option (Expr V k)} :
      c.CallFree → TailB f b → TailB f (.cases arms d) → TailB f (.cases ((c, b) :: arms) d)

/-- 定義 N.5(c)：自分を末尾で呼ぶだけで回る関数。本体の呼び出しは、自分を末尾の位置で呼ぶ所だけ。 -/
def TailSelf {V : Type} (P : Prog V) (f : FnName) : Prop := TailB f (P f).body

/-- 回っている間の継ぎの形（`s` の上で `f` の本体を回している間。`fr` は継ぎの枠）。
- `&`・`|` の左の継ぎ：右が呼び出しの無い式か、右が `TailE` で継ぎの下がちょうど `frame f fr :: s`。
- 値の演算子の継ぎ：左の継ぎは、右が呼び出しの無い式。右の継ぎは何も求めない。
- 腕の継ぎ：腕の値と残りの腕が `TailB` で、継ぎの下がちょうど `frame f fr :: s`。
- 実引数の継ぎ：`f` の呼び出しの物で、残りの実引数に呼び出しが無く、継ぎの下がちょうど
  `frame f fr :: s`。
- `@` の先の継ぎと後置 `~` の継ぎは無い。 -/
def TailK {V : Type} (f : FnName) (s : List (Ent V)) {k : Nat} (fr : Frame V k) :
    Kont V k → List (Ent V) → Prop
  | .andR b, l => b.CallFree ∨ (TailE f b ∧ l = .frame f fr :: s)
  | .orR _ b, l => b.CallFree ∨ (TailE f b ∧ l = .frame f fr :: s)
  | .opL _ b, _ => b.CallFree
  | .opR _ _, _ => True
  | .arm b arms d, l => TailB f b ∧ TailB f (.cases arms d) ∧ l = .frame f fr :: s
  | .arg _ g _ as _, l => g = f ∧ (∀ a ∈ as, a.CallFree) ∧ l = .frame f fr :: s
  | .tilde _, _ => False
  | .callAt _ _, _ => False

/-- 回っている間の積みの形：上から、`TailK` を満たす継ぎをいくつか、`f` の枠1つ、`s` の順に
重ねた物。 -/
def TailStk {V : Type} (f : FnName) (s : List (Ent V)) : List (Ent V) → Prop
  | [] => False
  | .frame g _ :: l => g = f ∧ l = s
  | .kont fr κ :: l => TailK f s fr κ l ∧ TailStk f s l

/-- 回っている間の形：`s` の上で `f` の本体を回している間の状態の形（`fr` は状態の枠）。
- 式を走らせる状態：式に呼び出しが無く積みが `TailStk` か、式が `TailE` で積みがちょうど
  `frame f fr :: s`。
- 本体を走らせる状態：本体が `TailB` で、積みがちょうど `frame f fr :: s`。
- 実引数を読む状態：`f` の呼び出しで、残りの実引数に呼び出しが無く、積みがちょうど
  `frame f fr :: s`。
- 答えを持って戻る状態：積みが `TailStk` か `s`。
- 継ぎを続ける状態：継ぎが `TailK` で、積みが `TailStk`。 -/
def TailInv {V : Type} (f : FnName) (s : List (Ent V)) : St V → Prop
  | .ev _ e fr l => (e.CallFree ∧ TailStk f s l) ∨ (TailE f e ∧ l = .frame f fr :: s)
  | .evB b fr l => TailB f b ∧ l = .frame f fr :: s
  | .args _ g _ as fr l => g = f ∧ (∀ a ∈ as, a.CallFree) ∧ l = .frame f fr :: s
  | .ret _ l => TailStk f s l ∨ l = s
  | .resume κ _ fr l => TailK f s fr κ l ∧ TailStk f s l

section
variable {V : Type} {P : Prog V}

/-- `f` の枠1つを `s` に積んだ積みは、回っている間の積みの形。 -/
theorem tailStk_frame {f : FnName} {s : List (Ent V)} {k : Nat} (fr : Frame V k) :
    TailStk f s (.frame f fr :: s) := ⟨rfl, rfl⟩

/-- 式を走らせる状態が回っている間の形なら、その積みは回っている間の積みの形。 -/
theorem tailStk_of_ev {f : FnName} {s : List (Ent V)} {k : Nat} {e : Expr V k} {fr : Frame V k}
    {l : List (Ent V)} (h : (e.CallFree ∧ TailStk f s l) ∨ (TailE f e ∧ l = .frame f fr :: s)) :
    TailStk f s l := by
  rcases h with h | ⟨_, hl⟩
  · exact h.2
  · rw [hl]; exact tailStk_frame fr

/-- `TailSelf` の関数では、1歩の後の積みが `s` の上にあれば、1歩は回っている間の形を保つ。 -/
theorem stepT_tailInv {f : FnName} (hT : TailSelf P f) {s : List (Ent V)} {st st' : St V}
    {m : MoveT V} (h : StepT P st m st') (ho : Over s st'.stk) (hi : TailInv f s st) :
    TailInv f s st' := by
  cases h with
  | swap hp hs =>
    obtain ⟨hg, _, hl⟩ := hi
    subst hg
    obtain ⟨_, ht⟩ := List.cons.inj hl
    exact ⟨hT, by rw [ht]⟩
  | keep hs hn =>
    cases hs with
    | lit => exact Or.inl (tailStk_of_ev hi)
    | var => exact Or.inl (tailStk_of_ev hi)
    | addrOf => exact Or.inl (tailStk_of_ev hi)
    | call =>
      rcases hi with ⟨hc, _⟩ | ⟨he, hl⟩
      · exact hc.elim
      · cases he with
        | free hc => exact hc.elim
        | self has => exact ⟨rfl, has, hl⟩
    | argIn =>
      obtain ⟨hg, has, hl⟩ := hi
      have hl' := hl
      rw [hl'] at hl
      exact Or.inl ⟨has _ (List.mem_cons_self ..),
        ⟨hg, fun x hx => has x (List.mem_cons_of_mem _ hx), hl'⟩, by rw [hl']; exact tailStk_frame _⟩
    | enter hp hs' =>
      obtain ⟨_, _, hl⟩ := hi
      exact (hn ⟨trivial, by show TopFrame _; rw [hl]; trivial⟩).elim
    | short _ =>
      obtain ⟨_, _, hl⟩ := hi
      exact Or.inl (by rw [hl]; exact tailStk_frame _)
    | atIn =>
      rcases hi with ⟨hc, _⟩ | ⟨he, _⟩
      · exact hc.elim
      · cases he with
        | free hc => exact hc.elim
    | andIn =>
      rcases hi with ⟨⟨ha, hb⟩, hl⟩ | ⟨he, hl⟩
      · exact Or.inl ⟨ha, Or.inl hb, hl⟩
      · cases he with
        | free hc => exact Or.inl ⟨hc.1, Or.inl hc.2, by rw [hl]; exact tailStk_frame _⟩
        | and ha hb => exact Or.inl ⟨ha, Or.inr ⟨hb, hl⟩, by rw [hl]; exact tailStk_frame _⟩
    | orIn =>
      rcases hi with ⟨⟨ha, hb⟩, hl⟩ | ⟨he, hl⟩
      · exact Or.inl ⟨ha, Or.inl hb, hl⟩
      · cases he with
        | free hc => exact Or.inl ⟨hc.1, Or.inl hc.2, by rw [hl]; exact tailStk_frame _⟩
        | or ha hb => exact Or.inl ⟨ha, Or.inr ⟨hb, hl⟩, by rw [hl]; exact tailStk_frame _⟩
    | opIn =>
      rcases hi with ⟨⟨ha, hb⟩, hl⟩ | ⟨he, hl⟩
      · exact Or.inl ⟨ha, hb, hl⟩
      · cases he with
        | free hc => exact Or.inl ⟨hc.1, hc.2, by rw [hl]; exact tailStk_frame _⟩
    | bodyExpr =>
      obtain ⟨hb, hl⟩ := hi
      cases hb with
      | expr he => exact Or.inr ⟨he, hl⟩
    | bodyProc =>
      obtain ⟨hb, hl⟩ := hi
      cases hb with
      | proc he => exact Or.inr ⟨he, hl⟩
    | armsNone => exact Or.inl (by rw [hi.2]; exact tailStk_frame _)
    | armsDflt =>
      obtain ⟨hb, hl⟩ := hi
      cases hb with
      | dflt he => exact Or.inr ⟨he, hl⟩
    | condIn =>
      obtain ⟨hb, hl⟩ := hi
      cases hb with
      | arm hc hb ha => exact Or.inl ⟨hc, ⟨hb, ha, hl⟩, by rw [hl]; exact tailStk_frame _⟩
    | popKont =>
      rcases hi with h | h
      · exact h
      · subst h
        exact (not_over_cons _ _ ho).elim
    | popFrame =>
      rcases hi with h | h
      · exact Or.inr h.2
      · subst h
        exact (not_over_cons _ _ ho).elim
    | argOut _ => exact hi.1
    | argCat _ _ _ => exact hi.1
    | argSeqLast _ _ _ => exact Or.inl hi.2
    | tildeIn =>
      rcases hi with ⟨hc, _⟩ | ⟨he, _⟩
      · exact hc.elim
      · cases he with
        | free hc => exact hc.elim
    | tildeOut _ => exact hi.1.elim
    | atOut => exact hi.1.elim
    | andVoid => exact Or.inl hi.2
    | andVal =>
      rcases hi.1 with hb | hb
      · exact Or.inl ⟨hb, hi.2⟩
      · exact Or.inr hb
    | orVal => exact Or.inl hi.2
    | orVoid =>
      rcases hi.1 with hb | hb
      · exact Or.inl ⟨hb, hi.2⟩
      · exact Or.inr hb
    | opMid => exact Or.inl ⟨hi.1, trivial, hi.2⟩
    | opOut => exact Or.inl hi.2
    | condVoid => exact ⟨hi.1.2.1, hi.1.2.2⟩
    | condVal => exact ⟨hi.1.1, hi.1.2.2⟩

/-- `TailSelf` の関数では、`s` の上の走りは回っている間の形を保つ。 -/
theorem tailInv_run {f : FnName} (hT : TailSelf P f) {s : List (Ent V)} {st st' : St V}
    {a b af bf : Nat} (h : RunTOn P s st st' a b af bf) : TailInv f s st → TailInv f s st' := by
  induction h with
  | refl _ => exact id
  | step hs _ hr ih => exact fun hi => ih (stepT_tailInv hT hs hr.start_over hi)

/-- 定理 N.5(c)：`TailSelf` の関数 `f` の本体を、`f` の枠と `s` の真上で走らせ始めた `s` の上の
走りでは、本体に入るどの所でも、積みは、走っている枠を席に持つ `f` の枠1つと `s` で、そこまでの
走りは数えが釣り合う。 -/
theorem tail_head_stack {f : FnName} (hT : TailSelf P f) {s : List (Ent V)} {fr₀ : Frame V (P f).n}
    {k : Nat} {b : Body V k} {fr : Frame V k} {t : List (Ent V)} {a c af cf : Nat}
    (h : RunTOn P s (.evB (P f).body fr₀ (.frame f fr₀ :: s)) (.evB b fr t) a c af cf) :
    t = .frame f fr :: s ∧ c = a ∧ cf = af := by
  have hi := tailInv_run hT h ⟨hT, rfl⟩
  have ht : t = .frame f fr :: s := hi.2
  subst ht
  have hl := runT_length h.toRun
  have hf := runT_frames h.toRun
  exact ⟨rfl, Nat.add_left_cancel hl, Nat.add_left_cancel hf⟩

/-- 定理 N.5(c)：`TailSelf` の関数 `f` の本体を `f` の枠と `s` の真上で走らせ始めた `s` の上の
走りの、どの状態からも、枠を積む1歩は無い。 -/
theorem tail_no_frame_push {f : FnName} (hT : TailSelf P f) {s : List (Ent V)}
    {fr₀ : Frame V (P f).n} {st st' : St V} {a c af cf : Nat}
    (h : RunTOn P s (.evB (P f).body fr₀ (.frame f fr₀ :: s)) st a c af cf)
    {g : FnName} {k' : Nat} {fr' : Frame V k'} (hs : StepT P st (.one (.push (.frame g fr'))) st') :
    False := by
  have hi := tailInv_run hT h ⟨hT, rfl⟩
  obtain ⟨⟨p, w, k, fr, hst⟩, hn⟩ := frame_push_T hs
  rw [hst] at hi
  obtain ⟨_, _, hl⟩ := hi
  exact hn (by rw [hl]; trivial)

/-- 回っている間の積みの枠の数は、`s` の枠の数より1つ多い。 -/
theorem tailStk_frames {f : FnName} {s : List (Ent V)} :
    ∀ {l : List (Ent V)}, TailStk f s l → frames l = 1 + frames s
  | [], h => False.elim h
  | .frame _ _ :: l, h => by
    obtain ⟨_, hl⟩ := h
    subst hl
    rfl
  | .kont _ _ :: l, h => by
    show 0 + frames l = 1 + frames s
    rw [Nat.zero_add]
    exact tailStk_frames h.2

/-- 定理 N.5(c)：`TailSelf` の関数 `f` の本体を `f` の枠と `s` の真上で走らせ始めた `s` の上の
走りのどの状態も、積みの枠の数が `s` の分より1つ多いか、答えを持って `s` へ戻った所。 -/
theorem tail_one_frame {f : FnName} (hT : TailSelf P f) {s : List (Ent V)}
    {fr₀ : Frame V (P f).n} {st : St V} {a c af cf : Nat}
    (h : RunTOn P s (.evB (P f).body fr₀ (.frame f fr₀ :: s)) st a c af cf) :
    frames st.stk = 1 + frames s ∨ ∃ r, st = .ret r s := by
  have hi := tailInv_run hT h ⟨hT, rfl⟩
  cases st with
  | ev p e fr l => exact Or.inl (tailStk_frames (tailStk_of_ev hi))
  | evB b fr l =>
    have hl : l = .frame f fr :: s := hi.2
    subst hl
    exact Or.inl rfl
  | args p g w as fr l =>
    have hl : l = .frame f fr :: s := hi.2.2
    subst hl
    exact Or.inl rfl
  | ret r l =>
    rcases hi with hl | hl
    · exact Or.inl (tailStk_frames hl)
    · subst hl
      exact Or.inr ⟨r, rfl⟩
  | resume κ r fr l => exact Or.inl (tailStk_frames hi.2)

end

/-! ## N.5(d) while -/

/-- 呼び出しの無い式の値を、式の字面から読む関数。字面・席・番地はその値、`&`・`|`・値の演算子は
`andO`・`orO`・その演算で読む。呼び出し・`@`・後置 `~` の所は `none` に置く（定理では呼び出しの
無い式にだけ使う）。 -/
def Expr.cfVal {V : Type} {k : Nat} (fr : Frame V k) : Expr V k → Option (Val V)
  | .lit v => some (.atom v)
  | .var i => some (fr.get i)
  | .addrOf f => some (.addr f)
  | .and a b => andO (a.cfVal fr) (b.cfVal fr)
  | .or a b => orO (a.cfVal fr) (b.cfVal fr)
  | .prim op a b => op (a.cfVal fr) (b.cfVal fr)
  | .call _ _ => none
  | .callAt _ _ => none
  | .postTilde _ => none

/-- 値が並びでなければ `true`（`!_` も `true`）。 -/
def notSeqB {V : Type} : Option (Val V) → Bool
  | some (.seq _) => false
  | _ => true

/-- 値の列のどの値も並びでなければ `true`。 -/
def seqFreeB {V : Type} : List (Option (Val V)) → Bool
  | [] => true
  | r :: w => notSeqB r && seqFreeB w

/-- 定義 N.5(d)：末尾の実引数の値 `w` から置く次の枠。
- 値に並びがあれば `none`。末尾の呼び出しが席の並びを最後の実引数に置いた形の時は、`whileNext` が
  先に `seqLastB` で `some none` を返す。ほかの並びの値は、大きい歩みが規則を置かない所（呼び出しの
  無い実引数の受け方は `bare` か `one` で、機械は `stuck_bare`・`stuck_seq` で止まる）。
- 並びが無ければ `seat` を見る。`seat` が `none` なら `some none`（席が置けない）。余り無く置ければ
  `some (some 枠)`。席の後ろに余りが出れば `none`（大きい歩みが規則を置かない所、`stuck_rest`）。 -/
def nextSeat {V : Type} {n : Nat} (ps : Params V 0 n) (w : List (Option (Val V))) :
    Option (Option (Frame V n)) :=
  if seqFreeB w = true then
    match h : seat ps w with
    | none => some none
    | some (sfr, []) => some (some ⟨sfr.map Prod.fst, seat_frame_length h⟩)
    | some (_, _ :: _) => none
  else none

/-- 定義 N.5(d)：while の答え。`test x = some o` なら `o` で抜ける（`exit`）。`test x = none` の
時、`upd x = some none` なら `!_` で抜け（`void`）、`upd x = some (some x')` なら `x'` で
回る（`next`）。`upd x = none` の所には規則を置かない。帰納的な関係で、言うのは抜ける while だけ。 -/
inductive WhileR {S A : Type} (test : S → Option (Option A)) (upd : S → Option (Option S)) :
    S → Option A → Prop
  | exit {x : S} {o : Option A} : test x = some o → WhileR test upd x o
  | void {x : S} : test x = none → upd x = some none → WhileR test upd x none
  | next {x x' : S} {r : Option A} :
      test x = none → upd x = some (some x') → WhileR test upd x' r → WhileR test upd x r

/-- 抜けずに回った状態の軌道。`Rounds test upd x x'` は、`x` から、`test` が `none` で `upd` が
`some (some _)` の周をいくつか回って `x'` に着く。 -/
inductive Rounds {S A : Type} (test : S → Option (Option A)) (upd : S → Option (Option S)) :
    S → S → Prop
  | here (x : S) : Rounds test upd x x
  | next {x x₁ x₂ : S} : test x = none → upd x = some (some x₁) → Rounds test upd x₁ x₂ →
      Rounds test upd x x₂

/-- 定義 N.5(d)：末尾の自分の呼び出しで回る本体の2つの形。
- `line`：1行 `g | f us`。
- `arm`：腕1つ `c : x` と既定の行 `f us`。
- `g`・`c`・`x`・`us` に呼び出しは無い。席の条件は置かない。
- `test` は周の枠での抜ける答え。`some o` なら `o` で抜け、`none` なら末尾の呼び出しへ進む。腕の
  形では、条件が値なら腕の値で抜け、腕の値が `!_` なら `!_` で抜ける。
例の `sc`（`tlP` の名前 0）は、既定値を置いた再帰。 -/
inductive WhileForm {V : Type} (P : Prog V) (f : FnName) :
    (Frame V (P f).n → Option (Option (Val V))) → List (Expr V (P f).n) → Prop
  | line {g : Expr V (P f).n} {us : List (Expr V (P f).n)} :
      (P f).body = .expr (.or g (.call f us)) → g.CallFree → (∀ u ∈ us, u.CallFree) →
      WhileForm P f (fun fr => (g.cfVal fr).map some) us
  | arm {c x : Expr V (P f).n} {us : List (Expr V (P f).n)} :
      (P f).body = .cases [(c, .expr x)] (some (.call f us)) → c.CallFree → x.CallFree →
      (∀ u ∈ us, u.CallFree) →
      WhileForm P f (fun fr => (c.cfVal fr).map fun _ => x.cfVal fr) us

/-- 式が席なら `true`。 -/
def Expr.isVarB {V : Type} {k : Nat} : Expr V k → Bool
  | .var _ => true
  | _ => false

/-- 値が長さの約束を満たす値なら `true`。`!_` は `false`。 -/
def optLongB {V : Type} : Option (Val V) → Bool
  | some v => v.longB
  | none => false

/-- 呼び出しの無い実引数 `us` を枠 `x` で左から読み、最初の並びの値の所で、その実引数が席で、後ろに
実引数が無く、その値が長さの約束を満たし、それより前の値（`w` に足していく）から `!_` を除いて
数えた数に 2 を足しても口の数 `n` を超えなければ `true`。並びの値が無ければ `false`。 -/
def seqLastGo {V : Type} {k : Nat} (x : Frame V k) (n : Nat) :
    List (Option (Val V)) → List (Expr V k) → Bool
  | _, [] => false
  | w, u :: us =>
    bif notSeqB (u.cfVal x) then seqLastGo x n (w ++ [u.cfVal x]) us
    else u.isVarB && us.isEmpty && optLongB (u.cfVal x) && decide ((dropVoid w).length + 2 ≤ n)

/-- 末尾の実引数 `us` の呼び出しが、周の枠 `x` で、席の並びを最後の実引数に置いた呼び出しの形かを
見る：仮引数が裸の口だけで、`seqLastGo` が `true`。呼び出しの無い実引数では、`true` なのは `SeqLast` の
形の時だけ（`seqLastB_iff`）で、その時の呼び出しの答えは `!_`（`seqLast_eval`）。呼び出しのある実引数
では、`cfVal` が呼び出しの値を `!_` と読むので、`SeqLast` と合うとは限らない。 -/
def seqLastB {V : Type} {n : Nat} (ps : Params V 0 n) (x : Frame V n) (us : List (Expr V n)) :
    Bool :=
  ps.allBareB && seqLastGo x n [] us

/-- 定義 N.5(d)：while の次の状態。周の枠 `x` で末尾の呼び出しが席の並びを最後の実引数に置いた形
（`seqLastB`）なら `some none`。ほかは、周の枠 `x` で読んだ末尾の実引数 `us` の値から、`nextSeat` で
置く枠。 -/
def whileNext {V : Type} (P : Prog V) (f : FnName) (us : List (Expr V (P f).n))
    (x : Frame V (P f).n) : Option (Option (Frame V (P f).n)) :=
  bif seqLastB (P f).params x us then some none else nextSeat (P f).params (us.map (·.cfVal x))

/-- 裸の口の数。 -/
def Params.nBare {V : Type} : {k n : Nat} → Params V k n → Nat
  | _, _, .nil => 0
  | _, _, .bare rest => rest.nBare + 1
  | _, _, .dflt _ rest => rest.nBare

section
variable {V : Type} {P : Prog V}

/-- 呼び出しの無い式の答えは、その字面から読んだ値 `cfVal`。 -/
theorem cfVal_eval {k : Nat} {fr : Frame V k} :
    ∀ (e : Expr V k), e.CallFree → Eval P fr e (e.cfVal fr)
  | .lit v, _ => Eval.lit v
  | .var i, _ => Eval.var i
  | .addrOf f, _ => Eval.addrOf f
  | .call _ _, h => h.elim
  | .callAt _ _, h => h.elim
  | .postTilde _, h => h.elim
  | .and a b, ⟨ha, hb⟩ => by
    have iha := cfVal_eval (fr := fr) a ha
    have ihb := cfVal_eval (fr := fr) b hb
    show Eval P fr (.and a b) (andO (a.cfVal fr) (b.cfVal fr))
    cases h : a.cfVal fr with
    | none => rw [h] at iha; exact Eval.andN iha
    | some x => rw [h] at iha; exact Eval.andS iha ihb
  | .or a b, ⟨ha, hb⟩ => by
    have iha := cfVal_eval (fr := fr) a ha
    have ihb := cfVal_eval (fr := fr) b hb
    show Eval P fr (.or a b) (orO (a.cfVal fr) (b.cfVal fr))
    cases h : a.cfVal fr with
    | none => rw [h] at iha; exact Eval.orN iha ihb
    | some x => rw [h] at iha; exact Eval.orS iha
  | .prim op a b, ⟨ha, hb⟩ =>
    Eval.prim (cfVal_eval a ha) (cfVal_eval b hb) rfl

/-- 呼び出しの無い式は、実引数の根で関数が残らない（`RootOk`）。 -/
theorem cf_rootOk {k : Nat} {fr : Frame V k} :
    ∀ (e : Expr V k), e.CallFree → RootOk P fr e
  | .lit v, _ => .lit v
  | .var i, _ => .var i
  | .addrOf f, _ => .addrOf f
  | .and a b, _ => .and a b
  | .prim op a b, _ => .prim op a b
  | .call _ _, h => h.elim
  | .callAt _ _, h => h.elim
  | .postTilde _, h => h.elim
  | .or a b, ⟨ha, hb⟩ => by
    have iha := cfVal_eval (P := P) (fr := fr) a ha
    have ra := cf_rootOk (fr := fr) a ha
    have rb := cf_rootOk (fr := fr) b hb
    cases h : a.cfVal fr with
    | none => rw [h] at iha; exact RootOk.orN iha ra rb
    | some x => rw [h] at iha; exact RootOk.orS iha ra

/-- 呼び出しの無い実引数は、どの値も並びでなければ、値の並び `us.map (·.cfVal fr)` で読める。 -/
theorem cf_evalArgs {f : FnName} {k : Nat} {fr : Frame V k} :
    ∀ (us : List (Expr V k)), (∀ u ∈ us, u.CallFree) → (∀ u ∈ us, NotSeq (u.cfVal fr)) →
      EvalArgs P f fr us (us.map (·.cfVal fr))
  | [], _, _ => EvalArgs.nil
  | u :: us, hc, hn =>
    EvalArgs.cons (cfVal_eval u (hc u (List.mem_cons_self ..)))
      (hn u (List.mem_cons_self ..)) (cf_rootOk u (hc u (List.mem_cons_self ..)))
      (cf_evalArgs us (fun x hx => hc x (List.mem_cons_of_mem _ hx))
        (fun x hx => hn x (List.mem_cons_of_mem _ hx)))

/-- `notSeqB r` が `true` なのは、`NotSeq r` の時だけ。 -/
theorem notSeqB_iff {r : Option (Val V)} : notSeqB r = true ↔ NotSeq r := by
  cases r with
  | none => exact ⟨fun _ => trivial, fun _ => rfl⟩
  | some v =>
    cases v with
    | atom _ => exact ⟨fun _ => trivial, fun _ => rfl⟩
    | seq _ => exact ⟨fun h => Bool.noConfusion (h : false = true), fun h => False.elim h⟩
    | addr _ => exact ⟨fun _ => trivial, fun _ => rfl⟩

/-- `seqFreeB w` が `true` なのは、`w` のどの値も `NotSeq` の時だけ。 -/
theorem seqFreeB_iff : ∀ {w : List (Option (Val V))}, seqFreeB w = true ↔ ∀ r ∈ w, NotSeq r
  | [] => ⟨fun _ _ h => (by cases h), fun _ => rfl⟩
  | r :: w => by
    show (notSeqB r && seqFreeB w) = true ↔ _
    rw [Bool.and_eq_true, notSeqB_iff, seqFreeB_iff (w := w)]
    constructor
    · intro ⟨h1, h2⟩ x hx
      cases hx with
      | head => exact h1
      | tail _ hx => exact h2 x hx
    · intro h
      exact ⟨h r (List.mem_cons_self ..), fun x hx => h x (List.mem_cons_of_mem _ hx)⟩

/-- 呼び出しの根は、呼び出しの無い式でない。 -/
theorem callRoot_not_free {k : Nat} {e : Expr V k} (h : CallRoot e) : ¬ e.CallFree := by
  cases e with
  | call _ _ => exact fun hc => hc
  | _ => exact False.elim h

/-- 呼び出しの無い実引数の導出の値の並びは、`us.map (·.cfVal fr)`。根が呼び出しの実引数と、それに
後置 `~` を付けた実引数は呼び出しの無い式でないので、`EvalArgs.cat`・`EvalArgs.catTilde` の導出は
ここに無い。 -/
theorem evalArgs_cfVal {f : FnName} {k : Nat} {fr : Frame V k} :
    ∀ {us : List (Expr V k)} {w : List (Option (Val V))}, (∀ u ∈ us, u.CallFree) →
      EvalArgs P f fr us w → w = us.map (·.cfVal fr)
  | [], _, _, h => by
    cases h
    rfl
  | u :: us, _, hc, h => by
    cases h with
    | cons he _ _ ha =>
      have h1 := eval_det (cfVal_eval (P := P) (fr := fr) u (hc u (List.mem_cons_self ..))) _ he
      have h2 := evalArgs_cfVal (fun x hx => hc x (List.mem_cons_of_mem _ hx)) ha
      subst h1
      subst h2
      rfl
    | cat _ hcr _ _ _ _ _ _ => exact absurd (hc _ (List.mem_cons_self ..)) (callRoot_not_free hcr)
    | catTilde _ _ _ _ _ _ _ _ => exact False.elim (hc _ (List.mem_cons_self ..))

/-- 実引数の導出の値の列は、どの値も並びでない（Core の `evalArgs_notSeq`）。 -/
theorem evalArgs_seqFree {f : FnName} {k : Nat} {fr : Frame V k} :
    ∀ {as : List (Expr V k)} {w : List (Option (Val V))}, EvalArgs P f fr as w → seqFreeB w = true :=
  fun h => seqFreeB_iff.mpr (evalArgs_notSeq h)

/-- 並びの要素の像は、像の並びの要素。 -/
theorem mem_map_at {α β : Type} (g : α → β) {a : α} : ∀ {l : List α}, a ∈ l → g a ∈ l.map g
  | [], h => by cases h
  | _ :: _, h => by
    cases h with
    | head => exact List.Mem.head _
    | tail _ h' => exact List.Mem.tail _ (mem_map_at g h')

/-- 像の並びの要素は、もとの並びのどれかの要素の像。 -/
theorem mem_map_inv {α β : Type} {g : α → β} {b : β} :
    ∀ {l : List α}, b ∈ l.map g → ∃ a, a ∈ l ∧ g a = b
  | [], h => by cases h
  | a :: _, h => by
    cases h with
    | head => exact ⟨a, List.Mem.head _, rfl⟩
    | tail _ h' =>
      obtain ⟨x, hx, he⟩ := mem_map_inv h'
      exact ⟨x, List.Mem.tail _ hx, he⟩

/-- 呼び出しの無い実引数は、値に並びが無ければ、その値の並びで読める。 -/
theorem cf_evalArgs_seqFree {f : FnName} {k : Nat} {fr : Frame V k} (us : List (Expr V k))
    (hc : ∀ u ∈ us, u.CallFree) (hq : seqFreeB (us.map (·.cfVal fr)) = true) :
    EvalArgs P f fr us (us.map (·.cfVal fr)) :=
  cf_evalArgs us hc (fun _ hu => seqFreeB_iff.mp hq _ (mem_map_at (·.cfVal fr) hu))

/-- `Option.map` の答えが値なら、もとも値で、その像が答え。 -/
theorem optMap_some {α β : Type} {f : α → β} {x : Option α} {b : β}
    (h : x.map f = some b) : ∃ a, x = some a ∧ f a = b := by
  cases x with
  | none => cases h
  | some a => exact ⟨a, rfl, Option.some.inj h⟩

/-- `skipVoid` が返す後ろの並びは、もとの並びより短い。 -/
theorem skipVoid_length {α : Type} :
    ∀ {w : List (Option α)} {v : α} {w' : List (Option α)},
      skipVoid w = some (v, w') → w'.length < w.length
  | [], _, _, h => by cases h
  | none :: w, _, _, h => Nat.lt_succ_of_lt (skipVoid_length (w := w) h)
  | some _ :: _, _, _, h => by
    cases h
    exact Nat.lt_succ_self _

/-- 値の数が口の数以下なら、`seatGo` の席の後ろに余りは出ない。 -/
theorem seatGo_rest_nil :
    ∀ {k n : Nat} (ps : Params V k n) (prev : List (Val V)) (h : prev.length = k)
      (w : List (Option (Val V))) (sfr : List (Val V × Src)) (r : List (Val V)),
      w.length ≤ n → seatGo ps prev h w = some (sfr, r) → r = []
  | _, _, .nil, _, _, w, _, _, hl, hs => by
    cases w with
    | nil =>
      simp only [seatGo, Option.some.injEq, Prod.mk.injEq] at hs
      rw [← hs.2]
      rfl
    | cons a w => exact absurd hl (Nat.not_succ_le_zero _)
  | _, _, .bare rest, prev, h, w, _, _, hl, hs => by
    cases hsv : skipVoid w with
    | none => simp only [seatGo, hsv] at hs; cases hs
    | some q =>
      obtain ⟨v, w'⟩ := q
      simp only [seatGo, hsv] at hs
      obtain ⟨p, hp, he⟩ := optMap_some hs
      cases he
      exact seatGo_rest_nil rest _ _ w' p.1 p.2
        (Nat.le_of_lt_succ (Nat.lt_of_lt_of_le (skipVoid_length hsv) hl)) hp
  | _, _, .dflt d rest, prev, h, w, _, _, hl, hs => by
    cases w with
    | nil =>
      simp only [seatGo] at hs
      obtain ⟨p, hp, he⟩ := optMap_some hs
      cases he
      exact seatGo_rest_nil rest _ _ [] p.1 p.2 (Nat.zero_le _) hp
    | cons a w' =>
      cases a with
      | none =>
        simp only [seatGo] at hs
        obtain ⟨p, hp, he⟩ := optMap_some hs
        cases he
        exact seatGo_rest_nil rest _ _ w' p.1 p.2 (Nat.le_of_succ_le_succ hl) hp
      | some v =>
        simp only [seatGo] at hs
        obtain ⟨p, hp, he⟩ := optMap_some hs
        cases he
        exact seatGo_rest_nil rest _ _ w' p.1 p.2 (Nat.le_of_succ_le_succ hl) hp

/-- 値の数が口の数以下なら、`seat` の席の後ろに余りは出ない。 -/
theorem seat_rest_nil {n : Nat} {ps : Params V 0 n} {w : List (Option (Val V))}
    {sfr : List (Val V × Src)} {r : List (Val V)} (hl : w.length ≤ n)
    (hs : seat ps w = some (sfr, r)) : r = [] := by
  cases w with
  | nil =>
    simp only [seat] at hs
    split at hs
    · cases hs
      rfl
    · cases hs
  | cons a w => exact seatGo_rest_nil ps [] rfl (a :: w) sfr r hl hs

/-- 値に並びが無く、余り無く置ければ、次の枠はその枠。 -/
theorem nextSeat_some {n : Nat} {ps : Params V 0 n} {w : List (Option (Val V))}
    {sfr : List (Val V × Src)} (hq : seqFreeB w = true) (hs : seat ps w = some (sfr, [])) :
    nextSeat ps w = some (some (seatFrame hs)) := by
  unfold nextSeat
  rw [ite_eq_left hq]
  split
  · rename_i h'
    rw [hs] at h'
    cases h'
  · rename_i sfr' h'
    rw [hs] at h'
    cases h'
    rfl
  · rename_i h'
    rw [hs] at h'
    cases h'

/-- 値に並びが無く、`seat` が `none` なら、次の枠は `some none`。 -/
theorem nextSeat_void {n : Nat} {ps : Params V 0 n} {w : List (Option (Val V))}
    (hq : seqFreeB w = true) (hs : seat ps w = none) : nextSeat ps w = some none := by
  unfold nextSeat
  rw [ite_eq_left hq]
  split
  · rfl
  · rename_i h'
    rw [hs] at h'
    cases h'
  · rename_i h'
    rw [hs] at h'
    cases h'

/-- 次の枠が `some (some fr)` なら、値に並びが無く、`fr` は余り無く置いた枠。 -/
theorem nextSeat_inv {n : Nat} {ps : Params V 0 n} {w : List (Option (Val V))} {fr : Frame V n}
    (h : nextSeat ps w = some (some fr)) :
    seqFreeB w = true ∧ ∃ sfr, ∃ hs : seat ps w = some (sfr, []), fr = seatFrame hs := by
  unfold nextSeat at h
  split at h
  · rename_i hq
    split at h
    · cases h
    · rename_i sfr hs
      cases h
      exact ⟨hq, sfr, hs, rfl⟩
    · cases h
  · cases h

/-- 次の枠が `some none` なら、値に並びが無く、`seat` は `none`。 -/
theorem nextSeat_void_inv {n : Nat} {ps : Params V 0 n} {w : List (Option (Val V))}
    (h : nextSeat ps w = some none) : seqFreeB w = true ∧ seat ps w = none := by
  unfold nextSeat at h
  split at h
  · rename_i hq
    split at h
    · rename_i hs
      exact ⟨hq, hs⟩
    · cases h
    · cases h
  · cases h

/-- 実引数の値に並びが無ければ、`seqLastGo` は `false`。 -/
theorem seqLastGo_free {k : Nat} {x : Frame V k} {n : Nat} :
    ∀ {us : List (Expr V k)} (w₀ : List (Option (Val V))), seqFreeB (us.map (·.cfVal x)) = true →
      seqLastGo x n w₀ us = false
  | [], _, _ => rfl
  | u :: us, w₀, h => by
    have h' : (notSeqB (u.cfVal x) && seqFreeB (us.map (·.cfVal x))) = true := h
    rw [Bool.and_eq_true] at h'
    show (bif notSeqB (u.cfVal x) then seqLastGo x n (w₀ ++ [u.cfVal x]) us
      else u.isVarB && us.isEmpty && optLongB (u.cfVal x) &&
        decide ((dropVoid w₀).length + 2 ≤ n)) = false
    rw [h'.1]
    exact seqLastGo_free _ h'.2

/-- `seqLastGo` が `true` なら、実引数は前の並びと最後の席 `i` に分かれ、前の値は並びでなく、席の
値は長さの約束を満たす並びで、`w₀` と前の値から `!_` を除いて数えた数に 2 を足しても `n` を
超えない。 -/
theorem seqLastGo_split {k : Nat} {x : Frame V k} {n : Nat} :
    ∀ {us : List (Expr V k)} (w₀ : List (Option (Val V))), seqLastGo x n w₀ us = true →
      ∃ (pre : List (Expr V k)) (i : Fin k) (ys : List (Val V)),
        us = pre ++ [.var i] ∧ (∀ u ∈ pre, NotSeq (u.cfVal x)) ∧ x.get i = .seq ys ∧
          Val.Long (.seq ys) ∧ (dropVoid (w₀ ++ pre.map (·.cfVal x))).length + 2 ≤ n
  | [], _, h => Bool.noConfusion (h : false = true)
  | u :: us, w₀, h => by
    have h' : (bif notSeqB (u.cfVal x) then seqLastGo x n (w₀ ++ [u.cfVal x]) us
        else u.isVarB && us.isEmpty && optLongB (u.cfVal x) &&
          decide ((dropVoid w₀).length + 2 ≤ n)) = true := h
    cases hq : notSeqB (u.cfVal x) with
    | true =>
      rw [hq] at h'
      obtain ⟨pre, i, ys, hs, hp, hi, hl, hn⟩ := seqLastGo_split (w₀ ++ [u.cfVal x]) h'
      refine ⟨u :: pre, i, ys, congrArg (List.cons u) hs, ?_, hi, hl, ?_⟩
      · intro y hy
        cases hy with
        | head => exact notSeqB_iff.mp hq
        | tail _ hy => exact hp y hy
      · rw [List.append_assoc] at hn
        exact hn
    | false =>
      rw [hq] at h'
      cases u with
      | var i =>
        have h2 : (us.isEmpty && (x.get i).longB && decide ((dropVoid w₀).length + 2 ≤ n)) = true :=
          h'
        rw [Bool.and_eq_true, Bool.and_eq_true] at h2
        obtain ⟨⟨he, hlb⟩, hn⟩ := h2
        have hn' : (dropVoid w₀).length + 2 ≤ n := of_decide_eq_true hn
        cases us with
        | cons _ _ => exact Bool.noConfusion (he : false = true)
        | nil =>
          cases hg : x.get i with
          | seq ys =>
            have hlb' : (x.get i).longB = true := hlb
            rw [hg] at hlb'
            refine ⟨[], i, ys, rfl, (fun _ hy => by cases hy), hg, (longB_iff _).mp hlb', ?_⟩
            rw [List.map_nil, List.append_nil]
            exact hn'
          | atom a =>
            have hq' : notSeqB (some (x.get i)) = false := hq
            rw [hg] at hq'
            exact Bool.noConfusion (hq' : true = false)
          | addr g =>
            have hq' : notSeqB (some (x.get i)) = false := hq
            rw [hg] at hq'
            exact Bool.noConfusion (hq' : true = false)
      | _ => exact Bool.noConfusion (h' : false = true)

/-- 呼び出しの無い前の実引数 `pre` に導出があり、最後の席 `i` の値が長さの約束を満たす並びで、`w₀` と
前の値から `!_` を除いて数えた数に 2 を足しても `n` を超えなければ、`seqLastGo` は `true`。 -/
theorem seqLastGo_of_split {f : FnName} {k : Nat} {x : Frame V k} {n : Nat} {i : Fin k}
    {ys : List (Val V)} (hfi : x.get i = .seq ys) (hl : Val.Long (.seq ys)) :
    ∀ {pre : List (Expr V k)} {w : List (Option (Val V))} (w₀ : List (Option (Val V))),
      (∀ u ∈ pre, u.CallFree) → EvalArgs P f x pre w → (dropVoid (w₀ ++ w)).length + 2 ≤ n →
        seqLastGo x n w₀ (pre ++ [.var i]) = true
  | [], _, w₀, _, h, hn => by
    cases h
    rw [List.append_nil] at hn
    show (bif notSeqB (some (x.get i)) then seqLastGo x n (w₀ ++ [some (x.get i)]) []
      else (Expr.var i : Expr V k).isVarB && ([] : List (Expr V k)).isEmpty &&
        optLongB (some (x.get i)) && decide ((dropVoid w₀).length + 2 ≤ n)) = true
    rw [hfi]
    show ((Val.seq ys).longB && decide ((dropVoid w₀).length + 2 ≤ n)) = true
    rw [(longB_iff _).mpr hl]
    exact decide_eq_true hn
  | u :: pre, _, w₀, hc, h, hn => by
    cases h with
    | cons he hns _ ha =>
      have hv := eval_det (cfVal_eval (P := P) (fr := x) u (hc u (List.mem_cons_self ..))) _ he
      subst hv
      show (bif notSeqB (u.cfVal x) then seqLastGo x n (w₀ ++ [u.cfVal x]) (pre ++ [.var i])
        else u.isVarB && (pre ++ [Expr.var i]).isEmpty && optLongB (u.cfVal x) &&
          decide ((dropVoid w₀).length + 2 ≤ n)) = true
      rw [notSeqB_iff.mpr hns]
      exact seqLastGo_of_split hfi hl (w₀ ++ [u.cfVal x])
        (fun y hy => hc y (List.mem_cons_of_mem _ hy)) ha (by rw [List.append_assoc]; exact hn)
    | cat _ hcr _ _ _ _ _ _ => exact absurd (hc _ (List.mem_cons_self ..)) (callRoot_not_free hcr)
    | catTilde _ _ _ _ _ _ _ _ => exact False.elim (hc _ (List.mem_cons_self ..))

/-- while の次の状態を、`seqLastB` の答えで開いた形。 -/
theorem whileNext_eq {f : FnName} (us : List (Expr V (P f).n)) (x : Frame V (P f).n) :
    whileNext P f us x = (bif seqLastB (P f).params x us then some none else
      nextSeat (P f).params (us.map (·.cfVal x))) := rfl

/-- 末尾の実引数の値に並びが無ければ、while の次の状態は `nextSeat` の答え。 -/
theorem whileNext_free {f : FnName} {us : List (Expr V (P f).n)} {x : Frame V (P f).n}
    (hq : seqFreeB (us.map (·.cfVal x)) = true) :
    whileNext P f us x = nextSeat (P f).params (us.map (·.cfVal x)) := by
  have hc : seqLastB (P f).params x us = false := by
    show ((P f).params.allBareB && seqLastGo x (P f).n [] us) = false
    rw [seqLastGo_free [] hq, Bool.and_false]
  rw [whileNext_eq, hc]
  all_goals rfl

/-- 末尾の実引数に呼び出しが無く、その呼び出しが周の枠 `x` で、席の並びを最後の実引数に置いた
呼び出しの形（`SeqLast`）なら、while の次の状態は `some none`。 -/
theorem whileNext_seqLast {f : FnName} {us : List (Expr V (P f).n)} {x : Frame V (P f).n}
    (hus : ∀ u ∈ us, u.CallFree) (hc : SeqLast P x f us) : whileNext P f us x = some none := by
  obtain ⟨pre, i, w, ys, has, hpre, hfi, hl, hb, hn⟩ := hc
  subst has
  have hcl : seqLastB (P f).params x (pre ++ [.var i]) = true := by
    show ((P f).params.allBareB && seqLastGo x (P f).n [] (pre ++ [.var i])) = true
    rw [hb]
    exact seqLastGo_of_split hfi hl [] (fun u hu => hus u (List.mem_append_left _ hu)) hpre hn
  rw [whileNext_eq, hcl]
  all_goals rfl

/-- 末尾の実引数に呼び出しが無く、周の枠 `x` で `seqLastB` が `true` なら、`f us` の答えは `!_`
（`Eval.callSeqLast`）。 -/
theorem seqLast_eval {f : FnName} {us : List (Expr V (P f).n)} {x : Frame V (P f).n}
    (hus : ∀ u ∈ us, u.CallFree) (h : seqLastB (P f).params x us = true) :
    Eval P x (.call f us) none := by
  have h' : ((P f).params.allBareB && seqLastGo x (P f).n [] us) = true := h
  rw [Bool.and_eq_true] at h'
  obtain ⟨pre, i, ys, hs, hp, hi, hl, hn⟩ := seqLastGo_split [] h'.2
  have hpc : ∀ u ∈ pre, u.CallFree := fun u hu => hus u (by rw [hs]; exact List.mem_append_left _ hu)
  exact Eval.callSeqLast hs (cf_evalArgs pre hpc hp) hi hl h'.1 hn

/-- 末尾の実引数に呼び出しが無ければ、周の枠 `x` で `seqLastB` が `true` なのは、`f us` が席の並びを
最後の実引数に置いた呼び出しの形（`SeqLast`）の時だけ。 -/
theorem seqLastB_iff {f : FnName} {us : List (Expr V (P f).n)} {x : Frame V (P f).n}
    (hus : ∀ u ∈ us, u.CallFree) : seqLastB (P f).params x us = true ↔ SeqLast P x f us := by
  constructor
  · intro h
    have h' : ((P f).params.allBareB && seqLastGo x (P f).n [] us) = true := h
    rw [Bool.and_eq_true] at h'
    obtain ⟨pre, i, ys, hs, hp, hi, hl, hn⟩ := seqLastGo_split [] h'.2
    have hpc : ∀ u ∈ pre, u.CallFree :=
      fun u hu => hus u (by rw [hs]; exact List.mem_append_left _ hu)
    exact ⟨pre, i, _, ys, hs, cf_evalArgs pre hpc hp, hi, hl, h'.1, hn⟩
  · intro hc
    obtain ⟨pre, i, w, ys, has, hpre, hfi, hl, hb, hn⟩ := hc
    subst has
    show ((P f).params.allBareB && seqLastGo x (P f).n [] (pre ++ [.var i])) = true
    rw [hb]
    exact seqLastGo_of_split hfi hl [] (fun u hu => hus u (List.mem_append_left _ hu)) hpre hn

/-- while の次の状態が `some none` なら、`seqLastB` が `true` か、値に並びが無く `seat` が
`none`。 -/
theorem whileNext_void_inv {f : FnName} {us : List (Expr V (P f).n)} {x : Frame V (P f).n}
    (h : whileNext P f us x = some none) :
    seqLastB (P f).params x us = true ∨
      (seqFreeB (us.map (·.cfVal x)) = true ∧ seat (P f).params (us.map (·.cfVal x)) = none) := by
  rw [whileNext_eq] at h
  cases hc : seqLastB (P f).params x us with
  | true => exact Or.inl rfl
  | false =>
    rw [hc] at h
    exact Or.inr (nextSeat_void_inv (h : nextSeat (P f).params (us.map (·.cfVal x)) = some none))

/-- while の次の状態が `some (some x')` なら、`nextSeat` の答えも `some (some x')`。 -/
theorem whileNext_next_inv {f : FnName} {us : List (Expr V (P f).n)} {x x' : Frame V (P f).n}
    (h : whileNext P f us x = some (some x')) :
    nextSeat (P f).params (us.map (·.cfVal x)) = some (some x') := by
  rw [whileNext_eq] at h
  cases hc : seqLastB (P f).params x us with
  | true =>
    rw [hc] at h
    have h' : (some none : Option (Option (Frame V (P f).n))) = some (some x') := h
    cases h'
  | false =>
    rw [hc] at h
    exact (h : nextSeat (P f).params (us.map (·.cfVal x)) = some (some x'))

/-- `test` と `upd` を、どの状態でも同じ答えの関数に置き替えても、while の答えは同じ。 -/
theorem whileR_congr {S A : Type} {test test' : S → Option (Option A)}
    {upd upd' : S → Option (Option S)}
    {x : S} {r : Option A} (ht : ∀ x, test x = test' x) (hu : ∀ x, upd x = upd' x)
    (h : WhileR test upd x r) : WhileR test' upd' x r := by
  induction h with
  | exit h0 => exact WhileR.exit ((ht _).symm.trans h0)
  | void h0 h1 => exact WhileR.void ((ht _).symm.trans h0) ((hu _).symm.trans h1)
  | next h0 h1 _ ih => exact WhileR.next ((ht _).symm.trans h0) ((hu _).symm.trans h1) ih

/-- `WhileForm` の本体の関数は、自分を末尾で呼ぶだけで回る（`TailSelf`）。 -/
theorem whileForm_tailSelf {f : FnName} {test : Frame V (P f).n → Option (Option (Val V))}
    {us : List (Expr V (P f).n)} (hF : WhileForm P f test us) : TailSelf P f := by
  cases hF with
  | line hb hg hus =>
    show TailB f (P f).body
    rw [hb]
    exact TailB.expr (TailE.or hg (TailE.self hus))
  | arm hb hc hx hus =>
    show TailB f (P f).body
    rw [hb]
    exact TailB.arm hc (TailB.expr (TailE.free hx)) (TailB.dflt (TailE.self hus))

/-- 定理 N.5(d)：while から本体の導出（←）。周の枠 `fr` から始めた while の答えが `r` なら、`fr`
の上の本体に導出があり、その答えの「選ばれたか」の層を潰すと `r`。 -/
theorem while_body {f : FnName} {test : Frame V (P f).n → Option (Option (Val V))}
    {us : List (Expr V (P f).n)} (hF : WhileForm P f test us)
    {fr : Frame V (P f).n} {r : Option (Val V)} (h : WhileR test (whileNext P f us) fr r) :
    ∃ o, EvalB P fr (P f).body o ∧ o.join = r := by
  induction h with
  | @exit x o ht =>
    cases hF with
    | @line g _ hb hg _ =>
      rw [hb]
      have hgx := cfVal_eval (P := P) (fr := x) g hg
      have ht' : (Option.map some (g.cfVal x) : Option (Option (Val V))) = some o := ht
      cases hgv : g.cfVal x with
      | none =>
        rw [hgv] at ht'
        cases ht'
      | some v =>
        rw [hgv] at ht' hgx
        cases ht'
        exact ⟨_, EvalB.expr (Eval.orS hgx), rfl⟩
    | @arm c xe _ hb hc hx _ =>
      rw [hb]
      have hcx := cfVal_eval (P := P) (fr := x) c hc
      have ht' : (Option.map (fun _ => xe.cfVal x) (c.cfVal x) :
          Option (Option (Val V))) = some o := ht
      cases hcv : c.cfVal x with
      | none =>
        rw [hcv] at ht'
        cases ht'
      | some v =>
        rw [hcv] at ht' hcx
        cases ht'
        exact ⟨_, EvalB.cases (EvalArms.pick hcx (EvalB.expr (cfVal_eval xe hx))), rfl⟩
  | @void x ht hu =>
    have hvoid : (∀ u ∈ us, u.CallFree) → Eval P x (.call f us) none := fun hus => by
      rcases whileNext_void_inv hu with hc | ⟨hq, hseat⟩
      · exact seqLast_eval hus hc
      · exact Eval.callShort (cf_evalArgs_seqFree us hus hq) hseat
    cases hF with
    | @line g _ hb hg hus =>
      rw [hb]
      have hgx := cfVal_eval (P := P) (fr := x) g hg
      have ht' : (Option.map some (g.cfVal x) : Option (Option (Val V))) = none := ht
      cases hgv : g.cfVal x with
      | some _ =>
        rw [hgv] at ht'
        cases ht'
      | none =>
        rw [hgv] at hgx
        exact ⟨_, EvalB.expr (Eval.orN hgx (hvoid hus)), rfl⟩
    | @arm c xe _ hb hc hx hus =>
      rw [hb]
      have hcx := cfVal_eval (P := P) (fr := x) c hc
      have ht' : (Option.map (fun _ => xe.cfVal x) (c.cfVal x) :
          Option (Option (Val V))) = none := ht
      cases hcv : c.cfVal x with
      | some _ =>
        rw [hcv] at ht'
        cases ht'
      | none =>
        rw [hcv] at hcx
        exact ⟨_, EvalB.cases (EvalArms.skip hcx (EvalArms.dflt (hvoid hus))), rfl⟩
  | @next x x' r ht hu _ ih =>
    obtain ⟨o, hbo, ho⟩ := ih
    obtain ⟨hq, sfr, hs, hx'⟩ := nextSeat_inv (whileNext_next_inv hu)
    subst hx'
    cases hF with
    | @line g _ hb hg hus =>
      have hc := Eval.call (cf_evalArgs_seqFree (P := P) (fr := x) us hus hq) hs hbo
      rw [hb]
      have hgx := cfVal_eval (P := P) (fr := x) g hg
      have ht' : (Option.map some (g.cfVal x) : Option (Option (Val V))) = none := ht
      cases hgv : g.cfVal x with
      | some _ =>
        rw [hgv] at ht'
        cases ht'
      | none =>
        rw [hgv] at hgx
        exact ⟨_, EvalB.expr (Eval.orN hgx hc), ho⟩
    | @arm c xe _ hb hc hx hus =>
      have hcall := Eval.call (cf_evalArgs_seqFree (P := P) (fr := x) us hus hq) hs hbo
      rw [hb]
      have hcx := cfVal_eval (P := P) (fr := x) c hc
      have ht' : (Option.map (fun _ => xe.cfVal x) (c.cfVal x) :
          Option (Option (Val V))) = none := ht
      cases hcv : c.cfVal x with
      | some _ =>
        rw [hcv] at ht'
        cases ht'
      | none =>
        rw [hcv] at hcx
        exact ⟨_, EvalB.cases (EvalArms.skip hcx (EvalArms.dflt hcall)), ho⟩

/-! ## N.5(e) 値の数が裸の口の数より少なければ席は置けない -/

/-- `!_` を除いた値の数が裸の口の数より少なければ、`seatGo` は `none`。 -/
theorem seatGo_none_of_few :
    ∀ {k n : Nat} (ps : Params V k n) (prev : List (Val V)) (h : prev.length = k)
      (w : List (Option (Val V))), (dropVoid w).length < ps.nBare → seatGo ps prev h w = none
  | _, _, .nil, _, _, _, hl => absurd hl (Nat.not_lt_zero _)
  | _, _, .bare rest, prev, h, w, hl => by
    cases hsv : skipVoid w with
    | none => simp only [seatGo, hsv]
    | some q =>
      obtain ⟨v, w'⟩ := q
      simp only [seatGo, hsv]
      rw [skipVoid_dropVoid w v w' hsv] at hl
      exact (congrArg (Option.map _) (seatGo_none_of_few rest _ _ w'
        (Nat.lt_of_succ_lt_succ hl))).trans rfl
  | _, _, .dflt d rest, prev, h, w, hl => by
    cases w with
    | nil =>
      simp only [seatGo]
      exact (congrArg (Option.map _) (seatGo_none_of_few rest _ _ [] hl)).trans rfl
    | cons a w' =>
      cases a with
      | none =>
        simp only [seatGo]
        exact (congrArg (Option.map _) (seatGo_none_of_few rest _ _ w' hl)).trans rfl
      | some v =>
        simp only [seatGo]
        exact (congrArg (Option.map _) (seatGo_none_of_few rest _ _ w'
          (Nat.lt_of_succ_lt hl))).trans rfl

/-- 定理 N.5(e)：`!_` を除いた値の数が裸の口の数より少なければ、`seat` は `none`（席が置けない）。
これは十分条件で、口のある関数は、実引数を1つも受けなければ（既定値の口だけでも）置けない
（`seat psD [] = none`）。 -/
theorem seat_none_of_few {n : Nat} (ps : Params V 0 n) {w : List (Option (Val V))}
    (h : (dropVoid w).length < ps.nBare) : seat ps w = none := by
  cases w with
  | nil =>
    cases ps with
    | nil => exact absurd h (Nat.not_lt_zero _)
    | bare rest => exact ite_eq_right (Nat.succ_ne_zero _)
    | dflt d rest => exact ite_eq_right (Nat.succ_ne_zero _)
  | cons a w => exact seatGo_none_of_few ps [] rfl (a :: w) h

/-- `!_` を除いた並びは、もとの並びより長くない。 -/
theorem dropVoid_length_le {α : Type} : ∀ (w : List (Option α)), (dropVoid w).length ≤ w.length
  | [] => Nat.le_refl _
  | none :: w => Nat.le_succ_of_le (dropVoid_length_le w)
  | some _ :: w => Nat.succ_le_succ (dropVoid_length_le w)

/-- `!_` を含む並びから `!_` を除くと、短くなる。 -/
theorem dropVoid_length_lt {α : Type} :
    ∀ {w : List (Option α)}, none ∈ w → (dropVoid w).length < w.length
  | [], h => by cases h
  | none :: w, _ => Nat.lt_succ_of_le (dropVoid_length_le w)
  | some _ :: _, h => by
    cases h with
    | tail _ h' => exact Nat.succ_lt_succ (dropVoid_length_lt h')

/-- 裸の口だけの仮引数の並びでは、裸の口の数は口の数。 -/
theorem nBare_allBare : ∀ {k n : Nat} (ps : Params V k n), ps.AllBare → ps.nBare = n
  | _, _, .nil, _ => rfl
  | _, _, .bare rest, h => congrArg (· + 1) (nBare_allBare rest h)
  | _, _, .dflt _ _, h => False.elim h

/-- 裸の口だけの関数では、値の数が口の数以下で、どれかが `!_` なら、`seat` は `none`。 -/
theorem bare_void_seat {n : Nat} {ps : Params V 0 n} (hb : ps.AllBare) {w : List (Option (Val V))}
    (hv : none ∈ w) (hl : w.length ≤ n) : seat ps w = none :=
  seat_none_of_few ps (by
    rw [nBare_allBare ps hb]
    exact Nat.lt_of_lt_of_le (dropVoid_length_lt hv) hl)

end

/-! ## 末尾の位置（残り）・N.5(d) 導出から while（→）・N.4(d) -/

section
variable {V : Type} {P : Prog V}

/-- 末尾の位置：`&` の左が値なら、右は継ぎを足さずに、`&` に入った時の積みのまま、印 eval で走り
始める。そこまでの走りは数えが釣り合う。 -/
theorem and_right_onT {k : Nat} {fr : Frame V k} {p : Place} {a b : Expr V k} {x : Val V}
    (ha : Eval P fr a (some x)) (s : List (Ent V)) :
    ∃ n nf, RunTOn P s (.ev p (.and a b) fr s) (.ev .eval b fr s) n n nf nf :=
  balT_trans (balT_kontT (over_self s) Step.andIn (eval_runT_at ha .eval trivial _))
    (balT_stay (over_self s) Step.andVal (balT_refl (over_self s)))

/-- 末尾の位置：`|` の左が `!_` で、印が左に求める物を満たせば、右は継ぎを足さずに、`|` に入った
時の積みのまま、`|` の所の印で走り始める。そこまでの走りは数えが釣り合う。 -/
theorem or_right_onT {k : Nat} {fr : Frame V k} {p : Place} {a b : Expr V k}
    (ha : Eval P fr a none) (hok : PlaceOk P fr p a) (s : List (Ent V)) :
    ∃ n nf, RunTOn P s (.ev p (.or a b) fr s) (.ev p b fr s) n n nf nf :=
  balT_trans (balT_kontT (over_self s) Step.orIn (eval_runT_at ha p hok _))
    (balT_stay (over_self s) Step.orVoid (balT_refl (over_self s)))

/-- 末尾の位置：`@` の先が番地 `$f` なら、`f` の呼び出しは継ぎを足さずに、`@` に入った時の
積みのまま、`@` の所の印で走り始める。そこまでの走りは数えが釣り合う。 -/
theorem at_call_onT {k : Nat} {fr : Frame V k} {p : Place} {e : Expr V k} {as : List (Expr V k)}
    {f : FnName} (he : Eval P fr e (some (.addr f))) (s : List (Ent V)) :
    ∃ n nf, RunTOn P s (.ev p (.callAt e as) fr s) (.ev p (.call f as) fr s) n n nf nf :=
  balT_trans (balT_kontT (over_self s) Step.atIn (eval_runT_at he .eval trivial _))
    (balT_stay (over_self s) Step.atOut (balT_refl (over_self s)))

/-- 末尾の位置：選びの道の着き先は、ブロックに入った時の積み `t` のまま走り始める。そこまでの
走りは数えが釣り合う。 -/
theorem arm_on_blockT {k : Nat} {fr : Frame V k} {b b' : Body V k} (h : PickPath P fr b b')
    (t : List (Ent V)) : ∃ n nf, RunTOn P t (.evB b fr t) (.evB b' fr t) n n nf nf := by
  induction h with
  | here _ => exact balT_refl (over_self t)
  | skip hc _ ih =>
    exact balT_trans (balT_kontT (over_self t) Step.condIn (eval_runT_at hc .eval trivial _))
      (balT_stay (over_self t) Step.condVoid ih)
  | pick hc _ ih =>
    exact balT_trans (balT_kontT (over_self t) Step.condIn (eval_runT_at hc .eval trivial _))
      (balT_stay (over_self t) Step.condVal ih)

/-- 末尾の位置：手続きの最後でない行がどれも値なら、最後の行は継ぎを足さずに、手続きに入った時の
積みのまま、印 eval で走り始める。そこまでの走りは数えが釣り合う。 -/
theorem proc_last_onT {k : Nat} {fr : Frame V k} {rows : List (Expr V k)} {last : Expr V k}
    (hr : ∀ row ∈ rows, ∃ x, Eval P fr row (some x)) (s : List (Ent V)) :
    ∃ n nf, RunTOn P s (.evB (.proc rows last) fr s) (.ev .eval last fr s) n n nf nf := by
  have key : ∀ (rows : List (Expr V k)), (∀ row ∈ rows, ∃ x, Eval P fr row (some x)) →
      ∃ n nf, RunTOn P s (.ev .eval (procExpr rows last) fr s) (.ev .eval last fr s) n n nf nf := by
    intro rows
    induction rows with
    | nil => intro _; exact balT_refl (over_self s)
    | cons r rows ih =>
      intro hr
      obtain ⟨x, hx⟩ := hr r (List.mem_cons_self ..)
      exact balT_trans (and_right_onT (p := .eval) (b := procExpr rows last) hx s)
        (ih (fun row h => hr row (List.mem_cons_of_mem _ h)))
  exact balT_stay (over_self s) Step.bodyProc (key rows hr)

/-- `WhileForm` の末尾の実引数には、呼び出しが無い。 -/
theorem whileForm_us {f : FnName} {test : Frame V (P f).n → Option (Option (Val V))}
    {us : List (Expr V (P f).n)} (hF : WhileForm P f test us) : ∀ u ∈ us, u.CallFree := by
  cases hF with
  | line _ _ hus => exact hus
  | arm _ _ _ hus => exact hus

/-- `WhileForm` の本体が1行なら、その形は `g | f us` で、`test` は `g` の値で抜ける答え。 -/
theorem whileForm_expr {f : FnName} {test : Frame V (P f).n → Option (Option (Val V))}
    {us : List (Expr V (P f).n)} (hF : WhileForm P f test us) {e : Expr V (P f).n}
    (h : Body.expr e = (P f).body) :
    ∃ g, e = .or g (.call f us) ∧ g.CallFree ∧ ∀ fr, test fr = (g.cfVal fr).map some := by
  cases hF with
  | @line g _ hb hg _ =>
    rw [hb] at h
    cases h
    exact ⟨g, rfl, hg, fun _ => rfl⟩
  | arm hb _ _ _ =>
    rw [hb] at h
    cases h

/-- `WhileForm` の本体が枝のブロックなら、その形は腕1つ `c : x` と既定の行 `f us` で、`test` は、
`c` が値なら `x` の値で抜ける答え。 -/
theorem whileForm_cases {f : FnName} {test : Frame V (P f).n → Option (Option (Val V))}
    {us : List (Expr V (P f).n)} (hF : WhileForm P f test us)
    {arms : List (Expr V (P f).n × Body V (P f).n)} {d : Option (Expr V (P f).n)}
    (h : Body.cases arms d = (P f).body) :
    ∃ c x, arms = [(c, .expr x)] ∧ d = some (.call f us) ∧ c.CallFree ∧ x.CallFree ∧
      ∀ fr, test fr = (c.cfVal fr).map fun _ => x.cfVal fr := by
  cases hF with
  | line hb _ _ =>
    rw [hb] at h
    cases h
  | @arm c x _ hb hc hx _ =>
    rw [hb] at h
    cases h
    exact ⟨c, x, rfl, rfl, hc, hx, fun _ => rfl⟩

/-- `WhileForm` の本体に、手続きの形は無い。 -/
theorem whileForm_proc {f : FnName} {test : Frame V (P f).n → Option (Option (Val V))}
    {us : List (Expr V (P f).n)} (hF : WhileForm P f test us) {rows : List (Expr V (P f).n)}
    {last : Expr V (P f).n} (h : Body.proc rows last = (P f).body) : False := by
  cases hF with
  | line hb _ _ =>
    rw [hb] at h
    cases h
  | arm hb _ _ _ =>
    rw [hb] at h
    cases h

end

mutual
/-- 本体の導出から while（→）の、式の段。`f` の本体の1行 `e` の導出の答えは、その枠から始めた while
の答え。`f us` の導出の答えは、`test` が `none` の周の枠から始めた while の答え。 -/
theorem bw_eval {V : Type} {P : Prog V} {f : FnName}
    {test : Frame V (P f).n → Option (Option (Val V))} {us : List (Expr V (P f).n)}
    (hF : WhileForm P f test us) :
    ∀ {k : Nat} {fr : Frame V k} {e : Expr V k} {r : Option (Val V)}, Eval P fr e r →
      (∀ (fr' : Frame V (P f).n),
        (⟨k, fr, .expr e⟩ : Σ k, Frame V k × Body V k) = ⟨_, fr', (P f).body⟩ →
          WhileR test (whileNext P f us) fr' r) ∧
      (∀ (fr' : Frame V (P f).n),
        (⟨k, fr, e⟩ : Σ k, Frame V k × Expr V k) = ⟨_, fr', .call f us⟩ → test fr' = none →
          WhileR test (whileNext P f us) fr' r)
  | _, _, _, _, .lit _ => by
    refine ⟨fun fr' h => ?_, fun fr' h _ => ?_⟩
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨g, he, _⟩ := whileForm_expr hF (Prod.mk.inj (eq_of_heq hh)).2
      cases he
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      cases (Prod.mk.inj (eq_of_heq hh)).2
  | _, _, _, _, .var _ => by
    refine ⟨fun fr' h => ?_, fun fr' h _ => ?_⟩
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨g, he, _⟩ := whileForm_expr hF (Prod.mk.inj (eq_of_heq hh)).2
      cases he
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      cases (Prod.mk.inj (eq_of_heq hh)).2
  | _, _, _, _, .addrOf _ => by
    refine ⟨fun fr' h => ?_, fun fr' h _ => ?_⟩
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨g, he, _⟩ := whileForm_expr hF (Prod.mk.inj (eq_of_heq hh)).2
      cases he
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      cases (Prod.mk.inj (eq_of_heq hh)).2
  | _, _, _, _, .call ha hs hb => by
    have ihB := bw_evalB hF hb
    refine ⟨fun fr' h => ?_, fun fr' h ht => ?_⟩
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨g, he, _⟩ := whileForm_expr hF (Prod.mk.inj (eq_of_heq hh)).2
      cases he
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨h1, h2⟩ := Prod.mk.inj (eq_of_heq hh)
      subst h1
      cases h2
      have hw := evalArgs_cfVal (whileForm_us hF) ha
      subst hw
      have hq := evalArgs_seqFree ha
      exact WhileR.next ht ((whileNext_free hq).trans (nextSeat_some hq hs)) (ihB _ rfl)
  | _, _, _, _, .callShort ha hs => by
    refine ⟨fun fr' h => ?_, fun fr' h ht => ?_⟩
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨g, he, _⟩ := whileForm_expr hF (Prod.mk.inj (eq_of_heq hh)).2
      cases he
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨h1, h2⟩ := Prod.mk.inj (eq_of_heq hh)
      subst h1
      cases h2
      have hw := evalArgs_cfVal (whileForm_us hF) ha
      subst hw
      have hq := evalArgs_seqFree ha
      exact WhileR.void ht ((whileNext_free hq).trans (nextSeat_void hq hs))
  | _, _, _, _, .callSeqLast has hpre hfi hl hb hn => by
    refine ⟨fun fr' h => ?_, fun fr' h ht => ?_⟩
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨g, he, _⟩ := whileForm_expr hF (Prod.mk.inj (eq_of_heq hh)).2
      cases he
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨h1, h2⟩ := Prod.mk.inj (eq_of_heq hh)
      subst h1
      cases h2
      exact WhileR.void ht
        (whileNext_seqLast (whileForm_us hF) ⟨_, _, _, _, has, hpre, hfi, hl, hb, hn⟩)
  | _, _, _, _, .postTilde _ _ _ _ => by
    refine ⟨fun fr' h => ?_, fun fr' h _ => ?_⟩
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨g, he, _⟩ := whileForm_expr hF (Prod.mk.inj (eq_of_heq hh)).2
      cases he
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      cases (Prod.mk.inj (eq_of_heq hh)).2
  | _, _, _, _, .callAt _ _ => by
    refine ⟨fun fr' h => ?_, fun fr' h _ => ?_⟩
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨g, he, _⟩ := whileForm_expr hF (Prod.mk.inj (eq_of_heq hh)).2
      cases he
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      cases (Prod.mk.inj (eq_of_heq hh)).2
  | _, _, _, _, .andN _ => by
    refine ⟨fun fr' h => ?_, fun fr' h _ => ?_⟩
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨g, he, _⟩ := whileForm_expr hF (Prod.mk.inj (eq_of_heq hh)).2
      cases he
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      cases (Prod.mk.inj (eq_of_heq hh)).2
  | _, _, _, _, .andS _ _ => by
    refine ⟨fun fr' h => ?_, fun fr' h _ => ?_⟩
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨g, he, _⟩ := whileForm_expr hF (Prod.mk.inj (eq_of_heq hh)).2
      cases he
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      cases (Prod.mk.inj (eq_of_heq hh)).2
  | _, _, _, _, .orS ha => by
    refine ⟨fun fr' h => ?_, fun fr' h _ => ?_⟩
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨h1, h2⟩ := Prod.mk.inj (eq_of_heq hh)
      subst h1
      obtain ⟨g, he, hg, htest⟩ := whileForm_expr hF h2
      cases he
      have hv := eval_det (cfVal_eval (P := P) _ hg) _ ha
      exact WhileR.exit ((htest _).trans (congrArg (Option.map _) hv))
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      cases (Prod.mk.inj (eq_of_heq hh)).2
  | _, _, _, _, .orN ha hc => by
    have ihC := bw_eval hF hc
    refine ⟨fun fr' h => ?_, fun fr' h _ => ?_⟩
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨h1, h2⟩ := Prod.mk.inj (eq_of_heq hh)
      subst h1
      obtain ⟨g, he, hg, htest⟩ := whileForm_expr hF h2
      cases he
      have hv := eval_det (cfVal_eval (P := P) _ hg) _ ha
      exact ihC.2 _ rfl ((htest _).trans (congrArg (Option.map _) hv))
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      cases (Prod.mk.inj (eq_of_heq hh)).2
  | _, _, _, _, .prim _ _ _ => by
    refine ⟨fun fr' h => ?_, fun fr' h _ => ?_⟩
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨g, he, _⟩ := whileForm_expr hF (Prod.mk.inj (eq_of_heq hh)).2
      cases he
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      cases (Prod.mk.inj (eq_of_heq hh)).2

/-- 本体の導出から while（→）の、本体の段。`f` の本体の導出の答えを1度潰した物は、その枠から始めた
while の答え。 -/
theorem bw_evalB {V : Type} {P : Prog V} {f : FnName}
    {test : Frame V (P f).n → Option (Option (Val V))} {us : List (Expr V (P f).n)}
    (hF : WhileForm P f test us) :
    ∀ {k : Nat} {fr : Frame V k} {b : Body V k} {o : Option (Option (Val V))}, EvalB P fr b o →
      ∀ (fr' : Frame V (P f).n), (⟨k, fr, b⟩ : Σ k, Frame V k × Body V k) = ⟨_, fr', (P f).body⟩ →
        WhileR test (whileNext P f us) fr' o.join
  | _, _, _, _, .expr he => by
    have ih := bw_eval hF he
    intro fr' h
    exact ih.1 fr' h
  | _, _, _, _, .proc _ => by
    intro fr' h
    obtain ⟨hk, hh⟩ := Sigma.mk.inj h
    subst hk
    exact (whileForm_proc hF (Prod.mk.inj (eq_of_heq hh)).2).elim
  | _, _, _, _, .cases ha => by
    have ih := bw_arms hF ha
    intro fr' h
    exact ih.1 fr' h

/-- 本体の導出から while（→）の、枝のブロックの段。`f` の本体の枝のブロックの導出の答えを1度潰した
物は、その枠から始めた while の答え。既定の行 `f us` だけのブロックの導出の答えを1度潰した
物は、`test` が `none` の周の枠から始めた while の答え。 -/
theorem bw_arms {V : Type} {P : Prog V} {f : FnName}
    {test : Frame V (P f).n → Option (Option (Val V))} {us : List (Expr V (P f).n)}
    (hF : WhileForm P f test us) :
    ∀ {k : Nat} {fr : Frame V k} {arms : List (Expr V k × Body V k)} {d : Option (Expr V k)}
      {o : Option (Option (Val V))}, EvalArms P fr arms d o →
      (∀ (fr' : Frame V (P f).n),
        (⟨k, fr, .cases arms d⟩ : Σ k, Frame V k × Body V k) = ⟨_, fr', (P f).body⟩ →
          WhileR test (whileNext P f us) fr' o.join) ∧
      (∀ (fr' : Frame V (P f).n),
        (⟨k, fr, .cases arms d⟩ : Σ k, Frame V k × Body V k) =
          ⟨_, fr', .cases [] (some (.call f us))⟩ → test fr' = none →
          WhileR test (whileNext P f us) fr' o.join)
  | _, _, _, _, _, .noDflt => by
    refine ⟨fun fr' h => ?_, fun fr' h _ => ?_⟩
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨c, x, harms, _⟩ := whileForm_cases hF (Prod.mk.inj (eq_of_heq hh)).2
      cases harms
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      cases (Prod.mk.inj (eq_of_heq hh)).2
  | _, _, _, _, _, .dflt he => by
    have ihE := bw_eval hF he
    refine ⟨fun fr' h => ?_, fun fr' h ht => ?_⟩
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨c, x, harms, _⟩ := whileForm_cases hF (Prod.mk.inj (eq_of_heq hh)).2
      cases harms
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨h1, h2⟩ := Prod.mk.inj (eq_of_heq hh)
      subst h1
      cases h2
      exact ihE.2 _ rfl ht
  | _, _, _, _, _, .skip hc ha => by
    have ihA := bw_arms hF ha
    refine ⟨fun fr' h => ?_, fun fr' h _ => ?_⟩
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨h1, h2⟩ := Prod.mk.inj (eq_of_heq hh)
      subst h1
      obtain ⟨c, x, harms, hd, hcf, _, htest⟩ := whileForm_cases hF h2
      cases harms
      subst hd
      have hv := eval_det (cfVal_eval (P := P) _ hcf) _ hc
      exact ihA.2 _ rfl ((htest _).trans (congrArg (Option.map _) hv))
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      cases (Prod.mk.inj (eq_of_heq hh)).2
  | _, _, _, _, _, .pick hc hb => by
    refine ⟨fun fr' h => ?_, fun fr' h _ => ?_⟩
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      obtain ⟨h1, h2⟩ := Prod.mk.inj (eq_of_heq hh)
      subst h1
      obtain ⟨c, x, harms, hd, hcf, hx, htest⟩ := whileForm_cases hF h2
      cases harms
      have hv := eval_det (cfVal_eval (P := P) _ hcf) _ hc
      have ho := evalB_det hb _ (EvalB.expr (cfVal_eval (P := P) _ hx))
      subst ho
      exact WhileR.exit ((htest _).trans (congrArg (Option.map _) hv))
    · obtain ⟨hk, hh⟩ := Sigma.mk.inj h
      subst hk
      cases (Prod.mk.inj (eq_of_heq hh)).2
end

section
variable {V : Type} {P : Prog V}

/-- 定理 N.5(d)：本体の導出から while（→）。周の枠 `fr` の上で本体の答えが `o` なら、`fr` から
始めた while の答えは `o.join`。 -/
theorem body_while {f : FnName} {test : Frame V (P f).n → Option (Option (Val V))}
    {us : List (Expr V (P f).n)} (hF : WhileForm P f test us) {fr : Frame V (P f).n}
    {o : Option (Option (Val V))} (h : EvalB P fr (P f).body o) :
    WhileR test (whileNext P f us) fr o.join :=
  bw_evalB hF h fr rfl

/-- 定理 N.5(d)：呼び出しの答えは、`seat` で置いた枠を初めの状態にし、末尾の実引数の値から置いた
枠を次の状態にして、`test` で抜ける while の答え。初めの席が置けなければ `!_`。初めの呼び出しが
席の並びを最後の実引数に置いた形（`SeqLast`）なら `!_`。 -/
theorem call_while {f : FnName} {test : Frame V (P f).n → Option (Option (Val V))}
    {us : List (Expr V (P f).n)} (hF : WhileForm P f test us)
    {k : Nat} {fr : Frame V k} {as : List (Expr V k)} {r : Option (Val V)} :
    Eval P fr (.call f as) r ↔
      (∃ w, EvalArgs P f fr as w ∧
        ((seat (P f).params w = none ∧ r = none) ∨
          ∃ sfr, ∃ hs : seat (P f).params w = some (sfr, []),
            WhileR test (whileNext P f us) (seatFrame hs) r)) ∨
      (SeqLast P fr f as ∧ r = none) := by
  rw [call_iff]
  constructor
  · intro h
    rcases h with ⟨w, ha, h⟩ | hc
    · refine Or.inl ⟨w, ha, ?_⟩
      rcases h with h | ⟨sfr, hs, o, hb, hr⟩
      · exact Or.inl h
      · subst hr
        exact Or.inr ⟨sfr, hs, body_while hF hb⟩
    · exact Or.inr hc
  · intro h
    rcases h with ⟨w, ha, h⟩ | hc
    · refine Or.inl ⟨w, ha, ?_⟩
      rcases h with h | ⟨sfr, hs, hw⟩
      · exact Or.inl h
      · obtain ⟨o, hb, ho⟩ := while_body hF hw
        exact Or.inr ⟨sfr, hs, o, hb, ho.symm⟩
    · exact Or.inr hc

/-- 定理 N.4(d)：1周。周の枠 `x` で `test` が `none`、次の枠が `x'` なら、替える機械は `x` の
本体の入口から、本体で読んだ末尾の実引数の値を `seat` で席に置いた枠 `x'` へ替えて、同じ積み `s`
の上の `x'` の本体の入口に着く。積んだ数と取り出した数、積んだ枠の数と取り出した枠の数は釣り合う。 -/
theorem round_runT {f : FnName} {test : Frame V (P f).n → Option (Option (Val V))}
    {us : List (Expr V (P f).n)} (hF : WhileForm P f test us) {x x' : Frame V (P f).n}
    (ht : test x = none) (hu : whileNext P f us x = some (some x')) (s : List (Ent V)) :
    ∃ n nf, RunTOn P s (.evB (P f).body x (.frame f x :: s))
      (.evB (P f).body x' (.frame f x' :: s)) n n nf nf := by
  obtain ⟨hq, sfr, hs, hx'⟩ := nextSeat_inv (whileNext_next_inv hu)
  subst hx'
  have ha := cf_evalArgs_seqFree (P := P) (f := f) (fr := x) us (whileForm_us hF) hq
  obtain ⟨n₃, nf₃, h3⟩ := tail_call_swaps (p := .eval) (g := f) ha trivial hs x s
  cases hF with
  | @line g _ hb hg _ =>
    have hgx := cfVal_eval (P := P) (fr := x) g hg
    have ht' : (Option.map some (g.cfVal x) : Option (Option (Val V))) = none := ht
    cases hgv : g.cfVal x with
    | some _ =>
      rw [hgv] at ht'
      cases ht'
    | none =>
      rw [hgv] at hgx
      have h0 : Step P (.evB (P f).body x (.frame f x :: s)) .stay
          (.ev .eval (.or g (.call f us)) x (.frame f x :: s)) := by
        rw [hb]
        exact Step.bodyExpr
      obtain ⟨n₂, nf₂, h12⟩ := balT_stay (over_self _) h0
        (or_right_onT (p := .eval) (b := .call f us) hgx trivial (.frame f x :: s))
      exact ⟨_, _, h12.weaken.trans h3⟩
  | @arm c xe _ hb hc _ _ =>
    have hcx := cfVal_eval (P := P) (fr := x) c hc
    have ht' : (Option.map (fun _ => xe.cfVal x) (c.cfVal x) : Option (Option (Val V))) = none := ht
    cases hcv : c.cfVal x with
    | some _ =>
      rw [hcv] at ht'
      cases ht'
    | none =>
      rw [hcv] at hcx
      have h0 : Step P (.evB (P f).body x (.frame f x :: s))
          (.push (.kont x (.arm (.expr xe) [] (some (.call f us)))))
          (.ev .eval c x (.kont x (.arm (.expr xe) [] (some (.call f us))) :: .frame f x :: s)) := by
        rw [hb]
        exact Step.condIn
      have h1 := balT_kontT (s := .frame f x :: s) (over_self _) h0 (eval_runT_at hcx .eval trivial _)
      have h2 : ∃ n nf, RunTOn P (.frame f x :: s)
          (.resume (.arm (.expr xe) [] (some (.call f us))) none x (.frame f x :: s))
          (.ev .eval (.call f us) x (.frame f x :: s)) n n nf nf :=
        balT_stay (over_self _) Step.condVoid
          (balT_stay (over_self _) Step.armsDflt (balT_refl (over_self _)))
      obtain ⟨n₂, nf₂, h12⟩ := balT_trans h1 h2
      exact ⟨_, _, h12.weaken.trans h3⟩

/-- 定理 N.4(d)：軌道の各点に、替える機械は、同じ積み `s` の上の本体の入口として、数えの釣り合った
走りで着く。 -/
theorem rounds_runT {f : FnName} {test : Frame V (P f).n → Option (Option (Val V))}
    {us : List (Expr V (P f).n)} (hF : WhileForm P f test us) {x x' : Frame V (P f).n}
    (h : Rounds test (whileNext P f us) x x') (s : List (Ent V)) :
    ∃ n nf, RunTOn P s (.evB (P f).body x (.frame f x :: s))
      (.evB (P f).body x' (.frame f x' :: s)) n n nf nf := by
  induction h with
  | here _ => exact balT_refl (over_cons _ (over_self s))
  | next ht hu _ ih => exact balT_trans (round_runT hF ht hu s) ih

/-- 定理 N.5(d)：周の枠 `x` から始めた while の答え `r` は、替える機械が `x` の本体を `f` の枠と
`s` の真上で走らせ始めて、`s` へ渡す答え。末尾の呼び出しで枠を替えて回しても、取り出した数と取り
出した枠の数は、積んだ数と積んだ枠の数より1つ多いだけ（初めに積んであった `f` の枠の分）。 -/
theorem while_runT {f : FnName} {test : Frame V (P f).n → Option (Option (Val V))}
    {us : List (Expr V (P f).n)} (hF : WhileForm P f test us)
    {x : Frame V (P f).n} {r : Option (Val V)} (h : WhileR test (whileNext P f us) x r)
    (s : List (Ent V)) :
    ∃ n nf, RunTOn P s (.evB (P f).body x (.frame f x :: s)) (.ret r s) n (n + 1) nf (nf + 1) := by
  obtain ⟨o, hb, ho⟩ := while_body hF h
  rw [← ho]
  exact body_returnsT hb f s

/-- 定理 N.5(e)：末尾の実引数のせいで `!_` で抜ける。周の枠 `x` で `test` が `none` で、次の状態が
`some none` なら（`whileNext` が `some none`。末尾の呼び出しが席の並びを最後の実引数に置いた形
（`seqLastB`）か、末尾の実引数の値に並びが無く `seat` が `none`）、while は次の周の本体に入らずに
`!_` で抜け、本体の答えを1度潰した物も `!_`。 -/
theorem while_void {f : FnName} {test : Frame V (P f).n → Option (Option (Val V))}
    {us : List (Expr V (P f).n)} (hF : WhileForm P f test us)
    {x : Frame V (P f).n} (ht : test x = none) (hu : whileNext P f us x = some none) :
    WhileR test (whileNext P f us) x none ∧ ∃ o, EvalB P x (P f).body o ∧ o.join = none := by
  have hw := WhileR.void (upd := whileNext P f us) ht hu
  exact ⟨hw, while_body hF hw⟩

/-- 系 N.5(e)：裸の口だけの関数で、末尾の実引数が口の数以下で、周の枠 `x` で `test` が `none` で、
末尾の実引数の `x` での値が並びでなく、どれかが `!_` なら、while は `!_` で抜け、本体の答えを
1度潰した物も `!_`。 -/
theorem while_void_bare {f : FnName} {test : Frame V (P f).n → Option (Option (Val V))}
    {us : List (Expr V (P f).n)} (hF : WhileForm P f test us) (hb : (P f).params.AllBare)
    (hlen : us.length ≤ (P f).n) {x : Frame V (P f).n} (ht : test x = none)
    (hns : ∀ u ∈ us, NotSeq (u.cfVal x)) (hv : none ∈ us.map (·.cfVal x)) :
    WhileR test (whileNext P f us) x none ∧ ∃ o, EvalB P x (P f).body o ∧ o.join = none := by
  have hl : (us.map (·.cfVal x)).length ≤ (P f).n := by
    rw [List.length_map]
    exact hlen
  have hs := bare_void_seat hb hv hl
  have hq : seqFreeB (us.map (·.cfVal x)) = true :=
    seqFreeB_iff.mpr (fun r hr => by
      obtain ⟨u, hu, he⟩ := mem_map_inv hr
      rw [← he]
      exact hns u hu)
  exact while_void hF ht ((whileNext_free hq).trans (nextSeat_void hq hs))

/-- 実引数の導出があり、席が置けなければ（`seat` が `none`）、呼び出しの答えは `!_` で、替える
機械でも、どの積みの上からでも `!_` を持って `ReturnsT` で呼ぶ側へ戻る。 -/
theorem void_exit {k : Nat} {fr : Frame V k} {f : FnName} {as : List (Expr V k)}
    {w : List (Option (Val V))} (ha : EvalArgs P f fr as w) (hs : seat (P f).params w = none) :
    Eval P fr (.call f as) none ∧ ∀ s, ReturnsT P s (.ev .eval (.call f as) fr s) none :=
  ⟨Eval.callShort ha hs, fun s => eval_runT_at (Eval.callShort ha hs) .eval trivial s⟩

end

/-! ## 例 -/

section TailExamples

/-- 例の値の演算 `+`：両側が整数ならその和。`!_` は両側の単位（V5）。並びと番地は `!_`。 -/
def addI : Option (Val Int) → Option (Val Int) → Option (Val Int)
  | some (.atom a), some (.atom b) => some (.atom (a + b))
  | some (.atom a), none => some (.atom a)
  | none, some (.atom b) => some (.atom b)
  | _, _ => none

/-- `tri m` は 0 から `m` までの和。 -/
def tri : Nat → Int
  | 0 => 0
  | m + 1 => ((m + 1 : Nat) : Int) + tri m

/-- `sc` の1行の `|` の左 `n < 1 & acc`。 -/
def scG : Expr Int 2 := .and (.prim ltI (.var ⟨0, by decide⟩) (.lit 1)) (.var ⟨1, by decide⟩)

/-- `sc` の末尾の実引数 `n - 1` と `acc + n`。 -/
def scUs : List (Expr Int 2) :=
  [.prim subI (.var ⟨0, by decide⟩) (.lit 1), .prim addI (.var ⟨1, by decide⟩) (.var ⟨0, by decide⟩)]

/-- `cnt` の1行の `|` の左 `n < 0 & 0`。 -/
def cntG : Expr Int 1 := .and (.prim ltI (.var ⟨0, by decide⟩) (.lit 0)) (.lit 0)

/-- `cnt` の末尾の実引数 `(n - 1) > 0`。 -/
def cntUs : List (Expr Int 1) := [.prim gtI (.prim subI (.var ⟨0, by decide⟩) (.lit 1)) (.lit 0)]

/-- 例のプログラム。
- 名前 0 は `sc :` ⏎ `⇥⇥n` ⏎ `⇥⇥acc : 0` ⏎ `⇥? (n < 1 & acc) | sc (n - 1) (acc + n)`。
- 名前 1 は腕の形の `sc`。仮引数は `sc` と同じで、本体は、腕 `n < 1 : acc` と、名前 1 自身を実引数
  `n - 1`・`acc + n` で呼ぶ既定の行。
- 名前 2 は `cnt : n ? (n < 0 & 0) | cnt ((n - 1) > 0)`。
- 名前 3 は `tv : n ?` ⏎ `⇥n > 0 : tv (n - 1)` ⏎ `⇥0`。
- ほかの名前の関数は、口が無く 0 を返す。 -/
def tlP : Prog Int
  | 0 => ⟨2, psSc, .expr (.or scG (.call 0 scUs))⟩
  | 1 => ⟨2, psSc, .cases [(.prim ltI (.var ⟨0, by decide⟩) (.lit 1), .expr (.var ⟨1, by decide⟩))]
      (some (.call 1 scUs))⟩
  | 2 => ⟨1, .bare .nil, .expr (.or cntG (.call 2 cntUs))⟩
  | 3 => ⟨1, .bare .nil,
      .cases [(.prim gtI (.var ⟨0, by decide⟩) (.lit 0),
        .expr (.call 3 [.prim subI (.var ⟨0, by decide⟩) (.lit 1)]))] (some (.lit 0))⟩
  | _ => ⟨0, .nil, .expr (.lit 0)⟩

/-- 整数で `(m + 1) - 1 = m`。 -/
theorem succ_sub_one (m : Nat) : ((m + 1 : Nat) : Int) - 1 = (m : Int) :=
  Int.add_sub_cancel (m : Int) 1

/-- 整数で `m + 1 < 1` は成り立たない。 -/
theorem not_lt_one (m : Nat) : ¬ (((m + 1 : Nat) : Int) < 1) :=
  Int.not_lt.mpr (Int.ofNat_le.mpr (Nat.succ_le_succ (Nat.zero_le m)))

/-- 比べ `m + 1 < 1` は外れて `!_`。 -/
theorem ltI_succ (m : Nat) :
    ltI (some (.atom ((m + 1 : Nat) : Int))) (some (.atom 1)) = none := by
  show (if ((m + 1 : Nat) : Int) < 1 then some (Val.atom ((m + 1 : Nat) : Int)) else none) = none
  exact ite_eq_right (not_lt_one m)

/-- 席の値が `m` と `acc` の枠から始めた `sc` の while の答えは `acc + tri m`。 -/
theorem sc_while : ∀ (m : Nat) (acc : Int) (fr : Frame Int 2), fr.1 = [.atom (m : Int), .atom acc] →
    WhileR (fun fr => (scG.cfVal fr).map some) (whileNext tlP 0 scUs) fr (some (.atom (acc + tri m)))
  | 0, acc, ⟨l, hl⟩, h => by
    change l = _ at h
    subst h
    rw [show acc + tri 0 = acc from Int.add_zero acc]
    exact WhileR.exit rfl
  | m + 1, acc, ⟨l, hl⟩, h => by
    change l = _ at h
    subst h
    have ht : (scG.cfVal (⟨[.atom ((m + 1 : Nat) : Int), .atom acc], hl⟩ : Frame Int 2)).map some
        = none := by
      show Option.map some (andO (ltI (some (.atom ((m + 1 : Nat) : Int))) (some (.atom 1)))
        (some (.atom acc))) = none
      rw [ltI_succ]
      rfl
    have hu : whileNext tlP 0 scUs ⟨[.atom ((m + 1 : Nat) : Int), .atom acc], hl⟩ =
        some (some ⟨[.atom (((m + 1 : Nat) : Int) - 1), .atom (acc + ((m + 1 : Nat) : Int))], rfl⟩) :=
      rfl
    have ih := sc_while m (acc + ((m + 1 : Nat) : Int))
      ⟨[.atom (((m + 1 : Nat) : Int) - 1), .atom (acc + ((m + 1 : Nat) : Int))], rfl⟩
      (by show [_, _] = [_, _]; rw [succ_sub_one])
    rw [show acc + tri (m + 1) = acc + ((m + 1 : Nat) : Int) + tri m from (Int.add_assoc _ _ _).symm]
    exact WhileR.next ht hu ih

/-- `sc` の本体は1行の形 `g | f us`。 -/
theorem sc_whileForm : WhileForm tlP 0 (fun fr => (scG.cfVal fr).map some) scUs :=
  WhileForm.line rfl ⟨⟨trivial, trivial⟩, trivial⟩ (by
    intro u hu
    cases hu with
    | head => exact ⟨trivial, trivial⟩
    | tail _ hu =>
      cases hu with
      | head => exact ⟨trivial, trivial⟩
      | tail _ hu => cases hu)

/-- `sc m` は `tri m`。`acc` の初めの値は既定値 0。 -/
theorem sc_eval (m : Nat) : Eval tlP fr0 (.call 0 [.lit (m : Int)]) (some (.atom (tri m))) := by
  obtain ⟨o, hb, ho⟩ := while_body sc_whileForm (sc_while m 0 ⟨[.atom (m : Int), .atom 0], rfl⟩ rfl)
  have h := Eval.call (P := tlP) (fr := fr0) (f := 0) (as := [.lit (m : Int)])
    (w := [some (.atom (m : Int))]) (sfr := [(.atom (m : Int), .arg), (.atom 0, .dflt)])
    (.cons (.lit _) trivial (.lit _) .nil) rfl hb
  rw [ho, Int.zero_add] at h
  exact h

/-- `tri 3` は 6。 -/
example : tri 3 = 6 := rfl

/-- `cnt` の、席の値が 3 の枠から始めた while は、`next`・`next`・`void` の順で `!_` で抜ける。 -/
theorem cnt_while :
    WhileR (fun fr => (cntG.cfVal fr).map some) (whileNext tlP 2 cntUs)
      (⟨[.atom 3], rfl⟩ : Frame Int 1) none :=
  WhileR.next rfl rfl (WhileR.next rfl rfl (WhileR.void rfl rfl))

/-- `lp`（`exP` の名前 2）は自分を末尾で呼ぶだけで回る。 -/
theorem lp_tailSelf : TailSelf exP 2 :=
  TailB.expr (TailE.self (by
    intro a ha
    cases ha with
    | head => trivial
    | tail _ h => cases h))

/-- `lp 0` の1周：本体の入口から、`lp` の枠1つの積みの上の走りで実引数を読み終えた所に着き（積んだ数と
取り出した数は 1 と 1、積んだ枠の数と取り出した枠の数は 0 と 0）、そこからの替える1歩で同じ本体の
入口に戻る。 -/
theorem lp_round :
    RunTOn exP [.frame 2 (⟨[.atom 0], rfl⟩ : Frame Int 1)]
      (.evB (exP 2).body ⟨[.atom 0], rfl⟩ [.frame 2 (⟨[.atom 0], rfl⟩ : Frame Int 1)])
      (.args .eval 2 [some (.atom 0)] [] (⟨[.atom 0], rfl⟩ : Frame Int 1)
        [.frame 2 (⟨[.atom 0], rfl⟩ : Frame Int 1)]) 1 1 0 0 ∧
    StepT exP (.args .eval 2 [some (.atom 0)] [] (⟨[.atom 0], rfl⟩ : Frame Int 1)
        [.frame 2 (⟨[.atom 0], rfl⟩ : Frame Int 1)])
      (.swap (.frame 2 (⟨[.atom 0], rfl⟩ : Frame Int 1)) (.frame 2 (⟨[.atom 0], rfl⟩ : Frame Int 1)))
      (.evB (exP 2).body ⟨[.atom 0], rfl⟩ [.frame 2 (⟨[.atom 0], rfl⟩ : Frame Int 1)]) :=
  ⟨.step (stepT_stay Step.bodyExpr) (over_self _) (.step (stepT_stay Step.call) (over_self _)
    (.step (stepT_pushK Step.argIn) (over_self _)
      (.step (stepT_stay Step.var) (over_cons _ (over_self _))
        (.step (stepT_pop Step.popKont) (over_self _)
          (.step (stepT_stay (Step.argOut (by exact trivial))) (over_self _)
            (.refl (over_self _))))))),
    StepT.swap (p := .eval) (f := 2) (sfr := [(.atom 0, .arg)]) trivial rfl⟩

/-- `lp` の枠1つの積みの上の走りで、本体の入口から、4つの数え 2・2・1・1 で同じ本体の入口に着く物は
無い（`lp_round` と `over_or_ret_swap_excl`）。 -/
example : ¬ RunTOn exP [.frame 2 (⟨[.atom 0], rfl⟩ : Frame Int 1)]
    (.evB (exP 2).body ⟨[.atom 0], rfl⟩ [.frame 2 (⟨[.atom 0], rfl⟩ : Frame Int 1)])
    (.evB (exP 2).body ⟨[.atom 0], rfl⟩ [.frame 2 (⟨[.atom 0], rfl⟩ : Frame Int 1)]) 2 2 1 1 :=
  over_or_ret_swap_excl (c' := 0) lp_round.1 lp_round.2 rfl

/-- `lp 0` の、実引数を読み終えた所からは、`lp` の枠1つの積みの上の走りは1歩も進まない
（`runTOn_tail_args_stays`）。 -/
example {st' : St Int} {a b af bf : Nat}
    (h : RunTOn exP [.frame 2 (⟨[.atom 0], rfl⟩ : Frame Int 1)]
      (.args .eval 2 [some (.atom 0)] [] (⟨[.atom 0], rfl⟩ : Frame Int 1)
        [.frame 2 (⟨[.atom 0], rfl⟩ : Frame Int 1)]) st' a b af bf) :
    st' = .args .eval 2 [some (.atom 0)] [] (⟨[.atom 0], rfl⟩ : Frame Int 1)
      [.frame 2 (⟨[.atom 0], rfl⟩ : Frame Int 1)] ∧ a = 0 ∧ b = 0 ∧ af = 0 ∧ bf = 0 :=
  runTOn_tail_args_stays (P := exP) (f := 2)
    (rfl : seat (exP 2).params [some (.atom 0)] = some ([(.atom 0, .arg)], [])) h

/-- `lp 0` の1周の走り：本体の入口から同じ本体の入口へ戻る走りがあり、4つの数えは 2・2・1・1。 -/
example : ∃ a b af bf, RunT exP (.evB (exP 2).body ⟨[.atom 0], rfl⟩ [.frame 2 (⟨[.atom 0], rfl⟩ : Frame Int 1)])
    (.evB (exP 2).body ⟨[.atom 0], rfl⟩ [.frame 2 (⟨[.atom 0], rfl⟩ : Frame Int 1)]) a b af bf ∧
    a = 2 ∧ b = 2 ∧ af = 1 ∧ bf = 1 :=
  ⟨_, _, _, _, .step (stepT_stay Step.bodyExpr) (.step (stepT_stay Step.call)
    (.step (stepT_pushK Step.argIn) (.step (stepT_stay Step.var) (.step (stepT_pop Step.popKont)
      (.step (stepT_stay (Step.argOut trivial))
        (.step (StepT.swap (p := .eval) (f := 2) (sfr := [(.atom 0, .arg)]) trivial rfl)
          (.refl _))))))), rfl, rfl, rfl, rfl⟩

/-- `lp 0` を始めから走らせると、積んだ枠が2つ、取り出した枠が1つの走りで本体の入口に着き、その所の
積みは `lp` の枠1つ。 -/
example : ∃ (a b af bf : Nat),
    RunT exP (.ev .eval (.call 2 [.lit 0]) fr0 [])
      (.evB (exP 2).body ⟨[.atom 0], rfl⟩ [.frame 2 (⟨[.atom 0], rfl⟩ : Frame Int 1)]) a b af bf ∧
    frames [.frame 2 (⟨[.atom 0], rfl⟩ : Frame Int 1)] = 1 ∧ af = 2 ∧ bf = 1 :=
  ⟨_, _, _, _,
    .step (stepT_stay Step.call) (.step (stepT_pushK Step.argIn) (.step (stepT_stay Step.lit)
      (.step (stepT_pop Step.popKont) (.step (stepT_stay (Step.argOut trivial))
        (.step (StepT.keep (Step.enter (p := .eval) (f := 2) (sfr := [(.atom 0, .arg)]) trivial rfl)
            (fun hh => by exact hh.2))
          (.step (stepT_stay Step.bodyExpr) (.step (stepT_stay Step.call)
            (.step (stepT_pushK Step.argIn) (.step (stepT_stay Step.var)
              (.step (stepT_pop Step.popKont) (.step (stepT_stay (Step.argOut trivial))
                (.step (StepT.swap (p := .eval) (f := 2) (sfr := [(.atom 0, .arg)]) trivial rfl)
                  (.refl _))))))))))))),
    rfl, rfl, rfl⟩

/-- `lp` の本体を `lp` の枠1つの真上で走らせ始めると、本体に入るどの所でも、積みは `lp` の
枠1つで、そこまでの数えは釣り合う。 -/
example {fr₀ : Frame Int (exP 2).n} {k : Nat} {b : Body Int k} {fr : Frame Int k}
    {t : List (Ent Int)} {a c af cf : Nat}
    (h : RunTOn exP [] (.evB (exP 2).body fr₀ [.frame 2 fr₀]) (.evB b fr t) a c af cf) :
    t = [.frame 2 fr] ∧ c = a ∧ cf = af :=
  tail_head_stack lp_tailSelf h

/-- `lp (3 < 2)` を空の積みで走らせると、枠を1つも積まずに、積んだ数と取り出した数が等しい走りで、
`!_` を持って空の積みへ戻る。 -/
example : ∃ a b af bf, RunT exP (.ev .eval (.call 2 [.prim ltI (.lit 3) (.lit 2)]) fr0 [])
    (.ret none []) a b af bf ∧ a = b ∧ af = 0 ∧ bf = 0 :=
  ⟨_, _, _, _,
    .step (stepT_stay Step.call) (.step (stepT_pushK Step.argIn) (.step (stepT_pushK Step.opIn)
      (.step (stepT_stay Step.lit) (.step (stepT_pop Step.popKont) (.step (stepT_pushK Step.opMid)
        (.step (stepT_stay Step.lit) (.step (stepT_pop Step.popKont) (.step (stepT_stay Step.opOut)
          (.step (stepT_pop Step.popKont) (.step (stepT_stay (Step.argOut trivial))
            (.step (stepT_stay (Step.short (f := 2) (w := [none]) rfl)) (.refl _)))))))))))),
    rfl, rfl, rfl⟩

/-- `lp (3 < 2)`：実引数の値が `!_` で席が置けず、実引数を読み終えた所からの1歩は、積みを変えずに
`!_` を持って戻る `short` だけ。 -/
example (m : MoveT Int) (st' : St Int) :
    StepT exP (.args .eval 2 [none] [] fr0 []) m st' ↔ m = .one .stay ∧ st' = .ret none [] := by
  rw [short_only (rfl : seat (exP 2).params [none] = none)]
  constructor
  · intro ⟨_, h1, h2⟩
    exact ⟨h1, h2⟩
  · intro ⟨h1, h2⟩
    exact ⟨rfl, h1, h2⟩

/-- `f2 (f2 1) 1 2` を替える機械で空の積みで走らせると、積みの機械と同じ所（実引数の根 `f2 1` の
実引数 1 を読み終えた所）に、外の呼び出しの実引数の継ぎ1つを積んだ積みで着く。 -/
example : ∃ a b af bf, RunT exP (.ev .eval (.call 0 [.call 0 [.lit 1], .lit 1, .lit 2]) fr0 [])
    (.args .root 0 [some (.atom 1)] [] fr0 [.kont fr0 (.arg .eval 0 [] [.lit 1, .lit 2] .cat)])
    a b af bf :=
  ⟨_, _, _, _, .step (stepT_stay Step.call) (.step (stepT_pushK Step.argIn)
    (.step (stepT_stay Step.call) (.step (stepT_pushK Step.argIn) (.step (stepT_stay Step.lit)
      (.step (stepT_pop Step.popKont) (.step (stepT_stay (Step.argOut trivial)) (.refl _)))))))⟩

/-- `f2 (f2 1) 1 2`：替える機械でも、実引数の根 `f2 1` の実引数を読み終えた所からの1歩は無い。 -/
example (m : MoveT Int) (st' : St Int) :
    ¬ StepT exP (.args .root 0 [some (.atom 1)] [] fr0 [.kont fr0 (.arg .eval 0 [] [.lit 1, .lit 2] .cat)])
      m st' :=
  stepT_stuck_iff.mpr (stuck_root (fun hp => absurd hp.2 (by decide))) m st'

/-- `sc 3` は 6。替える機械でも、空の積みで走らせると 6 を持って空の積みへ戻る。 -/
example : ∃ n nf, RunT tlP (.ev .eval (.call 0 [.lit 3]) fr0 []) (.ret (some (.atom 6)) []) n n nf nf :=
  eval_runT_nil (sc_eval 3)

/-- `sc m` は `tri m`：`call_while` の ← からも出る。 -/
example (m : Nat) : Eval tlP fr0 (.call 0 [.lit (m : Int)]) (some (.atom (tri m))) := by
  refine (call_while sc_whileForm).mpr
    (Or.inl ⟨[some (.atom (m : Int))], .cons (.lit _) trivial (.lit _) .nil,
      Or.inr ⟨[(.atom (m : Int), .arg), (.atom 0, .dflt)], rfl, ?_⟩⟩)
  have h := sc_while m 0 ⟨[.atom (m : Int), .atom 0], rfl⟩ rfl
  rw [Int.zero_add] at h
  exact h

/-- `sc` の while の軌道 (3,0)→(2,3)→(1,5)→(0,6)：替える機械は、空の積みの上の (3,0) の本体の
入口から、(0,6) の本体の入口へ、数えの釣り合った走りで着く（`rounds_runT` の3周）。 -/
example : ∃ n nf, RunTOn tlP [] (.evB (tlP 0).body (⟨[.atom 3, .atom 0], rfl⟩ : Frame Int 2)
      [.frame 0 (⟨[.atom 3, .atom 0], rfl⟩ : Frame Int 2)])
    (.evB (tlP 0).body (⟨[.atom 0, .atom 6], rfl⟩ : Frame Int 2)
      [.frame 0 (⟨[.atom 0, .atom 6], rfl⟩ : Frame Int 2)]) n n nf nf :=
  rounds_runT sc_whileForm
    (Rounds.next rfl rfl (Rounds.next rfl rfl (Rounds.next rfl rfl (Rounds.here _)))) []

/-- R83：`seat psSc [none, some 7]` では、`!_` は消えて裸の口 `n` を使わず、7 が `n` を取り、`acc`
は既定値 0。 -/
example : seat psSc [none, some (.atom 7)] = some ([(.atom 7, .arg), (.atom 0, .dflt)], []) := rfl
/-- `seat psSc [none]` は `none`：`!_` は消えて、裸の口 `n` が埋まらない（`seat_none_of_few`）。 -/
example : seat psSc [none] = none := seat_none_of_few psSc (by decide)
/-- 裸の口1つの関数に `!_` だけを置くと、席は置けない（`bare_void_seat`）。 -/
example : seat (.bare .nil : Params Int 0 1) [none] = none :=
  bare_void_seat (V := Int) (ps := .bare .nil) (by exact trivial) (List.mem_cons_self ..) (Nat.le_refl 1)

/-- `sc (3 < 2) 7` は 28：`!_` は消えて裸の口 `n` を使わず、7 が `n` を取り、`acc` は既定値 0。
初めの席が置けて、`!_` で抜けずに本体に入り、28 を返す（`sc_while` と `call_while` から）。 -/
example : Eval tlP fr0 (.call 0 [.prim ltI (.lit 3) (.lit 2), .lit 7]) (some (.atom 28)) := by
  have hw := sc_while 7 0
    (seatFrame (rfl : seat psSc [none, some (.atom 7)] = some ([(.atom 7, .arg), (.atom 0, .dflt)], [])))
    rfl
  have h28 : (0 : Int) + tri 7 = 28 := rfl
  rw [h28] at hw
  exact (call_while sc_whileForm).mpr (Or.inl ⟨[none, some (.atom 7)],
    .cons (Eval.prim (Eval.lit 3) (Eval.lit 2) rfl) trivial (.prim _ _ _)
      (.cons (Eval.lit 7) trivial (.lit 7) .nil),
    Or.inr ⟨[(.atom 7, .arg), (.atom 0, .dflt)], rfl, hw⟩⟩)

/-- 腕の形の `sc`（`tlP` の名前 1）の本体は、腕1つと既定の行の形。 -/
theorem scA_whileForm : WhileForm tlP 1
    (fun fr => ((Expr.prim ltI (.var ⟨0, by decide⟩) (.lit 1) : Expr Int 2).cfVal fr).map
      fun _ => (Expr.var ⟨1, by decide⟩ : Expr Int 2).cfVal fr) scUs :=
  WhileForm.arm rfl ⟨trivial, trivial⟩ trivial (@whileForm_us Int tlP 0 _ _ sc_whileForm)

/-- 腕の形の `sc` でも、`m` を渡した呼び出しの答えは `tri m`。 -/
theorem scA_eval (m : Nat) : Eval tlP fr0 (.call 1 [.lit (m : Int)]) (some (.atom (tri m))) := by
  have hw := whileR_congr (x := (⟨[.atom (m : Int), .atom 0], rfl⟩ : Frame Int 2))
    (test' := fun fr => ((Expr.prim ltI (.var ⟨0, by decide⟩) (.lit 1) : Expr Int 2).cfVal fr).map
      fun _ => (Expr.var ⟨1, by decide⟩ : Expr Int 2).cfVal fr)
    (upd' := whileNext tlP 1 scUs)
    (fun x => by
      show Option.map some (andO (ltI (some (x.get ⟨0, by decide⟩)) (some (.atom 1)))
          (some (x.get ⟨1, by decide⟩))) =
        Option.map (fun _ => some (x.get ⟨1, by decide⟩))
          (ltI (some (x.get ⟨0, by decide⟩)) (some (.atom 1)))
      cases ltI (some (x.get ⟨0, by decide⟩)) (some (.atom 1)) <;> rfl)
    (fun _ => rfl) (sc_while m 0 ⟨[.atom (m : Int), .atom 0], rfl⟩ rfl)
  obtain ⟨o, hb, ho⟩ := while_body scA_whileForm hw
  have h := Eval.call (P := tlP) (fr := fr0) (f := 1) (as := [.lit (m : Int)])
    (w := [some (.atom (m : Int))]) (sfr := [(.atom (m : Int), .arg), (.atom 0, .dflt)])
    (.cons (.lit _) trivial (.lit _) .nil) rfl hb
  rw [ho, Int.zero_add] at h
  exact h

/-- `cnt` の本体は1行の形 `g | f us`。 -/
theorem cnt_whileForm : WhileForm tlP 2 (fun fr => (cntG.cfVal fr).map some) cntUs :=
  WhileForm.line rfl ⟨⟨trivial, trivial⟩, trivial⟩ (by
    intro u hu
    cases hu with
    | head => exact ⟨⟨trivial, trivial⟩, trivial⟩
    | tail _ hu => cases hu)

/-- `cnt 3` は `!_`。 -/
theorem cnt_void : Eval tlP fr0 (.call 2 [.lit 3]) none := by
  obtain ⟨o, hb, ho⟩ := while_body cnt_whileForm cnt_while
  have h := Eval.call (P := tlP) (fr := fr0) (f := 2) (as := [.lit 3])
    (w := [some (.atom 3)]) (sfr := [(.atom 3, .arg)]) (.cons (.lit _) trivial (.lit _) .nil) rfl hb
  rw [ho] at h
  exact h

/-- `cnt 3` の答え `!_` から、`call_while` の → で、席の値が 3 の枠から始めた while の答えも `!_`。 -/
example : WhileR (fun fr => (cntG.cfVal fr).map some) (whileNext tlP 2 cntUs)
    (⟨[.atom 3], rfl⟩ : Frame Int 1) none := by
  obtain ⟨w, ha, h⟩ := ((call_while cnt_whileForm).mp cnt_void).resolve_right
    (fun ⟨hc, _⟩ => seqLast_no_args (g := 2) hc (EvalArgs.cons (.lit _) trivial (.lit _) .nil))
  have hw : w = [some (.atom 3)] := evalArgs_cfVal (fun u hu => by
    cases hu with
    | head => trivial
    | tail _ h => cases h) ha
  subst hw
  rcases h with ⟨hs, _⟩ | ⟨sfr, hs, hwr⟩
  · have h' : (none : Option (List (Val Int × Src) × List (Val Int))) =
        some ([(.atom 3, .arg)], []) := hs.symm
    cases h'
  · have h' : (some ([(.atom 3, .arg)], []) : Option (List (Val Int × Src) × List (Val Int))) =
        some (sfr, []) := hs
    cases h'
    exact hwr

/-- `cnt` の本体を `cnt` の枠1つの真上で走らせ始めると、空の積みへ戻るまで、積みの枠は1つ
（`whileForm_tailSelf` と `tail_one_frame`）。 -/
example {fr₀ : Frame Int (tlP 2).n} {st : St Int} {a c af cf : Nat}
    (h : RunTOn tlP [] (.evB (tlP 2).body fr₀ [.frame 2 fr₀]) st a c af cf) :
    frames st.stk = 1 ∨ ∃ r, st = .ret r [] :=
  tail_one_frame (whileForm_tailSelf cnt_whileForm) h

/-- `cnt` の席の値が 1 の周の枠では、末尾の実引数 `(1 - 1) > 0` の値が `!_` で、裸の口だけの `cnt`
は `!_` で抜け、本体の答えを1度潰した物も `!_`（`while_void_bare`）。 -/
example : WhileR (fun fr => (cntG.cfVal fr).map some) (whileNext tlP 2 cntUs)
      (⟨[.atom 1], rfl⟩ : Frame Int 1) none ∧
    ∃ o, EvalB tlP (⟨[.atom 1], rfl⟩ : Frame Int 1) (tlP 2).body o ∧ o.join = none :=
  while_void_bare cnt_whileForm trivial (Nat.le_refl 1) rfl
    (by
      intro u hu
      cases hu with
      | head => trivial
      | tail _ hu => cases hu)
    (List.mem_cons_self ..)

/-- 比べ `m + 1 > 0` は成り立って `m + 1`。 -/
theorem gtI_succ (m : Nat) :
    gtI (some (.atom ((m + 1 : Nat) : Int))) (some (.atom 0)) = some (.atom ((m + 1 : Nat) : Int)) := by
  show (if (0 : Int) < ((m + 1 : Nat) : Int) then some (Val.atom ((m + 1 : Nat) : Int)) else none) = _
  exact ite_eq_left (Int.ofNat_lt.mpr (Nat.succ_pos m))

/-- `tv`（`tlP` の名前 3）は自分を末尾で呼ぶだけで回る。 -/
theorem tv_tailSelf : TailSelf tlP 3 :=
  TailB.arm ⟨trivial, trivial⟩
    (TailB.expr (TailE.self (by
      intro a ha
      cases ha with
      | head => exact ⟨trivial, trivial⟩
      | tail _ h => cases h)))
    (TailB.dflt (TailE.free trivial))

/-- `tv` の本体を `tv` の枠1つの真上で走らせ始めると、本体に入るどの所でも、積みは `tv` の
枠1つで、そこまでの数えは釣り合う。 -/
example {fr₀ : Frame Int (tlP 3).n} {k : Nat} {b : Body Int k} {fr : Frame Int k}
    {t : List (Ent Int)} {a c af cf : Nat}
    (h : RunTOn tlP [] (.evB (tlP 3).body fr₀ [.frame 3 fr₀]) (.evB b fr t) a c af cf) :
    t = [.frame 3 fr] ∧ c = a ∧ cf = af :=
  tail_head_stack tv_tailSelf h

/-- 席の値が `m` の枠の上で、`tv` の本体の答えは 0。 -/
theorem tv_body : ∀ (m : Nat) (fr : Frame Int 1), fr.1 = [.atom (m : Int)] →
    EvalB tlP fr (tlP 3).body (some (some (.atom 0)))
  | 0, ⟨l, hl⟩, h => by
    change l = _ at h
    subst h
    exact EvalB.cases (EvalArms.skip (Eval.prim (Eval.var _) (Eval.lit 0) rfl)
      (EvalArms.dflt (Eval.lit 0)))
  | m + 1, ⟨l, hl⟩, h => by
    change l = _ at h
    subst h
    have hc : Eval tlP (⟨[.atom ((m + 1 : Nat) : Int)], hl⟩ : Frame Int 1)
        (.prim gtI (.var ⟨0, by decide⟩) (.lit 0)) (some (.atom ((m + 1 : Nat) : Int))) :=
      Eval.prim (Eval.var _) (Eval.lit 0) (gtI_succ m).symm
    have ha : EvalArgs tlP 3 (⟨[.atom ((m + 1 : Nat) : Int)], hl⟩ : Frame Int 1)
        [.prim subI (.var ⟨0, by decide⟩) (.lit 1)] [some (.atom (((m + 1 : Nat) : Int) - 1))] :=
      .cons (Eval.prim (Eval.var _) (Eval.lit 1) rfl) trivial (.prim _ _ _) .nil
    have hb := tv_body m ⟨[.atom (((m + 1 : Nat) : Int) - 1)], rfl⟩
      (by show [_] = [_]; rw [succ_sub_one])
    have hcall := Eval.call (P := tlP) (f := 3) (sfr := [(.atom (((m + 1 : Nat) : Int) - 1), .arg)])
      ha rfl hb
    exact EvalB.cases (EvalArms.pick hc (EvalB.expr hcall))

/-- `tv 3` は 0。 -/
theorem tv_eval : Eval tlP fr0 (.call 3 [.lit 3]) (some (.atom 0)) := by
  have h := Eval.call (P := tlP) (fr := fr0) (f := 3) (as := [.lit 3]) (w := [some (.atom 3)])
    (sfr := [(.atom 3, .arg)]) (.cons (.lit _) trivial (.lit _) .nil) rfl (tv_body 3 _ rfl)
  exact h

/-- `tv 3` は、替える機械でも、空の積みで走らせると 0 を持って空の積みへ戻る。 -/
example : ∃ n nf, RunT tlP (.ev .eval (.call 3 [.lit 3]) fr0 []) (.ret (some (.atom 0)) []) n n nf nf :=
  eval_runT_nil tv_eval

/-- `tv` の本体の入口（席の値が 3 の枠）から、腕 `n > 0 : tv (n - 1)` の値を読み、`tv` の枠を替える
1歩で、席の値が 2 の枠の本体の入口に、空の積みの上の、数えの釣り合った走りで着く。 -/
example : ∃ n nf, RunTOn tlP []
    (.evB (tlP 3).body (⟨[.atom 3], rfl⟩ : Frame Int 1) [.frame 3 (⟨[.atom 3], rfl⟩ : Frame Int 1)])
    (.evB (tlP 3).body (⟨[.atom 2], rfl⟩ : Frame Int 1) [.frame 3 (⟨[.atom 2], rfl⟩ : Frame Int 1)])
    n n nf nf := by
  have hp : PickPath tlP (⟨[.atom 3], rfl⟩ : Frame Int 1) (tlP 3).body
      (.expr (.call 3 [.prim subI (.var ⟨0, by decide⟩) (.lit 1)])) :=
    PickPath.pick (x := .atom 3) (Eval.prim (Eval.var _) (Eval.lit 0) rfl) (PickPath.here _)
  obtain ⟨n₁, nf₁, h1⟩ := arm_on_blockT hp [.frame 3 (⟨[.atom 3], rfl⟩ : Frame Int 1)]
  have h2 : RunTOn tlP [.frame 3 (⟨[.atom 3], rfl⟩ : Frame Int 1)]
      (.evB (.expr (.call 3 [.prim subI (.var ⟨0, by decide⟩) (.lit 1)])) (⟨[.atom 3], rfl⟩ : Frame Int 1)
        [.frame 3 (⟨[.atom 3], rfl⟩ : Frame Int 1)])
      (.ev .eval (.call 3 [.prim subI (.var ⟨0, by decide⟩) (.lit 1)]) (⟨[.atom 3], rfl⟩ : Frame Int 1)
        [.frame 3 (⟨[.atom 3], rfl⟩ : Frame Int 1)]) 0 0 0 0 :=
    RunTOn.step (stepT_stay Step.bodyExpr) (over_self _) (RunTOn.refl (over_self _))
  have ha : EvalArgs tlP 3 (⟨[.atom 3], rfl⟩ : Frame Int 1) [.prim subI (.var ⟨0, by decide⟩) (.lit 1)]
      [some (.atom 2)] :=
    .cons (Eval.prim (Eval.var _) (Eval.lit 1) rfl) trivial (.prim _ _ _) .nil
  obtain ⟨n₃, nf₃, h3⟩ := tail_call_swaps (p := .eval) (f := 3) (g := 3) ha trivial
    (rfl : seat (tlP 3).params [some (.atom 2)] = some ([(.atom 2, .arg)], []))
    (⟨[.atom 3], rfl⟩ : Frame Int 1) []
  exact ⟨_, _, ((h1.trans h2).weaken).trans h3⟩

/-- `tv` の本体を `tv` の枠1つの真上で走らせ始めると、空の積みへ戻るまで、積みの枠は1つ
（`tail_one_frame`）。 -/
example {fr₀ : Frame Int (tlP 3).n} {st : St Int} {a c af cf : Nat}
    (h : RunTOn tlP [] (.evB (tlP 3).body fr₀ [.frame 3 fr₀]) st a c af cf) :
    frames st.stk = 1 ∨ ∃ r, st = .ret r [] :=
  tail_one_frame tv_tailSelf h

/-- `add (pp 3)` は、替える機械でも 6 を持って空の積みへ戻る（大きい歩みの導出 `add_pp3` から）。 -/
example : ∃ n nf, RunT rcP (.ev .eval (.call 0 [.call 1 [.lit 3]]) fr0 [])
    (.ret (some (.atom 6)) []) n n nf nf :=
  eval_runT_nil add_pp3

/-- `add (pp 3)~` は、替える機械でも 6 を持って空の積みへ戻る（大きい歩みの導出 `add_pp3_tilde`
から）。 -/
example : ∃ n nf, RunT rcP (.ev .eval (.call 0 [.postTilde (.call 1 [.lit 3])]) fr0 [])
    (.ret (some (.atom 6)) []) n n nf nf :=
  eval_runT_nil add_pp3_tilde

/-- 枠 `frS`（席 a に並び `1 2`）の `add a` を替える機械で空の積みで走らせると、a の並びが実引数の継ぎに
戻った所の1歩 `argSeqLast` で、`!_` を持って空の積みへ戻る。 -/
example : ∃ a b af bf, RunT rcP (.ev .eval (.call 0 [.var ⟨0, by decide⟩]) frS []) (.ret none [])
    a b af bf :=
  ⟨_, _, _, _, .step (stepT_stay Step.call) (.step (stepT_pushK Step.argIn)
    (.step (stepT_stay Step.var) (.step (stepT_pop Step.popKont)
      (.step (stepT_stay (Step.argSeqLast (xs := [.atom 1, .atom 2]) ((longB_iff _).mp rfl) rfl
        (by decide))) (.refl _)))))⟩

/-- `cl` の1行の `|` の左 `a < 0 & 0`。 -/
def clG : Expr Int 3 := .and (.prim ltI (.var ⟨0, by decide⟩) (.lit 0)) (.lit 0)

/-- `cl` の末尾の実引数 `a - 1` と `c`。 -/
def clUs : List (Expr Int 3) := [.prim subI (.var ⟨0, by decide⟩) (.lit 1), .var ⟨2, by decide⟩]

/-- while の例のプログラム。名前 0 は `cl : a b c ? (a < 0 & 0) | cl (a - 1) c`（裸の口3つ）。ほかの
名前の関数は、口が無く 0 を返す。 -/
def clP : Prog Int
  | 0 => ⟨3, psABC, .expr (.or clG (.call 0 clUs))⟩
  | _ => ⟨0, .nil, .expr (.lit 0)⟩

/-- `cl` の本体は1行の形 `g | f us`。 -/
theorem cl_whileForm : WhileForm clP 0 (fun fr => (clG.cfVal fr).map some) clUs :=
  WhileForm.line rfl ⟨⟨trivial, trivial⟩, trivial⟩ (by
    intro u hu
    cases hu with
    | head => exact ⟨trivial, trivial⟩
    | tail _ hu =>
      cases hu with
      | head => trivial
      | tail _ hu => cases hu)

/-- 席 a に 1、b に 0、c に並び `2 3` を持つ `cl` の周の枠。席の並びは、前置 `~` で1項にして渡した器で、
どう来たかは模型の外。 -/
def clFr : Frame Int 3 := ⟨[.atom 1, .atom 0, .seq [.atom 2, .atom 3]], rfl⟩

/-- 周の枠 `clFr` では、末尾の `cl (a - 1) c` は席の並びを最後の実引数に置いた形で（`seqLastB` が
`true`。前の実引数の値は1つで、残りの口は2つ）、その答えは `!_`（`seqLast_eval`）。 -/
example : seqLastB (clP 0).params clFr clUs = true ∧ Eval clP clFr (.call 0 clUs) none :=
  ⟨rfl, seqLast_eval (whileForm_us cl_whileForm) rfl⟩

/-- 周の枠 `clFr` では `test` が `none` で、次の状態は `some none` なので、while は次の周の本体に入らずに
`!_` で抜け、本体の答えを1度潰した物も `!_`（`while_void`）。 -/
example : WhileR (fun fr => (clG.cfVal fr).map some) (whileNext clP 0 clUs) clFr none ∧
    ∃ o, EvalB clP clFr (clP 0).body o ∧ o.join = none :=
  while_void cl_whileForm rfl rfl

/-- その周の枠から替える機械で本体を走らせ始めると、`!_` を持って空の積みへ戻る（`while_runT`）。 -/
example : ∃ n nf, RunTOn clP [] (.evB (clP 0).body clFr [.frame 0 clFr]) (.ret none [])
    n (n + 1) nf (nf + 1) :=
  while_runT cl_whileForm (WhileR.void rfl rfl) []

/-- 周の枠の c が 5 なら、末尾の実引数の値は2つで、裸の口3つの席は置けず（`seat` が `none`）、次の状態も
`some none`。 -/
example : whileNext clP 0 clUs (⟨[.atom 1, .atom 0, .atom 5], rfl⟩ : Frame Int 3) = some none := rfl

/-- 周の枠の a が -1 なら、`test` が値 0 で、while は 0 で抜ける。 -/
example : WhileR (fun fr => (clG.cfVal fr).map some) (whileNext clP 0 clUs)
    (⟨[.atom (-1), .atom 0, .seq [.atom 2, .atom 3]], rfl⟩ : Frame Int 3) (some (.atom 0)) :=
  WhileR.exit rfl

end TailExamples

end SignMath.Scope
