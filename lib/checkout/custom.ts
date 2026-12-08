import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseService } from '@/lib/supabase/admin';
import {
  availableItems, bowlSpec, boxPrice, quoteBowl, toCustomItem,
  type Bowl, type CustomBoxSettings, type CustomDaily, type CustomItem, type CustomPlan, type CustomSpec,
} from '@/lib/custom-box';

/**
 * Server price for a Custom box (build your bowl). The browser sends only
 * item ids and quantities; prices, limits and today's list come from the
 * database here (migrations 0060 / 0061).
 *
 *   single box      → must fit that day's list (ticked, not sold out, under its limit)
 *   weekly/monthly  → any active item; the same bowl every day (owner's decision, 7 Dec 2026)
 */

export type CustomQuote = { spec: CustomSpec; perBox: number; label: string };

const DEFAULTS: CustomBoxSettings = { enabled: false, weekly_off_pct: 5, monthly_off_pct: 10 };

export async function customBoxSettings(): Promise<CustomBoxSettings> {
  const { data } = await getSupabaseService().from('site_settings').select('value').eq('key', 'custom_box').maybeSingle();
  const v = (data?.value ?? {}) as Partial<CustomBoxSettings>;
  return {
    enabled: v.enabled === true,
    weekly_off_pct: clampPct(v.weekly_off_pct, DEFAULTS.weekly_off_pct),
    monthly_off_pct: clampPct(v.monthly_off_pct, DEFAULTS.monthly_off_pct),
  };
}
const clampPct = (v: unknown, d: number) => (typeof v === 'number' && v >= 0 && v <= 50 ? v : d);

/** What a customer can put in a bowl for this plan, date and slot (no costs). Used by the builder and the quote. */
export async function loadCustomItems(plan: CustomPlan, date: string, slot: 'lunch' | 'dinner'): Promise<CustomItem[]> {
  // New tables aren't in types/database.ts yet.
  const db = getSupabaseService() as unknown as SupabaseClient;
  const { data: rows, error } = await db.from('custom_box_items').select('*').eq('is_active', true);
  if (error) throw new Error('Custom box items could not be loaded. Please try again.');
  const items = (rows ?? []).map(toCustomItem);

  if (plan !== 'single') return items;
  const [{ data: daily }, { data: sold }] = await Promise.all([
    db.from('custom_box_daily').select('item_id, cap, sold_out').eq('day', date).eq('slot', slot),
    db.rpc('custom_box_sold', { p_day: date, p_slot: slot }),
  ]);
  const soldMap = new Map(((sold ?? []) as { item_id: string; boxes: number }[]).map((s) => [s.item_id, Number(s.boxes)]));
  return availableItems(items, (daily ?? []) as CustomDaily[], soldMap);
}

/** Throws a customer-safe message (string) when the bowl can't be sold. */
export async function quoteCustomBox(
  bowl: Bowl, plan: CustomPlan, date: string, slot: 'lunch' | 'dinner', opts: { staff?: boolean } = {},
): Promise<CustomQuote> {
  const settings = await customBoxSettings();
  if (!settings.enabled && !opts.staff) throw new Error('The Custom box is not open for orders yet.');

  const available = await loadCustomItems(plan, date, slot);
  const q = quoteBowl(bowl, available);
  if (!q.ok) throw new Error(q.error);
  return {
    spec: bowlSpec(q),
    perBox: boxPrice(q.total, plan, settings),
    label: `Custom ${bowl.diet === 'veg' ? 'veg' : 'non-veg'} bowl`,
  };
}
