import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MessageReader,
  SignLanguageServer,
  codeActionsFor,
  completionsFor,
  diagnosticsFor,
  encodeMessage,
  hoverFor,
  seatHoverFor,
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

test("lsp hover shows the derived type and the seat context", () => {
  assert.equal(hoverFor(GOOD, 0, 0), "f : Int -> Int");
  assert.match(hoverFor(GOOD, 1, 3)!, /^f : Int -> Int\nseat: flow/);
  assert.equal(hoverFor(GOOD, 1, 0), "y : Int");
  assert.equal(hoverFor(BAD, 0, 0), null);
  assert.match(seatHoverFor("main: 1 2 , 3 4", 0, 12)!, /seat: factor/);
  assert.match(seatHoverFor("main: [[1 2] 3]", 0, 8)!, /seat: element/);
  assert.match(seatHoverFor("f: [x ~xs]? xs", 0, 8)!, /seat: restPositive/);
  assert.match(seatHoverFor("f: [~xs]? xs", 0, 5)!, /rest position 0/);
  assert.match(seatHoverFor("main: [5]", 0, 7)!, /seat: grouping/);
  assert.match(seatHoverFor("main: ||[1 2]||", 0, 8)!, /boundary norm.*length alone.*VM-internal, not surface-readable/);
  assert.match(seatHoverFor("main: + 2  * 4  5", 0, 10)!, /blank2.*looser coproduct tier/);
});

test("lsp seat warnings: element vessel, blank2 tier, boundary refusal and cap", () => {
  const seat = diagnosticsFor("main: ([1 2] 3) == (1 2 3)\n");
  assert.equal(seat.length, 1);
  assert.equal(seat[0]!.severity, 2);
  assert.equal(seat[0]!.code, "seat-element-vessel");
  assert.deepEqual([seat[0]!.range.start.character, seat[0]!.range.end.character], [6, 15]);
  // The explicit seats do not warn.
  assert.deepEqual(diagnosticsFor("main: [1 2] 3\n"), []);
  assert.deepEqual(diagnosticsFor("main: [[1 2] 3]\n"), []);
  assert.deepEqual(diagnosticsFor("main: [1 2], 3\n"), []);
  assert.deepEqual(diagnosticsFor("main: `([1 2] 3)`\n"), []);
  const fixes = codeActionsFor(
    "main: ([1 2] 3) == (1 2 3)\n", "file:///t.sn",
    { start: { line: 0, character: 6 }, end: { line: 0, character: 15 } },
  );
  assert.deepEqual(fixes.map((a) => a.edit.changes["file:///t.sn"]![0]!.newText),
    ["1 2 3", "([1 2], 3)", "[[1 2] 3]"]);
  // One file-level hint naming the gap count, not a hint per gap.
  const blank2 = diagnosticsFor("main: + 2  * 4  5\n");
  assert.deepEqual(blank2.map((d) => [d.severity, d.code]), [[4, "blank2-tier"]]);
  assert.match(blank2[0]!.message, /2 gap\(s\)/);
  // A function head's vessel argument is a mouth seat, not warned.
  assert.deepEqual(diagnosticsFor("cat: a b? a\nmain: (cat 1 [2, 3])\n"), []);
  const fn = diagnosticsFor("f: x? x\nmain: ||f||\n");
  assert.deepEqual(fn.map((d) => [d.severity, d.code]), [[2, "boundary-fn-addr"]]);
  assert.deepEqual(diagnosticsFor("main: ||$[1 2]||\n").map((d) => d.code), ["boundary-fn-addr"]);
  // A place literal stands as one present seat: no refusal.
  assert.deepEqual(diagnosticsFor("main: ||0x1000||\n"), []);
  const cap = diagnosticsFor("main: ||[1 ~ 200000]||\n");
  assert.deepEqual(cap.map((d) => [d.severity, d.code]), [[2, "boundary-range-cap"]]);
  assert.match(cap[0]!.message, /cap 100000/);
  const note = diagnosticsFor("main: ||[1 ~ n]||\n");
  assert.deepEqual(note.map((d) => [d.severity, d.code]), [[3, "boundary-range-cap"]]);
  // The server publishes the warning and answers codeAction.
  const server = new SignLanguageServer();
  const uri = "file:///seat.sn";
  const opened = server.handle({
    jsonrpc: "2.0", method: "textDocument/didOpen",
    params: { textDocument: { uri, text: "main: ([1 2] 3)\n" } },
  }) as { params: { diagnostics: { code?: string }[] } }[];
  assert.deepEqual(opened[0]!.params.diagnostics.map((d) => d.code), ["seat-element-vessel"]);
  const actions = server.handle({
    jsonrpc: "2.0", id: 5, method: "textDocument/codeAction",
    params: { textDocument: { uri }, range: { start: { line: 0, character: 6 }, end: { line: 0, character: 15 } } },
  }) as { result: { title: string }[] }[];
  assert.equal(actions[0]!.result.length, 3);
});

