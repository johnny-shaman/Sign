/* rt-x64-harness — native worker runtime for a Sign
 * compiler rung translated WASM -> LLVM IR (bin/wasm2llvm.mjs)
 * and built by clang for x86-64 Linux.
 *
 * The compiler module expects one memory64: heap from 65536,
 * delay stack descending from 8 GiB, input cells (pkgs/src/
 * stText code sequences) in statics. This runtime reserves
 * 32 GiB of virtual memory, file-backed so dirty pages
 * evict under pressure — the heap is growable without a
 * fixed area. The delay-stack global is relocated to
 * 24 GiB by the translator (wasm arena top is 8 GiB, where
 * a >8 GiB stage1 heap would collide), inputs sit at
 * 28 GiB, and phase files (words) carry between
 * fresh worker processes exactly as bin/sign.mjs does for
 * the wasm driver: stage1 -> words, analyze -> cut words +
 * side JSON, gen -> output bytes. The phase serializer is a
 * port of src/phaseio.ts (structure-aware, loud on unknown
 * shapes); merge is bin/merge.sn, not yet wired in.
 *
 * Modes:
 *   worker bytes   --src f [--pkgs dir] [--st f] --out f
 *   worker stage1  --src f [--pkgs dir] [--st f] --out words
 *   worker analyze --words f --cut f --side f
 *   worker gen     --cut f --side f --out f
 *   worker bytesNF --src f [--pkgs dir] [--st f] --out f
 *   worker st      --src f [--full-inputs] --out words
 *   worker stub    --words f --out stub.sn
 *     (stub: sig/tab of a stage1 words file as stub source
 *     for split main stage1; the CLI-standalone piece that
 *     takes stub generation out of the JS driver)
 *     (st: call the st export, a sequence of Ints, and
 *     write it as words; only the src input cell is set
 *     unless --full-inputs also sets pkgs/stText empty)
 * Prints one JSON stats line (heap, rss_kb, ms) on stdout.
 *
 * The same binary is also the sign CLI (slice A of the
 * CLI-standalone design, probes/auto-node/cli-design.md):
 * invoked with anything but an internal mode followed by
 * its flags, it runs a light cli parent — argv, report,
 * IR header — before any mmap, and fork/execs itself in
 * the internal modes per phase. bin/sign still points at
 * the Node driver while this is exercised side-by-side.
 * Named loud limits: a folder declaration (option.ms /
 * metasign.ms / metasign.sn in the governing folder or
 * an ancestor) and --split are refused by name, never
 * silently read differently; the C option.ms reader and
 * the merge wiring are the later pieces.
 */
#define _GNU_SOURCE
#include <dirent.h>
#include <fcntl.h>
#include <errno.h>
#include <pthread.h>
#include <signal.h>
#ifdef __GLIBC__
#include <execinfo.h>
#endif
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

typedef struct { int64_t v; int32_t p; } Pair;
char *sign_mem_base;
extern const int64_t sign_input_cells[3];
int64_t sign_heap_top(void);
void sign_set_heap_top(int64_t);
int64_t sign_delay_top(void);
__attribute__((weak)) Pair sign_exp_stage1(void);
__attribute__((weak)) Pair sign_exp_bytes(void);
__attribute__((weak)) Pair sign_exp_bytesNF(void);
__attribute__((weak)) Pair sign_exp_st(void);
__attribute__((weak)) Pair sign_exp_ir(void);
__attribute__((weak)) Pair sign_exp_inputsList(int64_t, int64_t, int64_t);
__attribute__((weak)) Pair sign_exp_inputsListPats(int64_t, int64_t, int64_t, int64_t);
__attribute__((weak)) Pair sign_exp_memoAssign(int64_t, int64_t, int64_t);
__attribute__((weak)) Pair sign_exp_asPats(int64_t, int64_t, int64_t);
__attribute__((weak)) Pair sign_exp_roPats(int64_t, int64_t, int64_t);
__attribute__((weak)) Pair sign_exp_rwGates(int64_t, int64_t, int64_t);
__attribute__((weak)) Pair sign_exp_rwFreshRet(int64_t, int64_t);
__attribute__((weak)) Pair sign_exp_rwNeeded(int64_t, int64_t, int64_t, int64_t, int64_t);
__attribute__((weak)) Pair sign_exp_rwPats(int64_t, int64_t, int64_t, int64_t);
__attribute__((weak)) Pair sign_exp_rwDefs(int64_t, int64_t, int64_t, int64_t, int64_t, int64_t);
__attribute__((weak)) Pair sign_exp_hlRels(int64_t, int64_t, int64_t, int64_t, int64_t, int64_t);
__attribute__((weak)) Pair sign_exp_rwSig(int64_t, int64_t, int64_t, int64_t, int64_t, int64_t);
__attribute__((weak)) Pair sign_exp_projSig(int64_t, int64_t, int64_t);
__attribute__((weak)) Pair sign_exp_genModuleGo5(int64_t, int64_t, int64_t, int64_t, int64_t, int64_t, int64_t, int64_t);

#define MEM_SIZE (32LL << 30)
#define INPUT_TOP (28LL << 30)

int64_t sign_memory_pages(void) { return MEM_SIZE / 65536; }

static void die(const char *msg) { fprintf(stderr, "sign-native worker: %s\n", msg); _exit(1); }
static int64_t *cell(int64_t addr) { return (int64_t *)(sign_mem_base + addr); }
static int64_t slot(int64_t addr, int i) { return cell(addr)[i + 1]; }

static char *read_file(const char *path, long *len_out) {
  FILE *f = fopen(path, "rb");
  if (!f) { perror(path); _exit(1); }
  fseek(f, 0, SEEK_END);
  long n = ftell(f);
  fseek(f, 0, SEEK_SET);
  char *buf = malloc(n + 1);
  if (n && fread(buf, 1, n, f) != (size_t)n) die("short read");
  fclose(f);
  buf[n] = 0;
  if (len_out) *len_out = n;
  return buf;
}
static void write_file(const char *path, const void *buf, long n) {
  FILE *f = fopen(path, "wb");
  if (!f) { perror(path); _exit(1); }
  if (n && fwrite(buf, 1, n, f) != (size_t)n) die("short write");
  fclose(f);
}

/* UTF-8 -> code points (input sequences are code points). */
static int64_t *utf8_codes(const char *s, long n, long *count) {
  int64_t *out = malloc(sizeof(int64_t) * (n + 1));
  long k = 0;
  for (long i = 0; i < n;) {
    unsigned char c = s[i];
    int64_t cp; int len;
    if (c < 0x80) { cp = c; len = 1; }
    else if ((c & 0xe0) == 0xc0) { cp = c & 0x1f; len = 2; }
    else if ((c & 0xf0) == 0xe0) { cp = c & 0x0f; len = 3; }
    else if ((c & 0xf8) == 0xf0) { cp = c & 0x07; len = 4; }
    else die("bad utf8 in input");
    if (i + len > n) die("truncated utf8 in input");
    for (int j = 1; j < len; j++) cp = (cp << 6) | (s[i + j] & 0x3f);
    out[k++] = cp;
    i += len;
  }
  *count = k;
  return out;
}

static int64_t input_top = INPUT_TOP;
static int64_t put_codes(const int64_t *codes, long n) {
  input_top -= 8 * (n + 1) + 8192;
  int64_t addr = input_top;
  cell(addr)[0] = n;
  for (long i = 0; i < n; i++) cell(addr)[i + 1] = codes[i];
  return addr;
}
static int64_t put_text(const char *s, long n) {
  long count; int64_t *codes = utf8_codes(s, n, &count);
  int64_t a = put_codes(codes, count);
  free(codes);
  return a;
}

static int cmp_str(const void *a, const void *b) { return strcmp(*(char *const *)a, *(char *const *)b); }

