/**
 * File-IO stream library (2026-12-12, designer direction:
 * opened things are read/written as streams; !_ for
 * not-yet, end, and failure; device difference absorbed
 * by the #/@ proc; n-back from the already-read portion
 * through the cache; chars internally 0u, birth erased
 * in the final binary).
 *
 * A FileStream is the host proc bound at a place address.
 * Region protocol, shared by the oracle device and the
 * compiled stage's memory region: word 0 is the content
 * length, words 1..length are the content. `#` is a
 * single write and a get a single read — neither loops
 * over a row — so a program writes the length and each
 * word with its own `#` (looping by recursion or map)
 * and reads words back one get at a time, checking end
 * against the length in Sign. The host file holds only
 * the content:
 * "text" mode stores codepoints as UTF-8, "words" mode
 * stores i64 little-endian words (compiler intermediates
 * written one phase at a time).
 *
 * Failure is a state, not an exception: a stream that
 * could not open answers undefined (!_) to every read
 * and refuses every write.
 */

import { readFileSync, writeFileSync } from "node:fs";

import type { PlaceDevice } from "./evaluate.js";

export type FileMode = "text" | "words";

export class FileStream implements PlaceDevice {
  failed: boolean;
  /** Async arrival (2026-12-24): an async-opened stream
   *  is pending until the host/SDK delivers the content
   *  (deliver). While pending every read answers
   *  undefined (!_ — not yet) and every write is refused;
   *  nothing blocks. The program holds the delay (fsAsk)
   *  and forces it when it chooses; forcing early is !_,
   *  forcing after arrival reads the word. */
  private pending = false;
  private readonly path: string;
  private readonly mode: FileMode;
  /** Region words: [length, ...content]. The cache the
   *  n-back reading walks; it holds everything read or
   *  written so far, so returning is a cache read. */
  private words: bigint[] = [0n];
  private cursor = 0;

  private constructor(path: string, mode: FileMode, failed: boolean, content: readonly bigint[]) {
    this.path = path;
    this.mode = mode;
    this.failed = failed;
    this.words = [BigInt(content.length), ...content];
  }

  /** Open for reading: a missing or unreadable file is a
   *  failed stream, not a throw. */
  static openRead(path: string, mode: FileMode = "text"): FileStream {
    try {
      const bytes = readFileSync(path);
      return new FileStream(path, mode, false, decode(bytes, mode));
    } catch {
      return new FileStream(path, mode, true, []);
    }
  }

  /** Open for writing: content starts empty; the file is
   *  written on each write and on close. A path that
   *  cannot be written fails at the first write. */
  /** Open for reading, asynchronously: pending until
   *  deliver() — the host event that the content has
   *  arrived. A missing file is only known at delivery,
   *  where it becomes a failed stream (!_ thereafter). */
  static openReadAsync(path: string, mode: FileMode = "text"): FileStream {
    const stream = new FileStream(path, mode, false, []);
    stream.pending = true;
    return stream;
  }

  /** The arrival event (SDK/host side): load the content
   *  now. Answers whether the stream stands. Delivering
   *  twice is a no-op standing answer. */
  deliver(): boolean {
    if (!this.pending) return !this.failed;
    this.pending = false;
    try {
      const content = decode(readFileSync(this.path), this.mode);
      this.words = [BigInt(content.length), ...content];
      return true;
    } catch {
      this.failed = true;
      this.words = [0n];
      return false;
    }
  }

  get isPending(): boolean {
    return this.pending;
  }

  static openWrite(path: string, mode: FileMode = "text"): FileStream {
    return new FileStream(path, mode, false, []);
  }

  /** The content words (without the length word). */
  content(): readonly bigint[] {
    const length = Number(this.words[0] ?? 0n);
    return this.words.slice(1, 1 + length);
  }

  readWord(index: number): bigint | undefined {
    if (this.pending || this.failed || index < 0 || index >= this.words.length) return undefined;
    return this.words[index];
  }

  /** One `#` write: a single word at the index. */
  writeWord(index: number, word: bigint): boolean {
    if (this.pending || this.failed || index < 0) return false;
    if (this.mode === "text" && index > 0 && (word < 0n || word > 0x10ffffn)) return false;
    while (this.words.length <= index) this.words.push(0n);
    this.words[index] = word;
    return this.flush();
  }

