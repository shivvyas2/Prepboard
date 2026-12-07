-- Phones that want push notifications from the tracker. A user manages their own rows from the app;
-- the job-sync function (service role) reads them to send, and removes tokens Apple says are gone.
create table if not exists public.pb_device_tokens (
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  token        text not null check (token ~ '^[0-9a-f]{64,200}$'),
  environment  text not null default 'production' check (environment in ('sandbox','production')),
  updated_at   timestamptz not null default now(),
  primary key (user_id, token)
);
alter table public.pb_device_tokens enable row level security;
drop policy if exists pb_device_tokens_own on public.pb_device_tokens;
create policy pb_device_tokens_own on public.pb_device_tokens
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());