static void set_inputs(const char *src, long src_len, const char *pkgs_dir, const char *st, long st_len) {
  /* pkgs bundle: [nameLen, name..., srcLen, src...] per package */
  int64_t *bundle = NULL; long bn = 0, bcap = 0;
  #define PUSH(x) do { if (bn == bcap) { bcap = bcap ? bcap * 2 : 1024; bundle = realloc(bundle, bcap * 8); } bundle[bn++] = (x); } while (0)
  if (pkgs_dir) {
    DIR *d = opendir(pkgs_dir);
    if (!d) { perror(pkgs_dir); _exit(1); }
    char **names = NULL; int nn = 0, ncap = 0;
    struct dirent *e;
    while ((e = readdir(d))) {
      size_t l = strlen(e->d_name);
      /* metasign.sn is the folder's assembly declaration,
         read by the driver; it is never a package. */
      if (l > 3 && strcmp(e->d_name + l - 3, ".sn") == 0 &&
          strcmp(e->d_name, "metasign.sn") != 0) {
        if (nn == ncap) { ncap = ncap ? ncap * 2 : 16; names = realloc(names, ncap * sizeof(char *)); }
        names[nn++] = strdup(e->d_name);
      }
    }
    closedir(d);
    qsort(names, nn, sizeof(char *), cmp_str);
    for (int i = 0; i < nn; i++) {
      char name[512]; snprintf(name, sizeof name, "%s", names[i]);
      name[strlen(name) - 3] = 0;
      long nc; int64_t *ncodes = utf8_codes(name, strlen(name), &nc);
      PUSH(nc); for (long j = 0; j < nc; j++) PUSH(ncodes[j]);
      free(ncodes);
      char path[1024]; snprintf(path, sizeof path, "%s/%s", pkgs_dir, names[i]);
      long sl; char *s = read_file(path, &sl);
      long sc; int64_t *scodes = utf8_codes(s, sl, &sc);
      PUSH(sc); for (long j = 0; j < sc; j++) PUSH(scodes[j]);
      free(scodes); free(s); free(names[i]);
    }
    free(names);
  }
  *cell(sign_input_cells[0]) = put_codes(bundle, bn);
  free(bundle);
  *cell(sign_input_cells[1]) = put_text(src, src_len);
  *cell(sign_input_cells[2]) = put_text(st, st_len);
  if (getenv("SIGN_DEBUG")) {
    for (int i = 0; i < 3; i++) {
      int64_t a = *cell(sign_input_cells[i]);
      fprintf(stderr, "input %d cell %lld addr %lld len %lld first %lld\n", i,
              (long long)sign_input_cells[i], (long long)a,
              (long long)cell(a)[0], (long long)cell(a)[1]);
    }
  }
  #undef PUSH
}

/* ---- phase words (port of src/phaseio.ts) -------------------- */
static int64_t *words = NULL; static long wn = 0, wcap = 0;
static void wput(int64_t v) {
  if (wn == wcap) { wcap = wcap ? wcap * 2 : 65536; words = realloc(words, wcap * 8); }
  words[wn++] = v;
}
static int64_t rec_len(int64_t addr, const char *what) {
  if (addr < 65536 || addr % 8) { fprintf(stderr, "phaseio: %s is not a record address (%lld)\n", what, (long long)addr); _exit(1); }
  int64_t n = cell(addr)[0];
  if (n < 0 || n > 1000000) { fprintf(stderr, "phaseio: %s implausible length %lld\n", what, (long long)n); _exit(1); }
  return n;
}
typedef void (*ItemFn)(int64_t);
static void ser_cons(int64_t addr, const char *what, ItemFn item) {
  int64_t *heads = NULL; long hn = 0, hcap = 0;
  int64_t cur = addr, term = 0;
  for (;;) {
    if (cur == 0) { term = 0; break; }
    int64_t n = rec_len(cur, what);
    if (n == 1 && slot(cur, 0) == 0) { term = 1; break; }
    if (n != 2) { fprintf(stderr, "phaseio: %s cons cell length %lld\n", what, (long long)n); _exit(1); }
    if (hn == hcap) { hcap = hcap ? hcap * 2 : 256; heads = realloc(heads, hcap * 8); }
    heads[hn++] = slot(cur, 0);
    cur = slot(cur, 1);
  }
  wput(hn); wput(term);
  for (long i = 0; i < hn; i++) item(heads[i]);
  free(heads);
}
static void ser_tree(int64_t addr) {
  int64_t n = rec_len(addr, "tree");
  int64_t tag = slot(addr, 0);
  wput(tag);
  switch (tag) {
    case 0: case 1: case 2: case 20: case 21: case 22:
      if (n != (tag == 20 ? 3 : 2)) die("phaseio: tree scalar length");
      for (int i = 1; i < n; i++) wput(slot(addr, i));
      break;
    case 3: case 7: case 19:
      if (n != 4) die("phaseio: tree op length");
      wput(slot(addr, 1)); ser_tree(slot(addr, 2)); ser_tree(slot(addr, 3));
      break;
    case 8: case 9: case 11:
      if (n != 3) die("phaseio: tree pair length");
      ser_tree(slot(addr, 1)); ser_tree(slot(addr, 2));
      break;
    case 4: case 23:
      if (n != 3) die("phaseio: call tree length");
      wput(slot(addr, 1)); ser_cons(slot(addr, 2), "call args", ser_tree);
      break;
    case 5: case 6:
      if (n != 3) die("phaseio: get tree length");
      ser_tree(slot(addr, 1)); wput(slot(addr, 2));
      break;
    case 10: case 16: case 17:
      if (n != 2) die("phaseio: construct tree length");
      ser_cons(slot(addr, 1), "construct items", ser_tree);
      break;
    case 12: case 15:
      if (n != 2) die("phaseio: wrap tree length");
      ser_tree(slot(addr, 1));
      break;
    case 18:
      if (n != 4) die("phaseio: bounded slice length");
      ser_tree(slot(addr, 1)); ser_tree(slot(addr, 2)); ser_tree(slot(addr, 3));
      break;
    default:
      fprintf(stderr, "phaseio: unknown tree tag %lld (refused)\n", (long long)tag); _exit(1);
  }
}
static void ser_pair(int64_t pair) {
  if (rec_len(pair, "shape pair") != 2) die("phaseio: shape pair length");
  wput(slot(pair, 0)); wput(slot(pair, 1));
}
static void ser_seat(int64_t addr) {
  int64_t n = rec_len(addr, "seat pattern");
  int64_t tag = slot(addr, 0);
  wput(tag);
  if (tag == 2 || tag == 13 || tag == 15) {
    if (n != 2) die("phaseio: seat length");
    wput(slot(addr, 1));
  } else if (tag == 16) {
    if (n != 4) die("phaseio: byLength seat length");
    wput(slot(addr, 1)); wput(slot(addr, 2));
    ser_cons(slot(addr, 3), "byLength seat shapes", ser_pair);
  } else if (tag == 14) {
    if (n != 2) die("phaseio: bracket seat length");
    ser_cons(slot(addr, 1), "bracket seat elements", ser_seat);
  } else if (tag == 28) {
    if (n != 3) die("phaseio: default seat length");
    wput(slot(addr, 1)); ser_tree(slot(addr, 2));
  } else {
    fprintf(stderr, "phaseio: unknown seat tag %lld (refused)\n", (long long)tag); _exit(1);
  }
}
static void ser_def(int64_t def) {
  if (rec_len(def, "def") != 3) die("phaseio: def length");
  wput(slot(def, 0));
  int64_t params = slot(def, 1);
  int64_t pn = rec_len(params, "def params");
  wput(pn);
  for (int i = 0; i < pn; i++) wput(slot(params, i));
  ser_tree(slot(def, 2));
}
static void ser_pat(int64_t entry) {
  if (entry == 0) { wput(0); return; }
  int64_t n = rec_len(entry, "pat entry");
  if (n == 1 && slot(entry, 0) == 0) { wput(0); return; }
  wput(1);
  ser_cons(entry, "pat seats", ser_seat);
}
static void ser_assert(int64_t a) {
  if (rec_len(a, "assertion") != 2) die("phaseio: assertion length");
  wput(slot(a, 0));
  ser_cons(slot(a, 1), "assertion shapes", ser_pair);
}
static void ser_sig(int64_t entry) {
  int64_t n = rec_len(entry, "sig entry");
  wput(n);
  if (n == 2) { wput(slot(entry, 0)); wput(slot(entry, 1)); }
  else if (n == 6 || n == 7 || n == 8) { for (int i = 0; i < n; i++) wput(slot(entry, i)); }
  else if (n == 4) {
    wput(slot(entry, 0)); wput(slot(entry, 1)); wput(slot(entry, 2));
    ser_cons(slot(entry, 3), "sig assertions", ser_assert);
  } else die("phaseio: sig entry length");
}
static void ser_code(int64_t code) { wput(code); }
static void ser_tab_entry(int64_t codes) { ser_cons(codes, "tab codes", ser_code); }

