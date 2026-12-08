'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Minus, Plus } from 'lucide-react';
import { getMonthlyOperatingDays, getNextBookableDays, getNextWeekOperatingDays } from '@/lib/menu-engine';
import { useAppStore } from '@/store/useAppStore';
import { SLOT_TIME } from '@/lib/meal-display';
import { DietMark } from '@/components/trial/DietMark';
import { DayChip, FlowBar, FlowShell, OptionCard, Section } from '@/components/flow/FlowUI';
import { getCustomBoxData, type CustomBoxData } from '@/lib/checkout/custom-actions';
import {
  boxPrice, defaultBowl, describeBowl, lineAmount, quoteBowl,
  type CustomComponent, type CustomDiet, type CustomItem, type CustomPlan,
} from '@/lib/custom-box';
import { cn } from '@/lib/utils';

type Slot = 'lunch' | 'dinner';
type Pick = { itemId: string; qty: number };
const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`;
const PARTS: { key: CustomComponent; title: string; note: string }[] = [
  { key: 'protein', title: '1. Protein', note: 'Fresh from today\'s kitchen.' },
  { key: 'salad', title: '2. Salad', note: 'Fixed 100 g, the most our box compartment holds.' },
  { key: 'carb', title: '3. Rice or millet', note: 'Pick one.' },
  { key: 'side', title: '4. Eggs or curd', note: 'Optional. Take it down to 0 to skip it.' },
];
const unitText = (i: CustomItem, q: number) => (i.unit === 'g' ? `${q} g` : q === 0 ? 'None' : `${q}`);
const rateText = (i: CustomItem) => (i.unit === 'g' ? `${inr(i.rate)} per 100 g` : `${inr(i.rate)} each`);

/**
 * Build your bowl: diet, how often, when, then one pick per part with the
 * grams you want. The price shown is a preview from the same rules as the
 * server (lib/custom-box.ts); checkout re-prices everything from the database.
 */
export function BowlBuilder() {
  const router = useRouter();
  const setCartPlan = useAppStore((s) => s.setCartPlan);
  const profileDiet = useAppStore((s) => s.user.dietType);

  const [diet, setDiet] = useState<CustomDiet>('non_veg');
  const [plan, setPlan] = useState<CustomPlan>('single');
  const [slot, setSlot] = useState<Slot>('lunch');
  const [singleDate, setSingleDate] = useState('');
  useEffect(() => { if (profileDiet === 'veg') setDiet('veg'); }, [profileDiet]);

  // Days: a single box is tomorrow or later (bowls are made to order); plans run the usual 6 / 26 days.
  const singleDays = useMemo(() => getNextBookableDays(3), []);
  const week = useMemo(() => getNextWeekOperatingDays(), []);
  const month = useMemo(() => getMonthlyOperatingDays(), []);
  useEffect(() => { if (!singleDate) setSingleDate(singleDays[0]?.dateStr ?? ''); }, [singleDate, singleDays]);
  const days = plan === 'single' ? singleDays.filter((d) => d.dateStr === singleDate) : plan === 'weekly' ? week : month;
  const firstDate = days[0]?.dateStr ?? '';

  // This day's list (single) or every active item (plans).
  const [data, setData] = useState<CustomBoxData | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    if (!firstDate) return;
    let cancelled = false;
    setState('loading');
    getCustomBoxData({ plan, date: firstDate, slot })
      .then((d) => { if (cancelled) return; setData(d); setState(d ? 'ready' : 'error'); })
      .catch(() => { if (!cancelled) setState('error'); });
    return () => { cancelled = true; };
  }, [plan, firstDate, slot]);

  const items = useMemo(
    () => (data?.items ?? []).filter((i) => i.diet === 'any' || i.diet === diet),
    [data, diet],
  );
  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);

  // One pick per part. Keep what the customer chose while it is still on offer; fill the rest with the standard bowl.
  const [picks, setPicks] = useState<Partial<Record<CustomComponent, Pick>>>({});
  useEffect(() => {
    const base: Partial<Record<CustomComponent, Pick>> = {};
    for (const l of defaultBowl(items, diet).lines) base[itemById.get(l.itemId)!.component] = l;
    setPicks((prev) => {
      const next = { ...base };
      for (const c of PARTS.map((p) => p.key)) {
        const p = prev[c];
        if (p && itemById.has(p.itemId)) next[c] = p;
      }
      return next;
    });
  }, [items, itemById, diet]);

  const choose = (it: CustomItem) => setPicks((p) => ({ ...p, [it.component]: { itemId: it.id, qty: it.default_qty } }));
  const bump = (it: CustomItem, dir: 1 | -1) => setPicks((p) => {
    const cur = p[it.component];
    if (!cur) return p;
    const qty = Math.min(it.max_qty, Math.max(it.min_qty, cur.qty + dir * it.step_qty));
    return { ...p, [it.component]: { ...cur, qty } };
  });

  const bowl = useMemo(() => ({ diet, lines: Object.values(picks).filter((x): x is Pick => !!x) }), [diet, picks]);
  const quote = useMemo(() => (items.length ? quoteBowl(bowl, items) : null), [bowl, items]);
  const settings = { weekly_off_pct: data?.weeklyOffPct ?? 5, monthly_off_pct: data?.monthlyOffPct ?? 10 };
  const perBox = quote?.ok ? boxPrice(quote.total, plan, settings) : 0;
  const total = perBox * days.length;
  const singlePrice = quote?.ok ? quote.total : 0;
  const saving = plan === 'single' ? 0 : (singlePrice - perBox) * days.length;

  const missing = quote && !quote.ok ? quote.error : null;
  const canOrder = !!quote?.ok && days.length > 0 && data?.enabled === true;
  const dietLabel = diet === 'veg' ? 'Veg' : 'Non-veg';

  const goToCheckout = () => {
    if (!quote?.ok) return;
    setCartPlan({
      type: plan,
      title: `Custom bowl · ${dietLabel}${plan === 'single' ? '' : plan === 'weekly' ? ' · weekly' : ' · monthly'}`,
      mealsPerDay: 1,
      boxSize: 'custom',
      slot,
      days: days.map((d) => ({ date: d.dateStr, diet })),
      preferences: { isEggFree: false, skipLegume: false },
      estimate: total,
      bowl,
      bowlSummary: describeBowl(quote.lines),
    });
    router.push('/checkout');
  };

  const planNote = plan === 'single' ? 'One bowl, one day.' : plan === 'weekly' ? `Same bowl ${week.length} days (Mon to Sat), ${settings.weekly_off_pct}% off.` : `Same bowl ${month.length} days, ${settings.monthly_off_pct}% off.`;

  return (
    <FlowShell
      flow="Custom box" step={1} steps={1}
      title="Build your bowl"
      subtitle="Pick what goes in and how much. The price follows your grams."
      bar={
        <FlowBar
          price={canOrder ? inr(total) : '–'}
          note={canOrder && quote?.ok
            ? `${days.length} ${days.length === 1 ? 'bowl' : 'bowls'} · ${quote.macros.protein} g protein · ${quote.macros.calories} kcal each`
            : data && !data.enabled ? 'Opening soon' : missing ?? undefined}
          cta="Continue to checkout" onClick={goToCheckout} disabled={!canOrder}
        />
      }
    >
      {data && !data.enabled && (
        <div className="rounded-2xl border border-orange-200 bg-orange-50 p-3 text-xs text-gray-800">
          The Custom box opens soon. Meanwhile, try our <Link href="/single" className="font-bold text-accent">single box</Link> or the <Link href="/weekly" className="font-bold text-accent">weekly plan</Link>.
        </div>
      )}

      <Section title="Your diet">
        <div className="grid gap-2" role="radiogroup" aria-label="Diet">
          {(['non_veg', 'veg'] as const).map((k) => (
            <OptionCard key={k} selected={diet === k} onClick={() => setDiet(k)}
              lead={<DietMark kind={k === 'veg' ? 'veg' : 'non-veg'} />} title={k === 'veg' ? 'Veg' : 'Non-veg'}
              note={k === 'veg' ? 'Paneer or soya, with curd' : 'Chicken, with eggs'} />
          ))}
        </div>
      </Section>

      <Section title="How often" note={planNote}>
        <div className="grid gap-2" role="radiogroup" aria-label="How often">
          {([['single', 'Single bowl', 'Any day, as often as you like'], ['weekly', 'Weekly', `${settings.weekly_off_pct}% off every bowl`], ['monthly', 'Monthly', `${settings.monthly_off_pct}% off every bowl`]] as const).map(([k, t, n]) => (
            <OptionCard key={k} selected={plan === k} onClick={() => setPlan(k)} title={t} note={n}
              right={quote?.ok ? <span className="font-heading font-black text-sm text-gray-900">{inr(boxPrice(quote.total, k, settings))}<span className="block text-[11px] font-normal text-gray-500">a bowl</span></span> : undefined} />
          ))}
        </div>
      </Section>

      <Section title={plan === 'single' ? 'Day and time' : 'Delivery time'}
        note={plan === 'single' ? 'Bowls are made to order, so the earliest day is the next kitchen day. Sundays closed.' : `Starts ${days[0]?.dayOfWeek ?? ''} ${days[0]?.formatted ?? ''}. Sundays closed.`}>
        {plan === 'single' && (
          <div className="grid grid-cols-3 gap-2">
            {singleDays.map((d) => (
              <DayChip key={d.dateStr} selected={singleDate === d.dateStr} onClick={() => setSingleDate(d.dateStr)} main={d.dayOfWeek} sub={d.formatted} />
            ))}
          </div>
        )}
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Delivery time">
          {(['lunch', 'dinner'] as const).map((s) => (
            <OptionCard key={s} selected={slot === s} onClick={() => setSlot(s)} title={s === 'lunch' ? 'Lunch' : 'Dinner'} note={SLOT_TIME[s]} />
          ))}
        </div>
      </Section>

      {state === 'loading' && !data && <p className="px-1 text-sm text-gray-500">Loading today&apos;s items…</p>}
      {state === 'error' && <p className="px-1 text-sm text-rose-700">We couldn&apos;t load the items. Please refresh and try again.</p>}

      {state !== 'error' && PARTS.map((part) => {
        const list = items.filter((i) => i.component === part.key);
        const pick = picks[part.key];
        if (!list.length) {
          if (!data) return null;
          // A part with nothing on offer: say so (a side is optional, so no alarm).
          return part.key === 'side' ? null : (
            <Section key={part.key} title={part.title}>
              <p className="text-xs text-gray-600">Nothing is available for this day yet. Try another day or time.</p>
            </Section>
          );
        }
        return (
          <Section key={part.key} title={part.title} note={part.note}>
            <div className="grid gap-2" role="radiogroup" aria-label={part.title}>
              {list.map((it) => {
                const selected = pick?.itemId === it.id;
                const qty = selected ? pick!.qty : it.default_qty;
                const adjustable = it.max_qty > it.min_qty;
                return (
                  <div key={it.id} className={cn('rounded-xl border transition-colors', selected ? 'border-ink ring-1 ring-ink bg-paper' : 'border-gray-200 bg-white')}>
                    <button type="button" role="radio" aria-checked={selected} onClick={() => choose(it)} className="w-full flex items-center gap-3 px-3 py-2.5 text-left tap-active">
                      {it.image_url
                        // eslint-disable-next-line @next/next/no-img-element
                        ? <img src={it.image_url} alt="" loading="lazy" className="w-12 h-12 rounded-lg object-cover bg-gray-100 shrink-0" />
                        : <span className="w-12 h-12 rounded-lg bg-gray-100 shrink-0" />}
                      <span className="flex-1 min-w-0">
                        <span className="block font-heading font-bold text-sm text-gray-900">{it.name}</span>
                        <span className="block text-xs text-gray-500">
                          {rateText(it)} · {Math.round(it.protein)} g protein{it.unit === 'g' ? ' per 100 g' : ''}
                        </span>
                      </span>
                    </button>
                    {selected && adjustable && (
                      <div className="flex items-center justify-between gap-3 border-t border-gray-200 px-3 py-2">
                        <span className="text-xs text-gray-600">{it.unit === 'g' ? 'How much' : 'How many'}</span>
                        <span className="flex items-center gap-3">
                          <button type="button" onClick={() => bump(it, -1)} disabled={qty <= it.min_qty} aria-label={`Less ${it.name}`}
                            className="w-8 h-8 rounded-full border border-gray-300 bg-white flex items-center justify-center disabled:opacity-30"><Minus className="w-4 h-4" /></button>
                          <span className="min-w-14 text-center font-heading font-black text-sm tabular-nums">{unitText(it, qty)}</span>
                          <button type="button" onClick={() => bump(it, 1)} disabled={qty >= it.max_qty} aria-label={`More ${it.name}`}
                            className="w-8 h-8 rounded-full border border-gray-300 bg-white flex items-center justify-center disabled:opacity-30"><Plus className="w-4 h-4" /></button>
                        </span>
                        <span className="w-12 text-right text-xs font-bold text-gray-800">{inr(Math.round(lineAmount(it, qty)))}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </Section>
        );
      })}

      {quote?.ok && (
        <Section title="Your bowl">
          <ul className="space-y-1 text-sm">
            {quote.lines.map((l) => (
              <li key={l.item.id} className="flex justify-between gap-3">
                <span className="text-gray-800">{l.item.unit === 'g' ? `${l.qty} g` : `${l.qty} ×`} {l.item.name}</span>
                <span className="font-semibold tabular-nums">{inr(Math.round(l.amount))}</span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-gray-500">
            {quote.macros.calories} kcal · {quote.macros.protein} g protein · {quote.macros.carbs} g carbs · {quote.macros.fat} g fat
          </p>
          {plan !== 'single' && (
            <p className="text-xs text-gray-700">
              {inr(singlePrice)} a bowl, {inr(perBox)} on this plan{saving > 0 ? ` · you save ${inr(saving)}` : ''}.
            </p>
          )}
        </Section>
      )}
    </FlowShell>
  );
}
