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
# 構造体の欄へ書く器 [rax, r14) を、行が終わっても残る所へ写す。答えは rax, r14。
	.globl sign_hold
sign_hold:
	push r15
	mov r15, qword ptr [rip+sign_kept]
	add r15, 7
	and r15, -8
	push r15
	call sign_pour
	mov qword ptr [rip+sign_kept], r15
	mov r14, r15
	pop rax
	pop r15
	ret
# 並びの要素になる器 [rax, r14) を、番地の組にして r15 へ書き足す。動きうる所（器のスタック2本の、今の行の分）に在る物は、先に要素の積み場へ写す。
	.globl sign_perch
sign_perch:
	cmp rax, qword ptr [rip+sign_row_top]
	jb .Lperch_here
	cmp rax, qword ptr [rip+sign_high]
	jb .Lperch_copy
	cmp rax, qword ptr [rip+sign_under]
	jb .Lperch_here
.Lperch_copy:
	push r15
	mov r15, qword ptr [rip+sign_arena]
	add r15, 7
	and r15, -8
	push r15
	call sign_pour
	mov qword ptr [rip+sign_arena], r15
	mov r14, r15
	pop rax
	pop r15
.Lperch_here:
	mov qword ptr [r15], rax
	mov qword ptr [r15+8], r14
	add r15, 16
	ret
# 番地の組の並び [rax, r14) の中の器を、順に r15 へ写す（1段下ろす）。
	.globl sign_pour_rows
sign_pour_rows:
	cmp rax, r14
	je .Lpour_done
	push r14
	push rax
	mov r14, qword ptr [rax+8]
	mov rax, qword ptr [rax]
	call sign_pour
	pop rax
	pop r14
	add rax, 16
	jmp sign_pour_rows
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
	jmp .Lslice
	.globl sign_slice16
sign_slice16:
	mov ecx, 4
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
	cmp ecx, 3
	je .Lslice_back8
	ja .Lslice_back16
.Lslice_back4:
	mov edx, dword ptr [rdi+r8*4]
	mov dword ptr [r15], edx
	add r15, 4
	dec r8
	cmp r8, r9
	jge .Lslice_back4
	jmp .Lslice_done
.Lslice_back16:
	mov rcx, r8
	shl rcx, 4
	mov rdx, qword ptr [rdi+rcx]
	mov qword ptr [r15], rdx
	mov rdx, qword ptr [rdi+rcx+8]
	mov qword ptr [r15+8], rdx
	add r15, 16
	dec r8
	cmp r8, r9
	jge .Lslice_back16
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
	test rcx, rcx                     # どちらも空（構造体の、無い欄）なら、同じ
	je .Lunlike_end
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
# sign_pair に置いた2つの、番地の組の並びの中が同じなら、等しいの旗を立てる。ecx は組の階の数（並びの並びなら 1）、edx は、底が浮動小数点なら 1。潰すのは rcx と rdx と xmm0 だけ。
	.globl sign_unlike_rows
sign_unlike_rows:
	push r8
	push r9
	push r10
	push r11
	push rsi
	push rdi
	mov rsi, qword ptr [rip+sign_pair]
	mov r8, qword ptr [rip+sign_pair+8]
	mov rdi, qword ptr [rip+sign_pair+16]
	mov r9, qword ptr [rip+sign_pair+24]
	call .Lrows_same
	pop rdi
	pop rsi
	pop r11
	pop r10
	pop r9
	pop r8
	ret
# [rsi, r8) と [rdi, r9)
.Lrows_same:
	mov r10, r8
	sub r10, rsi
	mov r11, r9
	sub r11, rdi
	cmp r10, r11
	jne .Lrows_ret
	test ecx, ecx
	je .Lrows_flat
.Lrows_next:
	cmp rsi, r8
	je .Lrows_ret
	push rsi
	push r8
	push rdi
	push r9
	push rcx
	mov r8, qword ptr [rsi+8]
	mov rsi, qword ptr [rsi]
	mov r9, qword ptr [rdi+8]
	mov rdi, qword ptr [rdi]
	dec ecx
	call .Lrows_same
	pop rcx
	pop r9
	pop rdi
	pop r8
	pop rsi
	jne .Lrows_ret
	add rsi, 16
	add rdi, 16
	jmp .Lrows_next
.Lrows_flat:
	test edx, edx
	jne .Lrows_reals
.Lrows_words:
	cmp rsi, r8
	je .Lrows_ret
	mov r10d, dword ptr [rsi]
	cmp r10d, dword ptr [rdi]
	jne .Lrows_ret
	add rsi, 4
	add rdi, 4
	jmp .Lrows_words
