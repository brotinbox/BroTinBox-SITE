-- BroTin Box · 0069 New dish group "fruit". Run this ALONE first: Postgres cannot use
-- a new enum value in the same run that adds it. Then run 0070.
alter type public.menu_category add value if not exists 'fruit';
