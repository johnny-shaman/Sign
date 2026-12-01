import SignMath.Scope.Core

/-!
# N. 受ける側：実引数1つが席の列へ渡す物と、後置 `~` の答え（Mathlib を使わない）

`Core.lean` の大きい歩みの上で、実引数1つが席の列へ渡す物（`EvalArgs P f fr [e] c` の `c`）と、
後置 `~` の答えを並べる。規則は `Core.lean` の物だけを使い、このファイルは規則を足さない。

このファイルの宣言は Mathlib を使わない。どの証明も `Classical.choice` を使わない
（`#print axioms` で確かめる）。次を示す。
- 値の段 `Val.level`・`levelL`（原子と番地は0階、並びは要素の段のいちばん上より1つ上）。
- 後置 `~` の答えは、中の答えが長さの約束を満たす2階以上の並びの時だけあり、それを1段下ろした並び
  （`tilde_inv`）。1段下ろすと段が1つ下がり（`lower1_level`）、1階の並びは下ろしても変わらない
  （`lower1_flat`）。
- 評価する所の1階の並びの後置 `~` には導出が無い（`tilde_flat_eval`）。実引数の所では、実引数の根で
  関数が残らず（`RootOk`）、根の呼び出しの答えが1階の並びなら、後置 `~` を付けた実引数と付けない
  実引数は同じ列を渡す（`tilde_flat_port`）。
- 実引数の根で関数が残らず、根の呼び出しの答えが長さの約束を満たす2階以上の並びなら、評価する所の
  後置 `~` の答えは1段下ろした並びで、実引数の所で渡す列は、呼ぶ関数が裸の口だけでその並びが1階の時、
  その並びの要素（`tilde_one_law`）。
- 実引数1つの逆転の補題（`recv_iff`。`EvalArgs` の規則を実引数1つの列で並べ直した物）と、その帰結。
  - 後置 `~` の無い実引数は、答えの値を1つ渡すか、答えが1階の並びならその要素を渡す（`recv_plain`）。
  - 後置 `~` の実引数は、根の呼び出しの答えを1段下ろした1階の並びの要素を渡す（`recv_tilde`）。
  - 答えが番地の実引数は、番地を1つ渡す（`recv_addr`）。
- 実引数の根で関数が残らない（`RootOk`）時、根の呼び出しの答えが並びの実引数に導出があるのは、呼ぶ
  関数が裸の口だけで、並びが長さの約束を満たす1階の時だけで、渡す列はその要素（`cat_iff`）。
- 導出のある実引数の列に置いた仮引数の名前の値は、並びでない（`bare_seq_unfed`）。
- 席の並びを最後の実引数に置いた形（`SeqLast`）の呼び出しの答えは `!_` だけ（`seqLast_iff`）。

例（例のプログラムは `Core.lean` の `rcP`）：
- 導出のある物：`(m2 1)~` は `1 2 3 4`、`f4 (m2 1)~` は 10、`fst $inc 5` は `$inc`。`add (pp 3)` は 6
  （`add_pp3`）・`add (pp 3)~` は 6（`add_pp3_tilde`）・枠 `frS` の `add a` は `!_`（`add_a`）は
  `Core.lean` に置く。
- 導出の無い物：`fst (m2 1)`・`f3 (m2 1)`・`sc (pp 3)`・`add (@$pp 3)`、枠 `frS` の `add a 5`・`inc a`・
  `add 1 a`・`add a~`・`inc (add a)`、評価する所の `(pp 3)~`。
-/

namespace SignMath.Scope

mutual
/-- 値の段。原子と番地は0階、並びは要素の段のいちばん上より1つ上。 -/
def Val.level {V : Type} : Val V → Nat
  | .atom _ => 0
  | .addr _ => 0
  | .seq xs => levelL xs + 1

/-- 並びの要素の段のいちばん上。 -/
def levelL {V : Type} : List (Val V) → Nat
  | [] => 0
  | x :: xs => max x.level (levelL xs)
