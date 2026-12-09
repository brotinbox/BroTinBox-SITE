'use client';

import { useEffect, useState } from 'react';
import { CalendarDays, CalendarRange, Gift, Minus, Package, Plus, Zap } from 'lucide-react';
import { DayChip, OptionCard, Section, Segmented } from '@/components/flow/FlowUI';
import { ActionForm, Field, Input, SubmitButton } from '@/components/admin/forms';
import { cn } from '@/lib/utils';
import { createManualOrder, previewManualOrder, type ManualPreview } from '../actions';

type PlanType = 'trial' | 'single' | 'weekly' | 'monthly';
type Slot = 'lunch' | 'dinner' | 'both';

export type WizardAddon = { id: string; type: 'side' | 'drink'; name: string; price: number; image: string; note: string };
export type WizardProps = {
  customer: { name: string; phone: string; email: string; addresses: { id: string; label: string }[] } | null;
  addons: WizardAddon[];
  fromPrice: Record<PlanType, number>;
  liteOn: boolean;
  instant: { enabled: boolean; slots: { value: Slot; label: string; why: string | null }[] };
  canExtraTrial: boolean;
  maxAddonQty: number;
  /** Bookable days (Mon–Sat minus closures) from the earliest bookable date. */
  openDays: string[];
  planDays: Record<PlanType, number>;
  minDays: Record<PlanType, number>;
};

