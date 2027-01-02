// AArch64 Linux の足場。役は x64-linux.s と同じ。
// コンパイルした関数との取り決め：引数は x0, x1（Float は d0）、呼び出しのスタックは x29、器の端は x28、ほかのレジスタは何も守らない。

	.set CALL_BYTES, 1 << 28          // 呼び出しのスタック（256 MiB）
	.set VESSEL_BYTES, 1 << 30        // 器のスタック（1 GiB）
	.set ARENA_BYTES, 1 << 30         // 要素になった器の積み場（1 GiB）
	.set KEEP_BYTES, 1 << 30          // 構造体の欄へ書いた並びの置き場（1 GiB）
	.set SPARE_BYTES, 1 << 30         // 2本目の器のスタック（1 GiB。Sign で書いたコンパイラだけが使う）
	.set ROOM_BYTES, 1 << 20          // 2本目に、これより溜まったら片付ける（sign_room の始めの値）
	.set GUARD_BYTES, 1 << 20
	.set OUT_BYTES, 1 << 16

	.macro lea reg, sym
	adrp \reg, \sym
	add \reg, \reg, :lo12:\sym
	.endm
	.macro get reg, sym
	adrp \reg, \sym
	ldr \reg, [\reg, :lo12:\sym]
	.endm
	.macro set_ reg, sym
	adrp x17, \sym
	str \reg, [x17, :lo12:\sym]
	.endm
	.macro sys n
	mov x8, #\n
	svc #0
	.endm
	.macro push reg
	str \reg, [x29, #-8]!
	.endm
	.macro pop reg
	ldr \reg, [x29], #8
	.endm

	.text
	.globl _start
_start:
	mov x0, #0                        // mmap：低い方から [番][呼び出し][器][番][要素][番][欄の並び][番][2本目][番]
	ldr x1, =CALL_BYTES + VESSEL_BYTES + ARENA_BYTES + KEEP_BYTES + SPARE_BYTES + 5 * GUARD_BYTES
	mov x2, #3
	mov x3, #0x4022                   // PRIVATE | ANONYMOUS | NORESERVE
	mov x4, #-1
	mov x5, #0
	sys 222
	cmn x0, #4096
	b.hi .Lnomem
	set_ x0, sign_low
	mov x19, x0
	mov x1, #GUARD_BYTES
	mov x2, #0
	sys 226                           // mprotect：下の番
	ldr x20, =CALL_BYTES + VESSEL_BYTES + GUARD_BYTES
	add x20, x19, x20
	set_ x20, sign_high
	mov x0, x20
	mov x1, #GUARD_BYTES
	mov x2, #0
	sys 226                           // 器の上の番
	add x20, x20, #GUARD_BYTES
	set_ x20, sign_arena
	ldr x0, =ARENA_BYTES
	add x0, x20, x0
	set_ x0, sign_end
	mov x1, #GUARD_BYTES
	mov x2, #0
	sys 226                           // 要素の上の番
	get x20, sign_end
	add x20, x20, #GUARD_BYTES
	set_ x20, sign_kept
	ldr x0, =KEEP_BYTES
	add x0, x20, x0
	set_ x0, sign_last
	mov x20, x0
	mov x1, #GUARD_BYTES
	mov x2, #0
	sys 226                           // 欄の並びの上の番
	add x20, x20, #GUARD_BYTES
	set_ x20, sign_under
	set_ x20, sign_spare
	ldr x0, =SPARE_BYTES
	add x0, x20, x0
	set_ x0, sign_over
	mov x1, #GUARD_BYTES
	mov x2, #0
	sys 226                           // 2本目の上の番
	lea x0, sign_altstack
	mov x1, #0
	sys 132                           // sigaltstack
	mov x0, #11                       // SIGSEGV
	lea x1, sign_action
	mov x2, #0
	mov x3, #8
	sys 134                           // rt_sigaction
	ldr x1, =CALL_BYTES + GUARD_BYTES
	add x29, x19, x1
	mov x28, x29
	bl sign_main
	bl sign_flush
	mov x0, #0
	sys 93
.Lnomem:
	lea x1, .Lnomem_text
	lea x2, .Lnomem_end
	b sign_die

// 根の行を1つ走らせる（x0 は行の関数）。資源を使い切ったら、行の答えは `!_` で、次の行へ進む。
	.globl sign_row
sign_row:
	push x30
	set_ x29, sign_row_sp
	set_ x28, sign_row_top
	get x1, sign_arena
	set_ x1, sign_row_arena
	blr x0
	get x28, sign_row_top
	get x1, sign_row_arena
	set_ x1, sign_arena
	set_ xzr, sign_row_sp
	pop x30
	b sign_tell
// 定義を1つ走らせる。答えは器のスタックにも残るので、端は戻さない。
	.globl sign_define
sign_define:
	push x30
	set_ x29, sign_row_sp
	set_ x28, sign_row_top
	get x1, sign_arena
	set_ x1, sign_row_arena
	mov x1, #1
	set_ x1, sign_row_def
	blr x0
	set_ xzr, sign_row_def
	set_ xzr, sign_row_sp
	pop x30
	b sign_tell
sign_row_cut:
	bl sign_flush
	lea x1, .Lcut_text
	lea x2, .Lcut_end
	sub x2, x2, x1
	mov x0, #2
	sys 64
	b .Lcut
// 走っている行を打ち切る（x0 は information の番号）。
	.globl sign_cut
sign_cut:
	lea x1, sign_notes
	ldrb w2, [x1, x0]
	orr w2, w2, #1
	strb w2, [x1, x0]
	get x1, sign_row_sp
	mov x29, x1
.Lcut:
	get x28, sign_row_top
	get x1, sign_row_arena
	set_ x1, sign_arena
	set_ xzr, sign_row_sp
	get x1, sign_row_def
	set_ xzr, sign_row_def
	cbnz x1, .Lquit
	lea x0, .Lvoid_text
	lea x1, .Lvoid_end
	bl sign_put_text
.Lquit:
	pop x30
// 立った印の information を書く。同じ物は1度だけ。
sign_tell:
	mov x23, x30
	lea x19, sign_notes
	lea x20, sign_notes_end
	lea x21, sign_note_text
.Ltell:
	cmp x19, x20
	b.eq .Ltold
	ldrb w1, [x19]
	cmp w1, #1
	b.ne .Lquiet
	mov w1, #3
	strb w1, [x19]
	bl sign_flush
	ldp x1, x2, [x21]
	sub x2, x2, x1
	mov x0, #2
	sys 64
.Lquiet:
	add x19, x19, #1
	add x21, x21, #16
	b .Ltell
.Ltold:
	ret x23

// SIGSEGV：番の頁に当たったのなら資源の打ち切り。それ以外はコンパイラの誤りなので、答えのふりをせずに止まる。
sign_fault:
	ldr x3, [x1, #16]                 // si_addr
	mov x5, #GUARD_BYTES
	get x4, sign_low
	sub x4, x3, x4
	cmp x4, x5
	b.lo .Lresource
	get x4, sign_high
	sub x4, x3, x4
	cmp x4, x5
	b.lo .Lresource
	get x4, sign_end
	sub x4, x3, x4
	cmp x4, x5
	b.lo .Lresource
	get x4, sign_last
	sub x4, x3, x4
	cmp x4, x5
	b.lo .Lresource
	get x4, sign_over
	sub x4, x3, x4
	cmp x4, x5
	b.hs .Lwild
.Lresource:
	get x4, sign_row_sp
	cbz x4, .Lwild
	str x4, [x2, #416]                // uc の x29
	lea x4, sign_row_cut
	str x4, [x2, #440]                // uc の pc
	ret
.Lwild:
	lea x1, .Lwild_text
	lea x2, .Lwild_end
	b sign_die
sign_restore:
	sys 139                           // rt_sigreturn

// まだ持っていない形に、走っていて来た（x0, x1 は文の頭と終わり）。
	.globl sign_stop
sign_stop:
	mov x19, x0
	mov x20, x1
	bl sign_flush
	lea x1, .Lstop_text
	lea x2, .Lstop_end
	sub x2, x2, x1
	mov x0, #2
	sys 64
	mov x1, x19
	sub x2, x20, x19
	mov x0, #2
	sys 64
	lea x1, .Lnewline
	add x2, x1, #1
sign_die:
	sub x2, x2, x1
	mov x0, #2
	sys 64
	mov x0, #70
	sys 93

// ---- 器の写し
// [x0, x1) を端へ写して、端を進める。
	.globl sign_append
sign_append:
	sub x2, x1, x0
	mov x1, x0
	mov x0, x28
	add x28, x28, x2
// x2 バイトを x1 から x0 へ、前から写す。
sign_copy:
	subs x2, x2, #16
	b.lo .Lsmall
.Lpairs:
	ldp x3, x4, [x1], #16
	stp x3, x4, [x0], #16
	subs x2, x2, #16
	b.hs .Lpairs
.Lsmall:
	adds x2, x2, #16
	b.eq .Lcopied
	tbz x2, #3, .Lbytes
	ldr x3, [x1], #8
	str x3, [x0], #8
	subs x2, x2, #8
	b.eq .Lcopied
.Lbytes:
	ldrb w3, [x1], #1
	strb w3, [x0], #1
	subs x2, x2, #1
	b.ne .Lbytes
.Lcopied:
	ret
// [x1, 端) を x0 へ詰めて、端を縮める（いつも下へ動かすので、重なっていても前から写せる）。
	.globl sign_settle
sign_settle:
	mov x2, x28
// [x1, x2) を x0 へ詰めて、そこを端にする。
	.globl sign_move
sign_move:
	sub x2, x2, x1
	add x28, x0, x2
	b sign_down
// 要素になる器 [x0, x1) を、要素の積み場へ移す。器のスタックの外に在る物は、もう動かないのでそのまま。答えは x0, x1。
	.globl sign_lodge
sign_lodge:
	get x3, sign_low
	ldr x4, =CALL_BYTES + GUARD_BYTES
	add x3, x3, x4
	cmp x0, x3
	b.lo .Lcopied
	get x3, sign_high
	lea x7, sign_arena
.Lstow:
	cmp x0, x3
	b.hs .Lcopied
	sub x2, x1, x0
	mov x1, x0
	ldr x0, [x7]
	add x0, x0, #7
	and x0, x0, #-8
	mov x5, x0
	add x6, x0, x2
	push x30
	bl sign_copy
	pop x30
	str x6, [x7]
	mov x0, x5
	mov x1, x6
	ret
// 構造体の欄へ書く並び [x0, x1) を、行が終わっても残る所へ写す。字面と、もう写した物は、そのまま。答えは x0, x1。
	.globl sign_keep
sign_keep:
	get x3, sign_low
	ldr x4, =CALL_BYTES + GUARD_BYTES
	add x3, x3, x4
	cmp x0, x3
	b.lo .Lcopied
	get x3, sign_end
	lea x7, sign_kept
	b .Lstow
// 16 バイトより近い所へ下ろす時は、2語ずつ読んで書くと重なるので、8 バイトずつ、8 より近ければ1バイトずつ写す。
sign_down:
	sub x3, x1, x0
	cmp x3, #16
	b.hs sign_copy
	cbz x3, .Lcopied
	cmp x3, #8
	b.lo .Lnear
	subs x2, x2, #8
	b.lo .Lless
.Lwords:
	ldr x3, [x1], #8
	str x3, [x0], #8
	subs x2, x2, #8
	b.hs .Lwords
.Lless:
	add x2, x2, #8
.Lnear:
	cbnz x2, .Lbytes
	ret

// ---- Sign で書いたコンパイラ（alpha2/sign/codegen.sn）の使う、器の扱い
// 取り決め：器は x0（頭）と x27（尻）。器のスタックは2本で、答えを書き足す方の端が x28、途中の物を置く方の端が sign_spare。
// sign_base は、今の呼び出しの連なりが始まった時の sign_spare で、そこから下は動かさない。x15・x16・x17 だけは、いつも潰してよい。
// [x0, x27) を、x28 へ続けて写す。
	.globl sign_pour
sign_pour:
	sub x27, x27, x0
	subs x27, x27, #8
	b.lo .Lpour_rest
.Lpour_words:
	ldr x17, [x0], #8
	str x17, [x28], #8
	subs x27, x27, #8
	b.hs .Lpour_words
.Lpour_rest:
	adds x27, x27, #8
	b.eq .Lpour_done
	ldr w17, [x0], #4                 // 残りは、文字1つ（4 バイト）
	str w17, [x28], #4
.Lpour_done:
	ret
// 構造体の欄へ書く器 [x0, x27) を、行が終わっても残る所へ写す。答えは x0, x27。
	.globl sign_hold
sign_hold:
	push x30
	push x28
	get x28, sign_kept
	add x28, x28, #7
	and x28, x28, #-8
	push x28
	bl sign_pour
	lea x16, sign_kept
	str x28, [x16]
	mov x27, x28
	pop x0
	pop x28
	pop x30
	ret
// 並びの要素になる器 [x0, x27) を、番地の組にして x28 へ書き足す。動きうる所（器のスタック2本の、今の行の分）に在る物は、先に要素の積み場へ写す。
	.globl sign_perch
sign_perch:
	get x16, sign_row_top
	cmp x0, x16
	b.lo .Lperch_here
	get x16, sign_high
	cmp x0, x16
	b.lo .Lperch_copy
	get x16, sign_under
	cmp x0, x16
	b.lo .Lperch_here
.Lperch_copy:
	push x30
	push x28
	get x28, sign_arena
	add x28, x28, #7
	and x28, x28, #-8
	push x28
	bl sign_pour
	lea x16, sign_arena
	str x28, [x16]
	mov x27, x28
	pop x0
	pop x28
	pop x30
.Lperch_here:
	stp x0, x27, [x28], #16
	ret
// 番地の組の並び [x0, x27) の中の器を、順に x28 へ写す（1段下ろす）。
	.globl sign_pour_rows
sign_pour_rows:
	push x30
.Lpour_row:
	cmp x0, x27
	b.eq .Lpour_rows_done
	stp x0, x27, [x29, #-16]!
	ldp x0, x27, [x0]
	bl sign_pour
	ldp x0, x27, [x29], #16
	add x0, x0, #16
	b .Lpour_row
.Lpour_rows_done:
	pop x30
	ret
// [x0, x27) を、x16 から始まる所へ置いて、そこを x28 にする（もう居れば写さない）。いつも、下へ動かすか、重ならない。
sign_land:
	cmp x0, x16
	b.eq .Lland_here
	mov x28, x16
	b sign_pour
.Lland_here:
	mov x28, x27
	ret
// 途中の物の側に在るかもしれない答えを、呼び出しが返ってから片付ける。x16 は sign_base。溢れの旗が立っていれば（答えが無ければ）、旗を残したまま端だけ戻す。
// 答えの下に溜まった物が、答えの半分より大きければ詰める。
	.globl sign_shrink
sign_shrink:
	b.vs .Lshrink_old
	cmp x0, x16
	b.lo .Lshrink_old
	get x17, sign_spare
	cmp x0, x17
	b.hs .Lshrink_old
	sub x17, x0, x16
	lsl x17, x17, #1
	sub x1, x27, x0
	cmp x17, x1
	b.lo .Lshrink_keep
	mov x2, x30
	mov x3, x28
	mov x28, x16
	bl sign_pour
	mov x27, x28
	mov x0, x16
	mov x28, x3
	mov x30, x2
.Lshrink_keep:
	set_ x27, sign_spare
	tst x0, x0
	ret
.Lshrink_old:
	set_ x16, sign_spare
	ret
// 末尾の輪で溜まった物を片付ける。x16 から、まだ読む器が x17 組在る（頭, 尻）。sign_base から sign_spare までに在る物だけを、低い方から順に詰める。
// 重なっている物と、隣り合う物は、一緒に動かす。潰すのは x0, x15, x16, x17, x27 だけ。
	.globl sign_tidy
sign_tidy:
	stp x1, x2, [x29, #-80]!
	stp x3, x4, [x29, #16]
	stp x5, x6, [x29, #32]
	stp x7, x30, [x29, #48]
	stp x8, x28, [x29, #64]
	mov x1, x16
	add x2, x1, x17, lsl #4           // 組の終わり
	get x28, sign_base
	get x8, sign_spare
	sub x3, x28, #1                   // ここまでは済んだ（元の番地で）
.Ltidy_next:
	mov x0, x8                        // 済んだ所より上で、いちばん低い頭
	mov x4, x1
.Ltidy_find:
	cmp x4, x2
	b.hs .Ltidy_found
	ldp x5, x6, [x4], #16
	cmp x5, x3
	b.ls .Ltidy_find
	cmp x5, x0
	b.hs .Ltidy_find
	mov x0, x5
	mov x27, x6
	b .Ltidy_find
.Ltidy_found:
	cmp x0, x8
	b.eq .Ltidy_done
.Ltidy_grow:
	mov x7, x27
	mov x4, x1
.Ltidy_touch:
	cmp x4, x2
	b.hs .Ltidy_grown
	ldp x5, x6, [x4], #16
	cmp x5, x0
	b.lo .Ltidy_touch
	cmp x5, x27
	b.hi .Ltidy_touch
	cmp x6, x27
	csel x27, x6, x27, hi
	b .Ltidy_touch
.Ltidy_grown:
	cmp x7, x27
	b.ne .Ltidy_grow
	mov x3, x27
	sub x7, x0, x28                   // 動かす幅
	mov x4, x1
.Ltidy_shift:
	cmp x4, x2
	b.hs .Ltidy_move
	ldp x5, x6, [x4], #16
	cmp x5, x0
	b.lo .Ltidy_shift
	cmp x5, x27
	b.hi .Ltidy_shift
	sub x5, x5, x7
	sub x6, x6, x7
	stp x5, x6, [x4, #-16]
	b .Ltidy_shift
.Ltidy_move:
	mov x16, x28
	bl sign_land
	b .Ltidy_next
.Ltidy_done:
	set_ x28, sign_spare
	get x0, sign_base                 // 残った物の2倍までは、次も溜めてよい
	sub x0, x28, x0
	lsl x0, x0, #1
	get x3, sign_room
	cmp x0, x3
	b.ls .Ltidy_enough
	set_ x0, sign_room
.Ltidy_enough:
	ldp x3, x4, [x29, #16]
	ldp x5, x6, [x29, #32]
	ldp x7, x30, [x29, #48]
	ldp x8, x28, [x29, #64]
	ldp x1, x2, [x29], #80
	ret
// 切り出し `xs ' [a ~ b]`。x1, x2 が器、x3 と x4 が両端の番号。負は後ろから、始まりが外なら無い、終わりは器の端まで。a が b より後ろなら逆順に写す（途中の物の側へ）。
	.globl sign_slice4
sign_slice4:
	mov x17, #2
	b .Lslice
	.globl sign_slice8
sign_slice8:
	mov x17, #3
	b .Lslice
	.globl sign_slice16
sign_slice16:
	mov x17, #4
.Lslice:
	sub x15, x2, x1
	asr x15, x15, x17                 // 要素の数
	add x16, x3, x15
	cmp x3, #0
	csel x3, x16, x3, lt
	cmp x3, x15
	b.hs sign_none
	add x16, x4, x15
	cmp x4, #0
	csel x4, x16, x4, lt
	bic x4, x4, x4, asr #63
	sub x16, x15, #1
	cmp x4, x15
	csel x4, x16, x4, ge
	cmp x3, x4
	b.gt .Lslice_back
	lsl x0, x3, x17
	add x0, x0, x1
	add x27, x4, #1
	lsl x27, x27, x17
	add x27, x27, x1
	tst x0, x0
	ret
.Lslice_back:
	mov x5, x28
	get x28, sign_spare
	mov x0, x28
	cmp x17, #3
	b.eq .Lslice_back8
	b.hi .Lslice_back16
.Lslice_back4:
	ldr w16, [x1, x3, lsl #2]
	str w16, [x28], #4
	sub x3, x3, #1
	cmp x3, x4
	b.ge .Lslice_back4
	b .Lslice_done
.Lslice_back16:
	add x16, x1, x3, lsl #4
	ldp x16, x17, [x16]
	stp x16, x17, [x28], #16
	sub x3, x3, #1
	cmp x3, x4
	b.ge .Lslice_back16
	b .Lslice_done
.Lslice_back8:
	ldr x16, [x1, x3, lsl #3]
	str x16, [x28], #8
	sub x3, x3, #1
	cmp x3, x4
	b.ge .Lslice_back8
.Lslice_done:
	mov x27, x28
	set_ x28, sign_spare
	mov x28, x5
	tst x0, x0
	ret
// 2つの器 [x1, x2) と [x3, x4) の中が同じなら、始めの器。違えば無い。
	.globl sign_same
sign_same:
	mov x0, x1
	mov x27, x2
	sub x16, x2, x1
	sub x17, x4, x3
	cmp x16, x17
	b.ne sign_none
.Lsame_words:
	cmp x1, x2
	b.hs .Lsame_yes
	ldr w16, [x1], #4
	ldr w17, [x3], #4
	cmp w16, w17
	b.ne sign_none
	b .Lsame_words
.Lsame_yes:
	tst x0, x0
	ret
// sign_pair に置いた2つの器の中が同じなら、等しいの旗を立てる。潰すのは x15・x16・x17 だけ。
	.globl sign_unlike
sign_unlike:
	stp x1, x2, [x29, #-32]!
	stp x3, x4, [x29, #16]
	lea x17, sign_pair
	ldp x1, x2, [x17]
	ldp x3, x4, [x17, #16]
	sub x16, x2, x1
	sub x17, x4, x3
	cmp x16, x17
	b.ne .Lunlike_end
	cbz x16, .Lunlike_end             // どちらも空（構造体の、無い欄）なら、同じ
.Lunlike_words:
	ldr w16, [x1], #4
	ldr w17, [x3], #4
	cmp w16, w17
	b.ne .Lunlike_end
	cmp x1, x2
	b.ne .Lunlike_words
.Lunlike_end:
	ldp x3, x4, [x29, #16]
	ldp x1, x2, [x29], #32
	ret
// sign_pair に置いた2つの、番地の組の並びの中が同じなら、等しいの旗を立てる。x16 は組の階の数（並びの並びなら 1）、x17 は、底が浮動小数点なら 1。潰すのは x15・x16・x17 と d0・d1 だけ。
	.globl sign_unlike_rows
sign_unlike_rows:
	stp x1, x2, [x29, #-48]!
	stp x3, x4, [x29, #16]
	stp x5, x30, [x29, #32]
	mov x5, x17
	mov x15, x16
	lea x17, sign_pair
	ldp x1, x2, [x17]
	ldp x3, x4, [x17, #16]
	bl .Lrows_same
	ldp x5, x30, [x29, #32]
	ldp x3, x4, [x29, #16]
	ldp x1, x2, [x29], #48
	ret
// [x1, x2) と [x3, x4)。x15 は残りの階の数、x5 は、底が浮動小数点なら 1
.Lrows_same:
	sub x16, x2, x1
	sub x17, x4, x3
	cmp x16, x17
	b.ne .Lrows_ret
	cbz x15, .Lrows_flat
.Lrows_next:
	cmp x1, x2
	b.eq .Lrows_ret
	stp x1, x2, [x29, #-48]!
	stp x3, x4, [x29, #16]
	stp x15, x30, [x29, #32]
	ldp x1, x2, [x1]
	ldp x3, x4, [x3]
	sub x15, x15, #1
	bl .Lrows_same
	ldp x15, x30, [x29, #32]
	ldp x3, x4, [x29, #16]
	ldp x1, x2, [x29], #48
	b.ne .Lrows_ret
	add x1, x1, #16
	add x3, x3, #16
	b .Lrows_next
.Lrows_flat:
	cbnz x5, .Lrows_reals
.Lrows_words:
	cmp x1, x2
	b.eq .Lrows_ret
	ldr w16, [x1], #4
	ldr w17, [x3], #4
	cmp w16, w17
	b.ne .Lrows_ret
	b .Lrows_words
.Lrows_reals:
	cmp x1, x2
	b.eq .Lrows_ret
	ldr d0, [x1], #8
	ldr d1, [x3], #8
	fcmp d0, d1
	b.ne .Lrows_ret
	b .Lrows_reals
.Lrows_ret:
	ret
// sign_pair に置いた2つの器が、どちらも要素1つで、中が違う時だけ、等しいの旗を下ろす。潰すのは x15・x16・x17 だけ。
	.globl sign_apart4
sign_apart4:
	mov x15, #4
	b .Lapart
	.globl sign_apart8
sign_apart8:
	mov x15, #8
.Lapart:
	lea x17, sign_pair
	ldp x16, x17, [x17]
	sub x16, x17, x16
	cmp x16, x15
	b.ne .Lapart_no
	lea x17, sign_pair
	ldp x16, x17, [x17, #16]
	sub x16, x17, x16
	cmp x16, x15
	b.eq sign_unlike
.Lapart_no:
	cmp x15, x15
	ret
// 浮動小数点の並びの、同じ3つ（0 と -0 は同じで、NaN は何とも同じでない）。d0 と d1 も潰す。
	.globl sign_same_real
sign_same_real:
	mov x0, x1
	mov x27, x2
	sub x16, x2, x1
	sub x17, x4, x3
	cmp x16, x17
	b.ne sign_none
.Lsame_reals:
	cmp x1, x2
	b.hs .Lsame_yes
	ldr d0, [x1], #8
	ldr d1, [x3], #8
	fcmp d0, d1
	b.ne sign_none
	b .Lsame_reals
	.globl sign_unlike_real
sign_unlike_real:
	stp x1, x2, [x29, #-32]!
	stp x3, x4, [x29, #16]
	lea x17, sign_pair
	ldp x1, x2, [x17]
	ldp x3, x4, [x17, #16]
	sub x16, x2, x1
	sub x17, x4, x3
	cmp x16, x17
	b.ne .Lunlike_end
	cbz x16, .Lunlike_end
.Lunlike_reals:
	ldr d0, [x1], #8
	ldr d1, [x3], #8
	fcmp d0, d1
	b.ne .Lunlike_end
	cmp x1, x2
	b.ne .Lunlike_reals
	b .Lunlike_end
	.globl sign_apart_real
sign_apart_real:
	lea x17, sign_pair
	ldp x16, x15, [x17]
	sub x15, x15, x16
	ldp x16, x17, [x17, #16]
	sub x16, x17, x16
	orr x15, x15, x16
	cmp x15, #8
	b.eq sign_unlike_real
	cmp x15, x15
	ret
sign_none:
	mov w0, #0x80000000
	cmp w0, #1
	ret

// ---- 書く
	.globl sign_put_text
sign_put_text:
	sub x2, x1, x0
	mov x1, x0
	mov x5, #OUT_BYTES
	cmp x2, x5
	b.hs .Ldirect
	get x6, sign_out_n
	add x7, x6, x2
	cmp x7, x5
	b.ls .Lroom
	push x30
	push x1
	push x2
	bl sign_flush
	pop x2
	pop x1
	pop x30
	mov x6, #0
	mov x7, x2
.Lroom:
	lea x0, sign_out
	add x0, x0, x6
	set_ x7, sign_out_n
	b sign_copy
.Ldirect:
	push x30
	push x1
	push x2
	bl sign_flush
	pop x2
	pop x1
	mov x0, #1
	sys 64
	pop x30
	ret
// 文字の番号 x0 を、UTF-8 で書く。
	.globl sign_put_char
sign_put_char:
	lea x1, sign_digits+8
	cmp x0, #0x80
	b.hs .Lmulti
	mov x2, x0
	mov x0, x1
	strb w2, [x1], #1
	b sign_put_text
.Lmulti:
	mov x3, #0x1f                     // 頭の1バイトに入る分
	mov x4, #0xc0
	mov x2, x1
.Ltail:
	and x5, x0, #0x3f
	orr x5, x5, #0x80
	strb w5, [x2, #-1]!
	lsr x0, x0, #6
	cmp x0, x3
	b.ls .Lhead
	lsr x3, x3, #1
	lsr x4, x4, #1
	orr x4, x4, #0x80
	b .Ltail
.Lhead:
	orr x0, x0, x4
	strb w0, [x2, #-1]!
	mov x0, x2
	b sign_put_text
// 4 バイトずつの文字の並び [x0, x1)。
	.globl sign_put_wide
sign_put_wide:
	mov x21, x30
	mov x19, x0
	mov x20, x1
.Lwide:
	cmp x19, x20
	b.eq .Lwidest
	ldr w0, [x19], #4
	bl sign_put_char
	b .Lwide
.Lwidest:
	ret x21
// UInt は `0r`、番地は `0x` を頭に、大文字の 16 進で。
	.globl sign_put_uint
sign_put_uint:
	mov w3, #114
	b .Lhex
	.globl sign_put_addr
sign_put_addr:
	mov w3, #120
.Lhex:
	lea x1, sign_digits+32
	mov x2, x1
.Lnibble:
	and w4, w0, #15
	add w4, w4, #48
	cmp w4, #58
	b.lo .Lten
	add w4, w4, #7
.Lten:
	strb w4, [x2, #-1]!
	lsr x0, x0, #4
	cbnz x0, .Lnibble
	strb w3, [x2, #-1]!
	mov w3, #48
	strb w3, [x2, #-1]!
	mov x0, x2
	b sign_put_text
	.globl sign_put_int
sign_put_int:
	cmp x0, #0
	cset x3, mi
	cneg x0, x0, mi
	mov x4, #1
// x0（符号なし）を少なくとも x4 桁で書く。x3 が 1 なら頭に `-`。
.Ldecimal:
	lea x1, sign_digits+32
	mov x2, x1
	mov x5, #10
.Ldigit:
	udiv x6, x0, x5
	msub x7, x6, x5, x0
	add w7, w7, #48
	strb w7, [x2, #-1]!
	mov x0, x6
	sub x4, x4, #1
	cbnz x0, .Ldigit
	cmp x4, #0
	b.gt .Ldigit
	cbz x3, .Lplus
	mov w7, #45
	strb w7, [x2, #-1]!
.Lplus:
	mov x0, x2
	b sign_put_text

// 浮動小数点の数は、元の数に戻る十進のうち、いちばん短い物（いくつもあれば、いちばん近い物）。字面は JavaScript の String と同じ。
// 桁を出すのは Schubfach：隣の数との真ん中までの間を、10 の冪（128 bit に切り上げた sign_tens）を1度掛けるだけで調べる。x64-linux.s と同じ手順。
	.globl sign_put_float
sign_put_float:
	fmov x9, d0
	lsr x3, x9, #63
	and x9, x9, #0x7fffffffffffffff
	lsr x10, x9, #52
	cmp x10, #2047
	b.eq .Lnotnum
	fmov d0, x9                       // 整数は、そのまま
	fcvtzs x0, d0
	scvtf d1, x0
	fcmp d0, d1
	b.ne .Lshortest
	lsr x1, x0, #53
	cbnz x1, .Lshortest
	cmp x0, #0                        // -0 は 0 と同じ値
	csel x3, xzr, x3, eq
	mov x4, #1
	b .Ldecimal
.Lnotnum:
	lsl x9, x9, #12
	lea x0, .Linf_text
	add x1, x0, #3
	sub x0, x0, x3                    // 負なら、前の `-` から
	cbz x9, sign_put_text
	lea x0, .Lnan_text
	add x1, x0, #3
	b sign_put_text
// 仮数 x9、指数 x11（値は x9 * 2^x11）。x12 は、下の隣だけが近い（2 の冪の）時に 1。
.Lshortest:
	and x9, x9, #0xfffffffffffff
	mov x12, #0
	mov x11, #-1074
	cbz x10, .Lscaled
	sub x11, x10, #1075
	cmp x10, #1
	ccmp x9, #0, #0, hi
	cset x12, eq
	orr x9, x9, #0x10000000000000
.Lscaled:
	ldr x0, =1262611                  // k = floor(log10 …)
	mul x13, x11, x0
	ldr x0, =524031
	msub x13, x12, x0, x13
	asr x13, x13, #22
	lea x14, sign_tens
	mov x0, #292
	sub x0, x0, x13
	add x14, x14, x0, lsl #4
	ldp x14, x15, [x14]               // 上の語と下の語
	ldr x0, =-1741647
	mul x0, x0, x13
	asr x0, x0, #19
	add x11, x11, x0
	add x11, x11, #1
	lsl x2, x9, #2
	and x9, x9, #1                    // 仮数が奇数なら、真ん中は自分に戻らない
	.macro scale to, from
	lsl \from, \from, x11
	umulh x4, x15, \from
	mul x5, x14, \from
	umulh \to, x14, \from
	adds x5, x5, x4
	adc \to, \to, xzr
	cmp x5, #1                        // 落ちた所に何か在れば、終わりの桁を立てる
	cset x5, hi
	orr \to, \to, x5
	.endm
	sub x6, x2, #2
	add x6, x6, x12
	add x7, x2, #2
	scale x0, x2                      // 値
	scale x1, x6                      // 下の真ん中
	scale x10, x7                     // 上の真ん中
	add x1, x1, x9
	sub x10, x10, x9
	lsr x2, x0, #2
	cmp x2, #10
	b.lo .Lfine
	mov x4, #10                       // 1桁短くできるか
	udiv x5, x2, x4
	mov x6, #40
	mul x6, x5, x6
	cmp x1, x6
	cset x7, ls
	add x6, x6, #40
	cmp x6, x10
	cset x8, ls
	cmp x7, x8
	b.eq .Lfine
	add x0, x5, x8
	add x13, x13, #1
	b .Lstrip
.Lfine:
	lsl x6, x2, #2
	cmp x1, x6
	cset x7, ls
	add x8, x6, #4
	cmp x8, x10
	cset x8, ls
	cmp x7, x8
	b.ne .Lsettled
	add x6, x6, #2                    // 近い方。真ん中なら偶数の方
	and x8, x2, #1
	cmp x0, x6
	cset x7, hi
	csel x8, x8, x7, eq
.Lsettled:
	add x0, x2, x8
.Lstrip:                                // 終わりの 0 を落とす
	mov x4, #10
.Lzeros:
	udiv x5, x0, x4
	msub x6, x5, x4, x0
	cbnz x6, .Lstripped
	mov x0, x5
	add x13, x13, #1
	b .Lzeros
// 桁を後ろから置く。x9 は頭、x10 は桁の数、x13 は小数点までの桁の数。
.Lstripped:
	lea x9, sign_digits+32
	mov x11, x9
.Lplace:
	udiv x5, x0, x4
	msub x6, x5, x4, x0
	add w6, w6, #48
	strb w6, [x9, #-1]!
	mov x0, x5
	cbnz x0, .Lplace
	sub x10, x11, x9
	add x13, x13, x10
	lea x1, sign_number
	mov w7, #45
	strb w7, [x1]
	add x1, x1, x3
	mov w7, #48
	mov w8, #46
	cmp x13, #21
	b.gt .Lpowered
	cmn x13, #5
	b.lt .Lpowered
	cmp x13, #0
	b.le .Ltiny
.Lbody:                                 // 小数点の前（足りなければ 0）
	cmp x9, x11
	b.eq .Lpad
	ldrb w6, [x9], #1
	strb w6, [x1], #1
	subs x13, x13, #1
	b.ne .Lbody
	cmp x9, x11
	b.eq .Lnumber
	strb w8, [x1], #1
.Lf_tail:
	ldrb w6, [x9], #1
	strb w6, [x1], #1
	cmp x9, x11
	b.ne .Lf_tail
	b .Lnumber
.Lpad:
	strb w7, [x1], #1
	subs x13, x13, #1
	b.ne .Lpad
	b .Lnumber
.Ltiny:                                 // 0.000ddd
	strb w7, [x1], #1
	strb w8, [x1], #1
.Lgap:
	cbz x13, .Lf_tail
	strb w7, [x1], #1
	add x13, x13, #1
	b .Lgap
.Lpowered:                              // d.ddde±n
	ldrb w6, [x9], #1
	strb w6, [x1], #1
	cmp x9, x11
	b.eq .Lmark
	strb w8, [x1], #1
.Lmantissa:
	ldrb w6, [x9], #1
	strb w6, [x1], #1
	cmp x9, x11
	b.ne .Lmantissa
.Lmark:
	mov w6, #101
	strb w6, [x1], #1
	subs x0, x13, #1
	cneg x0, x0, mi
	mov w6, #43
	mov w7, #45
	csel w6, w7, w6, mi
	strb w6, [x1], #1
	mov x9, x11
.Lplace2:
	udiv x5, x0, x4
	msub x6, x5, x4, x0
	add w6, w6, #48
	strb w6, [x9, #-1]!
	mov x0, x5
	cbnz x0, .Lplace2
.Lexponent:
	ldrb w6, [x9], #1
	strb w6, [x1], #1
	cmp x9, x11
	b.ne .Lexponent
.Lnumber:
	lea x0, sign_number
	b sign_put_text

	.globl sign_flush
sign_flush:
	lea x1, sign_out
	get x2, sign_out_n
	set_ xzr, sign_out_n
.Lwrite:
	cbz x2, .Lwritten
	mov x0, #1
	sys 64
	cmp x0, #0
	b.le .Lwritten
	add x1, x1, x0
	sub x2, x2, x0
	b .Lwrite
.Lwritten:
	ret

// ---- Float の余りと冪（d0, d1 → d0）
// 余りは 0 へ切り捨てる割り算の余りで、いつも正確。仮数どうしを、指数の差の分だけ引いてはずらす。
	.globl sign_fmod
sign_fmod:
	fcvtzs x0, d0                     // どちらも整数なら、整数の割り算で
	fcvtzs x1, d1
	scvtf d2, x0
	scvtf d3, x1
	fcmp d2, d0
	fccmp d3, d1, #0, eq
	b.ne .Lfmod
	cmn x0, #1                        // 2^63 以上は、端の数に止まっている
	ccmn x1, #1, #1, vc
	b.vs .Lfmod
	cbz x1, .Lfmod
	sdiv x2, x0, x1
	msub x0, x2, x1, x0
	scvtf d0, x0
	ret
.Lfmod:
	fmov x0, d0
	fmov x1, d1
	and x9, x0, #0x8000000000000000
	and x0, x0, #0x7fffffffffffffff
	and x1, x1, #0x7fffffffffffffff
	mov x4, #0x7ff0000000000000
	cmp x1, x4
	b.hi .Lpow_nan
	cmp x0, x4
	b.hs .Lpow_nan
	cbz x1, .Lpow_nan
	cmp x0, x1
	b.lo .Lkept
	mov x5, #0x10000000000000
	lsr x2, x0, #52
	lsr x3, x1, #52
	cbz x2, .Lthin
	and x0, x0, #0xfffffffffffff
	orr x0, x0, x5
	b .Lby
.Lthin:
	clz x6, x0
	sub x6, x6, #11
	lsl x0, x0, x6
	mov x2, #1
	sub x2, x2, x6
.Lby:
	cbz x3, .Lthinner
	and x1, x1, #0xfffffffffffff
	orr x1, x1, x5
	b .Lremain
.Lthinner:
	clz x6, x1
	sub x6, x6, #11
	lsl x1, x1, x6
	mov x3, #1
	sub x3, x3, x6
.Lremain:
	subs x6, x0, x1
	csel x0, x6, x0, pl
	cmp x2, x3
	b.le .Lrest
	lsl x0, x0, #1
	sub x2, x2, #1
	b .Lremain
.Lrest:
	cbz x0, .Lsign
	clz x6, x0
	sub x6, x6, #11
	lsl x0, x0, x6
	sub x2, x2, x6
	cmp x2, #0
	b.le .Lunder
	sub x0, x0, x5
	orr x0, x0, x2, lsl #52
	b .Lsign
.Lunder:
	mov x6, #1
	sub x6, x6, x2
	lsr x0, x0, x6
.Lsign:
	orr x0, x0, x9
	fmov d0, x0
.Lkept:
	ret
// 冪。答えを2つの Float の和（hi, lo）で持って計算し、終わりに1度だけ丸める。x64-linux.s と同じ手順なので、答えも同じ。
// 小さい整数の指数は 2乗していき、ほかは 2^(y log2 x)。負の底の整数でない冪と、0 の負の冪（0 で割る）は NaN を返す。
	.globl sign_pow
sign_pow:
	mov x19, x30
	fmov x8, d0
	fmov x10, d1
	mov x9, #0x7ff0000000000000
	mov x13, #0                       // 答えの符号
	lsr x11, x10, #63                 // 指数が負か
	and x10, x10, #0x7fffffffffffffff
	cbz x10, .Lpow_one
	lsr x14, x8, #63                  // 底が負か
	and x8, x8, #0x7fffffffffffffff
	cmp x8, x9
	b.hi .Lpow_nan
	cmp x10, x9
	b.hi .Lpow_nan
	fcvtzs x3, d1
	scvtf d2, x3
	fcmp d2, d1
	b.ne .Lpow_real
	and x13, x3, x14
	lsl x13, x13, #63
	b .Lpow_edge
.Lpow_real:                               // 整数でないか、とても大きい（大きい Float はどれも偶数）
	mov x3, #1 << 62
	mov x0, #0x4340000000000000
	cmp x10, x0
	b.hs .Lpow_edge
	cbz x14, .Lpow_edge
	cbnz x8, .Lpow_nan
.Lpow_edge:
	cbnz x8, .Lpow_some
	cbnz x11, .Lpow_nan
	b .Lpow_zero
.Lpow_some:
	mov x0, #0x3ff0000000000000
	cmp x8, x0
	b.eq .Lpow_one
	cset x0, hi
	cmp x8, x9
	b.eq .Lpow_far
	cmp x10, x9
	b.eq .Lpow_far
	mov x12, #0                       // x = m 2^x12、m は 0.75 以上 1.5 未満
	mov x0, #0x10000000000000
	cmp x8, x0
	b.hs .Lpow_normal
	clz x0, x8
	sub x0, x0, #11
	lsl x8, x8, x0
	neg x12, x0
.Lpow_normal:
	mov x2, #0x3fe8000000000000
	sub x0, x8, x2
	asr x0, x0, #52
	add x12, x12, x0
	sub x8, x8, x0, lsl #52
	cmp x3, #0
	cneg x0, x3, mi
	cmp x0, #1024
	b.hi .Lpow_log
	mul x12, x12, x3
	fmov d2, x8
	movi d3, #0
	fmov d10, #1.0
	movi d11, #0
.Lpow_bits:
	tbz x0, #0, .Lpow_square
	fmov d0, d10
	fmov d1, d11
	bl .Lddmul
	fmov d10, d0
	fmov d11, d1
.Lpow_square:
	lsr x0, x0, #1
	cbz x0, .Lpow_all
	fmov d0, d2
	fmov d1, d3
	bl .Lddmul
	fmov d2, d0
	fmov d3, d1
	b .Lpow_bits
.Lpow_all:
	fmov d0, d10
	cbz x11, .Lpow_scale
	fmov d2, d10
	fmov d3, d11
	fmov d12, #1.0
	fdiv d13, d12, d2
	fmov d0, d13
	movi d1, #0
	bl .Lddmul
	fsub d12, d12, d0
	fsub d12, d12, d1
	fdiv d12, d12, d10
	fadd d0, d13, d12
	b .Lpow_scale
.Lpow_log:                                // log2 m = 2/ln2 (s + s^3/3 + s^5/5 + …)、s = (m-1)/(m+1)
	fmov d14, d1
	fmov d10, x8
	fmov d4, #1.0
	fadd d2, d10, d4
	fsub d5, d2, d4
	fsub d3, d10, d5
	fsub d10, d10, d4
	fdiv d11, d10, d2
	fmov d0, d11
	movi d1, #0
	bl .Lddmul
	fsub d10, d10, d0
	fsub d10, d10, d1
	fdiv d10, d10, d2
	fadd d0, d11, d10
	fsub d1, d0, d11
	fsub d11, d10, d1
	fmov d10, d0
	fmov d1, d11
	fmov d2, d0
	fmov d3, d1
	bl .Lddmul
	fmov d2, d0
	fmov d3, d1
	lea x1, .Llog_table
	bl .Lhorner
	fmov d2, d10
	fmov d3, d11
	bl .Lddmul
	lea x1, .Ltwo_over_ln2
	ldp d2, d3, [x1]
	bl .Lddmul
	scvtf d4, x12
	bl .Lddplus
	fmov d2, d14
	fmul d4, d0, d2
	fmov x2, d4
	cmp x2, #0
	cset x0, pl
	and x2, x2, #0x7fffffffffffffff
	mov x3, #0x4091000000000000       // 1100.0
	movk x3, #0x3000, lsl #32
	cmp x2, x3
	b.hs .Lpow_end
	movi d3, #0
	bl .Lddmul
	fcvtns x12, d0
	scvtf d4, x12
	fsub d4, d0, d4
	fmov d0, d1
	movi d1, #0
	bl .Lddplus
	lea x1, .Lln2
	ldp d2, d3, [x1]
	bl .Lddmul
	fmov d2, d0
	fmov d3, d1
	lea x1, .Lexp_table
	bl .Lhorner
.Lpow_scale:                              // d0 2^x12
	fmov x0, d0
	lsr x3, x0, #52
	add x12, x12, x3
	sub x12, x12, #1023
	and x0, x0, #0xfffffffffffff
	cmp x12, #1024
	b.ge .Lpow_inf
	cmn x12, #1022
	b.lt .Lpow_tiny
	add x12, x12, #1023
	orr x0, x0, x12, lsl #52
	b .Lpow_out
.Lpow_tiny:
	cmn x12, #1100
	b.lt .Lpow_zero
	add x12, x12, #2023
	orr x0, x0, x12, lsl #52
	mov x1, #0x0170000000000000       // 2^-1000
	fmov d0, x0
	fmov d1, x1
	fmul d0, d0, d1
	fmov x0, d0
	b .Lpow_out
.Lpow_far:                                // 端：x0 は底が 1 より大きいか、x11 は指数が負か
	eor x0, x0, x11
.Lpow_end:
	cbz x0, .Lpow_zero
.Lpow_inf:
	mov x0, #0x7ff0000000000000
	b .Lpow_out
.Lpow_zero:
	mov x0, #0
	b .Lpow_out
.Lpow_one:
	mov x0, #0x3ff0000000000000
.Lpow_out:
	orr x0, x0, x13
	fmov d0, x0
	ret x19
.Lpow_nan:
	mov x0, #0x7ff8000000000000
	fmov d0, x0
	ret
// (d0, d1) と (d2, d3) の積を (d0, d1) に。積の誤差は fnmsub が正確に出す。
.Lddmul:
	fmul d4, d0, d2
	fnmsub d5, d0, d2, d4
	fmul d6, d0, d3
	fmul d1, d1, d2
	fadd d6, d6, d1
	fadd d5, d5, d6
	fadd d0, d4, d5
	fsub d6, d0, d4
	fsub d1, d5, d6
	ret
// d4 + (d0, d1) を (d0, d1) に。
.Lddplus:
	fadd d5, d4, d0
	fsub d6, d5, d4
	fsub d7, d5, d6
	fsub d4, d4, d7
	fsub d0, d0, d6
	fadd d4, d4, d0
	fadd d4, d4, d1
	fadd d0, d5, d4
	fsub d6, d0, d5
	fsub d1, d4, d6
	ret
// x1 の表（高い次数から 21 個）の多項式の、(d2, d3) での値。
.Lhorner:
	mov x15, x30
	mov x0, #20
	ldp d0, d1, [x1], #16
.Lterm:
	bl .Lddmul
	ldp d4, d16, [x1], #16
	fadd d5, d4, d0
	fsub d6, d5, d4
	fsub d0, d0, d6
	fadd d1, d1, d16
	fadd d1, d1, d0
	fadd d0, d5, d1
	fsub d6, d0, d5
	fsub d1, d1, d6
	subs x0, x0, #1
	b.ne .Lterm
	ret x15

	.section .rodata
	.p2align 4
// 10^-292 〜 10^324。上の 128 bit（切り上げ）を、上の語から
sign_tens:
	.quad 0xff77b1fcbebcdc4f, 0x25e8e89c13bb0f7b, 0x9faacf3df73609b1, 0x77b191618c54e9ad
	.quad 0xc795830d75038c1d, 0xd59df5b9ef6a2418, 0xf97ae3d0d2446f25, 0x4b0573286b44ad1e
	.quad 0x9becce62836ac577, 0x4ee367f9430aec33, 0xc2e801fb244576d5, 0x229c41f793cda740
	.quad 0xf3a20279ed56d48a, 0x6b43527578c11110, 0x9845418c345644d6, 0x830a13896b78aaaa
	.quad 0xbe5691ef416bd60c, 0x23cc986bc656d554, 0xedec366b11c6cb8f, 0x2cbfbe86b7ec8aa9
	.quad 0x94b3a202eb1c3f39, 0x7bf7d71432f3d6aa, 0xb9e08a83a5e34f07, 0xdaf5ccd93fb0cc54
	.quad 0xe858ad248f5c22c9, 0xd1b3400f8f9cff69, 0x91376c36d99995be, 0x23100809b9c21fa2
	.quad 0xb58547448ffffb2d, 0xabd40a0c2832a78b, 0xe2e69915b3fff9f9, 0x16c90c8f323f516d
	.quad 0x8dd01fad907ffc3b, 0xae3da7d97f6792e4, 0xb1442798f49ffb4a, 0x99cd11cfdf41779d
	.quad 0xdd95317f31c7fa1d, 0x40405643d711d584, 0x8a7d3eef7f1cfc52, 0x482835ea666b2573
	.quad 0xad1c8eab5ee43b66, 0xda3243650005eed0, 0xd863b256369d4a40, 0x90bed43e40076a83
	.quad 0x873e4f75e2224e68, 0x5a7744a6e804a292, 0xa90de3535aaae202, 0x711515d0a205cb37
	.quad 0xd3515c2831559a83, 0xd5a5b44ca873e04, 0x8412d9991ed58091, 0xe858790afe9486c3
	.quad 0xa5178fff668ae0b6, 0x626e974dbe39a873, 0xce5d73ff402d98e3, 0xfb0a3d212dc81290
	.quad 0x80fa687f881c7f8e, 0x7ce66634bc9d0b9a, 0xa139029f6a239f72, 0x1c1fffc1ebc44e81
	.quad 0xc987434744ac874e, 0xa327ffb266b56221, 0xfbe9141915d7a922, 0x4bf1ff9f0062baa9
	.quad 0x9d71ac8fada6c9b5, 0x6f773fc3603db4aa, 0xc4ce17b399107c22, 0xcb550fb4384d21d4
	.quad 0xf6019da07f549b2b, 0x7e2a53a146606a49, 0x99c102844f94e0fb, 0x2eda7444cbfc426e
	.quad 0xc0314325637a1939, 0xfa911155fefb5309, 0xf03d93eebc589f88, 0x793555ab7eba27cb
	.quad 0x96267c7535b763b5, 0x4bc1558b2f3458df, 0xbbb01b9283253ca2, 0x9eb1aaedfb016f17
	.quad 0xea9c227723ee8bcb, 0x465e15a979c1cadd, 0x92a1958a7675175f, 0xbfacd89ec191eca
	.quad 0xb749faed14125d36, 0xcef980ec671f667c, 0xe51c79a85916f484, 0x82b7e12780e7401b
	.quad 0x8f31cc0937ae58d2, 0xd1b2ecb8b0908811, 0xb2fe3f0b8599ef07, 0x861fa7e6dcb4aa16
	.quad 0xdfbdcece67006ac9, 0x67a791e093e1d49b, 0x8bd6a141006042bd, 0xe0c8bb2c5c6d24e1
	.quad 0xaecc49914078536d, 0x58fae9f773886e19, 0xda7f5bf590966848, 0xaf39a475506a899f
	.quad 0x888f99797a5e012d, 0x6d8406c952429604, 0xaab37fd7d8f58178, 0xc8e5087ba6d33b84
	.quad 0xd5605fcdcf32e1d6, 0xfb1e4a9a90880a65, 0x855c3be0a17fcd26, 0x5cf2eea09a550680
	.quad 0xa6b34ad8c9dfc06f, 0xf42faa48c0ea481f, 0xd0601d8efc57b08b, 0xf13b94daf124da27
	.quad 0x823c12795db6ce57, 0x76c53d08d6b70859, 0xa2cb1717b52481ed, 0x54768c4b0c64ca6f
	.quad 0xcb7ddcdda26da268, 0xa9942f5dcf7dfd0a, 0xfe5d54150b090b02, 0xd3f93b35435d7c4d
	.quad 0x9efa548d26e5a6e1, 0xc47bc5014a1a6db0, 0xc6b8e9b0709f109a, 0x359ab6419ca1091c
	.quad 0xf867241c8cc6d4c0, 0xc30163d203c94b63, 0x9b407691d7fc44f8, 0x79e0de63425dcf1e
	.quad 0xc21094364dfb5636, 0x985915fc12f542e5, 0xf294b943e17a2bc4, 0x3e6f5b7b17b2939e
	.quad 0x979cf3ca6cec5b5a, 0xa705992ceecf9c43, 0xbd8430bd08277231, 0x50c6ff782a838354
	.quad 0xece53cec4a314ebd, 0xa4f8bf5635246429, 0x940f4613ae5ed136, 0x871b7795e136be9a
	.quad 0xb913179899f68584, 0x28e2557b59846e40, 0xe757dd7ec07426e5, 0x331aeada2fe589d0
	.quad 0x9096ea6f3848984f, 0x3ff0d2c85def7622, 0xb4bca50b065abe63, 0xfed077a756b53aa
	.quad 0xe1ebce4dc7f16dfb, 0xd3e8495912c62895, 0x8d3360f09cf6e4bd, 0x64712dd7abbbd95d
	.quad 0xb080392cc4349dec, 0xbd8d794d96aacfb4, 0xdca04777f541c567, 0xecf0d7a0fc5583a1
	.quad 0x89e42caaf9491b60, 0xf41686c49db57245, 0xac5d37d5b79b6239, 0x311c2875c522ced6
	.quad 0xd77485cb25823ac7, 0x7d633293366b828c, 0x86a8d39ef77164bc, 0xae5dff9c02033198
	.quad 0xa8530886b54dbdeb, 0xd9f57f830283fdfd, 0xd267caa862a12d66, 0xd072df63c324fd7c
	.quad 0x8380dea93da4bc60, 0x4247cb9e59f71e6e, 0xa46116538d0deb78, 0x52d9be85f074e609
	.quad 0xcd795be870516656, 0x67902e276c921f8c, 0x806bd9714632dff6, 0xba1cd8a3db53b7
	.quad 0xa086cfcd97bf97f3, 0x80e8a40eccd228a5, 0xc8a883c0fdaf7df0, 0x6122cd128006b2ce
	.quad 0xfad2a4b13d1b5d6c, 0x796b805720085f82, 0x9cc3a6eec6311a63, 0xcbe3303674053bb1
	.quad 0xc3f490aa77bd60fc, 0xbedbfc4411068a9d, 0xf4f1b4d515acb93b, 0xee92fb5515482d45
	.quad 0x991711052d8bf3c5, 0x751bdd152d4d1c4b, 0xbf5cd54678eef0b6, 0xd262d45a78a0635e
	.quad 0xef340a98172aace4, 0x86fb897116c87c35, 0x9580869f0e7aac0e, 0xd45d35e6ae3d4da1
	.quad 0xbae0a846d2195712, 0x8974836059cca10a, 0xe998d258869facd7, 0x2bd1a438703fc94c
	.quad 0x91ff83775423cc06, 0x7b6306a34627ddd0, 0xb67f6455292cbf08, 0x1a3bc84c17b1d543
	.quad 0xe41f3d6a7377eeca, 0x20caba5f1d9e4a94, 0x8e938662882af53e, 0x547eb47b7282ee9d
	.quad 0xb23867fb2a35b28d, 0xe99e619a4f23aa44, 0xdec681f9f4c31f31, 0x6405fa00e2ec94d5
	.quad 0x8b3c113c38f9f37e, 0xde83bc408dd3dd05, 0xae0b158b4738705e, 0x9624ab50b148d446
	.quad 0xd98ddaee19068c76, 0x3badd624dd9b0958, 0x87f8a8d4cfa417c9, 0xe54ca5d70a80e5d7
	.quad 0xa9f6d30a038d1dbc, 0x5e9fcf4ccd211f4d, 0xd47487cc8470652b, 0x7647c32000696720
	.quad 0x84c8d4dfd2c63f3b, 0x29ecd9f40041e074, 0xa5fb0a17c777cf09, 0xf468107100525891
	.quad 0xcf79cc9db955c2cc, 0x7182148d4066eeb5, 0x81ac1fe293d599bf, 0xc6f14cd848405531
	.quad 0xa21727db38cb002f, 0xb8ada00e5a506a7d, 0xca9cf1d206fdc03b, 0xa6d90811f0e4851d
	.quad 0xfd442e4688bd304a, 0x908f4a166d1da664, 0x9e4a9cec15763e2e, 0x9a598e4e043287ff
	.quad 0xc5dd44271ad3cdba, 0x40eff1e1853f29fe, 0xf7549530e188c128, 0xd12bee59e68ef47d
	.quad 0x9a94dd3e8cf578b9, 0x82bb74f8301958cf, 0xc13a148e3032d6e7, 0xe36a52363c1faf02
	.quad 0xf18899b1bc3f8ca1, 0xdc44e6c3cb279ac2, 0x96f5600f15a7b7e5, 0x29ab103a5ef8c0ba
	.quad 0xbcb2b812db11a5de, 0x7415d448f6b6f0e8, 0xebdf661791d60f56, 0x111b495b3464ad22
	.quad 0x936b9fcebb25c995, 0xcab10dd900beec35, 0xb84687c269ef3bfb, 0x3d5d514f40eea743
	.quad 0xe65829b3046b0afa, 0xcb4a5a3112a5113, 0x8ff71a0fe2c2e6dc, 0x47f0e785eaba72ac
	.quad 0xb3f4e093db73a093, 0x59ed216765690f57, 0xe0f218b8d25088b8, 0x306869c13ec3532d
	.quad 0x8c974f7383725573, 0x1e414218c73a13fc, 0xafbd2350644eeacf, 0xe5d1929ef90898fb
	.quad 0xdbac6c247d62a583, 0xdf45f746b74abf3a, 0x894bc396ce5da772, 0x6b8bba8c328eb784
	.quad 0xab9eb47c81f5114f, 0x66ea92f3f326565, 0xd686619ba27255a2, 0xc80a537b0efefebe
	.quad 0x8613fd0145877585, 0xbd06742ce95f5f37, 0xa798fc4196e952e7, 0x2c48113823b73705
	.quad 0xd17f3b51fca3a7a0, 0xf75a15862ca504c6, 0x82ef85133de648c4, 0x9a984d73dbe722fc
	.quad 0xa3ab66580d5fdaf5, 0xc13e60d0d2e0ebbb, 0xcc963fee10b7d1b3, 0x318df905079926a9
	.quad 0xffbbcfe994e5c61f, 0xfdf17746497f7053, 0x9fd561f1fd0f9bd3, 0xfeb6ea8bedefa634
	.quad 0xc7caba6e7c5382c8, 0xfe64a52ee96b8fc1, 0xf9bd690a1b68637b, 0x3dfdce7aa3c673b1
	.quad 0x9c1661a651213e2d, 0x6bea10ca65c084f, 0xc31bfa0fe5698db8, 0x486e494fcff30a63
	.quad 0xf3e2f893dec3f126, 0x5a89dba3c3efccfb, 0x986ddb5c6b3a76b7, 0xf89629465a75e01d
	.quad 0xbe89523386091465, 0xf6bbb397f1135824, 0xee2ba6c0678b597f, 0x746aa07ded582e2d
	.quad 0x94db483840b717ef, 0xa8c2a44eb4571cdd, 0xba121a4650e4ddeb, 0x92f34d62616ce414
	.quad 0xe896a0d7e51e1566, 0x77b020baf9c81d18, 0x915e2486ef32cd60, 0xace1474dc1d122f
	.quad 0xb5b5ada8aaff80b8, 0xd819992132456bb, 0xe3231912d5bf60e6, 0x10e1fff697ed6c6a
	.quad 0x8df5efabc5979c8f, 0xca8d3ffa1ef463c2, 0xb1736b96b6fd83b3, 0xbd308ff8a6b17cb3
	.quad 0xddd0467c64bce4a0, 0xac7cb3f6d05ddbdf, 0x8aa22c0dbef60ee4, 0x6bcdf07a423aa96c
	.quad 0xad4ab7112eb3929d, 0x86c16c98d2c953c7, 0xd89d64d57a607744, 0xe871c7bf077ba8b8
	.quad 0x87625f056c7c4a8b, 0x11471cd764ad4973, 0xa93af6c6c79b5d2d, 0xd598e40d3dd89bd0
	.quad 0xd389b47879823479, 0x4aff1d108d4ec2c4, 0x843610cb4bf160cb, 0xcedf722a585139bb
	.quad 0xa54394fe1eedb8fe, 0xc2974eb4ee658829, 0xce947a3da6a9273e, 0x733d226229feea33
	.quad 0x811ccc668829b887, 0x806357d5a3f5260, 0xa163ff802a3426a8, 0xca07c2dcb0cf26f8
	.quad 0xc9bcff6034c13052, 0xfc89b393dd02f0b6, 0xfc2c3f3841f17c67, 0xbbac2078d443ace3
	.quad 0x9d9ba7832936edc0, 0xd54b944b84aa4c0e, 0xc5029163f384a931, 0xa9e795e65d4df12
	.quad 0xf64335bcf065d37d, 0x4d4617b5ff4a16d6, 0x99ea0196163fa42e, 0x504bced1bf8e4e46
	.quad 0xc06481fb9bcf8d39, 0xe45ec2862f71e1d7, 0xf07da27a82c37088, 0x5d767327bb4e5a4d
	.quad 0x964e858c91ba2655, 0x3a6a07f8d510f870, 0xbbe226efb628afea, 0x890489f70a55368c
	.quad 0xeadab0aba3b2dbe5, 0x2b45ac74ccea842f, 0x92c8ae6b464fc96f, 0x3b0b8bc90012929e
	.quad 0xb77ada0617e3bbcb, 0x9ce6ebb40173745, 0xe55990879ddcaabd, 0xcc420a6a101d0516
	.quad 0x8f57fa54c2a9eab6, 0x9fa946824a12232e, 0xb32df8e9f3546564, 0x47939822dc96abfa
	.quad 0xdff9772470297ebd, 0x59787e2b93bc56f8, 0x8bfbea76c619ef36, 0x57eb4edb3c55b65b
	.quad 0xaefae51477a06b03, 0xede622920b6b23f2, 0xdab99e59958885c4, 0xe95fab368e45ecee
	.quad 0x88b402f7fd75539b, 0x11dbcb0218ebb415, 0xaae103b5fcd2a881, 0xd652bdc29f26a11a
	.quad 0xd59944a37c0752a2, 0x4be76d3346f04960, 0x857fcae62d8493a5, 0x6f70a4400c562ddc
	.quad 0xa6dfbd9fb8e5b88e, 0xcb4ccd500f6bb953, 0xd097ad07a71f26b2, 0x7e2000a41346a7a8
	.quad 0x825ecc24c873782f, 0x8ed400668c0c28c9, 0xa2f67f2dfa90563b, 0x728900802f0f32fb
	.quad 0xcbb41ef979346bca, 0x4f2b40a03ad2ffba, 0xfea126b7d78186bc, 0xe2f610c84987bfa9
	.quad 0x9f24b832e6b0f436, 0xdd9ca7d2df4d7ca, 0xc6ede63fa05d3143, 0x91503d1c79720dbc
	.quad 0xf8a95fcf88747d94, 0x75a44c6397ce912b, 0x9b69dbe1b548ce7c, 0xc986afbe3ee11abb
	.quad 0xc24452da229b021b, 0xfbe85badce996169, 0xf2d56790ab41c2a2, 0xfae27299423fb9c4
	.quad 0x97c560ba6b0919a5, 0xdccd879fc967d41b, 0xbdb6b8e905cb600f, 0x5400e987bbc1c921
	.quad 0xed246723473e3813, 0x290123e9aab23b69, 0x9436c0760c86e30b, 0xf9a0b6720aaf6522
	.quad 0xb94470938fa89bce, 0xf808e40e8d5b3e6a, 0xe7958cb87392c2c2, 0xb60b1d1230b20e05
	.quad 0x90bd77f3483bb9b9, 0xb1c6f22b5e6f48c3, 0xb4ecd5f01a4aa828, 0x1e38aeb6360b1af4
	.quad 0xe2280b6c20dd5232, 0x25c6da63c38de1b1, 0x8d590723948a535f, 0x579c487e5a38ad0f
	.quad 0xb0af48ec79ace837, 0x2d835a9df0c6d852, 0xdcdb1b2798182244, 0xf8e431456cf88e66
	.quad 0x8a08f0f8bf0f156b, 0x1b8e9ecb641b5900, 0xac8b2d36eed2dac5, 0xe272467e3d222f40
	.quad 0xd7adf884aa879177, 0x5b0ed81dcc6abb10, 0x86ccbb52ea94baea, 0x98e947129fc2b4ea
	.quad 0xa87fea27a539e9a5, 0x3f2398d747b36225, 0xd29fe4b18e88640e, 0x8eec7f0d19a03aae
	.quad 0x83a3eeeef9153e89, 0x1953cf68300424ad, 0xa48ceaaab75a8e2b, 0x5fa8c3423c052dd8
	.quad 0xcdb02555653131b6, 0x3792f412cb06794e, 0x808e17555f3ebf11, 0xe2bbd88bbee40bd1
	.quad 0xa0b19d2ab70e6ed6, 0x5b6aceaeae9d0ec5, 0xc8de047564d20a8b, 0xf245825a5a445276
	.quad 0xfb158592be068d2e, 0xeed6e2f0f0d56713, 0x9ced737bb6c4183d, 0x55464dd69685606c
	.quad 0xc428d05aa4751e4c, 0xaa97e14c3c26b887, 0xf53304714d9265df, 0xd53dd99f4b3066a9
	.quad 0x993fe2c6d07b7fab, 0xe546a8038efe402a, 0xbf8fdb78849a5f96, 0xde98520472bdd034
	.quad 0xef73d256a5c0f77c, 0x963e66858f6d4441, 0x95a8637627989aad, 0xdde7001379a44aa9
	.quad 0xbb127c53b17ec159, 0x5560c018580d5d53, 0xe9d71b689dde71af, 0xaab8f01e6e10b4a7
	.quad 0x9226712162ab070d, 0xcab3961304ca70e9, 0xb6b00d69bb55c8d1, 0x3d607b97c5fd0d23
	.quad 0xe45c10c42a2b3b05, 0x8cb89a7db77c506b, 0x8eb98a7a9a5b04e3, 0x77f3608e92adb243
	.quad 0xb267ed1940f1c61c, 0x55f038b237591ed4, 0xdf01e85f912e37a3, 0x6b6c46dec52f6689
	.quad 0x8b61313bbabce2c6, 0x2323ac4b3b3da016, 0xae397d8aa96c1b77, 0xabec975e0a0d081b
	.quad 0xd9c7dced53c72255, 0x96e7bd358c904a22, 0x881cea14545c7575, 0x7e50d64177da2e55
	.quad 0xaa242499697392d2, 0xdde50bd1d5d0b9ea, 0xd4ad2dbfc3d07787, 0x955e4ec64b44e865
	.quad 0x84ec3c97da624ab4, 0xbd5af13bef0b113f, 0xa6274bbdd0fadd61, 0xecb1ad8aeacdd58f
	.quad 0xcfb11ead453994ba, 0x67de18eda5814af3, 0x81ceb32c4b43fcf4, 0x80eacf948770ced8
	.quad 0xa2425ff75e14fc31, 0xa1258379a94d028e, 0xcad2f7f5359a3b3e, 0x96ee45813a04331
	.quad 0xfd87b5f28300ca0d, 0x8bca9d6e188853fd, 0x9e74d1b791e07e48, 0x775ea264cf55347e
	.quad 0xc612062576589dda, 0x95364afe032a819e, 0xf79687aed3eec551, 0x3a83ddbd83f52205
	.quad 0x9abe14cd44753b52, 0xc4926a9672793543, 0xc16d9a0095928a27, 0x75b7053c0f178294
	.quad 0xf1c90080baf72cb1, 0x5324c68b12dd6339, 0x971da05074da7bee, 0xd3f6fc16ebca5e04
	.quad 0xbce5086492111aea, 0x88f4bb1ca6bcf585, 0xec1e4a7db69561a5, 0x2b31e9e3d06c32e6
	.quad 0x9392ee8e921d5d07, 0x3aff322e62439fd0, 0xb877aa3236a4b449, 0x9befeb9fad487c3
	.quad 0xe69594bec44de15b, 0x4c2ebe687989a9b4, 0x901d7cf73ab0acd9, 0xf9d37014bf60a11
	.quad 0xb424dc35095cd80f, 0x538484c19ef38c95, 0xe12e13424bb40e13, 0x2865a5f206b06fba
	.quad 0x8cbccc096f5088cb, 0xf93f87b7442e45d4, 0xafebff0bcb24aafe, 0xf78f69a51539d749
	.quad 0xdbe6fecebdedd5be, 0xb573440e5a884d1c, 0x89705f4136b4a597, 0x31680a88f8953031
	.quad 0xabcc77118461cefc, 0xfdc20d2b36ba7c3e, 0xd6bf94d5e57a42bc, 0x3d32907604691b4d
	.quad 0x8637bd05af6c69b5, 0xa63f9a49c2c1b110, 0xa7c5ac471b478423, 0xfcf80dc33721d54
	.quad 0xd1b71758e219652b, 0xd3c36113404ea4a9, 0x83126e978d4fdf3b, 0x645a1cac083126ea
	.quad 0xa3d70a3d70a3d70a, 0x3d70a3d70a3d70a4, 0xcccccccccccccccc, 0xcccccccccccccccd
	.quad 0x8000000000000000, 0x0, 0xa000000000000000, 0x0
	.quad 0xc800000000000000, 0x0, 0xfa00000000000000, 0x0
	.quad 0x9c40000000000000, 0x0, 0xc350000000000000, 0x0
	.quad 0xf424000000000000, 0x0, 0x9896800000000000, 0x0
	.quad 0xbebc200000000000, 0x0, 0xee6b280000000000, 0x0
	.quad 0x9502f90000000000, 0x0, 0xba43b74000000000, 0x0
	.quad 0xe8d4a51000000000, 0x0, 0x9184e72a00000000, 0x0
	.quad 0xb5e620f480000000, 0x0, 0xe35fa931a0000000, 0x0
	.quad 0x8e1bc9bf04000000, 0x0, 0xb1a2bc2ec5000000, 0x0
	.quad 0xde0b6b3a76400000, 0x0, 0x8ac7230489e80000, 0x0
	.quad 0xad78ebc5ac620000, 0x0, 0xd8d726b7177a8000, 0x0
	.quad 0x878678326eac9000, 0x0, 0xa968163f0a57b400, 0x0
	.quad 0xd3c21bcecceda100, 0x0, 0x84595161401484a0, 0x0
	.quad 0xa56fa5b99019a5c8, 0x0, 0xcecb8f27f4200f3a, 0x0
	.quad 0x813f3978f8940984, 0x4000000000000000, 0xa18f07d736b90be5, 0x5000000000000000
	.quad 0xc9f2c9cd04674ede, 0xa400000000000000, 0xfc6f7c4045812296, 0x4d00000000000000
	.quad 0x9dc5ada82b70b59d, 0xf020000000000000, 0xc5371912364ce305, 0x6c28000000000000
	.quad 0xf684df56c3e01bc6, 0xc732000000000000, 0x9a130b963a6c115c, 0x3c7f400000000000
	.quad 0xc097ce7bc90715b3, 0x4b9f100000000000, 0xf0bdc21abb48db20, 0x1e86d40000000000
	.quad 0x96769950b50d88f4, 0x1314448000000000, 0xbc143fa4e250eb31, 0x17d955a000000000
	.quad 0xeb194f8e1ae525fd, 0x5dcfab0800000000, 0x92efd1b8d0cf37be, 0x5aa1cae500000000
	.quad 0xb7abc627050305ad, 0xf14a3d9e40000000, 0xe596b7b0c643c719, 0x6d9ccd05d0000000
	.quad 0x8f7e32ce7bea5c6f, 0xe4820023a2000000, 0xb35dbf821ae4f38b, 0xdda2802c8a800000
	.quad 0xe0352f62a19e306e, 0xd50b2037ad200000, 0x8c213d9da502de45, 0x4526f422cc340000
	.quad 0xaf298d050e4395d6, 0x9670b12b7f410000, 0xdaf3f04651d47b4c, 0x3c0cdd765f114000
	.quad 0x88d8762bf324cd0f, 0xa5880a69fb6ac800, 0xab0e93b6efee0053, 0x8eea0d047a457a00
	.quad 0xd5d238a4abe98068, 0x72a4904598d6d880, 0x85a36366eb71f041, 0x47a6da2b7f864750
	.quad 0xa70c3c40a64e6c51, 0x999090b65f67d924, 0xd0cf4b50cfe20765, 0xfff4b4e3f741cf6d
	.quad 0x82818f1281ed449f, 0xbff8f10e7a8921a5, 0xa321f2d7226895c7, 0xaff72d52192b6a0e
	.quad 0xcbea6f8ceb02bb39, 0x9bf4f8a69f764491, 0xfee50b7025c36a08, 0x2f236d04753d5b5
	.quad 0x9f4f2726179a2245, 0x1d762422c946591, 0xc722f0ef9d80aad6, 0x424d3ad2b7b97ef6
	.quad 0xf8ebad2b84e0d58b, 0xd2e0898765a7deb3, 0x9b934c3b330c8577, 0x63cc55f49f88eb30
	.quad 0xc2781f49ffcfa6d5, 0x3cbf6b71c76b25fc, 0xf316271c7fc3908a, 0x8bef464e3945ef7b
	.quad 0x97edd871cfda3a56, 0x97758bf0e3cbb5ad, 0xbde94e8e43d0c8ec, 0x3d52eeed1cbea318
	.quad 0xed63a231d4c4fb27, 0x4ca7aaa863ee4bde, 0x945e455f24fb1cf8, 0x8fe8caa93e74ef6b
	.quad 0xb975d6b6ee39e436, 0xb3e2fd538e122b45, 0xe7d34c64a9c85d44, 0x60dbbca87196b617
	.quad 0x90e40fbeea1d3a4a, 0xbc8955e946fe31ce, 0xb51d13aea4a488dd, 0x6babab6398bdbe42
	.quad 0xe264589a4dcdab14, 0xc696963c7eed2dd2, 0x8d7eb76070a08aec, 0xfc1e1de5cf543ca3
	.quad 0xb0de65388cc8ada8, 0x3b25a55f43294bcc, 0xdd15fe86affad912, 0x49ef0eb713f39ebf
	.quad 0x8a2dbf142dfcc7ab, 0x6e3569326c784338, 0xacb92ed9397bf996, 0x49c2c37f07965405
	.quad 0xd7e77a8f87daf7fb, 0xdc33745ec97be907, 0x86f0ac99b4e8dafd, 0x69a028bb3ded71a4
	.quad 0xa8acd7c0222311bc, 0xc40832ea0d68ce0d, 0xd2d80db02aabd62b, 0xf50a3fa490c30191
	.quad 0x83c7088e1aab65db, 0x792667c6da79e0fb, 0xa4b8cab1a1563f52, 0x577001b891185939
	.quad 0xcde6fd5e09abcf26, 0xed4c0226b55e6f87, 0x80b05e5ac60b6178, 0x544f8158315b05b5
	.quad 0xa0dc75f1778e39d6, 0x696361ae3db1c722, 0xc913936dd571c84c, 0x3bc3a19cd1e38ea
	.quad 0xfb5878494ace3a5f, 0x4ab48a04065c724, 0x9d174b2dcec0e47b, 0x62eb0d64283f9c77
	.quad 0xc45d1df942711d9a, 0x3ba5d0bd324f8395, 0xf5746577930d6500, 0xca8f44ec7ee3647a
	.quad 0x9968bf6abbe85f20, 0x7e998b13cf4e1ecc, 0xbfc2ef456ae276e8, 0x9e3fedd8c321a67f
	.quad 0xefb3ab16c59b14a2, 0xc5cfe94ef3ea101f, 0x95d04aee3b80ece5, 0xbba1f1d158724a13
	.quad 0xbb445da9ca61281f, 0x2a8a6e45ae8edc98, 0xea1575143cf97226, 0xf52d09d71a3293be
	.quad 0x924d692ca61be758, 0x593c2626705f9c57, 0xb6e0c377cfa2e12e, 0x6f8b2fb00c77836d
	.quad 0xe498f455c38b997a, 0xb6dfb9c0f956448, 0x8edf98b59a373fec, 0x4724bd4189bd5ead
	.quad 0xb2977ee300c50fe7, 0x58edec91ec2cb658, 0xdf3d5e9bc0f653e1, 0x2f2967b66737e3ee
	.quad 0x8b865b215899f46c, 0xbd79e0d20082ee75, 0xae67f1e9aec07187, 0xecd8590680a3aa12
	.quad 0xda01ee641a708de9, 0xe80e6f4820cc9496, 0x884134fe908658b2, 0x3109058d147fdcde
	.quad 0xaa51823e34a7eede, 0xbd4b46f0599fd416, 0xd4e5e2cdc1d1ea96, 0x6c9e18ac7007c91b
	.quad 0x850fadc09923329e, 0x3e2cf6bc604ddb1, 0xa6539930bf6bff45, 0x84db8346b786151d
	.quad 0xcfe87f7cef46ff16, 0xe612641865679a64, 0x81f14fae158c5f6e, 0x4fcb7e8f3f60c07f
	.quad 0xa26da3999aef7749, 0xe3be5e330f38f09e, 0xcb090c8001ab551c, 0x5cadf5bfd3072cc6
	.quad 0xfdcb4fa002162a63, 0x73d9732fc7c8f7f7, 0x9e9f11c4014dda7e, 0x2867e7fddcdd9afb
	.quad 0xc646d63501a1511d, 0xb281e1fd541501b9, 0xf7d88bc24209a565, 0x1f225a7ca91a4227
	.quad 0x9ae757596946075f, 0x3375788de9b06959, 0xc1a12d2fc3978937, 0x52d6b1641c83af
	.quad 0xf209787bb47d6b84, 0xc0678c5dbd23a49b, 0x9745eb4d50ce6332, 0xf840b7ba963646e1
	.quad 0xbd176620a501fbff, 0xb650e5a93bc3d899, 0xec5d3fa8ce427aff, 0xa3e51f138ab4cebf
	.quad 0x93ba47c980e98cdf, 0xc66f336c36b10138, 0xb8a8d9bbe123f017, 0xb80b0047445d4185
	.quad 0xe6d3102ad96cec1d, 0xa60dc059157491e6, 0x9043ea1ac7e41392, 0x87c89837ad68db30
	.quad 0xb454e4a179dd1877, 0x29babe4598c311fc, 0xe16a1dc9d8545e94, 0xf4296dd6fef3d67b
	.quad 0x8ce2529e2734bb1d, 0x1899e4a65f58660d, 0xb01ae745b101e9e4, 0x5ec05dcff72e7f90
	.quad 0xdc21a1171d42645d, 0x76707543f4fa1f74, 0x899504ae72497eba, 0x6a06494a791c53a9
	.quad 0xabfa45da0edbde69, 0x487db9d17636893, 0xd6f8d7509292d603, 0x45a9d2845d3c42b7
	.quad 0x865b86925b9bc5c2, 0xb8a2392ba45a9b3, 0xa7f26836f282b732, 0x8e6cac7768d7141f
	.quad 0xd1ef0244af2364ff, 0x3207d795430cd927, 0x8335616aed761f1f, 0x7f44e6bd49e807b9
	.quad 0xa402b9c5a8d3a6e7, 0x5f16206c9c6209a7, 0xcd036837130890a1, 0x36dba887c37a8c10
	.quad 0x802221226be55a64, 0xc2494954da2c978a, 0xa02aa96b06deb0fd, 0xf2db9baa10b7bd6d
	.quad 0xc83553c5c8965d3d, 0x6f92829494e5acc8, 0xfa42a8b73abbf48c, 0xcb772339ba1f17fa
	.quad 0x9c69a97284b578d7, 0xff2a760414536efc, 0xc38413cf25e2d70d, 0xfef5138519684abb
	.quad 0xf46518c2ef5b8cd1, 0x7eb258665fc25d6a, 0x98bf2f79d5993802, 0xef2f773ffbd97a62
	.quad 0xbeeefb584aff8603, 0xaafb550ffacfd8fb, 0xeeaaba2e5dbf6784, 0x95ba2a53f983cf39
	.quad 0x952ab45cfa97a0b2, 0xdd945a747bf26184, 0xba756174393d88df, 0x94f971119aeef9e5
	.quad 0xe912b9d1478ceb17, 0x7a37cd5601aab85e, 0x91abb422ccb812ee, 0xac62e055c10ab33b
	.quad 0xb616a12b7fe617aa, 0x577b986b314d600a, 0xe39c49765fdf9d94, 0xed5a7e85fda0b80c
	.quad 0x8e41ade9fbebc27d, 0x14588f13be847308, 0xb1d219647ae6b31c, 0x596eb2d8ae258fc9
	.quad 0xde469fbd99a05fe3, 0x6fca5f8ed9aef3bc, 0x8aec23d680043bee, 0x25de7bb9480d5855
	.quad 0xada72ccc20054ae9, 0xaf561aa79a10ae6b, 0xd910f7ff28069da4, 0x1b2ba1518094da05
	.quad 0x87aa9aff79042286, 0x90fb44d2f05d0843, 0xa99541bf57452b28, 0x353a1607ac744a54
	.quad 0xd3fa922f2d1675f2, 0x42889b8997915ce9, 0x847c9b5d7c2e09b7, 0x69956135febada12
	.quad 0xa59bc234db398c25, 0x43fab9837e699096, 0xcf02b2c21207ef2e, 0x94f967e45e03f4bc
	.quad 0x8161afb94b44f57d, 0x1d1be0eebac278f6, 0xa1ba1ba79e1632dc, 0x6462d92a69731733
	.quad 0xca28a291859bbf93, 0x7d7b8f7503cfdcff, 0xfcb2cb35e702af78, 0x5cda735244c3d43f
	.quad 0x9defbf01b061adab, 0x3a0888136afa64a8, 0xc56baec21c7a1916, 0x88aaa1845b8fdd1
	.quad 0xf6c69a72a3989f5b, 0x8aad549e57273d46, 0x9a3c2087a63f6399, 0x36ac54e2f678864c
	.quad 0xc0cb28a98fcf3c7f, 0x84576a1bb416a7de, 0xf0fdf2d3f3c30b9f, 0x656d44a2a11c51d6
	.quad 0x969eb7c47859e743, 0x9f644ae5a4b1b326, 0xbc4665b596706114, 0x873d5d9f0dde1fef
	.quad 0xeb57ff22fc0c7959, 0xa90cb506d155a7eb, 0x9316ff75dd87cbd8, 0x9a7f12442d588f3
	.quad 0xb7dcbf5354e9bece, 0xc11ed6d538aeb30, 0xe5d3ef282a242e81, 0x8f1668c8a86da5fb
	.quad 0x8fa475791a569d10, 0xf96e017d694487bd, 0xb38d92d760ec4455, 0x37c981dcc395a9ad
	.quad 0xe070f78d3927556a, 0x85bbe253f47b1418, 0x8c469ab843b89562, 0x93956d7478ccec8f
	.quad 0xaf58416654a6babb, 0x387ac8d1970027b3, 0xdb2e51bfe9d0696a, 0x6997b05fcc0319f
	.quad 0x88fcf317f22241e2, 0x441fece3bdf81f04, 0xab3c2fddeeaad25a, 0xd527e81cad7626c4
	.quad 0xd60b3bd56a5586f1, 0x8a71e223d8d3b075, 0x85c7056562757456, 0xf6872d5667844e4a
	.quad 0xa738c6bebb12d16c, 0xb428f8ac016561dc, 0xd106f86e69d785c7, 0xe13336d701beba53
	.quad 0x82a45b450226b39c, 0xecc0024661173474, 0xa34d721642b06084, 0x27f002d7f95d0191
	.quad 0xcc20ce9bd35c78a5, 0x31ec038df7b441f5, 0xff290242c83396ce, 0x7e67047175a15272
	.quad 0x9f79a169bd203e41, 0xf0062c6e984d387, 0xc75809c42c684dd1, 0x52c07b78a3e60869
	.quad 0xf92e0c3537826145, 0xa7709a56ccdf8a83, 0x9bbcc7a142b17ccb, 0x88a66076400bb692
	.quad 0xc2abf989935ddbfe, 0x6acff893d00ea436, 0xf356f7ebf83552fe, 0x583f6b8c4124d44
	.quad 0x98165af37b2153de, 0xc3727a337a8b704b, 0xbe1bf1b059e9a8d6, 0x744f18c0592e4c5d
	.quad 0xeda2ee1c7064130c, 0x1162def06f79df74, 0x9485d4d1c63e8be7, 0x8addcb5645ac2ba9
	.quad 0xb9a74a0637ce2ee1, 0x6d953e2bd7173693, 0xe8111c87c5c1ba99, 0xc8fa8db6ccdd0438
	.quad 0x910ab1d4db9914a0, 0x1d9c9892400a22a3, 0xb54d5e4a127f59c8, 0x2503beb6d00cab4c
	.quad 0xe2a0b5dc971f303a, 0x2e44ae64840fd61e, 0x8da471a9de737e24, 0x5ceaecfed289e5d3
	.quad 0xb10d8e1456105dad, 0x7425a83e872c5f48, 0xdd50f1996b947518, 0xd12f124e28f7771a
	.quad 0x8a5296ffe33cc92f, 0x82bd6b70d99aaa70, 0xace73cbfdc0bfb7b, 0x636cc64d1001550c
	.quad 0xd8210befd30efa5a, 0x3c47f7e05401aa4f, 0x8714a775e3e95c78, 0x65acfaec34810a72
	.quad 0xa8d9d1535ce3b396, 0x7f1839a741a14d0e, 0xd31045a8341ca07c, 0x1ede48111209a051
	.quad 0x83ea2b892091e44d, 0x934aed0aab460433, 0xa4e4b66b68b65d60, 0xf81da84d56178540
	.quad 0xce1de40642e3f4b9, 0x36251260ab9d668f, 0x80d2ae83e9ce78f3, 0xc1d72b7c6b42601a
	.quad 0xa1075a24e4421730, 0xb24cf65b8612f820, 0xc94930ae1d529cfc, 0xdee033f26797b628
	.quad 0xfb9b7cd9a4a7443c, 0x169840ef017da3b2, 0x9d412e0806e88aa5, 0x8e1f289560ee864f
	.quad 0xc491798a08a2ad4e, 0xf1a6f2bab92a27e3, 0xf5b5d7ec8acb58a2, 0xae10af696774b1dc
	.quad 0x9991a6f3d6bf1765, 0xacca6da1e0a8ef2a, 0xbff610b0cc6edd3f, 0x17fd090a58d32af4
	.quad 0xeff394dcff8a948e, 0xddfc4b4cef07f5b1, 0x95f83d0a1fb69cd9, 0x4abdaf101564f98f
	.quad 0xbb764c4ca7a4440f, 0x9d6d1ad41abe37f2, 0xea53df5fd18d5513, 0x84c86189216dc5ee
	.quad 0x92746b9be2f8552c, 0x32fd3cf5b4e49bb5, 0xb7118682dbb66a77, 0x3fbc8c33221dc2a2
	.quad 0xe4d5e82392a40515, 0xfabaf3feaa5334b, 0x8f05b1163ba6832d, 0x29cb4d87f2a7400f
	.quad 0xb2c71d5bca9023f8, 0x743e20e9ef511013, 0xdf78e4b2bd342cf6, 0x914da9246b255417
	.quad 0x8bab8eefb6409c1a, 0x1ad089b6c2f7548f, 0xae9672aba3d0c320, 0xa184ac2473b529b2
	.quad 0xda3c0f568cc4f3e8, 0xc9e5d72d90a2741f, 0x8865899617fb1871, 0x7e2fa67c7a658893
	.quad 0xaa7eebfb9df9de8d, 0xddbb901b98feeab8, 0xd51ea6fa85785631, 0x552a74227f3ea566
	.quad 0x8533285c936b35de, 0xd53a88958f872760, 0xa67ff273b8460356, 0x8a892abaf368f138
	.quad 0xd01fef10a657842c, 0x2d2b7569b0432d86, 0x8213f56a67f6b29b, 0x9c3b29620e29fc74
	.quad 0xa298f2c501f45f42, 0x8349f3ba91b47b90, 0xcb3f2f7642717713, 0x241c70a936219a74
	.quad 0xfe0efb53d30dd4d7, 0xed238cd383aa0111, 0x9ec95d1463e8a506, 0xf4363804324a40ab
	.quad 0xc67bb4597ce2ce48, 0xb143c6053edcd0d6, 0xf81aa16fdc1b81da, 0xdd94b7868e94050b
	.quad 0x9b10a4e5e9913128, 0xca7cf2b4191c8327, 0xc1d4ce1f63f57d72, 0xfd1c2f611f63a3f1
	.quad 0xf24a01a73cf2dccf, 0xbc633b39673c8ced, 0x976e41088617ca01, 0xd5be0503e085d814
	.quad 0xbd49d14aa79dbc82, 0x4b2d8644d8a74e19, 0xec9c459d51852ba2, 0xddf8e7d60ed1219f
	.quad 0x93e1ab8252f33b45, 0xcabb90e5c942b504, 0xb8da1662e7b00a17, 0x3d6a751f3b936244
	.quad 0xe7109bfba19c0c9d, 0xcc512670a783ad5, 0x906a617d450187e2, 0x27fb2b80668b24c6
	.quad 0xb484f9dc9641e9da, 0xb1f9f660802dedf7, 0xe1a63853bbd26451, 0x5e7873f8a0396974
	.quad 0x8d07e33455637eb2, 0xdb0b487b6423e1e9, 0xb049dc016abc5e5f, 0x91ce1a9a3d2cda63
	.quad 0xdc5c5301c56b75f7, 0x7641a140cc7810fc, 0x89b9b3e11b6329ba, 0xa9e904c87fcb0a9e
	.quad 0xac2820d9623bf429, 0x546345fa9fbdcd45, 0xd732290fbacaf133, 0xa97c177947ad4096
	.quad 0x867f59a9d4bed6c0, 0x49ed8eabcccc485e, 0xa81f301449ee8c70, 0x5c68f256bfff5a75
	.quad 0xd226fc195c6a2f8c, 0x73832eec6fff3112, 0x83585d8fd9c25db7, 0xc831fd53c5ff7eac
	.quad 0xa42e74f3d032f525, 0xba3e7ca8b77f5e56, 0xcd3a1230c43fb26f, 0x28ce1bd2e55f35ec
	.quad 0x80444b5e7aa7cf85, 0x7980d163cf5b81b4, 0xa0555e361951c366, 0xd7e105bcc3326220
	.quad 0xc86ab5c39fa63440, 0x8dd9472bf3fefaa8, 0xfa856334878fc150, 0xb14f98f6f0feb952
	.quad 0x9c935e00d4b9d8d2, 0x6ed1bf9a569f33d4, 0xc3b8358109e84f07, 0xa862f80ec4700c9
	.quad 0xf4a642e14c6262c8, 0xcd27bb612758c0fb, 0x98e7e9cccfbd7dbd, 0x8038d51cb897789d
	.quad 0xbf21e44003acdd2c, 0xe0470a63e6bd56c4, 0xeeea5d5004981478, 0x1858ccfce06cac75
	.quad 0x95527a5202df0ccb, 0xf37801e0c43ebc9, 0xbaa718e68396cffd, 0xd30560258f54e6bb
	.quad 0xe950df20247c83fd, 0x47c6b82ef32a206a, 0x91d28b7416cdd27e, 0x4cdc331d57fa5442
	.quad 0xb6472e511c81471d, 0xe0133fe4adf8e953, 0xe3d8f9e563a198e5, 0x58180fddd97723a7
	.quad 0x8e679c2f5e44ff8f, 0x570f09eaa7ea7649, 0xb201833b35d63f73, 0x2cd2cc6551e513db
	.quad 0xde81e40a034bcf4f, 0xf8077f7ea65e58d2, 0x8b112e86420f6191, 0xfb04afaf27faf783
	.quad 0xadd57a27d29339f6, 0x79c5db9af1f9b564, 0xd94ad8b1c7380874, 0x18375281ae7822bd
	.quad 0x87cec76f1c830548, 0x8f2293910d0b15b6, 0xa9c2794ae3a3c69a, 0xb2eb3875504ddb23
	.quad 0xd433179d9c8cb841, 0x5fa60692a46151ec, 0x849feec281d7f328, 0xdbc7c41ba6bcd334
	.quad 0xa5c7ea73224deff3, 0x12b9b522906c0801, 0xcf39e50feae16bef, 0xd768226b34870a01
	.quad 0x81842f29f2cce375, 0xe6a1158300d46641, 0xa1e53af46f801c53, 0x60495ae3c1097fd1
	.quad 0xca5e89b18b602368, 0x385bb19cb14bdfc5, 0xfcf62c1dee382c42, 0x46729e03dd9ed7b6
	.quad 0x9e19db92b4e31ba9, 0x6c07a2c26a8346d2
	.p2align 3
// log2 と 2^x の多項式の係数（1/(2k+1) と 1/k!、k は 20 から 0）と、2/ln2 と ln2。それぞれ2つの Float の和。
.Llog_table:
	.quad 0x3f98f9c18f9c18fa, 0xbc2f3831f3831f38
	.quad 0x3f9a41a41a41a41a, 0x3c30690690690690
	.quad 0x3f9bacf914c1bad0, 0xbc3bacf914c1bad0
	.quad 0x3f9d41d41d41d41d, 0x3c30750750750750
	.quad 0x3f9f07c1f07c1f08, 0xbc2f07c1f07c1f08
	.quad 0x3fa0842108421084, 0x3c30842108421084
	.quad 0x3fa1a7b9611a7b96, 0x3c21a7b9611a7b96
	.quad 0x3fa2f684bda12f68, 0x3c42f684bda12f68
	.quad 0x3fa47ae147ae147b, 0xbc2eb851eb851eb8
	.quad 0x3fa642c8590b2164, 0x3c3642c8590b2164
	.quad 0x3fa8618618618618, 0x3c48618618618618
	.quad 0x3faaf286bca1af28, 0x3c4af286bca1af28
	.quad 0x3fae1e1e1e1e1e1e, 0x3c2e1e1e1e1e1e1e
	.quad 0x3fb1111111111111, 0x3c31111111111111
	.quad 0x3fb3b13b13b13b14, 0xbc53b13b13b13b14
	.quad 0x3fb745d1745d1746, 0xbc4745d1745d1746
	.quad 0x3fbc71c71c71c71c, 0x3c5c71c71c71c71c
	.quad 0x3fc2492492492492, 0x3c62492492492492
	.quad 0x3fc999999999999a, 0xbc6999999999999a
	.quad 0x3fd5555555555555, 0x3c75555555555555
	.quad 0x3ff0000000000000, 0x0000000000000000
.Lexp_table:
	.quad 0x3c1e542ba4020225, 0x387ea72b4afe3c2f
	.quad 0x3c62f49b46814157, 0x38f2650f61dbdcb4
	.quad 0x3ca6827863b97d97, 0x394eec01221a8b0b
	.quad 0x3ce952c77030ad4a, 0x398ac981465ddc6c
	.quad 0x3d2ae7f3e733b81f, 0x39a1d8656b0ee8cb
	.quad 0x3d6ae7f3e733b81f, 0x39e1d8656b0ee8cb
	.quad 0x3da93974a8c07c9d, 0x3a305d6f8a2efd1f
	.quad 0x3de6124613a86d09, 0x3a8f28e0cc748ebe
	.quad 0x3e21eed8eff8d898, 0xbac2aec959e14c06
	.quad 0x3e5ae64567f544e4, 0xbafc062e06d1f209
	.quad 0x3e927e4fb7789f5c, 0x3b3cbbc05b4fa99a
	.quad 0x3ec71de3a556c734, 0xbb6c154f8ddc6c00
	.quad 0x3efa01a01a01a01a, 0x3b3a01a01a01a01a
	.quad 0x3f2a01a01a01a01a, 0x3b6a01a01a01a01a
	.quad 0x3f56c16c16c16c17, 0xbbef49f49f49f49f
	.quad 0x3f81111111111111, 0x3c01111111111111
	.quad 0x3fa5555555555555, 0x3c45555555555555
	.quad 0x3fc5555555555555, 0x3c65555555555555
	.quad 0x3fe0000000000000, 0x0000000000000000
	.quad 0x3ff0000000000000, 0x0000000000000000
	.quad 0x3ff0000000000000, 0x0000000000000000
.Ltwo_over_ln2:
	.quad 0x40071547652b82fe, 0x3c8777d0ffda0d24
.Lln2:
	.quad 0x3fe62e42fefa39ef, 0x3c7abc9e3b39803f
.Lstop_text:
	.ascii "まだ持っていない形に来たので止まりました："
.Lstop_end:
.Lcut_text:
	.ascii "information: 資源（呼び出しか器のスタック）を使い切ったので、この行の答えは !_ です。\n"
.Lcut_end:
.Lwild_text:
	.ascii "内部の誤り：コンパイルしたコードが、持っていない番地に触りました。\n"
.Lwild_end:
.Lnomem_text:
	.ascii "スタックを取れませんでした。\n"
.Lnomem_end:
	.ascii "-"
.Linf_text:
	.ascii "inf"
.Lnan_text:
	.ascii "nan"
.Lvoid_text:
	.ascii "!_\n"
.Lvoid_end:
.Lnewline:
	.ascii "\n"

	.data
	.p2align 3
sign_altstack:
	.quad sign_signal, 0, 16384
sign_action:
	.quad sign_fault, 0x4C000004, sign_restore, 0   // SIGINFO | ONSTACK | NODEFER | RESTORER

	.data
	.p2align 3
	.globl sign_room                  // sign_base から上に、これより溜まったら片付ける
sign_room:
	.quad ROOM_BYTES

	.bss
	.p2align 4
sign_signal:
	.zero 16384
sign_out:
	.zero OUT_BYTES
sign_digits:
	.zero 40
	.p2align 3
sign_out_n:
	.zero 8
sign_number:
	.zero 32
sign_low:
	.zero 8
sign_high:
	.zero 8
sign_end:
	.zero 8
sign_kept:
	.zero 8
sign_last:
	.zero 8
sign_row_def:
	.zero 8
sign_row_sp:
	.zero 8
sign_row_top:
	.zero 8
sign_row_arena:
	.zero 8
	.globl sign_pair
sign_pair:
	.zero 32
	.globl sign_base
sign_base:
	.zero 8
	.globl sign_spare
sign_spare:
	.zero 8
	.globl sign_under
sign_under:
	.zero 8
sign_over:
	.zero 8
	.globl sign_arena
sign_arena:
	.zero 8
