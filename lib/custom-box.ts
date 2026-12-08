/**
 * The Custom box (build your bowl): ONE place for its rules. Used by the
 * builder page (preview), the server quote (the real charge), the cook sheet
 * and messages. Pure functions, safe on client and server.
 *
 *   A bowl = exactly one protein, one salad, one carb, and at most one side
 *   (egg for non-veg, a curd cup for veg), each in steps between min and max.
 *   unit 'g'     → rate and macros are per 100 g
 *   unit 'piece' → rate and macros are per piece
 *   Price = sum of lines, rounded to the rupee. Standard non-veg bowl = ₹189.
 *   Weekly / monthly take a percentage off each box (site_settings.custom_box).
 *
 * Tables: custom_box_items, custom_box_daily (migration 0060).
 * Plan: docs/custom-box-plan.md. Test: lib/custom-box.test.ts.
 */

export type CustomComponent = 'protein' | 'salad' | 'carb' | 'side';
export type CustomDiet = 'veg' | 'non_veg';
export type CustomPlan = 'single' | 'weekly' | 'monthly';

export type CustomItem = {
  id: string;
  component: CustomComponent;
  diet: CustomDiet | 'any';
  name: string;
  unit: 'g' | 'piece';
  min_qty: number;
  step_qty: number;
  max_qty: number;
  default_qty: number;
  rate: number;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  menu_item_id?: string | null;
  image_url?: string | null;
  description?: string | null;
  every_day?: boolean;
  is_active?: boolean;
  sort_order?: number;
};

/** A row of custom_box_daily for one date + slot. */
export type CustomDaily = { item_id: string; cap: number | null; sold_out: boolean };

export type BowlLine = { itemId: string; qty: number };
export type Bowl = { diet: CustomDiet; lines: BowlLine[] };

export type Macros = { calories: number; protein: number; carbs: number; fat: number };
export type PricedLine = BowlLine & { item: CustomItem; amount: number };
export type BowlQuote =
  | { ok: true; lines: PricedLine[]; total: number; macros: Macros }
  | { ok: false; error: string };

export type CustomBoxSettings = { enabled: boolean; weekly_off_pct: number; monthly_off_pct: number };

const REQUIRED: CustomComponent[] = ['protein', 'salad', 'carb'];
const ORDER: CustomComponent[] = ['protein', 'salad', 'carb', 'side'];

/** Supabase returns numeric columns as strings: call this on every row read. */
export function toCustomItem(row: Record<string, unknown>): CustomItem {
  const n = (k: string) => Number(row[k] ?? 0);
  return {
    ...(row as unknown as CustomItem),
    min_qty: n('min_qty'), step_qty: n('step_qty'), max_qty: n('max_qty'), default_qty: n('default_qty'),
    rate: n('rate'), calories: n('calories'), protein: n('protein'), carbs: n('carbs'), fat: n('fat'),
  };
}

/** How many "units" a quantity is: grams count per 100 g, pieces count one each. */
const units = (item: CustomItem, qty: number) => (item.unit === 'g' ? qty / 100 : qty);

export const lineAmount = (item: CustomItem, qty: number) => units(item, qty) * item.rate;

const fitsDiet = (item: CustomItem, diet: CustomDiet) => item.diet === 'any' || item.diet === diet;

/**
 * Items a customer can pick for one date + slot: active, and either on every
 * day or ticked for that day; not sold out; under the cap. `sold` = boxes
 * already booked per item id (0 until migration 0061 counts them).
 */
export function availableItems(items: CustomItem[], daily: CustomDaily[], sold: Map<string, number> = new Map()): CustomItem[] {
  const byId = new Map(daily.map((d) => [d.item_id, d]));
  return items.filter((it) => {
    if (it.is_active === false) return false;
    const d = byId.get(it.id);
    if (!it.every_day && !d) return false;
    if (d?.sold_out) return false;
    if (d?.cap != null && (sold.get(it.id) ?? 0) >= d.cap) return false;
    return true;
  });
}