static void serialize_roots(int64_t defs, int64_t pats, int64_t sig, int64_t tab) {
  wn = 0;
  wput(1); /* VERSION */
  ser_cons(defs, "defs", ser_def);
  ser_cons(pats, "pats", ser_pat);
  ser_cons(sig, "sig", ser_sig);
  ser_cons(tab, "tab", ser_tab_entry);
}
static void write_words(const char *path) {
  FILE *f = fopen(path, "wb");
  if (!f) { perror(path); _exit(1); }
  int64_t n = wn;
  fwrite(&n, 8, 1, f);
  fwrite(words, 8, wn, f);
  fclose(f);
}

/* Deserialize */
static int64_t *dwords = NULL; static long dn = 0, dat = 0;
static int64_t dnext(void) {
  if (dat >= dn) die("phaseio: word stream ended early (refused)");
  return dwords[dat++];
}
static int64_t dtop = 0;
static int64_t dalloc(const int64_t *slots, long n) {
  int64_t addr = dtop;
  dtop += 8 * (n + 1);
  cell(addr)[0] = n;
  for (long i = 0; i < n; i++) cell(addr)[i + 1] = slots[i];
  return addr;
}
typedef int64_t (*MakeFn)(void);
static int64_t de_cons(MakeFn item) {
  long count = dnext();
  int64_t term = dnext();
  if (count < 0 || (term != 0 && term != 1)) die("phaseio: bad cons header (refused)");
  int64_t *heads = malloc(sizeof(int64_t) * (count + 1));
  for (long i = 0; i < count; i++) heads[i] = item();
  int64_t rest = term == 1 ? dalloc((int64_t[]){0}, 1) : 0;
  for (long i = count - 1; i >= 0; i--) rest = dalloc((int64_t[]){heads[i], rest}, 2);
  free(heads);
  return rest;
}
static int64_t de_tree(void) {
  int64_t tag = dnext();
  switch (tag) {
    case 0: case 1: case 2: case 21: case 22: { int64_t a = dnext(); return dalloc((int64_t[]){tag, a}, 2); }
    case 20: { int64_t a = dnext(), b = dnext(); return dalloc((int64_t[]){tag, a, b}, 3); }
    case 3: case 7: case 19: { int64_t op = dnext(), l = de_tree(), r = de_tree(); return dalloc((int64_t[]){tag, op, l, r}, 4); }
    case 8: case 9: case 11: { int64_t l = de_tree(), r = de_tree(); return dalloc((int64_t[]){tag, l, r}, 3); }
    case 4: case 23: { int64_t fid = dnext(), args = de_cons(de_tree); return dalloc((int64_t[]){tag, fid, args}, 3); }
    case 5: case 6: { int64_t t = de_tree(), pos = dnext(); return dalloc((int64_t[]){tag, t, pos}, 3); }
    case 10: case 16: case 17: { int64_t items = de_cons(de_tree); return dalloc((int64_t[]){tag, items}, 2); }
    case 12: case 15: { int64_t inner = de_tree(); return dalloc((int64_t[]){tag, inner}, 2); }
    case 18: { int64_t t = de_tree(), lo = de_tree(), hi = de_tree(); return dalloc((int64_t[]){tag, t, lo, hi}, 4); }
    default: fprintf(stderr, "phaseio: unknown tree tag %lld in phase file (refused)\n", (long long)tag); _exit(1);
  }
}
static int64_t de_pair(void) { int64_t a = dnext(), b = dnext(); return dalloc((int64_t[]){a, b}, 2); }
static int64_t de_seat(void) {
  int64_t tag = dnext();
  if (tag == 2 || tag == 13 || tag == 15) { int64_t id = dnext(); return dalloc((int64_t[]){tag, id}, 2); }
  if (tag == 16) { int64_t h = dnext(), t = dnext(), shapes = de_cons(de_pair); return dalloc((int64_t[]){tag, h, t, shapes}, 4); }
  if (tag == 14) { int64_t seats = de_cons(de_seat); return dalloc((int64_t[]){tag, seats}, 2); }
  if (tag == 28) { int64_t id = dnext(), def = de_tree(); return dalloc((int64_t[]){tag, id, def}, 3); }
  fprintf(stderr, "phaseio: unknown seat tag %lld in phase file (refused)\n", (long long)tag); _exit(1);
}
static int64_t de_def(void) {
  int64_t id = dnext();
  long pn = dnext();
  if (pn < 0) die("phaseio: bad params length (refused)");
  int64_t *params = malloc(sizeof(int64_t) * (pn + 1));
  for (long i = 0; i < pn; i++) params[i] = dnext();
  int64_t prec = dalloc(params, pn);
  free(params);
  int64_t body = de_tree();
  return dalloc((int64_t[]){id, prec, body}, 3);
}
static int64_t de_pat(void) {
  int64_t kind = dnext();
  if (kind == 0) return dalloc((int64_t[]){0}, 1);
  if (kind != 1) die("phaseio: bad pat entry kind (refused)");
  return de_cons(de_seat);
}
static int64_t de_assert(void) {
  int64_t mouth = dnext();
  int64_t shapes = de_cons(de_pair);
  return dalloc((int64_t[]){mouth, shapes}, 2);
}
static int64_t de_sig(void) {
  int64_t len = dnext();
  if (len == 2) { int64_t a = dnext(), b = dnext(); return dalloc((int64_t[]){a, b}, 2); }
  if (len == 6 || len == 7 || len == 8) { int64_t s[8]; for (int i = 0; i < len; i++) s[i] = dnext(); return dalloc(s, len); }
  if (len != 4) die("phaseio: sig entry length in phase file (refused)");
  int64_t id = dnext(), arity = dnext(), size = dnext();
  int64_t assertions = de_cons(de_assert);
  return dalloc((int64_t[]){id, arity, size, assertions}, 4);
}
static int64_t de_code(void) { return dnext(); }
static int64_t de_tab_entry(void) { return de_cons(de_code); }

typedef struct { int64_t defs, pats, sig, tab; } Roots;
static Roots deserialize_roots(const char *path) {
  long len; char *buf = read_file(path, &len);
  if (len % 8 || len < 8) die("bad words file");
  dn = ((int64_t *)buf)[0];
  if (len < 8 * (dn + 1)) die("truncated words file");
  dwords = (int64_t *)buf + 1;
  dat = 0;
  if (dnext() != 1) die("phaseio: unknown phase-file version (refused)");
  dtop = sign_heap_top();
  Roots roots;
  roots.defs = de_cons(de_def);
  roots.pats = de_cons(de_pat);
  roots.sig = de_cons(de_sig);
  roots.tab = de_cons(de_tab_entry);
  if (dat != dn) die("phaseio: trailing words in phase file (refused)");
  sign_set_heap_top(dtop);
  return roots;
}

