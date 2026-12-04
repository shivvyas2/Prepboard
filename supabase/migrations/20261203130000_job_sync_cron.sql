-- Runs the tracker sync every 15 minutes. The shared secret is read from Supabase Vault
-- (name: job_sync_secret) at run time, so it never appears in this file or in cron.job.
-- Until that Vault secret exists the job does nothing.
create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.pb_run_job_sync() returns void
language plpgsql security definer set search_path = public, extensions, vault as $$
declare secret text;
begin
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'job_sync_secret' limit 1;
  if secret is null then return; end if;
  perform net.http_post(
    url := 'https://hcmktqjkwsbzfndkflkc.supabase.co/functions/v1/job-sync',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-secret', secret),
    body := '{"action":"cron"}'::jsonb,
    timeout_milliseconds := 120000);
end $$;
revoke all on function public.pb_run_job_sync() from public, anon, authenticated;

select cron.unschedule('pb-job-sync') where exists (select 1 from cron.job where jobname = 'pb-job-sync');
select cron.schedule('pb-job-sync', '*/15 * * * *', 'select public.pb_run_job_sync()');
