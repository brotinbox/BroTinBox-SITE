import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addonTotal, assortedDay, rotationPick } from './juice-rotation';

test('assorted juices cost the sum of each day', () => {
  assert.equal(rotationPick(['a', 'b', 'c'], 3), 'a');
  assert.equal(addonTotal({ price: 69, rotation: [[69, 59], [59, 49], [49, 69]] }, 5), 69 + 59 + 49 + 69 + 59);
  assert.equal(addonTotal({ price: 69, qty: 2, rotation: [[69, 59], [59, 49]] }, 2), 69 + 59 + 59 + 49);
  assert.equal(addonTotal({ price: 50, qty: 2 }, 6), 600);
});

test('assorted juices follow the calendar and never repeat on one day', () => {
  const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const ids = (xs: { id: string }[]) => xs.map((x) => x.id).join('');
  assert.equal(ids(assortedDay(list, 'c', 0, 1)), 'c');
  assert.equal(ids(assortedDay(list, 'c', 0, 2)), 'ca');   // 2 a day: different juices
  assert.equal(ids(assortedDay(list, null, 4, 2)), 'bc');  // no calendar juice: old cycle
  assert.equal(ids(assortedDay(list, 'gone', 2, 1)), 'c'); // juice taken off sale
  assert.equal(ids(assortedDay(list, 'c', 0, 1, 1)), 'a'); // dinner-only plan: dinner juice
});