/* cons helpers over live memory */
static long cons_items(int64_t addr, int64_t **out) {
  long n = 0, cap = 0; int64_t *items = NULL;
  int64_t cur = addr;
  for (;;) {
    if (cell(cur)[0] != 2) break;
    if (n == cap) { cap = cap ? cap * 2 : 256; items = realloc(items, cap * 8); }
    items[n++] = slot(cur, 0);
    int64_t rest = slot(cur, 1);
    if (rest == 0) break;
    cur = rest;
  }
  *out = items;
  return n;
}
static int64_t alloc_rec(const int64_t *slots, long n) {
  int64_t addr = sign_heap_top();
  sign_set_heap_top(addr + 8 * (n + 1));
  cell(addr)[0] = n;
  for (long i = 0; i < n; i++) cell(addr)[i + 1] = slots[i];
  return addr;
}
static int64_t cons_of(const int64_t *heads, long n) {
  int64_t rest = 0;
  for (long i = n - 1; i >= 0; i--) rest = alloc_rec((int64_t[]){heads[i], rest}, 2);
  return rest;
}

static int64_t must(Pair p, const char *what) {
  if (!p.p) { fprintf(stderr, "sign-native worker: %s answered !_\n", what); _exit(1); }
  return p.v;
}

/* ---- modes ---------------------------------------------------- */
static const char *opt(int argc, char **argv, const char *name) {
  for (int i = 0; i + 1 < argc; i++) if (strcmp(argv[i], name) == 0) return argv[i + 1];
  return NULL;
}

static long long now_ms(void) {
  struct timespec ts; clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec * 1000LL + ts.tv_nsec / 1000000;
}
static long long t0;
static void stats(const char *extra) {
  struct rusage ru; getrusage(RUSAGE_SELF, &ru);
  printf("{\"heap\":%lld,\"rss_kb\":%ld,\"ms\":%lld%s}\n",
         (long long)sign_heap_top(), ru.ru_maxrss, now_ms() - t0, extra ? extra : "");
  fflush(stdout);
}

