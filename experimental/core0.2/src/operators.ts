/**
 * The operator table, generated from lib/operators.sn by
 * bin/make-operators.mjs — do not edit by hand. The table's
 * home is the Sign structure in operators.sn (2026-12-12
 * separation); the reader derives its tiers, names, and
 * families from this data. A test parses operators.sn and
 * checks this table against it, so the two cannot drift.
 */

export interface OperatorRow {
  readonly spelling: string;
  readonly tier: number;
  readonly assoc: "left" | "right";
  readonly arrow: string;
  /** Equality family: right-associative chain (2026-12-04). */
  readonly chain: boolean;
  /** Point-free reads as a plain two-argument function (R32). */
  readonly plain: boolean;
  /** The tier-12 range family. */
  readonly range: boolean;
}

export const OPERATOR_TABLE: readonly OperatorRow[] = [
  { spelling: ":", tier: 2, assoc: "right", arrow: "define", chain: false, plain: false, range: false },
  { spelling: "?", tier: 3, assoc: "right", arrow: "lambda", chain: false, plain: false, range: false },
  { spelling: "#", tier: 4, assoc: "right", arrow: "output", chain: false, plain: true, range: false },
  { spelling: ";", tier: 5, assoc: "left", arrow: "xor", chain: false, plain: false, range: false },
  { spelling: "|", tier: 6, assoc: "left", arrow: "or", chain: false, plain: false, range: false },
  { spelling: "&", tier: 7, assoc: "left", arrow: "and", chain: false, plain: false, range: false },
  { spelling: "==", tier: 8, assoc: "left", arrow: "equal", chain: true, plain: false, range: false },
  { spelling: "!==", tier: 8, assoc: "left", arrow: "xnot_equal", chain: true, plain: true, range: false },
  { spelling: ",", tier: 9, assoc: "right", arrow: "product", chain: false, plain: false, range: false },
  { spelling: "~+", tier: 12, assoc: "left", arrow: "range_arithmetic", chain: false, plain: false, range: true },
  { spelling: "~-", tier: 12, assoc: "left", arrow: "range_arithmetic_rev", chain: false, plain: false, range: true },
  { spelling: "~*", tier: 12, assoc: "left", arrow: "range_geometric", chain: false, plain: false, range: true },
  { spelling: "~/", tier: 12, assoc: "left", arrow: "range_geometric_rev", chain: false, plain: false, range: true },
  { spelling: "~^", tier: 12, assoc: "left", arrow: "range_power", chain: false, plain: false, range: true },
  { spelling: "~", tier: 12, assoc: "left", arrow: "range", chain: false, plain: false, range: true },
  { spelling: "<", tier: 13, assoc: "left", arrow: "less", chain: false, plain: false, range: false },
  { spelling: "<=", tier: 13, assoc: "left", arrow: "less_equal", chain: false, plain: false, range: false },
  { spelling: "=", tier: 13, assoc: "left", arrow: "assign_equal", chain: true, plain: false, range: false },
  { spelling: "!=", tier: 13, assoc: "left", arrow: "not_equal", chain: true, plain: true, range: false },
  { spelling: ">=", tier: 13, assoc: "left", arrow: "more_equal", chain: false, plain: false, range: false },
  { spelling: ">", tier: 13, assoc: "left", arrow: "more", chain: false, plain: false, range: false },
  { spelling: "+", tier: 14, assoc: "left", arrow: "add", chain: false, plain: false, range: false },
  { spelling: "-", tier: 14, assoc: "left", arrow: "sub", chain: false, plain: false, range: false },
  { spelling: "*", tier: 15, assoc: "left", arrow: "mul", chain: false, plain: false, range: false },
  { spelling: "/", tier: 15, assoc: "left", arrow: "div", chain: false, plain: false, range: false },
  { spelling: "%", tier: 15, assoc: "left", arrow: "mod", chain: false, plain: false, range: false },
  { spelling: "^", tier: 16, assoc: "right", arrow: "pow", chain: false, plain: false, range: false },
  { spelling: "'", tier: 18, assoc: "left", arrow: "get_prop", chain: false, plain: true, range: false },
  { spelling: "@", tier: 18, assoc: "right", arrow: "get_at", chain: false, plain: true, range: false },
  { spelling: "<<", tier: 19, assoc: "left", arrow: "bit_shift_left", chain: false, plain: true, range: false },
  { spelling: ">>", tier: 19, assoc: "left", arrow: "bit_shift_right", chain: false, plain: true, range: false },
  { spelling: "||", tier: 20, assoc: "left", arrow: "bit_or", chain: false, plain: false, range: false },
  { spelling: ";;", tier: 21, assoc: "left", arrow: "bit_xor", chain: false, plain: false, range: false },
  { spelling: "&&", tier: 22, assoc: "left", arrow: "bit_and", chain: false, plain: false, range: false },
];
