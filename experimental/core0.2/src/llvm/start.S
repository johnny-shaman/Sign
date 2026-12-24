/* Minimal startup for the LLVM stage: the stack
 * the stage's memory map uses (growing down from
 * the top of the 4 GiB of RAM at 0x80000000, as in
 * src/riscv.ts's map — the harness runs QEMU with
 * -m 4096), a zeroed .bss, main, then the harness's
 * ending: the pass code 0x5555 written to the test
 * finisher at 0x100000, which makes QEMU exit. */
	.section .text.start
	.globl _start
_start:
	/* Enable the FPU (mstatus.FS = Initial) and
	 * clear fcsr: double-double Float arithmetic
	 * (2026-12-15) runs on the D extension. */
	li t0, 0x2000
	csrs mstatus, t0
	csrwi fcsr, 0
	li sp, 0x180000000
	la t0, __bss_start
	la t1, __bss_end
1:	bge t0, t1, 2f
	sd zero, 0(t0)
	addi t0, t0, 8
	j 1b
2:	call main
	li t0, 0x100000
	li t1, 0x5555
	sw t1, 0(t0)
3:	j 3b
