alter table public.classes
  add column if not exists description text not null default '';
