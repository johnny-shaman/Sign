/* Runtime shim for the LLVM stage: printing on the
 * UART (16550 at 0x10000000), the same answers the
 * other compiled stages print — a present value as
 * signed decimal, a void one as !_ — each followed
 * by a newline. The emitted IR declares
 * sign_print_result and calls it once per value
 * definition from its entry. The heap area the IR
 * declares (sign_heap_area, 256 MiB) is reserved
 * by link.ld, outside the .bss this file's startup
 * hand-zeroes. */
static volatile unsigned char *const UART = (unsigned char *)0x10000000;

static void uart_putc(char c) { *UART = (unsigned char)c; }

static void print_i64_digits(long long v) {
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
}

void sign_print_i64(long long v) {
  print_i64_digits(v);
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

/* Sequence printing: the value stage's format (its
 * printValue) — a sequence's elements space-joined,
 * an element that is itself a sequence bracketed.
 * The emitter hands the walker a shape descriptor
 * for the definition's record: `n` a scalar, `S`
 * over one element descriptor a homogeneous
 * sequence, `E<count>:` over the concatenated
 * element descriptors an exact one. A record is
 * [length, elements...] of long longs; an element
 * whose descriptor is a sequence is itself a
 * record pointer carried in the slot. */
static const char *desc_skip(const char *d) {
  if (*d == 'n') return d + 1;
  if (*d == 'S') return desc_skip(d + 1);
  /* 'E': skip the count, the colon, and that many
   * element descriptors. */
  d++;
  long n = 0;
  while (*d >= '0' && *d <= '9') {
    n = n * 10 + (*d - '0');
    d++;
  }
  d++;
  while (n-- > 0) d = desc_skip(d);
  return d;
}

static void print_elem(long long v, const char *d);

static void print_seq_body(const long long *rec, const char *d) {
  long len = (long)rec[0];
  long i;
  if (*d == 'S') {
    const char *ed = d + 1;
    for (i = 0; i < len; i++) {
      if (i) uart_putc(' ');
      print_elem(rec[1 + i], ed);
    }
    return;
  }
  /* 'E' */
  const char *p = d + 1;
  long n = 0;
  while (*p >= '0' && *p <= '9') {
    n = n * 10 + (*p - '0');
    p++;
  }
  p++;
  for (i = 0; i < len && i < n; i++) {
    if (i) uart_putc(' ');
    print_elem(rec[1 + i], p);
    p = desc_skip(p);
  }
}

static void print_elem(long long v, const char *d) {
  if (*d == 'n') {
    print_i64_digits(v);
    return;
  }
  uart_putc('[');
  print_seq_body((const long long *)v, d);
  uart_putc(']');
}

void sign_print_seq(long long v, int present, const char *desc) {
  if (!present) {
    uart_putc('!');
    uart_putc('_');
    uart_putc('\n');
    return;
  }
  print_seq_body((const long long *)v, desc);
  uart_putc('\n');
}
