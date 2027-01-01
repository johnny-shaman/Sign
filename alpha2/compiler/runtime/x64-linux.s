# x86-64 Linux の足場：立ち上げ、答えを書く所、器の写し、資源の打ち切り。
# コンパイルした関数との取り決め：引数は rdi, rsi（Float は xmm0）、器の端は r15、ほかのレジスタは何も守らない。

	.intel_syntax noprefix
	.set CALL_BYTES, 1 << 28          # 呼び出しのスタック（256 MiB）
	.set VESSEL_BYTES, 1 << 30        # 器のスタック（1 GiB）
	.set ARENA_BYTES, 1 << 30         # 要素になった器の積み場（1 GiB）
	.set KEEP_BYTES, 1 << 30          # 構造体の欄へ書いた並びの置き場（1 GiB）
	.set SPARE_BYTES, 1 << 30         # 2本目の器のスタック（1 GiB。Sign で書いたコンパイラだけが使う）
	.set ROOM_BYTES, 1 << 20          # 2本目に、これより溜まったら片付ける（sign_room の始めの値）
	.set GUARD_BYTES, 1 << 20
	.set OUT_BYTES, 1 << 16

	.text
	.globl _start
_start:
	mov rsi, CALL_BYTES + VESSEL_BYTES + ARENA_BYTES + KEEP_BYTES + SPARE_BYTES + 5 * GUARD_BYTES
	mov eax, 9                        # mmap：低い方から [番][呼び出し][器][番][要素][番][欄の並び][番][2本目][番]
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
	mov rdi, qword ptr [rip+sign_end]
	add rdi, GUARD_BYTES
	mov qword ptr [rip+sign_kept], rdi
	mov rax, KEEP_BYTES
	add rdi, rax
	mov qword ptr [rip+sign_last], rdi
	mov rsi, GUARD_BYTES
	mov edx, 0
	mov eax, 10                       # 欄の並びの上の番
	syscall
	mov rdi, qword ptr [rip+sign_last]
	add rdi, GUARD_BYTES
	mov qword ptr [rip+sign_under], rdi
	mov qword ptr [rip+sign_spare], rdi
	mov rax, SPARE_BYTES
	add rdi, rax
	mov qword ptr [rip+sign_over], rdi
	mov rsi, GUARD_BYTES
	mov edx, 0
	mov eax, 10                       # 2本目の上の番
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
	jmp sign_tell
# 定義を1つ走らせる。答えは器のスタックにも残るので、端は戻さない。
	.globl sign_define
sign_define:
	mov qword ptr [rip+sign_row_sp], rsp
	mov qword ptr [rip+sign_row_top], r15
	mov rax, qword ptr [rip+sign_arena]
	mov qword ptr [rip+sign_row_arena], rax
	mov byte ptr [rip+sign_row_def], 1
	call rdi
	mov byte ptr [rip+sign_row_def], 0
	mov qword ptr [rip+sign_row_sp], 0
	jmp sign_tell
sign_row_cut:
	call sign_flush
	lea rsi, [rip+.Lcut_text]
	mov edx, OFFSET .Lcut_end - .Lcut_text
	mov edi, 2
	mov eax, 1
	syscall
	jmp .Lcut
# 走っている行を打ち切る（rdi は information の番号）。
	.globl sign_cut
sign_cut:
	lea rax, [rip+sign_notes]
	or byte ptr [rax+rdi], 1
	mov rsp, qword ptr [rip+sign_row_sp]
.Lcut:
	mov r15, qword ptr [rip+sign_row_top]
	mov rax, qword ptr [rip+sign_row_arena]
	mov qword ptr [rip+sign_arena], rax
	mov qword ptr [rip+sign_row_sp], 0
	mov al, byte ptr [rip+sign_row_def]
	mov byte ptr [rip+sign_row_def], 0
	test al, al
	jne sign_tell
	lea rdi, [rip+.Lvoid_text]
	lea rsi, [rip+.Lvoid_end]
	call sign_put_text
# 立った印の information を書く。同じ物は1度だけ。
sign_tell:
	lea rbx, [rip+sign_notes]
	lea r12, [rip+sign_note_text]
.Ltell:
	lea rax, [rip+sign_notes_end]
	cmp rbx, rax
	je .Ltold
	cmp byte ptr [rbx], 1
	jne .Lquiet
	mov byte ptr [rbx], 3
	call sign_flush
	mov rsi, qword ptr [r12]
	mov rdx, qword ptr [r12+8]
	sub rdx, rsi
	mov edi, 2
	mov eax, 1
	syscall
