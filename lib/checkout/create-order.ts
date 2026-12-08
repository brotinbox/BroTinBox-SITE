import 'server-only';
import { getSupabaseService } from '@/lib/supabase/admin';
import type { Cart, Quote } from '@/lib/checkout/quote';

export type CreatedOrder = { id: string; order_number: string; total: number };

/**
 * Writes subscription + order + items for an already-priced cart. Shared by
 * the website checkout and staff-entered (WhatsApp) orders so both produce
 * identical rows.
 */
export async function createOrderFromQuote(
  userId: string, cart: Cart, q: Quote,
  opts: { expiresIn?: string; trialOverride?: { reason: string; by: string }; ignoreCapacity?: boolean } = {},
): Promise<CreatedOrder> {
  const db = getSupabaseService();
  const prefs = cart.preferences;
  if (!cart.addressId) throw new Error('order needs a saved address');
  const { data, error } = await db.rpc('create_checkout_order', {
    p_user: userId,
    p_plan: q.planId as string,
    p_type: cart.type,
    p_diet: q.primaryDiet,
    p_slots: q.slots,
    p_excluded: [],
    p_start: q.schedule[0].date,
    p_address: cart.addressId,  // checked above
    p_preferences: {
      schedule: q.schedule,
      is_egg_free: prefs.isEggFree,
      skip_legume: prefs.skipLegume,
      diet_variation: prefs.dietVariation ?? null,
      addons: q.addons,
      ...(q.dayAddons.length && { day_addons: q.dayAddons }),
      box_size: q.boxSize,
      // Custom box: the bowl, priced on the server; each delivery copies it (migration 0061).
      ...(q.customSpec && { custom_spec: q.customSpec }),
      // Today's box from the kitchen's spares (migration 0052): booked and locked for today when paid.
      ...(q.sameDay && { same_day: true }),
      // Poster offers: placed on their delivery day when the order is paid (migration 0035).
      free_juices: q.freeJuices,
      ...(q.referrerId && { referral: { referrer_id: q.referrerId } }),
      // Trainer partner code: links the customer to the trainer when paid (migration 0039).
      ...(q.partnerId && { partner: { partner_id: q.partnerId } }),
      // Staff orders may go over the trial seat limit (migration 0037).
      ...(opts.ignoreCapacity && { capacity_override: true }),
    },
    p_meals_total: q.mealsTotal,
    p_subtotal: q.subtotal,
    p_discount: q.discount,
    p_fee: q.deliveryFee,
    p_total: q.total,
    p_coupon: q.couponId as string,
    p_pricing: { lines: q.lines, schedule: q.schedule, quoted_at: new Date().toISOString() },
    p_items: q.lines,
    // A same-day order holds its spare for 40 minutes, so it must be paid by then.
    ...((opts.expiresIn || q.sameDay) && { p_expires_in: q.sameDay ? '40 minutes' : opts.expiresIn }),
    // Staff-approved extra trial: the database records the reason and who allowed it.
    ...(opts.trialOverride && { p_trial_override: opts.trialOverride.reason, p_override_by: opts.trialOverride.by }),
  });
  if (error || !data) throw error ?? new Error('no order');
  return data as unknown as CreatedOrder;
}
