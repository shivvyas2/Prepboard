-- Each tracker user's Google connections, held by Composio. Owners may read their own rows;
-- only the job-sync edge function (service role) writes them.
create table if not exists public.pb_connections (
  user_id      uuid not null references auth.users (id) on delete cascade,
  composio_id  text not null,                       -- Composio connected account id; also the `account` on events and signals
  toolkit      text not null check (toolkit in ('gmail','googlecalendar')),
  status       text not null default 'pending' check (status in ('pending','active','error')),
  synced_once  boolean not null default false,      -- first sync reads 90 days of mail, later ones 14
  created_at   timestamptz not null default now(),
  primary key (user_id, composio_id)
);
alter table public.pb_connections enable row level security;
drop policy if exists pb_connections_read_own on public.pb_connections;
create policy pb_connections_read_own on public.pb_connections
  for select using (user_id = auth.uid());
