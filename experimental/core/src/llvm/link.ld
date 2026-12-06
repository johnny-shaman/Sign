/* The stage's ELF shape: entry is the first code
 * byte at RAM's base, 0x80000000. One placement is
 * load-bearing: .eh_frame is placed explicitly
 * AFTER .bss. LLVM emits .eh_frame for the IR
 * functions, and lld's orphan placement otherwise
 * puts it at the RAM base ahead of .text.start —
 * and QEMU's -bios none boot jumps to the load
 * base, so the machine would start executing
 * unwind tables and hang with no output. */
ENTRY(_start)
SECTIONS {
  . = 0x80000000;
  .text : { *(.text.start) *(.text*) }
  .rodata : { *(.rodata*) }
  .data : { *(.data*) }
  .bss : {
    __bss_start = .;
    *(.bss*) *(COMMON)
    __bss_end = .;
  }
  .eh_frame : { *(.eh_frame*) }
}
