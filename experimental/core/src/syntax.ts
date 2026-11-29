/**
 * A small line-based syntax over the runtime core.
 *
 * This layer exists so a diagram can be *written and read as text*.
 * Names live only in this layer: the core still sees opaque identifiers.
 * Writing the same arrow again (same endpoints, same verb) refers to the
 * same primitive arrow (interning), the way writing the same word again
 * refers to the same word.
 *
 * One statement per line. `#` starts a comment.
 *
 *   node a b c                     declare identifiers (names for them)
 *   a -買う-> b                     declare an arrow (verb between - and ->)
 *   a -[+ 2]-> b                   verb + object, bracketed so it may
 *                                  contain spaces: the arrow is [+ 2]
 *   f = a -買う-> b                 name an arrow (or any expression)
 *   f ; g                          an expression: composition, left to right
 *   _                              identity (as in alpha1's spelling of id);
 *                                  its endpoint is read from its neighbours
 *   f ; g == direct                declare the two paths equal (commuting)
 *   ? f ; g == direct              ask: are they equal? (a query result)
 *   ? yoneda b                     ask: the Yoneda profile of b
 *
 * Anything else is refused with the line number.
 */

import {
  Core,
  fromOf,
  toOf,
  type ArrowExpr,
  type PrimitiveArrow,
  type SignId,
  type Verb,
  type YonedaProfile,
} from "./core.js";

export class SignSyntaxError extends Error {
  override readonly name = "SignSyntaxError";
  readonly line: number;
  constructor(line: number, message: string) {
    super(`line ${line}: ${message}`);
    this.line = line;
  }
}

export type QueryResult =
  | {
      readonly kind: "equality";
      readonly line: number;
      readonly text: string;
      readonly equal: boolean;
    }
  | {
      readonly kind: "yoneda";
      readonly line: number;
      readonly text: string;
      readonly profile: YonedaProfile;
    };

export interface ProgramResult {
  readonly core: Core;
  readonly nodes: ReadonlyMap<string, SignId>;
  readonly names: ReadonlyMap<string, ArrowExpr>;
  readonly queries: readonly QueryResult[];
}

const NAME = String.raw`[^\s;\-=<>#]+`;
const ARROW_BRACKET = new RegExp(String.raw`^(${NAME})\s+-\[(.+)\]->\s+(${NAME})$`, "u");
const ARROW_PLAIN = new RegExp(String.raw`^(${NAME})\s+-(.+?)->\s+(${NAME})$`, "u");
const ASSIGN = new RegExp(String.raw`^(${NAME})\s*=\s*(.+)$`, "u");
const NODE_LINE = /^node\s+(.+)$/u;
const YONEDA_QUERY = new RegExp(String.raw`^yoneda\s+(${NAME})$`, "u");