.Lrows_reals:
	cmp rsi, r8
	je .Lrows_ret
	movsd xmm0, qword ptr [rsi]
	ucomisd xmm0, qword ptr [rdi]
	jne .Lrows_ret
	jp .Lrows_nan
	add rsi, 8
	add rdi, 8
	jmp .Lrows_reals
.Lrows_nan:
	test rsp, rsp
.Lrows_ret:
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
# 浮動小数点の並びの、同じ3つ（0 と -0 は同じで、NaN は何とも同じでない）。xmm0 も潰す。
	.globl sign_same_real
sign_same_real:
	mov rax, rdi
	mov r14, rsi
	mov rdx, r9
	sub rdx, r8
	mov rcx, rsi
	sub rcx, rdi
	cmp rcx, rdx
	jne sign_none
.Lsame_reals:
	cmp rdi, rsi
	jae .Lsame_yes
	movsd xmm0, qword ptr [rdi]
	ucomisd xmm0, qword ptr [r8]
	jne sign_none
	jp sign_none
	add rdi, 8
	add r8, 8
	jmp .Lsame_reals
	.globl sign_unlike_real
sign_unlike_real:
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
	test rcx, rcx
	je .Lunlike_end
.Lunlike_reals:
	movsd xmm0, qword ptr [rsi+rcx-8]
	ucomisd xmm0, qword ptr [rdi+rcx-8]
	jne .Lunlike_end
	jp .Lunlike_nan
	sub rcx, 8
	jne .Lunlike_reals
	jmp .Lunlike_end
.Lunlike_nan:
	test rsp, rsp
	jmp .Lunlike_end
	.globl sign_apart_real
sign_apart_real:
	mov rcx, qword ptr [rip+sign_pair+8]
	sub rcx, qword ptr [rip+sign_pair]
	mov rdx, qword ptr [rip+sign_pair+24]
	sub rdx, qword ptr [rip+sign_pair+16]
	or rcx, rdx
	cmp rcx, 8
	je sign_unlike_real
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

# 浮動小数点の数は、元の数に戻る十進のうち、いちばん短い物（いくつもあれば、いちばん近い物）。字面は JavaScript の String と同じ。
# 桁を出すのは Schubfach：隣の数との真ん中までの間を、10 の冪（128 bit に切り上げた sign_tens）を1度掛けるだけで調べる。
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
	movq xmm0, rbx                    # 整数は、そのまま
	cvttsd2si r12, xmm0
	cvtsi2sd xmm1, r12
	ucomisd xmm0, xmm1
	jne .Lshortest
	mov rcx, r12
	shr rcx, 53
	jne .Lshortest
	test r12, r12                     # -0 は 0 と同じ値
	cmove r8, r12
	mov rax, r12
	mov r9d, 1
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
# 仮数 r10、指数 r9（値は r10 * 2^r9）。r13 は、下の隣だけが近い（2 の冪の）時に 1。
.Lshortest:
	movabs r10, 0xfffffffffffff
	and r10, rbx
	mov r13d, 0
	mov r9d, -1074
	test eax, eax
	je .Lscaled
	lea r9d, [rax-1075]
	test r10, r10
	jne .Lhidden
	cmp eax, 1
	seta r13b
.Lhidden:
	bts r10, 52
.Lscaled:
	imul eax, r9d, 1262611            # k = floor(log10 …)
	imul edx, r13d, 524031
	sub eax, edx
	sar eax, 22
	push rax
	neg eax
	lea r11, [rip+sign_tens]
	movsxd rdx, eax
	add rdx, 292
	shl rdx, 4
	add r11, rdx
	imul ecx, eax, 1741647
	sar ecx, 19
	lea ecx, [rcx+r9+1]
	lea rdi, [r10*4]
	call .Lscale
	mov r12, rax                      # 値
	lea rdi, [r10*4-2]
	add rdi, r13
	call .Lscale
	mov r9, rax                       # 下の真ん中
	lea rdi, [r10*4+2]
	call .Lscale
	mov rbx, rax                      # 上の真ん中
	and r10d, 1                       # 仮数が奇数なら、真ん中は自分に戻らない
	add r9, r10
	sub rbx, r10
	pop r11
	movsxd r11, r11d                  # k
	mov rdi, r12
	shr rdi, 2
	cmp rdi, 10
	jb .Lfine
	mov rax, rdi                      # 1桁短くできるか
	mov ecx, 10
	mov edx, 0
	div rcx
	lea rcx, [rax+rax*4]
	shl rcx, 3
	cmp r9, rcx
	setbe dl
	add rcx, 40
	cmp rcx, rbx
	setbe cl
	cmp cl, dl
	je .Lfine
	movzx ecx, cl
	add rax, rcx
	inc r11
	jmp .Lstrip
