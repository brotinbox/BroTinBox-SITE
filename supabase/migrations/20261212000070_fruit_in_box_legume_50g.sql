-- =============================================================================
-- BroTin Box · 0070 50 g cut fruit in every Full box, legumes cut 100 g -> 50 g.
-- Run after 0069. Fruit shares the legume compartment. Lite box: no fruit, no legume.
--   * 13 fruit dishes (FR1-FR13); FR11-13 are seasonal, not in the 30-day menu
--     (use them as one-day changes). Macros/costs per 50 g are estimates.
--   * fruit_id on the 30-day menu and on one-day changes; menu functions return it.
--   * 30-day menu: lunch and dinner get different fruit, banana at lunch only,
--     never the same fruit two meals running, Mixed fruit never with Fruit Veg Salad.
--   * Legumes: grams, macros, cost and recipe amounts halved (only rows still at 100 g).
-- Safe to run twice.
-- =============================================================================

-- 1. Fruit dishes ---------------------------------------------------------------
insert into public.menu_items (code, category, name, description, grams, cooked_state, calories, protein, carbs, fat, fiber, allergens, is_veg, metadata)
select v.code, 'fruit', v.name, v.descr, 50, '50 g cut', v.kcal, v.p, v.c, v.f, v.fib, '{}', true,
       jsonb_build_object('raw_qty_g', v.raw, 'kitchen_notes', v.note)
from (values
  ('FR1',  'Mixed Cut Fruits', 'Papaya, watermelon, apple, grapes and pomegranate.',   30, 0.4,  7.2, 0.2, 1.2, 70, 'Cut apple last and toss in lemon. Pomegranate only goes in here.'),
  ('FR2',  'Guava',            'Fresh guava wedges with a pinch of salt and chilli.',   34, 1.3,  7.2, 0.5, 2.7, 55, 'Ripe but firm.'),
  ('FR3',  'Banana',           'Half a ripe banana, sliced.',                            45, 0.5, 11.4, 0.2, 1.3, 75, 'Lunch only: browns in 2-3 hours. Slice at packing.'),
  ('FR4',  'Orange',           'Peeled orange segments.',                                24, 0.5,  5.9, 0.1, 1.2, 70, 'Remove seeds.'),
  ('FR5',  'Grapes',           'Seedless grapes, washed.',                               35, 0.4,  9.0, 0.1, 0.5, 52, 'Wash well, dry before packing.'),
  ('FR6',  'Papaya',           'Ripe papaya cubes.',                                     22, 0.2,  5.4, 0.1, 0.9, 70, null),
  ('FR7',  'Pineapple',        'Fresh pineapple chunks.',                                25, 0.3,  6.6, 0.1, 0.7, 90, 'Remove the eyes and core.'),
  ('FR8',  'Watermelon',       'Seedless watermelon cubes.',                             15, 0.3,  3.8, 0.1, 0.2, 90, 'Drain before packing so the compartment stays dry.'),
  ('FR9',  'Muskmelon',        'Sweet muskmelon cubes.',                                 17, 0.4,  4.1, 0.1, 0.5, 80, null),
  ('FR10', 'Pear',             'Pear slices.',                                           29, 0.2,  7.7, 0.1, 1.6, 60, 'Toss in lemon so it stays white.'),
  ('FR11', 'Mango',            'Ripe mango cubes (in season).',                          30, 0.4,  7.5, 0.2, 0.8, 75, 'Seasonal: Apr-Jun.'),
  ('FR12', 'Jamun',            'Fresh jamun (in season).',                               31, 0.4,  7.8, 0.1, 0.3, 60, 'Seasonal: Jun-Jul.'),
  ('FR13', 'Custard Apple',    'Custard apple pulp (in season).',                        47, 1.0, 11.8, 0.2, 2.2, 110, 'Seasonal: Aug-Nov.')
) v(code, name, descr, kcal, p, c, f, fib, raw, note)
on conflict (code) do nothing;

insert into public.menu_item_costs (menu_item_id, cost_per_portion)
select m.id, v.cost
from (values ('FR1', 6.0), ('FR2', 4.0), ('FR3', 4.0), ('FR4', 6.0), ('FR5', 5.0), ('FR6', 3.0), ('FR7', 5.0),
             ('FR8', 2.5), ('FR9', 3.0), ('FR10', 8.0), ('FR11', 6.0), ('FR12', 6.0), ('FR13', 8.0)) v(code, cost)
join public.menu_items m on m.code = v.code
on conflict (menu_item_id) do nothing;

-- 2. Fruit slot on the menu --------------------------------------------------------
alter table public.menu_rotation  add column if not exists fruit_id uuid references public.menu_items (id);
alter table public.menu_overrides add column if not exists fruit_id uuid references public.menu_items (id);
create index if not exists menu_rotation_fruit_id_idx  on public.menu_rotation (fruit_id);
create index if not exists menu_overrides_fruit_id_idx on public.menu_overrides (fruit_id);

-- Return type changes, so drop and recreate (same body as 0048 plus fruit).
drop function if exists public.get_menu_for_date(date, public.diet_type, public.meal_slot, uuid);
create function public.get_menu_for_date(
  p_date date, p_diet public.diet_type, p_slot public.meal_slot, p_kitchen uuid default null)
