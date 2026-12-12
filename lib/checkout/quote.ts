import 'server-only';
import { z } from 'zod';
import { getSupabaseService } from '@/lib/supabase/admin';
import sidesData from '@/data/sides.json';
import { MIN_PLAN_DAYS, secondMealPrice } from '@/lib/pricing';
import { assertTrialAvailable, getTrialEligibility, trialUsedMessage } from '@/lib/checkout/trial';
import { OFFER_LABEL, resolveOffers, type OfferResult } from '@/lib/checkout/offers';
import { fullSlots, slotFullMessage } from '@/lib/capacity';
import { sameDayProblem, todayIst } from '@/lib/same-day';
import { quoteCustomBox } from '@/lib/checkout/custom';
import type { CustomPlan, CustomSpec } from '@/lib/custom-box';
import { ASSORTED_ID, assortedDay } from '@/lib/juice-rotation';
import { getMenuSnapshot } from '@/lib/data/catalog';
import { rotationDayNumber } from '@/lib/menu/rotation';

/**
 * Server-side pricing. The browser sends WHAT the customer chose; the server
 * decides HOW MUCH it costs from the database (pricing_rules, addons, zones,
 * coupons). Client-side totals are display-only and never trusted.
 */

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const MAX_ADDON_QTY = 5;

export const cartSchema = z.object({
  /** single = one-off box, any number of times; for today it comes from the kitchen's same-day spares. */
  type: z.enum(['trial', 'single', 'weekly', 'monthly']),
  mealsPerDay: z.union([z.literal(1), z.literal(2)]),
  /** Full box (5 parts), Lite box (3 smaller parts, own prices) or Custom box (the customer's bowl). */
  boxSize: z.enum(['regular', 'lite', 'custom']).default('regular'),
  /** Custom box only: item ids + quantities. Prices come from the database (lib/checkout/custom.ts). */
  bowl: z.object({
    diet: z.enum(['veg', 'non_veg']),
    lines: z.array(z.object({ itemId: z.string().uuid(), qty: z.number().int().min(0).max(1000) })).min(1).max(6),
  }).optional(),
  slot: z.enum(['lunch', 'dinner']).default('lunch'),            // used when mealsPerDay = 1
  days: z.array(z.object({ date: isoDate, diet: z.enum(['veg', 'non_veg']) })).min(1).max(26),
  /** Sides & juices: qty of each rides with one box on every delivery day. */
  addons: z.array(z.object({ id: z.string().max(80), qty: z.number().int().min(1).max(MAX_ADDON_QTY) })).max(10).default([]),
  /** Legacy shape (staff orders): one of each. */
  addonIds: z.array(z.string().max(80)).max(10).default([]),
  preferences: z.object({ isEggFree: z.boolean().default(false), skipLegume: z.boolean().default(false), dietVariation: z.string().max(20).optional() }).default({}),
  /** Required to place an order; a price preview can use `pincode` instead. */
  addressId: z.string().uuid().optional(),
  pincode: z.string().regex(/^\d{6}$/).optional(),
  couponCode: z.string().trim().toUpperCase().max(30).optional(),
  /** Poster offers: the customer's juice (and day) for each free juice. */
  freeJuices: z.array(z.object({ key: z.string().max(60), juice: z.string().max(80), day: z.number().int().min(1).max(26) })).max(8).default([]),
  /** A friend's referral code or a trainer partner's code ("Have a code?"). */
  referralCode: z.string().trim().toUpperCase().max(20).optional(),
  /** Ticked "WhatsApp me plan offers" at checkout (consent, not pricing). */
  whatsappOffers: z.boolean().optional(),
});
export type Cart = z.infer<typeof cartSchema>;

export type QuoteLine = { item_type: 'meal' | 'addon' | 'fee' | 'discount'; ref_id: string | null; name: string; qty: number; unit_price: number; total: number };
export type Quote = {
  lines: QuoteLine[];
  subtotal: number;
  discount: number;
  deliveryFee: number;
  total: number;
  mealsTotal: number;
  couponId: string | null;
  couponMessage?: string;
  planId: string | null;
  primaryDiet: 'veg' | 'non_veg';
  slots: ('lunch' | 'dinner')[];
  schedule: { date: string; diet: 'veg' | 'non_veg' }[];
  boxSize: 'regular' | 'lite' | 'custom';
  /** Custom box: the frozen bowl, stored on the order and copied to each delivery (migration 0061). */
  customSpec?: CustomSpec;
  /** A single box for today (same-day spares, migration 0052). */
  sameDay: boolean;
  /** Stored on the subscription; the database attaches them to each delivery. */
  addons: { addon_id: string; qty: number; slot: 'lunch' | 'dinner' }[];
  /** Assorted juices: one juice per delivery day, `day` = Nth delivery (migration 0062). */
  dayAddons: (Quote['addons'][number] & { day: number })[];
  /** Free juices (₹0), placed on the Nth delivery day when the order is paid. */
  freeJuices: { addon_id: string; day: number; offer: string; claim_id?: string }[];
  referrerId: string | null;
  /** Trainer partner whose code was applied (linked when the order is paid). */
  partnerId: string | null;
  offers: OfferResult;
};

