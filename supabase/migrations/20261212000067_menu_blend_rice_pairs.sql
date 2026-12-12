-- =============================================================================
-- BroTin Box · 0067 Blend the new dishes into the 30-day menu, add flavoured rice,
-- and give every main ONE fixed carb partner (easy to eat together).
--
--   * 4 new carbs: CB12 Jeera Rice, CB13 Mint Rice, CB14 Lemon Rice, CB15 Tomato Rice
--     (50 g raw rice each; macros/costs are estimates, correct them on /menu/dishes).
--   * Non-veg: 12 mains (NVM1-9, 11-13; NVM10 left out, it is a 3rd garlic chicken),
--     each served 5 times in 30 days, half at lunch, half at dinner.
--   * Veg: 7 mains (VM1-7) on a 7-slot loop, so lunch and dinner alternate.
--   * Carb follows the main (pair table below). All 10 salads rotate (SL7-10 filled in).
--     Protein side and legume unchanged.
--   * Not used: LG7 (0 kcal), the pasta (CB6/VM8), CB2, CB10.
-- Locked meals keep their snapshot; this only changes meals locked after it runs.
-- =============================================================================

-- 1. Flavoured rices ---------------------------------------------------------
insert into public.menu_items
  (code, category, name, description, grams, cooked_state, calories, protein, carbs, fat, fiber, allergens, is_veg, metadata)
values
  ('CB12', 'carb', 'Jeera Rice',
   'Fluffy rice tempered with cumin seeds, a little ghee and fried onion.',
   160, '50 g raw rice · about 160 g cooked', 213, 4.2, 40.5, 3.6, 0.8, '{Dairy}', true,
   '{"raw_qty_g":50,"gas_lpg_g":8,"kitchen_notes":"50 g rice, 3 g ghee, 1 g cumin, 10 g onion. Estimate, confirm."}'),
  ('CB13', 'carb', 'Mint Rice',
   'Rice tossed in a fresh mint, coriander and green chilli paste.',
   165, '50 g raw rice · about 165 g cooked', 215, 4.6, 41.0, 3.4, 1.4, '{}', true,
   '{"raw_qty_g":50,"gas_lpg_g":8,"kitchen_notes":"50 g rice, 3 g oil, 15 g mint, 10 g coriander, onion, ginger-garlic. Estimate, confirm."}'),
  ('CB14', 'carb', 'Lemon Rice',
   'South Indian lemon rice with mustard, curry leaves, chana dal and turmeric.',
   160, '50 g raw rice · about 160 g cooked', 230, 5.4, 43.5, 3.6, 1.2, '{}', true,
   '{"raw_qty_g":50,"gas_lpg_g":8,"kitchen_notes":"50 g rice, 3 g oil, 5 g chana dal, 2 g urad dal, lemon. No peanuts (keeps it allergen-free). Estimate, confirm."}'),
  ('CB15', 'carb', 'Tomato Rice',
   'Rice cooked in a light tomato and onion masala with curry leaves.',
   175, '50 g raw rice · about 175 g cooked', 220, 4.6, 42.5, 3.5, 1.3, '{}', true,
   '{"raw_qty_g":50,"gas_lpg_g":9,"kitchen_notes":"50 g rice, 3 g oil, 50 g tomato, 15 g onion, spices. Estimate, confirm."}')
on conflict (code) do nothing;

-- Costs: the 4 rices plus carbs that have no cost yet (estimates, only fills gaps).
insert into public.menu_item_costs (menu_item_id, cost_per_portion)
select m.id, v.cost
from (values ('CB12', 8.40), ('CB13', 8.80), ('CB14', 8.00), ('CB15', 8.60),
             ('CB7', 7.00), ('CB8', 8.00), ('CB9', 10.00), ('CB11', 9.00)) v(code, cost)
join public.menu_items m on m.code = v.code
on conflict (menu_item_id) do nothing;