end

section Receive
variable {V : Type} {P : Prog V}

/-- 実引数の列の値の列は、頭の実引数1つが渡す列と、残りの実引数の値の列を繋いだ物。 -/
theorem evalArgs_split {f : FnName} {k : Nat} {fr : Frame V k} {e : Expr V k}
    {as : List (Expr V k)} {w : List (Option (Val V))} :
    EvalArgs P f fr (e :: as) w ↔
      ∃ c w', EvalArgs P f fr [e] c ∧ EvalArgs P f fr as w' ∧ w = c ++ w' := by
  constructor
  · intro h
    cases h with
    | cons he hns hro ha => exact ⟨_, _, .cons he hns hro .nil, ha, rfl⟩
    | cat he hc hro hb hl hd ha hw =>
      exact ⟨_, _, .cat he hc hro hb hl hd .nil (List.append_nil _).symm, ha, hw⟩
    | catTilde he hc hro hb hl hd ha hw =>
      exact ⟨_, _, .catTilde he hc hro hb hl hd .nil (List.append_nil _).symm, ha, hw⟩
  · intro ⟨c, w', h1, h2, hw⟩
    subst hw
    cases h1 with
    | cons he hns hro hn =>
      cases hn
      exact .cons he hns hro h2
    | cat he hc hro hb hl hd hn hw =>
      cases hn
      exact .cat he hc hro hb hl hd h2 (by rw [hw, List.append_nil])
    | catTilde he hc hro hb hl hd hn hw =>
      cases hn
      exact .catTilde he hc hro hb hl hd h2 (by rw [hw, List.append_nil])

/-- 実引数1つの逆転の補題：`EvalArgs` の規則を、実引数1つの列で並べ直した物。 -/
theorem recv_iff {f : FnName} {k : Nat} {fr : Frame V k} {e : Expr V k}
    {c : List (Option (Val V))} :
    EvalArgs P f fr [e] c ↔
      (∃ r, Eval P fr e r ∧ NotSeq r ∧ RootOk P fr e ∧ c = [r]) ∨
      (∃ xs, Eval P fr e (some (.seq xs)) ∧ CallRoot e ∧ RootOk P fr e ∧
        (P f).params.allBareB = true ∧ Val.Long (.seq xs) ∧ deepB xs = false ∧
        c = xs.map some) ∨
      (∃ e' xs, e = .postTilde e' ∧ Eval P fr e' (some (.seq xs)) ∧ CallRoot e' ∧
        RootOk P fr e' ∧ (P f).params.allBareB = true ∧ Val.Long (.seq xs) ∧
        deepB (lower1 xs) = false ∧ c = (lower1 xs).map some) := by
  constructor
  · intro h
    cases h with
    | cons he hns hro hn =>
      cases hn
      exact Or.inl ⟨_, he, hns, hro, rfl⟩
    | cat he hc hro hb hl hd hn hw =>
      cases hn
      exact Or.inr (Or.inl ⟨_, he, hc, hro, hb, hl, hd, hw.trans (List.append_nil _)⟩)
    | catTilde he hc hro hb hl hd hn hw =>
      cases hn
      exact Or.inr (Or.inr ⟨_, _, rfl, he, hc, hro, hb, hl, hd, hw.trans (List.append_nil _)⟩)
  · intro h
    rcases h with ⟨r, he, hns, hro, hc⟩ | ⟨xs, he, hcr, hro, hb, hl, hd, hc⟩ |
      ⟨e', xs, hee, he, hcr, hro, hb, hl, hd, hc⟩
    · subst hc
      exact .cons he hns hro .nil
    · exact .cat he hcr hro hb hl hd .nil (hc.trans (List.append_nil _).symm)
    · subst hee
      exact .catTilde he hcr hro hb hl hd .nil (hc.trans (List.append_nil _).symm)

