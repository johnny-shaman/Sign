# x86-64 Linux の足場：立ち上げ、答えを書く所、器の写し、資源の打ち切り。
# コンパイルした関数との取り決め：引数は rdi, rsi（Float は xmm0）、器の端は r15、ほかのレジスタは何も守らない。

	.intel_syntax noprefix
	.set CALL_BYTES, 1 << 28          # 呼び出しのスタック（256 MiB）
	.set VESSEL_BYTES, 1 << 30        # 器のスタック（1 GiB）
	.set ARENA_BYTES, 1 << 30         # 要素になった器の積み場（1 GiB）
	.set GUARD_BYTES, 1 << 20
	.set OUT_BYTES, 1 << 16

	.text
	.globl _start
_start:
	mov rsi, CALL_BYTES + VESSEL_BYTES + ARENA_BYTES + 3 * GUARD_BYTES
	mov eax, 9                        # mmap：低い方から [番][呼び出し][器][番][要素][番]
	mov edi, 0
	mov edx, 3
	mov r10d, 0x4022                  # PRIVATE | ANONYMOUS | NORESERVE
	mov r8, -1
	mov r9d, 0
	syscall
	cmp rax, -4096
	ja .Lnomem
	mov qword ptr [rip+sign_low], rax
	mov rdi, rax
	mov rsi, GUARD_BYTES
	mov edx, 0
	mov eax, 10                       # mprotect：下の番
	syscall
	mov rdi, qword ptr [rip+sign_low]
	mov rax, CALL_BYTES + VESSEL_BYTES + GUARD_BYTES
	add rdi, rax
	mov qword ptr [rip+sign_high], rdi
	mov rsi, GUARD_BYTES
	mov edx, 0
	mov eax, 10                       # 器の上の番
	syscall
	mov rdi, qword ptr [rip+sign_high]
	add rdi, GUARD_BYTES
	mov qword ptr [rip+sign_arena], rdi
	mov rax, ARENA_BYTES
	add rdi, rax
	mov qword ptr [rip+sign_end], rdi
	mov rsi, GUARD_BYTES
	mov edx, 0
	mov eax, 10                       # 要素の上の番
	syscall
	lea rdi, [rip+sign_altstack]
	mov eax, 131                      # sigaltstack
	mov esi, 0
	syscall
	mov edi, 11                       # SIGSEGV
	lea rsi, [rip+sign_action]
	mov edx, 0
	mov r10d, 8
	mov eax, 13                       # rt_sigaction
	syscall
	mov rax, qword ptr [rip+sign_low]
	mov rcx, CALL_BYTES + GUARD_BYTES
	lea rsp, [rax+rcx]
	mov r15, rsp
	call sign_main
	call sign_flush
	mov edi, 0
	mov eax, 60
	syscall
.Lnomem:
	lea rsi, [rip+.Lnomem_text]
	mov edx, OFFSET .Lnomem_end - .Lnomem_text
	jmp sign_die

# 根の行を1つ走らせる（rdi は行の関数）。資源を使い切ったら、行の答えは `!_` で、次の行へ進む。
	.globl sign_row
sign_row:
	mov qword ptr [rip+sign_row_sp], rsp
	mov qword ptr [rip+sign_row_top], r15
	mov rax, qword ptr [rip+sign_arena]
	mov qword ptr [rip+sign_row_arena], rax
	call rdi
	mov r15, qword ptr [rip+sign_row_top]
	mov rax, qword ptr [rip+sign_row_arena]
	mov qword ptr [rip+sign_arena], rax
	mov qword ptr [rip+sign_row_sp], 0
	ret
sign_row_cut:
	mov r15, qword ptr [rip+sign_row_top]
	mov rax, qword ptr [rip+sign_row_arena]
	mov qword ptr [rip+sign_arena], rax
	mov qword ptr [rip+sign_row_sp], 0
	call sign_flush
	lea rsi, [rip+.Lcut_text]
	mov edx, OFFSET .Lcut_end - .Lcut_text
	mov edi, 2
	mov eax, 1
	syscall
	lea rdi, [rip+.Lvoid_text]
	lea rsi, [rip+.Lvoid_end]
	jmp sign_put_text

# SIGSEGV：番の頁に当たったのなら資源の打ち切り。それ以外はコンパイラの誤りなので、答えのふりをせずに止まる。
sign_fault:
	mov rax, qword ptr [rsi+16]       # si_addr
	mov rcx, qword ptr [rip+sign_low]
	cmp rax, rcx
	jb .Lwild
	add rcx, GUARD_BYTES
	cmp rax, rcx
	jb .Lresource
	mov rcx, qword ptr [rip+sign_high]
	cmp rax, rcx
	jb .Lwild
	add rcx, GUARD_BYTES
	cmp rax, rcx
	jb .Lresource
	mov rcx, qword ptr [rip+sign_end]
	cmp rax, rcx
	jb .Lwild
	add rcx, GUARD_BYTES
	cmp rax, rcx
	jae .Lwild
