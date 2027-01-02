/**
 * 計測の核。同じ計算を Sign（alpha2 の綴り）と C で書いて並べる。
 * C の側は 64 bit の整数で書いてあり、double() が、プレフィックスの無い数と同じ倍精度の浮動小数点に読み替える（器の番地と大きさは整数のまま）。
 * C の側は、clang が回る輪の外へ計算を出したり閉じた式にしたりする所にだけ、空の asm の壁を置いてある（note に書いた）。
 */
const loops = (head, step, start) => `inner : ${head} ?\n\tj < 1 : acc\n\t${step}\n\nouter : i acc ?\n\ti < 1 : acc\n\touter (i - 1) (${start})\n\n`;
const build = "build : n ?\n\tn > 0 : [n (build (n - 1))]\n\n";
const itXs = "it : k xs acc ?\n\tk < 1 : acc\n\tit (k - 1) xs (acc + (f xs))\n\n";
const it = (body) => `it : k acc ?\n\tk < 1 : acc\n\tit (k - 1) (acc + ${body})\n\n`;
const len = "len : [x ~xs] ?\n\txs : 1 + (len xs)\n\t1\n\n";
const thisS = "this :\n\tfoo : 1\n\tbar : 2\n\n";
const txt = "abcdefghij".repeat(50);

const head = "#include <stdio.h>\n#include <stdlib.h>\n#include <string.h>\n";
const main = (expr, fmt = "%ld") => `int main(int argc, char **argv) { (void)argc; long n = strtol(argv[1], 0, 10); printf("${fmt}\\n", ${expr}); return 0; }\n`;
const cList = `typedef struct Node { long x; struct Node *next; } Node;
static Node *build(long n) { if (n < 1) return 0; Node *p = malloc(sizeof *p); p->x = n; p->next = build(n - 1); return p; }
`;
const wall = (x) => `__asm__ volatile("" : "+r"(${x}));`;

