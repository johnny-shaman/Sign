import { Core } from "../src/core.js";

// Sub-path rewriting in the theory core: a declared
// equality between two paths is a rewrite rule, so it
// holds inside any larger path that contains it — and
// the rules are completed over their critical pairs, so
// an equality reachable only by rewriting a shared
// sub-path one way and the rest another is still seen.
const core = new Core();
const a = core.node();
const b = core.node();
const c = core.node();
const d = core.node();

const f = core.arrow({ head: "f" }, a, b);
const g = core.arrow({ head: "g" }, b, c);
const h = core.arrow({ head: "h" }, a, c);
const k = core.arrow({ head: "k" }, c, d);
const p = core.arrow({ head: "p" }, a, b);
const q = core.arrow({ head: "q" }, a, b);
const r = core.arrow({ head: "r" }, b, c);
const s = core.arrow({ head: "s" }, a, c);

const program = [
  "`部分パス書き換えの例：理論コア (core.ts) の呼び出し`",
  "f g h k p q r s は core.arrow で作った原始の矢",
  "core.declareEqual(core.compose(f, g), h)",
  "core.declareEqual(p, q)",
  "core.declareEqual(core.compose(q, r), s)",
].join("\n");

console.log("--- program ---");
console.log(program);
console.log("--- values (値の段) ---");
const show = (label: string, left: Parameters<Core["equal"]>[0], right: Parameters<Core["equal"]>[1]): void => {
  console.log(`${label}  =>  ${core.equal(left, right)}`);
};
show("equal(compose(f, g), h) 宣言の前", core.compose(f, g), h);
core.declareEqual(core.compose(f, g), h);
show("equal(compose(f, g), h) 宣言の後", core.compose(f, g), h);
show("equal(compose(compose(f, g), k), compose(h, k))", core.compose(core.compose(f, g), k), core.compose(h, k));
core.declareEqual(p, q);
core.declareEqual(core.compose(q, r), s);
show("equal(compose(p, r), s) 補完で見える", core.compose(p, r), s);
show("equal(h, s) 宣言に無い", h, s);
