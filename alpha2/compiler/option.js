/** option.ms を、Sign の読む段（resolve）で読む。欄は構造体、[`a` `b`] は字面の並び。 */
import fs from "node:fs";
import { resolve } from "../javascript/resolve.js";
import { NotYet } from "./types.js";

export function readOption(file = new URL("./option.ms", import.meta.url)) {
  const { rows, lineOf } = resolve(fs.readFileSync(file, "utf8"));
  const atom = (t) => (t.type === "atom" && t.core.c === "lit" ? t.core.text.replace(/^`|`$/g, "") : t.type === "atom" && t.core.c === "bracket" ? rowOf(t.core.rows[0]) : null);
  const rowOf = (row) => {
    const [t] = row.terms || [];
    if (row.type !== "seq") throw new NotYet("option.ms のこの行", lineOf(row));
    if (row.terms.length === 1 && t.core && t.core.c === "indent") return fields(t.core.rows);
    return row.terms.flatMap((x) => atom(x) ?? []);
  };
  const fields = (rs) => Object.fromEntries(rs.map((r) => [r.left.terms[0].core.name, rowOf(r.right)]));
  const { option } = fields(rows.filter((r) => r.type === "op" && r.sym === ":"));
  const layer = Number(option.layer?.[0] ?? 4);
  if (![0, 1, 2, 3, 4].includes(layer)) throw new NotYet(`option.ms の \`layer : ${option.layer[0]}\`（0〜4 の数）`);
  return { target: option.target[0], layer, host: (option.host && option.host[process.platform]) || [], targets: option.targets };
}