static char alt_stack[65536];
static void fault_handler(int sig, siginfo_t *info, void *ctx) {
  dprintf(2, "sign-native worker: fault %p\n", info->si_addr);
#ifdef __GLIBC__
  void *bt[40]; int n = backtrace(bt, 40);
  backtrace_symbols_fd(bt, n, 2);
#endif
  _exit(139);
}
static void *run(void *arg) {
  stack_t ss = { .ss_sp = alt_stack, .ss_size = sizeof alt_stack };
  sigaltstack(&ss, NULL);
  struct sigaction sa = {0};
  sa.sa_sigaction = fault_handler;
  sa.sa_flags = SA_SIGINFO | SA_ONSTACK;
  sigaction(SIGSEGV, &sa, NULL);
  char **argv = arg;
  int argc = 0; while (argv[argc]) argc++;
  const char *mode = argv[1];
  t0 = now_ms();
  if (strcmp(mode, "bytes") == 0 || strcmp(mode, "bytesNF") == 0 || strcmp(mode, "stage1") == 0) {
    const char *src_path = opt(argc, argv, "--src");
    const char *pkgs = opt(argc, argv, "--pkgs");
    const char *st_path = opt(argc, argv, "--st");
    const char *out = opt(argc, argv, "--out");
    if (!src_path || !out) die("bytes/stage1 need --src and --out");
    long sl; char *src = read_file(src_path, &sl);
    long stl = 0; char *st = st_path ? read_file(st_path, &stl) : (char *)"";
    set_inputs(src, sl, pkgs, st, stl);
    if (strcmp(mode, "bytes") == 0 || strcmp(mode, "bytesNF") == 0) {
      if (strcmp(mode, "bytesNF") == 0 && !sign_exp_bytesNF)
        die("compiler rung has no bytesNF export");
      if (strcmp(mode, "bytes") == 0 && !sign_exp_bytes)
        die("compiler rung has no bytes export");
      int64_t addr = must(strcmp(mode, "bytesNF") == 0
                            ? sign_exp_bytesNF() : sign_exp_bytes(), mode);
      int64_t n = cell(addr)[0];
      if (n < 0 || n > 500000000) die("implausible output length");
      unsigned char *bytes = malloc(n);
      for (int64_t i = 0; i < n; i++) bytes[i] = (unsigned char)slot(addr, i);
      write_file(out, bytes, n);
      char extra[64]; snprintf(extra, sizeof extra, ",\"bytes\":%lld", (long long)n);
      stats(extra);
    } else {
      if (!sign_exp_stage1) die("compiler rung has no stage1 export");
      int64_t addr = must(sign_exp_stage1(), "stage1");
      int64_t pp = slot(addr, 0), tab = slot(addr, 1);
      serialize_roots(slot(pp, 0), slot(pp, 2), slot(pp, 1), tab);
      write_words(out);
      char extra[64]; snprintf(extra, sizeof extra, ",\"words\":%ld", wn);
      stats(extra);
    }
  } else if (strcmp(mode, "st") == 0 || strcmp(mode, "ir") == 0) {
    /* A sequence-of-Ints export over the src input: st
       (type.sn) or ir (llvm.sn). The mode names the export. */
    Pair (*seq_exp)(void) = strcmp(mode, "ir") == 0 ? sign_exp_ir : sign_exp_st;
    const char *src_path = opt(argc, argv, "--src");
    const char *out = opt(argc, argv, "--out");
    if (!src_path || !out) die("st/ir needs --src and --out");
    if (!seq_exp) die("program has no such sequence export");
    long sl; char *src = read_file(src_path, &sl);
    int full_inputs = 0;
    for (int i = 0; i < argc; i++)
      if (strcmp(argv[i], "--full-inputs") == 0) full_inputs = 1;
    const char *pkgs = opt(argc, argv, "--pkgs");
    const char *st_path = opt(argc, argv, "--st");
    if (full_inputs || pkgs || st_path) {
      long stl = 0; char *st = st_path ? read_file(st_path, &stl) : (char *)"";
      set_inputs(src, sl, pkgs, st, stl);
    } else {
      *cell(sign_input_cells[1]) = put_text(src, sl);
    }
    int64_t addr = must(seq_exp(), mode);
    int64_t n = cell(addr)[0];
    if (n < 0 || n > 500000000) die("implausible sequence length");
    /* words file: length word, then the sequence slots */
    int64_t *buf = malloc(8 * (n + 1));
    buf[0] = n;
    for (int64_t i = 0; i < n; i++) buf[i + 1] = slot(addr, i);
    write_file(out, buf, 8 * (n + 1));
    free(buf);
    char extra[64]; snprintf(extra, sizeof extra, ",\"words\":%lld", (long long)n);
    stats(extra);
  } else if (strcmp(mode, "analyze") == 0) {
    if ((!sign_exp_inputsList && !sign_exp_inputsListPats) ||
        !sign_exp_memoAssign || !sign_exp_asPats ||
        !sign_exp_roPats || !sign_exp_rwGates || !sign_exp_rwFreshRet ||
        !sign_exp_rwNeeded || !sign_exp_rwPats || !sign_exp_rwDefs ||
        !sign_exp_rwSig)
      die("compiler rung lacks analyze exports");
    const char *words_path = opt(argc, argv, "--words");
    const char *cut = opt(argc, argv, "--cut");
    const char *side = opt(argc, argv, "--side");
    if (!words_path || !cut || !side) die("analyze needs --words --cut --side");
    set_inputs("r : 1\n", 6, NULL, "", 0);
    Roots roots = deserialize_roots(words_path);
    /* Defaults read inputs from their trees too: a rung that
       exports inputsListPats collects those names as well. */
    int64_t inputs = sign_exp_inputsListPats
        ? must(sign_exp_inputsListPats(roots.defs, roots.pats, roots.sig, roots.tab), "inputsListPats")
        : must(sign_exp_inputsList(roots.defs, roots.sig, roots.tab), "inputsList");
    int64_t memo_pair = must(sign_exp_memoAssign(roots.defs, roots.sig, inputs), "memoAssign");
    int64_t memos = slot(memo_pair, 0);
    int64_t pats_a = must(sign_exp_asPats(roots.defs, roots.pats, roots.sig), "asPats");
    int64_t pats_r = must(sign_exp_roPats(roots.defs, pats_a, roots.sig), "roPats");
    int64_t gates = must(sign_exp_rwGates(roots.defs, pats_r, roots.sig), "rwGates");
    int64_t fr = must(sign_exp_rwFreshRet(roots.defs, roots.sig), "rwFreshRet");
    int64_t needed = must(sign_exp_rwNeeded(roots.defs, pats_r, gates, fr, roots.sig), "rwNeeded");
    int64_t pats_w = must(sign_exp_rwPats(roots.defs, pats_r, gates, needed), "rwPats");
    int64_t ds2 = must(sign_exp_rwDefs(roots.defs, pats_r, gates, needed, fr, roots.sig), "rwDefs");
    if (!sign_exp_hlRels) die("compiler rung has no hlRels export (analyze needs new-source rung)");
    int64_t rels = must(sign_exp_hlRels(ds2, pats_w, roots.sig, gates, needed, memos), "hlRels");
    int64_t sig_pair = must(sign_exp_rwSig(ds2, roots.sig, memos, gates, needed, rels), "rwSig");
    int64_t sig2 = slot(sig_pair, 0);
    if (sign_exp_projSig) sig2 = must(sign_exp_projSig(ds2, pats_w, sig2), "projSig");
    int64_t raw_count = slot(sig_pair, 1);
    int64_t *ds2_items; long ds2_count = cons_items(ds2, &ds2_items); free(ds2_items);
    serialize_roots(ds2, pats_w, sig2, roots.tab);
    write_words(cut);
    /* side JSON: inputs, memos triples, nv0 */
    FILE *f = fopen(side, "wb");
    if (!f) { perror(side); _exit(1); }
    int64_t *items; long n = cons_items(inputs, &items);
    fprintf(f, "{\"inputs\":[");
    for (long i = 0; i < n; i++) fprintf(f, "%s\"%lld\"", i ? "," : "", (long long)items[i]);
    free(items);
    n = cons_items(memos, &items);
    fprintf(f, "],\"memos\":[");
    for (long i = 0; i < n; i++) {
      fprintf(f, "%s[\"%lld\",\"%lld\",\"%lld\"]", i ? "," : "",
              (long long)slot(items[i], 0), (long long)slot(items[i], 1), (long long)slot(items[i], 2));
    }
    free(items);
    fprintf(f, "],\"nv0\":%lld}", (long long)(raw_count - ds2_count));
    fclose(f);
    char extra[64]; snprintf(extra, sizeof extra, ",\"words\":%ld", wn);
    stats(extra);
  } else if (strcmp(mode, "gen") == 0) {
    if (!sign_exp_genModuleGo5) die("compiler rung has no genModuleGo5 export");
    const char *cut = opt(argc, argv, "--cut");
    const char *side_path = opt(argc, argv, "--side");
    const char *out = opt(argc, argv, "--out");
    if (!cut || !side_path || !out) die("gen needs --cut --side --out");
    set_inputs("r : 1\n", 6, NULL, "", 0);
    Roots roots = deserialize_roots(cut);
    long sl; char *side = read_file(side_path, &sl);
    /* Parse side JSON numbers in order: inputs..., memos triples..., nv0.
     * The writer above is the only producer; scan quoted ints and nv0. */
    int64_t *nums = NULL; long nn = 0, ncap = 0;
    for (char *p = side; *p; p++) {
      if (*p == '"') {
        char *end; long long v = strtoll(p + 1, &end, 10);
        if (end != p + 1 && *end == '"') {
          if (nn == ncap) { ncap = ncap ? ncap * 2 : 256; nums = realloc(nums, ncap * 8); }
          nums[nn++] = v;
          p = end;
        }
      }
    }
    char *nv = strstr(side, "\"nv0\":");
    if (!nv) die("side JSON missing nv0");
    int64_t nv0 = strtoll(nv + 6, NULL, 10);
    /* inputs count = numbers before memos; recover from bracket structure:
     * count quoted ints in the inputs array only. */
    long input_count = 0;
    {
      char *a = strstr(side, "\"inputs\":[");
      char *b = a ? strstr(a, "],\"memos\"") : NULL;
      if (!a || !b) die("side JSON shape");
      for (char *p = a; p < b; p++) if (*p == '"') input_count++;
      input_count = (input_count - 2) / 2; /* minus the key's quotes */
      if (input_count < 0) input_count = 0;
    }
    int64_t inputs = cons_of(nums, input_count);
    long memo_count = (nn - input_count) / 3;
    int64_t *memo_heads = malloc(sizeof(int64_t) * (memo_count + 1));
    for (long i = 0; i < memo_count; i++) {
      memo_heads[i] = alloc_rec(nums + input_count + 3 * i, 3);
    }
    int64_t memos = cons_of(memo_heads, memo_count);
    int64_t addr = must(sign_exp_genModuleGo5(roots.defs, roots.pats, roots.sig, roots.tab,
                                              inputs, memos, nv0, 1), "genModuleGo5");
    int64_t n = cell(addr)[0];
    if (n < 0 || n > 500000000) die("implausible output length");
    unsigned char *bytes = malloc(n);
    for (int64_t i = 0; i < n; i++) bytes[i] = (unsigned char)slot(addr, i);
    write_file(out, bytes, n);
    char extra[64]; snprintf(extra, sizeof extra, ",\"bytes\":%lld", (long long)n);
    stats(extra);
  } else if (strcmp(mode, "stub") == 0) {
    /* Stub source from a stage1 words file: one line per
     * sig entry whose name is a plain identifier, in sig
     * order, duplicates kept — byte-identical to the JS
     * driver's stubSource it replaces. */
    const char *words_path = opt(argc, argv, "--words");
    const char *out = opt(argc, argv, "--out");
    if (!words_path || !out) die("stub needs --words --out");
    set_inputs("r : 1\n", 6, NULL, "", 0);
    Roots roots = deserialize_roots(words_path);
    int64_t *tab_items = NULL; long tab_n = roots.tab ? cons_items(roots.tab, &tab_items) : 0;
    int64_t *sig_items = NULL; long sig_n = roots.sig ? cons_items(roots.sig, &sig_items) : 0;
    FILE *f = fopen(out, "wb");
    if (!f) { perror(out); _exit(1); }
    for (long i = 0; i < sig_n; i++) {
      int64_t id = slot(sig_items[i], 0);
      int64_t arity = slot(sig_items[i], 1);
      if (id < 1 || id > tab_n) die("phaseio: sig id outside name table (refused)");
      int64_t *codes = NULL;
      long code_n = tab_items[id - 1] ? cons_items(tab_items[id - 1], &codes) : 0;
      int ident = code_n > 0;
      for (long j = 0; j < code_n && ident; j++) {
        int64_t c = codes[j];
        ident = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c == '_'
          || (j > 0 && c >= '0' && c <= '9');
      }
      if (!ident) { free(codes); continue; }
      fputc('#', f);
      for (long j = 0; j < code_n; j++) fputc((int)codes[j], f);
      free(codes);
      if (arity == 0) {
        fprintf(f, " : 0\n");
      } else {
        fprintf(f, " :");
        for (int64_t q = 0; q < arity; q++) fprintf(f, " q%lld", (long long)q);
        fprintf(f, " ? 0\n");
      }
    }
    fclose(f);
    free(tab_items); free(sig_items);
    stats(NULL);
  } else {
    fprintf(stderr, "usage: worker bytes|bytesNF|stage1|st|ir|analyze|gen|stub ...\n");
    _exit(2);
  }
  return NULL;
}

/* ---- sign CLI parent (slice A) ------------------------------
 * Runs in the main thread before the mmap/pthread setup:
 * argv and defaults of bin/sign.mjs, phase orchestration
 * by fork/exec of this same binary in its internal modes,
 * sha256 report, IR header. The parent never mmaps, never
 * creates a heap file, and never forks from a thread. */
#if defined(__x86_64__)
#define CLI_HOST "x64"
#elif defined(__aarch64__)
#define CLI_HOST "aarch64"
#elif defined(__riscv) && __riscv_xlen == 64
#define CLI_HOST "riscv64"
#else
#define CLI_HOST "unknown"
#endif

