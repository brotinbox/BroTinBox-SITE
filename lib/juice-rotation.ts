/** "Assorted juices": one cart item, a different juice on each delivery day, in catalog order. */
export const ASSORTED_ID = 'drink-assorted';

/** The item for delivery day `day` (0-based). */
export const rotationPick = <T>(list: T[], day: number): T => list[day % list.length];

/** What a cart add-on costs over `days` deliveries. `rotation` = the juice prices it cycles through. */
export function addonTotal(a: { price: number; qty?: number; rotation?: number[] }, days: number): number {
  const n = Math.max(days, 1);
  let sum = a.price * n;
  if (a.rotation?.length) {
    sum = 0;
    for (let i = 0; i < n; i++) sum += rotationPick(a.rotation, i);
  }
  return sum * (a.qty ?? 1);
}
