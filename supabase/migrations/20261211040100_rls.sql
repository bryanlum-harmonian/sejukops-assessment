-- Row Level Security: deny by default, scope by auth identity + role + branch.
-- Helper functions avoid recursive policy queries on profiles.

create or replace function public.current_profile()
returns public.profiles
language sql
stable
security definer
set search_path = public, pg_temp
as $$ select * from public.profiles where id = auth.uid() and active = true $$;

create or replace function public.auth_role()
returns public.user_role
language sql
stable
security definer
set search_path = public, pg_temp
as $$ select role from public.profiles where id = auth.uid() and active = true $$;

create or replace function public.auth_branch_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$ select branch_id from public.profiles where id = auth.uid() and active = true $$;

create or replace function public.auth_all_branches()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$ select coalesce(all_branches, false) from public.profiles where id = auth.uid() and active = true $$;

/** True when the caller's branch scope includes the given order's branch. */
create or replace function public.order_in_scope(p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.orders o
    join public.profiles p on p.id = auth.uid() and p.active = true
    where o.id = p_order_id
      and (
        p.all_branches = true
        or (p.role in ('admin', 'manager') and o.branch_id = p.branch_id)
        or (p.role = 'technician' and o.assigned_technician_id = p.id)
      )
  );
$$;

create or replace function public.order_branch_in_scope(p_branch_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.active = true
      and (p.all_branches = true or p.branch_id = p_branch_id)
  );
$$;

revoke all on function public.current_profile() from public, anon;
revoke all on function public.auth_role() from public, anon;
revoke all on function public.auth_branch_id() from public, anon;
revoke all on function public.auth_all_branches() from public, anon;
revoke all on function public.order_in_scope(uuid) from public, anon;
revoke all on function public.order_branch_in_scope(uuid) from public, anon;
grant execute on function public.current_profile() to authenticated;
grant execute on function public.auth_role() to authenticated;
grant execute on function public.auth_branch_id() to authenticated;
grant execute on function public.auth_all_branches() to authenticated;
grant execute on function public.order_in_scope(uuid) to authenticated;
grant execute on function public.order_branch_in_scope(uuid) to authenticated;

alter table public.profiles enable row level security;
alter table public.orders enable row level security;
alter table public.service_completions enable row level security;
alter table public.job_attachments enable row level security;
alter table public.reviews enable row level security;
alter table public.order_events enable row level security;
alter table public.notifications enable row level security;
alter table public.payments enable row level security;
alter table public.review_flags enable row level security;
alter table public.branches enable row level security;
alter table public.service_types enable row level security;

-- branches: any authenticated active user can read active reference data
drop policy if exists branches_select on public.branches;
create policy branches_select on public.branches for select to authenticated
  using (active = true and exists (select 1 from public.profiles p where p.id = auth.uid() and p.active = true));

-- service_types: same reference visibility
drop policy if exists service_types_select on public.service_types;
create policy service_types_select on public.service_types for select to authenticated
  using (active = true and exists (select 1 from public.profiles p where p.id = auth.uid() and p.active = true));

-- profiles:
--  * self read always
--  * manager/admin may see active profiles in scope (minimal directory)
--  * technician may see own profile only (directory view exposed via RPC)
--  * no self-update of role/scope: users may only edit display_name; privileged
--    columns are protected by the prevent_profile_escalation trigger below.
drop policy if exists profiles_select_self on public.profiles;
create policy profiles_select_self on public.profiles for select to authenticated
  using (id = auth.uid());

drop policy if exists profiles_select_scope on public.profiles;
create policy profiles_select_scope on public.profiles for select to authenticated
  using (
    public.auth_role() in ('admin', 'manager')
    and active = true
    and (public.auth_all_branches() or branch_id = public.auth_branch_id())
  );

drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self on public.profiles for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- Column-level privilege: workflow role/scope can never be self-assigned.
create or replace function public.prevent_profile_escalation()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.id = auth.uid() then
    new.role := old.role;
    new.branch_id := old.branch_id;
    new.all_branches := old.all_branches;
    new.active := old.active;
  end if;
  return new;
end;
$$;

revoke all on function public.prevent_profile_escalation() from public, anon;

drop trigger if exists profiles_prevent_escalation on public.profiles;
create trigger profiles_prevent_escalation
  before update on public.profiles
  for each row execute function public.prevent_profile_escalation();

-- orders: visible in scope; no direct writes (RPC only)
drop policy if exists orders_select_scope on public.orders;
create policy orders_select_scope on public.orders for select to authenticated
  using (
    public.auth_role() in ('admin', 'manager') and public.order_branch_in_scope(branch_id)
    or public.auth_role() = 'technician' and assigned_technician_id = auth.uid()
  );

-- completion: visible with order
drop policy if exists completions_select_scope on public.service_completions;
create policy completions_select_scope on public.service_completions for select to authenticated
  using (public.order_in_scope(order_id));

-- attachments: visible with order
drop policy if exists attachments_select_scope on public.job_attachments;
create policy attachments_select_scope on public.job_attachments for select to authenticated
  using (public.order_in_scope(order_id));

-- reviews: visible with order
drop policy if exists reviews_select_scope on public.reviews;
create policy reviews_select_scope on public.reviews for select to authenticated
  using (public.order_in_scope(order_id));

-- events: admins/managers in scope; technician only own job and filtered via DAL
drop policy if exists events_select_scope on public.order_events;
create policy events_select_scope on public.order_events for select to authenticated
  using (
    public.order_in_scope(order_id)
    and (public.auth_role() in ('admin', 'manager') or public.auth_role() = 'technician')
  );

-- notifications: recipient only; manager job alerts use recipient_user_id
drop policy if exists notifications_select_recipient on public.notifications;
create policy notifications_select_recipient on public.notifications for select to authenticated
  using (
    recipient_user_id = auth.uid()
    or (public.auth_role() in ('admin', 'manager') and public.order_in_scope(order_id))
  );

-- Notification read/open state changes go through mark_notification_read RPC;
-- no direct table UPDATE privilege is granted.

-- payments/flags: scoped read only
drop policy if exists payments_select_scope on public.payments;
create policy payments_select_scope on public.payments for select to authenticated
  using (public.order_in_scope(order_id));

drop policy if exists flags_select_scope on public.review_flags;
create policy flags_select_scope on public.review_flags for select to authenticated
  using (public.order_in_scope(order_id));

-- ---------- Storage policies: private job-evidence bucket ----------
-- Object path convention: orders/<order_uuid>/<random_uuid>.<ext>
drop policy if exists storage_evidence_select on storage.objects;
create policy storage_evidence_select on storage.objects for select to authenticated
  using (
    bucket_id = 'job-evidence'
    and public.order_in_scope((split_part(name, '/', 2))::uuid)
  );

drop policy if exists storage_evidence_insert on storage.objects;
create policy storage_evidence_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'job-evidence'
    and public.auth_role() = 'technician'
    and exists (
      select 1 from public.orders o
      where o.id = (split_part(name, '/', 2))::uuid
        and o.assigned_technician_id = auth.uid()
        and o.status = 'in_progress'
    )
  );

drop policy if exists storage_evidence_delete on storage.objects;
create policy storage_evidence_delete on storage.objects for delete to authenticated
  using (
    bucket_id = 'job-evidence'
    and owner = auth.uid()
    and exists (
      select 1 from public.orders o
      where o.id = (split_part(name, '/', 2))::uuid
        and o.assigned_technician_id = auth.uid()
        and o.status = 'in_progress'
    )
  );

-- No UPDATE on storage objects: prevents overwrite/renaming attacks.