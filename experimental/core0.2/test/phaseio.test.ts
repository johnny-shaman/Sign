import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { evaluateProgram, printValue } from "../src/evaluate.js";
import { FileStream } from "../src/fileio.js";
import { deriveHeader } from "../src/types.js";
import {
  decodeStage1, deserializeStage1, encodeStage1, mergeStage1, serializeStage1,
  type PhaseTree, type Stage1Data, type Stage1Roots,
} from "../src/phaseio.js";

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
  assert.equal(
    [BigInt(words.length), ...words].every((word, i) => write.writeWord(i, word)) && write.close(),
    true,
  );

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

/** Per-module merge: ids remap by name, first def wins,
 *  duplicates must agree, len2 sig normalizes to the
 *  stMerge shape, conflicts refuse loudly. */
function moduleData(tabNames: string[], defs: { name: string; arity: bigint; body: PhaseTree }[]): Stage1Data {
  const idOf = (n: string): bigint => BigInt(tabNames.indexOf(n) + 1);
  return {
    defs: { items: defs.map((d) => ({ id: idOf(d.name), params: [0n], body: d.body })), terminator: 0 },
    pats: { items: defs.map(() => ({ items: [], terminator: 0 as const })), terminator: 0 },
    sig: { items: defs.map((d) => ({ id: idOf(d.name), arity: d.arity })), terminator: 0 },
    tab: {
      items: tabNames.map((n) => ({ items: [...n].map((c) => BigInt(c.codePointAt(0) as number)), terminator: 0 as const })),
      terminator: 0,
    },
  };
}

test("phaseio merge: remaps ids by name, first wins, pads sig to four slots", () => {
  const callFa: PhaseTree = { tag: 4, scalars: [2n], subs: [], cons: { items: [], terminator: 0 } };
  const a = moduleData(["fa", "x"], [{ name: "fa", arity: 1n, body: { tag: 1, scalars: [7n], subs: [] } }]);
  // beta tab order differs: fb=1, fa=2; fa duplicate identical, fb calls fa (id 2 here).
  const b = moduleData(["fb", "fa"], [
    { name: "fa", arity: 1n, body: { tag: 1, scalars: [7n], subs: [] } },
    { name: "fb", arity: 1n, body: callFa },
  ]);
  const merged = decodeStage1(mergeStage1([encodeStage1(a), encodeStage1(b)]));
  assert.deepEqual(merged.defs.items.map((d) => d.id), [1n, 3n]);
  const fb = merged.defs.items[1] as (typeof merged.defs.items)[number];
  assert.equal(fb.body.scalars[0], 1n); // call remapped to global fa id
  assert.ok(merged.sig.items.every((s) => s.size === -1n && s.assertions?.items.length === 0));
  assert.deepEqual(encodeStage1(decodeStage1(encodeStage1(merged))), encodeStage1(merged));
});

test("phaseio merge: differing duplicate and arity conflict refuse loudly", () => {
  const a = moduleData(["fa"], [{ name: "fa", arity: 1n, body: { tag: 1, scalars: [7n], subs: [] } }]);
  const diff = moduleData(["fa"], [{ name: "fa", arity: 1n, body: { tag: 1, scalars: [8n], subs: [] } }]);
  assert.throws(() => mergeStage1([encodeStage1(a), encodeStage1(diff)]), /duplicate def fa differs/);
  const arity = moduleData(["fa"], [{ name: "fa", arity: 2n, body: { tag: 1, scalars: [7n], subs: [] } }]);
  assert.throws(() => mergeStage1([encodeStage1(a), encodeStage1(arity)]), /arity conflict/);
});

test("phaseio: analysis seats 15/16 and extended sig length 6 round-trip", () => {
  const data = moduleData(["fa"], [{ name: "fa", arity: 1n, body: { tag: 1, scalars: [7n], subs: [] } }]);
  data.pats.items[0] = {
    items: [
      { tag: 15, id: 1n },
      { tag: 16, h: 1n, t: 1n, shapes: { items: [[1n, 1n], [2n, 2n]], terminator: 0 } },
    ],
    terminator: 0,
  };
  data.sig.items[0] = { id: 1n, arity: 1n, size: -1n, raw: 3n, mask: 5n, rel: 1n, proj: 0n };
  const words = encodeStage1(data);
  assert.deepEqual(decodeStage1(words), data);
  assert.deepEqual(encodeStage1(decodeStage1(words)), words);
});

