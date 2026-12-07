/* Runtime shim for the LLVM stage on x86-64
 * Linux: printing on stdout (fd 1) through the
 * write syscall, the same answers the other
 * compiled stages print — a present value as
 * signed decimal, a void one as !_ — each followed
 * by a newline. The emitted IR declares
 * sign_print_result and calls it once per value
 * definition from its entry. Freestanding like the
 * riscv64 assets (rt.c): no libc — start-x64.S is
 * the entry and this file's only system interface
 * is the syscall instruction. */
static long sys_write(int fd, const char *buf, unsigned long len) {
  long ret;
  __asm__ volatile("syscall"
                   : "=a"(ret)
                   : "a"(1L), "D"((long)fd), "S"(buf), "d"(len)
                   : "rcx", "r11", "memory");
  return ret;
}

static void out_putc(char c) { sys_write(1, &c, 1); }

void sign_print_i64(long long v) {
  char buf[24];
  int i = (int)sizeof(buf);
  unsigned long long u;
  if (v < 0) {
    out_putc('-');
    u = (unsigned long long)(-(v + 1)) + 1;
  } else {
    u = (unsigned long long)v;
  }
  if (u == 0) buf[--i] = '0';
  while (u != 0) {
    buf[--i] = (char)('0' + (int)(u % 10));
    u /= 10;
  }
  while (i < (int)sizeof(buf)) out_putc(buf[i++]);
  out_putc('\n');
}

void sign_print_result(long long v, int present) {
  if (!present) {
    out_putc('!');
    out_putc('_');
    out_putc('\n');
    return;
  }
  sign_print_i64(v);
}
