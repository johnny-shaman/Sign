/**
 * Sign language server, rebuilt inside core (the old
 * LanguageServer/ folder at the repository root parsed with a
 * separate PEG grammar and offered diagnostics only; it is
 * deleted only once this replacement covers its ground).
 *
 * No dependencies: the JSON-RPC framing and the LSP subset are
 * written here, and every answer comes from core's own reader
 * (syntax.ts) and type derivation (types.ts) — the same
 * reading the compiler uses, so the editor cannot drift from
 * the language. bin/sign-lsp.mjs is the stdio wrapper.
 *
 * Slice: initialize/shutdown/exit, incremental-sync
 * documents (didChange ranges applied in order, UTF-16
 * positions; a full-text change still replaces whole),
 * publishDiagnostics (SignSyntaxError line, column span
 * where the reader knows it exactly, whole line
 * otherwise; unresolved / stopped imports named, never
 * silent), documentSymbol (this file's definitions),
 * completion (definition names incl. spread imports +
 * operator spellings), hover (derived type line).
 * Imports resolve through a host callback (the stdio
 * wrapper reads the folder: same-folder packages,
 * option.ms modules, lib/operators.sn); without a host
 * the open document stands alone and its imports are
 * diagnosed unresolved. Analysis is cached per document
 * version plus resolved import sources (in order) and
 * dropped on close — the long-lived-process cache stays
 * bounded by the open set.
 * Named limits: no definition/references/rename yet;
 * column spans only where the reader proves them;
 * selective pull (`say : say @ io@`) is stopped by the
 * reader itself and diagnosed as such here.
 */

import { readProgram, SignSyntaxError } from "./syntax.js";
import { deriveTypes, printType } from "./types.js";
import { OPERATOR_TABLE } from "./operators.js";

export interface LspDiagnostic {
  readonly range: { start: { line: number; character: number }; end: { line: number; character: number } };
  readonly severity: 1;
  readonly source: "sign";
  readonly message: string;
}

export type ImportSources = ReadonlyMap<string, string>;

function importDiagnostics(source: string, imports: readonly { name: string; resolved: boolean; note?: string }[]): LspDiagnostic[] {
  const lines = source.split("\n");
  const out: LspDiagnostic[] = [];
  for (const rec of imports) {
    if (rec.resolved) continue;
    // The directive / reference line: first line naming
    // the package with a postfix @. Whole-line range —
    // the reader records no column for imports yet.
    const at = lines.findIndex((l) => l.includes(`${rec.name}@`));
    const line = at >= 0 ? at : 0;
    out.push({
      range: { start: { line, character: 0 }, end: { line, character: lines[line]?.length ?? 0 } },
      severity: 1,
      source: "sign",
      message: rec.note ?? `import not resolved: ${rec.name} (no source handed in by the host)`,
    });
  }
  return out;
}

export function diagnosticsFor(source: string, imports?: ImportSources): LspDiagnostic[] {
  try {
    const read = readProgram(source, undefined, imports !== undefined ? { imports } : undefined);
    return importDiagnostics(source, read.imports);
  } catch (e) {
    if (e instanceof SignSyntaxError) {
      const lines = source.split("\n");
      const line = Math.max(0, Math.min(e.line - 1, lines.length - 1));
      const width = lines[line]?.length ?? 0;
      const start = e.column !== undefined ? Math.min(e.column, width) : 0;
      const end = e.endColumn !== undefined ? Math.min(Math.max(e.endColumn, start), width) : width;
      return [{
        range: { start: { line, character: start }, end: { line, character: end } },
        severity: 1,
        source: "sign",
        message: e.message,
      }];
    }
    throw e;
  }
}

export interface LspSymbol {
  readonly name: string;
  readonly kind: 12 | 13; // Function | Variable
  readonly range: LspDiagnostic["range"];
  readonly selectionRange: LspDiagnostic["range"];
}

