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
  if (*d == 'n' || *d == 'c' || *d == 'f' || *d == 't' || *d == 'x') return d + 1;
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
static void print_float_box(long long v);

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
  if (*d == 'f') {
    print_float_box(v);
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

/* Float printing (double-double piece): a box
 * record [2, hi bits, lo bits] prints as a float
 * always visibly a float (4.0, not 4 — the value
 * stage's printFloat posture), 17 significant
 * digits from the pair, fixed notation in
 * [1e-6, 1e21) and scientific outside, as JS
 * String spells an f64. The digit walk is DD
 * arithmetic in this file (Dekker products, no
 * FMA libcall on any baseline). */
typedef struct { double hi; double lo; } sign_dd;
static sign_dd dd_quick(double a, double b) {
  sign_dd r; r.hi = a + b; double d = r.hi - a; r.lo = b - d; return r;
}
static sign_dd dd_two_sum(double a, double b) {
  sign_dd r; r.hi = a + b; double bb = r.hi - a;
  r.lo = (a - (r.hi - bb)) + (b - bb); return r;
}
static sign_dd dd_add(sign_dd a, sign_dd b) {
  sign_dd s = dd_two_sum(a.hi, b.hi);
  return dd_quick(s.hi, (a.lo + b.lo) + s.lo);
}
static sign_dd dd_mul_scalar(sign_dd a, double s) {
  double p = a.hi * s;
  double t = a.hi * 134217729.0;
  double a_big = t - (t - a.hi);
  double a_small = a.hi - a_big;
  double u = s * 134217729.0;
  double s_big = u - (u - s);
  double s_small = s - s_big;
  double err = ((a_big * s_big - p) + a_big * s_small + a_small * s_big) + a_small * s_small;
  return dd_quick(p, err + a.lo * s);
}
static sign_dd dd_div_scalar(sign_dd a, double s) {
  double q1 = a.hi / s;
  sign_dd prod = dd_mul_scalar((sign_dd){q1, 0.0}, s);
  sign_dd rem = dd_add(a, (sign_dd){-prod.hi, -prod.lo});
  double q2 = rem.hi / s;
  return dd_quick(q1, q2);
}
static void print_dd(double hi, double lo) {
  if (hi == 0.0) { hi = lo; lo = 0.0; }
  if (hi == 0.0) { out_putc('0'); out_putc('.'); out_putc('0'); return; }
  if (hi < 0.0) { out_putc('-'); hi = -hi; lo = -lo; }
  sign_dd v = {hi, lo};
  union { double d; unsigned long long u; } bits;
  bits.d = hi;
  long bexp = (long)((bits.u >> 52) & 0x7ff);
  long e10 = bexp == 0 ? -324 : (long)(((bexp - 1023) * 30103) / 100000);
  static const double pow10tab[9] = {1e1, 1e2, 1e4, 1e8, 1e16, 1e32, 1e64, 1e128, 1e256};
  long scale = e10;
  int k;
  if (scale > 0) {
    for (k = 0; k < 9; k++) if (scale & (1L << k)) v = dd_div_scalar(v, pow10tab[k]);
  } else if (scale < 0) {
    scale = -scale;
    for (k = 0; k < 9; k++) if (scale & (1L << k)) v = dd_mul_scalar(v, pow10tab[k]);
  }
  while (v.hi >= 10.0) { v = dd_div_scalar(v, 10.0); e10++; }
  while (v.hi < 1.0) { v = dd_mul_scalar(v, 10.0); e10--; }
  int digits[18];
  int i;
  for (i = 0; i < 18; i++) {
    int d = (int)v.hi;
    if (d > 9) d = 9;
    if (d < 0) d = 0;
    digits[i] = d;
    sign_dd rest = dd_add(v, (sign_dd){-(double)d, 0.0});
    v = dd_mul_scalar(rest, 10.0);
  }
  int nd = 17;
  if (digits[17] >= 5) {
    i = 16;
    while (i >= 0 && digits[i] == 9) { digits[i] = 0; i--; }
    if (i < 0) { digits[0] = 1; e10++; }
    else digits[i]++;
  }
  while (nd > 1 && digits[nd - 1] == 0) nd--;
  if (e10 >= -6 && e10 < 21) {
    if (e10 >= 0) {
      for (i = 0; i <= e10; i++) out_putc((char)('0' + (i < nd ? digits[i] : 0)));
      out_putc('.');
      if (nd > e10 + 1) {
        for (i = (int)e10 + 1; i < nd; i++) out_putc((char)('0' + digits[i]));
      } else out_putc('0');
    } else {
      out_putc('0'); out_putc('.');
      for (i = 0; i < -e10 - 1; i++) out_putc('0');
      for (i = 0; i < nd; i++) out_putc((char)('0' + digits[i]));
    }
  } else {
    out_putc((char)('0' + digits[0]));
    if (nd > 1) {
      out_putc('.');
      for (i = 1; i < nd; i++) out_putc((char)('0' + digits[i]));
    }
    out_putc('e');
    if (e10 >= 0) out_putc('+');
    print_i64_digits(e10);
  }
}
static void print_float_box(long long v) {
  const long long *rec = (const long long *)v;
  union { long long i; double d; } hi, lo;
  hi.i = rec[1]; lo.i = rec[2];
  print_dd(hi.d, lo.d);
}
void sign_print_float(long long v, int present) {
  if (!present) { out_putc('!'); out_putc('_'); out_putc('\n'); return; }
  print_float_box(v);
  out_putc('\n');
}