.Lquiet:
	inc rbx
	add r12, 16
	jmp .Ltell
.Ltold:
	ret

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
	jb .Lresource
	mov rcx, qword ptr [rip+sign_last]
	cmp rax, rcx
	jb .Lwild
	add rcx, GUARD_BYTES
	cmp rax, rcx
	jb .Lresource
	mov rcx, qword ptr [rip+sign_over]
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
	lea r8, [rip+sign_arena]
.Lstow:
	cmp rdi, rcx
	jae .Lcopied
	mov rcx, rsi
	sub rcx, rdi
	mov rsi, rdi
	mov rdi, qword ptr [r8]
	add rdi, 7
	and rdi, -8
	push rdi
	lea rdx, [rdi+rcx]
	call .Lcopy
	mov qword ptr [r8], rdx
	pop rax
	ret
# 構造体の欄へ書く並び [rdi, rsi) を、行が終わっても残る所へ写す。字面と、もう写した物は、そのまま。答えは rax, rdx。
	.globl sign_keep
sign_keep:
	mov rax, rdi
	mov rdx, rsi
	mov rcx, qword ptr [rip+sign_low]
	add rcx, CALL_BYTES + GUARD_BYTES
	cmp rdi, rcx
	jb .Lcopied
	mov rcx, qword ptr [rip+sign_end]
	lea r8, [rip+sign_kept]
	jmp .Lstow

# ---- Sign で書いたコンパイラ（alpha2/sign/codegen.sn）の使う、器の扱い
# 取り決め：器は rax（頭）と r14（尻）。器のスタックは2本で、答えを書き足す方の端が r15、途中の物を置く方の端が sign_spare。
# sign_base は、今の呼び出しの連なりが始まった時の sign_spare で、そこから下は動かさない。rcx と rdx だけは、いつも潰してよい。
# [rax, r14) を、r15 へ続けて写す。
	.globl sign_pour
sign_pour:
	sub r14, rax
	cmp r14, 256
	jae .Lpour_big
	sub r14, 8
	jb .Lpour_rest
.Lpour_words:
	mov rdx, qword ptr [rax]
	mov qword ptr [r15], rdx
	add rax, 8
	add r15, 8
	sub r14, 8
	jae .Lpour_words
.Lpour_rest:
	add r14, 8
	je .Lpour_done
	mov edx, dword ptr [rax]          # 残りは、文字1つ（4 バイト）
	mov dword ptr [r15], edx
	add r15, 4
.Lpour_done:
	ret
.Lpour_big:
	push rdi
	push rsi
	mov rdi, r15
	mov rsi, rax
	mov rcx, r14
	add r15, r14
	rep movsb
	pop rsi
	pop rdi
	ret
# [rax, r14) を、rcx から始まる所へ置いて、そこを r15 にする（もう居れば写さない）。いつも、下へ動かすか、重ならない。
sign_land:
	cmp rax, rcx
	je .Lland_here
	mov r15, rcx
	jmp sign_pour
.Lland_here:
	mov r15, r14
	ret
# 途中の物の側に在るかもしれない答えを、呼び出しが返ってから片付ける。rcx は sign_base。溢れの旗が立っていれば（答えが無ければ）、旗を残したまま端だけ戻す。
# 答えの下に溜まった物が、答えの半分より大きければ詰める。
	.globl sign_shrink
sign_shrink:
	jo .Lshrink_old
	cmp rax, rcx
	jb .Lshrink_old
	cmp rax, qword ptr [rip+sign_spare]
	jae .Lshrink_old
	mov rdx, rax
	sub rdx, rcx
	add rdx, rdx
	mov rsi, r14
	sub rsi, rax
	cmp rdx, rsi
	jb .Lshrink_keep
	push r15
	push rcx
	mov r15, rcx
	call sign_pour
	mov r14, r15
	pop rax
	pop r15
.Lshrink_keep:
	mov qword ptr [rip+sign_spare], r14
	test eax, eax
	ret
.Lshrink_old:
	mov qword ptr [rip+sign_spare], rcx
	ret
# 末尾の輪で溜まった物を片付ける。rdx から、まだ読む器が rcx 組在る（頭, 尻）。sign_base から sign_spare までに在る物だけを、低い方から順に詰める。
# 重なっている物と、隣り合う物は、一緒に動かす。潰すのは rax, rcx, rdx だけ。
	.globl sign_tidy
