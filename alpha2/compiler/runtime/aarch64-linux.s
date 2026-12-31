// AArch64 Linux の足場。役は x64-linux.s と同じ。
// コンパイルした関数との取り決め：引数は x0, x1（Float は d0）、呼び出しのスタックは x29、器の端は x28、ほかのレジスタは何も守らない。

	.set CALL_BYTES, 1 << 28          // 呼び出しのスタック（256 MiB）
	.set VESSEL_BYTES, 1 << 30        // 器のスタック（1 GiB）
	.set ARENA_BYTES, 1 << 30         // 要素になった器の積み場（1 GiB）
	.set KEEP_BYTES, 1 << 30          // 構造体の欄へ書いた並びの置き場（1 GiB）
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
	mov x0, #0                        // mmap：低い方から [番][呼び出し][器][番][要素][番][欄の並び][番]
	ldr x1, =CALL_BYTES + VESSEL_BYTES + ARENA_BYTES + KEEP_BYTES + 4 * GUARD_BYTES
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
	mov x1, #GUARD_BYTES
	mov x2, #0
	sys 226                           // 欄の並びの上の番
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

// Float は小数 6 桁（C の %f と同じ形）。
	.globl sign_put_float
sign_put_float:
	push x30
	fmov x9, d0
	lsr x3, x9, #63
	and x9, x9, #0x7fffffffffffffff
	cmp x9, #0                        // -0.0 は 0.0 と同じ値
	csel x3, xzr, x3, eq
	lsr x10, x9, #52
	cmp x10, #2047
	b.eq .Lnotnum
	cmp x10, #1086                    // 2^63 以上
	b.hs .Lhuge
	fmov d0, x9
	fcvtzs x19, d0
	scvtf d1, x19
	fsub d0, d0, d1
	ldr d1, .Lmillion
	fmul d0, d0, d1
	fcvtns x20, d0
	ldr x4, =1000000
	cmp x20, x4
	b.ne .Lwhole
	mov x20, #0
	add x19, x19, #1
.Lwhole:
	mov x0, x19
	mov x4, #1
	bl .Ldecimal
.Lfraction:
	mov x0, #46
	bl sign_put_char
	mov x0, x20
	mov x3, #0
	mov x4, #6
	pop x30
	b .Ldecimal
.Lnotnum:
	pop x30
	lsl x9, x9, #12
	lea x0, .Linf_text
	add x1, x0, #3
	sub x0, x0, x3                    // 負なら、前の `-` から
	cbz x9, sign_put_text
	lea x0, .Lnan_text
	add x1, x0, #3
	b sign_put_text
// 仮数を 10^18 進の列に置き、指数の数だけ倍にする。
.Lhuge:
	sub x10, x10, #1075
	mov x20, x3
	lea x21, sign_limbs
	mov x0, #0
.Lclear:
	str xzr, [x21, x0, lsl #3]
	add x0, x0, #1
	cmp x0, #18
	b.ne .Lclear
	and x9, x9, #0xfffffffffffff
	orr x9, x9, #0x10000000000000
	str x9, [x21]
	ldr x11, =1000000000000000000
.Ldouble:
	mov x0, #0
	mov x1, #0
.Llimb:
	ldr x2, [x21, x0, lsl #3]
	add x2, x1, x2, lsl #1
	subs x4, x2, x11
	csel x2, x4, x2, hs
	cset x1, hs
	str x2, [x21, x0, lsl #3]
	add x0, x0, #1
	cmp x0, #18
	b.ne .Llimb
	subs x10, x10, #1
	b.ne .Ldouble
	mov x19, #17
.Lfirst:
	ldr x0, [x21, x19, lsl #3]
	cbnz x0, .Llead
	sub x19, x19, #1
	b .Lfirst
.Llead:
	mov x3, x20
	mov x4, #1
	bl .Ldecimal
.Lmore:
	subs x19, x19, #1
	b.mi .Lround
	ldr x0, [x21, x19, lsl #3]
	mov x3, #0
	mov x4, #18
	bl .Ldecimal
	b .Lmore
.Lround:
	mov x20, #0
	b .Lfraction
	.p2align 3
.Lmillion:
	.double 1000000.0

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
sign_limbs:
	.zero 144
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
	.globl sign_arena
sign_arena:
	.zero 8