-- Cook-book recipes for the rices (kitchen role reads them on /cook-book).
insert into public.dish_recipes (menu_item_id, ingredients, steps, prep_minutes, cook_minutes, equipment, tips)
select m.id, v.ing::jsonb, v.steps::jsonb, 10, 20, 'Heavy pan or pressure cooker, rice washing bowl', v.tips
from (values
  ('CB12',
   '[{"qty":50,"name":"Rice (basmati or seeraga samba)","unit":"g"},{"qty":3,"name":"Ghee","unit":"g"},{"qty":1,"name":"Cumin seeds","unit":"g"},{"qty":10,"name":"Onion, thin sliced","unit":"g"},{"qty":0.5,"name":"Salt","unit":"g"},{"qty":100,"name":"Water","unit":"ml"}]',
   '["Wash rice twice and soak 20 minutes, then drain.","Heat ghee, add cumin and let it splutter, add onion and fry till light golden.","Add rice and salt, stir gently 1 minute.","Add water, cook covered on low till water is absorbed (or 1 whistle).","Rest 5 minutes, fluff with a fork."]',
   'Do not stir after the water goes in, or the grains break.'),
  ('CB13',
   '[{"qty":50,"name":"Rice","unit":"g"},{"qty":3,"name":"Oil","unit":"ml"},{"qty":15,"name":"Mint leaves","unit":"g"},{"qty":10,"name":"Coriander leaves","unit":"g"},{"qty":1,"name":"Green chilli","unit":"pc"},{"qty":10,"name":"Onion","unit":"g"},{"qty":2,"name":"Ginger-garlic paste","unit":"g"},{"qty":0.5,"name":"Salt","unit":"g"},{"qty":100,"name":"Water","unit":"ml"}]',
   '["Wash and soak rice 20 minutes.","Grind mint, coriander and green chilli to a smooth paste.","Heat oil, fry onion and ginger-garlic paste, add the mint paste and cook 2 minutes till raw smell goes.","Add rice, salt and water, cook covered till done (or 1 whistle).","Rest 5 minutes, fluff."]',
   'Cook the paste only 2 minutes so the rice stays green.'),
  ('CB14',
   '[{"qty":50,"name":"Rice","unit":"g"},{"qty":3,"name":"Oil","unit":"ml"},{"qty":1,"name":"Mustard seeds","unit":"g"},{"qty":5,"name":"Chana dal","unit":"g"},{"qty":2,"name":"Urad dal","unit":"g"},{"qty":5,"name":"Curry leaves","unit":"pc"},{"qty":0.3,"name":"Turmeric","unit":"g"},{"qty":10,"name":"Lemon juice","unit":"ml"},{"qty":0.5,"name":"Salt","unit":"g"}]',
   '["Cook rice and spread it to cool so grains stay separate.","Heat oil, add mustard, chana dal, urad dal; fry till dal is golden.","Add curry leaves, green chilli and turmeric, switch off the flame.","Add salt and lemon juice, then mix in the rice gently."]',
   'No peanuts, keep the dish allergen-free. Add lemon only after the flame is off, or it turns bitter.'),
  ('CB15',
   '[{"qty":50,"name":"Rice","unit":"g"},{"qty":3,"name":"Oil","unit":"ml"},{"qty":50,"name":"Tomato, chopped","unit":"g"},{"qty":15,"name":"Onion","unit":"g"},{"qty":2,"name":"Ginger-garlic paste","unit":"g"},{"qty":0.5,"name":"Chilli powder","unit":"g"},{"qty":0.3,"name":"Turmeric","unit":"g"},{"qty":0.5,"name":"Salt","unit":"g"},{"qty":95,"name":"Water","unit":"ml"}]',
   '["Wash and soak rice 20 minutes.","Heat oil, fry onion and ginger-garlic paste.","Add tomato, chilli powder, turmeric and salt; cook till tomato is mushy.","Add rice and water, cook covered (or 1 whistle).","Rest 5 minutes, fluff."]',
   'Use 5 ml less water than plain rice, the tomato adds moisture.')
) v(code, ing, steps, tips)
join public.menu_items m on m.code = v.code
on conflict (menu_item_id) do nothing;

-- 1b. Fill in the 4 new salads (were 0 kcal / ₹0). 100 g each, estimates.
update public.menu_items m
   set description = v.descr, calories = v.kcal, protein = v.p, carbs = v.c, fat = v.f, fiber = v.fib
  from (values
    ('SL7',  'Diced tomato and onion with coriander, lemon and crushed pepper.',                22, 1.0,  4.6, 0.2, 1.4),
    ('SL8',  'Grated white radish and carrot with lemon, coriander and a pinch of salt.',       20, 0.8,  4.2, 0.1, 1.8),
    ('SL9',  'Apple, cucumber, carrot and pomegranate with lemon and chaat masala.',            45, 0.6, 10.8, 0.2, 2.2),
    ('SL10', 'Green gram sprouts with onion, tomato, cucumber, lemon and coriander.',           45, 3.2,  7.5, 0.3, 2.0)
  ) v(code, descr, kcal, p, c, f, fib)
 where m.code = v.code and m.calories = 0;

update public.menu_item_costs mc
   set cost_per_portion = v.cost
  from (values ('SL7', 3.80), ('SL8', 4.00), ('SL9', 10.00), ('SL10', 6.00)) v(code, cost)
  join public.menu_items m on m.code = v.code
 where mc.menu_item_id = m.id and mc.cost_per_portion = 0;

