'use server';

import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseServer } from '@/lib/supabase/server';
import { getSupabaseService } from '@/lib/supabase/admin';
import { cleanText } from '@/lib/security/request';
import { fail, ok, staffAction, type ActionResult } from '@/lib/admin/actions';
import { uploadImage } from '@/lib/admin/upload';

/**
 * Admin › Custom box (migration 0060). Items and the daily list go through
 * the staff session (RLS: menu.write). Costs live in the private `stock`
 * schema, so they are written with the service client, but only inside
 * staffAction('menu.write'), which checks the permission first.
 */

const TAGS = ['custom-box'];
// New tables aren't in types/database.ts yet.
const db = async () => (await getSupabaseServer()) as unknown as SupabaseClient;
const costs = () => (getSupabaseService() as unknown as SupabaseClient).schema('stock').from('custom_box_item_costs');

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
const money = z.coerce.number().min(0).max(5000);
const macro = z.coerce.number().min(0).max(3000);
const blankToUndef = (v: unknown) => (v === '' || v === null ? undefined : v);

const itemFields = z.object({
  name: z.string().trim().min(1).max(120),
  rate: money,
  cost_rate: z.preprocess(blankToUndef, money.optional()),
  min_qty: int(0, 1000), step_qty: int(1, 1000), max_qty: int(0, 1000), default_qty: int(0, 1000),
  calories: macro, protein: macro, carbs: macro, fat: macro,
  sort_order: int(0, 999),
}).refine((v) => v.min_qty <= v.default_qty && v.default_qty <= v.max_qty, 'Need min ≤ default ≤ max.')
  .refine((v) => (v.default_qty - v.min_qty) % v.step_qty === 0 && (v.max_qty - v.min_qty) % v.step_qty === 0,
    'Default and max must be min plus whole steps.');

function readItem(fd: FormData) {
  const parsed = itemFields.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { error: parsed.error.issues.map((i) => i.message === 'Required' ? i.path.join('.') : i.message).join(', ') };
  const { cost_rate, ...v } = parsed.data;
  return {
    cost_rate,
    row: {
      ...v,
      name: cleanText(v.name, 120),
      description: cleanText(fd.get('description'), 300) || null,
      every_day: fd.get('every_day') === 'on',
      is_active: fd.get('is_active') === 'on',
    },
  };
}

async function saveCost(itemId: string, cost: number | undefined, by: string) {
  if (cost === undefined) return;
  const { error } = await costs().upsert({ item_id: itemId, cost_rate: cost, updated_by: by });
  if (error) throw error;
}

async function maybeImage(supabase: SupabaseClient, fd: FormData, id: string) {
  const file = fd.get('image');
  return file instanceof File && file.size > 0 ? uploadImage(supabase, 'menu-images', file, `custom-box/${id}`) : undefined;
}

export async function saveItem(_p: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const id = z.string().uuid().safeParse(fd.get('id'));
  if (!id.success) return fail('Item not found.');
  const v = readItem(fd);
  if ('error' in v) return fail(`Check the values: ${v.error}`);

  return staffAction('menu.write', async (staff) => {
    const supabase = await db();
    const image_url = await maybeImage(supabase, fd, id.data);
    const { error } = await supabase.from('custom_box_items')
      .update({ ...v.row, ...(image_url ? { image_url } : {}) }).eq('id', id.data);
    if (error) throw error;
    await saveCost(id.data, v.cost_rate, staff.profile.id);
    return ok(`${v.row.name} saved.`);
  }, { tags: TAGS });
}

export async function createItem(_p: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const kind = z.object({
    component: z.enum(['protein', 'salad', 'carb', 'side']),
    diet: z.enum(['veg', 'non_veg', 'any']),
    unit: z.enum(['g', 'piece']),
  }).safeParse(Object.fromEntries(fd));
  if (!kind.success) return fail('Pick the part, diet and unit.');
  const v = readItem(fd);
  if ('error' in v) return fail(`Check the values: ${v.error}`);

  return staffAction('menu.write', async (staff) => {
    const supabase = await db();
    const { data, error } = await supabase.from('custom_box_items')
      .insert({ ...kind.data, ...v.row }).select('id').single();
    if (error) throw error;
    const image_url = await maybeImage(supabase, fd, data.id);
    if (image_url) {
      const { error: imgErr } = await supabase.from('custom_box_items').update({ image_url }).eq('id', data.id);
      if (imgErr) throw imgErr;
    }
    await saveCost(data.id, v.cost_rate, staff.profile.id);
    return ok(`${v.row.name} added.${v.row.every_day ? '' : ' Tick it on a day to put it on sale.'}`);
  }, { tags: TAGS });
}

