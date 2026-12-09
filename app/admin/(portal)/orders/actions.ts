'use server';

import { z } from 'zod';
import { getSupabaseServer } from '@/lib/supabase/server';
import { assertStaff } from '@/lib/auth/session';
import { cleanText } from '@/lib/security/request';
import { fail, ok, staffAction, type ActionResult } from '@/lib/admin/actions';
import { redirect } from 'next/navigation';
import { getSupabaseService } from '@/lib/supabase/admin';
import { CACHE_KEYS, invalidate } from '@/lib/cache/redis';
import { ensurePaymentLink, syncOrderFromCashfree } from '@/lib/payments/cashfree-checkout';
import { adminHref } from '@/lib/admin/paths';
import { CheckoutError, MAX_ADDON_QTY, quoteCart, type Cart } from '@/lib/checkout/quote';
import { loadCustomItems } from '@/lib/checkout/custom';
import { defaultBowl } from '@/lib/custom-box';
import { createOrderFromQuote } from '@/lib/checkout/create-order';
import { notifyOrderPaid, notifyOrderPlaced } from '@/lib/notifications/telegram';
import { getSlotSeats } from '@/lib/capacity';
import { fmtClock, nowIst, tatkalSettings } from '@/lib/admin/tatkal';
import { openDays } from '@/lib/admin/open-days';
import { MIN_PLAN_DAYS } from '@/lib/pricing';

const idSchema = z.string().uuid();

export async function markOrderPaid(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const id = idSchema.safeParse(fd.get('order_id'));
  if (!id.success) return fail('Invalid order.');
  const reference = cleanText(fd.get('reference'), 60);
  const method = z.enum(['upi', 'cash', 'bank_transfer', 'card']).catch('upi').parse(fd.get('method'));
  if (reference.length < 4) return fail('Enter the UPI / transaction reference you verified.');

  return staffAction('orders.mark_paid', async () => {
    const supabase = await getSupabaseServer();
    const { error } = await supabase.rpc('admin_mark_order_paid', { p_order: id.data, p_reference: reference, p_method: method });
    if (error) throw error;
    await invalidate(CACHE_KEYS.overview, CACHE_KEYS.revenue30, CACHE_KEYS.forecast7);
    notifyOrderPaid(id.data, `MARKED BY STAFF · ${method.replace('_', ' ').toUpperCase()}`)
      .catch((err) => console.error('[Order] Telegram notify error:', err));
    return ok('Payment confirmed. The subscription is active and meals are scheduled.');
  });
}

export async function cancelOrder(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const id = idSchema.safeParse(fd.get('order_id'));
  if (!id.success) return fail('Invalid order.');
  const reason = cleanText(fd.get('reason'), 300) || 'Cancelled by staff';
  return staffAction('orders.write', async () => {
    const supabase = await getSupabaseServer();
    const { error } = await supabase.rpc('admin_cancel_order', { p_order: id.data, p_reason: reason });
    if (error) throw error;
    await invalidate(CACHE_KEYS.overview);
    return ok('Order cancelled.');
  });
}

/** Asks Cashfree for the order's payments and records the result (safe to repeat). */
export async function recheckCashfree(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const id = idSchema.safeParse(fd.get('order_id'));
  if (!id.success) return fail('Invalid order.');
  return staffAction('orders.mark_paid', async () => {
    const state = await syncOrderFromCashfree(id.data);
    if (state === 'paid') {
      await invalidate(CACHE_KEYS.overview, CACHE_KEYS.revenue30, CACHE_KEYS.forecast7);
      return ok('Cashfree confirms the payment. The order is paid and meals are scheduled.');
    }
    if (state === 'pending') return ok('Cashfree says the payment is still processing. Check again in a few minutes.');
    if (state === 'failed') return ok('Cashfree shows only failed or abandoned attempts. The order is still unpaid.');
    return ok('No payment attempt found on Cashfree for this order yet.');
  });
}