.Lresource:
	mov rax, qword ptr [rip+sign_row_sp]
	test rax, rax
	je .Lwild
	mov qword ptr [rdx+160], rax      # uc の rsp
	lea rax, [rip+sign_row_cut]
	mov qword ptr [rdx+168], rax      # uc の rip
	ret
.Lwild:
	lea rsi, [rip+.Lwild_text]
	mov edx, OFFSET .Lwild_end - .Lwild_text
	jmp sign_die
sign_restore:
	mov eax, 15                       # rt_sigreturn
	syscall

# まだ持っていない形に、走っていて来た（rdi, rsi は文の頭と終わり）。
	.globl sign_stop
sign_stop:
	push rdi
	push rsi
	call sign_flush
	lea rsi, [rip+.Lstop_text]
	mov edx, OFFSET .Lstop_end - .Lstop_text
	mov edi, 2
	mov eax, 1
	syscall
	pop rdx
	pop rsi
	sub rdx, rsi
	mov edi, 2
	mov eax, 1
	syscall
	lea rsi, [rip+.Lnewline]
	mov edx, 1
sign_die:
	mov edi, 2
	mov eax, 1
	syscall
	mov edi, 70
	mov eax, 60
	syscall

# ---- 器の写し
# [rdi, rsi) を端へ写して、端を進める。
	.globl sign_append
sign_append:
	mov rcx, rsi
	sub rcx, rdi
	mov rsi, rdi
	mov rdi, r15
	add r15, rcx
.Lcopy:
	cmp rcx, 512
	jae .Lbig
	sub rcx, 8
	jb .Lsmall
.Lwords:
	mov rax, qword ptr [rsi]
	mov qword ptr [rdi], rax
	add rsi, 8
	add rdi, 8
	sub rcx, 8
	jae .Lwords
.Lsmall:
	add rcx, 8
	je .Lcopied
.Lbytes:
	mov al, byte ptr [rsi]
	mov byte ptr [rdi], al
	inc rsi
	inc rdi
	dec rcx
	jne .Lbytes
.Lcopied:
	ret
.Lbig:
	rep movsb
	ret
# [rsi, 端) を rdi へ詰めて、端を縮める（いつも下へ動かすので、重なっていても前から写せる）。
	.globl sign_settle
sign_settle:
	mov rcx, r15
	sub rcx, rsi
	lea r15, [rdi+rcx]
	jmp .Lcopy
# [rsi, rcx) を rdi へ詰めて、そこを端にする。
	.globl sign_move
sign_move:
	sub rcx, rsi
	lea r15, [rdi+rcx]
	jmp .Lcopy
# 要素になる器 [rdi, rsi) を、要素の積み場へ移す。器のスタックの外に在る物は、もう動かないのでそのまま。答えは rax, rdx。
	.globl sign_lodge
sign_lodge:
	mov rax, rdi
	mov rdx, rsi
	mov rcx, qword ptr [rip+sign_low]
	add rcx, CALL_BYTES + GUARD_BYTES
	cmp rdi, rcx
	jb .Lcopied
	mov rcx, qword ptr [rip+sign_high]
	cmp rdi, rcx
	jae .Lcopied
	mov rcx, rsi
	sub rcx, rdi
	mov rsi, rdi
	mov rdi, qword ptr [rip+sign_arena]
	add rdi, 7
	and rdi, -8
	push rdi
	lea rdx, [rdi+rcx]
	push rdx
	mov qword ptr [rip+sign_arena], rdx
	call .Lcopy
	pop rdx
	pop rax
	ret

# ---- 書く
	.globl sign_put_text
sign_put_text:
	mov rcx, rsi
	sub rcx, rdi
	mov rsi, rdi
	cmp rcx, OUT_BYTES
	jae .Ldirect
	mov rdx, qword ptr [rip+sign_out_n]
	lea rax, [rdx+rcx]
	cmp rax, OUT_BYTES
	jbe .Lroom
	push rsi
	push rcx
	call sign_flush
	pop rcx
	pop rsi
	mov edx, 0
.Lroom:
	lea rdi, [rip+sign_out]
	add rdi, rdx
	add rdx, rcx
	mov qword ptr [rip+sign_out_n], rdx
	jmp .Lcopy
.Ldirect:
	push rsi
	push rcx
	call sign_flush
	pop rdx
	pop rsi
	mov edi, 1
	mov eax, 1
	syscall
	ret
	.globl sign_put_char
sign_put_char:
	lea rsi, [rip+sign_digits]
	mov byte ptr [rsi], dil
	mov rdi, rsi
	inc rsi
	jmp sign_put_text
	.globl sign_put_int
