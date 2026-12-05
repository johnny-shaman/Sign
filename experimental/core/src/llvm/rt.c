/* Runtime shim for the LLVM stage: printing on the
 * UART (16550 at 0x10000000), the same answers the
 * other compiled stages print — a present value as
 * signed decimal, a void one as !_ — each followed
 * by a newline. The emitted IR declares
 * sign_print_result and calls it once per value
 * definition from its entry. */
static volatile unsigned char *const UART = (unsigned char *)0x10000000;

static void uart_putc(char c) { *UART = (unsigned char)c; }

void sign_print_i64(long long v) {
  char buf[24];
  int i = (int)sizeof(buf);
  unsigned long long u;
  if (v < 0) {
    uart_putc('-');
    u = (unsigned long long)(-(v + 1)) + 1;
  } else {
    u = (unsigned long long)v;
  }
  if (u == 0) buf[--i] = '0';
  while (u != 0) {
    buf[--i] = (char)('0' + (int)(u % 10));
    u /= 10;
  }
  while (i < (int)sizeof(buf)) uart_putc(buf[i++]);
  uart_putc('\n');
}

void sign_print_result(long long v, int present) {
  if (!present) {
    uart_putc('!');
    uart_putc('_');
    uart_putc('\n');
    return;
  }
  sign_print_i64(v);
}
