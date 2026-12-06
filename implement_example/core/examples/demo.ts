/**
 * A tiny runnable tour of the core. Run with:
 *   npm run build && node dist/examples/demo.js
 *
 * Builds one small diagram, then shows, in order:
 *   1. a path and a direct arrow are NOT equal yet
 *   2. declaring their equality makes the diagram commute
 *   3. identity laws
 *   4. a Yoneda profile (an identifier read from its arrows)
 *   5. a composition the core refuses (mismatched endpoints)
 */
import { Core } from "../src/core.js";

const core = new Core();

const a = core.node();
const b = core.node();
const c = core.node();

console.log("identifiers (opaque, nothing stored on them):", a, b, c);

const f = core.arrow({ head: "買う" }, a, b);
const g = core.arrow({ head: "届く" }, b, c);
const direct = core.arrow({ head: "手に入る" }, a, c);
const plus = core.arrow({ head: "+" }, a, b);
const plus2 = core.arrow({ head: "+", object: "2" }, a, b);

for (const arrow of core.arrows()) {
  console.log(
    `arrow ${arrow.id}: ${arrow.from} --${arrow.verb.head}` +
      `${arrow.verb.object === undefined ? "" : ` ${arrow.verb.object}`}--> ${arrow.to}`,
  );
}
console.log("note: [+] and [+ 2] are different arrows:", plus.id !== plus2.id);

const path = core.compose(f, g);
console.log("\n1) path 買う;届く  ==  direct 手に入る ?", core.equal(path, direct));

core.declareEqual(path, direct);
console.log("2) after declareEqual(path, direct)      ?", core.equal(path, direct));

console.log(
  "3) identity: id;買う == 買う ?",
  core.equal(core.compose(core.identity(a), f), f),
  "/ 買う;id == 買う ?",
  core.equal(core.compose(f, core.identity(b)), f),
);

const profile = core.yoneda(b);
console.log(
  `\n4) yoneda(${b}): incoming = [${profile.incoming.map((x) => x.verb.head).join(", ")}],`,
  `outgoing = [${profile.outgoing.map((x) => x.verb.head).join(", ")}]`,
);

try {
  // g ends at c; f starts at a. This composition must be refused.
  core.compose(g, f);
  console.log("5) compose(届く, 買う): unexpectedly allowed");
} catch (error) {
  console.log("5) compose(届く, 買う): refused —", (error as Error).message);
}
