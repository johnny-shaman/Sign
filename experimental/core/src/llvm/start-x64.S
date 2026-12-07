/* Minimal startup for the LLVM stage on x86-64
 * Linux: the kernel enters with a valid stack and
 * a zeroed .bss (the loader's doing, where the
 * bare-metal riscv64 boot zeroes it by hand), so
 * this only aligns the stack, calls main — the
 * emitted IR's entry — and leaves through the
 * exit syscall with code 0. */
	.text
	.globl _start
_start:
	xor %ebp, %ebp
	and $-16, %rsp
	call main
	mov $60, %rax
	xor %edi, %edi
	syscall

	.section .note.GNU-stack,"",@progbits
