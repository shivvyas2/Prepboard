-- Rows the sync owns are read-only to their owner, so a user cannot forge interviews or clear the
-- sync throttle. Owners may still accept, dismiss or re-assign an email finding, and keep
-- pb_role_track (their own furthest-stage record, which the site writes when a suggestion is accepted).
drop policy if exists pb_events_own on public.pb_events;
create policy pb_events_read_own on public.pb_events for select using (user_id = auth.uid());

drop policy if exists pb_sync_state_own on public.pb_sync_state;
create policy pb_sync_state_read_own on public.pb_sync_state for select using (user_id = auth.uid());

drop policy if exists pb_signals_own on public.pb_signals;
create policy pb_signals_read_own on public.pb_signals for select using (user_id = auth.uid());
create policy pb_signals_update_own on public.pb_signals for update using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke insert, update, delete on public.pb_signals from authenticated, anon;
grant update (accepted, dismissed, role_id) on public.pb_signals to authenticated;
revoke insert, update, delete on public.pb_events, public.pb_sync_state, public.pb_connections from authenticated, anon;
