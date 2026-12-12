import 'server-only';
import { unstable_cache } from 'next/cache';
import { getSupabasePublic } from '@/lib/supabase/server';
import { PRICING } from '@/lib/menu-engine';
import { PLAN_DAYS, dayPrice, perMealAverage } from '@/lib/pricing';
import type { AddonDrink, PlanTier, SideBox } from '@/types';

/**
 * Shared, cached catalog reads for public pages.
 *
 * - Anonymous client (no cookies), so one cached result serves every visitor.
 * - Each dataset has a cache tag; admin actions call revalidateTag(tag) and
 *   the next request rebuilds it (and the CDN copy of pages that used it).
 * - `revalidate` is only a safety net in case a tag is ever missed.
 *
 * Tag map (keep in sync with the admin actions):
 *   menu · plans · addons · zones · faqs · reviews · blog · settings
 */
export const CATALOG_TAGS = ['menu', 'plans', 'addons', 'zones', 'faqs', 'reviews', 'blog', 'settings'] as const;
const HOUR = 3600;

// ---------------------------------------------------------------- menu
export type MenuSnapshot = {
  items: { id: string; code: string; name: string; category: string; grams: number; calories: number; protein: number; carbs: number; fat: number; fiber: number; allergens: string[]; description: string | null; image_url: string | null }[];
  rotation: { day_number: number; diet: string; slot: string; main_id: string; protein_side_id: string; salad_id: string; legume_id: string; carb_id: string; fruit_id?: string | null }[];
  /** Juice of the day by rotation day (0068), and the juices it points at. */
  dayJuices: { day_number: number; juice_id: string }[];
  juices: { id: string; slug: string; name: string; price: number; image_url: string | null; calories: number | null }[];
  overrides: { menu_date: string; diet: string; slot: string; main_id: string | null; protein_side_id: string | null; salad_id: string | null; legume_id: string | null; carb_id: string | null; fruit_id?: string | null }[];
  closures: { closed_date: string; reason: string }[];
  /** Rotation swaps, oldest first (lib/menu/swaps.ts). */
  swaps: { effective_from: string; old_item_id: string; new_item_id: string; diet: string | null; slot: string | null; created_at: string }[];
  version: string;
};

export const getMenuSnapshot = unstable_cache(
  async (): Promise<MenuSnapshot | null> => {
    const db = getSupabasePublic();
    const since = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
    const [items, rotation, overrides, closures, swaps, juices, dayJuices, fruitRot, fruitOvr] = await Promise.all([
      db.from('menu_items').select('id, code, name, category, grams, calories, protein, carbs, fat, fiber, allergens, description, image_url'),
      db.from('menu_rotation').select('day_number, diet, slot, main_id, protein_side_id, salad_id, legume_id, carb_id'),
      db.from('menu_overrides').select('menu_date, diet, slot, main_id, protein_side_id, salad_id, legume_id, carb_id').gte('menu_date', since),
      db.from('kitchen_closures').select('closed_date, reason').gte('closed_date', since),
      db.from('menu_swaps').select('effective_from, old_item_id, new_item_id, diet, slot, created_at')
        .order('effective_from').order('created_at'),
      db.from('addons').select('id, slug, name, price, image_url, calories').eq('type', 'drink').eq('is_active', true).order('sort_order'),
      // Own query: before migration 0068 the column is missing and this just fails alone.
      db.from('menu_rotation').select('day_number, juice_id').not('juice_id', 'is', null),
      // Fruit (0070) in its own queries too: before that migration they fail alone.
      db.from('menu_rotation').select('day_number, diet, slot, fruit_id'),
      db.from('menu_overrides').select('menu_date, diet, slot, fruit_id').gte('menu_date', since),
    ]);
    const fruitR = new Map((fruitRot.error ? [] : fruitRot.data ?? []).map((r) => [`${r.day_number}|${r.diet}|${r.slot}`, r.fruit_id]));
    const fruitO = new Map((fruitOvr.error ? [] : fruitOvr.data ?? []).map((o) => [`${o.menu_date}|${o.diet}|${o.slot}`, o.fruit_id]));
    if (items.error || rotation.error || !items.data?.length || !rotation.data?.length) return null;
    return {
      items: items.data.map((i) => ({ ...i, calories: Number(i.calories), protein: Number(i.protein), carbs: Number(i.carbs), fat: Number(i.fat), fiber: Number(i.fiber) })),
      rotation: rotation.data.map((r) => ({ ...r, fruit_id: fruitR.get(`${r.day_number}|${r.diet}|${r.slot}`) ?? null })),
      dayJuices: dayJuices.error ? [] : [...new Map((dayJuices.data ?? []).map((r) => [r.day_number, { day_number: r.day_number, juice_id: r.juice_id! }])).values()],
      juices: (juices.data ?? []).map((j) => ({ ...j, price: Number(j.price), calories: j.calories === null ? null : Number(j.calories) })),
      overrides: (overrides.data ?? []).map((o) => ({ ...o, fruit_id: fruitO.get(`${o.menu_date}|${o.diet}|${o.slot}`) ?? null })),
      closures: closures.data ?? [],
      // Before migration 0048 runs the table is missing: treat as no swaps.
      swaps: swaps.error ? [] : swaps.data ?? [],
      version: new Date().toISOString(),
    };
  },
  ['catalog-menu'],
  { tags: ['menu'], revalidate: HOUR }
);

