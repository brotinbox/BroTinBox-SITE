-- =============================================================================
-- BroTin Box · 0060 Custom box (build your bowl): admin side
--
-- Plan: docs/custom-box-plan.md. The customer fills a bowl from today's list;
-- price = sum of item rates. Standard non-veg bowl = 100 g chicken (₹95)
-- + 100 g salad (₹39) + 100 g rice (₹40) + 1 egg (₹15) = ₹189.
--
--  * box_size gets 'custom'. Nothing uses it until 0061 (Postgres can't use a
--    new enum value in the transaction that adds it).
--  * custom_box_items: what can go in a bowl, with rate, limits and macros.
--    unit 'g'     → rate and macros are per 100 g
--    unit 'piece' → rate and macros are per piece (egg, curd cup)
--    Items linked to a dish (menu_item_id) keep recipes / stock / food cost.
--  * stock.custom_box_item_costs: our cost per unit, in the private `stock`
--    schema (service role only, from 0053). Admin reads it with the service
--    client after the staff permission check. Customers can't reach it.
--  * custom_box_daily: items ticked for a date + slot, with optional cap and
--    sold out. Items with every_day = true are always on the list.
--  * site_settings.custom_box: off until a paid test order goes through.
--
-- Seed rates are starting estimates; edit them in Admin › Custom box.
-- Rice / millet macros are standard cooked values, not lab-tested.
-- =============================================================================

alter type public.box_size add value if not exists 'custom';

-- ---------------------------------------------------------------------------
-- Items
-- ---------------------------------------------------------------------------
create table if not exists public.custom_box_items (
  id            uuid primary key default gen_random_uuid(),
  kitchen_id    uuid not null default public.default_kitchen_id() references public.kitchens (id),
  component     text not null check (component in ('protein', 'salad', 'carb', 'side')),
  diet          text not null default 'any' check (diet in ('veg', 'non_veg', 'any')),
  name          text not null check (length(name) between 1 and 120),
  description   text,
  image_url     text,
  menu_item_id  uuid references public.menu_items (id) on delete set null,
  unit          text not null check (unit in ('g', 'piece')),
  min_qty       int not null check (min_qty >= 0),
  step_qty      int not null check (step_qty > 0),
  max_qty       int not null,
  default_qty   int not null,
  rate          numeric(8,2) not null check (rate >= 0),
  calories      numeric(6,1) not null default 0 check (calories >= 0),
  protein       numeric(6,1) not null default 0 check (protein >= 0),
  carbs         numeric(6,1) not null default 0 check (carbs >= 0),
  fat           numeric(6,1) not null default 0 check (fat >= 0),
  every_day     boolean not null default false,
  is_active     boolean not null default true,
  sort_order    int not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint custom_box_items_qty check (min_qty <= default_qty and default_qty <= max_qty),
  constraint custom_box_items_name_unique unique (kitchen_id, component, name)
);
create index if not exists custom_box_items_list_idx on public.custom_box_items (kitchen_id, component, sort_order) where is_active;
create index if not exists custom_box_items_menu_item_idx on public.custom_box_items (menu_item_id);
drop trigger if exists custom_box_items_updated_at on public.custom_box_items;
create trigger custom_box_items_updated_at before update on public.custom_box_items
  for each row execute function public.set_updated_at();

create table if not exists stock.custom_box_item_costs (
  item_id     uuid primary key references public.custom_box_items (id) on delete cascade,
  cost_rate   numeric(8,2) not null check (cost_rate >= 0),
  updated_by  uuid references public.profiles (id) on delete set null,
  updated_at  timestamptz not null default now()
);
create index if not exists custom_box_item_costs_updated_by_idx on stock.custom_box_item_costs (updated_by);
drop trigger if exists custom_box_item_costs_updated_at on stock.custom_box_item_costs;
create trigger custom_box_item_costs_updated_at before update on stock.custom_box_item_costs
  for each row execute function public.set_updated_at();