static const char *cli_usage_text =
  "sign — Sign compiler driver (native worker, host " CLI_HOST ")\n"
  "usage: sign input.sn [-o out] [--target wasm|x64|aarch64|riscv64]\n"
  "             [--st file.st] [--pkgs dir] [--split | --cut] [--quiet]\n"
  "       sign --llvm input.sn [-o out.ll] [--target x64|aarch64|riscv64]\n"
  "       sign --version | --help\n";

/* Built-in target table: a second copy beside
 * bin/wasm2llvm.mjs TARGETS, pinned by test/cli.test.ts
 * header assertions for all three targets. Declared
 * targets in option.ms override it in the JS driver; the
 * native CLI refuses declarations for now (named limit),
 * so only the built-in table stands here. */
static const struct { const char *name, *triple, *datalayout; } cli_targets[] = {
  { "x64", "x86_64-pc-linux-gnu",
    "e-m:e-p270:32:32-p271:32:32-p272:64:64-i64:64-i128:128-f80:128-n8:16:32:64-S128" },
  { "aarch64", "aarch64-unknown-linux-gnu",
    "e-m:e-i8:8:32-i16:16:32-i64:64-i128:128-n32:64-S128" },
  { "riscv64", "riscv64-unknown-elf",
    "e-m:e-p:64:64-i64:64-i128:128-n64-S128" },
};

/* SHA-256 (own implementation: no -lcrypto link dep). */
typedef struct { uint32_t h[8]; uint64_t len; unsigned char buf[64]; size_t n; } Sha256;
static const uint32_t sha_k[64] = {
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2 };
#define SHA_ROR(x, n) (((x) >> (n)) | ((x) << (32 - (n))))
static void sha_block(Sha256 *s, const unsigned char *p) {
  uint32_t w[64];
  for (int i = 0; i < 16; i++)
    w[i] = (uint32_t)p[4*i] << 24 | (uint32_t)p[4*i+1] << 16 |
           (uint32_t)p[4*i+2] << 8 | p[4*i+3];
  for (int i = 16; i < 64; i++) {
    uint32_t s0 = SHA_ROR(w[i-15],7) ^ SHA_ROR(w[i-15],18) ^ (w[i-15] >> 3);
    uint32_t s1 = SHA_ROR(w[i-2],17) ^ SHA_ROR(w[i-2],19) ^ (w[i-2] >> 10);
    w[i] = w[i-16] + s0 + w[i-7] + s1;
  }
  uint32_t a=s->h[0],b=s->h[1],c=s->h[2],d=s->h[3],
           e=s->h[4],f=s->h[5],g=s->h[6],h=s->h[7];
  for (int i = 0; i < 64; i++) {
    uint32_t s1 = SHA_ROR(e,6) ^ SHA_ROR(e,11) ^ SHA_ROR(e,25);
    uint32_t ch = (e & f) ^ (~e & g);
    uint32_t t1 = h + s1 + ch + sha_k[i] + w[i];
    uint32_t s0 = SHA_ROR(a,2) ^ SHA_ROR(a,13) ^ SHA_ROR(a,22);
    uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
    uint32_t t2 = s0 + maj;
    h=g; g=f; f=e; e=d+t1; d=c; c=b; b=a; a=t1+t2;
  }
  s->h[0]+=a; s->h[1]+=b; s->h[2]+=c; s->h[3]+=d;
  s->h[4]+=e; s->h[5]+=f; s->h[6]+=g; s->h[7]+=h;
}
static void sha256_hex(const unsigned char *data, long n, char out[65]) {
  Sha256 s = { {0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,
                 0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19}, 0, {0}, 0 };
  s.len = n;
  while (n >= 64) { sha_block(&s, data); data += 64; n -= 64; }
  memcpy(s.buf, data, n); s.n = n;
  s.buf[s.n++] = 0x80;
  if (s.n > 56) { memset(s.buf + s.n, 0, 64 - s.n); sha_block(&s, s.buf); s.n = 0; }
  memset(s.buf + s.n, 0, 56 - s.n);
  uint64_t bits = s.len * 8;
  for (int i = 0; i < 8; i++) s.buf[56 + i] = (unsigned char)(bits >> (56 - 8 * i));
  sha_block(&s, s.buf);
  for (int i = 0; i < 8; i++)
    snprintf(out + 8 * i, 9, "%08x", s.h[i]);
}

/* Lexical path helpers (JS resolve() is lexical; symlinked
 * ancestors follow the spelling, not the inode). */
static char *cli_join(const char *dir, const char *name) {
  if (strcmp(dir, ".") == 0) return strdup(name);
  size_t dl = strlen(dir);
  char *out = malloc(dl + strlen(name) + 2);
  sprintf(out, "%s%s%s", dir, dl && dir[dl-1] == '/' ? "" : "/", name);
  return out;
}
static char *cli_dirname(const char *path) {
  const char *slash = strrchr(path, '/');
  if (!slash) return strdup(".");
  if (slash == path) return strdup("/");
  return strndup(path, slash - path);
}
static char *cli_abs_norm(const char *path) {
  char *abs;
  if (path[0] == '/') abs = strdup(path);
  else {
    char cwd[4096];
    if (!getcwd(cwd, sizeof cwd)) { perror("getcwd"); exit(1); }
    abs = cli_join(cwd, path);
  }
  /* Normalize . and .. components lexically. */
  char **parts = NULL; int np = 0, cap = 0;
  char *save = NULL;
  for (char *tok = strtok_r(abs, "/", &save); tok;
       tok = strtok_r(NULL, "/", &save)) {
    if (strcmp(tok, ".") == 0) continue;
    if (strcmp(tok, "..") == 0) { if (np) np--; continue; }
    if (np == cap) { cap = cap ? cap * 2 : 16; parts = realloc(parts, cap * sizeof(char *)); }
    parts[np++] = tok;
  }
  size_t total = 2;
  for (int i = 0; i < np; i++) total += strlen(parts[i]) + 1;
  char *out = malloc(total); out[0] = 0;
  if (!np) strcpy(out, "/");
  for (int i = 0; i < np; i++) { strcat(out, "/"); strcat(out, parts[i]); }
  free(parts); free(abs);
  return out;
}
/* A declaration in the governing folder or any ancestor:
 * the JS driver would read it (settings inherit, assembly
 * governs its entry). Until the C reader lands, refuse by
 * name rather than compile under different defaults. */
static char *cli_declaration_found(const char *meta_dir) {
  static const char *names[] = { "option.ms", "metasign.ms", "metasign.sn" };
  char *dir = cli_abs_norm(meta_dir);
  for (;;) {
    for (int i = 0; i < 3; i++) {
      char *p = cli_join(dir, names[i]);
      if (access(p, F_OK) == 0) { free(dir); return p; }
      free(p);
    }
    if (strcmp(dir, "/") == 0) break;
    char *parent = cli_dirname(dir);
    free(dir); dir = parent;
  }
  free(dir);
  return NULL;
}

static char *cli_self_path(const char *argv0) {
  char buf[4096];
  ssize_t n = readlink("/proc/self/exe", buf, sizeof buf - 1);
  if (n > 0) {
    buf[n] = 0;
    char *suffix = strstr(buf, " (deleted)");
    if (suffix && suffix[10] == 0) *suffix = 0;
    return strdup(buf);
  }
  return strdup(argv0);
}

/* One phase child: stdout to /dev/null (stats JSON is for
 * the ladder driver invoking internal modes directly),
 * stderr inherited. Returns 0, or reports and returns 1. */
static int cli_run_phase(const char *self, const char *label, char *const args[]) {
  if (getenv("SIGN_CLI_TRACE")) {
    fprintf(stderr, "sign-cli trace:");
    for (int i = 0; args[i]; i++) fprintf(stderr, " %s", args[i]);
    fprintf(stderr, "\n");
  }
  pid_t pid = fork();
  if (pid < 0) { perror("fork"); return 1; }
  if (pid == 0) {
    int devnull = open("/dev/null", O_WRONLY);
    if (devnull >= 0) { dup2(devnull, 1); close(devnull); }
    execv(self, args);
    perror(self);
    _exit(127);
  }
  int status;
  while (waitpid(pid, &status, 0) < 0)
    if (errno != EINTR) { perror("waitpid"); return 1; }
  if (WIFEXITED(status) && WEXITSTATUS(status) == 0) return 0;
  if (WIFSIGNALED(status))
    fprintf(stderr, "sign: %s failed (signal %d)\n", label, WTERMSIG(status));
  else
    fprintf(stderr, "sign: %s failed (exit %d)\n", label, WEXITSTATUS(status));
  return 1;
}