export function symbolsFor(source: string, imports?: ImportSources): LspSymbol[] {
  let rows;
  try {
    rows = readProgram(source, undefined, imports !== undefined ? { imports } : undefined).rows;
  } catch {
    return [];
  }
  const lines = source.split("\n");
  const out: LspSymbol[] = [];
  for (const row of rows) {
    if (row.type !== "define" || row.importedFrom !== undefined) continue;
    const line = row.line - 1;
    const text = lines[line] ?? "";
    const at = text.indexOf(row.name);
    const range = { start: { line, character: 0 }, end: { line, character: text.length } };
    out.push({
      name: row.name,
      kind: row.kind === "L" ? 12 : 13,
      range,
      selectionRange: at >= 0
        ? { start: { line, character: at }, end: { line, character: at + row.name.length } }
        : range,
    });
  }
  return out;
}

export function completionsFor(source: string, imports?: ImportSources): { label: string; kind: 3 | 6 | 11; detail?: string }[] {
  const out: { label: string; kind: 3 | 6 | 11; detail?: string }[] = [];
  try {
    const read = readProgram(source, undefined, imports !== undefined ? { imports } : undefined);
    const origin = new Map<string, string>();
    for (const row of read.rows) {
      if (row.type === "define" && row.importedFrom !== undefined && !origin.has(row.name)) origin.set(row.name, row.importedFrom);
    }
    for (const [name, def] of read.definitions) {
      const from = origin.get(name);
      out.push({ label: name, kind: def.kind === "L" ? 3 : 6, ...(from !== undefined ? { detail: `from ${from}` } : {}) });
    }
  } catch {
    // A document that does not read still completes operators.
  }
  for (const row of OPERATOR_TABLE) out.push({ label: row.spelling, kind: 11 });
  return out;
}