insert into public.dish_recipes (menu_item_id, ingredients, steps, prep_minutes, cook_minutes, equipment, tips)
select m.id, v.ing::jsonb, v.steps::jsonb, 10, 0, 'Chopping board, knife, grater, mixing bowl', v.tips
from (values
  ('SL7',
   '[{"qty":75,"name":"Tomato, diced","unit":"g"},{"qty":20,"name":"Onion, fine chopped","unit":"g"},{"qty":3,"name":"Coriander leaves","unit":"g"},{"qty":3,"name":"Lemon juice","unit":"ml"},{"qty":0.3,"name":"Salt","unit":"g"},{"qty":0.2,"name":"Pepper","unit":"g"}]',
   '["Dice firm tomatoes, remove the watery seeds.","Mix with onion and coriander.","Add salt, pepper and lemon just before packing."]',
   'Salt only at packing time, or the tomato goes watery.'),
  ('SL8',
   '[{"qty":70,"name":"White radish, grated","unit":"g"},{"qty":25,"name":"Carrot, grated","unit":"g"},{"qty":3,"name":"Coriander leaves","unit":"g"},{"qty":3,"name":"Lemon juice","unit":"ml"},{"qty":0.3,"name":"Salt","unit":"g"}]',
   '["Peel and grate radish and carrot.","Squeeze out a little radish water.","Mix with coriander, salt and lemon."]',
   'Squeezing the radish takes away the sharp smell.'),
  ('SL9',
   '[{"qty":30,"name":"Apple, diced","unit":"g"},{"qty":30,"name":"Cucumber, diced","unit":"g"},{"qty":20,"name":"Carrot, diced","unit":"g"},{"qty":15,"name":"Pomegranate seeds","unit":"g"},{"qty":3,"name":"Lemon juice","unit":"ml"},{"qty":0.5,"name":"Chaat masala","unit":"g"}]',
   '["Dice apple last and toss it in lemon straight away so it does not brown.","Mix with cucumber, carrot and pomegranate.","Sprinkle chaat masala."]',
   'Cut the apple last, it browns fast.'),
  ('SL10',
   '[{"qty":60,"name":"Green gram sprouts","unit":"g"},{"qty":15,"name":"Onion","unit":"g"},{"qty":15,"name":"Tomato","unit":"g"},{"qty":10,"name":"Cucumber","unit":"g"},{"qty":3,"name":"Lemon juice","unit":"ml"},{"qty":0.3,"name":"Salt","unit":"g"}]',
   '["Rinse sprouts well; blanch 1 minute if they smell raw.","Mix with chopped onion, tomato and cucumber.","Add salt and lemon at packing."]',
   'Never on the same box as a sprouts legume or Avil Sprout Mix (the rotation already avoids it).')
) v(code, ing, steps, tips)
join public.menu_items m on m.code = v.code
on conflict (menu_item_id) do nothing;

