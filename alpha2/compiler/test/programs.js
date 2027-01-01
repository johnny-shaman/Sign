/**
 * 乱数で作るプログラム。random.js（解釈器と突き合わせる）と、sign/test/codegen.test.js（Sign で書いたコンパイラを突き合わせる）が使う。
 * kind は、Int だけの all（ふつう）・wide（口が 6〜8）・sums（足し上げ・掛け上げの再帰を、溢れの際の数で）と、文字と平らな並びの lists。
 * 再帰は、第1引数が 1 ずつ減る形か、並びを頭から食べる形だけ（必ず止まる）。
 * small は、小数の字面も混ぜるか。
 */
export function programs(seed, kind = "all", small = false) {
  let s = BigInt(seed) * 7919n + 17n;
  const rnd = (n) => {
    s = (s * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n);
    return Number((s >> 33n) % BigInt(n));
  };
  const pick = (xs) => xs[rnd(xs.length)];
  const INTS = ["0", "1", "2", "3", "5", "7", "10", "64", "100", "1000003", "4294967296", "9223372036854775807", "4611686018427387904"];
  const lit = () => (small && rnd(5) === 0 ? pick(["0.5", "1.5", "2.25", "0.1", "1000.125", "9007199254740992", "9007199254740993"]) : rnd(4) ? pick(INTS.slice(0, 9)) : pick(INTS));

  function expr(d, vars, fns) {
    const k = d <= 0 ? rnd(2) : rnd(13);
    if (k === 0 || (k === 1 && !vars.length)) return lit();
    if (k === 1) return pick(vars);
    const e = () => expr(d - 1, vars, fns);
    if (k < 7) return `(${e()} ${pick(["+", "-", "*", "/", "%", "+", "-"])} ${e()})`;
    if (k === 7) return `(${e()} ${pick(["<", "<=", ">", ">=", "="])} ${e()})`;
    if (k === 8) return `[${e()} ${pick(["&", "|", ";"])} ${e()}]`;
    if (k === 9) return `(${e()} ${pick(["<", "<="])} ${e()} ${pick(["<", "<="])} ${e()})`;
    if (k === 10) return `(0 - ${e()})`;
    if (!fns.length) return lit();
    const f = pick(fns);
    return `(${f.name} ${Array.from({ length: f.n }, (_, i) => (i || !f.rec ? e() : `${rnd(6)}`)).join(" ")})`;
  }
  function program() {
    const fns = [];
    let src = "";
    const n = 1 + rnd(4);
    for (let i = 0; i < n; i++) {
      const vars = ["a", "b", "c", "x", "d", "e", "g", "h"].slice(0, kind === "wide" ? 6 + rnd(3) : 1 + rnd(4));
      const f = { name: `f${i}`, n: vars.length, rec: rnd(2) === 1 };
      const d = 1 + rnd(3);
      const self = () => `(${f.name} (a - 1)${vars.slice(1).map(() => ` ${expr(1, vars, fns)}`).join("")})`;
      const tail = () => `${f.name} (a - 1)${vars.slice(1).map(() => ` ${expr(1, vars, fns)}`).join("")}`;
      const rows = [];
      if (f.rec) rows.push(`a < 1 : ${expr(d, vars, fns)}`);
      for (let j = rnd(3); j > 0; j--) rows.push(`${expr(1, vars, fns)} ${pick(["<", ">", "=", "<=", ">="])} ${expr(1, vars, fns)} : ${f.rec && rnd(3) === 0 ? tail() : expr(d, vars, fns)}`);
      if (f.rec) rows.push(pick([tail, () => `${self()} ${pick(["+", "-", "*"])} ${expr(d - 1, vars, fns)}`, () => `${expr(d - 1, vars, fns)} ${pick(["+", "-", "%"])} ${self()}`, () => `${self()} + ${self()}`])());
      else if (!rows.length || rnd(4)) rows.push(expr(d, vars, fns));
      src += `${f.name} : ${vars.join(" ")} ?\n${rows.map((r) => `\t${r}\n`).join("")}\n`;
      fns.push(f);
    }
    const one = fns.filter((f) => f.n === 1 && !f.rec);
    for (let i = 1 + rnd(4); i > 0; i--) {
      const f = pick(fns);
      src += one.length > 1 && rnd(3) === 0 ? `${pick(one).name} ${pick(one).name} ${lit()}\n` : `${f.name} ${Array.from({ length: f.n }, (_, i) => (i || !f.rec ? (rnd(3) ? lit() : `(0 - ${lit()})`) : `${rnd(7)}`)).join(" ")}\n`;
    }
    return src;
  }

  // 際の数を選びやすくした、足し上げの再帰。
  const EDGE = ["1", "2", "3", "9223372036854775807", "4611686018427387904", "4611686018427387903", "2147483648", "3037000500", "6000000000000000000", "0", ...(small ? ["9007199254740992", "9007199254740991", "4503599627370496", "4503599627370495", "0.5"] : [])];
  function sums() {
    const val = () => (rnd(3) ? pick(EDGE) : `(0 - ${pick(EDGE)})`);
    const term = () => pick([() => "b", () => "a", () => "c", val, () => "(0 - b)", () => "(b * a)", () => "(c + b)", () => "(b % 7)", () => "(0 - 1)", () => "(b / 3)"])();
    const next = () => `(f (a - 1) ${pick(["b", "c", "(0 - b)", "(b / 2)", "a"])} ${pick(["c", "b", "(c * 2)", "(0 - c)"])})`;
    const op = pick(["+", "*"]);
    const up = () => (rnd(2) ? `${term()} ${op} ${next()}` : `${next()} ${op} ${term()}`);
    const rows = [`a < 1 : ${pick([term, () => "b < 0"])()}`];
    for (let i = rnd(3); i > 0; i--) rows.push(`${pick(["b < 0", "b >= 0", "c > b", "(a % 2) = 0", "(a % 3) = 1", "0 <= b < 1000"])} : ${pick([up, up, () => next().slice(1, -1), term])()}`);
    rows.push(up());
    let src = `f : a b c ?\n${rows.map((r) => `\t${r}\n`).join("")}\n`;
    for (let i = 0; i < 6; i++) src += `f ${rnd(8)} ${val()} ${val()}\n`;
    return src;
  }

  // 文字と平らな並び。種類（i：数、c：文字、l：数の並び、s：文字列）を合わせて作る。
  const NAMES = { i: ["a", "b", "d"], c: ["p", "q"], l: ["xs", "ys"], s: ["s", "t"] };
  const point = { l: "i", s: "c" };
  function lists() {
    const fns = [];
    const small = () => pick(["0", "1", "2", "3", "4", "7", "10", "64"]);
    const text = () => "`" + Array.from({ length: 1 + rnd(5) }, () => pick([..."abcxyz -"])).join("") + "`";
    const term = { i: small, c: () => "\\" + pick([..."abcxyz,"]), l: () => `[${Array.from({ length: 2 + rnd(4) }, small).join(" ")}]`, s: text };
    /** 種類 k の式。vars は [名前 種類]、fns はもう書いた関数。 */
    function make(k, d, vars) {
      const mine = vars.filter((v) => v[1] === k);
      if (d <= 0 || rnd(6) === 0) return mine.length && rnd(4) ? pick(mine)[0] : term[k]();
      const go = (j) => make(j, d - 1, vars);
      const called = () => {
        const f = pick(fns.filter((g) => g.ret === k));
        return `(${f.name}${f.mouths.map((m, i) => ` ${i === f.rec ? `${rnd(5)}` : go(m)}`).join("")})`;
      };
      if (fns.some((g) => g.ret === k) && rnd(4) === 0) return called();
      if (rnd(9) === 0) return `[${go(k)} ${pick(["|", ";", "&"])} ${go(k)}]`;
      if (rnd(9) === 0) return `[(${go("i")} ${pick(["<", ">=", "="])} ${go("i")}) & ${go(k)}]`;
      if (rnd(12) === 0) return `[${go(pick(["l", "s"]))} & ${go(k)}]`;
      const w = pick(["l", "s"]);
      if (k === "i") {
        const r = rnd(9);
        if (r < 3) return `(${go("i")} ${pick(["+", "-", "*", "/", "%"])} ${go("i")})`;
        if (r === 3) return `(${go("i")} ${pick(["<", "<=", ">", "="])} ${go("i")})`;
        if (r < 6) return `||${pick([() => go(w), () => pick([...vars.filter((v) => v[1] === w).map((v) => v[0]), term[w]()])])()}||`;
        if (r === 6) return `(${go("c")} - ${go("c")})`;
        return at("l", d, vars);
      }
      if (k === "c") {
        const r = rnd(6);
        if (r === 0) return `(${go("c")} ${pick(["+", "-"])} ${rnd(4)})`;
        if (r === 1) return `(${go("c")} ${pick(["<", ">=", "="])} ${go("c")})`;
        return at("s", d, vars);
      }
      const r = rnd(12);
      if (r < 7) {
        // 文字列には、必ず在る文字列を1つ撒く。文字だけの並びは、compiler では定数が畳めたかどうかで、空白を挟んで書かれる。
        const spread = () => `~${go(k)}`;
        const parts = Array.from({ length: 1 + rnd(3) }, () => (rnd(2) ? spread() : go(point[k])));
        if (!parts.some((x) => x[0] === "~")) parts.splice(rnd(parts.length + 1), 0, spread());
        if (parts.length < 2) parts.push(go(point[k]));
        if (k === "s") parts[rnd(parts.length)] = `~${pick(vars.filter((v) => v[1] === "s" && v[0] !== "zs").map((v) => v[0]).concat(text()))}`;
        return `[${parts.join(" ")}]`;
      }
      if (r === 7) return `(${go(k)} ${pick(["==", "!="])} ${go(k)})`;
      const from = pick(vars.filter((v) => v[1] === k).map((v) => v[0]).concat(term[k]()));
      if (r < 10) return `(${from} ' [${index(d, vars)} ~ ${index(d, vars)}])`;
      return `(${from} ' ${index(d, vars)}~)`;
    }
    const index = (d, vars) => pick([() => `${rnd(5)}`, () => `${rnd(3)}`, () => `(${make("i", d - 1, vars)})`, () => "(0 - 1)"])().replace(/^\((\d+)\)$/, "$1").replace(/^\(([a-z])\)$/, "($1)");
    const at = (w, d, vars) => `(${pick([() => make(w, d - 1, vars), () => pick(vars.filter((v) => v[1] === w).map((v) => v[0]).concat(term[w]()))])()} ' ${index(d, vars)})`;
    const said = (k, vars) => (k === "i" ? `${make("i", 1, vars)} ${pick(["<", ">", "="])} ${make("i", 1, vars)}` : k === "c" ? `${make("c", 1, vars)} ${pick(["=", "<"])} ${make("c", 1, vars)}` : `||${make(k, 1, vars)}|| ${pick(["<", ">"])} ${rnd(5)}`);

    let src = "";
    for (let i = 0; i < 2; i++) if (rnd(3) === 0) src += `v${i} : ${term[["l", "s"][i]]()}\n`;
    const homes = [["v0", "l"], ["v1", "s"]].filter(([n]) => src.includes(`${n} :`));
    for (let i = 0, n = 1 + rnd(3); i < n; i++) {
      const f = { name: `f${i}`, ret: pick(["l", "s", "l", "s", "i", "c"]), mouths: [] };
      const vars = [...homes];
      const names = [];
      const used = { i: 0, c: 0, l: 0, s: 0 };
      const mouth = (k) => {
        f.mouths.push(k);
        names.push(NAMES[k][used[k]++]);
        vars.push([names[names.length - 1], k]);
      };
      const others = () => {
        for (let j = rnd(3); j > 0; j--) mouth(pick(["i", "c", "l", "s"]));
      };
      const shape = rnd(4);
      const rows = [];
      const d = 1 + rnd(2);
      if (shape === 0) {
        // 再帰しない
        others();
        if (!f.mouths.length) mouth(pick(["i", "l", "s"]));
        for (let j = rnd(3); j > 0; j--) rows.push(`${said(pick(f.mouths), vars)} : ${make(f.ret, d, vars)}`);
        rows.push(make(f.ret, d + 1, vars));
      } else {
        // 数を減らすか、並びを頭から食べる
        const eats = shape > 1 ? pick(["l", "s"]) : null;
        if (eats) {
          f.mouths.push(eats);
          names.push("[x ~zs]");
          vars.push(["x", point[eats]], ["zs", eats]);
        } else {
          f.rec = 0;
          mouth("i");
        }
        others();
        const next = () => `${f.name} ${eats ? "zs" : "(a - 1)"}${f.mouths.slice(1).map((k) => ` ${make(k, 1, vars)}`).join("")}`;
        const inner = () => {
          const parts = [`~(${next()})`, make(point[f.ret], d - 1, vars)];
          if (f.ret === "s") parts[1] = `~${pick(vars.filter((v) => v[1] === "s" && v[0] !== "zs").map((v) => v[0]).concat(text()))}`;
          if (rnd(3) === 0) parts.push(`~${make(f.ret, d - 1, vars)}`);
          return `[${(rnd(2) ? parts : parts.reverse()).join(" ")}]`;
        };
        const round = () => (point[f.ret] && rnd(3) ? inner() : f.ret === "i" && rnd(2) ? `(${next()}) ${pick(["+", "-", "*"])} ${make("i", d - 1, vars)}` : next());
        if (!eats) rows.push(`a < 1 : ${make(f.ret, d, vars)}`);
        else if (rnd(4)) rows.push(`!zs : ${make(f.ret, d, vars.filter((v) => v[0] !== "zs"))}`);
        for (let j = rnd(3); j > 0; j--) rows.push(`${said(pick(vars)[1], vars)} :${rnd(2) ? `\n\t\t${round()}` : ` ${make(f.ret, d, vars)}`}`);
        rows.push(round());
      }
      src += `${f.name} : ${names.join(" ")} ?\n${rows.map((r) => `\t${r}\n`).join("")}\n`;
      fns.push(f);
    }
    for (let i = 2 + rnd(4); i > 0; i--) {
      const f = pick(fns);
      src += rnd(4) ? `${f.name}${f.mouths.map((m, j) => ` ${j === f.rec ? rnd(6) : make(m, rnd(2), homes)}`).join("")}\n` : `${make(pick(["l", "s"]), 2, homes)}\n`;
    }
    return src;
  }
  return { sums, lists }[kind] || program;
}