const PLANS: { key: PlanType | 'instant'; title: string; note: string; icon: typeof Gift }[] = [
  { key: 'trial', title: 'Trial box', note: 'One box, once per customer', icon: Gift },
  { key: 'single', title: 'Single box', note: 'One day, can be ordered again and again', icon: Package },
  { key: 'weekly', title: 'Weekly plan', note: '6 delivery days', icon: CalendarDays },
  { key: 'monthly', title: 'Monthly plan', note: '26 delivery days', icon: CalendarRange },
  { key: 'instant', title: 'Instant: deliver today', note: 'From today’s spare boxes. Payment must be received first.', icon: Zap },
];
const STEPS = ['Plan', 'Box & meals', 'Sides & juices', 'Customer', 'Review & pay'];
const PAYMENTS = [
  { value: 'unpaid', title: 'Not paid yet', note: 'Create it, then send UPI details or a Cashfree link from the order page' },
  { value: 'upi', title: 'Paid by UPI (GPay, PhonePe, Paytm)', note: 'Enter the UPI transaction ID' },
  { value: 'cash', title: 'Paid in cash', note: '' },
  { value: 'bank_transfer', title: 'Paid by bank transfer', note: 'Enter the UTR / reference' },
] as const;
const dayName = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' });
const dayDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const inr = (n: number) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export function ManualOrderWizard({ customer, addons, fromPrice, liteOn, instant, canExtraTrial, maxAddonQty, openDays, planDays, minDays }: WizardProps) {
  const [step, setStep] = useState(1);
  const [plan, setPlan] = useState<PlanType | 'instant' | null>(null);
  const [type, setType] = useState<PlanType>('single');
  const [diet, setDiet] = useState<'non_veg' | 'veg'>('non_veg');
  const [box, setBox] = useState<'regular' | 'lite' | 'custom'>('regular');
  const [meals, setMeals] = useState<Slot>('lunch');
  const [today, setToday] = useState<Slot | ''>('');
  const [start, setStart] = useState(openDays[0] ?? '');
  const [skipped, setSkipped] = useState<string[]>([]);
  const [skipWarn, setSkipWarn] = useState(false);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [tab, setTab] = useState<'side' | 'drink'>('side');
  const [c, setC] = useState({
    name: customer?.name ?? '', phone: customer?.phone ?? '', email: customer?.email ?? '',
    address_id: customer?.addresses[0]?.id ?? '', flat: '', street: '', area: '', pincode: '', landmark: '',
    delivery_phone: '', alt_phone: '', alt_label: '',
  });
  const [payment, setPayment] = useState<(typeof PAYMENTS)[number]['value']>('unpaid');
  const [reference, setReference] = useState('');
  const [extraTrial, setExtraTrial] = useState(false);
  const [extraReason, setExtraReason] = useState('');
  const [preview, setPreview] = useState<ManualPreview | null>(null);

  const isInstant = plan === 'instant';
  const planType: PlanType = isInstant ? type : (plan ?? 'single');
  // The plan's delivery days from the picked start; weekly / monthly can skip down to the website's minimum.
  const runDays = openDays.slice(Math.max(openDays.indexOf(start), 0), Math.max(openDays.indexOf(start), 0) + planDays[planType]);
  const kept = runDays.filter((d) => !skipped.includes(d));
  const canSkip = planDays[planType] > minDays[planType];
  const toggleSkip = (d: string) => {
    setSkipWarn(false);
    if (skipped.includes(d)) return setSkipped(skipped.filter((x) => x !== d));
    if (kept.length <= minDays[planType]) return setSkipWarn(true);
    setSkipped([...skipped, d]);
  };

  // Everything the server action reads, in its field names. Hidden inputs and the preview both use it.
  const fields: Record<string, string> = {
    ...c, type: planType, diet, box, meals, start: isInstant ? '' : start, dates: isInstant ? '' : kept.join(','), tatkal: isInstant ? today : '',
    payment, reference, extra_trial: extraTrial ? 'on' : '', extra_trial_reason: extraReason,
    ...Object.fromEntries(Object.entries(qty).filter(([, n]) => n > 0).map(([id, n]) => [`addon:${id}`, String(n)])),
  };
  const fieldsKey = JSON.stringify({ ...fields, payment: 'unpaid', reference: '' }); // payment doesn't change the price

  useEffect(() => {
    if (step !== 5) return;
    let live = true;
    setPreview(null);
    const fd = new FormData();
    Object.entries(JSON.parse(fieldsKey) as Record<string, string>).forEach(([k, v]) => fd.set(k, v));
    previewManualOrder(fd).then((r) => live && setPreview(r)).catch(() => live && setPreview({ ok: false, error: 'Could not price this order.' }));
    return () => { live = false; };
  }, [step, fieldsKey]);

  useEffect(() => { window.scrollTo({ top: 0, behavior: 'smooth' }); }, [step]);

  const set = (k: keyof typeof c) => (e: React.ChangeEvent<HTMLInputElement>) => setC({ ...c, [k]: e.target.value });
  const newAddress = !c.address_id;
  const customerOk = c.name.trim().length >= 2 && /^[6-9]\d{9}$/.test(c.phone)
    && (!newAddress || (c.flat.trim() && c.street.trim().length >= 2 && c.area.trim().length >= 2 && /^\d{6}$/.test(c.pincode)));
  const blocked =
    step === 1 ? (!plan && 'Pick a plan.')
    : step === 2 ? (isInstant && !today && 'Pick today’s slot.')
    : step === 4 ? (!customerOk && 'Name, 10-digit WhatsApp number and a full address (or a saved one) are needed.')
    : null;

  const addonCount = Object.values(qty).reduce((a, b) => a + b, 0);
  const shown = addons.filter((a) => a.type === tab);

  return (
    <ActionForm action={createManualOrder} className="max-w-2xl mx-auto pb-28">
      {Object.entries(fields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}

      {/* Steps */}
      <div className="mb-4">
        <div className="flex justify-between text-xs font-bold text-gray-500 mb-1.5">
          <span>Step {step} of {STEPS.length}</span><span>{STEPS[step - 1]}</span>
        </div>
        <div className="flex gap-1.5" aria-hidden="true">
          {STEPS.map((s, i) => <span key={s} className={cn('h-1 flex-1 rounded-full', i < step ? 'bg-ink' : 'bg-gray-200')} />)}
        </div>
      </div>

      <div className="space-y-3">
        {step === 1 && (
          <Section title="What are they ordering?">
            <div className="space-y-2" role="radiogroup">
              {PLANS.map((p) => {
                const off = p.key === 'instant' && (!instant.enabled || instant.slots.every((s) => s.why));
                return (
                  <OptionCard key={p.key} selected={plan === p.key} disabled={off} featured={p.key === 'trial'}
                    onClick={() => {
                      setPlan(p.key);
                      setSkipped([]);
                      if (p.key === 'instant') { if (box === 'custom') setBox('regular'); if (payment === 'unpaid') setPayment('upi'); }
                      if (p.key === 'trial' && box === 'custom') setBox('regular');
                    }}
                    lead={<p.icon className="w-5 h-5 text-gray-700 shrink-0" />}
                    title={p.title}
                    note={off ? (instant.enabled ? 'No slot open today' : 'Switched off in Settings') : p.note}
                    right={p.key !== 'instant' && <span className="text-xs font-bold text-gray-700">from {inr(fromPrice[p.key])}<span className="block font-normal text-gray-500">a meal</span></span>}
                  />
                );
              })}
            </div>
          </Section>
        )}

        {step === 2 && (
          <>
            {isInstant && (
              <Section title="Plan to start today">
                <Segmented value={type} onChange={setType} options={[
                  { value: 'single', label: 'Single' }, { value: 'trial', label: 'Trial' },
                  { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' },
                ]} />
              </Section>
            )}
            <Section title="Diet">
              <Segmented value={diet} onChange={setDiet} options={[{ value: 'non_veg', label: 'Non-veg' }, { value: 'veg', label: 'Veg' }]} />
            </Section>
            <Section title="Box">
              <div className="space-y-2">
                <OptionCard selected={box === 'regular'} onClick={() => setBox('regular')} title="Full box" note="Main, protein side, salad, legume and carb" />
                {liteOn && <OptionCard selected={box === 'lite'} onClick={() => setBox('lite')} title="Lite box" note="3 smaller parts, lower price" />}
                {!isInstant && planType !== 'trial' && (
                  <OptionCard selected={box === 'custom'} onClick={() => { setBox('custom'); if (meals === 'both') setMeals('lunch'); }} title="Custom bowl (standard)" note="The standard bowl for the diet. One meal a day." />
                )}
              </div>
            </Section>
            {isInstant ? (
              <Section title="Today’s slot" note="From the kitchen’s spare boxes.">
                <div className="space-y-2">
                  {instant.slots.map((s) => (
                    <OptionCard key={s.value} selected={today === s.value} disabled={!!s.why} onClick={() => setToday(s.value)} title={s.label} note={s.why ?? undefined} />
                  ))}
                </div>
              </Section>
            ) : (
              <>
                <Section title="Meals">
                  <div className="space-y-2">
                    <OptionCard selected={meals === 'lunch'} onClick={() => setMeals('lunch')} title="Lunch only" />
                    <OptionCard selected={meals === 'dinner'} onClick={() => setMeals('dinner')} title="Dinner only" />
                    {box !== 'custom' && <OptionCard selected={meals === 'both'} onClick={() => setMeals('both')} title="Lunch + dinner" note="Second meal of the day is cheaper" />}
                  </div>
                </Section>
                <Section title={planDays[planType] > 1 ? 'First delivery day' : 'Delivery day'} note="Open days only: Sundays and kitchen closures are left out.">
                  <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                    {openDays.slice(0, 18).map((d) => (
                      <DayChip key={d} selected={start === d} onClick={() => { setStart(d); setSkipped([]); setSkipWarn(false); }}
                        top={d === openDays[0] ? 'Earliest' : undefined} main={dayName(d)} sub={dayDate(d)} />
                    ))}
                  </div>
                </Section>
                {canSkip && (
                  <Section title="Their days" note={`Tap a day to skip it. They pay only for the days kept (at least ${minDays[planType]} of ${planDays[planType]}).`}
                    right={<span className="text-xs font-bold text-gray-700 whitespace-nowrap">{kept.length} days</span>}>
                    <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                      {runDays.map((d) => {
                        const off = skipped.includes(d);
                        return <DayChip key={d} selected={!off} crossed={off} onClick={() => toggleSkip(d)} main={dayName(d)} sub={off ? 'Skipped' : dayDate(d)} />;
                      })}
                    </div>
                    {skipWarn && <p role="alert" className="text-xs font-semibold text-rose-700">A {planType} plan needs at least {minDays[planType]} days.</p>}
                  </Section>
                )}
              </>
            )}
          </>
        )}

        {step === 3 && (
          <Section title="Complete the meal" note={`Optional. How many with the box each delivery day${planType === 'weekly' || planType === 'monthly' ? ', charged for every day' : ''}.`}
            right={(
              <div className="flex rounded-full bg-gray-100 p-0.5 text-[11px] font-bold shrink-0">
                {(['side', 'drink'] as const).map((t) => (
                  <button key={t} type="button" onClick={() => setTab(t)} className={cn('px-3 py-1 rounded-full', tab === t ? 'bg-ink text-white' : 'text-gray-600')}>
                    {t === 'side' ? 'Protein sides' : 'Juices'}
                  </button>
                ))}
              </div>
            )}>
            {addons.length === 0 ? <p className="text-sm text-gray-500">No sides or juices on sale right now.</p> : (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {shown.map((a) => {
                  const n = qty[a.id] ?? 0;
                  return (
                    <div key={a.id} className={cn('rounded-xl border overflow-hidden flex flex-col', n ? 'border-ink ring-1 ring-ink' : 'border-gray-200')}>
                      <div className="h-24 bg-gray-100">{a.image && <img src={a.image} alt="" loading="lazy" className="w-full h-full object-cover" />}</div>
                      <div className="p-2 flex-1 flex flex-col">
                        <p className="text-xs font-bold text-gray-900 leading-tight line-clamp-2">{a.name}</p>
                        <p className="text-[10px] text-gray-500 mt-0.5 line-clamp-1">{a.note}</p>
                        <div className="mt-auto pt-1.5 flex items-center justify-between">
                          <span className="text-xs font-black">{inr(a.price)}</span>
                          <span className="flex items-center gap-1">
                            {n > 0 && (
                              <button type="button" aria-label={`One less ${a.name}`} onClick={() => setQty({ ...qty, [a.id]: n - 1 })} className="w-6 h-6 rounded-md border border-gray-300 flex items-center justify-center"><Minus className="w-3 h-3" /></button>
                            )}
                            {n > 0 && <span className="w-4 text-center text-xs font-black">{n}</span>}
                            <button type="button" aria-label={`Add ${a.name}`} disabled={n >= maxAddonQty} onClick={() => setQty({ ...qty, [a.id]: n + 1 })}
                              className={cn('h-6 rounded-md flex items-center justify-center text-[11px] font-black disabled:opacity-40', n ? 'w-6 bg-ink text-white' : 'px-2 border border-ink text-ink')}>
                              {n ? <Plus className="w-3 h-3" /> : 'ADD'}
                            </button>
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Section>
        )}

        {step === 4 && (
          <>
            <Section title="Customer">
              <div className="grid sm:grid-cols-2 gap-3">
                <Field label="Name"><Input value={c.name} onChange={set('name')} maxLength={80} /></Field>
                <Field label="WhatsApp number" hint="10 digits. An existing customer with this number is reused.">
                  <Input value={c.phone} onChange={set('phone')} inputMode="numeric" maxLength={10} placeholder="98XXXXXXXX" />
                </Field>
                <Field label="Gmail (optional)" hint="Lets them sign in with Google later."><Input type="email" value={c.email} onChange={set('email')} maxLength={120} /></Field>
                <Field label="Alternate number (optional)"><Input value={c.alt_phone} onChange={set('alt_phone')} inputMode="numeric" maxLength={10} /></Field>
                {c.alt_phone && <Field label="Whose number?"><Input value={c.alt_label} onChange={set('alt_label')} maxLength={40} placeholder="e.g. wife, office" /></Field>}
              </div>
            </Section>
            <Section title="Delivery address">
              {customer && customer.addresses.length > 0 && (
                <div className="space-y-2">
                  {customer.addresses.map((a) => (
                    <OptionCard key={a.id} selected={c.address_id === a.id} onClick={() => setC({ ...c, address_id: a.id })} title={a.label} note="Saved address (keeps its own delivery number)" />
                  ))}
                  <OptionCard selected={newAddress} onClick={() => setC({ ...c, address_id: '' })} title="New address" />
                </div>
              )}
              {newAddress && (
                <div className="grid sm:grid-cols-2 gap-3">
                  <Field label="Flat / house no."><Input value={c.flat} onChange={set('flat')} maxLength={120} /></Field>
                  <Field label="Street"><Input value={c.street} onChange={set('street')} maxLength={160} /></Field>
                  <Field label="Area"><Input value={c.area} onChange={set('area')} maxLength={80} /></Field>
                  <Field label="Pincode" hint="Must be an active delivery zone."><Input value={c.pincode} onChange={set('pincode')} inputMode="numeric" maxLength={6} /></Field>
                  <Field label="Landmark (optional)"><Input value={c.landmark} onChange={set('landmark')} maxLength={120} /></Field>
                  <Field label="Delivery number (optional)" hint="Blank = their WhatsApp number."><Input value={c.delivery_phone} onChange={set('delivery_phone')} inputMode="numeric" maxLength={10} /></Field>
                </div>
              )}
            </Section>
          </>
        )}

        {step === 5 && (
          <>
            <Section title="Order summary" note={`${PLANS.find((p) => p.key === plan)?.title}${isInstant ? ` · ${type}` : ''} · ${diet === 'veg' ? 'Veg' : 'Non-veg'} · ${box === 'lite' ? 'Lite box' : box === 'custom' ? 'Custom bowl' : 'Full box'} · ${isInstant ? `today ${today}` : meals === 'both' ? 'lunch + dinner' : meals}`}>
              {!preview ? <p className="text-sm text-gray-500">Working out the price…</p> : !preview.ok ? (
                <p className="text-sm text-rose-700 bg-rose-50 rounded-lg px-3 py-2">{preview.error}</p>
              ) : (
                <dl className="text-sm space-y-1">
                  {preview.lines.map((l, i) => (
                    <div key={i} className="flex justify-between gap-3"><dt className="text-gray-700">{l.name}</dt><dd>{inr(l.total)}</dd></div>
                  ))}
                  {preview.discount > 0 && <div className="flex justify-between text-emerald-700"><dt>Discount</dt><dd>− {inr(preview.discount)}</dd></div>}
                  <div className="flex justify-between text-gray-600"><dt>Delivery</dt><dd>{preview.deliveryFee ? inr(preview.deliveryFee) : 'Free'}</dd></div>
                  <div className="flex justify-between border-t border-gray-100 pt-2 font-black text-base"><dt>Total</dt><dd>{inr(preview.total)}</dd></div>
                  <p className="text-xs text-gray-500 pt-1">
                    {preview.dates.length === 1 ? 'Delivery on ' : `${preview.dates.length} delivery days from `}{preview.dates[0]}{isInstant ? ' (moved to today once paid)' : ''}
                  </p>
                </dl>
              )}
            </Section>

            {planType === 'trial' && canExtraTrial && (
              <Section title="Extra trial" note="Only for a real exception, e.g. a different person in the same family, or our mistake.">
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={extraTrial} onChange={(e) => setExtraTrial(e.target.checked)} /> Allow an extra trial</label>
                {extraTrial && <Input value={extraReason} onChange={(e) => setExtraReason(e.target.value)} maxLength={200} placeholder="Reason (saved with the order)" />}
              </Section>
            )}

            <Section title="Payment">
              <div className="space-y-2">
                {PAYMENTS.map((p) => (
                  <OptionCard key={p.value} selected={payment === p.value} disabled={isInstant && p.value === 'unpaid'} onClick={() => setPayment(p.value)} title={p.title} note={p.note || undefined} />
                ))}
              </div>
              {(payment === 'upi' || payment === 'bank_transfer') && (
                <Field label={payment === 'upi' ? 'UPI transaction ID' : 'UTR / reference'}
                  hint={payment === 'upi' ? 'GPay: open the payment in their chat or your history and copy the “UPI transaction ID” (12 digits). Check the money arrived first.' : 'From your bank app, after checking the money arrived.'}>
                  <Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={60} />
                </Field>
              )}
            </Section>
          </>
        )}
      </div>

      {/* Bottom bar */}
      <div className="fixed bottom-0 inset-x-0 lg:left-64 z-30 bg-white border-t border-gray-200 px-4 py-3 shadow-[0_-8px_24px_-12px_rgba(0,0,0,0.25)]">
        <div className="max-w-2xl mx-auto flex items-center gap-3">
          {step > 1 && (
            <button type="button" onClick={() => setStep(step - 1)} className="h-11 px-4 rounded-xl border border-gray-300 text-sm font-bold">Back</button>
          )}
          <div className="min-w-0 flex-1">
            <p className="font-heading font-black text-ink leading-none">
              {step === 5 && preview?.ok ? inr(preview.total) : plan ? PLANS.find((p) => p.key === plan)?.title : 'New order'}
            </p>
            <p className="text-[11px] text-gray-500 mt-1 truncate">
              {blocked || (addonCount ? `${addonCount} side${addonCount > 1 ? 's' : ''} / juice${addonCount > 1 ? 's' : ''} a day` : STEPS[step - 1])}
            </p>
          </div>
          {step < 5 ? (
            <button type="button" disabled={!!blocked} onClick={() => setStep(step + 1)}
              className="h-11 px-6 rounded-xl bg-ink text-white text-sm font-black disabled:opacity-50">
              {step === 3 && !addonCount ? 'Skip' : 'Next'}
            </button>
          ) : (
            <SubmitButton pendingText="Creating…" className="h-11 px-6 text-sm">Create order</SubmitButton>
          )}
        </div>
      </div>
    </ActionForm>
  );
}

