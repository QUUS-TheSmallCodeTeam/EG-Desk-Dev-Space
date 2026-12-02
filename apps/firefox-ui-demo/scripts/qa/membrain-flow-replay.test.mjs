import test from "node:test";
import assert from "node:assert/strict";
import { diff, mask } from "./membrain-flow-replay.mjs";
test("stub store delta preserves boundaries and deletion", () => {
  const d = diff(
    { facts: { a: { time: "future" }, b: { x: 0 } } },
    { facts: { a: { time: "present" }, c: { subject: "fixture" } } },
  );
  assert.deepEqual(d.facts, {
    added: [{ subject: "fixture" }],
    changed: [{ before: { time: "future" }, after: { time: "present" } }],
    removed: [{ x: 0 }],
  });
});
test("redacts credentials", () =>
  assert.equal(
    mask("api_key=fake alice@example.org"),
    "api_key=[가림] [가림]",
  ));
