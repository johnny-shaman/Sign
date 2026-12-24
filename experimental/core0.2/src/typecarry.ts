/**
 * Type carry (2026-12-24 ruling): the interpreter is
 * dynamically typed; types are observed by running *.st
 * tests and pinned. The pins travel as a library of their
 * own — a Sign-structure text, like option.ms is — and
 * option.ms manages whether and where they apply:
 *
 *   #option:
 *     types:
 *       library: `pins.ms`
 *       enable: true
 *       scope: [`f`]
 *
 * The pin library holds, per name: the seat shape, the
 * mouth kinds it states, the tests it came from, and the
 * coverage conditions under which it may assert. A pin
 * whose proposition is still open (uncovered, branch open,
 * conflicting pins, a failing test, no asserted surface)
 * is carried in the library with its reasons named and
 * asserts nothing. option.ms enable/scope only narrows
 * what may assert; it never promotes an open pin.
 *
 * AOT consumes the result as the same header map
 * compileProgram already takes (assertedMouths), so the
 * carry ends in consumption, not in a file nobody reads.
 */
import type { AssertedKind, HeaderSig } from "./syntax.js";
import type { StPin } from "./sttest.js";

export type { StPin };

/** option.ms `types:` declaration, as bin/metasign.mjs
 *  parses it. Absent scope means every name in the
 *  library; absent enable means enabled. */
export interface TypeCarryOption {
  readonly library?: string;
  readonly enable?: boolean;
  readonly scope?: readonly string[];
}

export interface TypeCarryResult {
  readonly header: ReadonlyMap<string, HeaderSig>;
  /** Names that assert nothing, with the reason named:
   *  disabled, out of scope, open pin, unpinned. */
  readonly ledger: readonly string[];
}

// --- mouth kind spelling -----------------------------------
// scalar | unknown | record(<kind>) |
// shapes(<len>:<kind>,<kind>;<len>:...;tail=<kind>)

export function printKind(kind: AssertedKind): string {
  switch (kind.t) {
    case "scalar": return "scalar";
    case "unknown": return "unknown";
    case "record": return `record(${printKind(kind.elem)})`;
    case "shapes": {
      const alts = kind.alts.map((a) => `${a.len}:${a.pos.map(printKind).join(",")}`);
      if (kind.tail !== undefined) alts.push(`tail=${printKind(kind.tail)}`);
      return `shapes(${alts.join(";")})`;
    }
  }
}

export function parseKind(text: string): AssertedKind {
  let i = 0;
  const fail = (): never => { throw new Error(`typecarry: unreadable mouth kind: ${text}`); };
  const parse = (): AssertedKind => {
    if (text.startsWith("scalar", i)) { i += 6; return { t: "scalar" }; }
    if (text.startsWith("unknown", i)) { i += 7; return { t: "unknown" }; }
    if (text.startsWith("record(", i)) {
      i += 7;
      const elem = parse();
      if (text[i] !== ")") fail();
      i++;
      return { t: "record", elem };
    }
    if (text.startsWith("shapes(", i)) {
      i += 7;
      const alts: { len: number; pos: AssertedKind[] }[] = [];
      let tail: AssertedKind | undefined;
      for (;;) {
        if (text.startsWith("tail=", i)) { i += 5; tail = parse(); }
        else {
          const m = /^(\d+):/u.exec(text.slice(i));
          if (m === null) fail();
          i += (m as RegExpExecArray)[0].length;
          const pos: AssertedKind[] = [];
          const len = Number((m as RegExpExecArray)[1]);
          for (let k = 0; k < len; k++) {
            if (k > 0) { if (text[i] !== ",") fail(); i++; }
            pos.push(parse());
          }
          alts.push({ len, pos });
        }
        if (text[i] === ";") { i++; continue; }
        if (text[i] === ")") { i++; break; }
        fail();
      }
      return tail === undefined ? { t: "shapes", alts } : { t: "shapes", alts, tail };
    }
    return fail();
  };
  const kind = parse();
  if (i !== text.length) fail();
  return kind;
}

// --- pin library text --------------------------------------
// #typepins:
//   f:
//     seat: `[Int ~Int] -> Int`
//     mouths: [`record(scalar)`]
//     tests: [`f [1 2 3] == 6`]
//     arity: 1
//     covered: true
//     branchesClosed: true
//     conflicted: false
//     failingTest: false
//     asserted: true
//     reasons: []
//
// One writing: names as string literals, as in option.ms.
// An unknown field is a loud refusal, never ignored.

const PIN_FIELDS = ["seat", "mouths", "tests", "arity", "covered",
  "branchesClosed", "conflicted", "failingTest", "asserted", "reasons", "source"];

