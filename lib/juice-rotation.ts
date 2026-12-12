/** "Assorted juices": one cart item, a different juice on each delivery day, in catalog order. */
export const ASSORTED_ID = 'drink-assorted';

/** The item for delivery day `day` (0-based). */
export const rotationPick = <T>(list: T[], day: number): T => list[day % list.length];

/**
 * The `qty` assorted juices for delivery day `day` (0-based): the menu calendar's juice
 * of the day first (or the old cycle when it is unset / off sale), then the next ones in
 * the list, so 2+ juices on one day are all different.
 */
export function assortedDay<T extends { id: string }>(list: T[], calendarId: string | null | undefined, day: number, qty: number, offset = 0): T[] {
  const found = list.findIndex((j) => j.id === calendarId);
  const start = (found >= 0 ? found : day % list.length) + offset; // offset 1 = the dinner juice
  return Array.from({ length: qty }, (_, k) => list[(start + k) % list.length]);
}

/**
 * What a cart add-on costs over `days` deliveries. `rotation[i]` = the prices of day i's
 * assorted juices in order (assortedDay with the full list); a day costs its first `qty`.
 */
export function addonTotal(a: { price: number; qty?: number; rotation?: number[][] }, days: number): number {
  const n = Math.max(days, 1);
  const qty = a.qty ?? 1;
  if (!a.rotation?.length) return a.price * n * qty;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const day = rotationPick(a.rotation, i) as number[] | number; // a number: cart saved before 2026-12-12
    sum += Array.isArray(day) ? day.slice(0, qty).reduce((s, p) => s + p, 0) : day * qty;
  }
  return sum;
}