sign_tidy:
	push rdi
	push rsi
	push r8
	push r9
	push r10
	push r11
	push r14
	push r15
	mov r8, rdx
	shl rcx, 4
	lea r9, [r8+rcx]                  # 組の終わり
	mov r15, qword ptr [rip+sign_base]
	lea r10, [r15-1]                  # ここまでは済んだ（元の番地で）
.Ltidy_next:
	mov rax, qword ptr [rip+sign_spare] # 済んだ所より上で、いちばん低い頭
	mov rdx, r8
.Ltidy_find:
	cmp rdx, r9
	jae .Ltidy_found
	mov rcx, qword ptr [rdx]
	cmp rcx, r10
	jbe .Ltidy_skip
	cmp rcx, rax
	jae .Ltidy_skip
	mov rax, rcx
	mov r14, qword ptr [rdx+8]
.Ltidy_skip:
	add rdx, 16
	jmp .Ltidy_find
.Ltidy_found:
	cmp rax, qword ptr [rip+sign_spare]
	je .Ltidy_done
.Ltidy_grow:
	mov r11, r14
	mov rdx, r8
.Ltidy_touch:
	cmp rdx, r9
	jae .Ltidy_grown
	mov rcx, qword ptr [rdx]
	cmp rcx, rax
	jb .Ltidy_apart
	cmp rcx, r14
	ja .Ltidy_apart
	mov rcx, qword ptr [rdx+8]
	cmp rcx, r14
	cmova r14, rcx
.Ltidy_apart:
	add rdx, 16
	jmp .Ltidy_touch
.Ltidy_grown:
	cmp r11, r14
	jne .Ltidy_grow
	mov r10, r14
	mov rdi, rax
	sub rdi, r15                      # 動かす幅
	mov rdx, r8
.Ltidy_shift:
	cmp rdx, r9
	jae .Ltidy_move
	mov rcx, qword ptr [rdx]
	cmp rcx, rax
	jb .Ltidy_still
	cmp rcx, r14
	ja .Ltidy_still
	sub qword ptr [rdx], rdi
	sub qword ptr [rdx+8], rdi
.Ltidy_still:
	add rdx, 16
	jmp .Ltidy_shift
.Ltidy_move:
	mov rcx, r15
	call sign_land
	jmp .Ltidy_next
.Ltidy_done:
	mov qword ptr [rip+sign_spare], r15
	mov rax, r15                      # 残った物の2倍までは、次も溜めてよい
	sub rax, qword ptr [rip+sign_base]
	add rax, rax
	cmp rax, qword ptr [rip+sign_room]
	jbe .Ltidy_enough
	mov qword ptr [rip+sign_room], rax
.Ltidy_enough:
	pop r15
	pop r14
	pop r11
	pop r10
	pop r9
	pop r8
	pop rsi
	pop rdi
	ret
# 切り出し `xs ' [a ~ b]`。rdi, rsi が器、r8 と r9 が両端の番号。負は後ろから、始まりが外なら無い、終わりは器の端まで。a が b より後ろなら逆順に写す（途中の物の側へ）。
	.globl sign_slice4
sign_slice4:
	mov ecx, 2
	jmp .Lslice
	.globl sign_slice8
sign_slice8:
	mov ecx, 3
.Lslice:
	mov rdx, rsi
	sub rdx, rdi
	sar rdx, cl                       # 要素の数
	test r8, r8
	jns .Lslice_from
	add r8, rdx
.Lslice_from:
	cmp r8, rdx
	jae sign_none
	test r9, r9
	jns .Lslice_to
	add r9, rdx
	jns .Lslice_to
	mov r9d, 0
.Lslice_to:
	cmp r9, rdx
	jl .Lslice_in
	lea r9, [rdx-1]
.Lslice_in:
	cmp r8, r9
	jg .Lslice_back
	mov rax, r8
	shl rax, cl
	add rax, rdi
	lea r14, [r9+1]
	shl r14, cl
	add r14, rdi
	test eax, eax
	ret
.Lslice_back:
	push r15
	mov r15, qword ptr [rip+sign_spare]
	mov rax, r15
	cmp ecx, 2
	jne .Lslice_back8
