#!/usr/bin/env node
// Sign language server over stdio. The server itself lives in
// src/lsp.ts (built to dist/src/lsp.js); this wrapper moves
// framed messages and resolves imports from the folder:
// same-folder packages (`io@~` -> io.sn, `lib.sn`@~ as
// written), option.ms modules of a governed folder, and
// the standard operators table and the external io
// library (lib/io.sn; a same-folder io.sn wins). Open documents win over
// disk. A name with no file is left unresolved — the
// server diagnoses it by name, never silently.
import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { MessageReader, SignLanguageServer, encodeMessage } from "../dist/src/lsp.js";
import { readMetasign } from "./metasign.mjs";
import { candidatePaths, directives } from "./libresolve.mjs";

function resolveImports(uri, source, open) {
  const out = new Map();
  let dir = null, selfPath = null;
  try { selfPath = fileURLToPath(uri); dir = dirname(selfPath); } catch { /* untitled etc. */ }
  const openByPath = new Map();
  for (const [u, text] of open) {
    try { openByPath.set(fileURLToPath(u), text); } catch { /* skip */ }
  }
  const queue = directives(source);
  // Governed folder: the assembly's modules are the
  // packages this folder spreads, in declared order.
  if (dir !== null) {
    try {
      const meta = readMetasign(dir);
      if (meta?.modules) queue.push(...meta.modules);
    } catch { /* a broken option.ms is the driver's loud error; LSP keeps the document's own directives */ }
  }
  const seen = new Set();
  while (queue.length > 0) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    // Same-folder first, then the standard lib/ — the
    // shared host shape (bin/libresolve.mjs); open
    // documents win over disk below.
    const candidates = candidatePaths(name, dir, null);
    for (const path of candidates) {
      if (path === selfPath) continue; // a file is not its own package
      const text = openByPath.get(path) ?? (existsSync(path) ? readFileSync(path, "utf8") : undefined);
      if (text !== undefined) {
        out.set(name, text);
        queue.push(...directives(text)); // transitive spreads
        break;
      }
    }
  }
  return out;
}

const server = new SignLanguageServer({ resolveImports });
const reader = new MessageReader();
process.stdin.on("data", (chunk) => {
  for (const message of reader.push(chunk)) {
    for (const out of server.handle(message)) process.stdout.write(encodeMessage(out));
    if (server.exited) process.exit(server.exitCode);
  }
});