/** The pre-filled bowl: first available item of each part at its default qty. */
export function defaultBowl(available: CustomItem[], diet: CustomDiet): Bowl {
  const lines: BowlLine[] = [];
  for (const c of ORDER) {
    const it = available.find((x) => x.component === c && fitsDiet(x, diet));
    if (it && it.default_qty > 0) lines.push({ itemId: it.id, qty: it.default_qty });
  }
  return { diet, lines };
}

/**
 * Checks a bowl against the items on sale and prices it. This is the trust
 * boundary: the server must call it with the list it loaded itself, never
 * with prices sent by the browser.
 */
export function quoteBowl(bowl: Bowl, available: CustomItem[]): BowlQuote {
  if (bowl.diet !== 'veg' && bowl.diet !== 'non_veg') return { ok: false, error: 'Pick veg or non-veg.' };
  const byId = new Map(available.map((i) => [i.id, i]));
  const seen = new Set<CustomComponent>();
  const lines: PricedLine[] = [];

  for (const line of bowl.lines) {
    if (line.qty === 0) continue; // a side set to 0 = no side
    const item = byId.get(line.itemId);
    if (!item) return { ok: false, error: 'An item in your bowl is not available for this day. Please pick again.' };
    if (!fitsDiet(item, bowl.diet)) return { ok: false, error: `${item.name} is not in the ${bowl.diet === 'veg' ? 'veg' : 'non-veg'} bowl.` };
    if (seen.has(item.component)) return { ok: false, error: `Pick one ${item.component} only.` };
    seen.add(item.component);
    const { qty } = line;
    if (!Number.isInteger(qty) || qty < item.min_qty || qty > item.max_qty || (qty - item.min_qty) % item.step_qty !== 0) {
      return { ok: false, error: `${item.name}: pick ${item.min_qty} to ${item.max_qty}${item.unit === 'g' ? ' g' : ''}.` };
    }
    lines.push({ ...line, item, amount: lineAmount(item, qty) });
  }

  const missing = REQUIRED.find((c) => !seen.has(c));
  if (missing) return { ok: false, error: `Add a ${missing} to your bowl.` };

  lines.sort((a, b) => ORDER.indexOf(a.item.component) - ORDER.indexOf(b.item.component));
  return { ok: true, lines, total: Math.round(lines.reduce((s, l) => s + l.amount, 0)), macros: bowlMacros(lines) };
}

export function bowlMacros(lines: { item: CustomItem; qty: number }[]): Macros {
  const sum = (k: keyof Macros) => Math.round(lines.reduce((s, l) => s + units(l.item, l.qty) * l.item[k], 0));
  return { calories: sum('calories'), protein: sum('protein'), carbs: sum('carbs'), fat: sum('fat') };
}

/** Price of one box on a plan: weekly / monthly take their percentage off. */
export function boxPrice(total: number, plan: CustomPlan, s: Pick<CustomBoxSettings, 'weekly_off_pct' | 'monthly_off_pct'>): number {
  const off = plan === 'weekly' ? s.weekly_off_pct : plan === 'monthly' ? s.monthly_off_pct : 0;
  return Math.round(total * (1 - off / 100));
}

/**
 * The frozen bowl stored on the order (subscriptions.preferences.custom_spec)
 * and copied to each delivery (migration 0061). Build it only from quoteBowl.
 */
export type CustomSpec = {
  total: number;
  lines: { item_id: string; menu_item_id: string | null; name: string; component: CustomComponent; unit: 'g' | 'piece'; qty: number; rate: number; amount: number }[];
};
export const bowlSpec = (q: Extract<BowlQuote, { ok: true }>): CustomSpec => ({
  total: q.total,
  lines: q.lines.map((l) => ({
    item_id: l.item.id, menu_item_id: l.item.menu_item_id ?? null, name: l.item.name, component: l.item.component,
    unit: l.item.unit, qty: l.qty, rate: l.item.rate, amount: Math.round(l.amount * 100) / 100,
  })),
});

/** "150 g Mint Grilled Chicken, 100 g Sweet Corn Salad, 100 g Plain rice, 2 Boiled egg": cook sheet + messages. */
export const describeBowl = (lines: { item: CustomItem; qty: number }[]) =>
  lines.map((l) => (l.item.unit === 'g' ? `${l.qty} g ${l.item.name}` : `${l.qty} ${l.item.name}`)).join(', ');
