-- =============================================================================
-- BroTin Box · 0061 Custom box: orders, cook sheet, stock and food cost
--
-- Run AFTER 0060. Plan: docs/custom-box-plan.md.
--
-- The bowl travels as a frozen JSON "spec" written by the server quote
-- (lib/custom-box.ts, never by the browser):
--   subscriptions.preferences.box_size     = 'custom'
--   subscriptions.preferences.custom_spec  = {
--     "total": 189,
--     "lines": [ { "item_id", "menu_item_id" (or null), "name", "component",
--                  "unit" ('g' | 'piece'), "qty", "rate", "amount" }, ... ] }
-- Each delivery copies it (deliveries.custom_spec), so later price or item
-- edits never change a paid box.
--
--  * _insert_delivery: box_size 'custom' + copies the spec.
--  * cook_sheet_custom(date): grams / pieces per item per slot + diet, with
--    "portions" = share of the linked dish's normal portion (stock usage).
--  * custom_box_sold(date, slot): boxes booked per item (daily limits).
--  * Food cost at the 9 PM lock = sum of qty × stock.custom_box_item_costs.
--    Items with no cost row (rice / millet until you enter one) count as 0.
--
-- The regular cook_sheet() already groups by box_size, so custom boxes show
-- as their own rows; the app keeps them out of the regular dish counts.
-- Safe to run twice.
-- =============================================================================

alter table public.deliveries add column if not exists custom_spec jsonb;
alter table public.deliveries drop constraint if exists deliveries_custom_spec_check;
alter table public.deliveries add constraint deliveries_custom_spec_check
  check (box_size <> 'custom' or coalesce(jsonb_typeof(custom_spec -> 'lines') = 'array', false));

