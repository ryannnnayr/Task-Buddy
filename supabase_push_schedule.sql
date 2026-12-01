-- Run after deploying task-buddy-push and creating both Vault secrets described in README.md.
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

do $$
begin
  if (select count(distinct name) from vault.decrypted_secrets
      where name in ('task_buddy_project_url','task_buddy_cron_secret')) <> 2 then
    raise exception 'Create the Task Buddy project URL and scheduler secret in Vault first.';
  end if;
end;
$$;

select cron.schedule('task-buddy-due-alerts', '* * * * *', $job$
  select net.http_post(
    url := rtrim((select decrypted_secret from vault.decrypted_secrets where name='task_buddy_project_url'),'/') ||
      '/functions/v1/task-buddy-push',
    headers := jsonb_build_object(
      'Content-Type','application/json',
      'Authorization','Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='task_buddy_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 110000
  );
$job$);
