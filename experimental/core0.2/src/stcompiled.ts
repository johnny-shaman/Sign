import { emitSnir, snirPinsFromSt } from "./snir-emit.js";
import { runForth, type ForthProgram, type Word } from "./snir.js";
import { readProgram, type Tree } from "./syntax.js";
import { runStTest } from "./sttest.js";
import type { Pin } from "./codegen-direct.js";

/**
 * The same *.st propositions after compilation
 * (2026-12-24: 「同じテストがコンパイル後に通るかを
 * チェック」). A .st is a same-name test evaluated by
 * the same evaluator as the .sn and a proxy collecting
 * type information; the runtime binary carries no
 * types. This harness takes each proposition exactly
 * as written, wraps it as a synthetic definition
 * `stCheckN : (<proposition>)`, emits the whole bundle
 * plus the checks to SNIR (Forth form), and runs each
 * check: PRESENT of the proposition's value is the
 * compiled pass/fail, compared against the
 * interpreter's pass/open for the same proposition.
 *
 * A blank2 proposition group (several infix members in
 * one row) is checked at its last member: a dropped
 * member makes the last index absent, so the group
 * passes compiled exactly when every member stands.
 *
 * Directions are kept apart, never folded into one
 * mismatch count:
 *   interp pass / compiled pass  -- agreement
 *   interp pass / compiled fail  -- compiled divergence
 *   interp open / compiled pass  -- the interpreter's
 *     vessel dissolution where the word stream keeps
 *     the vessel; a divergence to name, not agreement
 *   interp open / compiled fail  -- agreement (open)
 *   crash                        -- no compiled answer
 *     (named, with the proposition)
 *
 * The same word stream, with the check words as the
 * main stream, is what direct ELF generation consumes
 * (emitX64 + assembleElfX64); `checkWords` builds that
 * stream for a chosen set of proposition indices, so
 * a crashing proposition can be named and excluded
 * from the ELF stream instead of hanging it.
 */

export type CompiledAnswer = "pass" | "open" | "crash";

export interface CompiledRow {
  readonly index: number;
  readonly text: string;
  readonly interpPass: boolean;
  readonly snir: CompiledAnswer;
  readonly crash?: string;
  /** blank2 group: check the last member's presence. */
  readonly groupMembers: number;
}

export interface StCompiledResult {
  readonly rows: readonly CompiledRow[];
  readonly emitOpen: readonly string[];
  readonly pinOpen: readonly string[];
  readonly uintPinSeat: readonly string[];
  readonly unobservedPinSeat: readonly string[];
  readonly prog: ForthProgram;
  readonly pins: Map<string, Pin>;
}

const unwrap = (t: Tree): Tree =>
  t.type === "bracket" ? unwrap(t.inner) : t;

export function runStCompiled(sn: string, st: string): StCompiledResult {
  const interp = runStTest(sn, st);
  const { pins, open: pinOpen, uintPinSeat,
    unobservedPinSeat } = snirPinsFromSt(interp.pins);
  const lines = readProgram(st).rows.filter((r) => r.type === "line");
  const checks = interp.tests
    .map((t, i) => `stCheck${i} : (${t.text})`)
    .join("\n");
  // The stCheck definitions are reached only by the
  // checkWords stream swapped in below, never by the
  // entry stream emitSnir builds; name them as roots so
  // snir-dead-def-elim keeps them (and what they reach).
  const emitted = emitSnir(sn + "\n" + checks, new Set(pins.keys()), {
    roots: interp.tests.map((_, i) => `stCheck${i}`),
  });
  const rows: CompiledRow[] = interp.tests.map((t, i) => {
    const line = lines[i];
    const top = line === undefined ? undefined : unwrap(line.tree);
    const members = top?.type === "construct"
      ? top.items.map(unwrap)
      : top === undefined ? [] : [top];
    const group = members.length > 1 &&
      members.every((m) => m.type === "infix");
    const groupMembers = group ? members.length : 1;
    emitted.prog.words = checkWords([i], [groupMembers]);
    const io = { log: [] as (number | string)[] };
    let snir: CompiledAnswer;
    let crash: string | undefined;
    try {
      runForth(emitted.prog, io);
      snir = Number(io.log[0]) === 1 ? "pass" : "open";
    } catch (error) {
      snir = "crash";
      crash = error instanceof Error ? error.message : String(error);
    }
    return {
      index: i,
      text: t.text,
      interpPass: t.pass,
      snir,
      ...(crash === undefined ? {} : { crash }),
      groupMembers,
    };
  });
  return {
    rows,
    emitOpen: emitted.open,
    pinOpen,
    uintPinSeat,
    unobservedPinSeat,
    prog: emitted.prog,
    pins,
  };
}

/** The main stream that runs the named checks and
 *  emits one 0/1 line per check, in order. */
export function checkWords(
  indices: readonly number[],
  groupMembers: readonly number[],
): Word[] {
  const words: Word[] = [];
  indices.forEach((index, j) => {
    words.push(["CALL", `stCheck${index}`]);
    const members = groupMembers[j] ?? 1;
    if (members > 1) words.push(["LIT", members - 1], ["GET"]);
    words.push(["PRESENT"], ["EMIT"], ["DROP"]);
  });
  words.push(["LIT", 0], ["HALT"]);
  return words;
}