export function runProgram(source: string): ProgramResult {
  const core = new Core();
  const nodes = new Map<string, SignId>();
  const names = new Map<string, ArrowExpr>();
  const interned = new Map<string, PrimitiveArrow>();
  const queries: QueryResult[] = [];

  const nodeOf = (name: string, line: number): SignId => {
    const id = nodes.get(name);
    if (id === undefined) {
      throw new SignSyntaxError(line, `unknown identifier name: ${name} (declare it with: node ${name})`);
    }
    return id;
  };

  const parseVerb = (raw: string, line: number): Verb => {
    const text = raw.trim();
    if (text === "") throw new SignSyntaxError(line, "empty verb");
    const split = text.indexOf(" ");
    if (split === -1) return { head: text };
    const head = text.slice(0, split);
    const object = text.slice(split + 1).trim();
    return object === "" ? { head } : { head, object };
  };

  const internArrow = (fromName: string, verbRaw: string, toName: string, line: number): PrimitiveArrow => {
    const from = nodeOf(fromName, line);
    const to = nodeOf(toName, line);
    const verb = parseVerb(verbRaw, line);
    const key = `${from}|${verb.head}|${verb.object ?? ""}|${to}`;
    const existing = interned.get(key);
    if (existing !== undefined) return existing;
    const arrow = core.arrow(verb, from, to);
    interned.set(key, arrow);
    return arrow;
  };

  const parseInlineArrow = (term: string, line: number): PrimitiveArrow | undefined => {
    const bracket = ARROW_BRACKET.exec(term);
    if (bracket !== null) {
      return internArrow(bracket[1] as string, bracket[2] as string, bracket[3] as string, line);
    }
    const plain = ARROW_PLAIN.exec(term);
    if (plain !== null) {
      return internArrow(plain[1] as string, plain[2] as string, plain[3] as string, line);
    }
    return undefined;
  };

  /** Parse an expression: terms joined by `;`, a term is `_`, a name, or an inline arrow. */
  const parseExpr = (text: string, line: number): ArrowExpr => {
    const terms = text.split(";").map((t) => t.trim());
    if (terms.some((t) => t === "")) {
      throw new SignSyntaxError(line, `empty term in expression: ${text}`);
    }
    const resolved: (ArrowExpr | "identity-hole")[] = terms.map((term) => {
      if (term === "_") return "identity-hole";
      const inline = parseInlineArrow(term, line);
      if (inline !== undefined) return inline;
      const named = names.get(term);
      if (named !== undefined) return named;
      throw new SignSyntaxError(line, `unknown term: ${term}`);
    });
    const filled: ArrowExpr[] = resolved.map((item, i) => {
      if (item !== "identity-hole") return item;
      const prev = resolved[i - 1];
      const next = resolved[i + 1];
      if (prev !== undefined && prev !== "identity-hole") return core.identity(toOf(prev));
      if (next !== undefined && next !== "identity-hole") return core.identity(fromOf(next));
      throw new SignSyntaxError(line, "`_` (identity) needs a neighbouring arrow to read its endpoint from");
    });
    let acc = filled[0] as ArrowExpr;
    for (let i = 1; i < filled.length; i += 1) {
      try {
        acc = core.compose(acc, filled[i] as ArrowExpr);
      } catch (error) {
        throw new SignSyntaxError(line, (error as Error).message);
      }
    }
    return acc;
  };

  const lines = source.split(/\r?\n/u);
  lines.forEach((rawLine, index) => {
    const line = index + 1;
    const hash = rawLine.indexOf("#");
    const text = (hash === -1 ? rawLine : rawLine.slice(0, hash)).trim();
    if (text === "") return;

    const nodeMatch = NODE_LINE.exec(text);
    if (nodeMatch !== null) {
      for (const name of (nodeMatch[1] as string).split(/\s+/u)) {
        if (nodes.has(name)) throw new SignSyntaxError(line, `identifier name declared twice: ${name}`);
        nodes.set(name, core.node());
      }
      return;
    }

    if (text.startsWith("?")) {
      const rest = text.slice(1).trim();
      const yoneda = YONEDA_QUERY.exec(rest);
      if (yoneda !== null) {
        const at = nodeOf(yoneda[1] as string, line);
        queries.push({ kind: "yoneda", line, text, profile: core.yoneda(at) });
        return;
      }
      const sides = rest.split("==");
      if (sides.length === 2) {
        const left = parseExpr((sides[0] as string).trim(), line);
        const right = parseExpr((sides[1] as string).trim(), line);
        queries.push({ kind: "equality", line, text, equal: core.equal(left, right) });
        return;
      }
      throw new SignSyntaxError(line, `cannot read query: ${text}`);
    }

    const sides = text.split("==");
    if (sides.length === 2) {
      const left = parseExpr((sides[0] as string).trim(), line);
      const right = parseExpr((sides[1] as string).trim(), line);
      try {
        core.declareEqual(left, right);
      } catch (error) {
        throw new SignSyntaxError(line, (error as Error).message);
      }
      return;
    }
    if (sides.length > 2) throw new SignSyntaxError(line, `more than one == in: ${text}`);

    const assign = ASSIGN.exec(text);
    if (assign !== null) {
      const name = assign[1] as string;
      if (names.has(name)) throw new SignSyntaxError(line, `name defined twice: ${name}`);
      names.set(name, parseExpr((assign[2] as string).trim(), line));
      return;
    }

    // A bare expression (usually a single inline arrow) declares it.
    parseExpr(text, line);
  });

  return { core, nodes, names, queries };
}