returns table (
  menu_date date, day_number smallint, is_closed boolean, name text,
  main_id uuid, protein_side_id uuid, salad_id uuid, legume_id uuid, carb_id uuid, is_override boolean, fruit_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  k uuid := coalesce(p_kitchen, public.default_kitchen_id());
  r public.menu_rotation;
  o public.menu_overrides;
  s public.menu_swaps;
begin
  if not public.is_operating_day(p_date, k) then
    return query select p_date, null::smallint, true, null::text, null::uuid, null::uuid, null::uuid, null::uuid, null::uuid, false, null::uuid;
    return;
  end if;

  select * into r from public.menu_rotation mr
   where mr.kitchen_id = k and mr.day_number = public.rotation_day_number(p_date)
     and mr.diet = p_diet and mr.slot = p_slot;

  for s in
    select * from public.menu_swaps ms
     where ms.kitchen_id = k and ms.effective_from <= p_date
       and (ms.diet is null or ms.diet = p_diet)
       and (ms.slot is null or ms.slot = p_slot)
     order by ms.effective_from, ms.created_at
  loop
    if r.main_id = s.old_item_id then r.main_id := s.new_item_id; end if;
    if r.protein_side_id = s.old_item_id then r.protein_side_id := s.new_item_id; end if;
    if r.salad_id = s.old_item_id then r.salad_id := s.new_item_id; end if;
    if r.legume_id = s.old_item_id then r.legume_id := s.new_item_id; end if;
    if r.carb_id = s.old_item_id then r.carb_id := s.new_item_id; end if;
    if r.fruit_id = s.old_item_id then r.fruit_id := s.new_item_id; end if;
  end loop;

  select * into o from public.menu_overrides mo
   where mo.kitchen_id = k and mo.menu_date = p_date and mo.diet = p_diet and mo.slot = p_slot;

  return query select
    p_date, public.rotation_day_number(p_date), false, r.name,
    coalesce(o.main_id, r.main_id), coalesce(o.protein_side_id, r.protein_side_id),
    coalesce(o.salad_id, r.salad_id), coalesce(o.legume_id, r.legume_id),
    coalesce(o.carb_id, r.carb_id), o.id is not null, coalesce(o.fruit_id, r.fruit_id);
end;
$$;
grant execute on function public.get_menu_for_date(date, public.diet_type, public.meal_slot, uuid) to anon, authenticated;

-- Frozen box copy at 9 PM now includes the fruit (finance and stock read it).
create or replace function public.menu_snapshot_json(p_date date, p_diet public.diet_type, p_slot public.meal_slot, p_kitchen uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'day_number', m.day_number,
    'name', coalesce('Day ' || m.day_number || ': ' || (select mi.name from public.menu_items mi where mi.id = m.main_id) || ' Box', m.name),
    'is_override', m.is_override,
    'items', (select jsonb_agg(to_jsonb(mi) - 'metadata' - 'created_at' - 'updated_at' order by mi.category)
                from public.menu_items mi
               where mi.id in (m.main_id, m.protein_side_id, m.salad_id, m.legume_id, m.carb_id, m.fruit_id)))
  from public.get_menu_for_date(p_date, p_diet, p_slot, p_kitchen) m
$$;

-- 3. Fruit in the 30-day menu (same for both diets) ---------------------------------
update public.menu_rotation r
   set fruit_id = m.id
  from public.menu_items m
 where r.fruit_id is null
   and m.code = case when r.slot = 'lunch'
     then (array['FR8','FR4','FR10','FR9','FR1','FR3','FR7','FR2','FR5','FR6'])[(r.day_number - 1) % 10 + 1]
     else (array['FR10','FR1','FR7','FR2','FR8','FR5','FR9','FR6','FR4'])[(r.day_number - 1) % 9 + 1] end;

-- 4. Legumes 100 g -> 50 g --------------------------------------------------------------
update public.menu_item_costs c
   set cost_per_portion = round(c.cost_per_portion / 2, 2)
  from public.menu_items m
 where m.id = c.menu_item_id and m.category = 'legume' and m.grams = 100;

update public.dish_recipes r
   set ingredients = (select coalesce(jsonb_agg(case when e ? 'qty' then jsonb_set(e, '{qty}', to_jsonb(round((e ->> 'qty')::numeric / 2, 1))) else e end), '[]'::jsonb)
                        from jsonb_array_elements(r.ingredients) e)
  from public.menu_items m
 where m.id = r.menu_item_id and m.category = 'legume' and m.grams = 100;

update public.menu_items
   set grams = 50,
       cooked_state = replace(coalesce(cooked_state, ''), '100 g', '50 g'),
       calories = round(calories / 2, 1), protein = round(protein / 2, 1), carbs = round(carbs / 2, 1),
       fat = round(fat / 2, 1), fiber = round(fiber / 2, 1),
       metadata = case when metadata ? 'raw_qty_g'
                       then jsonb_set(metadata, '{raw_qty_g}', to_jsonb(round((metadata ->> 'raw_qty_g')::numeric / 2, 1)))
                       else metadata end
 where category = 'legume' and grams = 100;

-- Sanity: every rotation row has a fruit; no fruit twice in one day; no banana at dinner.
do $$
begin
  if exists (select 1 from public.menu_rotation where fruit_id is null) then raise exception 'rotation row without fruit'; end if;
  if exists (select 1 from public.menu_rotation l join public.menu_rotation d
              on d.day_number = l.day_number and d.diet = l.diet and d.kitchen_id = l.kitchen_id
             where l.slot = 'lunch' and d.slot = 'dinner' and l.fruit_id = d.fruit_id) then raise exception 'same fruit at lunch and dinner'; end if;
  if exists (select 1 from public.menu_rotation r join public.menu_items m on m.id = r.fruit_id
             where r.slot = 'dinner' and m.code = 'FR3') then raise exception 'banana at dinner'; end if;
end $$;