.Lfine:
	lea rcx, [rdi*4]
	mov rax, rdi
	cmp r9, rcx
	setbe dl
	lea rsi, [rcx+4]
	cmp rsi, rbx
	setbe sil
	cmp sil, dl
	je .Lnearest
	movzx esi, sil
	add rax, rsi
	jmp .Lstrip
.Lnearest:
	lea rcx, [rcx+2]
	cmp r12, rcx
	jb .Lstrip
	ja .Lupper
	test al, 1
	je .Lstrip
.Lupper:
	inc rax
.Lstrip:                                # 終わりの 0 を落とす
	mov ecx, 10
.Lzeros:
	mov rdi, rax
	mov edx, 0
	div rcx
	inc r11
	test rdx, rdx
	je .Lzeros
	dec r11
	mov rax, rdi
# 桁を後ろから置く。r10 は頭、r9 は桁の数、r11 は小数点までの桁の数。
	lea r10, [rip+sign_digits+32]
	mov r9d, 0
.Lplace:
	mov edx, 0
	div rcx
	add dl, 48
	dec r10
	mov byte ptr [r10], dl
	inc r9
	test rax, rax
	jne .Lplace
	add r11, r9
	lea rdi, [rip+sign_number]
	mov rsi, r10
	test r8, r8
	je .Lpositive
	mov byte ptr [rdi], 45
	inc rdi
.Lpositive:
	cmp r11, 21
	jg .Lpowered
	cmp r11, -5
	jl .Lpowered
	test r11, r11
	jle .Lf_small
	cmp r9, r11
	jle .Lround
	mov rcx, r11
	rep movsb
	mov byte ptr [rdi], 46
	inc rdi
	mov rcx, r9
	sub rcx, r11
	rep movsb
	jmp .Lnumber
.Lround:
	mov rcx, r9
	rep movsb
	mov rcx, r11
	sub rcx, r9
	mov eax, 48
	rep stosb
	jmp .Lnumber
.Lf_small:
	mov word ptr [rdi], 0x2e30
	add rdi, 2
	mov rcx, r11
	neg rcx
	mov eax, 48
	rep stosb
	mov rcx, r9
	rep movsb
	jmp .Lnumber
.Lpowered:                              # d.ddde±n
	movsb
	cmp r9, 1
	je .Lmark
	mov byte ptr [rdi], 46
	inc rdi
	lea rcx, [r9-1]
	rep movsb
.Lmark:
	mov byte ptr [rdi], 101
	mov byte ptr [rdi+1], 43
	dec r11
	jns .Lexponent
	mov byte ptr [rdi+1], 45
	neg r11
.Lexponent:
	add rdi, 2
	mov rax, r11
	lea rsi, [rip+sign_digits+32]
	mov r9, rsi
	mov ecx, 10
.Lplace2:
	mov edx, 0
	div rcx
	add dl, 48
	dec rsi
	mov byte ptr [rsi], dl
	test rax, rax
	jne .Lplace2
	mov rcx, r9
	sub rcx, rsi
	rep movsb
.Lnumber:
	mov rsi, rdi
	lea rdi, [rip+sign_number]
	jmp sign_put_text
# (rdi << cl) に 10 の冪 [r11] を掛けた上の桁。落ちた所に何か在れば、終わりの桁を立てる。
.Lscale:
	shl rdi, cl
	mov rax, qword ptr [r11+8]
	mul rdi
	mov rsi, rdx
	mov rax, qword ptr [r11]
	mul rdi
	add rax, rsi
	adc rdx, 0
	cmp rax, 1
	mov eax, 0
	seta al
	or rax, rdx
	ret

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
	cvttsd2si rax, xmm0               # どちらも整数なら、整数の割り算で
	cvttsd2si rcx, xmm1
	cvtsi2sd xmm2, rax
	cvtsi2sd xmm3, rcx
	ucomisd xmm2, xmm0
	jne .Lfmod
	jp .Lfmod
	ucomisd xmm3, xmm1
	jne .Lfmod
	jp .Lfmod
	test rcx, rcx
	je .Lfmod
	mov rdx, rax
	or rdx, rcx
	shr rdx, 32
	jne .Llong
	div ecx                           # 32 bit に収まるなら、短い割り算
	cvtsi2sd xmm0, rdx
	ret
.Llong:
	mov rdx, rax
	neg rdx
	jo .Lfmod
	cqo
	idiv rcx
	cvtsi2sd xmm0, rdx
	ret
.Lfmod:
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
	.p2align 4
# 10^-292 〜 10^324。上の 128 bit（切り上げ）を、上の語から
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
# 四捨五入に使う、符号の桁と、0.5 の1つ手前（どちらも16バイト）
	.globl sign_signs
sign_signs:
	.quad 0x8000000000000000, 0
	.globl sign_halves
sign_halves:
	.quad 0x3fdfffffffffffff, 0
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
sign_number:
	.zero 32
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