export function hoverFor(source: string, line: number, character: number, imports?: ImportSources): string | null {
  const text = source.split("\n")[line] ?? "";
  let start = character;
  while (start > 0 && /[^\s()[\]{}:?,;|]/.test(text[start - 1]!)) start--;
  let end = character;
  while (end < text.length && /[^\s()[\]{}:?,;|]/.test(text[end]!)) end++;
  const word = text.slice(start, end).replace(/^#+/, "");
  if (!word) return null;
  try {
    const derived = deriveTypes(source, undefined, imports);
    const hit = derived.lines.find((l) => l.name === word);
    return hit ? `${hit.name} : ${printType(hit.type)}` : null;
  } catch {
    return null;
  }
}

/** Content-Length framing (LSP base protocol). */
export function encodeMessage(message: unknown): string {
  const body = JSON.stringify(message);
  return `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`;
}

export class MessageReader {
  // Received bytes stay a chunk list until a whole frame is
  // present; only then is the frame gathered, once. The old
  // shape re-concatenated the whole buffer on every chunk,
  // so a large message arriving in small pieces copied its
  // prefix per piece (the fragment-cons root). Header search
  // resumes where it stopped (`scanned`), and a parsed
  // header is kept, so waiting for a body rescans nothing.
  private chunks: Buffer[] = [];
  private bytes = 0;
  private scanned = 0;
  private headEnd: number | null = null;
  private bodyLength: number | null = null;

  push(chunk: Buffer): unknown[] {
    if (chunk.length > 0) {
      this.chunks.push(chunk);
      this.bytes += chunk.length;
    }
    const out: unknown[] = [];
    for (;;) {
      if (this.headEnd === null) {
        this.headEnd = this.findHeadEnd();
        if (this.headEnd === null) break;
      }
      if (this.bodyLength === null) {
        const head = this.gather(0, this.headEnd).toString("ascii");
        const match = /Content-Length:\s*(\d+)/i.exec(head);
        if (!match) throw new Error(`sign-lsp: frame without Content-Length: ${head}`);
        this.bodyLength = Number(match[1]);
      }
      const start = this.headEnd + 4;
      if (this.bytes < start + this.bodyLength) break;
      // Parse before consuming: a bad frame stays at the
      // front and the next push meets it again, as before.
      out.push(JSON.parse(this.gather(start, start + this.bodyLength).toString("utf8")));
      this.consume(start + this.bodyLength);
    }
    return out;
  }

  /** Offset of the header terminator in the buffered
   *  stream, searching only from where the last search
   *  stopped (minus the overlap a split terminator needs). */
  private findHeadEnd(): number | null {
    let from = Math.max(0, this.scanned - 3);
    let carry = Buffer.alloc(0);
    let pos = 0;
    for (const chunk of this.chunks) {
      if (pos + chunk.length <= from) { pos += chunk.length; continue; }
      const at = Math.max(0, from - pos);
      const piece = chunk.subarray(at);
      if (carry.length > 0) {
        // A terminator split across the chunk boundary
        // starts inside the carry; check that window only,
        // never copy the piece to search it.
        const window = Buffer.concat([carry, piece.subarray(0, 3)]);
        const split = window.indexOf("\r\n\r\n");
        if (split >= 0 && split < carry.length) return pos + at - carry.length + split;
      }
      const hit = piece.indexOf("\r\n\r\n");
      if (hit >= 0) return pos + at + hit;
      carry = piece.length >= 3
        ? Buffer.from(piece.subarray(piece.length - 3))
        : Buffer.from(Buffer.concat([carry, piece]).subarray(-3));
      pos += chunk.length;
      from = pos;
    }
    this.scanned = this.bytes;
    return null;
  }

  /** Bytes [start, end) of the buffered stream: a view
   *  when they sit in one chunk, one concat when they span. */
  private gather(start: number, end: number): Buffer {
    const parts: Buffer[] = [];
    let pos = 0;
    for (const chunk of this.chunks) {
      const next = pos + chunk.length;
      if (next > start && pos < end) {
        parts.push(chunk.subarray(Math.max(0, start - pos), Math.min(chunk.length, end - pos)));
      }
      pos = next;
      if (pos >= end) break;
    }
    return parts.length === 1 ? parts[0]! : Buffer.concat(parts, end - start);
  }

  private consume(count: number): void {
    let left = count;
    while (left > 0) {
      const head = this.chunks[0]!;
      if (head.length <= left) {
        left -= head.length;
        this.chunks.shift();
      } else {
        const rest = head.subarray(left);
        // A small remainder must not pin a huge frame's
        // backing store; copy it loose once.
        this.chunks[0] = rest.buffer.byteLength >= 1 << 20 && rest.length * 4 < rest.buffer.byteLength
          ? Buffer.from(rest)
          : rest;
        left = 0;
      }
    }
    this.bytes -= count;
    this.scanned = 0;
    this.headEnd = null;
    this.bodyLength = null;
  }
}

interface JsonRpc {
  readonly id?: number | string;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
}

export interface LspHost {
  /** Sources for the packages `source` (at `uri`) names,
   *  by package name as written. Open documents win over
   *  disk. Absent host = no imports resolved. */
  resolveImports?(uri: string, source: string, open: ReadonlyMap<string, string>): ImportSources;
}

interface OpenDoc { text: string; version: number; syncError?: string }
interface Analysis { version: number; imports: readonly (readonly [string, string])[] | undefined; diagnostics: LspDiagnostic[]; symbols: LspSymbol[]; completions: ReturnType<typeof completionsFor>; hoverLines: Map<string, string> }

/** Offset of an LSP position (UTF-16 units) in `text`,
 *  or -1 when the position is outside the document or
 *  splits a surrogate pair. */
function offsetAt(text: string, line: number, character: number): number {
  if (line < 0 || character < 0) return -1;
  let at = 0;
  for (let l = 0; l < line; l++) {
    const nl = text.indexOf("\n", at);
    if (nl < 0) return -1;
    at = nl + 1;
  }
  const lineEnd = text.indexOf("\n", at);
  const width = (lineEnd < 0 ? text.length : lineEnd) - at;
  if (character > width) return -1;
  const off = at + character;
  const before = text.charCodeAt(off - 1), after = text.charCodeAt(off);
  if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) return -1;
  return off;
}

