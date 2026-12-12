-- =============================================================================
-- BroTin Box · 0068 Juice of the day in the 30-day menu.
-- Each rotation day gets one juice (same for lunch/dinner, veg/non-veg). The menu
-- pages show it, and "Assorted juices" orders now give the juice of each delivery's
-- date (lib/checkout/quote.ts) instead of cycling by the customer's day count.
-- Juices stay paid add-ons; nothing is added to a box unless the customer orders it.
-- Seed: active juices in their shop order, taking turns day by day (6 juices = 5 each),
-- shifted by one each 6-day week so a weekday does not always get the same juice.
-- Safe to run twice.
-- =============================================================================

alter table public.menu_rotation
  add column if not exists juice_id uuid references public.addons (id) on delete set null;
create index if not exists menu_rotation_juice_id_idx on public.menu_rotation (juice_id);

with j as (
  select id, row_number() over (order by sort_order, name) - 1 as i, count(*) over () as n
    from public.addons where type = 'drink' and is_active
)
update public.menu_rotation r
   set juice_id = j.id
  from j
 where j.i = (r.day_number - 1 + (r.day_number - 1) / 6) % j.n
   and r.juice_id is null;