static unsigned char *cli_read(const char *path, long *len_out) {
  FILE *f = fopen(path, "rb");
  if (!f) { fprintf(stderr, "sign: cannot read %s: %s\n", path, strerror(errno)); return NULL; }
  fseek(f, 0, SEEK_END);
  long n = ftell(f);
  fseek(f, 0, SEEK_SET);
  unsigned char *buf = malloc(n + 1);
  if (n && fread(buf, 1, n, f) != (size_t)n) {
    fprintf(stderr, "sign: short read %s\n", path); fclose(f); free(buf); return NULL;
  }
  fclose(f); buf[n] = 0;
  *len_out = n;
  return buf;
}
static int cli_write(const char *path, const void *buf, long n) {
  FILE *f = fopen(path, "wb");
  if (!f) { fprintf(stderr, "sign: cannot write %s: %s\n", path, strerror(errno)); return 1; }
  if (n && fwrite(buf, 1, n, f) != (size_t)n) {
    fprintf(stderr, "sign: short write %s\n", path); fclose(f); return 1;
  }
  fclose(f);
  return 0;
}

/* Structural wasm check: magic, version, section ids and
 * LEB lengths within bounds. Weaker than the JS driver's
 * WebAssembly.Module type validation — named in
 * bin/README.md; it catches truncation/corruption from
 * our own compiler. */
static int cli_wasm_structural(const unsigned char *b, long n) {
  if (n < 8 || memcmp(b, "\0asm", 4) != 0) return 0;
  if (b[4] != 1 || b[5] || b[6] || b[7]) return 0;
  long i = 8;
  while (i < n) {
    unsigned id = b[i++];
    if (id > 13) return 0;
    uint64_t size = 0; int shift = 0;
    for (;;) {
      if (i >= n || shift > 28) return 0;
      unsigned byte = b[i++];
      size |= (uint64_t)(byte & 0x7f) << shift;
      if (!(byte & 0x80)) break;
      shift += 7;
    }
    if (size > (uint64_t)(n - i)) return 0;
    i += (long)size;
  }
  return i == n;
}

