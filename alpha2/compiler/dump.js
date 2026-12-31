// 型の付いた木を字で見る（試し用の道具）。
import { showType } from "./types.js";
const at = (x) => (x.a === "v" ? `%${x.p.id}${x.p.nw ? "*" : ""}` : x.a === "l" ? `&${x.label}+${x.off}` : String(x.v));
const D = (d) => (d.d === "fn" ? `fn(${d.stages.map((s) => s.f.name).join(" ")})` : `${d.p.map(at).join(" ")} : ${showType(d.t)}`);
export function dump(n, pad = "") {
  switch (n.n) {
    case "val": return `${pad}${n.me ? "val? " : "val "}${D(n.d)}\n`;
    case "void": return `${pad}!_\n`;
    case "fn": return `${pad}${D(n.d)}\n`;
    case "stop": return `${pad}stop ${n.why}\n`;
    case "cut":
    case "note": return `${pad}${n.n} ${n.id}\n`;
    case "build": return `${pad}build ${showType(n.t)}\n` + n.items.map((it) => (it.e ? `${pad}  ~\n${dump(it.e, pad + "    ")}` : `${pad}  ${it.p.map(at).join(" ")}\n`)).join("");
    case "bind": return `${pad}${n.x.map((p) => `%${p.id}`).join(" ")} = ${"\n" + dump(n.e, pad + "      ")}${dump(n.k, pad)}${n.a ? `${pad}else\n${dump(n.a, pad + "  ")}` : ""}`;
    default: return `${pad}${n.n} ${n.op || (n.spec ? n.spec.name + "#" + n.spec.id : n.name)}${n.mv ? "?" : ""} ${n.args.map(at).join(" ")}${n.k !== undefined ? ` k=${n.k}` : ""}${n.off !== undefined ? ` off=${n.off}` : ""}\n`;
  }
}