-- ---------------------------------------------------------------------------
-- Each delivery copies the box size and, for custom, the bowl.
-- (Same as 0032 plus the two custom lines.)
-- ---------------------------------------------------------------------------
create or replace function public._insert_delivery(
  s public.subscriptions, d date, p_slot public.meal_slot, p_make_up boolean, p_order uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_id uuid;
  addr public.addresses;
begin
  select * into addr from public.addresses where id = s.address_id;

  insert into public.deliveries (
    subscription_id, order_id, user_id, kitchen_id, delivery_date, slot, diet,
    is_egg_free, skip_legume, double_main, is_make_up,
    address_id, address_snapshot, zone_id, box_size, custom_spec)
  values (
    s.id, p_order, s.user_id, s.kitchen_id, d, p_slot, s.diet,
    coalesce((s.preferences ->> 'is_egg_free')::boolean, false),
    coalesce((s.preferences ->> 'skip_legume')::boolean, false),
    coalesce((s.preferences ->> 'double_main')::boolean, false),
    p_make_up,
    s.address_id, public._address_snapshot(s.address_id), addr.zone_id,
    case s.preferences ->> 'box_size' when 'lite' then 'lite'::public.box_size
                                      when 'custom' then 'custom'::public.box_size
                                      else 'regular'::public.box_size end,
    case when s.preferences ->> 'box_size' = 'custom' then s.preferences -> 'custom_spec' end)
  returning id into new_id;

  -- Make-up meals get their add-ons moved over from the meal they replace.
  if p_make_up then
    return new_id;
  end if;

  if jsonb_typeof(s.preferences -> 'addons') = 'array' then
    insert into public.delivery_addons (delivery_id, addon_id, qty, unit_price, order_id)
    select new_id, a.id, least(greatest(coalesce((e ->> 'qty')::int, 1), 1), 10), a.price, p_order
    from jsonb_array_elements(s.preferences -> 'addons') e
    join public.addons a on a.id = (e ->> 'addon_id')::uuid
    where coalesce(e ->> 'slot', s.slots[1]::text) = p_slot::text
    on conflict (delivery_id, addon_id) do nothing;
  elsif s.preferences ? 'addon_ids' and p_slot = s.slots[1] then
    insert into public.delivery_addons (delivery_id, addon_id, qty, unit_price, order_id)
    select new_id, a.id, 1, a.price, p_order
    from public.addons a
    where a.id in (select (jsonb_array_elements_text(s.preferences -> 'addon_ids'))::uuid)
    on conflict (delivery_id, addon_id) do nothing;
  end if;

  return new_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Cook sheet for custom boxes: totals per item. Staff with cooksheet.read, or
-- the server (service role, for the 9 PM stock usage).
-- portions: grams ÷ the dish's normal grams; eggs: the dish NVE is 2 eggs.
-- ---------------------------------------------------------------------------
create or replace function public.cook_sheet_custom(p_date date, p_kitchen uuid default null)
returns table (
  slot public.meal_slot, diet public.diet_type, item_id uuid, menu_item_id uuid, name text,
  component text, unit text, boxes int, total_qty int, portions numeric)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not public.has_permission('cooksheet.read') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
  with lines as (
    select d.slot, d.diet,
           (l ->> 'item_id')::uuid                     as item_id,
           nullif(l ->> 'menu_item_id', '')::uuid      as menu_item_id,
           l ->> 'name'                                as name,
           l ->> 'component'                           as component,
           l ->> 'unit'                                as unit,
           coalesce((l ->> 'qty')::int, 0)             as qty
      from public.deliveries d
     cross join lateral jsonb_array_elements(d.custom_spec -> 'lines') l
     where d.delivery_date = p_date
       and d.kitchen_id = coalesce(p_kitchen, public.default_kitchen_id())
       and d.box_size = 'custom'
       and d.status in ('scheduled', 'locked', 'preparing', 'packed', 'out_for_delivery', 'delivered')
  )
  select l.slot, l.diet, l.item_id, l.menu_item_id, max(l.name), max(l.component), max(l.unit),
         count(*)::int, sum(l.qty)::int,
         round(sum(case
           when m.id is null then 0
           when l.unit = 'g' then l.qty::numeric / greatest(m.grams, 1)
           when m.code = 'NVE' then l.qty * 0.5
           else l.qty end), 3)
    from lines l
    left join public.menu_items m on m.id = l.menu_item_id
   where l.qty > 0
   group by l.slot, l.diet, l.item_id, l.menu_item_id
   order by l.slot, l.diet, max(l.component), max(l.name);
end;
$$;
revoke execute on function public.cook_sheet_custom(date, uuid) from public, anon;
grant execute on function public.cook_sheet_custom(date, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Boxes booked per item for a date + slot, for the daily limits. Counts only.
-- shortcut: unpaid checkouts don't hold an item; add holds if limits oversell.
-- ---------------------------------------------------------------------------
create or replace function public.custom_box_sold(p_day date, p_slot public.meal_slot, p_kitchen uuid default null)
returns table (item_id uuid, boxes int)
language sql
stable
security definer
set search_path = ''
as $$
  select (l ->> 'item_id')::uuid, count(*)::int
    from public.deliveries d
   cross join lateral jsonb_array_elements(d.custom_spec -> 'lines') l
   where d.delivery_date = p_day
     and d.slot = p_slot
     and d.kitchen_id = coalesce(p_kitchen, public.default_kitchen_id())
     and d.box_size = 'custom'
     and d.status in ('scheduled', 'locked', 'preparing', 'packed', 'out_for_delivery', 'delivered')
     and coalesce((l ->> 'qty')::int, 0) > 0
   group by 1
$$;
revoke execute on function public.custom_box_sold(date, public.meal_slot, uuid) from public;
grant execute on function public.custom_box_sold(date, public.meal_slot, uuid) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Food cost: custom boxes are costed from the bowl, at the 9 PM lock like
-- every other box (finance 0049). Same trigger, one more branch.
-- ---------------------------------------------------------------------------
create or replace function finance.custom_food_cost(p_spec jsonb)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(round(sum(
           case when l ->> 'unit' = 'g' then (l ->> 'qty')::numeric / 100 else (l ->> 'qty')::numeric end
           * c.cost_rate), 2), 0)
    from jsonb_array_elements(coalesce(p_spec -> 'lines', '[]'::jsonb)) l
    join stock.custom_box_item_costs c on c.item_id = (l ->> 'item_id')::uuid
$$;
revoke all on function finance.custom_food_cost(jsonb) from public, anon, authenticated;
grant execute on function finance.custom_food_cost(jsonb) to service_role;

create or replace function finance.set_delivery_food_cost()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  recalc boolean := false;
begin
  if new.menu_snapshot is null then
    return new;
  end if;
  if tg_op = 'INSERT' or new.food_cost is null then
    recalc := true;
  elsif new.menu_snapshot is distinct from old.menu_snapshot
     or new.box_size    is distinct from old.box_size
     or new.custom_spec is distinct from old.custom_spec
     or new.double_main is distinct from old.double_main
     or new.is_egg_free is distinct from old.is_egg_free
     or new.skip_legume is distinct from old.skip_legume then
    recalc := true;
  end if;
  if recalc then
    new.food_cost := case when new.box_size = 'custom'
      then finance.custom_food_cost(new.custom_spec)
      else finance.box_food_cost(new.menu_snapshot, new.box_size, new.double_main, new.is_egg_free, new.skip_legume) end;
  end if;
  return new;
end;
$$;

notify pgrst, 'reload schema';