/-- 後置 `~` の答えがあるのは、中の答えが長さの約束を満たす2階以上の並びの時だけで、答えはそれを
1段下ろした並び。 -/
theorem tilde_inv {k : Nat} {fr : Frame V k} {e : Expr V k} {r : Option (Val V)}
    (h : Eval P fr (.postTilde e) r) :
    ∃ xs, Eval P fr e (some (.seq xs)) ∧ Val.Long (.seq xs) ∧ deepB xs = true ∧
      r = some (.seq (lower1 xs)) := by
  cases h with
  | postTilde he hl hd hr => exact ⟨_, he, hl, hd, hr⟩

/-- 後置 `~` の無い実引数1つは、答えの値を1つ渡すか、答えが1階の並びならその要素を渡す。 -/
theorem recv_plain {f : FnName} {k : Nat} {fr : Frame V k} {e : Expr V k}
    {c : List (Option (Val V))} (hp : ∀ e', e ≠ .postTilde e') (h : EvalArgs P f fr [e] c) :
    ∃ r, Eval P fr e r ∧
      (c = [r] ∨ ∃ xs, r = some (.seq xs) ∧ deepB xs = false ∧ c = xs.map some) := by
  rcases recv_iff.mp h with ⟨r, he, _, _, hc⟩ | ⟨xs, he, _, _, _, _, hd, hc⟩ | ⟨e', _, hee, _⟩
  · exact ⟨r, he, Or.inl hc⟩
  · exact ⟨_, he, Or.inr ⟨xs, rfl, hd, hc⟩⟩
  · exact absurd hee (hp e')

/-- 後置 `~` の実引数1つは、根の呼び出しの答えを1段下ろした1階の並びの要素を渡す。 -/
theorem recv_tilde {f : FnName} {k : Nat} {fr : Frame V k} {e : Expr V k}
    {c : List (Option (Val V))} (h : EvalArgs P f fr [.postTilde e] c) :
    ∃ xs, Eval P fr e (some (.seq xs)) ∧ CallRoot e ∧ deepB (lower1 xs) = false ∧
      c = (lower1 xs).map some := by
  rcases recv_iff.mp h with ⟨r, he, hns, _, _⟩ | ⟨_, _, hcr, _⟩ |
    ⟨e', xs, hee, he, hcr, _, _, _, hd, hc⟩
  · obtain ⟨_, _, _, _, hr⟩ := tilde_inv he
    subst hr
    exact False.elim hns
  · exact False.elim hcr
  · cases hee
    exact ⟨xs, he, hcr, hd, hc⟩

/-- 答えが番地の実引数1つは、番地を1つ渡す。 -/
theorem recv_addr {f : FnName} {k : Nat} {fr : Frame V k} {e : Expr V k}
    {c : List (Option (Val V))} {g : FnName} (h : EvalArgs P f fr [e] c)
    (he : Eval P fr e (some (.addr g))) : c = [some (.addr g)] := by
  rcases recv_iff.mp h with ⟨r, he', _, _, hc⟩ | ⟨xs, he', _⟩ | ⟨e', xs, hee, _⟩
  · rw [hc, eval_det he' _ he]
  · cases eval_det he _ he'
  · subst hee
    obtain ⟨_, _, _, _, hr⟩ := tilde_inv he
    cases hr

/-- 繋いだ並びの段は、前と後ろの段の大きい方。 -/
theorem levelL_append : ∀ (ys l : List (Val V)), levelL (ys ++ l) = max (levelL ys) (levelL l)
  | [], l => (Nat.zero_max _).symm
  | y :: ys, l => by
    show max y.level (levelL (ys ++ l)) = max (max y.level (levelL ys)) (levelL l)
    rw [levelL_append ys l, Nat.max_assoc]

/-- 要素に並びの無い並びの要素は、どれも0階。 -/
theorem flat_level : ∀ {xs : List (Val V)}, deepB xs = false → levelL xs = 0
  | [], _ => rfl
  | .seq _ :: _, h => by cases h
  | .atom _ :: xs, h => by
    show max 0 (levelL xs) = 0
    rw [Nat.zero_max]
    exact flat_level (xs := xs) h
  | .addr _ :: xs, h => by
    show max 0 (levelL xs) = 0
    rw [Nat.zero_max]
    exact flat_level (xs := xs) h

/-- 1階の並びは、1段下ろしても変わらない。 -/
theorem lower1_flat : ∀ {xs : List (Val V)}, deepB xs = false → lower1 xs = xs
  | [], _ => rfl
  | .seq _ :: _, h => by cases h
  | .atom v :: xs, h => congrArg (List.cons (Val.atom v)) (lower1_flat (xs := xs) h)
  | .addr f :: xs, h => congrArg (List.cons (Val.addr f)) (lower1_flat (xs := xs) h)

/-- 2階以上の並びを1段下ろすと、段が1つ下がる。 -/
theorem lower1_level : ∀ {xs : List (Val V)}, deepB xs = true →
    levelL (lower1 xs) + 1 = levelL xs
  | [], h => by cases h
  | .seq ys :: xs, _ => by
    show levelL (ys ++ lower1 xs) + 1 = max (levelL ys + 1) (levelL xs)
    rw [levelL_append]
    cases hd : deepB xs with
    | true => rw [← lower1_level hd, Nat.add_max_add_right]
    | false => rw [lower1_flat hd, flat_level hd, Nat.max_zero, Nat.max_zero]
  | .atom _ :: xs, h => by
    show max 0 (levelL (lower1 xs)) + 1 = max 0 (levelL xs)
    rw [Nat.zero_max, Nat.zero_max]
    exact lower1_level (xs := xs) h
  | .addr _ :: xs, h => by
    show max 0 (levelL (lower1 xs)) + 1 = max 0 (levelL xs)
    rw [Nat.zero_max, Nat.zero_max]
    exact lower1_level (xs := xs) h

/-- 実引数の所では、実引数の根で関数が残らず（`RootOk`）、根の呼び出しの答えが1階の並びなら、後置 `~`
を付けた実引数と付けない実引数は同じ列を渡す。 -/
theorem tilde_flat_port {f : FnName} {k : Nat} {fr : Frame V k} {e : Expr V k}
    {as : List (Expr V k)} {xs : List (Val V)} {w : List (Option (Val V))}
    (hc : CallRoot e) (hro : RootOk P fr e) (he : Eval P fr e (some (.seq xs)))
    (hd : deepB xs = false) :
    EvalArgs P f fr (.postTilde e :: as) w ↔ EvalArgs P f fr (e :: as) w := by
  constructor
  · intro h
    cases h with
    | cons he' hns _ _ =>
      obtain ⟨_, _, _, _, hr⟩ := tilde_inv he'
      subst hr
      exact False.elim hns
    | cat _ hc' _ _ _ _ _ _ => exact False.elim hc'
    | catTilde he' _ _ hb hl _ ha hw =>
      cases eval_det he _ he'
      rw [lower1_flat hd] at hw
      exact .cat he hc hro hb hl hd ha hw
  · intro h
    cases h with
    | cons he' hns _ _ =>
      rw [← eval_det he _ he'] at hns
      exact False.elim hns
    | cat he' _ _ hb hl _ ha hw =>
      cases eval_det he _ he'
      exact .catTilde he hc hro hb hl (by rw [lower1_flat hd]; exact hd) ha
        (by rw [lower1_flat hd]; exact hw)
    | catTilde _ _ _ _ _ _ _ _ => exact False.elim hc

/-- 評価する所では、1階の並びの後置 `~` に導出が無い。 -/
theorem tilde_flat_eval {k : Nat} {fr : Frame V k} {e : Expr V k} {xs : List (Val V)}
    {r : Option (Val V)} (he : Eval P fr e (some (.seq xs))) (hd : deepB xs = false) :
    ¬ Eval P fr (.postTilde e) r := by
  intro h
  obtain ⟨_, he', _, hd', _⟩ := tilde_inv h
  cases eval_det he _ he'
  rw [hd] at hd'
  cases hd'

/-- 実引数の根で関数が残らず（`RootOk`）、根の呼び出しの答えが長さの約束を満たす2階以上の並びなら、
評価する所の後置 `~` の答えは1段下ろした並び。実引数の所で渡す列は、呼ぶ関数が裸の口だけで、評価する
所の答えの並びが1階の時、その要素。 -/
theorem tilde_one_law {f : FnName} {k : Nat} {fr : Frame V k} {e : Expr V k} {xs : List (Val V)}
    (hc : CallRoot e) (hro : RootOk P fr e) (he : Eval P fr e (some (.seq xs)))
    (hl : Val.Long (.seq xs)) (hd : deepB xs = true) :
    Eval P fr (.postTilde e) (some (.seq (lower1 xs))) ∧
      ∀ c, EvalArgs P f fr [.postTilde e] c ↔
        (P f).params.allBareB = true ∧
          ∃ ys, Eval P fr (.postTilde e) (some (.seq ys)) ∧ deepB ys = false ∧ c = ys.map some := by
  refine ⟨Eval.postTilde he hl hd rfl, fun c => ⟨fun h => ?_, fun ⟨hb, ys, hy, hd1, hcy⟩ => ?_⟩⟩
  · rcases recv_iff.mp h with ⟨r, he', hns, _, _⟩ | ⟨_, _, hcr, _⟩ |
      ⟨e', xs', hee, he', _, _, hb, _, hd1, hc'⟩
    · obtain ⟨_, _, _, _, hr⟩ := tilde_inv he'
      subst hr
      exact False.elim hns
    · exact False.elim hcr
    · cases hee
      cases eval_det he _ he'
      exact ⟨hb, _, Eval.postTilde he hl hd rfl, hd1, hc'⟩
  · obtain ⟨xs', he', _, _, hr⟩ := tilde_inv hy
    cases eval_det he _ he'
    cases hr
    exact .catTilde he hc hro hb hl hd1 .nil (hcy.trans (List.append_nil _).symm)

/-- 実引数の根で関数が残らない（`RootOk`）時、根の呼び出しの答えが並びの実引数に導出があるのは、呼ぶ
関数が裸の口だけで、並びが長さの約束を満たす1階の時だけで、渡す列はその要素。 -/
theorem cat_iff {f : FnName} {k : Nat} {fr : Frame V k} {e : Expr V k} {as : List (Expr V k)}
    {xs : List (Val V)} {w : List (Option (Val V))}
    (hc : CallRoot e) (hro : RootOk P fr e) (he : Eval P fr e (some (.seq xs))) :
    EvalArgs P f fr (e :: as) w ↔
      (P f).params.allBareB = true ∧ Val.Long (.seq xs) ∧ deepB xs = false ∧
        ∃ w', EvalArgs P f fr as w' ∧ w = xs.map some ++ w' := by
  constructor
  · intro h
    cases h with
    | cons he' hns _ _ =>
      rw [← eval_det he _ he'] at hns
      exact False.elim hns
    | cat he' _ _ hb hl hd ha hw =>
      cases eval_det he _ he'
      exact ⟨hb, hl, hd, _, ha, hw⟩
    | catTilde _ _ _ _ _ _ _ _ => exact False.elim hc
  · intro ⟨hb, hl, hd, w', ha, hw⟩
    exact .cat he hc hro hb hl hd ha hw

/-- 導出のある実引数の列に置いた仮引数の名前の値は、並びでない。 -/
theorem bare_seq_unfed {f : FnName} {k : Nat} {fr : Frame V k} {i : Fin k} :
    ∀ {as : List (Expr V k)} {w : List (Option (Val V))}, EvalArgs P f fr as w →
      .var i ∈ as → NotSeq (some (fr.get i))
  | [], _, _, hi => by cases hi
  | _ :: _, _, h, hi => by
    cases hi with
    | head =>
      cases h with
      | cons he hns _ _ =>
        cases he
        exact hns
      | cat _ hc _ _ _ _ _ _ => exact False.elim hc
    | tail _ hi' =>
      cases h with
      | cons _ _ _ ha => exact bare_seq_unfed ha hi'
      | cat _ _ _ _ _ _ ha _ => exact bare_seq_unfed ha hi'
      | catTilde _ _ _ _ _ _ ha _ => exact bare_seq_unfed ha hi'

/-- 席の並びを最後の実引数に置いた形（`SeqLast`）の呼び出しの答えは `!_` だけ。 -/
theorem seqLast_iff {f : FnName} {k : Nat} {fr : Frame V k} {as : List (Expr V k)}
    {r : Option (Val V)} (hc : SeqLast P fr f as) : Eval P fr (.call f as) r ↔ r = none := by
  constructor
  · intro h
    cases h with
    | call ha _ _ => exact absurd ha (seqLast_no_args hc)
    | callShort ha _ => exact absurd ha (seqLast_no_args hc)
    | callSeqLast => rfl
  · intro hr
    subst hr
    obtain ⟨_, _, _, _, has, hpre, hfi, hl, hb, hn⟩ := hc
    exact Eval.callSeqLast has hpre hfi hl hb hn

end Receive

/-! ## 例 -/

section ReceiveExamples

/-- `(m2 1)~` は `1 2 3 4`。 -/
example : Eval rcP fr0 (.postTilde (.call 3 [.lit 1]))
    (some (.seq [.atom 1, .atom 2, .atom 3, .atom 4])) :=
  Eval.postTilde m21 ((longB_iff _).mp rfl) rfl rfl

/-- `f4 (m2 1)~` は 10：1段下ろした1階の並び `1 2 3 4` の要素を、裸の口4つへ繋ぐ。 -/
example : Eval rcP fr0 (.call 5 [.postTilde (.call 3 [.lit 1])]) (some (.atom 10)) := by
  have h := Eval.call (P := rcP) (fr := fr0) (f := 5) (as := [.postTilde (.call 3 [.lit 1])])
    (w := [some (.atom 1), some (.atom 2), some (.atom 3), some (.atom 4)])
    (sfr := [(.atom 1, .arg), (.atom 2, .arg), (.atom 3, .arg), (.atom 4, .arg)])
    (.catTilde m21 trivial m21_root rfl ((longB_iff _).mp rfl) rfl .nil rfl) rfl
    (.expr (.prim (.prim (.var _) (.var _) rfl) (.prim (.var _) (.var _) rfl) rfl))
  exact h

/-- `fst $inc 5` は `$inc`：番地は番地のまま、席を1つ取る。 -/
example : Eval rcP fr0 (.call 4 [.addrOf 7, .lit 5]) (some (.addr 7)) := by
  have h := Eval.call (P := rcP) (fr := fr0) (f := 4) (as := [.addrOf 7, .lit 5])
    (w := [some (.addr 7), some (.atom 5)]) (sfr := [(.addr 7, .arg), (.atom 5, .arg)])
    (.cons (.addrOf 7) trivial (.addrOf 7) (.cons (.lit 5) trivial (.lit 5) .nil)) rfl
    (.expr (.var _))
  exact h

/-- `fst (m2 1)` には導出が無い（`EvalArgs.cat` の前提の、並びが1階が欠ける）。 -/
example : ¬ ∃ r, Eval rcP fr0 (.call 4 [.call 3 [.lit 1]]) r := by
  intro ⟨r, h⟩
  have hargs : ∀ w, ¬ EvalArgs rcP 4 fr0 [.call 3 [.lit 1]] w := by
    intro w ha
    cases ha with
    | cons he hns _ _ =>
      have hx := eval_det he _ m21
      subst hx
      exact hns
    | cat he _ _ _ _ hd _ _ =>
      cases eval_det he _ m21
      cases hd
  cases h with
  | call ha _ _ => exact hargs _ ha
  | callShort ha _ => exact hargs _ ha
  | @callSeqLast _ _ _ _ _ i _ _ _ _ _ _ _ _ => exact i.elim0

/-- `f3 (m2 1)` には導出が無い（`EvalArgs.cat` の前提の、並びが1階が欠ける）。 -/
example : ¬ ∃ r, Eval rcP fr0 (.call 6 [.call 3 [.lit 1]]) r := by
  intro ⟨r, h⟩
  have hargs : ∀ w, ¬ EvalArgs rcP 6 fr0 [.call 3 [.lit 1]] w := by
    intro w ha
    cases ha with
    | cons he hns _ _ =>
      have hx := eval_det he _ m21
      subst hx
      exact hns
    | cat he _ _ _ _ hd _ _ =>
      cases eval_det he _ m21
      cases hd
  cases h with
  | call ha _ _ => exact hargs _ ha
  | callShort ha _ => exact hargs _ ha
  | @callSeqLast _ _ _ _ _ i _ _ _ _ _ _ _ _ => exact i.elim0

/-- `sc (pp 3)` には導出が無い（`EvalArgs.cat` の前提の、呼ぶ関数が裸の口だけが欠ける）。 -/
example : ¬ ∃ r, Eval rcP fr0 (.call 8 [.call 1 [.lit 3]]) r := by
  intro ⟨r, h⟩
  have hargs : ∀ w, ¬ EvalArgs rcP 8 fr0 [.call 1 [.lit 3]] w := by
    intro w ha
    cases ha with
    | cons he hns _ _ =>
      have hx := eval_det he _ pp3
      subst hx
      exact hns
    | cat _ _ _ hb _ _ _ _ => cases hb
  cases h with
  | call ha _ _ => exact hargs _ ha
  | callShort ha _ => exact hargs _ ha
  | @callSeqLast _ _ _ _ _ i _ _ _ _ _ _ _ _ => exact i.elim0

/-- `add (@$pp 3)` には導出が無い（`EvalArgs.cat` の前提の、根が `.call` が欠ける）。 -/
example : ¬ ∃ r, Eval rcP fr0 (.call 0 [.callAt (.addrOf 1) [.lit 3]]) r := by
  intro ⟨r, h⟩
  have hargs : ∀ w, ¬ EvalArgs rcP 0 fr0 [.callAt (.addrOf 1) [.lit 3]] w := by
    intro w ha
    cases ha with
    | cons he hns _ _ =>
      have hx := eval_det (at_dollar.mp he) _ pp3
      subst hx
      exact hns
    | cat _ hc _ _ _ _ _ _ => exact hc
  cases h with
  | call ha _ _ => exact hargs _ ha
  | callShort ha _ => exact hargs _ ha
  | @callSeqLast _ _ _ _ _ i _ _ _ _ _ _ _ _ => exact i.elim0

/-- 枠 `frS` の `add a 5` には導出が無い（`Eval.callSeqLast` の前提の、席の名前が最後の実引数が欠ける）。 -/
example : ¬ ∃ r, Eval rcP frS (.call 0 [.var ⟨0, by decide⟩, .lit 5]) r := by
  intro ⟨r, h⟩
  cases h with
  | call ha _ _ => exact evalArgs_var_seq rfl ha
  | callShort ha _ => exact evalArgs_var_seq rfl ha
  | @callSeqLast _ _ _ _ pre i _ _ has _ _ _ _ _ =>
    match pre, has with
    | [], has => cases has
    | [_], has => cases has
    | _ :: _ :: pre', has =>
      injection has with _ h2
      injection h2 with _ h3
      cases pre' <;> cases h3

/-- 枠 `frS` の `inc a` には導出が無い（`Eval.callSeqLast` の前提の、残りの口が2つ以上が欠ける）。 -/
example : ¬ ∃ r, Eval rcP frS (.call 7 [.var ⟨0, by decide⟩]) r := by
  intro ⟨r, h⟩
  cases h with
  | call ha _ _ => exact evalArgs_var_seq rfl ha
  | callShort ha _ => exact evalArgs_var_seq rfl ha
  | callSeqLast _ _ _ _ _ hn => exact Nat.not_succ_le_zero _ (Nat.le_of_succ_le_succ hn)

/-- 枠 `frS` の `add 1 a` には導出が無い（`Eval.callSeqLast` の前提の、残りの口が2つ以上が欠ける）。 -/
example : ¬ ∃ r, Eval rcP frS (.call 0 [.lit 1, .var ⟨0, by decide⟩]) r := by
  intro ⟨r, h⟩
  have hargs : ∀ w, ¬ EvalArgs rcP 0 frS [.lit 1, .var ⟨0, by decide⟩] w := by
    intro w ha
    cases ha with
    | cons _ _ _ ha' => exact evalArgs_var_seq rfl ha'
    | cat _ hc _ _ _ _ _ _ => exact hc
  cases h with
  | call ha _ _ => exact hargs _ ha
  | callShort ha _ => exact hargs _ ha
  | @callSeqLast _ _ _ _ pre i w _ has hpre _ _ _ hn =>
    match pre, has, hpre with
    | [], has, _ => cases has
    | [_], has, hpre =>
      cases has
      cases hpre with
      | cons he _ _ hn' =>
        cases hn'
        cases he
        exact absurd hn (by decide)
      | cat _ hc _ _ _ _ _ _ => exact hc
    | _ :: _ :: pre', has, _ =>
      injection has with _ h2
      injection h2 with _ h3
      cases pre' <;> cases h3

/-- 枠 `frS` の `add a~` には導出が無い（`EvalArgs.catTilde` の前提の、根が `.call` が欠ける）。 -/
example : ¬ ∃ r, Eval rcP frS (.call 0 [.postTilde (.var ⟨0, by decide⟩)]) r := by
  intro ⟨r, h⟩
  have hargs : ∀ w, ¬ EvalArgs rcP 0 frS [.postTilde (.var ⟨0, by decide⟩)] w := by
    intro w ha
    cases ha with
    | cons he hns _ _ =>
      obtain ⟨_, _, _, _, hr⟩ := tilde_inv he
      subst hr
      exact hns
    | cat _ hc _ _ _ _ _ _ => exact hc
    | catTilde _ hc _ _ _ _ _ _ => exact hc
  cases h with
  | call ha _ _ => exact hargs _ ha
  | callShort ha _ => exact hargs _ ha
  | callSeqLast has _ _ _ _ _ =>
    have hm := var_mem_of_split has
    cases hm with
    | tail _ hm => cases hm

/-- 枠 `frS` の `inc (add a)` には導出が無い（内の `add a` に `RootOk` が無い）。 -/
example : ¬ ∃ r, Eval rcP frS (.call 7 [.call 0 [.var ⟨0, by decide⟩]]) r := by
  intro ⟨r, h⟩
  have hro : ¬ RootOk rcP frS (.call 0 [.var ⟨0, by decide⟩]) := by
    intro hr
    cases hr with
    | call hw _ _ => exact evalArgs_var_seq rfl hw
  have hargs : ∀ w, ¬ EvalArgs rcP 7 frS [.call 0 [.var ⟨0, by decide⟩]] w := by
    intro w ha
    cases ha with
    | cons _ _ hr _ => exact hro hr
    | cat _ _ hr _ _ _ _ _ => exact hro hr
  cases h with
  | call ha _ _ => exact hargs _ ha
  | callShort ha _ => exact hargs _ ha
  | callSeqLast has _ _ _ _ _ =>
    have hm := var_mem_of_split has
    cases hm with
    | tail _ hm => cases hm

/-- 評価する所の `(pp 3)~` には導出が無い（`Eval.postTilde` の前提の、2階以上が欠ける）。 -/
example : ¬ ∃ r, Eval rcP fr0 (.postTilde (.call 1 [.lit 3])) r :=
  fun ⟨_, h⟩ => tilde_flat_eval pp3 rfl h

end ReceiveExamples

end SignMath.Scope