/** 整数で書いた核の C を、数を double で持つ物にする。 */
export const double = (c) => c
  .replace(/\blong\b/g, "double")
  .replace(/double n = strtol/, "long n = strtol").replace(/for \(double i = 0/g, "for (long i = 0")
  .replace(/%ld/g, "%.0f").replace(/%f/g, "%.0f")
  .replace(/gcd\(b, a % b\)/, "gcd(b, fmod(a, b))").replace(/acc % 1000003/, "fmod(acc, 1000003)")
  .replace("#include <stdio.h>\n", "#include <stdio.h>\n#include <math.h>\n");

export const KERNELS = [
  {
    id: "fib", what: "fib 35（二重の再帰）", size: 35, zero: 0, want: "9227465",
    sign: (n) => `fib : n ?\n\tn < 2 : n\n\t(fib (n - 1)) + (fib (n - 2))\n\nfib ${n}\n`,
    c: head + "static long fib(long n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }\n" + main("fib(n)"),
  },
  {
    id: "gcd", what: "gcd の輪（% と 0 除算の検査）", size: 1000, want: "6065152",
    sign: (n) => "gcd : a b ?\n\tb = 0 : a\n\tgcd b (a % b)\n\n" + loops("i j acc", "inner i (j - 1) (acc + (gcd (i * 7919) ((j * 104729) + i)))", "inner i 1000 acc") + `outer ${n} 0\n`,
    c: head + `static long gcd(long a, long b) { return b == 0 ? a : gcd(b, a % b); }
static long inner(long i, long j, long acc) { return j < 1 ? acc : inner(i, j - 1, acc + gcd(i * 7919, j * 104729 + i)); }
static long outer(long i, long acc) { return i < 1 ? acc : outer(i - 1, inner(i, 1000, acc)); }
` + main("outer(n, 0)"),
  },
  {
    id: "compose", what: "合成 inc dbl を回す", size: 5000, want: "791016",
    sign: (n) => "inc : x ? x + 1\ndbl : x ? x * 2\n" + loops("j acc", "inner (j - 1) (inc dbl (acc % 1000003))", "inner 1000 acc") + `outer ${n} 0\n`,
    c: head + `static long inc(long x) { return x + 1; }
static long dbl(long x) { return x * 2; }
static long inner(long j, long acc) { return j < 1 ? acc : inner(j - 1, dbl(inc(acc % 1000003))); }
static long outer(long i, long acc) { return i < 1 ? acc : outer(i - 1, inner(1000, acc)); }
` + main("outer(n, 0)"),
  },
  {
    id: "sum", what: "器を再帰で足す（500 要素）", size: 20000, want: "2505000000",
    sign: (n) => build + "f : [x ~xs] ?\n\tx : x + (f xs)\n\t0\n\n" + itXs + `it ${n} (build 500) 0\n`,
    c: head + cList + `static long f(const Node *xs) { return xs ? xs->x + f(xs->next) : 0; }
static long it(long k, const Node *xs, long acc) { if (k < 1) return acc; ${wall("xs")} return it(k - 1, xs, acc + f(xs)); }
` + main("it(n, build(500), 0)"), note: "xs に壁",
  },
  {
    id: "fold", what: "畳み [+] xs~（500 要素）", size: 20000, want: "2495000000",
    sign: (n) => build + "f : [x ~xs] ? [+] xs~\n" + itXs + `it ${n} (build 500) 0\n`,
    c: head + cList + `static long f(const Node *xs) { long s = 0; for (const Node *p = xs->next; p; p = p->next) s += p->x; return s; }
static long it(long k, const Node *xs, long acc) { if (k < 1) return acc; ${wall("xs")} return it(k - 1, xs, acc + f(xs)); }
` + main("it(n, build(500), 0)"), note: "xs に壁",
  },
  {
    id: "pairs", what: "組の器を ' 0 で読む（500 組）", size: 20000, want: "2505000000",
    sign: (n) => "build : n ?\n\tn > 0 : (~[n n]) (build (n - 1))\n\nf : [x ~xs] ?\n\txs : (x ' 0) + (f xs)\n\tx ' 0\n\n" + itXs + `it ${n} (build 500) 0\n`,
    c: head + `typedef struct P { long a, b; struct P *next; } P;
static P *build(long n) { if (n < 1) return 0; P *p = malloc(sizeof *p); p->a = n; p->b = n; p->next = build(n - 1); return p; }
static long f(const P *xs) { return xs->next ? xs->a + f(xs->next) : xs->a; }
static long it(long k, const P *xs, long acc) { if (k < 1) return acc; ${wall("xs")} return it(k - 1, xs, acc + f(xs)); }
` + main("it(n, build(500), 0)"), note: "xs に壁",
  },
  {
    id: "fields", what: "構造体の欄を口を通して読む", size: 5000, want: "15000000",
    sign: (n) => thisS + "rd : s ? (s ' foo) + (s ' bar)\n" + loops("j acc", "inner (j - 1) (acc + (rd this))", "inner 1000 acc") + `outer ${n} 0\n`,
    c: head + `typedef struct { long foo, bar; } S;
static const S this_ = {1, 2};
static long rd(const S *s) { return s->foo + s->bar; }
static long inner(long j, long acc) { if (j < 1) return acc; const S *p = &this_; ${wall("p")} return inner(j - 1, acc + rd(p)); }
static long outer(long i, long acc) { return i < 1 ? acc : outer(i - 1, inner(1000, acc)); }
` + main("outer(n, 0)"), note: "構造体の番地に壁",
  },
  {
    id: "guard", what: "構造体の欄（C も、在るかを確かめる）", size: 5000, want: "15000000",
    sign: (n) => thisS + "rd : s ? (s ' foo) + (s ' bar)\n" + loops("j acc", "inner (j - 1) (acc + (rd this))", "inner 1000 acc") + `outer ${n} 0\n`,
    c: head + `typedef struct { long foo; int hasFoo; long bar; int hasBar; } S;
static const S this_ = {1, 1, 2, 1};
static int rd(const S *s, long *out) {
  if (!s) return 0;
  if (s->hasFoo) { *out = s->hasBar ? s->foo + s->bar : s->foo; return 1; }
  if (s->hasBar) { *out = s->bar; return 1; }
  return 0;
}
static long inner(long j, long acc) { if (j < 1) return acc; const S *p = &this_; ${wall("p")} long v; if (rd(p, &v)) acc = acc + v; return inner(j - 1, acc); }
static long outer(long i, long acc) { return i < 1 ? acc : outer(i - 1, inner(1000, acc)); }
` + main("outer(n, 0)"), note: "構造体の番地に壁。片方が無ければ、在る方",
  },
  {
    id: "join", what: "構造体を撒いて作り直す", size: 600, want: "301500000",
    sign: (n) => thisS + loops("j acc", "inner (j - 1) (acc + (([\n\tfoo : j\n\tthis~\n] ' foo) + ([\n\tfoo : j\n\tthis~\n] ' bar)))", "inner 1000 acc") + `outer ${n} 0\n`,
    c: head + `typedef struct { long foo, bar; } S;
static const S this_ = {1, 2};
static long inner(long j, long acc) { if (j < 1) return acc; S t = this_, u = this_; t.foo = j; u.foo = j; __asm__ volatile("" : : "r"(&t), "r"(&u) : "memory"); return inner(j - 1, acc + t.foo + u.bar); }
static long outer(long i, long acc) { return i < 1 ? acc : outer(i - 1, inner(1000, acc)); }
` + main("outer(n, 0)"), note: "作った2つに壁",
  },
  {
    id: "walk", what: "文字列を辿る（500 文字）", size: 20000, want: "10000000",
    sign: (n) => len + "txt : [`" + txt + "`]\n" + it("(len txt)") + `it ${n} 0\n`,
    c: head + `static const char txt[] = "${txt}";
static long len(const char *s) { return s[1] ? 1 + len(s + 1) : 1; }
static long it(long k, long acc) { if (k < 1) return acc; const char *p = txt; ${wall("p")} return it(k - 1, acc + len(p)); }
` + main("it(n, 0)"), note: "文字列の番地に壁",
  },
  {
    id: "string", what: "文字列を並べて作り、長さを測る", size: 400, want: "200000",
    sign: (n) => len + "mk : n ?\n\tn < 2 : `ab`\n\t`ab` (mk (n - 1))\n\n" + it("(len (mk 250))") + `it ${n} 0\n`,
    c: head + `static long len(const char *s) { return s[1] ? 1 + len(s + 1) : 1; }
static char *mk(long n) { if (n < 2) { char *s = malloc(3); memcpy(s, "ab", 3); return s; }
  char *r = mk(n - 1); size_t m = strlen(r); char *s = malloc(m + 3); s[0] = 'a'; s[1] = 'b'; memcpy(s + 2, r, m + 1); free(r); return s; }
static long it(long k, long acc) { if (k < 1) return acc; char *s = mk(250); ${wall("s")} long l = len(s); free(s); return it(k - 1, acc + l); }
` + main("it(n, 0)"), note: "malloc と memcpy で繋ぐ。作った文字列に壁",
  },
  {
    id: "float", what: "小数の輪 acc + x * x", size: 5000, want: "417291875000",
    sign: (n) => "inner : j x acc ?\n\tj < 1 : acc\n\tinner (j - 1) (x + 0.5) (acc + (x * x))\n\nouter : i acc ?\n\ti < 1 : acc\n\touter (i - 1) (inner 1000 0.5 acc)\n\n" + `outer ${n} 0.0\n`,
    c: head + `static double inner(long j, double x, double acc) { return j < 1 ? acc : inner(j - 1, x + 0.5, acc + x * x); }
static double outer(long i, double acc) { return i < 1 ? acc : outer(i - 1, inner(1000, 0.5, acc)); }
` + main("outer(n, 0.0)", "%f"),
  },
];

/** 上の器の核は、C の側が連結リスト。Sign の器は隣り合って並ぶので、C も配列にした物と並べる（C は溢れを見ないので、SIMD にできる）。 */
const flat = (id, type, fill, f) => {
  const k = KERNELS.find((x) => x.id === id);
  KERNELS.push({
    ...k, id: `${id}[]`, note: "配列。端の番地に壁",
    c: head + `${type}
static long f(const T *p, const T *e) { ${f} }
static long it(long k, const T *p, const T *e, long acc) { if (k < 1) return acc; ${wall("p")} return it(k - 1, p, e, acc + f(p, e)); }
` + `int main(int argc, char **argv) { (void)argc; long n = strtol(argv[1], 0, 10); T *a = malloc(500 * sizeof *a); for (long i = 0; i < 500; i++) { ${fill} } printf("%ld\\n", it(n, a, a + 500, 0)); return 0; }\n`,
  });
};
flat("sum", "typedef long T;", "a[i] = 500 - i;", "return p < e ? *p + f(p + 1, e) : 0;");
flat("fold", "typedef long T;", "a[i] = 500 - i;", "long s = 0; for (p++; p < e; p++) s += *p; return s;");
flat("pairs", "typedef struct { long a, b; } T;", "a[i].a = a[i].b = 500 - i;", "return p + 1 < e ? p->a + f(p + 1, e) : p->a;");