sign_put_int:
	mov rax, rdi
	mov r8d, 0
	test rax, rax
	jns .Lunsigned
	neg rax
	mov r8d, 1
.Lunsigned:
	mov r9d, 1
# rax（符号なし）を少なくとも r9 桁で書く。r8 が 1 なら頭に `-`。
.Ldecimal:
	lea rdi, [rip+sign_digits+32]
	lea rsi, [rip+sign_digits+32]
	mov ecx, 10
.Ldigit:
	mov edx, 0
	div rcx
	add dl, 48
	dec rdi
	mov byte ptr [rdi], dl
	dec r9
	test rax, rax
	jne .Ldigit
	cmp r9, 0
	jg .Ldigit
	test r8, r8
	je sign_put_text
	dec rdi
	mov byte ptr [rdi], 45
	jmp sign_put_text

# Float は小数 6 桁（C の %f と同じ形）。
	.globl sign_put_float
sign_put_float:
	movq rbx, xmm0
	mov r8d, 0
	btr rbx, 63
	adc r8, 0
	mov rax, rbx
	shr rax, 52
	cmp eax, 2047
	je .Lnotnum
	cmp eax, 1086                     # 2^63 以上
	jae .Lhuge
	movq xmm0, rbx
	cvttsd2si r12, xmm0
	cvtsi2sd xmm1, r12
	subsd xmm0, xmm1
	mulsd xmm0, qword ptr [rip+.Lmillion]
	cvtsd2si r13, xmm0
	cmp r13, 1000000
	jne .Lwhole
	mov r13d, 0
	inc r12
.Lwhole:
	mov rax, r12
	mov r9d, 1
	call .Ldecimal
.Lfraction:
	mov edi, 46
	call sign_put_char
	mov rax, r13
	mov r8d, 0
	mov r9d, 6
	jmp .Ldecimal
.Lnotnum:
	lea rdi, [rip+.Linf_text]
	lea rsi, [rdi+3]
	shl rbx, 12
	je sign_put_text
	lea rdi, [rip+.Lnan_text]
	lea rsi, [rdi+3]
	jmp sign_put_text
# 仮数を 10^18 進の列に置き、指数の数だけ倍にする。
.Lhuge:
	lea r10d, [rax-1075]
	mov r11, r8
	lea rdi, [rip+sign_limbs]
	mov ecx, 18
	mov eax, 0
	rep stosq
	movabs rax, 0xfffffffffffff
	and rax, rbx
	bts rax, 52
	lea rsi, [rip+sign_limbs]
	mov qword ptr [rsi], rax
	movabs r9, 1000000000000000000
.Ldouble:
	mov ecx, 0
	mov edx, 0
.Llimb:
	mov rax, qword ptr [rsi+rcx*8]
	lea rax, [rax+rax]
	add rax, rdx
	mov edx, 0
	cmp rax, r9
	jb .Lstay
	sub rax, r9
	mov edx, 1
.Lstay:
	mov qword ptr [rsi+rcx*8], rax
	inc ecx
	cmp ecx, 18
	jne .Llimb
	dec r10d
	jne .Ldouble
	mov ebx, 17
.Lfirst:
	lea rsi, [rip+sign_limbs]
	mov rax, qword ptr [rsi+rbx*8]
	test rax, rax
	jne .Llead
	dec ebx
	jmp .Lfirst
.Llead:
	mov r8, r11
	mov r9d, 1
	call .Ldecimal
.Lmore:
	sub ebx, 1
	jb .Lround
	lea rsi, [rip+sign_limbs]
	mov rax, qword ptr [rsi+rbx*8]
	mov r8d, 0
	mov r9d, 18
	call .Ldecimal
	jmp .Lmore
.Lround:
	mov r13d, 0
	jmp .Lfraction

	.globl sign_flush
sign_flush:
	lea rsi, [rip+sign_out]
	mov rdx, qword ptr [rip+sign_out_n]
	mov qword ptr [rip+sign_out_n], 0
.Lwrite:
	test rdx, rdx
	je .Lwritten
	mov edi, 1
	mov eax, 1
	syscall
	test rax, rax
	jle .Lwritten
	add rsi, rax
	sub rdx, rax
	jmp .Lwrite
.Lwritten:
	ret

	.section .rodata
	.p2align 3
.Lmillion:
	.double 1000000.0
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
	.quad sign_fault, 0x4C000004, sign_restore, 0   # SIGINFO | ONSTACK | NODEFER | RESTORER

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
sign_row_sp:
	.zero 8
sign_row_top:
	.zero 8
sign_row_arena:
	.zero 8
	.globl sign_arena
sign_arena:
	.zero 8
sign_end:
	.zero 8
