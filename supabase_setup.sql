-- Run in the Task Buddy Supabase project's SQL Editor.
begin;
create table if not exists public.task_buddy_workspaces (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 0 check (revision >= 0),
  state jsonb not null default '{}'::jsonb check (jsonb_typeof(state) = 'object'),
  updated_at timestamptz not null default now()
);
alter table public.task_buddy_workspaces enable row level security;
revoke all on public.task_buddy_workspaces from public, anon, authenticated;
grant select, insert, update on public.task_buddy_workspaces to authenticated;
drop policy if exists task_buddy_read_own on public.task_buddy_workspaces;
drop policy if exists task_buddy_insert_own on public.task_buddy_workspaces;
drop policy if exists task_buddy_update_own on public.task_buddy_workspaces;
create policy task_buddy_read_own on public.task_buddy_workspaces
  for select to authenticated using ((select auth.uid()) = user_id);
create policy task_buddy_insert_own on public.task_buddy_workspaces
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy task_buddy_update_own on public.task_buddy_workspaces
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
notify pgrst, 'reload schema';
commit;
