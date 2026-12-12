import Image from 'next/image';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { requireStaff } from '@/lib/auth/session';
import { getSupabaseServer } from '@/lib/supabase/server';
import { adminHref } from '@/lib/admin/paths';
import { ButtonLink, Card, PageHeader, fmtDate } from '@/components/admin/ui';
import { ActionForm, Checkbox, Field, Input, SubmitButton, Textarea } from '@/components/admin/forms';
import { RecipeEditor } from '@/components/admin/RecipeEditor';
import { toRecipe } from '@/lib/recipes';
import { stockDb } from '@/lib/stock/server';
import { todayIST } from '@/lib/menu/rotation';
import { restoreRecipeVersion, saveDish, saveRecipe, setRecipeVerified } from '../../actions';

export const metadata = { title: 'Edit dish' };

export default async function DishEditPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ created?: string }> }) {
  const staff = await requireStaff('menu.read');
  const { id } = await params;
  const justCreated = (await searchParams).created === '1';
  if (!z.string().uuid().safeParse(id).success) notFound();

  const supabase = await getSupabaseServer();
  const stockNamesP = stockDb().from('ingredients').select('name').eq('is_active', true).order('name');
  const usedIn = `main_id.eq.${id},protein_side_id.eq.${id},salad_id.eq.${id},legume_id.eq.${id},carb_id.eq.${id},fruit_id.eq.${id}`;
  const [{ data: d }, { data: c }, { data: recipeRow }, { data: versions }, { data: rotUse }, { data: ovrUse }, swapRes, { data: allItems }] = await Promise.all([
    supabase.from('menu_items').select('*').eq('id', id).maybeSingle(),
    supabase.from('menu_item_costs').select('*').eq('menu_item_id', id).maybeSingle(),
    supabase.from('dish_recipes').select('*, profiles!dish_recipes_updated_by_fkey(full_name)').eq('menu_item_id', id).maybeSingle(),
    supabase.from('dish_recipe_versions').select('id, created_at, profiles!dish_recipe_versions_edited_by_fkey(full_name)')
      .eq('menu_item_id', id).order('created_at', { ascending: false }).limit(8),
    supabase.from('menu_rotation').select('day_number, diet, slot').or(usedIn).order('day_number'),
    supabase.from('menu_overrides').select('menu_date, diet, slot').or(usedIn).gte('menu_date', todayIST()).order('menu_date').limit(20),
    supabase.from('menu_swaps').select('effective_from, old_item_id, new_item_id').or(`old_item_id.eq.${id},new_item_id.eq.${id}`).order('effective_from'),
    supabase.from('menu_items').select('id, name'),
  ]);
  // Stock item names (migration 0053) as suggestions; missing table → none.
  const { data: stockNames } = await stockNamesP;
  const verifiedAt = (recipeRow as { verified_at?: string | null } | null)?.verified_at ?? null;
  const swapUse = swapRes.error ? [] : swapRes.data ?? [];
  const nameOf = new Map((allItems ?? []).map((i) => [i.id, i.name]));
  if (!d) notFound();
  const canWrite = staff.can('menu.write');
  // Before migration 0038 runs, fall back to the workbook note.
  const recipe = recipeRow ? toRecipe(recipeRow) : { ...toRecipe(null), notes: (d.metadata as { kitchen_notes?: string } | null)?.kitchen_notes ?? null };
  const editedBy = (recipeRow as { profiles?: { full_name?: string | null } | null } | null)?.profiles?.full_name;

  return (
    <>
      <PageHeader title={d.name} description={`${d.code} · ${d.category.replace('_', ' ')}`} actions={<ButtonLink href={adminHref('/menu/dishes')} variant="secondary">← All dishes</ButtonLink>} />
      {justCreated && (
        <p role="status" className="mb-4 text-sm font-semibold rounded-xl px-4 py-3 bg-emerald-50 text-emerald-800">
          Dish added. It is not on any date yet: on the menu calendar, use “Replace a dish from a date” to rotate it in, or “Change a dish for one date” to try it once.
        </p>
      )}
      <div className="grid max-md:grid-cols-[minmax(0,1fr)] lg:grid-cols-3 gap-4">
        <Card title="Details" className="lg:col-span-2">
          <ActionForm action={saveDish} className="space-y-4">
            <input type="hidden" name="id" value={d.id} />
            <fieldset disabled={!canWrite} className="space-y-4">
              <div className="grid sm:grid-cols-2 gap-3">
                <Field label="Name"><Input name="name" defaultValue={d.name} required maxLength={120} /></Field>
                <Field label="Portion description"><Input name="cooked_state" defaultValue={d.cooked_state ?? ''} maxLength={120} /></Field>
              </div>
              <Field label="Customer description"><Textarea name="description" defaultValue={d.description ?? ''} maxLength={600} /></Field>
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-3">
                <Field label="Grams"><Input type="number" name="grams" defaultValue={d.grams} min={1} max={2000} required /></Field>
                <Field label="kcal"><Input type="number" step="0.1" name="calories" defaultValue={Number(d.calories)} min={0} required /></Field>
                <Field label="Protein"><Input type="number" step="0.1" name="protein" defaultValue={Number(d.protein)} min={0} required /></Field>
                <Field label="Carbs"><Input type="number" step="0.1" name="carbs" defaultValue={Number(d.carbs)} min={0} required /></Field>
                <Field label="Fat"><Input type="number" step="0.1" name="fat" defaultValue={Number(d.fat)} min={0} required /></Field>
                <Field label="Fibre"><Input type="number" step="0.1" name="fiber" defaultValue={Number(d.fiber)} min={0} required /></Field>
              </div>
              <Field label="Allergens" hint="Comma separated, e.g. Dairy, Gluten, Peanut">
                <Input name="allergens" defaultValue={d.allergens.join(', ')} maxLength={200} />
              </Field>
              <div className="grid sm:grid-cols-2 gap-3">
                <Field label="Ingredient cost per portion (₹)"><Input type="number" step="0.01" name="cost_per_portion" defaultValue={c ? Number(c.cost_per_portion) : ''} min={0} /></Field>
                <Field label="Gas cost per portion (₹)"><Input type="number" step="0.001" name="gas_cost" defaultValue={c ? Number(c.gas_cost) : ''} min={0} /></Field>
              </div>
              <Field label="Photo" hint="JPG, PNG, WebP or AVIF, up to 5 MB. Replaces the current photo.">
                <Input type="file" name="image" accept="image/jpeg,image/png,image/webp,image/avif" />
              </Field>
              <Checkbox name="is_active" label="Active (used in menus and shown on the website)" defaultChecked={d.is_active} />
            </fieldset>
            {canWrite && <SubmitButton>Save dish</SubmitButton>}
          </ActionForm>
        </Card>
        <div className="space-y-4">
          <Card title="Where it's served">
            {(rotUse?.length ?? 0) === 0
              ? <p className="text-sm text-gray-600">Not in the 30-day menu.</p>
              : <p className="text-sm text-gray-700">30-day menu, {rotUse!.length} meal{rotUse!.length === 1 ? '' : 's'}: {rotUse!.map((r) => `day ${r.day_number} ${r.slot} (${r.diet === 'veg' ? 'veg' : 'non-veg'})`).join(', ')}.</p>}
            {swapUse.map((sw, i) => (
              <p key={i} className="mt-2 text-sm text-sky-800">
                {sw.new_item_id === id
                  ? <>From {fmtDate(sw.effective_from)} it replaces {nameOf.get(sw.old_item_id) ?? 'another dish'}.</>
                  : <>From {fmtDate(sw.effective_from)} it is replaced by {nameOf.get(sw.new_item_id) ?? 'another dish'}.</>}
              </p>
            ))}
            {(ovrUse?.length ?? 0) > 0 && (
              <p className="mt-2 text-sm text-gray-700">Date changes: {ovrUse!.map((o) => `${fmtDate(o.menu_date)} ${o.slot} (${o.diet === 'veg' ? 'veg' : 'non-veg'})`).join(', ')}.</p>
            )}
            <p className="mt-2 text-xs text-gray-500">Edits here change every meal listed. Swap it out of those meals before hiding it, or the website shows a gap there.</p>
            <div className="mt-3"><ButtonLink href={adminHref('/menu')} variant="secondary">Open menu calendar</ButtonLink></div>
          </Card>
          <Card title="Photo">
            {d.image_url
              ? <Image src={d.image_url} alt={d.name} width={400} height={300} className="w-full rounded-xl object-cover" unoptimized={d.image_url.startsWith('/')} />
              : <p className="text-sm text-gray-500">No photo yet.</p>}
          </Card>
          {(versions?.length ?? 0) > 0 && (
            <Card title="Recipe history">
              <ul className="space-y-2 text-xs">
                {versions!.map((v) => (
                  <li key={v.id} className="flex items-center justify-between gap-2">
                    <span className="text-gray-600">
                      Before the edit on {fmtDate(v.created_at, true)}
                      {(v as { profiles?: { full_name?: string | null } | null }).profiles?.full_name && ` by ${(v as { profiles?: { full_name?: string | null } | null }).profiles!.full_name}`}
                    </span>
                    {canWrite && (
                      <ActionForm action={restoreRecipeVersion}>
                        <input type="hidden" name="version_id" value={v.id} />
                        <SubmitButton variant="secondary" pendingText="…" confirm={{ title: 'Restore this version?', message: 'The current recipe is kept in the history.' }}>Restore</SubmitButton>
                      </ActionForm>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>

      <Card
        title="Recipe"
        className="mt-4"
        actions={<><ButtonLink href={adminHref(`/cook-book/${d.id}`)} variant="secondary">Open in cook book</ButtonLink><a href={adminHref(`/cook-book/${d.id}/pdf?view=1`)} target="_blank" rel="noopener" className="inline-flex items-center px-3.5 py-2 rounded-xl text-xs font-bold bg-white border border-gray-200 text-gray-800 hover:bg-gray-50">Preview PDF</a></>}
      >
        {recipeRow?.updated_at && (
          <p className="text-[11px] text-gray-500 mb-4">Last edited {fmtDate(recipeRow.updated_at, true)}{editedBy ? ` by ${editedBy}` : ''}.</p>
        )}
        {recipeRow && (
          <div className={`mb-4 flex items-center justify-between gap-3 flex-wrap rounded-xl px-4 py-3 border ${verifiedAt ? 'bg-emerald-50 border-emerald-200' : 'bg-amber-50 border-amber-200'}`}>
            <p className={`text-sm ${verifiedAt ? 'text-emerald-900' : 'text-amber-900'}`}>
              {verifiedAt
                ? <><b>✓ Checked with mum</b> on {fmtDate(verifiedAt)}. The buy list trusts these quantities.</>
                : <><b>Not checked with mum yet.</b> Weigh it while she cooks, fix the recipe, then tick it.</>}
            </p>
            {canWrite && (
              <ActionForm action={setRecipeVerified}>
                <input type="hidden" name="menu_item_id" value={d.id} />
                <input type="hidden" name="on" value={verifiedAt ? '0' : '1'} />
                <SubmitButton variant="secondary" pendingText="…">{verifiedAt ? 'Undo' : 'Checked with mum ✓'}</SubmitButton>
              </ActionForm>
            )}
          </div>
        )}
        {canWrite ? (
          <RecipeEditor menuItemId={d.id} recipe={recipe} action={saveRecipe} nameSuggestions={(stockNames ?? []).map((s) => s.name as string)} />
        ) : (
          <p className="text-sm text-gray-600">Open the cook book to see the recipe. Only admins can change it.</p>
        )}
      </Card>
    </>
  );
}
