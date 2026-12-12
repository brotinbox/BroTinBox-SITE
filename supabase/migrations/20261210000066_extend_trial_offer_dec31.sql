-- Extend the ₹219 trial opening offer to 31 Dec 2026 (was 10 Dec).
-- Regular trial prices (₹309 non-veg / ₹279 veg) return at 00:00 IST 1 Jan 2027.
update public.pricing_rules
   set effective_from = '2027-01-01 00:00:00+05:30'
 where plan_type = 'trial'
   and box_size = 'regular'
   and effective_from = '2026-12-11 00:00:00+05:30'
   and ((diet = 'non_veg' and price_per_meal = 309) or (diet = 'veg' and price_per_meal = 279));

-- Banner + struck-through prices end at the same moment.
update public.site_settings
   set value = jsonb_set(value, '{ends_at}', '"2027-01-01T00:00:00+05:30"')
 where key = 'trial_offer';