/**
 * Saves the whole list for one date + slot in one go. Per item the form sends
 * on_<id> (ticked), cap_<id>, sold_<id>. Every-day items only need a row when
 * they have a cap or are sold out.
 */
export async function saveDay(_p: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const head = z.object({ day: isoDate, slot: z.enum(['lunch', 'dinner']) }).safeParse(Object.fromEntries(fd));
  const ids = z.array(z.string().uuid()).safeParse(fd.getAll('item'));
  if (!head.success || !ids.success) return fail('Pick a date and slot.');
  const { day, slot } = head.data;

  const rows: { day: string; slot: string; item_id: string; cap: number | null; sold_out: boolean; updated_by?: string }[] = [];
  for (const id of ids.data) {
    const capRaw = String(fd.get(`cap_${id}`) ?? '').trim();
    const cap = capRaw === '' ? null : Number(capRaw);
    if (cap !== null && (!Number.isInteger(cap) || cap < 0 || cap > 500)) return fail('Limit must be a whole number from 0 to 500, or blank.');
    const sold = fd.get(`sold_${id}`) === 'on';
    const keep = fd.get(`on_${id}`) === 'on' || (fd.get(`every_${id}`) === '1' && (cap !== null || sold));
    if (keep) rows.push({ day, slot, item_id: id, cap, sold_out: sold });
  }

  return staffAction('menu.write', async (staff) => {
    const supabase = await db();
    const keepIds = rows.map((r) => r.item_id);
    let del = supabase.from('custom_box_daily').delete().eq('day', day).eq('slot', slot).in('item_id', ids.data);
    if (keepIds.length) del = del.not('item_id', 'in', `(${keepIds.join(',')})`);
    const { error: delErr } = await del;
    if (delErr) throw delErr;
    if (rows.length) {
      const { error } = await supabase.from('custom_box_daily')
        .upsert(rows.map((r) => ({ ...r, updated_by: staff.profile.id })), { onConflict: 'kitchen_id,day,slot,item_id' });
      if (error) throw error;
    }
    return ok(`Saved the ${slot} list for ${day}.`);
  }, { tags: TAGS });
}

/** Copies the ticks (and limits) from the last earlier date that has a list for this slot. Sold out is not copied. */
export async function copyPreviousDay(_p: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const head = z.object({ day: isoDate, slot: z.enum(['lunch', 'dinner']) }).safeParse(Object.fromEntries(fd));
  if (!head.success) return fail('Pick a date and slot.');
  const { day, slot } = head.data;

  return staffAction('menu.write', async (staff) => {
    const supabase = await db();
    const { data: last, error } = await supabase.from('custom_box_daily').select('day')
      .eq('slot', slot).lt('day', day).order('day', { ascending: false }).limit(1).maybeSingle();
    if (error) throw error;
    if (!last) return fail(`No earlier ${slot} list to copy.`);
    const { data: src, error: srcErr } = await supabase.from('custom_box_daily')
      .select('item_id, cap').eq('slot', slot).eq('day', last.day).eq('sold_out', false);
    if (srcErr) throw srcErr;
    if (!src?.length) return fail(`The ${slot} list for ${last.day} has nothing to copy.`);
    const { error: upErr } = await supabase.from('custom_box_daily').upsert(
      src.map((r) => ({ day, slot, item_id: r.item_id, cap: r.cap, sold_out: false, updated_by: staff.profile.id })),
      { onConflict: 'kitchen_id,day,slot,item_id' });
    if (upErr) throw upErr;
    return ok(`Copied ${src.length} item${src.length === 1 ? '' : 's'} from ${last.day}. Check and save.`);
  }, { tags: TAGS });
}
