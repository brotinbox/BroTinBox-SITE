-- BroTin Box · 0063 Nava India stays open with a ₹40 delivery fee per delivery day.
-- Checkout reads delivery_fee per zone, so later (phase 3) areas just set their own fee.
-- Existing paid orders are not touched: their fee was frozen on the order.
update public.delivery_zones
set delivery_fee = 40,
    description = 'Nava India & Hindusthan College side (13.5 km) • Daily insulated delivery • ₹40 delivery fee per day'
where area = 'Nava India' and pincode in ('641028', '641004');

select pincode, area, tier, delivery_fee, is_active from public.delivery_zones order by distance_km;