/** Makes (or reuses) a Cashfree payment link for an unpaid order; the order page shows it to send. */
export async function createPaymentLink(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const id = idSchema.safeParse(fd.get('order_id'));
  if (!id.success) return fail('Invalid order.');
  return staffAction('orders.write', async () => {
    const r = await ensurePaymentLink(id.data);
    if (r.ok) return ok('Payment link ready. Send it on WhatsApp below.');
    if (r.paid) await invalidate(CACHE_KEYS.overview, CACHE_KEYS.revenue30, CACHE_KEYS.forecast7);
    return r.paid ? ok(r.error) : fail(r.error);
  });
}

// ---------------------------------------------------------------------------
// WhatsApp / phone orders: staff enter name, address and plan; the customer
// account, address and order are created exactly as a website checkout would.
// ---------------------------------------------------------------------------

const PLAN_DAYS = { trial: 1, single: 1, weekly: 6, monthly: 26 } as const;

const manualOrderSchema = z.object({
  name: z.string().trim().min(2).max(80),
  phone: z.string().regex(/^[6-9]\d{9}$/),
  delivery_phone: z.union([z.literal(''), z.string().regex(/^[6-9]\d{9}$/)]),
  alt_phone: z.union([z.literal(''), z.string().regex(/^[6-9]\d{9}$/)]),
  alt_label: z.string().max(40),
  email: z.union([z.literal(''), z.string().trim().toLowerCase().email().max(120)]),
  address_id: z.union([z.literal(''), z.string().uuid()]),
  flat: z.string().trim().max(120),
  street: z.string().trim().max(160),
  landmark: z.string().max(120),
  area: z.string().trim().max(80),
  pincode: z.union([z.literal(''), z.string().regex(/^\d{6}$/)]),
  type: z.enum(['trial', 'single', 'weekly', 'monthly']),
  diet: z.enum(['veg', 'non_veg']),
  box: z.enum(['regular', 'lite', 'custom']),
  meals: z.enum(['lunch', 'dinner', 'both']),
  start: z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]),
  payment: z.enum(['unpaid', 'upi', 'cash', 'bank_transfer']),
  reference: z.string().max(60),
  extra_trial: z.string(),
  extra_trial_reason: z.string().max(200),
  tatkal: z.enum(['', 'lunch', 'dinner', 'both']),
  /** Picked delivery days (comma list, skipped days left out). Blank = from `start`, no skips. */
  dates: z.string().max(400).regex(/^(\d{4}-\d{2}-\d{2})?(,\d{4}-\d{2}-\d{2})*$/),
});

/** Same person on WhatsApp = same 10-digit number: their existing account, if any. */
async function findCustomer(phone: string, email: string): Promise<string | null> {
  const db = getSupabaseService();
  const e164 = `+91${phone}`;
  // The account phone sign-in would open (verified number) wins over one where the number was only typed in.
  const { data: byVerified } = await db.from('profiles').select('id').eq('phone', e164).eq('phone_verified', true).limit(1).maybeSingle();
  if (byVerified) return byVerified.id;
  const { data: byPhone } = await db.from('profiles').select('id').in('phone', [e164, `91${phone}`, phone]).limit(1).maybeSingle();
  if (byPhone) return byPhone.id;
  if (email) {
    const { data: byEmail } = await db.from('profiles').select('id').eq('email', email).limit(1).maybeSingle();
    if (byEmail) return byEmail.id;
  }
  return null;
}