.Lslice_back4:
	mov edx, dword ptr [rdi+r8*4]
	mov dword ptr [r15], edx
	add r15, 4
	dec r8
	cmp r8, r9
	jge .Lslice_back4
	jmp .Lslice_done
.Lslice_back8:
	mov rdx, qword ptr [rdi+r8*8]
	mov qword ptr [r15], rdx
	add r15, 8
	dec r8
	cmp r8, r9
	jge .Lslice_back8
.Lslice_done:
	mov r14, r15
	mov qword ptr [rip+sign_spare], r15
	pop r15
	test eax, eax
	ret
# 2つの器 [rdi, rsi) と [r8, r9) の中が同じなら、始めの器。違えば無い。
	.globl sign_same
sign_same:
	mov rax, rdi
	mov r14, rsi
	mov rdx, r9
	sub rdx, r8
	mov rcx, rsi
	sub rcx, rdi
	cmp rcx, rdx
	jne sign_none
.Lsame_words:
	cmp rdi, rsi
	jae .Lsame_yes
	mov ecx, dword ptr [rdi]
	cmp ecx, dword ptr [r8]
	jne sign_none
	add rdi, 4
	add r8, 4
	jmp .Lsame_words
.Lsame_yes:
	test eax, eax
	ret
# sign_pair に置いた2つの器の中が同じなら、等しいの旗を立てる。潰すのは rcx と rdx だけ。
	.globl sign_unlike
sign_unlike:
	push rsi
	push rdi
	mov rsi, qword ptr [rip+sign_pair]
	mov rdi, qword ptr [rip+sign_pair+16]
	mov rcx, qword ptr [rip+sign_pair+8]
	mov rdx, qword ptr [rip+sign_pair+24]
	sub rcx, rsi
	sub rdx, rdi
	cmp rcx, rdx
	jne .Lunlike_end
.Lunlike_words:
	mov edx, dword ptr [rsi+rcx-4]
	cmp edx, dword ptr [rdi+rcx-4]
	jne .Lunlike_end
	sub rcx, 4
	jne .Lunlike_words
.Lunlike_end:
	pop rdi
	pop rsi
	ret
# sign_pair に置いた2つの器が、どちらも要素1つで、中が違う時だけ、等しいの旗を下ろす。潰すのは rcx と rdx だけ。
	.globl sign_apart4
sign_apart4:
	mov ecx, 4
	jmp .Lapart
	.globl sign_apart8
sign_apart8:
	mov ecx, 8
.Lapart:
	mov rdx, qword ptr [rip+sign_pair+8]
	sub rdx, qword ptr [rip+sign_pair]
	cmp rdx, rcx
	jne .Lapart_no
	mov rdx, qword ptr [rip+sign_pair+24]
	sub rdx, qword ptr [rip+sign_pair+16]
	cmp rdx, rcx
	je sign_unlike
.Lapart_no:
	cmp ecx, ecx
	ret
sign_none:
	mov eax, 0x7fffffff
	add eax, 1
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
# 文字の番号 rdi を、UTF-8 で書く。
	.globl sign_put_char
sign_put_char:
	lea rsi, [rip+sign_digits+8]
	cmp rdi, 0x80
	jae .Lmulti
	mov byte ptr [rsi], dil
	mov rdi, rsi
	inc rsi
	jmp sign_put_text
.Lmulti:
	mov eax, 0x1f                     # 頭の1バイトに入る分
	mov ecx, 0xc0
	lea rdx, [rsi]
.Ltail:
	mov r8d, edi
	and r8d, 0x3f
	or r8d, 0x80
	dec rdx
	mov byte ptr [rdx], r8b
	shr rdi, 6
	cmp rdi, rax
	jbe .Lhead
	shr eax, 1
	shr ecx, 1
	or ecx, 0x80
	jmp .Ltail
.Lhead:
	or edi, ecx
	dec rdx
	mov byte ptr [rdx], dil
	mov rdi, rdx
	jmp sign_put_text
# 4 バイトずつの文字の並び [rdi, rsi)。
	.globl sign_put_wide
sign_put_wide:
	mov rbx, rdi
	mov r12, rsi
.Lwide:
	cmp rbx, r12
	je .Lcopied
	mov edi, dword ptr [rbx]
	add rbx, 4
	call sign_put_char
	jmp .Lwide
# UInt は `0r`、番地は `0x` を頭に、大文字の 16 進で。
	.globl sign_put_uint
sign_put_uint:
	mov r8d, 114
	jmp .Lhex
	.globl sign_put_addr
