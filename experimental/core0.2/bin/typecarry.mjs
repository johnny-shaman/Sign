// Driver side of type carry: read the pin library named
// by option.ms types.library, check pin freshness against
// the current .sn/.st pair (.st = the same-name test file,
// evaluated by the same evaluator; a type-collection
// proxy), and render asserted pins as internal pin lines
// the native worker consumes. The test file itself is
// never fed to the worker as a type header.
// Stale, open, disabled, or out-of-scope pins assert
// nothing and are named in the ledger.
export function sourceHashOf(sn, st) {
  let h = 0x811c9dc5;
  const text = `${sn}\0${st}`;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

const FIELDS = ["seat","mouths","tests","arity","covered","branchesClosed","conflicted","failingTest","asserted","reasons","source"];
const list = (t) => [...t.matchAll(/`([^`]*)`/gu)].map((m) => m[1]);

export function parsePinLibrary(text) {
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  if (lines[0]?.trim() !== "#typepins:") throw new Error("typecarry: pin library starts with #typepins:");
  const pins = []; let cur = null, name = "";
  const flush = () => {
    if (!cur) return;
    for (const f of FIELDS) if (cur[f] === undefined) throw new Error(`typecarry: pin ${name} missing field ${f}`);
    pins.push({ name, seat: list(cur.seat)[0], asserted: cur.asserted === "true",
      sourceHash: list(cur.source)[0] ?? "", reasons: list(cur.reasons) });
    cur = null;
  };
  for (const line of lines.slice(1)) {
    const indent = line.match(/^[ \t]*/u)[0].replace(/\t/gu, "  ").length;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/u.exec(line.trim());
    if (!m) throw new Error(`typecarry: unreadable pin library line: ${line.trim()}`);
    const [, key, rest] = m;
    if (indent <= 2 && rest === "") { flush(); name = key; cur = {}; }
    else if (cur && rest !== "") {
      if (!FIELDS.includes(key)) throw new Error(`typecarry: unknown pin field ${key}`);
      cur[key] = rest;
    } else throw new Error(`typecarry: unreadable pin library line: ${line.trim()}`);
  }
  flush();
  return pins;
}

/** Returns { stLines, ledger }: internal pin lines for fresh
 *  asserted pins in scope, named reasons for the rest. */
export function carriedStLines(pins, option, freshHash) {
  const stLines = [], ledger = [];
  for (const pin of pins) {
    if (option?.enable === false) { ledger.push(`${pin.name}: type carry disabled in option.ms (carried untyped into AOT)`); continue; }
    if (option?.scope !== undefined && !option.scope.includes(pin.name)) { ledger.push(`${pin.name}: outside option.ms types scope (carried untyped into AOT)`); continue; }
    if (pin.sourceHash !== freshHash) { ledger.push(`${pin.name}: stale pin (source changed since observation; carried untyped into AOT)`); continue; }
    if (!pin.asserted) { ledger.push(`${pin.name}: open pin asserts nothing — ${pin.reasons.join("; ") || "proposition still open"}`); continue; }
    // The pin seat may carry a length bound
    // (`[Int ~Int]@>=2`, snir-pin-length-seat 区切り4d);
    // the selfhost worker's pin line reads the plain
    // vessel seat only, so the bound drops here and the
    // length assert stands on the SNIR direct route
    // alone (pin-length-seat-selfhost-parity, named
    // open). The library text keeps the bound.
    stLines.push(`${pin.name} : ${pin.seat.replace(/@>=?\d+/g, "")}`);
  }
  return { stLines, ledger };
}
