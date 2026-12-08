import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availableItems, bowlSpec, boxPrice, defaultBowl, describeBowl, quoteBowl, type CustomItem } from './custom-box';

const item = (p: Partial<CustomItem> & Pick<CustomItem, 'id' | 'component' | 'rate'>): CustomItem => ({
  diet: 'any', name: p.id, unit: 'g', min_qty: 100, step_qty: 50, max_qty: 200, default_qty: 100,
  calories: 100, protein: 10, carbs: 10, fat: 1, every_day: true, ...p,
});

// The 0060 seed rates.
const chicken = item({ id: 'chicken', component: 'protein', diet: 'non_veg', rate: 95, protein: 32, every_day: false });
const paneer = item({ id: 'paneer', component: 'protein', diet: 'veg', rate: 85 });
const salad = item({ id: 'salad', component: 'salad', rate: 39, step_qty: 100, max_qty: 100 });
const rice = item({ id: 'rice', component: 'carb', rate: 40, max_qty: 150 });
const millet = item({ id: 'millet', component: 'carb', rate: 50, max_qty: 150 });
const egg = item({ id: 'egg', component: 'side', diet: 'non_veg', unit: 'piece', rate: 15, min_qty: 0, step_qty: 1, max_qty: 3, default_qty: 1, protein: 6.3 });
const curd = item({ id: 'curd', component: 'side', diet: 'veg', unit: 'piece', rate: 15, min_qty: 0, step_qty: 1, max_qty: 2, default_qty: 1 });
const all = [chicken, paneer, salad, rice, millet, egg, curd];

test('standard non-veg bowl is 189, veg is 179', () => {
  const nv = quoteBowl(defaultBowl(all, 'non_veg'), all);
  assert.ok(nv.ok);
  assert.equal(nv.total, 189);
  assert.equal(describeBowl(nv.lines), '100 g chicken, 100 g salad, 100 g rice, 1 egg');
  const v = quoteBowl(defaultBowl(all, 'veg'), all);
  assert.ok(v.ok);
  assert.equal(v.total, 179);
});

test('bigger bowl prices per gram and piece', () => {
  const q = quoteBowl({ diet: 'non_veg', lines: [
    { itemId: 'chicken', qty: 150 }, { itemId: 'salad', qty: 100 }, { itemId: 'millet', qty: 150 }, { itemId: 'egg', qty: 2 },
  ] }, all);
  assert.ok(q.ok);
  assert.equal(q.total, Math.round(142.5 + 39 + 75 + 30)); // 287
  assert.equal(q.macros.protein, Math.round(1.5 * 32 + 10 + 1.5 * 10 + 2 * 6.3));
  const spec = bowlSpec(q);
  assert.equal(spec.total, 287);
  assert.deepEqual(spec.lines.map((l) => [l.component, l.qty, l.amount]), [['protein', 150, 142.5], ['salad', 100, 39], ['carb', 150, 75], ['side', 2, 30]]);
});

test('side at 0 is dropped; missing salad is rejected', () => {
  const ok = quoteBowl({ diet: 'non_veg', lines: [
    { itemId: 'chicken', qty: 100 }, { itemId: 'salad', qty: 100 }, { itemId: 'rice', qty: 100 }, { itemId: 'egg', qty: 0 },
  ] }, all);
  assert.ok(ok.ok);
  assert.equal(ok.total, 174);
  const bad = quoteBowl({ diet: 'non_veg', lines: [{ itemId: 'chicken', qty: 100 }, { itemId: 'rice', qty: 100 }] }, all);
  assert.equal(bad.ok, false);
});

test('rejects tampering: off-step, over max, wrong diet, two proteins, unknown item', () => {
  const base = [{ itemId: 'salad', qty: 100 }, { itemId: 'rice', qty: 100 }];
  const bad = (lines: { itemId: string; qty: number }[], diet: 'veg' | 'non_veg' = 'non_veg') =>
    quoteBowl({ diet, lines: [...lines, ...base] }, all).ok === false;
  assert.ok(bad([{ itemId: 'chicken', qty: 125 }]));
  assert.ok(bad([{ itemId: 'chicken', qty: 250 }]));
  assert.ok(bad([{ itemId: 'chicken', qty: 100.5 }]));
  assert.ok(bad([{ itemId: 'chicken', qty: 100 }], 'veg'));
  assert.ok(bad([{ itemId: 'chicken', qty: 100 }, { itemId: 'paneer', qty: 100 }]));
  assert.ok(bad([{ itemId: 'nope', qty: 100 }]));
});

test('availability: daily tick, sold out, cap', () => {
  const daily = [{ item_id: 'chicken', cap: 2, sold_out: false }, { item_id: 'rice', cap: null, sold_out: true }];
  assert.deepEqual(availableItems([chicken, rice, millet], []).map((i) => i.id), ['rice', 'millet']); // chicken needs a tick
  assert.deepEqual(availableItems([chicken, rice, millet], daily).map((i) => i.id), ['chicken', 'millet']);
  assert.deepEqual(availableItems([chicken], daily, new Map([['chicken', 2]])), []);
  // A bowl with an item not on today's list is refused.
  assert.equal(quoteBowl(defaultBowl(all, 'non_veg'), availableItems(all, [])).ok, false);
});

test('weekly 5% and monthly 10% off', () => {
  const s = { weekly_off_pct: 5, monthly_off_pct: 10 };
  assert.equal(boxPrice(189, 'single', s), 189);
  assert.equal(boxPrice(189, 'weekly', s), 180);
  assert.equal(boxPrice(189, 'monthly', s), 170);
});
