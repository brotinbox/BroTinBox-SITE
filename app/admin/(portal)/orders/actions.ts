'use server';

import { z } from 'zod';
import { getSupabaseServer } from '@/lib/supabase/server';
import { cleanText } from '@/lib/security/request';
import { fail, ok, staffAction, type ActionResult } from '@/lib/admin/actions';
import { redirect } from 'next/navigation';
import { getSupabaseService } from '@/lib/supabase/admin';
import { CACHE_KEYS, invalidate } from '@/lib/cache/redis';
import { ensurePaymentLink, syncOrderFromCashfree } from '@/lib/payments/cashfree-checkout';
import { adminHref } from '@/lib/admin/paths';
import { CheckoutError, quoteCart, type Cart } from '@/lib/checkout/quote';
import { loadCustomItems } from '@/lib/checkout/custom';
import { defaultBowl } from '@/lib/custom-box';
import { createOrderFromQuote } from '@/lib/checkout/create-order';
import { notifyOrderPaid, notifyOrderPlaced } from '@/lib/notifications/telegram';
import { getSlotSeats } from '@/lib/capacity';
import { fmtClock, nowIst, tatkalSettings } from '@/lib/admin/tatkal';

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
  box: z.enum(['regular', 'custom']),
  meals: z.enum(['lunch', 'dinner', 'both']),
  start: z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]),
  payment: z.enum(['unpaid', 'upi', 'cash', 'bank_transfer']),
  reference: z.string().max(60),
  extra_trial: z.string(),
  extra_trial_reason: z.string().max(200),
  tatkal: z.enum(['', 'lunch', 'dinner', 'both']),
});

/** Same person on WhatsApp = same 10-digit number; reuse their account if it exists. */
async function findOrCreateCustomer(name: string, phone: string, email: string): Promise<string> {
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

export async function createManualOrder(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const v = manualOrderSchema.safeParse(Object.fromEntries(['name', 'phone', 'delivery_phone', 'alt_phone', 'alt_label', 'email', 'address_id', 'flat', 'street', 'landmark', 'area', 'pincode', 'type', 'diet', 'box', 'meals', 'start', 'payment', 'reference', 'extra_trial', 'extra_trial_reason', 'tatkal']
    .map((k) => [k, String(fd.get(k) ?? '')])));
  if (!v.success) return fail('Check the form: name, 10-digit WhatsApp number, flat, street, area, 6-digit pincode and plan are needed. Delivery / alternate numbers must be 10 digits if given.');
  const f = v.data;
  // A new address needs all its fields; a saved one (from the customer page) needs none.
  if (!f.address_id && (!f.flat || f.street.length < 2 || f.area.length < 2 || !f.pincode)) {
    return fail('Fill in the address: flat, street, area and 6-digit pincode.');
  }
  const reference = cleanText(f.reference, 60) || (f.payment === 'cash' ? 'CASH' : '');
  if (f.payment !== 'unpaid' && reference.length < 4) return fail('Enter the UPI / transaction reference you verified, or choose “Not paid yet”.');
  const extraTrial = f.type === 'trial' && f.extra_trial === 'on';
  const extraTrialReason = cleanText(f.extra_trial_reason, 200);
  if (extraTrial && extraTrialReason.length < 4) return fail('Write why this customer is getting an extra trial.');
  const tatkal = f.tatkal !== '';
  if (tatkal && f.box === 'custom') return fail('Custom bowls are made to order. Book from tomorrow, not Tatkal.');
  if (tatkal) {
    if (f.payment === 'unpaid') return fail('Tatkal (deliver today) needs the payment received first. Choose UPI, cash or bank transfer.');
    // The slot picked for today decides the meals; the start date is ignored.
    f.meals = f.tatkal as 'lunch' | 'dinner' | 'both';
    f.start = '';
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

      const dates = await planDates(f.start, PLAN_DAYS[f.type]);
      const slot = f.meals === 'dinner' ? 'dinner' : 'lunch';
      // Custom box from admin: the standard bowl for the diet (works while the box is still off for customers).
      let bowl: Cart['bowl'];
      if (f.box === 'custom') {
        if (f.type === 'trial') return fail('The trial is the regular or Lite box. Pick Single, Weekly or Monthly for a Custom bowl.');
        bowl = defaultBowl(await loadCustomItems(f.type, dates[0], slot), f.diet);
        if (!bowl.lines.some((l) => l.qty > 0)) return fail(`No Custom box items for ${dates[0]} ${slot}. Tick that day's dishes on the Custom box page first.`);
      }
      const cart: Cart = {
        type: f.type,
        mealsPerDay: f.meals === 'both' ? 2 : 1,
        slot,
        days: dates.map((date) => ({ date, diet: f.diet })),
        boxSize: f.box, bowl, addons: [], addonIds: [], freeJuices: [], // first-order juices get the default pick
        preferences: { isEggFree: false, skipLegume: false },
        addressId: address.id,
      };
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