-- 2. New 30-day rotation (main + its paired carb + salad) ---------------------
with pair(main_code, carb_code) as (values
  -- non-veg: gravy/creamy -> rice, dry -> dosa/chapati
  ('NVM1',  'CB9'),   -- Green Mint Chicken      + Oats Adai
  ('NVM2',  'CB13'),  -- Lemon Pepper Chicken    + Mint Rice
  ('NVM3',  'CB11'),  -- Pepper Chicken Steak    + Sweet Potato
  ('NVM4',  'CB3'),   -- Shredded Pepper Chicken + Avil Sprout Mix
  ('NVM5',  'CB5'),   -- Spicy Garlic Chicken    + Millet Dosa
  ('NVM6',  'CB14'),  -- Grilled Mackerel        + Lemon Rice
  ('NVM7',  'CB7'),   -- Garlic Chicken Roast    + Wheat Rava Dosa
  ('NVM8',  'CB12'),  -- Creamy Chicken          + Jeera Rice
  ('NVM9',  'CB15'),  -- Tawa Roasted Chicken    + Tomato Rice
  ('NVM11', 'CB8'),   -- Deccan Spice Chicken    + Oats Idli
  ('NVM12', 'CB4'),   -- Coastal Coconut Chicken + Oats Dosa
  ('NVM13', 'CB1'),   -- Chicken Patties         + Chapati
  -- veg
  ('VM1', 'CB13'),    -- Tandoori Paneer Tikka   + Mint Rice
  ('VM2', 'CB12'),    -- Fresh Mint Paneer       + Jeera Rice
  ('VM3', 'CB15'),    -- Caramel Onion Paneer    + Tomato Rice
  ('VM4', 'CB14'),    -- Tandoori Tofu Tikka     + Lemon Rice
  ('VM5', 'CB4'),     -- Fresh Mint Tofu         + Oats Dosa
  ('VM6', 'CB1'),     -- Creamy Mushroom         + Chapati
  ('VM7', 'CB7')      -- Smashed Soya Bowl       + Wheat Rava Dosa
),
-- 60 slots per diet: s even = lunch, odd = dinner, day = s/2 + 1.
-- Non-veg shifts by one every 12 slots so each main lands at lunch AND dinner.
slots as (
  select d.diet, (s / 2 + 1)::smallint as day_number,
         (case when s % 2 = 0 then 'lunch' else 'dinner' end)::public.meal_slot as slot,
         case when d.diet = 'non_veg'
           then (array['NVM1','NVM8','NVM3','NVM6','NVM2','NVM12','NVM4','NVM9','NVM5','NVM11','NVM13','NVM7'])[(s + s / 12) % 12 + 1]
           else (array['VM1','VM5','VM3','VM6','VM2','VM7','VM4'])[s % 7 + 1]
         end as main_code,
         -- All 10 salads, 6 times each (3 lunch, 3 dinner). Orders chosen so a box never has
         -- Tomato Salad + Tomato Rice, Sprouts Salad + sprouts legume/Avil, Carrot Coconut +
         -- Coconut Chicken, or a veg curd with the same vegetable as the salad.
         case when d.diet = 'non_veg'
           then (array['SL9','SL10','SL1','SL6','SL5','SL7','SL4','SL3','SL2','SL8'])[(s + 5 * (s / 10)) % 10 + 1]
           else (array['SL1','SL7','SL8','SL6','SL4','SL9','SL10','SL2','SL3','SL5'])[(s + s / 10) % 10 + 1]
         end as salad_code
  from (values ('non_veg'::public.diet_type), ('veg'::public.diet_type)) d(diet),
       generate_series(0, 59) s
)
update public.menu_rotation r
   set main_id = m.id,
       carb_id = c.id,
       salad_id = sl.id,
       name = 'Day ' || r.day_number || ': ' || m.name || ' Box'
  from slots
  join pair p on p.main_code = slots.main_code
  join public.menu_items m on m.code = slots.main_code
  join public.menu_items c on c.code = p.carb_code
  join public.menu_items sl on sl.code = slots.salad_code
 where r.kitchen_id = public.default_kitchen_id()
   and r.diet = slots.diet and r.day_number = slots.day_number and r.slot = slots.slot;

-- Sanity: 60 rows per diet, no day with the same main at lunch and dinner.
do $$
begin
  if (select count(*) from public.menu_rotation r join public.menu_items m on m.id = r.main_id
       where r.kitchen_id = public.default_kitchen_id()
         and m.code in ('NVM1','NVM2','NVM3','NVM4','NVM5','NVM6','NVM7','NVM8','NVM9','NVM11','NVM12','NVM13',
                        'VM1','VM2','VM3','VM4','VM5','VM6','VM7')) <> 120 then
    raise exception 'rotation not fully rewritten';
  end if;
  if exists (select 1 from public.menu_rotation l join public.menu_rotation d
              on d.day_number = l.day_number and d.diet = l.diet and d.kitchen_id = l.kitchen_id
             where l.slot = 'lunch' and d.slot = 'dinner' and l.main_id = d.main_id) then
    raise exception 'same main at lunch and dinner';
  end if;
  if exists (select 1 from public.menu_rotation l join public.menu_rotation d
              on d.day_number = l.day_number and d.diet = l.diet and d.kitchen_id = l.kitchen_id
             where l.slot = 'lunch' and d.slot = 'dinner' and l.salad_id = d.salad_id) then
    raise exception 'same salad at lunch and dinner';
  end if;
  if exists (select 1 from public.menu_rotation r
               join public.menu_items sl on sl.id = r.salad_id
               join public.menu_items c on c.id = r.carb_id
               join public.menu_items lg on lg.id = r.legume_id
               join public.menu_items mn on mn.id = r.main_id
               join public.menu_items ps on ps.id = r.protein_side_id
              where (sl.code = 'SL7' and c.code = 'CB15')
                 or (sl.code = 'SL10' and (lg.code in ('LG2','LG3') or c.code = 'CB3'))
                 or (sl.code = 'SL5' and mn.code = 'NVM12')
                 or (ps.code, sl.code) in (('CD1','SL6'), ('CD3','SL5'), ('CD5','SL4'), ('CD6','SL1'))) then
    raise exception 'salad clashes with another item in the box';
  end if;
end $$;
