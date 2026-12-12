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
/* The heap area the emitted IR declares
 * (sign_heap_area, 256 MiB): a plain .bss array —
 * the kernel zeroes it, and a record's slots are
 * read only after the construction that wrote
 * them. (A 16 GiB .bss area segfaults the x64
 * tests — relocation/addressing — so the growable
 * heap lives in rt-x64-harness.c's mmap instead.) */
__attribute__((aligned(16))) unsigned char sign_heap_area[268435456];

/* Input cells / byte channel for harness use: three
 * i64 cells (pkgs/src/stText in the compiler
 * convention) and a raw byte writer on stdout. */
static long long sign_input_cell_values[3];
long long sign_input_cell(int i) { return sign_input_cell_values[i]; }
void sign_set_input_cell(int i, long long v) { sign_input_cell_values[i] = v; }

static long sys_write(int fd, const char *buf, unsigned long len) {
  long ret;
  __asm__ volatile("syscall"
                   : "=a"(ret)
                   : "a"(1L), "D"((long)fd), "S"(buf), "d"(len)
                   : "rcx", "r11", "memory");
  return ret;
}

static void out_putc(char c) { sys_write(1, &c, 1); }
void sign_write_bytes(const unsigned char *buf, unsigned long len) {
  while (len) {
    long n = sys_write(1, (const char *)buf, len);
    if (n <= 0) return;
    buf += n; len -= (unsigned long)n;
  }
}

static void print_i64_digits(long long v) {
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
}

void sign_print_i64(long long v) {
  print_i64_digits(v);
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

/* Sequence printing: the value stage's format (its
 * printValue) — a sequence's elements space-joined,
 * an element that is itself a sequence bracketed.
 * The emitter hands the walker a shape descriptor
 * for the definition's record: `n` a scalar, `c` a
 * char, `t` a string, `x` a text (a string's
 * slice), `S` over one element descriptor a
 * homogeneous sequence, `E<count>:` over the
 * concatenated element descriptors an exact one.
 * A record is [length, elements...] of long longs;
 * an element whose descriptor is a sequence is
 * itself a record pointer carried in the slot. */
static const char *desc_skip(const char *d) {
  if (*d == 'n' || *d == 'c' || *d == 't' || *d == 'x') return d + 1;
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
      if (i) out_putc(' ');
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
    if (i) out_putc(' ');
    print_elem(rec[1 + i], p);
    p = desc_skip(p);
  }
}

/* Char printing (piece 6): a char is the backslash
 * and the character itself, UTF-8 encoded — the
 * value stage's printValue spelling (a `\` and
 * String.fromCodePoint of the code). A string
 * prints backquoted at every length; a text (a
 * string's slice) prints backquoted except at
 * length 1, where it is the char itself. */
static void print_code(long long code) {
  unsigned long long u = (unsigned long long)code;
  if (u < 0x80) {
    out_putc((char)u);
  } else if (u < 0x800) {
    out_putc((char)(0xc0 | (u >> 6)));
    out_putc((char)(0x80 | (u & 0x3f)));
  } else if (u < 0x10000) {
    out_putc((char)(0xe0 | (u >> 12)));
    out_putc((char)(0x80 | ((u >> 6) & 0x3f)));
    out_putc((char)(0x80 | (u & 0x3f)));
  } else {
    out_putc((char)(0xf0 | (u >> 18)));
    out_putc((char)(0x80 | ((u >> 12) & 0x3f)));
    out_putc((char)(0x80 | ((u >> 6) & 0x3f)));
    out_putc((char)(0x80 | (u & 0x3f)));
  }
}

static void print_char(long long v) {
  out_putc('\\');
  print_code(v);
}

void sign_print_char(long long v, int present) {
  if (!present) {
    out_putc('!');
    out_putc('_');
    out_putc('\n');
    return;
  }
  print_char(v);
  out_putc('\n');
}

static void print_string_body(const long long *rec) {
  long len = (long)rec[0];
  long i;
  out_putc('`');
  for (i = 0; i < len; i++) print_code(rec[1 + i]);
  out_putc('`');
}

static void print_text_body(const long long *rec) {
  if ((long)rec[0] == 1) {
    print_char(rec[1]);
    return;
  }
  print_string_body(rec);
}

static void print_elem(long long v, const char *d) {
  if (*d == 'n') {
    print_i64_digits(v);
    return;
  }
  if (*d == 'c') {
    print_char(v);
    return;
  }
  if (*d == 't') {
    print_string_body((const long long *)v);
    return;
  }
  if (*d == 'x') {
    print_text_body((const long long *)v);
    return;
  }
  out_putc('[');
  print_seq_body((const long long *)v, d);
  out_putc(']');
}

void sign_print_seq(long long v, int present, const char *desc) {
  if (!present) {
    out_putc('!');
    out_putc('_');
    out_putc('\n');
    return;
  }
  if (*desc == 't') {
    print_string_body((const long long *)v);
  } else if (*desc == 'x') {
    print_text_body((const long long *)v);
  } else {
    print_seq_body((const long long *)v, desc);
  }
  out_putc('\n');
}
