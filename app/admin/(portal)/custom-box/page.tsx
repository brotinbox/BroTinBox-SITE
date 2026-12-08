import Link from 'next/link';
import type { SupabaseClient } from '@supabase/supabase-js';
import { requireStaff } from '@/lib/auth/session';
import { getSupabaseServer } from '@/lib/supabase/server';
import { getSupabaseService } from '@/lib/supabase/admin';
import { getNextOperatingDay } from '@/lib/menu/next-operating-day';
import { adminHref } from '@/lib/admin/paths';
import { Card, PageHeader } from '@/components/admin/ui';
import { ActionForm, Checkbox, Field, Input, Select, SubmitButton, Textarea } from '@/components/admin/forms';
import { DatePicker, isIsoDate } from '@/components/admin/DatePicker';
import {
  availableItems, defaultBowl, describeBowl, quoteBowl, toCustomItem,
  type CustomComponent, type CustomDaily, type CustomDiet, type CustomItem,
} from '@/lib/custom-box';
import { cn } from '@/lib/utils';
import { copyPreviousDay, createItem, saveDay, saveItem } from './actions';

export const metadata = { title: 'Custom box' };

type Slot = 'lunch' | 'dinner';
const PARTS: { key: CustomComponent; label: string }[] = [
  { key: 'protein', label: 'Protein' },
  { key: 'salad', label: 'Salad' },
  { key: 'carb', label: 'Rice & millet' },
  { key: 'side', label: 'Egg & curd' },
];
const dietLabel = { veg: 'Veg', non_veg: 'Non-veg', any: 'Both' } as const;
const per = (i: Pick<CustomItem, 'unit'>) => (i.unit === 'g' ? '100 g' : 'piece');
const qtyText = (i: Pick<CustomItem, 'unit'>, q: number) => (i.unit === 'g' ? `${q} g` : `${q}`);