sign_put_addr:
	mov r8d, 120
.Lhex:
	lea rsi, [rip+sign_digits+32]
	mov rdx, rsi
.Lnibble:
	mov eax, edi
	and eax, 15
	add eax, 48
	cmp eax, 58
	jb .Lten
	add eax, 7
.Lten:
	dec rdx
	mov byte ptr [rdx], al
	shr rdi, 4
	jne .Lnibble
	mov byte ptr [rdx-1], r8b
	mov byte ptr [rdx-2], 48
	lea rdi, [rdx-2]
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
	test rbx, rbx                     # -0.0 は 0.0 と同じ値
	jne .Lsigned
	mov r8d, 0
.Lsigned:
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
	jne .Lnan
	sub rdi, r8                       # 負なら、前の `-` から
	jmp sign_put_text
.Lnan:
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

# ---- Float の余りと冪（xmm0, xmm1 → xmm0）
# 余りは 0 へ切り捨てる割り算の余りで、いつも正確。
	.globl sign_fmod
sign_fmod:
	movsd qword ptr [rsp-8], xmm0
	movsd qword ptr [rsp-16], xmm1
	fld qword ptr [rsp-16]
	fld qword ptr [rsp-8]
.Lremain:
	fprem
	fnstsw ax
	test ah, 4
	jne .Lremain
	fstp st(1)
	fstp qword ptr [rsp-8]
	movsd xmm0, qword ptr [rsp-8]
	ret
# 冪。答えを2つの Float の和（hi, lo）で持って計算し、終わりに1度だけ丸める。aarch64-linux.s と同じ手順なので、答えも同じ。
# 小さい整数の指数は 2乗していき、ほかは 2^(y log2 x)。負の底の整数でない冪と、0 の負の冪（0 で割る）は NaN を返す。
	.globl sign_pow
sign_pow:
	movq r8, xmm0
	movq r10, xmm1
	movabs r9, 0x7ff0000000000000
	mov r13d, 0                       # 答えの符号
	btr r10, 63
	setc bl                           # 指数が負か
	test r10, r10
	je .Lpow_one
	btr r8, 63
	setc r14b                         # 底が負か
	cmp r8, r9
	ja .Lpow_nan
	cmp r10, r9
	ja .Lpow_nan
	cvttsd2si rcx, xmm1
	cvtsi2sd xmm2, rcx
	ucomisd xmm2, xmm1
	jne .Lpow_real
	mov eax, ecx
	and al, r14b
	and eax, 1
	mov r13, rax
	shl r13, 63
	jmp .Lpow_edge
.Lpow_real:                               # 整数でないか、とても大きい（大きい Float はどれも偶数）
	movabs rcx, 1 << 62
	movabs rax, 0x4340000000000000
	cmp r10, rax
	jae .Lpow_edge
	test r14b, r14b
	je .Lpow_edge
	test r8, r8
	jne .Lpow_nan
.Lpow_edge:
	test r8, r8
	jne .Lpow_some
	test bl, bl
	jne .Lpow_nan
	jmp .Lpow_zero
.Lpow_some:
	movabs rax, 0x3ff0000000000000
	cmp r8, rax
	je .Lpow_one
	seta al
	cmp r8, r9
	je .Lpow_far
	cmp r10, r9
	je .Lpow_far
	mov r12d, 0                       # x = m 2^r12、m は 0.75 以上 1.5 未満
	movabs rax, 0x10000000000000
	cmp r8, rax
	jae .Lpow_normal
	movq xmm0, r8
	mulsd xmm0, qword ptr [rip+.Ltwo54]
	movq r8, xmm0
	mov r12, -54
.Lpow_normal:
	movabs rdx, 0x3fe8000000000000
	mov rax, r8
	sub rax, rdx
	sar rax, 52
	add r12, rax
	shl rax, 52
	sub r8, rax
	mov rax, rcx
	neg rax
	cmovs rax, rcx
	cmp rax, 1024
	ja .Lpow_log
	imul r12, rcx
	movq xmm2, r8
	xorps xmm3, xmm3
	movsd xmm10, qword ptr [rip+.Lone]
	xorps xmm11, xmm11
.Lpow_bits:
	test al, 1
	je .Lpow_square
	movaps xmm0, xmm10
	movaps xmm1, xmm11
	call .Lddmul
	movaps xmm10, xmm0
	movaps xmm11, xmm1
