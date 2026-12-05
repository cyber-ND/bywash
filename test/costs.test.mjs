import { test } from "node:test";
import assert from "node:assert/strict";
import { netMinutes, autoAdvanceThreshold, REVIEW_MINUTES, per100 } from "../src/costs.js";

test("routing to a human is the zero point", () => {
  assert.equal(netMinutes({ routedToHuman: true, needsHuman: true }), 0);
  assert.equal(netMinutes({ routedToHuman: true, needsHuman: false }), 0);
});

test("auto-advancing a rubber stamp saves exactly one review", () => {
  assert.equal(netMinutes({ routedToHuman: false, needsHuman: false }), REVIEW_MINUTES);
});

test("a miss costs K reviews, and K is the exposed trade-off", () => {
  assert.equal(netMinutes({ routedToHuman: false, needsHuman: true }, 10), -10 * REVIEW_MINUTES);
  assert.equal(netMinutes({ routedToHuman: false, needsHuman: true }, 1), -1 * REVIEW_MINUTES);
});

test("the threshold is 1/K, so a bigger K is more cautious", () => {
  assert.equal(autoAdvanceThreshold(10), 0.1);
  assert.equal(autoAdvanceThreshold(4), 0.25);
  assert.ok(autoAdvanceThreshold(20) < autoAdvanceThreshold(5));
});

test("per100 handles an empty stream without dividing by zero", () => {
  assert.equal(per100(0, 0), 0);
});