  /** Sequential stream reading over the cache: the next
   *  content word, or undefined at end / on failure. */
  next(): bigint | undefined {
    if (this.failed) return undefined;
    const content = this.content();
    if (this.cursor >= content.length) return undefined;
    const word = content[this.cursor] as bigint;
    this.cursor += 1;
    return word;
  }

  /** n back from the already-read portion: back(0) is
   *  the last word read. Before the start, undefined. */
  back(n: number): bigint | undefined {
    if (this.failed || n < 0) return undefined;
    const at = this.cursor - 1 - n;
    if (at < 0) return undefined;
    return this.content()[at];
  }

  close(): boolean {
    return !this.pending && !this.failed && this.flush();
  }

  private flush(): boolean {
    try {
      writeFileSync(this.path, encode(this.content(), this.mode));
      return true;
    } catch {
      return false;
    }
  }
}

function decode(bytes: Uint8Array, mode: FileMode): bigint[] {
  if (mode === "text") {
    return [...new TextDecoder().decode(bytes)].map((ch) => BigInt(ch.codePointAt(0) as number));
  }
  const words: bigint[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0; at + 8 <= bytes.byteLength; at += 8) words.push(view.getBigInt64(at, true));
  return words;
}

function encode(content: readonly bigint[], mode: FileMode): Uint8Array {
  if (mode === "text") {
    return new TextEncoder().encode(content.map((w) => String.fromCodePoint(Number(w))).join(""));
  }
  const bytes = new Uint8Array(content.length * 8);
  const view = new DataView(bytes.buffer);
  content.forEach((word, i) => view.setBigInt64(i * 8, word, true));
  return bytes;
}

/** Bind a stream into a compiled module's memory region
 *  before a call: [length, ...content] as i64 words at
 *  the base address. The compiled `#` writes and static
 *  gets then speak the same protocol as the oracle
 *  device. */
export function preloadRegion(memory: { buffer: ArrayBuffer }, base: bigint, stream: FileStream): void {
  const view = new DataView(memory.buffer);
  const content = stream.content();
  view.setBigInt64(Number(base), BigInt(content.length), true);
  content.forEach((word, i) => view.setBigInt64(Number(base) + 8 * (i + 1), word, true));
}

/** Take a compiled module's memory region back into the
 *  stream after a call and write the file. Answers false
 *  on a failed stream or an unwritable path. */
export function extractRegion(memory: { buffer: ArrayBuffer }, base: bigint, stream: FileStream): boolean {
  if (stream.failed) return false;
  const view = new DataView(memory.buffer);
  const length = Number(view.getBigInt64(Number(base), true));
  if (length < 0) return false;
  const words: bigint[] = [BigInt(length)];
  for (let i = 0; i < length; i++) words.push(view.getBigInt64(Number(base) + 8 * (i + 1), true));
  // Host-side extraction, not a language `#`: lay the
  // region words in one by one through the single-write
  // device face.
  for (let i = 0; i < words.length; i++) {
    if (!stream.writeWord(i, words[i] as bigint)) return false;
  }
  return stream.close();
}

/** A library source arriving by async IO (2026-12-24):
 *  ordinary IO is async, so loading a library — fs.sn
 *  itself — is async too. The host hands this in through
 *  `imports` by name; while pending, `arrived` is
 *  undefined and the reader spreads nothing, recording
 *  the import unresolved with a not-yet note (named,
 *  never a silent empty library). deliver() is the
 *  arrival event (SDK/host side): the source stands,
 *  and re-reading the same program spreads the face.
 *  A missing library is only known at delivery, where
 *  it stays not-arrived — the spread keeps answering
 *  not-yet by name, like a failed async ask answers
 *  !_ thereafter. Nothing blocks. */
export class AsyncLibrary {
  private pending = true;
  private source: string | undefined;
  private readonly path: string;

  private constructor(path: string) {
    this.path = path;
  }

  static open(path: string): AsyncLibrary {
    return new AsyncLibrary(path);
  }

  get isPending(): boolean {
    return this.pending;
  }

  /** The arrived source, or undefined while pending /
   *  after a failed delivery. The reader's seat. */
  get arrived(): string | undefined {
    return this.source;
  }

  /** The arrival event: read the library file now.
   *  Answers whether the source stands. Delivering
   *  twice is a no-op standing answer. */
  deliver(): boolean {
    if (!this.pending) return this.source !== undefined;
    this.pending = false;
    try {
      this.source = readFileSync(this.path, "utf8");
      return true;
    } catch {
      this.source = undefined;
      return false;
    }
  }
}
