-- BroTin Box · 0064 Staff can move one meal to another day, and switch a plan's Saturdays off.
-- The meal row keeps its id, so its paid add-ons (juices, sides) move with it.

create or replace function public.admin_move_delivery(p_delivery uuid, p_date date)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  dl public.deliveries;
  s  public.subscriptions;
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
  if dl.status not in ('scheduled', 'locked') then
    raise exception 'meal is %, it can no longer be moved', dl.status using errcode = 'P0001';
  end if;
  if p_date is null or p_date < public.today_ist() then
    raise exception 'pick today or a later day' using errcode = 'P0001';
  end if;
  if p_date = dl.delivery_date then
    raise exception 'meal is already on that day' using errcode = 'P0001';
  end if;
  if not public.is_operating_day(p_date, dl.kitchen_id) then
    raise exception 'kitchen is closed on %', p_date using errcode = 'P0001';
  end if;
  if exists (select 1 from public.deliveries
              where subscription_id = s.id and delivery_date = p_date and slot = dl.slot) then
    raise exception 'there is already a % meal on %', dl.slot, p_date using errcode = 'P0001';
  end if;

  -- Past the cutoff (e.g. today) the kitchen list is already locked, so lock this meal too.
  update public.deliveries
     set delivery_date = p_date,
         status = case when public.is_before_cutoff(p_date) then 'scheduled' else 'locked' end::public.delivery_status
   where id = p_delivery;

  update public.subscriptions
     set end_date = (select max(delivery_date) from public.deliveries
                      where subscription_id = s.id and status <> 'cancelled')
   where id = s.id;

  perform public.log_activity(s.user_id, 'delivery', dl.id, 'moved',
    jsonb_build_object('date', dl.delivery_date, 'slot', dl.slot),
    jsonb_build_object('date', p_date, 'slot', dl.slot));
  return jsonb_build_object('from', dl.delivery_date, 'to', p_date);
end;
$$;

-- Saturdays off (Mon–Fri plan): only changes where future make-up meals land.
-- Saturday meals already on the plan stay; move or skip them by hand.
create or replace function public.admin_set_saturdays_off(p_sub uuid, p_off boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare s public.subscriptions;
begin
  if not public.has_permission('subscriptions.write') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.subscriptions
     set excluded_weekdays = case when p_off
           then array(select distinct x from unnest(excluded_weekdays || 6::smallint) x order by x)
           else array_remove(excluded_weekdays, 6::smallint) end
   where id = p_sub
  returning * into s;
  if s.id is null then raise exception 'plan not found'; end if;
  perform public.log_activity(s.user_id, 'subscription', p_sub, case when p_off then 'saturdays_off' else 'saturdays_on' end, null, null);
end;
$$;

revoke all on function public.admin_move_delivery(uuid, date) from public, anon;
revoke all on function public.admin_set_saturdays_off(uuid, boolean) from public, anon;
grant execute on function public.admin_move_delivery(uuid, date), public.admin_set_saturdays_off(uuid, boolean) to authenticated;
