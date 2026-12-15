#!/usr/bin/env node
// Sign language server over stdio. The server itself lives in
// src/lsp.ts (built to dist/src/lsp.js); this wrapper only
// moves framed messages between stdin/stdout and it.
import { MessageReader, SignLanguageServer, encodeMessage } from "../dist/src/lsp.js";

const server = new SignLanguageServer();
const reader = new MessageReader();
process.stdin.on("data", (chunk) => {
  for (const message of reader.push(chunk)) {
    for (const out of server.handle(message)) process.stdout.write(encodeMessage(out));
    if (server.exited) process.exit(server.exitCode);
  }
});
