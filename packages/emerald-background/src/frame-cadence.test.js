import assert from "node:assert/strict";
import { test } from "node:test";
import { createFrameCadence } from "./frame-cadence.js";

function sample(cadence, start, end, refreshRate) {
  let rendered = 0;
  let tooSlow = false;
  for (let frame = 0; start + frame * 1000 / refreshRate < end; frame++) {
    const time = start + frame * 1000 / refreshRate;
    if (cadence.shouldRender(time)) {
      rendered++;
      tooSlow ||= cadence.isTooSlow(time);
    }
  }
  return { rendered, tooSlow };
}

test("meets both render targets on common refresh rates", () => {
  for (const fps of [24, 30]) {
    for (const refreshRate of [30, 60, 120]) {
      const result = sample(createFrameCadence(fps), 0, 6000, refreshRate);
      assert.equal(result.tooSlow, false);
      assert.ok(Math.abs(result.rendered - fps * 6) <= 1);
    }
  }
});

test("recovers from one slow window and catches consecutive misses", () => {
  const cadence = createFrameCadence(24);
  assert.equal(sample(cadence, 0, 3100, 10).tooSlow, false);
  assert.equal(sample(cadence, 3100, 5300, 60).tooSlow, false);
  assert.equal(sample(cadence, 5300, 9900, 10).tooSlow, true);
});

test("starts fresh after a tier change or visibility resume", () => {
  const oldCadence = createFrameCadence(30);
  assert.equal(sample(oldCadence, 0, 3100, 10).tooSlow, false);
  const resumedCadence = createFrameCadence(24);
  assert.equal(sample(resumedCadence, 70_000, 73_100, 10).tooSlow, false);
  assert.equal(sample(resumedCadence, 73_100, 75_300, 10).tooSlow, true);
});
