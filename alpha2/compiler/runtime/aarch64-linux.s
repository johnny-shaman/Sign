// AArch64 Linux の足場。役は x64-linux.s と同じ。
// コンパイルした関数との取り決め：引数は x0, x1（Float は d0）、呼び出しのスタックは x29、器の端は x28、ほかのレジスタは何も守らない。

	.set CALL_BYTES, 1 << 28          // 呼び出しのスタック（256 MiB）
	.set VESSEL_BYTES, 1 << 30        // 器のスタック（1 GiB）
	.set ARENA_BYTES, 1 << 30         // 要素になった器の積み場（1 GiB）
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
	mov x0, #0                        // mmap：低い方から [番][呼び出し][器][番][要素][番]
	ldr x1, =CALL_BYTES + VESSEL_BYTES + ARENA_BYTES + 3 * GUARD_BYTES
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
sign_row_end:
	get x28, sign_row_top
	get x1, sign_row_arena
	set_ x1, sign_arena
	set_ xzr, sign_row_sp
	pop x30
	ret
sign_row_cut:
	bl sign_flush
	lea x1, .Lcut_text
	lea x2, .Lcut_end
	sub x2, x2, x1
	mov x0, #2
	sys 64
	lea x0, .Lvoid_text
	lea x1, .Lvoid_end
	bl sign_put_text
	b sign_row_end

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
	cmp x0, x3
	b.hs .Lcopied
	sub x2, x1, x0
	mov x1, x0
	get x0, sign_arena
	add x0, x0, #7
	and x0, x0, #-8
	mov x5, x0
	add x6, x0, x2
	set_ x6, sign_arena
	push x30
	bl sign_copy
	pop x30
	mov x0, x5
	mov x1, x6
	ret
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
	.globl sign_put_char
sign_put_char:
	mov x1, x0
	lea x0, sign_digits
	strb w1, [x0]
	add x1, x0, #1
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
	cbz x9, .Lname
	lea x0, .Lnan_text
.Lname:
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

	.section .rodata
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
sign_row_sp:
	.zero 8
sign_row_top:
	.zero 8
sign_row_arena:
	.zero 8
	.globl sign_arena
sign_arena:
	.zero 8
