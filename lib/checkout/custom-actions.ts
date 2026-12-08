'use server';

import { z } from 'zod';
import { customBoxSettings, loadCustomItems } from '@/lib/checkout/custom';
import type { CustomItem } from '@/lib/custom-box';

/**
 * What the bowl builder shows: this day's list (single box) or every active
 * item (weekly / monthly), plus the plan discounts. Public data only: no costs.
 * The real price is always recomputed by quoteCart at checkout.
 */
export type CustomBoxData = { enabled: boolean; weeklyOffPct: number; monthlyOffPct: number; items: CustomItem[] };

const input = z.object({
  plan: z.enum(['single', 'weekly', 'monthly']),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  slot: z.enum(['lunch', 'dinner']),
});

export async function getCustomBoxData(raw: z.input<typeof input>): Promise<CustomBoxData | null> {
  const p = input.safeParse(raw);
  if (!p.success) return null;
  try {
    const [s, items] = await Promise.all([customBoxSettings(), loadCustomItems(p.data.plan, p.data.date, p.data.slot)]);
    return {
      enabled: s.enabled, weeklyOffPct: s.weekly_off_pct, monthlyOffPct: s.monthly_off_pct,
      items: items.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)),
    };
  } catch {
    return null;
  }
}
