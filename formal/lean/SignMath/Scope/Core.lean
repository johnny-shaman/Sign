import SignMath.Row

/-!
# N. `?` の左で積み、右で畳む：木・席・選び（Mathlib を使わない）

1つの関数の木を置く。仮引数の並び `Params`（`?` の左）と、本体 `Body`（`?` の右）。
このファイルは、木の形と、本体の意味に依らない2つの関数（席の置き方 `seat` と、枝の選び
`caseVal`）と、その上の定理を持つ。本体の上の意味（大きい歩み）は後の片でこのファイルに足し、
積みの機械は `Scope/Stack.lean` に置く。

`!_` は `Option` の `none` に置く（値の段の計算の `!_`。書いた `!_` は読む段が断る、R138）。
振り分けの演算 `andO`・`orO` と、口の段の消し `dropVoid`・行の模型 `row` は `Row.lean` の物を使う。

模型の範囲：
- 仮引数は、裸の口と既定値のある口の2つ。参照の口（括り）は入れない。
- 既定値の式は、前の席と字面と値の演算だけの式。呼び出しと Input の前置 `@` は入れない。
  値の演算は全域にする（既定値の式の答えが `!_` になる所は入れない）。
- `seat` は、評価する所（V4）での呼び出しの席の置き方を写す。何も受けていない関数は埋めない
  （R107）。0 口の関数（V12 のまだ）も、呼べば席の無い枠を作る。
- 席の実引数は、素の口に来た並びを先に要素へ繋いだ後の列とする（11-20 の決め）。素の口に並びが
  来る形は、後置 `~` の片で扱う。
- 並び `seq` は長さ2以上の約束（V2 の `[x] ≅ x`）で、型には入れていない。長さ 0 の流れ（R83）も
  入れない。
- `!_` が既定値のある口に当たるかは、前で消えた `!_` を除いて数える。R83 の「前から数えた位置」を
  こう数えるかは決まっていない（既定値の値は V12 のまだ）。割れる例は例の節に置く。
  `seat_front` と `row_eq_seat_bare` は、`!_` の無い実引数か裸の口だけの話で、この数え方に依らない。
- 枝の選び `caseVal` は 11-19 の枝の決め（U〔答え〕[2026-11-19 22:28:23 00bff48a]「枝にも当てる」。
  仕様・実装はまだ）に従う。仕様の V8・R128 は、値が `!_` の枝を次へ進める読み（鎖 `chainVal`）で
  書かれていて、2つが割れる所は `case_ne_chain_iff` が名指す。
- 既定の行は最後の裸の1行（R130）で、式にする。腕の無い `cases`（Sign では手続きになる）は、
  模型は許すが Sign の形でない。
- 後置 `~`（`postTilde`）は 11-20 の決め（1段下ろす）の側で、仕様の R51（撒く流れ）とは割れる。
  意味は後の片で置く。
- 式に無い物：`;`・`,`・並置の合成・関数の値・Input の `@`・鍵の所の `@`。番地の同一性は
  名前で比べる（木の同一性は入れない）。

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

end SignMath.Scope
