import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MessageReader,
  SignLanguageServer,
  completionsFor,
  diagnosticsFor,
  encodeMessage,
  hoverFor,
  symbolsFor,
} from "../src/lsp.js";

const GOOD = "f: x? x + 1\ny: f 3\n";
const BAD = "f: x? x + 1\ny: [1 2\n";

test("lsp diagnostics: clean reads empty, broken names its line", () => {
  assert.deepEqual(diagnosticsFor(GOOD), []);
  const diags = diagnosticsFor(BAD);
  assert.equal(diags.length, 1);
  assert.equal(diags[0]!.range.start.line, 1);
  assert.match(diags[0]!.message, /line 2/);
});

test("lsp symbols and completion come from the reader", () => {
  const symbols = symbolsFor(GOOD);
  assert.deepEqual(symbols.map((s) => [s.name, s.kind]), [["f", 12], ["y", 13]]);
  assert.equal(symbols[0]!.selectionRange.start.character, 0);
  const labels = completionsFor(GOOD).map((c) => c.label);
  assert.ok(labels.includes("f") && labels.includes("y") && labels.includes("+"));
  assert.deepEqual(symbolsFor(BAD), []);
});

test("lsp hover shows the derived type", () => {
  assert.equal(hoverFor(GOOD, 0, 0), "f : Int -> Int");
  assert.equal(hoverFor(GOOD, 1, 3), "f : Int -> Int");
  assert.equal(hoverFor(GOOD, 1, 0), "y : Int");
  assert.equal(hoverFor(BAD, 0, 0), null);
});

test("lsp framing round-trips, split chunks included", () => {
  const wire = encodeMessage({ jsonrpc: "2.0", id: 1, method: "initialize" })
    + encodeMessage({ jsonrpc: "2.0", method: "exit" });
  const reader = new MessageReader();
  const bytes = Buffer.from(wire, "utf8");
  const got = [...reader.push(bytes.subarray(0, 10)), ...reader.push(bytes.subarray(10))];
  assert.equal(got.length, 2);
  assert.equal((got[0] as { method: string }).method, "initialize");
});

test("lsp server: initialize, open publishes, change clears, shutdown/exit", () => {
  const server = new SignLanguageServer();
  const init = server.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) as
    { result: { capabilities: { textDocumentSync: number } } }[];
  assert.equal(init[0]!.result.capabilities.textDocumentSync, 1);
  const uri = "file:///t.sn";
  const opened = server.handle({
    jsonrpc: "2.0", method: "textDocument/didOpen",
    params: { textDocument: { uri, text: BAD } },
  }) as { method: string; params: { diagnostics: unknown[] } }[];
  assert.equal(opened[0]!.method, "textDocument/publishDiagnostics");
  assert.equal(opened[0]!.params.diagnostics.length, 1);
  const changed = server.handle({
    jsonrpc: "2.0", method: "textDocument/didChange",
    params: { textDocument: { uri }, contentChanges: [{ text: GOOD }] },
  }) as { params: { diagnostics: unknown[] } }[];
  assert.equal(changed[0]!.params.diagnostics.length, 0);
  const hover = server.handle({
    jsonrpc: "2.0", id: 2, method: "textDocument/hover",
    params: { textDocument: { uri }, position: { line: 0, character: 0 } },
  }) as { result: { contents: { value: string } } }[];
  assert.equal(hover[0]!.result.contents.value, "f : Int -> Int");
  const unknown = server.handle({ jsonrpc: "2.0", id: 3, method: "workspace/symbol" }) as
    { error: { code: number } }[];
  assert.equal(unknown[0]!.error.code, -32601);
  server.handle({ jsonrpc: "2.0", id: 4, method: "shutdown" });
  server.handle({ jsonrpc: "2.0", method: "exit" });
  assert.equal(server.exited, true);
  assert.equal(server.exitCode, 0);
});