/** Import-source identity for the analysis cache: same
 *  names, same sources, same order. */
function sameImports(
  a: readonly (readonly [string, string])[] | undefined,
  b: readonly (readonly [string, string])[] | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if ((a[i] as readonly [string, string])[0] !== (b[i] as readonly [string, string])[0]) return false;
    if ((a[i] as readonly [string, string])[1] !== (b[i] as readonly [string, string])[1]) return false;
  }
  return true;
}

export class SignLanguageServer {
  private readonly documents = new Map<string, OpenDoc>();
  private readonly cache = new Map<string, Analysis>();
  private readonly host: LspHost;
  constructor(host: LspHost = {}) { this.host = host; }
  private shutdownRequested = false;
  /** Set when the client sends exit; the wrapper ends then. */
  exited = false;
  exitCode = 1;

  private importsFor(uri: string): ImportSources | undefined {
    const doc = this.documents.get(uri);
    if (doc === undefined || this.host.resolveImports === undefined) return undefined;
    const open = new Map([...this.documents].map(([u, d]) => [u, d.text] as const));
    return this.host.resolveImports(uri, doc.text, open);
  }

  /** Per-version analysis, cached until the document
   *  changes or closes. The cache key is the document
   *  version AND the resolved import sources, in order:
   *  imports are re-resolved on every analyze (the host
   *  reads disk / open documents), and a changed import
   *  under an unchanged document must not serve the
   *  stale analysis — order is part of the key, since
   *  spread order decides which import wins a name. */
  private analyze(uri: string): Analysis {
    const doc = this.documents.get(uri) as OpenDoc;
    const imports = this.importsFor(uri);
    const fingerprint = imports === undefined ? undefined : [...imports];
    const hit = this.cache.get(uri);
    if (hit !== undefined && hit.version === doc.version && sameImports(hit.imports, fingerprint)) return hit;
    const hoverLines = new Map<string, string>();
    try {
      for (const l of deriveTypes(doc.text, undefined, imports).lines) {
        if (!hoverLines.has(l.name)) hoverLines.set(l.name, `${l.name} : ${printType(l.type)}`);
      }
    } catch { /* broken document: no hover lines */ }
    const analysis: Analysis = {
      version: doc.version,
      imports: fingerprint,
      diagnostics: diagnosticsFor(doc.text, imports),
      symbols: symbolsFor(doc.text, imports),
      completions: completionsFor(doc.text, imports),
      hoverLines,
    };
    this.cache.set(uri, analysis);
    return analysis;
  }

