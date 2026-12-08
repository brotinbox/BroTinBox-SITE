import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addonTotal, rotationPick } from './juice-rotation';

test('assorted juices cycle and cost the sum of each day', () => {
  assert.equal(rotationPick(['a', 'b', 'c'], 3), 'a');
  assert.equal(addonTotal({ price: 69, rotation: [69, 59, 49] }, 5), 69 + 59 + 49 + 69 + 59);
  assert.equal(addonTotal({ price: 69, qty: 2, rotation: [69, 59] }, 2), 256);
  assert.equal(addonTotal({ price: 50, qty: 2 }, 6), 600);
});