/* Words file (length + code points) -> UTF-8 text. */
static char *cli_words_to_text(const unsigned char *buf, long len, long *out_len) {
  if (len < 8 || len % 8) return NULL;
  int64_t count;
  memcpy(&count, buf, 8);
  if (count < 0 || len < 8 * (count + 1)) return NULL;
  char *out = malloc(4 * count + 1);
  long o = 0;
  for (int64_t i = 0; i < count; i++) {
    int64_t cp;
    memcpy(&cp, buf + 8 * (i + 1), 8);
    if (cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
      free(out); return NULL;
    }
    if (cp < 0x80) out[o++] = (char)cp;
    else if (cp < 0x800) {
      out[o++] = (char)(0xc0 | (cp >> 6));
      out[o++] = (char)(0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      out[o++] = (char)(0xe0 | (cp >> 12));
      out[o++] = (char)(0x80 | ((cp >> 6) & 0x3f));
      out[o++] = (char)(0x80 | (cp & 0x3f));
    } else {
      out[o++] = (char)(0xf0 | (cp >> 18));
      out[o++] = (char)(0x80 | ((cp >> 12) & 0x3f));
      out[o++] = (char)(0x80 | ((cp >> 6) & 0x3f));
      out[o++] = (char)(0x80 | (cp & 0x3f));
    }
  }
  out[o] = 0;
  *out_len = o;
  return out;
}

static int cli_main(int argc, char **argv) {
  const char *input = NULL, *out = NULL, *st_path = NULL, *pkgs_dir = NULL;
  const char *mode = "direct", *target = "wasm";
  int quiet = 0, llvm = 0;
  for (int i = 1; i < argc; i++) {
    const char *a = argv[i];
    /* Sequential processing, as sign.mjs: --help before an
     * unknown flag wins, after it loses. A flag missing
     * its value is usage here (JS silently defaults —
     * tightening, named). */
    #define CLI_VALUE(dst) do { \
      if (i + 1 >= argc) { \
        fprintf(stderr, "sign: %s needs a value\n%s", a, cli_usage_text); \
        return 2; \
      } \
      dst = argv[++i]; \
    } while (0)
    if (strcmp(a, "--help") == 0 || strcmp(a, "-h") == 0) {
      fputs(cli_usage_text, stdout); return 0;
    } else if (strcmp(a, "--version") == 0) {
      char *self = cli_self_path(argv[0]);
      printf("sign native worker driver (host %s, worker %s)\n", CLI_HOST, self);
      free(self); return 0;
    } else if (strcmp(a, "-o") == 0) CLI_VALUE(out);
    else if (strcmp(a, "--st") == 0) CLI_VALUE(st_path);
    else if (strcmp(a, "--pkgs") == 0) CLI_VALUE(pkgs_dir);
    else if (strcmp(a, "--target") == 0) CLI_VALUE(target);
    else if (strcmp(a, "--llvm") == 0) llvm = 1;
    else if (strcmp(a, "--split") == 0) mode = "split";
    else if (strcmp(a, "--cut") == 0) mode = "cut";
    else if (strcmp(a, "--quiet") == 0 || strcmp(a, "-q") == 0) quiet = 1;
    else if (a[0] == '-') {
      fprintf(stderr, "sign: unknown option %s\n%s", a, cli_usage_text);
      return 2;
    } else if (!input) input = a;
    else {
      fprintf(stderr, "sign: unexpected argument %s\n%s", a, cli_usage_text);
      return 2;
    }
    #undef CLI_VALUE
  }
  if (!input) { fputs(cli_usage_text, stderr); return 2; }
  if (access(input, F_OK) != 0) {
    fprintf(stderr, "sign: no such input %s\n", input);
    return 1;
  }
  char *input_dir = cli_dirname(input);
  const char *meta_dir = pkgs_dir ? pkgs_dir : input_dir;
  char *decl = cli_declaration_found(meta_dir);
  if (decl) {
    fprintf(stderr,
      "sign: %s governs this folder and the native CLI does not read "
      "option.ms yet (named limit, later slice); use bin/sign "
      "(Node driver) for this folder\n", decl);
    free(decl); free(input_dir);
    return 1;
  }
  const void *tgt = NULL;
  for (size_t i = 0; i < sizeof cli_targets / sizeof cli_targets[0]; i++)
    if (strcmp(target, cli_targets[i].name) == 0) tgt = &cli_targets[i];
  if (strcmp(target, "wasm") != 0 && !tgt) {
    fprintf(stderr, "sign: unknown target %s (wasm|x64|aarch64|riscv64)\n", target);
    free(input_dir);
    return 2;
  }
  if (llvm && strcmp(target, "wasm") == 0) {
    target = CLI_HOST;
    tgt = NULL;
    for (size_t i = 0; i < sizeof cli_targets / sizeof cli_targets[0]; i++)
      if (strcmp(target, cli_targets[i].name) == 0) tgt = &cli_targets[i];
    if (!tgt) { target = "x64"; tgt = &cli_targets[0]; }
  }
  if (strcmp(target, "wasm") != 0) llvm = 1;
  if (llvm && strcmp(mode, "direct") != 0) {
    fprintf(stderr, "sign: --llvm is direct-mode only (named limit: "
      "--split/--cut phase files carry stage1 for bytes generation, not ir)\n");
    free(input_dir);
    return 2;
  }
  if (strcmp(mode, "split") == 0) {
    fprintf(stderr,
      "sign: --split is not in the native CLI yet (merge wiring is a "
      "later slice); use bin/sign (Node driver) for split\n");
    free(input_dir);
    return 1;
  }
  char *out_alloc = NULL;
  if (!out) {
    const char *base = strrchr(input, '/');
    base = base ? base + 1 : input;
    char *stem = strdup(base);
    size_t bl = strlen(stem);
    if (bl > 3 && strcmp(stem + bl - 3, ".sn") == 0) stem[bl - 3] = 0;
    char *name = malloc(strlen(stem) + 8);
    sprintf(name, "%s.%s", stem, llvm ? "ll" : "wasm");
    out_alloc = cli_join(input_dir, name);
    out = out_alloc;
    free(stem); free(name);
  }
  char *self = cli_self_path(argv[0]);
  const char *tmpbase = getenv("TMPDIR");
  if (!tmpbase || !*tmpbase) tmpbase = "/tmp";
  char *tmpl = cli_join(tmpbase, "sign-native-XXXXXX");
  char *dir = mkdtemp(tmpl);
  if (!dir) { perror("mkdtemp"); free(tmpl); return 1; }
  static const char *tmp_names[] = {
    "out.wasm", "out.words", "stage1.words", "cut.words", "cut.json",
  };
  long long start = now_ms();
  int rc = 1;
  unsigned char *result = NULL; long result_len = 0;
  char *tmp_out = cli_join(dir, llvm ? "out.words" : "out.wasm");
  if (strcmp(mode, "direct") == 0) {
    char *args[10]; int ai = 0;
    args[ai++] = self;
    args[ai++] = (char *)(llvm ? "ir" : "bytes");
    args[ai++] = "--src"; args[ai++] = (char *)input;
    args[ai++] = "--out"; args[ai++] = tmp_out;
    if (pkgs_dir) { args[ai++] = "--pkgs"; args[ai++] = (char *)pkgs_dir; }
    if (st_path) { args[ai++] = "--st"; args[ai++] = (char *)st_path; }
    args[ai] = NULL;
    if (cli_run_phase(self, llvm ? "ir" : "bytes", args) != 0) goto done;
  } else { /* cut */
    char *words = cli_join(dir, "stage1.words");
    char *cut = cli_join(dir, "cut.words");
    char *side = cli_join(dir, "cut.json");
    char *args1[10]; int ai = 0;
    args1[ai++] = self; args1[ai++] = "stage1";
    args1[ai++] = "--src"; args1[ai++] = (char *)input;
    args1[ai++] = "--out"; args1[ai++] = words;
    if (pkgs_dir) { args1[ai++] = "--pkgs"; args1[ai++] = (char *)pkgs_dir; }
    if (st_path) { args1[ai++] = "--st"; args1[ai++] = (char *)st_path; }
    args1[ai] = NULL;
    char *args2[] = { self, "analyze", "--words", words,
                      "--cut", cut, "--side", side, NULL };
    char *args3[] = { self, "gen", "--cut", cut,
                      "--side", side, "--out", tmp_out, NULL };
    int bad = cli_run_phase(self, "stage1", args1) != 0 ||
              cli_run_phase(self, "analyze", args2) != 0 ||
              cli_run_phase(self, "gen", args3) != 0;
    free(words); free(cut); free(side);
    if (bad) goto done;
  }
  result = cli_read(tmp_out, &result_len);
  if (!result) goto done;
  if (llvm) {
    long ir_len;
    char *ir = cli_words_to_text(result, result_len, &ir_len);
    if (!ir || strncmp(ir, "; Sign-written LLVM emitter", 27) != 0) {
      fprintf(stderr, "sign: ir export did not answer LLVM IR text\n");
      free(ir);
      goto done;
    }
    const char *triple = ((const struct { const char *name, *triple, *datalayout; } *)tgt)->triple;
    const char *datalayout = ((const struct { const char *name, *triple, *datalayout; } *)tgt)->datalayout;
    char header[1024];
    int hn = snprintf(header, sizeof header,
      "; sign --target %s (link with clang/lld for %s)\n"
      "target datalayout = \"%s\"\ntarget triple = \"%s\"\n",
      target, triple, datalayout, triple);
    FILE *f = fopen(out, "wb");
    if (!f) {
      fprintf(stderr, "sign: cannot write %s: %s\n", out, strerror(errno));
      free(ir);
      goto done;
    }
    fwrite(header, 1, hn, f);
    fwrite(ir, 1, ir_len, f);
    fclose(f);
    if (!quiet) {
      /* Report over header+ir bytes, as the JS driver. */
      unsigned char *whole = malloc(hn + ir_len);
      memcpy(whole, header, hn);
      memcpy(whole + hn, ir, ir_len);
      char hex[65]; sha256_hex(whole, hn + ir_len, hex);
      printf("%s: %ldB sha256 %s (llvm/%s, %lldms)\n",
             out, hn + ir_len, hex, target, now_ms() - start);
      free(whole);
    }
    free(ir);
    rc = 0;
  } else {
    if (!cli_wasm_structural(result, result_len)) {
      fprintf(stderr, "sign: output is not a valid wasm module "
                      "(structural check; refused)\n");
      goto done;
    }
    if (cli_write(out, result, result_len) != 0) goto done;
    if (!quiet) {
      char hex[65]; sha256_hex(result, result_len, hex);
      printf("%s: %ldB sha256 %s (%s/wasm, %lldms)\n",
             out, result_len, hex, mode, now_ms() - start);
    }
    rc = 0;
  }
done:
  free(result);
  free(tmp_out);
  for (size_t i = 0; i < sizeof tmp_names / sizeof tmp_names[0]; i++) {
    char *p = cli_join(dir, tmp_names[i]);
    unlink(p); free(p);
  }
  rmdir(dir);
  free(tmpl); free(self); free(out_alloc); free(input_dir);
  return rc;
}

int main(int argc, char **argv) {
  /* Internal modes are reserved only in worker shape
   * (mode word followed by its flags); anything else is
   * the sign CLI, run light before the mmap setup. */
  static const char *modes[] = {
    "bytes", "bytesNF", "stage1", "st", "ir", "analyze", "gen", "stub",
  };
  int worker_shape = 0;
  if (argc >= 3 && argv[2][0] == '-' && argv[2][1] == '-')
    for (size_t i = 0; i < sizeof modes / sizeof modes[0]; i++)
      if (strcmp(argv[1], modes[i]) == 0) worker_shape = 1;
  if (!worker_shape) return cli_main(argc, argv);
  /* File-backed by default: dirty heap pages evict to a
   * sparse temp file under memory pressure instead of
   * OOM-killing the worker (the sandbox has no swap/zram;
   * this is the same trick through the page cache).
   * SIGN_HEAP_ANON=1 forces anonymous memory. */
  sign_mem_base = MAP_FAILED;
  if (!getenv("SIGN_HEAP_ANON")) {
    char tmpl[1024];
    const char *dir = getenv("SIGN_HEAP_DIR");
    if (!dir) dir = ".";
    snprintf(tmpl, sizeof tmpl, "%s/.sign-heap-XXXXXX", dir);
    int fd = mkstemp(tmpl);
    if (fd >= 0) {
      unlink(tmpl);
      if (ftruncate(fd, MEM_SIZE) == 0) {
        sign_mem_base = mmap(NULL, MEM_SIZE, PROT_READ | PROT_WRITE,
                             MAP_SHARED, fd, 0);
      }
      close(fd);
    }
  }
  if (sign_mem_base == MAP_FAILED) {
    sign_mem_base = mmap(NULL, MEM_SIZE, PROT_READ | PROT_WRITE,
                         MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
  }
  if (sign_mem_base == MAP_FAILED) { perror("mmap"); return 1; }
  /* Sign recursion is deep; run on a large virtual stack. */
  pthread_attr_t attr;
  pthread_attr_init(&attr);
  pthread_attr_setstacksize(&attr, 2LL << 30);
  pthread_t th;
  char **args = calloc(argc + 1, sizeof(char *));
  for (int i = 0; i < argc; i++) args[i] = argv[i];
  if (pthread_create(&th, &attr, run, args) != 0) { perror("pthread_create"); return 1; }
  pthread_join(th, NULL);
  return 0;
}
