-- Employment tracker site: interviews found in Google Calendar, job mail signals from Gmail,
-- how far each role got, and sync health. Written by the job-sync edge function and read by
-- the tracker site. The sync never writes pb_roles.

-- ---------- calendar interviews ----------
create table if not exists public.pb_events (
  user_id          uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id               text not null,                  -- Google Calendar event id
  account          text not null default '',       -- which connected Google account
  role_id          text not null default '',       -- matched pb_roles id, '' = unmatched
  title            text not null default '',
  starts_at        timestamptz not null,
  ends_at          timestamptz not null,
  meeting_link     text not null default '',
  location         text not null default '',
  organizer_domain text not null default '',
  matched_by       text not null default '',       -- 'domain' | 'name' | 'keyword'
  updated_at       timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists pb_events_user_starts on public.pb_events (user_id, starts_at);

-- ---------- job mail signals (subject and sender domain only, never a body) ----------
create table if not exists public.pb_signals (
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id          text not null,                       -- Gmail message id
  account     text not null default '',
  role_id     text not null default '',
  kind        text not null default 'other'
              check (kind in ('received','rejected','assessment','interview','other')),
  subject     text not null default '',
  from_domain text not null default '',
  received_at timestamptz not null default now(),
  confidence  text not null default 'low' check (confidence in ('high','low')),
  accepted    boolean not null default false,
  dismissed   boolean not null default false,
  primary key (user_id, id)
);
create index if not exists pb_signals_user_received on public.pb_signals (user_id, received_at desc);

-- ---------- furthest stage per role (a rejected role becomes Closed and loses how far it got) ----------
create table if not exists public.pb_role_track (
  user_id             uuid not null default auth.uid() references auth.users (id) on delete cascade,
  role_id             text not null,
  furthest_stage      text not null default 'Applied'
                      check (furthest_stage in ('Saved','Applied','Recruiter','Technical','Onsite','Offer')),
  first_response_at   timestamptz,
  first_response_kind text not null default '',
  primary key (user_id, role_id)
);

-- ---------- sync health ----------
create table if not exists public.pb_sync_state (
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  source      text not null check (source in ('calendar','gmail')),
  account     text not null default '',
  last_run_at timestamptz,
  last_ok_at  timestamptz,
  last_error  text not null default '',
  primary key (user_id, source, account)
);

alter table public.pb_events     enable row level security;
alter table public.pb_signals    enable row level security;
alter table public.pb_role_track enable row level security;
alter table public.pb_sync_state enable row level security;

drop policy if exists pb_events_own on public.pb_events;
create policy pb_events_own on public.pb_events
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists pb_signals_own on public.pb_signals;
create policy pb_signals_own on public.pb_signals
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists pb_role_track_own on public.pb_role_track;
create policy pb_role_track_own on public.pb_role_track
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists pb_sync_state_own on public.pb_sync_state;
create policy pb_sync_state_own on public.pb_sync_state
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());
