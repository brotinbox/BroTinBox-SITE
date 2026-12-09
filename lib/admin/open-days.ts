import 'server-only';
import { getSupabaseService } from '@/lib/supabase/admin';

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Bookable delivery days from the earliest bookable date: Mon–Sat minus kitchen
 * closures (same rule as is_operating_day, in one query instead of one per day).
 * Used by the staff order calendar and to check the days it sends back.
 */
export async function openDays(span = 75): Promise<string[]> {
  const db = getSupabaseService();
  const { data: earliest } = await db.rpc('earliest_bookable_date', {});
  const from = earliest as string;
  const to = addDays(from, span);
  const { data: closed } = await db.from('kitchen_closures').select('closed_date').gte('closed_date', from).lte('closed_date', to);
  const shut = new Set((closed ?? []).map((c) => c.closed_date));
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (new Date(`${d}T00:00:00Z`).getUTCDay() !== 0 && !shut.has(d)) out.push(d);
  }
  return out;
}
