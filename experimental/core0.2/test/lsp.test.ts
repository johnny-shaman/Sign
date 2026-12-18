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
    { result: { capabilities: { textDocumentSync: { change: number } } } }[];
  assert.equal(init[0]!.result.capabilities.textDocumentSync.change, 2);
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

test("lsp incremental sync: range edits apply in order, invalid range keeps last good text loudly", () => {
  const server = new SignLanguageServer();
  const uri = "file:///inc.sn";
  server.handle({ jsonrpc: "2.0", method: "textDocument/didOpen",
    params: { textDocument: { uri, version: 1, text: GOOD } } });
  const edit = (version: number, range: unknown, text: string) => server.handle({
    jsonrpc: "2.0", method: "textDocument/didChange",
    params: { textDocument: { uri, version }, contentChanges: [{ range, text }] },
  }) as { params: { diagnostics: { message: string }[] } }[];
  // y: f 3 -> y: f [3  (error on line 2, bracket column)
  let out = edit(2, { start: { line: 1, character: 5 }, end: { line: 1, character: 6 } }, "[3");
  assert.equal(out[0]!.params.diagnostics.length, 1);
  assert.match(out[0]!.params.diagnostics[0]!.message, /R117/);
  // fix it back with a second range edit against the edited text
  out = edit(3, { start: { line: 1, character: 5 }, end: { line: 1, character: 7 } }, "3");
  assert.equal(out[0]!.params.diagnostics.length, 0);
  const hover = server.handle({ jsonrpc: "2.0", id: 9, method: "textDocument/hover",
    params: { textDocument: { uri }, position: { line: 0, character: 0 } } }) as
    { result: { contents: { value: string } } }[];
  assert.equal(hover[0]!.result.contents.value, "f : Int -> Int");
  // out-of-document range: not applied, named, document intact
  out = edit(4, { start: { line: 9, character: 0 }, end: { line: 9, character: 1 } }, "x");
  assert.match(out[0]!.params.diagnostics[0]!.message, /outside the document/);
  const symbols = server.handle({ jsonrpc: "2.0", id: 10, method: "textDocument/documentSymbol",
    params: { textDocument: { uri } } }) as { result: { name: string }[] }[];
  assert.deepEqual(symbols[0]!.result.map((x) => x.name), ["f", "y"]);
  // stale version refused by name
  out = edit(2, { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, "g");
  assert.match(out[0]!.params.diagnostics[0]!.message, /stale didChange/);
});

test("lsp diagnostics: column span where the reader proves it, whole line otherwise", () => {
  const diags = diagnosticsFor("good: 1\ny: good + [1 2\n");
  assert.equal(diags[0]!.range.start.line, 1);
  assert.equal(diags[0]!.range.start.character, 10); // the `[`
  assert.equal(diags[0]!.range.end.character, 11);
  const whole = diagnosticsFor("y: [1 2\n"); // same, bracket at 3
  assert.equal(whole[0]!.range.start.character, 3);
});

test("lsp imports: spread resolves for completion/hover, unresolved and selective are named", () => {
  const lib = "#inc: x? x + 1\n#say: x? x + 2\nsecret: 99\n";
  const imports = new Map([["io", lib]]);
  const main = "io@~\nanswer: inc 41\n";
  assert.deepEqual(diagnosticsFor(main, imports), []);
  const labels = completionsFor(main, imports);
  assert.ok(labels.some((c) => c.label === "inc" && c.detail === "from io"));
  assert.ok(!labels.some((c) => c.label === "secret"));
  assert.equal(hoverFor(main, 1, 8, imports), "inc : Int -> Int");
  assert.deepEqual(symbolsFor(main, imports).map((x) => x.name), ["answer"]);
  const lone = diagnosticsFor("`nowhere.sn`@~\nx: 1\n", new Map());
  assert.equal(lone.length, 1);
  assert.match(lone[0]!.message, /import not resolved: nowhere\.sn/);
  const selective = diagnosticsFor("say : say @ io@\n", imports);
  assert.equal(selective.length, 1);
  assert.match(selective[0]!.message, /@~ spread only/);
});