.Lpow_square:
	shr eax, 1
	je .Lpow_all
	movaps xmm0, xmm2
	movaps xmm1, xmm3
	call .Lddmul
	movaps xmm2, xmm0
	movaps xmm3, xmm1
	jmp .Lpow_bits
.Lpow_all:
	movaps xmm0, xmm10
	test bl, bl
	je .Lpow_scale
	movaps xmm2, xmm10
	movaps xmm3, xmm11
	movsd xmm0, qword ptr [rip+.Lone]
	movaps xmm12, xmm0
	divsd xmm0, xmm2
	movaps xmm13, xmm0
	xorps xmm1, xmm1
	call .Lddmul
	subsd xmm12, xmm0
	subsd xmm12, xmm1
	divsd xmm12, xmm10
	movaps xmm0, xmm13
	addsd xmm0, xmm12
	jmp .Lpow_scale
.Lpow_log:                                # log2 m = 2/ln2 (s + s^3/3 + s^5/5 + …)、s = (m-1)/(m+1)
	movaps xmm14, xmm1
	movq xmm10, r8
	movsd xmm4, qword ptr [rip+.Lone]
	movaps xmm2, xmm10
	addsd xmm2, xmm4
	movaps xmm5, xmm2
	subsd xmm5, xmm4
	movaps xmm3, xmm10
	subsd xmm3, xmm5
	subsd xmm10, xmm4
	movaps xmm0, xmm10
	divsd xmm0, xmm2
	movaps xmm11, xmm0
	xorps xmm1, xmm1
	call .Lddmul
	subsd xmm10, xmm0
	subsd xmm10, xmm1
	divsd xmm10, xmm2
	movaps xmm0, xmm11
	addsd xmm0, xmm10
	movaps xmm1, xmm0
	subsd xmm1, xmm11
	subsd xmm10, xmm1
	movaps xmm11, xmm10
	movaps xmm10, xmm0
	movaps xmm1, xmm11
	movaps xmm2, xmm0
	movaps xmm3, xmm1
	call .Lddmul
	movaps xmm2, xmm0
	movaps xmm3, xmm1
	lea rsi, [rip+.Llog_table]
	call .Lhorner
	movaps xmm2, xmm10
	movaps xmm3, xmm11
	call .Lddmul
	movsd xmm2, qword ptr [rip+.Ltwo_over_ln2]
	movsd xmm3, qword ptr [rip+.Ltwo_over_ln2+8]
	call .Lddmul
	cvtsi2sd xmm4, r12
	call .Lddplus
	movaps xmm2, xmm14
	movaps xmm4, xmm0
	mulsd xmm4, xmm2
	movq rax, xmm4
	btr rax, 63
	setnc al
	setc bl
	movabs rcx, 0x4091300000000000    # 1100.0
	movq rdx, xmm4
	btr rdx, 63
	cmp rdx, rcx
	jae .Lpow_side
	xorps xmm3, xmm3
	call .Lddmul
	cvtsd2si r12, xmm0
	cvtsi2sd xmm4, r12
	subsd xmm0, xmm4
	movaps xmm4, xmm0
	movaps xmm0, xmm1
	xorps xmm1, xmm1
	call .Lddplus
	movsd xmm2, qword ptr [rip+.Lln2]
	movsd xmm3, qword ptr [rip+.Lln2+8]
	call .Lddmul
	movaps xmm2, xmm0
	movaps xmm3, xmm1
	lea rsi, [rip+.Lexp_table]
	call .Lhorner
.Lpow_scale:                              # xmm0 2^r12
	movq rax, xmm0
	mov rcx, rax
	shr rcx, 52
	lea r12, [r12+rcx-1023]
	shl rax, 12
	shr rax, 12
	cmp r12, 1024
	jge .Lpow_inf
	cmp r12, -1022
	jl .Lpow_tiny
	add r12, 1023
	shl r12, 52
	or rax, r12
	jmp .Lpow_out
.Lpow_tiny:
	cmp r12, -1100
	jl .Lpow_zero
	add r12, 2023
	shl r12, 52
	or rax, r12
	movq xmm0, rax
	mulsd xmm0, qword ptr [rip+.Ldown]
	movq rax, xmm0
	jmp .Lpow_out
.Lpow_far:                                # 端：al は底が 1 より大きいか、bl は指数が負か
	xor al, bl
	jmp .Lpow_end
