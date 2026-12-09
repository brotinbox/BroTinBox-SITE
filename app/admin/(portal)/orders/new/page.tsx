import { z } from 'zod';
import { requireStaff } from '@/lib/auth/session';
import { Card, PageHeader } from '@/components/admin/ui';
import { ActionForm, Checkbox, Field, Input, Select, SubmitButton } from '@/components/admin/forms';
import { createManualOrder } from '../actions';
import { getSupabaseServer } from '@/lib/supabase/server';
import { fmtClock, nowIst, tatkalSettings } from '@/lib/admin/tatkal';
import { getSlotSeats } from '@/lib/capacity';

export const metadata = { title: 'New WhatsApp order' };

export default async function NewManualOrderPage({ searchParams }: { searchParams: Promise<{ customer?: string }> }) {
  const staff = await requireStaff('orders.write');
  const supabase = await getSupabaseServer();
  // From a customer page: prefill their details and offer their saved addresses.
  const { customer } = await searchParams;
  const known = customer && z.string().uuid().safeParse(customer).success
    ? await Promise.all([
      supabase.from('profiles').select('full_name, email, phone').eq('id', customer).maybeSingle(),
      supabase.from('addresses').select('id, flat, street, area, pincode').eq('user_id', customer).order('is_default', { ascending: false }),
    ])
    : null;
  const who = known?.[0].data;
  const saved = known?.[1].data ?? [];
  const whoPhone = (who?.phone ?? '').replace(/\D/g, '').slice(-10);
  const whoEmail = who?.email && !/@phone\.brotinbox\.invalid$/.test(who.email) ? who.email : '';
  const { data: cfg } = await supabase.from('site_settings').select('value').eq('key', 'tatkal').maybeSingle();
  const tatkal = tatkalSettings(cfg?.value);
  const ist = nowIst();
  const [{ data: kitchenOpen }, seats] = await Promise.all([
    supabase.rpc('is_operating_day', { d: ist.date }),
    getSlotSeats(ist.date, ist.date).catch(() => []),
  ]);
  const today = (['lunch', 'dinner'] as const).map((slot) => {
    const until = slot === 'lunch' ? tatkal.lunch_until : tatkal.dinner_until;
    const seatsLeft = seats.find((x) => x.slot === slot)?.seats_left ?? 0;
    const why = !kitchenOpen ? 'kitchen closed' : ist.time > until ? `closed at ${fmtClock(until)}` : seatsLeft <= 0 ? 'no seat left' : null;
    return { slot, until, seatsLeft, why };
  });
  const [lunch, dinner] = today;
  const tatkalOptions = [
    { value: '', label: 'No, book from the next open day' },
    { value: 'lunch', label: `Today's lunch · ${lunch.why ?? `${lunch.seatsLeft} seats left, until ${fmtClock(lunch.until)}`}`, disabled: !!lunch.why },
    { value: 'dinner', label: `Today's dinner · ${dinner.why ?? `${dinner.seatsLeft} seats left, until ${fmtClock(dinner.until)}`}`, disabled: !!dinner.why },
    { value: 'both', label: `Today's lunch + dinner${lunch.why || dinner.why ? ' · not available' : ''}`, disabled: !!(lunch.why || dinner.why) },
  ];

  return (
    <>
      <PageHeader
        title="New WhatsApp order"
        description="For customers who order by chat or phone. Creates their account, address and plan; prices come from Plans & pricing, same as the website."
      />

      <ActionForm action={createManualOrder} className="grid max-md:grid-cols-[minmax(0,1fr)] lg:grid-cols-3 gap-4 items-start">
        <div className="lg:col-span-2 space-y-4">
          <Card title="1 · Customer">
            <div className="grid sm:grid-cols-2 gap-3">
              <Field label="Name"><Input name="name" required minLength={2} maxLength={80} defaultValue={who?.full_name ?? ''} /></Field>
              <Field label="WhatsApp number" hint="10 digits. An existing customer with this number is reused.">
                <Input name="phone" required inputMode="numeric" pattern="[6-9][0-9]{9}" maxLength={10} placeholder="98XXXXXXXX" defaultValue={whoPhone} />
              </Field>
              <Field label="Gmail (optional)" hint="If given, they can later sign in with Google and see this plan.">
                <Input name="email" type="email" maxLength={120} defaultValue={whoEmail} />
              </Field>
              <Field label="Alternate number (optional)" hint="Saved as a staff note on their customer page.">
                <Input name="alt_phone" inputMode="numeric" pattern="[6-9][0-9]{9}" maxLength={10} placeholder="98XXXXXXXX" />
              </Field>
              <Field label="Whose number? (optional)"><Input name="alt_label" maxLength={40} placeholder="e.g. wife, office" /></Field>
            </div>
          </Card>

          <Card title="2 · Delivery address">
            {saved.length > 0 && (
              <Field label="Saved address" hint="Pick one to reuse it (keeps its own delivery number), or choose New address and fill in the fields below.">
                <Select name="address_id" defaultValue={saved[0].id} options={[
                  ...saved.map((a) => ({ value: a.id, label: `${a.flat}, ${a.street}, ${a.area} ${a.pincode}` })),
                  { value: '', label: 'New address' },
                ]} />
              </Field>
            )}
            <div className={`grid sm:grid-cols-2 gap-3${saved.length ? ' mt-3' : ''}`}>
              <Field label="Flat / house no."><Input name="flat" required={!saved.length} maxLength={120} /></Field>
              <Field label="Street"><Input name="street" required={!saved.length} minLength={2} maxLength={160} /></Field>
              <Field label="Area"><Input name="area" required={!saved.length} minLength={2} maxLength={80} /></Field>
              <Field label="Pincode" hint="Must be an active delivery zone.">
                <Input name="pincode" required={!saved.length} inputMode="numeric" pattern="[0-9]{6}" maxLength={6} />
              </Field>
              <Field label="Landmark (optional)"><Input name="landmark" maxLength={120} /></Field>
              <Field label="Delivery number (optional)" hint="Who to call at the door. Blank = their WhatsApp number.">
                <Input name="delivery_phone" inputMode="numeric" pattern="[6-9][0-9]{9}" maxLength={10} placeholder="98XXXXXXXX" />
              </Field>
            </div>
          </Card>

          <Card title="3 · Plan">
            <div className="grid sm:grid-cols-2 gap-3">
              <Field label="Plan">
                <Select name="type" defaultValue="trial" options={[
                  { value: 'trial', label: 'Trial (1 day)' },
                  { value: 'single', label: 'Single box (1 day, any number of times)' },
                  { value: 'weekly', label: 'Weekly (6 days)' },
                  { value: 'monthly', label: 'Monthly (26 days)' },
                ]} />
              </Field>
              <Field label="Diet">
                <Select name="diet" defaultValue="non_veg" options={[
                  { value: 'non_veg', label: 'Non-veg' },
                  { value: 'veg', label: 'Veg' },
                ]} />
              </Field>
              <Field label="Box" hint="Custom = the standard bowl for the diet (₹189 non-veg). One meal a day, not for trial or Tatkal.">
                <Select name="box" defaultValue="regular" options={[
                  { value: 'regular', label: 'Regular box' },
                  { value: 'custom', label: 'Custom bowl (standard)' },
                ]} />
              </Field>
              <Field label="Meals">
                <Select name="meals" defaultValue="lunch" options={[
                  { value: 'lunch', label: 'Lunch only' },
                  { value: 'dinner', label: 'Dinner only' },
                  { value: 'both', label: 'Lunch + dinner' },
                ]} />
              </Field>
              <Field label="Start date (optional)" hint="Blank = earliest day still open. Sundays and closures are skipped.">
                <Input name="start" type="date" />
              </Field>
            </div>
            {tatkal.enabled && (
              <div className="mt-4 rounded-xl border border-orange-200 bg-orange-50 p-3 space-y-2">
                <Field label="Tatkal: deliver today?" hint="Picking a slot here replaces Meals and Start date above. Needs the payment marked as received below.">
                  <Select name="tatkal" defaultValue="" options={tatkalOptions} />
                </Field>
              </div>
            )}
            {staff.can('orders.refund') ? (
              <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-2">
                <Checkbox name="extra_trial" label="Allow an extra trial (trial plan only)" />
                <p className="text-[11px] text-amber-900">
                  A trial is one per customer: the same account, mobile number or delivery number can&apos;t book a second one.
                  Tick this only for a real exception, e.g. a different person in the same family, or our mistake.
                </p>
                <Input name="extra_trial_reason" maxLength={200} placeholder="Reason (saved with the order)" />
              </div>
            ) : (
              <p className="mt-3 text-[11px] text-gray-500">A trial is one per customer (account, mobile or delivery number). Ask an admin for exceptions.</p>
            )}
          </Card>
        </div>

        <Card title="4 · Payment">
          <div className="space-y-3">
            <Field label="Status" hint="“Not paid yet” creates the order so you can send the exact total. Mark it paid from the order page later.">
              <Select name="payment" defaultValue="unpaid" options={[
                { value: 'unpaid', label: 'Not paid yet' },
                { value: 'upi', label: 'Paid by UPI' },
                { value: 'cash', label: 'Paid in cash' },
                { value: 'bank_transfer', label: 'Paid by bank transfer' },
              ]} />
            </Field>
            <Field label="UPI / transaction reference" hint="Needed if already paid (not for cash).">
              <Input name="reference" maxLength={60} />
            </Field>
            <SubmitButton pendingText="Creating…" className="w-full">Create order</SubmitButton>
          </div>
        </Card>
      </ActionForm>
    </>
  );
}