// ---------------------------------------------------------------- prices
export type PricingMatrix = typeof PRICING;

export const getPricingMatrix = unstable_cache(
  async (): Promise<PricingMatrix> => {
    const { data } = await getSupabasePublic()
      .from('pricing_rules')
      .select('plan_type, diet, box_size, price_per_meal, second_meal_discount, effective_from')
      .lte('effective_from', new Date().toISOString())
      .order('effective_from', { ascending: false });
    const m: PricingMatrix = JSON.parse(JSON.stringify(PRICING));
    const seen = new Set<string>();
    const lite: Record<string, Record<string, number>> = {};
    let liteDiscount = m.secondMealDiscount;
    for (const r of data ?? []) {
      const key = `${r.plan_type}|${r.diet}|${r.box_size}`;
      if (seen.has(key) || !(r.plan_type in m)) continue;
      seen.add(key);
      const diet = r.diet === 'veg' ? 'veg' : 'non-veg';
      if (r.box_size === 'lite') {
        (lite[r.plan_type] ??= {})[diet] = Number(r.price_per_meal);
        liteDiscount = Number(r.second_meal_discount);
        continue;
      }
      m[r.plan_type as 'trial' | 'single' | 'weekly' | 'monthly'][diet] = Number(r.price_per_meal);
      m.secondMealDiscount = Number(r.second_meal_discount);
    }
    // Lite is offered only when every plan type and diet has a live Lite price.
    const complete = (['trial', 'weekly', 'monthly'] as const).every((t) => lite[t]?.veg && lite[t]?.['non-veg']);
    m.lite = complete
      ? { trial: lite.trial as never, ...(lite.single?.veg && lite.single['non-veg'] && { single: lite.single as never }), weekly: lite.weekly as never, monthly: lite.monthly as never, secondMealDiscount: liteDiscount }
      : null;
    return m;
  },
  ['catalog-pricing'],
  { tags: ['plans'], revalidate: HOUR }
);

// ---------------------------------------------------------------- trial offer
/** Limited-time trial price (site_settings.trial_offer). The offer price itself lives in pricing_rules. */
export type TrialOffer = { label: string; regular: PricingMatrix['trial']; endsAt: number };

export const getTrialOffer = unstable_cache(
  async (): Promise<TrialOffer | null> => {
    const { data } = await getSupabasePublic().from('site_settings').select('value').eq('key', 'trial_offer').maybeSingle();
    const v = data?.value as { label?: string; regular?: { non_veg?: number; veg?: number }; ends_at?: string } | null;
    const endsAt = Date.parse(v?.ends_at ?? '');
    if (!v?.regular?.non_veg || !v.regular.veg || !(endsAt > Date.now())) return null;
    return { label: v.label || 'Limited offer', regular: { 'non-veg': v.regular.non_veg, veg: v.regular.veg }, endsAt };
  },
  ['catalog-trial-offer'],
  { tags: ['settings'], revalidate: HOUR }
);