test("lsp seat warnings: tight parameter brackets name param-bracket-ref-mismatch", () => {
  // One reference per parameter bracket (2026-12-30):
  // the tight header reads as the spaced seats and
  // warns with a space quickfix; the spaced header and
  // tight adjacency in expression position do not.
  const tight = diagnosticsFor("f: [x][y]? x + y\nmain: f [30] [12]\n");
  assert.deepEqual(tight.map((d) => [d.severity, d.code]),
    [[2, "param-bracket-ref-mismatch"]]);
  assert.match(tight[0]!.message, /one reference per bracket/);
  const fixes = codeActionsFor(
    "f: [x][y]? x + y\n", "file:///t.sn",
    { start: { line: 0, character: 6 }, end: { line: 0, character: 8 } },
  );
  assert.deepEqual(fixes.map((a) => a.edit.changes["file:///t.sn"]![0]!.newText), ["] ["]);
  assert.deepEqual(diagnosticsFor("f: [x] [y]? x + y\nmain: f[30][12]\n"), []);
  assert.deepEqual(diagnosticsFor("f: [x y]? x + y\n"), []);
  const tabbed = diagnosticsFor("f: [x]\t[y]? x + y\n");
  assert.deepEqual(tabbed.map((d) => d.code), ["param-bracket-ref-mismatch"]);
  // An empty bracket seat is one discarded reference
  // and warns under the empty-seat name.
  const empty = diagnosticsFor("f: [x] []? x\n");
  assert.deepEqual(empty.map((d) => [d.severity, d.code]),
    [[2, "param-bracket-ref-mismatch-empty-seat"]]);
  assert.match(empty[0]!.message, /discarded reference/);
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
  assert.match(hoverFor(main, 1, 8, imports)!, /^inc : Int -> Int\nseat: flow/);
  assert.deepEqual(symbolsFor(main, imports).map((x) => x.name), ["answer"]);
  const lone = diagnosticsFor("`nowhere.sn`@~\nx: 1\n", new Map());
  assert.equal(lone.length, 1);
  assert.match(lone[0]!.message, /import not resolved: nowhere\.sn/);
  const selective = diagnosticsFor("say : say @ io@\n", imports);
  assert.equal(selective.length, 1);
  assert.match(selective[0]!.message, /@~ spread only/);
});

test("lsp seat warnings: [a~ b~] names struct-join-both-spread", () => {
  const diags = diagnosticsFor("a:\n\tfoo:1\nb:\n\tfoo:99\nmain: [a~ b~]\n");
  assert.deepEqual(diags.map((d) => [d.severity, d.code]),
    [[2, "struct-join-both-spread"]]);
  assert.match(diags[0]!.message, /does not merge/);
  // The ruling forms do not warn.
  assert.deepEqual(diagnosticsFor("this:\n\tfoo:1\nmain: [foo:99 this~]\n"), []);
  assert.deepEqual(diagnosticsFor("this:\n\tfoo:1\nmain: this~[foo:99]~\n"), []);
  assert.deepEqual(diagnosticsFor("this:\n\tfoo:1\nmain: [this~ foo:99]\n"), []);
});

test("lsp seat warnings: adjacent structures guide to the order forms", () => {
  const base = "this:\n\tfoo:1\n\tbar:2\nother:\n\tbaz:7\n";
  for (const src of [
    base + "main: [foo:99] [bar:7]\n",
    base + "main: [foo:99][bar:7]\n",
    base + "main: this [foo:99]\n",
    base + "main: [foo:99] this\n",
    base + "main: this other\n",
    base + "main: [[foo:99] [bar:7]]\n",
  ]) {
    const diags = diagnosticsFor(src);
    assert.deepEqual(diags.map((d) => [d.severity, d.code]),
      [[2, "struct-join-order-seat"]], src);
    assert.match(diags[0]!.message, /\[this~ foo:5\]/);
    assert.match(diags[0]!.message, /\[foo:v this~\]/);
  }
  // A product states its seat; application arguments
  // are not a row; a list beside a structure is not
  // structure adjacency.
  assert.deepEqual(diagnosticsFor(base + "main: [foo:99], [bar:7]\n"), []);
  assert.deepEqual(
    diagnosticsFor(base + "f: x y? x\nmain: f [foo:99] [bar:7]\n"), []);
  assert.deepEqual(diagnosticsFor(base + "main: [1 2] [bar:7]\n"), []);
});
