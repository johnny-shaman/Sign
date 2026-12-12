import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { FileStream } from "../src/fileio.js";
import { deserializeStage1, serializeStage1, type Stage1Roots } from "../src/phaseio.js";

/** Phase files (2026-12-12): stage1's live output
 *  (defs, pats, sig, tab) written to a words file and
 *  rebuilt into a fresh heap for genModule2. Structure-
 *  aware serialization; unknown shapes refuse loudly. */

const BASE = 143864n;

/** Tiny bump allocator over a synthetic heap image. */
function heap(): { memory: { buffer: ArrayBuffer }; alloc: (slots: bigint[]) => bigint; top: () => bigint } {
  const memory = { buffer: new ArrayBuffer(1 << 20) };
  const view = new DataView(memory.buffer);
  let top = BASE;
  const alloc = (slots: bigint[]): bigint => {
    const addr = top;
    top += 8n * BigInt(slots.length + 1);
    view.setBigInt64(Number(addr), BigInt(slots.length), true);
    slots.forEach((v, i) => view.setBigInt64(Number(addr) + 8 * (i + 1), v, true));
    return addr;
  };
  return { memory, alloc, top: () => top };
}

function cons(alloc: (slots: bigint[]) => bigint, heads: bigint[], vesselEnd = false): bigint {
  let rest = vesselEnd ? alloc([0n]) : 0n;
  for (let i = heads.length - 1; i >= 0; i--) rest = alloc([heads[i] as bigint, rest]);
  return rest;
}

/** One def with a block body exercising tree tags, a
 *  bracket seat, an assertion in sig, and a name table.
 *  Includes heap-range literals (65536, 4294967296):
 *  scalars must cross as scalars, never remapped. */
function fixture(): { memory: { buffer: ArrayBuffer }; roots: Stage1Roots } {
  const { memory, alloc } = heap();
  const num = (v: bigint): bigint => alloc([1n, v]);
  const name = (id: bigint): bigint => alloc([2n, id]);
  const body = alloc([10n, cons(alloc, [
    alloc([11n, alloc([7n, 61n, alloc([5n, name(10n), 0n]), num(0n)]), num(65536n)]),
    alloc([12n, alloc([4n, 1n, cons(alloc, [
      alloc([15n, alloc([16n, cons(alloc, [num(4294967296n), alloc([21n, 12354n]), alloc([20n, 4294967295n, 1n])])])]),
      alloc([18n, name(10n), num(1n), num(3n)]),
      alloc([6n, name(10n), 1n]),
      alloc([19n, 126n, num(1n), num(5n)]),
    ])])]),
  ])]);
  const def = alloc([1n, alloc([0n, 10n]), body]);
  const defs = cons(alloc, [def]);
  const seat = alloc([14n, cons(alloc, [alloc([13n, 10n])])]);
  const pats = cons(alloc, [alloc([cons(alloc, [seat])]), 0n]);
  const shapes = cons(alloc, [alloc([1n, 1n]), alloc([2n, 2n])]);
  const assertions = cons(alloc, [alloc([0n, shapes])]);
  const sig = cons(alloc, [alloc([1n, 1n, -1n, assertions]), alloc([2n, 0n])], true);
  const tab = cons(alloc, [cons(alloc, [102n]), cons(alloc, [104n, 101n, 97n, 100n, 67n])]);
  return { memory, roots: { defs, pats, sig, tab } };
}

test("phaseio: stage1 output round-trips through a words file word-identically", () => {
  const { memory, roots } = fixture();
  const words = serializeStage1(memory, roots);
  const path = join(mkdtempSync(join(tmpdir(), "sign-phase-")), "stage1.words");
  const write = FileStream.openWrite(path, "words");
  assert.equal(write.writeWords(0, [BigInt(words.length), ...words]) && write.close(), true);

  const read = FileStream.openRead(path, "words");
  assert.equal(read.failed, false);
  const fresh = heap();
  const { roots: rebuilt, top } = deserializeStage1(fresh.memory, read.content(), BASE);
  assert.ok(top > BASE);
  assert.deepEqual(serializeStage1(fresh.memory, rebuilt), words);
});

test("phaseio: missing phase file is a failed stream (!_), deserialize refuses loudly", () => {
  const read = FileStream.openRead(join(tmpdir(), "sign-phase-absent-xyz.words"), "words");
  assert.equal(read.failed, true);
  assert.equal(read.next(), undefined);
  assert.throws(() => deserializeStage1(heap().memory, read.content(), BASE), /refused/);
});

test("phaseio: unknown tree tag and trailing words refuse, never approximate", () => {
  const { memory, alloc } = heap();
  const bad = alloc([99n, 0n]);
  const roots: Stage1Roots = {
    defs: cons(alloc, [alloc([1n, alloc([0n]), bad])]),
    pats: 0n,
    sig: 0n,
    tab: 0n,
  };
  assert.throws(() => serializeStage1(memory, roots), /unknown tree tag 99/);
  const { memory: m2, roots: good } = fixture();
  const words = serializeStage1(m2, good);
  assert.throws(() => deserializeStage1(heap().memory, [...words, 7n], BASE), /trailing words/);
});
