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
 * Slice: initialize/shutdown/exit, full-sync documents,
 * publishDiagnostics (SignSyntaxError line, whole-line range),
 * documentSymbol (definitions, from reader rows), completion
 * (definition names + operator spellings), hover (derived
 * type line for the definition under the cursor word).
 * Named limits: no incremental sync, no cross-file imports
 * resolved, hover/completion read the open document only,
 * diagnostics carry line precision only (the reader reports
 * lines, not columns).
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

export function diagnosticsFor(source: string): LspDiagnostic[] {
  try {
    readProgram(source);
    return [];
  } catch (e) {
    if (e instanceof SignSyntaxError) {
      const lines = source.split("\n");
      const line = Math.max(0, Math.min(e.line - 1, lines.length - 1));
      return [{
        range: { start: { line, character: 0 }, end: { line, character: lines[line]?.length ?? 0 } },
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

export function symbolsFor(source: string): LspSymbol[] {
  let rows;
  try {
    rows = readProgram(source).rows;
  } catch {
    return [];
  }
  const lines = source.split("\n");
  const out: LspSymbol[] = [];
  for (const row of rows) {
    if (row.type !== "define") continue;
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

export function completionsFor(source: string): { label: string; kind: 3 | 6 | 11 }[] {
  const out: { label: string; kind: 3 | 6 | 11 }[] = [];
  try {
    for (const [name, def] of readProgram(source).definitions) {
      out.push({ label: name, kind: def.kind === "L" ? 3 : 6 });
    }
  } catch {
    // A document that does not read still completes operators.
  }
  for (const row of OPERATOR_TABLE) out.push({ label: row.spelling, kind: 11 });
  return out;
}

export function hoverFor(source: string, line: number, character: number): string | null {
  const text = source.split("\n")[line] ?? "";
  let start = character;
  while (start > 0 && /[^\s()[\]{}:?,;|]/.test(text[start - 1]!)) start--;
  let end = character;
  while (end < text.length && /[^\s()[\]{}:?,;|]/.test(text[end]!)) end++;
  const word = text.slice(start, end).replace(/^#+/, "");
  if (!word) return null;
  try {
    const derived = deriveTypes(source);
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

export class SignLanguageServer {
  private readonly documents = new Map<string, string>();
  private shutdownRequested = false;
  /** Set when the client sends exit; the wrapper ends then. */
  exited = false;
  exitCode = 1;

  /** Handle one message; returns messages to send back. */
  handle(raw: unknown): unknown[] {
    const msg = raw as JsonRpc;
    const out: unknown[] = [];
    const reply = (result: unknown) => {
      if (msg.id !== undefined) out.push({ jsonrpc: "2.0", id: msg.id, result });
    };
    const publish = (uri: string) => {
      out.push({
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: { uri, diagnostics: diagnosticsFor(this.documents.get(uri) ?? "") },
      });
    };
    switch (msg.method) {
      case "initialize":
        reply({
          capabilities: {
            textDocumentSync: 1, // Full
            documentSymbolProvider: true,
            completionProvider: { triggerCharacters: [] },
            hoverProvider: true,
          },
          serverInfo: { name: "sign-lsp", version: "0.2.0" },
        });
        break;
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
        const doc = (msg.params as { textDocument: { uri: string; text: string } }).textDocument;
        this.documents.set(doc.uri, doc.text);
        publish(doc.uri);
        break;
      }
      case "textDocument/didChange": {
        const p = msg.params as { textDocument: { uri: string }; contentChanges: { text: string }[] };
        const last = p.contentChanges[p.contentChanges.length - 1];
        if (last) this.documents.set(p.textDocument.uri, last.text);
        publish(p.textDocument.uri);
        break;
      }
      case "textDocument/didClose": {
        const uri = (msg.params as { textDocument: { uri: string } }).textDocument.uri;
        this.documents.delete(uri);
        out.push({
          jsonrpc: "2.0",
          method: "textDocument/publishDiagnostics",
          params: { uri, diagnostics: [] },
        });
        break;
      }
      case "textDocument/documentSymbol": {
        const uri = (msg.params as { textDocument: { uri: string } }).textDocument.uri;
        reply(symbolsFor(this.documents.get(uri) ?? ""));
        break;
      }
      case "textDocument/completion": {
        const uri = (msg.params as { textDocument: { uri: string } }).textDocument.uri;
        reply(completionsFor(this.documents.get(uri) ?? ""));
        break;
      }
      case "textDocument/hover": {
        const p = msg.params as { textDocument: { uri: string }; position: { line: number; character: number } };
        const text = hoverFor(this.documents.get(p.textDocument.uri) ?? "", p.position.line, p.position.character);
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
