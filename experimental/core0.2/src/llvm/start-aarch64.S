/* Minimal startup for the LLVM stage on AArch64
 * Linux: the kernel enters with a valid stack and
 * a zeroed .bss (the loader's doing, where the
 * bare-metal riscv64 boot zeroes it by hand), so
 * this only calls main — the emitted IR's entry —
 * and leaves through the exit syscall (93) with
 * code 0. The stack arrives 16-byte aligned, as
 * the AAPCS requires at a public interface. */
	.text
	.globl _start
_start:
	bl main
	mov x8, 93
	mov x0, 0
	svc 0

	.section .note.GNU-stack,"",@progbits
