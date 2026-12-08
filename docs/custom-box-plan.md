# BroTin Custom Box: final build plan

Status (7 Dec 2026): steps 1–7 built. 0060 + 0061 run on the database. Admin page, cook sheet
card, Day plan bowl lines, stock usage and food cost in place. Server quote + checkout (step 6):
`lib/checkout/custom.ts`, `quoteCart` accepts `boxSize: 'custom'` + `bowl`, the order stores the
frozen bowl. Builder (step 7): `/custom-box` (`components/custom/BowlBuilder.tsx`), data from
`lib/checkout/custom-actions.ts`, cart + checkout summary carry the bowl. Still OFF for customers
(`site_settings.custom_box.enabled = false`). Next: one paid test order with staff/test switch on,
then steps 8–10 (WhatsApp, Zomato, site card + copy) and step 11 review. Patient work is later.
Not done in the builder: no saved draft (refresh resets the bowl), no link from the home page or menu yet.

Rules decided:
- Plans (weekly / monthly) get the SAME bowl every day, chosen from all active items. Daily ticks,
  sold out and limits apply only to one-off single boxes (owner's decision, 7 Dec 2026).
- No trial, one bowl a day (no lunch + dinner), one diet for all days, no same-day (made to order).
- `site_settings.custom_box.enabled = false` blocks customers; staff orders (source admin) still work.

Step 7 notes for the builder (Sonnet):
- Cart sends `boxSize: 'custom'` and `bowl: { diet, lines: [{ itemId, qty }] }`. Never send prices.
- Builder reads items (public RLS) with `toCustomItem()`; for a single box, today's list =
  `availableItems(items, daily rows for date + slot, custom_box_sold rpc)`. Preview price with
  `quoteBowl` + `boxPrice`; the checkout total from `quoteCart` is the real one.
- Store type `boxSize` (store/useAppStore.ts) needs `'custom'` and the bowl;
  `components/checkout/PlanDetails.tsx` must show the bowl (`describeBowl`) instead of the menu.

## What it is

A third box next to Regular and Lite. The customer fills a bowl by adding items from today's list.
The price is the sum of what is in the bowl. The standard bowl is exactly ₹189.

| Component | Choices | Unit | Min / step / max | Rate |
|---|---|---|---|---|
| Protein (non-veg) | today's chicken dishes | g | 100 / 50 / 250 | ₹95 per 100 g |
| Protein (veg) | paneer, soya | g | 100 / 50 / 250 | ₹85 per 100 g |
| Salad | today's salads | g | 100 / 100 / 100 (box holds 100 g) | ₹39 per 100 g |
| Carb | plain or flavoured rice | g | 100 / 50 / 150 | ₹40 per 100 g |
| Carb | millet (foxtail, kodo) | g | 100 / 50 / 150 | ₹50 per 100 g |
| Egg (non-veg) | boiled egg | piece | 0 / 1 / 3 | ₹15 each |
| Curd cup (veg) | curd | piece | 0 / 1 / 2 | ₹15 each |

- Standard non-veg box: 100 g chicken + 100 g salad + 100 g rice + 1 egg = 95 + 39 + 40 + 15 = **₹189**.
- Standard veg box: 100 g paneer + salad + rice + curd = **₹179**.
- Total = round(sum of qty / 100 × rate, or pieces × rate) to the nearest rupee.
- Weekly = 5% off, monthly = 10% off (≈ ₹180 / ₹170 per standard box). Stored in
  `site_settings.custom_box`, not `pricing_rules`, because the price is not one flat number.
- Order types: single (one-off), weekly, monthly. The one-per-customer trial stays Regular/Lite only.
- No legume, no second-meal discount, no gram sliders: + / − buttons in fixed steps.
- All rates, limits and items are editable in admin. These are starting estimates: check chicken
  ₹95/100 g against real cost on the Finance page before launch.

## Changes from the earlier draft (why)

1. **Price = sum of items, standard bowl = ₹189 exactly.** The draft added a vague "round up to 189".
2. **Weekly/monthly discount is a percentage**, kept in settings. `pricing_rules` holds one price
   per meal and can't price a variable bowl.
3. **Salad is fixed at 100 g.** The compartment can't hold more (salad cut 16 Nov 2026). Confirm
   200 g chicken and 150 g rice physically fit before allowing them.
4. **Each protein/salad item can link to an existing dish (`menu_item_id`)** so recipes, cook book,
   stock usage and food cost keep working. No duplicate dishes.
5. **`box_size` gets a `custom` value now** (0060), but nothing uses it until 0061. Postgres can't
   use a new enum value in the same transaction that adds it.
6. **Today's list = items marked "every day" + items ticked for that date and slot.** Rice, egg
   and curd are every-day; chicken dishes and salads are ticked daily. Less daily clicking for mum.

## Database

### 0060 (admin side, run first)
- `alter type public.box_size add value if not exists 'custom';`
- `custom_box_items`: id, kitchen_id, component (protein | salad | carb | side),
  diet (veg | non_veg | any), name, description, image_url, menu_item_id (nullable FK),
  unit (g | piece), min_qty, step_qty, max_qty, default_qty, rate (₹ per 100 g or per piece),
  calories / protein / carbs / fat per unit, every_day boolean, is_active, sort_order, timestamps.
- `stock.custom_box_item_costs`: item_id, cost_rate (same unit as rate). Private schema,
  service role only: admin reads/writes it with the service client after the staff check.
- `custom_box_daily`: id, kitchen_id, day, slot, item_id, cap (null = no limit),
  sold_out boolean; unique (kitchen_id, day, slot, item_id).
- RLS like `menu_items`: public reads active rows, `menu.write` writes.
- `site_settings.custom_box`: `{ "enabled": false, "weekly_off_pct": 5, "monthly_off_pct": 10 }`.
- Seed the items in the table above (chicken/salad rows linked to existing NV mains and SL salads).

### 0061 (customer side, later)
- `custom_spec jsonb` on subscriptions and deliveries: the bowl frozen at payment
  (item ids, names, qty, rate, line price). Later price edits never change a paid order.
- `_insert_delivery` copies `box_size = 'custom'` and the spec.
- `cook_sheet()` returns total grams per item for custom boxes, plus a per-box packing line.
- Stock usage at 9 PM deducts the real grams. Finance cost = sum of cost_rate × qty, frozen at lock.
- Custom boxes take a slot seat like any box, and same-day uses the spares.

## Code

| Piece | Where | Notes |
|---|---|---|
| Rules in one place | `lib/custom-box.ts` | price, macros, validate a bowl against today's list; with a small test |
| Admin: items | `app/admin/(portal)/custom-box/` | add / edit / hide items, rates, limits, photo (reuse `uploadImage`) |
| Admin: today's dishes | same page, second tab | date + slot picker, tick items, cap, sold out, "copy yesterday" |
| Admin nav + guide | `lib/admin/nav.ts`, `lib/admin/guide.ts` | "Custom box" under Menu & catalog; one guide topic + keywords |
| Server quote | `lib/checkout/quote.ts` | recompute from the spec; reject anything not on today's list or outside limits. Browser price is preview only |
| Builder UI | `components/custom/BowlBuilder.tsx`, page `/custom-box` | bowl graphic fills as items are added; standard bowl pre-filled; Cut / Balanced / Bulk presets; veg switch |
| Cart / checkout | existing cart + `/checkout` | cart line carries the spec; coupons, add-ons, pincode unchanged |
| WhatsApp | `lib/whatsapp/templates.json` | confirmation lists the bowl in plain text; no emojis, no em dashes; Meta approval takes days, submit early |
| Zomato | `docs/zomato-menu.csv` | "Build your bowl" item: chicken size variants + carb / egg add-on groups, direct price × ~1.4 |

## Build order and who builds it

Opus = money, security, SQL that touches orders. Sonnet = screens and wiring that follow existing
patterns. Haiku = copy, data files, small edits.

| # | Task | Model | Done when |
|---|---|---|---|
| 1 | Migration 0060 + seed | **Opus** | you run it in Supabase without errors |
| 2 | `lib/custom-box.ts` + test | **Opus** | test passes: standard bowl = 189, out-of-limit bowl rejected |
| 3 | Admin items + today's dishes page, actions, nav | **Sonnet** | mum can tick tomorrow's dishes on her phone |
| 4 | Admin guide topic | **Haiku** | topic + keywords added |
| 5 | Migration 0061 (spec, deliveries, cook sheet, stock, finance) | **Opus** | test order shows on cook sheet in grams |
| 6 | Server quote + checkout validation | **Opus** | tampered price in the browser is ignored |
| 7 | Builder page + cart | **Sonnet** | phone-sized bowl builder works end to end |
| 8 | WhatsApp confirmation text + one follow-up | **Sonnet** (text by Haiku) | template submitted to Meta |
| 9 | Zomato CSV rows | **Haiku** | rows added to `docs/zomato-menu.csv` |
| 10 | Site card, `/custom-box` SEO copy, poster/reel copy | **Haiku** | copy reviewed by you |
| 11 | Review steps 3–10 before launch | **Opus** | `/code-review` clean, one real test order paid |

Steps 1–2 first; 3–4 can then run in parallel with 5–6; 7 needs 6.

## Handoff prompt for a Sonnet / Haiku session

> Read docs/custom-box-plan.md and AGENTS.md. Do step N only. Follow the patterns of
> app/admin/(portal)/capacity (page + actions with staffAction) and lib/lite-box.ts.
> Don't change prices, SQL or checkout. Give any SQL in chat for me to run.

## Before launch (your checks)

- Real cost per 100 g of chicken, paneer, rice, millet: adjust rates if margin is thin.
- Does 200 g chicken + 150 g rice fit the box?
- Photos for every item (the bowl builder depends on them).
- `site_settings.custom_box.enabled` stays false until a paid test order goes through.