export type CheckoutErrorCode = 'TRIAL_USED' | 'VERIFY_PHONE' | 'SLOT_FULL' | 'SAME_DAY';

export class CheckoutError extends Error {
  constructor(message: string, public code?: CheckoutErrorCode) {
    super(message);
  }
}

export type QuoteOptions = {
  /** Where the order comes from; recorded on blocked repeat-trial attempts. */
  source?: 'web' | 'admin';
  /** Staff-approved repeat trial (the database records the reason). */
  allowRepeatTrial?: boolean;
  /** Price preview from a pincode (address not saved yet, or signed out). Never used to place an order. */
  preview?: boolean;
};

const SIDE_ID_TO_SLUG = new Map((sidesData as { id: string; slug: string }[]).map((s) => [s.id, s.slug]));
const round2 = (n: number) => Math.round(n * 100) / 100;

export async function quoteCart(cart: Cart, userId: string | null, opts: QuoteOptions = {}): Promise<Quote> {
  const db = getSupabaseService();

  // Ordering switch
  const { data: openSetting } = await db.from('site_settings').select('value').eq('key', 'ordering_open').maybeSingle();
  if (openSetting && openSetting.value === false) throw new CheckoutError('We are not taking new orders right now. Please check back soon.');

  // Address belongs to the customer and is in a delivery zone. A preview
  // prices from the pincode alone; placing an order always needs a saved address.
  let address: { id: string | null; user_id: string | null; zone_id: string | null; pincode: string } | null = null;
  if (cart.addressId) {
    const { data } = await db.from('addresses').select('id, user_id, zone_id, pincode').eq('id', cart.addressId).maybeSingle();
    if (data && data.user_id === userId) address = data;
  } else if (opts.preview && cart.pincode) {
    address = { id: null, user_id: userId, zone_id: null, pincode: cart.pincode };
  }
  if (!address) throw new CheckoutError('Choose a delivery address.');
  // The zone must serve the address's own pincode (zone_id alone is not trusted).
  // A pincode can have two areas (641004: Nava India core, Peelamedu next batch);
  // order('tier') puts core first because the enum is declared ('core', 'phase2').
  let zoneQuery = db.from('delivery_zones').select('id, area, tier, delivery_fee, is_active')
    .eq('pincode', address.pincode).eq('is_active', true).order('tier');
  if (address.zone_id) zoneQuery = zoneQuery.eq('id', address.zone_id);
  let { data: zone } = await zoneQuery.limit(1).maybeSingle();
  if ((!zone || zone.tier !== 'core') && address.zone_id) {
    ({ data: zone } = await db.from('delivery_zones').select('id, area, tier, delivery_fee, is_active')
      .eq('pincode', address.pincode).eq('is_active', true).order('tier').limit(1).maybeSingle());
  }
  if (!zone) throw new CheckoutError(`We don't deliver to ${address.pincode} yet.`);
  // Phase 2 areas are listed as "next batch" and don't take orders yet.
  if (zone.tier !== 'core') throw new CheckoutError(`${zone.area} is in our next delivery batch. We'll let you know as soon as we start delivering there.`);

  // One trial box per customer (account, phone or delivery phone).
  if (cart.type === 'trial' && !opts.allowRepeatTrial && userId) {
    if (cart.addressId) {
      await assertTrialAvailable(userId, cart.addressId, opts.source ?? 'web');
    } else {
      // Preview: say so early; the address check runs again when the order is placed.
      const e = await getTrialEligibility(userId);
      if (!e.eligible) throw new CheckoutError(trialUsedMessage(e), 'TRIAL_USED');
    }
  }

  // Dates: unique, operating days, not before the cutoff, not too far ahead
  const dates = [...new Map(cart.days.map((d) => [d.date, d])).values()].sort((a, b) => a.date.localeCompare(b.date));
  const oneDay = cart.type === 'trial' || cart.type === 'single';
  if (oneDay && dates.length !== 1) throw new CheckoutError(cart.type === 'trial' ? 'A trial is for one day.' : 'A single box is for one day.');
  // The trial is one box (lunch or dinner). Staff can still enter a 2-box trial by hand.
  if (cart.type === 'trial' && cart.mealsPerDay === 2 && opts.source !== 'admin') {
    throw new CheckoutError('The trial is one box. Pick lunch or dinner.');
  }
  // Weekly/monthly per-meal prices only apply to full-length plans.
  const minDays = MIN_PLAN_DAYS[cart.type];
  if (!oneDay && dates.length < minDays) {
    throw new CheckoutError(`A ${cart.type} plan needs at least ${minDays} delivery days. You picked ${dates.length}.`);
  }
  // Custom box: one bowl a day, the same bowl every day, never the trial.
  const custom = cart.boxSize === 'custom';
  if (custom) {
    if (cart.type === 'trial') throw new CheckoutError('The trial is the regular or Lite box. Order a Custom bowl as a single box.');
    if (cart.mealsPerDay !== 1) throw new CheckoutError('A Custom box is one bowl a day. Pick lunch or dinner.');
    if (!cart.bowl) throw new CheckoutError('Build your bowl first.');
    const bowlDiet = cart.bowl.diet;
    if (dates.some((d) => d.diet !== bowlDiet)) throw new CheckoutError('Every day of a Custom box plan gets the same bowl. Pick one diet for all days.');
  }
  // Same-day: a single box for today, while the slot is open and a spare is left.
  const want: ('lunch' | 'dinner')[] = cart.mealsPerDay === 2 ? ['lunch', 'dinner'] : [cart.slot];
  const sameDay = cart.type === 'single' && dates[0].date === todayIst();
  // Spares are regular boxes cooked in advance; a bowl is made to order.
  if (sameDay && custom) throw new CheckoutError('Custom bowls are made to order. Pick tomorrow or a later day.', 'SAME_DAY');
  if (sameDay) {
    const diets = [...new Set(dates.map((d) => d.diet))];
    for (const diet of diets) {
      const problem = await sameDayProblem(dates[0].date, want, diet);
      if (problem) throw new CheckoutError(problem, 'SAME_DAY');
    }
  }
  const { data: earliest } = await db.rpc('earliest_bookable_date', {});
  const maxDate = new Date(Date.now() + 60 * 864e5).toISOString().slice(0, 10);
  for (const d of dates) {
    if (!sameDay && earliest && d.date < (earliest as string)) throw new CheckoutError(`The earliest day you can book is ${earliest}. Please pick again.`);
    if (d.date > maxDate) throw new CheckoutError('Pick dates within the next 60 days.');
    const { data: open } = await db.rpc('is_operating_day', { d: d.date });
    if (!open) throw new CheckoutError(`The kitchen is closed on ${d.date}. Please pick another day.`);
  }

  // Seats: only one-off boxes (trial, future-day single) are limited; staff
  // orders skip it. The database checks again when the order is created (0037/0052).
  if (oneDay && !sameDay && opts.source !== 'admin') {
    const full = await fullSlots(dates[0].date, want);
    if (full.length) throw new CheckoutError(slotFullMessage(dates[0].date, full), 'SLOT_FULL');
  }

  // Prices per diet for this plan type (a Custom box is priced from its bowl below, not from this table)
  const { data: rules } = custom ? { data: [] } : await db.from('pricing_rules').select('diet, price_per_meal, second_meal_discount, effective_from')
    .eq('plan_type', cart.type).eq('box_size', cart.boxSize === 'lite' ? 'lite' : 'regular')
    .lte('effective_from', new Date().toISOString()).order('effective_from', { ascending: false });
  const price = (diet: 'veg' | 'non_veg') => {
    const r = (rules ?? []).find((x) => x.diet === diet);
    if (!r && cart.boxSize === 'lite') throw new CheckoutError('The Lite box is not available yet. Please choose the full box.');
    if (!r) throw new CheckoutError('Prices are being updated. Please try again shortly.');
    return { meal: Number(r.price_per_meal), second: Number(r.second_meal_discount) };
  };

  const lines: QuoteLine[] = [];
  const kind = cart.type === 'single' ? (sameDay ? 'today' : 'single box') : cart.type;
  let customSpec: CustomSpec | undefined;
  if (custom) {
    let c: Awaited<ReturnType<typeof quoteCustomBox>>;
    try {
      c = await quoteCustomBox(cart.bowl!, cart.type as CustomPlan, dates[0].date, cart.slot, { staff: opts.source === 'admin' });
    } catch (e) {
      throw new CheckoutError((e as Error).message);
    }
    customSpec = c.spec;
    lines.push({ item_type: 'meal', ref_id: null, name: `${c.label} (${kind})`, qty: dates.length, unit_price: c.perBox, total: round2(c.perBox * dates.length) });
  }
  for (const diet of ['non_veg', 'veg'] as const) {
    const n = custom ? 0 : dates.filter((d) => d.diet === diet).length;
    if (!n) continue;
    const p = price(diet);
    const label = `${cart.boxSize === 'lite' ? 'Lite ' : ''}${diet === 'veg' ? 'veg box' : 'non-veg box'}`.replace(/^./, (c) => c.toUpperCase());
    lines.push({ item_type: 'meal', ref_id: null, name: `${label} (${kind})`, qty: n, unit_price: p.meal, total: round2(p.meal * n) });
    if (cart.mealsPerDay === 2) {
      lines.push({ item_type: 'meal', ref_id: null, name: `${label}, 2nd meal of the day`, qty: n, unit_price: secondMealPrice(p.meal, p.second), total: round2(secondMealPrice(p.meal, p.second) * n) });
    }
  }

  // Add-ons (DB slugs or front-end ids): `qty` of each rides with the day's
  // first box on every delivery day, so the customer pays qty × days.
  const addonSlot = cart.mealsPerDay === 2 ? 'lunch' : cart.slot;
  const wanted = new Map<string, number>();
  for (const a of [...cart.addons, ...cart.addonIds.map((id) => ({ id, qty: 1 }))]) {
    const slug = SIDE_ID_TO_SLUG.get(a.id) ?? a.id;
    wanted.set(slug, Math.min((wanted.get(slug) ?? 0) + a.qty, MAX_ADDON_QTY));
  }
  const addons: Quote['addons'] = [];
  const assorted = wanted.get(ASSORTED_ID) ?? 0;
  wanted.delete(ASSORTED_ID);
  if (wanted.size) {
    const { data: rows } = await db.from('addons').select('id, slug, name, price, sort_order').in('slug', [...wanted.keys()]).eq('is_active', true).order('sort_order');
    const found = new Set((rows ?? []).map((r) => r.slug));
    const missing = [...wanted.keys()].filter((s) => !found.has(s));
    if (missing.length) throw new CheckoutError('One of your sides or juices is not available right now. Please remove it and try again.');
    for (const a of rows ?? []) {
      const qty = wanted.get(a.slug)!;
      addons.push({ addon_id: a.id, qty, slot: addonSlot });
      const per = dates.length > 1 ? ` · ${qty} a day × ${dates.length} days` : '';
      lines.push({ item_type: 'addon', ref_id: a.id, name: `${a.name}${per}`, qty: qty * dates.length, unit_price: Number(a.price), total: round2(Number(a.price) * qty * dates.length) });
    }
  }

  // Assorted juices: each date gets the menu calendar's juice of the day (0068), each at its own price.
  const dayAddons: Quote['dayAddons'] = [];
  if (assorted) {
    const [{ data: juices }, menu] = await Promise.all([
      db.from('addons').select('id, name, price').eq('type', 'drink').eq('is_active', true).order('sort_order'),
      getMenuSnapshot(),
    ]);
    if (!juices?.length) throw new CheckoutError('Juices are not available right now. Please remove them and try again.');
    const juiceOfDay = new Map((menu?.dayJuices ?? []).map((d) => [d.day_number, d.juice_id]));
    // 2+ a day get different juices; with lunch + dinner they alternate between the two meals.
    dates.forEach((d, i) => assortedDay(juices, juiceOfDay.get(rotationDayNumber(d.date) ?? 0), i, assorted, addonSlot === 'dinner' ? 1 : 0).forEach((j, k) =>
      dayAddons.push({ addon_id: j.id, qty: 1, slot: cart.mealsPerDay === 2 && k % 2 ? 'dinner' : addonSlot, day: i + 1 })));
    for (const j of juices) {
      const n = dayAddons.filter((d) => d.addon_id === j.id).length;
      if (n) lines.push({ item_type: 'addon', ref_id: j.id, name: `${j.name} (assorted) × ${n}`, qty: n, unit_price: Number(j.price), total: round2(Number(j.price) * n) });
    }
  }

  // Poster offers: free juices at ₹0 on the day they arrive.
  const offers = await resolveOffers(userId, cart, dates.length);
  for (const f of offers.slots) {
    const when = dates[f.day - 1]?.date;
    const on = dates.length > 1 && when ? ` · ${new Date(`${when}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}` : '';
    lines.push({ item_type: 'addon', ref_id: f.addonId, name: `${f.juiceName} (${(f.label ?? OFFER_LABEL[f.offer]).toLowerCase()})${on}`, qty: 1, unit_price: 0, total: 0 });
  }

  const subtotal = round2(lines.reduce((s, l) => s + l.total, 0));
  // Per-area fee from delivery_zones, charged once per delivery day (one trip a day).
  const feePerDay = Number(zone.delivery_fee ?? 0);
  const deliveryFee = round2(feePerDay * dates.length);

  // Coupon
  let discount = 0;
  let couponId: string | null = null;
  let couponMessage: string | undefined;
  if (cart.couponCode) {
    const { data: c } = await db.from('coupons').select('*').eq('code', cart.couponCode).eq('is_active', true).maybeSingle();
    const now = new Date();
    if (!c || new Date(c.valid_from) > now || (c.valid_to && new Date(c.valid_to) < now)) couponMessage = 'That coupon is not valid.';
    else if (c.plan_types && !c.plan_types.includes(cart.type)) couponMessage = `That coupon doesn't apply to ${cart.type} plans.`;
    else if (subtotal < Number(c.min_order)) couponMessage = `Minimum order for ${c.code} is ₹${Number(c.min_order)}.`;
    else {
      // Redemptions are recorded at payment, so other customers' unpaid orders
      // count towards the total too. This customer's own unpaid coupon orders
      // are cancelled by placeOrder, so only one can ever be paid.
      // Signed-out preview: per-customer limits are checked when the order is placed.
      const none = Promise.resolve({ count: 0 });
      const pending = db.from('orders').select('id', { count: 'exact', head: true }).eq('coupon_id', c.id)
        .in('status', ['created', 'pending_payment']);
      const [{ count: redeemed }, { count: pendingByOthers }, { count: usedByMe }, { count: paidOrders }] = await Promise.all([
        db.from('coupon_redemptions').select('id', { count: 'exact', head: true }).eq('coupon_id', c.id),
        userId ? pending.neq('user_id', userId) : pending,
        userId ? db.from('coupon_redemptions').select('id', { count: 'exact', head: true }).eq('coupon_id', c.id).eq('user_id', userId) : none,
        userId ? db.from('orders').select('id', { count: 'exact', head: true }).eq('user_id', userId).eq('status', 'paid') : none,
      ]);
      if (c.usage_limit && (redeemed ?? 0) + (pendingByOthers ?? 0) >= c.usage_limit) couponMessage = 'That coupon has been fully used.';
      else if ((usedByMe ?? 0) >= c.per_user_limit) couponMessage = 'You have already used that coupon.';
      else if (c.first_order_only && (paidOrders ?? 0) > 0) couponMessage = 'That coupon is for first orders only.';
      else {
        discount = c.discount_type === 'flat' ? Number(c.value) : (subtotal * Number(c.value)) / 100;
        if (c.max_discount) discount = Math.min(discount, Number(c.max_discount));
        discount = round2(Math.min(discount, subtotal));
        couponId = c.id;
        couponMessage = `${c.code} applied.`;
        lines.push({ item_type: 'discount', ref_id: c.id, name: `Coupon ${c.code}`, qty: 1, unit_price: -discount, total: -discount });
      }
    }
  }
  if (deliveryFee > 0) lines.push({ item_type: 'fee', ref_id: zone.id, name: `Delivery fee, ${zone.area}${dates.length > 1 ? ` (₹${feePerDay} × ${dates.length} days)` : ''}`, qty: dates.length, unit_price: feePerDay, total: deliveryFee });

  const { data: plan } = await db.from('plans').select('id').eq('type', cart.type).eq('meals_per_day', cart.mealsPerDay).eq('is_active', true).order('sort_order').limit(1).maybeSingle();
  const nonVegDays = dates.filter((d) => d.diet === 'non_veg').length;

  return {
    lines,
    subtotal,
    discount,
    deliveryFee,
    total: round2(subtotal - discount + deliveryFee),
    mealsTotal: dates.length * cart.mealsPerDay,
    couponId,
    couponMessage,
    planId: plan?.id ?? null,
    primaryDiet: nonVegDays >= dates.length - nonVegDays ? 'non_veg' : 'veg',
    slots: cart.mealsPerDay === 2 ? ['lunch', 'dinner'] : [cart.slot],
    schedule: dates,
    boxSize: cart.boxSize,
    customSpec,
    sameDay,
    addons,
    dayAddons,
    freeJuices: offers.slots.map((f) => ({ addon_id: f.addonId, day: f.day, offer: f.offer, ...(f.claimId && { claim_id: f.claimId }) })),
    referrerId: offers.referrerId ?? null,
    partnerId: offers.partnerId ?? null,
    offers,
  };
}
