-- =============================================================================
-- BroTin Box · 0062 Assorted juices (a different juice each delivery day)
--
-- Checkout stores them as
--   subscriptions.preferences.day_addons =
--     [{ "addon_id": uuid, "qty": 1-5, "slot": "lunch"|"dinner", "day": 3 }, …]
-- "day" is the Nth delivery day (dates can still move when the order is paid).
-- The trigger is deferred so it runs after all of the plan's add-ons are in and
-- adds to the quantity if the same juice is also ordered every day.
-- Make-up meals get theirs moved over from the meal they replace (0031).
-- Safe to run twice.
-- =============================================================================

create or replace function public._add_day_addons()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.delivery_addons (delivery_id, addon_id, qty, unit_price, order_id)
  select new.id, a.id, least(greatest(coalesce((e ->> 'qty')::int, 1), 1), 10), a.price, new.order_id
    from public.subscriptions s
   cross join lateral jsonb_array_elements(coalesce(s.preferences -> 'day_addons', '[]'::jsonb)) e
    join public.addons a on a.id = (e ->> 'addon_id')::uuid
   where s.id = new.subscription_id
     and e ->> 'slot' = new.slot::text
     and (e ->> 'day')::int = 1 + (
       select count(distinct d.delivery_date) from public.deliveries d
        where d.subscription_id = new.subscription_id and not d.is_make_up
          and d.delivery_date < new.delivery_date)
  on conflict (delivery_id, addon_id) do update
    set qty = least(public.delivery_addons.qty + excluded.qty, 10);
  return null;
end;
$$;
revoke all on function public._add_day_addons() from public, anon, authenticated;

drop trigger if exists deliveries_day_addons on public.deliveries;
create constraint trigger deliveries_day_addons
  after insert on public.deliveries
  deferrable initially deferred
  for each row when (not new.is_make_up)
  execute function public._add_day_addons();
