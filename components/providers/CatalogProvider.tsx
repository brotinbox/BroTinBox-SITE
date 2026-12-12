'use client';

import { createContext, useContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import {
  PRICING, getLiveMenuVersion, notifyLiveMenu, setLiveMenuData, subscribeLiveMenu,
  type Allergen, type LiveMenuData, type MenuItem,
} from '@/lib/menu-engine';
import bundledFaqs from '@/data/faqs.json';
import type { TrialOffer } from '@/lib/data/catalog';

/**
 * Receives the cached catalog from the server (site layout) and makes it
 * available to client components without any browser → Supabase requests:
 *  - menu: loaded into lib/menu-engine before children render, so even the
 *    server-rendered HTML shows the live menu;
 *  - prices, trial offer and FAQs: via context (usePricing / useTrialOffer / useFaqs).
 */
export type CatalogMenu = {
  items: { id: string; code: string; name: string; category: string; grams: number; calories: number; protein: number; carbs: number; fat: number; fiber: number; allergens: string[]; description: string | null; image_url: string | null }[];
  rotation: { day_number: number; diet: string; slot: string; main_id: string; protein_side_id: string; salad_id: string; legume_id: string; carb_id: string; fruit_id?: string | null }[];
  overrides: { menu_date: string; diet: string; slot: string; main_id: string | null; protein_side_id: string | null; salad_id: string | null; legume_id: string | null; carb_id: string | null; fruit_id?: string | null }[];
  closures: { closed_date: string; reason: string }[];
  swaps?: { effective_from: string; old_item_id: string; new_item_id: string; diet: string | null; slot: string | null; created_at: string }[];
  dayJuices?: { day_number: number; juice_id: string }[];
  juices?: { id: string; slug: string; name: string; price: number; image_url: string | null; calories: number | null }[];
  version: string;
};
export type Faq = { id: string; question: string; answer: string };
type Catalog = { pricing: typeof PRICING; trialOffer: TrialOffer | null; faqs: Faq[] };

const CATEGORY: Record<string, MenuItem['category']> = {
  main: 'main', protein_side: 'protein-side', salad: 'salad', legume: 'legume', carb: 'carb', fruit: 'fruit',
};

function toLiveMenu(m: CatalogMenu): LiveMenuData {
  const code = new Map(m.items.map((i) => [i.id, i.code]));
  const c = (id: string | null) => (id ? code.get(id) ?? null : null);
  return {
    items: new Map(m.items.map((i) => [i.code, {
      id: i.code, name: i.name, category: CATEGORY[i.category] ?? 'main', grams: i.grams,
      calories: i.calories, protein: i.protein, carbs: i.carbs, fat: i.fat, fiber: i.fiber,
      allergens: i.allergens as Allergen[], description: i.description ?? '', image: i.image_url ?? '',
    } satisfies MenuItem])),
    rotation: new Map(m.rotation.map((r) => [`${r.day_number}|${r.diet}|${r.slot}`, {
      main: c(r.main_id)!, proteinSide: c(r.protein_side_id)!, salad: c(r.salad_id)!, legume: c(r.legume_id)!, carb: c(r.carb_id)!, fruit: c(r.fruit_id ?? null),
    }])),
    overrides: new Map(m.overrides.map((o) => [`${o.menu_date}|${o.diet}|${o.slot}`, {
      main: c(o.main_id), proteinSide: c(o.protein_side_id), salad: c(o.salad_id), legume: c(o.legume_id), carb: c(o.carb_id), fruit: c(o.fruit_id ?? null),
    }])),
    closures: new Map(m.closures.map((x) => [x.closed_date, x.reason])),
    // Swaps by dish code, oldest first (the server already sorted them).
    swaps: (m.swaps ?? []).map((x) => ({ ...x, old_item_id: c(x.old_item_id) ?? '', new_item_id: c(x.new_item_id) ?? '' }))
      .filter((x) => x.old_item_id && x.new_item_id),
    juices: new Map((m.dayJuices ?? []).flatMap((d) => {
      const list = m.juices ?? [];
      const i = list.findIndex((x) => x.id === d.juice_id);
      if (i < 0) return [];
      // Dinner gets the next juice in shop order (same rule as checkout, lib/juice-rotation.ts).
      const view = (j: (typeof list)[number]) => ({ id: j.id, slug: j.slug, name: j.name, price: j.price, image: j.image_url ?? '', calories: j.calories });
      return [[d.day_number, { lunch: view(list[i]), dinner: view(list[(i + 1) % list.length]) }] as const];
    })),
  };
}

// The newest snapshot applied in this JS runtime (server process or browser tab).
let appliedVersion = '';

const CatalogContext = createContext<Catalog>({ pricing: PRICING, trialOffer: null, faqs: bundledFaqs as Faq[] });

export function CatalogProvider({ menu, pricing, trialOffer, faqs, children }: {
  menu: CatalogMenu | null;
  pricing: typeof PRICING;
  trialOffer: TrialOffer | null;
  faqs: Faq[];
  children: ReactNode;
}) {
  // Apply synchronously during render (not in an effect) so the first paint
  // already uses the live menu. Only newer snapshots replace older ones.
  if (menu && menu.version > appliedVersion) {
    appliedVersion = menu.version;
    setLiveMenuData(toLiveMenu(menu), { silent: true });
  }
  // After a refreshed snapshot arrives (e.g. router.refresh), re-render subscribers.
  useEffect(() => { notifyLiveMenu(); }, [menu?.version]);
  const value = useRef<Catalog>({ pricing, trialOffer, faqs: faqs.length ? faqs : (bundledFaqs as Faq[]) });
  value.current = { pricing, trialOffer, faqs: faqs.length ? faqs : (bundledFaqs as Faq[]) };
  return <CatalogContext.Provider value={value.current}>{children}</CatalogContext.Provider>;
}

/** Live prices (same source the server charges from). */
export function usePricing() {
  const { pricing, trialOffer } = useContext(CatalogContext);
  // A cached page can outlive the offer by up to an hour; the server already charges the regular price.
  if (trialOffer && Date.now() >= trialOffer.endsAt) return { ...pricing, trial: trialOffer.regular };
  return pricing;
}

/** The running trial offer, or null (also checked in the browser so cached pages don't overstay it). */
export function useTrialOffer(): TrialOffer | null {
  const { trialOffer } = useContext(CatalogContext);
  return trialOffer && Date.now() < trialOffer.endsAt ? trialOffer : null;
}

/** Normal trial price per diet: the struck-through "was" price, and the base for plan savings. */
export function useRegularTrialPrice() {
  const { pricing, trialOffer } = useContext(CatalogContext);
  return trialOffer?.regular ?? pricing.trial;
}

/** Active FAQs from the database (admin › FAQs). */
export function useFaqs(): Faq[] {
  return useContext(CatalogContext).faqs;
}

/** Re-render when the live menu changes; add to useMemo deps that call getMenuForDate. */
export function useMenuVersion() {
  return useSyncExternalStore(subscribeLiveMenu, getLiveMenuVersion, getLiveMenuVersion);
}