/** selfhost/phaseio.sn: the stage1 merge written in Sign
 *  (mjs -> *.sn, second piece after bin/option.sn).
 *  mergeWords takes a cons of chunked phase-word inputs ([total, [groups of 32-word chunks, 0]]) and a
 *  parallel stub mask; answers merged words identical to
 *  mergeStage1, or [negative code, detail id] on refusal
 *  (-4 duplicate differs, -5 arity, -6 sig, -8 shape). */
test("phaseio.sn: Sign-written merge agrees with mergeStage1 word for word", () => {
  const callFa: PhaseTree = { tag: 4, scalars: [2n], subs: [], cons: { items: [], terminator: 0 } };
  const a = moduleData(["fa", "x"], [{ name: "fa", arity: 1n, body: { tag: 1, scalars: [7n], subs: [] } }]);
  const b = moduleData(["fb", "fa"], [
    { name: "fa", arity: 1n, body: { tag: 1, scalars: [7n], subs: [] } },
    { name: "fb", arity: 1n, body: callFa },
  ]);
  // Synthetic ids (past the name table) alpha-normalize:
  // a's param 5 / seat 6 and b's 9 / 10 are the same def.
  const syn = (param: bigint, seat: bigint): Stage1Data => {
    const d = moduleData(["fa"], [{ name: "fa", arity: 1n, body: { tag: 2, scalars: [param], subs: [] } }]);
    (d.defs.items[0] as { params: bigint[] }).params = [param];
    d.pats.items[0] = { items: [{ tag: 13, id: seat }], terminator: 0 };
    return d;
  };
  const diff = moduleData(["fa"], [{ name: "fa", arity: 1n, body: { tag: 1, scalars: [8n], subs: [] } }]);
  const cases: { inputs: bigint[][]; stub: number[] }[] = [
    { inputs: [encodeStage1(a), encodeStage1(b)], stub: [0, 0] },
    { inputs: [encodeStage1(syn(5n, 6n)), encodeStage1(syn(9n, 10n))], stub: [0, 0] },
    { inputs: [encodeStage1(a), encodeStage1(diff)], stub: [0, 1] },
    { inputs: [encodeStage1(a), encodeStage1(diff)], stub: [0, 0] },
  ];
  let src = readFileSync(join(process.cwd(), "selfhost/phaseio.sn"), "utf8") + "\n";
  cases.forEach((c, ci) => {
    c.inputs.forEach((w, ii) => {
      const chunks: string[] = [];
      for (let at = 0; at < w.length; at += 32) chunks.push(`[${w.slice(at, at + 32).join(" ")}]`);
      const groups: string[] = [];
      for (let at = 0; at < chunks.length; at += 32)
        groups.push(chunks.slice(at, at + 32).reduceRight((acc, c) => `[${c}, ${acc}]`, "0"));
      src += `mc${ci}_${ii} : ${groups.reduceRight((acc, g) => `[${g}, ${acc}]`, "0")}\nmw${ci}_${ii} : [${w.length}, [mc${ci}_${ii}, 0]]\n`;
    });
    src += `mergeWords [mw${ci}_0, [mw${ci}_1, 0]] [${c.stub.join(" ")}]\n`;
  });
  const { values } = evaluateProgram(src, { header: deriveHeader(src).header });
  const answers = values
    .filter((v) => v.text.startsWith("mergeWords"))
    .map((v) => (v.value === undefined ? "!_" : printValue(v.value as never)));
  assert.equal(answers.length, cases.length);
  cases.forEach((c, ci) => {
    const got = (answers[ci] as string).trim().split(/\s+/).map(Number);
    if (ci === 3) {
      assert.deepEqual(got, [-4, 1]); // duplicate fa differs, named refusal
      return;
    }
    const expected = mergeStage1(c.inputs, { stubInputs: c.stub.map((s) => s === 1) }).map(Number);
    assert.deepEqual(got, expected);
  });
});
