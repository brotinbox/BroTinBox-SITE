-- BroTin Box · 0065 Meal credits: staff take a meal off a plan and save it on the
-- customer's account (with its juices/sides) for 60 days, then add it to their next plan.
-- The saved meal turns 'cancelled' (hidden from the customer, not cooked, not costed);
-- its add-on rows move into the credit and come back as new rows when it is used.

create table if not exists public.meal_credits (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references public.profiles (id) on delete cascade,
  from_delivery    uuid references public.deliveries (id) on delete set null,
  from_date        date not null,
  slot             public.meal_slot not null,
  diet             public.diet_type not null,
  addons           jsonb not null default '[]',  -- [{addon_id, name, qty, unit_price, order_id}]
  reason           text,
  expires_on       date not null,
  used_at          timestamptz,
  used_on_sub      uuid references public.subscriptions (id) on delete set null,
  used_delivery    uuid references public.deliveries (id) on delete set null,
  created_by       uuid references public.profiles (id) on delete set null,
  created_at       timestamptz not null default now()
);
create index if not exists meal_credits_user_idx on public.meal_credits (user_id) where used_at is null;
create index if not exists meal_credits_from_delivery_idx on public.meal_credits (from_delivery);
create index if not exists meal_credits_used_on_sub_idx on public.meal_credits (used_on_sub);
create index if not exists meal_credits_used_delivery_idx on public.meal_credits (used_delivery);
create index if not exists meal_credits_created_by_idx on public.meal_credits (created_by);

alter table public.meal_credits enable row level security;
create policy "meal_credits: owner reads" on public.meal_credits
  for select using (user_id = (select auth.uid()));
create policy "meal_credits: staff reads" on public.meal_credits
  for select using (public.has_permission('subscriptions.read'));
grant select on public.meal_credits to authenticated;

create or replace function public.admin_save_meal_credit(p_delivery uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  dl public.deliveries;
  s  public.subscriptions;
  credit_id uuid;
  expires date := public.today_ist() + 60;
begin
  if not public.has_permission('subscriptions.write') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select * into dl from public.deliveries where id = p_delivery for update;
  if dl.id is null then raise exception 'meal not found'; end if;
  select * into s from public.subscriptions where id = dl.subscription_id for update;
  if s.status not in ('active', 'paused') then
    raise exception 'plan is %', s.status using errcode = 'P0001';
  end if;
  if dl.status not in ('scheduled', 'locked') or dl.delivery_date < public.today_ist() then
    raise exception 'meal is %, it can no longer be saved as credit', dl.status using errcode = 'P0001';
  end if;

  insert into public.meal_credits (user_id, from_delivery, from_date, slot, diet, addons, reason, expires_on, created_by)
  values (dl.user_id, dl.id, dl.delivery_date, dl.slot, dl.diet,
          coalesce((select jsonb_agg(jsonb_build_object('addon_id', da.addon_id, 'name', a.name, 'qty', da.qty,
                                                        'unit_price', da.unit_price, 'order_id', da.order_id))
                      from public.delivery_addons da join public.addons a on a.id = da.addon_id
                     where da.delivery_id = dl.id), '[]'::jsonb),
          nullif(left(trim(coalesce(p_reason, '')), 300), ''), expires, (select auth.uid()))
  returning id into credit_id;

  delete from public.delivery_addons where delivery_id = dl.id;
  update public.deliveries
     set status = 'cancelled', metadata = metadata || jsonb_build_object('meal_credit_id', credit_id)
   where id = dl.id;
  update public.subscriptions
     set end_date = coalesce((select max(delivery_date) from public.deliveries
                               where subscription_id = s.id and status <> 'cancelled'), end_date)
   where id = s.id;

  perform public.log_activity(s.user_id, 'delivery', dl.id, 'saved_as_credit',
    jsonb_build_object('date', dl.delivery_date, 'slot', dl.slot),
    jsonb_build_object('credit_id', credit_id, 'expires_on', expires, 'reason', p_reason));
  return jsonb_build_object('credit_id', credit_id, 'expires_on', expires);
end;
$$;

-- Adds every unused, unexpired credit of the plan's customer to the end of that plan.
create or replace function public.admin_use_meal_credits(p_sub uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.subscriptions;
  c public.meal_credits;
  d date;
  new_id uuid;
  n int := 0;
begin
  if not public.has_permission('subscriptions.write') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select * into s from public.subscriptions where id = p_sub for update;
  if s.id is null then raise exception 'plan not found'; end if;
  if s.status not in ('active', 'paused') then
    raise exception 'plan is %', s.status using errcode = 'P0001';
  end if;

  for c in select * from public.meal_credits
            where user_id = s.user_id and used_at is null and expires_on >= public.today_ist()
            order by created_at
            for update loop
    d := public._append_make_up(p_sub, c.slot);
    update public.deliveries set diet = c.diet
     where subscription_id = p_sub and delivery_date = d and slot = c.slot and is_make_up
     returning id into new_id;
    insert into public.delivery_addons (delivery_id, addon_id, qty, unit_price, order_id)
    select new_id, (e ->> 'addon_id')::uuid, (e ->> 'qty')::int, (e ->> 'unit_price')::numeric, (e ->> 'order_id')::uuid
      from jsonb_array_elements(c.addons) e
      join public.addons a on a.id = (e ->> 'addon_id')::uuid
    on conflict (delivery_id, addon_id) do update set qty = least(public.delivery_addons.qty + excluded.qty, 10);
    update public.meal_credits set used_at = now(), used_on_sub = p_sub, used_delivery = new_id where id = c.id;
    n := n + 1;
  end loop;

  if n = 0 then
    raise exception 'no meal credits to use' using errcode = 'P0001';
  end if;
  perform public.log_activity(s.user_id, 'subscription', p_sub, 'credits_used', null, jsonb_build_object('count', n));
  return jsonb_build_object('used', n, 'end_date', (select end_date from public.subscriptions where id = p_sub));
end;
$$;

revoke all on function public.admin_save_meal_credit(uuid, text) from public, anon;
revoke all on function public.admin_use_meal_credits(uuid) from public, anon;
grant execute on function public.admin_save_meal_credit(uuid, text), public.admin_use_meal_credits(uuid) to authenticated;
