-- Additive display preference. Existing countries retain their hero eligibility.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';
ALTER TABLE public.countries ADD COLUMN show_in_home_hero boolean NOT NULL DEFAULT true;