revoke all on stock.custom_box_item_costs from public, anon, authenticated;
grant select, insert, update, delete on stock.custom_box_item_costs to service_role;

-- ---------------------------------------------------------------------------
-- Today's list per date + slot
-- ---------------------------------------------------------------------------
create table if not exists public.custom_box_daily (
  id          uuid primary key default gen_random_uuid(),
  kitchen_id  uuid not null default public.default_kitchen_id() references public.kitchens (id),
  day         date not null,
  slot        public.meal_slot not null,
  item_id     uuid not null references public.custom_box_items (id) on delete cascade,
  cap         int check (cap between 0 and 500),
  sold_out    boolean not null default false,
  updated_by  uuid references public.profiles (id) on delete set null,
  updated_at  timestamptz not null default now(),
  constraint custom_box_daily_unique unique (kitchen_id, day, slot, item_id)
);
create index if not exists custom_box_daily_item_idx on public.custom_box_daily (item_id);
create index if not exists custom_box_daily_updated_by_idx on public.custom_box_daily (updated_by);
drop trigger if exists custom_box_daily_updated_at on public.custom_box_daily;
create trigger custom_box_daily_updated_at before update on public.custom_box_daily
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- RLS: public reads the active list, menu writers edit (costs: see stock above)
-- ---------------------------------------------------------------------------
alter table public.custom_box_items      enable row level security;
alter table public.custom_box_daily      enable row level security;

drop policy if exists "custom_box_items: public reads active" on public.custom_box_items;
create policy "custom_box_items: public reads active" on public.custom_box_items
  for select using (is_active or public.is_staff());
drop policy if exists "custom_box_items: menu writers" on public.custom_box_items;
create policy "custom_box_items: menu writers" on public.custom_box_items
  for all using (public.has_permission('menu.write')) with check (public.has_permission('menu.write'));

drop policy if exists "custom_box_daily: public reads" on public.custom_box_daily;
create policy "custom_box_daily: public reads" on public.custom_box_daily
  for select using (true);
drop policy if exists "custom_box_daily: menu writers" on public.custom_box_daily;
create policy "custom_box_daily: menu writers" on public.custom_box_daily
  for all using (public.has_permission('menu.write')) with check (public.has_permission('menu.write'));

-- ---------------------------------------------------------------------------
-- Settings (off until launch)
-- ---------------------------------------------------------------------------
insert into public.site_settings (key, value, is_public)
values ('custom_box', '{"enabled": false, "weekly_off_pct": 5, "monthly_off_pct": 10}'::jsonb, true)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Seed. Linked dishes take name, photo and macros (scaled to 100 g or one
-- piece) from the live dish, so renames done before today carry over.
-- ---------------------------------------------------------------------------

-- Proteins: chicken ₹95 / 100 g, paneer + soya ₹85 / 100 g. Ticked daily.
insert into public.custom_box_items
  (component, diet, name, description, image_url, menu_item_id, unit, min_qty, step_qty, max_qty, default_qty,
   rate, calories, protein, carbs, fat, every_day, sort_order)
select 'protein', case when m.is_veg then 'veg' else 'non_veg' end, m.name, m.description, m.image_url, m.id,
       'g', 100, 50, 250, 100, case when m.is_veg then 85 else 95 end,
       round(m.calories * 100 / m.grams, 1), round(m.protein * 100 / m.grams, 1),
       round(m.carbs * 100 / m.grams, 1), round(m.fat * 100 / m.grams, 1),
       false, v.sort
  from (values ('NVM1', 1), ('NVM2', 2), ('NVM3', 3), ('NVM4', 4), ('NVM5', 5),
               ('VM1', 11), ('VM2', 12), ('VM3', 13), ('VM7', 14)) v(code, sort)
  join public.menu_items m on m.code = v.code
on conflict on constraint custom_box_items_name_unique do nothing;