function quoted(text: string): string {
  if (/[`\n\r]/u.test(text)) {
    throw new Error(`typecarry: pin library cannot carry text with backtick/newline: ${text}`);
  }
  return `\`${text}\``;
}

export function serializePinLibrary(pins: readonly StPin[]): string {
  const lines = ["#typepins:"];
  for (const pin of pins) {
    lines.push(`\t${pin.name}:`);
    lines.push(`\t\tseat: ${quoted(pin.seat)}`);
    lines.push(`\t\tmouths: [${pin.mouths.map((m) => quoted(m === undefined ? "-" : printKind(m))).join(" ")}]`);
    lines.push(`\t\ttests: [${pin.tests.map(quoted).join(" ")}]`);
    lines.push(`\t\tarity: ${pin.arity}`);
    lines.push(`\t\tcovered: ${pin.covered}`);
    lines.push(`\t\tbranchesClosed: ${pin.branchesClosed}`);
    lines.push(`\t\tconflicted: ${pin.conflicted}`);
    lines.push(`\t\tfailingTest: ${pin.failingTest}`);
    lines.push(`\t\tasserted: ${pin.asserted}`);
    lines.push(`\t\tsource: ${quoted(pin.sourceHash)}`);
    lines.push(`\t\treasons: [${pin.openReasons.map(quoted).join(" ")}]`);
  }
  return `${lines.join("\n")}\n`;
}

function unquoteList(text: string, field: string): string[] {
  const inner = text.trim();
  if (!inner.startsWith("[") || !inner.endsWith("]")) {
    throw new Error(`typecarry: ${field} is a list, got: ${text}`);
  }
  return [...inner.matchAll(/`([^`]*)`/gu)].map((m) => m[1] as string);
}

export function parsePinLibrary(text: string): StPin[] {
  const lines = text.split("\n").filter((l) => l.trim() !== "" && !l.trimStart().startsWith("`"));
  if (lines[0]?.trim() !== "#typepins:") {
    throw new Error("typecarry: pin library starts with #typepins:");
  }
  const pins: StPin[] = [];
  let cur: Record<string, string> | undefined;
  let name = "";
  const flush = (): void => {
    if (cur === undefined) return;
    for (const f of PIN_FIELDS) {
      if (cur[f] === undefined) throw new Error(`typecarry: pin ${name} missing field ${f}`);
    }
    const bool = (f: string): boolean => {
      if (cur?.[f] !== "true" && cur?.[f] !== "false") {
        throw new Error(`typecarry: pin ${name} ${f} is true or false, got: ${cur?.[f]}`);
      }
      return cur[f] === "true";
    };
    const seat = unquoteList(`[${cur["seat"]}]`, "seat")[0];
    if (seat === undefined) throw new Error(`typecarry: pin ${name} seat is a string literal`);
    pins.push({
      name,
      seat,
      mouths: unquoteList(cur["mouths"] as string, "mouths")
        .map((m) => (m === "-" ? undefined : parseKind(m))),
      tests: unquoteList(cur["tests"] as string, "tests"),
      arity: Number(cur["arity"]),
      covered: bool("covered"),
      branchesClosed: bool("branchesClosed"),
      conflicted: bool("conflicted"),
      failingTest: bool("failingTest"),
      asserted: bool("asserted"),
      openReasons: unquoteList(cur["reasons"] as string, "reasons"),
      sourceHash: unquoteList(`[${cur["source"]}]`, "source")[0] ?? "",
    });
    cur = undefined;
  };
  for (const line of lines.slice(1)) {
    const indent = line.match(/^[ \t]*/u)?.[0].replace(/\t/gu, "  ").length ?? 0;
    const body = line.trim();
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/u.exec(body);
    if (m === null) throw new Error(`typecarry: unreadable pin library line: ${body}`);
    const [, key, rest] = m as unknown as [string, string, string];
    if (indent <= 2 && rest === "") {
      flush();
      name = key;
      if (pins.some((p) => p.name === name)) {
        throw new Error(`typecarry: duplicate pin ${name}`);
      }
      cur = {};
    } else if (cur !== undefined && rest !== "") {
      if (!PIN_FIELDS.includes(key)) {
        throw new Error(`typecarry: unknown pin field ${key} (reads ${PIN_FIELDS.join("/")})`);
      }
      if (cur[key] !== undefined) throw new Error(`typecarry: pin ${name} duplicate field ${key}`);
      cur[key] = rest;
    } else {
      throw new Error(`typecarry: unreadable pin library line: ${body}`);
    }
  }
  flush();
  return pins;
}

// --- option.ms management -> AOT header --------------------

/**
 * Turn carried pins into the AOT header under option.ms
 * management. Only a pin that already asserted at
 * observation time may assert here; enable/scope narrow,
 * never promote. Everything else is named in the ledger
 * and carried untyped.
 */
export function headerFromPins(
  pins: readonly StPin[],
  option?: TypeCarryOption,
  unpinned: readonly string[] = [],
  freshHash?: string,
): TypeCarryResult {
  const header = new Map<string, HeaderSig>();
  const ledger: string[] = [];
  for (const name of unpinned) {
    ledger.push(`${name}: no test pinned its seats (carried untyped into AOT)`);
  }
  for (const pin of pins) {
    if (option?.enable === false) {
      ledger.push(`${pin.name}: type carry disabled in option.ms (carried untyped into AOT)`);
      continue;
    }
    if (option?.scope !== undefined && !option.scope.includes(pin.name)) {
      ledger.push(`${pin.name}: outside option.ms types scope (carried untyped into AOT)`);
      continue;
    }
    if (freshHash !== undefined && pin.sourceHash !== freshHash) {
      ledger.push(`${pin.name}: stale pin (source changed since observation; carried untyped into AOT)`);
      continue;
    }
    if (!pin.asserted) {
      const reasons = pin.openReasons.length > 0 ? pin.openReasons.join("; ") : "proposition still open";
      ledger.push(`${pin.name}: open pin asserts nothing — ${reasons}`);
      continue;
    }
    header.set(pin.name, { fn: true, arity: pin.arity, assertedMouths: pin.mouths });
  }
  return { header, ledger };
}