// ---------------------------------------------------------------- plans (home teaser)
export const getPlanTiers = unstable_cache(
  async (): Promise<PlanTier[]> => {
    const [{ data: plans }, pricing, menu, offer] = await Promise.all([
      getSupabasePublic().from('plans').select('*').eq('is_active', true).in('type', ['weekly', 'monthly']).order('sort_order'),
      getPricingMatrix(),
      getMenuSnapshot(),
      getTrialOffer(),
    ]);
    // Daily protein/kcal ranges from the real 30-day non-veg lunch rotation.
    const byId = new Map((menu?.items ?? []).map((i) => [i.id, i]));
    const boxes = (menu?.rotation ?? []).filter((r) => r.diet === 'non_veg' && r.slot === 'lunch').map((r) => {
      const parts = [r.main_id, r.protein_side_id, r.salad_id, r.legume_id, r.carb_id].map((id) => byId.get(id));
      return { kcal: parts.reduce((s, p) => s + (p?.calories ?? 0), 0), protein: parts.reduce((s, p) => s + (p?.protein ?? 0), 0) };
    });
    const range = (vals: number[], mult: number, unit: string) =>
      vals.length ? `${Math.round(Math.min(...vals) * mult)}–${Math.round(Math.max(...vals) * mult)}${unit}` : '';

    return (plans ?? []).map((p) => {
      const mpd = p.meals_per_day as 1 | 2;
      // Non-veg prices (the headline diet); formulas live in lib/pricing.ts.
      const perDayW = dayPrice(pricing, 'weekly', 'non-veg', mpd);
      const perDayM = dayPrice(pricing, 'monthly', 'non-veg', mpd);
      return {
        id: p.id,
        slug: p.slug,
        name: p.name,
        tagline: p.tagline ?? '',
        mealsPerDay: mpd,
        dailyProteinTarget: range(boxes.map((b) => b.protein), mpd, ' g'),
        dailyCaloriesTarget: range(boxes.map((b) => b.kcal), mpd, ' kcal'),
        weeklyPrice: perDayW * PLAN_DAYS.weekly,
        monthlyPrice: perDayM * PLAN_DAYS.monthly,
        pricePerMealWeekly: Math.round(perMealAverage(pricing, 'weekly', 'non-veg', mpd)),
        pricePerMealMonthly: Math.round(perMealAverage(pricing, 'monthly', 'non-veg', mpd)),
        oneOffComparePrice: (offer?.regular ?? pricing.trial)['non-veg'],
        isPopular: p.is_popular,
        badge: p.badge ?? undefined,
        description: p.description ?? '',
        idealFor: (p.ideal_for as string[]) ?? [],
        features: (p.features as string[]) ?? [],
      };
    });
  },
  ['catalog-plan-tiers'],
  { tags: ['plans', 'menu', 'settings'], revalidate: HOUR }
);

// ---------------------------------------------------------------- add-ons
const getAddonRows = unstable_cache(
  async () => {
    const { data } = await getSupabasePublic().from('addons').select('*').eq('is_active', true).order('sort_order');
    return data ?? [];
  },
  ['catalog-addons'],
  { tags: ['addons'], revalidate: HOUR }
);

export async function getSides(): Promise<SideBox[]> {
  return (await getAddonRows())
    .filter((a) => a.type === 'side' && !a.tags.includes('Dip'))
    .map((a) => ({
      id: a.slug, slug: a.slug, name: a.name, price: Number(a.price),
      calories: Number(a.calories), protein: Number(a.protein), carbs: Number(a.carbs), fat: Number(a.fat),
      isVeg: a.is_veg, tags: a.tags, description: a.description ?? '', image: a.image_url ?? '',
    }));
}

export async function getDrinks(): Promise<AddonDrink[]> {
  return (await getAddonRows())
    .filter((a) => a.type === 'drink')
    .map((a) => ({
      id: a.slug, name: a.name, price: Number(a.price),
      volume: a.volume_ml ? `${a.volume_ml} ml` : '',
      calories: Number(a.calories), protein: Number(a.protein), carbs: Number(a.carbs),
      sugarGrams: Number(a.sugar_g ?? 0),
      sugar: a.sugar_g != null ? `${Number(a.sugar_g)}g natural sugar` : '',
      showSugarBadge: false,
      tags: a.tags, description: a.description ?? '', image: a.image_url ?? '',
    }));
}

// ---------------------------------------------------------------- content
export const getFaqs = unstable_cache(
  async () => {
    const { data } = await getSupabasePublic().from('faqs').select('id, question, answer, category').eq('is_active', true).order('sort_order');
    return data ?? [];
  },
  ['catalog-faqs'],
  { tags: ['faqs'], revalidate: HOUR }
);

export const getPublicSettings = unstable_cache(
  async () => {
    const { data } = await getSupabasePublic().from('site_settings').select('key, value').eq('is_public', true);
    return Object.fromEntries((data ?? []).map((r) => [r.key, r.value])) as Record<string, unknown>;
  },
  ['catalog-settings'],
  { tags: ['settings'], revalidate: HOUR }
);

/** Admin › Settings › Features › "Google sign-in for customers". On if the setting can't be read. */
export const getGoogleLoginEnabled = unstable_cache(
  async (): Promise<boolean> => {
    const { data, error } = await getSupabasePublic().rpc('is_feature_enabled', { flag: 'google_login' });
    return error ? true : data !== false;
  },
  ['feature-google-login'],
  { tags: ['settings'], revalidate: HOUR }
);

/** Admin › Settings › Features › "Referral rewards". Off if the setting can't be read. */
export const getReferralsEnabled = unstable_cache(
  async (): Promise<boolean> => {
    const { data, error } = await getSupabasePublic().rpc('is_feature_enabled', { flag: 'referrals' });
    return !error && data === true;
  },
  ['feature-referrals'],
  { tags: ['settings'], revalidate: HOUR }
);