async function findOrCreateCustomer(name: string, phone: string, email: string): Promise<string> {
  const existing = await findCustomer(phone, email);
  if (existing) return existing;
  const db = getSupabaseService();
  const e164 = `+91${phone}`;
  // With a Gmail, a later Google sign-in lands on this account. Without one, use the same
  // placeholder email phone sign-in uses (it needs an email to start a session).
  const { data, error } = await db.auth.admin.createUser({
    phone: e164,
    phone_confirm: true,
    email: email || `91${phone}@phone.brotinbox.invalid`,
    email_confirm: true,
    user_metadata: { full_name: name, source: 'whatsapp' },
  });
  if (error || !data.user) throw new CheckoutError('Could not create the customer account. Check the number and email are not used by someone else.');
  // We're chatting with them on this number, so treat it as verified: their OTP sign-in then opens this account.
  await db.from('profiles').update({ full_name: name, phone: e164, phone_verified: true, is_onboarded: true, metadata: { source: 'whatsapp' } }).eq('id', data.user.id);
  return data.user.id;
}

/** The plan's delivery days: from the chosen start (or earliest bookable day), skipping Sundays and closures. */
async function planDates(start: string, count: number): Promise<string[]> {
  const db = getSupabaseService();
  const { data: earliest } = await db.rpc('earliest_bookable_date', {});
  let d = start && start > (earliest as string) ? start : (earliest as string);
  const { data: open } = await db.rpc('is_operating_day', { d });
  if (!open) d = (await db.rpc('next_operating_day', { after_date: d })).data as string;
  const dates = [d];
  while (dates.length < count) {
    d = (await db.rpc('next_operating_day', { after_date: d })).data as string;
    dates.push(d);
  }
  return dates;
}

/** Same checks as admin_tatkal_move_to_today, before an order is created. Returns why it can't be done, or null. */
async function tatkalPrecheck(slots: ('lunch' | 'dinner')[]): Promise<string | null> {
  const db = getSupabaseService();
  const { date, time } = nowIst();
  const [{ data: cfg }, { data: open }, seats] = await Promise.all([
    db.from('site_settings').select('value').eq('key', 'tatkal').maybeSingle(),
    db.rpc('is_operating_day', { d: date }),
    getSlotSeats(date, date),
  ]);
  const t = tatkalSettings(cfg?.value);
  if (!t.enabled) return 'Tatkal is switched off in Settings.';
  if (!open) return 'The kitchen is closed today.';
  for (const sl of slots) {
    const until = sl === 'lunch' ? t.lunch_until : t.dinner_until;
    if (time > until) return `Tatkal for ${sl} closed at ${fmtClock(until)} today. Pick another slot, or “No” to book from the next day.`;
    if ((seats.find((x) => x.slot === sl)?.seats_left ?? 0) <= 0) return `No ${sl} seat left today. Raise today’s capacity on the Capacity page if the kitchen can take one more.`;
  }
  return null;
}

type ManualOrder = z.infer<typeof manualOrderSchema>;
type Addons = Cart['addons'];

/** Form → checked fields + add-ons, or why not. Tatkal: today's slot replaces meals and start date. */
function parseManualOrder(fd: FormData): { f: ManualOrder; addons: Addons } | { error: string } {
  const v = manualOrderSchema.safeParse(Object.fromEntries(['name', 'phone', 'delivery_phone', 'alt_phone', 'alt_label', 'email', 'address_id', 'flat', 'street', 'landmark', 'area', 'pincode', 'type', 'diet', 'box', 'meals', 'start', 'payment', 'reference', 'extra_trial', 'extra_trial_reason', 'tatkal', 'dates']
    .map((k) => [k, String(fd.get(k) ?? '')])));
  if (!v.success) return { error: 'Check the form: name, 10-digit WhatsApp number, flat, street, area, 6-digit pincode and plan are needed. Delivery / alternate numbers must be 10 digits if given.' };
  const f = v.data;
  // Sides & juices: "addon:<id>" = qty per delivery day (ids and prices are checked by quoteCart).
  const addons = [...fd.entries()]
    .filter(([k]) => k.startsWith('addon:'))
    .map(([k, q]) => ({ id: k.slice(6, 86), qty: Math.min(Math.max(Math.trunc(Number(q)) || 0, 0), MAX_ADDON_QTY) }))
    .filter((a) => a.qty > 0)
    .slice(0, 10);
  // A new address needs all its fields; a saved one (from the customer page) needs none.
  if (!f.address_id && (!f.flat || f.street.length < 2 || f.area.length < 2 || !f.pincode)) {
    return { error: 'Fill in the address: flat, street, area and 6-digit pincode.' };
  }
  if (f.tatkal) {
    if (f.box === 'custom') return { error: 'Custom bowls are made to order. Book from tomorrow, not Instant.' };
    f.meals = f.tatkal;
    f.start = '';
    f.dates = '';
  }
  return { f, addons };
}

