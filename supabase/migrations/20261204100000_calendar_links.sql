-- Calendars added by link (.ics): Apple iCloud, Outlook, or any calendar that can be shared as an address.
-- The connection row is readable by its owner like the Google ones; the address itself is a secret
-- (anyone holding it can read the calendar), so it lives in a table only the job-sync function can read.
alter table public.pb_connections drop constraint if exists pb_connections_toolkit_check;
alter table public.pb_connections add constraint pb_connections_toolkit_check check (toolkit in ('gmail','googlecalendar','ics'));
alter table public.pb_connections add column if not exists label text not null default '';

create table if not exists public.pb_calendar_links (
  user_id     uuid not null,
  composio_id text not null,
  url         text not null,
  created_at  timestamptz not null default now(),
  primary key (user_id, composio_id),
  foreign key (user_id, composio_id) references public.pb_connections (user_id, composio_id) on delete cascade
);
alter table public.pb_calendar_links enable row level security;
-- No policies on purpose: signed-in users cannot read or write this table, only the service role can.
revoke all on public.pb_calendar_links from anon, authenticated;
