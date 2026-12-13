-- Read models for admin directory, manager metrics, and controlled AI retrieval.
-- All are security definer with explicit auth checks and return only necessary fields.

/** Active technicians in caller scope (admin/manager only). */
create or replace function public.list_technicians()
returns table (id uuid, display_name text, branch_id uuid, branch_name text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_caller public.profiles;
begin
  v_caller := public.require_caller();
  if v_caller.role not in ('admin', 'manager') then
    perform public.rpc_error('FORBIDDEN', 'Technician directory is restricted.');
  end if;
  return query
    select p.id, p.display_name, p.branch_id, b.name
    from public.profiles p
    join public.branches b on b.id = p.branch_id
    where p.role = 'technician' and p.active = true
      and (v_caller.all_branches or p.branch_id = v_caller.branch_id)
    order by p.display_name, p.id;
end;
$$;

/** Scoped order search for admin list. */
create or replace function public.search_orders(
  p_status public.order_status default null,
  p_branch_id uuid default null,
  p_search text default null,
  p_limit integer default 25,
  p_offset integer default 0
)
returns table (
  id uuid,
  order_no text,
  customer_name text,
  service_type text,
  status public.order_status,
  quoted_price_sen bigint,
  assigned_technician_name text,
  branch_id uuid,
  branch_name text,
  created_at timestamptz,
  scheduled_at timestamptz,
  version integer,
  total_count bigint
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_total bigint;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'admin');
  if p_branch_id is not null and not public.profile_in_branch_scope(v_caller, p_branch_id) then
    perform public.rpc_error('FORBIDDEN', 'That branch is outside your scope.');
  end if;

  select count(*)
    into v_total
    from public.orders o
    where (v_caller.all_branches or o.branch_id = v_caller.branch_id)
      and (p_status is null or o.status = p_status)
      and (p_branch_id is null or o.branch_id = p_branch_id)
      and (v_search is null
           or o.order_no ilike '%' || v_search || '%'
           or o.customer_name ilike '%' || v_search || '%');

  return query
    select
      o.id, o.order_no, o.customer_name, st.name, o.status,
      o.quoted_price_sen, tech.display_name, o.branch_id, b.name,
      o.created_at, o.scheduled_at, o.version, v_total
    from public.orders o
    join public.service_types st on st.id = o.service_type_id
    join public.branches b on b.id = o.branch_id
    left join public.profiles tech on tech.id = o.assigned_technician_id
    where (v_caller.all_branches or o.branch_id = v_caller.branch_id)
      and (p_status is null or o.status = p_status)
      and (p_branch_id is null or o.branch_id = p_branch_id)
      and (v_search is null
           or o.order_no ilike '%' || v_search || '%'
           or o.customer_name ilike '%' || v_search || '%')
    order by o.created_at desc, o.id desc
    limit v_limit offset v_offset;
end;
$$;

/**
 * Shared metric primitives. Completion timestamp is authoritative, not the
 * order's current status, so reviewed/closed jobs remain counted.
 */
create or replace function public.metric_completed_jobs(
  p_start timestamptz,
  p_end timestamptz,
  p_branch_id uuid default null
)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_count bigint;
begin
  v_caller := public.require_caller();
  if v_caller.role not in ('admin', 'manager') then
    perform public.rpc_error('FORBIDDEN', 'Metrics are restricted to managers/admins.');
  end if;
  if p_branch_id is not null and not public.profile_in_branch_scope(v_caller, p_branch_id) then
    perform public.rpc_error('FORBIDDEN', 'That branch is outside your scope.');
  end if;
  select count(*)
    into v_count
    from public.service_completions sc
    join public.orders o on o.id = sc.order_id
    where sc.completed_at >= p_start and sc.completed_at < p_end
      and (v_caller.all_branches or o.branch_id = v_caller.branch_id)
      and (p_branch_id is null or o.branch_id = p_branch_id);
  return coalesce(v_count, 0);
end;
$$;

create or replace function public.metric_completed_amount_sen(
  p_start timestamptz,
  p_end timestamptz,
  p_branch_id uuid default null
)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_total bigint;
begin
  v_caller := public.require_caller();
  if v_caller.role not in ('admin', 'manager') then
    perform public.rpc_error('FORBIDDEN', 'Metrics are restricted to managers/admins.');
  end if;
  if p_branch_id is not null and not public.profile_in_branch_scope(v_caller, p_branch_id) then
    perform public.rpc_error('FORBIDDEN', 'That branch is outside your scope.');
  end if;
  select coalesce(sum(sc.final_amount_sen), 0)::bigint
    into v_total
    from public.service_completions sc
    join public.orders o on o.id = sc.order_id
    where sc.completed_at >= p_start and sc.completed_at < p_end
      and (v_caller.all_branches or o.branch_id = v_caller.branch_id)
      and (p_branch_id is null or o.branch_id = p_branch_id);
  return v_total;
end;
$$;

/**
 * Leaderboard includes zero-completion technicians. Reschedule events are
 * counted as events (not distinct jobs) and labelled accordingly.
 */
create or replace function public.metric_technician_leaderboard(
  p_start timestamptz,
  p_end timestamptz,
  p_branch_id uuid default null
)
returns table (
  technician_id uuid,
  technician_name text,
  jobs_completed bigint,
  total_amount_sen bigint,
  reschedule_events bigint
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_caller public.profiles;
begin
  v_caller := public.require_caller();
  if v_caller.role not in ('admin', 'manager') then
    perform public.rpc_error('FORBIDDEN', 'Metrics are restricted to managers/admins.');
  end if;
  if p_branch_id is not null and not public.profile_in_branch_scope(v_caller, p_branch_id) then
    perform public.rpc_error('FORBIDDEN', 'That branch is outside your scope.');
  end if;

  return query
    select
      p.id,
      p.display_name,
      count(sc.id) filter (where sc.completed_at >= p_start and sc.completed_at < p_end),
      coalesce(sum(sc.final_amount_sen) filter (where sc.completed_at >= p_start and sc.completed_at < p_end), 0)::bigint,
      (
        select count(*)
        from public.order_events e
        join public.orders o2 on o2.id = e.order_id
        where e.event_type = 'rescheduled'
          and e.created_at >= p_start and e.created_at < p_end
          and o2.assigned_technician_id = p.id
          and (v_caller.all_branches or o2.branch_id = v_caller.branch_id)
          and (p_branch_id is null or o2.branch_id = p_branch_id)
      )
    from public.profiles p
    left join public.service_completions sc on sc.technician_id = p.id
    left join public.orders o on o.id = sc.order_id
    where p.role = 'technician' and p.active = true
      and (v_caller.all_branches or p.branch_id = v_caller.branch_id)
      and (p_branch_id is null or p.branch_id = p_branch_id)
    group by p.id, p.display_name
    order by 3 desc, 4 desc, p.display_name asc, p.id asc;
end;
$$;

/**
 * Controlled AI query primitives — return only minimal, non-PII fields.
 * Technician name resolution is scoped and exact/normalized; ambiguity is
 * handled in the application layer.
 */
create or replace function public.ai_resolve_technician(
  p_name text,
  p_branch_id uuid default null
)
returns table (id uuid, display_name text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_caller public.profiles;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'manager');
  if p_branch_id is not null and not public.profile_in_branch_scope(v_caller, p_branch_id) then
    perform public.rpc_error('FORBIDDEN', 'That branch is outside your scope.');
  end if;
  return query
    select p.id, p.display_name
    from public.profiles p
    where p.role = 'technician' and p.active = true
      and (v_caller.all_branches or p.branch_id = v_caller.branch_id)
      and (p_branch_id is null or p.branch_id = p_branch_id)
      and lower(regexp_replace(p.display_name, '\s+', ' ', 'g')) =
          lower(regexp_replace(btrim(p_name), '\s+', ' ', 'g'))
    order by p.display_name, p.id;
end;
$$;

create or replace function public.ai_completed_jobs(
  p_start timestamptz,
  p_end timestamptz,
  p_technician_id uuid default null,
  p_branch_id uuid default null,
  p_limit integer default 20
)
returns table (
  total_count bigint,
  shown_count integer,
  truncated boolean,
  jobs jsonb
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_total bigint;
  v_jobs jsonb;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'manager');
  if p_branch_id is not null and not public.profile_in_branch_scope(v_caller, p_branch_id) then
    perform public.rpc_error('FORBIDDEN', 'That branch is outside your scope.');
  end if;

  select count(*)
    into v_total
    from public.service_completions sc
    join public.orders o on o.id = sc.order_id
    where sc.completed_at >= p_start and sc.completed_at < p_end
      and (v_caller.all_branches or o.branch_id = v_caller.branch_id)
      and (p_branch_id is null or o.branch_id = p_branch_id)
      and (p_technician_id is null or sc.technician_id = p_technician_id);

  -- Minimal structured fields only: no customer name/phone/address/notes.
  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
    into v_jobs
    from (
      select o.order_no as "orderNo", st.name as "serviceType",
             tech.display_name as "technicianName",
             sc.completed_at as "completedAt",
             sc.final_amount_sen as "finalAmountSen"
      from public.service_completions sc
      join public.orders o on o.id = sc.order_id
      join public.service_types st on st.id = o.service_type_id
      join public.profiles tech on tech.id = sc.technician_id
      where sc.completed_at >= p_start and sc.completed_at < p_end
        and (v_caller.all_branches or o.branch_id = v_caller.branch_id)
        and (p_branch_id is null or o.branch_id = p_branch_id)
        and (p_technician_id is null or sc.technician_id = p_technician_id)
      order by sc.completed_at desc, o.id desc
      limit v_limit
    ) t;

  return query select
    coalesce(v_total, 0),
    least(coalesce(v_total, 0), v_limit)::integer,
    coalesce(v_total, 0) > v_limit,
    v_jobs;
end;
$$;

create or replace function public.ai_top_technicians(
  p_start timestamptz,
  p_end timestamptz,
  p_branch_id uuid default null,
  p_limit integer default 20
)
returns table (
  total_completed bigint,
  leaders jsonb,
  rows jsonb
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_total bigint;
  v_rows jsonb;
  v_leaders jsonb;
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'manager');
  if p_branch_id is not null and not public.profile_in_branch_scope(v_caller, p_branch_id) then
    perform public.rpc_error('FORBIDDEN', 'That branch is outside your scope.');
  end if;

  select coalesce(sum(lb.jobs_completed), 0)::bigint
    into v_total
    from public.metric_technician_leaderboard(p_start, p_end, p_branch_id) lb;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
    into v_rows
    from (
      select technician_name as "technicianName", jobs_completed as "jobsCompleted",
             total_amount_sen as "totalAmountSen"
      from public.metric_technician_leaderboard(p_start, p_end, p_branch_id)
      order by jobs_completed desc, total_amount_sen desc, technician_name asc
      limit v_limit
    ) t;

  select coalesce(jsonb_agg(row_to_json(l)), '[]'::jsonb)
    into v_leaders
    from (
      select technician_name as "technicianName", jobs_completed as "jobsCompleted"
      from public.metric_technician_leaderboard(p_start, p_end, p_branch_id)
      where jobs_completed = (
        select max(jobs_completed) from public.metric_technician_leaderboard(p_start, p_end, p_branch_id)
      )
      order by technician_name asc
    ) l;

  return query select v_total, v_leaders, v_rows;
end;
$$;

/** Mark a notification opened/read for the actual recipient. */
create or replace function public.mark_notification_read(p_notification_id uuid)
returns public.notifications
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_notification public.notifications;
begin
  v_caller := public.require_caller();
  select * into v_notification from public.notifications where id = p_notification_id;
  if not found then
    perform public.rpc_error('NOT_FOUND', 'Notification not found.');
  end if;
  if v_notification.recipient_user_id is distinct from v_caller.id then
    perform public.rpc_error('NOT_FOUND', 'Notification not found.');
  end if;
  update public.notifications
    set status = case when type = 'customer_job_done' then 'opened' else 'read' end,
        read_at = coalesce(read_at, now()),
        opened_at = case when type = 'customer_job_done' then coalesce(opened_at, now()) else opened_at end
    where id = p_notification_id
    returning * into v_notification;
  return v_notification;
end;
$$;

revoke all on function public.list_technicians() from public, anon;
revoke all on function public.search_orders(public.order_status, uuid, text, integer, integer) from public, anon;
revoke all on function public.metric_completed_jobs(timestamptz, timestamptz, uuid) from public, anon;
revoke all on function public.metric_completed_amount_sen(timestamptz, timestamptz, uuid) from public, anon;
revoke all on function public.metric_technician_leaderboard(timestamptz, timestamptz, uuid) from public, anon;
revoke all on function public.ai_resolve_technician(text, uuid) from public, anon;
revoke all on function public.ai_completed_jobs(timestamptz, timestamptz, uuid, uuid, integer) from public, anon;
revoke all on function public.ai_top_technicians(timestamptz, timestamptz, uuid, integer) from public, anon;
revoke all on function public.mark_notification_read(uuid) from public, anon;

grant execute on function public.list_technicians() to authenticated;
grant execute on function public.search_orders(public.order_status, uuid, text, integer, integer) to authenticated;
grant execute on function public.metric_completed_jobs(timestamptz, timestamptz, uuid) to authenticated;
grant execute on function public.metric_completed_amount_sen(timestamptz, timestamptz, uuid) to authenticated;
grant execute on function public.metric_technician_leaderboard(timestamptz, timestamptz, uuid) to authenticated;
grant execute on function public.ai_resolve_technician(text, uuid) to authenticated;
grant execute on function public.ai_completed_jobs(timestamptz, timestamptz, uuid, uuid, integer) to authenticated;
grant execute on function public.ai_top_technicians(timestamptz, timestamptz, uuid, integer) to authenticated;
grant execute on function public.mark_notification_read(uuid) to authenticated;