/** The plan's cart (dates, bowl, add-ons), shared by the price preview and order creation. */
async function buildManualCart(f: ManualOrder, addons: Addons, where: { addressId: string } | { pincode: string }): Promise<Cart | string> {
  let dates: string[];
  if (f.dates) {
    // Days picked on the calendar: each must be bookable; skips allowed down to the plan's minimum (same as the website).
    dates = [...new Set(f.dates.split(','))].sort();
    const open = new Set(await openDays());
    const bad = dates.find((d) => !open.has(d));
    if (bad) return `${bad} can't be booked (closed, a Sunday or too soon). Pick the days again.`;
    if (dates.length > PLAN_DAYS[f.type] || dates.length < MIN_PLAN_DAYS[f.type]) {
      return `A ${f.type} plan needs ${MIN_PLAN_DAYS[f.type] === PLAN_DAYS[f.type] ? PLAN_DAYS[f.type] : `${MIN_PLAN_DAYS[f.type]} to ${PLAN_DAYS[f.type]}`} day${PLAN_DAYS[f.type] > 1 ? 's' : ''}.`;
    }
  } else {
    dates = await planDates(f.start, PLAN_DAYS[f.type]);
  }
  const slot = f.meals === 'dinner' ? 'dinner' : 'lunch';
  // Custom box from admin: the standard bowl for the diet (works while the box is still off for customers).
  let bowl: Cart['bowl'];
  if (f.box === 'custom') {
    if (f.type === 'trial') return 'The trial is the regular or Lite box. Pick Single, Weekly or Monthly for a Custom bowl.';
    bowl = defaultBowl(await loadCustomItems(f.type, dates[0], slot), f.diet);
    if (!bowl.lines.some((l) => l.qty > 0)) return `No Custom box items for ${dates[0]} ${slot}. Tick that day's dishes on the Custom box page first.`;
  }
  return {
    type: f.type,
    mealsPerDay: f.meals === 'both' ? 2 : 1,
    slot,
    days: dates.map((date) => ({ date, diet: f.diet })),
    boxSize: f.box, bowl, addons, addonIds: [], freeJuices: [], // first-order juices get the default pick
    preferences: { isEggFree: false, skipLegume: false },
    ...where,
  };
}

export type ManualPreview =
  | { ok: true; lines: { name: string; total: number }[]; subtotal: number; discount: number; deliveryFee: number; total: number; dates: string[] }
  | { ok: false; error: string };

