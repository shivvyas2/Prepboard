-- The tracker sync runs every 5 minutes instead of every 15 (applied to the live project on 2026-12-06).
select cron.alter_job((select jobid from cron.job where jobname = 'pb-job-sync'), schedule := '*/5 * * * *');
