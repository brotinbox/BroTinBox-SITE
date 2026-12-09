import { z } from 'zod';
import { requireStaff } from '@/lib/auth/session';
import { PageHeader } from '@/components/admin/ui';
import { getSupabaseServer } from '@/lib/supabase/server';
import { fmtClock, nowIst, tatkalSettings } from '@/lib/admin/tatkal';
import { getSlotSeats } from '@/lib/capacity';
import { getCheckoutAddons } from '@/lib/checkout/actions';
import { getPricingMatrix } from '@/lib/data/catalog';
import { MIN_PLAN_DAYS, PLAN_DAYS, fromPrice } from '@/lib/pricing';
import { openDays } from '@/lib/admin/open-days';
import { ASSORTED_ID } from '@/lib/juice-rotation';
import { MAX_ADDON_QTY } from '@/lib/checkout/quote';
import { ManualOrderWizard, type WizardProps } from './ManualOrderWizard';

export const metadata = { title: 'New WhatsApp order' };

export default async function NewManualOrderPage({ searchParams }: { searchParams: Promise<{ customer?: string }> }) {
  const staff = await requireStaff('orders.write');
  const supabase = await getSupabaseServer();
  const ist = nowIst();
  const { customer } = await searchParams;
  const known = !!customer && z.string().uuid().safeParse(customer).success;

  const [{ data: cfg }, { data: kitchenOpen }, seats, catalog, pricing, profile, addresses, days] = await Promise.all([
    supabase.from('site_settings').select('value').eq('key', 'tatkal').maybeSingle(),
    supabase.rpc('is_operating_day', { d: ist.date }),
    getSlotSeats(ist.date, ist.date).catch(() => []),
    getCheckoutAddons().catch(() => []),
    getPricingMatrix(),
    // From a customer page: prefill their details and offer their saved addresses.
    known ? supabase.from('profiles').select('full_name, email, phone').eq('id', customer).maybeSingle() : null,
    known ? supabase.from('addresses').select('id, flat, street, area, pincode').eq('user_id', customer).order('is_default', { ascending: false }) : null,
    openDays(),
  ]);

  // Instant (Tatkal): today's slots and why one can't be used.
  const tatkal = tatkalSettings(cfg?.value);
  const why = (slot: 'lunch' | 'dinner') => {
    const until = slot === 'lunch' ? tatkal.lunch_until : tatkal.dinner_until;
    const left = seats.find((x) => x.slot === slot)?.seats_left ?? 0;
    return { until, left, why: !kitchenOpen ? 'Kitchen closed today' : ist.time > until ? `Closed at ${fmtClock(until)}` : left <= 0 ? 'No seat left today' : null };
  };
  const [l, d] = [why('lunch'), why('dinner')];
  const instant: WizardProps['instant'] = {
    enabled: tatkal.enabled,
    slots: [
      { value: 'lunch', label: `Today’s lunch${l.why ? '' : ` · ${l.left} seats left, until ${fmtClock(l.until)}`}`, why: l.why },
      { value: 'dinner', label: `Today’s dinner${d.why ? '' : ` · ${d.left} seats left, until ${fmtClock(d.until)}`}`, why: d.why },
      { value: 'both', label: 'Today’s lunch + dinner', why: l.why || d.why },
    ],
  };

  // Same sides & juices as the website checkout (the server re-prices them), plus Assorted juices.
  const addons: WizardProps['addons'] = catalog.map(({ id, type, name, price, image, note }) => ({ id, type, name, price, image, note }));
  const juices = addons.filter((a) => a.type === 'drink');
  if (juices.length > 1) {
    addons.push({ ...juices[0], id: ASSORTED_ID, name: 'Assorted juices', price: Math.min(...juices.map((j) => j.price)), note: 'A different juice each day' });
  }

  const p = profile?.data;
  const email = p?.email && !/@phone\.brotinbox\.invalid$/.test(p.email) ? p.email : '';

  return (
    <>
      <PageHeader
        title="New WhatsApp order"
        description="Book for a customer step by step, like the website checkout. Prices come from Plans & pricing."
      />
      <ManualOrderWizard
        customer={p ? {
          name: p.full_name ?? '', phone: (p.phone ?? '').replace(/\D/g, '').slice(-10), email,
          addresses: (addresses?.data ?? []).map((a) => ({ id: a.id, label: `${a.flat}, ${a.street}, ${a.area} ${a.pincode}` })),
        } : null}
        addons={addons}
        fromPrice={{ trial: fromPrice(pricing, 'trial'), single: fromPrice(pricing, 'single'), weekly: fromPrice(pricing, 'weekly'), monthly: fromPrice(pricing, 'monthly') }}
        liteOn={!!pricing.lite}
        instant={instant}
        canExtraTrial={staff.can('orders.refund')}
        maxAddonQty={MAX_ADDON_QTY}
        openDays={days}
        planDays={PLAN_DAYS}
        minDays={MIN_PLAN_DAYS}
      />
    </>
  );
}
