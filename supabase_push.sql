-- Optional migration. Keeps the existing task_buddy_workspaces table and its contents intact.
begin;
create table if not exists public.task_buddy_push_deliveries (
  user_id uuid not null references auth.users(id) on delete cascade,
  item_id text not null,
  due_at text not null,
  endpoint text not null,
  leased_at timestamptz not null default now(),
  done boolean not null default false,
  attempts int not null default 1,
  primary key (user_id,item_id,due_at,endpoint)
);
alter table public.task_buddy_push_deliveries enable row level security;
revoke all on public.task_buddy_push_deliveries from public, anon, authenticated;
grant select, insert, update, delete on public.task_buddy_push_deliveries to service_role;

create or replace function public.claim_task_buddy_push()
returns table (user_id uuid, item_id text, due_at text, endpoint text, subscription jsonb)
language sql
set search_path = public
as $$
  with candidates as materialized (
    select distinct on (w.user_id, item->>'id', item->>'dueAt', sub->>'endpoint')
      w.user_id, item->>'id' as item_id, item->>'dueAt' as due_at, sub->>'endpoint' as endpoint, sub as subscription
    from public.task_buddy_workspaces as w
    cross join lateral jsonb_array_elements(case when jsonb_typeof(w.state->'items') = 'array'
      then w.state->'items' else '[]'::jsonb end) as items(item)
    cross join lateral jsonb_array_elements(case when jsonb_typeof(w.state->'prefs'->'subscriptions') = 'array'
      then w.state->'prefs'->'subscriptions' else '[]'::jsonb end) as subs(sub)
    where w.state->'prefs'->'push' = 'true'::jsonb
      and item->>'completedAt' is null
      and item->>'id' ~ '^[a-zA-Z0-9-]{1,50}$'
      and item->>'dueAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$'
      and item->>'dueAt' <= to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      and length(sub->>'endpoint') between 8 and 1000
      and jsonb_typeof(sub->'keys') = 'object'
  ), selected as (
    select c.* from candidates c
    left join public.task_buddy_push_deliveries d using (user_id,item_id,due_at,endpoint)
    where d.user_id is null or (not d.done and d.attempts < 6 and d.leased_at < now()-interval '5 minutes')
    order by c.due_at
    limit 20
  ), claimed as (
    insert into public.task_buddy_push_deliveries as d (user_id,item_id,due_at,endpoint)
    select s.user_id,s.item_id,s.due_at,s.endpoint from selected s
    on conflict (user_id,item_id,due_at,endpoint) do update
      set leased_at=now(), attempts=d.attempts+1
      where not d.done and d.attempts < 6 and d.leased_at < now()-interval '5 minutes'
    returning d.user_id,d.item_id,d.due_at,d.endpoint
  )
  select q.user_id,q.item_id,q.due_at,q.endpoint,s.subscription
  from claimed q join selected s using (user_id,item_id,due_at,endpoint);
$$;
revoke all on function public.claim_task_buddy_push() from public, anon, authenticated;
grant select on public.task_buddy_workspaces to service_role;
grant execute on function public.claim_task_buddy_push() to service_role;
commit;