-- Salads: fixed 100 g (the compartment can't hold more), ₹39. Ticked daily.
insert into public.custom_box_items
  (component, diet, name, description, image_url, menu_item_id, unit, min_qty, step_qty, max_qty, default_qty,
   rate, calories, protein, carbs, fat, every_day, sort_order)
select 'salad', 'any', m.name, m.description, m.image_url, m.id,
       'g', 100, 100, 100, 100, 39,
       round(m.calories * 100 / m.grams, 1), round(m.protein * 100 / m.grams, 1),
       round(m.carbs * 100 / m.grams, 1), round(m.fat * 100 / m.grams, 1),
       false, v.sort
  from (values ('SL1', 1), ('SL2', 2), ('SL3', 3), ('SL4', 4), ('SL5', 5), ('SL6', 6)) v(code, sort)
  join public.menu_items m on m.code = v.code
on conflict on constraint custom_box_items_name_unique do nothing;

-- Carbs: not on the dish list yet. Every day. Macros per 100 g cooked (estimates).
insert into public.custom_box_items
  (component, diet, name, description, unit, min_qty, step_qty, max_qty, default_qty,
   rate, calories, protein, carbs, fat, every_day, sort_order)
values
  ('carb', 'any', 'Plain rice',     'Steamed white rice.',                      'g', 100, 50, 200, 100, 40, 130, 2.7, 28.2, 0.3, true, 1),
  ('carb', 'any', 'Jeera rice',     'Rice tossed with cumin and a little ghee.', 'g', 100, 50, 200, 100, 40, 150, 2.8, 28.0, 3.0, true, 2),
  ('carb', 'any', 'Lemon rice',     'Rice with lemon, mustard and curry leaves.', 'g', 100, 50, 200, 100, 40, 160, 3.0, 28.0, 4.0, true, 3),
  ('carb', 'any', 'Foxtail millet', 'Steamed foxtail millet.',                  'g', 100, 50, 200, 100, 50, 120, 3.5, 24.0, 1.0, true, 4)
on conflict on constraint custom_box_items_name_unique do nothing;

-- Sides: boiled egg (non-veg, every day). The dish NVE is 2 eggs, so halve it.
insert into public.custom_box_items
  (component, diet, name, description, image_url, menu_item_id, unit, min_qty, step_qty, max_qty, default_qty,
   rate, calories, protein, carbs, fat, every_day, sort_order)
select 'side', 'non_veg', 'Boiled egg', 'One whole boiled egg.', m.image_url, m.id,
       'piece', 0, 1, 3, 1, 15,
       round(m.calories / 2, 1), round(m.protein / 2, 1), round(m.carbs / 2, 1), round(m.fat / 2, 1),
       true, 1
  from public.menu_items m where m.code = 'NVE'
on conflict on constraint custom_box_items_name_unique do nothing;

-- Sides: curd cups (veg, one cup = the dish portion). Ticked daily.
insert into public.custom_box_items
  (component, diet, name, description, image_url, menu_item_id, unit, min_qty, step_qty, max_qty, default_qty,
   rate, calories, protein, carbs, fat, every_day, sort_order)
select 'side', 'veg', m.name, m.description, m.image_url, m.id,
       'piece', 0, 1, 2, 1, 15, m.calories, m.protein, m.carbs, m.fat, false, 10 + v.sort
  from (values ('CD1', 1), ('CD2', 2), ('CD3', 3), ('CD4', 4), ('CD5', 5), ('CD6', 6)) v(code, sort)
  join public.menu_items m on m.code = v.code
on conflict on constraint custom_box_items_name_unique do nothing;

-- Our cost per unit, from the dish costs where we have them (cooking gas included).
insert into stock.custom_box_item_costs (item_id, cost_rate)
select c.id,
       round((k.cost_per_portion + k.gas_cost)
             * case when c.unit = 'g' then 100.0 / m.grams
                    when m.code = 'NVE' then 0.5
                    else 1 end, 2)
  from public.custom_box_items c
  join public.menu_items m on m.id = c.menu_item_id
  join public.menu_item_costs k on k.menu_item_id = m.id
on conflict (item_id) do nothing;

notify pgrst, 'reload schema';