/** Review step: the exact server price for what's picked, without creating anything. */
export async function previewManualOrder(fd: FormData): Promise<ManualPreview> {
  const parsed = parseManualOrder(fd);
  if ('error' in parsed) return { ok: false, error: parsed.error };
  const { f, addons } = parsed;
  // Read-only, so no staffAction (it refreshes the page and counts toward the change limit).
  try {
    await assertStaff('orders.write');
  } catch {
    return { ok: false, error: 'You do not have permission to do that.' };
  }
  try {
    if (f.tatkal) {
      const blocked = await tatkalPrecheck(f.meals === 'both' ? ['lunch', 'dinner'] : [f.meals]);
      if (blocked) return { ok: false, error: blocked };
    }
    const db = getSupabaseService();
    const { data: saved } = f.address_id
      ? await db.from('addresses').select('user_id, pincode').eq('id', f.address_id).maybeSingle()
      : { data: null };
    const pincode = saved?.pincode ?? f.pincode;
    const userId = saved?.user_id ?? await findCustomer(f.phone, f.email);
    const cart = await buildManualCart(f, addons, { pincode });
    if (typeof cart === 'string') return { ok: false, error: cart };
    const q = await quoteCart(cart, userId, { source: 'admin', preview: true, allowRepeatTrial: f.extra_trial === 'on' });
    return {
      ok: true, subtotal: q.subtotal, discount: q.discount, deliveryFee: q.deliveryFee, total: q.total,
      lines: q.lines.filter((l) => l.item_type !== 'fee' && l.item_type !== 'discount').map((l) => ({ name: l.name, total: l.total })),
      dates: q.schedule.map((d) => d.date),
    };
  } catch (e) {
    if (e instanceof CheckoutError) return { ok: false, error: e.message };
    if ((e as Error)?.message === 'TRIAL_USED') return { ok: false, error: 'This customer has already had a trial box.' };
    console.error('[Order] preview failed', e);
    return { ok: false, error: 'Could not price this order.' };
  }
}