.Lpow_side:
.Lpow_end:
	test al, al
	je .Lpow_zero
.Lpow_inf:
	movabs rax, 0x7ff0000000000000
	jmp .Lpow_out
.Lpow_zero:
	mov eax, 0
	jmp .Lpow_out
.Lpow_one:
	movabs rax, 0x3ff0000000000000
.Lpow_out:
	or rax, r13
	movq xmm0, rax
	ret
.Lpow_nan:
	movabs rax, 0x7ff8000000000000
	movq xmm0, rax
	ret
# (xmm0, xmm1) と (xmm2, xmm3) の積を (xmm0, xmm1) に。積の誤差は、仮数を半分ずつに割って正確に取る。
.Lddmul:
	movsd xmm8, qword ptr [rip+.Lsplit]
	movaps xmm4, xmm0
	mulsd xmm4, xmm8
	movaps xmm5, xmm4
	subsd xmm5, xmm0
	subsd xmm4, xmm5
	movaps xmm5, xmm0
	subsd xmm5, xmm4
	mulsd xmm8, xmm2
	movaps xmm7, xmm8
	subsd xmm7, xmm2
	movaps xmm6, xmm8
	subsd xmm6, xmm7
	movaps xmm7, xmm2
	subsd xmm7, xmm6
	movaps xmm8, xmm0
	mulsd xmm8, xmm2
	movaps xmm9, xmm4
	mulsd xmm9, xmm6
	subsd xmm9, xmm8
	mulsd xmm4, xmm7
	addsd xmm9, xmm4
	mulsd xmm6, xmm5
	addsd xmm9, xmm6
	mulsd xmm5, xmm7
	addsd xmm9, xmm5
	mulsd xmm0, xmm3
	mulsd xmm1, xmm2
	addsd xmm0, xmm1
	addsd xmm9, xmm0
	movaps xmm0, xmm8
	addsd xmm0, xmm9
	movaps xmm1, xmm0
	subsd xmm1, xmm8
	subsd xmm9, xmm1
	movaps xmm1, xmm9
	ret
# xmm4 + (xmm0, xmm1) を (xmm0, xmm1) に。
.Lddplus:
	movaps xmm5, xmm4
	addsd xmm5, xmm0
	movaps xmm6, xmm5
	subsd xmm6, xmm4
	movaps xmm7, xmm5
	subsd xmm7, xmm6
	subsd xmm4, xmm7
	subsd xmm0, xmm6
	addsd xmm4, xmm0
	addsd xmm4, xmm1
	movaps xmm0, xmm5
	addsd xmm0, xmm4
	movaps xmm6, xmm0
	subsd xmm6, xmm5
	movaps xmm1, xmm4
	subsd xmm1, xmm6
	ret
# rsi の表（高い次数から 21 個）の多項式の、(xmm2, xmm3) での値。
.Lhorner:
	mov ecx, 20
	movsd xmm0, qword ptr [rsi]
	movsd xmm1, qword ptr [rsi+8]
.Lterm:
	add rsi, 16
	call .Lddmul
	movsd xmm4, qword ptr [rsi]
	movaps xmm5, xmm4
	addsd xmm5, xmm0
	movaps xmm6, xmm5
	subsd xmm6, xmm4
	subsd xmm0, xmm6
	addsd xmm1, qword ptr [rsi+8]
	addsd xmm1, xmm0
	movaps xmm0, xmm5
	addsd xmm0, xmm1
	movaps xmm6, xmm0
	subsd xmm6, xmm5
	subsd xmm1, xmm6
	dec ecx
	jne .Lterm
	ret

	.section .rodata
	.p2align 3
.Lone:
	.double 1.0
.Lsplit:
	.double 134217729.0
.Ltwo54:
	.double 18014398509481984.0
.Ldown:
	.quad 0x0170000000000000
# log2 と 2^x の多項式の係数（1/(2k+1) と 1/k!、k は 20 から 0）と、2/ln2 と ln2。それぞれ2つの Float の和。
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
	.quad sign_fault, 0x4C000004, sign_restore, 0   # SIGINFO | ONSTACK | NODEFER | RESTORER

	.data
	.p2align 3
	.globl sign_room                   # sign_base から上に、これより溜まったら片付ける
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
sign_limbs:
	.zero 144
sign_low:
	.zero 8
sign_high:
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
sign_end:
	.zero 8
sign_kept:
	.zero 8
sign_last:
	.zero 8
