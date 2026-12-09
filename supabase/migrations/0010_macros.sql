-- Macros (carbs / protein / fat) alongside the existing daily calorie totals.
--
-- daily_nutrition gains three nullable gram columns: null = "not known" (rows written before
-- macros were read), never 0-as-unknown. MFP stays the source of truth; this is a copy for
-- trends and connector reviews.
alter table daily_nutrition
  add column if not exists carbs_g   numeric(6,1) check (carbs_g   >= 0 and carbs_g   < 5000),
  add column if not exists protein_g numeric(6,1) check (protein_g >= 0 and protein_g < 5000),
  add column if not exists fat_g     numeric(6,1) check (fat_g     >= 0 and fat_g     < 5000);

-- Per-meal breakdown, for connector analytics only (the app writes it but never displays it).
-- Health Connect only knows breakfast/lunch/dinner/snack, so MFP's six meals fold into four:
-- anything that isn't breakfast, lunch or dinner is 'snack'. One row per (user, date, meal).
create table if not exists meal_nutrition (
  user_id   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date      date not null,
  meal      text not null check (meal in ('breakfast', 'lunch', 'dinner', 'snack')),
  kcal      integer not null check (kcal >= 0 and kcal < 20000),
  carbs_g   numeric(6,1) not null check (carbs_g   >= 0 and carbs_g   < 5000),
  protein_g numeric(6,1) not null check (protein_g >= 0 and protein_g < 5000),
  fat_g     numeric(6,1) not null check (fat_g     >= 0 and fat_g     < 5000),
  updated_at timestamptz not null default now(),
  primary key (user_id, date, meal)
);
alter table meal_nutrition enable row level security;
create policy "own rows" on meal_nutrition for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

create trigger meal_nutrition_set_updated_at before update on meal_nutrition
  for each row execute function set_updated_at();