  /** Handle one message; returns messages to send back. */
  handle(raw: unknown): unknown[] {
    const msg = raw as JsonRpc;
    const out: unknown[] = [];
    const reply = (result: unknown) => {
      if (msg.id !== undefined) out.push({ jsonrpc: "2.0", id: msg.id, result });
    };
    const publish = (uri: string) => {
      const doc = this.documents.get(uri);
      const diagnostics = doc === undefined ? []
        : doc.syncError !== undefined
          ? [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, severity: 1 as const, source: "sign" as const, message: doc.syncError }]
          : this.analyze(uri).diagnostics;
      out.push({
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: { uri, ...(doc !== undefined ? { version: doc.version } : {}), diagnostics },
      });
    };
    switch (msg.method) {
      case "initialize": {
        const offered = (msg.params as { capabilities?: { general?: { positionEncodings?: string[] } } } | undefined)
          ?.capabilities?.general?.positionEncodings;
        reply({
          capabilities: {
            // Positions are UTF-16 code units (JS string
            // indices). Claim the encoding only when the
            // client offered it; absent the claim the
            // protocol default is utf-16 anyway.
            ...(offered?.includes("utf-16") ? { positionEncoding: "utf-16" } : {}),
            textDocumentSync: { openClose: true, change: 2 }, // Incremental
            documentSymbolProvider: true,
            completionProvider: { triggerCharacters: [] },
            hoverProvider: true,
          },
          serverInfo: { name: "sign-lsp", version: "0.2.0" },
        });
        break;
      }
      case "initialized":
        break;
      case "shutdown":
        this.shutdownRequested = true;
        reply(null);
        break;
      case "exit":
        this.exited = true;
        this.exitCode = this.shutdownRequested ? 0 : 1;
        break;
      case "textDocument/didOpen": {
        const doc = (msg.params as { textDocument: { uri: string; text: string; version?: number } }).textDocument;
        this.documents.set(doc.uri, { text: doc.text, version: doc.version ?? 0 });
        this.cache.delete(doc.uri);
        publish(doc.uri);
        break;
      }
      case "textDocument/didChange": {
        const p = msg.params as {
          textDocument: { uri: string; version?: number };
          contentChanges: { range?: { start: { line: number; character: number }; end: { line: number; character: number } }; text: string }[];
        };
        const doc = this.documents.get(p.textDocument.uri);
        if (doc !== undefined) {
          const version = p.textDocument.version ?? doc.version + 1;
          if (version < doc.version) {
            doc.syncError = `sign-lsp: stale didChange version ${version} (document at ${doc.version}); change not applied`;
          } else {
            // Apply in order, each range against the text
            // the previous change left (protocol rule).
            // Any invalid range stops the batch with the
            // document at its last good text — a guessed
            // splice would silently desync every answer.
            let text = doc.text;
            let bad: string | undefined;
            for (const change of p.contentChanges) {
              if (change.range === undefined) { text = change.text; continue; }
              const a = offsetAt(text, change.range.start.line, change.range.start.character);
              const b = offsetAt(text, change.range.end.line, change.range.end.character);
              if (a < 0 || b < a) { bad = `sign-lsp: didChange range outside the document (${JSON.stringify(change.range)}); change not applied`; break; }
              text = text.slice(0, a) + change.text + text.slice(b);
            }
            if (bad !== undefined) doc.syncError = bad;
            else { doc.text = text; doc.version = version; delete doc.syncError; this.cache.delete(p.textDocument.uri); }
          }
        }
        publish(p.textDocument.uri);
        break;
      }
      case "textDocument/didClose": {
        const uri = (msg.params as { textDocument: { uri: string } }).textDocument.uri;
        this.documents.delete(uri);
        this.cache.delete(uri);
        out.push({
          jsonrpc: "2.0",
          method: "textDocument/publishDiagnostics",
          params: { uri, diagnostics: [] },
        });
        break;
      }
      case "textDocument/documentSymbol": {
        const uri = (msg.params as { textDocument: { uri: string } }).textDocument.uri;
        reply(this.documents.has(uri) ? this.analyze(uri).symbols : []);
        break;
      }
      case "textDocument/completion": {
        const uri = (msg.params as { textDocument: { uri: string } }).textDocument.uri;
        reply(this.documents.has(uri) ? this.analyze(uri).completions : completionsFor(""));
        break;
      }
      case "textDocument/hover": {
        const p = msg.params as { textDocument: { uri: string }; position: { line: number; character: number } };
        const doc = this.documents.get(p.textDocument.uri);
        let text: string | null = null;
        if (doc !== undefined) {
          const lineText = doc.text.split("\n")[p.position.line] ?? "";
          let a = p.position.character, b = p.position.character;
          while (a > 0 && /[^\s()[\]{}:?,;|]/.test(lineText[a - 1]!)) a--;
          while (b < lineText.length && /[^\s()[\]{}:?,;|]/.test(lineText[b]!)) b++;
          const word = lineText.slice(a, b).replace(/^#+/, "");
          text = word ? this.analyze(p.textDocument.uri).hoverLines.get(word) ?? null : null;
        }
        reply(text ? { contents: { kind: "plaintext", value: text } } : null);
        break;
      }
      default:
        if (msg.id !== undefined) {
          out.push({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32601, message: `sign-lsp: method not in this slice: ${msg.method}` },
          });
        }
    }
    return out;
  }
}