export default async function CustomBoxPage({ searchParams }: { searchParams: Promise<{ date?: string; slot?: string }> }) {
  const staff = await requireStaff('menu.read');
  const canWrite = staff.can('menu.write');
  const sp = await searchParams;
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const day = isIsoDate(sp.date) ? sp.date : await getNextOperatingDay(today);
  const slot: Slot = sp.slot === 'dinner' ? 'dinner' : 'lunch';

  // New tables aren't in types/database.ts yet. Costs: private stock schema,
  // read with the service client after the menu.read check above.
  const supabase = (await getSupabaseServer()) as unknown as SupabaseClient;
  const [{ data: itemRows, error }, { data: dailyRows }, { data: costRows }, { data: setting }] = await Promise.all([
    supabase.from('custom_box_items').select('*').order('component').order('sort_order').order('name'),
    supabase.from('custom_box_daily').select('item_id, cap, sold_out').eq('day', day).eq('slot', slot),
    (getSupabaseService() as unknown as SupabaseClient).schema('stock').from('custom_box_item_costs').select('item_id, cost_rate'),
    supabase.from('site_settings').select('value').eq('key', 'custom_box').maybeSingle(),
  ]);

  if (error) {
    return (
      <>
        <PageHeader title="Custom box" />
        <p className="text-sm font-semibold text-rose-700">Could not load items: {error.message}. Has migration 0060 been run?</p>
      </>
    );
  }

  const items = (itemRows ?? []).map(toCustomItem);
  const daily = (dailyRows ?? []) as CustomDaily[];
  const dailyById = new Map(daily.map((d) => [d.item_id, d]));
  const cost = new Map((costRows ?? []).map((c) => [c.item_id as string, Number(c.cost_rate)]));
  const enabled = Boolean((setting?.value as { enabled?: boolean } | null)?.enabled);
  const onSale = availableItems(items, daily);
  const href = (s: Slot) => `${adminHref('/custom-box')}?date=${day}&slot=${s}`;
  const dayLabel = new Date(`${day}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });

  return (
    <>
      <PageHeader
        title="Custom box"
        description="Build-your-bowl box. Pick which dishes customers can add each day, and set the price per 100 g or per piece. A bowl is one protein, one salad, one rice or millet, and an optional egg or curd."
      />

      {!enabled && (
        <p className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
          Not on the website yet: customers can&rsquo;t order it until it is switched on after a paid test order.
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-5">
        <Card title={`Dishes for ${dayLabel}`} className="lg:col-span-3" actions={
          <div className="flex flex-wrap items-center gap-2">
            {(['lunch', 'dinner'] as Slot[]).map((s) => (
              <Link key={s} href={href(s)} className={cn('px-3 py-1.5 rounded-xl text-xs font-bold border capitalize',
                s === slot ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50')}>{s}</Link>
            ))}
          </div>
        }>
          <div className="mb-4"><DatePicker action={adminHref('/custom-box')} date={day} extra={{ slot }} /></div>

          <BowlCheck available={onSale} />

          <ActionForm action={saveDay} className="space-y-5">
            <input type="hidden" name="day" value={day} />
            <input type="hidden" name="slot" value={slot} />
            <fieldset disabled={!canWrite} className="space-y-5">
              {PARTS.map((part) => {
                const list = items.filter((i) => i.component === part.key && i.is_active !== false);
                if (!list.length) return null;
                return (
                  <div key={part.key}>
                    <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-gray-500">{part.label}</p>
                    <ul className="divide-y divide-gray-100 rounded-xl border border-gray-100">
                      {list.map((i) => {
                        const d = dailyById.get(i.id);
                        return (
                          <li key={i.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5">
                            <input type="hidden" name="item" value={i.id} />
                            {i.every_day && <input type="hidden" name={`every_${i.id}`} value="1" />}
                            <label className="flex min-w-48 flex-1 items-center gap-2 text-sm text-gray-900">
                              <input type="checkbox" name={`on_${i.id}`} defaultChecked={i.every_day || !!d} disabled={i.every_day}
                                className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary/30" />
                              <span className="font-semibold">{i.name}</span>
                              <span className="text-[11px] text-gray-500">{dietLabel[i.diet]}{i.every_day ? ' · every day' : ''}</span>
                            </label>
                            <label className="flex items-center gap-1.5 text-[11px] text-gray-600">
                              Limit
                              <input type="number" name={`cap_${i.id}`} min={0} max={500} defaultValue={d?.cap ?? ''} placeholder="none"
                                className="w-16 rounded-lg border border-gray-200 px-2 py-1 text-sm" aria-label={`Limit for ${i.name}`} />
                            </label>
                            <label className="flex items-center gap-1.5 text-[11px] font-semibold text-rose-700">
                              <input type="checkbox" name={`sold_${i.id}`} defaultChecked={d?.sold_out ?? false}
                                className="h-4 w-4 rounded border-gray-300 text-rose-600 focus:ring-rose-300" />
                              Sold out
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}
            </fieldset>
            {canWrite && <SubmitButton>Save {slot} list</SubmitButton>}
          </ActionForm>

          {canWrite && (
            <ActionForm action={copyPreviousDay} className="mt-3 border-t border-gray-100 pt-3">
              <input type="hidden" name="day" value={day} />
              <input type="hidden" name="slot" value={slot} />
              <SubmitButton variant="secondary">Copy the last {slot} list</SubmitButton>
            </ActionForm>
          )}
          <p className="mt-3 text-[11px] text-gray-500">
            Tick what mum will cook for this {slot}. &ldquo;Every day&rdquo; items are always on. Limit = most bowls with that item (blank = no limit).
            Sold out hides it at once. Set tomorrow&rsquo;s list before the 9 PM cutoff.
          </p>
        </Card>

        <div className="space-y-4 lg:col-span-2">
          <Card title="Items and prices">
            <div className="space-y-4">
              {PARTS.map((part) => {
                const list = items.filter((i) => i.component === part.key);
                if (!list.length) return null;
                return (
                  <div key={part.key}>
                    <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-gray-500">{part.label}</p>
                    <div className="space-y-1.5">
                      {list.map((i) => <ItemEditor key={i.id} item={i} cost={cost.get(i.id)} canWrite={canWrite} />)}
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>

          {canWrite && (
            <Card title="Add an item">
              <ActionForm action={createItem} resetOnSuccess className="space-y-3">
                <div className="grid grid-cols-3 gap-2">
                  <Field label="Part">
                    <Select name="component" options={PARTS.map((p) => ({ value: p.key, label: p.label }))} />
                  </Field>
                  <Field label="Diet">
                    <Select name="diet" options={[{ value: 'any', label: 'Both' }, { value: 'non_veg', label: 'Non-veg' }, { value: 'veg', label: 'Veg' }]} />
                  </Field>
                  <Field label="Sold by">
                    <Select name="unit" options={[{ value: 'g', label: 'Grams' }, { value: 'piece', label: 'Piece' }]} />
                  </Field>
                </div>
                <ItemFields />
              </ActionForm>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

/** Standard bowl from today's list, so staff see at once if a part is missing. */
function BowlCheck({ available }: { available: CustomItem[] }) {
  return (
    <div className="mb-4 grid gap-2 sm:grid-cols-2">
      {(['non_veg', 'veg'] as CustomDiet[]).map((diet) => {
        const q = quoteBowl(defaultBowl(available, diet), available);
        return (
          <div key={diet} className={cn('rounded-xl border px-3 py-2 text-xs',
            q.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-rose-200 bg-rose-50 text-rose-800')}>
            <p className="font-bold">{diet === 'veg' ? 'Veg' : 'Non-veg'} standard bowl{q.ok ? `: ₹${q.total}` : ''}</p>
            <p className="mt-0.5">{q.ok ? `${describeBowl(q.lines)} · ${q.macros.protein} g protein` : `Can’t be ordered: ${q.error}`}</p>
          </div>
        );
      })}
    </div>
  );
}

function ItemEditor({ item: i, cost, canWrite }: { item: CustomItem; cost?: number; canWrite: boolean }) {
  const margin = cost !== undefined && i.rate > 0 ? Math.round((100 * (i.rate - cost)) / i.rate) : null;
  return (
    <details className="rounded-xl border border-gray-100 open:border-gray-200 open:shadow-sm">
      <summary className="flex cursor-pointer flex-wrap items-baseline justify-between gap-x-3 px-3 py-2 text-sm">
        <span className={cn('font-semibold', i.is_active === false ? 'text-gray-400 line-through' : 'text-gray-900')}>{i.name}</span>
        <span className="text-[11px] text-gray-600">
          ₹{i.rate} / {per(i)}
          {cost !== undefined && <> · cost ₹{cost}</>}
          {margin !== null && <b className={cn('ml-1', margin < 30 ? 'text-rose-700' : 'text-emerald-700')}>{margin}%</b>}
        </span>
      </summary>
      <ActionForm action={saveItem} className="space-y-3 border-t border-gray-100 p-3">
        <input type="hidden" name="id" value={i.id} />
        <p className="text-[11px] text-gray-500">
          {dietLabel[i.diet]} · sold per {per(i)} · {qtyText(i, i.min_qty)} to {qtyText(i, i.max_qty)} in steps of {qtyText(i, i.step_qty)}
        </p>
        <fieldset disabled={!canWrite} className="space-y-3">
          <ItemFields item={i} cost={cost} />
        </fieldset>
      </ActionForm>
    </details>
  );
}

/** Shared by edit and add. Without `item` it is the add form (empty fields, sensible defaults). */
function ItemFields({ item: i, cost }: { item?: CustomItem; cost?: number }) {
  const unit = i ? per(i) : '100 g or piece';
  return (
    <>
      <Field label="Name"><Input name="name" defaultValue={i?.name} maxLength={120} required /></Field>
      <Field label="Description"><Textarea name="description" defaultValue={i?.description ?? ''} maxLength={300} className="min-h-14" /></Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label={`Price ₹ per ${unit}`}><Input type="number" name="rate" min={0} max={5000} step="0.5" defaultValue={i?.rate} required /></Field>
        <Field label={`Our cost ₹ per ${unit}`} hint="Only staff see this.">
          <Input type="number" name="cost_rate" min={0} max={5000} step="0.01" defaultValue={cost ?? ''} />
        </Field>
      </div>
      <div className="grid grid-cols-4 gap-2">
        <Field label="Min"><Input type="number" name="min_qty" min={0} max={1000} defaultValue={i?.min_qty ?? 100} required /></Field>
        <Field label="Step"><Input type="number" name="step_qty" min={1} max={1000} defaultValue={i?.step_qty ?? 50} required /></Field>
        <Field label="Max"><Input type="number" name="max_qty" min={0} max={1000} defaultValue={i?.max_qty ?? 200} required /></Field>
        <Field label="Default"><Input type="number" name="default_qty" min={0} max={1000} defaultValue={i?.default_qty ?? 100} required /></Field>
      </div>
      <div className="grid grid-cols-4 gap-2">
        <Field label="kcal"><Input type="number" name="calories" min={0} step="0.1" defaultValue={i?.calories ?? 0} required /></Field>
        <Field label="Protein"><Input type="number" name="protein" min={0} step="0.1" defaultValue={i?.protein ?? 0} required /></Field>
        <Field label="Carbs"><Input type="number" name="carbs" min={0} step="0.1" defaultValue={i?.carbs ?? 0} required /></Field>
        <Field label="Fat"><Input type="number" name="fat" min={0} step="0.1" defaultValue={i?.fat ?? 0} required /></Field>
      </div>
      <p className="-mt-1 text-[11px] text-gray-500">Nutrition per {unit}. Grams: min, step and max in grams. Piece: a count (min 0 = optional).</p>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Order in list"><Input type="number" name="sort_order" min={0} max={999} defaultValue={i?.sort_order ?? 50} required /></Field>
        <Field label="Photo"><Input type="file" name="image" accept="image/jpeg,image/png,image/webp,image/avif" /></Field>
      </div>
      <div className="flex flex-wrap gap-4">
        <Checkbox name="every_day" label="On sale every day" defaultChecked={i?.every_day ?? false} />
        <Checkbox name="is_active" label="Active" defaultChecked={i?.is_active ?? true} />
      </div>
      <SubmitButton>{i ? 'Save' : 'Add item'}</SubmitButton>
    </>
  );
}
