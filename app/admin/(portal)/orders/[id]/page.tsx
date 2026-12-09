import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { requireStaff } from '@/lib/auth/session';
import { getSupabaseServer } from '@/lib/supabase/server';
import { adminHref } from '@/lib/admin/paths';
import { Card, DataTable, PageHeader, StatusBadge, fmtDate, inr } from '@/components/admin/ui';
import { ActionForm, Field, Input, Select, SubmitButton } from '@/components/admin/forms';
import { cancelOrder, createPaymentLink, markOrderPaid, moveOrderToToday, recheckCashfree } from '../actions';
import { isCashfreeConfigured } from '@/lib/cashfree';
import { getSlotSeats } from '@/lib/capacity';
import { fmtClock, nowIst, tatkalSettings } from '@/lib/admin/tatkal';
import { trialClaims, type TrialClaim } from '@/lib/admin/trials';

export const metadata = { title: 'Order' };

export default async function OrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const staff = await requireStaff('orders.read');
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) notFound();

  const supabase = await getSupabaseServer();
  const [{ data: order }, { data: items }, { data: payments }] = await Promise.all([
    supabase.from('orders')
      .select('*, profiles!orders_user_id_fkey(id, full_name, email, phone), subscriptions(id, status, type, diet, meals_total, start_date, end_date), coupons(code)')
      .eq('id', id).maybeSingle(),
    supabase.from('order_items').select('*').eq('order_id', id),
    supabase.from('payments').select('*').eq('order_id', id).order('created_at', { ascending: false }),
  ]);
  if (!order) notFound();

  const o = order as any;
  // crm data via service role; requireStaff('orders.read') has run.
  const trialClaim = o.type === 'trial'
    ? ((await trialClaims().select('*').eq('order_id', o.id).maybeSingle()).data as TrialClaim | null)
    : null;
  const unpaid = ['created', 'pending_payment'].includes(o.status);

  // Tatkal: a paid order whose first upcoming meal is after today can be moved to today.
  const ist = nowIst();
  let tatkal: null | {
    from: string;
    slots: { slot: 'lunch' | 'dinner'; until: string; open: boolean; seatsLeft: number; capacity: number }[];
    enabled: boolean; kitchenOpen: boolean; hasToday: boolean;
  } = null;
  if (o.status === 'paid' && staff.can('orders.write')) {
    const { data: dels } = await supabase.from('deliveries').select('delivery_date, slot, status')
      .eq('order_id', o.id).gte('delivery_date', ist.date).in('status', ['scheduled', 'locked', 'preparing', 'packed', 'out_for_delivery', 'delivered']);
    const rows = (dels ?? []) as { delivery_date: string; slot: 'lunch' | 'dinner'; status: string }[];
    const future = rows.filter((r) => r.delivery_date > ist.date && ['scheduled', 'locked'].includes(r.status));
    if (future.length) {
      const from = future.map((r) => r.delivery_date).sort()[0];
      const [{ data: cfg }, { data: openToday }, seats] = await Promise.all([
        supabase.from('site_settings').select('value').eq('key', 'tatkal').maybeSingle(),
        supabase.rpc('is_operating_day', { d: ist.date }),
        getSlotSeats(ist.date, ist.date).catch(() => []),
      ]);
      const t = tatkalSettings(cfg?.value);
      const slots = [...new Set(future.filter((r) => r.delivery_date === from).map((r) => r.slot))].sort().map((slot) => {
        const until = slot === 'lunch' ? t.lunch_until : t.dinner_until;
        const seat = seats.find((x) => x.slot === slot);
        return { slot, until, open: ist.time <= until, seatsLeft: seat?.seats_left ?? 0, capacity: seat?.capacity ?? 0 };
      });
      tatkal = { from, slots, enabled: t.enabled, kitchenOpen: !!openToday, hasToday: rows.some((r) => r.delivery_date === ist.date) };
    }
  }
  const tatkalBlock = tatkal && (!tatkal.enabled ? 'Tatkal is switched off in Settings.'
    : !tatkal.kitchenOpen ? 'The kitchen is closed today.'
    : tatkal.hasToday ? 'This order already has a meal today.'
    : tatkal.slots.find((x) => !x.open) ? `Closed for today: ${tatkal.slots.filter((x) => !x.open).map((x) => `${x.slot} ended at ${fmtClock(x.until)}`).join(', ')}.`
    : tatkal.slots.find((x) => x.seatsLeft <= 0) ? `No seat left today for ${tatkal.slots.filter((x) => x.seatsLeft <= 0).map((x) => x.slot).join(' and ')}. Raise today’s capacity on the Capacity page if the kitchen can take one more.`
    : null);
  const addr = o.address_snapshot as Record<string, string> | null;

  // Send for payment (unpaid only): plain UPI message, or a Cashfree link that confirms itself.
  let sendPay: null | { wa: string; upiText: string | null; linkText: string | null; cfReady: boolean } = null;
  if (unpaid && staff.can('orders.write')) {
    const [{ data: paySetting }, cfReady] = await Promise.all([
      supabase.from('site_settings').select('value').eq('key', 'payment').maybeSingle(),
      isCashfreeConfigured(),
    ]);
    const pay = (paySetting?.value ?? {}) as { upi_id?: string; payee_name?: string };
    const first = (addr?.recipient_name || o.profiles?.full_name || '').trim().split(/\s+/)[0];
    const hi = `Hi${first ? ` ${first}` : ''}, your BroTin Box order ${o.order_number} is ${inr(o.total)}.`;
    const num = (o.profiles?.phone || addr?.phone || '').replace(/\D/g, '').slice(-10);
    sendPay = {
      wa: num ? `https://wa.me/91${num}?text=` : 'https://wa.me/?text=',
      upiText: pay.upi_id ? `${hi} Please pay to UPI ID ${pay.upi_id}${pay.payee_name ? ` (${pay.payee_name})` : ''} and send the screenshot here.` : null,
      linkText: o.metadata?.cf_link_url ? `${hi} Pay here: ${o.metadata.cf_link_url}` : null,
      cfReady,
    };
  }

  return (
    <>
      <PageHeader
        title={`Order ${o.order_number}`}
        description={`Placed ${fmtDate(o.created_at, true)}${o.paid_at ? ` · paid ${fmtDate(o.paid_at, true)}` : ''}`}
        actions={<StatusBadge value={o.status === 'created' ? 'pending_payment' : o.status} />}
      />

      <div className="grid max-md:grid-cols-[minmax(0,1fr)] lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 space-y-4">
          <Card title="Items" padded={false}>
            <DataTable
              rows={(items ?? []) as any[]}
              rowKey={(r) => r.id}
              columns={[
                { header: 'Item', cell: (r) => r.name },
                { header: 'Type', cell: (r) => <span className="text-xs text-gray-500">{r.item_type}</span> },
                { header: 'Qty', cell: (r) => r.qty, className: 'text-right' },
                { header: 'Unit', cell: (r) => inr(r.unit_price), className: 'text-right' },
                { header: 'Total', cell: (r) => inr(r.total), className: 'text-right' },
              ]}
            />
            <dl className="px-5 py-4 border-t border-gray-100 text-sm grid grid-cols-2 gap-y-1 max-w-xs ml-auto">
              <dt className="text-gray-500">Subtotal</dt><dd className="text-right">{inr(o.subtotal)}</dd>
              <dt className="text-gray-500">Discount {o.coupons?.code && `(${o.coupons.code})`}</dt><dd className="text-right">− {inr(o.discount)}</dd>
              <dt className="text-gray-500">Delivery</dt><dd className="text-right">{inr(o.delivery_fee)}</dd>
              <dt className="font-bold">Total</dt><dd className="text-right font-black">{inr(o.total)}</dd>
            </dl>
          </Card>

          <Card title="Payments" padded={false}>
            <DataTable
              rows={(payments ?? []) as any[]}
              rowKey={(r) => r.id}
              empty={<p className="px-5 py-6 text-sm text-gray-500">No payment recorded yet.</p>}
              columns={[
                { header: 'When', cell: (r) => fmtDate(r.created_at, true) },
                { header: 'Method', cell: (r) => r.method || '—' },
                { header: 'Reference', cell: (r) => <span className="font-mono text-xs">{r.raw?.reference || r.cf_payment_id || '—'}</span> },
                { header: 'Status', cell: (r) => <StatusBadge value={r.status === 'success' ? 'paid' : r.status} /> },
                { header: 'Amount', cell: (r) => inr(r.amount), className: 'text-right' },
              ]}
            />
          </Card>
        </div>

        <div className="space-y-4">
          <Card title="Customer">
            <p className="font-bold">{o.profiles?.full_name || '—'}</p>
            <p className="text-sm text-gray-600">{o.profiles?.email}</p>
            {o.profiles?.phone && <p className="text-sm text-gray-600">{o.profiles.phone}</p>}
            {staff.can('customers.read') && o.profiles?.id && (
              <Link href={adminHref(`/customers/${o.profiles.id}`)} className="inline-block mt-2 text-xs font-bold text-primary">Open customer profile →</Link>
            )}
            {addr && (
              <p className="text-xs text-gray-600 mt-3 leading-relaxed">
                {addr.recipient_name} · {addr.phone}<br />
                {addr.flat}, {addr.street}{addr.landmark ? `, ${addr.landmark}` : ''}<br />
                {addr.area}, {addr.city} {addr.pincode}
              </p>
            )}
          </Card>

          {o.type === 'trial' && (
            <Card title="Trial box">
              {trialClaim ? (
                <div className="space-y-2 text-sm">
                  <StatusBadge
                    value={trialClaim.status === 'used' ? 'paid' : trialClaim.status === 'pending' ? 'pending_payment' : 'cancelled'}
                    label={trialClaim.is_override ? 'extra trial (allowed by staff)' : trialClaim.status === 'used' ? 'counts as their one trial' : trialClaim.status === 'pending' ? 'trial held until paid' : 'trial released'}
                  />
                  {trialClaim.override_reason && <p className="text-xs text-gray-600 italic">“{trialClaim.override_reason}”</p>}
                  {trialClaim.release_reason && <p className="text-xs text-gray-500">{trialClaim.release_reason}</p>}
                  {trialClaim.address_flag && (
                    <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                      Same flat and pincode as another customer&apos;s trial, under a different number. Could be family or a flatmate, or a second trial by the same person.
                    </p>
                  )}
                  <Link href={adminHref(`/customers/${o.user_id}`)} className="text-xs text-primary underline">Customer&apos;s trial history</Link>
                </div>
              ) : (
                <p className="text-xs text-gray-500">Placed before the one-trial rule; not tracked.</p>
              )}
            </Card>
          )}

          {o.subscriptions && (
            <Card title="Subscription">
              <div className="flex items-center justify-between">
                <span className="capitalize text-sm">{o.subscriptions.type} · {o.subscriptions.diet.replace('_', '-')}</span>
                <StatusBadge value={o.subscriptions.status} />
              </div>
              <p className="text-xs text-gray-600 mt-1">{o.subscriptions.meals_total} meals · {fmtDate(o.subscriptions.start_date)} → {fmtDate(o.subscriptions.end_date)}</p>
            </Card>
          )}

          {o.metadata?.upi_reference && (
            <Card title="Customer says they paid">
              <p className="font-mono text-sm">{o.metadata.upi_reference}</p>
              <p className="text-xs text-gray-500 mt-1">Submitted {fmtDate(o.metadata.reference_submitted_at, true)}. Check this in your UPI/bank app before confirming.</p>
            </Card>
          )}

          {sendPay && (
            <Card title="Send for payment">
              <div className="space-y-4 text-sm">
                <div className="space-y-1.5">
                  <p className="font-semibold">Plain UPI</p>
                  {sendPay.upiText ? (
                    <>
                      <p className="text-xs text-gray-600">{sendPay.upiText}</p>
                      <a href={sendPay.wa + encodeURIComponent(sendPay.upiText)} target="_blank" rel="noopener noreferrer"
                        className="inline-flex items-center px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700">Send UPI details on WhatsApp</a>
                      <p className="text-[11px] text-gray-500">When the money arrives, check it in your UPI app and use Mark as paid below.</p>
                    </>
                  ) : (
                    <p className="text-xs text-amber-800">Add your UPI ID in <Link href={adminHref('/settings')} className="underline">Settings › Payments</Link> first.</p>
                  )}
                </div>
                <div className="space-y-1.5 border-t border-gray-100 pt-3">
                  <p className="font-semibold">Cashfree link</p>
                  {!sendPay.cfReady ? (
                    <p className="text-xs text-amber-800">Cashfree keys are not set for the current mode.</p>
                  ) : (
                    <>
                      {sendPay.linkText && (
                        <>
                          <p className="font-mono text-xs break-all select-all">{o.metadata.cf_link_url}</p>
                          <a href={sendPay.wa + encodeURIComponent(sendPay.linkText)} target="_blank" rel="noopener noreferrer"
                            className="inline-flex items-center px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700">Send link on WhatsApp</a>
                        </>
                      )}
                      <ActionForm action={createPaymentLink}>
                        <input type="hidden" name="order_id" value={o.id} />
                        <SubmitButton variant={sendPay.linkText ? 'secondary' : undefined} pendingText="Creating…">{sendPay.linkText ? 'Check link' : 'Create Cashfree link'}</SubmitButton>
                      </ActionForm>
                      <p className="text-[11px] text-gray-500">They pay by UPI or card without signing in. The order turns paid by itself and the meals are scheduled.</p>
                    </>
                  )}
                </div>
              </div>
            </Card>
          )}

          {(o.cf_order_id || o.metadata?.cf_link_id) && (
            <Card title="Cashfree">
              <p className="text-xs text-gray-500">{o.cf_order_id ? 'Cashfree order ID' : 'Cashfree link ID'}</p>
              <p className="font-mono text-sm select-all">{o.cf_order_id || o.metadata.cf_link_id}</p>
              {o.status !== 'paid' && staff.can('orders.mark_paid') && (
                <ActionForm action={recheckCashfree} className="mt-3">
                  <input type="hidden" name="order_id" value={o.id} />
                  <SubmitButton pendingText="Checking…">Re-check with Cashfree</SubmitButton>
                </ActionForm>
              )}
            </Card>
          )}

          {tatkal && (
            <Card title="Tatkal: deliver today">
              <p className="text-sm text-gray-700">
                First meal is on <b>{fmtDate(tatkal.from)}</b>. Move it to <b>today</b> if the kitchen has a seat and there is still time.
              </p>
              <ul className="mt-2 space-y-1 text-xs text-gray-600">
                {tatkal.slots.map((x) => (
                  <li key={x.slot} className="flex justify-between gap-2">
                    <span className="capitalize">{x.slot} · until {fmtClock(x.until)}</span>
                    <span className={x.open && x.seatsLeft > 0 ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>
                      {!x.open ? 'window closed' : `${x.seatsLeft} of ${x.capacity} seats left`}
                    </span>
                  </li>
                ))}
              </ul>
              {tatkalBlock ? (
                <p className="mt-3 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">{tatkalBlock}</p>
              ) : (
                <ActionForm action={moveOrderToToday} className="mt-3">
                  <input type="hidden" name="order_id" value={o.id} />
                  <SubmitButton pendingText="Moving…" confirm={{ eyebrow: 'Tatkal', title: 'Deliver this order today?', message: `The ${tatkal.slots.map((x) => x.slot).join(' and ')} meal${tatkal.slots.length > 1 ? 's' : ''} on ${fmtDate(tatkal.from)} move${tatkal.slots.length > 1 ? '' : 's'} to today and lock${tatkal.slots.length > 1 ? '' : 's'} with today’s menu. Tell the kitchen now.`, confirmLabel: 'Yes, deliver today', cancelLabel: 'Not now' }}>Move to today</SubmitButton>
                </ActionForm>
              )}
            </Card>
          )}

          {unpaid && staff.can('orders.mark_paid') && (
            <Card title="Confirm payment">
              <ActionForm action={markOrderPaid} className="space-y-3">
                <input type="hidden" name="order_id" value={o.id} />
                <Field label="Reference you verified">
                  <Input name="reference" required minLength={4} maxLength={60} defaultValue={o.metadata?.upi_reference ?? ''} />
                </Field>
                <Field label="Method">
                  <Select name="method" defaultValue="upi" options={[
                    { value: 'upi', label: 'UPI' }, { value: 'cash', label: 'Cash' },
                    { value: 'bank_transfer', label: 'Bank transfer' }, { value: 'card', label: 'Card' },
                  ]} />
                </Field>
                <SubmitButton confirm={{ eyebrow: 'Mark as paid', title: `Did you receive ${inr(o.total)}?`, message: 'Marking it paid schedules the customer’s meals.', confirmLabel: 'Yes, mark paid', cancelLabel: 'Not yet' }}>Mark as paid</SubmitButton>
              </ActionForm>
            </Card>
          )}

          {unpaid && staff.can('orders.write') && (
            <Card title="Cancel order">
              <ActionForm action={cancelOrder} className="space-y-3">
                <input type="hidden" name="order_id" value={o.id} />
                <Field label="Reason"><Input name="reason" maxLength={300} placeholder="e.g. customer asked to cancel" /></Field>
                <SubmitButton variant="danger" confirm={{ eyebrow: 'Cancel order', tone: 'danger', title: 'Cancel this unpaid order?', message: 'The customer will need to order again. This can’t be undone.', confirmLabel: 'Cancel order', cancelLabel: 'Keep order' }}>Cancel order</SubmitButton>
              </ActionForm>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