export async function createManualOrder(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const parsed = parseManualOrder(fd);
  if ('error' in parsed) return fail(parsed.error);
  const { f, addons } = parsed;
  const reference = cleanText(f.reference, 60) || (f.payment === 'cash' ? 'CASH' : '');
  if (f.payment !== 'unpaid' && reference.length < 4) return fail('Enter the UPI / transaction reference you verified, or choose “Not paid yet”.');
  const extraTrial = f.type === 'trial' && f.extra_trial === 'on';
  const extraTrialReason = cleanText(f.extra_trial_reason, 200);
  if (extraTrial && extraTrialReason.length < 4) return fail('Write why this customer is getting an extra trial.');
  const tatkal = f.tatkal !== '';
  if (tatkal) {
    if (f.payment === 'unpaid') return fail('Instant (deliver today) needs the payment received first. Choose UPI, cash or bank transfer.');
    const blocked = await tatkalPrecheck(f.meals === 'both' ? ['lunch', 'dinner'] : [f.meals]);
    if (blocked) return fail(blocked);
  }

  let orderId: string | null = null;
  const result = await staffAction('orders.write', async (staff) => {
    const db = getSupabaseService();
    const { data: saved } = f.address_id
      ? await db.from('addresses').select('id, user_id, pincode').eq('id', f.address_id).maybeSingle()
      : { data: null };
    if (f.address_id && !saved) return fail('That saved address was not found. Pick another or add a new one.');
    const pincode = saved?.pincode ?? f.pincode;
    const { data: zone } = await db.from('delivery_zones').select('id').eq('pincode', pincode).eq('is_active', true).order('tier').limit(1).maybeSingle();
    if (!zone) return fail(`We don't deliver to ${pincode} yet. Add it under Delivery zones first.`);

    try {
      // A saved address (from the customer page) books for the account that owns it.
      const userId = saved ? saved.user_id : await findOrCreateCustomer(cleanText(f.name, 80), f.phone, f.email);
      const { count } = await db.from('addresses').select('id', { count: 'exact', head: true }).eq('user_id', userId).eq('is_default', true);
      const { data: address, error: addrErr } = saved ? { data: { id: saved.id }, error: null } : await db.from('addresses').insert({
        user_id: userId,
        label: 'Home',
        recipient_name: cleanText(f.name, 80),
        phone: `+91${f.delivery_phone || f.phone}`,
        flat: cleanText(f.flat, 120),
        street: cleanText(f.street, 160),
        landmark: cleanText(f.landmark, 120) || null,
        area: cleanText(f.area, 80),
        pincode: f.pincode,
        city: 'Coimbatore',
        zone_id: zone.id,
        is_default: !count,
      }).select('id').single();
      if (addrErr || !address) throw addrErr ?? new Error('address');

      if (f.alt_phone && f.alt_phone !== f.phone) {
        const label = cleanText(f.alt_label, 40);
        const { error: noteErr } = await db.from('customer_notes').insert({
          customer_id: userId,
          author_id: staff.profile.id,
          body: `Alt number: +91${f.alt_phone}${label ? ` (${label})` : ''}`,
        });
        if (noteErr) console.error('[Order] alt-number note failed:', noteErr.message);
      }

      const cart = await buildManualCart(f, addons, { addressId: address.id });
      if (typeof cart === 'string') return fail(cart);
      // An extra trial needs the refund permission (same people who can reset a trial).
      if (extraTrial && !staff.can('orders.refund')) return fail('Only an admin can allow an extra trial.');
      const q = await quoteCart(cart, userId, { source: 'admin', allowRepeatTrial: extraTrial });
      // Unpaid WhatsApp orders wait a week for the customer's payment instead of the website's 48 hours.
      const order = await createOrderFromQuote(userId, cart, q, {
        expiresIn: '7 days',
        ignoreCapacity: true,
        ...(extraTrial && { trialOverride: { reason: extraTrialReason, by: staff.profile.id } }),
      });
      await db.from('orders').update({ metadata: { source: 'whatsapp', entered_by: staff.profile.id } }).eq('id', order.id);
      orderId = order.id;
      // Sent after any "mark paid" below, so the message shows the real PAID / NOT PAID state.
      const notify = () => notifyOrderPlaced(order.id).catch((err) => console.error('[Order] Telegram notify error:', err));

      if (f.payment !== 'unpaid') {
        // Staff session (not service role): the RPC checks orders.mark_paid itself.
        const supabase = await getSupabaseServer();
        const { error } = await supabase.rpc('admin_mark_order_paid', { p_order: order.id, p_reference: reference, p_method: f.payment });
        notify();
        if (error) return ok(`Order ${order.order_number} created, but it could not be marked paid (${error.message}). Mark it paid from the order page.`);
        await invalidate(CACHE_KEYS.overview, CACHE_KEYS.revenue30, CACHE_KEYS.forecast7);
        // If the move fails (e.g. last seat just went), the order page's tatkal card shows why.
        if (tatkal) {
          const { error: tErr } = await supabase.rpc('admin_tatkal_move_to_today', { p_order: order.id });
          if (tErr) console.error('[Order] tatkal move failed:', tErr.message);
        }
      } else {
        notify();
      }
      return ok(`Order ${order.order_number} created.`);
    } catch (e) {
      const extraHint = staff.can('orders.refund') ? ' To allow it anyway, tick “Allow an extra trial” and give a reason.' : ' Ask an admin if they should get another.';
      if (e instanceof CheckoutError) return fail(e.code === 'TRIAL_USED' ? `${e.message}${extraHint}` : e.message);
      if ((e as { message?: string } | null)?.message === 'TRIAL_USED') return fail(`This customer has already had a trial box.${extraHint}`);
      throw e;
    }
  });

  if (orderId) redirect(adminHref(`/orders/${orderId}`));
  return result;
}

/** Tatkal: move a paid order's first upcoming day to today (checks time window + seats in the database). */
export async function moveOrderToToday(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const id = idSchema.safeParse(fd.get('order_id'));
  if (!id.success) return fail('Invalid order.');
  return staffAction('orders.write', async () => {
    // Staff session: the RPC checks orders.write itself.
    const supabase = await getSupabaseServer();
    const { data, error } = await supabase.rpc('admin_tatkal_move_to_today', { p_order: id.data });
    if (error) throw error;
    await invalidate(CACHE_KEYS.overview, CACHE_KEYS.forecast7);
    const n = Number(data ?? 0);
    return ok(`Moved to today: ${n} meal${n === 1 ? '' : 's'} locked with today’s menu. Add the stop to today’s route on the Deliveries page.`);
  });
}
