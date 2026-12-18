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
 * version and dropped on close — the long-lived-process
 * cache stays bounded by the open set.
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
  private buffer = Buffer.alloc(0);
  push(chunk: Buffer): unknown[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const out: unknown[] = [];
    for (;;) {
      const headEnd = this.buffer.indexOf("\r\n\r\n");
      if (headEnd < 0) break;
      const head = this.buffer.subarray(0, headEnd).toString("ascii");
      const match = /Content-Length:\s*(\d+)/i.exec(head);
      if (!match) throw new Error(`sign-lsp: frame without Content-Length: ${head}`);
      const length = Number(match[1]);
      const start = headEnd + 4;
      if (this.buffer.length < start + length) break;
      out.push(JSON.parse(this.buffer.subarray(start, start + length).toString("utf8")));
      this.buffer = this.buffer.subarray(start + length);
    }
    return out;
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
interface Analysis { version: number; diagnostics: LspDiagnostic[]; symbols: LspSymbol[]; completions: ReturnType<typeof completionsFor>; hoverLines: Map<string, string> }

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
   *  changes or closes. Import sources are re-resolved
   *  per analysis (the host reads disk); a changed
   *  import does not invalidate an unchanged document —
   *  didChangeWatchedFiles is the named next step. */
  private analyze(uri: string): Analysis {
    const doc = this.documents.get(uri) as OpenDoc;
    const hit = this.cache.get(uri);
    if (hit !== undefined && hit.version === doc.version) return hit;
    const imports = this.importsFor(uri);
    const hoverLines = new Map<string, string>();
    try {
      for (const l of deriveTypes(doc.text, undefined, imports).lines) {
        if (!hoverLines.has(l.name)) hoverLines.set(l.name, `${l.name} : ${printType(l.type)}`);
      }
    } catch { /* broken document: no hover lines */ }
    const analysis: Analysis = {
      version: doc.version,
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
