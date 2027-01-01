/** 倍精度の浮動小数点の、JavaScript に無い計算。解釈器とコンパイラで同じ物を使う。 */
/** 冪。指数が整数なら、分数のまま計算して1度だけ丸める（コンパイルした物と同じ答え）。0 の負の冪と、負の底の整数でない冪は NaN。 */
export function power(a, b) {
  if (a === 0 && b < 0) return NaN;
  if (!Number.isInteger(b) || Math.abs(b) > 4096 || !Number.isFinite(a) || a === 0) return a ** b;
  let [m, e] = [Math.abs(a), 0];
  for (; !Number.isInteger(m); e--) m *= 2;
  const n = Math.abs(b);
  const [p, q] = [BigInt(m) ** BigInt(n), 1n << BigInt(-e * n)];
  const r = b < 0 ? nearest(q, p) : nearest(p, q);
  return a < 0 && n % 2 ? -r : r;
}

/** 整数 p / q に最も近い Float。 */
function nearest(p, q) {
  const size = (x) => x.toString(16).length * 4;
  const s = size(q) - size(p) + 72;
  const [u, v] = s > 0 ? [p << BigInt(s), q] : [p, q << BigInt(-s)];
  const top = Number((u / v) | (u % v ? 1n : 0n));
  // 2 の冪は、1度に掛けると外へ出るので、分けて掛ける。
  const half = Math.trunc(-s / 2);
  return top * 2 ** half * 2 ** (-s - half);
}
